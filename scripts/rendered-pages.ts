/**
 * Refuse a page whose body did not render (#45920, @cpo/term 7afd5e5b, 2026-12-22).
 *
 * VitePress keeps a page's setup error to itself: it writes the page's shell, the content div with `<!---->` inside,
 * and the build exits 0. That happened twice in one night (63522aa475 and f425c97e6c, where every terminal page threw
 * `ReferenceError: stopgap is not defined`), and the second time `scripts/check-stopgaps.mjs` passed the same dist:
 * a page that renders nothing carries no stopgap token. So both gates ask this module — `scripts/site-build.ts` on
 * the fresh dist and `scripts/check-stopgaps.mjs` on the artifact that would ship.
 *
 * What "rendered" means, measured on a real dist (730 pages, 2026-12-22, the day all 36 terminal pages were blank):
 * a doc page writes its content inside `<div class="vp-doc ...">`, so that div must hold an opening tag; a page on
 * another layout (the home page) writes it inside `<main>`, so main must hold an opening tag. Comments are stripped
 * first, because the body of a page whose setup threw is exactly `<!---->` and would otherwise read as markup.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const HTML_COMMENTS = /<!--[\s\S]*?-->/g
/** An opening tag, not a closing one: `</div>` alone is the empty body this refuses. */
const OPENING_TAG = /<[a-zA-Z][^>]*>/
/** VitePress writes this page with an empty app on purpose: it has no page of its own and renders in the client. */
const CLIENT_ONLY = new Set(["404.html"])

function contentOf(html: string, from: number): string {
  const end = html.indexOf("</main>", from)
  return html.slice(from, end === -1 ? html.length : end)
}

/**
 * Why this page rendered nothing, or null when it rendered.
 * @param html one built page, as VitePress wrote it
 */
export function unrenderedPageReason(html: string): string | null {
  const text = html.replace(HTML_COMMENTS, "")
  const doc = text.indexOf('class="vp-doc')
  if (doc !== -1) {
    const body = contentOf(text, text.indexOf(">", doc) + 1)
    return OPENING_TAG.test(body) ? null : "the page body is empty: its setup threw, and VitePress wrote nothing"
  }
  const main = text.indexOf("<main")
  if (main === -1) return "the layout wrote no <main>, so this page has no body"
  return OPENING_TAG.test(contentOf(text, text.indexOf(">", main) + 1)) ? null : "the layout's <main> is empty"
}

/**
 * Every page of a built site that rendered no body, by path.
 * @param distDir a built site's root
 * @returns one row per page, paths relative to the root, sorted
 */
export function findUnrenderedPages(distDir: string): { readonly file: string; readonly reason: string }[] {
  const found: { file: string; reason: string }[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        // assets/ is the bundle and its chunks, never a page.
        if (entry.name !== "assets") walk(path)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith(".html") || CLIENT_ONLY.has(entry.name)) continue
      const reason = unrenderedPageReason(readFileSync(path, "utf8"))
      if (reason !== null) found.push({ file: relative(distDir, path).split(sep).join("/"), reason })
    }
  }
  walk(distDir)
  return found.sort((a, b) => a.file.localeCompare(b.file))
}
