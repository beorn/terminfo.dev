/**
 * @failure  A built site that carries a stopgap mark is published anyway: the page (or the card data its cards read)
 *           says `TODO_NO_RESULT` for a position this release has no result for, and nothing refuses the deploy —
 *           because the check does not exist, reads the JS bundle (where the token table always lives, so it would
 *           match every build), or can be skipped by a flag. @cpo/term 2026-12-25 (Tribe 291aeeda): one mark, and
 *           every mark refuses; whether the site may ship with results open is the operator's answer.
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
import { findStopgaps, marksByKind, pageKind, scanStopgaps } from "./check-stopgaps.mjs"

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

const DOC = (body: string) => `<main><div class="vp-doc">${body}</div></main>`

describe("the deploy refuses a page that carries a stopgap mark", () => {
  it("names the page and the token it would publish", () => {
    const root = fixture({
      "terminals/kitty.html": DOC('<p class="stopgap-token">TODO_NO_RESULT</p>'),
      "index.html": DOC("<p>clean</p>"),
    })
    expect(findStopgaps(root)).toEqual([
      { file: "terminals/kitty.html", token: "TODO_NO_RESULT", marks: 1, kind: "terminal" },
    ])
  })

  it("finds a mark in the card data, because that is where the statuses render from", () => {
    const root = fixture({ "api/v3/data.json": '{"status":"TODO_NO_RESULT"}' })
    expect(findStopgaps(root)).toEqual([
      { file: "api/v3/data.json", token: "TODO_NO_RESULT", marks: 1, kind: "card-data" },
    ])
  })

  it("passes a site whose pages and data carry no mark", () => {
    const root = fixture({
      "terminals/kitty.html": DOC("<p>✓ 198 · ✗ 58 · 5 no result yet</p>"),
      "api/v3/data.json": '{"status":"supported"}',
    })
    expect(findStopgaps(root)).toEqual([])
  })

  it("never reads the bundle, which holds the table and would fail every build", () => {
    const root = fixture({
      "assets/app.js": 'const STOPGAP_STATES=[{id:"TODO_NO_RESULT"}];',
      "assets/chunk.js": '"TODO_NO_RESULT"',
      "index.html": DOC("<p>clean</p>"),
    })
    expect(findStopgaps(root)).toEqual([])
  })

  it("counts every mark, so a page with three no-result cells reads as three", () => {
    const root = fixture({
      "terminals/iterm2.html": DOC("<p>TODO_NO_RESULT</p><p>TODO_NO_RESULT</p><p>TODO_NO_RESULT</p>"),
    })
    expect(scanStopgaps(root).counts.TODO_NO_RESULT).toBe(3)
  })

  // @cpo/term 291aeeda: "how many per page kind (terminal, feature, comparison, other), so I get the count from the
  // same command. Marks and pages both."
  it("counts marks and pages by kind, with the card data kept apart from the pages", () => {
    const root = fixture({
      "terminals/kitty.html": DOC("TODO_NO_RESULT TODO_NO_RESULT"),
      "terminals/tmux.html": DOC("TODO_NO_RESULT"),
      "cursor/reverse-wrap-45.html": DOC("TODO_NO_RESULT"),
      "compare/iterm2-vs-kitty.html": DOC("TODO_NO_RESULT TODO_NO_RESULT"),
      "index.html": DOC("TODO_NO_RESULT"),
      "api/v3/runs/a.json": '{"status":"TODO_NO_RESULT"}',
    })
    expect(marksByKind(findStopgaps(root))).toEqual([
      { kind: "terminal", pages: 2, marks: 3 },
      { kind: "feature", pages: 1, marks: 1 },
      { kind: "comparison", pages: 1, marks: 2 },
      { kind: "other", pages: 1, marks: 1 },
      { kind: "card-data", pages: 1, marks: 1 },
    ])
  })

  it("knows a feature page by its category directory, not by any page that has two segments", () => {
    expect(pageKind("cursor/reverse-wrap-45.html")).toBe("feature")
    expect(pageKind("terminals/iterm2.html")).toBe("terminal")
    expect(pageKind("compare/iterm2-vs-kitty.html")).toBe("comparison")
    expect(pageKind("api/v3/runs/a.json")).toBe("card-data")
    expect(pageKind("how-it-works/index.html")).toBe("other")
  })

  // Red first, as @cpo/term asked: it refuses a page with one mark, and passes the made-up site without any.
  it("refuses the command on a page with one mark, and prints the count before it does", () => {
    const root = fixture({ "terminals/kitty.html": DOC("TODO_NO_RESULT") })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain("terminal: 1 mark(s) in 1 file(s)")
    expect(run.stderr).toContain("1 stopgap mark(s) in 1 file(s) would be published")
    expect(run.stderr).toContain("terminals/kitty.html: TODO_NO_RESULT ×1")
  })

  it("passes the command on a site whose every page rendered and no page carries a mark", () => {
    const root = fixture({
      "terminals/kitty.html": DOC("<p>✓ 198 · ✗ 58 · ? 5</p>"),
      "api/v3/data.json": '{"status":"supported"}',
    })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("every page rendered")
  })

  // @cpo/term 7afd5e5b: the dist whose every terminal page had thrown in setup carried no token, so the grep alone
  // passed it. The gate runs as the deploy runs it, as a command over the fixture.
  it("refuses a page that rendered nothing, which carries no mark for the grep to find", () => {
    const root = fixture({
      "terminals/iterm2.html": '<main><div class="vp-doc _terminals_iterm2"><!----></div></main>',
      "index.html": DOC("<h1>Terminfo</h1>"),
    })
    const run = spawnSync(process.execPath, [join(scriptsDir, "check-stopgaps.mjs"), root], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("terminals/iterm2.html")
    expect(run.stderr).toContain("rendered nothing")
  })
})
