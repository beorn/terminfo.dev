import type { ReadableCounts } from "./release-scope.ts"
import { resultCountsLine } from "./result-summary.ts"

/** Counts as a page holds them: every bucket the row's fold counted, undecided ones included. */
export interface RowCounts {
  readonly counts: ReadableCounts
}

export interface RowReadout {
  readonly text: string
  readonly title: string | undefined
}

export function baselineReadout({ counts }: RowCounts): RowReadout {
  // #45920: the same row words as every other count line on the site.
  return { text: resultCountsLine(counts, true), title: undefined }
}
