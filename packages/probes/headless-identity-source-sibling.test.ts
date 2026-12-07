/**
 * @source-grep copies headless-identity.ts into a temp standalone Terminfo root so installs resolve; assertions are on the loader
 * @failure Standalone Terminfo has no vendor/ layout and no hh-dev root, so headlessRuntimeIdentity refused every
 *   source engine (#41708): the hosted source-siblings action installs @termless/<engine> and its engine as packed
 *   copies of named public commits, which owningCheckout rejected as "not tracked", and the identity read bun.lock and
 *   flake.lock one directory above the checkout. A run from those packs must record the manifest commit and match
 *   declarations by tree oid, and anything not named in source-siblings.json must still refuse by name (@cto b23c6be4).
 * @level l2
 * @consumer packages/probes/headless-identity.ts, packages/probes/termless-root.ts (#41708)
 * @reach fs-walk <fixture-only: temporary standalone root, .ci-siblings Git checkouts, packed tarballs and installed copies>
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterEach, expect, test } from "vitest"
import { BUILD_RECEIPT, writeBuildReceipts } from "./termless-root.ts"

const ENGINE = "vt100.js"
const ADAPTER = "@termless/vt100"

function run(cwd: string, command: string, ...args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`fixture ${command} ${args.join(" ")}: ${result.stderr}`)
  return result.stdout.trim()
}

interface SiblingFixture {
  root: string
  identityHref: string
  engineCommit: string
  adapterCommit: string
  engineTree: string
  engineTgzSha256: string
  /** source-siblings.json as written; tests edit it to make the refusal cases. */
  manifest: { schema: string; siblings: Record<string, unknown>[] }
  writeManifest: () => void
}

let fixture: SiblingFixture | undefined

afterEach(() => {
  // raw-delete-allow: standalone CI has no removely; root is this test's own mkdtemp fixture
  if (fixture) rmSync(fixture.root, { recursive: true, force: true })
  fixture = undefined
})

/**
 * What the source-siblings action leaves on a hosted runner (action.yml:159-288): `.ci-siblings/<n>` is a clone at the
 * manifest commit with its hosted origin, `.ci-siblings/<n>-packed/<one>.tgz` is the packed package, and `bun install`
 * copied it into node_modules; the action then restored bun.lock, so no override names the tarball any more.
 */
