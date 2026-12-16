/** Identify the engine loaded by a Termless adapter, never its manifest's desired version. */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { HeadlessRuntimeIdentity } from "@terminfo/probe-defs"
import type { AdapterSourcesExtension } from "@termless/core"
import {
  adapterSource,
  canonicalRepository,
  siblingBytesMustMatch,
  sourceSibling,
  TERMINFO_ROOT,
  type SourceSibling,
} from "./termless-root.ts"

/** The already measured module/engine used by this worker's backend factory. */
export interface HeadlessProbeRuntime {
  readonly identity: HeadlessRuntimeIdentity
  readonly adapterPath: string
  readonly adapterPackage: string
  readonly adapterType: string
}

/** Read the adapter's one declared identity without granting reply-delivery capability. */
export function readAdapterSources(
  backend: string,
  adapter: { capabilities: { extensions: ReadonlySet<string> } } & Partial<AdapterSourcesExtension>,
): NonNullable<HeadlessRuntimeIdentity["adapterSources"]> {
  const sources =
    adapter.capabilities.extensions.has("adapter-sources") && typeof adapter.getAdapterSources === "function"
      ? adapter.getAdapterSources()
      : undefined
  if (!Array.isArray(sources) || !sources.length) {
    throw new Error(`adapter source identity undeclared for ${backend}`)
  }
  return sources
}

/** Verify the declared adapter bytes once per collected runtime, including writerless engines. */
export function verifyAdapterSources(backend: string, runtime: HeadlessProbeRuntime): void {
  const sources = runtime.identity.adapterSources
  if (!Array.isArray(sources) || !sources.length) {
    throw new Error(`adapter source identity undeclared for ${backend}`)
  }
  try {
    const entry = realpathSync(runtime.adapterPath)
    const source = adapterSource(entry, runtime.adapterPackage)
    const checkout = source.checkout
    if (git(checkout, "rev-parse", "HEAD") !== runtime.identity.termlessRevision) {
      throw new Error("adapter revision differs from the measured runtime")
    }
    // A source sibling loads from its installed copy; its declared sources name files in the sibling checkout.
    const entryPath = relative(checkout, join(source.packageDirectory, relative(source.installedDirectory, entry)))
    // A packed sibling imports its build (dist/), which no declared source names and git does not track (#41708).
    // adapterSource already bound every installed byte to the pack (.bun-tag included), the pack to that checkout's own
    // build, and the build receipt to the manifest commit; the declared sources are still checked in the checkout below.
    if (!source.sibling?.pack && !sources.some((source) => source.path === entryPath)) {
      throw new Error(`adapterSources does not bind the imported entry ${entryPath}`)
    }
    for (const source of sources) {
      if (
        !record(source) ||
        typeof source.path !== "string" ||
        typeof source.blobOid !== "string" ||
        !/^[a-f0-9]{40}$/.test(source.blobOid)
      ) {
        throw new Error("adapterSources has no path/blobOid binding")
      }
      const path = realpathSync(resolve(checkout, source.path))
      if (!inside(path, checkout) || relative(checkout, path) !== source.path) {
        throw new Error(`adapterSources path is outside its imported checkout: ${source.path}`)
      }
      git(checkout, "ls-files", "--error-unmatch", source.path)
      const actual = git(checkout, "hash-object", path)
      if (actual !== source.blobOid) {
        throw new Error(
          `adapter source declaration stale for ${backend}: adapterSources.${source.path} declared ${source.blobOid}, actual ${actual}`,
        )
      }
    }
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    if (detail.startsWith(`adapter source declaration stale for ${backend}:`)) throw cause
    throw new Error(`adapter source verification failed for ${backend}: ${detail}`, { cause })
  }
}

const MODULE_PATH = fileURLToPath(import.meta.url)
const VENDOR_ROOT = resolve(TERMINFO_ROOT, "..")

