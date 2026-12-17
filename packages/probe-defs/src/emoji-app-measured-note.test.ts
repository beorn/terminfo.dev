/**
 * @failure A declared-width emoji row's app arm that misses says only that it is Unsupported: the reader
 *   cannot see what the run measured, and a width of six or eight reads the same as one.
 * @level l1
 * @consumer text.wide.emoji-vs16, text.wide.emoji-zwj and unicode.grapheme-cursor app arms.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { ProbeDefinition, TermProbeSource } from "./types.ts"

const ZWJ = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
const VS16 = "\u263A\uFE0F"

function definition(id: string): ProbeDefinition {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found?.term) throw new Error(`Missing app arm for ${id}`)
  return found
}

/** A live source that hands back fixed widths and needs nothing else. */
function widths(bySample: Record<string, number>): TermProbeSource {
  const ctx = {
    kind: "live",
    cols: 80,
    rows: 24,
    now: () => Date.now(),
    write() {},
    measureRenderedWidth: async (text: string) => bySample[text] ?? 1,
    utf8Decoding: async () => "utf-8" as const,
  }
  return ctx as unknown as TermProbeSource
}

test.each([
  ["unicode.grapheme-cursor", ZWJ, 8, {}],
  ["text.wide.emoji-zwj", ZWJ, 6, {}],
  // The VS16 row reads its selector alone first; a zero-width selector is what lets the sample be judged.
  ["text.wide.emoji-vs16", VS16, 3, { "\uFE0F": 0 }],
] as const)("%s says what it measured when the sample misses", async (id, sample, width, extra) => {
  const result = await definition(id).term!(widths({ AA: 2, A: 1, [sample]: width, ...extra }))
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("unsupported")
  const word = width === 8 ? "eight" : width === 6 ? "six" : "three"
  expect(result.observation?.note).toBe(`The emoji took ${word} columns instead of two.`)
})
