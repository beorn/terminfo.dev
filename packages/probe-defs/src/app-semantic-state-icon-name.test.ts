/**
 * @failure extensions.osc1-icon reads no result on a terminal that keeps no icon label at all, although the page
 *   promises Unsupported for a missing icon name (Alacritty, run aab17198); and reads Unsupported when the title
 *   moved away, where the reader may be looking at another window (#44175 5).
 * @level l1
 * @consumer extensions.osc1-icon probe arm, as the collector grades its row
 * @testonly none
 */
import { expect, test } from "vitest"
import { gradeIconNameReading } from "./app-semantic-state.ts"
import { ALL_PROBES, DECIDED_ON } from "./index.ts"
import type { AppSemanticReading, TermProbeSource } from "./types.ts"

const OSC1 = "extensions.osc1-icon"

/** One owned-reader reading, as readAppSemanticState stores it: the title and icon name before and after, and B. */
function reading(before: [string, string | null], after: [string, string | null]): AppSemanticReading {
  const pair = (one: [string, string | null]) => JSON.stringify(one)
  return {
    status: "measured",
    reader: "state",
    runId: "b".repeat(32),
    unknown: { before: "", after: "" },
    handled: { before: "", after: "", expected: "" },
    target: { before: pair(before), after: pair(after), expected: pair(["the icon payload", "B"]) },
    detail: {},
  }
}

// #44175 row 5, tests first, as @cto asked for on 366c2acb.
test("no icon name before or after with the title still A is Unsupported, as the page promises", () => {
  const result = gradeIconNameReading(OSC1, reading(["A", null], ["A", null]))
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.note).toContain('Seen title "A", icon null')
})

test("no icon name before or after, and the title moved to something other than A or B, decides nothing", () => {
  const result = gradeIconNameReading(OSC1, reading(["A", null], ["C", null]))
  expect(result.observation).toBeUndefined()
  expect(result.tests[0]?.status).toBe("probe-todo")
  expect(result.note).toContain("no icon label before or after")
})

test("a title that became B is Unsupported, as today", () => {
  const result = gradeIconNameReading(OSC1, reading(["A", null], ["B", null]))
  expect(result.observation?.outcome).toBe("unsupported")
})

test("no icon name before, B after and the title still A is Supported, as WezTerm reads today", () => {
  const result = gradeIconNameReading(OSC1, reading(["A", null], ["A", "B"]))
  expect(result.observation?.outcome).toBe("supported")
})

// #48558: the owned reader sends the command and reads the state in one call, so its reading names both.
test("the check of an app-state reading hands over that very reading, and no text it sent", async () => {
  const seen = reading(["A", null], ["B", null])
  const context = { readAppSemanticState: async () => seen, write: () => {} } as unknown as TermProbeSource
  const result = await ALL_PROBES.find(({ id }) => id === OSC1)!.term!(context)
  expect(result.assertions).toHaveLength(1)
  expect(result.assertions?.[0]?.[DECIDED_ON]).toEqual({ read: seen })
  expect(result.assertions?.[0]?.[DECIDED_ON]?.read).toBe(seen)
})
