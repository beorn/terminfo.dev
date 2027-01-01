/**
 * @source-grep copies headless-identity.ts into a temp repo so file: installs resolve; assertions are on the loader, not the source text
 * @failure Local file:/workspace: vt100.js/vt220.js/vterm.js resolve into bun's .bun store, so identity
 *   falls through to registryIntegrity and every vterm-family collect dies before a run exists.
 * @level l2
 * @consumer packages/probes/headless-identity.ts (28548)
 * @reach fs-walk <fixture-only: temporary lockfile, owned Git roots and installed package bytes>
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterEach, beforeEach, expect, test } from "vitest"

let fixture: ReturnType<typeof identityFixture>

// Standalone CI has no sibling checkouts. Exercise the unchanged loader against real local
// Git/package resolution and independent file-install bytes, never a fabricated identity receipt.
function identityFixture({ termlessSubdir = join("vendor", "termless") }: { termlessSubdir?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "headless-identity-"))
  const termless = join(root, termlessSubdir)
  const vterm = join(root, "vendor", "vterm")
  const source = join(root, "vendor", "terminfo.dev", "packages", "probes", "headless-identity.ts")
  mkdirSync(join(root, "vendor", "terminfo.dev", "packages", "probes"), { recursive: true })
  cpSync(fileURLToPath(new URL("./headless-identity.ts", import.meta.url)), source)
  cpSync(
    fileURLToPath(new URL("./termless-root.ts", import.meta.url)),
    join(root, "vendor", "terminfo.dev", "packages", "probes", "termless-root.ts"),
  )
  const overrides: Record<string, string> = {}
  for (const name of ["vt100", "vt220", "vterm"]) {
    const workspace = join(vterm, "packages", name)
    const adapter = join(termless, "packages", name)
    const installed = join(root, "node_modules", ".bun", `${name}.js@file`, "node_modules", `${name}.js`)
    for (const directory of [workspace, adapter]) mkdirSync(join(directory, "src"), { recursive: true })
    writeFileSync(
      join(workspace, "package.json"),
      JSON.stringify({ name: `${name}.js`, version: "0.7.1", main: "src/index.ts" }),
    )
    writeFileSync(join(workspace, "src", "index.ts"), `export const engine = ${JSON.stringify(name)}\n`)
    writeFileSync(
      join(adapter, "package.json"),
      JSON.stringify({ name: `@termless/${name}`, version: "0.1.0", main: "src/index.ts" }),
    )
    writeFileSync(join(adapter, "src", "index.ts"), "export {}\n")
    cpSync(workspace, installed, { recursive: true })
    mkdirSync(join(adapter, "node_modules"), { recursive: true })
    symlinkSync(installed, join(adapter, "node_modules", `${name}.js`), "dir")
    mkdirSync(join(root, "node_modules", "@termless"), { recursive: true })
    symlinkSync(adapter, join(root, "node_modules", "@termless", name), "dir")
    overrides[`${name}.js`] = `file:vendor/vterm/packages/${name}`
  }
  // Terminfo is standalone: its own bun.lock and flake.lock, with file: overrides relative to its root (#41708).
  const terminfoOverrides = Object.fromEntries(
    Object.entries(overrides).map(([name, path]) => [name, path.replace("file:vendor/", "file:../")]),
  )
  writeFileSync(
    join(root, "vendor", "terminfo.dev", "bun.lock"),
    JSON.stringify({ packages: terminfoOverrides, overrides: terminfoOverrides }),
  )
  writeFileSync(join(root, "vendor", "terminfo.dev", "flake.lock"), "{}\n")
  const kittyAdapter = join(termless, "packages", "kitty")
  mkdirSync(join(kittyAdapter, "src"), { recursive: true })
  writeFileSync(
    join(kittyAdapter, "package.json"),
    JSON.stringify({ name: "@termless/kitty", version: "0.1.0", main: "src/index.ts" }),
  )
  writeFileSync(join(kittyAdapter, "src", "index.ts"), "export {}\n")
  symlinkSync(kittyAdapter, join(root, "node_modules", "@termless", "kitty"), "dir")
  for (const repository of [termless, vterm]) {
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", repository, ...args], { encoding: "utf8" })
      if (result.status !== 0) throw new Error(`identity fixture git ${args.join(" ")}: ${result.stderr}`)
    }
    git("init", "-q")
    git("add", "packages")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "identity source")
    git("remote", "add", "origin", `https://example.invalid/${repository === termless ? "termless" : "vterm"}.git`)
  }
  return { root, vterm, termless, identityHref: pathToFileURL(source).href }
}

beforeEach(() => {
  fixture = identityFixture()
})

afterEach(() => {
  // raw-delete-allow: standalone CI has no removely; root is this test's own mkdtemp fixture
  rmSync(fixture.root, { recursive: true, force: true })
})

function runIdentity(name: string, pkg: string) {
  return spawnSync(
    process.execPath,
    [
      "-e",
      `import { headlessRuntimeIdentity } from ${JSON.stringify(fixture.identityHref)};
       const id = await headlessRuntimeIdentity(${JSON.stringify(name)}, ${JSON.stringify(pkg)}, "js");
       process.stdout.write(JSON.stringify({ ok: true, integrityKind: id.integrity.kind, engineVersion: id.engineVersion, revision: id.termlessRevision, resolvedPath: id.resolvedPath }))`,
    ],
    { encoding: "utf8" },
  )
}

function runRegistryIntegrity(name: string, version: string) {
  return spawnSync(
    process.execPath,
    [
      "-e",
      `import { registryIntegrity } from ${JSON.stringify(fixture.identityHref)};
       registryIntegrity(${JSON.stringify(name)}, ${JSON.stringify(version)})`,
    ],
    { encoding: "utf8" },
  )
}

// Source-proof tests start after derivation selection; exercise the public identity entry here.
// These Nix command responses project the retained Kitty 0.49.2 format-4 derivation from 30211.
const kittyStore = "/nix/store/afvnxnvk3lchq4b0ihmhw93xc7x9q4py-kitty-0.49.2"
const kittyDeriver = "/nix/store/7z13wj90r3kxc8pdxcdjqm81xqsj2444-kitty-0.49.2.drv"
const kittySource = "/nix/store/nzf4mjj8bdhdn0mygayh03bigayxyly0-source"
// kitty.fast_data_types.KITTY_VCS_REV of the official 0.49.2 build (bb65c2d5) the headless collection loads.
const kittyVcsRev = "b2cb871254fbdac19a085188813c8dfb258b95cd"
function runKittyIdentity(
  attrs: Record<string, unknown>,
  sourcePresent = true,
  unrelatedFirst = false,
  vcsRev = kittyVcsRev,
) {
  return spawnSync(
    process.execPath,
    [
      "-e",
      `
    Object.defineProperty(process, "platform", { value: "linux" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const fs = require("node:fs");
    const child = require("node:child_process");
    const realpath = fs.realpathSync, readFile = fs.readFileSync, stat = fs.statSync, exec = child.execFileSync;
    const store = ${JSON.stringify(kittyStore)}, deriver = ${JSON.stringify(kittyDeriver)}, source = ${JSON.stringify(kittySource)};
    fs.realpathSync = (path, ...args) => path === "/fixture/kitty" ? store + "/bin/kitty" : realpath(path, ...args);
    fs.readFileSync = (path, ...args) => path === store + "/bin/kitty" ? Buffer.from("fixture kitty binary") : readFile(path, ...args);
    fs.statSync = (path, ...args) => path === source ? stat(${JSON.stringify(fixture.root)} + (${sourcePresent} ? "" : "/absent-source")) : stat(path, ...args);
    child.execFileSync = (command, args, options) => {
      if (command === store + "/bin/kitty") return args[0] === "+runpy" ? ${JSON.stringify(vcsRev + "\n")} : "kitty 0.49.2";
      if (command !== "nix") return exec(command, args, options);
      if (args[0] === "path-info") return JSON.stringify({ [store]: { narHash: "sha256-" + "A".repeat(43) + "=", deriver } });
      if (args[0] === "derivation") return JSON.stringify({ version: 4, derivations: {
        ...(${unrelatedFirst} ? { "unrelated.drv": { env: { src: "/nix/store/unrelated-source" } } } : {}),
        [deriver.split("/").at(-1)]: ${JSON.stringify(attrs)}
      } });
      if (args[0] === "hash" && args[1] === "path" && args[2] === source) return "sha256-" + "B".repeat(43) + "=";
      throw new Error("Unexpected Nix operation: " + args.join(" "));
    };
    const { headlessRuntimeIdentity } = await import(${JSON.stringify(fixture.identityHref)});
    const identity = await headlessRuntimeIdentity("kitty", "@termless/kitty", "native");
    process.stdout.write(JSON.stringify(identity));
  `,
    ],
    { encoding: "utf8", env: { ...process.env, KITTY_BINARY: "/fixture/kitty" } },
  )
}

test.each([
  { name: "legacy source", attrs: { env: { src: kittySource } }, succeeds: true },
  { name: "structured source", attrs: { structuredAttrs: { src: kittySource } }, succeeds: true },
  {
    name: "matching declarations",
    attrs: { env: { src: kittySource }, structuredAttrs: { src: kittySource } },
    succeeds: true,
  },
  {
    name: "conflicting declarations",
    attrs: { env: { src: kittySource }, structuredAttrs: { src: "/nix/store/other-source" } },
    succeeds: false,
  },
  {
    name: "malformed structured source",
    attrs: { env: { src: kittySource }, structuredAttrs: { src: 42 } },
    succeeds: false,
  },
  { name: "missing declarations", attrs: {}, succeeds: false },
])("Kitty identity binds $name to the declared source", ({ attrs, succeeds }) => {
  const result = runKittyIdentity(attrs)
  if (succeeds) {
    expect(result.status, result.stderr).toBe(0)
    const identity = JSON.parse(result.stdout)
    expect(identity).toMatchObject({
      engineVersion: "0.49.2",
      loadedBinary: { path: `${kittyStore}/bin/kitty` },
      provenance: {
        sourceCommit: kittyVcsRev,
        toolchain: expect.stringContaining(`source directory ${kittySource} narHash sha256-`),
      },
    })
    expect((identity as { termlessRevision?: string }).termlessRevision).not.toBe(kittyVcsRev)
  } else {
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/source.*(?:derivation|declaration)|(?:derivation|declaration).*source/i)
  }
})

test("Kitty identity refuses a build that records no upstream source commit", () => {
  const result = runKittyIdentity({ env: { src: kittySource } }, true, false, "")
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('records no upstream source commit (KITTY_VCS_REV "")')
})

test("Kitty identity reports the absent declared source without realizing or substituting it", () => {
  const result = runKittyIdentity({ structuredAttrs: { src: kittySource } }, false)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(`Kitty source path is neither an archive file nor a source directory: ${kittySource}`)
  expect(result.stderr).not.toContain("Unexpected Nix operation")
})

test("Kitty identity selects the output's recorded deriver when another derivation is first", () => {
  const result = runKittyIdentity({ env: { src: kittySource } }, true, true)
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    provenance: { toolchain: expect.stringContaining(`source directory ${kittySource} narHash `) },
  })
})

/**
 * @failure bun's file: install of vt100.js/vt220.js/vterm.js lands under node_modules/.bun, so
 *   identity used to throw "no matching registry integrity" and every vterm-family collect died
 *   before a run existed.
 * @level l2
 * @consumer packages/probes/headless-identity.ts file: override arm (28548)
 * @reach fs-walk <fixture-only: lockfile and installed source packages>
 * @testonly none
 */
