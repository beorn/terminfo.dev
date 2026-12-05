/**
 * @failure The internal preview shows a half-written hourly run as newest, silently drops a missing or unreadable run,
 *   lets a raw (unreviewed) cell replace a reviewed headline, hides a same-suite disagreement, labels a pending source
 *   review as a failure, or lets raw cells move any accepted score, count or completeness rollup.
 * @level l2
 * @consumer docs/data/working-runs.ts, read by docs/data/full-project.data.ts (full-273 page) and scripts/generate-api.ts
 * @source-grep these are the first tests of the hourly working-run view; no existing test reads TERMINFO_SITE_WORKING_RUNS_DIR.
 * @reach fs-read vendor/terminfo.dev/content/artifacts/**
 * @testonly none
 * @reach fs-walk vendor/terminfo.dev/content/**
 * @reach fs-walk <fixture-only: a temp content root built from the committed corpus>
 */
import { createHash } from "node:crypto"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import type { LoadedRun } from "@terminfo/run-parser"
import type { ProbeStatus } from "@terminfo/probe-defs"
import { loadFeatures } from "@terminfo/catalog"
import { rollupTerminalStatuses, storedRollup, type TerminalStatusRollup } from "../docs/data/release-scope.ts"
import {
  RAW_LABEL,
  composeWorkingView,
  loadAppWorkingRun,
  loadWorkingRun,
  newestCompleteRun,
  pinSiteWorkingRun,
  selectedSiteWorkingRun,
  workingCell,
  runResultsKey,
  workingRunStamp,
  siteWorkingHistory,
  siteWorkingView,
  type LoadedWorkingRun,
} from "../docs/data/working-runs.ts"
import { compatibilitySubjects, loadCurrentResults } from "../docs/data/current-results.ts"
import * as currentResults from "../docs/data/current-results.ts"
import { fullContextCensus } from "../docs/data/full-census.ts"
import { generateApi } from "./generate-api.ts"
import { loadRawCapture } from "../packages/admin/raw-capture.ts"
import * as rawCaptureReader from "../packages/admin/raw-capture.ts"
import { loadFullProjectData } from "../docs/data/full-project.data.ts"
import { loadClientProbes, loadClientProbesWithHistory, loadFullProbes } from "../docs/data/probes.data.ts"
import { isPublishedStatus } from "../docs/data/app-cells.ts"
import { collectGarbage } from "../packages/admin/corpus-placement.ts"

const sanitizePublicStates = (states: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(states).map(([fid, status]) => [fid, isPublishedStatus(status) ? status : "no-result"]),
  )

/**
 * A rollup as the hourly tool writes it into `summary.json` (#33600): probes data through the ONE
 * `storedRollup` rule, the six STORED statuses with a nonzero derived bucket refusing loudly. Fixtures stand
 * in for a written summary; the reader's refusal of that key is tested below.
 */
const storedRollupFixture = (rollup: TerminalStatusRollup) => storedRollup(rollup, "summary.json rollup vterm")

function runsDir(): string {
  return mkdtempSync(join(tmpdir(), "terminfo-working-runs-"))
}

/**
 * #34927 (@cto option 3, @chief scope): a bounded content root for the tests that must read committed
 * evidence rather than a synthetic fixture. The live tree had grown to 134 runs / 1.73 GiB of run JSON and
 * 74,131 artifacts / 1.9 GB, so a cold run parsed and sha256-verified the whole corpus before its first
 * assertion (44 s at load 31, and the corpus keeps growing). This copies every catalogue file unchanged and
 * only the newest run per requested subject, plus exactly the artifacts those runs cite, so the assertions
 * keep reading real committed bytes from a few hundred files instead of the whole store.
 * The source is this repository's content/; TERMINFO_FIXTURE_SOURCE points it at another checkout.
 */
const RUN_DIRECTORIES = ["probes-apps", "probes-mux", "probes-libs"] as const
const boundedRoots = new Map<string, string>()

function boundedContentRoot(...subjects: ReadonlyArray<readonly [string, string]>): string {
  const key = JSON.stringify(subjects)
  const cached = boundedRoots.get(key)
  if (cached !== undefined) return cached
  const live = process.env.TERMINFO_FIXTURE_SOURCE ?? join(import.meta.dirname, "..", "content")
  const dir = mkdtempSync(join(tmpdir(), "terminfo-bounded-content-"))
  mkdirSync(join(dir, "artifacts"))
  for (const entry of readdirSync(live)) {
    if (entry === "artifacts" || (RUN_DIRECTORIES as readonly string[]).includes(entry)) continue
    cpSync(join(live, entry), join(dir, entry), { recursive: true })
  }
  for (const entry of RUN_DIRECTORIES) {
    mkdirSync(join(dir, entry))
    const unified = join(live, entry, "unified.json")
    if (existsSync(unified)) copyFileSync(unified, join(dir, entry, "unified.json"))
  }
  const cited = new Set<string>()
  const copied = new Set<string>()
  const copyRun = (entry: string, name: string): void => {
    const key = entry + "/" + name
    if (copied.has(key)) return
    copied.add(key)
    const from = join(live, entry, name)
    copyFileSync(from, join(dir, entry, name))
    const run = JSON.parse(readFileSync(from, "utf8")) as {
      screenshotRefs?: string[]
      textSnapshotRefs?: string[]
    }
    for (const ref of run.screenshotRefs ?? []) cited.add(ref.slice("sha256:".length) + ".png")
    for (const ref of run.textSnapshotRefs ?? []) cited.add(ref.slice("sha256:".length) + ".txt")
  }
  // Every run of the named subject, not just the newest: the projection needs a pass' default run to place
  // its supplements beside, and picking one run per subject dropped that default.
  for (const [subject, os] of subjects) {
    let found = 0
    for (const entry of RUN_DIRECTORIES) {
      for (const name of readdirSync(join(live, entry))) {
        if (name === "unified.json" || !name.endsWith(".json")) continue
        if (!name.startsWith(subject + "-") || !name.includes("-" + os + "-")) continue
        copyRun(entry, name)
        found += 1
      }
    }
    if (found === 0) throw new Error("no run for " + subject + "/" + os + " under " + live)
  }
  // Reopened-cell rows cite witness runs by id, and the reader names a witness it cannot find; this fixture
  // bounds the working-run join, and the reopened projection has its own coverage (scripts/reopened-cells.test.ts).
  const reopened = join(dir, "reopened-cells.json")
  if (existsSync(reopened)) writeFileSync(reopened, JSON.stringify({ rows: [] }))
  // A declared-untestable row names a context cell, and the projection refuses a row that matches none (#34803).
  // Keep every row whose subject this root retains; the full table has its own coverage in
  // scripts/declared-untestable.test.ts against the committed corpus.
  const declared = join(dir, "declared-untestable.json")
  if (existsSync(declared)) {
    const kept = new Set(subjects.map(([subject, os]) => subject + "/" + os))
    const table = JSON.parse(readFileSync(declared, "utf8")) as { rows?: Array<{ id?: string; os?: string }> }
    writeFileSync(
      declared,
      JSON.stringify({
        ...table,
        rows: (table.rows ?? []).filter((row) => row.id && row.os && kept.has(row.id + "/" + row.os)),
      }),
    )
  }
  for (const artifact of cited) {
    const from = join(live, "artifacts", artifact)
    if (!existsSync(from)) throw new Error("bounded content root is missing " + from)
    copyFileSync(from, join(dir, "artifacts", artifact))
  }
  boundedRoots.set(key, dir)
  return dir
}

/**
 * The live store's selection names each cell placed because its probe changed, on console.error, and the root runner
 * fails any test that prints (34925). Only the first test in a run to project the store prints those lines, so a test
 * that passes in the whole file fails when run alone. A test that projects the store captures them, accepts only that
 * record, and calls the returned check at its end; any other error line still fails it.
 */
function capturePlacedLines(): () => void {
  const placed = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => placed.mockRestore())
  return () => {
    const lines = placed.mock.calls.map((call) => call.map(String).join(" "))
    expect(
      lines.filter((line) => !/^placed \S+ \S+ harness \S+ because the probe changed$/.test(line)),
      lines.join("\n"),
    ).toEqual([])
  }
}

/** The one bounded content root this file's live reads share (#34927): real committed runs, a few subjects. */
function liveContentRoot(): string {
  return boundedContentRoot(["ghostty", "macos"], ["ghostty", "linux"], ["kitty", "linux"], ["vterm", "linux"])
}

// Build the one shared fixture in a hook, so its first-build cost never lands on a test's own timeout.
beforeAll(() => {
  liveContentRoot()
}, 120_000)

/** The repository's own content root, which is what the page loaders read through a module constant. */
const REPO_CONTENT = join(import.meta.dirname, "..", "content")

/**
 * Every read of the repository corpus in this file goes to the bounded fixture instead (#34927); a caller that
 * names its own directory (a temp root under test) is untouched, so the refusal cases still exercise their own tree.
 */
const loadSelectedCorpus = currentResults.loadCurrentResults

afterAll(() => {
  for (const dir of boundedRoots.values()) rmSync(dir, { recursive: true, force: true })
  boundedRoots.clear()
})

