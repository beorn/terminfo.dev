/**
 * @failure The public projection (site and API, one mapping) publishes a result we haven't decided: a PROBE TODO,
 *   PROBE INVALID or PROBE CONFLICT cell, test, trace entry or count key, or the reason an undecided test recorded
 *   (#37341 Q4, D5, D6; @cto 760e9219: no public card reads a probe-todo or probe-invalid test reason).
 * @level l2
 * @consumer docs/data/probes.data.ts (the site) and scripts/generate-api.ts (api/v3 data.json, runs/*.json,
 *   traces/*.json), which both read `publicResults`
 * @testonly none
 * @source-grep two checks have no runtime interface: a retired field's type shape (public-results.ts) and theme
 *               code (evidence-status.ts), and the #39487 row proves the reader docs (api.md, how-to-read, the
 *               probe-defs README) and the API generator name the same statuses, which only their text carries.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import { ASSERTION_TYPES, PROBE_STATUSES, initializeRunDraft } from "@terminfo/probe-defs"
import type { ProbeResult, ProbeSuiteManifest } from "@terminfo/probe-defs"
import {
  blankResultSentence,
  noResultClass,
  noResultSentence,
  RESULT_CATEGORIES,
} from "../docs/data/result-categories.ts"
import { describeMatrixCell } from "../docs/.vitepress/theme/matrix-cells.ts"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"
import { graphemeModeQualifier } from "@terminfo/probe-defs/grapheme-mode-qualifier"
import { publicResults } from "../docs/data/public-results.ts"
import { projectResults } from "../docs/data/selected-results.ts"
import { aggregateCurrentResults, currentCoverageSentence, rollupInputs } from "../docs/data/release-scope.ts"

const ids = Array.from({ length: 12 }, (_, index) => `capability.${index}`)
const suite: ProbeSuiteManifest & { schemaVersion: 4 } = {
  schemaVersion: 4,
  probeHash: "public-decided",
  sourceRevision: "1".repeat(40),
  generatedAt: "2026-11-20T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds: ids,
  probes: { term: [], lib: [], mux: [] },
}
const UNDECIDED = /"probe-(?:todo|invalid|conflict)"/
/** The structured fields withReplyFailureEvidence stores on an open or invalid test: never on a public card (@cto 760e9219, #37342). */
const REPLY_FAILURE_REASON = "no parsable cursor position reply"
const REPLY_FAILURE_FIELDS = {
  producer: "TTY" as const,
  attempts: [{ sent: "\x1b[c", received: "\x1b[?62;41c", timeoutMs: 37, matchState: "no-match" as const }],
}
const TODO_REASON = "Required probe test has not started for this fixture"

type Row = {
  id: string
  status: ProbeResult["status"]
  method?: "query_reply" | "input_bytes"
  /** A probe's own reason, for a status the probe reaches without an exchange (untestable). */
  reason?: string
}

