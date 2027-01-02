/**
 * One app's cells, joined row by row from the contexts that measured the same release.
 *
 * The site chooses ONE primary context per app and OS (`pickContextRun` in run-selection.ts, by app version and
 * then source-revision ancestry). Another context's cell joins the primary's cell for a row only when all three
 * tests hold (33587, @cto d805d1af):
 * 1. the app version is equal (a missing version never joins, @cto c5ddabf3);
 * 2. the row's catalogue entry hash (`catalogEntrySha256[row]` of each run's suite manifest, or the reconstructed
 *    row in content/legacy-entry-hashes.json) is equal;
 * 3. the code that defines the row is byte-equal at the two runs' source revisions: the defining file and every
 *    probe-defs module it imports, directly or through another module (#45630, @cto a6fa0f80).
 * Otherwise the other cell is refused for that row by name (`refused`, naming the failed test), and the row shows
 * only the primary run's observation: nothing merges in from the refused cell and no grade is read from source.
 *
 * Wherever the site lists apps (tables, counts, percentages, app pages), the unit is (app, OS).
 * An app measured on multiple OSes has a column per OS, labelled with the OS; single-OS labels stay
 * unchanged. Released app URLs stay unchanged. The legacy key's OS order is Linux, macOS, Windows,
 * other OS lexical, missing OS last; measurement dates never choose that key's OS (@cto ad37642d).
 *
 * ONE CONTEXT FIRST (#45464, @cpo/term b8cdd3cc, @cto e5d7caad). Before any join, a context's own newer attempt
 * meets its older decided result by the same three-way test, and the four outcomes are fixed:
 * 1. same test, the newer attempt is To do or could-not-measure: the older decided result stands;
 * 2. same test, the newer attempt is probe-invalid: it is evidence against the row, so the row reads To do;
 * 3. changed test, and the newer attempt tried the row: the older result no longer counts, whatever that attempt said;
 * 4. changed test, and no later attempt tried the row: the older result stands, carrying its changed/unknown mark.
 * "Same test" is the same catalogue criterion and the same probe code. selected-results.ts holds 1 and 4 where it
 * composes a context (`keepsDecidedAgainstOpen`, `keptDecidedCell`, `tightenedSupersedes`); this file holds the join
 * across contexts described next, and rule (b) below is the same "newer evidence against wins" idea across contexts.
 *
 * A GAP TAKES A NEWER ANSWER (#34529, @cpo/term 2026-12-30). A run started a little differently, with its log on or in
 * another outer terminal, is a context of its own, and its test is often newer than the primary's: about 40 answers of
 * one day never reached a page. So where the joined cells leave a row open, the cells that failed only test 2 or 3 are
 * asked too, when they are newer than every joined cell and their test is no older one. That is outcome 3 above, across
 * contexts, and the rules below hold among them as well: a still newer failed try, a withdrawn answer or two answers
 * that disagree fill nothing. A row somebody answered is never touched, and a conflict stays open.
 *
 * Inside a joined row: each context already holds its newest observation (the projection's rule, where
 * could-not-measure never replaces decided). Across contexts, one decided grade wins over the others'
 * could-not-measure, unless a NEWER joined run of the same app version tried the row and got probe-invalid: then the
 * older result does not fill the newer run's gap, and the row stays To do (#45630, @cto a6fa0f80). Two different
 * decided grades that still stand read open `probe-conflict` and name both contexts (@cpo/term
 * 62555b47, replacing the decided `differs-by-context`); when no joined context decided, Conflicting outranks
 * Invalid outranks To do, and the cell names where the error was seen. A cell a ruling reopened stays To do until a
 * newer run with a newer test answers it.
 *
 * Counts stay per app and probe: a context that joins adds evidence, never a cell.
 */
import { rowCountsLine } from "./result-categories.ts"
import type { FeatureResultStatus } from "@terminfo/probe-defs"

/**
 * The retired disagreement bucket. The join no longer produces it (two decided grades read `probe-conflict`), so it
 * counts zero; it stays in the bucket list only while the pages and the stored-count refusal still name it.
 */
export const DIFFERS_BY_CONTEXT = "differs-by-context" as const
/**
 * A library cell for a feature only an app window can measure (#38772, @cto e777b8ab). Set by the projection from the
 * row's `appOnly` declaration, never stored by a run, and never a position: it is outside every count's denominator.
 */
