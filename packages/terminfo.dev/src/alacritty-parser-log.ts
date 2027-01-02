/**
 * What Alacritty's own VTE parser debug log records about unhandled OSC commands on macOS (#34529 Piece 129).
 *
 * Verified in alacritty 0.17.0 (`alacritty/src/cli.rs:58-63, 101, 113-130`, `alacritty/src/logging.rs:37-58, 132-181`,
 * and locked `vte 0.15.0` `src/ansi.rs:1332-1341`):
 * - `-vv` sets `LevelFilter::Debug` on macOS identically to Linux (default without `-vv` is `LevelFilter::Warn`).
 * - `ALACRITTY_EXTRA_LOG_TARGETS=vte` allows crate target `vte`, writing lines of the form
 *   `[<secs>.<nanos>s] [DEBUG] [vte] [unhandled osc_dispatch]: [[<quoted-chars>],...] at line <N>`
 *   to stdout (and `$TMPDIR/Alacritty-<pid>.log`), where each `;`-separated OSC parameter is bracketed with each
 *   character quoted (`['1''1''3'],`).
 * - Known OSC 2 (window title) is handled by `alacritty_terminal` and never reaches `[unhandled osc_dispatch]`.
 * - Unknown OSC 7999 and unimplemented OSC 113/114/117/119 fall through to `vte`'s `[unhandled osc_dispatch]`.
 *
 * Privacy: Alacritty's raw stdout log can hold host temp paths (`Created log file at "..."`), window/config lines,
 * and unrelated debug output. This module extracts ONLY `[DEBUG] [vte] [unhandled osc_dispatch]` entries strictly
 * between this run's own start and final fences whose parameter tuples match commands sent by this test. The raw
 * capture file lives in a private 0700 folder outside `$OUT`, is never copied to `$OUT`, never printed, and never
 * uploaded; it is unlinked immediately in `finally`.
 */
import { createHash } from "node:crypto"
import { readFileSync, unlinkSync } from "node:fs"
import {
  ALACRITTY_LOG_NOT_HANDLED,
  ALACRITTY_LOG_SWITCH,
  type ParserTraceReading,
  type TracedCommand,
} from "@terminfo/probe-defs"

export interface AlacrittyFenceMarker {
  readonly id: number
  readonly label: string
}

export interface AlacrittyVteLogEntry {
  readonly kind: "unhandled"
  readonly params: readonly string[]
}

export interface AlacrittyLogSlot {
  readonly body: string
  readonly params: readonly string[]
  readonly belStart: AlacrittyFenceMarker
  readonly belEnd: AlacrittyFenceMarker
  readonly stStart: AlacrittyFenceMarker
  readonly stEnd: AlacrittyFenceMarker
}

export interface AlacrittyLogControlSlots {
  readonly osc2: {
    readonly belBody: string
    readonly belParams: readonly string[]
    readonly stBody: string
    readonly stParams: readonly string[]
    readonly belStart: AlacrittyFenceMarker
    readonly belEnd: AlacrittyFenceMarker
    readonly stStart: AlacrittyFenceMarker
    readonly stEnd: AlacrittyFenceMarker
  }
  readonly osc7999: AlacrittyLogSlot
}

export interface AlacrittyParserLogPlan {
  readonly nonce: string
  readonly markerBase: number
  readonly logSwitch: typeof ALACRITTY_LOG_SWITCH
  readonly startFence: AlacrittyFenceMarker
  readonly finalFence: AlacrittyFenceMarker
  readonly fences: readonly AlacrittyFenceMarker[]
  readonly controls: AlacrittyLogControlSlots
  readonly slots: readonly AlacrittyLogSlot[]
  readonly positionAnswersOk: boolean
  readonly positionAnswerCount: number
}

export interface AlacrittyParserLogLook {
  readonly app: "Alacritty"
  readonly nonce: string
  readonly logSwitch: typeof ALACRITTY_LOG_SWITCH | "not-enabled"
  readonly logFile: "stdout" | "absent" | "unreadable"
  readonly positionAnswersOk: boolean
  readonly positionAnswerCount?: number
  readonly startFence?: AlacrittyFenceMarker
  readonly finalFence?: AlacrittyFenceMarker
  readonly controls?: AlacrittyLogControlSlots
  readonly slots?: readonly AlacrittyLogSlot[]
  /** Parsed `[DEBUG] [vte] [unhandled osc_dispatch]` entries strictly between start and final fences, for sent commands only. */
  readonly entries?: readonly AlacrittyVteLogEntry[]
  readonly matchedLineCount?: number
  readonly note?: string
}

