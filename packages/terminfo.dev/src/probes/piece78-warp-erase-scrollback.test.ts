/**
 * @failure Warp `erase.screen.scrollback` (#34529 Piece 78) fails to decide YES when an earlier Warp block
 *   scrolls above our uniquely shifted screen (whole-cell or sub-cell) with zero pre-ED3 history hits, OR
 *   decides YES when any Option A / Rule 2 condition is violated, OR leaks any unpainted foreign pixel,
 *   foreign row digest, or foreign text into `$OUT` or `run.json`, OR alters the other four Warp wheel rows.
 * @level l1
 * @consumer `analyzeEraseAboveForeignBlock`, `extractHistoryRowDigests`, `paintOverAboveY`,
 *   `assertPaintedOverAboveY`, `createHeldViewportReader`, `heldEraseScrollback`, `runProbeBatch`,
 *   `retain`, `encodeRgbaPng`, `decodePngBytes`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  WARP_WHEEL_VIEWPORT_ROUTE,
  type HeldViewportFrame,
  type InputFixture,
  type ObservationFrame,
  type ReadHeldViewportOptions,
  type RedactedEraseAboveSummary,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { heldEraseScrollback } from "../../../probe-defs/src/held-viewport-rows.ts"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { retain, type CapturedFrame } from "../capture-core.ts"
import { viewportScrollRoute } from "../darwin-input.ts"
import {
  BLANK_ROW,
  ERASE_ABOVE_COMPARISON,
  PAINT_OVER_RGBA,
  analyzeEraseAboveForeignBlock,
  assertPaintedOverAboveY,
  createHeldViewportReader,
  cropRows,
  extractHistoryRowDigests,
  paintOverAboveY,
  type HeldViewportGeometry,
  type StagedRedactedFrame,
} from "../held-viewport.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { hostedViewportKeys, viewportWheelInput } from "../owned-terminal.ts"
import { decodePngBytes, encodeRgbaPng } from "../png-decode.ts"
import { currentTTYTraceMark } from "../tty.ts"
import ownSample from "./piece78-warp-53051237351-own-sample.json"
import { runProbeBatch } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const RUN_ID = "78787878787878787878787878787878"
const WARP_VERSION = "v0.2026.12.09.08.19.stable_01"
const FOREIGN_SECRET = "INVENTED-FOREIGN-SECRET-BLOCK-98765"
const originalWrite = process.stdout.write
const tempDirs: string[] = []

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** Reconstruct real Warp own-row frames from stored run 53051237351 (own rows ONLY; foreign rows are invented). */
function loadRealWarpOwnSample() {
  const geometry: HeldViewportGeometry = {
    origin: ownSample.origin,
    cell: ownSample.cell,
    cols: ownSample.cols,
    rows: ownSample.rows,
    excludeRightCols: ownSample.excludeRightCols,
    window: "darwin window 31",
  }
  const bottomStrip = inflateSync(Buffer.from(ownSample.ownBottomStripZlibBase64, "base64"))
  const histStrip = inflateSync(Buffer.from(ownSample.ownHistoryTop3StripZlibBase64, "base64"))
  const makeBlankFrame = (): CapturedFrame => {
    const rgba = new Uint8Array(ownSample.width * ownSample.height * 4)
    const [r, g, b, a] = ownSample.bgRgba
    for (let i = 0; i < ownSample.width * ownSample.height; i++) {
      rgba[i * 4] = r!
      rgba[i * 4 + 1] = g!
      rgba[i * 4 + 2] = b!
      rgba[i * 4 + 3] = a!
    }
    return { width: ownSample.width, height: ownSample.height, rgba }
  }
  const blitStrip = (frame: CapturedFrame, strip: Uint8Array, destY: number, stripHeight: number) => {
    const ox = ownSample.origin.x
    const sw = ownSample.stripWidth
    for (let y = 0; y < stripHeight; y++) {
      const dstY = destY + y
      if (dstY < 0 || dstY >= frame.height) continue
      const dstOff = (dstY * frame.width + ox) * 4
      frame.rgba.set(strip.subarray(y * sw * 4, (y + 1) * sw * 4), dstOff)
    }
  }
  const bottomFrame = makeBlankFrame()
  blitStrip(bottomFrame, bottomStrip, ownSample.origin.y, ownSample.rows * ownSample.cell.height)

  const preHeldFrame = makeBlankFrame()
  blitStrip(preHeldFrame, histStrip, ownSample.origin.y, 3 * ownSample.cell.height)
  blitStrip(preHeldFrame, bottomStrip, ownSample.origin.y + 3 * ownSample.cell.height, (ownSample.rows - 3) * ownSample.cell.height)

  const buildShiftedWithInventedForeign = (
    dy: number,
    options: {
      readonly blankAbove?: boolean
      readonly drawJumpButton?: boolean
      readonly copyHistoryRowAtY?: { readonly histRow: number; readonly y: number }
    } = {},
  ): CapturedFrame => {
    const frame = makeBlankFrame()
    const oy = ownSample.origin.y
    const gridH = ownSample.rows * ownSample.cell.height
    const y0 = oy + dy
    // Copy our own bottom rows shifted down by dy, clipped at gridBottom.
    const ownHeight = Math.max(0, gridH - dy)
    blitStrip(frame, bottomStrip, y0, ownHeight)
    // Paint invented synthetic foreign rows strictly above y0 (never copied from any real run).
    if (!options.blankAbove) {
      for (let y = oy; y < y0; y++) {
        const band = Math.floor((y - oy) / ownSample.cell.height)
        for (let x = ownSample.origin.x + 4; x < ownSample.origin.x + 140; x++) {
          if (((x + y + band * 7) % 5) === 0) {
            const p = (y * frame.width + x) * 4
            frame.rgba[p] = (140 + band * 23) & 0xff
            frame.rgba[p + 1] = (90 + (y - oy) * 3) & 0xff
            frame.rgba[p + 2] = 210
            frame.rgba[p + 3] = 255
          }
        }
      }
    }
    if (options.copyHistoryRowAtY) {
      const { histRow, y } = options.copyHistoryRowAtY
      const ch = ownSample.cell.height
      const sw = ownSample.stripWidth
      const usableW = (ownSample.cols - ownSample.excludeRightCols) * ownSample.cell.width
      // Clear the full usable band width back to background before blitting our real pre-ED3 history row.
      for (let py = y; py < y + ch; py++) {
        for (let px = ownSample.origin.x; px < ownSample.origin.x + usableW; px++) {
          frame.rgba.set(ownSample.bgRgba, (py * frame.width + px) * 4)
        }
      }
      const rowSlice = histStrip.subarray(histRow * ch * sw * 4, (histRow + 1) * ch * sw * 4)
      blitStrip(frame, rowSlice, y, ch)
    }
    // Optionally paint Warp's floating ↓ button inside excludeRightCols.
    if (options.drawJumpButton) {
      const btnXStart = ownSample.origin.x + (ownSample.cols - 3) * ownSample.cell.width
      const btnYStart = ownSample.origin.y + (ownSample.rows - 2) * ownSample.cell.height
      for (let y = btnYStart; y < btnYStart + 24; y++) {
        for (let x = btnXStart; x < btnXStart + 20; x++) {
          const p = (y * frame.width + x) * 4
          frame.rgba[p] = 240
          frame.rgba[p + 1] = 240
          frame.rgba[p + 2] = 250
          frame.rgba[p + 3] = 255
        }
      }
    }
    return frame
  }

  const historyDigests = extractHistoryRowDigests(
    { label: "preHeld", decoded: preHeldFrame, rowCount: 3 },
    [],
    geometry,
  )
  if (typeof historyDigests === "string") throw new Error(historyDigests)

  return { geometry, bottomFrame, preHeldFrame, bottomStrip, histStrip, historyDigests, buildShiftedWithInventedForeign }
}