/** A run of kitty on macOS; `selected` names the ids a later collection measured, so the others keep their cells. */
function run(name: string, hour: number, rows: Row[], selected?: string[]) {
  const startedAt = `2026-11-20T${String(hour).padStart(2, "0")}:00:00.000Z`
  const attempt = { scope: "probe" as const, startedAt }
  const results: ProbeResult[] = ids.map((featureId) => ({
    featureId,
    status: "probe-todo",
    attempt: { scope: "none" },
    tests: [],
    reason: TODO_REASON,
  }))
  const assertions: object[] = []
  const replies: Record<string, string> = {}
  for (const row of rows) {
    const index = ids.indexOf(row.id)
    if (row.method) {
      const ref = assertions.length
      const reply =
        row.method === "input_bytes" ? JSON.stringify({ report: "ACK" }) : row.status === "supported" ? "ACK" : "NO"
      assertions.push({
        featureId: row.id,
        kind: row.status === "supported" ? "positive" : "negative",
        assertionType: row.method,
        rawReplyRef: row.id,
        expected: "ACK",
        observed: reply,
        ...(row.method === "input_bytes" && { action: "press test key" }),
      })
      // A decided result stores the exchange its evidence sentence is worded from (#37341 evidence module); this test is
      // about which statuses publish, not about evidence, so every decided row stores the shared unanswered query.
      replies[row.id] = UNANSWERED_QUERY
      results[index] = {
        featureId: row.id,
        status: row.status,
        attempt,
        assertionType: row.method,
        rawReplyRef: row.id,
        tests: [{ id: "criterion", status: row.status, attempt, assertionRefs: [ref] }],
        ...(row.reason !== undefined && { reason: row.reason }),
      }
    } else if (row.reason !== undefined) {
      // A probe's own Untestable is the declared-untestable test the probe package emits (declaredUntestableResult);
      // the removed docs table was a different thing and never produced a result record.
      results[index] = {
        featureId: row.id,
        status: row.status,
        attempt,
        criterionBranch: "headless-observable-review",
        reason: row.reason,
        tests: [{ id: "declared-untestable", status: "untestable", attempt, reason: row.reason }],
      }
    } else {
      results[index] = {
        featureId: row.id,
        status: row.status,
        attempt,
        reason: REPLY_FAILURE_REASON,
        tests: [
          {
            id: "criterion",
            status: row.status,
            attempt,
            reason: REPLY_FAILURE_REASON,
            replyFailure: REPLY_FAILURE_FIELDS,
          },
        ],
      }
    }
  }
  const draft = initializeRunDraft({
    runId: name,
    sourceRevision: suite.sourceRevision!,
    manifest: suite,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  draft.subject = {
    kind: "term",
    id: "kitty",
    version: "0.46.2",
    os: "macos",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  draft.identity = "verified"
  draft.measuredAt = startedAt
  draft.origin = { kind: "collector" }
  draft.rawReplies = { "device.primary-da": "\u001b[?62;52;c", "device.xtversion": "kitty(0.46.2)" }
  draft.results = results
  const value = finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
  return parseRun(
    "fixture.json",
    JSON.stringify({
      ...value,
      runId: name,
      measuredAt: startedAt,
      assertions,
      rawReplies: {
        ...value.rawReplies,
        ...replies,
        ...(selected && {
          "collector.selection": JSON.stringify({ ids: selected }),
          "collector.collectionAttempt": JSON.stringify({ ids: selected, startedAt, result: "completed" }),
        }),
      },
    }),
    ids,
    new Map([[suite.probeHash, suite]]),
  )
}

// capability.0 Supported, capability.1 Unsupported, capability.2 PROBE INVALID (its test recorded a reply failure),
// capability.3 PROBE CONFLICT (output says Supported, a later interaction run says Unsupported), capability.4 the
// probe's own Untestable verdict, capability.5 an attempted PROBE TODO whose test recorded the same reply failure,
// every other capability an untouched PROBE TODO.
const UNTESTABLE_REASON = "no observer reads this back"
const output = run("output-run", 5, [
  { id: "capability.0", status: "supported", method: "query_reply" },
  { id: "capability.1", status: "unsupported", method: "query_reply" },
  { id: "capability.2", status: "probe-invalid" },
  { id: "capability.3", status: "supported", method: "query_reply" },
  { id: "capability.4", status: "untestable", reason: UNTESTABLE_REASON },
  { id: "capability.5", status: "probe-todo" },
])
const interaction = run(
  "interaction-run",
  6,
  [{ id: "capability.3", status: "unsupported", method: "input_bytes" }],
  ["capability.3"],
)
const projection = projectResults([output, interaction], ids, { currentProbeHash: suite.probeHash }, [])
const stored = projection.contexts["term:kitty"]!
const subjects = new Map([["kitty", { routeKey: "kitty", os: "macos", contextKey: "term:kitty", selected: stored }]])
const published = publicResults(projection, subjects)
const context = published.projection.contexts["term:kitty"]!

describe("publicResults publishes decided results only (Q4)", () => {
  it("the fixture holds all three undecided states before publication", () => {
    const statuses = Object.values(stored.cells).map((cell) => cell.featureResult?.status ?? cell.result.status)
    expect(new Set(statuses)).toEqual(
      new Set(["supported", "unsupported", "untestable", "probe-invalid", "probe-conflict", "probe-todo"]),
    )
  })

  it("leaves every undecided cell, result, test, state and count key out of the site and API projection", () => {
    expect(Object.keys(context.featureResults).sort()).toEqual(["capability.0", "capability.1", "capability.4"])
    const runs = [
      ...Object.values(published.projection.versions),
      ...Object.values(published.projection.history),
    ].flat()
    expect([...new Set(runs.map((version) => version.runId))].sort()).toEqual(["interaction-run", "output-run"])
    for (const version of runs) {
      for (const result of version.results) {
        expect(["supported", "unsupported", "untestable"]).toContain(result.status)
        for (const test of result.tests) expect(["supported", "unsupported", "untestable"]).toContain(test.status)
      }
      // D6: a run's counts keep the decided buckets (and the join's zero differs bucket) and lose the undecided keys;
      // the App only bucket is a published label, never undecided (#38772).
      expect(Object.keys(version.counts).sort()).toEqual([
        "app-only",
        "differs-by-context",
        "supported",
        "unsupported",
        "untestable",
      ])
    }
    // An untestable cell now comes from the probe itself: it publishes the status and no review line, so the
    // probe's own reason stays in the run, where a reader who wants it reads the stored test.
    expect(context.featureResults["capability.4"]!.status).toBe("untestable")
    expect(context.featureResults["capability.4"]).not.toHaveProperty("reason")
    expect(Object.keys(context.counts).sort()).toEqual([
      "app-only",
      "differs-by-context",
      "supported",
      "unsupported",
      "untestable",
    ])
    expect(published.selectedByBackend.kitty!.states).toEqual({
      "capability.0": "supported",
      "capability.1": "unsupported",
      "capability.4": "untestable",
    })
    expect(context).not.toHaveProperty("refusals")
    expect(JSON.stringify(published.projection)).not.toMatch(UNDECIDED)
    expect(JSON.stringify(published.selectedByBackend)).not.toMatch(UNDECIDED)
  })

  it("never publishes replyFailure fields or a non-unclear cell's reason (@cto 760e9219, #37342)", () => {
    const everything = [
      JSON.stringify(published.projection),
      JSON.stringify(published.selectedByBackend),
      ...[...published.documents.values()].map((document) => document.bytes),
    ].join("\n")
    expect(everything).not.toContain("replyFailure")
    expect(everything).not.toContain("no-match")
    expect(everything).not.toContain(TODO_REASON)
    // #45920 A2 (@cpo/term, 25 Dec) is the one exception, and it is one cell: an unclear cell's own reason and the day
    // its run measured it are published, on `noResultDetail` alone, so the card can choose the plain sentence its
    // reason's group owns. The reason itself is never printed (`noResultPlainSentence`, `blankResultSentence`).
    expect(context.noResultDetail).toEqual({
      "capability.5": { reason: REPLY_FAILURE_REASON, at: "2026-11-20T05:00:00.000Z" },
    })
    const decided = JSON.stringify(context.featureResults)
    expect(decided).not.toContain(REPLY_FAILURE_REASON)
  })

  it("publishes the setting a green row needs first, and no other reason of a green row (#45888)", () => {
    const setting = graphemeModeQualifier.weztermUnicodeVersion
    const rows = run("setting-run", 7, [
      { id: "capability.0", status: "supported", method: "query_reply", reason: setting },
      { id: "capability.1", status: "unsupported", method: "query_reply", reason: setting },
      { id: "capability.3", status: "supported", method: "query_reply", reason: `${setting}, as the run saw it` },
    ])
    const own = projectResults([rows], ids, { currentProbeHash: suite.probeHash }, [])
    const selected = own.contexts["term:kitty"]!
    const shown = publicResults(
      own,
      new Map([["kitty", { routeKey: "kitty", os: "macos", contextKey: "term:kitty", selected }]]),
    ).projection.contexts["term:kitty"]!.featureResults
    expect(shown["capability.0"]).toMatchObject({ reason: setting })
    expect(JSON.stringify([shown["capability.1"], shown["capability.3"]])).not.toContain("UnicodeVersion")
  })

  // GNU Screen's "Sixel support in DA1" said only "the result was unclear", beside the answer it was read from.
  it("says why a multiplexer's no doesn't count when the terminal around it says no too (#45888)", () => {
    const [key, one] = Object.entries(projection.contexts)[0]!
    const cell = one.cells["capability.5"]!
    const outerAbsent = { terminalId: "kitty", version: "0.51.1", runId: "r", measured: "unsupported", reason: "raw" }
    const mux = { ...one, cells: { ...one.cells, "capability.5": { ...cell, outerAbsent } } }
    const shown = publicResults({ ...projection, contexts: { ...projection.contexts, [key]: mux } }, subjects)
    const version = shown.projection.contexts[key]!
    expect(version.noResult!["capability.5"]).toBe("unclear")
    expect(blankResultSentence(version, "capability.5")).toBe(
      "Tested on Nov 20, 2026. We can't tell yet whether this came from the multiplexer or from the terminal around it.",
    )
  })

  it("explains missing, withdrawn and undecided results on the matrix (#45920)", () => {
    const version = { ...context, reopened: { old: "We asked in the wrong form" } }
    for (const [featureId, reason] of [
      ["absent", "Not tested yet on this system."],
      ["old", "We asked in the wrong form."],
      // #45920 A2: the unclear card names the day and a plain sentence for its reason's group; this reason ("no
      // parsable cursor position reply") fits no group, so the dated class sentence is what a reader gets.
      ["capability.5", "Tested on Nov 20, 2026, but the result was unclear."],
    ] as const) {
      const cell = describeMatrixCell({ featureId, version, featureName: "Test", subjectName: "Kitty" })
      expect(cell.title).toBe(reason)
      expect(cell.accessibleName).toBe(`Test in Kitty: ${reason}`)
    }
  })

  it("doesn't call a result untested when the join of two runs left it open (#34529)", () => {
    const grade = (name: string, status: string) => ({ context: name, status })
    const twice = [grade("term:kitty", "supported"), grade("term:kitty/2", "unsupported")]
    const app = {
      contexts: ["term:kitty", "term:kitty/2"],
      counts: context.counts,
      cells: {
        "capability.0": { status: "probe-conflict", from: twice, refused: [] },
        "capability.1": { status: "probe-todo", from: [], refused: [] },
        // This run's own try was unclear, and two others disagree.
        "capability.5": { status: "probe-conflict", from: twice, refused: [] },
        "capability.6": { status: "probe-todo", from: [], refused: [] },
      },
    }
    const { selected } = publicResults(projection, subjects, new Map([["kitty", app]]) as never).selectedByBackend
      .kitty!
    const said = (id: string) => blankResultSentence(selected, id)
    expect(said("capability.0")).toBe("Two of our runs disagree, so there's no result yet.")
    expect(said("capability.1")).toBe("Tested, but we can't confirm the result yet.")
    expect(said("capability.5")).toBe("Two of our runs disagree, so there's no result yet.")
    expect(said("capability.6")).toBe("Not tested yet on this system.")
    expect(JSON.stringify(selected)).not.toMatch(UNDECIDED)
  })

  // #45920 A2 (@cpo/term, 25 Dec): the unclear class names the day and one plain sentence for its reason's group, never
  // the stored text; every other class keeps its class sentence, and a payload without the detail (an older build) too.
  it("names the day and a plain sentence on an unclear cell, and nothing else on the other classes", () => {
    const base = {
      ...context,
      noResult: { ...context.noResult, "capability.6": "unclear" as const },
    }
    const detail = { reason: "First sentence of the record. The rest of it is long.", at: "2026-12-24T17:16:38.224Z" }
    expect(blankResultSentence({ ...base, noResultDetail: { "capability.6": detail } }, "capability.6")).toBe(
      "Tested on Dec 24, 2026, but the result was unclear.",
    )
    // An older payload carries the class and no detail: the class sentence stays.
    expect(blankResultSentence(base, "capability.6")).toBe("Tested, but the result was unclear.")
    // The same detail on a not-run cell is never read: only the unclear class uses it.
    expect(blankResultSentence({ ...base, noResultDetail: { "capability.7": detail } }, "capability.7")).toBe(
      "Not tested yet on this system.",
    )
    // A stored day that does not parse drops the day and keeps the class sentence.
    expect(
      blankResultSentence(
        { ...base, noResultDetail: { "capability.6": { reason: "No reply.", at: "not a date" } } },
        "capability.6",
      ),
    ).toBe("Tested, but the result was unclear.")
  })

  it("names a class, never the stored reason, for every other blank cell, and one sentence per class (#45920)", () => {
    expect(context.noResult).toMatchObject({
      "capability.2": "fault",
      "capability.3": "fault",
      "capability.5": "unclear",
    })
    expect(JSON.stringify(context.noResult)).not.toContain(TODO_REASON)
    expect(noResultClass("probe-todo", "Required grant missing: modes.auto-wrap is not admitted")).toBe("not-allowed")
    expect(noResultClass("untestable", UNTESTABLE_REASON)).toBe("no-observable")
    expect(noResultClass("probe-todo", "real-surface input injection (XTEST/CGEvent)")).toBe("no-observable")
    expect(noResultClass("probe-todo", "Recognized; effect not tested: needs owned key injection")).toBe("not-allowed")
    expect(noResultClass("probe-todo", "Not selected for this collection; no test was attempted.")).toBe("not-run")
    expect(noResultSentence("not-allowed")).toBe("Not tested: our test isn't set up for this yet.")
  })

  it("keeps counts folded over the whole catalogue, so a page reads the same numbers from published cells", () => {
    expect(context.score).toEqual({ supported: 1, all: 12 })
    const bar = aggregateCurrentResults(rollupInputs("kitty", context), context.catalogIds)
    expect(currentCoverageSentence(bar, context.catalogIds)).toBe("3 of 12 tested")
    expect(bar.counts).toMatchObject({ supported: 1, unsupported: 1, untestable: 1 })
  })

  it("hashes the public trace after leaving the undecided entries out (D5)", () => {
    const traces = [...published.documents.entries()].filter(([url]) => url.includes("/traces/"))
    expect(traces.length).toBeGreaterThan(0)
    for (const [url, document] of traces) {
      expect(document.bytes).not.toMatch(UNDECIDED)
      const featureResults = (document.document as { featureResults: Record<string, { status: string }> })
        .featureResults
      for (const entry of Object.values(featureResults)) {
        expect(["supported", "unsupported", "untestable"]).toContain(entry.status)
      }
      const receipt = Object.values(context.sources).find((source) => source.trace?.url === url)?.trace
      expect(receipt?.sha256).toBe(createHash("sha256").update(document.bytes).digest("hex"))
    }
  })

  it("never emits the retired PublicProbeResult.hold field (#39487)", () => {
    for (const cell of Object.values(context.featureResults)) {
      expect(cell).not.toHaveProperty("hold")
    }
    for (const version of Object.values(published.projection.versions).flat()) {
      for (const result of version.results) {
        expect(result).not.toHaveProperty("hold")
      }
    }
    const root = join(import.meta.dirname, "..")
    expect(readFileSync(join(root, "docs/data/public-results.ts"), "utf8")).not.toMatch(/\bhold\?:\s*string\b/)
    expect(readFileSync(join(root, "docs/.vitepress/theme/evidence-status.ts"), "utf8")).not.toContain('"error"')
  })

  it("aligns api.md, generate-api.ts, result-categories.ts, how-to-read-a-result.md, and probe-defs README (#39487)", () => {
    const root = join(import.meta.dirname, "..")
    const apiMd = readFileSync(join(root, "docs/api.md"), "utf8")
    const generateApi = readFileSync(join(root, "scripts/generate-api.ts"), "utf8")
    const howToRead = readFileSync(join(root, "docs/how-it-works/how-to-read-a-result.md"), "utf8")
    const probeDefsReadme = readFileSync(join(root, "packages/probe-defs/README.md"), "utf8")

    for (const status of ["supported", "unsupported", "untestable", "app-only"]) {
      expect(apiMd).toContain(`\`${status}\``)
      expect(generateApi).toContain(`"${status}"`)
    }
    expect(apiMd).not.toContain("No current route; no result reaches it")
    expect(generateApi).toContain('statuses: ["supported", "unsupported", "untestable", "app-only"]')

    expect(RESULT_CATEGORIES.map((category) => category.id)).not.toContain("differs-by-context")
    expect(howToRead).not.toContain("verified in screenshot")
    for (const assertionType of ASSERTION_TYPES) {
      expect(howToRead).toContain(`\`${assertionType}\``)
    }

    expect(probeDefsReadme).not.toContain("five probe-result labels")
    for (const status of PROBE_STATUSES) {
      expect(probeDefsReadme).toContain(`\`${status}\``)
    }
    expect(probeDefsReadme).toMatch(
      /Recorded probe statuses are `supported`, `unsupported`, `untestable`, `probe-todo`, `probe-invalid` and `probe-conflict`\./,
    )
  })
})
