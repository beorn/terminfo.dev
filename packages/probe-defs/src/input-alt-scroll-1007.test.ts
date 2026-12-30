/**
 * @failure modes.alt-scroll-1007 calls a program that sends the same arrow keys whether mode 1007 is on or off
 *   Supported (Kitty and WezTerm do), or reads an alternate screen that is not on as a working mode (#44175 6).
 * @level l1
 * @consumer input.alt-scroll-1007 probe arm, as the collector stores its row
 * @testonly none
 */
import { expect, test } from "vitest"
import { altScroll1007 } from "./input.ts"
import type { TermProbeSource } from "./types.ts"

const report = (button: number, at = "40;12") => `\x1b[<${button};${at}M`

/**
 * Replies arm by arm, in the probe's own order: the wheel with mouse modes, then 1007 off, on and off again. The last
 * one repeats: a quiet terminal stays quiet when the probe turns the wheel further.
 */
function terminal(replies: [string, string, string, string], options: { mode?: string; mux?: true } = {}) {
  const writes: string[] = []
  let arm = 0
  return {
    writes,
    source: {
      write: (bytes: string) => writes.push(bytes),
      input: { injectClick: async () => {}, injectKey: async () => {} },
      readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
        await act()
        const reply = replies[Math.min(arm++, replies.length - 1)]!
        return pattern.test(reply) ? [reply] : null
      },
      queryMode: async () => options.mode ?? "set",
      ...(options.mux ? { insideMultiplexer: true as const } : {}),
    } as unknown as TermProbeSource,
  }
}

const ARROWS = "\x1b[A".repeat(3) + "a"

test.each([
  ["one report", [report(64) + "a", "a", ARROWS, "a"]],
  ["Ghostty's three reports", [report(64, "31;11").repeat(3) + "a", "a", ARROWS, "a"]],
  ["Alacritty's two reports", [report(64, "45;15").repeat(2) + "a", "a", "\x1bOA".repeat(6) + "a", "a"]],
])("a wheel turn answered with %s is a supported row", async (_, replies) => {
  const { source } = terminal(replies as [string, string, string, string])
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions![0]!.action).toBe("alt-scroll-1007:4")
})

test("arrows that stay on after the mode is reset decide nothing, because the mode is not what makes them", async () => {
  const { source } = terminal([report(64) + "a", "a", ARROWS, ARROWS])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
})

// #44175 row 6: the same arrows with the mode off, on and off again mean 1007 changes nothing.
test("the same arrows with the mode off, on and off again is Unsupported, as Kitty and WezTerm send them", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, ARROWS, ARROWS], { mode: "reset" })
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.assertions![0]!.action).toBe("alt-scroll-1007:4")
})

test("the same arrows inside a multiplexer decide nothing, because an outer program may make them", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, ARROWS, ARROWS], { mode: "reset", mux: true })
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("form this test does not decide")
})

test("arrows with the mode on and a different count with it off decide nothing", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, "\x1bOA".repeat(6) + "a", ARROWS])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
})

test("a quiet wheel three times with mode 1049 set is Unsupported, as tmux's own rule has it today", async () => {
  const { source } = terminal([report(64) + "a", "a", "a", "a"], { mode: "set" })
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("unsupported")
})

test("a quiet wheel three times with no mode 1049 answer decides nothing", async () => {
  const { source } = terminal([report(64) + "a", "a", "a", "a"], { mode: "unknown" })
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("alternate screen")
})

test("an arm that misses its ending plain a decides nothing", async () => {
  const { source } = terminal([report(64) + "a", "a", ARROWS, "\x1b[A"])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("ending plain-a control")
})

test.each([
  ["a click among the reports", report(64) + report(0) + "a"],
  ["a 65 report", report(65) + "a"],
  ["a 64 report after plain a", "a" + report(64) + "a"],
])("a control with %s still decides nothing", async (_, control) => {
  const { source } = terminal([control, "a", ARROWS, "a"])
  const result = await altScroll1007(source)
  expect(result.notTested?.noObservable).toContain("did not reach the pane")
})
