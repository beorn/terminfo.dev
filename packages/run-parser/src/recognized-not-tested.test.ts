/**
 * @failure A stored mode row the retired rule A graded Untestable ("Recognized; effect not tested") keeps showing
 *   Untestable although the terminal said it knows the mode and our test never checked the effect, which is our gap
 *   (#44175, @cpo/term 895a76bf, @cto 63037797); or the rule also moves an Untestable that names why no permitted way
 *   exists; or it outlives the last stored row it moves.
 * @level l1
 * @consumer run-parser stored-result reader; docs/data/selected-results.ts site load phase.
 * @testonly none
 */
import { expect, test } from "vitest"
import { RECOGNIZED_NOT_TESTED_PREFIX } from "@terminfo/probe-defs"
import { RECOGNIZED_NOT_TESTED_STORED_BRANCH, readStoredRecognizedNotTested } from "./index.ts"
import { assertRecognizedNotTestedRuleLive } from "../../../docs/data/selected-results.ts"

const declared = (reason: string) =>
  ({
    featureId: "modes.bracketed-paste",
    status: "untestable",
    reason,
    criterionBranch: "headless-observable-review",
    rawReplyRef: "modes.bracketed-paste",
    attempt: { scope: "probe" },
    tests: [{ id: "declared-untestable", status: "untestable", reason, assertionRefs: [], attempt: { scope: "probe" } }],
  }) as never

test("a stored recognized-not-tested Untestable reads Probe to-do with its reason kept", () => {
  const reason = `${RECOGNIZED_NOT_TESTED_PREFIX}DECRPM mode 2004 returned reset (Ps 2), and bracketed-paste effect needs owned clipboard, key injection and input readback`
  const moved = readStoredRecognizedNotTested(declared(reason))
  expect(moved).toMatchObject({
    status: "probe-todo",
    reason,
    criterionBranch: RECOGNIZED_NOT_TESTED_STORED_BRANCH,
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  })
})

test("an Untestable that names why no permitted way exists stays Untestable", () => {
  const reason =
    "Untestable (no setup): in this run OSC 4 set did not change the painted colour, while a made-up OSC control stayed stable and a same-run SGR reference painted distinctly, so the reset or colour stack has nothing to act on."
  expect(readStoredRecognizedNotTested(declared(reason))).toBeUndefined()
})

test("a row already stored as Probe to-do passes through unchanged", () => {
  const reason = `${RECOGNIZED_NOT_TESTED_PREFIX}DECRPM mode 2004 returned reset (Ps 2), and bracketed-paste effect needs owned clipboard, key injection and input readback`
  const todo = {
    featureId: "modes.bracketed-paste",
    status: "probe-todo",
    reason,
    tests: [{ id: "criterion", status: "probe-todo", reason, assertionRefs: [], attempt: { scope: "none" } }],
  } as never
  expect(readStoredRecognizedNotTested(todo)).toBeUndefined()
})

test("the site load fails loud once the rule moves no stored row", () => {
  const run = (criterionBranch?: string) => ({ results: [{ criterionBranch }] })
  expect(assertRecognizedNotTestedRuleLive([run(RECOGNIZED_NOT_TESTED_STORED_BRANCH), run()])).toBe(1)
  expect(() => assertRecognizedNotTestedRuleLive([run(), run("headless-observable-review")])).toThrow(
    /moved no stored row across 2 runs.*delete the rule/u,
  )
})
