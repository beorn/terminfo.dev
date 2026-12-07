/**
 * @failure The Release 1 re-collection would silently drop a context that has no route (Windows, or
 *   an engine the Termless manifest stops exporting), hand a row a launcher flag the launcher does
 *   not accept (kitty takes `--preset baseline|current`, never the launcher's default, and a
 *   clipboard override names a profile the launcher declares), or lose a private run's actual
 *   suite, source, delegated identity or collection attempt. Missing routes remain named.
 *   Collector output failures must retain the pass ledger and raw files already collected.
 * @level l2
 * @consumer Private collection census, custody and attempt reporting (scripts/release1-collection.ts)
 * @reach fs-walk vendor/terminfo.dev/content/** vendor/terminfo.dev/.github/workflows/**
 * @reach fs-read vendor/terminfo.dev/content/artifacts/**
 * @testonly none
 */
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync, spawnSync } from "node:child_process"
import * as childProcesses from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  copyFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { selectAppProbes } from "../packages/terminfo.dev/src/probes/unified.ts"
import { describe, expect, it, vi } from "vitest"
import { parse, stringify } from "yaml"
import * as catalog from "@terminfo/catalog"
import { parseJsonStrict, parseRun, parseSuiteManifest } from "@terminfo/run-parser"
import * as versions from "../packages/admin/versions.ts"
import * as headless from "../packages/probes/collect-headless.ts"
import { saveDaemonProbeRun } from "../packages/terminfo.dev/src/daemon-client.ts"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { loadStoredRuns, prepareCollectedRun, writePreparedRun } from "../packages/admin/corpus-placement.ts"
import {
  ENVIRONMENT_GROUP_IDS,
  initializeRunDraft,
  SOURCE_NEGATIVE_REVIEW,
  textQualificationFixtures,
  readCollectorSelection,
  readCollectorAttempt,
  type RunDraft,
  type CapturedRunDraft,
  type AppLaunchReceipt,
} from "@terminfo/probe-defs"
import {
  assertHostedWindowCustody,
  assertOwnedTransportApplies,
  ownedRowVerdict,
  assertOwnedRowsStartable,
  childExitWords,
  collectPass,
  collectionRoutes,
  ownedAppCommand,
  ownedAppRunsDirectory,
  readOwnedAppTransportProof,
  release1Census,
  type CollectionContext,
} from "./release1-collection.ts"

/** The publisher's factual checks and its write, without placement-checks.ts's downgrade and index checks (#37256). */
const placeCollectedRun = async (...args: Parameters<typeof prepareCollectedRun>): Promise<string> =>
  writePreparedRun(await prepareCollectedRun(...args)).destination

// Replace only the external terminal process owner; parsing and classification remain real.
vi.mock("../packages/probes/collect-headless.ts", () => ({ collectHeadlessRuns: vi.fn() }))
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>()
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) }
})

/** The five Linux app rows the launcher serves, in the bar's order. */
const LINUX_APP_IDS = ["kitty", "ghostty", "wezterm", "alacritty", "xterm"] as const

const census = (engineBackends: readonly string[] = ENGINE_BACKENDS) => release1Census(engineBackends)

/** The committed corpus this repository ships, as the CLI reads it. */
const CONTENT = join(dirname(fileURLToPath(import.meta.url)), "..", "content")
// Recorded xterm.js identity only; current test runs start with explicit TODO results.
// No historical outcomes or inferred provenance are promoted into current measurements.
const specimen = {
  subject: {
    kind: "lib",
    id: "xtermjs",
    version: "6.0.0",
    os: "linux",
    osVersion: "7.0.0-34-generic",
    outerTerminal: null,
    mux: null,
    config: "80x24 default Termless backend",
    permissions: null,
  },
  measuredAt: "2026-10-11T00:54:25.889Z",
  runtimeIdentity: {
    kind: "js",
    adapterVersion: "0.10.2",
    termlessRevision: "4b39770c169ec393cfd6ec7f59110e91c9c9d0c5",
    resolvedPath: "node_modules/.bun/@xterm+headless@6.0.0/node_modules/@xterm/headless/lib-headless/xterm-headless.js",
    integrity: {
      kind: "registry",
      lockIntegrity: "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==",
    },
    runtimeFormat: "js",
    engineVersion: "6.0.0",
  },
} as const
// The suite this tree's writer derives, so a catalogue change (#38699 added three rows; #38743 added two rows) cannot leave the specimen
// draft on a frozen suite the collector no longer writes.
const currentManifest = await versions.derivedSuiteManifest()
// A frozen suite this tree no longer derives, for the cases that must start from a different suite.
const frozenManifestPath = join(CONTENT, "suites", "4b01b0117e18.json")
const frozenManifest = parseSuiteManifest(frozenManifestPath, readFileSync(frozenManifestPath, "utf8"))
if (currentManifest.schemaVersion !== 4 || !currentManifest.catalogIds) {
  throw new Error("Collection fixture requires the committed schema-4 catalogue")
}

/** The Termless manifest's engine names, as a fixture: the census takes them in, it never guesses. */
const ENGINE_BACKENDS = [
  "alacritty",
  "ghostty",
  "ghostty-native",
  "kitty",
  "libvterm",
  "vt100",
  "vt100-rust",
  "vt220",
  "vterm",
  "wezterm",
  "xtermjs",
]

// Refusal must precede filesystem effects; census and private-success cases never used repository output.
it("refuses repository output before creating any directory", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "collection-output-refusal-"))
  const repositoryScratch = join(dirname(CONTENT), basename(scratch))
  const output = join(repositoryScratch, "not-created")
  try {
    expect(existsSync(repositoryScratch)).toBe(false)
    await expect(collectPass(output)).rejects.toThrow(/output must be private, outside the source repository/)
    expect(existsSync(repositoryScratch)).toBe(false)
  } finally {
    // Only this fixture's unique scratch path; no source input is edited or removed.
    rmSync(repositoryScratch, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
})

// 41607: vi.spyOn replaces the one module-wide collectHeadlessRuns, so a pass that outlives its
// row (a timeout) calls the NEXT row's mock — whose "remove" branch deletes that row's own suite
// input. Each foreign-attempt row's mock therefore answers only output under its own directory.
function assertOwnRowOutput(row: string, directory: string, output: string): void {
  const inside = relative(directory, output)
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error(
      `row "${row}": collector called for ${output}, outside this row's ${directory}; an earlier row's pass outlived its row`,
    )
  }
}

it("refuses a leaked earlier row's collector call by name and leaves the next row's input intact", async () => {
  const earlier = mkdtempSync(join(tmpdir(), "terminfo-development-pass-"))
  const next = mkdtempSync(join(tmpdir(), "terminfo-development-pass-"))
  const nextInput = join(next, "suite-input.ts")
  writeFileSync(nextInput, "next row's private suite input")
  // The next row's mock, shaped like the "remove" row: it deletes its own input once it runs.
  const nextRowCollector = async (output: string) => {
    assertOwnRowOutput("matching-suite after remove", next, output)
    rmSync(nextInput)
  }
  try {
    await expect(nextRowCollector(join(earlier, "first-pass"))).rejects.toThrow(
      `row "matching-suite after remove": collector called for ${join(earlier, "first-pass")}, outside this row's ${next}`,
    )
    expect(readFileSync(nextInput, "utf8")).toBe("next row's private suite input")
    await nextRowCollector(join(next, "first-pass"))
    expect(existsSync(nextInput)).toBe(false)
  } finally {
    rmSync(earlier, { recursive: true, force: true })
    rmSync(next, { recursive: true, force: true })
  }
})

// The census-only cases cannot prove that collection preserves its shared owner's resource error.
it("propagates an unsupported catalog kind from the census owner before dispatch", async () => {
  const terminals = { ...catalog.loadTerminals(CONTENT) }
  const kitty = terminals.kitty
  if (!kitty) throw new Error("The committed catalog fixture must contain kitty")
  terminals.kitty = { ...kitty }
  Reflect.set(terminals.kitty, "kind", "unsupported-fixture")
  const load = vi.spyOn(catalog, "loadTerminals").mockReturnValue(terminals)
  const directory = mkdtempSync(join(tmpdir(), "collection-unsupported-kind-"))
  const collector = vi.mocked(headless.collectHeadlessRuns)
  collector.mockClear()
  try {
    await expect(collectPass(directory)).rejects.toThrow(
      'kitty: kind "unsupported-fixture" is not a term, mux or lib subject',
    )
    expect(collector).not.toHaveBeenCalled()
  } finally {
    load.mockRestore()
    rmSync(directory, { recursive: true, force: true })
  }
})

