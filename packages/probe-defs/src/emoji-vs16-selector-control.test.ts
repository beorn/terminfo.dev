/**
 * @failure A lone U+FE0F measures as its own cell on terminals that attach it inside a sample, so the old
 *   lone-selector control graded the row Test broken although the emoji's two columns could be real.
 * @level l1
 * @consumer text.wide.emoji-vs16 app arm.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { ProbeDefinition, TermProbeSource } from "./types.ts"

const VS16 = "\u263A\uFE0F"
const WIDE = "\u4E16"
const PAIR = "\u4E16\uFE0F"

function definition(): ProbeDefinition {
  const found = ALL_PROBES.find((entry) => entry.id === "text.wide.emoji-vs16")
  if (!found?.term) throw new Error("Missing app arm for text.wide.emoji-vs16")
  return found
}

function widths(bySample: Record<string, number>): TermProbeSource {
  const ctx = {
    kind: "live",
    cols: 80,
    rows: 24,
    now: () => Date.now(),
    write() {},
    measureRenderedWidth: async (text: string) => bySample[text] ?? 1,
    utf8Decoding: async () => "utf-8" as const,
    // It doesn't know mode 2027.
    queryWithSentinel: async () => null,
  }
  return ctx as unknown as TermProbeSource
}

const base = { AA: 2, "\u263A": 1, "\uFE0F": 1, [VS16]: 2, [WIDE]: 2 }

test("a selector that takes a cell after a wide character makes the sample Unsupported", async () => {
  const result = await definition().term!(widths({ ...base, [PAIR]: 3 }))
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("unsupported")
  expect(result.observation?.note).toContain("U+4E16 + U+FE0F took three columns")
})

test("a selector that adds no cell after a wide character lets the two-column sample pass", async () => {
  const result = await definition().term!(widths({ ...base, [PAIR]: 2 }))
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("supported")
  expect(result.observation?.note).toBe(
    "The emoji took two columns. The selector added no column after a character that was already wide, so the second column belongs to the emoji.",
  )
})

test("a lone selector that measured no cell needs no wide-character control", async () => {
  const result = await definition().term!(widths({ ...base, "\uFE0F": 0 }))
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("supported")
})

test("a wide-character control that measures neither two nor three columns is To do", async () => {
  const result = await definition().term!(widths({ ...base, [PAIR]: 4 }))
  expect(result.tests?.[0]?.status).toBe("probe-todo")
  expect(result.observation?.note).toContain("U+4E16 + U+FE0F measured four columns")
})

test("a wide character that is not two columns on its own is To do", async () => {
  const result = await definition().term!(widths({ ...base, [WIDE]: 1, [PAIR]: 2 }))
  expect(result.tests?.[0]?.status).toBe("probe-todo")
  expect(result.observation?.note).toContain("U+4E16 alone measured one column")
})