describe("Piece 78 unit checks on run 53051237351 real own-row sample (invented foreign rows)", () => {
  it("matches the exact stored run 53051237351 own-row digest and accepts whole-cell (dy=48) and sub-cell (dy=51, 44) shifts while painting over everything above y0", () => {
    const sample = loadRealWarpOwnSample()
    expect(cropRows(sample.bottomFrame, sample.geometry).digest).toBe(
      "sha256:8407ef440b930b10b1c4ee21f348935d633484d4099114fced21aa9971606b2f",
    )

    // Whole-cell shift dy = 48 (3 rows) with Warp ↓ jump button inside excludeRightCols.
    const wholeHeld = sample.buildShiftedWithInventedForeign(48, { drawJumpButton: true })
    const whole = analyzeEraseAboveForeignBlock(sample.bottomFrame, wholeHeld, sample.geometry, sample.historyDigests)
    expect(whole.ok, whole.ok ? undefined : whole.reason).toBe(true)
    if (!whole.ok) return
    expect(whole.firstOwnRowY).toBe(46 + 48)
    expect(whole.summary).toMatchObject({
      shiftPx: 48,
      shiftRows: 3,
      matchedOwnRows: 36,
      bandsAboveChecked: 33,
      matchedHistoryRows: 0,
      comparison: ERASE_ABOVE_COMPARISON,
      paintedOver: "rows above ours painted over",
    })
    expect(whole.summary.nonBlankBandsAbove).toBeGreaterThan(0)

    // Sub-cell shifts dy = 51 and dy = 44 (Warp top-clamp) both decide YES and verify trailing partial scanlines.
    for (const [dy, expectedRows, expectedMatched, expectedBands] of [
      [51, 3, 35, 36],
      [44, 2, 36, 29],
    ] as const) {
      const subHeld = sample.buildShiftedWithInventedForeign(dy, { drawJumpButton: true })
      const res = analyzeEraseAboveForeignBlock(sample.bottomFrame, subHeld, sample.geometry, sample.historyDigests)
      expect(res.ok, res.ok ? undefined : res.reason).toBe(true)
      if (!res.ok) return
      expect(res.firstOwnRowY).toBe(46 + dy)
      expect(res.summary).toMatchObject({
        shiftPx: dy,
        shiftRows: expectedRows,
        matchedOwnRows: expectedMatched,
        bandsAboveChecked: expectedBands,
        matchedHistoryRows: 0,
        comparison: ERASE_ABOVE_COMPARISON,
        paintedOver: "rows above ours painted over",
      })
      const painted = paintOverAboveY(subHeld, res.firstOwnRowY)
      assertPaintedOverAboveY(painted, res.firstOwnRowY)
      // Own rows at y >= y0 are preserved byte-for-byte.
      const ownOff = res.firstOwnRowY * painted.width * 4
      expect(Buffer.compare(painted.rgba.subarray(ownOff), subHeld.rgba.subarray(ownOff))).toBe(0)
      // Tampering a single pixel above y0 fails assertPaintedOverAboveY loudly.
      painted.rgba[(res.firstOwnRowY - 1) * painted.width * 4] = 99
      expect(() => assertPaintedOverAboveY(painted, res.firstOwnRowY)).toThrow(/not painted over/)
    }
  })

  it("stays Open (ok: false) when each Option A / Rule 2 condition is removed one by one", () => {
    const sample = loadRealWarpOwnSample()
    const { geometry, bottomFrame, historyDigests } = sample
    const ch = geometry.cell.height
    const oy = geometry.origin.y
    const ox = geometry.origin.x

    // 1. Shift < 1 full row (dy = 10 < 16).
    const smallShift = sample.buildShiftedWithInventedForeign(10)
    expect(analyzeEraseAboveForeignBlock(bottomFrame, smallShift, geometry, historyDigests).ok).toBe(false)

    // 2. Ambiguous dy: two different pixel shifts both fit >= 5 consecutive own bottom rows.
    const dupBottom: CapturedFrame = {
      width: bottomFrame.width,
      height: bottomFrame.height,
      rgba: new Uint8Array(bottomFrame.rgba),
    }
    // Duplicate bottom rows 0..4 into bottom rows 10..14 so dy = 48 AND dy = 48 + 10*16 both match >= 5 consecutive rows.
    const ambiguousHeld = sample.buildShiftedWithInventedForeign(48)
    for (let r = 0; r < 5; r++) {
      for (let line = 0; line < ch; line++) {
        const src = ((oy + r * ch + line) * dupBottom.width + ox) * 4
        const dst = ((oy + (r + 10) * ch + line) * dupBottom.width + ox) * 4
        dupBottom.rgba.set(dupBottom.rgba.subarray(src, src + 72 * 4), dst)
        const dstHeld = ((oy + 48 + (r + 10) * ch + line) * ambiguousHeld.width + ox) * 4
        ambiguousHeld.rgba.set(dupBottom.rgba.subarray(src, src + 72 * 4), dstHeld)
      }
    }
    const ambRes = analyzeEraseAboveForeignBlock(dupBottom, ambiguousHeld, geometry, historyDigests)
    expect(ambRes.ok).toBe(false)
    if (!ambRes.ok) expect(ambRes.reason).toContain("2 pixel shifts")

    // 3. Fewer than 5 own rows fit (dy = 35 * 16 leaves only 4 own rows).
    const tooFew = sample.buildShiftedWithInventedForeign(35 * ch)
    expect(analyzeEraseAboveForeignBlock(bottomFrame, tooFew, geometry, historyDigests).ok).toBe(false)

    // 4. First screen row (row 0) mismatched by 1 pixel while rows 1..35 still match.
    const missingRow0 = sample.buildShiftedWithInventedForeign(48)
    missingRow0.rgba[((oy + 48 + 4) * missingRow0.width + ox + 10) * 4] ^= 0x55
    const row0Res = analyzeEraseAboveForeignBlock(bottomFrame, missingRow0, geometry, historyDigests)
    expect(row0Res.ok).toBe(false)
    if (!row0Res.ok) expect(row0Res.reason).toContain("row 0 does not match")

    // 5. Gap in middle of own screen (row 6 altered by 1 pixel).
    const midGap = sample.buildShiftedWithInventedForeign(48)
    midGap.rgba[((oy + 48 + 6 * ch + 4) * midGap.width + ox + 10) * 4] ^= 0x55
    const gapRes = analyzeEraseAboveForeignBlock(bottomFrame, midGap, geometry, historyDigests)
    expect(gapRes.ok).toBe(false)
    if (!gapRes.ok) expect(gapRes.reason).toContain("row 6 does not match")

    // 6. Trailing partial bottom scanlines mismatch on sub-cell shift (dy = 51, 13 trailing scanlines).
    const subGap = sample.buildShiftedWithInventedForeign(51)
    subGap.rgba[((oy + 51 + 35 * ch + 6) * subGap.width + ox + 10) * 4] ^= 0x55
    const subGapRes = analyzeEraseAboveForeignBlock(bottomFrame, subGap, geometry, historyDigests)
    expect(subGapRes.ok).toBe(false)
    if (!subGapRes.ok) expect(subGapRes.reason).toContain("trailing 13 scanlines")

    // 7. One own bottom row is blank.
    const blankOwnBottom: CapturedFrame = {
      width: bottomFrame.width,
      height: bottomFrame.height,
      rgba: new Uint8Array(bottomFrame.rgba),
    }
    const blankOwnHeld = sample.buildShiftedWithInventedForeign(48)
    for (let line = 0; line < ch; line++) {
      for (let x = ox; x < ox + 72; x++) {
        const pb = ((oy + 2 * ch + line) * blankOwnBottom.width + x) * 4
        const ph = ((oy + 48 + 2 * ch + line) * blankOwnHeld.width + x) * 4
        blankOwnBottom.rgba.set(ownSample.bgRgba, pb)
        blankOwnHeld.rgba.set(ownSample.bgRgba, ph)
      }
    }
    const blankRowRes = analyzeEraseAboveForeignBlock(blankOwnBottom, blankOwnHeld, geometry, historyDigests)
    expect(blankRowRes.ok).toBe(false)
    if (!blankRowRes.ok) expect(blankRowRes.reason).toContain("row 2 is blank")

    // 8. All bands above y0 are blank (solid background only).
    const allBlank = sample.buildShiftedWithInventedForeign(48, { blankAbove: true })
    const blankAboveRes = analyzeEraseAboveForeignBlock(bottomFrame, allBlank, geometry, historyDigests)
    expect(blankAboveRes.ok).toBe(false)
    if (!blankAboveRes.ok) expect(blankAboveRes.reason).toContain("are blank")

    // 9. Single pre-ED3 history row (436c-s009) above y0 at whole-cell offset.
    const histWhole = sample.buildShiftedWithInventedForeign(48, { copyHistoryRowAtY: { histRow: 2, y: oy + 16 } })
    const histWholeRes = analyzeEraseAboveForeignBlock(bottomFrame, histWhole, geometry, historyDigests)
    expect(histWholeRes.ok).toBe(false)
    if (!histWholeRes.ok) expect(histWholeRes.reason).toContain("pre-ED3 history row match")

    // 10. Single pre-ED3 history row (436c-s009) above y0 at SUB-CELL offset (y = oy + 7).
    const histSub = sample.buildShiftedWithInventedForeign(51, { copyHistoryRowAtY: { histRow: 2, y: oy + 7 } })
    const histSubRes = analyzeEraseAboveForeignBlock(bottomFrame, histSub, geometry, historyDigests)
    expect(histSubRes.ok).toBe(false)
    if (!histSubRes.ok) expect(histSubRes.reason).toContain("pre-ED3 history row match")

    // 11. Empty or blank-containing history digest set fails closed.
    const cleanHeld = sample.buildShiftedWithInventedForeign(48)
    expect(analyzeEraseAboveForeignBlock(bottomFrame, cleanHeld, geometry, new Set()).ok).toBe(false)
    expect(analyzeEraseAboveForeignBlock(bottomFrame, cleanHeld, geometry, new Set([BLANK_ROW])).ok).toBe(false)

    // 12. Piece 78b: initialScreen top rows must be all distinct; two equal rows fail extractHistoryRowDigests.
    const dupInitial: CapturedFrame = {
      width: bottomFrame.width,
      height: bottomFrame.height,
      rgba: new Uint8Array(bottomFrame.rgba),
    }
    for (let line = 0; line < ch; line++) {
      const src = ((oy + 0 * ch + line) * dupInitial.width + ox) * 4
      const dst = ((oy + 1 * ch + line) * dupInitial.width + ox) * 4
      dupInitial.rgba.set(dupInitial.rgba.subarray(src, src + 72 * 4), dst)
    }
    const dupHist = extractHistoryRowDigests({ label: "initialScreen", decoded: dupInitial, rowCount: 10 }, [], geometry)
    expect(typeof dupHist).toBe("string")
    expect(String(dupHist)).toContain("expected 10 distinct non-blank history rows, got 9")
  })
})

