/**
 * The pinned cmux app's own retained history, read from the surface this run owns (31741 follow-up).
 *
 * cmux's socket answers only processes started inside the app — `socketControlMode: cmuxOnly`, measured on
 * the fleet Mac 2026-11-13 with the config file byte-identical before and after — so a read from a command
 * the run typed into its own surface reaches this instance and no other. Four further facts make it a
 * reading of THIS surface rather than "a cmux on this Mac": the run's nonce brackets the block it wrote, the
 * markers come back complete and in order, the config hash the run recorded at launch is unchanged, and the
 * surface id it acquired at grant. Every refusal is named and none of them is a grade.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { spawnSync } from "node:child_process"
import type { TerminalScrollbackReading } from "@terminfo/probe-defs"

/** The app bundle's own CLI. cmux is macOS-only, so there is no second install this run could mean. */
export const CMUX_HISTORY_EXECUTABLE = "/Applications/cmux.app/Contents/MacOS/cmux"

/** Where cmux keeps the socket guard on this account. */
export function cmuxConfigPath(home: string): string {
  return join(home, ".config", "cmux", "cmux.json")
}

/** Named failures of ownership or readback. Each is a probe failure, never a grade. */
export type CmuxRefusal =
  | "cmux-surface-not-owned"
  | "cmux-read-empty"
  | "cmux-marker-missing"
  | "cmux-markers-out-of-order"
  | "cmux-config-hash-changed"
  | "cmux-reads-disagree"
  | "cmux-read-failed"

export type CmuxRefused = Readonly<{ status: "refused"; refusal: CmuxRefusal; reason: string }>

// #34263, cmux 0.65.2 build 111, CLI SHA256 500071f2aa046c1ca03e4ee919222b18a36ade3d9d8408817b853889c36ef5ba:
// the recorded full-screen pair is 101/81; after ESC[2J it is 21/0 after trailing-empty normalization.
// Geometry is not the screen text count. CTO ae9e3795 replaces the earlier screen-only basis with paired reads.

/**
 * How this run proves the read is its own surface: a block of numbered markers it wrote (probe arms that
 * write their own fixture), or the single nonce line it wrote before reading (the ordinary owned arm).
 */
export type CmuxOwnership =
  | Readonly<{ kind: "markers"; prefix: string; count: number; nonce: string }>
  | Readonly<{ kind: "nonce"; nonce: string }>
  // Ownership was proved once at grant; this read only names the surface and must not write.
  | Readonly<{ kind: "surface" }>

/**
 * The cmux CLI that can read an OWNED surface's history, or undefined when this run owns no cmux surface.
 * A declared path counts only when it is absolute: a relative or empty declaration is not a program this
 * run chose, and answering through it would hand an untrusted binary the run's own socket.
 */
export function ownedCmuxHistoryExecutable(input: {
  readonly platform: string
  readonly ownsCmuxSurface: boolean
  readonly declaredExecutable?: string | undefined
}): string | undefined {
  if (!input.ownsCmuxSurface || input.platform !== "darwin") return undefined
  const declared = input.declaredExecutable
  if (declared === undefined) return CMUX_HISTORY_EXECUTABLE
  return declared.trim() !== "" && isAbsolute(declared) ? declared : undefined
}

export type CmuxExecutableProof = Readonly<{
  path: string
  sha256: string
  /** The version the app reports about itself. Never a version borrowed from a release note. */
  version: string
}>

const CMUX_CLI_VERSION_SUMMARY = /^cmux (\d+\.\d+\.\d+(?:\.\d+)?)(?: \([0-9A-Za-z._+-]+\))?(?: \[[0-9a-f]{7,40}\])?$/u

/**
 * Extract the short version from cmux's `versionSummary()` line (`CLI/cmux.swift:45701-45716`):
 * `cmux <version>`, `cmux <version> (<build>)`, or `cmux <version> (<build>) [<commit>]`.
 * Refuses `cmux build <build>`, `cmux version unknown`, or any malformed/extra tokens without fallback.
 */
export function parseCmuxCliShortVersion(reported: string | undefined): string | undefined {
  if (typeof reported !== "string") return undefined
  return CMUX_CLI_VERSION_SUMMARY.exec(reported)?.[1]
}

/**
 * Pin the CLI the run reads through: its path, its bytes and the version the app reports about itself. The
 * WezTerm contract (@cto af8608c3): a reader with no version behind it is an unmeasured identity that names
 * its reason, never a version invented from the bundle and never a null passed off as one.
 */
