import { displayMeasuredDate } from "./display-version.ts"

interface PartRun {
  readonly run: { readonly runId: string; readonly measuredAt?: string }
  readonly names: string[]
}

/**
 * The runs behind a card graded from its parts, when there is more than one: Kitty's and Ghostty's clipboard halves come
 * from two launches on two days, and one run number led a reader to a run without the other half (page review of
 * Dec 28, #45888).
 */
export function runsBehindParts(
  parts: readonly { readonly feature: string; readonly name: string }[],
  selection: {
    readonly featureResults: Readonly<Record<string, { readonly origin: { readonly runId: string } }>>
    readonly sources: Readonly<Record<string, PartRun["run"]>>
  },
): PartRun[] {
  const runs = new Map<string, PartRun>()
  for (const part of parts) {
    const run = selection.sources[selection.featureResults[part.feature]?.origin.runId ?? ""]
    if (!run?.runId) continue
    const row = runs.get(run.runId) ?? { run, names: [] }
    row.names.push(part.name)
    runs.set(run.runId, row)
  }
  return runs.size > 1 ? [...runs.values()] : []
}

/** "OSC 52 write: Dec 24, 2026, run 94e94517", one per run. */
export const partRunLines = (runs: readonly PartRun[]): string[] =>
  runs.map(({ run, names }) => {
    const day = run.measuredAt ? `${displayMeasuredDate(run.measuredAt)}, ` : ""
    return `${names.join(" and ")}: ${day}run ${run.runId.slice(0, 8)}`
  })

/** Every day a part was tested, oldest first. */
export function partRunDays(runs: readonly PartRun[]): string | undefined {
  const days = runs.flatMap(({ run }) => (run.measuredAt ? [run.measuredAt] : [])).sort()
  return [...new Set(days.map((day) => displayMeasuredDate(day)))].join(" and ") || undefined
}
