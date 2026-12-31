/**
 * @failure A fenced silence (DA1 answered, nothing before it) is graded by each callback on its own instead of once by
 *   the row's declared rule, so a row's text and its grade drift apart; or the default rule stops producing today's
 *   Unsupported result; or a multiplexer silence that may have stopped at the hop is turned into Unsupported; or a wait
 *   that was cut short counts as a silence.
 * @level l1
 * @consumer recordExecutedProbe, the one recorder both collectors call, fed sentinelNegativeResult's marked silence
 *   and the row's `silence` declaration from content/features.json (#33165, @cto be3fb080).
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import { DECIDED_ON } from "./deciding-calls.ts"
import { isFencedSilence, recordExecutedProbe, sentinelNegativeResult } from "./helpers.ts"
import { ALL_PROBES } from "./index.ts"
import type { Observation, ProbeAssertion, ProbeCallbackResult, SilenceDeclaration, TermProbeSource } from "./types.ts"

const featureId = "extensions.osc702-version"
const attempt = { scope: "probe", startedAt: "2026-11-10T22:00:00.000Z" } as const
const DA1 = "\x1b[?62;22c"
const NOTE = "DA1 answered at +3ms; no reply through the 250 ms window"

const SENTINEL = { atMs: 3, graceMs: 250 }

function fenced(): ProbeCallbackResult {
  const result = sentinelNegativeResult(DA1, SENTINEL, "Complete OSC 702 version reply")
  if (!result) throw new Error("sentinelNegativeResult did not mark a DA1-only read as a fenced silence")
  return result
}

/** What a collector hands the recorder for a callback result. */
function record(result: ProbeCallbackResult, silence?: SilenceDeclaration) {
  if (!result.observation) throw new Error("callback result has no observation")
  const observation: Observation = { featureId, ...result.observation, rawReplyRef: featureId }
  const assertions: ProbeAssertion[] = (result.assertions ?? []).map((assertion) => ({
    featureId,
    ...assertion,
    rawReplyRef: featureId,
  }))
  return recordExecutedProbe({ featureId, attempt, observation, assertions, rawReplyRef: featureId, silence })
}

describe("a fenced silence is marked by the helper and graded once, by the row's rule", () => {
  test("the helper marks the silence and decides nothing", () => {
    const result = fenced()
    expect(result.observation).toEqual({
      outcome: "inconclusive",
      reason: "fenced-silence",
      assertionType: "query_reply",
      note: NOTE,
    })
    expect(isFencedSilence(result.observation)).toBe(true)
    expect(result.assertions).toEqual([
      {
        assertionType: "query_reply",
        kind: "negative",
        expected: "Complete OSC 702 version reply",
        observed: NOTE,
        [DECIDED_ON]: { read: SENTINEL },
      },
    ])
  })

  test("default (no silence field): Unsupported, byte-identical to the result the helper used to decide", () => {
    const marked = record(fenced())
    // Before #33165 the helper returned this observation itself; the recorded row must not change by one byte.
    const helper = fenced()
    const before = record({
      pass: false,
      response: helper.response,
      observation: { outcome: "unsupported", assertionType: "query_reply", note: NOTE },
      assertions: helper.assertions,
    })
    expect(marked).toStrictEqual(before)
    expect(marked).toMatchObject({
      status: "unsupported",
      reason: NOTE,
      assertionType: "query_reply",
      tests: [{ id: "criterion", status: "unsupported", assertionRefs: [0], reason: NOTE }],
    })
  })

  test("switchable: PROBE INVALID, with a reason naming what enables it", () => {
    const reason = "silence is open until a run with the allowWindowOps resource on"
    const recorded = record(fenced(), { rule: "switchable", reason })
    expect(recorded.status).toBe("probe-invalid")
    expect(recorded.reason).toBe(`${reason}; ${NOTE}`)
    expect(recorded.tests).toMatchObject([{ id: "criterion", status: "probe-invalid", reason: `${reason}; ${NOTE}` }])
  })

  test("the retired untestable silence rule reaches the existing invalid-declaration boundary", () => {
    // #33389: no catalog row uses this dormant producer; an old declaration must fail, never silently regrade.
    const retired = { rule: "untestable", reason: "silence cannot decide" } as unknown as SilenceDeclaration
    expect(() => record(fenced(), retired)).toThrow(/invalid silence rule/)
  })

  test("a reply still decides: the rule applies only to a marked fenced silence", () => {
    const reply: ProbeCallbackResult = {
      pass: true,
      response: "\x1b]702;1.0\x07",
      observation: { outcome: "supported", assertionType: "query_reply" },
      assertions: [{ assertionType: "query_reply", kind: "positive", expected: "reply", observed: "\x1b]702;1.0\x07" }],
    }
    const switchable = { rule: "switchable", reason: "silence is open until the resource is enabled" } as const
    expect(record(reply, switchable).status).toBe("supported")
    const timeout: ProbeCallbackResult = {
      pass: false,
      response: "x",
      observation: { outcome: "inconclusive", reason: "no-response", assertionType: "query_reply", note: "timeout" },
    }
    expect(record(timeout, { rule: "switchable", reason: "r" })).toStrictEqual(record(timeout))
  })

  test("an invalid declaration reaching the recorder is refused, never applied", () => {
    expect(() => record(fenced(), { rule: "switchable", reason: " " })).toThrow(/invalid silence rule/)
    expect(() => record(fenced(), { rule: "consumes", reason: "r" } as unknown as SilenceDeclaration)).toThrow(
      /invalid silence rule/,
    )
  })
})

