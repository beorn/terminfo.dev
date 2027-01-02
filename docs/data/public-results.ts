/** The sole site/API mapping. Presentation decisions are not repository privacy controls. */
import { createHash } from "node:crypto"
import { isEnvironmentGroup } from "@terminfo/probe-defs"
import { graphemeModeQualifier } from "@terminfo/probe-defs/grapheme-mode-qualifier"
import type {
  ProbeResult,
  FeatureResultStatus,
  Observation,
  ObservationFrame,
  TextQualification,
  TextCellsObservationFrame,
} from "../../packages/probe-defs/src/types.ts"
import { classifyProjectionSetups, type CurrentResult } from "./current-results.ts"
import { gitSourceHistory, type SourceHistory } from "./source-history.ts"
import type { SetupStanding } from "./run-selection.ts"
import type { AnalysisProgressReporter } from "./analysis-progress.ts"
import {
  APP_ONLY,
  isPublishedStatus,
  publicAppOnlyReason,
  standInGrade,
  type AppCellStatus,
  type JoinedApp,
} from "./app-cells.ts"
import type { FeatureResult, RollupCounts } from "./release-scope.ts"
import {
  noResultClass,
  noResultDetailEligible,
  noResultDetailOf,
  type NoResultClass,
  type NoResultDetail,
} from "./result-categories.ts"
import { publicReopenedReason } from "./reopened-cells.ts"
import {
  publicDerivedReason,
  type DerivedMarker,
  type DerivedParentMarker,
  type DerivedPart,
  type DerivedPartsMarker,
  type PartReading,
} from "./derived-cells.ts"
import { publicHeldReason } from "./held-negatives.ts"
import { publicOuterAbsentReason, type OuterAbsentMarker } from "./mux-outer-demotion.ts"
import {
  type SelectedCell,
  type SelectedContextCell,
  type SelectedContextSummary,
  type SelectedProjection,
  type CurrentSelectedVersion,
  type SelectedVersion,
  originalRunFor,
} from "./selected-results.ts"
import { currentTrace, type CurrentTraceDocument } from "./run-trace.ts"
import type { ReflowHistory } from "./reflow-history.ts"

type PublicReview = SelectedVersion["reviews"][number]

/**
 * Why a cell has no result. For a multiplexer's "no" that its surrounding terminal shares, that is why the "no" doesn't
 * count, and not what the run read: the card said only "the result was unclear" (page review of Dec 27, #45888).
 */
const blankReason = (cell: SelectedContextCell): string =>
  (cell.outerAbsent ? publicOuterAbsentReason(cell.outerAbsent) : (cell.result.reason ?? "")).trim()
/** Missing kind retains the historical PNG shape byte for byte. */
export type PublicFrame = {
  kind?: "text-cells"
  role: ObservationFrame["role"]
  label: string
  capturedAt: number
  url: string
  sha256: string
}
type PublicImages = { screenshot?: SelectedCell["record"]["screenshot"]; frames?: PublicFrame[] }

import { unreviewedScreenshotDetails } from "../.vitepress/theme/card-explain.ts"
import {
  describeTracePanes,
  readCellTrace,
  type CellTraceExpectation,
  type LoadedCellTrace,
  type TracePaneCopy,
} from "./evidence-reader.ts"

export { describeTracePanes, readCellTrace, type CellTraceExpectation, type LoadedCellTrace, type TracePaneCopy }

export interface HistoricalCellEvidence {
  featureId: string
  observation: Pick<Observation, "featureId" | "outcome" | "reason" | "assertionType" | "note">
  record: PublicImages & { rawReply?: string; assertions: SelectedCell["record"]["assertions"] }
  review: PublicReview
  textQualification?: { url: string; sha256: string }
}

export interface HistoricalEvidenceDocument {
  version: 2
  runId: string
  runSha256: string
  cells: Record<string, HistoricalCellEvidence>
}

export interface TextQualificationDocument {
  version: 1
  runId: string
  runSha256: string
  qualification: Omit<TextQualification, "shapes"> & {
    shapes: Array<{
      shape: TextQualification["shapes"][number]["shape"]
      frames?: Array<PublicFrame & Pick<TextCellsObservationFrame, "cellDigest" | "frameDigest" | "cellRectangle">>
      reason?: string
    }>
  }
}

/** How a published cell's review reads on the page. */
export type PublicPresentation = { state: "not-reviewed" }

/** Where a displayed run's trace document lives, and the SHA-256 of its exact bytes. */
export interface TraceReceipt {
  url: string
  sha256: string
}

