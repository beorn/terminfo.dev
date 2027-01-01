/**
 * Fast macOS ScreenCaptureKit stream probe and pure grader for `modes.decsclm` (smooth scrolling, mode 4)
 * (#34529 Piece 64 Commit 2).
 *
 * Order in one stream over our own window (cursor hidden):
 *   blank screen check (0 marker pixels); baseline marker at bottom ("before") -> 9-line scroll ("after");
 *   DECRPM check for mode 4 after setting CSI ? 4 h; then 3 pairs of (off, on) with order changed once:
 *     Pair 1: [off, on], Pair 2: [on, off], Pair 3: [off, on].
 *   Per picture: how many pixels the nine lines have moved (`beforeY - frame.markerY`).
 *
 * Rules:
 * - YES: with mode on, at least 2 pictures in EVERY pair show the lines strictly between the old and the new place,
 *   and with mode off NONE does.
 * - NO: in all 3 pairs, the lines go straight from the old place to the new one, on and off alike, with no gap
 *   over 40 ms around the jump — ONLY when the app itself doesn't name mode 4 in DECRPM (ruling of Dec 30 18:56);
 *   otherwise open.
 * - Lines glide with mode off too: OPEN, recording `glidedWithModeOff: true` and the deciding picture refs.
 * - Failed/unknown/decode-failed frames or missing marker or stopped stream or prompt: OPEN, never falls back
 *   to single-picture capture for a No.
 */

import type { MacOsc555RetainedPicture, MacStreamFrameStatus } from "./mac-osc555-stream.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export type MacSmoothScrollDecrpmPs = 0 | 1 | 2 | 3 | 4

export const MAC_SMOOTH_SCROLL_PAIRS = 3
export const MAC_SMOOTH_SCROLL_LINES = 9
export const MAC_SMOOTH_SCROLL_MAX_GAP_MS = 40
export const MAC_SMOOTH_SCROLL_MIN_INTERMEDIATE = 2
export const MAC_SMOOTH_SCROLL_MIN_MOVE_PX = 20
export const MAC_SMOOTH_SCROLL_POS_TOL_PX = 2
export const MAC_SMOOTH_SCROLL_SETTLE_MS = 150
/** VS Code's window was still changing 134 ms after the first scroll (run 53054856950), so both still pictures get longer. */
export const MAC_SMOOTH_SCROLL_STILL_MS = 500
/** VS Code redrew its own window for 1,013 ms after the first pictures (run 53043145279), so the test starts later. */
export const MAC_SMOOTH_SCROLL_REST_MS = 2500
export const MAC_SMOOTH_SCROLL_TRIAL_WINDOW_MS = 350
export const MAC_SMOOTH_SCROLL_MARKER_RGB: readonly [number, number, number] = [255, 0, 255]

/** Three pairs of `(off, on)` with the order changed once in pair 2. */
export const MAC_SMOOTH_SCROLL_PAIR_ORDERS: readonly (readonly [boolean, boolean])[] = [
  [false, true],
  [true, false],
  [false, true],
]

export interface MacSmoothScrollFrameSummary {
  readonly index: number
  readonly status: MacStreamFrameStatus
  readonly tMs: number
  /** Harder-bound capture start/end times on pull readers (PrintWindow: before=blank, after=marker, #34529 Piece 74). */
  readonly tBeforeMs?: number
  readonly tAfterMs?: number
  readonly displayMs: number | null
  readonly receivedMs: number
  readonly sha256: string | null
  readonly markerY: number | null
  readonly markerPixels: number | null
}

export interface MacSmoothScrollTrialTiming {
  readonly pair: number
  readonly modeOn: boolean
  readonly orderIndex: 0 | 1
  readonly beforeSettleStartMs: number
  readonly sentMs: number
  readonly posBeforeAnswered: boolean
  readonly posAfterAnswered: boolean
  readonly endMs: number
}

export interface MacSmoothScrollStreamInput {
  readonly permission: boolean
  readonly promptDetected: boolean | null
  readonly streamStopped: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly startedAtEpochMs?: number
  readonly snapshot: MacSmoothScrollDecrpmPs | null
  readonly snapshotEndAnswered: boolean
  /** The source line that shows this very version only stores mode 4 (SCROLL_MODE_READ in helpers.ts). */
  readonly modeSourceRead?: string
  readonly afterSet: MacSmoothScrollDecrpmPs | null
  readonly afterSetEndAnswered: boolean
  readonly blankStartMs: number
  readonly blankEndMs: number
  readonly beforeStartMs: number
  readonly beforeEndMs: number
  readonly afterStartMs: number
  readonly afterEndMs: number
  readonly beforeY: number | null
  readonly afterY: number | null
  readonly frames: readonly MacSmoothScrollFrameSummary[]
  readonly trials: readonly MacSmoothScrollTrialTiming[]
  readonly beforePicture: MacOsc555RetainedPicture | null
  readonly afterPicture: MacOsc555RetainedPicture | null
  readonly midOnPicture: MacOsc555RetainedPicture | null
  readonly midOffPicture: MacOsc555RetainedPicture | null
}