// @cto 767c9bcd ruling 3: Kitty keyboard detection reads a DA1-only capture with its own parser; it marks the silence
// through the helper and the recorder grades it, recording exactly the Unsupported result the probe decided itself.
test("Kitty keyboard detection marks a DA1-only capture, and the default rule records the result it used to decide", async () => {
  const id = "extensions.kitty-keyboard.disambiguate"
  const kitty = ALL_PROBES.find((probe) => probe.id === id)?.term
  if (!kitty) throw new Error(`${id} has no term arm`)
  const result = await kitty({
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => globalThis.crypto.randomUUID(),
    cols: 80,
    rows: 24,
    write() {},
    queryWithSentinelOutcome: async () => ({
      match: null,
      reason: "sentinel",
      raw: DA1,
      rawBase64: Buffer.from(DA1).toString("base64"),
      sentinel: { atMs: 2, graceMs: 250 },
    }),
  } as unknown as TermProbeSource)
  expect(isFencedSilence(result.observation)).toBe(true)
  const note =
    "DA1 answered without any Kitty keyboard flags reply; the protocol is not supported (necessary-condition negative; key-event conformance was not tested)"
  const assertion = {
    featureId: id,
    assertionType: "query_reply" as const,
    kind: "negative" as const,
    expected: "A complete Kitty keyboard flags reply answers before the DA1 reply",
    observed: DA1,
    rawReplyRef: id,
  }
  const recordAs = (observation: Omit<Observation, "featureId">) =>
    recordExecutedProbe({
      featureId: id,
      attempt,
      observation: { featureId: id, ...observation, rawReplyRef: id },
      assertions: [assertion],
      rawReplyRef: id,
    })
  const recorded = recordAs(result.observation!)
  // Before #33165's ruling 3 the probe returned this observation itself.
  const before = recordAs({ outcome: "unsupported", assertionType: "query_reply", note })
  expect(JSON.stringify(recorded)).toBe(JSON.stringify(before))
  expect(recorded).toMatchObject({ status: "unsupported", reason: note })
})

// Ruling 7 (@cto be3fb080): a multiplexer arm keeps its hop rule. A silence that may have stopped at the hop is never
// marked, so no row rule, the default included, turns it into Unsupported.
test("a multiplexer silence that may have stopped at the hop stays as it is today", async () => {
  const read = ALL_PROBES.find((probe) => probe.id === "extensions.osc52-read")?.term
  if (!read) throw new Error("extensions.osc52-read has no term arm")
  const ctx = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => globalThis.crypto.randomUUID(),
    mux: "tmux",
    cols: 80,
    rows: 24,
    write() {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    queryWithSentinel: async () => null,
    // The fenced shape: DA1 alone with its measured window, the shape the helper marks on a direct terminal.
    queryWithSentinelOutcome: async () => ({
      match: null,
      reason: "sentinel",
      raw: DA1,
      rawBase64: Buffer.from(DA1).toString("base64"),
      sentinel: { atMs: 3, graceMs: 250 },
    }),
    queryMode: async () => null,
    withClipboardFixture: async (work) =>
      work({
        baseline: "baseline",
        tmuxSetClipboard: "on",
        readText: async () => "baseline",
        writeText: async () => {},
      }),
  } as TermProbeSource
  const result = await read(ctx)
  expect(isFencedSilence(result.observation)).toBe(false)
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "no-response" })
  const recorded = recordExecutedProbe({
    featureId: "extensions.osc52-read",
    attempt,
    observation: { featureId: "extensions.osc52-read", ...result.observation! },
    assertions: [],
  })
  expect(recorded.status).toBe("probe-invalid")
  expect(recorded.reason).toMatch(/set-clipboard=on; default set-clipboard=external required for negative grade/)
})

