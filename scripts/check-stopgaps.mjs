#!/usr/bin/env bun
/**
 * Refuse a publish whose built site carries the stopgap mark (@cpo/term 47f80b8a, @cto 5aa0171e, operator 2026-12-21:
 * a `TODO_...` prefix "so we can find them and prevent publishing").
 *
 * The mark is `TODO_NO_RESULT`, and docs/data/stopgaps.ts is its only home: a page that carries it is publishing a
 * position this release has no result for, and @cpo/term 2026-12-25 (Tribe 291aeeda) settled that this refuses the
 * publish — whether the site may ship with results open is the operator's answer, and then a small commit of its own.
 * So there is no skip flag, no environment override and no field that switches a mark quiet.
 *
 * It prints before it refuses, because the same command is how the number is read: how many marks a build would
 * publish, and how many pages of each kind carry them — terminal, feature, comparison, other, and the card data JSON
 * the cards read. The JS bundle is never read: the token table lives there in every build, so it would match every
 * build and the gate would be useless.
 *
 * The gate also refuses a page that rendered nothing (@cpo/term 7afd5e5b, 2026-12-22): a blank page carries no token,
 * so a grep alone passed the dist whose every terminal page had thrown in setup. `scripts/rendered-pages.ts` is the
 * one rule for that, and `scripts/site-build.ts` asks it too, so the build fails where the blank was made. A mark does
 * not fail the build — only this, the publish step — because a preview has to exist for the marks to be read at all.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { STOPGAP_STATES } from "../docs/data/stopgaps.ts"
import { findUnrenderedPages } from "./rendered-pages.ts"

/** The category directories a feature page lives in, read from the one catalog that owns them. */
const CATEGORY_IDS = new Set(
  Object.keys(JSON.parse(readFileSync(new URL("../content/categories.json", import.meta.url), "utf8"))).filter(
    (key) => !key.startsWith("$"),
  ),
)

/**
 * What kind of page (or data file) a built path is, so a count can be read by kind:
 * `terminal` (`terminals/*.html`), `comparison` (`compare/…`), `feature` (a page in a category directory, e.g.
 * `cursor/reverse-wrap-45.html`), `card-data` (the JSON a card reads) and `other` (home, about, api, baseline
 * templates, charsets).
 * @param {string} file a path relative to the dist root, posix separators
 */
export function pageKind(file) {
  const parts = file.split("/")
  if (file.endsWith(".json")) return "card-data"
  if (parts[0] === "terminals" && parts.length === 2) return "terminal"
  if (parts[0] === "compare") return "comparison"
  if (parts.length === 2 && CATEGORY_IDS.has(parts[0])) return "feature"
  return "other"
}

/** Files whose text becomes a published page or the data a page reads. The bundle is excluded on purpose. */
function scannedByPublishing(name) {
  return name.endsWith(".html") || name.endsWith(".json")
}

/**
 * Every stopgap mark a deployed page or its card data would carry, with how often it appears.
 * @param {string} distDir a built site's root
 * @returns {{ rows: { file: string, token: string, marks: number, kind: string }[], counts: Record<string, number> }}
 *   one row per file and token (files relative to the root, sorted) and the total marks per token
 */
export function scanStopgaps(distDir) {
  const tokens = STOPGAP_STATES.map((state) => state.id)
  const rows = []
  /** @type {Record<string, number>} */
  const counts = {}
  for (const token of tokens) counts[token] = 0
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        // assets/ is the bundle and its chunks: the table of tokens lives there in every build.
        if (entry.name === "assets") continue
        walk(path)
        continue
      }
      if (!entry.isFile() || !scannedByPublishing(entry.name)) continue
      const text = readFileSync(path, "utf8")
      const file = relative(distDir, path).split(sep).join("/")
      for (const token of tokens) {
        const marks = text.split(token).length - 1
        if (marks === 0) continue
        counts[token] += marks
        rows.push({ file, token, marks, kind: pageKind(file) })
      }
    }
  }
  walk(distDir)
  rows.sort((a, b) => a.file.localeCompare(b.file) || a.token.localeCompare(b.token))
  return { rows, counts }
}

/**
 * Every stopgap token a deployed page or its card data would carry.
 * @param {string} distDir a built site's root
 * @returns {{ file: string, token: string, marks: number, kind: string }[]} one row per file and token, sorted
 */
export function findStopgaps(distDir) {
  return scanStopgaps(distDir).rows
}

/** One line per page kind: how many files of that kind carry a mark, and how many marks between them. */
export function marksByKind(rows) {
  const kinds = ["terminal", "feature", "comparison", "other", "card-data"]
  const out = []
  for (const kind of kinds) {
    const ofKind = rows.filter((row) => row.kind === kind)
    const marks = ofKind.reduce((sum, row) => sum + row.marks, 0)
    const pages = new Set(ofKind.map((row) => row.file)).size
    out.push({ kind, pages, marks })
  }
  return out
}

// Only when run as a command: scripts/check-stopgaps.test.ts imports the scan and must not trip the gate.
if (import.meta.main === true) {
  const distDir = process.argv[2]
  if (distDir === undefined) {
    console.error(
      "check-stopgaps: give the built site's root, e.g. `bun scripts/check-stopgaps.mjs docs/.vitepress/dist`",
    )
    process.exit(2)
  }
  const { rows } = scanStopgaps(distDir)
  const marks = rows.reduce((sum, row) => sum + row.marks, 0)
  const files = new Set(rows.map((row) => row.file)).size
  const unrendered = findUnrenderedPages(distDir)
  for (const { kind, pages, marks: kindMarks } of marksByKind(rows)) {
    if (kindMarks === 0) continue
    console.log(`check-stopgaps: ${kind}: ${kindMarks} mark(s) in ${pages} file(s)`)
  }
  if (marks === 0 && unrendered.length === 0) {
    console.log(`check-stopgaps: clean — no stopgap mark, and every page rendered, in ${distDir}`)
    process.exit(0)
  }
  if (unrendered.length > 0) {
    console.error(`check-stopgaps: ${unrendered.length} page(s) rendered nothing, and a blank page carries no mark:`)
    for (const { file, reason } of unrendered) console.error(`  ${file}: ${reason}`)
  }
  if (marks > 0) {
    console.error(
      `check-stopgaps: ${marks} stopgap mark(s) in ${files} file(s) would be published, out of ${distDir}:`,
    )
    for (const { file, token, marks: count } of rows) console.error(`  ${file}: ${token} ×${count}`)
  }
  console.error("Decide the position or keep the build off the site. There is no skip flag and no override.")
  process.exit(1)
}
