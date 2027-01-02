/**
 * CLI probe adapter — wraps unified probe-defs with TermProbeSource from tty.ts.
 *
 * Imports ALL_PROBES from @terminfo/probe-defs, creates a TermProbeSource using
 * the tty.ts helpers (query, queryCursorPosition, measureRenderedWidth, queryMode),
 * and exports the same `Probe[]` interface the CLI expects.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs"
import {
  ALL_PROBES as PROBE_DEFS,
  ONE_WINDOW_TITLE,
  CMUX_NOTIFICATION_PROBES,
  TERMINAL_APP_PROMPT_MARK_FEATURES,
  MAC_OSC9_PROGRESS_APPS,
  MAC_OSC440_AUDIO_APPS,
  EDITOR_OSC9_NOTIFICATION_APPS,
  MAC_OSC5522_WRITE_APPS,
  HOSTED_PAGE_ROUTES,
  resolveProbeIds,
  recordExecutedProbe,
  colourSiblingSeparation,
  colourOnlyAttempts,
  underlineBandAttempts,
  type OuterColourControl,
  finalizeProbeResult,
  localeOf,
  finalizeVisualResult,
  fontLigatureMuxCoverage,
  hasVerifiedWezTermHiddenControl,
  withReplyFailureEvidence,
  storedAssertion,
  withDecidingCalls,
  declaredUntestableResult,
  withGuardedTerminalGeometry,
  notTestedResult,
  parserStateResult,
  reportsDecidedOutcome,
  XTERM_TRACE_RECORD_NOTE,
  XTERM_TRACE_OSC555_RECORD_NOTE,
  XTERM_TRACE_CONTROL_PAYLOADS,
  XTERM_TRACE_ROW_COMMANDS,
  XTERM_TRACE_WHOLE_SET_MEMBERS,
  validateXtermTraceControlBuild,
  checkXtermTraceControlVerdict,
  checkXtermTraceOsc555Verdict,
  exactCprOnly,
  GHOSTTY_PARSER_RECORD_NOTE,
  GHOSTTY_PARSER_ROW_COMMANDS,
  validateGhosttyParserControlBuild,
  checkGhosttyParserControlVerdict,
  type GhosttyOscEndingResult,
  type GhosttyOscCommandResult,
  type GhosttyOscParserControlRecord,
  type GhosttyDeliveredBuild,
  type XtermTraceCommandVerdict,
  type XtermTraceControlRecord,
  type XtermDeliveredBuild,
  type MuxOuterImageContext,
  type OuterImageControlRun,
  type OuterKittyAnimationControl,
  type ProbeResult,
  type ProbeSubject,
  type RunDraft,
  type CaptureCells,
  type CaptureRequest,
  type CaptureScreenMode,
  type ReadHeldViewport,
  type ReadViewportReference,
  type CapturePixelGeometry,
  type ConsoleBufferOwner,
  type InputFixture,
  type NotTestedCoverage,
  type PasteRoute,
  type Observation,
  type ObservationFrame,
  type DiagnosticObservationFrame,
  type ProbeAssertion,
  type ProbeDefinition,
  type ProbeCallbackResult,
  type TermProbeSource,
  type LocaleReading,
  type UngradedDiagnostic,
  type Utf8DecodingReading,
  type ViewportScroll,
  ASSERTION_TYPES,
  basisScopeAdmits,
  basisScopeRefusal,
  POSITION_UNANSWERED,
  POINTER_NOT_QUALIFIED,
} from "@terminfo/probe-defs"
import { WEZTERM_LINUX_POINTER_IMAGE_VERSIONS, WEZTERM_LINUX_SYNC_OUTPUT_VERSIONS } from "../wezterm-linux-reviewed.ts"
import { declaredAlacrittySyncOutputFlushMs } from "../alacritty-sync-output-reviewed.ts"

import { SentinelFrameMoved } from "../sentinel-read.ts"
import { readInstalledFont } from "../windows-fonts.ts"
import { readWindowsOsLocale, type WindowsLocaleReading } from "../windows-console-ffi.ts"
import {
  ANSWER_STILL_OWED,
  query,
  queryOutcome,
  queryWithSentinel,
  queryWithSentinelOutcome,
  queryCursorPosition,
  measureRenderedWidth,
  measureUtf8Decoding,
  queryMode,
  readResponse,
  readInjectedOutcome,
  releaseTTYQueue,
  withTTYOperation,
  withRunSignal,
  withTTYQueryTrace,
  writeTTY,
  type TTYQueryTrace,
  type TTYTraceEvent,
  type TTYTraceScope,
} from "../tty.ts"
import type { ClipboardTraceEvent, ClipboardAdapter } from "../linux-clipboard.ts"
import {
  CMUX_SHELL_MARK_FEATURES,
  readCmuxMarks,
  readGhosttyMarks,
  type CmuxSelectionDriver,
} from "../ghostty-shell-marks.ts"
import { readLinuxLinks } from "../herdr-links.ts"
import { readMacLinks, type MacLinkClickDriver } from "../mac-links.ts"
import { readMacOsc0, readMacOsc1, type MacOsc0Driver, type MacOsc1Driver } from "../mac-titles.ts"
import { readWarpNewTabOsc7, type WarpNewTabOsc7Options } from "../warp-osc7-new-tab.ts"
import { createNotificationObserver, sendTerminalSideControl } from "../linux-notification.ts"
import { qualifyNotificationDefaults, qualifyOuterTerminalRecord } from "../notification-defaults.ts"
import { createCallLog, readCallLog, withCallLog } from "viprobe"
import { CAPTURE_BINDING_SUFFIX, captureBinding } from "@terminfo/probe-defs"
import { qualifyMuxKeypad } from "../mux-keypad.ts"
import {
  ownedTerminalVerifiedFor,
  viewportRouteApplies,
  ownedTerminalProcessBasisFor,
  type GeometryMeasurement,
  type OwnedTerminal,
} from "../owned-terminal.ts"
import { bindReceiptToRun, readDisposableReceipt, type DisposableReceipt } from "../disposable-receipt.ts"
import { beginMuxSgrCommandRead, hasOuterCommandMatcher, XTERM_LINUX_BUILDS } from "../app-semantic-state.ts"
import { POINTER_OVER_OTHER_WINDOW, WINDOW_SIZE_LOST, type DarwinColorSchemeSwitcher } from "../darwin-input.ts"
import { parseObservation, ROW_TIMING_KEY, rowTimingReply, type RowTiming } from "@terminfo/run-parser"

/**
 * Resolve the disposable-ownership receipt once per batch (27832 amendment 1). No receipt is
 * normal and means the untouched default path; a receipt that was declared but cannot be verified
 * is loud, before any byte is written, because a silent fall back to "shared" would look like a
 * gate while grading nothing.
 */
function resolveDisposableReceipt(): DisposableReceipt | undefined {
  const path = process.env.TERMINFO_DISPOSABLE_RECEIPT
  return path ? readDisposableReceipt(path) : undefined
}

export interface Probe {
  id: string
  name: string
}

/** Build a TermProbeSource from the tty.ts helpers */
export function createTermProbeSource({
  probe,
  geometry,
  utf8Decoding,
  captureGeometryRefusal,
  onWrite,
  backendName,
  backendVersion,
  readWindowsLocale,
}: {
  onWrite?: (text: string) => void
  probe: ProbeDefinition
  geometry?: Pick<Extract<GeometryMeasurement, { status: "measured" }>, "rows" | "cols">
  utf8Decoding: () => Promise<Utf8DecodingReading>
  captureGeometryRefusal?: string
  /** The run subject's own id, when it names an app; an app-only rule reads it from the source. */
  backendName?: string
  backendVersion?: string
  /** Read-only Windows OS locale fallback when POSIX locale env vars are unset (#34529 Piece 71). */
  readWindowsLocale?: () => WindowsLocaleReading
}): TermProbeSource {
  const readLocale = (): LocaleReading => {
    const envLocale = localeOf(process.env)
    if (envLocale !== null) return { source: "env", locale: envLocale }
    if (readWindowsLocale !== undefined || process.platform === "win32") {
      const win = (readWindowsLocale ?? readWindowsOsLocale)()
      return {
        source: "windows-os",
        locale: win.locale,
        languageTag: win.languageTag,
        outputCodePage: win.outputCodePage,
        ...(win.reason !== undefined && { reason: win.reason }),
      }
    }
    return { source: "env", locale: null }
  }
  const source: Omit<TermProbeSource, "cols" | "rows"> = {
    kind: "live",
    ...(backendName !== undefined && { backendName }),
    ...(backendVersion !== undefined && { backendVersion }),
    // #30932 S2: the live clock, unchanged; the source recorder keeps every value it returns.
    now: () => Date.now(),
    // #30932 AC1: live identifier draw; the source recorder keeps every value it returns.
    randomUUID: () => globalThis.crypto.randomUUID(),
    write(text: string) {
      onWrite?.(text)
      writeTTY(text)
    },
    async queryCursorPosition() {
      const result = await queryCursorPosition()
      if (!result) return null
      return { row: result[0], col: result[1] }
    },
    measureRenderedWidth,
    query,
    queryOutcome,
    queryWithSentinel,
    queryWithSentinelOutcome,
    queryMode,
    readInput: (pattern, timeoutMs = 1000, inject) => readResponse(pattern, timeoutMs, inject),
    readInjected: (pattern, timeoutMs, inject) => readInjectedOutcome(pattern, timeoutMs, inject),
    utf8Decoding,
    locale: () => readLocale().locale,
    localeReading: readLocale,
    captureGeometryRefusal,
  }
  return withGuardedTerminalGeometry(source, probe, geometry)
}

/** Preserve the applicable CLI inventory; execution goes through runProbeBatch. */
export const ALL_PROBES: Probe[] = PROBE_DEFS.filter((p) => p.term !== null).map((p) => ({
  id: p.id,
  name: p.id,
}))

export interface ProbeBatch {
  results: ProbeResult[]
  rawReplies: Record<string, string>
  observations: Observation[]
  assertions: ProbeAssertion[]
  notTested: NotTestedCoverage[]
  ungradedDiagnostics: Record<string, UngradedDiagnostic>
  suiteComplete: boolean
  screenshotRefs: string[]
  /** Retained text snapshots, kept apart from `screenshotRefs` because every consumer of that list
   * assumes a PNG. */
  textSnapshotRefs: string[]
  /** The apparatus-measured launch receipt, parsed by the ONE parser; the caller copies this block
   * into origin.appLaunch of the run document, adding and editing nothing (28216). */
  appLaunch?: DisposableReceipt["appLaunch"]
}

export type ProbeCaptureSeries = (
  requests: readonly {
    offsetMs: number
    checkpoint: Parameters<ProbeCapture>[0]
    beforeShot?: () => void
  }[],
) => Promise<Awaited<ReturnType<ProbeCapture>>[]>

export type ProbeCapture = (checkpoint: {
  featureId: string
  role: ObservationFrame["role"]
  label: string
  restoreAfterPaint?: CaptureRequest["restoreAfterPaint"]
  /** Bytes the collector writes once while its settle runs (#33204, @cto 14ecc7a0); never a probe-side timer. */
  duringSettle?: CaptureRequest["duringSettle"]
  /** This read's own wait before the frame (#39364, @cto 08997476); only on a `captureDuringSettle` route. */
  settleMs?: CaptureRequest["settleMs"]
  /** Refuse when the program has opened another window since the start. */
  noOtherWindow?: CaptureRequest["noOtherWindow"]
  /** The background the test itself may have set, forwarded verbatim to the collector. */
  otherBackground?: CaptureRequest["otherBackground"]
  /** The cell-aligned region to digest; the collector maps it to window pixels itself. */
  cells?: CaptureCells
  /** A second cell-aligned region digested from the same captured image, beside `cells`. */
  controlCells?: CaptureCells
  /** The terminal's own pixel report, required alongside `cells`. */
  pixelGeometry?: CapturePixelGeometry
  /** An exact colour to find in the whole decoded frame; the frame answers `located`. */
  locate?: CaptureRequest["locate"]
  /** Cells the probe's own output may cover; the read never paints its sentinel there (33985). */
  avoid?: CaptureRequest["avoid"]
  /** The viewport hold this read is taken under, forwarded verbatim to the collector (34163). */
  scroll?: CaptureRequest["scroll"]
  /** A layout guard over `cells`, forwarded verbatim to the collector (#34932). */
  layoutGuard?: CaptureRequest["layoutGuard"]
  windowComparison?: CaptureRequest["windowComparison"]
  /**
   * The calibration's witnessed background members, added by the served route for a `layoutGuard`
   * request; never set by a probe.
   */
  layoutGuardBackground?: ReadonlySet<number>
  /** Select the screen mode's witnessed paint for this read, forwarded verbatim (#34932, @cto 34932-reverse-seam-ruling-2325). */
  screenMode?: CaptureRequest["screenMode"]
  /** Keep sentinel cells off col 1 and col N even without a calibrated `screenMode` (#34529). */
  insetEdgeColumns?: CaptureRequest["insetEdgeColumns"]
}) => Promise<{ frame: ObservationFrame; trace: Record<string, unknown> }>

type CapturedProbeFrame = Awaited<ReturnType<ProbeCapture>>

/**
 * 34693 (@cto 3dd05e18): one row's held-viewport reader, built FOR that row by the preparation that calibrated
 * its grid. The preparation runs on its own source; a reader closed over it would read that object's viewport
 * route and record into the calibration, so the row's own source, feature id and frame recorder are passed in.
 */
export type HeldViewportReaderFor = (row: {
  readonly featureId: string
  /** The row's own source: its viewport route is read from here at each call. */
  readonly source: TermProbeSource
  /** The row's frame recorder: each raw frame joins its observation frames and the run's screenshot refs. */
  readonly record: (result: CapturedProbeFrame) => void
}) => { readonly read: ReadHeldViewport; readonly reference: ReadViewportReference }

export interface GeometryCorroboration {
  /**
   * `conflict-rows-only` is the one disagreement the complete-raster calibration may TEST (34672,
   * @cto warp-geometry-ruling-1252): the terminal's reply agrees on columns and differs only in rows,
   * so the owned PTY grid is a candidate the calibration can paint and verify. It is never reported as
   * `agree`; the conflict stays in the record exactly as the terminal answered it.
   */
  status: "agree" | "conflict" | "conflict-rows-only" | "uncorroborated" | "silent" | "malformed"
  query: {
    sequence: "\x1b[18t"
    outbound: "\x1b[18t\x1b[c"
    reason: "reply" | "sentinel" | "timeout"
    raw: string
    rawBase64: string
  }
  rows?: number
  cols?: number
}

/**
 * The one app-selection rule: ids resolve against the catalogue or the run refuses by name. Exported so a
 * caller that is about to stage source onto another host can apply the SAME rule before it copies anything
 * (@cto 737a99e3 condition 2: same error text, never a second validator).
 */
export function selectAppProbes(
  ids?: string[],
  app?: string,
  opensBrowser = false,
  minimizesWindow = false,
): { expected: ProbeDefinition[]; selected: ProbeDefinition[] } {
  const expected = PROBE_DEFS.filter((probe) => probe.term !== null)
  const resolved = resolveProbeIds(ids ?? expected.map((probe) => probe.id))
  if (resolved.result === "invalid") {
    if (resolved.unknownIds.length) throw new Error(`Unknown or inapplicable app probe ${resolved.unknownIds[0]}`)
    throw new Error("Duplicate probe ID in app batch")
  }
  const inapplicable = resolved.probes.find((probe) => probe.term === null)
  if (inapplicable) throw new Error(`Unknown or inapplicable app probe ${inapplicable.id}`)
  // Preserve the caller's schedule; the shared registry resolves definitions in catalogue order.
  const requested = ids ? resolved.probes.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : resolved.probes
  return {
    expected,
    selected: scheduleAppProbes(requested, app, opensBrowser, minimizesWindow),
  }
}

/**
 * OSC633 P can pin the pane cwd until it closes, so it follows cwd and prompt observations.
 * `modes.color-scheme-reporting` runs at the end of `mainBody`, before the text-colour probes and any modal
 * prompts, so `refuseLaterCaptures` and consent sheets do not disable its text-area picture proof while its
 * `finally` restores the initial macOS appearance before later rows run (#34529).
 * The text-colour probes run after every other probe of the body: a terminal that ignores OSC 110 keeps their
 * colour, and then no later picture counts (`refuseLaterCaptures`, #44175).
 * OSC 52 stays after the other probes so a clipboard write does not disturb them. Consent
 * and column-mode probes run last in fixed order: `modes.deccolm` first (after `reset.ris`
 * and every region-fixture / `modes.xt*` probe, because `?40h`/`?3l` locks libghostty to 80
 * columns and raises iTerm2's resize-consent banner over rows 1–3, #39042), then
 * `editing.decrqcra` (covers pixels on iTerm2, #31741), and modal probes last
 * (`extensions.iterm2-images` raises "Allow Terminal-Initiated Display?" on default-config
 * iTerm2 3.7.9 and blocks PTY replies, #37678 run 5ed559c9). On iTerm2 only, the three text-colour
 * rows (`extensions.osc110-reset-fg`, `extensions.osc30001-color-stack-push`,
 * `extensions.osc30101-color-stack-pop`) run AFTER `orderedConsent` and before the two clipboard
 * rows that ask: iTerm2 3.7.10 widens the grid from 80 to 81 columns on OSC 10 text-colour writes,
 * so `extensions.iterm2-images` must take its pictures first on the settled 80-column grid, while an
 * unanswered modal leaves those three query rows open rather than No (#34529 Piece 23). Every other
 * app keeps the three text-colour rows before `silent` and `orderedConsent` so a terminal that
 * ignores OSC 110 cannot colour earlier picture rows (#44175). iTerm2 also asks before a clipboard
 * read, and nothing closes that question: the two rows that read run after everything else there
 * (run 52863145511).
 */
export function scheduleAppProbes<T extends { readonly id: string }>(
  requested: readonly T[],
  app?: string,
  opensBrowser = false,
  minimizesWindow = false,
): T[] {
  if (opensBrowser) {
    // A link opened on a Mac leaves the browser in front, so that row runs after every other one (#34529).
    const links = (probe: T) => probe.id === "extensions.osc8"
    const others = scheduleAppProbes(
      requested.filter((probe) => !links(probe)),
      app,
      false,
      minimizesWindow,
    )
    return [...others, ...requested.filter(links)]
  }
  if (minimizesWindow) {
    // Hosted Mac OSC 1 minimizes and unminimizes our window, so it runs after every other row and right before links (#34529).
    const osc1 = (probe: T) => probe.id === "extensions.osc1-icon"
    const others = scheduleAppProbes(
      requested.filter((probe) => !osc1(probe)),
      app,
      false,
      false,
    )
    return [...others, ...requested.filter(osc1)]
  }
  const asksForClipboard = app === "iterm2" ? ["extensions.osc52-read", "extensions.osc52-clipboard"] : []
  const consentOrder = ["modes.deccolm", "editing.decrqcra", "extensions.iterm2-images"] as const
  const textColour = [
    "extensions.osc110-reset-fg",
    "extensions.osc30001-color-stack-push",
    "extensions.osc30101-color-stack-pop",
  ]
  const body: T[] = []
  const clipboard: T[] = []
  const consent = new Map<string, T[]>()
  for (const probe of requested) {
    if ((consentOrder as readonly string[]).includes(probe.id)) {
      const bucket = consent.get(probe.id) ?? []
      bucket.push(probe)
      consent.set(probe.id, bucket)
    } else if (probe.id.startsWith("extensions.osc52-")) {
      clipboard.push(probe)
    } else {
      body.push(probe)
    }
  }
  const cwdPin = body.findIndex((probe) => probe.id === "extensions.osc633-p")
  if (cwdPin !== -1) body.push(...body.splice(cwdPin, 1))
  const orderedConsent = consentOrder.flatMap((id) => consent.get(id) ?? [])
  const coloured = body.filter((probe) => textColour.includes(probe.id))
  const asks = clipboard.filter((probe) => asksForClipboard.includes(probe.id))
  const silent = clipboard.filter((probe) => !asks.includes(probe))
  const schemeSwitch = body.filter((probe) => probe.id === "modes.color-scheme-reporting")
  const mainBody = body.filter((probe) => !textColour.includes(probe.id) && probe.id !== "modes.color-scheme-reporting")
  return app === "iterm2"
    ? [...mainBody, ...schemeSwitch, ...silent, ...orderedConsent, ...coloured, ...asks]
    : [...mainBody, ...schemeSwitch, ...coloured, ...silent, ...orderedConsent, ...asks]
}

// #34529 Piece 23: these eight colour probes declare termNeedsGeometry only for their silent/fallback
// pixel-capture paths. When the terminal answers their OSC colour queries (taking zero pictures),
// none of their answers depends on column width; if a row falls back to pictures after a size change,
// the width refusal still stands unchanged.
const ANSWER_ONLY_COLOUR_GEOMETRY_PROBES = new Set([
  "extensions.osc5-special-color",
  "extensions.osc104-reset-palette",
  "extensions.osc110-reset-fg",
  "extensions.osc111-reset-bg",
  "extensions.osc112-reset-cursor",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
])

// #34529 Piece 130: query-first colour rows verify by picture when pixel capture AND disposable ownership
// are available, while staying query-only (no geometry refusal) in somebody else's terminal or capture-free runs.
const COLOUR_QUERY_PICTURE_PROBES = new Set([
  "extensions.osc4-palette",
  "extensions.osc10-fg-color",
  "extensions.osc11-bg-color",
  "extensions.osc12-cursor-color",
  "extensions.osc21-kitty-color",
])

/**
 * Reference served-capture cadence (ms) that declared `probe.wallMs` budgets were sized against
 * (~1.0-1.15 s per served capture on hosted macOS; #39689). Hosts faster than this never shrink a
 * probe's declared budget; slower hosts scale capture-eligible probes proportionally up to
 * MAX_CAPTURE_BUDGET_SCALE so capture-bound rows complete while hung callbacks still hit a bounded wall.
 */
export const DEFAULT_PROBE_WALL_MS = 30_000
export const REFERENCE_CAPTURE_MS = 1_000
export const MAX_CAPTURE_BUDGET_SCALE = 4
const MIN_CAPTURE_SAMPLES = 2
const RECENT_CAPTURE_WINDOW = 32

export type ProbeWallBudgetSource =
  | "declared"
  | "served-anchored-captures"
  | "served-captures"
  | "collector.captureCalibration"

export interface ProbeWallBudget {
  wallMs: number
  baseWallMs: number
  scale: number
  measuredCaptureMs?: number
  source: ProbeWallBudgetSource
  samples: number
}

export interface HostCaptureTiming {
  captureKind?: "pixels" | "text-cells"
  servedAnchoredPixelMs?: readonly number[]
  servedCaptureMs?: readonly number[]
  calibrationRawGapsMs?: readonly number[]
}

function medianMs(values: readonly number[]): number | undefined {
  const finite = values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b)
  if (finite.length === 0) return undefined
  const middle = finite.slice(Math.ceil(finite.length / 2) - 1, Math.floor(finite.length / 2) + 1)
  return Math.round(middle.reduce((sum, value) => sum + value, 0) / middle.length)
}

function consecutiveGapsMs(capturedAt: readonly number[]): number[] {
  const [first, ...rest] = [...capturedAt].sort((a, b) => a - b)
  if (first === undefined) return []
  let before = first
  return rest.map((at) => {
    const gap = at - before
    before = at
    return gap
  })
}

/**
 * Compute one probe's effective wall budget from the host's measured capture time (#39689).
 * Non-capture probes keep their declared wall. Capture-eligible probes prefer recent sentinel-anchored
 * pixel served-capture timings (`served-anchored-captures`), falling back to same-kind served captures
 * (`served-captures`) and finally to `collector.captureCalibration` raw-frame gaps (2x raw for pre-paint +
 * painted frames) before two served captures exist in the run.
 */
export function effectiveProbeWallMs(
  declaredWallMs: number | undefined,
  hostTiming: HostCaptureTiming = {},
): ProbeWallBudget {
  const baseWallMs = declaredWallMs ?? DEFAULT_PROBE_WALL_MS
  if (hostTiming.captureKind === undefined) {
    return { wallMs: baseWallMs, baseWallMs, scale: 1, source: "declared", samples: 0 }
  }
  let source: ProbeWallBudgetSource = "declared"
  let measuredCaptureMs: number | undefined
  let samples = 0
  const anchored = hostTiming.servedAnchoredPixelMs
  if (hostTiming.captureKind === "pixels" && anchored && anchored.length >= MIN_CAPTURE_SAMPLES) {
    const recent = anchored.slice(-RECENT_CAPTURE_WINDOW)
    const median = medianMs(recent)
    if (median !== undefined) {
      measuredCaptureMs = median
      source = "served-anchored-captures"
      samples = recent.length
    }
  }
  const served = hostTiming.servedCaptureMs
  if (source === "declared" && served && served.length >= MIN_CAPTURE_SAMPLES) {
    const recent = served.slice(-RECENT_CAPTURE_WINDOW)
    const median = medianMs(recent)
    if (median !== undefined) {
      measuredCaptureMs = median
      source = "served-captures"
      samples = recent.length
    }
  }
  const calibrationGaps = hostTiming.calibrationRawGapsMs
  if (
    source === "declared" &&
    hostTiming.captureKind === "pixels" &&
    calibrationGaps &&
    calibrationGaps.length >= MIN_CAPTURE_SAMPLES
  ) {
    const rawMedian = medianMs(calibrationGaps)
    if (rawMedian !== undefined) {
      // Calibration captures one raw frame per step; a sentinel-anchored probe capture takes a pre-paint
      // frame plus the painted frame (~2x raw frame across Linux, hosted macOS, and owned macOS).
      measuredCaptureMs = rawMedian * 2
      source = "collector.captureCalibration"
      samples = calibrationGaps.length
    }
  }
  if (source === "declared" || measuredCaptureMs === undefined) {
    return { wallMs: baseWallMs, baseWallMs, scale: 1, source: "declared", samples: 0 }
  }
  const rawScale = Math.min(MAX_CAPTURE_BUDGET_SCALE, Math.max(1, measuredCaptureMs / REFERENCE_CAPTURE_MS))
  const scale = Math.round(rawScale * 1_000) / 1_000
  return {
    wallMs: Math.round(baseWallMs * scale),
    baseWallMs,
    scale,
    measuredCaptureMs,
    source,
    samples,
  }
}

/**
 * A row stopped by its wall says how far its captures got (34641 d): their count, the last one's offset from the
 * row's first capture, and the median gap between them, from each frame's own `capturedAt`. A row with no captures
 * keeps the bare text. Preparation and renewal captures are not this row's, so the span is the fixture's, not the
 * run's. The numbers are measured once (rowTimingOf) and recorded in `collector.rowTiming` (#39690); the reason is
 * printed from those same numbers, so the prose is output only.
 */
export function rowTimingOf(wallMs: number, capturedAt: readonly number[]): RowTiming {
  const [first, ...rest] = [...capturedAt].sort((a, b) => a - b)
  if (first === undefined) return { wallMs, captures: 0, medianGapMs: 0, lastAtMs: 0 }
  const medianGapMs = medianMs(consecutiveGapsMs([first, ...rest])) ?? 0
  return { wallMs, captures: rest.length + 1, medianGapMs, lastAtMs: Math.round((rest.at(-1) ?? first) - first) }
}