for (const [name, pkg] of [
  ["vt100", "@termless/vt100"],
  ["vt220", "@termless/vt220"],
  ["vterm", "@termless/vterm"],
] as const) {
  test.each(["file:", "workspace:*"])(`a locally linked ${name}.js engine via %s binds source bytes`, (protocol) => {
    if (protocol === "workspace:*") {
      // Real workspace lock shape from 30871; the installed copy still has independent bytes.
      const lockPath = join(fixture.root, "vendor", "terminfo.dev", "bun.lock")
      writeFileSync(
        lockPath,
        JSON.stringify({
          overrides: { [`${name}.js`]: protocol },
          packages: { [`${name}.js`]: [`${name}.js@workspace:../vterm/packages/${name}`] },
        }),
      )
    }
    const result = runIdentity(name, pkg)
    expect(result.stderr, result.stderr).not.toMatch(/no matching registry integrity/)
    expect(result.status, result.stderr).toBe(0)
    const body = JSON.parse(result.stdout) as { ok: boolean; integrityKind: string; resolvedPath: string }
    expect(body.ok).toBe(true)
    expect(body.integrityKind).toBe("source")
    if (protocol === "workspace:*") {
      // Recognizing workspace provenance must not certify the stale install that exposed this bug.
      const installed = join(fixture.root, body.resolvedPath)
      writeFileSync(installed, `${readFileSync(installed, "utf8")}\n// stale workspace copy\n`)
      const stale = runIdentity(name, pkg)
      expect(stale.status, stale.stderr).not.toBe(0)
      expect(stale.stderr).toMatch(/disagrees with file: workspace source/)
    }
  })
}

