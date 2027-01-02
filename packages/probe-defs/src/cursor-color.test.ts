/**
 * @failure The OSC 12 app probe asks before any colour is set, so Alacritty — which answers only after a
 *   set — and tmux are published Unsupported for a cursor colour they do report (FIXLIST B2).
 * @level l1
 * @consumer extensions.osc12-cursor-color term arm, fed a silent first read.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const read = ALL_PROBES.find((entry) => entry.id === "extensions.osc12-cursor-color")?.term
if (!read) throw new Error("extensions.osc12-cursor-color has no term arm")

const silence = {
  match: null,
  reason: "sentinel" as const,
  raw: "\x1b[?62;22c",
  rawBase64: btoa("\x1b[?62;22c"),
  sentinel: { atMs: 3, graceMs: 250 },
}

function harness(replies: object[], options: { disposableTerminal?: true } = {}) {
  const writes: string[] = []
  const responses = [...replies]
  const ctx = {
    ...(options.disposableTerminal && { disposableTerminal: true as const }),
    write(sequence: string) {
      writes.push(sequence)
    },
    // A reply is matched with the pattern the probe itself passes (@dev/3 fbaa6ebc: a test-owned pattern with a
    // capture group hid that the probe's own pattern has none).
    queryWithSentinelOutcome: async (_query: string, pattern: RegExp) => {
      const next = responses.shift() as { reason: string; raw: string } | undefined
      if (!next) throw new Error("unexpected extra colour query")
      const match = next.reason === "reply" ? pattern.exec(next.raw) : null
      return { ...next, match, rawBase64: btoa(next.raw) }
    },
  } as unknown as TermProbeSource
  return { ctx, writes }
}

test("B2: a colour set before the query answers OSC 12 on a disposable terminal silent at the start", async () => {
  const reply = "\x1b]12;rgb:1212/3434/5656\x07"
  const { ctx, writes } = harness([silence, { reason: "reply", raw: reply }], { disposableTerminal: true })
  const result = await read(ctx)
  expect(result.observation).toMatchObject({
    outcome: "supported",
    note: expect.stringContaining("once a colour is set"),
  })
  expect(writes).toContain("\x1b]12;rgb:12/34/56\x07")
  expect(writes).toContain("\x1b]112\x07")
})

test("B2 / Piece 122 pt 1: a disposable terminal silent after the set grades fenced-silence by query_reply even when capture is available", async () => {
  const { ctx, writes } = harness([silence, silence], { disposableTerminal: true })
  let captureCalled = false
  const withCapture = {
    ...ctx,
    capture: async () => {
      captureCalled = true
      throw new Error("OSC 12 query-only rule must not take screenshots")
    },
  } as unknown as TermProbeSource
  const result = await read(withCapture)
  expect(captureCalled).toBe(false)
  expect(result.pass).toBe(false)
  expect(result.observation).toMatchObject({
    outcome: "inconclusive",
    reason: "fenced-silence",
    assertionType: "query_reply",
  })
  expect(writes).toContain("\x1b]112\x07")
})

test.each([
  ["extensions.osc10-fg-color", 10, 110],
  ["extensions.osc11-bg-color", 11, 111],
  ["extensions.osc12-cursor-color", 12, 112],
] as const)(
  "Piece 122 pt 1: %s runs read-only in somebody else's terminal and seeds only in ours",
  async (id, code, resetCode) => {
    const probe = ALL_PROBES.find((entry) => entry.id === id)
    if (!probe?.term) throw new Error(`${id} has no term arm`)
    expect(probe.termWrites).toBe("query")
    expect(probe.termNeedsDisposable).toBeUndefined()
    const term = probe.term

    // 1. Somebody else's terminal that answers -> Supported and zero writes
    const answered = harness([{ reason: "reply", raw: `\x1b]${code};rgb:1010/2020/3030\x07` }])
    const yesFirst = await term(answered.ctx)
    expect(yesFirst.pass).toBe(true)
    expect(yesFirst.observation).toMatchObject({
      outcome: "supported",
      assertionType: "query_reply",
    })
    expect(answered.writes).toEqual([])

    // 2. Somebody else's terminal that stays silent -> open (not Unsupported / fenced-silence) and zero writes
    const unownedSilent = harness([silence])
    const openUnowned = await term(unownedSilent.ctx)
    expect(openUnowned.pass).toBe(false)
    expect(openUnowned.observation).toBeUndefined()
    expect(openUnowned.tests).toEqual([
      expect.objectContaining({
        status: "probe-todo",
        reason: expect.stringContaining("we don't change your colors to find out"),
      }),
    ])
    expect(unownedSilent.writes).toEqual([])

    // 3a. Our disposable terminal silent initially, answers with seeded colour -> Supported (query_reply) and resets
    const seeded = harness([silence, { reason: "reply", raw: `\x1b]${code};rgb:1212/3434/5656\x07` }], {
      disposableTerminal: true,
    })
    const yes = await term(seeded.ctx)
    expect(yes.pass).toBe(true)
    expect(yes.observation).toMatchObject({
      outcome: "supported",
      assertionType: "query_reply",
    })
    expect(seeded.writes).toContain(`\x1b]${code};rgb:12/34/56\x07`)
    expect(seeded.writes.filter((w) => w === `\x1b]${resetCode}\x07`)).toHaveLength(1)

    // 3b. Our disposable terminal silent both before and after seed -> fenced-silence (Unsupported in collector) and resets once
    const silent = harness([silence, silence], { disposableTerminal: true })
    const no = await term(silent.ctx)
    expect(no.pass).toBe(false)
    expect(no.observation).toMatchObject({
      outcome: "inconclusive",
      reason: "fenced-silence",
      assertionType: "query_reply",
    })
    expect(silent.writes.filter((w) => w === `\x1b]${resetCode}\x07`)).toHaveLength(1)

    // Post-seed reply with a different RGB stays open (never Supported)
    const wrongColor = harness([silence, { reason: "reply", raw: `\x1b]${code};rgb:ffff/ffff/ffff\x07` }], {
      disposableTerminal: true,
    })
    const mismatch = await term(wrongColor.ctx)
    expect(mismatch.pass).toBe(false)
    expect(mismatch.observation?.outcome).not.toBe("supported")
    expect(mismatch.observation?.outcome).not.toBe("unsupported")
    expect(wrongColor.writes.filter((w) => w === `\x1b]${resetCode}\x07`)).toHaveLength(1)

    // Post-seed sentinel with stray bytes stays open (never throws on nullable sentinelSilenceResult)
    const noisy = harness(
      [silence, { reason: "sentinel", raw: "stray\x1b[?62;22c", sentinel: { atMs: 3, graceMs: 250 } }],
      { disposableTerminal: true },
    )
    const stray = await term(noisy.ctx)
    expect(stray.pass).toBe(false)
    expect(stray.observation?.outcome).not.toBe("supported")
    expect(stray.observation?.outcome).not.toBe("unsupported")
    expect(noisy.writes.filter((w) => w === `\x1b]${resetCode}\x07`)).toHaveLength(1)
  },
)
