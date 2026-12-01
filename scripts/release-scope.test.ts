/**
 * @failure Release 1 pages would read as measuring the whole catalog, so an unmeasured feature looks like a pass.
 * @failure Vocabulary refactoring changes published corpus verdicts, evidence origins or immutable stored bytes.
 * @level l2
 * @consumer terminfo.dev front page and every terminal page
 * @reach fs-walk vendor/terminfo.dev/docs/** vendor/terminfo.dev/scripts/**
 * @source-grep the VitePress pages and the probes.data.ts loader are wired by text, and the browser-bundled release-scope
 *   helper must import no node:fs; only a full site build exercises either at runtime
 * @reach fs-walk vendor/terminfo.dev/docs/** vendor/terminfo.dev/scripts/**
 * @reach fs-read vendor/terminfo.dev/content/artifacts/**
 * @testonly none
 */
import { readFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync, symlinkSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { loadFeatures, type FeatureCatalog, type Slice } from "@terminfo/catalog"
import { ENVIRONMENT_GROUP_IDS, scoredFeatureIds, type ProbeResult, type ProbeStatus } from "@terminfo/probe-defs"
import { loadStoredRuns } from "../packages/admin/corpus-placement.ts"
import { loadCategories, orderedCategoryIds } from "../docs/data/categories.ts"
import {
  aggregateCurrentResults,
  classifyResultMethod,
  completenessTierOf,
  computeFeatureResults,
  isStaleRelation,
  rankOpenProbes,
  rollupTerminalStatuses,
  staleCaption,
} from "../docs/data/release-scope.ts"
import { generateApi } from "./generate-api.ts"
import { loadCurrentResults } from "../docs/data/current-results.ts"

const root = join(import.meta.dirname, "..")

const contentDir = join(root, "content")
const catalog = loadFeatures(contentDir)
const categories = loadCategories(contentDir)

// The old report considered only probes above a minimum and could discard a weaker disagreement.
// Gate 1 instead excludes source and compares every valid decided probe, independent of strength.
describe("feature results", () => {
  it.each([
    {
      name: "source cannot decide",
      probes: [{ probeId: "source", method: "source", status: "supported" }],
      status: "probe-todo",
      strength: null,
      probeId: null,
    },
    {
      name: "weaker disagreement conflicts",
      probes: [
        { probeId: "internal", method: "internal", status: "unsupported" },
        { probeId: "visual", method: "visual", status: "supported" },
      ],
      status: "probe-conflict",
      strength: null,
      probeId: null,
    },
    {
      name: "decided beats untestable",
      probes: [
        { probeId: "output", method: "output", status: "untestable" },
        { probeId: "internal", method: "internal", status: "supported" },
      ],
      status: "supported",
      strength: 2,
      probeId: "internal",
    },
    {
      name: "invalid beats todo",
      probes: [
        { probeId: "output", method: "output", status: "probe-todo" },
        { probeId: "visual", method: "visual", status: "probe-invalid" },
      ],
      status: "probe-invalid",
      strength: null,
      probeId: "visual",
    },
    {
      name: "todo beats untestable",
      probes: [
        { probeId: "output", method: "output", status: "probe-todo" },
        { probeId: "visual", method: "visual", status: "untestable" },
      ],
      status: "probe-todo",
      strength: null,
      probeId: "output",
    },
    {
      name: "all untestable",
      probes: [
        { probeId: "output", method: "output", status: "untestable" },
        { probeId: "visual", method: "visual", status: "untestable" },
      ],
      status: "untestable",
      strength: null,
      probeId: "output",
    },
    {
      // #39295 (@cto 151d2fce c): a probe whose own evidence contradicts itself is a decided
      // conflict at the feature, never Untestable because no probe "decided".
      name: "a conflict inside one run reaches the feature",
      probes: [{ probeId: "visual", method: "visual", status: "probe-conflict" }],
      status: "probe-conflict",
      strength: null,
      probeId: null,
    },
    {
      name: "a conflict inside one run outranks an agreeing sibling",
      probes: [
        { probeId: "internal", method: "internal", status: "supported" },
        { probeId: "visual", method: "visual", status: "probe-conflict" },
      ],
      status: "probe-conflict",
      strength: null,
      probeId: null,
    },
  ] as const)("$name", ({ probes, status, strength, probeId }) => {
    const result = computeFeatureResults(
      probes.map((probe) => ({ ...probe, featureId: "sgr.bold" })),
      ["sgr.bold"],
    )["sgr.bold"]
    expect(result).toMatchObject({ featureId: "sgr.bold", status, strength, probeId })
    // Probes that conflict inside themselves come first, then the decided siblings they contradict.
    const expectedConflictProbes = [
      ...probes.filter((probe) => probe.status === "probe-conflict").map((probe) => probe.probeId),
      ...probes
        .filter((probe) => probe.status === "supported" || probe.status === "unsupported")
        .map((probe) => probe.probeId),
    ]
    expect(result?.conflictingProbes).toEqual(status === "probe-conflict" ? expectedConflictProbes : [])
  })

  it("uses the strongest agreeing decided probe and keeps conflicts open at tier 2", () => {
    const result = computeFeatureResults(
      [
        { featureId: "sgr.bold", probeId: "output", method: "output", status: "supported" },
        { featureId: "sgr.bold", probeId: "visual", method: "visual", status: "supported" },
      ],
      ["sgr.bold"],
    )
    expect(result["sgr.bold"]).toMatchObject({ status: "supported", strength: 4 })
    const rollup = rollupTerminalStatuses({ "sgr.bold": "probe-conflict", "sgr.italic": "supported" })
    expect(rollup).toMatchObject({
      counts: { "probe-conflict": 1 },
      completenessTier: 2,
      positions: 2,
      decided: 1,
      open: 1,
      supportedPct: 50,
    })
    expect(rollup.families.sgr).toMatchObject({ open: 1, decided: 1 })
  })

  // @cto 91ec1211: an unavailable read method is open, not a reviewed "cannot be tested". The row a migrated
  // site now writes must project into the open bucket, never into the decided one.
  it("projects a read-method gap as an open row", () => {
    const featureId = "extensions.osc0-icon-title"
    const projected = computeFeatureResults(
      [{ featureId, probeId: `${featureId}:unobserved`, method: null, status: "probe-todo" }],
      [featureId],
    )[featureId]
    expect(projected).toMatchObject({ status: "probe-todo", strength: null })
    const rollup = rollupTerminalStatuses({ [featureId]: projected!.status })
    expect(rollup).toMatchObject({ counts: { "probe-todo": 1 }, open: 1, decided: 0 })
    expect(rollup.counts.untestable ?? 0).toBe(0)
  })
})

// CTO ruling 2026-11-03: the retired projection was the last production reader; keep slice behaviour
// with the cohort contract instead of retaining an unused package API (#31824).
function slice(features: FeatureCatalog, categories: Readonly<Record<string, { slice: Slice }>>, id: string): Slice {
  const feature = features[id]
  if (!feature) throw new Error(`slice(): no feature "${id}" in the catalog`)
  if (feature.tier1 !== undefined) return "tier1"
  const key = id.split(".")[0] ?? ""
  const category = categories[key]
  if (!category) throw new Error(`slice(): feature "${id}" has prefix "${key}", which is not a category`)
  return category.slice
}

// CTO ruling 2026-10-23: retain these accepted contracts at their only caller, this test boundary.
/** The category facts a cohort's order needs: its slice label and its site order. */
export interface CohortCategoryMeta {
  slice: Slice
  order: number
}

/**
 * A cohort in its published order: every catalog row whose CATEGORY slice is one of `slices`, category
 * by category in the category catalog's own `order`, each category's ids ascending. That is the ONE
 * category order the site prints, so the cohort cannot disagree with the category blocks beside it.
 * A cohort that keeps every row of its slices leaves `excludingTier1` off; a cohort that is the tier
 * it ADDS asks for the exclusion and drops exactly the rows the catalog labels tier 1.
 */
export function cohortIds(
  catalog: FeatureCatalog,
  categories: Readonly<Record<string, CohortCategoryMeta>>,
  slices: readonly Slice[],
  options: { readonly excludingTier1: boolean },
): string[] {
  const wanted = new Set<string>(slices)
  // Refuse a slice no category carries BEFORE walking ids: a set of slices is a request, and a
  // mistyped or retired one must be named rather than dropped while the rest quietly answers.
  const carried = new Set(Object.values(categories).map((category) => category.slice))
  const unknown = [...wanted].filter((name) => !carried.has(name))
  if (unknown.length > 0) {
    throw new Error(
      `cohort asks for slice ${unknown.join(", ")}, which no category carries; carried slices: ${[...carried].sort().join(", ")}`,
    )
  }
  if (wanted.size === 0) throw new Error("cohort asks for no slices; name at least one")
  const selected = orderedCategoryIds(categories).filter((id) => {
    const sliceName = categories[id]?.slice
    return sliceName !== undefined && wanted.has(sliceName)
  })
  const ids: string[] = []
  let droppedTier1 = 0
  for (const key of selected) {
    const prefix = `${key}.`
    for (const id of Object.keys(catalog)
      .filter((id) => id.startsWith(prefix))
      .sort()) {
      // A cohort that measures a release's additions drops the rows already measured by tier 1.
      // The exclusion is data, never a per-cohort branch in a reader.
      if (options.excludingTier1 && slice(catalog, categories, id) === "tier1") {
        droppedTier1 += 1
        continue
      }
      ids.push(id)
    }
  }
  if (ids.length === 0) {
    throw new Error(
      droppedTier1 > 0
        ? `cohort is empty: every row of slices ${slices.join(", ")} is already tier 1, so the exclusion leaves nothing`
        : `cohort is empty: the categories for slices ${slices.join(", ")} carry no rows`,
    )
  }
  return ids
}

/**
 * The D3 verdict ladder (@chief 2026-10-07, from the operator's 20:04Z "let's make pass mean a %"):
 * a terminal PASSES when at least 90% of the INCLUDED capabilities read decisive (47 of 52),
 * "with gaps" from 70%, "fail" below — the fraction is always printed beside the label
 * (pass · 47/52). @chief's cited prior art is Lighthouse's 0-100 with 90+ green: a per-product
 * score, unlike caniuse's per-feature yes/partial/no.
 */
export const D3_VERDICT_BAR = { passPct: 90, gapsPct: 70 } as const

export type D3Label = "pass" | "with gaps" | "fail"

export interface D3Verdict {
  label: D3Label
  decisive: number
  denominator: number
  pct: number
  fraction: string
  text: string
}

/**
 * The one owner of the D3 rule. The label reads the same rounded percentage the fraction prints,
 * so a printed number can never disagree with the label beside it. A verdict over zero included
 * capabilities is refused loudly: it is not "fail", it is not measured.
 */
export function d3Verdict(decisive: number, denominator: number): D3Verdict {
  if (denominator <= 0) {
    throw new Error(`D3 verdict needs a positive denominator of included capabilities, got ${denominator}`)
  }
  if (decisive < 0 || decisive > denominator) {
    throw new Error(`D3 verdict needs 0 <= decisive <= denominator, got ${decisive}/${denominator}`)
  }
  const pct = Math.round((decisive / denominator) * 100)
  const label: D3Label = pct >= D3_VERDICT_BAR.passPct ? "pass" : pct >= D3_VERDICT_BAR.gapsPct ? "with gaps" : "fail"
  const fraction = `${decisive}/${denominator}`
  return { label, decisive, denominator, pct, fraction, text: `${label} · ${fraction}` }
}

describe("the derived scope and the classic cohort", () => {
  it("derives the declared 62 tier-1 rows from the catalog's tier1 labels, never a scope file", () => {
    const ids = Object.keys(catalog)
      .filter((id) => slice(catalog, categories, id) === "tier1")
      .sort()
    expect(ids).toHaveLength(62)
    const included = ids.filter((id) => catalog[id]?.tier1 === "included")
    expect(included).toHaveLength(52)
    expect(ids).toContain("device.primary-da")
    expect(included).not.toContain("extensions.osc777-notify")
  })

  it("derives candidate 4 as the extensions and input slices and refuses an unknown slice", () => {
    // Candidate 4 is the tier it ADDS: every extensions and input row that is not already tier 1.
    const allExtensions = Object.keys(catalog).filter((id) => id.startsWith("extensions."))
    const tier1Extensions = allExtensions.filter((id) => slice(catalog, categories, id) === "tier1")
    const allInput = Object.keys(catalog).filter((id) => id.startsWith("input."))
    const tier1Input = allInput.filter((id) => slice(catalog, categories, id) === "tier1")
    const expectedExtensions = allExtensions.length - tier1Extensions.length
    const expectedInput = allInput.length - tier1Input.length
    const expectedCandidate4 = expectedExtensions + expectedInput
    const extensions = cohortIds(catalog, categories, ["extensions"], { excludingTier1: true })
    const input = cohortIds(catalog, categories, ["input"], { excludingTier1: true })
    expect(extensions).toHaveLength(expectedExtensions)
    expect(input).toHaveLength(expectedInput)
    expect(cohortIds(catalog, categories, ["extensions"], { excludingTier1: false })).toHaveLength(allExtensions.length)
    expect(cohortIds(catalog, categories, ["input"], { excludingTier1: false })).toHaveLength(allInput.length)
    const ids = cohortIds(catalog, categories, ["extensions", "input"], { excludingTier1: true })
    expect(ids).toHaveLength(expectedCandidate4)
    expect(new Set(ids).size).toBe(expectedCandidate4)
    // One order: the category catalog opens with extensions and closes with input, and the cohort
    // follows that order rather than any per-call grouping.
    expect(ids.slice(0, extensions.length)).toEqual(extensions)
    expect(ids.slice(extensions.length)).toEqual(input)
    // A requested slice no category carries refuses and NAMES it.
    expect(() => cohortIds(catalog, categories, ["nonesuch" as never], { excludingTier1: false })).toThrow(
      /asks for slice nonesuch, which no category carries/,
    )
    // The same exclusion over classics drops exactly the two rows the candidate cohort count treats as
    // not new (125 catalog rows, 123 new), so the option is the tier filter and nothing else.
    expect(cohortIds(catalog, categories, ["classics"], { excludingTier1: true })).toHaveLength(123)
  })

  it("refuses an unknown slice by name even when mixed with a valid slice", () => {
    // Silently dropping the unknown member would answer with the valid slice's 125 rows instead of
    // refusing the mistyped request.
    expect(() => cohortIds(catalog, categories, ["classics", "nonesuch" as never], { excludingTier1: false })).toThrow(
      /asks for slice nonesuch, which no category carries/,
    )
  })

  it("refuses a cohort request that names no slices", () => {
    expect(() => cohortIds(catalog, categories, [], { excludingTier1: false })).toThrow(
      /asks for no slices; name at least one/,
    )
  })

  it("refuses an empty cohort and blames tier-1 exclusion only when rows were actually dropped", () => {
    const allTier1: Record<string, { slice: "tier1"; order: number }> = {
      sgr: { slice: "tier1", order: 1 },
    }
    expect(() => cohortIds(catalog, allTier1, ["tier1"], { excludingTier1: true })).toThrow(
      /already tier 1, so the exclusion leaves nothing/,
    )
    // When the category itself carries zero catalog rows, even with excludingTier1 enabled, the
    // refusal blames the empty categories rather than claiming rows were already tier 1.
    expect(() =>
      cohortIds(catalog, { ghosts: { slice: "classics", order: 1 } }, ["classics"], {
        excludingTier1: true,
      }),
    ).toThrow(/cohort is empty: the categories for slices classics carry no rows/)
  })

  it("derives the 125 classic cohort in the category catalog's order and refuses an empty classics slice", () => {
    const ids = cohortIds(catalog, categories, ["classics"], { excludingTier1: false })
    expect(ids).toHaveLength(125)
    // Independent ratification snapshot, moved here when the decisive-share tool retired (#30759):
    // SHA256 over the sorted 125 IDs, not a prefix census. A swap of one member for another keeps the
    // length and both sample memberships below, so only this pin catches it.
    expect(
      createHash("sha256")
        .update(JSON.stringify([...ids].sort()))
        .digest("hex"),
    ).toBe("1a2012751b148b0230b97e27c74c11868ec36f1b3dd202fb798d42ec8abda17a")
    // The two classic rows that also carry a tier1 field stay in the cohort: the filter is the
    // CATEGORY slice, matching the accepted 125.
    expect(ids).toContain("cursor.position-report")
    expect(ids).toContain("editing.decrqcra")
    // ONE category order: the cohort follows each category's own `order`, the same field the site's
    // category blocks print in, so Erase (order 4) precedes Editing (order 5) and Scrollback (7)
    // precedes Reset (8). The 125-member SET is pinned by SHA above.
    expect(ids.indexOf("erase.character")).toBeLessThan(ids.indexOf("editing.decrqcra"))
    expect(ids.indexOf("scrollback.accumulate")).toBeLessThan(ids.indexOf("reset.method"))
    // A slice the category map carries but no catalog row populates is an EMPTY cohort, a different
    // refusal from an unknown slice; it names the requested slices whose categories carry no rows.
    expect(() =>
      cohortIds(catalog, { ghosts: { slice: "classics", order: 1 } }, ["classics"], {
        excludingTier1: false,
      }),
    ).toThrow(/cohort is empty: the categories for slices classics carry no rows/)
  })
})

describe("release status and verdicts", () => {
  it("records a stale measurement as not re-measured since that date", () => {
    expect(staleCaption("2026-10-04T17:46:58Z")).toBe("not re-measured since October 4, 2026")
    expect(isStaleRelation("tree")).toBe(false)
    expect(isStaleRelation("older")).toBe(true)
    expect(isStaleRelation("partial")).toBe(true)
  })

  it("labels the D3 verdict: pass from 90% decisive of the included cohort, with gaps from 70%, fail below", () => {
    // Kept when the decisive-share tool was retired (#30759): the rail itself is a surviving
    // release-scope contract, so its boundaries stay pinned even though no page prints it.
    expect(d3Verdict(52, 52)).toMatchObject({ label: "pass", pct: 100, text: "pass · 52/52" })
    expect(d3Verdict(47, 52)).toMatchObject({ label: "pass", pct: 90, text: "pass · 47/52" })
    expect(d3Verdict(46, 52)).toMatchObject({ label: "with gaps", pct: 88, text: "with gaps · 46/52" })
    expect(d3Verdict(37, 52)).toMatchObject({ label: "with gaps", pct: 71 })
    expect(d3Verdict(36, 52)).toMatchObject({ label: "fail", pct: 69, text: "fail · 36/52" })
    expect(d3Verdict(0, 52).label).toBe("fail")
    // A verdict over zero included capabilities is not "fail" — it is not measured, and it refuses.
    expect(() => d3Verdict(0, 0)).toThrow(/positive denominator/)
    expect(() => d3Verdict(3, 2)).toThrow(/0 <= decisive <= denominator/)
  })

  it("wires current pages to the frozen-catalog execution aggregate and Supported/all formatter", () => {
    const home = readFileSync(join(root, "docs", "index.md"), "utf8")
    const terminal = readFileSync(join(root, "docs", "terminals", "[id].md"), "utf8")
    const loader = readFileSync(join(root, "docs", "data", "probes.data.ts"), "utf8")
    expect(home).toContain("currentCoverageSentence(bar, data.releaseCatalogIds)")
    expect(home).toContain("data.releaseShares[backendName]")
    // The composed-context migration removes whole-run results from this page. The
    // projection/consumer parity suites exercise its aggregate inputs; avoid pinning call syntax.
    expect(terminal).toContain("currentSupportedShare(measuredBar.value)")
    expect(loader).toContain("releaseShares[key] = currentSupportedShare(bar)")
    for (const source of [home, terminal, loader]) {
      expect(source).not.toContain("releaseVerdicts[")
      expect(source).not.toContain("d3Verdict(")
    }
    const helper = readFileSync(join(root, "docs", "data", "release-scope.ts"), "utf8")
    expect(helper).not.toMatch(/from ["']node:fs["']/)
  })
})

describe("Phase 2.4 single status-and-rollup computation (rollupTerminalStatuses)", () => {
  const allCatalogIds = Object.keys(catalog).sort()

  it("partitions the catalogue into graded positions + 9 environment positions across 13 families", () => {
    const totalCatalog = allCatalogIds.length
    const gradedPositions = totalCatalog - ENVIRONMENT_GROUP_IDS.length
    const statuses: Record<string, ProbeStatus> = {}
    for (const id of allCatalogIds) {
      statuses[id] = ENVIRONMENT_GROUP_IDS.includes(id as (typeof ENVIRONMENT_GROUP_IDS)[number])
        ? "probe-todo"
        : id.startsWith("sgr.")
          ? "supported"
          : id.startsWith("cursor.")
            ? "unsupported"
            : id.startsWith("modes.")
              ? "untestable"
              : id === "input.kitty-click-events"
                ? "probe-invalid"
                : "probe-todo"
    }
    const rollup = rollupTerminalStatuses(statuses, allCatalogIds)
    expect(rollup.positions).toBe(gradedPositions)
    expect(rollup.environmentPositions).toBe(ENVIRONMENT_GROUP_IDS.length)
    expect(Object.keys(rollup.families)).toHaveLength(13)
    expect(Object.values(rollup.families).reduce((sum, fam) => sum + fam.positions, 0)).toBe(gradedPositions)
    expect(Object.values(rollup.families).reduce((sum, fam) => sum + fam.positions + fam.environmentPositions, 0)).toBe(
      totalCatalog,
    )
    expect(rollup.families.device?.positions).toBe(19)
    expect(rollup.families.device?.environmentPositions).toBe(9)
    expect(Object.values(rollup.families).reduce((sum, fam) => sum + fam.open, 0)).toBe(rollup.open)
    expect(Object.values(rollup.families).reduce((sum, fam) => sum + fam.decided, 0)).toBe(rollup.decided)
    expect(rollup.decisive).toBe(rollup.counts.supported + rollup.counts.unsupported)
    expect(rollup.decided).toBe(rollup.decisive + rollup.counts.untestable)
    expect(rollup.open).toBe(rollup.counts["probe-todo"] + rollup.counts["probe-invalid"])
    expect(rollup.decided + rollup.open).toBe(gradedPositions)
    expect(rollup.completenessTier).toBe(1)

    // A2: no compat aliases on TerminalStatusRollup.
    expect(Object.keys(rollup).sort()).toEqual([
      "byReview",
      "completenessTier",
      "counts",
      "decided",
      "decisive",
      "derived",
      "donePct",
      "environmentPositions",
      "families",
      "open",
      "positions",
      "supportedPct",
    ])

    // Strict exclusion of ENVIRONMENT_GROUP_IDS even if synthetic non-todo statuses are supplied on env rows.
    const syntheticEnv: Record<string, ProbeStatus> = { ...statuses }
    for (const envId of ENVIRONMENT_GROUP_IDS) {
      syntheticEnv[envId] = "supported"
    }
    const syntheticRollup = rollupTerminalStatuses(syntheticEnv, allCatalogIds)
    expect(syntheticRollup.counts).toEqual(rollup.counts)
    expect(syntheticRollup.families.device).toEqual(rollup.families.device)

    // All 4 probeStatus: "partial" features are included in the 267 graded positions.
    const partialIds = [
      "scrollback.viewport-hold-output",
      "extensions.osc52-clipboard",
      "extensions.osc52-write",
      "extensions.osc52-read",
    ]
    for (const id of partialIds) {
      expect(ENVIRONMENT_GROUP_IDS).not.toContain(id)
    }

    // Lossless JSON serialization round-trip (including supportedPct: null when decisive === 0).
    expect(JSON.parse(JSON.stringify(rollup))).toEqual(rollup)
    const allTodoStatuses = Object.fromEntries(allCatalogIds.map((id) => [id, "probe-todo" as const]))
    const undecidedRollup = rollupTerminalStatuses(allTodoStatuses, allCatalogIds)
    expect(undecidedRollup.decisive).toBe(0)
    expect(undecidedRollup.supportedPct).toBeNull()
    expect(JSON.parse(JSON.stringify(undecidedRollup))).toEqual(undecidedRollup)
  })

  it("projects aggregateCurrentResults and completenessTierOf from rollupTerminalStatuses with identical outputs", () => {
    const results = allCatalogIds.map((featureId, index) => ({
      featureId,
      status: (["supported", "unsupported", "untestable", "probe-todo", "probe-invalid"] as const)[index % 5]!,
    }))
    const statuses = Object.fromEntries(results.map((r) => [r.featureId, r.status]))
    const rollup = rollupTerminalStatuses(statuses, allCatalogIds)
    const aggregate = aggregateCurrentResults(results, allCatalogIds)
    const tier = completenessTierOf(statuses)

    expect(aggregate.denominator).toBe(rollup.positions)
    expect(aggregate.counts).toEqual(rollup.counts)
    expect(aggregate.supported).toBe(rollup.counts.supported)
    expect(aggregate.complete).toBe(rollup.completenessTier === 3)
    expect(tier).toEqual({
      completenessTier: rollup.completenessTier,
      todo: rollup.counts["probe-todo"],
      failure: rollup.counts["probe-invalid"],
      positions: rollup.positions,
    })
  })

  it("ranks open graded probes by (-libOpen, -libFailure, featureId), excludes environment groups, and refuses missing or invalid cells (A5)", () => {
    const libCells = {
      vterm: {
        "device.env-term": "probe-todo",
        "sgr.bold": "probe-invalid",
        "sgr.faint": "probe-todo",
        "cursor.up": "supported",
        "erase.line": "probe-todo",
      },
      xtermjs: {
        "device.env-term": "probe-invalid",
        "sgr.bold": "probe-todo",
        "sgr.faint": "probe-todo",
        "cursor.up": "probe-invalid",
        "erase.line": "supported",
      },
    }
    const rows = rankOpenProbes(libCells)
    // Environment group device.env-term is excluded even with open statuses.
    expect(rows.map((r) => r.featureId)).toEqual(["sgr.bold", "sgr.faint", "cursor.up", "erase.line"])
    // sgr.bold and sgr.faint tie on libOpen=2; sgr.bold wins on -libFailure (1 vs 0).
    // cursor.up and erase.line tie on libOpen=1; cursor.up wins on -libFailure (1 vs 0).
    expect(rows).toEqual([
      {
        featureId: "sgr.bold",
        family: "sgr",
        libOpen: 2,
        libFailure: 1,
        libTodo: 1,
      },
      {
        featureId: "sgr.faint",
        family: "sgr",
        libOpen: 2,
        libFailure: 0,
        libTodo: 2,
      },
      {
        featureId: "cursor.up",
        family: "cursor",
        libOpen: 1,
        libFailure: 1,
        libTodo: 0,
      },
      {
        featureId: "erase.line",
        family: "erase",
        libOpen: 1,
        libFailure: 0,
        libTodo: 1,
      },
    ])
    // A5: only fields with a caller in Step 2 (no app* or status maps on ProbeOpenRankRow).
    expect(Object.keys(rows[0]!).sort()).toEqual(["family", "featureId", "libFailure", "libOpen", "libTodo"])
    // Fail loud on invalid stored status or a missing graded cell in any library map.
    expect(() => rankOpenProbes({ vterm: { "sgr.bold": "bogus" } })).toThrow(
      /Invalid stored current status for sgr\.bold/,
    )
    expect(() =>
      rankOpenProbes({
        vterm: { "sgr.bold": "supported", "sgr.faint": "probe-todo" },
        xtermjs: { "sgr.bold": "supported" },
      }),
    ).toThrow(/Invalid stored current status for sgr\.faint/)
  })
})

describe("probe method classification", () => {
  // The historical pins describe these records, while new accepted runs keep joining the live corpus.
  const historicalRunPaths = [
    "probes-apps/alacritty-0.17.0-linux-984b034da17ca52406e50e60a3b88bc4.json",
    "probes-apps/alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json",
    "probes-apps/ghostty-1.3.1-linux-3d1eb75c5fa11383e3a6327d32a2c1a0.json",
    "probes-apps/ghostty-1.3.1-linux-633c90aa4d9d9915dbfa8bbb0e1bc68e.json",
    "probes-apps/iterm2-3.6.11-macos-baafb08bace3486d4f97bacbae912412.json",
    "probes-apps/kitty-0.49.2-linux-0f6a17be820e41ecf3404199ff00fbb7.json",
    "probes-apps/kitty-0.49.2-linux-8a04af6f8377b1c3ddd66746caa30cbf.json",
    "probes-apps/terminal-app-2.15-macos-404cc558e74169b209dae16f8e365373.json",
    "probes-apps/warp-v0.2026.10.14.08.27.stable_01-macos-41ab1e8a4a9bf9c0e92f66af36479f39.json",
    "probes-libs/ghostty-0.4.0-linux-3bacc3ae-a7c9-4fed-9f3f-a2c0ce01e6f5.json",
    "probes-libs/vterm-0.10.1-linux-a22f06ca-2505-4c0d-a518-b0b01f8bbe76.json",
    "probes-libs/vterm-0.10.1-linux-a83eee05-fe66-4ab9-913d-d08d16a74bc8.json",
    "probes-libs/vterm-0.9.0-linux-2cbc1874-597d-4246-836a-3750adc006c6.json",
    "probes-libs/xtermjs-6.0.0-linux-5224bdc2-4351-4663-9ad2-75444302848d.json",
    "probes-mux/screen-5.0.2-linux-38fe936ce745c9906840a50b8ea25138.json",
    "probes-mux/screen-5.0.2-linux-ff1d93308fe7f5044d692f7da0fcfe2b.json",
    "probes-mux/tmux-3.8-linux-ea920f3547c0e7f0ced0f80b277f2939.json",
  ] as const

  async function withHistoricalCorpus(
    assertions: (historicalContentDir: string) => void | Promise<void>,
  ): Promise<void> {
    const historicalContentDir = mkdtempSync(join(tmpdir(), "terminfo-historical-corpus-"))
    const runDirectories = ["probes-apps", "probes-libs", "probes-mux"]
    try {
      for (const entry of readdirSync(contentDir, { withFileTypes: true })) {
        if (runDirectories.includes(entry.name)) continue
        // A ruling's reopened cells (#33164) correct the live corpus and cite its runs as witnesses; this view pins
        // the method classification of 17 stored runs, so it reads no corrections (reopened-cells.test.ts owns them).
        if (entry.name === "reopened-cells.json") continue
        // Declared-untestable rows name live-corpus cells too, and a row matching no cell throws; this view has 13 of
        // the contexts, so it reads no declarations (declared-untestable.test.ts owns them).
        if (entry.name === "declared-untestable.json") continue
        symlinkSync(
          join(contentDir, entry.name),
          join(historicalContentDir, entry.name),
          entry.isDirectory() ? "dir" : "file",
        )
      }
      for (const directory of runDirectories) mkdirSync(join(historicalContentDir, directory))
      for (const path of historicalRunPaths) {
        symlinkSync(join(contentDir, path), join(historicalContentDir, path), "file")
      }
      await assertions(historicalContentDir)
    } finally {
      // raw-delete-allow: only the test-owned temporary view and symlinks are removed; stored files stay unchanged.
      rmSync(historicalContentDir, { recursive: true, force: true })
    }
  }

  // Pre-refactor baseline: component 2ee594d33, after source-answer retirement and the retained VTerm run.
  // Old test-todo/test-failure words normalize 1:1 to probe-todo/probe-invalid; no corpus verdict may move.
  // Synthetic same-suite cases miss a historical probe leaking across suite boundaries.
  // Hang protection only, never a speed budget (@cto 2436c804): 5.5 s under host load against the 5 s default.
  it(
    "preserves the 17 stored run bytes and all 13 published corpus feature statuses and origins",
    { timeout: 30_000 },
    () =>
      withHistoricalCorpus(async (historicalContentDir) => {
        const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
        const runs = loadStoredRuns(historicalContentDir, Object.keys(catalog).sort())
        expect(runs).toHaveLength(17)
        const inventory = runs
          .map((run): [string, string] => [
            run.path.slice(historicalContentDir.length + 1),
            createHash("sha256").update(readFileSync(run.path)).digest("hex"),
          ])
          .sort(([left], [right]) => left.localeCompare(right))
        expect(digest(inventory)).toBe("6c085c4d7a9b520b83327b2146fd8f355f8ada5638e913330d4763f0b1987690")
        const out = mkdtempSync(join(tmpdir(), "terminfo-corpus-status-"))
        try {
          const { dataPath } = await generateApi(out, { contentDir: historicalContentDir, working: null })
          const api = JSON.parse(readFileSync(dataPath, "utf8")) as {
            contexts: Record<
              string,
              {
                catalogIds: string[]
                featureResults: Record<
                  string,
                  {
                    status: string
                    origin: { runId: string }
                    derived?: { ownStatus?: string }
                    outerAbsent?: { measured: string }
                  }
                >
              }
            >
          }
          expect(Object.keys(api.contexts)).toHaveLength(13)
          // #33019: the only verdicts allowed to move are cells derived from a refused parent, named here.
          const derived = Object.entries(api.contexts)
            .flatMap(([key, context]) =>
              Object.entries(context.featureResults)
                .filter(([, result]) => result.derived !== undefined)
                .map(([id]) => key + " " + id),
            )
            .sort()
          // #38772 (@cto b1a8ecea): only a parent refused by its own effect read derives a child. In these 17 runs every one
          // of the 30 cells derived before was read from a parent refused only by a query's silence, so none derives now;
          // each reads its own status, which the pin below already held (ownStatus), so no other verdict moved.
          // #38772 (@cto 8cccf709; @cpo/term 3ad6dc0e): the OSC 52 umbrella is graded from its write and read rows. In these
          // runs it is published for VTerm (both halves decided) and xterm.js (its read refused, which decides first).
          expect(derived).toEqual(["lib:vterm extensions.osc52-clipboard", "lib:xtermjs extensions.osc52-clipboard"])
          // #33665: mux input cells the outer terminal also lacks read Untestable (no setup), named here.
          const outerAbsent = Object.entries(api.contexts)
            .flatMap(([key, context]) =>
              Object.entries(context.featureResults)
                .filter(([, result]) => result.outerAbsent !== undefined)
                .map(([id]) => key + " " + id),
            )
            .sort()
          expect(outerAbsent).toEqual([
            "mux:screen input.button-event-mouse",
            "mux:screen input.modify-other-keys",
            "mux:screen input.modify-other-keys-3",
            "mux:screen modes.application-keypad",
            "mux:tmux input.button-event-mouse",
            "mux:tmux input.modify-other-keys",
            "mux:tmux input.modify-other-keys-3",
            "mux:tmux input.x10-mouse",
            "mux:tmux modes.application-keypad",
          ])
          // #37341 Q4: the API no longer publishes a result we haven't decided, nor a derived cell's own status, so
          // the pin reads the same verdicts from the projection the API is built from: still byte-identical, so no
          // verdict moved. The API is then checked to publish exactly that projection's decided cells.
          const { projection } = await loadCurrentResults(historicalContentDir)
          const statusOf = (cell: (typeof projection.contexts)[string]["cells"][string] | undefined, id: string) =>
            ENVIRONMENT_GROUP_IDS.includes(id as never) ? cell?.result.status : cell?.featureResult?.status
          const pins = Object.entries(projection.contexts)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, context]) => [
              key,
              digest(
                [...context.catalogIds]
                  .sort((left, right) => left.localeCompare(right))
                  .map((id) => [
                    id,
                    // Each derived cell is read back at its own pre-derivation status, so this pin still proves
                    // that nothing else moved (#33019); a demoted mux cell likewise at its measured status (#33665).
                    context.cells[id]?.derived?.ownStatus ??
                      context.cells[id]?.outerAbsent?.measured ??
                      statusOf(context.cells[id], id) ??
                      "probe-todo",
                    context.cells[id]?.origin.runId ?? null,
                  ]),
              ),
            ])
          // #38544 maskStoreHashes masked /nix/store/<hash>- in the 4 Linux context keys; cell verdicts/origins unchanged.
          expect(digest(pins)).toBe("08aa7a4de9fe60d02cd03fa970370ea509e8477404220292619f9c24fed07c9c")
          const decided = new Set(["supported", "unsupported", "untestable", "differs-by-context"])
          for (const [key, context] of Object.entries(projection.contexts)) {
            const published = Object.fromEntries(
              Object.entries(api.contexts[key]!.featureResults).map(([id, result]) => [id, result.status]),
            )
            // An App only library cell publishes its label whatever it stored (#38772); the pin above shows it stored
            // exactly what it did before.
            const expected = Object.fromEntries(
              Object.entries(context.cells)
                .map(([id, cell]): [string, string | undefined] => [id, cell.appOnly ? "app-only" : statusOf(cell, id)])
                .filter(
                  (entry): entry is [string, string] =>
                    entry[1] !== undefined && (entry[1] === "app-only" || decided.has(entry[1])),
                ),
            )
            expect(published, key).toEqual(expected)
            for (const result of Object.values(api.contexts[key]!.featureResults)) {
              expect(result.derived ?? {}, key).not.toHaveProperty("ownStatus")
            }
          }
        } finally {
          // raw-delete-allow: this test owns the temporary API output directory.
          rmSync(out, { recursive: true, force: true })
        }
      }),
  )

  it("maps retained corpus probes without promoting a source answer", () =>
    withHistoricalCorpus((historicalContentDir) => {
      const runs = loadStoredRuns(historicalContentDir, Object.keys(catalog).sort())
      const counts = { internal: 0, output: 0, visual: 0, "end-to-end": 0, source: 0 }
      for (const run of runs) {
        for (const result of run.results ?? []) {
          if (!scoredFeatureIds([result.featureId]).length) continue
          const classified = classifyResultMethod(result, run.subject, run.assertions)
          expect(classified.kind).not.toBe("mixed")
          expect(classified.kind).not.toBe("unmapped")
          if (classified.kind === "method") counts[classified.method]++
        }
      }
      expect(runs).toHaveLength(17)
      expect(counts).toEqual({ internal: 1067, output: 1712, visual: 477, "end-to-end": 100, source: 0 })
    }))

  // Walks the whole committed corpus, which grows with every run; 5 s default was 4 s on CI by Nov 10 (33133) and
  // crossed 30 s under load after the Nov 25 placements. Hang protection only, never a speed budget (@cto 2436c804).
  // The projection form holds one run at a time: loading the whole corpus as an array peaked at 3.3 GB RSS,
  // past the 3 GiB vitest worker cap (34678).
  it("maps the growing live corpus without promoting a source answer", { timeout: 120_000 }, () => {
    let sourceMethods = 0
    const walked = loadStoredRuns(contentDir, Object.keys(catalog).sort(), (run) => {
      for (const result of run.results ?? []) {
        if (!scoredFeatureIds([result.featureId]).length) continue
        const classified = classifyResultMethod(result, run.subject, run.assertions)
        // Alt-screen exit is a query plus one observer of the restored screen: a screenshot (hosted runs) or the
        // window's text (owned Mac reader, buffer_state; run 1c4e73d9, 33862). That mix stays mixed; any other fails.
        if (classified.kind === "mixed") {
          expect(result.featureId).toBe("modes.alt-screen.exit")
          const observers = classified.assertionTypes.filter((type) => type !== "query_reply")
          expect(classified.assertionTypes).toContain("query_reply")
          expect(observers).toHaveLength(1)
          expect(["screenshot", "buffer_state"]).toContain(observers[0])
          continue
        }
        expect(classified.kind).not.toBe("unmapped")
        if (classified.kind === "method" && classified.method === "source") sourceMethods++
      }
      return run.runId
    })
    // The live corpus holds more than the 17 historical runs, so an empty walk cannot pass here.
    expect(walked.length).toBeGreaterThan(17)
    expect(sourceMethods).toBe(0)
  })

  // The frozen records had no declaration-only result; the accepted iTerm runs expose this boundary.
  it.each([
    { status: "untestable", kind: "unobserved-open" },
    { status: "supported", kind: "unmapped" },
  ] as const)("classifies $status without an observation as $kind", ({ status, kind }) => {
    const result: ProbeResult = {
      featureId: "reset.method",
      status,
      attempt: { scope: "none" },
      tests: [],
      reason: "Untestable (no way): the app has no reset method or equivalent state readback",
    }
    expect(classifyResultMethod(result, { kind: "term", version: "1.0.0" }, []).kind).toBe(kind)
  })

  it("retains mixed assertion types instead of claiming one method", () => {
    expect(
      classifyResultMethod(
        {
          featureId: "sgr.bold",
          status: "supported",
          attempt: { scope: "none" },
          assertionType: "buffer_state",
          tests: [{ id: "main", status: "supported", attempt: { scope: "none" }, assertionRefs: [0] }],
        },
        { kind: "term", version: "1.0.0" },
        [{ assertionType: "screenshot" }],
      ),
    ).toEqual({
      kind: "mixed",
      assertionTypes: ["buffer_state", "screenshot"],
    })
  })
})
