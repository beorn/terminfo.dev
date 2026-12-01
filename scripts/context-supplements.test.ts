/**
 * @failure A read-allowed supplement run renames its terminal's context key, adds a context, or changes any cell
 *   other than its two declared ids; or a no-reply under a setting the terminal may silently ignore is published as
 *   unsupported. A truecolor-on Screen run (#33151) changes a decided default cell's status, notes a cell it did not
 *   decide, or a mux run with an undeclared config reads as the default context.
 * @level l2
 * @consumer projectResults, the one selection the site, write-selection and the project map read (33119).
 * @testonly none
 */
import { describe, expect, it, vi } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import type { ProbeResult, ProbeSuiteManifest } from "@terminfo/probe-defs"
import { initializeRunDraft } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import {
  checkSupplement,
  CLIPBOARD_READ_ALLOWED_KEY,
  MUX_DEFAULT_CONFIG,
  parseAlacrittyReadAllowedConfig,
  parseXtermReadAllowedReply,
  READ_ALLOWED,
  SCREEN_TRUECOLOR_CONFIG,
  SET_TITLES_ON,
  supplementOf,
  TMUX_SET_TITLES_CONFIG,
  TRUECOLOR_ON,
} from "../docs/data/context-supplements.ts"
import { projectResults } from "../docs/data/selected-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import * as currentResults from "../docs/data/current-results.ts"
import { loadFullProbes } from "../docs/data/probes.data.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"

const READ = "extensions.osc52-read"
const ROUND_TRIP = "extensions.osc52-clipboard"
const FG = "sgr.fg.truecolor"
const BG = "sgr.bg.truecolor"
const TRUECOLOR = "extensions.truecolor"
const ids = [READ, ROUND_TRIP, "sgr.bold", "sgr.italic", FG, BG, TRUECOLOR]
const suite: ProbeSuiteManifest & { schemaVersion: 4 } = {
  schemaVersion: 4,
  probeHash: "supplement-suite",
  sourceRevision: "1".repeat(40),
  generatedAt: "2026-11-10T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds: ids,
  probes: { term: [], lib: [], mux: [] },
}
const at = "2026-11-10T05:00:00.000Z"
const attempt = { scope: "probe" as const, startedAt: at }

type Measured = Record<string, "supported" | "unsupported" | "probe-invalid" | "declared-untestable">

/** One schema-4 run of `app` on Linux: every id an untouched TODO except the measured ones. */
function run(
  app: string,
  runId: string,
  measured: Measured,
  permissions: string | null,
  measuredAt = at,
  mux?: { config: string },
  catalog: { ids: string[]; suite: ProbeSuiteManifest & { schemaVersion: 4 } } = { ids, suite },
  extraRawReplies: Readonly<Record<string, string>> = {},
) {
  const kind = mux ? "mux" : "term"
  const draft = initializeRunDraft({
    runId,
    sourceRevision: suite.sourceRevision!,
    manifest: catalog.suite,
    source: { kind: "live" },
    intendedSubject: { kind, id: app },
  })
  draft.subject = {
    kind,
    id: app,
    version: mux ? "5.0.2" : "1.0.0",
    os: "linux",
    osVersion: "7.0.0",
    outerTerminal: mux ? "kitty" : null,
    mux: mux ? app : null,
    config: mux ? mux.config : permissions ? `${app} --allow-read bun collector` : `${app} bun collector`,
    permissions,
  }
  draft.identity = "verified"
  draft.measuredAt = measuredAt
  draft.origin = { kind: "collector" }
  const entries = Object.entries(measured)
  draft.rawReplies = {
    ...Object.fromEntries(entries.map(([id]) => [id, UNANSWERED_QUERY])),
    ...extraRawReplies,
  }
  draft.results = catalog.ids.map((featureId): ProbeResult => {
    const index = entries.findIndex(([id]) => id === featureId)
    const status = measured[featureId]
    if (!status) return { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason: "Not run" }
    if (status === "declared-untestable") {
      return {
        featureId,
        status: "untestable",
        criterionBranch: "headless-observable-review",
        attempt: { scope: "none" },
        tests: [{ id: "declared-untestable", status: "untestable", attempt, reason: "declared fixture reason" }],
      }
    }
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
        expected: "ACK",
        observed: status === "supported" ? "ACK" : "NO",
      })),
    }),
    catalog.ids,
    new Map([[catalog.suite.probeHash, catalog.suite]]),
  )
}

