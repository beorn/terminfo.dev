#!/usr/bin/env bun
/**
 * #41708 (@cto f3273225): the CI step that runs right after `./.github/actions/source-siblings`. It writes a build
 * receipt beside every packed sibling's tarball (commit, the package directory's tree at that commit, the tarball's
 * sha256). Headless identity accepts a packed sibling only with a matching receipt, so an accidental stale or
 * hand-built .ci-siblings, whose git-ignored dist/ no tree oid covers, is refused by name instead of graded. It guards
 * against accident, not a hostile seat: run here by hand, it receipts whatever it finds (@cto a5714ffc).
 *
 * Reads source-siblings.json and .ci-siblings/ at the Terminfo root (the action has already restored bun.lock, so no override is read); fails loud on any packed
 * entry it cannot locate; prints each receipt it wrote.
 */
import { writeBuildReceipts } from "../packages/probes/termless-root.ts"

const written = writeBuildReceipts()
for (const path of written) console.log(`build receipt ${path}`)
console.log(`${written.length} packed source sibling(s) receipted`)