/**
 * @failure 13:04Z library run (34537): the vterm and termless checkouts' origins became local paths,
 *   identity recorded "/home/alice/dev/vendor/vterm" as the repository, and exact-identity declarations
 *   silently stopped matching (32 cells to PROBE TODO). A borrowed local origin is unmeasured identity.
 * @level l2
 * @consumer packages/probes/headless-identity.ts sourceIntegrity (34537)
 * @reach fs-walk <fixture-only: vterm checkout origin>
 * @testonly none
 */
test.each([
  { origin: "/home/alice/dev/vendor/vterm", hosted: false },
  { origin: "file:///home/alice/dev/vendor/vterm", hosted: false },
  { origin: "git@github.com:beorn/vterm.git", hosted: true },
  { origin: "https://github.com/beorn/vterm.git", hosted: true },
  // git-clone's scp-like form takes an optional user and an absolute remote path (34557, @cto 4c84d8db).
  { origin: "example.com:org/repo.git", hosted: true },
  { origin: "git@example.com:/srv/repo.git", hosted: true },
  { origin: "ssh://git@example.com/srv/repo.git", hosted: true },
])("a source engine whose checkout origin is $origin is graded only from a hosted origin", ({ origin, hosted }) => {
  const set = spawnSync("git", ["-C", fixture.vterm, "remote", "set-url", "origin", origin], { encoding: "utf8" })
  expect(set.status, set.stderr).toBe(0)
  const result = runIdentity("vt100", "@termless/vt100")
  if (hosted) {
    expect(result.status, result.stderr).toBe(0)
    return
  }
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe("")
  expect(result.stderr).toContain("Engine identity unmeasured")
  expect(result.stderr).toContain(JSON.stringify(origin))
  expect(result.stderr).toContain("34531")
})