// The dispatch boundary must use the CURRENT in-memory suite, even when the corpus already
// declares the returned run's old suite. Projection parity does not cover this collection seam.
it.each([
  ["different", "none"],
  ["matching", "none"],
  ["matching", "rewrite"],
  ["matching", "remove"],
  ["matching", "blocked-hosted"],
  ["matching", "blocked-macos"],
  ["matching", "text-qualified"],
  ["matching", "text-missing"],
  ["matching", "text-modified"],
  ["matching", "selected"],
  ["matching", "hosted-selected"],
  ["matching", "hosted-one-os"],
  ["matching", "hosted-contexts"],
  ["matching", "hosted-census-one"],
  ["matching", "hosted-ref-main"],
  ["matching", "hosted-ref-tag"],
  ["matching", "hosted-ref-collision"],
  ["matching", "hosted-ref-lightweight-tag"],
  ["matching", "hosted-ref-missing"],
  ["matching", "hosted-ref-mismatch"],
  ["matching", "cohort-active-queued"],
  ["matching", "cohort-active-in_progress"],
  ["matching", "cohort-active-requested"],
  ["matching", "cohort-active-waiting"],
  ["matching", "cohort-active-pending"],
  ["matching", "cohort-active-pagination"],
  ["matching", "cohort-source-mismatch"],
  ["matching", "cohort-completed"],
  ["matching", "cohort-failed-watch"],
  ["matching", "cohort-failed-timing"],
  ["matching", "cohort-invalid-jobs"],
  ["matching", "cohort-wrong-run"],
  ["matching", "cohort-wrong-attempt"],
  ["matching", "cohort-wrong-source"],
  ["matching", "cohort-wrong-ref"],
  ["matching", "cohort-wrong-event"],
  ["matching", "cohort-wrong-workflow"],
  ["matching", "completed-collector-error"],
  ["matching", "empty-selection"],
  ["matching", "linux-prestart"],
  ["matching", "linux-poststart"],
  ["matching", "linux-poststart-capture"],
  ["matching", "linux-poststart-final"],
  ["matching", "linux-poststart-artifact"],
  ["matching", "macos-poststart"],
  ["matching", "macos-prestart"],
  ["matching", "macos-untrusted"],
  ["matching", "empty-probes"],
] as const)(
  "retains a private %s-suite foreign-attempt artifact after %s without current admission",
  async (suite, inputChange) => {
    const cohort = inputChange.startsWith("cohort-")
    const directory = mkdtempSync(join(tmpdir(), "terminfo-development-pass-"))
    const input = join(directory, "suite-input.ts")
    writeFileSync(input, "original private suite input")
    const original = join(directory, "original-current-run.json")
    const draft = initializeRunDraft({
      runId: "foreign-retained-attempt",
      sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: dirname(CONTENT), encoding: "utf8" }).trim(),
      manifest: { ...(suite === "different" ? frozenManifest : currentManifest), schemaVersion: 4 },
      source: { kind: "live" },
      intendedSubject: { kind: "lib", id: "xtermjs" },
    })
    Object.assign(draft, specimen, { identity: "unverified", origin: { kind: "collector" } })
    const raw = finalizeCollectedDraft(draft as CapturedRunDraft)
    const bytes = JSON.stringify(raw)
    writeFileSync(original, bytes)
    const originalBytes = readFileSync(original, "utf8")
    const sourceRef =
      inputChange === "hosted-ref-tag" || inputChange === "hosted-ref-lightweight-tag"
        ? "fixture-tag"
        : inputChange.startsWith("hosted-ref-") || cohort
          ? "main"
          : undefined
    const catalogSelection =
      inputChange === "hosted-census-one"
        ? vi.spyOn(catalog, "loadTerminals").mockReturnValue(
            Object.fromEntries(
              Object.entries(catalog.loadTerminals(CONTENT)).map(([id, terminal]) => [
                id,
                // Terminal.app is owned (33963) and cannot be hosted, so the one-live-app census
                // case keeps a hosted terminal live instead: the point is one dispatched row.
                id === "ghostty" ? terminal : { ...terminal, historical: true },
              ]),
            ),
          )
        : undefined
    const textCase = inputChange.startsWith("text-")
    // A current writer snapshot supplies this synthetic tree; no historical declaration is enriched.
    const currentSnapshot = versions.probeSuiteSnapshot()
    const snapshot =
      suite !== "different"
        ? vi.spyOn(versions, "probeSuiteSnapshot").mockReturnValue({
            ...currentSnapshot,
            probeHash: raw.probeHash,
            sourcePaths: [relative(dirname(CONTENT), input)],
          })
        : undefined
    let completedDraftBytes: string | undefined
    const collector = vi
      .spyOn(headless, "collectHeadlessRuns")
      .mockImplementation(async (_selectors, output, initializations) => {
        if (!output) throw new Error("collection requires a private output directory")
        assertOwnRowOutput(`${suite}-suite after ${inputChange}`, directory, output)
        mkdirSync(output, { recursive: true })
        const raw = join(output, "xtermjs.json")
        writeFileSync(raw, bytes)
        if (inputChange === "completed-collector-error") {
          const handed = initializations?.get("xtermjs")
          if (!handed) throw new Error("Expected delegated headless draft")
          handed.draft.rawReplies["collector.collectionAttempt"] = JSON.stringify({
            ids: ["sgr.bold"],
            startedAt: "2026-10-29T07:01:02.000Z",
            result: "completed",
            hostInputs: { "pixel-geometry": "not-supplied" },
          })
          completedDraftBytes = JSON.stringify(handed.draft)
          writeFileSync(handed.path, completedDraftBytes)
        }
        // Use a private source canary: the failure must not delete or rewrite a real checkout input.
        if (inputChange === "remove") rmSync(input)
        if (inputChange === "rewrite") writeFileSync(input, "changed private suite input")
        if (inputChange === "blocked-hosted") writeFileSync(join(dirname(output), "hosted"), "private obstruction")
        if (inputChange === "blocked-macos") {
          mkdirSync(join(dirname(output), "hosted"))
          writeFileSync(join(dirname(output), "hosted", "macos"), "private obstruction")
        }
        return { directory: output, requested: ENGINE_BACKENDS, runs: [raw], failures: [] }
      })
    // The real launcher owns containers and receipts. Its process boundary is replaced here;
    // a failed Kitty launch and other malformed raw outputs must remain separate, retained failures.
    let actualRoutePath: string | undefined
    let actualRouteBytes: string | undefined
    let actualRouteRunId: string | undefined
    let launcherErrorPath: string | undefined
    let launcherErrorBytes: string | undefined
    const actualStartedAt = "2026-10-29T07:01:02.000Z"
    const actualError = "original Linux fixture collector failure"
    const macosContexts = ["ghostty", "cursor", "com.microsoft.VSCode", "cmux", "alacritty", "wezterm"]
    const hostedDrafts = new Map<string, { path: string; bytes: string }>()
    const SCREEN_SUPPLEMENT_ERROR = "Mux target differs from the verified mux attachment"
    let screenSupplementDraftPath: string | undefined
    const launcher = vi.spyOn(childProcesses, "spawnSync").mockImplementation((command, args, options) => {
      if (!Array.isArray(args)) throw new Error("expected explicit Linux launcher argv")
      const stdio = options?.stdio
      const respond = (stdout: string, status = 0) => {
        if (Array.isArray(stdio) && typeof stdio[1] === "number") writeSync(stdio[1], stdout)
        return { pid: 1, output: [], stdout: "", stderr: "", status, signal: null }
      }
      if (inputChange === "linux-prestart" && command === "bash") return respond("prerequisite failed", 1)
      if (inputChange.startsWith("linux-poststart") && command === "bash") {
        const output = args.at(-1)
        if (typeof output !== "string") throw new Error("Expected Linux fixture output")
        const draftPath = join(dirname(dirname(output)), "first-pass", "term-alacritty-linux.draft.json")
        const draft = JSON.parse(readFileSync(draftPath, "utf8")) as RunDraft
        actualRouteRunId = draft.runId
        expect(options?.env?.TERMINFO_CAPTURE_RUN_ID).toBe(draft.runId)
        expect(options?.env?.TERMINFO_SOURCE_REVISION).toBe(draft.sourceRevision)
        expect(readCollectorSelection(draft.rawReplies)).toEqual({ ids: ["sgr.bold"] })
        draft.rawReplies["collector.collectionAttempt"] = JSON.stringify({
          ids: ["sgr.bold"],
          result: "failed",
          startedAt: actualStartedAt,
          error: actualError,
        })
        draft.rawReplies["collector.failure"] = actualError
        const raw = join(output, "fixture-run", "raw")
        mkdirSync(join(raw, "artifacts"), { recursive: true })
        actualRoutePath = join(
          raw,
          inputChange === "linux-poststart-capture"
            ? "v3-capture.json"
            : inputChange === "linux-poststart-final"
              ? "v3-run.json"
              : inputChange === "linux-poststart-artifact"
                ? `artifacts/${draft.runId}.draft.json`
                : "v3-run.draft.json",
        )
        actualRouteBytes = JSON.stringify(draft)
        writeFileSync(actualRoutePath, actualRouteBytes)
        if (inputChange === "linux-poststart-artifact") {
          // Failed HTTP captures retain the delegated producer draft beside their error response.
          launcherErrorPath = join(raw, "v3-capture.json")
          launcherErrorBytes = JSON.stringify({ name: "Error", error: actualError })
          writeFileSync(launcherErrorPath, launcherErrorBytes)
        }
        return respond("fixture collector started then failed", 17)
      }
      if (command === "git") {
        if (args[0] === "symbolic-ref") return respond(sourceRef ? "" : "fixture-collection\n", sourceRef ? 1 : 0)
        if (args[0] === "ls-remote") {
          const refs =
            inputChange === "hosted-ref-tag"
              ? [`${"f".repeat(40)}\trefs/tags/fixture-tag`, `${raw.sourceRevision}\trefs/tags/fixture-tag^{}`]
              : inputChange === "hosted-ref-lightweight-tag"
                ? [`${raw.sourceRevision}\trefs/tags/fixture-tag`]
                : inputChange === "hosted-ref-collision"
                  ? [`${"e".repeat(40)}\trefs/tags/main`, `${raw.sourceRevision}\trefs/heads/main`]
                  : inputChange === "hosted-ref-missing"
                    ? []
                    : [
                        `${inputChange === "hosted-ref-mismatch" || inputChange === "cohort-source-mismatch" ? "0".repeat(40) : raw.sourceRevision}\trefs/heads/${sourceRef ?? "fixture-collection"}`,
                      ]
          return respond(refs.filter((line) => args.includes(line.split("\t")[1])).join("\n") + "\n")
        }
        throw new Error(`unexpected Git command ${args.join(" ")}`)
      }
      if (command === "gh") {
        if (args[0] === "api") {
          expect(args).toContain("--paginate")
          expect(args).toContain("--slurp")
          const endpoint = args.find((argument) => String(argument).startsWith("repos/"))
          expect(endpoint).toContain("repos/beorn/terminfo.dev/actions/workflows/macos-measurement.yml/runs?")
          const query = new URLSearchParams(String(endpoint).split("?")[1])
          expect(query.get("branch")).toBe("main")
          expect(query.get("per_page")).toBe("100")
          expect(query.has("head_sha")).toBe(false)
          const status = query.get("status")
          const active =
            inputChange === `cohort-active-${status}` ||
            (inputChange === "cohort-active-pagination" && status === "pending")
          const pages = [
            { workflow_runs: [] },
            { workflow_runs: active ? [{ id: 8000, status, head_sha: "a".repeat(40) }] : [] },
          ]
          return respond(JSON.stringify(pages))
        }
        if (args[0] === "workflow") {
          return respond(
            `https://github.com/beorn/terminfo.dev/actions/runs/${args[2] === "macos-measurement.yml" ? "9001" : "9002"}\n`,
          )
        }
        const mac = args[2] === "9001"
        if (args[1] === "view") {
          const timing = args.includes("--attempt")
          if (timing && inputChange === "cohort-failed-timing") {
            if (Array.isArray(stdio) && typeof stdio[2] === "number") writeSync(stdio[2], "timing API unavailable")
            return respond("timing query failed", 1)
          }
          return respond(
            JSON.stringify({
              headSha:
                suite === "different" || (timing && inputChange === "cohort-wrong-source")
                  ? "0".repeat(40)
                  : raw.sourceRevision,
              headBranch: timing && inputChange === "cohort-wrong-ref" ? "other" : (sourceRef ?? "fixture-collection"),
              event: timing && inputChange === "cohort-wrong-event" ? "push" : "workflow_dispatch",
              workflowName:
                timing && inputChange === "cohort-wrong-workflow"
                  ? "other"
                  : mac
                    ? "macos-measurement"
                    : "windows-measurement",
              ...(cohort && {
                databaseId: timing && inputChange === "cohort-wrong-run" ? 9009 : 9001,
                attempt: timing && inputChange === "cohort-wrong-attempt" ? 3 : 2,
              }),
              ...(timing && {
                jobs: (inputChange === "cohort-invalid-jobs"
                  ? [
                      { startedAt: null, completedAt: "2026-11-05T03:22:00Z" },
                      { startedAt: "malformed", completedAt: "2026-11-05T03:22:00Z" },
                      { startedAt: "2026-11-05T03:22:01Z", completedAt: "2026-11-05T03:22:00Z" },
                      { startedAt: "2026-11-05T03:22:00Z", completedAt: "2026-11-05T03:22:00Z", conclusion: "skipped" },
                      { startedAt: "2026-11-05T03:17:16Z", completedAt: "0001-01-01T00:00:00Z" },
                      { startedAt: "2026-02-30T03:17:16Z", completedAt: "2026-03-02T03:22:00Z" },
                    ]
                  : [{ startedAt: "2026-11-05T03:17:16Z", completedAt: "2026-11-05T03:22:00Z" }]
                ).map((job, index) => ({
                  databaseId: 127025869216 + index,
                  name: `measure fixture ${index}`,
                  status: "completed",
                  conclusion: "failure",
                  ...job,
                })),
              }),
            }),
          )
        }
        if (args[1] === "watch") {
          return respond(
            "workflow fixture result",
            inputChange.startsWith("macos-") ||
              inputChange === "cohort-failed-watch" ||
              inputChange === "cohort-failed-timing"
              ? 1
              : mac
                ? 0
                : 1,
          )
        }
        if (args[1] === "download") {
          const artifacts = args[args.indexOf("--dir") + 1]
          if (typeof artifacts !== "string") throw new Error("expected hosted artifact output directory")
          // The foreign-attempt cases deliberately retain an old Terminal.app artifact too; it is
          // historical downloaded evidence, never a context admitted to the current hosted matrix.
          for (const id of mac
            ? ["terminal-app", "ghostty", "alacritty", "wezterm", "cursor", "com.microsoft.VSCode", "cmux"]
            : ["windows-terminal", "alacritty"]) {
            const folder = join(artifacts, `${mac ? "macos" : "win32"}-${id}-${args[2]}-${cohort ? 2 : 1}`)
            mkdirSync(folder, { recursive: true })
            if (inputChange.startsWith("macos-") && macosContexts.includes(id)) {
              // The real six-context failure retained completed drafts after canonical output failed.
              // A job-start marker alone is deliberately insufficient evidence of a collector start.
              writeFileSync(join(folder, "job-start.json"), JSON.stringify({ phase: "job-start" }))
              if (inputChange !== "macos-prestart") {
                const draft = JSON.parse(
                  readFileSync(
                    join(dirname(dirname(dirname(artifacts))), "first-pass", `term-${id}-macos.draft.json`),
                    "utf8",
                  ),
                ) as RunDraft
                const delegatedRunId = draft.runId
                draft.rawReplies["collector.collectionAttempt"] = JSON.stringify({
                  ids: ["sgr.bold"],
                  startedAt: actualStartedAt,
                  result: "completed",
                })
                if (inputChange === "macos-untrusted") draft.runId = "another-delegated-run"
                const output = join(folder, "artifacts")
                mkdirSync(output)
                const path = join(output, `${delegatedRunId}.draft.json`)
                const bytes = JSON.stringify(draft)
                writeFileSync(path, bytes)
                hostedDrafts.set(id, { path, bytes })
                writeFileSync(join(folder, "collector-exit"), "1\n")
                writeFileSync(
                  join(folder, "collector.log"),
                  "phase=collector-invoked\nphase=collector-exited status=1\n",
                )
              }
            } else writeFileSync(join(folder, "run.json"), "{}")
            // 30035: exercise the actual development collection boundary, including its retained bytes.
            // The recipe itself is tested independently; this case proves the caller passes verified context.
            if (textCase && id === "ghostty") {
              const fixtureRows = textQualificationFixtures(4, 12)
              if (typeof fixtureRows === "string") throw new Error(fixtureRows)
              const artifactsDirectory = join(folder, "artifacts")
              mkdirSync(artifactsDirectory)
              const refs = new Set<string>()
              let capturedAt = 0
              const frame = (rows: readonly string[], role: "control" | "target") => {
                const bytes = Buffer.from(rows.join("\n"), "utf8")
                const ref = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
                refs.add(ref)
                writeFileSync(join(artifactsDirectory, `${ref.slice(7)}.txt`), bytes)
                return {
                  kind: "text-cells",
                  role,
                  ref,
                  capturedAt: ++capturedAt,
                  label: role,
                  cellDigest: ref,
                  frameDigest: ref,
                  cellRectangle: { top: 1, left: 1, bottom: 4, right: 12 },
                }
              }
              const shapes = fixtureRows.map((entry) => ({
                shape: entry.shape,
                frames: [frame(entry.controlRows, "control"), frame(entry.targetRows, "target")],
              }))
              const frames = shapes[0]!.frames
              const featureId = "text.overwrite"
              const appRun = {
                ...raw,
                runId: "qualified-development-text",
                intendedSubject: { kind: "term", id },
                subject: {
                  kind: "term",
                  id,
                  version: "1.0.0",
                  os: "macos",
                  osVersion: null,
                  outerTerminal: null,
                  mux: null,
                  config: null,
                  permissions: null,
                },
                runtimeIdentity: undefined,
                provenance: undefined,
                identity: "unverified",
                origin: { kind: "collector" },
                rawReplies: { [featureId]: "retained comparison" },
                assertions: [
                  {
                    featureId,
                    kind: "positive",
                    assertionType: "buffer_state",
                    rawReplyRef: featureId,
                    expected: "characters",
                    observed: frames[1]!.ref,
                  },
                ],
                results: raw.results.map((result) =>
                  result.featureId === featureId
                    ? {
                        featureId,
                        status: "supported",
                        assertionType: "buffer_state",
                        attempt: { scope: "probe", startedAt: raw.measuredAt },
                        rawReplyRef: featureId,
                        frames,
                        tests: [
                          {
                            id: "text-qualification",
                            status: "supported",
                            attempt: { scope: "probe", startedAt: raw.measuredAt },
                          },
                          {
                            id: "criterion",
                            status: "supported",
                            attempt: { scope: "probe", startedAt: raw.measuredAt },
                            assertionRefs: [0],
                            rawReplyRef: featureId,
                          },
                        ],
                      }
                    : result,
                ),
                screenshotRefs: [],
                textSnapshotRefs: [...refs],
                textQualification: { version: 2, recipe: "macos-text-cells-v1", grid: { rows: 4, cols: 12 }, shapes },
              }
              writeFileSync(join(folder, "run.json"), JSON.stringify(appRun))
              const artifact = join(artifactsDirectory, `${[...refs][0]!.slice(7)}.txt`)
              if (inputChange === "text-missing") rmSync(artifact)
              if (inputChange === "text-modified") writeFileSync(artifact, "modified retained bytes")
            }
            writeFileSync(
              join(folder, "collector-bun.lock"),
              // Keep the lock failure on a hosted row; neither owned app downloads an artifact.
              id === "ghostty" && !textCase && !cohort && !inputChange.startsWith("macos-")
                ? "wrong lock"
                : readFileSync(join(CONTENT, "../bun.lock")),
            )
            writeFileSync(
              join(folder, "collector-build.json"),
              JSON.stringify({
                collectorRevision: raw.sourceRevision,
                probeHash: raw.probeHash,
                bundleSha256: createHash("sha256").update("fixture collector bundle").digest("hex"),
              }),
            )
            writeFileSync(join(folder, "collector-bundle.mjs"), "fixture collector bundle")
          }
          return respond("downloaded fixture artifacts")
        }
        throw new Error(`unexpected GitHub command ${args.join(" ")}`)
      }
      const output = args.at(-1)
      if (typeof output !== "string") throw new Error("expected private Linux output directory")
      const isKitty = args.includes("kitty")
      if (basename(output) === "screen.truecolor-on") {
        // 33497: the real failed Screen supplement (run 2026-11-11T11-36-01-969Z) exited 2 after its collector
        // retained the delegated draft, attempt and prerequisite naming the cause under raw/artifacts.
        const draft = JSON.parse(
          readFileSync(
            join(dirname(dirname(output)), "first-pass", "mux-screen-linux.truecolor-on.draft.json"),
            "utf8",
          ),
        ) as RunDraft
        expect(options?.env?.TERMINFO_CAPTURE_RUN_ID).toBe(draft.runId)
        draft.rawReplies["collector.collectionAttempt"] = JSON.stringify({
          ids: ["sgr.fg.truecolor", "sgr.bg.truecolor", "extensions.truecolor"],
          result: "failed",
          startedAt: actualStartedAt,
          error: SCREEN_SUPPLEMENT_ERROR,
        })
        draft.rawReplies["collector.prerequisite"] = SCREEN_SUPPLEMENT_ERROR
        const artifacts = join(output, "fixture-run", "raw", "artifacts")
        mkdirSync(artifacts, { recursive: true })
        screenSupplementDraftPath = join(artifacts, `${draft.runId}.draft.json`)
        writeFileSync(screenSupplementDraftPath, JSON.stringify(draft))
      }
      if (!isKitty) {
        const raw = join(output, "fixture-run", "raw")
        mkdirSync(raw, { recursive: true })
        writeFileSync(join(raw, "v2-run.json"), "{}")
      }
      if (Array.isArray(stdio) && typeof stdio[2] === "number") writeSync(stdio[2], "launcher fixture diagnostic")
      return { pid: 1, output: [], stdout: "", stderr: "", status: isKitty ? 17 : 0, signal: null }
    })
    try {
      // AC1: the existing full-census fixture otherwise hides ignored context/probe selections.
      const selection = cohort
        ? { contexts: ["ghostty/macos"], ids: ["sgr.bold"] }
        : inputChange.startsWith("macos-")
          ? { contexts: macosContexts.map((id) => `${id}/macos`), ids: ["sgr.bold"] }
          : inputChange === "hosted-selected"
            ? { contexts: ["ghostty/macos", "windows-terminal/windows"], ids: ["sgr.bold"] }
            : inputChange === "hosted-one-os"
              ? { contexts: ["com.microsoft.VSCode/macos"], ids: ["sgr.bold"] }
              : inputChange === "hosted-contexts" || inputChange.startsWith("hosted-ref-")
                ? { contexts: ["ghostty/macos"] }
                : inputChange === "selected" || inputChange === "completed-collector-error"
                  ? { contexts: ["xtermjs/headless"], ids: ["sgr.bold"] }
                  : inputChange === "linux-prestart" || inputChange.startsWith("linux-poststart")
                    ? { contexts: ["alacritty/linux"], ids: ["sgr.bold"] }
                    : inputChange === "empty-selection"
                      ? { contexts: [], ids: [] }
                      : inputChange === "empty-probes"
                        ? { contexts: ["alacritty/linux"], ids: [] }
                        : undefined
      // Requirement: private release collection leaves corpus bytes untouched. The old admission
      // mocks could miss a direct corpus write, so compare the actual placement directories. The witness is
      // each file's size, inode and change time: any write, replace or rename moves ctime, which nothing can set
      // back. Hashing the bytes read the whole placed corpus twice (24k files, ~1.2 GB) and timed out (33989).
      const corpusSnapshot = () =>
        ["probes-apps", "probes-libs", "probes-mux", "artifacts", "suites"]
          .flatMap((dir) =>
            readdirSync(join(CONTENT, dir), { recursive: true, withFileTypes: true })
              .filter((entry) => entry.isFile())
              .map((entry) => {
                const path = join(entry.parentPath, entry.name)
                const { size, ino, ctimeNs } = statSync(path, { bigint: true })
                return [relative(CONTENT, path), `${String(size)}:${String(ino)}:${String(ctimeNs)}`]
              }),
          )
          .sort((a, b) => a[0]!.localeCompare(b[0]!))
      const beforeCorpus = suite === "matching" && inputChange === "none" ? corpusSnapshot() : undefined
      const pass = cohort
        ? await collectPass(directory, { runner: "local" }, selection, sourceRef, { cohort: true })
        : await collectPass(directory, { runner: "local" }, selection, sourceRef)
      if (!cohort) {
        expect(Object.hasOwn(pass, "hosted")).toBe(false)
        expect(
          launcher.mock.calls.some(
            ([command, args]) => command === "gh" && (args?.[0] === "api" || args?.includes("--attempt")),
          ),
        ).toBe(false)
        for (const [command, args] of launcher.mock.calls) {
          if (command === "gh" && args?.[1] === "view") {
            expect(args.at(-1)).toBe("headSha,headBranch,event,workflowName")
          }
        }
      }
      if (cohort) {
        const ghCalls = launcher.mock.calls.filter(([command]) => command === "gh").map(([, args]) => args!)
        const dispatches = ghCalls.filter((args) => args[0] === "workflow")
        expect(pass.contexts).toHaveLength(1)
        expect(pass.complete).toBe(false)
        if (inputChange === "cohort-source-mismatch") {
          expect(ghCalls).toEqual([])
          expect(pass.contexts[0]?.error).toContain("not measured source")
          return
        }
        const preflight = ghCalls.filter((args) => args[0] === "api")
        expect(preflight).toHaveLength(5)
        expect(
          preflight
            .map((args) =>
              new URLSearchParams(
                String(args.find((argument) => String(argument).startsWith("repos/"))).split("?")[1],
              ).get("status"),
            )
            .sort(),
        ).toEqual(["in_progress", "pending", "queued", "requested", "waiting"])
        const hosted = pass.hosted?.[0]
        expect(hosted).toMatchObject({
          workflow: "macos-measurement",
          ref: "refs/heads/main",
          sourceRevision: raw.sourceRevision,
          checkedAt: expect.any(String),
        })
        expect(Number.isFinite(Date.parse(hosted!.checkedAt))).toBe(true)
        if (inputChange.startsWith("cohort-active-")) {
          expect(dispatches).toEqual([])
          expect(ghCalls.every((args) => args[0] === "api")).toBe(true)
          expect(hosted?.activeRuns).toEqual([
            {
              id: 8000,
              status:
                inputChange === "cohort-active-pagination" ? "pending" : inputChange.slice("cohort-active-".length),
              headSha: "a".repeat(40),
            },
          ])
          expect(hosted).not.toHaveProperty("runId")
          const row = pass.contexts[0]!
          expect(row.status).toBe("not-started")
          expect(row.reason ?? row.error).toMatch(/active.*macos-measurement.*refs\/heads\/main.*8000/)
          expect(row.reason ?? row.error).toContain(hosted!.checkedAt)
          const retained = JSON.parse(readFileSync(row.rawRun!, "utf8")) as RunDraft
          expect(readCollectorAttempt(retained.rawReplies)?.startedAt).toBeUndefined()
          expect(retained.subject).toBeUndefined()
          expect(retained.results.every((result) => result.status === "probe-todo")).toBe(true)
          return
        }
        expect(dispatches).toHaveLength(1)
        expect(dispatches[0]).toContain("cohort=true")
        expect(hosted).toMatchObject({ runId: "9001", attempt: 2, activeRuns: [] })
        const timing = ghCalls.filter((args) => args[1] === "view" && args.includes("--attempt"))
        expect(timing).toHaveLength(1)
        expect(timing[0]?.slice(0, 3)).toEqual(["run", "view", "9001"])
        expect(timing[0]?.[timing[0].indexOf("--attempt") + 1]).toBe("2")
        expect(timing[0]?.at(-1)).toContain("jobs")
        expect(ghCalls.findIndex((args) => args === timing[0])).toBeGreaterThan(
          ghCalls.findIndex((args) => args[1] === "watch"),
        )
        expect(ghCalls.findIndex((args) => args[1] === "download")).toBeGreaterThan(
          ghCalls.findIndex((args) => args === timing[0]),
        )
        expect(
          readFileSync(
            join(pass.directory, "hosted", "macos", "artifacts", "macos-terminal-app-9001-2", "run.json"),
            "utf8",
          ),
        ).toBe("{}")
        expect(hosted?.receiptPath).toBe(join(pass.directory, "hosted", "macos", "jobs.stdout.log"))
        if (inputChange === "cohort-failed-watch" || inputChange === "cohort-failed-timing") {
          expect(pass.errors).toContain(
            `macos-measurement exited 1; logs retained at ${join(pass.directory, "hosted", "macos")}`,
          )
          expect(readFileSync(join(pass.directory, "hosted", "macos", "watch.stdout.log"), "utf8")).toBe(
            "workflow fixture result",
          )
        }
        if (inputChange === "cohort-failed-timing" || inputChange.startsWith("cohort-wrong-")) {
          expect(hosted?.unavailable).toEqual(expect.any(String))
          expect(hosted).not.toHaveProperty("jobs")
          expect(pass.errors).toContain(hosted!.unavailable)
          if (inputChange === "cohort-failed-timing") {
            expect(readFileSync(join(pass.directory, "hosted", "macos", "jobs.stderr.log"), "utf8")).toBe(
              "timing API unavailable",
            )
          }
        } else if (inputChange === "cohort-invalid-jobs") {
          expect(hosted?.jobs).toHaveLength(6)
          expect(
            hosted?.jobs?.every((job) => job.executionSeconds === null && typeof job.unavailable === "string"),
          ).toBe(true)
        } else {
          expect(hosted?.jobs).toEqual([
            {
              id: 127025869216,
              name: "measure fixture 0",
              status: "completed",
              conclusion: "failure",
              executionSeconds: 284,
            },
          ])
          const receipt = JSON.parse(readFileSync(hosted!.receiptPath!, "utf8")) as {
            jobs: Array<{ startedAt: string }>
          }
          expect(receipt.jobs[0]?.startedAt).toBe("2026-11-05T03:17:16Z")
        }
        return
      }
      if (beforeCorpus) expect(corpusSnapshot()).toEqual(beforeCorpus)
      if (inputChange === "hosted-census-one") {
        const dispatches = launcher.mock.calls.filter(([command, args]) => command === "gh" && args?.[0] === "workflow")
        expect(dispatches).toHaveLength(1)
        expect(dispatches[0]?.[1]).toContain(
          `context_matrix=${JSON.stringify({ include: [{ id: "ghostty", bundle: "/Applications/Ghostty.app" }] })}`,
        )
        expect(dispatches[0]?.[1]?.some((argument) => String(argument).startsWith("probe_ids="))).toBe(false)
        return
      }
      if (inputChange === "hosted-ref-mismatch" || inputChange === "hosted-ref-missing") {
        expect(
          launcher.mock.calls.filter(([command, args]) => command === "gh" && args?.[0] === "workflow"),
        ).toHaveLength(0)
        expect(pass.contexts[0]?.error ?? pass.contexts[0]?.reason).toContain("main")
        expect(pass.contexts[0]?.error ?? pass.contexts[0]?.reason).toContain(raw.sourceRevision)
        if (inputChange === "hosted-ref-missing") {
          expect(pass.contexts[0]?.error ?? pass.contexts[0]?.reason).toContain("no published revision")
        }
        return
      }
      if (inputChange.startsWith("macos-")) {
        expect(pass.contexts).toHaveLength(6)
        expect(pass.contexts.map((row) => row.status)).toEqual(
          Array(6).fill(inputChange === "macos-poststart" ? "failed" : "not-started"),
        )
        expect(headless.collectHeadlessRuns).not.toHaveBeenCalled()
        for (const row of pass.contexts) {
          const original = hostedDrafts.get(row.context.id)
          if (original) expect(readFileSync(original.path, "utf8")).toBe(original.bytes)
          if (inputChange === "macos-poststart") {
            expect(row.rawRun).toBe(original?.path)
            expect(row.error).toContain("exited 1")
            expect(row.error).toContain(join(row.directory!, "collector.log"))
            const retained = JSON.parse(readFileSync(row.rawRun!, "utf8")) as RunDraft
            expect(readCollectorAttempt(retained.rawReplies)?.startedAt).toBe(actualStartedAt)
            expect(retained.results.every((result) => result.status === "probe-todo")).toBe(true)
          }
          if (inputChange === "macos-untrusted") expect(row.reason).toContain("differs from delegated identity")
        }
        expect(pass.complete).toBe(false)
        return
      }
      if (selection && inputChange.startsWith("hosted-")) {
        // AC2: full-census fixtures pin omission, but cannot detect an ignored hosted subset.
        // Assert actual dispatch fields and original draft custody through the real coordinator.
        const calls = launcher.mock.calls.filter(([command, args]) => command === "gh" && args?.[0] === "workflow")
        const expectedOS = inputChange === "hosted-selected" ? ["macos", "windows"] : ["macos"]
        expect(calls).toHaveLength(expectedOS.length)
        expect(headless.collectHeadlessRuns).not.toHaveBeenCalled()
        expect(pass.selection).toEqual(selection)
        expect(pass.contexts.map((row) => `${row.context.id}/${row.context.os}`)).toEqual(selection.contexts)
        for (const os of expectedOS) {
          const contexts = pass.contexts.filter((row) => row.context.os === os)
          const ids = Object.fromEntries(
            contexts.map((row) => {
              const draft = JSON.parse(
                readFileSync(join(pass.directory, "first-pass", `term-${row.context.id}-${os}.draft.json`), "utf8"),
              ) as RunDraft
              const expectedIds = selection.ids ?? versions.probeSuiteSnapshot().probes.term
              expect(readCollectorSelection(draft.rawReplies)).toEqual({ ids: expectedIds })
              return [row.context.id, draft.runId]
            }),
          )
          const rows = contexts.map((row) =>
            os === "windows"
              ? { id: row.context.id }
              : {
                  id: row.context.id,
                  bundle:
                    row.context.id === "ghostty" ? "/Applications/Ghostty.app" : "/Applications/Visual Studio Code.app",
                },
          )
          expect(launcher).toHaveBeenCalledWith(
            "gh",
            [
              "workflow",
              "run",
              `${os}-measurement.yml`,
              "--repo",
              "beorn/terminfo.dev",
              "--ref",
              `refs/${inputChange === "hosted-ref-tag" || inputChange === "hosted-ref-lightweight-tag" ? "tags" : "heads"}/${sourceRef ?? "fixture-collection"}`,
              "--field",
              `capture_run_ids=${JSON.stringify(ids)}`,
              "--field",
              `context_matrix=${JSON.stringify({ include: rows })}`,
              "--field",
              `probe_ids=${JSON.stringify(selection.ids ?? versions.probeSuiteSnapshot().probes.term)}`,
            ],
            expect.anything(),
          )
        }
        expect(pass.complete).toBe(false)
        expect(readFileSync(original, "utf8")).toBe(originalBytes)
        return
      }
      if (selection) {
        // AC1: a local-only selection must not start either hosted matrix.
        // Checking the headless argv alone missed these unrelated workflow dispatches.
        expect(
          vi
            .mocked(childProcesses.spawnSync)
            .mock.calls.filter(([command, args]) => command === "gh" && args?.[0] === "workflow"),
        ).toHaveLength(0)
        expect(
          pass.contexts.map((row) => `${row.context.id}/${row.context.os === "unknown" ? "headless" : row.context.os}`),
        ).toEqual(selection.contexts)
        expect(pass.selection).toEqual(selection)
        if (selection.contexts.length === 0 || inputChange === "empty-probes") {
          expect(pass.attempt?.result).toBe("empty")
          expect(headless.collectHeadlessRuns).not.toHaveBeenCalled()
          expect(childProcesses.spawnSync).not.toHaveBeenCalled()
          if (inputChange === "empty-probes") {
            const row = pass.contexts[0]
            if (!row?.rawRun) throw new Error("Expected retained empty context draft")
            const retained = JSON.parse(readFileSync(row.rawRun, "utf8")) as RunDraft
            expect(readCollectorSelection(retained.rawReplies)).toEqual({ ids: [] })
            expect(readCollectorAttempt(retained.rawReplies)).toEqual({ ids: [], result: "empty" })
          }
        } else if (inputChange === "linux-prestart" || inputChange.startsWith("linux-poststart")) {
          expect(headless.collectHeadlessRuns).not.toHaveBeenCalled()
          const selectedRow = pass.contexts[0]
          if (!selectedRow?.rawRun) throw new Error("Expected retained Linux context draft")
          if (inputChange.startsWith("linux-poststart")) expect(selectedRow.rawRun).toBe(actualRoutePath)
          const retained = JSON.parse(readFileSync(selectedRow.rawRun, "utf8")) as RunDraft
          expect(readCollectorSelection(retained.rawReplies)).toEqual({ ids: ["sgr.bold"] })
          expect(readCollectorAttempt(retained.rawReplies)).toMatchObject({ result: "failed", ids: ["sgr.bold"] })
          if (inputChange.startsWith("linux-poststart")) {
            if (!actualRoutePath || actualRouteBytes === undefined) {
              throw new Error("Expected original Linux route fixture")
            }
            expect(readFileSync(actualRoutePath, "utf8")).toBe(actualRouteBytes)
            if (launcherErrorPath && launcherErrorBytes) {
              expect(readFileSync(launcherErrorPath, "utf8")).toBe(launcherErrorBytes)
            }
            expect(readCollectorAttempt(retained.rawReplies)).toEqual({
              ids: ["sgr.bold"],
              result: "failed",
              startedAt: actualStartedAt,
              error: actualError,
            })
            expect(retained.runId).toBe(actualRouteRunId)
            expect(retained).not.toHaveProperty("subject")
            expect(retained).not.toHaveProperty("measuredAt")
            expect(pass.contexts[0]?.status).toBe("failed")
            expect(pass.contexts[0]?.error).toContain("exited 17")
          } else expect(readCollectorAttempt(retained.rawReplies)?.startedAt).toBeUndefined()
          expect(retained.results.every((row: { attempt: { scope: string } }) => row.attempt.scope === "none")).toBe(
            true,
          )
          const linuxCall = vi.mocked(childProcesses.spawnSync).mock.calls.find(([command]) => command === "bash")
          expect(linuxCall?.[1]).toEqual([
            "scripts/linux-container-run.sh",
            "--target",
            "alacritty",
            "--preset",
            "default",
            "--clipboard-profile",
            "default",
            "--ids",
            "sgr.bold",
            pass.contexts[0]?.directory,
          ])
        } else {
          expect(headless.collectHeadlessRuns).toHaveBeenCalledWith(["xtermjs"], expect.any(String), expect.any(Map), [
            "sgr.bold",
          ])
          const retained = JSON.parse(
            readFileSync(join(pass.directory, "first-pass", "xtermjs.draft.json"), "utf8"),
          ) as RunDraft
          expect(existsSync(join(pass.directory, "first-pass", "README.md"))).toBe(true)
          expect(existsSync(join(pass.directory, "lib-xtermjs-unknown.draft.json"))).toBe(false)
          expect(readCollectorSelection(retained.rawReplies)).toEqual({ ids: ["sgr.bold"] })
          // A downstream parser refusal belongs to the pass row, not the finished collector's record.
          // Existing error rows have no terminal attempt to preserve.
          if (inputChange === "completed-collector-error") {
            expect(readCollectorAttempt(retained.rawReplies)?.result).toBe("completed")
            expect(readFileSync(join(pass.directory, "first-pass", "xtermjs.draft.json"), "utf8")).toBe(
              completedDraftBytes,
            )
            expect(pass.contexts[0]?.error).toMatch(/Collector changed logical runId/)
            expect(pass.contexts[0]?.status).toBe("failed")
          }
        }
        return
      }
      expect(pass.contexts).toHaveLength(37)

      if (textCase) {
        const terminal = pass.contexts.find(
          (row) => row.context.kind === "term" && row.context.id === "ghostty" && row.context.os === "macos",
        )
        expect(terminal?.status).toBe("not-started")
        expect(terminal?.error).toMatch(/Collector changed logical runId/)
      }
      const engine = pass.contexts.find((row) => row.context.kind === "lib" && row.context.id === "xtermjs")
      expect(engine?.status).toBe("not-started")
      expect(engine?.classification).toBeUndefined()
      expect(engine?.error).toMatch(
        suite === "different" ? /current run requires frozen catalogue membership/ : /Collector changed logical runId/,
      )

      expect(engine?.rawRun && readFileSync(engine.rawRun, "utf8")).toBe(bytes)
      expect(JSON.parse(readFileSync(join(pass.directory, "pass.json"), "utf8"))).toEqual(pass)
      if (suite === "matching" && inputChange === "none") {
        // Catalog scope and executed launcher/lockfile bytes must be reproducible from the private receipt.
        for (const path of [
          join(CONTENT, "features.json"),
          join(CONTENT, "../scripts/linux-container-run.sh"),
          join(CONTENT, "../bun.lock"),
        ]) {
          expect(pass.inputSha256[path], path).toBe(createHash("sha256").update(readFileSync(path)).digest("hex"))
        }
      }
      // #41594: every hashed input is a file of this checkout. A standalone checkout has no superproject, so an
      // input outside the repository (the old ../../bun.lock, flake.lock, flake.nix) refuses every --collect.
      const outside = Object.keys(pass.inputSha256).filter(
        (path) => path !== input && relative(dirname(CONTENT), path).startsWith(".."),
      )
      expect(outside).toEqual([])
      if (inputChange === "rewrite" || inputChange === "remove") {
        expect(pass.errors.some((error) => error.includes(input) && /changed|ENOENT/.test(error))).toBe(true)
      }
      expect(collector).toHaveBeenCalledTimes(1)
      // Five Linux App default launches, four mux launches (tmux, Screen, and herdr and Zellij since #38759), one
      // read-allowed supplement per Linux App (33119), Screen's truecolor-on supplement (33151), and the tmux
      // set-titles-on supplement (32593).
      expect(launcher.mock.calls.filter(([command]) => command === "bash")).toHaveLength(16)
      // The tmux set-titles-on profile launches as its own context, with the one declared option.
      expect(
        launcher.mock.calls.some(
          ([command, args]) =>
            command === "bash" && Array.isArray(args) && args.includes("--mux-profile") && args.includes("set-titles"),
        ),
      ).toBe(true)
      // Both Linux mux rows run inside the Kitty container through the launcher's --mux arm.
      for (const id of ["tmux", "screen"]) {
        const row = pass.contexts.find(
          (entry) => entry.context.kind === "mux" && entry.context.id === id && entry.context.os === "linux",
        )
        const output = join(pass.directory, "linux", id)
        expect(launcher).toHaveBeenCalledWith(
          "bash",
          [
            "scripts/linux-container-run.sh",
            "--target",
            "kitty",
            "--preset",
            "current",
            "--clipboard-profile",
            "default",
            "--mux",
            id,
            output,
          ],
          expect.objectContaining({ env: expect.objectContaining({ TERMINFO_PROBE_HASH: pass.probeHash }) }),
        )
        // The fixture suite has no mux probes, so the launcher failure is the row error, not a probe-invalid.
        expect(row?.error).toMatch(new RegExp(`${id}/linux.*exited 17`))
      }
      // 33151: Screen's truecolor-on supplement is the same Kitty --mux launch with the mux profile added and only its
      // three ids.
      const screenRow = pass.contexts.find(
        (entry) => entry.context.kind === "mux" && entry.context.id === "screen" && entry.context.os === "linux",
      )
      const truecolorOutput = join(pass.directory, "linux", "screen.truecolor-on")
      expect(launcher).toHaveBeenCalledWith(
        "bash",
        [
          "scripts/linux-container-run.sh",
          "--target",
          "kitty",
          "--preset",
          "current",
          "--clipboard-profile",
          "default",
          "--mux-profile",
          "truecolor",
          "--mux",
          "screen",
          "--ids",
          "sgr.fg.truecolor,sgr.bg.truecolor,extensions.truecolor",
          truecolorOutput,
        ],
        expect.objectContaining({ env: expect.objectContaining({ TERMINFO_PROBE_HASH: pass.probeHash }) }),
      )
      expect(screenRow?.supplements).toHaveLength(1)
      expect(screenRow?.supplements?.[0]).toMatchObject({
        name: "truecolor-on",
        featureIds: ["sgr.fg.truecolor", "sgr.bg.truecolor", "extensions.truecolor"],
        status: "failed",
        directory: truecolorOutput,
      })
      // 33497: the summary keeps the launch failure, the collector's own words once, and the retained draft's path.
      const supplementRow = screenRow?.supplements?.[0]
      expect(screenSupplementDraftPath).toBeDefined()
      expect(supplementRow?.rawRun).toBe(screenSupplementDraftPath)
      expect(supplementRow?.error).toMatch(/^screen\/linux truecolor-on supplement: .*exited 17; logs retained at /)
      expect(
        supplementRow?.error?.endsWith(
          `; collector recorded: ${SCREEN_SUPPLEMENT_ERROR} (${screenSupplementDraftPath})`,
        ),
      ).toBe(true)
      expect(supplementRow?.error?.split(SCREEN_SUPPLEMENT_ERROR)).toHaveLength(2)
      expect(pass.errors).toContain(supplementRow?.error)
      // 32593: tmux's set-titles-on supplement is the same Kitty --mux launch with the one declared profile option
      // added and only its own feature id, and the failure stays on the default tmux row.
      const tmuxRow = pass.contexts.find(
        (entry) => entry.context.kind === "mux" && entry.context.id === "tmux" && entry.context.os === "linux",
      )
      const setTitlesOutput = join(pass.directory, "linux", "tmux.set-titles-on")
      expect(launcher).toHaveBeenCalledWith(
        "bash",
        [
          "scripts/linux-container-run.sh",
          "--target",
          "kitty",
          "--preset",
          "current",
          "--clipboard-profile",
          "default",
          "--mux-profile",
          "set-titles",
          "--mux",
          "tmux",
          "--ids",
          "extensions.osc22-pointer",
          setTitlesOutput,
        ],
        expect.objectContaining({ env: expect.objectContaining({ TERMINFO_PROBE_HASH: pass.probeHash }) }),
      )
      expect(tmuxRow?.supplements).toHaveLength(1)
      expect(tmuxRow?.supplements?.[0]).toMatchObject({
        name: "set-titles-on",
        featureIds: ["extensions.osc22-pointer"],
        status: "failed",
        directory: setTitlesOutput,
      })
      expect(tmuxRow?.supplements?.[0]?.error).toMatch(
        /^tmux\/linux set-titles-on supplement: .*exited 17; logs retained at /,
      )
      expect(pass.errors).toContain(tmuxRow?.supplements?.[0]?.error)
      for (const id of LINUX_APP_IDS) {
        const row = pass.contexts.find(
          (entry) => entry.context.kind === "term" && entry.context.id === id && entry.context.os === "linux",
        )
        const output = join(pass.directory, "linux", id)
        expect(launcher).toHaveBeenCalledWith(
          "bash",
          [
            "scripts/linux-container-run.sh",
            "--target",
            id,
            "--preset",
            id === "kitty" ? "current" : "default",
            "--clipboard-profile",
            "default",
            output,
          ],
          // 30657: the launcher's host readback refuses without the pass's suite and source revision.
          expect.objectContaining({
            env: expect.objectContaining({
              TERMINFO_PROBE_HASH: pass.probeHash,
              TERMINFO_SOURCE_REVISION: pass.sourceRevision,
            }),
          }),
        )
        // A launcher error or malformed file supplies no actual collector start or emitted result.
        expect(row?.status).toBe("not-started")
        expect(row?.error).toContain(`${id}/linux`)
        expect(readFileSync(join(output, "launcher.stderr.log"), "utf8")).toBe("launcher fixture diagnostic")
        if (id === "kitty") expect(row?.error).toMatch(/exited 17/)
        else expect(readFileSync(join(output, "fixture-run", "raw", "v2-run.json"), "utf8")).toBe("{}")
        // The supplement is its own launch with only its two ids, kept on the default row: a failure is visible
        // there and never changes the default row's own status or error.
        const supplementOutput = join(pass.directory, "linux", `${id}.read-allowed`)
        expect(launcher).toHaveBeenCalledWith(
          "bash",
          [
            "scripts/linux-container-run.sh",
            "--target",
            id,
            "--preset",
            id === "kitty" ? "current" : "default",
            "--clipboard-profile",
            "allow",
            "--ids",
            "extensions.osc52-read,extensions.osc52-clipboard",
            supplementOutput,
          ],
          expect.objectContaining({ env: expect.objectContaining({ TERMINFO_PROBE_HASH: pass.probeHash }) }),
        )
        expect(row?.supplements).toHaveLength(1)
        expect(row?.supplements?.[0]).toMatchObject({
          name: "read-allowed",
          featureIds: ["extensions.osc52-read", "extensions.osc52-clipboard"],
          status: "failed",
          directory: supplementOutput,
        })
        expect(row?.supplements?.[0]?.runId).toMatch(/^[0-9a-f]{32}$/)
        expect(row?.supplements?.[0]?.error).toContain(`${id}/linux read-allowed supplement`)
        // A declared launch that died is a pass error, so the cohort never reads complete over it (@cto 33119 A).
        expect(pass.errors).toContain(row?.supplements?.[0]?.error)
      }
      for (const row of pass.contexts.filter(
        (entry) =>
          (entry.context.kind !== "term" || entry.context.os !== "linux") &&
          !(
            entry.context.kind === "mux" &&
            (entry.context.id === "screen" || entry.context.id === "tmux") &&
            entry.context.os === "linux"
          ),
      )) {
        expect(row.supplements, `${row.context.id}/${row.context.os}`).toBeUndefined()
      }
      expect(readFileSync(original, "utf8")).toBe(originalBytes)
      if (inputChange === "blocked-hosted" || inputChange === "blocked-macos") {
        const affected = pass.contexts.filter(
          (row) =>
            row.context.route === "hosted-workflow" && (inputChange === "blocked-hosted" || row.context.os === "macos"),
        )
        // Both owned apps left the hosted matrix: 12 hosted rows across both platforms (7 macOS + 5 Windows).
        expect(affected).toHaveLength(inputChange === "blocked-hosted" ? 12 : 7)
        expect(affected.every((row) => row.status === "not-started" && row.error?.includes("EEXIST"))).toBe(true)
        expect(launcher.mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === "workflow")).toHaveLength(
          inputChange === "blocked-hosted" ? 0 : 1,
        )
        return
      }
      for (const os of ["macos", "windows"]) {
        const delegated = Object.fromEntries(
          pass.contexts
            .filter((row) => row.context.route === "hosted-workflow" && row.context.os === os)
            .map((row) => {
              const draftPath = join(
                pass.directory,
                "first-pass",
                `${row.context.kind}-${row.context.id}-${row.context.os}.draft.json`,
              )
              const initialized = JSON.parse(readFileSync(draftPath, "utf8")) as { runId: string }
              return [row.context.id, initialized.runId]
            }),
        )
        expect(launcher).toHaveBeenCalledWith(
          "gh",
          [
            "workflow",
            "run",
            `${os}-measurement.yml`,
            "--repo",
            "beorn/terminfo.dev",
            "--ref",
            "refs/heads/fixture-collection",
            "--field",
            `capture_run_ids=${JSON.stringify(delegated)}`,
            "--field",
            `context_matrix=${JSON.stringify(JSON.parse(parse(readFileSync(join(dirname(CONTENT), ".github", "workflows", `${os}-measurement.yml`), "utf8")).on.workflow_dispatch.inputs.context_matrix.default))}`,
          ],
          expect.anything(),
        )
        const hosted = pass.contexts.filter((row) => row.context.route === "hosted-workflow" && row.context.os === os)
        expect(hosted).toHaveLength(os === "macos" ? 7 : 5)
        if (suite === "different") expect(hosted.every((row) => row.error?.includes("source revision"))).toBe(true)
      }
      expect(launcher.mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === "workflow")).toHaveLength(2)
      if (suite === "matching") {
        // Remote platforms must start independently before either wait can block the other dispatch.
        const dispatch = launcher.mock.calls.findLastIndex(
          ([command, args]) => command === "gh" && Array.isArray(args) && args[0] === "workflow",
        )
        const wait = launcher.mock.calls.findIndex(
          ([command, args]) => command === "gh" && Array.isArray(args) && args[1] === "watch",
        )
        expect(wait, "both platform workflows dispatch before waiting").toBeGreaterThan(dispatch)
        expect(launcher).toHaveBeenCalledWith(
          "gh",
          [
            "run",
            "download",
            "9002",
            "--repo",
            "beorn/terminfo.dev",
            "--dir",
            join(pass.directory, "hosted", "windows", "artifacts"),
          ],
          expect.anything(),
        )
        expect(pass.errors.some((error) => error.includes("windows-measurement") && error.includes("exited 1"))).toBe(
          true,
        )
        // A hosted row reports the lock refusal; each owned app stays named and never launches by default.
        const mac = pass.contexts.find((row) => row.context.id === "ghostty" && row.context.os === "macos")
        if (!textCase) expect(mac?.error).toMatch(/dependency lock/)
        for (const id of ["terminal-app", "iterm2"]) {
          const owned = pass.contexts.find((row) => row.context.id === id && row.context.os === "macos")
          expect(owned?.notRun).toContain(`not run: ${id}/macos starts only when it is selected explicitly`)
          expect(owned?.error).toBeUndefined()
        }
        const windows = pass.contexts.find((row) => row.context.id === "windows-terminal")
        expect(windows?.rawRun && readFileSync(windows.rawRun, "utf8")).toBe("{}")
        expect(windows?.error).toMatch(/schemaVersion/)
      }
    } finally {
      catalogSelection?.mockRestore()
      collector.mockRestore()
      launcher.mockRestore()
      snapshot?.mockRestore()
      rmSync(directory, { recursive: true, force: true })
    }
  },
  // 41607: the matching-suite "none" row reads the whole content corpus twice and measured 5.2 s alone, past
  // vitest's 5 s default. A timed-out row's collectPass kept running into the next row, called that row's
  // module-wide collector mock and removed that row's own suite input (ENOENT), plus vitest's EISDIR report.
  60_000,
)

