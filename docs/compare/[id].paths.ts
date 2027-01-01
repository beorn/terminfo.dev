import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadTerminals, subjectLabel } from "@terminfo/catalog"
import { loadProbes, featureSlug, catLabel, terminalSlug } from "../data/load-probes"
import type { PublicContextSummary } from "../data/public-results"
import { publicResultFor } from "../data/release-scope"
import { terminalSummary } from "../data/result-summary"
import type { AppCellStatus } from "../data/app-cells"
import { displayVersions } from "../.vitepress/theme/display-version"
import { measuredSourceRuns } from "../data/measured-sources"
import { comparisonRoute } from "../data/comparison-routes"
import { appComparisonOmission, defaultAppComparison } from "../data/app-comparison"
import { loadCurrentResults } from "../data/current-results"
import { suiteEntryHashes } from "../data/legacy-entry-hashes"
import type { ProbeResult } from "@terminfo/probe-defs"

const __dirname = dirname(fileURLToPath(import.meta.url))
const contentDir = join(__dirname, "..", "..", "content")

/**
 * The reader's ONE classification, said in the compare page's own words. This is presentation over the
 * state, never a second chain over the raw cell (28792 item 1).
 */
function resultFor(state: AppCellStatus | undefined): "yes" | "no" | "unknown" {
  if (state === "supported") return "yes"
  if (state === "unsupported") return "no"
  return "unknown"
}

/** The two states the reader calls decided; inconclusive, error and untested are all not decided. */
function decided(state: AppCellStatus | undefined): boolean {
  return state === "supported" || state === "unsupported"
}

function undecidedReason(left: boolean, right: boolean, leftLabel: string, rightLabel: string): string {
  if (left) return `Only ${leftLabel} has a Supported or Unsupported result`
  if (right) return `Only ${rightLabel} has a Supported or Unsupported result`
  return "Neither side has a Supported or Unsupported result"
}

function recordedScope(selected: PublicContextSummary): unknown[] {
  return [
    selected.subject?.kind,
    selected.subject?.os,
    selected.subject?.osVersion,
    selected.subject?.outerTerminal,
    selected.subject?.mux,
    selected.subject?.config,
    selected.subject?.permissions,
  ]
}

/** #48422: the four facts the page prints about a source run; its catalogue is long and stays out of every pair. */
function printedSources(selected: PublicContextSummary) {
  return Object.values(selected.sources).map(({ runId, subject, measuredAt, suiteId }) => ({
    runId,
    subject: { version: subject.version },
    measuredAt,
    suiteId,
  }))
}

