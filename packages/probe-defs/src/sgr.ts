import { sourceNow } from "./source-clock.ts"
import { TRACED_COMMANDS, withConsoleFacts } from "./console-facts.ts"
import { MUX_OUTER_REVERSE_VIDEO_ROW, MUX_OUTER_UNDERLINE_COLOUR_ROWS, withMuxOuterRows } from "./mux-outer-rows.ts"
import { throughTmux } from "./tmux-client.ts"
import type {
  CaptureCells,
  MuxOuterImageContext,
  ObservationFrame,
  ProbeDefinition,
  ProbeCallbackResult,
  TermProbeSource,
  LibProbeSource,
  ProbeResult,
  ProbeSubject,
  NotTestedCoverageResult,
} from "./types.ts"
import { frameDigests } from "./types.ts"
import {
  parserStateResult,
  replyFailure,
  reviewResult,
  HEADLESS_OBSERVABLE_REVIEW,
  notTestedResult,
  NO_SAME_PATH_CONTROL,
  sameRgb,
  sgrProbe,
  sgrCaptureFrames,
  sgrCaptureTooSmall,
  sgrPlainFixtureTooSmall,
  sgrReadbackDecision,
  sgrColourEncoding,
  type SgrCaptureFixture,
  type SgrReadback,
  probe,
  finalizeProbeResult,
  declaredUntestableResult,
  withUnhandledSgrReport,
} from "./helpers.ts"
import { decidedOn } from "./deciding-calls.ts"
import { BLINK_CLASS_MAX_PERIOD_MS, BLINK_CLASS_MIN_PERIOD_MS, uncoveredBlinkPeriod } from "./blink-coverage.ts"
import { kittyWait } from "./kitty-capture.ts"
import { captureRegionCallbackResult, cropPositionRefusal } from "./region-readback.ts"
import { RESET_FAMILY_CAPTURE } from "./reset-family-capture.ts"
import { evidenceRuntimeIdentity } from "./runtime-identity.ts"
import {
  COLOUR_CAPTURE,
  COLOUR_UMBRELLAS,
  UNDERLINE_INDEXED_BRANCH,
  UNDERLINE_RGB_BRANCH,
  UNDERLINE_INDEXED_PHASES,
  colourCaptureCallbackResult,
  underlineColourIndexedCaptureResult,
  underlineColourRgbCaptureResult,
} from "./sgr-colour-capture.ts"
import { raiseRefusedCapture, refusedCaptureError } from "./refused-capture.ts"
import {
  attributePixelCapture,
  boldPixels,
  faintPixels,
  hiddenPixels,
  inversePixels,
  italicPixels,
  overlinePixels,
  strikethroughPixels,
  underlineCurlyPixels,
  underlineDashedPixels,
  underlineDottedPixels,
  underlineDoublePixels,
  underlineSinglePixels,
} from "./sgr-attribute-pixels.ts"

const requestedUnderlineColor = { r: 255, g: 0, b: 128 }

/**
 * Blink is temporal, and the witness decides on the samples it ACHIEVED, never on the interval it
 * requested (#33117): one window shot per sample costs 265-493 ms on measured hosts, so a series
 * sampled slower than a blink period aliases a return into a one-way change. The negative gate
 * therefore speaks only about achieved frames: at least BLINK_MIN_FRAMES styled frames spanning
 * at least BLINK_MIN_SPAN_MS of their own capturedAt, whose times see a return of every blink in a
 * declared class (#34549, @cto coverage criterion ruling): a 50%-duty blink with any period from
 * 600 to 3000 ms at any phase, checked exactly in blink-coverage.ts. Coverage replaces the former
 * 545 ms gap ceiling, which neither established it (samples phase-locked to a period read one state
 * however close together) nor was needed for it (jittered runs with larger gaps cover the class).
 * A negative rules out that class, not every blink rate or duty. The requested schedule — jittered
 * offsets near 500 ms apart out to about 7500 ms — covers the class with margin, and the loop waits
 * for each offset, so the achieved span is never shorter than the requested one on any host.
 * Earlier-return remains the first positive route at any achieved rate. Focus-qualified fade also
 * decides support.
 */
const BLINK_MIN_FRAMES = 12
const BLINK_MIN_SPAN_MS = 6000
// Irregular requested gaps, never a fixed interval, so the schedule cannot phase-lock to a blink
// period the way a fixed interval can; they sum to the requested 7500 ms span. Every one is at most
// 510 ms, keeping 35 ms of the gate ceiling free: the settle-0 study observed achieved gaps up to
// 30 ms above their request, a gap delta that folds in capture lag and backlog rather than measuring
// either, and the earlier 538 ms maximum left only 7.45 ms.
const BLINK_GAPS_MS = [470, 510, 478, 510, 483, 509, 486, 510, 492, 508, 510, 509, 510, 507, 508] as const
const BLINK_SAMPLE_OFFSETS_MS: number[] = [0]
let blinkOffsetMs = 0
for (const gap of BLINK_GAPS_MS) {
  blinkOffsetMs += gap
  BLINK_SAMPLE_OFFSETS_MS.push(blinkOffsetMs)
}

/** Whether some styled value comes back after a different one (A,B,A in order): a settle only ever goes one way. */
function returnsToEarlierValue(values: readonly string[]): boolean {
  return values.some((value, index) =>
    values
      .slice(index + 1)
      .some((later, offset) => later !== value && values.slice(index + offset + 2).includes(value)),
  )
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 ? upper : Math.round(((sorted[middle - 1] ?? upper) + upper) / 2)
}

/** What one blink series achieved, recorded with every verdict so a reader can re-derive it. */
export interface BlinkWitness {
  frames: number
  spanMs: number
  gapMinMs?: number
  gapMedianMs?: number
  gapMaxMs?: number
  transitions: number
  halfPeriodMs?: number
  /** A 50%-duty period of the declared class these capture times leave unseen at some phase (blink-coverage.ts). */
  uncoveredPeriodMs?: number
  /** When both start and end times of each capture are recorded (#34529), any period missed by the start times. */
  uncoveredStartPeriodMs?: number
  /** When both start and end times of each capture are recorded (#34529), any period missed by the end times. */
  uncoveredEndPeriodMs?: number
}

export type BlinkSeriesVerdict =
  | { kind: "supported"; witness: BlinkWitness }
  | { kind: "negative-decidable"; witness: BlinkWitness }
  | {
      kind: "open"
      reason: "control-moved" | "fade-focus" | "capture-too-slow" | "phase-uncovered" | "changed-without-return"
      witness: BlinkWitness
    }

/**
 * The blink rule over one achieved series, in ruling order (#33117, @cto GO): a moved plain
 * control vetoes; a styled digest returning after a different one decides Supported at any rate;
 * a focus-qualified fade decides Supported; only inside the achieved-frames gate may at most one
 * change followed by stillness speak as a negative at all, and below the gate the series stays
 * open as capture too slow to decide blink. Inside the gate, capture times that would miss some
 * blink of the declared class stay open as phase not covered. Live qualifications that are not in the series
 * (input age, handled repaint) remain the caller's, after a negative-decidable verdict.
 * Exported for the stored-series replay tests, which cannot re-run a live capture schedule.
 */
export function blinkSeriesDecision(input: {
  styled: readonly string[]
  plain: readonly string[]
  /** End time of each capture (after screencapture). */
  capturedAt: readonly number[]
  /** Optional start time of each capture (before screencapture, #34529). When present, a negative needs coverage on BOTH. */
  captureStartedAt?: readonly number[]
  focusQualified: boolean
}): BlinkSeriesVerdict {
  const { styled, plain, capturedAt, captureStartedAt, focusQualified } = input
  const gaps: number[] = []
  const transitionAt: number[] = []
  for (let index = 1; index < capturedAt.length; index++) {
    const before = capturedAt[index - 1]
    const after = capturedAt[index]
    if (before === undefined || after === undefined) continue
    gaps.push(after - before)
    if (styled[index] !== styled[index - 1]) transitionAt.push(before + Math.round((after - before) / 2))
  }
  const firstCapturedAt = capturedAt[0]
  const lastCapturedAt = capturedAt.at(-1)
  const transitionGaps: number[] = []
  for (let index = 1; index < transitionAt.length; index++) {
    const before = transitionAt[index - 1]
    const after = transitionAt[index]
    if (before !== undefined && after !== undefined) transitionGaps.push(after - before)
  }
  const witness: BlinkWitness = {
    frames: styled.length,
    spanMs: firstCapturedAt !== undefined && lastCapturedAt !== undefined ? lastCapturedAt - firstCapturedAt : 0,
    ...(gaps.length > 0 ? { gapMinMs: Math.min(...gaps), gapMedianMs: median(gaps), gapMaxMs: Math.max(...gaps) } : {}),
    transitions: transitionAt.length,
    ...(transitionGaps.length > 0 ? { halfPeriodMs: median(transitionGaps) } : {}),
  }
  if (new Set(plain).size > 1) return { kind: "open", reason: "control-moved", witness }
  if (returnsToEarlierValue(styled)) return { kind: "supported", witness }
  const fade = new Set(styled).size >= 3 && styled.at(-1) !== styled.at(-2)
  if (fade) {
    return focusQualified ? { kind: "supported", witness } : { kind: "open", reason: "fade-focus", witness }
  }
  const startFirst = captureStartedAt?.[0]
  const startLast = captureStartedAt?.at(-1)
  const startSpanMs =
    captureStartedAt === undefined
      ? undefined
      : captureStartedAt.length === styled.length && startFirst !== undefined && startLast !== undefined
        ? startLast - startFirst
        : -1
  if (
    styled.length < BLINK_MIN_FRAMES ||
    witness.spanMs < BLINK_MIN_SPAN_MS ||
    (startSpanMs !== undefined && startSpanMs < BLINK_MIN_SPAN_MS)
  ) {
    return { kind: "open", reason: "capture-too-slow", witness }
  }
  // A bounded gap does not establish phase coverage: samples whose phases lock to a period see one state
  // throughout (#34549). A negative needs every member of the declared class to show a return.
  // When both start and end times of each capture are recorded (#34529, @cpo/term 994b9426), the picture
  // may have been taken anywhere inside [captureStartedAt, capturedAt], so coverage must hold on BOTH.
  const uncoveredEnd = uncoveredBlinkPeriod(capturedAt)
  const uncoveredStart = captureStartedAt !== undefined ? uncoveredBlinkPeriod(captureStartedAt) : undefined
  if (uncoveredEnd !== undefined || uncoveredStart !== undefined) {
    const firstUncovered = uncoveredEnd ?? uncoveredStart!
    return {
      kind: "open",
      reason: "phase-uncovered",
      witness: {
        ...witness,
        uncoveredPeriodMs: Math.round(firstUncovered * 1000) / 1000,
        ...(uncoveredStart !== undefined ? { uncoveredStartPeriodMs: Math.round(uncoveredStart * 1000) / 1000 } : {}),
        ...(uncoveredEnd !== undefined ? { uncoveredEndPeriodMs: Math.round(uncoveredEnd * 1000) / 1000 } : {}),
      },
    }
  }
  if (transitionAt.length <= 1) return { kind: "negative-decidable", witness }
  return { kind: "open", reason: "changed-without-return", witness }
}

/**
 * Plain row 1 stays fixed beside styled row 3, cropped from the same shot. A return or qualified
 * fade proves blink at any achieved rate. A decidable negative additionally needs same-row focus,
 * fresh literal input and a changed handled repaint on row 2; the subject-aware finalizer keeps
 * mux negatives pending.
 */
