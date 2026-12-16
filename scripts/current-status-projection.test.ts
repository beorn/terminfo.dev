import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
/**
 * @failure Historical rows are selected as current, or stored TODO/failure disappear from current scores.
 * @level l2
 * @consumer Current result selector, API v3 and site build
 * @testonly none
 * @reach fs-read vendor/terminfo.dev/test-fixtures/probes-apps/** vendor/terminfo.dev/content/features.json vendor/terminfo.dev/content/suites/**
 */
import { describe, expect, it, vi } from "vitest"
import {
  COLLECTOR_RUNTIME_KEY,
  collectorRuntimeReply,
  PROBE_DIGESTS_KEY,
  ROW_TIMING_KEY,
  parseRun,
  parseSuiteManifest,
  probeDigestsReply,
  rowTimingReply,
} from "@terminfo/run-parser"
import { NO_INPUT_ROUTE } from "../packages/probe-defs/src/helpers.ts"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as versions from "../packages/admin/versions.ts"
import { loadCurrentResults } from "../docs/data/current-results.ts"
import { publicCounts, publicResults } from "../docs/data/public-results.ts"
import { selectionFile } from "../docs/data/write-selection.ts"
import type { ProbeResult, ProbeSuiteManifest, TextQualification } from "@terminfo/probe-defs"
import { ENVIRONMENT_GROUP_IDS, initializeRunDraft } from "@terminfo/probe-defs"
import {
  countContexts,
  projectResults,
  statesFor,
  maskStoreHashes,
  originalRunFor,
  projectedContextKey,
  type ProjectionRun,
} from "../docs/data/selected-results.ts"
import { categoryOf } from "../docs/data/result-categories.ts"
import {
  aggregateCurrentResults,
  currentCoverageSentence,
  hasCurrentSource,
  rollupInputs,
} from "../docs/data/release-scope.ts"
import type { ReopenedCell } from "../docs/data/reopened-cells.ts"
import {
  candidateFromSelected,
  measuresSelectionOnly,
  pickContextRun,
  type ContextCandidate,
  type HistoricalContextCandidate,
} from "../docs/data/run-selection.ts"
import { selectionCoversCohort } from "../docs/data/selected-results.ts"
import { compareServedCells } from "../packages/admin/placement-checks.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"

const ids = Array.from({ length: 273 }, (_, index) => `capability.${index}`)
const suite: ProbeSuiteManifest & { schemaVersion: 4 } = {
  schemaVersion: 4,
  probeHash: "current-five-status",
  sourceRevision: "1".repeat(40),
  generatedAt: "2026-10-21T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds: ids,
  probes: { term: [], lib: [], mux: [] },
}
const attempt = { scope: "probe" as const, startedAt: "2026-10-21T05:00:00.000Z" }
const raw = (results: ProbeResult[], manifest = suite) => {
  const draft = initializeRunDraft({
    runId: "current-run",
    sourceRevision: manifest.sourceRevision!,
    manifest,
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
  draft.measuredAt = "2026-10-21T05:00:00.000Z"
  draft.origin = { kind: "collector" }
  draft.rawReplies = { "device.primary-da": "\u001b[?62;52;c", "device.xtversion": "kitty(0.46.2)" }
  draft.results = results
  return finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
}
const parse = (value: object) =>
  parseRun("fixture.json", JSON.stringify(value), ids, new Map([[suite.probeHash, suite]]))
const todos = (): ProbeResult[] =>
  ids.map((featureId) => ({
    featureId,
    status: "probe-todo",
    attempt: { scope: "none" },
    tests: [],
    reason: "No implementation",
  }))

function supportedBaseline() {
  const results = todos()
  const assertions = ids.slice(0, 4).map((featureId) => ({
    featureId,
    kind: "positive",
    assertionType: "query_reply",
    rawReplyRef: featureId,
    expected: "ACK",
    observed: "ACK",
  }))
  for (const [index, featureId] of ids.slice(0, 4).entries()) {
    results[index] = {
      featureId,
      status: "supported",
      assertionType: "query_reply",
      rawReplyRef: featureId,
      attempt,
      tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [index], rawReplyRef: featureId }],
    }
  }
  const value = raw(results)
  return parse({
    ...value,
    runId: "baseline-run",
    assertions,
    rawReplies: { ...value.rawReplies, ...Object.fromEntries(ids.slice(0, 4).map((id) => [id, UNANSWERED_QUERY])) },
  })
}

it("uses the standalone Ghostty library after admission and keeps results from the app tags in history", () => {
  const template = supportedBaseline()
  const featureId = ids[0]!
  const fixture = (version: string, sourceCommit: string) => ({
    ...template,
    runId: `ghostty-native-${version}`,
    subject: { ...template.subject, kind: "lib" as const, id: "ghostty-native", os: "linux", version },
    runtimeIdentity: {
      kind: "native" as const,
      engineVersion: version,
      adapterVersion: "0.13.0",
      termlessRevision: "a".repeat(40),
      loadedBinary: { path: "termless-ghostty-native.node", sha256: "b".repeat(64) },
      provenance: {
        sourceCommit,
        sha256: "b".repeat(64),
        buildHash: "c".repeat(64),
        toolchain: "zig 0.17.1",
        lockSha256: "d".repeat(64),
      },
    },
  })
  const prior = fixture("1.3.1", "332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28")
  const app = fixture("1.4.0", "83fb95624b0439ee660c2679b43b38c8b63769cd")
  const library = fixture("1.1.0", "58deb5fb92503433c9da25047f9e7932b0ef1a2c")
  const key = "lib:ghostty-native"
  const policy = { currentProbeHash: suite.probeHash, appOnly: new Map() }
  const current = (runs: Parameters<typeof projectResults>[0]) => projectResults(runs, ids, policy, [])

  expect(current([prior, app]).contexts[key]?.cells[featureId]?.origin.runId).toBe(app.runId)
  const projection = current([prior, app, library])
  expect(projection.contexts[key]?.cells[featureId]?.origin.runId).toBe(library.runId)
  expect(originalRunFor(projection, key, app.runId).subject.version).toBe("1.4.0")
  expect(originalRunFor(projection, key, prior.runId).subject.version).toBe("1.3.1")

  const anotherBuild = fixture("1.1.0", "e".repeat(40))
  expect(current([app, anotherBuild]).contexts[key]?.cells[featureId]?.origin.runId).toBe(app.runId)
  const newerLibrary = fixture("1.4.0", "f".repeat(40))
  newerLibrary.runId = "ghostty-library-1.4.0"
  const repeatedVersion = current([app, library, newerLibrary])
  expect(repeatedVersion.contexts[key]?.cells[featureId]?.origin.runId).toBe(newerLibrary.runId)
  expect(repeatedVersion.versions[key]?.find((run) => run.subject.version === "1.4.0")?.runId).toBe(newerLibrary.runId)
})

it("a qualified full Grok Build run ends Cursor carry-forward but keeps the originals", () => {
  const template = supportedBaseline()
  const tested = ids[0]!
  const untested = ids[1]!
  const subject = { ...template.subject, id: "cursor", osVersion: "26.7.3" }
  const cursor = {
    ...template,
    runId: "cursor-original",
    subject: { ...subject, version: "3.32.4" },
  }
  const otherOsVersion = {
    ...cursor,
    runId: "cursor-other-macos",
    sha256: "b".repeat(64),
    subject: { ...cursor.subject, osVersion: "26.7.2" },
  }
  const grokSubject = { ...subject, version: "3.34.23" }
  const grokResult = {
    ...template,
    runId: "grok-full",
    sha256: "c".repeat(64),
    subject: grokSubject,
    measuredAt: "2026-10-21T07:00:00.000Z",
    results: todos().map((row, index) => (index === 0 ? template.results![0]! : row)),
    assertions: template.assertions.slice(0, 1),
  }
  const grok: ProjectionRun = {
    ...grokResult,
    selection: { ids: [tested], source: "cohort" },
    selectionCoversSuite: true,
    attempt: { ids: [tested], startedAt: "2026-10-21T07:00:00.000Z", result: "completed" },
    screenRecord: undefined,
    readRaw: () => grokResult,
    identityRuleCheck: {
      checkedAt: "build",
      rule: "cursor",
      ruleRevision: "1".repeat(12),
      receipt: { cfBundleShortVersionString: grokSubject.version },
    },
  }
  const key = projectedContextKey(subject, 2)
  const policy = { currentProbeHash: suite.probeHash, appOnly: new Map() }
  const projection = projectResults([cursor, otherOsVersion, grok], ids, policy, [])
  const current = projection.contexts[key]!
  expect(current.cells[untested]?.result.status).toBe("probe-todo")
  const publicContext = publicResults(projection, new Map()).projection.contexts[key]!
  expect(categoryOf(aggregateCurrentResults(rollupInputs(key, publicContext), ids), untested).label).toBe(
    "No result yet",
  )
  expect(current.cells[tested]?.origin.runId).toBe(grok.runId)
  expect(projection.grokBuildVersion).toBe(grokSubject.version)
  const otherKey = projectedContextKey(otherOsVersion.subject, 2)
  expect(projection.contexts[otherKey]).toBeUndefined()
  expect(originalRunFor(projection, key, cursor.runId).subject.version).toBe("3.32.4")
  expect(projection.table[cursor.runId]?.[untested]).toBe("supported")
  expect(originalRunFor(projection, otherKey, otherOsVersion.runId).subject.version).toBe("3.32.4")

  for (const unqualified of [
    { ...grok, selectionCoversSuite: false },
    { ...grok, attempt: undefined },
    { ...grok, identityRuleCheck: undefined },
  ]) {
    const before = projectResults([cursor, otherOsVersion, unqualified], ids, policy, [])
    expect(before.grokBuildVersion).toBeUndefined()
    expect(before.contexts[key]?.cells[untested]?.origin.runId).toBe(cursor.runId)
    expect(before.contexts[otherKey]?.cells[untested]?.origin.runId).toBe(otherOsVersion.runId)
  }
})

// The old whole-suite tests cannot distinguish one unchanged probe from another probe's changed source.
// Assert the shipping API and selection document, while keeping the immutable older-suite provenance.
function sourceComparisonFixture(change: string) {
  const before = "7".repeat(12)
  const current = "8".repeat(12)
  const measured = ids.slice(0, 4)
  const entries = Object.fromEntries(ids.map((id) => [id, "a".repeat(64)]))
  const byProbe = Object.fromEntries(measured.map((id) => [id, "b".repeat(64)]))
  const manifest: ProbeSuiteManifest & { schemaVersion: 4 } = {
    ...suite,
    probeHash: before,
    catalogEntrySha256: entries,
    probes: { term: measured, lib: [], mux: measured },
    probeExecution: {
      version: 1,
      sha256: {
        term: { state: "recorded", byProbe },
        mux: { state: "recorded", byProbe },
        lib: { state: "unknown", reason: "Native resource not accounted", evidence: "fixture-evidence" },
      },
    },
  }
  const baseline = supportedBaseline()
  const rawReplies = {
    ...baseline.rawReplies,
    ...(change !== "record not captured" && {
      [PROBE_DIGESTS_KEY]: probeDigestsReply(
        new Map(
          measured.map((id) => [
            id,
            { own: "a".repeat(16), closure: "b".repeat(64), closureVersion: 2, execution: "b".repeat(64) },
          ]),
        ),
      ),
    }),
  }
  const document = { ...raw(baseline.results!, manifest), assertions: baseline.assertions, rawReplies }
  const original = parseRun(
    "/fixture/content/probes-apps/older-source.json",
    JSON.stringify(document),
    ids,
    new Map([[before, manifest]]),
  )
  const currentManifest: ProbeSuiteManifest = {
    ...manifest,
    probeHash: current,
    catalogEntrySha256: change === "criterion changed" ? { ...entries, [ids[0]!]: "d".repeat(64) } : entries,
    probeExecution: {
      version: 1,
      sha256: {
        ...manifest.probeExecution!.sha256,
        term:
          change === "kind unaccounted"
            ? { state: "unknown", reason: "Native resource not accounted", evidence: "fixture-evidence" }
            : {
                state: "recorded",
                byProbe: change === "execution changed" ? { ...byProbe, [ids[0]!]: "c".repeat(64) } : byProbe,
              },
      },
    },
  }
  return { original, currentManifest, manifest, document }
}

