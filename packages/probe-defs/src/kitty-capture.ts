/**
 * @failure A kitty animation row graded from a single frame, or from the terminal's acknowledgement,
 *   claims timed playback it never saw. The observation here is TWO target frames of one cell-aligned
 *   rectangle with no write between them, taken only after the surrounding path is proven alive by
 *   independent controls in the same run: a client-driven frame selection that must differ, a
 *   one-frame image that must hold still, a cursor-only capture that must leave the rectangle alone,
 *   and a redraw that must change the screen outside it. Every verdict names the control that failed.
 *
 * @failure A kitty placeholder row graded from `U=1` being accepted, or from the placeholder cells
 *   reading back, inherits the acknowledgement instead of the pixels. Quiet transmission removes the
 *   reply path on purpose, so the deciding pair is the placeholder rectangle with the image composited
 *   over it against the SAME characters on the same foreground colour with the image deleted, and the
 *   live control is an ordinary `a=p` placement of the same pixels in the same rectangle, measured
 *   against a captured blank.
 */

import { sourceRandomUUID } from "./source-clock.ts"
import type { TwoColorImageRecord } from "./nearest-solid-color.ts"
import type { CaptureLayoutGuard, TermProbeSource } from "./types.ts"

/** The image block: two cells square, placed away from the cursor column. */
export const KITTY_BLOCK_ROWS = 2
export const KITTY_BLOCK_COLS = 2
export const KITTY_BLOCK_TOP = 3
export const KITTY_BLOCK_LEFT = 3

/** The cursor parks below the block, outside every compared region. */
export const KITTY_CURSOR_ROW = KITTY_BLOCK_TOP + KITTY_BLOCK_ROWS + 1

/** The compared rectangle: the block itself, cell-aligned in the run's own grid. */
export const KITTY_REGION = {
  top: KITTY_BLOCK_TOP,
  left: KITTY_BLOCK_LEFT,
  bottom: KITTY_BLOCK_TOP + KITTY_BLOCK_ROWS - 1,
  right: KITTY_BLOCK_LEFT + KITTY_BLOCK_COLS - 1,
} as const

/** The grid this block needs, stated once so the geometry query and the paint cannot drift. */
export const KITTY_BOUNDS = { minRows: KITTY_CURSOR_ROW, minCols: KITTY_BLOCK_LEFT + KITTY_BLOCK_COLS } as const

/**
 * The layout guard: short ASCII written immediately RIGHT of the placeholder grid, byte-identical in
 * both states, plus one spare column so a one-cell shift of the text is visible. A terminal that
 * consumes the diacritics, widens the placeholder cells or reflows when the image arrives moves this
 * text, and the guard digest then disagrees between the two states.
 */
export const KITTY_GUARD_TEXT = "|kg"
export const KITTY_GUARD_COLS = 3

/**
 * The guard rectangle: the guard cells beside every placeholder row, and the row BELOW the grid, so a
 * vertical reflow is caught as well as a horizontal one. The image's `c,r` cover the placeholder grid
 * only and never these cells.
 */
export const KITTY_GUARD_REGION = {
  top: KITTY_BLOCK_TOP,
  left: KITTY_BLOCK_LEFT + KITTY_BLOCK_COLS,
  bottom: KITTY_BLOCK_TOP + KITTY_BLOCK_ROWS,
  right: KITTY_BLOCK_LEFT + KITTY_BLOCK_COLS + KITTY_GUARD_COLS - 1,
} as const

/** The grid the placeholder arm needs: the guard extends the block's columns and one row below it. */
export const KITTY_PLACEHOLDER_BOUNDS = {
  minRows: KITTY_CURSOR_ROW,
  minCols: KITTY_GUARD_REGION.right,
} as const

/** The gap the probe sets itself, in milliseconds. The protocol's default is not used anywhere. */
export const KITTY_GAP_MS = 250

/** Playback is read after at least this multiple of the gap (the spec's own settle advice). */
export const KITTY_WAIT_FACTOR = 1.5

/**
 * Loop count, always explicit: `v=1` loops forever, `v=0` is ignored by the protocol, and the table's
 * default conflicts with its prose, so the probe never relies on either.
 */
export const KITTY_LOOP_FOREVER = 1

export const KITTY_CLEAR = "\x1b[0m\x1b[2J\x1b[H"

export type KittyRgb = readonly [number, number, number]

/**
 * Every row that transmits an image owns its bytes (#33034, @cto edab7573): no colour here appears in two rows.
 * A terminal that caches image data by content and grows an animation in place (WezTerm
 * term/src/terminalstate/image.rs:285-299, kitty.rs:620-668) would otherwise hand one row the image another row
 * changed. Each pixel row paints its SGR reference in its own image colour; the animation's two frames differ so
 * the pair cannot be confused.
 */
export const KITTY_ROW_IMAGES = {
  "extensions.kitty-graphics.transmit": { image: [255, 255, 0] },
  "extensions.kitty-graphics.display": { image: [0, 255, 255] },
  "extensions.kitty-graphics.animation": { image: [255, 0, 0], second: [0, 0, 255] },
  // #34529 Piece 33: keep [0, 192, 0] as the first colour; add unique [0, 0, 192] as the second colour
  // for the ordinary-placement nearest-colour control when exact SGR digest match fails on colour shift.
  "extensions.kitty-graphics.unicode-placeholders": { image: [0, 192, 0], second: [0, 0, 192] },
} as const satisfies Record<string, { readonly image: KittyRgb; readonly second?: KittyRgb }>

export type KittyImageRow = keyof typeof KITTY_ROW_IMAGES

/** A fresh image number for the animation arms: any value the terminal will allocate. */
export function kittyImageNumber(ctx: Pick<TermProbeSource, "randomUUID">): number {
  return (Number.parseInt(sourceRandomUUID(ctx).slice(0, 8), 16) % 0xfffffffe) + 1
}

/** A fresh placeholder id pinned to 1..255, so the foreground colour carries it with no third diacritic. */
export function kittyPlaceholderNumber(ctx: Pick<TermProbeSource, "randomUUID">): number {
  return (Number.parseInt(sourceRandomUUID(ctx).slice(0, 6), 16) % 255) + 1
}

