/**
 * The stopgap state (#45920) — the mark a cell wears when this release has no result for the position it stands for.
 *
 * @cpo/term 47f80b8a, @cto 5aa0171e, operator 2026-12-21: a `TODO_...` prefix "so we can find them and prevent
 * publishing". @cpo/term 2026-12-25 13:23Z (Tribe 291aeeda) settled the shape: **one** mark, `TODO_NO_RESULT`, and
 * every mark in this table refuses the publish. No field switches one quiet, and no other token lives here — nothing
 * in this layout shows the eight states earlier drafts carried. Whether the site may publish while results are open
 * is the operator's answer, and only then a small commit of its own.
 *
 * `TODO_NO_RESULT` is the mark the lists' "No result yet" already names (#37341 Q1 kept that cell quiet; #45920 makes
 * it loud, countable and unpublishable). scripts/check-stopgaps.mjs reads this table, prints how many marks a build
 * would publish and per page kind, and refuses the deploy; the theme prints the token and the sentence from here, so
 * the page and the gate cannot disagree.
 *
 * Data only: no imports beyond a type, no logic beyond the two lookups below.
 */
import { DIFFERS_BY_CONTEXT, type AppCellStatus } from "./app-cells.ts"

/** The one stopgap state. A second token is a second decision nobody has made. */
export type StopgapId = "TODO_NO_RESULT"

export interface StopgapState {
  readonly id: StopgapId
  /** The page's words for this state; the theme prints these and nothing else. */
  readonly sentence: string
}

export const STOPGAP_STATES: readonly StopgapState[] = [
  { id: "TODO_NO_RESULT", sentence: "We don't have a result for this yet." },
]

export function stopgap(id: StopgapId): StopgapState {
  const state = STOPGAP_STATES.find((entry) => entry.id === id)
  if (state === undefined) throw new Error(`stopgap: unknown state ${id}`)
  return state
}

/** The id every "No result yet" position wears. */
export const NO_RESULT_STOPGAP: StopgapId = "TODO_NO_RESULT"

/**
 * The stored statuses that carry the mark: a position this release has no decided result for — nothing stored at all
 * (`undefined`), a test written but not run here, an untrustworthy run, or two contexts that disagree. These are
 * exactly the members of the lists' "No result yet" bucket (docs/data/result-categories.ts), so a card's mark and a
 * count line's number are the same set. "Untestable" is a decided position and carries nothing (@cpo/term, 13:23Z).
 */
export function carriesNoResultStopgap(status: AppCellStatus | undefined): boolean {
  return (
    status === undefined ||
    status === "probe-todo" ||
    status === "probe-invalid" ||
    status === "probe-conflict" ||
    // @dev/luna5 14:44Z: the count line's bucket is `graded - tested + differs` (result-summary.ts:33), so a cell whose
    // contexts disagree is counted in "No result yet" and must wear the mark too, or the number counts a mark nobody has.
    status === DIFFERS_BY_CONTEXT
  )
}
