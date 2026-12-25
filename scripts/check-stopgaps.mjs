#!/usr/bin/env bun
/**
 * Refuse a publish whose built site carries a stopgap state (@cpo/term 47f80b8a, @cto 5aa0171e).
 *
 * A stopgap is a state we have not decided yet, and docs/data/stopgaps.ts is its only home: the page renders the
 * token itself, so a token in the built output means a page is publishing a decision we have not made. The check
 * reads the pages (*.html) and the card data JSON the cards read, never the JS bundle — the bundle contains the
 * table itself, so it would always match and the gate would be useless.
 *
 * One member of the table is counted instead of refused. `TODO_NO_RESULT` marks every position this release has no
 * decided result for (#45920 A4). Those marks are what makes the gap visible and countable, so the build may publish
 * them — and this check prints how many it would publish, because on the first build nothing else does. Every other
 * token still stops the deploy.
 *
 * The gate also refuses a page that rendered nothing (@cpo/term 7afd5e5b, 2026-12-22): a blank page carries no token,
 * so a grep alone passed the dist whose every terminal page had thrown in setup. `scripts/rendered-pages.ts` is the
 * one rule for that, and `scripts/site-build.ts` asks it too, so the build fails where the blank was made.
 *
 * Called from .github/workflows/deploy.yml before the Cloudflare step, with no skip flag and no environment
 * override: a stopgap either gets decided, or the page fixed, or its page does not ship.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { STOPGAP_STATES } from "../docs/data/stopgaps.ts"
import { findUnrenderedPages } from "./rendered-pages.ts"

/** Files whose text becomes a published page or the data a page reads. The bundle is excluded on purpose. */
function scannedByPublishing(name) {
  return name.endsWith(".html") || name.endsWith(".json")
}

/**
 * Every stopgap token a deployed page or its card data would carry, with how often it appears.
 * @param {string} distDir a built site's root
 * @returns {{ rows: { file: string, token: string }[], counts: Record<string, number> }} one row per file and token
 *   (files relative to the root, sorted) and the total occurrences of each token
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
      for (const token of tokens) {
        const occurrences = text.split(token).length - 1
        if (occurrences === 0) continue
        counts[token] += occurrences
        rows.push({ file: relative(distDir, path).split(sep).join("/"), token })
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
 * @returns {{ file: string, token: string }[]} one row per file and token, files relative to the root, sorted
 */
export function findStopgaps(distDir) {
  return scanStopgaps(distDir).rows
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
  const { rows, counts } = scanStopgaps(distDir)
  const refused = STOPGAP_STATES.filter((state) => state.published === "refuse")
  const refusedIds = new Set(refused.map((state) => state.id))
  const blocking = rows.filter((row) => refusedIds.has(row.token))
  const counted = STOPGAP_STATES.filter((state) => state.published === "count")
  const unrendered = findUnrenderedPages(distDir)
  for (const state of counted) {
    console.log(`check-stopgaps: ${state.id} marks: ${counts[state.id] ?? 0} (counted, not refused)`)
  }
  if (blocking.length === 0 && unrendered.length === 0) {
    console.log(`check-stopgaps: clean — no undecided state, and every page rendered, in ${distDir}`)
    process.exit(0)
  }
  if (unrendered.length > 0) {
    console.error(`check-stopgaps: ${unrendered.length} page(s) rendered nothing, and a blank page carries no token:`)
    for (const { file, reason } of unrendered) console.error(`  ${file}: ${reason}`)
  }
  if (blocking.length > 0) {
    console.error(`check-stopgaps: ${blocking.length} undecided state(s) would be published:`)
    for (const { file, token } of blocking) console.error(`  ${file}: ${token}`)
  }
  console.error("Decide the state or fix the page before publishing. There is no skip flag and no override.")
  process.exit(1)
}
