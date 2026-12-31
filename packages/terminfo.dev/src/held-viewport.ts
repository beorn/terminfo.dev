import { createHash } from "node:crypto"
import { WINDOWS_CONHOST_VIEWPORT_ROUTE } from "@terminfo/probe-defs"
import type {
  CaptureRectangle,
  HeldViewportBracket,
  HeldViewportCandidate,
  HeldViewportFrame,
  HeldViewportReading,
  HeldViewportUnavailable,
  ObservationFrame,
  ReadHeldViewport,
  ReadViewportReference,
  RedactedEraseAboveRequest,
  RedactedEraseAboveSummary,
  ViewportScroll,
} from "@terminfo/probe-defs"
import type { CapturedFrame } from "./capture-core.ts"
import type { TTYTraceMark } from "./tty.ts"
import type { ConsolePosition } from "./windows-console-ffi.ts"

/** The settled grid one row's reads crop at: calibration's origin and cell, and the owned window. */
export interface HeldViewportGeometry {
  readonly origin: { readonly x: number; readonly y: number }
  readonly cell: { readonly width: number; readonly height: number }
  readonly cols: number
  readonly rows: number
  readonly window: string
  /** Columns omitted from the right edge of the crop when an app draws a scroll button over them (Warp ↓). */
  readonly excludeRightCols?: number
}

/** One raw capture through the existing record route: the recorded result's identity and its decoded bytes. */
export interface RecordedRawFrame {
  readonly recorded: ObservationFrame
  readonly decoded: CapturedFrame
}

export interface HeldViewportReaderOptions {
  readonly featureId: string
  /** Read at each call: the probe source installs its leased route per row. */
  readonly route: () => ViewportScroll | undefined
  /** Undefined until calibration settles an origin for this row. */
  readonly geometry: () => HeldViewportGeometry | undefined
  /** Takes and records one raw frame; the adapter asserts window ownership before and after it. */
  readonly captureRaw: (label: string, deadline: number, role: ObservationFrame["role"]) => Promise<RecordedRawFrame>
  /**
   * Optional deferred-commit raw capture: decodes the frame in memory and retains/records it only when
   * `commit()` is called. Required when `allowedHeldDigests` is passed to `read` so non-fixture content
   * (such as an earlier Warp shell block after CSI 3 J) is never stored on disk or in run.json (#34529 Piece 68).
   */
  readonly acquireRaw?: (
    label: string,
    deadline: number,
    role: ObservationFrame["role"],
  ) => Promise<{
    readonly decoded: CapturedFrame
    readonly supportsRedactedCommit?: boolean
    readonly discard?: () => void
    commit(overrideDecoded?: CapturedFrame): Promise<RecordedRawFrame>
  }>
  /** The live TTY trace mark of the row this read runs in (tty.ts currentTTYTraceMark). */
  readonly mark: () => TTYTraceMark | undefined
  readonly timeoutMs: number
  readonly now?: () => number
  /** Conhost only. Its own buffer must agree with each of the independently recorded pictures. */
  readonly readConsoleWindow?: () => Promise<ConsolePosition>
}

interface Cropped {
  readonly frame: HeldViewportFrame
  /** One digest per text row of the crop, top first. */
  readonly rows: readonly string[]
  readonly geometry: string
  readonly consoleTop?: number
  /** Decoded pixels for committed own reference frames only; never populated for foreign or redacted frames. */
  readonly decoded?: CapturedFrame
}

class Stop extends Error {
  constructor(
    readonly reason: HeldViewportUnavailable,
    detail: string,
  ) {
    super(detail)
  }
}

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex")

/** Solid plain fill painted over rows above our own shifted screen before committing (#34529 Piece 78). */
export const PAINT_OVER_RGBA = [32, 32, 32, 255] as const

/** Minimum consecutive non-blank own bottom rows required by Piece 78 Option A. */
const MIN_REDACT_OWN_ROWS = 5

function gridRectangle(decoded: CapturedFrame, geometry: HeldViewportGeometry): CaptureRectangle {
  const excluded = geometry.excludeRightCols ?? 0
  const usableCols = geometry.cols - excluded
  if (!Number.isSafeInteger(usableCols) || usableCols < 1) {
    throw new Stop(
      "geometry-changed",
      `grid cols ${geometry.cols} with excluded right cols ${excluded} leaves ${usableCols} usable cols`,
    )
  }
  const rectangle = {
    x: geometry.origin.x,
    y: geometry.origin.y,
    width: usableCols * geometry.cell.width,
    height: geometry.rows * geometry.cell.height,
  }
  if (
    rectangle.x < 0 ||
    rectangle.y < 0 ||
    rectangle.width < 1 ||
    rectangle.height < 1 ||
    rectangle.x + rectangle.width > decoded.width ||
    rectangle.y + rectangle.height > decoded.height
  ) {
    throw new Stop(
      "geometry-changed",
      `grid ${JSON.stringify(rectangle)} does not fit the ${decoded.width}x${decoded.height} frame`,
    )
  }
  return rectangle
}

function solidHorizontalSpan(
  frames: readonly CapturedFrame[],
  rectangle: CaptureRectangle,
): { readonly left: number; readonly right: number } {
  const clearInFrame = (decoded: CapturedFrame, column: number) => {
    const stride = decoded.width * 4
    const alpha = (col: number, y: number) => decoded.rgba[y * stride + (rectangle.x + col) * 4 + 3]
    const solid = alpha(rectangle.width >> 1, rectangle.y + (rectangle.height >> 1))
    for (let y = rectangle.y; y < rectangle.y + rectangle.height; y++) {
      if (alpha(column, y) !== solid) return true
    }
    return false
  }
  const clear = (column: number) => frames.some((frame) => clearInFrame(frame, column))
  let left = 0
  let right = rectangle.width
  while (left < right && clear(left)) left++
  while (right > left && clear(right - 1)) right--
  return { left, right }
}

