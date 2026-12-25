/**
 * @failure  A page header names a version or a measured date from a run that supplies no shown result on that page:
 *           iTerm2 printed "3.7.9, 3.7.10 · measured Nov 24 – Dec 24" while every one of its 216 shown results was
 *           3.7.10 measured Dec 23 – Dec 24, because a 3.7.9 run still supplied current method code (#45920 B1,
 *           @cpo/term repairs-1225.md, 2026-12-25).
 * @level    l1
 * @consumer Site headers: terminal pages, the home and backend lists, and compare (measuredSourceRuns in
 *           docs/data/measured-sources.ts)
 * @testonly none
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { measuredSourceRuns, shownResultRunIds } from "../docs/data/measured-sources.ts"
import { displayMeasuredRange, displayVersion, displayVersions } from "../docs/.vitepress/theme/display-version.ts"
import { siteProbesPath } from "./site-out.ts"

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
})

/**
 * The build's finished payload, read rather than rebuilt (@cpo/term 2026-12-25, #45920). Building the page data again
 * costs 115.8 s in `loadCurrentResults` alone — over the 30 s a single rule is allowed — while `content/probes.json` is
 * what the pages are rendered from and holds the same headers, sources and cells. Where no build has run the case says
 * so and skips; the call-site pin below runs either way, so a header reverting to every source is red without a build.
 */
interface FinishedSource {
  runId: string
  subject: { version: string }
  measuredAt: string
}
interface FinishedSelected {
  sources: Record<string, FinishedSource>
  featureResults: Record<string, { origin?: { runId?: string } } | undefined>
}
interface FinishedProbes {
  backends: { name: string; versions: string[] }[]
  selectedByBackend: Record<string, { selected?: FinishedSelected }>
}

describe("every page's header versions come from runs that supply a shown result", () => {
  const probesPath = siteProbesPath(root)
  const finished = existsSync(probesPath)

  it.skipIf(!finished)("walks every published context in the built payload, and names iTerm2's own case", () => {
    const { data } = JSON.parse(readFileSync(probesPath, "utf8")) as { data: FinishedProbes }
    const offenders: string[] = []
    let checked = 0
    for (const backend of data.backends) {
      const selected = data.selectedByBackend[backend.name]?.selected
      if (!selected) throw new Error(`Missing selected context for ${backend.name}`)
      const sources = Object.values(selected.sources)
      const cells = Object.values(selected.featureResults)
      const shown = shownResultRunIds(cells)
      // A context that shows nothing has no shown run to name; its header keeps the sources it has.
      if (shown.size === 0) continue
      checked += 1
      const shownVersions = new Set(
        sources.filter((source) => shown.has(source.runId)).map((source) => displayVersion(source.subject.version)),
      )
      for (const version of backend.versions) {
        if (!shownVersions.has(version)) offenders.push(`${backend.name}: names ${version} from a run with no shown result`)
      }
      // The header is the rule's own answer, not a set that merely contains it.
      expect(backend.versions).toEqual(displayVersions(measuredSourceRuns(sources, cells)))
    }
    expect(offenders).toEqual([])
    expect(checked).toBeGreaterThan(0)

    const iterm2 = data.selectedByBackend["iterm2"]?.selected
    if (!iterm2) throw new Error("Missing the iTerm2 context")
    const sources = Object.values(iterm2.sources)
    const cells = Object.values(iterm2.featureResults)
    expect(sources.map((source) => displayVersion(source.subject.version))).toContain("3.7.9")
    const shownRuns = measuredSourceRuns(sources, cells)
    expect(displayVersions(shownRuns)).toEqual(["3.7.10"])
    expect(displayMeasuredRange(shownRuns.map((source) => source.measuredAt))).toBe("Dec 23 – 24, 2026")
  })

  it("reads measuredSourceRuns at every header, so a superseded run cannot name a version", () => {
    for (const path of ["docs/terminals/[id].md", "docs/compare/[id].paths.ts", "docs/data/probes.data.ts"]) {
      expect(readFileSync(join(root, path), "utf8")).toContain("measuredSourceRuns(")
    }
  })
})
