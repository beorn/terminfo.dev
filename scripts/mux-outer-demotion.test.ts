/**
 * @failure The mux-input demotion (@cto fa07833c, #33304) ran only in the instrument's cells.json, so the site and the
 *   status map, which read placed raw drafts, graded tmux's x10-mouse, application-keypad, modify-other-keys,
 *   modify-other-keys-3 and pixel-mouse Unsupported although outer Kitty of the same version reads them Unsupported too.
 *   Row 20 (#44175): Zellij's extensions.sixel, sixel-da1 and sixel-geometry-report read Unsupported, measured inside
 *   Kitty, which has no Sixel; inside WezTerm the same Zellij supports all three. The demotion took input rows only.
 * @level l1
 * @consumer composeContextSummaries (loadSelectedResults, write-selection, public results) through applyOuterAbsent (#33665).
 * @testonly none
 */
import { expect, test } from "vitest"
import { loadFeatures } from "@terminfo/catalog"
import type { LoadedRun } from "@terminfo/run-parser"
import { CONTENT_DIR, loadStoredRuns } from "../packages/admin/corpus-placement.ts"
import { probeHash } from "../packages/admin/versions.ts"
import { applyOuterAbsent, publicOuterAbsentReason } from "../docs/data/mux-outer-demotion.ts"
import { compatibilitySubjects, joinedAppCells } from "../docs/data/current-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { selectionFile } from "../docs/data/write-selection.ts"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { projectResults, type SelectedContextCell } from "../docs/data/selected-results.ts"

// #33665 recorded this placed pair when all five Kitty rows measured Unsupported.
const TMUX_RUN = "fb5ebbe99ab6bbf784f279a1d5d99301"
const KITTY_UNSUPPORTED_RUN = "ce4f24d228321812c6a4d4b36c76690b"
const KITTY_TODO_RUN = "987caecbe543d98b0f7ac47b822d9641"
const FIVE = [
  "input.modify-other-keys",
  "input.modify-other-keys-3",
  "input.pixel-mouse",
  "input.x10-mouse",
  "modes.application-keypad",
]
// #44175 row 20. The placed tmux run above also reads Unsupported on the geometry question inside that Kitty.
const SIXEL = ["extensions.sixel", "extensions.sixel-da1", "extensions.sixel-geometry-report"]
const TMUX_DEMOTED = ["extensions.sixel-geometry-report", ...FIVE]
// Zellij 0.46.0 inside Kitty 0.51.1 (Nov 27), bare Kitty 0.51.1 of the same suite, and Zellij 0.46.0 inside WezTerm.
const ZELLIJ_IN_KITTY = "c06a0d82f15358abe677f2e3a5f1a233"
const KITTY_SIXEL_RUN = "539844bd99c5080400e866d488ea4923"
const ZELLIJ_IN_WEZTERM = "7bb26faa1fc40f40faea8e6e2ba8b567"

// 34760: keep only the runs this file asserts on. Retaining the whole parsed corpus peaked at 3.7 GiB in one
// worker, above the 3 GiB worker RSS cap, so the watchdog SIGKILLed the file; the projecting form drops every
// other run as soon as it is parsed.
const catalog = Object.keys(loadFeatures(CONTENT_DIR))
const fixtureIds = new Set([
  TMUX_RUN,
  KITTY_UNSUPPORTED_RUN,
  KITTY_TODO_RUN,
  ZELLIJ_IN_KITTY,
  KITTY_SIXEL_RUN,
  ZELLIJ_IN_WEZTERM,
])
const placed = loadStoredRuns(CONTENT_DIR, catalog, (run) => (fixtureIds.has(run.runId) ? run : null))

function placedRun(runId: string): LoadedRun {
  const run = placed.find((candidate) => candidate?.runId === runId)
  if (!run) throw new Error(`placed run ${runId} is absent from ${CONTENT_DIR}`)
  return run
}

/** One context's cells as composition leaves them before the demotion: each result graded as measured. */
function cellsOf(run: LoadedRun): Record<string, SelectedContextCell> {
  return Object.fromEntries(
    (run.results ?? []).map((result) => [
      result.featureId,
      {
        origin: { runId: run.runId, resultId: result.featureId },
        run,
        result,
        featureResult: {
          featureId: result.featureId,
          status: result.status,
          strength: 3,
          probeId: result.featureId,
          conflictingProbes: [],
        },
      } as unknown as SelectedContextCell,
    ]),
  )
}