/** One wait, in milliseconds: the interval both rows measure and report. */
export function kittyWait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** The cursor park every capture in these rows shares: a row outside the compared rectangle. */
export function kittyPark(): string {
  return `\x1b[${KITTY_CURSOR_ROW};1H`
}

/**
 * The block's top-left cell. A placement without a cursor move lands AT the cursor, so every `a=p`
 * is preceded by this CUP and followed by the park: the image paints inside the compared rectangle
 * and the cursor never rests inside it.
 */
export function kittyBlockOrigin(): string {
  return `\x1b[${KITTY_BLOCK_TOP};${KITTY_BLOCK_LEFT}H`
}

/** Raw RGB bytes as the base64 payload the protocol carries with `f=24`. */
export function kittyPixelPayload(width: number, height: number, rgb: readonly [number, number, number]): string {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`kitty pixel payload needs a positive whole size; got ${String(width)}x${String(height)}`)
  }
  const bytes = Buffer.alloc(width * height * 3)
  for (let index = 0; index < width * height; index++) {
    bytes[index * 3] = rgb[0]
    bytes[index * 3 + 1] = rgb[1]
    bytes[index * 3 + 2] = rgb[2]
  }
  return bytes.toString("base64")
}

/** Direct payload chunks share only m/q after the first header; frame chunks also retain a=f without q. */
function kittyPayloadTransfer(
  action: "t" | "T" | "f",
  control: string,
  payload: string,
  quiet: boolean | null = action === "f" ? null : action !== "T",
): string {
  const chunks: string[] = []
  for (let offset = 0; offset < payload.length; offset += 4096) {
    const header =
      offset === 0
        ? `a=${action},${control}`
        : action === "f"
          ? quiet === null
            ? "a=f"
            : `a=f,q=${quiet ? 1 : 0}`
          : quiet === null
            ? ""
            : `q=${quiet ? 1 : 0}`
    const more = offset + 4096 < payload.length ? 1 : 0
    const prefix = header.length > 0 ? `${header},` : ""
    chunks.push(`\x1b_G${prefix}m=${more};${payload.slice(offset, offset + 4096)}\x1b\\`)
  }
  return chunks.join("")
}

/** Direct RGB image transfer using client-chosen lowercase `i=` with `q=0` so OK or error replies are returned. */
export function kittyClientIdTransfer(
  imageId: number,
  frame: { readonly width: number; readonly height: number; readonly rgb: readonly [number, number, number] },
): string {
  return kittyPayloadTransfer(
    "t",
    `i=${imageId},f=24,s=${frame.width},v=${frame.height},t=d,q=0`,
    kittyPixelPayload(frame.width, frame.height, frame.rgb),
    false,
  )
}

/** The pixel size of the block from THIS run's report: whole pixels per cell, or a thrown refusal. */
export function kittyBlockPixels(geometry: { readonly cellWidth: number; readonly cellHeight: number }): {
  width: number
  height: number
} {
  const { cellWidth, cellHeight } = geometry
  if (!Number.isSafeInteger(cellWidth) || !Number.isSafeInteger(cellHeight) || cellWidth <= 0 || cellHeight <= 0) {
    throw new Error(
      `kitty block size needs positive whole pixels per cell; this run reported ${String(cellWidth)}x${String(cellHeight)}`,
    )
  }
  return { width: KITTY_BLOCK_COLS * cellWidth, height: KITTY_BLOCK_ROWS * cellHeight }
}

/**
 * One animation frame. A NON-root frame carries its own `z` here: `z=0` is ignored by the protocol and
 * an unset gap falls back to a default, which is exactly the value this row must not inherit.
 *
 * The ROOT frame is different and is NOT given a gap here: the spec states the first frame is created
 * with the base image data and "has no gap, so its gap must be set using this control code" — that is
 * `kittyRootGap` below. Non-root animation frames (`a=f`) omit `q` completely so no terminal silences
 * an `a=f` refusal or acknowledgement (#34529 Piece 65); unqueried root setup keeps `q=1` unless `quiet: false`.
 */
export function kittyFrameTransfer(
  imageId: number,
  frame: { readonly width: number; readonly height: number; readonly rgb: readonly [number, number, number] },
  options: { readonly root?: boolean; readonly gapMs?: number; readonly quiet?: boolean } = {},
): string {
  const size = `,s=${frame.width},v=${frame.height}`
  const gap = options.root ? "" : `,z=${String(options.gapMs ?? KITTY_GAP_MS)}`
  const useQuiet = options.root ? (options.quiet ?? true) : false
  const quietSuffix = useQuiet ? ",q=1" : ""
  return kittyPayloadTransfer(
    options.root ? "t" : "f",
    `i=${imageId},f=24${size}${gap}${quietSuffix}`,
    kittyPixelPayload(frame.width, frame.height, frame.rgb),
    useQuiet ? true : null,
  )
}

/**
 * The root frame's own gap, set through the animation control code because the root carries no gap at
 * transfer time (kitty graphics protocol, "Controlling animations": "the first frame or root frame is
 * created with the base image data and has no gap, so its gap must be set using this control code").
 * Without it the root would run on the zero default and two equal captures would mean nothing.
 * Omits `q` so no terminal silences a refusal (#34529 Piece 65).
 */
export function kittyRootGap(imageId: number, gapMs: number = KITTY_GAP_MS): string {
  return `\x1b_Ga=a,i=${imageId},r=1,z=${String(gapMs)}\x1b\\`
}

/** Place the image. The ack is read as the live placement path, never as pixels. */
export function kittyPlace(imageId: number): string {
  return `\x1b_Ga=p,i=${imageId},c=${KITTY_BLOCK_COLS},r=${KITTY_BLOCK_ROWS},C=1\x1b\\`
}

/** Start terminal-driven playback: `s=3` with the explicit loop count, omitting `q` so refusals arrive. */
export function kittyStartPlayback(imageId: number): string {
  return `\x1b_Ga=a,i=${imageId},s=3,v=${KITTY_LOOP_FOREVER}\x1b\\`
}

/** Stop playback, so the client-driven control can select a frame itself, omitting `q`. */
export function kittyStopPlayback(imageId: number): string {
  return `\x1b_Ga=a,i=${imageId},s=1\x1b\\`
}

