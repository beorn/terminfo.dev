/**
 * @failure A page says in words what a result card shows ("In our run it showed 24-bit color"), or lists a command
 *   under a standard that doesn't define it, because the sentence or tag taken out here no longer matches the catalogue.
 * @level l1
 * @consumer terminfo.dev terminal and standards pages (page review of Dec 28, #45888)
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { loadFeatures, loadTerminals } from "@terminfo/catalog"
import {
  GROK_BUILD_LABEL,
  NOT_SHOWN,
  publicAbout,
  publicDescription,
  publicTerminalLabel,
} from "../docs/data/public-about.ts"
import { withPublicNames } from "../docs/data/public-features.ts"

const content = join(import.meta.dirname, "..", "content")

describe("what the pages leave out of the catalogue", () => {
  it("each sentence is still in its About text, and the rest of the text stays", () => {
    const terminals = loadTerminals(content)
    for (const [id, sentences] of Object.entries(NOT_SHOWN)) {
      const body = terminals[id]?.body ?? ""
      for (const sentence of sentences) expect.soft(body, id).toContain(sentence)
      const length = sentences.reduce((n, sentence) => n + sentence.length, 0)
      expect.soft(publicAbout(body), id).toHaveLength(body.length - length)
    }
  })

  it("no command stands under a standard that doesn't define it", () => {
    const features = withPublicNames(loadFeatures(content))
    const under = (tag: string) => Object.keys(features).filter((id) => features[id]!.tags?.includes(tag))
    const underline = ["sgr.underline-color-indexed", "sgr.underline-color-rgb", "sgr.underline-color-reset"]
    for (const id of [...underline, "text.index", "erase.el-with-attrs"])
      expect.soft(under("ecma-48")).not.toContain(id)
    for (const id of ["sgr.faint", "editing.insert-lines", "editing.delete-lines"])
      expect.soft(under("vt100")).not.toContain(id)
    expect
      .soft(under("xterm-extensions").filter((id) => /osc8|reflow|ligatures|^scrollback|scheme/.test(id)))
      .toEqual([])
    // Each one's command switches a private mode, or saves or restores one.
    const modes = under("dec-private-modes").filter(
      (id) => !/\?(?:\d+|Pm)[hlsr]/.test((features[id]!.sequence ?? "").replace(/\s/g, "")),
    )
    expect.soft(modes).toEqual([])
  })

  it("the catalogue itself keeps the old tags: they are part of the test's fingerprint", () => {
    const raw = JSON.parse(readFileSync(join(content, "features.json"), "utf8")) as Record<string, { tags?: string[] }>
    expect(raw["sgr.faint"]?.tags).toEqual(["ecma-48", "vt100"])
  })

  it("shows Grok Build (formerly Cursor) in xterm.js texts and terminal labels while keeping /terminals/cursor", () => {
    const terminals = loadTerminals(content)
    expect(publicTerminalLabel("cursor", terminals.cursor!.label)).toBe(GROK_BUILD_LABEL)
    expect(publicTerminalLabel("kitty", terminals.kitty!.label)).toBe("Kitty")
    const xtermDesc = publicDescription("xterm-js", terminals.xtermjs!.description)
    expect(xtermDesc).toContain(GROK_BUILD_LABEL)
    expect(xtermDesc).not.toMatch(/(?<!formerly )Cursor/)
    const xtermBody = publicAbout(terminals.xtermjs!.body ?? "", "xterm-js")
    expect(xtermBody).toContain(`<a href="/terminals/cursor" class="hover-link">${GROK_BUILD_LABEL}</a>`)
  })

  it("gives alacritty, wezterm, and headless-kitty library pages their own description and About text without touching app pages", () => {
    const terminals = loadTerminals(content)
    for (const [slug, appSlug, needle] of [
      ["alacritty", "/terminals/app-alacritty", "alacritty_terminal"],
      ["wezterm", "/terminals/app-wezterm", "tattoy-wezterm-term"],
      ["headless-kitty", "/terminals/kitty", "kitty.fast_data_types"],
    ] as const) {
      const desc = publicDescription(slug, "app desc", "lib")
      expect(desc).toContain(needle)
      expect(desc).not.toBe("app desc")
      const about = publicAbout("<p>app body</p>", slug, "lib")
      expect(about).toContain(needle)
      expect(about).toContain(appSlug)
    }
    // App pages keep the app catalog text.
    expect(publicDescription("alacritty", terminals.alacritty!.description, "term")).toBe(
      terminals.alacritty!.description,
    )
    expect(publicDescription("wezterm", terminals.wezterm!.description, "term")).toBe(terminals.wezterm!.description)
    expect(publicAbout(terminals.kitty!.body ?? "", "kitty", "term")).toContain("Kovid Goyal")
  })

  it("publishes corrected How we test texts for extensions.kitty-graphics and modes.decsclm", () => {
    const features = withPublicNames(loadFeatures(content))
    expect(features["extensions.kitty-graphics"]?.probe).toContain("In tmux and GNU Screen")
    expect(features["extensions.kitty-graphics"]?.probe).toContain("one-pixel image")
    expect(features["modes.decsclm"]?.probe).toContain("mode 9999")
    expect(features["modes.decsclm"]?.probe).toContain("'unknown' (0)")
  })
})