/**
 * What undoes the DEC private modes a stopped row left changed: its own last writes can't reach the terminal any more.
 * A row cut off inside the alternate screen made the next one read "no reflow" there. Autowrap (7) and the cursor (25)
 * are on at rest, every other mode is off.
 */
function modesToRest(writes: readonly string[]): string {
  const last = new Map<string, string>()
  for (const [, modes, end] of writes.join("").matchAll(/\x1b\[\?([\d;]+)([hl])/g)) {
    for (const mode of modes!.split(";")) last.set(mode, end!)
  }
  const rest = (mode: string) => (mode === "7" || mode === "25" ? "h" : "l")
  return [...last]
    .filter(([mode, end]) => end !== rest(mode))
    .map(([mode]) => `\x1b[?${mode}${rest(mode)}`)
    .join("")
}

export function wallExceededReasonOf({ wallMs, captures, medianGapMs, lastAtMs }: RowTiming): string {
  const bare = `Probe exceeded ${wallMs}ms`
  if (captures === 0) return bare
  const count = `${captures} capture${captures === 1 ? "" : "s"}`
  const last = `last at +${lastAtMs}ms`
  if (captures === 1) return `${bare} after ${count}, ${last}`
  return `${bare} after ${count}, ${last} (median gap ${medianGapMs}ms)`
}

/**
 * The console host a text capture recorded, in the shape the observation publishes: image, the
 * executable this run opened, and that executable's digest. `pid` and `ppid` stay in the trace,
 * because they name one process instance rather than a host a reader can check (30055 AC4; @cto
 * ruling 6255e75d). A malformed owner is loud here rather than dropped.
 */
function capturedConsoleHost(trace: Record<string, unknown>): ConsoleBufferOwner | undefined {
  const owner = trace.bufferOwner
  if (owner === undefined) return undefined
  if (typeof owner !== "object" || owner === null) throw new Error("capture trace bufferOwner is not an object")
  const { image, executablePath, executableSha256 } = owner as Record<string, unknown>
  if (typeof image !== "string" || typeof executablePath !== "string" || typeof executableSha256 !== "string") {
    throw new Error("capture trace bufferOwner is missing image, executablePath or executableSha256")
  }
  return { image, executablePath, executableSha256 }
}

/**
 * Identify retained measurement claims separately from coverage and execution-only tests, so a
 * callback cannot combine not-tested coverage with an observation or assertion.
 */
function claimsMeasurement(result: ProbeCallbackResult): boolean {
  const widened: { observation?: unknown; assertions?: readonly unknown[] } = result
  return widened.observation !== undefined || (widened.assertions?.length ?? 0) > 0
}

/** The wait ended with no reply at all. A picture taken then shows why; it measures nothing. */
function endedWithoutAnswer(result: ProbeCallbackResult): boolean {
  const { observation, assertions, response } = result
  const silent = observation?.outcome === "inconclusive" && observation.reason === "no-response"
  // A reply that had only begun when the time ran out ends as "no-response" too, with its bytes in `response`.
  return silent && !response && !assertions?.length
}

/** A refused claim keeps its own observation detail and assertion contents in the error text, never as a claim. */
function refusedClaimEvidence(result: ProbeCallbackResult): string {
  const parts: string[] = []
  const observation = result.observation
  if (observation) {
    parts.push(
      `observation(${[
        `outcome=${observation.outcome}`,
        ...(observation.reason ? [`reason=${observation.reason}`] : []),
        `assertionType=${observation.assertionType}`,
        ...(observation.note ? [`note=${JSON.stringify(observation.note)}`] : []),
      ].join(", ")})`,
    )
  }
  for (const assertion of result.assertions ?? []) {
    parts.push(
      `assertion(${[
        `kind=${assertion.kind}`,
        `expected=${JSON.stringify(assertion.expected)}`,
        `observed=${JSON.stringify(assertion.observed)}`,
        ...(assertion.note ? [`note=${JSON.stringify(assertion.note)}`] : []),
      ].join(", ")})`,
    )
  }
  return parts.join(" and ")
}

/**
 * Whether this probe is offered a capture adapter at all.
 *
 * A pixel run is gated by the measured-geometry refusal. A text run is gated by the consumer
 * instead: only the probe whose verdict is about cells may read the text snapshot, because every
 * other probe grades pixels and must take its own named no-capture branch rather than record a
 * pixel claim over a text frame. A text adapter needs no pixel geometry, so a refusal never blocks
 * it.
 */
export function captureAdapterEligible(
  probe: Pick<ProbeDefinition, "cellReadback">,
  captureKind: "pixels" | "text-cells" | undefined,
  captureGeometryRefusal: string | undefined,
): boolean {
  return captureKind === "text-cells" ? probe.cellReadback === true : !captureGeometryRefusal
}

/** Probes that press the App's paste key: clipboard-paste, and bracketed-paste, whose App effect reuses it. */
const PASTE_PROBE_IDS: ReadonlySet<string> = new Set(["extensions.clipboard-paste", "modes.bracketed-paste"])

/** Why this run's recording pasteboard did not admit a clipboard row (#31741). */
function clipboardGateRefusal(
  clipboard: Pick<ClipboardAdapter, "pasteboard" | "pasteboardApp" | "profile" | "muxAttachmentProof"> | undefined,
  subject: { kind: "term" | "lib" | "mux"; id: string; os: string } | undefined,
): string {
  if (!clipboard) return "this run records no clipboard fixture"
  if (!subject) return "this run records a clipboard fixture but declares no subject to bind it to"
  if (clipboard.pasteboard) {
    const platform = clipboard.pasteboard === "darwin" ? "Darwin" : "Windows"
    const app = clipboard.pasteboardApp
    if (app !== subject.id) {
      return `this run's ${platform} pasteboard belongs to ${app === undefined ? "no recorded app" : JSON.stringify(app)}, not to the run subject ${JSON.stringify(subject.id)}`
    }
    if (subject.kind !== "term") {
      return `this run's ${platform} pasteboard is bound to ${JSON.stringify(subject.id)} but the subject is a ${subject.kind}, and only an owned app takes a direct pasteboard route`
    }
  }
  return `this run's clipboard fixture (${JSON.stringify(clipboard.profile)} profile${clipboard.muxAttachmentProof ? `, mux ${clipboard.muxAttachmentProof.mux}` : ""}) does not admit this subject`
}

/**
 * Direct Linux Apps whose default paste action is reviewed (@cto 73d66ae2, a4ec8fe2); any other App stays gated.
 * Each route is evidence: the App's own source or manual, at the pinned version, binds the key to paste that
 * selection, and the owned launch passes no config or resource that rebinds it (#32164).
 */
const LINUX_PASTE_ROUTES: Readonly<Record<string, Omit<PasteRoute, "press">>> = {
  kitty: {
    selection: "clipboard",
    label: "ctrl+shift+v",
    binding:
      "kitty 0.49.2 (tag v0.49.2): kitty/options/definition.py:3811 maps kitty_mod+v to paste_from_clipboard, and kitty_mod defaults to ctrl+shift (definition.py:3648-3651)",
  },
  ghostty: {
    selection: "clipboard",
    label: "ctrl+shift+v",
    binding:
      "ghostty 1.4.0 (tag v1.4.0): src/config/Config.zig:6698-6716 binds ctrl+shift+v to paste_from_clipboard on Linux",
  },
  alacritty: {
    selection: "clipboard",
    label: "ctrl+shift+v",
    binding:
      "alacritty 0.17.0 (tag v0.17.0): alacritty/src/config/bindings.rs:544-549 binds Ctrl+Shift+V to Paste (CLIPBOARD)",
  },
  wezterm: {
    selection: "clipboard",
    label: "ctrl+shift+v",
    binding:
      "wezterm 0-unstable-2026-10-10 (rev e2a98e1b8af1): wezterm-gui/src/commands.rs:665-670 declares PasteFrom(Clipboard) on SUPER+v and :126-131 derives CTRL+SHIFT+v from it; docs default-keys.md:19",
  },
  xterm: {
    selection: "primary",
    label: "shift+Insert",
    binding:
      "xterm 411 (xterm-411.tgz SHA256 969be283): charproc.c:15024, in VTInitTranslations, binds Shift<KeyPress>Insert to insert-selection(SELECT, CUT_BUFFER0); SELECT is PRIMARY under the default selectToClipboard false (xterm.man:5458)",
  },
}

/**
 * The one subject whose absent title decides: a run that does not show the OSC 7 path on its public title reads
 * Unsupported there, and stays open on every other subject (#33375, @cto 2026-11-11 04:36Z step 4). Ghostty is
 * the exception because its deciding negative is already established; a second subject needs its own ask with a
 * same-run control, never a row here. This predicate never gates installing a reader — the run's own OSC 2
 * controls do that.
 */
function titleAbsenceDecides(subject: { kind: "term" | "lib" | "mux"; id: string; os: string } | undefined): boolean {
  return subject?.kind === "term" && subject.id === "ghostty" && subject.os === "linux"
}

/**
 * Audited builds whose synchronized-output App/mux row is graded by its same-run rendered hold instead of a DECRPM
 * reply after DECSET 2026:
 * - WezTerm Linux (wezterm-linux-reviewed.ts, #33628/#34961/#38127) and WezTerm macOS 20240203-110809-5046fc22
 *   (retained macOS run f30edcc4412e: DECRPM Ps 2 before/after, reply withheld while ?2026h is held; #34568): WezTerm's
 *   mux buffers parsed actions and replies until DECRST 2026.
 * - GNU Screen Linux 5.0.2 / 5.0.3 (retained Linux run f86d78ca: DECRPM 2026 unanswered, DA1 sentinel only; #34568):
 *   no DECRPM reply is sent, so the same-run paint pair decides Supported or explained Untestable.
 * Exact versions only: the run's own rendered-hold controls still decide each result.
 */
const SYNC_OUTPUT_RENDERED_WEZTERM_LINUX = WEZTERM_LINUX_SYNC_OUTPUT_VERSIONS
const SYNC_OUTPUT_RENDERED_WEZTERM_MACOS: ReadonlySet<string> = new Set(["20240203-110809-5046fc22"])
const SYNC_OUTPUT_RENDERED_SCREEN_LINUX: ReadonlySet<string> = new Set(["5.0.2", "5.0.3"])
const SYNC_OUTPUT_RENDERED_TMUX_LINUX: ReadonlySet<string> = new Set(["3.8a"])
const SYNC_OUTPUT_RENDERED_ZELLIJ_LINUX: ReadonlySet<string> = new Set(["0.46.1"])
const SYNC_OUTPUT_RENDERED_HERDR_LINUX: ReadonlySet<string> = new Set(["0.9.5"])

/** 33628 (@cto 1957), 34961, 34568, #34529 Piece 43 Step 2: subjects whose synchronized-output App/mux row is graded by its rendered hold. */
export function syncOutputRenderedSubject(
  subject: { kind: "term" | "lib" | "mux"; id: string; os: string; version?: string } | undefined,
): boolean {
  if (!subject || subject.version === undefined) return false
  if (subject.kind === "term" && subject.id === "wezterm") {
    if (subject.os === "linux") return SYNC_OUTPUT_RENDERED_WEZTERM_LINUX.has(subject.version)
    if (subject.os === "macos") return SYNC_OUTPUT_RENDERED_WEZTERM_MACOS.has(subject.version)
  }
  if (subject.kind === "mux" && subject.os === "linux") {
    if (subject.id === "screen") return SYNC_OUTPUT_RENDERED_SCREEN_LINUX.has(subject.version)
    if (subject.id === "tmux") return SYNC_OUTPUT_RENDERED_TMUX_LINUX.has(subject.version)
    if (subject.id === "zellij") return SYNC_OUTPUT_RENDERED_ZELLIJ_LINUX.has(subject.version)
    if (subject.id === "herdr") return SYNC_OUTPUT_RENDERED_HERDR_LINUX.has(subject.version)
  }
  return false
}

/**
 * 34899 (@cto REVISE 1, r2 C1-C5): the one subject whose frame shows each prompt mark as a boundary of its own.
 * Its OSC 133/633 mark rows read that frame differential instead of the cursor-position arm; every other subject
 * keeps the cursor arm, so no second grading mechanism is introduced for them.
 */
function promptMarkBoundaryRendering(subject: { kind: "term" | "lib" | "mux"; id: string } | undefined): boolean {
  return subject?.kind === "term" && subject.id === "warp"
}

/** Run-fatal: a row's wall could not prove its held viewport back at the bottom (34645, @cto e1cfff79 item 2). */
class ViewportReturnRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ViewportReturnRefused"
  }
}

/**
 * Collect the real callback result, without treating its legacy boolean as an observation.
 *
 * The run's cancellation is bound here, so every TTY wait and write it starts reads the same signal
 * (#34941): a client that leaves stops an active callback, not just the next row.
 */
export function runProbeBatch(
  options: Parameters<typeof runProbeBatchInRun>[0],
): ReturnType<typeof runProbeBatchInRun> {
  return withRunSignal(options?.signal, () => runProbeBatchInRun(options))
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

/**
 * Read the extracted WezTerm image control record written by `scripts/linux-container-run.sh` from a single
 * stored control run file (#34529 Piece 43 Step 1). Never falls back to target env vars or defaults: any
 * missing, malformed, or incomplete record returns `undefined` so mux image demotion stays in force.
 */
export function readOuterImageControlRecord(recordPath: string): OuterImageControlRun | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath, "utf8"))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if ("missing" in record) return undefined
  if (record.terminalId !== "wezterm") return undefined
  if (typeof record.controlRunId !== "string" || record.controlRunId.trim().length === 0) return undefined
  if (typeof record.version !== "string" || record.version.trim().length === 0) return undefined
  if (typeof record.configSha256 !== "string" || !SHA256_HEX_PATTERN.test(record.configSha256)) return undefined
  if (!Array.isArray(record.supportedFeatures)) return undefined
  const supportedFeatures = record.supportedFeatures.filter(
    (entry): entry is "extensions.iterm2-images" | "extensions.sixel" | "sgr.hidden" =>
      entry === "extensions.iterm2-images" || entry === "extensions.sixel" || entry === "sgr.hidden",
  )
  if (supportedFeatures.length === 0) return undefined
  return {
    terminalId: "wezterm",
    controlRunId: record.controlRunId.trim(),
    version: record.version.trim(),
    configSha256: record.configSha256,
    supportedFeatures,
  }
}

/**
 * Read a verified direct-terminal Kitty animation control record (#34529 Piece 43 Step 3 & Piece 65 Commit 2):
 * accepts either the extracted control record written by `scripts/linux-container-run.sh` (`{ terminalId,
 * controlRunId, version }`) OR a full stored direct Kitty control `run.json` (`TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN`).
 * Never falls back to target env vars or guesses missing fields.
 */
export function readOuterKittyAnimationControlRecord(recordPath: string): OuterKittyAnimationControl | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath, "utf8"))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if ("missing" in record) return undefined
  if (
    typeof record.terminalId === "string" &&
    record.terminalId.trim().length > 0 &&
    typeof record.controlRunId === "string" &&
    record.controlRunId.trim().length > 0 &&
    typeof record.version === "string" &&
    record.version.trim().length > 0
  ) {
    return {
      terminalId: record.terminalId.trim(),
      controlRunId: record.controlRunId.trim(),
      version: record.version.trim(),
    }
  }
  const runId = typeof record.runId === "string" ? record.runId.trim() : ""
  const subject =
    record.subject && typeof record.subject === "object" && !Array.isArray(record.subject)
      ? (record.subject as Record<string, unknown>)
      : undefined
  const results = Array.isArray(record.results) ? record.results : undefined
  if (!runId || !subject || !results) return undefined
  if (subject.kind !== "term" || subject.mux != null || subject.outerTerminal != null) return undefined
  const terminalId = typeof subject.id === "string" ? subject.id.trim() : ""
  const version = typeof subject.version === "string" ? subject.version.trim() : ""
  if (!terminalId || !version) return undefined
  const animationSupported = results.some(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      (entry as Record<string, unknown>).featureId === "extensions.kitty-graphics.animation" &&
      (entry as Record<string, unknown>).status === "supported",
  )
  if (!animationSupported) return undefined
  return { terminalId, controlRunId: runId, version }
}

function parseXtermTraceCommandVerdict(raw: unknown): XtermTraceCommandVerdict | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.payload !== "string" || value.payload.length === 0) return undefined
  const validVerdict = (v: unknown): v is "unrecognized" | "found-no-data" | "known" | "mixed" =>
    v === "unrecognized" || v === "found-no-data" || v === "known" || v === "mixed"
  if (value.st !== undefined && !validVerdict(value.st)) return undefined
  if (value.bel !== undefined && !validVerdict(value.bel)) return undefined
  if (value.stCpr !== undefined && typeof value.stCpr !== "boolean") return undefined
  if (value.belCpr !== undefined && typeof value.belCpr !== "boolean") return undefined
  return {
    payload: value.payload,
    ...(value.st !== undefined && { st: value.st }),
    ...(value.bel !== undefined && { bel: value.bel }),
    ...(value.stCpr !== undefined && { stCpr: value.stCpr }),
    ...(value.belCpr !== undefined && { belCpr: value.belCpr }),
  }
}

/**
 * Read the extracted xterm `--enable-trace` control record written by `scripts/linux-container-run.sh` from a single
 * stored control run and its sibling `Trace-parent.out` (#34529 Piece 54). Never falls back or guesses.
 */
export function readXtermTraceControlRecord(recordPath: string): XtermTraceControlRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath, "utf8"))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if ("missing" in record) return undefined
  if (record.terminalId !== "xterm") return undefined
  if (typeof record.controlRunId !== "string" || record.controlRunId.trim().length === 0) return undefined
  if (typeof record.version !== "string" || record.version.trim().length === 0) return undefined
  if (typeof record.sourceArchiveSha256 !== "string" || !SHA256_HEX_PATTERN.test(record.sourceArchiveSha256)) {
    return undefined
  }
  if (typeof record.traceSha256 !== "string" || !SHA256_HEX_PATTERN.test(record.traceSha256)) return undefined
  if (
    !Array.isArray(record.configureFlags) ||
    !record.configureFlags.every((flag): flag is string => typeof flag === "string")
  ) {
    return undefined
  }
  if (!record.controls || typeof record.controls !== "object" || Array.isArray(record.controls)) return undefined
  const controlsRaw = record.controls as Record<string, unknown>
  const osc2 = parseXtermTraceCommandVerdict(controlsRaw.osc2)
  const madeUp7999 = parseXtermTraceCommandVerdict(controlsRaw.madeUp7999)
  if (!osc2 || !madeUp7999) return undefined
  const bareMadeUp7999 =
    controlsRaw.bareMadeUp7999 === undefined ? undefined : parseXtermTraceCommandVerdict(controlsRaw.bareMadeUp7999)
  if (controlsRaw.bareMadeUp7999 !== undefined && !bareMadeUp7999) return undefined
  const bareKnown4 =
    controlsRaw.bareKnown4 === undefined ? undefined : parseXtermTraceCommandVerdict(controlsRaw.bareKnown4)
  if (controlsRaw.bareKnown4 !== undefined && !bareKnown4) return undefined
  const osc555WithText =
    controlsRaw.osc555WithText === undefined ? undefined : parseXtermTraceCommandVerdict(controlsRaw.osc555WithText)
  if (controlsRaw.osc555WithText !== undefined && !osc555WithText) return undefined
  if (!record.commands || typeof record.commands !== "object" || Array.isArray(record.commands)) return undefined
  const commands: Record<string, XtermTraceCommandVerdict> = {}
  for (const [key, entry] of Object.entries(record.commands as Record<string, unknown>)) {
    const verdict = parseXtermTraceCommandVerdict(entry)
    if (!verdict || verdict.payload !== key) return undefined
    commands[key] = verdict
  }
  return {
    terminalId: "xterm",
    controlRunId: record.controlRunId.trim(),
    version: record.version.trim(),
    sourceArchiveSha256: record.sourceArchiveSha256,
    configureFlags: [...record.configureFlags],
    traceSha256: record.traceSha256,
    controls: {
      osc2,
      madeUp7999,
      ...(bareMadeUp7999 !== undefined && { bareMadeUp7999 }),
      ...(bareKnown4 !== undefined && { bareKnown4 }),
      ...(osc555WithText !== undefined && { osc555WithText }),
    },
    commands,
  }
}

/** Convert Nix SRI `sha256-<base64>` to 64-lowercase-hex SHA-256; returns `undefined` on any other string. */
export function sha256HexFromSri(sri: string | undefined): string | undefined {
  if (!sri || !sri.startsWith("sha256-")) return undefined
  const bytes = Buffer.from(sri.slice("sha256-".length), "base64")
  if (bytes.length !== 32) return undefined
  const hex = bytes.toString("hex")
  return SHA256_HEX_PATTERN.test(hex) ? hex : undefined
}

/** Parse the delivered xterm build metadata from the container environment when not explicitly supplied. */
export function resolveEnvXtermDeliveredBuild(version: string | undefined): XtermDeliveredBuild | undefined {
  if (!version) return undefined
  const sourceArchiveSha256 = sha256HexFromSri(process.env.TERMINFO_TARGET_SOURCE_SRI)
  const rawFlags = process.env.TERMINFO_XTERM_CONFIGURE_FLAGS
  if (!sourceArchiveSha256 || !rawFlags) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(rawFlags)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed) || !parsed.every((flag): flag is string => typeof flag === "string")) return undefined
  return { version, sourceArchiveSha256, configureFlags: [...parsed] }
}

function parseGhosttyOscEndingResult(raw: unknown): GhosttyOscEndingResult | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.tag !== "string" || value.tag.length === 0) return undefined
  if (typeof value.truncated !== "boolean") return undefined
  if (value.content !== undefined && typeof value.content !== "string") return undefined
  return {
    tag: value.tag,
    truncated: value.truncated,
    ...(value.content !== undefined && { content: value.content }),
  }
}

function parseGhosttyOscCommandResult(raw: unknown): GhosttyOscCommandResult | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.payload !== "string" || value.payload.length === 0) return undefined
  const st = value.st === undefined ? undefined : parseGhosttyOscEndingResult(value.st)
  const bel = value.bel === undefined ? undefined : parseGhosttyOscEndingResult(value.bel)
  if ((value.st !== undefined && !st) || (value.bel !== undefined && !bel)) return undefined
  return {
    payload: value.payload,
    ...(st !== undefined && { st }),
    ...(bel !== undefined && { bel }),
  }
}

/**
 * Read the Ghostty offline OSC parser control record written by `native/ghostty-osc-parser` (#34529 Piece 55 step 2).
 * Never falls back or guesses.
 */
export function readGhosttyParserControlRecord(recordPath: string): GhosttyOscParserControlRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(recordPath, "utf8"))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if ("missing" in record) return undefined
  if (record.terminalId !== "ghostty") return undefined
  if (typeof record.version !== "string" || record.version.trim().length === 0) return undefined
  if (typeof record.sourceArchiveSha256 !== "string" || !SHA256_HEX_PATTERN.test(record.sourceArchiveSha256)) {
    return undefined
  }
  if (typeof record.unknownMaxBytes !== "number" || !Number.isSafeInteger(record.unknownMaxBytes)) return undefined
  if (!record.controls || typeof record.controls !== "object" || Array.isArray(record.controls)) return undefined
  const controlsRaw = record.controls as Record<string, unknown>
  const osc2 = parseGhosttyOscCommandResult(controlsRaw.osc2)
  const osc8 = parseGhosttyOscCommandResult(controlsRaw.osc8)
  const madeUp7999 = parseGhosttyOscCommandResult(controlsRaw.madeUp7999)
  if (!osc2 || !osc8 || !madeUp7999) return undefined
  if (!record.commands || typeof record.commands !== "object" || Array.isArray(record.commands)) return undefined
  const commands: Record<string, GhosttyOscCommandResult> = {}
  for (const [key, entry] of Object.entries(record.commands as Record<string, unknown>)) {
    const verdict = parseGhosttyOscCommandResult(entry)
    if (!verdict || verdict.payload !== key) return undefined
    commands[key] = verdict
  }
  return {
    terminalId: "ghostty",
    version: record.version.trim(),
    sourceArchiveSha256: record.sourceArchiveSha256,
    unknownMaxBytes: record.unknownMaxBytes,
    controls: { osc2, osc8, madeUp7999 },
    commands,
  }
}

/** Parse the delivered Ghostty build metadata from the container environment when not explicitly supplied. */
export function resolveEnvGhosttyDeliveredBuild(version: string | undefined): GhosttyDeliveredBuild | undefined {
  if (!version) return undefined
  const sourceArchiveSha256 = sha256HexFromSri(process.env.TERMINFO_TARGET_SOURCE_SRI)
  if (!sourceArchiveSha256) return undefined
  return { version, sourceArchiveSha256 }
}

interface DeliveredOscSendEntry {
  readonly payload: string
  readonly ending: "st" | "bel"
  readonly ok: boolean
  readonly cpr?: string
  readonly reason?: string
  readonly raw: string
}

/**
 * Send every command payload of a parser-control row with both ST and BEL endings followed by CPR, checking that only
 * CPR + DA1 arrive back. Shared by xterm trace control (#34529 Piece 54) and Ghostty parser control (Piece 55 step 2).
 */
