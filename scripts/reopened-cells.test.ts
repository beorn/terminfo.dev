/**
 * @failure A ruling-withdrawn grade stays published, a reopen follows a run id instead of its cell, a stale or
 *   unmatched row silently does nothing, or the page shows a bare probe-todo with no reason. Dec 24: the row for
 *   Zellij's cell size was deleted when 0.46.1 was measured, and 0.46.0 published its withdrawn answer again. The
 *   refusal asked for that deletion, and asked again for the first run of a suite whose file is not written yet (#48382).
 * @level l2
 * @consumer projectResults and publicResults, the one selection every site page, census and script reads (33164).
 * @testonly none
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import type { ProbeResult, ProbeSuiteManifest } from "@terminfo/probe-defs"
import { initializeRunDraft } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { cellLabel, loadReopenedCells, publicReopenedReason, type ReopenedCell } from "../docs/data/reopened-cells.ts"
import { projectResults } from "../docs/data/selected-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { cellEntryHashes, suiteEntryHashes } from "../docs/data/legacy-entry-hashes.ts"
import { CONTENT_DIR, readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { placementDowngrades } from "../packages/admin/placement-checks.ts"
import { readSuiteManifestFile } from "../packages/admin/suite-manifest.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"

/** The suite this checkout would derive, set by the one test that places a stored run as that suite's first. */
const derived = vi.hoisted(() => ({ manifest: undefined as unknown }))
vi.mock("../packages/admin/versions.ts", async (original) => {
  const real = await original<typeof import("../packages/admin/versions.ts")>()
  return { ...real, derivedSuiteManifest: async () => derived.manifest ?? (await real.derivedSuiteManifest()) }
})

const VERSION = "extensions.osc702-version"
const BLINK = "sgr.blink"
const ids = [VERSION, BLINK, "sgr.bold"]
const suite = (probeHash: string): ProbeSuiteManifest & { schemaVersion: 4 } => ({
  schemaVersion: 4,
  probeHash,
  sourceRevision: "1".repeat(40),
  generatedAt: "2026-11-10T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds: ids,
  probes: { term: [], lib: [], mux: [] },
})
const OLD = suite("old-suite")
const NEW = suite("new-suite")
const SILENCE = "DA1 answered at +1ms; no reply through the 250 ms window"

type Measured = Record<string, "supported" | "unsupported">

/** One schema-4 xterm run on Linux: every id an untouched TODO except the measured ones; negatives observe silence. */
function run(runId: string, measured: Measured, measuredAt: string, manifest = OLD) {
  const attempt = { scope: "probe" as const, startedAt: measuredAt }
  const draft = initializeRunDraft({
    runId,
    sourceRevision: manifest.sourceRevision!,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "xterm" },
  })
  draft.subject = {
    kind: "term",
    id: "xterm",
    version: "411",
    os: "linux",
    osVersion: "7.0.0",
    outerTerminal: null,
    mux: null,
    config: "xterm bun collector",
    permissions: null,
  }
  draft.identity = "verified"
  draft.measuredAt = measuredAt
  draft.origin = { kind: "collector" }
  const entries = Object.entries(measured)
  draft.rawReplies = Object.fromEntries(entries.map(([id]) => [id, UNANSWERED_QUERY]))
  draft.results = ids.map((featureId): ProbeResult => {
    const index = entries.findIndex(([id]) => id === featureId)
    const status = measured[featureId]
    if (!status) return { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason: "Not run" }
    return {
      featureId,
      status,
      assertionType: "query_reply",
      rawReplyRef: featureId,
      attempt,
      tests: [{ id: "criterion", status, attempt, assertionRefs: [index], rawReplyRef: featureId }],
    }
  })
  const value = finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
  return parseRun(
    `${runId}.json`,
    JSON.stringify({
      ...value,
      assertions: entries.map(([featureId, status]) => ({
        featureId,
        kind: status === "supported" ? "positive" : "negative",
        assertionType: "query_reply",
        rawReplyRef: featureId,
        expected: "a reply",
        observed: status === "supported" ? "ACK" : SILENCE,
      })),
    }),
    ids,
    new Map([
      [OLD.probeHash, OLD],
      [NEW.probeHash, NEW],
    ]),
  )
}