describe("release 1 collection census", () => {
  it("covers every catalog app/mux platform plus the engine family, with no missing or duplicate context", () => {
    const all = census()
    // full-census.test.ts owns membership. This boundary owns route coverage and the actual CLI.
    const contexts = all.map((entry) => `${entry.kind}:${entry.id}/${entry.os}`)
    // herdr and Zellij are Linux-only mux contexts (#38759): 4 mux became 6; conhost and mintty are Windows apps (#39390): 18 app became 20.
    expect(new Set(contexts).size).toBe(37)
    expect(all.filter((entry) => entry.kind === "term")).toHaveLength(20)
    expect(all.filter((entry) => entry.kind === "mux")).toHaveLength(6)
    expect(all.filter((entry) => entry.kind === "lib")).toHaveLength(11)
    expect(all).toHaveLength(37)
    // The CLI ledger must name the mux population as well; this is the real stdout boundary.
    const command = spawnSync(process.execPath, ["scripts/release1-collection.ts", "--plan"], {
      cwd: dirname(CONTENT),
      encoding: "utf8",
    })
    expect(command.status, command.stderr).toBe(0)
    expect(command.stdout.split("\n")[0]).toContain("20 app, 6 mux, 11 headless")
  }, 30_000)

  it("routes each Linux mux row through the Kitty container's --mux arm and keeps each macOS mux row detached", () => {
    for (const id of ["tmux", "screen"]) {
      const linux = census().find((entry) => entry.kind === "mux" && entry.id === id && entry.os === "linux")
      expect(linux?.route).toBe("linux-container")
      expect(linux?.command).toBe(
        `bash scripts/linux-container-run.sh --target kitty --preset current --clipboard-profile default --mux ${id} <outdir>`,
      )
      expect(linux?.uncollectable).toBeNull()
      const macos = census().find((entry) => entry.kind === "mux" && entry.id === id && entry.os === "macos")
      expect(macos?.route).toBe("mux")
    }
  })

  it("compares the manifest's engine set with the catalog's instead of a hardcoded count", () => {
    // The catalog is the authority on how many engines exist; a dropped or added engine still
    // shows up by name, which is the check that prevents silently publishing a different family
    // (28385, area 15).
    expect(() => census(ENGINE_BACKENDS.slice(0, 10))).toThrow(/Catalog\/Termless engine membership differs/s)
    expect(() => census([...ENGINE_BACKENDS, "extra"])).toThrow(/engine membership differs.*extra/s)
    expect(() => census([...ENGINE_BACKENDS.slice(0, -1), "not-in-catalog"])).toThrow(
      /engine membership differs.*not-in-catalog/s,
    )
    expect(census([...ENGINE_BACKENDS])).toHaveLength(37)
  })

  it("names every context that has no route instead of dropping it", () => {
    const all = census()
    const windows = all.find((entry) => entry.id === "windows-terminal")
    // Windows is collectable: windows-measurement.yml is a hosted workflow that produced an
    // admissible row at db5558cf8d6c (run 38074622083), so the old "no owner and no hosted
    // workflow yet" gap is gone and the row carries a route and its dispatch command.
    expect(windows?.route).toBe("hosted-workflow")
    expect(windows?.command).toMatch(
      /gh workflow run windows-measurement\.yml --repo beorn\/terminfo\.dev --ref <exact-source-ref>/,
    )
    expect(windows?.uncollectable).toBeNull()
    const alacrittyWin = all.find((entry) => entry.id === "alacritty" && entry.os === "windows")
    expect(alacrittyWin?.route).toBe("hosted-workflow")
    expect(alacrittyWin?.command).toMatch(/win32-alacritty-<run-id>-<attempt>/)
    expect(alacrittyWin?.uncollectable).toBeNull()
    for (const entry of all) {
      if (entry.route === null) expect(entry.uncollectable).not.toBeNull()
      else expect(entry.command).toBeTruthy()
    }
  })

  it("retains every missing app route as required work, never inventing a hosted dispatch", () => {
    // The workflow's matrix includes cmux, Warp and both editors alongside the existing five macOS apps and
    // windows-terminal/alacritty/wezterm on windows.
    // All remaining unresolved routes stay recorded as expected route work. kitty/macos is one of
    // them, with its own measured reason: the hosted runner has no usable OpenGL, so kitty opens no
    // window there (run 39302236007), and its owned codimac run was unadmitted for the missing
    // capture adapter. The reason is a fact, not a silent gap.
    const kitty = census().find((entry) => entry.id === "kitty" && entry.os === "macos")
    expect(kitty?.route).toBeNull()
    expect(kitty?.command).toBeNull()
    expect(kitty?.requires).toBeNull()
    expect(kitty?.sourceRun).toBe("39302236007")
    expect(kitty?.uncollectable).toMatch(/not measurable on the hosted runner.*39302236007/)
    const missing = census().filter((entry) => entry.route === null)
    expect(missing).toHaveLength(1)
    expect(missing.filter((entry) => entry.uncollectable?.includes("required route work"))).toHaveLength(0)
    // Terminal.app and iTerm2 have owned window routes; neither may also dispatch a hosted window.
    for (const id of ["terminal-app", "iterm2"]) {
      expect(census().find((entry) => entry.id === id && entry.os === "macos")?.route).toBe("local-owned-app")
    }
    for (const id of ["ghostty", "alacritty", "wezterm", "cursor", "com.microsoft.VSCode", "warp", "cmux"]) {
      expect(census().find((entry) => entry.id === id && entry.os === "macos")?.route).toBe("hosted-workflow")
    }
    for (const id of ["windows-terminal", "alacritty", "wezterm", "conhost", "mintty"]) {
      expect(census().find((entry) => entry.id === id && entry.os === "windows")?.route).toBe("hosted-workflow")
    }
  })
})

