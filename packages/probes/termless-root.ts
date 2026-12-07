/**
 * Derive the Termless checkout from the adapter that actually loaded: the repository that tracks
 * the adapter package. No layout beside the source tree is assumed, and nothing is declared.
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function git(directory: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

/** Walk up from the resolved entry to the directory whose package.json names the package. */
function packageDirectory(path: string, packageName: string): string {
  for (let directory = dirname(path); ; directory = dirname(directory)) {
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
      if (record(manifest) && manifest.name === packageName) return directory
    } catch (error) {
      if (!record(error) || error.code !== "ENOENT") throw error
    }
    if (dirname(directory) === directory) {
      throw new Error(`Resolved ${packageName} at ${path} has no package.json naming it`)
    }
  }
}

/**
 * The checkout that tracks `adapterPath`'s package, or a refusal naming the package, the resolved
 * path and the fix. An untracked package inside another repository is not a Termless checkout:
 * taking it would make identity record the enclosing repository's HEAD as the adapter revision.
 */
export function owningCheckout(adapterPath: string, packageName: string): string {
  const path = realpathSync(adapterPath)
  const directory = packageDirectory(path, packageName)
  let checkout: string
  try {
    checkout = realpathSync(git(directory, "rev-parse", "--show-toplevel"))
  } catch (cause) {
    throw new Error(
      `Termless adapter ${packageName} resolved to ${path}, which is not inside a Git checkout; install the owned Termless source workspace`,
      { cause },
    )
  }
  const packagePath = relative(checkout, directory)
  // A package at the checkout root has an empty relative path; joining keeps it repository-relative
  // instead of producing an absolute "/package.json" that git rejects as outside the repository.
  const packageFile = join(packagePath, "package.json")
  try {
    git(checkout, "ls-files", "--error-unmatch", packageFile)
  } catch (cause) {
    throw new Error(
      `Termless adapter ${packageName} resolved to ${path}, but ${packageFile} is not tracked in ${checkout}; install the owned Termless source workspace`,
      { cause },
    )
  }
  return checkout
}

/** The standalone Terminfo checkout this module belongs to: source-siblings.json, bun.lock and .ci-siblings/ live here. */
export const TERMINFO_ROOT = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "../.."))

/**
 * One spelling for a GitHub origin (@cto d693b9dc): https://github.com/<o>/<r>, with or without .git or a trailing
 * slash, records as git@github.com:<o>/<r>.git, the form every committed record and declaration carries. The source-
 * siblings action clones over https. Any other origin passes through unchanged and so matches no declaration.
 */
export function canonicalRepository(origin: string): string {
  const https = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(origin)
  return https ? `git@github.com:${https[1]}/${https[2]}.git` : origin
}

/** A package installed from a public sibling commit that source-siblings.json names (#41708, @cto b23c6be4). */
export interface SourceSibling {
  readonly name: string
  /** The manifest commit, which is also the checkout's HEAD. */
  readonly commit: string
  /** The package's directory inside its repository, as the manifest names it. */
  readonly directory: string
  /** The `.ci-siblings/<n>` clone the source-siblings action made at that commit. */
  readonly checkout: string
  readonly packageDirectory: string
  /** The packed tarball the install came from, when the manifest packs the sibling. */
  readonly pack?: { readonly tarball: string; readonly sha256: string }
}

function readManifest(root: string): unknown[] {
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(join(root, "source-siblings.json"), "utf8"))
  } catch (error) {
    if (record(error) && error.code === "ENOENT") return []
    throw error
  }
  if (!record(manifest) || !Array.isArray(manifest.siblings)) {
    throw new Error(`${join(root, "source-siblings.json")} has no siblings list`)
  }
  return manifest.siblings
}

/**
 * The sibling source-siblings.json names for `packageName`, checked against what the source-siblings action leaves:
 * `.ci-siblings/<index>` at the manifest commit, and for a packed sibling the one tarball under
 * `.ci-siblings/<index>-packed/`. Undefined when the manifest does not name it.
 */
export function sourceSibling(packageName: string, root: string = TERMINFO_ROOT): SourceSibling | undefined {
  const sibling = locateSibling(packageName, root)
  if (sibling?.pack === undefined) return sibling
  // #41708 (@cto f3273225): the pack's dist/ is git-ignored, so cleanTree cannot see a stale or foreign build in a
  // reused checkout. Only a pack with a matching receipt is accepted, so an accidental stale or hand-built pack is
  // refused by name. This guards against accident, not a hostile seat: anyone can run the receipt script (@cto a5714ffc).
  const receiptPath = join(dirname(sibling.pack.tarball), BUILD_RECEIPT)
  let recorded: unknown
  try {
    recorded = JSON.parse(readFileSync(receiptPath, "utf8"))
  } catch (cause) {
    throw new Error(
      `source sibling ${packageName}: no build receipt beside ${sibling.pack.tarball} (${receiptPath}); only a pack the source-siblings job receipted is accepted`,
      { cause },
    )
  }
  const expected = buildReceipt(sibling)
  for (const key of Object.keys(expected) as (keyof BuildReceipt)[]) {
    const value = record(recorded) ? recorded[key] : undefined
    if (value !== expected[key]) {
      throw new Error(
        `source sibling ${packageName}: build receipt ${receiptPath} records ${key} ${JSON.stringify(value)}, not ${JSON.stringify(expected[key])}`,
      )
    }
  }
  return sibling
}