export interface MacSmoothScrollTrialEvaluation {
  readonly pair: number
  readonly modeOn: boolean
  readonly orderIndex: 0 | 1
  readonly startedAtOld: boolean
  readonly reachedNew: boolean
  readonly intermediateFrames: number
  readonly intermediateMovedPx: readonly number[]
  readonly jumpGapMs: number | null
  readonly frameCount: number
  readonly unknownFrames: number
  readonly outOfRangeFrames: number
  readonly posBeforeAnswered: boolean
  readonly posAfterAnswered: boolean
}

export interface MacSmoothScrollVerdict {
  readonly outcome: "supported" | "unsupported" | "open"
  readonly reason: string
  readonly glidedWithModeOff: boolean
  readonly totalMovePx: number | null
  readonly maxJumpGapMs: number | null
  readonly trials: readonly MacSmoothScrollTrialEvaluation[]
  readonly evidence: Record<string, unknown>
  readonly observedEvidence: Record<string, unknown>
}

const SHA256_HEX = /^[0-9a-f]{64}$/
const SCREENSHOT_REF = /^sha256:[0-9a-f]{64}$/

type FramePosition = "old" | "intermediate" | "new" | "out-of-range" | "no-marker" | "unknown"

interface AnnotatedScrollFrame {
  readonly frame: MacSmoothScrollFrameSummary
  readonly movedPx: number | null
  readonly position: FramePosition
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100
}

function validPicture(pic: MacOsc555RetainedPicture | null): pic is MacOsc555RetainedPicture {
  return (
    pic !== null &&
    SCREENSHOT_REF.test(pic.ref) &&
    SHA256_HEX.test(pic.pixelsSha256) &&
    Number.isFinite(pic.tMs) &&
    Number.isFinite(pic.capturedAt) &&
    pic.capturedAt >= 0
  )
}

function classifyMovedPx(movedPx: number, totalMovePx: number): "old" | "intermediate" | "new" | "out-of-range" {
  if (Math.abs(movedPx) <= MAC_SMOOTH_SCROLL_POS_TOL_PX) return "old"
  if (Math.abs(movedPx - totalMovePx) <= MAC_SMOOTH_SCROLL_POS_TOL_PX) return "new"
  if (movedPx > MAC_SMOOTH_SCROLL_POS_TOL_PX && movedPx < totalMovePx - MAC_SMOOTH_SCROLL_POS_TOL_PX) {
    return "intermediate"
  }
  return "out-of-range"
}

/**
 * Annotate every frame with its vertical pixel movement `beforeY - markerY` and position class.
 * - `"complete"` with valid 64-hex `sha256` and finite `markerY`: computes exact `movedPx` and position.
 * - `"complete"` with valid 64-hex `sha256` and `markerY === null`: `"no-marker"` (e.g. cleared screen not yet painted).
 * - `"complete"` with missing/invalid `sha256` or non-finite `markerY`: `"unknown"`.
 * - `"idle"` (explicitly reported by SCStream): carries forward the last complete frame's position/movedPx
 *   ONLY when a prior complete frame existed; otherwise `"unknown"`.
 * - Any other status (`"decode-failed"`, `"blank"`, `"suspended"`, `"started"`, `"stopped"`, `"unknown"`):
 *   ALWAYS `"unknown"`, NEVER `"unchanged"`.
 */
function annotateScrollFrames(
  frames: readonly MacSmoothScrollFrameSummary[],
  beforeY: number,
  totalMovePx: number,
): readonly AnnotatedScrollFrame[] {
  const sorted = [...frames].sort((a, b) => (a.tMs !== b.tMs ? a.tMs - b.tMs : a.index - b.index))
  let lastComplete: { movedPx: number | null; position: Exclude<FramePosition, "unknown"> } | undefined
  const out: AnnotatedScrollFrame[] = []
  for (const frame of sorted) {
    if (!Number.isFinite(frame.tMs) || frame.tMs < 0) {
      out.push({ frame, movedPx: null, position: "unknown" })
      continue
    }
    if (frame.status === "complete") {
      if (frame.sha256 === null || !SHA256_HEX.test(frame.sha256)) {
        out.push({ frame, movedPx: null, position: "unknown" })
      } else if (frame.markerY === null) {
        lastComplete = { movedPx: null, position: "no-marker" }
        out.push({ frame, movedPx: null, position: "no-marker" })
      } else if (Number.isFinite(frame.markerY)) {
        const movedPx = roundTwo(beforeY - frame.markerY)
        const position = classifyMovedPx(movedPx, totalMovePx)
        lastComplete = { movedPx, position }
        out.push({ frame, movedPx, position })
      } else {
        out.push({ frame, movedPx: null, position: "unknown" })
      }
      continue
    }
    if (frame.status === "idle") {
      if (lastComplete !== undefined) {
        out.push({ frame, movedPx: lastComplete.movedPx, position: lastComplete.position })
      } else {
        out.push({ frame, movedPx: null, position: "unknown" })
      }
      continue
    }
    out.push({ frame, movedPx: null, position: "unknown" })
  }
  return out
}

