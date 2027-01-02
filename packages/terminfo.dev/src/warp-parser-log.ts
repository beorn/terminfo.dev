/**
 * What Warp's own ANSI parser debug log records about handled prompt markers and unhandled OSC/CSI commands
 * (#34529 Piece 62 & Piece 129 C11).
 *
 * Verified in warpdotdev/warp:
 * - `crates/warp_terminal/src/model/ansi/mod.rs:797-815` (`unhandled`) logs
 *   `debug!("[unhandled osc_dispatch]: [{}] at line {}", format_params(params), line!())` where
 *   `format_params` writes each `;`-separated OSC parameter as `[<bytes>],`.
 * - `crates/warp_terminal/src/model/ansi/mod.rs:1294-1301` (`csi_dispatch` `unhandled!`) logs
 *   `debug!("[Unhandled CSI] action={:?}, params={:?}, intermediates={:?}", action, params, intermediates)`.
 *   DECSACE (`CSI 2 * x`, `action='x', params=[2], intermediates=[42]`) hits `_ => unhandled!()` at `:1538`;
 *   SGR 59 (`CSI 59 m`, `action='m', params=[59], intermediates=[]`) hits `None => unhandled!()` at `:1430`
 *   (`control_sequence_parameters.rs:517-595` has no `[59]` arm).
 * - `crates/warp_terminal/src/model/ansi/mod.rs:824-837` handles `b"0" | b"2"` and returns before `unhandled`.
 * - `crates/warp_terminal/src/model/ansi/mod.rs:845-858` handles `b"7"` (so `extensions.osc7-cwd` is NOT
 *   decided by this log).
 * - `crates/warp_terminal/src/model/ansi/mod.rs:1020-1026` dispatches `b"133"` through `PromptMarker::try_from`
 *   (`control_sequence_parameters.rs:647-686`), logging `debug!("Received prompt marker: {marker:?}")` for
 *   `A`, `B`, and `P` (with optional `k=i`/`k=r`) and falling back to `unhandled(params)` for `C`, `D`, `Z`, etc.
 *   Note: `app/src/terminal/model/blocks.rs:4061-4069` drops prompt markers while `state != BlockState::BeforeExecution`,
 *   so `Received prompt marker` is neither a Yes nor a No for `133 A/B/P` — those rows stay Open while recording
 *   what the log says.
 * - `crates/warp_terminal/src/model/ansi/mod.rs:821-1282` has no `b"176"`, `b"440"`, `b"555"`, `b"633"`, `b"666"`,
 *   `b"3008"`, `b"5522"`, or `b"7999"` arm, so all of those fall through to `_ => unhandled(params)` at `:1281`.
 * - `crates/warp_logging/src/native.rs:600-632` initializes `env_logger` at `LevelFilter::Info`, overlays
 *   `RUST_LOG` via `parse_default_env()`, and writes to `stderr` when `CI` is set (or `~/Library/Logs/warp.log`
 *   otherwise). Neither `Cargo.toml` nor `app/Cargo.toml` sets `release_max_level_*`.
 *
 * Privacy: Warp's raw log can hold user commands, paths, and account data. This module extracts ONLY
 * `warp_terminal::model::ansi` debug lines strictly between this run's own start and final fences whose
 * parameters match commands sent by this test (plus fixed `PromptMarker` enum strings). The whole raw log is
 * never copied to `$OUT`, never printed, and never uploaded; any private stderr capture file is unlinked
 * immediately after extraction.
 */
import { createHash } from "node:crypto"
import { readFileSync, unlinkSync } from "node:fs"
import {
  WARP_LOG_NOT_HANDLED,
  WARP_LOG_SWITCH,
  WARP_SEMANTIC_PROMPTS_NOT_HANDLED,
  type ParserTraceReading,
  type TracedCommand,
} from "@terminfo/probe-defs"

export type WarpPromptMarkerValue = "StartPrompt { kind: Initial }" | "StartPrompt { kind: Right }" | "EndPrompt"

export type WarpAnsiLogEntry =
  | { readonly kind: "unhandled"; readonly params: readonly string[] }
  | {
      readonly kind: "unhandled-csi"
      readonly action: string
      readonly params: string
      readonly intermediates: readonly number[]
    }
  | { readonly kind: "prompt-marker"; readonly marker: WarpPromptMarkerValue }

export interface WarpCsiSpec {
  readonly body: string
  readonly sequence: string
  readonly action: string
  readonly params: string
  readonly intermediates: readonly number[]
}

export interface WarpCsiLogSlot {
  readonly body: string
  readonly action: string
  readonly params: string
  readonly intermediates: readonly number[]
  readonly start: WarpFenceMarker
  readonly end: WarpFenceMarker
}

export interface WarpCsiLogControlSlots {
  readonly knownCsi: WarpCsiLogSlot
  readonly unknownIntermediateCsi: WarpCsiLogSlot
  readonly unknownSgrCsi: WarpCsiLogSlot
}

export interface WarpFenceMarker {
  readonly id: number
  readonly label: string
}

export interface WarpLogSlot {
  readonly body: string
  readonly params: readonly string[]
  readonly belStart: WarpFenceMarker
  readonly belEnd: WarpFenceMarker
  readonly stStart: WarpFenceMarker
  readonly stEnd: WarpFenceMarker
}