const project = (runs: ReturnType<typeof run>[]) => projectResults(runs, ids, { currentProbeHash: suite.probeHash }, [])
const projectWith = (runs: ReturnType<typeof run>[], catalog: string[]) =>
  projectResults(runs, catalog, { currentProbeHash: suite.probeHash }, [])

// The matrix uses data.meta, not the recorded subject's config detail. Historical empty-config
// runs must keep their plain label; otherwise enabling the fixture silently changes the default claim.
it.each([
  ["tmux: focus-events on", "tmux (focus-events on; default off)"],
  ["/out/mux-empty.conf", "tmux"],
])("labels the measured tmux fixture %s in the matrix metadata", async (config, label) => {
  const projection = project([run("tmux", "label-run", { "sgr.bold": "supported" }, null, at, { config: config! })])
  const source = vi.spyOn(currentResults, "loadCurrentResults").mockResolvedValue({
    projection,
  } as Awaited<ReturnType<typeof currentResults.loadCurrentResults>>)
  try {
    expect((await loadFullProbes()).meta.tmux?.label).toBe(label)
  } finally {
    source.mockRestore()
  }
})

describe("read-allowed supplement (33119)", () => {
  const allowed = READ_ALLOWED.permissions!.kitty!
  const base = run("kitty", "default-run", { "sgr.bold": "supported" }, null)
  const supplement = run("kitty", "supplement-run", { [READ]: "supported", [ROUND_TRIP]: "unsupported" }, allowed)

  it("keeps every context key, version and other cell byte-identical", () => {
    const without = project([base])
    const withIt = project([base, supplement])
    expect(Object.keys(withIt.contexts)).toEqual(Object.keys(without.contexts))
    expect(Object.keys(withIt.contexts)).toEqual(["term:kitty"])
    expect(JSON.stringify(withIt.versions)).toBe(JSON.stringify(without.versions))
    const before = without.contexts["term:kitty"]!
    const after = withIt.contexts["term:kitty"]!
    for (const id of ids.filter((id) => !READ_ALLOWED.featureIds.includes(id))) {
      expect(JSON.stringify(after.cells[id]), id).toBe(JSON.stringify(before.cells[id]))
    }
    expect(after.subject).toEqual(before.subject)
  })

  it("fills the two open cells with the supplement's own run id and qualifier", () => {
    const context = project([base, supplement]).contexts["term:kitty"]!
    for (const [id, status] of [
      [READ, "supported"],
      [ROUND_TRIP, "unsupported"],
    ] as const) {
      const cell = context.cells[id]!
      expect(cell.origin).toEqual({ runId: "supplement-run", resultId: id })
      expect(cell.result.status).toBe(status)
      expect(cell.supplement).toEqual({
        name: "read-allowed",
        qualifier: "with clipboard read allowed",
        runId: "supplement-run",
        declaredDefault: READ_ALLOWED.declaredDefaults.kitty,
        filled: true,
      })
    }
    expect(context.contributingRunIds).toEqual(["default-run", "supplement-run"])
  })

  it("publishes the filled cell from the supplement's own run, with its marker", () => {
    const published = publicResults(project([base, supplement]), new Map()).projection.contexts["term:kitty"]!
    expect(published.featureResults[READ]).toMatchObject({
      status: "supported",
      origin: { runId: "supplement-run", resultId: READ },
      supplement: { qualifier: "with clipboard read allowed", filled: true },
    })
    expect(published.featureResults["sgr.bold"]?.supplement).toBeUndefined()
    expect(Object.keys(published.sources)).toEqual(["default-run", "supplement-run"])
  })

  it("joins the default context's history, never versions", () => {
    const projection = project([base, supplement])
    expect(projection.history["term:kitty"]?.map((version) => version.runId)).toEqual(["default-run", "supplement-run"])
    expect(projection.versions["term:kitty"]?.map((version) => version.runId)).toEqual(["default-run"])
  })

  it("never touches a decided default cell", () => {
    const decided = run("kitty", "default-run", { [READ]: "unsupported" }, null)
    const context = project([decided, supplement]).contexts["term:kitty"]!
    expect(context.cells[READ]?.origin.runId).toBe("default-run")
    expect(context.cells[READ]?.supplement).toBeUndefined()
    expect(context.cells[ROUND_TRIP]?.origin.runId).toBe("supplement-run")
  })

  it("leaves a silently-ignoring terminal's no-reply open when no read-back is recorded, and takes its reply", () => {
    const xterm = run("xterm", "xterm-default", {}, null)
    const silent = run("xterm", "xterm-allow", { [READ]: "unsupported", [ROUND_TRIP]: "supported" }, allowed)
    const context = project([xterm, silent]).contexts["term:xterm"]!
    expect(context.cells[READ]?.origin.runId).toBe("xterm-default")
    expect(context.cells[READ]?.result.status).toBe("probe-todo")
    expect(context.cells[READ]?.supplement).toMatchObject({
      runId: "xterm-allow",
      filled: false,
      open: "read allowed by setting, not proved in force",
    })
    expect(context.cells[ROUND_TRIP]?.origin.runId).toBe("xterm-allow")
    expect(context.cells[ROUND_TRIP]?.result.status).toBe("supported")
  })

  it("decides Unsupported when the same launch records an in-force read-back and keeps the cell open on a missing or contrary read-back (#33134)", () => {
    const xtermBase = run("xterm", "xterm-default", {}, null)
    const xtermInForceRaw =
      "\x1b]61;GetIconTitle,GetWinTitle,SetXprop,GetChecksum\x1b\\\x1b[?64;1;2;6;9;15;16;17;18;21;22;28;29c"
    const xtermInForce = run(
      "xterm",
      "xterm-allow-in-force",
      { [READ]: "unsupported" },
      allowed,
      at,
      undefined,
      { ids, suite },
      {
        [CLIPBOARD_READ_ALLOWED_KEY]: JSON.stringify(
          parseXtermReadAllowedReply({
            reason: "reply",
            raw: xtermInForceRaw,
            rawBase64: Buffer.from(xtermInForceRaw).toString("base64"),
          }),
        ),
      },
    )
    const xtermDecided = project([xtermBase, xtermInForce]).contexts["term:xterm"]!
    expect(xtermDecided.cells[READ]?.origin.runId).toBe("xterm-allow-in-force")
    expect(xtermDecided.cells[READ]?.result.status).toBe("unsupported")
    expect(xtermDecided.cells[READ]?.supplement).toEqual({
      name: "read-allowed",
      qualifier: "with clipboard read allowed",
      runId: "xterm-allow-in-force",
      declaredDefault: READ_ALLOWED.declaredDefaults.xterm,
      filled: true,
    })

    const xtermContraryRaw =
      "\x1b]61;GetIconTitle,GetWinTitle,SetXprop,GetSelection,SetSelection,GetChecksum\x1b\\\x1b[?64;1;2;6;9;15;16;17;18;21;22;28;29c"
    const xtermContrary = run(
      "xterm",
      "xterm-allow-contrary",
      { [READ]: "unsupported" },
      allowed,
      at,
      undefined,
      { ids, suite },
      {
        [CLIPBOARD_READ_ALLOWED_KEY]: JSON.stringify(
          parseXtermReadAllowedReply({
            reason: "reply",
            raw: xtermContraryRaw,
            rawBase64: Buffer.from(xtermContraryRaw).toString("base64"),
          }),
        ),
      },
    )
    const xtermOpen = project([xtermBase, xtermContrary]).contexts["term:xterm"]!
    expect(xtermOpen.cells[READ]?.origin.runId).toBe("xterm-default")
    expect(xtermOpen.cells[READ]?.result.status).toBe("probe-todo")
    expect(xtermOpen.cells[READ]?.supplement).toEqual({
      name: "read-allowed",
      qualifier: "with clipboard read allowed",
      runId: "xterm-allow-contrary",
      declaredDefault: READ_ALLOWED.declaredDefaults.xterm,
      filled: false,
      open: "read allowed by setting, not proved in force (OSC 61 ; allowWindowOps ST lists GetSelection in disallowedWindowOps: GetIconTitle,GetWinTitle,SetXprop,GetSelection,SetSelection,GetChecksum)",
    })

    const alacrittyBase = run("alacritty", "alacritty-default", {}, null)
    const alacrittyInForce = run(
      "alacritty",
      "alacritty-allow-in-force",
      { [READ]: "unsupported", [ROUND_TRIP]: "supported" },
      allowed,
      at,
      undefined,
      { ids, suite },
      {
        [CLIPBOARD_READ_ALLOWED_KEY]: JSON.stringify(
          parseAlacrittyReadAllowedConfig({
            socket: "/tmp/Alacritty-:0-150.sock",
            exitStatus: 0,
            stdout: JSON.stringify({ terminal: { osc52: "copypaste", shell: null } }),
            stderr: "",
          }),
        ),
      },
    )
    const alacrittyDecided = project([alacrittyBase, alacrittyInForce]).contexts["term:alacritty"]!
    expect(alacrittyDecided.cells[READ]?.origin.runId).toBe("alacritty-allow-in-force")
    expect(alacrittyDecided.cells[READ]?.result.status).toBe("unsupported")
    expect(alacrittyDecided.cells[READ]?.supplement).toEqual({
      name: "read-allowed",
      qualifier: "with clipboard read allowed",
      runId: "alacritty-allow-in-force",
      declaredDefault: READ_ALLOWED.declaredDefaults.alacritty,
      filled: true,
    })

    const alacrittyContrary = run(
      "alacritty",
      "alacritty-allow-contrary",
      { [READ]: "unsupported" },
      allowed,
      at,
      undefined,
      { ids, suite },
      {
        [CLIPBOARD_READ_ALLOWED_KEY]: JSON.stringify(
          parseAlacrittyReadAllowedConfig({
            socket: "/tmp/Alacritty-:0-150.sock",
            exitStatus: 0,
            stdout: JSON.stringify({ terminal: { osc52: "onlycopy", shell: null } }),
            stderr: "",
          }),
        ),
      },
    )
    const alacrittyOpen = project([alacrittyBase, alacrittyContrary]).contexts["term:alacritty"]!
    expect(alacrittyOpen.cells[READ]?.origin.runId).toBe("alacritty-default")
    expect(alacrittyOpen.cells[READ]?.result.status).toBe("probe-todo")
    expect(alacrittyOpen.cells[READ]?.supplement).toEqual({
      name: "read-allowed",
      qualifier: "with clipboard read allowed",
      runId: "alacritty-allow-contrary",
      declaredDefault: READ_ALLOWED.declaredDefaults.alacritty,
      filled: false,
      open: "read allowed by setting, not proved in force (alacritty msg get-config -w -1 reported terminal.osc52 = OnlyCopy, expected CopyPaste)",
    })
  })

  // 33324: a non-mux no-reply publishes probe-invalid, never unsupported, so this is the case notInForce exists for.
  it("leaves a silently-ignoring terminal's probe-invalid no-reply open with the not-in-force reason", () => {
    const alacritty = run("alacritty", "alacritty-default", {}, null)
    const silent = run(
      "alacritty",
      "alacritty-allow",
      { [READ]: "probe-invalid", [ROUND_TRIP]: "probe-invalid" },
      allowed,
    )
    const context = project([alacritty, silent]).contexts["term:alacritty"]!
    for (const id of [READ, ROUND_TRIP]) {
      expect(context.cells[id]?.origin.runId).toBe("alacritty-default")
      expect(context.cells[id]?.result.status).toBe("probe-todo")
      expect(context.cells[id]?.supplement).toEqual({
        name: "read-allowed",
        qualifier: "with clipboard read allowed",
        runId: "alacritty-allow",
        declaredDefault: READ_ALLOWED.declaredDefaults.alacritty,
        filled: false,
        open: READ_ALLOWED.notInForce,
      })
    }
  })

  it("leaves a probe-invalid result on an app that never ignores the setting unmarked", () => {
    const silent = run("kitty", "kitty-allow", { [READ]: "probe-invalid" }, allowed)
    const context = project([base, silent]).contexts["term:kitty"]!
    expect(context.cells[READ]?.origin.runId).toBe("default-run")
    expect(context.cells[READ]?.supplement).toBeUndefined()
  })

  it("reads only the declared ids, and the newest supplement run wins", () => {
    const stray = run(
      "kitty",
      "old-supplement",
      { [READ]: "unsupported", "sgr.italic": "supported" },
      allowed,
      "2026-11-09T05:00:00.000Z",
    )
    const context = project([base, stray, supplement]).contexts["term:kitty"]!
    expect(context.cells["sgr.italic"]?.origin.runId).toBe("default-run")
    expect(context.cells[READ]?.origin.runId).toBe("supplement-run")
  })

  it("treats a run with undeclared permissions as an ordinary context (the split is what keeps keys)", () => {
    const other = run("kitty", "other-run", { [READ]: "supported" }, "clipboard: read=deny,write=allow")
    const keys = Object.keys(project([base, other]).contexts)
    expect(keys).toHaveLength(2)
    expect(keys.every((key) => key.startsWith("term:kitty@"))).toBe(true)
  })

  it("fills nothing without a default context to supplement", () => {
    const projection = project([supplement])
    expect(Object.keys(projection.contexts)).toEqual([])
    expect(projection.versions).toEqual({})
  })

  it("pairs each supplement to its own collection pass when multiple default contexts exist across passes (@cto 336112d9)", () => {
    const revA = "a".repeat(40)
    const revB = "b".repeat(40)
    const passA: ProbeSuiteManifest & { schemaVersion: 4 } = {
      ...suite,
      probeHash: "suite-pass-a",
      sourceRevision: revA,
    }
    const passB: ProbeSuiteManifest & { schemaVersion: 4 } = {
      ...suite,
      probeHash: "suite-pass-b",
      sourceRevision: revB,
    }
    const baseA = {
      ...run("alacritty", "default-a", { "sgr.bold": "supported" }, null, "2026-11-20T05:00:00.000Z", undefined, {
        ids,
        suite: passA,
      }),
      sourceRevision: revA,
    }
    const baseAWithCfg = { ...baseA, subject: { ...baseA.subject, config: "alacritty /nix/store/old-runner" } }
    const suppA = {
      ...run("alacritty", "supp-a", { [ROUND_TRIP]: "supported" }, allowed, "2026-11-20T05:05:00.000Z", undefined, {
        ids,
        suite: passA,
      }),
      sourceRevision: revA,
    }
    const baseB = {
      ...run("alacritty", "default-b", { "sgr.bold": "supported" }, null, "2026-11-25T07:00:00.000Z", undefined, {
        ids,
        suite: passB,
      }),
      sourceRevision: revB,
    }
    const baseBWithCfg = { ...baseB, subject: { ...baseB.subject, config: "alacritty /nix/store/new-runner" } }
    const suppB = {
      ...run(
        "alacritty",
        "supp-b",
        { [ROUND_TRIP]: "supported", [READ]: "supported" },
        allowed,
        "2026-11-25T07:05:00.000Z",
        undefined,
        { ids, suite: passB },
      ),
      sourceRevision: revB,
    }
    const logs: string[] = []
    const projection = projectResults(
      [baseAWithCfg, suppA, baseBWithCfg, suppB],
      ids,
      { currentProbeHash: passB.probeHash, log: (line) => logs.push(line) },
      [],
    )
    expect(logs.filter((l) => l.includes("it fills nothing"))).toEqual([])
    const entries = Object.values(projection.contexts)
    expect(entries).toHaveLength(2)
    const ctxA = entries.find((e) => e.subject?.config === "alacritty /nix/store/old-runner")!
    const ctxB = entries.find((e) => e.subject?.config === "alacritty /nix/store/new-runner")!
    expect(ctxA.cells[ROUND_TRIP]?.origin.runId).toBe("supp-a")
    expect(ctxB.cells[ROUND_TRIP]?.origin.runId).toBe("supp-b")
    expect(ctxB.cells[READ]?.origin.runId).toBe("supp-b")
  })

  it("still logs loudly and fills nothing when two default contexts exist in the SAME pass (@cto 336112d9)", () => {
    const base1 = run("ghostty", "default-1", { "sgr.bold": "supported" }, null)
    const base1Cfg = { ...base1, subject: { ...base1.subject, config: "ghostty --flag-a" } }
    const base2 = run("ghostty", "default-2", { "sgr.bold": "supported" }, null)
    const base2Cfg = { ...base2, subject: { ...base2.subject, config: "ghostty --flag-b" } }
    const ambiguous = run("ghostty", "supp-ambig", { [READ]: "supported" }, allowed)
    const logs: string[] = []
    const projection = projectResults(
      [base1Cfg, base2Cfg, ambiguous],
      ids,
      { currentProbeHash: suite.probeHash, log: (line) => logs.push(line) },
      [],
    )
    expect(
      logs.some((l) => l.includes("supplement supp-ambig (read-allowed) has 2 default contexts; it fills nothing")),
    ).toBe(true)
    for (const entry of Object.values(projection.contexts)) {
      expect(entry.cells[READ]?.origin.runId).not.toBe("supp-ambig")
    }
  })
})

