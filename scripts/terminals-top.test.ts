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
import { tmuxVariant } from "../docs/data/tmux-settings.ts"

const source = readFileSync(new URL("../docs/terminals/[id].md", import.meta.url), "utf8")
const paths = readFileSync(new URL("../docs/terminals/[id].paths.ts", import.meta.url), "utf8")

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

  it("keeps the Analysis fold out and names only the system the rows below it are", () => {
    expect(source).not.toContain('class="analysis"')
    // K18 revised (@cpo/term 2026-12-25): "Results on Linux" stands once, above the first group. The counts it used to
    // repeat ("Results on Linux: 263 and 2 on macOS") are gone, and each system keeps its own count line.
    expect(source).toContain("The results below are from ${displayOs(osColumns[0].measured.os)}")
    // #45888: it stands after the box with every system's counts and before the first group, or it heads the wrong ones.
    const line = source.indexOf('class="systems-line"')
    expect(line).toBeGreaterThan(
      source.indexOf("</section>", source.indexOf('v-if="multipleSystems" class="score-card"')),
    )
    expect(line).toBeLessThan(source.indexOf('class="category-section"'))
    // The page data carries no runtime, so this line could only ever say "unknown".
    expect(source).not.toContain("Collector runtime")
    expect(source).not.toContain("measuredSystems")
    // A small system's count is a link into the rows that count it, inside Technical details.
    expect(source).toContain("'#system-results-' + column.name")
  })

  it("says a multiplexer's settings in cpo/term's words, and calls a setting off by default only when it is", () => {
    // B4 (@cpo/term 2026-12-25): "focus-events on; set-titles on; default off" became one sentence a reader can parse.
    const focus = "tmux: focus-events on"
    const both = 'tmux: focus-events on; set-titles on; set-titles-string "#T"'
    expect(tmuxVariant([focus])).toBe("focus-events on (off by default)")
    expect(tmuxVariant([both, both])).toBe("focus-events and set-titles on (off by default)")
    // Only what every run had on: six of 251 results had set-titles, and the header claimed it for all (#45888).
    expect(tmuxVariant([focus, both])).toBe("focus-events on (off by default)")
    // tmux 3.8's runs record a config file's name, or set-titles alone; neither had focus-events on.
    expect(tmuxVariant(["/out/mux-empty.conf"])).toBeUndefined()
    expect(tmuxVariant([focus, null])).toBeUndefined()
    expect(tmuxVariant(["tmux: set-titles on"])).toBe("set-titles on (off by default)")
    expect(source).toContain("{{ p.terminalVariant }}")
  })

  it("shows the newest results only, never an older run's (#45888)", () => {
    // 122 older results said the opposite of today's, often for the same version, because the tests got better since.
    expect(source).not.toMatch(/<select|otherRuns|runSha/)
    expect(paths).not.toContain("otherRuns")
    expect(source).toContain('<a href="/api">the data download</a>')
  })

  it("takes every header version and date from the runs a page shows", () => {
    // B1: both header paths read measuredSourceRuns, so a superseded run cannot name a version.
    expect(source).toContain("measuredSourceRuns(")
    expect(source).toContain(
      "measuredSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults))",
    )
    expect(source).toContain("measuredSourceRuns(sourceRuns, Object.values(selectedRun?.featureResults ?? {}))")
  })
})
