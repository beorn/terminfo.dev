/**
 * What iTerm2 3.7.10's own debug log records about unsupported OSC sequences (#34529 Piece 45 point 3).
 *
 * Verified in gnachman/iTerm2@v3.7.10:
 * - `sources/VT100/VT100XtermParser.m:301-355` (`+tokenTypeForMode:`) maps known OSC codes (4 -> `XTERMCC_SET_RGB`)
 *   and returns `VT100_NOTSUPPORT` (`:353`) for any other OSC (`176`, `3008`, `440`, `666`, or made-up `60000+`).
 * - `sources/VT100/VT100XtermParser.m:497-510` stores the payload after `<mode>;` in `result.string` and sets
 *   `result->type`.
 * - `sources/VT100/VT100Parser.m:180` logs `DLog(@"%@: control parser produced %@", self, token);`, whose
 *   `-[VT100Token description]` (`sources/VT100/VT100Token.m:154,377-379,394`) writes:
 *   `<VT100Token: 0x... type=VT100_NOTSUPPORT string=“<payload>”>` (using U+201C/U+201D quotes).
 * - `sources/Settings/iTermAdvancedSettingsModel.m:718` ships `StartDebugLoggingAutomatically`; when set before launch,
 *   `sources/AppKit/iTermApplicationDelegate.m:1490-1492` calls `TurnOnDebugLoggingSilently()` (zero modal dialogs),
 *   and `applicationWillTerminate:` (`:1245`) calls `TurnOffDebugLoggingSilently()` -> `FlushDebugLog()`
 *   (`sources/Logging/DebugLogging.m:28,301-340`), flushing `/tmp/debuglog.txt` cleanly with zero modal dialogs.
 *
 * Privacy: `/tmp/debuglog.txt` is public and can hold screen text, headers, and variables. This module extracts ONLY
 * the parsed `VT100Token` entries strictly between this run's first and last fence markers whose payloads match values
 * sent by this test, and unconditionally deletes `/tmp/debuglog.txt` before returning.
 */
import { createHash } from "node:crypto"
import { readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { ITERM2_LOG_NOT_HANDLED, type ParserTraceReading, type TracedCommand } from "@terminfo/probe-defs"
import { normalizeRgb } from "./editor-parser-log.ts"

export type ITerm2DebugTokenType = "VT100_NOTSUPPORT" | "XTERMCC_SET_RGB"

export interface ITerm2DebugTokenEntry {
  readonly type: ITerm2DebugTokenType
  readonly payload: string
}

export interface ITerm2DebugLogSlot {
  readonly body: string
  readonly payload: string
  readonly belStart: string
  readonly belEnd: string
  readonly stStart: string
  readonly stEnd: string
}

export interface ITerm2DebugLogKnown {
  readonly nonce: string
  readonly markerBase: number
  readonly index: number
  readonly original: string | undefined
  readonly sentBel: string
  readonly afterBel: string | undefined
  readonly sentSt: string
  readonly afterSt: string | undefined
  readonly restored: string | undefined
  readonly effect: boolean
  readonly belStart: string
  readonly belEnd: string
  readonly stStart: string
  readonly stEnd: string
}

export interface ITerm2DebugLogPlan {
  readonly nonce: string
  readonly markerBase: number
  readonly logSwitch: "StartDebugLoggingAutomatically"
  readonly startFence: string
  readonly finalFence: string
  readonly fenceLabels: readonly string[]
  readonly known: ITerm2DebugLogKnown
  readonly unknownSlot: {
    readonly id: number
    readonly payload: string
    readonly belStart: string
    readonly belEnd: string
    readonly stStart: string
    readonly stEnd: string
  }
  readonly slots: readonly ITerm2DebugLogSlot[]
}

export interface ITerm2ParserLogLook {
  readonly app: "iTerm2"
  readonly nonce: string
  readonly appVersion?: string
  readonly executableSha256?: string
  readonly logSwitch: "StartDebugLoggingAutomatically" | "not-enabled"
  readonly logFile: "debuglog.txt" | "absent" | "unreadable"
  readonly known?: ITerm2DebugLogKnown
  readonly unknownSlot?: ITerm2DebugLogPlan["unknownSlot"]
  readonly startFence?: string
  readonly finalFence?: string
  /** Parsed token entries strictly between this run's own start and final fences, for sent payloads only. */
  readonly entries?: readonly ITerm2DebugTokenEntry[]
  readonly slots?: readonly ITerm2DebugLogSlot[]
  readonly matchedTokenLineCount?: number
  readonly note?: string
}

const KNOWN_COLOR_INDEX = 200
const KNOWN_CANDIDATES = [
  ["rgb:11/22/33", "rgb:1111/2222/3333"],
  ["rgb:44/55/66", "rgb:4444/5555/6666"],
  ["rgb:77/88/99", "rgb:7777/8888/9999"],
] as const

const MARKER_BASE_MIN = 60_000
const MARKER_BASE_SPAN = 29_000

const ITERM2_VERSION_HEADER_RE = /^iTerm2 version:\s*(\S+)\s*$/m
const VT100_TOKEN_LINE_RE =
  /VT100Parser\.m:\d+[^\n]*control parser produced <VT100Token: 0x[0-9a-fA-F]+ type=(VT100_NOTSUPPORT|XTERMCC_SET_RGB) string=(?:\u201c([^\u201d\n]*)\u201d|"([^"\n]*)")>/g