/** Keeps a run's trace document and cropped captures for generate-api and returns the receipt its run version carries. */
function traceReceipt(
  documents: PublicDocuments,
  captures: Map<string, string>,
  trace: ReturnType<typeof currentTrace>,
  schemaVersion: 3 | 4,
): { trace?: TraceReceipt } {
  if (!trace) return {}
  const prior = documents.get(trace.url)
  if (prior && prior.bytes !== trace.bytes) throw new Error(`Conflicting trace document ${trace.url}`)
  const actualSha256 = createHash("sha256").update(trace.bytes).digest("hex")
  for (const [featureId, cell] of Object.entries(trace.document.featureResults)) {
    const loaded = readCellTrace(trace.document, {
      schemaVersion,
      runId: trace.document.runId,
      runSha256: trace.document.runSha256,
      path: trace.url,
      featureId,
      expectedSha256: trace.sha256,
      actualSha256,
    })
    describeTracePanes(loaded)
    if (
      cell.assertionType === "screenshot" &&
      !cell.captures?.observed &&
      !cell.captures?.full &&
      !cell.captures?.textCells
    ) {
      const unreviewed = unreviewedScreenshotDetails(cell.evidence)
      if (unreviewed !== undefined) {
        console.warn(`unreviewed-method-details: ${trace.document.runId} ${featureId}: ${unreviewed}`)
      }
    }
  }
  documents.set(trace.url, { bytes: trace.bytes, document: trace.document })
  for (const [url, blobPath] of trace.captures) {
    const priorPath = captures.get(url)
    if (priorPath && priorPath !== blobPath) throw new Error(`Conflicting capture image ${url}`)
    captures.set(url, blobPath)
  }
  return { trace: { url: trace.url, sha256: trace.sha256 } }
}

/**
 * The screen size a run measured for its own terminal, from its `collector.geometry` receipt: the corroborated
 * size when the terminal's own reply agreed with the granted read, else the granted `stty size` measurement.
 * The popover prints expected positions as numbers, so this — not the words "the last column" — is the only
 * width a page may cite (#30756).
 */
function screenGeometry(receipt: string | undefined): { rows: number; cols: number } | undefined {
  if (receipt === undefined) return undefined
  const parsed = JSON.parse(receipt) as {
    grant?: { status?: string; rows?: unknown; cols?: unknown } | null
    corroboration?: { status?: string; rows?: unknown; cols?: unknown } | null
  }
  const corroborated = parsed.corroboration?.status === "agree" ? parsed.corroboration : undefined
  const granted = parsed.grant?.status === "measured" ? parsed.grant : undefined
  for (const candidate of [corroborated, granted]) {
    if (candidate === undefined) continue
    if (!Number.isSafeInteger(candidate.rows) || !Number.isSafeInteger(candidate.cols)) {
      throw new Error(`collector.geometry recorded a size without whole rows and columns: ${receipt}`)
    }
    return { rows: candidate.rows as number, cols: candidate.cols as number }
  }
  return undefined
}

/**
 * Current public results retain stored statuses; evidence remains separately publication-reviewed. #37341 Q4: only a
 * decided result is published, with its decided tests only; a result we haven't decided is absent.
 */
export interface PublicProbeResult extends Pick<
  ProbeResult,
  "featureId" | "status" | "attempt" | "tests" | "assertionType"
> {
  reason?: string
  record?: PublicImages
  presentation: PublicPresentation
}

/** #37341 Q4, D6: the counts a published document carries: its decided buckets, never the undecided keys. */
export type PublicCounts = Omit<RollupCounts, (typeof UNPUBLISHED_COUNT_KEYS)[number]>

/** The count keys a published document leaves out (#37341 D6); api.md's dated note names them. */
export const UNPUBLISHED_COUNT_KEYS = ["probe-todo", "probe-invalid", "probe-conflict"] as const

/** A count set as a published document carries it: the undecided keys are left out by name. */
export function publicCounts(counts: Readonly<Record<string, number>>): PublicCounts {
  const { "probe-todo": _todo, "probe-invalid": _invalid, "probe-conflict": _conflict, ...decided } = counts
  return decided as PublicCounts
}

export interface PublicVersion extends Omit<
  CurrentSelectedVersion,
  | "results"
  | "selection"
  | "screenRecord"
  | "readRaw"
  | "readArtifact"
  | "readTextArtifact"
  | "traceMemo"
  | "identityRuleCheck"
  | "counts"
> {
  counts: PublicCounts
  results: PublicProbeResult[]
  /** The receipt of this run's trace document; only a run a page displays has one. */
  trace?: TraceReceipt
  /** The screen size this run measured for its own terminal; absent when its receipt recorded none. */
  screen?: { rows: number; cols: number }
}

export interface PublicProjection {
  contexts: Record<string, PublicContextSummary>
  versions: Record<string, PublicVersion[]>
  history: Record<string, PublicVersion[]>
  contextCount: number
  exclusions: Array<{ runId: string; reason: string }>
}