async function sendDeliveredOscCommandsWithCpr(
  ctx: TermProbeSource,
  commands: readonly string[],
): Promise<DeliveredOscSendEntry[]> {
  const sent: DeliveredOscSendEntry[] = []
  for (const payload of commands) {
    for (const [ending, suffix] of [
      ["st", "\x1b\\"],
      ["bel", "\x07"],
    ] as const) {
      const reply = await ctx.queryWithSentinelOutcome(`\x1b]${payload}${suffix}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000)
      const check = exactCprOnly(reply.raw)
      sent.push(
        check.ok
          ? { payload, ending, ok: true, cpr: check.cpr, raw: reply.raw }
          : { payload, ending, ok: false, reason: check.reason, raw: reply.raw },
      )
    }
  }
  return sent
}

async function runProbeBatchInRun(
  options: {
    ids?: string[]
    capture?: ProbeCapture
    /** Timed series capture on the same window (used ONLY by `sgr.blink` and `modes.synchronized-output` on macOS, #34529). */
    captureSeries?: ProbeCaptureSeries
    /** The pixel adapter's fixed wait before it reads the screen, when it declares one (#33032). */
    captureSettleMs?: number
    /** #33204: this adapter writes a request's duringSettle bytes inside its own settle. */
    captureDuringSettle?: true
    /** What the installed adapter reads; a text adapter is honest even where pixel geometry was
     * refused, so it is installed regardless of `captureGeometryRefusal`. */
    captureKind?: "pixels" | "text-cells"
    /**
     * #34940: the qualified terminal-owned text adapter, kept beside a pixel `capture`. Each probe with
     * `textClaim: "characters"` and cellReadback reads it instead of pixels; it is absent on a text-only run, where
     * `capture` is already that adapter, and on any run without a text qualification recipe.
     */
    textCellsCapture?: ProbeCapture
    /** Prepare owned capture through its existing factory, query trace and frame recorder. */
    prepareCapture?: (input: {
      source: TermProbeSource
      featureId: string
      /** The row whose read asked for this preparation, when a later row renews the origin; absent
       * on the pre-flight, which no row asked for (#34306 AC1). */
      row?: string
      recordCapture: (result: CapturedProbeFrame) => void
      /**
       * A screen mode a selected row declared (`termScreenMode`), whose paint this preparation and every
       * renewal it installs also witness (#34932, @cto 34932-reverse-seam-ruling-2325 item 1). Absent keeps the normal calibration.
       */
      screenMode?: "reverse"
      /** All non-primary screen modes declared by selected rows in this session (#37701, @cto be5f14e5). */
      screenModes?: readonly CaptureScreenMode[]
      /** A preparation that can read held viewports returns the per-row reader factory (34693). */
    }) => Promise<void | { readonly heldViewportReaderFor?: HeldViewportReaderFor }>
    /**
     * The one after-probes call point: runs once after every probe callback and the final ownership
     * check, through the same query trace and frame recorder. The caller decides what belongs before
     * probes and what after; an owner that closes and proves its window qualifies text here (32670).
     */
    finishCapture?: (input: {
      source: TermProbeSource
      featureId: string
      recordCapture: (result: CapturedProbeFrame) => void
      /** Same shape as prepareCapture's; a factory returned after the last row reaches no row. */
    }) => Promise<void | { readonly heldViewportReaderFor?: HeldViewportReaderFor }>
    /**
     * The named cause when this run's owned capture pre-flight refused to map the terminal's own
     * cell-to-pixel geometry (28785): it reaches each row's context so a refused row NAMES the
     * cause instead of reporting only that no capture adapter exists. Absent when an adapter was
     * installed, and absent when this run has no capture path at all. Named captureGeometryRefusal
     * so it does not collide with probe-defs' own captureRefusal (a row refusing to capture an
     * undersized terminal) — one name per concept (@cto, 28785 REVISE round 2, must 4).
     */
    captureGeometryRefusal?: string
    input?: InputFixture & {
      resizeWindow?(width: number, height: number, featureId?: string): Promise<{ width: number; height: number }>
      toggleSideBar?(): Promise<void>
    }
    /** Hosted macOS OSC 8 Cmd-click driver (GitHub-hosted Mac only, #34529 Piece 13). */
    macLinkClick?: MacLinkClickDriver
    /** Hosted macOS cmux plain triple-click + Cmd+C shell-marks driver (GitHub-hosted Mac only, #34529 Piece 18). */
    macCmuxMarks?: CmuxSelectionDriver
    /** Hosted macOS OSC 0 title driver (#34529 Piece 14 Commit 1). */
    macOsc0?: MacOsc0Driver
    /** Hosted macOS OSC 1 icon-name driver (minimizes window on GitHub-hosted Mac only, #34529 Piece 14 Commit 2). */
    macOsc1?: MacOsc1Driver
    /** Hosted macOS Warp new-tab shell cwd driver for extensions.osc7-cwd (#34529 Piece 60b). */
    warpNewTabOsc7?: Omit<WarpNewTabOsc7Options, "runId" | "waitCprFence" | "verifyOurTabActive"> & {
      readonly postActiveLetterKey?: () => Promise<void>
      readonly verifyOurTabActive?: () => Promise<boolean>
    }
    /** The subject owner's viewport route (34313); only the history rows read it, never the public input fixture. */
    viewportScroll?: ViewportScroll
    /** Read-only Windows OS locale fallback when POSIX locale env vars are unset (#34529 Piece 71). */
    readWindowsLocale?: () => WindowsLocaleReading
    /** Hosted disposable macOS Light/Dark appearance switcher (#34529); only `modes.color-scheme-reporting`. */
    darwinColorScheme?: DarwinColorSchemeSwitcher
    ownedTerminal?: OwnedTerminal
    /** The classic console's own trace, read before the batch (#34529). */
    readParserTrace?: TermProbeSource["readParserTrace"]
    /** cmux's `notification.list` reading over the `cmuxOnly` control socket (#34529 Piece 38). */
    readCmuxNotifications?: TermProbeSource["readCmuxNotifications"]
    /** Terminal.app 2.15 prompt-mark visual reader using `Command-U` (`super+u`) as positive control (#34529 Piece 45 point 2). */
    macTerminalAppMark?: TermProbeSource["terminalAppPromptMark"]
    /** Four-surface OSC 9;4 progress reader (window, tab bar, title bar, Dock icon) for Terminal.app & Warp (#34529 Piece 45 point 6). */
    macOsc9Progress?: TermProbeSource["macOsc9Progress"]
    /** cmux whole-window sidebar + `cmuxOnly` control-socket OSC 9;4 progress driver (#34529 Piece 59). */
    cmuxOsc9Progress?: TermProbeSource["cmuxOsc9Progress"]
    /** Windows visible-window & ownership check for classic `conhost` `extensions.osc52-read` (#34529 Piece 80 point 5). */
    conhostOsc52ReadWindowCheck?: TermProbeSource["conhostOsc52ReadWindowCheck"]
    conhostTaskbarProgress?: TermProbeSource["conhostTaskbarProgress"]
    windowsOsc8Link?: TermProbeSource["windowsOsc8Link"]
    /** Read-only macOS visible-window driver for VS Code & Cursor OSC 9 whole-window picture probe (#34529 Piece 80 point 4). */
    editorOsc9Notification?: TermProbeSource["editorOsc9Notification"]
    /** Read-only CoreAudio output-running reader for OSC 440 (#34529 Piece 45 point 5). */
    macOsc440Audio?: TermProbeSource["macOsc440Audio"]
    /** Hosted macOS OSC 5522 write probe driver for Terminal.app & iTerm2 (#34529 Piece 45 point 7). */
    macOsc5522Write?: TermProbeSource["macOsc5522Write"]
    /** Hosted macOS `NSCursor.currentSystem` pointer-shape driver for `extensions.osc22-pointer` (#34529 Piece 46 Step 4). */
    macOsc22Pointer?: TermProbeSource["macOsc22Pointer"]
    /** Hosted macOS fast `SCStream` driver for `extensions.osc555-flash` (#34529 Piece 64 Commit 1). */
    macOsc555Stream?: TermProbeSource["macOsc555Stream"]
    /** Hosted macOS fast `SCStream` driver for `modes.decsclm` (#34529 Piece 64 Commit 2). */
    macSmoothScrollStream?: TermProbeSource["macSmoothScrollStream"]
    /** Hosted macOS fast `SCStream` driver for `modes.synchronized-output` (#34529 Piece 67, Terminal & Warp). */
    macSyncOutputStream?: TermProbeSource["macSyncOutputStream"]
    /** Hosted Windows fast `PrintWindow` driver for `modes.synchronized-output` (#34529 Piece 74 Part C, classic conhost). */
    windowsSyncOutputStream?: TermProbeSource["windowsSyncOutputStream"]
    /**
     * 34753: the response that asked for this run is gone. Checked between rows and never allowed to
     * become a row's own collector-error, so a cancelled collection stops instead of finishing a batch
     * nobody is reading; the caller's lease and trace owners still run their real cleanup paths.
     */
    signal?: AbortSignal
    /** Sees every probe write before it is sent: an owned reader that must know what was drawn. */
    onWrite?: (text: string) => void
    captureRunId?: string
    out?: NodeJS.WriteStream
    geometryCorroboration?: GeometryCorroboration
    /** Stored direct outer-terminal control run proving Kitty animation playback for mux runs (#34529 Piece 43 Step 3). */
    outerKittyAnimationControl?: OuterKittyAnimationControl
    /** Path to the extracted outer-kitty-animation-control.json record read from ONE stored control run file (no fallback). */
    outerKittyAnimationControlRecordPath?: string
    /** Stored direct WezTerm control run proving red and blue images for mux image rows (#34529 Piece 43 Step 1). */
    outerImageControl?: OuterImageControlRun
    /** Path to the extracted outer-image-control.json record read from ONE stored control run file (no fallback). */
    outerImageControlRecordPath?: string
    /** Outer terminal version and start-settings SHA-256 for mux image attribution (#34529 Piece 43 Step 1). */
    outerVersion?: string
    outerConfigSha256?: string
    /** True ONLY in the control-only xterm `--enable-trace` run: sends commands with both endings to record Trace-parent.out (#34529 Piece 54). */
    xtermTraceCapture?: boolean
    /** Stored xterm `--enable-trace` control record for delivered xterm runs (#34529 Piece 54). */
    xtermTraceControl?: XtermTraceControlRecord
    /** Path to the extracted xterm-trace-control.json record written by `scripts/linux-container-run.sh` (#34529 Piece 54). */
    xtermTraceControlRecordPath?: string
    /** Delivered xterm build's source archive SHA-256 and configure flags for control comparison (#34529 Piece 54). */
    xtermDeliveredBuild?: XtermDeliveredBuild
    /** Offline Ghostty OSC parser control record for delivered Linux Ghostty runs (#34529 Piece 55 step 2). */
    ghosttyParserControl?: GhosttyOscParserControlRecord
    /** Path to the Ghostty OSC parser control record written by `scripts/linux-container-run.sh` (#34529 Piece 55 step 2). */
    ghosttyParserControlRecordPath?: string
    /** Delivered Ghostty build's version and source archive SHA-256 for parser control comparison (#34529 Piece 55 step 2). */
    ghosttyDeliveredBuild?: GhosttyDeliveredBuild
    /** The target this run is measuring, from the measured side (the launched app), never read out
     * of the receipt. A receipt naming another target is refused before the first write (27874). */
    subject?: {
      kind: "term" | "lib" | "mux"
      id: string
      os: string
      version?: string
      outerTerminal?: string | null
    }
    /** Exact-version App declarations selected by the collector; only unresolved callbacks use them. */
    appDeclarations?: Readonly<Record<string, string>>
    /** On in every real collection: the run's own reader checks each finished row, and a row it refuses ends alone. */
    askReader?: boolean
    draft?: Pick<RunDraft, "results"> & Partial<Pick<RunDraft, "subject">>
    onCheckpoint?: (batch: ProbeBatch) => void
    /**
     * #44175 12 (@cpo/term, Zellij 0.46.1 in Kitty): where this run's own messages go. Never `process.stderr` on a
     * recorded run: inside a multiplexer the pane shows stderr too, so a message written there lands in the very
     * picture the run compares. Absent, the message still goes to stderr, so an inline caller loses nothing.
     */
    runMessage?: (line: string) => void
    /**
     * The outer control a mux colour negative needs (#33041): the placed outer-terminal record the
     * launcher matched, or why there is none, plus the declared harness profile and mux config the
     * default-colour assumption rests on. Absent on a run that is not a mux run.
     */
    colourControl?: { outer: OuterColourControl; harnessProfile: string; muxConfig: string }
    qualifiedLigatureFont?: string
    /** Hosted macOS ligature font setup + same-run shape/CoreText verifier (#34529). */
    darwinLigatureFont?: {
      readonly family: string
      readonly verify: NonNullable<TermProbeSource["verifyLigatureFont"]>
    }
    /** Hosted Windows ligature font setup + same-run shape/DirectWrite verifier (#34529 Piece 74). */
    windowsLigatureFont?: {
      readonly family: string
      readonly verify: NonNullable<TermProbeSource["verifyLigatureFont"]>
    }
    /** Linux xterm ligature font setup + same-run "0gQ1&" shape verifier (#34529 Piece 86 C). */
    linuxLigatureFont?: {
      readonly family: string
      readonly verify: NonNullable<TermProbeSource["verifyLigatureFont"]>
    }
  } = {},
): Promise<ProbeBatch> {
  const out = options.out ?? process.stdout
  const { expected, selected } = selectAppProbes(
    options.ids,
    options.subject?.id,
    options.macLinkClick !== undefined ||
      options.windowsOsc8Link !== undefined ||
      Boolean(process.env.TERMINFO_LINK_RECORD),
    options.macOsc1 !== undefined,
  )
  // #39690: wall-stopped rows' timing, re-serialized into collector.rowTiming whenever a row hits its wall.
  const rowTiming = new Map<string, RowTiming>()
  // #39689: host capture timing measured earlier in this batch, separated by capture kind so fast
  // text-cells or non-anchored pixel reads never dilute sentinel-anchored pixel budgets.
  const servedAnchoredPixelMs: number[] = []
  const servedCaptureMs: Record<"pixels" | "text-cells", number[]> = {
    pixels: [],
    "text-cells": [],
  }
  let calibrationRawGapsMs: number[] = []
  const batch: ProbeBatch = {
    results:
      options.draft?.results ??
      PROBE_DEFS.map((probe) => ({
        featureId: probe.id,
        status: "probe-todo",
        attempt: { scope: "none" },
        tests: [],
        reason: "Required callback has not started",
      })),
    rawReplies: {},
    observations: [],
    assertions: [],
    notTested: [],
    ungradedDiagnostics: {},
    suiteComplete: false,
    screenshotRefs: [],
    textSnapshotRefs: [],
  }
  const geometryChecks: Array<{
    featureId: string
    pre?: GeometryMeasurement
    post?: GeometryMeasurement
    diagnostic?: string
    widthChange?: {
      atStart: { rows: number; cols: number }
      beforeRow: { rows: number; cols: number }
      afterRow?: { rows: number; cols: number }
      decidedByAnswersOnly: boolean
      decidedByOpenedAddresses?: true
    }
  }> = []
  const unavailable = (error: unknown): GeometryMeasurement => ({
    status: "unavailable",
    at: new Date().toISOString(),
    source: options.ownedTerminal?.geometrySource ?? "unavailable: no verified output device",
    diagnostic: error instanceof Error ? error.message : String(error),
    stdout: "",
    stderr: "",
  })
  const readGeometry = async (): Promise<GeometryMeasurement> => {
    try {
      if (!options.ownedTerminal) throw new Error("No owned geometry reader")
      return await options.ownedTerminal.readGeometry()
    } catch (error) {
      return unavailable(error)
    }
  }
  // Ownership is checked ONCE, before the first write, never per probe (27832 amendment 1). A
  // mutation-and-readback probe additionally needs a verified disposable receipt or the verified
  // run-scoped process arm. An env flag, caller option or shared application owner grants neither.
  const ownsTerminal = ownedTerminalVerifiedFor(options.ownedTerminal, options.captureRunId ?? "", out)
  const processOwnerBasis = ownedTerminalProcessBasisFor(options.ownedTerminal, options.captureRunId ?? "", out)
  const clipboard = ownsTerminal ? options.ownedTerminal?.clipboard : undefined
  const assertOwned = clipboard?.assertOwned.bind(clipboard)
  const custody: { failure?: { error: unknown } } = {}
  const verify = assertOwned
    ? async () => {
        if (custody.failure) throw custody.failure.error
        try {
          await assertOwned()
        } catch (error) {
          custody.failure ??= { error }
          throw custody.failure.error
        }
      }
    : undefined
  const disposable = resolveDisposableReceipt()
  // Bind BEFORE the first write: a receipt for another target must not authorize this terminal, and
  // checking it afterwards would mean the wrong terminal was already written to. (27874)
  if (disposable) {
    bindReceiptToRun(disposable, options.subject, "collector.disposableOwnership")
  }
  const authorizedToWrite = ownsTerminal || Boolean(disposable)
  if (disposable?.appLaunch) {
    batch.appLaunch = disposable.appLaunch
    if (disposable.appLaunch.argv === undefined) {
      batch.rawReplies["collector.appLaunchTrace"] = JSON.stringify({
        argvAbsentReason: `${disposable.appLaunch.executablePath}: hosted wrapper or unpromoted route did not observe an app invocation array`,
      })
    }
  } else if (disposable?.kind === "github-hosted-runner") {
    batch.rawReplies["collector.appLaunchTrace"] = JSON.stringify({
      argvAbsentReason: "Hosted platform measured no app launch receipt; invocation array was not recorded",
    })
  }
  batch.rawReplies["collector.disposableOwnership"] = JSON.stringify(
    disposable
      ? {
          kind: disposable.kind,
          runId: disposable.runId,
          collectedAt: disposable.collectedAt,
          receiptSha256: disposable.sha256,
          ...(disposable.declaredTarget ? { declaredTarget: disposable.declaredTarget } : {}),
          ...(disposable.identity ? { identity: disposable.identity } : {}),
        }
      : { kind: "shared" },
  )
  // ONE measured context fact for the whole run (28752): how this terminal decodes a plainly
  // written two-byte UTF-8 character. A row whose oracle compares plainly written glyphs asks for
  // it before grading; the first ask measures, every later ask reads the same answer, and the raw
  // reply is recorded beside the other collector facts so a reader can see what was measured.
  // The ATTEMPT is the memo, not its fulfilled value (@dev/review2): two rows that ask before the
  // first round trip returns share ONE measurement instead of racing a second, and an attempt that
  // fails stays failed for the batch rather than being retried by every later row — so the run's
  // recorded fact and the answer each row grades against are always the same single attempt.
  let decodingAttempt: Promise<Utf8DecodingReading> | undefined
  const readUtf8Decoding = (): Promise<Utf8DecodingReading> => {
    if (!decodingAttempt) {
      const queries: TTYQueryTrace[] = []
      const events: TTYTraceEvent[] = []
      let decoding: Utf8DecodingReading | undefined
      decodingAttempt = withTTYQueryTrace(queries, events, measureUtf8Decoding, {
        onLog(log) {
          batch.rawReplies["collector.utf8Decoding.callLog"] = JSON.stringify(log)
        },
      })
        .then((reading) => {
          decoding = reading
          return reading
        })
        .finally(() => {
          batch.rawReplies["collector.utf8Decoding"] = JSON.stringify({
            decoding,
            writes: events.filter((event) => event.kind === "write").map((event) => event.sequence),
            queries,
            events,
          })
        })
    }
    return decodingAttempt
  }
  // Preparation belongs to the batch; an RIS write expires its geometry after that row finishes.
  // Keep each preparation's evidence, and finish once after the last when the caller asks.
  let capturePrepared = false
  let capturePreparations = 0
  let captureGeometry: TermProbeSource["captureGeometry"]
  let renewMuxReflowGeometry: TermProbeSource["renewCaptureGeometry"]
  // 34693: the last successful preparation's per-row held-viewport reader factory; a refusal clears it.
  let heldViewportReaderFor: HeldViewportReaderFor | undefined
  let captureGeometryRefusal = options.captureGeometryRefusal
  // #30932 S1: the preparation every later row's crops are measured against, by the id its own
  // paint log is retained under, so a replayed row names the installation it actually used.
  let activeCalibrationId: string | undefined
  const recordCapture = (
    featureId: string,
    captures: CapturedProbeFrame[],
    result: CapturedProbeFrame,
    expectedRole?: ObservationFrame["role"],
  ) => {
    if (
      (expectedRole !== undefined && result.frame.role !== expectedRole) ||
      !/^sha256:[a-f0-9]{64}$/.test(result.frame.ref)
    ) {
      throw new Error(`Capture adapter returned an invalid frame for ${featureId}`)
    }
    captures.push(result)
    listCapturedFrame(result.frame)
  }
  // The frame's own kind decides which list holds its ref, so a text snapshot is never listed as a
  // screenshot. Placement copies exactly these lists, so a kept frame that skips them is placed with no file.
  const listCapturedFrame = (frame: CapturedProbeFrame["frame"]) => {
    const refs = frame.kind === "text-cells" ? batch.textSnapshotRefs : batch.screenshotRefs
    if (!refs.includes(frame.ref)) refs.push(frame.ref)
  }
  // 35009: an owned App reader's window capture returns outside the probe's capture callback, and its frame
  // sits in the reading's detail and callback response; it enters the same lists here, by the same rule.
  const recordReaderCapture = (featureId: string, captured: unknown) => {
    const frame = (captured as { frame?: { kind?: unknown; ref?: unknown } } | null)?.frame
    if (typeof frame?.kind !== "string" || typeof frame.ref !== "string" || !/^sha256:[a-f0-9]{64}$/.test(frame.ref)) {
      throw new Error(`App reader capture for ${featureId} returned no typed frame with a sha256 ref`)
    }
    listCapturedFrame(frame as CapturedProbeFrame["frame"])
  }
  const prepareCaptureWith = async (
    prepareCapture: typeof options.prepareCapture,
    probe: ProbeDefinition,
    preGeometry?: GeometryMeasurement,
    calibrationId = "collector.captureCalibration",
    askingRow?: string,
    rowIndex?: number,
    screenMode?: "reverse",
    screenModes?: readonly CaptureScreenMode[],
  ): Promise<void> => {
    if (prepareCapture) {
      if (!authorizedToWrite) throw new Error("Capture preparation requires verified terminal ownership before paint")
      const declared = ownsTerminal ? options.ownedTerminal?.geometryAtGrant : undefined
      const reported = options.geometryCorroboration
      let preparationGrid: { rows: number; cols: number } | undefined
      const calibrationQueries: TTYQueryTrace[] = []
      const calibrationEvents: TTYTraceEvent[] = []
      const calibrationCaptures: CapturedProbeFrame[] = []
      try {
        if (reported?.query.reason === "timeout") {
          throw new Error(
            `Capture calibration CSI 18t timed out; repeat the run. Reply: ${JSON.stringify(reported.query)}`,
          )
        }
        if (reported?.status === "conflict" || reported?.status === "malformed") {
          throw Object.assign(
            new Error(`Capture calibration verified grid disagrees with terminal reply: ${reported.status}`),
            { name: "CaptureCalibrationRefused" },
          )
        }
        if (declared?.status !== "measured") {
          if (
            !reported ||
            !["agree", "uncorroborated"].includes(reported.status) ||
            typeof reported.rows !== "number" ||
            typeof reported.cols !== "number" ||
            !Number.isSafeInteger(reported.rows) ||
            !Number.isSafeInteger(reported.cols) ||
            reported.rows < 2 ||
            reported.cols < 2
          ) {
            throw new Error(
              "Capture calibration verified grid is unavailable: no terminal grid reply or verified declared size",
            )
          }
          preparationGrid = { rows: reported.rows, cols: reported.cols }
        } else {
          const current = preGeometry ?? (await readGeometry())
          geometryChecks.push({ featureId: calibrationId, pre: current })
          if (current.status !== "measured") {
            throw new Error(`Capture calibration current owned grid is unavailable: ${current.diagnostic}`)
          }
          if (current.rows !== declared.rows || current.cols !== declared.cols) {
            throw new Error(
              `Capture calibration owned grid changed from grant ${declared.rows}x${declared.cols} to ${current.rows}x${current.cols}`,
            )
          }
          if (
            reported &&
            ["agree", "uncorroborated"].includes(reported.status) &&
            (reported.rows !== current.rows || reported.cols !== current.cols)
          ) {
            throw Object.assign(
              new Error(
                `Capture calibration current owned grid ${current.rows}x${current.cols} disagrees with terminal grid ${reported.rows}x${reported.cols}`,
              ),
              { name: "CaptureCalibrationRefused" },
            )
          }
          // 34672 (@cto warp-geometry-ruling-1252 condition 2): a rows-only conflict may not widen the
          // candidate set. The only counts painted are the stable owned PTY counts just checked against the
          // grant - never the terminal's reply, and never a second trial. A reply that also disagrees on
          // columns is not this status and never reaches here.
          if (reported?.status === "conflict-rows-only" && reported.cols !== current.cols) {
            throw Object.assign(
              new Error(
                `Capture calibration rejects a rows-only conflict whose columns differ: reply ${reported.rows}x${reported.cols}, owned ${current.rows}x${current.cols}`,
              ),
              { name: "CaptureCalibrationRefused" },
            )
          }
          preparationGrid = { rows: current.rows, cols: current.cols }
        }
        const preparationSource = createTermProbeSource({
          ...(options.onWrite && { onWrite: options.onWrite }),
          probe: { ...probe, termNeedsGeometry: true },
          geometry: preparationGrid,
          utf8Decoding: readUtf8Decoding,
        })
        // Outside the per-probe catch: an unproved restore fails the RUN, not one feature.
        const prepared = await withTTYOperation(
          () =>
            withTTYQueryTrace(
              calibrationQueries,
              calibrationEvents,
              () =>
                prepareCapture({
                  source: preparationSource,
                  featureId: calibrationId,
                  ...(askingRow !== undefined && { row: askingRow }),
                  ...(screenMode !== undefined && { screenMode }),
                  ...(screenModes !== undefined && screenModes.length > 0 && { screenModes }),
                  recordCapture: (captured) => recordCapture(calibrationId, calibrationCaptures, captured),
                }),
              {
                onLog(log) {
                  batch.rawReplies[calibrationId + ".callLog"] = JSON.stringify(log)
                },
              },
            ),
          out,
          verify,
        )
        captureGeometry = preparationSource.captureGeometry
        captureGeometryRefusal = preparationSource.captureGeometryRefusal
        // #39689: snapshot calibration's own raw frame gaps here, BEFORE later sentinel pre-paint frames
        // append to calibrationCaptures (34261).
        const measuredCalibrationGaps = consecutiveGapsMs(calibrationCaptures.map(({ frame }) => frame.capturedAt))
        if (measuredCalibrationGaps.length > 0) calibrationRawGapsMs = measuredCalibrationGaps
        const renew = preparationSource.renewCaptureGeometry
        const liveGrid = preparationGrid
        renewMuxReflowGeometry =
          renew && ownsTerminal && liveGrid
            ? async (row) => {
                const grid = await readGeometry()
                if (grid.status !== "measured") {
                  throw new Error(`Mux reflow could not read the resized owned pane grid: ${grid.diagnostic}`)
                }
                liveGrid.rows = grid.rows
                liveGrid.cols = grid.cols
                const renewed = await renew(row)
                captureGeometry = renewed
                return renewed
              }
            : undefined
        // The factory, never readers: each row builds its own, bound to its own source (34693).
        heldViewportReaderFor = captureGeometryRefusal ? undefined : (prepared || undefined)?.heldViewportReaderFor
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "CaptureCalibrationRefused") throw error
        captureGeometryRefusal = error.message
        renewMuxReflowGeometry = undefined
        heldViewportReaderFor = undefined
      } finally {
        // 34261 pre-paint retention: the recorder this preparation handed out keeps appending after it
        // returns - every sentinel read takes one raw frame before it paints - so the trace is read when
        // the batch is published rather than frozen into a string here, where those later rows were
        // lost. Reading it late costs one serialization per reader; none is done per acquisition.
        // This preparation's own outcome is settled here: `captureGeometryRefusal` is one variable the
        // next preparation overwrites, so the late read must not report a later preparation's refusal.
        const refusalAtPreparation = captureGeometryRefusal
        // #30932 S1: what this installation handed its rows, and the run position of the row it was
        // prepared for, so a row's stored association is checked against this record (never re-derived).
        const geometryAtPreparation =
          refusalAtPreparation === undefined && captureGeometry
            ? (JSON.parse(JSON.stringify(captureGeometry)) as NonNullable<TermProbeSource["captureGeometry"]>)
            : undefined
        const writesAtPreparation = calibrationEvents
          .filter((event) => event.kind === "write")
          .map((event) => event.sequence)
        Object.defineProperty(batch.rawReplies, `${calibrationId}.trace`, {
          enumerable: true,
          configurable: true,
          get: () =>
            JSON.stringify({
              grid: preparationGrid,
              geometryCorroboration: reported,
              refusal: refusalAtPreparation,
              ...(rowIndex !== undefined && { preparedAt: { row: probe.id, index: rowIndex } }),
              ...(geometryAtPreparation && { captureGeometry: geometryAtPreparation }),
              writes: writesAtPreparation,
              queries: calibrationQueries,
              events: calibrationEvents,
              captures: calibrationCaptures,
            }),
        })
        // A run-fatal calibration error drops this batch, so the failure draft keeps the trace only from here (30666).
        options.onCheckpoint?.(batch)
      }
      capturePrepared = true
    }
  }
  let sizeLeftBehind: string | undefined
  let textColourLeftBehind = false
  // #44175 12, cto's condition 3 (@cto 1c73b610): five wheel-downs pressed with no answer coming back and the page is
  // not returning at all, so the run stops there and says why instead of spending every later row on a stuck page.
  // Any answered position question clears the streak: that answer is what "the view came back" looks like in the trace.
  let unansweredWheelDownPresses = 0
  let wheelDownStall: string | undefined
  // #34529: a plain "a" that brought nothing back went somewhere else, once into a shell that had opened in the same
  // window. Nothing more is sent, and the whole run ends: what came just before may have measured the wrong place.
  let keyLost: string | undefined
  const stopOnLostKey = () => {
    if (keyLost !== undefined) throw new Error(keyLost)
  }
  // Cursor must prove its own binding with the accumulation row's single
  // Page Up, numbered reference and return before any other viewport test.
  const cursorKeys =
    (options.ownedTerminal?.viewportKeys?.route ?? options.viewportScroll?.route) === HOSTED_PAGE_ROUTES.cursor
  const xtermTraceCapture =
    options.xtermTraceCapture === true && options.subject?.kind === "term" && options.subject.id === "xterm"
  const xtermTraceRecordPath =
    options.xtermTraceControlRecordPath?.trim() || process.env.TERMINFO_XTERM_TRACE_CONTROL_RECORD?.trim()
  const xtermTraceDeliveredActive =
    !xtermTraceCapture &&
    options.subject?.kind === "term" &&
    options.subject.id === "xterm" &&
    (options.xtermTraceControl !== undefined || Boolean(xtermTraceRecordPath))
  const xtermTraceControlRecord = xtermTraceDeliveredActive
    ? (options.xtermTraceControl ??
      (xtermTraceRecordPath ? readXtermTraceControlRecord(xtermTraceRecordPath) : undefined))
    : undefined
  const xtermDeliveredBuild = xtermTraceDeliveredActive
    ? (options.xtermDeliveredBuild ?? resolveEnvXtermDeliveredBuild(options.subject?.version))
    : undefined
  const ghosttyParserRecordPath =
    options.ghosttyParserControlRecordPath?.trim() || process.env.TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD?.trim()
  const ghosttyParserDeliveredActive =
    options.subject?.kind === "term" &&
    options.subject.id === "ghostty" &&
    options.subject.os === "linux" &&
    !options.ownedTerminal?.muxAttachmentProof &&
    (options.ghosttyParserControl !== undefined || Boolean(ghosttyParserRecordPath))
  const ghosttyParserControlRecord = ghosttyParserDeliveredActive
    ? (options.ghosttyParserControl ??
      (ghosttyParserRecordPath ? readGhosttyParserControlRecord(ghosttyParserRecordPath) : undefined))
    : undefined
  const ghosttyDeliveredBuild = ghosttyParserDeliveredActive
    ? (options.ghosttyDeliveredBuild ?? resolveEnvGhosttyDeliveredBuild(options.subject?.version))
    : undefined
  if (xtermTraceCapture && ownsTerminal) {
    // Control-only xterm --enable-trace run (#34529 Pieces 54 & 63): send OSC 2 (known), OSC 7999 (made-up with text),
    // bare OSC 7999, bare known OSC 4, and OSC 555 with made-up text with both ST and BEL endings before row commands
    // so Trace-parent.out records every control and its CPR position answer in the same trace.
    for (const payload of XTERM_TRACE_CONTROL_PAYLOADS) {
      for (const suffix of ["\x1b\\", "\x07"] as const) {
        await withTTYOperation(
          () => queryWithSentinelOutcome(`\x1b]${payload}${suffix}\x1b[6n`, /\x1b\[\d+;\d+R/, 2000),
          out,
          verify,
        )
      }
    }
  }
  for (const probe of selected) {
    // 34753: a closed client stops the batch here, before another row touches the terminal. The
    // AbortError travels to collectProbeRun's cancelled path, which records the draft loudly.
    options.signal?.throwIfAborted()
    stopOnLostKey()
    // #44175 12, cto's condition 2 (@cto 1c73b610, review @dev/25): this row's own wheel-downs that went out with no
    // answer. A row that ends Yes or No after one of them has no answer of its own to report — nothing shows the
    // page was read after the press that brought the view back — so the finalizer below turns that grade into "No
    // result yet" with this count in its reason.
    let wheelDownUnansweredHere = 0
    let stopReason = sizeLeftBehind ?? wheelDownStall
    if (
      !stopReason &&
      cursorKeys &&
      probe.id !== "scrollback.accumulate" &&
      viewportRouteApplies(HOSTED_PAGE_ROUTES.cursor, probe.id)
    ) {
      const control = batch.results.find((row) => row.featureId === "scrollback.accumulate")
      const witnessed = batch.assertions.some(
        (assertion) =>
          assertion.featureId === "scrollback.accumulate" &&
          assertion.kind === "positive" &&
          assertion.assertionType === "screenshot" &&
          assertion.observed.includes(JSON.stringify(HOSTED_PAGE_ROUTES.cursor)),
      )
      if (control?.status !== "supported" || !witnessed) {
        stopReason = `Cursor Page Up did not prove a scroll and return first. ${control?.reason ?? "No accumulation control was run."}`
      }
    }
    if (stopReason) {
      const pending = batch.results.find((result) => result.featureId === probe.id)
      if (!pending) throw new Error(`Native size stop ${probe.id} is outside initialized catalogue`)
      // It never ran, so it's open: the reader refuses a failure without an attempt, and the whole run with it (#44173).
      const attempt = { scope: "none" as const }
      pending.status = "probe-todo"
      pending.attempt = attempt
      pending.reason = stopReason
      pending.rawReplyRef = probe.id
      pending.tests = [{ id: "geometry", status: "probe-todo", attempt, reason: stopReason, rawReplyRef: probe.id }]
      batch.rawReplies[probe.id] = JSON.stringify({ writes: [], queries: [], events: [] })
      options.onCheckpoint?.(batch)
      continue
    }
    const queries: TTYQueryTrace[] = []
    const events: TTYTraceEvent[] = []
    const clipboardEvents: ClipboardTraceEvent[] = []
    const titleReads: Array<{ title: string } | { error: string }> = []
    const captures: Array<{ frame: ObservationFrame; trace: Record<string, unknown> }> = []
    const diagnosticFrames: DiagnosticObservationFrame[] = []
    let captureAttempted = false
    // 34606: an owned App reader may write only through its private writer (WezTerm OSC 7), leaving no write
    // event; its reading is still this row's recorded evidence, so the assertion must cite the row's trace.
    let appSemanticRead = false
    const disposableRefusal = !authorizedToWrite
      ? "neither a verified owned terminal nor a verified disposable-ownership receipt was presented"
      : !disposable && !processOwnerBasis
        ? "no verified disposable-ownership receipt was presented"
        : !disposable && processOwnerBasis && !basisScopeAdmits(processOwnerBasis.scope, probe.id)
          ? basisScopeRefusal(processOwnerBasis.scope, probe.id)
          : undefined
    const needsOwnership = probe.termWrites !== "query" || probe.termNeedsDisposable === true
    const refusedBecause = !needsOwnership
      ? undefined
      : probe.termNeedsDisposable === true
        ? disposableRefusal
        : !authorizedToWrite
          ? "neither a verified owned terminal nor a verified disposable-ownership receipt was presented"
          : undefined
    if (refusedBecause) {
      batch.rawReplies[probe.id] = JSON.stringify({ writes: [], queries, events })
      const pending = batch.results.find((result) => result.featureId === probe.id)
      if (!pending) throw new Error(`Native prerequisite ${probe.id} is outside initialized catalogue`)
      pending.reason = `Required grant missing: ${refusedBecause}`
      pending.rawReplyRef = probe.id
      pending.tests = [
        {
          id: "prerequisite",
          status: "probe-todo",
          attempt: { scope: "none" },
          reason: pending.reason,
          rawReplyRef: probe.id,
        },
      ]
      options.onCheckpoint?.(batch)
      continue
    }
    let geometryStartedAt: string | undefined
    let preGeometry: GeometryMeasurement | undefined
    let geometryCheck: (typeof geometryChecks)[number] | undefined
    // A rows-only conflict is admitted past the pre-check only so the one complete-raster calibration can
    // test the owned candidate (condition 2). Until that same run installs its proof, no row that reads the
    // grid may execute - a query row grades from the same conflicting grid a capture row would paint
    // (@cto 34672 rows-only finding; cursor.position-report never calls capture).
    let rowsOnlyConflict = false
    const colourQueryPictureProbe =
      !probe.termNeedsGeometry &&
      COLOUR_QUERY_PICTURE_PROBES.has(probe.id) &&
      ownsTerminal &&
      options.capture !== undefined &&
      options.captureKind !== "text-cells" &&
      disposableRefusal === undefined
    const isAnswerOnlyColourProbe = ANSWER_ONLY_COLOUR_GEOMETRY_PROBES.has(probe.id) || colourQueryPictureProbe
    let answerOnlyWidthDriftDiagnostic: string | undefined
    let widthChangeRecord:
      | {
          atStart: { rows: number; cols: number }
          beforeRow: { rows: number; cols: number }
          afterRow?: { rows: number; cols: number }
          decidedByAnswersOnly: boolean
        }
      | undefined
    if (probe.termNeedsGeometry || colourQueryPictureProbe) {
      geometryCheck = { featureId: probe.id }
      geometryChecks.push(geometryCheck)
      const grant = ownsTerminal ? options.ownedTerminal?.geometryAtGrant : undefined
      if (grant?.status === "measured") {
        geometryStartedAt = new Date().toISOString()
        preGeometry = await readGeometry()
        geometryCheck.pre = preGeometry
      }
      const corroboration = options.geometryCorroboration
      const widthDriftFromStart =
        ownsTerminal &&
        grant?.status === "measured" &&
        preGeometry?.status === "measured" &&
        corroboration?.status === "agree" &&
        (corroboration.rows !== preGeometry.rows || corroboration.cols !== preGeometry.cols)
      const diagnostic = !ownsTerminal
        ? "No verified owned terminal for geometry read"
        : grant?.status !== "measured"
          ? `Grant geometry unavailable: ${grant?.status === "unavailable" ? grant.diagnostic : "no owned measurement"}`
          : preGeometry?.status !== "measured"
            ? `Pre-callback geometry unavailable: ${preGeometry?.status === "unavailable" ? preGeometry.diagnostic : "no measurement"}`
            : // 34672 (@cto warp-geometry-ruling-1252 condition 1): a rows-only conflict stops blocking a row
              // here only while the preconditions that make it testable still hold - the same columns and the
              // same owned grid the grant measured. It never authorizes the row by itself: `rowsOnlyConflict`
              // makes the row wait for this run's complete-raster proof below (condition 3).
              corroboration?.status === "conflict-rows-only"
              ? corroboration.cols !== preGeometry.cols ||
                preGeometry.rows !== grant.rows ||
                preGeometry.cols !== grant.cols
                ? `CSI 18t geometry ${corroboration.rows}x${corroboration.cols} conflicts with stty ${preGeometry.rows}x${preGeometry.cols}, and the owned grid moved from the grant ${grant.rows}x${grant.cols}, so no candidate grid may be tested`
                : undefined
              : corroboration?.status === "conflict"
                ? `CSI 18t geometry ${corroboration.rows}x${corroboration.cols} conflicts with stty ${preGeometry.rows}x${preGeometry.cols}`
                : widthDriftFromStart
                  ? `Pre-callback stty geometry ${preGeometry.rows}x${preGeometry.cols} differs from CSI 18t ${corroboration.rows}x${corroboration.cols}`
                  : undefined
      if (diagnostic === undefined && corroboration?.status === "conflict-rows-only") rowsOnlyConflict = true
      if (
        diagnostic &&
        isAnswerOnlyColourProbe &&
        widthDriftFromStart &&
        corroboration?.status === "agree" &&
        preGeometry?.status === "measured"
      ) {
        // #34529 Piece 23: admit these eight colour probes when only the grid size changed after
        // startup, recording both widths and withholding pixel capture so a fallback to pictures
        // still refuses identically to today.
        answerOnlyWidthDriftDiagnostic = diagnostic
        widthChangeRecord = {
          atStart: { rows: corroboration.rows, cols: corroboration.cols },
          beforeRow: { rows: preGeometry.rows, cols: preGeometry.cols },
          decidedByAnswersOnly: true,
        }
        geometryCheck.widthChange = widthChangeRecord
      } else if (diagnostic && colourQueryPictureProbe) {
        // Query-first colour rows never refuse a run on unavailable geometry; withhold capture and grade by reply.
        answerOnlyWidthDriftDiagnostic = diagnostic
      } else if (diagnostic) {
        geometryCheck.diagnostic = diagnostic

        batch.rawReplies[probe.id] = JSON.stringify({ writes: [], queries, events })
        const pending = batch.results.find((result) => result.featureId === probe.id)
        if (!pending) throw new Error(`Native geometry ${probe.id} is outside initialized catalogue`)
        const attempt = geometryStartedAt
          ? { scope: "probe" as const, startedAt: geometryStartedAt }
          : { scope: "none" as const }
        pending.status = geometryStartedAt ? "probe-invalid" : "probe-todo"
        pending.attempt = attempt
        pending.reason = diagnostic
        pending.rawReplyRef = probe.id
        // 34675 (@cto go-r2-1341): this gate's refusing arm is a harness reading that did not finish; the
        // row keeps its real reason, attempt and raw reference, and a passage above never reaches here.
        pending.harnessOutcome = "geometry-refused"
        pending.tests = [{ id: "geometry", status: pending.status, attempt, reason: diagnostic, rawReplyRef: probe.id }]
        options.onCheckpoint?.(batch)
        continue
      }
    }
    const rowCaptureGeometryRefusal = captureGeometryRefusal ?? answerOnlyWidthDriftDiagnostic
    let geometryRefusedOnFallback = false
    let rowSentRis = false
    // The refusal paths below retain "this row sent no bytes" as a fact, so they read a counter the row's
    // own source feeds rather than asserting an empty list (@dev/11 peer on 34677).
    const rowWrites: string[] = []
    // One link grid per read burst, dropped on every write so a stale link cannot answer for a new screen.
    let linkGrid: (string | null)[][] | undefined
    const probeSource = createTermProbeSource({
      onWrite(text) {
        linkGrid = undefined
        rowWrites.push(text)
        rowSentRis ||= text.includes("\x1bc")
        options.onWrite?.(text)
      },
      probe:
        colourQueryPictureProbe && !answerOnlyWidthDriftDiagnostic && preGeometry?.status === "measured"
          ? { ...probe, termNeedsGeometry: true }
          : probe,
      geometry: preGeometry?.status === "measured" ? preGeometry : undefined,
      utf8Decoding: readUtf8Decoding,
      captureGeometryRefusal: rowCaptureGeometryRefusal,
      ...(options.readWindowsLocale !== undefined && { readWindowsLocale: options.readWindowsLocale }),
      ...(options.subject?.kind === "term" && {
        backendName: options.subject.id,
        backendVersion: options.subject.version,
      }),
    })
    if (disposableRefusal === undefined) {
      probeSource.disposableTerminal = true
    }
    if (ownsTerminal) {
      // The verified owner knows which rows its reader observes. Other rows retain their original term
      // callbacks, including wrappers whose unavailable reading does not fall back.
      const semanticFeatures = options.ownedTerminal?.appSemanticStateFeatures
      const readAppSemanticState = options.ownedTerminal?.readAppSemanticState
      if (readAppSemanticState && (semanticFeatures === undefined || semanticFeatures.has(probe.id))) {
        probeSource.readAppSemanticState = (featureId, write) => {
          appSemanticRead = true
          return readAppSemanticState(
            featureId,
            write,
            (captured) => recordReaderCapture(featureId, captured),
            probeSource,
          )
        }
      }
      const parserTrace = options.readParserTrace
      if (parserTrace) {
        // Like an app's own state, the trace decides a row that itself wrote nothing, so the result names its reply.
        probeSource.readParserTrace = (commands) => {
          appSemanticRead = true
          return parserTrace(commands)
        }
      }
      if (probe.id === "extensions.kitty-graphics.animation") {
        const recordPath =
          options.outerKittyAnimationControlRecordPath?.trim() ||
          process.env.TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RECORD?.trim() ||
          process.env.TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN?.trim()
        const candidate =
          options.outerKittyAnimationControl ??
          (recordPath ? readOuterKittyAnimationControlRecord(recordPath) : undefined)
        if (options.subject?.kind === "mux") {
          const currentOuterVersion = options.outerVersion ?? process.env.TERMINFO_TARGET_VERSION
          if (
            candidate &&
            options.subject.outerTerminal &&
            candidate.terminalId === options.subject.outerTerminal &&
            currentOuterVersion &&
            candidate.version === currentOuterVersion
          ) {
            probeSource.outerKittyAnimationControl = candidate
          }
        } else if (options.subject?.kind === "term" && options.subject.id !== "kitty") {
          // #34529 Piece 65 Commit 2: direct non-Kitty apps (such as cmux) may use a verified stored
          // direct Kitty control run proving the same animation bytes play in Kitty. A direct Kitty run
          // never uses a stored Kitty run against itself.
          if (candidate && candidate.terminalId === "kitty" && candidate.controlRunId && candidate.version) {
            probeSource.outerKittyAnimationControl = candidate
          }
        }
      }
      if (
        options.subject?.kind === "mux" &&
        options.subject.id === "herdr" &&
        probe.id === "extensions.osc9-progress"
      ) {
        probeSource.herdrProgressOuterCheck = true
      }
      const readMuxViewportHold = options.ownedTerminal?.readMuxViewportHold
      if (readMuxViewportHold && probe.id === "scrollback.viewport-hold-output") {
        // Capture un-proxied write/queryCursorPosition before withDecidingCalls wraps probeSource so the single
        // readMuxViewportHold() call is the deciding call without recording 90+ inner fixture writes as unconsumed.
        const rawViewportCtx: Pick<TermProbeSource, "rows" | "cols" | "write" | "queryCursorPosition"> = {
          rows: probeSource.rows,
          cols: probeSource.cols,
          write: probeSource.write.bind(probeSource),
          queryCursorPosition: probeSource.queryCursorPosition.bind(probeSource),
        }
        probeSource.readMuxViewportHold = () => {
          appSemanticRead = true
          return readMuxViewportHold(rawViewportCtx)
        }
      }
      const cmuxNotifications = options.readCmuxNotifications
      if (cmuxNotifications && CMUX_NOTIFICATION_PROBES.includes(probe.id)) {
        probeSource.readCmuxNotifications = () => {
          appSemanticRead = true
          return cmuxNotifications()
        }
      }
      if (
        options.macTerminalAppMark &&
        options.subject?.kind === "term" &&
        options.subject.id === "terminal-app" &&
        options.subject.os === "macos" &&
        TERMINAL_APP_PROMPT_MARK_FEATURES.has(probe.id)
      ) {
        probeSource.terminalAppPromptMark = options.macTerminalAppMark
      }
      if (
        options.macOsc9Progress &&
        options.subject?.kind === "term" &&
        MAC_OSC9_PROGRESS_APPS.has(options.subject.id) &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc9-progress"
      ) {
        probeSource.macOsc9Progress = options.macOsc9Progress
      }
      if (
        options.cmuxOsc9Progress &&
        options.subject?.kind === "term" &&
        options.subject.id === "cmux" &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc9-progress"
      ) {
        probeSource.cmuxOsc9Progress = options.cmuxOsc9Progress
      }
      if (
        options.conhostOsc52ReadWindowCheck &&
        options.subject?.kind === "term" &&
        options.subject.id === "conhost" &&
        options.subject.os === "windows" &&
        probe.id === "extensions.osc52-read"
      ) {
        probeSource.conhostOsc52ReadWindowCheck = options.conhostOsc52ReadWindowCheck
      }
      if (options.conhostTaskbarProgress && probe.id === "extensions.osc9-progress") {
        if (options.subject?.kind === "term" && options.subject.id === "conhost" && options.subject.os === "windows")
          probeSource.conhostTaskbarProgress = options.conhostTaskbarProgress
      }
      if (
        options.windowsOsc8Link &&
        options.subject?.kind === "term" &&
        options.subject.os === "windows" &&
        probe.id === "extensions.osc8"
      ) {
        probeSource.windowsOsc8Link = options.windowsOsc8Link
      }
      if (
        options.editorOsc9Notification &&
        options.subject?.kind === "term" &&
        EDITOR_OSC9_NOTIFICATION_APPS.has(options.subject.id) &&
        options.subject.os === "macos" &&
        probe.id === "extensions.notifications"
      ) {
        probeSource.editorOsc9Notification = options.editorOsc9Notification
      }
      if (
        options.macOsc440Audio &&
        options.subject?.kind === "term" &&
        MAC_OSC440_AUDIO_APPS.has(options.subject.id) &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc440-audio"
      ) {
        probeSource.macOsc440Audio = options.macOsc440Audio
      }
      if (
        options.macOsc5522Write &&
        options.subject?.kind === "term" &&
        MAC_OSC5522_WRITE_APPS.has(options.subject.id) &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc5522-clipboard"
      ) {
        probeSource.macOsc5522Write = options.macOsc5522Write
      }
      if (
        options.macOsc22Pointer &&
        options.subject?.kind === "term" &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc22-pointer"
      ) {
        probeSource.macOsc22Pointer = options.macOsc22Pointer
      }
      if (
        options.macOsc555Stream &&
        options.subject?.kind === "term" &&
        options.subject.os === "macos" &&
        probe.id === "extensions.osc555-flash"
      ) {
        const rawDriver = options.macOsc555Stream
        probeSource.macOsc555Stream = {
          ...rawDriver,
          commitFrames: async (committedFrames) => {
            await rawDriver.commitFrames?.(committedFrames)
            captureAttempted = true
            for (const frame of committedFrames) {
              recordCapture(probe.id, captures, {
                frame,
                trace: {
                  adapter: "darwin-scstream",
                  label: frame.label,
                  role: frame.role,
                },
              })
            }
          },
        }
      }
      if (
        options.macSmoothScrollStream &&
        options.subject?.kind === "term" &&
        options.subject.os === "macos" &&
        probe.id === "modes.decsclm"
      ) {
        const rawDriver = options.macSmoothScrollStream
        probeSource.macSmoothScrollStream = {
          ...rawDriver,
          commitFrames: async (committedFrames) => {
            await rawDriver.commitFrames?.(committedFrames)
            captureAttempted = true
            for (const frame of committedFrames) {
              recordCapture(probe.id, captures, {
                frame,
                trace: {
                  adapter: "darwin-scstream",
                  label: frame.label,
                  role: frame.role,
                },
              })
            }
          },
        }
      }
      if (
        options.macSyncOutputStream &&
        options.subject?.kind === "term" &&
        options.subject.os === "macos" &&
        probe.id === "modes.synchronized-output"
      ) {
        const rawDriver = options.macSyncOutputStream
        probeSource.macSyncOutputStream = {
          ...rawDriver,
          commitFrames: async (committedFrames) => {
            await rawDriver.commitFrames?.(committedFrames)
            captureAttempted = true
            for (const frame of committedFrames) {
              recordCapture(probe.id, captures, {
                frame,
                trace: {
                  adapter: "darwin-scstream",
                  label: frame.label,
                  role: frame.role,
                },
              })
            }
          },
        }
      }
      if (
        options.windowsSyncOutputStream &&
        options.subject?.kind === "term" &&
        options.subject.os === "windows" &&
        probe.id === "modes.synchronized-output"
      ) {
        const rawDriver = options.windowsSyncOutputStream
        probeSource.windowsSyncOutputStream = {
          ...rawDriver,
          commitFrames: async (committedFrames) => {
            await rawDriver.commitFrames?.(committedFrames)
            captureAttempted = true
            for (const frame of committedFrames) {
              recordCapture(probe.id, captures, {
                frame,
                trace: {
                  adapter: "win32-printwindow",
                  label: frame.label,
                  role: frame.role,
                },
              })
            }
          },
        }
      }
      const read = options.ownedTerminal?.getScrollback
      if (read) probeSource.getScrollback = () => withTTYOperation(read, out, verify)
      const readLinks = options.ownedTerminal?.readLinks
      if (readLinks) {
        probeSource.getHyperlinkAt = async (row, col) => {
          linkGrid ??= await withTTYOperation(
            async () => {
              const read = await readLinks()
              if (read.status === "refused") throw new Error(read.reason)
              return read.links
            },
            out,
            verify,
          )
          const links = linkGrid[row]
          if (links === undefined || col < 0 || col >= links.length) {
            throw new Error(
              `link read: cell ${String(row)},${String(col)} is outside the ${String(linkGrid.length)}-row grid`,
            )
          }
          return links[col] ?? null
        }
      }
      const reset = options.ownedTerminal?.resetScrollback
      if (reset) probeSource.resetScrollback = () => withTTYOperation(reset, out, verify)
      // The missing history read has to reach the rows through THIS handoff, not only through the OwnedTerminal
      // record: the rows say what this run could not reach instead of quietly using the screenshot path (8c084f05, A0).
      const probeTodoReason = options.ownedTerminal?.scrollbackProbeTodo
      if (probeTodoReason) probeSource.scrollbackProbeTodo = probeTodoReason
    }
    if (ownsTerminal && (options.subject?.kind === "term" || options.subject?.kind === "mux")) {
      // 32569: a mux child reads the same marker path; the reading names the mux, since a present value there may
      // come from the outer terminal (@cto third-table ruling 2026-11-06).
      const read = options.ownedTerminal?.readTermFeatures
      const mux = options.ownedTerminal?.muxAttachmentProof?.mux
      probeSource.readTermFeatures =
        read && mux
          ? async () => {
              const reading = await read()
              if (reading.status !== "measured") return reading
              // #32569 / #30932: inside a mux, a present TERM_FEATURES value may belong to the outer terminal and
              // must not enter the call log or batch; presence + mux suffice for the probe decision.
              return reading.present ? { ...reading, value: "", mux } : { ...reading, mux }
            }
          : read
      // #38699: the OSC7577_TOKEN reading comes from the same child read and names the mux the same way.
      const token = options.ownedTerminal?.readProgramResumeToken
      probeSource.readProgramResumeToken =
        token && mux
          ? async () => {
              const reading = await token()
              return reading.status === "measured" ? { ...reading, mux } : reading
            }
          : token
    }
    const subjectMux =
      probeContextMux(options.ownedTerminal?.muxAttachmentProof?.mux) ??
      (options.subject?.kind === "mux" && (options.subject.id === "tmux" || options.subject.id === "screen")
        ? options.subject.id
        : undefined)
    if (subjectMux) probeSource.mux = subjectMux
    // #44175 row 3: herdr and Zellij have no test paths of their own, but a question they hand on is still answered
    // by the terminal around them, so every multiplexer run says that it is one.
    if (options.ownedTerminal?.muxAttachmentProof !== undefined || options.subject?.kind === "mux") {
      probeSource.insideMultiplexer = true
    }
    // #44175 B6: the tmux pane's own stored OSC 9;4 progress, read through the mux this run verified. Only a
    // multiplexer subject installs it; an app that happens to run inside tmux keeps its own app row.
    const readMuxProgress = ownsTerminal ? options.ownedTerminal?.readMuxProgress : undefined
    if (readMuxProgress && options.subject?.kind === "mux" && subjectMux === "tmux") {
      probeSource.readMuxProgress = () => withTTYOperation(readMuxProgress, out, verify)
    }
    const readMuxClient = ownsTerminal ? options.ownedTerminal?.readMuxClient : undefined
    if (readMuxClient && options.subject?.kind === "mux" && subjectMux === "tmux") {
      probeSource.readMuxClient = () => withTTYOperation(readMuxClient, out, verify)
    }
    // #44175 row 5: the size the system gives this terminal, for a row that compares a reply with it
    // (device.xtwinops-18). An owned terminal reads its verified output device; any other run reads the size of
    // its own output stream. Neither writes to the terminal, so the asking row stays ask-only.
    probeSource.readSystemSize = async () => {
      if (ownsTerminal) {
        const read = await readGeometry()
        return read.status === "measured" ? { rows: read.rows, cols: read.cols } : undefined
      }
      const { rows, columns } = out
      return out.isTTY && Number.isSafeInteger(rows) && Number.isSafeInteger(columns) && rows > 0 && columns > 0
        ? { rows, cols: columns }
        : undefined
    }
    const readTitle = ownsTerminal ? options.ownedTerminal?.readTitle : undefined
    if (readTitle) {
      probeSource.titleRereads = options.ownedTerminal?.titleRereads
      // #33375: the reader installs wherever the owned run has one, for every probe that reads a title. No
      // subject name chooses whether the OSC 7 arm gets this surface; its own OSC 2 controls qualify the reading.
      probeSource.readTitle = async () => {
        try {
          const title = await withTTYOperation(readTitle, out, verify)
          titleReads.push({ title })
          return title
        } catch (error) {
          titleReads.push({ error: error instanceof Error ? error.message : String(error) })
          throw error
        }
      }
      if (options.subject?.os === "windows") probeSource.oneWindowTitle = ONE_WINDOW_TITLE
      if (probe.id === "extensions.osc7-cwd" && titleAbsenceDecides(options.subject)) {
        probeSource.readTitleAbsenceDecides = true
      }
    }
    if (captureGeometry) probeSource.captureGeometry = captureGeometry
    if (probe.id === "text.wide.emoji-flags" && process.env.TERMINFO_EMOJI_FONT) {
      try {
        const parsed = JSON.parse(process.env.TERMINFO_EMOJI_FONT) as Record<string, unknown>
        if (typeof parsed.family === "string" && typeof parsed.version === "string") {
          probeSource.emojiFont = {
            family: parsed.family,
            version: parsed.version,
            ...(typeof parsed.path === "string" ? { path: parsed.path } : {}),
            ...(typeof parsed.sha256 === "string" ? { sha256: parsed.sha256 } : {}),
          }
        }
      } catch {
        // Malformed env is ignored rather than fabricating a font receipt.
      }
    }
    if (probe.id === "extensions.font-ligatures" && ownsTerminal && options.qualifiedLigatureFont) {
      Object.assign(probeSource, { qualifiedLigatureFont: options.qualifiedLigatureFont })
    }
    const ligatureVerifier = options.darwinLigatureFont ?? options.windowsLigatureFont ?? options.linuxLigatureFont
    if (probe.id === "extensions.font-ligatures" && ownsTerminal && ligatureVerifier) {
      const proofKey = options.windowsLigatureFont
        ? "collector.windowsFontProof"
        : options.linuxLigatureFont
          ? "collector.linuxFontProof"
          : "collector.darwinFontProof"
      probeSource.configuredLigatureFont = ligatureVerifier.family
      probeSource.verifyLigatureFont = async (args) => {
        const res = await ligatureVerifier.verify(args)
        batch.rawReplies[proofKey] = JSON.stringify(res.proof)
        return res
      }
    }
    if (
      probe.id === "modes.synchronized-output" &&
      ownsTerminal &&
      (syncOutputRenderedSubject(options.subject) ||
        (options.subject?.kind === "term" && options.capture && options.captureKind !== "text-cells"))
    ) {
      probeSource.syncOutputRenderedHold = true
    }
    // 33204: the held-window arm's bar, from the run subject's audited-build data. Data, not a branch: an
    // unaudited build declares nothing and keeps the reply criterion's open reason.
    if (probe.id === "modes.synchronized-output" && ownsTerminal) {
      const declaredFlushMs = declaredAlacrittySyncOutputFlushMs(options.subject)
      if (declaredFlushMs !== undefined) probeSource.syncOutputFlushMs = declaredFlushMs
    }
    if (ownsTerminal && promptMarkBoundaryRendering(options.subject) && !options.appDeclarations?.[probe.id]) {
      probeSource.promptMarkBoundaryRendering = true
    }
    const isDirectLinuxApp =
      options.subject?.kind === "term" &&
      options.subject.os === "linux" &&
      disposable?.declaredTarget?.kind === "app" &&
      disposable.declaredTarget.id === options.subject.id &&
      disposable.declaredTarget.os === "linux" &&
      !clipboard?.muxAttachmentProof
    const directLinuxPasteRoute = isDirectLinuxApp ? LINUX_PASTE_ROUTES[options.subject?.id ?? ""] : undefined
    const isVerifiedLinuxMux =
      options.subject?.kind === "mux" &&
      ["tmux", "screen", "zellij", "herdr"].includes(options.subject.id) &&
      options.subject.os === "linux" &&
      disposable?.declaredTarget?.kind === "mux" &&
      disposable.declaredTarget.id === options.subject.id &&
      disposable.declaredTarget.os === "linux" &&
      clipboard?.muxAttachmentProof?.platform === "linux" &&
      clipboard.muxAttachmentProof.mux === options.subject.id
    // #31741: this gate admitted nothing on a Mac for two independent reasons. Production spells the OS
    // `macos` (detect.ts detectOS over process.platform), and a github-hosted-runner receipt is the one
    // kind a hosted Mac run can carry while carrying no declaredTarget by design (disposable-receipt.ts) —
    // so `os === "darwin"` and the target clause were both unreachable. @cto a6f2b5fd chose the binding
    // proof over a receipt-format change: the adapter that owns this run's pasteboard is built from the
    // receipt's launched executable and now carries that app's id, so the gate matches the FIELD and a
    // pasteboard built for app A cannot admit a run of app B.
    const directPasteboard =
      options.subject?.kind === "term" &&
      ((clipboard?.pasteboard === "darwin" && options.subject.os === "macos") ||
        (clipboard?.pasteboard === "windows" &&
          options.subject.os === "windows" &&
          options.subject.id === "conhost")) &&
      clipboard.pasteboardApp === options.subject.id &&
      !clipboard.muxAttachmentProof &&
      !options.ownedTerminal?.muxAttachmentProof
    const paste = PASTE_PROBE_IDS.has(probe.id)
    // A paste route only where it is reviewed: the direct App's own, or Kitty's for a mux — and for a mux only when
    // the terminal AROUND it is Kitty, because Kitty's key is what the route presses. From the launcher's row 20 the
    // outer may also be WezTerm or xterm, where that key is not bound; #44175 11 keeps those runs "not tested"
    // rather than letting a newer invalid attempt withdraw the good Kitty result.
    const muxPasteOutsideKitty =
      isVerifiedLinuxMux && PASTE_PROBE_IDS.has(probe.id) && options.subject?.outerTerminal !== "kitty"
    if (clipboard?.pasteboard && !directPasteboard) {
      probeSource.clipboardFixtureRefusal = clipboardGateRefusal(clipboard, options.subject)
    } else if (directPasteboard && paste && !clipboard.pasteRoute) {
      probeSource.clipboardFixtureRefusal = "This app has no reviewed default paste action"
    } else if (muxPasteOutsideKitty) {
      probeSource.clipboardFixtureRefusal =
        `This ${options.subject?.id ?? "mux"} ran inside a terminal whose paste key this test doesn't know, ` +
        "so pasting wasn't tested"
    } else if (
      clipboard &&
      verify &&
      (clipboard.profile !== "default" ||
        (isDirectLinuxApp && probe.id === "extensions.osc52-write") ||
        // Reading is asked as shipped only where this version's own documentation turns it off (xterm 414, Alacritty
        // 0.17.0: CLIPBOARD_READ_DEFAULTS), so that silence is the answer. Elsewhere silence could be an unanswered
        // prompt, and the row stays open (#44175, @cto 145a7517). Where the documentation says the app asks first, a
        // run of this row alone puts the question on screen and keeps its picture; beside other rows the open question
        // could cover theirs (#34529).
        (isDirectLinuxApp && probe.id === "extensions.osc52-read" && clipboard.readDefault?.posture === "deny") ||
        (isDirectLinuxApp &&
          (probe.id === "extensions.osc52-read" || probe.id === "extensions.osc5522-clipboard") &&
          clipboard.readDefault?.posture === "ask" &&
          selected.length === 1) ||
        (directLinuxPasteRoute && PASTE_PROBE_IDS.has(probe.id)) ||
        (directPasteboard &&
          (paste ||
            probe.id === "extensions.osc52-write" ||
            probe.id === "extensions.osc52-read" ||
            probe.id === "extensions.osc52-clipboard" ||
            (options.macOsc5522Write !== undefined && probe.id === "extensions.osc5522-clipboard"))) ||
        (isVerifiedLinuxMux &&
          (probe.id === "extensions.clipboard-paste" ||
            probe.id === "modes.bracketed-paste" ||
            probe.id === "extensions.osc52-write" ||
            probe.id === "extensions.osc52-read" ||
            probe.id === "extensions.osc52-clipboard" ||
            (options.subject?.id === "herdr" && probe.id === "extensions.osc9-progress"))))
    ) {
      // #33058: Screen answers no 2004 mode report, so bracketed paste is decided by the same disposable
      // paste read as clipboard-paste (@cto d0e1a960).
      // Terminal.app and Warp answer none either (#34529). Only a rented Mac's adapter carries a Mac paste route, so
      // that window is the run's own and ends with the machine.
      const allowDisposablePasteSetup =
        paste &&
        ((isVerifiedLinuxMux && (options.subject?.id === "screen" || options.subject?.id === "zellij")) ||
          (directPasteboard && clipboard.pasteboard === "darwin" && clipboard.pasteRoute !== undefined))
      const keyRoute =
        !paste || clipboard.pasteboard
          ? undefined
          : isVerifiedLinuxMux
            ? options.subject?.outerTerminal === "kitty"
              ? LINUX_PASTE_ROUTES.kitty
              : undefined
            : LINUX_PASTE_ROUTES[options.subject?.id ?? ""]
      const ownedRoute = paste && directPasteboard ? clipboard.pasteRoute : undefined
      const pasteRoute: PasteRoute | undefined = ownedRoute
        ? { ...ownedRoute, press: () => withTTYOperation(() => ownedRoute.press(), out, verify) }
        : keyRoute && {
            ...keyRoute,
            press: async () => {
              if (!probeSource.input) throw new Error("This paste key has no owned input route")
              await probeSource.input.injectKey(keyRoute.label)
            },
          }
      const missingPrimary = (): Promise<never> =>
        Promise.reject(new Error("Owned PRIMARY selection is absent from this run's clipboard receipt"))
      const transaction: typeof clipboard.withClipboardFixture =
        pasteRoute?.selection === "primary"
          ? (clipboard.withPrimaryFixture ?? missingPrimary)
          : clipboard.withClipboardFixture
      probeSource.withClipboardFixture = (work) =>
        transaction(
          (fixture) =>
            work({
              ...fixture,
              ...(allowDisposablePasteSetup && { disposableSession: true }),
              ...(pasteRoute && { paste: pasteRoute }),
            }),
          (event) => clipboardEvents.push(event),
          verify,
        )
    } else if (clipboard && verify) {
      // #31741: the run HAS a pasteboard, so the row must not be told it has no fixture — that reason
      // named a thing the same artifact records as present. Say what the gate actually found instead.
      probeSource.clipboardFixtureRefusal = clipboardGateRefusal(clipboard, options.subject)
    }
    if (options.subject?.os === "windows") {
      probeSource.inputMechanism = "SendInput"
      probeSource.installedFont = async (family) => {
        const reading = readInstalledFont(family)
        batch.rawReplies["collector.installedFont"] = JSON.stringify({ family, ...reading })
        return reading.installed
      }
    }
    if (options.subject?.os === "macos") probeSource.inputMechanism = "CGEvent"
    if (options.subject?.os === "linux") probeSource.inputMechanism = "XTEST"
    if (options.input) {
      const input = options.input
      const injectMove = input.injectMove?.bind(input)
      const injectDrag = input.injectDrag?.bind(input)
      const focusRoundTrip = input.focusRoundTrip?.bind(input)
      const resizeWindow = input.resizeWindow?.bind(input)
      const keepsForItself = input.keepsForItself?.bind(input)
      const toggleSideBar = input.toggleSideBar?.bind(input)
      // #44175 A (@cto de6e7fa1): a key or click goes through the window system and can overtake what the test wrote
      // just before it. The terminal answers a position question only after it has read everything written before
      // it, so nothing is pressed until that answer is in; with no answer the row has no result. The question goes
      // out before a press-and-read is armed, or before a press that no read waits for. It never goes out while a
      // read is open, where its answer would land in what the test reads.
      let openReads = 0
      let pressedInRead: string[] = []
      const terminalHasRead = async () => {
        if (openReads !== 0) return
        if ((await queryCursorPosition()) === null) throw new Error(POSITION_UNANSWERED)
        unansweredWheelDownPresses = 0
      }
      const press = async (act: () => Promise<void>, key = "") => {
        stopOnLostKey()
        await terminalHasRead()
        await withTTYOperation(act, out, verify)
        pressedInRead.push(key)
      }
      // #44175 12 (@cpo/term, @cto 1c73b610): a wheel-down only brings a scrolled-back view back. Zellij 0.46.1
      // holds a pane's output while the view is scrolled back, so it never answers the position question and the
      // view would stay stuck for the rest of the run — the press is the only way out of that state. So this one
      // press still sends the question first, and presses when no answer comes; every other key and click keeps the
      // rule above. An unanswered press is named in this run's log rather than counted as an answered one.
      const pressWheelDown = async (act: () => Promise<void>) => {
        stopOnLostKey()
        pressedInRead.push("")
        if (openReads === 0) {
          if ((await queryCursorPosition()) === null) {
            unansweredWheelDownPresses += 1
            wheelDownUnansweredHere += 1
            // The log this run owns, never `out`: `out` is the stream every test byte goes to (tty.ts lease.out), so
            // a line written there lands on the page we then photograph. And never stderr on a recorded run either:
            // inside a multiplexer the pane shows stderr as well, so the line would land in that same picture
            // (@cpo/term, Zellij 0.46.1 in Kitty). A caller that gives this run no log of its own still gets the line
            // on stderr, so nothing is lost silently, and the press and its count also reach the row reason below.
            const pressLine =
              `#44175 12: ${probe.id} presses wheel-down without an answer to the position question; ` +
              `a scrolled-back view is brought back without proof the terminal read what came before it ` +
              `(unanswered press ${unansweredWheelDownPresses} of 5, after which the run stops)\n`
            if (options.runMessage === undefined) process.stderr.write(pressLine)
            else options.runMessage(pressLine)
            if (unansweredWheelDownPresses >= 5) {
              wheelDownStall =
                `The pane answered nothing to five wheel-down presses that bring a scrolled-back view back, ` +
                `so the run stopped here instead of reading a page that is not returning (${probe.id})`
            }
          } else {
            unansweredWheelDownPresses = 0
          }
        }
        await withTTYOperation(act, out, verify)
      }
      const inputRead = async <T>(presses: boolean, read: () => Promise<T>): Promise<T> => {
        if (presses) await terminalHasRead()
        openReads += 1
        pressedInRead = []
        try {
          return await read()
        } finally {
          openReads -= 1
        }
      }
      const { readInput, readInjected } = probeSource
      if (readInput && readInjected) {
        // An "a" that arrives in another form, or after a focus report, did arrive: only silence means it was lost.
        const readPressed: typeof readInjected = async (pattern, timeoutMs, inject) => {
          const outcome = await inputRead(true, () => readInjected(pattern, timeoutMs, inject))
          if (pressedInRead.join() === "a" && outcome.raw === "") {
            keyLost = `The run ended here: a plain "a" pressed in ${probe.id} never came back, so it went somewhere else`
          }
          return outcome
        }
        probeSource.readInjected = readPressed
        probeSource.readInput = async (pattern, timeoutMs = 1000, inject) =>
          inject
            ? (await readPressed(pattern, timeoutMs, inject)).match
            : inputRead(false, () => readInput(pattern, timeoutMs))
      }
      probeSource.input = {
        injectKey: (keys) => press(() => input.injectKey(keys), keys),
        ...(keepsForItself && { keepsForItself }),
        injectClick: (button, position) =>
          button === 5
            ? pressWheelDown(() => input.injectClick(button, position))
            : press(() => input.injectClick(button, position)),
        ...(injectMove && { injectMove: (x: number, y: number) => press(() => injectMove(x, y)) }),
        ...(injectDrag && { injectDrag: (button: 1) => press(() => injectDrag(button)) }),
        ...(focusRoundTrip && {
          focusRoundTrip: (work?: (readFocus: () => Promise<string>) => Promise<void>) =>
            withTTYOperation(() => focusRoundTrip(work), out, verify),
        }),
        ...(resizeWindow && {
          resizeWindow: (width: number, height: number) =>
            withTTYOperation(() => resizeWindow(width, height, probe.id), out, verify),
        }),
        ...(toggleSideBar && { toggleSideBar: () => press(toggleSideBar) }),
      }
    }
    if (
      options.viewportScroll &&
      viewportRouteApplies(options.ownedTerminal?.viewportKeys?.route ?? options.viewportScroll.route, probe.id)
    ) {
      // 34313: the owner's viewport route reaches the four history rows through THIS handoff, each press under
      // the same TTY lease as every input action. The route presses with the owner's own fixture when it has one;
      // since #30723 rev 2 a hosted keys-only install also sets the public input fixture (Alacritty's route has none).
      const viewport = options.viewportScroll
      const returnToBottom = viewport.returnToBottom?.bind(viewport)
      // adoptHold writes nothing and only marks the route's own state, so it takes no TTY lease (34680).
      const adoptHold = viewport.adoptHold?.bind(viewport)
      const clearHistory = viewport.clearHistory?.bind(viewport)
      probeSource.viewportScroll = {
        route: viewport.route,
        press: (step) => withTTYOperation(() => viewport.press(step), out, verify),
        ...(returnToBottom && { returnToBottom: () => withTTYOperation(returnToBottom, out, verify) }),
        ...(adoptHold && { adoptHold }),
        ...(clearHistory && { clearHistory: () => withTTYOperation(clearHistory, out, verify) }),
      }
    }
    // The launcher names this file only in a container whose own portal reads it (scripts/linux-container-run.sh).
    const colorSchemeFile = process.env.TERMINFO_COLOR_SCHEME_FILE
    // A multiplexer hears of the switch from the Kitty around it, which follows the desktop by its theme files.
    const schemeReachesMux = isVerifiedLinuxMux && options.subject?.outerTerminal === "kitty"
    if (
      colorSchemeFile &&
      verify &&
      (isDirectLinuxApp || schemeReachesMux) &&
      probe.id === "modes.color-scheme-reporting"
    ) {
      const outerSetting = process.env.TERMINFO_OUTER_COLOR_SCHEME_SETTING
      if (schemeReachesMux && outerSetting) probeSource.outerColorSchemeSetting = outerSetting
      probeSource.switchColorScheme = async (scheme) => {
        await verify()
        // Replaced whole, so the portal never reads half a file.
        writeFileSync(`${colorSchemeFile}.next`, `[org/gnome/desktop/interface]\ncolor-scheme='prefer-${scheme}'\n`)
        renameSync(`${colorSchemeFile}.next`, colorSchemeFile)
      }
    }
    const darwinColorScheme =
      options.darwinColorScheme &&
      ownsTerminal &&
      Boolean(disposable) &&
      !isVerifiedLinuxMux &&
      options.subject?.kind === "term" &&
      options.subject.os === "macos" &&
      probe.id === "modes.color-scheme-reporting"
        ? options.darwinColorScheme
        : undefined
    let initialDarwinColorScheme: "light" | "dark" | undefined
    let darwinColorSchemeSwitched = false
    let firstDarwinSwitchError: unknown
    if (darwinColorScheme) {
      probeSource.switchColorScheme = async (scheme) => {
        await verify?.()
        try {
          await darwinColorScheme.switchTo(scheme)
          darwinColorSchemeSwitched = true
        } catch (error) {
          if (!darwinColorSchemeSwitched) firstDarwinSwitchError = error
          throw error
        }
      }
      probeSource.switchColorSchemeAlways = true
    }
    const notificationReceiptPath = process.env.TERMINFO_NOTIFICATION_FIXTURE_RECEIPT
    if (
      notificationReceiptPath &&
      verify &&
      (isDirectLinuxApp || isVerifiedLinuxMux) &&
      (probe.id === "extensions.notifications" ||
        probe.id === "extensions.osc777-notify" ||
        probe.id === "extensions.osc99-kitty-notify")
    ) {
      probeSource.withNotificationObserver = async (work) => {
        await verify()
        const address = process.env.DBUS_SESSION_BUS_ADDRESS
        if (!address) throw new Error("Owned notification recorder declared without DBUS_SESSION_BUS_ADDRESS")
        const observer = await createNotificationObserver({ receiptPath: notificationReceiptPath, address })
        // The terminal's own bus and a control sent from its own environment (#33333): without both, silence
        // is unreadable, and a row may not claim the terminal does not notify.
        const terminalEnvironment = options.ownedTerminal?.readNotificationEnvironment?.()
        const measured =
          terminalEnvironment?.status === "measured" && terminalEnvironment.bus !== undefined
            ? terminalEnvironment
            : undefined
        const terminalBus = measured?.bus ?? {
          state: "unknown" as const,
          reason:
            terminalEnvironment?.reason ??
            "The terminal process environment was not independently read: this run has no owned reader for it",
        }
        // Default configuration, stated only from what this run controls: its own launch line, and tmux's
        // live allow-passthrough (#33333 condition 4). A user's dotfiles are never read, so never claimed.
        const allowPassthrough =
          options.subject?.kind === "mux" && options.subject.id === "tmux" && clipboard?.readAllowPassthrough
            ? await clipboard.readAllowPassthrough()
            : undefined
        const notificationDefaults = qualifyNotificationDefaults({
          ...(clipboard?.config ? { launchLine: clipboard.config } : {}),
          ...(allowPassthrough === undefined ? {} : { passthrough: allowPassthrough }),
        })
        // A mux may carry a negative only when the terminal that hosted this very run measured the same row as
        // supported (#33333 condition 3); the record is this run's own outer-terminal record.
        const outerReading =
          options.subject?.kind === "mux"
            ? qualifyOuterTerminalRecord({ record: options.colourControl?.outer, probeId: probe.id })
            : undefined
        // The control goes to the bus named in the TERMINAL's own environment, in memory, not to the
        // collector's: an explicit address overrides the environment's, so using ours would prove only that
        // the recorder's bus accepts us (peer review, @dev/8 14:30Z).
        const environment = measured?.environment
        const terminalAddress = environment?.DBUS_SESSION_BUS_ADDRESS
        const sendControl = async () => {
          if (!environment || !terminalAddress) return { refusal: terminalBus.reason }
          try {
            return await sendTerminalSideControl({
              address: terminalAddress,
              recordPath: observer.receipt.recordPath,
              environment,
              deadlineMs: 1000,
            })
          } catch (controlError) {
            return { refusal: (controlError as Error).message }
          }
        }
        const opening = await sendControl()
        const result = await work({
          control: observer.control,
          recordPath: observer.receipt.recordPath,
          deadlineMs: 1000,
          terminalBus,
          ...("refusal" in opening
            ? { terminalSideControlRefusal: opening.refusal }
            : { terminalSideControl: opening }),
          closingControl: sendControl,
          ...(outerReading?.record === undefined ? {} : { outerTerminalRecord: outerReading.record }),
          ...(outerReading?.refusal === undefined ? {} : { outerTerminalRecordRefusal: outerReading.refusal }),
          profile: notificationDefaults,
          cursor: () => observer.cursor(),
          readSince: (cursor) => observer.readSince(cursor),
        })
        await verify()
        return result
      }
    }
    // #34940 (@cto 28ff372f): a pixel run that also holds the qualified terminal-owned text adapter reads each
    // text-claimed cell-readback row from text cells. The route is chosen here, once, before the callback, and
    // this attempt's kind feeds eligibility, error attribution and the finalizer below. A failed read on either
    // route stays that route's own result; neither ever falls back to the other. Terminal.app on macOS
    // (@cto 34940-text-claims-40-go) and Windows Terminal (#45872) take it: other apps with a text recipe keep
    // their run-wide route.
    const textRoute =
      options.captureKind !== "text-cells" &&
      options.textCellsCapture !== undefined &&
      options.subject?.kind === "term" &&
      ((options.subject.id === "terminal-app" && options.subject.os === "macos") ||
        (options.subject.id === "windows-terminal" && options.subject.os === "windows")) &&
      probe.textClaim === "characters" &&
      probe.cellReadback === true
    const attemptCaptureKind = textRoute ? "text-cells" : options.captureKind
    const capture = textRoute ? options.textCellsCapture : options.capture
    // A run-level fact, set for every row whether or not this row gets the adapter: a row may state
    // what no capture in this run can see (#33032).
    if (options.captureSettleMs !== undefined) probeSource.captureSettleMs = options.captureSettleMs
    if (options.captureDuringSettle !== undefined) probeSource.captureDuringSettle = options.captureDuringSettle
    // 34675: the run's own capture kind, beside the row's adapter, so a refusal is attributed only on a pixel run.
    probeSource.runCaptureKind = options.captureKind ?? "pixels"
    // A text run hands its adapter to the region readback alone: it is the one consumer whose
    // verdict is about cells. Every other probe reads pixels, so it gets no adapter here and takes
    // its own named no-capture branch — an error row where a named refusal belongs is exactly what
    // the no-capture branches exist to avoid.
    const textCells = attemptCaptureKind === "text-cells"
    const imageSubject = options.subject
    const pointerImageEligible =
      probe.id !== "extensions.osc22-pointer" ||
      (ownsTerminal &&
        imageSubject?.kind === "term" &&
        imageSubject.os === "linux" &&
        // 34932 (@cto 21:33 response to 672197f0): 412, the build every hourly xterm Linux run measures since Nov 13,
        // is admitted as a measurement route beside 411; exact versions only, the callback's same-run controls grade.
        // 414 draws the pointer with the same code (#44173).
        ((imageSubject.id === "xterm" &&
          (imageSubject.version === "411" ||
            XTERM_LINUX_BUILDS.some(({ version }) => version === imageSubject.version))) ||
          // 34932, #38127: exact audited WezTerm Linux builds live in wezterm-linux-reviewed.ts.
          (imageSubject.id === "wezterm" &&
            imageSubject.version !== undefined &&
            WEZTERM_LINUX_POINTER_IMAGE_VERSIONS.has(imageSubject.version)) ||
          (imageSubject.id === "ghostty" && imageSubject.version === "1.4.0") ||
          (imageSubject.id === "alacritty" && imageSubject.version === "0.17.0")))
    let onCaptureAttempted: ((captureKind: "pixels" | "text-cells") => void) | undefined
    const xtermTraceRowCommands =
      xtermTraceCapture || xtermTraceDeliveredActive ? XTERM_TRACE_ROW_COMMANDS[probe.id] : undefined
    const ghosttyParserRowCommands = ghosttyParserDeliveredActive ? GHOSTTY_PARSER_ROW_COMMANDS[probe.id] : undefined
    const parserControlNoCaptureRow = xtermTraceRowCommands !== undefined || ghosttyParserRowCommands !== undefined
    const captureWouldBeEligible =
      !parserControlNoCaptureRow &&
      pointerImageEligible &&
      captureAdapterEligible(probe, attemptCaptureKind, captureGeometryRefusal)
    const captureEligible =
      !parserControlNoCaptureRow &&
      pointerImageEligible &&
      captureAdapterEligible(probe, attemptCaptureKind, rowCaptureGeometryRefusal)
    if (capture && captureEligible) {
      // One served path for both kinds. The caller measurement starts at the served entry, BEFORE
      // withTTYOperation, or the queue and verification interval before the adapter disappears
      // outside every bucket (34261). The first interval is named for the boundaries it actually
      // spans - served entry to adapter callback entry - and is not called transport, nor charged
      // to the queue or to verification. adapterCallbackMs is inclusive: it contains the
      // collector's own acquisition and finish buckets, so the two are never added together.
      const servedCapture = async (request: CaptureRequest) => {
        // Attempted is stamped BEFORE withTTYOperation, where both wrappers of the baseline
        // (041c6879) stamped it. A failed ownership verification is custody-classified and stops the
        // run, so it never grades this row either way; the flag decides the failures that do reach the
        // error path - a queue wait or a refused restore before the adapter - and matching the baseline
        // is owed on its own (34261 post-merge review).
        captureAttempted = true
        onCaptureAttempted?.(textCells ? "text-cells" : "pixels")
        const entryAt = performance.now()
        let adapterEnteredAt: number | undefined
        let adapterReturnedAt: number | undefined
        const result = await withTTYOperation(
          async () => {
            adapterEnteredAt = performance.now()
            const value = await capture({ featureId: probe.id, ...request })
            adapterReturnedAt = performance.now()
            return value
          },
          out,
          verify,
        )
        recordCapture(probe.id, captures, result, request.role)
        // The completion mark is taken AFTER recordCapture, so the frame validation and the
        // capture/reference retention inside it sit in the measured span instead of before it (34261
        // post-merge review). recordCapture retains the adapter's own object, and real adapters return
        // a fresh literal per call, so the caller block is attached to that recorded trace rather than
        // copied; a throw above records no caller block at all, and a value that was not observed stays
        // absent rather than being reported as zero.
        const recordedAt = performance.now()
        if (adapterEnteredAt !== undefined && adapterReturnedAt !== undefined) {
          const totalMs = Math.max(0, Math.round(recordedAt - entryAt))
          result.trace = {
            ...result.trace,
            caller: {
              basis: "caller monotonic clock, milliseconds",
              entryToAdapterCallbackMs: Math.max(0, Math.round(adapterEnteredAt - entryAt)),
              adapterCallbackMs: Math.max(0, Math.round(adapterReturnedAt - adapterEnteredAt)),
              adapterCallbackContains: "acquisition, finish (inclusive, not disjoint)",
              adapterReturnToRecordedMs: Math.max(0, Math.round(recordedAt - adapterReturnedAt)),
              totalMs,
            },
          }
          const captureKind = textCells ? "text-cells" : "pixels"
          servedCaptureMs[captureKind].push(totalMs)
          const prePaint = result.trace.prePaint as { calls?: unknown } | undefined
          if (captureKind === "pixels" && typeof prePaint?.calls === "number" && prePaint.calls > 0) {
            servedAnchoredPixelMs.push(totalMs)
          }
        }
        return result.frame
      }
      if (textCells) {
        probeSource.captureKind = "text-cells"
        probeSource.cells = servedCapture
      } else {
        probeSource.capture = servedCapture
        if (
          options.captureSeries &&
          (probe.id === "modes.synchronized-output" || (probe.id === "sgr.blink" && options.subject?.os !== "linux"))
        ) {
          const series = options.captureSeries
          probeSource.captureSeries = async (requests) => {
            captureAttempted = true
            onCaptureAttempted?.("pixels")
            const results = await withTTYOperation(
              () =>
                series(
                  requests.map(({ offsetMs, write, request }) => ({
                    offsetMs,
                    checkpoint: { featureId: probe.id, ...request },
                    ...(write !== undefined ? { beforeShot: () => probeSource.write(write) } : {}),
                  })),
                ),
              out,
              verify,
            )
            for (let index = 0; index < results.length; index++) {
              const item = results[index]!
              const role = requests[index]?.request.role ?? "target"
              recordCapture(probe.id, captures, item, role)
            }
            return results.map((item) => item.frame)
          }
        }
      }
    }
    if (
      options.prepareCapture &&
      !capturePrepared &&
      !answerOnlyWidthDriftDiagnostic &&
      !probeSource.macOsc555Stream &&
      !probeSource.macSmoothScrollStream &&
      !probeSource.macSyncOutputStream
    ) {
      const calibrationId =
        capturePreparations === 0
          ? "collector.captureCalibration"
          : `collector.captureCalibration.renewal.${capturePreparations}`
      capturePreparations++
      const requestedScreenModes = [
        ...new Set(
          selected
            .map((candidate) => candidate.termScreenMode)
            .filter((mode): mode is CaptureScreenMode => mode !== undefined),
        ),
      ]
      await prepareCaptureWith(
        options.prepareCapture,
        probe,
        preGeometry,
        calibrationId,
        calibrationId === "collector.captureCalibration" ? undefined : probe.id,
        selected.indexOf(probe),
        // #34932 item 1 & #37701: calibration is shared by the batch, so it witnesses every mode selected rows declare.
        requestedScreenModes.includes("reverse") ? "reverse" : undefined,
        requestedScreenModes.length > 0 ? requestedScreenModes : undefined,
      )
      activeCalibrationId = calibrationId
      if (captureGeometry) probeSource.captureGeometry = captureGeometry
      if (captureGeometryRefusal) probeSource.captureGeometryRefusal = captureGeometryRefusal
      if (captureGeometryRefusal) probeSource.capture = undefined
    }
    const primaryWindow = clipboard?.primaryWindow
    const primary = clipboard?.withPrimaryFixture
    if (
      isDirectLinuxApp &&
      options.subject?.id === "ghostty" &&
      options.subject.version === "1.4.0" &&
      !options.ownedTerminal?.muxAttachmentProof &&
      clipboard?.profile === "default" &&
      verify &&
      primary &&
      primaryWindow &&
      primaryWindow.runId === options.captureRunId &&
      /^extensions\.(?:osc133-[abcdp]|semantic-prompts)$/.test(probe.id)
    ) {
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        let reading: Awaited<ReturnType<typeof readGhosttyMarks>> | undefined
        await primary(
          async (fixture) => {
            reading = await readGhosttyMarks(featureId, primaryWindow, probeSource, write, fixture, verify)
            // The transaction wants a row result. This row is graded from the reading, so nothing uses this one.
            return { pass: false, notTested: { reason: "no-semantic-observable", noObservable: "see the reading" } }
          },
          (event) => clipboardEvents.push(event),
          verify,
        )
        if (!reading) throw new Error("No Ghostty PRIMARY selection reading")
        return reading
      }
    }
    if (
      options.subject?.kind === "term" &&
      options.subject.os === "macos" &&
      options.subject.id === "cmux" &&
      !options.ownedTerminal?.muxAttachmentProof &&
      clipboard?.profile === "default" &&
      clipboard.pasteboard === "darwin" &&
      clipboard.pasteboardApp === "cmux" &&
      verify &&
      options.macCmuxMarks &&
      options.captureRunId &&
      CMUX_SHELL_MARK_FEATURES.has(probe.id)
    ) {
      const { captureRunId, macCmuxMarks } = options
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        let reading: Awaited<ReturnType<typeof readCmuxMarks>> | undefined
        const tx = await clipboard.withClipboardFixture(
          async (fixture) => {
            reading = await readCmuxMarks(featureId, captureRunId, probeSource, write, fixture, verify, macCmuxMarks)
            // The transaction wants a row result. This row is graded from the reading, so nothing uses this one.
            return { pass: false, notTested: { reason: "no-semantic-observable", noObservable: "see the reading" } }
          },
          (event) => clipboardEvents.push(event),
          verify,
        )
        if (!reading) {
          return {
            status: "unavailable",
            reason: tx.note ?? "No cmux pasteboard selection reading",
          }
        }
        return reading
      }
    }
    const linkRecord = process.env.TERMINFO_LINK_RECORD
    const linkProof = options.ownedTerminal?.muxAttachmentProof
    const linuxLinkProgram =
      options.subject?.kind === "mux" &&
      options.subject.id === "herdr" &&
      options.subject.version === "0.9.5" &&
      linkProof?.platform === "linux" &&
      linkProof.mux === "herdr"
        ? "herdr"
        : isDirectLinuxApp && (options.subject?.id === "alacritty" || options.subject?.id === "ghostty")
          ? options.subject.id
          : undefined
    if (probe.id === "extensions.osc8" && linkRecord && verify && linuxLinkProgram && options.captureRunId) {
      const { captureRunId } = options
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        return readLinuxLinks(featureId, captureRunId, linkRecord, probeSource, write, verify, {
          program: linuxLinkProgram,
        })
      }
    }
    if (probe.id === "extensions.osc8" && options.macLinkClick && options.captureRunId) {
      const { captureRunId, macLinkClick } = options
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        return readMacLinks(featureId, captureRunId, probeSource, write, macLinkClick)
      }
    }
    if (probe.id === "extensions.osc0-icon-title" && options.macOsc0 && options.captureRunId) {
      const { captureRunId, macOsc0 } = options
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        return readMacOsc0(featureId, captureRunId, write, macOsc0)
      }
    }
    if (probe.id === "extensions.osc1-icon" && options.macOsc1 && options.captureRunId) {
      const { captureRunId, macOsc1 } = options
      probeSource.readAppSemanticState = async (featureId, write) => {
        appSemanticRead = true
        const driver: MacOsc1Driver = macOsc1.captureChrome
          ? {
              ...macOsc1,
              recordChromeShot: (shot) => {
                if (shot.frame) recordReaderCapture(featureId, { frame: shot.frame })
              },
            }
          : macOsc1
        return readMacOsc1(featureId, captureRunId, write, driver)
      }
    }
    if (probe.id === "extensions.osc7-cwd" && options.warpNewTabOsc7 && options.captureRunId) {
      const { captureRunId, warpNewTabOsc7 } = options
      const queryCursorPosition = probeSource.queryCursorPosition.bind(probeSource)
      const readInput = probeSource.readInput?.bind(probeSource)
      const { postActiveLetterKey, verifyOurTabActive, ...rest } = warpNewTabOsc7
      probeSource.readAppSemanticState = async () => {
        appSemanticRead = true
        return readWarpNewTabOsc7({
          ...rest,
          runId: captureRunId,
          waitCprFence: async () => (await queryCursorPosition()) !== null,
          verifyOurTabActive:
            verifyOurTabActive ??
            (async () => {
              if (!postActiveLetterKey || !readInput) return false
              const matched = await readInput(/z/, 2_500, postActiveLetterKey)
              return matched !== null
            }),
        })
      }
    }
    probeSource.refuseLaterCaptures = (reason) => {
      captureGeometryRefusal = reason
      textColourLeftBehind = true
    }
    if (probe.id === "extensions.reflow" && (subjectMux === "tmux" || subjectMux === "screen")) {
      probeSource.renewCaptureGeometry = renewMuxReflowGeometry
    }
    if (rowsOnlyConflict && probeSource.captureGeometry === undefined) {
      const reason = `Rows-only geometry conflict needs this run's complete-raster proof before ${probe.id} may use the grid: ${
        captureGeometryRefusal ?? "no proof was installed"
      }`
      batch.rawReplies[probe.id] = JSON.stringify({ writes: rowWrites, queries, events })
      const pending = batch.results.find((result) => result.featureId === probe.id)
      if (!pending) throw new Error(`Native geometry ${probe.id} is outside initialized catalogue`)
      const attempt =
        preGeometry?.status === "measured"
          ? { scope: "probe" as const, startedAt: new Date().toISOString() }
          : { scope: "none" as const }
      pending.status = preGeometry?.status === "measured" ? "probe-invalid" : "probe-todo"
      pending.attempt = attempt
      pending.reason = reason
      pending.rawReplyRef = probe.id
      pending.tests = [{ id: "geometry", status: pending.status, attempt, reason, rawReplyRef: probe.id }]
      options.onCheckpoint?.(batch)
      continue
    }
    // #30932 S1 (@cto 1220): associate this row with the installation it is handed, as evidence
    // beside its call log. The geometry is the one the callback context carries; nothing here
    // re-derives it, and a renewal inside the callback stays ordered in that row's own call log.
    if (options.prepareCapture && activeCalibrationId !== undefined) {
      const binding = captureBinding(activeCalibrationId, selected.indexOf(probe), probeSource)
      if (binding) batch.rawReplies[probe.id + CAPTURE_BINDING_SUFFIX] = JSON.stringify(binding)
    }
    const attempt = { scope: "probe" as const, startedAt: new Date().toISOString() }
    const activeIndex = batch.results.findIndex((result) => result.featureId === probe.id)
    const active = batch.results[activeIndex]
    if (!active) throw new Error(`Native callback ${probe.id} is outside the initialized catalogue`)
    batch.results[activeIndex] = {
      ...active,
      attempt,
      reason: "Callback attempt started; no result recorded yet",
    }
    options.onCheckpoint?.(batch)
    let callbackTests: ProbeCallbackResult["tests"]
    let callbackHostGap: ProbeCallbackResult["hostGap"]
    let criterionBranch: string | undefined
    let wallFired = false
    const baseWallMs = probe.wallMs ?? DEFAULT_PROBE_WALL_MS
    let activeWallBudget: ProbeWallBudget = {
      wallMs: baseWallMs,
      baseWallMs,
      scale: 1,
      source: "declared",
      samples: 0,
    }
    const subject: (Pick<ProbeSubject, "kind" | "id" | "os"> & Partial<ProbeSubject>) | undefined =
      options.draft?.subject ?? options.subject
    const muxProof = options.ownedTerminal?.muxAttachmentProof
    const outerCommands =
      ownsTerminal && subject?.kind === "mux" && hasOuterCommandMatcher(probe.id)
        ? beginMuxSgrCommandRead({
            featureId: probe.id,
            subject,
            proof: muxProof?.platform === "linux" ? muxProof : undefined,
          })
        : undefined
    if (outerCommands?.status === "ready") probeSource.outerCommandLog = true
    // #34529 Piece 131 (d): let `sgr.hidden` resolve a mux DECRQSS `0;8` vs visible-text conflict ONLY when a
    // stored direct WezTerm control run proves `sgr.hidden` for this exact outer WezTerm version and config hash.
    let muxOuterHiddenContext: MuxOuterImageContext | undefined
    if (subject?.kind === "mux" && probe.id === "sgr.hidden") {
      const recordPath =
        options.outerImageControlRecordPath?.trim() || process.env.TERMINFO_OUTER_IMAGE_CONTROL_RECORD?.trim()
      const control: OuterImageControlRun | undefined =
        options.outerImageControl ??
        (subject.outerTerminal === "wezterm" && recordPath ? readOuterImageControlRecord(recordPath) : undefined)
      muxOuterHiddenContext = {
        ...(control ? { control } : {}),
        outerVersion: options.outerVersion ?? process.env.TERMINFO_TARGET_VERSION,
        outerConfigSha256: options.outerConfigSha256 ?? process.env.TERMINFO_OUTER_CONFIG_SHA256,
        redAndBlueVerified: false,
      }
      if (hasVerifiedWezTermHiddenControl(subject, muxOuterHiddenContext)) {
        probeSource.outerHiddenTextControlVerified = true
      }
    }
    // The launcher starts Kitty with a background of its own when a multiplexer run asks for that color.
    const outerBackground = process.env.TERMINFO_OUTER_BACKGROUND
    if (outerBackground && outerCommands?.status === "ready") probeSource.outerBackground = outerBackground
    // 34693: this row's own held-viewport reader, after any renewal above and only on a settled grid; it reads
    // THIS source's viewport route and records into THIS row's captures.
    if (heldViewportReaderFor && !captureGeometryRefusal && probeSource.viewportScroll) {
      const held = heldViewportReaderFor({
        featureId: probe.id,
        source: probeSource,
        record: (result) => {
          // A held read takes real frames: they are this row's captures and its raw reference.
          captureAttempted = true
          recordCapture(probe.id, captures, result)
        },
      })
      probeSource.readHeldViewport = (...args) => {
        onCaptureAttempted?.("pixels")
        return held.read(...args)
      }
      probeSource.readViewportReference = (...args) => {
        onCaptureAttempted?.("pixels")
        return held.reference(...args)
      }
    }
    try {
      if (!probe.term) throw new Error(`No app callback for ${probe.id}`)
      let callback: NonNullable<ProbeDefinition["term"]> = probe.term
      if (xtermTraceCapture && xtermTraceRowCommands !== undefined) {
        const commands = xtermTraceRowCommands
        callback = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
          const sent: Array<{ payload: string; ending: "st" | "bel"; cpr: string | null }> = []
          for (const payload of commands) {
            for (const [ending, suffix] of [
              ["st", "\x1b\\"],
              ["bel", "\x07"],
            ] as const) {
              const reply = await ctx.queryWithSentinelOutcome(
                `\x1b]${payload}${suffix}\x1b[6n`,
                /\x1b\[\d+;\d+R/,
                2000,
              )
              const check = exactCprOnly(reply.raw)
              sent.push({ payload, ending, cpr: check.ok ? check.cpr : null })
            }
          }
          return notTestedResult("xterm trace control run: commands sent to record Trace-parent.out only", {
            controlOnly: true,
            sent,
          })
        }
      } else if (xtermTraceDeliveredActive && xtermTraceRowCommands !== undefined) {
        const ownCallback = probe.term
        const commands = xtermTraceRowCommands
        const control = xtermTraceControlRecord
        const delivered = xtermDeliveredBuild
        callback = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
          const own = await ownCallback(ctx)
          const ownSupported = own.pass === true || own.observation?.outcome === "supported"
          if (ownSupported) {
            return notTestedResult(
              "Open: delivered xterm run showed an effect for this row; delivered run wins over trace control",
              { own: own.response, deliveredWins: true },
            )
          }
          if (reportsDecidedOutcome(own)) return own
          const sent = await sendDeliveredOscCommandsWithCpr(ctx, commands)
          const failedSend = sent.find((entry) => !entry.ok)
          if (failedSend) {
            return notTestedResult(`Open: ${failedSend.reason} (${failedSend.payload}, ${failedSend.ending})`, {
              sent,
              deliveredWins: true,
            })
          }
          if (!control) {
            return notTestedResult("Open: xterm trace control record is missing or unreadable", { sent })
          }
          if (!delivered) {
            return notTestedResult(
              "Open: delivered xterm build metadata (source archive SHA-256 and configure flags) is missing",
              { sent, controlRunId: control.controlRunId },
            )
          }
          const buildError = validateXtermTraceControlBuild(control, delivered)
          if (buildError) {
            return notTestedResult(`Open: ${buildError}`, {
              sent,
              controlRunId: control.controlRunId,
              controlArchiveSha256: control.sourceArchiveSha256,
              deliveredArchiveSha256: delivered.sourceArchiveSha256,
            })
          }
          const isOsc555 = probe.id === "extensions.osc555-flash"
          const verdictError = isOsc555
            ? checkXtermTraceOsc555Verdict(control)
            : checkXtermTraceControlVerdict(control, commands)
          if (verdictError) {
            return notTestedResult(`Open: ${verdictError}`, {
              sent,
              controlRunId: control.controlRunId,
              controls: control.controls,
            })
          }
          const evidence = {
            controlRunId: control.controlRunId,
            version: control.version,
            sourceArchiveSha256: control.sourceArchiveSha256,
            traceSha256: control.traceSha256,
            controls: control.controls,
            commands: Object.fromEntries(commands.map((payload) => [payload, control.commands[payload]])),
            deliveredSends: sent,
          }
          return {
            ...parserStateResult(
              false,
              "xterm's own trace reports this command as recognized",
              evidence,
              isOsc555 ? XTERM_TRACE_OSC555_RECORD_NOTE : XTERM_TRACE_RECORD_NOTE,
            ),
            criterionBranch: "xterm-trace-control",
          }
        }
      } else if (ghosttyParserDeliveredActive && ghosttyParserRowCommands !== undefined) {
        const ownCallback = probe.term
        const commands = ghosttyParserRowCommands
        const control = ghosttyParserControlRecord
        const delivered = ghosttyDeliveredBuild
        callback = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
          const own = await ownCallback(ctx)
          const ownSupported = own.pass === true || own.observation?.outcome === "supported"
          if (ownSupported) {
            return notTestedResult(
              "Open: delivered Ghostty run showed an effect for this row; delivered run wins over parser control",
              { own: own.response, deliveredWins: true },
            )
          }
          if (reportsDecidedOutcome(own)) return own
          const sent = await sendDeliveredOscCommandsWithCpr(ctx, commands)
          const failedSend = sent.find((entry) => !entry.ok)
          if (failedSend) {
            return notTestedResult(`Open: ${failedSend.reason} (${failedSend.payload}, ${failedSend.ending})`, {
              sent,
              deliveredWins: true,
            })
          }
          if (!control) {
            return notTestedResult("Open: Ghostty OSC parser control record is missing or unreadable", { sent })
          }
          if (!delivered) {
            return notTestedResult(
              "Open: delivered Ghostty build metadata (version and source archive SHA-256) is missing",
              { sent },
            )
          }
          const buildError = validateGhosttyParserControlBuild(control, delivered)
          if (buildError) {
            return notTestedResult(`Open: ${buildError}`, {
              sent,
              controlVersion: control.version,
              deliveredVersion: delivered.version,
              controlArchiveSha256: control.sourceArchiveSha256,
              deliveredArchiveSha256: delivered.sourceArchiveSha256,
            })
          }
          const verdictError = checkGhosttyParserControlVerdict(control, commands)
          if (verdictError) {
            return notTestedResult(`Open: ${verdictError}`, {
              sent,
              controls: control.controls,
            })
          }
          const evidence = {
            version: control.version,
            sourceArchiveSha256: control.sourceArchiveSha256,
            unknownMaxBytes: control.unknownMaxBytes,
            controls: control.controls,
            commands: Object.fromEntries(commands.map((payload) => [payload, control.commands[payload]])),
            deliveredSends: sent,
          }
          return {
            ...parserStateResult(
              false,
              "Ghostty's own parser recognizes this command",
              evidence,
              GHOSTTY_PARSER_RECORD_NOTE,
            ),
            criterionBranch: "ghostty-osc-parser",
          }
        }
      }
      // #30932 AC1/AC3 + #30933: record the complete ordered TermProbeSource call log for every executed probe,
      // discard the live return value, and derive the row's domain result strictly from offline replay of the
      // canonical log. The inner TTY trace still projects all legacy transport events (queries, writes, events).
      const sourceLog = createCallLog()
      const sourceSession = withCallLog(probeSource, { mode: "record", log: sourceLog })
      let result: ProbeCallbackResult | undefined
      let liveCompleted = false
      /** Questions and key presses this row held back, because an earlier answer was still owed (#34529). */
      let heldBack = 0
      let serializedCallLog: string | undefined
      let probeWallExceeded = false
      /** Set when the wall could not return a held viewport; thrown outside the per-probe catch (34645). */
      let viewportNotSettled: ViewportReturnRefused | undefined
      try {
        if (darwinColorScheme) {
          try {
            initialDarwinColorScheme = await darwinColorScheme.read()
          } catch (error) {
            firstDarwinSwitchError = error
            throw error
          }
        }
        // A probe may declare its own wall (default 30s). It starts at its declared wall so non-capturing
        // probes and pre-capture hangs never loosen; on its first capture attempt it upgrades once using
        // this host's measured capture cadence (#39689).
        const wallStartedAt = Date.now()
        let wall: ReturnType<typeof setTimeout> | undefined
        let resolveWall: (() => void) | undefined
        let wallSettled = false
        const armWall = (budget: ProbeWallBudget) => {
          activeWallBudget = budget
          if (wallSettled || !resolveWall) return
          if (wall !== undefined) clearTimeout(wall)
          const remainingMs = Math.max(0, budget.wallMs - (Date.now() - wallStartedAt))
          wall = setTimeout(() => {
            if (!wallSettled) resolveWall?.()
          }, remainingMs)
        }
        onCaptureAttempted = (captureKind) => {
          if (activeWallBudget.source !== "declared") return
          const scaled = effectiveProbeWallMs(probe.wallMs, {
            captureKind,
            servedAnchoredPixelMs,
            servedCaptureMs: servedCaptureMs[captureKind],
            calibrationRawGapsMs,
          })
          if (scaled.source !== "declared") armWall(scaled)
        }
        let traceScope: TTYTraceScope | undefined
        const operation = withTTYOperation(
          () =>
            withTTYQueryTrace(
              queries,
              events,
              async () => {
                return callback(sourceSession.context)
              },
              {
                onScope(scope) {
                  traceScope = scope
                },
              },
            ),
          out,
          verify,
        ).then((value) => ({ timedOut: false as const, value }))
        // The wall is cleared on every exit: a callback that throws must not leave a 30s timer holding
        // the process open after the run (34835: a refused calibration delayed every collector exit by 30s).
        let raced: Awaited<typeof operation> | { timedOut: true }
        try {
          raced = await Promise.race([
            operation,
            new Promise<{ timedOut: true }>((resolve) => {
              resolveWall = () => resolve({ timedOut: true })
              armWall(activeWallBudget)
            }),
          ])
        } finally {
          wallSettled = true
          onCaptureAttempted = undefined
          clearTimeout(wall)
        }
        const wallMs = activeWallBudget.wallMs
        if (raced.timedOut) {
          // The callback did not return. Abandon its trace before the queue moves on: the scope
          // keeps the writes it settled before the wall and refuses every later one, so the
          // abandoned callback cannot reach the terminal while the next probe runs (#33431).
          // The wall's own flags and the queue release cannot wait on that projection: an abandon
          // that failed would otherwise leave 33017's chained queue behind the hung callback.
          operation.catch(() => {})
          probeWallExceeded = true
          wallFired = true
          try {
            traceScope?.abandon()
          } catch (error) {
            batch.ungradedDiagnostics[probe.id] = {
              kind: "collector-error",
              name: "Error",
              message: `Wall timeout trace snapshot failed for ${probe.id}: ${error instanceof Error ? error.message : String(error)}`,
            }
          } finally {
            sourceSession?.abandon()
            releaseTTYQueue()
          }
          const rest = modesToRest(events.flatMap((event) => (event.kind === "write" ? [event.sequence] : [])))
          if (rest) out.write(rest)
          // 34645 (@cto e1cfff79 items 2-3): a step the abandoned row dispatched may still land, and the route
          // now refuses that row's later steps, so the wall owns the way back to the bottom. It settles every
          // dispatched step first. It runs after the trace is abandoned and the queue released, so neither
          // waits on it, and it is bounded by this row's own wall. A window it cannot prove settled stops the
          // run here: no later row is graded on a viewport that may still be held.
          const backToBottom = options.viewportScroll?.returnToBottom?.bind(options.viewportScroll)
          if (backToBottom) {
            let bound: ReturnType<typeof setTimeout> | undefined
            // Not under the TTY lease the wall just released: a helper that never settles would hold that
            // queue for good and hang the run instead of stopping it by name.
            const settled = await Promise.race([
              backToBottom().then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              ),
              new Promise<{ unsettled: true }>((resolve) => {
                bound = setTimeout(() => resolve({ unsettled: true }), wallMs)
              }),
            ])
            clearTimeout(bound)
            if ("unsettled" in settled) {
              viewportNotSettled = new ViewportReturnRefused(
                `${probe.id}: viewport input dispatched before the ${wallMs}ms wall did not settle within another ${wallMs}ms; ` +
                  "the window may still be held, so no later row is graded on it (34645)",
              )
            } else if ("error" in settled) {
              const reason = settled.error instanceof Error ? settled.error.message : String(settled.error)
              viewportNotSettled = new ViewportReturnRefused(
                `${probe.id}: returning the viewport to the bottom after the wall failed: ${reason}; ` +
                  "no later row is graded on that window (34645)",
              )
            } else {
              batch.rawReplies[`${probe.id}.viewportAfterWall`] = settled.value
            }
          }
          const timing = rowTimingOf(
            wallMs,
            captures.map(({ frame }) => frame.capturedAt),
          )
          rowTiming.set(probe.id, timing)
          batch.rawReplies[ROW_TIMING_KEY] = rowTimingReply(rowTiming)
          result = {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: wallExceededReasonOf(timing) }],
          }
        } else {
          // #30932 AC3 + #30933: live return value is discarded; domain grading runs strictly from offline replay below.
          liveCompleted = true
          heldBack = traceScope?.unasked() ?? 0
        }
      } catch (error) {
        // An unavailable Screen query before the first write is an absent apparatus, not a target negative.
        // A later read or restoration failure remains invalid and retains the ordinary error path.
        if (
          options.subject?.kind === "mux" &&
          options.subject.id === "screen" &&
          titleReads.length === 1 &&
          titleReads.some((reading) => "error" in reading) &&
          !events.some((event) => event.kind === "write")
        ) {
          result = {
            pass: false,
            notTested: {
              reason: "no-semantic-observable",
              noObservable: `Screen: screen -Q title is unavailable: ${error instanceof Error ? error.message : String(error)}`,
            },
          }
        } else if (darwinColorScheme && !darwinColorSchemeSwitched && error === firstDarwinSwitchError) {
          result = {
            pass: false,
            notTested: {
              reason: "no-semantic-observable",
              noObservable: `macOS appearance switch unavailable: ${error instanceof Error ? error.message : String(error)}`,
            },
          }
        } else throw error
      } finally {
        let darwinRestoreRefused: Error | undefined
        if (darwinColorScheme && initialDarwinColorScheme !== undefined) {
          try {
            const beforeRestore = await darwinColorScheme.read()
            if (beforeRestore === initialDarwinColorScheme) {
              batch.rawReplies["collector.darwinColorSchemeRestore"] = JSON.stringify({
                initial: initialDarwinColorScheme,
                beforeRestore,
                restored: beforeRestore,
                readBack: beforeRestore,
                switched: false,
              })
            } else {
              const restored = await darwinColorScheme.switchTo(initialDarwinColorScheme)
              const readBack = await darwinColorScheme.read()
              batch.rawReplies["collector.darwinColorSchemeRestore"] = JSON.stringify({
                initial: initialDarwinColorScheme,
                beforeRestore,
                restored,
                readBack,
                switched: true,
              })
              if (restored !== initialDarwinColorScheme || readBack !== initialDarwinColorScheme) {
                throw new Error(
                  `macOS appearance failed to restore to ${initialDarwinColorScheme} (restored=${restored}, readBack=${readBack})`,
                )
              }
            }
          } catch (restoreError) {
            const refused = restoreError instanceof Error ? restoreError : new Error(String(restoreError))
            refused.name = "MutationRestoreRefused"
            darwinRestoreRefused = refused
          }
        }
        sourceSession.finish()
        // An abandoned log is not complete. Stringifying it throws
        // "call log recording has not completed" and replaces the probe-todo (#33047).
        if (!probeWallExceeded) {
          serializedCallLog = JSON.stringify(sourceLog)
          batch.rawReplies[probe.id + ".callLog"] = serializedCallLog
        }
        // The wall ends the callback's hold on the terminal, not the measurement: the geometry
        // after it is what the timed-out row is judged against (#33431).
        if (geometryCheck) geometryCheck.post = await readGeometry()
        if (darwinRestoreRefused) throw darwinRestoreRefused
      }
      // Outside the per-probe catch: the run stops here, with this row's evidence retained, and nothing
      // after it is graded on a window that may still be held.
      if (viewportNotSettled) throw viewportNotSettled
      if (liveCompleted) {
        if (serializedCallLog === undefined) {
          throw new Error(`Missing recorded call log for ${probe.id}`)
        }
        const replaySession = withCallLog<TermProbeSource>(null, {
          mode: "replay",
          log: readCallLog(JSON.parse(serializedCallLog)),
        })
        const replayedValue = await callback(replaySession.context)
        replaySession.finish()
        result = JSON.parse(
          JSON.stringify(withDecidingCalls(replayedValue, replaySession.locate)),
        ) as ProbeCallbackResult
        // The callback read our silence as the terminal's, so its grade doesn't count. A row that pressed the wheel
        // down unanswered keeps its own reason, given further down (#44175 12).
        if (heldBack > 0 && wheelDownUnansweredHere === 0) {
          result = { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: ANSWER_STILL_OWED }] }
        }
      }
      if (result === undefined) {
        throw new Error(`No replay or harness result produced for ${probe.id}`)
      }
      if (probe.id === "modes.application-keypad" && subject?.kind === "mux" && subject.os === "linux") {
        result = qualifyMuxKeypad(
          result,
          subject,
          ownsTerminal && muxProof?.platform === "linux" && muxProof.mux === subject.id
            ? options.colourControl
            : undefined,
        )
      }
      result = withReplyFailureEvidence(probe.id, result, {
        producer: "TTY",
        attempts: queries.map((query) => ({
          sequence: query.sequence,
          received: query.raw,
          timeoutMs: query.timeoutMs,
          match: query.match,
          reason: query.reason,
        })),
      })
      // A multiplexer arm that asks the outer command reader is graded by its own definition from
      // that reading alone (@cto 1818f9ec). With no verified owned mux terminal the read is not attempted.
      if (probe.outerCommands && subject?.kind === "mux" && result.criterionBranch === probe.outerCommands.branch) {
        const commands =
          outerCommands?.status === "ready"
            ? await outerCommands.read(batch.rawReplies[`${probe.id}.callLog`])
            : (outerCommands ?? {
                status: "unavailable" as const,
                reason: "Outer command read not attempted: no verified owned mux terminal",
              })
        batch.rawReplies[`${probe.id}.outerCommands`] = JSON.stringify(commands)
        result = probe.outerCommands.grade(commands, result)
      }
      // Screen's query is a candidate reader, not an already qualified title surface (@cto32573).
      // Preserve its failed controls as a named reader gap; never fill it from the outer window. The title rows that
      // read the outer terminal's log are a reading of their own with their own branch, not a fallback for this one
      // (@cpo/term, 2026-12-30).
      if (
        options.subject?.kind === "mux" &&
        options.subject.id === "screen" &&
        result.criterionBranch === "app-title-control"
      ) {
        const response = result.response
        result = {
          pass: false,
          notTested: {
            reason: "no-semantic-observable",
            noObservable:
              "Screen: screen -Q title did not read the owned title controls; no qualified own-title reader is available",
          },
          ...(response === undefined ? {} : { response }),
        }
      }
      // The run's reader refuses a kind of evidence it doesn't know, and with it the whole run. So it ends here, for this
      // row only (#34529: one such row cost Terminal's twelve other results on Dec 31, 2026).
      const strange = [result.observation, ...(result.assertions ?? [])].find(
        (part) => part?.assertionType !== undefined && !ASSERTION_TYPES.includes(part.assertionType),
      )
      if (strange) {
        throw new Error(
          `${probe.id} names a kind of evidence the reader doesn't know: ${String(strange.assertionType)}`,
        )
      }
      const declaration = options.appDeclarations?.[probe.id]
      const onlyTodoTests = !result.tests?.some((test) => test.status !== "probe-todo")
      const unresolved = result.notTested
        ? result.notTested.reason === "no-semantic-observable" &&
          result.notTested.noObservable.trim().length > 0 &&
          onlyTodoTests
        : Boolean(result.tests?.length) && onlyTodoTests
      if (declaration && claimsMeasurement(result) && !endedWithoutAnswer(result)) {
        batch.ungradedDiagnostics[probe.id] = {
          kind: "collector-error",
          name: "DeclaredUntestableCollision",
          message: `Declared-untestable collision for ${probe.id}: ${declaration}; ${refusedClaimEvidence(result)} is retained and the declaration is refused`,
        }
        batch.rawReplies[`${probe.id}.declarationCollision`] = JSON.stringify(batch.ungradedDiagnostics[probe.id])
      } else if (declaration && unresolved) {
        const response = result.response
        result = {
          ...declaredUntestableResult(declaration, { featureId: probe.id }),
          ...(response === undefined ? {} : { response }),
        }
      }
      if (
        probe.id === "editing.decsace" &&
        subject &&
        subject.kind !== "lib" &&
        result.notTested?.noObservable.startsWith("Untestable (no setup): DECCARA") &&
        result.tests?.every((test) => test.status === "untestable")
      ) {
        const route =
          subject.kind === "mux"
            ? `the ${subject.id} mux route with outer terminal ${subject.outerTerminal ?? "unrecorded"} (either may stop DECCARA)`
            : `the ${subject.id} app`
        const reason = result.notTested.noObservable.replace("this app", route)
        result = {
          ...result,
          notTested: { ...result.notTested, noObservable: reason },
          tests: result.tests.map((test) => ({ ...test, reason })),
        }
      }
      if (probe.id === "extensions.reflow" && (subjectMux === "tmux" || subjectMux === "screen")) {
        const outer = options.colourControl?.outer
        const outerReason =
          outer === undefined
            ? "outer terminal reflow record unavailable on this collector"
            : "missing" in outer
              ? `outer terminal reflow record unavailable (${outer.missing})`
              : `outer ${outer.record.id} ${outer.record.version} reflow: ${outer.record.statuses[probe.id] ?? "no result"}${outer.record.recordRunId ? ` in ${outer.record.recordRunId}` : ""}`
        const configReason =
          muxProof === undefined
            ? `${subjectMux} configuration digest unavailable on this collector`
            : `${subjectMux} configuration SHA-256 ${muxProof.config.sha256}`
        const evidence = `${outerReason}; ${configReason}`
        result.note = result.note ? `${result.note}; ${evidence}` : evidence
        if (result.observation) {
          result.observation.note = [result.observation.note, evidence].filter(Boolean).join("; ")
        }
        for (const test of result.tests ?? []) {
          test.reason = [test.reason, evidence].filter(Boolean).join("; ")
        }
      }
      callbackTests = result.tests
      callbackHostGap = result.hostGap
      criterionBranch = result.criterionBranch
      if (result.notTested) {
        const reason = result.notTested.reason
        const noObservable = result.notTested.noObservable
        if (result.response !== undefined) {
          batch.rawReplies[`${probe.id}.callbackResponse`] = result.response
        }
        if (
          answerOnlyWidthDriftDiagnostic !== undefined &&
          capture &&
          captureWouldBeEligible &&
          attemptCaptureKind !== "text-cells" &&
          !claimsMeasurement(result)
        ) {
          geometryRefusedOnFallback = true
          if (widthChangeRecord) widthChangeRecord.decidedByAnswersOnly = false
          if (geometryCheck) geometryCheck.diagnostic = answerOnlyWidthDriftDiagnostic
        } else if (claimsMeasurement(result)) {
          batch.ungradedDiagnostics[probe.id] = {
            kind: "collector-error",
            name: "Error",
            message: `Not-tested coverage for ${probe.id} arrived beside ${refusedClaimEvidence(result)}; a probe that claims no semantic observable cannot also carry a measurement, so the coverage claim is refused and its evidence stays a collector error`,
          }
        } else if (reason !== "no-semantic-observable" || noObservable.trim().length === 0) {
          batch.ungradedDiagnostics[probe.id] = {
            kind: "collector-error",
            name: "Error",
            message: "Not-tested coverage for " + probe.id + " requires a closed reason and a specific noObservable",
          }
        } else {
          batch.notTested.push({ featureId: probe.id, reason, noObservable, rawReplyRef: probe.id })
        }
      } else if (result.observation) {
        if (result.response !== undefined) {
          batch.rawReplies[`${probe.id}.callbackResponse`] = result.response
        }
        if (
          answerOnlyWidthDriftDiagnostic !== undefined &&
          capture &&
          captureWouldBeEligible &&
          attemptCaptureKind !== "text-cells" &&
          result.observation.outcome === "inconclusive"
        ) {
          geometryRefusedOnFallback = true
          if (widthChangeRecord) widthChangeRecord.decidedByAnswersOnly = false
          if (geometryCheck) geometryCheck.diagnostic = answerOnlyWidthDriftDiagnostic
        } else {
          const rawReplyRef =
            result.observation.assertionType === "process_environment" && result.response !== undefined
              ? `${probe.id}.callbackResponse`
              : events.some((event) => event.kind === "write") ||
                  queries.length ||
                  captureAttempted ||
                  clipboardEvents.length
                ? probe.id
                : appSemanticRead
                  ? result.response !== undefined
                    ? `${probe.id}.callbackResponse`
                    : probe.id
                  : undefined
          const post = geometryCheck?.post
          const resized =
            preGeometry?.status === "measured" &&
            (post?.status !== "measured" || post.rows !== preGeometry.rows || post.cols !== preGeometry.cols)
          const answerOnlyResizeAllowed =
            resized && isAnswerOnlyColourProbe && !captureAttempted && post?.status === "measured"
          if (answerOnlyResizeAllowed && geometryCheck && preGeometry?.status === "measured") {
            const startSize =
              options.geometryCorroboration?.status === "agree"
                ? { rows: options.geometryCorroboration.rows, cols: options.geometryCorroboration.cols }
                : options.ownedTerminal?.geometryAtGrant?.status === "measured"
                  ? {
                      rows: options.ownedTerminal.geometryAtGrant.rows,
                      cols: options.ownedTerminal.geometryAtGrant.cols,
                    }
                  : { rows: preGeometry.rows, cols: preGeometry.cols }
            widthChangeRecord = {
              atStart: startSize,
              beforeRow: { rows: preGeometry.rows, cols: preGeometry.cols },
              afterRow: { rows: post.rows, cols: post.cols },
              decidedByAnswersOnly: true,
            }
            geometryCheck.widthChange = widthChangeRecord
          } else if (widthChangeRecord && post?.status === "measured") {
            widthChangeRecord.afterRow = { rows: post.rows, cols: post.cols }
          }
          // cmux opens an address in a pane beside the terminal (run 52933218059). The addresses our own server
          // received decide this row, and each click aims at a word pictured just before it (#34529).
          const openedBeside =
            resized &&
            probe.id === "extensions.osc8" &&
            post?.status === "measured" &&
            /"reader":"link-click"/.test(result.response ?? "") &&
            /"hoverRef":/.test(result.response ?? "")
          if (openedBeside && geometryCheck && preGeometry?.status === "measured") {
            geometryCheck.widthChange = {
              atStart: { rows: preGeometry.rows, cols: preGeometry.cols },
              beforeRow: { rows: preGeometry.rows, cols: preGeometry.cols },
              afterRow: { rows: post.rows, cols: post.cols },
              decidedByAnswersOnly: false,
              decidedByOpenedAddresses: true,
            }
          }
          const resizedFailure = resized && !answerOnlyResizeAllowed && !openedBeside
          if (resizedFailure) {
            batch.rawReplies[`${probe.id}.callbackObservation`] = JSON.stringify(result.observation)
            callbackTests = [
              {
                id: "geometry",
                status: "probe-invalid",
                reason: `Measured geometry changed or became unavailable after ${probe.id}`,
              },
            ]
            criterionBranch = "resized-capture"
          }
          // The capture trace is where a text read records whose buffer it returned; the observation
          // carries that host so no consumer parses it out of a caption (30055 AC4).
          const host = captures
            .map((capture) => capturedConsoleHost(capture.trace))
            .find((value) => value !== undefined)
          // The colour branch grades only when EVERY attempt reaching the comparison fires it (@cto
          // 91917ee1): a terminal that supports a reset but paints late would otherwise grade from one
          // stale frame. The attempts are visible here, in the capture list, not inside the reader.
          const colourAttempts =
            criterionBranch === "colour-only-mismatch"
              ? colourOnlyAttempts(
                  probe.id,
                  captures.map(({ frame }) => frame),
                )
              : criterionBranch === "underline-band"
                ? underlineBandAttempts(
                    probe.id,
                    captures.map(({ frame }) => frame),
                  )
                : undefined
          const colourNote = colourAttempts && "note" in colourAttempts ? colourAttempts.note : undefined
          const colourDisagreement =
            colourAttempts && "disagreement" in colourAttempts ? colourAttempts.disagreement : undefined
          if (colourDisagreement !== undefined) {
            // @cto 2026-11-14 (96a8d82c): the writer grades from the explicit tests, so withdrawing the colour
            // result from the observation alone left the criterion's unsupported grade standing on evidence this
            // row had just refused - a terminal negative on refused evidence. Supply the established
            // ATTEMPTED-inconclusive result instead, which in this writer is a probe-invalid criterion with the
            // named cause (helpers.ts: the inconclusive-observation branch folds to probe-invalid before explicit
            // tests override it; probe-todo would claim the row was never attempted). Captures, the attempt
            // policy and the writer's own precedence are untouched; nothing here retries or re-captures.
            callbackTests = callbackTests?.some((test) => test.id === "criterion")
              ? callbackTests.map((test) =>
                  test.id === "criterion"
                    ? { ...test, status: "probe-invalid" as const, reason: colourDisagreement }
                    : test,
                )
              : [
                  ...(callbackTests ?? []),
                  { id: "criterion", status: "probe-invalid" as const, reason: colourDisagreement },
                ]
          }
          batch.observations.push({
            featureId: probe.id,
            ...result.observation,
            // The recorder's callback sees proxy frames; persistence owns the original captured values.
            ...(result.observation.frames && { frames: captures.map(({ frame }) => frame) }),
            ...(host === undefined ? {} : { host }),
            ...(result.note && !result.observation.note ? { note: result.note } : {}),
            ...(colourNote === undefined
              ? {}
              : { note: [result.observation.note, colourNote].filter(Boolean).join("; ") }),
            ...(colourDisagreement === undefined
              ? {}
              : {
                  outcome: "inconclusive" as const,
                  reason: "insufficient-evidence" as const,
                  note: colourDisagreement,
                }),
            ...(resizedFailure
              ? {
                  outcome: "inconclusive" as const,
                  reason: "insufficient-evidence" as const,
                  note: `${(result.observation.note ?? result.note) ? `${result.observation.note ?? result.note}; ` : ""}Measured geometry changed or became unavailable after ${probe.id} (resized)`,
                }
              : {}),
            ...(rawReplyRef ? { rawReplyRef } : {}),
          })
          for (const { witness, decidingCalls, ...assertion } of result.assertions ?? []) {
            batch.assertions.push(
              storedAssertion(
                probe.id,
                // A resized row is re-labelled resized-capture, so neither a branch's witness (#33054) nor the calls that
                // decided it (#48558) stand for it any longer.
                resizedFailure
                  ? {
                      ...assertion,
                      note: `${assertion.note ? `${assertion.note}; ` : ""}Geometry resized during probe`,
                    }
                  : { ...assertion, ...(witness && { witness }), ...(decidingCalls && { decidingCalls }) },
                rawReplyRef,
              ),
            )
          }
        }
      } else if (
        result.tests?.length &&
        result.tests.every(
          (test) =>
            (test.status === "probe-todo" || test.status === "probe-invalid") &&
            typeof test.reason === "string" &&
            test.reason.trim().length > 0,
        )
      ) {
        if (result.response !== undefined) batch.rawReplies[`${probe.id}.callbackResponse`] = result.response
      } else {
        // The callback returned neither a measurement nor a coverage record. The type makes
        // that impossible for a typed callback; an untyped caller still gets a loud error.
        batch.ungradedDiagnostics[probe.id] = {
          kind: "collector-error",
          name: "Error",
          message: `Callback for ${probe.id} returned neither an observation nor a not-tested coverage record; its conclusion cannot be graded`,
        }
      }
    } catch (error) {
      if (custody.failure) throw custody.failure.error
      // 34753: cancellation is not this row's finding; it stops the run rather than being graded as
      // one more collector-error while the remaining rows keep writing to a terminal nobody reads.
      if (options.signal?.aborted) throw error
      // Another window over the run's own, or a window left in another size: whatever comes next would be measured
      // under it (@cto 3acd596a, 1fefd874).
      const reason = error instanceof Error ? error.message : ""
      if (reason.includes(POINTER_OVER_OTHER_WINDOW) || reason.includes(WINDOW_SIZE_LOST)) throw error
      const name = error instanceof Error ? error.name : "Error"
      // #34148 fold 2: a restore that cannot be proved leaves state behind. Grading the next cell
      // against it would launder that state into that cell's result, so it stops the RUN here rather
      // than becoming this cell's collector-error (@cto 34148 REVISE blocking 1).
      // 34645: a held viewport the wall could not prove back at the bottom leaves state behind the same way.
      if (name === "MutationRestoreRefused" || name === "ViewportReturnRefused" || name === "MacWindowRestoreFailed") {
        throw error
      }
      const rawMessage = error instanceof Error ? error.message : String(error)
      if (
        answerOnlyWidthDriftDiagnostic !== undefined &&
        name === "FrameUnavailable" &&
        rawMessage.includes(answerOnlyWidthDriftDiagnostic)
      ) {
        geometryRefusedOnFallback = true
        if (widthChangeRecord) widthChangeRecord.decidedByAnswersOnly = false
        if (geometryCheck) geometryCheck.diagnostic = answerOnlyWidthDriftDiagnostic
      } else {
        // #37678: default-config iTerm2 3.7+ gates OSC 1337 inline images behind
        // a modal confirmation sheet ("Allow Terminal-Initiated Display?") that dims the window over the grid
        // (observed on macOS run 5ed559c9). Name the prompt as the cause beside the pixel symptom.
        const message =
          probe.id === "extensions.iterm2-images" &&
          options.subject?.id === "iterm2" &&
          /projected frame modal background \(\d+,\d+,\d+\) differs from calibrated background anchor \(\d+,\d+,\d+\)/.test(
            rawMessage,
          )
            ? `Default-config ${options.subject.version ? `iTerm2 ${options.subject.version}` : "iTerm2"} asks "Allow Terminal-Initiated Display?" before an inline image, dimming the window over the grid (evidence: run 5ed559c9 diag/last.png; ${rawMessage})`
            : rawMessage
        // FrameUnavailable joins UndeclaredTerminalGeometry: the probe could not run at all, so the
        // error is named in its own result and nothing about pixels is claimed (27875).
        // A read that cannot prove where its crop goes claims nothing about pixels: it is named as a
        // diagnostic (which frames could not be related), never graded as a terminal failure (34163).
        // SentinelFrameMoved joins them (@cto, 33981): one frame moving after the read chose its cells
        // ends THAT read as ungraded, not the run — the terminal is not shown to be wrong by it.
        // #44175 A: a press the collector refused is no reading either, with or without a capture before it.
        const errorAssertionType =
          name === "UndeclaredTerminalGeometry" ||
          name === "FrameUnavailable" ||
          name === "CaptureHoldUnresolved" ||
          name === "SentinelFrameMoved" ||
          rawMessage.includes(POSITION_UNANSWERED) ||
          rawMessage.includes(POINTER_NOT_QUALIFIED)
            ? undefined
            : captureAttempted
              ? attemptCaptureKind === "text-cells"
                ? "buffer_state"
                : "screenshot"
              : undefined
        if (errorAssertionType) {
          batch.observations.push({
            featureId: probe.id,
            outcome: "error",
            reason: "collector-error",
            assertionType: errorAssertionType,
            note: message,
            ...(queries.length || captureAttempted || clipboardEvents.length ? { rawReplyRef: probe.id } : {}),
          })
        } else {
          if (error instanceof SentinelFrameMoved && error.diagnosticFrames) {
            for (const diag of error.diagnosticFrames) {
              if (diag.role !== "diagnostic" || !/^sha256:[a-f0-9]{64}$/.test(diag.ref)) {
                throw new Error(`Refusal diagnostic frame for ${probe.id} is invalid`)
              }
              diagnosticFrames.push(diag)
              if (!batch.screenshotRefs.includes(diag.ref)) batch.screenshotRefs.push(diag.ref)
            }
          }
          batch.ungradedDiagnostics[probe.id] = {
            kind: "collector-error",
            name,
            message,
            // 33982: a moved frame refuses before this probe writes any frame record, so the count it
            // measured is attached here or it is lost. Absent for every other refusal.
            ...(error instanceof SentinelFrameMoved
              ? {
                  evidence: {
                    changedOutside: error.changedOutside,
                    ...(error.changedOutsideGrid !== undefined ? { changedOutsideGrid: error.changedOutsideGrid } : {}),
                    ...(error.rowShift !== undefined ? { rowShift: error.rowShift } : {}),
                    ...(error.changedBox !== undefined ? { changedBox: error.changedBox } : {}),
                    ...(error.diagnosticFrames !== undefined && error.diagnosticFrames.length > 0
                      ? { diagnosticFrames: error.diagnosticFrames }
                      : {}),
                  },
                }
              : {}),
          }
        }
      }
    } finally {
      if (widthChangeRecord && geometryCheck?.post?.status === "measured" && widthChangeRecord.afterRow === undefined) {
        widthChangeRecord.afterRow = { rows: geometryCheck.post.rows, cols: geometryCheck.post.cols }
      }
      let observation = batch.observations.find((entry) => entry.featureId === probe.id)
      if (widthChangeRecord?.decidedByAnswersOnly && observation) {
        const startText = `${widthChangeRecord.atStart.rows}x${widthChangeRecord.atStart.cols}`
        const beforeText = `${widthChangeRecord.beforeRow.rows}x${widthChangeRecord.beforeRow.cols}`
        const afterText = widthChangeRecord.afterRow
          ? `${widthChangeRecord.afterRow.rows}x${widthChangeRecord.afterRow.cols}`
          : undefined
        const widthNote =
          startText !== beforeText
            ? `grid size changed from ${startText} at start to ${beforeText} before row; decided from replies without pictures`
            : `grid size changed from ${startText} at start to ${afterText ?? beforeText} after row; decided from replies without pictures`
        observation.note = `${observation.note ? `${observation.note}; ` : ""}${widthNote}`
      }
      if (
        (probe.termNeedsDisposable || (probe.termFootprint !== undefined && rowWrites.length > 0)) &&
        !disposable &&
        processOwnerBasis &&
        observation
      ) {
        observation.note = `${observation.note ? `${observation.note}; ` : ""}${processOwnerBasis.basis}`
      }
      const rawCallbackResponse = batch.rawReplies[`${probe.id}.callbackResponse`]
      const callbackEvidence =
        rawCallbackResponse !== undefined &&
        observation === undefined &&
        rawCallbackResponse.trim().startsWith("{") &&
        rawCallbackResponse.trim().endsWith("}")
          ? (() => {
              let parsed: unknown
              try {
                parsed = JSON.parse(rawCallbackResponse)
              } catch {
                // silent-fallback-allow: a non-JSON callbackResponse string remains in rawReplies[<id>.callbackResponse] without trace.evidence
                return undefined
              }
              return typeof parsed === "object" &&
                parsed !== null &&
                !Array.isArray(parsed) &&
                Object.keys(parsed).length > 0
                ? (parsed as Record<string, unknown>)
                : undefined
            })()
          : undefined
      const trace = JSON.stringify({
        writes: events.filter((event) => event.kind === "write").map((event) => event.sequence),
        queries,
        events,
        ...(clipboardEvents.length ? { clipboard: clipboardEvents } : {}),
        ...(titleReads.length ? { titleReads } : {}),
        ...(captureAttempted ? { captures } : {}),
        ...(diagnosticFrames.length > 0 ? { diagnosticFrames } : {}),
        ...(activeWallBudget.source !== "declared" ? { wallBudget: activeWallBudget } : {}),
        ...(widthChangeRecord ? { widthChange: widthChangeRecord } : {}),
        ...(callbackEvidence !== undefined ? { evidence: callbackEvidence } : {}),
      })
      if (probe.id === "device.primary-da" || probe.id === "device.secondary-da" || probe.id === "device.xtversion") {
        // Only the row's own question: a marker before it brought another question's late answer (#34529), and the
        // identity check takes this text for the bare reply.
        const queriedRaw = queries.flatMap((item) => (item.sequence.endsWith("\x1b[c") ? [item.raw] : [])).join("")
        const emittedNotTested = batch.notTested.some((entry) => entry.featureId === probe.id)
        batch.rawReplies[probe.id] = emittedNotTested && queriedRaw.length === 0 ? trace : queriedRaw
        batch.rawReplies[`${probe.id}.trace`] = trace
      } else {
        batch.rawReplies[probe.id] = trace
      }
      // The run's own reader sees the finished row now. What it refuses at the end costs the whole run, so here it
      // costs this row alone (#34529: run 53007782855 lost fourteen results to one row without its pictures).
      if (options.askReader && observation) {
        try {
          parseObservation(
            JSON.parse(JSON.stringify(observation)),
            "finished row",
            new Set([probe.id]),
            batch.rawReplies,
            JSON.parse(JSON.stringify(batch.assertions.filter((entry) => entry.featureId === probe.id))),
            batch.screenshotRefs,
            batch.textSnapshotRefs,
          )
        } catch (error) {
          batch.observations = batch.observations.filter((entry) => entry.featureId !== probe.id)
          batch.assertions = batch.assertions.filter((entry) => entry.featureId !== probe.id)
          observation = undefined
          callbackTests = undefined
          criterionBranch = undefined
          batch.ungradedDiagnostics[probe.id] = {
            kind: "collector-error",
            name: "RowRefusedByReader",
            message: error instanceof Error ? error.message : String(error),
          }
        }
      }
      const index = batch.results.findIndex((result) => result.featureId === probe.id)
      if (index < 0) throw new Error(`Native callback ${probe.id} is outside the initialized catalogue`)
      if (geometryRefusedOnFallback && answerOnlyWidthDriftDiagnostic !== undefined) {
        callbackTests = [
          {
            id: "geometry",
            status: "probe-invalid",
            attempt,
            reason: answerOnlyWidthDriftDiagnostic,
            rawReplyRef: probe.id,
          },
        ]
      }
      const diagnostic = batch.ungradedDiagnostics[probe.id]
      const recordInput = {
        featureId: probe.id,
        attempt,
        observation,
        // This names the refused declaration, not a defect in the retained measurement.
        diagnostic:
          diagnostic?.kind === "collector-error" && diagnostic.name === "DeclaredUntestableCollision"
            ? undefined
            : diagnostic,
        coverage: batch.notTested.find((entry) => entry.featureId === probe.id),
        assertions: batch.assertions,
        tests: callbackTests,
        rawReplyRef: probe.id,
        criterionBranch,
        hostGap: callbackHostGap,
        ...(geometryRefusedOnFallback
          ? { harnessOutcome: "geometry-refused" as const }
          : wallFired
            ? { harnessOutcome: "probe-exceeded" as const }
            : {}),
      }
      const recorded = recordExecutedProbe(recordInput)
      const read =
        recorded.status === "unsupported" &&
        recorded.criterionBranch === "sgr-attribute-same-run" &&
        subject?.kind === "mux"
          ? outerCommands?.status === "ready"
            ? await outerCommands.read(batch.rawReplies[`${probe.id}.callLog`])
            : (outerCommands ?? {
                status: "unavailable" as const,
                reason: "Outer command read not attempted: no verified owned mux terminal",
              })
          : undefined
      if (read) batch.rawReplies[`${probe.id}.outerCommands`] = JSON.stringify(read)
      // tmux emits these attributes through invis and Smol. Seeing reverse video reach
      // Kitty proves the command log works, but its entry offers neither of these two.
      const commands =
        read?.status === "measured" &&
        !read.targetSent &&
        subject?.id === "tmux" &&
        subject.outerTerminal === "kitty" &&
        (read.target === "8" || read.target === "53")
          ? {
              status: "unavailable" as const,
              reason: "Kitty's terminal entry does not offer this attribute, so tmux had no command to send",
            }
          : read
      const visualInput =
        commands?.status === "measured" ? { ...recorded, criterionBranch: "sgr-attribute-outer-command" } : recorded
      // 34675 (@cto go-r2-1341 amendment 2): a pixel run hands the finalizer this row's recorded refusal; its
      // missing-paint arm then raises the named FrameUnavailable diagnostic HERE, after the callback catch, so it
      // is caught at this boundary and recorded through the same recorder as the callback's own diagnostics.
      // Any other error keeps propagating, so a fatal custody failure is never swallowed or replaced.
      const finalizerRefusal = attemptCaptureKind === "text-cells" ? undefined : probeSource.captureGeometryRefusal
      let finalized = recorded
      if (subject?.kind === "term" || subject?.kind === "mux") {
        let muxOuterImage: MuxOuterImageContext | undefined
        if (
          subject.kind === "mux" &&
          (probe.id === "extensions.iterm2-images" || probe.id === "extensions.sixel" || probe.id === "sgr.hidden")
        ) {
          if (probe.id === "sgr.hidden" && muxOuterHiddenContext !== undefined) {
            muxOuterImage = muxOuterHiddenContext
          } else {
            const recordPath =
              options.outerImageControlRecordPath?.trim() || process.env.TERMINFO_OUTER_IMAGE_CONTROL_RECORD?.trim()
            const control: OuterImageControlRun | undefined =
              options.outerImageControl ??
              (subject.outerTerminal === "wezterm" && recordPath ? readOuterImageControlRecord(recordPath) : undefined)
            const rawCallback = batch.rawReplies[`${probe.id}.callbackResponse`]
            let redAndBlueVerified = false
            if (probe.id !== "sgr.hidden" && typeof rawCallback === "string") {
              try {
                const parsed = JSON.parse(rawCallback) as {
                  muxImageNegative?: { ordinaryColorControlSeen?: boolean; red?: string | null; blue?: string | null }
                }
                const neg = parsed.muxImageNegative
                redAndBlueVerified =
                  neg?.ordinaryColorControlSeen === true &&
                  (neg.red === "unchanged" || neg.red === "bytes-as-text") &&
                  neg.red === neg.blue
              } catch {
                redAndBlueVerified = false
              }
            }
            muxOuterImage = {
              ...(control ? { control } : {}),
              outerVersion: options.outerVersion ?? process.env.TERMINFO_TARGET_VERSION,
              outerConfigSha256: options.outerConfigSha256 ?? process.env.TERMINFO_OUTER_CONFIG_SHA256,
              redAndBlueVerified,
            }
          }
        }
        try {
          finalized = finalizeVisualResult(
            visualInput,
            subject,
            captures.map(({ frame }) => frame),
            finalizerRefusal,
            muxOuterImage,
          )
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "FrameUnavailable") throw error
          const refused = { kind: "collector-error" as const, name: error.name, message: error.message }
          batch.ungradedDiagnostics[probe.id] = refused
          finalized = recordExecutedProbe({ ...recordInput, diagnostic: refused })
        }
      }
      if (commands?.status === "measured" && finalized.status === "unsupported") {
        if (commands.targetSent) {
          const reason = `${subject?.id}: SGR ${commands.target} was passed to outer terminal ${subject?.outerTerminal}; the controlled sample still drew no distinct target effect`
          const declared = declaredUntestableResult(reason, commands)
          const coverage = { featureId: probe.id, ...declared.notTested, rawReplyRef: `${probe.id}.outerCommands` }
          const existing = batch.notTested.findIndex((entry) => entry.featureId === probe.id)
          if (existing < 0) batch.notTested.push(coverage)
          else batch.notTested[existing] = coverage
          finalized = {
            ...finalized,
            ...recordExecutedProbe({
              featureId: probe.id,
              attempt,
              coverage,
              criterionBranch: declared.criterionBranch,
              tests: declared.tests,
              assertions: [],
              rawReplyRef: `${probe.id}.outerCommands`,
            }),
          }
        } else {
          const reason = `${subject?.id} did not forward SGR ${commands.target} to outer terminal ${subject?.outerTerminal}`
          finalized = finalizeProbeResult({ ...finalized, reason })
        }
      } else if (commands?.status === "unavailable" && finalized.status === "probe-todo" && subject?.outerTerminal) {
        const reason = `${finalized.reason}; ${commands.reason}`
        finalized = finalizeProbeResult({
          ...finalized,
          reason,
          tests: finalized.tests.map((test) =>
            test.id === "attribute" && test.status === "probe-todo" ? { ...test, reason } : test,
          ),
        })
      }
      const ligatureCoverage =
        probe.id === "extensions.font-ligatures" && subject
          ? fontLigatureMuxCoverage(subject, { raw: batch.rawReplies[probe.id] ?? "" })
          : undefined
      if (ligatureCoverage) {
        // The coverage list is what the run document reads (902-921); replace this feature's entry
        // rather than adding a second one, because the pixel arm may already have recorded a refusal.
        const coverage = { featureId: probe.id, ...ligatureCoverage.notTested, rawReplyRef: probe.id }
        const existing = batch.notTested.findIndex((entry) => entry.featureId === probe.id)
        if (existing < 0) batch.notTested.push(coverage)
        else batch.notTested[existing] = coverage
        // D160 exception to the refuse-coverage-with-measurement rule (908-913): the mux pixel arm may
        // already have recorded this feature's screenshot observation and assertion, and the coverage
        // record is the only claim this run keeps, so both lists drop the feature as well.
        batch.observations = batch.observations.filter((entry) => entry.featureId !== probe.id)
        batch.assertions = batch.assertions.filter((entry) => entry.featureId !== probe.id)
      }
      // #44175 12, cto's condition 2 (@cto 1c73b610, review @dev/25): a row that pressed the wheel-down with no answer
      // to the position question keeps no Yes and no No. The press is the only way out of a held view, so the row goes
      // on and may form its usual grade from pictures taken after it — but nothing proves the page was read after that
      // press, so the grade becomes "No result yet" with the press named. The five-press stop above is unchanged.
      if (wheelDownUnansweredHere > 0 && (finalized.status === "supported" || finalized.status === "unsupported")) {
        const pressed = `${probe.id} pressed wheel-down ${String(wheelDownUnansweredHere)} ${
          wheelDownUnansweredHere === 1 ? "time" : "times"
        } with no answer to the position question, so this row has no result yet: nothing shows the page was read after the press that brought the view back`
        finalized = finalizeProbeResult({
          ...finalized,
          reason: pressed,
          tests: finalized.tests.map((test) =>
            test.status === "supported" || test.status === "unsupported"
              ? { ...test, status: "probe-todo" as const, reason: pressed }
              : test,
          ),
        })
      }
      // The coverage result stands alone: spreading `finalized` would carry the pixel arm's frames,
      // screenshotRef, assertionType and criterionBranch onto a record that measured nothing.
      batch.results[index] = ligatureCoverage
        ? recordExecutedProbe({
            featureId: probe.id,
            attempt,
            coverage: { featureId: probe.id, ...ligatureCoverage.notTested, rawReplyRef: probe.id },
            criterionBranch: ligatureCoverage.criterionBranch,
            tests: ligatureCoverage.tests,
            assertions: [],
            rawReplyRef: probe.id,
          })
        : finalized
      if (
        probe.id === "modes.deccolm" &&
        geometryCheck?.pre?.status === "measured" &&
        geometryCheck.post?.status === "measured" &&
        (geometryCheck.pre.rows !== geometryCheck.post.rows || geometryCheck.pre.cols !== geometryCheck.post.cols)
      ) {
        sizeLeftBehind = `Not run, because the window kept a different size after the 80/132-column test (modes.deccolm): ${geometryCheck.post.rows}x${geometryCheck.post.cols} instead of ${geometryCheck.pre.rows}x${geometryCheck.pre.cols}`
      }
      // Do not reinterpret the resetting row's captures or mutate a source already handed to it.
      // The next row must prepare again, even if this attempt previously refused calibration.
      // A text colour left behind stays refused: a new calibration would not bring the colour back.
      if (rowSentRis && options.prepareCapture && !textColourLeftBehind) {
        capturePrepared = false
        captureGeometry = undefined
        captureGeometryRefusal = undefined
        activeCalibrationId = undefined
      }
      options.onCheckpoint?.(batch)
    }
  }
  stopOnLostKey()
  if (options.finishCapture) {
    await verify?.()
    const probe = selected[0]
    if (probe) {
      await prepareCaptureWith(
        options.finishCapture,
        probe,
        undefined,
        capturePreparations === 0 ? "collector.captureCalibration" : "collector.textQualification",
      )
    }
  }
  if (ownsTerminal && options.ownedTerminal) {
    batch.rawReplies["collector.geometry"] = JSON.stringify({
      source: options.ownedTerminal?.geometrySource ?? "unavailable: no verified output device",
      bindingReceiptRef: "collector.terminalOwnership",
      grant: options.ownedTerminal.geometryAtGrant ?? null,
      corroboration: options.geometryCorroboration ?? null,
      checks: geometryChecks,
    })
  }
  const observed = new Set(batch.observations.map((item) => item.featureId))
  const namedNotTested = new Set(batch.notTested.map((item) => item.featureId))
  batch.suiteComplete =
    expected.every((probe) => observed.has(probe.id) || namedNotTested.has(probe.id)) &&
    Object.keys(batch.ungradedDiagnostics).length === 0
  if (!options.finishCapture) await verify?.()
  const runMux =
    probeContextMux(options.ownedTerminal?.muxAttachmentProof?.mux) ??
    (options.subject?.kind === "mux" && (options.subject.id === "tmux" || options.subject.id === "screen")
      ? options.subject.id
      : undefined)
  if (runMux && options.colourControl) {
    applyColourSiblingSeparation(batch, { mux: runMux, runId: options.captureRunId, ...options.colourControl })
  }
  applyWholeSetPromptRule(batch)
  applyPromptSetRequiresMarkA(batch, options.subject)
  applyUnreachedSteps(batch)
  return batch
}