/**
 * @failure A name whose bun.lock entry is not a registry tuple must still be refused loudly; the
 *   file: arm must not weaken that check.
 * @level l2
 * @consumer packages/probes/headless-identity.ts registryIntegrity (28548)
 * @reach fs-walk <fixture-only: non-tuple lockfile entry>
 * @testonly registryIntegrity: refuse case imports the helper because identity no longer takes that path for the file: linked engines
 */
test("a package whose bun.lock entry is not a matching registry tuple is still refused", () => {
  const result = runRegistryIntegrity("vt100.js", "0.7.1")
  expect(result.status).not.toBe(0)
  expect(result.stderr).toMatch(/Installed vt100\.js@0\.7\.1 has no matching registry integrity in root bun\.lock/)
})

/**
 * @failure file: identity accepted same name/version with different installed bytes, so a stale
 *   .bun copy could carry workspace provenance (chief ee266575 / review2 821d3bef).
 * @level l2
 * @consumer packages/probes/headless-identity.ts fileLinkIntegrity (28548)
 * @reach fs-walk <fixture-only: independent vt100 install and workspace>
 * @testonly fileLinkIntegrity: mismatch case imports the binder because swapping the live .bun
 *   install would poison sibling identity tests
 */
/**
 * @failure A Nix derivation whose env.src is an unpacked source directory (nixpkgs kitty)
 *   died with EISDIR in kittyIdentity, which read it as a flat archive file; no nixpkgs-built
 *   kitty could ever be identified.
 * @level l2
 * @consumer packages/probes/headless-identity.ts kittySourceProof (lane 5, lead ruling bb23d916)
 * @reach fs-walk <fixture-only: temporary archive file and source directory>
 * @testonly kittySourceProof: the helper is imported because driving the full kittyIdentity
 *   needs a real pinned Nix kitty in the store, which the fixture cannot fabricate
 */
test("kitty source proof: archive file keeps flat sha256, directory yields its NAR hash", () => {
  const tmp = mkdtempSync(join(tmpdir(), "kitty-source-proof-"))
  try {
    const archive = join(tmp, "kitty.tar.xz")
    writeFileSync(archive, "fake archive bytes")
    const tree = join(tmp, "source")
    mkdirSync(join(tree, "src"), { recursive: true })
    writeFileSync(join(tree, "src", "main.c"), "int main(void);\n")
    // nix hash writes its sentry cache under $HOME/.cache/nix; give the children their own
    // home so the run's guard home stays clean (@i/17-test-system/25231).
    const childHome = join(tmp, "home")
    mkdirSync(childHome, { recursive: true })
    const childEnv = { ...process.env, HOME: childHome, XDG_CACHE_HOME: join(childHome, ".cache") }
    const run = (path: string) =>
      spawnSync(
        process.execPath,
        [
          "-e",
          `import { kittySourceProof } from ${JSON.stringify(fixture.identityHref)};
           process.stdout.write(JSON.stringify(kittySourceProof(${JSON.stringify(path)})))`,
        ],
        { encoding: "utf8", env: childEnv },
      )
    const archiveResult = run(archive)
    expect(archiveResult.status, archiveResult.stderr).toBe(0)
    expect(JSON.parse(archiveResult.stdout)).toEqual({
      kind: "archive",
      sha256: createHash("sha256").update("fake archive bytes").digest("hex"),
    })
    const treeResult = run(tree)
    expect(treeResult.status, treeResult.stderr).toBe(0)
    const nar = spawnSync("nix", ["hash", "path", tree], { encoding: "utf8", env: childEnv })
    expect(nar.status, nar.stderr).toBe(0)
    expect(JSON.parse(treeResult.stdout)).toEqual({ kind: "directory", narHash: nar.stdout.trim() })
    const missing = run(join(tmp, "absent"))
    expect(missing.status).not.toBe(0)
    expect(missing.stderr).toMatch(/Kitty source path is neither/)
    const fakeBin = join(tmp, "bin")
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(join(fakeBin, "nix"), "#!/bin/sh\necho sha256-not-a-real-hash\n", { mode: 0o755 })
    const malformed = spawnSync(
      process.execPath,
      [
        "-e",
        `import { kittySourceProof } from ${JSON.stringify(fixture.identityHref)};
         kittySourceProof(${JSON.stringify(tree)})`,
      ],
      { encoding: "utf8", env: { ...childEnv, PATH: `${fakeBin}:${process.env.PATH ?? ""}` } },
    )
    expect(malformed.status).not.toBe(0)
    expect(malformed.stderr).toMatch(/No NAR hash for Kitty source directory/)
  } finally {
    // raw-delete-allow: this test's own mkdtemp scratch root
    rmSync(tmp, { recursive: true, force: true })
  }
})

