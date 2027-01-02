/**
 * The pixel predicate each SGR attribute row grades itself on (#39295, @cto ruling on 55ce9f10).
 *
 * Until this landing every non-blink attribute row shared one arm: it captured plain, target,
 * made-up SGR 99 and handled controls, and a target that merely DIFFERED FROM PLAIN read Supported.
 * One table cannot tell a thicker stroke from a moved antialiasing pixel, so a row now carries its
 * own function here as its `sgrProbe` capture argument. It measures its own signature from the
 * same-run pixels and decides only what its own shape evidence supports; every outcome the old
 * table named as a special case — drawn as single underline, drawn as inverse, drawn as italic
 * text over a single underline, hidden equal to blank — stays a NAMED result inside the owning
 * predicate, and a sample the row's own measurement cannot separate stays PROBE TODO with the
 * measurement beside it. A pixel fact never turns into Unsupported through this table alone.
 *
 * Signatures come from the frame's own in-memory `rendering.rgb` — the depth-8 RGB bytes its region
 * digest hashed — never from a reference image or a stored run. A frame without those pixels (a
 * text arm, a replayed record) refuses by name: the row stays open and it never guesses. The two
 * control guards every row keeps are exact and unchanged: a made-up SGR 99 that moved the sample is
 * Test broken, and a handled control that drew nothing means the capture is blind.
 */
import { attachRetainedPixels, retainedPixelsRefusal } from "./retained-pixels.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"
import { captureSameRunPhases, type SameRunCapture } from "./region-readback.ts"
import type { SgrCapture, SgrCaptureFixture } from "./helpers.ts"

/** The coverage floor a pixel must clear to count as ink, in the frame's own normalised units. */
const COVERAGE_MIN = 32
/** More than half coverage reads the stroke itself, above the weaker antialiasing fringe. */
const STROKE_COVERAGE_MIN = 128
/** A row is a full-width line when it is inked across at least this share of the crop's columns. */
const LINE_SHARE = 0.98
/** Ink further than this from the modal background, as a share of the crop, can be the ink colour. */
const INK_FLOOR_SHARE = 0.002
/** Below this channel distance a crop carries no measurable ink: conceal is a uniform crop. */
const NO_INK_CONTRAST = 3

/** One same-run capture, read as the shape facts a style predicate decides from. */
export interface SgrPixels {
  readonly width: number
  readonly height: number
  /** Modal background colour, packed `0xrrggbb`. */
  readonly background: number
  /** The colour furthest from the background among colours covering enough of the crop. */
  readonly ink: number
  /** Pixels that clear {@link COVERAGE_MIN}. */
  readonly inkCount: number
  /** Pixels with more than half coverage, measured alongside the per-cell glyph positions. */
  readonly strokeInkCount?: number
  /** Largest channel distance between the ink and the background, 0..255. */
  readonly contrast: number
  /** Inked pixels per row, top to bottom. */
  readonly rows: readonly number[]
  /** Rows inked across the whole crop — a straight line's own rows. */
  readonly bands: readonly number[]
  /** On/off run lengths (`+12-3…`) along the lowest full-width band, else the most-inked row. */
  readonly pattern: string
  /** Horizontal centroid of the inked pixels inside the first glyph's cell, per row. */
  readonly firstCellCentroids: ReadonlyArray<number | null>
  /** Horizontal ink centroids for each sample cell, measured for italic and faint grading. */
  readonly cellCentroids?: ReadonlyArray<ReadonlyArray<number | null>>
}

/** What one row's predicate reads: its own target, the plain sample, and named same-run controls. */
export interface SgrPixelReading {
  readonly plain: SgrPixels
  readonly target: SgrPixels
  /** The target's region digest equals the plain sample's: this SGR drew nothing at all. */
  readonly unchanged: boolean
  /** Exact region-digest equality with a named control phase. */
  readonly sameAs: (name: string) => boolean
  /** A named control phase's own signature, or null when the capture did not take it. */
  readonly reference: (name: string) => SgrPixels | null
}

/** What a row's predicate concluded from its pixels. The note is the row's reason, without the id. */
export interface SgrPixelVerdict {
  readonly status: "supported" | "unsupported" | "probe-todo" | "probe-invalid"
  readonly note: string
}

export type SgrPixelPredicate = (reading: SgrPixelReading, targetFrame?: ObservationFrame) => SgrPixelVerdict

/** A same-run control phase the row's own predicate reads beside the plain sample. */
export interface SgrPixelReference {
  readonly name: string
  readonly sequence: string
  readonly sample?: string
}

const channelDistance = (left: number, right: number) =>
  Math.max(
    Math.abs(((left >> 16) & 0xff) - ((right >> 16) & 0xff)),
    Math.abs(((left >> 8) & 0xff) - ((right >> 8) & 0xff)),
    Math.abs((left & 0xff) - (right & 0xff)),
  )

const packedAt = (rgb: Uint8Array, index: number) =>
  ((rgb[index * 3] ?? 0) << 16) | ((rgb[index * 3 + 1] ?? 0) << 8) | (rgb[index * 3 + 2] ?? 0)

