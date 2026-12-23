/**
 * @failure extensions.osc21-kitty-color read Supported for libghostty-vt (native) 1.4.0 on the reply
 *   "foreground=" with no color: the test only asked, never set a color, and counted the bare key as a yes
 *   (run aa00c951-8278-44c0-b631-f3ab45a8d4ff; #44175).
 * @level l1
 * @consumer extensions.osc21-kitty-color, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import { inertLibProbeSource, libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const END_MARKER_ANSWER = "\x1b[?62;52c"
const QUERY = "\x1b]21;foreground=?\x1b\\"
const set = (value: string) => `\x1b]21;foreground=${value}\x1b\\`

const probe = extensionsProbes.find((definition) => definition.id === "extensions.osc21-kitty-color")!

function outcome(raw: string, pattern: RegExp): TerminalQueryOutcome {
  const match = pattern.exec(raw)
  return match
    ? { match: [...match], reason: "reply", raw, rawBase64: "" }
    : { match: null, reason: "sentinel", raw, rawBase64: "", sentinel: { atMs: 1, graceMs: 250 } }
}

/**
 * A pretend library that answers the foreground question from its own state. `start` is the color it starts
 * with ("" for none), `takesSet` says whether a color we set is stored, and `wide` makes it answer with four
 * hex digits per channel, as vterm.js does.
 */
function library(start: string, takesSet: boolean, wide = false) {
  let color = start
  const fed: string[] = []
  const widen = (value: string) =>
    wide ? value.replace(/^rgb:(..)\/(..)\/(..)$/, (_all, r, g, b) => `rgb:${r}${r}/${g}${g}/${b}${b}`) : value
  const source = {
    ...inertLibProbeSource(),
    feed(text: string) {
      fed.push(text)
      const value = /^\x1b\]21;foreground=([^?\x1b]*)\x1b\\$/.exec(text)?.[1]
      if (value !== undefined && takesSet) color = value
    },
    queryWithSentinelOutcome(query: string, pattern: RegExp) {
      fed.push(query)
      return outcome(set(widen(color)) + END_MARKER_ANSWER, pattern)
    },
  }
  return { result: probe.lib!(source), fed, color: () => color }
}

test("a library that reports the color we set reads Supported and gets its own color back", () => {
  const { result, fed, color } = library("rgb:dd/dd/dd", true)
  expect(result.observation?.outcome).toBe("supported")
  expect(fed).toEqual([QUERY, set("rgb:12/34/56"), QUERY, set("rgb:dd/dd/dd")])
  expect(color()).toBe("rgb:dd/dd/dd")
  expect(result.assertions?.[0]).toMatchObject({ kind: "positive", observed: set("rgb:12/34/56") })
  // The result keeps the whole read window of the deciding question, end-marker answer included.
  expect(result.response).toBe(set("rgb:12/34/56") + END_MARKER_ANSWER)
})

test("a library with no starting color is decided by the set, and ends with no color again", () => {
  const { result, fed, color } = library("", true, true)
  expect(result.observation?.outcome).toBe("supported")
  expect(fed).toEqual([QUERY, set("rgb:12/34/56"), QUERY, set("")])
  expect(color()).toBe("")
  expect(result.assertions?.[0]).toMatchObject({ kind: "positive", observed: set("rgb:1212/3434/5656") })
})

test("only the key coming back after we set a color reads Unsupported", () => {
  const { result, fed } = library("", false)
  expect(result.observation).toMatchObject({
    outcome: "unsupported",
    note: "After we set a color the reply carried the key and no value: the set had no effect",
  })
  expect(fed).toEqual([QUERY, set("rgb:12/34/56"), QUERY, set("")])
  expect(result.assertions?.[0]).toMatchObject({ kind: "negative", observed: set("") })
})

test("the same color as before, after we set another one, reads Unsupported", () => {
  const { result } = library("rgb:ffff/ffff/ffff", false)
  expect(result.observation).toMatchObject({
    outcome: "unsupported",
    note: "After we set a color the reply still gave the color from before: the set had no effect",
  })
  expect(result.assertions?.[0]).toMatchObject({ kind: "negative", observed: set("rgb:ffff/ffff/ffff") })
})

test("a library that already holds our first color is given the second one", () => {
  const { result, fed } = library("rgb:12/34/56", true)
  expect(result.observation?.outcome).toBe("supported")
  expect(fed[1]).toBe(set("rgb:65/43/21"))
})

test("a library that does not answer the question is set nothing", () => {
  const fed: string[] = []
  const result = probe.lib!({
    ...inertLibProbeSource(),
    feed: (text: string) => void fed.push(text),
    queryWithSentinelOutcome: (query: string, pattern: RegExp) => {
      fed.push(query)
      return outcome(END_MARKER_ANSWER, pattern)
    },
  })
  expect(result.observation?.outcome).not.toBe("supported")
  expect(fed).toEqual([QUERY])
})

test("the shared working terminal reads Supported and loses it when only its set or only its answer is switched off", () => {
  const shared = (mutations: string[]) => probe.lib!(libProbeSource(createSemanticSurface({ mutations })))
  expect(shared([]).observation?.outcome).toBe("supported")
  expect(shared(["osc21-set-noop"]).observation).toMatchObject({
    outcome: "unsupported",
    note: "After we set a color the reply still gave the color from before: the set had no effect",
  })
  expect(shared(["osc21-query-noop"]).observation?.outcome).not.toBe("supported")
  expect(probe.lib!(inertLibProbeSource()).observation?.outcome).not.toBe("supported")
})

/** The app arm only asks: a context with no write member proves it sets nothing. */
async function app(reply: string) {
  return probe.term!({
    queryWithSentinelOutcome: async (_query: string, pattern: RegExp) => outcome(reply + END_MARKER_ANSWER, pattern),
  } as unknown as TermProbeSource)
}

test("an app that answers with a color reads Supported; one that answers with the key alone gets no result", async () => {
  expect((await app(set("rgb:dd/dd/dd"))).observation?.outcome).toBe("supported")
  const keyOnly = await app(set(""))
  expect(keyOnly.pass).toBe(false)
  expect(keyOnly.observation?.outcome).toBeUndefined()
  expect(keyOnly.notTested?.noObservable).toBe(
    "The reply carries the key and no value: the foreground color has no defined value. The app form sets no color first, so nothing is decided.",
  )
})