/**
 * Whole-set rule (#34529 Piece 54 & Piece 51): `extensions.semantic-prompts` and `extensions.osc-633-vscode` graded
 * through xterm's trace control (or Screen's outer Kitty log) may stay No (`unsupported`) ONLY when A, C, and D are
 * each No (`unsupported`) in the same run. Anything missing or non-No demotes the whole-set row back to open.
 */
export function applyWholeSetPromptRule(
  batch: Pick<ProbeBatch, "results" | "observations" | "assertions" | "notTested">,
): void {
  for (const [wholeSetId, members] of Object.entries(XTERM_TRACE_WHOLE_SET_MEMBERS)) {
    const index = batch.results.findIndex((result) => result.featureId === wholeSetId)
    const row = batch.results[index]
    if (
      row === undefined ||
      row.status !== "unsupported" ||
      row.attempt.scope === "none" ||
      (row.criterionBranch !== "xterm-trace-control" &&
        row.criterionBranch !== "ghostty-osc-parser" &&
        row.criterionBranch !== "screen-kitty-log")
    ) {
      continue
    }
    const missing = members.filter((memberId) => {
      const member = batch.results.find((result) => result.featureId === memberId)
      return member?.status !== "unsupported"
    })
    if (missing.length === 0) continue
    const reason = `Open: whole-set row ${wholeSetId} requires ${members.join(", ")} to each be unsupported in the same run; not unsupported: ${missing.join(", ")}`
    batch.observations = batch.observations.filter((entry) => entry.featureId !== wholeSetId)
    batch.assertions = batch.assertions.filter((entry) => entry.featureId !== wholeSetId)
    const rawReplyRef = row.rawReplyRef ?? wholeSetId
    const coverage: NotTestedCoverage = {
      featureId: wholeSetId,
      reason: "no-semantic-observable",
      noObservable: reason,
      rawReplyRef,
    }
    const existingNotTested = batch.notTested.findIndex((entry) => entry.featureId === wholeSetId)
    if (existingNotTested < 0) batch.notTested.push(coverage)
    else batch.notTested[existingNotTested] = coverage
    batch.results[index] = recordExecutedProbe({
      featureId: wholeSetId,
      attempt: row.attempt,
      coverage,
      assertions: [],
      tests: [{ id: "criterion", status: "probe-todo", reason, assertionRefs: [] }],
      rawReplyRef,
    })
  }
}

