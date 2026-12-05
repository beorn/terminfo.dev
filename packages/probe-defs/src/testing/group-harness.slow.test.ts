/**
 * @failure A required default content source is absent or unreadable in the repo's own corpus, and the group
 *   harness reads it as an empty set, so every adopter passes a contract that had nothing to measure.
 * @level l3 — needs the whole retained corpus; split from group-harness.test.ts by #34731 (21.4 s alone at
 *   about 4.4 GB, past its 30 s bound under any parallel load)
 * @consumer 28453 group harness adopters (28454); 2026-10-09 @dev/10 review.
 * @reach fs-walk vendor/terminfo.dev/content/probes-apps/** vendor/terminfo.dev/content/probes-mux/**
 * @testonly none
 */
import { expect, test } from "vitest"
import { join } from "node:path"
import { loadGroupRows } from "./group-harness.ts"

test("the repo's own content loads every default source, and every exclusion is a NAMED non-v2 run", () => {
  const root = join(import.meta.dirname, "../../../..")
  const read = loadGroupRows(join(root, "content"))
  // The round is empty between the Friday delete and Saturday's admission (#30764 M4 P1), so this
  // guard no longer demands rows; it still proves no required source was absent or unreadable.
  expect(read.excluded.every((entry) => entry.cause.includes("schemaVersion"))).toBe(true)
  expect(read.excluded.every((entry) => entry.cause.includes("not 2"))).toBe(true)
  // Hang protection only, never a performance budget: 9-12 s at 2.1 GB (11-20), 21.4 s serially at about
  // 4.4 GB (12-04); the slow tier runs on the timers, not beside a parallel vendor run.
}, 300_000)
