/**
 * VitePress build-time data loader for probe results.
 *
 * Projects stored current runs through the canonical selector and joins
 * their display metadata with the feature catalog for the matrix page.
 *
 * Consumed via: import { data } from './data/probes.data'
 */
import { readFileSync, existsSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { manifest } from "@termless/core"
import { parseJsonStrict } from "@terminfo/run-parser"
import { loadFeatures, loadTerminals, subjectLabel, type FeatureCatalog } from "@terminfo/catalog"
import { compatibilitySubjects, joinedAppCells, loadCurrentResults } from "./current-results.ts"
import { APP_ONLY, DIFFERS_BY_CONTEXT, isPublishedStatus, type AppCellStatus } from "./app-cells.ts"
import { catalogAppOnly } from "./app-only-cells.ts"
import {
  publicResults,
  type PublicProjection,
  type PublicCurrentResult,
  type PublicRunMetadata,
} from "./public-results.ts"
import { loadCategories, orderedCategoryIds } from "./categories.ts"
import { selectedSiteWorkingRun, siteWorkingHistory, type WorkingContext, type WorkingView } from "./working-runs.ts"
import { createBuildMetadata } from "../../scripts/build-metadata.ts"
import { siteProbesPath } from "../../scripts/site-out.ts"
import { publicFeatures } from "./public-features.ts"
import { loadRunObservers, type RunObservers } from "./run-observers.ts"
import { displayVersions } from "../.vitepress/theme/display-version.ts"
import { measuredSourceRuns } from "./measured-sources.ts"
import { contextLabel } from "../.vitepress/theme/context-label.ts"
import { collectGarbage } from "../../packages/admin/corpus-placement.ts"
import { scoredFeatureIds, type ProbeStatus, type FeatureResultStatus } from "@terminfo/probe-defs"
import { reflowHistoryWords } from "./reflow-history.ts"
import {
  aggregateCurrentResults,
  liveRollupInputs,
  testedOfGraded,
  hasCurrentSource,
  staleCaption,
  type CurrentAggregate,
  type RollupCounts,
} from "./release-scope.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const contentDir = join(__dirname, "..", "..", "content")

/** The tmux settings a run turns on that are off in tmux's own defaults, so the header can say "off by default". */
const TMUX_OFF_BY_DEFAULT = ["focus-events", "set-titles"]

/**
 * #45920 B4 (@cpo/term 2026-12-25): the header's words for the tmux settings a shown result was measured under —
 * "focus-events and set-titles on (off by default)". The default is named only where it is true of every setting
 * named, so a setting the program ships on cannot be called off by default.
 */
export function tmuxVariant(named: readonly string[]): string {
  const names = named.length > 0 ? named : [TMUX_OFF_BY_DEFAULT[0]]
  const listed = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  return `${listed} on${names.every((name) => TMUX_OFF_BY_DEFAULT.includes(name)) ? " (off by default)" : ""}`
}

export interface BackendInfo {
  name: string
  versions: string[]
  engine: string
  type?: "term" | "lib" | "mux"
  platforms?: string[]
}

export interface FeatureResult {
  id: string
  name: string
  category: string
  spec?: string
}

export interface TerminalMeta {
  name?: string
  description?: string
  body?: string
  url?: string
  repo?: string
  author?: string
}

export interface BackendMeta {
  /** Unique in plain text: names the platform in words when two contexts share one terminal page. */
  label?: string
  /** #37761: the same name without the platform words, for places that show the platform icon beside it. */
  shortLabel?: string
  description?: string
  body?: string
  url?: string
  upstream?: string
  type?: string
  caveat?: string
  /**
   * @cpo/term 24 Dec (point 9): the run's own configuration, when it is not the program's default. It stays in the
   * label for the lists, and the terminal's own page says it once, in the header, instead of on every row.
   */
  variant?: string
  slug?: string
  repo?: string
  terminal?: TerminalMeta
}

export interface ProbeData {
  backends: BackendInfo[]
  features: FeatureResult[]
  /** category -> FeatureResult[] */
  categories: Record<string, FeatureResult[]>
  /**
   * Current terminal id -> feature id -> the published (decided) feature status (`supported`, `unsupported`,
   * `untestable`, or `app-only`). A feature with no decided result is absent (#37341 Q1).
   */
  results: Record<string, Record<string, AppCellStatus>>
  /** backend name -> feature id -> published reason */
  notes: Record<string, Record<string, string>>
  /** run id -> the observer-only switches that run turned on (#37761, @cto e81def55); absent when none. */
  observers: Record<string, string[]>
  /** Current counts: Supported and tested of the graded positions, independently of completion (#37341 D2). */
  stats: Record<string, CurrentStats>
  /** backend name -> metadata from backends.json */
  meta: Record<string, BackendMeta>
  /** "backend:feature" -> { note, url? } from annotations.json */
  annotations: Record<string, { note: string; url?: string }>
  /** feature id -> { name, url? } from features.json: the public catalogue, without the environment positions (Q2) */
  featureDescriptions: FeatureCatalog
  /** baseline -> feature ids */
  baselines: Record<string, string[]>
  /** Backend name -> baseline Supported/all score and recorded catalog coverage. */
  baselineStats: Record<string, Record<string, CurrentStats>>
  /** category slug -> display label */
  categoryLabels: Record<string, string>
  /** Category IDs in the curated catalog's numeric display order. */
  categoryOrder: string[]
  /** platform id -> display label, so a printed score can name the OS it came from (macos -> macOS) */
  platformLabels: Record<string, string>
  generated: string
  selected: PublicProjection
  grokBuildVersion?: string
  selectedByBackend: Record<string, PublicCurrentResult>
  currentContextCount: number
  releaseBars: Record<string, CurrentAggregate>
  /** #38806: the live public catalogue every releaseBars entry and stats readout folds over, in catalogue order. */
  releaseCatalogIds: string[]
  /** Source comparison caption when no published cell is source-current; runtime is independent. */
  releaseStale: Record<string, string | null>
  /**
   * The reader's classified table for every run a terminal page can pick, keyed by run id: one
   * classification per cell, made once in the projection, so pages read the classified table rather
   * than walking the run's raw cells or holding a second classifier.
   */
  releaseTable: Record<string, Readonly<Record<string, ProbeStatus>>>
}

interface CurrentStats {
  score: { supported: number; all: number }
  /** Every bucket over the graded positions, folded from the published cells; an absent cell folds as open. */
  counts: CurrentAggregate["counts"]
  /** Cells whose same-suite contexts disagree: decided, but never counted as Supported or Unsupported (@cto d321729a). */
  differs: number
  /** Of `counts.unsupported`, the cells derived from a refused parent (#33019). */
  derived: number
  /** Of `counts.untestable`, the cells a reviewed declaration made untestable (@cto b0d3cd4e condition 5). */
  byReview: number
  complete: boolean
  /** Supported of the graded positions, for a bar's width only; never printed (#37341 D2). Null with no graded position. */
  pct: number | null
}

type JoinedApp = NonNullable<ReturnType<ReturnType<typeof joinedAppCells>["get"]>>

/**
 * One subject's site stats, as the OS table and the matrix read them: its joined app's counts when contexts joined,
 * else its own. A reviewed declaration covers every context of its app on its OS, so a declared cell is counted by
 * review wherever its counted status reads untestable.
 */
export function subjectStats(
  selected: PublicCurrentResult["selected"],
  app: JoinedApp | undefined,
  liveIds: readonly string[],
  appOnlyIds: ReadonlySet<string>,
): CurrentStats {
  // Counts are per app and probe (@cto d321729a rule 5): every joined context's grade counts in its
  // bucket here, and a disagreement lands in its own `differs-by-context` bucket instead of Supported or
  // Unsupported (@cto c3c2f885). A stored-only context's published counts carry its decided buckets only
  // (#37341 Q4), so its cells are folded again. #38806: both fold over the live public catalogue, the one
  // denominator every terminal shares; a live id the subject never measured is no result yet (or App only).
  const counts: RollupCounts = app
    ? joinedLiveCounts(app, liveIds, appOnlyIds)
    : aggregateCurrentResults(liveRollupInputs(selected.contextKey, selected, liveIds, appOnlyIds), liveIds).counts
  const supported = counts.supported
  const all = testedOfGraded(counts).graded
  const byReview = scoredFeatureIds(liveIds).filter(
    (id) =>
      selected.featureResults[id]?.declared !== undefined &&
      (app?.cells[id]?.status ?? selected.featureResults[id]?.status) === "untestable",
  ).length
  return {
    score: { supported, all },
    counts: { ...counts },
    differs: counts[DIFFERS_BY_CONTEXT],
    derived: selected.derivedIds.length,
    byReview,
    complete: selected.complete,
    pct: all === 0 ? null : Math.round((100 * supported) / all),
  }
}

/** #38806: a joined app's counts over the live public catalogue, by the one rule liveRollupInputs folds a context by. */
function joinedLiveCounts(app: JoinedApp, liveIds: readonly string[], appOnlyIds: ReadonlySet<string>): RollupCounts {
  const counts = Object.fromEntries(Object.keys(app.counts).map((status) => [status, 0])) as RollupCounts
  for (const featureId of scoredFeatureIds(liveIds)) {
    const own = app.cells[featureId]?.status
    const status = own && own !== "probe-todo" ? own : appOnlyIds.has(featureId) ? APP_ONLY : "probe-todo"
    counts[status as keyof RollupCounts]++
  }
  return counts
}

/** #38806: the App only ids a subject folds as App only: the catalogue's declarations on a library, none elsewhere. */
function appOnlyFor(selected: PublicCurrentResult["selected"], declared: ReadonlySet<string>): ReadonlySet<string> {
  return selected.subject?.kind === "lib" ? declared : new Set()
}

/** One subject's stats over one baseline's features, as the baseline page reads them. */
export function baselineStat(
  name: string,
  selected: PublicCurrentResult["selected"],
  ids: readonly string[],
  appOnly: ReadonlySet<string>,
): CurrentStats {
  // An older run can lack a new baseline feature. Use the same live scope as its visible bar.
  const bar = aggregateCurrentResults(liveRollupInputs(name, selected, ids, appOnly), ids)
  return {
    score: { supported: bar.supported, all: bar.denominator },
    counts: bar.counts,
    differs: 0,
    derived: bar.derived,
    byReview: bar.byReview,
    complete: bar.complete,
    pct: bar.denominator === 0 ? null : Math.round((100 * bar.supported) / bar.denominator),
  }
}

function loadFeatureDescriptions(): FeatureCatalog {
  // The feature catalog, through its one loader (@terminfo/catalog). The loader already refuses a
  // nameless entry and drops $-prefixed comment keys, so the old string-vs-object normalization and
  // its per-field tests live in one place now.
  return loadFeatures(contentDir)
}

function loadAnnotations(): Record<string, { note: string; url?: string }> {
  const annotationsPath = join(__dirname, "..", "..", "content", "annotations.json")
  if (!existsSync(annotationsPath)) {
    throw new Error(`annotations.json not found at ${annotationsPath}`)
  }
  const raw = parseJsonStrict(annotationsPath, readFileSync(annotationsPath, "utf-8"))
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${annotationsPath}: expected annotation catalog object`)
  }
  return raw as Record<string, { note: string; url?: string }>
}

/** platform id -> display label; the site prints it beside a score so the OS is never implied. */
function loadPlatformLabels(): Record<string, string> {
  const path = join(contentDir, "platforms.json")
  const raw = parseJsonStrict(path, readFileSync(path, "utf-8"))
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${path}: expected platform catalog object`)
  }
  return Object.fromEntries(
    Object.entries(raw as Record<string, { label?: string }>)
      .filter(([, value]) => value && typeof value.label === "string")
      .map(([id, value]) => [id, value.label as string]),
  )
}

