import { currentCoverageSentence, currentSupportedShare } from "../../../docs/data/release-scope.ts"
import { undecidedSplit } from "../undecided-split.ts"
/**
 * Status command — show installed backends, reviewed current results, and saved archives.
 */

import { existsSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { backends as allBackendNames, isReady, entry } from "@termless/core"
import { probeHash, loadVersionsCatalog } from "../versions.ts"
import { loadCurrentResults } from "../../../docs/data/current-results.ts"
import { CONTENT_DIR, RUN_DIRS, storedRuns } from "../stored-files.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, "..", "..", "..")
const LIBS_DIR = join(ROOT, "content", "probes-libs")
const APPS_DIR = join(ROOT, "content", "probes-apps")
const MUX_DIR = join(ROOT, "content", "probes-mux")
const PROBES_DIR = join(ROOT, "packages", "probes")

function shortPath(p: string): string {
  const cwd = process.cwd()
  const home = process.env.HOME ?? ""
  if (p.startsWith(cwd)) return p.slice(cwd.length + 1)
  if (home && p.startsWith(home)) return "~" + p.slice(home.length)
  return p
}

export async function handleStatus(): Promise<void> {
  const installed = allBackendNames().filter(isReady)
  const available = allBackendNames().filter((n) => !isReady(n))
  const hash = probeHash()

  const probeFiles = existsSync(PROBES_DIR)
    ? readdirSync(PROBES_DIR)
        .filter((f) => f.endsWith(".probe.ts"))
        .sort()
    : []

  const runs = storedRuns(CONTENT_DIR)
  const runsIn = (dir: string) => runs.filter((path) => dirname(path) === dir).length
  let catalog: ReturnType<typeof loadVersionsCatalog>
  try {
    catalog = loadVersionsCatalog()
  } catch (cause) {
    throw new Error(`Cannot load versions catalog ${join(ROOT, "versions.json")}`, { cause })
  }
  const projection = (await loadCurrentResults(join(ROOT, "content"))).projection
  const current = Object.entries(projection.contexts).sort(([left], [right]) => left.localeCompare(right))
  const headless = current.filter(([, run]) => run.subject?.kind === "lib")
  const apps = current.filter(([, run]) => run.subject?.kind === "term")
  const muxes = current.filter(([, run]) => run.subject?.kind === "mux")
  const headlessFeatures = new Set(headless.flatMap(([, run]) => run.catalogIds))

  console.log("\nterminfo.dev status\n")
  console.log(`  Probe hash:       ${hash}`)
  console.log(`  Probe files:      ${probeFiles.length} (${probeFiles.join(", ")})`)

  console.log("\n  Termless backends:")
  for (const name of [...installed, ...available]) {
    const e = entry(name)
    const ready = isReady(name)
    const upstream = e?.upstream ? `${e.upstream}${e.version ? ` ${e.version}` : ""}` : ""
    console.log(`    ${ready ? "+" : "-"} ${`${name} (${e?.type ?? "?"})`.padEnd(26)} ${upstream}`)
  }

  console.log("\n  Current stored results:")
  console.log(`    Contexts: ${current.length} (${headless.length} headless, ${apps.length} app, ${muxes.length} mux)`)
  console.log(`    Headless observed feature IDs: ${headlessFeatures.size}`)
  for (const [key, run] of current) {
    console.log(
      `    ${key} (sources ${run.contributingRunIds.join(", ")}): ${currentSupportedShare(run)} · ${currentCoverageSentence(run, run.catalogIds)} · ${undecidedSplit(run.counts)} · ${run.complete ? "complete" : "incomplete"}`,
    )
  }
  if (current.length === 0) console.log("    No current stored runs; historical results remain available.")
  console.log(`    Excluded archived runs: ${projection.exclusions.length}`)

  console.log("\n  Saved archive files:")
  console.log(`    Archive libs: ${runsIn(LIBS_DIR)} files in ${shortPath(LIBS_DIR)}/`)
  console.log(`    Archive apps: ${runsIn(APPS_DIR)} files in ${shortPath(APPS_DIR)}/`)
  console.log(`    Archive mux:  ${runsIn(MUX_DIR)} files in ${shortPath(MUX_DIR)}/`)

  console.log("\n  Versions (from versions.json):")
  for (const [name, config] of Object.entries(catalog.backends)) {
    console.log(`    ${name.padEnd(16)} ${config.versions.join(", ")}`)
  }

  // List running daemons
  const { listDaemons } = await import("../../terminfo.dev/src/serve.ts")
  const daemons = listDaemons()
  if (daemons.length > 0) {
    console.log("\n  Running daemons:")
    for (const d of daemons) {
      const label = `${d.terminal}${d.terminalVersion ? ` ${d.terminalVersion}` : ""}`
      console.log(`    ${label.padEnd(25)} port ${d.port}`)
    }
  }

  console.log("")
}
