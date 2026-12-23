/**
 * @failure modes.alt-scroll-1007 reads "the wheel-up control did not reach the pane" on terminals that answer one
 *   wheel turn with several SGR reports, although the effect works: Ghostty sends three reports, Alacritty two (#44173).
 * @level l1
 * @consumer input.alt-scroll-1007 probe arm, as the collector stores its row
 * @testonly none
 */
import { expect, test } from "vitest"
import { altScroll1007 } from "./input.ts"
import type { TermProbeSource } from "./types.ts"

const report = (button: number, at = "40;12") => `\x1b[<${button};${at}M`

/** Replies arm by arm, in the probe's own order: the wheel with mouse modes, the reset arm, the 1007 arm. */
function terminal(replies: [string, string, string]) {
  const writes: string[] = []
  let arm = 0
  return {
    writes,
    source: {
      write: (bytes: string) => writes.push(bytes),
      input: { injectClick: async () => {}, injectKey: async () => {} },
      readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
        await act()
        const reply = replies[arm++] ?? ""
        return pattern.test(reply) ? [reply] : null
      },
      queryMode: async () => "set",
    } as unknown as TermProbeSource,
  }
}

test.each([
  ["one report", [report(64) + "a", "a", "\x1b[A".repeat(3) + "a"]],
  ["Ghostty's three reports", [report(64, "31;11").repeat(3) + "a", "a", "\x1b[A".repeat(3) + "a"]],
  ["Alacritty's two reports", [report(64, "45;15").repeat(2) + "a", "a", "\x1bOA".repeat(6) + "a"]],
])("a wheel turn answered with %s is a supported row", async (_, replies) => {
  const { source } = terminal(replies as [string, string, string])
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions![0]!.action).toBe("alt-scroll-1007:4")
})

test.each([
  ["a click among the reports", report(64) + report(0) + "a"],
  ["a 65 report", report(65) + "a"],
  ["a 64 report after plain a", "a" + report(64) + "a"],
])("a control with %s still decides nothing", async (_, control) => {
  const { source } = terminal([control, "a", "\x1b[A".repeat(3) + "a"])
  const result = await altScroll1007(source)
  expect(result.notTested?.noObservable).toContain("did not reach the pane")
})
