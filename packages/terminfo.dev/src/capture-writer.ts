/** Shared immutable capture finalization and persistence for every collector. */
import { mkdirSync, writeFileSync } from "node:fs"
import { join, win32 } from "node:path"
import {
  finalizeProbeResult,
  relativizeHostPathsInPlace,
  type CapturedRunDraft,
  type ProbeResult,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import type { ConsolePassThrough } from "./windows-console-cells.ts"

const DA1_QUERY = "\u001b[c"
const DA1_REPLY = /\u001b\[\?[0-9;]*c/u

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

/** These three send their bare line feed in column 1, where the carriage return the console may add changes nothing. */
const COLUMN_ONE_LINE_FEEDS = new Set(["modes.origin", "scrollback.set-region", "scrollback.decstbm"])

/**
 * Unsupported rows of Windows Terminal that count, each only in the version whose text before, after and expected a
 * person has read (#45872, @cpo/term 6c426525, @cto 95cc6808 and fd398c7e). In another version they are held again.
 */
const READ_UNSUPPORTED: Readonly<Record<string, string>> = {
  "editing.sl": "1.25.261109001",
  "editing.sr": "1.25.261109001",
  "modes.altscreen-1047": "1.25.261109001",
}

/**
 * Windows Terminal 1.22 replaced the console layer that redrew the screen with one that hands commands on
 * (github.com/microsoft/terminal/pull/17510). A Supported row read from its screen counts when this same run shows that:
 * the version, the console host's own file beside the terminal's, and a Sixel picture, which the old layer never let
 * through (#45872, @cto ce203dae, 72a3c51e, 7345e55b). An Unsupported row stays held, except those a
 * person has read: READ_UNSUPPORTED.
 */
function consolePassedCommandsOn(run: ConsoleHostRun, cell: Parameters<typeof consoleHostHold>[1]): boolean {
  if (run.subject.id !== "windows-terminal") return false
  const readUnsupported = cell.status === "unsupported" && READ_UNSUPPORTED[cell.featureId] === run.subject.version
  if (cell.status !== "supported" && !readUnsupported) return false
  if (cell.status === "supported" && cell.tests?.some((item) => item.status === "unsupported")) return false
  const [, major, minor] = /^(\d+)\.(\d+)\./u.exec(run.subject.version) ?? []
  if (Number(major) * 1000 + Number(minor) < 1022 || major === undefined) return false
  const owner = JSON.parse(run.rawReplies["collector.terminalOwnership"] ?? "{}") as {
    windowsHosted?: { passThrough?: ConsolePassThrough }
  }
  const files = owner.windowsHosted?.passThrough
  if (files?.status !== "named" || !/^sha256:[0-9a-f]{64}$/u.test(files.hostSha256)) return false
  if (files.hostVersion !== run.subject.version) return false
  if (win32.dirname(files.hostPath).toLowerCase() !== win32.dirname(files.terminalPath).toLowerCase()) return false
  const sixel = run.results?.find((result) => result.featureId === "extensions.sixel")
  if (sixel?.tests.find((item) => item.id === "criterion")?.status !== "supported") return false
  if (!sixel.frames?.some((frame) => frame.kind === "pixels" && frame.role === "target")) return false
  const stored = cell.rawReplyRef === undefined ? undefined : run.rawReplies[cell.rawReplyRef]
  if (!stored?.startsWith("{")) return false
  const writes = ((JSON.parse(stored) as { writes?: string[] }).writes ?? []).join("")
  if (writes === "" || writes.includes("\u001b[?1004")) return false
  return !writes.includes("\n") || COLUMN_ONE_LINE_FEEDS.has(cell.featureId)
}

/**
 * A result read from the terminal child's own environment. It sends the terminal nothing, so the console host has
 * nothing to change. It counts only when the same reading found this run's launch marker there, which shows that the
 * environment the terminal was started with reaches the child.
 */
function readFromMarkedEnvironment(run: ConsoleHostRun, cell: Parameters<typeof consoleHostHold>[1]): boolean {
  if (run.subject.kind !== "term" || cell.assertionType !== "process_environment") return false
  const stored = cell.rawReplyRef === undefined ? undefined : run.rawReplies[cell.rawReplyRef]
  if (!stored?.startsWith("{")) return false
  const reading = JSON.parse(stored) as { status?: unknown; runId?: unknown; launchMarker?: unknown }
  return (
    reading.status === "measured" &&
    typeof reading.runId === "string" &&
    /^[0-9a-f]{32}$/u.test(reading.runId) &&
    reading.launchMarker === reading.runId
  )
}

export function consoleHostHold(
  run: ConsoleHostRun,
  cell: Pick<ProbeResult, "featureId" | "status" | "assertionType" | "rawReplyRef"> & { tests?: ProbeResult["tests"] },
  { missingReply = "throw" }: { missingReply?: "throw" | "hold" } = {},
): string | undefined {
  const { kind, id, os } = run.subject
  if ((kind !== "term" && kind !== "mux") || os?.toLowerCase() !== "windows") return undefined
  // #39518: conhost.exe IS the Windows console host, so its own query replies are the terminal's replies.
  if (kind === "term" && id.toLowerCase() === "conhost") return undefined
  const { status } = cell
  if (status !== "supported" && status !== "unsupported" && status !== "untestable") return undefined
  if (cell.assertionType !== "query_reply") {
    if (consolePassedCommandsOn(run, cell) || readFromMarkedEnvironment(run, cell)) return undefined
    return `This run doesn't show that the Windows console host ${consoleHostBinary(run)} passed the commands on unchanged, so the result can't be pinned to the terminal.`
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
  const captured = globalThis.structuredClone(run)
  if (intended) {
    captured.subject.kind = intended.kind
    captured.intendedSubject = { ...captured.intendedSubject, ...intended }
    captured.rawReplies["collector.intent"] = JSON.stringify(intended)
  }
  captured.results = captured.results.map((result) => {
    const reason = consoleHostHold(captured, result)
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