describe("release 1 Linux launcher flags", () => {
  it("puts the declared launcher flags into every Linux row's command", () => {
    const all = census()
    for (const id of LINUX_APP_IDS) {
      const row = all.find((entry) => entry.id === id && entry.os === "linux")
      expect(row?.route).toBe("linux-container")
      expect(row?.uncollectable).toBeNull()
      expect(row?.command).toBe(
        `bash scripts/linux-container-run.sh --target ${id} --preset ${id === "kitty" ? "current" : "default"} ` +
          `--clipboard-profile default <outdir>`,
      )
      // The live pass declares the invocation, so no committed run is named as this row's source.
      expect(row?.sourceRun).toBeNull()
    }
  })
})

// A census-only missing-route row cannot catch the CLI returning success.
it("fails collection by name and exit 1 for a required null route", () => {
  const directory = mkdtempSync(join(tmpdir(), "collection-required-route-"))
  const preload = join(directory, "external-owners.ts")
  const root = dirname(CONTENT)
  const macosWorkflowPath = join(root, ".github/workflows/macos-measurement.yml")
  const missingRoutePath = join(directory, "missing-cmux-workflow.yml")
  const workflow = parse(readFileSync(macosWorkflowPath, "utf8"))
  const matrix = JSON.parse(workflow.on.workflow_dispatch.inputs.context_matrix.default) as {
    include: Array<{ id: string }>
  }
  matrix.include = matrix.include.filter((row: { id: string }) => row.id !== "cmux")
  workflow.on.workflow_dispatch.inputs.context_matrix.default = JSON.stringify(matrix)
  writeFileSync(missingRoutePath, stringify(workflow))
  writeFileSync(
    preload,
    `
import { mock } from "bun:test";
const fs = await import("node:fs");
const readFingerprintFile = fs.readFileSync;
const fingerprintFiles = ${JSON.stringify({ [macosWorkflowPath]: missingRoutePath })};
mock.module("node:fs", () => ({...fs, readFileSync: (path, ...args) => readFingerprintFile(typeof path === "string" ? fingerprintFiles[path] ?? path : path, ...args)}));
const processes = await import("node:child_process");
const readSourceGit = processes.spawnSync;
mock.module("node:child_process", () => ({...processes, spawnSync: (command, ...args) => command === "git" ? readSourceGit(command, ...args) : ({ status: 1, stdout: "", stderr: "fixture external dispatch refused", signal: null })}));
mock.module(${JSON.stringify(join(dirname(CONTENT), "packages/probes/collect-headless.ts"))}, () => ({collectHeadlessRuns: async (_selectors, directory) => ({directory, runs: [], failures: []})}));
`,
  )
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--preload",
        preload,
        "scripts/release1-collection.ts",
        "--collect",
        "--development",
        "--output",
        join(directory, "output"),
      ],
      { cwd: root, encoding: "utf8" },
    )
    expect(result.status, result.stderr).toBe(1)
    // The explicit fixture omits cmux even though the real workflow supports it. Retain the
    // required-route refusal and the independent kitty measured-uncollectable refusal.
    expect(result.stdout).toMatch(/kitty\/macos: not-started.*not measurable on the hosted runner/)
    expect(result.stdout).toMatch(/cmux\/macos: not-started.*required route work/)
    const passName = readdirSync(join(directory, "output"))[0]!
    const pass = JSON.parse(readFileSync(join(directory, "output", passName, "pass.json"), "utf8")) as Awaited<
      ReturnType<typeof collectPass>
    >
    expect(
      pass.contexts.find(
        (row: { context: { id: string; os: string } }) => row.context.id === "kitty" && row.context.os === "macos",
      ),
    ).toMatchObject({ status: "not-started", error: expect.stringContaining("not measurable on the hosted runner") })
    expect(
      pass.contexts.find(
        (row: { context: { id: string; os: string } }) => row.context.id === "cmux" && row.context.os === "macos",
      ),
    ).toMatchObject({ status: "not-started", error: expect.stringContaining("required route work") })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 30_000)