/** Deterministic per-run base OSC number far from any known OSC code (unknown control = base, fences = base + 1 + k). */
export function iterm2LogMarkerBase(nonce: string): number {
  const digest = createHash("sha256").update(`iterm2:${nonce}`).digest()
  return MARKER_BASE_MIN + (digest.readUInt32BE(0) % MARKER_BASE_SPAN)
}

function fenceIdFor(markerBase: number, index: number): number {
  return markerBase + 1 + index
}

function fenceLabelFor(nonce: string, index: number): string {
  return `${nonce}-m${index}`
}

/** Split an OSC body (`<number>;<payload>`) into its numeric identifier and the payload iTerm2 logs in `result.string`. */
export function splitOscBodyPayload(
  body: string,
): { readonly identifier: number; readonly payload: string } | undefined {
  const semi = body.indexOf(";")
  if (semi <= 0) return undefined
  const prefix = body.slice(0, semi)
  if (!/^\d+$/.test(prefix)) return undefined
  const identifier = Number.parseInt(prefix, 10)
  if (!Number.isSafeInteger(identifier)) return undefined
  return { identifier, payload: body.slice(semi + 1) }
}

/** Pick two distinct RGB values that differ from the terminal's current palette entry 200. */
function chooseKnownColors(original: string | undefined): {
  readonly sentBel: string
  readonly canonicalBel: string
  readonly sentSt: string
  readonly canonicalSt: string
} {
  const usable = KNOWN_CANDIDATES.filter(([, canonical]) => canonical !== original)
  const [bel, st] = usable.length >= 2 ? usable : KNOWN_CANDIDATES
  return { sentBel: bel![0], canonicalBel: bel![1], sentSt: st![0], canonicalSt: st![1] }
}

/** Parse only the version header and `VT100Parser.m` token lines from raw iTerm2 debug log text. */
export function parseITerm2DebugLogTokens(rawLog: string): {
  readonly appVersion: string | undefined
  readonly entries: readonly ITerm2DebugTokenEntry[]
} {
  const versionMatch = ITERM2_VERSION_HEADER_RE.exec(rawLog)
  const appVersion = versionMatch?.[1]
  const entries: ITerm2DebugTokenEntry[] = []
  VT100_TOKEN_LINE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = VT100_TOKEN_LINE_RE.exec(rawLog)) !== null) {
    const type = match[1] as ITerm2DebugTokenType
    const payload = match[2] ?? match[3] ?? ""
    entries.push({ type, payload })
  }
  return { appVersion, entries }
}

/**
 * Send fenced known (`OSC 4;200`), made-up unknown, and target OSC commands through a live iTerm2 PTY
 * with `StartDebugLoggingAutomatically` active, returning the plan needed to extract the flushed debug log.
 */
