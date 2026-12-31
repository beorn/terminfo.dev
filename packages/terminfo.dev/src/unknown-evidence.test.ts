/**
 * @spec issue 34529: a row whose test stores a kind of evidence the run's reader doesn't know ends by itself.
 * @failure one such row threw the whole run away and cost twelve other results (Terminal, Dec 31, 2026).
 * @level l1
 * @consumer the collector: runProbeBatch
 */
import { expect, it } from "vitest"
import { ALL_PROBES, type ProbeCallbackResult } from "@terminfo/probe-defs"
import { runProbeBatch } from "./probes/unified.ts"

it("ends the row with an unknown kind of evidence and keeps the other row's result", async () => {
  const [strange, good] = ["extensions.osc440-audio", "device.primary-da"].map((id) => {
    const probe = ALL_PROBES.find((entry) => entry.id === id)
    if (!probe) throw new Error(`no probe ${id}`)
    return probe
  }) as [(typeof ALL_PROBES)[number], (typeof ALL_PROBES)[number]]
  const answer = (assertionType: string) =>
    ({
      pass: true,
      note: "seen",
      observation: { outcome: "supported", assertionType, note: "seen" },
      tests: [{ id: "criterion", status: "supported", reason: "seen" }],
      assertions: [{ assertionType, kind: "positive", expected: "a sound", observed: "a sound" }],
    }) as unknown as ProbeCallbackResult
  const before = [strange, good].map(({ term, termWrites, termNeedsDisposable }) => ({
    term,
    termWrites,
    termNeedsDisposable,
  }))
  try {
    for (const probe of [strange, good]) Object.assign(probe, { termWrites: "query", termNeedsDisposable: undefined })
    strange.term = async () => answer("process_state")
    good.term = async () => answer("query_reply")
    const batch = await runProbeBatch({ ids: [strange.id, good.id] })
    const row = (id: string) => batch.results.find((entry) => entry.featureId === id)
    expect(row(strange.id)?.status).toBe("probe-invalid")
    expect(row(strange.id)?.reason).toContain("names a kind of evidence the reader doesn't know: process_state")
    expect(batch.assertions.map(({ assertionType }) => assertionType)).toEqual(["query_reply"])
    expect(row(good.id)?.status).toBe("supported")
  } finally {
    ;[strange, good].forEach((probe, index) => Object.assign(probe, before[index]))
  }
})