/** Its words are fixed: they reach the collector's log, which is uploaded, so no path and no system message. */
export class AlacrittyLogLeftBehind extends Error {
  constructor() {
    super("Alacritty's private debug log couldn't be removed")
  }
}

const MARKER_BASE_MIN = 60_000
const MARKER_BASE_SPAN = 29_000

const DEFAULT_WAIT_MS = 5_000
const DEFAULT_POLL_MS = 100

const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g
const ALACRITTY_VTE_DEBUG_RE = /^(?:\[\d+\.\d+s\]\s+)?\[DEBUG\]\s+\[vte\]\s+(.*)$/
const UNHANDLED_OSC_RE = /^\[unhandled osc_dispatch\]:\s*\[([^\n]*)\](?:\s+at line \d+)?$/

/** Deterministic per-run base OSC number far from any known OSC code (fences = base + 1 + k). */
export function alacrittyLogMarkerBase(nonce: string): number {
  const digest = createHash("sha256").update(`alacritty:${nonce}`).digest()
  return MARKER_BASE_MIN + (digest.readUInt32BE(0) % MARKER_BASE_SPAN)
}

function fenceFor(markerBase: number, nonce: string, index: number): AlacrittyFenceMarker {
  return { id: markerBase + 1 + index, label: `${nonce}-m${index}` }
}

function paramsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false
  }
  return true
}

function paramsKey(params: readonly string[]): string {
  return JSON.stringify(params)
}

/**
 * Decode one bracketed VTE `osc_dispatch` parameter chunk (e.g. `'1''1''3'` -> `"113"`, empty -> `""`).
 * Returns `undefined` if any non-quoted characters appear.
 */
function decodeQuotedChars(chunk: string): string | undefined {
  let out = ""
  let pos = 0
  while (pos < chunk.length) {
    if (chunk[pos] !== "'") return undefined
    pos += 1
    if (pos >= chunk.length) return undefined
    if (chunk[pos] === "\\") {
      pos += 1
      if (pos >= chunk.length) return undefined
      const esc = chunk[pos]!
      if (esc === "'" || esc === "\\") out += esc
      else if (esc === "t") out += "\t"
      else if (esc === "r") out += "\r"
      else if (esc === "n") out += "\n"
      else return undefined
      pos += 1
    } else {
      const ch = chunk[pos]!
      if (ch === "'") return undefined
      out += ch
      pos += 1
    }
    if (chunk[pos] !== "'") return undefined
    pos += 1
  }
  return out
}

/**
 * Parse `vte 0.15.0` `[unhandled osc_dispatch]: [<inner>]` params:
 * consecutive `[<quoted-chars>]` items separated by `,` with optional trailing `,`
 * (e.g. `['1''1''3'],` -> `["113"]`, `['6''0''0''0''1'],['a''b'],` -> `["60001", "ab"]`).
 */
export function parseAlacrittyUnhandledParams(inner: string): readonly string[] | undefined {
  if (!inner) return undefined
  const params: string[] = []
  let pos = 0
  while (pos < inner.length) {
    if (inner[pos] !== "[") return undefined
    const close = inner.indexOf("]", pos + 1)
    if (close < 0) return undefined
    const decoded = decodeQuotedChars(inner.slice(pos + 1, close))
    if (decoded === undefined) return undefined
    params.push(decoded)
    pos = close + 1
    if (pos < inner.length) {
      if (inner[pos] !== ",") return undefined
      pos += 1
    }
  }
  return params.length > 0 ? params : undefined
}

/**
 * Parse ONLY `[DEBUG] [vte] [unhandled osc_dispatch]` lines from raw Alacritty stdout output.
 * All other log lines (startup, temp log path, config, window/winit events) are discarded.
 */
export function parseAlacrittyVteLogEntries(rawLog: string): {
  readonly entries: readonly AlacrittyVteLogEntry[]
  readonly matchedLineCount: number
} {
  const entries: AlacrittyVteLogEntry[] = []
  for (const rawLine of rawLog.split(/\r?\n/)) {
    const clean = rawLine.replace(ANSI_SGR_RE, "").trim()
    if (!clean) continue
    const prefix = ALACRITTY_VTE_DEBUG_RE.exec(clean)
    if (!prefix) continue
    const unhandled = UNHANDLED_OSC_RE.exec(prefix[1]!)
    if (!unhandled) continue
    const params = parseAlacrittyUnhandledParams(unhandled[1]!)
    if (params) entries.push({ kind: "unhandled", params })
  }
  return { entries, matchedLineCount: entries.length }
}