function siblingFixture({ engineOrigin = "https://github.com/beorn/vterm.git" } = {}): SiblingFixture {
  const root = mkdtempSync(join(tmpdir(), "headless-sibling-"))
  const probes = join(root, "packages", "probes")
  mkdirSync(probes, { recursive: true })
  for (const file of ["headless-identity.ts", "termless-root.ts"]) {
    cpSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), join(probes, file))
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "terminfo-fixture", private: true }))
  writeFileSync(join(root, "flake.lock"), "{}\n")
  writeFileSync(join(root, ".gitignore"), "node_modules/\n.ci-siblings/\n")
  run(root, "git", "init", "-q")
  run(root, "git", "add", ".")
  run(root, "git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "terminfo")

  const siblings = [
    { name: ENGINE, origin: engineOrigin, repository: "beorn/vterm", source: `export const engine = "vt100"\n` },
    {
      name: ADAPTER,
      origin: "https://github.com/beorn/termless.git",
      repository: "beorn/termless",
      source: "export {}\n",
    },
  ]
  const commits: string[] = []
  const tarballs: string[] = []
  siblings.forEach((sibling, index) => {
    const checkout = join(root, ".ci-siblings", String(index))
    const directory = join(checkout, "packages", "vt100")
    mkdirSync(join(directory, "src"), { recursive: true })
    const manifest = { name: sibling.name, version: sibling.name === ENGINE ? "0.7.1" : "0.1.0", main: "src/index.ts" }
    writeFileSync(join(directory, "package.json"), JSON.stringify(manifest))
    writeFileSync(join(directory, "src", "index.ts"), sibling.source)
    run(checkout, "git", "init", "-q")
    run(checkout, "git", "add", "packages")
    run(
      checkout,
      "git",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "sibling",
    )
    run(checkout, "git", "remote", "add", "origin", sibling.origin)
    commits.push(run(checkout, "git", "rev-parse", "HEAD"))
    // The packed tarball holds the package under package/, as pnpm pack writes it.
    const packed = join(root, ".ci-siblings", `${index}-packed`)
    const stage = join(packed, "stage")
    cpSync(directory, join(stage, "package"), { recursive: true })
    const tgz = join(packed, `${sibling.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`)
    run(stage, "tar", "-czf", tgz, "package")
    // raw-delete-allow: the staging copy is inside this test's own mkdtemp fixture
    rmSync(stage, { recursive: true, force: true })
    tarballs.push(tgz)
    cpSync(directory, join(root, "node_modules", sibling.name), { recursive: true })
    bunTag(join(root, "node_modules", sibling.name), tgz)
  })
  // The action restores the committed bun.lock and package.json after its install, so the file: overrides that named each
  // tarball are gone by the time anything reads them: the fixture leaves the lock as CI does (#41708).
  writeFileSync(join(root, "bun.lock"), JSON.stringify({ packages: {} }))

  const manifest = {
    schema: "vendor-kit/source-siblings/v1",
    siblings: siblings.map((sibling, index) => ({
      name: sibling.name,
      repository: sibling.repository,
      commit: commits[index],
      pack: true,
      directory: "packages/vt100",
    })),
  }
  const writeManifest = () =>
    writeFileSync(join(root, "source-siblings.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  writeManifest()
  // The CI step right after the source-siblings action receipts each pack it built.
  writeBuildReceipts(root)
  return {
    root,
    identityHref: pathToFileURL(join(probes, "headless-identity.ts")).href,
    engineCommit: commits[0]!,
    adapterCommit: commits[1]!,
    engineTree: run(join(root, ".ci-siblings", "0"), "git", "rev-parse", "HEAD:packages/vt100"),
    engineTgzSha256: createHash("sha256").update(readFileSync(tarballs[0]!)).digest("hex"),
    manifest,
    writeManifest,
  }
}

function identity(f: SiblingFixture) {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `const { headlessRuntimeIdentity } = await import(${JSON.stringify(f.identityHref)});
       try {
         const id = await headlessRuntimeIdentity("vt100", ${JSON.stringify(ADAPTER)}, "js");
         process.stdout.write(JSON.stringify({ id }));
       } catch (e) { process.stdout.write(JSON.stringify({ error: e.message })); }`,
    ],
    // A seat's global git config rewrites github.com origins to a refused placeholder (containment), which the hosted
    // runner this route serves does not have; read the fixture's own origins as the runner would.
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: join(f.root, "no-global-gitconfig") } },
  )
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as {
    id?: Record<string, unknown> & { integrity: Record<string, unknown> }
    error?: string
  }
}

test("a run from manifest-named packs records each sibling commit and the engine's tree oid", () => {
  fixture = siblingFixture()
  const body = identity(fixture)
  expect(body.error).toBeUndefined()
  expect(body.id).toMatchObject({
    kind: "js",
    engineVersion: "0.7.1",
    adapterVersion: "0.1.0",
    termlessRevision: fixture.adapterCommit,
    resolvedPath: "node_modules/vt100.js/src/index.ts",
    integrity: {
      kind: "source",
      // Declarations match repository and treeOid (runtime-identity.ts); the commit and pack ride beside them.
      repository: "git@github.com:beorn/vterm.git",
      revision: fixture.engineCommit,
      treeOid: fixture.engineTree,
      cleanTree: true,
      pack: { directory: "packages/vt100", sha256: fixture.engineTgzSha256 },
    },
  })
})

// @cto d693b9dc: one spelling for a GitHub origin, the one every committed record and declaration carries.
// A non-GitHub origin passes through and matches no declaration, which is the loud outcome.
test.each([
  ["https://github.com/beorn/vterm.git", "git@github.com:beorn/vterm.git"],
  ["https://github.com/beorn/vterm", "git@github.com:beorn/vterm.git"],
  ["https://github.com/beorn/vterm/", "git@github.com:beorn/vterm.git"],
  ["git@github.com:beorn/vterm.git", "git@github.com:beorn/vterm.git"],
  ["https://gitlab.example.com/beorn/vterm.git", "https://gitlab.example.com/beorn/vterm.git"],
])("origin %s records repository %s", (origin, recorded) => {
  fixture = siblingFixture({ engineOrigin: origin })
  const body = identity(fixture)
  expect(body.error).toBeUndefined()
  expect(body.id?.integrity.repository).toBe(recorded)
})