function bandDigest(
  decoded: CapturedFrame,
  y: number,
  height: number,
  xStart: number,
  pixelWidth: number,
): string {
  const stride = decoded.width * 4
  const byteWidth = pixelWidth * 4
  const hash = createHash("sha256")
  let uniform = true
  const first = y * stride + xStart * 4
  for (let line = 0; line < height; line++) {
    const top = (y + line) * stride + xStart * 4
    const band = decoded.rgba.subarray(top, top + byteWidth)
    for (let at = 0; uniform && at < band.length; at++) uniform = band[at] === decoded.rgba[first + (at % 4)]
    hash.update(band)
  }
  // A band of one colour carries no line of the control: it is named blank, never digested as content.
  return uniform ? BLANK_ROW : hash.digest("hex")
}

function scanlinesEqual(
  a: CapturedFrame,
  ay: number,
  b: CapturedFrame,
  by: number,
  height: number,
  xStart: number,
  pixelWidth: number,
): boolean {
  const strideA = a.width * 4
  const strideB = b.width * 4
  const byteWidth = pixelWidth * 4
  const xBytes = xStart * 4
  for (let line = 0; line < height; line++) {
    const offA = (ay + line) * strideA + xBytes
    const offB = (by + line) * strideB + xBytes
    if (
      Buffer.compare(
        a.rgba.subarray(offA, offA + byteWidth),
        b.rgba.subarray(offB, offB + byteWidth),
      ) !== 0
    ) {
      return false
    }
  }
  return true
}

/** Verify every pixel above `firstOwnRowY` (`0 <= y < firstOwnRowY`, full width) equals `PAINT_OVER_RGBA`. */
export function assertPaintedOverAboveY(decoded: CapturedFrame, firstOwnRowY: number): void {
  if (
    !Number.isSafeInteger(decoded.width) ||
    decoded.width < 1 ||
    !Number.isSafeInteger(decoded.height) ||
    decoded.height < 1 ||
    decoded.rgba.byteLength !== decoded.width * decoded.height * 4
  ) {
    throw new Error(
      `invalid frame buffer ${decoded.width}x${decoded.height} (${decoded.rgba.byteLength} bytes) for paint-over check`,
    )
  }
  if (!Number.isSafeInteger(firstOwnRowY) || firstOwnRowY < 1 || firstOwnRowY > decoded.height) {
    throw new Error(`invalid firstOwnRowY ${firstOwnRowY} for frame height ${decoded.height}`)
  }
  const [r, g, b, a] = PAINT_OVER_RGBA
  const limit = firstOwnRowY * decoded.width * 4
  for (let i = 0; i < limit; i += 4) {
    if (
      decoded.rgba[i] !== r ||
      decoded.rgba[i + 1] !== g ||
      decoded.rgba[i + 2] !== b ||
      decoded.rgba[i + 3] !== a
    ) {
      const pixel = i / 4
      const y = Math.floor(pixel / decoded.width)
      const x = pixel % decoded.width
      throw new Error(`pixel (${x},${y}) above firstOwnRowY=${firstOwnRowY} was not painted over`)
    }
  }
}

/**
 * Copy `decoded` and paint over every pixel above `firstOwnRowY` (`0 <= y < firstOwnRowY`, full frame width)
 * with `PAINT_OVER_RGBA`, then verify every painted pixel before returning (#34529 Piece 78).
 */
export function paintOverAboveY(decoded: CapturedFrame, firstOwnRowY: number): CapturedFrame {
  if (
    !Number.isSafeInteger(decoded.width) ||
    decoded.width < 1 ||
    !Number.isSafeInteger(decoded.height) ||
    decoded.height < 1 ||
    decoded.rgba.byteLength !== decoded.width * decoded.height * 4
  ) {
    throw new Error(
      `invalid frame buffer ${decoded.width}x${decoded.height} (${decoded.rgba.byteLength} bytes) for paint-over`,
    )
  }
  if (!Number.isSafeInteger(firstOwnRowY) || firstOwnRowY < 1 || firstOwnRowY > decoded.height) {
    throw new Error(`invalid firstOwnRowY ${firstOwnRowY} for frame height ${decoded.height}`)
  }
  const rgba = new Uint8Array(decoded.rgba)
  const [r, g, b, a] = PAINT_OVER_RGBA
  const limit = firstOwnRowY * decoded.width * 4
  for (let i = 0; i < limit; i += 4) {
    rgba[i] = r
    rgba[i + 1] = g
    rgba[i + 2] = b
    rgba[i + 3] = a
  }
  const painted: CapturedFrame = { width: decoded.width, height: decoded.height, rgba }
  assertPaintedOverAboveY(painted, firstOwnRowY)
  return painted
}

/**
 * Extract the non-blank row digests of pre-ED3 history lines from our own committed reference frames
 * (`initialScreen` top `GROWTH` rows + both pre-ED3 held control frames' top `preHeldShift` rows).
 * Fails closed (returns an error string) if any expected history row is blank or out of range.
 */
export function extractHistoryRowDigests(
  sources: readonly { readonly label: string; readonly decoded: CapturedFrame; readonly rowCount: number }[],
  geometry: HeldViewportGeometry,
  span?: { readonly left: number; readonly right: number },
): ReadonlySet<string> | string {
  if (sources.length === 0) return "no history reference frames supplied"
  const digests = new Set<string>()
  for (const source of sources) {
    if (!Number.isSafeInteger(source.rowCount) || source.rowCount < 1 || source.rowCount > geometry.rows) {
      return `${source.label}: invalid history row count ${source.rowCount} for ${geometry.rows}-row grid`
    }
    let rectangle: CaptureRectangle
    try {
      rectangle = gridRectangle(source.decoded, geometry)
    } catch (cause) {
      return `${source.label}: ${messageOf(cause)}`
    }
    const { left, right } = span ?? solidHorizontalSpan([source.decoded], rectangle)
    if (right <= left) return `${source.label}: empty usable horizontal span`
    const xStart = rectangle.x + left
    const pixelWidth = right - left
    for (let row = 0; row < source.rowCount; row++) {
      const digest = bandDigest(
        source.decoded,
        rectangle.y + row * geometry.cell.height,
        geometry.cell.height,
        xStart,
        pixelWidth,
      )
      if (digest === BLANK_ROW) return `${source.label}: history row ${row} is blank`
      digests.add(digest)
    }
  }
  if (digests.size === 0) return "no pre-ED3 history row digests extracted"
  return digests
}

