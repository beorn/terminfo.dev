/**
 * @failure device.xtgetxres stayed open on iTerm2 because it answers status 0 ("not set") for every resource name;
 *   without checking all five xterm-414 names plus one made-up name with a cursor position reply after each, it
 *   cannot grade No, and dropping any condition would grade silence, malformed output, or a partial implementation
 *   as No (#34529 Piece 65).
 * @level l1
 * @consumer device.xtgetxres app and library arms, parseObservation, and recordExecutedProbe
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { deviceProbes } from "./device.ts"
import { isFencedSilence, recordExecutedProbe } from "./helpers.ts"
import type { LibProbeSource, TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const xtgetxres = deviceProbes.find((probe) => probe.id === "device.xtgetxres")!
const DA1 = "\x1b[?1;2c"

const toHex = (name: string) => Buffer.from(name, "ascii").toString("hex")
const QUERY_PREFIX = "\x1bP+Q"
const EXPECTED_NAMES = ["saveLines", "background", "foreground", "cursorColor", "scrollBar", "terminfoNoSuchXres"]

type ResourceReply =
  | { kind: "not-set"; hexOverride?: string; extra?: string }
  | { kind: "value"; valueHex: string; extra?: string }
  | { kind: "silent" }
  | { kind: "timeout" }
  | { kind: "malformed"; raw: string }

function makeTermSource(
  replies: Readonly<Record<string, ResourceReply>>,
  options: {
    backendName?: string
    /** 0-based query index whose cursor position query returns null (missing position reply). */
    dropPositionAt?: number
  } = {},
) {
  const asked: string[] = []
  let positionCalls = 0
  const source: TermProbeSource = {
    kind: "term",
    ...(options.backendName !== undefined && { backendName: options.backendName }),
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => {
      const idx = positionCalls
      positionCalls += 1
      if (options.dropPositionAt === idx) return null
      return { row: 1, col: idx + 1 }
    },
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ reason: "timeout", raw: "", rawBase64: "", match: null }),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const hex = sequence.slice(QUERY_PREFIX.length, -2)
      const name = Buffer.from(hex, "hex").toString("ascii")
      asked.push(name)
      const spec = replies[name] ?? { kind: "not-set" }
      if (spec.kind === "timeout") {
        return { reason: "timeout", raw: "", rawBase64: "", match: null }
      }
      if (spec.kind === "silent") {
        return { reason: "sentinel", raw: DA1, rawBase64: Buffer.from(DA1).toString("base64"), match: null, sentinel: { atMs: 1, graceMs: 250 } }
      }
      if (spec.kind === "malformed") {
        const raw = spec.raw + DA1
        const match = raw.match(pattern)
        return { reason: match ? "reply" : "sentinel", raw, rawBase64: Buffer.from(raw).toString("base64"), match }
      }
      const echoedHex = spec.hexOverride ?? hex
      const frame =
        spec.kind === "not-set"
          ? `\x1bP0+R${echoedHex}\x1b\\`
          : `\x1bP1+R${echoedHex}=${spec.valueHex}\x1b\\`
      const raw = frame + (spec.extra ?? "") + DA1
      const match = raw.match(pattern)
      return { reason: match ? "reply" : "sentinel", raw, rawBase64: Buffer.from(raw).toString("base64"), match }
    },
    queryMode: async () => null,
    now: () => 0,
  }
  return { source, asked, positionCalls: () => positionCalls }
}

function grade(result: Awaited<ReturnType<NonNullable<typeof xtgetxres.term>>>) {
  const featureId = "device.xtgetxres"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const rawReplies = { [featureId]: result.response! }
  const parsed = result.observation
    ? parseObservation(
        { ...result.observation, ...own },
        "run",
        new Set([featureId]),
        rawReplies,
        assertions,
        [],
        [],
      )
    : undefined
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T13:00:00.000Z" },
    ...(result.observation && { observation: { ...result.observation, ...own } }),
    ...(result.notTested && { coverage: { featureId, ...result.notTested } }),
    assertions,
    tests: result.tests,
  })
  if (assertions.length > 0) {
    validateCurrentAssertions(assertions, rawReplies, [row], "term", "run")
  }
  return { parsed, row }
}

