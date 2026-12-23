/**
 * @failure device.decrpm read Unsupported for Zellij 0.46.0, which reports modes 2026, 2027 and 2031 and drops every
 *   other mode request without a reply. The probe asked mode 7 only, so silence on one mode read as "sends no mode
 *   reports" (run c06a0d82f15358abe677f2e3a5f1a233: mode 7 silent, mode 2031 reported; #44175).
 * @level l1
 * @consumer device.decrpm, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { deviceProbes } from "./device.ts"
import { isFencedSilence } from "./helpers.ts"
import type { LibProbeSource, TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const END_MARKER_ANSWER = "\x1b[?62;52c"
const MODE_7 = "\x1b[?7$p"
const MODE_2026 = "\x1b[?2026$p"

const probe = deviceProbes.find((definition) => definition.id === "device.decrpm")!

/** A terminal that reports the listed modes with the listed state, says nothing to any other, and always answers the end marker. */
function terminal(reports: Readonly<Record<number, number>>) {
  const asked: string[] = []
  const answer = (query: string, pattern: RegExp): TerminalQueryOutcome => {
    asked.push(query)
    const mode = Number(/^\x1b\[\?(\d+)\$p$/.exec(query)?.[1])
    const state = reports[mode]
    const raw = (state === undefined ? "" : `\x1b[?${mode};${state}$y`) + END_MARKER_ANSWER
    const match = state === undefined ? null : pattern.exec(raw)
    return match
      ? { match: [...match], reason: "reply", raw, rawBase64: "" }
      : { match: null, reason: "sentinel", raw, rawBase64: "", sentinel: { atMs: 1, graceMs: 250 } }
  }
  return { asked, answer }
}

async function bothArms(reports: Readonly<Record<number, number>>) {
  const forApp = terminal(reports)
  const app = await probe.term!({
    queryWithSentinelOutcome: async (query: string, pattern: RegExp) => forApp.answer(query, pattern),
  } as unknown as TermProbeSource)
  const forLibrary = terminal(reports)
  const library = probe.lib!({ queryWithSentinelOutcome: forLibrary.answer } as unknown as LibProbeSource)
  return [
    { result: app, asked: forApp.asked },
    { result: library, asked: forLibrary.asked },
  ]
}

test("a terminal that reports mode 2026 and is silent on mode 7 reads Supported, and the record says which mode answered", async () => {
  for (const { result, asked } of await bothArms({ 2026: 2 })) {
    expect(asked).toEqual([MODE_7, MODE_2026])
    expect(result.observation).toMatchObject({
      outcome: "supported",
      note: "Mode 7 got no reply; mode 2026 was reported",
    })
    expect(result.assertions?.[0]).toMatchObject({ kind: "positive", observed: "\x1b[?2026;2$y" })
    expect(JSON.parse(result.response!)).toEqual([END_MARKER_ANSWER, "\x1b[?2026;2$y" + END_MARKER_ANSWER])
  }
})

test("silence on both modes is the fenced silence, and it names both requests", async () => {
  for (const { result, asked } of await bothArms({})) {
    expect(asked).toEqual([MODE_7, MODE_2026])
    expect(isFencedSilence(result.observation)).toBe(true)
    expect(result.assertions?.[0]).toMatchObject({
      kind: "negative",
      expected: "a complete DECRPM reply to the request for mode 7 or for mode 2026",
      observed:
        "mode 7: DA1 answered at +1ms; no reply through the 250 ms window; " +
        "mode 2026: DA1 answered at +1ms; no reply through the 250 ms window",
    })
  }
})

test("a terminal that answers mode 7 is asked nothing more", async () => {
  for (const { result, asked } of await bothArms({ 7: 1, 2026: 2 })) {
    expect(asked).toEqual([MODE_7])
    expect(result.observation?.outcome).toBe("supported")
    expect(result.observation?.note).toBeUndefined()
  }
  for (const { result, asked } of await bothArms({ 7: 0, 2026: 2 })) {
    expect(asked).toEqual([MODE_7])
    expect(result.tests?.[0]?.status).toBe("probe-todo")
  }
})

test("silence on mode 7 and 'mode unknown' for 2026 decides nothing", async () => {
  for (const { result, asked } of await bothArms({ 2026: 0 })) {
    expect(asked).toEqual([MODE_7, MODE_2026])
    expect(isFencedSilence(result.observation)).toBe(false)
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(result.tests?.[0]?.status).toBe("probe-todo")
  }
})
