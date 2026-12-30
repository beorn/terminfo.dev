/**
 * The one home of the bar's categories (#37761): their order, their mark and what each means in one plain line.
 * The how-to-read page and every bar popover read these lines; no page keeps a second copy.
 */
import type { CurrentAggregate } from "./release-scope.ts"
import type { PublicContextSummary, PublicRunMetadata } from "./public-results.ts"
import { NO_RESULT_SENTENCE_TABLE, type NoResultSentenceGroup } from "./no-result-sentences.ts"

type SupportCounts = { supported: number; unsupported: number }

export function compareSupport(a: SupportCounts, b: SupportCounts, nameA: string, nameB: string): number {
  return b.supported - a.supported || a.unsupported - b.unsupported || nameA.localeCompare(nameB)
}

/** One bucket's name in the row's own words: the label every result list prints, never a second word for it. */
export function bucketWord(id: CategoryId): string {
  return RESULT_CATEGORIES.find((category) => category.id === id)?.label.toLowerCase() ?? id
}

/** The four bucket sizes a count line prints, in the row words. */
export interface RowBucketSizes {
  readonly supported: number
  readonly unsupported: number
  /** Every graded position the run did not decide, drawn as "No result yet" in the lists under it. */
  readonly noResult: number
  /** A position the run proved it could not measure, kept apart from "No result yet" (#45920). */
  readonly untestable: number
}

/**
 * One count line in the row words (@cpo/term 24 Dec, #45920): the four buckets the lists under it show, each in the
 * label its list prints. Every surface that prints a count uses this one function — a page, a row, a baseline card and
 * a comparison — so the site has one set of words, never a second.
 */
export function rowCountsLine(sizes: RowBucketSizes, showTotal = false): string {
  const { supported, unsupported, noResult, untestable } = sizes
  const total = supported + unsupported + noResult + untestable
  const yes = showTotal ? `${supported} of ${total}` : String(supported)
  return [
    `${yes} ${bucketWord("supported")}`,
    `${unsupported} ${bucketWord("unsupported")}`,
    // The bar's own order (RESULT_CATEGORIES), because the order is all that ties a word to its color (@cpo/design).
    `${untestable} ${bucketWord("untestable")}`,
    `${noResult} ${bucketWord("no-result")}`,
  ].join(" · ")
}

export type CategoryId = "supported" | "unsupported" | "untestable" | "app-only" | "no-result"

export interface ResultCategory {
  readonly id: CategoryId
  readonly label: string
  /** The row marker in every result list: the mark is the bullet, nothing else is. */
  readonly mark: string
  /** The bar segment's colour class suffix (`bar-<style>`). */
  readonly style: string
  readonly meaning: string
  /** Shown as a tab only when it has members (a disagreement is rare; the other four always show). */
  readonly optional?: boolean
  /** Never a bar segment: its features are outside the row's count (App only, #38772), so the bar never sizes them. */
  readonly outsideBar?: boolean
}

const NO_RESULT_CATEGORY: ResultCategory = {
  id: "no-result",
  label: "No result yet",
  mark: "—",
  style: "none",
  meaning: "We don't have a result for this yet.",
}

export const RESULT_CATEGORIES: readonly ResultCategory[] = [
  {
    id: "supported",
    label: "Supported",
    mark: "✓",
    style: "yes",
    meaning: "It passed our test; open the result to see what we checked.",
  },
  {
    id: "unsupported",
    label: "Unsupported",
    mark: "✗",
    style: "fail",
    meaning: "It failed our test, or a part the test needs; open the result to see which.",
  },
  {
    id: "untestable",
    label: "Untestable",
    mark: "?",
    style: "partial",
    meaning: "Our setup can't tell whether it works here; each result says why.",
  },
  {
    id: "app-only",
    label: "App only",
    mark: "□",
    style: "none",
    meaning: "Only a terminal app can show this, so a library is not graded on it; each result says why.",
    optional: true,
    outsideBar: true,
  },
  NO_RESULT_CATEGORY,
]

/**
 * The feature ids in each category, read from the bar's own fold (`idsByState`), so a tab's count and the bar's
 * segment can never disagree. "No result yet" is every graded position the run did not decide.
 */
