/** Stored selection and projection for terminal observations. */
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import type { AnalysisProgressReporter } from "./analysis-progress.ts"
import {
  aggregateCurrentResults,
  type RollupCounts,
  classifyResultMethod,
  computeFeatureResults,
  type FeatureResult,
  type ProbeMethod,
  type SuiteRelation,
} from "./release-scope.ts"
import { loadFeatures } from "@terminfo/catalog"
import type { CensusContext } from "./full-census.ts"
import {
  isDefaultOf,
  isSameSupplementPass,
  MUX_DEFAULT_CONFIG,
  READ_ALLOWED,
  supplementOf,
  verifyReadAllowedInForce,
  type ContextSupplement,
} from "./context-supplements.ts"
import { cellLabel, loadReopenedCells, type ReopenedCell, type ReopenedMarker } from "./reopened-cells.ts"
import { applyDerived, DERIVED_ROWS, type DerivedMarker, type DerivedRow } from "./derived-cells.ts"
import { applyAppOnly, catalogAppOnly } from "./app-only-cells.ts"
import { APP_ONLY } from "./app-cells.ts"
import type { AppOnlyDeclaration } from "@terminfo/catalog"
import { applyHeld, HELD_NEGATIVES, supportedSuites, type HeldMarker } from "./held-negatives.ts"
import { applyOuterAbsent, type OuterAbsentMarker } from "./mux-outer-demotion.ts"
import type { CurrentTraceDocument, TraceIdentityRuleCheck } from "./run-trace.ts"
import { reflowHistoryOf, type ReflowHistory } from "./reflow-history.ts"
import {
  type ProbeResult,
  type ProbeStatus,
  type FeatureResultStatus,
  type HistoricalRun,
  type ObservationFrame,
  type ProbeSubject,
  type ProbeSuiteManifest,
  type RunOrigin,
  type RunDraft,
  type UngradedDiagnostic,
  type TextQualification,
  type CollectorSelection,
  type CollectorAttempt,
  readCollectorSelection,
  readCollectorAttempt,
  isHarnessOutcome,
  type HarnessOutcome,
  type HostGap,
  type RunNonDefaultSetting,
} from "@terminfo/probe-defs"
import {
  type LoadedRun,
  type ProbeDigest,
  type CollectorRuntime,
  type RowTiming,
  type RunTraceFacts,
  isCaptureBound,
  parseJsonStrict,
  readProbeDigests,
  readCollectorRuntime,
  readRowTiming,
  RECOGNIZED_NOT_TESTED_STORED_BRANCH,
} from "@terminfo/run-parser"
import { DECIDED_STATUSES } from "./app-cells.ts"
import { cellEntryHashes, suiteEntryHashes } from "./legacy-entry-hashes.ts"
import {
  currentIdentityRuleCheck,
  identityRuleRevision,
  loadStoredRuns,
  RETAINED_ARTIFACT_KINDS,
  verifyRetainedArtifact,
  type RetainedArtifactKind,
} from "../../packages/admin/corpus-placement.ts"
import { readStored } from "../../packages/admin/stored-files.ts"
import { consoleHostHold } from "../../packages/terminfo.dev/src/capture-writer.ts"
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0
function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`)
}

type ReadObservation = HistoricalRun["observations"][number]
type ReadAssertion = HistoricalRun["assertions"][number]

/** Created only for a digest-bound stored reference; mutable working inputs never have one. */
interface RunTraceMemo {
  value?: {
    url: string
    sha256: string
    bytes: string
    document: CurrentTraceDocument
    captures: ReadonlyMap<string, string>
  }
}

/** Selection facts only; run-owned evidence is read once when its public trace is built. */
export type ProjectionRun = Pick<
  LoadedRun,
  | "path"
  | "schemaVersion"
  | "source"
  | "runId"
  | "sha256"
  | "subject"
  | "observers"
  | "nonDefaultSetting"
  | "measuredAt"
  | "suiteId"
  | "probeHash"
  | "sourceRevision"
  | "catalogIds"
  | "catalogEntrySha256"
  | "probeExecution"
  | "results"
  | "rawReplies"
  | "screenshotRefs"
  | "textSnapshotRefs"
> & {
  assertions: Array<Pick<ReadAssertion, "featureId" | "kind" | "assertionType">>
  selection: CollectorSelection | undefined
  /**
   * Whether the recorded selection covers the cohort its own declared suite names for this subject kind
   * (#34868). Undefined when the run records no selection or its suite is not on this build.
   */
  selectionCoversSuite?: boolean
  attempt: CollectorAttempt | undefined
  /** #39690: wall-stopped rows' timing (collector.rowTiming); undefined when the run records none. */
  rowTiming?: ReadonlyMap<string, RowTiming>
  /** #39690: each feature's probe digests (collector.probeDigests); undefined when the run records none. */
  probeDigests?: ReadonlyMap<string, ProbeDigest>
  collectorRuntime?: CollectorRuntime
  screenRecord: string | undefined
  outerApp?: Pick<NonNullable<LoadedRun["outerApp"]>, "subject">
  readRaw: () => RunTraceFacts
  windowsConsoleHolds?: ReadonlyMap<string, string>
  /** Verified screenshot artifact reader for stored corpus runs; absent for synthetic in-memory runs. */
  readArtifact?: (ref: string) => Buffer
  /** Verified text-snapshot artifact reader for stored corpus runs; absent for synthetic in-memory runs. */
  readTextArtifact?: (ref: string) => Buffer
  traceMemo?: RunTraceMemo
  /** Stored runs only: this build's identity-rule match (#34617). Working runs never carry it. */
  identityRuleCheck?: TraceIdentityRuleCheck
  /** Engine source of a Ghostty-native run, whose app and library tags have independent version numbers. */
  ghosttySourceCommit?: string
}

/**
 * Does a recorded selection cover the cohort its declared suite names (#34868)? Set membership, not counts:
 * extra ids cannot hide a missing one, so 263 of 264 and a same-length wrong-id selection both refuse. The
 * cohort is the run own suite manifest entry for its subject kind; there is no fallback to another suite.
 */
export function selectionCoversCohort(
  selection: CollectorSelection | undefined,
  cohort: readonly string[] | undefined,
): boolean | undefined {
  if (selection === undefined || cohort === undefined) return undefined
  const selected = new Set(selection.ids)
  return cohort.every((id) => selected.has(id))
}

/** #39690: the two harness records, absent when the run records none; a malformed one throws by name. */
function withHarnessRecords(
  raw: Readonly<Record<string, string>>,
): Pick<ProjectionRun, "rowTiming" | "probeDigests" | "collectorRuntime"> {
  const rowTiming = readRowTiming(raw)
  const probeDigests = readProbeDigests(raw)
  const collectorRuntime = readCollectorRuntime(raw)
  return {
    ...(rowTiming && { rowTiming }),
    ...(probeDigests && { probeDigests }),
    ...(collectorRuntime && { collectorRuntime }),
  }
}

/** Static source equality is independent of whole-suite provenance and of the interpreter running the reader. */
function sourceComparisonOf(
  run: ProjectionRun,
  featureId: string,
  currentManifest?: ProbeSuiteManifest,
): NonNullable<SelectedContextCell["sourceComparison"]> {
  const execution = run.probeDigests?.get(featureId)?.execution
  if (execution === undefined) return { state: "unknown", reason: "Collector execution was not recorded" }
  const cited = run.probeExecution?.sha256[run.subject.kind]
  if (cited === undefined) return { state: "unknown", reason: "Cited suite execution was not recorded" }
  if (cited.state === "unknown") return { state: "unknown", reason: cited.reason }
  if (cited.byProbe[featureId] !== execution) {
    throw new Error(`${run.runId}: ${featureId} execution disagrees with its cited ${run.subject.kind} manifest`)
  }
  const current = currentManifest?.probeExecution?.sha256[run.subject.kind]
  if (current === undefined) return { state: "unknown", reason: "Current source execution is not declared" }
  if (current.state === "unknown") return { state: "unknown", reason: current.reason }
  const target = current.byProbe[featureId]
  if (target === undefined) return { state: "unknown", reason: "Current suite does not declare this probe's execution" }
  const before = run.catalogEntrySha256?.[featureId]
  const after = currentManifest?.catalogEntrySha256?.[featureId]
  if (before === undefined || after === undefined) {
    return { state: "unknown", reason: "Catalogue criterion identity was not recorded" }
  }
  if (before !== after) return { state: "changed", reason: "Catalogue criterion changed" }
  if (execution !== target) return { state: "changed", reason: "Probe execution source changed" }
  return { state: "current", reason: "Recorded probe execution and catalogue criterion match current source" }
}

/** Explicitly selected measured receipt; partial historical receipts cannot establish a full runtime match. */
export interface CollectorRuntimeTarget {
  name: "bun"
  version: string
  revision?: string
  platform?: string
  arch?: string
  receiptPath: string
  receiptSha256: string
}

const collectorRuntimeFields = ["name", "version", "revision", "platform", "arch"] as const

function runtimeComparisonOf(
  run: ProjectionRun,
  target?: CollectorRuntimeTarget,
): NonNullable<SelectedContextCell["runtimeComparison"]> {
  const runtime = run.collectorRuntime
  if (runtime && target) {
    const differs = collectorRuntimeFields.filter((key) => target[key] !== undefined && runtime[key] !== target[key])
    if (differs.length) {
      return {
        state: "differs",
        detail: `Collector runtime: Bun ${runtime.version}; target Bun ${target.version}; ${differs.map((key) => `${key} ${runtime[key]} → ${target[key]}`).join(", ")}`,
        target,
      }
    }
    if (collectorRuntimeFields.some((key) => !target[key])) {
      return {
        state: "unknown",
        detail: `Collector runtime: Bun ${runtime.version}, target not fully recorded`,
        target,
      }
    }
    return { state: "match", detail: `Collector runtime: Bun ${runtime.version}, matches target`, target }
  }
  return {
    state: "unknown",
    detail:
      runtime === undefined
        ? "Collector runtime: unknown (not recorded)"
        : `Collector runtime: Bun ${runtime.version}, no target set`,
    ...(target && { target }),
  }
}

/**
 * #45070 (@cto d54497f6): a refusal that names our own host's missing route, fixture or capture window rather than the
 * terminal's behaviour. The result carries it as a closed typed code (#39690 @cto a6e0df03, f3daf139); nothing here
 * reads a reason sentence. A probe-exceeded row whose recorded captures, at their median gap, fill at least 90% of its
 * wall (collector.rowTiming) is our capture window. An overrun without that record is a real result: the terminal may
 * have hung.
 */
export function hostGapOf(
  run: Pick<ProjectionRun, "rowTiming">,
  result: Pick<ProbeResult, "featureId" | "harnessOutcome" | "hostGap">,
): HostGap | undefined {
  if (result.hostGap !== undefined) return result.hostGap
  if (result.harnessOutcome === "probe-exceeded" && isCaptureBound(run.rowTiming?.get(result.featureId))) {
    return "capture-window"
  }
  return undefined
}

/**
 * Both runs record this feature's own-definition digest, and they agree (ruling 34691, per probe; @cto 997e1fcc). A v1
 * record carries no own digest, so it holds nothing.
 */
function sameProbeDigest(
  prior: Pick<ProjectionRun, "probeDigests">,
  run: Pick<ProjectionRun, "probeDigests">,
  featureId: string,
): boolean {
  const before = prior.probeDigests?.get(featureId)?.own
  return before !== undefined && before === run.probeDigests?.get(featureId)?.own
}

/**
 * Compare closures only within one algorithm. The hold stands on the unchanged own-definition algorithm;
 * this diagnostic never promotes source freshness and cannot call a version transition a helper change.
 */
function helperComparison(
  prior: ProjectionRun,
  run: ProjectionRun,
  featureId: string,
): { kind: "changed" | "unknown"; detail: string } | undefined {
  if (prior.probeHash === run.probeHash) return undefined
  const before = prior.probeDigests?.get(featureId)
  const after = run.probeDigests?.get(featureId)
  if (before === undefined || after === undefined) return { kind: "unknown", detail: "closure not recorded" }
  if (before.closureVersion !== after.closureVersion) {
    return {
      kind: "unknown",
      detail: `closure algorithm ${before.closureVersion ?? 1} -> ${after.closureVersion ?? 1}`,
    }
  }
  if (before.closure === after.closure) return undefined
  return {
    kind: "changed",
    detail: `closure ${before.closure} at ${prior.sourceRevision} -> ${after.closure} at ${run.sourceRevision}`,
  }
}

function compactRun(run: LoadedRun, readRaw: () => RunTraceFacts): ProjectionRun {
  const ghosttySourceCommit =
    run.subject.kind === "lib" && run.subject.id === "ghostty-native" && run.runtimeIdentity?.kind === "native"
      ? run.runtimeIdentity.provenance.sourceCommit
      : undefined
  // Remove with #45807 once the selected Windows captures were collected with the hold.
  const windowsConsoleHolds = new Map<string, string>()
  if (run.subject.os?.toLowerCase() === "windows") {
    for (const result of run.results ?? []) {
      const reason = consoleHostHold(run, result, { missingReply: "hold" })
      if (reason !== undefined) windowsConsoleHolds.set(result.featureId, reason)
    }
  }
  return {
    path: run.path,
    schemaVersion: run.schemaVersion,
    source: run.source,
    runId: run.runId,
    sha256: run.sha256,
    subject: run.subject,
    ...(run.observers && { observers: [...run.observers] }),
    ...(run.nonDefaultSetting && { nonDefaultSetting: run.nonDefaultSetting }),
    measuredAt: run.measuredAt,
    suiteId: run.suiteId,
    probeHash: run.probeHash,
    sourceRevision: run.sourceRevision,
    catalogIds: run.catalogIds,
    ...(run.catalogEntrySha256 && { catalogEntrySha256: run.catalogEntrySha256 }),
    ...(run.probeExecution && { probeExecution: run.probeExecution }),
    results: run.results,
    ...(windowsConsoleHolds.size > 0 && { windowsConsoleHolds }),
    screenshotRefs: run.screenshotRefs,
    textSnapshotRefs: run.textSnapshotRefs,
    assertions: run.assertions.map(({ featureId, kind, assertionType }) => ({ featureId, kind, assertionType })),
    selection: readCollectorSelection(run.rawReplies),
    attempt: readCollectorAttempt(run.rawReplies),
    ...withHarnessRecords(run.rawReplies),
    screenRecord: run.rawReplies["collector.geometry"],
    readRaw,
    ...(ghosttySourceCommit && { ghosttySourceCommit }),
    ...(run.outerApp && { outerApp: { subject: run.outerApp.subject } }),
  }
}

function projectionRun(run: LoadedRun | ProjectionRun): ProjectionRun {
  // Explicit in-memory working inputs and pure projection callers own their raw input's lifetime.
  return "readRaw" in run ? run : compactRun(run, () => run)
}

/**
 * A working run is parsed fresh, so it arrives without `selectionCoversSuite`: only loadProjectionInputs judges a
 * stored run against its own suite cohort (#34868). Without the flag every working run reads as a reading of the
 * whole suite, so the lineage pick hands an app's primary to a partial context at a newer revision — a placement
 * whose cells the run never measured (#44970 Alacritty re-measure on macOS 26.7.3). Fill it here, from the run's
 * own recorded selection and this build's cohort, whenever the run names this build's suite.
 */
function workingRunCoverage(run: ProjectionRun, manifest: ProbeSuiteManifest | undefined): ProjectionRun {
  if (run.selectionCoversSuite !== undefined || !manifest || run.probeHash !== manifest.probeHash) return run
  const covers = selectionCoversCohort(run.selection, manifest.probes[run.subject.kind])
  return covers === undefined ? run : { ...run, selectionCoversSuite: covers }
}

export interface SelectedCell extends ReadObservation {
  conclusive: boolean
  /** Same-run mapping failure, computed from retained evidence; absent when no assessment failed. */
  textQualificationReason?: string
  record: {
    rawReply?: string
    assertions: ReadAssertion[]
    screenshot?: { url: string; sha256: string }
    frames?: Array<{
      role: ObservationFrame["role"]
      label: string
      capturedAt: number
      /** Which read produced the frame. A text frame has no `url`: the site cannot render one yet. */
      kind: "pixels" | "text-cells"
      url?: string
      sha256: string
      sourceRef?: string
    }>
  }
  chain: {
    origin: RunOrigin
    method: ReadObservation["assertionType"]
    runId: string
    runSha256: string
    rawReplyRef?: string
    screenshotRef?: string
    sources?: string[]
  }
}

export interface SelectedVersion {
  schemaVersion: 1 | 2
  runId: string
  subject: ProbeSubject
  observers?: string[]
  measuredAt: string
  suiteId: string
  probeHash: string | null
  suiteFreshness: string
  /** The machine fact behind `suiteFreshness`: whether this run matches the tree or is older/partial. */
  suiteRelation: SuiteRelation
  suite: { observed: number; expected: number | null; complete: boolean; namedNotTested: number }
  sourceRevision: string | null
  sha256: string
  /** The identity the run recorded for itself. Only its trace document publishes it. */
  identity: LoadedRun["identity"]
  /** Immutable run-owned witnesses; no derived assessment is stored here. */
  textQualification?: TextQualification
  cells: Record<string, SelectedCell>
  v1: Record<string, boolean>
  ungradedDiagnostics: {
    label: "old callback result, unverified"
    results: Record<string, UngradedDiagnostic>
  }
  reviews: Array<{ id: string; reviewer: string; reason: string; sources: string[] }>
  counts: {
    catalog: number
    tested: number
    notTested: number
    conclusive: number
    supported: number
    unsupported: number
  }
  /** Named coverage records (a subset of counts.notTested) and their disjoint partition of the catalog. */
  notTestedCoverage: {
    named: Array<{ featureId: string; reason: "no-semantic-observable"; noObservable: string; rawReplyRef: string }>
    measured: number
    namedCount: number
    remainder: number
  }
}

/** One admission refusal the projection reports: a run it read but did not select, and why. */
export interface SelectedExclusion {
  readonly runId: string
  /** The run document, as the content root names it (`probes-libs/...`), so the row stays portable. */
  readonly path: string
  readonly reason: string
}

/**
 * A current row retains the collector's recorded grades and reasons. Required grading conditions,
 * including Windows console-host ownership, are finalized before the run is stored.
 */
export interface CurrentSelectedVersion {
  schemaVersion: 3 | 4
  /** Recorded by schema 4; historical source absence remains absence. */
  source?: RunDraft["source"]
  runId: string
  subject: ProbeSubject
  observers?: string[]
  /** The setting this run's launch turned on that the app ships off (#44175); qualifies only its listed features. */
  nonDefaultSetting?: RunNonDefaultSetting
  measuredAt: string
  suiteId: string
  probeHash: string
  sourceRevision: string
  sha256: string
  catalogIds: string[]
  results: ProbeResult[]
  selection: CollectorSelection | undefined
  /** Whether the recorded selection covers the declared suite cohort (#34868); see ProjectionRun. */
  selectionCoversSuite?: boolean
  screenRecord: string | undefined
  readRaw: () => RunTraceFacts
  readArtifact?: (ref: string) => Buffer
  readTextArtifact?: (ref: string) => Buffer
  traceMemo?: RunTraceMemo
  identityRuleCheck?: TraceIdentityRuleCheck
  suiteRelation: SuiteRelation
  suiteFreshness: string
  counts: Record<ProbeStatus, number>
  score: { supported: number; all: number }
  complete: boolean
}

/**
 * 34691: the last decided original a cross-suite harness refusal replaced, for display only. It refers to the original
 * by run and result; its public reason resolves through the original mapping, never a copy here.
 */
export interface PriorDecision {
  runId: string
  resultId: string
  /** The decided effective status it read: supported, unsupported or untestable. */
  status: FeatureResultStatus
  version: string
  suiteId: string
  measuredAt: string
  /** Set when a reopened-cells row withdrew this historical grade: it is then never shown as a valid decision. */
  reopened?: ReopenedMarker
}

/** A private view refers to the original result and its own run, never to a synthetic capture. */
export interface SelectedContextCell {
  origin: { runId: string; resultId: string }
  run: ProjectionRun
  result: ProbeResult
  /**
   * #45557: the history extensions.reflow measured, beside its status, from the result's own raw reply. Only the four
   * measured words appear; an older result reads nothing, never a guess. Nothing that decides status reads it.
   */
  history?: ReflowHistory
  /** Populated after composition; missing historical execution is explicitly unknown, never suite equality. */
  sourceComparison?: { state: "current" | "changed" | "unknown"; reason: string }
  /** A separate measured-runtime comparison; never controls source badges or counts. */
  runtimeComparison?: { state: "match" | "differs" | "unknown"; detail: string; target?: CollectorRuntimeTarget }
  /** Environment groups are retained run metadata, outside the feature-result catalogue. */
  featureResult?: FeatureResult
  /**
   * Set only when a context supplement (context-supplements.ts) read this cell. `filled`: the cell is the
   * supplement's own result and run. `open`: the supplement gave no proof, so the default cell stays, with this reason.
   * `noted`: a decided default cell keeps its status, reason and tests; the supplement's decided status is only a note
   * (#33151, a supplement that declares notesDecided, or notesOnly for the id).
   */
  /**
   * 34675 (@cto go-r2-1341): set only when a newer same-version, same-suite attempt's harness reading did not finish and
   * this older decided cell was kept against it. It names the NEWEST such refused row; the cell's own origin, status
   * and reason stay the older decision's. A later real replacement drops it, a later refusal replaces it.
   */
  refusedAttempt?: {
    runId: string
    resultId: string
    measuredAt: string
    harnessOutcome?: HarnessOutcome
    /** #45070: the typed host refusal that let this decided cell stand (one refusal, one cause). */
    hostGap?: HostGap
  }
  /**
   * 34691 (@cto history-reframe-scope-1754): set only when a newer same-version attempt under ANOTHER suite placed a
   * harness outcome over a decided cell. "Another suite" is tested as a different probeHash (priorDecisionOf); the
   * same-probeHash case never gets here, because keptDecidedCell keeps the decided cell and names the refusal in
   * `refusedAttempt`. The cell itself stays that newest refusal, current and open; this names the
   * last decided original it replaced, shown only as dated history. Nothing that decides status reads it: not
   * effective status, context joins, method composition, derived cells, totals or release qualification. A refusal
   * after a refusal keeps it; a version change or a real result drops it; a same-suite keep uses `refusedAttempt`.
   */
  priorDecision?: PriorDecision
  supplement?: { name: string; qualifier: string; runId: string; declaredDefault?: string } & (
    | { filled: true }
    | { filled: false; open: string }
    | { filled: false; noted: ProbeResult["status"] }
  )
  /**
   * Set only when a reopened-cells row (reopened-cells.ts, #33164) withdrew this cell's grade: the feature result reads
   * probe-todo, while `result`, `run` and `origin` stay the witnessed original.
   */
  reopened?: ReopenedMarker
  /**
   * Set only when a declared pair (derived-cells.ts, #33019) read this cell from a decided-Unsupported parent in the
   * same context: the feature result reads unsupported, while `result`, `run` and `origin` stay the child's own.
   */
  derived?: DerivedMarker
  /**
   * Set only on a library cell whose row declares App only (#38772): the cell reads App only and is uncounted, while
   * `result`, `run` and `origin` stay exactly as measured.
   */
  appOnly?: { reason: string }
  /**
   * Set only when a held-negatives row (held-negatives.ts, #33034) found this negative unwitnessed: no run under the
   * same suite reads the feature Supported, so the cell reads probe-invalid while `result` stays the original.
   */
  held?: HeldMarker
  /**
   * Set only when #39007's tightened-criterion rule replaced a decided verdict with the current suite's open
   * reading (@cpo/term 2026-11-27): the feature result reads what this build's criterion gives (To do), while
   * `result`, `run` and `origin` are the newer attempt, and this names the pass it superseded. Read by nothing
   * that decides status; it exists so a page can say the row once read Supported under an older criterion.
   */
  supersededDecision?: {
    runId: string
    suiteId: string | null
    measuredAt: string
    status: FeatureResultStatus
  }
  /**
   * Set only when the mux-input demotion (mux-outer-demotion.ts, #33665) read this cell: the mux measured Unsupported on
   * an input row the placed outer terminal of the same version also reads Unsupported, so the feature result reads
   * probe-todo while `result`, `run` and `origin` stay the measured original.
   */
  outerAbsent?: OuterAbsentMarker
  /** The selected Windows result reads To do while its original evidence stays intact (#45807). */
  windowsConsoleHold?: string
}

/** An initialized draft can retain intent even when no measured subject or result exists. */
export interface SelectedAttemptInput {
  context: CensusContext
  intendedSubject: Record<string, unknown>
  runId: string
  path: string
  rawReplies: Record<string, string>
}

export interface SelectedContextAttempt {
  runId: string
  path: string
  selection: CollectorSelection
  attempt: CollectorAttempt | undefined
  noOutputIds: string[]
}

/** A decided row a supplement run holds outside its `featureIds` that is newer than any default try while hidden (#34529). */
export interface HiddenSupplementAnswer {
  readonly runId: string
  readonly measuredAt: string
  readonly supplement: string
  readonly featureId: string
  readonly status: ProbeStatus
  readonly shown: FeatureResultStatus
}

export interface SelectedContextSummary {
  contextKey: string
  /** Shared physical context facts; absent for an unmeasured pre-start attempt. */
  subject?: Omit<ProbeSubject, "version">
  catalogIds: string[]
  cells: Record<string, SelectedContextCell>
  missingIds: string[]
  contributingRunIds: string[]
  attempts: SelectedContextAttempt[]
  /** Every rollup bucket, including the derived disagreement bucket (@cto c3c2f885); never Supported. */
  counts: RollupCounts
  /** Cells counted in `counts.unsupported` only by derivation (#33019); never direct measurements. */
  derivedIds: string[]
  /** Library cells shown as App only (#38772); counted in `counts["app-only"]`, outside every denominator. */
  appOnlyIds: string[]
  /** Of `counts.untestable`, the cells a reviewed declaration made untestable (@cto b0d3cd4e condition 5). */
  byReview: number
  score: { supported: number; all: number }
  /** Completeness of the recorded cell set, not a claim that a requested attempt completed. */
  complete: boolean
  /** Set only when a mux run's Unsupported input rows kept their reading: why, per run (#33665 condition 2). */
  outerAbsentRefusals?: string[]
  /** Set only when supplement runs on this context hold decided rows outside their featureIds that the site hides (#34529). */
  hiddenSupplementAnswers?: HiddenSupplementAnswer[]
}

export interface SelectedProjection {
  /** The canonical composed view for private and public consumers. */
  contexts: Record<string, SelectedContextSummary>
  versions: Record<string, CurrentSelectedVersion[]>
  history: Record<string, CurrentSelectedVersion[]>
  /**
   * Working inputs stay private: an unadmitted run's original resolves here, keyed by the context it
   * joins, never through `history`. Without this a composed row that cites a working run cannot name
   * the run it was measured from (#33640).
   */
  workingOriginals: Record<string, CurrentSelectedVersion[]>
  table: Readonly<Record<string, Readonly<Record<string, ProbeStatus>>>>
  /** Archived assessment refusals followed by the current-run refusals this reading assessed. */
  exclusions: SelectedExclusion[]
  treeSuiteId: string
  /** First Grok Build version established by a placed, identity-checked full Cursor cohort. */
  grokBuildVersion?: string
}

export type { TextQualificationAssessment } from "@terminfo/probe-defs"

/** Read one parsed development run's recorded statuses without admission, selection or regrading. */
export function classifyDevelopmentRun(run: LoadedRun): {
  mode: "development"
  runId: string
  states: Record<string, ProbeStatus>
} {
  if ((run.schemaVersion !== 3 && run.schemaVersion !== 4) || !run.results) {
    throw new Error(
      `Development run ${run.runId} requires stored current results; use the historical reader for old runs`,
    )
  }
  return {
    mode: "development",
    runId: run.runId,
    states: Object.fromEntries(run.results.map((result) => [result.featureId, result.status])),
  }
}

/**
 * One Nix store-path matcher for build-provenance hashes that never change terminal configuration:
 * - the frozen runner's own build hash (`terminfo-linux-runner/index.js`, 27929 D5), which changes with every suite;
 * - a terminal binary's 32-character Nix store hash (`/nix/store/<hash>-<drv>/bin/<exe>`, #38544, @cto d394f157),
 *   which changes on nixpkgs rebuilds of the exact same app version while package name, version, `/bin/<exe>`,
 *   and every terminal flag stay identical (raw runs and binary sha256 retain full provenance).
 */
const NIX_STORE_HASH_RE =
  /\/nix\/store\/([a-z0-9]+)-(?:(terminfo-linux-runner\/index\.js)|([A-Za-z0-9._+-]+\/bin\/[A-Za-z0-9._+-]+))/g

function binaryStoreHash(config: string | null | undefined): string {
  if (typeof config !== "string") return ""
  for (const match of config.matchAll(NIX_STORE_HASH_RE)) {
    const [, hash, runner, binary] = match
    if (!runner && binary && hash && hash.length === 32) return hash
  }
  return ""
}

/**
 * Strip apparatus and Nix build-provenance hashes wherever a config string enters a context key
 * (#27929 D5, #33543 @cto 22819c2f, #38544 @cto d394f157). Keeps package name, version, `/bin/<exe>`,
 * every terminal flag, and `tcp:` addresses intact; normalizes historical `app:`/`headless:` prefixes.
 */
export function maskStoreHashes(config: string | null): string | null
export function maskStoreHashes(config: unknown): unknown
export function maskStoreHashes(config: unknown): unknown {
  return typeof config === "string"
    ? config
        .replace(NIX_STORE_HASH_RE, (match, hash: string, runner: string | undefined, binary: string | undefined) => {
          if (runner) return "<terminfo-linux-runner>"
          if (binary && hash.length === 32) return `/nix/store/<hash>-${binary}`
          return match
        })
        .replace(/(--listen-on[ =]unix:)\S+/g, "$1<socket>")
        // Only the kind positions of an actual reviewed context key are historical vocabulary.
        .replace(/^(app|headless):([^@]+)@\["\1",/, (_prefix, kind: string, id: string) => {
          const canonical = kind === "app" ? "term" : "lib"
          return `${canonical}:${id}@["${canonical}",`
        })
    : config
}

const contextKey = (t: ProbeSubject): string =>
  JSON.stringify([t.kind, t.id, t.os, t.osVersion, t.outerTerminal, t.mux, maskStoreHashes(t.config), t.permissions])

/** Whether the second launch is the first one's command line with one piece put in: the setting it names. */
export function isSameLaunchBut(plain: ProbeSubject, withSetting: ProbeSubject): boolean {
  const [short, long] = [maskStoreHashes(plain.config), maskStoreHashes(withSetting.config)]
  if (typeof short !== "string" || typeof long !== "string" || long.length <= short.length) return false
  let same = 0
  while (same < short.length && short[same] === long[same]) same++
  return long.endsWith(short.slice(same))
}

/**
 * Distinct contexts per `<kind>:<id>` across the given runs: the group size `projectedContextKey` keys by.
 * Count over EVERY run the corpus holds for the target, legacy and current, and pass the one result to
 * both projections; a projection counting its own runs keys one context two ways (30661).
 */
export function countContexts(runs: readonly Pick<LoadedRun, "subject">[]): Map<string, Set<string>> {
  const counts = new Map<string, Set<string>>()
  for (const run of runs) {
    const stem = `${run.subject.kind}:${run.subject.id}`
    const contexts = counts.get(stem) ?? new Set<string>()
    contexts.add(contextKey(run.subject))
    counts.set(stem, contexts)
  }
  return counts
}

/**
 * The key one run's context carries in the projection: the bare `<kind>:<id>` while its group has ONE
 * context, and `<kind>:<id>@<context>` once the group carries more, so a multi-context tie never hides
 * behind an id-level key. The group spans every run of the target, legacy and current, so one context
 * carries one key in `contexts` and in historical groups (30661). Tests build fixtures through
 * this function, never a hand-copied shape.
 */
export function projectedContextKey(subject: ProbeSubject, contextCount: number): string {
  const stem = `${subject.kind}:${subject.id}`
  return contextCount === 1 ? stem : `${stem}@${contextKey(subject)}`
}

/**
 * The admitted context key of every accepted subject, from the projection's own `versions`: the map a working input
 * is keyed through, so a working run never renames an admitted key.
 */
export function admittedContextKeys(
  versions: Readonly<Record<string, readonly Pick<CurrentSelectedVersion, "subject">[]>>,
): Map<string, string> {
  return new Map(
    Object.entries(versions).flatMap(([key, rows]) =>
      rows.map((version) => [contextKey(version.subject), key] as const),
    ),
  )
}

/**
 * The context key a WORKING (unadmitted) run takes: an admitted subject keeps its admitted key, and a working-only
 * context takes the existing qualified form (the multi-context branch), even when it is the only working context for
 * its target. The composed view and the preview's hourly raw view both key working runs through this one rule.
 */
export function workingSubjectKey(admitted: ReadonlyMap<string, string>, subject: ProbeSubject): string {
  return admitted.get(contextKey(subject)) ?? projectedContextKey(subject, 2)
}

/** The one app-version order: the projection's baseline choice and the site's context pick both use it. */
export const versionCompare = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true })

// The first standalone release in Termless and the Ghostty application revisions it replaces.
const GHOSTTY_VT_1_1_0 = "58deb5fb92503433c9da25047f9e7932b0ef1a2c"
const GHOSTTY_APP_REVISIONS = new Set([
  "332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28",
  "83fb95624b0439ee660c2679b43b38c8b63769cd",
])
const FIRST_GROK_BUILD_VERSION = "3.34.23"
const isCursorApp = (subject: ProbeSubject): boolean => subject.kind === "term" && subject.id === "cursor"

interface SupplementInput {
  run: ProjectionRun
  supplement: ContextSupplement
  /** The default context's projected key: the only context this supplement may read into. */
  contextKey: string
}

/**
 * Read current execution results without applying later feature interpretations or grading.
 * `archivedExclusions` are the frozen refusals of legacy runs (#30759 AC3); they lead the published
 * list, and refusals this reading assesses for schema-3 or schema-4 runs are appended after them.
 */
export function projectResults(
  inputRuns: readonly (LoadedRun | ProjectionRun)[],
  catalogIds: readonly string[],
  policy: {
    currentProbeHash: string
    currentManifest?: ProbeSuiteManifest
    collectorRuntimeTarget?: CollectorRuntimeTarget
    textSnapshots?: ReadonlyMap<string, Uint8Array>
    workingRuns?: readonly LoadedRun[]
    workingAttempts?: readonly SelectedAttemptInput[]
    log?: (line: string) => void
    /** Cells whose grade a ruling withdrew (content/reopened-cells.json); loadSelectedResults always passes them. */
    reopened?: readonly ReopenedCell[]
    /** Declared derived rows; absent means the one table, DERIVED_ROWS (#33019, #38772). */
    derived?: readonly DerivedRow[]
    /** App only rows (#38772); absent means the catalogue's own declarations, content/features.json `appOnly`. */
    appOnly?: ReadonlyMap<string, AppOnlyDeclaration>
    /**
     * Each suite's per-row catalogue entry hashes (#39007): the test for "this build's criterion for the row
     * changed". Absent means no suite can say a criterion changed, so no decided cell is ever superseded.
     */
    entryHashes?: (suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined
    onProgress?: (completed: number, total: number) => void
  },
  archivedExclusions: readonly SelectedExclusion[],
): SelectedProjection {
  const runs = inputRuns.map(projectionRun)
  if (!nonempty(policy.currentProbeHash)) throw new Error("currentProbeHash is required")
  checkReopenedWitnesses(policy.reopened ?? [], runs)
  // 30661: the context count is per target across every run the projection read, so a context key is
  // qualified exactly as the runs measured it rather than as whichever runs are current today.
  // 33119: a context supplement is never a context, so it is set aside before any context is counted or keyed.
  const supplementRuns = runs.filter((run) => supplementOf(run.subject) !== undefined)
  const contextRuns = runs.filter((run) => supplementOf(run.subject) === undefined)
  // #33151: a Linux mux run is the launcher's default config or a declared supplement; any third config would read as
  // a default context, so it is refused by name.
  for (const run of contextRuns) {
    const { kind, id, os, config } = run.subject
    if (kind === "mux" && os === "linux" && !isDefaultOf(run.subject, run.subject)) {
      throw new Error(
        `${run.runId}: mux ${id} records config ${JSON.stringify(config)}, which is neither the default ${MUX_DEFAULT_CONFIG} nor a declared context supplement`,
      )
    }
  }
  const contexts = countContexts(contextRuns)
  const currentRuns = contextRuns.filter((run) => run.schemaVersion === 3 || run.schemaVersion === 4)
  const hasGhosttyVt = currentRuns.some(
    (run) => run.ghosttySourceCommit === GHOSTTY_VT_1_1_0 && run.subject.version === "1.1.0",
  )
  const canSupplyCurrentCells = (run: ProjectionRun): boolean =>
    !hasGhosttyVt || !run.ghosttySourceCommit || !GHOSTTY_APP_REVISIONS.has(run.ghosttySourceCommit)
  const grokBuildVersion = currentRuns
    .filter(
      ({ subject, identityRuleCheck, selectionCoversSuite, attempt }) =>
        isCursorApp(subject) &&
        subject.version !== "unknown" &&
        versionCompare(subject.version, FIRST_GROK_BUILD_VERSION) >= 0 &&
        identityRuleCheck?.receipt?.cfBundleShortVersionString === subject.version &&
        selectionCoversSuite === true &&
        attempt?.result === "completed",
    )
    .map((run) => run.subject.version)
    .sort(versionCompare)[0]
  const isCurrentVersion = ({ subject }: ProjectionRun): boolean =>
    !isCursorApp(subject) ||
    (grokBuildVersion === undefined
      ? subject.version === "unknown" || versionCompare(subject.version, FIRST_GROK_BUILD_VERSION) < 0
      : subject.version !== "unknown" && versionCompare(subject.version, grokBuildVersion) >= 0)
  const acceptedRuns = currentRuns.filter((run) => canSupplyCurrentCells(run) && isCurrentVersion(run))
  const acceptedRunIds = new Set(acceptedRuns.map((run) => run.runId))
  const ids = new Set<string>()
  for (const run of runs) {
    if (ids.has(run.runId)) throw new Error(`duplicate runId ${run.runId}`)
    ids.add(run.runId)
  }
  const projection: SelectedProjection = {
    contexts: {},
    versions: {},
    history: {},
    workingOriginals: {},
    table: {},
    exclusions: archivedExclusions.map((row) => ({ ...row })),
    treeSuiteId: policy.currentProbeHash,
    ...(grokBuildVersion && { grokBuildVersion }),
  }
  const table: Record<string, Record<string, ProbeStatus>> = {}
  const baselineRunIds: string[] = []
  const historyVersion = (run: ProjectionRun, recordTable = true): CurrentSelectedVersion => {
    if (!run.results || !run.catalogIds || !run.probeHash || !run.sourceRevision) {
      throw new Error(`Current run ${run.runId} lacks its sealed execution contract`)
    }
    const results = run.results
    const aggregate = aggregateCurrentResults(results, run.catalogIds)
    const counts = aggregate.counts
    const states = Object.fromEntries(results.map((result) => [result.featureId, result.status]))
    if (recordTable) table[run.runId] = states
    const { suiteRelation, suiteFreshness } = suiteRelationOf(run.probeHash, policy.currentProbeHash)
    const version: CurrentSelectedVersion = {
      schemaVersion: run.schemaVersion as 3 | 4,
      ...(run.schemaVersion === 4 ? { source: run.source } : {}),
      runId: run.runId,
      subject: run.subject,
      ...(run.observers && { observers: [...run.observers] }),
      ...(run.nonDefaultSetting && { nonDefaultSetting: run.nonDefaultSetting }),
      measuredAt: run.measuredAt,
      suiteId: run.suiteId,
      probeHash: run.probeHash,
      sourceRevision: run.sourceRevision,
      sha256: run.sha256,
      catalogIds: [...run.catalogIds],
      // Preserve the parser's result objects: its private historical facts are keyed by identity.
      results,
      suiteRelation,
      selection: run.selection,
      ...(run.selectionCoversSuite !== undefined && { selectionCoversSuite: run.selectionCoversSuite }),
      screenRecord: run.screenRecord,
      readRaw: run.readRaw,
      ...(run.readArtifact && { readArtifact: run.readArtifact }),
      ...(run.readTextArtifact && { readTextArtifact: run.readTextArtifact }),
      ...(run.traceMemo && { traceMemo: run.traceMemo }),
      ...(run.identityRuleCheck && { identityRuleCheck: run.identityRuleCheck }),
      suiteFreshness,
      counts,
      // D132 B (#30917): numerator and denominator come from the ONE fold, so both cover the same
      // graded ids (264 for a current 273-row run). Never recompute either from the raw catalogue.
      score: { supported: aggregate.supported, all: aggregate.denominator },
      complete: aggregate.complete,
    }
    return version
  }
  for (const run of currentRuns) {
    const version = historyVersion(run)
    const stem = `${run.subject.kind}:${run.subject.id}`
    const key = projectedContextKey(run.subject, contexts.get(stem)?.size ?? 0)
    ;(projection.history[key] ??= []).push(version)
    ;(projection.versions[key] ??= []).push(version)
  }
  // A supplement joins its default context's history (so its cell's origin resolves) and the per-run table, never
  // `versions` or the context count. Without exactly one default context to supplement, it fills nothing.
  const supplements: SupplementInput[] = []
  for (const run of supplementRuns) {
    const supplement = supplementOf(run.subject)
    if (!supplement || run.schemaVersion !== 4) continue
    const defaultRuns = acceptedRuns.filter((candidate) => isDefaultOf(candidate.subject, run.subject))
    const keyOf = (candidate: Pick<ProjectionRun, "subject">) =>
      projectedContextKey(
        candidate.subject,
        contexts.get(`${candidate.subject.kind}:${candidate.subject.id}`)?.size ?? 0,
      )
    let defaults = [...new Set(defaultRuns.map(keyOf))]
    if (defaults.length > 1) {
      const samePass = defaultRuns.filter((candidate) => isSameSupplementPass(candidate, run))
      // Measured on its own later: it belongs to the setup it was started like, its one setting aside (#34529).
      const beside = samePass.length > 0 ? samePass : defaultRuns.filter((c) => isSameLaunchBut(c.subject, run.subject))
      defaults = [...new Set(beside.map(keyOf))]
    }
    const [key] = defaults
    if (defaults.length !== 1 || !key) {
      policy.log?.(
        `supplement ${run.runId} (${supplement.name}) has ${defaults.length} default contexts; it fills nothing`,
      )
      continue
    }
    ;(projection.history[key] ??= []).push(historyVersion(run))
    supplements.push({ run, supplement, contextKey: key })
  }
  const rank = (version: CurrentSelectedVersion): number => (version.suiteRelation === "tree" ? 1 : 0)
  for (const [key, versions] of Object.entries(projection.versions)) {
    versions.sort(
      (a, b) =>
        versionCompare(b.subject.version, a.subject.version) ||
        Number(acceptedRunIds.has(b.runId)) - Number(acceptedRunIds.has(a.runId)) ||
        rank(b) - rank(a) ||
        Date.parse(b.measuredAt) - Date.parse(a.measuredAt) ||
        b.runId.localeCompare(a.runId),
    )
    // Original versions retain their display order. Only an explicit historical baseline supplies
    // untouched cells; selected attempts are folded independently by their recorded start below.
    const baseline = versions.find((version) => version.selection === undefined && acceptedRunIds.has(version.runId))
    if (baseline) baselineRunIds.push(baseline.runId)
    const unique = versions.filter(
      (version, index) => versions.findIndex((entry) => entry.subject.version === version.subject.version) === index,
    )
    projection.versions[key] = unique
  }
  const admitted = admittedContextKeys(projection.versions)
  const workingRuns = (policy.workingRuns ?? []).map((run) =>
    workingRunCoverage(projectionRun(run), policy.currentManifest),
  )
  for (const run of workingRuns) {
    // A working run keeps its admitted subject's key, so its original resolves under the same context
    // the composed row cites. It never enters `table`, `versions` or `history`.
    const key = workingSubjectKey(admitted, run.subject)
    ;(projection.workingOriginals[key] ??= []).push(historyVersion(run, false))
  }
  return {
    ...projection,
    table,
    contexts: composeContextSummaries(
      acceptedRuns,
      baselineRunIds,
      workingRuns.filter((run) => canSupplyCurrentCells(run) && isCurrentVersion(run)),
      policy.workingAttempts ?? [],
      catalogIds,
      admitted,
      policy.log,
      supplements,
      policy.reopened ?? [],
      policy.derived ?? DERIVED_ROWS,
      policy.onProgress,
      policy.appOnly ?? catalogAppOnly(),
      policy.entryHashes,
      policy.currentManifest,
      policy.collectorRuntimeTarget,
    ),
  }
}

/**
 * Every witness of a reopened row is a run the projection read, citing the row's feature at that assertion index; one
 * without an index holds the withdrawn grade itself.
 */
function checkReopenedWitnesses(rows: readonly ReopenedCell[], runs: readonly ProjectionRun[]): void {
  const byId = new Map(runs.map((run) => [run.runId, run]))
  for (const row of rows) {
    for (const { runId, assertionIndex } of row.witnesses) {
      const run = byId.get(runId)
      if (!run) throw new Error(`Reopened cell ${cellLabel(row)} cites witness run ${runId}, which is not placed`)
      if (assertionIndex === undefined) {
        const status = run.results?.find((entry) => entry.featureId === row.featureId)?.status ?? "nothing"
        if (status !== row.graded) {
          throw new Error(
            `Reopened cell ${cellLabel(row)} cites ${runId} for ${row.graded}, but that run says ${status}`,
          )
        }
        continue
      }
      const assertion = run.assertions[assertionIndex]
      if (assertion?.featureId !== row.featureId) {
        throw new Error(
          `Reopened cell ${cellLabel(row)} cites ${runId} assertion ${assertionIndex}, which is ${
            assertion ? `for ${assertion.featureId}` : "absent"
          }`,
        )
      }
    }
  }
}

type EntryHashes = (suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined

/**
 * #44175 (@cto 5af8407b): whether a run's suite defines this feature's test differently from every listed suite. A hash
 * missing on either side is not a proven change.
 */
function asksDifferently(
  run: Pick<ProjectionRun, "runId" | "suiteId">,
  featureId: string,
  suiteIds: readonly string[],
  entryHashes: EntryHashes | undefined,
): boolean {
  const own = entryHashes?.(run.suiteId, run.runId)?.[featureId]
  if (!own) return false
  return suiteIds.every((suiteId) => {
    const listed = entryHashes?.(suiteId, run.runId)?.[featureId]
    return listed !== undefined && listed !== own
  })
}

/**
 * Read the reopened rows into one context's cells (#33164). A row whose cell this context grades as the row's withdrawn
 * grade reopens it: the feature result reads probe-todo with the row's words; result, run and origin stay. A
 * remeasured row whose cell is graded under a suite it does not name is stale and throws, unless that suite asks the
 * row differently (`asksDifferently`): then the grade answers the new question and stands, and the row keeps
 * withdrawing the old one wherever an older version or setup still has it. The caller throws, once every context is
 * read, so the refusal can name the answers a deletion would publish again (#48382).
 */
function applyReopened(
  contextKey: string,
  cells: Record<string, SelectedContextCell>,
  subject: ProbeSubject | undefined,
  rows: readonly ReopenedCell[],
  applied: Map<ReopenedCell, string[]>,
  stale: Array<{ row: ReopenedCell; graded: string }>,
  entryHashes: EntryHashes | undefined,
): void {
  if (!subject) return
  const withdrew = (row: ReopenedCell, version: string, runId: string) =>
    applied.set(row, [...(applied.get(row) ?? []), `${version} (run ${runId})`])
  for (const row of rows) {
    if (row.kind !== subject.kind || row.id !== subject.id || row.os !== subject.os) continue
    const cell = cells[row.featureId]
    const featureResult = cell?.featureResult
    if (!cell) continue
    if (featureResult?.status !== row.graded) {
      // 34691: the row withdraws the grade this cell shows only as history, so that history is qualified, never shown
      // as a valid decision. A remeasured row naming other suites leaves it unmatched, and the check below throws.
      const history = cell.priorDecision
      if (
        history?.status === row.graded &&
        (row.exit.kind !== "remeasured" || row.exit.suiteIds.includes(history.suiteId))
      ) {
        cells[row.featureId] = {
          ...cell,
          priorDecision: {
            ...history,
            reopened: { reason: row.reason, reopenedOn: row.reopenedOn, exit: row.exit.kind },
          },
        }
        withdrew(row, history.version, history.runId)
      }
      continue
    }
    if (row.exit.kind === "remeasured" && !row.exit.suiteIds.includes(cell.run.suiteId)) {
      if (asksDifferently(cell.run, row.featureId, row.exit.suiteIds, entryHashes)) continue
      stale.push({
        row,
        graded: `${row.graded} in ${contextKey} by run ${cell.run.runId} under suite ${cell.run.suiteId}`,
      })
      continue
    }
    cells[row.featureId] = {
      ...cell,
      featureResult: { ...featureResult, status: "probe-todo", strength: null },
      reopened: { reason: row.reason, reopenedOn: row.reopenedOn, exit: row.exit.kind },
    }
    withdrew(row, cell.run.subject.version, cell.run.runId)
  }
}

/**
 * #39007 (@cpo/term 2026-11-27): a pass graded under a criterion this build has since tightened is not a decided
 * result. When a newer attempt on the cell did not decide it, the row's catalogue entry differs between the two
 * suites, and the versions match, the verdict no longer publishes: the feature result reads To do and the superseded
 * verdict is kept as history. Every other unfinished attempt leaves the decided cell alone.
 */
function tightenedSupersedes(
  run: ProjectionRun,
  featureId: string,
  cell: SelectedContextCell,
  entryHashes: ((suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined) | undefined,
): SelectedContextCell | null {
  const featureResult = cell.featureResult
  if (!entryHashes || !featureResult) return null
  const status = featureResult.status
  if (!DECIDED_STATUSES.has(status)) return null
  if (cell.run.subject.version !== run.subject.version) return null
  const priorSuite = cell.run.probeHash
  if (!priorSuite || !run.probeHash || priorSuite === run.probeHash) return null
  if (Date.parse(run.measuredAt) <= Date.parse(cell.run.measuredAt)) return null
  const before = entryHashes(priorSuite, cell.run.runId)?.[featureId]
  const after = entryHashes(run.probeHash, run.runId)?.[featureId]
  // A suite that records no entry hash cannot say the criterion changed: the decided cell stands.
  if (!before || !after || before === after) return null
  return {
    ...cell,
    featureResult: { ...featureResult, status: "probe-todo", strength: null },
    supersededDecision: {
      runId: cell.origin.runId,
      suiteId: cell.run.suiteId,
      measuredAt: cell.run.measuredAt,
      status,
    },
  }
}

/**
 * #39007: withdraw every decided cell a newer attempt left undecided, using the rule on `tightenedSupersedes`. The
 * attempt sets are `noOutputIds`: rows the run selected and emitted no result for, which includes a run that started
 * and crashed partway, and a recorded selection with no recorded attempt. Such a run withdraws the decided cells of
 * the rows it selected; a row it never selected, an unchanged entry hash, a version mismatch, or an attempt older
 * than the verdict leaves the decided cell alone.
 */
function applySuperseded(
  cells: Record<string, SelectedContextCell>,
  attempts: readonly SelectedContextAttempt[],
  candidates: readonly ProjectionRun[],
  entryHashes: ((suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined) | undefined,
): string[] {
  const said: string[] = []
  if (!entryHashes) return said
  const runs = new Map(candidates.map((run) => [run.runId, run]))
  for (const attempt of attempts) {
    const run = runs.get(attempt.runId)
    if (!run?.probeHash) continue
    for (const featureId of attempt.noOutputIds) {
      const cell = cells[featureId]
      if (!cell) continue
      const superseded = tightenedSupersedes(run, featureId, cell, entryHashes)
      if (!superseded) continue
      cells[featureId] = superseded
      said.push(
        `superseded ${run.subject.id} ${featureId}: ${superseded.supersededDecision?.status} under suite ${String(superseded.supersededDecision?.suiteId).slice(0, 12)} no longer publishes; the criterion changed and run ${run.runId.slice(0, 8)} did not decide it`,
      )
    }
  }
  return said
}

/** One composition within projectResults; all immutable public run objects remain separate. */
function compareContextAttempts(
  a: Pick<SelectedContextAttempt, "runId" | "attempt">,
  b: Pick<SelectedContextAttempt, "runId" | "attempt">,
): number {
  const left = a.attempt?.startedAt
  const right = b.attempt?.startedAt
  if (left === undefined || right === undefined) {
    return left === right ? a.runId.localeCompare(b.runId) : left === undefined ? 1 : -1
  }
  return Date.parse(left) - Date.parse(right) || a.runId.localeCompare(b.runId)
}

/**
 * The one suite comparison: a run on the tree's probe hash is "tree", any other is "older". Its label
 * (`older suite <hash>`) is what the site shows and what the selection file carries (33109).
 */
export function suiteRelationOf(
  probeHash: string,
  treeSuiteId: string,
): { suiteRelation: SuiteRelation; suiteFreshness: string } {
  const suiteRelation: SuiteRelation = probeHash === treeSuiteId ? "tree" : "older"
  return { suiteRelation, suiteFreshness: `${suiteRelation} suite ${probeHash}` }
}

/** Resolve one immutable original within its canonical context; working inputs stay private. */
export function originalRunFor<T extends Pick<CurrentSelectedVersion, "runId">>(
  projection: {
    history: Readonly<Record<string, readonly T[]>>
    workingOriginals?: Readonly<Record<string, readonly T[]>>
  },
  contextKey: string,
  runId: string,
): T {
  const run =
    projection.history[contextKey]?.find((original) => original.runId === runId) ??
    projection.workingOriginals?.[contextKey]?.find((original) => original.runId === runId)
  if (!run) {
    throw new Error(
      `Context ${contextKey} names missing original run ${runId}: it is in neither the admitted history nor this read's working inputs`,
    )
  }
  return run
}

