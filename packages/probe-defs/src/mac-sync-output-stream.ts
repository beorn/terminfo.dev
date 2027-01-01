/**
 * Fast macOS ScreenCaptureKit stream probe and pure grader for `modes.synchronized-output` (mode 2026)
 * (#34529 Piece 67 — Terminal.app and Warp, including CHANGED rules 1a–1e and 4').
 *
 * Order in one stream over our own window (cursor hidden, own marker color):
 *   1. Blank baseline (`sync-blank`).
 *   2. One 1,000 ms long hold (`sync-probe`): CSI ? 2026 h + paint in one write, CPR behind paint,
 *      wait 1,000 ms without ending the mode to measure T (first picture showing the marker, or "over 1,000"),
 *      then CSI ? 2026 l + clear + settle back to blank.
 *   3. Three rounds, each: CONTROL (paint without mode 2026 -> clear) and
 *      HELD (CSI ? 2026 h + same paint in one write -> wait -> CSI ? 2026 l -> clear).
 *      In round 2, HELD comes first (`[false, true, false]`).
 *      A cursor position question (CSI 6 n + DA1 sentinel) follows every step but the held paint itself: Warp answers
 *      nothing while the mode is on until it lets go by itself (run 53041810013, 150 ms), so waiting for that answer
 *      made the hold as long as T. The answer after CSI ? 2026 l shows that the paint before it was read too.
 *
 * Rules:
 * - 1a: Long hold (1,000 ms) measures T = first picture with marker (none = "over 1,000").
 * - 1b: Wait in the three rounds = 300 ms if T > 600 (or "over 1,000"), else half of T (for T <= 100 on the No path,
 *       rounds wait 200 ms so the <=100 ms paint is observed inside the mode). For Yes, wait must be >= 2x slowest control,
 *       else open ("the app lets go too soon to tell").
 * - 1c & 2 (YES): in all 3 rounds, no picture during the held wait shows the marker, >= 3 pictures were taken during
 *       that held time, and after CSI ? 2026 l the marker appears at least 40 ms before T counted from the paint.
 * - 1d & 3 (NO): T <= 100 ms (no >40 ms gap) AND in all 3 rounds the marker shows while mode 2026 is still on at <= 100 ms
 *       with no gap > 40 ms around it, as in the 3 controls — ONLY where the app doesn't name mode 2026 in DECRPM
 *       (0 or null with end marker answered; 4 permanently off is handled directly as before).
 * - 1e: T goes into the record ("<app> shows held output after about <T rounded to 10> ms even without the end").
 * - 4': A marker inside the wait of a round later than 100 ms = open; one round different from the others = open.
 * - 5 & 6: Piece 64 invariants (last settled picture or stream idle behind last complete, real frame times only,
 *       failed/undecodable = unknown = open, temp dir in os.tmpdir(), never falls back to single-picture capture).
 */

import type { MacOsc555RetainedPicture } from "./mac-osc555-stream.ts"
import type { MacSmoothScrollDecrpmPs, MacSmoothScrollFrameSummary } from "./mac-smooth-scroll-stream.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_SYNC_OUTPUT_ROUNDS = 3
export const MAC_SYNC_OUTPUT_MIN_HELD_FRAMES = 3
export const MAC_SYNC_OUTPUT_LONG_HOLD_MS = 1000
export const MAC_SYNC_OUTPUT_CAP_HOLD_WAIT_MS = 300
export const MAC_SYNC_OUTPUT_HALF_THRESHOLD_MS = 600
export const MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS = 40
export const MAC_SYNC_OUTPUT_NO_MAX_MS = 100
export const MAC_SYNC_OUTPUT_NO_HOLD_WAIT_MS = 200
export const MAC_SYNC_OUTPUT_MAX_GAP_MS = 40
export const MAC_SYNC_OUTPUT_CONTROL_WINDOW_MS = 250
export const MAC_SYNC_OUTPUT_RELEASE_WINDOW_MS = 250
export const MAC_SYNC_OUTPUT_CLEAR_SETTLE_MS = 150
export const MAC_SYNC_OUTPUT_BLANK_SETTLE_MS = 100
export const SYNC_OUTPUT_FLASH_DURATION_MS = 50
export const SYNC_OUTPUT_FLASH_MAX_TRIES = 6
export const MAC_SYNC_OUTPUT_MARKER_RGB: readonly [number, number, number] = [255, 0, 255]

/** Three rounds: round 1 control-first, round 2 held-first, round 3 control-first. */
export const MAC_SYNC_OUTPUT_ROUND_HELD_FIRST: readonly boolean[] = [false, true, false]

export interface SyncOutputFlashTiming {
  readonly tryNumber?: number
  readonly sentMs: number
  readonly flashEndMs: number
  readonly clearSentMs: number
  readonly clearPosAnswered: boolean
  readonly clearEndMs: number
  readonly caught?: boolean
}

export interface SyncOutputFlashTrySummary {
  readonly tryNumber: number
  readonly sentMs: number
  readonly flashEndMs: number
  readonly clearSentMs: number
  readonly clearPosAnswered: boolean
  readonly clearEndMs: number
  readonly caught: boolean
}

export type SyncOutputFlashInput = SyncOutputFlashTiming | readonly SyncOutputFlashTiming[]

export interface MacSyncOutputRoundTiming {
  readonly round: number
  readonly heldFirst: boolean
  readonly controlSentMs: number
  readonly controlPosAnswered: boolean
  readonly controlEndMs: number
  readonly controlClearSentMs: number
  readonly controlClearPosAnswered: boolean
  readonly controlClearEndMs: number
  readonly heldSentMs: number
  readonly releaseSentMs: number
  readonly releasePosAnswered: boolean
  readonly releaseEndMs: number
  readonly heldClearSentMs: number
  readonly heldClearPosAnswered: boolean
  readonly heldClearEndMs: number
}

export interface MacSyncOutputStreamInput {
  readonly permission: boolean
  readonly promptDetected: boolean | null
  readonly streamStopped: boolean
  readonly errorCode: number | null
  readonly refusal: string | null
  readonly startedAtEpochMs?: number
  readonly appLabel?: string
  readonly reader?: "scstream-sync-output" | "win32-printwindow-sync-output"
  readonly requireFlashChecks?: boolean
  readonly flashBefore?: SyncOutputFlashInput
  readonly flashAfter?: SyncOutputFlashInput
  readonly ownershipChecks?: readonly { readonly step: string; readonly ok: boolean }[]
  readonly snapshot: MacSmoothScrollDecrpmPs | null
  readonly snapshotEndAnswered: boolean
  readonly blankStartMs: number
  readonly blankEndMs: number
  readonly probeSentMs: number
  readonly probePosAnswered: boolean
  readonly probeEndMs: number
  readonly probeClearSentMs: number
  readonly probeClearPosAnswered: boolean
  readonly probeClearEndMs: number
  readonly frames: readonly MacSmoothScrollFrameSummary[]
  readonly rounds: readonly MacSyncOutputRoundTiming[]
  readonly blankPicture: MacOsc555RetainedPicture | null
  readonly controlPicture: MacOsc555RetainedPicture | null
  readonly heldPicture: MacOsc555RetainedPicture | null
  readonly releasedPicture: MacOsc555RetainedPicture | null
}

export interface MacSyncOutputRoundEvaluation {
  readonly round: number
  readonly heldFirst: boolean
  readonly controlLatencyMs: number | null
  readonly controlSettled: boolean
  readonly controlCleared: boolean
  readonly heldDurationMs: number
  readonly heldFrameCount: number
  readonly heldShowedMarker: boolean
  readonly heldFirstMarkerMs: number | null
  readonly heldGapMs: number | null
  readonly releasedShowedMarker: boolean
  readonly releasedFromPaintMs: number | null
  readonly releasedSettled: boolean
  readonly heldCleared: boolean
  readonly unknownFrames: number
  readonly allPositionsAnswered: boolean
}

export interface MacSyncOutputVerdict {
  readonly outcome: "supported" | "unsupported" | "open"
  readonly reason: string
  readonly selfReleaseProbeMs: number | null
  readonly selfReleaseLabel: string
  readonly selfReleaseNote: string
  readonly slowestControlMs: number | null
  readonly roundHeldWaitMs: number | null
  readonly maxHeldGapMs: number | null
  readonly rounds: readonly MacSyncOutputRoundEvaluation[]
  readonly evidence: Record<string, unknown>
  readonly observedEvidence: Record<string, unknown>
}

const SHA256_HEX = /^[0-9a-f]{64}$/
const SCREENSHOT_REF = /^sha256:[0-9a-f]{64}$/
const MIN_MARKER_PIXELS = 16

type SyncFrameKind = "marker" | "blank" | "unknown"

interface AnnotatedSyncFrame {
  readonly frame: MacSmoothScrollFrameSummary
  readonly kind: SyncFrameKind
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100
}

