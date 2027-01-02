/** A single admission point for published result consumers. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../packages/admin/versions.ts"
import { collectGarbage } from "../../packages/admin/corpus-placement.ts"
// Scripts reach the collector through this module: an isolated script copy carries docs/ but not packages/admin.
export { collectGarbage }
import { supplementOf } from "./context-supplements.ts"
import {
  loadSelectedResults,
  type SelectedProjection,
  type SelectedVersion,
  type SelectedAttemptInput,
  type SelectedContextSummary,
  type CollectorRuntimeTarget,
  statesFor,
} from "./selected-results.ts"
import {
  candidateFromSelected,
  classifySetups,
  pickContextRun,
  type LineageRun,
  type SetupClassification,
  type SetupContext,
} from "./run-selection.ts"
import {
  joinContextCells,
  type ContextCellFacts,
  type ContextFacts,
  type DefinitionCheck,
  type JoinedApp,
} from "./app-cells.ts"
import { definitionDiffers, gitSourceHistory, type SourceHistory } from "./source-history.ts"
import { cellEntryHashes, suiteEntryHashes, type RunEntryHashes } from "./legacy-entry-hashes.ts"
import { parseJsonStrict, type LoadedRun } from "@terminfo/run-parser"
import { scoredFeatureIds } from "@terminfo/probe-defs"
import type { AnalysisProgressReporter } from "./analysis-progress.ts"
import { loadTerminals } from "@terminfo/catalog"

export interface CurrentResult {
  /** Released app route identity; display-column keys are opaque to consumers. */
  routeKey: string
  /** Recorded OS of this column, independent of its display-column key. */
  os: string | null
  contextKey: string
  selected: SelectedContextSummary
}

export interface CurrentResults {
  projection: SelectedProjection
}

type SubjectKind = SelectedVersion["subject"]["kind"]

interface CatalogSubject {
  kind: SubjectKind
  slug: string
  headlessBackends: string[]
}

interface CatalogKeys {
  kinds: Map<string, Set<SubjectKind>>
  released: Map<string, { key: string; kind: SubjectKind }>
  /** #45920 F20: declared targets kept off the public site until they have results. */
  /** `kind:id` of every subject kept off the public site. */
  unlisted: Set<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isSubjectKind(value: unknown): value is SubjectKind {
  return value === "term" || value === "lib" || value === "mux"
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id: unknown) => typeof id === "string" && id.length > 0)
}

/** Stable compatibility names come from declarations, never the runs that happen to exist today. */
function loadCatalogKeys(contentDir: string): CatalogKeys {
  const catalogPath = join(contentDir, "terminals.json")
  const rawCatalog = loadTerminals(contentDir)
  const catalog = new Map<string, CatalogSubject>()
  const kinds = new Map<string, Set<SubjectKind>>()
  const unlisted = new Set<string>()
  const declare = (id: string, kind: SubjectKind): void => {
    const declared = kinds.get(id) ?? new Set<SubjectKind>()
    declared.add(kind)
    kinds.set(id, declared)
  }
  for (const [id, value] of Object.entries(rawCatalog)) {
    if (value.historical === true) continue
    if (!isSubjectKind(value.kind) || typeof value.slug !== "string" || !value.slug) {
      throw new Error(`${catalogPath}: ${id} requires a declared kind and slug`)
    }
    const backends = value.headlessBackends ?? []
    if (!isIdList(backends)) {
      throw new Error(`${catalogPath}: ${id}.headlessBackends must contain IDs`)
    }
    if (value.unlisted === true) unlisted.add(`${value.kind}:${id}`)
    for (const backend of value.unlistedBackends ?? []) unlisted.add(`lib:${backend}`)
    catalog.set(id, { kind: value.kind, slug: value.slug, headlessBackends: backends })
    declare(id, value.kind)
    for (const backend of backends) declare(backend, "lib")
  }

  const snapshotPath = join(import.meta.dirname, "..", "..", "content", "released-v1-keys.json")
  const snapshot = parseJsonStrict(snapshotPath, readFileSync(snapshotPath, "utf8"))
  if (!isRecord(snapshot) || !isRecord(snapshot.keys) || !/^[0-9a-f]{40}$/.test(String(snapshot.sourceRevision))) {
    throw new Error(`${snapshotPath}: invalid released v1 key declaration`)
  }
  const released = new Map<string, { key: string; kind: SubjectKind }>()
  for (const [key, historicalValue] of Object.entries(snapshot.keys)) {
    // Released-key declarations retain their original wire labels.
    const value = historicalValue === "app" ? "term" : historicalValue === "headless" ? "lib" : historicalValue
    if (!isSubjectKind(value) || value === "mux") throw new Error(`${snapshotPath}: invalid released kind for ${key}`)
    const matches = [...catalog.entries()].filter(([id, row]) => id === key || row.slug === key)
    if (matches.length !== 1) {
      throw new Error(`${snapshotPath}: released key ${key} has ${matches.length} catalog owners`)
    }
    const owner = matches[0]
    if (!owner) throw new Error(`${snapshotPath}: released key ${key} has no catalog owner`)
    const [id] = owner
    if (!kinds.get(id)?.has(value)) {
      throw new Error(
        `${snapshotPath}: released key ${key} changed meaning from ${value} to catalog ${[...(kinds.get(id) ?? [])].join(", ")}`,
      )
    }
    if (released.has(id)) throw new Error(`${snapshotPath}: multiple released keys name ${id}`)
    released.set(id, { key, kind: value })
  }
  return { kinds, released, unlisted }
}