async function buildComparisons(library: boolean) {
  const data = await loadProbes()
  const catalog = loadTerminals(contentDir)
  const projection = (await loadCurrentResults(contentDir)).projection
  const hashesForSuite = suiteEntryHashes(contentDir)
  const originals = new Map(
    Object.values(projection.history)
      .flat()
      .map((run) => [run.runId, run]),
  )
  const resultsByRun = new Map<string, Map<string, ProbeResult>>()

  function measurement(cell: PublicContextSummary["featureResults"][string] | undefined, id: string) {
    if (!cell || cell.declared || cell.derived || cell.origin.resultId !== id) return undefined
    const run = originals.get(cell.origin.runId)
    if (!run) throw new Error(`Comparison feature ${id} lacks original run ${cell.origin.runId}`)
    let rows = resultsByRun.get(run.runId)
    if (!rows) {
      rows = new Map(run.results.map((row) => [row.featureId, row]))
      resultsByRun.set(run.runId, rows)
    }
    const row = rows.get(id)
    if (!row) throw new Error(`Comparison feature ${id} is missing from original run ${run.runId}`)
    return {
      runId: run.runId,
      subject: run.subject,
      suiteId: run.probeHash,
      definitionHash: hashesForSuite(run.probeHash)?.[id],
      assertionType: row.assertionType,
      criterionBranch: row.criterionBranch,
    }
  }

  // Build terminal info from reviewed selected runs.
  const terminals = data.backends.map((b) => {
    const meta = data.meta[b.name] ?? {}
    const current = data.selectedByBackend[b.name]
    const selected = current?.selected
    if (!current || !selected?.subject) throw new Error(`Missing physical subject for comparison terminal ${b.name}`)
    const states = data.selectedByBackend[b.name]?.states
    if (!states) throw new Error(`Missing classified states for comparison terminal ${b.name}`)
    const slug = terminalSlug(b.name, data.meta)
    // #37341 D2: the card prints the one readout, "S supported · T of N tested", from the same release bar the
    // home page and the terminal page fold over this run's catalogue.
    const bar = data.releaseBars[b.name]
    if (!bar) throw new Error(`Missing release bar for comparison terminal ${b.name}`)
    return {
      name: b.name,
      readout: terminalSummary(bar, data.releaseCatalogIds).text,
      routeKey: current.routeKey,
      appLabel:
        meta.shortLabel ??
        subjectLabel(catalog, selected.subject.id, selected.subject.kind, catalog[selected.subject.id]?.label),
      slug,
      label: meta.label ?? b.name,
      description: meta.description ?? "",
      url: meta.url ?? "",
      type: meta.type ?? "",
      selected: { ...selected, subject: selected.subject },
      states,
    }
  })

  // Build categories with features for comparison
  const categories: Array<{
    name: string
    label: string
    features: Array<{
      id: string
      slug: string
      category: string
      name: string
    }>
  }> = []

  for (const [cat, features] of Object.entries(data.categories)) {
    categories.push({
      name: cat,
      label: catLabel(cat),
      features: features.map((f) => {
        const desc = data.featureDescriptions[f.id]
        return {
          id: f.id,
          slug: featureSlug(f.id),
          category: f.category,
          name: desc?.name ?? f.name,
        }
      }),
    })
  }

  // Generate all unique pairs (alphabetical slug order for deterministic URLs)
  const pairs = []
  for (const [index, left] of terminals.entries()) {
    for (const right of terminals.slice(index + 1)) {
      if (left.routeKey === right.routeKey) continue
      // Always put alphabetically-first slug as A for deterministic URLs
      const [a, b] = left.slug.localeCompare(right.slug) <= 0 ? [left, right] : [right, left]

      const subjectA = a.selected.subject
      const subjectB = b.selected.subject
      if (library !== (subjectA.kind === "lib" || subjectB.kind === "lib")) continue
      const appPair = subjectA.kind === "term" && subjectB.kind === "term"
      const comparableScope = Boolean(
        subjectA.os &&
        subjectB.os &&
        a.selected.complete &&
        b.selected.complete &&
        JSON.stringify(recordedScope(a.selected)) === JSON.stringify(recordedScope(b.selected)),
      )
      const omitted: Record<string, number> = {}
      const configurationsA = new Map<string | null, string>()
      const configurationsB = new Map<string | null, string>()
      let bothDecided = 0

      // Build per-feature results for both terminals
      const catResults = categories.map((cat) => ({
        name: cat.name,
        label: cat.label,
        features: cat.features.map((f) => {
          const cellA = publicResultFor(a.selected, f.id)
          const cellB = publicResultFor(b.selected, f.id)
          const stateA = a.states[f.id]
          const stateB = b.states[f.id]
          const resultA = resultFor(stateA)
          const resultB = resultFor(stateB)
          const leftDecided = decided(stateA)
          const rightDecided = decided(stateB)
          const jointlyDecided = leftDecided && rightDecided
          if (jointlyDecided) bothDecided++
          let compatibleApp = false
          if (appPair) {
            const readingA = jointlyDecided ? measurement(a.selected.featureResults[f.id], f.id) : undefined
            const readingB = jointlyDecided ? measurement(b.selected.featureResults[f.id], f.id) : undefined
            const reason = jointlyDecided
              ? appComparisonOmission(readingA, readingB)
              : undecidedReason(leftDecided, rightDecided, a.appLabel, b.appLabel)
            if (reason) omitted[reason] = (omitted[reason] ?? 0) + 1
            if (reason === null && readingA && readingB) {
              // Use one original run to identify each distinct configuration without publishing the fixture command.
              configurationsA.set(readingA.subject.config, readingA.runId)
              configurationsB.set(readingB.subject.config, readingB.runId)
              compatibleApp = true
            }
          }
          const comparable = appPair
            ? compatibleApp
            : Boolean(
                comparableScope &&
                a.selected.featureResults[f.id]?.suiteId === b.selected.featureResults[f.id]?.suiteId &&
                jointlyDecided &&
                cellA !== undefined &&
                cellB !== undefined &&
                // Evidence is a raw field, not a classification: the same-method check still reads it.
                cellA.assertionType !== undefined &&
                cellA.assertionType === cellB.assertionType &&
                resultA !== "unknown" &&
                resultB !== "unknown",
              )
          const noteA = (cellA && "reason" in cellA ? cellA.reason : undefined) ?? ""
          const noteB = (cellB && "reason" in cellB ? cellB.reason : undefined) ?? ""
          return {
            id: f.id,
            slug: f.slug,
            category: f.category,
            name: f.name,
            resultA,
            resultB,
            comparable,
            noteA,
            noteB,
          }
        }),
      }))

      const comparableRows = catResults.flatMap(({ features }) => features.filter((f) => f.comparable))
      const differences = comparableRows.filter((f) => f.resultA !== f.resultB)
      const jointConclusive = comparableRows.length
      const supportedA = comparableRows.filter((f) => f.resultA === "yes").length
      const supportedB = comparableRows.filter((f) => f.resultB === "yes").length
      const differ = differences.length

      const { id: compareId } = comparisonRoute(
        { slug: a.slug, kind: subjectA.kind },
        { slug: b.slug, kind: subjectB.kind },
      )

      pairs.push({
        params: {
          id: compareId,
          pairTitle: `${a.appLabel} vs ${b.appLabel}`,
          appPair: String(appPair),
          appLabelA: a.appLabel,
          appLabelB: b.appLabel,
          termAId: a.name,
          termBId: b.name,
          termASlug: a.slug,
          termBSlug: b.slug,
          termALabel: a.label,
          termBLabel: b.label,
          termADescription: a.description,
          termBDescription: b.description,
          termAUrl: a.url,
          termBUrl: b.url,
          termAType: a.type,
          termBType: b.type,
          termAKind: subjectA.kind,
          termBKind: subjectB.kind,
          // #45920 B1: a header names only the runs that supply a shown result, on this page too.
          termAVersion: displayVersions(
            measuredSourceRuns(Object.values(a.selected.sources), Object.values(a.selected.featureResults)),
          ).join(", "),
          termBVersion: displayVersions(
            measuredSourceRuns(Object.values(b.selected.sources), Object.values(b.selected.featureResults)),
          ).join(", "),
          termAOs: subjectA.os ?? "Not recorded",
          termBOs: subjectB.os ?? "Not recorded",
          termAOsVersion: subjectA.osVersion ?? "Not recorded",
          termBOsVersion: subjectB.osVersion ?? "Not recorded",
          termASuite: [...new Set(Object.values(a.selected.sources).map((run) => run.suiteId))].join(", "),
          termBSuite: [...new Set(Object.values(b.selected.sources).map((run) => run.suiteId))].join(", "),
          termASources: JSON.stringify(appPair ? [] : printedSources(a.selected)),
          termBSources: JSON.stringify(appPair ? [] : printedSources(b.selected)),
          termASuiteComplete: String(a.selected.complete),
          termBSuiteComplete: String(b.selected.complete),
          comparableScope: String(appPair ? jointConclusive > 0 : comparableScope),
          termAReadout: a.readout,
          termBReadout: b.readout,
          jointConclusive: appPair || comparableScope ? String(jointConclusive) : "",
          supportedA: appPair || comparableScope ? String(supportedA) : "",
          supportedB: appPair || comparableScope ? String(supportedB) : "",
          differ: appPair || comparableScope ? String(differ) : "",
          bothDecided: String(bothDecided),
          omitted: JSON.stringify(omitted),
          configurationRunsA: JSON.stringify(
            [...configurationsA].map(([config, runId]) => (config === null ? null : runId)),
          ),
          configurationRunsB: JSON.stringify(
            [...configurationsB].map(([config, runId]) => (config === null ? null : runId)),
          ),
          year:
            [...Object.values(a.selected.sources), ...Object.values(b.selected.sources)]
              .map((run) => run.measuredAt)
              .sort()
              .at(-1)
              ?.slice(0, 4) ?? "",
          highlightFeatures: differences
            .slice(0, 3)
            .map((f) => f.name)
            .join(", "),
          categories: JSON.stringify(catResults),
        },
      })
    }
  }

  // One released comparison URL contains every OS column of the two apps, not duplicate pages.
  const byRoutePair = new Map<string, { first: (typeof pairs)[number]; pairs: typeof pairs }>()
  for (const pair of pairs) {
    const group = byRoutePair.get(pair.params.id)
    if (group) group.pairs.push(pair)
    else byRoutePair.set(pair.params.id, { first: pair, pairs: [pair] })
  }
  const omittedIds = new Set<string>()
  const paths = [...byRoutePair.values()].flatMap(({ first, pairs: group }) => {
    const names = [...new Set(group.flatMap((pair) => [pair.params.termAId, pair.params.termBId]))]
    const appPair = first.params.appPair === "true"
    const appDefault = appPair ? defaultAppComparison(group.map(({ params }) => params)) : undefined
    if (appPair && !appDefault) {
      omittedIds.add(first.params.id)
      return []
    }
    const measuredPlatforms = (side: "termAOs" | "termBOs") => [...new Set(group.map(({ params }) => params[side]))]
    return {
      params: {
        ...(appDefault ?? first.params),
        appSharedOs: String(appDefault !== undefined),
        appAlternates: JSON.stringify(
          appDefault
            ? group
                .map(({ params }) => params)
                .filter((params) => params !== appDefault && defaultAppComparison([params]) !== undefined)
            : [],
        ),
        measuredPlatformsA: JSON.stringify(measuredPlatforms("termAOs")),
        measuredPlatformsB: JSON.stringify(measuredPlatforms("termBOs")),
        osBackends: JSON.stringify(names),
        comparisonPairs: JSON.stringify(
          appPair
            ? []
            : group.map(({ params }) => ({
                idA: params.termAId,
                idB: params.termBId,
                labelA: params.termALabel,
                labelB: params.termBLabel,
                comparable: params.comparableScope === "true",
                conclusive: params.jointConclusive,
                differ: params.differ,
                differences: (JSON.parse(params.categories) as typeof categories).flatMap((category) =>
                  category.features.filter(
                    (feature) =>
                      "comparable" in feature &&
                      feature.comparable &&
                      "resultA" in feature &&
                      "resultB" in feature &&
                      feature.resultA !== feature.resultB,
                  ),
                ),
              })),
        ),
      },
    }
  })
  return { paths, omittedIds }
}

// VitePress bundles the page, picker and terminal loaders separately. Share their one projection
// just as loadProbes does. Library comparisons have a separate loader and need no shared cache.
const COMPARISONS = Symbol.for("terminfo.dev/comparisons")
const cache = globalThis as typeof globalThis & { [COMPARISONS]?: ReturnType<typeof buildComparisons> }
export function comparisons() {
  return (cache[COMPARISONS] ??= buildComparisons(false))
}

export async function comparisonPaths(library = false) {
  return (await (library ? buildComparisons(true) : comparisons())).paths
}

export default {
  paths: async () => comparisonPaths(),
}