/**
 * Piece 78 Option A (#34529): decide whether a post-ED3 Warp held frame shows our own bottom screen shifted
 * down by ONE unique integer pixel shift `dy >= cellHeight` with zero pre-ED3 history lines above it.
 *
 * All three conditions must hold:
 * 1. Exactly ONE integer pixel shift `dy` in `[cellHeight, gridHeight - 5 * cellHeight]` fits at least 5
 *    consecutive non-blank own bottom rows.
 * 2. For that unique `dy`, our bottom screen matches from row 0 consecutively without any gap or blank row
 *    all the way down to the lower edge of the grid (including any trailing partial bottom scanlines).
 * 3. Every `cellHeight`-tall band at every integer `y` from `origin.y` to `origin.y + dy - cellHeight` has
 *    ZERO hits against `historyRowDigests`, and at least ONE such band is non-blank.
 */
export function analyzeEraseAboveForeignBlock(
  bottomDecoded: CapturedFrame,
  heldDecoded: CapturedFrame,
  geometry: HeldViewportGeometry,
  historyRowDigests: ReadonlySet<string>,
  span?: { readonly left: number; readonly right: number },
):
  | { readonly ok: true; readonly firstOwnRowY: number; readonly summary: RedactedEraseAboveSummary }
  | { readonly ok: false; readonly reason: string } {
  if (bottomDecoded.width !== heldDecoded.width || bottomDecoded.height !== heldDecoded.height) {
    return {
      ok: false,
      reason: `frame dimensions differ (${bottomDecoded.width}x${bottomDecoded.height} vs ${heldDecoded.width}x${heldDecoded.height})`,
    }
  }
  let rectangle: CaptureRectangle
  try {
    rectangle = gridRectangle(bottomDecoded, geometry)
    gridRectangle(heldDecoded, geometry)
  } catch (cause) {
    return { ok: false, reason: messageOf(cause) }
  }
  if (historyRowDigests.size === 0) {
    return { ok: false, reason: "no pre-ED3 history digests to check against" }
  }
  if (historyRowDigests.has(BLANK_ROW)) {
    return { ok: false, reason: "pre-ED3 history digests must not include blank rows" }
  }
  const { left, right } = span ?? solidHorizontalSpan([bottomDecoded, heldDecoded], rectangle)
  if (right <= left) {
    return { ok: false, reason: "empty usable horizontal span" }
  }
  const xStart = rectangle.x + left
  const pixelWidth = right - left
  const cellH = geometry.cell.height
  const gridTop = rectangle.y
  const gridHeight = rectangle.height
  const gridBottom = gridTop + gridHeight
  const maxDy = gridHeight - MIN_REDACT_OWN_ROWS * cellH
  if (maxDy < cellH) {
    return { ok: false, reason: `grid height ${gridHeight} cannot hold ${MIN_REDACT_OWN_ROWS} own rows below ${cellH}px` }
  }

  const bottomNonBlank: boolean[] = []
  // For each non-blank bottom row, record one (line, byteOffset) inside the row whose byte differs from pixel 0
  // so non-matching (dy, row) pairs reject in O(1) before running full scanlinesEqual.
  const bottomProbeLine: number[] = []
  const bottomProbeByte: number[] = []
  const strideB = bottomDecoded.width * 4
  const strideH = heldDecoded.width * 4
  const xBytes = xStart * 4
  const byteWidth = pixelWidth * 4
  for (let row = 0; row < geometry.rows; row++) {
    const rowY = gridTop + row * cellH
    const first = rowY * strideB + xBytes
    let foundLine = -1
    let foundByte = -1
    // Probe from the right/bottom of the row so shared left prefixes (like fixture nonces) reject in O(1).
    for (let line = cellH - 1; line >= 0 && foundLine === -1; line--) {
      const top = (rowY + line) * strideB + xBytes
      for (let at = byteWidth - 1; at >= 0; at--) {
        if (bottomDecoded.rgba[top + at] !== bottomDecoded.rgba[first + (at % 4)]) {
          foundLine = line
          foundByte = at
          break
        }
      }
    }
    bottomNonBlank.push(foundLine !== -1)
    bottomProbeLine.push(foundLine)
    bottomProbeByte.push(foundByte)
  }

  // Rule 1: scan every integer dy in [cellH, maxDy] for >= 5 consecutive non-blank matching own bottom rows.
  const matchingDys: number[] = []
  for (let dy = cellH; dy <= maxDy; dy++) {
    const y0 = gridTop + dy
    const fullRows = Math.floor((gridBottom - y0) / cellH)
    let run = 0
    let matched = false
    for (let row = 0; row < fullRows; row++) {
      if (bottomNonBlank[row]) {
        const pLine = bottomProbeLine[row]!
        const pByte = bottomProbeByte[row]!
        const bVal = bottomDecoded.rgba[(gridTop + row * cellH + pLine) * strideB + xBytes + pByte]
        const hVal = heldDecoded.rgba[(y0 + row * cellH + pLine) * strideH + xBytes + pByte]
        if (
          bVal === hVal &&
          scanlinesEqual(bottomDecoded, gridTop + row * cellH, heldDecoded, y0 + row * cellH, cellH, xStart, pixelWidth)
        ) {
          run++
          if (run >= MIN_REDACT_OWN_ROWS) {
            matched = true
            break
          }
          continue
        }
      }
      run = 0
    }
    if (matched) matchingDys.push(dy)
  }
  if (matchingDys.length !== 1) {
    return {
      ok: false,
      reason: `${matchingDys.length} pixel shifts match at least ${MIN_REDACT_OWN_ROWS} consecutive non-blank own bottom rows`,
    }
  }

  // Rule 2: for that unique dy, require exact match from row 0 down to gridBottom with no gaps and no blank rows.
  const dy = matchingDys[0]!
  const y0 = gridTop + dy
  const fullRows = Math.floor((gridBottom - y0) / cellH)
  const rem = (gridBottom - y0) % cellH
  if (fullRows < MIN_REDACT_OWN_ROWS) {
    return { ok: false, reason: `only ${fullRows} full own rows fit at pixel shift ${dy}` }
  }
  for (let row = 0; row < fullRows; row++) {
    if (!bottomNonBlank[row]) {
      return { ok: false, reason: `own bottom row ${row} is blank at pixel shift ${dy}` }
    }
    if (
      !scanlinesEqual(bottomDecoded, gridTop + row * cellH, heldDecoded, y0 + row * cellH, cellH, xStart, pixelWidth)
    ) {
      return { ok: false, reason: `own bottom row ${row} does not match at pixel shift ${dy}` }
    }
  }
  if (rem > 0) {
    if (fullRows >= geometry.rows || !bottomNonBlank[fullRows]) {
      return { ok: false, reason: `trailing own bottom row ${fullRows} is blank at pixel shift ${dy}` }
    }
    if (
      !scanlinesEqual(bottomDecoded, gridTop + fullRows * cellH, heldDecoded, y0 + fullRows * cellH, rem, xStart, pixelWidth)
    ) {
      return {
        ok: false,
        reason: `trailing ${rem} scanlines of own bottom row ${fullRows} do not match at pixel shift ${dy}`,
      }
    }
  }

  // Rule 3: scan every cellH-tall band at every integer y above y0 for pre-ED3 history hits and non-blank content.
  let bandsAboveChecked = 0
  let nonBlankBandsAbove = 0
  let matchedHistoryRows = 0
  for (let y = gridTop; y <= y0 - cellH; y++) {
    bandsAboveChecked++
    const digest = bandDigest(heldDecoded, y, cellH, xStart, pixelWidth)
    if (digest !== BLANK_ROW) {
      nonBlankBandsAbove++
      if (historyRowDigests.has(digest)) matchedHistoryRows++
    }
  }
  if (matchedHistoryRows > 0) {
    return {
      ok: false,
      reason: `found ${matchedHistoryRows} pre-ED3 history row match(es) above shifted screen at pixel shift ${dy}`,
    }
  }
  if (nonBlankBandsAbove < 1) {
    return {
      ok: false,
      reason: `all ${bandsAboveChecked} bands above shifted screen are blank at pixel shift ${dy}`,
    }
  }
  return {
    ok: true,
    firstOwnRowY: y0,
    summary: {
      shiftPx: dy,
      shiftRows: Math.floor(dy / cellH),
      matchedOwnRows: fullRows,
      bandsAboveChecked,
      nonBlankBandsAbove,
      matchedHistoryRows: 0,
      paintedOver: "rows above ours painted over",
    },
  }
}

