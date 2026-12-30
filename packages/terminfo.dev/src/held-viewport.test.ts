/**
 * @failure An app's own hint over the grid makes a scrolled view unreadable, and every scroll row after it stays open.
 * @level l1
 * @consumer the scroll rows of Cursor on GitHub's Mac.
 * @testonly none
 */
import { expect, test } from "vitest"
import type { ViewportScroll } from "@terminfo/probe-defs"
import { createHeldViewportReader } from "./held-viewport.ts"

const ROWS = 6
const COLS = 4

/** One pixel per cell; each line of text has its own colours, and a hint paints over the two lowest rows. */
function screen(options: { hints: number; passingHintMs?: number }) {
  let up = false
  let holds = 0
  let taken = 0
  const picture = () => {
    const rgba = new Uint8Array(ROWS * COLS * 4)
    const covered = up && holds <= options.hints
    for (let row = 0; row < ROWS; row++) {
      const line = covered && row >= ROWS - 2 ? 90 + row : 10 + row - (up ? 3 : 0)
      for (let col = 0; col < COLS; col++) rgba.set([line, col * 9, line + col, 255], (row * COLS + col) * 4)
    }
    return { width: COLS, height: ROWS, rgba }
  }
  const route: ViewportScroll = {
    route: "a route",
    press: async (key) => {
      up = key !== "bottom"
      if (up) holds += 1
    },
  }
  const reader = createHeldViewportReader({
    featureId: "scrollback.accumulate",
    route: () => route,
    geometry: () => ({ origin: { x: 0, y: 0 }, cell: { width: 1, height: 1 }, cols: COLS, rows: ROWS, window: "1" }),
    captureRaw: async (label, _deadline, role = "control") => {
      taken += 1
      return {
        recorded: { ref: `sha256:${String(taken).padStart(64, "0")}`, capturedAt: taken, role, label, kind: "pixels" },
        decoded: picture(),
      } as never
    },
    mark: () => ({ mode: "live", started: 0, unsettled: 0, abandoned: false }) as never,
    timeoutMs: 1000,
    ...(options.passingHintMs !== undefined && { passingHintMs: options.passingHintMs }),
  })
  return { read: () => reader.read("pageUp", "after growth"), holds: () => holds }
}

test("a hint that goes away by itself: the view is read once more and its shift counts", async () => {
  const app = screen({ hints: 1, passingHintMs: 1 })
  expect(await app.read()).toMatchObject({ status: "candidate", candidate: { shift: 3 } })
  expect(app.holds()).toBe(2)
})

test("a view that stays covered is read twice, no more, and keeps every picture", async () => {
  const app = screen({ hints: 9, passingHintMs: 1 })
  const reading = await app.read()
  expect(reading).toMatchObject({ status: "unavailable", reason: "no-unique-shift", restored: "bottom-pressed" })
  expect(reading.status === "unavailable" && reading.frames).toHaveLength(6)
  await app.read()
  expect(app.holds()).toBe(3)
})

test("an app without such a hint is read once", async () => {
  const app = screen({ hints: 1 })
  expect(await app.read()).toMatchObject({ status: "unavailable", reason: "no-unique-shift" })
  expect(app.holds()).toBe(1)
})