test("same name and version with different installed bytes is refused", () => {
  const workspace = join(fixture.vterm, "packages", "vt100")
  const tmp = mkdtempSync(join(tmpdir(), "28548-mismatch-"))
  const installed = join(tmp, "installed")
  try {
    cpSync(workspace, installed, { recursive: true })
    const target = join(installed, "src", "index.ts")
    writeFileSync(target, `${readFileSync(target, "utf8")}\n// mismatched-install-bytes\n`)
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `import { fileLinkIntegrity } from ${JSON.stringify(fixture.identityHref)};
         fileLinkIntegrity(
           { path: ${JSON.stringify(target)}, directory: ${JSON.stringify(installed)}, version: "0.7.1" },
           ${JSON.stringify(workspace)},
           "vt100.js",
           ${JSON.stringify(fixture.root)},
         )`,
      ],
      { encoding: "utf8" },
    )
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stderr).toMatch(/disagrees with file: workspace/)
  } finally {
    // raw-delete-allow: standalone component repository whose CI installs without hh's workspace, so removely is unavailable; tmp is this test's own mkdtemp scratch root
    rmSync(tmp, { recursive: true, force: true })
  }
})

/**
 * @failure Identity reads the checkout beside the source tree instead of the one that loaded the
 *   adapter, so a Termless checkout elsewhere is refused or its revision is recorded wrongly.
 * @level l1
 * @consumer packages/probes/headless-identity.ts owning checkout derivation
 * @reach fs-walk <fixture-only: temporary Git checkouts>
 * @testonly none
 */
/**
 * @failure resolvedPath and loadedBinary.path recorded the collecting checkout's absolute path, so
 *   committed headless run files published the build host's folder layout (30568).
 * @level l2
 * @consumer packages/probes/headless-identity.ts recordedPath
 * @reach fs-walk <fixture-only: temporary lockfile, owned Git roots and installed package bytes>
 * @testonly none
 */
test("a run records the engine path inside the workspace, never the collecting host's folders", () => {
  const result = runIdentity("vt100", "@termless/vt100")
  expect(result.status, result.stderr).toBe(0)
  const body = JSON.parse(result.stdout) as { resolvedPath: string }
  expect(body.resolvedPath).toBe("node_modules/.bun/vt100.js@file/node_modules/vt100.js/src/index.ts")
  expect(result.stdout).not.toContain(fixture.root)
})

/**
 * @failure A loaded file outside the workspace's vendor/ and node_modules/ trees and the Nix store
 *   had no publishable name, so it would have recorded the host path (30568). The refusal itself
 *   reaches the run draft through the collector's failure record, so it names the file only.
 * @level l2
 * @consumer packages/probes/headless-identity.ts recordedPath
 * @reach fs-walk <fixture-only: imports the copied identity module>
 * @testonly recordedPath: the fixture's js engines never load a Nix store binary or a file outside
 *   the workspace, so both arms are pinned through the exported helper
 */
test("a Nix store path is recorded as is; a path outside the workspace is refused without its folder", () => {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `import { recordedPath } from ${JSON.stringify(fixture.identityHref)};
       const store = recordedPath("/nix/store/0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-kitty-0.49.2/bin/kitty");
       let refused = "";
       try { recordedPath("/opt/elsewhere/lib/engine.wasm") } catch (error) { refused = String(error) }
       process.stdout.write(JSON.stringify({ store, refused }))`,
    ],
    { encoding: "utf8" },
  )
  expect(result.status, result.stderr).toBe(0)
  const body = JSON.parse(result.stdout) as { store: string; refused: string }
  expect(body.store).toBe("/nix/store/0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-kitty-0.49.2/bin/kitty")
  expect(body.refused).toMatch(/outside the workspace's vendor\/ and node_modules\/ trees and the Nix store/)
  expect(body.refused).toContain("Cannot record engine.wasm ")
  expect(body.refused).not.toContain("/opt/elsewhere")
})

// #41684: vt100.js, vt220.js and vterm.js import ../../../shared/*.ts, outside their package trees.
function sourceIntegrity(name: string, pkg: string) {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `import { headlessRuntimeIdentity } from ${JSON.stringify(fixture.identityHref)};
       const id = await headlessRuntimeIdentity(${JSON.stringify(name)}, ${JSON.stringify(pkg)}, "js");
       process.stdout.write(JSON.stringify(id.integrity))`,
    ],
    { encoding: "utf8" },
  )
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as Record<string, unknown>
}