function composeContextSummaries(
  acceptedRuns: readonly ProjectionRun[],
  baselineRunIds: readonly string[],
  workingRuns: readonly ProjectionRun[],
  workingAttempts: readonly SelectedAttemptInput[],
  catalogIds: readonly string[],
  contextKeys: ReadonlyMap<string, string>,
  log?: (line: string) => void,
  supplements: readonly SupplementInput[] = [],
  reopened: readonly ReopenedCell[] = [],
  derivedPairs: readonly DerivedRow[] = DERIVED_ROWS,
  onProgress?: (completed: number, total: number) => void,
  appOnlyRows: ReadonlyMap<string, AppOnlyDeclaration> = catalogAppOnly(),
  entryHashes?: (suiteId: string, runId: string) => Readonly<Record<string, string>> | undefined,
  currentManifest?: ProbeSuiteManifest,
  collectorRuntimeTarget?: CollectorRuntimeTarget,
): Record<string, SelectedContextSummary> {
  const reopenedApplied = new Map<ReopenedCell, string[]>()
  const reopenedStale: Array<{ row: ReopenedCell; graded: string }> = []
  const runsById = new Map<string, ProjectionRun>()
  for (const run of [...acceptedRuns, ...workingRuns]) {
    // A pass may cite its original draft and its sealed admitted snapshot: one run, different
    // envelopes. Keep the admitted immutable owner; both input paths remain report evidence.
    if (!runsById.has(run.runId)) runsById.set(run.runId, run)
  }
  const runs = [...runsById.values()]
  const heldWitnesses = supportedSuites(runs, HELD_NEGATIVES)
  const baselineIds = new Set(baselineRunIds)
  const workingIds = new Set(workingRuns.map((run) => run.runId))
  // Working inputs cannot rename an admitted key; see workingSubjectKey.
  const keyFor = (run: ProjectionRun): string => workingSubjectKey(contextKeys, run.subject)
  const groups = new Map<string, ProjectionRun[]>()
  for (const run of runs) {
    const key = keyFor(run)
    groups.set(key, [...(groups.get(key) ?? []), run])
  }
  const attemptsByContext = new Map<string, SelectedAttemptInput[]>()
  for (const input of workingAttempts) {
    const declared = input.context
    const matches = [...groups].filter(([, candidates]) =>
      candidates.some((run) => {
        if (run.subject.kind !== declared.kind || run.subject.id !== declared.terminalId) return false
        if (declared.kind !== "lib" && run.subject.os !== declared.os) return false
        return Object.entries(input.intendedSubject).every(
          ([key, value]) => value === undefined || run.subject[key as keyof ProbeSubject] === value,
        )
      }),
    )
    const explicit = matches.filter(([, candidates]) => candidates.some((run) => workingIds.has(run.runId)))
    const candidates = explicit.length > 0 ? explicit : matches
    // Unmeasured or ambiguous configurations retain the declared context; no subject is invented.
    const [only] = candidates
    const key = candidates.length === 1 && only ? only[0] : declared.context
    if (!groups.has(key)) groups.set(key, [])
    attemptsByContext.set(key, [...(attemptsByContext.get(key) ?? []), input])
  }
  const summaries: Record<string, SelectedContextSummary> = {}
  let composedContexts = 0
  for (const [contextKey, candidates] of groups) {
    composedContexts += 1
    onProgress?.(composedContexts, groups.size)
    const cells: Record<string, SelectedContextCell> = {}
    const ids = [...new Set(candidates.flatMap((run) => run.catalogIds ?? []))]
    // No measured run exists for a pre-start refusal: the explicit catalogue remains visible as
    // missingIds/TODO counts, without manufacturing ProbeResult or subject records.
    const viewIds = ids.length ? ids : [...catalogIds]
    const chosenBaselines = candidates.filter((run) => baselineIds.has(run.runId))
    const baselines = [
      // Keep independent methods from the chosen subject version, with its preferred baseline last.
      ...candidates
        .filter(
          (run) =>
            !baselineIds.has(run.runId) &&
            !workingIds.has(run.runId) &&
            run.selection === undefined &&
            chosenBaselines.some((baseline) => baseline.subject.version === run.subject.version),
        )
        .sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt) || a.runId.localeCompare(b.runId)),
      ...chosenBaselines,
      ...candidates.filter((run) => workingIds.has(run.runId) && run.selection === undefined),
    ]
    const currentMethods = new Map<
      string,
      {
        version: string
        suite: string | null
        probes: Map<string, { method: ProbeMethod | null; run: ProjectionRun; result: ProbeResult }>
      }
    >()
    const decided = DECIDED_STATUSES
    const keptStreak = new Map<string, number>()
    let keptCount = 0
    const keptDecidedCell = (run: ProjectionRun, result: ProbeResult): boolean => {
      const gap = hostGapOf(run, result)
      // #45070 (@cto d54497f6): a host gap carries only an OPEN row. A probe-invalid, a criterion change or any
      // decided/unknown outcome still withdraws the older verdict.
      const carriesGap = gap !== undefined && result.status === "probe-todo"
      if (!isHarnessOutcome(result.harnessOutcome) && !carriesGap) {
        keptStreak.delete(result.featureId)
        return false
      }
      const prior = cells[result.featureId]
      const priorStatus = prior?.featureResult?.status ?? prior?.result.status
      // #39690 (@cto f3daf139): an instrument-limit outcome also holds across a moved suite, but only while both runs
      // record the same digest for this cell's own probe (ruling 34691, per probe). No digest on either run holds nothing.
      const sameProbe =
        prior !== undefined &&
        prior.run.subject.version === run.subject.version &&
        (prior.run.probeHash === run.probeHash || (carriesGap && sameProbeDigest(prior.run, run, result.featureId)))
      if (!prior || !sameProbe || priorStatus === undefined || !decided.has(priorStatus)) {
        if (prior && !sameProbe) {
          log?.(
            `placed ${run.subject.id} ${result.featureId} ${gap === undefined ? `harness ${result.harnessOutcome}` : `unmeasured (${gap})`} because the probe changed`,
          )
        }
        keptStreak.delete(result.featureId)
        return false
      }
      const streak = (keptStreak.get(result.featureId) ?? 0) + 1
      keptStreak.set(result.featureId, streak)
      keptCount += 1
      cells[result.featureId] = {
        ...prior,
        refusedAttempt: {
          runId: run.runId,
          resultId: result.featureId,
          measuredAt: run.measuredAt,
          // A host-gap refusal keeps its typed code and carries no harness outcome: nothing of the harness finished
          // or failed (@cto d54497f6). A harness outcome keeps its own reading (@cto f3daf139).
          ...(result.harnessOutcome !== undefined && { harnessOutcome: result.harnessOutcome }),
          ...(carriesGap && { hostGap: gap }),
        },
      }
      if (gap !== undefined) {
        log?.(`held ${run.subject.id} ${result.featureId} ${priorStatus} (${gap}: ${result.reason ?? ""})`)
        const comparison = helperComparison(prior.run, run, result.featureId)
        if (comparison !== undefined) {
          const reason = comparison.kind === "changed" ? "across helper change" : "with unknown helper comparison"
          log?.(`held ${reason} ${run.subject.id} ${result.featureId} ${comparison.detail}`)
        }
      }
      log?.(
        `kept ${run.subject.id} ${result.featureId} ${priorStatus} refused ${gap ?? result.harnessOutcome} from ${run.runId} streak ${streak}${streak >= 3 ? " needs its own issue" : ""}`,
      )
      return true
    }
    // 34691: the history a harness outcome about to replace this cell carries. Only a same-version refusal under
    // another suite records one, from the decided cell it replaces or, after an earlier such refusal, that refusal's
    // own history. A real result, a version change or no prior cell records none, so remember() drops it.
    const priorDecisionOf = (run: ProjectionRun, result: ProbeResult): PriorDecision | undefined => {
      if (!isHarnessOutcome(result.harnessOutcome)) return undefined
      const prior = cells[result.featureId]
      const version = run.subject.version
      if (!prior || version.trim() === "" || prior.run.subject.version !== version) return undefined
      if (prior.priorDecision) return prior.priorDecision
      const priorStatus = prior.featureResult?.status ?? prior.result.status
      if (prior.run.probeHash === run.probeHash || !decided.has(priorStatus)) return undefined
      return {
        runId: prior.origin.runId,
        resultId: prior.origin.resultId,
        status: priorStatus,
        version,
        suiteId: prior.run.suiteId,
        measuredAt: prior.run.measuredAt,
      }
    }
    /**
     * #45464 (@cpo/term b8cdd3cc, @cto e5d7caad): inside one context a newer attempt that did not decide the row
     * leaves a standing decided result alone while it runs the SAME TEST. Per test, not per suite (@cpo/term
     * be17315d): the same catalogue criterion for this row (entry hashes, as tightenedSupersedes reads them) and
     * the same probe code — the run-wide probe hash, or else the per-row module-graph closure both runs record with
     * one closureVersion and one value (that closure covers the defining file and its probe-defs imports). A run
     * that lacks the record leaves the sameness unknown, and unknown is not sameness: the newer attempt withdraws
     * the older result. A newer probe-invalid is evidence against the row and still displaces the result.
     */
    const keepsDecidedAgainstOpen = (
      prior: SelectedContextCell | undefined,
      run: ProjectionRun,
      result: ProbeResult,
    ): boolean => {
      if (!prior) return false
      const priorStatus = prior.featureResult?.status ?? prior.result.status
      if (!decided.has(priorStatus)) return false
      if (result.status === "probe-invalid" || decided.has(result.status)) return false
      if (prior.run.subject.version !== run.subject.version) return false
      if (Date.parse(run.measuredAt) <= Date.parse(prior.run.measuredAt)) return false
      // Another method is more evidence for the row, not a withdrawal of this one: only the same method may be held.
      const methodOf = (owner: ProjectionRun, probe: ProbeResult): ProbeMethod | null => {
        const classification = classifyResultMethod(probe, owner.subject, owner.assertions)
        return classification.kind === "method" ? classification.method : null
      }
      if (methodOf(prior.run, prior.result) !== methodOf(run, result)) return false
      if (!entryHashes) return false
      const before = prior.run.probeHash
        ? entryHashes(prior.run.probeHash, prior.run.runId)?.[result.featureId]
        : undefined
      const after = run.probeHash ? entryHashes(run.probeHash, run.runId)?.[result.featureId] : undefined
      // A criterion this row's suites cannot compare is not a proven change; the older result is not held on a guess.
      if (!before || !after || before !== after) return false
      if (prior.run.probeHash && prior.run.probeHash === run.probeHash) return true
      const priorDigest = prior.run.probeDigests?.get(result.featureId)
      const runDigest = run.probeDigests?.get(result.featureId)
      if (priorDigest?.closure === undefined || runDigest?.closure === undefined) return false
      if ((priorDigest.closureVersion ?? 1) !== (runDigest.closureVersion ?? 1)) return false
      return priorDigest.closure === runDigest.closure
    }
    const remember = (run: ProjectionRun, result: ProbeResult): void => {
      const classification = classifyResultMethod(result, run.subject, run.assertions)
      const method = classification.kind === "method" ? classification.method : null
      const prior = currentMethods.get(result.featureId)
      // Static source and Bun equality cannot attest to packages loaded outside the bundle.
      // Keep the existing same-suite path until the resource owner binds those bytes to each run.
      // Missing historical source/runtime facts already have their own per-cell comparison;
      // report resources only for otherwise matching candidates, not every historical replacement.
      const runtime = run.collectorRuntime
      if (
        prior?.version === run.subject.version &&
        prior.suite !== run.probeHash &&
        method !== null &&
        runtime &&
        sourceComparisonOf(run, result.featureId, currentManifest).state === "current"
      ) {
        const runIds = [
          ...new Set(
            [...prior.probes.values()]
              .filter(
                (entry) =>
                  entry.method !== null &&
                  sourceComparisonOf(entry.run, result.featureId, currentManifest).state === "current" &&
                  collectorRuntimeFields.every((key) => entry.run.collectorRuntime?.[key] === runtime[key]),
              )
              .map((entry) => entry.run.runId),
          ),
        ]
        if (runIds.length > 0) {
          log?.(
            `${run.runId} ${result.featureId}: cannot reuse methods from ${runIds.join(", ")} across suites; external resources not recorded`,
          )
        }
      }
      // Unmapped/open attempts, subject-version changes and new suites replace historical methods.
      const probes =
        prior?.version === run.subject.version &&
        prior.suite === run.probeHash &&
        method !== null &&
        ![...prior.probes.values()].some((entry) => entry.method === null)
          ? prior.probes
          : new Map<string, { method: ProbeMethod | null; run: ProjectionRun; result: ProbeResult }>()
      // #38544 (@cto d394f157): distinct Nix binary store hashes merged into one context stay
      // distinct entries within the same suite so a grade disagreement surfaces as probe-conflict.
      const rebuildHash = binaryStoreHash(run.subject.config)
      probes.set(`${method ?? "unobserved"}@${rebuildHash}`, { method, run, result })
      currentMethods.set(result.featureId, { version: run.subject.version, suite: run.probeHash, probes })
      const distinctHashes = new Set([...probes.values()].map((entry) => binaryStoreHash(entry.run.subject.config)))
      const currentProbes = [...probes.values()].map((probe) => {
        const hash = binaryStoreHash(probe.run.subject.config)
        const suffix = distinctHashes.size > 1 && hash ? `@${hash.slice(0, 8)}` : ""
        return {
          ...probe,
          probeId: `${result.featureId}:${probe.method ?? "unobserved"}${suffix}`,
        }
      })
      const featureResult = computeFeatureResults(
        currentProbes.map((probe) => ({
          featureId: result.featureId,
          probeId: probe.probeId,
          method: probe.method,
          status: probe.result.status,
        })),
        [result.featureId],
      )[result.featureId]
      const representative = featureResult?.probeId
        ? currentProbes.find((probe) => probe.probeId === featureResult.probeId)
        : { run, result }
      if (!representative) {
        throw new Error(`Feature ${result.featureId} selects missing current probe ${featureResult?.probeId}`)
      }
      const history = reflowHistoryOf(representative.run, representative.result)
      cells[result.featureId] = {
        origin: { runId: representative.run.runId, resultId: result.featureId },
        run: representative.run,
        result: representative.result,
        ...(featureResult && { featureResult }),
        ...(history && { history }),
      }
    }
    for (const run of baselines) {
      if (!run.results) throw new Error(`Run ${run.runId} has no stored current results`)
      for (const result of run.results) remember(run, result)
    }
    const selected = candidates.flatMap((run) => {
      const selection = run.selection
      return selection ? [{ runId: run.runId, run, selection, attempt: run.attempt }] : []
    })
    selected.sort(compareContextAttempts)
    const attempts: SelectedContextAttempt[] = []
    for (const { run, selection, attempt } of selected) {
      if (!run.results) throw new Error(`Run ${run.runId} has no stored current results`)
      const results = run.results
      // A real initialized TODO is useful missing-evidence data when no prior cell exists; it
      // never replaces a prior cell and never becomes an emitted measurement.
      for (const result of results) {
        if (!cells[result.featureId] && result.attempt.scope === "none") remember(run, result)
      }
      const emitted = new Map(results.filter((result) => result.attempt.scope !== "none").map((r) => [r.featureId, r]))
      const noOutputIds: string[] = []
      for (const id of selection.ids) {
        const result = emitted.get(id)
        if (!result || attempt?.startedAt === undefined) noOutputIds.push(id)
        else if (keptDecidedCell(run, result)) continue
        else if (keepsDecidedAgainstOpen(cells[result.featureId], run, result)) continue
        else {
          const history = priorDecisionOf(run, result)
          remember(run, result)
          const placed = cells[result.featureId]
          if (history && placed) cells[result.featureId] = { ...placed, priorDecision: history }
        }
      }
      attempts.push({ runId: run.runId, path: run.path, selection, attempt, noOutputIds })
    }
    for (const input of attemptsByContext.get(contextKey) ?? []) {
      if (attempts.some((attempt) => attempt.runId === input.runId)) continue
      const selection = readCollectorSelection(input.rawReplies)
      if (selection) {
        attempts.push({
          runId: input.runId,
          path: input.path,
          selection,
          attempt: readCollectorAttempt(input.rawReplies),
          noOutputIds: [...selection.ids],
        })
      }
    }
    attempts.sort(compareContextAttempts)
    const contextSupplements = supplements.filter((input) => input.contextKey === contextKey)
    const supplementFilled = applySupplements(cells, contextSupplements, decided)
    applyReopened(contextKey, cells, candidates[0]?.subject, reopened, reopenedApplied, reopenedStale, entryHashes)
    // #39007 (@cpo/term 2026-11-27): an attempt that ran the row and did not decide it supersedes a verdict graded
    // under a criterion this build has since tightened. Runs after reopening so a withdrawn grade is not superseded.
    for (const line of applySuperseded(cells, attempts, candidates, entryHashes)) log?.(line)
    // Before derivation, so a held child can still read its parent's refusal (#33034, @cto edab7573).
    applyHeld(cells, HELD_NEGATIVES, heldWitnesses)
    // After reopening and holding, before derivation, so a demoted parent derives nothing (#33665, @cto fccc41a9).
    // Placed runs only: a working run is never an outer reading (@cto 0f1274ed condition 4).
    const outerAbsentRefusals = applyOuterAbsent(contextKey, cells, acceptedRuns)
    for (const refusal of outerAbsentRefusals) log?.(refusal)
    for (const [featureId, cell] of Object.entries(cells)) {
      if (!cell.featureResult || !decided.has(cell.featureResult.status)) continue
      const reason = cell.run.windowsConsoleHolds?.get(featureId)
      if (reason === undefined) continue
      cells[featureId] = {
        ...cell,
        featureResult: { ...cell.featureResult, status: "probe-todo", strength: null },
        windowsConsoleHold: reason,
      }
    }
    // After reopening, so a reopened parent reads probe-todo and entails nothing (#33019, @cto 6588ac5f).
    const derivedIds = applyDerived(contextKey, cells, derivedPairs)
    // Last: App only labels a library cell; it decides no other cell and stays out of the counts (#38772).
    const appOnlyIds = applyAppOnly(cells, candidates[0]?.subject, appOnlyRows, viewIds)
    const hiddenSupplementAnswers = findHiddenSupplementAnswers(cells, candidates, contextSupplements, decided)
    const appOnlySet = new Set(appOnlyIds)
    for (const [featureId, cell] of Object.entries(cells)) {
      cell.sourceComparison = sourceComparisonOf(cell.run, featureId, currentManifest)
      cell.runtimeComparison = runtimeComparisonOf(cell.run, collectorRuntimeTarget)
    }
    const contributing = new Set(
      [...currentMethods.values()].flatMap(({ probes }) => [...probes.values()].map(({ run }) => run.runId)),
    )
    const sourceOrder = [...baselines, ...selected.map((entry) => entry.run), ...candidates]
    const contributingRunIds = [
      ...[...new Set(sourceOrder.map((run) => run.runId))].filter((id) => contributing.has(id)),
      ...supplementFilled,
    ]
    if (keptCount > 0) log?.(`kept ${keptCount} row(s) for ${contextKey}`)
    const missingIds = viewIds.filter((id) => !cells[id])
    const aggregate = aggregateCurrentResults(
      // Environment groups have retained run metadata but no computed feature result.
      viewIds.map((featureId) => ({
        featureId,
        status: appOnlySet.has(featureId)
          ? APP_ONLY
          : (cells[featureId]?.featureResult?.status ?? cells[featureId]?.result.status ?? "probe-todo"),
        ...(cells[featureId]?.derived && { derived: cells[featureId]?.derived }),
      })),
      viewIds,
    )
    summaries[contextKey] = {
      contextKey,
      ...(candidates[0] && {
        subject: {
          kind: candidates[0].subject.kind,
          id: candidates[0].subject.id,
          os: candidates[0].subject.os,
          osVersion: candidates[0].subject.osVersion,
          outerTerminal: candidates[0].subject.outerTerminal,
          mux: candidates[0].subject.mux,
          config: maskStoreHashes(candidates[0].subject.config),
          permissions: candidates[0].subject.permissions,
        },
      }),
      catalogIds: viewIds,
      cells,
      missingIds,
      contributingRunIds,
      attempts,
      counts: aggregate.counts,
      derivedIds,
      appOnlyIds,
      byReview: aggregate.byReview,
      score: { supported: aggregate.supported, all: aggregate.denominator },
      complete: aggregate.complete,
      ...(outerAbsentRefusals.length > 0 && { outerAbsentRefusals }),
      ...(hiddenSupplementAnswers.length > 0 && { hiddenSupplementAnswers }),
    }
  }
  if (reopenedStale.length > 0) {
    throw new Error(
      reopenedStale
        .map(({ row, graded }) => {
          const older = reopenedApplied.get(row) ?? []
          return (
            `Reopened cell ${cellLabel(row)} is graded ${graded}, which the row does not name; it was re-measured, ` +
            (older.length === 0
              ? "so delete the row"
              : `but do not just delete the row: that publishes ${older.length} withdrawn answer(s) "${row.graded}" again: ${older.join(", ")}`)
          )
        })
        .join("\n"),
    )
  }
  // No silent no-match: a row that reopened nothing names a cell no context grades that way any more.
  const unmatched = reopened.filter((row) => !reopenedApplied.has(row))
  if (unmatched.length > 0) {
    throw new Error(
      `${unmatched.length} reopened row(s) match no context cell graded as withdrawn; delete or re-confirm: ${unmatched
        .map((row) => `${cellLabel(row)} (${row.graded})`)
        .join(", ")}`,
    )
  }
  return summaries
}

