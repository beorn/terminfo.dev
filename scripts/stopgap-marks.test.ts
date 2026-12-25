/**
 * @failure  A page counts a "no result yet" position and the cell wears no mark, or a cell wears the mark and the count
 *           line leaves it out: the chip on a row and the number in the count line stop being the same set, so one of
 *           them lies about what refuses this release (#45920 A4, @cpo/term 13:23Z).
 * @level    l1
 * @consumer docs/data/stopgaps.ts, docs/.vitepress/theme/ResultEvidenceCell.vue and docs/terminals/[id].md's count line
 * @testonly none
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { carriesNoResultStopgap, NO_RESULT_STOPGAP, STOPGAP_STATES, stopgap } from "../docs/data/stopgaps.ts"
import { evidenceStatus, NO_RESULT_STATUS } from "../docs/.vitepress/theme/evidence-status.ts"
import { siteProbesPath } from "./site-out.ts"
import type { FeatureResultStatus } from "../packages/probe-defs/src/types.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

/** A published cell's status as the page reads it: the joined verdict first, the stored one as the fallback. */
const statusOf = (cell: { status?: string; joined?: { status?: string } } | undefined) =>
  (cell?.joined?.status ?? cell?.status) as FeatureResultStatus | undefined

describe("the stopgap mark", () => {
  it("is one mark whose sentence is the data's, and a status the lists draw as no result", () => {
    // @cpo/term 13:23Z: one mark. A second token would be a second decision nobody has made.
    expect(STOPGAP_STATES).toHaveLength(1)
    expect(NO_RESULT_STOPGAP).toBe("TODO_NO_RESULT")
    expect(stopgap(NO_RESULT_STOPGAP).sentence).toBe("We don't have a result for this yet.")
    // The set the mark covers is exactly the set the lists draw as "No result yet"; a decided status never wears it.
    for (const status of [undefined, "probe-todo", "probe-invalid", "probe-conflict"] as const) {
      expect(carriesNoResultStopgap(status)).toBe(true)
      expect(evidenceStatus("fixture.feature", status)).toBe(NO_RESULT_STATUS)
    }
    for (const status of ["supported", "unsupported", "untestable", "differs-by-context", "app-only"] as const) {
      expect(carriesNoResultStopgap(status as FeatureResultStatus)).toBe(false)
      expect(evidenceStatus("fixture.feature", status as FeatureResultStatus)).not.toBe(NO_RESULT_STATUS)
    }
  })

  it("prints the data's token and sentence, never a copy, on the row, the card and the count line", () => {
    const cell = readFileSync(join(root, "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(cell).toContain("{{ NO_RESULT_STOPGAP }}")
    expect(cell).toContain("stopgap(NO_RESULT_STOPGAP).sentence")
    const page = readFileSync(join(root, "docs/terminals/[id].md"), "utf8")
    // The count line's bucket wears the token only where it counts something: zero keeps the plain words, because a
    // page with nothing to flag must not carry a mark that refuses its own publish.
    expect(page).toContain("STOPGAP_BUCKET_WORD = bucketWord(\"no-result\")")
    expect(page).toContain("${number} ${NO_RESULT_STOPGAP}")
    expect(page).toContain("number > 0")
  })
})

interface FinishedColumn {
  name: string
  kind: string
  counts: Record<string, number>
  featureResults: Record<string, { status?: string; joined?: { status?: string } } | undefined>
}
interface FinishedPayload {
  backends: { name: string }[]
  releaseCatalogIds: string[]
  selectedByBackend: Record<string, { selected?: { subject?: { kind?: string }; featureResults?: FinishedColumn["featureResults"] } }>
  releaseBars: Record<string, { counts: Record<string, number> }>
}

describe("the chip and the count line are the same set, over every published column", () => {
  // Read from the build's finished payload, not rebuilt: the corpus load alone is 115.8 s (measured-sources.test.ts has
  // the same note). A column's marked cells are the chip's own predicate over the catalogue the page counts.
  const probesPath = siteProbesPath(root)
  const finished = existsSync(probesPath)

  it.skipIf(!finished)("marks exactly what the count line counts, in every column", () => {
    const { data } = JSON.parse(readFileSync(probesPath, "utf8")) as { data: FinishedPayload }
    const graded = data.releaseCatalogIds
    const columns: FinishedColumn[] = []
    for (const backend of data.backends) {
      const selected = data.selectedByBackend[backend.name]?.selected
      if (!selected) throw new Error(`Missing selected context for ${backend.name}`)
      columns.push({
        name: backend.name,
        kind: selected.subject?.kind ?? "term",
        counts: data.releaseBars[backend.name]?.counts ?? {},
        featureResults: selected.featureResults ?? {},
      })
    }
    const markedIn = (column: FinishedColumn) =>
      graded.filter((featureId) => {
        const status = statusOf(column.featureResults[featureId])
        // An App only position is in the catalogue and deliberately out of the counts (#38772), so it wears no mark.
        return status !== "app-only" && carriesNoResultStopgap(status)
      })
    const countedIn = (column: FinishedColumn) =>
      (column.counts["probe-todo"] ?? 0) +
      (column.counts["probe-invalid"] ?? 0) +
      (column.counts["probe-conflict"] ?? 0) +
      (column.counts["differs-by-context"] ?? 0)

    const disagreements = columns
      .filter((column) => markedIn(column).length !== countedIn(column))
      .map((column) => `${column.name}: ${markedIn(column).length} marked, ${countedIn(column)} counted`)
    expect(disagreements).toEqual([])

    // The numbers themselves are the corpus's, not the rule's, so they are reported rather than pinned: a data
    // placement may move them (it did while this was written, 2074 -> 2098 when main 9643a2787c went in) and a rule
    // test that failed on a placed result would be measuring the catalogue, not the page. What is pinned is the shape:
    // every column that counts a stopgap marks it, and no column marks one it does not count.
    const marked = columns.reduce((sum, column) => sum + markedIn(column).length, 0)
    expect(marked).toBe(columns.reduce((sum, column) => sum + countedIn(column), 0))
    expect(marked).toBeGreaterThan(0)
    expect(columns.filter((column) => column.kind === "lib").reduce((sum, column) => sum + markedIn(column).length, 0)).toBeGreaterThan(0)
  })
})