export interface WarpLogControlSlots {
  readonly osc133A: WarpLogSlot
  readonly osc2: {
    readonly belBody: string
    readonly belParams: readonly string[]
    readonly stBody: string
    readonly stParams: readonly string[]
    readonly belStart: WarpFenceMarker
    readonly belEnd: WarpFenceMarker
    readonly stStart: WarpFenceMarker
    readonly stEnd: WarpFenceMarker
  }
  readonly osc133Z: WarpLogSlot
  readonly osc7999: WarpLogSlot
}

export interface WarpParserLogPlan {
  readonly nonce: string
  readonly markerBase: number
  readonly logSwitch: typeof WARP_LOG_SWITCH
  readonly startFence: WarpFenceMarker
  readonly finalFence: WarpFenceMarker
  readonly fences: readonly WarpFenceMarker[]
  readonly controls: WarpLogControlSlots
  readonly slots: readonly WarpLogSlot[]
  readonly csiControls?: WarpCsiLogControlSlots
  readonly csiSlots?: readonly WarpCsiLogSlot[]
  readonly positionAnswersOk: boolean
  readonly positionAnswerCount: number
}

export interface WarpParserLogLook {
  readonly app: "Warp"
  readonly nonce: string
  readonly logSwitch: typeof WARP_LOG_SWITCH | "not-enabled"
  readonly logFile: "stderr" | "absent"
  readonly positionAnswersOk: boolean
  readonly positionAnswerCount?: number
  readonly startFence?: WarpFenceMarker
  readonly finalFence?: WarpFenceMarker
  readonly controls?: WarpLogControlSlots
  readonly slots?: readonly WarpLogSlot[]
  readonly csiControls?: WarpCsiLogControlSlots
  readonly csiSlots?: readonly WarpCsiLogSlot[]
  /** Parsed `warp_terminal::model::ansi` entries strictly between this run's start and final fences, for sent commands only. */
  readonly entries?: readonly WarpAnsiLogEntry[]
  readonly matchedLineCount?: number
  readonly note?: string
}

/** Its words are fixed: they reach the collector's log, which is uploaded, so no path and no system message. */
export class WarpLogLeftBehind extends Error {
  constructor() {
    super("Warp's private debug log couldn't be removed")
  }
}

const MARKER_BASE_MIN = 60_000
const MARKER_BASE_SPAN = 29_000

const DEFAULT_WAIT_MS = 5_000
const DEFAULT_POLL_MS = 100

// Strip ANSI SGR color codes (`env_logger` `WriteStyle::Always` wraps `[DEBUG]` in green SGR on stderr).
const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g

// Match `format_for_terminal_output` (`HH:MM:SS.mmm [DEBUG] [optional target] msg`) or
// `format_for_file_output` (`YYYY-MM-DDTHH:MM:SSZ [DEBUG] [optional target] msg`).
// In release builds `target` is empty (`native.rs:99-104, 120-124`); in debug builds it is `[warp_terminal::model::ansi] `.
// Exclude whitespace in the optional target so release-build `[Unhandled CSI] ...` is never consumed as a target.
const WARP_DEBUG_PREFIX_RE = /^(?:\S+\s+)?\[DEBUG\]\s+(?:\[([^\s\]]+)\]\s+)?(.*)$/

const UNHANDLED_OSC_RE = /^\[unhandled osc_dispatch\]: \[([^\n]*)\](?:\s+at line \d+)?$/
const UNHANDLED_CSI_RE = /^\[Unhandled CSI\] action='([^'\\])', params=\[([0-9;:]*)\], intermediates=\[([0-9, ]*)\]$/
const PROMPT_MARKER_RE = /^Received prompt marker: (StartPrompt \{ kind: (?:Initial|Right) \}|EndPrompt)$/

const WARP_KNOWN_CSI_BODY = "CSI 0 m"
const WARP_UNKNOWN_INTERMEDIATE_CSI_BODY = "CSI 9999 * z"
const WARP_UNKNOWN_SGR_CSI_BODY = "CSI 9999 m"

const SEMANTIC_PROMPTS_COMMANDS = ["133;A", "133;B", "133;C", "133;D;0"] as const
const OSC633_VSCODE_COMMANDS = ["633;A", "633;B", "633;C", "633;D;0"] as const
const OSC633_VSCODE_REQUIRED = ["633;A", "633;C", "633;D;0"] as const

/** Deterministic per-run base OSC number far from any known OSC code (fences = base + 1 + k). */
export function warpLogMarkerBase(nonce: string): number {
  const digest = createHash("sha256").update(`warp:${nonce}`).digest()
  return MARKER_BASE_MIN + (digest.readUInt32BE(0) % MARKER_BASE_SPAN)
}