async function blinkCapture(
  ctx: TermProbeSource,
  fixture: SgrCaptureFixture,
): Promise<ProbeCallbackResult & { effectSeen?: boolean }> {
  const capture = ctx.capture
  if (!capture) throw new Error("sgr.blink: SGR pixel capture requires a capture callback")
  const { sequence, sample, row, col } = fixture
  const styledCells = { top: row, left: col, bottom: row, right: col + sample.length - 1 }
  const plainCells = { top: 1, left: col, bottom: 1, right: col + sample.length - 1 }
  const paintCells = { top: 2, left: col, bottom: 2, right: col + sample.length - 1 }
  const geometry = ctx.captureGeometry?.geometry
  const scheduled = ctx.captureDuringSettle && !ctx.mux && !ctx.insideMultiplexer
  const shoot = (
    role: "control" | "target",
    label: string,
    cells: CaptureCells,
    controlCells?: CaptureCells,
    keepClear?: readonly CaptureCells[],
  ) =>
    capture(
      geometry
        ? {
            role,
            label,
            cells,
            // Only the timed pair has its own schedule. Static text and the separate
            // repaint control keep their normal settle. Grade the actual frame times.
            ...(scheduled && role === "target" && controlCells && { settleMs: 0 }),
            ...(controlCells ? { controlCells } : {}),
            ...(keepClear !== undefined && keepClear.length > 0 ? { keepClear } : {}),
            pixelGeometry: geometry,
          }
        : { role, label },
    )
  // The plain line beside the styled text, cropped from the SAME shot: one window capture per
  // sample carries both regions, so control and target are simultaneous (#33117). A frame whose
  // arm returned no same-shot control digest yields no plain frame, and the digest check below
  // names that absence instead of falling back to a second, later shot.
  const plainFrameOf = (frame: ObservationFrame, label: string): ObservationFrame | undefined => {
    if (frame.kind === "text-cells" || frame.controlRegionDigest === undefined) return undefined
    const { controlRegionDigest, controlRegionRectangle, regionRectangle: _styledRectangle, ...rest } = frame
    return {
      ...rest,
      role: "control",
      label,
      regionDigest: controlRegionDigest,
      ...(controlRegionRectangle ? { regionRectangle: controlRegionRectangle } : {}),
    }
  }
  const screen = (styled: string) =>
    `\x1b[0m\x1b[2J\x1b[1;${String(col)}H${sample}\x1b[${String(row)};${String(col)}H${styled}\x1b[0m\x1b[2;1H`
  ctx.write(screen(sample))
  const control = await shoot("control", "Unstyled text sample", styledCells, plainCells, [paintCells])
  const controlPlain = geometry ? plainFrameOf(control, "Plain line, control") : undefined
  type Focus = Awaited<ReturnType<NonNullable<NonNullable<TermProbeSource["input"]>["focusRoundTrip"]>>>
  let focusBefore: Focus | undefined
  let focusAfter: Focus | undefined
  let focusError: string | undefined
  let inputError: string | undefined
  let keyAt: number | undefined
  let keyRead: string | undefined
  if (ctx.input?.focusRoundTrip) {
    try {
      focusBefore = await ctx.input.focusRoundTrip()
    } catch (error) {
      focusError = String(error)
    }
  }
  const input = ctx.input
  if (input && ctx.readInput) {
    try {
      keyRead = (
        await ctx.readInput(/^a$/, 1000, async () => {
          await input.injectKey("a")
          keyAt = sourceNow(ctx)
        })
      )?.[0]
    } catch (error) {
      inputError = String(error)
    }
  }
  ctx.write(screen(sequence + sample))
  const textRows = [plainCells, styledCells]
  const paintBefore =
    geometry && focusBefore
      ? await shoot("control", "Third-region repaint baseline", paintCells, undefined, textRows)
      : undefined
  const samples: Array<{
    offsetMs: number
    invokedMs: number
    styled: ObservationFrame
    plain?: ObservationFrame
  }> = []
  // #30932 S2: the schedule reads the source's clock, so the recorder keeps it and a replay asks for the same samples.
  const start = sourceNow(ctx)
  if (ctx.captureSeries && geometry && !ctx.mux && !ctx.insideMultiplexer) {
    const seriesFrames = await ctx.captureSeries(
      BLINK_SAMPLE_OFFSETS_MS.map((offsetMs) => ({
        offsetMs,
        request: {
          role: "target" as const,
          label: `sgr.blink styled text, sample requested at +${String(offsetMs)} ms`,
          cells: styledCells,
          controlCells: plainCells,
          keepClear: [paintCells],
          pixelGeometry: geometry,
        },
      })),
    )
    if (seriesFrames.length !== BLINK_SAMPLE_OFFSETS_MS.length) {
      throw new Error(
        `sgr.blink: series capture returned ${String(seriesFrames.length)} frames; expected ${String(BLINK_SAMPLE_OFFSETS_MS.length)}`,
      )
    }
    for (let index = 0; index < BLINK_SAMPLE_OFFSETS_MS.length; index++) {
      const offsetMs = BLINK_SAMPLE_OFFSETS_MS[index]!
      const styled = seriesFrames[index]!
      const plain = plainFrameOf(styled, `Plain line, sample requested at +${String(offsetMs)} ms`)
      const invokedMs = styled.captureStartedAt !== undefined ? styled.captureStartedAt - start : offsetMs
      samples.push({ offsetMs, invokedMs, styled, ...(plain ? { plain } : {}) })
    }
  } else {
    for (const offsetMs of BLINK_SAMPLE_OFFSETS_MS) {
      const wait = start + offsetMs - sourceNow(ctx)
      if (wait > 0) await kittyWait(wait)
      const invokedMs = sourceNow(ctx) - start
      const styled = await shoot(
        "target",
        `sgr.blink styled text, sample requested at +${String(offsetMs)} ms`,
        styledCells,
        plainCells,
        [paintCells],
      )
      const plain = geometry
        ? plainFrameOf(styled, `Plain line, sample requested at +${String(offsetMs)} ms`)
        : undefined
      samples.push({ offsetMs, invokedMs, styled, ...(plain ? { plain } : {}) })
    }
  }
  if (ctx.input?.focusRoundTrip) {
    try {
      focusAfter = await ctx.input.focusRoundTrip()
    } catch (error) {
      focusError = String(error)
    }
  }
  const focusQualified =
    !!focusBefore &&
    !!focusAfter &&
    focusBefore.ownedWindowId.length > 0 &&
    focusBefore.ownedWindowId === focusAfter.ownedWindowId &&
    // macOS opens a new helper window for each trip, so the two trips may name different helpers (#34529).
    [focusBefore, focusAfter].every(
      (reading) =>
        reading.helperWindowId.length > 0 &&
        reading.helperWindowId !== reading.ownedWindowId &&
        reading.focusedWindowIds[0] === reading.ownedWindowId &&
        reading.focusedWindowIds[1] === reading.helperWindowId &&
        reading.focusedWindowIds[2] === reading.ownedWindowId,
    )
  const styledFrames = samples.map((entry) => entry.styled)
  const plainFrames = [
    ...(controlPlain ? [controlPlain] : []),
    ...samples.flatMap((entry) => (entry.plain ? [entry.plain] : [])),
  ]
  const frames = [control, ...styledFrames, ...plainFrames, ...(paintBefore ? [paintBefore] : [])]
  const timing = samples.map(({ offsetMs, invokedMs, styled, plain }) => ({
    requestedOffsetMs: offsetMs,
    invokedMs,
    ...(styled.captureStartedAt !== undefined ? { styledCaptureStartedAt: styled.captureStartedAt } : {}),
    styledCapturedAt: styled.capturedAt,
    ...(plain ? { plainCapturedAt: plain.capturedAt } : {}),
  }))
  // An undecided digest comparison leaves the retained frames for review, under the same named rows the
  // pair path uses; a result with no rows is recorded as a test failure (#31812 first-line review).
  const inconclusive = (note: string, observed: string): ProbeCallbackResult => ({
    pass: false,
    response: observed,
    criterionBranch: "visual-review",
    tests: [
      { id: "capture", status: "supported", assertionRefs: [0] },
      { id: "review", status: "probe-todo", reason: note },
    ],
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "screenshot",
      screenshotRef: styledFrames[0]?.ref,
      frames,
      note,
    },
    assertions: [{ assertionType: "screenshot" as const, kind: "positive", expected: note, observed }],
  })
  if (!geometry) {
    const observed = JSON.stringify({
      sample,
      startRow: row,
      startCol: col,
      timing,
      frames: frames.map((f) => f.label),
    })
    return {
      pass: false,
      response: observed,
      criterionBranch: "visual-review",
      tests: [
        { id: "capture", status: "supported", assertionRefs: [0] },
        {
          id: "review",
          status: "probe-todo",
          reason: `Valid control and ${String(BLINK_SAMPLE_OFFSETS_MS.length)} blink samples; no same-run pixel check decides it`,
        },
      ],
      assertions: [
        {
          assertionType: "screenshot" as const,
          kind: "positive",
          expected: `The styled text changes and then comes back to an earlier look across the ${String(BLINK_SAMPLE_OFFSETS_MS.length)} samples, while the plain line holds still in the control and every sample`,
          observed: JSON.stringify({ control, samples }),
        },
      ],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "screenshot",
        screenshotRef: styledFrames[0]?.ref,
        frames,
        note: "No measured raster, so the samples cannot be compared by region digest; no same-run pixel check decides the blink",
      },
    }
  }
  const controlDigest = frameDigests(control).cells
  const styled = styledFrames.map((frame) => frameDigests(frame).cells)
  const plain = plainFrames.map((frame) => frameDigests(frame).cells)
  const observed = JSON.stringify({
    sample,
    startRow: row,
    startCol: col,
    timing,
    control: controlDigest,
    styled,
    plain,
    focus: { before: focusBefore, after: focusAfter, error: focusError },
    input: { keyRead, keyAt, error: inputError },
  })
  if (
    [controlDigest, ...styled, ...plain].some((digest) => digest === undefined) ||
    plain.length !== styled.length + 1
  ) {
    return inconclusive(
      "Blink needs one cell-aligned digest of the text and of the plain line in the control and in every sample",
      observed,
    )
  }
  for (const set of [[control, ...styledFrames], plainFrames]) {
    const refusal = cropPositionRefusal({
      id: "sgr.blink",
      compared: set.map((frame) => ({
        role: frame.label,
        rectangle: frame.kind === "text-cells" ? undefined : frame.regionRectangle,
        ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
      })),
      response: observed,
      frames,
      screenshotRef: styledFrames[0]?.ref,
    })
    if (refusal) return refusal
  }
  const styledDigests = styled.filter((digest): digest is string => digest !== undefined)
  const plainDigests = plain.filter((digest): digest is string => digest !== undefined)
  const startTimes = timing.map((entry) => entry.styledCaptureStartedAt)
  const hasStartTimes = startTimes.some((time) => time !== undefined)
  if (hasStartTimes && startTimes.some((time) => time === undefined)) {
    return inconclusive("Blink series frames must carry both start and end capture times on every sample", observed)
  }
  const decision = blinkSeriesDecision({
    styled: styledDigests,
    plain: plainDigests,
    capturedAt: timing.map((entry) => entry.styledCapturedAt),
    ...(hasStartTimes ? { captureStartedAt: startTimes as number[] } : {}),
    focusQualified,
  })
  const witness = decision.witness
  const witnessed = JSON.stringify({ ...(JSON.parse(observed) as Record<string, unknown>), witness })
  const gapsWording =
    witness.gapMinMs !== undefined && witness.gapMedianMs !== undefined && witness.gapMaxMs !== undefined
      ? `gaps ${String(witness.gapMinMs)}/${String(witness.gapMedianMs)}/${String(witness.gapMaxMs)} ms min/median/max`
      : "no interim gaps"
  if (decision.kind === "open" && decision.reason === "control-moved") {
    return inconclusive(
      "The plain line moved across the control and the samples, so a styled-text change could be redraw, scroll or cursor motion rather than blink",
      witnessed,
    )
  }
  if (decision.kind === "supported") {
    const earlierReturn = returnsToEarlierValue(styledDigests)
    return {
      pass: true,
      response: witnessed,
      observation: {
        outcome: "supported",
        assertionType: "screenshot",
        screenshotRef: styledFrames[0]?.ref,
        frames,
        note: earlierReturn
          ? `With no write between samples, the styled text's region digest changed and then came back to an earlier value across ${String(witness.frames)} frames spanning ${String(witness.spanMs)} ms (${gapsWording}${witness.halfPeriodMs !== undefined ? `; measured half-period ${String(witness.halfPeriodMs)} ms` : ""}), while the plain line held still in the control and every sample`
          : "With focus read before and after, the styled region has at least three distinct values and its last two samples differ, while every plain digest holds still",
      },
      assertions: [
        {
          assertionType: "screenshot" as const,
          kind: "positive",
          expected: earlierReturn
            ? `${String(witness.frames)} SGR 5 samples with no write between: a styled digest comes back after a different one, with every plain digest identical`
            : "With focus read before and after, at least three distinct styled values with a differing final pair and every plain digest identical",
          observed: witnessed,
        },
      ],
    }
  }
  if (decision.kind === "open" && decision.reason === "fade-focus") {
    return inconclusive(
      "Fade needs qualified focus read before and after sampling" + (focusError ? `: ${focusError}` : ""),
      witnessed,
    )
  }
  if (decision.kind === "open" && decision.reason === "capture-too-slow") {
    return inconclusive(
      `capture too slow to decide blink: ${String(witness.frames)} styled frames spanning ${String(witness.spanMs)} ms (${gapsWording}) against a negative bound of ${String(BLINK_MIN_FRAMES)} frames spanning ${String(BLINK_MIN_SPAN_MS)} ms; with fewer frames or a shorter span a blink and a one-way paint settle look the same`,
      witnessed,
    )
  }
  if (decision.kind === "open" && decision.reason === "phase-uncovered") {
    return inconclusive(
      `blink phase not covered: ${String(witness.frames)} styled frames spanning ${String(witness.spanMs)} ms (${gapsWording}) would miss a 50%-duty blink of period ${String(witness.uncoveredPeriodMs)} ms at some phase; a negative needs these capture times to see a return of every 50%-duty blink with a period from ${String(BLINK_CLASS_MIN_PERIOD_MS)} to ${String(BLINK_CLASS_MAX_PERIOD_MS)} ms at every phase`,
      witnessed,
    )
  }
  if (decision.kind === "open") {
    return inconclusive(
      `The styled text changed ${String(witness.transitions)} times across ${String(witness.frames)} frames without coming back to an earlier look; a change that never returns is not blink evidence`,
      witnessed,
    )
  }
  const lastCapturedAt = timing.at(-1)?.styledCapturedAt
  if (lastCapturedAt === undefined) {
    return inconclusive("Missing styled capture timestamp", witnessed)
  }
  const spanMs = witness.spanMs
  const keyAgeMs = keyAt === undefined ? undefined : lastCapturedAt - keyAt
  const missing = [
    !focusQualified ? `focus read before and after sampling${focusError ? `: ${focusError}` : ""}` : undefined,
    keyRead !== "a" || keyAt === undefined
      ? `row-local literal a injection and readback${inputError ? `: ${inputError}` : ""}`
      : undefined,
    keyAgeMs === undefined || !Number.isFinite(keyAgeMs) || keyAgeMs < 0 || keyAgeMs >= 15000
      ? `input age under 15000 ms at last styled capture (measured ${String(keyAgeMs)} ms)`
      : undefined,
  ].find((reason) => reason !== undefined)
  if (missing) {
    return inconclusive(
      `${String(witness.frames)} styled samples spanning ${String(spanMs)} ms do not establish a blink period; missing ${missing}`,
      witnessed,
    )
  }
  ctx.write(`\x1b[0m\x1b[2;${String(col)}H${sample}\x1b[2;1H`)
  const paintAfter = await shoot(
    "target",
    "Third-region handled repaint after blink samples",
    paintCells,
    undefined,
    textRows,
  )
  frames.push(paintAfter)
  const paintObserved = JSON.stringify({
    samples: JSON.parse(witnessed),
    spanMs,
    keyAgeMs,
    repaint: { before: paintBefore, after: paintAfter },
  })
  const paintRefusal = cropPositionRefusal({
    id: "sgr.blink",
    compared: [paintBefore, paintAfter].map((frame) => ({
      role: frame?.label ?? "missing repaint baseline",
      rectangle: frame?.kind === "text-cells" ? undefined : frame?.regionRectangle,
      ...(frame?.kind === "text-cells" || frame?.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
    })),
    response: paintObserved,
    frames,
    screenshotRef: styledFrames[0]?.ref,
  })
  if (paintRefusal) return paintRefusal
  const beforeDigest = paintBefore && frameDigests(paintBefore).cells
  const afterDigest = frameDigests(paintAfter).cells
  if (
    beforeDigest === undefined ||
    afterDigest === undefined ||
    beforeDigest === afterDigest ||
    paintAfter.capturedAt < lastCapturedAt
  ) {
    return inconclusive(
      "Capture blind: post-sampling third-region write did not produce a qualified repaint",
      paintObserved,
    )
  }
  // Our own text switched on and off again: the same reading sees a line of text come and go.
  ctx.write(`\x1b[0m\x1b[2;${String(col)}H${" ".repeat(sample.length)}\x1b[2;1H`)
  const paintGone = await shoot("control", "Third-region text cleared again", paintCells, undefined, textRows)
  frames.push(paintGone)
  const effectSeen = frameDigests(paintGone).cells === beforeDigest
  const note = `${String(witness.frames)} styled samples changed ${String(witness.transitions)} times across measured ${String(spanMs)} ms (${gapsWording}) with focus, row-local input age ${String(keyAgeMs)} ms and a post-sampling handled repaint; no blink in this window. A blink slower than the measured span, or faster than the measured gaps could show, remains outside this bound.`
  return {
    pass: false,
    effectSeen,
    response: paintObserved,
    criterionBranch: "sgr-blink-flat",
    tests: [
      { id: "capture", status: "supported", assertionRefs: [0] },
      { id: "blink", status: "unsupported", reason: note, assertionRefs: [1] },
    ],
    observation: {
      outcome: "unsupported",
      assertionType: "screenshot",
      screenshotRef: styledFrames[0]?.ref,
      frames,
      note,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "positive",
        expected: "Same-row focus, literal a readback, capturedAt window and changed third-region repaint",
        observed: paintObserved,
      },
      { assertionType: "screenshot", kind: "negative", expected: note, observed: paintObserved },
    ],
  }
}

