/**
 * @failure Collection loses or misbinds persisted evidence, or publishes invalid bytes.
 * @level l1
 * @consumer Corpus placement and stored-run readers
 * @testonly none
 * @reach fs-read vendor/terminfo.dev/content/features.json vendor/terminfo.dev/content/suites/**
 * @reach fs-walk <fixture-only: isolated collection and content directories>
 * @reach fs-read vendor/terminfo.dev/packages/** (the identity-rule source closure the rule revision hashes)
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { initializeRunDraft, type CapturedRunDraft } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { parseSuiteManifest, parseRun, parseJsonStrict } from "@terminfo/run-parser"
import { parseOuterLaunchRecord, serializeOuterLaunchRecord } from "../packages/admin/src/outer-launch.ts"
import {
  IDENTITY_RULE_SOURCES,
  identityRuleRevision,
  identityRuleSourceRevision,
  loadStoredRuns,
  prepareCollectedRun,
  refusedCaptureRows,
  writePreparedRun,
} from "../packages/admin/corpus-placement.ts"
import { placeCheckedRun, placeCheckedRuns } from "../packages/admin/placement-checks.ts"
import { readStored } from "../packages/admin/stored-files.ts"
import { writeCollectedRun } from "../packages/admin/src/collected-run.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../packages/admin/versions.ts"
import { loadSelectedResults, projectResults } from "../docs/data/selected-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { describeTracePanes, readCellTrace } from "../docs/data/evidence-reader.ts"
import { currentTrace } from "../docs/data/run-trace.ts"

/** The publisher's factual checks and its write, without placement-checks.ts's downgrade and index checks (#37256). */
const placeCollectedRun = async (...args: Parameters<typeof prepareCollectedRun>): Promise<string> =>
  writePreparedRun(await prepareCollectedRun(...args)).destination