const silenceRow = (overrides: Partial<ReopenedCell> = {}): ReopenedCell => ({
  kind: "term",
  id: "xterm",
  os: "linux",
  featureId: VERSION,
  graded: "unsupported",
  reason: "the criterion text does not say a silent terminal is Unsupported",
  reopenedOn: "2026-11-10",
  ruling: "@cto 2026-11-10 12:21 PST (0a45cb8b), issue 33164",
  evidence: "test",
  exit: { kind: "criterion-text", criterionSha256: "0".repeat(64) },
  witnesses: [{ runId: "first", assertionIndex: 0 }],
  ...overrides,
})
const blinkRow = (suiteIds: string[]): ReopenedCell => ({
  ...silenceRow(),
  featureId: BLINK,
  reason: "withdrawn until it is measured again",
  ruling: "@cto 2026-11-10 12:42 PST (f58c5889) item 3, issue 33117",
  exit: { kind: "remeasured", suiteIds },
  witnesses: [{ runId: "first", assertionIndex: 1 }],
})

const project = (runs: ReturnType<typeof run>[], reopened: ReopenedCell[]) =>
  projectResults(runs, ids, { currentProbeHash: NEW.probeHash, reopened }, [])

const first = run(
  "first",
  { [VERSION]: "unsupported", [BLINK]: "unsupported", "sgr.bold": "supported" },
  "2026-11-10T05:00:00.000Z",
)

describe("reopened cells (33164)", () => {
  it("reopens a criterion-text cell: the feature result reads probe-todo, the witnessed original and every other cell stay", () => {
    const without = project([first], [])
    const withIt = project([first], [silenceRow()])
    const before = without.contexts["term:xterm"]!
    const after = withIt.contexts["term:xterm"]!
    expect(before.cells[VERSION]!.featureResult!.status).toBe("unsupported")
    expect(after.cells[VERSION]!.featureResult).toMatchObject({ status: "probe-todo", strength: null })
    expect(after.cells[VERSION]!.result).toEqual(before.cells[VERSION]!.result)
    expect(after.cells[VERSION]!.origin).toEqual(before.cells[VERSION]!.origin)
    expect(after.cells[VERSION]!.reopened).toEqual({
      reason: "the criterion text does not say a silent terminal is Unsupported",
      reopenedOn: "2026-11-10",
      exit: "criterion-text",
    })
    for (const id of [BLINK, "sgr.bold"]) {
      expect(JSON.stringify(after.cells[id]), id).toBe(JSON.stringify(before.cells[id]))
    }
    // The published total moves by exactly the reopened cells: one unsupported becomes one open.
    expect(after.counts.unsupported).toBe(before.counts.unsupported - 1)
    expect(after.counts["probe-todo"]).toBe(before.counts["probe-todo"] + 1)
  })

  it("follows the cell, not the run: a newer run of the same cell graded the same way stays reopened", () => {
    const later = run("later", { [VERSION]: "unsupported" }, "2026-11-10T06:00:00.000Z")
    const after = project([first, later], [silenceRow()]).contexts["term:xterm"]!
    expect(after.cells[VERSION]!.origin.runId).toBe("later")
    expect(after.cells[VERSION]!.featureResult!.status).toBe("probe-todo")
  })

  // A withdrawn cell keeps no grade, so it stays out of the published cells; the sentence that withdrew it is
  // published beside them, so the page prints "No result" with the reason. The ruling's seat, ids and issue never leave.
  it("publishes a withdrawn cell's sentence, no grade, and never the ruling's seat, ids or issue", () => {
    const projection = project([first], [silenceRow()])
    expect(projection.contexts["term:xterm"]!.cells[VERSION]!.featureResult!.status).toBe("probe-todo")
    const published = publicResults(projection, new Map()).projection
    expect(published.contexts["term:xterm"]!.featureResults[VERSION]).toBeUndefined()
    expect(published.contexts["term:xterm"]!.reopened?.[VERSION]).toBe(
      "the criterion text does not say a silent terminal is Unsupported",
    )
    expect(JSON.stringify(published)).not.toMatch(/0a45cb8b|33164|@cto/)
  })

  it("reopens a remeasured cell only under the suites it names; a later suite's grade makes the row throw", () => {
    const suiteId = first.suiteId
    expect(project([first], [blinkRow([suiteId])]).contexts["term:xterm"]!.cells[BLINK]!.featureResult!.status).toBe(
      "probe-todo",
    )
    const remeasured = run("remeasured", { [BLINK]: "unsupported" }, "2026-11-10T07:00:00.000Z", NEW)
    expect(() => project([first, remeasured], [blinkRow([suiteId])])).toThrow(
      /Reopened cell term:xterm\/linux\/sgr\.blink is graded unsupported .* by run remeasured under suite .*which the row does not name; it was re-measured, so delete the row/,
    )
  })

  it("never matches silently: a cell no longer graded as withdrawn, or a missing witness, throws naming the row", () => {
    const fixed = run("fixed", { [VERSION]: "supported" }, "2026-11-10T06:00:00.000Z")
    expect(() => project([first, fixed], [silenceRow()])).toThrow(
      /1 reopened row\(s\) match no context cell graded as withdrawn; delete or re-confirm: term:xterm\/linux\/extensions\.osc702-version \(unsupported\)/,
    )
    expect(() => project([first], [silenceRow({ id: "kitty" })])).toThrow(/match no context cell/)
    expect(() => project([first], [silenceRow({ witnesses: [{ runId: "gone", assertionIndex: 0 }] })])).toThrow(
      /cites witness run gone, which is not placed/,
    )
    expect(() => project([first], [silenceRow({ witnesses: [{ runId: "first", assertionIndex: 1 }] })])).toThrow(
      /cites first assertion 1, which is for sgr\.blink/,
    )
    expect(() => project([first], [silenceRow({ graded: "untestable", witnesses: [{ runId: "first" }] })])).toThrow(
      /cites first for untestable, but that run says unsupported/,
    )
  })
})