/** Crop the settled grid out of a decoded frame and digest it row by row, from those bytes alone. */
export function cropRows(
  decoded: CapturedFrame,
  geometry: HeldViewportGeometry,
): {
  rectangle: CaptureRectangle
  rows: string[]
  digest: string
} {
  const rectangle = gridRectangle(decoded, geometry)
  const { left, right } = solidHorizontalSpan([decoded], rectangle)
  const rows: string[] = []
  const xStart = rectangle.x + left
  const pixelWidth = right - left
  for (let row = 0; row < geometry.rows; row++) {
    rows.push(bandDigest(decoded, rectangle.y + row * geometry.cell.height, geometry.cell.height, xStart, pixelWidth))
  }
  return { rectangle, rows, digest: `sha256:${sha256(rows.join("\n"))}` }
}

/** How many looks a view gets to come to rest, the first two included. */
const SETTLE_CROPS = 6

/** The row digest `cropRows` gives a band of one colour. */
export const BLANK_ROW = "blank"

/**
 * The one shift s > 0 at which every held row r >= s shows bottom row r - s. It needs the full-height control:
 * every bottom row and every held row nonblank and distinct, so the rows the hold reveals are history, never a
 * blank band from a grid that moved down. Only a rigid whole-row move up the history then yields a shift;
 * anything else (sideways, sub-cell, a changed origin, no move at all) yields a reason instead.
 *
 * The bottom view's first row alone may differ: the window's top edge can cut the tips off its letters (Terminal
 * run 53027469470, six pixels). Then at least two other rows have to match exactly.
 */
export function uniqueRowShift(bottom: readonly string[], held: readonly string[]): number | string {
  if (bottom.length !== held.length) return `bottom has ${bottom.length} rows, held has ${held.length}`
  if (bottom.includes(BLANK_ROW)) return `bottom reference row ${bottom.indexOf(BLANK_ROW)} is blank`
  if (held.includes(BLANK_ROW)) return `held row ${held.indexOf(BLANK_ROW)} is blank`
  if (new Set(bottom).size !== bottom.length) return "the bottom reference rows are not all distinct"
  if (new Set(held).size !== held.length) return "the held rows are not all distinct"
  const shifts: number[] = []
  for (let shift = 1; shift < bottom.length; shift++) {
    const below = held.slice(shift + 1)
    const every = below.every((row, index) => row === bottom[index + 1])
    if (every && (held[shift] === bottom[0] || below.length >= 2)) shifts.push(shift)
  }
  if (held.every((row, index) => row === bottom[index])) return "the held crop equals the bottom reference"
  const [only, ...more] = shifts
  if (only === undefined || more.length > 0) return `${shifts.length} whole-row shifts match the bottom reference`
  return only
}

/**
 * One row's held-viewport reader (34645, @cto e1cfff79). Order, inside the row's live trace: bottom reference
 * (a raw crop; for "already-held" a reference this reader took earlier), opening mark, the hold step recorded
 * as owed BEFORE dispatch, two held raw crops, closing mark, `bottom`, the bottom reference again. Raw crops
 * write nothing to the TTY. Restoration runs at most once: the in-line `bottom` discharges it, and otherwise
 * the `finally` returns to the bottom through the route, unless the row was abandoned, when the wall owns it.
 */