// An owned vterm checkout beside Terminfo, when a seat has one; standalone runs take source siblings (#41708).
const VTERM_ROOT = join(VENDOR_ROOT, "vterm")
const UPSTREAM_PACKAGES: Record<string, string> = {
  xtermjs: "@xterm/headless",
  ghostty: "ghostty-web",
  vt100: "vt100.js",
  vt220: "vt220.js",
  vterm: "vterm.js",
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * A hosted Git origin: an ssh/git/http(s) URL, or git-clone's scp-like `[user@]host:path`, which git
 * recognizes when no slash comes before the first colon (the path may be absolute). Never a local
 * path or a file: URL (https://git-scm.com/docs/git-clone#_git_urls, 34557).
 */
const HOSTED_ORIGIN = /^(?:(?:ssh|git|https?|git\+ssh|ssh\+git):\/\/[^/]|[^/:]+:(?!\/\/))/

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** A root's real path, or the root as given when it does not exist. */
function realRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch {
    return root
  }
}

function inside(path: string, directory: string): boolean {
  const rel = relative(directory, path)
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/")
}

/**
 * The path a run file records for a loaded file. Run files are published, so it names the file
 * from the workspace's vendor/ or node_modules/ tree, or by its content-addressed Nix store path;
 * any other absolute path would publish the collecting host's folders.
 */
export function recordedPath(path: string): string {
  if (path.startsWith("/nix/store/")) return path
  const anchor = /\/(?:vendor|node_modules)\//.exec(path)
  if (!anchor) {
    throw new Error(
      `Cannot record ${basename(path)} in a run file: it is outside the workspace's vendor/ and node_modules/ trees and the Nix store`,
    )
  }
  return path.slice(anchor.index + 1)
}

function resolvedPackage(specifier: string, importer: string): { path: string; directory: string; version: string } {
  const path = realpathSync(Bun.resolveSync(specifier, importer))
  let directory = dirname(path)
  while (true) {
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
      if (record(manifest) && manifest.name === specifier && typeof manifest.version === "string") {
        return { path, directory, version: manifest.version }
      }
    } catch (error) {
      if (!record(error) || error.code !== "ENOENT") throw error
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`Resolved ${specifier} at ${path} without its package manifest`)
    directory = parent
  }
}

function readLock(): Record<string, unknown> {
  const lock: unknown = Bun.JSONC.parse(readFileSync(join(TERMINFO_ROOT, "bun.lock"), "utf8"))
  if (!record(lock) || !record(lock.packages)) throw new Error("Terminfo bun.lock has no packages map")
  return lock
}

function lockPackages(): Record<string, unknown> {
  const packages = readLock().packages
  if (!record(packages)) throw new Error("Root bun.lock has no packages map")
  return packages
}

export function registryIntegrity(name: string, version: string): { kind: "registry"; lockIntegrity: string } {
  const entry = lockPackages()[name]
  if (
    !Array.isArray(entry) ||
    entry[0] !== `${name}@${version}` ||
    typeof entry[3] !== "string" ||
    !/^sha(256|512)-/.test(entry[3])
  ) {
    throw new Error(
      `Installed ${name}@${version} has no matching registry integrity in root bun.lock, and source-siblings.json names no ${name}: install the locked registry version, or name it there and install it with the source-siblings action`,
    )
  }
  return { kind: "registry", lockIntegrity: entry[3] }
}

/** Map copied local installs back to their owned file: override or workspace: lock entry. */
function fileLinkWorkspace(name: string, termlessRoot: string): string | undefined {
  const lock = readLock()
  const override = record(lock.overrides) ? lock.overrides[name] : undefined
  const entry = record(lock.packages) ? lock.packages[name] : undefined
  const prefix = `${name}@workspace:`
  const sourcePath =
    typeof override === "string" && override.startsWith("file:")
      ? override.slice("file:".length)
      : Array.isArray(entry) && typeof entry[0] === "string" && entry[0].startsWith(prefix)
        ? entry[0].slice(prefix.length)
        : undefined
  if (sourcePath === undefined) return undefined
  const workspace = realpathSync(resolve(TERMINFO_ROOT, sourcePath))
  if (!inside(workspace, VTERM_ROOT) && !inside(workspace, termlessRoot)) {
    throw new Error(
      `file: ${name} at ${workspace} is outside owned Termless/vterm checkouts and is not a sibling source-siblings.json names`,
    )
  }
  return workspace
}