export async function runITerm2DebugLogSender(options: {
  readonly nonce: string
  readonly commands: readonly string[]
  readonly send: (output: string) => Promise<void>
  readonly queryColor200: (terminator: "\x07" | "\x1b\\") => Promise<string | undefined>
}): Promise<ITerm2DebugLogPlan> {
  const { nonce, commands, send, queryColor200 } = options
  const markerBase = iterm2LogMarkerBase(nonce)
  const unknownId = markerBase
  const unknownPayload = `${nonce}-unknown`

  const original = normalizeRgb(await queryColor200("\x07"))
  const { sentBel, canonicalBel, sentSt, canonicalSt } = chooseKnownColors(original)

  let afterBel: string | undefined
  let afterSt: string | undefined
  let restored: string | undefined
  const fenceLabels: string[] = []
  const slots: ITerm2DebugLogSlot[] = []

  const emitFence = async (terminator: "\x07" | "\x1b\\"): Promise<string> => {
    const idx = fenceLabels.length
    const id = fenceIdFor(markerBase, idx)
    const label = fenceLabelFor(nonce, idx)
    fenceLabels.push(label)
    await send(`\x1b]${id};${label}${terminator}`)
    return label
  }

  let startFence = ""
  let knownBelEnd = ""
  let knownStEnd = ""
  let unknownBelEnd = ""
  let unknownStEnd = ""
  let finalFence = ""

  try {
    startFence = await emitFence("\x07")
    await send(`\x1b]4;${KNOWN_COLOR_INDEX};${sentBel}\x07`)
    afterBel = normalizeRgb(await queryColor200("\x07"))
    knownBelEnd = await emitFence("\x07")

    await send(`\x1b]4;${KNOWN_COLOR_INDEX};${sentSt}\x1b\\`)
    afterSt = normalizeRgb(await queryColor200("\x1b\\"))
    knownStEnd = await emitFence("\x1b\\")

    await send(`\x1b]${unknownId};${unknownPayload}\x07`)
    unknownBelEnd = await emitFence("\x07")

    await send(`\x1b]${unknownId};${unknownPayload}\x1b\\`)
    unknownStEnd = await emitFence("\x1b\\")

    let previous = unknownStEnd
    for (const body of commands) {
      const parsed = splitOscBodyPayload(body)
      if (!parsed) throw new Error(`iTerm2 debug-log trace requires "<mode>;<payload>" OSC body, got: ${body}`)
      const belStart = previous
      await send(`\x1b]${body}\x07`)
      const belEnd = await emitFence("\x07")
      const stStart = belEnd
      await send(`\x1b]${body}\x1b\\`)
      const stEnd = await emitFence("\x1b\\")
      slots.push({ body, payload: parsed.payload, belStart, belEnd, stStart, stEnd })
      previous = stEnd
    }
    finalFence = previous
  } finally {
    try {
      await send(`\x1b]104;${KNOWN_COLOR_INDEX}\x07`)
      restored = normalizeRgb(await queryColor200("\x07"))
    } catch {
      // Best-effort restore: failure leaves `restored === undefined` -> `known.effect === false`.
    }
  }

  const effect =
    original !== undefined &&
    afterBel === canonicalBel &&
    afterSt === canonicalSt &&
    afterBel !== original &&
    afterSt !== original &&
    restored === original

  return {
    nonce,
    markerBase,
    logSwitch: "StartDebugLoggingAutomatically",
    startFence,
    finalFence,
    fenceLabels,
    known: {
      nonce,
      markerBase,
      index: KNOWN_COLOR_INDEX,
      original,
      sentBel,
      afterBel,
      sentSt,
      afterSt,
      restored,
      effect,
      belStart: startFence,
      belEnd: knownBelEnd,
      stStart: knownBelEnd,
      stEnd: knownStEnd,
    },
    unknownSlot: {
      id: unknownId,
      payload: unknownPayload,
      belStart: knownStEnd,
      belEnd: unknownBelEnd,
      stStart: unknownBelEnd,
      stEnd: unknownStEnd,
    },
    slots,
  }
}