beforeEach(() => {
  vi.spyOn(currentResults, "loadCurrentResults").mockImplementation((dir, options) =>
    loadSelectedCorpus(resolve(dir) === resolve(REPO_CONTENT) ? liveContentRoot() : dir, options),
  )
})

function run(parent: string, name: string, summary?: unknown, cells = true): string {
  const dir = join(parent, name)
  mkdirSync(dir, { recursive: true })
  if (summary !== undefined) {
    writeFileSync(join(dir, "summary.json"), typeof summary === "string" ? summary : JSON.stringify(summary))
  }
  if (cells) writeFileSync(join(dir, "cells.json"), "{}")
  return dir
}

const OLD = "2026-11-02T19-34-05-072Z-e8437509ec6a"
const PARTIAL = "2026-11-02T20-34-05-309Z-75c7a72a53da"
const WRITING = "2026-11-02T21-34-03-594Z-2d0bc819ffc1"

/**
 * #34927 acceptance (@cto 2026-11-18, `34927-metadata-receipt-r1.md`): the red arm for the verifier this bead
 * keeps. The bounded fixture exists to cut test cost, so the cheap path must not become a trust boundary: the
 * load still hashes every artifact a run cites, and one altered byte has to fail loudly with the file named.
 * @dev/11 measured the red arm from the outside; this keeps it from being refactored away.
 */
describe("the retained-bytes check fails loudly on altered bytes (#34927 red arm)", () => {
  it("names the artifact whose bytes no longer hash to the ref that cites it", async () => {
    // Its own bounded root: this test rewrites bytes on disk, so it must not share a root another test reads.
    const bounded = boundedContentRoot(["ghostty", "macos"])
    const runFiles = join(bounded, "probes-apps")
    const runName = readdirSync(runFiles).find(
      (name) => name.startsWith("ghostty-") && name.includes("-macos-") && name.endsWith(".json"),
    )
    expect(runName).toBeDefined()
    const cited = JSON.parse(readFileSync(join(runFiles, runName!), "utf8")) as { screenshotRefs?: string[] }
    const ref = cited.screenshotRefs?.[0]
    expect(ref).toMatch(/^sha256:[a-f0-9]{64}$/)
    const digest = ref!.slice("sha256:".length)
    const artifact = join(bounded, "artifacts", digest + ".png")
    const original = readFileSync(artifact)
    const altered = Buffer.from(original)
    const flipped = original.length >> 1
    altered.writeUInt8(original.readUInt8(flipped) ^ 0xff, flipped)
    writeFileSync(artifact, altered)
    // The loader records identity refusals on stderr; only its refusal to load is under test here.
    const printed = vi.spyOn(console, "error").mockImplementation(() => {})
    let thrown: unknown
    try {
      await loadSelectedCorpus(bounded)
    } catch (error) {
      thrown = error
    } finally {
      writeFileSync(artifact, original)
      printed.mockRestore()
    }
    expect(thrown).toBeInstanceOf(Error)
    // The message has to name the file AND say the bytes failed their cited digest: a bare digest, a
    // missing-file message or a silent pass would each leave an operator unable to act.
    expect((thrown as Error).message).toContain(digest + ".png")
    expect((thrown as Error).message).toMatch(/hashes to [a-f0-9]{64}, not its cited/)
  }, 180_000)
})

describe("newestCompleteRun: the site reads the newest COMPLETE hourly run (requirement 2)", () => {
  it("skips a finished-partial run and a run still being written", () => {
    const parent = runsDir()
    run(parent, OLD, { complete: true })
    run(parent, PARTIAL, { complete: false }, false)
    run(parent, WRITING, undefined, false)
    expect(newestCompleteRun(parent)).toEqual({
      id: OLD,
      dir: join(parent, OLD),
      startedAt: "2026-11-02T19:34:05.072Z",
    })
  })

  it("refuses loudly when no run is complete", () => {
    const parent = runsDir()
    run(parent, WRITING, undefined, false)
    expect(() => newestCompleteRun(parent)).toThrow(`no complete hourly run in ${parent}`)
  })

  it("names a missing cells.json in a run that declares itself complete instead of silently selecting an older run", () => {
    const parent = runsDir()
    run(parent, OLD, { complete: true })
    run(parent, PARTIAL, { complete: true }, false)
    expect(() => newestCompleteRun(parent)).toThrow(join(parent, PARTIAL, "cells.json"))
  })

  it("refuses loudly when a newer run's summary is unreadable instead of skipping it", () => {
    const parent = runsDir()
    run(parent, OLD, { complete: true })
    run(parent, PARTIAL, "{ truncated")
    expect(() => newestCompleteRun(parent)).toThrow(join(parent, PARTIAL, "summary.json"))
  })

  it("refuses loudly when the runs directory is absent", () => {
    const parent = join(runsDir(), "missing")
    expect(() => newestCompleteRun(parent)).toThrow(parent)
  })

  it("leaves the site on accepted results only when the variable is unset", () => {
    expect(selectedSiteWorkingRun({})).toBeNull()
  })

  // #35110: h1 at a0ee67c1 cut its snapshot from one run, a newer run completed 5 min later, and the bundle selected
  // the newer one and refused the snapshot. The build pins the snapshot's run for the rest of its process.
  it("pins the snapshot's run although a newer complete run exists, and refuses a run that is not complete", () => {
    const parent = runsDir()
    run(parent, OLD, { complete: true })
    run(parent, WRITING, { complete: true })
    const env = { TERMINFO_SITE_WORKING_RUNS_DIR: parent }
    pinSiteWorkingRun(OLD, env)
    expect(selectedSiteWorkingRun(env)?.id).toBe(OLD)
    run(parent, PARTIAL, { complete: false }, false)
    expect(() => pinSiteWorkingRun(PARTIAL, env)).toThrow(
      `the probe snapshot's working run ${PARTIAL} is not a complete run here`,
    )
    expect(() => pinSiteWorkingRun(null, env)).toThrow("the probe snapshot names no working run")
    expect(() => pinSiteWorkingRun(OLD, {})).toThrow(
      `the probe snapshot names working run ${OLD}, but TERMINFO_SITE_WORKING_RUNS_DIR is unset`,
    )
  })
})