function fenceFor(markerBase: number, nonce: string, index: number): WarpFenceMarker {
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

function csiKey(action: string, params: string, intermediates: readonly number[]): string {
  return JSON.stringify([action, params, intermediates])
}

/**
 * Parse a CSI command label (`"CSI 2 * x"`, `"CSI 59 m"`, `"CSI 0 m"`, `"CSI 9999 * z"`) into its exact wire bytes
 * and the `vte::Perform::csi_dispatch` signature Warp logs in `[Unhandled CSI]`.
 */
export function parseWarpCsiCommand(body: string): WarpCsiSpec | undefined {
  const match = /^CSI (?:([0-9;:]+)\s+)?(?:([\x20-\x2f]+)\s+)?([\x40-\x7e])$/.exec(body)
  if (!match) return undefined
  const params = match[1] ?? ""
  const intermediateText = match[2] ?? ""
  const action = match[3]!
  const intermediates = [...intermediateText].map((ch) => ch.charCodeAt(0))
  return {
    body,
    sequence: `\x1b[${params}${intermediateText}${action}`,
    action,
    params,
    intermediates,
  }
}

function parseWarpCsiIntermediates(raw: string): readonly number[] | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const bytes: number[] = []
  for (const part of trimmed.split(",")) {
    const token = part.trim()
    if (!/^\d+$/.test(token)) return undefined
    const value = Number(token)
    if (!Number.isInteger(value) || value < 0 || value > 255) return undefined
    bytes.push(value)
  }
  return bytes
}

/**
 * Parse `format_params(params)` output inside `[unhandled osc_dispatch]: [<inner>]`:
 * consecutive `[<item>],` chunks (e.g. `[133],[C],` -> `["133", "C"]`, `[555],` -> `["555"]`).
 * Returns undefined if any non-conforming characters exist outside bracketed items.
 */
export function parseWarpUnhandledParams(inner: string): readonly string[] | undefined {
  if (!inner) return undefined
  const params: string[] = []
  let pos = 0
  while (pos < inner.length) {
    if (inner[pos] !== "[") return undefined
    const close = inner.indexOf("]", pos + 1)
    if (close < 0) return undefined
    params.push(inner.slice(pos + 1, close))
    pos = close + 1
    if (pos < inner.length) {
      if (inner[pos] !== ",") return undefined
      pos += 1
    }
  }
  return params.length > 0 ? params : undefined
}

/**
 * Parse ONLY `warp_terminal::model::ansi` debug lines (`[unhandled osc_dispatch]` and `Received prompt marker`)
 * from raw Warp log text. All other log lines (commands, paths, hooks, account/telemetry data) are discarded.
 */
export function parseWarpAnsiLogEntries(rawLog: string): {
  readonly entries: readonly WarpAnsiLogEntry[]
  readonly matchedLineCount: number
} {
  const entries: WarpAnsiLogEntry[] = []
  for (const rawLine of rawLog.split(/\r?\n/)) {
    const clean = rawLine.replace(ANSI_SGR_RE, "").trim()
    if (!clean) continue
    const prefix = WARP_DEBUG_PREFIX_RE.exec(clean)
    if (!prefix) continue
    const target = prefix[1]
    // If a target tag is present (debug builds), accept only `warp_terminal::model::ansi`.
    if (target !== undefined && target !== "warp_terminal::model::ansi") continue
    const body = prefix[2]!
    const unhandled = UNHANDLED_OSC_RE.exec(body)
    if (unhandled) {
      const params = parseWarpUnhandledParams(unhandled[1]!)
      if (params) entries.push({ kind: "unhandled", params })
      continue
    }
    const unhandledCsi = UNHANDLED_CSI_RE.exec(body)
    if (unhandledCsi) {
      const intermediates = parseWarpCsiIntermediates(unhandledCsi[3]!)
      if (intermediates !== undefined) {
        entries.push({
          kind: "unhandled-csi",
          action: unhandledCsi[1]!,
          params: unhandledCsi[2]!,
          intermediates,
        })
      }
      continue
    }
    const marker = PROMPT_MARKER_RE.exec(body)
    if (marker) {
      entries.push({ kind: "prompt-marker", marker: marker[1] as WarpPromptMarkerValue })
    }
  }
  return { entries, matchedLineCount: entries.length }
}

function isFenceEntry(entry: WarpAnsiLogEntry, fence: WarpFenceMarker): boolean {
  return (
    entry.kind === "unhandled" &&
    entry.params.length === 2 &&
    entry.params[0] === String(fence.id) &&
    entry.params[1] === fence.label
  )
}

function findFenceIndex(entries: readonly WarpAnsiLogEntry[], fence: WarpFenceMarker, fromIndex = 0): number {
  for (let i = fromIndex; i < entries.length; i++) {
    if (isFenceEntry(entries[i]!, fence)) return i
  }
  return -1
}

function sliceBetweenFences(
  entries: readonly WarpAnsiLogEntry[],
  startFence: WarpFenceMarker,
  endFence: WarpFenceMarker,
): readonly WarpAnsiLogEntry[] | undefined {
  const startIdx = findFenceIndex(entries, startFence, 0)
  if (startIdx < 0) return undefined
  const endIdx = findFenceIndex(entries, endFence, startIdx + 1)
  if (endIdx <= startIdx) return undefined
  return entries.slice(startIdx + 1, endIdx)
}

/**
 * Extract ONLY `warp_terminal::model::ansi` entries strictly between this run's start and final fences,
 * keeping only unhandled OSC param tuples WE sent plus fixed `PromptMarker` enum strings.
 * If either fence is missing or out of order, returns no entries so every row stays Open.
 */