function isFenceEntry(entry: AlacrittyVteLogEntry, fence: AlacrittyFenceMarker): boolean {
  return entry.params.length === 2 && entry.params[0] === String(fence.id) && entry.params[1] === fence.label
}

function findFenceIndex(entries: readonly AlacrittyVteLogEntry[], fence: AlacrittyFenceMarker, fromIndex = 0): number {
  for (let i = fromIndex; i < entries.length; i++) {
    if (isFenceEntry(entries[i]!, fence)) return i
  }
  return -1
}

function sliceBetweenFences(
  entries: readonly AlacrittyVteLogEntry[],
  startFence: AlacrittyFenceMarker,
  endFence: AlacrittyFenceMarker,
): readonly AlacrittyVteLogEntry[] | undefined {
  const startIdx = findFenceIndex(entries, startFence, 0)
  if (startIdx < 0) return undefined
  const endIdx = findFenceIndex(entries, endFence, startIdx + 1)
  if (endIdx <= startIdx) return undefined
  return entries.slice(startIdx + 1, endIdx)
}

/**
 * Extract ONLY `[DEBUG] [vte] [unhandled osc_dispatch]` entries strictly between this run's start and final fences,
 * keeping only OSC parameter tuples sent by this test.
 */
export function extractAlacrittyParserLogLook(rawLog: string, plan: AlacrittyParserLogPlan): AlacrittyParserLogLook {
  const logFile = "stdout"
  const { entries, matchedLineCount } = parseAlacrittyVteLogEntries(rawLog)
  const startIdx = findFenceIndex(entries, plan.startFence, 0)
  const endIdx = startIdx >= 0 ? findFenceIndex(entries, plan.finalFence, startIdx + 1) : -1

  if (startIdx < 0 || endIdx <= startIdx) {
    return {
      app: "Alacritty",
      nonce: plan.nonce,
      logSwitch: plan.logSwitch,
      logFile,
      positionAnswersOk: plan.positionAnswersOk,
      positionAnswerCount: plan.positionAnswerCount,
      startFence: plan.startFence,
      finalFence: plan.finalFence,
      controls: plan.controls,
      slots: plan.slots,
      matchedLineCount,
      note: `this run's fence markers did not appear in order among ${matchedLineCount} vte debug lines`,
    }
  }

  const allowedParams = new Set<string>([
    ...plan.fences.map((fence) => paramsKey([String(fence.id), fence.label])),
    paramsKey(plan.controls.osc2.belParams),
    paramsKey(plan.controls.osc2.stParams),
    paramsKey(plan.controls.osc7999.params),
    ...plan.slots.map((slot) => paramsKey(slot.params)),
  ])

  const scoped = entries.slice(startIdx, endIdx + 1).filter((entry) => allowedParams.has(paramsKey(entry.params)))

  return {
    app: "Alacritty",
    nonce: plan.nonce,
    logSwitch: plan.logSwitch,
    logFile,
    positionAnswersOk: plan.positionAnswersOk,
    positionAnswerCount: plan.positionAnswerCount,
    startFence: plan.startFence,
    finalFence: plan.finalFence,
    controls: plan.controls,
    slots: plan.slots,
    entries: scoped,
    matchedLineCount,
  }
}

/**
 * Send fenced controls (`OSC 2` known, `OSC 7999` unknown) and target commands (each with BEL and ESC \,
 * requiring a `CSI row;col R` position answer after every send), read Alacritty's private raw stdout log,
 * extract ONLY this run's fenced whitelist entries, and delete the raw capture file immediately in `finally`.
 */