export function createHeldViewportReader(options: HeldViewportReaderOptions): {
  read: ReadHeldViewport
  reference: ReadViewportReference
} {
  const now = options.now ?? Date.now
  const references = new Map<string, Cropped>()
  let reads = 0
  /** Set while a view that may show lines this row didn't write hasn't been seen back at the bottom. */
  let viewUnsure = false
  const assertViewKnown = () => {
    if (viewUnsure) {
      throw new Stop("capture-failed", "the view wasn't seen back at the bottom, so no further picture is taken")
    }
  }
  /** One frame in memory. Only `commit` stores or records it (#34529 Piece 68). */
  const takePending = async (
    label: string,
    geometry: HeldViewportGeometry,
    role: ObservationFrame["role"],
    deadline: number,
  ) => {
    if (!options.acquireRaw) {
      throw new Stop("capture-failed", "deferred raw capture is required to keep other lines out of stored pictures")
    }
    let acquired: Awaited<ReturnType<typeof options.acquireRaw>>
    try {
      acquired = await options.acquireRaw(label, deadline, role)
    } catch (cause) {
      throw new Stop(
        /identity or bounds changed/.test(messageOf(cause)) ? "geometry-changed" : "capture-failed",
        messageOf(cause),
      )
    }
    const cut = cropRows(acquired.decoded, geometry)
    let discarded = false
    const discard = () => {
      if (discarded) return
      discarded = true
      acquired.discard?.()
      acquired.decoded.rgba.fill(0)
    }
    return {
      cut,
      decoded: acquired.decoded,
      supportsRedactedCommit: acquired.supportsRedactedCommit === true,
      discard,
      commit: async (): Promise<Cropped> => {
        const { recorded } = await acquired.commit()
        const frame: HeldViewportFrame = {
          ref: recorded.ref,
          capturedAt: recorded.capturedAt,
          regionDigest: cut.digest,
          regionRectangle: cut.rectangle,
          recorded,
        }
        return { frame, rows: cut.rows, geometry: JSON.stringify(geometry), decoded: acquired.decoded }
      },
      commitRedacted: async (redactedDecoded: CapturedFrame, firstOwnRowY: number): Promise<Cropped> => {
        if (acquired.supportsRedactedCommit !== true) {
          throw new Stop("capture-failed", "deferred paint-over commit is not supported by this capture adapter")
        }
        try {
          assertPaintedOverAboveY(redactedDecoded, firstOwnRowY)
          const redactedCut = cropRows(redactedDecoded, geometry)
          const { recorded, decoded: committedDecoded } = await acquired.commit(redactedDecoded)
          assertPaintedOverAboveY(committedDecoded, firstOwnRowY)
          const frame: HeldViewportFrame = {
            ref: recorded.ref,
            capturedAt: recorded.capturedAt,
            regionDigest: redactedCut.digest,
            regionRectangle: redactedCut.rectangle,
            recorded,
          }
          return { frame, rows: redactedCut.rows, geometry: JSON.stringify(geometry) }
        } catch (cause) {
          if (cause instanceof Stop) throw cause
          throw new Stop("capture-failed", `redacted frame commit failed: ${messageOf(cause)}`)
        }
      },
    }
  }
  /** Stores a picture only when its text is one of the views this row already knows. */
  const takeKnown = async (
    label: string,
    geometry: HeldViewportGeometry,
    role: ObservationFrame["role"],
    deadline: number,
    allowed: readonly string[],
  ): Promise<Cropped> => {
    const pending = await takePending(label, geometry, role, deadline)
    if (allowed.includes(pending.cut.digest)) return pending.commit()
    pending.discard()
    viewUnsure = true
    throw new Stop("reference-mismatch", `${label}: the window shows other lines than before (picture not stored)`)
  }
  /** One raw frame through the recorded route, cropped and digested from its own bytes. */
  const takeCrop = async (
    label: string,
    geometry: HeldViewportGeometry,
    role: ObservationFrame["role"],
    deadline: number,
  ): Promise<Cropped> => {
    assertViewKnown()
    let raw: RecordedRawFrame
    let consoleTop: number | undefined
    try {
      if (!options.readConsoleWindow && options.route()?.route === WINDOWS_CONHOST_VIEWPORT_ROUTE) {
        throw new Error("no buffer reading for the console scrollbar")
      }
      const before = options.readConsoleWindow && (await options.readConsoleWindow())
      if (before) {
        if (
          before.left !== 0 ||
          before.top < 0 ||
          before.right + 1 !== geometry.cols ||
          before.bottom - before.top + 1 !== geometry.rows
        ) {
          throw new Error(`console window ${JSON.stringify(before)} does not fit the calibrated grid`)
        }
        consoleTop = before.top
      }
      raw = await options.captureRaw(
        before ? `${label} (console rows ${before.top}-${before.bottom} of ${before.bufferRows})` : label,
        deadline,
        role,
      )
      if (before) {
        const after = await options.readConsoleWindow!()
        if (
          before.left !== after.left ||
          before.right !== after.right ||
          before.top !== after.top ||
          before.bottom !== after.bottom
        ) {
          throw new Error(`console window moved during ${label}`)
        }
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      throw new Stop(/identity or bounds changed/.test(message) ? "geometry-changed" : "capture-failed", message)
    }
    const cut = cropRows(raw.decoded, geometry)
    const frame: HeldViewportFrame = {
      ref: raw.recorded.ref,
      capturedAt: raw.recorded.capturedAt,
      regionDigest: cut.digest,
      regionRectangle: cut.rectangle,
      recorded: raw.recorded,
    }
    return { frame, rows: cut.rows, geometry: JSON.stringify(geometry), consoleTop, decoded: raw.decoded }
  }
  /**
   * The grid as it stands, with no key and no TTY write, recorded as a reference this row's reads can bind to:
   * the bottom before an already-held trigger (@cto e1cfff79 item 1), or an observed reference painted after the
   * row's last bracket (@cto 1154: observed post-bracket references). It claims nothing about where the view is.
   */
  const reference: ReadViewportReference = async (label, readOptions) => {
    const opening = options.mark()
    if (!opening) {
      return { status: "unavailable", reason: "no-trace-scope", detail: "the read ran outside a live row's TTY trace" }
    }
    if (opening.mode === "replay") {
      return { status: "unavailable", reason: "replay", detail: "a replayed row has no live viewport to read" }
    }
    if (opening.abandoned) {
      return {
        status: "unavailable",
        reason: "trace-abandoned",
        detail: "the row was abandoned at its wall before the read",
      }
    }
    const geometry = options.geometry()
    if (!geometry) {
      return { status: "unavailable", reason: "capture-failed", detail: "no calibrated origin is settled for this row" }
    }
    try {
      const allowed = readOptions?.allowedHeldDigests
      const args = [`${label}: reference`, geometry, "control", now() + options.timeoutMs] as const
      const cropped = allowed ? await takeKnown(...args, allowed) : await takeCrop(...args)
      references.set(cropped.frame.ref, cropped)
      return { status: "reference", frame: cropped.frame }
    } catch (error) {
      if (!(error instanceof Stop)) throw error
      return { status: "unavailable", reason: error.reason, detail: error.message }
    }
  }
  const read: ReadHeldViewport = async (hold, label, bottom, readOptions) => {
    const allowedHeldDigests = readOptions?.allowedHeldDigests
    const frames: HeldViewportFrame[] = []
    let restored: "not-held" | "bottom-pressed" | "restore-failed" | "left-to-wall" = "not-held"
    let owesBottom = false
    const deadline = now() + options.timeoutMs
    const route = options.route()
    const unavailable = (reason: HeldViewportUnavailable, detail: string): HeldViewportReading => ({
      status: "unavailable",
      reason,
      detail,
      frames: [...frames],
      restored,
    })
    const inTime = (step: string) => {
      if (now() > deadline) throw new Stop("deadline", `the ${options.timeoutMs}ms read deadline passed before ${step}`)
    }
    const crop = async (
      step: string,
      geometry: HeldViewportGeometry,
      role: ObservationFrame["role"] = "control",
    ): Promise<Cropped> => {
      inTime(step)
      const args = [`${label}: ${step}`, geometry, role, deadline] as const
      const cropped = allowedHeldDigests ? await takeKnown(...args, allowedHeldDigests) : await takeCrop(...args)
      frames.push(cropped.frame)
      return cropped
    }
    const goToBottom = async () => {
      owesBottom = false
      try {
        await route!.press("bottom")
        restored = "bottom-pressed"
      } catch (cause) {
        restored = "restore-failed"
        throw new Stop("route-rejected", messageOf(cause))
      }
    }
    /** Looks until the window equals the bottom from before. Of a guarded read only that equal picture is stored. */
    const seeBottomAgain = async (geometry: HeldViewportGeometry, b0: Cropped): Promise<Cropped> => {
      const known = b0.frame.regionDigest
      for (let n = 1; n <= SETTLE_CROPS; n++) {
        const step = `bottom reference after the hold${n === 1 ? "" : `, look ${n}`}`
        let seen: Cropped
        if (allowedHeldDigests) {
          inTime(step)
          const pending = await takePending(`${label}: ${step}`, geometry, "control", deadline)
          if (pending.cut.digest !== known) {
            pending.discard()
            continue
          }
          seen = await pending.commit()
          frames.push(seen.frame)
          viewUnsure = false
        } else {
          seen = await crop(step, geometry)
        }
        references.set(seen.frame.ref, seen)
        if (seen.frame.regionDigest === known) return seen
      }
      throw new Stop("reference-mismatch", "the bottom did not come back to the reference taken before the hold")
    }
    const opening = options.mark()
    if (!opening) return unavailable("no-trace-scope", "the read ran outside a live row's TTY trace")
    if (opening.mode === "replay") return unavailable("replay", "a replayed row has no live viewport to read")
    if (opening.abandoned) return unavailable("trace-abandoned", "the row was abandoned at its wall before the read")
    if (!route) return unavailable("route-missing", "this source has no viewport route")
    // The caller's trigger already held the view, outside this route's keys: restoration is owed from here, on
    // every exit below, and the route learns of the hold so its own return and the row wall see it too (@cto
    // e1cfff79 item 3; 34680, @cto 1359). Nothing awaits between the opening mark and this adoption.
    const adopted = hold === "already-held" && route.adoptHold !== undefined
    if (hold === "already-held") {
      route.adoptHold?.()
      owesBottom = true
      if (allowedHeldDigests) viewUnsure = true
    }
    try {
      const geometry = options.geometry()
      if (!geometry) throw new Stop("capture-failed", "no calibrated origin is settled for this row")
      if (allowedHeldDigests && !options.acquireRaw) {
        throw new Stop("capture-failed", "deferred raw capture is required to keep other lines out of stored pictures")
      }
      let b0: Cropped
      if (hold === "already-held") {
        const known = bottom ? references.get(bottom.ref) : undefined
        if (!known || known.frame.regionDigest !== bottom?.regionDigest) {
          throw new Stop(
            "no-bound-reference",
            bottom
              ? `bottom reference ${bottom.ref} was not recorded by this row's reader`
              : "an already-held read needs the bottom reference this row recorded before its trigger",
          )
        }
        if (known.geometry !== JSON.stringify(geometry)) {
          throw new Stop("geometry-changed", "the settled grid changed since the bottom reference was taken")
        }
        b0 = known
        frames.push(b0.frame)
      } else {
        b0 = await crop("bottom reference before the hold", geometry)
        references.set(b0.frame.ref, b0)
      }
      const m0 = options.mark()
      if (!m0 || m0.abandoned) throw new Stop("trace-abandoned", "the row was abandoned at its wall")
      if (m0.unsettled > 0) {
        throw new Stop("trace-unsettled", `${m0.unsettled} TTY operation(s) pending at the opening mark`)
      }
      const openedAt = now()
      if (hold !== "already-held") {
        inTime(`the ${hold} step`)
        if (allowedHeldDigests) viewUnsure = true
        // Owed before dispatch: a post can land and its helper still reject (@cto e1cfff79 item 2).
        owesBottom = true
        try {
          await route.press(hold)
        } catch (cause) {
          throw new Stop("route-rejected", cause instanceof Error ? cause.message : String(cause))
        }
      }
      let first: Cropped
      let second: Cropped
      let shift: number | string
      if (allowedHeldDigests !== undefined) {
        const redactReq: RedactedEraseAboveRequest | undefined = readOptions?.redactEraseAbove
        const geometryKey = JSON.stringify(geometry)
        const takeDeferred = (step: string) => {
          inTime(step)
          return takePending(`${label}: ${step}`, geometry, "target", deadline)
        }
        const evaluateRedact = (
          pending1: Awaited<ReturnType<typeof takePending>>,
          pending2: Awaited<ReturnType<typeof takePending>>,
        ):
          | { readonly ok: true; readonly firstOwnRowY: number; readonly summary: RedactedEraseAboveSummary }
          | { readonly ok: false; readonly reason: string } => {
          if (!redactReq) return { ok: false, reason: "redacted erase-above not requested" }
          if (!b0.decoded) return { ok: false, reason: "missing decoded pixels for bottom reference" }
          const initial = references.get(redactReq.initialScreenRef)
          const preHeld0 = references.get(redactReq.preHeldRefs[0])
          const preHeld1 = references.get(redactReq.preHeldRefs[1])
          if (!initial?.decoded || !preHeld0?.decoded || !preHeld1?.decoded) {
            return { ok: false, reason: "missing pre-ED3 reference pixels for history check" }
          }
          if (
            initial.geometry !== geometryKey ||
            preHeld0.geometry !== geometryKey ||
            preHeld1.geometry !== geometryKey
          ) {
            return { ok: false, reason: "pre-ED3 reference grid geometry changed" }
          }
          const rect = gridRectangle(b0.decoded, geometry)
          const span = solidHorizontalSpan(
            [b0.decoded, pending1.decoded, pending2.decoded, initial.decoded, preHeld0.decoded, preHeld1.decoded],
            rect,
          )
          if (span.right <= span.left) {
            return { ok: false, reason: "empty usable horizontal span across held and reference frames" }
          }
          if (
            !scanlinesEqual(
              pending1.decoded,
              rect.y,
              pending2.decoded,
              rect.y,
              rect.height,
              rect.x + span.left,
              span.right - span.left,
            )
          ) {
            return { ok: false, reason: "the two held crops differ in pixel bytes: the view was still moving" }
          }
          const historyDigests = extractHistoryRowDigests(
            [
              { label: "initialScreen", decoded: initial.decoded, rowCount: redactReq.initialHistoryRows },
              { label: "preHeld0", decoded: preHeld0.decoded, rowCount: redactReq.preHeldShift },
              { label: "preHeld1", decoded: preHeld1.decoded, rowCount: redactReq.preHeldShift },
            ],
            geometry,
            span,
          )
          if (typeof historyDigests === "string") {
            return { ok: false, reason: historyDigests }
          }
          return analyzeEraseAboveForeignBlock(b0.decoded, pending2.decoded, geometry, historyDigests, span)
        }

        let firstPending = await takeDeferred("held crop 1")
        let secondPending = await takeDeferred("held crop 2")
        let pendingCommitted = false
        try {
          shift = uniqueRowShift(b0.rows, secondPending.cut.rows)
          const pendingSettled = () => {
            if (firstPending.cut.digest !== secondPending.cut.digest) return false
            if (typeof shift === "number" || secondPending.cut.digest === b0.frame.regionDigest) return true
            if (redactReq !== undefined) return evaluateRedact(firstPending, secondPending).ok
            return false
          }
          for (let n = 3; n <= SETTLE_CROPS && !pendingSettled(); n++) {
            firstPending.discard()
            firstPending = secondPending
            secondPending = await takeDeferred(`held crop ${n}`)
            shift = uniqueRowShift(b0.rows, secondPending.cut.rows)
          }
          const m1 = options.mark()
          if (!m1 || m1.abandoned) throw new Stop("trace-abandoned", "the row was abandoned at its wall")
          if (m1.unsettled > 0) {
            throw new Stop("trace-unsettled", `${m1.unsettled} TTY operation(s) pending at the closing mark`)
          }
          if (m1.started !== m0.started) {
            throw new Stop("trace-moved", `${m1.started - m0.started} TTY operation(s) started inside the bracket`)
          }
          if (firstPending.cut.digest !== secondPending.cut.digest) {
            throw new Stop("no-unique-shift", "the two held crops differ: the view was still moving")
          }
          if (!allowedHeldDigests.includes(secondPending.cut.digest)) {
            if (!redactReq) {
              // Never commit or retain pictures that show an earlier Warp shell block or unexpected lines.
              firstPending.discard()
              secondPending.discard()
              await goToBottom()
              await seeBottomAgain(geometry, b0)
              throw new Stop(
                "no-unique-shift",
                "after CSI 3 J, the wheel showed an earlier Warp block or unexpected lines instead of the screen or pre-ED3 history (picture not stored); open for review",
              )
            }
            if (!firstPending.supportsRedactedCommit || !secondPending.supportsRedactedCommit) {
              firstPending.discard()
              secondPending.discard()
              await goToBottom()
              await seeBottomAgain(geometry, b0)
              throw new Stop(
                "no-unique-shift",
                "after CSI 3 J, the wheel showed an earlier Warp block and deferred paint-over commit is unavailable (picture not stored)",
              )
            }
            const analysis = evaluateRedact(firstPending, secondPending)
            if (!analysis.ok) {
              firstPending.discard()
              secondPending.discard()
              await goToBottom()
              await seeBottomAgain(geometry, b0)
              throw new Stop(
                "no-unique-shift",
                `after CSI 3 J, earlier Warp block did not satisfy erase-above rule: ${analysis.reason} (picture not stored)`,
              )
            }
            let redacted1: CapturedFrame
            let redacted2: CapturedFrame
            try {
              redacted1 = paintOverAboveY(firstPending.decoded, analysis.firstOwnRowY)
              redacted2 = paintOverAboveY(secondPending.decoded, analysis.firstOwnRowY)
            } catch (cause) {
              firstPending.discard()
              secondPending.discard()
              await goToBottom()
              await seeBottomAgain(geometry, b0)
              throw new Stop(
                "capture-failed",
                `failed to paint over rows above our screen in memory: ${messageOf(cause)} (picture not stored)`,
              )
            }
            // Zero unpainted buffers in RAM immediately before returning to bottom or committing painted copies.
            firstPending.discard()
            secondPending.discard()
            const bracket: HeldViewportBracket = {
              id: `${options.featureId}:${label}:${++reads}`,
              started: m0.started,
              openedAt,
              closedAt: now(),
            }
            await goToBottom()
            const b1 = await seeBottomAgain(geometry, b0)
            // Commit ONLY painted-over frames, and ONLY after the bottom has returned.
            first = await firstPending.commitRedacted(redacted1, analysis.firstOwnRowY)
            second = await secondPending.commitRedacted(redacted2, analysis.firstOwnRowY)
            pendingCommitted = true
            if (first.frame.regionDigest !== second.frame.regionDigest) {
              throw new Stop("capture-failed", "the two painted-over held crops differ")
            }
            frames.push(first.frame, second.frame)
            const candidate: HeldViewportCandidate = {
              kind: "held-viewport-candidate",
              featureId: options.featureId,
              label,
              route: route.route,
              hold,
              geometry,
              bracket,
              b0: b0.frame,
              held: [first.frame, second.frame],
              b1: b1.frame,
              shift: analysis.summary.shiftRows,
              redactedEraseAbove: analysis.summary,
              qualified: false,
            }
            return { status: "candidate", candidate }
          }
          first = await firstPending.commit()
          second = await secondPending.commit()
          pendingCommitted = true
          frames.push(first.frame, second.frame)
        } finally {
          if (!pendingCommitted) {
            firstPending.discard()
            secondPending.discard()
          }
        }
      } else {
        first = await crop("held crop 1", geometry, "target")
        second = await crop("held crop 2", geometry, "target")
        shift = uniqueRowShift(b0.rows, second.rows)
        // A Mac app shows its scroll bar over the text while it scrolls and fades it out again (cmux run 53027082485).
        // Two equal crops are still needed; a view that is simply the bottom is settled at once.
        const settled = () =>
          first.frame.regionDigest === second.frame.regionDigest &&
          (typeof shift === "number" || second.frame.regionDigest === b0.frame.regionDigest)
        for (let n = 3; n <= SETTLE_CROPS && !settled(); n++) {
          first = second
          second = await crop(`held crop ${n}`, geometry, "target")
          shift = uniqueRowShift(b0.rows, second.rows)
        }
        const m1 = options.mark()
        if (!m1 || m1.abandoned) throw new Stop("trace-abandoned", "the row was abandoned at its wall")
        if (m1.unsettled > 0) {
          throw new Stop("trace-unsettled", `${m1.unsettled} TTY operation(s) pending at the closing mark`)
        }
        if (m1.started !== m0.started) {
          throw new Stop("trace-moved", `${m1.started - m0.started} TTY operation(s) started inside the bracket`)
        }
      }
      const bracket: HeldViewportBracket = {
        id: `${options.featureId}:${label}:${++reads}`,
        started: m0.started,
        openedAt,
        closedAt: now(),
      }
      if (first.frame.regionDigest !== second.frame.regionDigest) {
        throw new Stop("no-unique-shift", "the two held crops differ: the view was still moving")
      }
      // Back to the bottom before judging the shift, so every path below has restored exactly once.
      await goToBottom()
      // Two unchanged targets can decide a negative on OSC 720 and held output.
      // On conhost those also need a verified bottom after the hold.
      // A guarded read confirms its return even when the view never moved, before anything else is recorded.
      if (typeof shift === "string" && !options.readConsoleWindow && !allowedHeldDigests) {
        throw new Stop("no-unique-shift", shift)
      }
      const b1 = await seeBottomAgain(geometry, b0)
      if (b0.consoleTop !== undefined) {
        // Every window had the same calibrated height, so the two edges move together.
        const expected = b0.consoleTop - (typeof shift === "number" ? shift : 0)
        if (first.consoleTop !== expected || second.consoleTop !== expected || b1.consoleTop !== b0.consoleTop) {
          throw new Stop(
            "reference-mismatch",
            `console tops ${b0.consoleTop},${first.consoleTop},${second.consoleTop},${b1.consoleTop} disagree with shift ${shift}`,
          )
        }
      }
      if (typeof shift === "string") throw new Stop("no-unique-shift", shift)
      if (!allowedHeldDigests) {
        references.set(first.frame.ref, first)
        references.set(second.frame.ref, second)
      }
      const candidate: HeldViewportCandidate = {
        kind: "held-viewport-candidate",
        featureId: options.featureId,
        label,
        route: route.route,
        hold,
        geometry,
        bracket,
        b0: b0.frame,
        held: [first.frame, second.frame],
        b1: b1.frame,
        shift,
        qualified: false,
      }
      return { status: "candidate", candidate }
    } catch (error) {
      // Every exit that still owes the bottom returns it here, once, unless the wall owns it.
      let restoreError: unknown
      if (owesBottom) {
        owesBottom = false
        if (options.mark()?.abandoned) restored = "left-to-wall"
        else {
          try {
            // The route's return knows every key hold and an adopted one; a route that could not adopt this
            // already-held view would answer not-held, so the bottom is pressed directly instead.
            restored =
              route.returnToBottom && (hold !== "already-held" || adopted)
                ? await route.returnToBottom()
                : await pressBottom(route)
          } catch (cause) {
            restored = "restore-failed"
            restoreError = cause
          }
        }
      }
      if (error instanceof Stop) {
        const also =
          restoreError === undefined ? "" : `; returning to the bottom also failed: ${messageOf(restoreError)}`
        return unavailable(error.reason, `${error.message}${also}`)
      }
      // Not a named stop (a projection bug): the run sees it, with any failed return named beside it.
      if (restoreError === undefined) throw error
      throw new Error(`${messageOf(error)}; returning to the bottom also failed: ${messageOf(restoreError)}`, {
        cause: error,
      })
    }
  }
  return { read, reference }
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

async function pressBottom(route: ViewportScroll): Promise<"bottom-pressed"> {
  await route.press("bottom")
  return "bottom-pressed"
}