/**
 * #37761 item 10: an app's own facts. The catalog entry wins as before; what only the manifest's headless backend
 * of the same id supplies (its upstream package, engine type and caveat) is left out instead of being shown as the app's.
 */
function appMeta(merged: BackendMeta | undefined, entry: object | undefined): BackendMeta {
  const { upstream: _upstream, type: _type, caveat: _caveat, ...kept } = merged ?? {}
  return { ...kept, ...(entry as BackendMeta | undefined) }
}

function loadBackendMeta(): Record<string, BackendMeta> {
  const m = manifest()
  const meta: Record<string, BackendMeta> = {}
  for (const [name, entry] of Object.entries(m.backends)) {
    meta[name] = {
      label: entry.label,
      description: entry.description,
      url: entry.url,
      upstream: entry.upstream ?? undefined,
      type: entry.type,
      caveat: entry.caveat,
      slug: entry.slug,
      terminal: entry.terminal,
    }
  }
  // The @termless/core 0.15.2 note contradicts the cursor.hide and extended underline results. Keep any revised note.
  if (meta.xtermjs?.caveat === "Headless mode doesn't expose cursor visibility or underline variants") {
    delete meta.xtermjs.caveat
  }
  // The vt100 crate 0.18.1 has set_scrollback and scrollback_len (src/screen.rs:154-178), and its history rows pass.
  if (meta["vt100-rust"]?.caveat === "Doesn't expose scrollback beyond screen height") {
    delete meta["vt100-rust"].caveat
  }
  return meta
}

