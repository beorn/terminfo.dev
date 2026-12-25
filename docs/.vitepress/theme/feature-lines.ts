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

/** What one system says about one feature, with the run behind it: one row of the opened card (#45920). */
export interface SystemReading<C> {
  readonly system: C
  readonly status: LineStatus
  /** When the run that says this was measured, ISO 8601; absent when the page records no date. */
  readonly measuredAt?: string
}

const decided = (status: LineStatus): boolean => status === YES || status === NO

/** The later of two readings; a reading with no date never displaces one with a date. */
function latest<C>(left: SystemReading<C>, right: SystemReading<C>): SystemReading<C> {
  if (!right.measuredAt) return left
  if (!left.measuredAt) return right
  return Date.parse(right.measuredAt) > Date.parse(left.measuredAt) ? right : left
}

/**
 * The system whose card stands in front in the opened card: the one the line draws, and where the systems agree, the
 * one tested last (@dev/36's point 3, answered yes by @cpo/term). The line's own status is preferred, so a card never
 * puts a system in front whose result the line does not show; with nothing decided the order falls back to yes or no,
 * then Untestable, then the page's own order.
 */
export function leadingSystem<C>(readings: readonly SystemReading<C>[], lineStatus: LineStatus): C | undefined {
  const withStatus = (status: LineStatus) => readings.filter((one) => one.status === status)
  const candidate =
    lineStatus !== undefined && withStatus(lineStatus).length
      ? withStatus(lineStatus)
      : readings.filter((one) => decided(one.status)).length
        ? readings.filter((one) => decided(one.status))
        : withStatus("untestable").length
          ? withStatus("untestable")
          : readings
  if (candidate.length === 0) return undefined
  return candidate.reduce(latest).system
}

/** The card's rows in the order it draws them: the system in front first, then the rest as the page lists them. */
export function cardOrder<C>(readings: readonly SystemReading<C>[], front: C | undefined): Array<SystemReading<C>> {
  if (front === undefined) return [...readings]
  const first = readings.filter((one) => one.system === front)
  return [...first, ...readings.filter((one) => one.system !== front)]
}