/**
 * An adapter that does not populate `underlineColor` reports null on every cell, so a cell fed an
 * explicit SGR 58 color that reads back none has no observable for the claim (a coverage record,
 * PROBE TODO), never a negative (#30701, @cto ruling C: PROBE TODO only where the cell field is missing).
 */
const UNDERLINE_COLOR_UNEXPOSED =
  "Open: we set an underline colour (SGR 58), but the screen cell shows none, so we cannot tell whether the library ignored it or does not report it."

// Native public cell field checked at run time. This mapping alone decides nothing.
const NATIVE_UNDERLINE_FIELDS: Readonly<Record<string, string>> = {
  libvterm: "underlineColor",
  vt100: "underlineColor",
  vt220: "underlineColor",
}

function nativeUnderlineAbsence(ctx: LibProbeSource, col: number, state: object): ProbeCallbackResult | undefined {
  const field = NATIVE_UNDERLINE_FIELDS[ctx.backendName]
  if (!field) return undefined
  if (!ctx.nativeCellKeys) return notTestedResult("Open: no native cell-interface reader is available", state)
  let keys: readonly string[]
  try {
    keys = ctx.nativeCellKeys(0, col)
  } catch (cause) {
    return notTestedResult(`Open: native cell-interface read failed: ${String(cause)}`, state)
  }
  if (keys.includes(field)) return undefined
  const identity = evidenceRuntimeIdentity(ctx.runtimeIdentity)
  const evidence = {
    ...state,
    nativeCellInterface: { row: 0, col, backend: ctx.backendName, field, keys, runtimeIdentity: identity },
  }
  if (!identity?.adapterSources?.length) {
    return notTestedResult("Open: native cell keys were read, but the adapter blob identity is missing", evidence)
  }
  return declaredUntestableResult(
    `Untestable: the live ${ctx.backendName} native cell has no ${field} readback field; observed own keys: ${keys.join(", ")}.`,
    evidence,
  )
}

const UNDERLINE_COLOR_UNKNOWN_REASON =
  "SGR 58 behaved exactly like an unknown number: the numbers after it ran as their own commands"

/**
 * Where the colour field is missing, read SGR 58 against the made-up SGR 77 with the same operands in the same
 * run (@cto routes-32 section 1, 23:02 PST Nov 5 2026; replaces #30701 ruling C for this case). A library that
 * does not know 58 runs its operands as their own commands, exactly as it does for 77. Equal cells with at least
 * one attribute set read Unsupported; anything else returns undefined and the caller keeps today's Open.
 */
function underlineColorUnknownArm(
  ctx: LibProbeSource,
  operands: string,
  expected: string,
  state: object,
): ProbeCallbackResult | undefined {
  ctx.feed(`\x1b[0m\x1b[3;1H\x1b[58:${operands}mX\x1b[0m\x1b[77:${operands}mY\x1b[0m`)
  const target = ctx.getCell(2, 0)
  const control = ctx.getCell(2, 1)
  if (target.char !== "X" || control.char !== "Y") return undefined
  const attrs = (cell: typeof target) => ({
    bold: cell.bold === true,
    dim: cell.dim === true,
    italic: cell.italic === true,
    underline: cell.underline === true,
    blink: cell.blink === true,
    underlineColor: cell.underlineColor ?? null,
  })
  const t = attrs(target)
  const c = attrs(control)
  const equal = JSON.stringify(t) === JSON.stringify(c)
  const anySet = t.bold || t.dim || t.italic || t.underline || t.blink
  if (!equal || !anySet) return undefined
  return parserStateResult(
    false,
    expected,
    { ...state, unknownControl: { target: `58:${operands}`, control: `77:${operands}`, equal, attrs: t } },
    `Expected ${expected}; ${UNDERLINE_COLOR_UNKNOWN_REASON}; SGR 58:${operands} and made-up control 77:${operands} (colon form) use the same contrasting operands to test whether subparameters were walked`,
  )
}

const LIBVTERM_RESET_NO_SETUP =
  "Untestable (no setup): SGR 58 does not work on this library, so this command has nothing to act on."

/**
 * Keep DECRQSS for state-only claims. Registered colour/reset visual claims use their owned pixel
 * oracle when available, retaining the valid state report in the note. Silence keeps the fallback.
 */
export function sgrTermReadback(
  id: string,
  sequence: string,
  readback: SgrReadback,
  fallback: (ctx: TermProbeSource) => ProbeCallbackResult | Promise<ProbeCallbackResult>,
  setup?: Parameters<typeof sgrReadbackDecision>[4],
): (ctx: TermProbeSource) => Promise<ProbeCallbackResult> {
  const encoding = sgrColourEncoding(setup?.sequence ?? sequence)
  const selected = setup ? `SGR ${sequence.slice(2, -1)} after setup ${encoding}` : encoding
  return async (ctx) => {
    const withEncoding = (result: ProbeCallbackResult, unsent = false): ProbeCallbackResult => {
      if (!encoding) return result
      const prefix = `Selected ${selected}${unsent ? "; selected feature bytes were not sent" : ""}`
      const explain = (text?: string) =>
        !unsent && text?.includes(encoding) ? text : `${prefix}${text ? `; ${text}` : ""}`
      const note = explain(result.note)
      if (result.observation) {
        return {
          ...result,
          note,
          observation: { ...result.observation, note: explain(result.observation.note) },
          tests: result.tests?.map((test) => (test.reason ? { ...test, reason: explain(test.reason) } : test)),
        }
      }
      if (result.notTested) {
        return {
          ...result,
          note,
          notTested: { ...result.notTested, noObservable: explain(result.notTested.noObservable) },
          tests: result.tests?.map((test) => (test.reason ? { ...test, reason: explain(test.reason) } : test)),
        }
      }
      const [first, ...rest] = result.tests
      return {
        ...result,
        note,
        tests: [
          { ...first, reason: explain(first.reason) },
          ...rest.map((test) => (test.reason ? { ...test, reason: explain(test.reason) } : test)),
        ],
      }
    }
    // The capture fixture guard refuses before any bytes on a measured small terminal, so the
    // readback must not emit its own sequences ahead of it.
    if (ctx.capture) {
      const refusal = sgrCaptureTooSmall(ctx, "SGR fixture")
      if (refusal) return withEncoding(refusal, true)
    }
    const region = RESET_FAMILY_CAPTURE[id]
    const colour = COLOUR_CAPTURE[id]
    const referenceFirst =
      ctx.capture &&
      ctx.captureKind !== "text-cells" &&
      (region?.savedRendition?.branch === "sgr-reset-saved-rendition" ||
        region?.savedRendition?.branch === "sgr-selective-reset-saved-rendition")
    let referenceFailure: ProbeCallbackResult | undefined
    if (referenceFirst && region) {
      const captured = await captureRegionCallbackResult(ctx, id, region)
      if (captured && captured.criterionBranch !== "saved-rendition-unqualified") return captured
      referenceFailure = captured ?? undefined
    }
    const retainReference = (result: ProbeCallbackResult): ProbeCallbackResult => {
      if (!referenceFailure) return result
      const note = referenceFailure.tests?.[0]?.reason
      const response = JSON.stringify({ reference: referenceFailure.response, decrqss: result.response })
      if (result.observation) {
        return {
          ...result,
          response,
          observation: { ...result.observation, note: [note, result.observation.note].filter(Boolean).join("; ") },
        }
      }
      if (result.notTested) {
        return {
          ...result,
          response,
          tests: result.tests?.map((test) => ({ ...test, reason: [note, test.reason].filter(Boolean).join("; ") })),
        }
      }
      const [first, ...rest] = result.tests
      return {
        ...result,
        response,
        tests: [
          { ...first, reason: [note, first.reason].filter(Boolean).join("; ") },
          ...rest.map((test) => ({ ...test, reason: [note, test.reason].filter(Boolean).join("; ") })),
        ],
      }
    }
    const captureResult = async () => {
      // DECRQSS already wrote/queried, so any refusal retains that attempted evidence path.
      if (region) {
        const { savedRendition: _savedRendition, ...queryFallback } = region
        const verdict = await captureRegionCallbackResult(ctx, id, referenceFirst ? queryFallback : region, true)
        if (verdict) return retainReference(colourCaptureCallbackResult(id, verdict, { mux: ctx.mux }))
      }
      if (colour) {
        const verdict = await captureRegionCallbackResult(ctx, id, colour, true)
        if (verdict) return colourCaptureCallbackResult(id, verdict, { mux: ctx.mux })
      }
      return fallback(ctx)
    }
    // The setup branch keeps its existing independent-reference eligibility.
    const independentCapture =
      ctx.capture && (region || colour) && (!setup || (region && !region.noIndependentReference))
        ? captureResult
        : undefined
    const decided = await sgrReadbackDecision(ctx, id, sequence, readback, setup, independentCapture)
    if (decided) return withEncoding(retainReference(decided))
    return withEncoding(await captureResult())
  }
}