/**
 * Largest gap around the jump: from `sentMs` (and the frame immediately before `sentMs`, if any) through the
 * first `"new"` frame after `sentMs`. Guarantees no >40 ms blind gap hides intermediate frames around the jump.
 */
function maxGapAroundJump(
  allFrames: readonly AnnotatedScrollFrame[],
  trialFrames: readonly AnnotatedScrollFrame[],
  sentMs: number,
  firstNewIdx: number,
): number | null {
  if (firstNewIdx < 0 || trialFrames.length === 0) return null
  const slice = trialFrames.slice(0, firstNewIdx + 1)
  let prevBefore: AnnotatedScrollFrame | undefined
  for (const item of allFrames) {
    if (item.frame.tMs < sentMs) prevBefore = item
    else break
  }
  let maxGap = 0
  const first = slice[0]!
  const lead = first.frame.tMs - sentMs
  if (lead > maxGap) maxGap = lead
  if (prevBefore !== undefined) {
    const across = first.frame.tMs - prevBefore.frame.tMs
    if (across > maxGap) maxGap = across
  }
  for (let i = 1; i < slice.length; i += 1) {
    const gap = slice[i]!.frame.tMs - slice[i - 1]!.frame.tMs
    if (gap > maxGap) maxGap = gap
  }
  return roundTwo(maxGap)
}