/** Client-driven frame selection. This is the update CONTROL, never the animation observation; omits `q`. */
export function kittySelectFrame(imageId: number, frame: number): string {
  return `\x1b_Ga=a,i=${imageId},c=${frame}\x1b\\`
}

/** Free one image, and only the image this row allocated. */
export function kittyDeleteImage(imageId: number): string {
  return `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`
}

/** Remove this image's placements and keep its data, so the same allocation can be placed again. */
export function kittyDeletePlacements(imageId: number): string {
  return `\x1b_Ga=d,d=i,i=${imageId},q=2\x1b\\`
}

/**
 * The placeholder code point and the diacritics the protocol's own example pins: U+0305 is 0,
 * U+030D is 1 and U+030E is 2. A 2x2 grid needs only 0 and 1.
 */
export const KITTY_PLACEHOLDER = "\u{10EEEE}"
export const KITTY_DIACRITIC_0 = "\u{0305}"
export const KITTY_DIACRITIC_1 = "\u{030D}"
export const KITTY_DIACRITIC_2 = "\u{030E}"

/** Diacritic for a row or column index, with the third value kept for a high byte we never need. */
export function kittyDiacritic(index: number): string {
  if (index === 0) return KITTY_DIACRITIC_0
  if (index === 1) return KITTY_DIACRITIC_1
  if (index === 2) return KITTY_DIACRITIC_2
  throw new Error(`kitty placeholder diacritic has no pinned value for index ${String(index)}`)
}

/**
 * Virtual placement: `a=T,U=1` stores the image without displaying it, `c`/`r` declare the
 * cell grid it will be tiled across, and `q=0` requests its success or refusal reply.
 */
export function kittyVirtualPlacement(
  imageId: number,
  frame: { readonly width: number; readonly height: number; readonly rgb: readonly [number, number, number] },
): string {
  return kittyPayloadTransfer(
    "T",
    `U=1,i=${imageId},f=24,s=${frame.width},v=${frame.height},c=${KITTY_BLOCK_COLS},r=${KITTY_BLOCK_ROWS},q=0`,
    kittyPixelPayload(frame.width, frame.height, frame.rgb),
  )
}

/**
 * The placeholder text for the 2x2 grid, with the image id carried in the foreground colour exactly
 * as the protocol's own example does, and the layout guard beside it. The same bytes are printed in
 * BOTH states, so the two screens differ only by the composited image, and any movement of the text
 * between the states shows up in the guard rectangle rather than being read as a painted image.
 */
export function kittyPlaceholderText(imageId: number): string {
  if (!Number.isSafeInteger(imageId) || imageId < 1 || imageId > 255) {
    throw new Error(
      `kitty placeholder ids are pinned to 1..255 so no third diacritic is needed; got ${String(imageId)}`,
    )
  }
  // The row below the grid is positioned by CUP; the guard beside each placeholder row is NOT. It is
  // written straight after that row's second placeholder cell, with no cursor repositioning in between,
  // so it lands wherever the terminal actually left the cursor. A CUP to the guard column would put the
  // bytes back at columns 5..7 even in a terminal that widened or swallowed the placeholder cells, which
  // is precisely the reflow the guard exists to catch.
  const below = `\x1b[${KITTY_GUARD_REGION.bottom};${KITTY_GUARD_REGION.left}H\x1b[0m${KITTY_GUARD_TEXT}`
  const rows: string[] = []
  for (let row = 0; row < KITTY_BLOCK_ROWS; row++) {
    let line = ""
    for (let col = 0; col < KITTY_BLOCK_COLS; col++) {
      line += `${KITTY_PLACEHOLDER}${kittyDiacritic(row)}${kittyDiacritic(col)}`
    }
    rows.push(
      `\x1b[${KITTY_BLOCK_TOP + row};${KITTY_BLOCK_LEFT}H\x1b[38;5;${imageId}m${line}\x1b[0m${KITTY_GUARD_TEXT}`,
    )
  }
  return `${below}${rows.join("")}${kittyPark()}`
}

/** The decidedBy of the frame-two-only negative; the publication gate keys on it (@cto edab7573). */
export const KITTY_FRAME_TWO_ONLY =
  "a frame 2 that was shown while timed playback and frame selection never brought frame 1 back"

/** The criterionBranch that negative records; docs/data/held-negatives.ts gates publication on it. */
export const KITTY_FRAME_TWO_ONLY_BRANCH = "kitty-frame-two-only"

/** The @cto-approved criterion text for that negative; generic, names no terminal. */
export const KITTY_FRAME_TWO_ONLY_CRITERION =
  "Unsupported: the terminal accepted a second frame and showed it, but neither timed playback nor selecting the first frame brought the first picture back."

/** The decidedBy of the mux first-frame-only negative (#34529 Piece 43 Step 3). */
export const KITTY_FIRST_FRAME_ONLY =
  "a multiplexer that kept only the first frame across playback, retry, and manual frame-2 selection while its outer terminal plays animation"

/** The criterionBranch that negative records (#34529 Piece 43 Step 3). */
export const KITTY_FIRST_FRAME_ONLY_BRANCH = "kitty-first-frame-only"

/** Generic criterion text for the mux first-frame-only negative; card wording stays with @cpo/term. */
export const KITTY_FIRST_FRAME_ONLY_CRITERION =
  "Unsupported: the multiplexer accepted the animation, but only the first image shows across playback, retry, and manual frame-2 selection while the outer terminal plays Kitty animation directly."

/** Generic criterion text for the direct-app first-frame-only negative (#34529 Piece 65). */
export const KITTY_DIRECT_FIRST_FRAME_ONLY_CRITERION =
  "Unsupported: the still image showed, pictures over several full turns were all equal over the whole window, and choosing the second frame by hand changed nothing, while the same bytes played in Kitty."

/** The same for an app whose own source refuses the animation commands and drops the refusal (#34529). */
export const KITTY_SOURCE_REFUSES_CRITERION =
  "Unsupported: the still image showed, pictures over several full turns were all equal over the whole window, and choosing the second frame by hand changed nothing. The app's own source refuses these commands without telling the program."