export interface PublicCurrentResult extends Omit<CurrentResult, "selected"> {
  selected: PublicContextSummary
  states: Readonly<Record<string, AppCellStatus>>
}

/** An original run's public receipt, separate from a context's composed cells. */
export type PublicRunMetadata = Omit<PublicVersion, "results">

export type PublicFeatureResult = Omit<PublicProbeResult, "status"> &
  Pick<FeatureResult, "strength" | "conflictingProbes"> & {
    /** This cell's published verdict: the joined grade when contexts joined, else this run's stored grade. */
    status: AppCellStatus
  }

export interface PublicContextSummary extends Omit<SelectedContextSummary, "cells" | "attempts" | "counts"> {
  /** The terminal's page ("app-wezterm" for both its systems), set for the site's own pages only (probes.data.ts). */
  page?: string
  /** The context's decided buckets (#37341 Q4); `score` and `complete` stay folded over the whole catalogue. */
  counts: PublicCounts
  /**
   * The context's standing among its own app's setups: the group's newest setup, or one strictly behind it. Explicit on
   * every published context, so no reader can read an absence as current (@cto 026fd6fd rule 2).
   */
  standing: SetupStanding
  /**
   * A withdrawn cell: the sentence the page prints beside "No result", by feature id. The cell itself is absent
   * from `featureResults` because a withdrawn grade is no grade; this sentence is the one public thing it keeps.
   */
  reopened?: Readonly<Record<string, string>>
  /**
   * Why a blank cell has no result, by feature id, as one of the five classes the page turns into a sentence
   * (@chief/chat 16:23). A class, never the stored reason: @cto 760e9219 keeps that out of every public card.
   */
  noResult?: Readonly<Record<string, NoResultClass>>
  /**
   * The day an undecided cell's run measured it and the plain sentence for its reason, by feature id (#45920 A2,
   * D13, @cpo/term 25 Dec). The `unclear` class always carries it, and so does a cell whose reason is the stored
   * "Recognized; effect not tested" row. The stored reason itself is never published (@cto 760e9219).
   */
  noResultDetail?: Readonly<Record<string, NoResultDetail>>
  featureResults: Record<
    string,
    PublicFeatureResult & {
      /**
       * The joined verdict across every context that measured the same release (@cto d321729a). Present
       * only when more than one context joined; disagreements read open `probe-conflict` and stay unpublished.
       */
      joined?: { status: AppCellStatus; from: PublicFeatureGradeSource[] }
      origin: { runId: string; resultId: string }
      measuredAt: string
      suiteId: string
      suiteRelation: CurrentSelectedVersion["suiteRelation"]
      sourceComparison?: SelectedContextCell["sourceComparison"]
      runtimeComparison?: SelectedContextCell["runtimeComparison"]
      /** #45557: the history extensions.reflow measured beside this status, one of its four words; older results omit it. */
      history?: ReflowHistory
      /** Present only when a context supplement read this cell; the qualifier and declared default show beside it. */
      supplement?: SelectedContextCell["supplement"]
      /**
       * Present only when a declared pair derived this cell from its parent (#33019); `reason` says so in words. The
       * cell cites the parent's entry, which the derivation read (#37341 D5); the child's own undecided reading stays
       * in the stored run and is never published.
       */
      derived?: PublishedDerived
      /** Present only when a held negative waits for a Supported reading in its suite (#33034); `reason` says so. */
      held?: SelectedContextCell["held"]
      /** Present only when a mux input row was demoted because its outer terminal also read Unsupported (#33665, #39484). */
      outerAbsent?: OuterAbsentMarker
      /** Present only when a reviewed declaration made this open cell untestable (@cto 82a54984); `reason` says so. */
      /**
       * Present only on a library cell whose row declares App only (#38772): `status` reads app-only and `reason`
       * says why; the stored result it cites stays as measured.
       */
      appOnly?: SelectedContextCell["appOnly"]
      /**
       * Present only when this older decision was kept against a newer same-suite attempt whose harness reading did
       * not finish (34675). The cell's own status, reason and origin stay the older decision's; this names the newest
       * refused attempt, its time read from that run's own original.
       */
      refusedAttempt?: NonNullable<SelectedContextCell["refusedAttempt"]>
    }
  >
  sources: Record<string, PublicRunMetadata>
  /** Public attempt facts are flat; private paths and original outcomes remain in the canonical input. */
  attempts: Array<{ runId: string; startedAt?: string; noOutputIds: string[] }>
  /**
   * Every context joined into this app's cells, primary first, when more than one measured the same
   * app version and probe suite (@cto d321729a). Absent when the app has one context.
   */
  contexts?: string[]
}

/** One context's contribution to a joined cell's grade, for the cell that must name its contexts. */
export interface PublicFeatureGradeSource {
  context: string
  status: FeatureResultStatus
}