/** One Linux Screen run through Kitty, recording `config` as its mux config. */
const screen = (runId: string, measured: Measured, config: string, measuredAt = at) =>
  run("screen", runId, measured, null, measuredAt, { config })

describe("truecolor-on supplement (33151)", () => {
  const base = run(
    "screen",
    "screen-default",
    { [FG]: "unsupported", [BG]: "unsupported", "sgr.bold": "supported" },
    null,
    at,
    {
      config: MUX_DEFAULT_CONFIG,
    },
  )
  const truecolor = screen(
    "screen-truecolor",
    { [FG]: "supported", [BG]: "unsupported", [TRUECOLOR]: "supported" },
    SCREEN_TRUECOLOR_CONFIG,
  )

  it("keys the Screen run on its recorded config, never on permissions", () => {
    expect(supplementOf(truecolor.subject)).toBe(TRUECOLOR_ON)
    expect(supplementOf(base.subject)).toBeUndefined()
    // A term run whose config happens to equal the Screen value is not a supplement: Apps key on permissions only.
    expect(
      supplementOf({ kind: "term", id: "screen", os: "linux", config: SCREEN_TRUECOLOR_CONFIG, permissions: null }),
    ).toBeUndefined()
  })

  it("keeps the context keys and every other cell, and never changes a decided cell's status", () => {
    const without = project([base])
    const withIt = project([base, truecolor])
    expect(Object.keys(withIt.contexts)).toEqual(Object.keys(without.contexts))
    const key = Object.keys(withIt.contexts)[0]!
    const before = without.contexts[key]!
    const after = withIt.contexts[key]!
    for (const id of ids.filter((id) => !TRUECOLOR_ON.featureIds.includes(id))) {
      expect(JSON.stringify(after.cells[id]), id).toBe(JSON.stringify(before.cells[id]))
    }
    for (const id of [FG, BG]) {
      expect(after.cells[id]?.origin.runId, id).toBe("screen-default")
      expect(after.cells[id]?.result, id).toEqual(before.cells[id]?.result)
    }
  })

  it("notes the decided rows with the supplement's own status, run and declared default", () => {
    const key = Object.keys(project([base]).contexts)[0]!
    const cells = project([base, truecolor]).contexts[key]!.cells
    const marker = {
      name: "truecolor-on",
      qualifier: "with truecolor on",
      runId: "screen-truecolor",
      declaredDefault: TRUECOLOR_ON.declaredDefaults.screen,
      filled: false,
    }
    expect(cells[FG]?.supplement).toEqual({ ...marker, noted: "supported" })
    expect(cells[BG]?.supplement).toEqual({ ...marker, noted: "unsupported" })
    // The open DECRQSS row is filled as any open cell is, from the supplement's own run.
    expect(cells[TRUECOLOR]?.origin.runId).toBe("screen-truecolor")
    expect(cells[TRUECOLOR]?.supplement).toMatchObject({ name: "truecolor-on", filled: true })
  })

  it("adds no marker when no supplement run answered", () => {
    const key = Object.keys(project([base]).contexts)[0]!
    const cells = project([base]).contexts[key]!.cells
    expect(cells[FG]?.supplement).toBeUndefined()
    expect(cells[TRUECOLOR]?.supplement).toBeUndefined()
  })

  it("refuses a Linux mux run whose config is neither the default nor a declared supplement", () => {
    const stray = screen("screen-stray", { [FG]: "supported" }, "/out/mux-other.conf")
    expect(() => project([base, stray])).toThrow(
      'screen-stray: mux screen records config "/out/mux-other.conf", which is neither the default /out/mux-empty.conf nor a declared context supplement',
    )
  })

  it("refuses a supplement that declares both or neither recorded field, by name", () => {
    expect(() => checkSupplement({ ...TRUECOLOR_ON, permissions: { screen: "x" } })).toThrow(
      "Context supplement truecolor-on must declare exactly one of permissions or config; it declares both",
    )
    const { config: _config, ...neither } = TRUECOLOR_ON
    expect(() => checkSupplement(neither)).toThrow(
      "Context supplement truecolor-on must declare exactly one of permissions or config; it declares neither",
    )
    expect(() => checkSupplement(READ_ALLOWED)).not.toThrow()
  })
})

