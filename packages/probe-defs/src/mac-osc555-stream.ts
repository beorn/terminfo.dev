/**
 * Fast macOS ScreenCaptureKit stream probe and pure grader for `extensions.osc555-flash` (#34529 Piece 64 Commit 1).
 *
 * Order in one stream over our own window (cursor hidden, nothing else written):
 *   still picture of the window at rest; then 3 rounds of:
 *     own 50 ms solid-color flash, at rest again -> made-up OSC 7999 (ESC \) -> OSC 555 (ESC \) + 1 s window ->
 *     own 50 ms flash again.
 * At rest: Terminal draws its window a little differently one second after the last change (993 to 1,022 ms in seven
 * measured pauses of runs 53037039896 and 53039990273). A pause shorter than that would put this change into the second after OSC 555.
 * Every command ends with ESC \ (never BEL: a visual bell would look like the flash), followed by CSI 6 n (CPR).
 *
 * Rules:
 * - YES: in all 3 rounds, OSC 555 changes the window and returns to the still picture by itself, and OSC 7999 changes nothing.
 * - Our own flash counts as seen only by a picture that the cleared window never shows.
 * - NO: in all 3 rounds, own 50 ms flash is seen before AND after; between OSC 555 and 1 s later no gap between two pictures
 *   exceeds 40 ms; every picture in that second equals the still picture over the whole window; the cursor position question
 *   behind each command is answered; no unknown/decode-failed frames; stream did not stop early.
 * - Everything else is OPEN with its specific reason. Never falls back to single-picture captures for a No.
 */

import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC555_STREAM_ROUNDS = 3
export const MAC_OSC555_OWN_FLASH_MS = 50
export const MAC_OSC555_TARGET_WINDOW_MS = 1000
export const MAC_OSC555_UNKNOWN_WINDOW_MS = 300
/** After a clear: longer than the second after which Terminal draws its window at rest. */
export const MAC_OSC555_SETTLE_MS = 1500
export const MAC_OSC555_MAX_GAP_MS = 40
export const MAC_OSC555_STILL_SETTLE_MS = 1500
/** From this long after a clear the pictures show the cleared window, no longer our flash. */
export const MAC_OSC555_CLEARED_MS = 100

export type MacStreamFrameStatus =
  | "complete"
  | "idle"
  | "blank"
  | "suspended"
  | "started"
  | "stopped"
  | "decode-failed"
  | "unknown"

/** Compact per-frame record kept in evidence (time and sum only — never raw pixels). */
export interface MacStreamFrameSummary {
  readonly index: number
  readonly status: MacStreamFrameStatus
  readonly tMs: number
  readonly displayMs: number | null
  readonly receivedMs: number
  readonly sha256: string | null
}

/** One round's command timestamps and cursor-position answers in the helper's `startNs` clock. */
export interface MacOsc555RoundTiming {
  readonly round: number
  readonly ownFlashBeforeStartMs: number
  readonly ownFlashBeforeClearMs: number
  readonly ownFlashBeforeEndMs: number
  readonly osc7999SentMs: number
  readonly osc7999PositionAnswered: boolean
  readonly osc7999EndMs: number
  readonly osc555SentMs: number
  readonly osc555PositionAnswered: boolean
  readonly osc555EndMs: number
  readonly ownFlashAfterStartMs: number
  readonly ownFlashAfterClearMs: number
  readonly ownFlashAfterEndMs: number
}

/** Retained proof picture metadata (still, own flash, and for Yes the deciding OSC 555 picture). */
export interface MacOsc555RetainedPicture {
  readonly ref: string
  readonly pixelsSha256: string
  readonly tMs: number
  readonly capturedAt: number
}

export interface MacOsc555StreamInput {
  readonly permission: boolean
  readonly promptDetected: boolean | null
  readonly streamStopped: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly startedAtEpochMs?: number
  readonly stillSha256: string | null
  readonly stillStartMs: number
  readonly stillEndMs: number
  readonly frames: readonly MacStreamFrameSummary[]
  readonly rounds: readonly MacOsc555RoundTiming[]
  readonly stillPicture: MacOsc555RetainedPicture | null
  readonly ownFlashPicture: MacOsc555RetainedPicture | null
  readonly effectPicture: MacOsc555RetainedPicture | null
  /** Where the first picture that differs after OSC 555 differs from the still one, for the reason of an open row. */
  readonly changedArea?: string
}