function listPackageFiles(directory: string): string[] {
  const out: string[] = []
  const walk = (relativeDir: string) => {
    const entries = readdirSync(join(directory, relativeDir), { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(rel)
      else if (entry.isFile()) out.push(rel)
    }
  }
  walk("")
  return out.sort()
}

function installedBytesMustMatchWorkspace(installedDir: string, workspace: string, specifier: string): void {
  const files = listPackageFiles(installedDir)
  if (files.length === 0) throw new Error(`Installed ${specifier} at ${installedDir} has no files to bind`)
  for (const rel of files) {
    const installedPath = join(installedDir, rel)
    const workspacePath = join(workspace, rel)
    let workspaceBytes: Buffer
    try {
      workspaceBytes = readFileSync(workspacePath)
    } catch (cause) {
      throw new Error(`Installed ${specifier} file ${rel} is not in file: workspace ${workspace}`, { cause })
    }
    if (sha256(readFileSync(installedPath)) !== sha256(workspaceBytes)) {
      throw new Error(
        `Installed ${specifier} at ${installedPath} disagrees with file: workspace source at ${workspacePath}`,
      )
    }
  }
}

/** Bind a bun file: install to the owned workspace. Name/version agreement is not enough. */
export function fileLinkIntegrity(
  upstream: { path: string; directory: string; version: string },
  workspace: string,
  specifier: string,
  termlessRoot: string,
): ReturnType<typeof sourceIntegrity> {
  const manifest: unknown = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8"))
  if (!record(manifest) || manifest.name !== specifier || typeof manifest.version !== "string") {
    throw new Error(`file: workspace ${workspace} is not package ${specifier}`)
  }
  if (manifest.version !== upstream.version) {
    throw new Error(
      `Installed ${specifier}@${upstream.version} disagrees with file: workspace version ${manifest.version} at ${workspace}`,
    )
  }
  installedBytesMustMatchWorkspace(upstream.directory, workspace, specifier)
  const resolvedRel = relative(upstream.directory, upstream.path)
  if (resolvedRel.startsWith("..") || resolvedRel.startsWith("/")) {
    throw new Error(`Resolved ${specifier} at ${upstream.path} is outside its installed package ${upstream.directory}`)
  }
  return sourceIntegrity(join(workspace, "package.json"), workspace, termlessRoot)
}

/**
 * An engine installed from a source-siblings.json sibling: the installed bytes must be its pack's (or its checkout's),
 * and the identity is the sibling checkout's, so declarations keep matching repository and treeOid while the commit
 * and the pack hash ride beside them (@cto b23c6be4).
 */
function siblingIntegrity(
  upstream: { path: string; directory: string; version: string },
  sibling: SourceSibling,
): ReturnType<typeof sourceIntegrity> & { pack?: { directory: string; sha256: string } } {
  const manifest: unknown = JSON.parse(readFileSync(join(sibling.packageDirectory, "package.json"), "utf8"))
  if (!record(manifest) || manifest.name !== sibling.name || manifest.version !== upstream.version) {
    throw new Error(
      `Installed ${sibling.name}@${upstream.version} is not the package at ${sibling.packageDirectory} (source sibling ${sibling.commit})`,
    )
  }
  siblingBytesMustMatch(upstream.directory, sibling)
  const integrity = sourceIntegrity(
    join(sibling.packageDirectory, "package.json"),
    sibling.packageDirectory,
    sibling.checkout,
  )
  if (integrity.revision !== sibling.commit) {
    throw new Error(
      `source sibling ${sibling.name} measured ${integrity.revision}, not the manifest commit ${sibling.commit}`,
    )
  }
  return sibling.pack
    ? { ...integrity, pack: { directory: sibling.directory, sha256: sibling.pack.sha256 } }
    : integrity
}

function sourceIntegrity(
  path: string,
  directory: string,
  termlessRoot: string,
): {
  kind: "source"
  repository: string
  revision: string
  treeOid: string
  sharedTreeOid: string | null
  cleanTree: boolean
} {
  // #43043: a resolved path is real, so an owned checkout reached through a link is compared by its real path too.
  const vterm = inside(path, VTERM_ROOT) ? VTERM_ROOT : inside(path, realRoot(VTERM_ROOT)) ? realRoot(VTERM_ROOT) : null
  const repo = vterm ?? (inside(path, termlessRoot) ? termlessRoot : realRoot(termlessRoot))
  if (!inside(path, repo) || !inside(directory, repo)) {
    throw new Error(`Loaded source ${path} is outside the expected Termless/vterm checkouts`)
  }
  const packagePath = relative(repo, directory)
  const revision = git(repo, "rev-parse", "HEAD")
  const treeOid = git(repo, "rev-parse", `HEAD:${packagePath}`)
  // #41684: the vterm engines import ../../../shared/*.ts, outside the package tree, so that tree is part of
  // the source. A repository without shared/ records null.
  const sharedTreeOid =
    /^040000 tree ([0-9a-f]{40})\tshared$/m.exec(git(repo, "ls-tree", "HEAD", "shared"))?.[1] ?? null
  const cleanTree = !git(repo, "status", "--porcelain", "--", packagePath, "shared")
  // #43043: the configured URL, not `remote get-url`, which applies insteadOf. Every hab1 seat's git config
  // rewrites GitHub URLs to a refusing transport, and that rewritten URL is not the repository.
  const origin = git(repo, "config", "--get", "remote.origin.url")
  // 34537: a local path or file URL is where a clone was borrowed from, not the hosted repository
  // the identity names. Recording it made every exact-identity declaration silently stop matching
  // (13:04Z run, 32 cells to PROBE TODO), so this backend's identity is unmeasured and it is not graded.
  if (!HOSTED_ORIGIN.test(origin)) {
    throw new Error(
      `Engine identity unmeasured: source checkout ${recordedPath(repo)} has origin ${JSON.stringify(origin)}, a local path or file URL rather than its hosted repository; this backend is not graded. Restore the checkout's hosted origin (submodule materializer, 34531).`,
    )
  }
  // @cto d693b9dc: the source-siblings action clones over https; declarations carry the SSH spelling.
  const repository = canonicalRepository(origin)
  return {
    kind: "source",
    repository,
    revision,
    treeOid,
    sharedTreeOid,
    cleanTree,
  }
}

function loadedAddon(adapterDirectory: string): { path: string; sha256: string } {
  // Termless's Bun adapters already load these addons through require(); inspect
  // that existing cache without loading a second CommonJS module instance.
  const paths = Object.keys(require.cache).filter((path) => path.endsWith(".node") && inside(path, adapterDirectory))
  if (paths.length !== 1) {
    throw new Error(
      `Expected one loaded native addon in ${adapterDirectory}; found ${paths.length}: ${paths.join(", ")}`,
    )
  }
  const [loadedPath] = paths
  if (!loadedPath) throw new Error(`Native addon cache lost the loaded path in ${adapterDirectory}`)
  const path = realpathSync(loadedPath)
  return { path, sha256: sha256(readFileSync(path)) }
}

/**
 * The one command, run from the Termless root, that rebuilds an adapter's native addon and writes its receipt
 * (termless flake.nix native-tools; ghostty-native's build.sh writes its own). A stale or mismatched receipt names it,
 * so the refusal says how to cure itself (33579).
 */
export function nativeRebuildCommand(packagePath: string): string {
  return packagePath.endsWith("ghostty-native")
    ? `bash ${packagePath}/build/build.sh`
    : `nix shell .#native-tools --command bun run --cwd ${packagePath} build:native`
}

function sidecarIdentity(
  adapterDirectory: string,
  adapterVersion: string,
  termlessRevision: string,
  termlessRoot: string,
): HeadlessRuntimeIdentity {
  const loadedBinary = loadedAddon(adapterDirectory)
  const receiptPath = `${loadedBinary.path}.receipt.json`
  const packagePath = relative(termlessRoot, adapterDirectory)
  const ghostty = packagePath.endsWith("ghostty-native")
  const rebuild = `; rebuild it from the Termless root: ${nativeRebuildCommand(packagePath)}`
  const receipt: unknown = JSON.parse(readFileSync(receiptPath, "utf8"))
  if (
    !record(receipt) ||
    receipt.sha256 !== loadedBinary.sha256 ||
    typeof receipt.engineVersion !== "string" ||
    typeof receipt.sourceCommit !== "string" ||
    typeof receipt.buildHash !== "string" ||
    typeof receipt.toolchain !== "string" ||
    typeof receipt.lockSha256 !== "string" ||
    typeof receipt.nativeTreeOid !== "string" ||
    (ghostty &&
      receipt.sourceNarHash !== undefined &&
      (typeof receipt.sourceNarHash !== "string" || !/^sha256-[A-Za-z0-9+/]{43}=$/.test(receipt.sourceNarHash)))
  ) {
    throw new Error(`Native addon receipt missing or does not match loaded binary: ${receiptPath}${rebuild}`)
  }
  const currentTreeOid = git(termlessRoot, "rev-parse", `HEAD:${packagePath}/native`)
  if (receipt.nativeTreeOid !== currentTreeOid) {
    throw new Error(`Native addon receipt source tree differs from current adapter: ${receiptPath}${rebuild}`)
  }
  const sourceDirectory = receipt.sourceNarHash === undefined ? ".ghostty-src" : ".ghostty-source"
  const lockPath = join(adapterDirectory, "native", ghostty ? join(sourceDirectory, "flake.lock") : "Cargo.lock")
  let lockBytes: Buffer
  try {
    lockBytes = readFileSync(lockPath)
  } catch (cause) {
    throw new Error(`Cannot read native addon source lock: ${lockPath}${rebuild}`, { cause })
  }
  if (receipt.lockSha256 !== sha256(lockBytes)) {
    throw new Error(`Native addon receipt lock differs from current build inputs: ${receiptPath}${rebuild}`)
  }
  return {
    kind: "native",
    engineVersion: receipt.engineVersion,
    adapterVersion,
    termlessRevision,
    loadedBinary: { path: recordedPath(loadedBinary.path), sha256: loadedBinary.sha256 },
    provenance: {
      sha256: receipt.sha256,
      sourceCommit: receipt.sourceCommit,
      buildHash: receipt.buildHash,
      toolchain: receipt.toolchain,
      lockSha256: receipt.lockSha256,
    },
  }
}

/**
 * Source proof for a Kitty derivation's declared source. A file is a source archive and keeps its
 * flat sha256; a directory is an unpacked source tree (nixpkgs kitty) and is proven by the
 * NAR hash of that exact store path. Anything else fails loud, never a guessed digest.
 */
export function kittySourceProof(
  sourcePath: string,
): { kind: "archive"; sha256: string } | { kind: "directory"; narHash: string } {
  let stat
  try {
    stat = statSync(sourcePath)
  } catch {
    throw new Error(`Kitty source path is neither an archive file nor a source directory: ${sourcePath}`)
  }
  if (stat.isFile()) return { kind: "archive", sha256: sha256(readFileSync(sourcePath)) }
  if (stat.isDirectory()) {
    const narHash = execFileSync("nix", ["hash", "path", sourcePath], { encoding: "utf8" }).trim()
    if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(narHash)) {
      throw new Error(`No NAR hash for Kitty source directory ${sourcePath}: ${narHash}`)
    }
    return { kind: "directory", narHash }
  }
  throw new Error(`Kitty source path is neither an archive file nor a source directory: ${sourcePath}`)
}

