/**
 * @failure A library page names its app without opening the app's results, an app's name in prose stays unlinked or
 *   links to the wrong page, a link nests inside an existing link, code sample, heading or attribute, or a page links
 *   to itself (#45920 item 4, @cpo/term's build sheet).
 * @level l1
 * @consumer the first line of /terminals/alacritty and /terminals/wezterm, and every terminal page's prose
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { APP_PAGES, appOfLibrary, linkAppWords } from "../docs/.vitepress/theme/app-links.ts"

describe("a library page says whose library it is (#45920 item 4)", () => {
  it("names the app for the libraries whose app has its own page", () => {
    expect(appOfLibrary("alacritty")).toEqual({ library: "alacritty", page: "app-alacritty", word: "Alacritty" })
    expect(appOfLibrary("wezterm")?.page).toBe("app-wezterm")
    expect(appOfLibrary("headless-kitty")?.page).toBe("kitty")
    expect(appOfLibrary("headless-ghostty-native")?.page).toBe("ghostty")
    // Only these two words are linked in prose: "Kitty" and "Ghostty" stand in the names of protocols too.
    expect(APP_PAGES.map(({ word }) => word)).toEqual(["Alacritty", "WezTerm"])
  })

  it("knows each library by the address of its page, or the sentence never shows", () => {
    const terminals = JSON.parse(readFileSync(join(import.meta.dirname, "../content/terminals.json"), "utf8"))
    const slugs = Object.values<{ slug?: string }>(terminals).map(({ slug }) => slug)
    const named = slugs.filter((slug) => slug !== undefined && appOfLibrary(slug))
    // Kitty's library has no text of its own there; its page takes its address from the library's name.
    expect(named.toSorted()).toEqual(["alacritty", "headless-ghostty-native", "wezterm"])
  })

  it("leaves every other library, and every app page, without that sentence", () => {
    for (const id of ["vterm", "libvterm", "xtermjs", "kitty", "app-alacritty"]) {
      expect(appOfLibrary(id), id).toBeUndefined()
    }
  })
})

describe("the app's name in prose opens its results (#45920 item 4)", () => {
  it("wraps each name once, wherever it stands in the text", () => {
    expect(
      linkAppWords(
        "<p>Alacritty is a terminal emulator. Unlike Alacritty's minimalism, WezTerm is batteries-included.</p>",
        "ghostty",
      ),
    ).toBe(
      '<p><a class="app-link" href="/terminals/app-alacritty">Alacritty</a> is a terminal emulator. Unlike <a class="app-link" href="/terminals/app-alacritty">Alacritty</a>\'s minimalism, <a class="app-link" href="/terminals/app-wezterm">WezTerm</a> is batteries-included.</p>',
    )
  })

  it("never nests a link, and never rewrites a code sample, a heading, or an attribute", () => {
    const html =
      '<a href="/terminals/app-alacritty">Alacritty</a><code>Alacritty</code><h2>WezTerm</h2><span title="Alacritty">x</span><pre>WezTerm</pre>'
    expect(linkAppWords(html, "kitty")).toBe(html)
  })

  it("never links a page to itself: a library page keeps its own name plain, and the app's page keeps the app's", () => {
    const alacritty = '<a class="app-link" href="/terminals/app-alacritty">Alacritty</a>'
    const wezterm = '<a class="app-link" href="/terminals/app-wezterm">WezTerm</a>'
    for (const id of ["alacritty", "app-alacritty"]) {
      expect(linkAppWords("<p>Alacritty and WezTerm</p>", id), id).toBe(`<p>Alacritty and ${wezterm}</p>`)
    }
    for (const id of ["wezterm", "app-wezterm"]) {
      expect(linkAppWords("<p>Alacritty and WezTerm</p>", id), id).toBe(`<p>${alacritty} and WezTerm</p>`)
    }
  })

  it("re-points a link the build already made to the library, when its text is the app's name", () => {
    const body =
      '<p>unlike <a href="/terminals/alacritty" class="hover-link" data-tooltip="Alacritty">Alacritty</a>\'s minimalism</p>'
    expect(linkAppWords(body, "wezterm")).toBe(
      '<p>unlike <a href="/terminals/app-alacritty" class="hover-link" data-tooltip="Alacritty">Alacritty</a>\'s minimalism</p>',
    )
    expect(linkAppWords(body, "alacritty"), "the library's own page keeps its link to itself out of the text").toBe(
      body,
    )
    const other = '<a href="/terminals/wezterm" class="hover-link">the library</a>'
    expect(linkAppWords(other, "kitty"), "a link that says something else is not re-pointed").toBe(other)
  })

  it("leaves the crate name and lower-case uses alone", () => {
    const html = "<p>the alacritty_terminal crate, and alacritty itself</p>"
    expect(linkAppWords(html, "kitty")).toBe(html)
  })

  it("links on a page that is neither the app nor its library", () => {
    expect(linkAppWords("<p>unlike Alacritty</p>", "ghostty")).toBe(
      '<p>unlike <a class="app-link" href="/terminals/app-alacritty">Alacritty</a></p>',
    )
  })
})

describe("the page draws the first line and the linked prose (#45920 item 4)", () => {
  const page = readFileSync(join(import.meta.dirname, "..", "docs/terminals/[id].md"), "utf8")

  it("says whose library it is, with the app's own page as the link", () => {
    expect(page).toContain(
      "This is {{ libraryApp.copy ? 'a changed copy of ' : '' }}the library inside {{ libraryApp.word }}. Results for the app:",
    )
    expect(page).toContain(`:href="'/terminals/' + libraryApp.page"`)
    expect(page).toContain("const libraryApp = appOfLibrary(p.id)")
  })

  it("draws every page's prose through the one helper, in the one place the body stands", () => {
    expect(page).toContain("linkAppWords(p.terminalBody ?? '', p.id)")
    expect(page.match(/v-html="bodyHtml"/g)?.length).toBe(1)
    // The Analysis fold left the page on 2026-12-25 (#45920 B7).
    expect(page).not.toContain("p.analysis")
    expect(page).not.toContain(`v-html="p.terminalBody"`)
  })
})
