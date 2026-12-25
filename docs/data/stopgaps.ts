/**
 * The stopgap states (#45920) — the marks a cell wears when we have not decided the result it stands for.
 *
 * @cpo/term 47f80b8a and @cto 5aa0171e (operator, 23:15): "TODO_... prefix so we can grep for and prevent
 * publishing". A stopgap is a decision we have not made, so the token is what the page says in place of a verdict,
 * and scripts/check-stopgaps.mjs refuses a build whose pages or card data carry one. This file is the table's one
 * home: no stopgap sentence is written anywhere else, the theme prints what it finds here, and the check reads the
 * same ids, so the page and the gate can never disagree.
 *
 * Data only: no imports, no logic beyond the two lookups below.
 */
import type { FeatureResultStatus } from "../../packages/probe-defs/src/types.ts"

/**
 * A state we have not decided yet, spelled as a token the deploy check can grep for.
 *
 * `TODO_NO_RESULT` is the one member that names a gap rather than a decision still owed on a measured cell: every
 * position whose result this release does not have wears it, which is the state the lists already call "No result
 * yet" (#37341 Q1 kept that cell quiet; #45920 makes it loud and countable). It is published — the mark is how the
 * gap is seen and counted — where the other eight are refused by the gate.
 */
export type StopgapId =
  | "TODO_TO_DO"
  | "TODO_UNCLEAR"
  | "TODO_INVALID"
  | "TODO_CONFLICT"
  | "TODO_NOT_TESTED"
  | "TODO_UNKNOWN_TEST_VERSION"
  | "TODO_TEST_CODE_CHANGED"
  | "TODO_TOO_FEW_RESULTS"
  | "TODO_NO_RESULT"

export interface StopgapState {
  readonly id: StopgapId
  /** The page's words for this state; the theme prints these and nothing else. */
  readonly sentence: string
  /** Whether a build that still carries this token may be published. */
  readonly published: "refuse" | "count"
}

export const STOPGAP_STATES: readonly StopgapState[] = [
  { id: "TODO_TO_DO", sentence: "This test is written but has not been run here.", published: "refuse" },
  { id: "TODO_UNCLEAR", sentence: "Tested, but the result was unclear.", published: "refuse" },
  {
    id: "TODO_INVALID",
    sentence: "This test could not produce a trustworthy result here.",
    published: "refuse",
  },
  {
    id: "TODO_CONFLICT",
    sentence: "The measurements for this release disagree, and we have not decided which one stands.",
    published: "refuse",
  },
  { id: "TODO_NOT_TESTED", sentence: "This position was not run.", published: "refuse" },
  {
    id: "TODO_UNKNOWN_TEST_VERSION",
    sentence: "We can't tell whether these results used the current test code.",
    published: "refuse",
  },
  {
    id: "TODO_TEST_CODE_CHANGED",
    sentence:
      "The test code has changed since these results were recorded. Running the tests again may give different results.",
    published: "refuse",
  },
  { id: "TODO_TOO_FEW_RESULTS", sentence: "There are too few results here for a score.", published: "refuse" },
  {
    id: "TODO_NO_RESULT",
    sentence: "We don't have a result for this yet.",
    published: "count",
  },
]

export function stopgap(id: StopgapId): StopgapState {
  const state = STOPGAP_STATES.find((entry) => entry.id === id)
  if (state === undefined) throw new Error(`stopgap: unknown state ${id}`)
  return state
}

/**
 * The stored statuses that carry `TODO_NO_RESULT`: a position this release has no decided result for — nothing
 * stored at all (`undefined`), a test written but not run here, an untrustworthy run, or two contexts that disagree.
 * These are exactly the members of the lists' "No result yet" bucket (docs/data/result-categories.ts), so a card's
 * chip and the count line's number are the same set.
 */
export const NO_RESULT_STOPGAP: StopgapId = "TODO_NO_RESULT"

/** Whether a cell whose stored status is this wears the `TODO_NO_RESULT` mark. */
export function carriesNoResultStopgap(status: FeatureResultStatus | undefined): boolean {
  return (
    status === undefined || status === "probe-todo" || status === "probe-invalid" || status === "probe-conflict"
  )
}

/** Every stopgap a build may publish while it is still counted (today: only TODO_NO_RESULT). */
export const COUNTED_STOPGAPS: readonly StopgapId[] = STOPGAP_STATES.filter((s) => s.published === "count").map(
  (s) => s.id,
)

/** Every stopgap the deploy gate refuses to publish. */
export const REFUSED_STOPGAPS: readonly StopgapId[] = STOPGAP_STATES.filter((s) => s.published === "refuse").map(
  (s) => s.id,
)
