/** Shared immutable capture finalization and persistence for every collector. */
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  finalizeProbeResult,
  relativizeHostPathsInPlace,
  type CapturedRunDraft,
  type ProbeResult,
  type ProbeSubject,
} from "@terminfo/probe-defs"

const DA1_QUERY = "\u001b[c"
const DA1_REPLY = /\u001b\[\?[0-9;]*c/u
const UTF8 = new TextEncoder()
const CHANGE_RECORD_BYTES = 64
const CHANGE_SHOWN_BYTES = 40

/** Alacritty's --ref-test records the bytes its ConPTY delivers, before the parser. */
export interface RefTestEvidence {
  readonly bytes: Uint8Array
  readonly conpty: { readonly image: string; readonly version: string; readonly sha256: string }
}

type ConsoleHostRun = Pick<CapturedRunDraft, "runId" | "subject" | "rawReplies"> & {
  results?: readonly ProbeResult[]
}

function replySource(sequence: string, reply: string): "host" | "terminal" | "none" {
  const da1 = sequence !== DA1_QUERY && sequence.endsWith(DA1_QUERY) ? DA1_REPLY.exec(reply) : null
  if (da1 === null) return reply === "" ? "none" : "host"
  if (da1.index > 0) return "host"
  return da1.index + da1[0].length < reply.length ? "terminal" : "none"
}

/** The console host a reason names: a text read's recorded host, else the ownership receipt's image. */
function consoleHostBinary(run: ConsoleHostRun): string {
  const hosts = new Set(
    (run.results ?? []).flatMap((cell) =>
      cell.host ? [`${cell.host.image} ${cell.host.executableSha256.slice(0, "sha256:".length + 12)}`] : [],
    ),
  )
  if (hosts.size > 1) throw new Error(`Run ${run.runId} names ${hosts.size} console hosts; one run has one`)
  const [host] = hosts
  if (host !== undefined) return host
  const receipt = run.rawReplies["collector.terminalOwnership"]
  const image =
    receipt === undefined
      ? undefined
      : (JSON.parse(receipt) as { windowsHosted?: { consoleHost?: { image?: unknown } } }).windowsHosted?.consoleHost
          ?.image
  return typeof image === "string" && image !== "" ? image : "(console host binary not recorded)"
}

/** The row's own record of every byte it sent, in order: its trace's writes and queries, which are the
 * only things a probe puts on the TTY. A trace a run does not hold is a bug, so it throws; a row with no
 * trace is a fact the caller names instead. */
function rowSentBytes(run: ConsoleHostRun, cell: Pick<ProbeResult, "featureId" | "rawReplyRef">): Uint8Array | string {
  const ref = cell.rawReplyRef
  if (ref === undefined) return "the row recorded no trace of the bytes it sent"
  const stored = run.rawReplies[ref]
  if (stored === undefined) return `Run ${run.runId}: ${cell.featureId} cites raw reply ${ref}, which the run lacks`
  if (!stored.startsWith("{")) return `the row's trace ${ref} holds a bare reply, not the bytes it sent`
  const { events } = JSON.parse(stored) as { events?: unknown }
  if (!Array.isArray(events) || events.length === 0) return `the row's trace ${ref} lists no write or query`
  const parts: string[] = []
  for (const [index, event] of events.entries()) {
    const { kind, sequence } = (event ?? {}) as { kind?: unknown; sequence?: unknown }
    if ((kind !== "write" && kind !== "query") || typeof sequence !== "string") {
      throw new Error(`Run ${run.runId}: ${cell.featureId} trace event ${index} has no readable kind and sequence`)
    }
    parts.push(sequence)
  }
  const bytes = UTF8.encode(parts.join(""))
  return bytes.length === 0 ? `the row's trace ${ref} wrote no bytes` : bytes
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let at = from; at + needle.length <= haystack.length; at++) {
    for (let index = 0; index < needle.length; index++) if (haystack[at + index] !== needle[index]) continue outer
    return at
  }
  return -1
}