// Direct projection tests cannot prove the production reader supplies the live declaration or isolates cache targets.
it("loads per-probe declarations once per production result cache target", async () => {
  const { currentManifest, manifest, document } = sourceComparisonFixture("unchanged")
  const content = mkdtempSync(join(tmpdir(), "terminfo-source-current-"))
  const runtime = {
    v: 1 as const,
    name: "bun" as const,
    version: "1.4.4",
    revision: "abc",
    platform: "linux",
    arch: "x64",
  }
  const declaration = vi.spyOn(versions, "derivedSuiteManifest").mockResolvedValue(currentManifest as typeof manifest)
  const snapshot = vi.spyOn(versions, "probeSuiteSnapshot").mockReturnValue({
    ...currentManifest,
    catalogIds: ids,
    catalogEntrySha256: currentManifest.catalogEntrySha256!,
    sourcePaths: [],
  })
  try {
    for (const name of ["probes-apps", "probes-libs", "probes-mux", "suites"]) mkdirSync(join(content, name))
    writeFileSync(join(content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
    writeFileSync(
      join(content, "features.json"),
      JSON.stringify(
        Object.fromEntries(
          ids.map((id) => [
            id,
            {
              name: id,
              slug: id.replaceAll(".", "-"),
              body: "fixture",
              probe: "fixture",
              baseline: "supported",
            },
          ]),
        ),
      ),
    )
    writeFileSync(join(content, "suites", manifest.probeHash + ".json"), JSON.stringify(manifest))
    writeFileSync(
      join(content, "probes-apps", "older-source.json"),
      JSON.stringify({
        ...document,
        rawReplies: { ...document.rawReplies, [COLLECTOR_RUNTIME_KEY]: collectorRuntimeReply(runtime) },
      }),
    )
    const first = loadCurrentResults(content)
    expect(loadCurrentResults(content)).toBe(first)
    const withoutTarget = await first
    const cell = Object.values(withoutTarget.projection.contexts)[0]!.cells[ids[0]!]!
    expect(cell).toMatchObject({ sourceComparison: { state: "current" }, runtimeComparison: { state: "unknown" } })
    expect(declaration).toHaveBeenCalledOnce()
    const target = {
      name: runtime.name,
      version: runtime.version,
      revision: runtime.revision,
      platform: runtime.platform,
      arch: runtime.arch,
      receiptPath: "/fixture/receipt.json",
      receiptSha256: "a".repeat(64),
    }
    const matching = loadCurrentResults(content, { collectorRuntimeTarget: target })
    expect(
      loadCurrentResults(content, {
        collectorRuntimeTarget: {
          receiptSha256: target.receiptSha256,
          receiptPath: target.receiptPath,
          arch: target.arch,
          platform: target.platform,
          revision: target.revision,
          version: target.version,
          name: target.name,
        },
      }),
    ).toBe(matching)
    expect(Object.values((await matching).projection.contexts)[0]!.cells[ids[0]!]!).toMatchObject({
      sourceComparison: { state: "current" },
      runtimeComparison: { state: "match", target },
    })
    const changedReceipt = await loadCurrentResults(content, {
      collectorRuntimeTarget: { ...target, receiptSha256: "b".repeat(64) },
    })
    expect(changedReceipt).not.toBe(await matching)
    expect(declaration).toHaveBeenCalledTimes(3)
  } finally {
    declaration.mockRestore()
    snapshot.mockRestore()
    // raw-delete-allow: only this test's isolated mkdtempSync fixture.
    rmSync(content, { recursive: true, force: true })
  }
})

it.each([
  ["unchanged", "current"],
  ["execution changed", "changed"],
  ["criterion changed", "changed"],
  ["record not captured", "unknown"],
  ["kind unaccounted", "unknown"],
] as const)("compares per-probe source through public consumers: %s", (change, state) => {
  const { original, currentManifest } = sourceComparisonFixture(change)
  const projection = projectResults(
    [original],
    ids,
    { currentProbeHash: currentManifest.probeHash, currentManifest },
    [],
  )
  const context = Object.values(projection.contexts)[0]!
  const cell = context.cells[ids[0]!]!
  expect(cell.sourceComparison).toMatchObject({ state })
  expect(cell.runtimeComparison).toMatchObject({
    state: "unknown",
    detail: "Collector runtime: unknown (not recorded)",
  })
  expect(cell.featureResult?.status).toBe("supported")
  expect(originalRunFor(projection, context.contextKey, cell.origin.runId).suiteRelation).toBe("older")
  const published = publicResults(projection, new Map()).projection.contexts[context.contextKey]!
  expect(published.featureResults[ids[0]!]).toMatchObject({
    sourceComparison: { state },
    suiteRelation: "older",
    status: "supported",
  })
  // The shipping freshness reader must consume the cell comparison, not its older-suite receipt.
  expect(hasCurrentSource([published.featureResults[ids[0]!]!])).toBe(state === "current")
  expect(
    selectionFile(projection, new Set(), "/fixture/content").cells.find((row) => row.featureId === ids[0]),
  ).toMatchObject({ sourceComparison: { state }, suiteRelation: "older", status: "supported" })
  // An unrelated row stays current when just the first row's declared execution or criterion changes.
  if (state === "changed") expect(context.cells[ids[1]!]!.sourceComparison).toMatchObject({ state: "current" })
})

// Source equality cannot establish interpreter equality. Version-only receipts must not create a full match.
it.each([
  ["no target", undefined, "unknown", "no target set"],
  ["version only", { version: "1.4.4" }, "unknown", "not fully recorded"],
  ["version differs", { version: "1.4.3" }, "differs", "1.4.3"],
  ["all measured", { version: "1.4.4", revision: "abc", platform: "linux", arch: "x64" }, "match", "matches target"],
  ["revision differs", { version: "1.4.4", revision: "def", platform: "linux", arch: "x64" }, "differs", "revision"],
  ["platform differs", { version: "1.4.4", revision: "abc", platform: "darwin", arch: "x64" }, "differs", "platform"],
  ["arch differs", { version: "1.4.4", revision: "abc", platform: "linux", arch: "arm64" }, "differs", "arch"],
] as const)("compares an explicit collector runtime independently of source: %s", (_case, fields, state, detail) => {
  const { original, currentManifest } = sourceComparisonFixture("unchanged")
  const runtime = {
    v: 1 as const,
    name: "bun" as const,
    version: "1.4.4",
    revision: "abc",
    platform: "linux",
    arch: "x64",
  }
  const recorded = {
    ...original,
    rawReplies: { ...original.rawReplies, [COLLECTOR_RUNTIME_KEY]: collectorRuntimeReply(runtime) },
  }
  const collectorRuntimeTarget = fields && {
    name: "bun" as const,
    ...fields,
    receiptPath: "/fixture/transport-receipt.json",
    receiptSha256: "d".repeat(64),
  }
  const projection = projectResults(
    [recorded],
    ids,
    {
      currentProbeHash: currentManifest.probeHash,
      currentManifest,
      collectorRuntimeTarget,
    },
    [],
  )
  const context = Object.values(projection.contexts)[0]!
  const expected = {
    state,
    detail: expect.stringContaining(detail),
    ...(collectorRuntimeTarget && { target: collectorRuntimeTarget }),
  }
  const published = publicResults(projection, new Map()).projection.contexts[context.contextKey]!
  expect(published.featureResults[ids[0]!]).toMatchObject({
    sourceComparison: { state: "current" },
    runtimeComparison: expected,
    status: "supported",
    suiteRelation: "older",
  })
  expect(
    selectionFile(projection, new Set(), "/fixture/content").cells.find((row) => row.featureId === ids[0]),
  ).toMatchObject({
    sourceComparison: { state: "current" },
    runtimeComparison: expected,
    status: "supported",
  })
})
// Gate 1: independent current methods combine; reruns replace only their method, never another version.
it.each([false, true])("composes current methods without losing conflicts (selected=%s)", (selected) => {
  const featureId = ids[0]!
  const measured = (
    name: string,
    method: "query_reply" | "input_bytes" | null,
    status: "supported" | "unsupported" | "probe-todo" | "probe-invalid",
    hour: number,
    version = "0.46.2",
  ) => {
    const startedAt = `2026-10-21T${String(hour).padStart(2, "0")}:00:00.000Z`
    const retainedAttempt = { scope: "probe" as const, startedAt }
    const results = todos()
    results[0] = {
      featureId,
      status,
      attempt: retainedAttempt,
      ...(method ? { assertionType: method, rawReplyRef: featureId } : { reason: "Observable unavailable" }),
      ...(status === "probe-invalid" && { reason: "Adapter failed" }),
      tests: [
        {
          id: "criterion",
          status,
          attempt: retainedAttempt,
          ...(method ? { assertionRefs: [0] } : {}),
          ...(status === "probe-invalid" && { reason: "Adapter failed" }),
        },
      ],
    }
    const value = raw(results)
    const reply = method === "input_bytes" ? JSON.stringify({ report: "ACK" }) : status === "supported" ? "ACK" : "NO"
    return parse({
      ...value,
      runId: name,
      measuredAt: startedAt,
      subject: { ...value.subject, version },
      assertions: method
        ? [
            {
              featureId,
              kind: status === "supported" ? "positive" : "negative",
              assertionType: method,
              rawReplyRef: featureId,
              expected: "ACK",
              observed: reply,
              ...(method === "input_bytes" ? { action: "press test key" } : {}),
            },
          ]
        : [],
      rawReplies: {
        ...value.rawReplies,
        ...(method && { [featureId]: UNANSWERED_QUERY }),
        ...(selected && hour > 5
          ? {
              "collector.selection": JSON.stringify({ ids: [featureId] }),
              "collector.collectionAttempt": JSON.stringify({ ids: [featureId], startedAt, result: "completed" }),
            }
          : {}),
      },
    })
  }
  const output = measured("output", "query_reply", "unsupported", 5)
  const interaction = measured("interaction", "input_bytes", "supported", 6)
  const rerun = measured("output-rerun", "query_reply", "supported", 7)
  const invalid = measured("weaker-invalid", "query_reply", "probe-invalid", 8)
  const nextVersion = measured("new-version", "query_reply", "unsupported", 8, "0.46.3")
  const unknown = measured("unknown-method", null, "probe-todo", 9, "0.46.3")
  const inputs = [output, interaction, rerun, nextVersion, unknown]
  const original = JSON.stringify([...inputs, invalid])
  const compose = (runs: typeof inputs) => projectResults(runs, ids, { currentProbeHash: suite.probeHash }, [])
  const conflicted = compose([output, interaction])
  const cell = conflicted.contexts["term:kitty"]!.cells[featureId]!
  expect(cell.featureResult).toMatchObject({
    status: "probe-conflict",
    strength: null,
    conflictingProbes: [`${featureId}:output`, `${featureId}:end-to-end`],
  })
  expect(cell.result).toBe(interaction.results?.[0])
  expect(cell.run.readRaw()).toBe(interaction)
  expect(conflicted.contexts["term:kitty"]?.contributingRunIds).toEqual([output.runId, interaction.runId])
  // #37341 Q4: a conflict is not decided, so the public projection publishes no cell for it.
  expect(
    publicResults(conflicted, new Map()).projection.contexts["term:kitty"]?.featureResults[featureId],
  ).toBeUndefined()
  const agreeing = compose([output, interaction, rerun]).contexts["term:kitty"]!.cells[featureId]!
  expect(agreeing.featureResult).toMatchObject({
    status: "supported",
    strength: 5,
    conflictingProbes: [],
  })
  expect(agreeing.result).toBe(interaction.results?.[0])
  expect(agreeing.run.readRaw()).toBe(interaction)
  expect(agreeing.origin.runId).toBe(interaction.runId)
  const withInvalid = compose([output, interaction, invalid])
  const decided = withInvalid.contexts["term:kitty"]!.cells[featureId]!
  expect(decided.featureResult).toMatchObject({ status: "supported", strength: 5, probeId: `${featureId}:end-to-end` })
  expect(decided.result).toBe(interaction.results?.[0])
  expect(decided.run.readRaw()).toBe(interaction)
  const published = publicResults(withInvalid, new Map()).projection.contexts["term:kitty"]!.featureResults[featureId]!
  expect(published).toMatchObject({ status: "supported", origin: { runId: interaction.runId } })
  expect(published.tests.map((test) => test.status)).toEqual(["supported"])
  expect(published.reason).toBeUndefined()
  expect(
    compose([output, interaction, rerun, nextVersion]).contexts["term:kitty"]?.cells[featureId]?.featureResult,
  ).toMatchObject({ status: "unsupported", strength: 3, conflictingProbes: [] })
  expect(compose(inputs).contexts["term:kitty"]?.cells[featureId]?.featureResult).toMatchObject({
    status: "probe-todo",
    strength: null,
    conflictingProbes: [],
  })
  expect(JSON.stringify([...inputs, invalid])).toBe(original)
})

// CTO70df: invalid original evidence time must not silently fall through to key ordering.
it.each([
  { sources: [] },
  { sources: [{ runId: "bad-run", measuredAt: "not-a-date", suiteId: "suite", suiteRelation: "tree" as const }] },
])("rejects a context without a finite original evidence time: %j", ({ sources }) => {
  const candidate = {
    key: "invalid-evidence-context",
    kind: "term",
    terminalId: "kitty",
    os: "linux",
    permissions: null,
    sources,
    states: {},
  }
  expect(() => pickContextRun([candidate])).toThrow(/invalid-evidence-context/)
})

// @failure A run that measured a selection (--probe-ids) is picked as a context's summary while a full run
// stands, so the site shows a mostly-todo terminal as if the partial had covered the whole suite.
// @level l2 @consumer run-selection pickContextRun and its site/projection callers.
it("ranks a full run above a selected run, and names the partial summary when none is full", () => {
  const candidate = (key: string, measuredAt: string, partial: boolean): HistoricalContextCandidate => ({
    key,
    kind: "term",
    terminalId: "kitty",
    os: "macos",
    permissions: null,
    states: {},
    cells: {},
    sources: [{ runId: key, measuredAt, suiteId: suite.probeHash, suiteRelation: "tree", partial }],
  })
  const full = candidate("kitty/full", "2026-11-12T00:00:00Z", false)
  const partial = candidate("kitty/partial", "2026-11-13T00:00:00Z", true)
  expect(pickContextRun([partial, full])).toMatchObject({ run: { key: "kitty/full" } })
  expect(pickContextRun([full, partial])).toMatchObject({ run: { key: "kitty/full" } })
  expect(pickContextRun([partial])).toMatchObject({
    run: { key: "kitty/partial" },
    selection: "latest partial selection",
  })
})

// #34868: the same rule must hold where the site picks its per-(app, OS) primary by lineage. A 9-row run
// placed at the newest source revision took the whole wezterm macOS bar (266 rows read probe-todo) while a
// complete run of the same app version stood one revision behind, because ancestry alone decided the pick.
// @failure A partial run at a newer revision becomes the app primary and the complete run is demoted.
// @level l2 @consumer run-selection pickByLineage behind compatibilitySubjects and the app page bar.
it("ranks a complete run above a partial run of the same app version at a newer source revision", () => {
  const candidate = (key: string, partial: boolean): HistoricalContextCandidate => ({
    key,
    kind: "term",
    terminalId: "wezterm",
    os: "macos",
    permissions: null,
    states: {},
    cells: {},
    sources: [
      { runId: key, measuredAt: "2026-11-18T00:00:00Z", suiteId: suite.probeHash, suiteRelation: "tree", partial },
    ],
  })
  const full = candidate("wezterm/full", false)
  const partial = candidate("wezterm/partial", true)
  const runs = (picked: HistoricalContextCandidate): { runId: string; version: string; sourceRevision: string }[] => [
    {
      runId: picked.key,
      version: "20240203-110809-5046fc22",
      sourceRevision: picked.key === "wezterm/full" ? "a".repeat(40) : "b".repeat(40),
    },
  ]
  const lineage = {
    runs,
    history: {
      isAncestor: (ancestor: string, descendant: string) => ancestor === descendant || ancestor === "a".repeat(40),
    },
  }
  expect(pickContextRun([partial, full], lineage)).toMatchObject({ run: { key: "wezterm/full" } })
  expect(pickContextRun([full, partial], lineage)).toMatchObject({ run: { key: "wezterm/full" } })
  expect(pickContextRun([partial], lineage)).toMatchObject({
    run: { key: "wezterm/partial" },
    selection: "latest partial selection",
  })
})

// #34868: every app run records a selection, so presence cannot mark a run as partial, and counts cannot
// decide coverage either (@cto 34868-scope-membership): a 263-of-264 selection and a same-length wrong-id
// selection are both a selection, not a reading of the suite. The run own declared suite cohort decides it.
// @failure A partial run reads as the suite because it selected most ids, or a wrong-id selection of the
// same length passes, or the guard leans on decision counts instead of suite membership.
// @level l2 @consumer run-selection carriesPartial behind the page pick.
it("decides suite coverage by set membership against the declared cohort, never by counts", () => {
  const cohort = Array.from({ length: 264 }, (_, index) => `probe-${index}`)
  const outside = Array.from({ length: 9 }, (_, index) => `outside-${index}`)
  const covers = (ids: undefined | string[], declared: undefined | string[]) =>
    selectionCoversCohort(ids === undefined ? undefined : { ids }, declared)

  // Control: the full 264 plus 9 ids outside the suite is still a reading of the suite.
  expect(covers([...cohort, ...outside], cohort)).toBe(true)
  // 263 of 264 is a selection: the missing id cannot be hidden by extra ones.
  expect(covers([...cohort.slice(1), ...outside], cohort)).toBe(false)
  // Same length, one wrong id: counts match but membership does not.
  expect(covers([...cohort.slice(1), "probe-wrong"], cohort)).toBe(false)
  // The 04:31 draft: 9 ids of 264.
  expect(covers(cohort.slice(0, 9), cohort)).toBe(false)
  // No recorded selection or no declared cohort: no claim either way, and no fallback to another suite.
  expect(covers(undefined, cohort)).toBeUndefined()
  expect(covers(cohort, undefined)).toBeUndefined()

  expect(measuresSelectionOnly({ selection: { ids: cohort, source: "cohort" }, selectionCoversSuite: true })).toBe(
    false,
  )
  expect(
    measuresSelectionOnly({ selection: { ids: cohort.slice(1), source: "explicit" }, selectionCoversSuite: false }),
  ).toBe(true)
  expect(measuresSelectionOnly({ selection: undefined, selectionCoversSuite: undefined })).toBe(false)
})

// Current selection reads the stored five statuses and frozen denominator
// without applying later interpretations.
describe("current execution projection", () => {
  // #31713 AC1/AC2 kept the scheduling distinction between an unselected and a selected-but-unstarted cell in the
  // public output. #37341 Q4 (@cpo/term f16a5a52) supersedes it there: neither is decided, so neither is published;
  // the distinction stays in the stored run and the private projection.
  // @failure An undecided cell, or its scheduling explanation, reaches the site/API output; or the private projection
  //   loses the run's recorded selection.
  // @level l2 @consumer publicResults shared site/API mapping; no new production seam.
  it("publishes neither an unselected row nor a selected but unstarted row, and keeps the selection private", () => {
    const results = todos().map((result) => ({ ...result, reason: "Required probe test has not started" }))
    const value = raw(results)
    const selectedIds = [ids[0]!, ids[2]!]
    const run = parse({
      ...value,
      rawReplies: {
        ...value.rawReplies,
        "collector.selection": JSON.stringify({ ids: selectedIds }),
        "collector.collectionAttempt": JSON.stringify({
          ids: selectedIds,
          result: "failed",
          error: "Collection failed before any callback started",
        }),
      },
    })
    const retained = JSON.stringify(run.results)
    const projection = projectResults([run], ids, { currentProbeHash: suite.probeHash }, [])
    const mapped = publicResults(projection, new Map())
    const published = mapped.projection.contexts["term:kitty"]!
    // API v3 names the public feature map without leaking the private selected cells.
    expect(published).not.toHaveProperty("cells")
    expect(Object.keys(published.featureResults)).toEqual([])
    // D5: a run with no decided result keeps its trace receipt, and the trace holds no entry.
    const traceReceipt = published.sources[run.runId]!.trace!
    const trace = JSON.parse(mapped.documents.get(traceReceipt.url)!.bytes) as {
      featureResults: Record<string, { status: string }>
    }
    expect(trace).not.toHaveProperty("cells")
    expect(trace.featureResults).toEqual({})
    expect(JSON.stringify(mapped.projection)).not.toMatch(/not selected|has not started/i)
    expect(JSON.stringify(run.results)).toBe(retained)
    // The stored run and the private projection keep the selection that tells the two rows apart.
    expect(originalRunFor(projection, "term:kitty", run.runId).selection?.ids).toEqual(selectedIds)
  })

  // The reviewed-context replacement orders original evidence, never newer no-output attempts.
  // Existing composition tests miss cross-context ties and a newer non-default profile.
  it("does not let a newer attempt supersede original evidence from another host generation", () => {
    const baseline = supportedBaseline()
    const olderHost = {
      ...baseline,
      runId: "older-host",
      measuredAt: "2026-10-20T00:00:00Z",
      subject: { ...baseline.subject, osVersion: "old" },
    }
    const chosenHost = {
      ...baseline,
      runId: "chosen-host",
      measuredAt: "2026-10-21T00:00:00Z",
      subject: { ...baseline.subject, osVersion: "new" },
    }
    const projection = projectResults([olderHost, chosenHost], ids, { currentProbeHash: suite.probeHash }, [])
    const candidates = Object.values(projection.contexts).map((context) => {
      if (context.contributingRunIds.includes(olderHost.runId)) {
        context.attempts.push({
          runId: "no-output",
          path: "working/no-output.json",
          selection: { ids: [ids[0]!], source: "cohort" },
          attempt: { ids: [ids[0]!], result: "completed", startedAt: "2027-01-01T00:00:00Z" },
          noOutputIds: [ids[0]!],
        })
      }
      const candidate = candidateFromSelected(context.contextKey, context, {}, projection)
      if (!candidate) throw new Error("fixture context lost original sources")
      expect(candidate.sources.map((source) => source.runId)).not.toContain("no-output")
      return candidate
    })
    const chosen = candidates.find((candidate) =>
      candidate.sources.some((source) => source.runId === chosenHost.runId),
    )!
    expect(pickContextRun(candidates)).toMatchObject({
      run: { key: chosen.key },
      selection: "latest original evidence",
    })
    const older = candidates.find((candidate) => candidate !== chosen)!
    const rewritten = projectResults(
      [{ ...olderHost, runId: "rewritten-old-host", sha256: "f".repeat(64) }, chosenHost],
      ids,
      { currentProbeHash: suite.probeHash },
      [],
    )
    const rewrittenCandidates = Object.values(rewritten.contexts).flatMap((context) => {
      const candidate = candidateFromSelected(context.contextKey, context, {}, rewritten)
      return candidate ? [candidate] : []
    })
    expect(pickContextRun(rewrittenCandidates)).toMatchObject({ run: { key: chosen.key } })
    const composed = {
      ...older,
      sources: [
        ...older.sources,
        {
          ...chosen.sources[0]!,
          measuredAt: "2026-10-22T00:00:00Z",
        },
      ],
    }
    expect(pickContextRun([chosen, composed])).toMatchObject({ run: { key: older.key } })
    const tied = {
      ...older,
      sources: older.sources.map((source) => ({ ...source, measuredAt: chosenHost.measuredAt })),
    }
    for (const order of [
      [tied, chosen],
      [chosen, tied],
    ]) {
      expect(pickContextRun(order)).toMatchObject({ run: { key: chosen.key }, selection: "latest original evidence" })
    }
    const upperKey = { ...tied, key: projectedContextKey({ ...baseline.subject, config: "Z" }, 2) }
    const lowerKey = { ...tied, key: projectedContextKey({ ...baseline.subject, config: "a" }, 2) }
    for (const order of [
      [upperKey, lowerKey],
      [lowerKey, upperKey],
    ]) {
      expect(pickContextRun(order)).toMatchObject({ run: { key: upperKey.key } })
    }
    const nondefault = {
      ...chosen,
      permissions: "clipboard",
      sources: chosen.sources.map((source) => ({
        ...source,
        measuredAt: "2028-01-01T00:00:00Z",
      })),
    }
    expect(pickContextRun([older, nondefault])).toMatchObject({ run: { key: older.key }, selection: "default profile" })
    expect(pickContextRun([older, tied, nondefault])).toMatchObject({ run: { key: nondefault.key } })
    expect(pickContextRun([{ ...older, permissions: "clipboard" }, nondefault])).toMatchObject({
      run: { key: nondefault.key },
      selection: "latest original evidence",
    })
  })

  // A context with both old and current cells remains eligible. Whole-run filtering misses this.
  it("keeps a mixed-source context current and refuses an invalid zero-source candidate", () => {
    const baseline = supportedBaseline()
    const projection = projectResults([baseline], ids, { currentProbeHash: suite.probeHash }, [])
    const context = Object.values(projection.contexts)[0]!
    const candidate = candidateFromSelected(context.contextKey, context, {}, projection)!
    const mixed = {
      ...candidate,
      sources: [{ ...candidate.sources[0]!, suiteRelation: "older" as const }, ...candidate.sources],
    }
    const empty = { ...candidate, key: "attempt-only", sources: [] }
    // An all-stale sibling makes some→every change the pick instead of reaching the one-item fallback.
    const stale = {
      ...candidate,
      key: projectedContextKey({ ...baseline.subject, config: "older-only-fixture" }, 2),
      sources: candidate.sources.map((source) => ({ ...source, suiteRelation: "older" as const })),
    }
    expect(pickContextRun([stale, mixed])).toEqual({ run: mixed, selection: "only current" })
    expect(() => pickContextRun([empty, stale, mixed])).toThrow(/attempt-only/)
    expect(
      candidateFromSelected(context.contextKey, { ...context, contributingRunIds: [] }, {}, projection),
    ).toBeUndefined()
    expect(pickContextRun([candidate])).toEqual({ run: candidate, selection: "only current" })
  })
  // CTO R1: a working-only context must not rename an admitted context's public key.
  it("keeps public context keys stable beside a working-only context", () => {
    const current = supportedBaseline()
    const value = raw(todos())
    const working = parse({ ...value, runId: "working-linux", subject: { ...value.subject, os: "linux" } })
    const projection = projectResults([current], ids, { currentProbeHash: suite.probeHash, workingRuns: [working] }, [])
    expect(Object.keys(projection.versions)).toEqual(["term:kitty"])
    expect(Object.keys(projection.contexts)).toContain("term:kitty")
    const shared = projection.contexts["term:kitty"]!
    expect(shared.contributingRunIds).toEqual([current.runId])
    expect(Object.values(shared.cells).every((cell) => cell.origin.runId === current.runId)).toBe(true)
    const workingKey = projectedContextKey(working.subject, 2)
    expect(projection.contexts[workingKey]?.contributingRunIds).toEqual([working.runId])
    expect(projection.versions).not.toHaveProperty(workingKey)
    expect(projection).not.toHaveProperty("current")
  })

  // #44970: loadProjectionInputs judges a stored run against its own suite cohort
  // (`selectionCoversSuite`), but a working run arrives from a fresh parse without it. The lineage pick
  // ranks a complete context above a partial one at the same app version, so a flagless working run
  // simulated a placement that moves the row to a newer-OS partial context and serves its unmeasured
  // cells as probe-todo. The projection must judge the working run the same way it judges the stored one.
  it("gives the gate no downgrade for a partial working run, and the losses when that run covers the cohort", () => {
    const older = "a".repeat(40)
    const newer = "b".repeat(40)
    const cohort = ids.slice(0, 4)
    const manifest: ProbeSuiteManifest & { schemaVersion: 4 } = {
      ...suite,
      probes: { term: cohort, lib: [], mux: [] },
    }
    const parseAgainst = (value: object) =>
      parseRun("fixture.json", JSON.stringify(value), ids, new Map([[manifest.probeHash, manifest]]))
    const decided = () => {
      const results = todos()
      for (const [index, featureId] of cohort.entries()) {
        results[index] = {
          featureId,
          status: "supported",
          assertionType: "query_reply",
          rawReplyRef: featureId,
          attempt,
          tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [index], rawReplyRef: featureId }],
        }
      }
      return results
    }
    const runOf = (
      runId: string,
      osVersion: string,
      sourceRevision: string,
      selection: string[],
      measuredAt: string,
      results: ProbeResult[],
      extra: { assertions?: object[]; raw?: Record<string, string> } = {},
    ) => {
      const value = raw(results, manifest)
      return parseAgainst({
        ...value,
        ...(extra.assertions ? { assertions: extra.assertions } : {}),
        runId,
        sourceRevision,
        measuredAt,
        subject: { ...value.subject, osVersion },
        rawReplies: {
          ...value.rawReplies,
          ...extra.raw,
          "collector.selection": JSON.stringify({ ids: selection }),
          "collector.collectionAttempt": JSON.stringify({
            ids: selection,
            result: "completed",
            startedAt: measuredAt,
          }),
        },
      })
    }
    const complete = runOf("complete-run", "26.7.2", older, cohort, "2026-10-21T05:00:00.000Z", decided(), {
      assertions: cohort.map((featureId) => ({
        featureId,
        kind: "positive",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        expected: "ACK",
        observed: "ACK",
      })),
      raw: Object.fromEntries(cohort.map((featureId) => [featureId, UNANSWERED_QUERY])),
    })
    const partial = runOf("partial-run", "26.7.3", newer, cohort.slice(1), "2026-10-22T05:00:00.000Z", todos())
    // The same owner, build and app version, on a selection that covers the cohort, still undecided.
    const covered = runOf("covered-run", "26.7.3", newer, cohort, "2026-10-22T05:00:00.000Z", todos())
    const served = (workingRuns: Parameters<typeof projectResults>[2]["workingRuns"]) => {
      const projection = projectResults(
        [complete],
        ids,
        { currentProbeHash: manifest.probeHash, currentManifest: manifest, workingRuns },
        [],
      )
      const candidates = Object.keys(projection.contexts)
        .map((key) => candidateFromSelected(key, projection.contexts[key]!, {}, projection))
        .filter((candidate): candidate is ContextCandidate => candidate !== undefined)
      const pick = pickContextRun(candidates, {
        runs: (candidate: ContextCandidate) =>
          candidate.sources.map((source) => {
            const original = originalRunFor(projection, candidate.key, source.runId)
            return {
              runId: source.runId,
              version: original.subject.version,
              sourceRevision: original.sourceRevision,
            }
          }),
        history: {
          isAncestor: (ancestor, descendant) => ancestor === descendant || (ancestor === older && descendant === newer),
        },
      })
      const keyOf = (osVersion: string) =>
        Object.keys(projection.contexts).find((key) => projection.contexts[key]?.subject?.osVersion === osVersion)!
      const cells = (key: string) =>
        new Map(
          Object.entries(projection.contexts[key]!.cells).map(([id, cell]) => [
            id,
            cell.featureResult?.status ?? cell.result.status,
          ]),
        )
      if (!pick) throw new Error("no context picked")
      return {
        projection,
        picked: pick.run.key,
        completeKey: keyOf("26.7.2"),
        before: cells(keyOf("26.7.2")),
        after: cells(pick.run.key),
      }
    }
    const partialServed = served([partial])
    expect(partialServed.picked).toBe(partialServed.completeKey)
    expect(compareServedCells(partialServed.before, partialServed.after, () => undefined).downgrades).toEqual([])
    const coveredServed = served([covered])
    expect(coveredServed.picked).not.toBe(coveredServed.completeKey)
    expect(
      compareServedCells(coveredServed.before, coveredServed.after, () => undefined).downgrades.map((d) => d.featureId),
    ).toEqual(cohort)
    const partialKey = Object.keys(partialServed.projection.contexts).find(
      (key) => partialServed.projection.contexts[key]?.subject?.osVersion === "26.7.3",
    )!
    expect(measuresSelectionOnly(originalRunFor(partialServed.projection, partialKey, partial.runId))).toBe(true)
  })

  // #33640: the selection file resolves every contributing run through the projection, and a working
  // run's original is deliberately absent from the public history. The composed row must still name
  // the measurement it came from instead of refusing the whole write.
  it("resolves a working run's own original for the selection file", () => {
    const current = supportedBaseline()
    const value = raw(todos())
    const working = parse({ ...value, runId: "working-linux", subject: { ...value.subject, os: "linux" } })
    const projection = projectResults([current], ids, { currentProbeHash: suite.probeHash, workingRuns: [working] }, [])
    const workingKey = projectedContextKey(working.subject, 2)
    const candidate = candidateFromSelected(workingKey, projection.contexts[workingKey]!, {}, projection)
    expect(candidate?.sources).toMatchObject([
      { runId: working.runId, measuredAt: working.measuredAt, suiteId: working.suiteId },
    ])
    expect(projection.history).not.toHaveProperty(workingKey)
  })

  // CTO R2: the canonical owner must resolve a retained attempt, even without the report's matcher.
  it("resolves a pre-start attempt to its intended working context in the canonical projection", () => {
    const current = supportedBaseline()
    const value = raw(todos())
    const working = parse({
      ...value,
      runId: "working-config",
      subject: { ...value.subject, config: "isolated" },
    })
    const selection = { ids: [ids[0]!] }
    const outcome = { ...selection, result: "failed", error: "Original pre-start failure" }
    const input = {
      context: { context: "kitty/macos", kind: "term" as const, terminalId: "kitty", os: "macos" },
      intendedSubject: { kind: "term", id: "kitty", os: "macos", config: "isolated" },
      runId: "intended-draft",
      path: "intended.draft.json",
      rawReplies: {
        "collector.selection": JSON.stringify(selection),
        "collector.collectionAttempt": JSON.stringify(outcome),
      },
    }
    const projection = projectResults(
      [current],
      ids,
      { currentProbeHash: suite.probeHash, workingRuns: [working], workingAttempts: [input] },
      [],
    )
    expect(projection.contexts[projectedContextKey(working.subject, 2)]?.attempts).toMatchObject([
      { runId: input.runId, path: input.path, attempt: outcome, noOutputIds: selection.ids },
    ])
    expect(projection.contexts).not.toHaveProperty("kitty/macos")
    expect(projection.contexts["term:kitty"]?.attempts).toEqual([])
  })

  // #31594 AC1/AC2: whole-run fixtures cannot expose a partial run erasing untouched evidence.
  // The existing parser/projection seam must retain cells, not select the best-looking result.
  it.each(["probe-invalid", "probe-todo"] as const)(
    "composes selected %s with original unselected and unreached results from two runs",
    (status) => {
      const prior = supportedBaseline()
      const nextResults = todos()
      const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T06:00:00.000Z" }
      nextResults[0] = {
        featureId: ids[0]!,
        status,
        attempt: emittedAttempt,
        tests: [
          {
            id: "criterion",
            status,
            attempt: status === "probe-todo" ? { scope: "none" } : emittedAttempt,
            reason: "Selected callback retained this outcome",
          },
        ],
        reason: "Selected callback retained this outcome",
      }
      nextResults[3] = {
        featureId: ids[3]!,
        status: "probe-todo",
        attempt: emittedAttempt,
        tests: [
          { id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "Observable unavailable" },
        ],
        reason: "Observable unavailable",
      }
      const selectedIds = [ids[0]!, ids[2]!, ids[3]!]
      const next = raw(nextResults)
      const latest = parse({
        ...next,
        runId: "selected-run",
        measuredAt: "2026-10-21T06:00:00.000Z",
        rawReplies: {
          ...next.rawReplies,
          "collector.selection": JSON.stringify({ ids: selectedIds }),
          "collector.collectionAttempt": JSON.stringify({
            ids: selectedIds,
            startedAt: "2026-10-21T06:00:00.000Z",
            result: "failed",
            error: "Worker stopped before the third selected callback",
          }),
        },
      })
      const projection = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, [])
      expect(projection).toMatchObject({
        contexts: {
          "term:kitty": {
            contributingRunIds: [prior.runId, latest.runId],
            cells: {
              [ids[0]!]: { origin: { runId: latest.runId, resultId: ids[0] }, result: { status } },
              [ids[1]!]: { origin: { runId: prior.runId, resultId: ids[1] } },
              [ids[2]!]: { origin: { runId: prior.runId, resultId: ids[2] } },
              [ids[3]!]: { origin: { runId: latest.runId, resultId: ids[3] } },
            },
          },
        },
      })
      const current = projection.contexts["term:kitty"]!
      expect(current.cells[ids[1]!]!.result).toBe(prior.results?.[1])
      expect(current.cells[ids[2]!]!.result).toBe(prior.results?.[2])
      expect(current.cells[ids[3]!]!.result).toBe(latest.results?.[3])
      expect(current.cells[ids[1]!]!.run.readRaw()).toBe(prior)
      expect(current.cells[ids[1]!]!.run.readRaw().rawReplies[ids[1]!]).toBe(UNANSWERED_QUERY)
      expect(current.cells[ids[1]!]!.run.assertions[1]?.featureId).toBe(ids[1])
      expect(current.cells[ids[2]!]!.run.measuredAt).toBe(prior.measuredAt)
      expect(current.attempts).toMatchObject([
        {
          runId: latest.runId,
          // The fixture writes the pre-#45070 selection shape, so the reader names its source unknown.
          selection: { ids: selectedIds, source: "unknown" },
          attempt: { result: "failed", error: "Worker stopped before the third selected callback" },
          noOutputIds: [ids[2]],
        },
      ])
      expect(current).not.toHaveProperty("sha256")
      expect(current).not.toHaveProperty("sealedAt")
      // #31610 AC1/AC4: the private fold above passed while the public mapper lost these cells.
      // RED at5044b105 used the old public seam and received TODO for both retained cells.
      const published = publicResults(projection, new Map()).projection.contexts["term:kitty"]!
      expect(published.featureResults[ids[1]!]!.status).toBe("supported")
      expect(published.featureResults[ids[2]!]!.status).toBe("supported")
      expect(published.contributingRunIds).toEqual([prior.runId, latest.runId])
      // #37341 D6: the published counts carry the decided buckets of the same fold.
      expect(published.counts).toEqual(publicCounts(current.counts))
      // #37341 Q4: the selected cell the latest run left undecided is not published; the decided ones keep their origin.
      expect(published.featureResults[ids[0]!]).toBeUndefined()
      expect(published.featureResults[ids[3]!]).toBeUndefined()
      expect(published.featureResults[ids[2]!]!.origin).toEqual({ runId: prior.runId, resultId: ids[2] })
      expect(published.featureResults[ids[2]!]!.measuredAt).toBe(prior.measuredAt)
      expect(published.attempts).toEqual([
        {
          runId: latest.runId,
          startedAt: "2026-10-21T06:00:00.000Z",
          noOutputIds: [ids[2]],
        },
      ])
      expect(published.sources[prior.runId]!.sha256).toBe(prior.sha256)
      expect(published).not.toHaveProperty("runId")
      expect(published).not.toHaveProperty("sha256")
      expect(published).not.toHaveProperty("sealedAt")
      // Original immutable runs keep their full cells apart from the composed context.
      expect(projection.history["term:kitty"]?.find((run) => run.runId === latest.runId)).toMatchObject({
        runId: latest.runId,
        sha256: latest.sha256,
        results: latest.results,
      })
    },
  )

  // No-output has its own retained outcome; an old result must never imply the requested run finished.
  it.each(["failed", "cancelled", "empty"] as const)(
    "shows a selected %s attempt without refreshing old cells",
    (result) => {
      const prior = supportedBaseline()
      const selection = { ids: result === "empty" ? [] : [ids[0]!] }
      const value = raw(todos())
      const outcome = result === "empty" ? { result } : { result, error: "Original worker error\nsecond line" }
      const latest = parse({
        ...value,
        runId: "no-output-run",
        measuredAt: "2026-10-21T07:00:00.000Z",
        rawReplies: {
          ...value.rawReplies,
          "collector.selection": JSON.stringify(selection),
          "collector.collectionAttempt": JSON.stringify({ ...selection, ...outcome }),
        },
      })
      const projection = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, [])
      const context = projection.contexts["term:kitty"]!
      expect(context.contributingRunIds).toEqual([prior.runId])
      expect(context.cells[ids[0]!]!.result).toBe(prior.results?.[0])
      expect(context.cells[ids[0]!]!.run.measuredAt).toBe(prior.measuredAt)
      expect(context.attempts).toMatchObject([
        { runId: latest.runId, selection, attempt: outcome, noOutputIds: selection.ids },
      ])
      expect(context.attempts[0]!.attempt).not.toHaveProperty("startedAt")
      expect(projection.history["term:kitty"]?.find((run) => run.runId === latest.runId)?.results).toEqual(
        latest.results,
      )
    },
  )

  it("reports a pre-start refusal with no prior evidence without inventing a run or result", () => {
    const selection = { ids: [ids[0]!] }
    const outcome = { ...selection, result: "failed", error: "Prerequisite missing" }
    const projection = projectResults(
      [],
      ids,
      {
        currentProbeHash: suite.probeHash,
        workingAttempts: [
          {
            context: { context: "term:kitty", kind: "term", terminalId: "kitty", os: "macos" },
            intendedSubject: { kind: "term", id: "kitty", os: "macos" },
            runId: "original-draft",
            path: "original.draft.json",
            rawReplies: {
              "collector.selection": JSON.stringify(selection),
              "collector.collectionAttempt": JSON.stringify(outcome),
            },
          },
        ],
      },
      [],
    )
    const context = projection.contexts["term:kitty"]!
    expect(context.cells).toEqual({})
    expect(context.missingIds).toEqual(ids)
    expect(context.counts["probe-todo"]).toBe(ids.length)
    expect(context.contributingRunIds).toEqual([])
    expect(context.complete).toBe(false)
    expect(context.attempts).toMatchObject([{ runId: "original-draft", path: "original.draft.json", attempt: outcome }])
    expect(projection.versions).toEqual({})
  })

  it.each([
    ["recorded collection start", "07", "06", "A"],
    ["run ID only for a start tie", "06", "06", "Z"],
  ])(
    "orders selected emissions by %s, not measured time, per-probe time or input order",
    (_label, aHour, zHour, winner) => {
      const prior = supportedBaseline()
      const selected = (runId: string, hour: string, status: "probe-invalid" | "probe-todo", measuredHour: string) => {
        const results = todos()
        const probeAttempt = { scope: "probe" as const, startedAt: `2026-10-21T${measuredHour}:00:00.000Z` }
        results[0] = {
          featureId: ids[0]!,
          status,
          attempt: probeAttempt,
          tests: [{ id: "criterion", status, attempt: probeAttempt, reason: "Emitted" }],
          reason: "Emitted",
        }
        const value = raw(results)
        return parse({
          ...value,
          runId,
          measuredAt: probeAttempt.startedAt,
          rawReplies: {
            ...value.rawReplies,
            "collector.selection": JSON.stringify({ ids: [ids[0]] }),
            "collector.collectionAttempt": JSON.stringify({
              ids: [ids[0]],
              startedAt: `2026-10-21T${hour}:00:00.000Z`,
              result: "completed",
            }),
          },
        })
      }
      const a = selected("A", aHour!, "probe-invalid", "05")
      const z = selected("Z", zHour!, "probe-todo", "09")
      const projection = projectResults([prior, z, a], ids, { currentProbeHash: suite.probeHash }, [])
      const context = projection.contexts["term:kitty"]!
      expect(context.cells[ids[0]!]!.origin.runId).toBe(winner)
      expect(context.cells[ids[0]!]!.result).toBe((winner === "A" ? a : z).results?.[0])
    },
  )

  it("keeps every TODO visible over all 273 and admits current identity using the existing measured rule", () => {
    const run = parse(raw(todos()))
    const projection = projectResults([run], ["different-live-catalogue"], { currentProbeHash: suite.probeHash }, [])
    const selected = projection.contexts["term:kitty"]
    expect(Object.values(selected!.cells).map((cell) => cell.result)).toEqual(run.results)
    expect(selected?.score).toEqual({ supported: 0, all: 273 })
    expect(selected?.counts["probe-todo"]).toBe(273)
    expect(selected?.complete).toBe(false)
    expect(projection.table[run.runId]).toEqual(Object.fromEntries(ids.map((id) => [id, "probe-todo"])))
    expect(projection).toMatchObject({ contexts: { "term:kitty": { contributingRunIds: [run.runId] } } })
    const context = projection.contexts["term:kitty"]!
    expect(Object.values(context.cells).map((cell) => cell.origin)).toEqual(
      ids.map((resultId) => ({ runId: run.runId, resultId })),
    )
  })
  it("retains an actual failed check alongside TODO without a decisive assertion hiding either", () => {
    const results = todos()
    results[0] = {
      featureId: ids[0]!,
      status: "probe-invalid",
      attempt,
      tests: [{ id: "collection", status: "probe-invalid", attempt, reason: "callback threw" }],
      reason: "callback threw",
    }
    const projection = projectResults([parse(raw(results))], ids, { currentProbeHash: suite.probeHash }, [])
    expect(projection.contexts["term:kitty"]?.counts).toEqual({
      supported: 0,
      unsupported: 0,
      untestable: 0,
      "probe-todo": 272,
      "probe-invalid": 1,
      "probe-conflict": 0,
      "app-only": 0,
      "differs-by-context": 0,
    })
    expect(projection.contexts["term:kitty"]?.complete).toBe(false)
  })
  it("can finish all unsupported at zero supported out of 273, without excluding capabilities", () => {
    const value = raw(
      ids.map((featureId, index) => ({
        featureId,
        status: "unsupported",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        attempt,
        tests: [{ id: "criterion", status: "unsupported", attempt, assertionRefs: [index], rawReplyRef: featureId }],
      })),
    )
    for (const featureId of ids) value.rawReplies[featureId as keyof typeof value.rawReplies] = "NO"
    const assertions = ids.map((featureId) => ({
      featureId,
      kind: "negative",
      assertionType: "query_reply",
      rawReplyRef: featureId,
      expected: "ACK",
      observed: "NO",
    }))
    const projection = projectResults([parse({ ...value, assertions })], ids, { currentProbeHash: suite.probeHash }, [])
    expect(projection.contexts["term:kitty"]?.score).toEqual({ supported: 0, all: 273 })
    expect(projection.contexts["term:kitty"]?.counts.unsupported).toBe(273)
    expect(projection.contexts["term:kitty"]?.complete).toBe(true)
  })
  it("grades a 273-row run over its 264 graded ids and never counts an environment group", () => {
    const supportedGroup = ENVIRONMENT_GROUP_IDS[0]
    const splitIds = [...ENVIRONMENT_GROUP_IDS, ...Array.from({ length: 264 }, (_, index) => `capability.${index}`)]
    const results: ProbeResult[] = splitIds.map((featureId) =>
      featureId === supportedGroup
        ? {
            featureId,
            status: "supported",
            assertionType: "query_reply",
            rawReplyRef: featureId,
            attempt,
            tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [0], rawReplyRef: featureId }],
          }
        : { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason: "No implementation" },
    )
    const splitSuite: ProbeSuiteManifest & { schemaVersion: 4 } = { ...suite, catalogIds: splitIds }
    const base = raw(results, splitSuite)
    const value = {
      ...base,
      rawReplies: { ...base.rawReplies, [supportedGroup]: "OK" },
      assertions: [
        {
          featureId: supportedGroup,
          kind: "positive",
          assertionType: "query_reply",
          rawReplyRef: supportedGroup,
          expected: "OK",
          observed: "OK",
        },
      ],
    }
    const run = parseRun("fixture.json", JSON.stringify(value), splitIds, new Map([[splitSuite.probeHash, splitSuite]]))
    const projection = projectResults([run], splitIds, { currentProbeHash: suite.probeHash }, [])
    const selected = projection.contexts["term:kitty"]
    // The supported-looking environment row stays recorded, and never graded: numerator and
    // denominator both cover the same 264 ids (CTO condition, verdict 427f2da3).
    expect(selected?.cells[supportedGroup]?.result.status).toBe("supported")
    expect(currentCoverageSentence(selected!, selected!.catalogIds)).not.toContain("NOT MEASURED")
    expect(selected?.score).toEqual({ supported: 0, all: 264 })
    expect(selected?.counts).toEqual({
      supported: 0,
      unsupported: 0,
      untestable: 0,
      "probe-todo": 264,
      "probe-invalid": 0,
      "probe-conflict": 0,
      "app-only": 0,
      "differs-by-context": 0,
    })
    expect(selected?.complete).toBe(false)
  })
})

