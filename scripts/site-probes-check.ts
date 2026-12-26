/**
 * Two rules the built site's payload must hold, checked where the data is fresh — right after the build wrote it
 * (@cpo/term 2026-12-25: "put the check into the build itself, scripts/site-build.ts, where the data is fresh anyway;
 * then no test needs it"). Both are rules of the page, so a failure means a page would publish the wrong words, not
 * that a result is missing:
 *
 * 1. A page header names only versions a shown result was measured on. iTerm2 printed "3.7.9, 3.7.10 · Nov 24 – Dec 24"
 *    over 216 results that were all 3.7.10 from Dec 23 – 24, because a 3.7.9 run still supplied current method code
 *    (#45920 B1). The check reads each column's shown cells and asks whether the version the header carries belongs to
 *    one of the runs they came from, so a header built from every source fails here.
 * 2. A column marks exactly the positions its count line counts. The chip a cell wears (docs/data/stopgaps.ts) and the
 *    "no result yet" number (docs/data/result-summary.ts) are one set, and a page that prints a number for a mark
 *    nobody wears — or wears a mark its own number leaves out — is telling a reader two things (#45920 A4).
 *
 * Data in, findings out: no reading of files, so the same function answers the build and the tests.
 */
import type { ProbeData } from "../docs/data/probes.data.ts"
import { carriesNoResultStopgap } from "../docs/data/stopgaps.ts"
import { shownResultRunIds } from "../docs/data/measured-sources.ts"
import { displayVersion } from "../docs/.vitepress/theme/display-version.ts"

export interface HeaderFinding {
  readonly columns: number
  /** One line per page that names a version no shown result was measured on. */
  readonly offenders: string[]
}

export interface StopgapFinding {
  readonly columns: number
  readonly marked: number
  readonly counted: number
  /** One line per column whose mark count and count-line number disagree. */
  readonly disagreements: string[]
}

/** A cell's status as the page reads it: the joined verdict first, the stored one as the fallback. */
function statusOf(cell: { status?: string; joined?: { status?: string } } | undefined): string | undefined {
  return cell?.joined?.status ?? cell?.status
}

export function checkHeaderVersions(data: Pick<ProbeData, "backends" | "selectedByBackend">): HeaderFinding {
  const offenders: string[] = []
  let columns = 0
  for (const backend of data.backends) {
    const selected = data.selectedByBackend[backend.name]?.selected
    if (!selected) throw new Error(`site-probes-check: ${backend.name} has no selected context`)
    const sources = Object.values(selected.sources)
    const shown = shownResultRunIds(Object.values(selected.featureResults))
    // A column that shows nothing has no shown run to name; its header keeps the sources it has.
    if (shown.size === 0) continue
    columns += 1
    const shownVersions = new Set(
      sources.filter((source) => shown.has(source.runId)).map((source) => displayVersion(source.subject.version)),
    )
    for (const version of backend.versions) {
      if (!shownVersions.has(version)) offenders.push(`${backend.name}: names ${version} from a run with no shown result`)
    }
  }
  return { columns, offenders }
}

export function checkStopgapMarks(
  data: Pick<ProbeData, "backends" | "selectedByBackend" | "releaseCatalogIds" | "releaseBars">,
): StopgapFinding {
  const graded = data.releaseCatalogIds
  let marked = 0
  let counted = 0
  const disagreements: string[] = []
  for (const backend of data.backends) {
    const selected = data.selectedByBackend[backend.name]?.selected
    if (!selected) throw new Error(`site-probes-check: ${backend.name} has no selected context`)
    const columnMarked = graded.filter((featureId) => {
      const status = statusOf(selected.featureResults[featureId])
      // An App only position is in the catalogue and deliberately out of the counts (#38772), so it wears no mark.
      return status !== "app-only" && carriesNoResultStopgap(status as Parameters<typeof carriesNoResultStopgap>[0])
    }).length
    const counts = data.releaseBars[backend.name]?.counts ?? {}
    const columnCounted =
      (counts["probe-todo"] ?? 0) +
      (counts["probe-invalid"] ?? 0) +
      (counts["probe-conflict"] ?? 0) +
      (counts["differs-by-context"] ?? 0)
    marked += columnMarked
    counted += columnCounted
    if (columnMarked !== columnCounted) {
      disagreements.push(`${backend.name}: ${columnMarked} marked, ${columnCounted} counted`)
    }
  }
  return { columns: data.backends.length, marked, counted, disagreements }
}