test.each([
  { expected: "probe-todo", focused: false },
  { expected: "unsupported", focused: true },
] as const)(
  "OSC 52 read under an X clipboard grant gives $expected after silence when focus is $focused",
  async ({ expected, focused }) => {
    const read = ALL_PROBES.find((probe) => probe.id === "extensions.osc52-read")?.term
    if (!read) throw new Error("extensions.osc52-read has no term arm")
    const steps: string[] = []
    const ctx = {
      kind: "live",
      now: () => Date.now(),
      randomUUID: () => globalThis.crypto.randomUUID(),
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      input: focused
        ? {
            focusRoundTrip: async () => {
              steps.push("focused")
              return { ownedWindowId: "1", helperWindowId: "2", focusedWindowIds: ["1", "2", "1"] }
            },
          }
        : undefined,
      queryWithSentinelOutcome: async () => {
        steps.push("queried")
        return {
          match: null,
          reason: "sentinel",
          raw: DA1,
          rawBase64: Buffer.from(DA1).toString("base64"),
          sentinel: { atMs: 3, graceMs: 250 },
        }
      },
      withClipboardFixture: async (work) =>
        work({
          baseline: "baseline",
          readProfile: { profile: "allow", setting: 'alacritty -o terminal.osc52="CopyPaste"' },
          realKeyEvent: async () => {
            throw new Error("Reading must not inject a key")
          },
          readText: async () => "baseline",
          writeText: async () => {},
        }),
    } as TermProbeSource
    const result = await read(ctx)
    expect(steps).toEqual(focused ? ["focused", "queried"] : ["queried"])
    if (expected === "unsupported") expect(result.observation).toMatchObject({ outcome: expected })
    else
      expect(result.tests ?? []).toContainEqual(
        expect.objectContaining({ status: expected, reason: expect.stringMatching(/focus/) }),
      )
  },
)

// The reader leaves the times out when the wait behind the DA1 answer was cut short (tty.ts). OSC 7501 filled in zeros and
// read a No (#34529), so every app test that asks this way meets such a terminal once.
test("no app test decides on a silence whose wait was cut short", async () => {
  const decided: string[] = []
  let asking = 0
  for (const { id, term } of ALL_PROBES) {
    let asked = false
    const source = {
      kind: "live",
      cols: 80,
      rows: 24,
      now: () => 0,
      randomUUID: () => "00000000-0000-4000-8000-000000000000",
      locale: () => "en_US.UTF-8",
      write: () => {},
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }),
      query: async () => null,
      queryMode: async () => null,
      queryWithSentinel: async () => null,
      queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
      queryWithSentinelOutcome: async () => {
        asked = true
        return { match: null, reason: "sentinel", raw: DA1, rawBase64: btoa(DA1) }
      },
    } as unknown as TermProbeSource
    const run = async () => term?.(source)
    // A test that needs more than this terminal offers may stop, but not after it has asked.
    const result = await run().catch((error: unknown) => {
      if (asked) throw new Error(`${id} stopped after it asked`, { cause: error })
    })
    if (!asked) continue
    asking += 1
    const outcome = result?.observation?.outcome
    if (isFencedSilence(result?.observation) || outcome === "supported" || outcome === "unsupported") decided.push(id)
  }
  expect(asking).toBeGreaterThan(80)
  // Kitty's protocol settles it by the order alone: a DA1 answer with no flags reply before it means "not supported".
  expect(decided.filter((id) => !id.startsWith("extensions.kitty-keyboard"))).toEqual([])
})