// An unchanged reviewed default key must still identify its canonical subject after the rename.
it("normalizes historical reviewed context keys without rewriting arbitrary configuration text", () => {
  expect(maskStoreHashes('app:kitty@["app","kitty","macos",null,null,null,null,null]')).toBe(
    'term:kitty@["term","kitty","macos",null,null,null,null,null]',
  )
  expect(maskStoreHashes('headless:xtermjs@["headless","xtermjs","linux",null,null,null,null,null]')).toBe(
    'lib:xtermjs@["lib","xtermjs","linux",null,null,null,null,null]',
  )
  expect(maskStoreHashes("app:keep-this-config")).toBe("app:keep-this-config")
})

// #33543 (@cto 22819c2f): the container runner names Kitty's remote-control socket after the run id, so each run
// opened a new context. The four real Kitty App launch lines from content/probes-apps, verbatim.
describe("a --listen-on unix socket address is apparatus, never part of a capture context", () => {
  const kitty = "/nix/store/fbpk67n6fd9kb95vl7ksrc7pkh3gx3qx-kitty-official-binary-0.49.2/bin/kitty"
  const window = "-o remember_window_size=no -o initial_window_width=800 -o initial_window_height=600"
  const socketRun = (socket: string, runner: string) =>
    `nice -n 10 ${kitty} --config NONE --class terminfo-kitty-container-daemon ${window} -o font_family=JetBrains\\ Mono -o font_size=16 -o allow_remote_control=socket-only --listen-on unix:/out/kitty-${socket}.sock bun --no-env-file /nix/store/${runner}-terminfo-linux-runner/index.js test --serve `
  const configs = {
    b09e6e5c: socketRun("b32e22351ce84b920a5d1dbdef213c65", "mp6i8lffn8mk6xm9x9zji034qkmm1mgg"),
    ce4f24d2: socketRun("28f464bf2d550fca0742c115f86a30dd", "d0j2dq9gk7lqd32wzkrrlq52n7s62k8m"),
    "0f6a17be": `${kitty} --config NONE --class terminfo-kitty-container-daemon ${window} -o font_family=DejaVu\\ Sans\\ Mono -o font_size=16 bun /nix/store/8db54vnccvl7lk60lagzz4cqdig01sz5-terminfo-linux-runner/index.js test --serve `,
    "8a04af6f": `${kitty} --config NONE --class terminfo-kitty-container-daemon ${window} -o font_family=JetBrains\\ Mono -o font_size=16 bun /nix/store/5cvph5vml2r9fr827zxbn3s4j3cd0ymj-terminfo-linux-runner/index.js test --serve `,
  }
  const contextsOf = (configsToCount: readonly string[]) =>
    countContexts(
      configsToCount.map(
        (config) =>
          ({
            subject: {
              kind: "term",
              id: "kitty",
              version: "0.49.2",
              os: "linux",
              osVersion: "7.0.0-34-generic",
              outerTerminal: null,
              mux: null,
              config,
              permissions: null,
            },
          }) as never,
      ),
    ).get("term:kitty")?.size

  it("collapses the two real Kitty runs that differ only by socket name, and keeps the no-socket runs apart", () => {
    expect(contextsOf([configs.b09e6e5c, configs.ce4f24d2])).toBe(1)
    expect(contextsOf(Object.values(configs))).toBe(3)
    expect(contextsOf([configs["0f6a17be"], configs["8a04af6f"]])).toBe(2)
    // A socket listen is behaviour: the same line without it is another context.
    expect(contextsOf([configs.ce4f24d2, configs.ce4f24d2.replace(/ --listen-on unix:\S+/u, "")])).toBe(2)
    expect(
      contextsOf([
        configs.ce4f24d2,
        configs.ce4f24d2.replace("allow_remote_control=socket-only", "allow_remote_control=yes"),
      ]),
    ).toBe(2)
  })

  it.each([
    ["--listen-on unix:/out/kitty-a.sock", "--listen-on unix:<socket>"],
    ["--listen-on=unix:/run/user/1000/kitty-b.sock", "--listen-on=unix:<socket>"],
    ["--listen-on unix:@kitty-abstract", "--listen-on unix:<socket>"],
    ["--listen-on tcp:localhost:12345", "--listen-on tcp:localhost:12345"],
  ])("masks %s as %s", (config, masked) => {
    expect(maskStoreHashes(`kitty ${config} bun`)).toBe(`kitty ${masked} bun`)
  })
})