function commitShared(content: string) {
  mkdirSync(join(fixture.vterm, "shared"), { recursive: true })
  writeFileSync(join(fixture.vterm, "shared", "tab-stops.ts"), content)
  for (const args of [
    ["add", "shared"],
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "shared"],
  ]) {
    const result = spawnSync("git", ["-C", fixture.vterm, ...args], { encoding: "utf8" })
    if (result.status !== 0) throw new Error(`fixture git ${args.join(" ")}: ${result.stderr}`)
  }
}

test("a change under the engine repository's shared/ changes the source identity (#41684)", () => {
  const before = sourceIntegrity("vt100", "@termless/vt100")
  commitShared("export const stops = [8]\n")
  const withShared = sourceIntegrity("vt100", "@termless/vt100")
  commitShared("export const stops = [4]\n")
  const changed = sourceIntegrity("vt100", "@termless/vt100")
  // The package tree is the same in all three; only shared/ moved.
  expect(withShared.treeOid).toBe(before.treeOid)
  expect(changed.treeOid).toBe(before.treeOid)
  expect(before.sharedTreeOid).toBeNull()
  expect(withShared.sharedTreeOid).toMatch(/^[0-9a-f]{40}$/)
  expect(changed.sharedTreeOid).toMatch(/^[0-9a-f]{40}$/)
  expect(changed.sharedTreeOid).not.toBe(withShared.sharedTreeOid)
})

test("an uncommitted edit under shared/ makes the source tree unclean (#41684)", () => {
  commitShared("export const stops = [8]\n")
  expect(sourceIntegrity("vt100", "@termless/vt100").cleanTree).toBe(true)
  writeFileSync(join(fixture.vterm, "shared", "tab-stops.ts"), "export const stops = [2]\n")
  expect(sourceIntegrity("vt100", "@termless/vt100").cleanTree).toBe(false)
})