interface Piece78SimOptions {
  readonly ed3Mode?: "earlier-shell-block" | "erases" | "keeps"
  readonly postEd3ShiftPx?: number
  readonly allBlankAbove?: boolean
  readonly injectHistoryAboveAtY?: number
  readonly gapAtOwnRow?: number
  readonly differentHeldLooks?: boolean
  readonly changeScreenAfterEd3?: boolean
  readonly noHistory?: boolean
  readonly lateReturnLooks?: number
  readonly dropCursorReplyAt?: "prepare" | "beforeControl" | "afterEd3"
  readonly supportsRedactedCommit?: boolean
  readonly brokenPaintOverCommit?: boolean
  /** Piece 78b: duplicate two of the top 10 initialScreen rows so initialScreen has <10 distinct rows. */
  readonly duplicateInitialRows?: boolean
  /** Piece 78b: inject 1 foreign row on top of the pre-ED3 control held view. */
  readonly preEd3ForeignTopRow?: boolean
  /** Piece 78b: fail the second writeRedacted call (after write 1 wrote its PNG to disk). */
  readonly failSecondRedactedWrite?: boolean
  /** Piece 78b: pre-create the painted PNG path before write 1 so rollback must leave pre-existing files alone. */
  readonly preExistRedactedFile?: boolean
  /** Piece 78b: throw on the second post-ED3 acquireRaw call to verify frame 1's buffer is zeroed. */
  readonly throwOnSecondPostEd3Acquire?: boolean
  /** Piece 78b: return a too-short frame on post-ED3 acquireRaw so cropRows throws and zeroes the buffer. */
  readonly shortCropOnPostEd3Acquire?: boolean
}

