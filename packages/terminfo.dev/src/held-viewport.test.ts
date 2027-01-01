/**
 * @failure A Mac app's fading scroll bar left a held view open although its text stood still (cmux run 53027082485).
 * @level l1
 * @consumer createHeldViewportReader on a Mac window
 * @testonly none
 */
import { expect, test } from "vitest"
import { createHeldViewportReader, uniqueRowShift } from "./held-viewport.ts"

/** A bar shade per picture, drawn in the right column: 0 is no bar. `held` is the first line each held picture shows. */
async function read(bars: number[], held: number[] = [], bottomFirst: number[] = []) {
  let at = 0
  let scrolled = false
  const labels: string[] = []
  const reader = createHeldViewportReader({
    featureId: "scrollback.viewport-hold-output",
    route: () => ({
      route: "hosted cmux keys",
      press: async (step) => {
        scrolled = step === "pageUp"
      },
    }),
    geometry: () => ({ origin: { x: 0, y: 0 }, cell: { width: 1, height: 1 }, cols: 2, rows: 3, window: "fixture" }),
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 1000,
    captureRaw: async (label, _deadline, role) => {
      labels.push(label)
      const rgba = new Uint8Array(24)
      const first = scrolled ? (held.shift() ?? 1) : (bottomFirst.shift() ?? 2)
      const bar = bars[at++] ?? 0
      for (let row = 0; row < 3; row++) {
        rgba[row * 8] = first + row
        rgba[row * 8 + 4] = bar
      }
      return { recorded: { label, role, ref: String(at), capturedAt: at }, decoded: { rgba, width: 2, height: 3 } }
    },
  })
  return { result: await reader.read("pageUp", "numbered"), labels }
}

test("a view whose scroll bar fades out is read once two pictures in a row agree", async () => {
  // Bottom, then the bar at two shades, then gone; the way back shows it once more.
  const { result, labels } = await read([0, 90, 40, 0, 0, 90, 0])
  expect(result).toMatchObject({ status: "candidate", candidate: { shift: 1 } })
  expect(labels).toHaveLength(7)
  // The two held pictures are the ones that agreed.
  if (result.status !== "candidate") return
  expect(result.candidate.held.map((frame) => frame.recorded.ref)).toEqual(["4", "5"])
  expect(result.candidate.b1.recorded.ref).toBe("7")
})

test("a bar that stands still over the text isn't taken for the text", async () => {
  expect((await read([0, 90, 90, 0, 0])).result).toMatchObject({ status: "candidate", candidate: { shift: 1 } })
})

test("a quiet view takes no picture more than before", async () => {
  expect((await read([])).labels).toHaveLength(4)
})

test("a key that moves nothing is seen at once", async () => {
  const { result, labels } = await read([], [2, 2])
  expect(result).toMatchObject({ status: "unavailable", reason: "no-unique-shift" })
  expect(labels).toHaveLength(3)
})

test("a view that never rests, or a bottom that never comes back, stays open", async () => {
  const moving = await read([0, 1, 2, 3, 4, 5, 6])
  expect(moving.result).toMatchObject({ status: "unavailable", reason: "no-unique-shift" })
  expect(moving.labels).toHaveLength(7)
  const lost = await read([], [], [2, 1, 1, 1, 1, 1, 1])
  expect(lost.result).toMatchObject({ status: "unavailable", reason: "reference-mismatch" })
})

test("the row at the window's top edge may be cut off, and no other row may", () => {
  const lines = (first: number, count = 6) => Array.from({ length: count }, (_, n) => `line ${first + n}`)
  const bottom = lines(10)
  expect(uniqueRowShift(bottom, lines(7))).toBe(3)
  expect(uniqueRowShift(["line 10, cut", ...bottom.slice(1)], lines(7))).toBe(3)
  // Any other row that differs leaves no shift.
  expect(uniqueRowShift(["line 10", "line 11, cut", ...bottom.slice(2)], lines(7))).toContain("0 whole-row shifts")
  // With the cut row, one more matching row isn't enough.
  expect(uniqueRowShift(["line 10, cut", ...bottom.slice(1)], lines(6))).toContain("0 whole-row shifts")
  expect(uniqueRowShift(bottom, lines(5))).toBe(5)
  expect(uniqueRowShift(bottom, lines(30))).toContain("0 whole-row shifts")
})

