/**
 * @failure A refused parent leaves its child reading Untestable, a child derives from a parent that is open, invalid,
 *   missing, Supported, reopened, itself derived or refused only by a query's silence (#38772, @cto b1a8ecea), a derived cell looks like a direct measurement, or a Supported
 *   child under a refused parent passes silently.
 * @level l2
 * @consumer projectResults and publicResults, the one selection every site page, census and script reads (33019).
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import type { ProbeResult, ProbeSuiteManifest } from "@terminfo/probe-defs"
import { initializeRunDraft } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import {
  DERIVED_UNSUPPORTED,
  gradeOsc52Clipboard,
  pasteableCommand,
  partsComparable,
  publicDerivedReason,
  type PartReading,
} from "../docs/data/derived-cells.ts"
import { READ_ALLOWED } from "../docs/data/context-supplements.ts"
import { partRunDays, partRunLines, runsBehindParts } from "../docs/.vitepress/theme/part-runs.ts"
import { secondProfileNote } from "../docs/data/non-default-setting.ts"
import { CLIPBOARD_ALLOW_ARGS } from "../packages/terminfo.dev/src/linux-clipboard.ts"
import type { ReopenedCell } from "../docs/data/reopened-cells.ts"
import { projectResults } from "../docs/data/selected-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"
import {
  aggregateCurrentResults,
  rollupInputs,
  currentCoverageSentence,
  decisiveCells,
  runDecidedNothing,
} from "../docs/data/release-scope.ts"

const catalogue = JSON.parse(readFileSync(new URL("../content/features.json", import.meta.url), "utf8")) as Record<
  string,
  { probe?: string } | undefined
>

const TRANSMIT = "extensions.kitty-graphics.transmit"
const DISPLAY = "extensions.kitty-graphics.display"
const ids = [TRANSMIT, DISPLAY, "sgr.bold"]
const OSC17 = "extensions.osc17-highlight-bg"
const OSC117 = "extensions.osc117-reset-highlight-bg"
const OSC_IDS = [OSC17, OSC117]
const suite = (catalogIds: string[]): ProbeSuiteManifest & { schemaVersion: 4 } => ({
  schemaVersion: 4,
  probeHash: "suite",
  sourceRevision: "1".repeat(40),
  generatedAt: "2026-11-10T05:00:00.000Z",
  adapterVersion: "3.3.2",
  catalogIds,
  probes: { term: [], lib: [], mux: [] },
})
const SUITE = suite(ids)
/** A fenced silence: the query drew DA1 and nothing else. Recorded as a query_reply witness. */
const SILENCE = "DA1 answered at +0ms; no reply through the 250 ms window"
/** An effect read: the sequence was written and its effect read back (here, a library's own unhandled report). */
const EFFECT = "library reported this sequence as unhandled"
const EFFECT_READ = JSON.stringify({
  reader: "report",
  target: { code: "17", reports: ["17"] },
  unknown: { code: "9999", reports: ["9999"] },
})
const NO_SETUP =
  "Untestable (no setup): Kitty graphics transmit has no reply to either a=t or a=q after their DA1 controls, so the display cell has no image to place"

type Row =
  | { status: "supported" | "unsupported"; witness?: "effect"; note?: string }
  | { status: "untestable" | "probe-invalid" | "probe-todo"; reason: string }

/** The app a pretend run measured. */
type Measured = {
  readonly id: string
  readonly version: string
  readonly os: "linux" | "macos"
  /** The permissions a launch under a clipboard profile records; a default launch records none. */
  readonly permissions?: string
}
const XTERM_LINUX: Measured = { id: "xterm", version: "411", os: "linux" }

/**
 * One schema-4 run, of xterm on Linux unless another app is named; decided rows carry a query_reply witness, open
 * rows only their reason. A refused row may carry the reason its run stored.
 */