/**
 * One app's published summary: the primary context's identity and evidence, with every joined context's
 * grades applied. `from` names the contexts behind each cell so a page can apply rule 4; a cell whose
 * grade came from a joined context carries that context's evidence rather than the primary's.
 */
export function composeJoinedSummary(
  primary: PublicContextSummary,
  app: JoinedApp,
  contexts: Record<string, PublicContextSummary>,
): PublicContextSummary {
  if (app.contexts.length < 2) return primary
  const featureResults = { ...primary.featureResults }
  // A cell that carries another context's evidence names that context's run, so the summary carries its
  // receipt too: a reader resolves every cell as `sources[cell.origin.runId]` (docs/api.md, 33979).
  // `contributingRunIds` stays the primary's; a page matches its analysis entry on these `sources` (34533).
  const sources = { ...primary.sources }
  for (const [featureId, cell] of Object.entries(app.cells)) {
    const own = primary.featureResults[featureId]
    if (!own) continue
    // The primary's own result carries the origin, measuredAt and reason a page shows whenever the
    // primary decided; another context's result stands in only when the primary did not decide
    // (@cto c5ddabf3).
    const source = standInGrade(cell, primary.contextKey)
    const other = source ? contexts[source.context]?.featureResults[featureId] : undefined
    if (source && other && !(other.origin.runId in sources)) {
      const receipt = contexts[source.context]?.sources[other.origin.runId]
      if (!receipt) {
        throw new Error(`Joined context ${source.context} lacks source ${other.origin.runId} for ${featureId}`)
      }
      sources[other.origin.runId] = receipt
    }
    featureResults[featureId] = {
      ...(other ?? own),
      status: cell.status,
      joined: {
        status: cell.status,
        from: cell.from.map((grade) => ({ context: grade.context, status: grade.status })),
      },
    }
  }
  // One published count set: the join's. `score.all` stays the primary's graded positions, which the
  // join never adds to — a context adds evidence, never a cell (@cto d321729a).
  return {
    ...primary,
    featureResults,
    sources,
    contexts: app.contexts,
    counts: { ...app.counts },
    score: { supported: app.counts.supported, all: primary.score.all },
  }
}

type PublicDocuments = Map<
  string,
  {
    bytes: string
    document: HistoricalEvidenceDocument | TextQualificationDocument | CurrentTraceDocument
  }
>

function publicAttempt(attempt: ProbeResult["attempt"]): ProbeResult["attempt"] {
  return attempt.scope === "none" ? { scope: "none" } : { scope: attempt.scope, startedAt: attempt.startedAt }
}

/**
 * A derived marker as published: without the cell's own stored reading (#37341 Q4). A part graded from parts publishes
 * its reading only when it is decided; an undecided part publishes its name alone, since its status and reason are
 * words we haven't decided (#38772).
 */
export type PublishedDerived =
  | Omit<DerivedParentMarker, "ownStatus" | "ownReason">
  | (Omit<DerivedPartsMarker, "ownStatus" | "ownReason" | "parts"> & {
      readonly parts: readonly (PartReading | DerivedPart)[]
    })

/**
 * #37341 D5: the entry a derived cell cites is its parent's, which is what the derivation read: the parent cell of the
 * same context, measured by the run the marker names. A cell graded from parts (#38772) cites the part that decided it,
 * and every part it names must still be this context's cell from the run the marker names. Anything else refuses,
 * naming the cell.
 */
function derivedOrigin(
  key: string,
  id: string,
  derived: DerivedMarker,
  cells: Readonly<Record<string, SelectedContextCell>>,
  own: SelectedContextCell["origin"],
): SelectedContextCell["origin"] {
  if ("parts" in derived) {
    for (const part of derived.parts) {
      const cell = cells[part.feature]
      if (part.runId !== "" && cell?.origin.runId !== part.runId) {
        throw new Error(
          `${key}/${id}: graded from ${part.feature} in run ${part.runId}, but this context's ${part.feature} cell is ${cell ? `from run ${cell.origin.runId}` : "absent"}`,
        )
      }
    }
    if (derived.cites === undefined) return own
    const cited = cells[derived.cites]
    if (!cited) throw new Error(`${key}/${id}: cites ${derived.cites}, but this context has no ${derived.cites} cell`)
    return cited.origin
  }
  const parent = cells[derived.parent]
  if (!parent || parent.origin.runId !== derived.parentRunId) {
    throw new Error(
      `${key}/${id}: derived from ${derived.parent} in run ${derived.parentRunId}, but this context's ${derived.parent} cell is ${parent ? `from run ${parent.origin.runId}` : "absent"}`,
    )
  }
  return parent.origin
}