/**
 * #30759 + #38451: the client payload is exactly what `load()` returns — the full projection, dead
 * `releaseTable`, and preview-only working-run history stay out of `theme.*.js`. Working-run history
 * is emitted to `/api/v3/working-history.json` and fetched lazily by `RunHistory.vue` on expand.
 */
export type ClientProbeData = Omit<ProbeData, "selected" | "releaseTable" | "grokBuildVersion"> & {
  hasWorkingHistory?: boolean
  workingHistory?: ClientWorkingView[]
  /** #33037: each distinct historical status map once; a history context names its map by `statesRef`. */
  workingStates?: Array<Readonly<Record<string, FeatureResultStatus>>>
  workingOriginals?: Record<string, Array<PublicRunMetadata & { states: Record<string, ProbeStatus> }>>
}

export interface WorkingHistoryPayload {
  workingHistory: ClientWorkingView[]
  workingStates: Array<Readonly<Record<string, FeatureResultStatus>>>
  workingOriginals: Record<string, Array<PublicRunMetadata & { states: Record<string, ProbeStatus> }>>
}

export type ClientWorkingContext = Omit<WorkingContext, "states"> & { statesRef?: number }
export type ClientWorkingView = Omit<WorkingView, "contexts"> & { contexts: ClientWorkingContext[] }

