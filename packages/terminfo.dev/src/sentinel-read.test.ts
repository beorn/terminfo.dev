import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import {
  modesProbes,
  type CaptureCells,
  type CaptureRequest,
  type PixelObservationFrame,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import type { CapturedFrame } from "./capture-core.ts"
import { decodePngBytes } from "./png-decode.ts"
import { readThroughSentinel } from "./sentinel-read.ts"

// Real pictures of Windows Console, run 52031022502 (#45872). The console had been sent "Aé世Z" before each of them.
const picture = (name: string) =>
  decodePngBytes(readFileSync(join(import.meta.dirname, "fixtures/console-late-picture", `${name}.png`)))
const TOO_EARLY = picture("before-too-early")
const TEXT_ROW: CaptureCells = { top: 1, left: 1, bottom: 1, right: 5 }
const WITNESS_CELL: CaptureCells = { top: 3, left: 1, bottom: 3, right: 1 }

/** `before` and `after` are the pictures before and after each paint, in order; the last of each repeats. */
function read(
  after: typeof TOO_EARLY | (typeof TOO_EARLY)[],
  regions: CaptureCells[],
  before: (typeof TOO_EARLY)[] = [TOO_EARLY],
  reading = { x: 0, y: 0 },
  background?: { allowed: readonly [number, number, number] },
) {
  const writes: string[] = []
  const afters = [after].flat()
  const next = (pictures: (typeof TOO_EARLY)[]) => (pictures.length > 1 ? pictures.shift()! : pictures[0]!)
  const result = readThroughSentinel({
    source: { rows: 30, cols: 120, write: (text: string) => void writes.push(text) },
    prePaint: async () => next(before),
    capture: async (resolve) =>
      resolve({
        frame: next(afters),
        pixelGeometry: { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 },
      }),
    label: "charsets.utf8",
    sentinel: { form: "basic", rgb: [136, 23, 152] },
    regions,
    reading,
    cell: { width: 8, height: 16 },
    deadline: Date.now() + 5_000,
    ...(background && {
      otherBackground: background.allowed,
      settled: {
        origin: { x: 0, y: 0 },
        basis: "calibrated",
        pixelGeometry: { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 },
        paintClasses: {
          background: { anchor: [12, 12, 12] as const, members: new Set([0x0c0c0c]) },
          sentinel: { anchor: [136, 23, 152] as const, members: new Set([0x881798]) },
        },
      },
    }),
  })
  return { result, writes }
}

test("refuses the read whose sentinel lies on text the earlier picture did not show yet (#45872)", async () => {
  const { result, writes } = read(picture("sentinel-on-text"), [WITNESS_CELL])
  await expect(result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 1,2 looked empty, but text appeared beside it"),
    changedOutside: 134,
  })
  // Painted and cleared once: a second try would only measure the screen the first one damaged.
  expect(writes).toHaveLength(2)
  expect(writes[0]).toContain("\x1b[1;2H")
})

const TEXT_WITHOUT_E = picture("text-wiped")
test.each([
  { name: "the next picture shows the text", before: [TOO_EARLY, TEXT_WITHOUT_E], then: "sentinel-on-empty" },
  { name: "the next picture is late as well", before: [TOO_EARLY, TOO_EARLY], then: "sentinel-on-text" },
])("refuses after a first try whose paint no picture showed: $name (#45872)", async ({ before, then }) => {
  const { result } = read([TOO_EARLY, picture(then)], [WITNESS_CELL], before)
  await expect(result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 1,2 looked empty, but text appeared beside it"),
  })
})

/** The same picture with the cells of one row, from `left` to `right`, emptied. */
function emptied(frame: typeof TOO_EARLY, left: number, right: number) {
  const rgba = new Uint8Array(frame.rgba)
  for (let y = 0; y < 16; y++) {
    for (let x = (left - 1) * 8; x < right * 8; x++) rgba.set([12, 12, 12, 255], (y * frame.width + x) * 4)
  }
  return { ...frame, rgba }
}