describe("device.xtgetxres six-name not-set rule (#34529 Piece 65)", () => {
  test("grades Unsupported (finished No) on iTerm2 through parseObservation when all 5 xterm names + 1 made-up say not set with CPR after each", async () => {
    const { source, asked, positionCalls } = makeTermSource({}, { backendName: "iterm2" })
    const result = await xtgetxres.term!(source)
    const { parsed, row } = grade(result)
    expect(asked).toEqual(EXPECTED_NAMES)
    expect(positionCalls()).toBe(6)
    expect(parsed).toMatchObject({
      outcome: "unsupported",
      assertionType: "query_reply",
      note: "iTerm2 answers the question, but says for every name that it isn't set.",
    })
    expect(row.status).toBe("unsupported")
    expect(result.assertions?.[0]?.kind).toBe("negative")
  })

  test("grades Supported (finished Yes) through parseObservation when saveLines answers status 1 (xterm)", async () => {
    const { source, asked, positionCalls } = makeTermSource({
      saveLines: { kind: "value", valueHex: toHex("1024") },
    })
    const result = await xtgetxres.term!(source)
    const { parsed, row } = grade(result)
    expect(asked).toEqual(["saveLines"])
    expect(positionCalls()).toBe(0)
    expect(parsed).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
    expect(row.status).toBe("supported")
    expect(result.assertions?.[0]?.kind).toBe("positive")
  })

  test.each(["background", "foreground", "cursorColor", "scrollBar"] as const)(
    "grades Supported (finished Yes) through parseObservation when %s answers status 1 after earlier names say not set",
    async (name) => {
      const { source, asked } = makeTermSource({
        [name]: { kind: "value", valueHex: toHex(name === "scrollBar" ? "false" : "rgb:0000/0000/0000") },
      })
      const result = await xtgetxres.term!(source)
      const { parsed, row } = grade(result)
      expect(asked).toEqual(EXPECTED_NAMES.slice(0, EXPECTED_NAMES.indexOf(name) + 1))
      expect(parsed).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
      expect(row.status).toBe("supported")
    },
  )

  test("preserves 1-query fenced-silence Unsupported for terminals that do not answer DCS + Q", async () => {
    const { source, asked, positionCalls } = makeTermSource({ saveLines: { kind: "silent" } })
    const result = await xtgetxres.term!(source)
    const { parsed, row } = grade(result)
    expect(asked).toEqual(["saveLines"])
    expect(positionCalls()).toBe(0)
    expect(isFencedSilence(parsed)).toBe(true)
    expect(row.status).toBe("unsupported")
  })

  test.each([0, 1, 2, 3, 4, 5])("stays open when cursor position reply is missing after question #%i", async (dropPositionAt) => {
    const { source } = makeTermSource({}, { backendName: "iterm2", dropPositionAt })
    const result = await xtgetxres.term!(source)
    const { row } = grade(result)
    expect(row.status).toBe("probe-todo")
  })

  test.each(["background", "foreground", "cursorColor", "scrollBar", "terminfoNoSuchXres"] as const)(
    "stays open (never Unsupported) when %s gets no answer or a malformed reply after saveLines said not set",
    async (name) => {
      for (const reply of [
        { kind: "silent" as const },
        { kind: "timeout" as const },
        { kind: "malformed" as const, raw: "\x1bP0+R\x1b\\" },
        { kind: "not-set" as const, hexOverride: toHex("wrongName") },
        { kind: "not-set" as const, extra: "\x1bP0+R\x1b\\" },
      ]) {
        const { source } = makeTermSource({ [name]: reply }, { backendName: "iterm2" })
        const result = await xtgetxres.term!(source)
        const { row } = grade(result)
        expect(row.status, `${name} ${reply.kind}`).not.toBe("unsupported")
        expect(row.status, `${name} ${reply.kind}`).not.toBe("supported")
      }
    },
  )

  test("stays open (never Supported or Unsupported) when the made-up name returns a status-1 value", async () => {
    const { source } = makeTermSource(
      { terminfoNoSuchXres: { kind: "value", valueHex: toHex("bogus") } },
      { backendName: "iterm2" },
    )
    const result = await xtgetxres.term!(source)
    const { row } = grade(result)
    expect(row.status).toBe("probe-invalid")
  })

  test("stays open (never Supported or Unsupported) when saveLines gets timeout, malformed reply, or extra bytes", async () => {
    for (const reply of [
      { kind: "timeout" as const },
      { kind: "malformed" as const, raw: "\x1bP0+R\x1b\\" },
      { kind: "not-set" as const, extra: "\x1bP0+R\x1b\\" },
    ]) {
      const { source, asked } = makeTermSource({ saveLines: reply }, { backendName: "iterm2" })
      const result = await xtgetxres.term!(source)
      const { row } = grade(result)
      expect(asked).toEqual(["saveLines"])
      expect(row.status, reply.kind).not.toBe("unsupported")
      expect(row.status, reply.kind).not.toBe("supported")
    }
  })

  test("library arm asks the same six names as terminals (never termName) and grades vterm-like all-not-set as Unsupported (#34529 Piece 126)", () => {
    const asked: string[] = []
    let cprCalls = 0
    const lib = xtgetxres.lib!({
      backendName: "vterm",
      queryWithSentinelOutcome: (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
        if (sequence === "\x1b[6n") {
          cprCalls += 1
          const raw = `\x1b[1;${cprCalls}R${DA1}`
          return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
        }
        const hex = sequence.slice(QUERY_PREFIX.length, -2)
        const name = Buffer.from(hex, "hex").toString("ascii")
        asked.push(name)
        // Even if the library answers termName, the probe never asks termName.
        const raw =
          (name === "termName" ? `\x1bP1+R${hex}=${toHex("vterm")}\x1b\\` : `\x1bP0+R${hex}\x1b\\`) + DA1
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
      },
    } as unknown as LibProbeSource)
    expect(asked).toEqual(EXPECTED_NAMES)
    expect(asked).not.toContain("termName")
    expect(cprCalls).toBe(6)
    expect(lib.observation).toMatchObject({
      outcome: "unsupported",
      assertionType: "query_reply",
      note: "The library answers the question, but says for every name that it isn't set.",
    })
  })

  test("library arm grades Supported when a follow-up xterm resource returns status 1 (#34529 Piece 126)", () => {
    const asked: string[] = []
    const lib = xtgetxres.lib!({
      backendName: "vterm",
      queryWithSentinelOutcome: (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
        if (sequence === "\x1b[6n") {
          const raw = `\x1b[1;1R${DA1}`
          return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
        }
        const hex = sequence.slice(QUERY_PREFIX.length, -2)
        const name = Buffer.from(hex, "hex").toString("ascii")
        asked.push(name)
        const raw =
          (name === "background" ? `\x1bP1+R${hex}=${toHex("rgb:0000/0000/0000")}\x1b\\` : `\x1bP0+R${hex}\x1b\\`) +
          DA1
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
      },
    } as unknown as LibProbeSource)
    expect(asked).toEqual(["saveLines", "background"])
    expect(lib.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  })

  test("library arm grades probe-invalid when the made-up resource returns status 1 (#34529 Piece 126)", () => {
    const lib = xtgetxres.lib!({
      backendName: "vterm",
      queryWithSentinelOutcome: (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
        if (sequence === "\x1b[6n") {
          const raw = `\x1b[1;1R${DA1}`
          return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
        }
        const hex = sequence.slice(QUERY_PREFIX.length, -2)
        const name = Buffer.from(hex, "hex").toString("ascii")
        const raw =
          (name === "terminfoNoSuchXres" ? `\x1bP1+R${hex}=${toHex("bogus")}\x1b\\` : `\x1bP0+R${hex}\x1b\\`) + DA1
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
      },
    } as unknown as LibProbeSource)
    expect(lib.observation?.outcome).toBe("inconclusive")
    expect(lib.tests?.[0]?.status).toBe("probe-invalid")
  })
})
