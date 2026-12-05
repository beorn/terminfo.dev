/**
 * @failure A website config cannot load, labels the wrong source, drops sidebar metadata, or deployment accepts stale live identity.
 * @level l1 — real Git producer and actual deployment shell against isolated HTTP responses.
 * @consumer docs/.vitepress/config.ts metadata and .github/workflows/deploy.yml live readback.
 * @reach fs-walk vendor/terminfo.dev/content/probes-apps/** vendor/terminfo.dev/content/probes-libs/** vendor/terminfo.dev/content/probes-mux/**
 * @testonly none
 */

import { execFile, execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { buildStamp, createBuildMetadata } from "./build-metadata.ts"
import { CONTENT_DIR } from "../packages/admin/corpus-placement.ts"

let repo: string

function git(...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim()
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "terminfo-build-"))
  git("init", "-q")
  writeFileSync(join(repo, "index.md"), "# site\n")
  git("add", "index.md")
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "site source")
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe("website build identity", () => {
  it("keeps corpus defaults rooted at the original component content directory", () => {
    const originalContentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "content")
    expect(CONTENT_DIR).toBe(originalContentDir)
  })

  it("loads the actual VitePress configuration through its production config bundler", async () => {
    // Direct Bun imports do not exercise Vite's config bundle: importing an executable script
    // through the corpus reader broke the live site while those direct-import tests passed.
    const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
    const started = performance.now()
    // #34731: a parallel run failed here with a bare "Command failed"; name how the child ended so the next
    // failure says whether it was the 300 s bound, a signal (an OOM kill), or the config itself.
    const { stdout } = await promisify(execFile)(
      "bun",
      [
        "-e",
        'import { resolveConfig } from "vitepress"; const config = await resolveConfig("./docs", "build"); console.log(JSON.stringify({ root: config.root }));',
      ],
      // Hang protection only, never a performance budget: resolving the config loads the whole catalog,
      // measured at 11-19 s on CI (30632) and 52-90 s successes on a loaded shared host (load 25-59,
      // 2026-11-18, 34904), where 60 s misfired, and 183 s at load 60 after herdr placement (#38850).
      // Matches the 300 s loadFullProbes hang-protection bound in build-metadata.slow.test.ts (#34112).
      { cwd: siteRoot, env: { ...process.env, NODE_ENV: "test" }, timeout: 300_000 },
    ).catch((error: unknown) => {
      const ended = error as { code?: unknown; signal?: unknown; killed?: unknown; stderr?: unknown }
      const stderr = typeof ended.stderr === "string" ? ended.stderr.trim().slice(-2000) : "(no stderr)"
      throw new Error(
        `VitePress config child failed after ${Math.round(performance.now() - started)} ms: exit code ${String(ended.code)}, ` +
          `signal ${String(ended.signal)}, killed ${String(ended.killed)}; stderr tail:\n${stderr}`,
        { cause: error },
      )
    })
    expect(JSON.parse(stdout)).toEqual({ root: join(siteRoot, "docs") })
  }, 305_000)

  it("accepts only the exact validated clean CI build from the deployed HTTP endpoint", async () => {
    const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
    const workflow = readFileSync(join(siteRoot, ".github/workflows/deploy.yml"), "utf8")
    const block = workflow.match(
      /      - name: Verify live build identity\n        shell: bash\n        run: \|\n([\s\S]*?)(?=\n      - |$)/,
    )?.[1]
    expect(block, "deployment must verify the actual live build after Wrangler").toBeDefined()
    const sha = git("rev-parse", "HEAD")
    const metadata = {
      sourceCommit: sha,
      dirty: false,
      context: "github",
      builtAt: "2026-10-02T12:00:00.000Z",
      githubRun: { id: "42", attempt: 2 },
    }
    const dist = join(repo, "docs/.vitepress/dist")
    mkdirSync(dist, { recursive: true })
    let response = JSON.stringify(metadata)
    let status = 200
    // A retry case serves `first` to the first read only, as Pages does before the production switch (#37315).
    let first: { status: number; body: string } | undefined
    let reads = 0
    const server = createServer((_request, reply) => {
      const served = first && reads === 0 ? first : { status, body: response }
      reads += 1
      reply.writeHead(served.status, { "content-type": "application/json" })
      reply.end(served.body)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("HTTP fixture has no TCP address")
      const shell = block!
        .replace(/^          /gm, "")
        .replace("https://terminfo.dev/build.json", `http://127.0.0.1:${address.port}/build.json`)
        .replace(/^tries=18$/m, "tries=2")
        .replace(/^interval=10$/m, "interval=0")
      expect(shell, "the fixture shrinks the retry window").toContain("tries=2\ninterval=0")
      const cases = [
        ["matching", metadata, 200, "Verified live build identity", false],
        ["rerun", metadata, 200, "Verified live build identity", false],
        ["commit", { ...metadata, sourceCommit: "0".repeat(40) }, 200, "differs from validated archive", false],
        ["run", { ...metadata, githubRun: { id: "43", attempt: 2 } }, 200, "differs from validated archive", false],
        ["attempt", { ...metadata, githubRun: { id: "42", attempt: 3 } }, 200, "differs from validated archive", false],
        [
          "timestamp",
          { ...metadata, builtAt: "2026-10-01T12:00:00.000Z" },
          200,
          "differs from validated archive",
          false,
        ],
        ["dirty", { ...metadata, dirty: true }, 200, "not this clean GitHub build", true],
        ["context", { ...metadata, context: "local" }, 200, "not this clean GitHub build", true],
        ["malformed", "{", 200, "Cannot verify live build identity", false],
        ["HTTP404", metadata, 404, "last HTTP 404, body sha256", false],
        ["late switch", metadata, 200, "try 1/2: HTTP 404, not matched", false],
        ["previous build", metadata, 200, "try 1/2: HTTP 200, not matched: live build identity differs", false],
      ] as const
      const firstReads: Record<string, { status: number; body: string }> = {
        "late switch": { status: 404, body: "not found" },
        "previous build": { status: 200, body: JSON.stringify({ ...metadata, sourceCommit: "1".repeat(40) }) },
      }
      for (const [name, value, code, diagnostic, invalidArchive] of cases) {
        response = typeof value === "string" ? value : JSON.stringify(value)
        status = code
        first = firstReads[name]
        reads = 0
        writeFileSync(join(dist, "build.json"), JSON.stringify(invalidArchive ? value : metadata))
        let exitCode = 0
        let output = ""
        try {
          const result = await promisify(execFile)("bash", ["-c", shell], {
            cwd: repo,
            env: {
              ...process.env,
              GITHUB_SHA: sha,
              GITHUB_RUN_ID: "42",
              GITHUB_RUN_ATTEMPT: name === "rerun" ? "3" : "2",
            },
            timeout: 5_000,
          })
          output = result.stdout + result.stderr
        } catch (error) {
          const failure = error as Error & { code: number; stdout: string; stderr: string }
          exitCode = failure.code
          output = failure.stdout + failure.stderr
        }
        const passes = ["matching", "rerun", "late switch", "previous build"].includes(name)
        if (passes) expect(exitCode, name).toBe(0)
        else expect(exitCode, name).not.toBe(0)
        expect(output, name).toContain(diagnostic)
        if (passes) expect(output, name).toContain("Verified live build identity")
        if (name === "HTTP404") expect(output, name).toContain(`expected sourceCommit ${sha}`)
        if (name === "late switch" || name === "previous build") expect(reads, name).toBe(2)
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  it("binds one clean GitHub build to the owning source commit and run", () => {
    const sha = git("rev-parse", "HEAD")
    const result = createBuildMetadata(
      repo,
      {
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: repo,
        GITHUB_SHA: sha,
        GITHUB_RUN_ID: "36453006753",
        GITHUB_RUN_ATTEMPT: "1",
      },
      new Date("2026-09-28T20:00:00.000Z"),
    )
    expect(result).toEqual({
      sourceCommit: sha,
      codeGitlink: null,
      dirty: false,
      context: "github",
      builtAt: "2026-09-28T20:00:00.000Z",
      githubRun: { id: "36453006753", attempt: 1 },
    })
    expect(buildStamp(result)).toContain("GitHub run 36453006753/1")
  })

  it("records the CODE gitlink the caller built for, and refuses a malformed one", () => {
    const pin = "a".repeat(40)
    expect(createBuildMetadata(repo, { TERMINFO_SITE_CODE_GITLINK: pin }).codeGitlink).toBe(pin)
    // Absent means "not a landing build" — CI and a bare developer checkout — and is recorded as null, not guessed.
    expect(createBuildMetadata(repo, {}).codeGitlink).toBeNull()
    expect(() => createBuildMetadata(repo, { TERMINFO_SITE_CODE_GITLINK: "not-a-sha" })).toThrow(
      /Invalid TERMINFO_SITE_CODE_GITLINK/,
    )
  })

  it("refuses a mismatched CI commit and marks dirty local builds", () => {
    const sha = git("rev-parse", "HEAD")
    expect(() =>
      createBuildMetadata(repo, {
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: repo,
        GITHUB_SHA: sha,
        GITHUB_RUN_ID: "1",
      }),
    ).toThrow(/GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT/)
    expect(() =>
      createBuildMetadata(repo, {
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: repo,
        GITHUB_SHA: "0".repeat(40),
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
      }),
    ).toThrow(/differs from terminfo.dev HEAD/)
    writeFileSync(join(repo, "index.md"), "# changed\n")
    const local = createBuildMetadata(repo, {})
    expect(local.context).toBe("local")
    expect(local.codeGitlink).toBeNull()
    expect(local.dirty).toBe(true)
    expect(buildStamp(local)).toContain("local changes")
  })
})

describe("website sidebar metadata", () => {
  const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..")

  it("follows catalog order in navigation and sidebar", () => {
    // Changing the real catalog's order must reach the consumers, rather than matching a copied list.
    // This child loads only the config and the catalogs it reads; the home/features page computations
    // need the whole probe corpus and live in build-metadata.slow.test.ts (#34112).
    const script = `
      import * as fs from "node:fs";
      import { mock } from "bun:test";
      const read = fs.readFileSync;
      const catalog = JSON.parse(read("./content/categories.json", "utf8"));
      const expected = Object.keys(catalog).filter(id => !id.startsWith("$")).reverse();
      expected.forEach((id, order) => { catalog[id].order = order; });
      mock.module("node:fs", () => ({
        ...fs,
        readFileSync: (path, ...args) => String(path).endsWith("/content/categories.json")
          ? JSON.stringify(catalog) : read(path, ...args),
      }));
      // The config exports an async factory since 681334ab6 (asynchronous execution declarations); VitePress calls it.
      const { default: loadConfig } = await import("./docs/.vitepress/config.ts");
      const config = await loadConfig();
      const categoryId = item => item.link.slice(1);
      const nav = config.themeConfig.nav.find(item => item.text === "Features").items
        .filter(item => item.link && Object.hasOwn(catalog, categoryId(item))).map(categoryId);
      const sidebar = config.themeConfig.sidebar.find(item => item.text === "Categories").items.map(categoryId);
      console.log(JSON.stringify({ expected, nav, sidebar }));
    `
    // #34112: config-only child measured 0.65 s on 2026-11-23 (the whole-corpus child was 75 s here).
    // The 30 s bound is hang protection, not the expected runtime.
    const observed = JSON.parse(
      execFileSync(process.execPath, ["-e", script], {
        cwd: siteRoot,
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ) as { expected: string[]; nav: string[]; sidebar: string[] }
    expect(observed).toEqual({
      expected: observed.expected,
      nav: observed.expected,
      sidebar: observed.expected,
    })
  }, 35_000)

  it.each([
    ["features", "features.json"],
    ["terminals", 'entry "ghostty" is missing a non-empty "label"'],
  ])("rejects malformed %s metadata during config evaluation", (kind, expected) => {
    const script = `
      import * as fs from "node:fs";
      import { mock } from "bun:test";
      const read = fs.readFileSync;
      mock.module("node:fs", () => ({
        ...fs,
        readFileSync: (path, ...args) => {
          const value = read(path, ...args);
          if (${JSON.stringify(kind)} === "features" && String(path).endsWith("/content/features.json")) return "{";
          if (${JSON.stringify(kind)} === "terminals" && String(path).endsWith("/content/terminals.json")) {
            const data = JSON.parse(String(value));
            delete data.ghostty.label;
            return JSON.stringify(data);
          }
          return value;
        },
      }));
      try {
        await import("./docs/.vitepress/config.ts");
        throw new Error("config accepted malformed metadata");
      } catch (error) {
        if (!String(error.message).includes(${JSON.stringify(expected)})) throw error;
        console.log(error.message);
      }
    `
    expect(
      execFileSync(process.execPath, ["-e", script], { cwd: siteRoot, encoding: "utf8", timeout: 10_000 }),
    ).toContain(expected)
  })
})
