/**
 * @failure  A terminal page's top has grown back: the description, the compare links, the link line and the About fold stand
 *           above the results again, the Analysis fold returns, a multiplexer's About text renders open, or a column with no
 *           shown result is drawn as a system the page shows (#45920 B3/B4/B5/B7, @cpo/term repairs-1225.md 2026-12-25).
 * @level    l2
 * @consumer docs/terminals/[id].md — every terminal, backend and multiplexer page
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const source = readFileSync(new URL("../docs/terminals/[id].md", import.meta.url), "utf8")

describe("the terminal page top", () => {
  it("draws the count line and the bar before the About fold, and keeps every About body folded", () => {
    const score = source.indexOf('class="score-card"')
    const about = source.indexOf('class="terminal-about"')
    const details = source.indexOf('class="run-context"')
    expect(score).toBeGreaterThan(-1)
    expect(about).toBeGreaterThan(score)
    expect(details).toBeGreaterThan(score)
    // B4: the fold carries every page kind, so a multiplexer's three paragraphs are folded like an app's.
    expect(source).toContain('<details v-if="hasAbout" class="terminal-about">')
    expect(source).not.toMatch(/v-else-if="p\.terminalBody"/u)
    // B5: Technical details is drawn for a page over several systems too, not only for a single-system page.
    expect(source).toContain('<details v-if="selectedRun" class="run-context">')
    expect(source).not.toContain('v-if="selectedRun && !multipleSystems"')
  })

  it("keeps the Analysis fold out and names only the systems a column actually shows", () => {
    expect(source).not.toContain('class="analysis"')
    // K18 (@cpo/term 2026-12-25): "Results on Linux" — the rows are the leading system's, and the line says so.
    expect(source).toContain("Results on ${displayOs(lead.measured.os)}")
  })

  it("takes every header version and date from the runs a page shows", () => {
    // B1: both header paths read measuredSourceRuns, so a superseded run cannot name a version.
    expect(source).toContain("measuredSourceRuns(")
    expect(source).toContain("measuredSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults))")
    expect(source).toContain("measuredSourceRuns(sourceRuns.value, Object.values(selectedRun.value?.featureResults ?? {}))")
  })
})
