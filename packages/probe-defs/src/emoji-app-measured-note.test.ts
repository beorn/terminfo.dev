/**
 * @failure A declared-width emoji row's app arm that misses says only that it is Unsupported: the reader
 *   cannot see what the run measured, and a width of six or eight reads the same as one. Or it never asks for the
 *   grapheme mode 2027, so an app that joins the emoji once a program turns the mode on is plainly Unsupported.
 * @level l1
 * @consumer text.wide.emoji-vs16, text.wide.emoji-zwj and unicode.grapheme-cursor app arms.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { ProbeDefinition, RenderedWidthResult, TermProbeSource } from "./types.ts"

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
    queryWithSentinel: async () => null,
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

/** A WezTerm-shaped source: widths change only while the pushed Unicode version is 14. */
function weztermWidths(
  off: Record<string, number>,
  on: Record<string, number>,
): { ctx: TermProbeSource; writes: string[] } {
  const writes: string[] = []
  let version14 = false
  const ctx = {
    kind: "live",
    backendName: "wezterm",
    cols: 80,
    rows: 24,
    now: () => Date.now(),
    write(text: string) {
      writes.push(text)
      if (text.includes("UnicodeVersion=14")) version14 = true
      if (text.includes("UnicodeVersion=pop")) version14 = false
    },
    measureRenderedWidth: async (text: string) => (version14 ? on : off)[text] ?? 1,
    utf8Decoding: async () => "utf-8" as const,
    // WezTerm says the mode is always on.
    queryWithSentinel: async (query: string, pattern: RegExp) => pattern.exec(query.replace("$p", ";3$y")),
  }
  return { ctx: ctx as unknown as TermProbeSource, writes }
}

const VS16_OFF = { AA: 2, "\u263A": 1, "\uFE0F": 1, "\u263A\uFE0F": 1 }

test("the WezTerm arm tries the Unicode version switch once and pops the version it found", async () => {
  const { ctx, writes } = weztermWidths(VS16_OFF, { ...VS16_OFF, "\u263A\uFE0F": 2 })
  const result = await definition("text.wide.emoji-vs16").term!(ctx)
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("supported")
  expect(result.observation?.note).toBe("off by default (OSC 1337;UnicodeVersion=14)")
  expect(writes.filter((text) => text.includes("UnicodeVersion"))).toEqual([
    "\x1b]1337;UnicodeVersion=push\x07",
    "\x1b]1337;UnicodeVersion=14\x07",
    "\x1b]1337;UnicodeVersion=pop\x07",
  ])
})

test("a WezTerm sample that still misses under the switch stays Unsupported and the version is popped", async () => {
  const { ctx, writes } = weztermWidths(VS16_OFF, VS16_OFF)
  const result = await definition("text.wide.emoji-vs16").term!(ctx)
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("unsupported")
  expect(result.observation?.note).toBe(
    "The emoji took one column instead of two by default, and one column with OSC 1337;UnicodeVersion=14 on.",
  )
  expect(writes.at(-1)).toBe("\x1b]1337;UnicodeVersion=pop\x07")
})

/** An app that knows, or doesn't know, mode 2027 (`answer` is its DECRPM number, null for no answer). */
function appWithMode(
  answer: number | null,
  withMode: (text: string) => RenderedWidthResult = (text) =>
    text === ZWJ || text === VS16 ? 2 : (DELIVERED[text] ?? 1),
) {
  const seen: string[] = []
  let on = answer === 1 || answer === 3
  const ctx = {
    kind: "live",
    cols: 80,
    rows: 24,
    now: () => Date.now(),
    write(text: string) {
      seen.push(text)
      if (text === "\x1b[?2027h") on = true
      if (text === "\x1b[?2027l") on = false
    },
    queryWithSentinel: async (query: string, pattern: RegExp) => {
      seen.push(query)
      return answer === null ? null : pattern.exec(`\x1b[?2027;${answer}$y`)
    },
    measureRenderedWidth: async (text: string) => (on && answer === 2 ? withMode(text) : (DELIVERED[text] ?? 1)),
    utf8Decoding: async () => "utf-8" as const,
  }
  return { ctx: ctx as unknown as TermProbeSource, seen }
}
const DELIVERED: Record<string, number> = { AA: 2, "\u263A": 1, "\uFE0F": 0, [VS16]: 1, [ZWJ]: 6 }
const ASK = "\x1b[?2027$p"
const APP_ROWS = ["unicode.grapheme-cursor", "text.wide.emoji-zwj", "text.wide.emoji-vs16"] as const

test.each(APP_ROWS)("%s: joined once mode 2027 is on is Supported, off by default", async (id) => {
  const { ctx, seen } = appWithMode(2)
  const result = await definition(id).term!(ctx)
  expect(result.observation?.outcome, result.observation?.note ?? result.response).toBe("supported")
  expect(result.observation?.note).toBe("off by default (CSI ? 2027 h)")
  expect(Object.keys(JSON.parse(result.response!))).toEqual(["default", "withMode"])
  expect(seen).toEqual([ASK, "\x1b[?2027h", "\x1b[?2027l"])
})

test.each(APP_ROWS)("%s: joined as delivered never asks for the mode", async (id) => {
  const { ctx, seen } = appWithMode(2)
  Object.assign(ctx, {
    measureRenderedWidth: async (text: string) => (text === ZWJ || text === VS16 ? 2 : DELIVERED[text]),
  })
  const result = await definition(id).term!(ctx)
  expect(result.observation?.outcome).toBe("supported")
  expect(result.observation?.note).toBeUndefined()
  expect(seen).toEqual([])
})

// The answers are 0 not known, 1 on, 3 always on, 4 always off, and none at all.
test.each([0, 1, 3, 4, null])("mode answer %s: the miss stands and nothing is switched", async (answer) => {
  const { ctx, seen } = appWithMode(answer)
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.observation?.note).toBe("The emoji took six columns instead of two.")
  expect(seen).toEqual([ASK])
})

test("a miss with the mode on as well stays the miss as delivered, and the mode is off again", async () => {
  const { ctx, seen } = appWithMode(2, (text) => (text === ZWJ ? 4 : (DELIVERED[text] ?? 1)))
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.observation?.note).toBe("The emoji took six columns instead of two.")
  expect(seen.at(-1)).toBe("\x1b[?2027l")
})

test.each(["text.wide.emoji-zwj", "text.wide.emoji-vs16"] as const)(
  "%s: a try with the mode on whose control reads wrong decides nothing",
  async (id) => {
    const { ctx, seen } = appWithMode(2, (text) => (text === "AA" ? 3 : (DELIVERED[text] ?? 1)))
    const result = await definition(id).term!(ctx)
    expect(result.observation?.outcome).toBeUndefined()
    expect(result.notTested?.noObservable).toContain("knows mode 2027")
    expect(seen.at(-1)).toBe("\x1b[?2027l")
  },
)

test("a try with the mode on that breaks off turns it off again and passes the error on", async () => {
  const { ctx, seen } = appWithMode(2, () => {
    throw new Error("the terminal went away")
  })
  await expect(definition("unicode.grapheme-cursor").term!(ctx)).rejects.toThrow("the terminal went away")
  expect(seen.at(-1)).toBe("\x1b[?2027l")
})

test("a try with the mode on that can't be read decides nothing, and the mode is off again", async () => {
  const { ctx, seen } = appWithMode(2, () => ({ kind: "no-reply", step: "sample" }))
  const result = await definition("unicode.grapheme-cursor").term!(ctx)
  expect(result.observation?.outcome).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("knows mode 2027")
  expect(seen.at(-1)).toBe("\x1b[?2027l")
})