describe("loadWorkingRun: a selected run's raw captures load loudly", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })
  const root = join(import.meta.dirname, "..")
  const catalogIds = Object.keys(loadFeatures(liveContentRoot()))
  // Reuse a real committed payload and its committed manifest. Only the hourly envelope is synthetic.
  async function collection(parent = runsDir(), name = OLD) {
    const dir = run(parent, name, { complete: true })
    const headless = join(dir, "headless")
    mkdirSync(headless)
    const rawPath = join(headless, "vterm.draft.json")
    copyFileSync(
      join(root, "content/probes-libs/vterm-0.10.1-linux-a22f06ca-2505-4c0d-a518-b0b01f8bbe76.json"),
      rawPath,
    )
    // The committed payload predates #32246: its stored source-answer cells read PROBE TODO (operator 2026-11-03),
    // so the hourly rollup this envelope carries is over the statuses the reader reads, not the stored ones.
    const payload = (await loadRawCapture(rawPath, { root, catalogIds })) as {
      results: Array<{ featureId: string; status: string }>
    }
    const summary = {
      complete: true,
      expectedEngines: ["vterm"],
      presentEngines: ["vterm"],
      missingEngines: [],
      refused: [],
      rollups: {
        vterm: storedRollupFixture(
          rollupTerminalStatuses(Object.fromEntries(payload.results.map((r) => [r.featureId, r.status]))),
        ),
      },
    }
    const collected = { directory: headless, requested: ["vterm"], runs: [rawPath], failures: [] }
    const save = () => {
      writeFileSync(join(dir, "summary.json"), JSON.stringify(summary))
      writeFileSync(join(headless, "collection.json"), JSON.stringify(collected))
    }
    save()
    return { parent, dir, summary, collected, save }
  }

  // 33964 diagnostic: preserve every legitimate historical result while separating compact output
  // from transient decode allocation. Existing two-run coverage does not measure this phase's growth.
  it.each([2, 8])("33964 diagnoses %i complete collections through the existing trusted loader", async (count) => {
    const content = runsDir()
    for (const name of ["features.json", "terminals.json"]) {
      copyFileSync(join(root, "content", name), join(content, name))
    }
    for (const name of ["probes-apps", "probes-mux", "probes-libs", "artifacts"]) mkdirSync(join(content, name))
    writeFileSync(join(content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
    {
      const parent = runsDir()
      for (let index = 0; index < count; index++) {
        await collection(parent, `2026-11-02T19-${String(index).padStart(2, "0")}-05-072Z-e8437509ec6a`)
      }
      collectGarbage()
      const decodeHeaps: number[] = []
      const readRaw = rawCaptureReader.loadRawCapture
      const reader = vi.spyOn(rawCaptureReader, "loadRawCapture").mockImplementation((...args) => {
        const loaded = readRaw(...args)
        decodeHeaps.push(process.memoryUsage().heapUsed)
        return loaded
      })
      const before = process.memoryUsage()
      const history = (await siteWorkingHistory(content, { TERMINFO_SITE_WORKING_RUNS_DIR: parent }))!
      const after = process.memoryUsage()
      reader.mockRestore()
      expect(decodeHeaps).toHaveLength(count)
      collectGarbage()
      const retained = process.memoryUsage()
      expect(history).toHaveLength(count)
      expect(history.every((view) => view.contexts[0]?.cells.length === 0)).toBe(true)
      expect(history.every((view) => Object.keys(view.contexts[0]?.states ?? {}).length === 273)).toBe(true)
      writeFileSync(
        2,
        JSON.stringify({
          diagnostic: "33964 trusted-history",
          count,
          pid: process.pid,
          compactBytes: Buffer.byteLength(JSON.stringify(history)),
          heapDelta: after.heapUsed - before.heapUsed,
          rssDelta: after.rss - before.rss,
          decodePeakHeap: Math.max(...decodeHeaps),
          retainedHeapDelta: retained.heapUsed - before.heapUsed,
          beforeHeap: before.heapUsed,
          afterHeap: after.heapUsed,
          retainedHeap: retained.heapUsed,
        }) + "\n",
      )
    }
  })

  it("loads the current collection and summary rollups without the retired pass layout", async () => {
    const fixture = await collection()
    const loaded = await loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })
    expect(loaded.unreadable).toBeUndefined()
    expect(loaded.unmeasured).toEqual([])
    expect(loaded.runs).toHaveLength(1)
    expect(loaded.runs[0]?.subject.id).toBe("vterm")
    expect(loaded.runs[0]?.results).toHaveLength(273)
    expect(loaded.runs[0]?.runId).toBe("a22f06ca-2505-4c0d-a518-b0b01f8bbe76")
  })

  // App passes use a different envelope; the library-only fixtures cannot catch dropping them,
  // conflating OS contexts, inventing comparable pairs, or letting app stores alter newest-only output.
  async function appCollection(instrument: string, os: string, name = OLD, supplements?: unknown[]) {
    const parent = join(instrument, "apps", "ghostty", os, "runs")
    mkdirSync(parent, { recursive: true })
    const dir = run(parent, name, { complete: true })
    const passDir = join(dir, "pass-fixture")
    mkdirSync(passDir)
    const rawPath = join(passDir, "capture.json")
    const original = JSON.parse(
      readFileSync(join(root, "content/probes-apps/ghostty-1.3.1-linux-3d1eb75c5fa11383e3a6327d32a2c1a0.json"), "utf8"),
    ) as Pick<LoadedRun, "subject" | "probeHash" | "suiteId" | "sourceRevision" | "runId" | "measuredAt" | "provenance">
    // Only OS routing varies here; this is not a claim to have measured a Mac runtime.
    original.subject.os = os
    writeFileSync(rawPath, JSON.stringify(original))
    const captured = await loadRawCapture(rawPath, { root, catalogIds })
    writeFileSync(
      join(passDir, "pass.json"),
      JSON.stringify({
        complete: true,
        probeHash: original.probeHash,
        sourceRevision: original.sourceRevision,
        contexts: [
          {
            context: { id: "ghostty", kind: "term", os },
            status: "classified",
            rawRun: rawPath,
            ...(supplements !== undefined && { supplements }),
          },
        ],
        errors: [],
      }),
    )
    writeFileSync(
      join(dir, "summary.json"),
      JSON.stringify({
        complete: true,
        expectedEngines: [`ghostty/${os}`],
        presentEngines: [`ghostty/${os}`],
        missingEngines: [],
        refused: [],
        rollups: {
          [`ghostty/${os}`]: storedRollupFixture(
            rollupTerminalStatuses(
              Object.fromEntries(captured.results!.map((result) => [result.featureId, result.status])),
            ),
          ),
        },
        moved: { since: join(parent, OLD), moves: [] },
      }),
    )
    return { dir, rawPath, original }
  }

  /**
   * 33987 (@cto ruling C): the composed pin's suite — twelve synthetic hex characters no committed tree defines. The
   * pass retains exactly that declaration, as every collection route now does.
   */
  const COMPOSED_SUITE = "0123456789ab"
  async function composedAppCollection(instrument: string, os: string, name = OLD) {
    const made = await appCollection(instrument, os, name)
    const passDir = join(made.dir, "pass-fixture")
    expect(existsSync(join(root, "content", "suites", `${COMPOSED_SUITE}.json`))).toBe(false)
    const manifest = JSON.parse(
      readFileSync(join(root, "content", "suites", `${made.original.probeHash}.json`), "utf8"),
    ) as { probeHash: string }
    manifest.probeHash = COMPOSED_SUITE
    mkdirSync(join(passDir, "suites"))
    writeFileSync(join(passDir, "suites", `${COMPOSED_SUITE}.json`), `${JSON.stringify(manifest)}\n`)
    const capture = JSON.parse(readFileSync(made.rawPath, "utf8")) as {
      probeHash: string
      suiteId: string
      provenance: { runtime: { suiteHash: string } }
    }
    capture.probeHash = COMPOSED_SUITE
    capture.suiteId = COMPOSED_SUITE
    capture.provenance.runtime.suiteHash = COMPOSED_SUITE
    writeFileSync(made.rawPath, JSON.stringify(capture))
    const passPath = join(passDir, "pass.json")
    const pass = JSON.parse(readFileSync(passPath, "utf8")) as { probeHash: string; suiteManifest?: string }
    pass.probeHash = COMPOSED_SUITE
    pass.suiteManifest = `suites/${COMPOSED_SUITE}.json`
    writeFileSync(passPath, JSON.stringify(pass))
    return { ...made, passDir, retained: join(passDir, "suites", `${COMPOSED_SUITE}.json`) }
  }

  /** The app reader's two inputs, taken from this tree's census and from one app store's run directory. */
  const selection = (instrument: string, name: string) => ({
    id: name,
    dir: join(instrument, "apps", "ghostty", "linux", "runs", name),
    startedAt: "2026-11-02T19:34:05.072Z",
  })
  const linuxContext = () =>
    fullContextCensus(liveContentRoot()).contexts.find(
      (row) => row.kind === "term" && row.terminalId === "ghostty" && row.os === "linux",
    )!

  it(
    "reads an app working run through the declaration its pass retained, and refuses by name without that file",
    { timeout: 30_000 },
    async () => {
      const instrument = runsDir()
      await composedAppCollection(instrument, "linux", OLD)
      const loaded = await loadAppWorkingRun(
        selection(instrument, OLD),
        linuxContext(),
        join(instrument, "runs"),
        catalogIds,
      )
      // No committed registry file carries the composed suite, so only the pass's own declaration can read it.
      expect(loaded.unreadable).toBeUndefined()
      expect(loaded.runs.map((run) => run.suiteId)).toEqual([COMPOSED_SUITE])

      // The declaration is mandatory and exclusive: the same pass without the file refuses by name.
      const { retained } = await composedAppCollection(instrument, "linux", PARTIAL)
      rmSync(retained)
      await expect(
        loadAppWorkingRun(selection(instrument, PARTIAL), linuxContext(), join(instrument, "runs"), catalogIds),
      ).rejects.toThrow(`suites/${COMPOSED_SUITE}.json is absent`)
    },
  )

  // Walking the live content tree passed the 5s default on CI (run 42830234597).
  // Hang protection only, never a speed budget (@cto 2436c804): 33.5 s on dev main at load 17
  // (/hh/var/@dev/fixer/reds-1118/working-runs-3.log) and 44.0 s at load 31; 34925: the live store grew from 0.51 GB / 27k artifacts (11-16) to 1.79 GB / 74k (11-18), and the reader sha256-verifies every artifact it reads, so a cold first load reads the whole store: 38.8 s and 3.67 GB measured by @dev/luna5.
  // 34927: reads a bounded fixture root (liveContentRoot), not the live tree, so the corpus' size no longer sets
  // this test's cost; the timeout below is hang protection only.
  it(
    "retains app pass contexts and named store gaps without changing the newest-only view",
    { timeout: 120_000 },
    async () => {
      // The live store's selection names each cell placed because its probe changed, on console.error, and the root
      // runner fails any test that prints (34925: 13 such cmux lines at main 139e60d8). Those lines are the reader's
      // own record, so they are captured and each must be that record; any other error line still fails.
      const placed = vi.spyOn(console, "error").mockImplementation(() => {})
      const bounded = liveContentRoot()
      const instrument = runsDir()
      const libraries = join(instrument, "runs")
      mkdirSync(libraries)
      await collection(libraries)
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", libraries)
      const before = JSON.stringify(await siteWorkingView(bounded))
      const linux = await appCollection(instrument, "linux", OLD, [
        { name: "read-allowed", featureIds: ["extensions.osc52-read", "extensions.osc52-clipboard"] },
      ])
      await appCollection(instrument, "linux", PARTIAL)
      await appCollection(instrument, "macos")
      const history = (await siteWorkingHistory(bounded))!
      const apps = history.flatMap((view) => view.contexts).filter((context) => context.kind === "term")
      expect(apps).toHaveLength(3)
      expect(new Set(apps.map((context) => context.contextKey)).size).toBe(2)
      expect(apps.some((context) => context.contextKey.includes('"macos"'))).toBe(true)
      // A newly placed Mac corpus may supply a reviewed peer; it must never attach the Linux context.
      const mac = apps.find((context) => context.contextKey.includes('"macos"'))!
      expect(mac.reviewedContextKey).not.toBeNull()
      expect((await loadCurrentResults(bounded)).projection.contexts[mac.reviewedContextKey!]?.subject).toMatchObject({
        kind: "term",
        id: "ghostty",
        os: "macos",
      })
      expect(apps.find((context) => context.contextKey.includes('"linux"'))).toMatchObject({
        runId: linux.original.runId,
        measuredAt: linux.original.measuredAt,
        sha256: createHash("sha256").update(readFileSync(linux.rawPath)).digest("hex"),
        states: { "text.basic": "supported" },
        cells: [],
      })
      expect(apps.every((context) => context.changes === undefined)).toBe(true)
      expect(apps.some((context) => context.changeQualification?.includes("not comparable"))).toBe(true)
      expect(
        history
          .flatMap((view) => view.unmeasured)
          .some(
            (gap) =>
              gap.engine === "kitty/linux" && gap.reason.includes(join(instrument, "apps", "kitty", "linux", "runs")),
          ),
      ).toBe(true)
      expect(JSON.stringify(await siteWorkingView(bounded))).toBe(before)
      // Accepted (33550, @cto 2c2f2394 condition 4): the preview reads only the default row, so it names the
      // pass's supplements it did not apply, and only on the collection whose pass declares one. Asserted on
      // this case's one history read: a second live-content read would cost the worker its RSS headroom.
      const withSupplement = history.find((view) => view.run.id === `apps/ghostty/linux/${OLD}`)
      expect(withSupplement?.unapplied).toBe(
        "Not applied in this preview: the read-allowed (extensions.osc52-read, extensions.osc52-clipboard) " +
          "supplement run of this pass. Its answers reach a cell only once it is placed beside the default run.",
      )
      expect(history.filter((view) => view !== withSupplement).every((view) => view.unapplied === undefined)).toBe(true)
      const lines = placed.mock.calls.map((call) => call.map(String).join(" "))
      expect(
        lines.filter((line) => !/^placed \S+ \S+ harness \S+ because the probe changed$/.test(line)),
        lines.join("\n"),
      ).toEqual([])
    },
  )

  it.each(["untrusted suite", "multiple passes"])(
    "keeps an app collection with %s visible and uncounted",
    async (failure) => {
      const bounded = liveContentRoot()
      const warning = failure === "multiple passes" ? vi.spyOn(console, "warn").mockImplementation(() => {}) : undefined
      const instrument = runsDir()
      const libraries = join(instrument, "runs")
      mkdirSync(libraries)
      await collection(libraries)
      const app = await appCollection(instrument, "linux")
      if (failure === "untrusted suite") {
        app.original.probeHash = app.original.suiteId = "aaaaaaaaaaaa"
        writeFileSync(app.rawPath, JSON.stringify(app.original))
      } else {
        mkdirSync(join(app.dir, "pass-second"))
        copyFileSync(join(app.dir, "pass-fixture", "pass.json"), join(app.dir, "pass-second", "pass.json"))
      }
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", libraries)
      const unavailable = (await siteWorkingHistory(bounded))!.find(
        (view) =>
          view.unreadable && view.unreadable.reason.includes(failure === "untrusted suite" ? "aaaaaaaaaaaa" : "pass"),
      )
      expect(unavailable?.contexts).toEqual([])
      expect(unavailable?.unreadable?.banner).toContain("unavailable")
      if (warning) {
        expect(warning).toHaveBeenCalledOnce()
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("ghostty/linux"))
      }
    },
  )

  // 33987 (@cto ruling C): an app pass reads only the declaration it retained beside its own runs. There is no
  // cross-run library custody and no committed fallback once a pass records one; a missing or contradictory
  // declaration leaves the collection visibly unreadable rather than read through something else.
  it.each(["retained", "absent file", "misfiled"])(
    "reads an app pass only through the retained declaration (%s)",
    async (custody) => {
      const instrument = runsDir()
      const app = await appCollection(instrument, "linux")
      const suiteId = "aaaaaaaaaaaa"
      const manifest = JSON.parse(
        readFileSync(join(root, "content", "suites", `${app.original.probeHash}.json`), "utf8"),
      ) as { probeHash: string }
      app.original.probeHash = app.original.suiteId = suiteId
      if (app.original.provenance) app.original.provenance.runtime.suiteHash = suiteId
      writeFileSync(app.rawPath, JSON.stringify(app.original))
      const passPath = join(app.dir, "pass-fixture", "pass.json")
      const pass = JSON.parse(readFileSync(passPath, "utf8")) as { probeHash: string; suiteManifest?: string }
      pass.probeHash = suiteId
      pass.suiteManifest = `suites/${suiteId}.json`
      writeFileSync(passPath, JSON.stringify(pass))
      const manifestDir = join(app.dir, "pass-fixture", "suites")
      mkdirSync(manifestDir)
      const retainedPath = join(manifestDir, `${suiteId}.json`)
      if (custody !== "absent file") {
        if (custody === "retained") manifest.probeHash = suiteId
        writeFileSync(retainedPath, JSON.stringify(manifest))
      }
      const read = async () =>
        await loadAppWorkingRun(selection(instrument, OLD), linuxContext(), join(instrument, "runs"), catalogIds)
      if (custody === "retained") {
        const loaded = await read()
        expect(loaded.unreadable).toBeUndefined()
        expect(loaded.runs.map((run) => ({ suiteId: run.suiteId, runId: run.runId }))).toEqual([
          { suiteId, runId: app.original.runId },
        ])
      } else {
        await expect(read()).rejects.toThrow(
          custody === "absent file" ? `suites/${suiteId}.json is absent` : `the manifest declares suite`,
        )
      }
    },
  )

  // A pass written before suiteManifest existed keeps the custody it had: an exact retained declaration in the
  // producer's library store, only when the pass names no declaration of its own (33987, @cto c11afb84 cure (a)).
  it.each(["exact", "wrong filename", "wrong suite", "outside library run"])(
    "reads a field-less app pass through %s library custody",
    async (custody) => {
      const instrument = runsDir()
      const libraries = join(instrument, "runs")
      mkdirSync(libraries)
      const library = await collection(libraries)
      const app = await appCollection(instrument, "linux")
      const suiteId = "aaaaaaaaaaaa"
      const manifest = JSON.parse(
        readFileSync(join(root, "content", "suites", `${app.original.probeHash}.json`), "utf8"),
      ) as { probeHash: string }
      app.original.probeHash = app.original.suiteId = suiteId
      if (app.original.provenance) app.original.provenance.runtime.suiteHash = suiteId
      writeFileSync(app.rawPath, JSON.stringify(app.original))
      const manifestDir = join(library.dir, "headless", "suites")
      mkdirSync(manifestDir)
      if (custody !== "wrong suite") manifest.probeHash = suiteId
      const manifestPath = join(manifestDir, `${custody === "wrong filename" ? "bbbbbbbbbbbb" : suiteId}.json`)
      if (custody === "outside library run") {
        const outside = join(instrument, `${suiteId}.json`)
        writeFileSync(outside, JSON.stringify(manifest))
        symlinkSync(outside, manifestPath)
      } else writeFileSync(manifestPath, JSON.stringify(manifest))
      const read = async () =>
        await loadAppWorkingRun(selection(instrument, OLD), linuxContext(), libraries, catalogIds)
      if (custody === "exact") {
        const loaded = await read()
        expect(loaded.unreadable).toBeUndefined()
        expect(loaded.runs[0]).toMatchObject({ suiteId, runId: app.original.runId })
        return
      }
      if (custody === "wrong filename") {
        expect((await read()).unreadable?.reason).toContain("no exact retained library manifest")
        return
      }
      await expect(read()).rejects.toThrow(
        custody === "wrong suite" ? "the manifest declares suite" : "outside its retained library run",
      )
    },
  )

  // Accepted history requirement: page data retains older complete collections automatically.
  // The existing manual reopen test cannot detect a newest-only page loader.
  // 120 s, not 30: the row loads the whole live store three times and timed out at 30 s on Terminfo main b981a0f7
  // (@dev/18 0041087d); the cap is hang protection, as in the app-pass row above.
  it(
    "retains complete ordinary history in page data without changing accepted results",
    { timeout: 120_000 },
    async () => {
      // The live store names each cell placed because its probe changed, on console.error (34925); those lines are the
      // reader's own record, so they are captured and each must be that record. Any other error line still fails.
      const placed = vi.spyOn(console, "error").mockImplementation(() => {})
      const bounded = liveContentRoot()
      const older = await collection()
      await collection(older.parent, PARTIAL)
      run(older.parent, WRITING, undefined, false)
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", older.parent)
      const acceptedCounts = async () =>
        JSON.stringify(
          Object.entries((await loadCurrentResults(bounded)).projection.contexts).map(([key, context]) => [
            key,
            context.counts,
            context.score,
          ]),
        )
      const accepted = await acceptedCounts()
      const page = await loadFullProjectData()
      const { client, workingHistoryPayload } = await loadClientProbesWithHistory()
      const history = workingHistoryPayload?.workingHistory
      expect(client.hasWorkingHistory).toBe(true)
      expect(client.workingHistory).toBeUndefined()
      expect(history?.map((entry) => entry.run.id)).toEqual([OLD, PARTIAL])
      expect(page.working?.run.id).toBe(PARTIAL)
      // Full preview carries receipts/counts; detail pages receive their own probe rows.
      // Serializing every terminal/probe history into the preview was 83 MB on the real retained population.
      expect(history?.every((entry) => entry.contexts[0]?.cells.length === 0)).toBe(true)
      expect(
        (await siteWorkingHistory(liveContentRoot()))?.every(
          (entry) => Object.keys(entry.contexts[0]?.states ?? {}).length === 273,
        ),
      ).toBe(true)
      expect(await acceptedCounts()).toBe(accepted)

      // A new collection completing mid-build belongs to the next build, not only some pages.
      await collection(older.parent, WRITING)
      const sameBuild = await loadClientProbesWithHistory()
      expect(sameBuild.workingHistoryPayload?.workingHistory.map((entry) => entry.run.id)).toEqual([OLD, PARTIAL])
      const lines = placed.mock.calls.map((call) => call.map(String).join(" "))
      expect(
        lines.filter((line) => !/^placed \S+ \S+ harness \S+ because the probe changed$/.test(line)),
        lines.join("\n"),
      ).toEqual([])
    },
  )

  // #33037: every hourly run repeated an identical status map per context, and the theme chunk crossed
  // the 26,214,400-byte Pages asset limit (2,151 maps carried, 240 distinct). Equal maps are sent once.
  // Reads the live store: 7.5 s at load 139 against the 5 s default (2026-11-28); 60 s is hang protection.
  it("sends an identical historical status map once and points every context at it", { timeout: 60_000 }, async () => {
    const parent = runsDir()
    await collection(parent, OLD)
    await collection(parent, PARTIAL)
    vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", parent)
    const server = (await siteWorkingHistory(liveContentRoot()))!
    const { client, workingHistoryPayload } = await loadClientProbesWithHistory()
    expect(client.hasWorkingHistory).toBe(true)
    const refs = workingHistoryPayload!.workingHistory.flatMap((view) =>
      view.contexts.map((context) => context.statesRef),
    )
    expect(refs.length).toBeGreaterThan(1)
    expect(new Set(refs)).toEqual(new Set([0]))
    expect(workingHistoryPayload!.workingStates).toEqual([sanitizePublicStates(server[0]!.contexts[0]!.states!)])
  })

  // 33964 (@cto e8f74d99): history composition drops per-cell allocations, but must still run reviewed-cell
  // featureResult and originalRunFor provenance checks, failing on the newest run while classifying an older
  // run's failure as a visible history gap alongside standalone full-cell views.
  it.each(["missing featureResult", "missing originalRunFor"] as const)(
    "enforces reviewed cell provenance (%s) in siteWorkingHistory with newest-error vs older-gap semantics",
    async (failure) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
      const placed = vi.spyOn(console, "error").mockImplementation(() => {})
      const base = (await loadCurrentResults(liveContentRoot())).projection
      const vtermEntry = [...compatibilitySubjects(base, liveContentRoot()).values()].find(
        (candidate) => candidate.selected.subject?.id === "vterm",
      )!
      const vtermKey = vtermEntry.contextKey
      const vtermContext = vtermEntry.selected
      const boldCell = vtermContext.cells["sgr.bold"]!
      const brokenProjection = {
        ...base,
        contexts: {
          ...base.contexts,
          [vtermKey]: {
            ...vtermContext,
            cells: {
              ...vtermContext.cells,
              "sgr.bold":
                failure === "missing featureResult"
                  ? { ...boldCell, featureResult: undefined }
                  : { ...boldCell, run: { ...boldCell.run, runId: "missing-original-run" } },
            },
          },
        },
      }
      const expectedError =
        failure === "missing featureResult"
          ? `Reviewed context ${vtermKey}/sgr.bold lacks its computed feature result`
          : `Context ${vtermKey} names missing original run missing-original-run`

      const historyParent = runsDir()
      run(historyParent, OLD, { complete: true })
      await collection(historyParent, PARTIAL)
      const resultsSpy = vi
        .spyOn(currentResults, "loadCurrentResults")
        .mockResolvedValue({ projection: brokenProjection })
      try {
        await expect(
          siteWorkingHistory(liveContentRoot(), { TERMINFO_SITE_WORKING_RUNS_DIR: historyParent }),
        ).rejects.toThrow(expectedError)
        expect(warning).toHaveBeenCalledOnce()
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("headless/collection.json"))
      } finally {
        resultsSpy.mockRestore()
      }

      const history = (await siteWorkingHistory(liveContentRoot(), {
        TERMINFO_SITE_WORKING_RUNS_DIR: historyParent,
      }))!
      expect(history.map((entry) => entry.run.id)).toEqual([OLD, PARTIAL])
      expect(history[0]?.contexts).toEqual([])
      expect(history[0]?.unreadable?.reason).toContain("headless/collection.json")
      expect(history[1]?.contexts[0]?.cells).toEqual([])
      expect(Object.keys(history[1]?.contexts[0]?.states ?? {})).toHaveLength(273)

      const fullView = await siteWorkingView(liveContentRoot(), {
        TERMINFO_SITE_WORKING_RUNS_DIR: historyParent,
      })
      expect(fullView?.run.id).toBe(PARTIAL)
      expect(fullView?.contexts[0]?.cells).toHaveLength(273)
      const lines = placed.mock.calls.map(([line]) => String(line))
      expect(lines.filter((line) => !/^placed \S+ \S+ harness \S+ because the probe changed$/.test(line))).toEqual([])
    },
    30_000,
  )

  // Selected-original history is required on feature pages and for Mac contexts without raw stores.
  // Raw collection tests cannot catch dropping these originals or leaking their full evidence payload.
  // Hang protection only, never a speed budget (@cto 2436c804): 9.3 s at load 17 and 10.3 s at load 31 against the
  // 5 s default, loading the live probe pages cold; 34927: the corpus it reads is now the bounded fixture; 34925: the live store grew from 0.51 GB / 27k artifacts (11-16) to 1.79 GB / 74k (11-18), and the reader sha256-verifies every artifact it reads, so a cold first load reads the whole store: 38.8 s and 3.67 GB measured by @dev/luna5.
  it(
    "keeps compact original measurements in private page data with their canonical contexts",
    { timeout: 30_000 },
    async () => {
      const bounded = liveContentRoot()
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", undefined)
      const publicPage = await loadClientProbes()
      expect(publicPage).not.toHaveProperty("workingOriginals")
      const expected = (await loadFullProbes()).selected.history
      expect(
        Object.values(expected)
          .flat()
          .some((run) => run.subject.os === "macos"),
      ).toBe(true)

      const retained = await collection()
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", retained.parent)
      const { client, workingHistoryPayload } = await loadClientProbesWithHistory()
      expect(client.hasWorkingHistory).toBe(true)
      expect(client).not.toHaveProperty("workingOriginals")
      expect(Object.keys(workingHistoryPayload?.workingOriginals ?? {})).toEqual(Object.keys(expected))
      for (const [key, originals] of Object.entries(expected)) {
        const actual = workingHistoryPayload?.workingOriginals?.[key]
        expect(actual).toHaveLength(originals.length)
        for (const original of originals) {
          const record = actual?.find((run) => run.sha256 === original.sha256)
          expect(record).toMatchObject({
            runId: original.runId,
            subject: original.subject,
            measuredAt: original.measuredAt,
            suiteId: original.suiteId,
            sourceRevision: original.sourceRevision,
            sha256: original.sha256,
            counts: original.counts,
            score: original.score,
            states: sanitizePublicStates(
              Object.fromEntries(original.results.map((result) => [result.featureId, result.status])),
            ),
          })
          for (const field of ["rawReplies", "assertions", "results", "startedAt", "label", "runtimeIdentity"]) {
            expect(record).not.toHaveProperty(field)
          }
        }
      }
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", undefined)
      expect(await loadClientProbes()).toEqual(publicPage)
    },
  )

  it("keeps the recorded comparison baseline separate from missing comparison evidence", async () => {
    const older = await collection()
    const newer = await collection(older.parent, PARTIAL)
    Object.assign(newer.summary, { moved: { since: older.dir, range: "recorded source range", moves: [] } })
    newer.save()
    vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", older.parent)
    const history = await siteWorkingHistory(liveContentRoot())
    const first = history?.[0]?.contexts[0] as { changeBaseline?: string; changes?: Record<string, string> } | undefined
    const next = history?.[1]?.contexts[0] as typeof first
    expect(first?.changes).toBeUndefined()
    expect(next?.changeBaseline).toBe(OLD)
    expect(next?.changes).toEqual({})
  })

  it("qualifies a recorded move that no longer matches the decoded captures", async () => {
    const older = await collection()
    const newer = await collection(older.parent, PARTIAL)
    Object.assign(newer.summary, {
      moved: {
        since: older.dir,
        moves: [
          { engine: "vterm", feature: "sgr.bold", from: "unsupported", to: "supported", comparison: "same-suite move" },
        ],
      },
    })
    newer.save()
    vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", older.parent)
    const context = (await siteWorkingHistory(liveContentRoot()))?.[1]?.contexts[0]
    expect(context?.changes).toBeUndefined()
    expect(context?.changeQualification).toContain("does not match")
  })

  // Acceptance: retain a comparable recorded change, but never infer it across a different runtime/version.
  // Empty-move and stale-receipt cases cannot catch dropping every valid change or accepting the wrong cohort.
  it.each(["matching", "different version", "different runtime"] as const)(
    "qualifies a recorded status change with %s capture identities",
    async (identity) => {
      const older = await collection()
      const newer = await collection(older.parent, PARTIAL)
      const priorPath = older.collected.runs[0]!
      const prior = JSON.parse(readFileSync(priorPath, "utf8")) as {
        results: Array<{ featureId: string; status: string; tests: [{ status: string; assertionRefs: [number] }] }>
        assertions: Array<{ kind: string; expected: string; observed: string }>
        rawReplies: Record<string, string>
      }
      // A synthetic prior observation over the existing complete capture fixture; never admitted as real data.
      const bold = prior.results.find((row) => row.featureId === "sgr.bold")!
      bold.status = "unsupported"
      bold.tests[0].status = "unsupported"
      const assertion = prior.assertions[bold.tests[0].assertionRefs[0]]!
      assertion.kind = "negative"
      assertion.expected = "sgr.bold: attribute absent in the prior fixture observation"
      assertion.observed = JSON.stringify({ char: "X", bold: false })
      prior.rawReplies["sgr.bold"] = assertion.observed
      writeFileSync(priorPath, JSON.stringify(prior))
      const decoded = await loadRawCapture(priorPath, { root, catalogIds })
      older.summary.rollups.vterm = storedRollupFixture(
        rollupTerminalStatuses(Object.fromEntries(decoded.results!.map((row) => [row.featureId, row.status]))),
      )
      older.save()

      const nextPath = newer.collected.runs[0]!
      const next = JSON.parse(readFileSync(nextPath, "utf8")) as {
        subject: { version: string }
        runtimeIdentity: { engineVersion: string; integrity: { treeOid: string } }
      }
      if (identity === "different version") {
        next.subject.version = "0.10.2"
        next.runtimeIdentity.engineVersion = "0.10.2"
      } else if (identity === "different runtime") {
        next.runtimeIdentity.integrity.treeOid = "f".repeat(40)
      }
      writeFileSync(nextPath, JSON.stringify(next))
      Object.assign(newer.summary, {
        moved: {
          since: older.dir,
          moves: [
            {
              engine: "vterm",
              feature: "sgr.bold",
              from: "unsupported",
              to: "supported",
              comparison: "same-suite move",
            },
          ],
        },
      })
      newer.save()
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", older.parent)
      const context = (await siteWorkingHistory(liveContentRoot()))?.[1]?.contexts[0]
      if (identity === "matching") {
        expect(context?.changes).toEqual({ "sgr.bold": "unsupported → supported (same-suite move)" })
        expect(context?.changeQualification).toContain("not runtime verification")
      } else {
        expect(context?.changes).toBeUndefined()
        expect(context?.changeQualification).toContain(
          identity === "different version" ? "Different suite or engine version" : "runtime identity differs",
        )
      }
    },
  )

  // Actual build hit 17.6 GB: 273 feature routes repeated 255 MB of history params.
  // The shared client loader must preserve all statuses/receipts without repeating per-cell provenance.
  // Reads the live store: 8.0 s at load 139 against the 5 s default (2026-11-28); 60 s is hang protection.
  it(
    "shares complete historical statuses with original capture receipts in the client data",
    { timeout: 60_000 },
    async () => {
      const fixture = await collection()
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", fixture.parent)
      const original = (await loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).runs[0]!
      const { client, workingHistoryPayload } = await loadClientProbesWithHistory()
      expect(client.hasWorkingHistory).toBe(true)
      const context = workingHistoryPayload?.workingHistory[0]?.contexts[0]
      expect(workingHistoryPayload?.workingStates[context?.statesRef ?? -1]).toEqual(
        sanitizePublicStates(Object.fromEntries(original.results!.map((result) => [result.featureId, result.status]))),
      )
      expect(context).not.toHaveProperty("states")
      expect(context).toMatchObject({
        runId: original.runId,
        sha256: original.sha256,
        measuredAt: original.measuredAt,
        suiteId: original.probeHash,
        sourceRevision: original.sourceRevision,
        identity: original.identity,
      })
      expect(context?.cells).toEqual([])
    },
  )

  // Actual retained history includes complete envelopes whose collection file is absent.
  // Newest-only tests never encounter that older input; history must name the gap, never erase it or score zero.
  // Hang protection only, never a speed budget (@cto 2436c804): 5.3 s and 5.2 s at load 17 against the 5 s default
  // (/hh/var/@dev/fixer/reds-1118/working-runs-3.log); 34925: the live store grew from 0.51 GB / 27k artifacts (11-16) to 1.79 GB / 74k (11-18), and the reader sha256-verifies every artifact it reads, so a cold first load reads the whole store: 38.8 s and 3.67 GB measured by @dev/luna5.
  it.each(["missing collection", "missing rollups"])(
    "keeps %s in older history visible without preventing the current reading",
    { timeout: 30_000 },
    async (failure) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
      const parent = runsDir()
      if (failure === "missing collection") {
        run(parent, OLD, { complete: true })
      } else {
        const older = await collection(parent, OLD)
        delete (older.summary as Partial<typeof older.summary>).rollups
        older.save()
      }
      await collection(parent, PARTIAL)
      vi.stubEnv("TERMINFO_SITE_WORKING_RUNS_DIR", parent)
      const page = await loadFullProjectData()
      const history = (await loadClientProbesWithHistory()).workingHistoryPayload?.workingHistory
      expect(page.working?.run.id).toBe(PARTIAL)
      expect(history?.map((entry) => entry.run.id)).toEqual([OLD, PARTIAL])
      expect(history?.[0]?.unreadable?.reason).toContain(
        failure === "missing collection" ? "headless/collection.json" : "complete run requires per-engine rollups",
      )
      expect(history?.[0]?.unreadable?.reason).not.toContain(parent)
      expect(history?.[0]?.contexts).toEqual([])
      expect(warning).toHaveBeenCalledOnce()
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining(
          failure === "missing collection" ? "headless/collection.json" : "complete run requires per-engine rollups",
        ),
      )
    },
  )

  it("reads older retained probe history after a newer hourly run exists without admitting its raw results", async () => {
    const fixture = await collection()
    const selection = newestCompleteRun(fixture.parent)
    const baseline = await loadWorkingRun(selection, { root, catalogIds })
    const rawPath = fixture.collected.runs[0]!
    const bytes = readFileSync(rawPath, "utf8")
    const header = JSON.parse(bytes) as { probeHash: string }
    const suiteId = header.probeHash
    mkdirSync(join(fixture.dir, "headless", "suites"))
    const suiteManifest = `suites/${suiteId}.json`
    copyFileSync(join(root, "content", "suites", `${suiteId}.json`), join(fixture.dir, "headless", suiteManifest))
    Object.assign(fixture.collected, { suiteManifest })
    fixture.save()
    run(fixture.parent, PARTIAL, { complete: true })
    expect(newestCompleteRun(fixture.parent).id).toBe(PARTIAL)
    const historical = await loadWorkingRun(selection, { root: runsDir(), catalogIds })
    expect(historical.unreadable).toBeUndefined()
    expect(historical.runs[0]?.runId).toBe(baseline.runs[0]?.runId)
    expect(historical.runs[0]?.results).toEqual(baseline.runs[0]?.results)
    expect(historical.runs[0]?.assertions).toEqual(baseline.runs[0]?.assertions)
    const result = historical.runs[0]!.results![0]!
    const accepted = reviewed("unsupported")
    const acceptedBytes = JSON.stringify(accepted)
    const cell = workingCell({ ...raw(result.status), runId: historical.runs[0]!.runId, suiteId }, accepted)
    expect(cell.headline).toBe("reviewed")
    expect(cell.reviewed).toEqual({ ...accepted, display: "unsupported" })
    expect(JSON.stringify(accepted)).toBe(acceptedBytes)
    expect(readFileSync(rawPath, "utf8")).toBe(bytes)
  })

  it.each(["wrong form", "missing file", "symlink escape", "filed id"])(
    "refuses a declared private manifest with %s instead of falling back to the committed declaration",
    async (failure) => {
      const fixture = await collection()
      const header = JSON.parse(readFileSync(fixture.collected.runs[0]!, "utf8")) as { probeHash: string }
      const suiteId = header.probeHash
      const filedId = failure === "filed id" ? "ffffffffffff" : suiteId
      const suiteManifest = failure === "wrong form" ? "suites/not-a-suite.json" : `suites/${filedId}.json`
      const manifestPath = join(fixture.dir, "headless", suiteManifest)
      mkdirSync(join(fixture.dir, "headless", "suites"))
      const sourcePath = join(root, "content", "suites", `${suiteId}.json`)
      if (failure === "symlink escape") symlinkSync(sourcePath, manifestPath)
      if (failure === "filed id") copyFileSync(sourcePath, manifestPath)
      Object.assign(fixture.collected, { suiteManifest })
      fixture.save()
      await expect(loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).rejects.toThrow(
        failure === "wrong form" ? "suiteManifest" : manifestPath,
      )
    },
  )

  // Retained hourly summaries predate the vocabulary rename; canonical-only envelopes miss this boundary.
  it("reads legacy count keys identically without rewriting the envelope and still detects mismatched counts", async () => {
    const fixture = await collection()
    const canonical = await loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })
    const counts = fixture.summary.rollups.vterm.counts
    for (const [legacy, status] of [
      ["test-todo", "probe-todo"],
      ["test-failure", "probe-invalid"],
    ] as const) {
      Reflect.set(counts, legacy, counts[status])
      Reflect.deleteProperty(counts, status)
    }
    fixture.save()
    const summaryPath = join(fixture.dir, "summary.json")
    const retained = readFileSync(summaryPath, "utf8")
    expect(await loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).toEqual(canonical)
    expect(readFileSync(summaryPath, "utf8")).toBe(retained)
    Reflect.set(counts, "test-todo", Number(Reflect.get(counts, "test-todo")) + 1)
    fixture.save()
    await expect(loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).rejects.toThrow("disagrees")
  })

  it.each(["test-todo", "test-failure", "unknown-status"])(
    "rejects an ambiguous or unknown hourly count key %s",
    async (key) => {
      const fixture = await collection()
      Reflect.set(fixture.summary.rollups.vterm.counts, key, 0)
      fixture.save()
      await expect(loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).rejects.toThrow(
        key === "unknown-status" ? "unknown status key unknown-status" : "both legacy and canonical keys",
      )
    },
  )

  it("names a missing current collection", async () => {
    const parent = runsDir()
    const dir = run(parent, OLD, { complete: true })
    await expect(loadWorkingRun(newestCompleteRun(parent), { root, catalogIds })).rejects.toThrow(
      join(dir, "headless/collection.json"),
    )
  })

  it.each(["absent", "outside"])("refuses a capture that is %s from its run directory", async (kind) => {
    const fixture = await collection()
    fixture.collected.runs = [kind === "outside" ? "/etc/passwd" : join(fixture.dir, "missing.draft.json")]
    fixture.save()
    await expect(loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).rejects.toThrow(
      "outside the run directory or absent",
    )
  })

  it.each(["missing rollup", "wrong counts", "missing engine", "collection failure"])(
    "refuses a complete envelope with %s",
    async (kind) => {
      const fixture = await collection()
      if (kind === "missing rollup") Reflect.deleteProperty(fixture.summary.rollups, "vterm")
      if (kind === "wrong counts") fixture.summary.rollups.vterm.counts.supported++
      if (kind === "missing engine") fixture.collected.runs = []
      if (kind === "collection failure") {
        Reflect.set(fixture.collected, "failures", [{ engine: "vterm", error: "refused" }])
      }
      fixture.save()
      await expect(loadWorkingRun(newestCompleteRun(fixture.parent), { root, catalogIds })).rejects.toThrow(
        kind === "wrong counts" ? "rollup" : kind === "missing rollup" ? "rollup" : "complete",
      )
    },
  )
})