const pixelCoverage = (rgb: Uint8Array, index: number, background: number, contrast: number) =>
  Math.round((channelDistance(packedAt(rgb, index), background) / Math.max(1, contrast)) * 255)

const isInked = (rgb: Uint8Array, index: number, background: number, contrast: number) =>
  pixelCoverage(rgb, index, background, contrast) > COVERAGE_MIN

/**
 * Read one cropped frame's pixels as a style signature. Null when the arm handed back no RGB for
 * this crop: the predicate then refuses, because a signature it cannot measure is never evidence.
 */
export function sgrPixelsOf(
  frame: ObservationFrame | undefined,
  sampleCells: number,
  measureGlyphs = false,
): SgrPixels | null {
  if (!frame || frame.kind === "text-cells") return null
  // A replayed frame carries no pixels of its own; it names the retained PNG it was decoded from, and the
  // crop is read back from that (#39295, @cto 2026-11-29 04:31Z). A live frame already carries them and
  // this is a no-op.
  attachRetainedPixels(frame)
  const rgb = frame.rendering?.rgb
  const rectangle = frame.regionRectangle
  if (!rgb || !rectangle) return null
  const { width, height } = rectangle
  const pixels = width * height
  if (width <= 0 || height <= 0 || rgb.length !== pixels * 3) return null
  const counts = new Map<number, number>()
  for (let index = 0; index < pixels; index++) {
    const colour = packedAt(rgb, index)
    counts.set(colour, (counts.get(colour) ?? 0) + 1)
  }
  let background = 0
  let backgroundCount = -1
  for (const [colour, count] of counts) {
    if (count > backgroundCount || (count === backgroundCount && colour < background)) {
      background = colour
      backgroundCount = count
    }
  }
  // The colour FURTHEST from the modal background among colours covering enough of the crop: on an
  // inverted cell the second-most-common colour is a blend, so fetching ink by frequency reads a
  // grey as ink where the glyph is black.
  const inkFloor = Math.max(1, Math.floor(pixels * INK_FLOOR_SHARE))
  let ink = background
  let furthest = 0
  for (const [colour, count] of counts) {
    if (count < inkFloor) continue
    const distance = channelDistance(colour, background)
    // A coloured antialiasing edge may tie the actual ink on a single channel.
    if (distance > furthest || (distance === furthest && count > (counts.get(ink) ?? 0))) {
      furthest = distance
      ink = colour
    }
  }
  const contrast = channelDistance(ink, background)
  const inked = (index: number) => isInked(rgb, index, background, contrast)
  const cellWidth = Math.max(1, Math.round(width / Math.max(1, sampleCells)))
  const measuredCells = measureGlyphs ? Math.max(1, sampleCells) : 1
  const cellSums = Array<number>(measuredCells).fill(0)
  const cellCounts = Array<number>(measuredCells).fill(0)
  const cellCentroids = Array.from({ length: measuredCells }, () => [] as Array<number | null>)
  const rows: number[] = []
  const bands: number[] = []
  let inkCount = 0
  let strokeInkCount = 0
  for (let y = 0; y < height; y++) {
    let count = 0
    cellSums.fill(0)
    cellCounts.fill(0)
    for (let x = 0; x < width; x++) {
      const coverage = pixelCoverage(rgb, y * width + x, background, contrast)
      if (coverage <= COVERAGE_MIN) continue
      if (measureGlyphs && coverage > STROKE_COVERAGE_MIN) strokeInkCount++
      count++
      if (x < measuredCells * cellWidth) {
        const cell = Math.floor(x / cellWidth)
        cellSums[cell] = (cellSums[cell] ?? 0) + (x % cellWidth)
        cellCounts[cell] = (cellCounts[cell] ?? 0) + 1
      }
    }
    rows.push(count)
    inkCount += count
    cellCentroids.forEach((centroids, cell) => {
      const covered = cellCounts[cell] ?? 0
      centroids.push(covered === 0 ? null : (cellSums[cell] ?? 0) / covered)
    })
    if (count >= Math.floor(width * LINE_SHARE)) bands.push(y)
  }
  // The pattern of the lowest full-width line, else of the LOWEST partly inked row: a dashed or
  // dotted underline carries its period on the bottom row, while the most-inked row is a glyph
  // crossbar whose per-cell marks would read as a regular dash period.
  const partialFloor = Math.floor(width * 0.2)
  let lowestPartial = -1
  for (let row = 0; row < rows.length; row++) if ((rows[row] ?? 0) >= partialFloor) lowestPartial = row
  const target =
    bands.at(-1) ??
    (lowestPartial >= 0 ? lowestPartial : rows.reduce((best, count, y) => (count > (rows[best] ?? 0) ? y : best), 0))
  let pattern = ""
  if ((rows[target] ?? 0) > 0) {
    let run = 1
    let previous = inked(target * width)
    for (let x = 1; x <= width; x++) {
      const current = x < width ? inked(target * width + x) : !previous
      if (x < width && current === previous) {
        run++
        continue
      }
      pattern += `${previous ? "+" : "-"}${run}`
      run = 1
      previous = current
    }
  }
  return {
    width,
    height,
    background,
    ink,
    inkCount,
    contrast,
    rows,
    bands,
    pattern,
    firstCellCentroids: (cellCentroids[0] ?? []).map((centroid) =>
      centroid === null ? null : Math.round(centroid * 10) / 10,
    ),
    ...(measureGlyphs ? { cellCentroids, strokeInkCount } : {}),
  }
}

