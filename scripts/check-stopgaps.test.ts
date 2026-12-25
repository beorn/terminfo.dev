/**
 * @failure  A page carrying an undecided (stopgap) state is published anyway: the TODO_ token is on the built page or
 *           in the card data its cards read, and nothing refuses the deploy, because the check either does not exist,
 *           reads the JS bundle (where the token table always lives, so it would match every build), or can be
 *           skipped by a flag.
 * @level    l1 — the deploy gate itself, driven over a fixture dist.
 * @consumer terminfo.dev deploy (.github/workflows/deploy.yml), @cpo/term 47f80b8a, @cto 5aa0171e
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, describe, expect, it } from "vitest"
import { findStopgaps, scanStopgaps } from "./check-stopgaps.mjs"

const scriptsDir = dirname(fileURLToPath(import.meta.url))

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A built site's shape, made small: pages, the card data, and the bundle that always holds the token table. */
function fixture(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "stopgaps-"))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, text)
  }
  return root
}

describe("the deploy refuses a page that carries a stopgap state", () => {
  it("names the page and the token it would publish", () => {
    const root = fixture({
      "terminals/kitty.html": '<p class="stopgap-line"><span class="stopgap-token">TODO_TOO_FEW_RESULTS</span></p>',
      "index.html": "<p>clean</p>",
    })
    expect(findStopgaps(root)).toEqual([{ file: "terminals/kitty.html", token: "TODO_TOO_FEW_RESULTS" }])
  })

  it("finds a token in the card data, because that is where the statuses render from", () => {
    const root = fixture({ "api/v3/data.json": '{"status":"TODO_INVALID"}' })
    expect(findStopgaps(root)).toEqual([{ file: "api/v3/data.json", token: "TODO_INVALID" }])
  })

  it("passes a site whose pages and data are clean", () => {
    const root = fixture({
      "terminals/kitty.html": "<p>✓ 198 · ✗ 58 · ? 5</p>",
      "api/v3/data.json": '{"status":"supported"}',
    })
    expect(findStopgaps(root)).toEqual([])
  })

  it("never reads the bundle, which holds the table and would fail every build", () => {
    const root = fixture({
      "assets/app.js": 'const STOPGAP_STATES=[{id:"TODO_TO_DO"}];',
      "assets/chunk.js": '"TODO_UNKNOWN_TEST_VERSION"',
      "index.html": "<p>clean</p>",
    })
    expect(findStopgaps(root)).toEqual([])
  })

  it("reports every token in a file, so a page with two undecided positions names both", () => {
    const root = fixture({ "terminals/iterm2.html": "<p>TODO_TO_DO</p><p>TODO_CONFLICT</p>" })
    expect(findStopgaps(root)).toEqual([
      { file: "terminals/iterm2.html", token: "TODO_CONFLICT" },
      { file: "terminals/iterm2.html", token: "TODO_TO_DO" },
    ])
  })

  // @cpo/term 5f77a0c2: a page whose recorded runs used older test code is a stopgap too, so its band token is in
  // the one table and the gate refuses it like the undecided states.
  it("refuses the test-code-changed token, which the changed pages wear in their band", () => {
    const root = fixture({
      "terminals/kitty.html": '<div class="stale-line stopgap-band"><strong>TODO_TEST_CODE_CHANGED</strong></div>',
    })
    expect(findStopgaps(root)).toEqual([{ file: "terminals/kitty.html", token: "TODO_TEST_CODE_CHANGED" }])
  })

  // @cpo/term 7afd5e5b: the dist whose every terminal page had thrown in setup carried no token, so the grep alone
  // passed it. The gate runs as the deploy runs it, as a command over the fixture.
  it("refuses a page that rendered nothing, which carries no token for the grep to find", () => {
    const root = fixture({
      "terminals/iterm2.html": '<main><div class="vp-doc _terminals_iterm2"><!----></div></main>',
      "index.html": '<main><div class="VPHome"><h1>Terminfo</h1></div></main>',
    })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("terminals/iterm2.html")
    expect(run.stderr).toContain("rendered nothing")
  })

  it("passes the command on a site whose every page rendered and no page carries a token", () => {
    const root = fixture({
      "terminals/kitty.html": '<main><div class="vp-doc _terminals_kitty"><p>✓ 198 · ✗ 58 · ? 5</p></div></main>',
      "api/v3/data.json": '{"status":"supported"}',
    })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("every page rendered")
  })

  // #45920 A4: TODO_NO_RESULT marks every position this release has no decided result for. The mark is the point —
  // it is how the gap is seen and counted — so the gate counts it and lets the build through, which is the one member
  // of the table that does not stop the deploy.
  it("counts the no-result marks and still passes, because that mark is meant to publish", () => {
    const root = fixture({
      "terminals/kitty.html": '<main><div class="vp-doc _terminals_kitty"><p>TODO_NO_RESULT</p><p>TODO_NO_RESULT</p></div></main>',
      "terminals/tmux.html": '<main><div class="vp-doc _terminals_tmux"><p>TODO_NO_RESULT</p></div></main>',
    })
    expect(scanStopgaps(root).counts.TODO_NO_RESULT).toBe(3)
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("TODO_NO_RESULT marks: 3")
  })

  it("still refuses an undecided token on a page that also carries no-result marks", () => {
    const root = fixture({
      "terminals/kitty.html": '<main><div class="vp-doc _terminals_kitty"><p>TODO_NO_RESULT</p><p>TODO_TO_DO</p></div></main>',
    })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("TODO_TO_DO")
    expect(run.stdout).toContain("TODO_NO_RESULT marks: 1")
  })
})