function run(runId: string, rows: Record<string, Row>, catalog: string[] = ids, measured: Measured = XTERM_LINUX) {
  const manifest = suite(catalog)
  const measuredAt = "2026-11-10T05:00:00.000Z"
  const attempt = { scope: "probe" as const, startedAt: measuredAt }
  const draft = initializeRunDraft({
    runId,
    sourceRevision: SUITE.sourceRevision!,
    manifest,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: measured.id },
  })
  draft.subject = {
    kind: "term",
    id: measured.id,
    version: measured.version,
    os: measured.os,
    osVersion: "7.0.0",
    outerTerminal: null,
    mux: null,
    config: "xterm bun collector",
    permissions: measured.permissions ?? null,
  }
  draft.identity = "verified"
  draft.measuredAt = measuredAt
  draft.origin = { kind: "collector" }
  const decided = Object.entries(rows).filter(([, row]) => row.status === "supported" || row.status === "unsupported")
  draft.rawReplies = Object.fromEntries(Object.keys(rows).map((id) => [id, UNANSWERED_QUERY]))
  // An effect row's callback keeps what it read: the library's own report that it left the sequence unhandled.
  for (const [id, row] of Object.entries(rows)) {
    if ("witness" in row && row.witness === "effect") draft.rawReplies[`${id}.callbackResponse`] = EFFECT_READ
  }
  draft.results = catalog.map((featureId): ProbeResult => {
    const row = rows[featureId]
    if (!row) return { featureId, status: "probe-todo", attempt: { scope: "none" }, tests: [], reason: "Not run" }
    if ("reason" in row) {
      // The stored shape of an open row (xterm 411's kitty display row): one test carrying the reason.
      const testId = row.status === "untestable" ? "declared-untestable" : "criterion"
      return {
        featureId,
        status: row.status,
        attempt,
        rawReplyRef: featureId,
        reason: row.reason,
        ...(row.status === "untestable" && { criterionBranch: "headless-observable-review" }),
        tests: [
          { id: testId, status: row.status, attempt, assertionRefs: [], rawReplyRef: featureId, reason: row.reason },
        ],
      }
    }
    const index = decided.findIndex(([id]) => id === featureId)
    const effect = row.witness === "effect"
    return {
      featureId,
      status: row.status,
      assertionType: effect ? "buffer_state" : "query_reply",
      rawReplyRef: featureId,
      ...(row.status === "unsupported" && { reason: row.note ?? (effect ? EFFECT : SILENCE) }),
      ...(row.status === "supported" && row.note !== undefined && { reason: row.note }),
      attempt,
      tests: [{ id: "criterion", status: row.status, attempt, assertionRefs: [index], rawReplyRef: featureId }],
    }
  })
  const value = finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
  return parseRun(
    `${runId}.json`,
    JSON.stringify({
      ...value,
      assertions: decided.map(([featureId, row]) => ({
        featureId,
        kind: row.status === "supported" ? "positive" : "negative",
        assertionType: "witness" in row && row.witness === "effect" ? "buffer_state" : "query_reply",
        rawReplyRef: featureId,
        expected: "a reply",
        // An effect read retains the state it read; a query keeps its reply or the silence.
        observed:
          "witness" in row && row.witness === "effect" ? EFFECT_READ : row.status === "supported" ? "ACK" : SILENCE,
      })),
    }),
    catalog,
    new Map([[manifest.probeHash, manifest]]),
  )
}

const project = (runs: ReturnType<typeof run>[], reopened: ReopenedCell[] = []) =>
  projectResults(runs, ids, { currentProbeHash: SUITE.probeHash, reopened }, [])
const context = (runs: ReturnType<typeof run>[], reopened: ReopenedCell[] = []) =>
  project(runs, reopened).contexts["term:xterm"]!