/** Printable bytes as themselves, everything else as `\xNN`, so a reason names the exact difference. */
function showBytes(bytes: Uint8Array, limit = CHANGE_SHOWN_BYTES): string {
  let shown = ""
  for (const byte of bytes.subarray(0, limit)) {
    shown += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, "0")}`
  }
  return bytes.length > limit ? `${shown}...` : shown
}

/** Name how the recording differs from what the row sent: the longest unchanged head, then what follows it. */
function changedBytesReason(sent: Uint8Array, recording: Uint8Array, from: number): string {
  const head = `the console host changed this row's bytes (sent "${showBytes(sent)}")`
  for (let size = Math.min(sent.length, CHANGE_RECORD_BYTES); size >= 1; size--) {
    const at = findBytes(recording, sent.subarray(0, size), from)
    if (at < 0) continue
    let unchanged = size
    while (unchanged < sent.length && recording[at + unchanged] === sent[unchanged]) unchanged++
    const next = recording.subarray(at + unchanged, at + unchanged + CHANGE_SHOWN_BYTES)
    return `${head}; the recording's nearest copy stops after ${unchanged} of ${sent.length} bytes and continues "${
      next.length === 0 ? "(nothing)" : showBytes(next)
    }"`
  }
  return `${head}; the recording never carries its first byte`
}

export type RefTestVerdict =
  | { readonly verdict: "absent" | "unchanged" }
  | { readonly verdict: "held"; readonly reason: string }

/** The order rows' bytes reached the TTY: probes run one at a time and each row's attempt records when it
 * began, so ascending start time is send order. A row this run never began has no place in it and sent
 * nothing the walk can match. */
function sendOrder(results: readonly ProbeResult[]): ProbeResult[] {
  const began = (result: ProbeResult) =>
    result.attempt.scope === "none" ? undefined : Date.parse(result.attempt.startedAt)
  const started = results.filter((result) => began(result) !== undefined)
  const idle = results.filter((result) => began(result) === undefined)
  return [...started.sort((a, b) => began(a)! - began(b)!), ...idle]
}

/** Walk the rows in send order: each row's bytes must appear after the previous row's own copy, so a short
 * sequence another row also sent cannot release a row whose copy was changed. Every unmatched row holds and
 * leaves the cursor where it was. An empty recording is a loud failure, never "nothing changed". */
function refTestVerdict(
  run: ConsoleHostRun,
  cell: Pick<ProbeResult, "featureId" | "rawReplyRef">,
  refTest: RefTestEvidence | undefined,
  cursor: { at: number },
): RefTestVerdict {
  if (refTest === undefined) return { verdict: "absent" }
  if (refTest.bytes.length === 0) {
    throw new Error(`Run ${run.runId}: Alacritty's --ref-test recording is empty, so nothing proves the console hop`)
  }
  const sent = rowSentBytes(run, cell)
  if (typeof sent === "string") return { verdict: "held", reason: `${sent}, so the recording cannot show it unchanged` }
  const found = findBytes(refTest.bytes, sent, cursor.at)
  if (found < 0) return { verdict: "held", reason: changedBytesReason(sent, refTest.bytes, cursor.at) }
  cursor.at = found + sent.length
  return { verdict: "unchanged" }
}