/**
 * First-mark requirement for prompt sets (#34529 Piece 66 point 4, @cpo/term Dec 31 ruling for every app):
 * a prompt set (`extensions.semantic-prompts` or `extensions.osc-633-vscode`) is No (`unsupported`) as soon as
 * its first mark (`A`: `extensions.osc133-a` or `extensions.osc633-a`) is itself a proven No in the same run.
 * Without A no program can use the set, whatever the other marks do. When A is not No, the old rules stay.
 */
export const PROMPT_SET_FIRST_MARK: Readonly<Record<string, string>> = {
  "extensions.semantic-prompts": "extensions.osc133-a",
  "extensions.osc-633-vscode": "extensions.osc633-a",
}

export const PROMPT_SET_NEEDS_MARK_A_BRANCH = "prompt-set-requires-mark-a"

export function applyPromptSetRequiresMarkA(
  batch: Pick<ProbeBatch, "results" | "observations" | "assertions" | "notTested" | "rawReplies">,
  subject?: { readonly kind?: string; readonly id?: string },
): void {
  if (subject?.kind && subject.kind !== "term" && subject.kind !== "mux") return
  for (const [wholeSetId, markAId] of Object.entries(PROMPT_SET_FIRST_MARK)) {
    const setIndex = batch.results.findIndex((result) => result.featureId === wholeSetId)
    const setRow = batch.results[setIndex]
    if (setRow === undefined || setRow.attempt.scope === "none") continue
    // Only decide an open set row; already-decided rows keep their own verdict.
    if (setRow.status !== "probe-todo" && setRow.status !== "probe-invalid") continue
    const markA = batch.results.find((result) => result.featureId === markAId)
    if (markA?.status !== "unsupported") continue
    const markAObs = batch.observations.find((entry) => entry.featureId === markAId && entry.outcome === "unsupported")
    const markAAssertion = batch.assertions.find((entry) => entry.featureId === markAId && entry.kind === "negative")
    if (!markAObs || !markAAssertion) continue
    const rawReplyRef = markAAssertion.rawReplyRef ?? markA.rawReplyRef ?? markAId
    if (!batch.rawReplies[rawReplyRef]) continue
    const reason =
      subject?.id === "terminal-app"
        ? "Terminal doesn't take the command that marks the start of a prompt (A), and the set needs it."
        : "This terminal doesn't take the command that marks the start of a prompt (A), and the set needs it."
    const setObservation: Observation = {
      ...markAObs,
      featureId: wholeSetId,
      rawReplyRef,
      note: reason,
    }
    const setAssertion: ProbeAssertion = {
      assertionType: markAAssertion.assertionType,
      featureId: wholeSetId,
      rawReplyRef,
      kind: "negative",
      expected: `${wholeSetId} requires its first mark (${markAId}) to be supported`,
      observed: `${reason} First mark ${markAId}: ${markAAssertion.observed}`,
      ...(markAAssertion.note !== undefined && { note: markAAssertion.note }),
    }
    const obsIndex = batch.observations.findIndex((entry) => entry.featureId === wholeSetId)
    if (obsIndex >= 0) batch.observations[obsIndex] = setObservation
    else batch.observations.push(setObservation)
    // Append rather than splicing so existing assertionRefs for other rows never shift.
    const existingAssertionIndex = batch.assertions.findIndex((entry) => entry.featureId === wholeSetId)
    if (existingAssertionIndex >= 0) batch.assertions[existingAssertionIndex] = setAssertion
    else batch.assertions.push(setAssertion)
    batch.notTested = batch.notTested.filter((entry) => entry.featureId !== wholeSetId)
    batch.results[setIndex] = recordExecutedProbe({
      featureId: wholeSetId,
      attempt: setRow.attempt,
      observation: setObservation,
      assertions: batch.assertions,
      criterionBranch: PROMPT_SET_NEEDS_MARK_A_BRANCH,
      rawReplyRef,
    })
  }
}