type SgrLine = { readonly centre: number; readonly fraction: number; readonly thick: number }

/** Contiguous full-width row groups of a signature, as lines with their own centre share. */
function sgrLines(pixels: SgrPixels): SgrLine[] {
  const groups: number[][] = []
  for (const row of pixels.bands) {
    const last = groups.at(-1)
    if (last && row === (last.at(-1) ?? -2) + 1) last.push(row)
    else groups.push([row])
  }
  return groups.map((group) => {
    const centre = group.reduce((sum, row) => sum + row, 0) / group.length
    return { centre, fraction: centre / pixels.height, thick: group.length }
  })
}

const ratio = (value: number, base: number) => (base === 0 ? 1 : value / base)

/** Fit the horizontal drift of a glyph over rows with ink in both samples. */
function slope(centroids: ReadonlyArray<number | null>): number | null {
  const points = centroids
    .map((value, index) => ({ index, value }))
    .filter((point): point is { index: number; value: number } => point.value !== null)
  if (points.length < 5) return null
  const meanX = points.reduce((sum, point) => sum + point.index, 0) / points.length
  const meanY = points.reduce((sum, point) => sum + point.value, 0) / points.length
  let numerator = 0
  let denominator = 0
  for (const point of points) {
    numerator += (point.index - meanX) * (point.value - meanY)
    denominator += (point.index - meanX) ** 2
  }
  return denominator === 0 ? 0 : numerator / denominator
}

/**
 * The rows the plain sample INKS, top to bottom: the glyph band a style line sits through, above or
 * below. A row counts only at the same 20% share that names a partial line, so one antialiasing
 * pixel under the last glyph — measured: Alacritty on macOS leaves 5 of 186 — cannot stretch the band
 * over the underline that shares that row.
 */
function inkExtent(pixels: SgrPixels): { top: number; bottom: number } {
  const floor = Math.floor(pixels.width * 0.2)
  let top = -1
  let bottom = -1
  let any = -1
  pixels.rows.forEach((count, row) => {
    if (count === 0) return
    any = row
    if (count < floor) return
    if (top < 0) top = row
    bottom = row
  })
  return top < 0 ? { top: any, bottom: any } : { top, bottom }
}

/** The straight lines of a signature, split into above, through and below the plain sample's ink. */
function linePlacement(target: SgrPixels, plain: SgrPixels) {
  const extent = inkExtent(plain)
  const lines = sgrLines(target)
  return {
    above: lines.filter((line) => line.centre < extent.top),
    through: lines.filter((line) => line.centre >= extent.top && line.centre <= extent.bottom),
    below: lines.filter((line) => line.centre > extent.bottom),
  }
}

/**
 * Partial rows below the plain sample's ink, and their contiguous groups. A drawn underline is one
 * GROUP whatever its thickness: the same dashed line is one px on one terminal and two on another,
 * and counting rows would read the thicker one as two lines.
 */
function partialBelowGlyphs(target: SgrPixels, plain: SgrPixels): { rows: number[]; groups: number[][] } {
  const { bottom } = inkExtent(plain)
  const floor = Math.floor(target.width * 0.2)
  const rows = target.rows.reduce<number[]>(
    (held, count, row) => (row > bottom && count >= floor ? [...held, row] : held),
    [],
  )
  const groups: number[][] = []
  for (const row of rows) {
    const last = groups.at(-1)
    if (last && row === (last.at(-1) ?? -2) + 1) last.push(row)
    else groups.push([row])
  }
  return { rows, groups }
}

/** One dash-or-dot period as the two underline readers measure it, in whole marks and gaps. */
interface MarkPeriod {
  readonly markMean: number
  readonly gapMean: number
  /** Coefficient of variation of the marks and of the gaps: a repeating period is near zero. */
  readonly markSpread: number
  readonly gapSpread: number
}

/** A mark at least this long is a dash: dots measure one to two px on every terminal recorded. */
const DASH_MARK_MIN = 3.5
/** A mark no longer than this is a dot (measured: wezterm draws dotted as alternating 2 and 4 px marks, mean 3.0). */
const DOT_MARK_MAX = 3
/** Gaps this short pack the marks into a dotted line whatever their length (ghostty and cmux alternate 2 and 4). */
const DOT_GAP_MAX = 1
/** Above this spread the marks are not one repeating period at all (Terminal.app reads a chaotic row). */
const PERIOD_SPREAD_MAX = 0.35