const roundTrip = {
  ownedWindowId: "1",
  helperWindowId: "2",
  focusedWindowIds: ["1", "2", "1"] as [string, string, string],
}

test.each([
  ["three round trips with their keys and no report", {}, "unsupported"],
  ["a report for each switch", { reports: "\x1b[O\x1b[I" }, "supported"],
  ["only half of the report", { reports: "\x1b[O" }, "not decided"],
  ["a key lost behind each switch", { keyLost: true }, "not decided"],
  ["a multiplexer around it", { insideMultiplexer: true }, "not decided"],
  ["silence, though it answers that it knows the mode", { knows: "2" }, "not decided"],
  ["silence, and it answers that it doesn't know the mode", { knows: "0" }, "unsupported"],
] as const)(
  "focus tracking after %s",
  async (_name, faults: { reports?: string; keyLost?: true; insideMultiplexer?: true; knows?: string }, expected) => {
    const focus = ALL_PROBES.find((probe) => probe.id === "modes.focus-tracking")?.term
    if (!focus) throw new Error("modes.focus-tracking has no term arm")
    let on = false
    let away = false
    let arrived = ""
    const result = await focus({
      kind: "live",
      ...(faults.insideMultiplexer && { insideMultiplexer: true }),
      write: (sequence) => {
        if (sequence.includes("?1004")) on = sequence.endsWith("h")
      },
      queryWithSentinel: async () => (faults.knows ? ["", faults.knows] : null),
      input: {
        injectClick: async () => {},
        injectKey: async (key) => {
          if (!(faults.keyLost && on && away)) arrived += key
        },
        focusRoundTrip: async () => {
          away = true
          if (on) arrived += faults.reports ?? ""
          return roundTrip
        },
      },
      readInjected: async (_pattern, _timeout, inject) => {
        arrived = ""
        await inject()
        return { match: null, reason: arrived ? "reply" : "timeout", raw: arrived, rawBase64: btoa(arrived) }
      },
    } as unknown as TermProbeSource)
    const outcome = result.observation?.outcome
    if (expected === "not decided") expect(["supported", "unsupported"]).not.toContain(outcome)
    else expect(outcome).toBe(expected)
  },
)

test.each([
  ["moves on and is reported", "\x1b[<32;10;5M", "supported"],
  ["only its release arrives, from another cell", "\x1b[<0;10;5m", "unsupported"],
  ["only a release from the cell of the press arrives", "\x1b[<0;3;5m", "not decided"],
] as const)("a drag that %s", async (_name, report, expected) => {
  const drag = ALL_PROBES.find((probe) => probe.id === "input.button-event-mouse")?.term
  if (!drag) throw new Error("input.button-event-mouse has no term arm")
  let arrived = ""
  const result = await drag({
    kind: "live",
    write: () => {},
    queryWithSentinel: async () => null,
    input: {
      injectClick: async () => {
        arrived = "\x1b[<0;3;5M\x1b[<0;3;5m"
      },
      injectKey: async () => {
        arrived += "a"
      },
      injectDrag: async () => {
        arrived = report
      },
    },
    readInput: async (pattern, _timeout, inject) => {
      await inject?.()
      const match = pattern.exec(arrived)
      return match ? [...match] : null
    },
  } as unknown as TermProbeSource)
  const outcome = result.observation?.outcome
  if (expected === "not decided") expect(["supported", "unsupported"]).not.toContain(outcome)
  else expect(outcome).toBe(expected)
})