// Three placed Zellij runs in Kitty: two of 0.46.0 asked for the cell size in a form that sets it, 0.46.1 asked properly.
describe("a row withdraws only answers to the question it names (#44175)", () => {
  const CELL_SIZE = "extensions.osc776-cell-size"
  const OLD_RUNS = ["7c2f430ae8edaa4e5f0300eaa730f27c", "c06a0d82f15358abe677f2e3a5f1a233"]
  const NEW_RUN = "584e70581492cf02c2cfbce8e1aa8d24"
  const catalog = Object.keys(JSON.parse(readFileSync(join(CONTENT_DIR, "features.json"), "utf8")) as object)
  // These three files only: the whole corpus takes minutes to parse.
  const placed = [`0.46.0-linux-${OLD_RUNS[0]}`, `0.46.0-linux-${OLD_RUNS[1]}`, `0.46.1-linux-${NEW_RUN}`].map(
    (name) => {
      const path = join(CONTENT_DIR, "probes-mux", `zellij-${name}.json`)
      const stored = readStoredRunText(path, CONTENT_DIR)
      const { probeHash } = JSON.parse(stored) as { probeHash: string }
      const manifest = readSuiteManifestFile(join(CONTENT_DIR, "suites", `${probeHash}.json`), probeHash)
      return parseRun(path, stored, catalog, new Map([[probeHash, manifest]]))
    },
  )
  const files = new Map([
    [OLD_RUNS[0]!, `zellij-0.46.0-linux-${OLD_RUNS[0]}.json`],
    [OLD_RUNS[1]!, `zellij-0.46.0-linux-${OLD_RUNS[1]}.json`],
  ])
  const byId = (id: string) => placed.find((stored) => stored.runId === id)!
  const hashes = cellEntryHashes(suiteEntryHashes(CONTENT_DIR), new Map())
  const row = (): ReopenedCell => ({
    ...blinkRow(OLD_RUNS.map((id) => byId(id).suiteId)),
    kind: "mux",
    id: "zellij",
    featureId: CELL_SIZE,
    witnesses: OLD_RUNS.map((id) => ({
      runId: byId(id).runId,
      assertionIndex: byId(id).assertions.findIndex((assertion) => assertion.featureId === CELL_SIZE),
    })),
  })
  const grades = (runs: typeof placed, rows: ReopenedCell[], entryHashes: typeof hashes | undefined) =>
    Object.fromEntries(
      Object.values(
        projectResults(runs, catalog, { currentProbeHash: byId(NEW_RUN).probeHash!, reopened: rows, entryHashes }, [])
          .contexts,
      ).map(({ cells }) => [cells[CELL_SIZE]!.run.subject.version, cells[CELL_SIZE]!.featureResult!.status]),
    )
  const fence = /Reopened cell mux:zellij\/linux\/extensions\.osc776-cell-size .* by run 584e7058.*delete the row/

  it("keeps Zellij 0.46.0's withdrawn answer withdrawn, and lets 0.46.1's answer to the new question stand", () => {
    expect(grades(placed, [], hashes)).toEqual({ "0.46.0": "unsupported", "0.46.1": "unsupported" })
    expect(grades(placed, [row()], hashes)).toEqual({ "0.46.0": "probe-todo", "0.46.1": "unsupported" })
  })

  it("still refuses when the question is the same as in a listed suite, or a hash is missing on either side", () => {
    const old = hashes(byId(OLD_RUNS[1]!).suiteId, "")!
    expect(() => grades(placed, [row()], () => old)).toThrow(fence)
    expect(() => grades(placed, [row()], undefined)).toThrow(fence)
    for (const id of [NEW_RUN, OLD_RUNS[0]!]) {
      const { suiteId } = byId(id)
      expect(() =>
        grades(placed, [row()], (suite, run) => (suite === suiteId ? undefined : hashes(suite, run))),
      ).toThrow(fence)
    }
  })

  it("names the withdrawn answers a deletion would publish again, instead of asking for it (#48382)", () => {
    const old = hashes(byId(OLD_RUNS[1]!).suiteId, "")!
    const refusal =
      /do not just delete the row: that publishes 1 withdrawn answer\(s\) "unsupported" again: 0\.46\.0 \(run (\w+)\)$/
    expect(() => grades(placed, [row()], () => old)).toThrow(refusal)
    expect(() => grades([byId(NEW_RUN)], [{ ...row(), witnesses: [] }], () => old)).toThrow(/so delete the row$/)
  })

  it("lets the first run of a suite be placed before that suite's file exists (#48382)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "first-of-suite-"))
    for (const name of ["probes-apps", "probes-libs", "probes-mux", "suites"]) mkdirSync(join(dir, name))
    for (const name of ["raw-replies", "artifacts"]) symlinkSync(join(CONTENT_DIR, name), join(dir, name))
    for (const name of ["features.json", "terminals.json"]) copyFileSync(join(CONTENT_DIR, name), join(dir, name))
    writeFileSync(join(dir, "archived-exclusions.json"), JSON.stringify({ archivedExclusions: [] }))
    writeFileSync(join(dir, "reopened-cells.json"), JSON.stringify({ rows: [row()] }))
    for (const [id, file] of files) {
      copyFileSync(join(CONTENT_DIR, "probes-mux", file), join(dir, "probes-mux", file))
      const suiteFile = join("suites", `${byId(id).probeHash}.json`)
      copyFileSync(join(CONTENT_DIR, suiteFile), join(dir, suiteFile))
    }
    const { probeHash } = byId(NEW_RUN)
    derived.manifest = readSuiteManifestFile(join(CONTENT_DIR, "suites", `${probeHash}.json`), probeHash!)
    try {
      const report = await placementDowngrades(byId(NEW_RUN), dir)
      expect(report.after).toContain("zellij")
    } finally {
      derived.manifest = undefined
    }
  })

  it("still refuses a row that withdraws nothing any more", () => {
    const witnesses = [
      {
        runId: byId(NEW_RUN).runId,
        assertionIndex: byId(NEW_RUN).assertions.findIndex((a) => a.featureId === CELL_SIZE),
      },
    ]
    expect(() => grades([byId(NEW_RUN)], [{ ...row(), witnesses }], hashes)).toThrow(
      /1 reopened row\(s\) match no context cell graded as withdrawn.*zellij/,
    )
  })
})

