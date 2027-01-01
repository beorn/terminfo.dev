/**
 * @failure A catalog id that no probe covers passes a group's contract unnamed, or a probe reads supported on a source
 *   that does nothing.
 * @level l0
 * @consumer 28453 group harness adopters (28454); 2026-10-09 @dev/10 review.
 * @testonly none
 */
import { expect, test } from "vitest"
import {
  contractGaps,
  inertLibProbeSource,
  regradeRow,
  replayTermProbeSource,
  type NamedUnavailable,
} from "./group-harness.ts"
import { ALL_PROBES } from "../index.ts"

test("contractGaps names a catalog-only id, unless the spec declares it named-unavailable", () => {
  const probes = [{ id: "group.bound" }, { id: "group.other" }] as never
  const contract = [{ id: "group.bound", expected: "decided", claim: "bound" }] as never
  const withCatalog = [...(contract as Array<{ id: string }>), { id: "group.catalog-only" }] as never
  expect(contractGaps(probes, withCatalog).unknown).toEqual(["group.catalog-only"])
  const unavailable: NamedUnavailable[] = [
    { id: "group.catalog-only", reason: "no-semantic-observable", noObservable: "no definition in the frozen suite" },
  ]
  expect(contractGaps(probes, withCatalog, unavailable).unknown).toEqual([])
  expect(contractGaps(probes, withCatalog, unavailable).misdeclared).toEqual([])
  // a declared-unavailable id that DOES have a probe is a contradiction
  const bad: NamedUnavailable[] = [{ id: "group.bound", reason: "no-semantic-observable", noObservable: "x" }]
  expect(contractGaps(probes, withCatalog, bad).misdeclared).toEqual(["group.bound"])
})

test.each(ALL_PROBES.map((probe) => [probe.id, probe] as const))(
  "do-nothing check: %s never reads supported on an inert LibProbeSource",
  (_id, probe) => {
    if (!probe.lib) return
    const result = probe.lib(inertLibProbeSource())
    expect(result.observation?.outcome).not.toBe("supported")
  },
)

test("Piece 98 #4: replayTermProbeSource and regradeRow enforce UndeclaredTerminalGeometry", async () => {
  const undeclared = replayTermProbeSource(new Map(), {}, { id: "input.button-event-mouse" })
  expect(() => undeclared.rows).toThrow(/accessed undeclared or unavailable terminal geometry/)
  expect(() => undeclared.cols).toThrow(/accessed undeclared or unavailable terminal geometry/)

  const declared = replayTermProbeSource(new Map(), {}, { id: "modes.deccolm", termNeedsGeometry: true })
  expect(declared.cols).toBe(80)
  expect(declared.rows).toBe(24)

  await expect(
    regradeRow(
      {
        id: "input.button-event-mouse",
        term: async (ctx) => ({ pass: ctx.rows > 0 }),
      } as never,
      { id: "input.button-event-mouse", expected: "decided", claim: "mouse" },
      {
        term: replayTermProbeSource(new Map()),
      },
    ),
  ).rejects.toMatchObject({ name: "UndeclaredTerminalGeometry" })
})