// #38544 (@cto d394f157): nixpkgs rebuilds of the same terminal version change the 32-character Nix store hash
// on /nix/store/<hash>-<drv>/bin/<exe> without changing app version, OS or flags. Mask only the 32-char hash in
// context keys while keeping package name, version, /bin/<exe> and all flags; if two rebuilds of the same version
// disagree on a cell within the same suite, surface probe-conflict rather than silently picking one.
describe("Nix binary store hashes are build provenance, never a separate context (#38544)", () => {
  const alacrittyRun = (binHash: string, runnerHash: string) =>
    `nice -n 10 /nix/store/${binHash}-alacritty-0.17.0/bin/alacritty --option font.normal.family=\\"JetBrains\\ Mono\\" -e bun --no-env-file /nix/store/${runnerHash}-terminfo-linux-runner/index.js test --serve `
  const ghosttyDefault =
    "nice -n 10 /nix/store/jp06ad1735p1fmf19298a93kw05qhh7s-ghostty-1.4.0/bin/ghostty --font-family=JetBrains\\ Mono --font-size=16 --window-decoration=none -e bun --no-env-file /nix/store/mp6i8lffn8mk6xm9x9zji034qkmm1mgg-terminfo-linux-runner/index.js test --serve "
  const ghosttyMonochrome =
    "nice -n 10 /nix/store/jp06ad1735p1fmf19298a93kw05qhh7s-ghostty-1.4.0/bin/ghostty --font-family=JetBrains\\ Mono --font-size=16 --window-decoration=none --freetype-load-flags=monochrome --window-padding-x=2 --window-padding-y=2 --window-padding-balance=false -e bun --no-env-file /nix/store/d0j2dq9gk7lqd32wzkrrlq52n7s62k8m-terminfo-linux-runner/index.js test --serve "
  const kitty049 =
    "nice -n 10 /nix/store/6dp446p5b6zpkar9v3jx4zjb1zbnfzkm-kitty-official-binary-0.49.2/bin/kitty --config NONE bun --no-env-file /nix/store/mp6i8lffn8mk6xm9x9zji034qkmm1mgg-terminfo-linux-runner/index.js test --serve "
  const kitty051 =
    "nice -n 10 /nix/store/ybimpnvia82fdkdnryrw7924m6x4fkzi-kitty-official-binary-0.51.1/bin/kitty --config NONE bun --no-env-file /nix/store/d0j2dq9gk7lqd32wzkrrlq52n7s62k8m-terminfo-linux-runner/index.js test --serve "

  const linuxSubject = (id: string, version: string, config: string) => ({
    kind: "term" as const,
    id,
    version,
    os: "linux" as const,
    osVersion: "7.0.0-43-generic",
    outerTerminal: null,
    mux: null,
    config,
    permissions: null,
  })

  it("merges Alacritty 0.17.0 rebuild hashes while keeping Ghostty flag variants and Kitty versions separate", () => {
    const a1 = alacrittyRun("n0lsxfjkd2csn6pk3rlavfp31n65i74b", "mp6i8lffn8mk6xm9x9zji034qkmm1mgg")
    const a2 = alacrittyRun("kbymlfpjl5n9jryh0vbbk9cjr7sbd4q3", "d0j2dq9gk7lqd32wzkrrlq52n7s62k8m")
    expect(maskStoreHashes(a1)).toBe(maskStoreHashes(a2))
    expect(maskStoreHashes(a1)).toContain("/nix/store/<hash>-alacritty-0.17.0/bin/alacritty")
    expect(maskStoreHashes(a1)).toContain("<terminfo-linux-runner>")

    expect(
      countContexts([
        { subject: linuxSubject("alacritty", "0.17.0", a1) } as never,
        { subject: linuxSubject("alacritty", "0.17.0", a2) } as never,
      ]).get("term:alacritty")?.size,
    ).toBe(1)

    expect(
      countContexts([
        { subject: linuxSubject("ghostty", "1.4.0", ghosttyDefault) } as never,
        { subject: linuxSubject("ghostty", "1.4.0", ghosttyMonochrome) } as never,
      ]).get("term:ghostty")?.size,
    ).toBe(2)

    expect(
      countContexts([
        { subject: linuxSubject("kitty", "0.49.2", kitty049) } as never,
        { subject: linuxSubject("kitty", "0.51.1", kitty051) } as never,
      ]).get("term:kitty")?.size,
    ).toBe(2)
  })

  it("surfaces probe-conflict when two same-version Nix rebuilds disagree on a cell", () => {
    const featureId = ids[0]!
    const buildRun = (runId: string, binHash: string, status: "supported" | "unsupported", measuredAt: string) => {
      const results = todos()
      const runAttempt = { scope: "probe" as const, startedAt: measuredAt }
      results[0] = {
        featureId,
        status,
        assertionType: "query_reply",
        rawReplyRef: featureId,
        attempt: runAttempt,
        tests: [{ id: "criterion", status, attempt: runAttempt, assertionRefs: [0] }],
      }
      const value = raw(results)
      return parseRun(
        `${runId}.json`,
        JSON.stringify({
          ...value,
          runId,
          measuredAt,
          subject: linuxSubject("alacritty", "0.17.0", alacrittyRun(binHash, "mp6i8lffn8mk6xm9x9zji034qkmm1mgg")),
          assertions: [
            {
              featureId,
              kind: status === "supported" ? "positive" : "negative",
              assertionType: "query_reply",
              rawReplyRef: featureId,
              expected: "ACK",
              observed: status === "supported" ? "ACK" : "NAK",
            },
          ],
          rawReplies: { ...value.rawReplies, [featureId]: status === "supported" ? "ACK" : "NAK" },
        }),
        ids,
        new Map([[suite.probeHash, suite]]),
      )
    }
    const runA = buildRun(
      "alacritty-rebuild-a",
      "n0lsxfjkd2csn6pk3rlavfp31n65i74b",
      "supported",
      "2026-11-24T01:00:00.000Z",
    )
    const runB = buildRun(
      "alacritty-rebuild-b",
      "kbymlfpjl5n9jryh0vbbk9cjr7sbd4q3",
      "unsupported",
      "2026-11-25T01:00:00.000Z",
    )
    const projection = projectResults([runA, runB], ids, { currentProbeHash: suite.probeHash }, [])
    expect(Object.keys(projection.contexts)).toEqual(["term:alacritty"])
    const cell = projection.contexts["term:alacritty"]?.cells[featureId]
    expect(cell?.featureResult?.status).toBe("probe-conflict")
    expect(cell?.featureResult?.conflictingProbes).toEqual([
      `${featureId}:output@n0lsxfjk`,
      `${featureId}:output@kbymlfpj`,
    ])
  })
})