export function extractWarpParserLogLook(rawLog: string, plan: WarpParserLogPlan): WarpParserLogLook {
  const logFile = "stderr"
  const { entries, matchedLineCount } = parseWarpAnsiLogEntries(rawLog)
  const startIdx = findFenceIndex(entries, plan.startFence, 0)
  const endIdx = startIdx >= 0 ? findFenceIndex(entries, plan.finalFence, startIdx + 1) : -1

  if (startIdx < 0 || endIdx <= startIdx) {
    return {
      app: "Warp",
      nonce: plan.nonce,
      logSwitch: plan.logSwitch,
      logFile,
      positionAnswersOk: plan.positionAnswersOk,
      positionAnswerCount: plan.positionAnswerCount,
      startFence: plan.startFence,
      finalFence: plan.finalFence,
      controls: plan.controls,
      slots: plan.slots,
      ...(plan.csiControls && { csiControls: plan.csiControls }),
      ...(plan.csiSlots && { csiSlots: plan.csiSlots }),
      matchedLineCount,
      note: `this run's fence markers did not appear in order among ${matchedLineCount} warp_terminal::model::ansi debug lines`,
    }
  }

  const allowedParams = new Set<string>([
    ...plan.fences.map((fence) => paramsKey([String(fence.id), fence.label])),
    paramsKey(plan.controls.osc133A.params),
    paramsKey(plan.controls.osc2.belParams),
    paramsKey(plan.controls.osc2.stParams),
    paramsKey(plan.controls.osc133Z.params),
    paramsKey(plan.controls.osc7999.params),
    ...plan.slots.map((slot) => paramsKey(slot.params)),
  ])
  const allowedCsi = new Set<string>([
    ...(plan.csiControls
      ? [
          csiKey(
            plan.csiControls.knownCsi.action,
            plan.csiControls.knownCsi.params,
            plan.csiControls.knownCsi.intermediates,
          ),
          csiKey(
            plan.csiControls.unknownIntermediateCsi.action,
            plan.csiControls.unknownIntermediateCsi.params,
            plan.csiControls.unknownIntermediateCsi.intermediates,
          ),
          csiKey(
            plan.csiControls.unknownSgrCsi.action,
            plan.csiControls.unknownSgrCsi.params,
            plan.csiControls.unknownSgrCsi.intermediates,
          ),
        ]
      : []),
    ...(plan.csiSlots ?? []).map((slot) => csiKey(slot.action, slot.params, slot.intermediates)),
  ])

  const scoped = entries.slice(startIdx, endIdx + 1).filter((entry) => {
    if (entry.kind === "prompt-marker") return true
    if (entry.kind === "unhandled-csi") {
      return allowedCsi.has(csiKey(entry.action, entry.params, entry.intermediates))
    }
    return allowedParams.has(paramsKey(entry.params))
  })

  return {
    app: "Warp",
    nonce: plan.nonce,
    logSwitch: plan.logSwitch,
    logFile,
    positionAnswersOk: plan.positionAnswersOk,
    positionAnswerCount: plan.positionAnswerCount,
    startFence: plan.startFence,
    finalFence: plan.finalFence,
    controls: plan.controls,
    slots: plan.slots,
    ...(plan.csiControls && { csiControls: plan.csiControls }),
    ...(plan.csiSlots && { csiSlots: plan.csiSlots }),
    entries: scoped,
    matchedLineCount,
  }
}

/**
 * Send fenced controls (`133;A`, `OSC 2`, `133;Z`, `OSC 7999`) and target commands (each with BEL and ESC \,
 * requiring a `CSI row;col R` position answer after every send), read Warp's ANSI debug log, extract ONLY
 * this run's fenced whitelist entries, and delete any private raw stderr capture file immediately.
 */
