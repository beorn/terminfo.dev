/** Executable probe suite identity, source environment, and version catalog. */

import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join, relative, resolve } from "node:path"
import { isBuiltin } from "node:module"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { loadFeatures, loadFeatureEntryHashes } from "@terminfo/catalog"
import { ALL_PROBES, TEXT_QUALIFICATION_SPEC, type ProbeSuiteManifest } from "@terminfo/probe-defs"
import { PROBE_DIGESTS_KEY, readProbeDigests, type ProbeDigest } from "@terminfo/run-parser"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, "..", "..")
const ADAPTER_PACKAGE_PATH = "packages/terminfo.dev/package.json"
// Include the collector's executed local imports: ownership and identity affect the observation too.
const ADAPTER_SOURCE_PATHS = [
  "packages/probes/collect-headless.ts",
  "packages/probes/headless-batch.ts",
  "packages/probes/headless-identity.ts",
  "packages/probes/headless-terminal.ts",
  "packages/probes/checks.ts",
  "packages/probes/erase-replay.ts",
  "packages/probes/erase-capture.ts",
  "packages/probes/erase-run.ts",
  "packages/probes/erase.vitest.config.ts",
  "packages/admin/reporter.ts",
  "packages/probes/package.json",
  "packages/viprobe/src/index.ts",
  "packages/viprobe/src/call-log.ts",
  "packages/viprobe/package.json",
  "packages/probes/termless-root.ts",
  "packages/admin/versions.ts",
  "packages/admin/app-harness.ts",
  "packages/admin/src/terminal-app-receipt.ts",
  "packages/admin/src/terminal-app-plist.ts",
  "packages/admin/src/iterm2-launch.ts",
  "packages/terminfo.dev/src/terminal-app-window.ts",
  "packages/terminfo.dev/src/probe-output.ts",
  // #39295: the retained-pixel reader the SGR collectors import — axes, the retained PNG source and the PNG decoder.
  // They run during capture, so a change to any of them must move the suite id.
  "packages/terminfo.dev/src/rendering-axes.ts",
  "packages/terminfo.dev/src/retained-pixel-source.ts",
  "packages/terminfo.dev/src/png-decode.ts",
  "packages/admin/corpus-placement.ts",
  "packages/admin/suite-retention.ts",
  "packages/terminfo.dev/src/probes/unified.ts",
  // #39690: the collector writes collector.rowTiming through this one serializer, so it is in the capture closure.
  "packages/run-parser/src/harness-records.ts",
  "packages/terminfo.dev/src/tty.ts",
  "packages/terminfo.dev/src/clipboard-config.ts",
  "packages/terminfo.dev/src/darwin-clipboard.ts",
  "packages/terminfo.dev/src/linux-clipboard.ts",
  "packages/terminfo.dev/src/linux-font-ligatures.ts",
  "packages/terminfo.dev/src/linux-selection-owner.ts",
  "packages/terminfo.dev/src/linux-notify-recorder.ts",
  "packages/terminfo.dev/src/linux-notification.ts",
  "packages/terminfo.dev/src/linux-screen-text.ts",
  "packages/terminfo.dev/src/linux-kitty-text.ts",
  "packages/terminfo.dev/src/owned-terminal.ts",
  "packages/terminfo.dev/src/wezterm-owned-history.ts",
  "packages/terminfo.dev/src/cmux-owned-history.ts",
  "packages/terminfo.dev/src/cmux-history-record.ts",
  "packages/terminfo.dev/src/cmux-notifications.ts",
  "packages/terminfo.dev/src/cmux-osc9-progress.ts",
  "packages/terminfo.dev/src/terminal-child-environment.ts",
  "packages/terminfo.dev/src/app-semantic-state.ts",
  "packages/terminfo.dev/src/ghostty-shell-marks.ts",
  "packages/terminfo.dev/src/shell-mark-reading.ts",
  "packages/terminfo.dev/src/pane-shell-marks.ts",
  "packages/terminfo.dev/src/herdr-links.ts",
  "packages/terminfo.dev/src/mac-links.ts",
  "packages/terminfo.dev/src/mac-titles.ts",
  "packages/terminfo.dev/src/herdr-output.ts",
  "packages/terminfo.dev/src/mux-keypad.ts",
  "packages/terminfo.dev/src/wezterm-linux-reviewed.ts",
  "packages/terminfo.dev/src/wezterm-zones.ts",
  "packages/terminfo.dev/src/alacritty-sync-output-reviewed.ts",
  "packages/terminfo.dev/src/owned-process.ts",
  // #41973: Rex's owner facts and session close, reached through terminal-app-window.ts and owned-terminal.ts.
  "packages/terminfo.dev/src/rex-session-launch.ts",
  "packages/terminfo.dev/src/owned-history-receipt.ts",
  "packages/terminfo.dev/src/windows-console-ffi.ts",
  "packages/terminfo.dev/src/windows-console-cells.ts",
  "packages/terminfo.dev/src/windows-console-geometry.ts",
  "packages/terminfo.dev/src/windows-kernel32.ts",
  "packages/terminfo.dev/src/windows-process-ancestry.ts",
  "packages/terminfo.dev/src/windows-terminal-text.ts",
  "packages/terminfo.dev/src/windows-input.ts",
  "packages/terminfo.dev/src/windows-links.ts",
  "packages/terminfo.dev/src/windows-user32.ts",
  "packages/terminfo.dev/src/windows-clipboard.ts",
  "packages/terminfo.dev/src/windows-console-trace.ts",
  "packages/terminfo.dev/src/editor-parser-log.ts",
  "packages/terminfo.dev/src/windows-fonts.ts",
  "packages/terminfo.dev/src/windows-wezterm-text.ts",
  "packages/terminfo.dev/src/disposable-receipt.ts",
  "packages/terminfo.dev/src/app-bundles.ts",
  "packages/terminfo.dev/src/linux-capture.ts",
  "packages/terminfo.dev/src/capture-core.ts",
  "packages/terminfo.dev/src/pre-paint-meter.ts",
  "packages/terminfo.dev/src/darwin-capture.ts",
  "packages/terminfo.dev/src/darwin-font-ligatures.ts",
  "packages/terminfo.dev/src/windows-capture.ts",
  "packages/terminfo.dev/src/darwin-kernel-exec.ts",
  "packages/terminfo.dev/src/darwin-terminal-text.ts",
  "packages/terminfo.dev/src/single-cell.ts",
  "packages/terminfo.dev/src/logical-rows.ts",
  "packages/terminfo.dev/src/iterm2-protocol.ts",
  "packages/terminfo.dev/src/iterm2-api.proto",
  "packages/terminfo.dev/src/ghostty-applescript.ts",
  "bun.lock",
  "packages/terminfo.dev/src/capture-calibration.ts",
  "packages/terminfo.dev/src/text-qualification.ts",
  "packages/terminfo.dev/src/linux-input.ts",
  "packages/terminfo.dev/src/darwin-input.ts",
  "packages/terminfo.dev/src/mac-osc7.ts",
  "packages/terminfo.dev/src/warp-osc7-new-tab.ts",
  "packages/terminfo.dev/src/held-viewport.ts",
  "packages/terminfo.dev/src/iterm2-parser-log.ts",
  "packages/terminfo.dev/src/warp-parser-log.ts",
  "packages/terminfo.dev/src/alacritty-parser-log.ts",
  "packages/terminfo.dev/src/mux-viewport-hold.ts",
  "packages/terminfo.dev/src/input-fixture.ts",
  "packages/terminfo.dev/src/terminal-environment.ts",
  "packages/terminfo.dev/src/notification-defaults.ts",
  "packages/terminfo.dev/src/run-identity.ts",
  "packages/terminfo.dev/src/serve.ts",
  "packages/terminfo.dev/src/launch-settle.ts",
  "packages/terminfo.dev/src/probe-stream.ts",
  "packages/terminfo.dev/src/sentinel-read.ts",
  "packages/terminfo.dev/src/detect.ts",
  "packages/terminfo.dev/src/identity-guard.ts",
  "packages/run-parser/src/index.ts",
  "packages/run-parser/src/app-launch.ts",
  "packages/run-parser/src/json.ts",
  "packages/run-parser/src/observations.ts",
  "scripts/checkout-alias.ts",
  "scripts/release1-collection.ts",
  "scripts/linux-container-run.sh",
  "scripts/owned-app-remote-run.ts",
  "scripts/owned-app-resource-manifest.ts",
  "scripts/hosted-runner-receipt.ts",
  "packages/terminfo.dev/src/daemon-client.ts",
  "packages/terminfo.dev/src/shell-quote.ts",
  "packages/terminfo.dev/src/capture-writer.ts",
  "packages/terminfo.dev/src/index.tsx",
  "packages/terminfo.dev/src/submit.ts",
  "packages/admin/src/collected-run.ts",
  "packages/admin/src/app.ts",
  "packages/admin/src/here.ts",
  "packages/admin/src/mux.ts",
  "packages/admin/src/server.ts",
  "packages/catalog/src/index.ts",
  "docs/data/full-census.ts",
  "content/terminals.json",
  ".github/workflows/macos-measurement.yml",
  ".github/workflows/windows-measurement.yml",
]
const VERSIONS_PATH = join(REPO_ROOT, "versions.json")