const ownedAppContext: CollectionContext = {
  id: "kitty",
  os: "macos",
  kind: "term",
  route: "local-owned-app",
  command: "bun packages/admin/src/index.ts probe app kitty --output <private-output>",
  requires: null,
  sourceRun: null,
  uncollectable: null,
}
const ownedAppRevision = "c".repeat(40)
// #34018: the composer hands the run identity down; the owned routes never mint their own.
const ownedAppRunId = "a1b2c3d4e5f60718293a4b5c6d7e8f90"

// The local route must stay byte-identical to the argv it always ran; the ssh route hands the
// SAME probe arguments to the transport driver after its own transport flags, never a second probe.
it("starts an owned-app row locally with the probe argv it always ran", () => {
  const command = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    { runner: "local" },
    ownedAppRevision,
    ownedAppRunId,
  )
  expect(command.label).toBe("kitty/macos owned-app collection")
  // #34018 is the addition: the run identity the composer handed down. Everything else is the argv
  // this route always ran, in the same order.
  expect(command.argv).toEqual([
    "bun",
    "packages/admin/src/index.ts",
    "probe",
    "app",
    "kitty",
    "--run-id",
    ownedAppRunId,
    "--output",
    "/private/kitty",
  ])
})

it("forwards an explicit probe selection through the app route on both runners", () => {
  const selected = selectAppProbes()
    .expected.slice(0, 2)
    .map((probe) => probe.id)
  const local = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    { runner: "local" },
    ownedAppRevision,
    ownedAppRunId,
    selected,
  )
  expect(local.argv.slice(3, 7)).toEqual(["app", "kitty", "--probe-ids", JSON.stringify(selected)])
  const remote = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    {
      runner: "ssh:fixture@fixture.invalid",
      stage: "/remote/stage",
      knownHosts: "/home/fixture/.ssh/known_hosts",
      removeStage: true,
    },
    ownedAppRevision,
    ownedAppRunId,
    selected,
  )
  const probeStart = remote.argv.indexOf("--") + 1
  expect(remote.argv.slice(probeStart)).toEqual([
    "bun",
    "packages/admin/src/index.ts",
    "probe",
    "app",
    "kitty",
    "--probe-ids",
    JSON.stringify(selected),
  ])
})

it("refuses an unknown selected id locally, with the daemon's own sentence, before any ssh argv exists", () => {
  expect(() =>
    ownedAppCommand(
      ownedAppContext,
      "/private/kitty",
      {
        runner: "ssh:fixture@fixture.invalid",
        stage: "/remote/stage",
        knownHosts: "/home/fixture/.ssh/known_hosts",
        removeStage: true,
      },
      ownedAppRevision,
      ownedAppRunId,
      ["not-a-probe"],
    ),
  ).toThrow(/Unknown or inapplicable app probe not-a-probe/)
})

// 33954: the rename to canonical run vocabulary changed this argv to `probe term`, a subcommand the
// admin CLI never had, and the assertion above cemented it: every owned-app row died on the host with
// "unknown command 'term'" while the suite stayed green. The argv is only correct if the CLI it names
// registers that subcommand, so this reads the CLI's own command list instead of trusting the name.
it("names a probe subcommand the admin CLI registers", () => {
  const command = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    { runner: "local" },
    ownedAppRevision,
    ownedAppRunId,
  )
  const probe = command.argv.indexOf("probe")
  const subcommand = command.argv[probe + 1]
  expect(subcommand).toBeDefined()
  const help = spawnSync(process.execPath, ["packages/admin/src/index.ts", "probe", "--help"], {
    cwd: dirname(CONTENT),
    encoding: "utf8",
  })
  expect(help.stdout).toContain("Commands:")
  const registered = [...help.stdout.matchAll(/^\s{2}([a-z][a-z-]*)\s/gm)].map((match) => match[1])
  expect(registered).toContain(subcommand)
})

// 33963 (@cto A): a Mac app whose owned arm proves window ownership routes to the owned route only,
// and the owned transport is used or refused, never accepted for rows it cannot start.
it("routes an owned app away from the hosted matrix, and refuses a transport for routed contexts", () => {
  const apps = [
    "terminal-app",
    "iterm2",
    "ghostty",
    "warp",
    "cursor",
    "com.microsoft.VSCode",
    "cmux",
    "alacritty",
    "wezterm",
  ]
  const expected = apps.map((terminalId) => ({
    context: `${terminalId}/macos`,
    terminalId,
    os: "macos" as const,
    kind: "term" as const,
  }))
  const routeOf = (contexts: readonly CollectionContext[], id: string): string | null | undefined =>
    contexts.find((context) => context.id === id)?.route

  const withEntry = collectionRoutes(expected, new Set(["terminal-app", "iterm2"]))
  for (const id of ["terminal-app", "iterm2"]) {
    expect(routeOf(withEntry, id)).toBe("local-owned-app")
  }
  for (const id of apps.filter((candidate) => candidate !== "terminal-app" && candidate !== "iterm2")) {
    expect(routeOf(withEntry, id)).toBe("hosted-workflow")
  }

  const withEmptySet = collectionRoutes(expected, new Set<string>())
  // Missing owned entries stay named as uncollectable rather than falling back to hosted dispatch.
  for (const id of ["terminal-app", "iterm2"]) expect(routeOf(withEmptySet, id)).toBeNull()
  for (const id of apps.filter((candidate) => candidate !== "terminal-app" && candidate !== "iterm2")) {
    expect(routeOf(withEmptySet, id)).toBe("hosted-workflow")
  }

  const ownedOnly = withEntry.filter((context) => context.id === "terminal-app" || context.id === "iterm2")
  expect(() => assertOwnedTransportApplies(ownedOnly, "ssh:codi@codimac")).not.toThrow()
  expect(() => assertOwnedTransportApplies(withEmptySet, "ssh:codi@codimac")).toThrow(
    /do not route there: terminal-app\/macos, iterm2\/macos/,
  )
  expect(() => assertOwnedTransportApplies(withEntry, "ssh:codi@codimac")).toThrow(/ghostty\/macos/)
  expect(() => assertOwnedTransportApplies(withEmptySet, "local")).not.toThrow()
})