test("a packed install that source-siblings.json does not name is refused by name", () => {
  fixture = siblingFixture()
  // The action numbers .ci-siblings/<n> by manifest position, so rename the entry rather than drop it.
  fixture.manifest.siblings[0]!.name = "vt100-unrelated.js"
  fixture.writeManifest()
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain(ENGINE)
  expect(body.error).toContain("source-siblings.json")
})

test("a sibling checkout whose HEAD is not the manifest commit is refused", () => {
  fixture = siblingFixture()
  fixture.manifest.siblings[0]!.commit = "1".repeat(40)
  fixture.writeManifest()
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain(fixture.engineCommit)
  expect(body.error).toContain("1".repeat(40))
})

/** As `bun install` does for a tarball: .bun-tag in the installed copy holds the sha512 integrity of the tarball it came from. */
function bunTag(installed: string, tgz: string): void {
  writeFileSync(
    join(installed, ".bun-tag"),
    `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`,
  )
}

/**
 * Add a built file (as `bun run build` writes dist/) to the engine's pack and its installed copy; with `inCheckout`, also
 * leave it in the sibling checkout where the action built it, git-ignored as dist/ is upstream.
 */
function addBuiltFile(f: SiblingFixture, rel: string, content: string, inCheckout: boolean): void {
  const packed = join(f.root, ".ci-siblings", "0-packed")
  const tgz = join(
    packed,
    readdirSync(packed).find((name) => name.endsWith(".tgz"))!,
  )
  const stage = mkdtempSync(join(f.root, "restage-"))
  run(stage, "tar", "-xzf", tgz)
  mkdirSync(dirname(join(stage, "package", rel)), { recursive: true })
  writeFileSync(join(stage, "package", rel), content)
  run(stage, "tar", "-czf", tgz, "package")
  mkdirSync(dirname(join(f.root, "node_modules", ENGINE, rel)), { recursive: true })
  writeFileSync(join(f.root, "node_modules", ENGINE, rel), content)
  if (inCheckout) {
    const checkout = join(f.root, ".ci-siblings", "0")
    writeFileSync(join(checkout, ".git", "info", "exclude"), "dist/\n")
    mkdirSync(dirname(join(checkout, "packages", "vt100", rel)), { recursive: true })
    writeFileSync(join(checkout, "packages", "vt100", rel), content)
  }
  // The rebuilt pack is installed and receipted again, as bun install and the CI step after the action would.
  bunTag(join(f.root, "node_modules", ENGINE), tgz)
  writeBuildReceipts(f.root)
}

test("a pack directory holding two tarballs is refused: which one was installed is unknown", () => {
  fixture = siblingFixture()
  const packed = join(fixture.root, ".ci-siblings", "0-packed")
  const tgz = readdirSync(packed).find((name) => name.endsWith(".tgz"))!
  cpSync(join(packed, tgz), join(packed, `second-${tgz}`))
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain(`vt100.js is packed, but ${packed} holds 2 tarballs`)
})

test("an install whose .bun-tag names another tarball is refused: it was not installed from this pack", () => {
  fixture = siblingFixture()
  writeFileSync(join(fixture.root, "node_modules", ENGINE, ".bun-tag"), `sha512-${"A".repeat(86)}==`)
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain(`Installed ${ENGINE} .bun-tag records sha512-${"A".repeat(86)}==`)
})

test("an install without .bun-tag is refused: nothing says which tarball bun installed", () => {
  fixture = siblingFixture()
  // raw-delete-allow: the tag is inside this test's own mkdtemp fixture
  rmSync(join(fixture.root, "node_modules", ENGINE, ".bun-tag"))
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain(`Installed ${ENGINE} has no .bun-tag`)
})

test("a pack without a build receipt is refused by name: a hand-made .ci-siblings is not graded", () => {
  fixture = siblingFixture()
  // raw-delete-allow: the receipt is inside this test's own mkdtemp fixture
  rmSync(join(fixture.root, ".ci-siblings", "0-packed", BUILD_RECEIPT))
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain("vt100.js: no build receipt beside")
})

