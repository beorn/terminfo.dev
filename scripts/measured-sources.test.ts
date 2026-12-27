/**
 * @failure  A page header names a version or a measured date from a run that supplies no shown result on that page:
 *           iTerm2 printed "3.7.9, 3.7.10 · measured Nov 24 – Dec 24" while every one of its 216 shown results was
 *           3.7.10 measured Dec 23 – Dec 24, because a 3.7.9 run still supplied current method code (#45920 B1,
 *           @cpo/term repairs-1225.md, 2026-12-25).
 * @level    l1
 * @consumer Site headers: terminal pages, the home and backend lists, and compare (measuredSourceRuns in
 *           docs/data/measured-sources.ts); the corpus rule runs in the build (scripts/site-build.ts)
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { listedSourceRuns, measuredSourceRuns, shownResultRunIds } from "../docs/data/measured-sources.ts"
import { displayMeasuredRange, displayVersion, displayVersions } from "../docs/.vitepress/theme/display-version.ts"
import { checkHeaderVersions } from "./site-probes-check.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

const run = (runId: string, version: string, measuredAt: string) => ({ runId, subject: { version }, measuredAt })

describe("measuredSourceRuns", () => {
  it("keeps a run that supplies a shown result and drops one that supplies none", () => {
    const sources = [run("old", "3.7.9", "2026-11-24T09:44:30.521Z"), run("new", "3.7.10", "2026-12-23T17:35:02.089Z")]
    const cells = [{ origin: { runId: "new" } }, { origin: { runId: "new" } }]
    expect(measuredSourceRuns(sources, cells).map((source) => source.runId)).toEqual(["new"])
  })

  it("keeps every source when the selection records no cell origins", () => {
    const sources = [run("a", "1.0", "2026-12-01T00:00:00.000Z"), run("b", "1.1", "2026-12-02T00:00:00.000Z")]
    expect(measuredSourceRuns(sources, undefined).map((source) => source.runId)).toEqual(["a", "b"])
    expect(measuredSourceRuns(sources, []).map((source) => source.runId)).toEqual(["a", "b"])
  })

  it("keeps the sources' own order and every run that shows a cell", () => {
    const sources = [run("b", "1.1", "2026-12-02T00:00:00.000Z"), run("a", "1.0", "2026-12-01T00:00:00.000Z")]
    const cells = [{ origin: { runId: "a" } }, { origin: { runId: "b" } }]
    expect(measuredSourceRuns(sources, cells).map((source) => source.runId)).toEqual(["b", "a"])
    expect([...shownResultRunIds(cells)].sort()).toEqual(["a", "b"])
  })

  it("lists the runs behind a result or the words beside one, and no replaced run (#45888)", () => {
    const sources = [{ runId: "old" }, { runId: "new" }, { runId: "setting" }]
    const cells = [{ origin: { runId: "new" }, supplement: { runId: "setting" } }, { origin: { runId: "new" } }]
    expect(listedSourceRuns(sources, cells).map((run) => run.runId)).toEqual(["new", "setting"])
    expect(listedSourceRuns(sources, [])).toEqual(sources)
    expect(listedSourceRuns(sources, undefined)).toEqual(sources)
  })

  it("keeps iTerm2's own case: the version and the range are the shown runs'", () => {
    const sources = [
      run("old", "3.7.9", "2026-11-24T09:44:30.521Z"),
      run("new", "3.7.10", "2026-12-23T17:35:02.089Z"),
      run("later", "3.7.10", "2026-12-24T09:12:00.000Z"),
    ]
    const cells = [{ origin: { runId: "new" } }, { origin: { runId: "later" } }]
    expect(displayVersions(Object.values(sources)).sort()).toEqual(["3.7.10", "3.7.9"])
    const shownRuns = measuredSourceRuns(sources, cells)
    expect(displayVersions(shownRuns)).toEqual(["3.7.10"])
    // The days are what this case is about; ICU may set the space beside the dash as a thin one (Node 24 / ICU 78
    // emits U+2009 there, Bun emits U+0020), so the two are compared as one space.
    const range = displayMeasuredRange(shownRuns.map((source) => source.measuredAt)).replace(/\s/g, " ")
    expect(range).toBe("Dec 23 – 24, 2026")
  })
})

/**
 * The corpus rule itself runs in the build (scripts/site-build.ts prints "header versions from a run with no shown
 * result: 0 of N columns"), where the payload is fresh. Here it is the rule on a fixture, so a header built from every
 * source is red in the suite too — and the whole file stays under a second (@cpo/term 2026-12-25: 119 s was too much).
 */
describe("a header names no version a shown result was not measured on", () => {
  const fixture = (versions: string[], shown: string) =>
    ({
      backends: [{ name: "iterm2", versions }],
      selectedByBackend: {
        iterm2: {
          selected: {
            sources: {
              old: {
                ...run("old", "3.7.9", "2026-11-24T09:44:30.521Z"),
                subject: { id: "iterm2", kind: "term", version: "3.7.9" },
              },
              new: {
                ...run("new", "3.7.10", "2026-12-23T17:35:02.089Z"),
                subject: { id: "iterm2", kind: "term", version: "3.7.10" },
              },
            },
            featureResults: { "cursor.reverse-wrap": { origin: { runId: shown } } },
          },
        },
      },
    }) as unknown as Parameters<typeof checkHeaderVersions>[0]

  it("passes a header that names the run its cells came from", () => {
    expect(checkHeaderVersions(fixture(["3.7.10"], "new"))).toEqual({ columns: 1, offenders: [] })
  })

  it("fails a header that names a run supplying no shown result", () => {
    const found = checkHeaderVersions(fixture(["3.7.9", "3.7.10"], "new"))
    expect(found.offenders).toEqual(["iterm2: names 3.7.9 from a run with no shown result"])
  })

  it("reads measuredSourceRuns at every header, so a superseded run cannot name a version", () => {
    for (const path of ["docs/terminals/[id].md", "docs/compare/[id].paths.ts", "docs/data/probes.data.ts"]) {
      expect(readFileSync(join(root, path), "utf8")).toContain("measuredSourceRuns(")
    }
  })
})