export function categoryIds(bar: Pick<CurrentAggregate, "idsByState">): Record<CategoryId, readonly string[]> {
  const ids = bar.idsByState
  return {
    supported: ids.supported,
    unsupported: ids.unsupported,
    untestable: ids.untestable,
    "app-only": ids["app-only"] ?? [],
    "no-result": [...ids["probe-todo"], ...ids["probe-invalid"], ...(ids["probe-conflict"] ?? [])],
  }
}

/** The same categories limited to one feature set (a Baseline card): a member it never measured is "No result yet". */
export function categoryIdsWithin(
  bar: Pick<CurrentAggregate, "idsByState"> | undefined,
  within: readonly string[],
): Record<CategoryId, readonly string[]> {
  const all = bar ? categoryIds(bar) : undefined
  const keep = new Set(within)
  const decided = new Set<string>()
  const out = {} as Record<CategoryId, string[]>
  for (const { id } of RESULT_CATEGORIES) {
    if (id === "no-result") continue
    out[id] = (all?.[id] ?? []).filter((featureId) => keep.has(featureId))
    for (const featureId of out[id]) decided.add(featureId)
  }
  out["no-result"] = within.filter((featureId) => !decided.has(featureId))
  return out
}

/** A category's row mark (the evidence cell and every result list read it here). */
export function categoryMark(id: CategoryId): string {
  const category = RESULT_CATEGORIES.find((entry) => entry.id === id)
  if (!category) throw new Error(`Unknown result category ${id}`)
  return category.mark
}

/** One feature's category in a bar's own fold: the row mark and colour a result list shows for it. */
export function categoryOf(bar: Pick<CurrentAggregate, "idsByState"> | undefined, featureId: string): ResultCategory {
  const ids = bar ? categoryIds(bar) : undefined
  const found = RESULT_CATEGORIES.find((category) => ids?.[category.id].includes(featureId))
  return found ?? NO_RESULT_CATEGORY
}

/**
 * Why a blank cell has no result, as the one class a published card may name (never the stored reason:
 * @cto 760e9219 keeps an undecided test's reason out of every public card). The build reads the cell's
 * own status and reason and keeps only this class; the sentence lives here, once.
 */
export type NoResultClass = "not-run" | "disagree" | "unclear" | "fault" | "not-allowed" | "no-observable" | "unknown"

const NO_RESULT_SENTENCES: Readonly<Record<NoResultClass, string | undefined>> = {
  "not-run": "Not tested yet on this system.",
  unclear: "Tested, but the result was unclear.",
  fault: "Tested, but we can't confirm the result yet.",
  disagree: "Two of our runs disagree, so there's no result yet.",
  "not-allowed": "Not tested: our test isn't set up for this yet.",
  "no-observable": "Our test has no way to see this here yet.",
  unknown: undefined,
}

/**
 * #45920 part C, C4 (@cpo/term 25 Dec): the one sentence a red card's Actual says when the run did store a reply and
 * it is not the answer the test asked for. It is the fallback only: where the card has its own sentence for what the
 * run showed (part D, card-explain.ts — "The cursor stayed at row 15, column 20"), that one stands.
 */
export const ANSWER_MISMATCH_SENTENCE = "The answer doesn't match what this test asked for"

/** The one sentence a visitor reads for a blank cell of this class; none means "No result yet" stays. */
export function noResultSentence(id: NoResultClass): string | undefined {
  return NO_RESULT_SENTENCES[id]
}

/** The day a run measured, in the card's own date words ("Dec 24, 2026"); UTC, as every stored day is read. */
const cardDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })

/**
 * The group of stored reasons this reason falls in, the first match in @cpo/term's table winning (#45920 A2, 25 Dec;
 * table copied to `no-result-sentences.ts`, a plain module: a `.data.ts` name is VitePress's own loader suffix and
 * refuses a file with no default export). A reason that fits no group answers nothing, and a card then keeps
 * the dated class sentence: the stored text itself is never printed (@cto 760e9219).
 */
export function noResultSentenceGroup(reason: string): NoResultSentenceGroup | undefined {
  const text = reason.trim()
  if (text === "") return undefined
  return NO_RESULT_SENTENCE_TABLE.find((group) => new RegExp(group.pattern).test(text))
}

