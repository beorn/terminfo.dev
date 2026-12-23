/**
 * @failure An urxvt 1015 report without the +32 button offset is graded as support, or SGR is still on when 1015 is set.
 *   A terminal that ignores 1015 and answers in X10 form reads as a click that never arrived (WezTerm, #44173).
 * @level l1
 * @consumer input.urxvt-mouse app arm (#45557, LIST-C)
 * @testonly none
 */
import { expect, test } from "vitest"
import { inputProbes, isUrxvtMouse, URXVT_CLICK_SETUP } from "./input.ts"
import type { TermProbeSource } from "./types.ts"

test("an urxvt report must carry the 32 button offset", () => {
  expect(isUrxvtMouse("\x1b[32;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[35;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[0;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[1;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[<0;5;3M")).toBe(false)
})

test("SGR is switched off before 1015 is switched on", () => {
  expect(URXVT_CLICK_SETUP).toBe("\x1b[?1006l\x1b[?1015h")
})

/** Clicks a terminal that answers in SGR form while 1006 is on and with `answer` otherwise. */
function click(answer: string) {
  let [sgr, received] = [false, ""]
  return inputProbes.find((probe) => probe.id === "input.urxvt-mouse")!.term!({
    write: (bytes: string) => {
      if (bytes.includes("?1006")) sgr = bytes.includes("?1006h")
    },
    input: {
      injectClick: async () => {
        received = sgr ? "\x1b[<0;40;12M\x1b[<0;40;12m" : answer
      },
    },
    readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
      await act()
      return pattern.exec(received)
    },
  } as unknown as TermProbeSource)
}

test.each([
  ["urxvt", "\x1b[32;40;12M\x1b[35;40;12M", "\x1b[32;40;12M", "supported"],
  ["X10", "\x1b[M H,\x1b[M#H,", "\x1b[M H,", "unsupported"],
])("a click under 1015 answered in %s form", async (_, answer, report, outcome) => {
  const result = await click(answer)
  expect(result.observation?.outcome).toBe(outcome)
  expect(JSON.parse(result.assertions![0]!.observed)).toMatchObject({ mode: "1015", report })
})

test("a click under 1015 that isn't answered at all decides nothing", async () => {
  await expect(click("")).rejects.toThrow("click did not reach the app")
})
