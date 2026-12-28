/**
 * @failure A page says in prose who supports a feature ("universally supported", "Adopted by Ghostty and foot"). Nobody
 *   measures that sentence and nothing updates it, so it stands beside our own red result or names a terminal we never
 *   tested. The page reviews of Dec 28 (#45888) found it, and 76 of the first 119 sentences we changed had to go.
 * @level l1
 * @consumer the texts of terminfo.dev: the catalog files and the hand-written pages
 * @reach the files themselves, as the site reads them
 * @testonly none
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { linkifyContentExcluding, unlinkPartOfName } from "../docs/data/linkify-content.ts"

const ROOT = join(import.meta.dirname, "..")
const CATALOGS = ["features", "terminals", "standards", "categories", "glossary", "frameworks", "baselines"]

/** Who supports it is the table's to say. Each pattern is one way the old texts said it. */
const CLAIMS = [
  /\b(?:universally|widely) (?:supported|adopted|deployed|used|safe|allowed)\b/i,
  /\badopted by\b/i,
  /(?<!\bnot )\b(?:all|most) (?:major |modern |other |xterm-derived )*terminals\b/i,
  /(?<!\bnot )\bevery (?:major |modern )*terminal (?:has|supports|should|must|exposes|implements|answers)\b/i,
  /\bno other (?:major )?terminals?\b/i,
  /\bfewer terminals\b/i,
  /\b(?:survives? (?:mostly|only)|still implements? (?:it|this|them))\b/i,
  /\bsupport is (?:limited|mostly|primarily)\b/i,
  /\b(?:most widely|most popular|de facto|pioneered)\b/i,
]

const claimsIn = (text: string) =>
  text
    .replace(/<[^>]+>/g, "")
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => CLAIMS.some((claim) => claim.test(sentence)))

function textsOf(value: unknown, path: string): [string, string][] {
  if (typeof value === "string") return [[path, value]]
  if (value === null || typeof value !== "object") return []
  return Object.entries(value).flatMap(([key, one]) => (key.startsWith("$") ? [] : textsOf(one, `${path}.${key}`)))
}

test("no text on the site says in prose which terminals support a feature", () => {
  const pages = [
    ...readdirSync(join(ROOT, "docs")).map((name) => `docs/${name}`),
    ...readdirSync(join(ROOT, "docs/fundamentals")).map((name) => `docs/fundamentals/${name}`),
  ].filter((name) => name.endsWith(".md") && !name.endsWith(".private.md"))
  const texts: [string, string][] = [
    ...CATALOGS.flatMap((name) =>
      textsOf(JSON.parse(readFileSync(join(ROOT, "content", `${name}.json`), "utf8")), `content/${name}.json`),
    ),
    ...pages.map((name): [string, string] => [name, readFileSync(join(ROOT, name), "utf8")]),
  ]
  expect(texts.length).toBeGreaterThan(1000)
  expect(texts.flatMap(([where, text]) => claimsIn(text).map((sentence) => `${where}: ${sentence.trim()}`))).toEqual([])
})

test("the check notices the sentences it was written for", () => {
  for (const sentence of [
    "Universally supported.",
    "Adopted by Ghostty, WezTerm, foot, and rio.",
    "Most terminals that support OSC 4 also support OSC 104.",
    "No other major terminal implements OSC 7770.",
    "Support is limited to xterm and a few other terminals.",
    "It survives mostly in xterm and high-compatibility emulators.",
    "xterm still implements this.",
  ]) {
    expect(claimsIn(sentence), sentence).toEqual([sentence])
  }
  expect(claimsIn("Some terminals leave it out on purpose. See the terminal page.")).toEqual([])
})

// @failure "xterm" inside "xterm.js" linked to the X11 terminal of 1984 (page review of Dec 28, #45888).
test("a link never covers only the first part of a name", () => {
  const link = '<a href="/terminals/xterm-historical" class="hover-link">xterm</a>'
  expect(unlinkPartOfName(`${link}.js draws in the browser`)).toBe("xterm.js draws in the browser")
  expect(unlinkPartOfName(`like ${link}. It draws`)).toBe(`like ${link}. It draws`)
})

test("a terminal's name opens the results of the app, not its library or its early years", () => {
  const link = (name: string) =>
    /href="([^"]+)"/.exec(linkifyContentExcluding(`It works in ${name} too.`, new Set()))?.[1]
  expect(link("xterm")).toBe("/terminals/xterm")
  expect(link("Alacritty")).toBe("/terminals/app-alacritty")
  expect(link("WezTerm")).toBe("/terminals/app-wezterm")
})