export function cmuxExecutableProof(
  executable: string,
):
  | { readonly status: "measured"; readonly proof: CmuxExecutableProof }
  | { readonly status: "unmeasured"; readonly reason: string } {
  try {
    const sha256 = createHash("sha256").update(readFileSync(executable)).digest("hex")
    // MacOS/cmux's CLIForwardingDecision.shouldForwardToBundledCLI (CLIForwardingDecision.swift:38-47) leaves
    // leading-dash flags like `--version` on the `.launchGUI` path (exiting 0 with empty stdout when an
    // instance is already running) and forwards subcommands like `version` via execv to Contents/Resources/bin/cmux.
    const result = spawnSync(executable, ["version"], { encoding: "utf8", timeout: 5000 })
    const reported =
      result.status === 0 && typeof result.stdout === "string" ? (result.stdout.split("\n")[0] ?? "").trim() : ""
    if (result.error !== undefined || result.signal != null || result.status !== 0 || reported === "") {
      return {
        status: "unmeasured",
        reason:
          "cmux CLI " +
          JSON.stringify(executable) +
          " reported no version (sha256 " +
          sha256 +
          "; exit " +
          String(result.status) +
          ")",
      }
    }
    return { status: "measured", proof: { path: executable, sha256, version: reported } }
  } catch (error) {
    return {
      status: "unmeasured",
      reason:
        "cmux CLI " +
        JSON.stringify(executable) +
        " could not be read: " +
        (error instanceof Error ? error.message : String(error)),
    }
  }
}

export type CmuxHistoryIdentity = Readonly<{
  historyReadsThroughCli: true
  historyExecutable?: CmuxExecutableProof
  historyExecutableUnmeasured?: string
}>

/** What the arm records about the CLI it reads through: a measured proof, or the named reason it has none. */
export function cmuxHistoryIdentity(executable: string | undefined): CmuxHistoryIdentity | undefined {
  if (executable === undefined) return undefined
  const proof = cmuxExecutableProof(executable)
  return proof.status === "measured"
    ? { historyExecutable: proof.proof, historyReadsThroughCli: true }
    : { historyReadsThroughCli: true, historyExecutableUnmeasured: proof.reason }
}

const lines = (transcript: string): readonly string[] => {
  const split = transcript.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
  return split.length > 0 && split[split.length - 1] === "" ? split.slice(0, -1) : split
}

const normalizedLines = (transcript: string): readonly string[] => {
  const rows = lines(transcript)
  let end = rows.length
  while (end > 0 && rows[end - 1] === "") end -= 1
  return rows.slice(0, end)
}

/**
 * What a read that normalizes to zero lines actually contained. cmux prints blank rows and the
 * normalization above strips them, so a cleared screen and a CLI that answered nothing both arrive with
 * zero lines; naming the bytes, rows and blanks keeps them apart in the run record (#34259). A trailing
 * newline is the CLI's terminator, not a row, so the row count uses the same split the reader uses.
 */
const emptyReadShape = (transcript: string): string => {
  const rows = lines(transcript)
  const blank = rows.filter((line) => line === "").length
  return `stdout ${Buffer.byteLength(transcript, "utf8")} bytes, ${rows.length} rows, ${blank} blank`
}

const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")

/**
 * Condition 3 of the plan: the read is graded by the marker lines this probe wrote — every one present,
 * exactly once, in the order it was written — not by how many lines came back. Lines that are neither
 * markers nor this run's sentinels are carried verbatim instead of dropped, so the measured delta (a fresh
 * surface prints its login banner and prompt before the block) stays visible in the run record.
 */
