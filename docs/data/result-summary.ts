import { testedOfGraded, type ReadableCounts } from "./release-scope"
import { DIFFERS_BY_CONTEXT } from "./app-cells.ts"
import { rowCountsLine } from "./result-categories.ts"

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

/**
 * A page's one count line (@cpo/term 24 Dec, #45920): the four buckets the lists under it show, each in the row
 * words. "No result yet" is every graded position the run did not decide — undecided, faulted, and a disagreement
 * between contexts, which the lists draw as "No result yet" too — and "untestable" is a position the run proved it
 * could not measure. Those two used to be one number with a second line splitting it.
 */
export function resultCountsLine(counts: ReadableCounts, showTotal = false): string {
  const { tested, graded } = testedOfGraded(counts)
  const differs = counts[DIFFERS_BY_CONTEXT] ?? 0
  return rowCountsLine(
    {
      supported: counts.supported,
      unsupported: counts.unsupported,
      noResult: graded - tested + differs,
      untestable: counts.untestable,
    },
    showTotal,
  )
}

/** Use the same tested count as the coverage sentence. Individual results remain available. */
export function terminalSummary(bar: { counts: ReadableCounts }, catalogIds: readonly string[]) {
  const { tested } = testedOfGraded(bar.counts, catalogIds)
  // #45920 (@cpo/term 2026-12-25): a small system's count is its own field, so the page can link "2 results" to the
  // rows that count it, and the rest of the sentence stays in one piece beside the link.
  if (tested === 0) {
    return { tested, results: "", rest: "Not measured here yet", text: "Not measured here yet", showBar: false }
  }
  if (tested < MIN_SUMMARY_RESULTS) {
    const results = tested === 1 ? "1 result" : `${tested} results`
    const rest = " so far, too few for a score"
    return { tested, results, rest, text: `${results}${rest}`, showBar: false }
  }
  // @cpo/term 25 Dec (#45920): an app and a library print their count the same way — "190 supported", never
  // "190 of 260". The "of N" form made a library's readout a different sentence from an app's for no reason a
  // reader can act on.
  const text = resultCountsLine(bar.counts)
  return { tested, results: "", rest: text, text, showBar: true }
}
