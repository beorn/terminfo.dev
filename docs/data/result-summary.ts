import { testedOfGraded, type ReadableCounts } from "./release-scope"
import { supportCounts } from "./result-categories.ts"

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
    text: supportCounts(bar.counts.supported, bar.counts.unsupported, graded, graded !== catalogIds.length),
    showBar: true,
  }
}

/** Split the third count on a terminal's own page. */
export function unclearResults(counts: ReadableCounts): string {
  const { tested, graded } = testedOfGraded(counts)
  const inconclusive = tested - counts.supported - counts.unsupported
  return `${graded - tested} not tested yet, ${inconclusive} where the test can't tell`
}
