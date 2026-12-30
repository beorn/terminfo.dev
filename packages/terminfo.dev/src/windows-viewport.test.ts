/**
 * @failure Identical pictures can hide a changed console buffer position on Windows.
 * @level l1
 * @consumer createHeldViewportReader on the owned conhost window
 * @testonly none
 */
import { expect, test } from "vitest"
import { WINDOWS_CONHOST_VIEWPORT_ROUTE } from "@terminfo/probe-defs"
import { createHeldViewportReader } from "./held-viewport.ts"

// Three rows, two pixels per row. Number the left pixels and leave the right black.
async function read(positions: number[] | undefined, moved = true) {
  const steps: string[] = []
  let capture = 0
  const reader = createHeldViewportReader({
    featureId: "scrollback.accumulate",
    route: () => ({
      route: WINDOWS_CONHOST_VIEWPORT_ROUTE,
      press: async (step) => {
        steps.push(step)
      },
    }),
    geometry: () => ({
      origin: { x: 0, y: 0 },
      cell: { width: 1, height: 1 },
      cols: 2,
      rows: 3,
      window: "fixture",
    }),
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 1000,
    readConsoleWindow:
      positions &&
      (async () => {
        const top = positions.shift()
        if (top === undefined) throw new Error("unexpected buffer read")
        return { top, bottom: top + 2, left: 0, right: 1, bufferRows: 9001, cursorRow: top + 2 }
      }),
    captureRaw: async (label, _deadline, role) => {
      const rgba = new Uint8Array(24)
      const first = role === "target" && moved ? 1 : 2
      for (let row = 0; row < 3; row++) rgba[row * 8] = first + row
      const capturedAt = ++capture
      return {
        recorded: { label, role, ref: String(capturedAt), capturedAt },
        decoded: { rgba, width: 2, height: 3 },
      }
    },
  })
  const result = await reader.read("pageUp", "numbered")
  expect(steps).toEqual(positions ? ["pageUp", "bottom"] : [])
  return result
}

test("a console cannot be graded on pictures alone", async () => {
  expect(await read(undefined)).toMatchObject({ status: "unavailable", reason: "capture-failed" })
})

test("the console and both pictures agree on a one-line shift and an exact return", async () => {
  expect(await read([5, 5, 4, 4, 4, 4, 5, 5])).toMatchObject({ status: "candidate", candidate: { shift: 1 } })
})

test.each([
  [5, 5, 4, 3, 4, 4, 5, 5],
  [5, 5, 3, 3, 4, 4, 5, 5],
  [5, 5, 4, 4, 3, 3, 5, 5],
  [5, 5, 4, 4, 4, 4, 6, 6],
])(
  "refuse a console position that moved during a picture or contradicts it (%s,%s,%s,%s,%s,%s,%s,%s)",
  async (...tops) => {
    expect(await read(tops)).toMatchObject({ status: "unavailable", detail: expect.stringMatching(/console/) })
  },
)

test("only unchanged console positions can support the unchanged-picture result", async () => {
  expect(await read(Array(8).fill(5), false)).toMatchObject({ reason: "no-unique-shift" })
  expect(await read([5, 5, 4, 4, 4, 4, 5, 5], false)).toMatchObject({ reason: "reference-mismatch" })
  expect(await read([5, 5, 5, 5, 5, 5, 6, 6], false)).toMatchObject({ reason: "reference-mismatch" })
})
