import { testedOfGraded, type ReadableCounts } from "./release-scope.ts"
import { supportCounts } from "./result-categories.ts"

/** Counts as a page holds them: every bucket the row's fold counted, undecided ones included. */
export interface RowCounts {
  readonly counts: ReadableCounts
}

export interface RowReadout {
  readonly text: string
  readonly title: string | undefined
}

export function baselineReadout({ counts }: RowCounts): RowReadout {
  const { graded } = testedOfGraded(counts)
  return { text: supportCounts(counts.supported, counts.unsupported, graded, true), title: undefined }
}
