/**
 * @failure A reset row grades its result from a set step that never changed the colour: the query-only arm
 *   says Unsupported or Untestable although this run never saw a change for the reset to undo. An unproved
 *   set stays To do; a set the run's own state proves ignored is Untestable (no setup) and
 *   says there is nothing to reset.
 * @level l1
 * @consumer extensions.osc110-reset-fg (colorResetAppProbe and colorResetProbe arms), fed a set that does not take.
 * @testonly none
 */
import { expect, test } from "vitest"
import { COLOUR_NOT_CHANGED_FIRST, NO_COLOUR_TO_RESET_LIBRARY } from "./extensions.ts"
import { ALL_PROBES } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { TermProbeSource } from "./types.ts"

const RESET_ROW = "extensions.osc110-reset-fg"
const START = "rgb:aa/aa/aa"

test("an app arm that never moved the queried colour stays To do", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === RESET_ROW)?.term
  if (!read) throw new Error("extensions.osc110-reset-fg has no term arm")
  const raw = `\x1b]10;${START}\x07`
  const pattern = /\x1b\]10;(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i
  const writes: string[] = []
  const ctx = {
    write(sequence: string) {
      writes.push(sequence)
    },
    // The terminal keeps answering the colour it already had: the OSC 10 set had no visible effect.
    queryWithSentinelOutcome: async (sequence: string) => ({
      match: pattern.exec(raw),
      reason: "reply" as const,
      raw,
      rawBase64: btoa(raw),
    }),
  } as unknown as TermProbeSource
  const result = await read(ctx)
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([
    expect.objectContaining({ status: "probe-todo", reason: expect.stringContaining(COLOUR_NOT_CHANGED_FIRST) }),
  ])
  // The probe still ran its reset and read the result back, whatever the setup result.
  expect(writes).toContain("\x1b]110\x07")
})

test("a library whose own state ignores the set is Untestable (no setup)", async () => {
  const probe = ALL_PROBES.find((entry) => entry.id === RESET_ROW)
  if (!probe?.lib) throw new Error("extensions.osc110-reset-fg has no lib arm")
  const raw = `\x1b]10;${START}\x07`
  const result = await probe.lib({
    ...inertLibProbeSource(),
    // The library keeps reporting the colour it already had: its set had no effect.
    feedCapture: (sequence: string) => (sequence === "\x1b]10;?\x07" ? raw : ""),
  })
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([expect.objectContaining({ status: "untestable", reason: NO_COLOUR_TO_RESET_LIBRARY })])
})

test("a library highlight query that never moved stays To do", async () => {
  const id = "extensions.osc117-reset-highlight-bg"
  const probe = ALL_PROBES.find((entry) => entry.id === id)
  if (!probe?.lib) throw new Error(`${id} has no lib arm`)
  const raw = "\x1b]17;rgb:aa/bb/cc\x07"
  const result = await probe.lib({
    ...inertLibProbeSource(),
    feedCapture: (sequence: string) => (sequence === "\x1b]17;?\x07" ? raw : ""),
  })
  expect(result.tests).toEqual([expect.objectContaining({ status: "probe-todo", reason: COLOUR_NOT_CHANGED_FIRST })])
  // The app arm asks the same question through the terminal and answers the same way.
  if (!probe.term) throw new Error(`${id} has no term arm`)
  const pattern = /\x1b\]17;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\x07|\x1b\\)/i
  const app = await probe.term({
    write: () => {},
    queryWithSentinelOutcome: async () => ({
      match: pattern.exec(raw),
      reason: "reply" as const,
      raw,
      rawBase64: btoa(raw),
    }),
  } as unknown as TermProbeSource)
  expect(app.tests).toEqual([expect.objectContaining({ status: "probe-todo", reason: COLOUR_NOT_CHANGED_FIRST })])
})
