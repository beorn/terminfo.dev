/**
 * The hourly library re-measure's runs directory (#42791, @cto 6e9a2e97; operator order 31690: "measuring at least
 * hourly; no run if nothing changed"). `terminfo probe termless --all --runs <dir> --keep <n>` is the whole instrument;
 * the habitat's main-leg row keeps a checkout at main, supplies KITTY_BINARY and pages on a non-zero exit.
 *
 * A run is `<dir>/<iso>-<sha12>/` in the layout the preview's reader takes (docs/data/working-runs.ts): `headless/`
 * from the collector, then `cells.json`, then `summary.json` LAST. A run is complete only when its summary says
 * `complete: true`, the reader's own contract; the collector records absolute capture paths, so a finished run is
 * never renamed. The collector marks its own run before collecting. On the next call it removes its own interrupted
 * runs, naming each one. summary.json is written beside and renamed into place.
 *
 * One call:
 * - refuses before collecting when KITTY_BINARY is unset or not a file: no run without the engine;
 * - skips, with one line, when the newest complete run was measured at this run revision, live suite hash,
 *   and exact Termless and vterm pins;
 * - otherwise collects every headless engine; when any engine refused it writes `complete: false` with the refusals
 *   and exits REMEASURE_RED_EXIT, naming `stale` when the newest complete run is older than STALE_AFTER_MS;
 * - keeps the newest `keep` complete runs and the newest incomplete one among the runs this collector marks as its own.
 *
 * Any thrown error (a refusal or a collector fault) exits non-zero through the CLI, never as a skip.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { storedCounts } from "../../../docs/data/release-scope.ts"

export const REMEASURE_RED_EXIT = 4
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000
const MANAGED_RUN = ".hourly-remeasure"
const RUN_DIR = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-[0-9a-f]{12}$/

export interface RemeasureCollection {
  requested: string[]
  runs: string[]
  failures: Array<{ backend: string; package: string; error: string }>
}

/** Per engine: the reader's rollup (positions, environmentPositions, counts) and the measured cells. */
export interface RemeasureSummary {
  rollups: Record<string, { positions: number; environmentPositions: number; counts: Record<string, number> }>
  cells: Record<string, Record<string, string>>
}

export interface RemeasureDeps {
  /** The checkout's run revision, live suite hash, and library checkouts' exact revisions. */
  suite(): Promise<{ revision: string; suite: string; termless: string; vterm: string }>
  /** Collect every headless engine into the empty directory `headless`. */
  collect(headless: string): Promise<RemeasureCollection>
  /** Read the collected captures back through the one raw-capture reader. */
  summarize(headless: string, collection: RemeasureCollection): Promise<RemeasureSummary>
  now(): Date
  log(line: string): void
  kittyBinary: string | undefined
}

export interface RemeasureResult {
  outcome: "skipped" | "green" | "red"
  run?: string
  stale?: boolean
  exitCode: number
}

interface RunSummary {
  complete?: unknown
  remeasure?: { revision?: unknown; suite?: unknown; termless?: unknown; vterm?: unknown }
}

/**
 * A run's summary, or undefined for a run cut short: no summary.json, or one that does not parse (a write killed on a
 * filesystem without an atomic rename). The next call only deletes a cut-short run this collector marked as its own.
 */
function readSummary(run: string): RunSummary | undefined {
  const path = join(run, "summary.json")
  if (!existsSync(path)) return undefined
  // A read error (permissions, a directory, I/O) throws, naming the file: only a summary that reads but does not parse
  // was cut short, so a complete run is never deleted for a fault in reading it.
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    throw new Error(
      `terminfo remeasure: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    )
  }
  try {
    return JSON.parse(text) as RunSummary
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/** Run directories, newest first. Run ids start with an ISO time, so names sort by age. */
function runDirs(runs: string): string[] {
  if (!existsSync(runs)) return []
  return readdirSync(runs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && RUN_DIR.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
}

/** Complete runs, newest first: those whose summary says `complete: true` (runs from before #42791 included). */
export function completeRuns(runs: string): string[] {
  return runDirs(runs).filter((name) => readSummary(join(runs, name))?.complete === true)
}

/** The time a run id names: `2026-12-06T04-34-03-804Z-<sha>` reads back as 2026-12-06T04:34:03.804Z. */
export function runTime(name: string): Date | undefined {
  const match = RUN_DIR.exec(name)
  if (!match) return undefined
  return new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`)
}

export function runId(at: Date, revision: string): string {
  return `${at.toISOString().replace(/[:.]/g, "-")}-${revision.replace(/\+dirty$/, "").slice(0, 12)}`
}

function prune(runs: string, keep: number, removedAtStart: number, log: (line: string) => void): void {
  let removed = removedAtStart
  let unmarked = 0
  let incompleteKept = false
  let completeKept = 0
  for (const name of runDirs(runs)) {
    const path = join(runs, name)
    if (!existsSync(join(path, MANAGED_RUN))) {
      unmarked++
      continue
    }
    const summary = readSummary(path)
    const keepIt =
      summary === undefined
        ? false
        : summary.complete === true
          ? completeKept++ < keep
          : !incompleteKept && (incompleteKept = true)
    if (keepIt) continue
    rmSync(path, { recursive: true, force: true })
    log(`terminfo remeasure: deleted ${name}, outside managed run retention`)
    removed++
  }
  log(
    `terminfo remeasure: kept ${Math.min(keep, completeKept)} own complete runs, removed ${removed}, left ${unmarked} unmarked`,
  )
}