it("retains the recorded live source on selected current metadata", () => {
  const loaded = parse(raw(todos()))
  const selected = projectResults([loaded], ids, { currentProbeHash: suite.probeHash }, []).history["term:kitty"]?.[0]
  expect(selected?.schemaVersion).toBe(4)
  expect(selected?.source).toEqual({ kind: "live" })
})

// Matching v3 source and Bun facts still cannot bind loaded external resources (#33589, CTO42b6e8b6).
// Keep the existing same-suite control, and name the missing fact when cross-suite methods are not reused.
it.each([true, false])("reselects current methods at the suite boundary (differentSuite=%s)", (differentSuite) => {
  const featureId = ids[0]
  if (!featureId) {
    throw new Error("The current-status fixture requires a catalogue feature")
  }
  const { manifest: executionManifest } = sourceComparisonFixture("unchanged")
  const measured = (
    runId: string,
    probeHash: string,
    method: "screenshot" | "query_reply",
    status: "probe-invalid" | "probe-todo",
    startedAt: string,
  ) => {
    const manifest = { ...executionManifest, probeHash }
    const attempt = { scope: "probe" as const, startedAt }
    const results = todos()
    results[0] = {
      featureId,
      status,
      assertionType: method,
      attempt,
      reason: "The current probe has no deciding observation",
      tests: [{ id: "criterion", status, attempt, reason: "The current probe has no deciding observation" }],
    }
    const value = raw(results, manifest)
    return parseRun(
      `${runId}.json`,
      JSON.stringify({
        ...value,
        runId,
        measuredAt: startedAt,
        rawReplies: {
          ...value.rawReplies,
          [PROBE_DIGESTS_KEY]: probeDigestsReply(
            new Map([
              [
                featureId,
                {
                  own: "a".repeat(16),
                  closure: "b".repeat(64),
                  closureVersion: 2,
                  execution: "b".repeat(64),
                },
              ],
            ]),
          ),
          [COLLECTOR_RUNTIME_KEY]: collectorRuntimeReply({
            v: 1,
            name: "bun",
            version: "1.4.4",
            revision: "abc",
            platform: "linux",
            arch: "x64",
          }),
          "collector.selection": JSON.stringify({ ids: [featureId] }),
          "collector.collectionAttempt": JSON.stringify({ ids: [featureId], startedAt, result: "completed" }),
        },
      }),
      ids,
      new Map([[probeHash, manifest]]),
    )
  }
  const older = measured("historical-visual", "old-suite", "screenshot", "probe-invalid", "2026-10-21T05:00:00.000Z")
  const newer = measured(
    "current-output",
    differentSuite ? "new-suite" : "old-suite",
    "query_reply",
    "probe-todo",
    "2026-10-21T06:00:00.000Z",
  )
  const original = JSON.stringify([older, newer])
  const lines: string[] = []
  const projection = projectResults(
    [older, newer],
    ids,
    {
      currentProbeHash: differentSuite ? "new-suite" : "old-suite",
      currentManifest: executionManifest,
      log: (line) => lines.push(line),
    },
    [],
  )
  const current = projection.contexts["term:kitty"]?.cells[featureId]
  expect(current?.featureResult?.status).toBe(differentSuite ? "probe-todo" : "probe-invalid")
  expect(current?.origin.runId).toBe(differentSuite ? newer.runId : older.runId)
  expect(current?.run.probeHash).toBe(differentSuite ? "new-suite" : "old-suite")
  expect(current?.result).toBe(differentSuite ? newer.results?.[0] : older.results?.[0])
  expect(current?.sourceComparison).toMatchObject({ state: "current" })
  if (differentSuite) {
    expect(lines).toContain(
      `current-output ${featureId}: cannot reuse methods from historical-visual across suites; external resources not recorded`,
    )
  } else {
    expect(lines).toEqual([])
  }
  expect(JSON.stringify([older, newer])).toBe(original)
})