declare const data: ClientProbeData
export { data }

export async function loadFullProbes(
  progress?: import("./analysis-progress.ts").AnalysisProgressReporter,
): Promise<ProbeData> {
  const categoryCatalog = loadCategories(contentDir)
  const { projection } = await loadCurrentResults(contentDir)
  const subjects = compatibilitySubjects(projection, contentDir)
  const joined = joinedAppCells(projection, subjects, contentDir)
  const published = publicResults(projection, subjects, joined, undefined, progress)
  const bySubject = new Map(Object.entries(published.selectedByBackend))
  // Q2 (@cpo/term f16a5a52): pages list the public catalogue, so the nine environment positions leave features,
  // categories, the client payload, results, notes and baselines here. No count moves: the folds grade the graded
  // ids only, and the stats and bars below still read each run's full recorded catalogIds.
  const featureDescriptions = publicFeatures(loadFeatureDescriptions())
  // #38806: the live public catalogue every terminal's current readout folds over, and the declared App only ids.
  const releaseCatalogIds = Object.keys(featureDescriptions)
  const declaredAppOnly = new Set(catalogAppOnly(contentDir).keys())
  const features: FeatureResult[] = Object.entries(featureDescriptions)
    .filter(([id]) => !id.startsWith("$"))
    .map(([id, meta]) => ({ id, name: meta.name || id, category: id.split(".")[0] ?? id, spec: meta.url }))
    .sort((a, b) => a.id.localeCompare(b.id))
  const categories: Record<string, FeatureResult[]> = {}
  for (const feature of features) (categories[feature.category] ??= []).push(feature)

  const meta = loadBackendMeta()
  const catalog = { ...loadTerminals(contentDir) }
  if (projection.grokBuildVersion && catalog.cursor) {
    catalog.cursor = {
      ...catalog.cursor,
      label: "Grok Build (formerly Cursor)",
      description: "AI coding app with an integrated terminal.",
      body: "",
    }
  }
  for (const [id, terminal] of Object.entries(catalog)) {
    meta[id] = { ...meta[id], ...terminal }
  }
  const systemCounts = new Map<string, number>()
  const routeMeta = new Map<string, BackendMeta>()
  const platformLabels = loadPlatformLabels()
  for (const { routeKey } of bySubject.values()) systemCounts.set(routeKey, (systemCounts.get(routeKey) ?? 0) + 1)
  // #37761: a non-default kind is named only where a terminal app ("term", the default) shares its catalog id.
  const appIds = new Set(
    [...bySubject.values()].flatMap(({ selected }) => (selected.subject?.kind === "term" ? [selected.subject.id] : [])),
  )
  // Columns have their own explicit OS, but every OS of one app links to its released app route.
  for (const [key, { selected, routeKey, os }] of bySubject) {
    if (!selected.subject) throw new Error(`Selected context ${key} has no physical subject`)
    const id = selected.subject.id
    const kind = selected.subject.kind
    // #37761 item 10: a manifest backend entry describes the headless library of that id (Ghostty's is the
    // ghostty-web wasm build), so an app or multiplexer context keeps only the catalog's own facts about it.
    const own = kind === "lib" ? meta[id] : appMeta(meta[id], catalog[id])
    const original =
      routeMeta.get(routeKey) ??
      (routeKey === id && (kind === "term" || !appIds.has(id))
        ? { ...own }
        : {
            ...own,
            label: subjectLabel(catalog, id, kind, own?.label),
            ...(routeKey !== id && { slug: routeKey }),
          })
    routeMeta.set(routeKey, original)
    const platform = os === null ? "OS not recorded" : (platformLabels[os] ?? os)
    const contextMeta: BackendMeta = {
      ...original,
      shortLabel: original.label ?? id,
      ...(kind === "lib" && catalog[id]?.variant && { variant: catalog[id].variant }),
      ...((systemCounts.get(routeKey) ?? 0) > 1 && { label: `${original.label ?? id} (${platform})` }),
    }
    // #45920 B4 (@cpo/term 2026-12-25): every setting a shown tmux result was measured under stands in the header,
    // so "set-titles" is said beside "focus-events" when a result the page shows was measured with it on. The words are
    // the ones cpo/term asked for — "focus-events and set-titles on (off by default)" — and the program's default is
    // named only where it is true of every setting named.
    if (kind === "mux" && id === "tmux" && selected.subject.config?.startsWith("tmux: focus-events on")) {
      const shown = new Set(Object.values(selected.featureResults).map((cell) => cell.origin?.runId))
      const names = [
        ...new Set(
          Object.values(selected.sources)
            .filter((source) => shown.has(source.runId))
            .flatMap((source) => (source.subject.config ?? "").replace(/^tmux:\s*/u, "").split(";"))
            .map((setting) => setting.trim())
            .filter((setting) => TMUX_OFF_BY_DEFAULT.some((name) => setting === `${name} on`))
            .map((setting) => setting.replace(/ on$/u, "")),
        ),
      ]
      contextMeta.variant = tmuxVariant(names)
      contextMeta.label = `${contextMeta.label ?? id} (${contextMeta.variant})`
      contextMeta.shortLabel = `${contextMeta.shortLabel ?? id} (${contextMeta.variant})`
    }
    meta[key] = contextMeta
  }
  const annotations = loadAnnotations()
  const backends: BackendInfo[] = []
  const results: ProbeData["results"] = {}
  const notes: ProbeData["notes"] = {}
  const runObservers: Record<string, RunObservers> = loadRunObservers(
    contentDir,
    new Set(Object.keys(featureDescriptions)),
  )
  const observers: ProbeData["observers"] = Object.fromEntries(
    Object.entries(runObservers).map(([runId, row]) => [runId, [...row.observers]]),
  )
  for (const run of Object.values(projection.history).flat()) {
    if (run.observers?.length) {
      observers[run.runId] = [...new Set([...(observers[run.runId] ?? []), ...run.observers])]
    }
  }
  const stats: ProbeData["stats"] = {}
  const selectedByBackend: ProbeData["selectedByBackend"] = Object.fromEntries(bySubject)
  for (const [key, { selected }] of bySubject) {
    if (!selected.subject) throw new Error(`Selected public context ${key} has no physical subject`)
    const { kind, os } = selected.subject
    if (results[key]) throw new Error(`Ambiguous published terminal ${key}: multiple selected targets`)
    backends.push({
      name: key,
      // #45920 B1: a header names only the runs that supply a shown result, never one whose cells were superseded.
      versions: displayVersions(
        measuredSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults)),
      ),
      engine: "",
      type: kind,
      ...(os && { platforms: [os] }),
    })
    const app = joined.get(key)
    // #37341 Q1: the published cells only; publicResults left out every result we haven't decided. Q2: public features only.
    results[key] = Object.fromEntries(
      Object.values(selected.featureResults)
        .filter((result) => Object.hasOwn(featureDescriptions, result.featureId))
        .map((result) => [result.featureId, result.status]),
    )
    notes[key] = Object.fromEntries(
      Object.values(selected.featureResults).flatMap((result) => {
        if (!Object.hasOwn(featureDescriptions, result.featureId)) return []
        // #37761 (@cto e81def55): a cell an observer-only switch let the probe read says so beside its own reason.
        // A cell names the run it came from (origin); a cell with none came from no observed run.
        const observed = result.origin ? runObservers[result.origin.runId] : undefined
        const note = observed?.featureIds.includes(result.featureId) ? observed.note : undefined
        // #45557: a reflow cell's history is a fact of its own, beside whatever decided it, never inside the reason.
        const history = result.history === undefined ? undefined : `History ${reflowHistoryWords(result.history)}.`
        const text = [result.reason, note, history].filter(Boolean).join(" ")
        return text ? [[result.featureId, text]] : []
      }),
    )
    stats[key] = subjectStats(selected, app, releaseCatalogIds, appOnlyFor(selected, declaredAppOnly))
  }
  backends.sort(
    (a, b) =>
      (stats[b.name]?.score.supported ?? 0) - (stats[a.name]?.score.supported ?? 0) || a.name.localeCompare(b.name),
  )
  const generated =
    Object.values(published.projection.contexts)
      .flatMap((context) => Object.values(context.sources).map((source) => source.measuredAt))
      .sort()
      .at(-1) ?? ""
  const releaseBars: Record<string, CurrentAggregate> = {}
  const releaseStale: Record<string, string | null> = {}
  for (const [key, entry] of bySubject) {
    const { selected } = entry
    const bar = aggregateCurrentResults(
      liveRollupInputs(key, selected, releaseCatalogIds, appOnlyFor(selected, declaredAppOnly)),
      releaseCatalogIds,
    )
    releaseBars[key] = bar
    const sources = Object.values(selected.sources)
    const cells = Object.values(selected.featureResults)
    releaseStale[key] = !hasCurrentSource(cells)
      ? `${cells.some((cell) => cell.sourceComparison?.state === "changed") ? "Source changed" : "Source comparison unknown"}; ${sources.map((source) => `${source.runId}: ${staleCaption(source.measuredAt)}`).join("; ")}`
      : null
  }
  const releaseTable: Record<string, Readonly<Record<string, ProbeStatus>>> = {}
  for (const run of Object.values(published.projection.history).flat()) {
    const rows = projection.table[run.runId]
    if (!rows) throw new Error(`The projection has no stored status row for run ${run.runId}`)
    releaseTable[run.runId] = rows
  }
  const result: ProbeData = {
    backends,
    features,
    categories,
    results,
    notes,
    observers,
    stats,
    meta,
    annotations,
    featureDescriptions,
    baselines: {},
    baselineStats: {},
    categoryLabels: Object.fromEntries(Object.entries(categoryCatalog).map(([id, value]) => [id, value.label])),
    categoryOrder: orderedCategoryIds(categoryCatalog),
    platformLabels,
    generated,
    selected: published.projection,
    ...(projection.grokBuildVersion && { grokBuildVersion: projection.grokBuildVersion }),
    selectedByBackend,
    currentContextCount: published.projection.contextCount,
    releaseBars,
    releaseCatalogIds,
    releaseStale,
    releaseTable,
  }
  const unknownNoResult = Object.values(selectedByBackend).reduce(
    (count, entry) =>
      count + Object.values(entry.selected.noResult ?? {}).filter((classId) => classId === "unknown").length,
    0,
  )
  if (unknownNoResult > 0) {
    console.log(
      `site-build: no result yet, a stored reason fits no group: ${unknownNoResult} cells - they keep "No result yet"`,
    )
  }
  computeBaselines(result)
  collectGarbage()
  return result
}