// GitHub's Mac: a 1024 wide screen, and in cmux the text begins 240 points into the window (#34529). The last points
// before the window's edge take no click, so column 96 is out of reach until cmux's side bar is hidden.
// The classic Windows console writes them as UTF-8, but sends the old form only up to column 95 (run 52841616084).
const CONTROL_FAILED = "UTF8 mouse reset coordinate/key or tracking-reset control failed"
test.each([
  ["writes them as UTF-8", true, "all", "supported", undefined],
  ["keeps the old bytes", false, "all", "unsupported", undefined],
  ["writes them as UTF-8 and ends the old form at 95", true, "to 95", "supported", undefined],
  ["writes them as UTF-8, with a side bar in the way", true, "bar", "supported", undefined],
  ["keeps the old bytes, with a side bar in the way", false, "bar", "unsupported", undefined],
  ["ends the old form at 95 and does not know 1005", false, "to 95", "unsupported", undefined],
  ["reports nothing more once 1005 is off", true, "none", undefined, CONTROL_FAILED],
  ["answers in another form once 1005 is off", true, "other", undefined, CONTROL_FAILED],
  // Writes UTF-8 without 1005 as well: only the change from the SGR form shows that it knows the mode.
  ["always writes UTF-8, and SGR while both are on", true, "stays", undefined, "Open: the same UTF-8 form"],
  ["always writes UTF-8, and 1005 replaces SGR (Zellij 0.46.1)", true, "newest", "supported", undefined],
  ["always writes UTF-8, and any mode replaces SGR", true, "any", undefined, "Open: the same UTF-8 form"],
] as const)(
  "columns past 95 on a narrow screen, a terminal that %s",
  async (_name, knows1005, old, expected, reason) => {
    const probe = ALL_PROBES.find((one) => one.id === "modes.utf8-mouse-1005")?.term
    if (!probe) throw new Error("modes.utf8-mouse-1005 has no term arm")
    const modes = new Set<string>()
    const sideBar = old === "bar"
    let cols = 94
    let shown: boolean = sideBar
    let toggles = 0
    let arrived: number[] = []
    const bytes = (text: string) => [...new TextEncoder().encode(text)]
    const result = await probe({
      kind: "live",
      now: () => Date.now(),
      cols: 94,
      rows: 36,
      captureGeometry: { geometry: { cellWidth: 8, cellHeight: 17, textWidth: 752, textHeight: 612 } },
      write: (sequence: string) => {
        for (const [, mode, state] of sequence.matchAll(/\?(\d+)([hl])/g)) {
          if (state === "h") modes.add(mode!)
          else modes.delete(mode!)
          if (state === "h" && (old === "any" ? /1005|9999/ : /1005/).test(mode!) && ["newest", "any"].includes(old)) {
            modes.delete("1006")
          }
        }
      },
      query: async () => ["", "36", String(cols)],
      queryWithSentinel: async () => null,
      input: {
        injectClick: async (_button: number, at = { x: 400, y: 300 }) => {
          if (at.x >= 1012) throw new Error(`the point ${at.x} is off the screen`)
          if (sideBar && at.x >= 1000) return
          const x = Math.floor((at.x - (sideBar && !shown ? 8 : 240)) / 8) + 1
          const y = Math.floor((at.y - 60) / 17) + 1
          if (!modes.has("1000")) return
          if (modes.has("1006")) arrived.push(...bytes(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`))
          else {
            const utf8 = knows1005 && (modes.has("1005") || ["stays", "newest", "any"].includes(old))
            if (!utf8 && old !== "all" && !sideBar && (x > 95 || old === "none")) return
            const cell = utf8 ? bytes(String.fromCharCode(x + 32, y + 32)) : [x + 32, y + (old === "other" ? 33 : 32)]
            arrived.push(27, 91, 77, 32, ...cell, 27, 91, 77, 35, ...cell)
          }
        },
        injectKey: async () => {
          arrived.push(97)
        },
        resizeWindow: async (width: number, height: number) => {
          cols = width === 1400 ? (sideBar ? 96 : 144) : 94
          return { width: 1000, height }
        },
        ...(sideBar && {
          toggleSideBar: async () => {
            toggles += 1
            shown = !shown
            cols = shown ? 96 : 125
          },
        }),
      },
      readInput: async (pattern: RegExp, _timeout: number, inject?: () => Promise<void>) => {
        arrived = []
        await inject?.()
        const match = pattern.exec(String.fromCharCode(...arrived))
        return match ? [...match] : null
      },
      readInjected: async (_pattern: RegExp, _timeout: number, inject: () => Promise<void>) => {
        arrived = []
        await inject()
        const raw = String.fromCharCode(...arrived)
        return { match: null, reason: raw ? "reply" : "timeout", raw, rawBase64: btoa(raw) }
      },
    } as unknown as TermProbeSource)
    const said = result.tests?.[0]?.reason ?? result.notTested?.noObservable
    if (reason === undefined) expect(said).toBeUndefined()
    else expect(said).toContain(reason)
    expect(result.observation?.outcome).toBe(expected)
    expect([shown, toggles]).toEqual([sideBar, sideBar ? 2 : 0])
  },
)
