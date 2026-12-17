import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "modes.reverse-video")!
const NO_PICTURE = "Open: this run has no picture that shows whether the screen was inverted."

function textArm(reply: string | null): TermProbeSource {
  const match = reply === null ? null : (/\x1b\[\?5;([0-9]+)\$y/.exec(reply) as RegExpExecArray | null)
  return {
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    query: async () => null,
    queryWithSentinel: async () => match,
    queryWithSentinelOutcome: async () => ({
      match,
      reason: match === null ? "timeout" : "reply",
      raw: reply ?? "",
      rawBase64: "",
    }),
    queryMode: async () => null,
  } as unknown as TermProbeSource
}

test("a DECRPM reply that says the mode is recognized never decides alone: no picture is To do", async () => {
  const result = await probe.term!(textArm("\x1b[?5;1$y"))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
  expect(result.observation?.outcome).not.toBe("supported")
})

test("a DECRPM reply that the mode cannot be set never decides alone either", async () => {
  const result = await probe.term!(textArm("\x1b[?5;4$y"))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
  expect(result.observation?.outcome).not.toBe("unsupported")
})

test("a silent reply with no picture is To do, not invalid", async () => {
  const result = await probe.term!(textArm(null))
  expect(result.tests?.[0]).toMatchObject({ id: "criterion", status: "probe-todo", reason: NO_PICTURE })
})