/**
 * The published selection as the browser receives it: each cell cut down to the fixed list of fields below. A field
 * missing from that list never reaches a page, whatever publicResults carries (#44175 row 8: the second profile's
 * marker was published and never shown; scripts/second-profile-notes.test.ts holds it through the loader).
 */
function compactClientSelection(selectedByBackend: ProbeData["selectedByBackend"]): ProbeData["selectedByBackend"] {
  return Object.fromEntries(
    Object.entries(selectedByBackend).map(([key, entry]) => {
      const sel = entry.selected
      const contextCount = sel.contexts?.length ?? 0
      const featureResults = Object.fromEntries(
        Object.entries(sel.featureResults).map(([fid, cell]) => {
          const joined = cell.joined
          let compactJoined = joined
          if (joined) {
            const uniform = new Set(joined.from.map((g) => g.status)).size === 1
            if (
              joined.status !== DIFFERS_BY_CONTEXT &&
              uniform &&
              contextCount > 0 &&
              joined.from.length === contextCount
            ) {
              compactJoined = undefined
            } else {
              compactJoined = {
                status: joined.status,
                from: joined.from.map((g) => ({ context: contextLabel(g.context), status: g.status })),
              }
            }
          }
          // Keep only fields consumed by client components (ResultEvidenceCell, release-scope, row-facts).
          const compact = {
            featureId: cell.featureId,
            status: cell.status,
            origin: cell.origin,
            ...(cell.reason !== undefined ? { reason: cell.reason } : {}),
            ...(cell.assertionType !== undefined ? { assertionType: cell.assertionType } : {}),
            ...(cell.measuredAt !== undefined ? { measuredAt: cell.measuredAt } : {}),
            ...(cell.suiteId !== undefined ? { suiteId: cell.suiteId } : {}),
            ...(cell.derived !== undefined ? { derived: cell.derived } : {}),
            ...(cell.declared !== undefined ? { declared: cell.declared } : {}),
            ...(cell.history !== undefined ? { history: cell.history } : {}),
            ...(cell.supplement !== undefined ? { supplement: cell.supplement } : {}),
            ...(compactJoined !== undefined ? { joined: compactJoined } : {}),
          }
          return [fid, compact]
        }),
      )
      return [
        key,
        {
          ...entry,
          selected: {
            ...sel,
            featureResults,
          },
        },
      ]
    }),
  ) as ProbeData["selectedByBackend"]
}

