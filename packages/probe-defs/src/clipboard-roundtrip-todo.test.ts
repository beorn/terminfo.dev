/**
 * @failure A non-mux OSC 52 roundtrip whose clipboard never changes reads as probe-invalid "control failed"
 *   rather than To do: without a separate selection owner the negative cannot be graded, and that is a state of
 *   the run, not evidence against the terminal.
 * @level l1
 * @consumer extensions.osc52-clipboard app arm.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc52-clipboard")
if (!probe?.term) throw new Error("missing extensions.osc52-clipboard term arm")

test("a non-mux roundtrip that leaves the clipboard at its baseline reads To do", async () => {
  let clock = 0
  const result = await probe.term({
    rows: 24,
    cols: 80,
    now: () => (clock += 5),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    write() {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    withClipboardFixture: async (work) =>
      work({
        baseline: "run sentinel",
        writeDeadlineMs: 30,
        writePollMs: 1,
        readText: async () => "run sentinel",
        writeText: async () => {},
      }),
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
  } as unknown as TermProbeSource)
  expect(result.tests).toEqual([
    {
      id: "criterion",
      status: "probe-todo",
      reason: "Open: this run can't check the terminal's clipboard on its own. No result yet.",
    },
  ])
  expect(result.observation).toBeUndefined()
})