test.each([
  { side: "left", from: 3, to: 5 },
  { side: "right", from: 1, to: 1 },
])("one side is enough: refuses with text only on the $side of the sentinel (#45872)", async ({ from, to }) => {
  const { result } = read(emptied(picture("sentinel-on-text"), from, to), [WITNESS_CELL])
  await expect(result).rejects.toThrow("cell 1,2 looked empty")
})

test("keeps the read when the text beside the sentinel is the compared text itself (#45872)", async () => {
  // The compared cell is the "A" in 1,1, beside the sentinel in 1,2: WezTerm's reverse-video reads look like this.
  const { result, writes } = read(emptied(picture("sentinel-on-text"), 3, 5), [
    { top: 1, left: 1, bottom: 1, right: 1 },
  ])
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
  expect(writes[0]).toContain("\x1b[1;2H")
})

test("keeps the read whose sentinel lies on empty cells, although the earlier picture was late too (#45872)", async () => {
  const { result, writes } = read(picture("sentinel-on-empty"), [TEXT_ROW])
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 }, changedOutside: 174 })
  expect(writes[0]).toContain("\x1b[2;1H")
})

/** The same picture on another background. */
function on(frame: typeof TOO_EARLY, color: readonly [number, number, number]) {
  const rgba = new Uint8Array(frame.rgba)
  for (let at = 0; at < rgba.length; at += 4) {
    if (rgba[at] === 12 && rgba[at + 1] === 12 && rgba[at + 2] === 12) rgba.set(color, at)
  }
  return { ...frame, rgba }
}

const SET = [18, 52, 86] as const
test.each([
  { name: "the calibrated one", color: [12, 12, 12] as const, refused: false },
  { name: "the one the test set", color: SET, refused: false },
  { name: "a third one", color: [18, 52, 87] as const, refused: true },
])("a test that sets the background may read a picture on $name: refused $refused", async ({ color, refused }) => {
  const pictures = [on(picture("sentinel-on-empty"), color), [TEXT_ROW], [on(TOO_EARLY, color)]] as const
  const { result } = read(pictures[0], [...pictures[1]], [...pictures[2]], undefined, { allowed: SET })
  if (refused) {
    await expect(result).rejects.toThrow("(18,52,87) differs from calibrated background anchor (12,12,12)")
  } else await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
})

test("keeps the read after the text moved up a pixel, when only the pair's lower cell reaches beside the upper one", async () => {
  // The reading says the text begins at y 1, the picture draws it at y 0: Cursor on a Mac after a resize.
  const { result } = read(picture("sentinel-on-empty"), [TEXT_ROW], [TOO_EARLY], { x: 0, y: 1 })
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
})

/**
 * Real picture geometry from iTerm2 3.7.10 run 52902383985 (#34529 Piece 11): 587x462 window,
 * origin 5,35, cell 7x17, grid 25x80, magenta sentinel (192,64,190) on white (250,250,250).
 * On the alternate screen iTerm2 extends col 1's background across the 5 px left margin (x=0..4),
 * turning cell (3,1) into a 12x17 (204 px) box at 0,69 (and col 80 into the 5 px right margin).
 */
function makeAltScreenMarginFrame(paintedCells: readonly { row: number; col: number }[], extendMargins: boolean) {
  const width = 587
  const height = 462
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 250
    rgba[i + 1] = 250
    rgba[i + 2] = 250
    rgba[i + 3] = 255
  }
  const paintRect = (x0: number, y0: number, w: number, h: number, rgb: readonly [number, number, number]) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        rgba.set([rgb[0], rgb[1], rgb[2], 255], (y * width + x) * 4)
      }
    }
  }
  // Row 1 cols 1..7 carry "ALTONLY" ink so the chooser moves below row 1, just as in 52902383985.
  paintRect(5, 35, 7 * 7, 17, [16, 16, 16])
  for (const { row, col } of paintedCells) {
    const x0 = 5 + (col - 1) * 7
    const y0 = 35 + (row - 1) * 17
    paintRect(x0, y0, 7, 17, [192, 64, 190])
    if (extendMargins && col === 1) paintRect(0, y0, 5, 17, [192, 64, 190])
    if (extendMargins && col === 80) paintRect(x0 + 7, y0, 5, 17, [192, 64, 190])
  }
  return { width, height, rgba }
}