/** #30759 + #38451: build the compact client payload and optional lazy working-history sidecar in one pass. */
export async function loadClientProbesWithHistory(
  progress?: import("./analysis-progress.ts").AnalysisProgressReporter,
): Promise<{
  client: ClientProbeData
  workingHistoryPayload: WorkingHistoryPayload | null
}> {
  const {
    selected,
    releaseTable: _unusedReleaseTable,
    grokBuildVersion: _grokBuildVersion,
    ...rawClient
  } = await loadFullProbes(progress)
  progress?.phase("compact-client-probes", 1)
  const compactClient: ClientProbeData = {
    ...rawClient,
    selectedByBackend: compactClientSelection(rawClient.selectedByBackend),
  }
  progress?.tick(1, 1)
  const workingHistory = await siteWorkingHistory(contentDir, process.env, progress)
  if (!workingHistory) return { client: compactClient, workingHistoryPayload: null }
  // Reuse the projection already built once; emit to /assets/working-history.json instead of theme.*.js.
  // Normalize undecided internal statuses ("probe-todo", "probe-invalid", "probe-conflict") to "no-result"
  // so no public JSON file carries internal undecided statuses (@cpo/term f16a5a52 Q4, check-private-leak).
  const sanitizeStatus = <T extends string>(status: T): T => (isPublishedStatus(status) ? status : "no-result") as T
  const sanitizeChange = (text: string): string =>
    text
      .replaceAll("probe-todo", "no-result")
      .replaceAll("probe-invalid", "no-result")
      .replaceAll("probe-conflict", "no-result")
  const workingOriginals = Object.fromEntries(
    Object.entries(selected.history).map(([key, originals]) => [
      key,
      originals.map(({ results, ...original }) => ({
        ...original,
        states: Object.fromEntries(results.map((result) => [result.featureId, sanitizeStatus(result.status)])),
      })),
    ]),
  )
  const shared = shareStates(workingHistory)
  const sanitizedWorkingHistory = (shared.workingHistory ?? []).map((view) => ({
    ...view,
    contexts: view.contexts.map((context) => {
      const { "probe-todo": _t, "probe-invalid": _i, "probe-conflict": _c, ...publicCounts } = context.counts
      return {
        ...context,
        counts: publicCounts as typeof context.counts,
        ...(context.changes
          ? {
              changes: Object.fromEntries(
                Object.entries(context.changes).map(([fid, note]) => [fid, sanitizeChange(note)]),
              ),
            }
          : {}),
      }
    }),
  }))
  const sanitizedWorkingStates = (shared.workingStates ?? []).map((states) =>
    Object.fromEntries(Object.entries(states).map(([fid, st]) => [fid, sanitizeStatus(st)])),
  )
  return {
    client: { ...compactClient, hasWorkingHistory: true },
    workingHistoryPayload: {
      workingHistory: sanitizedWorkingHistory,
      workingStates: sanitizedWorkingStates,
      workingOriginals,
    },
  }
}