/**
 * Extract ONLY this run's fenced entries matching payloads this test itself sent.
 * Screen text, headers, variables, and unrelated lines are discarded and never returned.
 */
export function extractITerm2DebugLogLook(
  rawLog: string,
  plan: ITerm2DebugLogPlan,
  executableSha256?: string,
): ITerm2ParserLogLook {
  const { appVersion, entries } = parseITerm2DebugLogTokens(rawLog)
  const startIdx = entries.findIndex((entry) => entry.type === "VT100_NOTSUPPORT" && entry.payload === plan.startFence)
  const endIdx =
    startIdx >= 0
      ? entries.findIndex(
          (entry, index) => index > startIdx && entry.type === "VT100_NOTSUPPORT" && entry.payload === plan.finalFence,
        )
      : -1

  if (startIdx < 0 || endIdx <= startIdx) {
    return {
      app: "iTerm2",
      nonce: plan.nonce,
      ...(appVersion !== undefined && { appVersion }),
      ...(executableSha256 !== undefined && { executableSha256 }),
      logSwitch: plan.logSwitch,
      logFile: "debuglog.txt",
      known: plan.known,
      unknownSlot: plan.unknownSlot,
      startFence: plan.startFence,
      finalFence: plan.finalFence,
      slots: plan.slots,
      matchedTokenLineCount: entries.length,
      note: `this run's fence markers did not appear in order among ${entries.length} parsed VT100Token lines`,
    }
  }

  const allowedPayloads = new Set<string>([
    ...plan.fenceLabels,
    plan.unknownSlot.payload,
    `${plan.known.index};${plan.known.sentBel}`,
    `${plan.known.index};${plan.known.sentSt}`,
    ...plan.slots.map((slot) => slot.payload),
  ])

  const scoped = entries.slice(startIdx, endIdx + 1).filter((entry) => allowedPayloads.has(entry.payload))

  return {
    app: "iTerm2",
    nonce: plan.nonce,
    ...(appVersion !== undefined && { appVersion }),
    ...(executableSha256 !== undefined && { executableSha256 }),
    logSwitch: plan.logSwitch,
    logFile: "debuglog.txt",
    known: plan.known,
    unknownSlot: plan.unknownSlot,
    startFence: plan.startFence,
    finalFence: plan.finalFence,
    entries: scoped,
    slots: plan.slots,
    matchedTokenLineCount: entries.length,
  }
}

/**
 * Read `/tmp/debuglog.txt`, extract ONLY this run's fenced entries, and delete the raw debug log so screen text
 * never lingers on disk or reaches uploaded artifacts. A failed removal (anything other than ENOENT) throws loudly
 * so the workflow stops before the main run (#34529 @dev/43 repair 1).
 */