export function consoleHostHold(
  run: ConsoleHostRun,
  cell: Pick<ProbeResult, "featureId" | "status" | "assertionType" | "rawReplyRef">,
  { missingReply = "throw", refTest }: { missingReply?: "throw" | "hold"; refTest?: RefTestVerdict } = {},
): string | undefined {
  const { kind, id, os } = run.subject
  if ((kind !== "term" && kind !== "mux") || os?.toLowerCase() !== "windows") return undefined
  // #39518: conhost.exe IS the Windows console host, so its own query replies are the terminal's replies.
  if (kind === "term" && id.toLowerCase() === "conhost") return undefined
  const { status } = cell
  if (status !== "supported" && status !== "unsupported" && status !== "untestable") return undefined
  // #45556 (@cto 0bb5f93e): an app has no Termless backend reset method on any OS.
  if (status === "untestable" && cell.featureId === "reset.method") return undefined
  if (cell.assertionType !== "query_reply") {
    // The run's own --ref-test recording is this row's proof of the console hop.
    const recorded = refTest ?? { verdict: "absent" as const }
    if (recorded.verdict === "unchanged") return undefined
    if (recorded.verdict === "held") return recorded.reason
    return `the Windows console host ${consoleHostBinary(run)} can change the commands or draw the screen; this result does not isolate the terminal`
  }
  const noReply = "no stored reply identifies the terminal after the console host's DA1"
  if (cell.rawReplyRef === undefined) return noReply
  const stored = run.rawReplies[cell.rawReplyRef]
  if (stored === undefined) {
    const reason = `Run ${run.runId}: ${cell.featureId} cites raw reply ${cell.rawReplyRef}, which the run lacks`
    if (missingReply === "throw") throw new Error(reason)
    return `Windows console attribution needs raw reply ${cell.rawReplyRef}, which the run lacks`
  }
  const queries = stored.startsWith("{") ? (JSON.parse(stored) as { queries?: unknown }).queries : undefined
  if (stored.startsWith("{") && (!Array.isArray(queries) || queries.length === 0)) return noReply
  const sources = Array.isArray(queries)
    ? queries.map((query: unknown, index) => {
        const { sequence, raw } = (query ?? {}) as { sequence?: unknown; raw?: unknown }
        if (typeof sequence !== "string" || (raw !== undefined && typeof raw !== "string")) {
          throw new Error(`Run ${run.runId}: ${cell.featureId} query ${index} has no readable sequence and reply`)
        }
        return replySource(sequence, raw ?? "")
      })
    : [replySource("", stored)]
  if (sources.every((source) => source === "terminal")) {
    if (status === "supported") return undefined
    const recorded = refTest ?? { verdict: "absent" as const }
    if (recorded.verdict === "unchanged") return undefined
    if (recorded.verdict === "held") return recorded.reason
    return "the terminal replied, but the Windows console host can still filter the feature's commands or response"
  }
  return sources.includes("host")
    ? `answered by the Windows console host ${consoleHostBinary(run)}, not measured on the terminal`
    : "no reply after the console host's DA1; the host may have swallowed the query"
}

/** Finalize one measured capture with applicable source answers. */
export function finalizeCollectedDraft(
  run: CapturedRunDraft,
  intended?: { kind: ProbeSubject["kind"]; id: string; version: string },
  options: { readonly refTest?: RefTestEvidence } = {},
): CapturedRunDraft {
  if (run.schemaVersion !== 4 || !Array.isArray(run.results)) {
    throw new Error("Final writer requires the current schema-4 draft; historical runs are read-only")
  }
  if (run.source?.kind !== "live") {
    throw new Error(`Probe source ${String(run.source?.kind)} has no implementation at this source`)
  }
  if (Object.keys(run.source).length !== 1) {
    throw new Error("Current run writer requires exactly { kind: live }")
  }
  if (!run.subject || !run.identity || !run.measuredAt || !run.origin) {
    throw new Error(`Run ${run.runId} has no complete measured identity`)
  }
  if (intended && run.subject.id !== intended.id && run.subject.id !== "unknown") {
    throw new Error(
      `Measured terminal ${run.subject.id} differs from intended ${intended.id}; refusing to relabel capture`,
    )
  }
  if (intended && run.subject.version !== intended.version && run.subject.version !== "unknown") {
    throw new Error(
      `Measured version ${run.subject.version} differs from intended ${intended.version}; refusing to relabel capture`,
    )
  }
  if (options.refTest !== undefined) {
    if (run.subject.kind !== "term" || run.subject.id.toLowerCase() !== "alacritty") {
      throw new Error(
        `Run ${run.runId}: a --ref-test recording was supplied for ${run.subject.kind} ${run.subject.id}, which never ran with --ref-test`,
      )
    }
    const { conpty } = options.refTest
    for (const field of ["image", "version", "sha256"] as const) {
      if (typeof conpty[field] !== "string" || conpty[field] === "") {
        throw new Error(`Run ${run.runId}: the --ref-test recording names no conpty ${field}`)
      }
    }
  }
  const captured = globalThis.structuredClone(run)
  // Walk every row with a trace in send order before any row is settled, so a skipped row's copy still moves
  // the cursor past itself and no later row is released against a copy that was not its own.
  const walk = options.refTest === undefined ? [] : sendOrder(captured.results)
  const verdicts = new Map<string, RefTestVerdict>()
  if (options.refTest !== undefined) {
    const cursor = { at: 0 }
    for (const row of walk) verdicts.set(row.featureId, refTestVerdict(captured, row, options.refTest, cursor))
    // The recording itself is transient; the run keeps the console that produced it, a digest of it, and the
    // order its rows were matched in, so a reader can see which ConPTY the results were released against.
    captured.rawReplies["collector.alacrittyRefTest"] = JSON.stringify({
      recording: {
        bytes: options.refTest.bytes.length,
        sha256: createHash("sha256").update(options.refTest.bytes).digest("hex"),
      },
      conpty: options.refTest.conpty,
      order: walk.filter((row) => row.rawReplyRef !== undefined).map((row) => row.featureId),
    })
  }
  if (intended) {
    captured.subject.kind = intended.kind
    captured.intendedSubject = { ...captured.intendedSubject, ...intended }
    captured.rawReplies["collector.intent"] = JSON.stringify(intended)
  }
  captured.results = captured.results.map((result) => {
    const reason = consoleHostHold(captured, result, { refTest: verdicts.get(result.featureId) })
    if (reason === undefined) return result
    return {
      ...result,
      reason,
      tests: [
        ...result.tests.filter((test) => test.id !== "console-host"),
        { id: "console-host", status: "probe-todo" as const, attempt: { scope: "none" as const }, reason },
      ],
    }
  })
  // Probe result statuses come only from what this run observed; a stored source answer never sets one (#32246).
  captured.results = captured.results.map((result) => finalizeProbeResult(result))
  // A recorded reason can carry the collector's own paths: a helper binary, a source file, a keychain. They name
  // the host's folder layout, and on a person's Mac the account, which the committed content/ tree forbids (#30568).
  // Custody replies are rewritten the same way, so parseMuxAttachmentProof/outerLaunchMismatch see the `~`/`.`
  // form they admit and no reply is exempt (#44970). The runner account stays: hosted runners and the Linux
  // measurement container run as `runner`.
  const hostPaths = { paths: 0 }
  relativizeHostPathsInPlace(captured, () => {
    hostPaths.paths++
  })
  if (hostPaths.paths > 0) captured.rawReplies["collector.hostPathsRedacted"] = String(hostPaths.paths)
  return captured
}