// 33963 (@cto A, condition 2): a host that cannot start an owned row records it "not run" by name and
// the collection stays green; only a selection that can measure nothing is refused.
it("records an owned row as not run on a host that cannot start it, and starts it where it can", () => {
  const owned = collectionRoutes(
    [{ context: "terminal-app/macos", terminalId: "terminal-app", os: "macos" as const, kind: "term" as const }],
    new Set(["terminal-app"]),
  )[0]!
  const hosted = collectionRoutes(
    [{ context: "ghostty/macos", terminalId: "ghostty", os: "macos" as const, kind: "term" as const }],
    new Set(["terminal-app"]),
  )[0]!

  // @cto 33963 condition 3: the default pass never starts an owned row, on ANY host. A Mac default is
  // the dangerous one, because it is the host where the launch would succeed.
  const defaultOnDarwin = ownedRowVerdict(owned, "local", "darwin", false)
  expect(defaultOnDarwin.start).toBe(false)
  expect(defaultOnDarwin.start === false && defaultOnDarwin.reason).toMatch(
    /^not run: terminal-app\/macos starts only when it is selected explicitly or an owned transport names its host; a default collection never starts an owned row$/,
  )
  const defaultOnLinux = ownedRowVerdict(owned, "local", "linux", false)
  expect(defaultOnLinux.start).toBe(false)
  expect(defaultOnLinux.start === false && defaultOnLinux.reason).toMatch(
    /a default collection never starts an owned row/,
  )
  // An explicit selection of the row starts it on the host that owns it...
  expect(ownedRowVerdict(owned, "local", "darwin", true).start).toBe(true)
  // ...and the same selection on a host that cannot start it refuses by name below.
  const selectedOnLinux = ownedRowVerdict(owned, "local", "linux", true)
  expect(selectedOnLinux.start).toBe(false)
  expect(selectedOnLinux.start === false && selectedOnLinux.reason).toMatch(
    /^not run: terminal-app\/macos starts through the owned route on the host that owns it, and this host is linux/,
  )
  // An owned transport names the host, so it starts there regardless of this host's platform.
  expect(ownedRowVerdict(owned, "ssh:codi@codimac", "linux", false).start).toBe(true)
  // A hosted row is the host's business, never the owned route's.
  expect(ownedRowVerdict(hosted, "local", "linux", false).start).toBe(true)
  // ...and a selection that NAMES it is refused by name rather than skipped.
  expect(() => assertOwnedRowsStartable([owned], ["terminal-app/macos"], "local", "linux")).toThrow(
    /terminal-app\/macos was selected explicitly, but not run: .*this host is linux/,
  )
  expect(() => assertOwnedRowsStartable([owned], undefined, "local", "linux")).not.toThrow()
  expect(() => assertOwnedRowsStartable([owned], ["terminal-app/macos"], "local", "darwin")).not.toThrow()
})

it("hands the identical probe argv to the ssh transport with environment-owned configuration", () => {
  const command = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    {
      runner: "ssh:fixture@fixture.invalid",
      stage: "/remote/stage",
      knownHosts: "/home/fixture/.ssh/known_hosts",
      removeStage: true,
    },
    ownedAppRevision,
    ownedAppRunId,
  )
  expect(command.label).toBe("kitty/macos owned-app transport")
  expect(command.argv.slice(0, 15)).toEqual([
    "bun",
    "scripts/owned-app-remote-run.ts",
    "--transport",
    "ssh:fixture@fixture.invalid",
    "--stage",
    "/remote/stage",
    "--output",
    "/private/kitty",
    "--source-revision",
    ownedAppRevision,
    "--context",
    "kitty",
    "--run-id",
    ownedAppRunId,
    "--known-hosts",
  ])
  expect(command.argv).toContain("--remove-stage")
  expect(command.argv.slice(command.argv.indexOf("--"))).toEqual([
    "--",
    "bun",
    "packages/admin/src/index.ts",
    "probe",
    "app",
    "kitty",
  ])
})

it("hands the ssh transport no stage when none is supplied, so the driver derives it on the host", () => {
  const command = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    { runner: "ssh:fixture@fixture.invalid", knownHosts: "/home/fixture/.ssh/known_hosts" },
    ownedAppRevision,
    ownedAppRunId,
  )
  expect(command.argv).not.toContain("--stage")
  expect(command.argv.slice(0, 8)).toEqual([
    "bun",
    "scripts/owned-app-remote-run.ts",
    "--transport",
    "ssh:fixture@fixture.invalid",
    "--output",
    "/private/kitty",
    "--source-revision",
    ownedAppRevision,
  ])
})

it("refuses an ssh transport with no known-hosts file rather than inventing trust", () => {
  expect(() =>
    ownedAppCommand(
      ownedAppContext,
      "/private/kitty",
      { runner: "ssh:fixture@fixture.invalid", stage: "/remote/stage" },
      ownedAppRevision,
      ownedAppRunId,
    ),
  ).toThrow(/requires --owned-app-known-hosts/)
})

it("forwards owned-app transport timeouts to the remote driver and refuses invalid timeout values (#34166)", () => {
  const command = ownedAppCommand(
    ownedAppContext,
    "/private/kitty",
    {
      runner: "ssh:fixture@fixture.invalid",
      stage: "/remote/stage",
      knownHosts: "/home/fixture/.ssh/known_hosts",
      sshTimeoutMs: 240_000,
      rsyncTimeoutMs: 120_000,
      reattachTimeoutMs: 2_700_000,
    },
    ownedAppRevision,
    ownedAppRunId,
  )
  const sep = command.argv.indexOf("--")
  expect(command.argv.slice(0, sep)).toEqual([
    "bun",
    "scripts/owned-app-remote-run.ts",
    "--transport",
    "ssh:fixture@fixture.invalid",
    "--stage",
    "/remote/stage",
    "--output",
    "/private/kitty",
    "--source-revision",
    ownedAppRevision,
    "--context",
    "kitty",
    "--run-id",
    ownedAppRunId,
    "--known-hosts",
    "/home/fixture/.ssh/known_hosts",
    "--ssh-timeout-ms",
    "240000",
    "--rsync-timeout-ms",
    "120000",
    "--reattach-timeout-ms",
    "2700000",
  ])
  expect(() =>
    ownedAppCommand(
      ownedAppContext,
      "/private/kitty",
      {
        runner: "ssh:fixture@fixture.invalid",
        knownHosts: "/home/fixture/.ssh/known_hosts",
        sshTimeoutMs: 0,
      },
      ownedAppRevision,
      ownedAppRunId,
    ),
  ).toThrow(/--owned-app-ssh-timeout-ms requires a positive whole number of milliseconds/)
})

// The collector's own argv builder, through the real driver, to the files the collector reads next:
// one run JSON in <output>/transport and a receipt bound to the collected revision. The run JSON is
// a current producer fixture with explicit TODOs and its trusted frozen catalogue, parsed and classified
// here exactly as the collector classifies a run after transport.
it("runs the collector's ssh route through the driver and reads the run JSON it wrote", async () => {
  const directory = mkdtempSync(join(tmpdir(), "transport-route-"))
  // A standalone Terminfo checkout: its tracked lock arrives in the bundle, its install tree beside it.
  const source = join(directory, "terminfo")
  const shims = join(directory, "shims")
  const stage = join(directory, "remote", "stage")
  const knownHosts = join(directory, "known_hosts")
  const output = join(directory, "owned-app", "kitty")
  const git = (cwd: string, ...args: string[]): string => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" })
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
    return result.stdout.trim()
  }
  const shim = (name: string, body: string): void => {
    writeFileSync(join(shims, name), body, { mode: 0o755 })
  }
  for (const path of [source, shims, output]) {
    mkdirSync(path, { recursive: true })
  }
  writeFileSync(join(source, "package.json"), '{"name":"terminfo.dev-root","private":true}\n')
  writeFileSync(join(source, "bun.lock"), "fixture bun.lock\n")
  writeFileSync(join(source, ".gitignore"), "node_modules/\n")
  mkdirSync(join(source, "packages", "admin", "src"), { recursive: true })
  writeFileSync(join(source, "packages", "admin", "src", "index.ts"), "export const probe = 'fixture'\n")
  git(source, "init", "-q", "-b", "main")
  git(source, "config", "user.email", "fixture@example.invalid")
  git(source, "config", "user.name", "fixture")
  git(source, "add", "-A")
  git(source, "commit", "-q", "-m", "fixture source")
  const revision = git(source, "rev-parse", "HEAD")
  mkdirSync(join(source, "node_modules", "silvery"), { recursive: true })
  writeFileSync(join(source, "node_modules", "silvery", "index.ts"), "export const silvery = 'fixture'\n")
  writeFileSync(knownHosts, "fixture.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZpeHR1cmVrZXk=\n")
  shim(
    "ssh",
    [
      "#!/bin/sh",
      "verbose=0",
      'for a in "$@"; do [ "$a" = "-v" ] && verbose=1; done',
      'while [ "$1" = "-o" ] || [ "$1" = "-F" ] || [ "$1" = "-l" ]; do shift 2; done',
      'while [ "$1" = "-v" ]; do shift; done',
      '[ "$1" = "--" ] && shift',
      "shift",
      "[ \"$verbose\" = 1 ] && echo 'debug1: Server host key: ssh-ed25519 SHA256:fixtureRoute' >&2",
      'exec /bin/sh -c "$*"',
    ].join("\n"),
  )
  shim(
    "rsync",
    [
      "#!/bin/sh",
      'REAL_RSYNC="${REAL_RSYNC:-/usr/bin/rsync}"',
      'if [ "$1" = "--server" ]; then exec "$REAL_RSYNC" "$@"; fi',
      '"$REAL_RSYNC" "$@"',
    ].join("\n"),
  )
  shim(
    "bun",
    [
      "#!/bin/sh",
      // The resource witness runs as `bun --eval` on the remote (774639a6f): it is real work, so the real Bun runs it.
      'if [ "$1" = "--eval" ]; then exec "$REAL_BUN" "$@"; fi',
      'case "$*" in',
      "  *identity.ts*) printf '%s' '{\"machineIdSha256\":\"aaaa\"}' ;;",
      "  --version) echo '1.2.3' ;;",
      "  *) out=''; id=''",
      '     while [ $# -gt 0 ]; do case "$1" in --output) shift; out="$1" ;; --run-id) shift; id="$1" ;; esac; shift; done',
      '     [ -n "$id" ] || { echo "host stub: no --run-id reached the host command" >&2; exit 9; }',
      '     printf "%s" "$id" > "$INBOUND_ID_FILE"',
      '     sed \'s/"runId":"[^"]*"/"runId":"\'"$id"\'"/\' "$PRODUCER_RUN" > "$out/kitty-current-todo.json" ;;',
      "esac",
    ].join("\n"),
  )
  shim("kitty", "#!/bin/sh\necho 'kitty 0.49.1'\n")
  const producerRun = join(directory, "producer-current.json")
  const producerDraft = initializeRunDraft({
    runId: "transport-kitty-current-todo",
    sourceRevision: revision,
    // The current derived suite: placement verifies an App run against the trusted current snapshot,
    // so a historical fixture manifest would be refused before the identity is ever read.
    manifest: { ...(await versions.derivedSuiteManifest(versions.probeSuiteSnapshot())), schemaVersion: 4 },
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "kitty" },
  })
  producerDraft.subject = {
    kind: "term",
    id: "kitty",
    version: "0.48.2",
    os: "macos",
    osVersion: "26.6.2",
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  producerDraft.identity = "unverified"
  producerDraft.origin = { kind: "collector" }
  producerDraft.measuredAt = "2026-10-06T23:41:34.869Z"
  // #34018 R1: the measured identity replies a real kitty run carries, so the transported original is
  // a record the place path can accept — the point of the route is a run, not a JSON shape.
  producerDraft.rawReplies["collector.xtversion"] = "\x1bP>|kitty(0.48.2)\x1b\\\x1b[?62;22c"
  writeFileSync(producerRun, JSON.stringify(finalizeCollectedDraft(producerDraft as CapturedRunDraft)))
  const producerBytes = readFileSync(producerRun)
  try {
    const command = ownedAppCommand(
      ownedAppContext,
      output,
      { runner: "ssh:fixture@fixture.invalid", stage, knownHosts },
      revision,
      ownedAppRunId,
    )
    // argv[0] is the `bun` token the collector resolves from PATH; here the runner is this process,
    // so only the driver path and its arguments are passed.
    const result = spawnSync(process.execPath, command.argv.slice(1), {
      encoding: "utf8",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        PATH: `${shims}:/usr/bin:/bin`,
        OWNED_APP_TRANSPORT_SOURCE_ROOT: source,
        OWNED_APP_TRANSPORT_KITTY_PATH: join(shims, "kitty"),
        PRODUCER_RUN: producerRun,
        INBOUND_ID_FILE: join(directory, "inbound-run-id.txt"),
        REAL_RSYNC: "/usr/bin/rsync",
        REAL_BUN: process.execPath,
      },
    })
    expect(result.status, result.stderr).toBe(0)
    // The collector's own selector names the directory, exactly where the real driver wrote.
    const transport = ownedAppRunsDirectory(output, "ssh:fixture@fixture.invalid")
    expect(ownedAppRunsDirectory(output, "local")).toBe(output)
    // Exactly what the collector's own read does: the receipt beside one run JSON.
    const proof = readOwnedAppTransportProof(join(transport, "transport-receipt.json"), revision)
    expect(proof.receiptSha256).toMatch(/^[a-f0-9]{64}$/)
    const runs = readdirSync(transport).filter((name) => name.endsWith(".json") && name !== "transport-receipt.json")
    expect(runs).toEqual(["kitty-current-todo.json"])

    // The transported bytes are the producer's bytes, and they parse and classify the way the
    // collector classifies a run after transport.
    const runPath = join(transport, "kitty-current-todo.json")
    const runBytes = readFileSync(runPath)
    // The host rewrote the identity and nothing else: the transported bytes are the producer's with
    // the composer's id in place of the placeholder, which is what "one run, composer-named" means.
    const expectedBytes = producerBytes.toString("utf8").replace(/"runId":"[^"]*"/, `"runId":"${ownedAppRunId}"`)
    expect(runBytes.toString("utf8")).toBe(expectedBytes)
    expect(createHash("sha256").update(runBytes).digest("hex")).toBe(
      createHash("sha256").update(expectedBytes).digest("hex"),
    )
    const raw = runBytes.toString("utf8")
    const probeHash = (JSON.parse(raw) as { probeHash: string }).probeHash
    const manifest = {
      ...(await versions.derivedSuiteManifest(versions.probeSuiteSnapshot())),
      schemaVersion: 4 as const,
    }
    const catalogIds = Object.keys(catalog.loadFeatures(CONTENT))
    const run = parseRun(runPath, raw, catalogIds, new Map([[probeHash, manifest]]))
    expect(run.subject).toMatchObject({ kind: "term", id: "kitty", os: "macos" })
    expect(run.suiteComplete).toBe(true)
    expect(run.results?.every((result) => result.status === "probe-todo")).toBe(true)
    // #34018 R1 (@dev/17 peer REVISE): the SAME App original this route produced is one the place
    // path accepts, under the identity the composer handed down — not a separate fixture run.
    expect(readFileSync(join(directory, "inbound-run-id.txt"), "utf8")).toBe(ownedAppRunId)
    const content = mkdtempSync(join(directory, "content"))
    copyFileSync(join(CONTENT, "features.json"), join(content, "features.json"))
    for (const name of ["probes-apps", "probes-libs", "probes-mux"]) mkdirSync(join(content, name))
    const placed = await placeCollectedRun(runPath, manifest, content)
    expect(basename(placed)).toContain(ownedAppRunId)
    expect(loadStoredRuns(content, manifest.catalogIds!)).toMatchObject([{ runId: ownedAppRunId }])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 60_000)

function ownedMacLaunchReceipt(): AppLaunchReceipt {
  return {
    bundlePath: "/System/Applications/Utilities/Terminal.app",
    cfBundleShortVersionString: "2.15",
    cfBundleVersion: "470.2",
    executablePath: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
    executableSha256: "c5f23927d33d886d3a3e39b4ef76381b1971a9cc74523f7ebf5e60affaf8fa8b",
    sourceArtifact: {
      kind: "sealed-macos-system-volume",
      macOSBuild: "25G83",
      snapshotUUID: "C1602FFF-7F1F-48FE-B3AC-3A74675B4416",
      snapshotName: "com.apple.os.update-60587424F5399FC05D957DF05B4D2F65543462495C77AEF520F790FBB57CB212",
      sealed: true,
      codeSignature: {
        identifier: "com.apple.Terminal",
        cdHash: "df446fa448104498f44f6cbce28099ed286eecc2",
        strictVerified: true,
      },
    },
  }
}