/** #37341 Q4: a derived marker as published: the child's own undecided reading stays in the stored run. */
function publishedDerived(derived: DerivedMarker): PublishedDerived {
  const { ownStatus: _ownStatus, ownReason: _ownReason, ...published } = derived
  if (!("parts" in published)) return published
  return {
    ...published,
    parts: published.parts.map((part) =>
      isPublishedStatus(part.status) ? part : { feature: part.feature, name: part.name },
    ),
  }
}

/**
 * #37341 Q4 (@cpo/term f16a5a52): the ONE place a result we haven't decided leaves the public projection. Its cell is
 * absent (so the site renders the blank it renders for no result), a joined cell names only the contexts that decided
 * it, and the counts carry the decided buckets only; `score` and `complete` stay folded over the whole catalogue.
 */
function decidedSummary(summary: PublicContextSummary): PublicContextSummary {
  const featureResults: PublicContextSummary["featureResults"] = {}
  const noResult = { ...summary.noResult }
  const noResultDetail = { ...summary.noResultDetail }
  for (const [id, cell] of Object.entries(summary.featureResults)) {
    // An App only cell is published as its label (#38772): it is no grade, so it is neither decided nor undecided.
    if (!isPublishedStatus(cell.status) && cell.status !== APP_ONLY) {
      // Two runs decided the cell differently, or a newer one could not repeat it: "Not tested yet" is untrue (#34529).
      if (cell.joined && cell.joined.from.filter((grade) => isPublishedStatus(grade.status)).length > 1) {
        noResult[id] = "disagree"
        delete noResultDetail[id]
      } else if (cell.joined && summary.reopened?.[id] === undefined) noResult[id] ??= "fault"
      continue
    }
    featureResults[id] = cell.joined
      ? {
          ...cell,
          joined: { ...cell.joined, from: cell.joined.from.filter((grade) => isPublishedStatus(grade.status)) },
        }
      : cell
  }
  return {
    ...summary,
    counts: publicCounts(summary.counts),
    ...(Object.keys(noResult).length > 0 && { noResult }),
    ...(summary.noResultDetail && { noResultDetail }),
    featureResults,
  }
}

/**
 * #37341 D5 (@cto 97ba8eea): every published card cites an entry of its run's public trace that is itself decided, or,
 * for a reviewed declaration or an App only row (#38772), its reason. A card whose citation is missing refuses here, at
 * build time, naming the cell, instead of failing in a reader's browser.
 */
function checkCitations(where: string, summary: PublicContextSummary, documents: PublicDocuments): void {
  for (const [id, cell] of Object.entries(summary.featureResults)) {
    if (cell.appOnly) continue
    const receipt = summary.sources[cell.origin.runId]?.trace
    const document = receipt ? documents.get(receipt.url)?.document : undefined
    const entry =
      document && "featureResults" in document && !("cells" in document)
        ? (document as CurrentTraceDocument).featureResults[cell.origin.resultId]
        : undefined
    if (!entry || !isPublishedStatus(entry.status)) {
      throw new Error(
        `${where}/${id}: the published cell cites ${cell.origin.runId}/${cell.origin.resultId}, which its run's public trace does not hold as a decided entry`,
      )
    }
  }
}

/** Reason placed in `reopened` when a newer run of the same version and setup on another OS version disagrees. */
const SUPERSEDED_ACROSS_OS_VERSION_REASON = "A newer test of the same version gives the opposite answer."

const isBinaryVerdict = (status: AppCellStatus): status is "supported" | "unsupported" =>
  status === "supported" || status === "unsupported"

/**
 * #34529 Piece 134: take back a single Supported/Unsupported answer when a newer stored result of the same
 * program, program version, OS, outer terminal, multiplexer, permissions and settings (differing only in
 * `osVersion`) gives the opposite answer. Compares against every setup including `"older setup"`; a newer
 * `untestable` takes nothing back. Keeps the context's setup standing and every other answer untouched.
 */
