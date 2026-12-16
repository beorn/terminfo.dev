/**
 * @failure An unchanged CSI 18 t window-grid reply is decided as "no column mode", or unstable rows are graded.
 * @level l1
 * @consumer modes.deccolm app arm (#45557, LIST-C)
 * @testonly none
 */
import { expect, test } from "vitest"
import { deccolmSizeTrial } from "./modes.ts"

const initial = { rows: 24, cols: 100 }

test.each([
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 132 }, { rows: 24, cols: 80 }, "switch"],
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 80 }, { rows: 24, cols: 80 }, "unresolved"],
  [{ rows: 24, cols: 100 }, { rows: 24, cols: 100 }, { rows: 24, cols: 100 }, "unchanged"],
  [{ rows: 24, cols: 90 }, { rows: 24, cols: 132 }, { rows: 24, cols: 90 }, "unresolved"],
  [{ rows: 25, cols: 80 }, { rows: 25, cols: 132 }, { rows: 25, cols: 80 }, "refused"],
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 100 }, { rows: 24, cols: 90 }, "refused"],
] as const)("DECCOLM size trial %j/%j/%j is %s", (reset, set, resetAgain, expected) => {
  expect(deccolmSizeTrial(initial, reset, set, resetAgain)).toBe(expected)
})