describe("unsupported, derived (33019)", () => {
  it("derives the child from a parent refused with its own witness, keeping the child's own reading as a note", () => {
    const measured = run("r1", {
      [TRANSMIT]: { status: "unsupported", witness: "effect" },
      [DISPLAY]: { status: "untestable", reason: NO_SETUP },
    })
    const ctx = context([measured])
    const cell = ctx.cells[DISPLAY]!
    expect(cell.featureResult).toMatchObject({ status: "unsupported", strength: null })
    expect(cell.result.status).toBe("untestable")
    expect(cell.derived).toEqual({
      parent: TRANSMIT,
      parentName: "Kitty graphics transmit",
      parentRunId: "r1",
      parentReason: EFFECT,
      needs: "an image must be transmitted before it can be displayed",
      ownStatus: "untestable",
      ownReason: NO_SETUP,
    })
    expect(ctx.derivedIds).toEqual([DISPLAY])
    expect(ctx.counts.unsupported).toBe(2)
    expect(ctx.counts.untestable).toBe(0)
    const published = publicResults(project([measured]), new Map()).projection.contexts["term:xterm"]!
    expect(published.featureResults[DISPLAY]!.status).toBe("unsupported")
    expect(published.featureResults[DISPLAY]!.reason).toBe(
      `Unsupported, derived: Kitty graphics transmit was refused in run r1 (${EFFECT}); an image must be transmitted before it can be displayed.`,
    )
    expect(published.derivedIds).toEqual([DISPLAY])
    // D5 re-points the card whose own entry is undecided at its parent's decided entry, so it cites evidence the
    // public trace holds (#39415: this row is the re-point path's coverage; the public corpus need not keep one).
    expect(published.featureResults[DISPLAY]!.origin).toEqual({ runId: "r1", resultId: TRANSMIT })
  })

  it("counts a derived cell inside Unsupported, says so beside it, and never as a measurement (@cto 448e41b5)", () => {
    const projection = project([
      run("r1", {
        [TRANSMIT]: { status: "unsupported", witness: "effect" },
        [DISPLAY]: { status: "untestable", reason: NO_SETUP },
        "sgr.bold": { status: "untestable", reason: "Untestable (no way): declared" },
      }),
    ])
    const ctx = projection.contexts["term:xterm"]!
    expect(ctx.counts.unsupported).toBe(2)
    expect(ctx.derivedIds).toHaveLength(1)
    expect(decisiveCells(ctx.counts, ctx.derivedIds.length)).toBe(1)
    // The page bar path: an aggregate over the published feature results carries the same split.
    const published = publicResults(projection, new Map()).projection.contexts["term:xterm"]!
    const bar = aggregateCurrentResults(rollupInputs("term:xterm", published), published.catalogIds)
    expect(bar.counts.unsupported).toBe(2)
    expect(bar.derived).toBe(1)
    // #37341 D2: the readout is two counts; the derived split stays on the aggregate, not in the sentence.
    expect(currentCoverageSentence(bar, published.catalogIds)).toBe("3 of 3 tested")
    expect(runDecidedNothing(bar.counts, bar.derived)).toBe(false)
  })

  it("a run whose only Unsupported cells are derived decided nothing", () => {
    expect(
      runDecidedNothing(
        {
          supported: 0,
          unsupported: 2,
          untestable: 0,
          "probe-todo": 0,
          "probe-invalid": 0,
          "probe-conflict": 0,
        },
        2,
      ),
    ).toBe(true)
  })

  it.each([
    ["untestable", { status: "untestable", reason: "Untestable (no way): declared" }],
    ["probe-invalid", { status: "probe-invalid", reason: "control failed" }],
    ["probe-todo", { status: "probe-todo", reason: "Not run" }],
    ["supported", { status: "supported" }],
  ] as const)("a %s parent entails nothing: the child keeps its own reading", (_label, parent) => {
    const ctx = context([run("r1", { [TRANSMIT]: parent, [DISPLAY]: { status: "untestable", reason: NO_SETUP } })])
    expect(ctx.cells[DISPLAY]!.featureResult!.status).toBe("untestable")
    expect(ctx.cells[DISPLAY]!.derived).toBeUndefined()
    expect(ctx.derivedIds).toEqual([])
  })

  it("a missing parent entails nothing", () => {
    const ctx = context([run("r1", { [DISPLAY]: { status: "untestable", reason: NO_SETUP } })])
    expect(ctx.cells[DISPLAY]!.featureResult!.status).toBe("untestable")
    expect(ctx.derivedIds).toEqual([])
  })

  it("a child already decided Unsupported stays direct", () => {
    const ctx = context([
      run("r1", { [TRANSMIT]: { status: "unsupported", witness: "effect" }, [DISPLAY]: { status: "unsupported" } }),
    ])
    expect(ctx.cells[DISPLAY]!.derived).toBeUndefined()
    expect(ctx.derivedIds).toEqual([])
  })

  it("a Supported child under a refused parent throws, naming the pair and @cto", () => {
    expect(() =>
      context([
        run("r1", { [TRANSMIT]: { status: "unsupported", witness: "effect" }, [DISPLAY]: { status: "supported" } }),
      ]),
    ).toThrow(
      /Derived pair extensions\.kitty-graphics\.transmit -> extensions\.kitty-graphics\.display in term:xterm: .*bring it to @cto/,
    )
  })

  it("a parent reopened by a ruling reads probe-todo, so the child is no longer derived", () => {
    const measured = run("r1", {
      [TRANSMIT]: { status: "unsupported", witness: "effect" },
      [DISPLAY]: { status: "untestable", reason: NO_SETUP },
    })
    const reopened: ReopenedCell = {
      kind: "term",
      id: "xterm",
      os: "linux",
      featureId: TRANSMIT,
      graded: "unsupported",
      reason: "withdrawn",
      reopenedOn: "2026-11-10",
      ruling: "test",
      evidence: "test",
      exit: { kind: "remeasured", suiteIds: [SUITE.probeHash] },
      witnesses: [{ runId: "r1", assertionIndex: 0 }],
    }
    const ctx = context([measured], [reopened])
    expect(ctx.cells[TRANSMIT]!.featureResult!.status).toBe("probe-todo")
    expect(ctx.cells[DISPLAY]!.featureResult!.status).toBe("untestable")
    expect(ctx.derivedIds).toEqual([])
  })

  it("never derives from a derived parent: a declared chain stops at the first link", () => {
    const chain = [
      { child: DISPLAY, parent: TRANSMIT, parentName: "transmit", needs: "a" },
      { child: "sgr.bold", parent: DISPLAY, parentName: "display", needs: "b" },
    ]
    const measured = run("r1", {
      [TRANSMIT]: { status: "unsupported", witness: "effect" },
      [DISPLAY]: { status: "untestable", reason: NO_SETUP },
      "sgr.bold": { status: "untestable", reason: "Untestable (no way): declared" },
    })
    const ctx = projectResults([measured], ids, { currentProbeHash: SUITE.probeHash, derived: chain }, []).contexts[
      "term:xterm"
    ]!
    expect(ctx.derivedIds).toEqual([DISPLAY])
    expect(ctx.cells["sgr.bold"]!.featureResult!.status).toBe("untestable")
  })

  describe("only an effect read entails (#38772, @cto b1a8ecea)", () => {
    const osc = (rows: Record<string, Row>) =>
      projectResults([run("r1", rows, OSC_IDS)], OSC_IDS, { currentProbeHash: "suite", reopened: [] }, []).contexts[
        "term:xterm"
      ]!
    const RESET_OPEN = "Untestable (no setup): OSC 117 needs a highlight background colour the run could read"

    it("an OSC 17 parent refused only by a fenced silence leaves osc117 at its own state", () => {
      const ctx = osc({ [OSC17]: { status: "unsupported" }, [OSC117]: { status: "untestable", reason: RESET_OPEN } })
      expect(ctx.cells[OSC17]!.featureResult!.status).toBe("unsupported")
      expect(ctx.cells[OSC117]!.featureResult!.status).toBe("untestable")
      expect(ctx.cells[OSC117]!.derived).toBeUndefined()
      expect(ctx.derivedIds).toEqual([])
    })

    it("the same parent refused by an effect read still derives osc117", () => {
      const ctx = osc({
        [OSC17]: { status: "unsupported", witness: "effect" },
        [OSC117]: { status: "untestable", reason: RESET_OPEN },
      })
      expect(ctx.cells[OSC117]!.featureResult).toMatchObject({ status: "unsupported", strength: null })
      expect(ctx.cells[OSC117]!.derived).toMatchObject({ parent: OSC17, parentReason: EFFECT, ownStatus: "untestable" })
      expect(ctx.derivedIds).toEqual([OSC117])
    })

    it("a silence-refused parent with a Supported child is no contradiction: the query is unanswered, not refused", () => {
      const ctx = osc({ [OSC17]: { status: "unsupported" }, [OSC117]: { status: "supported" } })
      expect(ctx.cells[OSC117]!.featureResult!.status).toBe("supported")
      expect(ctx.derivedIds).toEqual([])
    })

    it("a Kitty transmit refused only by silence derives no display cell", () => {
      const ctx = context([
        run("r1", { [TRANSMIT]: { status: "unsupported" }, [DISPLAY]: { status: "untestable", reason: NO_SETUP } }),
      ])
      expect(ctx.cells[DISPLAY]!.featureResult!.status).toBe("untestable")
      expect(ctx.derivedIds).toEqual([])
    })
  })

  it("publishes the direct underline reset result even when underline colour was refused", () => {
    const colour = "sgr.underline.color"
    const reset = "sgr.underline-color-reset"
    const catalog = [colour, reset]
    const measured = run(
      "reset-capture",
      {
        [colour]: { status: "unsupported", witness: "effect" },
        [reset]: { status: "untestable", reason: "SGR 58 left the underline plain in the reset capture" },
      },
      catalog,
    )
    const projection = projectResults([measured], catalog, { currentProbeHash: "suite", reopened: [] }, [])
    const published = publicResults(projection, new Map()).projection.contexts["term:xterm"]!

    expect(published.featureResults[colour]?.status).toBe("unsupported")
    expect(published.featureResults[reset]).toMatchObject({
      status: "untestable",
      origin: { runId: "reset-capture", resultId: reset },
    })
    expect(published.derivedIds).not.toContain(reset)
  })

  it("every declared pair names features in the catalogue, and no child is its own parent", () => {
    for (const pair of DERIVED_UNSUPPORTED) {
      // #33441: a misspelt child silently never fires - applyDerived skips an id it cannot find - so membership is
      // asserted against the recorded catalogue itself, not against a second hand-kept list.
      expect(catalogue[pair.child], `${pair.child} must exist in the recorded catalogue`).toBeDefined()
      expect(catalogue[pair.parent], `${pair.parent} must exist in the recorded catalogue`).toBeDefined()
      expect(pair.child).not.toBe(pair.parent)
      expect(
        publicDerivedReason({
          ...pair,
          parentRunId: "r",
          parentReason: null,
          ownStatus: "untestable",
          ownReason: null,
        }),
      ).toMatch(/^Unsupported, derived: .+ was refused in run r; .+\.$/)
    }
    expect(new Set(DERIVED_UNSUPPORTED.map((pair) => pair.child)).size).toBe(DERIVED_UNSUPPORTED.length)
  })
})