/** Written beside each packed sibling's tarball by the CI step that follows the source-siblings action. */
export const BUILD_RECEIPT = "build-receipt.json"

export interface BuildReceipt {
  readonly schema: "terminfo/source-sibling-build-receipt/v1"
  readonly name: string
  readonly commit: string
  /** The package directory's tree at the commit: the content key declarations match. */
  readonly tree: string
  readonly sha256: string
}

function buildReceipt(sibling: SourceSibling & { pack: NonNullable<SourceSibling["pack"]> }): BuildReceipt {
  const spec = sibling.directory === "." ? `${sibling.commit}^{tree}` : `${sibling.commit}:${sibling.directory}`
  return {
    schema: "terminfo/source-sibling-build-receipt/v1",
    name: sibling.name,
    commit: sibling.commit,
    tree: git(sibling.checkout, "rev-parse", spec),
    sha256: sibling.pack.sha256,
  }
}

/**
 * The CI step after the source-siblings action: receipt every packed sibling it just built, beside its tarball.
 * Returns the receipt paths. Each pack is located and checked exactly as identity reads it, minus the receipt.
 */
export function writeBuildReceipts(root: string = TERMINFO_ROOT): string[] {
  const written: string[] = []
  for (const entry of readManifest(root)) {
    if (!record(entry) || entry.pack !== true || typeof entry.name !== "string") continue
    const sibling = locateSibling(entry.name, root)
    if (sibling?.pack === undefined)
      throw new Error(`source sibling ${entry.name} is packed but has no pack to receipt`)
    const path = join(dirname(sibling.pack.tarball), BUILD_RECEIPT)
    writeFileSync(path, `${JSON.stringify(buildReceipt({ ...sibling, pack: sibling.pack }), null, 2)}\n`)
    written.push(path)
  }
  return written
}

function locateSibling(packageName: string, root: string): SourceSibling | undefined {
  const siblings = readManifest(root)
  const index = siblings.findIndex((entry) => record(entry) && entry.name === packageName)
  if (index < 0) return undefined
  const entry = siblings[index] as Record<string, unknown>
  const commit = entry.commit
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`source-siblings.json names ${packageName} without a 40-hex commit`)
  }
  const directory = typeof entry.directory === "string" ? entry.directory.replace(/\/$/, "") : "."
  const checkout = join(root, ".ci-siblings", String(index))
  let head: string
  try {
    head = git(checkout, "rev-parse", "HEAD")
  } catch (cause) {
    throw new Error(
      `source-siblings.json names ${packageName}, but ${checkout} is not its checkout; install it with the source-siblings action`,
      { cause },
    )
  }
  if (head !== commit) {
    throw new Error(
      `source sibling ${packageName} checkout ${checkout} is at ${head}, not the manifest commit ${commit}`,
    )
  }
  const packageDirectory = join(checkout, directory)
  if (entry.pack !== true) return { name: packageName, commit, directory, checkout, packageDirectory }
  // The action installs the one tarball it packed here, then restores bun.lock and package.json, so no override is left
  // to name it (#41708). siblingBytesMustMatch binds the installed copy to this tarball's bytes.
  const packDirectory = join(root, ".ci-siblings", `${index}-packed`)
  const tarballs = existsSync(packDirectory) ? readdirSync(packDirectory).filter((name) => name.endsWith(".tgz")) : []
  if (tarballs.length !== 1) {
    throw new Error(
      `source sibling ${packageName} is packed, but ${packDirectory} holds ${tarballs.length} tarballs, not the one the source-siblings action packs`,
    )
  }
  const tarball = join(packDirectory, tarballs[0]!)
  const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex")
  return { name: packageName, commit, directory, checkout, packageDirectory, pack: { tarball, sha256 } }
}