/**
 * Apps whose source somebody has read for the animation commands (@cpo/term, Dec 31). Only this very version; the
 * pictures of the run still have to show that nothing moves. Any other version is open until somebody has read it.
 */
const ANIMATION_REFUSED_IN_SOURCE: readonly { app: string; version: string; read: string }[] = [
  {
    app: "cmux",
    version: "0.65.2",
    read: 'v0.65.2 pins ghostty cb1ef7091cde, whose src/terminal/kitty/graphics_exec.zig:153-156 answers a=f, a=a and a=c with "ERROR: unimplemented action", and graphics_command.zig:308-310 and 340-342 send no answer that has no image id',
  },
]

export const kittyAnimationSourceRefusal = (app: string | undefined, version: string | undefined): string | undefined =>
  ANIMATION_REFUSED_IN_SOURCE.find((entry) => entry.app === app && entry.version === version)?.read

/** Minimum number of full 2-frame animation turns (each 2 * KITTY_GAP_MS) that equal playback pictures must span. */
export const KITTY_MIN_FULL_TURNS = 2

/** The same-comparison rule both rows share: byte inequality of the region digest, never a tolerance. */
export type KittyDigestPair = readonly [string | undefined, string | undefined]

/** What the animation run saw, arm by arm. Every digest is the region digest of one target frame. */
export interface KittyAnimationEvidence {
  /** Arm 1, terminal-driven playback: the two frames with no write between them. */
  readonly playback: KittyDigestPair
  /** Arm 1's later samples (sampleKittyPlayback), only taken when the first pair was equal: the second and the last. */
  readonly retry: KittyDigestPair | null
  /** Whole-window digests across every playback sample; all must be defined and equal for No (#34529 Piece 65). */
  readonly playbackWhole?: readonly (string | undefined)[]
  /** Total elapsed milliseconds from the first playback sample to the last (must cover >= KITTY_MIN_FULL_TURNS full turns for No). */
  readonly playbackTotalElapsedMs?: number
  /** Client-driven frame selection: must differ for a positive animation result, and match for No. */
  readonly clientFrame: KittyDigestPair
  /** Whole-window digests of the two client-driven frame selections; must be equal for No (#34529 Piece 65). */
  readonly clientFrameWhole?: KittyDigestPair
  /** One-frame image over the same intervals: must be equal and match the independent reference. */
  readonly still: KittyDigestPair
  readonly blank: string | undefined
  readonly reference: string | undefined
  /** Independent SGR reference painted in the second frame's own colour, same rectangle. */
  readonly secondReference: string | undefined
  /** Arm 4, cursor-only control inside the compared rectangle: must be equal. */
  readonly cursorOnly: KittyDigestPair
  /** Arm 5, whole-window capture across one ordinary glyph outside the rectangle: must differ. */
  readonly redraw: KittyDigestPair
  /** Milliseconds actually elapsed between the playback pair, measured from the first capture. */
  readonly playbackElapsedMs: number
  /** Refusal of this image's animation commands (`a=f` or `a=a`). */
  readonly refusal?: string
  /** Whether the measured subject is a multiplexer (chooses mux vs direct-app wording). */
  readonly isMux?: boolean
  /**
   * Stored direct Kitty control run proving the same animation bytes play in Kitty
   * (#34529 Piece 43 Step 3 for muxes; Piece 65 Commit 2 for direct non-Kitty apps such as cmux).
   */
  readonly outerPlaysAnimation?: {
    readonly terminalId: string
    readonly version?: string
    readonly controlRunId: string
  }
  /** What this very version's own source does with the animation commands (kittyAnimationSourceRefusal). */
  readonly sourceRefusal?: string
}

export interface KittyCaptureDecision {
  readonly outcome: "supported" | "unsupported" | "inconclusive"
  readonly note: string
  /** The control or measurement that decided it, in the row's own words. */
  readonly decidedBy: string
}

/** The most playback captures one read takes, the first included (34792). */
export const KITTY_PLAYBACK_SAMPLES = 5

/** One playback capture: its region digest, whole-window digest, when it completed, and how long the capture itself took. */
export interface KittyPlaybackSample<F> {
  readonly frame: F
  readonly digest: string | undefined
  readonly wholeDigest: string | undefined
  readonly completedAtMs: number
  readonly captureMs: number
}

/** A playback read: every sample, and the pair and retry the decision table compares. */
export interface KittyPlaybackRead<F> {
  readonly samples: readonly KittyPlaybackSample<F>[]
  /** The last sample taken: the first that differed, the one with no digest, or the final one. */
  readonly last: KittyPlaybackSample<F>
  /** The first two samples. */
  readonly playback: KittyDigestPair
  /** Taken only when the first two were equal: the second sample and the last one taken. */
  readonly retry: KittyDigestPair | null
  /** Whole-window digests of all samples taken, in capture order. */
  readonly playbackWhole: readonly (string | undefined)[]
  /** Milliseconds between the first two captures' completions. */
  readonly elapsedMs: number
  /** Milliseconds between the first and last captures' completions. */
  readonly totalElapsedMs: number
}

/**
 * The wait after a playback capture (34792). A capture takes 400-600 ms, more than a whole frame, so the capture's
 * own duration, not a fixed wait, decides which frame the next one lands on. The wait is chosen so that if the next
 * capture takes as long as this one did, it completes an odd number of frame gaps later, on the other frame. A
 * capture that runs longer or shorter by e lands on the other frame unless the phase sits within e of a frame
 * boundary, so several samples, each re-measured, make an equal set the result of repeated jitter, not of phase.
 */
export function kittyPlaybackWait(captureMs: number): number {
  const period = 2 * KITTY_GAP_MS
  return (((KITTY_GAP_MS - Math.round(captureMs)) % period) + period) % period
}

/**
 * Sample terminal-driven playback (34792): capture, wait (kittyPlaybackWait, measured from this capture's
 * completion), capture again, until a digest differs from the first, a capture has no region digest, or
 * KITTY_PLAYBACK_SAMPLES captures were taken. Every sample keeps its completion time and capture duration.
 */
export async function sampleKittyPlayback<
  F extends { readonly regionDigest?: string | undefined; readonly pixelsDigest?: string | undefined },