// #34018 R1 (@dev/17 peer REVISE): the composed owned route, driven through the real pass. The host
// stub consumes the inbound `--run-id` as the identity of the run it hands back — which is what the
// admin does with `createProbeRun(runId)` — so the only way the assertions below can hold is if the
// composer's identity really crossed to the host and came back as the run's own identity.
async function composedOwnedPass(hostRunId?: string) {
  const directory = mkdtempSync(join(tmpdir(), "composed-owned-"))
  const shims = join(directory, "shims")
  const output = join(directory, "output")
  const witness = join(directory, "inbound-run-id.txt")
  const producer = join(directory, "producer.json")
  mkdirSync(shims, { recursive: true })
  mkdirSync(output, { recursive: true })
  writeFileSync(
    join(shims, "bun"),
    [
      "#!/bin/sh",
      'out=""; id=""',
      "while [ $# -gt 0 ]; do",
      '  case "$1" in',
      '    --run-id) shift; id="$1" ;;',
      '    --output) shift; out="$1" ;;',
      "  esac",
      "  shift",
      "done",
      '[ -n "$id" ] || { echo "host stub: no --run-id crossed the compose boundary" >&2; exit 9; }',
      'printf "%s" "$id" > "$INBOUND_ID_FILE"',
      'write="$id"',
      '[ -n "$HOST_RUN_ID" ] && write="$HOST_RUN_ID"',
      'sed \'s/"runId":"[^"]*"/"runId":"\'"$write"\'"/\' "$PRODUCER_RUN" > "$out/terminal-app-current-todo.json"',
    ].join("\n"),
    { mode: 0o755 },
  )
  const snapshot = versions.probeSuiteSnapshot()
  const manifest = await versions.derivedSuiteManifest(snapshot)
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
  }).trim()
  const draft = initializeRunDraft({
    source: { kind: "live" },
    runId: "00000000000000000000000000000000",
    sourceRevision,
    manifest: { ...manifest, schemaVersion: 4 },
    intendedSubject: { kind: "term", id: "terminal-app", os: "macos" },
  })
  draft.subject = {
    kind: "term",
    id: "terminal-app",
    version: "2.15",
    os: "macos",
    osVersion: "26.6.2",
    outerTerminal: null,
    mux: null,
    config: null,
    permissions: null,
  }
  draft.identity = "unverified"
  // The launch receipt a real owned Mac run carries, copied verbatim from the 02:20 PST pass of
  // 2026-11-14 (run a3b238820289526e40d97d98b92188e4): placement binds Terminal.app's measured
  // bundle version to the run's declared 2.15, and a hand-authored receipt here would prove nothing.
  draft.origin = { kind: "collector", appLaunch: ownedMacLaunchReceipt() }
  // The identity replies Terminal.app actually answers (same run): DA1/DA2 are what bind the window
  // to the app, and the app answers no XTVERSION at all, which its rule forbids.
  draft.rawReplies["device.primary-da"] = "\x1b[?1;2c"
  draft.rawReplies["device.secondary-da"] = "\x1b[>1;95;0c\x1b[?1;2c"
  draft.measuredAt = "2026-10-06T23:41:34.869Z"
  writeFileSync(producer, JSON.stringify(finalizeCollectedDraft(draft as CapturedRunDraft)))
  const environment = {
    PATH: `${shims}:/usr/bin:/bin`,
    PRODUCER_RUN: producer,
    INBOUND_ID_FILE: witness,
    HOST_RUN_ID: hostRunId ?? "",
  }
  const previous = Object.entries(environment).map(([key, value]) => [key, process.env[key]] as const)
  Object.assign(process.env, environment)
  // The local owned route starts only on the host that owns the app (@cto 33963 condition 3), so the
  // pass is driven as it would run on the Mac, without pretending this machine launched the app.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
  try {
    const pass = await collectPass(output, { runner: "local" }, { contexts: ["terminal-app/macos"] })
    return { pass, witness, manifest, directory }
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform)
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