function createPiece78DiskHarness(opts: Piece78SimOptions = {}) {
  const outDir = mkdtempSync(join(tmpdir(), "piece78-out-"))
  tempDirs.push(outDir)

  const rows = 16
  const cols = 32
  const cellWidth = 8
  const cellHeight = 16
  const originX = 16
  const originY = 40
  const frameWidth = originX + cols * cellWidth + 24
  const frameHeight = originY + rows * cellHeight + 8
  const excludeRightCols = Math.min(Math.max(0, cols - 12), Math.ceil(32 / cellWidth))
  const linesPerNotch = 3
  const ed3Mode = opts.ed3Mode ?? "earlier-shell-block"
  const postEd3ShiftPx = opts.postEd3ShiftPx ?? 48
  const supportsRedactedCommit = opts.supportsRedactedCommit ?? true

  let primaryScreen: string[] = Array.from({ length: rows }, () => "")
  let primaryHistory: string[] = []
  let savedPreEd3History: string[] = []
  let altScreen: string[] = Array.from({ length: rows }, () => "")
  let onAltScreen = false
  let cursorRow = 0
  let scrollShift = 0
  let ed3ErasedIntoShellBlock = false
  let mode1007 = true
  let clock = 10_000
  let cursorQueriesSeen = 0
  let postEd3HeldLookCount = 0
  let lateLooksLeft: number | undefined
  let redactedWriteCount = 0
  let firstWrittenRedactedPath: string | undefined
  const trackedPendingBuffers: Array<{ label: string; rgba: Uint8Array }> = []

  const foreignLines = Array.from({ length: 10 }, (_, i) => `${FOREIGN_SECRET}-${i}`)
  const retainedArtifacts: Array<{ path: string; sha256: string }> = []
  const unpaintedForeignPngDigests = new Set<string>()
  const unpaintedForeignPixelDigests = new Set<string>()
  const unpaintedForeignRowDigests = new Set<string>()
  let unpaintedForeignLookCount = 0
  const seenReadOptions: Array<{ featureId: string; options: ReadHeldViewportOptions | undefined }> = []

  const geometry: HeldViewportGeometry = {
    origin: { x: originX, y: originY },
    cell: { width: cellWidth, height: cellHeight },
    cols,
    rows,
    excludeRightCols,
    window: "darwin window 31",
  }

  /** Render one text line into an RGBA row buffer at arbitrary pixel y. */
  const paintLine = (rgba: Uint8Array, text: string, baseY: number) => {
    if (text.length === 0) return
    const digest = createHash("sha256").update(text, "utf8").digest()
    for (let c = 0; c < Math.min(text.length, cols - excludeRightCols); c++) {
      const ch = text.charCodeAt(c)
      const baseX = originX + c * cellWidth
      for (let dy = 2; dy < cellHeight - 2; dy++) {
        const py = baseY + dy
        if (py < 0 || py >= frameHeight) continue
        for (let dx = 1; dx < cellWidth - 1; dx++) {
          const px = (py * frameWidth + (baseX + dx)) * 4
          rgba[px] = (ch * 7 + digest[c % digest.length]!) & 0xff
          rgba[px + 1] = (ch * 13 + dy * 17) & 0xff
          rgba[px + 2] = (ch * 29 + dx * 31) & 0xff
          rgba[px + 3] = 255
        }
      }
    }
  }

  const renderFrame = (): { decoded: CapturedFrame; isForeignPostEd3: boolean } => {
    if (lateLooksLeft !== undefined && lateLooksLeft-- <= 0) scrollShift = 0
    const rgba = new Uint8Array(frameWidth * frameHeight * 4)
    for (let i = 0; i < frameWidth * frameHeight; i++) {
      rgba[i * 4] = 16
      rgba[i * 4 + 1] = 18
      rgba[i * 4 + 2] = 24
      rgba[i * 4 + 3] = 255
    }
    const isForeignPostEd3 = !onAltScreen && ed3ErasedIntoShellBlock && scrollShift > 0
    if (isForeignPostEd3) {
      postEd3HeldLookCount++
      const dy = postEd3ShiftPx
      const y0 = originY + dy
      // Draw own primary screen shifted down by dy (clipped at gridBottom).
      for (let r = 0; r < rows; r++) {
        const rowY = y0 + r * cellHeight
        if (rowY >= originY + rows * cellHeight) break
        paintLine(rgba, primaryScreen[r] ?? "", rowY)
      }
      // Clip anything below gridBottom back to background so partial trailing row matches exact gridBottom.
      const gridBottom = originY + rows * cellHeight
      for (let y = gridBottom; y < frameHeight; y++) {
        for (let x = 0; x < frameWidth; x++) {
          const p = (y * frameWidth + x) * 4
          rgba[p] = 16
          rgba[p + 1] = 18
          rgba[p + 2] = 24
          rgba[p + 3] = 255
        }
      }
      // Draw invented foreign rows strictly above y0 (unless testing blank above).
      if (!opts.allBlankAbove) {
        for (let idx = 0; idx < Math.ceil(dy / cellHeight); idx++) {
          const fy = y0 - (idx + 1) * cellHeight
          if (fy >= originY - cellHeight) {
            paintLine(rgba, foreignLines[foreignLines.length - 1 - idx]!, fy)
          }
        }
        // Clip anything above originY cleanly into a titlebar strip.
        for (let y = 0; y < originY; y++) {
          for (let x = 0; x < frameWidth; x++) {
            const p = (y * frameWidth + x) * 4
            rgba[p] = 22
            rgba[p + 1] = 24
            rgba[p + 2] = 30
            rgba[p + 3] = 255
          }
        }
      }
      if (opts.injectHistoryAboveAtY !== undefined && savedPreEd3History.length > 0) {
        // Clear the 16px band at injectHistoryAboveAtY and paint one of our real pre-ED3 history lines!
        const iy = opts.injectHistoryAboveAtY
        for (let y = iy; y < iy + cellHeight; y++) {
          for (let x = originX; x < originX + (cols - excludeRightCols) * cellWidth; x++) {
            const p = (y * frameWidth + x) * 4
            rgba[p] = 16
            rgba[p + 1] = 18
            rgba[p + 2] = 24
            rgba[p + 3] = 255
          }
        }
        paintLine(rgba, savedPreEd3History.at(-1)!, iy)
      }
      if (opts.gapAtOwnRow !== undefined) {
        const gy = y0 + opts.gapAtOwnRow * cellHeight + 4
        rgba[(gy * frameWidth + originX + 10) * 4] ^= 0x77
      }
      if (opts.differentHeldLooks) {
        // Mutate a pixel inside own rows every look so consecutive looks never agree.
        const py = y0 + 2 * cellHeight + 4
        rgba[(py * frameWidth + originX + 12) * 4] = (postEd3HeldLookCount * 53) & 0xff
      }
    } else {
      const lines = onAltScreen
        ? altScreen
        : (() => {
            const all = [...primaryHistory, ...primaryScreen]
            const end = all.length - scrollShift
            const start = Math.max(0, end - rows)
            const slice = all.slice(start, end)
            if (opts.duplicateInitialRows && primaryHistory.length === 0 && slice.length >= 2) {
              slice[1] = slice[0]!
            }
            if (opts.preEd3ForeignTopRow && !ed3ErasedIntoShellBlock && scrollShift > 0) {
              slice[0] = `${FOREIGN_SECRET}-PRE-ED3`
            }
            return slice
          })()
      for (let r = 0; r < rows; r++) {
        paintLine(rgba, lines[r] ?? "", originY + r * cellHeight)
      }
    }
    // Warp's floating ↓ button inside excludeRightCols whenever scrolled up.
    if (scrollShift > 0) {
      for (let r = rows - 2; r < rows; r++) {
        for (let c = cols - 3; c < cols; c++) {
          const px = ((originY + r * cellHeight + 6) * frameWidth + (originX + c * cellWidth + 3)) * 4
          rgba[px] = 240
          rgba[px + 1] = 240
          rgba[px + 2] = 250
        }
      }
    }
    const decoded: CapturedFrame = { rgba, width: frameWidth, height: frameHeight }
    if ((isForeignPostEd3 && !opts.allBlankAbove) || (opts.preEd3ForeignTopRow && !ed3ErasedIntoShellBlock && scrollShift > 0)) {
      unpaintedForeignLookCount++
      const rawPng = encodeRgbaPng(decoded)
      unpaintedForeignPngDigests.add(createHash("sha256").update(rawPng).digest("hex"))
      unpaintedForeignPixelDigests.add(createHash("sha256").update(decoded.rgba).digest("hex"))
      const cut = cropRows(decoded, geometry)
      if (opts.preEd3ForeignTopRow && !ed3ErasedIntoShellBlock && scrollShift > 0) {
        if (cut.rows[0] !== BLANK_ROW) unpaintedForeignRowDigests.add(cut.rows[0]!)
      } else {
        const injectedRow =
          opts.injectHistoryAboveAtY !== undefined && (opts.injectHistoryAboveAtY - originY) % cellHeight === 0
            ? (opts.injectHistoryAboveAtY - originY) / cellHeight
            : -1
        for (let r = 0; r < Math.floor(postEd3ShiftPx / cellHeight); r++) {
          if (r === injectedRow) continue
          const d = cut.rows[r]!
          if (d !== BLANK_ROW) unpaintedForeignRowDigests.add(d)
        }
      }
    }
    return { decoded, isForeignPostEd3 }
  }

  const feed = (chunk: string) => {
    let i = 0
    while (i < chunk.length) {
      if (chunk.startsWith("\x1b[", i)) {
        const match = /^\x1b\[([?0-9;]*)(\$?)([A-Za-z])/.exec(chunk.slice(i))
        if (match) {
          const [whole, params, inter, final] = match
          if (inter === "$" && final === "p" && params === "?1007") {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[?1007;${mode1007 ? 1 : 2}$y`)))
          } else if (final === "h" && params === "?1007") {
            mode1007 = true
          } else if (final === "l" && params === "?1007") {
            mode1007 = false
          } else if (final === "h" && params === "?1049") {
            onAltScreen = true
            altScreen = Array.from({ length: rows }, () => "")
            cursorRow = 0
          } else if (final === "l" && params === "?1049") {
            onAltScreen = false
            cursorRow = rows - 1
          } else if (final === "J" && params === "3") {
            savedPreEd3History = [...primaryHistory]
            if (ed3Mode === "erases") {
              primaryHistory = []
              scrollShift = 0
            } else if (ed3Mode === "earlier-shell-block") {
              primaryHistory = []
              scrollShift = 0
              ed3ErasedIntoShellBlock = true
            }
            if (opts.changeScreenAfterEd3) {
              primaryScreen[rows - 1] = "screen-changed-by-ed3"
            }
          } else if (final === "J" && params === "2") {
            ;(onAltScreen ? altScreen : primaryScreen).fill("")
          } else if (final === "K" && params === "2") {
            ;(onAltScreen ? altScreen : primaryScreen)[cursorRow] = ""
          } else if (final === "H") {
            const [r] = (params ?? "").split(";")
            cursorRow = Math.max(0, Math.min(rows - 1, (r ? Number(r) : 1) - 1))
          } else if (final === "n" && params === "6") {
            cursorQueriesSeen++
            // Order in heldEraseScrollbackWarpWheel:
            // #1 = prepareFence, #2 = beforeFence, #3 = before-control pressed(), #4 = afterEd3Fence
            const dropAt =
              (opts.dropCursorReplyAt === "prepare" && cursorQueriesSeen === 1) ||
              (opts.dropCursorReplyAt === "beforeControl" && cursorQueriesSeen === 2) ||
              (opts.dropCursorReplyAt === "afterEd3" && cursorQueriesSeen === 4)
            if (!dropAt) {
              queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[${cursorRow + 1};1R`)))
            }
          }
          i += whole.length
          continue
        }
      }
      if (chunk[i] === "\r") {
        i++
        continue
      }
      if (chunk[i] === "\n") {
        const screen = onAltScreen ? altScreen : primaryScreen
        if (cursorRow < rows - 1) {
          cursorRow++
        } else {
          const evicted = screen.shift() ?? ""
          screen.push("")
          if (!onAltScreen && !opts.noHistory) {
            primaryHistory.push(evicted)
            if (scrollShift > 0) scrollShift = Math.min(primaryHistory.length, scrollShift + 1)
          }
        }
        i++
        continue
      }
      const screen = onAltScreen ? altScreen : primaryScreen
      screen[cursorRow] = (screen[cursorRow] ?? "") + chunk[i]
      i++
    }
  }

  const keysCfg = hostedViewportKeys({
    hostedAppId: "warp",
    platform: "darwin",
    targetVersion: WARP_VERSION,
    runId: RUN_ID,
    expectedLaunchRunId: RUN_ID,
    multiplexed: false,
  })!

  const rawInput: InputFixture = {
    mechanism: "CGEvent",
    async injectKey() {},
    async injectClick(button: 1 | 4 | 5) {
      if (button === 4) {
        const maxShift = ed3ErasedIntoShellBlock ? foreignLines.length : primaryHistory.length
        scrollShift = Math.min(maxShift, scrollShift + linesPerNotch)
      } else if (button === 5) {
        if (ed3ErasedIntoShellBlock && opts.lateReturnLooks !== undefined) {
          lateLooksLeft ??= opts.lateReturnLooks
        } else {
          scrollShift = Math.max(0, scrollShift - linesPerNotch)
        }
      }
    },
  }
  const viewportScroll = viewportScrollRoute(keysCfg.viewportKeys, { input: viewportWheelInput(rawInput) })

  const retainFrame = (
    label: string,
    role: ObservationFrame["role"],
    decoded: CapturedFrame,
    capturedAt: number,
  ): ObservationFrame => {
    const png = encodeRgbaPng(decoded)
    const ref = retain(outDir, png, "png", (a) => retainedArtifacts.push(a))
    const sha256 = ref.replace(/^sha256:/, "")
    return {
      ref,
      label,
      role,
      sha256,
      capturedAt,
      width: decoded.width,
      height: decoded.height,
    }
  }

  return {
    outDir,
    rows,
    cols,
    originY,
    cellHeight,
    geometry,
    keysCfg: keysCfg.viewportKeys,
    viewportScroll,
    retainedArtifacts,
    unpaintedForeignPngDigests,
    unpaintedForeignPixelDigests,
    unpaintedForeignRowDigests,
    get unpaintedForeignLookCount() {
      return unpaintedForeignLookCount
    },
    get firstWrittenRedactedPath() {
      return firstWrittenRedactedPath
    },
    trackedPendingBuffers,
    seenReadOptions,
    feed,
    makeReader(
      featureId: string,
      source: { viewportScroll?: typeof viewportScroll },
      record: (r: { frame: ObservationFrame; trace: Record<string, unknown> }) => void,
    ) {
      const inner = createHeldViewportReader({
        featureId,
        route: () => source.viewportScroll,
        geometry: () => geometry,
        mark: currentTTYTraceMark,
        timeoutMs: 10_000,
        captureRaw: async (label, _deadline, role) => {
          const { decoded } = renderFrame()
          const recorded = retainFrame(label, role, decoded, (clock += 40))
          record({ frame: recorded, trace: {} })
          return { recorded, decoded }
        },
        acquireRaw: async (label, _deadline, role) => {
          if (opts.throwOnSecondPostEd3Acquire && label.includes("after ED3, pageUp: held crop 2")) {
            throw new Error("simulated second acquire failure")
          }
          const { decoded } = renderFrame()
          if (opts.shortCropOnPostEd3Acquire && label.includes("after ED3, pageUp: held crop 1")) {
            // Return a too-short frame with non-zero bytes so cropRows throws and must zero the buffer.
            const shortRgba = new Uint8Array(16 * 16 * 4)
            shortRgba.fill(77)
            trackedPendingBuffers.push({ label, rgba: shortRgba })
            return {
              decoded: { width: 16, height: 16, rgba: shortRgba },
              supportsRedactedCommit,
              discard: () => {
                shortRgba.fill(0)
              },
              commit: async () => {
                throw new Error("unexpected commit on short frame")
              },
            }
          }
          trackedPendingBuffers.push({ label, rgba: decoded.rgba })
          const capturedAt = (clock += 40)
          const copyForBroken = opts.brokenPaintOverCommit
            ? { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) }
            : undefined
          const writeRedacted = supportsRedactedCommit
            ? async (overrideDecoded: CapturedFrame): Promise<StagedRedactedFrame> => {
                redactedWriteCount++
                if (opts.failSecondRedactedWrite && redactedWriteCount === 2) {
                  throw new Error("simulated disk write failure on second painted file")
                }
                const targetDecoded = opts.brokenPaintOverCommit ? copyForBroken! : overrideDecoded
                const png = encodeRgbaPng(targetDecoded)
                const sha256 = createHash("sha256").update(png).digest("hex")
                const storedPath = join(outDir, `${sha256}.png`)
                if (opts.preExistRedactedFile && redactedWriteCount === 1 && !existsSync(storedPath)) {
                  writeFileSync(storedPath, png, { mode: 0o600 })
                }
                const createdByThisWrite = !existsSync(storedPath)
                if (redactedWriteCount === 1) firstWrittenRedactedPath = storedPath
                const stagedArtifacts: Array<{ path: string; sha256: string }> = []
                const ref = retain(outDir, png, "png", (a) => stagedArtifacts.push(a))
                const recorded: ObservationFrame = {
                  ref,
                  label,
                  role,
                  sha256,
                  capturedAt,
                  width: targetDecoded.width,
                  height: targetDecoded.height,
                }
                return {
                  recorded,
                  storedPath,
                  createdByThisWrite,
                  readBackFromDisk: () => decodePngBytes(readFileSync(storedPath)),
                  finalize: () => {
                    for (const a of stagedArtifacts) retainedArtifacts.push(a)
                    record({ frame: recorded, trace: {} })
                  },
                  rollback: () => {
                    if (!createdByThisWrite) return
                    try {
                      unlinkSync(storedPath)
                    } catch (e) {
                      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
                    }
                  },
                }
              }
            : undefined
          return {
            decoded,
            supportsRedactedCommit,
            discard: () => {
              decoded.rgba.fill(0)
            },
            ...(writeRedacted && { writeRedacted }),
            commit: async (overrideDecoded?: CapturedFrame) => {
              const finalDecoded = overrideDecoded ?? decoded
              const recorded = retainFrame(label, role, finalDecoded, capturedAt)
              record({ frame: recorded, trace: {} })
              return { recorded, decoded: finalDecoded }
            },
          }
        },
      })
      return {
        reference: inner.reference,
        read: (hold, label, bottom, readOptions) => {
          seenReadOptions.push({ featureId, options: readOptions })
          return inner.read(hold, label, bottom, readOptions)
        },
      }
    },
  }
}