function reopenSupersededAcrossOsVersion(
  contexts: Record<string, PublicContextSummary>,
): Record<string, PublicContextSummary> {
  type Entry = {
    contextKey: string
    featureId: string
    osVersion: string | null
    status: "supported" | "unsupported"
    measuredAtMs: number
  }
  const groups = new Map<string, Entry[]>()
  for (const [contextKey, summary] of Object.entries(contexts)) {
    const subject = summary.subject
    if (!subject) continue
    for (const [featureId, cell] of Object.entries(summary.featureResults)) {
      if (!isBinaryVerdict(cell.status)) continue
      const source = summary.sources[cell.origin.runId]
      const version = source?.subject.version
      if (!version) continue
      const measuredAtMs = Date.parse(cell.measuredAt)
      if (!Number.isFinite(measuredAtMs)) continue
      const nds = source?.nonDefaultSetting
      const featureSetting =
        nds && (nds.features.includes(cell.origin.resultId) || nds.features.includes(featureId))
          ? [nds.setting, nds.value]
          : null
      const groupKey = JSON.stringify([
        subject.kind,
        subject.id,
        version,
        subject.os,
        subject.outerTerminal,
        subject.mux,
        subject.permissions,
        subject.config,
        featureSetting,
        featureId,
      ])
      const group = groups.get(groupKey) ?? []
      group.push({
        contextKey,
        featureId,
        osVersion: subject.osVersion,
        status: cell.status,
        measuredAtMs,
      })
      groups.set(groupKey, group)
    }
  }

  const toReopen = new Map<string, Set<string>>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    let newest = group[0]!
    for (let i = 1; i < group.length; i++) {
      const candidate = group[i]!
      if (candidate.measuredAtMs > newest.measuredAtMs) newest = candidate
    }
    const newestTieDisagrees = group.some(
      (entry) => entry.measuredAtMs === newest.measuredAtMs && entry.status !== newest.status,
    )
    if (newestTieDisagrees) continue
    for (const entry of group) {
      if (entry.osVersion === newest.osVersion) continue
      if (entry.measuredAtMs >= newest.measuredAtMs) continue
      if (entry.status === newest.status) continue
      const set = toReopen.get(entry.contextKey) ?? new Set<string>()
      set.add(entry.featureId)
      toReopen.set(entry.contextKey, set)
    }
  }
  if (toReopen.size === 0) return contexts

  return Object.fromEntries(
    Object.entries(contexts).map(([contextKey, summary]) => {
      const removed = toReopen.get(contextKey)
      if (!removed) return [contextKey, summary]
      const featureResults = { ...summary.featureResults }
      const reopened: Record<string, string> = { ...summary.reopened }
      const counts = { ...summary.counts }
      let supported = summary.score.supported
      let gradedRemoved = false
      const noResult: Record<string, NoResultClass> | undefined = summary.noResult ? { ...summary.noResult } : undefined
      const noResultDetail: Record<string, NoResultDetail> | undefined = summary.noResultDetail
        ? { ...summary.noResultDetail }
        : undefined
      for (const featureId of removed) {
        const cell = featureResults[featureId]
        if (!cell || !isBinaryVerdict(cell.status)) continue
        delete featureResults[featureId]
        reopened[featureId] = SUPERSEDED_ACROSS_OS_VERSION_REASON
        if (!isEnvironmentGroup(featureId)) {
          gradedRemoved = true
          counts[cell.status] = Math.max(0, (counts[cell.status] ?? 0) - 1)
          if (cell.status === "supported") supported = Math.max(0, supported - 1)
        }
        if (noResult) delete noResult[featureId]
        if (noResultDetail) delete noResultDetail[featureId]
      }
      const { noResult: _oldNoResult, noResultDetail: _oldNoResultDetail, ...rest } = summary
      return [
        contextKey,
        {
          ...rest,
          counts,
          score: { ...summary.score, supported },
          ...(gradedRemoved && { complete: false }),
          derivedIds: summary.derivedIds.filter((id) => !removed.has(id)),
          reopened,
          ...(noResult && Object.keys(noResult).length > 0 && { noResult }),
          ...(noResultDetail && Object.keys(noResultDetail).length > 0 && { noResultDetail }),
          featureResults,
        },
      ]
    }),
  )
}

