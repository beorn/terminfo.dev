/**
 * The shell marks inside the line that owns them (#48209 A, layout B): OSC 133's A to D inside `semantic-prompts` and
 * OSC 633's A to E inside `osc-633-vscode`. Display only: every mark keeps its own test, page, address and count, and
 * P stays a line of its own. A mark that says the opposite of its line keeps a line of its own.
 */
import type { LineStatus } from "./feature-lines.ts"

const YES = "supported"
const NO = "unsupported"

/**
 * The shell marks each of their lines carries (#48209 A, layout B): OSC 133's A to D inside `semantic-prompts` and
 * OSC 633's A to E inside `osc-633-vscode`. P is deliberately absent — it stays a line of its own — and every mark
 * keeps its own id on its own link, so its page and old anchor links still land.
 */
export const MARK_GROUPS: readonly { readonly line: string; readonly marks: readonly string[] }[] = [
  {
    line: "extensions.semantic-prompts",
    marks: ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-d"],
  },
  {
    line: "extensions.osc-633-vscode",
    marks: ["extensions.osc633-a", "extensions.osc633-b", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc633-e"],
  },
]

/** A mark that stands inside its line's row: the mark's own feature and what it says, `undefined` for no result. */
export interface MarkInside<F> {
  readonly mark: F
  readonly status: LineStatus
}

export interface MarkFolding<F> {
  /** The marks each line carries, in the group's declared order; a line with none is absent. */
  readonly inside: ReadonlyMap<string, readonly MarkInside<F>[]>
  /** The marks that keep a line of their own: they contradict their line, or there is no line to stand in. */
  readonly alone: ReadonlySet<string>
}

/**
 * Folds the shell marks into their line. A mark stays inside unless it says the opposite of its line — a yes on a line
 * that says no, or the reverse — or its line has no result at all, in which case there is nothing to stand inside and
 * the mark keeps its own line. A mark with no result stands inside as such. Every mark is in exactly one of the two
 * sets, so a caller that draws lines and then `inside` draws each mark once.
 */
export function foldMarks<F extends { readonly id: string }>(
  features: readonly F[],
  statusOf: (feature: F) => LineStatus,
): MarkFolding<F> {
  const byId = new Map(features.map((feature) => [feature.id, feature]))
  const inside = new Map<string, MarkInside<F>[]>()
  const alone = new Set<string>()
  for (const group of MARK_GROUPS) {
    const line = byId.get(group.line)
    const lineStatus = line ? statusOf(line) : undefined
    const marks = group.marks.map((id) => byId.get(id)).filter((mark) => mark !== undefined)
    for (const mark of marks) {
      const status = statusOf(mark)
      const contradicts = lineStatus === YES ? status === NO : lineStatus === NO ? status === YES : false
      if (line === undefined || lineStatus === undefined || contradicts) {
        alone.add(mark.id)
        continue
      }
      const carried = inside.get(group.line) ?? []
      carried.push({ mark, status })
      inside.set(group.line, carried)
    }
  }
  return { inside, alone }
}

/** The marks one line carries, or undefined where this feature carries none. */
export function marksOfLine(featureId: string): readonly string[] | undefined {
  return MARK_GROUPS.find((group) => group.line === featureId)?.marks
}