/** #30759: the full projection stays behind at build time; the client payload omits it. */
export async function loadClientProbes(): Promise<ClientProbeData> {
  return (await loadClientProbesWithHistory()).client
}

export default {
  load(): ClientProbeData {
    const root = join(contentDir, "..")
    const path = siteProbesPath(root)
    const snapshot = parseJsonStrict(path, readFileSync(path, "utf8")) as {
      sourceCommit: string
      workingRunId: string | null
      data: ClientProbeData
    } | null
    if (
      snapshot?.sourceCommit !== createBuildMetadata(root).sourceCommit ||
      (snapshot.workingRunId ?? null) !== (selectedSiteWorkingRun()?.id ?? null)
    ) {
      throw new Error(`${path}: probe snapshot inputs differ from this build; run bun analysis`)
    }
    if (!snapshot.data || typeof snapshot.data !== "object" || Array.isArray(snapshot.data)) {
      throw new Error(`${path}: invalid client probe data; run bun analysis`)
    }
    return snapshot.data
  },
}

/**
 * #33037: the client chunk is one JSON value, so a status map repeated per run per context was sent every time
 * (2,151 maps, 240 distinct, 92.6% of the theme chunk). Equal maps are sent once; the cached server views stay whole.
 */
function shareStates(views: WorkingView[]): Pick<ClientProbeData, "workingHistory" | "workingStates"> {
  const workingStates: NonNullable<ClientProbeData["workingStates"]> = []
  const refs = new Map<string, number>()
  const workingHistory = views.map((view) => ({
    ...view,
    contexts: view.contexts.map(({ states, ...context }): ClientWorkingContext => {
      if (!states) return context
      const key = JSON.stringify(states)
      let statesRef = refs.get(key)
      if (statesRef === undefined) {
        statesRef = workingStates.push(states) - 1
        refs.set(key, statesRef)
      }
      return { ...context, statesRef }
    }),
  }))
  return { workingHistory, workingStates }
}

function computeBaselines(data: ProbeData): void {
  const baselineOrder = ["core", "modern", "rich", "unicode", "legacy"]
  const baselines: Record<string, string[]> = {}
  for (const bl of baselineOrder) baselines[bl] = []

  // Group features by baseline
  for (const [id, meta] of Object.entries(data.featureDescriptions)) {
    if (meta.baseline) baselines[meta.baseline]?.push(id)
  }

  // Compute per-backend baseline stats
  const baselineStats: Record<string, Record<string, CurrentStats>> = {}
  for (const backend of data.backends) {
    const backendStats: Record<string, CurrentStats> = {}
    baselineStats[backend.name] = backendStats
    const selected = data.selectedByBackend[backend.name]?.selected
    if (!selected) throw new Error(`Missing selected public run for ${backend.name}`)
    const appOnly = new Set(data.releaseBars[backend.name]!.idsByState["app-only"] ?? [])
    for (const bl of baselineOrder) {
      const ids = baselines[bl] ?? []
      if (!ids.length) continue
      backendStats[bl] = baselineStat(backend.name, selected, ids, appOnly)
    }
  }

  data.baselines = baselines
  data.baselineStats = baselineStats
}
