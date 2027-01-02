#!/usr/bin/env bun
/**
 * The existing collection entry point, extended toward the full 273-feature, 33-subject-configuration pass.
 * Bare/--plan prints a read-only census and historical Linux launcher recipes.
 * --collect --development invokes existing raw collectors, validates the current suite in memory,
 * and retains private classifications. WIP: headless, Linux and hosted dispatch are wired; other contexts
 * stays visible as unfinished work. No corpus placement or suite declaration.
 * Remaining platform routes and native qualification are unfinished. No deploy.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"
import {
  initializeRunDraft,
  recordCollectionFailure,
  recordCollectorSelection,
  recordCollectorAttempt,
  readCollectorAttempt,
  readCollectorSelection,
  resolveProbeIds,
  collectorIds,
  type CollectorAttempt,
  type RunDraft,
} from "@terminfo/probe-defs"
import { aggregateCurrentResults, type CurrentAggregate } from "../docs/data/release-scope.ts"
import { LINUX_SUPPLEMENTS, supplementOf, type ContextSupplement } from "../docs/data/context-supplements.ts"
import { decodeCollectorDraft } from "@terminfo/run-parser"
import { loadFeatures } from "@terminfo/catalog"
import { fullContextCensus, type CensusContext } from "../docs/data/full-census.ts"
import { parseJsonStrict, parseRun } from "@terminfo/run-parser"
import { assertPrivateCollectionOutput } from "../packages/admin/src/collected-run.ts"
import { selectAppProbes } from "../packages/terminfo.dev/src/probes/unified.ts"
import { assertTerminalWindowRecord } from "../packages/admin/src/terminal-window-record.ts"
import { classifyDevelopmentRun, readVerifiedArtifact } from "../docs/data/selected-results.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../packages/admin/versions.ts"
import { retainSuiteManifest } from "../packages/admin/suite-retention.ts"
import { collectHeadlessRuns } from "../packages/probes/collect-headless.ts"
import { TRANSPORT_RECEIPT_KIND } from "../packages/terminfo.dev/src/disposable-receipt.ts"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const CONTENT = join(ROOT, "content")

/**
 * How a Release 1 context is measured. Every value names an entry point that already exists.
 * "hosted-workflow" is the one value for every context a GitHub-hosted measurement workflow
 * collects — macOS and Windows share it because the route names the collection METHOD, and the
 * row's own `command` names which workflow runs: the platform belongs to the row, not the route.
 */
export type CollectionRoute = "linux-container" | "hosted-workflow" | "headless-termless" | "mux" | "local-owned-app"

export interface CollectionContext {
  /** The context id, as the published row is keyed by. */
  readonly id: string
  readonly os: string
  readonly kind: "term" | "lib" | "mux"
  readonly route: CollectionRoute | null
  /** The entry point that measures this row — the same one the row was measured with. */
  readonly command: string | null
  /** What must land before the row can produce an admissible run; null when nothing is pending. */
  readonly requires: string | null
  /** The committed run that shows why this row exists here, when one does; null otherwise. */
  readonly sourceRun: string | null
  /** Why the row has no route at all, named so it is reported and never dropped. */
  readonly uncollectable: string | null
}

/**
 * The launcher flags a live pass declares for a Linux row, never read from historical runs. A mux row runs
 * inside the Kitty the Kitty row measures: the launcher's `--mux` arm starts tmux or Screen in that PTY and
 * proves the attachment, and refuses any other outer terminal.
 */
function linuxLiveArgs(kind: CollectionContext["kind"], id: string): string[] {
  const target = kind === "mux" ? "kitty" : id
  return [
    "--target",
    target,
    "--preset",
    target === "kitty" ? "current" : "default",
    "--clipboard-profile",
    "default",
    ...(kind === "mux" ? ["--mux", id] : []),
  ]
}

/** The supplement's launcher argv: the row's own live flags with its profile pair replaced, then its ids. */
function supplementArgs(context: CollectionContext, supplement: ContextSupplement, ids: readonly string[]): string[] {
  const live = linuxLiveArgs(context.kind, context.id)
  const profile = live.indexOf("--clipboard-profile")
  if (profile < 0) throw new Error(`${context.id}: live launcher flags carry no clipboard profile to replace`)
  return [...live.slice(0, profile), ...supplement.launcherArgs, ...live.slice(profile + 2), "--ids", ids.join(",")]
}

