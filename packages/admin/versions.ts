/** Executable probe suite identity, source environment, and version catalog. */

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { loadFeatures, loadFeatureEntryHashes } from "@terminfo/catalog"
import { ALL_PROBES, TEXT_QUALIFICATION_SPEC, type ProbeSuiteManifest } from "@terminfo/probe-defs"
import type { ProbeDigest } from "@terminfo/run-parser"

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
  "packages/terminfo.dev/src/witness-window.ts",
  "packages/terminfo.dev/src/probe-output.ts",
  // #39295: the retained-pixel reader the SGR collectors import — axes, the retained PNG source and the PNG decoder.
  // They run during capture, so a change to any of them must move the suite id.
  "packages/terminfo.dev/src/rendering-axes.ts",
  "packages/terminfo.dev/src/retained-pixel-source.ts",
  "packages/terminfo.dev/src/retained-png.ts",
  "packages/terminfo.dev/src/png-decode.ts",
  "packages/admin/corpus-placement.ts",
  "packages/admin/suite-retention.ts",
  "packages/terminfo.dev/src/probes/attribute-ledger.ts",
  "packages/terminfo.dev/src/probes/spillover-witness.ts",
  "packages/terminfo.dev/src/probes/window-basis-admission.ts",
  "packages/terminfo.dev/src/probes/window-basis-rulings.ts",
  "packages/terminfo.dev/src/probes/window-basis-table.ts",
  "packages/terminfo.dev/src/probes/window-basis-writes.ts",
  "packages/terminfo.dev/src/probes/unified.ts",
  // #39690: the collector writes collector.rowTiming through this one serializer, so it is in the capture closure.
  "packages/run-parser/src/harness-records.ts",
  "packages/terminfo.dev/src/tty.ts",
  "packages/terminfo.dev/src/clipboard-config.ts",
  "packages/terminfo.dev/src/darwin-clipboard.ts",
  "packages/terminfo.dev/src/linux-clipboard.ts",
  "packages/terminfo.dev/src/linux-selection-owner.ts",
  "packages/terminfo.dev/src/linux-notify-recorder.ts",
  "packages/terminfo.dev/src/linux-notification.ts",
  "packages/terminfo.dev/src/linux-screen-text.ts",
  "packages/terminfo.dev/src/linux-kitty-text.ts",
  "packages/terminfo.dev/src/owned-terminal.ts",
  "packages/terminfo.dev/src/wezterm-owned-history.ts",
  "packages/terminfo.dev/src/cmux-owned-history.ts",
  "packages/terminfo.dev/src/cmux-history-record.ts",
  "packages/terminfo.dev/src/terminal-child-environment.ts",
  "packages/terminfo.dev/src/app-semantic-state.ts",
  "packages/terminfo.dev/src/wezterm-linux-reviewed.ts",
  "packages/terminfo.dev/src/alacritty-sync-output-reviewed.ts",
  "packages/terminfo.dev/src/owned-process.ts",
  "packages/terminfo.dev/src/darwin-owned-app.ts",
  "packages/terminfo.dev/src/owned-history-receipt.ts",
  "packages/terminfo.dev/src/windows-console-ffi.ts",
  "packages/terminfo.dev/src/windows-console-cells.ts",
  "packages/terminfo.dev/src/windows-console-geometry.ts",
  "packages/terminfo.dev/src/windows-kernel32.ts",
  "packages/terminfo.dev/src/windows-process-ancestry.ts",
  "packages/terminfo.dev/src/windows-terminal-text.ts",
  "packages/terminfo.dev/src/windows-input.ts",
  "packages/terminfo.dev/src/windows-user32.ts",
  "packages/terminfo.dev/src/windows-wezterm-text.ts",
  "packages/terminfo.dev/src/disposable-receipt.ts",
  "packages/terminfo.dev/src/app-bundles.ts",
  "packages/terminfo.dev/src/ordinary-open-receipt.ts",
  "packages/terminfo.dev/src/ordinary-open-run.ts",
  "packages/terminfo.dev/src/linux-capture.ts",
  "packages/terminfo.dev/src/capture-core.ts",
  "packages/terminfo.dev/src/pre-paint-meter.ts",
  "packages/terminfo.dev/src/darwin-capture.ts",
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
  "packages/terminfo.dev/src/held-viewport.ts",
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
export function derivedSuiteManifest(
  snapshot: ProbeSuiteSnapshot = probeSuiteSnapshot(),
): ProbeSuiteManifest & { schemaVersion: 4 } {
  return {
    schemaVersion: 4,
    probeHash: snapshot.probeHash,
    adapterVersion: snapshot.adapterVersion,
    probes: snapshot.probes,
    catalogIds: [...snapshot.catalogIds],
    catalogEntrySha256: { ...snapshot.catalogEntrySha256 },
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
 * #39690 (@cto f3daf139, 849f851b): one digest per feature's probe, so a hold can tell a moved suite from a changed
 * probe (ruling 34691, per probe). Probes are defined many to a module (sgrProbes in sgr.ts), so the finest real unit
 * is the defining module: its bytes and every probe-defs module it reaches by relative import, plus the final
 * definition's declarative fields (index.ts decorates each probe, e.g. with its term footprint). A change anywhere in
 * that closure changes the digest; a change elsewhere in the suite does not.
 *
 * It reads only files under `repoRoot` and the probe arrays those files export, so the one-time backfill runs the
 * same function in a checkout at a run's sourceRevision.
 */
export async function probeDigests(repoRoot: string = REPO_ROOT): Promise<Map<string, Required<ProbeDigest>>> {
  const src = join(repoRoot, "packages", "probe-defs", "src")
  const index = readFileSync(join(src, "index.ts"), "utf8")
  const modules = [...index.matchAll(/^import \{([^}]*)\} from "\.\/([\w.-]+\.ts)"/gm)].flatMap(
    ([, names = "", file = ""]) =>
      names
        .split(",")
        .map((name) => name.trim())
        .filter((name) => /^\w+Probes$/.test(name))
        .map((name) => ({ name, file })),
  )
  if (modules.length === 0) throw new Error(`probeDigests: ${join(src, "index.ts")} imports no *Probes arrays`)
  const closureHash = new Map<string, string>()
  const closureOf = (file: string): string => {
    const known = closureHash.get(file)
    if (known !== undefined) return known
    const seen = new Set<string>()
    const pending = [file]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (seen.has(next)) continue
      seen.add(next)
      const text = readFileSync(join(src, next), "utf8")
      for (const [, spec] of text.matchAll(/(?:from|import\()\s*"\.\/([\w./-]+\.ts)"/g)) if (spec) pending.push(spec)
    }
    const hash = createHash("sha256")
    for (const path of [...seen].sort()) {
      hash.update(path)
      hash.update(readFileSync(join(src, path)))
    }
    const digest = hash.digest("hex")
    closureHash.set(file, digest)
    return digest
  }
  const definingFile = new Map<string, string>()
  for (const { name, file } of modules) {
    const loaded = (await import(join(src, file))) as Record<string, unknown>
    const probes = loaded[name]
    if (!Array.isArray(probes)) throw new Error(`probeDigests: ${file} does not export an array ${name}`)
    for (const probe of probes as Array<{ id?: unknown }>) {
      if (typeof probe.id !== "string") throw new Error(`probeDigests: ${file} ${name} has a probe without a string id`)
      definingFile.set(probe.id, file)
    }
  }
  const { ALL_PROBES: probes } = (await import(join(src, "index.ts"))) as { ALL_PROBES: Array<{ id: string }> }
  const digests = new Map<string, Required<ProbeDigest>>()
  for (const probe of probes) {
    const file = definingFile.get(probe.id)
    if (file === undefined) {
      throw new Error(`probeDigests: ${probe.id} is in ALL_PROBES but no *Probes module defines it`)
    }
    const declared = JSON.stringify(probe, (_key, value: unknown) => (typeof value === "function" ? undefined : value))
    // @cto 997e1fcc: the hold keys on the probe's own definition, its functions as source text; the closure digest
    // rides beside it so a hold across a shared-helper change is listed, never silent.
    const own = JSON.stringify(probe, (_key, value: unknown) =>
      typeof value === "function" ? `fn:${String(value)}` : value,
    )
    digests.set(probe.id, {
      own: createHash("sha256").update(own).digest("hex").slice(0, 16),
      closure: createHash("sha256").update(closureOf(file)).update(declared).digest("hex").slice(0, 16),
    })
  }
  return digests
}

/** The collector's digests from its own source tree, or undefined when that source is absent (a compiled CLI). */
export async function collectorProbeDigests(
  repoRoot: string = REPO_ROOT,
): Promise<Map<string, Required<ProbeDigest>> | undefined> {
  if (!existsSync(join(repoRoot, "packages", "probe-defs", "src", "index.ts"))) return undefined
  return probeDigests(repoRoot)
}