>(io: {
  readonly shoot: (index: number) => Promise<F>
  readonly wait: (ms: number) => Promise<void>
  readonly now: () => number
}): Promise<KittyPlaybackRead<F>> {
  const take = async (index: number): Promise<KittyPlaybackSample<F>> => {
    const started = io.now()
    const frame = await io.shoot(index)
    const completedAtMs = io.now()
    return {
      frame,
      digest: frame.regionDigest,
      wholeDigest: frame.pixelsDigest,
      completedAtMs,
      captureMs: completedAtMs - started,
    }
  }
  const first = await take(0)
  const samples: KittyPlaybackSample<F>[] = [first]
  let last = first
  while (samples.length < KITTY_PLAYBACK_SAMPLES && last.digest !== undefined && last.digest === first.digest) {
    await io.wait(kittyPlaybackWait(last.captureMs))
    last = await take(samples.length)
    samples.push(last)
  }
  const second = samples[1]
  return {
    samples,
    last,
    playback: [first.digest, second?.digest],
    retry: second !== undefined && samples.length > 2 ? [second.digest, last.digest] : null,
    playbackWhole: samples.map((sample) => sample.wholeDigest),
    elapsedMs: second ? second.completedAtMs - first.completedAtMs : 0,
    totalElapsedMs: last.completedAtMs - first.completedAtMs,
  }
}

function pairNames(pair: KittyDigestPair): string {
  return `${pair[0] ?? "none"}/${pair[1] ?? "none"}`
}

/**
 * The animation decision table, one branch per control so a failed control names itself. Two frames
 * that agree are never a negative until the pipeline and the surface are both shown alive and the
 * pair is sampled again (sampleKittyPlayback), with a refusal of the tested animation command.
 */