test("the placed tmux run's five input rows and its Sixel geometry result read To do beside outer Kitty, measured status and outer run kept", () => {
  const tmux = placedRun(TMUX_RUN)
  const outer = placedRun(KITTY_UNSUPPORTED_RUN)
  expect(tmux.subject.outerTerminal).toBe("kitty")
  expect(tmux.outerApp?.subject.version).toBe("0.49.2")
  const cells = cellsOf(tmux)
  const before = Object.fromEntries(Object.entries(cells).map(([id, cell]) => [id, cell.featureResult?.status]))
  expect(applyOuterAbsent("mux:tmux", cells, [outer])).toEqual([])
  const demoted = Object.keys(cells).filter((id) => cells[id]?.outerAbsent !== undefined)
  expect(demoted.sort()).toEqual(TMUX_DEMOTED)
  for (const id of FIVE) {
    expect(cells[id]).toMatchObject({
      featureResult: { status: "probe-todo", strength: null },
      result: { status: "unsupported" },
      origin: { runId: TMUX_RUN },
      outerAbsent: { terminalId: "kitty", version: "0.49.2", runId: outer.runId, measured: "unsupported" },
    })
    expect(cells[id]!.outerAbsent!.reason).toBe(
      `To do (no setup): ${tmux.results!.find((r) => r.featureId === id)!.reason ? `${tmux.results!.find((r) => r.featureId === id)!.reason}; ` : ""}measured only inside kitty 0.49.2 (run ${outer.runId}), which itself reads Unsupported on this feature`,
    )
  }
  // Every other cell keeps the status it was composed with, including Unsupported rows outside these six.
  for (const [id, cell] of Object.entries(cells)) {
    if (!TMUX_DEMOTED.includes(id)) expect(cell.featureResult?.status).toBe(before[id])
  }
})

test("Zellij's three Sixel results inside Kitty read To do beside outer Kitty, and stay when the outer terminal reads yes", () => {
  const zellij = placedRun(ZELLIJ_IN_KITTY)
  const kitty = placedRun(KITTY_SIXEL_RUN)
  expect(zellij.subject.outerTerminal).toBe("kitty")
  expect(zellij.outerApp?.subject.version).toBe(kitty.subject.version)
  for (const id of SIXEL) {
    const measured = zellij.results!.find((result) => result.featureId === id)
    expect(measured?.status, `${id} measured inside Kitty`).toBe("unsupported")
    expect(measured?.assertionType, `${id} is no input row`).not.toBe("input_bytes")
  }
  const cells = cellsOf(zellij)
  applyOuterAbsent("mux:zellij", cells, [kitty])
  for (const id of SIXEL) {
    expect(cells[id], id).toMatchObject({
      featureResult: { status: "probe-todo", strength: null },
      result: { status: "unsupported" },
      origin: { runId: ZELLIJ_IN_KITTY },
      outerAbsent: { terminalId: "kitty", version: kitty.subject.version, runId: kitty.runId, measured: "unsupported" },
    })
  }
  // The same run beside an outer reading that says yes on the three: the "no" is the multiplexer's own and stays.
  const outerYes = {
    ...kitty,
    runId: "outer-reads-yes",
    path: "content/outer-reads-yes.json",
    results: kitty.results!.map((result) =>
      SIXEL.includes(result.featureId) ? { ...result, status: "supported" } : result,
    ),
  } as unknown as LoadedRun
  const kept = cellsOf(zellij)
  applyOuterAbsent("mux:zellij", kept, [outerYes])
  for (const id of SIXEL) {
    expect(kept[id]?.featureResult?.status, `${id} keeps what the run measured`).toBe("unsupported")
    expect(kept[id]?.outerAbsent, `${id} is not demoted`).toBeUndefined()
  }
})