export function extractAndDeleteITerm2DebugLogFile(
  logPath: string,
  plan: ITerm2DebugLogPlan,
  executableSha256?: string,
  removeFile: (path: string) => void = unlinkSync,
): ITerm2ParserLogLook {
  let look: ITerm2ParserLogLook
  let existed = true
  try {
    const rawLog = readFileSync(logPath, "utf8")
    look = extractITerm2DebugLogLook(rawLog, plan, executableSha256)
  } catch (error) {
    const isAbsent = (error as NodeJS.ErrnoException)?.code === "ENOENT"
    if (isAbsent) {
      existed = false
    }
    look = {
      app: "iTerm2",
      nonce: plan.nonce,
      ...(executableSha256 !== undefined && { executableSha256 }),
      logSwitch: plan.logSwitch,
      logFile: isAbsent ? "absent" : "unreadable",
      known: plan.known,
      unknownSlot: plan.unknownSlot,
      startFence: plan.startFence,
      finalFence: plan.finalFence,
      slots: plan.slots,
      note: isAbsent ? "iTerm2's private debug log was not found" : "iTerm2's private debug log could not be read",
    }
  }
  if (existed) {
    try {
      removeFile(logPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw new Error(
          `Failed to delete iTerm2 raw debug log ${logPath}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  return look
}

function sliceBetweenFences(
  entries: readonly ITerm2DebugTokenEntry[],
  startFence: string,
  endFence: string,
): readonly ITerm2DebugTokenEntry[] | undefined {
  const startIdx = entries.findIndex((entry) => entry.type === "VT100_NOTSUPPORT" && entry.payload === startFence)
  if (startIdx < 0) return undefined
  const endIdx = entries.findIndex(
    (entry, index) => index > startIdx && entry.type === "VT100_NOTSUPPORT" && entry.payload === endFence,
  )
  if (endIdx <= startIdx) return undefined
  return entries.slice(startIdx + 1, endIdx)
}

function verdictInSlot(
  entries: readonly ITerm2DebugTokenEntry[],
  startFence: string,
  endFence: string,
  expectedPayload: string,
  mode: "unsupported" | "known-rgb",
): "OK" | "FAIL" | undefined {
  const slice = sliceBetweenFences(entries, startFence, endFence)
  if (!slice) return undefined
  const sawUnsupported = slice.some((entry) => entry.type === "VT100_NOTSUPPORT" && entry.payload === expectedPayload)
  if (mode === "unsupported") {
    return sawUnsupported ? "FAIL" : "OK"
  }
  if (sawUnsupported) return "FAIL"
  const sawHandled = slice.some((entry) => entry.type === "XTERMCC_SET_RGB" && entry.payload === expectedPayload)
  return sawHandled ? "OK" : undefined
}

/** Convert an extracted `ITerm2ParserLogLook` into the `ParserTraceReading` graded by `gradeParserTrace`. */
export function iterm2ParserTraceReading(
  look: ITerm2ParserLogLook,
  commands: readonly string[],
  expected?: { readonly nonce?: string; readonly appVersion?: string; readonly executableSha256?: string },
): ParserTraceReading {
  const fail = (unavailable: string): ParserTraceReading => ({ unavailable })
  if (look.logSwitch !== "StartDebugLoggingAutomatically") {
    return fail("iTerm2 debug logging (StartDebugLoggingAutomatically) was not enabled for this run")
  }
  if (look.logFile !== "debuglog.txt" || !look.entries || !look.known || !look.unknownSlot || !look.slots) {
    return fail(look.note ?? "iTerm2 debug log did not produce a fenced reading for this run")
  }
  if (expected?.nonce && look.nonce !== expected.nonce) {
    return fail(`iTerm2 debug log nonce mismatch (${look.nonce} != ${expected.nonce})`)
  }
  if (expected?.appVersion && look.appVersion !== expected.appVersion) {
    return fail(`iTerm2 debug log version mismatch (${look.appVersion ?? "missing"} != ${expected.appVersion})`)
  }
  if (expected?.executableSha256 && look.executableSha256 !== expected.executableSha256) {
    return fail("iTerm2 debug log executable hash mismatch")
  }
  if (!look.startFence || !look.finalFence) {
    return fail("iTerm2 debug log record lacks its start/end fence markers")
  }
  if (!sliceBetweenFences(look.entries, look.startFence, look.finalFence)) {
    return fail("iTerm2 debug log entries are not bounded by this run's start and end fences")
  }

  // The log was asked about other commands only: then it has nothing to say here, and the row's own test decides.
  const slotByBody = new Map(look.slots.map((slot) => [slot.body, slot]))
  if (commands.length === 0 || !commands.every((body) => slotByBody.has(body))) {
    return { unavailable: "iTerm2's debug log was not asked about this command", asked: false }
  }

  const knownBelPayload = `${look.known.index};${look.known.sentBel}`
  const knownStPayload = `${look.known.index};${look.known.sentSt}`
  const knownBel = verdictInSlot(look.entries, look.known.belStart, look.known.belEnd, knownBelPayload, "known-rgb")
  const knownSt = verdictInSlot(look.entries, look.known.stStart, look.known.stEnd, knownStPayload, "known-rgb")

  const unknownBel = verdictInSlot(
    look.entries,
    look.unknownSlot.belStart,
    look.unknownSlot.belEnd,
    look.unknownSlot.payload,
    "unsupported",
  )
  const unknownSt = verdictInSlot(
    look.entries,
    look.unknownSlot.stStart,
    look.unknownSlot.stEnd,
    look.unknownSlot.payload,
    "unsupported",
  )

  const tracedCommands: TracedCommand[] = commands.map((body) => {
    const slot = slotByBody.get(body)
    if (!slot) return { body }
    const bel = verdictInSlot(look.entries!, slot.belStart, slot.belEnd, slot.payload, "unsupported")
    const st = verdictInSlot(look.entries!, slot.stStart, slot.stEnd, slot.payload, "unsupported")
    return { body, ...(bel && { bel }), ...(st && { st }) }
  })

  return {
    source: "iTerm2",
    cardNote: ITERM2_LOG_NOT_HANDLED,
    known: {
      body: `4;${look.known.index};${look.known.sentBel}`,
      ...(knownBel && { bel: knownBel }),
      ...(knownSt && { st: knownSt }),
      effect: look.known.effect,
    },
    unknown: {
      body: `${look.unknownSlot.id};${look.unknownSlot.payload}`,
      ...(unknownBel && { bel: unknownBel }),
      ...(unknownSt && { st: unknownSt }),
    },
    commands: tracedCommands,
  }
}

/** Query the live controlling TTY with a bounded read (used by the `--send` pre-session inside iTerm2). */
async function queryTty(sequence: string, pattern: RegExp, timeoutMs = 2_000): Promise<RegExpExecArray | undefined> {
  return new Promise((resolve) => {
    let buffer = ""
    let done = false
    const finish = (match: RegExpExecArray | undefined) => {
      if (done) return
      done = true
      clearTimeout(timer)
      process.stdin.off("data", onData)
      resolve(match)
    }
    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const match = pattern.exec(buffer)
      if (match) finish(match)
    }
    const timer = setTimeout(() => finish(undefined), timeoutMs)
    process.stdin.on("data", onData)
    process.stdout.write(sequence)
  })
}

async function runCli(argv: readonly string[]): Promise<void> {
  const mode = argv[0]
  if (mode === "--send") {
    const [planOut, nonce, ...commands] = argv.slice(1)
    if (!planOut || !nonce || commands.length === 0) {
      throw new Error("Usage: iterm2-parser-log.ts --send <planOut> <nonce> <oscBody>...")
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error("iTerm2 debug-log sender requires a live controlling TTY")
    }
    process.stdin.setRawMode(true)
    process.stdin.resume()
    try {
      const plan = await runITerm2DebugLogSender({
        nonce,
        commands,
        send: async (output) => {
          const match = await queryTty(`${output}\x1b[6n`, /\x1b\[\d+;\d+R/, 2_000)
          if (!match) throw new Error("iTerm2 did not answer CSI 6 n after debug-log probe sequence")
        },
        queryColor200: async (terminator) => {
          const match = await queryTty(
            `\x1b]4;${KNOWN_COLOR_INDEX};?${terminator}`,
            /\x1b\]4;200;(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i,
            2_000,
          )
          return match?.[1]
        },
      })
      writeFileSync(planOut, JSON.stringify(plan, null, 2), { mode: 0o600 })
    } finally {
      try {
        process.stdin.setRawMode(false)
      } catch {
        // Ignore raw-mode restore errors on disconnect.
      }
      process.stdin.pause()
    }
    return
  }
  if (mode === "--extract") {
    const [logPath, planPath, outPath, executableSha256] = argv.slice(1)
    if (!logPath || !planPath || !outPath) {
      throw new Error("Usage: iterm2-parser-log.ts --extract <logPath> <planPath> <outPath> [executableSha256]")
    }
    const plan = JSON.parse(readFileSync(planPath, "utf8")) as ITerm2DebugLogPlan
    const look = extractAndDeleteITerm2DebugLogFile(logPath, plan, executableSha256 || undefined)
    writeFileSync(outPath, JSON.stringify(look, null, 2), { mode: 0o600 })
    return
  }
  throw new Error(`Unknown mode: ${mode ?? "(none)"}`)
}

if (import.meta.main) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
