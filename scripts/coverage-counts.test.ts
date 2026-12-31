/**
 * @failure A coverage readout prints internal labels or a percentage of the tested features instead of the two counts
 *   the site, the admin tools and the CLI all promise (#37341 D1, D2 and D12, @cpo/term bfbbc644), or a page that folds
 *   published cells throws once undecided cells are no longer published (#37341 Q4).
 * @level l1
 * @consumer terminfo.dev home, terminal, OS and baseline pages; `terminfo here`, the admin app, mux and server
 *   summaries (`${currentSupportedShare(a)} · ${currentCoverageSentence(a, ids)}`), the admin report and status lines
 * @testonly none
 */
import { join } from "node:path"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { describe, expect, it } from "vitest"
import type { ProbeResult } from "@terminfo/probe-defs"
import { defaultAppComparison } from "../docs/data/app-comparison.ts"
import { platformSources, resultCountsLine, terminalSummary } from "../docs/data/result-summary.ts"
import { baselineReadout } from "../docs/data/baseline-readouts.ts"
import { compareSupport } from "../docs/data/result-categories.ts"
import {
  aggregateCurrentResults,
  currentCoverageSentence,
  currentSupportedShare,
  liveRollupInputs,
  rollupInputs,
} from "../docs/data/release-scope.ts"

const root = join(import.meta.dirname, "..")
/** A real stored run: 141 Supported, 80 Unsupported, 34 Untestable, 7 PROBE TODO, 2 PROBE INVALID of 264 graded. */
const REAL_RUN = "content/probes-apps/alacritty-0.17.0-linux-4828c88a9bd250a9d8ed53793526662d.json"
const LABELS = /PROBE|NOT MEASURED|manual by design|environment|%/i

const realRun = () =>
  JSON.parse(readStoredRunText(join(root, REAL_RUN), join(root, "content"))) as { results: ProbeResult[] }

it("ranks by more support, then fewer unsupported results, then name", () => {
  const rows = [
    { name: "A", supported: 1, unsupported: 2 },
    { name: "C", supported: 1, unsupported: 1 },
    { name: "B", supported: 1, unsupported: 1 },
    { name: "D", supported: 2, unsupported: 2 },
  ]
  rows.sort((a, b) => compareSupport(a, b, a.name, b.name))
  expect(rows.map((row) => row.name)).toEqual(["D", "B", "C", "A"])
})

describe("public summaries for sparse measurements", () => {
  it("counts only explicit failures and leaves app-only positions out of the baseline", () => {
    const counts = { supported: 72, unsupported: 0, untestable: 1, "probe-todo": 6, "probe-invalid": 0, "app-only": 2 }
    expect(baselineReadout({ counts }).text).toBe("72 of 79 supported · 0 unsupported · 1 untestable · 6 no result yet")
  })

  it("prints one line in the row words, with untestable kept apart from no result (@cpo/term 24 Dec, #45920)", () => {
    const counts = { supported: 169, unsupported: 24, untestable: 3, "probe-todo": 71, "probe-invalid": 2 }
    const ids = Array.from({ length: 269 }, (_, i) => "fixture." + i)
    expect(resultCountsLine(counts)).toBe("169 supported · 24 unsupported · 3 untestable · 73 no result yet")
    // A disagreement between contexts is drawn as "No result yet" in the same lists, so it counts there.
    expect(resultCountsLine({ ...counts, "differs-by-context": 1 })).toBe(
      "169 supported · 24 unsupported · 3 untestable · 74 no result yet",
    )
    expect(terminalSummary({ counts }, ids)).toEqual({
      tested: 196,
      // #45920 (@cpo/term 2026-12-25): a bar's line has no count to link, so the count field is empty and the whole
      // sentence stands in `text` and in `rest`.
      results: "",
      rest: "169 supported · 24 unsupported · 3 untestable · 73 no result yet",
      text: "169 supported · 24 unsupported · 3 untestable · 73 no result yet",
      showBar: true,
    })
    expect(() => terminalSummary({ counts }, ids.slice(1))).toThrow(/269 graded.*268 graded/)
  })

  it("links to the app without borrowing results from its parser or from another system", () => {
    const entries = [
      { name: "parser", subject: { kind: "lib", id: "kitty", os: "linux" } },
      { name: "app", subject: { kind: "term", id: "kitty", os: "macos" } },
      { name: "other", subject: { kind: "term", id: "xterm", os: "linux" } },
    ]
    expect(platformSources(entries, "term", "kitty", "linux")).toEqual({ page: "app", source: undefined })
    expect(platformSources(entries, "term", "kitty", "macos")).toEqual({ page: "app", source: "app" })
    expect(platformSources(entries, "lib", "kitty", "linux")).toEqual({ page: "parser", source: "parser" })
  })

  it.each([
    [0, "", "Not measured here yet", false],
    [1, "1 result", "1 result so far, too few for a score", false],
    [9, "9 results", "9 results so far, too few for a score", false],
    [10, "", "0 supported · 10 unsupported · 0 untestable · 0 no result yet", true],
  ] as const)("shows the right label and bar for %i results", (tested, results, text, showBar) => {
    const ids = Array.from({ length: 10 }, (_, i) => `test.${i}`)
    const rows = ids.map((featureId, i) => ({
      featureId,
      status: i < tested ? ("unsupported" as const) : ("probe-todo" as const),
    }))
    // #45920 (@cpo/term 2026-12-25): a small system's count is its own field, so the page links it to its rows.
    expect(terminalSummary(aggregateCurrentResults(rows, ids), ids)).toEqual({
      tested,
      results,
      rest: text.slice(results.length),
      text,
      showBar,
    })
  })

  it("requires ten comparable results on one OS before choosing the preferred OS", () => {
    const linux = { termAOs: "linux", termBOs: "linux", jointConclusive: "9" }
    const mac = { termAOs: "macos", termBOs: "macos", jointConclusive: "10" }
    expect(defaultAppComparison([linux, { ...mac, jointConclusive: "1" }])).toBeUndefined()
    expect(defaultAppComparison([linux, { ...mac, termBOs: "linux" }])).toBeUndefined()
    expect(defaultAppComparison([linux, mac])).toBe(mac)
    expect(defaultAppComparison([mac, { ...linux, jointConclusive: "10" }])?.termAOs).toBe("linux")
  })
})