export function cmuxMarkerProof(input: {
  readonly transcript: string
  readonly prefix: string
  readonly count: number
  readonly nonce: string
}): { readonly status: "graded"; readonly markers: number; readonly extras: readonly string[] } | CmuxRefused {
  const rows = lines(input.transcript)
  if (rows.length === 0 || input.transcript.trim() === "") {
    return { status: "refused", refusal: "cmux-read-empty", reason: "cmux read returned no lines" }
  }
  if (input.nonce.trim() === "") {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: "the run has no nonce, so no returned line can be shown to be this run's block",
    }
  }
  const begin = `CMUX-${input.nonce}-BEGIN`
  const end = `CMUX-${input.nonce}-END`
  const opens = rows.reduce((total, line) => total + (line === begin ? 1 : 0), 0)
  const closes = rows.reduce((total, line) => total + (line === end ? 1 : 0), 0)
  if (opens !== 1 || closes !== 1) {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: `this run's sentinels appear ${opens} and ${closes} times; a block it wrote has one of each`,
    }
  }
  const marker = new RegExp(`^${escaped(input.prefix)}(\\d+)$`, "u")
  const read = rows.flatMap((line, index) => {
    const matched = marker.exec(line)
    return matched === null ? [] : [{ index, value: Number(matched[1]) }]
  })
  const opening = rows.indexOf(begin)
  const closing = rows.indexOf(end)
  const first = read.at(0)
  const last = read.at(-1)
  if (first === undefined || last === undefined || opening > first.index || closing < last.index) {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: "the marker block is not bracketed by this run's own sentinels, so it is not this surface's history",
    }
  }
  const seen = new Map<number, number>()
  for (const entry of read) seen.set(entry.value, (seen.get(entry.value) ?? 0) + 1)
  for (let id = 1; id <= input.count; id += 1) {
    const count = seen.get(id) ?? 0
    if (count !== 1) {
      return {
        status: "refused",
        refusal: "cmux-marker-missing",
        reason: `${input.prefix}${id} came back ${count} times; the probe wrote it once`,
      }
    }
  }
  const firstBroken = read.findIndex((entry, index) => entry.value !== index + 1)
  if (firstBroken !== -1 || read.length !== input.count) {
    const at = firstBroken === -1 ? read.length : firstBroken
    return {
      status: "refused",
      refusal: "cmux-markers-out-of-order",
      reason: `marker ${at + 1} of ${input.count} is ${input.prefix}${read[at]?.value ?? "absent"}, not ${input.prefix}${at + 1}`,
    }
  }
  const extras = rows.filter((line) => line !== begin && line !== end && marker.exec(line) === null)
  return { status: "graded", markers: read.length, extras }
}

/**
 * The ownership proof of the arm that has no block of its own: the run writes ONE line into the surface it
 * is running in (`CMUX-<nonce>-BEGIN`) and the read must contain it. A read that cannot find the line is a
 * read of some other surface, or of none; a duplicate means two surfaces answered, which is not a reading.
 * Unlike the marker proof this needs no expected count, so the ordinary probe arm can use it.
 */
export function cmuxNonceProof(input: {
  readonly transcript: string
  readonly nonce: string
}): { readonly status: "graded"; readonly extras: readonly string[] } | CmuxRefused {
  const rows = lines(input.transcript)
  if (rows.length === 0 || input.transcript.trim() === "") {
    return { status: "refused", refusal: "cmux-read-empty", reason: "cmux read returned no lines" }
  }
  if (input.nonce.trim() === "") {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: "the run has no nonce, so no returned line can be shown to be this run's own output",
    }
  }
  const marker = `CMUX-${input.nonce}-BEGIN`
  const seen = rows.reduce((total, line) => total + (line === marker ? 1 : 0), 0)
  if (seen !== 1) {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: `this run's sentinel appears ${seen} times in the read; a surface it wrote to shows it once`,
    }
  }
  return { status: "graded", extras: rows.filter((line) => line !== marker) }
}

/**
 * The socket guard, as the run can actually observe it. `cmuxOnly` is the app's own rule; what the run must
 * prove is that the rule did not move under it, and a fresh runner may have no config file at all. Absent at
 * launch and absent after is an honest observation ("no file to change"); one side absent and the other
 * present is a change; an unreadable file or an unrecorded launch leaves the guard unproven and refuses.
 */
export type CmuxConfigObservation =
  | Readonly<{ read: "present"; sha256: string }>
  | Readonly<{ read: "absent" }>
  | Readonly<{ read: "unreadable"; reason: string }>

