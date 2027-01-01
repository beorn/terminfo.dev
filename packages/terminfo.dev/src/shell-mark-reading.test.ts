import type { AppSemanticReading } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { shellMarkReading, shellMarkSet } from "./shell-mark-reading.ts"

// @failure One mark, a jump without its column, an enabled preference or an unproved display is graded.
// @level l1
// @consumer Owned app and multiplexer readers of OSC 133 and OSC 633.
function sample(value: string) {
  return {
    status: "measured",
    reader: "state",
    runId: "one",
    unknown: { before: "plain", after: "plain" },
    handled: { before: "plain", after: "working", expected: "working" },
    target: { before: "plain", after: value, expected: value },
    detail: { value },
  } as const
}

const first = sample("17")
const second = sample("23")
const input = {
  featureId: "extensions.osc633-d",
  effect: "exit",
  control: "mark",
  settings: "default",
  history: { before: "old", after: "old" },
  samples: [first, second],
} as const

const unchanged = (read: typeof first) => ({ ...read, target: { ...read.target, after: read.target.before } })
const grade = (reading: AppSemanticReading) => gradeAppSemanticState(reading).observation?.outcome

test("two exact changes or two qualified absences go through the existing state grader", () => {
  expect(grade(shellMarkReading(input))).toBe("supported")
  const missing = [unchanged(first), unchanged(second)] as const
  expect(grade(shellMarkReading({ ...input, control: "display", samples: missing }))).toBe("unsupported")
  expect(grade(shellMarkReading({ ...input, samples: [first, missing[1]] }))).toBeUndefined()
  expect(grade(shellMarkReading({ ...input, samples: [first, first] }))).toBeUndefined()
})

// @failure Text that doesn't count as input after B, or as output after D, becomes a No for the whole mark (#34529).
test.each([
  ["extensions.osc133-b", undefined],
  ["extensions.osc133-d", undefined],
  ["extensions.osc633-b", "unsupported"],
  ["extensions.osc633-d", "unsupported"],
])("%s: what the text after it counts as can prove the mark; its absence reads %s", (featureId, absent) => {
  const phase = { ...input, featureId, effect: "phase" } as const
  expect(grade(shellMarkReading(phase))).toBe("supported")
  expect(grade(shellMarkReading({ ...phase, samples: [unchanged(first), unchanged(second)] }))).toBe(absent)
})

test("a set of marks stops at the first one that doesn't fit, and names it", async () => {
  const read = (works: string) => async (mark: string) => (works.includes(mark) ? first : unchanged(first))
  const set = (want: "each works" | "none works", works: string) => shellMarkSet("one", ["A", "C"], want, read(works))
  expect((await set("each works", "AC")).status).toBe("measured")
  expect((await set("none works", "")).status).toBe("measured")
  expect(await set("each works", "A")).toMatchObject({ reason: "The cycle stays open: mark C showed no effect" })
  expect(await set("none works", "C")).toMatchObject({ reason: "The cycle stays open: mark C showed its effect" })
})

test("an optional setting, lost history or the wrong kind of evidence leaves the row open", () => {
  const configured = shellMarkReading({ ...input, settings: { required: "turn on notifications" } })
  expect(configured).toMatchObject({ status: "unavailable", reason: expect.stringContaining("turn on notifications") })
  expect(grade(shellMarkReading({ ...input, history: { before: "old", after: "lost" } }))).toBeUndefined()
  expect(grade(shellMarkReading({ ...input, featureId: "extensions.osc133-p" }))).toBeUndefined()
  expect(grade(shellMarkReading({ ...input, featureId: "extensions.semantic-prompts" }))).toBeUndefined()
})

test("every control must work on both samples and in the same run", () => {
  const absent = unchanged(second)
  const failed = [
    { ...absent, unknown: { before: "plain", after: "moved" } },
    { ...absent, handled: { ...second.handled, after: "plain" } },
    { ...absent, handled: { ...second.handled, before: "working" } },
    { ...absent, target: { ...second.target, before: "23" } },
    { ...absent, runId: "another" },
    { status: "unavailable" as const, reason: "missing" },
  ]
  for (const sample of failed) {
    const result = shellMarkReading({ ...input, samples: [unchanged(first), sample] })
    expect(result.status).toBe("unavailable")
    expect(grade(result)).toBeUndefined()
  }
})

test("a report is not a state measurement and a control must name its kind", () => {
  const report: AppSemanticReading = {
    status: "measured",
    reader: "report",
    runId: "one",
    detail: {},
    unknown: { code: "7999", reports: ["7999"] },
    handled: { applied: true, reports: [] },
    target: { code: "633", reports: ["633"] },
  }
  expect(shellMarkReading({ ...input, samples: [first, report] }).status).toBe("unavailable")
  expect(shellMarkReading({ ...input, control: "other" as never }).status).toBe("unavailable")
})