function compatibilityKey(kind: SubjectKind, id: string, catalog: CatalogKeys): string {
  const declared = catalog.kinds.get(id)
  if (!declared?.has(kind)) throw new Error(`Undeclared compatibility subject ${kind}:${id} in terminals.json`)
  const released = catalog.released.get(id)
  const bare = released?.key ?? id
  const owner = released?.kind ?? (declared.has("term") ? "term" : kind)
  // Published route IDs retain their historical prefixes; the subject kind is canonical above.
  const routeKind = kind === "lib" ? "headless" : kind === "term" ? "app" : kind
  return kind === owner ? bare : `${routeKind}-${bare}`
}

/**
 * The projection is the ONE read of the committed corpus, and it is expensive: it parses every run,
 * verifies every screenshot digest and classifies every cell. Each published consumer used to call the
 * reader for itself, so one `bun run build` read the same corpus once per consumer (measured 2026-10-12:
 * sixteen times) when it needed one read (28792 item 1 — project once per build).
 *
 * The memo cannot live at module scope: VitePress bundles each data loader's module graph separately
 * (seven `*.paths.ts` files, `probes.data.ts` and `config.ts` each carry their own copy of this
 * module), so a module-level Map would still read the corpus once per BUNDLE. The
 * cache therefore hangs off `globalThis` under a registered symbol, which every copy in one process
 * shares — the corpus is read once per process.
 *
 * The cache never outlives its process: content/ is read with `node:fs`, not imported, so a consumer
 * asks a new process for new data (a site build, a CLI run) — the same freshness the reader had before
 * this cache, since VitePress never watched content/. Nothing goes stale silently.
 */
const RESULTS_CACHE = Symbol.for("terminfo.dev/currentResultsCache")
const cacheHost = globalThis as unknown as { [k: symbol]: Map<string, Promise<CurrentResults>> | undefined }

function currentResultsCache(): Map<string, Promise<CurrentResults>> {
  return (cacheHost[RESULTS_CACHE] ??= new Map())
}

export function loadCurrentResults(
  contentDir: string,
  options: {
    artifactDir?: string
    workingRuns?: readonly LoadedRun[]
    workingAttempts?: readonly SelectedAttemptInput[]
    progress?: AnalysisProgressReporter
    collectorRuntimeTarget?: CollectorRuntimeTarget
  } = {},
): Promise<CurrentResults> {
  const snapshot = probeSuiteSnapshot()
  const load = async (): Promise<CurrentResults> => {
    const currentManifest = await derivedSuiteManifest(snapshot)
    const projection = loadSelectedResults(contentDir, snapshot.probeHash, { ...options, currentManifest })
    collectGarbage()
    return { projection }
  }
  // Explicit working evidence is not a cached corpus reading, including an explicit empty input.
  if (options.workingRuns !== undefined || options.workingAttempts !== undefined) {
    return load()
  }
  const target = options.collectorRuntimeTarget
  const targetKey = target
    ? [
        target.name,
        target.version,
        target.revision ?? null,
        target.platform ?? null,
        target.arch ?? null,
        target.receiptPath,
        target.receiptSha256,
      ]
    : null
  const key = `${contentDir}\u0000${snapshot.probeHash}\u0000${options.artifactDir ?? ""}\u0000${JSON.stringify(targetKey)}`
  const cache = currentResultsCache()
  const memoized = cache.get(key)
  if (memoized) return memoized
  const results = load().catch((error: unknown) => {
    cache.delete(key)
    throw error
  })
  cache.set(key, results)
  return results
}

/**
 * Every context the projection holds with evidence, classified as the group's newest setup or one strictly behind it.
 * One call, so the API document and the preview never hold two classifications (@cto 026fd6fd rules 1-2).
 */
