/**
 * CLI probe adapter — wraps unified probe-defs with TermProbeSource from tty.ts.
 *
 * Imports ALL_PROBES from @terminfo/probe-defs, creates a TermProbeSource using
 * the tty.ts helpers (query, queryCursorPosition, measureRenderedWidth, queryMode),
 * and exports the same `Probe[]` interface the CLI expects.
 */

import {
  ALL_PROBES as PROBE_DEFS,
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
  withReplyFailureEvidence,
  declaredUntestableResult,
  isEditorOsc720ObserverGap,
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
  type ProbeAssertion,
  type ProbeDefinition,
  type ProbeCallbackResult,
  type TermProbeSource,
  type UngradedDiagnostic,
  type Utf8DecodingReading,
  type ViewportScroll,
  basisScopeAdmits,
  basisScopeRefusal,
} from "@terminfo/probe-defs"
import { WEZTERM_LINUX_POINTER_IMAGE_VERSIONS, WEZTERM_LINUX_SYNC_OUTPUT_VERSIONS } from "../wezterm-linux-reviewed.ts"
import { declaredAlacrittySyncOutputFlushMs } from "../alacritty-sync-output-reviewed.ts"

import {
  MutationRestoreRefused,
  type AttributeReads,
  type LedgerAttribute,
  attributeKey,
  ledgerOmega,
  readbackFor,
  RESTORE_TO_PRE_READ,
  touchedAttributes,
} from "./attribute-ledger.ts"
import { SpilloverRefused, spilloverVerdict, witnessAdmission } from "./spillover-witness.ts"
import { SentinelFrameMoved } from "../sentinel-read.ts"
import { windowBasisAdmission } from "./window-basis-admission.ts"
import {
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
import type { ClipboardTraceEvent, LinuxClipboardAdapter } from "../linux-clipboard.ts"
import { createNotificationObserver, sendTerminalSideControl } from "../linux-notification.ts"
import { qualifyNotificationDefaults, qualifyOuterTerminalRecord } from "../notification-defaults.ts"
import { createCallLog, readCallLog, withCallLog } from "viprobe"
import { CAPTURE_BINDING_SUFFIX, captureBinding } from "@terminfo/probe-defs"
import {
  ownedTerminalVerifiedFor,
  ownedTerminalProcessBasisFor,
  type GeometryMeasurement,
  type OwnedTerminal,
} from "../owned-terminal.ts"
import { bindReceiptToRun, readDisposableReceipt, type DisposableReceipt } from "../disposable-receipt.ts"
import {
  checkOrdinaryOpenLiveAncestry,
  ordinaryOpenAdmission,
  type LiveAncestryReader,
  type OrdinaryOpenReceipt,
} from "../ordinary-open-receipt.ts"
import { beginMuxSgrCommandRead, hasOuterCommandMatcher } from "../app-semantic-state.ts"
import { ROW_TIMING_KEY, rowTimingReply, type RowTiming } from "@terminfo/run-parser"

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
/**
 * The cell's own reply to the readback query for `attribute`, taken from the last such query recorded
 * before the first write that touched it. A probe that reads its pre-state itself (DECRQM, OSC 4) needs
 * no pre-pass entry: that reply IS the pre-state (@cto e6ae2880 condition 3).
 */
function priorReply(events: readonly TTYTraceEvent[], attribute: LedgerAttribute, pattern: RegExp): string | undefined {
  const key = attributeKey(attribute)
  const writes: string[] = []
  let candidate: string | undefined
  for (const event of events) {
    if (event.kind === "query") {
      if (pattern.test(event.raw)) candidate = event.raw
      continue
    }
    writes.push(event.sequence)
    if (touchedAttributes(writes).attributes.some((touched) => attributeKey(touched) === key)) return candidate
  }
  return candidate
}

export function createTermProbeSource({
  probe,
  geometry,
  utf8Decoding,
  captureGeometryRefusal,
  onWrite,
}: {
  onWrite?: (text: string) => void
  probe: ProbeDefinition
  geometry?: Pick<Extract<GeometryMeasurement, { status: "measured" }>, "rows" | "cols">
  utf8Decoding: () => Promise<Utf8DecodingReading>
  captureGeometryRefusal?: string
}): TermProbeSource {
  const size = () => {
    if (probe.termNeedsGeometry !== true || !geometry) {
      const error = new Error(`App callback ${probe.id} accessed undeclared or unavailable terminal geometry`)
      error.name = "UndeclaredTerminalGeometry"
      throw error
    }
    return geometry
  }
  return {
    kind: "live",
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
    get cols() {
      return size().cols
    },
    get rows() {
      return size().rows
    },
    utf8Decoding,
    locale: () => localeOf(process.env),
    captureGeometryRefusal,
  }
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

export type ProbeCapture = (checkpoint: {
  featureId: string
  role: ObservationFrame["role"]
  label: string
  restoreAfterPaint?: CaptureRequest["restoreAfterPaint"]
  /** Bytes the collector writes once while its settle runs (#33204, @cto 14ecc7a0); never a probe-side timer. */
  duringSettle?: CaptureRequest["duringSettle"]
  /** This read's own wait before the frame (#39364, @cto 08997476); only on a `captureDuringSettle` route. */
  settleMs?: CaptureRequest["settleMs"]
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
export function selectAppProbes(ids?: string[]): { expected: ProbeDefinition[]; selected: ProbeDefinition[] } {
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
    selected: scheduleAppProbes(requested),
  }
}

/**
 * OSC633 P can pin the pane cwd until it closes, so it follows cwd and prompt observations.
 * OSC 52 stays after the other probes so a clipboard write does not disturb them. Consent
 * and column-mode probes run last in fixed order: `modes.deccolm` first (after `reset.ris`
 * and every region-fixture / `modes.xt*` probe, because `?40h`/`?3l` locks libghostty to 80
 * columns and raises iTerm2's resize-consent banner over rows 1–3, #39042), then
 * `editing.decrqcra` (covers pixels on iTerm2, #31741), and modal probes last
 * (`extensions.iterm2-images` raises "Allow Terminal-Initiated Display?" on default-config
 * iTerm2 3.7.9 and blocks PTY replies, #37678 run 5ed559c9).
 */
export function scheduleAppProbes<T extends { readonly id: string }>(requested: readonly T[]): T[] {
  const consentOrder = ["modes.deccolm", "editing.decrqcra", "extensions.iterm2-images"] as const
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
  return [...body, ...clipboard, ...orderedConsent]
}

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
      // frame plus the painted frame (~2x raw frame across Linux, hosted macOS, and codimac).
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

/**
 * A live ancestry walk that refused mid-probe. Its own type so the ordinary-open fixture wrapper can tell "the
 * method is gone" (a named probe-todo) from a real adapter failure, which must still propagate as itself.
 */
class OrdinaryOpenAncestryRefusal extends Error {}

/** Why this run's recording pasteboard did not admit a clipboard row (#31741). */
function clipboardGateRefusal(
  clipboard: Pick<LinuxClipboardAdapter, "pasteboard" | "pasteboardApp" | "profile" | "muxAttachmentProof"> | undefined,
  subject: { kind: "term" | "lib" | "mux"; id: string; os: string } | undefined,
): string {
  if (!clipboard) return "this run records no clipboard fixture"
  if (!subject) return "this run records a clipboard fixture but declares no subject to bind it to"
  if (clipboard.pasteboard === "darwin") {
    const app = clipboard.pasteboardApp
    if (app !== subject.id) {
      return `this run's Darwin pasteboard belongs to ${app === undefined ? "no recorded app" : JSON.stringify(app)}, not to the run subject ${JSON.stringify(subject.id)}`
    }
    if (subject.kind !== "term") {
      return `this run's Darwin pasteboard is bound to ${JSON.stringify(subject.id)} but the subject is a ${subject.kind}, and only an owned app takes a direct pasteboard route`
    }
  }
  return `this run's clipboard fixture (${JSON.stringify(clipboard.profile)} profile${clipboard.muxAttachmentProof ? `, mux ${clipboard.muxAttachmentProof.mux}` : ""}) does not admit this subject`
}

/**
 * Direct Linux Apps whose default paste action is reviewed (@cto 73d66ae2, a4ec8fe2); any other App stays gated.
 * Each route is evidence: the App's own source or manual, at the pinned version, binds the key to paste that
 * selection, and the owned launch passes no config or resource that rebinds it (#32164).
 */
const LINUX_PASTE_ROUTES: Readonly<Record<string, PasteRoute>> = {
  kitty: {
    selection: "clipboard",
    key: "ctrl+shift+v",
    binding:
      "kitty 0.49.2 (tag v0.49.2): kitty/options/definition.py:3811 maps kitty_mod+v to paste_from_clipboard, and kitty_mod defaults to ctrl+shift (definition.py:3648-3651)",
  },
  ghostty: {
    selection: "clipboard",
    key: "ctrl+shift+v",
    binding:
      "ghostty 1.4.0 (tag v1.4.0): src/config/Config.zig:6698-6716 binds ctrl+shift+v to paste_from_clipboard on Linux",
  },
  alacritty: {
    selection: "clipboard",
    key: "ctrl+shift+v",
    binding:
      "alacritty 0.17.0 (tag v0.17.0): alacritty/src/config/bindings.rs:544-549 binds Ctrl+Shift+V to Paste (CLIPBOARD)",
  },
  wezterm: {
    selection: "clipboard",
    key: "ctrl+shift+v",
    binding:
      "wezterm 0-unstable-2026-10-10 (rev e2a98e1b8af1): wezterm-gui/src/commands.rs:665-670 declares PasteFrom(Clipboard) on SUPER+v and :126-131 derives CTRL+SHIFT+v from it; docs default-keys.md:19",
  },
  xterm: {
    selection: "primary",
    key: "shift+Insert",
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

/** 33628 (@cto 1957), 34961, 34568: subjects whose synchronized-output App/mux row is graded by its rendered hold. */
export function syncOutputRenderedSubject(
  subject: { kind: "term" | "lib" | "mux"; id: string; os: string; version?: string } | undefined,
): boolean {
  if (!subject || subject.version === undefined) return false
  if (subject.kind === "term" && subject.id === "wezterm") {
    if (subject.os === "linux") return SYNC_OUTPUT_RENDERED_WEZTERM_LINUX.has(subject.version)
    if (subject.os === "macos") return SYNC_OUTPUT_RENDERED_WEZTERM_MACOS.has(subject.version)
  }
  if (subject.kind === "mux" && subject.id === "screen" && subject.os === "linux") {
    return SYNC_OUTPUT_RENDERED_SCREEN_LINUX.has(subject.version)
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

async function runProbeBatchInRun(
  options: {
    ids?: string[]
    capture?: ProbeCapture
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
    }
    /** The subject owner's viewport route (34313); only the history rows read it, never the public input fixture. */
    viewportScroll?: ViewportScroll
    ownedTerminal?: OwnedTerminal
    /**
     * 34753: the response that asked for this run is gone. Checked between rows and never allowed to
     * become a row's own collector-error, so a cancelled collection stops instead of finishing a batch
     * nobody is reading; the caller's lease and trace owners still run their real cleanup paths.
     */
    signal?: AbortSignal
    /**
     * Fold 3's witness window (#34148): a second window the SAME run opened in the SAME app instance and
     * never writes to. Present only when the grant covers two windows; `read` asks that window the same
     * query the cell's own attribute uses. Absent means every window cell refuses by name — there is no
     * "assume window" path (@cto e6ae2880 condition 5).
     */
    witnessWindow?: {
      readonly app: string
      read(attribute: LedgerAttribute): Promise<string | undefined>
    }
    /**
     * An app a person opened normally (@cto 2026-11-13): the receipt that names it and the adapter the Mac run
     * path built from the receipt's own subject. This grants NOTHING beyond the three OSC 52 rows — it is never
     * OR'd into `authorizedToWrite` — and every probe it might cover has to pass a LIVE ancestry walk first.
     */
    ordinaryOpen?: {
      readonly receipt: OrdinaryOpenReceipt
      readonly clipboard: NonNullable<OwnedTerminal["clipboard"]>
      /** The bundle id the one Mac app registry names for the subject; without it the receipt binds to no app. */
      readonly expectedBundleId: string | undefined
      /** Overridable only so a test can drive the walk; production reads the real parent chain. */
      readonly readAncestry?: LiveAncestryReader
    }
    /** Sees every probe write before it is sent: an owned reader that must know what was drawn. */
    onWrite?: (text: string) => void
    captureRunId?: string
    out?: NodeJS.WriteStream
    geometryCorroboration?: GeometryCorroboration
    /** The target this run is measuring, from the measured side (the launched app), never read out
     * of the receipt. A receipt naming another target is refused before the first write (27874). */
    subject?: { kind: "term" | "lib" | "mux"; id: string; os: string; version?: string }
    /** Exact-version App declarations selected by the collector; only unresolved callbacks use them. */
    appDeclarations?: Readonly<Record<string, string>>
    draft?: Pick<RunDraft, "results"> & Partial<Pick<RunDraft, "subject">>
    onCheckpoint?: (batch: ProbeBatch) => void
    /**
     * The outer control a mux colour negative needs (#33041): the placed outer-terminal record the
     * launcher matched, or why there is none, plus the declared harness profile and mux config the
     * default-colour assumption rests on. Absent on a run that is not a mux run.
     */
    colourControl?: { outer: OuterColourControl; harnessProfile: string; muxConfig: string }
    qualifiedLigatureFont?: string
  } = {},
): Promise<ProbeBatch> {
  const out = options.out ?? process.stdout
  const { expected, selected } = selectAppProbes(options.ids)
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
  // Ordinary-open (@cto 2026-11-13): a person launched the app themselves and a receipt names the live process
  // chain that reached it. This is NOT ownership and never enters `authorizedToWrite`; it grants only the three
  // OSC 52 rows, and each of those still has to pass a LIVE ancestry walk at the moment it runs.
  const ordinaryOpen = options.ordinaryOpen
  // Never a pass when the registry names no bundle: the live walk refuses that case itself, so this wrapper
  // cannot turn a missing bundle id into admission (@cto 2026-11-13).
  const ordinaryOpenLiveRefusal = (): string | undefined => {
    if (!ordinaryOpen) return undefined
    const verdict = checkOrdinaryOpenLiveAncestry({
      receipt: ordinaryOpen.receipt,
      expectedBundleId: ordinaryOpen.expectedBundleId,
      probePid: process.pid,
      ...(ordinaryOpen.readAncestry && { reader: ordinaryOpen.readAncestry }),
    })
    return verdict.ok ? undefined : verdict.probeTodo
  }
  // Resolves when the live walk passes, rejects with the row's named refusal when it does not. Written without
  // `async` because the walk is synchronous: the promise is the contract the fixture takes, not a wrapper around
  // an await, and an async function with nothing to await hides that.
  const ordinaryOpenVerify = ordinaryOpen
    ? () => {
        const probeTodo = ordinaryOpenLiveRefusal()
        return probeTodo === undefined ? Promise.resolve() : Promise.reject(new OrdinaryOpenAncestryRefusal(probeTodo))
      }
    : undefined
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
  // Fold 3's witness readings, kept across cells: the witness is never written by this run, so a value
  // that changes between two cells is the spill, and the cell that just ran is the one that caused it.
  const witnessBefore = new Map<string, string>()
  for (const probe of selected) {
    // 34753: a closed client stops the batch here, before another row touches the terminal. The
    // AbortError travels to collectProbeRun's cancelled path, which records the draft loudly.
    options.signal?.throwIfAborted()
    if (sizeLeftBehind) {
      const pending = batch.results.find((result) => result.featureId === probe.id)
      if (!pending) throw new Error(`Native size stop ${probe.id} is outside initialized catalogue`)
      const attempt = { scope: "none" as const }
      pending.status = "probe-invalid"
      pending.attempt = attempt
      pending.reason = sizeLeftBehind
      pending.rawReplyRef = probe.id
      pending.tests = [
        { id: "geometry", status: "probe-invalid", attempt, reason: sizeLeftBehind, rawReplyRef: probe.id },
      ]
      batch.rawReplies[probe.id] = JSON.stringify({ writes: [], queries: [], events: [] })
      options.onCheckpoint?.(batch)
      continue
    }
    const queries: TTYQueryTrace[] = []
    const events: TTYTraceEvent[] = []
    const clipboardEvents: ClipboardTraceEvent[] = []
    const titleReads: Array<{ title: string } | { error: string }> = []
    const captures: Array<{ frame: ObservationFrame; trace: Record<string, unknown> }> = []
    let captureAttempted = false
    // 34606: an owned App reader may write only through its private writer (WezTerm OSC 7), leaving no write
    // event; its reading is still this row's recorded evidence, so the assertion must cite the row's trace.
    let appSemanticRead = false
    const needsOwnership = probe.termWrites !== "query" || probe.termNeedsDisposable === true
    // #34148 fold 2 & #34080: only disposable cells under a window-scoped basis need the restore ledger and
    // witness check. Non-disposable cells are already admitted by `authorizedToWrite` on owned windows, and the
    // process arm owns the whole instance and leaves it; gating non-disposable cells here would refuse them as
    // unlisted in `WINDOW_BASIS_PRE_SEED` (which is derived only for `termNeedsDisposable` cells).
    const windowBasis = probe.termNeedsDisposable === true && !disposable && processOwnerBasis?.scope === "window"
    const witness = windowBasis
      ? witnessAdmission({
          app: options.witnessWindow?.app ?? options.subject?.id,
          witness: options.witnessWindow !== undefined,
        })
      : undefined
    // Admission runs on EVERY row of an ordinary-open run, not only rows that need ownership, and the fixture
    // hand-out below keys on an explicit `admitted: true`. Otherwise a row that is not marked as needing ownership
    // would be handed the adapter unadmitted, and with no registry bundle id it would also skip the walk
    // (@cto 2026-11-13, fail-open path 1). A row the receipt does not admit is refused BY NAME, never silently.
    const ordinaryOpenGrant = ordinaryOpen
      ? (() => {
          const subject = options.subject
          if (!subject) {
            return {
              admitted: false as const,
              unprovable: true,
              refusal: "an ordinary-open receipt binds an app by name, and this run names no subject",
            }
          }
          const admission = ordinaryOpenAdmission({
            receipt: ordinaryOpen.receipt,
            probeId: probe.id,
            subject,
            measuredVersion: subject.version,
            expectedBundleId: ordinaryOpen.expectedBundleId,
          })
          // One shape for every refusal: the receipt's own gate returns `admit`, and handing that arm back
          // unmapped made `admitted` unreadable to both consumers below (root typecheck, 2026-11-13).
          if (!admission.admit) {
            return { admitted: false as const, refusal: admission.refusal, unprovable: admission.unprovable }
          }
          const liveRefusal = ordinaryOpenLiveRefusal()
          return liveRefusal === undefined
            ? { admitted: true as const }
            : { admitted: false as const, unprovable: true, refusal: liveRefusal }
        })()
      : undefined
    // A `window` footprint says how far a cell's effect reaches; it does not say the reach is provable.
    // The admission table decides that here, before any byte: a ruling exclusion (DECSTR, the cells with
    // no retained trace) or a write only the tokenizer can name refuses by name rather than being graded
    // on a restore nothing can read back (@cto 69ad9f37, 0.29.2 ruling point 2).
    const windowAdmission =
      windowBasis && basisScopeAdmits(processOwnerBasis.scope, probe.id) ? windowBasisAdmission(probe.id) : undefined
    const windowRefusal = windowAdmission?.admitted === false ? windowAdmission.reason : undefined
    const refusedBecause = !needsOwnership
      ? undefined
      : ordinaryOpen !== undefined && !authorizedToWrite
        ? ordinaryOpenGrant?.admitted === true
          ? undefined
          : (ordinaryOpenGrant?.refusal ?? "an ordinary-open receipt was not admitted for this row")
        : !authorizedToWrite
          ? "neither a verified owned terminal nor a verified disposable-ownership receipt was presented"
          : probe.termNeedsDisposable === true && !disposable && !processOwnerBasis
            ? "no verified disposable-ownership receipt was presented"
            : probe.termNeedsDisposable === true &&
                !disposable &&
                processOwnerBasis &&
                !basisScopeAdmits(processOwnerBasis.scope, probe.id)
              ? basisScopeRefusal(processOwnerBasis.scope, probe.id)
              : windowRefusal !== undefined
                ? windowRefusal
                : witness?.admitted === false
                  ? witness.refusal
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
    if (probe.termNeedsGeometry) {
      geometryCheck = { featureId: probe.id }
      geometryChecks.push(geometryCheck)
      const grant = ownsTerminal ? options.ownedTerminal?.geometryAtGrant : undefined
      if (grant?.status === "measured") {
        geometryStartedAt = new Date().toISOString()
        preGeometry = await readGeometry()
        geometryCheck.pre = preGeometry
      }
      const corroboration = options.geometryCorroboration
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
                : corroboration?.status === "agree" &&
                    (corroboration.rows !== preGeometry.rows || corroboration.cols !== preGeometry.cols)
                  ? `Pre-callback stty geometry ${preGeometry.rows}x${preGeometry.cols} differs from CSI 18t ${corroboration.rows}x${corroboration.cols}`
                  : undefined
      if (diagnostic === undefined && corroboration?.status === "conflict-rows-only") rowsOnlyConflict = true
      if (diagnostic) {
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
    let rowSentRis = false
    // The refusal paths below retain "this row sent no bytes" as a fact, so they read a counter the row's
    // own source feeds rather than asserting an empty list (@dev/11 peer on 34677).
    const rowWrites: string[] = []
    const probeSource = createTermProbeSource({
      onWrite(text) {
        rowWrites.push(text)
        rowSentRis ||= text.includes("\x1bc")
        options.onWrite?.(text)
      },
      probe,
      geometry: preGeometry?.status === "measured" ? preGeometry : undefined,
      utf8Decoding: readUtf8Decoding,
      captureGeometryRefusal,
    })
    // Fold 2's pre-pass: exactly the attributes this cell may touch, read before its first write. The
    // list is derived from the cell's own retained trace (scripts/generate-window-basis-table.ts), so a
    // class nobody reads for itself still has a pre-state, and one that does not come back is absent
    // from the ledger rather than assumed restored (@cto e6ae2880 conditions 1 and 3).
    const ledgerPreReads = new Map<string, string>()
    const preStateGaps = new Map<string, string>()
    if (windowAdmission?.admitted === true) {
      for (const attribute of windowAdmission.preSeed) {
        const key = attributeKey(attribute)
        if (options.witnessWindow) {
          // The witness baseline is taken immediately before THIS cell, so its verdict is about this
          // cell's effect and not about drift between earlier cells. A reading it cannot take is removed,
          // and the cell then ungrades by name instead of being graded against a reading nobody took
          // (@cto 34148 REVISE 2).
          const value = await options.witnessWindow.read(attribute)
          if (value === undefined) witnessBefore.delete(key)
          else witnessBefore.set(key, value)
        }
        const readback = readbackFor(attribute)
        if ("unprovable" in readback) continue
        const outcome = await probeSource.queryWithSentinelOutcome?.(readback.query, readback.pattern)
        const parsed = outcome?.reason === "reply" ? readback.read(outcome.raw) : null
        if (outcome !== undefined && parsed !== null) ledgerPreReads.set(key, outcome.raw)
        else {
          // Three different facts, and the fixer needs to be told which one: the terminal answered DA1 and
          // stayed silent on this query, nothing arrived before the wall, or what arrived could not be read
          // as this attribute's state.
          preStateGaps.set(
            key,
            outcome === undefined
              ? "the probe source recorded no outcome for the query"
              : outcome.reason === "sentinel"
                ? "the terminal answered the sentinel but not this query"
                : outcome.reason === "timeout"
                  ? "no reply arrived before the query's wall"
                  : "the reply could not be read as this attribute's state",
          )
        }
      }
    }
    // Two ways an admitted cell can still be unprovable, both decided HERE, before its first byte, so
    // neither ever becomes the run-fatal ledger refusal (@dev/brain d5b4517c6 review, @cto 06:41).
    // (1) No pre-read at all. The ledger's own fallback is consulted first, so a state the probe already
    // answered earlier in the run still counts and a cell the ledger COULD prove is not refused.
    // (2) A pre-read that differs from the value this cell's own cleanup writes: a probe resets to the
    // DEFAULT, not to the state it found, so a terminal already in the non-default state cannot be
    // restored by it.
    if (windowAdmission?.admitted === true) {
      const refusals = windowAdmission.preSeed
        .map((attribute) => {
          const key = attributeKey(attribute)
          const readback = readbackFor(attribute)
          if ("unprovable" in readback) return `${key} has no readback at all`
          const raw = ledgerPreReads.get(key) ?? priorReply(events, attribute, readback.pattern)
          if (raw === undefined) {
            const gap = preStateGaps.get(key) ?? "no earlier reply for this attribute was recorded"
            return `the terminal did not answer the pre-read for ${key} before this cell (${gap}), so the restore cannot be proven`
          }
          const value = readback.read(raw)
          if (value === null) {
            return `the reply for ${key} could not be read as its state, so the restore cannot be proven`
          }
          const target = windowAdmission.restoreTarget[key]
          if (target === undefined) return `${key} has no derived cleanup target, so the restore cannot be proven`
          // The target is the value just read: the ledger proves the post-read equals it (#39207, @cto 5034aa6f).
          if (target === RESTORE_TO_PRE_READ) return undefined
          return value === target
            ? undefined
            : `${key} is ${value} (already non-default) and this cell's cleanup writes ${target}`
        })
        .filter((entry): entry is string => entry !== undefined)
      if (refusals.length > 0) {
        const reason =
          `${probe.id} is not admitted on a window basis: this terminal cannot be restored by it — ` +
          `${refusals.join("; ")}. A cell is never graded on a restore it cannot prove.`
        batch.rawReplies[probe.id] = JSON.stringify({ writes: [], queries, events })
        const pending = batch.results.find((result) => result.featureId === probe.id)
        if (!pending) throw new Error(`Native prerequisite ${probe.id} is outside initialized catalogue`)
        pending.reason = reason
        pending.rawReplyRef = probe.id
        pending.tests = [
          { id: "prerequisite", status: "probe-todo", attempt: { scope: "none" }, reason, rawReplyRef: probe.id },
        ]
        options.onCheckpoint?.(batch)
        continue
      }
    }
    if (ownsTerminal) {
      // The verified owner knows which rows its reader observes. Other rows retain their original term
      // callbacks, including wrappers whose unavailable reading does not fall back.
      const semanticFeatures = options.ownedTerminal?.appSemanticStateFeatures
      const readAppSemanticState = options.ownedTerminal?.readAppSemanticState
      if (readAppSemanticState && (semanticFeatures === undefined || semanticFeatures.has(probe.id))) {
        probeSource.readAppSemanticState = (featureId, write) => {
          appSemanticRead = true
          return readAppSemanticState(featureId, write, (captured) => recordReaderCapture(featureId, captured))
        }
      }
      const read = options.ownedTerminal?.getScrollback
      if (read) probeSource.getScrollback = () => withTTYOperation(read, out, verify)
      const reset = options.ownedTerminal?.resetScrollback
      if (reset) probeSource.resetScrollback = () => withTTYOperation(reset, out, verify)
      // The collector's measured absence of a pane read has to reach the rows through THIS handoff, not only
      // through the OwnedTerminal record: without this copy every history row fell back to its screenshot arm
      // and declared nothing (0/12 in the peer's faithful replay, @dev/3 REVISE at b48438b96).
      const unavailableReason = options.ownedTerminal?.scrollbackUnavailable
      const unobservedEditorOsc720 = isEditorOsc720ObserverGap(probe.id, unavailableReason, options.subject)
      if (unavailableReason && !unobservedEditorOsc720) probeSource.scrollbackUnavailable = unavailableReason
      // The arm's own missing prerequisite, kept distinct from the declaration above: the rows say what this
      // run could not reach instead of quietly using the screenshot path (8c084f05, A0).
      const probeTodoReason =
        options.ownedTerminal?.scrollbackProbeTodo ??
        (unobservedEditorOsc720 ? "This run has no owned viewport observer for OSC 720" : undefined)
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
    // #44175 B6: the tmux pane's own stored OSC 9;4 progress, read through the mux this run verified. Only a
    // multiplexer subject installs it; an app that happens to run inside tmux keeps its own app row.
    const readMuxProgress = ownsTerminal ? options.ownedTerminal?.readMuxProgress : undefined
    if (readMuxProgress && options.subject?.kind === "mux" && subjectMux === "tmux") {
      probeSource.readMuxProgress = () => withTTYOperation(readMuxProgress, out, verify)
    }
    const readTitle = ownsTerminal ? options.ownedTerminal?.readTitle : undefined
    if (readTitle) {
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
      if (probe.id === "extensions.osc7-cwd" && titleAbsenceDecides(options.subject)) {
        probeSource.readTitleAbsenceDecides = true
      }
    }
    if (captureGeometry) probeSource.captureGeometry = captureGeometry
    if (probe.id === "extensions.font-ligatures" && ownsTerminal && options.qualifiedLigatureFont) {
      Object.assign(probeSource, { qualifiedLigatureFont: options.qualifiedLigatureFont })
    }
    if (probe.id === "modes.synchronized-output" && ownsTerminal && (
      syncOutputRenderedSubject(options.subject) ||
      (options.subject?.kind === "term" && options.capture && options.captureKind !== "text-cells")
    )) {
      probeSource.syncOutputRenderedHold = true
    }
    // 33204: the held-window arm's bar, from the run subject's audited-build data. Data, not a branch: an
    // unaudited build declares nothing and keeps the reply criterion's open reason.
    if (probe.id === "modes.synchronized-output" && ownsTerminal) {
      const declaredFlushMs = declaredAlacrittySyncOutputFlushMs(options.subject)
      if (declaredFlushMs !== undefined) probeSource.syncOutputFlushMs = declaredFlushMs
    }
    if (ownsTerminal && promptMarkBoundaryRendering(options.subject)) {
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
      (options.subject.id === "tmux" || options.subject.id === "screen") &&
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
    const isDirectDarwinApp =
      clipboard?.pasteboard === "darwin" &&
      options.subject?.kind === "term" &&
      options.subject.os === "macos" &&
      clipboard.pasteboardApp === options.subject.id &&
      !clipboard.muxAttachmentProof
    if (
      clipboard &&
      verify &&
      (clipboard.profile !== "default" ||
        (isDirectLinuxApp && probe.id === "extensions.osc52-write") ||
        (directLinuxPasteRoute && probe.id === "extensions.clipboard-paste") ||
        (isDirectDarwinApp &&
          (probe.id === "extensions.osc52-write" ||
            probe.id === "extensions.osc52-read" ||
            probe.id === "extensions.osc52-clipboard")) ||
        (isVerifiedLinuxMux &&
          (probe.id === "extensions.clipboard-paste" ||
            probe.id === "modes.bracketed-paste" ||
            probe.id === "extensions.osc52-write" ||
            probe.id === "extensions.osc52-read" ||
            probe.id === "extensions.osc52-clipboard")))
    ) {
      // #33058: Screen answers no 2004 mode report, so bracketed paste is decided by the same disposable
      // paste read as clipboard-paste (@cto d0e1a960).
      const allowDisposablePasteSetup =
        (probe.id === "extensions.clipboard-paste" || probe.id === "modes.bracketed-paste") &&
        isVerifiedLinuxMux &&
        options.subject?.id === "screen"
      // A paste route only where it is reviewed: the direct App's own, or Kitty's for a mux, whose outer the
      // owned launch refuses to be anything but Kitty (linux-container-run.sh "Owned Linux mux outer must be Kitty").
      const pasteRoute =
        !PASTE_PROBE_IDS.has(probe.id) || clipboard.pasteboard === "darwin"
          ? undefined
          : isVerifiedLinuxMux
            ? LINUX_PASTE_ROUTES.kitty
            : LINUX_PASTE_ROUTES[options.subject?.id ?? ""]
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
    } else if (ordinaryOpen && ordinaryOpenVerify && ordinaryOpenGrant?.admitted === true) {
      // @cto 2026-11-13: this adapter was built by the collector's Mac run path from the receipt's own subject, and
      // the gate only admits it. The live ancestry walk in `ordinaryOpenVerify` repeats on every fixture use.
      const ordinaryOpenClipboard = ordinaryOpen.clipboard
      probeSource.withClipboardFixture = async (work) => {
        try {
          return await ordinaryOpenClipboard.withClipboardFixture(
            (fixture) => work(fixture),
            (event) => clipboardEvents.push(event),
            ordinaryOpenVerify,
          )
        } catch (error) {
          // A walk that passed at the gate and fails inside the fixture keeps the row's named probe-todo wording
          // (@dev/16 19:42 item 3); any other adapter failure still propagates as itself.
          if (!(error instanceof OrdinaryOpenAncestryRefusal)) throw error
          return {
            pass: false,
            note: error.message,
            tests: [{ id: "prerequisite", status: "probe-todo" as const, reason: error.message }],
          }
        }
      }
    } else if (clipboard && verify) {
      // #31741: the run HAS a pasteboard, so the row must not be told it has no fixture — that reason
      // named a thing the same artifact records as present. Say what the gate actually found instead.
      probeSource.clipboardFixtureRefusal = clipboardGateRefusal(clipboard, options.subject)
    }
    if (options.subject?.os === "macos" || options.subject?.os === "linux") {
      // #31741 item 4: the row names the mechanism this platform's owned route drives — CGEvent on a
      // Mac (darwin-input.ts), XTEST on X11 — never the other platform's name.
      probeSource.inputMechanism = options.subject.os === "macos" ? "CGEvent" : "XTEST"
    }
    if (options.input) {
      const input = options.input
      const injectMove = input.injectMove?.bind(input)
      const injectDrag = input.injectDrag?.bind(input)
      const focusRoundTrip = input.focusRoundTrip?.bind(input)
      const resizeWindow = input.resizeWindow?.bind(input)
      probeSource.input = {
        injectKey: (keys) => withTTYOperation(() => input.injectKey(keys), out, verify),
        injectClick: (button, position) => withTTYOperation(() => input.injectClick(button, position), out, verify),
        ...(injectMove && {
          injectMove: (x: number, y: number) => withTTYOperation(() => injectMove(x, y), out, verify),
        }),
        ...(injectDrag && { injectDrag: (button: 1) => withTTYOperation(() => injectDrag(button), out, verify) }),
        ...(focusRoundTrip && {
          focusRoundTrip: (work?: (readFocus: () => Promise<string>) => Promise<void>) =>
            withTTYOperation(() => focusRoundTrip(work), out, verify),
        }),
        ...(resizeWindow && {
          resizeWindow: (width: number, height: number) =>
            withTTYOperation(() => resizeWindow(width, height, probe.id), out, verify),
        }),
      }
    }
    if (options.viewportScroll) {
      // 34313: the owner's viewport route reaches the four history rows through THIS handoff, each press under
      // the same TTY lease as every input action; the public input fixture stays absent on this arm.
      const viewport = options.viewportScroll
      const returnToBottom = viewport.returnToBottom?.bind(viewport)
      // adoptHold writes nothing and only marks the route's own state, so it takes no TTY lease (34680).
      const adoptHold = viewport.adoptHold?.bind(viewport)
      probeSource.viewportScroll = {
        route: viewport.route,
        press: (step) => withTTYOperation(() => viewport.press(step), out, verify),
        ...(returnToBottom && { returnToBottom: () => withTTYOperation(returnToBottom, out, verify) }),
        ...(adoptHold && { adoptHold }),
      }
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
        let terminalSideControl: { nonce: string; id: number; latencyMs: number } | undefined
        let terminalSideControlRefusal: string | undefined
        // The control goes to the bus named in the TERMINAL's own environment, in memory, not to the
        // collector's: an explicit address overrides the environment's, so using ours would prove only that
        // the recorder's bus accepts us (peer review, @dev/8 14:30Z).
        const terminalAddress = measured?.environment?.DBUS_SESSION_BUS_ADDRESS
        if (measured?.environment !== undefined && terminalAddress !== undefined && terminalAddress !== "") {
          try {
            terminalSideControl = await sendTerminalSideControl({
              address: terminalAddress,
              recordPath: observer.receipt.recordPath,
              environment: measured.environment,
              deadlineMs: 1000,
            })
          } catch (controlError) {
            terminalSideControlRefusal = (controlError as Error).message
          }
        } else {
          terminalSideControlRefusal = terminalBus.reason
        }
        const result = await work({
          control: observer.control,
          recordPath: observer.receipt.recordPath,
          deadlineMs: 1000,
          terminalBus,
          ...(terminalSideControl === undefined ? {} : { terminalSideControl }),
          ...(terminalSideControlRefusal === undefined ? {} : { terminalSideControlRefusal }),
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
    // route stays that route's own result; neither ever falls back to the other. Only Terminal.app on macOS
    // takes it (@cto 34940-text-claims-40-go): other apps with a text recipe keep their run-wide route.
    const textRoute =
      options.captureKind !== "text-cells" &&
      options.textCellsCapture !== undefined &&
      options.subject?.kind === "term" &&
      options.subject.id === "terminal-app" &&
      options.subject.os === "macos" &&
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
        ((imageSubject.id === "xterm" && (imageSubject.version === "411" || imageSubject.version === "412")) ||
          // 34932, #38127: exact audited WezTerm Linux builds live in wezterm-linux-reviewed.ts.
          (imageSubject.id === "wezterm" &&
            imageSubject.version !== undefined &&
            WEZTERM_LINUX_POINTER_IMAGE_VERSIONS.has(imageSubject.version)) ||
          (imageSubject.id === "ghostty" && imageSubject.version === "1.4.0") ||
          (imageSubject.id === "alacritty" && imageSubject.version === "0.17.0")))
    let onCaptureAttempted: ((captureKind: "pixels" | "text-cells") => void) | undefined
    const captureEligible =
      pointerImageEligible && captureAdapterEligible(probe, attemptCaptureKind, captureGeometryRefusal)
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
      }
    }
    if (options.prepareCapture && !capturePrepared) {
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
      const callback = probe.term
      // #30932 AC1/AC3 + #30933: record the complete ordered TermProbeSource call log for every executed probe,
      // discard the live return value, and derive the row's domain result strictly from offline replay of the
      // canonical log. The inner TTY trace still projects all legacy transport events (queries, writes, events).
      const sourceLog = createCallLog()
      const sourceSession = withCallLog(probeSource, { mode: "record", log: sourceLog })
      let result: ProbeCallbackResult | undefined
      let liveCompleted = false
      let serializedCallLog: string | undefined
      let probeWallExceeded = false
      /** Set when the wall could not return a held viewport; thrown outside the per-probe catch (34645). */
      let viewportNotSettled: ViewportReturnRefused | undefined
      try {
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
        } else throw error
      } finally {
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
      }
      // Outside the per-probe catch, like the window-basis refusal below: the run stops here, with this row's
      // evidence retained, and nothing after it is graded on a window that may still be held.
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
        result = JSON.parse(JSON.stringify(replayedValue)) as ProbeCallbackResult
      }
      if (result === undefined) {
        throw new Error(`No replay or harness result produced for ${probe.id}`)
      }
      if (windowBasis) {
        // Fold 2's verdict: every attribute this cell's own writes touched is read back now and compared
        // with the state before its first write. A refusal is thrown OUTSIDE the per-probe catch, so the
        // run stops with the diff retained and nothing after it is graded (@cto e6ae2880 conditions 1, 3, 4).
        const writes = events.filter((event) => event.kind === "write").map((event) => event.sequence)
        // The pre-seed is classification context only: a union entry (OSC 7110, DECSTR) may name an attribute
        // admission already pre-read before this run's own write touches it (#39207).
        const context = windowAdmission?.admitted === true ? windowAdmission.preSeed : []
        const { attributes, unclassified } = touchedAttributes(writes, context)
        const reads = new Map<string, AttributeReads>()
        for (const attribute of attributes) {
          const key = attributeKey(attribute)
          const readback = readbackFor(attribute)
          if ("unprovable" in readback) continue
          const before = ledgerPreReads.get(key) ?? priorReply(events, attribute, readback.pattern)
          const outcome = await probeSource.queryWithSentinelOutcome?.(readback.query, readback.pattern)
          reads.set(key, {
            ...(before === undefined ? {} : { before }),
            ...(outcome?.reason === "reply" ? { after: outcome.raw } : {}),
          })
        }
        const omega = ledgerOmega({ writes, reads, context })
        batch.rawReplies[`${probe.id}.ledger`] = JSON.stringify({
          basis: "window",
          touched: omega.touched,
          unclassified,
          reads: Object.fromEntries(
            [...reads].map(([key, value]) => [key, { before: value.before ?? null, after: value.after ?? null }]),
          ),
          omega,
        })
        // The restore ledger is run-fatal FIRST: a state that may be left behind must not be graded,
        // nor may the next cell run against it (@cto 34148 REVISE blocking 1).
        if (omega.status === "refused") throw new MutationRestoreRefused(probe.id, omega)
        if (options.witnessWindow && witness?.admitted === true) {
          // Fold 3: the witness is never written by this run, so any change in it is this cell's spill.
          const witnessReads: Record<string, { before: string | null; after: string | null }> = {}
          let ungraded: string | undefined
          for (const attribute of attributes) {
            const key = attributeKey(attribute)
            const before = witnessBefore.get(key)
            const after = await options.witnessWindow.read(attribute)
            const verdict = spilloverVerdict({ attribute, before, after })
            witnessReads[key] = { before: before ?? null, after: after ?? null }
            // A spill is run-fatal: the declaration is wrong and the app instance has changed.
            if (verdict.status === "spilled") {
              batch.rawReplies[`${probe.id}.spillover`] = JSON.stringify({ reads: witnessReads, verdict })
              throw new SpilloverRefused(probe.id, verdict)
            }
            // No reading before this cell is NOT a spill and not a pass: the restore is proved, so the
            // cell is ungraded by name and the reading it did get seeds later cells (@cto REVISE 2).
            if (verdict.status === "refused") {
              ungraded ??= verdict.reason
              if (after !== undefined) witnessBefore.set(key, after)
              continue
            }
            if (after === undefined) throw new Error(`witness unchanged verdict for ${key} carried no reading`)
            witnessBefore.set(key, after)
          }
          batch.rawReplies[`${probe.id}.spillover`] = JSON.stringify({
            reads: witnessReads,
            verdict: ungraded === undefined ? "unchanged" : { status: "refused", reason: ungraded },
          })
          // The restore is proved, so nothing was leaked; the reach is unmeasured. That is coverage,
          // not a run failure: record the cell as PROBE TODO naming the missing reading (@cto REVISE 2).
          if (ungraded !== undefined) {
            result = {
              pass: false,
              notTested: { reason: "no-semantic-observable", noObservable: ungraded },
              ...(result.response === undefined ? {} : { response: result.response }),
            }
          }
        }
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
      // Preserve its failed controls as a named reader gap; never substitute the outer window.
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
      const declaration = options.appDeclarations?.[probe.id]
      const onlyTodoTests = !result.tests?.some((test) => test.status !== "probe-todo")
      const unresolved = result.notTested
        ? result.notTested.reason === "no-semantic-observable" &&
          result.notTested.noObservable.trim().length > 0 &&
          onlyTodoTests
        : Boolean(result.tests?.length) && onlyTodoTests
      if (declaration && claimsMeasurement(result)) {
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
        if (claimsMeasurement(result)) {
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
        if (resized) {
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
        const host = captures.map((capture) => capturedConsoleHost(capture.trace)).find((value) => value !== undefined)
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
          ...(resized
            ? {
                outcome: "inconclusive" as const,
                reason: "insufficient-evidence" as const,
                note: `${(result.observation.note ?? result.note) ? `${result.observation.note ?? result.note}; ` : ""}Measured geometry changed or became unavailable after ${probe.id} (resized)`,
              }
            : {}),
          ...(rawReplyRef ? { rawReplyRef } : {}),
        })
        for (const { witness, ...assertion } of result.assertions ?? []) {
          batch.assertions.push({
            featureId: probe.id,
            ...assertion,
            // A resized row is re-labelled resized-capture, so a branch's witness no longer stands for it (#33054).
            ...(resized
              ? { note: `${assertion.note ? `${assertion.note}; ` : ""}Geometry resized during probe` }
              : witness === undefined
                ? {}
                : { witness }),
            ...(rawReplyRef ? { rawReplyRef } : {}),
          })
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
      const name = error instanceof Error ? error.name : "Error"
      // #34148 fold 2 and fold 3: a restore that cannot be proved, and a cell that changed the app
      // instance, both leave state behind. Grading the next cell against it would launder that state
      // into that cell's result, so both stop the RUN here rather than becoming this cell's
      // collector-error (@cto 34148 REVISE blocking 1). Their `.ledger` / `.spillover` record is
      // written before the throw, so the failure draft keeps the diff.
      // 34645: a held viewport the wall could not prove back at the bottom leaves state behind the same way.
      if (name === "MutationRestoreRefused" || name === "SpilloverRefused" || name === "ViewportReturnRefused") {
        throw error
      }
      const rawMessage = error instanceof Error ? error.message : String(error)
      // #37678 (@cto 564eb98e condition 3): default-config iTerm2 3.7+ gates OSC 1337 inline images behind
      // a modal confirmation sheet ("Allow Terminal-Initiated Display?") that dims the window over the grid
      // (evidence: codimac run 5ed559c9 diag/last.png). Name the prompt as the cause beside the pixel symptom.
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
      const errorAssertionType =
        name === "UndeclaredTerminalGeometry" ||
        name === "FrameUnavailable" ||
        name === "CaptureHoldUnresolved" ||
        name === "SentinelFrameMoved"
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
                },
              }
            : {}),
        }
      }
    } finally {
      const observation = batch.observations.find((entry) => entry.featureId === probe.id)
      if (probe.termNeedsDisposable && !disposable && processOwnerBasis && observation) {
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
        ...(activeWallBudget.source !== "declared" ? { wallBudget: activeWallBudget } : {}),
        ...(callbackEvidence !== undefined ? { evidence: callbackEvidence } : {}),
      })
      if (probe.id === "device.primary-da" || probe.id === "device.secondary-da" || probe.id === "device.xtversion") {
        const queriedRaw = queries.map((item) => item.raw).join("")
        const emittedNotTested = batch.notTested.some((entry) => entry.featureId === probe.id)
        batch.rawReplies[probe.id] = emittedNotTested && queriedRaw.length === 0 ? trace : queriedRaw
        batch.rawReplies[`${probe.id}.trace`] = trace
      } else {
        batch.rawReplies[probe.id] = trace
      }
      const index = batch.results.findIndex((result) => result.featureId === probe.id)
      if (index < 0) throw new Error(`Native callback ${probe.id} is outside the initialized catalogue`)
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
        ...(wallFired ? { harnessOutcome: "probe-exceeded" as const } : {}),
      }
      const recorded = recordExecutedProbe(recordInput)
      const commands =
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
      if (commands) batch.rawReplies[`${probe.id}.outerCommands`] = JSON.stringify(commands)
      // Completed command evidence resolves the mux ambiguity, while the existing
      // visual finalizer must still validate this probe's own captured frame first.
      const visualInput =
        commands?.status === "measured" ? { ...recorded, criterionBranch: "sgr-attribute-outer-command" } : recorded
      // 34675 (@cto go-r2-1341 amendment 2): a pixel run hands the finalizer this row's recorded refusal; its
      // missing-paint arm then raises the named FrameUnavailable diagnostic HERE, after the callback catch, so it
      // is caught at this boundary and recorded through the same recorder as the callback's own diagnostics.
      // Any other error keeps propagating, so a fatal custody failure is never swallowed or replaced.
      const finalizerRefusal = attemptCaptureKind === "text-cells" ? undefined : probeSource.captureGeometryRefusal
      let finalized = recorded
      if (subject?.kind === "term" || subject?.kind === "mux") {
        try {
          finalized = finalizeVisualResult(
            visualInput,
            subject,
            captures.map(({ frame }) => frame),
            finalizerRefusal,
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
        sizeLeftBehind = `modes.deccolm left the terminal at ${geometryCheck.post.rows}x${geometryCheck.post.cols}; it started at ${geometryCheck.pre.rows}x${geometryCheck.pre.cols}`
      }
      // Do not reinterpret the resetting row's captures or mutate a source already handed to it.
      // The next row must prepare again, even if this attempt previously refused calibration.
      if (rowSentRis && options.prepareCapture) {
        capturePrepared = false
        captureGeometry = undefined
        captureGeometryRefusal = undefined
        activeCalibrationId = undefined
      }
      options.onCheckpoint?.(batch)
    }
  }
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
  applyUnreachedSteps(batch)
  return batch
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