/** The API and site consume canonical contexts and original run-owned evidence documents. */
export function publicResults(
  projection: SelectedProjection,
  subjects: ReadonlyMap<string, CurrentResult>,
  /** The same-suite join for every chosen subject (`joinedAppCells`); omitted by readers that hold one context. */
  joined?: ReadonlyMap<string, JoinedApp>,
  /** The history the setup order reads; a fixture passes a stub rather than a repository. */
  history: Pick<SourceHistory, "isAncestor"> = gitSourceHistory(),
  progress?: AnalysisProgressReporter,
) {
  const setups = classifyProjectionSetups(projection, history)
  const traced = new Set(Object.values(projection.contexts).flatMap((context) => context.contributingRunIds))
  const totalRuns = new Set([
    ...traced,
    ...Object.values(projection.history).flatMap((versions) => versions.map((version) => version.runId)),
  ]).size
  progress?.phase("public-results", totalRuns)
  const documents: PublicDocuments = new Map()
  const captures = new Map<string, string>()
  // #37341 Q4: a result's undecided tests, and the words they recorded, are never published (@cto 760e9219). A
  // decided result carries no reason of its own here: a cell's reason comes from the marker that decided it.
  const mapResult = (result: ProbeResult): PublicProbeResult => {
    const tests = result.tests.filter((check) => isPublishedStatus(check.status))
    return {
      featureId: result.featureId,
      status: result.status,
      attempt: publicAttempt(result.attempt),
      tests: tests.map((check) => ({
        id: check.id,
        status: check.status,
        attempt: publicAttempt(check.attempt),
        ...(check.assertionRefs && { assertionRefs: [...check.assertionRefs] }),
      })),
      ...(result.assertionType && { assertionType: result.assertionType }),
      presentation: { state: "not-reviewed" },
    }
  }
  const mappedRuns = new Map<string, PublicVersion>()
  const mapVersion = (version: CurrentSelectedVersion): PublicVersion => {
    const prior = mappedRuns.get(version.runId)
    if (prior) {
      if (prior.sha256 !== version.sha256) throw new Error(`Conflicting stored current run ${version.runId}`)
      return prior
    }
    const {
      selection: _selection,
      screenRecord: _screen,
      readRaw: _read,
      readArtifact: _readArtifact,
      readTextArtifact: _readTextArtifact,
      traceMemo: _trace,
      // #34617: the identity-rule claim is published only inside the run's trace document.
      identityRuleCheck: _identityRuleCheck,
      results,
      ...metadata
    } = version
    const screen = screenGeometry(version.screenRecord)
    // Every result is mapped, so a decided cell built on an undecided reading (a derived cell) still
    // finds its original here; `publishedVersion` leaves the undecided ones out of every published document.
    const mappedResults = results.map(mapResult)
    const mapped: PublicVersion = {
      ...metadata,
      ...(traced.has(version.runId) && traceReceipt(documents, captures, currentTrace(version), version.schemaVersion)),
      ...(screen && { screen }),
      catalogIds: [...version.catalogIds],
      counts: publicCounts(version.counts),
      score: { ...version.score },
      results: mappedResults,
    }
    mappedRuns.set(version.runId, mapped)
    progress?.tick(mappedRuns.size, totalRuns)
    return mapped
  }
  /** #37341 Q4, D6: a published run carries its decided results only. */
  const publishedVersion = (version: CurrentSelectedVersion): PublicVersion => {
    const mapped = mapVersion(version)
    return { ...mapped, results: mapped.results.filter((result) => isPublishedStatus(result.status)) }
  }
  const mapGroups = (groups: Record<string, CurrentSelectedVersion[]>) =>
    Object.fromEntries(Object.entries(groups).map(([key, versions]) => [key, versions.map(publishedVersion)]))
  const contexts: Record<string, PublicContextSummary> = Object.fromEntries(
    Object.entries(projection.contexts).map(([key, context]) => {
      const sources: Record<string, PublicRunMetadata> = {}
      for (const runId of context.contributingRunIds) {
        const original = originalRunFor(projection, key, runId)
        const { results: _results, ...metadata } = mapVersion(original)
        sources[runId] = metadata
      }
      const featureResults = Object.fromEntries(
        Object.entries(context.cells).map(([id, cell]) => {
          const own = originalRunFor(projection, key, cell.origin.runId)
          const result = mapVersion(own).results.find((row) => row.featureId === cell.origin.resultId)
          if (!result) {
            throw new Error(`Original run ${own.runId} lacks result ${cell.origin.resultId} for ${key}/${id}`)
          }
          // #37341 D5: a derived card cites the parent entry its derivation read, never the child's own undecided one.
          const origin = cell.derived ? derivedOrigin(key, id, cell.derived, context.cells, cell.origin) : cell.origin
          const original = origin === cell.origin ? own : originalRunFor(projection, key, origin.runId)
          // One of our own fixed texts, never a run's free words (@cto 760e9219): the setting a green row needs first.
          const qualifier =
            result.status === "supported"
              ? graphemeModeQualifier.fromReason(
                  own.results.find((row) => row.featureId === cell.origin.resultId)?.reason,
                )
              : undefined
          const featureResult = isEnvironmentGroup(id)
            ? { status: result.status, strength: null, conflictingProbes: [] }
            : cell.featureResult
          if (!featureResult) throw new Error(`Context ${key}/${id} lacks its computed feature result`)
          return [
            id,
            {
              ...result,
              ...(qualifier && { reason: qualifier }),
              status: featureResult.status,
              strength: featureResult.strength,
              conflictingProbes: featureResult.conflictingProbes,
              origin,
              measuredAt: original.measuredAt,
              suiteId: original.suiteId,
              suiteRelation: original.suiteRelation,
              sourceComparison: cell.sourceComparison,
              runtimeComparison: cell.runtimeComparison,
              ...(cell.history && { history: cell.history }),
              ...(cell.supplement && { supplement: cell.supplement }),
              ...(cell.held && { held: cell.held, reason: publicHeldReason(cell.held) }),
              ...(cell.derived && {
                derived: publishedDerived(cell.derived),
                reason: publicDerivedReason(cell.derived),
              }),
              ...(cell.outerAbsent && {
                outerAbsent: {
                  ...cell.outerAbsent,
                  reason: publicOuterAbsentReason(cell.outerAbsent),
                },
                reason: publicOuterAbsentReason(cell.outerAbsent),
              }),
              ...(cell.appOnly && {
                status: APP_ONLY,
                appOnly: cell.appOnly,
                reason: publicAppOnlyReason(cell.appOnly),
              }),
              // 34675: qualified through the existing original-run store; a refusal-only run need not contribute.
              ...(cell.refusedAttempt && {
                refusedAttempt: {
                  ...cell.refusedAttempt,
                  measuredAt: originalRunFor(projection, key, cell.refusedAttempt.runId).measuredAt,
                },
              }),
            },
          ]
        }),
      )
      // A withdrawn cell keeps no grade, so it stays out of `featureResults`; the sentence that withdrew it is
      // published on its own, so the page can print "No result" with the reason instead of a bare blank.
      const withdrawn = Object.fromEntries(
        Object.entries(context.cells).flatMap(([id, cell]) => {
          const marker = cell.reopened ?? cell.priorDecision?.reopened
          if (!marker) return []
          if (cell.featureResult && isPublishedStatus(cell.featureResult.status)) return []
          return [[id, publicReopenedReason(marker)] as const]
        }),
      )
      const noResult = Object.fromEntries(
        Object.entries(context.cells).flatMap(([id, cell]) => {
          const status = cell.featureResult?.status ?? cell.result.status
          if (isPublishedStatus(status) || status === APP_ONLY) return []
          if (cell.reopened ?? cell.priorDecision?.reopened) return []
          return [[id, noResultClass(status, blankReason(cell))] as const]
        }),
      )
      // #45920 A2: the day an unclear cell's run measured it and its reason's plain sentence, so that card names both.
      const noResultDetail = Object.fromEntries(
        Object.entries(context.cells).flatMap(([id, cell]) => {
          const status = cell.featureResult?.status ?? cell.result.status
          if (isPublishedStatus(status) || status === APP_ONLY) return []
          if (cell.reopened ?? cell.priorDecision?.reopened) return []
          const reason = blankReason(cell)
          if (!noResultDetailEligible(noResultClass(status, reason), reason)) return []
          return [[id, noResultDetailOf(reason, cell.run.measuredAt)] as const]
        }),
      )
      const { cells: _cells, hiddenSupplementAnswers: _hiddenSupplementAnswers, ...metadata } = context
      const standing = setups.standings.get(key)
      if (standing === undefined) {
        throw new Error(`Context ${key} has no setup standing; every published context is classified`)
      }
      return [
        key,
        {
          ...metadata,
          standing,
          contributingRunIds: context.contributingRunIds,
          ...(Object.keys(withdrawn).length > 0 && { reopened: withdrawn }),
          ...(Object.keys(noResult).length > 0 && { noResult }),
          ...(Object.keys(noResultDetail).length > 0 && { noResultDetail }),
          featureResults,
          sources,
          attempts: context.attempts.map((attempt) => ({
            runId: attempt.runId,
            noOutputIds: attempt.noOutputIds,
            ...(attempt.attempt?.startedAt && { startedAt: attempt.attempt.startedAt }),
          })),
        },
      ]
    }),
  )
  const published = (where: string, summary: PublicContextSummary) => {
    const decided = decidedSummary(summary)
    checkCitations(where, decided, documents)
    return decided
  }
  const selected: PublicProjection = {
    contexts: reopenSupersededAcrossOsVersion(
      Object.fromEntries(Object.entries(contexts).map(([key, context]) => [key, published(key, context)])),
    ),
    versions: mapGroups(projection.versions),
    history: mapGroups(projection.history),
    contextCount: Object.keys(contexts).length,
    exclusions: projection.exclusions.map(({ runId, reason }) => ({ runId, reason })),
  }
  const selectedByBackend: Record<string, PublicCurrentResult> = Object.fromEntries(
    [...subjects].map(([key, value]) => {
      const context = contexts[value.contextKey]
      if (!context) throw new Error(`Selected context ${value.contextKey} for ${key} is absent from public contexts`)
      const app = joined?.get(key)
      // The join reads every context's full cells; only its decided result is published.
      const summary = published(key, app ? composeJoinedSummary(context, app, contexts) : context)
      return [
        key,
        {
          routeKey: value.routeKey,
          os: value.os,
          contextKey: value.contextKey,
          selected: summary,
          states: Object.fromEntries(
            Object.values(summary.featureResults).map((result) => [result.featureId, result.status]),
          ),
        },
      ]
    }),
  )
  return { projection: selected, selectedByBackend, documents, captures }
}
