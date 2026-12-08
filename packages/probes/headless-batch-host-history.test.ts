/**
 * Reflow's history phases and a source's hostHistory declaration (@cto f5c8857d, #41708).
 *
 * A measured empty history is either a read this run could not make or the engine's own limit. Only an audited
 * declaration from the source (vt100.js and vt220.js from 0.17.0 keep no host history, #34453) names it the engine's
 * limit; a declaration never overrides what the rows measure.
 */
import { resolve as resolveLibvterm } from "@termless/libvterm"
import type { TerminalBackend } from "@termless/core"
import { expect, test } from "vitest"
import { extensionsProbes } from "../probe-defs/src/extensions.ts"
import { collectBatch } from "./headless-batch.ts"

const reflow = extensionsProbes.filter((probe) => probe.id === "extensions.reflow")
const declared = { available: false, reason: "fixture: this engine keeps no host history" } as const

/** libvterm, optionally holding no history, optionally declaring that it keeps none. */
function libvterm(scrollbackLimit: number | undefined, declares: boolean): () => Promise<TerminalBackend> {
  return async () => {
    const backend = await resolveLibvterm(scrollbackLimit === undefined ? {} : { scrollbackLimit })
    if (declares) Object.assign(backend, { capabilities: { ...backend.capabilities, hostHistory: declared } })
    return backend
  }
}

async function historyTests(producer: () => Promise<TerminalBackend>) {
  expect(reflow).toHaveLength(1)
  const batch = await collectBatch(producer, "libvterm", reflow)
  expect(batch.ungradedDiagnostics).toEqual({})
  const tests = batch.results[0]!.tests ?? []
  return ["history-grow", "history-shrink"].map((id) => {
    const found = tests.find((each) => each.id === id)
    return { id, status: found?.status, reason: found?.reason }
  })
}

// @failure An engine that keeps no history by design reads as a broken probe (probe-todo) instead of its own limit.
// @level l1
// @consumer The reflow probe's history phases through the real collector.
test("a source that declares no host history and retains none grades unsupported", async () => {
  expect(await historyTests(libvterm(0, true))).toEqual(
    ["history-grow", "history-shrink"].map((id) => ({
      id,
      status: "unsupported",
      reason: "engine keeps no host history",
    })),
  )
})

// @failure A read gap on an undeclared source is graded as an engine limit: a false Unsupported.
// @level l1
// @consumer The reflow probe's history phases through the real collector.
test("an undeclared source that retains no history stays probe-todo", async () => {
  expect(await historyTests(libvterm(0, false))).toEqual(
    ["history-grow", "history-shrink"].map((id) => ({
      id,
      status: "probe-todo",
      reason: "engine retained no history",
    })),
  )
})

// @failure A declaration overrides measured rows, hiding what the engine actually keeps.
// @level l1
// @consumer The reflow probe's history phases through the real collector.
test("a declaring source that retains history grades by its rows, as an undeclared one does", async () => {
  const measured = await historyTests(libvterm(undefined, false))
  expect(measured.map(({ status }) => status)).not.toContain("probe-todo")
  expect(await historyTests(libvterm(undefined, true))).toEqual(measured)
})
