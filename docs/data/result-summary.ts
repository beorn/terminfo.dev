import { currentCoverageSentence, currentSupportedShare, testedOfGraded, type ReadableCounts } from "./release-scope"

/** A summary needs ten results for one system, or ten comparable results for one pair. */
export const MIN_SUMMARY_RESULTS = 10

/** Use the same tested count as the coverage sentence. Individual results remain available. */
export function terminalSummary(bar: { counts: ReadableCounts }, catalogIds: readonly string[]): string | undefined {
  const coverage = currentCoverageSentence(bar, catalogIds)
  if (testedOfGraded(bar.counts).tested < MIN_SUMMARY_RESULTS) return undefined
  return `${currentSupportedShare(bar)} · ${coverage}`
}
