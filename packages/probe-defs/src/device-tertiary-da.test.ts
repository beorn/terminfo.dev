/**
 * @failure device.tertiary-da stays probe-invalid when a terminal ignores '=' in CSI = c and replies with DA1, or
 *   grades Unsupported from stray DA1 bytes without a clean non-DA1 fence before and after.
 * @level l1
 * @consumer device.tertiary-da app arm, parseObservation, and recordExecutedProbe
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { deviceProbes } from "./device.ts"
import { recordExecutedProbe } from "./helpers.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const da3 = deviceProbes.find((probe) => probe.id === "device.tertiary-da")!

function makeOutcome(raw: string, pattern: RegExp, reason: TerminalQueryOutcome["reason"] = "reply"): TerminalQueryOutcome {
  return {
    reason,
    raw,
    rawBase64: Buffer.from(raw).toString("base64"),
    match: raw.match(pattern),
  }
}

function makeSource(handlers: {
  withSentinel: (sequence: string, pattern: RegExp) => TerminalQueryOutcome
  direct: (sequence: string, pattern: RegExp) => TerminalQueryOutcome
}): TermProbeSource {
  const source: TermProbeSource = {
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => null,
    query: async (sequence, pattern) => handlers.direct(sequence, pattern).match,
    queryWithSentinel: async (sequence, pattern) => handlers.withSentinel(sequence, pattern).match,
    queryOutcome: async (sequence, pattern) => handlers.direct(sequence, pattern),
    queryWithSentinelOutcome: async (sequence, pattern) => handlers.withSentinel(sequence, pattern),
    queryMode: async () => null,
    now: () => 0,
  }
  return source
}

function grade(result: Awaited<ReturnType<NonNullable<typeof da3.term>>>) {
  const featureId = "device.tertiary-da"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const parsed = parseObservation(
    { ...result.observation!, ...own },
    "run",
    new Set([featureId]),
    { [featureId]: result.response! },
    assertions,
    [],
    [],
  )
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T09:05:00.000Z" },
    observation: { ...result.observation!, ...own },
    assertions,
    tests: result.tests,
  })
  return { parsed, row }
}

describe("device.tertiary-da repeated DA1 verification (#34529 Piece 46 Step 3)", () => {
  test("grades Unsupported when CSI = c itself answers DA1 between clean DSR 5n fences (Terminal.app 2.15)", async () => {
    const seen: string[] = []
    const source = makeSource({
      withSentinel: (sequence, pattern) => {
        seen.push(`sentinel:${sequence}`)
        return { ...makeOutcome("\x1b[?1;2c\x1b[?1;2c", pattern, "sentinel"), sentinel: { atMs: 1, graceMs: 250 } }
      },
      direct: (sequence, pattern) => {
        seen.push(`direct:${sequence}`)
        if (sequence === "\x1b[5n") return makeOutcome("\x1b[0n", pattern)
        if (sequence === "\x1b[=c\x1b[5n") return makeOutcome("\x1b[?1;2c\x1b[0n", pattern)
        return makeOutcome("", pattern, "timeout")
      },
    })

    const result = await da3.term!(source)
    const { parsed, row } = grade(result)
    expect(seen).toEqual(["sentinel:\x1b[=c", "direct:\x1b[5n", "direct:\x1b[=c\x1b[5n", "direct:\x1b[5n"])
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(row.status).toBe("unsupported")
    expect(result.assertions?.[0]).toMatchObject({ kind: "negative", observed: "\x1b[?1;2c" })
  })

  test.each([
    ["stray DA1 before pre-fence", "\x1b[?1;2c\x1b[0n", "\x1b[?1;2c\x1b[0n", "\x1b[0n"],
    ["stray DA1 in post-fence", "\x1b[0n", "\x1b[?1;2c\x1b[0n", "\x1b[?1;2c\x1b[0n"],
    ["two DA1 frames before DSR fence", "\x1b[0n", "\x1b[?1;2c\x1b[?1;2c\x1b[0n", "\x1b[0n"],
    ["no DSR 5n reply", "", "", ""],
    ["valid DECRPTUI before DSR fence", "\x1b[0n", "\x1bP!|00000000\x1b\\\x1b[0n", "\x1b[0n"],
  ] as const)("stays probe-invalid (never Unsupported) when %s", async (_label, preRaw, checkRaw, postRaw) => {
    let dsrCount = 0
    const source = makeSource({
      withSentinel: (_sequence, pattern) => ({
        ...makeOutcome("\x1b[?1;2c\x1b[?1;2c", pattern, "sentinel"),
        sentinel: { atMs: 1, graceMs: 250 },
      }),
      direct: (sequence, pattern) => {
        if (sequence === "\x1b[5n") {
          dsrCount += 1
          return makeOutcome(dsrCount === 1 ? preRaw : postRaw, pattern, preRaw ? "reply" : "timeout")
        }
        return makeOutcome(checkRaw, pattern, checkRaw ? "reply" : "timeout")
      },
    })

    const result = await da3.term!(source)
    const { row } = grade(result)
    expect(row.status).toBe("probe-invalid")
    expect(row.tests[0]?.reason).toContain("2 DA1-shaped frames")
  })

  test("does not run extra DSR queries when DA3 answers cleanly or stays silent before a single DA1", async () => {
    for (const [raw, expectedStatus] of [
      ["\x1bP!|00000000\x1b\\\x1b[?62c", "supported"],
      ["\x1b[?62c", "unsupported"],
    ] as const) {
      let directCalls = 0
      const source = makeSource({
        withSentinel: (_sequence, pattern) => ({
          ...makeOutcome(raw, pattern, raw.includes("!|") ? "reply" : "sentinel"),
          sentinel: { atMs: 1, graceMs: 250 },
        }),
        direct: (_sequence, pattern) => {
          directCalls += 1
          return makeOutcome("", pattern, "timeout")
        },
      })
      const result = await da3.term!(source)
      const { row } = grade(result)
      expect(row.status).toBe(expectedStatus)
      expect(directCalls).toBe(0)
    }
  })
})