/**
 * Read a default context's supplements into its open cells, for their declared ids only (33119, @cto f7b7afb2). The
 * newest supplement run that emitted an id answers it, and only when that run's subject version is the open cell's.
 * A decided default cell keeps its status, reason and tests: a supplement that notes (notesDecided, or notesOnly for
 * that id) adds its marker beside it, and only one that declares replacesUntestable may stand in for an Untestable
 * one (#44175 row 8). An id a supplement declares notesOnly is never filled: Screen's two profiles and the allow
 * launch's write leave an open default cell open. An id it declares onlyOn other contexts is not read at all.
 * Returns the run ids that filled a cell, in fill order.
 */
function applySupplements(
  cells: Record<string, SelectedContextCell>,
  supplements: readonly SupplementInput[],
  decided: ReadonlySet<string>,
): string[] {
  const filled: string[] = []
  const newestFirst = [...supplements].sort(
    (a, b) => Date.parse(b.run.measuredAt) - Date.parse(a.run.measuredAt) || b.run.runId.localeCompare(a.run.runId),
  )
  const ids = [...new Set(newestFirst.flatMap(({ supplement }) => supplement.featureIds))]
  const notes = (supplement: ContextSupplement, id: string): boolean =>
    supplement.notesDecided === true ||
    [...(supplement.notesDecided || []), ...(supplement.notesOnly ?? [])].includes(id)
  for (const id of ids) {
    const prior = cells[id]
    const priorStatus = prior?.featureResult?.status ?? prior?.result.status
    const priorDecided = priorStatus !== undefined && decided.has(priorStatus)
    if (
      priorDecided &&
      !newestFirst.some(({ supplement }) => notes(supplement, id) && supplement.featureIds.includes(id))
    ) {
      continue
    }
    const matchesRow = (input: SupplementInput): boolean =>
      input.supplement.featureIds.includes(id) &&
      (input.supplement.onlyOn?.[id]?.includes(input.run.subject.id) ?? true) &&
      (prior === undefined || input.run.subject.version === prior.run.subject.version) &&
      Boolean(input.run.results?.some((result) => result.featureId === id && result.attempt.scope !== "none"))
    const canFill = !priorDecided || priorStatus === "untestable"
    // When an open (or untestable) cell has both a filling supplement (e.g. Zellij under outer Kitty allow) and a
    // newer notesOnly supplement (e.g. Zellij clipboard-read config), the filling supplement must not be shadowed.
    const source =
      (canFill
        ? newestFirst.find(
            (input) =>
              matchesRow(input) &&
              !input.supplement.notesOnly?.includes(id) &&
              (!priorDecided || input.supplement.replacesUntestable === true),
          )
        : undefined) ?? newestFirst.find(matchesRow)
    const result = source?.run.results?.find((entry) => entry.featureId === id)
    if (!source || !result) continue
    const { run, supplement } = source
    const ignoresInSilence = supplement.silentIgnore.includes(run.subject.id)
    // A non-mux no-reply publishes probe-invalid (probe-defs extensions.ts, `no-response`). On an app that may ignore
    // the setting without a word, that is the very case `notInForce` names, so it reaches the branch below (33324).
    if (!decided.has(result.status) && !(ignoresInSilence && result.status === "probe-invalid" && !priorDecided)) {
      continue
    }
    const markerFor = (targetRun: ProjectionRun, targetSupplement: ContextSupplement) => {
      const declaredDefault = targetSupplement.declaredDefaults[targetRun.subject.id]
      return {
        name: targetSupplement.name,
        qualifier:
          targetSupplement.rowQualifiers?.[id] ??
          targetSupplement.qualifiers?.[targetRun.subject.id] ??
          targetSupplement.qualifier,
        runId: targetRun.runId,
        ...(declaredDefault && { declaredDefault }),
      }
    }
    const marker = markerFor(run, supplement)
    if (priorDecided && !(prior && supplement.replacesUntestable && priorStatus === "untestable")) {
      // A decided default cell keeps its status, reason and tests: the supplement's decided status is a note only.
      if (prior && notes(supplement, id)) {
        cells[id] = { ...prior, supplement: { ...marker, filled: false, noted: result.status } }
      }
      continue
    }
    // An id the supplement only notes never fills an open default cell: its answer comes from the launch's own
    // setting (xterm's allow launch turns writing on), so the cell waits for a default measurement (#44175 row 8).
    if (supplement.notesOnly?.includes(id)) continue
    // The one decided status a supplement may replace is Untestable: it is a statement about the config the default
    // run measured (the default tmux config forwards no title), so a run under a declared config that can decide the
    // row is the deciding observation, not a note (#32593, @cto 2026-11-12 (a)). It takes a supplement that declares
    // replacesUntestable, today tmux's set-titles alone, and only its own declared ids, so no other decided row
    // moves: Screen's second profile leaves its Untestable exit row as the default measured it (@cpo/term fff8c662).
    if (result.status !== "supported" && ignoresInSilence) {
      // No reply under a setting the terminal may have ignored proves nothing unless the same launch recorded an
      // in-force read-back (#33134): the default cell stays open with the missing or contrary read-back reason. A
      // schema-4 default run records every catalog id, so a prior cell is present; were one absent, there is no cell
      // to mark and the id stays absent, which every reader already reads as probe-todo (statesFor).
      const proof =
        supplement === READ_ALLOWED && result.status === "unsupported"
          ? verifyReadAllowedInForce(run.subject.id, run.readRaw().rawReplies, supplement.notInForce)
          : { inForce: false as const, reason: supplement.notInForce }
      if (!proof.inForce) {
        if (prior) cells[id] = { ...prior, supplement: { ...marker, filled: false, open: proof.reason } }
        continue
      }
    }
    // The same one-probe fold remember() uses, so every consumer reads the filled cell as it reads any other.
    const classification = classifyResultMethod(result, run.subject, run.assertions)
    const method = classification.kind === "method" ? classification.method : null
    const featureResult = computeFeatureResults(
      [{ featureId: id, probeId: `${id}:${method ?? "unobserved"}`, method, status: result.status }],
      [id],
    )[id]
    const history = reflowHistoryOf(run, result)
    let cellSupplement: SelectedContextCell["supplement"] = { ...marker, filled: true }
    // If a separate notesOnly/notesDecided supplement (e.g. Zellij clipboard-read config) also answered this id
    // beside a non-Supported filled cell, attach its note while keeping the filling run as the cell's origin.
    if (result.status !== "supported") {
      const noting = newestFirst.find(
        (input) =>
          input.supplement !== supplement &&
          matchesRow(input) &&
          notes(input.supplement, id) &&
          input.run.subject.version === run.subject.version,
      )
      const notedResult = noting?.run.results?.find((entry) => entry.featureId === id)
      if (noting && notedResult && decided.has(notedResult.status)) {
        cellSupplement = { ...markerFor(noting.run, noting.supplement), filled: false, noted: notedResult.status }
      }
    }
    cells[id] = {
      origin: { runId: run.runId, resultId: id },
      run,
      result,
      ...(featureResult && { featureResult }),
      ...(history && { history }),
      supplement: cellSupplement,
    }
    if (!filled.includes(run.runId)) filled.push(run.runId)
  }
  return filled
}

