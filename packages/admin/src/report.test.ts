import { finalizeCollectedDraft } from "../../terminfo.dev/src/capture-writer.ts"
/**
 * Lay out a throwaway repository root that runs the real `terminfo report` command,
 * so the test reads the same copy → select → render → stdout path a piped run does.
 */
function stageRepo(root: string): void {
  const source = join(import.meta.dirname, "..", "..", "..")
  const admin = join(root, "packages", "admin")
  mkdirSync(join(admin, "src"), { recursive: true })
  mkdirSync(join(root, "content", "probes-apps"), { recursive: true })
  mkdirSync(join(root, "content", "probes-libs"))
  mkdirSync(join(root, "content", "probes-mux"))
  mkdirSync(join(root, "content", "suites"))
  // The published exclusion list is archived data since #30759 AC3; these fixtures hold no
  // legacy refusals, so the archive is present and empty rather than absent.
  writeFileSync(join(root, "content", "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
  copyFileSync(join(source, "packages", "admin", "src", "report.ts"), join(admin, "src", "report.ts"))
  copyFileSync(join(source, "packages", "admin", "report.tsx"), join(admin, "report.tsx"))
  symlinkSync(join(source, "packages", "admin", "versions.ts"), join(admin, "versions.ts"))
  // #37341 D12: the admin lines print the undecided split from this admin-only module.
  symlinkSync(join(source, "packages", "admin", "undecided-split.ts"), join(admin, "undecided-split.ts"))
  symlinkSync(join(source, "packages", "admin", "parse.ts"), join(admin, "parse.ts"))
  symlinkSync(join(source, "packages", "admin", "suite-manifest.ts"), join(admin, "suite-manifest.ts"))
  symlinkSync(join(source, "packages", "admin", "suite-retention.ts"), join(admin, "suite-retention.ts"))
  symlinkSync(join(source, "packages", "admin", "raw-capture.ts"), join(admin, "raw-capture.ts"))
  symlinkSync(join(source, "packages", "admin", "node_modules"), join(admin, "node_modules"), "dir")
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir")
  symlinkSync(join(source, "docs"), join(root, "docs"), "dir")
  writeFileSync(
    join(root, "run.ts"),
    'import { handleReport } from "./packages/admin/src/report.ts"; await handleReport()\n',
  )
}

/**
 * @failure Report loses reviewed outcomes or renders recorded failures and absent cells as unsupported.
 * @level l2
 * @consumer Admin CLI report readers comparing selected terminal observations.
 * @testonly none
 */
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { probeSuiteSnapshot } from "../versions.ts"
import { loadCurrentResults } from "../../../docs/data/current-results.ts"
import { parseSuiteManifest, parseRun } from "@terminfo/run-parser"
import {
  ENVIRONMENT_GROUP_IDS,
  HEADLESS_OBSERVABLE_REVIEW,
  initializeRunDraft,
  recordCollectorSelection,
} from "@terminfo/probe-defs"
import { projectResults } from "../../../docs/data/selected-results.ts"
import { aggregateCurrentResults, computeFeatureResults } from "../../../docs/data/release-scope.ts"
import { CensusReport, renderReport } from "../report.tsx"
import { renderString } from "silvery"
import React from "react"

// A representative raw Supported result must not conceal the composed feature's disagreement.
test("report renders computed conflicts with unscored environment rows and original evidence", async () => {
  const featureId = "sgr.bold"
  const environmentId = "device.env-term"
  const catalogIds = [featureId, environmentId]
  const manifest = {
    schemaVersion: 4 as const,
    probeHash: "report-conflict",
    sourceRevision: "2".repeat(40),
    adapterVersion: "4",
    catalogIds,
    probes: { term: catalogIds, lib: [], mux: [] },
  }
  const draft = initializeRunDraft({
    runId: "conflict-representative",
    sourceRevision: manifest.sourceRevision,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  const startedAt = "2026-11-04T12:00:00.000Z"
  const attempt = { scope: "probe", startedAt }
  const bytes = JSON.stringify({
    ...draft,
    subject: {
      kind: "term",
      id: "kitty",
      version: "0.49.2",
      os: "linux",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    measuredAt: startedAt,
    origin: { kind: "collector" },
    rawReplies: {
      [featureId]: "ACK",
      "collector.selection": JSON.stringify({ ids: [featureId] }),
      "collector.collectionAttempt": JSON.stringify({ ids: [featureId], startedAt, result: "completed" }),
    },
    assertions: [
      {
        featureId,
        kind: "positive",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        expected: "ACK",
        observed: "ACK",
      },
    ],
    results: draft.results.map((result) =>
      result.featureId === featureId
        ? {
            featureId,
            status: "supported",
            assertionType: "query_reply",
            rawReplyRef: featureId,
            attempt,
            tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [0], rawReplyRef: featureId }],
          }
        : result,
    ),
  })
  const run = parseRun("representative.json", bytes, catalogIds, new Map([[manifest.probeHash, manifest]]))
  const original = JSON.stringify(run)
  const projection = projectResults([run], catalogIds, { currentProbeHash: manifest.probeHash }, [])
  const view = projection.contexts["term:kitty"]
  const cell = view?.cells[featureId]
  const conflict = computeFeatureResults(
    [
      { featureId, probeId: `${featureId}:output`, method: "output", status: "unsupported" },
      { featureId, probeId: `${featureId}:end-to-end`, method: "end-to-end", status: "supported" },
    ],
    catalogIds,
  )[featureId]
  if (!view || !cell || !conflict) {
    throw new Error("Synthetic report fixture requires its selected context, result and conflict")
  }
  const aggregate = aggregateCurrentResults(
    [
      { featureId, status: conflict.status },
      { featureId: environmentId, status: "probe-todo" },
    ],
    catalogIds,
  )
  const composed = {
    ...projection,
    contexts: {
      "term:kitty": {
        ...view,
        cells: { ...view.cells, [featureId]: { ...cell, featureResult: conflict } },
        counts: aggregate.counts,
        score: { supported: aggregate.supported, all: aggregate.denominator },
        complete: aggregate.complete,
      },
    },
  }
  const plain = (await renderReport(composed, catalogIds)).replace(/\x1b\[[0-9;]*m/g, "")
  const matrix = plain.split("Feature comparison")[1]?.split("Observation reasons and notes")[0]
  expect(matrix?.split("\n").find((row) => row.trimStart().startsWith(featureId))).toMatch(/\bCONFLICT\b/)
  expect(matrix?.split("\n").find((row) => row.trimStart().startsWith(environmentId))).toMatch(/\bN\/M\b/)
  // #37341 D12: the one readout (two counts, no share), then the undecided split from the same counts.
  expect(plain).toMatch(/0 supported · 0 of 1 tested · 0 PROBE\s+TODO · 0 PROBE\s+INVALID · 1 PROBE\s+CONFLICT/)
  expect(plain).toContain("result coverage incomplete")
  expect(plain).toContain(`${featureId}:output`)
  expect(plain).toContain(`${featureId}:end-to-end`)
  expect(plain).toContain(`${featureId}: conflict-representative / ${featureId}`)
  const narrow = (
    await renderString(React.createElement(CensusReport, { projection: composed, featureIds: catalogIds, width: 28 }), {
      width: 28,
    })
  ).replace(/\x1b\[[0-9;]*m/g, "")
  const narrowMatrix = narrow.split("Feature comparison")[1]?.split("Observation reasons and notes")[0]
  expect(narrowMatrix?.split("\n").find((row) => row.trimStart().startsWith(featureId))).toMatch(/\bCONFLICT\b/)
  expect(narrowMatrix).toMatch(/CONFLICT\s+PROBE\s+CONFLICT/)
  expect(cell.result.status).toBe("supported")
  expect(JSON.stringify(run)).toBe(original)
})

/**
 * @failure The report's reason notes print the collector's scope reason for the nine environment
 *   positions, so "manual by design" reads as an uncollected gap (xterm 2026-11-16T13-37-32-911Z).
 * @level l2
 * @consumer Admin CLI report readers comparing selected terminal observations.
 * @testonly none
 */
test("report notes the nine environment positions as manual by design, never as unselected", async () => {
  const catalogIds = [...ENVIRONMENT_GROUP_IDS]
  const manifest = {
    schemaVersion: 4 as const,
    probeHash: "report-environment",
    sourceRevision: "3".repeat(40),
    adapterVersion: "4",
    catalogIds,
    probes: { term: catalogIds, lib: [], mux: [] },
  }
  const draft = initializeRunDraft({
    runId: "environment-unselected",
    sourceRevision: manifest.sourceRevision,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "xterm" },
  })
  // The measured shape: a collection selects graded ids only, so every environment row keeps the
  // collector's "not selected" scope reason.
  recordCollectorSelection(draft, [])
  const measuredAt = "2026-11-16T13:37:32.911Z"
  const run = parseRun(
    "environment.json",
    JSON.stringify({
      ...draft,
      subject: {
        kind: "term",
        id: "xterm",
        version: "390",
        os: "linux",
        osVersion: null,
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      identity: "unverified",
      measuredAt,
      origin: { kind: "collector" },
    }),
    catalogIds,
    new Map([[manifest.probeHash, manifest]]),
  )
  const projection = projectResults([run], catalogIds, { currentProbeHash: manifest.probeHash }, [])
  const plain = (await renderReport(projection, catalogIds)).replace(/\x1b\[[0-9;]*m/g, "")
  for (const id of ENVIRONMENT_GROUP_IDS) {
    expect(plain, id).toContain(`${id}: N/M manual by design (catalogue): no automatable probe exists for this feature`)
  }
  expect(plain).not.toContain("Not selected for this collection")

  // #34587: the catalogue wording replaces only the TODO reason. A stored environment result keeps
  // its own reason, as the matrix keeps its status; the ungraded score and the raw run do not move.
  const [supportedId, failedId] = ENVIRONMENT_GROUP_IDS
  const attempt = { scope: "probe" as const, startedAt: measuredAt }
  const supportedReason = "Retained successful environment observation"
  const failedReason = "Retained environment reader failure"
  const storedJson = JSON.stringify({
    ...draft,
    subject: {
      kind: "term",
      id: "xterm",
      version: "390",
      os: "linux",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    measuredAt,
    origin: { kind: "collector" },
    results: draft.results.map((result) =>
      result.featureId === supportedId
        ? {
            featureId: supportedId,
            status: "supported",
            reason: supportedReason,
            assertionType: "query_reply",
            rawReplyRef: supportedId,
            attempt,
            tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [0], rawReplyRef: supportedId }],
          }
        : result.featureId === failedId
          ? {
              featureId: failedId,
              status: "probe-invalid",
              reason: failedReason,
              attempt,
              tests: [{ id: "collection", status: "probe-invalid", attempt, reason: failedReason }],
            }
          : result,
    ),
    rawReplies: { [supportedId!]: "OK" },
    assertions: [
      {
        featureId: supportedId,
        kind: "positive",
        assertionType: "query_reply",
        rawReplyRef: supportedId,
        expected: "OK",
        observed: "OK",
      },
    ],
  })
  const stored = parseRun("environment-stored.json", storedJson, catalogIds, new Map([[manifest.probeHash, manifest]]))
  const original = JSON.stringify(stored)
  const storedProjection = projectResults([stored], catalogIds, { currentProbeHash: manifest.probeHash }, [])
  const storedPlain = (await renderReport(storedProjection, catalogIds)).replace(/\x1b\[[0-9;]*m/g, "")
  const notes = storedPlain.split("Observation reasons and notes")[1] ?? ""
  expect(notes).toContain(`${supportedId}: ${supportedReason}`)
  expect(notes).toContain(`${failedId}: ${failedReason}`)
  for (const id of ENVIRONMENT_GROUP_IDS.slice(2)) {
    expect(notes, id).toContain(`${id}: N/M manual by design (catalogue): no automatable probe exists for this feature`)
  }
  const cells = storedProjection.contexts["term:xterm"]?.cells
  expect(cells?.[supportedId!]?.result.status).toBe("supported")
  expect(cells?.[failedId!]?.result.status).toBe("probe-invalid")
  expect(storedProjection.contexts["term:xterm"]?.score).toEqual(projection.contexts["term:xterm"]?.score)
  expect(JSON.stringify(stored)).toBe(original)
})

// This journey boots several real CLI processes; 5s is not a report performance contract.
test("report renders reviewed outcomes, failures and missing cells", async () => {
  const root = mkdtempSync(join(tmpdir(), "terminfo-report-"))
  try {
    stageRepo(root)

    const snapshot = probeSuiteSnapshot()
    // A small synthetic suite exercises the real selection/report boundary, not collector suite coverage.
    const measuredFeatures = ["cursor.position", "sgr.bold", "extensions.query", "modes.autowrap", "sgr.italic"]
    const fixtureFeatures = [...measuredFeatures, ...ENVIRONMENT_GROUP_IDS]
    writeFileSync(
      join(root, "content", "features.json"),
      // @terminfo/catalog's one shape requires a full record per row; this fixture only reads the ids.
      JSON.stringify(
        Object.fromEntries(
          fixtureFeatures.map((id) => [
            id,
            { name: id, slug: id.replaceAll(".", "-"), body: "fixture", probe: "fixture", baseline: "supported" },
          ]),
        ),
      ),
    )
    writeFileSync(
      join(root, "content", "suites", `${snapshot.probeHash}.json`),
      JSON.stringify({
        schemaVersion: 4 as const,
        probeHash: snapshot.probeHash,
        sourceRevision: "1".repeat(40),
        generatedAt: "2026-09-28T00:00:00.000Z",
        adapterVersion: snapshot.adapterVersion,
        catalogIds: fixtureFeatures,
        probes: {
          term: fixtureFeatures.slice(0, 4),
          lib: fixtureFeatures.slice(0, 4),
          mux: fixtureFeatures.slice(0, 4),
        },
      }),
    )
    const run = {
      source: { kind: "live" },
      schemaVersion: 4,
      sealedAt: "2026-09-28T12:00:01.000Z",
      intendedSubject: { kind: "term", id: "kitty", version: "0.46.2" },
      runId: "reviewed-kitty",
      subject: {
        kind: "term",
        id: "kitty",
        version: "0.46.2",
        os: "macos",
        osVersion: "25.4.0",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      identity: "verified",
      suiteId: snapshot.probeHash,
      probeHash: snapshot.probeHash,
      sourceRevision: "2".repeat(40),
      measuredAt: "2026-09-28T12:00:00.000Z",
      origin: { kind: "collector" },
      rawReplies: {
        "device.primary-da": "\x1b[?62;52;c",
        "device.xtversion": "kitty(0.46.2)",
        "cursor.position": "measured-cursor",
        "sgr.bold": "measured-style",
      },
      assertions: [
        {
          featureId: "cursor.position",
          assertionType: "buffer_state",
          kind: "positive",
          rawReplyRef: "cursor.position",
          expected: "x=2",
          observed: '{"x":2}',
        },
        {
          featureId: "sgr.bold",
          assertionType: "buffer_state",
          kind: "negative",
          rawReplyRef: "sgr.bold",
          expected: "bold=true",
          observed: '{"bold":false}',
        },
      ],
      screenshotRefs: [],
      results: fixtureFeatures.map((featureId, index) => {
        const attempt = { scope: "probe", startedAt: "2026-09-28T12:00:00.000Z" }
        const status =
          index >= measuredFeatures.length
            ? "probe-todo"
            : index === 0
              ? "supported"
              : index === 1
                ? "unsupported"
                : index === 4
                  ? "probe-todo"
                  : "probe-invalid"
        return {
          featureId,
          status,
          attempt: status === "probe-todo" ? { scope: "none" } : attempt,
          tests:
            status === "probe-todo"
              ? []
              : [
                  {
                    id: "criterion",
                    status,
                    attempt,
                    ...(index < 2 && { assertionRefs: [index], rawReplyRef: featureId }),
                  },
                ],
          ...(index < 2 && { assertionType: "buffer_state", rawReplyRef: featureId }),
          ...(index === 2 && { reason: "timeout" }),
          ...(index === 3 && { reason: "collector-error" }),
          ...(index >= 4 && { reason: "Missing implementation" }),
        }
      }),
    }
    const runPath = join(root, "content", "probes-apps", "reviewed.json")
    const runBytes = JSON.stringify(run)
    writeFileSync(runPath, runBytes)
    const inconclusiveRun = {
      ...run,
      runId: "reviewed-kitty-inconclusive",
      subject: { ...run.subject, config: "isolated" },
      measuredAt: "2026-09-28T13:00:00.000Z",
      rawReplies: { "device.primary-da": "\x1b[?62;52;c", "device.xtversion": "kitty(0.46.2)" },
      assertions: [],
      results: run.results.map(({ featureId }) => ({
        featureId,
        status: "probe-todo",
        attempt: { scope: "none" },
        tests: [],
        reason: "Missing implementation",
      })),
    }
    const inconclusivePath = join(root, "content", "probes-apps", "inconclusive.json")
    const inconclusiveBytes = JSON.stringify(inconclusiveRun)
    writeFileSync(inconclusivePath, inconclusiveBytes)
    const review = (id: string, runId: string, bytes: string, sourcePath: string) => ({
      id,
      runId,
      runSha256: createHash("sha256").update(bytes).digest("hex"),
      reviewer: "reviewer",
      reason: "checked captured identity",
      scope: {
        subject: { kind: "term", id: "kitty" },
        versions: [run.subject.version, run.subject.version],
        suites: [run.suiteId, run.suiteId],
      },
      sources: [sourcePath],
      supersedes: [],
      verifiesIdentity: true,
      reviewed: true,
    })
    writeFileSync(
      join(root, "content", "interpretations.json"),
      JSON.stringify([
        review("review-kitty", run.runId, runBytes, runPath),
        review("review-kitty-inconclusive", inconclusiveRun.runId, inconclusiveBytes, inconclusivePath),
      ]),
    )

    const projection = (await loadCurrentResults(join(root, "content"))).projection
    const reviewed = Object.values(projection.contexts).find((selected) =>
      selected.contributingRunIds.includes(run.runId),
    )
    expect(reviewed, JSON.stringify(projection.exclusions)).toBeDefined()
    expect(Object.values(projection.contexts).flatMap((selected) => selected.contributingRunIds)).toContain(
      inconclusiveRun.runId,
    )
    expect(reviewed?.counts).toEqual({
      supported: 1,
      unsupported: 1,
      untestable: 0,
      "probe-todo": 1,
      "probe-invalid": 2,
      "probe-conflict": 0,
      "app-only": 0,
      "differs-by-context": 0,
    })

    const invoke = () =>
      spawnSync(process.execPath, [join(root, "run.ts")], { cwd: root, encoding: "utf8", timeout: 15_000 })
    const selected = invoke()
    expect(selected.error).toBeUndefined()
    expect(selected.status, selected.stdout + selected.stderr).toBe(0)
    const plain = selected.stdout.replace(/\x1b\[[0-9;]*m/g, "")
    // Whole-suite equality alone cannot establish historical execution or interpreter identity.
    expect(plain).toContain("Source comparison unknown")
    expect(plain).toContain("Collector runtime: unknown (not recorded)")
    const contexts = [...plain.matchAll(/(C\d+): term:kitty 0\.46\.2 — run (reviewed-kitty(?:-inconclusive)?)/g)]
    expect(contexts).toHaveLength(2)
    const labelFor = (runId: string) => contexts.find((match) => match[2] === runId)?.[1]
    const normal = labelFor("reviewed-kitty")
    const allInconclusive = labelFor("reviewed-kitty-inconclusive")
    expect(normal).toBeDefined()
    expect(allInconclusive).toBeDefined()
    expect(normal).not.toBe(allInconclusive)
    const matrix = plain.split("Feature comparison")[1]?.split("Observation reasons and notes")[0]
    expect(matrix).toBeDefined()
    expect(matrix).toContain(
      "YES Supported · NO Unsupported · UNTEST Untestable · TODO PROBE TODO · FAIL PROBE INVALID",
    )
    const labels = contexts.map((match) => match[1])
    const stateRow = (id: string) => {
      const line = matrix?.split("\n").find((row) => row.trimStart().startsWith(id))
      expect(line, `missing matrix row ${id}`).toBeDefined()
      const tokens = line?.match(/\b(?:YES|NO|UNTEST|TODO|FAIL)\b/g)
      expect(tokens, `states for ${id}`).toHaveLength(2)
      return Object.fromEntries(labels.map((label, index) => [label, tokens?.[index]]))
    }
    expect(stateRow("cursor.position")).toMatchObject({ [normal!]: "YES", [allInconclusive!]: "TODO" })
    expect(stateRow("sgr.bold")).toMatchObject({ [normal!]: "NO", [allInconclusive!]: "TODO" })
    expect(stateRow("extensions.query")).toMatchObject({ [normal!]: "FAIL", [allInconclusive!]: "TODO" })
    expect(stateRow("modes.autowrap")).toMatchObject({ [normal!]: "FAIL", [allInconclusive!]: "TODO" })
    expect(stateRow("sgr.italic")).toMatchObject({ [normal!]: "TODO", [allInconclusive!]: "TODO" })
    expect(plain).toContain(`${normal} extensions.query: timeout`)
    expect(plain).toContain(`${normal} modes.autowrap: collector-error`)
    // #37341 D2, D12: two counts per context (1 Supported, 1 Unsupported decided; the all-inconclusive run none).
    expect(plain).toContain("1 supported · 2 of 5 tested")
    expect(plain).toContain("0 supported · 0 of 5 tested")
    expect(plain).not.toContain("NaN")
    expect(plain).toContain("Excluded runs:")

    // AC1/2/3: the existing selected-only report cannot show a private capture or absent contexts.
    // Use the same real reader/CLI fixture, without adding a test-only production seam.
    copyFileSync(join(import.meta.dirname, "../../../content/terminals.json"), join(root, "content/terminals.json"))
    const draftPath = join(root, "baseline.draft.json")
    const { sealedAt: _sealedAt, ...captured } = run
    writeFileSync(draftPath, JSON.stringify({ ...captured, runId: "baseline-kitty", identity: "unverified" }))
    execFileSync("git", ["init", "-q", root])
    execFileSync("git", ["-C", root, "add", "content"])
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "report inputs",
    ])
    writeFileSync(
      join(root, "run.ts"),
      'import { handleReport } from "./packages/admin/src/report.ts"; await handleReport({ scoreboard: process.argv.slice(2) })\n',
    )
    const baseline = () =>
      spawnSync(process.execPath, [join(root, "run.ts"), draftPath], { cwd: root, encoding: "utf8", timeout: 15_000 })
    const first = baseline()
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout).toContain("Not a pass, not an admission")
    expect(first.stdout).toContain("source-unknown")
    expect(first.stdout).toContain("kitty/macos | source-unknown")
    expect(first.stdout).toContain("baseline/unreviewed")
    expect(first.stdout).toContain("no pass")
    expect(first.stdout).toContain("baseline-kitty")
    expect(first.stdout).toContain(run.probeHash)
    expect(first.stdout).toContain(run.sourceRevision)
    expect(first.stdout).toContain(createHash("sha256").update(readFileSync(draftPath)).digest("hex"))
    expect(first.stdout).toContain("ghostty/linux | to-measure")
    expect(first.stdout).toContain("origin/live absent")
    expect(baseline().stdout).toBe(first.stdout)
    expect(JSON.parse(readFileSync(draftPath, "utf8"))).toMatchObject({ identity: "unverified" })

    // #31594: raw per-run totals cannot prove the private report uses the canonical mixed summary.
    const partialPath = join(root, "partial.draft.json")
    const startedAt = "2026-09-28T12:30:00.000Z"
    const selectedIds = ["cursor.position", "sgr.bold"]
    const partial = {
      ...captured,
      runId: "partial-kitty",
      measuredAt: startedAt,
      rawReplies: {
        ...captured.rawReplies,
        "collector.selection": JSON.stringify({ ids: selectedIds }),
        "collector.collectionAttempt": JSON.stringify({
          ids: selectedIds,
          startedAt,
          result: "failed",
          error: "partial collector stopped",
        }),
      },
      assertions: [],
      results: captured.results.map(({ featureId }) =>
        featureId === "cursor.position"
          ? {
              featureId,
              status: "probe-invalid",
              attempt: { scope: "probe", startedAt },
              tests: [
                {
                  id: "criterion",
                  status: "probe-invalid",
                  attempt: { scope: "probe", startedAt },
                  reason: "selected callback failed",
                },
              ],
              reason: "selected callback failed",
            }
          : { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason: "not reached" },
      ),
    }
    writeFileSync(partialPath, JSON.stringify(partial))
    // The default reader was memoized earlier in this process. Explicit working inputs must
    // bypass it, and successive inputs with the same tree must not share a stale mixed view.
    const workingManifest = parseSuiteManifest(
      join(root, "content", "suites", `${snapshot.probeHash}.json`),
      readFileSync(join(root, "content", "suites", `${snapshot.probeHash}.json`), "utf8"),
    )
    const working = (path: string) =>
      parseRun(
        path,
        readFileSync(path, "utf8"),
        fixtureFeatures,
        new Map([[workingManifest.probeHash, workingManifest]]),
      )
    const withPartial = await loadCurrentResults(join(root, "content"), {
      workingRuns: [working(draftPath), working(partialPath)],
    })
    expect(
      Object.values(withPartial.projection.contexts).find((row) => row.contributingRunIds.includes("partial-kitty"))
        ?.contributingRunIds,
    ).toEqual(["baseline-kitty", "partial-kitty"])
    const withoutPartial = await loadCurrentResults(join(root, "content"), { workingRuns: [working(draftPath)] })
    expect(withoutPartial).not.toBe(withPartial)
    expect(
      Object.values(withoutPartial.projection.contexts).some((row) => row.contributingRunIds.includes("partial-kitty")),
    ).toBe(false)
    const composed = spawnSync(process.execPath, [join(root, "run.ts"), draftPath, partialPath], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(composed.status, composed.stderr).toBe(0)
    expect(composed.stdout).toContain("Contributing runs: baseline-kitty, partial-kitty")
    expect(composed.stdout).toContain("cursor.position: partial-kitty / cursor.position")
    expect(composed.stdout).toContain("sgr.bold: baseline-kitty / sgr.bold")
    // AC5: a long report must preserve its last evidence link after the matrix and wrapped attempts.
    // Earlier substring checks cannot detect the final footer overwriting that result's origin.
    const lastFeature = fixtureFeatures.at(-1)
    expect(composed.stdout).toContain(`${lastFeature}: baseline-kitty / ${lastFeature}`)
    expect(composed.stdout).toContain("partial collector stopped")
    expect(composed.stdout).toMatch(/0 supported · \d of 5 tested/)

    // A pre-start draft has intent and an error, not measured subject/identity or a sealed run.
    const refusedPath = join(root, "refused.draft.json")
    const { subject: _subject, identity: _identity, measuredAt: _time, origin: _origin, ...initialized } = captured
    writeFileSync(
      refusedPath,
      JSON.stringify({
        ...initialized,
        runId: "original-refusal",
        rawReplies: {
          "collector.selection": JSON.stringify({ ids: selectedIds }),
          "collector.collectionAttempt": JSON.stringify({
            ids: selectedIds,
            result: "failed",
            error: "original prerequisite error",
          }),
        },
      }),
    )
    const refusedPassPath = join(root, "refused-pass.json")
    writeFileSync(
      refusedPassPath,
      JSON.stringify({
        probeHash: run.probeHash,
        sourceRevision: run.sourceRevision,
        contexts: [
          {
            context: { kind: "term", id: "kitty", os: "macos" },
            status: "failed",
            rawRun: refusedPath,
            error: "original prerequisite error",
          },
        ],
      }),
    )
    const refused = spawnSync(process.execPath, [join(root, "run.ts"), draftPath, refusedPassPath], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(refused.status, refused.stderr).toBe(0)
    expect(refused.stdout).toContain("original-refusal")
    expect(refused.stdout).toContain("original prerequisite error")
    expect(refused.stdout).toContain("Contributing runs: baseline-kitty")
    expect(refused.stdout).toContain(refusedPath)

    // Collection records retain their path identity and actual not-started contexts without release metadata.
    const newerSuite = "aaaaaaaaaaaa"
    const suitePath = join(root, "content", "suites", `${snapshot.probeHash}.json`)
    const manifest = parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))
    writeFileSync(
      join(root, "content", "suites", `${newerSuite}.json`),
      JSON.stringify({
        ...manifest,
        probeHash: newerSuite,
      }),
    )
    const nextDraft = join(root, "next.draft.json")
    writeFileSync(
      nextDraft,
      JSON.stringify({
        ...captured,
        runId: "next-kitty",
        identity: "unverified",
        suiteId: newerSuite,
        probeHash: newerSuite,
      }),
    )
    const passPath = (
      name: string,
      suite: string,
      rawRun: string,
      context = { kind: "term", id: "kitty", os: "macos" },
    ) => {
      const directory = join(root, name)
      mkdirSync(directory)
      const path = join(directory, "pass.json")
      writeFileSync(
        path,
        JSON.stringify({
          directory,
          probeHash: suite,
          sourceRevision: run.sourceRevision,
          inputSha256: {},
          catalogIds: fixtureFeatures,
          complete: false,
          errors: [],
          contexts: [
            {
              context,
              status: "classified",
              rawRun,
            },
            {
              context: { kind: "term", id: "ghostty", os: "linux" },
              status: "not-started",
              reason: "not started by the collector",
            },
          ],
        }),
      )
      return path
    }
    const olderPass = passPath("older-pass", snapshot.probeHash, draftPath)
    const newerPass = passPath("newer-pass", newerSuite, nextDraft)
    const passes = spawnSync(process.execPath, [join(root, "run.ts"), newerPass, olderPass], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(passes.status, passes.stderr).toBe(0)
    const kittyRow = passes.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    expect(kittyRow).toContain("| measured-unpublished | newer-pass |")
    expect(kittyRow).toContain(newerSuite)
    expect(kittyRow).toContain("next-kitty")
    expect(kittyRow).toContain("earlier pass older-pass")
    expect(passes.stdout).toContain("ghostty/linux | to-measure")
    expect(passes.stdout).toContain("not started by the collector")
    expect(passes.stdout).toContain("selected at")
    expect(passes.stdout).toContain("live unproven")
    expect(passes.stdout).not.toContain("| published |")

    // AC1/4: a pass's path reference cannot transfer one terminal's measurement to another context.
    // CTO D amendment: equal admission, selection, source path and run id must not use input order.
    // Only the actual collection directory name distinguishes these two references to identical bytes.
    const tieA = passPath("a-tie-pass", snapshot.probeHash, draftPath)
    const tieZ = passPath("z-tie-pass", snapshot.probeHash, draftPath)
    const tiedRows = [
      [tieZ, tieA],
      [tieA, tieZ],
    ].map((inputs) => {
      const result = spawnSync(process.execPath, [join(root, "run.ts"), ...inputs], {
        cwd: root,
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    })
    expect(tiedRows[0]).toBe(tiedRows[1])
    expect(tiedRows[0]).toContain("| a-tie-pass |")
    expect(tiedRows[0]).toContain("earlier pass z-tie-pass")

    const misroutedPass = passPath("misrouted-pass", newerSuite, nextDraft, {
      kind: "term",
      id: "ghostty",
      os: "macos",
    })
    const misrouted = spawnSync(process.execPath, [join(root, "run.ts"), misroutedPass], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(misrouted.status, misrouted.stderr).toBe(0)
    const misroutedRow = misrouted.stdout.split("\n").find((line) => line.startsWith("| ghostty/macos |"))
    expect(misroutedRow).toContain("measured-unpublished")
    expect(misroutedRow).toContain("not validated")
    expect(misroutedRow).toContain("declared ghostty/macos; recorded kitty/macos")

    // AC3: a live source marker alone is insufficient. Publication needs the selected content revision.
    const completeRun = {
      ...run,
      rawReplies: { ...run.rawReplies, ...Object.fromEntries(measuredFeatures.map((id) => [id, '{"value":true}'])) },
      assertions: measuredFeatures.map((featureId) => ({
        featureId,
        assertionType: "buffer_state",
        kind: "positive",
        rawReplyRef: featureId,
        expected: "value=true",
        observed: '{"value":true}',
      })),
      results: fixtureFeatures.map((featureId, index) =>
        index >= measuredFeatures.length
          ? run.results[index]!
          : {
              featureId,
              status: "supported",
              assertionType: "buffer_state",
              rawReplyRef: featureId,
              attempt: { scope: "probe", startedAt: run.measuredAt },
              tests: [
                {
                  id: "criterion",
                  status: "supported",
                  assertionRefs: [index],
                  rawReplyRef: featureId,
                  attempt: { scope: "probe", startedAt: run.measuredAt },
                },
              ],
            },
      ),
    }
    const completeBytes = JSON.stringify(completeRun)
    writeFileSync(runPath, completeBytes)
    const completeIsolated = { ...completeRun, runId: inconclusiveRun.runId, subject: inconclusiveRun.subject }
    const isolatedBytes = JSON.stringify(completeIsolated)
    writeFileSync(inconclusivePath, isolatedBytes)
    const interpretationsPath = join(root, "content", "interpretations.json")
    writeFileSync(
      interpretationsPath,
      JSON.stringify([
        review("review-kitty", completeRun.runId, completeBytes, runPath),
        review("review-kitty-inconclusive", completeIsolated.runId, isolatedBytes, inconclusivePath),
      ]),
    )
    execFileSync("git", ["-C", root, "add", "content"])
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "selected content",
    ])
    execFileSync("git", ["-C", root, "update-ref", "refs/remotes/origin/live", "HEAD"])
    const scoreboard = () =>
      spawnSync(process.execPath, [join(root, "run.ts")], { cwd: root, encoding: "utf8", timeout: 15_000 })
    const published = scoreboard()
    expect(published.status, published.stderr).toBe(0)
    expect(published.stdout).toContain("kitty/macos | source-unknown")
    expect(published.stdout).toContain("reviewed-pass; publication proven")
    expect(published.stdout).toContain("feature results 5: supported=5")
    // A pass can point directly to stored bytes; matching provenance still identifies the selected run.
    const storedPass = passPath("stored-pass", snapshot.probeHash, runPath)
    const storedReport = spawnSync(process.execPath, [join(root, "run.ts"), storedPass], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(storedReport.status, storedReport.stderr).toBe(0)
    const storedRow = storedReport.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    expect(storedRow).toContain("| source-unknown | stored-pass |")
    expect(storedRow).toContain("reviewed-pass; publication proven")
    expect(storedRow).toContain(runPath)
    expect(storedRow).toContain(createHash("sha256").update(completeBytes).digest("hex"))
    const featuresPath = join(root, "content", "features.json")
    const featuresBytes = readFileSync(featuresPath, "utf8")
    writeFileSync(featuresPath, `${featuresBytes}\n`)
    const dirty = scoreboard()
    expect(dirty.status, dirty.stderr).toBe(0)
    expect(dirty.stdout).toContain("kitty/macos | source-unknown")
    expect(dirty.stdout).toContain("reviewed-pass-awaiting-publish")
    expect(dirty.stdout).toContain("content differs from HEAD")
    writeFileSync(featuresPath, featuresBytes)

    // AC2/3: one census row must retain every selected runtime configuration and its own counts.
    // A complete configuration must not hide a second selected configuration's recorded failures.
    writeFileSync(runPath, runBytes)
    writeFileSync(
      interpretationsPath,
      JSON.stringify([
        review("review-kitty", run.runId, runBytes, runPath),
        review("review-kitty-inconclusive", completeIsolated.runId, isolatedBytes, inconclusivePath),
      ]),
    )
    execFileSync("git", ["-C", root, "add", "content"])
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "mixed selected configurations",
    ])
    execFileSync("git", ["-C", root, "update-ref", "refs/remotes/origin/live", "HEAD"])
    const mixed = scoreboard()
    expect(mixed.status, mixed.stderr).toBe(0)
    const mixedRow = mixed.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    expect(mixedRow).toContain("source-unknown")
    expect(mixedRow).toContain("reviewed-fail; recorded FAIL/TODO remains")
    expect(mixedRow).toContain("reviewed-kitty-inconclusive")
    expect(mixedRow).toContain("supported=5")
    expect(mixedRow).toContain("supported=1")
    expect(mixedRow).toContain("probe-invalid=2")
    // The explicit pass must not hide a second selected configuration when it matches stored bytes.
    const mixedPass = passPath("mixed-stored", snapshot.probeHash, inconclusivePath)
    const mixedReport = spawnSync(process.execPath, [join(root, "run.ts"), mixedPass], {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    })
    expect(mixedReport.status, mixedReport.stderr).toBe(0)
    const mixedPassRow = mixedReport.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    expect(mixedPassRow).toContain("| source-unknown |")
    expect(mixedPassRow).toContain("reviewed-fail; recorded FAIL/TODO remains")
    expect(mixedPassRow).toContain("probe-invalid=2")
    expect(mixedPassRow).toContain("supported=5")

    // Older-suite provenance is retained, while absent execution facts remain unknown.
    const oldSuite = "bbbbbbbbbbbb"
    writeFileSync(
      join(root, "content", "suites", `${oldSuite}.json`),
      JSON.stringify({ ...manifest, probeHash: oldSuite }),
    )
    const oldRun = {
      ...run,
      runId: "older-kitty",
      suiteId: oldSuite,
      probeHash: oldSuite,
      subject: { ...run.subject, config: "older-suite" },
    }
    const oldPath = join(root, "content", "probes-apps", "older.json")
    const oldBytes = JSON.stringify(oldRun)
    writeFileSync(oldPath, oldBytes)
    const oldReview = review("review-older-kitty", oldRun.runId, oldBytes, oldPath)
    writeFileSync(
      interpretationsPath,
      JSON.stringify([
        review("review-kitty", run.runId, runBytes, runPath),
        review("review-kitty-inconclusive", completeIsolated.runId, isolatedBytes, inconclusivePath),
        { ...oldReview, scope: { ...oldReview.scope, suites: [oldSuite, oldSuite] } },
      ]),
    )
    execFileSync("git", ["-C", root, "add", "content"])
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "retain older selected configuration",
    ])
    execFileSync("git", ["-C", root, "update-ref", "refs/remotes/origin/live", "HEAD"])
    const stale = scoreboard()
    expect(stale.status, stale.stderr).toBe(0)
    const staleRow = stale.stdout.split("\n").find((line) => line.startsWith("| kitty/macos |"))
    expect(staleRow).toContain("| source-unknown |")
    expect(staleRow).toContain("older-kitty")
    expect(staleRow).toContain(`older suite ${oldSuite}`)
    expect(staleRow).toContain("reviewed-kitty-inconclusive")

    writeFileSync(
      join(root, "run.ts"),
      'import { handleReport } from "./packages/admin/src/report.ts"; await handleReport()\n',
    )

    const corruptPath = join(root, "content", "probes-libs", "corrupt.json")
    writeFileSync(corruptPath, "{")
    const corrupt = invoke()
    expect(corrupt.error).toBeUndefined()
    expect(corrupt.status, corrupt.stdout + corrupt.stderr).not.toBe(0)
    expect(corrupt.stdout + corrupt.stderr).toContain(corruptPath)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

// @failure A piped report loses its tail: the feature matrix or the sections after it are
// clipped, so the command exits 0 with an apparently complete report missing its counts.
// @level l2 @consumer Terminfo administration reports read through a pipe (#30909).
test("a long report keeps every row and its last section on a pipe", () => {
  const root = mkdtempSync(join(tmpdir(), "terminfo-report-long-"))
  try {
    stageRepo(root)
    const snapshot = probeSuiteSnapshot()
    const featureCount = 300
    const fixtureFeatures = Array.from(
      { length: featureCount },
      (_, index) => `fixture.feature-${String(index).padStart(3, "0")}`,
    )
    writeFileSync(
      join(root, "content", "features.json"),
      JSON.stringify(
        Object.fromEntries(
          fixtureFeatures.map((id) => [
            id,
            { name: id, slug: id.replaceAll(".", "-"), body: "fixture", probe: "fixture", baseline: "supported" },
          ]),
        ),
      ),
    )
    const manifest = {
      schemaVersion: 4 as const,
      probeHash: snapshot.probeHash,
      sourceRevision: "1".repeat(40),
      generatedAt: "2026-09-28T00:00:00.000Z",
      adapterVersion: snapshot.adapterVersion,
      catalogIds: fixtureFeatures,
      probes: { term: fixtureFeatures, lib: [], mux: [] },
    }
    writeFileSync(join(root, "content", "suites", snapshot.probeHash + ".json"), JSON.stringify(manifest))
    const draft = initializeRunDraft({
      runId: "long-kitty",
      sourceRevision: "2".repeat(40),
      manifest,
      source: { kind: "live" },
      intendedSubject: { kind: "term", id: "kitty", version: "0.46.2" },
    })
    draft.subject = {
      kind: "term",
      id: "kitty",
      version: "0.46.2",
      os: "macos",
      osVersion: "25.4.0",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    draft.identity = "verified"
    draft.measuredAt = "2026-09-28T12:00:00.000Z"
    draft.origin = { kind: "collector" }
    draft.rawReplies = { "device.primary-da": "\x1b[?62;52;c", "device.xtversion": "kitty(0.46.2)" }
    const run = finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
    const runPath = join(root, "content", "probes-apps", "long.json")
    const runBytes = JSON.stringify(run)
    writeFileSync(runPath, runBytes)
    writeFileSync(
      join(root, "content", "interpretations.json"),
      JSON.stringify([
        {
          id: "review-long",
          runId: run.runId,
          runSha256: createHash("sha256").update(runBytes).digest("hex"),
          reviewer: "reviewer",
          reason: "checked captured identity",
          scope: {
            target: { kind: "app", id: "kitty" },
            versions: [run.subject.version, run.subject.version],
            suites: [run.suiteId, run.suiteId],
          },
          sources: [runPath],
          supersedes: [],
          verifiesIdentity: true,
          reviewed: true,
        },
      ]),
    )

    const invoked = spawnSync(process.execPath, [join(root, "run.ts")], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(invoked.error).toBeUndefined()
    expect(invoked.status, invoked.stdout + invoked.stderr).toBe(0)
    const plain = invoked.stdout.replace(/\x1b\[[0-9;]*m/g, "")
    const lastFeature = fixtureFeatures[fixtureFeatures.length - 1]!
    const rows = fixtureFeatures.filter((id) => plain.split("\n").some((line) => line.trimStart().startsWith(id)))
    expect(rows).toHaveLength(featureCount)
    const tail = plain.slice(plain.indexOf(lastFeature))
    expect(tail).toContain("Observation reasons and notes")
    expect(tail).toContain("Excluded runs:")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// #39483: library app-only cells must print an explicit APP-ONLY token, summary count, and App only note,
// never their underlying raw status (YES/UNTEST/TODO).
test("report renders library app-only cells as APP-ONLY with summary count and note (#39483)", async () => {
  const appOnlyReason = "OS input reaches only an app window"
  const catalogIds = ["sgr.bold", "input.xtest-key", "input.xtest-click", "input.xtest-wheel"]
  const manifest = {
    schemaVersion: 4 as const,
    probeHash: "report-app-only",
    sourceRevision: "3".repeat(40),
    adapterVersion: "4",
    catalogIds,
    probes: { term: [], lib: catalogIds, mux: [] },
  }
  const draft = initializeRunDraft({
    runId: "lib-app-only-run",
    sourceRevision: manifest.sourceRevision,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "lib", id: "xtermjs" },
  })
  const startedAt = "2026-11-29T12:00:00.000Z"
  const attempt = { scope: "probe", startedAt }
  const rawStatuses: Record<string, "supported" | "untestable" | "probe-todo"> = {
    "sgr.bold": "supported",
    "input.xtest-key": "supported",
    "input.xtest-click": "untestable",
    "input.xtest-wheel": "probe-todo",
  }
  const bytes = JSON.stringify({
    ...draft,
    subject: {
      kind: "lib",
      id: "xtermjs",
      version: "5.5.0",
      os: "linux",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "verified",
    runtimeIdentity: {
      kind: "js",
      runtimeFormat: "js",
      engineVersion: "5.5.0",
      resolvedPath: "node_modules/@xterm/headless/lib-headless/xterm-headless.js",
      adapterVersion: "0.11.0",
      termlessRevision: "3".repeat(40),
      integrity: { kind: "registry", lockIntegrity: "sha512-test" },
    },
    measuredAt: startedAt,
    origin: { kind: "collector" },
    rawReplies: {
      "sgr.bold": "OK",
      "input.xtest-key": "OK",
      "collector.selection": JSON.stringify({ ids: catalogIds }),
      "collector.collectionAttempt": JSON.stringify({ ids: catalogIds, startedAt, result: "completed" }),
    },
    assertions: [
      {
        featureId: "sgr.bold",
        kind: "positive",
        assertionType: "query_reply",
        rawReplyRef: "sgr.bold",
        expected: "OK",
        observed: "OK",
      },
      {
        featureId: "input.xtest-key",
        kind: "positive",
        assertionType: "query_reply",
        rawReplyRef: "input.xtest-key",
        expected: "OK",
        observed: "OK",
      },
    ],
    results: draft.results.map((result) => {
      const status = rawStatuses[result.featureId] ?? "probe-todo"
      return {
        featureId: result.featureId,
        status,
        ...(status === "untestable" && {
          reason: "raw untestable reason",
          criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
        }),
        ...(status === "probe-todo" && { reason: "not collected" }),
        ...(status === "supported" && { assertionType: "query_reply", rawReplyRef: result.featureId }),
        attempt,
        tests: [
          {
            id: status === "untestable" ? "declared-untestable" : "criterion",
            status,
            attempt,
            ...(status === "untestable" && { reason: "raw untestable reason" }),
            ...(status === "supported" && {
              assertionRefs: [result.featureId === "sgr.bold" ? 0 : 1],
              rawReplyRef: result.featureId,
            }),
          },
        ],
      }
    }),
  })
  const parsed = parseRun(
    "content/probes-libs/xtermjs.json",
    bytes,
    catalogIds,
    new Map([[manifest.probeHash, manifest]]),
  )
  const appOnly = new Map([
    ["input.xtest-key", { reason: appOnlyReason }],
    ["input.xtest-click", { reason: appOnlyReason }],
    ["input.xtest-wheel", { reason: appOnlyReason }],
  ])
  const projection = projectResults([parsed], catalogIds, { currentProbeHash: manifest.probeHash, appOnly }, [])
  const plain = (await renderReport(projection, catalogIds)).replace(/\x1b\[[0-9;]*m/g, "")
  const matrix = plain.split("Feature comparison")[1]?.split("Observation reasons and notes")[0] ?? ""
  const tokenFor = (id: string) => {
    const line = matrix.split("\n").find((row) => row.trimStart().startsWith(id))
    return line?.slice(id.length).trim()
  }
  expect(tokenFor("sgr.bold")).toBe("YES")
  expect(tokenFor("input.xtest-key")).toBe("APP-ONLY")
  expect(tokenFor("input.xtest-click")).toBe("APP-ONLY")
  expect(tokenFor("input.xtest-wheel")).toBe("APP-ONLY")
  expect(plain).toContain("APP-ONLY App only")
  expect(plain).toContain("3 app only")
  expect(plain).toContain(`C1 input.xtest-key: App only: ${appOnlyReason}`)
  expect(plain).not.toContain("raw untestable reason")
})
