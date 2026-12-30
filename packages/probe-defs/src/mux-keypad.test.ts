/**
 * @failure An unchanging keypad inside a multiplexer can reflect the outer terminal's setting.
 * @level l1
 * @consumer Selected Linux keypad trial in input.ts.
 * @testonly none
 */
import { expect, test } from "vitest"
import { applicationKeypad, keysReadMs } from "./input.ts"
import type { TermProbeSource } from "./types.ts"

const n = "+a"
const a = "\x1bOka"
function fixture(bytes: string[], mux = true) {
  const events: string[] = []
  const ctx = {
    ...(mux && { insideMultiplexer: true }),
    inputMechanism: "XTEST",
    write: (s: string) => {
      events.push(s)
    },
    input: {
      injectKey: async (key: string) => {
        events.push(key)
      },
    },
    readInjected: async (pattern: RegExp, ms: number, inject: () => Promise<void>) => {
      const start = events.length
      await inject()
      expect(ms).toBe(keysReadMs(events.length - start))
      const raw = bytes.shift()
      if (raw === undefined) throw new Error("Extra keypad read")
      for (let i = 1; i <= raw.length; i++) expect(pattern.test(raw.slice(0, i))).toBe(false)
      return { raw, rawBase64: btoa(raw), reason: "timeout", match: null }
    },
  } as unknown as TermProbeSource
  return { ctx, events }
}

test("mux reads both transitions and all boundary keys", async () => {
  const { ctx, events } = fixture(["a", "+", n, a, n])
  const result = await applicationKeypad(ctx)
  expect(events).toEqual(["a", "plus", "\x1b>", "KP_Add", "a", "\x1b=", "KP_Add", "a", "\x1b>", "KP_Add", "a"])
  expect(result.observation?.outcome).toBe("supported")
  expect(JSON.parse(result.response!)).toMatchObject({
    numeric: { raw: n },
    application: { raw: a },
    restored: { raw: n },
  })
})

test.each([a, n])("three identical %j reports keep their separate app and numeric explanations", async (same) => {
  const result = await applicationKeypad(fixture(["a", "+", same, same, same]).ctx)
  expect(result.observation?.note).toContain(same === a ? "off" : "on.")
})

test("bad controls, missing boundary, residue, malformed or mixed reads stay invalid", async () => {
  for (const reads of [
    ["aa", "+"],
    ["a", "="],
    ["a", "+", "", a, n],
    ["a", "+", n, "\x1bOk", n],
    ["a", "+", n, a + "x", n],
    ["a", "+", n, "?", n],
    ["a", "+", n, a, a],
    ["a", "+", a, n, a],
  ]) {
    const result = await applicationKeypad(fixture(reads).ctx)
    expect(result.tests?.[0]?.status).toBe("probe-invalid")
    expect(result.observation).toBeUndefined()
  }
})

test("restore numeric mode even if the application key fails", async () => {
  const { ctx, events } = fixture(["a", "+", n])
  await expect(applicationKeypad(ctx)).rejects.toThrow("Extra keypad read")
  expect(events.at(-1)).toBe("\x1b>")
})

test("ordinary app scoring retains the original two samples", async () => {
  const { ctx, events } = fixture([], false)
  const reads = ["a", "+", "+"]
  ctx.readInput = async (_pattern, _timeout, inject) => {
    await inject?.()
    return [reads.shift()!]
  }
  expect((await applicationKeypad(ctx)).observation?.outcome).toBe("unsupported")
  expect(events).toEqual(["a", "\x1b=", "KP_Add", "\x1b>", "KP_Add"])
})
