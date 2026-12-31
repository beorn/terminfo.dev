/**
 * @failure Kitty 0.51.1 reports CPR row 2, col 1 after a DECAWM-reset overflow write that its screen shows held at
 *   the margin (run ccc42fc488b66738dd5d8fb5b5a34108), so a working auto-wrap read PROBE INVALID.
 * @level l1
 * @consumer modes.auto-wrap and text.wrap app arms (#44173 (b), @cpo/term)
 * @testonly none
 */
import { expect, test } from "vitest"
import { controlledWrapEffect } from "./modes.ts"
import type { TermProbeSource } from "./types.ts"

type Reading = readonly [row: number, col: number]

const graded = async (cols: number, reset: Reading, set: Reading, resetAgain: Reading, setAgain: Reading = set) => {
  const replies: Reading[] = [[1, 1], [1, cols], reset, set, resetAgain, setAgain]
  const ctx = {
    kind: "live",
    rows: 24,
    cols,
    write: () => {},
    queryCursorPosition: async () => {
      const [row, col] = replies.shift()!
      return { row, col }
    },
  } as Pick<TermProbeSource, "kind" | "rows" | "cols" | "write" | "queryCursorPosition"> as TermProbeSource
  const result = await controlledWrapEffect(ctx, 1)
  return {
    outcome: "observation" in result ? result.observation?.outcome : result.tests?.[0]?.status,
    note: result.note,
  }
}

test.each([
  ["Kitty 0.51.1 raw replies", [2, 1], [2, 2], [2, 1], [2, 2], "supported", true],
  ["the reference reading", [1, 61], [2, 2], [1, 61], [2, 2], "supported", false],
  ["one column past the edge (VS Code / Cursor xterm.js)", [1, 62], [2, 2], [1, 62], [2, 2], "supported", false],
  ["two columns past the edge stays invalid", [1, 63], [2, 2], [1, 63], [2, 2], "probe-invalid", false],
  ["short of the right margin stays invalid", [1, 60], [2, 2], [1, 60], [2, 2], "probe-invalid", false],
  ["row 2, col 1 without a wrapping set", [2, 1], [1, 61], [2, 1], [1, 61], "probe-invalid", false],
  ["a set that wraps only once does not pass", [1, 62], [2, 2], [1, 62], [1, 62], "unsupported", false],
  ["a reset that wraps on the repeat does not pass", [1, 62], [2, 2], [2, 2], [2, 2], "unsupported", false],
  ["a set that never wraps (at margin)", [1, 61], [1, 61], [1, 61], [1, 61], "unsupported", false],
  ["a set that never wraps (one past edge)", [1, 62], [1, 62], [1, 62], [1, 62], "unsupported", false],
  ["a reset that still wraps", [2, 2], [2, 2], [2, 2], [2, 2], "unsupported", false],
] as const)("%s on a 61-column grid", async (_name, reset, set, resetAgain, setAgain, outcome, reportsNextLine) => {
  const result = await graded(61, reset, set, resetAgain, setAgain)
  expect(result.outcome).toBe(outcome)
  expect(result.note?.includes("cursor report says row 2, col 1 after a no-wrap write")).toBe(reportsNextLine)
})