export const APP_ONLY = "app-only" as const
export type AppCellStatus = FeatureResultStatus | typeof DIFFERS_BY_CONTEXT | typeof APP_ONLY

/** The five decided or open states a joined cell can read, plus the retired disagreement bucket. */
export const APP_CELL_STATUSES: readonly AppCellStatus[] = [
  "supported",
  "unsupported",
  "untestable",
  DIFFERS_BY_CONTEXT,
  "probe-todo",
  "probe-invalid",
  "probe-conflict",
  APP_ONLY,
]

/** The words an App only cell shows wherever it is displayed (#38772). */
export function publicAppOnlyReason(marker: { readonly reason: string }): string {
  return `App only: ${marker.reason}`
}

const COUNTED_MISSING = "Counted feature is absent from the joined catalogue: "

/**
 * The statuses that DECIDE a cell. The one definition: the projection (selected-results.ts), this join and placement's
 * downgrade check (packages/admin/placement-checks.ts, #37245) all read it.
 */
export const DECIDED_STATUSES: ReadonlySet<string> = new Set<FeatureResultStatus>([
  "supported",
  "unsupported",
  "untestable",
])
const DECIDED = DECIDED_STATUSES

/**
 * #37341 Q4 (@cpo/term f16a5a52; @cto 97ba8eea D5, D6): whether a cell, test or trace entry carries a result we have
 * decided, and so is published. A decided status or the decided disagreement bucket; a result we haven't decided is
 * left out. The one rule the public projection (`publicResults`), its trace (`currentTrace`) and its runs share.
 */
export function isPublishedStatus(status: string): boolean {
  return DECIDED.has(status) || status === DIFFERS_BY_CONTEXT
}

/** Feature pages list apps and headless backends. Only explicit failures count as not supported. */
export function featurePageCounts(
  results: readonly { name: string; type: string; result: string }[],
  featureId: string,
) {
  let supported = 0
  let unsupported = 0
  let untestable = 0
  let missing = 0
  for (const { name, type, result } of results) {
    if (result !== "unknown" && result !== APP_ONLY && !isPublishedStatus(result)) {
      throw new Error(`${name}: ${featureId} reached the feature page with undecided result ${JSON.stringify(result)}`)
    }
    if (type === "mux" || result === APP_ONLY) continue
    if (result === "supported") supported++
    else if (result === "unsupported") unsupported++
    else if (result === "untestable") untestable++
    else missing++
  }
  // #45920: the page prints the row words every list under it prints — "no result yet" and "untestable" apart.
  // @cpo/term 25 Dec: the library readout takes the same form as an app's — "157 supported", never "157 of 260".
  return rowCountsLine({ supported, unsupported, noResult: missing, untestable })
}

/** What one context recorded for one probe, reduced to the facts the join compares and names. */
export interface ContextCellFacts {
  status: FeatureResultStatus
  /**
   * The app version the measuring run recorded; a different version is a different app, not a context.
   * Null when the run recorded none, and a missing version never joins (@cto c5ddabf3).
   */
  version: string | null
  /** The probe suite hash the measuring run recorded; null when it recorded none. Named in refusals only. */
  suite: string | null
  /** This row's catalogue entry hash under the run's suite; null when no manifest or legacy row records it. */
  entryHash: string | null
  /** The source revision the measuring run recorded; null when it recorded none, and that never joins. */
  sourceRevision: string | null
  /** When the measuring run was recorded. The join orders a newer failed try against an older result by this. */
  measuredAt: string
  runId: string
  /** Set when a reopened-cells row withdrew this grade; the cell reads probe-todo until its exit is met. */
  reopened?: boolean
  /** Set on a library cell whose row declares App only (#38772); the joined cell reads App only, graded by none. */
  appOnly?: boolean
}

/** One context's recorded cells, keyed by feature id. */
export interface ContextFacts {
  /** The projection's context key — what the site names a context by. */
  key: string
  cells: Readonly<Record<string, ContextCellFacts | undefined>>
}

/** One context's contribution to a cell's grade. */
export interface JoinedCellSource {
  context: string
  status: FeatureResultStatus
  runId: string
}

/** Another context's cell for a row that did not join the primary's, and the test it failed. */
export interface JoinRefusal {
  context: string
  runId: string
  reason: string
}