/**
 * The mux a probe's own handling knows (#38759). tmux and Screen carry mux-specific probe paths (history queries,
 * passthrough, colour siblings); herdr and Zellij have none, so their runs take the generic path, the way a mux without a
 * declared arm does today. The receipt still names the mux: only the probe context is narrowed.
 */
function probeContextMux(mux: "tmux" | "screen" | "herdr" | "zellij" | undefined): "tmux" | "screen" | undefined {
  return mux === "tmux" || mux === "screen" ? mux : undefined
}

/** A step that can only be measured after its entry, as data: no terminal is named (#32785). */
export interface UnreachedStepPair {
  readonly step: string
  readonly entry: string
  /** The entry as a reader knows it, for the step's reason. */
  readonly entryName: string
}

export const UNREACHED_STEPS: readonly UnreachedStepPair[] = [
  {
    step: "modes.alt-screen.exit",
    entry: "modes.alt-screen.enter",
    entryName: "switching to the alternate screen (modes.alt-screen.enter)",
  },
]

/**
 * The unreached-step pass (#32785). It runs after every row exists, because the step's result depends on a second
 * row's result. A step still open while the same run reads its entry Unsupported was never reached: it reads
 * Untestable through the one declared form, and its reason names the entry step and that result (operator yes on
 * card terminfo-untestable-1110, Nov 10 2026 20:11 PST; @cto record terminfo-untestable-prerequisite-ruling-2026-11-10).
 * The entry keeps its own result. Any other entry result, an entry absent from this run, a step this run did not
 * attempt, or a step already decided is left exactly as it reads. The step keeps its own frames and raw reference: they are this run's attempt.
 */