export function classifyProjectionSetups(
  projection: Pick<SelectedProjection, "contexts">,
  history: Pick<SourceHistory, "isAncestor"> = gitSourceHistory(),
): SetupClassification {
  const contexts: SetupContext[] = []
  for (const [key, summary] of Object.entries(projection.contexts)) {
    if (summary.contributingRunIds.length === 0) continue
    if (!summary.subject) throw new Error(`Context ${key} has evidence without physical subject facts`)
    contexts.push({ key, subject: summary.subject, runs: contributingRuns(summary) })
  }
  return classifySetups(contexts, history)
}

/**
 * Every run that contributed a cell to `summary`, with the app version and source revision the pick orders by. A run
 * with a setting of its own fills a cell and has no say in which setup leads the page (#34529).
 */
export function contributingRuns(summary: SelectedContextSummary): LineageRun[] {
  const runs = new Map<string, LineageRun>()
  for (const cell of Object.values(summary.cells)) {
    if (supplementOf(cell.run.subject) !== undefined) continue
    runs.set(cell.run.runId, {
      runId: cell.run.runId,
      version: cell.run.subject.version || null,
      sourceRevision: cell.run.sourceRevision || null,
    })
  }
  return [...runs.values()]
}

/**
 * Select one primary per (kind, id, OS), retaining every projected context. The released key belongs
 * to the first measured OS in a fixed order: Linux, macOS, Windows, other OS lexical, missing OS last.
 * A newer measurement on another machine never changes which OS owns that key (@cto ad37642d).
 * Additional columns carry the same explicit routeKey; their keys are never parsed downstream.
 *
 * Within one (app, OS) the primary is chosen by app version, then source-revision ancestry (33587, @cto d805d1af),
 * so the arrival order of runs never changes which context's observation a row the join refuses shows.
 */
export function compatibilitySubjects(
  projection: SelectedProjection,
  contentDir: string,
  history: Pick<SourceHistory, "isAncestor"> = gitSourceHistory(),
): Map<string, CurrentResult> {
  const catalog = loadCatalogKeys(contentDir)
  type SubjectResult = CurrentResult
  const groups = new Map<string, Map<string | null, SubjectResult[]>>()
  for (const [contextKey, selected] of Object.entries(projection.contexts)) {
    if (selected.contributingRunIds.length === 0) continue
    if (!selected.subject) throw new Error(`Context ${contextKey} has evidence without physical subject facts`)
    // #45920 F20: a declared target marked unlisted leaves the public site until it has results; #48916: a library we patched never shows.
    if (catalog.unlisted.has(`${selected.subject.kind}:${selected.subject.id}`)) continue
    const routeKey = compatibilityKey(selected.subject.kind, selected.subject.id, catalog)
    const os = selected.subject.os ?? null
    const systems = groups.get(routeKey) ?? new Map<string | null, SubjectResult[]>()
    const group = systems.get(os) ?? []
    group.push({ routeKey, os, contextKey, selected })
    systems.set(os, group)
    groups.set(routeKey, systems)
  }
  const bySubject = new Map<string, SubjectResult>()
  const osOrder = (os: string | null): number =>
    os === "linux" ? 0 : os === "macos" ? 1 : os === "windows" ? 2 : os === null ? 4 : 3
  for (const [routeKey, systems] of groups) {
    const ordered = [...systems].sort(([a], [b]) => osOrder(a) - osOrder(b) || (a ?? "").localeCompare(b ?? ""))
    for (const [index, [os, group]] of ordered.entries()) {
      const subjectKey = JSON.stringify([routeKey, os])
      // The one run-selection rule; this site and the decisive-share reader must not hold two copies.
      const byKey = new Map(group.map((entry) => [entry.contextKey, entry]))
      const picked = pickContextRun(
        group.flatMap((entry) => {
          const candidate = candidateFromSelected(
            entry.contextKey,
            entry.selected,
            statesFor(projection, entry.contextKey),
            projection,
          )
          return candidate ? [candidate] : []
        }),
        {
          runs: (candidate) => {
            const entry = byKey.get(candidate.key)
            if (!entry) throw new Error(`Candidate ${candidate.key} is not among ${subjectKey} current contexts`)
            return contributingRuns(entry.selected)
          },
          history,
        },
      )
      if (picked === undefined) throw new Error(`No current run for ${subjectKey}`)
      // pickContextRun returns one of the candidates it was given, so this lookup cannot miss.
      const chosen = byKey.get(picked.run.key)
      if (!chosen) throw new Error(`Selected run ${picked.run.key} is not among ${subjectKey} current contexts`)
      if (!chosen.selected.subject) throw new Error(`Selected context ${picked.run.key} has no physical subject`)
      if (chosen.selected.hiddenSupplementAnswers?.length) {
        const lines = chosen.selected.hiddenSupplementAnswers.map(
          (finding) =>
            `supplement ${finding.supplement} run ${finding.runId} (${finding.measuredAt}) holds ` +
            `${finding.status} for ${finding.featureId} on ${chosen.contextKey}, outside ` +
            `${finding.supplement}.featureIds, newer than the newest default try while the site shows ${finding.shown}`,
        )
        throw new Error(`hidden-supplement-answer: ${lines.join("; ")}`)
      }
      const key = index === 0 ? routeKey : `${routeKey}@${os}`
      if (bySubject.has(key)) throw new Error(`Ambiguous compatibility key ${key}: multiple catalog targets`)
      bySubject.set(key, chosen)
    }
  }
  return bySubject
}