test("with the Kitty result open, the join takes the result of the same Zellij measured inside WezTerm", () => {
  const inKitty = placedRun(ZELLIJ_IN_KITTY)
  const real = placedRun(ZELLIJ_IN_WEZTERM)
  expect(SIXEL.map((id) => real.results!.find((result) => result.featureId === id)?.status)).toEqual([
    "supported",
    "supported",
    "supported",
  ])
  // The placed WezTerm run was taken from other code than the Kitty run (19 probe-defs modules differ), and the join
  // refuses that by its own third test. Here it stands as a run from the Kitty run's commit: the same suite and
  // source revision, every result, assertion and picture its own.
  const inWezterm = {
    ...real,
    suiteId: inKitty.suiteId,
    probeHash: inKitty.probeHash,
    suiteProbeCount: inKitty.suiteProbeCount,
    catalogIds: inKitty.catalogIds,
    catalogEntrySha256: inKitty.catalogEntrySha256,
    probeExecution: inKitty.probeExecution,
    sourceRevision: inKitty.sourceRevision,
  } as LoadedRun
  const runs = [inKitty, placedRun(KITTY_SIXEL_RUN), inWezterm]
  const projection = projectResults(runs, catalog, { currentProbeHash: probeHash() }, [])
  const subjects = compatibilitySubjects(projection, CONTENT_DIR)
  const published = publicResults(projection, subjects, joinedAppCells(projection, subjects, CONTENT_DIR))
  const zellij = Object.values(published.selectedByBackend).find((entry) => entry.selected.subject?.id === "zellij")
  if (!zellij) throw new Error("no Zellij summary published")
  // The fifth field of a context key is the terminal around the multiplexer (selected-results.ts contextKey).
  const outerOf = (context: string) => (JSON.parse(context.slice(context.indexOf("@[") + 1)) as unknown[])[4]
  // The page's main run stays the one inside Kitty; only the three results come from the run inside WezTerm.
  expect(outerOf(zellij.contextKey)).toBe("kitty")
  for (const id of SIXEL) {
    const result = zellij.selected.featureResults[id]
    expect(result?.status, id).toBe("supported")
    expect(result?.origin, id).toEqual({ runId: ZELLIJ_IN_WEZTERM, resultId: id })
    expect(
      result?.joined?.from.map((grade) => [outerOf(grade.context), grade.status]),
      id,
    ).toEqual([["wezterm", "supported"]])
    expect(zellij.selected.sources[result!.origin.runId], id).toBeDefined()
  }
}, 30_000)

test("a mux run inside a terminal that reads yes for the feature decides, and the demotion no longer applies", () => {
  const tmux = placedRun(TMUX_RUN)
  const kitty = placedRun(KITTY_UNSUPPORTED_RUN)
  const yes = (run: LoadedRun) =>
    (run.results ?? []).map((result) => (FIVE.includes(result.featureId) ? { ...result, status: "supported" } : result))
  const xtermOuter = {
    ...kitty,
    runId: "xterm-supported",
    path: "content/xterm-supported.json",
    subject: { ...kitty.subject, id: "xterm", version: "412" },
    results: yes(kitty),
  } as unknown as LoadedRun
  const insideXterm = {
    ...tmux,
    subject: { ...tmux.subject, outerTerminal: "xterm" },
    outerApp:
      tmux.outerApp === undefined
        ? undefined
        : { ...tmux.outerApp, subject: { ...tmux.outerApp.subject, id: "xterm", version: "412" } },
  } as unknown as LoadedRun
  const cells = cellsOf(insideXterm)
  expect(applyOuterAbsent("mux:tmux-in-xterm", cells, [kitty, xtermOuter])).toEqual([])
  for (const id of FIVE) {
    expect(cells[id]?.featureResult?.status, `${id} keeps what the run measured`).toBe("unsupported")
    expect(cells[id]?.outerAbsent, `${id} is not demoted`).toBeUndefined()
  }
})

test("no placed outer Kitty, or none at the recorded version: no demotion, and the refusal names why", () => {
  const tmux = placedRun(TMUX_RUN)
  const outer = placedRun(KITTY_UNSUPPORTED_RUN)
  const none = cellsOf(tmux)
  const [missing] = applyOuterAbsent("mux:tmux", none, [])
  expect(missing).toMatch(/no decided bare reading of outer terminal kitty in placed kitty\/linux runs \(0\)/)
  expect(Object.values(none).some((cell) => cell.outerAbsent !== undefined)).toBe(false)
  const otherVersion: LoadedRun = { ...outer, subject: { ...outer.subject, version: "0.48.0" } }
  const stale = cellsOf(tmux)
  const [mismatch] = applyOuterAbsent("mux:tmux", stale, [otherVersion])
  expect(mismatch).toMatch(/is 0\.48\.0, the mux run recorded 0\.49\.2/)
  expect(Object.values(stale).some((cell) => cell.outerAbsent !== undefined)).toBe(false)
})