export function observeCmuxConfig(path: string): CmuxConfigObservation {
  try {
    return { read: "present", sha256: createHash("sha256").update(readFileSync(path)).digest("hex") }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") return { read: "absent" }
    return {
      read: "unreadable",
      reason: `cmux config ${JSON.stringify(path)} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

export function cmuxConfigGuard(input: {
  readonly atLaunch: CmuxConfigObservation | undefined
  readonly afterRun: CmuxConfigObservation | undefined
}): { readonly status: "unchanged"; readonly observed: "present" | "absent" } | CmuxRefused {
  const refuse = (reason: string): CmuxRefused => ({ status: "refused", refusal: "cmux-config-hash-changed", reason })
  const launch = input.atLaunch
  const after = input.afterRun
  if (launch === undefined) return refuse("cmux config was not observed at launch, so cmuxOnly is unproven")
  if (after === undefined) return refuse("cmux config was not observed after the run, so cmuxOnly is unproven")
  if (launch.read === "unreadable") return refuse(launch.reason)
  if (after.read === "unreadable") return refuse(after.reason)
  if (launch.read !== after.read) {
    return refuse(`cmux config went from ${launch.read} at launch to ${after.read} after the run`)
  }
  if (launch.read === "present" && after.read === "present" && launch.sha256 !== after.sha256) {
    return refuse(`cmux config changed during the run: ${launch.sha256} became ${after.sha256}`)
  }
  return { status: "unchanged", observed: launch.read }
}

/**
 * What a read may be reduced to for a persisted record: the counts it proves, never the lines themselves.
 * `extras` is how MANY non-sentinel lines the read carried, because those lines are the pane's transcript —
 * screen text, and whatever cwd a prompt prints (@cto REVISE 2026-11-13, @dev/18 peer read). The receipt
 * itself stays on the owner: it is the arm's own proof and is not publishable.
 */
export type CmuxReadFacts = Readonly<{
  readonly ownership: "markers" | "nonce" | "surface"
  readonly markers: number | null
  readonly extras: number | null
  readonly totalLines: number
  readonly screenLines: number | null
  /** Private native bytes registered by the owner's capture writer; only this hash is publishable. */
  readonly transcript?: string
  /** Whether the socket guard was there, by hash. An unreadable file records only that it was unreadable. */
  readonly config:
    | "unrecorded"
    | Readonly<{ readonly read: "absent" | "unreadable" }>
    | Readonly<{ readonly read: "present"; readonly sha256: string }>
}>

/** The record's view of the last read: which read it was, and the facts it proved — never the receipt text. */
export type CmuxLastRead = Readonly<{
  readonly kind: "grant" | "read"
  /** sha256 and length of the receipt this read produced: enough to match it without publishing it. */
  readonly receiptSha256: string
  readonly receiptLength: number
}> &
  CmuxReadFacts

/**
 * A read that PROVED it is this run's own surface but could not obtain a consistent pair of responses.
 * It carries the proof it made — receipt and facts — because
 * an ownership proof that passed must not be recorded as an ownership failure merely because the count is
 * unreadable. `refusal` names the fact; `status` is deliberately NOT `refused`, which means "this arm could not
 * read at all" and is what a missing surface, a missing marker or a changed config report.
 */
export type CmuxOwnedUnreadable = Readonly<{
  status: "owned-unreadable"
  refusal: "cmux-reads-disagree" | "cmux-read-failed"
  reason: string
  /** The owner's proof of this read. Never published: the record carries only its sha256 and length. */
  receipt: string
  facts: CmuxReadFacts
}>

/**
 * A consistent owned pair yields a reading; failed ownership and unavailable counts remain distinct.
 */
export type OwnedCmuxRead =
  | Readonly<{ status: "read"; reading: TerminalScrollbackReading; receipt: string; facts: CmuxReadFacts }>
  | CmuxOwnedUnreadable
  | CmuxRefused

type CommandOutcome = Readonly<{
  status: number | null
  signal?: NodeJS.Signals | null
  error?: Error
  stdout?: Buffer | string | null
  stderr?: Buffer | string | null
}>

const text = (value: Buffer | string | null | undefined): string =>
  value == null ? "" : Buffer.isBuffer(value) ? value.toString("utf8") : value

/**
 * Read the surface this run owns. The surface is named when the run knows it, so a second surface in the
 * same instance cannot answer for ours; when it is absent the CLI's own caller-surface rule applies, which
 * the inside-surface measurement exercised (300 lines written, 302 returned, stderr empty).
 *
 * Unreported fields stay absent: cmux answers no viewport offset and no capacity, so `viewportOffset` and
 * `capacity` are never inferred from the line count.
 * An empty plain response is an accepted, uncorroborated zero-screen reading. The tail check cannot detect
 * a screen-only reader returning the same text twice; the probe's seed stage must establish retained history.
 * Fully empty history remains cmux-read-empty until a measured case supports changing that limit.
 */
export function readOwnedCmuxHistory(options: {
  readonly executable: string
  readonly surface?: string | undefined
  readonly ownership: CmuxOwnership
  readonly configAtLaunch: CmuxConfigObservation | undefined
  readonly observeConfig: () => CmuxConfigObservation
  readonly retainTranscript?: (stdout: string) => string
  readonly spawn?: (args: readonly string[]) => CommandOutcome
}): OwnedCmuxRead {
  const command = (scrollback: boolean) => {
    const args = [
      "read-screen",
      ...(options.surface === undefined ? [] : ["--surface", options.surface]),
      ...(scrollback ? ["--scrollback"] : []),
    ]
    const result =
      options.spawn === undefined
        ? spawnSync(options.executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 })
        : options.spawn(args)
    const stdout = text(result.stdout)
    // Both responses, including failed reads, use the existing private artifact observer.
    const transcript = options.retainTranscript?.(stdout)
    const stderr = text(result.stderr)
    if (stderr.trim() !== "") console.error(`cmux read-screen: ${stderr.trim()}`)
    return {
      result,
      stdout,
      transcript,
      succeeded: result.error === undefined && result.signal == null && result.status === 0,
    }
  }
  const history = command(true)
  const { result, stdout, transcript, succeeded } = history
  if (!succeeded) {
    return {
      status: "refused",
      refusal: "cmux-surface-not-owned",
      reason: `cmux read-screen answered nothing this run may read (${result.error?.message ?? result.signal ?? `exit ${result.status}`})`,
    }
  }
  const historyLines = normalizedLines(stdout)
  if (historyLines.length === 0) {
    return {
      status: "refused",
      refusal: "cmux-read-empty",
      reason: `cmux read-screen returned no lines (${emptyReadShape(stdout)})`,
    }
  }
  const proof =
    options.ownership.kind === "surface"
      ? { status: "graded" as const, extras: undefined }
      : options.ownership.kind === "markers"
        ? cmuxMarkerProof({
            transcript: stdout,
            nonce: options.ownership.nonce,
            prefix: options.ownership.prefix,
            count: options.ownership.count,
          })
        : options.ownership.kind === "nonce"
          ? cmuxNonceProof({ transcript: stdout, nonce: options.ownership.nonce })
          : undefined
  if (proof !== undefined && proof.status === "refused") return proof
  const guard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
  if (guard.status === "refused") return guard
  const screen = command(false)
  const screenLines = screen.succeeded ? normalizedLines(screen.stdout) : undefined
  const totalLines = historyLines.length
  // Ownership and configuration have been proved independently of whether the two reads agree.
  const markers = proof !== undefined && "markers" in proof && typeof proof.markers === "number" ? proof.markers : null
  const extras: readonly string[] | null = proof?.extras ?? null
  const config =
    options.configAtLaunch === undefined
      ? "unrecorded"
      : options.configAtLaunch.read === "present"
        ? { read: "present" as const, sha256: options.configAtLaunch.sha256 }
        : { read: options.configAtLaunch.read }
  const receipt = JSON.stringify({
    surface: options.surface ?? null,
    ownership: options.ownership.kind,
    markers,
    extras,
    totalLines,
    screenLines: screenLines?.length ?? null,
    ...(screen.transcript === undefined ? {} : { screenTranscript: screen.transcript }),
    config,
  })
  const facts: CmuxReadFacts = {
    ...(transcript === undefined ? {} : { transcript }),
    ownership: options.ownership.kind,
    markers,
    extras: extras === null ? null : extras.length,
    totalLines,
    screenLines: screenLines?.length ?? null,
    config,
  }
  if (screenLines === undefined) {
    return {
      status: "owned-unreadable",
      refusal: "cmux-read-failed",
      reason: `cmux plain read failed after ${totalLines} scrollback lines (${screen.result.error?.message ?? screen.result.signal ?? `exit ${screen.result.status}`})`,
      receipt,
      facts,
    }
  }
  const offset = historyLines.length - screenLines.length
  if (offset < 0 || screenLines.some((line, index) => historyLines[offset + index] !== line)) {
    return {
      status: "owned-unreadable",
      refusal: "cmux-reads-disagree",
      reason: `cmux reads disagree: ${totalLines} scrollback lines and ${screenLines.length} screen lines`,
      receipt,
      facts,
    }
  }
  return { status: "read", reading: { totalLines, screenLines: screenLines.length, receipt }, receipt, facts }
}

/**
 * Reviewed no-event completion qualifier for cmux 0.65.2 (tag v0.65.2, commit
 * 9d01f956c51cd895e10e7d56b6dd7b5f6fcce625) and its vendored Ghostty fork
 * (cb1ef7091cdef0b581ee2cbd83742b653253523e) (#34905, @cto R2 09ccf969):
 * - src/terminal/osc.zig:695-698: state .@"6" accepts only '6' (.@"66"); '3' of 633 sets state = .invalid,
 *   and Parser.end() at :797 returns null.
 * - src/terminal/osc.zig:862 -> src/terminal/osc/parsers/semantic_prompt.zig:330-393: on 'Z' of OSC 133;Z,
 *   :385 breaks to :392 (parser.state = .invalid) and :393 returns null.
 * - src/terminal/Parser.zig:249-252 emits .osc_dispatch only when osc_parser.end() returns a non-null command.
 * - src/terminal/stream.zig:1025 consumes .osc_dispatch (handler declared at :2284); when end() is null,
 *   StreamHandler.reportPwd (src/termio/stream_handler.zig:1350-1411), Surface.handleMessage(.pwd_change)
 *   (src/Surface.zig:1393-1413) and GhosttyCurrentDirectoryActionDispatcher.enqueue
 *   (Sources/GhosttyCurrentDirectoryActionDispatcher.swift:61-83) are never entered.
 * Once read-screen observes the trailing row marker written after OSC 133;Z or OSC 633;P;Cwd=... on the same
 * serialized PTY stream, the VT parser has already rejected the sequence with zero directory event queued.
 */
export const CMUX_0_65_2_NO_EVENT_COMPLETION_QUALIFIER = Object.freeze({
  cmuxVersion: "0.65.2",
  cmuxCommit: "9d01f956c51cd895e10e7d56b6dd7b5f6fcce625",
  ghosttyCommit: "cb1ef7091cdef0b581ee2cbd83742b653253523e",
  oscParserRejection: "src/terminal/osc.zig:695-698,797",
  osc133ParserRejection: "src/terminal/osc/parsers/semantic_prompt.zig:385,392-393",
  vtParserDispatch: "src/terminal/Parser.zig:249-252",
  streamConsume: "src/terminal/stream.zig:1025,2284",
})

export interface OwnedCmuxCwdCheckpoint {
  readonly row: number
  readonly marker: string
  readonly phase?: "unknown" | "handled" | "target" | "restore"
  readonly expectedPath?: string
}

export interface OwnedCmuxWorkspaceCwdOptions {
  readonly executable: string
  readonly surface: string
  readonly declaredWorkspaceId?: string | undefined
  readonly configAtLaunch: CmuxConfigObservation | undefined
  readonly observeConfig: () => CmuxConfigObservation
  readonly retainTranscript?: ((stdout: string) => string) | undefined
  readonly checkOwner?: (() => void | Promise<void>) | undefined
  readonly spawn?: ((args: readonly string[]) => CommandOutcome) | undefined
  readonly noEventCompletionQualified?: boolean | undefined
  readonly pollIntervalMs?: number | undefined
  readonly deadlineMs?: number | undefined
}

const CONCURRENT_DIRECTORY_WRITER = /\b(?:cd|pushd|popd|PROMPT_COMMAND|precmd|chpwd)\b|\x1b\]7;/u

const sleepMs = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function parseOwnedCmuxSurfaceList(
  stdout: string,
  ownedSurface: string,
): { listedWorkspaceId: string; initialCommand: string | null } {
  let surfaceList: unknown
  try {
    surfaceList = JSON.parse(stdout)
  } catch {
    throw new Error("cmux surface.list returned malformed JSON")
  }
  if (!isPlainRecord(surfaceList)) {
    throw new Error("cmux surface.list payload is not an object")
  }
  const listedWorkspaceId = surfaceList.workspace_id
  if (typeof listedWorkspaceId !== "string" || listedWorkspaceId.trim() === "") {
    throw new Error("cmux surface.list reported no workspace_id")
  }
  const surfaces = surfaceList.surfaces
  if (!Array.isArray(surfaces) || surfaces.length !== 1) {
    throw new Error(
      `cmux workspace must own exactly 1 surface; found ${Array.isArray(surfaces) ? String(surfaces.length) : "none"}`,
    )
  }
  const surface = surfaces[0]
  if (!isPlainRecord(surface)) {
    throw new Error("cmux surface.list entry is not an object")
  }
  if (surface.id !== ownedSurface) {
    throw new Error("cmux surface.list surface id differs from the owned surface")
  }
  if (surface.type !== "terminal") {
    throw new Error("cmux owned surface is not a terminal surface")
  }
  if (surface.focused !== true) {
    throw new Error("cmux owned surface is no longer focused")
  }
  if (surface.selected_in_pane !== true) {
    throw new Error("cmux owned surface is not selected in its pane")
  }
  if (surface.resume_binding !== null) {
    throw new Error("cmux owned surface has a resume_binding and is not a fresh launch")
  }
  if (surface.tmux_start_command !== null) {
    throw new Error("cmux owned surface has a tmux_start_command")
  }
  if (surface.dock_scope !== undefined && surface.dock_scope !== null) {
    throw new Error("cmux owned surface is a dock panel")
  }
  const initialCommand = surface.initial_command ?? null
  if (initialCommand !== null && (typeof initialCommand !== "string" || initialCommand.trim() === "")) {
    throw new Error("cmux owned surface has an invalid initial_command")
  }
  if (typeof initialCommand === "string" && CONCURRENT_DIRECTORY_WRITER.test(initialCommand)) {
    throw new Error("cmux owned surface initial_command carries a concurrent directory writer")
  }
  return { listedWorkspaceId, initialCommand }
}

export function parseOwnedCmuxWorkspaceCurrent(
  stdout: string,
  listedWorkspaceId: string,
): { currentWorkspaceId: string; currentDirectory: string } {
  let workspaceCurrent: unknown
  try {
    workspaceCurrent = JSON.parse(stdout)
  } catch {
    throw new Error("cmux workspace.current returned malformed JSON")
  }
  if (!isPlainRecord(workspaceCurrent)) {
    throw new Error("cmux workspace.current payload is not an object")
  }
  if (workspaceCurrent.scope === "remote_workspace") {
    throw new Error("cmux workspace.current reported remote_workspace scope")
  }
  const currentWorkspaceId = workspaceCurrent.workspace_id
  if (typeof currentWorkspaceId !== "string" || currentWorkspaceId.trim() === "") {
    throw new Error("cmux workspace.current reported no workspace_id")
  }
  if (currentWorkspaceId !== listedWorkspaceId) {
    throw new Error("cmux workspace.current workspace_id disagrees with surface.list")
  }
  const workspace = workspaceCurrent.workspace
  if (!isPlainRecord(workspace)) {
    throw new Error("cmux workspace.current carried no workspace summary")
  }
  if (workspace.id !== currentWorkspaceId) {
    throw new Error("cmux workspace summary id differs from bound workspace_id")
  }
  if (workspace.selected !== true) {
    throw new Error("cmux bound workspace is no longer selected")
  }
  const remote = workspace.remote
  if (remote !== undefined && remote !== null) {
    if (!isPlainRecord(remote) || remote.enabled !== false || remote.connected === true) {
      throw new Error("cmux workspace has remote provenance")
    }
  }
  const currentDirectory = workspace.current_directory
  // eslint-disable-next-line no-control-regex -- directory path must not contain control characters
  if (
    typeof currentDirectory !== "string" ||
    !currentDirectory.startsWith("/") ||
    /[\x00-\x1f\x7f]/u.test(currentDirectory)
  ) {
    throw new Error("cmux workspace.current reported no valid local current_directory")
  }
  return { currentWorkspaceId, currentDirectory }
}

/**
 * Bound workspace `current_directory` getter for the owned cmux surface (#34905, @cto R1 5df1da90, R2 09ccf969).
 * Latches the workspace ID and initial_command at baseline acquisition, re-verifying surface/workspace
 * membership, focus, strict boolean pane selection, local provenance, live owner ancestry, and socket config
 * hash around every read.
 */
export function createOwnedCmuxWorkspaceCwdReader(options: OwnedCmuxWorkspaceCwdOptions) {
  let boundWorkspaceId: string | undefined
  let boundInitialCommand: string | null | undefined
  const pollIntervalMs = options.pollIntervalMs ?? 25
  const deadlineMs = options.deadlineMs ?? 5000

  const runCli = async (args: readonly string[]) => {
    await options.checkOwner?.()
    const result =
      options.spawn === undefined
        ? spawnSync(options.executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 })
        : options.spawn(args)
    const stdout = text(result.stdout)
    const transcript = options.retainTranscript?.(stdout)
    const stderr = text(result.stderr)
    if (stderr.trim() !== "") console.error(`cmux ${args[0] ?? "cli"}: ${stderr.trim()}`)
    await options.checkOwner?.()
    const guard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
    if (guard.status === "refused") {
      throw new Error(`${guard.refusal}: ${guard.reason}`)
    }
    if (result.error !== undefined || result.signal != null || result.status !== 0) {
      throw new Error(
        `cmux-read-failed: cmux ${args[0] ?? "cli"} exited without a valid response (${result.error?.message ?? result.signal ?? `exit ${result.status}`})`,
      )
    }
    return { stdout, transcript, config: guard.observed }
  }

  const readScreen = async (): Promise<{ stdout: string; transcript?: string | undefined }> => {
    const reply = await runCli(["read-screen", "--surface", options.surface])
    return { stdout: reply.stdout, transcript: reply.transcript }
  }

  const readWorkspaceCwd = async () => {
    const surfaceReply = await runCli(["rpc", "surface.list"])
    const { listedWorkspaceId, initialCommand } = parseOwnedCmuxSurfaceList(surfaceReply.stdout, options.surface)
    const workspaceReply = await runCli(["rpc", "workspace.current"])
    const { currentWorkspaceId, currentDirectory } = parseOwnedCmuxWorkspaceCurrent(
      workspaceReply.stdout,
      listedWorkspaceId,
    )
    if (boundWorkspaceId === undefined) {
      const declared = options.declaredWorkspaceId?.trim()
      if (declared !== undefined && declared !== "" && currentWorkspaceId !== declared) {
        throw new Error("cmux workspace.current workspace_id differs from CMUX_WORKSPACE_ID")
      }
      boundWorkspaceId = currentWorkspaceId
      boundInitialCommand = initialCommand
    } else if (currentWorkspaceId !== boundWorkspaceId) {
      throw new Error("cmux workspace_id changed during semantic read")
    } else if (initialCommand !== boundInitialCommand) {
      throw new Error("cmux surface initial_command changed during semantic read")
    }
    const transcripts =
      surfaceReply.transcript !== undefined && workspaceReply.transcript !== undefined
        ? { transcripts: [surfaceReply.transcript, workspaceReply.transcript] }
        : {}
    return {
      path: currentDirectory,
      detail: {
        workspaceId: boundWorkspaceId,
        surfaceId: options.surface,
        focused: true,
        selectedInPane: true,
        initialCommandPresent: boundInitialCommand !== null,
        config: workspaceReply.config,
        ...transcripts,
      },
    }
  }

  return async (checkpoint?: OwnedCmuxCwdCheckpoint): Promise<{ path: string; detail: object }> => {
    if (checkpoint === undefined) {
      return readWorkspaceCwd()
    }
    const screenDeadline = Date.now() + deadlineMs
    let markerSeen = false
    do {
      const screen = await readScreen()
      if ((screen.stdout.split("\n")[checkpoint.row - 1] ?? "").includes(checkpoint.marker)) {
        markerSeen = true
        break
      }
      await sleepMs(pollIntervalMs)
    } while (Date.now() < screenDeadline)
    if (!markerSeen) {
      throw new Error(`App semantic reader did not observe cmux row ${String(checkpoint.row)} marker completion`)
    }

    const phase = checkpoint.phase ?? "handled"
    if (phase === "handled" || phase === "restore") {
      const cwdDeadline = Date.now() + deadlineMs
      do {
        const reading = await readWorkspaceCwd()
        if (checkpoint.expectedPath === undefined || reading.path === checkpoint.expectedPath) {
          return reading
        }
        await sleepMs(pollIntervalMs)
      } while (Date.now() < cwdDeadline)
      throw new Error(`App semantic reader did not observe cmux ${phase} directory completion`)
    }

    if (phase === "unknown") {
      if (!options.noEventCompletionQualified) {
        throw new Error("cmux unknown OSC observation lacks exact-pin no-event completion qualification")
      }
      const reading = await readWorkspaceCwd()
      return {
        path: reading.path,
        detail: {
          ...reading.detail,
          completionQualifier: CMUX_0_65_2_NO_EVENT_COMPLETION_QUALIFIER,
        },
      }
    }

    const first = await readWorkspaceCwd()
    if (checkpoint.expectedPath !== undefined && first.path === checkpoint.expectedPath) {
      return first
    }
    if (options.noEventCompletionQualified) {
      return {
        path: first.path,
        detail: {
          ...first.detail,
          completionQualifier: CMUX_0_65_2_NO_EVENT_COMPLETION_QUALIFIER,
        },
      }
    }
    const targetDeadline = Date.now() + deadlineMs
    while (Date.now() < targetDeadline) {
      await sleepMs(pollIntervalMs)
      const reading = await readWorkspaceCwd()
      if (checkpoint.expectedPath !== undefined && reading.path === checkpoint.expectedPath) {
        return reading
      }
    }
    throw new Error("cmux target directory remained unchanged without exact-pin no-event completion qualification")
  }
}
