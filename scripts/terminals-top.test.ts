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
    expect(source).toContain('<details v-if="p.terminalBody" class="terminal-about">')
    expect(source).not.toMatch(/v-else-if="p\.terminalBody"/u)
  })

  it("keeps the Analysis fold out and names only the systems a column actually shows", () => {
    expect(source).not.toContain('class="analysis"')
    expect(source).toContain(".filter((column) => column.shown > 0)")
    expect(source).toContain("Results: {{ measuredSystems }}.")
  })
})