it("a harness outcome keeps a decided cell of the same probe", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const results = todos()
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
  results[0] = {
    featureId,
    status: "probe-todo",
    attempt: emittedAttempt,
    tests: [
      {
        id: "criterion",
        status: "probe-todo",
        attempt: { scope: "none" },
        reason: "Probe exceeded 30000ms",
      },
    ],
    reason: "Probe exceeded 30000ms",
    harnessOutcome: "probe-exceeded",
  }
  const next = raw(results)
  const latest = parse({
    ...next,
    runId: "wall-run",
    measuredAt: "2026-10-21T07:00:00.000Z",
    rawReplies: {
      ...next.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const projection = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, [])
  const cell = projection.contexts["term:kitty"]?.cells[featureId]
  expect(cell?.origin.runId).toBe(prior.runId)
  expect(cell?.result.status).toBe("supported")
})

// @failure A kept decided cell hides that a newer same-suite attempt refused, or keeps naming a refusal after a real
//   replacement, or a refusal-only run is promoted to a contributing run (34675, @cto go-r2-1341 item 4).
// @level l1
// @consumer projectResults keptDecidedCell -> publicResults featureResults[id].refusedAttempt.
it("a kept cell names its newest refused attempt publicly, and a real replacement clears it", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const attemptRun = (runId: string, at: string, row: Partial<ProbeResult>, extra: Record<string, unknown> = {}) => {
    const results = todos()
    const emittedAttempt = { scope: "probe" as const, startedAt: at }
    results[0] = {
      featureId,
      status: "probe-todo",
      attempt: emittedAttempt,
      tests: [{ id: "criterion", status: "probe-todo", attempt: emittedAttempt, reason: "refused" }],
      reason: "refused",
      ...row,
    } as ProbeResult
    const next = raw(results)
    return parse({
      ...next,
      runId,
      measuredAt: at,
      rawReplies: {
        ...next.rawReplies,
        "collector.selection": JSON.stringify({ ids: [featureId] }),
        "collector.collectionAttempt": JSON.stringify({ ids: [featureId], startedAt: at, result: "completed" }),
        ...(extra.rawReplies as Record<string, string> | undefined),
      },
      ...(extra.assertions ? { assertions: extra.assertions } : {}),
    })
  }
  const capture = attemptRun("capture-run", "2026-10-21T07:00:00.000Z", { harnessOutcome: "capture-refused" })
  const geometry = attemptRun("geometry-run", "2026-10-21T08:00:00.000Z", { harnessOutcome: "geometry-refused" })
  const contraryAttempt = { scope: "probe" as const, startedAt: "2026-10-21T09:00:00.000Z" }
  const contrary = attemptRun(
    "contrary-run",
    "2026-10-21T09:00:00.000Z",
    {
      status: "unsupported",
      assertionType: "query_reply",
      rawReplyRef: featureId,
      reason: undefined,
      tests: [
        {
          id: "criterion",
          status: "unsupported",
          attempt: contraryAttempt,
          assertionRefs: [0],
          rawReplyRef: featureId,
        },
      ],
    },
    {
      rawReplies: { [featureId]: "NAK" },
      assertions: [
        {
          featureId,
          kind: "negative",
          assertionType: "query_reply",
          rawReplyRef: featureId,
          expected: "ACK",
          observed: "NAK",
        },
      ],
    },
  )
  const select = (runs: ReturnType<typeof parse>[]) =>
    projectResults(runs, ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]!

  const once = select([prior, capture])
  expect(once.cells[featureId]).toMatchObject({
    origin: { runId: prior.runId },
    result: { status: "supported" },
    refusedAttempt: {
      runId: "capture-run",
      resultId: featureId,
      measuredAt: "2026-10-21T07:00:00.000Z",
      harnessOutcome: "capture-refused",
    },
  })
  // A refusal-only run records provenance; it is never promoted into the context's contributing runs.
  expect(once.contributingRunIds).not.toContain("capture-run")
  const projected = projectResults([prior, capture], ids, { currentProbeHash: suite.probeHash }, [])
  const published = publicResults(projected, new Map()).projection.contexts["term:kitty"]!.featureResults[featureId]!
  expect(published).toMatchObject({
    status: "supported",
    origin: { runId: prior.runId },
    refusedAttempt: {
      runId: "capture-run",
      resultId: featureId,
      measuredAt: "2026-10-21T07:00:00.000Z",
      harnessOutcome: "capture-refused",
    },
  })

  // A second refusal replaces the note; the cell itself is still the older decision.
  expect(select([prior, capture, geometry]).cells[featureId]).toMatchObject({
    origin: { runId: prior.runId },
    refusedAttempt: { runId: "geometry-run", harnessOutcome: "geometry-refused" },
  })

  // A valid contrary result replaces the cell and drops the note.
  const replaced = select([prior, capture, geometry, contrary]).cells[featureId]!
  expect(replaced.origin.runId).toBe("contrary-run")
  expect(replaced.result.status).toBe("unsupported")
  expect(replaced.refusedAttempt).toBeUndefined()
})