const raw = (status: ProbeStatus, criterionBranch?: string, version = "1.0") => ({
  featureId: "a.one",
  status,
  ...(criterionBranch && { criterionBranch }),
  runId: "raw-run",
  suiteId: "suite-new",
  version,
  measuredAt: "2026-11-02T21:36:00.000Z",
})
const reviewed = (status: ProbeStatus, suiteId = "suite-new", criterionBranch?: string, version = "1.0") => ({
  status,
  ...(criterionBranch && { criterionBranch }),
  runId: "accepted-run",
  suiteId,
  version,
  measuredAt: "2026-10-20T00:00:00.000Z",
  suiteLabel: `older suite ${suiteId}`,
})

describe("workingCell: reviewed stays the headline, raw sits beside it (requirement 3)", () => {
  it("keeps the reviewed answer as headline and labels the raw cell beside it", () => {
    const cell = workingCell(raw("supported"), reviewed("supported"))
    expect(cell.headline).toBe("reviewed")
    expect(cell.relation).toBe("same-suite")
    expect(cell.reviewed?.status).toBe("supported")
    expect(cell.raw).toMatchObject({
      label: RAW_LABEL,
      runId: "raw-run",
      suiteId: "suite-new",
      differsFromReviewed: false,
    })
    expect(RAW_LABEL).toBe("raw, unreviewed")
  })

  it("marks a same-suite disagreement as differing from reviewed", () => {
    const cell = workingCell(raw("unsupported"), reviewed("supported"))
    expect(cell.headline).toBe("reviewed")
    expect(cell.raw.differsFromReviewed).toBe(true)
  })

  it("keeps the reviewed older-suite label on a different suite and never claims a disagreement there", () => {
    const cell = workingCell(raw("unsupported"), reviewed("supported", "suite-old"))
    expect(cell.relation).toBe("different-suite")
    expect(cell.headline).toBe("reviewed")
    expect(cell.reviewed?.suiteLabel).toBe("older suite suite-old")
    expect(cell.raw.differsFromReviewed).toBe(false)
  })

  it("labels a raw-only answer raw, unreviewed", () => {
    const cell = workingCell(raw("supported"), undefined)
    expect(cell.relation).toBe("raw-only")
    expect(cell.headline).toBe("raw")
    expect(cell.reviewed).toBeNull()
    expect(cell.raw.label).toBe("raw, unreviewed")
  })

  // No cell waits on a source review any more (#32246, @cto batch7 A-F6): a retired source-negative cell shows its
  // own status, never "pending review".
  it("shows a retired source-negative raw cell by its status, never as pending review", () => {
    const cell = workingCell(raw("probe-todo", "source-negative-review"), undefined)
    expect(cell.raw.display).toBe("probe-todo")
    expect(cell.raw).not.toHaveProperty("pendingReview")
  })

  // @cto REVISE R2: "differs" needs the same suite AND the same engine version.
  it("never marks a same-suite disagreement across engine versions as differing, and carries both versions", () => {
    const cell = workingCell(
      raw("unsupported", undefined, "0.16.2"),
      reviewed("supported", "suite-new", undefined, "0.15.0"),
    )
    expect(cell.relation).toBe("same-suite")
    expect(cell.raw.differsFromReviewed).toBe(false)
    expect(cell.raw.version).toBe("0.16.2")
    expect(cell.reviewed?.version).toBe("0.15.0")
  })
})

