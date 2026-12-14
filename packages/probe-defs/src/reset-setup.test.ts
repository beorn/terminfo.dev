/**
 * @failure An OSC reset probe grades Unsupported from a failed setup step (the set never changed the
 *   queried colour), which is evidence about our setup, not about the reset (FIXLIST B7, Zellij 0.46.0).
 * @level l1
 * @consumer extensions.osc104/110/111/112 reset app arm (`colorResetAppProbe`), fed a set that does not take.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

test("B7: a set that does not take leaves the reset unverified, never Unsupported", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === "extensions.osc110-reset-fg")?.term
  if (!read) throw new Error("extensions.osc110-reset-fg has no term arm")
  const raw = "\x1b]10;rgb:aa/aa/aa\x07"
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
    expect.objectContaining({
      status: "untestable",
      reason: expect.stringContaining("Untestable (no setup)"),
    }),
  ])
  // The probe still ran its reset and read the result back, whatever the setup result.
  expect(writes).toContain("\x1b]110\x07")
})