/**
 * Reasons whose card may name the day outside the unclear class too (#45920 D13, @cpo/term 25 Dec): a stored
 * "Recognized; effect not tested" row records that the terminal answered the question and only our own test did not
 * check the effect, which a reader should be told; the card shows the day and the table's sentence, never the text.
 */
const NAMES_THE_DAY_OUTSIDE_UNCLEAR = /^Recognized; effect not tested/

/** Whether a blank cell's own reason and day may be published for its class (#45920 A2, D13). */
export function noResultDetailEligible(classId: NoResultClass, reason: string): boolean {
  return classId === "unclear" || NAMES_THE_DAY_OUTSIDE_UNCLEAR.test(reason.trim())
}

/** The one plain sentence a card shows for a stored reason's group, or nothing when no group fits (#45920 A2). */
export function noResultPlainSentence(reason: string): string | undefined {
  return noResultSentenceGroup(reason)?.text
}

/**
 * The sentence a blank card shows, and never the stored text (#45920 A2, @cpo/term 25 Dec).
 *
 * The unclear class is the one that tells a reader nothing they can act on, so its card says the day the run measured
 * and one plain sentence for the group the stored reason falls in; a reason that fits no group keeps the dated class
 * sentence. Every other class keeps its class sentence, and a stored reason never reaches a page (@cto 760e9219).
 */
export function blankResultSentence(
  version: PublicContextSummary | PublicRunMetadata | undefined,
  featureId: string,
): string | undefined {
  if (!version || !("featureResults" in version) || version.featureResults[featureId]) return undefined
  const withdrawn = version.reopened?.[featureId]
  if (withdrawn) return withdrawn.endsWith(".") ? withdrawn : `${withdrawn}.`
  const classId = version.noResult?.[featureId] ?? "not-run"
  const detail = version.noResultDetail?.[featureId]
  if (detail === undefined) return noResultSentence(classId)
  const at = new Date(detail.at)
  const day = Number.isNaN(at.getTime()) ? undefined : cardDay.format(at)
  const plain = noResultPlainSentence(detail.reason)
  if (plain === undefined) {
    // The dated fallback is the unclear class's own words; every other class keeps its class sentence (#45920 D13).
    if (classId !== "unclear") return noResultSentence(classId)
    return day === undefined ? noResultSentence(classId) : `Tested on ${day}, but the result was unclear.`
  }
  if (noResultSentenceGroup(detail.reason)?.untried) return plain
  return day === undefined ? `Tested. ${plain}` : `Tested on ${day}. ${plain}`
}

/**
 * The same blank cell's sentence with no day, for a mark that has one line of room (#45920 A4). It reads the stored
 * reason only to choose the group and prints only the group's plain sentence, or the class sentence when no group
 * fits; the stored text is never in it (@cto 760e9219).
 */
export function blankResultPlainSentence(
  version: PublicContextSummary | PublicRunMetadata | undefined,
  featureId: string,
): string | undefined {
  if (!version || !("featureResults" in version) || version.featureResults[featureId]) return undefined
  const classId = version.noResult?.[featureId] ?? "not-run"
  const detail = version.noResultDetail?.[featureId]
  if (detail === undefined) return noResultSentence(classId)
  return noResultPlainSentence(detail.reason) ?? noResultSentence(classId)
}

const NOT_ALLOWED =
  /not admitted|Required grant missing|cannot be restored by it|no permitted pointer route|owner basis|not on a closed list|Recognized; effect not tested/
const NOT_RUN = /^Not selected for this collection|has not started|no test was attempted|not attempted/i
const NO_OBSERVABLE =
  /real-surface input injection|CGEvent|Untestable \(no way to tell\)|needs a screenshot route|no (?:qualified |owned )?(?:viewport |desktop |icon |title )?(?:read|reader)|no way to (?:read|tell)|cannot read|no read method/i

/** One blank cell's class, from its own status and the reason its run recorded. */
export function noResultClass(status: string, reason: string): NoResultClass {
  if (status === "probe-invalid" || status === "probe-conflict") return "fault"
  if (status === "untestable") return "no-observable"
  if (!reason || NOT_RUN.test(reason) || reason === "no reason stored") return "not-run"
  if (NOT_ALLOWED.test(reason)) return "not-allowed"
  if (NO_OBSERVABLE.test(reason)) return "no-observable"
  if (status === "probe-todo") return "unclear"
  return "unknown"
}
