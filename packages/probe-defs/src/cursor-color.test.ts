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

function harness(replies: object[]) {
  const writes: string[] = []
  const responses = [...replies]
  const ctx = {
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

test("B2: a colour set before the query answers OSC 12 on a terminal silent at the start", async () => {
  const reply = "\x1b]12;rgb:1212/3434/5656\x07"
  const { ctx, writes } = harness([silence, { reason: "reply", raw: reply }])
  const result = await read(ctx)
  expect(result.observation).toMatchObject({
    outcome: "supported",
    note: expect.stringContaining("once a colour is set"),
  })
  expect(writes).toContain("\x1b]12;rgb:12/34/56\x07")
  expect(writes).toContain("\x1b]112\x07")
})

test("B2: a terminal silent after the set keeps its measured silence", async () => {
  const { ctx, writes } = harness([silence, silence])
  const result = await read(ctx)
  expect(result.observation?.outcome).not.toBe("supported")
  expect(writes).toContain("\x1b]112\x07")
})