export interface JoinedCell {
  status: AppCellStatus
  /** The contexts whose grades produced `status`, each with its own recorded grade. Empty for To do. */
  from: JoinedCellSource[]
  /** The primary context's run the row was read from; absent when the primary never attempted the row. */
  primary?: JoinedCellSource
  /** Other contexts' cells for this row that did not join, each with the test it failed. */
  refused: JoinRefusal[]
}

export interface JoinedApp {
  /** Every context that contributed to at least one cell, primary first. */
  contexts: string[]
  cells: Record<string, JoinedCell>
  counts: Record<AppCellStatus, number>
}

/**
 * Why the code defining `featureId` (its file and the probe-defs modules it imports) is not byte-equal at the two
 * source revisions, or null when it is (source-history.ts `definitionDiffers`).
 */
export interface DefinitionCheck {
  differs(featureId: string, left: string, right: string): string | null
  /** True when `ancestor` is `descendant` or came before it, so a test read there is no newer one. */
  isAncestor(ancestor: string, descendant: string): boolean
}

const isDecided = (status: string): status is FeatureResultStatus => DECIDED.has(status)

/**
 * The joined context whose grade stands in for the primary on one row: only when the primary did not decide it
 * (@cto c5ddabf3). Its run is then a source of the app's published summary and of its analysis (34533).
 */
export function standInGrade(cell: JoinedCell, primary: string): JoinedCellSource | undefined {
  if (cell.from.some((grade) => grade.context === primary)) return undefined
  return cell.from.find((grade) => grade.context !== primary)
}

type NamedCell = { context: string } & ContextCellFacts

/** The first of the three join tests `cell` fails against `anchor` for `featureId`, or null when it joins. */
function joinRefusal(
  anchor: NamedCell,
  cell: NamedCell,
  featureId: string,
  definition: DefinitionCheck,
): string | null {
  // Two absences are not a match: a run that recorded no app version, entry hash or source revision cannot prove
  // it measured the same row, so it never joins, not even another context that recorded nothing either.
  if (anchor.version === null || cell.version === null) {
    return `app version not recorded by ${anchor.version === null ? anchor.runId : cell.runId}`
  }
  if (anchor.version !== cell.version) return `app version ${cell.version} differs from ${anchor.version}`
  if (anchor.entryHash === null || cell.entryHash === null) {
    const missing = anchor.entryHash === null ? anchor : cell
    return `suite ${missing.suite ?? "not recorded"} records no catalogue entry hash for ${featureId}`
  }
  if (anchor.entryHash !== cell.entryHash) {
    return `catalogue entry for ${featureId} differs between suite ${cell.suite ?? "not recorded"} and ${anchor.suite ?? "not recorded"}`
  }
  if (anchor.sourceRevision === null || cell.sourceRevision === null) {
    return `source revision not recorded by ${anchor.sourceRevision === null ? anchor.runId : cell.runId}`
  }
  return definition.differs(featureId, anchor.sourceRevision, cell.sourceRevision)
}

/** The primary's cell for `featureId`, the other contexts' cells that pass the join tests, and those refused. */
function joinedCells(
  primary: ContextFacts,
  others: readonly ContextFacts[],
  featureId: string,
  definition: DefinitionCheck,
): { joined: NamedCell[]; newer: NamedCell[]; refused: JoinRefusal[] } {
  const facts = primary.cells[featureId]
  if (!facts) return { joined: [], newer: [], refused: [] }
  const anchor: NamedCell = { context: primary.key, ...facts }
  const joined: NamedCell[] = [anchor]
  const refused: JoinRefusal[] = []
  const otherTest: NamedCell[] = []
  for (const other of others) {
    const cell = other.cells[featureId]
    if (!cell) continue
    const named: NamedCell = { context: other.key, ...cell }
    const reason = joinRefusal(anchor, named, featureId, definition)
    if (reason === null) joined.push(named)
    else {
      refused.push({ context: other.key, runId: cell.runId, reason })
      const recorded = named.version !== null && named.entryHash !== null && named.sourceRevision !== null
      if (recorded && named.version === anchor.version) otherTest.push(named)
    }
  }
  const last = Math.max(...joined.map((cell) => Date.parse(cell.measuredAt)))
  const olderTest = ({ sourceRevision }: NamedCell): boolean =>
    joined.some((cell) => cell.sourceRevision !== null && definition.isAncestor(sourceRevision!, cell.sourceRevision))
  const newer = otherTest.filter((cell) => Date.parse(cell.measuredAt) > last && !olderTest(cell))
  return { joined, newer, refused }
}