it("admits the identity the host consumed, not a fixture identity", async () => {
  // Placement of the same App original is proven on the ssh route below, where the transported run
  // carries the measured identity replies a real kitty run does; here the subject is the census's
  // terminal-app row, which has no placement identity profile of its own to satisfy.
  const { pass, witness, directory } = await composedOwnedPass()
  try {
    expect(pass.contexts).toHaveLength(1)
    const row = pass.contexts[0]!
    expect(row.error).toBeUndefined()
    expect(row.status).toBe("classified")
    expect(row.summary).toBeDefined()
    const draftPath = join(pass.directory, "first-pass", "term-terminal-app-macos.draft.json")
    const handed = parseJsonStrict(draftPath, readFileSync(draftPath, "utf8")) as { runId: string }
    // The identity the host was given, the identity it handed back, and the identity the pass graded
    // are one run — not a fixture that was minted before the pass and could never disagree.
    expect(readFileSync(witness, "utf8")).toBe(handed.runId)
    const original = JSON.parse(readFileSync(row.rawRun!, "utf8")) as { runId: string }
    expect(original.runId).toBe(handed.runId)
    // Placeability is the other half of AC3: the run this owned Mac row produced is the run the corpus
    // accepts, under the same identity — hand the graded original to the place path and read it back.
    const content = mkdtempSync(join(directory, "content"))
    copyFileSync(join(CONTENT, "features.json"), join(content, "features.json"))
    for (const name of ["probes-apps", "probes-libs", "probes-mux"]) mkdirSync(join(content, name))
    const manifest = {
      ...(await versions.derivedSuiteManifest(versions.probeSuiteSnapshot())),
      schemaVersion: 4 as const,
    }
    const placed = await placeCollectedRun(row.rawRun!, manifest, content)
    expect(basename(placed)).toContain(handed.runId)
    expect(loadStoredRuns(content, manifest.catalogIds!)).toMatchObject([{ runId: handed.runId }])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 120_000)

/**
 * @failure #33797 (@cto 16:10Z Q3): the window-22 rerun had no interval for the owned-app child or for
 *          the collection after it, so a slow pass could not say which side was slow; collection sits
 *          outside the transport and its sealed receipt, so its time is the pass row's to record.
 * @level    l1 — the real collectPass on the local owned route, with a host stub for the producer.
 */
it("times the owned-app child and the collection after it on the pass row, and only a collection that finished", async () => {
  const graded = await composedOwnedPass()
  try {
    const row = graded.pass.contexts[0]!
    expect(row.status).toBe("classified")
    expect(row.phases?.clock).toContain("monotonic")
    expect(row.phases?.intervals.map((interval) => interval.name)).toEqual(["owned-app child", "collection"])
    for (const interval of row.phases!.intervals) {
      expect(Number.isInteger(interval.durationMs) && interval.durationMs >= 0, interval.name).toBe(true)
    }
  } finally {
    rmSync(graded.directory, { recursive: true, force: true })
  }
  // A collection that refused never reports a collection interval: the child's own time still stands.
  const refused = await composedOwnedPass("ffffffffffffffffffffffffffffffff")
  try {
    const row = refused.pass.contexts[0]!
    expect(row.error).toBeDefined()
    expect(row.phases?.intervals.map((interval) => interval.name)).toEqual(["owned-app child"])
  } finally {
    rmSync(refused.directory, { recursive: true, force: true })
  }
}, 240_000)

it("refuses by name when the host hands back an identity it was not given", async () => {
  const { pass, directory } = await composedOwnedPass("ffffffffffffffffffffffffffffffff")
  try {
    const row = pass.contexts[0]!
    // The pass leaves the row unstarted and names the substitution: the host was given one identity
    // and handed back another, and the composer refuses rather than grading one run as the other.
    expect(row.error).toMatch(/terminal-app\/macos: Collector changed logical runId/)
    expect(pass.complete).toBe(false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}, 120_000)

it("records the host-written transport receipt as evidence and refuses anything else", () => {
  const directory = mkdtempSync(join(tmpdir(), "transport-proof-"))
  const path = join(directory, "transport-receipt.json")
  const receipt = {
    schemaVersion: 1,
    kind: "owned-app-transport",
    grants: "nothing",
    sourceRevision: ownedAppRevision,
    transport: "ssh:fixture@fixture.invalid",
    hostKeyFingerprint: "SHA256:fixture",
    resourceManifestSha256: "d".repeat(64),
    resourceFiles: 42,
    output: { directory: "/remote/stage/runs/cccccccccccc-kitty" },
  }
  const bytes = `${JSON.stringify(receipt, null, 2)}\n`
  writeFileSync(path, bytes)
  try {
    expect(readOwnedAppTransportProof(path, ownedAppRevision)).toEqual({
      runner: "ssh:fixture@fixture.invalid",
      hostKeyFingerprint: "SHA256:fixture",
      resourceManifestSha256: "d".repeat(64),
      resourceFiles: 42,
      receiptSha256: createHash("sha256").update(bytes).digest("hex"),
      remoteOutput: "/remote/stage/runs/cccccccccccc-kitty",
    })
    writeFileSync(path, JSON.stringify({ ...receipt, kind: "linux-xvfb-container" }))
    expect(() => readOwnedAppTransportProof(path, ownedAppRevision)).toThrow(
      /not a schemaVersion 1 owned-app-transport record/,
    )
    // A receipt that claims authority is refused: this kind records, it never grants.
    writeFileSync(path, JSON.stringify({ ...receipt, grants: "mutate+readback" }))
    expect(() => readOwnedAppTransportProof(path, ownedAppRevision)).toThrow(/this kind grants nothing/)
    // A receipt for another revision cannot stand in for the bytes this pass measured.
    writeFileSync(path, JSON.stringify({ ...receipt, sourceRevision: "e".repeat(40) }))
    expect(() => readOwnedAppTransportProof(path, ownedAppRevision)).toThrow(/names source/)
    // A light transport check never hashed the node_modules trees, so it can never be placed.
    writeFileSync(path, JSON.stringify({ ...receipt, check: "light" }))
    expect(() => readOwnedAppTransportProof(path, ownedAppRevision)).toThrow(/only a full check may be placed/)
    // A full one, and a receipt written before the field existed, are both placed.
    writeFileSync(path, JSON.stringify({ ...receipt, check: "full" }))
    expect(readOwnedAppTransportProof(path, ownedAppRevision).resourceFiles).toBe(42)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Requirement: private captures retain delegated identity and custody without a freeze pointer.
// The former final fixtures required candidate2 and could not exercise this private-only contract.
it.each([
  "matching",
  "producer-zero-review",
  "producer-pending",
  "linux-receipt",
  "source-negative-pending",
  "missing-collection-receipt",
  "foreign-run",
  "foreign-context",
] as const)("retains private delegated identity and custody: %s", async (fault) => {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-pending-handoff-"))
  const measuredTarget = specimen.subject
  const measuredAt = specimen.measuredAt
  let decidedIds: string[] = []
  const launcher = vi.spyOn(childProcesses, "spawnSync").mockImplementation((command, args) => {
    if (
      fault === "linux-receipt" &&
      command === "bash" &&
      Array.isArray(args) &&
      args.includes("alacritty") &&
      !args.includes("--mux")
    ) {
      const output = String(args.at(-1))
      const draft = JSON.parse(
        readFileSync(join(dirname(dirname(output)), "first-pass", "term-alacritty-linux.draft.json"), "utf8"),
      ) as RunDraft
      const run = {
        ...draft,
        subject: { ...measuredTarget, kind: "term", id: "alacritty", os: "linux" },
        identity: "unverified",
        origin: { kind: "collector" },
        measuredAt,
      }
      const raw = join(output, "fixture-run", "raw")
      mkdirSync(raw, { recursive: true })
      const producer = saveDaemonProbeRun(run as never, raw)
      writeFileSync(join(raw, "v3-run.draft.json"), readFileSync(producer))
      const collector = { frozenRunnerSha256: "a".repeat(64), buildReceiptSha256: "b".repeat(64) }
      writeFileSync(
        join(raw, "host-measured.json"),
        JSON.stringify({
          runId: run.runId,
          runtime: { imageId: "fixture-image", imageTarSha256: "c".repeat(64) },
          runnerArtifact: collector,
          clipboardProfile: "fixture",
          sourceArtifact: {},
        }),
      )
      writeFileSync(
        join(raw, "container-receipt.json"),
        JSON.stringify({
          runId: run.runId,
          collector,
          executable: { path: "/fixture", sha256: "d".repeat(64) },
          invocation: { path: "/fixture", sha256: "e".repeat(64) },
          sourceArtifact: { sha256: "f".repeat(64) },
          probeRun: { runId: run.runId, sha256: createHash("sha256").update(readFileSync(producer)).digest("hex") },
          display: { glxinfo: "fixture", geometry: "80x24" },
          clipboardFixture: { runId: run.runId, profile: "fixture", sha256: "a".repeat(64) },
        }),
      )
      expect(existsSync(join(raw, "run-receipt.json"))).toBe(false)
      return { pid: 1, output: [], stdout: "", stderr: "", status: 0, signal: null }
    }
    if (fault === "matching" && command === "bash" && Array.isArray(args) && args.includes("--mux-profile")) {
      // 33151: Screen's truecolor-on supplement run as the mux records it: its config, and no permissions.
      const output = String(args.at(-1))
      const draft = JSON.parse(
        readFileSync(join(dirname(dirname(output)), "first-pass", "mux-screen-linux.truecolor-on.draft.json"), "utf8"),
      ) as RunDraft
      decidedIds = String(args[args.indexOf("--ids") + 1]).split(",")
      const attempt = { scope: "probe" as const, startedAt: measuredAt }
      const muxRun = {
        ...structuredClone(draft),
        subject: {
          ...measuredTarget,
          kind: "mux",
          id: "screen",
          version: "5.0.2",
          os: "linux",
          outerTerminal: "kitty",
          mux: "screen",
          config: "screen: defscrollback 1000; truecolor on",
          permissions: null,
        },
        identity: "unverified",
        origin: { kind: "collector" },
        measuredAt: specimen.measuredAt,
        rawReplies: { ...draft.rawReplies, ...Object.fromEntries(decidedIds.map((id) => [id, '{"value":true}'])) },
        assertions: decidedIds.map((featureId) => ({
          featureId,
          kind: "positive",
          assertionType: "buffer_state",
          rawReplyRef: featureId,
          expected: "value=true",
          observed: '{"value":true}',
        })),
        results: draft.results.map((result) => {
          const index = decidedIds.indexOf(result.featureId)
          return index < 0
            ? result
            : {
                featureId: result.featureId,
                status: "supported",
                assertionType: "buffer_state",
                rawReplyRef: result.featureId,
                attempt,
                tests: [{ id: "criterion", status: "supported", attempt, assertionRefs: [index] }],
              }
        }),
      }
      const rawDir = join(output, "fixture-run", "raw")
      mkdirSync(rawDir, { recursive: true })
      writeFileSync(join(rawDir, "v3-run.draft.json"), JSON.stringify(muxRun))
      return { pid: 1, output: [], stdout: "", stderr: "", status: 0, signal: null }
    }
    if (
      fault === "source-negative-pending" &&
      command === "bash" &&
      Array.isArray(args) &&
      args.includes("alacritty") &&
      !args.includes("--mux")
    ) {
      const output = String(args.at(-1))
      const draft = JSON.parse(
        readFileSync(join(dirname(dirname(output)), "first-pass", "term-alacritty-linux.draft.json"), "utf8"),
      ) as RunDraft
      const appRun = {
        ...structuredClone(draft),
        subject: { ...measuredTarget, kind: "term", id: "alacritty", os: "linux" },
        identity: "unverified",
        origin: { kind: "collector" },
        measuredAt: specimen.measuredAt,
      }
      appRun.results[0]!.status = "probe-invalid"
      appRun.results[0]!.criterionBranch = SOURCE_NEGATIVE_REVIEW
      appRun.results[0]!.attempt = { scope: "probe", startedAt: measuredAt }
      appRun.results[0]!.reason = "Required source-negative review pending"
      appRun.results[0]!.tests = [
        {
          id: "review",
          status: "probe-invalid",
          attempt: { scope: "probe", startedAt: measuredAt },
          reason: "Required source-negative review pending",
        },
      ]
      const rawDir = join(output, "fixture-run", "raw")
      mkdirSync(rawDir, { recursive: true })
      writeFileSync(join(rawDir, "v3-run.draft.json"), JSON.stringify(appRun))
      return { pid: 1, output: [], stdout: "", stderr: "", status: 0, signal: null }
    }
    return {
      pid: 1,
      output: [],
      stdout: "",
      stderr: "fixture external route unavailable",
      status: 1,
      signal: null,
    }
  })
  let producerPath: string | undefined
  let producerBytes: string | undefined
  const collector = vi
    .spyOn(headless, "collectHeadlessRuns")
    .mockImplementation(async (_selectors, output, initializations) => {
      if (!output || !initializations) throw new Error("Expected initialized coordinator handoff")
      mkdirSync(output, { recursive: true })
      const handed = initializations.get("xtermjs")!
      const run = {
        ...structuredClone(handed.draft),
        runId: fault === "foreign-run" ? "foreign-logical-attempt" : handed.draft.runId,
        subject: { ...measuredTarget, kind: fault === "foreign-context" ? "term" : "lib" },
        identity: "unverified",
        origin: { kind: "collector" },
        measuredAt: specimen.measuredAt,
        ...(fault !== "foreign-context" && { runtimeIdentity: specimen.runtimeIdentity }),
      }
      if (fault === "source-negative-pending" || fault === "missing-collection-receipt") {
        run.results[0]!.status = "probe-invalid"
        run.results[0]!.criterionBranch = SOURCE_NEGATIVE_REVIEW
        run.results[0]!.attempt = { scope: "probe", startedAt: measuredAt }
        run.results[0]!.reason = "Required source-negative review pending"
        run.results[0]!.tests = [
          {
            id: "review",
            status: "probe-invalid",
            attempt: { scope: "probe", startedAt: measuredAt },
            reason: "Required source-negative review pending",
          },
        ]
      } else {
        run.results[0]!.tests = [
          { id: "review", status: "probe-todo", attempt: { scope: "none" }, reason: "Required review pending" },
        ]
      }
      if (fault === "producer-zero-review") {
        const attempt = { scope: "probe" as const, startedAt: specimen.measuredAt }
        const measured = run.results.filter((result) => !ENVIRONMENT_GROUP_IDS.includes(result.featureId as never))
        Object.assign(run, {
          rawReplies: Object.fromEntries(measured.map((result) => [result.featureId, '{"value":true}'])),
          assertions: measured.map(({ featureId }) => ({
            featureId,
            assertionType: "buffer_state",
            kind: "positive",
            rawReplyRef: featureId,
            expected: "value=true",
            observed: '{"value":true}',
          })),
          results: run.results.map((result) => {
            const index = measured.findIndex((entry) => entry.featureId === result.featureId)
            return index < 0
              ? result
              : {
                  featureId: result.featureId,
                  status: "supported",
                  assertionType: "buffer_state",
                  rawReplyRef: result.featureId,
                  attempt,
                  tests: [
                    {
                      id: "criterion",
                      status: "supported",
                      attempt,
                      assertionRefs: [index],
                      rawReplyRef: result.featureId,
                    },
                  ],
                }
          }),
        })
      }
      const path =
        fault.startsWith("producer-") || fault === "source-negative-pending" || fault === "missing-collection-receipt"
          ? saveDaemonProbeRun(run as never, output)
          : join(output, "pending.draft.json")
      if (
        !fault.startsWith("producer-") &&
        fault !== "source-negative-pending" &&
        fault !== "missing-collection-receipt"
      ) {
        writeFileSync(path, JSON.stringify(run))
      }
      if (fault.startsWith("producer-")) {
        producerPath = path
        producerBytes = readFileSync(path, "utf8")
        expect(() => saveDaemonProbeRun(run as never, output)).toThrow(/EEXIST/)
      }
      const collection = { directory: output, requested: ["xtermjs"], runs: [path], failures: [] }
      if (fault !== "missing-collection-receipt") {
        writeFileSync(join(output, "collection.json"), `${JSON.stringify(collection, null, 2)}\n`, { flag: "wx" })
      }
      return collection
    })
  try {
    const pass = await collectPass(directory, { runner: "local" })
    // 33963 (@cto A, conditions 2 and 3): a default collection NEVER starts an owned row, on any
    // host — including the Mac, which is the host where the implicit launch would have succeeded. The
    // row is named "not run", never an error, so the pass stays green for what the host can measure.
    const ownedRow = pass.contexts.find((entry) => entry.context.id === "terminal-app" && entry.context.os === "macos")!
    expect(ownedRow.status, ownedRow.error).toBe("not-started")
    expect(ownedRow.notRun).toMatch(
      /^not run: terminal-app\/macos (starts only when it is selected explicitly|starts through the owned route)/,
    )
    expect(ownedRow.error).toBeUndefined()
    expect(ownedRow.directory, "the default pass launched nothing for the owned row").toBeUndefined()
    expect(pass.errors.filter((error) => error.includes("terminal-app"))).toEqual([])
    // 33987 (@cto ruling C): every pass carries the declaration it retained beside its own runs.
    expect(pass.suiteManifest).toBe(`suites/${pass.probeHash}.json`)
    const retainedPath = join(pass.directory, pass.suiteManifest ?? "")
    expect(parseJsonStrict(retainedPath, readFileSync(retainedPath, "utf8"))).toMatchObject({
      probeHash: pass.probeHash,
    })
    if (fault === "linux-receipt") {
      const linux = pass.contexts.find(
        (entry) => entry.context.kind === "term" && entry.context.id === "alacritty" && entry.context.os === "linux",
      )!
      // Requirement: private collection preserves Linux source/custody evidence without sealing.
      // The old final fixture observed only a synthesized receipt after freeze-gated sealing.
      expect(linux.status, linux.error).toBe("classified")
      const raw = dirname(linux.rawRun!)
      const retained = JSON.parse(readFileSync(linux.rawRun!, "utf8")) as CapturedRunDraft
      const hostPath = join(raw, "host-measured.json")
      const containerPath = join(raw, "container-receipt.json")
      const host = parseJsonStrict(hostPath, readFileSync(hostPath, "utf8"))
      const container = parseJsonStrict(containerPath, readFileSync(containerPath, "utf8"))
      if (
        host === null ||
        typeof host !== "object" ||
        Array.isArray(host) ||
        !("runId" in host) ||
        !("runtime" in host) ||
        !("runnerArtifact" in host)
      ) {
        throw new Error(`${hostPath}: expected host identity and runtime receipt fields`)
      }
      if (
        container === null ||
        typeof container !== "object" ||
        Array.isArray(container) ||
        !("collector" in container) ||
        !("runId" in container) ||
        !("executable" in container) ||
        !("invocation" in container) ||
        !("sourceArtifact" in container) ||
        !("probeRun" in container) ||
        !("clipboardFixture" in container)
      ) {
        throw new Error(`${containerPath}: expected container identity and custody receipt fields`)
      }
      expect(host.runId).toBe(retained.runId)
      expect(host.runtime).toEqual({ imageId: "fixture-image", imageTarSha256: "c".repeat(64) })
      expect(host.runnerArtifact).toEqual(container.collector)
      expect(container.runId).toBe(retained.runId)
      expect(container.executable).toEqual({ path: "/fixture", sha256: "d".repeat(64) })
      expect(container.invocation).toEqual({ path: "/fixture", sha256: "e".repeat(64) })
      expect(container.sourceArtifact).toEqual({ sha256: "f".repeat(64) })
      expect(container.probeRun).toEqual({
        runId: retained.runId,
        sha256: createHash("sha256").update(readFileSync(linux.rawRun!)).digest("hex"),
      })
      expect(container.clipboardFixture).toEqual({
        runId: retained.runId,
        profile: "fixture",
        sha256: "a".repeat(64),
      })
      expect(retained).not.toHaveProperty("sealedAt")
      expect(existsSync(join(raw, "run-receipt.json"))).toBe(false)
      return
    }
    const row = pass.contexts.find((entry) => entry.context.kind === "lib" && entry.context.id === "xtermjs")!
    if (fault === "producer-zero-review" || fault === "producer-pending") {
      // The coordinator preserves the producer bytes under their original path.
      // Earlier snapshot tests did not verify exclusive writes and stable custody.
      expect(row.status, row.error).toBe("classified")
      expect(row.rawRun).toBe(producerPath)
      expect(readFileSync(row.rawRun!, "utf8")).toBe(producerBytes)
      if (fault === "producer-pending") {
        const retained = JSON.parse(producerBytes!) as CapturedRunDraft
        expect(retained.results[0]!.tests[0]!.status).toBe("probe-todo")
      }
      const receipt = JSON.parse(readFileSync(join(dirname(row.rawRun!), "collection.json"), "utf8")) as Pick<
        Awaited<ReturnType<typeof headless.collectHeadlessRuns>>,
        "runs"
      >
      expect(receipt.runs).toEqual([producerPath])
      expect(row.summary).toBeDefined()
      expect(row.classification).toBeDefined()
      return
    }
    if (fault === "matching" || fault === "source-negative-pending") {
      expect(row.status, row.error).toBe("classified")
      if (fault === "matching") {
        // 33151: a config supplement on a mux is identified by its recorded config; a mux records no permissions,
        // so none is required. The earlier rows only drove this supplement to a launcher failure, so they never
        // reached the identity check that refused Screen's 10:51 PST run ("run records no permissions").
        const screen = pass.contexts.find(
          (entry) => entry.context.kind === "mux" && entry.context.id === "screen" && entry.context.os === "linux",
        )!
        const supplement = screen.supplements?.[0]
        expect(supplement?.status, supplement?.error).toBe("classified")
        expect(supplement).not.toHaveProperty("permissions")
        // 34580: read the published pass, then its producer output; the retained forensic seed must not win.
        const published = JSON.parse(readFileSync(join(pass.directory, "pass.json"), "utf8")) as typeof pass
        const saved = published.contexts.find((entry) => entry.context.id === "screen")!.supplements![0]!
        const producer = JSON.parse(readFileSync(saved.rawRun!, "utf8")) as RunDraft
        expect([...saved.featureIds].sort()).toEqual([...decidedIds].sort())
        for (const featureId of saved.featureIds) {
          const result = producer.results.find((entry) => entry.featureId === featureId)
          expect(result, featureId).toMatchObject({
            status: "supported",
            attempt: { scope: "probe" },
            tests: [{ status: "supported", attempt: { scope: "probe" } }],
          })
          expect(saved.classification?.states[featureId], featureId).toBe("supported")
        }
        expect(existsSync(join(pass.directory, "mux-screen-linux.truecolor-on.draft.json"))).toBe(false)
      }
      if (fault === "source-negative-pending") {
        // #32038 (@cto a6dbdad3): pre-resolution headless drafts live under first-pass/<engine>.draft.json,
        // and the pass output set holds exactly one draft per measured engine — the file pass.json names.
        expect(existsSync(join(pass.directory, "first-pass", "xtermjs.draft.json"))).toBe(true)
        expect(existsSync(join(pass.directory, "first-pass", "README.md"))).toBe(true)
        expect(
          readdirSync(pass.directory).filter((name) => name.startsWith("lib-") && name.endsWith(".draft.json")),
        ).toEqual([])
        const libDrafts = readdirSync(join(pass.directory, "lib"))
          .filter((name) => name.endsWith(".draft.json"))
          .map((name) => join(pass.directory, "lib", name))
        expect(libDrafts).toEqual([row.rawRun])
        const collectionReceipt = JSON.parse(readFileSync(join(pass.directory, "lib", "collection.json"), "utf8")) as {
          runs: string[]
        }
        expect(collectionReceipt.runs).toEqual([row.rawRun])
        expect(collectionReceipt.runs.every((entry) => existsSync(entry))).toBe(true)
        const appRow = pass.contexts.find(
          (entry) => entry.context.kind === "term" && entry.context.id === "alacritty" && entry.context.os === "linux",
        )!
        expect(appRow.status, appRow.error).toBe("classified")
        const snapshots = readdirSync(dirname(appRow.rawRun!))
        expect(snapshots).toContain("v3-run.draft.json")
        expect(snapshots).toHaveLength(1)
        expect(appRow.rawRun).toBe(join(dirname(appRow.rawRun!), "v3-run.draft.json"))
        // 34623: an App's pre-measure seed (273 probe-todo, "Required probe test has not started") sat beside
        // pass.json after a classified run and was read as the run's result. Every draft at the top of the pass
        // folder is one pass.json names; App and supplement seeds live under first-pass/ like library seeds.
        const named = new Set(
          pass.contexts.flatMap((entry) => [entry.rawRun, ...(entry.supplements ?? []).map((s) => s.rawRun)]),
        )
        const unnamed = readdirSync(pass.directory)
          .filter((name) => name.endsWith(".draft.json"))
          .map((name) => join(pass.directory, name))
          .filter((path) => !named.has(path))
        expect(unnamed, "top-level drafts pass.json does not name").toEqual([])
        expect(existsSync(join(pass.directory, "first-pass", "term-alacritty-linux.draft.json"))).toBe(true)
        expect(existsSync(join(pass.directory, "first-pass", "term-alacritty-linux.read-allowed.draft.json"))).toBe(
          true,
        )
        expect(existsSync(join(pass.directory, "first-pass", "README.md"))).toBe(true)
        // Whatever pass.json names, classified or failed, exists and is the evidence.
        for (const path of named) if (path !== undefined) expect(existsSync(path), path).toBe(true)
      }
    } else if (fault === "missing-collection-receipt") {
      expect(row.status).toBe("not-started")
      expect(row.error).toMatch(/Missing headless collection receipt .*collection\.json/)
      expect(row.rawRun && existsSync(row.rawRun)).toBe(true)
    } else {
      expect(row.status).toBe("not-started")
      expect(row.error).toMatch(
        fault === "foreign-run" ? /changed logical runId/ : /expected current schema-4 lib:xtermjs context/,
      )
    }
    expect(pass.complete).toBe(false)
  } finally {
    collector.mockRestore()
    launcher.mockRestore()
    rmSync(directory, { recursive: true, force: true })
  }
})

// #33152: placement is where a hosted Terminal.app record without its owned window's launch and disposal
// stops; other hosted apps and the local owned-app route keep their own custody and must not be refused here.
describe("assertHostedWindowCustody", () => {
  const lacking = { "collector.collectionStatus": "collected" }
  it("refuses a hosted Terminal.app record lacking the launch and disposal entries", () => {
    expect(() =>
      assertHostedWindowCustody({ route: "hosted-workflow", os: "macos", id: "terminal-app" }, lacking, "run.json"),
    ).toThrow(
      "run.json: hosted Terminal.app record lacks collector.windowLaunchProof, so it cannot claim an owned window opened and closed by this run",
    )
  })
  it.each([
    { route: "hosted-workflow", os: "macos", id: "iterm2" },
    { route: "local-owned-app", os: "macos", id: "terminal-app" },
    { route: "hosted-workflow", os: "windows", id: "windows-terminal" },
  ] as const)("leaves $id on $route/$os to its own custody", (context) => {
    expect(() => assertHostedWindowCustody(context, lacking, "run.json")).not.toThrow()
  })
})

// 33872: a Linux launcher stood down by SIGTERM was reported as "exited null", which hid who stopped it.
describe("a collection child's exit words", () => {
  it("names the signal that ended a child, never its null status", () => {
    const killed = spawnSync("sh", ["-c", "kill -TERM $$"])
    expect(killed.status).toBeNull()
    expect(childExitWords(killed)).toBe("was killed by SIGTERM")
  })

  it("names the status of a child that exited on its own", () => {
    expect(childExitWords(spawnSync("sh", ["-c", "exit 3"]))).toBe("exited 3")
  })
})