describe("raw cells never enter an accepted rollup (requirement 3)", () => {
  // Single-method raw/reviewed comparisons cannot detect a lost computed feature conflict.
  it("keeps a composed conflict as the reviewed headline while raw and environment statuses stay raw", () => {
    const subject = {
      kind: "lib",
      id: "fixture",
      version: "1",
      os: "linux",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    const results = ["a.one", "device.env-term"].map((featureId) => ({
      featureId,
      status: "supported",
      tests: [],
      attempt: { scope: "none" },
    }))
    const stored = {
      runId: "reviewed-run",
      subject,
      results,
      probeHash: "suite",
      suiteId: "suite",
      suiteFreshness: "tree suite current",
      measuredAt: "2026-11-04T00:00:00Z",
      sourceRevision: "a".repeat(40),
    }
    const selected = {
      subject,
      cells: Object.fromEntries(
        results.map((result) => [
          result.featureId,
          { result, run: stored, ...(result.featureId === "a.one" && { featureResult: { status: "probe-conflict" } }) },
        ]),
      ),
    }
    const projection = {
      versions: { "lib:fixture": [stored] },
      history: { "lib:fixture": [stored] },
    } as unknown as Parameters<typeof composeWorkingView>[0]
    const reviewed = new Map([
      ["fixture", { routeKey: "fixture", os: "linux", contextKey: "lib:fixture", selected }],
    ]) as unknown as Parameters<typeof composeWorkingView>[1]
    const working = {
      id: OLD,
      dir: "/unused",
      startedAt: stored.measuredAt,
      runs: [{ ...stored, runId: "working-run" }],
      unmeasured: [],
    } as unknown as LoadedWorkingRun
    const retained = JSON.stringify({ projection, selected, working })
    const view = composeWorkingView(projection, reviewed, working)
    expect(view.contexts[0]?.cells[0]).toMatchObject({
      reviewed: { status: "probe-conflict", display: "probe-conflict" },
      raw: { status: "supported", differsFromReviewed: true },
    })
    expect(view.contexts[0]?.cells[1]).toMatchObject({
      reviewed: { status: "supported" },
      raw: { status: "supported", differsFromReviewed: false },
    })
    expect(view.contexts[0]).toMatchObject({ positions: 1, counts: { supported: 1, "probe-conflict": 0 } })
    expect(JSON.stringify({ projection, selected, working })).toBe(retained)
  })
  it("leaves the accepted projection and every accepted api/v3 field unchanged when a working run is added", async () => {
    const assertOnlyPlacedLines = capturePlacedLines()
    const contentDir = join(import.meta.dirname, "..", "content")
    const { projection } = await loadCurrentResults(contentDir)
    const compat = compatibilitySubjects(projection, contentDir)
    const entry = [...compat.values()].find((candidate) => Object.keys(candidate.selected.cells).length >= 2)
    if (!entry?.selected.subject) throw new Error("fixture has no reviewed context with two cells")
    const [first, second] = Object.values(entry.selected.cells)
    if (!first || !second) throw new Error("fixture context lacks cells")
    const flip = (status: ProbeStatus): ProbeStatus => (status === "supported" ? "unsupported" : "supported")
    const reviewedRun = {
      runId: "hourly-reviewed-subject",
      probeHash: first.run.probeHash,
      suiteId: first.run.suiteId,
      sourceRevision: "0".repeat(40),
      measuredAt: "2026-11-02T21:36:00.000Z",
      subject: { ...entry.selected.subject, version: first.run.subject.version },
      results: [
        { featureId: first.result.featureId, status: first.result.status, attempt: { scope: "none" }, tests: [] },
        {
          featureId: second.result.featureId,
          status: flip(second.result.status),
          attempt: { scope: "none" },
          tests: [],
        },
      ],
    } as unknown as LoadedRun
    const rawOnly = {
      runId: "hourly-raw-only",
      probeHash: "aaaaaaaaaaaa",
      suiteId: "aaaaaaaaaaaa",
      sourceRevision: "0".repeat(40),
      measuredAt: "2026-11-02T21:37:00.000Z",
      subject: {
        kind: "lib",
        id: "vt100-hourly-only",
        version: "1",
        os: "linux",
        osVersion: "k",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      results: [
        { featureId: "sgr.bold", status: "supported", attempt: { scope: "none" }, tests: [] },
        { featureId: "sgr.faint", status: "probe-todo", attempt: { scope: "none" }, tests: [] },
        { featureId: "device.env-term", status: "supported", attempt: { scope: "none" }, tests: [] },
      ],
    } as unknown as LoadedRun
    const working: LoadedWorkingRun = {
      id: OLD,
      dir: "/nonexistent",
      startedAt: "2026-11-02T19:34:05.072Z",
      runs: [reviewedRun, rawOnly],
      unmeasured: [],
    }
    // The accepted rollups a page or api reads: per context counts, score, completeness, contributors and statuses.
    // (Never JSON.stringify the contexts themselves: each cell holds its whole run, raw replies included.)
    const rollups = (): string =>
      JSON.stringify(
        Object.entries(projection.contexts).map(([key, context]) => [
          key,
          context.counts,
          context.score,
          context.complete,
          context.contributingRunIds,
          Object.entries(context.cells).map(([id, cell]) => [id, cell.origin.runId, cell.result.status]),
        ]),
      )
    const before = rollups()
    const view = composeWorkingView(projection, compat, working)
    expect(rollups()).toBe(before)
    const context = view.contexts.find((row) => row.runId === "hourly-reviewed-subject")
    expect(context?.reviewedContextKey).toBe(entry.contextKey)
    expect(context?.cells[0]).toMatchObject({ headline: "reviewed", relation: "same-suite" })
    expect(context?.cells[1]?.raw.differsFromReviewed).toBe(true)
    const only = view.contexts.find((row) => row.runId === "hourly-raw-only")
    expect(only?.contextKey).toMatch(/^lib:vt100-hourly-only@\[/)
    expect(only?.cells[0]).toMatchObject({ headline: "raw", relation: "raw-only" })
    // Raw owns its counts; an environment row remains visible but is not a graded position.
    // Existing byte parity alone would pass if the hourly card never counted any results.
    expect(only).toMatchObject({
      positions: 2,
      counts: {
        supported: 1,
        unsupported: 0,
        untestable: 0,
        "probe-todo": 1,
        "probe-invalid": 0,
      },
    })
    rawOnly.results![0]!.status = "unsupported"
    const changed = composeWorkingView(projection, compat, working).contexts.find((row) => row.runId === rawOnly.runId)
    expect(changed).toMatchObject({
      positions: 2,
      counts: {
        supported: 0,
        unsupported: 1,
        untestable: 0,
        "probe-todo": 1,
        "probe-invalid": 0,
      },
    })
    expect(rollups()).toBe(before)
    expect(view.run).toMatchObject({ id: OLD, startedAt: "2026-11-02T19:34:05.072Z" })

    // Byte comparison of the two data.json documents: every accepted field identical, `working` only added.
    const plain = readFileSync(
      (await generateApi(mkdtempSync(join(tmpdir(), "terminfo-api-plain-")), { contentDir, working: null })).dataPath,
      "utf8",
    )
    const withRaw = JSON.parse(
      readFileSync(
        (await generateApi(mkdtempSync(join(tmpdir(), "terminfo-api-raw-")), { contentDir, working })).dataPath,
        "utf8",
      ),
    ) as Record<string, unknown>
    expect(plain).not.toContain('"working"')
    expect(withRaw.working).toMatchObject({ label: RAW_LABEL, run: { id: OLD } })
    const apiWorking = withRaw.working as { contexts: Array<Record<string, unknown>> }
    expect(apiWorking.contexts).toHaveLength(2)
    expect(apiWorking.contexts.find((context) => context.runId === rawOnly.runId)?.cells).toEqual(changed?.cells)
    expect(
      apiWorking.contexts.every((context) => !Object.hasOwn(context, "counts") && !Object.hasOwn(context, "positions")),
    ).toBe(true)
    delete withRaw.working
    expect(
      createHash("sha256")
        .update(`${JSON.stringify(withRaw)}\n`)
        .digest("hex"),
    ).toBe(createHash("sha256").update(plain).digest("hex"))
    assertOnlyPlacedLines()
  }, 300_000)
})

/**
 * Coordinator 2026-11-02: right after a landing changes probe sources, the newest hourly run is on the previous suite,
 * which has no trusted manifest in the new tree. The build must still succeed with accepted bytes unchanged, and say
 * so loudly (banner + stamp) instead of failing every code restart until the next hourly run.
 */
describe("an hourly run on a suite this build cannot trust", () => {
  function untrustedRun(draft: string): ReturnType<typeof newestCompleteRun> {
    const parent = runsDir()
    const dir = run(parent, OLD, {
      complete: true,
      expectedEngines: ["kitty"],
      presentEngines: ["kitty"],
      missingEngines: [],
      refused: [],
      rollups: { kitty: storedRollupFixture(rollupTerminalStatuses({}, [])) },
    })
    mkdirSync(join(dir, "headless"))
    const rawRun = join(dir, "headless", "kitty.draft.json")
    writeFileSync(rawRun, draft)
    writeFileSync(
      join(dir, "headless", "collection.json"),
      JSON.stringify({ directory: join(dir, "headless"), requested: ["kitty"], runs: [rawRun], failures: [] }),
    )
    return newestCompleteRun(parent)
  }
  const root = join(import.meta.dirname, "..")

  it("builds with a loud banner and stamp, and leaves every accepted api/v3 byte unchanged", async () => {
    const assertOnlyPlacedLines = capturePlacedLines()
    const suite = "000000000000"
    const loaded = await loadWorkingRun(
      untrustedRun(JSON.stringify({ runId: "r", probeHash: suite, suiteId: suite, sourceRevision: "s" })),
      { root, catalogIds: [] },
    )
    expect(loaded.runs).toEqual([])
    const tree = loaded.unreadable?.treeSuiteId
    expect(tree).toMatch(/^[0-9a-f]{12}$/)
    expect(loaded.unreadable?.banner).toBe(
      `Hourly run ${OLD} (suite ${suite}) cannot be read by this build: no trusted manifest for that suite; ` +
        `next hourly run on suite ${tree} will show`,
    )
    expect(loaded.unreadable?.reason).toContain(`suite ${suite} has no committed manifest`)
    expect(workingRunStamp(loaded)).toEqual({
      id: OLD,
      startedAt: "2026-11-02T19:34:05.072Z",
      resultsKey: runResultsKey(loaded.dir),
      unreadable: loaded.unreadable?.reason,
    })

    const contentDir = liveContentRoot()
    const plain = readFileSync(
      (await generateApi(mkdtempSync(join(tmpdir(), "terminfo-api-plain-")), { contentDir, working: null })).dataPath,
      "utf8",
    )
    const banner = JSON.parse(
      readFileSync(
        (await generateApi(mkdtempSync(join(tmpdir(), "terminfo-api-banner-")), { contentDir, working: loaded }))
          .dataPath,
        "utf8",
      ),
    ) as Record<string, unknown>
    expect(banner.working).toMatchObject({ contexts: [], unreadable: { banner: loaded.unreadable?.banner } })
    expect(Object.keys(banner.contexts as Record<string, unknown>).length).toBeGreaterThan(0)
    delete banner.working
    expect(
      createHash("sha256")
        .update(`${JSON.stringify(banner)}\n`)
        .digest("hex"),
    ).toBe(createHash("sha256").update(plain).digest("hex"))
    assertOnlyPlacedLines()
  }, 300_000)

  it("keeps every other capture error a hard failure", async () => {
    await expect(loadWorkingRun(untrustedRun("{ truncated"), { root, catalogIds: [] })).rejects.toThrow(
      "kitty.draft.json",
    )
  })
})