async function runPiece78Batch(opts: Piece78SimOptions, ids: readonly string[]) {
  const harness = createPiece78DiskHarness(opts)
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "hosted macos owned window",
    scope: "process",
  })
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T23:00:00.000Z",
    rows: harness.rows,
    cols: harness.cols,
    stdout: `${harness.rows} ${harness.cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    harness.feed(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write

  const batch = await runProbeBatch({
    ids: [...ids],
    subject: { kind: "term", id: "warp", version: WARP_VERSION, os: "macos" },
    askReader: true,
    capture: async (label, role) => ({
      ref: `unused-${label}`,
      label,
      role,
      sha256: "0".repeat(64),
      capturedAt: 1,
      width: 640,
      height: 320,
    }),
    prepareCapture: async () => ({
      heldViewportReaderFor: ({ featureId, source, record }) => harness.makeReader(featureId, source, record),
    }),
    viewportScroll: harness.viewportScroll,
    ownedTerminal: {
      geometrySource: measured.source,
      geometryAtGrant: measured,
      summary: "{}",
      viewportKeys: harness.keysCfg,
      readGeometry: async () => measured,
      dispose: async () => {},
    },
  })

  const observations = new Map<string, ReturnType<typeof parseObservation>>()
  for (const id of ids) {
    const obs = batch.observations.find((entry) => entry.featureId === id)
    if (obs) {
      observations.set(
        id,
        parseObservation(
          JSON.parse(JSON.stringify(obs)),
          `piece78:warp:${id}`,
          new Set([id]),
          batch.rawReplies,
          JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
          batch.screenshotRefs,
          batch.textSnapshotRefs,
        ),
      )
    }
  }
  const snapshot = probeSuiteSnapshot(ROOT)
  const suite = await derivedSuiteManifest(snapshot, ROOT)
  const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
  const fullResults = suite.catalogIds.map(
    (featureId) =>
      resultsById.get(featureId) ?? {
        featureId,
        status: "probe-todo" as const,
        attempt: { scope: "none" as const },
        tests: [],
        reason: "Required callback has not started",
      },
  )
  const fullSubject = {
    kind: "term" as const,
    id: "warp",
    version: WARP_VERSION,
    os: "macos" as const,
    osVersion: "26.7.3",
    outerTerminal: null,
    mux: null,
    config: "default",
    permissions: null,
  }
  const runDoc = {
    schemaVersion: 4 as const,
    source: { kind: "live" as const },
    runId: RUN_ID,
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "b".repeat(40),
    intendedSubject: fullSubject,
    subject: fullSubject,
    identity: "verified" as const,
    measuredAt: "2026-12-31T23:00:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: fullResults,
  }
  writeFileSync(join(harness.outDir, "run.json"), JSON.stringify(runDoc, null, 2))
  writeFileSync(join(harness.outDir, "observations.json"), JSON.stringify(batch.observations, null, 2))
  const parsedRun = parseRun(
    "piece78-warp.json",
    JSON.stringify(runDoc),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  return { batch, harness, observations, parsedRun, runDoc }
}

/** Scan EVERY file in `$OUT` to guarantee zero foreign text, zero foreign digests, and zero unpainted pixels. */
function assertOutPrivacyClean(
  harness: ReturnType<typeof createPiece78DiskHarness>,
  expectedPaintedOverHeldRefs: readonly string[],
  expectedFirstOwnRowY?: number,
) {
  const entries = readdirSync(harness.outDir)
  expect(entries).toContain("run.json")
  const pngFiles = entries.filter((f) => f.endsWith(".png"))
  const textFiles = entries.filter((f) => !f.endsWith(".png"))
  for (const name of textFiles) {
    const text = readFileSync(join(harness.outDir, name), "utf8")
    expect(text, `${name} must never contain foreign text`).not.toContain(FOREIGN_SECRET)
    for (const d of harness.unpaintedForeignPngDigests) {
      expect(text, `${name} must never contain unpainted foreign PNG digest`).not.toContain(d)
    }
    for (const d of harness.unpaintedForeignPixelDigests) {
      expect(text, `${name} must never contain unpainted foreign pixel digest`).not.toContain(d)
    }
    for (const d of harness.unpaintedForeignRowDigests) {
      expect(text, `${name} must never contain foreign row digest`).not.toContain(d)
    }
  }
  const heldStems = new Set(expectedPaintedOverHeldRefs.map((ref) => `${ref.replace(/^sha256:/, "")}.png`))
  for (const pngName of pngFiles) {
    const stem = pngName.replace(/\.png$/, "")
    expect(harness.unpaintedForeignPngDigests.has(stem), `${pngName} must never be an unpainted foreign PNG`).toBe(
      false,
    )
    const decoded = decodePngBytes(readFileSync(join(harness.outDir, pngName)))
    const pixelDigest = createHash("sha256").update(decoded.rgba).digest("hex")
    expect(harness.unpaintedForeignPixelDigests.has(pixelDigest)).toBe(false)
    // No retained PNG anywhere in $OUT may contain any unpainted foreign row digest.
    const cut = cropRows(decoded, harness.geometry)
    for (const rowDigest of cut.rows) {
      expect(harness.unpaintedForeignRowDigests.has(rowDigest), `${pngName} contains a foreign row`).toBe(false)
    }
    // Every committed post-ED3 held PNG must be painted solid PAINT_OVER_RGBA everywhere above y0.
    if (heldStems.has(pngName) && expectedFirstOwnRowY !== undefined) {
      assertPaintedOverAboveY(decoded, expectedFirstOwnRowY)
    }
  }
}

describe("Piece 78 end-to-end Warp erase.screen.scrollback + full $OUT privacy scan", () => {
  it.each([
    ["whole-cell shift (dy=48)", 48, 3, 13, 33],
    ["sub-cell top-clamp shift (dy=51)", 51, 3, 12, 36],
  ] as const)(
    "decides YES on earlier Warp block with %s, records numbers + paint-over note only, and keeps $OUT 100% free of foreign data",
    async (_label, shiftPx, expectedShiftRows, expectedMatchedOwn, expectedBands) => {
      const { batch, harness, observations, parsedRun } = await runPiece78Batch(
        { ed3Mode: "earlier-shell-block", postEd3ShiftPx: shiftPx },
        ["erase.screen.scrollback"],
      )
      const row = batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
      expect(row.status, row.reason).toBe("supported")
      expect(observations.get("erase.screen.scrollback")?.outcome).toBe("supported")
      expect(parsedRun.results?.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("supported")

      const assertion = batch.assertions.find((a) => a.featureId === "erase.screen.scrollback")!
      const observed = JSON.parse(assertion.observed) as Record<string, unknown>
      expect(observed).toMatchObject({
        n: expectedShiftRows,
        shiftPx,
        matchedOwnRows: expectedMatchedOwn,
        bandsAboveChecked: expectedBands,
        matchedHistoryRows: 0,
        comparison: ERASE_ABOVE_COMPARISON,
        paintedOver: "rows above ours painted over",
      })
      expect(Number(observed.nonBlankBandsAbove)).toBeGreaterThanOrEqual(1)
      const afterHeld = observed.afterHeld as string[]
      expect(afterHeld).toHaveLength(2)
      expect(harness.unpaintedForeignLookCount).toBeGreaterThanOrEqual(2)
      expect(harness.unpaintedForeignPngDigests.size).toBeGreaterThanOrEqual(1)
      expect(harness.unpaintedForeignRowDigests.size).toBeGreaterThanOrEqual(2)
      assertOutPrivacyClean(harness, afterHeld, harness.originY + shiftPx)
    },
    30_000,
  )

  it("keeps existing erases=YES, keeps=NO, and leaves the other four Warp wheel rows untouched without redactEraseAbove", async () => {
    const erases = await runPiece78Batch({ ed3Mode: "erases" }, ["erase.screen.scrollback"])
    expect(erases.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("supported")

    const keeps = await runPiece78Batch({ ed3Mode: "keeps" }, ["erase.screen.scrollback"])
    expect(keeps.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("unsupported")

    const otherFourIds = [
      "scrollback.viewport-hold-output",
      "scrollback.accumulate",
      "scrollback.total-lines",
      "scrollback.alt-screen",
    ] as const
    const others = await runPiece78Batch({ ed3Mode: "erases" }, otherFourIds)
    for (const id of otherFourIds) {
      expect(others.batch.results.find((r) => r.featureId === id)?.status, id).toBe("supported")
    }
    expect(others.harness.seenReadOptions.every((entry) => entry.options?.redactEraseAbove === undefined)).toBe(true)
  }, 45_000)

  it.each([
    ["1 pre-ED3 history line mixed in at whole-cell offset", { injectHistoryAboveAtY: 40 + 16 }],
    ["1 pre-ED3 history line mixed in at sub-cell offset", { postEd3ShiftPx: 51, injectHistoryAboveAtY: 40 + 7 }],
    ["all bands above y0 are blank", { allBlankAbove: true }],
    ["first screen row (row 0) is mismatched", { gapAtOwnRow: 0 }],
    ["middle own screen row has a gap", { gapAtOwnRow: 4 }],
    ["two post-ED3 held looks differ", { differentHeldLooks: true }],
    ["bottom fails to return after wheel-up", { lateReturnLooks: 99 }],
    ["CSI 3 J changed the visible screen", { changeScreenAfterEd3: true }],
    ["pre-ED3 control finds no history", { noHistory: true }],
    ["deferred paint-over commit is unsupported", { supportsRedactedCommit: false }],
    ["disk readback detects unpainted file on disk and rolls it back", { brokenPaintOverCommit: true }],
    ["initialScreen has two equal rows among its top 10 (not 10 distinct lines)", { duplicateInitialRows: true }],
    ["pre-ED3 control has one foreign row on top (nothing stored)", { preEd3ForeignTopRow: true }],
  ] as const)(
    "stays Open (probe-todo) and leaves $OUT clean when %s",
    async (_label, opts) => {
      const { batch, harness } = await runPiece78Batch({ ed3Mode: "earlier-shell-block", ...opts }, [
        "erase.screen.scrollback",
      ])
      const row = batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
      expect(row.status).toBe("probe-todo")
      assertOutPrivacyClean(harness, [])
      // Verify zero post-ED3 target frames (and for preEd3ForeignTopRow, zero pre-ED3 target frames) were committed!
      const obs = batch.observations.find((o) => o.featureId === "erase.screen.scrollback")
      const postEd3Targets = (obs?.frames ?? []).filter((f) =>
        f.label.startsWith("erase.screen.scrollback: after ED3, pageUp: held crop"),
      )
      expect(postEd3Targets).toEqual([])
      if ("preEd3ForeignTopRow" in opts && opts.preEd3ForeignTopRow) {
        const preEd3Targets = (obs?.frames ?? []).filter((f) =>
          f.label.startsWith("erase.screen.scrollback: before ED3, pageUp: held crop"),
        )
        expect(preEd3Targets).toEqual([])
        const preBufs = harness.trackedPendingBuffers.filter((b) =>
          b.label.startsWith("erase.screen.scrollback: before ED3, pageUp: held crop"),
        )
        expect(preBufs.length).toBeGreaterThanOrEqual(2)
        for (const buf of preBufs) expect(buf.rgba.every((byte) => byte === 0)).toBe(true)
      }
    },
    30_000,
  )

  it("Piece 78b: zeroes pending buffers on second take throw and on too-short cropRows throw", async () => {
    const secondThrow = await runPiece78Batch(
      { ed3Mode: "earlier-shell-block", throwOnSecondPostEd3Acquire: true },
      ["erase.screen.scrollback"],
    )
    expect(secondThrow.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("probe-todo")
    const crop1Buf = secondThrow.harness.trackedPendingBuffers.find((b) =>
      b.label.includes("after ED3, pageUp: held crop 1"),
    )
    expect(crop1Buf).toBeDefined()
    expect(crop1Buf!.rgba.every((byte) => byte === 0)).toBe(true)

    const shortCrop = await runPiece78Batch(
      { ed3Mode: "earlier-shell-block", shortCropOnPostEd3Acquire: true },
      ["erase.screen.scrollback"],
    )
    expect(shortCrop.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("probe-todo")
    const shortBuf = shortCrop.harness.trackedPendingBuffers.find((b) =>
      b.label.includes("after ED3, pageUp: held crop 1"),
    )
    expect(shortBuf).toBeDefined()
    expect(shortBuf!.rgba.every((byte) => byte === 0)).toBe(true)
  }, 30_000)

  it("Piece 78b: failing second painted write rolls back file 1 only if created by this run, leaving zero frames in record", async () => {
    // Case A: write 1 creates the file, write 2 fails -> file 1 MUST be removed from $OUT, zero target frames in record.
    const createdCase = await runPiece78Batch(
      { ed3Mode: "earlier-shell-block", failSecondRedactedWrite: true, preExistRedactedFile: false },
      ["erase.screen.scrollback"],
    )
    expect(createdCase.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("probe-todo")
    expect(createdCase.harness.firstWrittenRedactedPath).toBeDefined()
    expect(existsSync(createdCase.harness.firstWrittenRedactedPath!)).toBe(false)
    const obsA = createdCase.batch.observations.find((o) => o.featureId === "erase.screen.scrollback")
    expect(
      (obsA?.frames ?? []).filter((f) => f.label.includes("after ED3, pageUp: held crop")),
    ).toEqual([])
    assertOutPrivacyClean(createdCase.harness, [])

    // Case B: file already existed before write 1, write 2 fails -> pre-existing file MUST stay on disk, zero target frames in record.
    const preExistCase = await runPiece78Batch(
      { ed3Mode: "earlier-shell-block", failSecondRedactedWrite: true, preExistRedactedFile: true },
      ["erase.screen.scrollback"],
    )
    expect(preExistCase.batch.results.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("probe-todo")
    expect(preExistCase.harness.firstWrittenRedactedPath).toBeDefined()
    expect(existsSync(preExistCase.harness.firstWrittenRedactedPath!)).toBe(true)
    const obsB = preExistCase.batch.observations.find((o) => o.featureId === "erase.screen.scrollback")
    expect(
      (obsB?.frames ?? []).filter((f) => f.label.includes("after ED3, pageUp: held crop")),
    ).toEqual([])
    assertOutPrivacyClean(preExistCase.harness, [])
  }, 30_000)

  it.each(["prepare", "beforeControl", "afterEd3"] as const)(
    "stays Open when cursor query goes unanswered at %s",
    async (dropCursorReplyAt) => {
      const { batch, harness } = await runPiece78Batch(
        { ed3Mode: "earlier-shell-block", dropCursorReplyAt },
        ["erase.screen.scrollback"],
      )
      const row = batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
      expect(row.status).toBe("probe-todo")
      assertOutPrivacyClean(harness, [])
    },
    20_000,
  )

  it("grader audits every field of redactedEraseAbove and stays Open on any invalid summary field", async () => {
    const mkFrame = (ref: string, regionDigest: string, role: ObservationFrame["role"] = "target"): HeldViewportFrame => ({
      ref,
      capturedAt: 100,
      regionDigest,
      regionRectangle: { x: 16, y: 40, width: 224, height: 256 },
      recorded: { ref, label: ref, role, sha256: ref.replace(/^sha256:/, ""), capturedAt: 100, width: 296, height: 304 },
    })
    const baseSummary: RedactedEraseAboveSummary = {
      shiftPx: 48,
      shiftRows: 3,
      matchedOwnRows: 13,
      bandsAboveChecked: 33,
      nonBlankBandsAbove: 33,
      matchedHistoryRows: 0,
      comparison: ERASE_ABOVE_COMPARISON,
      paintedOver: "rows above ours painted over",
    }
    const tamperings: Partial<RedactedEraseAboveSummary>[] = [
      { matchedHistoryRows: 1 },
      { nonBlankBandsAbove: 0 },
      { matchedOwnRows: 4 },
      { bandsAboveChecked: 10 },
      { shiftRows: 2 },
      { shiftPx: 8 },
      { comparison: "whole screen" as unknown as typeof ERASE_ABOVE_COMPARISON },
      { paintedOver: "not painted" as unknown as "rows above ours painted over" },
    ]
    for (const tamper of tamperings) {
      const initF = mkFrame("sha256:" + "1".repeat(64), "sha256:init", "control")
      const bottomF = mkFrame("sha256:" + "2".repeat(64), "sha256:bottom", "control")
      const preHeldF = mkFrame("sha256:" + "3".repeat(64), "sha256:preheld", "target")
      const redactedF = mkFrame("sha256:" + "4".repeat(64), "sha256:redacted", "target")
      let refCall = 0
      let readCall = 0
      const ctx = {
        rows: 16,
        cols: 32,
        write: () => {},
        queryCursorPosition: async () => ({ row: 16, col: 1 }),
        randomUUID: () => "11111111-1111-4111-8111-111111111111",
        viewportScroll: {
          route: WARP_WHEEL_VIEWPORT_ROUTE,
          press: async () => {},
          returnToBottom: async () => "bottom-pressed" as const,
          adoptHold: () => {},
        },
      } as unknown as TermProbeSource
      const reader = {
        route: WARP_WHEEL_VIEWPORT_ROUTE,
        reference: async () => {
          refCall++
          if (refCall === 1) return { status: "reference" as const, frame: initF }
          if (refCall === 2) return { status: "reference" as const, frame: bottomF } // before ED3 pressed()
          if (refCall === 3) return { status: "reference" as const, frame: bottomF } // afterScreen
          if (refCall === 4) return { status: "reference" as const, frame: bottomF } // after ED3 pressed()
          return { status: "reference" as const, frame: preHeldF } // qualify(control)
        },
        read: async () => {
          readCall++
          const geometry = { origin: { x: 16, y: 40 }, cell: { width: 8, height: 16 }, cols: 32, rows: 16, window: "w" }
          const bracket = { id: `b${readCall}`, started: 0, openedAt: 1, closedAt: 2 }
          if (readCall === 1) {
            return {
              status: "candidate" as const,
              candidate: {
                kind: "held-viewport-candidate" as const,
                featureId: "erase.screen.scrollback",
                label: "before",
                route: WARP_WHEEL_VIEWPORT_ROUTE,
                hold: "already-held" as const,
                geometry,
                bracket,
                b0: bottomF,
                held: [preHeldF, preHeldF] as const,
                b1: bottomF,
                shift: 3,
                qualified: false as const,
              },
            }
          }
          return {
            status: "candidate" as const,
            candidate: {
              kind: "held-viewport-candidate" as const,
              featureId: "erase.screen.scrollback",
              label: "after",
              route: WARP_WHEEL_VIEWPORT_ROUTE,
              hold: "already-held" as const,
              geometry,
              bracket,
              b0: bottomF,
              held: [redactedF, redactedF] as const,
              b1: bottomF,
              shift: 3,
              redactedEraseAbove: { ...baseSummary, ...tamper },
              qualified: false as const,
            },
          }
        },
      }
      const res = await heldEraseScrollback(ctx, reader)
      expect(res.tests?.[0]?.status, JSON.stringify(tamper)).toBe("probe-todo")
      expect(res.note, JSON.stringify(tamper)).toContain("grader audit")
    }
  })
})
