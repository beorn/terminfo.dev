/** Collect private v2 headless runs; each engine is resolved through Termless. */

import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadFeatures } from "@terminfo/catalog"
import { rollupTerminalStatuses } from "../../../docs/data/release-scope.ts"
import { collectHeadlessRuns, headlessCollectorSuite, headlessReplaySuite } from "../../probes/collect-headless.ts"
import { loadRawCapture } from "../raw-capture.ts"
import { shadowCollectedRun } from "./collected-run.ts"
import { remeasure, type RemeasureSummary } from "./remeasure-runs.ts"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")

/**
 * #42791: a collected run's per-engine rollups and cells, read back through the one raw-capture reader and rolled up
 * by the function the preview's reader (docs/data/working-runs.ts) checks a complete run against.
 */
async function summarizeHeadless(headless: string): Promise<RemeasureSummary> {
  const collection = JSON.parse(readFileSync(join(headless, "collection.json"), "utf8")) as {
    runs: string[]
    suiteManifest?: string
  }
  const catalogIds = Object.keys(loadFeatures(join(ROOT, "content")))
  const manifestPath = collection.suiteManifest === undefined ? undefined : resolve(headless, collection.suiteManifest)
  const summary: RemeasureSummary = { rollups: {}, cells: {} }
  for (const path of collection.runs) {
    const run = await loadRawCapture(path, { root: ROOT, catalogIds, manifestPath })
    const cells = Object.fromEntries((run.results ?? []).map((result) => [result.featureId, result.status]))
    const { positions, environmentPositions, counts } = rollupTerminalStatuses(cells)
    summary.rollups[run.subject.id] = { positions, environmentPositions, counts }
    summary.cells[run.subject.id] = cells
  }
  return summary
}

export async function runTermlessProbes(
  selectors: string[],
  opts: { force?: boolean; probeIds?: string[]; runs?: string; keep?: number },
): Promise<void> {
  if (opts.runs !== undefined) {
    // #42791: the hourly re-measure measures every engine and the whole live suite, so the skip compares like with like.
    if (selectors.length || opts.probeIds !== undefined)
      throw new Error("--runs measures every engine: pass --all, no selectors and no --probe-ids")
    if (opts.keep === undefined) throw new Error("--runs needs --keep <n>, the number of complete runs to keep")
    const result = await remeasure(
      { runs: opts.runs, keep: opts.keep },
      {
        suite: async () => {
          const { suite, runRevision } = await headlessCollectorSuite()
          return { revision: runRevision, suite: suite.probeHash }
        },
        collect: async (headless) => {
          const collection = await collectHeadlessRuns([], headless)
          for (const run of collection.runs) await shadowCollectedRun(run, headlessReplaySuite)
          return collection
        },
        summarize: (headless) => summarizeHeadless(headless),
        now: () => new Date(),
        log: (line) => console.log(line),
        kittyBinary: process.env.KITTY_BINARY,
      },
    )
    process.exitCode = result.exitCode
    return
  }
  const collection = await collectHeadlessRuns(selectors, undefined, undefined, opts.probeIds)
  console.log(`Headless raw runs: ${collection.runs.length}; directory: ${collection.directory}`)
  // #30932 S3: each saved run's private shadow report, awaited, before any refusal below is raised. The shadow never
  // throws and never touches the run; a report it cannot write is named on stderr.
  for (const run of collection.runs) await shadowCollectedRun(run, headlessReplaySuite)
  if (collection.failures.length) {
    throw new Error(
      `${collection.failures.length} headless engine(s) refused; successful raw runs remain private at ${collection.directory}:\n` +
        collection.failures
          .map(({ backend, package: specifier, error }) => `${backend} (${specifier}): ${error}`)
          .join("\n"),
    )
  }
}
