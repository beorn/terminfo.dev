/**
 * @failure The preview 404s or 500s every clean URL the site links to (`cleanUrls: true`), so the operator's click on a baseline chip lands on a broken page (30757).
 * @level l2
 * @consumer The `terminfo-site` resident's `landed-serve`, and every preview link the operator clicks.
 * @reach fs-walk <fixture-only: mkdtempSync out roots and the staging/dist.previous trees each case creates there>
 * @testonly none
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import {
  buildLanding,
  countContentFiles,
  createPreviewHandler,
  createSiteRebuilder,
  fillLandingContent,
  giveReleaseItsOwnGitdir,
  landingRevision,
  LANDING_CONTENT_RULE,
  readReleaseContentRecord,
  readServedStamp,
  rebuildForRun,
  rebuildReason,
  RELEASE_CONTENT_RECORD,
  RELEASE_GITDIR_RULE,
  releaseDiffFromPin,
  resolveServedPath,
  siteBuildArgs,
  writeReleaseContentRecord,
} from "./landed-serve.ts"
import { runResultsKey } from "../docs/data/working-runs.ts"

let dist: string

function page(relativePath: string, body: string): void {
  const target = join(dist, relativePath)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, body)
}

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "landed-serve-"))
  page("index.html", "home-page")
  page("404.html", "not-found-page")
  page("features.html", "features-page")
  page("baseline/core.html", "core-page")
  // A clean page and a same-named directory coexist (VitePress makes `cursor.html` beside `cursor/`).
  page("cursor.html", "cursor-page")
  page("cursor/sub.html", "cursor-sub-page")
  // A directory with no index at all is the shape that used to answer 500.
  mkdirSync(join(dist, "folderonly"), { recursive: true })
})

afterEach(() => {
  vi.unstubAllEnvs()
  // raw-delete-allow: standalone component repository whose CI installs without hh's workspace, so removely is unavailable; dist is this test's own mkdtemp scratch root
  rmSync(dist, { recursive: true, force: true })
})

// 29595: injected runBuild fixtures bypass the real child process and miss its task declaration.
// Both launch paths must expose the existing guard's identity and ceiling to the host observer.
it.each(["code", "run"] as const)(
  "declares the %s build as its own bounded task",
  async (reason) => {
    const bin = join(dist, "bin")
    const landing = join(dist, "landing")
    const trace = join(dist, "build-argv.json")
    mkdirSync(bin)
    mkdirSync(landing)
    writeFileSync(
      join(bin, "bun"),
      `#!${process.execPath}\nawait Bun.write(process.env.BUILD_ARGV_TRACE, JSON.stringify(process.argv.slice(2))); process.exit(17);\n`,
      { mode: 0o755 },
    )
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`)
    vi.stubEnv("TERMINFO_SITE_LANDING_ROOT", landing)
    vi.stubEnv("TERMINFO_SITE_OUT_DIR", dist)
    vi.stubEnv("BUILD_ARGV_TRACE", trace)
    if (reason === "code") {
      const child = spawnSync(process.execPath, [fileURLToPath(new URL("./landed-serve.ts", import.meta.url))], {
        env: process.env,
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(child.error).toBeUndefined()
      expect(child.status).toBe(1)
      expect(child.stderr).toContain("site build failed (exit 17)")
    } else {
      mkdirSync(join(dist, "dist"))
      writeFileSync(
        join(dist, "dist", "build.json"),
        JSON.stringify({ sourceCommit: "code", workingRun: { id: "old" } }),
      )
      const report = vi.spyOn(console, "error").mockImplementation(() => {})
      const progress = vi.spyOn(console, "log").mockImplementation(() => {})
      try {
        expect(await rebuildForRun({ outRoot: dist, target: "code", runId: "new" })).toBe(false)
        expect(report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("site build exit 17"))
        expect(progress).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("hourly run new"))
        expect(readServedStamp(join(dist, "dist")).workingRunId).toBe("old")
      } finally {
        progress.mockRestore()
        report.mockRestore()
      }
    }
    expect(JSON.parse(readFileSync(trace, "utf8"))).toEqual([
      join(landing, "tools", "gate-task-guard.ts"),
      "--task",
      "terminfo-site-build",
      "--max-rss-mib",
      "16384",
      "--",
      "bun",
      "run",
      "build",
    ])
  },
  20_000,
)

// 33965: the site build outgrew a 16384 MiB host ceiling hardcoded here while its own guard read the declared env.
it("gives the host the build's declared ceiling, 16384 MiB by default", () => {
  const ceiling = (env: NodeJS.ProcessEnv) => {
    const args = siteBuildArgs({ TERMINFO_SITE_LANDING_ROOT: "/landing", ...env })
    return args[args.indexOf("--max-rss-mib") + 1]
  }
  expect(ceiling({})).toBe("16384")
  expect(ceiling({ TERMINFO_SITE_PEAK_CEILING_BYTES: String(20 * 1024 ** 3) })).toBe("20480")
  expect(() => ceiling({ TERMINFO_SITE_PEAK_CEILING_BYTES: "-1" })).toThrow("TERMINFO_SITE_PEAK_CEILING_BYTES")
})

// @failure A damaged hourly summary prevents the actual preview owner starting again (#33944 C8).
// @level l3 @consumer real landed-serve bootstrap, strict run reader and HTTP listener.
// Helper routing/rebuild tests and the build-failure subprocess cannot witness successful owner lifetimes.
it("starts the real owner twice on the same malformed hourly summary and keeps serving", async () => {
  const ownerPath = fileURLToPath(new URL("./landed-serve.ts", import.meta.url))
  const sourceRoot = fileURLToPath(new URL("../", import.meta.url))
  const target = execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  const out = join(dist, "owner-out")
  const served = join(out, "dist")
  const runs = join(dist, "owner-runs")
  const oldRun = "2026-11-02T20-34-05-309Z-75c7a72a53da"
  const badRun = "2026-11-02T21-34-03-594Z-2d0bc819ffc1"
  const badSummary = join(runs, badRun, "summary.json")
  const stamp = { sourceCommit: target, workingRun: { id: oldRun } }
  mkdirSync(served, { recursive: true })
  mkdirSync(join(runs, oldRun), { recursive: true })
  mkdirSync(join(runs, badRun), { recursive: true })
  writeFileSync(join(served, "build.json"), JSON.stringify(stamp))
  writeFileSync(join(served, "index.html"), "owned-preview-survives-damaged-summary")
  writeFileSync(join(served, "404.html"), "owned-not-found")
  writeFileSync(join(runs, oldRun, "summary.json"), JSON.stringify({ complete: true }))
  writeFileSync(join(runs, oldRun, "cells.json"), "{}")
  writeFileSync(badSummary, `${JSON.stringify({ complete: true })}${"\u0000".repeat(32)}`)
  const retained = [
    join(served, "build.json"),
    join(served, "index.html"),
    join(runs, oldRun, "summary.json"),
    join(runs, oldRun, "cells.json"),
    badSummary,
  ].map((path) => ({ path, bytes: readFileSync(path) }))

  // The owner is actual Bun; only an unexpected external site build hits the existing fake-bun boundary.
  const bin = join(dist, "owner-bin")
  const trace = join(dist, "unexpected-owner-build.json")
  mkdirSync(bin)
  writeFileSync(
    join(bin, "bun"),
    `#!${process.execPath}\nawait Bun.write(process.env.BUILD_ARGV_TRACE, JSON.stringify(process.argv.slice(2))); process.exit(17);\n`,
    { mode: 0o755 },
  )
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("port reservation") })
  const port = portProbe.port
  await portProbe.stop(true)
  const owners = new Set<number>()
  for (let lifetime = 0; lifetime < 2; lifetime++) {
    let stdout = ""
    let stderr = ""
    let spawnError: Error | undefined
    const child = spawn(process.execPath, [ownerPath], {
      cwd: sourceRoot,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TERMINFO_SITE_HOST: "127.0.0.1",
        TERMINFO_SITE_PORT: String(port),
        TERMINFO_SITE_OUT_DIR: out,
        TERMINFO_SITE_WORKING_RUNS_DIR: runs,
        BUILD_ARGV_TRACE: trace,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const closed = new Promise<void>((resolveClose) => child.once("close", () => resolveClose()))
    child.once("error", (error) => {
      spawnError = error
    })
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
    })
    try {
      await vi.waitFor(
        () => {
          if (spawnError) throw spawnError
          expect(child.exitCode, `${stdout}\n${stderr}`).toBeNull()
          expect(child.signalCode, `${stdout}\n${stderr}`).toBeNull()
          expect(stderr).toContain(badSummary)
          expect(stderr).toContain("invalid JSON")
        },
        { timeout: 30_000, interval: 25 },
      )
      // The listener binds before the scan: request only AFTER this lifetime's named error was observed.
      const response = await fetch(`http://127.0.0.1:${port}/`)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("owned-preview-survives-damaged-summary")
      const build = await fetch(`http://127.0.0.1:${port}/build.json`)
      expect(build.status).toBe(200)
      expect(await build.json()).toEqual(stamp)
      expect(child.pid).toBeTypeOf("number")
      expect(owners.has(child.pid!)).toBe(false)
      owners.add(child.pid!)
      expect(existsSync(trace), `${stdout}\n${stderr}`).toBe(false)
      for (const file of retained) expect(readFileSync(file.path)).toEqual(file.bytes)
    } finally {
      // 'close' follows process exit AND stdio closure; do not reopen or remove its files before it settles.
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM")
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      }, 5_000)
      try {
        await closed
      } finally {
        clearTimeout(force)
      }
    }
  }
  expect(owners.size).toBe(2)
}, 75_000)

// @failure #30205: a landing that moved vendor/terminfo.dev made the owner rebuild the whole site BEFORE it served,
// so the preview was down 10-15 min per landing and the shared-main updater waited on it (18 of 52 landings,
// 12,693 s over 30 s on 2026-11-25). The owner must serve the previous build at once and rebuild beside it.
// @level l3 @consumer the real landed-serve bootstrap, its HTTP listener and the rebuild marker the health probe reads.
it("serves the previous build at once while a landing's code rebuild runs beside it (30205)", async () => {
  const ownerPath = fileURLToPath(new URL("./landed-serve.ts", import.meta.url))
  const sourceRoot = fileURLToPath(new URL("../", import.meta.url))
  const target = execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  const previous = "f".repeat(40)
  const out = join(dist, "beside-out")
  const served = join(out, "dist")
  mkdirSync(served, { recursive: true })
  writeFileSync(join(served, "build.json"), JSON.stringify({ sourceCommit: previous }))
  writeFileSync(join(served, "index.html"), "previous-build-keeps-serving")
  writeFileSync(join(served, "404.html"), "previous-not-found")
  // The site build never finishes inside this test: it records that it started and its pid, then waits.
  const bin = join(dist, "beside-bin")
  const trace = join(dist, "beside-build.json")
  mkdirSync(bin)
  writeFileSync(
    join(bin, "bun"),
    `#!${process.execPath}\nawait Bun.write(process.env.BUILD_ARGV_TRACE, JSON.stringify({ pid: process.pid, out: process.env.TERMINFO_SITE_OUT_DIR })); await Bun.sleep(120_000);\n`,
    { mode: 0o755 },
  )
  const readTrace = (): { pid?: unknown; out?: unknown } =>
    JSON.parse(readFileSync(trace, "utf8")) as { pid?: unknown; out?: unknown }
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("port reservation") })
  const port = portProbe.port
  await portProbe.stop(true)
  const { TERMINFO_SITE_WORKING_RUNS_DIR: _runs, TERMINFO_SITE_LANDING_ROOT: _landing, ...inherited } = process.env
  let stdout = ""
  let stderr = ""
  const child = spawn(process.execPath, [ownerPath], {
    cwd: sourceRoot,
    env: {
      ...inherited,
      PATH: `${bin}:${process.env.PATH}`,
      TERMINFO_SITE_HOST: "127.0.0.1",
      TERMINFO_SITE_PORT: String(port),
      TERMINFO_SITE_OUT_DIR: out,
      BUILD_ARGV_TRACE: trace,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const closed = new Promise<void>((resolveClose) => child.once("close", () => resolveClose()))
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8")
  })
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8")
  })
  try {
    await vi.waitFor(
      async () => {
        expect(child.exitCode, `${stdout}\n${stderr}`).toBeNull()
        expect(existsSync(trace), `${stdout}\n${stderr}`).toBe(true)
        const response = await fetch(`http://127.0.0.1:${port}/`)
        expect(response.status).toBe(200)
        expect(await response.text()).toBe("previous-build-keeps-serving")
      },
      { timeout: 20_000, interval: 100 },
    )
    // The build runs into the staging root, never over the served dist, and the marker says which build serves.
    expect(readTrace().out).toBe(join(out, "staging"))
    expect(JSON.parse(readFileSync(join(out, "rebuild.json"), "utf8"))).toMatchObject({
      target,
      kind: "code",
      serving: previous,
    })
    expect(readServedStamp(served).sourceCommit).toBe(previous)
  } finally {
    if (existsSync(trace)) {
      try {
        process.kill(Number(readTrace().pid), "SIGKILL")
      } catch {
        // silent-fallback-allow: the fake build may already have exited; there is nothing else to clean up
      }
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM")
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    }, 5_000)
    try {
      await closed
    } finally {
      clearTimeout(force)
    }
  }
}, 45_000)

function get(path: string, init?: RequestInit): Response {
  return createPreviewHandler(dist)(new Request(`http://preview.test${path}`, init))
}

describe("landed-serve clean URLs", () => {
  it("AC1: serves <path>.html for an extensionless page", async () => {
    const response = get("/features")
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("features-page")
  })

  it("AC1: serves a nested clean URL", async () => {
    const response = get("/baseline/core")
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("core-page")
  })

  it("AC1: <path>.html wins over a same-named directory", async () => {
    const response = get("/cursor")
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("cursor-page")
  })

  it("AC2: an unknown path is 404 with the not-found page", async () => {
    const response = get("/nope")
    expect(response.status).toBe(404)
    expect(await response.text()).toBe("not-found-page")
  })

  it("AC3: a directory without index.html is 404, not 500", async () => {
    const response = get("/folderonly")
    expect(response.status).toBe(404)
    expect(await response.text()).toBe("not-found-page")
  })

  it("still serves an exact file, the root, and an explicit .html path", async () => {
    expect(await get("/").text()).toBe("home-page")
    expect(await get("/features.html").text()).toBe("features-page")
    expect(await get("/cursor/sub.html").text()).toBe("cursor-sub-page")
  })

  it("refuses a non-GET/HEAD method", () => {
    expect(get("/features", { method: "POST" }).status).toBe(405)
  })

  it("refuses to escape the dist and a malformed escape", () => {
    expect(resolveServedPath(dist, "/../package.json")).toBeNull()
    expect(resolveServedPath(dist, "/%E0%A4%A")).toBeNull()
  })
})

/**
 * Requirement 4 (@cto scope GO 2026-11-02): a new COMPLETE hourly run triggers ONE rebuild through the existing
 * rebuild check, and a failed run rebuild keeps serving the previous build and says so loudly.
 */