test("a Termless checkout outside the sibling path is used, and its own revision is recorded", () => {
  const elsewhere = join("elsewhere", "termless")
  fixture = identityFixture({ termlessSubdir: elsewhere })
  const result = runIdentity("vt100", "@termless/vt100")
  expect(result.status, result.stderr).toBe(0)
  const body = JSON.parse(result.stdout) as { ok: boolean; revision: string }
  const revision = spawnSync("git", ["-C", join(fixture.root, elsewhere), "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim()
  expect(body.ok).toBe(true)
  expect(body.revision).toBe(revision)
})

// Adapter identity remains required after the delivery comparer is retired. These
// cases exercise its real Git/package boundary, without a delivery eligibility verdict.
test.each([
  ["match", undefined],
  ["undeclared", "adapter source identity undeclared"],
  ["unadvertised", "adapter source identity undeclared"],
  ["adapter", "adapter source declaration stale"],
  ["entry", "adapter source identity undeclared"],
  ["missing-entry", "does not bind the imported entry"],
  ["outside", "outside its imported checkout"],
  ["dist", "adapter source verification failed"],
] as const)("adapter source identity %s preserves the imported-byte contract", (mode, error) => {
  const run = spawnSync(
    process.execPath,
    [
      "-e",
      `
    import { execFileSync } from "node:child_process";
    import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
    import { join, relative } from "node:path";
    const {headlessRuntimeIdentity, readAdapterSources, verifyAdapterSources} = await import(${JSON.stringify(fixture.identityHref)});
    const root=${JSON.stringify(fixture.root)}, adapterRoot=${JSON.stringify(fixture.termless)}, mode=${JSON.stringify(mode)};
    const git=(...args)=>execFileSync("git",["-C",adapterRoot,...args],{encoding:"utf8"}).trim();
    const entry=join(adapterRoot,"packages/vt100/src/index.ts");
    const sources=[{path:relative(adapterRoot,entry),blobOid:git("hash-object",entry)}];
    const identity=await headlessRuntimeIdentity("vt100","@termless/vt100","js");
    const runtime={identity,adapterPath:entry,adapterPackage:"@termless/vt100",adapterType:"js"};
    if(mode==="adapter")writeFileSync(entry,readFileSync(entry,"utf8")+"\\n// changed imported bytes\\n");
    if(mode==="entry")sources.length=0;
    if(mode==="missing-entry")sources.splice(0,1,{path:"packages/vt100/package.json",blobOid:git("hash-object",join(adapterRoot,"packages/vt100/package.json"))});
    if(mode==="outside")sources.push({path:"../vterm/packages/vt100/src/index.ts",blobOid:"1".repeat(40)});
    if(mode==="dist"){const pkg=join(root,"dist-only");mkdirSync(pkg);writeFileSync(join(pkg,"package.json"),JSON.stringify({name:"@termless/vt100"}));writeFileSync(join(pkg,"index.js"),"export {}\\n");runtime.adapterPath=join(pkg,"index.js");}
    const adapter={capabilities:{extensions:new Set(mode==="unadvertised"?[]:["adapter-sources"])},getAdapterSources:()=>sources};
    try {
      identity.adapterSources=mode==="undeclared"?undefined:readAdapterSources("unit-adapter",adapter);
      verifyAdapterSources("unit-adapter",runtime);
      process.stdout.write(JSON.stringify({sources:identity.adapterSources,engineVersion:identity.engineVersion}));
    }catch(e){process.stdout.write(JSON.stringify({error:e.message,engineVersion:identity.engineVersion}));}
  `,
    ],
    { encoding: "utf8" },
  )
  expect(run.status, run.stderr).toBe(0)
  const body = JSON.parse(run.stdout) as {
    engineVersion: string
    error?: string
    sources?: readonly { path: string; blobOid: string }[]
  }
  expect(body.engineVersion).toBe("0.7.1")
  if (error) expect(body.error).toContain(error)
  else {
    expect(body.error).toBeUndefined()
    expect(body.sources).toEqual([
      { path: "packages/vt100/src/index.ts", blobOid: expect.stringMatching(/^[a-f0-9]{40}$/) },
    ])
  }
})

// The retired expected-SHA check must not take native custody with it. Existing
// comparer tests never called sidecarIdentity, so mutate each independently checked
// receipt fact at the public loader boundary. The cache entry models an already
// loaded adapter; this test measures file identity and does not execute an engine.
test.each([
  ["match", undefined],
  ["sha", "receipt missing or does not match loaded binary"],
  ["tree", "receipt source tree differs"],
  ["lock", "receipt lock differs"],
  ["ghostty-legacy", undefined],
  ["ghostty-pinned", undefined],
  ["ghostty-pinned-lock", "receipt lock differs"],
  ["ghostty-pinned-malformed", "receipt missing or does not match loaded binary"],
] as const)("native artifact receipt %s is checked independently of delivery metadata", (mode, error) => {
  // 33579: every refusal names the one command that rebuilds this adapter's addon and writes its receipt.
  const ghostty = mode.startsWith("ghostty-")
  const name = ghostty ? "ghostty-native" : "vt100"
  const rebuild = ghostty
    ? "rebuild it from the Termless root: bash packages/ghostty-native/build/build.sh"
    : "rebuild it from the Termless root: nix shell .#native-tools --command bun run --cwd packages/vt100 build:native"
  const run = spawnSync(
    process.execPath,
    [
      "-e",
      `
    import {execFileSync} from "node:child_process";
    import {createHash} from "node:crypto";
    import {writeFileSync,readFileSync,mkdirSync,symlinkSync} from "node:fs";
    import {join} from "node:path";
    const adapterRoot=${JSON.stringify(fixture.termless)}, mode=${JSON.stringify(mode)}, name=${JSON.stringify(name)};
    const pkg="@termless/"+name, packagePath="packages/"+name;
    const git=(...args)=>execFileSync("git",["-C",adapterRoot,...args],{encoding:"utf8"}).trim();
    const directory=join(adapterRoot,packagePath),native=join(directory,"native");
    mkdirSync(native,{recursive:true});
    const pinned=mode.startsWith("ghostty-pinned");
    let lock=join(native,"Cargo.lock");
    if(name==="ghostty-native"){
      mkdirSync(join(directory,"src"));
      writeFileSync(join(directory,"package.json"),JSON.stringify({name:pkg,version:"0.1.0",main:"src/index.ts"}));
      writeFileSync(join(directory,"src/index.ts"),"export {}\\n");
      symlinkSync(directory,join(${JSON.stringify(fixture.root)},"node_modules","@termless",name),"dir");
      mkdirSync(join(native,".ghostty-src"));
      writeFileSync(join(native,".ghostty-src/flake.lock"),"legacy lock bytes\\n");
      if(pinned)mkdirSync(join(native,".ghostty-source"));
      lock=join(native,pinned?".ghostty-source/flake.lock":".ghostty-src/flake.lock");
    }
    writeFileSync(lock,"native lock bytes\\n");
    writeFileSync(join(native,"fixture"),"native source bytes\\n");
    writeFileSync(join(directory,".gitignore"),"identity.node*\\nnative/.ghostty-src/\\nnative/.ghostty-source/\\n");
    git("add",packagePath);git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-qm","native identity inputs");
    const addon=join(directory,"identity.node");writeFileSync(addon,"loaded native identity fixture bytes");
    const hash=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
    const digest=hash(addon);
    const receipt={sha256:digest,engineVersion:"fixture-native",sourceCommit:git("rev-parse","HEAD"),buildHash:"fixture-build",toolchain:"fixture-toolchain",lockSha256:hash(lock),nativeTreeOid:git("rev-parse","HEAD:"+packagePath+"/native")};
    if(pinned)receipt.sourceNarHash="sha256-"+"A".repeat(43)+"=";
    if(mode==="ghostty-pinned-malformed")receipt.sourceNarHash="not-a-nar-hash";
    if(mode==="sha")receipt.sha256="0".repeat(64);
    if(mode==="tree")receipt.nativeTreeOid="0".repeat(40);
    if(mode==="lock"||mode==="ghostty-pinned-lock")receipt.lockSha256="0".repeat(64);
    writeFileSync(addon+".receipt.json",JSON.stringify(receipt));
    require.cache[addon]={id:addon,filename:addon,loaded:true,exports:{}};
    const {headlessRuntimeIdentity}=await import(${JSON.stringify(fixture.identityHref)});
    try{const identity=await headlessRuntimeIdentity(name,pkg,"native");process.stdout.write(JSON.stringify({identity,digest}));}
    catch(e){process.stdout.write(JSON.stringify({error:e.message}));}
  `,
    ],
    { encoding: "utf8" },
  )
  expect(run.status, run.stderr).toBe(0)
  const body = JSON.parse(run.stdout) as { error?: string; identity?: unknown; digest: string }
  if (error) {
    expect(body.error).toContain(error)
    expect(body.error).toContain(rebuild)
  } else {
    expect(body.error).toBeUndefined()
    expect(body.identity).toMatchObject({
      kind: "native",
      engineVersion: "fixture-native",
      loadedBinary: { sha256: body.digest },
      provenance: { sha256: body.digest },
    })
  }
})

// 33579: ghostty-native has no build:native script; its build.sh builds the addon and writes the receipt.
test("the native rebuild command names each adapter's own receipt-writing build", async () => {
  const { nativeRebuildCommand } = await import("./headless-identity.ts")
  expect(nativeRebuildCommand("packages/alacritty")).toBe(
    "nix shell .#native-tools --command bun run --cwd packages/alacritty build:native",
  )
  expect(nativeRebuildCommand("packages/ghostty-native")).toBe("bash packages/ghostty-native/build/build.sh")
})

// #43043: a seat's run must record the engine it loaded, never a guess.
function identityWith(env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    [
      "-e",
      `import { headlessRuntimeIdentity } from ${JSON.stringify(fixture.identityHref)};
       const id = await headlessRuntimeIdentity("vt100", "@termless/vt100", "js");
       process.stdout.write(JSON.stringify({ kind: id.integrity.kind, repository: id.integrity.repository }))`,
    ],
    { encoding: "utf8", env: { ...process.env, ...env } },
  )
}

// A registry tuple for vt100.js and no file: override, as Terminfo's own lock has for a source-sibling engine.
function lockVt100AsRegistry() {
  const lock = { packages: { "vt100.js": ["vt100.js@0.7.1", "", {}, "sha512-AAAA"] }, overrides: {} }
  writeFileSync(join(fixture.root, "vendor", "terminfo.dev", "bun.lock"), JSON.stringify(lock))
}

function linkAdapterEngine(target: string) {
  const link = join(fixture.termless, "packages", "vt100", "node_modules", "vt100.js")
  rmSync(link, { force: true })
  symlinkSync(target, link, "dir")
  // The fixture commits the adapter link, so the relink is committed too: the adapter checkout stays clean.
  const commit = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "relink"]
  for (const args of [["add", "-A", "packages"], commit]) {
    const result = spawnSync("git", ["-C", fixture.termless, ...args], { encoding: "utf8" })
    if (result.status !== 0) throw new Error(`relink git ${args.join(" ")}: ${result.stderr}`)
  }
}