/**
 * No silent drop of a decided supplement answer (#34529 Piece 116, @cpo/term ff55ae5e, 47297721, e467ba4a & 7686d266):
 * collects every finding where a supplement run holds a Yes, No or Untestable for a row outside its supplement's
 * `featureIds`, AND that supplement run is newer than the newest default run that really tried the row
 * (`attempt.scope !== "none"`; none = always newer), AND the context shows a different status that is open or
 * Untestable (matching statuses, such as both Untestable, hide nothing and are skipped).
 * `compatibilitySubjects` stops the build only for the picked context that the site actually shows.
 */
function findHiddenSupplementAnswers(
  cells: Readonly<Record<string, SelectedContextCell>>,
  candidates: readonly ProjectionRun[],
  contextSupplements: readonly SupplementInput[],
  decided: ReadonlySet<string>,
): HiddenSupplementAnswer[] {
  if (contextSupplements.length === 0) return []
  const newestTriedByRow = new Map<string, number>()
  for (const run of candidates) {
    const ms = Date.parse(run.measuredAt)
    for (const result of run.results ?? []) {
      if (result.attempt.scope === "none") continue
      const prev = newestTriedByRow.get(result.featureId)
      if (prev === undefined || ms > prev) newestTriedByRow.set(result.featureId, ms)
    }
  }
  const findings: HiddenSupplementAnswer[] = []
  for (const { run, supplement } of contextSupplements) {
    const allowed = new Set(supplement.featureIds)
    const supMs = Date.parse(run.measuredAt)
    for (const result of run.results ?? []) {
      if (!decided.has(result.status) || allowed.has(result.featureId)) continue
      const newestTriedMs = newestTriedByRow.get(result.featureId)
      if (newestTriedMs !== undefined && supMs <= newestTriedMs) continue
      const shown =
        cells[result.featureId]?.featureResult?.status ?? cells[result.featureId]?.result.status ?? "probe-todo"
      if (shown === result.status || (decided.has(shown) && shown !== "untestable")) continue
      findings.push({
        runId: run.runId,
        measuredAt: run.measuredAt,
        supplement: supplement.name,
        featureId: result.featureId,
        status: result.status,
        shown,
      })
    }
  }
  return findings
}