test("a pack whose bytes moved after its receipt is refused, naming the field", () => {
  fixture = siblingFixture()
  const path = join(fixture.root, ".ci-siblings", "0-packed", BUILD_RECEIPT)
  const receipt = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>
  writeFileSync(path, JSON.stringify({ ...receipt, sha256: "0".repeat(64) }))
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toMatch(/vt100\.js: build receipt .* records sha256 "0{64}", not "[0-9a-f]{64}"/)
})

test("a pack's built output that its sibling checkout holds is accepted, and the tree oid stays the source's", () => {
  fixture = siblingFixture()
  addBuiltFile(fixture, "dist/index.mjs", "export const engine = 'built'\n", true)
  const body = identity(fixture)
  expect(body.error).toBeUndefined()
  expect(body.id?.integrity).toMatchObject({ treeOid: fixture.engineTree, cleanTree: true })
})

test("a pack file its sibling checkout does not hold is refused: the pack was not built there", () => {
  fixture = siblingFixture()
  addBuiltFile(fixture, "dist/index.mjs", "export const engine = 'built elsewhere'\n", false)
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toContain("vt100.js pack file dist/index.mjs is not in its checkout")
})

test("installed bytes that differ from the recorded pack are refused", () => {
  fixture = siblingFixture()
  writeFileSync(join(fixture.root, "node_modules", ENGINE, "src", "index.ts"), "export const engine = 'patched'\n")
  const body = identity(fixture)
  expect(body.id).toBeUndefined()
  expect(body.error).toMatch(/vt100\.js.*src\/index\.ts.*pack|pack.*vt100\.js.*src\/index\.ts/)
})

/** verifyAdapterSources on the fixture's adapter, imported from `entry` in its installed copy. */
function verifyAdapter(f: SiblingFixture, entry: string, sources: { path: string; blobOid: string }[]) {
  const runtime = {
    identity: { adapterSources: sources, termlessRevision: f.adapterCommit },
    adapterPath: join(f.root, "node_modules", ADAPTER, entry),
    adapterPackage: ADAPTER,
    adapterType: "js",
  }
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `const { verifyAdapterSources } = await import(${JSON.stringify(f.identityHref)});
       try { verifyAdapterSources("vt100", ${JSON.stringify(runtime)}); process.stdout.write("{}") }
       catch (e) { process.stdout.write(JSON.stringify({ error: e.message })) }`,
    ],
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: join(f.root, "no-global-gitconfig") } },
  )
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as { error?: string }
}

test("a packed adapter imports its built entry, bound through the pack; its declared sources are still checked (#41708)", () => {
  fixture = siblingFixture()
  const f = fixture
  // As the action leaves it: the adapter's build (git-ignored dist/) in its checkout, packed, and installed by bun.
  const rel = "dist/index.mjs"
  const content = "export {}\n"
  const packed = join(f.root, ".ci-siblings", "1-packed")
  const tgz = join(
    packed,
    readdirSync(packed).find((name) => name.endsWith(".tgz"))!,
  )
  const stage = mkdtempSync(join(f.root, "restage-"))
  run(stage, "tar", "-xzf", tgz)
  mkdirSync(join(stage, "package", "dist"), { recursive: true })
  writeFileSync(join(stage, "package", rel), content)
  run(stage, "tar", "-czf", tgz, "package")
  const installed = join(f.root, "node_modules", ADAPTER)
  mkdirSync(join(installed, "dist"), { recursive: true })
  writeFileSync(join(installed, rel), content)
  bunTag(installed, tgz)
  const checkout = join(f.root, ".ci-siblings", "1")
  writeFileSync(join(checkout, ".git", "info", "exclude"), "dist/\n")
  mkdirSync(join(checkout, "packages", "vt100", "dist"), { recursive: true })
  writeFileSync(join(checkout, "packages", "vt100", rel), content)
  writeBuildReceipts(f.root)

  const declared = {
    path: "packages/vt100/src/index.ts",
    blobOid: run(checkout, "git", "hash-object", "packages/vt100/src/index.ts"),
  }
  expect(verifyAdapter(f, rel, [declared]).error).toBeUndefined()
  // The declared sources are still the checkout's: a stale blob is refused as before.
  expect(verifyAdapter(f, rel, [{ ...declared, blobOid: "1".repeat(40) }]).error).toContain(
    `adapter source declaration stale for vt100: adapterSources.packages/vt100/src/index.ts declared ${"1".repeat(40)}`,
  )
})
