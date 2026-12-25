/**
 * The runs a page's version-and-date header may name (#45920 B1, @cpo/term 2026-12-25): only runs
 * that supply at least one shown result. A run whose cells were all superseded, or that only
 * supplied current method code, prints nothing a reader can see, so it never names the header.
 * A selection that records no cell origins keeps its sources: an absence of origins is not proof.
 */

export interface MeasuredSourceRun {
  readonly runId: string
}

interface ShownCell {
  readonly origin?: { readonly runId: string }
}

export function shownResultRunIds(cells: Iterable<ShownCell>): Set<string> {
  const ids = new Set<string>()
  for (const cell of cells) if (cell.origin) ids.add(cell.origin.runId)
  return ids
}

export function measuredSourceRuns<Run extends MeasuredSourceRun>(
  sources: readonly Run[],
  cells: Iterable<ShownCell> | undefined,
): Run[] {
  if (!cells) return [...sources]
  const shown = shownResultRunIds(cells)
  if (shown.size === 0) return [...sources]
  const kept = sources.filter((source) => shown.has(source.runId))
  return kept.length > 0 ? kept : [...sources]
}