export function applyUnreachedSteps(
  batch: Pick<ProbeBatch, "results">,
  pairs: readonly UnreachedStepPair[] = UNREACHED_STEPS,
): void {
  for (const pair of pairs) {
    const index = batch.results.findIndex((result) => result.featureId === pair.step)
    const step = batch.results[index]
    const entry = batch.results.find((result) => result.featureId === pair.entry)
    // A step this run never attempted (not selected) is not "never reached": it keeps its own Probe to-do.
    if (step === undefined || step.status !== "probe-todo" || step.attempt.scope === "none") continue
    if (entry?.status !== "unsupported") continue
    const reason = `Untestable (no setup): this run reads ${pair.entryName} Unsupported, so this step was never reached and was not measured.`
    const declared = declaredUntestableResult(reason, { entry: pair.entry, entryStatus: entry.status })
    const { status: _status, reason: _reason, ...kept } = step
    batch.results[index] = finalizeProbeResult({
      ...kept,
      criterionBranch: declared.criterionBranch,
      reason,
      tests: (declared.tests ?? []).map((test) => ({
        ...test,
        // A decided test carries the attempt that produced it: the step's own attempt in this run.
        attempt: step.attempt,
        assertionRefs: [],
        ...(step.rawReplyRef === undefined ? {} : { rawReplyRef: step.rawReplyRef }),
      })),
    })
  }
}