describe("landed-serve hourly-run rebuild", () => {
  const CODE = "a".repeat(40)
  const RUN_A = "2026-11-02T20-34-05-309Z-75c7a72a53da"
  const RUN_B = "2026-11-02T21-34-03-594Z-2d0bc819ffc1"
  // The rebuild narrates its progress on stdout for the unit log; the tests read state, not narration.
  let quiet: ReturnType<typeof vi.spyOn> | undefined
  beforeEach(() => {
    quiet = vi.spyOn(console, "log").mockImplementation(() => {})
  })
  afterEach(() => {
    quiet?.mockRestore()
  })

  function stamp(distDir: string, workingRunId: string | null, sourceCommit = CODE, resultsKey?: string): void {
    mkdirSync(distDir, { recursive: true })
    writeFileSync(
      join(distDir, "build.json"),
      JSON.stringify({
        sourceCommit,
        ...(workingRunId && { workingRun: { id: workingRunId, ...(resultsKey && { resultsKey }) } }),
      }),
    )
    writeFileSync(join(distDir, "index.html"), `built-for-${workingRunId}`)
  }

  function completeRun(runsDir: string, id: string, cells: unknown = {}, drafts: string[] = []): void {
    mkdirSync(join(runsDir, id, "headless"), { recursive: true })
    writeFileSync(join(runsDir, id, "summary.json"), JSON.stringify({ complete: true }))
    writeFileSync(join(runsDir, id, "cells.json"), JSON.stringify(cells))
    writeFileSync(
      join(runsDir, id, "headless", "collection.json"),
      JSON.stringify({ runs: drafts.map((draft) => join(runsDir, id, "headless", draft)) }),
    )
  }

  /** The one `.unproven-*` tree the run kept beside `name`, proving it was preserved rather than deleted. */
  function keptAside(out: string, name: "staging" | "dist.previous"): string {
    const kept = readdirSync(out).filter((entry) => entry.startsWith(`${name}.unproven-`))
    expect(kept).toHaveLength(1)
    return join(out, kept[0] ?? "")
  }

  it("asks for a run rebuild only when the code matches and the newest complete run differs", () => {
    expect(rebuildReason(CODE, { sourceCommit: CODE, workingRunId: RUN_A }, RUN_B)).toBe("run")
    expect(rebuildReason(CODE, { sourceCommit: CODE, workingRunId: RUN_B }, RUN_B)).toBeNull()
    expect(rebuildReason(CODE, { sourceCommit: "b".repeat(40), workingRunId: RUN_B }, RUN_B)).toBe("code")
    expect(rebuildReason(CODE, { sourceCommit: CODE, workingRunId: null }, null)).toBeNull()
  })

  // Requirement (#38962, @cpo/term 2e3f479b): a newer hourly run rebuilds only when its results differ from the ones
  // the served build shows, compared by results key; a code change still rebuilds at once, and an output with no key
  // rebuilds as before. The cases above name no key, so none of them would catch an unchanged run rebuilding.
  it("asks for a run rebuild only when the newer run's results key differs from the served one", () => {
    const served = { sourceCommit: CODE, workingRunId: RUN_A, workingResultsKey: "k1" }
    expect(rebuildReason(CODE, served, RUN_B, "k1")).toBeNull()
    expect(rebuildReason(CODE, served, RUN_B, "k2")).toBe("run")
    expect(rebuildReason("b".repeat(40), served, RUN_B, "k1")).toBe("code")
    expect(rebuildReason(CODE, { ...served, workingResultsKey: null }, RUN_B, "k1")).toBe("run")
  })

  it("keys a run by its verdicts: the same cells in another order match, a changed verdict or engine does not", () => {
    const runs = mkdtempSync(join(tmpdir(), "landed-serve-keys-"))
    const cells = {
      kitty: { "cursor.hide": "supported", "sgr.bold": "unsupported" },
      vt100: { "cursor.hide": "supported" },
    }
    completeRun(runs, "a", cells)
    completeRun(runs, "b", {
      vt100: { "cursor.hide": "supported" },
      kitty: { "sgr.bold": "unsupported", "cursor.hide": "supported" },
    })
    completeRun(runs, "c", { ...cells, kitty: { ...cells.kitty, "sgr.bold": "supported" } })
    completeRun(runs, "d", { kitty: cells.kitty })
    expect(runResultsKey(join(runs, "b"))).toBe(runResultsKey(join(runs, "a")))
    expect(runResultsKey(join(runs, "c"))).not.toBe(runResultsKey(join(runs, "a")))
    expect(runResultsKey(join(runs, "d"))).not.toBe(runResultsKey(join(runs, "a")))
  })

  // @cpo/term 73589c51: the site names each engine's version, so a version change rebuilds even with every verdict the
  // same, while a new run id for the same engine and version does not.
  it("keys a run by its engines' versions too, and not by the run id in a draft's name", () => {
    const runs = mkdtempSync(join(tmpdir(), "landed-serve-keys-"))
    const cells = { wezterm: { "cursor.hide": "supported" } }
    completeRun(runs, "a", cells, ["wezterm-0.1.0-fork.5-linux-91fb7f89-0d85-43f8-8ced-b05aaf84fc96.draft.json"])
    completeRun(runs, "b", cells, ["wezterm-0.1.0-fork.5-linux-00000000-1111-2222-3333-444444444444.draft.json"])
    completeRun(runs, "c", cells, ["wezterm-0.1.0-fork.6-linux-91fb7f89-0d85-43f8-8ced-b05aaf84fc96.draft.json"])
    expect(runResultsKey(join(runs, "b"))).toBe(runResultsKey(join(runs, "a")))
    expect(runResultsKey(join(runs, "c"))).not.toBe(runResultsKey(join(runs, "a")))
  })

  it("the rebuilder skips a newer run with the served results and rebuilds for one whose results changed", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    const runs = mkdtempSync(join(tmpdir(), "landed-serve-runs-"))
    const RUN_C = "2026-11-02T22-34-03-000Z-2d0bc819ffc1"
    completeRun(runs, RUN_A, { kitty: { "cursor.hide": "supported" } })
    stamp(join(out, "dist"), RUN_A, CODE, runResultsKey(join(runs, RUN_A)))
    const builds: string[] = []
    const rebuilder = createSiteRebuilder({
      runsDir: runs,
      outRoot: out,
      target: CODE,
      runBuild: async (env) => {
        builds.push(env["TERMINFO_SITE_OUT_DIR"] ?? "")
        stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_C, CODE, runResultsKey(join(runs, RUN_C)))
        return 0
      },
    })
    completeRun(runs, RUN_B, { kitty: { "cursor.hide": "supported" } })
    await rebuilder.check()
    expect(builds).toHaveLength(0)
    expect(readServedStamp(join(out, "dist")).workingRunId).toBe(RUN_A)
    completeRun(runs, RUN_C, { kitty: { "cursor.hide": "unsupported" } })
    await rebuilder.check()
    expect(builds).toHaveLength(1)
    expect(readServedStamp(join(out, "dist")).workingRunId).toBe(RUN_C)
  })

  it("a failed run rebuild keeps serving the previous build and reports loudly", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    stamp(join(out, "dist"), RUN_A)
    const errors: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => errors.push(String(line)))
    try {
      const ok = await rebuildForRun({ outRoot: out, target: CODE, runId: RUN_B, runBuild: async () => 1 })
      expect(ok).toBe(false)
    } finally {
      spy.mockRestore()
    }
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_A,
      workingResultsKey: null,
    })
    expect(readFileSync(join(out, "dist", "index.html"), "utf8")).toBe(`built-for-${RUN_A}`)
    expect(errors.join("\n")).toContain(`rebuild for hourly run ${RUN_B} failed`)
    expect(errors.join("\n")).toContain("still serving the previous build")
    // The existing rebuild marker stays behind on failure, as it does for a failed code rebuild.
    expect(existsSync(join(out, "rebuild.json"))).toBe(true)
  })

  // #38423: a landing whose own build is over the memory ceiling must not take the preview down. The operator sees an
  // older named build instead of a 502. #30205: the marker stays, carrying the failure, so the health probe and the
  // preview follow both read a FAILED rebuild loudly instead of an absent one.
  it("a failed landing build keeps the previous build serving and records the failure in the marker", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-code-"))
    stamp(join(out, "dist"), RUN_A)
    const target = "b".repeat(40)
    const errors: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => errors.push(String(line)))
    try {
      expect(await buildLanding({ outRoot: out, target, runBuild: async () => 70 })).toBe(false)
    } finally {
      spy.mockRestore()
    }
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_A,
      workingResultsKey: null,
    })
    expect(readFileSync(join(out, "dist", "index.html"), "utf8")).toBe(`built-for-${RUN_A}`)
    expect(errors.join("\n")).toContain("site build failed (exit 70)")
    expect(errors.join("\n")).toContain(`NOT serving ${target.slice(0, 12)}`)
    expect(errors.join("\n")).toContain(`still serving the previous build ${CODE.slice(0, 12)}`)
    expect(JSON.parse(readFileSync(join(out, "rebuild.json"), "utf8"))).toMatchObject({
      target,
      kind: "code",
      failure: "site build failed (exit 70)",
      failedAt: expect.any(String),
    })
  })

  // hh#37605 (@cto 86815108): hh's landing trees leave content/ out; the build fills it in the one landing it serves.
  describe("landing content fill (hh#37605)", () => {
    function sparseCheckout(): string {
      const root = mkdtempSync(join(tmpdir(), "landed-serve-fill-"))
      const repo = join(root, "terminfo.dev")
      const git = (args: readonly string[]) => execFileSync("git", [...args], { cwd: repo, stdio: "pipe" })
      mkdirSync(join(repo, "content", "terminals"), { recursive: true })
      mkdirSync(join(repo, "scripts"), { recursive: true })
      writeFileSync(join(repo, "content", "terminals", "kitty.json"), "{}\n")
      writeFileSync(join(repo, "scripts", "landed-serve.ts"), "export {}\n")
      git(["init", "-q", "-b", "main"])
      git(["-c", "user.email=t@example.invalid", "-c", "user.name=T", "add", "."])
      git(["-c", "user.email=t@example.invalid", "-c", "user.name=T", "commit", "-q", "-m", "init"])
      git(["sparse-checkout", "set", "--cone", "scripts"])
      return repo
    }

    it("fills a landing that left content out, and a complete landing writes nothing", async () => {
      const repo = sparseCheckout()
      expect(existsSync(join(repo, "content"))).toBe(false)
      expect(await fillLandingContent(repo)).toBeNull()
      expect(readFileSync(join(repo, "content", "terminals", "kitty.json"), "utf8")).toBe("{}\n")
      const calls: string[][] = []
      expect(
        await fillLandingContent(repo, async (args) => {
          calls.push([...args])
          return ""
        }),
      ).toBeNull()
      // A complete landing runs the probe only, and writes nothing.
      expect(calls).toEqual([
        ["-C", repo, "ls-files", "-z", "-d", "--", "content"],
        ["-C", repo, "ls-files", "-z", "-t", "--", "content"],
      ])
    })

    // hh#39564 (@cto df15e4c3): a release is a copy of the landing's worktree and both share the same submodule
    // gitdir, so one index stat cache. `sparse-checkout disable` writes only the entries whose skip-worktree bit it
    // clears and trusts the index for the rest, so a content directory that EXISTS can still be missing most of its
    // files — measured on release 1ea12fb55a: 37,216 of 130,168 written, and the build died on a missing artifact
    // while the catalog file was present. The test must be the index (`ls-files -d`), never the directory, and the
    // fill must write exactly the paths the index still reports deleted.
    it("fills content that the index claims is present but the worktree lacks", async () => {
      const repo = sparseCheckout()
      const kitty = join(repo, "content", "terminals", "kitty.json")
      // The state a copied release inherits: the index records every content path as checked out (H), while the
      // worktree has none of them.
      execFileSync("git", ["-C", repo, "read-tree", "HEAD"], { stdio: "pipe" })
      expect(execFileSync("git", ["-C", repo, "ls-files", "-t", "content"], { encoding: "utf8" })).toBe(
        "H content/terminals/kitty.json\n",
      )
      // The disable alone leaves the file missing — this is the regression, pinned.
      execFileSync("git", ["-C", repo, "sparse-checkout", "disable"], { stdio: "pipe" })
      expect(existsSync(kitty)).toBe(false)
      expect(await fillLandingContent(repo)).toBeNull()
      expect(readFileSync(kitty, "utf8")).toBe("{}\n")
      expect(execFileSync("git", ["-C", repo, "ls-files", "-d", "content"], { encoding: "utf8" })).toBe("")
    })

    // @dev/4 d50473a3: the synchronous fill blocked the serving process 22.5 s, past hab's 15 s health probe. The
    // real default git runs here (a slow fake on PATH), and the server in this same process must answer meanwhile.
    it("a slow fill leaves the serving process answering requests while it runs", async () => {
      const root = mkdtempSync(join(tmpdir(), "landed-serve-slowfill-"))
      const bin = join(root, "bin")
      const repo = join(root, "terminfo.dev")
      mkdirSync(bin)
      mkdirSync(repo)
      // A landing has its own gitdir; without it the fill refuses before git is ever asked (#39590).
      mkdirSync(join(repo, ".git"))
      writeFileSync(join(bin, "git"), `#!/bin/sh\nsleep 2\nmkdir -p "${repo}/content"\n`, { mode: 0o755 })
      const server = createServer((_req, res) => res.end("served"))
      await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
      const { port } = server.address() as { port: number }
      const path = process.env.PATH
      process.env.PATH = `${bin}:${path ?? ""}`
      try {
        let settled = false
        const fill = fillLandingContent(repo).finally(() => {
          settled = true
        })
        // The probe runs twice (deleted, then skip-worktree), so PATH keeps the shim until the fill settles; fetch
        // does not consult it.
        const answered = await (await fetch(`http://127.0.0.1:${port}/`)).text()
        expect({ answered, fillStillRunning: !settled }).toEqual({ answered: "served", fillStillRunning: true })
        expect(await fill).toBeNull()
      } finally {
        process.env.PATH = path
        await new Promise((closed) => server.close(closed))
      }
    })

    it("a failed fill names the landing and the rule", async () => {
      const repo = sparseCheckout()
      const failing = async () => {
        throw Object.assign(new Error("git exited 128"), { stderr: "fatal: unable to write index" })
      }
      const reason = await fillLandingContent(repo, failing)
      expect(reason).toContain(LANDING_CONTENT_RULE)
      expect(reason).toContain(repo)
      expect(reason).toContain("fatal: unable to write index")
      expect(await fillLandingContent(repo, async () => "content/terminals/kitty.json\0")).toContain(
        "1 of this landing's content paths are absent (first: content/terminals/kitty.json)",
      )
    })

    it("a build whose content cannot be filled keeps the previous build serving and never runs the build", async () => {
      const out = mkdtempSync(join(tmpdir(), "landed-serve-code-"))
      stamp(join(out, "dist"), RUN_A)
      const target = "c".repeat(40)
      const contentRoot = join(mkdtempSync(join(tmpdir(), "landed-serve-nogit-")), "terminfo.dev")
      mkdirSync(contentRoot, { recursive: true })
      let built = false
      const errors: string[] = []
      const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => errors.push(String(line)))
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined)
      try {
        const runBuild = async () => {
          built = true
          return 0
        }
        expect(await buildLanding({ outRoot: out, target, runBuild, contentRoot })).toBe(false)
      } finally {
        spy.mockRestore()
        log.mockRestore()
      }
      expect(built).toBe(false)
      expect(readServedStamp(join(out, "dist"))).toEqual({
        sourceCommit: CODE,
        workingRunId: RUN_A,
        workingResultsKey: null,
      })
      expect(errors.join("\n")).toContain(LANDING_CONTENT_RULE)
      expect(errors.join("\n")).toContain(`still serving the previous build ${CODE.slice(0, 12)}`)
      expect((JSON.parse(readFileSync(join(out, "rebuild.json"), "utf8")) as { failure: string }).failure).toContain(
        LANDING_CONTENT_RULE,
      )
    })
  })

  // #30205: the hourly rebuilder is the one rebuilder; a landing's code mismatch goes through it beside the served
  // build, once per landing revision, and a failure is never retried in-process.
  it("the one rebuilder rebuilds a code mismatch beside the served build, once per landing revision", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-code-"))
    stamp(join(out, "dist"), RUN_A)
    const target = "b".repeat(40)
    const builds: string[] = []
    let fail = true
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const rebuilder = createSiteRebuilder({
        outRoot: out,
        target,
        runBuild: async (env) => {
          builds.push(env["TERMINFO_SITE_OUT_DIR"] ?? "")
          // While the build runs the served dist is still the previous one.
          expect(readServedStamp(join(out, "dist")).sourceCommit).toBe(CODE)
          if (fail) return 1
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), null, target)
          return 0
        },
      })
      await rebuilder.check()
      await rebuilder.check()
      expect(builds).toEqual([join(out, "staging")])
      expect(readServedStamp(join(out, "dist")).sourceCommit).toBe(CODE)
      fail = false
      const second = createSiteRebuilder({
        outRoot: out,
        target,
        runBuild: async (env) => {
          builds.push(env["TERMINFO_SITE_OUT_DIR"] ?? "")
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), null, target)
          return 0
        },
      })
      await second.check()
      expect(builds).toHaveLength(2)
      expect(readServedStamp(join(out, "dist")).sourceCommit).toBe(target)
      expect(existsSync(join(out, "rebuild.json"))).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it("a passing landing build swaps the staged dist in and clears the marker", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-code-"))
    stamp(join(out, "dist"), RUN_A)
    const target = "b".repeat(40)
    const ok = await buildLanding({
      outRoot: out,
      target,
      runBuild: async (env) => {
        stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), null, target)
        return 0
      },
    })
    expect(ok).toBe(true)
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: target,
      workingRunId: null,
      workingResultsKey: null,
    })
    expect(existsSync(join(out, "staging", "dist"))).toBe(false)
    expect(existsSync(join(out, "rebuild.json"))).toBe(false)
  })

  // #30205: a landing build that swaps in beside the served build says so on one line, naming the landing and both
  // builds. Before, only the hourly path said "now serving", and this swap showed only in /build.json and the dist mtime.
  it("a landing build swapped in beside the served build logs one line naming the landing and the old and new builds", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-code-"))
    stamp(join(out, "dist"), RUN_A)
    const target = "b".repeat(40)
    const ok = await buildLanding({
      outRoot: out,
      target,
      beside: true,
      runBuild: async (env) => {
        stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B, target)
        return 0
      },
    })
    expect(ok).toBe(true)
    const calls: readonly (readonly unknown[])[] = quiet?.mock.calls ?? []
    const swapped = calls.map((call) => String(call[0])).filter((line) => line.includes("swapped in"))
    expect(swapped).toEqual([
      `terminfo-site: swapped in build ${target.slice(0, 12)} run ${RUN_B} for landing ${target.slice(0, 12)} ` +
        `(was ${CODE.slice(0, 12)} run ${RUN_A})`,
    ])
  })

  it("a successful run rebuild swaps the staged build in and clears the marker", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    stamp(join(out, "dist"), RUN_A)
    const ok = await rebuildForRun({
      outRoot: out,
      target: CODE,
      runId: RUN_B,
      runBuild: async (env) => {
        stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B)
        return 0
      },
    })
    expect(ok).toBe(true)
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_B,
      workingResultsKey: null,
    })
    expect(existsSync(join(out, "rebuild.json"))).toBe(false)
  })

  it("rebuilds once per new complete run and never retries a run whose build failed", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    const runs = mkdtempSync(join(tmpdir(), "landed-serve-runs-"))
    stamp(join(out, "dist"), RUN_A)
    completeRun(runs, RUN_A)
    const builds: string[] = []
    let fail = true
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const rebuilder = createSiteRebuilder({
        runsDir: runs,
        outRoot: out,
        target: CODE,
        runBuild: async (env) => {
          builds.push(env["TERMINFO_SITE_OUT_DIR"] ?? "")
          if (fail) return 1
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B)
          return 0
        },
      })
      await rebuilder.check()
      expect(builds).toHaveLength(0)
      // A run still being written is not newest.
      mkdirSync(join(runs, RUN_B))
      await rebuilder.check()
      expect(builds).toHaveLength(0)
      completeRun(runs, RUN_B)
      await rebuilder.check()
      await rebuilder.check()
      expect(builds).toHaveLength(1)
      expect(readServedStamp(join(out, "dist")).workingRunId).toBe(RUN_A)
      fail = false
      const RUN_C = "2026-11-02T22-34-03-000Z-2d0bc819ffc1"
      completeRun(runs, RUN_C)
      await rebuilder.check()
      expect(builds).toHaveLength(2)
      expect(readServedStamp(join(out, "dist")).workingRunId).toBe(RUN_B)
    } finally {
      spy.mockRestore()
    }
  })

  /**
   * @cto 2026-11-22 (#34952): a path named `staging` or `dist.previous` is containment evidence only. These three
   * cases pin the line between output this program produced (replaceable) and a tree that merely has the name
   * (retained, moved aside, reported).
   */
  it("keeps a pre-existing staging tree of unproven origin and builds into a marked staging root", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    stamp(join(out, "dist"), RUN_A)
    mkdirSync(join(out, "staging", "dist"), { recursive: true })
    writeFileSync(join(out, "staging", "dist", "index.html"), "somebody-elses-build")
    const errors: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => errors.push(String(line)))
    try {
      const ok = await rebuildForRun({
        outRoot: out,
        target: CODE,
        runId: RUN_B,
        runBuild: async (env) => {
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B)
          return 0
        },
      })
      expect(ok).toBe(true)
    } finally {
      spy.mockRestore()
    }
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_B,
      workingResultsKey: null,
    })
    expect(readFileSync(join(keptAside(out, "staging"), "dist", "index.html"), "utf8")).toBe("somebody-elses-build")
    expect(errors.join("\n")).toContain("is not this program's build scratch")
  })

  it("keeps a dist.previous of unproven origin instead of deleting it", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    stamp(join(out, "dist"), RUN_A)
    mkdirSync(join(out, "dist.previous"), { recursive: true })
    writeFileSync(join(out, "dist.previous", "evidence.txt"), "hand-copied output")
    const errors: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => errors.push(String(line)))
    try {
      const ok = await rebuildForRun({
        outRoot: out,
        target: CODE,
        runId: RUN_B,
        runBuild: async (env) => {
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B)
          return 0
        },
      })
      expect(ok).toBe(true)
    } finally {
      spy.mockRestore()
    }
    expect(readFileSync(join(keptAside(out, "dist.previous"), "evidence.txt"), "utf8")).toBe("hand-copied output")
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_B,
      workingResultsKey: null,
    })
    expect(errors.join("\n")).toContain("carries no terminfo build stamp")
  })

  it("reuses the staging root its own marker claims, replacing a failed attempt's output", async () => {
    const out = mkdtempSync(join(tmpdir(), "landed-serve-run-"))
    stamp(join(out, "dist"), RUN_A)
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const failed = await rebuildForRun({
        outRoot: out,
        target: CODE,
        runId: RUN_A,
        runBuild: async (env) => {
          const staged = join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist")
          mkdirSync(staged, { recursive: true })
          writeFileSync(join(staged, "index.html"), "half-written")
          return 1
        },
      })
      expect(failed).toBe(false)
      expect(existsSync(join(out, "staging", "dist", "index.html"))).toBe(true)
      const ok = await rebuildForRun({
        outRoot: out,
        target: CODE,
        runId: RUN_B,
        runBuild: async (env) => {
          stamp(join(env["TERMINFO_SITE_OUT_DIR"] ?? "", "dist"), RUN_B)
          return 0
        },
      })
      expect(ok).toBe(true)
    } finally {
      spy.mockRestore()
    }
    expect(readdirSync(out).filter((entry) => entry.includes(".unproven-"))).toEqual([])
    expect(readServedStamp(join(out, "dist"))).toEqual({
      sourceCommit: CODE,
      workingRunId: RUN_B,
      workingResultsKey: null,
    })
  })
})