// ── Types ──

interface VersionsCatalog {
  backends: Record<
    string,
    {
      upstream: string
      versions: string[]
    }
  >
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// ── Probe hash ──

export interface ProbeSuiteSnapshot {
  probeHash: string
  adapterVersion: string
  catalogIds: string[]
  catalogEntrySha256: Record<string, string>
  probes: ProbeSuiteManifest["probes"]
  textClaims?: string[]
  textQualification?: ProbeSuiteManifest["textQualification"]
  /** Paths whose committed bytes define this suite declaration. */
  sourcePaths: string[]
}

/** Compute suite identity and applicable membership from the same live inputs. */
export function probeSuiteSnapshot(repoRoot: string = REPO_ROOT): ProbeSuiteSnapshot {
  const hash = createHash("md5")
  const catalogIds = Object.keys(loadFeatures(join(repoRoot, "content"))).sort()
  const catalogEntrySha256 = { ...loadFeatureEntryHashes(join(repoRoot, "content")) }
  hash.update("catalogIds")
  hash.update(JSON.stringify(catalogIds))
  hash.update(JSON.stringify(catalogEntrySha256))

  const probeFiles = readdirSync(join(repoRoot, "packages", "probes"))
    .filter((f) => f.endsWith(".probe.ts"))
    .sort()
  const definitionFiles = readdirSync(join(repoRoot, "packages", "probe-defs", "src"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".spec.ts"))
    .sort()
  const sourcePaths = [
    ...probeFiles.map((f) => `packages/probes/${f}`),
    ...definitionFiles.map((f) => `packages/probe-defs/src/${f}`),
    "packages/probes/vitest.config.ts",
    ...ADAPTER_SOURCE_PATHS,
    ADAPTER_PACKAGE_PATH,
  ]
  for (const relativePath of sourcePaths) {
    if (relativePath === ADAPTER_PACKAGE_PATH) continue
    hash.update(relativePath)
    hash.update(readFileSync(join(repoRoot, relativePath)))
  }

  const adapterPackage: unknown = JSON.parse(readFileSync(join(repoRoot, ADAPTER_PACKAGE_PATH), "utf8"))
  if (!isRecord(adapterPackage) || typeof adapterPackage.version !== "string" || !adapterPackage.version) {
    throw new Error(`Invalid adapter version in ${ADAPTER_PACKAGE_PATH}`)
  }
  const adapterVersion = adapterPackage.version
  hash.update("adapterVersion")
  hash.update(adapterVersion)

  const ids = ALL_PROBES.map((probe) => probe.id)
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate probe IDs in ALL_PROBES")
  const app = ALL_PROBES.filter((probe) => probe.term !== null)
    .map((probe) => probe.id)
    .sort()
  const headless = ALL_PROBES.filter((probe) => probe.lib !== null)
    .map((probe) => probe.id)
    .sort()
  const textClaims = ALL_PROBES.filter((probe) => probe.term !== null && probe.textClaim === "characters")
    .map((probe) => probe.id)
    .sort()
  return {
    ...(textClaims.length === 0 ? {} : { textClaims, textQualification: TEXT_QUALIFICATION_SPEC }),
    probeHash: hash.digest("hex").slice(0, 12),
    adapterVersion,
    catalogIds,
    catalogEntrySha256,
    probes: { term: app, lib: headless, mux: [...app] },
    sourcePaths,
  }
}

/** Derive the suite declaration record from a live suite snapshot. */
/**
 * The factual suite manifest derived from the executable source and catalogue.
 */
export async function derivedSuiteManifest(
  snapshot: ProbeSuiteSnapshot = probeSuiteSnapshot(),
  repoRoot: string = REPO_ROOT,
): Promise<ProbeSuiteManifest & { schemaVersion: 4 }> {
  const recorded = async (kind: "term" | "mux") => {
    const digests = await probeDigests(repoRoot, kind)
    const byProbe: Record<string, string> = {}
    for (const id of snapshot.probes[kind]) {
      const digest = digests.get(id)
      if (!digest) throw new Error(`probeExecution.${kind}: no source digest for applicable probe ${id}`)
      byProbe[id] = digest.execution
    }
    return { state: "recorded" as const, byProbe }
  }
  const [term, mux] = await Promise.all([recorded("term"), recorded("mux")])
  return {
    schemaVersion: 4,
    probeHash: snapshot.probeHash,
    adapterVersion: snapshot.adapterVersion,
    probes: snapshot.probes,
    catalogIds: [...snapshot.catalogIds],
    catalogEntrySha256: { ...snapshot.catalogEntrySha256 },
    probeExecution: {
      version: 1,
      sha256: {
        term,
        mux,
        lib: {
          state: "unknown",
          reason: "Library execution reaches unaccounted resvg/canvas optional native resources",
          evidence: "packages/probe-defs/README.md#per-probe-source-and-runtime-comparisons",
        },
      },
    },
    ...(snapshot.textClaims === undefined ? {} : { textClaims: snapshot.textClaims }),
    ...(snapshot.textQualification === undefined ? {} : { textQualification: snapshot.textQualification }),
  }
}

function collectorCommittedInputs(snapshot: ProbeSuiteSnapshot): string[] {
  return [
    ...snapshot.sourcePaths,
    "packages/terminfo.dev/src",
    "packages/terminfo.dev/package.json",
    "packages/terminfo.dev/bin/terminfo.mjs",
    "packages/admin/versions.ts",
    "packages/admin/app-harness.ts",
    "packages/admin/corpus-placement.ts",
    "packages/run-parser/src",
    "packages/run-parser/package.json",
    "scripts/build-cli.ts",
    "packages/admin/suite-manifest.ts",
    "packages/admin/suite-retention.ts",
    "bun.lock",
  ]
}

/** Committed collector inputs that have local modifications and cannot produce a reproducible build or run. */
export function uncommittedCollectorDirt(
  cwd: string = REPO_ROOT,
  snapshot: ProbeSuiteSnapshot = probeSuiteSnapshot(cwd),
): string {
  return execFileSync("git", ["status", "--porcelain", "--", ...collectorCommittedInputs(snapshot)], {
    cwd,
    encoding: "utf8",
  }).trim()
}

/** Executable suite identity, independent of the backend that runs it. */
export function probeHash(): string {
  return probeSuiteSnapshot().probeHash
}

/** Metadata for a source-tree daemon; the daemon rechecks the revision and suite. */
export function sourceSuiteEnvironment(): { TERMINFO_PROBE_HASH: string; TERMINFO_SOURCE_REVISION: string } {
  return {
    TERMINFO_PROBE_HASH: probeHash(),
    TERMINFO_SOURCE_REVISION: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim(),
  }
}

/** Supply a source-tree launcher without overwriting a conflicting declared suite. */
export function ensureSourceSuiteEnvironment(): ReturnType<typeof sourceSuiteEnvironment> {
  const expected = sourceSuiteEnvironment()
  for (const key of ["TERMINFO_PROBE_HASH", "TERMINFO_SOURCE_REVISION"] as const) {
    const declared = process.env[key]
    if (declared !== undefined && declared !== expected[key]) {
      throw new Error(`${key} differs from the current source suite`)
    }
  }
  Object.assign(process.env, expected)
  return expected
}

// ── Version catalog ──

export function loadVersionsCatalog(): VersionsCatalog {
  if (!existsSync(VERSIONS_PATH)) {
    throw new Error(`Versions catalog not found: ${VERSIONS_PATH}`)
  }
  return JSON.parse(readFileSync(VERSIONS_PATH, "utf-8")) as VersionsCatalog
}

/**
 * One native graph owns new execution facts (#33589). Family closures deliberately remain conservative;
 * legacy own-definition hashes keep their algorithm for the separate instrument-limit hold policy.
 */
export async function probeDigests(
  repoRoot: string = REPO_ROOT,
  kind: "term" | "lib" | "mux" = "term",
): Promise<Map<string, Required<ProbeDigest>>> {
  const src = join(repoRoot, "packages/probe-defs/src")
  const registry = join(src, "index.ts")
  const native = join(repoRoot, "packages/terminfo.dev/src/serve.ts")
  const headless = join(repoRoot, "packages/probes/collect-headless.ts")
  const collector = kind === "lib" ? headless : native
  const { ALL_PROBES: probes, PROBE_FAMILIES: families } = (await import(
    registry
  )) as typeof import("@terminfo/probe-defs")
  const {
    success,
    metafile: graph,
    logs,
  } = await Bun.build({
    entrypoints: [registry, collector],
    root: repoRoot,
    target: "bun",
    format: "esm",
    metafile: true,
    // Retain dependencies of unused exports too: Bun otherwise lists their edges without input rows.
    treeShaking: false,
    jsx: { runtime: "automatic", development: false },
  })
  if (!success || !graph) {
    throw new Error(`probeDigests: native graph failed: ${logs.map((log) => log.message).join("; ") || "no metafile"}`)
  }
  // Only the graph is needed. Bun's generated artifacts retain native compiler memory outside its JS heap:
  // ten repeated declarations peaked at 2.23 GB before collection, versus 253 MB with artifacts released.
  Bun.gc(true)
  // Metafile names are relative to the build process, not its entrypoint or root option.
  const inputs = new Map(Object.entries(graph.inputs).map(([path, input]) => [realpathSync(resolve(path)), input]))
  const registryPath = realpathSync(registry)
  const definingFile = new Map<string, string>()
  const familyPaths = new Set<string>()
  for (const family of families) {
    const path = realpathSync(join(src, family.module))
    if (!inputs.has(path)) throw new Error(`probeDigests: declaring module absent from native graph: ${path}`)
    familyPaths.add(path)
    for (const probe of family.probes) {
      if (definingFile.has(probe.id)) throw new Error(`probeDigests: duplicate registration: ${probe.id}`)
      definingFile.set(probe.id, path)
    }
  }
  // Canonical package names, not checkout or node_modules layout, identify resolved files.
  const files = new Map<string, { name: string; digest: string; packagePaths: string[] }>()
  const source = (path: string) => {
    const known = files.get(path)
    if (known) return known
    let directory = dirname(path)
    const packagePaths: string[] = []
    let pkg: Record<string, unknown> & { name: string }
    while (true) {
      const packagePath = join(directory, "package.json")
      if (existsSync(packagePath)) {
        const value: unknown = JSON.parse(readFileSync(packagePath, "utf8"))
        if (!isRecord(value)) throw new Error(`probeDigests: invalid package metadata: ${packagePath}`)
        packagePaths.push(packagePath)
        if (typeof value.name === "string" && value.name.length > 0) {
          pkg = { ...value, name: value.name }
          break
        }
        if (value.name !== undefined) throw new Error(`probeDigests: invalid package name: ${packagePath}`)
        // Nested {type: commonjs} scopes have no name; retain them under the named owning package.
      }
      const parent = dirname(directory)
      if (parent === directory) throw new Error(`probeDigests: resolved input has no package identity: ${path}`)
      directory = parent
    }
    const value = {
      name: `${pkg.name}@${typeof pkg.version === "string" ? pkg.version : "workspace"}/${relative(directory, path).split("\\").join("/")}`,
      digest: createHash("sha256").update(readFileSync(path)).digest("hex"),
      packagePaths,
    }
    files.set(path, value)
    return value
  }
  const registryName = source(registryPath).name
  const familyNames = new Set([...familyPaths].map((path) => source(path).name))
  const closureOf = (entry: string, common = false): Set<string> => {
    const seen = new Set<string>()
    const pending = [realpathSync(entry)]
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
      if (seen.has(path)) continue
      const input = inputs.get(path)
      if (!input) throw new Error(`probeDigests: native graph has no input: ${path}`)
      seen.add(path)
      for (const edge of input.imports) {
        // Bun's injected bun:wrap has no input row and is not always marked external.
        if (isBuiltin(edge.path) || edge.path === "bun" || edge.path.startsWith("bun:")) continue
        if (edge.external) {
          throw new Error(`probeDigests: unaccounted external ${edge.path} imported by ${path}`)
        }
        const dependency = realpathSync(resolve(edge.path))
        // A collector's barrel import must not make every unrelated family a common input.
        // A second registry/barrel must declare the same cut here, or its families become common inputs.
        if (common && source(path).name === registryName && familyNames.has(source(dependency).name)) continue
        pending.push(dependency)
      }
    }
    return seen
  }
  const hashFiles = (paths: Iterable<string>): string => {
    const named = new Map<string, string>()
    for (const path of paths) {
      for (const item of [source(path), ...source(path).packagePaths.map(source)]) {
        const previous = named.get(item.name)
        if (previous !== undefined && previous !== item.digest) {
          throw new Error(`probeDigests: conflicting resolved bytes for ${item.name}`)
        }
        named.set(item.name, item.digest)
      }
    }
    return createHash("sha256")
      .update(JSON.stringify([...named].sort(([a], [b]) => a.localeCompare(b))))
      .digest("hex")
  }
  const common = closureOf(collector, true)
  for (const path of closureOf(registry, true)) common.add(path)
  // This family also owns the aggregate's withD2LibraryObservation wrapper. Until that owner is split,
  // its full closure is shared; skipping it would miss changes to captured declaration tables.
  for (const path of closureOf(join(src, "extensions.ts"))) common.add(path)
  // Reuse the existing collector resource declaration for non-module inputs invisible to Bun's graph.
  for (const path of ADAPTER_SOURCE_PATHS.filter((path) => !/\.[cm]?[jt]sx?$/.test(path))) {
    common.add(realpathSync(join(repoRoot, path)))
  }
  const commonHash = hashFiles(common)
  const closureHashes = new Map<string, string>()
  const digests = new Map<string, Required<ProbeDigest>>()
  for (const probe of probes) {
    const file = definingFile.get(probe.id)
    if (file === undefined) throw new Error(`probeDigests: unregistered probe: ${probe.id}`)
    if (digests.has(probe.id)) throw new Error(`probeDigests: duplicate ALL_PROBES id: ${probe.id}`)
    const declared = JSON.stringify(probe, (_key, value: unknown) => (typeof value === "function" ? undefined : value))
    const own = JSON.stringify(probe, (_key, value: unknown) =>
      typeof value === "function" ? `fn:${String(value)}` : value,
    )
    let familyHash = closureHashes.get(file)
    if (familyHash === undefined) {
      familyHash = hashFiles(closureOf(file))
      closureHashes.set(file, familyHash)
    }
    const closure = createHash("sha256")
      .update(JSON.stringify([2, familyHash, declared]))
      .digest("hex")
    digests.set(probe.id, {
      own: createHash("sha256").update(own).digest("hex").slice(0, 16),
      closure,
      closureVersion: 2,
      execution: createHash("sha256")
        .update(JSON.stringify([1, kind, closure, commonHash]))
        .digest("hex"),
    })
  }
  if (digests.size !== definingFile.size) throw new Error("probeDigests: registered probes missing from ALL_PROBES")
  return digests
}

/** The build embeds source-derived function hashes; bundling must never rehash rewritten function text. */
declare const __TERMINFO_BUNDLED_PROBE_DIGESTS__: Record<"term" | "mux", string>

export async function collectorProbeDigests(
  repoRoot: string = REPO_ROOT,
  kind: "term" | "lib" | "mux" = "term",
): Promise<Map<string, Required<ProbeDigest>>> {
  if (typeof __TERMINFO_BUNDLED_PROBE_DIGESTS__ === "undefined") return probeDigests(repoRoot, kind)
  if (kind === "lib") throw new Error("Compiled native collector cannot execute a library run")
  const record = readProbeDigests({ [PROBE_DIGESTS_KEY]: __TERMINFO_BUNDLED_PROBE_DIGESTS__[kind] })
  if (!record) throw new Error("Compiled collector has no source probe digests")
  const digests = new Map<string, Required<ProbeDigest>>()
  for (const [id, digest] of record) {
    if (digest.own === undefined || digest.execution === undefined || digest.closureVersion !== 2) {
      throw new Error(`Compiled collector lacks v3 execution identity for ${id}`)
    }
    digests.set(id, { own: digest.own, closure: digest.closure, closureVersion: 2, execution: digest.execution })
  }
  return digests
}
