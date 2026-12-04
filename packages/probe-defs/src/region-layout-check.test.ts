/**
 * @failure A region crop that lands on window chrome after calibration (Warp's command header over
 *   rows 1-3, 33000) is reported as "cause not determined" or as two unrelated reasons, instead of
 *   naming that the window layout moved since calibration; or the layout check changes a verdict,
 *   leaves its sentinel painted, or rewrites the sentence on a window that did not move.
 * @level l1
 * @consumer Region readback reasons on app runs (terminfo.dev results for Warp and every pixel app).
 * @testonly none
 */
import { expect, test } from "vitest"
import { editingProbes } from "./editing.ts"
import { awaitPaintWitness, layoutSinceCalibration, originFromSentinel, type RegionCapture } from "./region-readback.ts"
import type { CaptureLocated, CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const CELL = { width: 8, height: 16 }
const ORIGIN = { x: 17, y: 46 }
const SENTINEL_RGB = [255, 136, 255] as const
/** Warp's measured shift: the command header pushes the probe's rows 80 px (5 rows) down. */
const WARP_SHIFT = 80

type Located = CaptureLocated | null | "omitted"

function crop(region: { top: number; left: number; bottom: number; right: number }) {
  return {
    x: ORIGIN.x + (region.left - 1) * CELL.width,
    y: ORIGIN.y + (region.top - 1) * CELL.height,
    width: (region.right - region.left + 1) * CELL.width,
    height: (region.bottom - region.top + 1) * CELL.height,
  }
}

/** The witness cell 3,1's calibrated crop shifted by `dy`, as one solid cell block. */
function blockAt(dy: number): CaptureLocated {
  const at = crop({ top: 3, left: 1, bottom: 3, right: 1 })
  return { box: { ...at, y: at.y + dy }, pixels: CELL.width * CELL.height }
}

/**
 * A calibrated pixel window whose compared cells never move and whose witness cell shows the last
 * glyph written, so editing.delete-chars reaches the same-cells reason; a locate request (no cells)
 * answers `located`.
 */
function calibratedSource(
  located: Located | ((paintedCell: string) => Located),
  fixture: { witnessInk?: boolean; restoreDiffers?: boolean; cprSilent?: boolean } = {},
) {
  const writes: string[] = []
  const locates: CaptureRequest[] = []
  const captures: CaptureRequest[] = []
  const cellReads: string[] = []
  let reads = 0
  const context: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    rows: 24,
    cols: 80,
    write: (sequence) => writes.push(sequence),
    queryCursorPosition: async () => (fixture.cprSilent === true ? null : { row: 2, col: 1 }),
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    async queryWithSentinelOutcome(sequence) {
      if (sequence === "\x1b[16t") {
        return { match: ["\x1b[6;16;8t", "16", "8"], reason: "reply", raw: "", rawBase64: "" }
      }
      if (sequence === "\x1b[14t") {
        return { match: ["\x1b[4;384;640t", "384", "640"], reason: "reply", raw: "", rawBase64: "" }
      }
      return { match: null, reason: "timeout", raw: "", rawBase64: "" }
    },
    queryMode: async () => null,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "measured by complete raster calibration",
      sentinel: { form: "basic", rgb: SENTINEL_RGB },
    },
  }
  context.capture = async (request) => {
    captures.push(request)
    reads += 1
    const frame: ObservationFrame = {
      role: request.role,
      label: request.label,
      capturedAt: reads,
      ref: `sha256:${String(reads % 10).repeat(64)}`,
    }
    if (request.locate) {
      locates.push(request)
      // The cell the layout check painted, from its last paint write (a CUP to the cell, then the paint).
      const painted = writes.filter((entry) => entry.includes("\x1b[0m\x1b[45m")).at(-1)
      const cell =
        painted
          ?.match(/^\x1b\[(\d+);(\d+)H/)
          ?.slice(1)
          .join(",") ?? ""
      const answer = typeof located === "function" ? located(cell) : located
      return { ...frame, pixelsDigest: `sha256:layout-${reads}`, ...(answer === "omitted" ? {} : { located: answer }) }
    }
    const region = request.cells!
    const key = `${region.top},${region.left},${region.bottom},${region.right}`
    cellReads.push(request.label)
    const witness = key === "3,1,3,1"
    const witnessWrite = writes.filter((entry) => /^\x1b\[\d+;\d+H.$/.test(entry)).at(-1)
    const content = witness ? (witnessWrite?.slice(-1) ?? "") : "unmoving"
    // The guard's frame and the restore's frame read the same cell, so they agree unless the fixture
    // says the clear did not reproduce it.
    const afterRestore = request.label.endsWith("witness restored")
    const digestContent = witness && afterRestore && fixture.restoreDiffers ? "damaged" : content
    const inkCount = witness && fixture.witnessInk ? 12 : 0
    return {
      ...frame,
      regionDigest: `sha256:${key}|${digestContent}`,
      pixelsDigest: `sha256:frame|${digestContent}`,
      rendering: {
        background: "#1a1a1a",
        inkColour: inkCount > 0 ? "#ffffff" : "#1a1a1a",
        inkCount,
        contrast: inkCount > 0 ? 200 : 0,
      },
      regionRectangle: crop(region),
    }
  }
  return { context, writes, locates, captures, cellReads }
}

async function sameCellsNote(
  located: Located | ((paintedCell: string) => Located),
  fixture: { witnessInk?: boolean; restoreDiffers?: boolean; cprSilent?: boolean } = {},
) {
  const source = calibratedSource(located, fixture)
  const probe = editingProbes.find((entry) => entry.id === "editing.delete-chars")!
  const result = await probe.term!(source.context)
  return { result, note: String(result.observation?.note), ...source }
}

test("a sentinel located on this frame gives the exact origin its crop must use (33000)", () => {
  // The window sits five rows (80 px) lower than calibration: the sentinel painted at 3,1 is found there,
  // so the origin the crop needs is the found box minus the two rows above it, not calibration's origin.
  const located = blockAt(WARP_SHIFT)
  expect(originFromSentinel(located, { row: 3, col: 1 }, CELL)).toEqual({ x: ORIGIN.x, y: ORIGIN.y + WARP_SHIFT })
  // An unmoved window reproduces calibration's own origin, which is what keeps a no-change verdict honest.
  expect(originFromSentinel(blockAt(0), { row: 3, col: 1 }, CELL)).toEqual(ORIGIN)
  // A cell other than the first proves the grid term: painting at 3,2 implies the same origin.
  const atThreeTwo = { box: crop({ top: 3, left: 2, bottom: 3, right: 2 }), pixels: CELL.width * CELL.height }
  expect(originFromSentinel(atThreeTwo, { row: 3, col: 2 }, CELL)).toEqual(ORIGIN)
  // Exact arithmetic: one pixel of movement stays one pixel. No rounding, no fitted correction.
  const nudged = { box: { ...located.box, x: located.box.x + 1 }, pixels: located.pixels }
  expect(originFromSentinel(nudged, { row: 3, col: 1 }, CELL)).toEqual({ x: ORIGIN.x + 1, y: ORIGIN.y + WARP_SHIFT })
})

test("a same-cells read on a window whose layout moved after calibration names the move (33000)", async () => {
  const { result, note, writes, locates } = await sameCellsNote(blockAt(WARP_SHIFT))
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(note).toContain("seed frame and the expected frame read the same cells, so this run cannot separate them; ")
  expect(note).toContain(
    "window layout moved since calibration: calibration's sentinel painted at cell 3,1 landed at 17,158, 0,80 px from its calibrated crop at 17,78",
  )
  expect(locates.map((request) => request.locate)).toEqual([{ rgb: SENTINEL_RGB }])
  // Calibration's own paint at the witness cell, then that cell restored, each ending with a CUP back to
  // the cursor position CPR reported before the paint (#39207: ESC 7/ESC 8 is on no closed list).
  const paint = writes.indexOf("\x1b[3;1H\x1b[0m\x1b[45m \x1b[0m\x1b[2;1H")
  expect(paint).toBeGreaterThan(-1)
  expect(writes[paint + 1]).toBe("\x1b[3;1H\x1b[0m \x1b[2;1H")
})

// #39207: ESC 7/ESC 8 is on no window-basis closed list, so a window cell that reaches this check could
// never be admitted while it saved and restored the cursor that way.
test("the check never writes ESC 7/ESC 8, and a terminal silent on CPR paints nothing and is named (#39207)", async () => {
  const moved = await sameCellsNote(blockAt(WARP_SHIFT))
  expect(moved.writes.some((entry) => entry.includes("\x1b7") || entry.includes("\x1b8"))).toBe(false)
  const layoutCaptures = moved.captures.filter((request) => request.label.includes("layout check"))
  expect(layoutCaptures).toHaveLength(3)
  for (const request of layoutCaptures) expect(request.restoreAfterPaint, request.label).toBe("\x1b[2;1H")
  const silent = await sameCellsNote(blockAt(WARP_SHIFT), { cprSilent: true })
  expect(silent.note).toContain(
    "layout not re-checked: the terminal did not report its cursor position, so the paint could not be put back",
  )
  expect(silent.writes.some((entry) => entry.includes("\x1b[45m"))).toBe(false)
  expect(silent.locates).toEqual([])
  expect(silent.captures.filter((request) => request.label.includes("layout check"))).toEqual([])
})

test("a witness cell that already holds ink is not painted, and the reason says so (34243)", async () => {
  // The witness cell is the probe's own output, so the old check painted over the glyph and then
  // restored a blank: damage the reason never named. Now the cell is read first and the check declines.
  const { result, note, writes, locates } = await sameCellsNote(blockAt(0), { witnessInk: true })
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(note).toContain("layout not re-checked: the witness cell holds ink")
  // Nothing was painted: no sentinel locate was asked for and no calibration paint or clear was written.
  expect(locates).toEqual([])
  expect(writes.some((entry) => entry.includes("\x1b[45m"))).toBe(false)
})

test("a witness cell the check painted is read back after the clear and restored byte-identically (34243)", async () => {
  const { note, cellReads, writes } = await sameCellsNote(blockAt(WARP_SHIFT))
  // The cell is read before the paint and again after the clear, so the restore is proved, not assumed.
  expect(cellReads.filter((label) => label.includes("witness before paint"))).toHaveLength(1)
  expect(cellReads.filter((label) => label.includes("witness restored"))).toHaveLength(1)
  // The check itself still says what it said about the moved window.
  expect(note).toContain("window layout moved since calibration")
  const paint = writes.indexOf("\x1b[3;1H\x1b[0m\x1b[45m \x1b[0m\x1b[2;1H")
  expect(writes[paint + 1]).toBe("\x1b[3;1H\x1b[0m \x1b[2;1H")
})

test("the check writes no cursor-visibility sequence of its own: the capture lifecycle owns it (34243)", async () => {
  // The run's lifecycle hides the cursor once before any crop and shows it once at the end. A second
  // writer here could not see that state: hiding again is redundant, and showing it on return
  // re-exposes the cursor for every capture the probe still has ahead (@dev/11 peer read).
  const { writes } = await sameCellsNote(blockAt(WARP_SHIFT))
  expect(writes.filter((entry) => entry === "\x1b[?25l")).toHaveLength(1)
  expect(writes.filter((entry) => entry === "\x1b[?25h")).toHaveLength(1)
})

test("a failed locate skips the restore read: an unknown window cannot prove a restore (34243)", async () => {
  // The restore comparison only means something on a window whose sentinel was found; after a failed
  // locate the crop measures the move, not the clear, so the check spends no second shot on it.
  const { note, cellReads } = await sameCellsNote(null)
  expect(note).toContain("probe text not in view")
  expect(cellReads.filter((label) => label.includes("witness before paint"))).toHaveLength(1)
  expect(cellReads.filter((label) => label.includes("witness restored"))).toEqual([])
}, 20_000)

test("a witness cell that did not come back byte-identically is named, never assumed (34243)", async () => {
  const { result, note } = await sameCellsNote(blockAt(0), { restoreDiffers: true })
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(note).toContain("was not restored byte-identically")
})

test("on a window that did not move, the same-cells sentence is today's, unchanged (33000 control)", async () => {
  // Each painted cell is found in its own calibrated crop: the witness 3,1 and, since 33644, the compared region's 1,1.
  const inPlace = (cell: string): Located =>
    cell === "3,1"
      ? blockAt(0)
      : { box: crop({ top: 1, left: 1, bottom: 1, right: 1 }), pixels: CELL.width * CELL.height }
  const { note, locates } = await sameCellsNote(inPlace)
  expect(locates).toHaveLength(2)
  expect(note).toBe(
    "editing.delete-chars: the seed frame and the expected frame read the same cells, so this run cannot separate them",
  )
})

test("a same-cells read whose witness is in view but whose compared region is covered names the region (33644)", async () => {
  // Warp run 43089755106: the header covers rows 1-3; the witness (row 3 here) is found in place, the
  // region's first cell 1,1 is nowhere in the window.
  const { result, note, locates, writes } = await sameCellsNote((cell) => (cell === "3,1" ? blockAt(0) : null))
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(note).toContain(
    "read the same cells, so this run cannot separate them; probe text not in view: calibration's sentinel painted at cell 1,1 is nowhere in the window",
  )
  // One locate for the witness, then the region check polls until its timeout before saying "not in view".
  expect(locates.length).toBeGreaterThan(1)
  // The region cell is painted and restored the same way the witness cell is.
  const paint = writes.indexOf("\x1b[1;1H\x1b[0m\x1b[45m \x1b[0m\x1b[2;1H")
  expect(paint).toBeGreaterThan(-1)
  expect(writes[paint + 1]).toBe("\x1b[1;1H\x1b[0m \x1b[2;1H")
}, 20_000)

test.each<[string, Located, string]>([
  [
    "the sentinel is nowhere in the window",
    null,
    "probe text not in view: calibration's sentinel painted at cell 3,1 is nowhere in the window",
  ],
  [
    "the colour is scattered, not one cell block",
    { box: { x: 17, y: 78, width: 8, height: 96 }, pixels: 128 },
    "sentinel found but not as one cell block: 128 px in a 8x96 box at 17,78, against a 8x16 cell painted at cell 3,1",
  ],
  [
    "the block is the wrong size",
    { box: { x: 17, y: 158, width: 16, height: 16 }, pixels: 256 },
    "sentinel found but not as one cell block: 256 px in a 16x16 box at 17,158",
  ],
  [
    "the arm returned no located field",
    "omitted",
    "layout check unanswered: the capture arm returned no located field",
  ],
])(
  "%s: its own reason, never an offset guess",
  async (_name, located, clause) => {
    const { result, note } = await sameCellsNote(located)
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(note).toContain(clause)
    expect(note).not.toContain("window layout moved")
    // An absent sentinel waits out the probe's own paint timeout before it says so.
  },
  20_000,
)

test("a run whose calibration recorded no sentinel runs no check and writes nothing for it", async () => {
  const writes: string[] = []
  const clause = await layoutSinceCalibration({
    ctx: {
      write: (text) => writes.push(text),
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      capture: async () => {
        throw new Error("no capture expected")
      },
      captureGeometry: {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
        source: "measured by complete raster calibration",
      },
    },
    label: "fixture",
    cell: { row: 3, col: 1 },
    calibratedCrop: crop({ top: 3, left: 1, bottom: 3, right: 1 }),
    timeoutMs: 10,
    pollMs: 1,
  })
  expect(clause).toBeUndefined()
  expect(writes).toEqual([])
})

// #34932 (@cto 34932-reverse-seam-ruling-2325 item 4): a layout check of a read taken under the reverse
// screen mode repaints and looks for the sentinel calibration witnessed under that mode, and every frame it
// takes asks for that mode. A run with no reverse witness says so instead of checking the normal colour.
test("a reverse screen layout check without a witnessed reverse sentinel names that and takes nothing", async () => {
  const writes: string[] = []
  const clause = await layoutSinceCalibration({
    ctx: {
      write: (text) => writes.push(text),
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      capture: async () => {
        throw new Error("no capture expected")
      },
      captureGeometry: {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
        source: "measured by complete raster calibration",
        sentinel: { form: "basic", rgb: [255, 0, 255] },
      },
    },
    label: "fixture",
    cell: { row: 3, col: 1 },
    calibratedCrop: crop({ top: 3, left: 1, bottom: 3, right: 1 }),
    timeoutMs: 10,
    pollMs: 1,
    screenMode: "reverse",
  })
  expect(clause).toBe("layout not re-checked: this run's calibration witnessed no reverse screen sentinel to repaint")
  expect(writes).toEqual([])
})

test("a reverse screen layout check looks for the reverse sentinel, and every frame it takes asks for the mode", async () => {
  const requests: Array<{ screenMode?: string; locate?: { rgb: readonly [number, number, number] } }> = []
  const clause = await layoutSinceCalibration({
    ctx: {
      now: () => Date.now(),
      write: () => {},
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      capture: async (request) => {
        requests.push(request)
        const frame = {
          kind: "pixels",
          role: request.role,
          label: request.label,
          capturedAt: 1,
          ref: `sha256:${"0".repeat(64)}`,
        }
        return (
          request.locate
            ? { ...frame, located: null }
            : { ...frame, regionDigest: "witness", rendering: { inkCount: 0, background: "0,0,0" } }
        ) as never
      },
      captureGeometry: {
        geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
        source: "measured by complete raster calibration",
        sentinel: { form: "basic", rgb: [255, 0, 255] },
        reverseSentinel: { form: "basic", rgb: [10, 20, 30] },
      },
    },
    label: "fixture",
    cell: { row: 3, col: 1 },
    calibratedCrop: crop({ top: 3, left: 1, bottom: 3, right: 1 }),
    timeoutMs: 10,
    pollMs: 1,
    screenMode: "reverse",
  })
  expect(clause).toContain("probe text not in view")
  expect(requests.length).toBeGreaterThan(1)
  expect(requests.every((request) => request.screenMode === "reverse")).toBe(true)
  expect(
    requests.filter((request) => request.locate).every((request) => request.locate?.rgb.join() === "10,20,30"),
  ).toBe(true)
})

/** A witness that never changes while the whole frame does: Warp's ticking header timer. */
function stillWitness(frameMoves: boolean) {
  let reads = 0
  const rectangle = crop({ top: 3, left: 1, bottom: 3, right: 1 })
  const capture = (): RegionCapture => {
    reads += 1
    return {
      regionDigest: "sha256:slash-of-bin-bash",
      pixelsDigest: frameMoves ? `sha256:timer-${reads}` : "sha256:frame",
      regionRectangle: rectangle,
      frame: { role: "control", label: "witness", capturedAt: reads, ref: `sha256:${"a".repeat(64)}` },
    }
  }
  return { baseline: capture(), read: async () => capture() }
}

test("a witness timeout while the frame moved takes the layout clause in place of 'cause not determined'", async () => {
  const { baseline, read } = stillWitness(true)
  const options = {
    read,
    // The helper is handed the live clock, as a live source's `now` is.
    now: () => Date.now(),
    id: "charsets.dec-line-drawing",
    label: "charsets.dec-line-drawing: pre-edit seed",
    witnessCell: { top: 3, left: 1, bottom: 3, right: 1 },
    baseline,
    timeoutMs: 20,
    pollMs: 1,
  }
  const moved = await awaitPaintWitness({
    ...options,
    layout: async () => "window layout moved since calibration: fixture",
  })
  expect("witness" in moved).toBe(false)
  expect(String((moved as { observation?: { note?: string } }).observation?.note)).toMatch(
    /witness cell 3,1 unchanged for 20 ms after .* while the frame changed; window layout moved since calibration: fixture$/,
  )
  const unchecked = await awaitPaintWitness(options)
  expect(String((unchecked as { observation?: { note?: string } }).observation?.note)).toMatch(
    /; cause not determined$/,
  )
})

test("the layout check never runs when the frame stood still or on a roundtrip return", async () => {
  let calls = 0
  const layout = async () => {
    calls += 1
    return "should not appear"
  }
  const still = stillWitness(false)
  await awaitPaintWitness({
    read: still.read,
    now: () => Date.now(),
    id: "fixture",
    label: "fixture",
    witnessCell: { top: 3, left: 1, bottom: 3, right: 1 },
    baseline: still.baseline,
    timeoutMs: 10,
    pollMs: 1,
    layout,
  })
  const moving = stillWitness(true)
  await awaitPaintWitness({
    read: moving.read,
    now: () => Date.now(),
    id: "fixture",
    label: "fixture",
    witnessCell: { top: 3, left: 1, bottom: 3, right: 1 },
    baseline: moving.baseline,
    timeoutMs: 10,
    pollMs: 1,
    expectedDigest: "sha256:never",
    layout,
  })
  expect(calls).toBe(0)
})
