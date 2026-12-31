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