/**
 * Run-length reading of a pattern's marks and gaps, when it carries enough of both to compare.
 *
 * The crop cuts the first and last run wherever the screenshot happened to start and stop: Alacritty's
 * four-pixel dash reads `+2` at both edges, which dragged the mean under any whole-mark floor. Dropping
 * the two boundary runs measures the period from whole marks instead of from the frame's own edge.
 */
function markPeriod(pattern: string): MarkPeriod | null {
  const runs = [...pattern.matchAll(/([+-])(\d+)/g)].map((match) => ({
    on: match[1] === "+",
    length: Number(match[2]),
  }))
  const whole = runs.length > 2 ? runs.slice(1, -1) : runs
  const marks = whole.filter((run) => run.on).map((run) => run.length)
  const gaps = whole.filter((run) => !run.on).map((run) => run.length)
  if (marks.length < 3 || gaps.length < 2) return null
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
  const deviation = (values: number[]) => {
    const average = mean(values)
    return Math.sqrt(mean(values.map((value) => (value - average) ** 2)))
  }
  const markMean = mean(marks)
  const gapMean = mean(gaps)
  return { markMean, gapMean, markSpread: deviation(marks) / markMean, gapSpread: deviation(gaps) / gapMean }
}

/**
 * A dash pattern: marks long enough to be dashes, in one repeating period, at whatever duty cycle the
 * terminal chose (measured: Alacritty 4 on / 5 off, VSCode 5 on / 2 off, kitty 8 on / 5 off).
 */
function dashShape(period: MarkPeriod): boolean {
  return (
    period.markMean >= DASH_MARK_MIN && period.markSpread <= PERIOD_SPREAD_MAX && period.gapSpread <= PERIOD_SPREAD_MAX
  )
}

/**
 * A dot pattern: marks too short to be dashes, and either dot-length marks or marks packed together
 * with no real gap. Long marks are never dots, however irregular, so the two readers cannot both claim
 * one row.
 */
function dotShape(period: MarkPeriod): boolean {
  if (period.markMean >= DASH_MARK_MIN) return false
  return period.markMean <= DOT_MARK_MAX || period.gapMean <= DOT_GAP_MAX
}

/** The measured period, written into a verdict's note so the row carries its own evidence. */
function describePeriod(period: MarkPeriod): string {
  return `marks ${period.markMean.toFixed(1)} px, gaps ${period.gapMean.toFixed(1)} px`
}

const drewNothing: SgrPixelVerdict = { status: "unsupported", note: "drew nothing for this SGR" }

/** The old table's inverse special case, now each non-inverse row's own named result. */
function drawnAsInverse(reading: SgrPixelReading): SgrPixelVerdict | undefined {
  return reading.sameAs("inverse") ? { status: "unsupported", note: "drawn as inverse" } : undefined
}

/** The old table's single-underline special case, for the rows that take that control. */
function drawnAsSingleUnderline(reading: SgrPixelReading): SgrPixelVerdict | undefined {
  return reading.sameAs("single underline") ? { status: "unsupported", note: "drawn as single underline" } : undefined
}

/** A visible same-run underline qualifies an empty underline area, even when the target changed colour. */
function noUnderlineDrawn(reading: SgrPixelReading): SgrPixelVerdict | undefined {
  const { plain, target } = reading
  const single = reading.reference("single underline")
  // Absence starts below every plain glyph pixel, including sparse antialiasing the positive
  // line reader excludes. Otherwise that same glyph fringe would hide an empty underline area.
  const bottom = plain.rows.findLastIndex((count) => count > 0)
  if (
    single === null ||
    single.contrast <= NO_INK_CONTRAST ||
    single.width !== target.width ||
    single.height !== target.height ||
    plain.width !== target.width ||
    plain.height !== target.height ||
    bottom < 0 ||
    bottom >= target.height - 1 ||
    target.contrast <= NO_INK_CONTRAST ||
    target.inkCount === 0 ||
    sgrLines(single).filter((line) => line.centre > bottom).length !== 1 ||
    target.rows.slice(bottom + 1).some((count) => count !== 0)
  ) {
    return undefined
  }
  const colour = (value: number) => `#${value.toString(16).padStart(6, "0")}`
  const background =
    plain.background === target.background
      ? `background unchanged ${colour(target.background)}`
      : `background tinted ${colour(plain.background)} to ${colour(target.background)}`
  return {
    status: "unsupported",
    note: `no underline drawn in rows ${bottom + 1}-${target.height - 1}; same-run single underline visible; ${background}; ink colour ${colour(plain.ink)} to ${colour(target.ink)}; ink pixels ${plain.inkCount} to ${target.inkCount}`,
  }
}

