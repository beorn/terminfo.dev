/**
 * The three small rules the row and the opened card took on 2026-12-25 (@cpo/term's look at the first full build).
 * They live here, apart from the page that draws them, so each one can be read and tested on its own.
 */

/**
 * A feature name's pieces, split after each underscore: "…(FTCS_COMMAND_EXECUTED)" becomes three parts, and the row
 * draws a <wbr> between them. A name that fits its line is unchanged — the break only happens where the line cannot
 * hold the word — and a name is never cut inside one (#45920, @cpo/term 2026-12-25: break after "_", never cut).
 */
export const nameParts = (name: string): string[] => name.split(/(?<=_)/u)

/**
 * A build's version shortened to the day it carries ("20240203-110809-5046fc22" → "20240203…"), for the line that
 * names the other systems where the version is context and not the subject. Anything that does not begin with a
 * build's date stays as stored: "0-unstable-2026-12-10" and "3.7.10" are already as short as they should be.
 */
export const shortBuildVersion = (version: string): string =>
  /^\d{8}-/u.test(version) ? `${version.slice(0, 8)}…` : version

/** One mark as the row draws it: the word it says, and the tone that colours its letters. */
export interface MarkLike {
  readonly word: string
  readonly tone?: string
}

export interface MarkWordGroup<M> {
  /** The word this group says, or `undefined` when it agrees with the line and the pill already says it. */
  readonly word: string | undefined
  readonly tone?: string
  readonly marks: M[]
}

/**
 * The marks of one line, grouped by what they say. A mark whose word matches its line's own result word carries letters
 * alone — what agrees is said once, in the pill — and the word stays where it differs (Untestable, No result yet).
 * Groups keep the marks' order, so the letters read A, B, C, D however they group (#45920, @cpo/term 2026-12-25).
 */
export function markWordGroups<M extends MarkLike>(kept: readonly M[], lineWord: string): MarkWordGroup<M>[] {
  const groups: MarkWordGroup<M>[] = []
  for (const mark of kept) {
    const word = mark.word === lineWord ? undefined : mark.word
    const last = groups[groups.length - 1]
    if (last !== undefined && last.word === word) last.marks.push(mark)
    else groups.push({ word, tone: mark.tone, marks: [mark] })
  }
  return groups
}

/** A candidate row for the card's line, before the rule below decides whether the line names it at all. */
export interface SystemCandidate {
  /** Whether this system measured the feature at all — `false` is the row that would read "No result yet". */
  readonly hasResult: boolean
}

/**
 * The systems the card's line names: only those that have a result. A system with no result at all said "No result yet"
 * on nearly every card — 2 results on macOS of Kitty's hundreds — and told a reader nothing the score cards at the top of
 * the page do not; when none is left the line is not drawn at all (@cpo/term 2026-12-25).
 */
export const withResults = <R extends SystemCandidate>(rows: readonly R[]): R[] => rows.filter((row) => row.hasResult)
