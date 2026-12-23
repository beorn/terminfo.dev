/**
 * @failure A slow machine reads "no": a click report that comes after a quiet second is graded Unsupported, and Up
 *   stuck in application form reads as a result (#44175 row 4). A key or click that overtakes the switch written
 *   before it is prevented in one place, the collector (unified.test.ts, "the position question before a press").
 * @level l1
 * @consumer the app arms of input.x10-mouse, input.kitty-click-events and modes.application-cursor
 * @testonly none
 */
import { expect, test } from "vitest"
import { inputProbes } from "./input.ts"
import { modesProbes } from "./modes.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

type Terminal = {
  /** Reports a click in X10 form while mode 9 is on. */
  x10?: true
  /** Reports a click inside a prompt marked click_events=1. */
  promptClicks?: true
  /** Up is SS3 A while application cursor keys are on; "always" sends SS3 A whatever the mode. */
  applicationCursor?: true | "always"
  /** What this read (counted from 0) waited for arrives after it has closed. */
  slowRead?: number
}

function terminal(kind: Terminal) {
  const modes = new Set<string>()
  let [prompt, arrived, reads] = [false, "", 0]
  const click = () => {
    if (modes.has("1000")) return modes.has("1006") ? "\x1b[<0;40;12M\x1b[<0;40;12m" : "\x1b[M H,\x1b[M#H,"
    if (modes.has("9") && kind.x10) return "\x1b[M H,"
    return prompt && kind.promptClicks ? "\x1b[<0;40;12M\x1b[<0;40;12m" : ""
  }
  const up = () =>
    kind.applicationCursor === "always" || (kind.applicationCursor && modes.has("1")) ? "\x1bOA" : "\x1b[A"
  return {
    write: (bytes: string) => {
      for (const [, mode, on, mark] of bytes.matchAll(/\x1b\[\?(\d+)([hl])|\x1b\]133;(A;click_events=1|B)\x07/g)) {
        if (mark) prompt = mark !== "B"
        else if (on === "h") modes.add(mode!)
        else modes.delete(mode!)
      }
    },
    queryWithSentinel: async () => null,
    input: {
      injectClick: async () => {
        arrived += click()
      },
      injectKey: async (key: string) => {
        arrived += key === "Up" ? up() : key
      },
    },
    readInput: async (pattern: RegExp, _ms?: number, act?: () => Promise<void>) => {
      arrived = ""
      await act?.()
      return reads++ === kind.slowRead ? null : pattern.exec(arrived)
    },
  } as unknown as TermProbeSource
}

const run = (id: string, kind: Terminal) =>
  [...inputProbes, ...modesProbes].find((definition) => definition.id === id)!.term!(terminal(kind))

const outcome = (result: ProbeCallbackResult) => result.observation?.outcome
const noResult = (result: ProbeCallbackResult) => ({
  outcome: outcome(result),
  status: result.tests?.[0]?.status,
  reason: result.tests?.[0]?.reason,
})

const KEY_MISSING = "The key pressed after the click did not arrive, so nothing shows whether the click was reported"

test.each([
  ["input.x10-mouse", { x10: true }, "supported"],
  ["input.x10-mouse", {}, "unsupported"],
  ["input.kitty-click-events", { promptClicks: true }, "supported"],
  ["input.kitty-click-events", {}, "unsupported"],
  ["modes.application-cursor", { applicationCursor: true }, "supported"],
  ["modes.application-cursor", {}, "unsupported"],
] as const)("%s on a prompt terminal %j reads %s", async (id, kind, expected) => {
  expect(outcome(await run(id, kind))).toBe(expected)
})

test.each([
  ["input.x10-mouse", { x10: true, slowRead: 1 }],
  ["input.kitty-click-events", { promptClicks: true, slowRead: 2 }],
  ["input.kitty-click-events", { promptClicks: true, slowRead: 3 }],
] as const)("%s decides nothing when the click's read closes before its key arrives (%j)", async (id, kind) => {
  expect(noResult(await run(id, kind))).toEqual({
    outcome: undefined,
    status: "probe-todo",
    reason: KEY_MISSING,
  })
})

test("a click read ends on the key, and the record keeps what came before it", async () => {
  const x10 = JSON.parse((await run("input.x10-mouse", { x10: true })).response!)
  expect(x10).toMatchObject({ mode: "9", read: "\x1b[M H,a", report: "\x1b[M H," })
  const silent = JSON.parse((await run("input.x10-mouse", {})).response!)
  expect(silent).toMatchObject({ mode: "9", read: "a", report: null })
  const prompt = JSON.parse((await run("input.kitty-click-events", { promptClicks: true })).response!)
  expect(prompt).toMatchObject({ unmarked: "a", negativeControl: null, read: "\x1b[<0;40;12M\x1b[<0;40;12ma" })
  expect(prompt.report).toBe("\x1b[<0;40;12M")
})

test("Up in application form with the mode reset decides nothing", async () => {
  const result = await run("modes.application-cursor", { applicationCursor: "always" })
  expect(noResult(result)).toEqual({
    outcome: undefined,
    status: "probe-todo",
    reason: "Up was in application form with the mode reset, so the set and reset readings cannot be compared",
  })
  expect(JSON.parse(result.response!)).toMatchObject({ reset: "\x1bOAa", set: "\x1bOAa", resetAgain: "\x1bOAa" })
})