function kittyIdentity(adapterVersion: string, termlessRevision: string): HeadlessRuntimeIdentity {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Pinned Kitty headless identity is available only on x86_64 Linux")
  }
  const explicit = process.env.KITTY_BINARY
  if (!explicit || !explicit.startsWith("/")) throw new Error("Kitty headless run requires an explicit KITTY_BINARY")
  const path = realpathSync(explicit)
  const storePath = path.match(/^\/nix\/store\/[^/]+/)?.[0]
  if (!storePath) throw new Error(`Kitty binary is not from the declared Nix store: ${path}`)
  const versionOutput = execFileSync(path, ["--version"], { encoding: "utf8" }).trim()
  const version = /^kitty (\d+\.\d+\.\d+)\b/.exec(versionOutput)?.[1]
  if (!version) throw new Error(`Cannot read Kitty engine version from ${versionOutput}`)
  const info: unknown = JSON.parse(
    execFileSync("nix", ["path-info", "--json", "--json-format", "1", storePath], { encoding: "utf8" }),
  )
  const storeInfo = record(info) ? info[storePath] : undefined
  if (
    !record(storeInfo) ||
    typeof storeInfo.narHash !== "string" ||
    !storeInfo.narHash.startsWith("sha256-") ||
    typeof storeInfo.deriver !== "string"
  ) {
    throw new Error(`No Nix closure hash for loaded Kitty ${storePath}`)
  }
  const derivation: unknown = JSON.parse(
    execFileSync("nix", ["derivation", "show", storeInfo.deriver], { encoding: "utf8" }),
  )
  const derivations = record(derivation) && record(derivation.derivations) ? derivation.derivations : undefined
  const drv = derivations?.[storeInfo.deriver] ?? derivations?.[basename(storeInfo.deriver)]
  const legacySource = record(drv) && record(drv.env) ? drv.env.src : undefined
  const structuredSource = record(drv) && record(drv.structuredAttrs) ? drv.structuredAttrs.src : undefined
  if (
    (legacySource !== undefined && typeof legacySource !== "string") ||
    (structuredSource !== undefined && typeof structuredSource !== "string")
  ) {
    throw new Error(`Malformed source declaration in Kitty Nix derivation ${storeInfo.deriver}`)
  }
  if (legacySource !== undefined && structuredSource !== undefined && legacySource !== structuredSource) {
    throw new Error(`Conflicting source declarations in Kitty Nix derivation ${storeInfo.deriver}`)
  }
  const sourcePath = legacySource ?? structuredSource
  if (typeof sourcePath !== "string" || !sourcePath.startsWith("/nix/store/")) {
    throw new Error(`No source archive in Kitty Nix derivation ${storeInfo.deriver}`)
  }
  const sourceProof = kittySourceProof(sourcePath)
  const sourceTag =
    sourceProof.kind === "archive"
      ? `source archive ${sourcePath} sha256 ${sourceProof.sha256}`
      : `source directory ${sourcePath} narHash ${sourceProof.narHash}`
  const binarySha256 = sha256(readFileSync(path))
  // #32087: the upstream commit the loaded kitty was built from, as its own build records it. The
  // Termless revision is termlessRevision; reusing it here lapsed every kitty review at a Termless pin move.
  const sourceCommit = execFileSync(
    path,
    ["+runpy", "from kitty.fast_data_types import KITTY_VCS_REV; print(KITTY_VCS_REV)"],
    { encoding: "utf8" },
  ).trim()
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) {
    throw new Error(
      `Kitty ${path} records no upstream source commit (KITTY_VCS_REV ${JSON.stringify(sourceCommit)}); ` +
        "headless identity needs a build that records it, such as nix build .#kitty-official",
    )
  }
  const lockSha256 = sha256(readFileSync(join(TERMINFO_ROOT, "flake.lock")))
  const buildHash = sha256(
    JSON.stringify({ storePath, narHash: storeInfo.narHash, sourceProof, binarySha256, lockSha256 }),
  )
  return {
    kind: "native",
    engineVersion: version,
    adapterVersion,
    termlessRevision,
    loadedBinary: { path: recordedPath(path), sha256: binarySha256 },
    provenance: {
      sha256: binarySha256,
      sourceCommit,
      buildHash,
      toolchain: `Nix ${storePath}; narHash ${storeInfo.narHash}; ${sourceTag}; kitty +runpy`,
      lockSha256,
    },
  }
}