describe("fill without a gitdir (#39590)", () => {
  // hh#39590: a release is a hardlink copy of its landing and keeps the landing's `.git` gitfile, whose gitdir is
  // reaped with the landing; the fill then cannot run git at all. The build step's recorded path count is the only
  // proof of completeness, and its absence or a mismatch is a loud refusal, never a silent pass.
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "landed-serve-nogit-"))
    mkdirSync(join(root, "content", "baseline"), { recursive: true })
    writeFileSync(join(root, "content", "features.json"), "{}")
    writeFileSync(join(root, "content", "baseline", "core.md"), "core")
  })
  afterEach(() => {
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(root, { recursive: true, force: true })
  })

  it("refuses when no gitdir and no record, naming the rule and this tree", async () => {
    const unmet = await fillLandingContent(root)
    expect(unmet).toContain(LANDING_CONTENT_RULE)
    expect(unmet).toContain(root)
    expect(unmet).not.toBeNull()
  })

  it("treats a matching record as complete, and logs what it proved", async () => {
    const record = writeReleaseContentRecord(
      root,
      2,
      "9e99fab89918a2b39ad6f86ebe0127d475d93c5b",
      new Date("2026-11-29T23:00:00Z"),
    )
    expect(record.paths).toBe(2)
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined)
    try {
      await expect(fillLandingContent(root)).resolves.toBeNull()
      expect(log.mock.calls).toEqual([
        [
          `terminfo-site: ${join(root, "content")} is complete as built (2 paths, recorded 2026-11-29T23:00:00.000Z); no gitdir to fill from`,
        ],
      ])
    } finally {
      log.mockRestore()
    }
  })

  it("refuses a record whose count is not on disk, naming both numbers", async () => {
    const record = writeReleaseContentRecord(root, 3, "9e99fab89918a2b39ad6f86ebe0127d475d93c5b")
    expect(record.paths).toBe(3)
    const unmet = await fillLandingContent(root)
    expect(unmet).toContain("2 of the 3 content paths")
  })

  it("never reads a malformed record as complete", async () => {
    writeFileSync(
      join(root, RELEASE_CONTENT_RECORD),
      '{"schema":"hh.release-content/1","code":"nope","paths":2,"at":1}\n',
    )
    expect(readReleaseContentRecord(root)).toBeNull()
    expect(await fillLandingContent(root)).toContain(LANDING_CONTENT_RULE)
  })

  it("round-trips a record and counts content files without git", () => {
    expect(countContentFiles(root)).toBe(2)
    writeReleaseContentRecord(root, 2, "9e99fab89918a2b39ad6f86ebe0127d475d93c5b", new Date("2026-11-29T23:00:00Z"))
    expect(readReleaseContentRecord(root)).toEqual({
      schema: "hh.release-content/1",
      code: "9e99fab89918a2b39ad6f86ebe0127d475d93c5b",
      paths: 2,
      at: "2026-11-29T23:00:00.000Z",
    })
  })

  it("answers the recorded code commit when git is gone, and throws when there is no record", () => {
    const code = "9e99fab89918a2b39ad6f86ebe0127d475d93c5b"
    const noGit = (): string => {
      throw new Error("fatal: gitfile does not point to a valid repository")
    }
    // A broken gitfile still belongs to this tree, so git is asked and its own failure is what the record answers.
    const brokenGitfile = join(root, "broken")
    mkdirSync(brokenGitfile, { recursive: true })
    writeFileSync(join(brokenGitfile, ".git"), "gitdir: /nonexistent/terminfo.git\n")
    expect(() => landingRevision(brokenGitfile, noGit)).toThrow("does not point to a valid repository")
    // No gitdir at all is not a git failure to pass on: git would answer for /hh instead, which is not this copy.
    expect(() => landingRevision(root, noGit)).toThrow("no .git of its own")
    writeReleaseContentRecord(root, 2, code)
    expect(landingRevision(root, noGit)).toBe(code)
    writeReleaseContentRecord(brokenGitfile, 2, code)
    expect(landingRevision(brokenGitfile, noGit)).toBe(code)
    // Git's own answer still wins wherever the copy HAS its own gitdir.
    const withGitdir = join(root, "own-git")
    mkdirSync(join(withGitdir, ".git"), { recursive: true })
    expect(landingRevision(withGitdir, () => "1234567890123456789012345678901234567890")).toBe(
      "1234567890123456789012345678901234567890",
    )
  })

  it("never trusts an ancestor repository's answer for a copy with no .git of its own", async () => {
    // A release lives under /hh, which is itself a worktree: with its own gitfile dropped, `git -C <copy>` answers
    // for the root repo, naming no content paths and the root repo's commit. That answer is not about this copy.
    const parent = mkdtempSync(join(tmpdir(), "landed-serve-ancestor-"))
    const nested = join(parent, "release", "terminfo.dev")
    mkdirSync(join(nested, "content"), { recursive: true })
    writeFileSync(join(nested, "content", "a.json"), "{}")
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", parent, "-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], {
        stdio: "pipe",
      })
    git("init", "-q", "-b", "main")
    git("add", ".")
    git("commit", "-q", "-m", "init")
    // The trap: the ancestor repo names exactly the paths this copy is checked for, so without the guard the fill
    // would read "nothing deleted" and call a short copy complete.
    expect(spawnSync("git", ["-C", nested, "ls-files", "--", "content"]).stdout.toString()).toContain("content/a.json")
    const code = "9e99fab89918a2b39ad6f86ebe0127d475d93c5b"
    expect(() => landingRevision(nested)).toThrow("ancestor")
    writeReleaseContentRecord(nested, 2, code)
    expect(await fillLandingContent(nested)).toContain("1 of the 2 content paths")
    expect(landingRevision(nested)).toBe(code)
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(parent, { recursive: true, force: true })
  })
})