export function decideKittyAnimation(evidence: KittyAnimationEvidence): KittyCaptureDecision {
  const missing = (
    [
      ["playback", evidence.playback],
      ["client-frame", evidence.clientFrame],
      ["still", evidence.still],
      ["static-reference", [evidence.blank, evidence.reference]],
      ["second-frame-reference", [evidence.secondReference, evidence.reference]],
      ["cursor-only", evidence.cursorOnly],
      ["redraw", evidence.redraw],
      ...(evidence.retry === null ? [] : ([["retry", evidence.retry]] as const)),
    ] as const
  ).find(([, pair]) => pair[0] === undefined || pair[1] === undefined)
  if (missing) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation ${missing[0]}: this arm supplied no cell-aligned region, so nothing could be compared`,
      decidedBy: "a missing region digest",
    }
  }
  if (
    evidence.still[0] !== evidence.still[1] ||
    evidence.still[0] !== evidence.reference ||
    evidence.reference === evidence.blank
  ) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: the one-frame image must hold still and match an independent SGR reference distinct from blank (still ${pairNames(evidence.still)}, reference ${evidence.reference}, blank ${evidence.blank}); the static image control failed`,
      decidedBy: "the still control",
    }
  }
  if (evidence.cursorOnly[0] !== evidence.cursorOnly[1]) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: parking the cursor changed the compared rectangle (${pairNames(evidence.cursorOnly)}), so the cursor sits inside it and the comparison is contaminated`,
      decidedBy: "the cursor-only control",
    }
  }
  if (evidence.redraw[0] === evidence.redraw[1]) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: one ordinary glyph outside the rectangle did not change the captured screen (${pairNames(evidence.redraw)}), so a repaint witness is missing`,
      decidedBy: "the redraw control",
    }
  }
  const playbackChanged = evidence.playback[0] !== evidence.playback[1]
  const retryChanged = evidence.retry !== null && evidence.retry[0] !== evidence.retry[1]
  if ((playbackChanged || retryChanged) && evidence.clientFrame[0] === evidence.clientFrame[1]) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: playback changed but selecting frame 2 by hand left the rectangle unchanged (${pairNames(evidence.clientFrame)}); the readings disagree`,
      decidedBy: "the client-driven update control",
    }
  }
  if (playbackChanged) {
    return {
      outcome: "supported",
      note: `Kitty animation: terminal-driven playback changed the rectangle between two captures with no write between them (${pairNames(evidence.playback)}), ${String(evidence.playbackElapsedMs)} ms after the first capture, while frame selection, a one-frame image, the cursor and a redraw behaved as controls require`,
      decidedBy: "two target frames of one run with no write between them",
    }
  }
  if (evidence.retry === null) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: the playback pair was equal (${pairNames(evidence.playback)}) and no later sample was taken`,
      decidedBy: "a missing retry",
    }
  }
  if (retryChanged) {
    return {
      outcome: "supported",
      note: `Kitty animation: terminal-driven playback advanced on a later sample (${pairNames(evidence.retry)}), so the first pair was timing, not absence`,
      decidedBy: "two target frames of one run on the retried interval",
    }
  }
  if (evidence.playback[0] !== evidence.still[0]) {
    // @cto edab7573: the frame-two-only negative. The still qualified above; it holds only when adding
    // frame 2 showed frame 2, timed playback never brought frame 1 back, and hand selection of frame 1
    // and frame 2 painted the same picture. A frame 2 that was never shown is failed setup, not absence.
    const showedFrameTwo =
      evidence.secondReference !== evidence.reference &&
      evidence.secondReference !== evidence.blank &&
      evidence.playback[0] === evidence.secondReference
    if (!showedFrameTwo) {
      return {
        outcome: "inconclusive",
        note: `Kitty animation: the playback image did not paint the verified one-frame image (playback ${evidence.playback[0]}, still ${evidence.still[0]}) and did not match the frame-2 reference either (${evidence.secondReference}), so failed image setup cannot establish an animation negative`,
        decidedBy: "the playback image setup",
      }
    }
    // Timed playback never brought frame 1 back: both playback pairs are equal by this point, and
    // each starts on the frame-2 picture, so neither can hold the still's.
    if (evidence.clientFrame[0] !== evidence.clientFrame[1]) {
      return {
        outcome: "inconclusive",
        note: `Kitty animation: frame 2 was shown after it was added, but selecting frame 1 and frame 2 painted different pictures (${pairNames(evidence.clientFrame)}); the readings disagree`,
        decidedBy: "the frame-two-only controls",
      }
    }
    // Hand selection must paint frame 2 itself; blank or a third picture disagrees (@cto 413dbac4).
    if (evidence.clientFrame[0] !== evidence.secondReference) {
      return {
        outcome: "inconclusive",
        note: `Kitty animation: frame 2 was shown after it was added, but selecting either frame painted ${evidence.clientFrame[0]}, not the frame-2 reference ${evidence.secondReference}; the readings disagree`,
        decidedBy: "the frame-two-only controls",
      }
    }
    return {
      outcome: "unsupported",
      note: `${KITTY_FRAME_TWO_ONLY_CRITERION} (still ${evidence.still[0]}, frame-2 reference ${evidence.secondReference}, playback ${pairNames(evidence.playback)}, retry ${pairNames(evidence.retry)}, hand selection ${pairNames(evidence.clientFrame)})`,
      decidedBy: KITTY_FRAME_TWO_ONLY,
    }
  }
  // #34529 Piece 65 Commit 2: any change between two pictures (whole window during playback, or region/whole
  // window on manual frame-2 selection) stays Open, never No — whether backed by a refusal or a control run.
  const minPlaybackSpanMs = KITTY_MIN_FULL_TURNS * 2 * KITTY_GAP_MS
  const wholeSamples = evidence.playbackWhole
  if (
    !wholeSamples ||
    wholeSamples.length < KITTY_PLAYBACK_SAMPLES ||
    wholeSamples.some((digest) => digest === undefined)
  ) {
    return {
      outcome: "inconclusive",
      note: "Kitty animation: missing whole-window digests across the playback samples; cannot prove the whole window stayed unchanged",
      decidedBy: "missing whole-window playback digests",
    }
  }
  if (wholeSamples.some((digest) => digest !== wholeSamples[0])) {
    return {
      outcome: "inconclusive",
      note: "Kitty animation: the whole-window picture changed between playback samples; any change between two pictures stays open, never No",
      decidedBy: "a whole-window change during playback",
    }
  }
  if (evidence.playbackTotalElapsedMs === undefined || evidence.playbackTotalElapsedMs < minPlaybackSpanMs) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: playback samples spanned ${String(evidence.playbackTotalElapsedMs ?? 0)} ms, under the ${String(minPlaybackSpanMs)} ms required for several full turns`,
      decidedBy: "insufficient playback span",
    }
  }
  const retryOnFrameOne = evidence.retry[0] === evidence.still[0] && evidence.retry[1] === evidence.still[0]
  if (!retryOnFrameOne) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: delayed retry did not hold the still image (retry ${pairNames(evidence.retry)}, still ${evidence.still[0]})`,
      decidedBy: "retry diverged from the still image",
    }
  }
  const handSelectionOnFrameOne =
    evidence.clientFrame[0] === evidence.clientFrame[1] && evidence.clientFrame[0] === evidence.still[0]
  const handWhole = evidence.clientFrameWhole
  const handSelectionWholeEqual =
    handWhole !== undefined && handWhole[0] !== undefined && handWhole[1] !== undefined && handWhole[0] === handWhole[1]
  if (!handSelectionOnFrameOne || !handSelectionWholeEqual) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: choosing frame 2 by hand changed the picture (region ${pairNames(evidence.clientFrame)}, whole ${handWhole ? pairNames(handWhole) : "missing"}); any change stays open, never No`,
      decidedBy: "hand selection changed the picture",
    }
  }
  const secondColorDistinct =
    evidence.secondReference !== evidence.reference && evidence.secondReference !== evidence.blank
  if (!secondColorDistinct) {
    return {
      outcome: "inconclusive",
      note: `Kitty animation: the second frame's SGR reference (${evidence.secondReference}) is not distinct from frame 1 (${evidence.reference}) and blank (${evidence.blank})`,
      decidedBy: "the second-frame reference control",
    }
  }
  if (evidence.refusal) {
    return {
      outcome: "unsupported",
      note: `Kitty animation: the playback image matches the verified one-frame image and every later sample was equal over the whole window (${pairNames(evidence.retry)}, whole ${wholeSamples[0]}); hand selection changed nothing, and the terminal refused the tested animation command: ${evidence.refusal}`,
      decidedBy: "the animation-command refusal, with an equal retry and static image setup qualified",
    }
  }
  // #34529 Piece 43 Step 3 (multiplexers such as Herdr) and Piece 65 Commit 2 (direct non-Kitty apps such as cmux):
  // when all three in-run conditions hold (still image shows, playback over several full turns stays equal over the
  // whole window, hand-selecting frame 2 changes nothing) AND a stored Kitty control run proves the same bytes play
  // in Kitty, grade Unsupported naming that control run id.
  const outer = evidence.outerPlaysAnimation
  const outerProved = outer !== undefined && outer.terminalId.trim().length > 0 && outer.controlRunId.trim().length > 0
  if (outerProved) {
    const criterion =
      evidence.isMux === false ? KITTY_DIRECT_FIRST_FRAME_ONLY_CRITERION : KITTY_FIRST_FRAME_ONLY_CRITERION
    return {
      outcome: "unsupported",
      note: `${criterion} (control ${outer.terminalId}${outer.version ? ` ${outer.version}` : ""} run ${outer.controlRunId}; still ${evidence.still[0]}, playback ${pairNames(evidence.playback)}, retry ${pairNames(evidence.retry)}, whole ${wholeSamples[0]}, hand selection ${pairNames(evidence.clientFrame)})`,
      decidedBy: KITTY_FIRST_FRAME_ONLY,
    }
  }
  if (evidence.sourceRefusal && evidence.isMux === false) {
    return {
      outcome: "unsupported",
      note: `${KITTY_SOURCE_REFUSES_CRITERION} (${evidence.sourceRefusal}; still ${evidence.still[0]}, playback ${pairNames(evidence.playback)}, retry ${pairNames(evidence.retry)}, whole ${wholeSamples[0]}, hand selection ${pairNames(evidence.clientFrame)})`,
      decidedBy: KITTY_FIRST_FRAME_ONLY,
    }
  }
  return {
    outcome: "inconclusive",
    note: "Kitty animation: the playback pair and delayed retry were equal over the whole window, but neither an animation-command refusal nor a stored Kitty control run was observed; unchanged pixels alone cannot establish Unsupported",
    decidedBy: "a missing animation-command refusal",
  }
}