/**
 * The `--ref-test` evidence this collector was launched with, from the two paths the Windows workflow sets:
 * the recording file and the JSON receipt naming the conpty.dll Alacritty loaded. Absent when the run was
 * not launched with `--ref-test`; a path that does not read is a loud failure, never "nothing changed".
 */
export function refTestEvidenceFromEnvironment(
  env: Record<string, string | undefined> = process.env,
): RefTestEvidence | undefined {
  const recording = env.TERMINFO_ALACRITTY_REF_TEST
  if (recording === undefined || recording === "") return undefined
  const receipt = env.TERMINFO_ALACRITTY_CONPTY
  if (receipt === undefined || receipt === "") {
    throw new Error(
      "TERMINFO_ALACRITTY_REF_TEST names a recording but TERMINFO_ALACRITTY_CONPTY names no conpty receipt",
    )
  }
  const bytes = readFileSync(recording)
  const parsed = JSON.parse(readFileSync(receipt, "utf8")) as unknown
  const fields = (parsed ?? {}) as Record<string, unknown>
  const { image, version, sha256 } = fields
  if (typeof image !== "string" || typeof version !== "string" || typeof sha256 !== "string") {
    throw new Error(`Alacritty conpty receipt ${receipt} lacks a string image, version and sha256`)
  }
  if (image === "" || version === "" || sha256 === "") {
    throw new Error(`Alacritty conpty receipt ${receipt} names an empty image, version or sha256`)
  }
  return { bytes, conpty: { image, version, sha256 } }
}

/** Preserve one immutable collected run under its measured identity. */
export function saveDaemonProbeRun(
  run: CapturedRunDraft,
  directory: string,
  intended?: { kind: ProbeSubject["kind"]; id: string; version: string },
): string {
  const captured = finalizeCollectedDraft(run, intended)
  for (const value of [
    captured.subject.id,
    captured.subject.version,
    captured.subject.os ?? "unknown",
    captured.runId,
  ]) {
    if (!/^[a-zA-Z0-9._-]+$/.test(value)) throw new Error(`Unsafe capture filename component: ${value}`)
  }
  mkdirSync(directory, { recursive: true })
  const bytes = `${JSON.stringify(captured, null, 2)}\n`
  const file = join(
    directory,
    `${captured.subject.id}-${captured.subject.version}-${captured.subject.os ?? "unknown"}-${captured.runId}.draft.json`,
  )
  writeFileSync(file, bytes, { flag: "wx", mode: 0o600 })
  return file
}