// hh#39590 (@dev/1, live drill 2026-11-30T03:19Z): the record makes `rev-parse HEAD` and the content count answer with
// no gitdir, but the site BUILD inside a release still needs git HISTORY — generate-analysis resolves source revisions
// the results data names, and with no gitdir it fails "Source revision … is not in <release>". The release therefore
// keeps a gitdir of its own, made while the source answers, with the objects hard-linked (same inodes, no extra
// blocks). These cases pin the proofs the deploy step refuses on, and the survival the bead asks for.
describe("release own gitdir (hh#39590)", () => {
  function landingWithRelease(): { scratch: string; source: string; release: string; code: string; first: string } {
    const scratch = mkdtempSync(join(tmpdir(), "landed-serve-owngit-"))
    const source = join(scratch, "component")
    mkdirSync(join(source, "content", "baseline"), { recursive: true })
    writeFileSync(join(source, "content", "features.json"), "{}\n")
    writeFileSync(join(source, "content", "baseline", "core.md"), "core\n")
    writeFileSync(join(source, "README.md"), "readme\n")
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", source, "-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], {
        stdio: "pipe",
        encoding: "utf8",
      })
    git("init", "-q", "-b", "main")
    git("add", ".")
    git("commit", "-q", "-m", "first")
    const first = git("rev-parse", "HEAD").trim()
    writeFileSync(join(source, "README.md"), "readme two\n")
    git("add", ".")
    git("commit", "-q", "-m", "second")
    const code = git("rev-parse", "HEAD").trim()
    // A landing is a worktree of the component, so its `.git` is a gitfile into the source's worktree gitdir — the
    // exact shape a release copies, and the one the reaper takes away.
    const landing = join(scratch, "landing")
    execFileSync("git", ["-C", source, "worktree", "add", "--detach", landing, code], { stdio: "pipe" })
    const release = join(scratch, "release")
    execFileSync("cp", ["-al", landing, release])
    return { scratch, source, release, code, first }
  }

  function gitIn(release: string, ...args: string[]): string {
    return execFileSync("git", ["-C", release, ...args], { encoding: "utf8" }).trim()
  }

  it("gives a release a gitdir of its own that still answers history after the landing's gitdir is gone", () => {
    const { scratch, source, release, code, first } = landingWithRelease()
    writeReleaseContentRecord(release, countContentFiles(release), code)
    const sourceObject = join(source, ".git", "objects", first.slice(0, 2), first.slice(2))
    const inodeBefore = statSync(sourceObject).ino
    expect(gitIn(source, "rev-parse", "HEAD")).toBe(code)

    expect(giveReleaseItsOwnGitdir(release)).toBe(code)
    expect(statSync(join(release, ".git")).isDirectory()).toBe(true)
    expect(gitIn(release, "rev-parse", "HEAD")).toBe(code)
    expect(gitIn(release, "cat-file", "-t", first)).toBe("commit")
    expect(gitIn(release, "ls-files", "--", "content").split("\n").filter(Boolean)).toHaveLength(2)
    expect(gitIn(release, "status", "--porcelain", "--untracked-files=no")).toBe("")
    // The object store came in by hard link: the release holds the same inode, so it costs no extra blocks, and the
    // landing's removal cannot take it away.
    expect(statSync(join(release, ".git", "objects", first.slice(0, 2), first.slice(2))).ino).toBe(inodeBefore)
    // The WHOLE store, not a directory or two: a partial copy answers HEAD and then dies asking for a tree
    // ("failed to unpack tree object", measured live 2026-11-30T03:39Z).
    const countObjects = (objects: string): number => {
      let total = 0
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) walk(join(dir, entry.name))
          else total += 1
        }
      }
      walk(objects)
      return total
    }
    expect(countObjects(join(release, ".git", "objects"))).toBe(countObjects(join(source, ".git", "objects")))

    // The reaper's move: the landing worktree AND its gitdir disappear.
    execFileSync("git", ["-C", source, "worktree", "remove", "--force", join(scratch, "landing")], {
      stdio: "pipe",
    })
    expect(existsSync(join(scratch, "landing"))).toBe(false)
    expect(gitIn(release, "rev-parse", "HEAD")).toBe(code)
    expect(gitIn(release, "cat-file", "-t", first)).toBe("commit")
    expect(gitIn(release, "ls-files", "--", "content").split("\n").filter(Boolean)).toHaveLength(2)
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(scratch, { recursive: true, force: true })
  })

  // Measured live 2026-11-30T03:46Z: the landing's worktree gitdir held ONE file — objects/info/alternates naming the
  // component's real store. Copying that pointer would hand the release a dangling path, the same borrowed history in
  // a new place, so the step follows the chain, links the objects in, and drops the pointer.
  it("follows the source's alternates, so the release keeps no dangling pointer to the history", () => {
    const scratch = mkdtempSync(join(tmpdir(), "landed-serve-alt-"))
    const source = join(scratch, "component")
    mkdirSync(join(source, "content"), { recursive: true })
    writeFileSync(join(source, "content", "features.json"), "{}\n")
    writeFileSync(join(source, "content", "baseline.md"), "core\n")
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", source, "-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], {
        stdio: "pipe",
        encoding: "utf8",
      })
    git("init", "-q", "-b", "main")
    git("add", ".")
    git("commit", "-q", "-m", "first")
    const first = git("rev-parse", "HEAD").trim()
    writeFileSync(join(source, "content", "baseline.md"), "core two\n")
    git("add", ".")
    git("commit", "-q", "-m", "second")
    const code = git("rev-parse", "HEAD").trim()
    const shared = join(scratch, "shared")
    execFileSync("git", ["clone", "-q", "--shared", source, shared], { stdio: "pipe" })
    const release = join(scratch, "release")
    execFileSync("cp", ["-al", shared, release])
    const alternates = join(release, ".git", "objects", "info", "alternates")
    expect(readFileSync(alternates, "utf8").trim()).toContain(join(source, ".git", "objects"))
    writeReleaseContentRecord(release, countContentFiles(release), code)

    expect(giveReleaseItsOwnGitdir(release)).toBe(code)
    expect(existsSync(alternates)).toBe(false)
    expect(gitIn(release, "cat-file", "-t", first)).toBe("commit")
    // The source is gone entirely, alternates and all: the release still answers its own history.
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(source, { recursive: true, force: true })
    expect(gitIn(release, "rev-parse", "HEAD")).toBe(code)
    expect(gitIn(release, "cat-file", "-t", first)).toBe("commit")
    expect(gitIn(release, "ls-files", "--", "content").split("\n").filter(Boolean)).toHaveLength(2)
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(scratch, { recursive: true, force: true })
  })

  it("records only a copy that matches the code it is pinned to", () => {
    const { scratch, release, code } = landingWithRelease()
    // Own gitdir first, as the build step does: the fill and the count then run against this copy's own index.
    expect(giveReleaseItsOwnGitdir(release)).toBe(code)
    expect(releaseDiffFromPin(release)).toEqual([])
    writeFileSync(join(release, "README.md"), "a page the code did not ship\n")
    expect(releaseDiffFromPin(release)).toEqual(["README.md"])
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(scratch, { recursive: true, force: true })
  })

  it("refuses when there is no source gitdir to take the history from, and leaves no half gitdir behind", () => {
    const { scratch, release, code } = landingWithRelease()
    writeReleaseContentRecord(release, countContentFiles(release), code)
    rmSync(join(release, ".git"), { force: true })
    expect(() => giveReleaseItsOwnGitdir(release)).toThrow(RELEASE_GITDIR_RULE)
    // Under /hh an ancestor repo would answer: the refusal must come from the copy's own shape, not from git's luck.
    expect(() => giveReleaseItsOwnGitdir(release)).toThrow("so git would take an ancestor repository's history")
    expect(existsSync(join(release, ".git.own"))).toBe(false)
    // raw-delete-allow: this test's own mkdtemp scratch root in a standalone component repository
    rmSync(scratch, { recursive: true, force: true })
  })
})