export const boldPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const ink = ratio(target.inkCount, plain.inkCount)
  const noLine = sgrLines(target).length === 0
  if (noLine && ink >= 1.05) {
    return { status: "supported", note: `ink is ${ink.toFixed(2)}x the plain sample, with no line or band added` }
  }
  // SGR 1 can raise intensity alone. Require the same glyphs and a visible rise in all
  // three channels, so a change of hue or antialiasing alone is insufficient.
  if (
    noLine &&
    plain.background === target.background &&
    target.contrast > plain.contrast &&
    plain.width === target.width &&
    plain.height === target.height &&
    plain.inkCount > 0 &&
    plain.strokeInkCount === target.strokeInkCount &&
    plain.rows.every((count, row) => count === target.rows[row]) &&
    plain.cellCentroids?.every((rows, cell) => rows.every((x, row) => x === target.cellCentroids?.[cell]?.[row])) &&
    [0, 8, 16].every((shift) => ((target.ink >> shift) & 255) - ((plain.ink >> shift) & 255) > 12)
  ) {
    return { status: "supported", note: "brighter, not heavier: the same strokes have brighter ink" }
  }
  return { status: "probe-todo", note: `ink is ${ink.toFixed(2)}x plain: no thicker stroke or brighter ink measured` }
}

export const faintPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const contrast = ratio(target.contrast, plain.contrast)
  const hasLine = sgrLines(target).length > 0
  if (!hasLine && contrast <= 0.92) {
    return { status: "supported", note: `contrast is ${contrast.toFixed(2)}x the plain sample` }
  }
  // SGR 2 can select a lighter font face. Check for thinner strokes across the same glyph cells.
  const ink = ratio(target.inkCount, plain.inkCount)
  const strokeInk = ratio(target.strokeInkCount ?? 0, plain.strokeInkCount ?? 0)
  const plainCells = plain.cellCentroids
  const targetCells = target.cellCentroids
  if (
    !hasLine &&
    contrast <= 1 &&
    target.inkCount > 0 &&
    ink <= 0.9 &&
    target.strokeInkCount !== undefined &&
    strokeInk <= 0.95 &&
    plain.background === target.background &&
    plain.width === target.width &&
    plain.height === target.height &&
    target.rows.every((count, row) => count <= plain.rows[row]!) &&
    plainCells !== undefined &&
    targetCells !== undefined &&
    plainCells.length === targetCells.length &&
    targetCells.every((rows, cell) => rows.some((x) => x !== null) === plainCells[cell]!.some((x) => x !== null))
  ) {
    return {
      status: "supported",
      note: `same glyph cells with ${ink.toFixed(2)}x the ink, ${strokeInk.toFixed(2)}x the stroke ink and ${contrast.toFixed(2)}x the contrast of the plain sample`,
    }
  }
  return { status: "probe-todo", note: `contrast is ${contrast.toFixed(2)}x plain: no reduced intensity measured` }
}

export const italicPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const ink = ratio(target.inkCount, plain.inkCount)
  const slants =
    target.cellCentroids
      ?.flatMap((targetRows, cell) => {
        const plainRows = plain.cellCentroids?.[cell]
        if (!plainRows) return []
        const drift = slope(
          targetRows.map((targetX, row) => {
            const plainX = plainRows[row]
            return targetX !== null && plainX != null ? targetX - plainX : null
          }),
        )
        return drift === null ? [] : [drift]
      })
      .sort((left, right) => left - right) ?? []
  const slant = slants[Math.floor(slants.length / 2)]
  if (slants.length < 3 || slant === undefined) {
    return {
      status: "probe-todo",
      note: `only ${slants.length} glyphs have enough ink in both samples to measure slant`,
    }
  }
  if (ink <= 1.06 && slant <= -0.02) {
    return {
      status: "supported",
      note: `median slant across ${slants.length} glyphs is ${Math.abs(slant).toFixed(2)} px per row with ink ${ink.toFixed(2)}x plain`,
    }
  }
  return {
    status: "probe-todo",
    note: `ink is ${ink.toFixed(2)}x plain and median slant across ${slants.length} glyphs is ${slant.toFixed(2)} px per row: no italic slant measured`,
  }
}

export const underlineSinglePixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const below = linePlacement(target, plain).below
  if (below.length === 1) {
    return { status: "supported", note: `one line below the glyphs (${below[0]?.thick} px thick)` }
  }
  if (below.length >= 2) return { status: "unsupported", note: "drawn as a double underline" }
  return { status: "probe-todo", note: "no full-width line below the glyphs" }
}

export const underlineDoublePixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const below = linePlacement(target, plain).below
  if (below.length === 2) return { status: "supported", note: "two full-width lines below the glyphs" }
  if (below.length === 1) {
    // Two lines can touch and read as one thicker line (xterm). Compare that thickness with the same-run single
    // underline before calling it a No (#45557, LIST-C sgr.underline.double).
    const single = reading.reference("single underline")
    const singleBelow = single === null ? [] : linePlacement(single, plain).below
    const singleThick = singleBelow.length === 1 ? singleBelow[0]?.thick : undefined
    const thick = below[0]?.thick ?? 0
    if (singleThick === undefined) {
      return {
        status: "probe-todo",
        note: "one line below the glyphs, and the same-run single underline is missing, so its thickness cannot be compared",
      }
    }
    if (thick >= singleThick * 1.5) {
      return {
        status: "supported",
        note: `one ${String(thick)} px line below the glyphs, at least half again the same-run single underline's ${String(singleThick)} px`,
      }
    }
    return { status: "unsupported", note: "drawn as single underline" }
  }
  return {
    status: "probe-todo",
    note: `no solid lines below the glyphs (${partialBelowGlyphs(target, plain).rows.length} partial rows)`,
  }
}

