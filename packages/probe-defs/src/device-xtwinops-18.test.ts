/**
 * @failure device.xtwinops-18 read Supported for any reply with two positive numbers: the reply was never compared
 *   with a size the terminal did not write itself (#44175, row 5).
 * @level l1
 * @consumer device.xtwinops-18, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { deviceProbes } from "./device.ts"
import { isFencedSilence } from "./helpers.ts"
import { inertLibProbeSource, libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const END_MARKER_ANSWER = "\x1b[?62;22c"
const reply = (rows: number, cols: number) => `\x1b[8;${rows};${cols}t`

const probe = deviceProbes.find((definition) => definition.id === "device.xtwinops-18")!

type Size = { rows: number; cols: number }

/** A pretend terminal that answers the size question with `said` and whose system size reads `system`. */
async function app(said: string, system?: { read: () => Size | undefined }) {
  let reads = 0
  const result = await probe.term!({
    queryWithSentinelOutcome: async (_query: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const raw = said + END_MARKER_ANSWER
      const match = pattern.exec(raw)
      return match
        ? { match: [...match], reason: "reply", raw, rawBase64: "" }
        : { match: null, reason: "sentinel", raw, rawBase64: "", sentinel: { atMs: 1, graceMs: 250 } }
    },
    ...(system && {
      readSystemSize: async () => {
        reads++
        return system.read()
      },
    }),
  } as unknown as TermProbeSource)
  return { result, reads: () => reads }
}

test("an app whose reply equals the system's size reads Supported, and the record names the size", async () => {
  const { result } = await app(reply(20, 61), { read: () => ({ rows: 20, cols: 61 }) })
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions?.[0]).toMatchObject({
    kind: "positive",
    expected: "CSI 18 t reports the size the system gives this terminal, 20 rows by 61 columns",
    observed: reply(20, 61),
  })
})

test("an app whose reply differs from the system's size reads Unsupported, with both sizes in the reason", async () => {
  const { result } = await app(reply(20, 61), { read: () => ({ rows: 20, cols: 63 }) })
  expect(result.observation).toMatchObject({
    outcome: "unsupported",
    note: "The reply says 20 rows by 61 columns; the size the system gives this terminal is 20 rows by 63 columns",
  })
  expect(result.assertions?.[0]).toMatchObject({ kind: "negative", observed: reply(20, 61) })
  expect(result.response).toBe(reply(20, 61) + END_MARKER_ANSWER)
})

test.each([
  ["no reading of the system's size", undefined],
  ["a reading that failed", { read: () => undefined }],
])("an app with %s gets no result, never a yes for any two numbers", async (_name, system) => {
  const { result } = await app(reply(20, 61), system)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBeUndefined()
  expect(result.notTested?.noObservable).toBe(
    "The size the system gives this terminal was not read, so the numbers in the reply were not checked",
  )
})

test("an app that does not answer keeps the fenced silence, and the system's size is not read", async () => {
  const { result, reads } = await app("", { read: () => ({ rows: 20, cols: 61 }) })
  expect(isFencedSilence(result.observation)).toBe(true)
  expect(reads()).toBe(0)
})

/** The shared pretend terminal as a library whose answer to the size question is replaced by `said`. */
function library(said?: string, mutations: string[] = []) {
  const surface = createSemanticSurface({ mutations })
  const source = libProbeSource(surface)
  const fed: string[] = []
  const result = probe.lib!({
    ...source,
    feed: (text: string) => {
      fed.push(text)
      source.feed(text)
    },
    // A replaced answer comes through the plain capture route, so the end-marker route is taken away with it.
    ...(said !== undefined && {
      queryWithSentinelOutcome: undefined,
      feedCapture: (text: string) => (text === "\x1b[18t" ? said : source.feedCapture(text)),
    }),
  })
  return { result, fed, surface }
}

test("a library whose reply equals its own grid reads Supported and gets its cursor back", () => {
  const { result, fed, surface } = library()
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions?.[0]).toMatchObject({
    kind: "positive",
    expected: `CSI 18 t reports the library's own grid, 24 rows by ${surface.cols} columns`,
  })
  expect(fed).toEqual(["\x1b[999;1H", "\x1b[1;1H"])
  expect(surface.getCursor()).toMatchObject({ x: 0, y: 0 })
})

test("a library that answers with another size reads Unsupported", () => {
  const { result, surface } = library(reply(24, 132))
  expect(result.observation).toMatchObject({
    outcome: "unsupported",
    note: `The reply says 24 rows by 132 columns; the library's own grid is 24 rows by ${surface.cols} columns`,
  })
})

test("a library that does not answer is not moved, and a do-nothing library never reads Supported", () => {
  const { result, fed } = library(undefined, ["xtwinops-18-noop"])
  expect(result.observation?.outcome).not.toBe("supported")
  expect(fed).toEqual([])
  expect(probe.lib!(inertLibProbeSource()).observation?.outcome).not.toBe("supported")
})