export function statesFor(
  projection: SelectedProjection,
  contextKey: string,
): Readonly<Record<string, FeatureResultStatus>> {
  const context = projection.contexts[contextKey]
  if (!context) throw new Error(`The projection classified no context ${contextKey}`)
  return Object.fromEntries(
    context.catalogIds.map((id) => [
      id,
      context.cells[id]?.featureResult?.status ?? context.cells[id]?.result.status ?? "probe-todo",
    ]),
  )
}

/**
 * Read only the exact bytes named by a digest-backed artifact reference, checked as its kind. The
 * kind table and the check are admission's own (`verifyRetainedArtifact`), so the site accepts
 * exactly what admission would place and no second PNG or UTF-8 check can drift from it.
 */
export function readVerifiedArtifact(
  contentDir: string,
  ref: string,
  sourcePath: string,
  kind: RetainedArtifactKind = "screenshot",
): Buffer {
  const rules = RETAINED_ARTIFACT_KINDS[kind]
  if (!/^sha256:[a-f0-9]{64}$/.test(ref)) fail(sourcePath, `invalid ${kind}Ref ${ref}`)
  const digest = ref.slice("sha256:".length)
  const artifactPath = join(contentDir, "artifacts", `${digest}.${rules.extension}`)
  const bytes = readStored(artifactPath)
  if (bytes === undefined) {
    fail(sourcePath, `missing ${rules.noun.toLowerCase()} artifact ${artifactPath}: not in the checkout, not in Git`)
  }
  try {
    verifyRetainedArtifact(kind, bytes, ref, artifactPath)
  } catch (error) {
    fail(sourcePath, error instanceof Error ? error.message : String(error))
  }
  return bytes
}

