/**
 * @failure  A page counts a "no result yet" position and the cell wears no mark, or a cell wears the mark and the count
 *           line leaves it out: the chip on a row and the number in the count line stop being the same set, so one of
 *           them lies about what refuses this release (#45920 A4, @cpo/term 13:23Z).
 * @level    l1
 * @consumer docs/data/stopgaps.ts, docs/.vitepress/theme/ResultEvidenceCell.vue and docs/terminals/[id].md's count line;
 *           the corpus rule runs in the build (scripts/site-build.ts)
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { carriesNoResultStopgap, NO_RESULT_STOPGAP, STOPGAP_STATES, stopgap } from "../docs/data/stopgaps.ts"
import { checkStopgapMarks } from "./site-probes-check.ts"
import type { FeatureResultStatus } from "../packages/probe-defs/src/types.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

describe("the stopgap mark", () => {
  it("is one mark whose sentence is the data's", () => {
    // @cpo/term 13:23Z: one mark. A second token would be a second decision nobody has made.
    expect(STOPGAP_STATES).toHaveLength(1)
    expect(NO_RESULT_STOPGAP).toBe("TODO_NO_RESULT")
    expect(stopgap(NO_RESULT_STOPGAP).sentence).toBe("We don't have a result for this yet.")
  })

  it("covers every position this release has no decided result for, and no decided one", () => {
    // The stored statuses the lists draw as no result.
    for (const status of [undefined, "probe-todo", "probe-invalid", "probe-conflict"] as const) {
      expect(carriesNoResultStopgap(status)).toBe(true)
    }
    // @dev/luna6 2026-12-25: a cell whose contexts disagree is counted in the same bucket, so it wears the mark too.
    expect(carriesNoResultStopgap("differs-by-context" as FeatureResultStatus)).toBe(true)
    for (const status of ["supported", "unsupported", "untestable", "app-only"] as const) {
      expect(carriesNoResultStopgap(status as FeatureResultStatus)).toBe(false)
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

/**
 * The corpus rule itself runs in the build (scripts/site-build.ts prints "stopgap marks: N marked and N counted over N
 * columns" and stops when they disagree), where the payload is fresh. Here it is the rule on fixtures, so the equality
 * is pinned in the suite as well — and the file reads no data file at all (@cpo/term 2026-12-25).
 */
describe("a column marks exactly what its count line counts", () => {
  const fixture = (counts: Record<string, number>) =>
    ({
      releaseCatalogIds: ["cursor.reverse-wrap", "cursor.vpa", "cursor.cup-boundaries", "cursor.hpl"],
      backends: [{ name: "kitty" }],
      selectedByBackend: {
        kitty: {
          selected: {
            featureResults: {
              "cursor.reverse-wrap": { status: "supported" },
              // no cell at all: the position this release has no result for
              "cursor.vpa": undefined,
              // in the catalogue and deliberately out of the counts (#38772)
              "cursor.cup-boundaries": { status: "app-only" },
              // two contexts that disagree: counted in the same bucket, so marked
              "cursor.hpl": { joined: { status: "differs-by-context" } },
            },
          },
        },
      },
      releaseBars: { kitty: { counts } },
    }) as unknown as Parameters<typeof checkStopgapMarks>[0]

  it("counts the two positions the marks are on, and agrees with the count line", () => {
    const found = checkStopgapMarks(fixture({ supported: 1, "app-only": 1, "probe-todo": 1, "differs-by-context": 1 }))
    expect(found).toEqual({ columns: 1, marked: 2, counted: 2, disagreements: [] })
  })

  it("names a column whose number and marks disagree, in both directions", () => {
    expect(checkStopgapMarks(fixture({ supported: 1, "probe-todo": 3 })).disagreements).toEqual([
      "kitty: 2 marked, 3 counted",
    ])
    expect(checkStopgapMarks(fixture({ supported: 1 })).disagreements).toEqual(["kitty: 2 marked, 0 counted"])
  })
})