/** What the placeholder run saw. */
export interface KittyPlaceholderEvidence {
  /** The placeholder rectangle with the image composited over it. */
  readonly withImage: KittyDigestPair
  /** The same characters and foreground colour with the image deleted. */
  readonly withoutImage: string | undefined
  /**
   * The layout guard's digest beside the placeholder rows and on the row below the grid, once in each
   * state. REQUIRED: it is what shows the two states compared the same layout, and a terminal that
   * reflows when the image arrives fails it by name instead of being graded on a moved rectangle.
   */
  readonly guard: KittyDigestPair
  /**
   * The collector's bounded comparison of the two guard crops (#34932, @cto 34932-five-criteria-ruling-2216
   * item 5): each RGB channel within 1, exact alpha, identical witnessed background/ink mask. Consulted only
   * when the raw guard digests differ; both raw digests are kept either way.
   */
  readonly guardComparison?: CaptureLayoutGuard
  /** A captured blank rectangle, before the ordinary placement paints it. */
  readonly blank: string | undefined
  /** The ordinary `a=p` placement of the same pixels in the same rectangle. */
  readonly ordinary: string | undefined
  /** Independent SGR background painting of the same opaque pixels in the same rectangle. */
  readonly reference: string | undefined
  /**
   * Two-colour nearest-RGB evaluation of the ordinary-placement control (#34529 Piece 33 rule a + note 2).
   * Consulted ONLY when exact `ordinary === reference` failed on a third distinct frame; the row's own
   * placeholder-vs-ordinary comparison stays exact cell-by-cell digest equality.
   */
  readonly ordinaryNearest?: TwoColorImageRecord
  /**
   * Cell readbacks of the placeholder rectangle in both states, when this run exposes a cells adapter.
   * A VETO only: unequal readbacks compared two different screens and are inconclusive before the
   * table. Absent readbacks are recorded and the pixels decide, because the guard and the same-image
   * control carry the job the readback was doing.
   */
  readonly cellReadback: KittyDigestPair | null
  /** Refusal of this image's virtual a=T,U=1 placement, never its ordinary-placement control. */
  readonly refusal?: string
  /** Why the window's focus is unproven after the pictures; null when a key pressed afterwards arrived. */
  readonly unfocused: string | null
}

/**
 * The placeholder decision table, from pixels on a pixel arm. Two in-run controls stand where the cell
 * readback used to: the layout guard must hold still between the states, and the with-image rectangle
 * must equal the ordinary `a=p` placement of the same opaque image over the same cells. Equal pixels
 * are a negative after an exact virtual-placement refusal, or without one when a key pressed after the pictures
 * reached the window (WezTerm ignores `U=1` and says nothing, #34529); a cells adapter can only veto.
 */