/**
 * #32593 (@cto 33919 condition 2, re-ruled as (a)): the default tmux row is a declared untestable, and the
 * set-titles supplement notes that decision so the one run that can decide it fills the cell. notesDecided is a
 * property of the whole supplement, so this also proves the flag cannot reach any other row: the supplement
 * declares one id, and a decided row outside it keeps its status and gains no marker.
 */
describe.each([
  [TMUX_SET_TITLES_CONFIG, "tmux: focus-events on", MUX_DEFAULT_CONFIG],
  ['tmux: set-titles on; set-titles-string "#T"', MUX_DEFAULT_CONFIG, "tmux: focus-events on"],
])("set-titles-on supplement (32593), %s", (config, defaultConfig, otherConfig) => {
  const OSC = "extensions.osc22-pointer"
  const muxCatalog = { ids: [OSC, "sgr.bold"], suite: { ...suite, catalogIds: [OSC, "sgr.bold"] } }
  const base = run(
    "tmux",
    "tmux-default",
    { [OSC]: "declared-untestable", "sgr.bold": "supported" },
    null,
    at,
    { config: defaultConfig! },
    muxCatalog,
  )
  const supplement = run("tmux", "tmux-set-titles", { [OSC]: "unsupported" }, null, at, { config }, muxCatalog)

  it("joins only its recorded default when legacy and focus-enabled defaults coexist", () => {
    const other = run(
      "tmux",
      "tmux-other-default",
      { [OSC]: "declared-untestable" },
      null,
      at,
      { config: otherConfig! },
      muxCatalog,
    )
    const contexts = Object.values(projectWith([base, other, supplement], muxCatalog.ids).contexts)
    expect(contexts).toHaveLength(2)
    expect(contexts.find((entry) => entry.subject?.config === defaultConfig)?.cells[OSC]?.origin.runId).toBe(
      "tmux-set-titles",
    )
    expect(contexts.find((entry) => entry.subject?.config === otherConfig)?.cells[OSC]?.origin.runId).toBe(
      "tmux-other-default",
    )
  })

  it("declares exactly one row, and only the set-titles config is its run", () => {
    expect(SET_TITLES_ON.featureIds).toEqual([OSC])
    expect(SET_TITLES_ON.notesDecided).toBe(true)
    expect(supplementOf(base.subject)).toBeUndefined()
    expect(supplementOf(supplement.subject)).toBe(SET_TITLES_ON)
  })

  it("fills the decided untestable cell from the supplement's own run, and no other decided cell", () => {
    const key = Object.keys(projectWith([base], muxCatalog.ids).contexts)[0]!
    const before = projectWith([base], muxCatalog.ids).contexts[key]!
    expect(before.cells[OSC]?.result.status).toBe("untestable")
    const after = projectWith([base, supplement], muxCatalog.ids).contexts[key]!
    expect(after.cells[OSC]?.origin.runId).toBe("tmux-set-titles")
    expect(after.cells[OSC]?.result.status).toBe("unsupported")
    expect(after.cells[OSC]?.supplement).toMatchObject({ name: "set-titles-on", filled: true })
    // sgr.bold is decided in the base run and is not one of the supplement's ids: status, origin and marker hold.
    expect(after.cells["sgr.bold"]?.result).toEqual(before.cells["sgr.bold"]?.result)
    expect(after.cells["sgr.bold"]?.origin.runId).toBe("tmux-default")
    expect(after.cells["sgr.bold"]?.supplement).toBeUndefined()
  })
})