function isPulledFrame(frame: MacSmoothScrollFrameSummary): boolean {
  return frame.tBeforeMs !== undefined && frame.tAfterMs !== undefined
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

/**
 * A stored picture must BE a frame of its own phase: same time and same pixels, showing what it is kept for. The phase's
 * last complete frame must show the same pixels. It may be a later one: a Mac stream hands that over after the phase ended.
 */
function picturesFrame(
  pic: MacOsc555RetainedPicture | null,
  phaseFrames: readonly AnnotatedSyncFrame[],
  kind: "marker" | "blank",
): pic is MacOsc555RetainedPicture {
  if (!validPicture(pic)) return false
  const same = phaseFrames.filter(
    (f) => f.frame.status === "complete" && f.kind === kind && f.frame.sha256 === pic.pixelsSha256,
  )
  const last = phaseFrames.findLast((f) => f.frame.status === "complete")
  return last !== undefined && same.includes(last) && same.some((f) => f.frame.tMs === pic.tMs)
}

function annotateSyncFrames(frames: readonly MacSmoothScrollFrameSummary[]): readonly AnnotatedSyncFrame[] {
  const rawSorted = [...frames].sort((a, b) => (a.tMs !== b.tMs ? a.tMs - b.tMs : a.index - b.index))
  let lastComplete: "marker" | "blank" | undefined
  const out: AnnotatedSyncFrame[] = []
  for (const frame of rawSorted) {
    if (!Number.isFinite(frame.tMs) || frame.tMs < 0) {
      out.push({ frame, kind: "unknown" })
      continue
    }
    const hasBounds = frame.tBeforeMs !== undefined || frame.tAfterMs !== undefined
    if (hasBounds) {
      if (
        frame.tBeforeMs === undefined ||
        frame.tAfterMs === undefined ||
        !Number.isFinite(frame.tBeforeMs) ||
        !Number.isFinite(frame.tAfterMs) ||
        frame.tBeforeMs < 0 ||
        frame.tAfterMs < frame.tBeforeMs
      ) {
        out.push({ frame, kind: "unknown" })
        continue
      }
    }
    if (frame.status === "complete") {
      if (frame.sha256 === null || !SHA256_HEX.test(frame.sha256)) {
        out.push({ frame, kind: "unknown" })
        continue
      }
      const pixels = frame.markerPixels ?? 0
      if (frame.markerY !== null && Number.isFinite(frame.markerY) && pixels >= MIN_MARKER_PIXELS) {
        // Condition 2 (#34529 Piece 74): "was already there" takes the time AFTER the call.
        const boundFrame =
          frame.tAfterMs !== undefined && frame.tMs !== frame.tAfterMs ? { ...frame, tMs: frame.tAfterMs } : frame
        lastComplete = "marker"
        out.push({ frame: boundFrame, kind: "marker" })
      } else if (frame.markerY === null && pixels === 0) {
        // Condition 2 (#34529 Piece 74): "wasn't there yet" takes the time BEFORE the call.
        const boundFrame =
          frame.tBeforeMs !== undefined && frame.tMs !== frame.tBeforeMs ? { ...frame, tMs: frame.tBeforeMs } : frame
        lastComplete = "blank"
        out.push({ frame: boundFrame, kind: "blank" })
      } else {
        out.push({ frame, kind: "unknown" })
      }
      continue
    }
    if (frame.status === "idle") {
      out.push({ frame, kind: lastComplete ?? "unknown" })
      continue
    }
    out.push({ frame, kind: "unknown" })
  }
  return out.sort((a, b) => (a.frame.tMs !== b.frame.tMs ? a.frame.tMs - b.frame.tMs : a.frame.index - b.frame.index))
}

function overallMaxFrameGapMs(annotated: readonly AnnotatedSyncFrame[]): number | null {
  if (annotated.length < 2) return null
  let worst = 0
  for (let i = 1; i < annotated.length; i += 1) {
    const gap = annotated[i]!.frame.tMs - annotated[i - 1]!.frame.tMs
    if (gap > worst) worst = gap
  }
  return roundTwo(worst)
}

function framesInRange(
  frames: readonly AnnotatedSyncFrame[],
  startMs: number,
  endMs: number,
  exclusiveStart = false,
): readonly AnnotatedSyncFrame[] {
  return frames.filter(({ frame }) =>
    exclusiveStart ? frame.tMs > startMs && frame.tMs <= endMs : frame.tMs >= startMs && frame.tMs <= endMs,
  )
}

/**
 * A phase is settled on `expectedKind` when its last complete picture has `expectedKind` AND either:
 * - the last two complete pictures of the phase share the same `sha256`, OR
 * - the stream's own `"idle"` frame follows the last complete picture inside the phase (`fb9ec64001`).
 */
function checkPhaseSettled(
  phaseFrames: readonly AnnotatedSyncFrame[],
  expectedKind: "blank" | "marker",
): { ok: true; lastComplete: AnnotatedSyncFrame } | { ok: false } {
  const complete = phaseFrames.filter((f) => f.frame.status === "complete")
  const last = complete[complete.length - 1]
  if (!last || last.kind !== expectedKind || last.frame.sha256 === null) return { ok: false }
  const idleBehind = phaseFrames[phaseFrames.length - 1] !== last
  if (!idleBehind) {
    if (complete.length < 2) return { ok: false }
    if (complete[complete.length - 2]!.frame.sha256 !== last.frame.sha256) return { ok: false }
  }
  return { ok: true, lastComplete: last }
}

function maxGapToMarker(
  allFrames: readonly AnnotatedSyncFrame[],
  windowFrames: readonly AnnotatedSyncFrame[],
  sentMs: number,
  firstMarkerIdx: number,
): number | null {
  if (firstMarkerIdx < 0 || windowFrames.length === 0) return null
  const slice = windowFrames.slice(0, firstMarkerIdx + 1)
  let prevBefore: AnnotatedSyncFrame | undefined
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

function formatSelfReleaseNote(
  appLabel: string,
  probeMs: number | null,
  longHoldRead: boolean,
): { label: string; note: string } {
  if (!longHoldRead) {
    return {
      label: "not read",
      note: "not read",
    }
  }
  if (probeMs === null) {
    return {
      label: "over 1,000",
      note: `${appLabel} held output over 1,000 ms without the end.`,
    }
  }
  const rounded = Math.round(probeMs / 10) * 10
  return {
    label: String(rounded),
    note: `${appLabel} shows held output after about ${rounded} ms even without the end.`,
  }
}

function normalizeFlashTries(input: SyncOutputFlashInput | undefined): readonly SyncOutputFlashTiming[] {
  if (input === undefined) return []
  return Array.isArray(input) ? (input as readonly SyncOutputFlashTiming[]) : [input as SyncOutputFlashTiming]
}

interface FlashTryEvaluation {
  readonly summary: SyncOutputFlashTrySummary
  readonly fatalError: string | null
  readonly missDetail: string | null
}

function evaluateSingleFlashTry(
  annotated: readonly AnnotatedSyncFrame[],
  flash: SyncOutputFlashTiming,
  which: "before" | "after",
  tryNumber: number,
  multiTry: boolean,
): FlashTryEvaluation {
  const tryLabel = multiTry ? ` try ${tryNumber}` : ""
  const base = {
    tryNumber,
    sentMs: flash.sentMs,
    flashEndMs: flash.flashEndMs,
    clearSentMs: flash.clearSentMs,
    clearPosAnswered: flash.clearPosAnswered,
    clearEndMs: flash.clearEndMs,
  }
  if (!flash.clearPosAnswered) {
    return {
      summary: { ...base, caught: false },
      fatalError: `Synchronized output ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which})${tryLabel} cursor position question went unanswered`,
      missDetail: null,
    }
  }
  const flashWindow = framesInRange(annotated, flash.sentMs, flash.clearEndMs)
  if (flashWindow.some((f) => f.kind === "unknown")) {
    return {
      summary: { ...base, caught: false },
      fatalError: `Synchronized output ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which})${tryLabel} received an unknown frame`,
      missDetail: null,
    }
  }
  const clearFrames = framesInRange(annotated, flash.clearSentMs, flash.clearEndMs)
  const clearSettled = checkPhaseSettled(clearFrames, "blank").ok
  if (!clearSettled) {
    return {
      summary: { ...base, caught: false },
      fatalError: `Synchronized output ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which})${tryLabel} clear did not settle back to blank`,
      missDetail: null,
    }
  }
  // Piece 77 Rule 1 & Piece 79 Rule 2 (pulled pictures only): marker call must begin at or after flash sent,
  // and END (tAfterMs) at or before sent+50 ms and at or before clearSentMs.
  const flashDeadlineMs = Math.min(flash.sentMs + SYNC_OUTPUT_FLASH_DURATION_MS, flash.clearSentMs)
  const seenMarker = flashWindow.some((f) => {
    if (f.kind !== "marker") return false
    if (isPulledFrame(f.frame)) {
      return f.frame.tBeforeMs! >= flash.sentMs && f.frame.tAfterMs! <= flashDeadlineMs
    }
    return f.frame.tMs >= flash.sentMs && f.frame.tMs <= flash.clearSentMs
  })
  if (seenMarker) {
    return {
      summary: { ...base, caught: true },
      fatalError: null,
      missDetail: null,
    }
  }
  const badMarker = flashWindow.find((f) => f.kind === "marker" && isPulledFrame(f.frame))
  let missDetail: string | null = null
  if (badMarker) {
    const startOff = roundTwo(badMarker.frame.tBeforeMs! - flash.sentMs)
    const endOff = roundTwo(badMarker.frame.tAfterMs! - flash.sentMs)
    const limitOff = roundTwo(flashDeadlineMs - flash.sentMs)
    missDetail = `marker call ran ${startOff >= 0 ? `+${startOff}` : String(startOff)}..+${endOff} ms after flash sent (required start >= 0 ms and end <= +${limitOff} ms)`
  }
  return {
    summary: { ...base, caught: false },
    fatalError: null,
    missDetail,
  }
}

/**
 * Live helper used by Windows PrintWindow capture (#34529 Piece 79) so the flash retry loop
 * applies the exact same "caught" rule as `gradeMacSyncOutputStream`.
 */
export function isSyncOutputFlashTryCaught(
  frames: readonly MacSmoothScrollFrameSummary[],
  flash: SyncOutputFlashTiming,
): boolean {
  const annotated = annotateSyncFrames(frames)
  const result = evaluateSingleFlashTry(annotated, flash, "before", 1, false)
  return result.fatalError === null && result.summary.caught
}

/** Pure grader for Piece 67 (`modes.synchronized-output` via macOS `SCStream`, CHANGED rules 1a–1e and 4'). */
export function gradeMacSyncOutputStream(input: MacSyncOutputStreamInput): MacSyncOutputVerdict {
  const appLabel = input.appLabel ?? "The app"
  const reader = input.reader ?? "scstream-sync-output"
  const annotatedPre = annotateSyncFrames(input.frames)
  const maxFrameGapMs = overallMaxFrameGapMs(annotatedPre)
  const compactFrames = input.frames.map((f) => ({
    index: f.index,
    status: f.status,
    tMs: f.tMs,
    ...(f.tBeforeMs !== undefined && { tBeforeMs: f.tBeforeMs }),
    ...(f.tAfterMs !== undefined && { tAfterMs: f.tAfterMs }),
    sha256: f.sha256,
    markerY: f.markerY,
    markerPixels: f.markerPixels,
  }))

  let flashBeforeTries: readonly SyncOutputFlashTrySummary[] = []
  let flashAfterTries: readonly SyncOutputFlashTrySummary[] = []
  let flashBeforeSummary: SyncOutputFlashTrySummary | null = null
  let flashAfterSummary: SyncOutputFlashTrySummary | null = null

  const summaryEvidence = (
    rounds: readonly MacSyncOutputRoundEvaluation[],
    selfReleaseProbeMs: number | null,
    selfReleaseLabel: string,
    selfReleaseNote: string,
    slowestControlMs: number | null,
    roundHeldWaitMs: number | null,
    maxHeldGapMs: number | null,
    includeReleasedRef: boolean,
    worstAppearedMs?: number | null,
  ): Record<string, unknown> => ({
    reader,
    permission: input.permission,
    promptDetected: input.promptDetected,
    streamStopped: input.streamStopped,
    ...(input.errorCode !== null && { errorCode: input.errorCode }),
    ...(input.refusal !== null && { refusal: input.refusal }),
    ...(input.requireFlashChecks && {
      requireFlashChecks: true,
      flashBefore: flashBeforeSummary,
      flashAfter: flashAfterSummary,
      flashBeforeTries,
      flashAfterTries,
    }),
    ...(input.ownershipChecks !== undefined && { ownershipChecks: input.ownershipChecks }),
    snapshot: input.snapshot,
    snapshotEndAnswered: input.snapshotEndAnswered,
    selfReleaseProbeMs,
    selfReleaseLabel,
    selfReleaseNote,
    slowestControlMs,
    roundHeldWaitMs,
    maxHeldGapMs,
    ...(worstAppearedMs !== undefined && worstAppearedMs !== null && { worstAppearedMs }),
    ...(maxFrameGapMs !== null && { maxFrameGapMs }),
    ...(validPicture(input.blankPicture) && { blankRef: input.blankPicture.ref }),
    ...(validPicture(input.controlPicture) && { controlRef: input.controlPicture.ref }),
    ...(validPicture(input.heldPicture) && { heldRef: input.heldPicture.ref }),
    ...(includeReleasedRef && validPicture(input.releasedPicture) && { releasedRef: input.releasedPicture.ref }),
    frameCount: input.frames.length,
    rounds,
  })

  const fullEvidence = (
    rounds: readonly MacSyncOutputRoundEvaluation[],
    selfReleaseProbeMs: number | null,
    selfReleaseLabel: string,
    selfReleaseNote: string,
    slowestControlMs: number | null,
    roundHeldWaitMs: number | null,
    maxHeldGapMs: number | null,
    includeReleasedRef: boolean,
    worstAppearedMs?: number | null,
  ): Record<string, unknown> => ({
    ...summaryEvidence(
      rounds,
      selfReleaseProbeMs,
      selfReleaseLabel,
      selfReleaseNote,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
      includeReleasedRef,
      worstAppearedMs,
    ),
    ...(input.startedAtEpochMs !== undefined && { startedAtEpochMs: input.startedAtEpochMs }),
    frames: compactFrames,
  })

  const open = (
    reason: string,
    opts: {
      rounds?: readonly MacSyncOutputRoundEvaluation[]
      selfReleaseProbeMs?: number | null
      longHoldRead?: boolean
      slowestControlMs?: number | null
      roundHeldWaitMs?: number | null
      maxHeldGapMs?: number | null
    } = {},
  ): MacSyncOutputVerdict => {
    const longHoldRead = opts.longHoldRead === true
    const probeMs = longHoldRead ? (opts.selfReleaseProbeMs ?? null) : null
    const { label, note } = formatSelfReleaseNote(appLabel, probeMs, longHoldRead)
    const rounds = opts.rounds ?? []
    const slowestControlMs = opts.slowestControlMs ?? null
    const roundHeldWaitMs = opts.roundHeldWaitMs ?? null
    const maxHeldGapMs = opts.maxHeldGapMs ?? null
    return {
      outcome: "open",
      reason,
      selfReleaseProbeMs: probeMs,
      selfReleaseLabel: label,
      selfReleaseNote: note,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
      rounds,
      evidence: fullEvidence(rounds, probeMs, label, note, slowestControlMs, roundHeldWaitMs, maxHeldGapMs, false),
      observedEvidence: summaryEvidence(
        rounds,
        probeMs,
        label,
        note,
        slowestControlMs,
        roundHeldWaitMs,
        maxHeldGapMs,
        false,
      ),
    }
  }

  if (input.promptDetected === true) {
    return open(`Synchronized output stream ended: macOS prompt appeared (${input.refusal ?? "prompt detected"})`)
  }
  if (!input.permission) {
    return open(
      `Synchronized output stream ended: Screen Recording permission absent (${input.refusal ?? "no permission"})`,
    )
  }
  if (input.streamStopped) {
    return open(`Synchronized output stream ended early (${input.refusal ?? `error ${String(input.errorCode)}`})`)
  }
  if (input.refusal !== null) {
    return open(`Synchronized output stream refused: ${input.refusal}`)
  }
  const failedOwnership = input.ownershipChecks?.find((check) => !check.ok)
  if (failedOwnership) {
    return open(`Synchronized output window ownership check failed (${failedOwnership.step}); pictures discarded`)
  }
  if (input.snapshot === 1 || input.snapshot === 3) {
    return open(`Synchronized output mode 2026 was already set before the test (snapshot=${input.snapshot})`)
  }

  const annotated = annotatedPre
  const hasPulledPictures = annotated.some((f) => isPulledFrame(f.frame))
  const hasFrameAtTMs = (tMs: number) =>
    annotated.some((a) => a.frame.tMs === tMs) || input.frames.some((f) => f.tMs === tMs)
  const lastFrameBefore = (tMs: number): AnnotatedSyncFrame | undefined => {
    let found: AnnotatedSyncFrame | undefined
    for (const item of annotated) {
      if (item.frame.tMs < tMs) found = item
      else break
    }
    return found
  }

  // Condition 1 (#34529 Piece 74 & Piece 79): pull readers (PrintWindow) must prove themselves on a 50 ms flash
  // before and after the series (up to 6 tries on each side, stopping at the first caught try).
  if (input.requireFlashChecks) {
    const evaluateFlashSide = (
      which: "before" | "after",
      raw: SyncOutputFlashInput | undefined,
    ): {
      readonly tries: readonly SyncOutputFlashTrySummary[]
      readonly summary: SyncOutputFlashTrySummary | null
      readonly error: string | null
    } => {
      const tries = normalizeFlashTries(raw)
      if (tries.length === 0) {
        return {
          tries: [],
          summary: null,
          error: `Synchronized output reader is missing its ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which}); the whole series counts for nothing`,
        }
      }
      if (tries.length > SYNC_OUTPUT_FLASH_MAX_TRIES) {
        return {
          tries: [],
          summary: null,
          error: `Synchronized output ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which}) ran ${tries.length} tries (limit ${SYNC_OUTPUT_FLASH_MAX_TRIES})`,
        }
      }
      const multiTry = tries.length > 1
      const evaluated = tries.map((t, idx) => evaluateSingleFlashTry(annotated, t, which, idx + 1, multiTry))
      const summaries = evaluated.map((e) => e.summary)
      const firstCaught = summaries.find((s) => s.caught) ?? null
      const summary = firstCaught ?? summaries[summaries.length - 1] ?? null

      const fatal = evaluated.find((e) => e.fatalError !== null)
      if (fatal?.fatalError) {
        return { tries: summaries, summary, error: fatal.fatalError }
      }
      if (firstCaught !== null) {
        return { tries: summaries, summary, error: null }
      }

      const lastDetail = [...evaluated].reverse().find((e) => e.missDetail !== null)?.missDetail ?? null
      const gapSuffix = maxFrameGapMs !== null ? ` (max frame gap ${maxFrameGapMs} ms)` : ""
      if (multiTry) {
        const detailPart = lastDetail ? `: last try ${lastDetail}` : ""
        return {
          tries: summaries,
          summary,
          error: `Synchronized output reader missed the ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which}) on all ${tries.length} tries${detailPart}; the whole series counts for nothing${gapSuffix}`,
        }
      }
      if (lastDetail) {
        return {
          tries: summaries,
          summary,
          error: `Synchronized output reader missed the ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which}): ${lastDetail}; the whole series counts for nothing${gapSuffix}`,
        }
      }
      return {
        tries: summaries,
        summary,
        error: `Synchronized output reader missed the ${SYNC_OUTPUT_FLASH_DURATION_MS} ms self-check flash (${which}); the whole series counts for nothing${gapSuffix}`,
      }
    }

    const beforeEval = evaluateFlashSide("before", input.flashBefore)
    const afterEval = evaluateFlashSide("after", input.flashAfter)
    flashBeforeTries = beforeEval.tries
    flashBeforeSummary = beforeEval.summary
    flashAfterTries = afterEval.tries
    flashAfterSummary = afterEval.summary
    if (beforeEval.error) return open(beforeEval.error)
    if (afterEval.error) return open(afterEval.error)
  }

  // 1. Blank baseline check.
  const blankFrames = framesInRange(annotated, input.blankStartMs, input.blankEndMs)
  if (blankFrames.some((f) => f.kind === "unknown")) {
    return open("Synchronized output stream received an unknown or undecodable frame during the blank baseline")
  }
  if (blankFrames.some((f) => f.kind === "marker")) {
    return open("Synchronized output marker color was already visible on the blank baseline")
  }
  const blankSettled = checkPhaseSettled(blankFrames, "blank")
  if (!blankSettled.ok) {
    return open("Synchronized output stream did not settle on a blank baseline before the long hold")
  }
  if (
    !validPicture(input.blankPicture) ||
    !hasFrameAtTMs(input.blankPicture.tMs) ||
    input.blankPicture.pixelsSha256 !== blankSettled.lastComplete.frame.sha256
  ) {
    return open("Synchronized output stream is missing a valid stored blank baseline picture")
  }

  // 2. Long hold probe (Rule 1a): 1,000 ms without ending mode 2026, measuring T.
  if (!input.probePosAnswered || !input.probeClearPosAnswered) {
    return open("Synchronized output cursor position question went unanswered during the 1,000 ms long hold")
  }
  const probeDurationMs = roundTwo(input.probeEndMs - input.probeSentMs)
  if (probeDurationMs < MAC_SYNC_OUTPUT_LONG_HOLD_MS - 50) {
    return open(
      `Synchronized output long hold lasted only ${probeDurationMs} ms (required ${MAC_SYNC_OUTPUT_LONG_HOLD_MS} ms)`,
    )
  }
  const preProbe = lastFrameBefore(input.probeSentMs)
  if (!preProbe || preProbe.kind !== "blank") {
    return open("Synchronized output window was not blank before the 1,000 ms long hold")
  }
  const probeFrames = framesInRange(annotated, input.probeSentMs, input.probeEndMs)
  const probeClearFrames = framesInRange(annotated, input.probeClearSentMs, input.probeClearEndMs)
  if (probeFrames.some((f) => f.kind === "unknown") || probeClearFrames.some((f) => f.kind === "unknown")) {
    return open("Synchronized output stream received an unknown or undecodable frame during the 1,000 ms long hold")
  }
  if (probeFrames.length < MAC_SYNC_OUTPUT_MIN_HELD_FRAMES) {
    return open(
      `Synchronized output recorded only ${probeFrames.length} picture(s) during the 1,000 ms long hold (need at least ${MAC_SYNC_OUTPUT_MIN_HELD_FRAMES})`,
    )
  }
  const probeClearSettled = checkPhaseSettled(probeClearFrames, "blank")
  if (!probeClearSettled.ok) {
    return open("Synchronized output clear after the 1,000 ms long hold did not settle back to blank")
  }
  const firstProbeMarkerIdx = probeFrames.findIndex((f) => f.kind === "marker")
  // Piece 79 Rule 1 (pulled pictures only): whole pictures inside the long hold whose call began
  // at/after paint sent and ended at/before CSI ? 2026 l (`probeClearSentMs`).
  const probeWholeFrames = hasPulledPictures
    ? annotated.filter(
        ({ frame }) =>
          isPulledFrame(frame) &&
          frame.tBeforeMs! >= input.probeSentMs &&
          frame.tAfterMs! <= input.probeClearSentMs,
      )
    : []
  const firstWholeProbeMarkerIdx = hasPulledPictures
    ? probeWholeFrames.findIndex((f) => f.kind === "marker")
    : -1
  const probeWholeAllMarkerAfterFirst =
    firstWholeProbeMarkerIdx >= 0 &&
    probeWholeFrames.slice(firstWholeProbeMarkerIdx).every((f) => f.kind === "marker")
  const selfReleaseProbeMs = hasPulledPictures
    ? firstWholeProbeMarkerIdx >= 0
      ? roundTwo(probeWholeFrames[firstWholeProbeMarkerIdx]!.frame.tAfterMs! - input.probeSentMs)
      : firstProbeMarkerIdx >= 0
        ? roundTwo(probeFrames[firstProbeMarkerIdx]!.frame.tMs - input.probeSentMs)
        : null
    : firstProbeMarkerIdx >= 0
      ? roundTwo(probeFrames[firstProbeMarkerIdx]!.frame.tMs - input.probeSentMs)
      : null
  // Piece 77 Rule 2 (pulled pictures only): T stays as measured and stored, while Yes compares against
  // the last picture of the long hold that surely was still blank (by its START, tBeforeMs).
  let lastProbeBlankMs: number | null = null
  if (hasPulledPictures) {
    const beforeMarker = firstProbeMarkerIdx >= 0 ? probeFrames.slice(0, firstProbeMarkerIdx) : probeFrames
    const firstMarkerStart =
      firstProbeMarkerIdx >= 0 ? (probeFrames[firstProbeMarkerIdx]!.frame.tBeforeMs ?? Infinity) : Infinity
    for (let i = beforeMarker.length - 1; i >= 0; i -= 1) {
      const candidate = beforeMarker[i]!
      if (
        candidate.kind === "blank" &&
        isPulledFrame(candidate.frame) &&
        candidate.frame.tBeforeMs! >= input.probeSentMs &&
        candidate.frame.tAfterMs! <= input.probeEndMs &&
        candidate.frame.tBeforeMs! <= firstMarkerStart
      ) {
        lastProbeBlankMs = roundTwo(candidate.frame.tBeforeMs! - input.probeSentMs)
        break
      }
    }
  }
  const probeGapMs =
    firstProbeMarkerIdx >= 0 ? maxGapToMarker(annotated, probeFrames, input.probeSentMs, firstProbeMarkerIdx) : null
  const { label: selfReleaseLabel, note: selfReleaseNote } = formatSelfReleaseNote(appLabel, selfReleaseProbeMs, true)

  // 3. Round structure check: 3 rounds, round 2 held-first.
  if (input.rounds.length !== MAC_SYNC_OUTPUT_ROUNDS) {
    return open(
      `Synchronized output stream completed ${input.rounds.length} of ${MAC_SYNC_OUTPUT_ROUNDS} required rounds`,
      { longHoldRead: true, selfReleaseProbeMs },
    )
  }
  for (let i = 0; i < MAC_SYNC_OUTPUT_ROUNDS; i += 1) {
    const r = input.rounds[i]!
    const expectedHeldFirst = MAC_SYNC_OUTPUT_ROUND_HELD_FIRST[i]!
    if (r.round !== i + 1 || r.heldFirst !== expectedHeldFirst) {
      return open(
        `Synchronized output round ${i + 1} order mismatch (expected heldFirst=${String(expectedHeldFirst)}, got ${String(r.heldFirst)})`,
        { longHoldRead: true, selfReleaseProbeMs },
      )
    }
  }

  const roundEvals: MacSyncOutputRoundEvaluation[] = []
  const roundOverlapMarkers: Array<{
    readonly round: number
    readonly releaseSentMs: number
    readonly marker: AnnotatedSyncFrame | undefined
    readonly earlierWholeMarker: boolean
  }> = []
  const roundPreHeldBlank: Array<{ readonly round: number; readonly blank: boolean }> = []
  const roundWholeHeldMarkerMs: Array<{ readonly round: number; readonly firstWholeMarkerMs: number | null }> = []
  let maxHeldGapMs: number | null = probeGapMs
  let round1ControlFrames: readonly AnnotatedSyncFrame[] = []
  let round1HeldFrames: readonly AnnotatedSyncFrame[] = []
  let round1ReleaseFrames: readonly AnnotatedSyncFrame[] = []

  for (const round of input.rounds) {
    const allPositionsAnswered =
      round.controlPosAnswered &&
      round.controlClearPosAnswered &&
      round.releasePosAnswered &&
      round.heldClearPosAnswered

    const controlFrames = framesInRange(annotated, round.controlSentMs, round.controlEndMs)
    const controlClearFrames = framesInRange(annotated, round.controlClearSentMs, round.controlClearEndMs)
    // Piece 77 Rule 3 & Piece 79 Rules 1/3 (pulled pictures only): a picture overlapping releaseSentMs counts for
    // neither side; "inside the hold" requires END <= releaseSentMs, "after" requires START >= releaseSentMs.
    const heldFrames = hasPulledPictures
      ? annotated.filter(({ frame }) =>
          isPulledFrame(frame)
            ? frame.tMs >= round.heldSentMs &&
              frame.tAfterMs! <= round.releaseSentMs &&
              frame.tBeforeMs! < round.releaseSentMs
            : frame.tMs >= round.heldSentMs && frame.tMs <= round.releaseSentMs,
        )
      : framesInRange(annotated, round.heldSentMs, round.releaseSentMs)
    const heldWholeFrames = hasPulledPictures
      ? heldFrames.filter(
          ({ frame }) =>
            isPulledFrame(frame) &&
            frame.tBeforeMs! >= round.heldSentMs &&
            frame.tAfterMs! <= round.releaseSentMs,
        )
      : heldFrames
    const overlapReleaseFrames = hasPulledPictures
      ? annotated.filter(
          ({ frame }) =>
            isPulledFrame(frame) &&
            frame.tBeforeMs! < round.releaseSentMs &&
            frame.tAfterMs! > round.releaseSentMs,
        )
      : []
    const releaseFrames = hasPulledPictures
      ? annotated.filter(({ frame }) =>
          isPulledFrame(frame)
            ? frame.tBeforeMs! >= round.releaseSentMs && frame.tMs <= round.releaseEndMs
            : frame.tMs > round.releaseSentMs && frame.tMs <= round.releaseEndMs,
        )
      : framesInRange(annotated, round.releaseSentMs, round.releaseEndMs, true)
    const heldClearFrames = framesInRange(annotated, round.heldClearSentMs, round.heldClearEndMs)

    const firstWholeHeldMarker = hasPulledPictures ? heldWholeFrames.find((f) => f.kind === "marker") : undefined
    const firstWholeHeldMs =
      firstWholeHeldMarker !== undefined
        ? roundTwo(firstWholeHeldMarker.frame.tAfterMs! - round.heldSentMs)
        : null
    roundWholeHeldMarkerMs.push({ round: round.round, firstWholeMarkerMs: firstWholeHeldMs })
    roundOverlapMarkers.push({
      round: round.round,
      releaseSentMs: round.releaseSentMs,
      marker: overlapReleaseFrames.find((f) => f.kind === "marker"),
      earlierWholeMarker: firstWholeHeldMarker !== undefined,
    })

    const unknownFrames =
      controlFrames.filter((f) => f.kind === "unknown").length +
      controlClearFrames.filter((f) => f.kind === "unknown").length +
      heldFrames.filter((f) => f.kind === "unknown").length +
      overlapReleaseFrames.filter((f) => f.kind === "unknown").length +
      releaseFrames.filter((f) => f.kind === "unknown").length +
      heldClearFrames.filter((f) => f.kind === "unknown").length

    const preControl = lastFrameBefore(round.controlSentMs)
    const preHeld = lastFrameBefore(round.heldSentMs)
    const preControlBlank = preControl !== undefined && preControl.kind === "blank"
    const preHeldBlank = preHeld !== undefined && preHeld.kind === "blank"
    roundPreHeldBlank.push({ round: round.round, blank: preHeldBlank })

    const firstControlMarker = controlFrames.find(
      (f) => f.kind === "marker" && (!isPulledFrame(f.frame) || f.frame.tBeforeMs! >= round.controlSentMs),
    )
    const controlLatencyMs =
      preControlBlank && firstControlMarker ? roundTwo(firstControlMarker.frame.tMs - round.controlSentMs) : null
    const controlSettledCheck = checkPhaseSettled(controlFrames, "marker")
    const controlClearCheck = checkPhaseSettled(controlClearFrames, "blank")

    const heldDurationMs = roundTwo(round.releaseSentMs - round.heldSentMs)
    const firstHeldMarkerIdx = heldFrames.findIndex((f) => f.kind === "marker")
    const heldShowedMarker = firstHeldMarkerIdx >= 0
    const heldFirstMarkerMs = hasPulledPictures
      ? firstWholeHeldMs !== null
        ? firstWholeHeldMs
        : heldShowedMarker
          ? roundTwo(heldFrames[firstHeldMarkerIdx]!.frame.tMs - round.heldSentMs)
          : null
      : heldShowedMarker
        ? roundTwo(heldFrames[firstHeldMarkerIdx]!.frame.tMs - round.heldSentMs)
        : null
    const heldGapMs = heldShowedMarker
      ? maxGapToMarker(annotated, heldFrames, round.heldSentMs, firstHeldMarkerIdx)
      : null
    if (heldGapMs !== null && (maxHeldGapMs === null || heldGapMs > maxHeldGapMs)) {
      maxHeldGapMs = heldGapMs
    }

    const firstReleaseMarker = releaseFrames.find((f) => f.kind === "marker")
    const releasedFromPaintMs = firstReleaseMarker ? roundTwo(firstReleaseMarker.frame.tMs - round.heldSentMs) : null
    const releaseSettledCheck = checkPhaseSettled(releaseFrames, "marker")
    const releasedShowedMarker = firstReleaseMarker !== undefined && releaseSettledCheck.ok
    const heldClearCheck = checkPhaseSettled(heldClearFrames, "blank")

    if (round.round === 1) {
      if (controlSettledCheck.ok) round1ControlFrames = controlFrames
      round1HeldFrames = heldFrames
      if (releaseSettledCheck.ok) round1ReleaseFrames = releaseFrames
    }

    roundEvals.push({
      round: round.round,
      heldFirst: round.heldFirst,
      controlLatencyMs,
      controlSettled: preControlBlank && controlSettledCheck.ok,
      controlCleared: controlClearCheck.ok,
      heldDurationMs,
      heldFrameCount: heldFrames.length,
      heldShowedMarker,
      heldFirstMarkerMs,
      heldGapMs,
      releasedShowedMarker,
      releasedFromPaintMs,
      releasedSettled: preHeldBlank && releaseSettledCheck.ok,
      heldCleared: heldClearCheck.ok,
      unknownFrames,
      allPositionsAnswered,
    })
  }

  // Hard open gates across all 3 rounds.
  const badUnknown = roundEvals.find((r) => r.unknownFrames > 0)
  if (badUnknown) {
    return open(
      `Synchronized output stream received ${badUnknown.unknownFrames} unknown or undecodable frame(s) in round ${badUnknown.round}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, maxHeldGapMs },
    )
  }
  const badPos = roundEvals.find((r) => !r.allPositionsAnswered)
  if (badPos) {
    return open(`Synchronized output cursor position question went unanswered in round ${badPos.round}`, {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      maxHeldGapMs,
    })
  }
  const badControl = roundEvals.find((r) => r.controlLatencyMs === null || !r.controlSettled)
  if (badControl) {
    return open(
      `Synchronized output control paint did not start blank and settle with the marker in round ${badControl.round}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, maxHeldGapMs },
    )
  }
  const badPreHeld = roundPreHeldBlank.find((r) => !r.blank)
  if (badPreHeld) {
    return open(`Synchronized output window was not blank before the held paint in round ${badPreHeld.round}`, {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      maxHeldGapMs,
    })
  }
  const badClear = roundEvals.find((r) => !r.controlCleared || !r.heldCleared)
  if (badClear) {
    const which = !badClear.controlCleared ? "control" : "held"
    return open(`Synchronized output ${which} clear did not settle back to blank in round ${badClear.round}`, {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      maxHeldGapMs,
    })
  }

  const slowestControlMs = roundTwo(Math.max(...roundEvals.map((r) => r.controlLatencyMs!)))
  const roundHeldWaitMs =
    selfReleaseProbeMs === null || selfReleaseProbeMs > MAC_SYNC_OUTPUT_HALF_THRESHOLD_MS
      ? MAC_SYNC_OUTPUT_CAP_HOLD_WAIT_MS
      : selfReleaseProbeMs <= MAC_SYNC_OUTPUT_NO_MAX_MS
        ? MAC_SYNC_OUTPUT_NO_HOLD_WAIT_MS
        : roundTwo(selfReleaseProbeMs / 2)

  // Piece 77 Rule 3 & Piece 79 Rule 3 (pulled pictures only): an overlapping picture WITH the marker around
  // CSI ? 2026 l opens the round ONLY if no earlier whole picture of that round showed the marker.
  const overlapMarkerRound = roundOverlapMarkers.find((entry) => entry.marker !== undefined && !entry.earlierWholeMarker)
  if (overlapMarkerRound && overlapMarkerRound.marker) {
    const startOff = roundTwo(overlapMarkerRound.marker.frame.tBeforeMs! - overlapMarkerRound.releaseSentMs)
    const endOff = roundTwo(overlapMarkerRound.marker.frame.tAfterMs! - overlapMarkerRound.releaseSentMs)
    return open(
      `Synchronized output round ${overlapMarkerRound.round} had a marker picture overlapping CSI ? 2026 l (${startOff} ms to +${endOff} ms around release); cannot tell whether the marker appeared before or after release. ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }

  // Rule 4': marker inside the wait of a round later than 100 ms -> open.
  const lateInsideWait = roundEvals.find(
    (r) => r.heldShowedMarker && r.heldFirstMarkerMs !== null && r.heldFirstMarkerMs > MAC_SYNC_OUTPUT_NO_MAX_MS,
  )
  if (lateInsideWait) {
    return open(
      `Synchronized output marker showed inside the held wait after ${lateInsideWait.heldFirstMarkerMs} ms in round ${lateInsideWait.round} (exceeds ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms limit). ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }

  // Round disagreement -> open.
  const allHeldBlank = roundEvals.every((r) => !r.heldShowedMarker)
  const allHeldShowed = roundEvals.every((r) => r.heldShowedMarker)
  if (!allHeldBlank && !allHeldShowed) {
    const summary = roundEvals
      .map((r) => `r${r.round}:${r.heldShowedMarker ? `shown@${r.heldFirstMarkerMs}ms` : "held"}`)
      .join(", ")
    return open(`Synchronized output rounds disagreed (${summary}). ${selfReleaseNote}`, {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
    })
  }

  // Verify stored control & held pictures and real strictly increasing timestamps.
  if (!picturesFrame(input.controlPicture, round1ControlFrames, "marker")) {
    return open("Synchronized output stream is missing a valid stored control picture", {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
    })
  }
  const round1HeldShowed = roundEvals.some((r) => r.round === 1 && r.heldShowedMarker)
  if (!picturesFrame(input.heldPicture, round1HeldFrames, round1HeldShowed ? "marker" : "blank")) {
    return open("Synchronized output stream is missing a valid stored held picture", {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
    })
  }
  if (
    !(input.blankPicture.tMs < input.controlPicture.tMs && input.controlPicture.tMs < input.heldPicture.tMs) ||
    !(
      input.blankPicture.capturedAt < input.controlPicture.capturedAt &&
      input.controlPicture.capturedAt < input.heldPicture.capturedAt
    )
  ) {
    return open("Synchronized output picture timestamps are not strictly increasing", {
      longHoldRead: true,
      rounds: roundEvals,
      selfReleaseProbeMs,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
    })
  }

  // YES path (Rules 1b, 1c, 2): requires T > 100 (or "over 1,000"), wait = min(300, T/2) >= 2x slowest control,
  // all 3 rounds held blank with >= 3 pictures, and marker shows after CSI ? 2026 l at least 40 ms before T.
  if (allHeldBlank) {
    if (selfReleaseProbeMs !== null && selfReleaseProbeMs <= MAC_SYNC_OUTPUT_NO_MAX_MS) {
      return open(
        `Synchronized output long hold showed the marker at ${selfReleaseProbeMs} ms without the end, contradicting the held rounds. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    const targetWaitMs =
      selfReleaseProbeMs === null || selfReleaseProbeMs > MAC_SYNC_OUTPUT_HALF_THRESHOLD_MS
        ? MAC_SYNC_OUTPUT_CAP_HOLD_WAIT_MS
        : roundTwo(selfReleaseProbeMs / 2)
    if (targetWaitMs < roundTwo(2 * slowestControlMs)) {
      return open(
        `Synchronized output: the app lets go too soon to tell (wait ${targetWaitMs} ms is less than twice the slowest control ${slowestControlMs} ms). ${selfReleaseNote}`,
        {
          longHoldRead: true,
          rounds: roundEvals,
          selfReleaseProbeMs,
          slowestControlMs,
          roundHeldWaitMs: targetWaitMs,
          maxHeldGapMs,
        },
      )
    }
    const shortWait = roundEvals.find((r) => r.heldDurationMs < targetWaitMs - 2)
    if (shortWait) {
      return open(
        `Synchronized output held wait in round ${shortWait.round} was ${shortWait.heldDurationMs} ms (required at least ${targetWaitMs} ms). ${selfReleaseNote}`,
        {
          longHoldRead: true,
          rounds: roundEvals,
          selfReleaseProbeMs,
          slowestControlMs,
          roundHeldWaitMs: targetWaitMs,
          maxHeldGapMs,
        },
      )
    }
    const tooFew = roundEvals.find((r) => r.heldFrameCount < MAC_SYNC_OUTPUT_MIN_HELD_FRAMES)
    if (tooFew) {
      return open(
        `Synchronized output recorded only ${tooFew.heldFrameCount} picture(s) during the held window in round ${tooFew.round} (need at least ${MAC_SYNC_OUTPUT_MIN_HELD_FRAMES}). ${selfReleaseNote}`,
        {
          longHoldRead: true,
          rounds: roundEvals,
          selfReleaseProbeMs,
          slowestControlMs,
          roundHeldWaitMs: targetWaitMs,
          maxHeldGapMs,
        },
      )
    }
    const noRelease = roundEvals.find(
      (r) => !r.releasedShowedMarker || !r.releasedSettled || r.releasedFromPaintMs === null,
    )
    if (noRelease) {
      return open(
        `Synchronized output marker did not appear and settle after CSI ? 2026 l in round ${noRelease.round}. ${selfReleaseNote}`,
        {
          longHoldRead: true,
          rounds: roundEvals,
          selfReleaseProbeMs,
          slowestControlMs,
          roundHeldWaitMs: targetWaitMs,
          maxHeldGapMs,
        },
      )
    }
    // Rule 1c (and Piece 77 Rule 2 for pulled pictures): marker after CSI ? 2026 l (by its END) must arrive at least
    // 40 ms before the last surely-blank long-hold picture (by its START, tBeforeMs) on pulled pictures, or before T on Mac streams.
    if (hasPulledPictures) {
      if (lastProbeBlankMs === null) {
        return open(
          `Synchronized output long hold recorded no surely-blank picture before ${selfReleaseProbeMs !== null ? `T (${selfReleaseLabel} ms)` : `end (${MAC_SYNC_OUTPUT_LONG_HOLD_MS} ms)`}, so release before self-release cannot be proven. ${selfReleaseNote}`,
          {
            longHoldRead: true,
            rounds: roundEvals,
            selfReleaseProbeMs,
            slowestControlMs,
            roundHeldWaitMs: targetWaitMs,
            maxHeldGapMs,
          },
        )
      }
      const releaseCeilingMs = roundTwo(lastProbeBlankMs - MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS)
      const lateRelease = roundEvals.find((r) => r.releasedFromPaintMs! > releaseCeilingMs)
      if (lateRelease) {
        return open(
          `Synchronized output marker appeared at ${lateRelease.releasedFromPaintMs} ms from the paint in round ${lateRelease.round}, not at least ${MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS} ms before the last surely-blank long-hold picture at ${lastProbeBlankMs} ms (limit ${releaseCeilingMs} ms; T=${selfReleaseLabel} ms). ${selfReleaseNote}`,
          {
            longHoldRead: true,
            rounds: roundEvals,
            selfReleaseProbeMs,
            slowestControlMs,
            roundHeldWaitMs: targetWaitMs,
            maxHeldGapMs,
          },
        )
      }
    } else {
      const releaseCeilingMs = roundTwo(
        (selfReleaseProbeMs ?? MAC_SYNC_OUTPUT_LONG_HOLD_MS) - MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS,
      )
      const lateRelease = roundEvals.find((r) => r.releasedFromPaintMs! > releaseCeilingMs)
      if (lateRelease) {
        return open(
          `Synchronized output marker appeared at ${lateRelease.releasedFromPaintMs} ms from the paint in round ${lateRelease.round}, not at least ${MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS} ms before T (${selfReleaseLabel} ms). ${selfReleaseNote}`,
          {
            longHoldRead: true,
            rounds: roundEvals,
            selfReleaseProbeMs,
            slowestControlMs,
            roundHeldWaitMs: targetWaitMs,
            maxHeldGapMs,
          },
        )
      }
    }
    if (!picturesFrame(input.releasedPicture, round1ReleaseFrames, "marker")) {
      return open("Synchronized output stream is missing a valid stored released picture", {
        longHoldRead: true,
        rounds: roundEvals,
        selfReleaseProbeMs,
        slowestControlMs,
        roundHeldWaitMs: targetWaitMs,
        maxHeldGapMs,
      })
    }
    if (
      !(input.heldPicture.tMs < input.releasedPicture.tMs) ||
      !(input.heldPicture.capturedAt < input.releasedPicture.capturedAt)
    ) {
      return open("Synchronized output released picture timestamp is not later than the held picture", {
        longHoldRead: true,
        rounds: roundEvals,
        selfReleaseProbeMs,
        slowestControlMs,
        roundHeldWaitMs: targetWaitMs,
        maxHeldGapMs,
      })
    }
    return {
      outcome: "supported",
      reason: `In all three rounds (round 2 held first), the paint stayed off screen for ${targetWaitMs} ms (>= 2x slowest control ${slowestControlMs} ms, >= ${MAC_SYNC_OUTPUT_MIN_HELD_FRAMES} pictures per hold) and appeared after CSI ? 2026 l at least ${MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS} ms before T. ${selfReleaseNote}`,
      selfReleaseProbeMs,
      selfReleaseLabel,
      selfReleaseNote,
      slowestControlMs,
      roundHeldWaitMs: targetWaitMs,
      maxHeldGapMs,
      rounds: roundEvals,
      evidence: fullEvidence(
        roundEvals,
        selfReleaseProbeMs,
        selfReleaseLabel,
        selfReleaseNote,
        slowestControlMs,
        targetWaitMs,
        maxHeldGapMs,
        true,
      ),
      observedEvidence: summaryEvidence(
        roundEvals,
        selfReleaseProbeMs,
        selfReleaseLabel,
        selfReleaseNote,
        slowestControlMs,
        targetWaitMs,
        maxHeldGapMs,
        true,
      ),
    }
  }

  // NO path (Rules 1d, 3 for Mac streams; Piece 79 Rules 1–6 for pulled pictures):
  if (hasPulledPictures) {
    // Piece 79 Rule 1 (long hold): at least one whole picture (began >= probeSentMs, ended <= probeClearSentMs)
    // shows the marker, and all whole pictures from then on until CSI ? 2026 l show it.
    if (firstWholeProbeMarkerIdx < 0) {
      return open(
        `Synchronized output long hold recorded no whole picture showing the marker between paint and CSI ? 2026 l, so No is refused. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    if (!probeWholeAllMarkerAfterFirst) {
      return open(
        `Synchronized output long hold did not keep showing the marker in every picture until CSI ? 2026 l, so No is refused. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    // Piece 79 Rule 2 (long hold): worst case from sending paint to END of first whole marker call <= 100 ms.
    const probeWorstMs = roundTwo(probeWholeFrames[firstWholeProbeMarkerIdx]!.frame.tAfterMs! - input.probeSentMs)
    if (probeWorstMs > MAC_SYNC_OUTPUT_NO_MAX_MS) {
      return open(
        `Synchronized output long hold did not show the marker within ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms (worst case ${probeWorstMs} ms), so No is refused. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    // Piece 79 Rules 1 & 2 (three held rounds): each round has a whole marker picture (began >= heldSentMs,
    // ended <= releaseSentMs) whose call ENDED within 100 ms of sending the paint.
    const missingWholeRound = roundWholeHeldMarkerMs.find((r) => r.firstWholeMarkerMs === null)
    if (missingWholeRound) {
      return open(
        `Synchronized output round ${missingWholeRound.round} recorded no whole picture showing the marker between paint and CSI ? 2026 l, so No is refused. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    const slowWholeRound = roundWholeHeldMarkerMs.find((r) => r.firstWholeMarkerMs! > MAC_SYNC_OUTPUT_NO_MAX_MS)
    if (slowWholeRound) {
      return open(
        `Synchronized output round ${slowWholeRound.round} first whole marker call ended at ${slowWholeRound.firstWholeMarkerMs} ms (limit ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms), so No is refused. ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    if (input.snapshot === 2) {
      return open(
        `Synchronized output painted inside mode 2026 in all three rounds, but the app names mode 2026 in DECRPM (snapshot=${input.snapshot}). ${selfReleaseNote}`,
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    if (input.snapshot === null && !input.snapshotEndAnswered) {
      return open(
        "Synchronized output DECRPM 2026 query received neither an answer nor the end marker, so mode 2026 support is unknown",
        { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
      )
    }
    const worstAppearedMs = roundTwo(
      Math.max(probeWorstMs, ...roundWholeHeldMarkerMs.map((r) => r.firstWholeMarkerMs!)),
    )
    return {
      outcome: "unsupported",
      reason: `The paint appeared within ${worstAppearedMs} ms while synchronized output was on, in all three rounds. Long hold worst case ${probeWorstMs} ms (limit ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms). The three controls without the mode showed it too (slowest ${slowestControlMs} ms), and the app does not name mode 2026.`,
      selfReleaseProbeMs,
      selfReleaseLabel,
      selfReleaseNote,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
      rounds: roundEvals,
      evidence: fullEvidence(
        roundEvals,
        selfReleaseProbeMs,
        selfReleaseLabel,
        selfReleaseNote,
        slowestControlMs,
        roundHeldWaitMs,
        maxHeldGapMs,
        false,
        worstAppearedMs,
      ),
      observedEvidence: summaryEvidence(
        roundEvals,
        selfReleaseProbeMs,
        selfReleaseLabel,
        selfReleaseNote,
        slowestControlMs,
        roundHeldWaitMs,
        maxHeldGapMs,
        false,
        worstAppearedMs,
      ),
    }
  }

  // Mac streams NO path (Rules 1d, 3): unchanged.
  if (selfReleaseProbeMs === null || selfReleaseProbeMs > MAC_SYNC_OUTPUT_NO_MAX_MS) {
    return open(
      `Synchronized output long hold did not show the marker within ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms (T=${selfReleaseLabel} ms), so No is refused. ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }
  if (probeGapMs === null || probeGapMs > MAC_SYNC_OUTPUT_MAX_GAP_MS) {
    return open(
      `Synchronized output had a ${String(probeGapMs)} ms gap around the paint during the 1,000 ms long hold (limit ${MAC_SYNC_OUTPUT_MAX_GAP_MS} ms). ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }
  const bigGap = roundEvals.find((r) => r.heldGapMs === null || r.heldGapMs > MAC_SYNC_OUTPUT_MAX_GAP_MS)
  if (bigGap) {
    return open(
      `Synchronized output had a ${String(bigGap.heldGapMs)} ms gap around the paint inside mode 2026 in round ${bigGap.round} (limit ${MAC_SYNC_OUTPUT_MAX_GAP_MS} ms). ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }
  if (input.snapshot === 2) {
    return open(
      `Synchronized output painted inside mode 2026 in all three rounds, but the app names mode 2026 in DECRPM (snapshot=${input.snapshot}). ${selfReleaseNote}`,
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }
  if (input.snapshot === null && !input.snapshotEndAnswered) {
    return open(
      "Synchronized output DECRPM 2026 query received neither an answer nor the end marker, so mode 2026 support is unknown",
      { longHoldRead: true, rounds: roundEvals, selfReleaseProbeMs, slowestControlMs, roundHeldWaitMs, maxHeldGapMs },
    )
  }

  return {
    outcome: "unsupported",
    reason: `In the 1,000 ms long hold (T=${selfReleaseProbeMs} ms <= ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms) and all three rounds (round 2 held first), the marker appeared while mode 2026 was still on within ${MAC_SYNC_OUTPUT_NO_MAX_MS} ms (max gap ${maxHeldGapMs} ms <= ${MAC_SYNC_OUTPUT_MAX_GAP_MS} ms), matching the three controls (slowest ${slowestControlMs} ms), and the app does not name mode 2026. ${selfReleaseNote}`,
    selfReleaseProbeMs,
    selfReleaseLabel,
    selfReleaseNote,
    slowestControlMs,
    roundHeldWaitMs,
    maxHeldGapMs,
    rounds: roundEvals,
    evidence: fullEvidence(
      roundEvals,
      selfReleaseProbeMs,
      selfReleaseLabel,
      selfReleaseNote,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
      false,
    ),
    observedEvidence: summaryEvidence(
      roundEvals,
      selfReleaseProbeMs,
      selfReleaseLabel,
      selfReleaseNote,
      slowestControlMs,
      roundHeldWaitMs,
      maxHeldGapMs,
      false,
    ),
  }
}

/**
 * Run the Piece 67 fast-picture stream for `modes.synchronized-output` (mode 2026) on hosted macOS (Terminal & Warp).
 * Never falls back to single-picture capture on stream failure.
 */
export async function macSyncOutputStreamResult(
  ctx: TermProbeSource,
  snapshot: MacSmoothScrollDecrpmPs | null,
  snapshotEndAnswered: boolean,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macSyncOutputStream ?? ctx.windowsSyncOutputStream
  if (!driver) {
    return {
      pass: false,
      tests: [
        { id: "criterion", status: "probe-todo", reason: "modes.synchronized-output: fast picture stream unavailable" },
      ],
    }
  }
  if (snapshot === 1 || snapshot === 3) {
    return {
      pass: false,
      response: JSON.stringify({ snapshot, snapshotEndAnswered }),
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: `Synchronized output mode 2026 was already set before the test (snapshot=${snapshot})`,
        },
      ],
    }
  }
  const grid = await driver.readGrid()
  if (!grid || grid.rows < 3 || grid.cols < 8) {
    return {
      pass: false,
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: "modes.synchronized-output: macOS terminal grid unavailable or too small",
        },
      ],
    }
  }

  const waitMs = driver.waitMs
  const nowEpochMs = driver.epochNow
  const longHoldMs = driver.longHoldMs ?? MAC_SYNC_OUTPUT_LONG_HOLD_MS
  const controlWindowMs = driver.controlWindowMs ?? MAC_SYNC_OUTPUT_CONTROL_WINDOW_MS
  const releaseWindowMs = driver.releaseWindowMs ?? MAC_SYNC_OUTPUT_RELEASE_WINDOW_MS
  const clearSettleMs = driver.clearSettleMs ?? MAC_SYNC_OUTPUT_CLEAR_SETTLE_MS
  const blankSettleMs = driver.blankSettleMs ?? MAC_SYNC_OUTPUT_BLANK_SETTLE_MS
  const flashDurationMs = driver.flashDurationMs ?? SYNC_OUTPUT_FLASH_DURATION_MS
  const requireFlashChecks = driver.requireFlashChecks === true
  const noQueryInsideHold = driver.noQueryInsideHold === true

  const [mr, mg, mb] = MAC_SYNC_OUTPUT_MARKER_RGB
  const markerWidth = Math.min(12, Math.max(4, grid.cols - 3))
  const paintMarker = `\x1b[2;2H\x1b[48;2;${mr};${mg};${mb}m${" ".repeat(markerWidth)}\x1b[0m`
  const clearScreen = "\x1b[0m\x1b[2J\x1b[H"

  try {
    ctx.write(`\x1b[?25l\x1b[?2026l${clearScreen}`)
    await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)

    let sessionStartedAtEpochMs = 0
    const streamResult = await driver.run(async (session) => {
      sessionStartedAtEpochMs = session.startedAtEpochMs
      const clockMs = () => nowEpochMs() - session.startedAtEpochMs

      // 1. Blank baseline.
      await session.checkOwnership?.("before blank baseline")
      session.mark("sync-blank")
      const blankStartMs = clockMs()
      await waitMs(blankSettleMs)
      const blankEndMs = clockMs()
      session.mark("idle")
      await session.checkOwnership?.("after blank baseline")

      const maxFlashTries =
        requireFlashChecks && session.checkFlashCaught
          ? Math.max(1, Math.min(SYNC_OUTPUT_FLASH_MAX_TRIES, driver.flashMaxTries ?? SYNC_OUTPUT_FLASH_MAX_TRIES))
          : 1

      const runFlashCheck = async (which: "before" | "after"): Promise<readonly SyncOutputFlashTiming[]> => {
        const tries: SyncOutputFlashTiming[] = []
        for (let attempt = 1; attempt <= maxFlashTries; attempt += 1) {
          const stepSuffix = maxFlashTries > 1 ? ` try ${attempt}` : ""
          await session.checkOwnership?.(`before ${which} 50ms flash${stepSuffix}`)
          session.mark("idle")
          const sentMs = clockMs()
          ctx.write(paintMarker)
          const remFlash = sentMs + flashDurationMs - clockMs()
          if (remFlash > 0) await waitMs(remFlash)
          const flashEndMs = clockMs()
          const clearSentMs = clockMs()
          ctx.write(clearScreen)
          const clearPos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remClear = clearSentMs + clearSettleMs - clockMs()
          if (remClear > 0) await waitMs(remClear)
          const clearEndMs = clockMs()
          await session.checkOwnership?.(`after ${which} 50ms flash${stepSuffix}`)
          const clearPosAnswered = clearPos.match !== null
          const baseTiming = {
            tryNumber: attempt,
            sentMs,
            flashEndMs,
            clearSentMs,
            clearPosAnswered,
            clearEndMs,
          }
          if (!clearPosAnswered) {
            tries.push({ ...baseTiming, caught: false })
            break
          }
          const caught = session.checkFlashCaught ? await session.checkFlashCaught(baseTiming) : undefined
          tries.push(caught !== undefined ? { ...baseTiming, caught } : baseTiming)
          if (caught === true) break
        }
        return tries
      }

      const flashBefore = requireFlashChecks ? await runFlashCheck("before") : undefined

      // 2. One 1,000 ms long hold (Rule 1a) to measure T before the three rounds.
      await session.checkOwnership?.("before long hold")
      session.mark("sync-probe")
      const probeSentMs = clockMs()
      ctx.write(`\x1b[?2026h${paintMarker}`)
      const probePosInside = noQueryInsideHold
        ? null
        : await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
      const remProbe = probeSentMs + longHoldMs - clockMs()
      if (remProbe > 0) await waitMs(remProbe)
      const probeEndMs = clockMs()
      const probeMarkerTMs = await session.queryMarkerTMs()
      session.mark("idle")

      // End mode 2026, clear, and return to rest before round 1.
      const probeClearSentMs = clockMs()
      ctx.write(`\x1b[?2026l${clearScreen}`)
      const probeClearPos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
      const remProbeClear = probeClearSentMs + clearSettleMs - clockMs()
      if (remProbeClear > 0) await waitMs(remProbeClear)
      const probeClearEndMs = clockMs()
      await session.checkOwnership?.("after long hold")

      // Rule 1b: choose round held wait from T (300 ms if T > 600 or over 1,000; half of T if 100 < T <= 600;
      // 200 ms if T <= 100 so No rounds observe <=100 ms paint inside mode 2026).
      const measuredT = probeMarkerTMs === null ? null : probeMarkerTMs - probeSentMs
      const roundHeldWaitMs =
        measuredT === null || measuredT > MAC_SYNC_OUTPUT_HALF_THRESHOLD_MS
          ? MAC_SYNC_OUTPUT_CAP_HOLD_WAIT_MS
          : measuredT <= MAC_SYNC_OUTPUT_NO_MAX_MS
            ? MAC_SYNC_OUTPUT_NO_HOLD_WAIT_MS
            : Math.max(1, Math.round(measuredT / 2))

      // 3. Three rounds: round 1 [control, held], round 2 [held, control], round 3 [control, held].
      const rounds: MacSyncOutputRoundTiming[] = []
      for (let i = 0; i < MAC_SYNC_OUTPUT_ROUNDS; i += 1) {
        const roundNum = i + 1
        const heldFirst = MAC_SYNC_OUTPUT_ROUND_HELD_FIRST[i]!
        const retainThisRound = roundNum === 1

        const runControl = async () => {
          session.mark(retainThisRound ? "sync-control" : "idle")
          const controlSentMs = clockMs()
          ctx.write(paintMarker)
          const controlPos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remControl = controlSentMs + controlWindowMs - clockMs()
          if (remControl > 0) await waitMs(remControl)
          const controlEndMs = clockMs()
          session.mark("idle")

          const controlClearSentMs = clockMs()
          ctx.write(clearScreen)
          const controlClearPos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remClear = controlClearSentMs + clearSettleMs - clockMs()
          if (remClear > 0) await waitMs(remClear)
          const controlClearEndMs = clockMs()

          return {
            controlSentMs,
            controlPosAnswered: controlPos.match !== null,
            controlEndMs,
            controlClearSentMs,
            controlClearPosAnswered: controlClearPos.match !== null,
            controlClearEndMs,
          }
        }

        const runHeld = async () => {
          session.mark(retainThisRound ? "sync-held" : "idle")
          const heldSentMs = clockMs()
          ctx.write(`\x1b[?2026h${paintMarker}`)
          const remHeld = heldSentMs + roundHeldWaitMs - clockMs()
          if (remHeld > 0) await waitMs(remHeld)
          const releaseSentMs = clockMs()

          session.mark(retainThisRound ? "sync-released" : "idle")
          ctx.write("\x1b[?2026l")
          const releasePos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remRelease = releaseSentMs + releaseWindowMs - clockMs()
          if (remRelease > 0) await waitMs(remRelease)
          const releaseEndMs = clockMs()
          session.mark("idle")

          const heldClearSentMs = clockMs()
          ctx.write(clearScreen)
          const heldClearPos = await ctx.queryWithSentinelOutcome("\x1b[6n", /\x1b\[\d+;\d+R/, 2000)
          const remClear = heldClearSentMs + clearSettleMs - clockMs()
          if (remClear > 0) await waitMs(remClear)
          const heldClearEndMs = clockMs()

          return {
            heldSentMs,
            releaseSentMs,
            releasePosAnswered: releasePos.match !== null,
            releaseEndMs,
            heldClearSentMs,
            heldClearPosAnswered: heldClearPos.match !== null,
            heldClearEndMs,
          }
        }

        await session.checkOwnership?.(`before round ${roundNum}`)
        if (heldFirst) {
          const held = await runHeld()
          const ctrl = await runControl()
          rounds.push({ round: roundNum, heldFirst, ...ctrl, ...held })
        } else {
          const ctrl = await runControl()
          const held = await runHeld()
          rounds.push({ round: roundNum, heldFirst, ...ctrl, ...held })
        }
        await session.checkOwnership?.(`after round ${roundNum}`)
      }
      const flashAfter = requireFlashChecks ? await runFlashCheck("after") : undefined
      session.mark("idle")
      return {
        blankStartMs,
        blankEndMs,
        ...(flashBefore !== undefined && { flashBefore }),
        ...(flashAfter !== undefined && { flashAfter }),
        probeSentMs,
        probePosAnswered: noQueryInsideHold ? probeClearPos.match !== null : probePosInside!.match !== null,
        probeEndMs,
        probeClearSentMs,
        probeClearPosAnswered: probeClearPos.match !== null,
        probeClearEndMs,
        rounds,
      }
    })

    const startedAtEpochMs = streamResult.startedAtEpochMs ?? sessionStartedAtEpochMs
    const verdict = gradeMacSyncOutputStream({
      ...streamResult,
      startedAtEpochMs,
      ...(driver.appLabel !== undefined && { appLabel: driver.appLabel }),
      ...(driver.reader !== undefined && { reader: driver.reader }),
      ...(requireFlashChecks && { requireFlashChecks: true }),
      snapshot,
      snapshotEndAnswered,
    })

    if (verdict.outcome === "open") {
      return {
        pass: false,
        note: verdict.reason,
        response: JSON.stringify(verdict.evidence),
        tests: [{ id: "criterion", status: "probe-todo", reason: verdict.reason }],
      }
    }

    const supported = verdict.outcome === "supported"
    const blankPic = streamResult.blankPicture!
    const controlPic = streamResult.controlPicture!
    const heldPic = streamResult.heldPicture!

    const blankFrame: ObservationFrame = {
      role: "control",
      ref: blankPic.ref,
      capturedAt: blankPic.capturedAt,
      label: "modes.synchronized-output: blank baseline",
      pixelsDigest: `sha256:${blankPic.pixelsSha256}`,
    }
    const controlFrame: ObservationFrame = {
      role: "control",
      ref: controlPic.ref,
      capturedAt: controlPic.capturedAt,
      label: "modes.synchronized-output: control paint without mode 2026",
      pixelsDigest: `sha256:${controlPic.pixelsSha256}`,
    }
    const heldFrame: ObservationFrame = {
      role: "target",
      ref: heldPic.ref,
      capturedAt: heldPic.capturedAt,
      label: supported
        ? "modes.synchronized-output: held off screen while mode 2026 is on"
        : "modes.synchronized-output: marker already painted while mode 2026 is on",
      pixelsDigest: `sha256:${heldPic.pixelsSha256}`,
    }

    const observationFrames: ObservationFrame[] = [blankFrame, controlFrame, heldFrame]
    if (supported) {
      const releasedPic = streamResult.releasedPicture!
      observationFrames.push({
        role: "target",
        ref: releasedPic.ref,
        capturedAt: releasedPic.capturedAt,
        label: "modes.synchronized-output: marker shown after CSI ? 2026 l",
        pixelsDigest: `sha256:${releasedPic.pixelsSha256}`,
      })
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
        screenshotRef: heldFrame.ref,
        note: verdict.reason,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: supported ? "positive" : "negative",
          expected:
            "In all three rounds (round 2 held first), paint stays off screen across the held wait (min(300 ms, T/2) >= 2x slowest control, >= 3 pictures) and appears after CSI ? 2026 l at least 40 ms before T",
          observed: JSON.stringify(verdict.observedEvidence),
        },
      ],
    }
  } finally {
    ctx.write(`\x1b[?2026l${clearScreen}\x1b[?25h`)
  }
}
