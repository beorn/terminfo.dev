/**
 * @failure The app arm of a declared-width emoji row measures only the default and grades a terminal
 *   Unsupported although the same sample joins once its grapheme mode 2027 is on, and it never asks
 *   before turning a mode on.
 * @level l1
 * @consumer text.wide.emoji-vs16, text.wide.emoji-zwj and unicode.grapheme-cursor app arms.
 * @testonly none
 */
import { expect, test } from "vitest"
import { graphemeModeQualifier } from "./grapheme-mode-qualifier.ts"
import { ALL_PROBES } from "./index.ts"
import type { ProbeDefinition, TermProbeSource } from "./types.ts"

const ZWJ = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
const VS16 = "\u263A\uFE0F"
const MODE_ON = "\x1b[?2027h"
const MODE_OFF = "\x1b[?2027l"

function definition(id: string): ProbeDefinition {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found?.term) throw new Error(`Missing app arm for ${id}`)
  return found
}

type Decrpm = "reset" | "unknown" | "silent"

function fakeTerminal(options: { honours: boolean; decrpm?: Decrpm; secondUnmeasured?: boolean }) {
  let mode = false
  const writes: string[] = []
  const widths: Record<string, () => number> = {
    AA: () => 2,
    [VS16]: () => 3,
    [ZWJ]: () => 3,
  }
  const ctx = {
    kind: "live",
    cols: 80,
    rows: 24,
    write(sequence: string) {
      writes.push(sequence)
      if (sequence === MODE_ON) mode = true
      if (sequence === MODE_OFF) mode = false
    },
    queryWithSentinelOutcome: async (sequence: string) => {
      if (sequence === "\x1b[?2027$p") {
        const answer = options.decrpm ?? "reset"
        if (answer === "silent") return { match: null, reason: "sentinel" as const, raw: "", rawBase64: "" }
        const ps = answer === "unknown" ? "0" : "2"
        const raw = `\x1b[?2027;${ps}$y`
        return { match: [raw, ps], reason: "reply" as const, raw, rawBase64: "" }
      }
      return { match: null, reason: "timeout" as const, raw: "", rawBase64: "" }
    },
    measureRenderedWidth: async (text: string) => {
      if (text === "\u263A") return 1
      if (text === "\uFE0F") return 0
      const declared = widths[text]
      if (declared === undefined) return 1
      if (options.secondUnmeasured === true && mode) return { kind: "no-reply" as const, step: "sample" as const }
      return mode && options.honours ? 2 : declared()
    },
  } as unknown as TermProbeSource
  return { ctx, writes }
}

test("a known mode that joins the sample passes off by default and is turned off again", async () => {
  const { ctx, writes } = fakeTerminal({ honours: true })
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.pass).toBe(true)
  expect(result.observation).toEqual(
    expect.objectContaining({ outcome: "supported", note: graphemeModeQualifier.text }),
  )
  expect(writes).toEqual([MODE_ON, MODE_OFF])
})

test("a terminal that does not know the mode is not turned on and stays Unsupported", async () => {
  const { ctx, writes } = fakeTerminal({ honours: true, decrpm: "unknown" })
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation).toEqual(expect.objectContaining({ outcome: "unsupported" }))
  expect(result.observation?.note).toContain("The emoji took three columns instead of two.")
  expect(result.observation?.note).toContain("The terminal doesn't know the mode that would change this (2027).")
  expect(writes).toEqual([])
})

test("a silent mode answer is not a licence to turn the mode on", async () => {
  const { ctx, writes } = fakeTerminal({ honours: true, decrpm: "silent" })
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(writes).toEqual([])
})

test("a known mode that still misses stays Unsupported with the second reading", async () => {
  const { ctx, writes } = fakeTerminal({ honours: false })
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation).toEqual(expect.objectContaining({ outcome: "unsupported" }))
  expect(result.observation?.note).toContain("With mode 2027 on it took three columns.")
  expect(writes).toEqual([MODE_ON, MODE_OFF])
})

test("a second try that cannot be measured is To do", async () => {
  const { ctx } = fakeTerminal({ honours: true, secondUnmeasured: true })
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.tests).toEqual([
    expect.objectContaining({ status: "probe-todo", reason: expect.stringContaining("mode-2027 width") }),
  ])
})

test("text.wide.emoji-vs16 carries the same qualifier on the app arm", async () => {
  const { ctx, writes } = fakeTerminal({ honours: true })
  const result = await definition("text.wide.emoji-vs16").term!(ctx)
  expect(result.pass).toBe(true)
  expect(result.observation?.note).toBe(graphemeModeQualifier.text)
  expect(writes).toEqual([MODE_ON, MODE_OFF])
})