/** Validate all referenced screenshots; the accepted artifactDir option has no write side effect. */
const ARCHIVED_EXCLUSIONS_FILE = "archived-exclusions.json"

/**
 * The archived admission refusals of legacy runs, carried as data (#30759 AC3, @cto 2026-10-23).
 *
 * The historical projection that assessed these runs is gone, so these rows are frozen facts, not a
 * re-assessment: their order and duplicates are exactly what that reader emitted, and the published
 * list is these rows followed by whatever the current reading refuses. Regenerating them would need
 * the reader this migration removed. A missing row, a malformed row or a path escaping the content
 * root is a loud failure: the list is published (api/v3 `exclusions`, the admin report), where an
 * empty list would read as "nothing was excluded".
 */
export function loadArchivedExclusions(contentDir: string): SelectedExclusion[] {
  const path = join(contentDir, ARCHIVED_EXCLUSIONS_FILE)
  if (!existsSync(path)) fail(path, "missing archived exclusions")
  const parsed = parseJsonStrict(path, readFileSync(path, "utf8"))
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(path, "expected an object with archivedExclusions")
  }
  const rows = (parsed as Record<string, unknown>).archivedExclusions
  // An empty list is a real state (a corpus with no archived refusals); a missing FILE is not, since
  // that would silently publish "nothing was excluded" for a corpus that has them.
  if (!Array.isArray(rows)) fail(path, "archivedExclusions must be an array")
  return rows.map((value, index) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      fail(path, `row ${index} is not an object`)
    }
    const { runId, path: runPath, reason } = value as Record<string, unknown>
    if (!nonempty(runId) || !nonempty(reason)) fail(path, `row ${index} requires runId and reason`)
    if (!nonempty(runPath) || isAbsolute(runPath) || runPath.split(/[\\/]/).includes("..")) {
      fail(path, `row ${index} path must be relative to the content root`)
    }
    return { runId, path: join(contentDir, runPath), reason }
  })
}