describe("graded from parts: the OSC 52 umbrella reads its write and read rows (#38772, @cto 8cccf709)", () => {
  const W = "extensions.osc52-write"
  const R = "extensions.osc52-read"
  const C = "extensions.osc52-clipboard"
  const OSC52_IDS = [W, R, C]
  const OWN = "Isolated backend returned the exact OSC 52 clipboard nonce"
  const osc52 = (rows: Record<string, Row>) => {
    const projection = projectResults(
      [run("r1", rows, OSC52_IDS)],
      OSC52_IDS,
      { currentProbeHash: "suite", reopened: [] },
      [],
    )
    return { projection, ctx: projection.contexts["term:xterm"]! }
  }

  it("reads Supported only from both halves at defaults, never from its own probe, and cites both parts", () => {
    const { projection, ctx } = osc52({
      [W]: { status: "supported" },
      [R]: { status: "supported" },
      [C]: { status: "unsupported" },
    })
    const cell = ctx.cells[C]!
    expect(cell.featureResult).toMatchObject({ status: "supported", strength: null })
    expect(cell.result.status).toBe("unsupported")
    expect(cell.derived).toEqual({
      parts: [
        { feature: W, name: "OSC 52 write", runId: "r1", status: "supported", reason: null },
        { feature: R, name: "OSC 52 read", runId: "r1", status: "supported", reason: null },
      ],
      cites: W,
      words: "copy and paste-back both work at default settings (OSC 52 write and OSC 52 read)",
      ownStatus: "unsupported",
      ownReason: SILENCE,
    })
    expect(ctx.derivedIds).toEqual([C])
    const published = publicResults(projection, new Map()).projection.contexts["term:xterm"]!
    expect(published.featureResults[C]).toMatchObject({
      featureId: C,
      status: "supported",
      reason:
        "Graded from OSC 52 write and OSC 52 read in this context: copy and paste-back both work at default settings (OSC 52 write and OSC 52 read).",
      origin: { runId: "r1", resultId: W },
    })
    expect(published.featureResults[C]!.derived).not.toHaveProperty("ownStatus")
  })

  it("an app that reads only under a setting it doesn't ship with is Supported, naming the setting", () => {
    const { ctx } = osc52({
      [W]: { status: "supported" },
      [R]: { status: "supported", note: "allow: ghostty --clipboard-read=allow" },
      [C]: { status: "supported" },
    })
    expect(ctx.cells[C]!.featureResult!.status).toBe("supported")
    expect(ctx.cells[C]!.derived).toMatchObject({
      // Rule 12: with no declared default in the run, there is no default sentence.
      words:
        "copy and paste-back both work; reading needs a setting this run turned on (tested with ghostty --clipboard-read=allow)",
    })
  })

  // Kitty's option holds two words: copied without quotes, the second one becomes the program to start (review of Dec 28).
  it("names the launch command so that it can be pasted into a shell", () => {
    expect(pasteableCommand("kitty -o clipboard_control=write-clipboard read-clipboard")).toBe(
      "kitty -o 'clipboard_control=write-clipboard read-clipboard'",
    )
    expect(pasteableCommand('alacritty -o terminal.osc52="CopyPaste"')).toBe(
      "alacritty -o 'terminal.osc52=\"CopyPaste\"'",
    )
    expect(pasteableCommand("ghostty --clipboard-read=allow")).toBe("ghostty --clipboard-read=allow")
  })

  // Kitty 0.51.1 on Linux: the write of Dec 24 and the read of Dec 23, each in a launch of its own.
  it("names the day and the run of each half when they come from two runs", () => {
    const own = (runId: string, measuredAt: string) => ({ runId, measuredAt })
    const selection = {
      featureResults: { [W]: { origin: { runId: "94e94517898a" } }, [R]: { origin: { runId: "ed3a1b0e7419" } } },
      sources: {
        "94e94517898a": own("94e94517898a", "2026-12-24T17:34:52.707Z"),
        ed3a1b0e7419: own("ed3a1b0e7419", "2026-12-23T15:02:24.262Z"),
      },
    }
    const parts = [
      { feature: W, name: "OSC 52 write" },
      { feature: R, name: "OSC 52 read" },
    ]
    const runs = runsBehindParts(parts, selection)
    expect(partRunLines(runs)).toEqual([
      "OSC 52 write: Dec 24, 2026, run 94e94517",
      "OSC 52 read: Dec 23, 2026, run ed3a1b0e",
    ])
    expect(partRunDays(runs)).toBe("Dec 23, 2026 and Dec 24, 2026")
    const one = {
      ...selection,
      featureResults: { [W]: { origin: { runId: "94e94517898a" } }, [R]: { origin: { runId: "94e94517898a" } } },
    }
    expect(runsBehindParts(parts, one)).toEqual([])
  })

  // Rule 11: every combination of the two halves. The head can never be Supported with a refused half,
  // and never Unsupported when both halves are Supported, for every app whose clipboard default is declared.
  it("never contradicts its halves, over every status pair, setting and app row", () => {
    const statuses = ["supported", "unsupported", "untestable", "probe-todo"]
    const defaults = [undefined, ...Object.values(READ_ALLOWED.declaredDefaults)]
    expect(defaults.length).toBeGreaterThan(4)
    for (const [kind, declared, reason] of ["term", "lib"].flatMap((kind) =>
      defaults.flatMap((declared) => [null, "allow: read=allow"].map((reason) => [kind, declared, reason] as const)),
    )) {
      for (const write of statuses) {
        for (const read of statuses) {
          const parts = [
            { feature: W, name: "OSC 52 write", runId: "r1", status: write, reason: null },
            { feature: R, name: "OSC 52 read", runId: "r1", status: read, reason },
          ] as const
          const grade = gradeOsc52Clipboard(parts, kind, declared)
          if (write === "unsupported" || read === "unsupported") {
            expect(grade.status).toBe("unsupported")
          }
          if (write === "supported" && read === "supported") {
            expect(grade.status).toBe("supported")
            // A library has no system clipboard, so its words never say that copying works.
            expect(grade.words).toMatch(
              kind === "lib"
                ? /^the library hands the copied text to the app.*a read gets it back/
                : /^copy and paste-back both work/,
            )
          }
        }
      }
    }
  })

  // Rule 12: the default sentence is the run's own declared default, never a guess. Kitty and Ghostty ask
  // first; Alacritty and xterm keep reading off until the user allows it.
  it("names the declared default in the run's own words, and never says off by default for an app that asks", () => {
    const parts = [
      { feature: W, name: "OSC 52 write", runId: "r1", status: "supported", reason: null },
      { feature: R, name: "OSC 52 read", runId: "r1", status: "supported", reason: "allow: clipboard: read=allow" },
    ] as const
    const asks = gradeOsc52Clipboard(parts, "term", "by default: asks first (kitty clipboard_control default, 0.49.2)")
    expect(asks.words).toBe(
      "copy and paste-back both work; reading asks first by default (tested with clipboard: read=allow)",
    )
    const off = gradeOsc52Clipboard(parts, "term", "by default: read off (alacritty terminal.osc52 = OnlyCopy, 0.17.0)")
    expect(off.words).toBe(
      "copy and paste-back both work; reading is off until you allow it (tested with clipboard: read=allow)",
    )
    for (const grade of [asks, off, gradeOsc52Clipboard(parts, "term")]) {
      expect(grade.words).not.toContain("off by default")
    }
  })

  // #44175 row 11 (@cpo/term 928f79a1): the result stays Unsupported by rule 11. The sentence says why the read did
  // not answer, from the read row's own cited default, here as the two Mac runs stored it.
  const READ_OFF_BY_DEFAULT =
    'cursor-position control answered; OSC 52 c returned no reply; default deny: alacritty v0.17.0 alacritty_terminal/src/term/mod.rs:372-384: Osc52::OnlyCopy is #[default] — "only copy sequence is accepted"'
  const NO_READ_AT_ALL =
    "cursor-position control answered; OSC 52 c returned no reply; default absent: wezterm 20240203-110809-5046fc22 termwiz/src/escape/osc.rs:169-170 parses OSC 52 ? as QuerySelection, and term/src/terminalstate/performer.rs:770 handles it as QuerySelection(_) => {}: no reply, no setting"
  const copyWorksReadRefused = (measured: Measured, readReason: string) => {
    const rows: Record<string, Row> = {
      [W]: { status: "supported" },
      [R]: { status: "unsupported", note: readReason },
      [C]: { status: "unsupported" },
    }
    const projection = projectResults(
      [run("r1", rows, OSC52_IDS, measured)],
      OSC52_IDS,
      { currentProbeHash: "suite", reopened: [] },
      [],
    )
    const contexts = Object.values(projection.contexts)
    expect(contexts).toHaveLength(1)
    return contexts[0]!.cells[C]!
  }

  it("a read that is off by default says so and names the declared setting that turns it on", () => {
    const cell = copyWorksReadRefused({ id: "alacritty", version: "0.17.0", os: "macos" }, READ_OFF_BY_DEFAULT)
    expect(cell.featureResult!.status).toBe("unsupported")
    expect(cell.derived).toMatchObject({
      cites: R,
      words:
        'copy works (OSC 52 write); reading is off by default, see OSC 52 read. terminal.osc52 = "CopyPaste" turns it on',
    })
    // The setting is declared for one version: another version gets the sentence without it.
    const other = copyWorksReadRefused({ id: "alacritty", version: "0.18.0", os: "macos" }, READ_OFF_BY_DEFAULT)
    expect(other.derived).toMatchObject({
      words: "copy works (OSC 52 write); reading is off by default, see OSC 52 read",
    })
    // It is the setting the read-allowed launch applies, and a run that read under that launch names the launch.
    const declared = READ_ALLOWED.turnsOn!.alacritty!
    const launch = CLIPBOARD_ALLOW_ARGS.alacritty.join(" ")
    expect(launch.replace("=", " = ")).toBe(`-o ${declared.setting}`)
    expect(READ_ALLOWED.declaredDefaults.alacritty).toContain(declared.version)
    const underLaunch = gradeOsc52Clipboard(
      [
        { feature: W, name: "OSC 52 write", runId: "r1", status: "supported", reason: null },
        { feature: R, name: "OSC 52 read", runId: "r2", status: "supported", reason: `allow: alacritty ${launch}` },
      ],
      "term",
      READ_ALLOWED.declaredDefaults.alacritty,
    )
    expect(underLaunch.words).toBe(
      "copy and paste-back both work; reading is off until you allow it (tested with alacritty -o 'terminal.osc52=\"CopyPaste\"')",
    )
  })

  it("an app with no clipboard read says that, and is never called off by default", () => {
    const cell = copyWorksReadRefused(
      { id: "wezterm", version: "20240203-110809-5046fc22", os: "macos" },
      NO_READ_AT_ALL,
    )
    expect(cell.featureResult!.status).toBe("unsupported")
    expect(cell.derived).toMatchObject({
      cites: R,
      words: "copy works (OSC 52 write); this terminal has no clipboard read, see OSC 52 read",
    })
    // A setting handed in changes nothing where there is no read to turn on, and a read with no cited default keeps
    // the plain sentence.
    const read = (reason: string | null) =>
      gradeOsc52Clipboard(
        [
          { feature: W, name: "OSC 52 write", runId: "r1", status: "supported", reason: null },
          { feature: R, name: "OSC 52 read", runId: "r1", status: "unsupported", reason },
        ],
        "term",
        undefined,
        "terminal.osc52 = CopyPaste",
      ).words
    expect(read(NO_READ_AT_ALL)).toBe("copy works (OSC 52 write); this terminal has no clipboard read, see OSC 52 read")
    expect(read(SILENCE)).toBe("copy works (OSC 52 write); reading gets no answer, see OSC 52 read")
  })

  it("a refused write is Unsupported; an unmeasured half leaves it To do whatever its own probe read", () => {
    expect(
      osc52({ [W]: { status: "unsupported" }, [R]: { status: "supported" }, [C]: { status: "supported" } }).ctx.cells[
        C
      ]!.featureResult!.status,
    ).toBe("unsupported")
    const open = osc52({
      [W]: { status: "supported" },
      [R]: { status: "probe-todo", reason: "Not run" },
      [C]: { status: "supported" },
    }).ctx
    expect(open.cells[C]!.featureResult!.status).toBe("probe-todo")
    expect(open.cells[C]!.derived).toMatchObject({ words: "needs both halves measured: OSC 52 read is not decided" })
    const invalid = osc52({
      [W]: { status: "probe-invalid", reason: "bad" },
      [R]: { status: "supported" },
      [C]: { status: "supported" },
    }).ctx
    expect(invalid.cells[C]!.featureResult!.status).toBe("probe-todo")
  })

  it("an Unsupported half decides first, even while the other half is open (@cpo/term 3ad6dc0e)", () => {
    const refusedWrite = osc52({
      [W]: { status: "unsupported" },
      [R]: { status: "probe-todo", reason: "Not run" },
      [C]: { status: "supported" },
    }).ctx.cells[C]!
    expect(refusedWrite.featureResult!.status).toBe("unsupported")
    expect(refusedWrite.derived).toMatchObject({ cites: W, words: "copy does not work (OSC 52 write)" })
    const { projection } = osc52({
      [W]: { status: "unsupported" },
      [R]: { status: "probe-todo", reason: "Not run" },
      [C]: { status: "supported" },
    })
    const published = publicResults(projection, new Map()).projection.contexts["term:xterm"]!.featureResults[C]!
    // The open half publishes its name alone: its status and reason are words we haven't decided (#37341 Q4).
    expect(published.derived).toMatchObject({
      parts: [
        { feature: W, name: "OSC 52 write", runId: "r1", status: "unsupported" },
        { feature: R, name: "OSC 52 read" },
      ],
    })
    expect(JSON.stringify(published)).not.toMatch(/probe-todo|Not run/)
    const refusedRead = osc52({
      [W]: { status: "probe-todo", reason: "Not run" },
      [R]: { status: "unsupported" },
      [C]: { status: "supported" },
    }).ctx.cells[C]!
    expect(refusedRead.featureResult!.status).toBe("unsupported")
    expect(refusedRead.derived).toMatchObject({
      cites: R,
      words: "reading gets no answer (OSC 52 read)",
    })
  })

  it("a half that is itself Untestable makes it Untestable", () => {
    const { ctx } = osc52({
      [W]: { status: "supported" },
      [R]: { status: "untestable", reason: "no clipboard" },
      [C]: { status: "supported" },
    })
    expect(ctx.cells[C]!.featureResult!.status).toBe("untestable")
    expect(ctx.cells[C]!.derived).toMatchObject({
      words: "copy works (OSC 52 write); reading is untestable here, see OSC 52 read",
    })
  })

  // #44175 row 8 (@cpo/term 825a7fff a, d): xterm's allow launch turns writing on too (SetSelection leaves the
  // disallowed list), so its write answer may only add a line beside the default's own result.
  it("the allow launch's write answer never stands in for the default's and is read for xterm alone; each app's line names its own setting", () => {
    const NO_WRITE = "the application did not write under this configuration"
    const yes: Record<string, Row> = {
      [W]: { status: "supported" },
      [R]: { status: "supported", note: "allow: xterm -xrm *disallowedWindowOps: GetChecksum,GetIconTitle" },
      [C]: { status: "supported" },
    }
    const cells = (app: Measured, defaults: Record<string, Row>) =>
      projectResults(
        [
          run("default", defaults, OSC52_IDS, app),
          run("allowed", yes, OSC52_IDS, { ...app, permissions: READ_ALLOWED.permissions![app.id]! }),
        ],
        OSC52_IDS,
        { currentProbeHash: "suite", reopened: [] },
        [],
      ).contexts[`term:${app.id}`]!.cells
    const xterm = "with clipboard access allowed (GetSelection and SetSelection taken out of XTerm*disallowedWindowOps)"
    const decided = cells(XTERM_LINUX, { [W]: { status: "unsupported", note: NO_WRITE } })
    expect(decided[W]).toMatchObject({
      origin: { runId: "default", resultId: W },
      result: { status: "unsupported", reason: NO_WRITE },
      supplement: { name: "read-allowed", qualifier: xterm, runId: "allowed", filled: false, noted: "supported" },
    })
    // The read was not asked at defaults, so the allowed run still fills it, in xterm's words.
    expect(decided[R]).toMatchObject({ origin: { runId: "allowed" }, supplement: { filled: true, qualifier: xterm } })
    // The sum row gets no marker from the allow launch where the default launch decided it itself, the one state a
    // note could arise in.
    const summed = cells(XTERM_LINUX, {
      [W]: { status: "unsupported", note: NO_WRITE },
      [C]: { status: "unsupported" },
    })
    expect(summed[C]!.featureResult!.status).toBe("unsupported")
    expect(summed[C]!.supplement).toBeUndefined()
    // The sum row is graded from its parts, so it keeps the default's "copy does not work" and gets no line of its
    // own: the allow launch's yes for the sum is nothing a reader can turn on beside it (@cpo/term 825a7fff b).
    expect(decided[C]!.featureResult!.status).toBe("unsupported")
    expect(decided[C]!.derived).toMatchObject({ cites: W, words: "copy does not work (OSC 52 write)" })
    expect(secondProfileNote(decided[C]!.featureResult!.status, decided[C]!.supplement)).toBeUndefined()
    // #45920: the allow launch filled the sum's own open cell, but the default's refused write decided it. The card
    // must not say "Tested with clipboard access allowed" about that write.
    expect(decided[C]!.supplement).toBeUndefined()
    // Where the allow launch's own read decided the No, its marker stays and the card names the setting.
    const kitty: Measured = { id: "kitty", version: "0.51.1", os: "linux" }
    const refusedRead = projectResults(
      [
        run("default", { [W]: { status: "supported" } }, OSC52_IDS, kitty),
        run("allowed", { ...yes, [R]: { status: "unsupported", note: "no reply" } }, OSC52_IDS, {
          ...kitty,
          permissions: READ_ALLOWED.permissions!.kitty!,
        }),
      ],
      OSC52_IDS,
      { currentProbeHash: "suite", reopened: [] },
      [],
    ).contexts["term:kitty"]!.cells
    expect(refusedRead[C]!.featureResult!.status).toBe("unsupported")
    expect(refusedRead[C]!.derived).toMatchObject({ cites: R })
    expect(refusedRead[C]!.supplement).toMatchObject({ runId: "allowed", filled: true })
    // An open default write stays open: the allow launch's yes is no answer to "does copy work as shipped".
    const open = cells(XTERM_LINUX, { [W]: { status: "probe-invalid", reason: "the clipboard holder was not ready" } })
    expect(open[W]!.origin).toEqual({ runId: "default", resultId: W })
    expect(open[W]!.result.status).toBe("probe-invalid")
    expect(open[W]!.supplement).toBeUndefined()
    // On the other apps both launches write as shipped (WezTerm's allow launch passes no setting at all), so the
    // allow launch's write answer is not read: where the two disagree, no line puts that down to a read setting.
    expect(READ_ALLOWED.onlyOn).toEqual({ [W]: ["xterm"] })
    for (const [id, version, words] of [
      ["alacritty", "0.17.0", `with clipboard read allowed (${READ_ALLOWED.turnsOn!.alacritty!.setting})`],
      ["kitty", "0.51.1", "with clipboard read allowed"],
      ["wezterm", "20240203-110809-5046fc22", "with clipboard read allowed"],
    ] as const) {
      const app = cells({ id, version, os: "linux" }, { [W]: { status: "unsupported", note: NO_WRITE } })
      expect(app[R]!.supplement, id).toMatchObject({ filled: true, qualifier: words })
      expect(app[W]!.origin, id).toEqual({ runId: "default", resultId: W })
      expect(app[W]!.result.status, id).toBe("unsupported")
      expect(app[W]!.supplement, id).toBeUndefined()
    }
  })

  it("compares the halves on app version, OS and profile; a read run on its own named setting may differ in config", () => {
    const subject = (version: string, config: string) => ({ version, os: "linux", osVersion: "7.0.0", config })
    const reading = (reason: string | null): PartReading => ({
      feature: R,
      name: "OSC 52 read",
      runId: "r2",
      status: "supported",
      reason,
    })
    const write: PartReading = { feature: W, name: "OSC 52 write", runId: "r1", status: "supported", reason: null }
    const allow = "allow: ghostty --clipboard-read=allow"
    expect(
      partsComparable(
        [subject("1.4.0", "ghostty"), subject("1.4.0", "ghostty --clipboard-read=allow")],
        [write, reading(allow)],
      ),
    ).toBe(true)
    expect(
      partsComparable([subject("1.4.0", "ghostty"), subject("1.4.0", "ghostty --other")], [write, reading(null)]),
    ).toBe(false)
    expect(
      partsComparable(
        [subject("1.4.0", "ghostty"), subject("1.3.1", "ghostty --clipboard-read=allow")],
        [write, reading(allow)],
      ),
    ).toBe(false)
    expect(partsComparable([subject("1.4.0", "ghostty"), undefined], [write, reading(null)])).toBe(false)
  })

  it("a library and an app are both judged with the setting that reading needs", () => {
    const part = (feature: string, status: string, reason: string | null = null): PartReading => ({
      feature,
      name: feature === W ? "OSC 52 write" : "OSC 52 read",
      runId: "r1",
      status,
      reason,
    })
    const harness = `${OWN}; read under harness-supplied osc52=CopyPaste; Alacritty's default OnlyCopy disables clipboard reads`
    expect(gradeOsc52Clipboard([part(W, "supported"), part(R, "supported", harness)], "lib")).toEqual({
      status: "supported",
      words:
        "the library hands the copied text to the app; a read gets it back with the app’s setting (osc52=CopyPaste)",
      decidedBy: [0, 1],
    })
    expect(gradeOsc52Clipboard([part(W, "supported"), part(R, "supported", harness)], "term").status).toBe("supported")
    // Page review of Dec 28 (#45888): "Copy works" on vt100, Alacritty and vterm.js read as a system clipboard.
    expect(gradeOsc52Clipboard([part(W, "supported"), part(R, "untestable")], "lib").words).toBe(
      "the library hands the copied text to the app (OSC 52 write); reading is untestable here, see OSC 52 read",
    )
    expect(gradeOsc52Clipboard([part(W, "supported"), part(R, "supported")], "lib").words).toBe(
      "the library hands the copied text to the app (OSC 52 write), and a read gets it back in this run (OSC 52 read)",
    )
    expect(
      gradeOsc52Clipboard([part(W, "supported"), part(R, "unsupported", "default deny: x")], "term"),
    ).toMatchObject({
      status: "unsupported",
      decidedBy: [1],
    })
  })
})