// A shallow wave can ink every column on its center row (WezTerm 01e34572). On its outer rows,
// the visible peaks and troughs alternate along the crop. Symmetric edges can vary in thickness
// but do not alternate between upper-only and lower-only columns.
function hasWaveAroundBand(target: SgrPixels, rows: readonly number[], frame?: ObservationFrame): boolean {
  if (frame?.kind === "text-cells") return false
  const rgb = frame?.rendering?.rgb
  const upper = rows[0]
  const lower = rows.at(-1)
  if (!rgb || upper === undefined || lower === undefined || rows.length < 2) return false
  if (target.bands.includes(upper) || target.bands.includes(lower)) return false

  const { width, background, contrast } = target
  let peaks = 0
  let troughs = 0
  let turns = 0
  let previous = 0
  for (let col = 0; col < width; col++) {
    const topInk = isInked(rgb, upper * width + col, background, contrast)
    const bottomInk = isInked(rgb, lower * width + col, background, contrast)
    if (topInk === bottomInk) continue
    const side = topInk ? 1 : -1
    if (topInk) peaks++
    else troughs++
    if (previous !== 0 && previous !== side) turns++
    previous = side
  }
  return turns >= 4 && Math.min(peaks, troughs) >= Math.floor(width * 0.2)
}

export const underlineCurlyPixels: SgrPixelPredicate = (reading, targetFrame) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const single = drawnAsSingleUnderline(reading)
  if (single) return single
  if (reading.sameAs("italic underline")) {
    return { status: "unsupported", note: "drawn as italic text over a single underline (4:3 read as 4;3)" }
  }
  const { below } = linePlacement(target, plain)
  const { rows, groups } = partialBelowGlyphs(target, plain)
  if (below.length > 0) {
    if (below.length === 1 && groups.length === 1 && hasWaveAroundBand(target, rows, targetFrame)) {
      return { status: "supported", note: `alternating peaks and troughs across ${rows.length} rows below the glyphs` }
    }
    return { status: "unsupported", note: "drawn as a straight underline" }
  }
  if (rows.length >= 3) return { status: "supported", note: `a wave across ${rows.length} rows below the glyphs` }
  if (rows.length === 2 && hasWaveAroundBand(target, rows, targetFrame)) {
    return { status: "supported", note: "alternating peaks and troughs across two rows below the glyphs" }
  }
  return (
    noUnderlineDrawn(reading) ?? {
      status: "probe-todo",
      note: `${rows.length} partial rows below the glyphs: no wave measured`,
    }
  )
}

export const underlineDottedPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const single = drawnAsSingleUnderline(reading)
  if (single) return { status: "unsupported", note: "drawn as a solid underline" }
  if (linePlacement(target, plain).below.length >= 1) {
    return { status: "unsupported", note: "drawn as a solid underline" }
  }
  const groups = partialBelowGlyphs(target, plain).groups
  if (groups.length !== 1) {
    return (
      noUnderlineDrawn(reading) ?? {
        status: "probe-todo",
        note: `${groups.length} partial lines below the glyphs: no dot pattern measured`,
      }
    )
  }
  const period = markPeriod(target.pattern)
  if (period === null) {
    return { status: "probe-todo", note: "the pattern carries too few marks and gaps to read a dot period" }
  }
  if (dashShape(period)) {
    return { status: "probe-todo", note: `the pattern is a regular dash period (${describePeriod(period)}), not dots` }
  }
  if (dotShape(period)) {
    return {
      status: "supported",
      note: `one partial row below the glyphs with a dot pattern (${describePeriod(period)})`,
    }
  }
  return { status: "probe-todo", note: `the pattern is neither dot-length nor packed (${describePeriod(period)})` }
}