/**
 * Build a verified artifact reader closing ONLY over primitive strings (`contentDir`, `runPath`, `kind`).
 * Creating this inline inside `loadStoredRuns`'s callback would capture `run` (the full raw `LoadedRun`
 * with `rawReplies` and `assertions`) and `suites` in the callback's lexical environment, defeating
 * `compactRun` and pinning gigabytes of raw corpus JSON in `globalThis[RESULTS_CACHE]`.
 */
export function createArtifactReader(
  contentDir: string,
  runPath: string,
  kind: "screenshot" | "text-snapshot",
): (ref: string) => Buffer {
  return (ref: string) => readVerifiedArtifact(contentDir, ref, runPath, kind)
}

/** Everything a projection needs from the corpus, read once so several projections can share one parse (#39566). */
export interface ProjectionInputs {
  contentDir: string
  currentProbeHash: string
  currentManifest?: ProbeSuiteManifest
  runs: ProjectionRun[]
  catalog: string[]
  textSnapshots: Map<string, Uint8Array>
  reopened: ReturnType<typeof loadReopenedCells>
  entryHashes: ReturnType<typeof cellEntryHashes>
  exclusions: ReturnType<typeof loadArchivedExclusions>
}

/** Whether loadStoredRuns reaches the stored run at `path` before the one at `other`: apps, multiplexers, libraries. */
function isStoredBefore(path: string, other: string): boolean {
  const rank = (one: string) => ["probes-apps", "probes-mux", "probes-libs"].indexOf(basename(dirname(one)))
  return rank(path) !== rank(other) ? rank(path) < rank(other) : basename(path) < basename(other)
}

