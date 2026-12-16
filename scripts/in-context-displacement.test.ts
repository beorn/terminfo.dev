/**
 * @failure A newer open attempt erases an older decided result measured with the same test, or a changed test no
 * longer withdraws it (#45464, @cpo/term b8cdd3cc, @cto e5d7caad).
 * @level l2
 * @consumer Current result selector, site build
 * @testonly none
 * @reach fs-read vendor/terminfo.dev/test-fixtures/probes-apps/**
 */
import { describe, expect, it } from "vitest"
import { parseRun, type ProbeSuiteManifest } from "@terminfo/run-parser"
import { initializeRunDraft, type ProbeResult } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { projectResults } from "../docs/data/selected-results.ts"

const ids = ["capability.0", "capability.1"]
type Suite = ProbeSuiteManifest & { schemaVersion: 4 }
const suite = (hash: string, revision: string, criterion: string): Suite => ({
  schemaVersion: 4,
  probeHash: hash,
  sourceRevision: revision,
  generatedAt: "2026-10-21T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds: ids,
  probes: { term: [], lib: [], mux: [] },
  catalogEntrySha256: Object.fromEntries(ids.map((id) => [id, `${criterion}:${id}`])),
})
const SAME = suite("suite-a", "a".repeat(40), "criterion-1")
const suites = new Map<string, Suite>([[SAME.probeHash, SAME]])
/** The two rows' module-graph closures: `capability.0` and its helpers, then the untouched sibling row. */
const digests = (closures: { own: string; sibling: string }) =>
  JSON.stringify({
    v: 3,
    digests: {
      [ids[0]!]: { own: "0".repeat(16), closure: closures.own, execution: "e".repeat(64) },
      [ids[1]!]: { own: "1".repeat(16), closure: closures.sibling, execution: "e".repeat(64) },
    },
  })
const SAME_CLOSURE = { own: "c".repeat(64), sibling: "d".repeat(64) }
const run = (
  name: string,
  status: ProbeResult["status"],
  hour: number,
  target: Suite,
  withFeature = true,
  closures: { own: string; sibling: string } | null = SAME_CLOSURE,
) => {
  suites.set(target.probeHash, target)
  const draft = initializeRunDraft({
    runId: name,
    sourceRevision: target.sourceRevision!,
    manifest: target,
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
  const startedAt = `2026-10-21T${String(hour).padStart(2, "0")}:00:00.000Z`
  draft.measuredAt = startedAt
  draft.origin = { kind: "collector" }
  draft.rawReplies = {
    [ids[0]!]: "ACK",
    ...(closures && { "collector.probeDigests": digests(closures) }),
    "collector.selection": JSON.stringify({ ids: withFeature ? ids : [ids[1]!] }),
    "collector.collectionAttempt": JSON.stringify({
      ids: withFeature ? ids : [ids[1]!],
      startedAt,
      result: "completed",
    }),
  }
  const attempt = { scope: "probe" as const, startedAt }
  draft.results = ids.map((featureId) => {
    if (featureId !== ids[0]) return { featureId, status: "probe-todo", attempt, tests: [], reason: "fixture" }
    if (!withFeature)
      return {
        featureId,
        status: "probe-todo",
        attempt: { scope: "none" },
        tests: [],
        reason: "Not selected for this collection",
      }
    return {
      featureId,
      status,
      attempt,
      assertionType: "query_reply" as const,
      rawReplyRef: featureId,
      tests: [{ id: "criterion", status, attempt, assertionRefs: [0], reason: `fixture ${status}` }],
      reason: `fixture ${status}`,
    }
  }) as ProbeResult[]
  draft.assertions = [
    {
      featureId: ids[0]!,
      kind: status === "supported" ? ("positive" as const) : ("negative" as const),
      assertionType: "query_reply" as const,
      rawReplyRef: ids[0]!,
      expected: "ACK",
      observed: status === "supported" ? "ACK" : "NO",
    },
  ]
  return parseRun(
    "fixture.json",
    JSON.stringify(finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])),
    ids,
    suites,
  )
}
const entryHashes = (suiteId: string) => suites.get(suiteId)?.catalogEntrySha256
const composed = (runs: ReturnType<typeof run>[]) => {
  const projection = projectResults(runs, ids, { currentProbeHash: SAME.probeHash, entryHashes }, [])
  const context = Object.values(projection.contexts)[0]!
  const cell = context.cells[ids[0]!]!
  return { status: cell.featureResult?.status ?? cell.result.status, cell, context }
}

describe("one context: an older decided result against a newer attempt", () => {
  const older = () => run("older-decided", "supported", 5, SAME)

  it("keeps the older result when the newer attempt is To do and the test is the same", () => {
    expect(composed([older(), run("newer-todo", "probe-todo", 6, SAME)]).status).toBe("supported")
  })

  it("displaces the older result when the newer attempt is probe-invalid and the test is the same", () => {
    expect(composed([older(), run("newer-invalid", "probe-invalid", 6, SAME)]).status).not.toBe("supported")
  })

  it("withdraws the older result when the newer attempt ran a changed criterion", () => {
    const changed = suite("suite-b", "a".repeat(40), "criterion-2")
    expect(composed([older(), run("newer-changed-todo", "probe-todo", 6, changed)]).status).not.toBe("supported")
  })

  it("withdraws the older result when only a helper module of this test's closure changed", () => {
    const changed = suite("suite-c", "b".repeat(40), "criterion-1")
    const changedClosure = { own: "f".repeat(64), sibling: SAME_CLOSURE.sibling }
    expect(composed([older(), run("newer-code-todo", "probe-todo", 6, changed, true, changedClosure)]).status).not.toBe(
      "supported",
    )
  })

  it("keeps the older result when another test in the suite changed but this test did not", () => {
    const otherRowChanged = suite("suite-d", "a".repeat(40), "criterion-1")
    otherRowChanged.catalogEntrySha256![ids[1]!] = "other-criterion:capability.1"
    expect(composed([older(), run("newer-other-row-todo", "probe-todo", 6, otherRowChanged)]).status).toBe("supported")
  })

  it("withdraws the older result when the newer run records no closure to compare", () => {
    const changed = suite("suite-e", "b".repeat(40), "criterion-1")
    expect(composed([older(), run("newer-code-no-digest", "probe-todo", 6, changed, true, null)]).status).not.toBe(
      "supported",
    )
  })

  it("keeps the older result when no later attempt tried the changed row", () => {
    expect(composed([older(), run("newer-silent", "probe-todo", 6, SAME, false)]).status).toBe("supported")
  })
})