// Fails without the selected-results.ts keep. The writer test is recordExecutedProbe's IncompleteReplay path.
it("unfinished-calls keeps a decided cell of the same probe", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const results = todos()
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
  results[0] = {
    featureId,
    status: "probe-invalid",
    attempt: emittedAttempt,
    tests: [
      {
        id: "criterion",
        status: "probe-invalid",
        attempt: emittedAttempt,
        reason: "Incomplete: call log has unfinished asynchronous calls",
      },
    ],
    reason: "Incomplete: call log has unfinished asynchronous calls",
    harnessOutcome: "unfinished-calls",
  }
  const next = raw(results)
  const latest = parse({
    ...next,
    runId: "unfinished-run",
    measuredAt: "2026-10-21T07:00:00.000Z",
    rawReplies: {
      ...next.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const cell = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]
    ?.cells[featureId]
  expect(cell?.origin.runId).toBe(prior.runId)
  expect(cell?.result.status).toBe("supported")
})

it("a harness outcome is placed when the subject version changed", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const results = todos()
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
  results[0] = {
    featureId,
    status: "probe-todo",
    attempt: emittedAttempt,
    tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "Probe exceeded 30000ms" }],
    reason: "Probe exceeded 30000ms",
    harnessOutcome: "probe-exceeded",
  }
  const next = raw(results)
  const latest = parse({
    ...next,
    runId: "version-run",
    measuredAt: "2026-10-21T07:00:00.000Z",
    subject: { ...next.subject, version: "9.9.9" },
    rawReplies: {
      ...next.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const cell = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]
    ?.cells[featureId]
  expect(cell?.origin.runId).toBe(latest.runId)
  expect(cell?.result.harnessOutcome).toBe("probe-exceeded")
})

it("a harness outcome is placed when the probe hash changed", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const results = todos()
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
  results[0] = {
    featureId,
    status: "probe-todo",
    attempt: emittedAttempt,
    tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "Probe exceeded 30000ms" }],
    reason: "Probe exceeded 30000ms",
    harnessOutcome: "probe-exceeded",
  }
  const next = raw(results)
  const latest = parse({
    ...next,
    runId: "hash-run",
    measuredAt: "2026-10-21T07:00:00.000Z",
    rawReplies: {
      ...next.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  latest.probeHash = "other-probe-hash"
  const cell = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]
    ?.cells[featureId]
  expect(cell?.origin.runId).toBe(latest.runId)
  expect(cell?.result.harnessOutcome).toBe("probe-exceeded")
})

// 33587 (@cto e22aad2c, 10cbb094 option A): a could-not-measure row, in the shape its producers write it
// (attempt scope none: unified.ts grant refusal, helpers.ts recordCollectorSelection), never replaces a decided cell.
describe("could-not-measure never replaces a decided cell", () => {
  const featureId = ids[0]!
  const GRANT = "Required grant missing: no verified disposable-ownership receipt was presented"
  const NOT_SELECTED = "Not selected for this collection; no test was attempted."
  const later = (reason: string, selected: boolean) => {
    const startedAt = "2026-10-21T07:00:00.000Z"
    const results = todos()
    results[0] =
      reason === GRANT
        ? {
            featureId,
            status: "probe-todo",
            attempt: { scope: "none" },
            reason,
            rawReplyRef: featureId,
            tests: [
              { id: "prerequisite", status: "probe-todo", attempt: { scope: "none" }, reason, rawReplyRef: featureId },
            ],
          }
        : { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason }
    // A neighbouring row the run did measure, so the run is a real later attempt, not an empty one.
    results[4] = {
      featureId: ids[4]!,
      status: "probe-todo",
      attempt: { scope: "probe", startedAt },
      tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "No reply" }],
      reason: "No reply",
    }
    const value = raw(results)
    const selection = selected ? [featureId, ids[4]!] : [ids[4]!]
    return parse({
      ...value,
      runId: `later-${selected ? "selected" : "unselected"}`,
      measuredAt: startedAt,
      rawReplies: {
        ...value.rawReplies,
        ...(reason === GRANT && { [featureId]: JSON.stringify({ writes: [], queries: [], events: [] }) }),
        "collector.selection": JSON.stringify({ ids: selection }),
        "collector.collectionAttempt": JSON.stringify({ ids: selection, startedAt, result: "completed" }),
      },
    })
  }
  it.each([
    ["grant missing, row selected", GRANT, true],
    ["not selected", NOT_SELECTED, false],
  ] as const)("%s: the decided cell and its source run stand", (_label, reason, selected) => {
    const prior = supportedBaseline()
    const latest = later(reason, selected)
    const context = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts[
      "term:kitty"
    ]
    const cell = context?.cells[featureId]
    expect(cell?.origin.runId).toBe(prior.runId)
    expect(cell?.result.status).toBe("supported")
    expect(cell?.run.measuredAt).toBe(prior.measuredAt)
    // The later run still counts as an attempt, and its emitted row is placed.
    expect(context?.attempts.map((entry) => entry.runId)).toContain(latest.runId)
    expect(context?.cells[ids[4]!]?.origin.runId).toBe(latest.runId)
  })
})

it("an open cell takes a newer harness outcome", () => {
  const featureId = ids[0]!
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T05:00:00.000Z" }
  const priorResults = todos()
  priorResults[0] = {
    featureId,
    status: "probe-todo",
    attempt: emittedAttempt,
    tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "not started" }],
    reason: "not started",
  }
  const priorDraft = raw(priorResults)
  const prior = parse({
    ...priorDraft,
    runId: "open-run",
    rawReplies: {
      ...priorDraft.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T05:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const nextResults = todos()
  nextResults[0] = {
    featureId,
    status: "probe-todo",
    attempt: { scope: "probe", startedAt: "2026-10-21T07:00:00.000Z" },
    tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: "Probe exceeded 30000ms" }],
    reason: "Probe exceeded 30000ms",
    harnessOutcome: "probe-exceeded",
  }
  const next = raw(nextResults)
  const latest = parse({
    ...next,
    runId: "later-open",
    measuredAt: "2026-10-21T07:00:00.000Z",
    rawReplies: {
      ...next.rawReplies,
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const cell = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]
    ?.cells[featureId]
  expect(cell?.origin.runId).toBe(latest.runId)
  expect(cell?.result.harnessOutcome).toBe("probe-exceeded")
})

it("a newer unsupported result replaces a decided cell", () => {
  const prior = supportedBaseline()
  const featureId = ids[0]!
  const results = todos()
  const emittedAttempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
  results[0] = {
    featureId,
    status: "unsupported",
    assertionType: "query_reply",
    rawReplyRef: featureId,
    attempt: emittedAttempt,
    tests: [
      {
        id: "criterion",
        status: "unsupported",
        attempt: emittedAttempt,
        assertionRefs: [0],
        rawReplyRef: featureId,
      },
    ],
  }
  const next = raw(results)
  const latest = parse({
    ...next,
    assertions: [
      {
        featureId,
        kind: "negative",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        expected: "ACK",
        observed: "NAK",
      },
    ],
    runId: "real-change",
    measuredAt: "2026-10-21T07:00:00.000Z",
    rawReplies: {
      ...next.rawReplies,
      [featureId]: "NAK",
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({
        ids: [featureId],
        startedAt: "2026-10-21T07:00:00.000Z",
        result: "completed",
      }),
    },
  })
  const cell = projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]
    ?.cells[featureId]
  expect(cell?.origin.runId).toBe(latest.runId)
  expect(cell?.result.status).toBe("unsupported")
})

it("the parser refuses an unknown harness outcome", () => {
  const next = raw(todos())
  const feature = next.results[0]
  expect(feature).toBeDefined()
  expect(() =>
    parse({
      ...next,
      results: [{ ...feature!, harnessOutcome: "not-a-real-outcome" }],
    }),
  ).toThrow(/harness outcome/)
})

// @failure A same-version refusal under another suite hides the older decision entirely, or shows it as the current
//   grade; repeated refusals lose or move it; a version change, a real result or a same-suite keep shows one; or the
//   history reaches a status, total or rollup (34691, @cto history-reframe-scope-1754).
// @level l1
// @consumer projectResults priorDecisionOf -> aggregateCurrentResults; publicResults publishes neither the open cell nor
//   its history (#37341 Q4, D3).
describe("a cross-suite refusal keeps the older decision only as dated history (34691)", () => {
  const featureId = ids[0]!
  const newer: ProbeSuiteManifest & { schemaVersion: 4 } = {
    ...suite,
    probeHash: "newer-suite",
    sourceRevision: "2".repeat(40),
  }
  const suites = new Map([
    [suite.probeHash, suite],
    [newer.probeHash, newer],
  ])
  const row = (at: string, extra: Partial<ProbeResult>): ProbeResult => {
    const emitted = { scope: "probe" as const, startedAt: at }
    return {
      featureId,
      status: "probe-todo",
      attempt: emitted,
      tests: [{ id: "criterion", status: "probe-todo", attempt: emitted, reason: "refused" }],
      reason: "refused",
      ...extra,
    } as ProbeResult
  }
  const attemptRun = (
    runId: string,
    at: string,
    result: ProbeResult,
    opts: { manifest?: typeof suite; version?: string; extra?: object } = {},
  ) => {
    const results = todos()
    results[0] = result
    const value = raw(results, opts.manifest ?? newer)
    return parseRun(
      "fixture.json",
      JSON.stringify({
        ...value,
        runId,
        measuredAt: at,
        subject: { ...value.subject, version: opts.version ?? value.subject.version },
        ...opts.extra,
        rawReplies: {
          ...value.rawReplies,
          "collector.selection": JSON.stringify({ ids: [featureId] }),
          "collector.collectionAttempt": JSON.stringify({ ids: [featureId], startedAt: at, result: "completed" }),
          ...(opts.extra as { rawReplies?: Record<string, string> } | undefined)?.rawReplies,
        },
      }),
      ids,
      suites,
    )
  }
  const refusal = (runId: string, at: string, opts: { manifest?: typeof suite; version?: string } = {}) =>
    attemptRun(runId, at, row(at, { harnessOutcome: "capture-refused" }), opts)
  const project = (runs: ReturnType<typeof parse>[], reopened: Parameters<typeof projectResults>[2]["reopened"] = []) =>
    projectResults(runs, ids, { currentProbeHash: newer.probeHash, reopened }, [])
  const cellOf = (runs: ReturnType<typeof parse>[]) => project(runs).contexts["term:kitty"]!.cells[featureId]!

  it("keeps the newest refusal current and open, with the older decision as dated, suite-attributed history", () => {
    const prior = supportedBaseline()
    const first = refusal("refusal-run", "2026-10-21T07:00:00.000Z")
    const projection = project([prior, first])
    const cell = projection.contexts["term:kitty"]!.cells[featureId]!
    // B1: the current cell is the refusal, its result and computed status the refusal's own; no older result underneath.
    expect(cell.origin.runId).toBe("refusal-run")
    expect(cell.result.status).toBe("probe-todo")
    expect(cell.featureResult?.status).toBe("probe-todo")
    expect(cell.refusedAttempt).toBeUndefined()
    expect(cell.priorDecision).toEqual({
      runId: prior.runId,
      resultId: featureId,
      status: "supported",
      version: "0.46.2",
      suiteId: prior.suiteId,
      measuredAt: prior.measuredAt,
    })
    // #37341 Q4, D3: the refused cell is undecided, so the public projection carries neither it nor its history.
    const publishedContext = publicResults(projection, new Map()).projection.contexts["term:kitty"]!
    const published = publishedContext.featureResults
    expect(published[featureId]).toBeUndefined()
    // B5: history reaches no total; the rollup counts the cell open, and every other output equals the marker-free one.
    const rollup = aggregateCurrentResults(rollupInputs("term:kitty", publishedContext), ids)
    expect(rollup.idsByState.supported).not.toContain(featureId)
    expect(rollup.idsByState["probe-todo"]).toContain(featureId)
    expect(rollup.supported).toBe(3)
    const context = projection.contexts["term:kitty"]!
    const { priorDecision: _dropped, ...bare } = context.cells[featureId]!
    const stripped = {
      ...projection,
      contexts: {
        ...projection.contexts,
        "term:kitty": { ...context, cells: { ...context.cells, [featureId]: bare } },
      },
    }
    const without = publicResults(stripped, new Map()).projection
    const withMarker = publicResults(projection, new Map()).projection
    // D3: the marker reaches no public field at all: no refusal summary, no earlier-result line.
    expect(withMarker.contexts).toEqual(without.contexts)
    expect(withMarker.contexts["term:kitty"]).not.toHaveProperty("refusals")
    expect(JSON.stringify(withMarker)).not.toContain("priorDecision")
    expect(withMarker.versions).toEqual(without.versions)
  })

  it("keeps one history across repeated refusals, under either suite", () => {
    const prior = supportedBaseline()
    const runs = [
      prior,
      refusal("refusal-run", "2026-10-21T07:00:00.000Z"),
      refusal("again-run", "2026-10-21T08:00:00.000Z"),
      refusal("third-run", "2026-10-21T09:00:00.000Z", { manifest: suite }),
    ]
    const cell = cellOf(runs)
    expect(cell.origin.runId).toBe("third-run")
    expect(cell.priorDecision).toMatchObject({ runId: prior.runId, status: "supported" })
  })

  it("records none for a version change, a real replacement or a same-suite keep", () => {
    const prior = supportedBaseline()
    // A version change: the row stays as it is today.
    const upgraded = cellOf([prior, refusal("upgrade-run", "2026-10-21T07:00:00.000Z", { version: "9.9.9" })])
    expect(upgraded.origin.runId).toBe("upgrade-run")
    expect(upgraded.priorDecision).toBeUndefined()
    // A real contrary result replaces the refusal and drops the history.
    const at = "2026-10-21T09:00:00.000Z"
    const contrary = attemptRun(
      "contrary-run",
      at,
      row(at, {
        status: "unsupported",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        reason: undefined,
        tests: [
          {
            id: "criterion",
            status: "unsupported",
            attempt: { scope: "probe", startedAt: at },
            assertionRefs: [0],
            rawReplyRef: featureId,
          },
        ],
      }),
      {
        extra: {
          rawReplies: { [featureId]: "NAK" },
          assertions: [
            {
              featureId,
              kind: "negative",
              assertionType: "query_reply",
              rawReplyRef: featureId,
              expected: "ACK",
              observed: "NAK",
            },
          ],
        },
      },
    )
    const replaced = cellOf([prior, refusal("refusal-run", "2026-10-21T07:00:00.000Z"), contrary])
    expect(replaced.origin.runId).toBe("contrary-run")
    expect(replaced.result.status).toBe("unsupported")
    expect(replaced.priorDecision).toBeUndefined()
    // A same-suite refusal keeps the decided cell with its existing marker, never a history.
    const kept = cellOf([prior, refusal("same-suite-run", "2026-10-21T07:00:00.000Z", { manifest: suite })])
    expect(kept.origin.runId).toBe(prior.runId)
    expect(kept.refusedAttempt).toMatchObject({ runId: "same-suite-run" })
    expect(kept.priorDecision).toBeUndefined()
  })

  it("qualifies a history whose grade a reopened row withdrew, and never shows it as a valid decision", () => {
    const prior = supportedBaseline()
    const first = refusal("refusal-run", "2026-10-21T07:00:00.000Z")
    const reopened = [
      {
        kind: "term" as const,
        id: "kitty",
        os: "macos",
        featureId,
        graded: "supported" as const,
        reason: "The criterion was wrong; the grade waits for a re-measurement.",
        reopenedOn: "2026-10-22",
        ruling: "fixture",
        evidence: "fixture",
        exit: { kind: "remeasured" as const, suiteIds: [prior.suiteId] },
        witnesses: [{ runId: prior.runId, assertionIndex: 0 }],
      },
    ] satisfies ReopenedCell[]
    const projection = project([prior, first], reopened)
    const cell = projection.contexts["term:kitty"]!.cells[featureId]!
    expect(cell.featureResult?.status).toBe("probe-todo")
    expect(cell.reopened).toBeUndefined()
    expect(cell.priorDecision).toMatchObject({
      status: "supported",
      reopened: { reopenedOn: "2026-10-22", reason: "The criterion was wrong; the grade waits for a re-measurement." },
    })
    // #37341 Q4, D3: the open cell, its withdrawn history and the reopen reason reach no public page.
    const published = publicResults(projection, new Map()).projection
    expect(published.contexts["term:kitty"]!.featureResults[featureId]).toBeUndefined()
    expect(JSON.stringify(published)).not.toContain("The criterion was wrong")
  })
})