describe("loadReopenedCells", () => {
  const write = (rows: unknown[]): string => {
    const dir = mkdtempSync(join(tmpdir(), "reopened-"))
    writeFileSync(join(dir, "reopened-cells.json"), JSON.stringify({ rows }))
    return dir
  }
  const features = { [VERSION]: { probe: "Missing or malformed replies remain inconclusive." } }
  const sha = "7d3c1d9d7c1f2a7b3f0d4b8e6a5c9e2f1a0b3c4d5e6f708192a3b4c5d6e7f809"

  it("throws when the criterion text under a criterion-text row changed, naming the row", () => {
    const dir = write([silenceRow({ exit: { kind: "criterion-text", criterionSha256: sha } })])
    expect(() => loadReopenedCells(dir, features)).toThrow(
      /the criterion text changed under 1 reopened row\(s\); delete or re-confirm: term:xterm\/linux\/extensions\.osc702-version/,
    )
  })

  it("refuses a duplicate cell, an exit without its fence, and an empty witness list", () => {
    expect(() => loadReopenedCells(write([blinkRow(["s"]), blinkRow(["s"])]), features)).toThrow(/reopened twice/)
    expect(() =>
      loadReopenedCells(write([{ ...blinkRow(["s"]), exit: { kind: "remeasured", suiteIds: [] } }]), features),
    ).toThrow(/a remeasured exit names its suite ids/)
    expect(() => loadReopenedCells(write([{ ...blinkRow(["s"]), witnesses: [] }]), features)).toThrow(
      /witnesses must be non-empty/,
    )
  })

  it("refuses a public reason that names a seat, a hex id or an issue number, and a missing date", () => {
    for (const reason of ["withdrawn per @cto", "withdrawn by f58c5889", "see #33117", "see issue 33164"]) {
      expect(() => loadReopenedCells(write([{ ...silenceRow(), reason }]), features), reason).toThrow(
        /the public reason names a seat, an id or an issue number/,
      )
    }
    expect(() => loadReopenedCells(write([{ ...blinkRow(["s"]), reopenedOn: "today" }]), features)).toThrow(
      /reopenedOn must be YYYY-MM-DD/,
    )
  })

  // #33165 fixed the six criterion texts. Each terminal cell's stored result shows the DA1 fence answered, so its row
  // was deleted and the cell returns to Unsupported (@cto 767c9bcd). A multiplexer cell's silence may have stopped at
  // the hop and no run holds an outer command record, so its row is re-keyed to the new text (@cto 04bc641a).
  // Of the three remeasured sgr.blink rows, alacritty and ghostty exited on 2026-11-11: each cell was measured again
  // under suite 91038808c439 and its row was deleted in the placement commit that carried the deciding run (#33117).
  // iTerm2's row stays: its same-night run is open/capture-too-slow and decides nothing.
  // #38772 (@cto 31a78f3f) adds nine remeasured rows: the Unsupported grades the pre-455b028f1 DECRQSS decider gave an
  // attribute its reply left out, on Ghostty 1.3.1 (eight features) and iTerm2 3.6.11 on macOS 26.6.2 (sgr.bg.bright).
  // #38772 (@cto 94288a3f) adds sixteen more remeasured rows for 19 cells: an Unsupported graded by a method since ruled
  // invalid, or one a later run of the same app version and OS disagrees with (/hh/var/@dev2/38772-stale-proposed.tsv).
  // 28 rows reopen every cell-size grade whose own stored query was the bare `ESC ]776 BEL`, which rxvt-unicode
  // reads as a set, never a query; the probe now sends `ESC ]776;? BEL`. vterm graded the same bare query Supported
  // in every released-version run, so its one row carries a Supported grade: reopening withdraws a Supported grade
  // exactly as it withdraws an Unsupported one. Four more rows reopen the Supported 80/132-column grades of Kitty,
  // Ghostty, WezTerm and iTerm2, whose runs asked only ESC [ ?3$p and got 2; newer measured runs of each are Unsupported.
  // Sixteen rows came back on Dec 24 (#44175): each was deleted when a newer version answered the corrected question,
  // and 35 answers to the old one were published again for older versions and setups.
  // One row is new on Dec 25 (G2, #45920): screen's underline-colour reset was graded Unsupported while the setup
  // colour never reached the outer terminal, and the criterion text already says a failed setup gives no result and
  // does not make the reset Unsupported.
  // The joined file (#45920, @cpo/term 2026-12-25) holds both moves at once: G2's screen row is in, and ghostty-native's
  // osc776 row is out - the placed ghostty-native run d033a9c6 answers that query with a set, so the row was deleted in
  // the commit that placed it.
  // vt100-rust's clipboard row is new on Dec 25 (#45920, @cto da06f1c1): its runs asked only whether the mode is known.
  // Five screen rows (Kitty graphics query, OSC 701, 702, 776, 7770) left on Dec 26 (#45888, @cto f907c213): run 64ab7114
  // holds the same-run record of what was passed on, and a reading by hand found Screen itself silent.
  // Three app rows are new on Dec 28 (#45888, @cto 61e21c04): our older checks were wrong and newer runs use repaired ones.
  // Two rows are new on Dec 30 (#45888, @cto b265a4eb): a mode answer we never tried, and a click the library leaves to its app.
  // Four rows are new the same day (#34529): the text style xterm.js always answers the same, there, in VS Code and in
  // Cursor, and our own code counted as WezTerm’s library’s.
  // One row is new the same day (#34529): we printed the line already broken, so WezTerm couldn't join it again.
  // Two rows are new the same day (#34529): a wheel report five lines off in Warp, and cmux's number pad, which our
  // test asked without switching mode 1035 off.
  // iTerm2’s pixel mouse row left the same day: a repaired run answers it.
  // Eleven rows are new the same day (#34529): Nos that rested only on "I don’t know this mode", and WezTerm’s old
  // Yes for the cursor past the edge, which only asked for the position.
  // Five more: smooth scrolling was a Yes only because the mode can be switched on and off.
  // libvterm's two clipboard reads were answered by our own code.
  // tmux's 132 columns and iTerm2's OSC 5522 rested on "always off" alone.
  // 97 = 3 multiplexer + 94 remeasured.
  it("the committed file holds the 3 remaining multiplexer rows and 95 remeasured rows, all current (#34674 retired six tmux rows whose exit was met)", async () => {
    const content = join(import.meta.dirname, "..", "content")
    const { loadFeatures } = await import("@terminfo/catalog")
    const all = loadReopenedCells(content, loadFeatures(content))
    const byRun = (row: ReopenedCell) => row.witnesses.every(({ assertionIndex }) => assertionIndex === undefined)
    const [rows, unmeasured] = [all.filter((row) => !byRun(row)), all.filter(byRun)]
    expect(rows).toHaveLength(98)
    // #34529 (2026-12-30): 223 Untestable results no test decided: notes from the programs' source, or a test that couldn't see the effect.
    expect(new Set(unmeasured.map((row) => `${row.graded}/${row.exit.kind}`))).toEqual(
      new Set(["untestable/remeasured"]),
    )
    const perProgram: Record<string, number> = {}
    for (const { id, os } of unmeasured) perProgram[`${id}/${os}`] = (perProgram[`${id}/${os}`] ?? 0) + 1
    expect(perProgram).toEqual({
      "alacritty/linux": 23,
      "alacritty/macos": 23,
      "cmux/macos": 16,
      "com.microsoft.VSCode/macos": 8,
      "cursor/macos": 3,
      "ghostty/linux": 21,
      "ghostty/macos": 15,
      "kitty/linux": 8,
      "terminal-app/macos": 12,
      "warp/macos": 3,
      "wezterm/linux": 8,
      "wezterm/macos": 14,
      "xterm/linux": 22,
      "screen/linux": 29,
      "tmux/linux": 14,
      "herdr/linux": 2,
      "zellij/linux": 2,
    })
    // The set, not only the count: a wrong swap keeps the row count, one kind, one os and one reason, so the count
    // alone would stay green while the file names different cells (@dev/11 carve-out on the 34674 GO).
    expect(rows.map((row) => `${row.kind}/${row.id}/${row.os}/${row.featureId}`)).toEqual([
      "mux/screen/linux/editing.decrqcra",
      "mux/screen/linux/sgr.underline-color-reset",
      "term/iterm2/macos/sgr.blink",
      "term/ghostty/linux/sgr.overline",
      "term/ghostty/linux/sgr.underline-color-indexed",
      "term/ghostty/linux/sgr.underline-color-rgb",
      "term/ghostty/linux/sgr.underline.color",
      "term/ghostty/linux/sgr.underline.curly",
      "term/ghostty/linux/sgr.underline.dashed",
      "term/ghostty/linux/sgr.underline.dotted",
      "term/ghostty/linux/sgr.underline.double",
      "term/iterm2/macos/sgr.bg.bright",
      "term/warp/macos/extensions.osc104-reset-palette",
      "term/alacritty/linux/extensions.osc112-reset-cursor",
      "term/alacritty/linux/extensions.osc113-reset-pointer-fg",
      "term/iterm2/macos/extensions.osc113-reset-pointer-fg",
      "term/warp/macos/extensions.osc113-reset-pointer-fg",
      "term/alacritty/linux/extensions.osc114-reset-pointer-bg",
      "term/iterm2/macos/extensions.osc114-reset-pointer-bg",
      "term/warp/macos/extensions.osc114-reset-pointer-bg",
      "term/alacritty/linux/input.button-event-mouse",
      "term/ghostty/linux/input.button-event-mouse",
      "term/kitty/linux/input.button-event-mouse",
      "term/kitty/linux/input.kitty-click-events",
      "term/ghostty/linux/input.x10-mouse",
      "term/alacritty/linux/input.xtest-key",
      "term/kitty/linux/input.xtest-key",
      "mux/herdr/linux/extensions.osc776-cell-size",
      "mux/tmux/linux/extensions.osc776-cell-size",
      "lib/alacritty/linux/extensions.osc776-cell-size",
      "lib/ghostty/linux/extensions.osc776-cell-size",
      "lib/kitty/linux/extensions.osc776-cell-size",
      "lib/libvterm/linux/extensions.osc776-cell-size",
      "lib/vterm/linux/extensions.osc776-cell-size",
      "lib/vt100/linux/extensions.osc776-cell-size",
      "lib/vt100-rust/linux/extensions.osc776-cell-size",
      "lib/vt220/linux/extensions.osc776-cell-size",
      "lib/wezterm/linux/extensions.osc776-cell-size",
      "lib/xtermjs/linux/extensions.osc776-cell-size",
      "term/kitty/linux/modes.deccolm",
      "term/wezterm/linux/modes.deccolm",
      "term/iterm2/macos/modes.deccolm",
      "term/terminal-app/macos/extensions.osc113-reset-pointer-fg",
      "term/terminal-app/macos/extensions.osc114-reset-pointer-bg",
      "term/alacritty/linux/extensions.osc776-cell-size",
      "term/alacritty/linux/modes.alt-scroll-1007",
      "term/alacritty/macos/extensions.osc776-cell-size",
      "term/cmux/macos/extensions.osc776-cell-size",
      "term/com.microsoft.VSCode/macos/extensions.osc776-cell-size",
      "term/ghostty/linux/extensions.osc776-cell-size",
      "term/ghostty/linux/modes.deccolm",
      "term/ghostty/macos/extensions.osc776-cell-size",
      "term/iterm2/macos/extensions.osc776-cell-size",
      "term/kitty/linux/extensions.osc776-cell-size",
      "term/terminal-app/macos/extensions.osc776-cell-size",
      "term/warp/macos/extensions.osc776-cell-size",
      "term/wezterm/linux/extensions.osc776-cell-size",
      "term/wezterm/macos/extensions.osc776-cell-size",
      "term/xterm/linux/extensions.osc776-cell-size",
      "mux/zellij/linux/extensions.osc776-cell-size",
      "lib/vt100-rust/linux/extensions.osc5522-clipboard",
      "term/xterm/linux/input.csi-u",
      "term/kitty/linux/input.pixel-mouse",
      "term/xterm/linux/device.xtgetxres",
      "term/com.microsoft.VSCode/macos/sgr.underline.double",
      "term/iterm2/macos/cursor.reverse-wrap",
      "term/terminal-app/macos/cursor.reverse-wrap",
      "lib/kitty/linux/extensions.osc52-read",
      "lib/kitty/linux/extensions.osc52-clipboard",
      "lib/xtermjs/linux/device.decrqss",
      "lib/wezterm/linux/reset.method",
      "term/com.microsoft.VSCode/macos/device.decrqss",
      "term/cursor/macos/device.decrqss",
      "term/wezterm/linux/extensions.reflow",
      "term/warp/macos/input.xtest-wheel",
      "mux/tmux/linux/modes.decsclm",
      "term/alacritty/linux/modes.decsclm",
      "term/alacritty/linux/modes.reverse-video",
      "term/alacritty/linux/modes.synchronized-output",
      "term/alacritty/macos/modes.decsclm",
      "term/com.microsoft.VSCode/macos/modes.decsclm",
      "term/kitty/linux/modes.decsclm",
      "term/wezterm/linux/cursor.cup-boundaries",
      "term/wezterm/linux/modes.decsclm",
      "term/wezterm/macos/modes.decsclm",
      "term/xterm/linux/modes.synchronized-output",
      "mux/herdr/linux/modes.decsclm",
      "term/cmux/macos/modes.decsclm",
      "term/ghostty/linux/modes.decsclm",
      "term/ghostty/macos/modes.decsclm",
      "term/xterm/linux/modes.decsclm",
      "lib/libvterm/linux/extensions.osc52-read",
      "lib/libvterm/linux/extensions.osc52-clipboard",
      "mux/tmux/linux/modes.deccolm",
      "term/iterm2/macos/extensions.osc5522-clipboard",
      "term/conhost/windows/extensions.osc710-font-normal",
      "lib/ghostty-native/linux/extensions.kitty-keyboard",
      "lib/ghostty-native/linux/extensions.kitty-keyboard.disambiguate",
    ])
    const criterion = rows.filter((row) => row.exit.kind === "criterion-text")
    expect(criterion).toHaveLength(2)
    expect(new Set(criterion.map((row) => row.kind))).toEqual(new Set(["mux"]))
    expect(new Set(criterion.map((row) => row.reason))).toEqual(
      new Set([
        "The multiplexer may have blocked the question or the answer; it gets measured again",
        "The colored underline didn’t get through the multiplexer, so there was nothing to reset",
      ]),
    )
    expect(rows.filter((row) => row.exit.kind === "remeasured").map((row) => `${row.id}/${row.featureId}`)).toEqual([
      "iterm2/sgr.blink",
      "ghostty/sgr.overline",
      "ghostty/sgr.underline-color-indexed",
      "ghostty/sgr.underline-color-rgb",
      "ghostty/sgr.underline.color",
      "ghostty/sgr.underline.curly",
      "ghostty/sgr.underline.dashed",
      "ghostty/sgr.underline.dotted",
      "ghostty/sgr.underline.double",
      "iterm2/sgr.bg.bright",
      "warp/extensions.osc104-reset-palette",
      "alacritty/extensions.osc112-reset-cursor",
      "alacritty/extensions.osc113-reset-pointer-fg",
      "iterm2/extensions.osc113-reset-pointer-fg",
      "warp/extensions.osc113-reset-pointer-fg",
      "alacritty/extensions.osc114-reset-pointer-bg",
      "iterm2/extensions.osc114-reset-pointer-bg",
      "warp/extensions.osc114-reset-pointer-bg",
      "alacritty/input.button-event-mouse",
      "ghostty/input.button-event-mouse",
      "kitty/input.button-event-mouse",
      "kitty/input.kitty-click-events",
      "ghostty/input.x10-mouse",
      "alacritty/input.xtest-key",
      "kitty/input.xtest-key",
      "herdr/extensions.osc776-cell-size",
      "tmux/extensions.osc776-cell-size",
      "alacritty/extensions.osc776-cell-size",
      "ghostty/extensions.osc776-cell-size",
      "kitty/extensions.osc776-cell-size",
      "libvterm/extensions.osc776-cell-size",
      "vterm/extensions.osc776-cell-size",
      "vt100/extensions.osc776-cell-size",
      "vt100-rust/extensions.osc776-cell-size",
      "vt220/extensions.osc776-cell-size",
      "wezterm/extensions.osc776-cell-size",
      "xtermjs/extensions.osc776-cell-size",
      "kitty/modes.deccolm",
      "wezterm/modes.deccolm",
      "iterm2/modes.deccolm",
      "terminal-app/extensions.osc113-reset-pointer-fg",
      "terminal-app/extensions.osc114-reset-pointer-bg",
      "alacritty/extensions.osc776-cell-size",
      "alacritty/modes.alt-scroll-1007",
      "alacritty/extensions.osc776-cell-size",
      "cmux/extensions.osc776-cell-size",
      "com.microsoft.VSCode/extensions.osc776-cell-size",
      "ghostty/extensions.osc776-cell-size",
      "ghostty/modes.deccolm",
      "ghostty/extensions.osc776-cell-size",
      "iterm2/extensions.osc776-cell-size",
      "kitty/extensions.osc776-cell-size",
      "terminal-app/extensions.osc776-cell-size",
      "warp/extensions.osc776-cell-size",
      "wezterm/extensions.osc776-cell-size",
      "wezterm/extensions.osc776-cell-size",
      "xterm/extensions.osc776-cell-size",
      "zellij/extensions.osc776-cell-size",
      "vt100-rust/extensions.osc5522-clipboard",
      "xterm/input.csi-u",
      "kitty/input.pixel-mouse",
      "xterm/device.xtgetxres",
      "com.microsoft.VSCode/sgr.underline.double",
      "iterm2/cursor.reverse-wrap",
      "terminal-app/cursor.reverse-wrap",
      "kitty/extensions.osc52-read",
      "kitty/extensions.osc52-clipboard",
      "xtermjs/device.decrqss",
      "wezterm/reset.method",
      "com.microsoft.VSCode/device.decrqss",
      "cursor/device.decrqss",
      "wezterm/extensions.reflow",
      "warp/input.xtest-wheel",
      "tmux/modes.decsclm",
      "alacritty/modes.decsclm",
      "alacritty/modes.reverse-video",
      "alacritty/modes.synchronized-output",
      "alacritty/modes.decsclm",
      "com.microsoft.VSCode/modes.decsclm",
      "kitty/modes.decsclm",
      "wezterm/cursor.cup-boundaries",
      "wezterm/modes.decsclm",
      "wezterm/modes.decsclm",
      "xterm/modes.synchronized-output",
      "herdr/modes.decsclm",
      "cmux/modes.decsclm",
      "ghostty/modes.decsclm",
      "ghostty/modes.decsclm",
      "xterm/modes.decsclm",
      "libvterm/extensions.osc52-read",
      "libvterm/extensions.osc52-clipboard",
      "tmux/modes.deccolm",
      "iterm2/extensions.osc5522-clipboard",
      "conhost/extensions.osc710-font-normal",
      "ghostty-native/extensions.kitty-keyboard",
      "ghostty-native/extensions.kitty-keyboard.disambiguate",
    ])
    for (const row of rows) {
      expect(publicReopenedReason(row), cellLabel(row)).not.toMatch(/@|\b[0-9a-f]{7,}\b|#\d|\b\d{5}\b/)
    }
  })
})