export async function lookAtAlacrittyParserLog(options: {
  readonly nonce: string
  readonly commands: readonly string[]
  readonly logSwitch: string | undefined
  readonly rawLogPath?: string
  readonly readRawLog?: () => string | undefined
  readonly removeRawLog?: (path: string) => void
  readonly send: (output: string) => Promise<boolean>
  readonly waitMs?: number
  readonly pollMs?: number
}): Promise<AlacrittyParserLogLook> {
  const { nonce, commands, logSwitch, rawLogPath, send } = options
  const removeRawLog = options.removeRawLog ?? unlinkSync
  const cleanupRawLog = () => {
    if (!rawLogPath) return
    try {
      removeRawLog(rawLogPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw new AlacrittyLogLeftBehind()
    }
  }

  try {
    if (logSwitch !== ALACRITTY_LOG_SWITCH) {
      return {
        app: "Alacritty",
        nonce,
        logSwitch: "not-enabled",
        logFile: "absent",
        positionAnswersOk: false,
        note: `Alacritty debug logging (${ALACRITTY_LOG_SWITCH}) was not enabled for this run`,
      }
    }

    const markerBase = alacrittyLogMarkerBase(nonce)
    const fences: AlacrittyFenceMarker[] = []
    let positionAnswersOk = true
    let positionAnswerCount = 0

    const sendChecked = async (output: string): Promise<boolean> => {
      const answered = await send(output)
      if (answered) positionAnswerCount += 1
      else positionAnswersOk = false
      return answered
    }

    const emitFence = async (terminator: "\x07" | "\x1b\\"): Promise<AlacrittyFenceMarker> => {
      const fence = fenceFor(markerBase, nonce, fences.length)
      fences.push(fence)
      await sendChecked(`\x1b]${fence.id};${fence.label}${terminator}`)
      return fence
    }

    const sendFencedSlot = async (
      body: string,
      prev: AlacrittyFenceMarker,
    ): Promise<{ slot: AlacrittyLogSlot; last: AlacrittyFenceMarker }> => {
      const belStart = prev
      await sendChecked(`\x1b]${body}\x07`)
      const belEnd = await emitFence("\x07")
      const stStart = belEnd
      await sendChecked(`\x1b]${body}\x1b\\`)
      const stEnd = await emitFence("\x1b\\")
      return {
        slot: { body, params: body.split(";"), belStart, belEnd, stStart, stEnd },
        last: stEnd,
      }
    }

    const startFence = await emitFence("\x07")
    const osc2BelBody = `2;terminfo-alacritty-osc2-bel-${nonce}`
    const osc2StBody = `2;terminfo-alacritty-osc2-st-${nonce}`
    const osc2BelStart = startFence
    await sendChecked(`\x1b]${osc2BelBody}\x07`)
    const osc2BelEnd = await emitFence("\x07")
    const osc2StStart = osc2BelEnd
    await sendChecked(`\x1b]${osc2StBody}\x1b\\`)
    const osc2StEnd = await emitFence("\x1b\\")

    const c7999 = await sendFencedSlot("7999", osc2StEnd)

    let previous = c7999.last
    const uniqueCommands = [...new Set(commands)]
    const slots: AlacrittyLogSlot[] = []
    for (const body of uniqueCommands) {
      const sent = await sendFencedSlot(body, previous)
      slots.push(sent.slot)
      previous = sent.last
    }
    const finalFence = previous

    const plan: AlacrittyParserLogPlan = {
      nonce,
      markerBase,
      logSwitch: ALACRITTY_LOG_SWITCH,
      startFence,
      finalFence,
      fences,
      controls: {
        osc2: {
          belBody: osc2BelBody,
          belParams: osc2BelBody.split(";"),
          stBody: osc2StBody,
          stParams: osc2StBody.split(";"),
          belStart: osc2BelStart,
          belEnd: osc2BelEnd,
          stStart: osc2StStart,
          stEnd: osc2StEnd,
        },
        osc7999: c7999.slot,
      },
      slots,
      positionAnswersOk,
      positionAnswerCount,
    }

    if (!positionAnswersOk) {
      return {
        app: "Alacritty",
        nonce,
        logSwitch: ALACRITTY_LOG_SWITCH,
        logFile: "absent",
        positionAnswersOk: false,
        positionAnswerCount,
        startFence,
        finalFence,
        controls: plan.controls,
        slots,
        note: "Alacritty did not return a CSI 6 n position answer after every debug-log sequence",
      }
    }

    const readRawLog =
      options.readRawLog ??
      (() => {
        if (!rawLogPath) return undefined
        try {
          return readFileSync(rawLogPath, "utf8")
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined
          throw error
        }
      })

    const deadline = Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS)
    let bestUnfenced: AlacrittyParserLogLook | undefined
    while (true) {
      let content: string | undefined
      try {
        content = readRawLog()
      } catch {
        return {
          app: "Alacritty",
          nonce,
          logSwitch: ALACRITTY_LOG_SWITCH,
          logFile: "unreadable",
          positionAnswersOk,
          positionAnswerCount,
          startFence,
          finalFence,
          controls: plan.controls,
          slots,
          note: "Alacritty's private debug log could not be read",
        }
      }
      if (content !== undefined) {
        const extracted = extractAlacrittyParserLogLook(content, plan)
        if (extracted.entries !== undefined) return extracted
        bestUnfenced = extracted
      }
      if (Date.now() >= deadline) break
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? DEFAULT_POLL_MS))
    }

    return (
      bestUnfenced ?? {
        app: "Alacritty",
        nonce,
        logSwitch: ALACRITTY_LOG_SWITCH,
        logFile: "absent",
        positionAnswersOk,
        positionAnswerCount,
        startFence,
        finalFence,
        controls: plan.controls,
        slots,
        note: "Alacritty's private debug log file was absent",
      }
    )
  } finally {
    cleanupRawLog()
  }
}