describe("one coverage readout: S supported · T of 264 tested (D1, D2, D12)", () => {
  it("prints a real run's admin and CLI summary line as two counts", () => {
    // The exact composition packages/admin/src/{app,mux,server}.ts and the CLI print, from the same fold they call.
    const run = realRun()
    const catalogIds = run.results.map((result) => result.featureId)
    const aggregate = aggregateCurrentResults(run.results, catalogIds)
    expect(`${currentSupportedShare(aggregate)} · ${currentCoverageSentence(aggregate, catalogIds)}`).toBe(
      "141 supported · 255 of 264 tested",
    )
    expect(currentCoverageSentence(aggregate)).toBe("255 of 264 tested")
  })

  it("counts Supported, Unsupported, Untestable and a disagreement as tested, and nothing undecided", () => {
    const counts = {
      supported: 3,
      unsupported: 2,
      untestable: 1,
      "differs-by-context": 1,
      "probe-todo": 4,
      "probe-invalid": 5,
      "probe-conflict": 6,
    }
    expect(currentCoverageSentence({ counts })).toBe("7 of 22 tested")
    expect(currentSupportedShare({ counts })).toBe("3 supported")
    // An aggregate's derived and by-review breakdowns print nothing extra: no label, no share.
    const aggregate = { counts, derived: 2, byReview: 1 }
    expect(currentCoverageSentence(aggregate)).not.toMatch(LABELS)
  })

  it("prints a run that decided nothing as zeros, never NaN or a percentage", () => {
    const ids = ["sgr.bold", "sgr.italic", "device.env-term"]
    const aggregate = aggregateCurrentResults(
      ids.map((featureId) => ({ featureId, status: "probe-todo" as const })),
      ids,
    )
    expect(`${currentSupportedShare(aggregate)} · ${currentCoverageSentence(aggregate, ids)}`).toBe(
      "0 supported · 0 of 2 tested",
    )
    const empty = aggregateCurrentResults([{ featureId: "device.env-term", status: "probe-todo" }], ["device.env-term"])
    expect(currentCoverageSentence(empty)).toBe("0 of 0 tested")
  })

  it("refuses a count set without its undecided buckets, and a catalogue the counts do not cover", () => {
    // A published count set has lost the undecided keys, so it cannot say how many features were graded.
    expect(() => currentCoverageSentence({ counts: { supported: 1, unsupported: 0, untestable: 0 } } as never)).toThrow(
      /probe-todo/,
    )
    const ids = ["sgr.bold", "sgr.italic"]
    const aggregate = aggregateCurrentResults(
      ids.map((featureId) => ({ featureId, status: "supported" as const })),
      ids,
    )
    expect(() => currentCoverageSentence(aggregate, [...ids, "sgr.dim"])).toThrow(/2 graded.*3 graded/)
  })
})

