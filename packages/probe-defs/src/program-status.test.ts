/**
 * @failure A bare OSC 7501 reply (`ESC ] 7501 ; ? ST`) looks identical to the query itself, so an
 *   echoing terminal would read as supported unless a made-up control of the same form stays silent.
 * @level l1
 * @consumer extensions.osc7501-query (#34529 piece 5, @cpo/term)
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import { OSC7501_CONTROL_QUERY, OSC7501_ECHO_NONCE, OSC7501_QUERY, programStatusProbes } from "./program-status.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const queryProbe = programStatusProbes.find((p) => p.id === "extensions.osc7501-query")!

function makeOutcome(raw: string, pattern: RegExp, withSentinel = false): TerminalQueryOutcome {
  const m = raw.match(pattern)
  const hasDa1 = raw.includes("\x1b[?1;2c")
  const match = m ? [...m] : null
  const reason = match ? "reply" : hasDa1 ? "sentinel" : "timeout"
  return {
    match,
    reason,
    raw,
    rawBase64: Buffer.from(raw).toString("base64"),
    ...(withSentinel ? { sentinel: { atMs: 1, graceMs: 250 } } : {}),
  }
}

async function runTerm(
  osc7501Reply: string,
  osc7999Reply: string,
  options?: { controlSentinel?: boolean; querySentinel?: boolean },
) {
  const queried: string[] = []
  const ctx = {
    write: () => {},
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
      queried.push(sequence)
      if (sequence === OSC7501_QUERY) {
        return makeOutcome(osc7501Reply, pattern, options?.querySentinel ?? false)
      }
      if (sequence === OSC7501_CONTROL_QUERY) {
        return makeOutcome(osc7999Reply, pattern, options?.controlSentinel ?? true)
      }
      throw new Error(`Unexpected query: ${JSON.stringify(sequence)}`)
    },
  } as unknown as TermProbeSource
  const result = await queryProbe.term!(ctx)
  return { result, queried }
}

describe("extensions.osc7501-query made-up control", () => {
  test("bare OSC 7501 reply before DA1 with silent OSC 7999 control passes", async () => {
    const { result, queried } = await runTerm("\x1b]7501;?\x1b\\\x1b[?1;2c", "\x1b[?1;2c")
    expect(queried).toEqual([OSC7501_QUERY, OSC7501_CONTROL_QUERY])
    expect(result.pass).toBe(true)
    expect(result.observation?.outcome).toBe("supported")
    expect(result.response).toBe(JSON.stringify({ reply: "\x1b]7501;?\x1b\\", states: null, kinds: null }))
  })

  test("bare OSC 7501 reply stays open when made-up OSC 7999 also echoes back", async () => {
    const { result, queried } = await runTerm("\x1b]7501;?\x1b\\\x1b[?1;2c", "\x1b]7999;?\x1b\\\x1b[?1;2c", {
      controlSentinel: false,
    })
    expect(queried).toEqual([OSC7501_QUERY, OSC7501_CONTROL_QUERY])
    expect(result.pass).toBe(false)
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(result.tests?.[0]?.status).toBe("probe-invalid")
  })

  test("bare OSC 7501 reply stays open when made-up OSC 7999 times out without sentinel silence", async () => {
    const { result } = await runTerm("\x1b]7501;?\x1b\\\x1b[?1;2c", "", { controlSentinel: false })
    expect(result.pass).toBe(false)
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(result.tests?.[0]?.status).toBe("probe-invalid")
  })

  test("full capability reply before DA1 with silent OSC 7999 control passes", async () => {
    const { result } = await runTerm("\x1b]7501;?:states=idle,working:kinds=permission\x1b\\\x1b[?1;2c", "\x1b[?1;2c")
    expect(result.pass).toBe(true)
    expect(result.observation?.outcome).toBe("supported")
  })

  test("silent OSC 7501 returns fenced silence without sending control", async () => {
    const { result, queried } = await runTerm("\x1b[?1;2c", "", { querySentinel: true })
    expect(queried).toEqual([OSC7501_QUERY])
    expect(result.pass).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
  })

  test("echoed nonce and post-DA1 replies stay unsupported", async () => {
    const echoed = await runTerm(`\x1b]7501;?:id=${OSC7501_ECHO_NONCE}\x1b\\\x1b[?1;2c`, "\x1b[?1;2c")
    expect(echoed.result.observation?.outcome).toBe("unsupported")

    const late = await runTerm("\x1b[?1;2c\x1b]7501;?\x1b\\", "\x1b[?1;2c", { querySentinel: true })
    expect(late.result.observation?.outcome).toBe("unsupported")
  })
})
