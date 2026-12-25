import { testedOfGraded, type ReadableCounts } from "./release-scope"
import { DIFFERS_BY_CONTEXT } from "./app-cells.ts"
import { RESULT_CATEGORIES, type CategoryId } from "./result-categories.ts"

/** A summary needs ten results for one system, or ten comparable results for one pair. */
export const MIN_SUMMARY_RESULTS = 10

/** A detail page can cover several systems. Only this system's measurements belong in its table. */
export function platformSources(
  entries: readonly { name: string; subject?: { id: string; kind: string; os?: string | null } | null }[],
  kind: string,
  id: string,
  os: string,
) {
  const matches = entries.filter(({ subject }) => subject?.kind === kind && subject.id === id)
  const source = matches.find(({ subject }) => subject?.os === os)?.name
  return { source, page: source ?? matches[0]?.name }
}

/** One bucket's name in the row's own words: the label every result list prints, never a second word for it. */
const bucketWord = (id: CategoryId): string =>
  RESULT_CATEGORIES.find((category) => category.id === id)?.label.toLowerCase() ?? id

/**
 * A page's one count line (@cpo/term 24 Dec, #45920): the four buckets the lists under it show, each in the row
 * words. "No result yet" is every graded position the run did not decide — undecided, faulted, and a disagreement
 * between contexts, which the lists draw as "No result yet" too — and "untestable" is a position the run proved it
 * could not measure. Those two used to be one number with a second line splitting it.
 */
export function resultCountsLine(counts: ReadableCounts, showTotal = false): string {
  const { tested, graded } = testedOfGraded(counts)
  const differs = counts[DIFFERS_BY_CONTEXT] ?? 0
  const yes = showTotal ? `${counts.supported} of ${graded}` : String(counts.supported)
  return [
    `${yes} ${bucketWord("supported")}`,
    `${counts.unsupported} ${bucketWord("unsupported")}`,
    `${graded - tested + differs} ${bucketWord("no-result")}`,
    `${counts.untestable} ${bucketWord("untestable")}`,
  ].join(" · ")
}

/** Use the same tested count as the coverage sentence. Individual results remain available. */
export function terminalSummary(bar: { counts: ReadableCounts }, catalogIds: readonly string[]) {
  const { tested, graded } = testedOfGraded(bar.counts, catalogIds)
  if (tested === 0) return { tested, text: "Not measured here yet", showBar: false }
  if (tested < MIN_SUMMARY_RESULTS) {
    const results = tested === 1 ? "1 result" : `${tested} results`
    return { tested, text: `${results} so far, too few for a score`, showBar: false }
  }
  return {
    tested,
    text: resultCountsLine(bar.counts, graded !== catalogIds.length),
    showBar: true,
  }
}
