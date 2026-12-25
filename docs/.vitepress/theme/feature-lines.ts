/**
 * One line per feature on a terminal page, or one line per system where the systems say a yes and a no (#45920, layout B).
 *
 * A page with one system draws one line per feature, as tmux's list always has. A page with several draws the same list:
 * where every system with a decided result agrees, the line stands once and shows that result; where one says yes and
 * another no, each of those systems gets its own line, because the page cannot say both. A system that is Untestable or
 * has no result never splits a line — it is named in the opened card instead. Exactly one line per feature carries the
 * page anchor, so `id="feature-…"` stays once and old links still land.
 */

/** What one system says about one feature: the stored status, or nothing when the system has no result. */
export type LineStatus = string | undefined

export interface FeatureLine<F, C> {
  readonly feature: F
  /** The system whose result the line draws; the page's only one, or the one whose yes or no stands on a split line. */
  readonly system: C | undefined
  /** True where this line exists only because a yes met a no between systems. */
  readonly split: boolean
  /** True for the one line of the feature that carries `id="feature-…"`: the first, itself on a split. */
  readonly anchor: boolean
}

const YES = "supported"
const NO = "unsupported"

/**
 * The lines a page draws for its features. `statusOf` reads one system's result for one feature; it is called once per
 * feature and system, in the order the systems are given, and the lines keep that order.
 */
export function featureLines<F extends { readonly id: string }, C>(
  features: readonly F[],
  systems: readonly C[],
  statusOf: (system: C, feature: F) => LineStatus,
): Array<FeatureLine<F, C>> {
  const lines: Array<FeatureLine<F, C>> = []
  for (const feature of features) {
    if (systems.length <= 1) {
      lines.push({ feature, system: systems[0], split: false, anchor: true })
      continue
    }
    const said = systems.map((system) => ({ system, status: statusOf(system, feature) }))
    const hasYes = said.some((one) => one.status === YES)
    const hasNo = said.some((one) => one.status === NO)
    if (hasYes && hasNo) {
      const decided = said.filter((one) => one.status === YES || one.status === NO)
      decided.forEach((one, at) => lines.push({ feature, system: one.system, split: true, anchor: at === 0 }))
      continue
    }
    const lead =
      said.find((one) => one.status === YES) ??
      said.find((one) => one.status === NO) ??
      said.find((one) => one.status === "untestable") ??
      said[0]
    lines.push({ feature, system: lead?.system, split: false, anchor: true })
  }
  return lines
}