/** A cursor reply proves consumption of the SGR sequence, never the visual attribute. */
async function consumedSgr(
  ctx: TermProbeSource,
  id: string,
  sequence: string,
  controlLabel = `${id} control`,
): Promise<ProbeCallbackResult> {
  const encoding = sgrColourEncoding(sequence)
  const note = `${encoding ? `${encoding}; ` : ""}Cursor advance does not verify SGR styling`
  if (ctx.capture) {
    const refusal = sgrCaptureTooSmall(
      ctx,
      encoding ? `${id}: selected ${encoding}; selected feature bytes were not sent; fixture` : id,
    )
    if (refusal) return refusal
    const sample = "AaBb 0123456789 - terminal text"
    try {
      const captured = await sgrCaptureFrames(
        ctx,
        "\x1b[0m\x1b[2J\x1b[3;3H" + sample,
        "\x1b[0m\x1b[2J\x1b[3;3H" + sequence + sample,
        id,
        { sample, startRow: 3, startCol: 3, sampleCells: sample.length },
        encoding
          ? `${encoding}; Control and target pixels captured; no same-run pixel check decides the visual effect`
          : undefined,
        controlLabel,
      )
      if (!encoding) return captured
      return {
        ...captured,
        tests: captured.tests?.map((test) => (test.reason ? { ...test, reason: `${encoding}; ${test.reason}` } : test)),
      }
    } finally {
      ctx.write("\x1b[0m")
    }
  }
  try {
    ctx.write("\x1b[1;1H\x1b[2K")
    ctx.write(sequence + "X")
    const pos = await ctx.queryCursorPosition()
    if (!pos) {
      return replyFailure(
        `${encoding ? `${encoding}; ` : ""}no parsable cursor position reply; the public projection returned null and retained no bytes`,
      )
    }
    if (pos.row === 1 && pos.col === 2) raiseRefusedCapture(ctx, note)
    return {
      pass: false,
      note,
      response: `${pos.row};${pos.col}`,
      tests: [
        {
          id: "criterion",
          status: pos.row === 1 && pos.col === 2 ? "probe-todo" : "probe-invalid",
          reason: `${note}${pos.row === 1 && pos.col === 2 && ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
        },
      ],
    }
  } finally {
    ctx.write("\x1b[0m")
  }
}

/**
 * A reset sequence (SGR 39/49/59) in a run without pictures; with them, sgrTermReadback has its verdict before it
 * gets here. Consumption alone never proves the visual reset.
 */
async function consumedSgrReset(ctx: TermProbeSource, setup: string, reset: string): Promise<ProbeCallbackResult> {
  const encoding = sgrColourEncoding(setup)
  const prefix = encoding ? `SGR ${reset.slice(2, -1)} after setup ${encoding}; ` : ""
  const note = `${prefix}Cursor advance does not verify the reset rendered`
  try {
    ctx.write("\x1b[1;1H\x1b[2K")
    ctx.write(setup + "X" + reset + "Y")
    const pos = await ctx.queryCursorPosition()
    if (!pos) {
      return replyFailure(
        `${prefix}no parsable cursor position reply; the public projection returned null and retained no bytes`,
      )
    }
    if (pos.row === 1 && pos.col === 3) raiseRefusedCapture(ctx, note)
    return {
      pass: false,
      note,
      response: `${pos.row};${pos.col}`,
      tests: [
        {
          id: "criterion",
          status: pos.row === 1 && pos.col === 3 ? "probe-todo" : "probe-invalid",
          reason: `${note}${pos.row === 1 && pos.col === 3 && ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
        },
      ],
    }
  } finally {
    ctx.write("\x1b[0m")
  }
}

function rgbUnderlineProbe(id: string): ProbeDefinition {
  const sequence = "\x1b[4m\x1b[58:2::255:0:128m"
  const encoding = "SGR 58:2::255:0:128 (colon form)"
  // DECRQSS must report the requested RGB, not merely SGR 58; the termless path independently
  // calibrates the exact color against default-color controls.
  const readback: SgrReadback = { require: [4, 58], requireTokens: ["58:2:255:0:128"] }
  const armed = sgrTermReadback(id, sequence, readback, (ctx) => consumedSgr(ctx, id, sequence, "Unstyled text sample"))
  return {
    ...probe(
      id,
      withUnhandledSgrReport(
        id,
        sequence,
        (ctx) => {
          // Two default-color controls distinguish an exposed, foreground-following
          // underline from a backend that simply ignores SGR 58.
          ctx.feed("\x1b[4m\x1b[59m\x1b[38;2;0;0;255mA\x1b[38;2;0;255;0mB\x1b[58:2::255:0:128mX")
          const blueControl = ctx.getCell(0, 0)
          const greenControl = ctx.getCell(0, 1)
          const target = ctx.getCell(0, 2)
          const state = { blueControl, greenControl, target }
          const expected = `${id}: ${encoding} gives X explicit rgb(255,0,128) underline distinct from the reset/default B cell`
          const framed = blueControl.char === "A" && greenControl.char === "B" && target.char === "X"
          if (framed && target.underlineColor == null) {
            return (
              nativeUnderlineAbsence(ctx, 2, state) ??
              underlineColorUnknownArm(ctx, "2::1:2:3", expected, state) ??
              notTestedResult(`${encoding}: ${UNDERLINE_COLOR_UNEXPOSED}`, state)
            )
          }
          if (
            blueControl.char !== "A" ||
            greenControl.char !== "B" ||
            target.char !== "X" ||
            !blueControl.underline ||
            !greenControl.underline ||
            !target.underline ||
            target.underlineColor == null
          ) {
            return parserStateResult(
              null,
              expected,
              state,
              `${encoding}: underlined control, target, or target colour was not exposed`,
            )
          }
          if (greenControl.underlineColor && sameRgb(greenControl.underlineColor, requestedUnderlineColor)) {
            return parserStateResult(
              null,
              expected,
              state,
              `${encoding}: default underline already matches the requested colour`,
            )
          }
          if (sameRgb(target.underlineColor, requestedUnderlineColor)) {
            return parserStateResult(
              true,
              expected,
              state,
              `${encoding}: target underline matches RGB(255,0,128); foreground controls 38;2;0;0;255 and 38;2;0;255;0 (semicolon form) distinguish the default underline`,
            )
          }
          if (
            blueControl.fg &&
            greenControl.fg &&
            !sameRgb(blueControl.fg, greenControl.fg) &&
            blueControl.underlineColor &&
            greenControl.underlineColor &&
            !sameRgb(blueControl.underlineColor, greenControl.underlineColor)
          ) {
            return parserStateResult(
              false,
              expected,
              state,
              `${encoding}: target underline did not match RGB(255,0,128), while the distinct default-underline controls calibrated the colour readback`,
            )
          }
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: underline colour readback was not calibrated for a negative`,
          )
        },
        { feed: sequence, codes: [{ kind: "csi", code: "58:2:0:255:0:128m" }] },
      ),
      async (ctx) => {
        // The readback writes the sequence before it answers, so the fixture's own geometry refusal
        // has to run ahead of it — a 1x2 terminal must refuse with a zero-byte trace.
        const refusal = sgrPlainFixtureTooSmall(ctx)
        if (!refusal) {
          const prior = await armed(ctx)
          if (
            "notTested" in prior ||
            prior.observation?.outcome !== "inconclusive" ||
            prior.observation.assertionType !== "screenshot"
          ) {
            return prior
          }
          const captured = await underlineColourRgbCaptureResult(ctx, id)
          if (!captured) return prior
          const independent = colourCaptureCallbackResult(id, captured, { mux: ctx.mux })
          if (independent.observation?.outcome === "unsupported") return independent
          if (
            independent.observation?.outcome === "error" ||
            independent.tests?.some((test) => test.status === "probe-invalid")
          ) {
            return independent
          }
          // Keep the existing result when controls cannot decide. Retain both runs' evidence and
          // the specific missing control; a matched or mixed RGB witness never adds Supported.
          const note = independent.observation?.note ?? independent.tests?.[0]?.reason
          const explain = (reason?: string) => [reason, note].filter(Boolean).join("; ")
          return {
            ...prior,
            response: JSON.stringify({ prior: prior.response, independent: independent.response }),
            tests: prior.tests?.map((test) =>
              test.reason === undefined ? test : { ...test, reason: explain(test.reason) },
            ),
            observation: {
              ...prior.observation,
              note: explain(prior.observation.note),
              frames: [...(prior.observation.frames ?? []), ...(independent.observation?.frames ?? [])],
            },
          }
        }
        const [first, ...rest] = refusal.tests
        return {
          ...refusal,
          tests: [
            { ...first, reason: `Selected ${encoding}; selected feature bytes were not sent; ${first.reason}` },
            ...rest.map((test) => ({
              ...test,
              reason: `Selected ${encoding}; selected feature bytes were not sent; ${test.reason}`,
            })),
          ],
        }
      },
      // #33165 (@cto f2adcbf3): a paint row is decided by its capture; the DECRQSS reply this arm asks
      // first is supporting detail and never decides the cell (finalizeVisualResult).
      "screenshot",
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
    // 34554: 32-33 s on xterm/linux under fleet load, still capturing at the 30 s default. 45 s holds that cadence.
    wallMs: 45_000,
  }
}

type ResetAttribute = "bold" | "dim" | "italic" | "underline" | "inverse"
type ResetCell = ReturnType<LibProbeSource["getCell"]>

/** DECRQSS parameter code reported while each resettable attribute is active. */
const RESET_ATTRIBUTE_CODE: Record<ResetAttribute, number> = { bold: 1, dim: 2, italic: 3, underline: 4, inverse: 7 }

function measuredAttribute(cell: ResetCell, attribute: ResetAttribute): boolean | null {
  const value: unknown = cell[attribute]
  if (value === undefined) return null
  if (attribute === "underline") return value !== false && value !== null && value !== "none"
  return typeof value === "boolean" ? value : null
}

function measuredReset(
  ctx: LibProbeSource,
  id: string,
  setup: string,
  reset: string,
  set: readonly ResetAttribute[],
  preserve: readonly ResetAttribute[],
  // "any": one shown preserved attribute is enough witness. The bold cell uses it because SGR 22
  // keeps underline on an engine that exposes neither dim nor italic (criterion C16, routes-48).
  preserveMode: "all" | "any" = "all",
): ProbeCallbackResult {
  const fed = `C${setup}X${reset}Y`
  ctx.feed(fed)
  const baseline = ctx.getCell(0, 0)
  const before = ctx.getCell(0, 1)
  const after = ctx.getCell(0, 2)
  const state = { baseline, before, after }
  const expected = `${id}: measured setup attributes clear on Y and unrelated attributes remain set`
  if (baseline.char !== "C" || before.char !== "X" || after.char !== "Y") {
    return parserStateResult(null, expected, state, "Baseline, styled, or reset cell was not exposed")
  }
  const attributes = [...new Set([...set, ...preserve])]
  // The claim is over the MEASURED setup attributes (#30701, @cto ruling C): an attribute the styled
  // setup does not show (a field the adapter never populates, or an intensity the backend keeps
  // exclusive) is left out of the grade. A measured miss is a negative; with no shown set attribute or
  // an unshown preserved one, the claim has no observable (a coverage record, PROBE TODO).
  const shown = (attribute: ResetAttribute) => measuredAttribute(before, attribute) === true
  const graded = attributes.filter(shown)
  if (
    graded.some((attribute) => measuredAttribute(baseline, attribute) !== false) ||
    graded.some((attribute) => measuredAttribute(after, attribute) === null)
  ) {
    return parserStateResult(null, expected, state, "Neutral baseline or reset readback was not measured")
  }
  const unshown = attributes.filter((attribute) => !shown(attribute))
  const cleared = set.filter(shown).every((attribute) => measuredAttribute(after, attribute) === false)
  const shownPreserve = preserve.filter(shown)
  const retained = shownPreserve.every((attribute) => measuredAttribute(after, attribute) === true)
  const preserveObserved = preserveMode === "any" ? shownPreserve.length > 0 : preserve.every(shown)
  if (cleared && retained && (!set.some(shown) || !preserveObserved)) {
    return notTestedResult(
      `Open: ${unshown.join(" and ")} did not show during setup, so our test cannot check the combined reset.`,
      state,
    )
  }
  return decidedOn(
    { sent: fed, read: after },
    parserStateResult(
      cleared && retained,
      expected,
      state,
      unshown.length > 0
        ? `Graded on the measured setup; ${unshown.join(" and ")} not shown by the styled setup`
        : undefined,
    ),
  )
}

/** The same for the resets that clear attributes. */
async function consumedResetSgr(ctx: TermProbeSource, setup: string, reset: string): Promise<ProbeCallbackResult> {
  try {
    ctx.write("\x1b[1;1H\x1b[2K")
    ctx.write(`${setup}X${reset}Y`)
    const pos = await ctx.queryCursorPosition()
    if (!pos) {
      return replyFailure(
        "no parsable cursor position reply; the public projection returned null and retained no bytes",
      )
    }
    const advanced = pos.row === 1 && pos.col === 3
    if (advanced) raiseRefusedCapture(ctx, "Cursor advance does not verify SGR reset")
    return {
      pass: false,
      response: `${pos.row};${pos.col}`,
      tests: [
        {
          id: "criterion",
          status: advanced ? "probe-todo" : "probe-invalid",
          reason: advanced
            ? `Cursor advance does not verify SGR reset${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`
            : "Cursor did not reach the expected position",
        },
      ],
    }
  } finally {
    ctx.write("\x1b[0m")
  }
}

function resetProbe(
  id: string,
  setup: string,
  reset: string,
  set: readonly ResetAttribute[],
  preserve: readonly ResetAttribute[] = [],
  // A library-only shape: the app readback keeps the shared setup, because its DECRQSS criterion
  // names those exact parameters.
  libArm?: {
    readonly setup: string
    readonly preserve: readonly ResetAttribute[]
    readonly preserveMode?: "all" | "any"
  },
): ProbeDefinition {
  return {
    ...probe(
      id,
      (ctx) =>
        libArm
          ? measuredReset(ctx, id, libArm.setup, reset, set, libArm.preserve, libArm.preserveMode ?? "all")
          : measuredReset(ctx, id, setup, reset, set, preserve),
      sgrTermReadback(
        id,
        reset,
        {
          require: preserve.map((attribute) => RESET_ATTRIBUTE_CODE[attribute]),
          forbid: set.map((attribute) => RESET_ATTRIBUTE_CODE[attribute]),
        },
        (ctx) => consumedResetSgr(ctx, setup, reset),
        {
          sequence: setup,
          baseline: { require: [], forbid: [...set, ...preserve].map((attribute) => RESET_ATTRIBUTE_CODE[attribute]) },
          readback: { require: [...set, ...preserve].map((attribute) => RESET_ATTRIBUTE_CODE[attribute]) },
        },
      ),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  }
}

type ColorChannel = "fg" | "bg"
type Color = NonNullable<ResetCell["fg"]>

function sameCellColor(a: Color | null | undefined, b: Color | null | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a === null || b === null) return a === b
  return sameRgb(a, b)
}

function namedColorProbe(id: string, channel: ColorChannel, firstCode: number, secondCode: number): ProbeDefinition {
  const first = `\x1b[${firstCode}m`
  const second = `\x1b[${secondCode}m`
  return {
    ...probe(
      id,
      (ctx) => {
        const targetInput = `C${first}X${second}Y`
        ctx.feed(targetInput)
        const baseline = ctx.getCell(0, 0)
        const firstCell = ctx.getCell(0, 1)
        const secondCell = ctx.getCell(0, 2)
        const bright = id.endsWith(".bright")
        const controlInput = `\x1b[0m\x1b[${channel === "fg" ? 31 : 41}mR\x1b[0m`
        if (bright) ctx.feed(controlInput)
        const control = bright ? ctx.getCell(0, 3) : undefined
        const state = {
          baseline,
          first: firstCell,
          second: secondCell,
          ...(control ? { control, input: { target: targetInput, control: controlInput } } : {}),
        }
        const expected = `${id}: the two named colors select distinct exposed ${channel} RGB values`
        if (baseline.char !== "C" || firstCell.char !== "X" || secondCell.char !== "Y") {
          return parserStateResult(null, expected, state, "Neutral control or named-color cells were not exposed")
        }
        const neutral = baseline[channel]
        const a = firstCell[channel]
        const b = secondCell[channel]
        if (control?.char === "R" && a && !sameCellColor(neutral, a) && sameCellColor(control[channel], a)) {
          const drawn = `SGR ${firstCode} drew the color of SGR ${firstCode - 60}`
          return parserStateResult(
            null,
            expected,
            state,
            `${drawn}, so the bright color was not told apart from the plain one`,
          )
        }
        // An undefined neutral is the default reported as absent, which already differs from an
        // exposed RGB value (#30701, @cto ruling C).
        if (a && b && !sameCellColor(neutral, a) && !sameRgb(a, b)) {
          return decidedOn({ sent: targetInput, read: secondCell }, parserStateResult(true, expected, state))
        }
        // Both named colors left the cell at an exposed default: the backend ignored them. A neutral
        // and two targets that all read no color show nothing about the color field, so that is a
        // coverage record, as in the truecolor and default-color arms (#30701, @cto cd391424).
        if (neutral && sameCellColor(neutral, a) && sameCellColor(neutral, b)) {
          return decidedOn({ sent: targetInput, read: secondCell }, parserStateResult(false, expected, state))
        }
        if (
          control?.char === "R" &&
          control[channel] &&
          !sameCellColor(neutral, control[channel]) &&
          sameCellColor(neutral, a) &&
          sameCellColor(neutral, b)
        ) {
          return parserStateResult(false, expected, state)
        }
        if (!neutral && !a && !b) {
          return parserStateResult(
            null,
            expected,
            state,
            undefined,
            `the ${channel} color field in the headless readback (neutral, SGR ${firstCode} and SGR ${secondCode} cells all read no color)`,
          )
        }
        return parserStateResult(
          null,
          expected,
          state,
          "Baseline, theme colors, or color readback were indistinguishable",
        )
      },
      sgrTermReadback(id, first, { require: [firstCode] }, (ctx) => consumedSgr(ctx, id, first)),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  }
}

function indexedColorProbe(id: string, channel: ColorChannel): ProbeDefinition {
  const sgr = channel === "fg" ? 38 : 48
  // Two contrasting cube entries rule out one coincidental match with the default/theme palette.
  const encoding = `${sgrColourEncoding(`\x1b[${sgr};5;67m\x1b[${sgr};5;173m`)}; two contrasting indices test the canonical RGB cube mapping`
  const first: Color = { r: 95, g: 135, b: 175 }
  const second: Color = { r: 215, g: 135, b: 95 }
  return {
    ...probe(
      id,
      (ctx) => {
        const targetInput = `C\x1b[${sgr};2;95;135;175mA\x1b[${sgr};2;215;135;95mB\x1b[0m\x1b[${sgr};5;67mX\x1b[${sgr};5;173mY`
        ctx.feed(targetInput)
        const baseline = ctx.getCell(0, 0)
        const directFirst = ctx.getCell(0, 1)
        const directSecond = ctx.getCell(0, 2)
        const indexedFirst = ctx.getCell(0, 3)
        const indexedSecond = ctx.getCell(0, 4)
        const controlInput = `\x1b[0m\x1b[${channel === "fg" ? 31 : 41}mR\x1b[0m`
        ctx.feed(controlInput)
        const control = ctx.getCell(0, 5)
        const state = {
          baseline,
          directFirst,
          directSecond,
          indexedFirst,
          indexedSecond,
          control,
          input: { target: targetInput, control: controlInput },
        }
        const expected = `${id}: ${encoding}; indices 67 and 173 match two independently observed canonical RGB cube references`
        if (
          baseline.char !== "C" ||
          directFirst.char !== "A" ||
          directSecond.char !== "B" ||
          indexedFirst.char !== "X" ||
          indexedSecond.char !== "Y"
        ) {
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: indexed or direct-RGB control cells were not exposed`,
          )
        }
        const a = directFirst[channel]
        const b = directSecond[channel]
        const x = indexedFirst[channel]
        const y = indexedSecond[channel]
        if (
          control.char === "R" &&
          control[channel] &&
          !sameCellColor(baseline[channel], control[channel]) &&
          sameCellColor(baseline[channel], x) &&
          sameCellColor(baseline[channel], y)
        ) {
          return parserStateResult(
            false,
            expected,
            state,
            `${encoding}: both indexed samples kept the measured default while the named-colour control changed it`,
          )
        }
        // #30701, @cto ruling C: direct RGB that does not read back its fed value is a reference that
        // cannot be calibrated (PROBE TODO). A calibrated reference the indices miss is a custom indexed
        // palette OR an adapter that does not resolve indices to RGB (wezterm reports an index as
        // {r: index, g: 0, b: 0}; #30703), so it stays inconclusive until an in-probe control shows the
        // adapter resolves indices (@cto cd391424).
        if (!a || !b || !sameRgb(a, first) || !sameRgb(b, second)) {
          return notTestedResult(
            `${encoding}: direct-RGB controls ${sgr};2;95;135;175 and ${sgr};2;215;135;95 (semicolon form) did not calibrate exact RGB readback; ${NO_SAME_PATH_CONTROL}`,
            state,
          )
        }
        if (x && y && sameRgb(x, a) && sameRgb(y, b)) {
          return parserStateResult(
            true,
            expected,
            state,
            `${encoding}: both samples matched their independently exact direct-RGB references`,
          )
        }
        return parserStateResult(
          null,
          expected,
          state,
          `${encoding}: direct RGB references matched; indices 67 and 173 did not resolve to them: a custom indexed palette, or an adapter that does not resolve indices`,
        )
      },
      sgrTermReadback(id, `\x1b[${sgr};5;67m`, { require: [sgr], requireTokens: [`${sgr}:5:67`] }, (ctx) =>
        consumedSgr(ctx, id, `\x1b[${sgr};5;67m`),
      ),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  }
}

function truecolorProbe(id: string, channel: ColorChannel): ProbeDefinition {
  const sgr = channel === "fg" ? 38 : 48
  const ordinary = channel === "fg" ? [31, 34] : [41, 44]
  const first: Color = channel === "fg" ? { r: 255, g: 128, b: 0 } : { r: 0, g: 255, b: 128 }
  const second: Color = { r: 17, g: 97, b: 201 }
  // The second value is a contrasting sample, so a fixed/default colour cannot satisfy both requests.
  const encoding = `${sgrColourEncoding(`\x1b[${sgr};2;${first.r};${first.g};${first.b}m\x1b[${sgr};2;17;97;201m`)}; the second RGB sample rules out a coincidental fixed-colour match`
  return {
    ...probe(
      id,
      (ctx) => {
        ctx.feed(
          `C\x1b[${ordinary[0]}mA\x1b[${ordinary[1]}mB\x1b[${sgr};2;${first.r};${first.g};${first.b}mX\x1b[${sgr};2;17;97;201mY`,
        )
        const baseline = ctx.getCell(0, 0)
        const controlFirst = ctx.getCell(0, 1)
        const controlSecond = ctx.getCell(0, 2)
        const targetFirst = ctx.getCell(0, 3)
        const targetSecond = ctx.getCell(0, 4)
        const state = { baseline, controlFirst, controlSecond, targetFirst, targetSecond }
        const expected = `${id}: ${encoding}; both direct-RGB samples are exposed at their exact requested values`
        if (
          baseline.char !== "C" ||
          controlFirst.char !== "A" ||
          controlSecond.char !== "B" ||
          targetFirst.char !== "X" ||
          targetSecond.char !== "Y"
        ) {
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: RGB target or independent colour-control cells were not exposed`,
          )
        }
        const x = targetFirst[channel]
        const y = targetSecond[channel]
        const a = controlFirst[channel]
        const b = controlSecond[channel]
        const calibrated = !!a && !!b && !sameRgb(a, b)
        if (!x || !y) {
          // #30701, @cto ruling C: a target that reads no color is a measured ignore while the
          // independent controls show two distinct colors; without them the channel is not shown.
          if (calibrated) {
            return parserStateResult(
              false,
              expected,
              state,
              `${encoding}: target colour was absent while independent named-colour controls calibrated the channel`,
            )
          }
          return notTestedResult(
            `${encoding}: independent named-colour controls did not calibrate the channel; ${NO_SAME_PATH_CONTROL}`,
            state,
          )
        }
        const preceding = controlSecond[channel]
        if (!preceding || sameRgb(preceding, first)) {
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: the preceding colour can mimic an ignored first RGB request`,
          )
        }
        if (sameRgb(x, first) && sameRgb(y, second)) {
          return parserStateResult(
            true,
            expected,
            state,
            `${encoding}: both target cells matched their exact requested RGB values`,
          )
        }
        if (calibrated) {
          return parserStateResult(
            false,
            expected,
            state,
            `${encoding}: target RGB did not match the requested values while independent named-colour controls calibrated the channel`,
          )
        }
        return parserStateResult(
          null,
          expected,
          state,
          `${encoding}: independent colour-channel calibration was absent`,
        )
      },
      sgrTermReadback(
        id,
        `\x1b[${sgr};2;${first.r};${first.g};${first.b}m`,
        { require: [sgr], requireTokens: [`${sgr}:2:${first.r}:${first.g}:${first.b}`] },
        (ctx) => consumedSgr(ctx, id, `\x1b[${sgr};2;${first.r};${first.g};${first.b}m`),
      ),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  }
}

function defaultColorProbe(id: string, channel: ColorChannel): ProbeDefinition {
  const setup = channel === "fg" ? 31 : 42
  const reset = channel === "fg" ? 39 : 49
  // Default means no explicit color in this channel, not just absence of the setup sample.
  const firstColor = channel === "fg" ? 30 : 40
  const nondefaultColors = [
    ...Array.from({ length: 8 }, (_, index) => firstColor + index),
    ...Array.from({ length: 8 }, (_, index) => firstColor + 60 + index),
    firstColor + 8,
  ]
  return {
    ...probe(
      id,
      (ctx) => {
        const fed = `C\x1b[${setup}mX\x1b[${reset}mR`
        ctx.feed(fed)
        const baseline = ctx.getCell(0, 0)
        const before = ctx.getCell(0, 1)
        const after = ctx.getCell(0, 2)
        const state = { baseline, before, after }
        const expected = `${id}: reset R restores the measured C ${channel} after a distinct colored X`
        if (baseline.char !== "C" || before.char !== "X" || after.char !== "R") {
          return parserStateResult(null, expected, state, "Baseline, colored, or reset cell was not exposed")
        }
        const baseColor = baseline[channel]
        const changed = before[channel]
        const resetColor = after[channel]
        if (!changed || sameCellColor(baseColor, changed)) {
          // #30701, @cto ruling C: the colored X is the reference the reset is read against; a setup
          // that reads back as the default leaves the reset with no observable.
          const reason = changed
            ? `Open: the ${channel === "bg" ? "background" : "text"} colour we set first (SGR ${setup}) read the same as the default, so we cannot tell whether the reset to default worked.`
            : `Open: our test could not read the ${channel === "bg" ? "background" : "text"} colour we set first (SGR ${setup}), so we cannot tell whether the reset to default worked.`
          return reviewResult(HEADLESS_OBSERVABLE_REVIEW, reason, reason, state)
        }
        if (resetColor === undefined) {
          return notTestedResult(
            `reset cell exposes no ${channel === "fg" ? "foreground" : "background"} colour after a distinct seed; an unexposed value cannot show the reset`,
            state,
          )
        }
        return decidedOn(
          { sent: fed, read: after },
          parserStateResult(sameCellColor(baseColor, resetColor), expected, state),
        )
      },
      sgrTermReadback(
        id,
        `\x1b[${reset}m`,
        { require: [], forbid: nondefaultColors },
        (ctx) => consumedSgrReset(ctx, `\x1b[${setup}m`, `\x1b[${reset}m`),
        {
          sequence: `\x1b[${setup}m`,
          baseline: { require: [], forbid: nondefaultColors },
          readback: { require: [setup] },
        },
      ),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  }
}

// 34567: the hosted macOS image moved 20261102.0473.1 to 20261112.0504.1, raising measured per-capture cost from
// 0.912 s to 1.158 s (cmux; Cursor 0.851 to 1.067) with frame counts unchanged. The attribute rows below sat at 78 to
// 96 percent of the 30 s default before the bump, so they were cut mid-capture. Each wall is that row's need x 1.20
// headroom, rounded up to the next 15 s, where the need is the greater of its capture count x 1.158 s and its old
// elapsed time scaled by its app's per-frame rise (a row can spend time outside its captures). 24 to 32 captures need
// 45 s, sgr.underline.double needs 60 s (old cmux elapsed 30.0 s scales to 38.0 s, above its 37.1 s of captures),
// 132 need 195 s.

// #39295: the same-run controls each attribute row's own pixel predicate reads beside its sample.
// The inverse control names "drawn as inverse" on every row that is not the inverse row itself; the
// single-underline control names a collapsed underline style; the italic-underline control names the
// 4:3-read-as-4;3 parser; the blank control is hidden's own no-ink reference.
const inverseReference = { name: "inverse", sequence: "\x1b[7m" } as const
const singleUnderlineReference = { name: "single underline", sequence: "\x1b[4m" } as const
const italicUnderlineReference = { name: "italic underline", sequence: "\x1b[4;3m" } as const
// An empty sample leaves the whole measured crop at its background: the run's own no-ink control.
const blankReference = { name: "blank", sequence: "", sample: "" } as const

const overlineCapture = attributePixelCapture("sgr.overline", overlinePixels, [
  inverseReference,
  singleUnderlineReference,
])

const sgrProbeDefinitions: ProbeDefinition[] = [
  // ── Attributes ──

  {
    ...sgrProbe(
      "sgr.bold",
      "\x1b[1m",
      (cell) => cell.bold === true,
      undefined,
      { require: [1] },
      undefined,
      attributePixelCapture("sgr.bold", boldPixels, [inverseReference]),
    ),
    wallMs: 45_000,
  },

  {
    ...sgrProbe(
      "sgr.faint",
      "\x1b[2m",
      (cell) => (cell.dim == null ? null : cell.dim),
      undefined,
      { require: [2] },
      "Cell readback cannot distinguish unsupported faint styling from an unreported or collapsed attribute",
      attributePixelCapture("sgr.faint", faintPixels, [inverseReference]),
    ),
    // Two rounds of samples where the plain text is black; one took 21 s on xterm 414.
    wallMs: 90_000,
  },

  {
    ...sgrProbe(
      "sgr.italic",
      "\x1b[3m",
      (cell) => (cell.italic == null ? null : cell.italic),
      undefined,
      { require: [3] },
      "Cell readback cannot distinguish unsupported italic styling from an unreported attribute",
      attributePixelCapture("sgr.italic", italicPixels, [inverseReference]),
    ),
    wallMs: 45_000,
  },

  {
    ...sgrProbe(
      "sgr.underline.single",
      "\x1b[4m",
      (cell) => !!cell.underline,
      undefined,
      { require: [4] },
      undefined,
      attributePixelCapture("sgr.underline.single", underlineSinglePixels, [inverseReference]),
    ),
    wallMs: 45_000,
  },

  {
    ...sgrProbe(
      "sgr.underline.double",
      "\x1b[21m",
      (cell) => cell.underline === "double",
      undefined,
      { require: [21] },
      "Cell readback cannot distinguish unsupported double underline from a collapsed underline style",
      attributePixelCapture("sgr.underline.double", underlineDoublePixels, [
        inverseReference,
        singleUnderlineReference,
      ]),
    ),
    // 60, not 45: the old cmux elapsed (30.0 s) scales to 38.0 s on the new image, more than this row's 32 captures
    // x 1.158 s, and 38.0 x 1.20 rounds up past 45.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.underline.curly",
      "\x1b[4:3m",
      (cell) => cell.underline === "curly",
      undefined,
      {
        require: [4],
        requireTokens: ["4:3"],
      },
      "Cell readback cannot distinguish unsupported curly underline from a collapsed underline style",
      attributePixelCapture("sgr.underline.curly", underlineCurlyPixels, [
        inverseReference,
        singleUnderlineReference,
        italicUnderlineReference,
      ]),
    ),
    // 34694 second fold: 32 captures, worst arm 44.7 s (VS Code) = 99 percent of the wall.
    // 44.7 x 1.20 = 53.7 rounds up to 60 s.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.underline.dotted",
      "\x1b[4:4m",
      (cell) => cell.underline === "dotted",
      undefined,
      {
        require: [4],
        requireTokens: ["4:4"],
      },
      "Cell readback cannot distinguish unsupported dotted underline from a collapsed underline style",
      attributePixelCapture("sgr.underline.dotted", underlineDottedPixels, [
        inverseReference,
        singleUnderlineReference,
      ]),
    ),
    // 34694 second fold: 32 captures, worst arm 39.8 s (Cursor); 39.8 x 1.20 = 47.8 rounds up to 60 s.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.underline.dashed",
      "\x1b[4:5m",
      (cell) => cell.underline === "dashed",
      undefined,
      {
        require: [4],
        requireTokens: ["4:5"],
      },
      "Cell readback cannot distinguish unsupported dashed underline from a collapsed underline style",
      attributePixelCapture("sgr.underline.dashed", underlineDashedPixels, [
        inverseReference,
        singleUnderlineReference,
        { name: "dotted underline", sequence: "\x1b[4:4m" },
      ]),
    ),
    // The dotted reference adds five frames. Projecting the previous 40.8 s over 32 frames
    // to 37 frames with 20% headroom still fits in 60 s.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.blink",
      "\x1b[5m",
      (cell) => (cell.blink == null ? null : cell.blink),
      undefined,
      { require: [5] },
      "Cell readback cannot distinguish unsupported blink styling from an unreported attribute",
      blinkCapture,
    ),
    // 7.5 s series, five anchored captures, 16 PNG converts, two focus trips, DECRQSS.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.inverse",
      "\x1b[7m",
      (cell) => cell.inverse === true,
      undefined,
      { require: [7] },
      undefined,
      attributePixelCapture("sgr.inverse", inversePixels),
    ),
    wallMs: 45_000,
  },

  {
    ...sgrProbe(
      "sgr.hidden",
      "\x1b[8m",
      (cell) => (cell.hidden == null ? null : cell.hidden === true),
      (cell) =>
        cell.hidden == null
          ? "Open: our adapter for this library does not read hidden text from its screen cells yet, so our test cannot see hidden text."
          : null,
      { require: [8] },
      "Cell readback cannot distinguish unsupported conceal from a default or unreported hidden flag",
      attributePixelCapture("sgr.hidden", hiddenPixels, [inverseReference, blankReference]),
    ),
    // 34694 second fold: 32 captures, worst arm 41.0 s (Cursor); 41.0 x 1.20 = 49.2 rounds up to 60 s.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.strikethrough",
      "\x1b[9m",
      (cell) => (cell.strikethrough == null ? null : cell.strikethrough),
      undefined,
      { require: [9] },
      "Cell readback cannot distinguish unsupported strikethrough from an unreported attribute",
      attributePixelCapture("sgr.strikethrough", strikethroughPixels, [inverseReference, singleUnderlineReference]),
    ),
    // 34694 second fold: 32 captures, worst arm 39.5 s (Cursor); 39.5 x 1.20 = 47.4 rounds up to 60 s.
    wallMs: 60_000,
  },

  {
    ...sgrProbe(
      "sgr.overline",
      "\x1b[53m",
      (cell) => (cell.overline == null ? null : cell.overline === true),
      (cell) =>
        cell.overline == null
          ? "Open: our adapter for this library does not read overline from its screen cells yet, so our test cannot see overline."
          : null,
      { require: [53] },
      undefined,
      async (ctx, fixture) => {
        const captured = await overlineCapture(ctx, fixture)
        return captured && throughTmux(ctx, "sgr.overline", captured)
      },
    ),
    // 34694 second fold: 32 captures, worst arm 38.1 s (Cursor); 38.1 x 1.20 = 45.7 rounds up to 60 s.
    wallMs: 60_000,
  },

  // ── Underline color ──

  rgbUnderlineProbe("sgr.underline.color"),

  // Indices 2 and 6 match the capture witness (#38523, @cto 08de1fb1). Both are needed: one coincidental/default
  // palette colour cannot prove SGR 58, and two identical entries cannot provide a colour discriminator.
  {
    ...probe(
      "sgr.underline-color-indexed",
      withUnhandledSgrReport(
        "sgr.underline-color-indexed",
        "\x1b[4m\x1b[58:5:2m\x1b[58:5:6m",
        (ctx) => {
          const encoding = `${sgrColourEncoding("\x1b[58:5:2m\x1b[58:5:6m")}; two contrasting palette entries rule out a coincidental default-colour match`
          ctx.feed("\x1b[4m\x1b[38:5:6m\x1b[59mA\x1b[58:5:2mX\x1b[38:5:2m\x1b[59mB\x1b[58:5:6mY")
          const default6 = ctx.getCell(0, 0)
          const target2 = ctx.getCell(0, 1)
          const default2 = ctx.getCell(0, 2)
          const target6 = ctx.getCell(0, 3)
          const state = {
            default6,
            target2,
            default2,
            target6,
          }
          const expected =
            "SGR 58:5:2 and 58:5:6 (colon form) underline colours match the opposite foreground-route palette controls; both indices must differ from their same-foreground defaults to rule out a coincidental palette match"
          const framed = default6.char === "A" && target2.char === "X" && default2.char === "B" && target6.char === "Y"
          if (framed && target2.underlineColor == null && target6.underlineColor == null) {
            return (
              nativeUnderlineAbsence(ctx, 1, state) ??
              underlineColorUnknownArm(ctx, "5:1", expected, state) ??
              notTestedResult(`${encoding}: ${UNDERLINE_COLOR_UNEXPOSED}`, state)
            )
          }
          if (
            default6.char !== "A" ||
            target2.char !== "X" ||
            default2.char !== "B" ||
            target6.char !== "Y" ||
            !default6.underline ||
            !target2.underline ||
            !default2.underline ||
            !target6.underline ||
            !default6.fg ||
            !default2.fg ||
            target2.underlineColor == null ||
            target6.underlineColor == null
          ) {
            return parserStateResult(
              null,
              expected,
              state,
              `${encoding}: palette control or underline cell state was not exposed`,
            )
          }
          if (sameRgb(default6.fg, default2.fg)) {
            return parserStateResult(
              null,
              expected,
              state,
              `${encoding}: palette controls resolve to indistinguishable colours`,
            )
          }
          const matches =
            sameRgb(default2.fg, target2.underlineColor) &&
            sameRgb(default6.fg, target6.underlineColor) &&
            (!default6.underlineColor || !sameRgb(default6.underlineColor, target2.underlineColor)) &&
            (!default2.underlineColor || !sameRgb(default2.underlineColor, target6.underlineColor))
          if (matches) {
            return parserStateResult(
              true,
              expected,
              state,
              `${encoding}: both underline colours matched the opposite foreground-route palette controls`,
            )
          }
          if (
            default6.underlineColor &&
            default2.underlineColor &&
            !sameRgb(default6.underlineColor, default2.underlineColor)
          ) {
            return parserStateResult(
              false,
              expected,
              state,
              `${encoding}: underline colours did not match their requested palette entries while distinct default-underline controls calibrated readback`,
            )
          }
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: underline colour readback was not calibrated for a negative`,
          )
        },
        {
          feed: "\x1b[4m\x1b[58:5:2m\x1b[58:5:6m",
          codes: [
            { kind: "csi", code: "58:5:2m" },
            { kind: "csi", code: "58:5:6m" },
          ],
        },
      ),
      // #33146: pixels decide this row from one same-run witness, colon form only; DECRQSS decides
      // nothing here (@cto d2f24294, b3d7680f). Without an owned pixel capture the cursor reply only
      // proves consumption.
      async (ctx) => {
        if (ctx.capture) {
          const refusal = sgrCaptureTooSmall(
            ctx,
            "Selected SGR 58:5:2 and SGR 58:5:6 (colon form); selected feature bytes were not sent; SGR fixture",
          )
          if (refusal) return refusal
          const captured = await underlineColourIndexedCaptureResult(ctx)
          // Only a match counts inside tmux; every other picture stays open there, as before.
          if (captured?.observation?.outcome === "supported" && ctx.mux === "tmux") {
            return throughTmux(ctx, "sgr.underline-color-indexed", captured)
          }
          if (captured) return colourCaptureCallbackResult("sgr.underline-color-indexed", captured, { mux: ctx.mux })
        }
        return consumedSgr(ctx, "sgr.underline-color-indexed", "\x1b[4m\x1b[58:5:2m")
      },
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
    // 34694 second fold: 32 captures, worst arm 37.7 s (Cursor); 37.7 x 1.20 = 45.3 rounds up to 60 s.
    wallMs: 60_000,
  },

  rgbUnderlineProbe("sgr.underline-color-rgb"),

  // SGR 59 — compare its reset value with a plain underlined baseline written BEFORE any SGR 59.
  {
    ...probe(
      "sgr.underline-color-reset",
      withUnhandledSgrReport("sgr.underline-color-reset", "\x1b[59m", (ctx) => {
        const encoding = "SGR 59 after setup SGR 58:2::255:0:128 (colon form)"
        ctx.feed("\x1b[4mC\x1b[58:2::255:0:128mX\x1b[59mY")
        const baseline = ctx.getCell(0, 0)
        const before = ctx.getCell(0, 1)
        const after = ctx.getCell(0, 2)
        const state = { baseline, before, after }
        const expected = `${encoding}: X has explicit underline rgb(255,0,128); SGR 59 restores Y to the plain underlined baseline C colour`
        const framed = baseline.char === "C" && before.char === "X" && after.char === "Y"
        if (framed && before.underlineColor == null) {
          // libvterm 0.3.3 has no SGR 59 report, and the same-run arm shows SGR 58 does not work there, so the
          // reset has nothing to act on (@cto routes-32 section 1). Any other identity keeps today's record.
          const version = ctx.runtimeIdentity?.engineVersion
          if (
            ctx.backendName === "libvterm" &&
            version === "0.3.3" &&
            underlineColorUnknownArm(ctx, "2::1:2:3", expected, state) !== undefined
          ) {
            return declaredUntestableResult(
              `${encoding}: ${LIBVTERM_RESET_NO_SETUP} Library version: ${version}; the same-run 58:2::1:2:3 versus made-up 77:2::1:2:3 (colon form) challenge used contrasting operands to show subparameter walking.`,
              state,
            )
          }
          if (ctx.backendName === "libvterm") {
            const absence = nativeUnderlineAbsence(ctx, 1, state)
            if (absence) return absence
          }
          // A missing prerequisite, not a missing control (@cto batch7 A-F5).
          return notTestedResult(
            `${encoding}: after the setup the screen cell showed no underline colour, so the setup did not show and the reset cannot be tested.`,
            state,
          )
        }
        if (
          baseline.char !== "C" ||
          before.char !== "X" ||
          after.char !== "Y" ||
          !baseline.underline ||
          !before.underline ||
          !after.underline ||
          baseline.underlineColor === undefined ||
          before.underlineColor === undefined ||
          after.underlineColor === undefined
        ) {
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}: reset control or underline cell state was not exposed`,
          )
        }
        if (
          !before.underlineColor ||
          !sameRgb(before.underlineColor, requestedUnderlineColor) ||
          (baseline.underlineColor && sameRgb(baseline.underlineColor, requestedUnderlineColor))
        ) {
          const reason = `${encoding}: the requested rgb(255,0,128) setup must differ from its reset-state baseline; that prerequisite was not observed`
          return reviewResult(HEADLESS_OBSERVABLE_REVIEW, reason, reason, state)
        }
        if (after.underlineColor && sameRgb(after.underlineColor, before.underlineColor)) {
          return parserStateResult(
            false,
            expected,
            state,
            `${encoding}: reset left the measured setup underline colour unchanged`,
          )
        }
        if (baseline.underlineColor === null || after.underlineColor === null) {
          if (baseline.underlineColor === after.underlineColor) {
            return parserStateResult(
              true,
              expected,
              state,
              `${encoding}: reset returned to the same null/default colour representation`,
            )
          }
          return parserStateResult(
            false,
            expected,
            state,
            `${encoding}: reset did not restore the plain underlined baseline colour`,
          )
        }
        const restored = sameRgb(baseline.underlineColor, after.underlineColor)
        return parserStateResult(
          restored,
          expected,
          state,
          `${encoding}: reset ${restored ? "matched" : "did not match"} the measured reset-state RGB control`,
        )
      }),
      sgrTermReadback(
        "sgr.underline-color-reset",
        "\x1b[59m",
        { require: [4], forbid: [58] },
        (ctx) => consumedSgrReset(ctx, "\x1b[4m\x1b[58:2::255:0:128m", "\x1b[59m"),
        {
          sequence: "\x1b[4m\x1b[58:2::255:0:128m",
          baseline: { require: [], forbid: [4, 58] },
          readback: { require: [4, 58], requireTokens: ["58:2:255:0:128"] },
        },
      ),
      null,
    ),
    // 35128: 22 region captures at1.936 s plus20% need51.1 s.
    wallMs: 60_000,
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  },

  // ── Colors ──

  namedColorProbe("sgr.fg.standard", "fg", 31, 34),
  namedColorProbe("sgr.bg.standard", "bg", 41, 44),
  namedColorProbe("sgr.fg.bright", "fg", 91, 94),
  namedColorProbe("sgr.bg.bright", "bg", 101, 104),
  defaultColorProbe("sgr.fg.default", "fg"),
  defaultColorProbe("sgr.bg.default", "bg"),
  indexedColorProbe("sgr.fg.256", "fg"),
  indexedColorProbe("sgr.bg.256", "bg"),
  truecolorProbe("sgr.fg.truecolor", "fg"),
  truecolorProbe("sgr.bg.truecolor", "bg"),

  // ── Selective resets ──

  // Run 42853381528: 66 captures at about 400ms, so the 30s wall cuts the probe mid-capture.
  {
    ...resetProbe("sgr.selective-reset.bold", "\x1b[1;2;3m", "\x1b[22m", ["bold", "dim"], ["italic"], {
      setup: "\x1b[1;2;3;4m",
      preserve: ["italic", "underline"],
      preserveMode: "any",
    }),
    // 35128: 132 captures at the observed1.936 s cadence plus20% need306.7 s.
    wallMs: 315_000,
  },

  { ...resetProbe("sgr.selective-reset.underline", "\x1b[1;4m", "\x1b[24m", ["underline"], ["bold"]), wallMs: 60_000 },

  // #34529 Piece 128 C8: vt100 and vt220 directly report SGR 23 as unhandled alongside handled SGR 1 and canary 12345m.
  (() => {
    const italicReset = resetProbe("sgr.selective-reset.italic", "\x1b[1;3m", "\x1b[23m", ["italic"], ["bold"])
    return {
      ...italicReset,
      lib: withUnhandledSgrReport("sgr.selective-reset.italic", "\x1b[23m", italicReset.lib!),
      wallMs: 60_000,
    }
  })(),

  { ...resetProbe("sgr.selective-reset.inverse", "\x1b[1;7m", "\x1b[27m", ["inverse"], ["bold"]), wallMs: 60_000 },

  // ── Full SGR reset ──

  // Run 42853381528: 72 captures at about 400ms, so the 30s wall cuts the probe mid-capture.
  {
    ...resetProbe("sgr.reset", "\x1b[1;3;4m", "\x1b[0m", ["bold", "italic", "underline"]),
    // 35128: same132-capture path and measured1.936 s cadence as reset.sgr.
    wallMs: 315_000,
  },
]

// #33630 Slice B (@cto 04909b3f): on Screen only, the four underline-colour rows read the outer record.
export const sgrProbes: ProbeDefinition[] = sgrProbeDefinitions.map(withConsoleFacts).map(
  // tmux keeps its color capture; Herdr has no arm of its own, so its `mux` is not named here (probeContextMux).
  withMuxOuterRows(
    MUX_OUTER_UNDERLINE_COLOUR_ROWS,
    (ctx) => ctx.mux === "screen" || (ctx.outerCommandLog === true && ctx.mux === undefined),
  ),
)

const visualSgrIds = new Set([...sgrProbes.map(({ id }) => id), ...Object.keys(COLOUR_UMBRELLAS)])
const UNDERLINE_COLOUR_OUTER_BRANCHES = new Set(
  Object.values(MUX_OUTER_UNDERLINE_COLOUR_ROWS).map(({ branch }) => branch),
)

/** Why a paint row graded from a DECRQSS status reply alone is not decided (#33165, ruling 4, verbatim). */
export const SGR_STATUS_REPLY_ONLY = "graded from a status reply only; this row is decided by what is painted"
const muxVisualTests = new Map<string, { featureId: string | null; testId: string }>([
  ["sgr-blink-flat", { featureId: "sgr.blink", testId: "blink" }],
  ["sgr-attribute-same-run", { featureId: null, testId: "attribute" }],
  [UNDERLINE_INDEXED_BRANCH, { featureId: "sgr.underline-color-indexed", testId: "attribute" }],
  [UNDERLINE_RGB_BRANCH, { featureId: null, testId: "attribute" }],
  ["cursor-shape-same-run", { featureId: "cursor.shape", testId: "review" }],
  ["reset-saved-rendition", { featureId: "reset.sgr", testId: "reset" }],
  ["sgr-reset-saved-rendition", { featureId: "sgr.reset", testId: "criterion" }],
  ["sgr-selective-reset-saved-rendition", { featureId: "sgr.selective-reset.bold", testId: "criterion" }],
  ["iterm2-images-no-change", { featureId: "extensions.iterm2-images", testId: "criterion" }],
  ["sixel-advertised-unchanged", { featureId: "extensions.sixel", testId: "criterion" }],
  ["sixel-no-change", { featureId: "extensions.sixel", testId: "criterion" }],
])

/**
 * D160 (operator delegation recorded on #32762, @cto bf695ddc): a multiplexer emits text cells and
 * shapes no glyphs, so ligature shaping is decided by the host terminal and this subject exposes no
 * applicable observable. The record uses declaredUntestableResult (NotTestedCoverage with reason
 * no-semantic-observable plus the declared-untestable test on HEADLESS_OBSERVABLE_REVIEW, rolling up
 * as Untestable), and the subject's raw state is kept in the response. Non-mux subjects keep their
 * existing path.
 */
export const MUX_FONT_LIGATURE_NO_OBSERVABLE =
  "Untestable (no way): ligature shaping is done by the host terminal; the multiplexer only emits text cells"

export function fontLigatureMuxCoverage(
  target: Pick<ProbeSubject, "kind">,
  state: object,
): NotTestedCoverageResult | undefined {
  if (target.kind !== "mux") return undefined
  return declaredUntestableResult(MUX_FONT_LIGATURE_NO_OBSERVABLE, state)
}

/**
 * Whether this multiplexer run has a verified stored direct WezTerm control run proving `sgr.hidden` for the exact
 * same outer WezTerm version and start-settings hash (#34529 Piece 49 Part 3 & Piece 131 (d)).
 */
export function hasVerifiedWezTermHiddenControl(
  target: Pick<ProbeSubject, "kind"> & Partial<Pick<ProbeSubject, "outerTerminal">>,
  muxOuterImage?: MuxOuterImageContext,
): boolean {
  if (target.kind !== "mux" || target.outerTerminal !== "wezterm") return false
  const ctrl = muxOuterImage?.control
  return (
    ctrl !== undefined &&
    ctrl.terminalId === "wezterm" &&
    ctrl.controlRunId.trim().length > 0 &&
    ctrl.version.trim().length > 0 &&
    ctrl.configSha256.trim().length > 0 &&
    ctrl.supportedFeatures.includes("sgr.hidden") &&
    muxOuterImage?.outerVersion === ctrl.version &&
    muxOuterImage?.outerConfigSha256 === ctrl.configSha256
  )
}

function finalizeMuxVisualNegative(
  recorded: ProbeResult,
  target: Pick<ProbeSubject, "kind"> & Partial<Pick<ProbeSubject, "outerTerminal">>,
  encoding = "",
  muxOuterImage?: MuxOuterImageContext,
): ProbeResult {
  const selected = recorded.criterionBranch === undefined ? undefined : muxVisualTests.get(recorded.criterionBranch)
  if (target.kind !== "mux" || recorded.status !== "unsupported" || selected === undefined) return recorded
  // #34529 Piece 43 Step 1 & Piece 49 Part 3: lift demotion for iTerm2 images / Sixel / sgr.hidden inside WezTerm
  // ONLY when all conditions hold:
  // (a) stored direct WezTerm control run id matching this WezTerm's version and start-settings hash,
  // (b) that control run proved this feature directly (red + blue for images; hidden text for sgr.hidden), and
  // (c) same-run controls worked (ordinary SGR colour + red/blue agreement for images; plain/inverse/blank/SGR-99 for sgr.hidden).
  // Outer terminal "wezterm" alone never lifts demotion; with any other terminal outside everything stays as it is.
  const isWezTermImageRow =
    selected.featureId === "extensions.iterm2-images" || selected.featureId === "extensions.sixel"
  const isWezTermHiddenRow =
    recorded.featureId === "sgr.hidden" && recorded.criterionBranch === "sgr-attribute-same-run"
  if ((isWezTermImageRow || isWezTermHiddenRow) && target.outerTerminal === "wezterm") {
    const ctrl = muxOuterImage?.control
    const targetFeature: "extensions.iterm2-images" | "extensions.sixel" | "sgr.hidden" = isWezTermHiddenRow
      ? "sgr.hidden"
      : (selected.featureId as "extensions.iterm2-images" | "extensions.sixel")
    const hasControlRun =
      ctrl !== undefined &&
      ctrl.terminalId === "wezterm" &&
      ctrl.controlRunId.trim().length > 0 &&
      ctrl.version.trim().length > 0 &&
      ctrl.configSha256.trim().length > 0 &&
      ctrl.supportedFeatures.includes(targetFeature)
    const versionMatches = hasControlRun && muxOuterImage?.outerVersion === ctrl.version
    const configMatches = hasControlRun && muxOuterImage?.outerConfigSha256 === ctrl.configSha256
    const sameRunControlsVerified = isWezTermHiddenRow ? true : muxOuterImage?.redAndBlueVerified === true
    if (hasControlRun && versionMatches && configMatches && sameRunControlsVerified) {
      const liftNote = isWezTermHiddenRow
        ? `${recorded.reason ? `${recorded.reason}; ` : ""}outer wezterm ${ctrl.version} (config sha256 ${ctrl.configSha256.slice(0, 12)}) proved hidden text (sgr.hidden) directly in stored control run ${ctrl.controlRunId}; same-run plain, inverse, and blank controls worked while SGR 8 stayed visible`
        : `${recorded.reason ? `${recorded.reason}; ` : ""}outer wezterm ${ctrl.version} (config sha256 ${ctrl.configSha256.slice(0, 12)}) proved red and blue images directly in stored control run ${ctrl.controlRunId}; ordinary SGR colour area changed in the same place and red and blue images stayed negative alike`
      const reason = encoding && !liftNote.includes(encoding) ? `Selected ${encoding}; ${liftNote}` : liftNote
      return finalizeProbeResult({ ...recorded, reason })
    }
  }
  // #33630 (@cpo/term 2bbd1a0c): the iTerm2 image row stays open under kitty for one named reason. kitty has no OSC 1337
  // image path (its own direct row reads Unsupported), so neither its screen nor its command record can show a forward.
  const noImagePath = selected.featureId === "extensions.iterm2-images" && target.outerTerminal === "kitty"
  const diagnostic = noImagePath
    ? `${recorded.reason ? `${recorded.reason}; ` : ""}open: kitty, the outer terminal, has no OSC 1337 image path (its own direct row reads Unsupported), so this capture cannot show whether the multiplexer forwarded the image`
    : target.outerTerminal
      ? `${recorded.reason ? `${recorded.reason}; ` : ""}this capture through outer terminal ${target.outerTerminal} cannot separate the multiplexer from its outer terminal`
      : `Missing outer terminal identity: this capture cannot separate the multiplexer from its outer terminal${recorded.reason ? `; ${recorded.reason}` : ""}`
  const reason = encoding && !diagnostic.includes(encoding) ? `Selected ${encoding}; ${diagnostic}` : diagnostic
  return finalizeProbeResult({
    ...recorded,
    reason,
    tests: recorded.tests.map((entry) =>
      entry.id === selected.testId ? { ...entry, status: "probe-todo", assertionRefs: [], reason } : entry,
    ),
  })
}

/** Require app/mux rendered evidence while preserving library cell criteria after execution. */
export function finalizeVisualResult(
  recorded: ProbeResult,
  target: Pick<ProbeSubject, "kind"> & Partial<Pick<ProbeSubject, "outerTerminal">>,
  captures: readonly ObservationFrame[],
  /**
   * 34675 (@cto go-r2-1341): the row's recorded capture-geometry refusal, passed only by a pixel run's collector.
   * When set, a paint row left without rendered evidence raises the named FrameUnavailable diagnostic for the
   * caller to record, instead of an ordinary open result. Absent, nothing is inferred from a missing screenshot.
   */
  captureRefusal?: string,
  /** #34529 Piece 43 Step 1: stored WezTerm control-run witness for mux image negatives. */
  muxOuterImage?: MuxOuterImageContext,
): ProbeResult {
  // #33630 Slice B (@cto 04909b3f, e6fa5a2c), #34529 Piece 131 (a): on Screen and Herdr the four underline-colour
  // rows' outer-row arm is decided by the outer terminal's command record, which takes no frame; their paint criterion
  // is not the evidence there. Keyed to Screen/Herdr as well as the branch, so a later widening of the arm cannot
  // silently exempt another mux (e.g. tmux). A capture-geometry refusal says only that frames could not be cropped;
  // the command record does not depend on them, so it does not unmake this result.
  if (
    target.kind === "mux" &&
    "id" in target &&
    (target.id === "screen" || target.id === "herdr") &&
    recorded.criterionBranch !== undefined &&
    UNDERLINE_COLOUR_OUTER_BRANCHES.has(recorded.criterionBranch)
  ) {
    return recorded
  }
  const encoding = sgrColourEncoding(
    COLOUR_CAPTURE[recorded.featureId]?.edit ??
      RESET_FAMILY_CAPTURE[recorded.featureId]?.seed ??
      (recorded.featureId === "sgr.underline-color-indexed"
        ? UNDERLINE_INDEXED_PHASES.filter((phase) => phase.sequence.includes("\x1b[58:"))
            .map((phase) => phase.sequence)
            .join("")
        : ""),
  )
  if (encoding && recorded.attempt.scope === "probe" && recorded.harnessOutcome === undefined) {
    // A recorder failure after a callback may have lost its wording. Declare the fixture without
    // claiming its bytes were sent; unstarted and harness diagnostics stay generic (CTO #33157).
    const withEncoding = (reason?: string): string =>
      reason?.includes(encoding)
        ? reason
        : `Fixture ${encoding} (declared, not confirmed sent)${reason ? `; ${reason}` : ""}`
    recorded = {
      ...recorded,
      reason: withEncoding(recorded.reason),
      tests: recorded.tests.map((test) =>
        test.reason === undefined ? test : { ...test, reason: withEncoding(test.reason) },
      ),
    }
  }
  // CTO Ask2b: owning callbacks qualify no-change; this finalizer only adds actual subject identity.
  const mux = "id" in target && typeof target.id === "string" ? target.id : undefined
  // 33345 (@cto bb54b152): the seven colour no-setup rows carry the hop suffix on screen and tmux alike.
  const noChangeIds = [
    "extensions.osc9-progress",
    "extensions.osc555-flash",
    "extensions.osc104-reset-palette",
    "extensions.osc110-reset-fg",
    "extensions.osc112-reset-cursor",
    "extensions.osc30001-color-stack-push",
    "extensions.osc30101-color-stack-pop",
    "modes.xtpushcolors",
    "modes.xtpopcolors",
  ]
  const screenKittySupportedColorIds = new Set([
    "extensions.osc104-reset-palette",
    "extensions.osc110-reset-fg",
    "extensions.osc112-reset-cursor",
    "extensions.osc30001-color-stack-push",
    "extensions.osc30101-color-stack-pop",
  ])
  if (
    target.kind === "mux" &&
    (mux === "screen" || mux === "tmux") &&
    recorded.status === "untestable" &&
    noChangeIds.includes(recorded.featureId)
  ) {
    // #34529 Piece 127 (B1): Kitty natively supports OSC 4/10/12/104/110/112/30001/30101;
    // never blame outer Kitty when GNU Screen drops the setup color command.
    const suffix =
      mux === "screen" && target.outerTerminal === "kitty" && screenKittySupportedColorIds.has(recorded.featureId)
        ? "unchanged color setup did not get through screen (outer terminal kitty supports it)"
        : `unchanged effect could have stopped at ${mux} or its outer terminal ${target.outerTerminal ?? "(identity unavailable)"}`
    const reason = `${recorded.reason}; ${suffix}`
    return finalizeProbeResult({
      ...recorded,
      reason,
      tests: recorded.tests.map((test) => (test.id === "declared-untestable" ? { ...test, reason } : test)),
    })
  }
  const hasScreenshot =
    recorded.screenshotRef !== undefined &&
    captures.some((frame) => frame.kind !== "text-cells" && frame.ref === recorded.screenshotRef)
  if (
    recorded.featureId === "modes.reverse-video" &&
    target.kind === "mux" &&
    // #33630 (@cto 7cacdfb5): Screen's outer-record branch is decided by the record and pixels together.
    recorded.criterionBranch !== MUX_OUTER_REVERSE_VIDEO_ROW.branch &&
    recorded.status === "unsupported" &&
    hasScreenshot
  ) {
    // #33036 (@cto case 3): when the multiplexer's own DECRPM 0 accompanies the no-change
    // pixels, attribution no longer needs the outer command trace. The probe records the
    // DA1 parameters that answered beside the 0; tmux answers DA1 in the VT100 class
    // (measured ?1;2;4c beside ?5;0$y, 2026-11-10 tmux 3.8 run), while an outer terminal's
    // DA attributes the 0 to the outer terminal and the negative stays open below.
    const muxId = "id" in target && typeof target.id === "string" ? target.id : undefined
    const witness = recorded.tests.find((entry) => entry.id === "decrpm-zero-witness")
    const da = witness?.reason?.match(/device attributes \?([0-9;]+)c beside it/)?.[1]
    if (muxId === "tmux" && da !== undefined && da.split(";")[0] === "1") {
      return finalizeProbeResult({
        ...recorded,
        reason:
          "tmux reports DEC mode 5 not recognized (DECRPM 0, its own reply) and the frame did not change when it was set.",
      })
    }
    const reason =
      "Open: reverse-video pixels did not change through the mux and its outer terminal. Needed: the outer terminal command trace (the named Kitty --dump-commands reader)."
    return finalizeProbeResult({
      ...recorded,
      reason,
      tests: [
        ...recorded.tests,
        {
          id: "outer-command-reader",
          status: "probe-todo",
          attempt: { scope: "none" },
          assertionRefs: [],
          reason,
        },
      ],
    })
  }
  const selected = recorded.criterionBranch === undefined ? undefined : muxVisualTests.get(recorded.criterionBranch)
  const pixelBranch = selected?.featureId === recorded.featureId && recorded.assertionType === "screenshot"
  if (
    (!visualSgrIds.has(recorded.featureId) && !pixelBranch) ||
    (recorded.status !== "supported" && recorded.status !== "unsupported")
  ) {
    return recorded
  }
  if (target.kind === "lib") return recorded
  // #34274 (@cto a58ca2b5): an app or mux style row stays decided only when its deciding assertion is a
  // screenshot from this run's capture. A frame in the run beside a row decided by its parser reply or cell
  // state does not count: the row is not decided, and the reply stays as a note.
  // #34529 Piece 129 C11: an app's own parser debug log refusing a traced CSI (gradeParserTrace -> buffer_state)
  // decides Unsupported directly without needing a visual capture.
  if (
    recorded.status === "unsupported" &&
    recorded.assertionType === "buffer_state" &&
    target.kind === "term" &&
    Object.hasOwn(TRACED_COMMANDS, recorded.featureId)
  ) {
    return recorded
  }
  if (hasScreenshot && recorded.assertionType === "screenshot") {
    return finalizeMuxVisualNegative(recorded, target, encoding, muxOuterImage)
  }
  // #33165 (@cto f2adcbf3): a paint row is decided by what is painted. A DECRQSS status reply alone never
  // decides it; the reply stays in the record and the cell is not decided.
  const diagnostic =
    recorded.assertionType === "query_reply" ? SGR_STATUS_REPLY_ONLY : "visual effect not observed in this run"
  const prior = recorded.reason?.includes(encoding)
    ? recorded.reason
    : `Selected ${encoding}${recorded.reason ? `; ${recorded.reason}` : ""}`
  const reason = encoding ? `${prior}; ${diagnostic}` : diagnostic
  if (captureRefusal) throw refusedCaptureError(reason, captureRefusal)
  return finalizeProbeResult({
    ...recorded,
    reason,
    tests: [
      ...recorded.tests,
      { id: "visual", status: "probe-todo", attempt: { scope: "none" }, assertionRefs: [], reason },
    ],
  })
}