export const underlineDashedPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  if (reading.sameAs("single underline") || linePlacement(target, plain).below.length >= 1) {
    return { status: "unsupported", note: "drawn as a solid underline" }
  }
  const groups = partialBelowGlyphs(target, plain).groups
  if (groups.length !== 1) {
    return (
      noUnderlineDrawn(reading) ?? {
        status: "probe-todo",
        note: `${groups.length} partial lines below the glyphs: no dash pattern measured`,
      }
    )
  }
  const period = markPeriod(target.pattern)
  if (period !== null && dashShape(period)) {
    return {
      status: "supported",
      note: `one partial row below the glyphs with a regular dash period (${describePeriod(period)})`,
    }
  }
  // A three-pixel mark can also be a dot. Resolve it only against the terminal's own
  // shorter dots, drawn under the same sample in this capture.
  if (period?.markMean === 3 && period.gapMean === 1 && period.markSpread === 0 && period.gapSpread === 0) {
    const dotted = reading.reference("dotted underline")
    const dots = dotted && markPeriod(dotted.pattern)
    if (
      dotted &&
      dots &&
      partialBelowGlyphs(dotted, plain).groups.length === 1 &&
      dots.markMean <= 2 &&
      dots.markSpread <= PERIOD_SPREAD_MAX &&
      dots.gapSpread <= PERIOD_SPREAD_MAX
    ) {
      return {
        status: "supported",
        note: `dashes (${describePeriod(period)}) are longer than the same-run dots (${describePeriod(dots)})`,
      }
    }
  }
  if (period !== null && dotShape(period)) {
    return { status: "probe-todo", note: `the pattern is a dot period (${describePeriod(period)}), not dashes` }
  }
  return {
    status: "probe-todo",
    note:
      period === null
        ? "the pattern carries too few marks and gaps to read as a dash period"
        : `the pattern is not one repeating mark period (${describePeriod(period)}, spread ${period.markSpread.toFixed(2)}/${period.gapSpread.toFixed(2)})`,
  }
}

export const strikethroughPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const placement = linePlacement(target, plain)
  if (reading.sameAs("single underline") || placement.below.length >= 1) {
    return { status: "unsupported", note: "drawn as underline" }
  }
  if (placement.through.length === 1) {
    return {
      status: "supported",
      note: `one full-width line through the glyphs (${placement.through[0]?.thick} px thick)`,
    }
  }
  return {
    status: "probe-todo",
    note: `no single full-width line through the glyphs (${placement.through.length} lines)`,
  }
}

export const overlinePixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  const placement = linePlacement(target, plain)
  if (reading.sameAs("single underline") || placement.below.length >= 1) {
    return { status: "unsupported", note: "drawn as underline" }
  }
  if (placement.above.length === 1) {
    return { status: "supported", note: `one full-width line above the glyphs (${placement.above[0]?.thick} px thick)` }
  }
  return { status: "probe-todo", note: `no full-width line above the glyphs (${placement.above.length} lines)` }
}

export const inversePixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, target } = reading
  if (unchanged) return drewNothing
  if (channelDistance(target.background, plain.ink) <= 12 && channelDistance(target.ink, plain.background) <= 12) {
    return { status: "supported", note: "ink and background are swapped" }
  }
  return {
    status: "probe-todo",
    note: `ink on background is not the swap of the plain sample's`,
  }
}

export const hiddenPixels: SgrPixelPredicate = (reading) => {
  const { unchanged, plain, reference, target } = reading
  const inverse = drawnAsInverse(reading)
  if (inverse) return inverse
  // A written shell can tint a blank cell by one channel unit (measured: Terminal.app 2.15 paints
  // written spaces #20242d on #20232d), which normalised coverage would count as every-cell ink.
  // Conceal itself is a crop with no measurable contrast at all, so that is what the row reads.
  const blank = reference("blank")
  if (target.contrast <= NO_INK_CONTRAST) {
    if (plain.contrast <= NO_INK_CONTRAST) {
      return { status: "probe-todo", note: "the plain sample carries no ink, so a blank target proves nothing" }
    }
    if (blank !== null && blank.contrast > NO_INK_CONTRAST) {
      return { status: "probe-todo", note: "a blank cell carries ink in this run, so a blank target proves nothing" }
    }
    return { status: "supported", note: "no ink in the target while the plain sample carries ink" }
  }
  if (unchanged) return { status: "unsupported", note: "the text stayed visible" }
  return { status: "probe-todo", note: "the target still carries ink, and is not the plain sample" }
}

/**
 * Bind one row's own predicate as its `sgrProbe` capture argument. The shared exact guards run for
 * every row first — a made-up SGR 99 that moved the sample is Test broken, and a handled control
 * that drew nothing leaves the capture blind — so a broken or blind control never becomes a
 * predicate's evidence.
 */
/**
 * Only the double underline can paint a second line just below the cell's own pixel rows; the plain row under the
 * sample is empty, so one extra row keeps that line inside the compared crop. The single, curly, dotted and dashed
 * styles keep their old crop size so their retained captures stay comparable (#45557, @cto 3dc332a8).
 */
export function underlineCropRowsBelow(id: string): number {
  return id === "sgr.underline.double" ? 1 : 0
}

/**
 * Black text cannot get darker: xterm 414 takes two thirds of each colour channel for SGR 2, so its black text on white
 * stayed the same picture (#34529). Then the same samples are read again in light text on black, where dimmer is visible.
 */
const LIGHT_ON_BLACK = "\x1b[37;40m"