export async function lookAtWarpParserLog(options: {
  readonly nonce: string
  readonly commands: readonly string[]
  readonly logSwitch: string | undefined
  readonly rawLogPath?: string
  /** The run's own stderr file and nothing else; undefined while it doesn't exist yet. */
  readonly readRawLog?: () => string | undefined
  readonly removeRawLog?: (path: string) => void
  readonly send: (output: string) => Promise<boolean>
  readonly waitMs?: number
  readonly pollMs?: number
}): Promise<WarpParserLogLook> {
  const { nonce, commands, logSwitch, rawLogPath, send } = options
  const removeRawLog = options.removeRawLog ?? unlinkSync
  const cleanupRawLog = () => {
    if (!rawLogPath) return
    try {
      removeRawLog(rawLogPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw new WarpLogLeftBehind()
    }
  }

  try {
    if (logSwitch !== WARP_LOG_SWITCH) {
      return {
        app: "Warp",
        nonce,
        logSwitch: "not-enabled",
        logFile: "absent",
        positionAnswersOk: false,
        note: `Warp debug logging (${WARP_LOG_SWITCH}) was not enabled for this run`,
      }
    }

    const markerBase = warpLogMarkerBase(nonce)
    const fences: WarpFenceMarker[] = []
    let positionAnswersOk = true
    let positionAnswerCount = 0

    const sendChecked = async (output: string): Promise<boolean> => {
      const answered = await send(output)
      if (answered) positionAnswerCount += 1
      else positionAnswersOk = false
      return answered
    }

    const emitFence = async (terminator: "\x07" | "\x1b\\"): Promise<WarpFenceMarker> => {
      const fence = fenceFor(markerBase, nonce, fences.length)
      fences.push(fence)
      await sendChecked(`\x1b]${fence.id};${fence.label}${terminator}`)
      return fence
    }

    const sendFencedSlot = async (
      body: string,
      prev: WarpFenceMarker,
    ): Promise<{ slot: WarpLogSlot; last: WarpFenceMarker }> => {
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

    const sendFencedCsiSlot = async (
      spec: WarpCsiSpec,
      prev: WarpFenceMarker,
    ): Promise<{ slot: WarpCsiLogSlot; last: WarpFenceMarker }> => {
      const start = prev
      await sendChecked(spec.sequence)
      const end = await emitFence("\x07")
      return {
        slot: {
          body: spec.body,
          action: spec.action,
          params: spec.params,
          intermediates: spec.intermediates,
          start,
          end,
        },
        last: end,
      }
    }

    const startFence = await emitFence("\x07")
    const c133a = await sendFencedSlot("133;A", startFence)

    const osc2BelBody = `2;terminfo-warp-osc2-bel-${nonce}`
    const osc2StBody = `2;terminfo-warp-osc2-st-${nonce}`
    const osc2BelStart = c133a.last
    await sendChecked(`\x1b]${osc2BelBody}\x07`)
    const osc2BelEnd = await emitFence("\x07")
    const osc2StStart = osc2BelEnd
    await sendChecked(`\x1b]${osc2StBody}\x1b\\`)
    const osc2StEnd = await emitFence("\x1b\\")

    const c133z = await sendFencedSlot("133;Z", osc2StEnd)
    const c7999 = await sendFencedSlot("7999", c133z.last)

    let previous = c7999.last
    const uniqueCommands = [...new Set(commands)]
    const oscCommands = uniqueCommands.filter((body) => !body.startsWith("CSI "))
    const csiCommands = uniqueCommands.filter((body) => body.startsWith("CSI "))
    const slots: WarpLogSlot[] = []
    for (const body of oscCommands) {
      const sent = await sendFencedSlot(body, previous)
      slots.push(sent.slot)
      previous = sent.last
    }
    let csiControls: WarpCsiLogControlSlots | undefined
    let csiSlots: WarpCsiLogSlot[] | undefined
    if (csiCommands.length > 0) {
      const knownSpec = parseWarpCsiCommand(WARP_KNOWN_CSI_BODY)!
      const unknownInterSpec = parseWarpCsiCommand(WARP_UNKNOWN_INTERMEDIATE_CSI_BODY)!
      const unknownSgrSpec = parseWarpCsiCommand(WARP_UNKNOWN_SGR_CSI_BODY)!
      const knownSent = await sendFencedCsiSlot(knownSpec, previous)
      const unknownInterSent = await sendFencedCsiSlot(unknownInterSpec, knownSent.last)
      const unknownSgrSent = await sendFencedCsiSlot(unknownSgrSpec, unknownInterSent.last)
      csiControls = {
        knownCsi: knownSent.slot,
        unknownIntermediateCsi: unknownInterSent.slot,
        unknownSgrCsi: unknownSgrSent.slot,
      }
      previous = unknownSgrSent.last
      csiSlots = []
      for (const body of csiCommands) {
        const spec = parseWarpCsiCommand(body)
        if (!spec) continue
        const sent = await sendFencedCsiSlot(spec, previous)
        csiSlots.push(sent.slot)
        previous = sent.last
      }
    }
    const finalFence = previous

    const plan: WarpParserLogPlan = {
      nonce,
      markerBase,
      logSwitch: WARP_LOG_SWITCH,
      startFence,
      finalFence,
      fences,
      controls: {
        osc133A: c133a.slot,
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
        osc133Z: c133z.slot,
        osc7999: c7999.slot,
      },
      slots,
      ...(csiControls && { csiControls }),
      ...(csiSlots && { csiSlots }),
      positionAnswersOk,
      positionAnswerCount,
    }

    if (!positionAnswersOk) {
      return {
        app: "Warp",
        nonce,
        logSwitch: WARP_LOG_SWITCH,
        logFile: "absent",
        positionAnswersOk: false,
        positionAnswerCount,
        startFence,
        finalFence,
        controls: plan.controls,
        slots,
        ...(csiControls && { csiControls }),
        ...(csiSlots && { csiSlots }),
        note: "Warp did not return a CSI 6 n position answer after every debug-log sequence",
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
    let bestUnfenced: WarpParserLogLook | undefined
    while (true) {
      let content: string | undefined
      try {
        content = readRawLog()
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        return {
          app: "Warp",
          nonce,
          logSwitch: WARP_LOG_SWITCH,
          logFile: "absent",
          positionAnswersOk,
          positionAnswerCount,
          note: `Warp's debug log couldn't be read (${/^E[A-Z]+$/.test(code ?? "") ? code : "unknown reason"})`,
        }
      }
      if (content !== undefined) {
        const look = extractWarpParserLogLook(content, plan)
        if (look.entries) return look
        if (!bestUnfenced || (look.matchedLineCount ?? 0) > (bestUnfenced.matchedLineCount ?? 0)) bestUnfenced = look
      }
      if (Date.now() >= deadline) break
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? DEFAULT_POLL_MS))
    }

    if (bestUnfenced) return bestUnfenced
    return {
      app: "Warp",
      nonce,
      logSwitch: WARP_LOG_SWITCH,
      logFile: "absent",
      positionAnswersOk,
      positionAnswerCount,
      startFence,
      finalFence,
      controls: plan.controls,
      slots,
      note: "Warp ANSI debug log file was not found",
    }
  } finally {
    cleanupRawLog()
  }
}

interface SlotObservation {
  readonly verdict?: "OK" | "FAIL"
  readonly promptMarker?: WarpPromptMarkerValue
}

function expectedPromptMarker(body: string): WarpPromptMarkerValue | undefined {
  if (body === "133;A" || body === "133;P") return "StartPrompt { kind: Initial }"
  if (body === "133;B") return "EndPrompt"
  return undefined
}

function observeCommandSlot(
  entries: readonly WarpAnsiLogEntry[],
  startFence: WarpFenceMarker,
  endFence: WarpFenceMarker,
  params: readonly string[],
  body: string,
): SlotObservation {
  const slice = sliceBetweenFences(entries, startFence, endFence)
  if (!slice) return {}
  const sawUnhandled = slice.some((entry) => entry.kind === "unhandled" && paramsEqual(entry.params, params))
  const markers = slice.filter(
    (entry): entry is Extract<WarpAnsiLogEntry, { kind: "prompt-marker" }> => entry.kind === "prompt-marker",
  )
  const expectedMarker = expectedPromptMarker(body)

  if (sawUnhandled && markers.length > 0) {
    // Contradictory log lines inside one slot -> leave Open.
    return {}
  }
  if (sawUnhandled) return { verdict: "FAIL" }
  if (expectedMarker && markers.some((entry) => entry.marker === expectedMarker)) {
    return { verdict: "OK", promptMarker: expectedMarker }
  }
  // Missing line for a command = Open, never a No.
  return {}
}

function observeNotUnhandledSlot(
  entries: readonly WarpAnsiLogEntry[],
  startFence: WarpFenceMarker,
  endFence: WarpFenceMarker,
  params: readonly string[],
): "OK" | "FAIL" | undefined {
  const slice = sliceBetweenFences(entries, startFence, endFence)
  if (!slice) return undefined
  const sawUnhandled = slice.some((entry) => entry.kind === "unhandled" && paramsEqual(entry.params, params))
  return sawUnhandled ? "FAIL" : "OK"
}

function csiMatchesSlot(
  entry: Extract<WarpAnsiLogEntry, { kind: "unhandled-csi" }>,
  slot: Pick<WarpCsiLogSlot, "action" | "params" | "intermediates">,
): boolean {
  return (
    entry.action === slot.action &&
    entry.params === slot.params &&
    entry.intermediates.length === slot.intermediates.length &&
    entry.intermediates.every((byte, idx) => byte === slot.intermediates[idx])
  )
}

function observeUnhandledCsiSlot(entries: readonly WarpAnsiLogEntry[], slot: WarpCsiLogSlot): "FAIL" | undefined {
  const slice = sliceBetweenFences(entries, slot.start, slot.end)
  if (!slice) return undefined
  const sawUnhandled = slice.some((entry) => entry.kind === "unhandled-csi" && csiMatchesSlot(entry, slot))
  // Missing line for a target or made-up CSI = Open, never a No.
  return sawUnhandled ? "FAIL" : undefined
}

function observeKnownCsiSlot(entries: readonly WarpAnsiLogEntry[], slot: WarpCsiLogSlot): "OK" | "FAIL" | undefined {
  const slice = sliceBetweenFences(entries, slot.start, slot.end)
  if (!slice) return undefined
  const sawUnhandled = slice.some((entry) => entry.kind === "unhandled-csi" && csiMatchesSlot(entry, slot))
  return sawUnhandled ? "FAIL" : "OK"
}

function commandsEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

export interface WarpParserTraceReadingExtras {
  readonly logSwitch: typeof WARP_LOG_SWITCH
  readonly logFile: "stderr"
  readonly controls: {
    readonly osc133A: {
      readonly bel?: "OK" | "FAIL"
      readonly st?: "OK" | "FAIL"
      readonly markers?: { readonly bel?: string; readonly st?: string }
    }
    readonly osc2: { readonly bel?: "OK" | "FAIL"; readonly st?: "OK" | "FAIL" }
    readonly osc133Z: { readonly bel?: "OK" | "FAIL"; readonly st?: "OK" | "FAIL" }
    readonly osc7999: { readonly bel?: "OK" | "FAIL"; readonly st?: "OK" | "FAIL" }
    readonly positionAnswersOk: boolean
  }
  readonly promptMarkers?: Readonly<Record<string, { readonly bel?: string; readonly st?: string }>>
}

/** Convert an extracted `WarpParserLogLook` into the `ParserTraceReading` graded by `gradeParserTrace`. */
export function warpParserTraceReading(
  look: WarpParserLogLook,
  commands: readonly string[],
  expected?: { readonly nonce?: string },
): ParserTraceReading & Partial<WarpParserTraceReadingExtras> {
  const fail = (unavailable: string): ParserTraceReading => ({ unavailable })
  if (look.logSwitch !== WARP_LOG_SWITCH) {
    return fail(`Warp debug logging (${WARP_LOG_SWITCH}) was not enabled for this run`)
  }
  if (!look.positionAnswersOk) {
    return fail(look.note ?? "Warp did not return a CSI 6 n position answer after every debug-log sequence")
  }
  if (
    look.logFile === "absent" ||
    !look.entries ||
    !look.controls ||
    !look.slots ||
    !look.startFence ||
    !look.finalFence
  ) {
    return fail(look.note ?? "Warp's ANSI debug log did not produce a fenced reading for this run")
  }
  if (expected?.nonce && look.nonce !== expected.nonce) {
    return fail(`Warp debug log nonce mismatch (${look.nonce} != ${expected.nonce})`)
  }
  if (!sliceBetweenFences(look.entries, look.startFence, look.finalFence)) {
    return fail("Warp debug log entries are not bounded by this run's start and final fences")
  }

  const slotByBody = new Map(look.slots.map((slot) => [slot.body, slot]))
  if (commands.length > 0 && commands.every((cmd) => cmd.startsWith("CSI "))) {
    if (!look.csiControls || !look.csiSlots) {
      return fail("Warp's debug log was not asked about CSI commands")
    }
    const csiSlotByBody = new Map(look.csiSlots.map((slot) => [slot.body, slot]))
    if (!commands.every((body) => csiSlotByBody.has(body))) {
      return fail("Warp's debug log was not asked about this command")
    }
    const knownCsi = observeKnownCsiSlot(look.entries, look.csiControls.knownCsi)
    const unknownInterCsi = observeUnhandledCsiSlot(look.entries, look.csiControls.unknownIntermediateCsi)
    const unknownSgrCsi = observeUnhandledCsiSlot(look.entries, look.csiControls.unknownSgrCsi)
    const unknownCsi: "FAIL" | undefined = unknownInterCsi === "FAIL" && unknownSgrCsi === "FAIL" ? "FAIL" : undefined
    const tracedCsi: TracedCommand[] = commands.map((body) => {
      const slot = csiSlotByBody.get(body)
      if (!slot) return { body }
      const verdict = observeUnhandledCsiSlot(look.entries!, slot)
      return { body, ...(verdict && { csi: verdict }) }
    })
    return {
      source: "Warp",
      cardNote: WARP_LOG_NOT_HANDLED,
      logSwitch: WARP_LOG_SWITCH,
      logFile: look.logFile,
      known: {
        body: look.csiControls.knownCsi.body,
        ...(knownCsi && { csi: knownCsi }),
        effect: knownCsi === "OK" && look.positionAnswersOk,
      },
      unknown: {
        body: `${look.csiControls.unknownIntermediateCsi.body} & ${look.csiControls.unknownSgrCsi.body}`,
        ...(unknownCsi && { csi: unknownCsi }),
      },
      commands: tracedCsi,
    }
  }

  const isSemanticPrompts = commandsEqual(commands, SEMANTIC_PROMPTS_COMMANDS)
  const isOsc633Vscode = commandsEqual(commands, OSC633_VSCODE_COMMANDS)

  const requiredBodies: readonly string[] = isOsc633Vscode ? OSC633_VSCODE_REQUIRED : commands
  if (requiredBodies.length === 0 || !requiredBodies.every((body) => slotByBody.has(body))) {
    return fail("Warp's debug log was not asked about this command")
  }

  // Evaluate all four required controls (Rule 2):
  // - 133;A stands there as a prompt marker (both BEL and ESC \)
  // - OSC 2 is not unhandled (both BEL and ESC \)
  // - 133;Z is unhandled (both BEL and ESC \)
  // - OSC 7999 is unhandled (both BEL and ESC \)
  const c133aBel = observeCommandSlot(
    look.entries,
    look.controls.osc133A.belStart,
    look.controls.osc133A.belEnd,
    look.controls.osc133A.params,
    "133;A",
  )
  const c133aSt = observeCommandSlot(
    look.entries,
    look.controls.osc133A.stStart,
    look.controls.osc133A.stEnd,
    look.controls.osc133A.params,
    "133;A",
  )
  const osc2Bel = observeNotUnhandledSlot(
    look.entries,
    look.controls.osc2.belStart,
    look.controls.osc2.belEnd,
    look.controls.osc2.belParams,
  )
  const osc2St = observeNotUnhandledSlot(
    look.entries,
    look.controls.osc2.stStart,
    look.controls.osc2.stEnd,
    look.controls.osc2.stParams,
  )
  const c133zBel = observeCommandSlot(
    look.entries,
    look.controls.osc133Z.belStart,
    look.controls.osc133Z.belEnd,
    look.controls.osc133Z.params,
    "133;Z",
  )
  const c133zSt = observeCommandSlot(
    look.entries,
    look.controls.osc133Z.stStart,
    look.controls.osc133Z.stEnd,
    look.controls.osc133Z.params,
    "133;Z",
  )
  const c7999Bel = observeCommandSlot(
    look.entries,
    look.controls.osc7999.belStart,
    look.controls.osc7999.belEnd,
    look.controls.osc7999.params,
    "7999",
  )
  const c7999St = observeCommandSlot(
    look.entries,
    look.controls.osc7999.stStart,
    look.controls.osc7999.stEnd,
    look.controls.osc7999.params,
    "7999",
  )

  const knownBel: "OK" | "FAIL" | undefined =
    c133aBel.verdict === "OK" && osc2Bel === "OK"
      ? "OK"
      : c133aBel.verdict === "FAIL" || osc2Bel === "FAIL"
        ? "FAIL"
        : undefined
  const knownSt: "OK" | "FAIL" | undefined =
    c133aSt.verdict === "OK" && osc2St === "OK"
      ? "OK"
      : c133aSt.verdict === "FAIL" || osc2St === "FAIL"
        ? "FAIL"
        : undefined
  const knownEffect = knownBel === "OK" && knownSt === "OK" && look.positionAnswersOk

  const unknownBel: "OK" | "FAIL" | undefined =
    c133zBel.verdict === "FAIL" && c7999Bel.verdict === "FAIL"
      ? "FAIL"
      : c133zBel.verdict === "OK" || c7999Bel.verdict === "OK"
        ? "OK"
        : undefined
  const unknownSt: "OK" | "FAIL" | undefined =
    c133zSt.verdict === "FAIL" && c7999St.verdict === "FAIL"
      ? "FAIL"
      : c133zSt.verdict === "OK" || c7999St.verdict === "OK"
        ? "OK"
        : undefined

  const promptMarkers: Record<string, { readonly bel?: string; readonly st?: string }> = {}
  const observeTarget = (body: string): TracedCommand => {
    const slot = slotByBody.get(body)
    if (!slot) return { body }
    const bel = observeCommandSlot(look.entries!, slot.belStart, slot.belEnd, slot.params, body)
    const st = observeCommandSlot(look.entries!, slot.stStart, slot.stEnd, slot.params, body)
    if (bel.promptMarker || st.promptMarker) {
      promptMarkers[body] = {
        ...(bel.promptMarker && { bel: bel.promptMarker }),
        ...(st.promptMarker && { st: st.promptMarker }),
      }
    }
    return {
      body,
      ...(bel.verdict && { bel: bel.verdict }),
      ...(st.verdict && { st: st.verdict }),
    }
  }

  let cardNote = WARP_LOG_NOT_HANDLED
  let tracedCommands: TracedCommand[]

  if (isSemanticPrompts) {
    // Rule 3: semantic-prompts = No if 133 C and D are each unhandled although A and B are taken,
    // with the card sentence naming both prompt marks read and output marks unhandled.
    const a = observeTarget("133;A")
    const b = observeTarget("133;B")
    const c = observeTarget("133;C")
    const d = observeTarget("133;D;0")
    if (![a, b].every(({ bel, st }) => bel === "OK" && st === "OK")) {
      // Warp's source takes A and B: a log that doesn't show both taken can't answer for the set, whatever it says of C and D.
      return fail(
        "Warp's own log doesn't show OSC 133 A and B taken with both endings, so it decides nothing about the set",
      )
    }
    cardNote = WARP_SEMANTIC_PROMPTS_NOT_HANDLED
    tracedCommands = [c, d]
  } else if (isOsc633Vscode) {
    // Rule 3: osc-633-vscode = No if 633 A, C and D are each unhandled in the same run.
    tracedCommands = OSC633_VSCODE_REQUIRED.map(observeTarget)
  } else {
    tracedCommands = commands.map(observeTarget)
    const [only] = tracedCommands
    if (
      tracedCommands.length === 1 &&
      expectedPromptMarker(only!.body) &&
      (only!.bel === "FAIL" || only!.st === "FAIL")
    ) {
      // Warp's source takes A, B and P, so a line that calls one unhandled contradicts it: never a No.
      return fail(`Warp's own log calls OSC ${only!.body} unhandled, although its source takes it`)
    }
  }

  return {
    source: "Warp",
    cardNote,
    logSwitch: WARP_LOG_SWITCH,
    logFile: look.logFile,
    controls: {
      osc133A: {
        ...(c133aBel.verdict && { bel: c133aBel.verdict }),
        ...(c133aSt.verdict && { st: c133aSt.verdict }),
        ...((c133aBel.promptMarker || c133aSt.promptMarker) && {
          markers: {
            ...(c133aBel.promptMarker && { bel: c133aBel.promptMarker }),
            ...(c133aSt.promptMarker && { st: c133aSt.promptMarker }),
          },
        }),
      },
      osc2: { ...(osc2Bel && { bel: osc2Bel }), ...(osc2St && { st: osc2St }) },
      osc133Z: { ...(c133zBel.verdict && { bel: c133zBel.verdict }), ...(c133zSt.verdict && { st: c133zSt.verdict }) },
      osc7999: { ...(c7999Bel.verdict && { bel: c7999Bel.verdict }), ...(c7999St.verdict && { st: c7999St.verdict }) },
      positionAnswersOk: look.positionAnswersOk,
    },
    ...(Object.keys(promptMarkers).length > 0 && { promptMarkers }),
    known: {
      body: "133;A & 2",
      ...(knownBel && { bel: knownBel }),
      ...(knownSt && { st: knownSt }),
      effect: knownEffect,
    },
    unknown: {
      body: "133;Z & 7999",
      ...(unknownBel && { bel: unknownBel }),
      ...(unknownSt && { st: unknownSt }),
    },
    commands: tracedCommands,
  }
}