/** Pure grader for Piece 64 Commit 2 (`modes.decsclm` via macOS `SCStream`). */
export function gradeMacSmoothScrollStream(input: MacSmoothScrollStreamInput): MacSmoothScrollVerdict {
  const totalMovePx =
    input.beforeY !== null && input.afterY !== null && Number.isFinite(input.beforeY) && Number.isFinite(input.afterY)
      ? roundTwo(input.beforeY - input.afterY)
      : null

  const compactFrames = input.frames.map((f) => ({
    index: f.index,
    status: f.status,
    tMs: f.tMs,
    sha256: f.sha256,
    movedPx:
      input.beforeY !== null && f.markerY !== null && Number.isFinite(f.markerY)
        ? roundTwo(input.beforeY - f.markerY)
        : null,
  }))

  const summaryEvidence = (
    trials: readonly MacSmoothScrollTrialEvaluation[],
    maxJumpGapMs: number | null,
    glidedWithModeOff: boolean,
    includeMidOn: boolean,
  ): Record<string, unknown> => ({
    reader: "scstream-smooth-scroll",
    permission: input.permission,
    promptDetected: input.promptDetected,
    streamStopped: input.streamStopped,
    ...(input.errorCode !== null && { errorCode: input.errorCode }),
    ...(input.refusal !== null && { refusal: input.refusal }),
    snapshot: input.snapshot,
    snapshotEndAnswered: input.snapshotEndAnswered,
    afterSet: input.afterSet,
    afterSetEndAnswered: input.afterSetEndAnswered,
    beforeY: input.beforeY,
    afterY: input.afterY,
    totalMovePx,
    ...(validPicture(input.beforePicture) && { beforeRef: input.beforePicture.ref }),
    ...(validPicture(input.afterPicture) && { afterRef: input.afterPicture.ref }),
    ...(includeMidOn && validPicture(input.midOnPicture) && { midOnRef: input.midOnPicture.ref }),
    ...(glidedWithModeOff && validPicture(input.midOffPicture) && { midOffRef: input.midOffPicture.ref }),
    glidedWithModeOff,
    maxJumpGapMs,
    frameCount: input.frames.length,
    trials,
  })
  const fullEvidence = (
    trials: readonly MacSmoothScrollTrialEvaluation[],
    maxJumpGapMs: number | null,
    glidedWithModeOff: boolean,
    includeMidOn: boolean,
  ): Record<string, unknown> => ({
    ...summaryEvidence(trials, maxJumpGapMs, glidedWithModeOff, includeMidOn),
    ...(input.startedAtEpochMs !== undefined && { startedAtEpochMs: input.startedAtEpochMs }),
    frames: compactFrames,
  })

  const open = (
    reason: string,
    trials: readonly MacSmoothScrollTrialEvaluation[] = [],
    maxJumpGapMs: number | null = null,
    glidedWithModeOff = false,
  ): MacSmoothScrollVerdict => ({
    outcome: "open",
    reason,
    glidedWithModeOff,
    totalMovePx,
    maxJumpGapMs,
    trials,
    evidence: fullEvidence(trials, maxJumpGapMs, glidedWithModeOff, false),
    observedEvidence: summaryEvidence(trials, maxJumpGapMs, glidedWithModeOff, false),
  })

  if (input.promptDetected === true) {
    return open(`Smooth scrolling stream ended: macOS prompt appeared (${input.refusal ?? "prompt detected"})`)
  }
  if (!input.permission) {
    return open(
      `Smooth scrolling stream ended: Screen Recording permission absent (${input.refusal ?? "no permission"})`,
    )
  }
  if (input.streamStopped) {
    return open(`Smooth scrolling stream ended early (${input.refusal ?? `error ${String(input.errorCode)}`})`)
  }
  if (input.refusal !== null) {
    return open(`Smooth scrolling stream refused: ${input.refusal}`)
  }

  // Verify blank screen had zero marker pixels and zero unknown/decode-failed frames.
  const blankFrames = input.frames.filter((f) => f.tMs >= input.blankStartMs && f.tMs <= input.blankEndMs)
  if (blankFrames.some((f) => f.status !== "complete" && f.status !== "idle")) {
    return open("Smooth scrolling stream received an unknown or undecodable frame during the blank-screen check")
  }
  if (!blankFrames.some((f) => f.status === "complete")) {
    return open("Smooth scrolling stream did not observe a complete blank screen before painting the marker")
  }
  if (blankFrames.some((f) => f.status === "complete" && (f.markerPixels ?? 0) > 0)) {
    return open("Smooth scrolling marker color was already visible on the blank window")
  }

  if (totalMovePx === null || totalMovePx < MAC_SMOOTH_SCROLL_MIN_MOVE_PX) {
    return open(
      `Smooth scrolling baseline did not move nine lines by at least ${MAC_SMOOTH_SCROLL_MIN_MOVE_PX} px (measured ${String(totalMovePx)} px)`,
    )
  }
  if (!validPicture(input.beforePicture) || !validPicture(input.afterPicture)) {
    return open("Smooth scrolling stream is missing the stored before or after picture")
  }

  const sortedFrames = [...input.frames].sort((a, b) => (a.tMs !== b.tMs ? a.tMs - b.tMs : a.index - b.index))
  const hasFrameAtTMs = (tMs: number) => sortedFrames.some((f) => f.tMs === tMs)
  const checkSettledPhase = (
    label: "before" | "after",
    startMs: number,
    endMs: number,
    expectedY: number,
    expectedPic: MacOsc555RetainedPicture,
  ): string | null => {
    const phaseFrames = sortedFrames.filter((f) => f.tMs >= startMs && f.tMs <= endMs)
    if (
      phaseFrames.some(
        (f) =>
          (f.status !== "complete" && f.status !== "idle") ||
          (f.status === "complete" && (f.sha256 === null || !SHA256_HEX.test(f.sha256))),
      )
    ) {
      return `Smooth scrolling stream received an unknown or undecodable frame during the ${label} phase`
    }
    const complete = phaseFrames.filter((f) => f.status === "complete")
    const last = complete[complete.length - 1]
    // The stream's own "idle" behind the last picture says that nothing has changed since it.
    const idleBehind = last !== undefined && phaseFrames[phaseFrames.length - 1] !== last
    if (last === undefined || (complete.length < 2 && !idleBehind)) {
      return `Smooth scrolling stream recorded no settled picture during the ${label} phase`
    }
    if (!idleBehind && complete[complete.length - 2]!.sha256 !== last.sha256) {
      return `Smooth scrolling stream last two complete ${label} pictures did not match`
    }
    if (last.markerY === null || !Number.isFinite(last.markerY)) {
      return `Smooth scrolling ${label} phase ended without the marker`
    }
    if (Math.abs(last.markerY - expectedY) > 0.01 || expectedPic.pixelsSha256 !== last.sha256) {
      return `Smooth scrolling stored ${label} picture did not match the settled ${label} phase`
    }
    return null
  }
  const beforePhaseErr = checkSettledPhase(
    "before",
    input.beforeStartMs,
    input.beforeEndMs,
    input.beforeY!,
    input.beforePicture,
  )
  if (beforePhaseErr !== null) return open(beforePhaseErr)
  const afterPhaseErr = checkSettledPhase(
    "after",
    input.afterStartMs,
    input.afterEndMs,
    input.afterY!,
    input.afterPicture,
  )
  if (afterPhaseErr !== null) return open(afterPhaseErr)
  if (
    !hasFrameAtTMs(input.beforePicture.tMs) ||
    !hasFrameAtTMs(input.afterPicture.tMs) ||
    !(input.beforePicture.tMs < input.afterPicture.tMs) ||
    !(input.beforePicture.capturedAt < input.afterPicture.capturedAt)
  ) {
    return open(
      "Smooth scrolling before and after picture timestamps are not strictly increasing or missing from frames",
    )
  }

  // Verify 3 pairs, each having one off and one on, and order changed at least once across pairs.
  if (input.trials.length !== MAC_SMOOTH_SCROLL_PAIRS * 2) {
    return open(
      `Smooth scrolling stream ran ${input.trials.length} trials instead of ${MAC_SMOOTH_SCROLL_PAIRS * 2} (three off/on pairs)`,
    )
  }
  const firstOrders = new Set<boolean>()
  for (let pair = 1; pair <= MAC_SMOOTH_SCROLL_PAIRS; pair += 1) {
    const pairTrials = input.trials.filter((t) => t.pair === pair)
    if (pairTrials.length !== 2 || !pairTrials.some((t) => t.modeOn) || !pairTrials.some((t) => !t.modeOn)) {
      return open(`Smooth scrolling pair ${pair} does not contain one mode-off and one mode-on trial`)
    }
    const first = pairTrials.find((t) => t.orderIndex === 0)
    if (!first) return open(`Smooth scrolling pair ${pair} lacks orderIndex 0`)
    firstOrders.add(first.modeOn)
  }
  if (firstOrders.size < 2) {
    return open("Smooth scrolling pairs did not reverse off/on order at least once")
  }

  const annotated = annotateScrollFrames(input.frames, input.beforeY!, totalMovePx)
  const trialEvals: MacSmoothScrollTrialEvaluation[] = []
  let overallMaxJumpGapMs: number | null = null

  for (const trial of input.trials) {
    const preFrames = annotated.filter((a) => a.frame.tMs >= trial.beforeSettleStartMs && a.frame.tMs < trial.sentMs)
    const winFrames = annotated.filter((a) => a.frame.tMs >= trial.sentMs && a.frame.tMs <= trial.endMs)
    // In preFrames, a complete picture without the marker just means "not painted yet" after clearing the screen;
    // only failed/undecodable frames count as unknown there. During the scroll window (winFrames), losing the marker
    // is unknown.
    const unknownFrames =
      preFrames.filter((a) => a.position === "unknown").length +
      winFrames.filter((a) => a.position === "unknown" || a.position === "no-marker").length
    const outOfRangeFrames = winFrames.filter((a) => a.position === "out-of-range").length

    const lastPre = preFrames[preFrames.length - 1]
    const startedAtOld = lastPre !== undefined && lastPre.position === "old"

    const firstNewIdx = winFrames.findIndex((a) => a.position === "new")
    const reachedNew = firstNewIdx >= 0 && winFrames[winFrames.length - 1]?.position === "new"

    // Only `.complete` frames count as intermediate pictures (never count repeated `.idle` as a second picture!).
    const intermediateComplete = winFrames.filter((a) => a.frame.status === "complete" && a.position === "intermediate")
    const jumpGapMs = maxGapAroundJump(annotated, winFrames, trial.sentMs, firstNewIdx)
    if (jumpGapMs !== null && (overallMaxJumpGapMs === null || jumpGapMs > overallMaxJumpGapMs)) {
      overallMaxJumpGapMs = jumpGapMs
    }

    trialEvals.push({
      pair: trial.pair,
      modeOn: trial.modeOn,
      orderIndex: trial.orderIndex,
      startedAtOld,
      reachedNew,
      intermediateFrames: intermediateComplete.length,
      intermediateMovedPx: intermediateComplete.map((a) => a.movedPx!),
      jumpGapMs,
      frameCount: winFrames.length,
      unknownFrames,
      outOfRangeFrames,
      posBeforeAnswered: trial.posBeforeAnswered,
      posAfterAnswered: trial.posAfterAnswered,
    })
  }

  // Hard open gates:
  const badUnknown = trialEvals.find((t) => t.unknownFrames > 0)
  if (badUnknown) {
    return open(
      `Smooth scrolling stream received ${badUnknown.unknownFrames} unknown or undecodable frame(s) in pair ${badUnknown.pair} (${badUnknown.modeOn ? "mode on" : "mode off"})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }
  const badRange = trialEvals.find((t) => t.outOfRangeFrames > 0)
  if (badRange) {
    return open(
      `Smooth scrolling marker moved outside the nine-line span in pair ${badRange.pair} (${badRange.modeOn ? "mode on" : "mode off"})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }
  const badPos = trialEvals.find((t) => !t.posBeforeAnswered || !t.posAfterAnswered)
  if (badPos) {
    return open(
      `Smooth scrolling cursor position question went unanswered in pair ${badPos.pair} (${badPos.modeOn ? "mode on" : "mode off"})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }
  const badStartOrEnd = trialEvals.find((t) => !t.startedAtOld || !t.reachedNew)
  if (badStartOrEnd) {
    const why = !badStartOrEnd.startedAtOld ? "did not start at the bottom marker" : "did not reach nine lines up"
    return open(
      `Smooth scrolling pair ${badStartOrEnd.pair} (${badStartOrEnd.modeOn ? "mode on" : "mode off"}) ${why}`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }

  const offTrials = trialEvals.filter((t) => !t.modeOn)
  const onTrials = trialEvals.filter((t) => t.modeOn)

  // Rule 4: lines glide with mode off too -> OPEN (flagging glidedWithModeOff for the operator/CPO line with pictures).
  const offGlide = offTrials.find((t) => t.intermediateFrames > 0)
  if (offGlide) {
    return open(
      `Smooth scrolling stayed open: lines glided with mode 4 off too (${offGlide.intermediateFrames} intermediate picture(s) in pair ${offGlide.pair})`,
      trialEvals,
      overallMaxJumpGapMs,
      true,
    )
  }

  // Rule 2 — YES: with mode on, >= 2 intermediate pictures in EVERY pair, and with mode off NONE does.
  if (onTrials.every((t) => t.intermediateFrames >= MAC_SMOOTH_SCROLL_MIN_INTERMEDIATE)) {
    if (input.snapshot === 4 || input.afterSet === 4) {
      return open(
        "Smooth scrolling pictures showed intermediate motion with mode 4 on, contradicting DECRPM permanently reset (Ps=4)",
        trialEvals,
        overallMaxJumpGapMs,
      )
    }
    if (!validPicture(input.midOnPicture)) {
      return open(
        "Smooth scrolling saw intermediate pictures in all three pairs with mode 4 on, but has no stored intermediate picture",
        trialEvals,
        overallMaxJumpGapMs,
      )
    }
    if (
      !hasFrameAtTMs(input.midOnPicture.tMs) ||
      !(input.afterPicture.tMs < input.midOnPicture.tMs) ||
      !(input.afterPicture.capturedAt < input.midOnPicture.capturedAt)
    ) {
      return open(
        "Smooth scrolling intermediate picture timestamp is not later than the after picture or missing from frames",
        trialEvals,
        overallMaxJumpGapMs,
      )
    }
    return {
      outcome: "supported",
      reason: `With mode 4 on, at least two pictures in every pair showed the nine lines between the old and new places (${totalMovePx} px), and with mode 4 off none did.`,
      glidedWithModeOff: false,
      totalMovePx,
      maxJumpGapMs: overallMaxJumpGapMs,
      trials: trialEvals,
      evidence: fullEvidence(trialEvals, overallMaxJumpGapMs, false, true),
      observedEvidence: summaryEvidence(trialEvals, overallMaxJumpGapMs, false, true),
    }
  }

  // Partial intermediate motion with mode on (e.g. only 1 intermediate picture, or only some pairs) -> OPEN.
  const anyOnMid = onTrials.find((t) => t.intermediateFrames > 0)
  if (anyOnMid) {
    return open(
      `Smooth scrolling saw fewer than ${MAC_SMOOTH_SCROLL_MIN_INTERMEDIATE} intermediate pictures in every mode-on pair (pair ${anyOnMid.pair} saw ${anyOnMid.intermediateFrames})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }

  // Rule 3 — NO: straight from old to new in all 3 pairs (on and off alike), max jump gap <= 40 ms,
  // AND only where the app itself doesn't name mode 4 in DECRPM (ruling of Dec 30 18:56).
  const bigGap = trialEvals.find((t) => t.jumpGapMs === null || t.jumpGapMs > MAC_SMOOTH_SCROLL_MAX_GAP_MS)
  if (bigGap) {
    return open(
      `Smooth scrolling had a ${String(bigGap.jumpGapMs)} ms gap around the jump in pair ${bigGap.pair} (${bigGap.modeOn ? "mode on" : "mode off"}, limit ${MAC_SMOOTH_SCROLL_MAX_GAP_MS} ms)`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }

  const claimed = [input.snapshot, input.afterSet].some((ps) => ps === 1 || ps === 2 || ps === 3)
  if (claimed && !input.modeSourceRead) {
    return open(
      `Smooth scrolling lines jumped in all three pairs (max jump gap ${overallMaxJumpGapMs} ms <= ${MAC_SMOOTH_SCROLL_MAX_GAP_MS} ms), but the app names mode 4 in DECRPM (snapshot=${String(input.snapshot)}, afterSet=${String(input.afterSet)})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }
  if (
    (input.snapshot === null && !input.snapshotEndAnswered) ||
    (input.afterSet === null && !input.afterSetEndAnswered)
  ) {
    return open(
      `Smooth scrolling DECRPM query received neither a mode-4 reply nor the end marker (snapshotEndAnswered=${String(input.snapshotEndAnswered)}, afterSetEndAnswered=${String(input.afterSetEndAnswered)})`,
      trialEvals,
      overallMaxJumpGapMs,
    )
  }

  return {
    outcome: "unsupported",
    reason: `In all three pairs (off/on order reversed once), the nine lines jumped straight from the old place to the new one (${totalMovePx} px) on and off alike with max gap ${overallMaxJumpGapMs} ms <= ${MAC_SMOOTH_SCROLL_MAX_GAP_MS} ms, and ${claimed ? `the app names mode 4 but does nothing with it (${input.modeSourceRead})` : "the app does not name mode 4"}.`,
    glidedWithModeOff: false,
    totalMovePx,
    maxJumpGapMs: overallMaxJumpGapMs,
    trials: trialEvals,
    evidence: fullEvidence(trialEvals, overallMaxJumpGapMs, false, false),
    observedEvidence: summaryEvidence(trialEvals, overallMaxJumpGapMs, false, false),
  }
}

function parseDecrpmReply(raw: string, mode: number): MacSmoothScrollDecrpmPs | null {
  const match = new RegExp(`\\x1b\\[\\?${mode};(\\d+)\\$y`).exec(raw)
  if (!match) return null
  const ps = Number.parseInt(match[1]!, 10)
  return ps === 0 || ps === 1 || ps === 2 || ps === 3 || ps === 4 ? ps : null
}

/**
 * Run the Piece 64 Commit 2 fast-picture stream for `modes.decsclm` (smooth scrolling, mode 4) on macOS.
 * Never falls back to single-picture capture on stream failure.
 */
export async function macSmoothScrollStreamResult(
  ctx: TermProbeSource,
  snapshot: MacSmoothScrollDecrpmPs | null,
  snapshotEndAnswered: boolean,
  modeSourceRead?: string,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macSmoothScrollStream
  if (!driver) {
    return {
      pass: false,
      tests: [{ id: "criterion", status: "probe-todo", reason: "modes.decsclm: macOS fast stream unavailable" }],
    }
  }
  const grid = await driver.readGrid()
  if (!grid) {
    return {
      pass: false,
      tests: [{ id: "criterion", status: "probe-todo", reason: "modes.decsclm: macOS terminal grid unavailable" }],
    }
  }
  if (grid.rows < 10) {
    return {
      pass: false,
      tests: [{ id: "criterion", status: "probe-todo", reason: "modes.decsclm: terminal has fewer than 10 rows" }],
    }
  }

  const waitMs = driver.waitMs
  const nowEpochMs = driver.epochNow
  const settleMs = driver.settleMs ?? MAC_SMOOTH_SCROLL_SETTLE_MS
  const stillMs = driver.settleMs ?? MAC_SMOOTH_SCROLL_STILL_MS
  const trialWindowMs = driver.trialWindowMs ?? MAC_SMOOTH_SCROLL_TRIAL_WINDOW_MS
  const off = "\x1b[?4l"
  const on = "\x1b[?4h"
  const [mr, mg, mb] = MAC_SMOOTH_SCROLL_MARKER_RGB
  const markerWidth = Math.min(12, Math.max(4, grid.cols - 3))
  const paintBottom = `\x1b[2J\x1b[${grid.rows};2H\x1b[48;2;${mr};${mg};${mb}m${" ".repeat(markerWidth)}\x1b[0m\r`
  const scrollNine = "\n".repeat(MAC_SMOOTH_SCROLL_LINES)

  let afterSet: MacSmoothScrollDecrpmPs | null = null
  let afterSetEndAnswered = false
  try {
    ctx.write(`\x1b[?25l\x1b[0m${off}\x1b[2J\x1b[H`)
    await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)

    let sessionStartedAtEpochMs = 0
    const streamResult = await driver.run(async (session) => {
      sessionStartedAtEpochMs = session.startedAtEpochMs
      const clockMs = () => nowEpochMs() - session.startedAtEpochMs

      // 1. Let the window come to rest, then verify that it has 0 marker pixels.
      session.mark("idle")
      await waitMs(MAC_SMOOTH_SCROLL_REST_MS)
      session.mark("blank")
      const blankStartMs = clockMs()
      await waitMs(Math.min(100, settleMs))
      const blankEndMs = clockMs()
      session.mark("idle")

      // 2. Baseline old place ("before") and new place ("after", 9 lines up).
      ctx.write(paintBottom)
      await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
      session.mark("before")
      const beforeStartMs = clockMs()
      await waitMs(stillMs)
      const beforeEndMs = clockMs()
      session.mark("idle")

      ctx.write(scrollNine)
      await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
      session.mark("after")
      const afterStartMs = clockMs()
      await waitMs(stillMs)
      const afterEndMs = clockMs()
      session.mark("idle")

      // 3. Query DECRPM for mode 4 after setting CSI ? 4 h (ruling of Dec 30 18:56).
      ctx.write(on)
      const decrpmOutcome = await ctx.queryWithSentinelOutcome("\x1b[?4$p", /\x1b\[\?4;\d+\$y/, 2000)
      afterSet = parseDecrpmReply(decrpmOutcome.raw, 4)
      afterSetEndAnswered = decrpmOutcome.reason === "reply" || decrpmOutcome.reason === "sentinel"

      // 4. Three pairs of (off, on), reversing order in pair 2.
      const trials: MacSmoothScrollTrialTiming[] = []
      for (let pairIdx = 0; pairIdx < MAC_SMOOTH_SCROLL_PAIR_ORDERS.length; pairIdx += 1) {
        const pairNum = pairIdx + 1
        const order = MAC_SMOOTH_SCROLL_PAIR_ORDERS[pairIdx]!
        for (let orderIndex = 0; orderIndex < 2; orderIndex += 1) {
          const modeOn = order[orderIndex]!
          session.mark("idle")
          ctx.write(`${modeOn ? on : off}${paintBottom}`)
          const posBefore = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const beforeSettleStartMs = clockMs()
          await waitMs(settleMs)

          session.mark(modeOn ? "scroll-on" : "scroll-off")
          const sentMs = clockMs()
          ctx.write(scrollNine)
          const posAfter = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remaining = sentMs + trialWindowMs - clockMs()
          if (remaining > 0) await waitMs(remaining)
          const endMs = clockMs()

          trials.push({
            pair: pairNum,
            modeOn,
            orderIndex: orderIndex as 0 | 1,
            beforeSettleStartMs,
            sentMs,
            posBeforeAnswered: posBefore.match !== null,
            posAfterAnswered: posAfter.match !== null,
            endMs,
          })
        }
      }
      session.mark("idle")
      return {
        blankStartMs,
        blankEndMs,
        beforeStartMs,
        beforeEndMs,
        afterStartMs,
        afterEndMs,
        afterSet,
        afterSetEndAnswered,
        trials,
      }
    })

    const startedAtEpochMs = streamResult.startedAtEpochMs ?? sessionStartedAtEpochMs
    const verdict = gradeMacSmoothScrollStream({
      ...streamResult,
      startedAtEpochMs,
      snapshot,
      snapshotEndAnswered,
      ...(modeSourceRead !== undefined && { modeSourceRead }),
      afterSet: streamResult.afterSet,
      afterSetEndAnswered: streamResult.afterSetEndAnswered,
    })

    if (verdict.outcome === "open") {
      if (
        verdict.glidedWithModeOff &&
        streamResult.beforePicture &&
        streamResult.afterPicture &&
        streamResult.beforePicture.capturedAt < streamResult.afterPicture.capturedAt
      ) {
        const glideFrames: ObservationFrame[] = [
          {
            role: "control",
            ref: streamResult.beforePicture.ref,
            capturedAt: streamResult.beforePicture.capturedAt,
            label: "modes.decsclm: marker at bottom (mode-off glide)",
            pixelsDigest: `sha256:${streamResult.beforePicture.pixelsSha256}`,
          },
          {
            role: "control",
            ref: streamResult.afterPicture.ref,
            capturedAt: streamResult.afterPicture.capturedAt,
            label: "modes.decsclm: marker nine lines up (mode-off glide)",
            pixelsDigest: `sha256:${streamResult.afterPicture.pixelsSha256}`,
          },
        ]
        if (
          streamResult.midOffPicture &&
          streamResult.afterPicture.capturedAt < streamResult.midOffPicture.capturedAt
        ) {
          glideFrames.push({
            role: "target",
            ref: streamResult.midOffPicture.ref,
            capturedAt: streamResult.midOffPicture.capturedAt,
            label: "modes.decsclm: mode 4 off intermediate scroll position",
            pixelsDigest: `sha256:${streamResult.midOffPicture.pixelsSha256}`,
          })
        }
        await driver.commitFrames?.(glideFrames)
      }
      return {
        pass: false,
        note: verdict.reason,
        response: JSON.stringify(verdict.evidence),
        tests: [{ id: "criterion", status: "probe-todo", reason: verdict.reason }],
      }
    }

    const supported = verdict.outcome === "supported"
    const beforePic = streamResult.beforePicture!
    const afterPic = streamResult.afterPicture!
    const beforeFrame: ObservationFrame = {
      role: "control",
      ref: beforePic.ref,
      capturedAt: beforePic.capturedAt,
      label: "modes.decsclm: marker at bottom (old place)",
      pixelsDigest: `sha256:${beforePic.pixelsSha256}`,
    }
    const afterFrame: ObservationFrame = {
      role: supported ? "control" : "target",
      ref: afterPic.ref,
      capturedAt: afterPic.capturedAt,
      label: "modes.decsclm: marker nine lines up (new place)",
      pixelsDigest: `sha256:${afterPic.pixelsSha256}`,
    }
    const observationFrames: ObservationFrame[] = [beforeFrame, afterFrame]
    let primaryRef = afterFrame.ref

    if (supported) {
      const midOnPic = streamResult.midOnPicture!
      const midOnFrame: ObservationFrame = {
        role: "target",
        ref: midOnPic.ref,
        capturedAt: midOnPic.capturedAt,
        label: "modes.decsclm: mode 4 on intermediate scroll position",
        pixelsDigest: `sha256:${midOnPic.pixelsSha256}`,
      }
      observationFrames.push(midOnFrame)
      primaryRef = midOnFrame.ref
    }

    await driver.commitFrames?.(observationFrames)

    return {
      pass: supported,
      response: JSON.stringify(verdict.evidence),
      note: verdict.reason,
      observation: {
        outcome: supported ? "supported" : "unsupported",
        assertionType: "screenshot",
        frames: observationFrames,
        screenshotRef: primaryRef,
        note: verdict.reason,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: supported ? "positive" : "negative",
          expected:
            "With mode 4 on, at least two pictures in every pair show the nine lines between the old and new places, and with mode 4 off none does",
          observed: JSON.stringify(verdict.observedEvidence),
        },
      ],
    }
  } finally {
    ctx.write(`${snapshot === 1 || snapshot === 3 ? on : off}\x1b[0m\x1b[2J\x1b[H\x1b[?25h`)
  }
}