export function attributePixelCapture(
  id: string,
  predicate: SgrPixelPredicate,
  references: readonly SgrPixelReference[] = [],
): SgrCapture {
  const capture = async (ctx: TermProbeSource, fixture: SgrCaptureFixture, colours = ""): ReturnType<SgrCapture> => {
    const sample = fixture.sample
    const cropRowsBelow = underlineCropRowsBelow(id)
    const phases = [
      { name: "plain", sequence: "", sample },
      { name: "target", sequence: fixture.sequence, sample },
      { name: "made-up", sequence: "\x1b[99m", sample },
      // #34529 Piece 131 (c): Herdr renders SGR 7 (inverse) as explicit swapped RGB colours instead of emitting
      // `select_graphic_rendition 7`, whereas it emits `select_graphic_rendition 0;4;...` for SGR 4 (single underline).
      // Use SGR 4 as the handled phase when reading outer Kitty SGR commands on `sgr.overline` so phase 3 carries a
      // real SGR attribute command (`sgrPaintMatcher` accepts `4` or `7`).
      {
        name: "handled",
        sequence:
          id === "sgr.inverse" || (id === "sgr.overline" && ctx.outerCommandLog === true) ? "\x1b[4m" : "\x1b[7m",
        sample,
      },
      // The second round only asks whether light text gets dimmer. The first one has ruled out inverse.
      ...(colours ? [] : references).map(({ name, sequence, sample: override }) => ({
        name,
        sequence,
        sample: override ?? sample,
      })),
    ].map((phase) => ({ ...phase, sequence: colours + phase.sequence }))
    let blackStayedBlack = false
    let effectSeen = false
    const measured = await captureSameRunPhases(
      ctx,
      id,
      sample.length,
      phases,
      (run, note) => result(run, id, "probe-todo", note),
      (run, digest) => {
        const plain = digest("plain")
        if (digest("made-up") !== plain) {
          return result(run, id, "probe-invalid", `${id}: made-up SGR 99 changed the sample; Test broken`)
        }
        if (digest("handled") === plain) {
          return result(run, id, "probe-todo", `${id}: handled control drew nothing; capture is blind`)
        }
        const frame = (name: string) => run.measured.find((entry) => entry.name === name)?.capture.frame
        const measureGlyphs = predicate === italicPixels || predicate === faintPixels || predicate === boldPixels
        const of = (name: string) => sgrPixelsOf(frame(name), sample.length, measureGlyphs)
        const plainPixels = of("plain")
        const targetPixels = of("target")
        if (!plainPixels || !targetPixels) {
          const target = run.measured.find((entry) => entry.name === "target")?.capture.frame
          const refused =
            retainedPixelsRefusal(target) ??
            retainedPixelsRefusal(run.measured.find((entry) => entry.name === "plain")?.capture.frame)
          return result(
            run,
            id,
            "probe-todo",
            `${id}: the capture arm returned no in-process pixels for the sample${refused === undefined ? "" : `, and its retained crop could not be read back (${refused})`}, so the predicate cannot read its signature`,
          )
        }
        blackStayedBlack = predicate === faintPixels && !colours && digest("target") === plain && plainPixels.ink === 0
        // A No for one line style against the app's claim needs another line style drawn and read in the same run.
        const single = references.some(({ name }) => name === "single underline") && of("single underline")
        effectSeen = !!single && linePlacement(single, plainPixels).below.length === 1
        const verdict = predicate(
          {
            plain: plainPixels,
            target: targetPixels,
            unchanged: digest("target") === plain,
            sameAs: (name) => run.measured.some((entry) => entry.name === name) && digest(name) === digest("target"),
            reference: of,
          },
          frame("target"),
        )
        return result(run, id, verdict.status, `${id}: ${verdict.note}${colours && ", light text on black"}`)
      },
      cropRowsBelow,
    )
    if (blackStayedBlack) return capture(ctx, fixture, LIGHT_ON_BLACK)
    return measured && { ...measured, effectSeen }
  }
  return (ctx, fixture) => capture(ctx, fixture)
}

/** One captured verdict in the shape the collector already records for this branch. */
function result(run: SameRunCapture, id: string, status: SgrPixelVerdict["status"], note: string): ProbeCallbackResult {
  const target = run.measured.find(({ name }) => name === "target")?.capture.frame
  const decided = status === "supported" || status === "unsupported"
  const response = JSON.stringify({
    region: run.region,
    pixelGeometry: run.pixelGeometry,
    geometrySource: run.geometrySource,
    stability: run.stability,
    samples: Object.fromEntries(run.measured.map(({ name, capture }) => [name, capture.regionDigest])),
  })
  return {
    pass: status === "supported",
    note,
    response,
    criterionBranch: "sgr-attribute-same-run",
    tests: [{ id: "attribute", status, ...(decided ? { assertionRefs: [0] } : { reason: note }) }],
    observation: {
      outcome: decided ? status : "inconclusive",
      assertionType: "screenshot",
      ...(decided ? {} : { reason: "insufficient-evidence" as const }),
      screenshotRef: target?.ref ?? run.frames.at(-1)?.ref,
      frames: run.frames,
      note,
    },
    ...(decided
      ? {
          assertions: [
            {
              assertionType: "screenshot" as const,
              kind: status === "supported" ? ("positive" as const) : ("negative" as const),
              expected: `${id}: the row's own pixel predicate grades this same-run sample`,
              observed: response,
            },
          ],
        }
      : {}),
  }
}