export function decideKittyPlaceholders(evidence: KittyPlaceholderEvidence): KittyCaptureDecision {
  const [withFirst, withSecond] = evidence.withImage
  const [guardWith, guardWithout] = evidence.guard
  if (withFirst === undefined || withSecond === undefined) {
    return {
      outcome: "inconclusive",
      note: "Kitty unicode placeholders: this arm supplied no cell-aligned region, so nothing could be compared (placeholder frame)",
      decidedBy: "a missing region digest",
    }
  }
  if (guardWith === undefined || guardWithout === undefined) {
    return {
      outcome: "inconclusive",
      note: "Kitty unicode placeholders: this arm supplied no cell-aligned region, so nothing could be compared (layout guard)",
      decidedBy: "a missing region digest",
    }
  }
  if (evidence.withoutImage === undefined) {
    return {
      outcome: "inconclusive",
      note: "Kitty unicode placeholders: this arm supplied no cell-aligned region, so nothing could be compared (without-image control)",
      decidedBy: "a missing region digest",
    }
  }
  if (evidence.blank === undefined || evidence.ordinary === undefined || evidence.reference === undefined) {
    return {
      outcome: "inconclusive",
      note: "Kitty unicode placeholders: this arm supplied no cell-aligned region, so nothing could be compared (ordinary-placement/reference control)",
      decidedBy: "a missing region digest",
    }
  }
  // A cells adapter, where the run has one, vetoes before the table: two states that read back
  // different text compared two different screens, whatever their pixels did.
  if (evidence.cellReadback && evidence.cellReadback[0] !== evidence.cellReadback[1]) {
    return {
      outcome: "inconclusive",
      note: `Kitty unicode placeholders: the placeholder cells read back differently in the two states (${pairNames(evidence.cellReadback)}), so the run compared two different screens`,
      decidedBy: "the cell readback veto",
    }
  }
  const guardComparison = evidence.guardComparison
  if (guardWith !== guardWithout && guardComparison?.holds !== true) {
    return {
      outcome: "inconclusive",
      note: `Kitty unicode placeholders: layout changed between states (${guardWith} against ${guardWithout} beside the placeholder grid and on the row below it; ${
        guardComparison === undefined
          ? "no bounded guard comparison was supplied"
          : `the bounded guard comparison does not hold: ${guardComparison.reason ?? "no reason recorded"}`
      }), so the rectangles compared two different screens and no verdict follows`,
      decidedBy: "the layout guard control",
    }
  }
  // Which rule held the guard, said in every verdict: equal digests, or the bounded comparison (#34932).
  const guardHeld =
    guardWith === guardWithout
      ? "layout guard equal"
      : "layout guard within its bounded comparison (each RGB channel within 1, background/ink mask identical)"
  if (withFirst !== withSecond) {
    return {
      outcome: "inconclusive",
      note: `Kitty unicode placeholders: the with-image rectangle did not hold still across the delayed re-capture (${pairNames(evidence.withImage)}), so it cannot be compared to either control`,
      decidedBy: "the delayed with-image re-capture",
    }
  }
  const ordinaryExact = evidence.reference !== evidence.blank && evidence.ordinary === evidence.reference
  const ordinaryNearestOk = !ordinaryExact && evidence.ordinaryNearest?.ok === true
  if (!ordinaryExact && !ordinaryNearestOk) {
    const nearestWhy = evidence.ordinaryNearest?.reason
      ? `; nearest-colour check: ${evidence.ordinaryNearest.reason}`
      : ""
    return {
      outcome: "inconclusive",
      note: `Kitty unicode placeholders: the ordinary placement failed its independent SGR reference control (ordinary ${evidence.ordinary}, reference ${evidence.reference}, blank ${evidence.blank}${nearestWhy}); the reference must differ from blank and the ordinary placement must match it (or pass the two-colour nearest rule), so no feature verdict follows`,
      decidedBy: "the ordinary-placement control",
    }
  }
  const ordinaryQualifiedBy = ordinaryExact
    ? "ordinary placement exact"
    : `ordinary placement nearest solid colour (${JSON.stringify(evidence.ordinaryNearest?.found)} vs ${JSON.stringify(evidence.ordinaryNearest?.references)})`
  const ordinarySuffix = ordinaryExact ? "" : ` (${ordinaryQualifiedBy})`
  if (withSecond !== evidence.withoutImage) {
    if (withSecond !== evidence.ordinary) {
      return {
        outcome: "inconclusive",
        note: `Kitty unicode placeholders: the placeholder rectangle rendered something the without-image state did not have (${withSecond} against ${evidence.withoutImage}), but it is not pixel-identical to the ordinary placement of the same image (${evidence.ordinary}), so it rendered, not pixel-identical to ordinary placement`,
        decidedBy: "the same-image control",
      }
    }
    return {
      outcome: "supported",
      note: `Kitty unicode placeholders: the placeholder rectangle painted with the image composited over it (${withSecond} against ${evidence.withoutImage}) and matched the ordinary placement of the same pixels exactly, while the layout guard held still and that placement painted against the captured blank${ordinarySuffix}`,
      decidedBy: `the with-image and without-image pair, with the ordinary placement identical${ordinaryExact ? "" : " (nearest)"} and the ${guardHeld}`,
    }
  }
  if (!evidence.refusal && evidence.unfocused !== null) {
    return {
      outcome: "inconclusive",
      note: `Kitty unicode placeholders: the placeholder rectangle is pixel-identical with and without the image, but no exact virtual-placement refusal was observed and ${evidence.unfocused}; unchanged pixels alone cannot establish Unsupported`,
      decidedBy: "a missing virtual-placement refusal",
    }
  }
  if (!evidence.refusal) {
    return {
      outcome: "unsupported",
      note: `Kitty unicode placeholders: the image was drawn when placed the ordinary way, but nothing appeared at the placeholders (${withSecond} with the image and without it); the layout guard held still and a key reached the window after the pictures${ordinarySuffix}`,
      decidedBy: `the equal pixel pair, ${guardHeld}, qualified ordinary placement${ordinaryExact ? "" : " (nearest)"} and an arriving key`,
    }
  }
  return {
    outcome: "unsupported",
    note: `Kitty unicode placeholders: the placeholder rectangle is pixel-identical with and without the image (${withSecond} against ${evidence.withoutImage}) while the ordinary placement of the same pixels painted and the layout guard held still; the terminal refused the tested virtual placement: ${evidence.refusal}${ordinarySuffix}`,
    decidedBy: `the virtual-placement refusal, with an equal pixel pair, ${guardHeld} and qualified ordinary placement${ordinaryExact ? "" : " (nearest)"}`,
  }
}

/** Region digests of the display row's pixel arm (#34932, @cto 34932-five-criteria-ruling-2216 item 2). */
export interface KittyDisplayPixelEvidence {
  /** The block rectangle captured before the placement. */
  readonly blank: string | undefined
  /** The allocated image placed over the block, captured twice with a delay and no write between. */
  readonly target: KittyDigestPair
  /** Independent SGR background painting of the image's colour in the same rectangle, after the target. */
  readonly reference: string | undefined
  /** An error the terminal returned for the block placement itself; never paired with a pixel positive. */
  readonly placementError?: string
}

/**
 * The display row's pixel arm, used only after a controlled-silent placement. It can only establish
 * Supported: a stable target equal to a qualified independent reference. Every other reading stays open,
 * and silence never becomes a negative here. Equality to a reference painted after the target stands in
 * for a layout guard: a screen that moved or reflowed between them cannot equal it.
 */
export function decideKittyDisplayPixels(evidence: KittyDisplayPixelEvidence): KittyCaptureDecision {
  const [first, second] = evidence.target
  if (first === undefined || second === undefined || evidence.blank === undefined || evidence.reference === undefined) {
    return {
      outcome: "inconclusive",
      note: "Kitty image display: this arm supplied no cell-aligned region for every capture, so nothing could be compared",
      decidedBy: "a missing region digest",
    }
  }
  if (evidence.placementError !== undefined) {
    return {
      outcome: "inconclusive",
      note: `Kitty image display: the terminal returned ${evidence.placementError} for the block placement, which contradicts any pixel reading, so the row stays open`,
      decidedBy: "a refused block placement",
    }
  }
  if (evidence.reference === evidence.blank) {
    return {
      outcome: "inconclusive",
      note: `Kitty image display: the SGR reference is identical to blank (${evidence.reference}), so the reference is not qualified`,
      decidedBy: "an unqualified SGR reference",
    }
  }
  if (first !== second) {
    return {
      outcome: "inconclusive",
      note: `Kitty image display: the two captures of the placed image differ (${first} against ${second}), so the target is unstable`,
      decidedBy: "an unstable target pair",
    }
  }
  if (second !== evidence.reference) {
    return {
      outcome: "inconclusive",
      note: `Kitty image display: the placed image (${second}) does not match the independent SGR reference (${evidence.reference}); a mismatch is not a negative`,
      decidedBy: "a target that does not match the reference",
    }
  }
  return {
    outcome: "supported",
    note: `Kitty image display: the placed image is pixel-identical, twice, to the independent SGR reference (${second}), which differs from blank (${evidence.blank})`,
    decidedBy: "a stable placement equal to the qualified SGR reference",
  }
}