function libvtermVersion(wasmPath: string, wasmSha256: string, adapterDirectory: string, termlessRoot: string): string {
  const receiptPath = `${wasmPath}.receipt.json`
  const receipt: unknown = JSON.parse(readFileSync(receiptPath, "utf8"))
  const jsPath = join(adapterDirectory, "wasm", "libvterm.js")
  if (
    !record(receipt) ||
    receipt.sha256 !== wasmSha256 ||
    receipt.jsSha256 !== sha256(readFileSync(jsPath)) ||
    typeof receipt.engineVersion !== "string" ||
    typeof receipt.sourceCommit !== "string" ||
    typeof receipt.buildHash !== "string" ||
    typeof receipt.wrapperTreeOid !== "string" ||
    receipt.wrapperTreeOid !== git(termlessRoot, "rev-parse", "HEAD:packages/libvterm/build")
  ) {
    throw new Error(`libvterm build receipt is missing or does not match loaded WASM/JS: ${receiptPath}`)
  }
  return receipt.engineVersion
}

export async function headlessRuntimeIdentity(
  name: string,
  adapterSpecifier: string,
  adapterType: string,
): Promise<HeadlessRuntimeIdentity> {
  const adapter = resolvedPackage(adapterSpecifier, MODULE_PATH)
  // The adapter's tracking checkout, or the source-siblings.json sibling an installed copy came from (#41708).
  const source = adapterSource(adapter.path, adapterSpecifier)
  const termlessRoot = source.checkout
  const adapterRelative = relative(termlessRoot, source.packageDirectory)
  const dirtyAdapter = git(termlessRoot, "status", "--porcelain", "--", adapterRelative)
  if (dirtyAdapter) throw new Error(`${adapterSpecifier} has uncommitted adapter source:\n${dirtyAdapter}`)
  const termlessRevision = git(termlessRoot, "rev-parse", "HEAD")
  if (name === "kitty") return kittyIdentity(adapter.version, termlessRevision)
  if (adapterType === "native") {
    if (source.sibling) {
      throw new Error(
        `${adapterSpecifier} is a source sibling, and a native adapter's receipt is not yet bound to a sibling pack; collect it from an owned Termless checkout (#41708)`,
      )
    }
    return sidecarIdentity(adapter.directory, adapter.version, termlessRevision, termlessRoot)
  }

  const upstreamSpecifier = name === "libvterm" ? adapterSpecifier : UPSTREAM_PACKAGES[name]
  if (!upstreamSpecifier) throw new Error(`No upstream package identity for ${name}`)
  const upstream = name === "libvterm" ? adapter : resolvedPackage(upstreamSpecifier, adapter.path)
  const integrity = (() => {
    const owned = [termlessRoot, VTERM_ROOT].flatMap((root) => [root, realRoot(root)])
    if (owned.some((root) => inside(upstream.path, root))) {
      return sourceIntegrity(upstream.path, upstream.directory, termlessRoot)
    }
    const sibling = inside(upstream.directory, join(TERMINFO_ROOT, "node_modules"))
      ? sourceSibling(upstreamSpecifier)
      : undefined
    if (sibling) return siblingIntegrity(upstream, sibling)
    const workspace = fileLinkWorkspace(upstreamSpecifier, termlessRoot)
    if (!workspace) {
      // #43043: a lock tuple names a registry install's bytes only when the engine was loaded from one.
      if (!/\/node_modules\//.test(upstream.path)) {
        throw new Error(
          `${upstreamSpecifier} loaded from ${recordedPath(upstream.path)} is neither a registry install under node_modules nor the owned vterm or Termless checkout, so its identity is unmeasured and it is not graded`,
        )
      }
      return registryIntegrity(upstreamSpecifier, upstream.version)
    }
    return fileLinkIntegrity(upstream, workspace, upstreamSpecifier, termlessRoot)
  })()
  const base = {
    kind: "js" as const,
    adapterVersion: adapter.version,
    termlessRevision,
    resolvedPath: recordedPath(upstream.path),
    integrity,
  }
  if (adapterType === "wasm") {
    const source =
      name === "ghostty"
        ? join(adapter.directory, "src", "backend.ts")
        : join(adapter.directory, "src", "wasm-bindings.ts")
    const getter: unknown = await import(pathToFileURL(source).href)
    const getterName = name === "ghostty" ? "loadedGhosttyWasm" : "loadedLibvtermWasm"
    if (!record(getter) || typeof getter[getterName] !== "function") {
      throw new Error(`${name} loader does not expose ${getterName}()`)
    }
    const loadedWasm = getter[getterName] as () => unknown
    const binary = loadedWasm()
    if (!record(binary) || typeof binary.path !== "string" || typeof binary.sha256 !== "string") {
      throw new Error(`${name} loader did not expose the loaded WASM bytes`)
    }
    const path = realpathSync(binary.path)
    const sha = sha256(readFileSync(path))
    if (binary.sha256 !== sha) throw new Error(`${name} WASM changed after loading: ${basename(path)}`)
    const engineVersion =
      name === "libvterm" ? libvtermVersion(path, sha, adapter.directory, termlessRoot) : upstream.version
    return { ...base, runtimeFormat: "wasm", engineVersion, loadedBinary: { path: recordedPath(path), sha256: sha } }
  }
  return { ...base, runtimeFormat: "js", engineVersion: upstream.version }
}