const dirs: string[] = []
afterEach(() => {
  // raw-delete-allow: dirs contains only fixture directories created by this test's mkdtempSync.
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const MUX_SPECIMENS = {
  tmux: { run: "tmux-3.8-linux-ea920f3547c0e7f0ced0f80b277f2939.json", suite: "4b01b0117e18.json" },
  // herdr and Zellij answer no release version (XTVERSION "libghostty" / "Zellij(4600)"); placement takes it from the attached executable (#38759, #38850).
  herdr: { run: "herdr-0.9.5-linux-2fbd38d87c1a1fd837a06b4fc097a0bc.json", suite: "a3c3a1eced22.json" },
  zellij: { run: "zellij-0.46.0-linux-7c2f430ae8edaa4e5f0300eaa730f27c.json", suite: "c95f3b5b465f.json" },
} as const
function muxSpecimen(mux: keyof typeof MUX_SPECIMENS = "tmux") {
  const path = join(import.meta.dirname, "../content/probes-mux", MUX_SPECIMENS[mux].run)
  const historicalPath = join(import.meta.dirname, "../content/suites", MUX_SPECIMENS[mux].suite)
  const historical = parseSuiteManifest(historicalPath, readFileSync(historicalPath, "utf8"))
  const run = parseRun(
    path,
    readStored(path)!.toString("utf8"),
    historical.catalogIds!,
    new Map([[historical.probeHash, historical]]),
  )
  if (!run.outerApp?.provenance || !run.sourceRevision) throw new Error("Mux specimen lacks native outer proof")
  return {
    ...run,
    sourceRevision: run.sourceRevision,
    outerApp: { ...run.outerApp, provenance: run.outerApp.provenance },
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
/**
 * `decided` gives the run one Supported cell (sgr.bold, a query reply): since #37341 D5 a public trace holds decided
 * entries only, so a test that reads a trace entry needs one.
 */
async function fixture(runId = "fixture-run", { decided = false }: { decided?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-placement-"))
  dirs.push(dir)
  const content = join(dir, "content")
  mkdirSync(content)
  copyFileSync(join(import.meta.dirname, "../content/features.json"), join(content, "features.json"))
  writeFileSync(join(content, "reopened-cells.json"), JSON.stringify({ rows: [], unmeasured: [] }))
  for (const name of ["probes-apps", "probes-libs", "probes-mux"]) mkdirSync(join(content, name))
  const currentManifest = { ...(await derivedSuiteManifest(probeSuiteSnapshot())), schemaVersion: 4 as const }
  const subject = {
    kind: "lib" as const,
    id: "xtermjs",
    version: "6.0.0",
    os: "linux",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  const draft = initializeRunDraft({
    runId,
    sourceRevision: "a".repeat(40),
    manifest: currentManifest,
    source: { kind: "live" },
    intendedSubject: subject,
  })
  Object.assign(draft, {
    subject,
    identity: "verified",
    measuredAt: "2026-10-21T05:00:00.000Z",
    origin: { kind: "collector" },
    runtimeIdentity: {
      kind: "js",
      adapterVersion: "0.10.2",
      termlessRevision: "4b39770c169ec393cfd6ec7f59110e91c9c9d0c5",
      resolvedPath: "node_modules/@xterm/headless/lib-headless/xterm-headless.js",
      integrity: {
        kind: "registry",
        lockIntegrity:
          "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==",
      },
      runtimeFormat: "js",
      engineVersion: "6.0.0",
    },
  })
  if (decided) {
    const featureId = "sgr.bold"
    const attempt = { scope: "probe" as const, startedAt: "2026-10-21T05:00:00.000Z" }
    draft.results = draft.results.map((result) =>
      result.featureId === featureId
        ? {
            featureId,
            status: "supported" as const,
            assertionType: "query_reply" as const,
            rawReplyRef: featureId,
            attempt,
            tests: [
              { id: "criterion", status: "supported" as const, attempt, assertionRefs: [0], rawReplyRef: featureId },
            ],
          }
        : result,
    )
  }
  const finalized = finalizeCollectedDraft(draft as CapturedRunDraft)
  const run = decided
    ? {
        ...finalized,
        assertions: [
          {
            featureId: "sgr.bold",
            kind: "positive" as const,
            assertionType: "query_reply" as const,
            rawReplyRef: "sgr.bold",
            expected: "ACK",
            observed: "ACK",
          },
        ],
        rawReplies: { ...finalized.rawReplies, "sgr.bold": "ACK" },
      }
    : finalized
  const source = join(dir, "run.json")
  const save = () => writeFileSync(source, JSON.stringify(run))
  save()
  return { dir, content, manifest: currentManifest, run, source, save }
}

// Accepted: placement must retain exact run bytes and its trusted suite, and reads must bind them.
// The retired admission tests never call the collection writer or reload what it actually persisted.
// #34018: the composed owned route hands the run its identity, so the record the host produced and
// the record the pass asked for are one run. The place path must accept that identity unchanged —
// if placement only worked for a locally minted id, the handoff would be fixed and uncounted anyway.
test("places a run whose identity the composer handed down", async () => {
  const handed = "0123456789abcdef0123456789abcdef"
  const f = await fixture(handed)
  const destination = await placeCollectedRun(f.source, f.manifest, f.content)
  expect(destination).toBe(join(f.content, "probes-libs", "xtermjs-6.0.0-linux-" + handed + ".json"))
  expect(loadStoredRuns(f.content, f.manifest.catalogIds!)).toMatchObject([{ runId: handed }])
})

// #34868: the suites map handed to a projection is the read of `suites/` a caller must use. Proof at
// this seam keeps a second directory scan from creeping back into a consumer like selected-results.ts.
test("hands the projection the suites it already parsed", async () => {
  const f = await fixture()
  await placeCollectedRun(f.source, f.manifest, f.content)
  const cohorts = loadStoredRuns(
    f.content,
    f.manifest.catalogIds!,
    (_run, _reread, suites) => suites.get(f.manifest.probeHash)?.probes,
  )
  expect(cohorts).toEqual([f.manifest.probes])
})

test("persists and reloads exact bytes, idempotently, refusing conflicts", async () => {
  const f = await fixture()
  const bytes = readFileSync(f.source)
  const destination = await placeCollectedRun(f.source, f.manifest, f.content)
  expect(destination).toBe(join(f.content, "probes-libs", "xtermjs-6.0.0-linux-fixture-run.json"))
  expect(readFileSync(destination)).toEqual(bytes)
  expect(readFileSync(join(f.content, "suites", `${f.manifest.probeHash}.json`), "utf8")).toBe(
    `${JSON.stringify(f.manifest, null, 2)}\n`,
  )
  expect(loadStoredRuns(f.content, f.manifest.catalogIds!)).toMatchObject([
    { runId: "fixture-run", sha256: hash(bytes) },
  ])
  expect(await placeCollectedRun(f.source, f.manifest, f.content)).toBe(destination)
  writeFileSync(destination, "different")
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(/different collected run/)
  expect(readFileSync(destination, "utf8")).toBe("different")
})

/** Two whole runs of one library: the first decides sgr.bold, the later one leaves it open. Neither is placed. */
async function twoRuns() {
  const first = await fixture("run-a", { decided: true })
  const later = await fixture("run-b")
  const archive = () => {
    const content = join(mkdtempSync(join(tmpdir(), "terminfo-placement-")), "content")
    dirs.push(dirname(content))
    cpSync(first.content, content, { recursive: true })
    copyFileSync(join(import.meta.dirname, "../content/terminals.json"), join(content, "terminals.json"))
    writeFileSync(join(content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
    writeFileSync(join(content, "reopened-cells.json"), JSON.stringify({ rows: [] }))
    return content
  }
  const files = (content: string) =>
    readdirSync(content, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path.slice(content.length), hash(readFileSync(path))])
  // Without its required files, reading this archive throws.
  return { a: first.source, b: later.source, manifest: first.manifest, archive, files, unreadable: first.content }
}

test("several runs placed together leave the files and counts they leave one by one", { timeout: 30_000 }, async () => {
  const { a, b, manifest, archive, files } = await twoRuns()
  const accepted = { count: 1, reason: "the later run left it open" }
  const single = archive()
  const reports = [
    (await placeCheckedRun(a, manifest, single)).report,
    (await placeCheckedRun(b, manifest, single, accepted)).report,
  ]
  expect(reports[1]!.downgrades).toEqual([{ featureId: "sgr.bold", was: "supported", now: "probe-todo" }])

  const together = archive()
  const batch = await placeCheckedRuns([a, b], manifest, together, { accept: new Map([[b, accepted]]) })
  expect(batch.refused).toEqual([])
  expect(batch.placements.map(({ report }) => report)).toEqual(reports)
  expect(files(together)).toEqual(files(single))
})

test(
  "one refused run of several writes nothing, and only skipRefused places the others",
  { timeout: 30_000 },
  async () => {
    const { a, b, manifest, archive, files, unreadable } = await twoRuns()
    const content = archive()
    const empty = files(content)
    // b alone would pass: it loses sgr.bold only against a, which is not in the archive yet either.
    await expect(placeCheckedRuns([a, b], manifest, content)).rejects.toThrow(
      /1 of 2 runs refused; nothing was written[\s\S]*run\.json: placing it would turn 1 decided cell[\s\S]*sgr\.bold supported -> probe-todo/,
    )
    // A run that fails a factual check stops the placement as well, before the archive is read.
    const broken = join(dirname(b), "broken.json")
    writeFileSync(broken, "{}")
    await expect(placeCheckedRuns([a, broken], manifest, unreadable)).rejects.toThrow(
      /1 of 2 runs refused[\s\S]*requires a current schema-4 record/,
    )
    // Two records under one run ID: the second would only fail once the first is written.
    const twin = join(dirname(a), "twin.json")
    writeFileSync(twin, `${readFileSync(a, "utf8")}\n`)
    await expect(placeCheckedRuns([a, twin], manifest, content)).rejects.toThrow(/twin\.json: run run-a is given twice/)
    expect(files(content)).toEqual(empty)

    const { placements, refused } = await placeCheckedRuns([a, broken, b], manifest, content, { skipRefused: true })
    expect(placements.map(({ prepared }) => prepared.source)).toEqual([a])
    expect(refused.map(({ source }) => source)).toEqual([broken, b])
    expect(files(content).map(([path]) => path)).toContain("/probes-libs/xtermjs-6.0.0-linux-run-a.json")
    expect(files(content).map(([path]) => path)).not.toContain("/probes-libs/xtermjs-6.0.0-linux-run-b.json")

    // A run that is stored already may be given again, alone or with others, as one by one.
    const accept = new Map([[b, { count: 1, reason: "the later run left it open" }]])
    const again = await placeCheckedRuns([a, b], manifest, content, { accept })
    expect(again.placements.map(({ prepared }) => prepared.source)).toEqual([a, b])
  },
)

// A projection must publish the exact run it admitted, even when evidence is read later.
// Existing placement conflicts happen before projection; they cannot catch a subsequent file change.
test("publication names a stored run changed after projection loaded", async () => {
  const f = await fixture()
  writeFileSync(join(f.content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
  const destination = await placeCollectedRun(f.source, f.manifest, f.content)
  const projection = loadSelectedResults(f.content, f.manifest.probeHash)
  expect(Object.values(projection.contexts).flatMap((context) => context.contributingRunIds)).toContain(f.run.runId)

  // Still valid JSON with the same semantic result: only exact-byte binding detects this replacement.
  writeFileSync(destination, `${readFileSync(destination, "utf8")}\n`)
  let failure: unknown
  try {
    publicResults(projection, new Map())
  } catch (cause) {
    failure = cause
  }
  expect(failure).toBeInstanceOf(Error)
  const message = (failure as Error).message
  expect(message).toContain(destination)
  expect(message).toContain(f.run.runId)
  expect(message).toMatch(/digest|sha256/i)
})

// A stored run's trace is shared across readers. Equal bytes alone miss a mutable shared document.
test("publication reuses a deeply frozen trace for a stored run", async () => {
  const f = await fixture(undefined, { decided: true })
  writeFileSync(join(f.content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
  await placeCollectedRun(f.source, f.manifest, f.content)
  const projection = loadSelectedResults(f.content, f.manifest.probeHash)
  const first = publicResults(projection, new Map())
  const [entry] = first.documents
  if (!entry || !("featureResults" in entry[1].document)) throw new Error("Missing stored trace fixture")
  const [url, trace] = entry
  const second = publicResults(projection, new Map())
  expect(second.documents.get(url)?.document).toBe(trace.document)
  if (!("featureResults" in trace.document)) throw new Error("Missing stored trace cells")
  const [cell] = Object.values(trace.document.featureResults)
  if (!cell) throw new Error("Missing stored trace cell")
  expect(Reflect.set(cell, "status", "unsupported")).toBe(false)
  expect(Reflect.set(trace.document.featureResults, "injected", {})).toBe(false)
  expect(second.documents.get(url)?.bytes).toBe(trace.bytes)
  expect(JSON.stringify(second.projection)).not.toContain("traceMemo")

  // Explicit in-memory inputs remain mutable; a stored-reference memo must not attach to them.
  const [raw] = loadStoredRuns(f.content, f.manifest.catalogIds!)
  if (!raw) throw new Error("Missing mutable run fixture")
  const mutable = projectResults([raw], f.manifest.catalogIds!, { currentProbeHash: f.manifest.probeHash }, [])
  const before = publicResults(mutable, new Map()).documents.get(url)
  raw.identity = "unverified"
  const after = publicResults(mutable, new Map()).documents.get(url)
  if (!before || !after) throw new Error("Missing mutable trace fixture")
  expect(after.document).not.toBe(before.document)
  expect(JSON.parse(after.bytes)).toMatchObject({ identity: { recorded: "unverified" } })
})

// Stored suite filenames must identify their actual manifest; valid content under a wrong name is not trustworthy.
test("stored corpus refuses a suite filed under another hash", async () => {
  const f = await fixture()
  mkdirSync(join(f.content, "suites"))
  writeFileSync(join(f.content, "suites", "wrong.json"), JSON.stringify(f.manifest))
  expect(() => loadStoredRuns(f.content, f.manifest.catalogIds!)).toThrow(/suite filename does not match/)
})

// The writer must bind all suite facts to the executable suite; same-hash parser acceptance
// alone cannot detect an altered adapter version supplied by a corrupted receipt.
test.each(["adapter", "catalog", "entry-hash", "term", "lib", "mux", "text-claims", "text-qualification"] as const)(
  "refuses a trusted suite with altered %s before writing",
  async (field) => {
    const f = await fixture()
    const altered = structuredClone(f.manifest)
    if (field === "adapter") altered.adapterVersion = "999.0.0"
    if (field === "catalog") altered.catalogIds = [...altered.catalogIds!].reverse()
    if (field === "entry-hash") altered.catalogEntrySha256![altered.catalogIds![0]!] = "f".repeat(64)
    if (field === "term" || field === "lib" || field === "mux") {
      altered.probes[field] = [...altered.probes[field]].reverse()
    }
    if (field === "text-claims") altered.textClaims = []
    if (field === "text-qualification") altered.textQualification = { version: 1, recipe: "other" }
    await expect(placeCollectedRun(f.source, altered, f.content)).rejects.toThrow(/Suite .* mismatch|textQualification/)
    expect(existsSync(join(f.content, "suites"))).toBe(false)
    expect(existsSync(join(f.content, "probes-libs", "xtermjs-6.0.0-linux-fixture-run.json"))).toBe(false)
  },
)

// Existing library identity validation must reject dirty source provenance at the actual writer;
// term-side dirty-provenance cases do not reach this library-specific refusal.
test.each([true, false])("library source cleanTree=%s", async (cleanTree) => {
  const f = await fixture()
  const identity = f.run.runtimeIdentity
  if (!identity || identity.kind !== "js") throw new Error("Expected JavaScript runtime fixture")
  identity.integrity = {
    kind: "source",
    repository: "https://github.com/example/engine",
    revision: "a".repeat(40),
    treeOid: "b".repeat(40),
    cleanTree,
  }
  f.save()
  if (cleanTree) {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(/runtime-identity-unverified/)
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// The default corpus writer must refuse a detached or default branch before it writes.
// Isolated content-dir tests do not exercise the checkout that owns the default corpus.
test.each(["main", "detached", "task"] as const)("default corpus checks %s checkout", async (branch) => {
  const f = await fixture()
  const repo = join(f.dir, "checkout")
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" })
  git("init", "-q", "-b", "main")
  git("config", "user.email", "fixture@example.invalid")
  git("config", "user.name", "fixture")
  writeFileSync(join(repo, "fixture"), "fixture")
  git("add", "fixture")
  git("commit", "-q", "-m", "fixture")
  if (branch === "detached") git("checkout", "--detach", "-q")
  if (branch === "task") git("checkout", "-q", "-b", "task/fixture")
  const previousGitDir = process.env.GIT_DIR
  const previousGitWorkTree = process.env.GIT_WORK_TREE
  const previousProbeHash = process.env.TERMINFO_PROBE_HASH
  const previousRevision = process.env.TERMINFO_SOURCE_REVISION
  process.env.GIT_DIR = join(repo, ".git")
  process.env.GIT_WORK_TREE = repo
  delete process.env.TERMINFO_PROBE_HASH
  delete process.env.TERMINFO_SOURCE_REVISION
  const output = vi.spyOn(console, "log").mockImplementation(() => {})
  try {
    const expected =
      branch === "main"
        ? /default branch/
        : branch === "detached"
          ? /HEAD is detached/
          : /Current collection requires TERMINFO_/
    await expect(writeCollectedRun(f.run, f.source)).rejects.toThrow(expected)
  } finally {
    output.mockRestore()
    if (previousGitDir === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = previousGitDir
    if (previousGitWorkTree === undefined) delete process.env.GIT_WORK_TREE
    else process.env.GIT_WORK_TREE = previousGitWorkTree
    if (previousProbeHash === undefined) delete process.env.TERMINFO_PROBE_HASH
    else process.env.TERMINFO_PROBE_HASH = previousProbeHash
    if (previousRevision === undefined) delete process.env.TERMINFO_SOURCE_REVISION
    else process.env.TERMINFO_SOURCE_REVISION = previousRevision
  }
})

// Invalid collection or a conflicting suite must not leave a run or artifacts behind.
// Existing parser tests cannot observe placement's ordering and filesystem side effects.
test.each(["malformed", "invalid-utf8", "foreign-suite", "conflicting-suite", "identity"] as const)(
  "refuses %s before placement",
  async (fault) => {
    const f = await fixture()
    if (fault === "malformed") writeFileSync(f.source, "{")
    if (fault === "invalid-utf8") writeFileSync(f.source, Buffer.from([0xff]))
    if (fault === "foreign-suite") {
      f.run.probeHash = "000000000000"
      f.save()
    }
    if (fault === "identity") {
      f.run.identity = "disputed"
      f.save()
    }
    if (fault === "conflicting-suite") {
      mkdirSync(join(f.content, "suites"))
      writeFileSync(join(f.content, "suites", `${f.manifest.probeHash}.json`), "different")
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow()
    expect(existsSync(join(f.content, "probes-libs", "xtermjs-6.0.0-linux-fixture-run.json"))).toBe(false)
    expect(existsSync(join(f.content, "artifacts"))).toBe(false)
  },
)

// Accepted: cited screenshot and text bytes are verified and copied before a run becomes visible.
// Prior tests exercised the standalone artifact helper, so they could miss writer ordering.
// 35009: a missing listed file is refused by its digest, and a decoded-pixel comparison value that names no file
// (pixelsDigest) beside a listed editor frame is not a file reference, so the run still places.
test.each([
  "valid",
  "comparison-digest",
  "missing",
  "wrong-hash",
  "not-png",
  "invalid-utf8",
  "bom-text",
  "conflict",
] as const)("retained artifacts: %s", async (fault) => {
  const f = await fixture()
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
  const text = Buffer.from(
    fault === "invalid-utf8" ? [0xff] : fault === "bom-text" ? [0xef, 0xbb, 0xbf, 0x68] : [0x68, 0x69],
  )
  const pngHash = hash(png)
  const textHash = hash(text)
  f.run.screenshotRefs = [`sha256:${pngHash}`]
  f.run.textSnapshotRefs = [`sha256:${textHash}`]
  if (fault === "comparison-digest") {
    f.run.rawReplies["extensions.osc633-p.callbackResponse"] = JSON.stringify({
      captures: [
        {
          phase: "target",
          observation: {
            frame: { kind: "pixels", ref: `sha256:${pngHash}`, pixelsDigest: `sha256:${"c".repeat(64)}` },
          },
        },
      ],
    })
  }
  f.save()
  mkdirSync(join(f.dir, "artifacts"))
  if (fault !== "missing") {
    writeFileSync(join(f.dir, "artifacts", `${pngHash}.png`), fault === "wrong-hash" ? "wrong" : png)
  }
  if (fault === "not-png") {
    const nonPng = Buffer.from("not png")
    f.run.screenshotRefs = [`sha256:${hash(nonPng)}`]
    writeFileSync(join(f.dir, "artifacts", `${hash(nonPng)}.png`), nonPng)
    f.save()
  }
  writeFileSync(join(f.dir, "artifacts", `${textHash}.txt`), text)
  if (fault === "conflict") {
    mkdirSync(join(f.content, "artifacts"))
    writeFileSync(join(f.content, "artifacts", `${textHash}.txt`), "different")
  }
  if (fault === "valid" || fault === "comparison-digest") {
    const destination = await placeCollectedRun(f.source, f.manifest, f.content)
    expect(existsSync(join(f.content, "artifacts", `${"c".repeat(64)}.png`))).toBe(false)
    expect(readFileSync(join(f.content, "artifacts", `${pngHash}.png`))).toEqual(png)
    expect(readFileSync(join(f.content, "artifacts", `${textHash}.txt`))).toEqual(text)
    expect(readFileSync(destination)).toEqual(readFileSync(f.source))
    expect(await placeCollectedRun(f.source, f.manifest, f.content)).toBe(destination)
  } else {
    const errors = {
      missing: new RegExp(`screenshot sha256:${pngHash}, but .*${pngHash}\\.png does not exist beside the run`),
      "wrong-hash": /hashes to/,
      "not-png": /not a PNG/,
      "invalid-utf8": /not exact UTF-8/,
      "bom-text": /not exact UTF-8/,
      conflict: /different text-snapshot/,
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
    expect(existsSync(join(f.content, "probes-libs", "xtermjs-6.0.0-linux-fixture-run.json"))).toBe(false)
    expect(existsSync(join(f.content, "artifacts", `${pngHash}.png`))).toBe(false)
  }
})

// Accepted: measured identity and clean provenance are factual placement constraints.
// Parser-only cases do not reach the writer's identity/provenance decisions.
test.each([
  "valid",
  "wrong-version",
  "disputed",
  "dirty",
  "missing-receipt",
  "receipt-hash",
  "uncited-receipt",
] as const)("terminal identity and receipt: %s", async (fault) => {
  const f = await fixture()
  const subject = {
    kind: "term" as const,
    id: "kitty",
    version: "0.46.2",
    os: "macos",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  const draft = initializeRunDraft({
    runId: "term-run",
    sourceRevision: "a".repeat(40),
    manifest: f.manifest,
    source: { kind: "live" },
    intendedSubject: subject,
  })
  Object.assign(draft, {
    subject,
    identity: fault === "disputed" ? "disputed" : "verified",
    measuredAt: "2026-10-21T05:00:00.000Z",
    origin: { kind: "collector" },
    rawReplies: {
      "device.primary-da": "\u001b[?62;52;c",
      "collector.xtversion": `\u001bP>|kitty(${fault === "wrong-version" ? "9.0" : "0.46.2"})\u001b\\\u001b[?62;52;c`,
    },
  })
  const run = finalizeCollectedDraft(draft as CapturedRunDraft)
  if (fault === "dirty") {
    // The current mux specimen retains the measured native outer terminal provenance.
    const specimen = muxSpecimen()
    run.provenance = specimen.outerApp.provenance
    run.provenance!.runtime.sourceRevision = "a".repeat(40)
    run.provenance!.runtime.suiteHash = f.manifest.probeHash
    run.provenance!.runtime.cleanTree = false
    run.provenance!.executable.version = "kitty 0.46.2"
  }
  if (fault === "missing-receipt" || fault === "receipt-hash") {
    run.rawReplies["collector.disposableOwnership"] = JSON.stringify({
      kind: "linux-xvfb-container",
      receiptSha256: "a".repeat(64),
    })
    if (fault === "receipt-hash") writeFileSync(join(f.dir, "host-measured.json"), "{}")
  }
  if (fault === "uncited-receipt") {
    run.rawReplies["collector.disposableOwnership"] = JSON.stringify({ kind: "linux-xvfb-container" })
  }
  writeFileSync(f.source, JSON.stringify(run))
  if (fault === "valid") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    const errors = {
      "wrong-version": /identity-replies-mismatch/,
      disputed: /identity-disputed/,
      dirty: /native-provenance-dirty/,
      "missing-receipt": /does not exist beside the run/,
      "receipt-hash": /hashes to/,
      "uncited-receipt": /no sha256 receiptSha256/,
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted: Linux completion must bind the final run, host, container, capture and HTTP bytes.
// Parser coverage alone cannot detect missing or changed files beside the source run.
test.each([
  "valid",
  "alacritty-clean",
  "alacritty-dirty",
  "placeholder-receipt",
  "wrong-target",
  "missing-completion",
  "malformed-completion",
  "wrong-run",
  "changed-final",
  "changed-host",
  "missing-container",
  "changed-container",
  "missing-capture",
  "changed-capture",
  "missing-http",
  "changed-http",
] as const)("Linux completion custody: %s", async (fault) => {
  const f = await fixture()
  const base = join(import.meta.dirname, "../test-fixtures")
  const specimen = muxSpecimen()
  const alacritty = fault === "alacritty-clean" || fault === "alacritty-dirty"
  const subject = alacritty
    ? { ...specimen.outerApp.subject, id: "alacritty", version: "0.17.0" }
    : specimen.outerApp.subject
  const draft = initializeRunDraft({
    runId: "linux-run",
    sourceRevision: specimen.sourceRevision,
    manifest: f.manifest,
    source: { kind: "live" },
    intendedSubject: subject,
  })
  specimen.outerApp.provenance.runtime.suiteHash = f.manifest.probeHash
  if (alacritty) {
    specimen.outerApp.provenance.runtime.cleanTree = fault === "alacritty-clean"
    specimen.outerApp.provenance.executable.version = "alacritty 0.17.0"
  }
  const originalHost = readFileSync(join(base, "receipts/dfd4cd08416fb5f3be3eaeed5acce782.json"))
  const hostDocument = parseJsonStrict("host fixture", originalHost.toString("utf8"))
  if (!record(hostDocument) || !record(hostDocument.runtime) || !record(hostDocument.declaredTarget)) {
    throw new Error("Invalid host fixture")
  }
  if (fault === "placeholder-receipt") hostDocument.runtime.imageId = `sha256:${"0".repeat(64)}`
  if (fault === "wrong-target") hostDocument.declaredTarget.id = "wezterm"
  if (alacritty) {
    hostDocument.declaredTarget.id = "alacritty"
    hostDocument.declaredTarget.version = "0.17.0"
  }
  const host =
    fault === "placeholder-receipt" || fault === "wrong-target" || alacritty
      ? Buffer.from(JSON.stringify(hostDocument))
      : originalHost
  const citation = { kind: "linux-xvfb-container", receiptSha256: hash(host) }
  writeFileSync(join(f.dir, "host-measured.json"), host)
  const capture = Buffer.from("retained original capture")
  const captureHash = hash(capture)
  Object.assign(draft, {
    subject,
    identity: "verified",
    measuredAt: specimen.measuredAt,
    origin: { kind: "collector" },
    provenance: specimen.outerApp.provenance,
    rawReplies: {
      "device.primary-da": alacritty ? "\u001b[?6c" : specimen.outerApp.rawReplies["device.primary-da"],
      "collector.xtversion": alacritty ? "\u001b[?6c" : specimen.outerApp.rawReplies["collector.xtversion"],
      "collector.disposableOwnership": JSON.stringify(citation),
      "collector.httpResponseSha256": captureHash,
    },
  })
  const run = finalizeCollectedDraft(draft as CapturedRunDraft)
  const bytes = Buffer.from(JSON.stringify(run))
  writeFileSync(f.source, bytes)
  const container = Buffer.from(JSON.stringify({ probeRun: { runId: run.runId, sha256: captureHash } }))
  writeFileSync(join(f.dir, "container-receipt.json"), container)
  writeFileSync(join(f.dir, "v3-capture.json"), capture)
  mkdirSync(join(f.dir, "http-responses"))
  writeFileSync(join(f.dir, "http-responses", captureHash), capture)
  const completion = {
    probeRun: { runId: run.runId, sha256: hash(bytes) },
    receiptInputs: { hostSha256: hash(host), containerSha256: hash(container) },
  }
  const receipt = join(f.dir, "run-receipt.json")
  writeFileSync(receipt, JSON.stringify(completion))
  if (fault === "missing-completion") rmSync(receipt)
  if (fault === "malformed-completion") writeFileSync(receipt, "{broken")
  if (fault === "wrong-run") {
    completion.probeRun.runId = "different-run"
    writeFileSync(receipt, JSON.stringify(completion))
  }
  if (fault === "changed-final") {
    completion.probeRun.sha256 = "0".repeat(64)
    writeFileSync(receipt, JSON.stringify(completion))
  }
  if (fault === "changed-host") {
    completion.receiptInputs.hostSha256 = "0".repeat(64)
    writeFileSync(receipt, JSON.stringify(completion))
  }
  if (fault === "missing-container") rmSync(join(f.dir, "container-receipt.json"))
  if (fault === "changed-container") writeFileSync(join(f.dir, "container-receipt.json"), "{}")
  if (fault === "missing-capture") rmSync(join(f.dir, "v3-capture.json"))
  if (fault === "changed-capture") writeFileSync(join(f.dir, "v3-capture.json"), "changed")
  if (fault === "missing-http") rmSync(join(f.dir, "http-responses", captureHash))
  if (fault === "changed-http") writeFileSync(join(f.dir, "http-responses", captureHash), "changed")
  if (fault === "valid" || fault === "alacritty-clean") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(bytes)
  } else {
    if (fault === "missing-completion") {
      await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(/remain private until Phase 3/)
    }
    const errors = {
      "placeholder-receipt": /imageId is a placeholder/,
      "alacritty-dirty": /identity-replies-mismatch/,
      "wrong-target": /receipt declares target/,
      "missing-completion": /missing run-receipt/,
      "malformed-completion": /Cannot read Linux completion receipt/,
      "wrong-run": /does not bind probeRun/,
      "changed-final": /does not bind probeRun/,
      "changed-host": /does not bind receiptInputs.hostSha256/,
      "missing-container": /original custody inputs/,
      "changed-container": /original custody inputs/,
      "missing-capture": /original custody inputs/,
      "changed-capture": /original capture bytes/,
      "missing-http": /retained HTTP bytes/,
      "changed-http": /retained HTTP bytes/,
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted: mux placement requires an identified outer app and attached custody, not just mux replies.
// The old assessor-only cases cannot prove the actual writer refuses before writing.
test.each(["missing-outer", "wrong-outer", "missing-attachment", "invalid-attachment"] as const)(
  "mux custody: %s",
  async (fault) => {
    const f = await fixture()
    const subject = {
      kind: "mux" as const,
      id: "tmux",
      version: "3.6",
      os: "macos",
      osVersion: null,
      outerTerminal: "kitty",
      mux: "tmux",
      config: null,
      permissions: null,
    }
    const draft = initializeRunDraft({
      runId: "mux-run",
      sourceRevision: "a".repeat(40),
      manifest: f.manifest,
      source: { kind: "live" },
      intendedSubject: subject,
    })
    const kitty = {
      kind: "term" as const,
      id: "kitty",
      version: "0.46.2",
      os: "macos",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    Object.assign(draft, {
      subject,
      identity: "verified",
      measuredAt: "2026-10-21T05:00:00.000Z",
      origin: { kind: "collector" },
      rawReplies: {
        "device.primary-da": "\u001b[?1;2;4c",
        "collector.xtversion": "\u001bP>|tmux 3.6\u001b\\\u001b[?1;2;4c",
        ...(fault === "invalid-attachment"
          ? { "collector.terminalOwnership": JSON.stringify({ muxAttachment: {} }) }
          : {}),
      },
    })
    if (fault !== "missing-outer") {
      draft.outerApp = {
        subject: kitty,
        rawReplies: {
          "device.primary-da": "\u001b[?62;52;c",
          "collector.xtversion": `\u001bP>|kitty(${fault === "wrong-outer" ? "9.0" : "0.46.2"})\u001b\\\u001b[?62;52;c`,
        },
      }
    }
    writeFileSync(f.source, JSON.stringify(finalizeCollectedDraft(draft as CapturedRunDraft)))
    const errors = {
      "missing-outer": /outer-app-proof-missing/,
      "wrong-outer": /outer-app-identity-mismatch/,
      "missing-attachment": /mux-attachment-missing/,
      "invalid-attachment": /mux-attachment-invalid/,
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  },
)

// Accepted: a mux attachment must join the retained outer launch to this run and executable.
// Missing-proof tests do not distinguish a valid join from a writer that accepts any attachment.
// The parser's admitted Screen binary line includes a build date; placement joins its proved
// version to the normalized subject. The tmux journey alone cannot expose that representation gap.
test.each([
  ["tmux", "valid"],
  ["tmux", "home-relative"],
  ["tmux", "wrong-capture"],
  ["tmux", "wrong-owner"],
  ["screen", "valid"],
  ["screen", "wrong-version"],
  ["screen", "missing-outer-launch"],
] as const)("Darwin %s attachment join: %s", async (mux, fault) => {
  const f = await fixture()
  const launchRunId = "12".repeat(16)
  // A real macOS record can name the person's own install; the collector must retain it home-relative so the
  // committed content/ tree publishes no account, while the placement custody join still proves the same owner.
  const homeOwner = fault === "home-relative"
  const executablePath = homeOwner
    ? "/Users/alice/Applications/kitty.app/Contents/MacOS/kitty"
    : "/Applications/kitty.app/Contents/MacOS/kitty"
  const bootId = "A1B2C3D4-1111-2222-3333-444455556666"
  const outerTerminal = { pid: 55770, startedAtEpochSeconds: 1792678806 }
  const digest = (s: string) => hash(Buffer.from(s))
  const launch = serializeOuterLaunchRecord({
    launchRunId,
    executablePath,
    outerTerminal,
    bootId,
    marker: {
      flag: "--config",
      value: homeOwner ? `/Users/alice/Library/kitty-${launchRunId}.conf` : `/tmp/kitty-${launchRunId}.conf`,
    },
    identityFile: {
      path: homeOwner ? "/Users/alice/Library/run/owner-tty.txt" : "/tmp/run/owner-tty.txt",
      sha256: digest("owner tty"),
    },
    runFileSha256: digest("run config"),
    autoUpdate: {
      key: "SUEnableAutomaticChecks",
      value: "0",
      plistPath: homeOwner ? "/Users/alice/Library/Preferences/kitty.plist" : "/tmp/run/preferences.plist",
      plistSha256: digest("preferences"),
    },
  })
  const hop = (
    pid: number,
    ppid: number,
    uid: number,
    startedAtEpochSeconds: number,
    path: string,
    ttyRdev: number | null,
  ) => ({ pid, ppid, uid, startedAtEpochSeconds, executablePath: path, ttyRdev })
  const attachment = {
    platform: "darwin",
    mux,
    bootId,
    receiptSha256: digest(launch),
    launchRunId,
    captureRunId: fault === "wrong-capture" ? "34".repeat(16) : "56".repeat(16),
    preflightCollector: { pid: 95, startedAtEpochSeconds: 1792678700 },
    outerShell: { pid: 55772, startedAtEpochSeconds: 1792678807, ttyRdev: 268435456 },
    outerTerminal,
    collector: { pid: 55803, startedAtEpochSeconds: 1792678808, ttyRdev: 268435459 },
    attachedClient: { pid: 55802, startedAtEpochSeconds: 1792678808, ttyRdev: 268435456 },
    chain: [
      hop(55803, 55800, 501, 1792678808, "/Users/alice/.bun/bin/bun", 268435459),
      hop(55800, 55772, 501, 1792678808, "/usr/local/bin/tmux", 268435456),
      hop(55772, 55771, 501, 1792678807, "/bin/bash", 268435456),
      hop(55771, 55770, 0, 1792678807, "/usr/bin/login", 268435456),
      hop(55770, 55757, 501, 1792678806, executablePath, null),
    ],
    executable: { path: "/usr/local/bin/tmux", sha256: digest("tmux"), version: "3.6" },
    config: { path: "/tmp/run/tmux.conf", sha256: digest("") },
    socketPath: "/tmp/run/mux.sock",
    session: "owned",
  }
  if (mux === "screen") {
    const kernelHop = (pid: number, ppid: number, uid: number, path: string, tty: number | null, kernel = path) => ({
      ...hop(pid, ppid, uid, 1792678808, path, tty),
      kernelExecutable: kernel,
      kernelExecutableReader: "proc_pidpath" as const,
      kernelExecutableError: null,
      kernelExecutableAttempts: [{ reader: "proc_pidpath", result: kernel.length, error: null }],
    })
    Object.assign(attachment, {
      outerShell: { pid: 55772, startedAtEpochSeconds: 1792678808, ttyRdev: 268435456 },
      outerTerminal: { pid: 55770, startedAtEpochSeconds: 1792678808 },
      attachedClient: { pid: 55802, startedAtEpochSeconds: 1792678808, ttyRdev: 268435456 },
      chain: [
        kernelHop(55803, 55804, 501, "/Users/alice/.bun/bin/bun", 268435459),
        kernelHop(55804, 55800, 0, "login", 268435459, "/usr/bin/login"),
        kernelHop(55800, 55802, 501, "/usr/bin/SCREEN", null, "/usr/bin/screen"),
        kernelHop(55802, 55772, 501, "/usr/bin/screen", 268435456),
        kernelHop(55772, 55771, 501, "/bin/bash", 268435456),
        kernelHop(55771, 55770, 0, "/usr/bin/login", 268435456),
        kernelHop(55770, 55757, 501, executablePath, null),
      ],
      executable: {
        path: "/usr/bin/screen",
        sha256: digest("screen"),
        version: "Screen version 4.00.03 (FAU) 23-Oct-06",
      },
    })
  }
  const subject = {
    kind: "mux" as const,
    id: mux,
    version: mux === "screen" ? (fault === "wrong-version" ? "4.00.04" : "4.00.03") : "3.6",
    os: "macos",
    osVersion: null,
    outerTerminal: "kitty",
    mux,
    config: attachment.config.path,
    permissions: null,
  }
  const kitty = {
    kind: "term" as const,
    id: "kitty",
    version: "0.46.2",
    os: "macos",
    osVersion: null,
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  const draft = initializeRunDraft({
    runId: "56".repeat(16),
    sourceRevision: "a".repeat(40),
    manifest: f.manifest,
    source: { kind: "live" },
    intendedSubject: subject,
  })
  Object.assign(draft, {
    subject,
    identity: "verified",
    measuredAt: "2026-10-21T05:00:00.000Z",
    origin: { kind: "collector" },
    rawReplies: {
      "device.primary-da": "\u001b[?1;2;4c",
      "collector.xtversion": "\u001bP>|tmux 3.6\u001b\\\u001b[?1;2;4c",
      "collector.terminalOwnership": JSON.stringify({ muxAttachment: attachment }),
    },
    outerApp: {
      subject: kitty,
      rawReplies: {
        "device.primary-da": "\u001b[?62;52;c",
        "collector.xtversion": "\u001bP>|kitty(0.46.2)\u001b\\\u001b[?62;52;c",
        "collector.outerLaunch": fault === "wrong-owner" ? `${launch} ` : launch,
      },
    },
  })
  if (mux === "screen") {
    const screenDraft = draft as CapturedRunDraft
    screenDraft.rawReplies["device.primary-da"] = "\u001b[?1;2c"
    screenDraft.rawReplies["collector.xtversion"] = "\u001b[?1;2c"
    screenDraft.rawReplies["collector.da2"] =
      `\u001b[>83;${fault === "wrong-version" ? "40004" : "40003"};0c\u001b[?1;2c`
    const screenLaunch = serializeOuterLaunchRecord({
      ...parseOuterLaunchRecord(launch),
      outerTerminal: attachment.outerTerminal,
    })
    attachment.receiptSha256 = digest(screenLaunch)
    screenDraft.rawReplies["collector.terminalOwnership"] = JSON.stringify({ muxAttachment: attachment })
    if (fault === "missing-outer-launch") delete screenDraft.outerApp!.rawReplies["collector.outerLaunch"]
    else screenDraft.outerApp!.rawReplies["collector.outerLaunch"] = screenLaunch
  }
  writeFileSync(f.source, JSON.stringify(finalizeCollectedDraft(draft as CapturedRunDraft)))
  if (fault === "valid" || fault === "home-relative") {
    const placed = readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))
    expect(placed).toEqual(readFileSync(f.source))
    if (homeOwner) {
      // Retained as `~`, so the committed record names no account and the same text joins the custody proof.
      expect(placed.toString("utf8")).not.toMatch(/\/Users\/alice/)
      expect(placed.toString("utf8")).toContain("~/Applications/kitty.app/Contents/MacOS/kitty")
    }
  } else {
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
      fault === "missing-outer-launch"
        ? /has no collector\.outerLaunch reply/
        : /mux-attachment-invalid|Darwin mux receipt refused/,
    )
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted: filenames must come from safe subject/run components and only current records are placed.
// Parser tests cannot observe the writer's destination check and no-write guarantee.
test.each(["unsafe-run-id", "unsafe-version", "old-schema"] as const)("refuses %s", async (fault) => {
  const f = await fixture()
  if (fault === "unsafe-run-id") f.run.runId = "../escape"
  if (fault === "unsafe-version") {
    f.run.subject.version = "../escape"
    if (!f.run.runtimeIdentity) throw new Error("missing runtime fixture")
    f.run.runtimeIdentity.engineVersion = "../escape"
  }
  if (fault === "old-schema") Object.assign(f.run, { schemaVersion: 3 })
  f.save()
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
    fault === "old-schema" ? /schema-4/ : /unsafe collected|intendedSubject/,
  )
  expect(existsSync(join(f.content, "suites"))).toBe(false)
})

const hostedMacApps = [
  {
    id: "cmux",
    version: "0.65.2",
    path: "/Applications/cmux.app/Contents/MacOS/cmux",
    engine: "ghostty 1.3.2-HEAD-+cb1ef70",
  },
  {
    id: "cursor",
    version: "3.25.9",
    path: "/Applications/Cursor.app/Contents/MacOS/Cursor",
    engine: "xterm.js 6.1.0-beta.304",
  },
  {
    id: "com.microsoft.VSCode",
    version: "1.142.0",
    path: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
    engine: "xterm.js 6.1.0-beta.304",
  },
] as const

const hostedMacFaults = [
  "valid",
  "darwin",
  "no-receipt",
  "shared",
  "wrong-hash",
  "copied-launch",
  "wrong-version",
  "missing-da",
  "other-app",
  "unknown-app",
  "runner-os",
] as const

// Accepted: embedded-engine replies require the cited hosted Mac launch, matching app and version.
// Existing app path parser tests cannot witness placement's join with run and receipt.
// One case per app and fault: eleven placements in one test took up to 4.9s of the 5s default test timeout.
test.each(hostedMacApps.flatMap((app) => hostedMacFaults.map((fault) => ({ app, id: app.id, fault }))))(
  "hosted Mac $id binds launch, target, runner and exact version: $fault",
  async ({ app, fault }) => {
    const f = await fixture()
    const digest = (s: string) => hash(Buffer.from(s))
    const subject = {
      kind: "term" as const,
      id: app.id,
      version: app.version,
      os: fault === "darwin" ? "Darwin" : "macos",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    const launch = {
      bundlePath: app.path.slice(0, app.path.indexOf("/Contents/")),
      cfBundleShortVersionString: app.version,
      cfBundleVersion: "1",
      executablePath:
        fault === "other-app"
          ? app.id === "cursor"
            ? hostedMacApps[2].path
            : hostedMacApps[1].path
          : fault === "unknown-app"
            ? "/Applications/Unknown.app/Contents/MacOS/unknown"
            : app.path,
      executableSha256: "a1".repeat(32),
      sourceArtifact: { path: "/tmp/installer.zip", sha256: "b2".repeat(32) },
    }
    const sample = {
      machineIdSha256: digest("mac-machine"),
      productUuidSha256: digest("mac-image"),
      bootIdSha256: digest("mac-boot"),
    }
    const host = {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: digest("mac-run").slice(0, 32),
      collectedAt: "2026-10-07T06:00:00Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "collect",
        workflowRef: "collect.yml@main",
        githubRunId: "37583024982",
        githubRunAttempt: "1",
        job: "collect",
        jobId: "27833",
      },
      runner: {
        environment: "github-hosted",
        name: "runner-27833",
        os: fault === "runner-os" ? "Linux" : "macOS",
        arch: "ARM64",
        imageOS: "fixture",
        imageVersion: "1",
        trackingId: digest("27833"),
      },
      vm: { identityAtJobStart: sample, identityAtCollection: sample },
      appLaunch: launch,
    }
    const hostBytes = JSON.stringify(host)
    writeFileSync(join(f.dir, "host-measured.json"), hostBytes)
    const citation = JSON.stringify({
      kind: host.kind,
      receiptSha256: fault === "wrong-hash" ? "c3".repeat(32) : digest(hostBytes),
    })
    const draft = initializeRunDraft({
      runId: "mac-run",
      sourceRevision: "a".repeat(40),
      manifest: f.manifest,
      source: { kind: "live" },
      intendedSubject: subject,
    })
    Object.assign(draft, {
      subject: { ...subject, version: fault === "wrong-version" ? "9.9.9" : app.version },
      identity: "verified",
      measuredAt: "2026-10-21T05:00:00.000Z",
      origin: {
        kind: "collector",
        appLaunch: fault === "copied-launch" ? { ...launch, executableSha256: "d4".repeat(32) } : launch,
      },
      rawReplies: {
        "device.primary-da": fault === "missing-da" ? "" : "\u001b[?1;2c",
        "collector.xtversion": `\u001bP>|${app.engine}\u001b\\${fault === "missing-da" ? "" : "\u001b[?1;2c"}`,
        ...(fault === "no-receipt"
          ? {}
          : { "collector.disposableOwnership": fault === "shared" ? JSON.stringify({ kind: "shared" }) : citation }),
      },
    })
    writeFileSync(f.source, JSON.stringify(finalizeCollectedDraft(draft as CapturedRunDraft)))
    if (fault === "valid" || fault === "darwin") {
      expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
    } else {
      const errors = {
        "no-receipt": /requires a cited github-hosted-runner/,
        shared: /requires a cited github-hosted-runner/,
        "wrong-hash": /hashes to/,
        "copied-launch": /origin.appLaunch.executableSha256 differs/,
        "wrong-version": /identity-replies-mismatch/,
        "missing-da": /identity-replies-mismatch/,
        "other-app": /identifies.*not requested/,
        "unknown-app": /executable/,
        "runner-os": /Darwin runner/,
      }
      await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
      expect(existsSync(join(f.content, "suites"))).toBe(false)
    }
  },
)

// Accepted: Linux mux custody joins attachment, retained clipboard receipt, outer preflight and provenance.
// Darwin join and the clipboard adapter's own tests cannot exercise this writer's Linux joins.
// Zellij reports no release version, so its identity rests on the attachment receipt's executable: the declared
// version must equal it (#38759), where tmux's rests on its own XTVERSION.
test.each([
  ["tmux", "valid"],
  ["tmux", "clipboard-hash"],
  ["tmux", "preflight"],
  ["tmux", "config"],
  ["herdr", "valid"],
  ["herdr", "version"],
  ["zellij", "valid"],
  ["zellij", "version"],
] as const)("Linux %s mux custody join: %s", async (mux, fault) => {
  const f = await fixture()
  const base = join(import.meta.dirname, "../test-fixtures")
  const specimen = muxSpecimen(mux)
  const draft = initializeRunDraft({
    runId: specimen.runId,
    sourceRevision: specimen.sourceRevision,
    manifest: f.manifest,
    source: { kind: "live" },
    intendedSubject: specimen.subject,
  })
  const outer = structuredClone(specimen.outerApp)
  outer.provenance.runtime.suiteHash = f.manifest.probeHash
  const replies: Record<string, string> = {}
  for (const key of [
    "device.primary-da",
    "device.secondary-da",
    "collector.xtversion",
    "collector.terminalOwnership",
    "collector.clipboardFixture",
  ]) {
    const value = specimen.rawReplies[key]
    if (value === undefined) throw new Error(`Mux specimen is missing ${key}`)
    replies[key] = value
  }
  const clipboard = parseJsonStrict("clipboard fixture", replies["collector.clipboardFixture"]!)
  if (!record(clipboard)) throw new Error("Invalid clipboard fixture")
  if (fault === "clipboard-hash") clipboard.receiptSha256 = "0".repeat(64)
  if (fault === "preflight") outer.rawReplies["collector.preflightIdentity"] = JSON.stringify({ pid: 1 })
  if (fault === "config") outer.provenance.fixture.config = "different"
  replies["collector.clipboardFixture"] = JSON.stringify(clipboard)
  const host = Buffer.from("{}")
  replies["collector.disposableOwnership"] = JSON.stringify({ kind: "shared" })
  writeFileSync(join(f.dir, "host-measured.json"), host)
  const capture = Buffer.from("retained original mux capture")
  const captureHash = hash(capture)
  replies["collector.httpResponseSha256"] = captureHash
  Object.assign(draft, {
    subject: fault === "version" ? { ...specimen.subject, version: "0.47.0" } : specimen.subject,
    outerApp: outer,
    identity: specimen.identity,
    measuredAt: specimen.measuredAt,
    origin: specimen.origin,
    rawReplies: replies,
  })
  const run = finalizeCollectedDraft(draft as CapturedRunDraft)
  const bytes = Buffer.from(JSON.stringify(run))
  writeFileSync(f.source, bytes)
  const container = Buffer.from(JSON.stringify({ probeRun: { runId: run.runId, sha256: captureHash } }))
  writeFileSync(join(f.dir, "container-receipt.json"), container)
  writeFileSync(join(f.dir, "v3-capture.json"), capture)
  mkdirSync(join(f.dir, "http-responses"))
  writeFileSync(join(f.dir, "http-responses", captureHash), capture)
  writeFileSync(
    join(f.dir, "run-receipt.json"),
    JSON.stringify({
      probeRun: { runId: run.runId, sha256: hash(bytes) },
      receiptInputs: { hostSha256: hash(host), containerSha256: hash(container) },
    }),
  )
  if (fault === "valid") expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(bytes)
  else {
    const refusal = fault === "version" ? /identity-replies-mismatch/ : /mux-attachment-invalid/
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(refusal)
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted: shared Mac Warp/iTerm captures may use measured protocol identity without a receipt,
// but an absent or wrong version cannot identify them. Hosted-app tests require different evidence.
test.each([
  {
    id: "warp",
    version: "v0.2026.10.14.08.27.stable_01",
    da1: "\u001b[?62c",
    reply: "Warp(v0.2026.10.14.08.27.stable_01)",
  },
  { id: "iterm2", version: "3.6.11", da1: "\u001b[?64;1;2c", reply: "iTerm2 3.6.11" },
] as const)("shared $id requires its own measured version", async (app) => {
  for (const fault of ["absent", "shared", "wrong-version", "unknown-id"] as const) {
    const f = await fixture()
    const subject = {
      kind: "term" as const,
      id: fault === "unknown-id" ? "unknown-host" : app.id,
      version: fault === "wrong-version" ? "9.9.9" : app.version,
      os: "macos",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    const draft = initializeRunDraft({
      runId: "shared-run",
      sourceRevision: "a".repeat(40),
      manifest: f.manifest,
      source: { kind: "live" },
      intendedSubject: subject,
    })
    Object.assign(draft, {
      subject,
      identity: "verified",
      measuredAt: "2026-10-21T05:00:00.000Z",
      origin: { kind: "collector" },
      rawReplies: {
        "device.primary-da": app.da1,
        "collector.xtversion": `\u001bP>|${app.reply}\u001b\\${app.da1}`,
        ...(fault === "shared" ? { "collector.disposableOwnership": JSON.stringify({ kind: "shared" }) } : {}),
      },
    })
    writeFileSync(f.source, JSON.stringify(finalizeCollectedDraft(draft as CapturedRunDraft)))
    if (fault === "absent" || fault === "shared") {
      expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
    } else {
      await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
        fault === "unknown-id" ? /identity-no-profile/ : /identity-replies-mismatch/,
      )
      expect(existsSync(join(f.content, "suites"))).toBe(false)
    }
  }
})

// #34617 (@cto 34617-current-rule-contract-go-1347): a stored run's trace states that, at trace build, its
// retained identity evidence matched this build's identity rule, and the panel reads that object back through
// the real serialize -> readCellTrace -> describeTracePanes path. Pure reader tests cannot prove the producer
// gives it only to stored runs, so this goes through the stored-run loader and the public documents.
function storedTracePanes(f: Awaited<ReturnType<typeof fixture>>, workingRuns: ReturnType<typeof parseRun>[] = []) {
  writeFileSync(join(f.content, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
  const projection = loadSelectedResults(f.content, f.manifest.probeHash, { workingRuns })
  const published = publicResults(projection, new Map())
  const entry = [...published.documents].find(([, value]) => "featureResults" in value.document)
  if (!entry) throw new Error("Missing stored trace fixture")
  const [, { bytes, document }] = entry
  if (!("featureResults" in document)) throw new Error("Missing stored trace cells")
  const [featureId] = Object.keys(document.featureResults)
  if (!featureId) throw new Error("Missing stored trace cell")
  const sha = hash(new TextEncoder().encode(bytes))
  const expectation = {
    schemaVersion: 4,
    runId: f.run.runId,
    runSha256: document.runSha256,
    featureId,
    expectedSha256: sha,
    actualSha256: sha,
  }
  const loaded = readCellTrace(JSON.parse(bytes), expectation)
  return { projection, document, bytes, expectation, loaded, panes: describeTracePanes(loaded) }
}

test("a stored run's trace names this build's identity-rule match; a working run of the same bytes gets none", async () => {
  const f = await fixture(undefined, { decided: true })
  await placeCollectedRun(f.source, f.manifest, f.content)
  const working = parseRun(
    f.source,
    readFileSync(f.source, "utf8"),
    f.manifest.catalogIds!,
    new Map([[f.manifest.probeHash, f.manifest]]),
  )
  const { projection, document, loaded, panes } = storedTracePanes(f, [working])
  const revision = identityRuleRevision()
  expect(revision).toMatch(/^[0-9a-f]{12}$/)
  expect(document.identity).toEqual({
    recorded: "verified",
    currentRuleCheck: { checkedAt: "build", rule: "runtime-identity", ruleRevision: revision },
  })
  expect(loaded.identity.currentRuleCheck).toEqual(document.identity.currentRuleCheck)
  expect(panes.tested.identityLine).toBe(
    `At trace build, retained identity evidence matched the runtime-identity identity rule (rule revision ${revision}).`,
  )
  expect(panes.tested.text).toContain(panes.tested.identityLine)
  expect(panes.tested.text).not.toMatch(/admission|in run file/i)

  // The working original of the very same run never carries the claim and never reuses the stored memo.
  const [workingOriginal] = Object.values(projection.workingOriginals).flat()
  if (!workingOriginal) throw new Error("Missing working original")
  expect(workingOriginal.identityRuleCheck).toBeUndefined()
  const workingTrace = currentTrace(workingOriginal)
  expect(workingTrace?.document.identity).toEqual({ recorded: "verified" })
  const stored = Object.values(projection.versions).flat()[0]
  expect(stored?.identityRuleCheck?.ruleRevision).toBe(revision)
  expect(workingOriginal.traceMemo).not.toBe(stored?.traceMemo)
  expect(currentTrace(stored!)?.document.identity.currentRuleCheck?.ruleRevision).toBe(revision)

  // The public version metadata never repeats the claim outside the trace document.
  const publicVersion = Object.values(publicResults(projection, new Map()).projection.versions).flat()[0]
  expect(publicVersion?.runId).toBe(f.run.runId)
  expect(publicVersion).not.toHaveProperty("identityRuleCheck")
})

test("a disputed stored run gets no identity-rule object and no panel line, and its selection is unchanged", async () => {
  const verified = await fixture(undefined, { decided: true })
  await placeCollectedRun(verified.source, verified.manifest, verified.content)
  const before = storedTracePanes(verified)

  const f = await fixture(undefined, { decided: true })
  const destination = await placeCollectedRun(f.source, f.manifest, f.content)
  const stored = JSON.parse(readFileSync(destination, "utf8")) as Record<string, unknown>
  writeFileSync(destination, JSON.stringify({ ...stored, identity: "disputed" }))
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const { projection, document, panes } = storedTracePanes(f)
  expect(errors.mock.calls.flat().join("\n")).toContain("current identity rule refused (identity-disputed)")
  errors.mockRestore()
  expect(document.identity).toEqual({ recorded: "disputed" })
  expect(panes.tested.identityLine).toBeUndefined()
  expect(panes.tested.text).not.toMatch(/identity/i)
  const contributing = (p: typeof projection) =>
    Object.values(p.contexts).flatMap((context) => context.contributingRunIds)
  expect(contributing(projection)).toEqual(contributing(before.projection))
})

test.each([
  ["a wrong checkedAt", { checkedAt: "admission" }],
  ["an empty rule", { rule: "" }],
  ["a revision that is not 12 hex", { ruleRevision: "abc" }],
  ["a missing revision", { ruleRevision: undefined }],
  ["a non-string XTVERSION", { xtversion: 7 }],
  ["a receipt without its version", { receipt: {} }],
  ["an unknown key", { verifiedAt: "admission" }],
])("a trace whose identity-rule object has %s is the existing structure error, never a claim", async (_name, patch) => {
  const f = await fixture(undefined, { decided: true })
  await placeCollectedRun(f.source, f.manifest, f.content)
  const { bytes, expectation } = storedTracePanes(f)
  const parsed = JSON.parse(bytes) as { identity: { currentRuleCheck?: unknown } }
  parsed.identity.currentRuleCheck = JSON.parse(
    JSON.stringify({ ...(parsed.identity.currentRuleCheck as object), ...patch }),
  )
  expect(() => readCellTrace(parsed, expectation)).toThrow(
    "Trace document identity or structure does not match this result",
  )
  delete parsed.identity.currentRuleCheck
  expect(describeTracePanes(readCellTrace(parsed, expectation)).tested.identityLine).toBeUndefined()
})

test("the rule revision covers every identity-rule source and is deterministic for unchanged bytes", () => {
  // The closure @cto named: the rule table and helpers, the Linux version tokens and the Windows comm base.
  expect(IDENTITY_RULE_SOURCES).toEqual([
    "admin/corpus-placement.ts",
    "terminfo.dev/src/identity-guard.ts",
    "run-parser/src/index.ts",
    "terminfo.dev/src/windows-process-ancestry.ts",
  ])
  const packagesDir = join(import.meta.dirname, "../packages")
  const copy = mkdtempSync(join(tmpdir(), "terminfo-rule-revision-"))
  dirs.push(copy)
  for (const relative of IDENTITY_RULE_SOURCES) {
    mkdirSync(dirname(join(copy, relative)), { recursive: true })
    copyFileSync(join(packagesDir, relative), join(copy, relative))
  }
  const revision = identityRuleSourceRevision(copy)
  expect(revision).toBe(identityRuleRevision())
  expect(identityRuleSourceRevision(copy)).toBe(revision)
  for (const relative of IDENTITY_RULE_SOURCES) {
    const original = readFileSync(join(copy, relative))
    writeFileSync(join(copy, relative), Buffer.concat([original, Buffer.from("\n")]))
    expect(identityRuleSourceRevision(copy), relative).not.toBe(revision)
    writeFileSync(join(copy, relative), original)
  }
  expect(identityRuleSourceRevision(copy)).toBe(revision)
})

// #34885 (@cpo/term 07:02 rebuild): the wezterm/macos context of run 44267909484 carried 71 rows with
// harnessOutcome capture-refused ("this run refused capture geometry ... osascript") and 162 screenshots
// against 1,481-2,319 for every other context in the same run, yet its selection covered the suite. It was
// placed as a complete reading, took the primary from a complete run, and reopened 83 decided cells.
test("refuses a record carrying rows that refused capture geometry", async () => {
  const f = await fixture()
  const results = f.run.results ?? []
  for (const result of results.slice(0, 71)) {
    result.harnessOutcome = "capture-refused"
    result.reason =
      "Cursor pixel fixture needs capture; this run refused capture geometry: Capture calibration restore failed"
  }
  f.save()
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
    /71 of \d+ rows refused capture geometry \(first /,
  )
  expect(readdirSync(join(f.content, "probes-libs"))).toEqual([])
})

// #34885, the real shape: the wezterm/macos run of 44267909484 declared a selection of 264 ids while 71
// rows refused capture geometry, and a selection is what the site counts, so coverage cannot carry the
// refusal. Placement must refuse the record whatever it declares.
test("refuses capture-refused rows even when the record declares a selection", async () => {
  const f = await fixture()
  const results = f.run.results ?? []
  results[0]!.harnessOutcome = "capture-refused"
  results[0]!.reason = "this run refused capture geometry: Capture calibration restore failed"
  const raw = f.run.rawReplies
  raw["collector.selection"] = JSON.stringify({ ids: [results[0]!.featureId] })
  f.save()
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(/refused capture geometry/)
})

test("refuses a direct Linux Alacritty run whose two OSC 52 read results disagree", async () => {
  const f = await fixture()
  const historical = JSON.parse(
    readStored(
      join(import.meta.dirname, "../content/probes-apps/alacritty-0.17.0-linux-0a4fa5564e98528d2a1c99d27dab8077.json"),
    )!.toString("utf8"),
  ) as typeof f.run
  const readIds = ["extensions.osc52-read", "extensions.osc52-clipboard"]
  f.run.subject = historical.subject
  f.run.intendedSubject = historical.intendedSubject
  delete f.run.runtimeIdentity
  f.run.results = [
    ...f.run.results!.filter(({ featureId }) => !readIds.includes(featureId)),
    ...historical.results!.filter(({ featureId }) => readIds.includes(featureId)),
  ]
  f.run.assertions = historical.assertions.filter(({ featureId }) => readIds.includes(featureId))
  f.run.rawReplies = Object.fromEntries(readIds.map((id) => [id, historical.rawReplies[id]!]))
  f.save()

  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
    /OSC 52 read results disagree: extensions\.osc52-read is unsupported; extensions\.osc52-clipboard is supported/,
  )
  expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
})

// The exact record @cpo/term withdrew (terminfo 4f2c8f216ac): the wezterm/macos context of hosted run
// 44267909484, 71 of 273 rows refused capture geometry and a declared selection of 264 ids. This is the
// bytes that were placed as a complete reading before the guard existed.
test("refuses the wezterm/macos context of run 44267909484", () => {
  // The exact bytes @cpo/term withdrew (terminfo 4f2c8f216ac). Placement runs this check before any
  // suite verification, and the collecting revision is not the unit-test tree, so the refusal is read
  // here through the rule placement calls, with the suite manifest that run was collected under.
  const source = join(import.meta.dirname, "../test-fixtures/probes-apps/wezterm-44267909484-capture-refused.json")
  const manifestPath = join(
    import.meta.dirname,
    "../test-fixtures/probes-apps/wezterm-44267909484-capture-refused-suite.json",
  )
  const manifest = parseSuiteManifest(manifestPath, readFileSync(manifestPath, "utf8"))
  const loaded = parseRun(
    source,
    readFileSync(source, "utf8"),
    manifest.catalogIds!,
    new Map([[manifest.probeHash, manifest]]),
  )
  expect(refusedCaptureRows(loaded)).toMatch(/^71 of 273 rows refused capture geometry \(first cursor\.hide: /)
})

// Windows console 10.0.26100.34029, run 51611254578 (#44175): it ignores OSC 110, so our own test stopped the three
// picture rows behind it. Records are that run's, shortened to the fields the check reads.
describe("a row that our own test stopped", () => {
  const featureId = "extensions.iterm2-images"
  const stop = "extensions.osc110 set the text color and could not show that it was put back"
  const base = {
    format: "terminfo.capture-binding",
    version: 1,
    calibrationId: "collector.captureCalibration.renewal.7",
    rowIndex: 268,
  }
  const installed = {
    ...base,
    outcome: "installed",
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 },
      source: "measured by complete raster calibration",
      sentinel: { form: "basic", rgb: [136, 23, 152] },
      reverseSentinel: { form: "reverse", rgb: [12, 12, 12] },
      alternateScreens: {
        "alternate-1049": {
          status: "witnessed",
          sentinel: { form: "basic", rgb: [136, 23, 152] },
          origin: { x: 0, y: 0 },
        },
        "alternate-47": {
          status: "witnessed",
          sentinel: { form: "basic", rgb: [136, 23, 152] },
          origin: { x: 0, y: 0 },
        },
      },
    },
  }
  const run = (binding: unknown, root: Array<[string, unknown]> | undefined) =>
    ({
      results: [{ featureId, harnessOutcome: "capture-refused", reason: "stopped" }],
      rawReplies: {
        ...(binding === undefined ? {} : { [featureId + ".captureBinding"]: JSON.stringify(binding) }),
        ...(root === undefined ? {} : { [featureId + ".callLog"]: JSON.stringify({ root: { entries: root } }) }),
      },
    }) as unknown as Parameters<typeof refusedCaptureRows>[0]
  const named: Array<[string, unknown]> = [["captureGeometryRefusal", stop]]

  test("does not refuse the run", () => {
    expect(refusedCaptureRows(run(installed, named))).toBeNull()
  })
  test.each([
    ["the calibration was refused", { ...base, outcome: "refused", refusal: "osascript failed" }, named],
    ["the picture failed by itself", installed, []],
    ["an older run has no capture record", undefined, named],
    ["the row has no call log", installed, undefined],
  ])("still refuses it when %s", (_, binding, root) => {
    expect(refusedCaptureRows(run(binding, root as Array<[string, unknown]> | undefined))).toMatch(
      /^1 of 1 rows refused/,
    )
  })
  test("names a capture record it cannot read", () => {
    expect(() => refusedCaptureRows(run({ ...installed, version: 2 }, named))).toThrow(
      /capture binding malformed: version/,
    )
  })
})
