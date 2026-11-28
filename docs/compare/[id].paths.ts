import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadFeatures, loadTerminals, subjectLabel } from "@terminfo/catalog"
import { loadProbes, featureSlug, catLabel, terminalSlug } from "../data/load-probes"
import type { PublicContextSummary } from "../data/public-results"
import { currentCoverageSentence, currentSupportedShare, publicResultFor } from "../data/release-scope"
import type { AppCellStatus } from "../data/app-cells"
import { displayVersions } from "../.vitepress/theme/display-version"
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

export function comparisonPaths(library = false) {
  const data = loadProbes()
  const featuresMeta = loadFeatures(contentDir)
  const catalog = loadTerminals(contentDir)
  const projection = loadCurrentResults(contentDir).projection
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
      readout: `${currentSupportedShare(bar)} · ${currentCoverageSentence(bar, data.releaseCatalogIds)}`,
      routeKey: current.routeKey,
      appLabel: subjectLabel(catalog, selected.subject.id, selected.subject.kind, catalog[selected.subject.id]?.label),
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
      tags: string[]
      url: string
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
          tags: featuresMeta[f.id]?.tags ?? [],
          url: featuresMeta[f.id]?.url ?? "",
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
      const configurationsA = new Set<string>()
      const configurationsB = new Set<string>()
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
          const jointlyDecided = decided(stateA) && decided(stateB)
          if (jointlyDecided) bothDecided++
          let compatibleApp = false
          if (appPair) {
            const readingA = jointlyDecided ? measurement(a.selected.featureResults[f.id], f.id) : undefined
            const readingB = jointlyDecided ? measurement(b.selected.featureResults[f.id], f.id) : undefined
            const reason = jointlyDecided
              ? appComparisonOmission(readingA, readingB)
              : decided(stateA)
                ? `Only ${a.appLabel} has a Supported or Unsupported result`
                : decided(stateB)
                  ? `Only ${b.appLabel} has a Supported or Unsupported result`
                  : "Neither side has a Supported or Unsupported result"
            if (reason) omitted[reason] = (omitted[reason] ?? 0) + 1
            if (reason === null && readingA && readingB) {
              configurationsA.add(readingA.subject.config ?? "Configuration unrecorded")
              configurationsB.add(readingB.subject.config ?? "Configuration unrecorded")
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
            tags: f.tags,
            url: f.url,
            resultA,
            resultB,
            comparable,
            noteA,
            noteB,
          }
        }),
      }))

      // Count only shared features measured conclusively by the same method.
      let differ = 0
      let jointConclusive = 0
      let supportedA = 0
      let supportedB = 0
      for (const cat of catResults) {
        for (const f of cat.features) {
          if (!f.comparable) continue
          jointConclusive++
          if (f.resultA === "yes") supportedA++
          if (f.resultB === "yes") supportedB++
          if ((f.resultA === "yes" && f.resultB === "no") || (f.resultA === "no" && f.resultB === "yes")) differ++
        }
      }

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
          termAVersion: displayVersions(Object.values(a.selected.sources)).join(", "),
          termBVersion: displayVersions(Object.values(b.selected.sources)).join(", "),
          termAOs: subjectA.os ?? "Not recorded",
          termBOs: subjectB.os ?? "Not recorded",
          termAOsVersion: subjectA.osVersion ?? "Not recorded",
          termBOsVersion: subjectB.osVersion ?? "Not recorded",
          termAOuter: subjectA.outerTerminal ?? "Not recorded",
          termBOuter: subjectB.outerTerminal ?? "Not recorded",
          termAMux: subjectA.mux ?? "Not recorded",
          termBMux: subjectB.mux ?? "Not recorded",
          termAConfig: subjectA.config ?? "Not recorded",
          termBConfig: subjectB.config ?? "Not recorded",
          termAPermissions: subjectA.permissions ?? "Not recorded",
          termBPermissions: subjectB.permissions ?? "Not recorded",
          termASuite: [...new Set(Object.values(a.selected.sources).map((run) => run.suiteId))].join(", "),
          termBSuite: [...new Set(Object.values(b.selected.sources).map((run) => run.suiteId))].join(", "),
          termASources: JSON.stringify(Object.values(a.selected.sources)),
          termBSources: JSON.stringify(Object.values(b.selected.sources)),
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
          configurationsA: JSON.stringify(configurationsA.size ? [...configurationsA] : [subjectA.config]),
          configurationsB: JSON.stringify(configurationsB.size ? [...configurationsB] : [subjectB.config]),
          year:
            [...Object.values(a.selected.sources), ...Object.values(b.selected.sources)]
              .map((run) => run.measuredAt)
              .sort()
              .at(-1)
              ?.slice(0, 4) ?? "",
          highlightFeatures: catResults
            .flatMap(({ features }) => features.filter((f) => f.comparable && f.resultA !== f.resultB))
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
  return [...byRoutePair.values()].map(({ first, pairs: group }) => {
    const names = [...new Set(group.flatMap((pair) => [pair.params.termAId, pair.params.termBId]))]
    const appPair = first.params.appPair === "true"
    const appDefault = appPair ? defaultAppComparison(group.map(({ params }) => params)) : undefined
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
}

export default {
  paths: () => comparisonPaths(),
}