function observeSlotVerdict(
  entries: readonly AlacrittyVteLogEntry[],
  startFence: AlacrittyFenceMarker,
  endFence: AlacrittyFenceMarker,
  expectedParams: readonly string[],
): "OK" | "FAIL" | undefined {
  const between = sliceBetweenFences(entries, startFence, endFence)
  if (!between) return undefined
  if (between.length === 0) return "OK"
  if (between.length === 1 && paramsEqual(between[0]!.params, expectedParams)) return "FAIL"
  return undefined
}

/** Convert an extracted `AlacrittyParserLogLook` into the `ParserTraceReading` graded by `gradeParserTrace`. */
export function alacrittyParserTraceReading(
  look: AlacrittyParserLogLook,
  commands: readonly string[],
  expected?: { readonly nonce?: string },
): ParserTraceReading {
  const fail = (unavailable: string): ParserTraceReading => ({ unavailable })
  if (look.logSwitch !== ALACRITTY_LOG_SWITCH) {
    return fail(`Alacritty debug logging (${ALACRITTY_LOG_SWITCH}) was not enabled for this run`)
  }
  if (!look.positionAnswersOk) {
    return fail(look.note ?? "Alacritty did not return a CSI 6 n position answer after every debug-log sequence")
  }
  if (
    look.logFile !== "stdout" ||
    !look.entries ||
    !look.controls ||
    !look.slots ||
    !look.startFence ||
    !look.finalFence
  ) {
    return fail(look.note ?? "Alacritty's VTE debug log did not produce a fenced reading for this run")
  }
  if (expected?.nonce && look.nonce !== expected.nonce) {
    return fail(`Alacritty debug log nonce mismatch (${look.nonce} != ${expected.nonce})`)
  }
  if (!sliceBetweenFences(look.entries, look.startFence, look.finalFence)) {
    return fail("Alacritty debug log entries are not bounded by this run's start and final fences")
  }

  const slotByBody = new Map(look.slots.map((slot) => [slot.body, slot]))
  if (commands.length === 0 || !commands.every((body) => slotByBody.has(body))) {
    return { unavailable: "Alacritty's debug log was not asked about this command", asked: false }
  }

  const osc2Bel = observeSlotVerdict(
    look.entries,
    look.controls.osc2.belStart,
    look.controls.osc2.belEnd,
    look.controls.osc2.belParams,
  )
  const osc2St = observeSlotVerdict(
    look.entries,
    look.controls.osc2.stStart,
    look.controls.osc2.stEnd,
    look.controls.osc2.stParams,
  )
  const c7999Bel = observeSlotVerdict(
    look.entries,
    look.controls.osc7999.belStart,
    look.controls.osc7999.belEnd,
    look.controls.osc7999.params,
  )
  const c7999St = observeSlotVerdict(
    look.entries,
    look.controls.osc7999.stStart,
    look.controls.osc7999.stEnd,
    look.controls.osc7999.params,
  )

  const traced: TracedCommand[] = commands.map((body) => {
    const slot = slotByBody.get(body)
    if (!slot) return { body }
    const bel = observeSlotVerdict(look.entries!, slot.belStart, slot.belEnd, slot.params)
    const st = observeSlotVerdict(look.entries!, slot.stStart, slot.stEnd, slot.params)
    return {
      body,
      ...(bel && { bel }),
      ...(st && { st }),
    }
  })

  return {
    source: "Alacritty",
    cardNote: ALACRITTY_LOG_NOT_HANDLED,
    known: {
      body: "2",
      ...(osc2Bel && { bel: osc2Bel }),
      ...(osc2St && { st: osc2St }),
      effect: osc2Bel === "OK" && osc2St === "OK" && look.positionAnswersOk,
    },
    unknown: {
      body: "7999",
      ...(c7999Bel && { bel: c7999Bel }),
      ...(c7999St && { st: c7999St }),
    },
    commands: traced,
  }
}
