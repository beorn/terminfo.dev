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
    reason: result.tests?.[0]?.reason,
    note: result.note,
  }
}

test.each([
  ["Kitty 0.51.1 raw replies", [2, 1], [2, 2], [2, 1], [2, 2], "supported", true, undefined],
  ["the reference reading", [1, 61], [2, 2], [1, 61], [2, 2], "supported", false, undefined],
  [
    "one column past the edge (Zellij 0.46.1 / VS Code / Cursor xterm.js)",
    [1, 62],
    [2, 2],
    [1, 62],
    [2, 2],
    "supported",
    false,
    undefined,
  ],
  [
    "one past the last column without a wrapping set",
    [1, 62],
    [1, 62],
    [1, 62],
    [1, 62],
    "probe-invalid",
    false,
    undefined,
  ],
  ["two columns past the edge stays invalid", [1, 63], [2, 2], [1, 63], [2, 2], "probe-invalid", false, undefined],
  ["short of the right margin stays invalid", [1, 60], [2, 2], [1, 60], [2, 2], "probe-invalid", false, undefined],
  ["row 2, col 1 without a wrapping set", [2, 1], [1, 61], [2, 1], [1, 61], "probe-invalid", false, undefined],
  ["a set that wraps only once stays open", [1, 62], [2, 2], [1, 62], [1, 62], "probe-invalid", false, "DECAWM set"],
  [
    "a reset that wraps on the repeat stays open",
    [1, 62],
    [2, 2],
    [2, 2],
    [2, 2],
    "probe-invalid",
    false,
    "DECAWM reset",
  ],
  ["a set that never wraps (at margin)", [1, 61], [1, 61], [1, 61], [1, 61], "unsupported", false, undefined],
  ["a reset that still wraps", [2, 2], [2, 2], [2, 2], [2, 2], "unsupported", false, undefined],
] as const)(
  "%s on a 61-column grid",
  async (_name, reset, set, resetAgain, setAgain, outcome, reportsNextLine, expectedReason) => {
    const result = await graded(61, reset, set, resetAgain, setAgain)
    expect(result.outcome).toBe(outcome)
    expect(result.note?.includes("cursor report says row 2, col 1 after a no-wrap write")).toBe(reportsNextLine)
    if (expectedReason) expect(result.reason).toContain(expectedReason)
  },
)