export interface MacOsc555RoundEvaluation {
  readonly round: number
  readonly ownFlashBeforeSeen: boolean
  readonly ownFlashBeforeReturned: boolean
  readonly ownFlashAfterSeen: boolean
  readonly ownFlashAfterReturned: boolean
  readonly osc7999PositionAnswered: boolean
  readonly osc7999Changed: boolean
  readonly osc7999UnknownFrames: number
  readonly osc555PositionAnswered: boolean
  readonly osc555Changed: boolean
  readonly osc555Returned: boolean
  readonly osc555MaxGapMs: number | null
  readonly osc555FrameCount: number
  readonly osc555UnknownFrames: number
  readonly unknownFrames: number
}

export interface MacOsc555StreamVerdict {
  readonly outcome: "supported" | "unsupported" | "open"
  readonly reason: string
  readonly rounds: readonly MacOsc555RoundEvaluation[]
  readonly maxGapMs: number | null
  readonly round3LastStillTMs: number | null
  readonly evidence: Record<string, unknown>
  readonly observedEvidence: Record<string, unknown>
}

const SHA256_HEX = /^[0-9a-f]{64}$/
const SCREENSHOT_REF = /^sha256:[0-9a-f]{64}$/

interface AnnotatedFrame {
  readonly frame: MacStreamFrameSummary
  readonly kind: "equal-still" | "changed" | "unknown"
  /** The picture on the screen at this time; for an idle frame the last complete one. */
  readonly sha256: string | null
}

/**
 * Classify every frame in chronological order against `stillSha256`.
 * - `"complete"` with a valid 64-hex `sha256`: `"equal-still"` if it matches `stillSha256`, else `"changed"`.
 * - `"idle"`: explicitly called idle by SCStream itself — carries forward the last complete frame's state
 *   (`"equal-still"` ONLY if the last complete frame equaled `stillSha256`, `"changed"` if it differed, or
 *   `"unknown"` if no complete frame has been seen yet).
 * - Any other status (`"decode-failed"`, `"blank"`, `"suspended"`, `"started"`, `"stopped"`, `"unknown"`, or
 *   `"complete"` with missing/invalid `sha256`): ALWAYS `"unknown"`, NEVER `"equal-still"`.
 */
function annotateFrames(frames: readonly MacStreamFrameSummary[], stillSha256: string): readonly AnnotatedFrame[] {
  const sorted = [...frames].sort((a, b) => (a.tMs !== b.tMs ? a.tMs - b.tMs : a.index - b.index))
  let lastCompleteState: "equal-still" | "changed" | undefined
  let lastSha: string | null = null
  const out: AnnotatedFrame[] = []
  for (const frame of sorted) {
    if (!Number.isFinite(frame.tMs) || frame.tMs < 0) {
      out.push({ frame, kind: "unknown", sha256: null })
      continue
    }
    if (frame.status === "complete") {
      if (frame.sha256 !== null && SHA256_HEX.test(frame.sha256)) {
        const state = frame.sha256 === stillSha256 ? "equal-still" : "changed"
        lastCompleteState = state
        lastSha = frame.sha256
        out.push({ frame, kind: state, sha256: lastSha })
      } else {
        out.push({ frame, kind: "unknown", sha256: null })
      }
      continue
    }
    if (frame.status === "idle") {
      out.push({ frame, kind: lastCompleteState ?? "unknown", sha256: lastSha })
      continue
    }
    out.push({ frame, kind: "unknown", sha256: null })
  }
  return out
}

function framesInWindow(frames: readonly AnnotatedFrame[], startMs: number, endMs: number): readonly AnnotatedFrame[] {
  return frames.filter(({ frame }) => frame.tMs >= startMs && frame.tMs <= endMs)
}

/**
 * Compute the largest inter-frame gap covering `[windowStartMs, windowEndMs]`.
 * Checks:
 * - from `windowStartMs` (or the last frame <= `windowStartMs` if closer? Wait: any gap spanning the
 *   start boundary `firstInWindow.tMs - Math.max(windowStartMs, prevBeforeStart.tMs)` — specifically,
 *   if no frame arrived right before `windowStartMs`, we anchor at `windowStartMs` so a missing lead frame
 *   cannot hide a gap; and if a frame arrived right before `windowStartMs`, the gap between that frame and
 *   the first frame in the window is also bounded!),
 * - every consecutive pair inside `[windowStartMs, windowEndMs]`,
 * - and from the last frame inside `[windowStartMs, windowEndMs]` to `windowEndMs`.
 * Returns `null` when the window contains zero frames.
 */