export async function remeasure(
  options: { runs: string; keep: number; missingNatives?: boolean },
  deps: RemeasureDeps,
): Promise<RemeasureResult> {
  const { runs, keep } = options
  if (!Number.isInteger(keep) || keep < 1) throw new Error(`--keep must be a positive integer; got ${keep}`)
  if (!deps.kittyBinary) {
    throw new Error(
      "kitty: KITTY_BINARY is unset; build Terminfo's pinned kitty with `nix build .#kitty-official` and pass <out>/bin/kitty",
    )
  }
  if (!existsSync(deps.kittyBinary) || !statSync(deps.kittyBinary).isFile()) {
    throw new Error(`kitty: KITTY_BINARY ${deps.kittyBinary} is not a file; no run without the engine`)
  }
  mkdirSync(runs, { recursive: true })
  const inputs = await deps.suite()
  const { revision, suite, termless, vterm } = inputs
  const newest = completeRuns(runs)[0]
  const marked = newest === undefined ? undefined : readSummary(join(runs, newest))?.remeasure
  if (
    !options.missingNatives &&
    newest === runDirs(runs)[0] &&
    marked?.revision === revision &&
    marked.suite === suite &&
    marked.termless === termless &&
    marked.vterm === vterm
  ) {
    deps.log(
      `terminfo remeasure: skipped; ${newest} already measured ${revision.slice(0, 12)} with suite ${suite}, Termless ${termless.slice(0, 12)} and vterm ${vterm.slice(0, 12)}`,
    )
    return { outcome: "skipped", run: newest, exitCode: 0 }
  }
  if (newest !== undefined && (typeof marked?.termless !== "string" || typeof marked.vterm !== "string")) {
    deps.log(`terminfo remeasure: no library pins in the last summary (${newest}); running`)
  }
  // Only this collector's marked runs are disposable. Legacy captures share the directory under a separate hold.
  let removedAtStart = 0
  for (const name of runDirs(runs)) {
    const path = join(runs, name)
    if (!existsSync(join(path, MANAGED_RUN)) || readSummary(path) !== undefined) continue
    rmSync(path, { recursive: true, force: true })
    deps.log(`terminfo remeasure: deleted ${name}, a run cut short (no readable summary.json)`)
    removedAtStart++
  }
  const at = deps.now()
  const id = runId(at, revision)
  const dir = join(runs, id)
  const headless = join(dir, "headless")
  mkdirSync(dir)
  writeFileSync(join(dir, MANAGED_RUN), "", { flag: "wx" })
  const collection = await deps.collect(headless)
  const present = collection.runs.length ? await deps.summarize(headless, collection) : { rollups: {}, cells: {} }
  const refused = collection.failures.map(({ backend, error }) => `${backend}: ${error}`)
  const complete = refused.length === 0
  const summaryPath = join(dir, "summary.json")
  const rollups = Object.fromEntries(
    Object.entries(present.rollups).map(([engine, rollup]) => [
      engine,
      { ...rollup, counts: storedCounts(rollup.counts, `${summaryPath}: ${engine}`) },
    ]),
  )
  writeFileSync(join(dir, "cells.json"), `${JSON.stringify(present.cells)}\n`)
  // Written beside and renamed into place, so a killed write never leaves a partial summary.json (@dev/30 d2cc0a3c).
  writeFileSync(
    `${summaryPath}.tmp`,
    `${JSON.stringify(
      {
        expectedEngines: collection.requested,
        presentEngines: Object.keys(present.rollups),
        missingEngines: collection.failures.map(({ backend }) => backend),
        refused,
        complete,
        rollups,
        remeasure: { ...inputs, at: at.toISOString() },
      },
      null,
      2,
    )}\n`,
  )
  renameSync(`${summaryPath}.tmp`, summaryPath)
  prune(runs, keep, removedAtStart, deps.log)
  if (complete) {
    deps.log(`terminfo remeasure: green at ${revision.slice(0, 12)}; ${collection.runs.length} engines in ${dir}`)
    return { outcome: "green", run: id, exitCode: 0 }
  }
  const newestAt = newest === undefined ? undefined : runTime(newest)
  const stale = newestAt === undefined || at.getTime() - newestAt.getTime() > STALE_AFTER_MS
  const age = newest === undefined ? "there is no complete run" : `the newest complete run is ${newest}`
  deps.log(`terminfo remeasure: RED at ${revision.slice(0, 12)}: ${refused.join("; ")} (${dir})`)
  if (stale) deps.log(`terminfo remeasure: STALE: main moved to ${revision.slice(0, 12)} and ${age}, over 3 hours old`)
  return { outcome: "red", run: id, stale, exitCode: REMEASURE_RED_EXIT }
}