/** What a projection keeps of one placed run, read from the corpus or just checked for it. */
function placedRun(
  contentDir: string,
  run: LoadedRun,
  readRaw: () => RunTraceFacts,
  suite: ProbeSuiteManifest | undefined,
  ruleRevision: string,
): ProjectionRun {
  const check = currentIdentityRuleCheck(run)
  // #34719: an unverified run records no identity claim, so there is none to refuse; verified and disputed runs print.
  if ("refused" in check && run.identity !== "unverified") {
    console.error(`${run.path}: current identity rule refused (${check.refused}); no trace claim`)
  }
  const selectionCoversSuite = selectionCoversCohort(
    readCollectorSelection(run.rawReplies),
    suite?.probes[run.subject.kind],
  )
  return {
    ...compactRun(run, readRaw),
    readArtifact: createArtifactReader(contentDir, run.path, "screenshot"),
    readTextArtifact: createArtifactReader(contentDir, run.path, "text-snapshot"),
    ...(selectionCoversSuite !== undefined && { selectionCoversSuite }),
    traceMemo: {},
    ...("matched" in check && {
      identityRuleCheck: { checkedAt: "build" as const, ...check.matched, ruleRevision },
    }),
  }
}

/**
 * The same inputs once `run` is placed at its own path: what a new corpus read would find, without paying for one.
 * `textSnapshots` holds the verified text artifacts the run cites.
 */
export function withPlacedRun(
  inputs: ProjectionInputs,
  run: LoadedRun,
  suite: ProbeSuiteManifest,
  textSnapshots: ReadonlyMap<string, Uint8Array>,
): ProjectionInputs {
  if (inputs.runs.some(({ runId }) => runId === run.runId)) return inputs
  const placed = placedRun(inputs.contentDir, run, () => run, suite, identityRuleRevision())
  const after = inputs.runs.findIndex((other) => isStoredBefore(run.path, other.path))
  return {
    ...inputs,
    runs: inputs.runs.toSpliced(after === -1 ? inputs.runs.length : after, 0, placed),
    textSnapshots: new Map([...inputs.textSnapshots, ...textSnapshots]),
  }
}

/**
 * Read the corpus and everything a projection derives from it, WITHOUT projecting. A caller that needs the same
 * evidence under two working-run sets (placement's before/after downgrade comparison, #39566) loads once and calls
 * projectSelectedResults twice instead of paying two whole-corpus parses for one comparison.
 */
/** The corpus the site publishes; a fixture content dir in a test is not it. */
const PUBLISHED_CONTENT_DIR = resolve(import.meta.dirname, "..", "..", "content")

/**
 * #44175 (@cto 63037797 condition 4): the stored recognized-not-tested rule in run-parser is temporary. While it
 * exists it must move at least one stored row; once every such run is re-measured it moves none, and this fails the
 * build so the rule is deleted with this check rather than left to linger.
 */
export function assertRecognizedNotTestedRuleLive(
  runs: readonly { results: readonly { criterionBranch?: string }[] }[],
): number {
  const moved = runs.reduce(
    (count, run) =>
      count + run.results.filter((result) => result.criterionBranch === RECOGNIZED_NOT_TESTED_STORED_BRANCH).length,
    0,
  )
  if (moved === 0 && runs.length > 0) {
    throw new Error(
      `readStoredRecognizedNotTested moved no stored row across ${runs.length} runs: every run with a "Recognized; effect not tested" Untestable is re-measured, so delete the rule in packages/run-parser/src/index.ts and this check`,
    )
  }
  return moved
}

export function loadProjectionInputs(
  contentDir: string,
  currentProbeHash: string,
  options: { progress?: AnalysisProgressReporter; currentManifest?: ProbeSuiteManifest } = {},
): ProjectionInputs {
  const featuresPath = join(contentDir, "features.json")
  if (!existsSync(featuresPath)) fail(featuresPath, "missing required catalog")
  const features = loadFeatures(contentDir)
  const catalog = Object.keys(features)
  // #34617: one rule fingerprint per build; each stored run is checked once against this build's identity rule.
  const ruleRevision = identityRuleRevision()
  options.progress?.phase("load-stored-runs")
  const runs = loadStoredRuns(
    contentDir,
    catalog,
    (run, readRaw, suites) =>
      placedRun(contentDir, run, readRaw, run.probeHash === null ? undefined : suites.get(run.probeHash), ruleRevision),
    (loaded, total) => options.progress?.tick(loaded, total),
  )
  if (resolve(contentDir) === PUBLISHED_CONTENT_DIR) assertRecognizedNotTestedRuleLive(runs)
  options.progress?.phase("verify-artifacts", runs.length)
  const verifiedArtifacts = new Set<string>()
  const textSnapshots = new Map<string, Uint8Array>()
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index]
    if (!run) continue
    // A screenshot is checked when placement stores it and when a card opens it (#47628); most are on no page.
    for (const ref of run.textSnapshotRefs ?? []) {
      if (verifiedArtifacts.has(`text-snapshot:${ref}`)) continue
      textSnapshots.set(ref, readVerifiedArtifact(contentDir, ref, run.path, "text-snapshot"))
      verifiedArtifacts.add(`text-snapshot:${ref}`)
      options.progress?.tick(index + 1, runs.length)
    }
    options.progress?.tick(index + 1, runs.length)
  }
  return {
    contentDir,
    currentProbeHash,
    currentManifest: options.currentManifest,
    runs,
    catalog,
    textSnapshots,
    reopened: loadReopenedCells(contentDir, features),
    entryHashes: cellEntryHashes(suiteEntryHashes(contentDir), new Map()),
    exclusions: loadArchivedExclusions(contentDir),
  }
}

/** Project inputs already read by loadProjectionInputs; the projection is a pure function of them and the options. */
export function projectSelectedResults(
  inputs: ProjectionInputs,
  options: {
    collectorRuntimeTarget?: CollectorRuntimeTarget
    workingRuns?: readonly LoadedRun[]
    workingAttempts?: readonly SelectedAttemptInput[]
    progress?: AnalysisProgressReporter
  } = {},
): SelectedProjection {
  options.progress?.phase("project-results")
  return projectResults(
    inputs.runs,
    inputs.catalog,
    {
      currentProbeHash: inputs.currentProbeHash,
      currentManifest: inputs.currentManifest,
      collectorRuntimeTarget: options.collectorRuntimeTarget,
      textSnapshots: inputs.textSnapshots,
      workingRuns: options.workingRuns,
      workingAttempts: options.workingAttempts,
      // Diagnostics go to stderr: callers such as the VitePress config loader print JSON on stdout.
      log: (line) => console.error(line),
      reopened: inputs.reopened,
      declared: inputs.declared,
      entryHashes: inputs.entryHashes,
      onProgress: (completed, total) => options.progress?.tick(completed, total),
    },
    inputs.exclusions,
  )
}

export function loadSelectedResults(
  contentDir: string,
  currentProbeHash: string,
  options: {
    currentManifest?: ProbeSuiteManifest
    collectorRuntimeTarget?: CollectorRuntimeTarget
    artifactDir?: string
    workingRuns?: readonly LoadedRun[]
    workingAttempts?: readonly SelectedAttemptInput[]
    progress?: AnalysisProgressReporter
  } = {},
): SelectedProjection {
  return projectSelectedResults(loadProjectionInputs(contentDir, currentProbeHash, options), options)
}