function maxGapInWindow(frames: readonly AnnotatedFrame[], windowStartMs: number, windowEndMs: number): number | null {
  if (!(windowEndMs > windowStartMs)) return null
  const inWin = framesInWindow(frames, windowStartMs, windowEndMs)
  if (inWin.length === 0) return null
  let prevBefore: AnnotatedFrame | undefined
  for (const item of frames) {
    if (item.frame.tMs < windowStartMs) prevBefore = item
    else break
  }
  let maxGap = 0
  const first = inWin[0]!
  const leadFromStart = first.frame.tMs - windowStartMs
  if (leadFromStart > maxGap) maxGap = leadFromStart
  if (prevBefore !== undefined) {
    const acrossStart = first.frame.tMs - prevBefore.frame.tMs
    if (acrossStart > maxGap) maxGap = acrossStart
  }
  for (let i = 1; i < inWin.length; i += 1) {
    const gap = inWin[i]!.frame.tMs - inWin[i - 1]!.frame.tMs
    if (gap > maxGap) maxGap = gap
  }
  const last = inWin[inWin.length - 1]!
  const tailToEnd = windowEndMs - last.frame.tMs
  if (tailToEnd > maxGap) maxGap = tailToEnd
  return Math.round(maxGap * 100) / 100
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

/** Pure grader for Piece 64 Commit 1 (`extensions.osc555-flash` via macOS `SCStream`). */
export function gradeMacOsc555Stream(input: MacOsc555StreamInput): MacOsc555StreamVerdict {
  const compactFrames = input.frames.map((f) => ({
    index: f.index,
    status: f.status,
    tMs: f.tMs,
    sha256: f.sha256,
  }))
  const summaryEvidence = (
    rounds: readonly MacOsc555RoundEvaluation[],
    maxGapMs: number | null,
    includeEffectRef: boolean,
  ): Record<string, unknown> => ({
    reader: "scstream-osc555",
    permission: input.permission,
    promptDetected: input.promptDetected,
    streamStopped: input.streamStopped,
    ...(input.errorCode !== null && { errorCode: input.errorCode }),
    ...(input.refusal !== null && { refusal: input.refusal }),
    stillSha256: input.stillSha256,
    ...(validPicture(input.stillPicture) && { stillRef: input.stillPicture.ref }),
    ...(validPicture(input.ownFlashPicture) && { ownFlashRef: input.ownFlashPicture.ref }),
    ...(includeEffectRef && validPicture(input.effectPicture) && { effectRef: input.effectPicture.ref }),
    maxGapMs,
    frameCount: input.frames.length,
    rounds,
  })
  const fullEvidence = (
    rounds: readonly MacOsc555RoundEvaluation[],
    maxGapMs: number | null,
    includeEffectRef: boolean,
  ): Record<string, unknown> => ({
    ...summaryEvidence(rounds, maxGapMs, includeEffectRef),
    ...(input.startedAtEpochMs !== undefined && { startedAtEpochMs: input.startedAtEpochMs }),
    frames: compactFrames,
  })

  const open = (
    reason: string,
    rounds: readonly MacOsc555RoundEvaluation[] = [],
    maxGapMs: number | null = null,
  ): MacOsc555StreamVerdict => ({
    outcome: "open",
    reason,
    rounds,
    maxGapMs,
    round3LastStillTMs: null,
    evidence: fullEvidence(rounds, maxGapMs, false),
    observedEvidence: summaryEvidence(rounds, maxGapMs, false),
  })

  if (input.promptDetected === true) {
    return open(`OSC 555 stream ended: macOS prompt appeared (${input.refusal ?? "prompt detected"})`)
  }
  if (!input.permission) {
    return open(`OSC 555 stream ended: Screen Recording permission absent (${input.refusal ?? "no permission"})`)
  }
  if (input.streamStopped) {
    return open(`OSC 555 stream ended early (${input.refusal ?? `error ${String(input.errorCode)}`})`)
  }
  if (input.refusal !== null) {
    return open(`OSC 555 stream refused: ${input.refusal}`)
  }
  if (input.stillSha256 === null || !SHA256_HEX.test(input.stillSha256)) {
    return open("OSC 555 stream recorded no valid still picture digest")
  }
  if (!validPicture(input.stillPicture)) {
    return open("OSC 555 stream has no stored still picture")
  }
  if (input.rounds.length !== MAC_OSC555_STREAM_ROUNDS) {
    return open(`OSC 555 stream completed ${input.rounds.length} of ${MAC_OSC555_STREAM_ROUNDS} required rounds`)
  }

  const annotated = annotateFrames(input.frames, input.stillSha256)
  const stillFrames = framesInWindow(annotated, input.stillStartMs, input.stillEndMs)
  if (stillFrames.some((f) => f.kind === "unknown")) {
    return open("OSC 555 stream received an unknown or undecodable frame during the still picture")
  }
  const stillComplete = stillFrames.filter((f) => f.frame.status === "complete")
  const stillLast = stillComplete[stillComplete.length - 1]
  // The stream's own "idle" behind the last picture says that nothing has changed since it.
  const idleBehind = stillLast !== undefined && stillFrames[stillFrames.length - 1] !== stillLast
  if (stillLast === undefined || (stillComplete.length < 2 && !idleBehind)) {
    return open("OSC 555 stream recorded no settled picture during the still phase")
  }
  if (
    stillLast.frame.sha256 === null ||
    (!idleBehind && stillComplete[stillComplete.length - 2]!.frame.sha256 !== stillLast.frame.sha256) ||
    stillLast.frame.sha256 !== input.stillSha256 ||
    input.stillPicture.pixelsSha256 !== input.stillSha256
  ) {
    return open("OSC 555 stream last two complete still pictures did not match")
  }
  const hasFrameAtTMs = (tMs: number) => input.frames.some((f) => f.tMs === tMs)

  // Every look of the cleared window: at rest, and just after a clear.
  const clearedLooks = new Set<string>([input.stillSha256])
  for (const round of input.rounds) {
    for (const [clearMs, endMs] of [
      [round.ownFlashBeforeClearMs, round.ownFlashBeforeEndMs],
      [round.ownFlashAfterClearMs, round.ownFlashAfterEndMs],
    ] as const) {
      for (const f of framesInWindow(annotated, clearMs + MAC_OSC555_CLEARED_MS, endMs)) {
        if (f.sha256 !== null) clearedLooks.add(f.sha256)
      }
    }
  }
  const showsMore = (f: AnnotatedFrame) => f.sha256 !== null && !clearedLooks.has(f.sha256)

  const roundEvals: MacOsc555RoundEvaluation[] = []
  let overallMaxGapMs: number | null = null

  for (const round of input.rounds) {
    // Evaluate contiguous windows so a late effect between steps never slips through unexamined.
    const flashBeforeFrames = framesInWindow(annotated, round.ownFlashBeforeStartMs, round.osc7999SentMs)
    const osc7999Frames = framesInWindow(annotated, round.osc7999SentMs, round.osc555SentMs)
    // Check OSC 555 across the full 1 s window AND up to ownFlashAfterStartMs for late effects.
    const targetWindowEnd = Math.max(round.osc555SentMs + MAC_OSC555_TARGET_WINDOW_MS, round.osc555EndMs)
    const osc555LateEnd = Math.max(targetWindowEnd, round.ownFlashAfterStartMs)
    const osc555Frames = framesInWindow(annotated, round.osc555SentMs, osc555LateEnd)
    const flashAfterFrames = framesInWindow(annotated, round.ownFlashAfterStartMs, round.ownFlashAfterEndMs)

    const flashBeforeChangedIdx = flashBeforeFrames.findIndex(showsMore)
    const ownFlashBeforeSeen = flashBeforeChangedIdx >= 0
    const ownFlashBeforeReturned =
      ownFlashBeforeSeen &&
      flashBeforeFrames.slice(flashBeforeChangedIdx + 1).some((f) => f.kind === "equal-still") &&
      flashBeforeFrames[flashBeforeFrames.length - 1]?.kind === "equal-still"

    const flashAfterChangedIdx = flashAfterFrames.findIndex(showsMore)
    const ownFlashAfterSeen = flashAfterChangedIdx >= 0
    const ownFlashAfterReturned =
      ownFlashAfterSeen &&
      flashAfterFrames.slice(flashAfterChangedIdx + 1).some((f) => f.kind === "equal-still") &&
      flashAfterFrames[flashAfterFrames.length - 1]?.kind === "equal-still"

    const osc7999UnknownFrames = osc7999Frames.filter((f) => f.kind === "unknown").length
    const osc7999Changed = osc7999Frames.some((f) => f.kind === "changed")

    const osc555UnknownFrames = osc555Frames.filter((f) => f.kind === "unknown").length
    const osc555ChangedIdx = osc555Frames.findIndex((f) => f.kind === "changed")
    const osc555Changed = osc555ChangedIdx >= 0
    // A flash is a picture that the cleared window never shows; behind it one of the cleared window's looks.
    const osc555FlashIdx = osc555Frames.findIndex(showsMore)
    const osc555Last = osc555Frames[osc555Frames.length - 1]
    const osc555Returned =
      osc555FlashIdx >= 0 &&
      osc555Frames
        .slice(osc555FlashIdx + 1)
        .some((f) => f.frame.status === "complete" && f.sha256 !== null && !showsMore(f)) &&
      osc555Last !== undefined &&
      osc555Last.sha256 !== null &&
      !showsMore(osc555Last)

    const osc555MaxGapMs = maxGapInWindow(
      annotated,
      round.osc555SentMs,
      round.osc555SentMs + MAC_OSC555_TARGET_WINDOW_MS,
    )
    if (osc555MaxGapMs !== null && (overallMaxGapMs === null || osc555MaxGapMs > overallMaxGapMs)) {
      overallMaxGapMs = osc555MaxGapMs
    }

    const roundUnknown =
      flashBeforeFrames.filter((f) => f.kind === "unknown").length +
      osc7999UnknownFrames +
      osc555UnknownFrames +
      flashAfterFrames.filter((f) => f.kind === "unknown").length

    roundEvals.push({
      round: round.round,
      ownFlashBeforeSeen,
      ownFlashBeforeReturned,
      ownFlashAfterSeen,
      ownFlashAfterReturned,
      osc7999PositionAnswered: round.osc7999PositionAnswered,
      osc7999Changed,
      osc7999UnknownFrames,
      osc555PositionAnswered: round.osc555PositionAnswered,
      osc555Changed,
      osc555Returned,
      osc555MaxGapMs,
      osc555FrameCount: osc555Frames.length,
      osc555UnknownFrames,
      unknownFrames: roundUnknown,
    })
  }

  // Hard open gates that disqualify both Yes and No:
  const unknownRound = roundEvals.find((r) => r.unknownFrames > 0)
  if (unknownRound) {
    return open(
      `OSC 555 stream received ${unknownRound.unknownFrames} unknown or undecodable frame(s) in round ${unknownRound.round}`,
      roundEvals,
      overallMaxGapMs,
    )
  }
  const changed7999 = roundEvals.find((r) => r.osc7999Changed)
  if (changed7999) {
    return open(
      `OSC 555 stream saw a window change after made-up OSC 7999 in round ${changed7999.round}${input.changedArea ? `; ${input.changedArea}` : ""}`,
      roundEvals,
      overallMaxGapMs,
    )
  }
  const unansweredRound = roundEvals.find((r) => !r.osc7999PositionAnswered || !r.osc555PositionAnswered)
  if (unansweredRound) {
    const which = !unansweredRound.osc7999PositionAnswered ? "OSC 7999" : "OSC 555"
    return open(
      `OSC 555 stream did not receive the cursor position answer after ${which} in round ${unansweredRound.round}`,
      roundEvals,
      overallMaxGapMs,
    )
  }

  // YES check: in ALL 3 rounds, OSC 555 changed the window and returned by itself, and 7999 changed nothing.
  if (roundEvals.every((r) => r.osc555Changed && r.osc555Returned)) {
    if (!validPicture(input.ownFlashPicture) || clearedLooks.has(input.ownFlashPicture.pixelsSha256)) {
      return open(
        "OSC 555 stream saw flash changes in all three rounds, but has no stored own-flash picture",
        roundEvals,
        overallMaxGapMs,
      )
    }
    if (!validPicture(input.effectPicture) || clearedLooks.has(input.effectPicture.pixelsSha256)) {
      return open(
        "OSC 555 stream saw flash changes in all three rounds, but has no stored OSC 555 flash picture",
        roundEvals,
        overallMaxGapMs,
      )
    }
    if (
      !hasFrameAtTMs(input.stillPicture.tMs) ||
      !hasFrameAtTMs(input.ownFlashPicture.tMs) ||
      !hasFrameAtTMs(input.effectPicture.tMs) ||
      !(input.stillPicture.tMs < input.ownFlashPicture.tMs && input.ownFlashPicture.tMs < input.effectPicture.tMs) ||
      !(
        input.stillPicture.capturedAt < input.ownFlashPicture.capturedAt &&
        input.ownFlashPicture.capturedAt < input.effectPicture.capturedAt
      )
    ) {
      return open(
        "OSC 555 stream picture timestamps are not strictly increasing or missing from frames",
        roundEvals,
        overallMaxGapMs,
      )
    }
    return {
      outcome: "supported",
      reason:
        "OSC 555 flashed the window and returned by itself in all three rounds while made-up OSC 7999 changed nothing.",
      rounds: roundEvals,
      maxGapMs: overallMaxGapMs,
      round3LastStillTMs: null,
      evidence: fullEvidence(roundEvals, overallMaxGapMs, true),
      observedEvidence: summaryEvidence(roundEvals, overallMaxGapMs, true),
    }
  }

  // If ANY round saw an OSC 555 change (partial rounds or didn't return by itself) -> OPEN.
  const changedRound = roundEvals.find((r) => r.osc555Changed)
  if (changedRound) {
    const detail = !changedRound.osc555Returned
      ? `round ${changedRound.round} changed after OSC 555 without returning to the still picture${input.changedArea ? `; ${input.changedArea}` : ""}`
      : "OSC 555 changed in some rounds but not all three"
    return open(`OSC 555 stream inconclusive: ${detail}`, roundEvals, overallMaxGapMs)
  }

  // NO check: all conditions must hold in every round in the same run.
  const missedFlash = roundEvals.find(
    (r) => !r.ownFlashBeforeSeen || !r.ownFlashBeforeReturned || !r.ownFlashAfterSeen || !r.ownFlashAfterReturned,
  )
  if (missedFlash) {
    const side = !missedFlash.ownFlashBeforeSeen || !missedFlash.ownFlashBeforeReturned ? "before" : "after"
    return open(
      `OSC 555 stream missed our own 50 ms flash ${side} round ${missedFlash.round}`,
      roundEvals,
      overallMaxGapMs,
    )
  }
  if (!validPicture(input.ownFlashPicture) || clearedLooks.has(input.ownFlashPicture.pixelsSha256)) {
    return open(
      "OSC 555 stream saw our own 50 ms flash, but has no stored own-flash picture",
      roundEvals,
      overallMaxGapMs,
    )
  }
  const emptyWindow = roundEvals.find((r) => r.osc555FrameCount === 0 || r.osc555MaxGapMs === null)
  if (emptyWindow) {
    return open(
      `OSC 555 stream received no frames during the 1 s window in round ${emptyWindow.round}`,
      roundEvals,
      overallMaxGapMs,
    )
  }
  const bigGap = roundEvals.find((r) => r.osc555MaxGapMs !== null && r.osc555MaxGapMs > MAC_OSC555_MAX_GAP_MS)
  if (bigGap) {
    return open(
      `OSC 555 stream had a ${bigGap.osc555MaxGapMs} ms gap between pictures in round ${bigGap.round} (limit ${MAC_OSC555_MAX_GAP_MS} ms)`,
      roundEvals,
      overallMaxGapMs,
    )
  }

  const round3 = input.rounds[input.rounds.length - 1]!
  const round3SecondEqual = framesInWindow(
    annotated,
    round3.osc555SentMs,
    round3.osc555SentMs + MAC_OSC555_TARGET_WINDOW_MS,
  ).filter((f) => f.kind === "equal-still")
  const round3LastStill = round3SecondEqual[round3SecondEqual.length - 1]
  if (!round3LastStill) {
    return open(
      "OSC 555 stream recorded no still-matching picture in round 3's 1 s window",
      roundEvals,
      overallMaxGapMs,
    )
  }
  const round3LastStillTMs = round3LastStill.frame.tMs
  if (
    !hasFrameAtTMs(input.stillPicture.tMs) ||
    !hasFrameAtTMs(input.ownFlashPicture.tMs) ||
    !(input.stillPicture.tMs < input.ownFlashPicture.tMs && input.ownFlashPicture.tMs < round3LastStillTMs) ||
    !(input.stillPicture.capturedAt < input.ownFlashPicture.capturedAt)
  ) {
    return open(
      "OSC 555 stream picture timestamps are not strictly increasing or missing from frames",
      roundEvals,
      overallMaxGapMs,
    )
  }
  if (input.startedAtEpochMs !== undefined) {
    const targetCapturedAt = Math.round(input.startedAtEpochMs + round3LastStillTMs)
    if (!(input.ownFlashPicture.capturedAt < targetCapturedAt)) {
      return open(
        "OSC 555 stream round 3 still picture timestamp is not later than the own-flash picture",
        roundEvals,
        overallMaxGapMs,
      )
    }
  }

  return {
    outcome: "unsupported",
    reason: `OSC 555 left the whole window unchanged for 1 s in all three rounds (max picture gap ${overallMaxGapMs} ms <= ${MAC_OSC555_MAX_GAP_MS} ms) while our own 50 ms flash was seen before and after every round.`,
    rounds: roundEvals,
    maxGapMs: overallMaxGapMs,
    round3LastStillTMs,
    evidence: fullEvidence(roundEvals, overallMaxGapMs, false),
    observedEvidence: summaryEvidence(roundEvals, overallMaxGapMs, false),
  }
}

function buildOwnFlashPaint(rows: number, cols: number): string {
  const safeRows = Math.max(1, rows)
  const safeCols = Math.max(1, cols)
  const line = " ".repeat(safeCols)
  const parts: string[] = ["\x1b[?25l\x1b[48;2;255;0;255m"]
  for (let r = 1; r <= safeRows; r += 1) {
    parts.push(`\x1b[${r};1H${line}`)
  }
  parts.push("\x1b[0m")
  return parts.join("")
}

/**
 * Run the Piece 64 Commit 1 fast-picture stream for `extensions.osc555-flash` on macOS.
 * Never falls back to single-picture capture on stream failure: any stream error/gap/missed flash stays open.
 */
export async function macOsc555StreamResult(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc555Stream
  if (!driver) {
    return {
      pass: false,
      tests: [
        { id: "criterion", status: "probe-todo", reason: "extensions.osc555-flash: macOS fast stream unavailable" },
      ],
    }
  }
  const waitMs = driver.waitMs
  const nowEpochMs = driver.epochNow
  const ownFlashMs = driver.ownFlashMs ?? MAC_OSC555_OWN_FLASH_MS
  const targetWindowMs = driver.targetWindowMs ?? MAC_OSC555_TARGET_WINDOW_MS
  const unknownWindowMs = driver.unknownWindowMs ?? MAC_OSC555_UNKNOWN_WINDOW_MS
  const settleMs = driver.settleMs ?? MAC_OSC555_SETTLE_MS
  const stillSettleMs = driver.stillSettleMs ?? MAC_OSC555_STILL_SETTLE_MS

  const flashPaint = buildOwnFlashPaint(ctx.rows, ctx.cols)
  const clearScreen = "\x1b[0m\x1b[2J\x1b[H"

  try {
    // No blinking cursor, and the second screen: Terminal keeps every cleared first screen in its history, so its
    // scroll bar gets shorter with each of our own flashes and the window never looks the same again.
    ctx.write("\x1b[?25l\x1b[?1049h\x1b[0m\x1b[2J\x1b[H")
    await ctx.queryCursorPosition()
    let sessionStartedAtEpochMs = 0
    const streamResult = await driver.run(async (session) => {
      sessionStartedAtEpochMs = session.startedAtEpochMs
      const clockMs = () => nowEpochMs() - session.startedAtEpochMs
      session.mark("still")
      const stillStartMs = clockMs()
      await waitMs(stillSettleMs)
      const stillEndMs = clockMs()
      session.mark("idle")

      const rounds: MacOsc555RoundTiming[] = []
      for (let round = 1; round <= MAC_OSC555_STREAM_ROUNDS; round += 1) {
        // 1. Our own 50 ms solid-color flash before.
        session.mark("own-flash")
        const ownFlashBeforeStartMs = clockMs()
        ctx.write(flashPaint)
        await waitMs(ownFlashMs)
        const ownFlashBeforeClearMs = clockMs()
        ctx.write(clearScreen)
        await ctx.queryCursorPosition()
        await waitMs(settleMs)
        const ownFlashBeforeEndMs = clockMs()

        // 2. Made-up OSC 7999 with ESC \ (never BEL) + CPR (DA1-fenced).
        session.mark("osc7999")
        const osc7999SentMs = clockMs()
        ctx.write("\x1b]7999\x1b\\")
        const pos7999 = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
        await waitMs(unknownWindowMs)
        const osc7999EndMs = clockMs()

        // 3. Target OSC 555 with ESC \ (never BEL) + CPR (DA1-fenced) + 1 s observation window.
        session.mark("osc555")
        const osc555SentMs = clockMs()
        ctx.write("\x1b]555\x1b\\")
        const pos555 = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
        const remainingTargetMs = osc555SentMs + targetWindowMs - clockMs()
        if (remainingTargetMs > 0) await waitMs(remainingTargetMs)
        const osc555EndMs = clockMs()

        // 4. Our own 50 ms solid-color flash after.
        session.mark("own-flash")
        const ownFlashAfterStartMs = clockMs()
        ctx.write(flashPaint)
        await waitMs(ownFlashMs)
        const ownFlashAfterClearMs = clockMs()
        ctx.write(clearScreen)
        await ctx.queryCursorPosition()
        await waitMs(settleMs)
        const ownFlashAfterEndMs = clockMs()

        rounds.push({
          round,
          ownFlashBeforeStartMs,
          ownFlashBeforeClearMs,
          ownFlashBeforeEndMs,
          osc7999SentMs,
          osc7999PositionAnswered: pos7999.match !== null,
          osc7999EndMs,
          osc555SentMs,
          osc555PositionAnswered: pos555.match !== null,
          osc555EndMs,
          ownFlashAfterStartMs,
          ownFlashAfterClearMs,
          ownFlashAfterEndMs,
        })
      }
      session.mark("idle")
      return { stillStartMs, stillEndMs, rounds }
    })

    const startedAtEpochMs = streamResult.startedAtEpochMs ?? sessionStartedAtEpochMs
    const verdict = gradeMacOsc555Stream({
      ...streamResult,
      startedAtEpochMs,
    })
    if (verdict.outcome === "open") {
      return {
        pass: false,
        response: JSON.stringify(verdict.evidence),
        tests: [{ id: "criterion", status: "probe-todo", reason: verdict.reason }],
      }
    }

    const supported = verdict.outcome === "supported"
    const stillPic = streamResult.stillPicture!
    const ownFlashPic = streamResult.ownFlashPicture!
    const stillFrame: ObservationFrame = {
      role: "control",
      ref: stillPic.ref,
      capturedAt: stillPic.capturedAt,
      label: "extensions.osc555-flash: still picture",
      pixelsDigest: `sha256:${stillPic.pixelsSha256}`,
    }
    const ownFlashFrame: ObservationFrame = {
      role: "control",
      ref: ownFlashPic.ref,
      capturedAt: ownFlashPic.capturedAt,
      label: "extensions.osc555-flash: own 50ms flash",
      pixelsDigest: `sha256:${ownFlashPic.pixelsSha256}`,
    }
    const targetFrame: ObservationFrame = supported
      ? {
          role: "target",
          ref: streamResult.effectPicture!.ref,
          capturedAt: streamResult.effectPicture!.capturedAt,
          label: "extensions.osc555-flash: OSC 555 flash",
          pixelsDigest: `sha256:${streamResult.effectPicture!.pixelsSha256}`,
        }
      : {
          role: "target",
          ref: stillPic.ref,
          capturedAt: Math.round(startedAtEpochMs + verdict.round3LastStillTMs!),
          label: "extensions.osc555-flash: OSC 555 1s unchanged (equal to still)",
          pixelsDigest: `sha256:${stillPic.pixelsSha256}`,
        }

    if (!(stillFrame.capturedAt < ownFlashFrame.capturedAt && ownFlashFrame.capturedAt < targetFrame.capturedAt)) {
      return {
        pass: false,
        response: JSON.stringify(verdict.evidence),
        tests: [
          {
            id: "criterion",
            status: "probe-todo",
            reason: "OSC 555 stream picture timestamps are not strictly increasing",
          },
        ],
      }
    }

    const observationFrames = [stillFrame, ownFlashFrame, targetFrame]
    await driver.commitFrames?.(observationFrames)

    return {
      pass: supported,
      response: JSON.stringify(verdict.evidence),
      note: verdict.reason,
      observation: {
        outcome: supported ? "supported" : "unsupported",
        assertionType: "screenshot",
        frames: observationFrames,
        screenshotRef: targetFrame.ref,
        note: verdict.reason,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: supported ? "positive" : "negative",
          expected:
            "OSC 555 flashes the window and returns by itself in all three rounds while made-up OSC 7999 leaves the window unchanged",
          observed: JSON.stringify(verdict.observedEvidence),
        },
      ],
    }
  } finally {
    // Always restore a clean screen and visible cursor even on stream refusal or error.
    ctx.write("\x1b[0m\x1b[2J\x1b[H\x1b[?1049l\x1b[?25h")
  }
}