function installedFiles(directory: string, prefix = ""): string[] {
  const out: string[] = []
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
    if (entry.name === "node_modules") continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...installedFiles(directory, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

/** bun install writes this into a copy it extracted from a tarball: the sha512 integrity of that tarball. */
const BUN_TAG = ".bun-tag"

/**
 * #41708: the action restores bun.lock after its install, so the install's own .bun-tag is what names the tarball it came
 * from. It must be this pack's integrity; it is then left out of the per-file match, being Bun's file and not the pack's.
 */
function bunTagMustNamePack(installedDirectory: string, name: string, tarball: string): void {
  let tag: string
  try {
    tag = readFileSync(join(installedDirectory, BUN_TAG), "utf8").trim()
  } catch (cause) {
    throw new Error(
      `Installed ${name} has no ${BUN_TAG} at ${installedDirectory}, so nothing says bun installed it from ${tarball}`,
      {
        cause,
      },
    )
  }
  const expected = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`
  if (tag !== expected) {
    throw new Error(`Installed ${name} ${BUN_TAG} records ${tag}, not ${expected} of its pack ${tarball}`)
  }
}

/** Every file the install holds must be the same bytes as the sibling's tarball (packed) or its checkout (unpacked). */
export function siblingBytesMustMatch(installedDirectory: string, sibling: SourceSibling): void {
  if (sibling.pack) bunTagMustNamePack(installedDirectory, sibling.name, sibling.pack.tarball)
  const files = installedFiles(installedDirectory).filter((rel) => !(sibling.pack && rel === BUN_TAG))
  if (files.length === 0) throw new Error(`Installed ${sibling.name} at ${installedDirectory} has no files to bind`)
  for (const rel of files) {
    const installed = createHash("sha256")
      .update(readFileSync(join(installedDirectory, rel)))
      .digest("hex")
    let source: Buffer
    try {
      source = sibling.pack
        ? execFileSync("tar", ["-xzOf", sibling.pack.tarball, `package/${rel}`], { maxBuffer: 1 << 28 })
        : readFileSync(join(sibling.packageDirectory, rel))
    } catch (cause) {
      throw new Error(`Installed ${sibling.name} file ${rel} is not in its ${sibling.pack ? "pack" : "checkout"}`, {
        cause,
      })
    }
    if (createHash("sha256").update(source).digest("hex") !== installed) {
      throw new Error(
        `Installed ${sibling.name} file ${rel} differs from its ${sibling.pack ? `pack ${sibling.pack.tarball}` : `checkout ${sibling.packageDirectory}`}`,
      )
    }
    // #41708 (@dev/22 PASS 3156ed41 nit 2): a pack carries built output (dist), which no tree oid names. The
    // source-siblings action builds inside the sibling checkout and packs that build, so each packed file must still be
    // the checkout's own file: the pack is then the build of the checkout whose treeOid is recorded. package.json is
    // exempt, since packing may rewrite it.
    if (sibling.pack && rel !== "package.json") {
      let built: Buffer
      try {
        built = readFileSync(join(sibling.packageDirectory, rel))
      } catch (cause) {
        throw new Error(
          `${sibling.name} pack file ${rel} is not in its checkout ${sibling.packageDirectory}, so the pack was not built there`,
          { cause },
        )
      }
      if (createHash("sha256").update(built).digest("hex") !== installed) {
        throw new Error(
          `${sibling.name} pack file ${rel} differs from its checkout ${sibling.packageDirectory}, so the pack was not built from that tree`,
        )
      }
    }
  }
}

/** Where an adapter's source lives: its tracking checkout, or the manifest sibling an installed copy came from. */
export interface AdapterSource {
  readonly checkout: string
  /** The package's directory in `checkout`. */
  readonly packageDirectory: string
  /** Where the loaded package sits: `packageDirectory` itself, or a source sibling's installed copy. */
  readonly installedDirectory: string
  readonly sibling?: SourceSibling
}

/**
 * An installed copy under Terminfo's node_modules is accepted only as a source-siblings.json sibling whose bytes match
 * its pack or checkout; anything else installed there is refused by name. Outside node_modules the adapter must belong
 * to the Git checkout that tracks it (owningCheckout).
 */
export function adapterSource(adapterPath: string, packageName: string, root: string = TERMINFO_ROOT): AdapterSource {
  const path = realpathSync(adapterPath)
  const directory = packageDirectory(path, packageName)
  const rel = relative(join(root, "node_modules"), directory)
  if (rel.startsWith("..") || rel.startsWith("/")) {
    const checkout = owningCheckout(path, packageName)
    return { checkout, packageDirectory: directory, installedDirectory: directory }
  }
  const sibling = sourceSibling(packageName, root)
  if (!sibling) {
    throw new Error(
      `Termless adapter ${packageName} is an installed copy at ${directory} that source-siblings.json does not name; name its public commit there, or install the owned Termless source workspace`,
    )
  }
  siblingBytesMustMatch(directory, sibling)
  return {
    checkout: sibling.checkout,
    packageDirectory: sibling.packageDirectory,
    installedDirectory: directory,
    sibling,
  }
}