// A placed partial measurement must not clear the established evidence for unrelated mux inputs.
test.each(["unrelated selection", "attempted TODO", "decided support"] as const)(
  "composition uses the newest decided placed outer reading for each input with a newer %s",
  (mode) => {
    const first = FIVE[0]!
    const earlier = placedRun(KITTY_UNSUPPORTED_RUN)
    const partial = placedRun(KITTY_TODO_RUN)
    const earlierInput = earlier.results?.find((result) => result.featureId === first)
    if (!earlierInput) throw new Error(`Missing outer input fixture for ${first}`)
    const status = mode === "decided support" ? "supported" : "probe-todo"
    const later: LoadedRun =
      mode === "unrelated selection"
        ? partial
        : {
            ...partial,
            rawReplies: {
              ...partial.rawReplies,
              "collector.selection": JSON.stringify({ ids: [first] }),
            },
            assertions:
              status === "supported" ? [{ featureId: first, kind: "positive", assertionType: "input_bytes" }] : [],
            results: partial.results?.map((result) =>
              result.featureId === first
                ? {
                    ...earlierInput,
                    status,
                    tests: [
                      {
                        id: "criterion",
                        status,
                        attempt: earlierInput.attempt,
                        assertionRefs: status === "supported" ? [0] : [],
                      },
                    ],
                  }
                : result,
            ),
          }
    const runs = [placedRun(TMUX_RUN), earlier, later]
    const projection = projectResults(runs, catalog, { currentProbeHash: probeHash() }, [])
    const context = Object.values(projection.contexts).find((summary) => summary.subject?.id === "tmux")
    if (!context) throw new Error(`no tmux context composed from run ${TMUX_RUN}`)
    for (const id of FIVE) {
      const supportedOnOuter = id === first && mode === "decided support"
      expect(context.cells[id]?.featureResult?.status).toBe(supportedOnOuter ? "unsupported" : "probe-todo")
      expect(context.cells[id]?.outerAbsent?.runId).toBe(supportedOnOuter ? undefined : earlier.runId)
    }
    expect(context.outerAbsentRefusals).toBeUndefined()
  },
  30_000,
)

test("a demoted To do is unpublished, its selection row names Kitty and the run, and its public reason has no hashes (#39484)", () => {
  const runs = [placedRun(TMUX_RUN), placedRun(KITTY_UNSUPPORTED_RUN)]
  const projection = projectResults(runs, catalog, { currentProbeHash: probeHash() }, [])
  const selection = selectionFile(projection, new Set(), CONTENT_DIR)
  const subjects = compatibilitySubjects(projection, CONTENT_DIR)
  const published = publicResults(projection, subjects, joinedAppCells(projection, subjects, CONTENT_DIR))
  const tmux = Object.values(published.projection.contexts).find((summary) => summary.subject?.id === "tmux")
  expect(tmux).toBeDefined()
  for (const id of FIVE) {
    // #37341 Q4: published run documents carry decided results only, so a demoted To do is absent there.
    expect(tmux!.featureResults[id], `${id} is not published as decided`).toBeUndefined()
    const row = selection.cells.find((cell) => cell.featureId === id && cell.terminalId === "tmux")
    expect(row?.status).toBe("probe-todo")
    expect(row?.outerAbsent?.measured).toBe("unsupported")
    expect(row?.reason).toContain("measured only inside kitty 0.49.2 (run ")
    const expected = publicOuterAbsentReason({ terminalId: "kitty", version: "0.49.2" })
    expect(expected).toContain("Measured only inside kitty 0.49.2")
    expect(expected).not.toMatch(/\{|"mode":|[0-9a-f]{32}/i)
    const card = buildCardModel({
      status: "probe-todo",
      featureId: id,
      featureName: id,
      subjectKind: "mux",
      reason: expected,
    })
    expect(card.measured).toBe(false)
    expect(card.closing).not.toMatch(/\{|"mode":|[0-9a-f]{32}/i)
  }
}, 30_000)