/** Discover the existing launcher's retained raw file on either successful or failed exit. */
function linuxRawRun(output: string, runId: string): string | undefined {
  const runs = readdirSync(output, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  if (runs.length === 0) return undefined
  const run = runs[0]
  if (runs.length !== 1 || !run) {
    throw new Error(`Linux launcher produced ${runs.length} run directories in ${output}; expected exactly one`)
  }
  // An HTTP failure leaves its error response at v3-capture.json and the producer's draft in artifacts.
  for (const name of ["v3-run.json", "v3-run.draft.json", `artifacts/${runId}.draft.json`, "v3-capture.json"]) {
    const candidate = join(output, run.name, "raw", name)
    if (!existsSync(candidate)) continue
    const path = realpathSync(candidate)
    if (!path.startsWith(`${output}${sep}`)) throw new Error(`Linux raw output escaped its private context: ${path}`)
    return path
  }
  return undefined
}

/** A Linux app row runs the invocation the live pass declares; nothing is read back from a run. */
const linuxAppRow = (id: string): CollectionContext => ({
  id,
  os: "linux",
  kind: "term",
  route: "linux-container",
  command: `bash scripts/linux-container-run.sh ${linuxLiveArgs("term", id).join(" ")} <outdir>`,
  requires: null,
  sourceRun: null,
  uncollectable: null,
})

const macRow = (id: string): CollectionContext => ({
  id,
  os: "macos",
  kind: "term",
  route: "hosted-workflow",
  // Workflow defaults are empty and fail fast; pass context_matrix and probe_ids explicitly.
  command:
    `gh workflow run macos-measurement.yml --repo beorn/terminfo.dev --ref <exact-source-ref> -f context_matrix='{"include":[{"id":"${id}","bundle":"<bundle>"}]}' -f probe_ids=null, then ` +
    "gh run download <run-id> --repo beorn/terminfo.dev for the macos-<app>-<run-id>-<attempt> artifacts",
  requires: null,
  sourceRun: null,
  uncollectable: null,
})

// The register's headless OS sentinel maps to collection's historical unknown only here.
const engineRow = (id: string): CollectionContext => ({
  id,
  os: "unknown",
  kind: "lib",
  route: "headless-termless",
  command: `bun packages/admin/src/index.ts probe termless ${id}`,
  requires: null,
  sourceRun: null,
  uncollectable: null,
})

/**
 * macOS apps the admin launches and owns on this host. kitty is not one of them: its owned macOS
 * run was unadmitted for the missing capture adapter, and it was then recorded as not measurable on
 * the hosted runner (see UNMEASURABLE_MAC_APPS).
 *
 * An app enters this set only when its owned arm proves the window is ours before every touch, and
 * then with its own entry and its own after-merge read (@cto 33963 condition, verdict 2026-11-12).
 * Terminal.app checks its owned window before clipboard reads, writes and clears (7814de87,
 * @cto 77adaf80). iTerm2 checks its owned process/window before each request (614e7982,
 * @cto after-merge f44b2171); its owned arm supplies no clipboard fixture or hosted API-text reader.
 * Those observations remain unmeasured, without inheriting historical hosted results. Rex (#41973)
 * re-proves Rex Server's run-named session and Rex.app's window before each request;
 * its after-merge read is the issue's owned macOS suite run. Warp still needs its own admitted proof
 * before it can enter this set.
 */
const LOCAL_OWNED_MAC_APPS: ReadonlySet<string> = new Set<string>(["terminal-app", "iterm2", "rex"])

/**
 * A macOS row with a measured reason it cannot be collected at all, kept as a named fact instead of
 * a silent gap. kitty's GLFW finds no NSGL pixel format on the GitHub-hosted runner, so no window
 * opens and no collector runs: the receipt alone is not a read (2026-10-19, closing Option 2).
 * Evidence from hosted kitty run 39302236007 (#28021).
 */
const UNMEASURABLE_MAC_APPS: ReadonlyMap<string, { readonly runId: string; readonly reason: string }> = new Map([
  [
    "kitty",
    {
      runId: "39302236007",
      reason:
        'not measurable on the hosted runner: run 39302236007 failed at launch with "NSGL: Failed to find a suitable pixel format" / "Failed to create GLFWwindow ... requires working OpenGL 3.3 drivers", so no window opened and no collector ran (README sha256 6be5c15f..., launcher.log 5371bc9b...)',
    },
  ],
])

const localOwnedAppRow = (id: string): CollectionContext => ({
  id,
  os: "macos",
  kind: "term",
  route: "local-owned-app",
  command: `bun packages/admin/src/index.ts probe app ${id} --output <private-directory>`,
  requires: "an owned app window launched by the admin on this host (run-scoped instance group, recorded pid)",
  sourceRun: null,
  uncollectable: null,
})

const HOSTED_APP_ROWS: Record<"macos" | "windows", Array<{ id: string; bundle?: string }>> = {
  // Terminal.app and iTerm2 use local owned routes; never list them as hosted macOS rows.
  macos: [
    { id: "ghostty", bundle: "/Applications/Ghostty.app" },
    { id: "alacritty", bundle: "/Applications/Alacritty.app" },
    { id: "wezterm", bundle: "/Applications/WezTerm.app" },
    { id: "cursor", bundle: "/Applications/Grok Build.app" },
    { id: "com.microsoft.VSCode", bundle: "/Applications/Visual Studio Code.app" },
    { id: "warp", bundle: "/Applications/Warp.app" },
    { id: "cmux", bundle: "/Applications/cmux.app" },
  ],
  windows: [{ id: "windows-terminal" }, { id: "alacritty" }, { id: "wezterm" }, { id: "conhost" }, { id: "mintty" }],
}

/** Hosted app matrix rows for explicit workflow dispatch (workflows themselves default empty and fail fast). */
function hostedAppRows(os: "macos" | "windows"): Array<{ id: string; [key: string]: unknown }> {
  return HOSTED_APP_ROWS[os].map((row) => ({ ...row }))
}

/** Build the `gh workflow run` argv for a hosted macOS or Windows collection dispatch. */
export function hostedWorkflowDispatchArgs(options: {
  os: "macos" | "windows"
  workflow: string
  dispatchRef: string
  captureRunIds: Record<string, string>
  contextIds: readonly string[]
  probeIds?: readonly string[]
  facts?: boolean
}): string[] {
  const { os, workflow, dispatchRef, captureRunIds, contextIds, probeIds, facts } = options
  const wanted = new Set(contextIds)
  return [
    "gh",
    "workflow",
    "run",
    `${workflow}.yml`,
    "--repo",
    "beorn/terminfo.dev",
    "--ref",
    dispatchRef,
    "--field",
    `capture_run_ids=${JSON.stringify(captureRunIds)}`,
    "--field",
    `context_matrix=${JSON.stringify({
      include: hostedAppRows(os).filter((row) => wanted.has(row.id)),
    })}`,
    "--field",
    `probe_ids=${JSON.stringify(probeIds ?? null)}`,
    ...(os === "windows" ? ["--field", "windows_input=true"] : []),
    ...(facts && os === "macos" ? ["--field", "cohort=true"] : []),
  ]
}

export function collectionRoutes(
  expected: readonly CensusContext[],
  ownedMacApps: ReadonlySet<string> = LOCAL_OWNED_MAC_APPS,
): CollectionContext[] {
  const hosted = {
    macos: new Set(hostedAppRows("macos").map((row) => row.id)),
    windows: new Set(hostedAppRows("windows").map((row) => row.id)),
  }
  const contexts: CollectionContext[] = []
  for (const { terminalId: id, os, kind } of expected) {
    if (kind === "lib") continue
    if (kind === "mux" && os === "linux") {
      contexts.push({
        id,
        os,
        kind: "mux",
        route: "linux-container",
        command: `bash scripts/linux-container-run.sh ${linuxLiveArgs(kind, id).join(" ")} <outdir>`,
        requires: null,
        sourceRun: null,
        uncollectable: null,
      })
    } else if (kind === "mux") {
      contexts.push({
        id,
        os,
        kind: "mux",
        route: "mux",
        command: `bun packages/admin/src/index.ts probe mux ${id} --output <private-output>`,
        requires: "launch and qualify the named outer terminal and genuine mux identity on this host",
        sourceRun: null,
        uncollectable: null,
      })
    } else if (os === "linux") contexts.push(linuxAppRow(id))
    else if (os === "macos" && UNMEASURABLE_MAC_APPS.has(id)) {
      const fact = UNMEASURABLE_MAC_APPS.get(id)
      if (!fact) throw new Error(`UNMEASURABLE_MAC_APPS lost ${id} between has() and get()`)
      contexts.push({
        id,
        os,
        kind: "term",
        route: null,
        command: null,
        requires: null,
        sourceRun: fact.runId,
        uncollectable: fact.reason,
      })
      // Owned membership wins over the hosted matrix: a context whose arm can prove ownership is sent to
      // that route only, never to both (@cto 33963 condition 1).
    } else if (os === "macos" && ownedMacApps.has(id)) contexts.push(localOwnedAppRow(id))
    else if (os === "macos" && hosted.macos.has(id)) contexts.push(macRow(id))
    else if (os === "windows" && hosted.windows.has(id)) {
      contexts.push({
        id,
        os,
        kind: "term",
        route: "hosted-workflow",
        command:
          `gh workflow run windows-measurement.yml --repo beorn/terminfo.dev --ref <exact-source-ref> -f context_matrix='{"include":[{"id":"${id}"}]}' -f probe_ids=null -f windows_input=true, then ` +
          `gh run download <run-id> --repo beorn/terminfo.dev for the win32-${id}-<run-id>-<attempt> artifact`,
        requires: null,
        sourceRun: null,
        uncollectable: null,
      })
    } else {
      contexts.push({
        id,
        os,
        kind: "term",
        route: null,
        command: null,
        requires: null,
        sourceRun: null,
        uncollectable: `required route work: ${id}/${os} has no qualified automatic owned launch/capture recipe in the current collection routes`,
      })
    }
  }
  return contexts
}

/** Route the shared register after matching the collector's runtime engines to the catalog's own set. */
export function release1Census(engineBackends: readonly string[]): readonly CollectionContext[] {
  const census = fullContextCensus(CONTENT)
  const runtime = [...engineBackends].sort()
  // The committed catalog is the authority on which engines exist; a literal count here refused a
  // legitimate manifest change twice over (28385, area 15). Adding or dropping an engine still
  // shows up by name below, which is the check that keeps a different family from being published.
  if (runtime.join("\n") !== census.engines.join("\n")) {
    throw new Error(
      `Catalog/Termless engine membership differs: catalog [${census.engines.join(", ")}], runtime [${runtime.join(", ")}]`,
    )
  }
  return [...collectionRoutes(census.contexts), ...census.engines.map(engineRow)]
}

/** The engine backend names the collector would run, from the Termless manifest. */
export async function engineBackendsFromManifest(): Promise<string[]> {
  const { manifest } = await import("@termless/core")
  const backends = manifest().backends
  return Object.keys(backends).filter((name) => backends[name]?.type !== "os")
}

export interface CollectionPass {
  directory: string
  probeHash: string
  /** Relative name of the suite declaration this pass retained beside its runs (33987); absent on passes written before it. */
  suiteManifest?: string
  sourceRevision: string
  inputSha256: Record<string, string>
  catalogIds: string[]
  selection?: { contexts: string[]; ids?: string[] }
  attempt?: CollectorAttempt
  transport?: {
    runner: string
    hostKeyFingerprint: string
    resourceManifestSha256: string
    resourceFiles: number
    receiptSha256: string
    remoteOutput: string
  }
  hosted?: Array<{
    workflow: string
    ref: string
    sourceRevision: string
    checkedAt: string
    activeRuns: Array<{ id: number; status: string; headSha: string }>
    runId?: string
    attempt?: number
    jobs?: Array<{
      id: number
      name: string
      status: string
      conclusion: string | null
      executionSeconds: number | null
      unavailable?: string
    }>
    receiptPath?: string
    unavailable?: string
  }>
  contexts: Array<{
    context: CollectionContext
    status: "not-started" | "classified" | "failed"
    rawRun?: string
    directory?: string
    classification?: ReturnType<typeof classifyDevelopmentRun>
    summary?: CurrentAggregate
    transport?: CollectionPass["transport"]
    /** #33797 (@cto 16:10Z Q3): an owned-app context's intervals at this pass's own boundary, on this
     * process's monotonic clock; the transport's inner phases live in its sealed receipt instead. */
    phases?: { clock: string; intervals: Array<{ name: string; durationMs: number }> }
    error?: string
    reason?: string
    /**
     * Named when this host cannot start the row at all: the row is reported "not run" with this reason
     * and the pass stays green. It is never an error, because a Mac-only arm measured on Linux is a
     * fact about the host, not a failure of the collection (@cto 33963 condition 2).
     */
    notRun?: string
    /** Every declared supplement of this row, run or not, so a missing one is visible and never read as no result. */
    supplements?: SupplementRow[]
  }>
  errors: string[]
  complete: boolean
}

export interface SupplementRow {
  name: string
  featureIds: string[]
  runId: string
  status: "not-started" | "classified" | "failed"
  /** The run's own subject.permissions, read from the classified run. */
  permissions?: string
  rawRun?: string
  directory?: string
  classification?: ReturnType<typeof classifyDevelopmentRun>
  error?: string
  reason?: string
}

/**
 * Where an owned-app row starts. `local` is the historical behaviour. Any other runner is an
 * explicit ssh destination handed to the transport driver, which moves exact source to an existing
 * host and runs the identical argv there; the host and its trust are environment configuration
 * named on the command line, never product content.
 */
export interface OwnedAppTransportOptions {
  readonly runner: string
  readonly stage?: string
  readonly knownHosts?: string
  readonly removeStage?: boolean
  readonly sshTimeoutMs?: number
  readonly rsyncTimeoutMs?: number
  readonly reattachTimeoutMs?: number
}

function assertPositiveTimeoutMs(flag: string, value: number | undefined): void {
  if (value === undefined) return
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${flag} requires a positive whole number of milliseconds, got ${JSON.stringify(value)}`)
  }
}

/** The one owned-app argv both runners start from; the ssh runner hands the probe to the transport
 * driver, which runs exactly these arguments on the host. */
function contextNameOf(context: CollectionContext): string {
  return context.kind === "lib" ? `${context.id}/headless` : `${context.id}/${context.os}`
}

/**
 * An owned-app transport names where owned rows start. A selection holding no owned row would have the
 * flag silently ignored, and a mixed selection would have it ignored for every routed row, so both are
 * refused by name: the flag is used or refused, never accepted and ignored (@cto 33963 condition 3).
 */
export function assertOwnedTransportApplies(contexts: readonly CollectionContext[], runner: string): void {
  if (runner === "local") return
  const unowned = contexts.filter((context) => context.route !== "local-owned-app")
  if (unowned.length === 0) return
  throw new Error(
    `--owned-app-transport ${runner} starts owned-app rows on a host, but these selected contexts do not route there: ` +
      `${unowned.map(contextNameOf).join(", ")}. Select only owned contexts, or omit the transport flag; ` +
      `it is refused rather than accepted and ignored.`,
  )
}

/**
 * Whether this host can start an owned-app row. @cto 33963 condition 2: the owned route starts the app
 * on the host that owns it, so a local runner starts it only on macOS. An ssh runner starts it on the
 * host the caller named, which is that host's choice. A host that cannot start it says so by name and
 * the pass records the row "not run" instead of turning a host fact into a red collection.
 */
export function ownedRowVerdict(
  context: CollectionContext,
  runner: string,
  platform: string,
  explicitlySelected: boolean,
): { start: true } | { start: false; reason: string } {
  if (context.route !== "local-owned-app") return { start: true }
  // An owned transport names the host that owns the app, so it is that host's choice to start the row.
  if (runner !== "local") return { start: true }
  // @cto 33963 condition 3: an owned row never starts merely because the collection runs on a Mac.
  // The default pass is a census, so it reports the row instead of launching someone's app.
  if (!explicitlySelected) {
    return {
      start: false,
      reason:
        `not run: ${context.id}/${context.os} starts only when it is selected explicitly or an owned transport names its host; ` +
        `a default collection never starts an owned row`,
    }
  }
  if (platform === "darwin") return { start: true }
  return {
    start: false,
    reason:
      `not run: ${context.id}/${context.os} starts through the owned route on the host that owns it, and this host is ${platform}; ` +
      `run it on that host or pass --owned-app-transport ssh:<host>`,
  }
}

/**
 * A selection that NAMES an owned row this host cannot start is refused by name: it cannot measure it,
 * and returning a pass that quietly skipped the row it was asked for is the silent fallback this rule
 * exists to prevent. A selection that does not name it records the row "not run" instead.
 */
export function assertOwnedRowsStartable(
  contexts: readonly CollectionContext[],
  selected: readonly string[] | undefined,
  runner: string,
  platform: string,
): void {
  for (const context of contexts) {
    if (selected?.includes(contextNameOf(context)) !== true) continue
    const verdict = ownedRowVerdict(context, runner, platform, true)
    if (verdict.start) continue
    throw new Error(
      `${contextNameOf(context)} was selected explicitly, but ${verdict.reason}. ` +
        `Selecting it here cannot measure it, so the selection is refused rather than returning a pass that never ran it.`,
    )
  }
}

export function ownedAppCommand(
  context: CollectionContext,
  output: string,
  transport: OwnedAppTransportOptions,
  sourceRevision: string,
  runId: string,
  probeIds?: string[],
): { argv: string[]; label: string } {
  // An unknown id is refused here, against the catalogue already in this tree, before any host is
  // contacted. The daemon refuses it with the same sentence, but on the ssh route that arrives only
  // after the source copy (@cto 737a99e3 condition 2).
  if (probeIds !== undefined) selectAppProbes(probeIds)
  // `probe term` was never a registered verb, so no caller could have succeeded before this head.
  const probe = [
    "bun",
    "packages/admin/src/index.ts",
    "probe",
    "app",
    context.id,
    ...(probeIds === undefined ? [] : ["--probe-ids", JSON.stringify(probeIds)]),
  ]
  // #34018: the run identity is the composer's, on BOTH routes. The local route hands it to the same
  // admin flag the transport sets on the host, so a pass compares one identity either way.
  if (transport.runner === "local") {
    return {
      argv: [...probe, "--run-id", runId, "--output", output],
      label: `${labelOf(context)} owned-app collection`,
    }
  }
  if (!transport.knownHosts) {
    throw new Error(
      `${labelOf(context)}: an ssh owned-app transport requires --owned-app-known-hosts; trust is never invented`,
    )
  }
  assertPositiveTimeoutMs("--owned-app-ssh-timeout-ms", transport.sshTimeoutMs)
  assertPositiveTimeoutMs("--owned-app-rsync-timeout-ms", transport.rsyncTimeoutMs)
  assertPositiveTimeoutMs("--owned-app-reattach-timeout-ms", transport.reattachTimeoutMs)
  return {
    argv: [
      "bun",
      "scripts/owned-app-remote-run.ts",
      "--transport",
      transport.runner,
      ...(transport.stage === undefined ? [] : ["--stage", transport.stage]),
      "--output",
      output,
      "--source-revision",
      sourceRevision,
      "--context",
      context.id,
      "--run-id",
      runId,
      "--known-hosts",
      transport.knownHosts,
      ...(transport.removeStage ? ["--remove-stage"] : []),
      ...(transport.sshTimeoutMs === undefined ? [] : ["--ssh-timeout-ms", String(transport.sshTimeoutMs)]),
      ...(transport.rsyncTimeoutMs === undefined ? [] : ["--rsync-timeout-ms", String(transport.rsyncTimeoutMs)]),
      ...(transport.reattachTimeoutMs === undefined
        ? []
        : ["--reattach-timeout-ms", String(transport.reattachTimeoutMs)]),
      "--",
      ...probe,
    ],
    label: `${labelOf(context)} owned-app transport`,
  }
}

/** #33797: the clock an owned-app context's pass-level intervals are read on. */
const OWNED_APP_PHASE_CLOCK = "the collecting host's monotonic clock (performance.now), milliseconds"

/** Read the host-written transport receipt as the pass's own evidence shape. It grants nothing:
 * the receipt is a record of where a run started and what bytes it moved, never a permission.
 * The receipt is bound to the revision this pass asked for, so a receipt from another run cannot
 * stand in for the bytes this one measured. */
/** Where a context's owned-app artifacts land: the local route writes into the context's own
 * output, the transport driver into <output>/transport. The collector reads from here only. */
/** #33152: a hosted Terminal.app record without its owned window's launch and disposal cannot be placed. */
export function assertHostedWindowCustody(
  context: Pick<CollectionContext, "route" | "os" | "id">,
  rawReplies: Record<string, string>,
  path: string,
): void {
  if (context.route === "hosted-workflow" && context.os === "macos" && context.id === "terminal-app") {
    assertTerminalWindowRecord(rawReplies, path)
  }
}

export function ownedAppRunsDirectory(output: string, runner: string): string {
  return runner === "local" ? output : join(output, "transport")
}

export function readOwnedAppTransportProof(
  path: string,
  expectedRevision: string,
): NonNullable<CollectionPass["transport"]> {
  const bytes = readFileSync(path, "utf8")
  let value: unknown
  try {
    value = JSON.parse(bytes) as unknown
  } catch (cause) {
    throw new Error(`owned-app transport receipt is not JSON at ${path}`, { cause })
  }
  const receipt = value as {
    schemaVersion?: unknown
    kind?: unknown
    grants?: unknown
    sourceRevision?: unknown
    transport?: unknown
    hostKeyFingerprint?: unknown
    resourceManifestSha256?: unknown
    resourceFiles?: unknown
    check?: unknown
    output?: { directory?: unknown }
  }
  if (receipt.schemaVersion !== 1 || receipt.kind !== TRANSPORT_RECEIPT_KIND) {
    throw new Error(`owned-app transport receipt at ${path} is not a schemaVersion 1 owned-app-transport record`)
  }
  if (receipt.grants !== "nothing") {
    throw new Error(
      `owned-app transport receipt at ${path} claims ${JSON.stringify(receipt.grants)}; this kind grants nothing`,
    )
  }
  // The check depth is part of what a run is. A light transport check never hashed the staged
  // node_modules trees: it trusts them through the stage's marker, so its receipt can describe them
  // only by reference and cannot stand for bytes this corpus counts. A receipt written before the
  // field existed hashed everything, which is what a missing field means.
  if (receipt.check !== undefined && receipt.check !== "full") {
    throw new Error(
      `owned-app transport receipt at ${path} records a ${JSON.stringify(receipt.check)} check; only a full check may be placed`,
    )
  }
  if (receipt.sourceRevision !== expectedRevision) {
    throw new Error(
      `owned-app transport receipt at ${path} names source ${JSON.stringify(receipt.sourceRevision)}, not the collected ${expectedRevision}`,
    )
  }
  for (const field of ["transport", "hostKeyFingerprint", "resourceManifestSha256", "resourceFiles"] as const) {
    if (typeof receipt[field] !== "string" && typeof receipt[field] !== "number") {
      throw new Error(`owned-app transport receipt at ${path} omits ${field}`)
    }
  }
  if (typeof receipt.output?.directory !== "string") {
    throw new Error(`owned-app transport receipt at ${path} omits the remote output directory`)
  }
  return {
    runner: String(receipt.transport),
    hostKeyFingerprint: String(receipt.hostKeyFingerprint),
    resourceManifestSha256: String(receipt.resourceManifestSha256),
    resourceFiles: Number(receipt.resourceFiles),
    receiptSha256: createHash("sha256").update(bytes).digest("hex"),
    remoteOutput: receipt.output.directory,
  }
}

/** Collect privately against live suite bytes, retaining source and attempt facts. */
export async function collectPass(
  outputDirectory: string,
  ownedApp: OwnedAppTransportOptions = { runner: "local" },
  selection?: { contexts?: readonly string[]; ids?: readonly string[] },
  sourceRef?: string,
  policy?: { readonly cohort: true },
): Promise<CollectionPass> {
  const resolvedIds = selection?.ids === undefined ? undefined : resolveProbeIds(selection.ids)
  if (resolvedIds?.result === "invalid") {
    throw new Error(
      `Unknown or duplicate probe IDs: ${[...resolvedIds.unknownIds, ...resolvedIds.duplicateIds].join(", ")}`,
    )
  }
  const probeIds = resolvedIds?.probes.map((probe) => probe.id)
  const snapshot = probeSuiteSnapshot()
  const canonical = fullContextCensus(CONTENT).contexts
  assertPrivateCollectionOutput(outputDirectory)
  mkdirSync(outputDirectory, { recursive: true })
  const output = realpathSync(outputDirectory)
  const directory = mkdtempSync(join(output, "pass-"))
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim()
  // 33987 (@cto ruling C): an app, hosted or owned-app pass carries its own declaration, named the same way a
  // headless collection names its own, so every reader of an unplaced run reads the file beside the run.
  const suiteManifest = await retainSuiteManifest(directory, snapshot)
  const declaration = await derivedSuiteManifest(snapshot)
  const catalogIds = Object.keys(loadFeatures(CONTENT))
  const inputSha256: Record<string, string> = {}
  for (const path of new Set([
    ...snapshot.sourcePaths.map((path) => join(ROOT, path)),
    join(ROOT, "scripts/release1-collection.ts"),
    join(ROOT, "docs/data/full-census.ts"),
    join(ROOT, "content/features.json"),
    join(ROOT, "content/terminals.json"),
    join(ROOT, "scripts/linux-container-run.sh"),
    join(ROOT, "docs/data/selected-results.ts"),
    join(ROOT, "docs/data/release-scope.ts"),
    join(ROOT, "bun.lock"),
    join(ROOT, ".github/workflows/macos-measurement.yml"),
    join(ROOT, ".github/workflows/windows-measurement.yml"),
  ])) {
    inputSha256[path] = createHash("sha256").update(readFileSync(path)).digest("hex")
  }
  const declared = release1Census(await engineBackendsFromManifest()).map((context) =>
    context.route === "linux-container"
      ? {
          ...context,
          command: `bash scripts/linux-container-run.sh ${linuxLiveArgs(context.kind, context.id).join(" ")} <private-output>`,
        }
      : context,
  )
  const requestedContexts = selection?.contexts ?? declared.map(contextNameOf)
  for (const context of requestedContexts) {
    if (!canonical.some((row) => row.context === context)) throw new Error(`Unknown collection context ${context}`)
  }
  const selectedContexts = declared.filter((context) => requestedContexts.includes(contextNameOf(context)))
  const census = selectedContexts
  assertOwnedTransportApplies(census, ownedApp.runner)
  // @cto 33963 condition 2: an owned row is started by the host that owns the app. On a host that
  // cannot start it the row is recorded "not run" with the reason by name and the pass stays green;
  // a selection that names nothing this host CAN start refuses by name instead, because a request
  // that measures nothing must not come back looking like a pass.
  const explicitlySelected = (context: CollectionContext): boolean =>
    selection?.contexts?.includes(contextNameOf(context)) === true
  const verdictOf = (context: CollectionContext) =>
    ownedRowVerdict(context, ownedApp.runner, process.platform, explicitlySelected(context))
  const cannotStartOwned = (context: CollectionContext): boolean => verdictOf(context).start === false
  const notRunReason = (context: CollectionContext): string => {
    const verdict = verdictOf(context)
    if (verdict.start) {
      throw new Error(`internal: ${context.id}/${context.os} was asked for a not-run reason it does not have`)
    }
    return verdict.reason
  }
  assertOwnedRowsStartable(selectedContexts, selection?.contexts, ownedApp.runner, process.platform)
  const pass: CollectionPass = {
    directory,
    probeHash: snapshot.probeHash,
    suiteManifest,
    sourceRevision,
    inputSha256,
    catalogIds,
    ...(selection && {
      selection: {
        contexts: selectedContexts.map(contextNameOf),
        ...(probeIds === undefined ? {} : { ids: probeIds }),
      },
    }),
    contexts: [],
    ...(policy?.cohort && { hosted: [] }),
    errors: [],
    complete: false,
  }
  const drafts = new Map<string, { draft: RunDraft; path: string }>()
  for (const context of census) {
    const draft = initializeRunDraft({
      source: { kind: "live" },
      runId: randomBytes(16).toString("hex"),
      sourceRevision,
      manifest: declaration,
      intendedSubject: {
        kind: context.kind,
        id: context.id,
        os: context.kind === "lib" ? process.platform : context.os,
      },
    })
    const path = firstPassDraftPath(
      directory,
      context.kind === "lib" ? context.id : `${context.kind}-${context.id}-${context.os}`,
    )
    // The seed draft names where its schedule came from (#45070): a bare cohort, or an explicit list
    // with the cohort ids it omits, so a partial run can say "268 of 269, missing sgr.hidden" itself.
    const cohort = snapshot.probes[context.kind]
    recordCollectorSelection(draft, probeIds ?? cohort, probeIds === undefined ? undefined : cohort)
    if (probeIds?.length === 0) {
      recordCollectorAttempt(draft, { ids: [], result: "empty" })
      pass.contexts.push({ context, status: "not-started", rawRun: path, reason: "Explicit empty probe selection" })
    }
    writeFileSync(path, `${JSON.stringify(draft, null, 2)}\n`, { flag: "wx" })
    drafts.set(coverageKey(context.kind, context.id, context.os), { draft, path })
  }
  if (census.length === 0 || probeIds?.length === 0) {
    pass.attempt = { ids: probeIds ?? [], result: "empty" }
    writeFileSync(join(directory, "pass.json"), `${JSON.stringify(pass, null, 2)}\n`, { flag: "wx" })
    return pass
  }
  const suites = new Map([[snapshot.probeHash, declaration]])
  const files = new Map<string, string[]>()
  const failures = new Map<string, string>()
  if (census.some((context) => context.kind === "lib")) {
    try {
      const collected = await collectHeadlessRuns(
        census.filter((context) => context.kind === "lib").map((context) => context.id),
        join(directory, "lib"),
        new Map(
          census
            .filter((context) => context.kind === "lib")
            .map((context) => {
              const handed = drafts.get(coverageKey(context.kind, context.id, context.os))
              if (!handed) throw new Error(`Missing initialized headless context ${context.id}`)
              return [context.id, handed]
            }),
        ),
        probeIds,
      )
      for (const failure of collected.failures) failures.set(failure.backend, failure.error)
      for (const path of collected.runs) {
        try {
          const file = realpathSync(path)
          if (!file.startsWith(`${directory}${sep}`)) {
            throw new Error(`collector returned raw output outside this private pass: ${file}`)
          }
          // This header only routes the file to its context; canonical parseRun validates every byte below.
          const header = JSON.parse(readFileSync(file, "utf8")) as {
            schemaVersion?: unknown
            subject?: { id?: unknown }
            target?: { id?: unknown }
          }
          // Preserve historical raw output custody before the current-contract refusal below.
          const id = header.schemaVersion === 4 ? header.subject?.id : header.target?.id
          if (typeof id !== "string" || !census.some((row) => row.kind === "lib" && row.id === id)) {
            throw new Error(`headless collector returned an unexpected target in ${file}`)
          }
          files.set(id, [...(files.get(id) ?? []), file])
        } catch (error) {
          pass.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      pass.errors.push(`headless collection: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const hosted = collectHostedArtifacts(
    census,
    directory,
    sourceRevision,
    snapshot.probeHash,
    inputSha256[join(ROOT, "bun.lock")] as string,
    pass.errors,
    drafts,
    selection ? (probeIds ?? snapshot.probes.term) : undefined,
    sourceRef,
    pass.hosted,
  )
  for (const context of census) {
    const row: CollectionPass["contexts"][number] = { context, status: "not-started" }
    // #33797: set once an owned-app child returns, so "collection" is timed from there to classification.
    let collectionStart: number | undefined
    pass.contexts.push(row)
    const handed = drafts.get(coverageKey(context.kind, context.id, context.os))
    if (!handed) throw new Error(`Context ${context.id} lost initialized draft`)
    if (cannotStartOwned(context)) {
      row.notRun = notRunReason(context)
      row.reason = row.notRun
      continue
    }
    row.rawRun = handed.path
    try {
      let path: string
      if (context.route === "linux-container") {
        const output = join(directory, "linux", context.id)
        row.directory = output
        mkdirSync(output, { recursive: true })
        runChild(
          [
            "bash",
            "scripts/linux-container-run.sh",
            ...linuxLiveArgs(context.kind, context.id),
            ...(probeIds === undefined ? [] : ["--ids", probeIds.join(",")]),
            output,
          ],
          `${labelOf(context)} Linux collection`,
          {
            stdout: join(output, "launcher.stdout.log"),
            stderr: join(output, "launcher.stderr.log"),
          },
          // The launcher's host readback (getTrustedSuiteReceipt) refuses without this pass's suite and source.
          {
            TERMINFO_CAPTURE_RUN_ID: handed.draft.runId,
            TERMINFO_PROBE_HASH: snapshot.probeHash,
            TERMINFO_SOURCE_REVISION: sourceRevision,
          },
        )
        const retained = linuxRawRun(output, handed.draft.runId)
        if (!retained) throw new Error(`Linux launcher produced no raw run in ${output}`)
        path = retained
      } else if (context.route === "local-owned-app") {
        const output = join(directory, "owned-app", context.id)
        row.directory = output
        mkdirSync(output, { recursive: true })
        const command = ownedAppCommand(context, output, ownedApp, sourceRevision, handed.draft.runId, probeIds)
        const childStart = performance.now()
        runChild(
          command.argv,
          command.label,
          {
            stdout: join(output, "launcher.stdout.log"),
            stderr: join(output, "launcher.stderr.log"),
          },
          { TERMINFO_CAPTURE_RUN_ID: handed.draft.runId },
        )
        collectionStart = performance.now()
        row.phases = {
          clock: OWNED_APP_PHASE_CLOCK,
          intervals: [{ name: "owned-app child", durationMs: Math.round(collectionStart - childStart) }],
        }
        // One home for the transport's artifacts: the driver writes the run JSON and the receipt
        // into <output>/transport, so the collector reads them from exactly there.
        const runsDirectory = ownedAppRunsDirectory(output, ownedApp.runner)
        if (ownedApp.runner !== "local") {
          const proof = readOwnedAppTransportProof(join(runsDirectory, "transport-receipt.json"), sourceRevision)
          row.transport = proof
          pass.transport = proof
        }
        const runs = readdirSync(runsDirectory).filter(
          (entry) => entry.endsWith(".json") && entry !== "transport-receipt.json" && entry !== "probe-argv.json",
        )
        if (runs.length !== 1 || !runs[0]) {
          throw new Error(`owned-app probe produced ${runs.length} run JSON files in ${output}; expected exactly one`)
        }
        path = realpathSync(join(runsDirectory, runs[0]))
        if (!path.startsWith(`${output}${sep}`)) {
          throw new Error(`owned-app raw output escaped its private context: ${path}`)
        }
      } else if (context.route === "hosted-workflow") {
        const artifact = hosted.get(coverageKey(context.kind, context.id, context.os))
        if (!artifact) throw new Error("hosted dispatch lost its expected context result")
        row.directory = artifact.directory
        if (artifact.reason) {
          row.reason = artifact.reason
          continue
        }
        if (artifact.path) row.rawRun = artifact.path
        if (artifact.error) throw new Error(artifact.error)
        if (!artifact.path) throw new Error(`hosted artifact has no raw run in ${artifact.directory}`)
        path = artifact.path
      } else if (context.kind === "lib") {
        const paths = files.get(context.id) ?? []
        if (failures.has(context.id)) throw new Error(failures.get(context.id))
        if (paths.length !== 1 || !paths[0]) {
          throw new Error(`headless collector produced ${paths.length} raw runs; expected exactly one`)
        }
        path = paths[0]
      } else {
        throw new Error(
          context.route === null
            ? (context.uncollectable ?? "required route work")
            : context.kind === "mux"
              ? "required route work: launch and prove the named outer terminal and genuine mux identity"
              : `required automation work: ${context.route} dispatch is not wired yet`,
        )
      }
      row.rawRun = path
      const raw = readFileSync(path, "utf8")
      const header = JSON.parse(raw) as { schemaVersion?: unknown }
      if (header.schemaVersion === 4) {
        const decoded = decodeCollectorDraft(path, raw, declaration, sourceRevision)
        if (decoded.kind === "empty-selection") {
          row.status = "not-started"
          row.reason = "Explicit empty probe selection"
          continue
        }
        if (decoded.run.runId !== handed.draft.runId) {
          throw new Error(`Collector changed logical runId for ${labelOf(context)}`)
        }
        if (
          decoded.run.subject?.kind !== context.kind ||
          decoded.run.subject.id !== context.id ||
          (context.kind !== "lib" && decoded.run.subject.os !== context.os)
        ) {
          throw new Error(
            `raw draft does not identify the expected current schema-4 ${context.kind}:${context.id} context`,
          )
        }
        if (context.kind === "lib") {
          const collectionPath = join(dirname(path), "collection.json")
          if (!existsSync(collectionPath)) throw new Error(`Missing headless collection receipt ${collectionPath}`)
          const receipt = JSON.parse(readFileSync(collectionPath, "utf8")) as { runs?: unknown }
          if (!Array.isArray(receipt.runs) || !receipt.runs.includes(path)) {
            throw new Error(`Headless collection receipt ${collectionPath} does not list ${path} in runs`)
          }
        }
      }
      const run = parseRun(path, readFileSync(path, "utf8"), catalogIds, suites)
      if (
        run.schemaVersion !== 4 ||
        run.subject.kind !== context.kind ||
        run.subject.id !== context.id ||
        (context.kind !== "lib" && run.subject.os !== context.os)
      ) {
        throw new Error(`raw run does not identify the expected current schema-4 ${context.kind}:${context.id} context`)
      }
      if (run.runId !== handed.draft.runId) throw new Error(`Collector changed logical runId for ${labelOf(context)}`)
      assertHostedWindowCustody(context, run.rawReplies, path)
      if (!run.suiteComplete) throw new Error(`raw run is incomplete for current suite ${snapshot.probeHash}`)
      if (run.sourceRevision !== sourceRevision) {
        throw new Error(`raw source ${run.sourceRevision} differs from pass source ${sourceRevision}`)
      }
      const textSnapshots = new Map<string, Uint8Array>()
      for (const ref of run.textSnapshotRefs) {
        textSnapshots.set(ref, readVerifiedArtifact(dirname(path), ref, path, "text-snapshot"))
      }
      if (!run.results || !run.catalogIds) throw new Error("Current run lacks frozen results")
      row.summary = aggregateCurrentResults(run.results, run.catalogIds)
      row.classification = classifyDevelopmentRun(run)
      row.status = "classified"
      if (collectionStart !== undefined && row.phases) {
        row.phases.intervals.push({ name: "collection", durationMs: Math.round(performance.now() - collectionStart) })
      }
    } catch (error) {
      row.error = `${labelOf(context)}: ${error instanceof Error ? error.message : String(error)}`
      if ((context.route === "linux-container" || context.route === "hosted-workflow") && row.directory) {
        try {
          const actualPath =
            context.route === "linux-container"
              ? linuxRawRun(row.directory, handed.draft.runId)
              : row.rawRun !== handed.path
                ? row.rawRun
                : undefined
          if (actualPath) {
            row.rawRun = actualPath
            // Bind failure custody only; canonical parsing still validates the original bytes.
            const actual = parseJsonStrict(actualPath, readFileSync(actualPath, "utf8")) as Partial<RunDraft> | null
            const ids = [...(probeIds ?? snapshot.probes[context.kind])]
            if (
              !actual ||
              actual.schemaVersion !== 4 ||
              actual.source?.kind !== "live" ||
              actual.runId !== handed.draft.runId ||
              actual.sourceRevision !== sourceRevision ||
              actual.probeHash !== snapshot.probeHash ||
              actual.suiteId !== snapshot.probeHash ||
              !actual.rawReplies
            ) {
              throw new Error(`Collector failure output differs from delegated identity: ${actualPath}`)
            }
            const actualSelection = readCollectorSelection(actual.rawReplies)
            const actualAttempt = readCollectorAttempt(actual.rawReplies)
            if (
              !actualSelection ||
              actualSelection.ids.join("\n") !== ids.join("\n") ||
              !actualAttempt ||
              actualAttempt.ids.join("\n") !== ids.join("\n")
            ) {
              throw new Error(`Collector failure output differs from delegated selection/attempt: ${actualPath}`)
            }
            row.status = actualAttempt.startedAt ? "failed" : "not-started"
            continue
          }
        } catch (custodyError) {
          row.reason = `Untrusted collector failure output: ${custodyError instanceof Error ? custodyError.message : String(custodyError)}`
        }
      }
      const retained = JSON.parse(readFileSync(handed.path, "utf8")) as RunDraft
      const previousAttempt = readCollectorAttempt(retained.rawReplies)
      if (
        previousAttempt?.result === "completed" ||
        previousAttempt?.result === "failed" ||
        previousAttempt?.result === "cancelled"
      ) {
        row.status = "failed"
        continue
      }
      const actualStart = previousAttempt?.startedAt
      const ids = [...(probeIds ?? snapshot.probes[context.kind])]
      recordCollectorAttempt(retained, {
        ...previousAttempt,
        ids,
        ...(actualStart && { startedAt: actualStart }),
        result: "failed",
        error: previousAttempt?.error ?? row.error,
      })
      if (actualStart) {
        recordCollectionFailure(retained, actualStart, previousAttempt?.error ?? row.error, ids)
      }
      row.status = actualStart ? "failed" : "not-started"
      if (!actualStart) {
        for (const result of retained.results) {
          if (result.status === "probe-todo" && ids.includes(result.featureId)) result.reason = row.error
        }
      }
      writeFileSync(handed.path, `${JSON.stringify(retained, null, 2)}\n`)
    }
  }
  for (const row of pass.contexts) {
    const { context } = row
    // Linux App rows and, since #33151, the mux rows with a declared second profile (Screen, tmux).
    if (context.route !== "linux-container" || (context.kind !== "term" && context.kind !== "mux")) continue
    const declared = LINUX_SUPPLEMENTS[context.id] ?? []
    if (declared.length === 0) continue
    row.supplements = declared.map((supplement) =>
      runSupplement(context, supplement, {
        directory,
        sourceRevision,
        snapshot,
        declaration,
        suites,
        catalogIds,
        probeIds,
      }),
    )
    // A declared launch that died is a pass error; the default row keeps its own status. A selection that excludes
    // every declared id is a reason, never an error.
    for (const supplement of row.supplements) if (supplement.error) pass.errors.push(supplement.error)
  }
  // A row this host cannot start is accounted for by name, not counted as measured: it carries
  // `notRun` and is excluded from the completeness test, so a Linux pass is complete for what Linux
  // can measure instead of red for a Mac arm it was never able to run.
  const eligible = pass.contexts.filter((row) => row.notRun === undefined)
  for (const [path, hash] of Object.entries(inputSha256)) {
    try {
      if (createHash("sha256").update(readFileSync(path)).digest("hex") !== hash) {
        pass.errors.push(`Pass input changed during collection: ${path}`)
      }
    } catch (error) {
      pass.errors.push(
        `Pass input cannot be re-read: ${path}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  pass.complete =
    pass.contexts.length === 33 &&
    catalogIds.length === 273 &&
    pass.errors.length === 0 &&
    eligible.length > 0 &&
    eligible.every((row) => row.summary?.complete === true)
  writeFileSync(join(directory, "pass.json"), `${JSON.stringify(pass, null, 2)}\n`, { flag: "wx" })
  return pass
}

/**
 * Where a pre-measure seed draft goes (#32038 @cto a6dbdad3; #34623 for App and supplement seeds): under
 * <pass>/first-pass/<name>.draft.json, outside the pass output set, so a seed whose run later lands elsewhere is
 * never read as that run. `../pass.json` rawRun stays the sole authority; on a failure it may name the seed here.
 */
function firstPassDraftPath(directory: string, name: string): string {
  const firstPass = join(directory, "first-pass")
  mkdirSync(firstPass, { recursive: true })
  const firstPassReadme = join(firstPass, "README.md")
  if (!existsSync(firstPassReadme)) {
    writeFileSync(
      firstPassReadme,
      "# Historical first-pass drafts\n\nPre-resolution intermediate drafts retained for collector forensics, not run outputs; `../pass.json` (`contexts[].rawRun`, `contexts[].supplements[].rawRun`) is the sole authority for which draft was graded.\n",
    )
  }
  return join(firstPass, `${name}.draft.json`)
}

/**
 * One supplement launch: its own draft and run id, only its declared ids (narrowed by the pass's selection), and its
 * classified run kept beside the default row. A failure stays on the supplement and never touches the default row.
 */
function runSupplement(
  context: CollectionContext,
  supplement: ContextSupplement,
  pass: {
    directory: string
    sourceRevision: string
    snapshot: ReturnType<typeof probeSuiteSnapshot>
    declaration: Awaited<ReturnType<typeof derivedSuiteManifest>>
    suites: Parameters<typeof parseRun>[3]
    catalogIds: string[]
    probeIds: string[] | undefined
  },
): SupplementRow {
  const ids = supplement.featureIds.filter((id) => pass.probeIds === undefined || pass.probeIds.includes(id))
  const row: SupplementRow = {
    name: supplement.name,
    featureIds: [...supplement.featureIds],
    runId: randomBytes(16).toString("hex"),
    status: "not-started",
  }
  if (ids.length === 0) {
    row.reason = "The pass's probe selection excludes every id this supplement declares"
    return row
  }
  const label = `${labelOf(context)} ${supplement.name} supplement`
  try {
    const draft = initializeRunDraft({
      source: { kind: "live" },
      runId: row.runId,
      sourceRevision: pass.sourceRevision,
      manifest: pass.declaration,
      intendedSubject: { kind: context.kind, id: context.id, os: context.os },
    })
    recordCollectorSelection(draft, ids, pass.probeIds === undefined ? undefined : supplement.featureIds)
    const draftPath = firstPassDraftPath(
      pass.directory,
      `${context.kind}-${context.id}-${context.os}.${supplement.name}`,
    )
    writeFileSync(draftPath, `${JSON.stringify(draft, null, 2)}\n`, { flag: "wx" })
    row.rawRun = draftPath
    const output = join(pass.directory, "linux", `${context.id}.${supplement.name}`)
    row.directory = output
    mkdirSync(output, { recursive: true })
    runChild(
      ["bash", "scripts/linux-container-run.sh", ...supplementArgs(context, supplement, ids), output],
      label,
      { stdout: join(output, "launcher.stdout.log"), stderr: join(output, "launcher.stderr.log") },
      {
        TERMINFO_CAPTURE_RUN_ID: row.runId,
        TERMINFO_PROBE_HASH: pass.snapshot.probeHash,
        TERMINFO_SOURCE_REVISION: pass.sourceRevision,
      },
    )
    const path = linuxRawRun(output, row.runId)
    if (!path) throw new Error(`Linux launcher produced no raw run in ${output}`)
    row.rawRun = path
    const run = parseRun(path, readFileSync(path, "utf8"), pass.catalogIds, pass.suites)
    if (
      run.schemaVersion !== 4 ||
      run.subject.kind !== context.kind ||
      run.subject.id !== context.id ||
      run.subject.os !== context.os
    ) {
      throw new Error(`raw run does not identify the expected ${context.kind}:${context.id} context`)
    }
    if (run.runId !== row.runId) throw new Error(`Collector changed logical runId for ${label}`)
    if (run.sourceRevision !== pass.sourceRevision) {
      throw new Error(`raw source ${run.sourceRevision} differs from pass source ${pass.sourceRevision}`)
    }
    // A run names its supplement by the one field that supplement declares (@cto 4a546051): an App's recorded
    // permissions or a mux's recorded config. A mux records no permissions, so none is required of it (33151).
    if (supplementOf(run.subject)?.name !== supplement.name) {
      throw new Error(
        `${label} run records neither its declared permissions nor its declared config (permissions ${JSON.stringify(
          run.subject.permissions,
        )}, config ${JSON.stringify(run.subject.config)})`,
      )
    }
    if (run.subject.permissions) row.permissions = run.subject.permissions
    row.classification = classifyDevelopmentRun(run)
    row.status = "classified"
  } catch (error) {
    row.error = `${label}: ${error instanceof Error ? error.message : String(error)}`
    row.status = row.directory ? "failed" : "not-started"
    // #33497: a launch that died after the collector wrote its draft keeps that draft's own words and path.
    // Reading it only adds; the launch error above stays first and the row stays failed.
    if (row.directory) {
      try {
        const retained = linuxRawRun(row.directory, row.runId)
        const actual = retained
          ? (parseJsonStrict(retained, readFileSync(retained, "utf8")) as Partial<RunDraft> | null)
          : undefined
        if (retained && actual?.runId === row.runId && actual.rawReplies) {
          row.rawRun = retained
          const recorded = [readCollectorAttempt(actual.rawReplies)?.error, actual.rawReplies["collector.prerequisite"]]
          const said = recorded.filter(
            (text, index): text is string =>
              typeof text === "string" && text !== "" && recorded.indexOf(text) === index,
          )
          if (said.length > 0) row.error += `; collector recorded: ${said.join("; ")} (${retained})`
        }
      } catch (readError) {
        row.error += `; retained collector output unreadable: ${readError instanceof Error ? readError.message : String(readError)}`
      }
    }
  }
  return row
}

/** Dispatch each existing hosted matrix once and retain every job's companion artifacts. */
function collectHostedArtifacts(
  census: readonly CollectionContext[],
  directory: string,
  sourceRevision: string,
  probeHash: string,
  lockSha256: string,
  errors: string[],
  drafts: ReadonlyMap<string, { draft: RunDraft; path: string }>,
  probeIds?: readonly string[],
  sourceRef?: string,
  hosted?: CollectionPass["hosted"],
): Map<string, { directory: string; path?: string; error?: string; reason?: string }> {
  const results = new Map<string, { directory: string; path?: string; error?: string; reason?: string }>()
  if (!census.some((context) => context.route === "hosted-workflow")) return results
  const root = join(directory, "hosted")
  const logs = (directory: string, step: string) => ({
    stdout: join(directory, `${step}.stdout.log`),
    stderr: join(directory, `${step}.stderr.log`),
  })
  let branch: string
  let dispatchRef: string
  try {
    mkdirSync(root, { recursive: true })
    if (sourceRef === undefined) {
      branch = runChild(["git", "symbolic-ref", "--short", "HEAD"], "hosted source branch", logs(root, "branch")).trim()
      const remote = runChild(
        ["git", "ls-remote", "--exit-code", "origin", `refs/heads/${branch}`],
        "hosted source revision",
        logs(root, "remote"),
      ).trim()
      if (!branch || remote !== `${sourceRevision}\trefs/heads/${branch}`) {
        throw new Error(
          `hosted source revision ${sourceRevision} is not the published branch ${branch}; publish that exact component branch before dispatch`,
        )
      }
      dispatchRef = `refs/heads/${branch}`
    } else {
      branch = sourceRef
      const remote = runChild(
        [
          "git",
          "ls-remote",
          "origin",
          `refs/heads/${sourceRef}`,
          `refs/tags/${sourceRef}`,
          `refs/tags/${sourceRef}^{}`,
        ],
        "hosted source revision",
        logs(root, "remote"),
      )
      const refs = new Map(
        remote
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [oid, name] = line.split("\t")
            return [name, oid] as const
          }),
      )
      const actual = [`refs/heads/${sourceRef}`, `refs/tags/${sourceRef}^{}`, `refs/tags/${sourceRef}`]
        .map((reference) => ({ reference, revision: refs.get(reference) }))
        .find((entry) => entry.revision !== undefined)
      if (actual?.revision !== sourceRevision) {
        throw new Error(
          `hosted source ref ${sourceRef} resolves to ${actual?.revision ?? "no published revision"}, not measured source ${sourceRevision}; skipped before dispatch`,
        )
      }
      dispatchRef = actual.reference.replace(/\^\{\}$/, "")
    }
  } catch (error) {
    for (const context of census.filter((row) => row.route === "hosted-workflow")) {
      results.set(coverageKey(context.kind, context.id, context.os), {
        directory: root,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    return results
  }
  const dispatched: Array<{
    os: string
    contexts: CollectionContext[]
    output: string
    runId: string
    facts?: NonNullable<CollectionPass["hosted"]>[number]
  }> = []
  for (const os of ["macos", "windows"] as const) {
    const contexts = census.filter((row) => row.route === "hosted-workflow" && row.os === os)
    if (contexts.length === 0) continue
    const output = join(root, os)
    const workflow = `${os}-measurement`
    const facts: NonNullable<CollectionPass["hosted"]>[number] | undefined = hosted && {
      workflow,
      ref: dispatchRef,
      sourceRevision,
      checkedAt: new Date().toISOString(),
      activeRuns: [],
    }
    if (hosted && facts) hosted.push(facts)
    try {
      mkdirSync(output, { recursive: true })
      if (facts) {
        for (const status of ["queued", "in_progress", "requested", "waiting", "pending"]) {
          const receipt = logs(output, `active-${status}`)
          const pages = parseJsonStrict(
            receipt.stdout,
            runChild(
              [
                "gh",
                "api",
                "--paginate",
                "--slurp",
                `repos/beorn/terminfo.dev/actions/workflows/${workflow}.yml/runs?branch=${encodeURIComponent(branch)}&status=${status}&per_page=100`,
              ],
              `${workflow} active ${status} on ${dispatchRef}`,
              receipt,
            ),
          ) as Array<{ workflow_runs?: Array<{ id?: unknown; status?: unknown; head_sha?: unknown }> }>
          if (!Array.isArray(pages) || pages.length === 0) {
            throw new Error(`${receipt.stdout}: missing active-run pages`)
          }
          for (const page of pages) {
            if (!Array.isArray(page?.workflow_runs)) throw new Error(`${receipt.stdout}: missing workflow_runs`)
            for (const active of page.workflow_runs) {
              if (
                !Number.isSafeInteger(active?.id) ||
                Number(active.id) <= 0 ||
                active.status !== status ||
                typeof active.head_sha !== "string" ||
                !/^[a-f0-9]{40}$/.test(active.head_sha)
              ) {
                throw new Error(`${receipt.stdout}: malformed active-run identity for ${workflow} on ${dispatchRef}`)
              }
              facts.activeRuns.push({ id: active.id as number, status, headSha: active.head_sha })
            }
          }
        }
        if (facts.activeRuns.length > 0) {
          const reason = `Skipped active ${workflow} on ${dispatchRef}: runs ${facts.activeRuns.map((run) => `${run.id} (${run.status})`).join(", ")}; checked ${facts.checkedAt}`
          for (const context of contexts) {
            results.set(coverageKey(context.kind, context.id, context.os), { directory: output, reason })
          }
          continue
        }
      }
      const dispatchLogs = logs(output, "dispatch")
      const response =
        runChild(
          hostedWorkflowDispatchArgs({
            os,
            workflow,
            dispatchRef,
            captureRunIds: Object.fromEntries(
              contexts.map((context) => {
                const initialized = drafts.get(coverageKey(context.kind, context.id, context.os))
                if (!initialized) throw new Error(`Missing hosted context draft ${context.id}`)
                return [context.id, initialized.draft.runId]
              }),
            ),
            contextIds: contexts.map((context) => context.id),
            probeIds,
            facts: Boolean(facts),
          }),
          workflow,
          dispatchLogs,
        ) + readFileSync(dispatchLogs.stderr, "utf8")
      const ids = new Set(
        [...response.matchAll(/https:\/\/github\.com\/beorn\/terminfo\.dev\/actions\/runs\/(\d+)/g)].map(
          (match) => match[1],
        ),
      )
      const runId = [...ids][0]
      if (ids.size !== 1 || !runId) {
        throw new Error(
          `${workflow}: dispatch returned no unique run URL; inspect ${dispatchLogs.stdout} before any redispatch`,
        )
      }
      const run = JSON.parse(
        runChild(
          [
            "gh",
            "run",
            "view",
            runId,
            "--repo",
            "beorn/terminfo.dev",
            "--json",
            facts
              ? "headSha,headBranch,event,workflowName,databaseId,attempt"
              : "headSha,headBranch,event,workflowName",
          ],
          `${workflow} source verification`,
          logs(output, "verify"),
        ),
      ) as {
        headSha?: unknown
        headBranch?: unknown
        event?: unknown
        workflowName?: unknown
        databaseId?: unknown
        attempt?: unknown
      }
      if (
        run?.headSha !== sourceRevision ||
        run.headBranch !== branch ||
        run.event !== "workflow_dispatch" ||
        run.workflowName !== workflow ||
        (facts && (String(run.databaseId) !== runId || !Number.isSafeInteger(run.attempt) || Number(run.attempt) < 1))
      ) {
        throw new Error(
          `${workflow}: source revision or workflow identity differs from ${branch}@${sourceRevision}; run ${runId}`,
        )
      }
      writeFileSync(join(output, "workflow.json"), `${JSON.stringify({ runId, ...run }, null, 2)}\n`, { flag: "wx" })
      if (facts) {
        facts.runId = runId
        facts.attempt = run.attempt as number
      }
      dispatched.push({ os, contexts, output, runId, ...(facts && { facts }) })
    } catch (error) {
      if (facts) facts.unavailable = error instanceof Error ? error.message : String(error)
      for (const context of contexts) {
        results.set(coverageKey(context.kind, context.id, context.os), {
          directory: output,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  // Both independent hosted platforms start before a blocking watch; local processes stay serial.
  for (const { os, contexts, output, runId, facts } of dispatched) {
    const workflow = `${os}-measurement`
    try {
      try {
        runChild(
          ["gh", "run", "watch", runId, "--repo", "beorn/terminfo.dev", "--exit-status"],
          workflow,
          logs(output, "watch"),
        )
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
      if (facts) {
        const receipt = logs(output, "jobs")
        facts.receiptPath = receipt.stdout
        try {
          const run = parseJsonStrict(
            receipt.stdout,
            runChild(
              [
                "gh",
                "run",
                "view",
                runId,
                "--repo",
                "beorn/terminfo.dev",
                "--attempt",
                String(facts.attempt),
                "--json",
                "databaseId,attempt,headSha,headBranch,event,workflowName,jobs",
              ],
              `${workflow} job execution intervals run ${runId} attempt ${facts.attempt}`,
              receipt,
            ),
          ) as {
            databaseId?: unknown
            attempt?: unknown
            headSha?: unknown
            headBranch?: unknown
            event?: unknown
            workflowName?: unknown
            jobs?: Array<{
              databaseId?: unknown
              name?: unknown
              status?: unknown
              conclusion?: unknown
              startedAt?: unknown
              completedAt?: unknown
            }>
          }
          if (
            String(run?.databaseId) !== runId ||
            run.attempt !== facts.attempt ||
            run.headSha !== sourceRevision ||
            run.headBranch !== branch ||
            run.event !== "workflow_dispatch" ||
            run.workflowName !== workflow
          ) {
            throw new Error(
              `${receipt.stdout}: ${workflow} run ${runId} attempt ${facts.attempt} source/ref/event/workflow/attempt identity differs`,
            )
          }
          if (!Array.isArray(run.jobs) || run.jobs.length === 0) {
            throw new Error(`${receipt.stdout}: no jobs for run ${runId} attempt ${facts.attempt}`)
          }
          facts.jobs = run.jobs.map((job) => {
            if (
              !Number.isSafeInteger(job?.databaseId) ||
              Number(job.databaseId) <= 0 ||
              typeof job.name !== "string" ||
              typeof job.status !== "string" ||
              (job.conclusion !== null && typeof job.conclusion !== "string")
            ) {
              throw new Error(`${receipt.stdout}: malformed job identity for run ${runId} attempt ${facts.attempt}`)
            }
            const endpoints = [job.startedAt, job.completedAt].map((value) => {
              if (
                typeof value !== "string" ||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) ||
                value.startsWith("0001-")
              ) {
                return NaN
              }
              const milliseconds = Date.parse(value)
              const normalized = value.replace(
                /(?:\.(\d{1,3}))?Z$/,
                (_match, fraction: string | undefined) => `.${(fraction ?? "").padEnd(3, "0")}Z`,
              )
              return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === normalized
                ? milliseconds
                : NaN
            })
            const [started, completed] = endpoints as [number, number]
            const unavailable =
              job.conclusion === "skipped"
                ? "Skipped job has no execution interval"
                : job.status !== "completed" ||
                    !Number.isFinite(started) ||
                    !Number.isFinite(completed) ||
                    completed < started
                  ? "Missing or malformed completed job execution endpoints"
                  : undefined
            return {
              id: job.databaseId as number,
              name: job.name,
              status: job.status,
              conclusion: job.conclusion as string | null,
              executionSeconds: unavailable ? null : (completed - started) / 1000,
              ...(unavailable && { unavailable: `${unavailable}; job ${String(job.databaseId)}; ${receipt.stdout}` }),
            }
          })
        } catch (error) {
          facts.unavailable = `${workflow} job timing unavailable for run ${runId} attempt ${facts.attempt}: ${error instanceof Error ? error.message : String(error)}; stdout ${receipt.stdout}; stderr ${receipt.stderr}`
          errors.push(facts.unavailable)
        }
      }
      const artifacts = join(output, "artifacts")
      mkdirSync(artifacts)
      // Download ALL artifacts, keeping the CLI's per-artifact directories even for one Windows job.
      runChild(
        ["gh", "run", "download", runId, "--repo", "beorn/terminfo.dev", "--dir", artifacts],
        `${workflow} artifacts`,
        logs(output, "download"),
      )
      const entries = readdirSync(artifacts, { withFileTypes: true })
      for (const context of contexts) {
        const result: { directory: string; path?: string; error?: string } = { directory: artifacts }
        results.set(coverageKey(context.kind, context.id, context.os), result)
        try {
          const prefix = `${os === "macos" ? "macos" : "win32"}-${context.id}-${runId}-`
          const matches = entries.filter(
            (entry) =>
              entry.isDirectory() &&
              (facts ? entry.name === `${prefix}${facts.attempt}` : entry.name.startsWith(prefix)),
          )
          if (matches.length !== 1 || !matches[0]) {
            throw new Error(`expected one ${prefix} artifact in ${artifacts}; found ${matches.length}`)
          }
          result.directory = realpathSync(join(artifacts, matches[0].name))
          if (!result.directory.startsWith(`${artifacts}${sep}`)) {
            throw new Error(`artifact escaped private directory: ${result.directory}`)
          }
          const raw = join(result.directory, "run.json")
          const lock = join(result.directory, "collector-bun.lock")
          if (createHash("sha256").update(readFileSync(lock)).digest("hex") !== lockSha256) {
            throw new Error(`hosted dependency lock differs from pass lock: ${lock}`)
          }
          const receipt = JSON.parse(readFileSync(join(result.directory, "collector-build.json"), "utf8")) as {
            collectorRevision?: unknown
            probeHash?: unknown
            bundleSha256?: unknown
          }
          if (
            receipt?.collectorRevision !== sourceRevision ||
            receipt.probeHash !== probeHash ||
            typeof receipt.bundleSha256 !== "string" ||
            !/^[a-f0-9]{64}$/.test(receipt.bundleSha256) ||
            receipt.bundleSha256 !==
              createHash("sha256")
                .update(readFileSync(join(result.directory, "collector-bundle.mjs")))
                .digest("hex")
          ) {
            throw new Error(`hosted collector build differs from pass source/suite: ${result.directory}`)
          }
          // A failed canonical save still leaves the collector's original, delegated draft.
          // It establishes failure custody only; the normal path still requires run.json.
          const initialized = drafts.get(coverageKey(context.kind, context.id, context.os))
          if (!initialized) throw new Error(`Missing hosted context draft ${context.id}`)
          const draft = join(result.directory, "artifacts", `${initialized.draft.runId}.draft.json`)
          const candidate = existsSync(raw) ? raw : existsSync(draft) ? draft : undefined
          if (candidate) {
            const path = realpathSync(candidate)
            if (!path.startsWith(`${result.directory}${sep}`)) {
              throw new Error(`hosted raw output escaped private context: ${path}`)
            }
            result.path = path
          }
          const exit = join(result.directory, "collector-exit")
          if (existsSync(exit)) {
            const status = readFileSync(exit, "utf8").trim()
            if (!/^\d+$/.test(status)) throw new Error(`Invalid collector exit status in ${exit}`)
            if (Number(status) !== 0) {
              throw new Error(`collector exited ${status}; log ${join(result.directory, "collector.log")}`)
            }
          }
          if (!existsSync(raw)) throw new Error(`hosted artifact has no validated raw run in ${result.directory}`)
        } catch (error) {
          result.error = error instanceof Error ? error.message : String(error)
        }
      }
    } catch (error) {
      for (const context of contexts) {
        results.set(coverageKey(context.kind, context.id, context.os), {
          directory: output,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  return results
}

/**
 * The one key a census row and a produced run share. An app row is its (id, os). A headless engine
 * row is its id alone: the census cannot know the host os, and the run records the host it ran on,
 * so an id/os key matched no headless run and every engine row read uncovered (#27929 D7).
 */
const coverageKey = (kind: unknown, id: unknown, os: unknown): string =>
  kind === "lib" ? `headless:${String(id)}` : `${String(id)}/${String(os)}`

function planLines(census: readonly CollectionContext[]): string[] {
  const lines = census.map((entry) => {
    const state = entry.uncollectable !== null ? `UNCOLLECTABLE — ${entry.uncollectable}` : entry.command
    const pending = entry.requires === null ? "" : `\n      requires: ${entry.requires}`
    const source = entry.sourceRun === null ? "" : `\n      read from: ${entry.sourceRun}`
    return `  ${labelOf(entry)}  [${entry.route ?? "none"}]  ${state}${pending}${source}`
  })
  const uncollectable = census.filter((entry) => entry.uncollectable !== null).length
  const pending = census.filter((entry) => entry.requires !== null).length
  return [
    `Collection census — ${census.length} contexts` +
      ` (${census.filter((entry) => entry.kind === "term").length} app, ${census.filter((entry) => entry.kind === "mux").length} mux, ${census.filter((entry) => entry.kind === "lib").length} headless)`,
    `Scope: catalog app/mux platforms plus the Termless engine manifest; historical app/mux rows are excluded, and unsupported catalog kinds fail by name.`,
    `Routes are source recipes, not runtime qualification: ${uncollectable} have no qualified automatic route, ${pending} require a prerequisite.`,
    `Linux rows: the launcher flags are the live pass's own declared invocation, not a read-back from a committed run.`,
    ...lines,
  ]
}

const labelOf = (entry: CollectionContext): string =>
  entry.kind === "lib" ? `${entry.id} [headless]` : `${entry.id}/${entry.os}`

/** How a child ended, naming the signal when one ended it: a signal leaves status null, and "exited null" hides who stopped it (33872). */
export function childExitWords(result: {
  readonly status: number | null
  readonly signal: NodeJS.Signals | null
}): string {
  return result.signal === null ? `exited ${String(result.status)}` : `was killed by ${result.signal}`
}

function runChild(
  argv: readonly string[],
  label: string,
  logs?: { stdout: string; stderr: string },
  environment?: Record<string, string>,
): string {
  const [command, ...rest] = argv
  if (command === undefined) throw new Error(`${label}: no command to run`)
  const stdout = logs ? openSync(logs.stdout, "wx") : undefined
  let stderr: number | undefined
  try {
    stderr = logs ? openSync(logs.stderr, "wx") : undefined
    const result = spawnSync(command, rest, {
      cwd: ROOT,
      ...(environment && { env: { ...process.env, ...environment } }),
      stdio: stdout === undefined || stderr === undefined ? "inherit" : ["ignore", stdout, stderr],
    })
    const retained = logs ? `; logs retained at ${dirname(logs.stderr)}` : ""
    if (result.error) throw new Error(`${label}: ${result.error.message}${retained}`, { cause: result.error })
    if (result.status !== 0) throw new Error(`${label} ${childExitWords(result)}${retained}`)
    return logs ? readFileSync(logs.stdout, "utf8") : ""
  } finally {
    if (stdout !== undefined) closeSync(stdout)
    if (stderr !== undefined) closeSync(stderr)
  }
}

function usage(): never {
  console.error(
    "Usage: bun run release1-collection [--plan]\n" +
      "       bun run release1-collection --collect --development --output <private-directory>\n" +
      "       [--owned-app-transport ssh:<user>@<host> [--owned-app-stage <remote-dir>]\n" +
      "        --owned-app-known-hosts <path> [--owned-app-remove-stage]\n" +
      "        [--owned-app-ssh-timeout-ms <ms>] [--owned-app-rsync-timeout-ms <ms>]\n" +
      "        [--owned-app-reattach-timeout-ms <ms>]]\n" +
      "  (bare)   print the census — the default: every Release 1 context and the entry point that\n" +
      "           measures it. Read-only.\n" +
      "  --plan   the same census, named explicitly.\n" +
      "  --collect --development  collect private headless/Linux/hosted runs against the live suite.\n" +
      "           WIP: other routes remain named failures; this is not the completed full pass.\n" +
      "  --contexts <JSON-array>  canonical context IDs; omitted runs all, [] starts none.\n" +
      "  --probe-ids <JSON-array>  exact probe IDs; omitted runs each context's full schedule, [] executes none.\n" +
      "  --source-ref <name>  published hosted branch or tag resolving to this source; omitted uses the current branch.\n" +
      "  --owned-app-transport  where an owned-app row starts: local (default) or an existing ssh host.\n" +
      "           The host, stage and known-hosts file are environment configuration named here, never\n" +
      "           product content; the host's own authority is unchanged by the transport.\n" +
      "  --owned-app-stage  the persistent driver-owned remote subtree a staged run is checked out into.\n" +
      "                     Omitted, the driver uses <remote-home>/.cache/terminfo.dev/owned-app-stage.\n" +
      "  --owned-app-known-hosts  the environment-owned known-hosts file host trust is pinned against.\n" +
      "  --owned-app-remove-stage  remove the remote stage after the run; the default keeps it.\n" +
      "           A bare run stays read-only.",
  )
  process.exit(2)
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  let plan = false
  let collect = false
  let development = false
  let outputDirectory: string | undefined
  let contextsInput: string | undefined
  let probeIdsInput: string | undefined
  let sourceRef: string | undefined
  let ownedAppRunner = "local"
  let ownedAppStage: string | undefined
  let ownedAppKnownHosts: string | undefined
  let ownedAppRemoveStage = false
  let ownedAppSshTimeoutMs: number | undefined
  let ownedAppRsyncTimeoutMs: number | undefined
  let ownedAppReattachTimeoutMs: number | undefined
  const parseTimeoutArg = (flag: string, raw: string | undefined): number => {
    if (raw === undefined || !/^\d+$/u.test(raw)) {
      throw new Error(`${flag} requires a positive whole number of milliseconds, got ${JSON.stringify(raw)}`)
    }
    const parsed = Number(raw)
    assertPositiveTimeoutMs(flag, parsed)
    return parsed
  }
  const runs: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--plan") plan = true
    else if (argv[index] === "--collect") collect = true
    else if (argv[index] === "--development") development = true
    else if (argv[index] === "--contexts") {
      contextsInput = argv[++index]
      if (contextsInput === undefined || contextsInput.startsWith("--")) usage()
    } else if (argv[index] === "--probe-ids") {
      probeIdsInput = argv[++index]
      if (probeIdsInput === undefined || probeIdsInput.startsWith("--")) usage()
    } else if (argv[index] === "--source-ref") {
      sourceRef = argv[++index]
      if (!sourceRef || sourceRef.startsWith("--")) usage()
    } else if (argv[index] === "--output") {
      outputDirectory = argv[++index]
      if (!outputDirectory || outputDirectory.startsWith("--")) usage()
    } else if (argv[index] === "--owned-app-transport") {
      ownedAppRunner = argv[++index] ?? usage()
      if (ownedAppRunner.startsWith("--")) usage()
    } else if (argv[index] === "--owned-app-stage") {
      ownedAppStage = argv[++index]
      if (ownedAppStage === undefined || ownedAppStage.startsWith("--")) usage()
    } else if (argv[index] === "--owned-app-known-hosts") {
      ownedAppKnownHosts = argv[++index]
      if (ownedAppKnownHosts === undefined || ownedAppKnownHosts.startsWith("--")) usage()
    } else if (argv[index] === "--owned-app-remove-stage") {
      ownedAppRemoveStage = true
    } else if (argv[index] === "--owned-app-ssh-timeout-ms") {
      ownedAppSshTimeoutMs = parseTimeoutArg("--owned-app-ssh-timeout-ms", argv[++index])
    } else if (argv[index] === "--owned-app-rsync-timeout-ms") {
      ownedAppRsyncTimeoutMs = parseTimeoutArg("--owned-app-rsync-timeout-ms", argv[++index])
    } else if (argv[index] === "--owned-app-reattach-timeout-ms") {
      ownedAppReattachTimeoutMs = parseTimeoutArg("--owned-app-reattach-timeout-ms", argv[++index])
    } else {
      const value = argv[index]
      if (value === undefined) usage()
      runs.push(value)
    }
  }
  if (collect) {
    if (plan || !development || !outputDirectory || runs.length) {
      usage()
    }
    try {
      if (
        ownedAppRunner === "local" &&
        (ownedAppStage ||
          ownedAppRemoveStage ||
          ownedAppKnownHosts ||
          ownedAppSshTimeoutMs !== undefined ||
          ownedAppRsyncTimeoutMs !== undefined ||
          ownedAppReattachTimeoutMs !== undefined)
      ) {
        throw new Error(
          "--owned-app-stage/--owned-app-known-hosts/--owned-app-remove-stage/--owned-app-*-timeout-ms require --owned-app-transport ssh:<user>@<host>",
        )
      }
      const pass = await collectPass(
        resolve(outputDirectory),
        {
          runner: ownedAppRunner,
          ...(ownedAppStage === undefined ? {} : { stage: ownedAppStage }),
          ...(ownedAppKnownHosts === undefined ? {} : { knownHosts: ownedAppKnownHosts }),
          ...(ownedAppRemoveStage ? { removeStage: true } : {}),
          ...(ownedAppSshTimeoutMs === undefined ? {} : { sshTimeoutMs: ownedAppSshTimeoutMs }),
          ...(ownedAppRsyncTimeoutMs === undefined ? {} : { rsyncTimeoutMs: ownedAppRsyncTimeoutMs }),
          ...(ownedAppReattachTimeoutMs === undefined ? {} : { reattachTimeoutMs: ownedAppReattachTimeoutMs }),
        },
        contextsInput === undefined && probeIdsInput === undefined
          ? undefined
          : {
              ...(contextsInput === undefined
                ? {}
                : {
                    contexts: collectorIds(parseJsonStrict("--contexts", contextsInput), "--contexts"),
                  }),
              ...(probeIdsInput === undefined
                ? {}
                : {
                    ids: collectorIds(parseJsonStrict("--probe-ids", probeIdsInput), "--probe-ids"),
                  }),
            },
        sourceRef,
      )
      console.log(`Private development pass: ${pass.directory}; cohort ${pass.complete ? "complete" : "incomplete"}`)
      for (const row of pass.contexts) {
        console.log(
          `${labelOf(row.context)}: ${row.status}${row.reason || row.error ? ` — ${row.reason ?? row.error}` : ""}`,
        )
      }
      for (const error of pass.errors) console.error(error)
      if (
        (!pass.selection && !pass.complete && pass.attempt?.result !== "empty") ||
        pass.errors.length ||
        pass.contexts.some((row) => row.status === "failed" || row.error)
      ) {
        process.exitCode = 1
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  } else {
    if (
      development ||
      outputDirectory ||
      contextsInput !== undefined ||
      probeIdsInput !== undefined ||
      sourceRef !== undefined ||
      runs.length
    ) {
      usage()
    }
    try {
      const census = release1Census(await engineBackendsFromManifest())
      for (const line of planLines(census)) console.log(line)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  }
}