/** One context reduced to the facts the join compares and names (`app-cells.ts`). */
function contextFacts(
  summary: SelectedContextSummary,
  entryHashes: (suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined,
): ContextFacts {
  const cells: Record<string, ContextCellFacts | undefined> = {}
  for (const [featureId, cell] of Object.entries(summary.cells)) {
    const suite = cell.run.probeHash || null
    cells[featureId] = {
      status: cell.featureResult?.status ?? cell.result.status,
      // A missing app version, suite hash, entry hash or source revision stays absent in the facts, so it can
      // never equal another context's absence and join on it (@cto c5ddabf3).
      version: cell.run.subject.version || null,
      suite,
      entryHash: (suite === null ? undefined : entryHashes(suite, cell.run.runId)?.[featureId]) ?? null,
      sourceRevision: cell.run.sourceRevision || null,
      measuredAt: cell.run.measuredAt,
      runId: cell.run.runId,
      ...(cell.reopened !== undefined && { reopened: true }),
      ...(cell.appOnly !== undefined && { appOnly: true }),
    }
  }
  return { key: summary.contextKey, cells }
}

/**
 * Every chosen subject's cells, joined row by row with the other contexts of the same (app, OS) whose cell
 * passes the three join tests in app-cells.ts: equal app version, equal catalogue entry hash, and byte-equal code at
 * both source revisions — the defining file and the probe-defs modules it imports (33587 @cto d805d1af; closure
 * #45630 @cto a6fa0f80). A refused cell never changes a grade, an undecided label or a count; the row names it and why.
 *
 * Keyed like `compatibilitySubjects`, whose primary pick this function leaves untouched.
 */
export function joinedAppCells(
  projection: SelectedProjection,
  subjects: ReadonlyMap<string, { contextKey: string }>,
  contentDir: string,
  history: SourceHistory = gitSourceHistory(),
  /** Each loaded working run's validated retained manifest hashes, by run id (34953); placed rows never read these. */
  working: ReadonlyMap<string, RunEntryHashes> = new Map(),
): Map<string, JoinedApp> {
  const entryHashes = cellEntryHashes(suiteEntryHashes(contentDir), working)
  const definition: DefinitionCheck = {
    differs: (featureId, left, right) => definitionDiffers(history, featureId, left, right),
    isAncestor: (ancestor, descendant) => history.isAncestor(ancestor, descendant),
  }
  const bySubject = new Map<string, SelectedContextSummary[]>()
  for (const summary of Object.values(projection.contexts)) {
    if (summary.contributingRunIds.length === 0) continue
    if (!summary.subject) throw new Error(`Context ${summary.contextKey} has evidence without physical subject facts`)
    const subjectKey = JSON.stringify([summary.subject.kind, summary.subject.id, summary.subject.os ?? null])
    const group = bySubject.get(subjectKey) ?? []
    group.push(summary)
    bySubject.set(subjectKey, group)
  }
  const joined = new Map<string, JoinedApp>()
  for (const [key, result] of subjects) {
    const primary = projection.contexts[result.contextKey]
    if (!primary) throw new Error(`Selected context ${result.contextKey} for ${key} is absent from the projection`)
    if (!primary.subject) throw new Error(`Selected context ${result.contextKey} has no physical subject`)
    const subjectKey = JSON.stringify([primary.subject.kind, primary.subject.id, primary.subject.os ?? null])
    const others = (bySubject.get(subjectKey) ?? []).filter((summary) => summary.contextKey !== primary.contextKey)
    joined.set(
      key,
      joinContextCells(
        contextFacts(primary, entryHashes),
        others.map((other) => contextFacts(other, entryHashes)),
        primary.catalogIds,
        definition,
        scoredFeatureIds(primary.catalogIds),
      ),
    )
  }
  return joined
}
