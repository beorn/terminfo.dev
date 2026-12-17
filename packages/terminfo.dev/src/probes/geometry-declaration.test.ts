/**
 * @failure A term arm reads ctx.rows/ctx.cols before its first query without declaring termNeedsGeometry;
 *   createTermProbeSource refuses that read by name, so every app arm refuses and no app can decide the row.
 * @level l1
 * @consumer The per-arm geometry contract of createTermProbeSource.
 * @testonly none
 */
import { expect, it } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { createTermProbeSource } from "./unified.ts"

const refusal = () =>
  Object.assign(new Error("reached a collector read this census does not provide"), { name: "CensusStub" })

it("no term arm reads terminal geometry it never declared", { timeout: 120_000 }, async () => {
  const undeclared: string[] = []
  for (const probe of ALL_PROBES) {
    if (probe.term === null || probe.termNeedsGeometry === true) continue
    const source = createTermProbeSource({
      probe,
      utf8Decoding: async () => {
        throw refusal()
      },
    })
    source.write = () => {}
    source.now = () => 0
    source.queryCursorPosition = async () => null
    source.query = () => Promise.reject(refusal())
    source.queryWithSentinel = () => Promise.reject(refusal())
    source.queryOutcome = () => Promise.reject(refusal())
    source.queryWithSentinelOutcome = () => Promise.reject(refusal())
    source.queryMode = () => Promise.reject(refusal())
    source.measureRenderedWidth = () => Promise.reject(refusal())
    source.readInput = () => Promise.reject(refusal())
    source.readInjected = () => Promise.reject(refusal())
    try {
      await probe.term(source)
    } catch (error) {
      if (error instanceof Error && error.name === "UndeclaredTerminalGeometry") undeclared.push(probe.id)
    }
  }
  expect(undeclared, "termNeedsGeometry is missing on arms that read the measured grid").toEqual([])
})