/**
 * The colour-sibling-separation pass (#33041). It runs after every row exists, because a row's
 * proof is a second row's frames; no probe order is assumed. A decided row is re-recorded through
 * the same recorder as every other row, with its witness assertion appended; an open row keeps its
 * own verdict and gains the reason the decision was not made.
 */
export function applyColourSiblingSeparation(
  batch: Pick<ProbeBatch, "results" | "observations" | "assertions">,
  input: {
    mux: "tmux" | "screen"
    runId: string | undefined
    outer: OuterColourControl
    harnessProfile: string
    muxConfig: string
  },
): void {
  for (const observation of batch.observations) {
    const decision = colourSiblingSeparation({
      featureId: observation.featureId,
      mux: input.mux,
      runId: input.runId ?? "",
      observations: batch.observations,
      outer: input.runId === undefined ? { missing: "this run has no run id to cite" } : input.outer,
      harnessProfile: input.harnessProfile,
      muxConfig: input.muxConfig,
    })
    if (decision === undefined) continue
    const index = batch.results.findIndex((result) => result.featureId === observation.featureId)
    const current = batch.results[index]
    if (current === undefined) {
      throw new Error(`colour-sibling-separation: ${observation.featureId} has an observation but no result`)
    }
    if (decision.kind === "open") {
      batch.results[index] = {
        ...current,
        ...(current.reason === undefined ? {} : { reason: `${current.reason}; ${decision.reason}` }),
        tests: current.tests.map((test) => ({
          ...test,
          reason: test.reason ? `${test.reason}; ${decision.reason}` : decision.reason,
        })),
      }
      continue
    }
    if (current.attempt.scope === "none") {
      throw new Error(`colour-sibling-separation: ${observation.featureId} was decided but recorded no attempt`)
    }
    const decided: Observation = { featureId: observation.featureId, ...decision.observation }
    batch.observations[batch.observations.indexOf(observation)] = decided
    // A test names a row-local assertion ordinal; the witness lands after any the row already holds.
    const ordinal = batch.assertions.filter((assertion) => assertion.featureId === observation.featureId).length
    batch.assertions.push({
      featureId: observation.featureId,
      ...decision.assertion,
      ...(current.rawReplyRef === undefined ? {} : { rawReplyRef: current.rawReplyRef }),
    })
    batch.results[index] = recordExecutedProbe({
      featureId: observation.featureId,
      attempt: current.attempt,
      observation: decided,
      assertions: batch.assertions,
      tests: [{ ...decision.test, assertionRefs: [ordinal] }],
      criterionBranch: decision.criterionBranch,
      ...(current.rawReplyRef === undefined ? {} : { rawReplyRef: current.rawReplyRef }),
    })
  }
}
