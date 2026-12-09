/**
 * @failure An engine that declares it keeps no host history (vt100.js and vt220.js from 0.17.0, #34453) measures an
 * empty history on five scrollback rows and grades can't-tell (probe-todo or probe-invalid) instead of Unsupported.
 * @level l1
 * @consumer The canonical headless collector over the registered scrollback, erase and OSC 720 callbacks.
 * @reach imports headless-batch.ts with a real vterm backend; the hostHistory declaration is the adapter field
 * @testonly none
 */
import { createVtermBackend } from "@termless/vterm"
import { createVt100Backend } from "@termless/vt100"
import { createVt220Backend } from "@termless/vt220"
import type { TerminalBackend } from "@termless/core"
import { ALL_PROBES, type ProbeDefinition } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { collectBatch } from "./headless-batch.ts"

// #43042: the five rows #41708's reflow rule did not reach. Grades on main for an empty undeclared history.
const ROWS = [
  { id: "scrollback.accumulate", undeclared: "probe-todo" },
  { id: "scrollback.total-lines", undeclared: "probe-todo" },
  { id: "scrollback.viewport-hold-output", undeclared: "probe-todo" },
  { id: "erase.screen.scrollback", undeclared: "probe-invalid" },
  { id: "extensions.osc720-scroll-up", undeclared: "probe-invalid" },
] as const

const HOST_HISTORY = { available: false, reason: "test engine keeps no lines that scroll off the top" } as const

function definitions(): ProbeDefinition[] {
  return ROWS.map(({ id }) => {
    const found = ALL_PROBES.find((probe) => probe.id === id)
    if (!found) throw new Error(`Missing registry definition ${id}`)
    return found
  })
}

/** Real vterm; `keep` false pins its scrollback to zero rows, `declare` adds the adapter's hostHistory field. */
function vterm({ keep, declare }: { keep: boolean; declare: boolean }) {
  return async (): Promise<TerminalBackend> => {
    const value = createVtermBackend()
    if (!keep) {
      const init = value.init.bind(value)
      value.init = (options) => init({ ...options, scrollbackLimit: 0 })
    }
    if (declare) {
      ;(value as { capabilities: TerminalBackend["capabilities"] }).capabilities = {
        ...value.capabilities,
        hostHistory: HOST_HISTORY,
      } as TerminalBackend["capabilities"]
    }
    return value
  }
}

function statuses(batch: Awaited<ReturnType<typeof collectBatch>>) {
  return Object.fromEntries(batch.results.map((result) => [result.featureId, result.status]))
}

// @failure A declared no-history source reads can't-tell on any of the five rows.
// @level l1
// @consumer The collector's graded rows, reasons and assertion kinds.
test("a source that declares no host history and keeps none grades the five rows Unsupported, named", async () => {
  const batch = await collectBatch(vterm({ keep: false, declare: true }), "vterm", definitions())
  expect(batch.ungradedDiagnostics).toEqual({})
  expect(statuses(batch)).toEqual(Object.fromEntries(ROWS.map(({ id }) => [id, "unsupported"])))
  for (const result of batch.results) {
    // #43083 (@cto 5a6bd322): the row names the engine's own declaration beside the rule's reason.
    expect(result.reason, result.featureId).toContain(`engine keeps no host history: ${HOST_HISTORY.reason}`)
  }
  for (const { id } of ROWS) {
    expect(
      batch.assertions.filter((assertion) => assertion.featureId === id).map((assertion) => assertion.kind),
      id,
    ).toEqual(["negative"])
  }
})

// @failure The rule widens to undeclared sources, hiding a reader that cannot count history behind Unsupported.
// @level l1
// @consumer The same five rows with the declaration removed; only the declaration moves the grade.
test("an undeclared source with an empty history keeps its current grade", async () => {
  const batch = await collectBatch(vterm({ keep: false, declare: false }), "vterm", definitions())
  expect(statuses(batch)).toEqual(Object.fromEntries(ROWS.map(({ id, undeclared }) => [id, undeclared])))
  for (const result of batch.results) expect(result.reason ?? "", result.featureId).not.toContain("no host history")
})

// @failure A declaration overrides measured rows: an engine that retains history is graded by its claim, not its rows.
// @level l1
// @consumer The five rows on a declaring source that keeps its scrollback.
test("a declaring source that keeps rows grades by its rows", async () => {
  const declared = await collectBatch(vterm({ keep: true, declare: true }), "vterm", definitions())
  const plain = await collectBatch(vterm({ keep: true, declare: false }), "vterm", definitions())
  expect(statuses(declared)).toEqual(statuses(plain))
  for (const result of declared.results) {
    expect(result.reason ?? "", result.featureId).not.toContain("no host history")
  }
})

// @failure The shipped DEC adapters still read can't-tell; the controlled vterm source could pass while they do not.
// @level l1
// @consumer Real vt100.js and vt220.js adapters, which declare hostHistory from 0.17.0.
test.for([
  ["vt100", createVt100Backend],
  ["vt220", createVt220Backend],
] as const)("real %s with a hostHistory declaration grades the five rows Unsupported", async ([name, create], context) => {
  const probe = create()
  const declared = (probe.capabilities as { hostHistory?: unknown }).hostHistory
  probe.destroy()
  if (declared === undefined) context.skip(`${name} adapter predates the hostHistory declaration (#34453)`)
  const batch = await collectBatch(async () => create(), name, definitions())
  expect(batch.ungradedDiagnostics).toEqual({})
  expect(statuses(batch)).toEqual(Object.fromEntries(ROWS.map(({ id }) => [id, "unsupported"])))
  for (const result of batch.results) expect(result.reason, result.featureId).toContain("engine keeps no host history")
})

// @failure A reader that reports fewer total lines than screen lines (a negative history count) grades Unsupported on a
// declared engine at viewport-hold, so a reader bug reads as the engine's limit (#43083, @dev/27 718d9fca).
// @level l1
// @consumer The registered viewport-hold callback through the collector, with only the scrollback reading faulted.
test("a declared source whose reader reports a negative history count at viewport-hold never grades Unsupported", async () => {
  const definition = ALL_PROBES.find((probe) => probe.id === "scrollback.viewport-hold-output")!
  const batch = await collectBatch(vterm({ keep: false, declare: true }), "vterm", [
    {
      ...definition,
      lib(ctx) {
        // Each phase resets, then reads fresh, then reads seeded: fault only the seeded (second) reading.
        const scrollback = ctx.getScrollback.bind(ctx)
        const reset = ctx.reset.bind(ctx)
        let reads = 0
        return definition.lib!({
          ...ctx,
          capabilities: ctx.capabilities,
          reset: () => {
            reads = 0
            reset()
          },
          getScrollback: () => {
            const reading = scrollback()
            return ++reads === 2 ? { ...reading, totalLines: reading.screenLines - 1 } : reading
          },
        })
      },
    },
  ])
  expect(batch.results).toHaveLength(1)
  expect(batch.results[0]!.status).not.toBe("unsupported")
  expect(batch.results[0]!.reason ?? "").not.toContain("no host history")
  // The seeded-geometry guard refuses the reading before the history check, so the helper never sees it; the measured
  // count passed at this site keeps it exactly-zero even if that guard moves.
  expect(batch.results[0]!.reason).toContain("invalid seeded geometry or readings")
})
