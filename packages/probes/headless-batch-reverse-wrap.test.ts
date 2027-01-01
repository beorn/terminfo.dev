/**
 * @failure cursor.reverse-wrap must run both a soft-wrapped line and a hard line break (CR LF, on rows 5-6 when
 *   the screen fits) through the real library collector, deciding Yes when either is switched by mode 45, No only
 *   when both are unchanged, and leaving wrong-way-round or unexpected positions open (#34529).
 * @level l1
 * @consumer The library collector (`collectBatch`) for `cursor.reverse-wrap`.
 * @testonly none
 */
import type { TerminalBackend } from "@termless/core"
import { createVt100Backend } from "@termless/vt100"
import { createVtermBackend } from "@termless/vterm"
import { createXtermBackend } from "@termless/xtermjs"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { collectBatch } from "./headless-batch.ts"

const reverseWrap = ALL_PROBES.find((entry) => entry.id === "cursor.reverse-wrap")!

function scriptedBackend(cursors: ReadonlyArray<{ x: number; y: number }>): TerminalBackend {
  const base = createXtermBackend()
  const queue = [...cursors]
  base.getCursor = () => {
    const next = queue.shift()
    if (!next) throw new Error("unexpected extra getCursor() call")
    return { x: next.x, y: next.y, visible: true, style: "block" }
  }
  return base
}

test("real libraries through collectBatch: xtermjs decides on wrapped line, vterm on both, vt100 stays No", async () => {
  const xterm = await collectBatch(async () => createXtermBackend(), "xtermjs", [reverseWrap])
  expect(xterm.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "supported" }])
  expect(JSON.parse(xterm.assertions[0]!.observed!)).toMatchObject({
    decidedBy: "wrapped line",
    hardRows: [5, 6],
  })
  expect(JSON.parse(xterm.assertions[0]!.observed!).hardPlace).toBeUndefined()

  const vterm = await collectBatch(async () => createVtermBackend(), "vterm", [reverseWrap])
  expect(vterm.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "supported" }])
  expect(JSON.parse(vterm.assertions[0]!.observed!)).toMatchObject({
    decidedBy: "both",
    hardPlace: "last column",
    hardRows: [5, 6],
  })

  const vt100 = await collectBatch(async () => createVt100Backend(), "vt100", [reverseWrap])
  expect(vt100.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "unsupported" }])
  expect(JSON.parse(vt100.assertions[0]!.observed!)).toMatchObject({ hardRows: [5, 6] })
})

test("through collectBatch: iTerm2-like behavior (always-back on wrap, switched on line break to after text) grades Yes", async () => {
  const batch = await collectBatch(
    async () =>
      scriptedBackend([
        { x: 0, y: 0 }, // start
        { x: 1, y: 1 }, // wrapped
        { x: 79, y: 0 }, // wrapped set -> back
        { x: 1, y: 1 }, // rewrapped
        { x: 79, y: 0 }, // wrapped reset -> also back
        { x: 0, y: 5 }, // hard break set (row 6 col 1)
        { x: 3, y: 4 }, // hard set -> row 5 col 4 (after "ABC")
        { x: 0, y: 5 }, // hard break reset (row 6 col 1)
        { x: 0, y: 5 }, // hard reset -> stayed at row 6 col 1
      ]),
    "iterm2-like-lib",
    [reverseWrap],
  )
  expect(batch.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "supported" }])
  expect(JSON.parse(batch.assertions[0]!.observed!)).toMatchObject({
    decidedBy: "line break",
    hardPlace: "after text",
    hardRows: [5, 6],
  })
})

test("through collectBatch: always-back in both cases grades No", async () => {
  const batch = await collectBatch(
    async () =>
      scriptedBackend([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 79, y: 0 },
        { x: 1, y: 1 },
        { x: 79, y: 0 },
        { x: 0, y: 5 },
        { x: 79, y: 4 },
        { x: 0, y: 5 },
        { x: 79, y: 4 },
      ]),
    "always-back-lib",
    [reverseWrap],
  )
  expect(batch.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "unsupported" }])
  expect(JSON.parse(batch.assertions[0]!.observed!)).toMatchObject({
    hardPlace: "last column",
    hardRows: [5, 6],
  })
})

test.each([
  [
    "reset goes back while set stays (wrong way round)",
    [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 }, // wrapped set stayed
      { x: 1, y: 1 },
      { x: 79, y: 0 }, // wrapped reset went back
      { x: 0, y: 5 },
      { x: 0, y: 5 },
      { x: 0, y: 5 },
      { x: 0, y: 5 },
    ],
    /reset the cursor went back and with it set it stayed/i,
  ],
  [
    "cursor lands somewhere else on the line break",
    [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 79, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
      { x: 0, y: 5 },
      { x: 2, y: 4 }, // col 3 in row 5, neither col 4 (after "ABC") nor col 80 (last column)
      { x: 0, y: 5 },
      { x: 0, y: 5 },
    ],
    /unexpected position/i,
  ],
] as const)("through collectBatch: %s stays open (inconclusive)", async (_label, cursors, reason) => {
  const batch = await collectBatch(async () => scriptedBackend(cursors), "open-lib", [reverseWrap])
  expect(batch.observations).toMatchObject([
    { featureId: "cursor.reverse-wrap", outcome: "inconclusive", reason: "insufficient-evidence", note: reason },
  ])
  expect(batch.results).toMatchObject([{ featureId: "cursor.reverse-wrap", status: "probe-invalid", reason }])
  expect(batch.assertions).toEqual([])
})