describe("rollupInputs folds published cells over the whole catalogue (Q4)", () => {
  const catalogIds = ["sgr.bold", "sgr.italic", "sgr.dim", "device.env-term"]

  it("reads a catalogue id the public projection left out as no result", () => {
    const summary = {
      catalogIds,
      featureResults: {
        "sgr.bold": { featureId: "sgr.bold", status: "supported" as const },
        "sgr.italic": { featureId: "sgr.italic", status: "unsupported" as const, derived: { parent: "sgr.bold" } },
      },
    }
    const bar = aggregateCurrentResults(rollupInputs("app", summary), catalogIds)
    expect(bar.denominator).toBe(3)
    expect(bar.counts).toMatchObject({ supported: 1, unsupported: 1, "probe-todo": 1 })
    expect(bar.derived).toBe(1)
    expect(bar.complete).toBe(false)
    expect(currentCoverageSentence(bar, catalogIds)).toBe("2 of 3 tested")
  })

  it("folds an original run's published results the same way", () => {
    const version = { catalogIds, results: [{ featureId: "sgr.dim", status: "untestable" as const }] }
    const bar = aggregateCurrentResults(rollupInputs("run", version), catalogIds)
    expect(bar.counts).toMatchObject({ untestable: 1, "probe-todo": 2 })
  })

  it("still refuses a published id outside the catalogue and a status no bucket means", () => {
    expect(() =>
      rollupInputs("app", {
        catalogIds,
        featureResults: { "sgr.blink": { featureId: "sgr.blink", status: "supported" as const } },
      }),
    ).toThrow(/sgr\.blink.*outside/)
    expect(() =>
      rollupInputs("app", {
        catalogIds,
        featureResults: { "sgr.bold": { featureId: "sgr.bold", status: "maybe" as never } },
      }),
    ).toThrow(/unknown feature status/)
  })
})

// #38806 (@cpo/term 435a3dcc option B, @cto 3e3e5add): without the live fold, a catalogue addition left every run
// measured before it on its old denominator, so terminals printed different "of N" until each ran the full suite.
describe("liveRollupInputs folds a context over the live public catalogue (#38806)", () => {
  const recorded = { catalogIds: ["sgr.bold", "sgr.italic", "sgr.retired"] }
  const featureResults = {
    "sgr.bold": { featureId: "sgr.bold", status: "supported" as const },
    "sgr.retired": { featureId: "sgr.retired", status: "unsupported" as const },
  }
  const live = ["sgr.bold", "sgr.italic", "sgr.added", "input.xtest-key"]

  it("keeps decided cells, reads a live id the run never measured as no result, and drops a retired id", () => {
    const inputs = liveRollupInputs("term", { ...recorded, featureResults }, live)
    expect(inputs).toEqual([
      { featureId: "sgr.bold", status: "supported", derived: undefined, declared: undefined },
      { featureId: "sgr.italic", status: "probe-todo" },
      { featureId: "sgr.added", status: "probe-todo" },
      { featureId: "input.xtest-key", status: "probe-todo" },
    ])
    expect(currentCoverageSentence(aggregateCurrentResults(inputs, live), live)).toBe("1 of 4 tested")
  })

  it("reads a declared App only id with no cell as App only on a library: outside the count, never open", () => {
    const inputs = liveRollupInputs("lib", { ...recorded, featureResults }, live, new Set(["input.xtest-key"]))
    expect(inputs.at(-1)).toEqual({ featureId: "input.xtest-key", status: "app-only" })
    const bar = aggregateCurrentResults(inputs, live)
    expect(currentCoverageSentence(bar, live)).toBe("1 of 3 tested")
  })

  it("still refuses a published cell outside the catalogue its run recorded", () => {
    const stray = { "sgr.added": { featureId: "sgr.added", status: "supported" as const } }
    expect(() => liveRollupInputs("term", { ...recorded, featureResults: stray }, live)).toThrow(/sgr\.added.*outside/)
  })
})