function runAltScreenSentinel(
  screenMode: "alternate-1049" | "alternate-47" | undefined,
  extendMargins: boolean,
  regions: readonly CaptureCells[] = [
    { top: 1, left: 1, bottom: 1, right: 7 },
    { top: 2, left: 1, bottom: 2, right: 1 },
  ],
) {
  const writes: string[] = []
  let painted: Array<{ row: number; col: number }> = []
  const settled = {
    origin: { x: 5, y: 35 },
    basis: "calibrated",
    pixelGeometry: { cellWidth: 7, cellHeight: 17, textWidth: 560, textHeight: 425 },
    paintClasses: {
      background: { anchor: [250, 250, 250] as const, members: new Set([0xfafafa]) },
      sentinel: { anchor: [192, 64, 190] as const, members: new Set([0xc040be]) },
    },
    ...(screenMode ? { screenMode } : {}),
  }
  const result = readThroughSentinel({
    source: {
      rows: 25,
      cols: 80,
      write: (text: string) => {
        writes.push(text)
        const cells = [...text.matchAll(/\x1b\[(\d+);(\d+)H(?:\x1b\[0m)?\x1b\[45m /g)].map((m) => ({
          row: Number(m[1]),
          col: Number(m[2]),
        }))
        if (cells.length > 0) painted = cells
        else painted = []
      },
    },
    settled,
    prePaint: async () => makeAltScreenMarginFrame([], false),
    capture: async (resolve) =>
      resolve({
        frame: makeAltScreenMarginFrame(painted, extendMargins),
        pixelGeometry: settled.pixelGeometry,
      }),
    label: "modes.alt-screen.enter: pre-edit seed — baseline",
    sentinel: { form: "basic", rgb: [192, 64, 190] },
    regions,
    reading: settled.origin,
    cell: { width: 7, height: 17 },
    deadline: Date.now() + 200,
  })
  return { result, writes }
}

test("alternate screen sentinel stays off col 1 and col N (real 52902383985 12x17@0,69 fails without inset, passes with alternate screen)", async () => {
  // Old chooser (primary-screen path, no inset) picks cells 2,2 and 3,1 -> col 1 bleeds 5 px left into 12x17 (204 px) at 0,69 -> RED.
  const withoutInset = runAltScreenSentinel(undefined, true)
  await expect(withoutInset.result).rejects.toThrow(
    "the changed sentinel at cells 2,2 and 3,1 is not one painted pair: one box is 204 px in a 12x17 box, against a 7x17 cell at 0,69",
  )

  // Primary screen (without alt-screen margin bleed) keeps its existing col-1 choice unchanged.
  const primary = runAltScreenSentinel(undefined, false)
  await expect(primary.result).resolves.toMatchObject({ origin: { x: 5, y: 35 } })
  expect(primary.writes[0]).toContain("\x1b[3;1H")

  // New chooser on both alternate-1049 and alternate-47 stays off col 1 and col 80 -> GREEN even with margin bleed.
  for (const mode of ["alternate-1049", "alternate-47"] as const) {
    const alt = runAltScreenSentinel(mode, true)
    await expect(alt.result).resolves.toMatchObject({ origin: { x: 5, y: 35 } })
    const paintedCols = [...alt.writes[0]!.matchAll(/\x1b\[(\d+);(\d+)H(?:\x1b\[0m)?\x1b\[45m /g)].map((m) =>
      Number(m[2]),
    )
    expect(paintedCols).toHaveLength(2)
    for (const col of paintedCols) {
      expect(col).toBeGreaterThanOrEqual(2)
      expect(col).toBeLessThanOrEqual(79)
    }

    // Also stays off the last column (col 80) when regions sit on the right edge.
    const rightEdge = runAltScreenSentinel(mode, true, [{ top: 1, left: 74, bottom: 1, right: 80 }])
    await expect(rightEdge.result).resolves.toMatchObject({ origin: { x: 5, y: 35 } })
    const rightCols = [...rightEdge.writes[0]!.matchAll(/\x1b\[(\d+);(\d+)H(?:\x1b\[0m)?\x1b\[45m /g)].map((m) =>
      Number(m[2]),
    )
    expect(rightCols).toHaveLength(2)
    for (const col of rightCols) {
      expect(col).toBeGreaterThanOrEqual(2)
      expect(col).toBeLessThanOrEqual(79)
    }
  }
})

test("modes.altscreen-1047 keeps second-screen sentinels off col 1 and col N across primary, retention, and clear-on-exit (red without insetEdgeColumns, green with it)", async () => {
  const probe = modesProbes.find((entry) => entry.id === "modes.altscreen-1047")
  expect(probe?.term).toBeTypeOf("function")

  const pixelGeometry = { cellWidth: 7, cellHeight: 17, textWidth: 560, textHeight: 425 }
  const origin = { x: 5, y: 35 }
  const settled = {
    origin,
    basis: "calibrated",
    pixelGeometry,
    paintClasses: {
      background: { anchor: [250, 250, 250] as const, members: new Set([0xfafafa]) },
      sentinel: { anchor: [192, 64, 190] as const, members: new Set([0xc040be]) },
    },
  }

  // Minimal 2-buffer terminal simulator for ?1047h/?1047l/?47h/?47l that reproduces 52902383985's
  // exact 587x462 pixel frame and iTerm2's alternate-screen edge-column margin bleed (12x17 = 204 px at 0,69).
  const runMode1047 = async (forwardInsetEdgeColumns: boolean) => {
    const rows = 25
    const cols = 80
    const blankScreen = () => Array.from({ length: rows }, () => Array<string>(cols).fill(" "))
    const primary = blankScreen()
    let alternate = blankScreen()
    let onAlternate = false
    let curRow = 1
    let curCol = 1
    let savedRow = 1
    let savedCol = 1
    let sentinelPaint = false
    const activeScreen = () => (onAlternate ? alternate : primary)
    const paintedSentinelCells: Array<{ row: number; col: number; onAlternate: boolean; label: string }> = []
    let currentLabel = ""
    let frameSeq = 0

    const applyWrites = (text: string) => {
      let i = 0
      while (i < text.length) {
        if (text.startsWith("\x1b7", i)) {
          savedRow = curRow
          savedCol = curCol
          i += 2
          continue
        }
        if (text.startsWith("\x1b8", i)) {
          curRow = savedRow
          curCol = savedCol
          i += 2
          continue
        }
        if (text[i] === "\x1b" && text[i + 1] === "[") {
          let end = i + 2
          while (end < text.length && !/[A-Za-z]/.test(text[end]!)) end++
          const seq = text.slice(i + 2, end)
          const cmd = text[end]
          i = end + 1
          if (cmd === "h" || cmd === "l") {
            if (seq === "?1047") {
              onAlternate = cmd === "h"
              if (cmd === "l") alternate = blankScreen()
            } else if (seq === "?47") {
              onAlternate = cmd === "h"
            }
          } else if (cmd === "J" && seq === "2") {
            const screen = activeScreen()
            for (let r = 0; r < rows; r++) screen[r]!.fill(" ")
          } else if (cmd === "H") {
            if (seq === "") {
              curRow = 1
              curCol = 1
            } else {
              const [rText, cText] = seq.split(";")
              curRow = Math.max(1, Math.min(rows, Number(rText || "1")))
              curCol = Math.max(1, Math.min(cols, Number(cText || "1")))
            }
          } else if (cmd === "m") {
            sentinelPaint = seq === "45"
          }
          continue
        }
        const ch = text[i]!
        i += 1
        const cellVal = sentinelPaint ? "\u2588" : ch
        activeScreen()[curRow - 1]![curCol - 1] = cellVal
        if (sentinelPaint) {
          paintedSentinelCells.push({ row: curRow, col: curCol, onAlternate, label: currentLabel })
        }
        if (curCol < cols) curCol++
      }
    }

    const renderFrame = (): CapturedFrame => {
      const width = 587
      const height = 462
      const rgba = new Uint8Array(width * height * 4)
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = 250
        rgba[i + 1] = 250
        rgba[i + 2] = 250
        rgba[i + 3] = 255
      }
      const paintRect = (x0: number, y0: number, w: number, h: number, rgb: readonly [number, number, number]) => {
        for (let y = y0; y < y0 + h; y++) {
          for (let x = x0; x < x0 + w; x++) {
            const offset = (y * width + x) * 4
            rgba[offset] = rgb[0]
            rgba[offset + 1] = rgb[1]
            rgba[offset + 2] = rgb[2]
            rgba[offset + 3] = 255
          }
        }
      }
      const screen = activeScreen()
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const cell = screen[r]![c]!
          if (cell === " ") continue
          const x0 = origin.x + c * 7
          const y0 = origin.y + r * 17
          if (cell === "\u2588") {
            paintRect(x0, y0, 7, 17, [192, 64, 190])
            // Real iTerm2 softAlternateScreenMode margin bleed into 5 px side margins:
            if (onAlternate && c === 0) paintRect(0, y0, 5, 17, [192, 64, 190])
            if (onAlternate && c === cols - 1) paintRect(x0 + 7, y0, 5, 17, [192, 64, 190])
          } else {
            // Distinct deterministic ink per glyph so region digests separate PRIMARY / ALTONLY / blank / witness glyphs.
            const code = cell.charCodeAt(0)
            paintRect(x0 + 1, y0 + 2, 5, 12, [(code * 7) & 0x7f, (code * 13) & 0x7f, (code * 29) & 0x7f])
          }
        }
      }
      return { width, height, rgba }
    }

    const digestRect = (frame: CapturedFrame, rect: { x: number; y: number; width: number; height: number }) => {
      const hash = createHash("sha256")
      for (let y = rect.y; y < rect.y + rect.height; y++) {
        const start = (y * frame.width + rect.x) * 4
        hash.update(frame.rgba.subarray(start, start + rect.width * 4))
      }
      return hash.digest("hex")
    }

    let nowMs = 1_000
    const ctx: TermProbeSource = {
      kind: "live",
      now: () => (nowMs += 10),
      randomUUID: () => "00000000-0000-4000-8000-000000000000",
      rows,
      cols,
      write: (text: string) => applyWrites(text),
      queryCursorPosition: async () => ({ row: curRow, col: curCol }),
      measureRenderedWidth: async () => null,
      query: async () => null,
      queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryWithSentinel: async () => null,
      queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryMode: async () => null,
      readInput: async () => null,
      readInjected: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
      locale: () => "en_US.UTF-8",
      captureKind: "pixels",
      captureGeometry: {
        geometry: pixelGeometry,
        source: "raster",
        witnessedOrigin: origin,
        sentinel: { form: "basic", rgb: [192, 64, 190] },
      },
      capture: async (request: CaptureRequest): Promise<PixelObservationFrame> => {
        currentLabel = request.label
        const cells = request.cells!
        const resolved = await readThroughSentinel({
          source: { rows, cols, write: (text) => applyWrites(text) },
          settled,
          prePaint: async () => renderFrame(),
          capture: async (resolve) => {
            const frame = renderFrame()
            const chosenOrigin = resolve({ frame, pixelGeometry })
            const rect = {
              x: chosenOrigin.origin.x + (cells.left - 1) * 7,
              y: chosenOrigin.origin.y + (cells.top - 1) * 17,
              width: (cells.right - cells.left + 1) * 7,
              height: (cells.bottom - cells.top + 1) * 17,
            }
            const ref = `frame-${++frameSeq}.png`
            return {
              kind: "pixels" as const,
              role: request.role,
              label: request.label,
              ref,
              capturedAt: "2026-12-31T05:00:00.000Z",
              pixelsDigest: createHash("sha256").update(frame.rgba).digest("hex"),
              regionDigest: digestRect(frame, rect),
              regionRectangle: rect,
            }
          },
          label: request.label,
          sentinel: { form: "basic", rgb: [192, 64, 190] },
          regions: [cells],
          reading: origin,
          cell: { width: 7, height: 17 },
          ...(forwardInsetEdgeColumns && request.insetEdgeColumns ? { insetEdgeColumns: true } : {}),
          deadline: Date.now() + 200,
        })
        return resolved
      },
    }

    const result = await probe!.term!(ctx)
    return { result, paintedSentinelCells }
  }

  // Without insetEdgeColumns (80ac713cde alone): modes.altscreen-1047 puts a sentinel on col 1 while on ?1047h -> RED.
  await expect(runMode1047(false)).rejects.toThrow("one box is 204 px in a 12x17 box, against a 7x17 cell at 0,69")

  // With insetEdgeColumns (Commit 3): all 3 parts pass cleanly and every alternate-screen sentinel stays off col 1 & col 80.
  const passed = await runMode1047(true)
  expect(passed.result.pass).toBe(true)
  expect(passed.result.observation?.outcome).toBe("supported")
  const altSentinels = passed.paintedSentinelCells.filter((cell) => cell.onAlternate)
  expect(altSentinels.length).toBeGreaterThan(0)
  for (const cell of altSentinels) {
    expect(cell.col, `${cell.label} painted col ${cell.col} on alternate screen`).toBeGreaterThanOrEqual(2)
    expect(cell.col, `${cell.label} painted col ${cell.col} on alternate screen`).toBeLessThanOrEqual(79)
  }
})

/**
 * #34529 Piece 40: Terminal.app runs 52982621521 and 52984321605 (erase.el-with-attrs).
 * Counter digit "4" sits at cell 3,1 (ink already present in `before` and unchanged in `after`),
 * sentinel lands at cell 3,3, and two faint overhang pixels of the digit appear at the left edge of
 * cell 3,2 (+0,10 #222835 and +0,11 #2b313d on background #212734).
 */
function runEdgeOverhangCase(options: {
  readonly digitInBefore: boolean
  readonly digitChangedInAfter?: boolean
  readonly extraPixelFurtherIn?: boolean
}) {
  const width = 160
  const height = 96
  const cellWidth = 8
  const cellHeight = 16
  const bg: readonly [number, number, number] = [0x21, 0x27, 0x34]
  const sentinelRgb: readonly [number, number, number] = [0xc0, 0x40, 0xbe]
  const inkRgb: readonly [number, number, number] = [0xee, 0xee, 0xee]
  const blankFrame = () => {
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < rgba.length; i += 4) rgba.set([bg[0], bg[1], bg[2], 255], i)
    return { width, height, rgba }
  }
  const setPx = (frame: CapturedFrame, x: number, y: number, rgb: readonly [number, number, number]) => {
    frame.rgba.set([rgb[0], rgb[1], rgb[2], 255], (y * width + x) * 4)
  }
  const paintCell = (frame: CapturedFrame, row: number, col: number, rgb: readonly [number, number, number]) => {
    const x0 = (col - 1) * cellWidth
    const y0 = (row - 1) * cellHeight
    for (let y = y0; y < y0 + cellHeight; y++) {
      for (let x = x0; x < x0 + cellWidth; x++) setPx(frame, x, y, rgb)
    }
  }
  const paintDigitIn3_1 = (frame: CapturedFrame, rgb: readonly [number, number, number]) => {
    // Ink inside cell 3,1 (x=0..7, y=32..47).
    for (let y = 36; y < 44; y++) setPx(frame, 5, y, rgb)
    for (let x = 2; x <= 6; x++) setPx(frame, x, 41, rgb)
  }

  // Regions cover rows 1..2 so the chooser picks row 3: with ink at 3,1, 3,2 is excluded by frameCellBlank,
  // so sentinel cell `a` lands at 3,3 (and `b` at 4,4). When there is no digit in 3,1, also mark 3,1 via
  // `avoid`? No — put the compared region on rows 1..2 and cols 1..2 of row 3? Keep cell 3,2 outside regions
  // so refuseIfTextWasCovered inspects cell 3,2 beside cell 3,3!
  // Put ink in 2,1..2,20 and compared region in rows 1..2; pass `avoid` on 3,1..3,2 so `a` ALWAYS lands at 3,3
  // whether or not 3,1 carries a digit!
  const before = blankFrame()
  if (options.digitInBefore) paintDigitIn3_1(before, inkRgb)

  let painted: Array<{ row: number; col: number }> = []
  const makeAfter = () => {
    const frame = blankFrame()
    if (options.digitInBefore) {
      paintDigitIn3_1(frame, inkRgb)
      if (options.digitChangedInAfter) setPx(frame, 3, 38, [0xaa, 0xbb, 0xcc])
    }
    for (const cell of painted) paintCell(frame, cell.row, cell.col, sentinelRgb)
    // Faint overhang pixels at left edge of cell 3,2 (x = 8, y = 32 + 10 and 32 + 11).
    setPx(frame, cellWidth + 0, 2 * cellHeight + 10, [0x22, 0x28, 0x35])
    setPx(frame, cellWidth + 0, 2 * cellHeight + 11, [0x2b, 0x31, 0x3d])
    if (options.extraPixelFurtherIn) {
      // One pixel further into cell 3,2 (+1,10 -> x = 9): beyond CELL_EDGE_TOLERANCE_PX = 1.
      setPx(frame, cellWidth + 1, 2 * cellHeight + 10, [0x22, 0x28, 0x35])
    }
    return frame
  }

  const settled = {
    origin: { x: 0, y: 0 },
    basis: "calibrated",
    pixelGeometry: { cellWidth, cellHeight, textWidth: width, textHeight: height },
    paintClasses: {
      background: { anchor: bg, members: new Set([(bg[0] << 16) | (bg[1] << 8) | bg[2]]) },
      sentinel: {
        anchor: sentinelRgb,
        members: new Set([(sentinelRgb[0] << 16) | (sentinelRgb[1] << 8) | sentinelRgb[2]]),
      },
    },
  }
  const writes: string[] = []
  const result = readThroughSentinel({
    source: {
      rows: 6,
      cols: 20,
      write: (text: string) => {
        writes.push(text)
        const cells = [...text.matchAll(/\x1b\[(\d+);(\d+)H(?:\x1b\[0m)?\x1b\[45m /g)].map((m) => ({
          row: Number(m[1]),
          col: Number(m[2]),
        }))
        painted = cells
      },
    },
    settled,
    prePaint: async () => before,
    capture: async (resolve) => resolve({ frame: makeAfter(), pixelGeometry: settled.pixelGeometry }),
    label: "erase.el-with-attrs: post-sequence target",
    sentinel: { form: "basic", rgb: sentinelRgb },
    regions: [{ top: 1, left: 1, bottom: 2, right: 20 }],
    avoid: { top: 3, left: 1, bottom: 3, right: 2 },
    reading: { x: 0, y: 0 },
    cell: { width: cellWidth, height: cellHeight },
    deadline: Date.now() + 200,
  })
  return { result, writes }
}

test("Piece 40: faint pixels within CELL_EDGE_TOLERANCE_PX of an unchanged inked neighbour pass; without ink, further in, or changed neighbour refuse", async () => {
  // 1. Faint edge pixels (+0,10 and +0,11 in 3,2) beside unchanged digit "4" in 3,1 -> goes through.
  const allowed = runEdgeOverhangCase({ digitInBefore: true })
  await expect(allowed.result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
  expect(allowed.writes[0]).toContain("\x1b[3;3H")

  // 2. Exact same faint pixels in 3,2 WITHOUT a digit in 3,1 -> refuses.
  const noDigit = runEdgeOverhangCase({ digitInBefore: false })
  await expect(noDigit.result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 3,3 looked empty, but text appeared beside it"),
  })

  // 3. Same strip PLUS one pixel further into 3,2 (+1,10) -> refuses.
  const furtherIn = runEdgeOverhangCase({ digitInBefore: true, extraPixelFurtherIn: true })
  await expect(furtherIn.result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 3,3 looked empty, but text appeared beside it"),
  })

  // 4. Neighbouring digit in 3,1 itself changed -> refuses.
  const digitChanged = runEdgeOverhangCase({ digitInBefore: true, digitChangedInAfter: true })
  await expect(digitChanged.result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 3,3 looked empty, but text appeared beside it"),
  })
})
