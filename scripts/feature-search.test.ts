/**
 * @failure Virtual feature pages disappear from search or lose to an ordinary section with the same heading.
 * @level l2
 * @consumer VitePress local search on terminfo.dev
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { describe, expect, it, test } from "vitest"
import { loadFeatures } from "@terminfo/catalog"
import config from "../docs/.vitepress/config"
import { NAMES_OF_QUERY_TESTS, publicFeatures } from "../docs/data/public-features"
import { featurePageParams } from "../docs/[category]/[id].paths"

test("feature names and common control spellings lead to their own pages", async () => {
  const require = createRequire(import.meta.url)
  const MiniSearch = createRequire(require.resolve("vitepress/package.json"))("minisearch")
  const { options, searchOptions, _splitIntoSections } = (await config()).themeConfig.search.options.miniSearch
  const index = new MiniSearch({
    fields: ["title", "titles", "text"],
    searchOptions: { boost: { title: 4, text: 2, titles: 1 }, ...searchOptions },
    ...options,
  })
  index.add({
    id: "/multiplexers#kitty-keyboard-protocol",
    title: "Kitty keyboard protocol",
    titles: [],
    text: "Kitty keyboard protocol",
  })
  const queries = new Map<string, string>()
  for (const [key, feature] of Object.entries(publicFeatures(loadFeatures(resolve("content"))))) {
    const { category, id } = featurePageParams(key)
    const route = "/" + category + "/" + id
    const [section] = _splitIntoSections(resolve("docs" + route + ".md"))
    index.add({ id: route, title: section.titles[0], titles: [], text: section.text })
    queries.set(feature.name, route)
  }
  expect(queries.size).toBe(268)
  const lookup = `Look up ${queries.size} features`
  expect(readFileSync(resolve("docs/index.md"), "utf8")).toContain(lookup)
  expect(readFileSync(resolve("docs/.vitepress/config.ts"), "utf8").match(/Look up \d+ features/g)).toEqual([
    lookup,
    lookup,
  ])
  expect(queries.get("Full reset (RIS)")).toBe("/reset/ris-full-reset")
  expect(queries.has("Backend reset() method")).toBe(false)
  expect(readFileSync(resolve("docs/public/_redirects"), "utf8")).toMatch(
    /^\/reset\/backend-reset-method\s+\/reset\/ris-full-reset\s+301$/m,
  )
  for (const query of ["autowrap", "auto-wrap", "auto wrap", "CSI ? 7 h", "ESC [ ? 7"]) {
    queries.set(query, "/modes/decawm-auto-wrap")
  }
  for (const [code, route] of [
    ["?7h", "/modes/decawm-auto-wrap"],
    ["1m", "/sgr/1-bold"],
    ["4:3m", "/sgr/4-3-curly-underline"],
  ]) {
    for (const prefix of ["", "ESC[", "CSI ", "\\e[", "\\x1b["]) queries.set(prefix + code, route)
  }
  for (const [query, route] of queries) expect(index.search(query)[0]?.id, query).toBe(route)
})

// @failure Windows Console read "Color palette (OSC 4): Unsupported" for a test that only asks for a color, while
// setting it works there (page review of Dec 26, #45888).
describe("a test that only asks says so in its name", () => {
  const catalog = loadFeatures(resolve("content"))

  it("reads as a query to the public, and keeps its own name in the catalogue until the next test version", () => {
    const shown = publicFeatures(catalog)
    const ownNames: Record<string, string> = {
      "cursor.ansi-save": "ANSI save cursor (CSI s)",
      "cursor.ansi-restore": "ANSI restore cursor (CSI u)",
      "extensions.notifications": "Desktop Notifications (OSC 9/777)",
      "extensions.osc133-p": "OSC 133;P secondary prompt start",
      "input.xtest-click": "OS XTEST: button-1 click injection",
      "input.xtest-key": "OS XTEST: ctrl+e key injection",
      "input.xtest-wheel": "OS XTEST: wheel injection",
    }
    for (const [id, name] of Object.entries(NAMES_OF_QUERY_TESTS)) {
      expect(shown[id]?.name, id).toBe(name)
      expect(shown[id]?.slug, id).toBe(catalog[id]?.slug)
      expect(catalog[id]?.name, `${id}: the catalogue has its new name, so this list can go`).toBe(
        ownNames[id] ?? name.replace(" query", ""),
      )
    }
    // The notification test sends OSC 9 alone: vterm.js handles 9 and not 777, and its card was green for both.
    expect(shown["extensions.notifications"]?.name).toBe("Desktop notifications (OSC 9)")
    expect(shown["sgr.bold"]).toEqual(catalog["sgr.bold"])
  })
})