const source = (cell: NamedCell): JoinedCellSource => ({
  context: cell.context,
  status: cell.status,
  runId: cell.runId,
})

/** The newest joined run that tried `cell`'s row and got probe-invalid after it, when one is newer than `cell`. */
function newerFailedTry(joined: readonly NamedCell[], cell: NamedCell): NamedCell | undefined {
  return joined
    .filter((other) => other.status === "probe-invalid" && Date.parse(other.measuredAt) > Date.parse(cell.measuredAt))
    .sort(
      (left, right) =>
        Date.parse(right.measuredAt) - Date.parse(left.measuredAt) || left.runId.localeCompare(right.runId),
    )[0]
}

function mergedCell(joined: readonly NamedCell[]): Pick<JoinedCell, "status" | "from"> {
  // The declaration is the row's, so every library context of one app carries it alike (#38772).
  if (joined.some((cell) => cell.appOnly === true)) return { status: APP_ONLY, from: [] }
  if (joined.some((cell) => cell.reopened === true)) return { status: "probe-todo", from: [] }
  const decided = joined.filter((cell) => isDecided(cell.status))
  // Rule (b) (#45630, @cto a6fa0f80): a newer run of the same app version that tried the row and got probe-invalid
  // is evidence the older result no longer holds, so the older result must not fill the newer run's gap. The row stays
  // To do; the newer run's own recorded result keeps the reason, which is not published while a cell is undecided.
  const standing = decided.filter((cell) => newerFailedTry(joined, cell) === undefined)
  const grades = new Set(standing.map((cell) => cell.status))
  // Two contexts that decided differently leave the row open, naming both (@cpo/term 62555b47).
  if (grades.size > 1) return { status: "probe-conflict", from: standing.map(source) }
  const [grade] = grades
  if (grade !== undefined) return { status: grade, from: standing.map(source) }
  if (standing.length < decided.length) return { status: "probe-todo", from: [] }
  const conflict = joined.filter((cell) => cell.status === "probe-conflict")
  if (conflict.length > 0) return { status: "probe-conflict", from: conflict.map(source) }
  const invalid = joined.filter((cell) => cell.status === "probe-invalid")
  if (invalid.length > 0) return { status: "probe-invalid", from: invalid.map(source) }
  return { status: "probe-todo", from: [] }
}

/**
 * Join every context's cells that pass the per-row tests into `primary`'s cell set.
 *
 * `featureIds` is the app's published catalogue: a feature the primary never attempted stays To do,
 * because no joined context can be compared with it. `countedIds` is the graded subset the counts fold
 * over: the catalogue's environment positions are graded by nobody and stay out of a score, the same
 * split rollupTerminalStatuses makes.
 */
export function joinContextCells(
  primary: ContextFacts,
  others: readonly ContextFacts[],
  featureIds: readonly string[],
  definition: DefinitionCheck,
  countedIds: readonly string[] = featureIds,
): JoinedApp {
  const counts = Object.fromEntries(APP_CELL_STATUSES.map((status) => [status, 0])) as Record<AppCellStatus, number>
  const cells: Record<string, JoinedCell> = {}
  const contributors = new Set<string>([primary.key])
  for (const featureId of featureIds) {
    const { joined, newer, refused } = joinedCells(primary, others, featureId, definition)
    const [anchor] = joined
    const own = mergedCell(joined)
    const filled =
      own.status === "probe-todo" || own.status === "probe-invalid" || own.status === "untestable"
        ? mergedCell(newer)
        : own
    const merged =
      own.status === "untestable"
        ? filled.status === "supported" || filled.status === "unsupported"
          ? filled
          : own
        : isDecided(filled.status)
          ? filled
          : own
    const answered = new Set(merged === own ? [] : merged.from.map((grade) => grade.context))
    cells[featureId] = {
      ...merged,
      ...(anchor && { primary: source(anchor) }),
      refused: refused.filter((one) => !answered.has(one.context)),
    }
    for (const entry of joined) contributors.add(entry.context)
    for (const context of answered) contributors.add(context)
  }
  for (const featureId of countedIds) {
    const cell = cells[featureId]
    if (!cell) throw new Error(COUNTED_MISSING + featureId)
    counts[cell.status]++
  }
  const ordered = [primary.key, ...[...others].map((other) => other.key).filter((key) => contributors.has(key))]
  return { contexts: ordered, cells, counts }
}