test("excludeRightCols ignores Warp's floating jump-to-bottom button at the right edge while detecting the exact shift", async () => {
  let scrolled = false
  let at = 0
  const cols = 16
  const rows = 4
  const reader = createHeldViewportReader({
    featureId: "scrollback.accumulate",
    route: () => ({
      route: "warp wheel fixture",
      press: async (step) => {
        scrolled = step === "pageUp"
      },
    }),
    geometry: () => ({
      origin: { x: 0, y: 0 },
      cell: { width: 1, height: 1 },
      cols,
      rows,
      excludeRightCols: 4,
      window: "warp-fixture",
    }),
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 1000,
    captureRaw: async (label, _deadline, role) => {
      const rgba = new Uint8Array(cols * rows * 4)
      for (let i = 0; i < cols * rows; i++) rgba[i * 4 + 3] = 255
      const first = scrolled ? 1 : 2
      for (let row = 0; row < rows; row++) {
        rgba[(row * cols + 0) * 4] = first + row
        // Simulate Warp's floating ↓ button in the rightmost 3 columns of the bottom 2 rows only when scrolled.
        if (scrolled && row >= rows - 2) {
          for (let col = cols - 3; col < cols; col++) {
            rgba[(row * cols + col) * 4] = 220
          }
        }
      }
      at += 1
      return {
        recorded: { label, role, ref: `sha256:${String(at).padStart(64, "0")}`, capturedAt: at },
        decoded: { rgba, width: cols, height: rows },
      }
    },
  })
  const result = await reader.read("pageUp", "warp-jump-button")
  expect(result).toMatchObject({ status: "candidate", candidate: { shift: 1 } })
})

test("allowedHeldDigests commits only allowed digests and never stores an earlier Warp shell block", async () => {
  let scrolled = false
  let at = 0
  let committedHeld = 0
  const makeImage = (firstLine: number) => {
    const rgba = new Uint8Array(2 * 3 * 4)
    for (let i = 0; i < 6; i++) rgba[i * 4 + 3] = 255
    for (let row = 0; row < 3; row++) {
      rgba[row * 8] = firstLine + row
    }
    return { rgba, width: 2, height: 3 }
  }
  const reader = createHeldViewportReader({
    featureId: "erase.screen.scrollback",
    route: () => ({
      route: "warp wheel fixture",
      press: async (step) => {
        scrolled = step === "pageUp"
      },
    }),
    geometry: () => ({ origin: { x: 0, y: 0 }, cell: { width: 1, height: 1 }, cols: 2, rows: 3, window: "fixture" }),
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 1000,
    captureRaw: async (label, _deadline, role) => {
      at += 1
      return {
        recorded: { label, role, ref: `sha256:${String(at).padStart(64, "0")}`, capturedAt: at },
        decoded: makeImage(scrolled ? 99 : 10),
      }
    },
    acquireRaw: async (label, _deadline, role) => {
      const decoded = makeImage(scrolled ? 99 : 10)
      return {
        decoded,
        commit: async () => {
          if (scrolled) committedHeld += 1
          at += 1
          return {
            recorded: { label, role, ref: `sha256:${String(at).padStart(64, "0")}`, capturedAt: at },
            decoded,
          }
        },
      }
    },
  })
  const bottom = await reader.reference("bottom before ED3")
  expect(bottom.status).toBe("reference")
  if (bottom.status !== "reference") return
  // Earlier shell block (lines 99, 100, 101) is not in allowedHeldDigests: must NOT commit and must restore bottom.
  const rejected = await reader.read("pageUp", "after ED3", undefined, {
    allowedHeldDigests: [bottom.frame.regionDigest],
  })
  expect(rejected).toMatchObject({ status: "unavailable", reason: "no-unique-shift", restored: "bottom-pressed" })
  if (rejected.status === "unavailable") {
    expect(rejected.detail).toContain("picture not stored")
    expect(rejected.frames.every((f) => f.recorded.role !== "target")).toBe(true)
  }
  expect(committedHeld).toBe(0)
  expect(scrolled).toBe(false)

  // Missing acquireRaw fails closed when allowedHeldDigests is requested.
  const noAcquire = createHeldViewportReader({
    featureId: "erase.screen.scrollback",
    route: () => ({ route: "warp wheel fixture", press: async () => {} }),
    geometry: () => ({ origin: { x: 0, y: 0 }, cell: { width: 1, height: 1 }, cols: 2, rows: 3, window: "fixture" }),
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 1000,
    captureRaw: async (label, _deadline, role) => ({
      recorded: { label, role, ref: "sha256:" + "1".repeat(64), capturedAt: 1 },
      decoded: makeImage(10),
    }),
  })
  const refused = await noAcquire.read("pageUp", "no-acquire", undefined, { allowedHeldDigests: ["sha256:x"] })
  expect(refused).toMatchObject({ status: "unavailable", reason: "capture-failed" })
})