// @failure A cell the site serves as decided is downgraded by an outcome that names our own instrument's limit (no input
//   route, or a probe overrun filled by slow captures), or such an outcome holds a cell whose own probe changed (#39690,
//   @cto a6e0df03, f3daf139, 849f851b).
// @level l1
describe("#39690 an instrument-limit outcome holds the prior decided cell only while its own probe is unchanged", () => {
  const featureId = ids[0]!
  const digests = (own: string, closure = own) => ({
    // Retained v2 inputs exercise historical holds; new producers write v3.
    [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 2, digests: { [featureId]: { own, closure } } }),
  })
  const limitRun = (
    result: Partial<ProbeResult>,
    extraReplies: Record<string, string>,
    probeHash = "other-probe-hash",
  ) => {
    const results = todos()
    const attempt = { scope: "probe" as const, startedAt: "2026-10-21T07:00:00.000Z" }
    results[0] = {
      featureId,
      status: "probe-todo",
      attempt,
      tests: [{ id: "criterion", status: "probe-todo", attempt: { scope: "none" }, reason: result.reason ?? "" }],
      ...result,
    } as ProbeResult
    const next = raw(results)
    const latest = parse({
      ...next,
      runId: "limit-run",
      measuredAt: "2026-10-21T07:00:00.000Z",
      rawReplies: {
        ...next.rawReplies,
        ...extraReplies,
        "collector.selection": JSON.stringify({ ids: [featureId] }),
        "collector.collectionAttempt": JSON.stringify({
          ids: [featureId],
          startedAt: "2026-10-21T07:00:00.000Z",
          result: "completed",
        }),
      },
    })
    latest.probeHash = probeHash
    return latest
  }
  const baselineWith = (replies: Record<string, string>) => {
    const prior = supportedBaseline()
    return { ...prior, rawReplies: { ...prior.rawReplies, ...replies } }
  }
  const cellOf = (prior: ReturnType<typeof supportedBaseline>, latest: ReturnType<typeof supportedBaseline>) =>
    projectResults([prior, latest], ids, { currentProbeHash: suite.probeHash }, []).contexts["term:kitty"]?.cells[
      featureId
    ]
  const overrun = { reason: "Probe exceeded 45000ms after 24 captures", harnessOutcome: "probe-exceeded" as const }
  const noRoute = { reason: NO_INPUT_ROUTE, hostGap: "no-owned-input-route" as const }
  const timing = (captures: number, medianGapMs: number) => ({
    [ROW_TIMING_KEY]: rowTimingReply(new Map([[featureId, { wallMs: 45_000, captures, medianGapMs, lastAtMs: 0 }]])),
  })

  it("no input route holds the decided cell across a moved suite and names the limit publicly", () => {
    const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
    const latest = limitRun(noRoute, digests("aaaaaaaaaaaaaaaa"))
    const cell = cellOf(prior, latest)
    expect(cell?.origin.runId).toBe(prior.runId)
    expect(cell?.result.status).toBe("supported")
    expect(cell?.refusedAttempt).toMatchObject({
      runId: "limit-run",
      hostGap: "no-owned-input-route",
    })
    expect(cell?.refusedAttempt?.harnessOutcome).toBeUndefined()
  })

  it("a capture-bound overrun holds; one whose captures stopped short, or with no timing record, is a real result", () => {
    const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
    const held = cellOf(prior, limitRun(overrun, { ...digests("aaaaaaaaaaaaaaaa"), ...timing(24, 1850) }))
    expect(held?.origin.runId).toBe(prior.runId)
    expect(held?.refusedAttempt?.hostGap).toBe("capture-window")
    // 24 x 1600 = 38.4 s is under 90% of 45 s: the captures do not account for the wall.
    const short = cellOf(prior, limitRun(overrun, { ...digests("aaaaaaaaaaaaaaaa"), ...timing(24, 1600) }))
    expect(short?.origin.runId).toBe("limit-run")
    expect(short?.result.harnessOutcome).toBe("probe-exceeded")
    const untimed = cellOf(prior, limitRun(overrun, digests("aaaaaaaaaaaaaaaa")))
    expect(untimed?.origin.runId).toBe("limit-run")
  })

  it("a cell whose own probe changed reads unmeasured, and so does a run without digests", () => {
    const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
    const changed = cellOf(prior, limitRun(noRoute, digests("bbbbbbbbbbbbbbbb")))
    expect(changed?.origin.runId).toBe("limit-run")
    expect(changed?.result.status).toBe("probe-todo")
    expect(changed?.refusedAttempt).toBeUndefined()
    const undigested = cellOf(supportedBaseline(), limitRun(noRoute, digests("aaaaaaaaaaaaaaaa")))
    expect(undigested?.origin.runId).toBe("limit-run")
  })

  it("refuses a present but malformed harness record by name instead of reading it as empty", () => {
    const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
    expect(() => {
      const latest = limitRun(noRoute, { [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 4, digests: {} }) })
      return cellOf(prior, latest)
    }).toThrow(/collector\.probeDigests: has v 4, this reader reads v 1, 2, 3/)
  })

  it("holds on the own-definition digest and lists a hold whose shared helpers changed (@cto 997e1fcc)", () => {
    const prior = baselineWith(digests("aaaaaaaaaaaaaaaa", "cccccccccccccccc"))
    const lines: string[] = []
    const latest = limitRun(noRoute, digests("aaaaaaaaaaaaaaaa", "dddddddddddddddd"))
    const cell = projectResults(
      [prior, latest],
      ids,
      { currentProbeHash: suite.probeHash, log: (l) => lines.push(l) },
      [],
    ).contexts["term:kitty"]?.cells[featureId]
    expect(cell?.origin.runId).toBe(prior.runId)
    expect(lines.filter((l) => l.startsWith("held across helper change"))).toEqual([
      `held across helper change kitty ${featureId} closure cccccccccccccccc at ${prior.sourceRevision} -> dddddddddddddddd at ${latest.sourceRevision}`,
    ])
    // A native graph is a different closure algorithm, not proof that a shared helper changed.
    const native = limitRun(noRoute, {
      [PROBE_DIGESTS_KEY]: probeDigestsReply(
        new Map([
          [
            featureId,
            {
              own: "aaaaaaaaaaaaaaaa",
              closure: "d".repeat(64),
              closureVersion: 2,
              execution: "e".repeat(64),
            },
          ],
        ]),
      ),
    })
    lines.length = 0
    const held = projectResults(
      [prior, native],
      ids,
      { currentProbeHash: suite.probeHash, log: (l) => lines.push(l) },
      [],
    ).contexts["term:kitty"]?.cells[featureId]
    expect(held?.origin.runId).toBe(prior.runId)
    expect(lines.filter((l) => l.startsWith("held across helper change"))).toEqual([])
    expect(lines.filter((l) => l.startsWith("held with unknown helper comparison"))).toEqual([
      `held with unknown helper comparison kitty ${featureId} closure algorithm 1 -> 2`,
    ])
    // A v1 record (closure only) carries no own digest: it holds nothing.
    const v1 = { [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 1, digests: { [featureId]: "aaaaaaaaaaaaaaaa" } }) }
    expect(cellOf(baselineWith(v1), limitRun(noRoute, v1))?.origin.runId).toBe("limit-run")
  })

  // #45070 (@cto d54497f6): every typed host refusal carries the last decided verdict; the sentence alone never
  // does, and neither does a probe-invalid or a criterion change.
  describe("#45070 a typed host gap keeps the last decided verdict", () => {
    const codes = [
      "no-owned-input-route",
      "pointer-not-qualified",
      "no-clipboard-fixture",
      "no-notification-observer",
      "capture-window",
    ] as const

    it.each(codes)("%s carries and names both runs", (code) => {
      const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
      const latest = limitRun({ reason: `refused: ${code}`, hostGap: code }, digests("aaaaaaaaaaaaaaaa"))
      const cell = cellOf(prior, latest)
      expect(cell?.origin.runId).toBe(prior.runId)
      expect(cell?.result.status).toBe("supported")
      expect(cell?.refusedAttempt).toMatchObject({ runId: "limit-run", resultId: featureId, hostGap: code })
      expect(cell?.refusedAttempt?.harnessOutcome).toBeUndefined()
    })

    it("the same refusal sentence with no typed code withdraws the decided verdict", () => {
      const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
      const cell = cellOf(prior, limitRun({ reason: NO_INPUT_ROUTE }, digests("aaaaaaaaaaaaaaaa")))
      expect(cell?.origin.runId).toBe("limit-run")
      expect(cell?.refusedAttempt).toBeUndefined()
    })

    it("a probe-invalid outcome withdraws even when it also names a host gap", () => {
      const prior = baselineWith(digests("aaaaaaaaaaaaaaaa"))
      const cell = cellOf(
        prior,
        limitRun(
          {
            status: "probe-invalid",
            reason: "fixture broke",
            hostGap: "no-clipboard-fixture",
            tests: [
              {
                id: "criterion",
                status: "probe-invalid",
                attempt: { scope: "probe", startedAt: "2026-10-21T07:00:00.000Z" },
                reason: "fixture broke",
              },
            ],
          },
          digests("aaaaaaaaaaaaaaaa"),
        ),
      )
      expect(cell?.origin.runId).toBe("limit-run")
      expect(cell?.refusedAttempt).toBeUndefined()
    })
  })
})