test("a seat's git config that rewrites the origin URL leaves the recorded repository as configured", () => {
  // A host's GIT_CONFIG_GLOBAL can rewrite GitHub URLs to a refusing scheme; `remote get-url` applies it.
  const config = join(fixture.root, "seat-gitconfig")
  writeFileSync(config, '[url "github-refused-use-yrd-or-hallo-app://"]\n\tinsteadOf = https://example.invalid/\n')
  const result = identityWith({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" })
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ kind: "source", repository: "https://example.invalid/vterm.git" })
})

test("an owned vterm checkout reached through a link is the source identity, never a registry tuple", () => {
  lockVt100AsRegistry()
  const real = join(fixture.root, "vendor", "real-vterm")
  renameSync(fixture.vterm, real)
  symlinkSync(real, fixture.vterm, "dir")
  linkAdapterEngine(join(fixture.vterm, "packages", "vt100"))
  const result = identityWith()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).kind).toBe("source")
})

test("an engine loaded from outside node_modules and the owned checkouts is refused, not called a registry install", () => {
  lockVt100AsRegistry()
  const elsewhere = join(fixture.root, "vendor", "elsewhere", "vt100")
  cpSync(join(fixture.vterm, "packages", "vt100"), elsewhere, { recursive: true })
  linkAdapterEngine(elsewhere)
  const result = identityWith()
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe("")
  expect(result.stderr).toContain("neither a registry install")
})
