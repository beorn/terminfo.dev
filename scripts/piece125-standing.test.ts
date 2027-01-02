/**
 * @failure An older program version in api/v3/data.json stays marked "current", a Linux nightly marks a macOS release
 *   old, unorderable versions pick a silent winner, a site page changes through `standing`, or the three withdrawn
 *   older-version false positives publish as Supported again (#34529 Piece 125).
 * @level l1
 * @consumer docs/data/run-selection.ts (classifySetups, compareProgramVersions), docs/data/public-results.ts,
 *   docs/api.md, content/reopened-cells.json.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import { initializeRunDraft, type ProbeResult, type ProbeSuiteManifest } from "@terminfo/probe-defs"
import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
import { loadFeatures } from "@terminfo/catalog"
import {
  classifySetups,
  compareProgramVersions,
  type SetupContext,
  type SetupSubject,
} from "../docs/data/run-selection.ts"
import { projectResults } from "../docs/data/selected-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { loadReopenedCells, type ReopenedCell } from "../docs/data/reopened-cells.ts"
import type { CurrentResult } from "../docs/data/current-results.ts"
import { UNANSWERED_QUERY } from "./stored-exchange.fixture.ts"

const ROOT = join(import.meta.dirname, "..")
const linearHistory = (order: readonly string[]) => ({
  isAncestor: (ancestor: string, descendant: string) => {
    const a = order.indexOf(ancestor)
    const d = order.indexOf(descendant)
    return a !== -1 && d !== -1 && a <= d
  },
})

function subject(overrides: Partial<SetupSubject> = {}): SetupSubject {
  return {
    kind: "term",
    id: "wezterm",
    os: "linux",
    osVersion: "7.0.0-48-generic",
    outerTerminal: null,
    mux: null,
    permissions: null,
    ...overrides,
  }
}

function ctx(key: string, sub: Partial<SetupSubject>, version: string | null, rev = "r1"): SetupContext {
  return {
    key,
    subject: subject(sub),
    runs: [{ runId: `run-${key}`, version, sourceRevision: rev }],
  }
}

describe("Piece 125 item 1: older version standing and version ordering", () => {
  it("marks contexts behind a newer version on the same OS as 'older version' without touching other OSes", () => {
    const history = linearHistory(["r1", "r2"])
    const result = classifySetups(
      [
        ctx(
          "screen-502",
          {
            kind: "mux",
            id: "screen",
            os: "linux",
            osVersion: "7.0.0-34-generic",
            outerTerminal: "kitty",
            mux: "screen",
          },
          "5.0.2",
          "r1",
        ),
        ctx(
          "screen-503",
          {
            kind: "mux",
            id: "screen",
            os: "linux",
            osVersion: "7.0.0-48-generic",
            outerTerminal: "kitty",
            mux: "screen",
          },
          "5.0.3",
          "r2",
        ),
        ctx(
          "wez-lin-old",
          { id: "wezterm", os: "linux", osVersion: "7.0.0-34-generic" },
          "0-unstable-2026-10-10",
          "r1",
        ),
        ctx(
          "wez-lin-new",
          { id: "wezterm", os: "linux", osVersion: "7.0.0-48-generic" },
          "0-unstable-2026-12-10",
          "r2",
        ),
        ctx("wez-mac", { id: "wezterm", os: "macos", osVersion: "26.7.3" }, "20240203-110809-5046fc22", "r2"),
      ],
      history,
    )
    expect(result.undecidable).toEqual([])
    expect(result.standings.get("screen-502")).toBe("older version")
    expect(result.standings.get("screen-503")).toBe("current")
    expect(result.standings.get("wez-lin-old")).toBe("older version")
    expect(result.standings.get("wez-lin-new")).toBe("current")
    // WezTerm on macOS must never be marked old by a newer Linux build.
    expect(result.standings.get("wez-mac")).toBe("current")
  })

  it("sorts nightly, date-stamped, Warp, and tmux-letter versions accurately and keeps older setups distinct on the newest version", () => {
    expect(compareProgramVersions("0-unstable-2026-11-20", "0-unstable-2026-12-10")).toBe(-1)
    expect(compareProgramVersions("20240203-110809-5046fc22", "20261210-080000-deadbeef")).toBe(-1)
    expect(compareProgramVersions("v0.2026.11.18.08.17.stable_05", "v0.2026.12.09.08.19.stable_01")).toBe(-1)
    expect(compareProgramVersions("3.8", "3.8a")).toBe(-1)
    expect(compareProgramVersions("411", "414")).toBe(-1)
    expect(compareProgramVersions("0.16.2", "0.18.1")).toBe(-1)

    const history = linearHistory(["r1", "r2"])
    const result = classifySetups(
      [
        ctx("ghostty-140-oldcfg", { id: "ghostty", os: "linux", osVersion: "7.0.0-48-generic" }, "1.4.0", "r1"),
        ctx("ghostty-140-newcfg", { id: "ghostty", os: "linux", osVersion: "7.0.0-48-generic" }, "1.4.0", "r2"),
      ],
      history,
    )
    expect(result.standings.get("ghostty-140-oldcfg")).toBe("older setup")
    expect(result.standings.get("ghostty-140-newcfg")).toBe("current")
  })

  it("keeps unorderable versions both 'current' and names them in undecidable", () => {
    const history = linearHistory(["r1", "r2"])
    expect(compareProgramVersions("0.17.0", "nightly-2026-12-10")).toBeUndefined()
    expect(compareProgramVersions("nightly-2026-12-10-aaa", "nightly-2026-12-10-bbb")).toBeUndefined()
    expect(compareProgramVersions("0-unstable-2026-12-10", "20261210-080000-deadbeef")).toBeUndefined()
    expect(compareProgramVersions("1.0.0", "unknown")).toBeUndefined()

    const result = classifySetups(
      [
        ctx("rel", { id: "demo", os: "linux", osVersion: "7.0.0-43-generic" }, "0.17.0", "r1"),
        ctx("nightly", { id: "demo", os: "linux", osVersion: "7.0.0-48-generic" }, "nightly-2026-12-10", "r2"),
      ],
      history,
    )
    expect(result.standings.get("rel")).toBe("current")
    expect(result.standings.get("nightly")).toBe("current")
    expect(result.undecidable).toEqual(["term:demo · linux: versions 0.17.0 and nightly-2026-12-10 cannot be ordered"])
  })

  it("documents 'older version' in docs/api.md", () => {
    const apiDoc = readFileSync(join(ROOT, "docs/api.md"), "utf8")
    expect(apiDoc).toContain("`older version`")
  })
})

describe("Piece 125 item 2: no page reads standing or changes through it", () => {
  it("no site page, Vue component, or route loader reads context.standing", () => {
    const allowed = new Set([
      "docs/data/run-selection.ts",
      "docs/data/current-results.ts",
      "docs/data/public-results.ts",
    ])
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        const st = statSync(full)
        if (st.isDirectory()) {
          if (entry === "dist" || entry === "cache" || entry === "public") continue
          walk(full)
          continue
        }
        if (!/\.(ts|vue)$/.test(entry)) continue
        const rel = relative(ROOT, full)
        if (allowed.has(rel)) continue
        const text = readFileSync(full, "utf8")
        // CardPlace popover layout uses a local variable named `standing`, never a context's setup standing.
        if (/\b(?:SetupStanding|classifySetups|classifyProjectionSetups)\b/.test(text)) {
          hits.push(rel)
        }
        if (/["']older (?:version|setup)["']/.test(text)) {
          hits.push(rel)
        }
        if (/\b(?:context|summary|selected|version)\.standing\b/.test(text)) {
          hits.push(rel)
        }
      }
    }
    walk(join(ROOT, "docs"))
    expect(hits).toEqual([])
  })

  it("publicResults selectedByBackend (what pages render) stays identical when an older version moves to 'older version'", () => {
    const ids = ["sgr.underline.color", "sgr.underline.curly", "sgr.bold"]
    const makeSuite = (probeHash: string, rev: string): ProbeSuiteManifest & { schemaVersion: 4 } => ({
      schemaVersion: 4,
      probeHash,
      sourceRevision: rev,
      generatedAt: "2026-12-24T00:00:00.000Z",
      adapterVersion: "3.3.2",
      catalogIds: ids,
      probes: { term: [], lib: [], mux: [] },
    })
    const oldSuite = makeSuite("6722b2437108", "1".repeat(40))
    const newSuite = makeSuite("806304368dbb", "2".repeat(40))
    const manifests = new Map([
      [oldSuite.probeHash, oldSuite],
      [newSuite.probeHash, newSuite],
    ])
    const buildRun = (
      runId: string,
      version: string,
      osVersion: string,
      measuredAt: string,
      manifest: ProbeSuiteManifest & { schemaVersion: 4 },
      measured: Record<string, "supported" | "unsupported">,
    ) => {
      const attempt = { scope: "probe" as const, startedAt: measuredAt }
      const draft = initializeRunDraft({
        runId,
        sourceRevision: manifest.sourceRevision!,
        manifest,
        source: { kind: "live" },
        intendedSubject: { kind: "mux", id: "screen" },
      })
      draft.subject = {
        kind: "mux",
        id: "screen",
        version,
        os: "linux",
        osVersion,
        outerTerminal: "kitty",
        mux: "screen",
        config: "/out/mux-empty.conf",
        permissions: null,
      }
      draft.identity = "verified"
      draft.measuredAt = measuredAt
      draft.origin = { kind: "collector" }
      const entries = Object.entries(measured)
      draft.rawReplies = Object.fromEntries(entries.map(([id]) => [id, UNANSWERED_QUERY]))
      draft.results = ids.map((featureId): ProbeResult => {
        const idx = entries.findIndex(([id]) => id === featureId)
        const status = measured[featureId]!
        return {
          featureId,
          status,
          assertionType: "query_reply",
          rawReplyRef: featureId,
          attempt,
          tests: [{ id: "criterion", status, attempt, assertionRefs: [idx], rawReplyRef: featureId }],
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
            expected: "check",
            observed: status === "supported" ? "ok" : "no",
          })),
        }),
        ids,
        manifests,
      )
    }

    const r502 = buildRun("r502", "5.0.2", "7.0.0-34-generic", "2026-11-09T21:31:54.708Z", oldSuite, {
      "sgr.underline.color": "supported",
      "sgr.underline.curly": "supported",
      "sgr.bold": "supported",
    })
    const r503 = buildRun("r503", "5.0.3", "7.0.0-48-generic", "2026-12-24T01:36:26.405Z", newSuite, {
      "sgr.underline.color": "unsupported",
      "sgr.underline.curly": "unsupported",
      "sgr.bold": "supported",
    })
    const history = linearHistory(["1".repeat(40), "2".repeat(40)])

    const projBoth = projectResults([r502, r503], ids, { currentProbeHash: newSuite.probeHash, reopened: [] }, [])
    const projNewOnly = projectResults([r503], ids, { currentProbeHash: newSuite.probeHash, reopened: [] }, [])

    const key502 = Object.keys(projBoth.contexts).find((k) => k.includes("7.0.0-34-generic"))!
    const key503 = Object.keys(projBoth.contexts).find((k) => k.includes("7.0.0-48-generic"))!
    const keyNewOnly = Object.keys(projNewOnly.contexts)[0]!
    const subjectsBoth = new Map<string, CurrentResult>([
      ["mux:screen", { routeKey: "screen", os: "linux", contextKey: key503, selected: projBoth.contexts[key503]! }],
    ])
    const subjectsNew = new Map<string, CurrentResult>([
      [
        "mux:screen",
        { routeKey: "screen", os: "linux", contextKey: keyNewOnly, selected: projNewOnly.contexts[keyNewOnly]! },
      ],
    ])

    const pubBoth = publicResults(projBoth, subjectsBoth, undefined, history)
    const pubNew = publicResults(projNewOnly, subjectsNew, undefined, history)

    expect(pubBoth.projection.contexts[key502]!.standing).toBe("older version")
    expect(pubBoth.projection.contexts[key503]!.standing).toBe("current")
    // Selected page payload (everything pages render, apart from 1-context bare vs 2-context qualified key) is identical.
    const pagePayload = (entry: (typeof pubBoth.selectedByBackend)[string]) => {
      const { contextKey: _ck, selected, ...rest } = entry
      const { contextKey: _sck, ...selectedBody } = selected
      return { ...rest, selected: selectedBody }
    }
    expect(pagePayload(pubBoth.selectedByBackend["mux:screen"]!)).toEqual(
      pagePayload(pubNew.selectedByBackend["mux:screen"]!),
    )
  })
})

describe("Piece 125 item 3: withdraw the three proved-wrong older-version results", () => {
  it("content/reopened-cells.json withdraws Screen 5.0.2 underline color/curly and vt100-rust 0.16.2 tab stop", () => {
    const contentDir = join(ROOT, "content")
    const rows = loadReopenedCells(contentDir, loadFeatures(contentDir))
    const find = (kind: ReopenedCell["kind"], id: string, featureId: string) =>
      rows.find((row) => row.kind === kind && row.id === id && row.os === "linux" && row.featureId === featureId)

    const screenColor = find("mux", "screen", "sgr.underline.color")
    expect(screenColor).toBeDefined()
    expect(screenColor!.graded).toBe("supported")
    expect(screenColor!.exit).toEqual({ kind: "remeasured", suiteIds: ["6722b2437108"] })
    expect(screenColor!.witnesses).toContainEqual({
      runId: "0e8cba22ab70bee4199764afc304b87a",
      assertionIndex: 43,
    })

    const screenCurly = find("mux", "screen", "sgr.underline.curly")
    expect(screenCurly).toBeDefined()
    expect(screenCurly!.graded).toBe("supported")
    expect(screenCurly!.exit).toEqual({
      kind: "remeasured",
      suiteIds: ["49a4149e52e5", "6722b2437108", "d1dfc188ec70"],
    })
    expect(screenCurly!.witnesses).toContainEqual({
      runId: "0e8cba22ab70bee4199764afc304b87a",
      assertionIndex: 35,
    })

    const vtTab = find("lib", "vt100-rust", "text.tab")
    expect(vtTab).toBeDefined()
    expect(vtTab!.graded).toBe("supported")
    expect(vtTab!.exit).toEqual({
      kind: "remeasured",
      suiteIds: ["a6b4b500ba0d", "d8263c417943", "f0fca74e00c1"],
    })
    expect(vtTab!.witnesses).toContainEqual({
      runId: "abda7cb6-7eee-42be-a514-8af93e16c349",
      assertionIndex: 124,
    })
  })
})

describe("Piece 134: reopen single superseded answers across osVersion (#34529)", () => {
  it("moves only the older opposite answer to reopened, keeps its neighbour and different-setting pair, and leaves pages unchanged", () => {
    const ids = ["sgr.underline.color", "sgr.underline.curly", "sgr.bold"]
    const makeSuite = (probeHash: string, rev: string): ProbeSuiteManifest & { schemaVersion: 4 } => ({
      schemaVersion: 4,
      probeHash,
      sourceRevision: rev,
      generatedAt: "2026-12-24T00:00:00.000Z",
      adapterVersion: "3.3.2",
      catalogIds: ids,
      probes: { term: [], lib: [], mux: [] },
    })
    const oldSuite = makeSuite("6722b2437108", "1".repeat(40))
    const newSuite = makeSuite("806304368dbb", "2".repeat(40))
    const newerSuite = makeSuite("906304368dbb", "3".repeat(40))
    const manifests = new Map([
      [oldSuite.probeHash, oldSuite],
      [newSuite.probeHash, newSuite],
      [newerSuite.probeHash, newerSuite],
    ])
    const buildRun = (
      runId: string,
      osVersion: string,
      config: string,
      measuredAt: string,
      manifest: ProbeSuiteManifest & { schemaVersion: 4 },
      measured: Record<string, "supported" | "unsupported">,
      nonDefaultSetting?: {
        setting: string
        value: string
        default: "off" | "asks-first"
        features: string[]
        launchEvidence: string
      },
    ) => {
      const attempt = { scope: "probe" as const, startedAt: measuredAt }
      const draft = initializeRunDraft({
        runId,
        sourceRevision: manifest.sourceRevision!,
        manifest,
        source: { kind: "live" },
        intendedSubject: { kind: "term", id: "ghostty" },
      })
      draft.subject = {
        kind: "term",
        id: "ghostty",
        version: "1.2.3",
        os: "linux",
        osVersion,
        outerTerminal: null,
        mux: null,
        config,
        permissions: null,
      }
      draft.identity = "verified"
      draft.measuredAt = measuredAt
      draft.origin = { kind: "collector" }
      const entries = Object.entries(measured)
      draft.rawReplies = Object.fromEntries(entries.map(([id]) => [id, UNANSWERED_QUERY]))
      draft.results = ids.map((featureId): ProbeResult => {
        const idx = entries.findIndex(([id]) => id === featureId)
        const status = measured[featureId]!
        return {
          featureId,
          status,
          assertionType: "query_reply",
          rawReplyRef: featureId,
          attempt,
          tests: [{ id: "criterion", status, attempt, assertionRefs: [idx], rawReplyRef: featureId }],
        }
      })
      const value = finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0])
      return parseRun(
        `${runId}.json`,
        JSON.stringify({
          ...value,
          ...(nonDefaultSetting && { nonDefaultSetting }),
          assertions: entries.map(([featureId, status]) => ({
            featureId,
            kind: status === "supported" ? "positive" : "negative",
            assertionType: "query_reply",
            rawReplyRef: featureId,
            expected: "check",
            observed: status === "supported" ? "ok" : "no",
          })),
        }),
        ids,
        manifests,
      )
    }

    const oldSameCfg = buildRun(
      "r-old-same",
      "7.0.0-43-generic",
      "/out/ghostty-default.conf",
      "2026-11-29T10:00:00.000Z",
      oldSuite,
      { "sgr.underline.color": "supported", "sgr.underline.curly": "supported", "sgr.bold": "supported" },
    )
    const oldOtherCfg = buildRun(
      "r-old-other",
      "7.0.0-43-generic",
      "/out/ghostty-custom.conf",
      "2026-11-29T10:00:00.000Z",
      oldSuite,
      { "sgr.underline.color": "supported", "sgr.underline.curly": "supported", "sgr.bold": "supported" },
    )
    // Marked "older setup" on 7.0.0-48-generic by r-newer-48-other, yet still supersedes oldSameCfg (same config).
    // Its nonDefaultSetting covers only sgr.bold, so sgr.bold stays separate while sgr.underline.color still reopens.
    const newSameCfg = buildRun(
      "r-new-same",
      "7.0.0-48-generic",
      "/out/ghostty-default.conf",
      "2026-12-24T10:00:00.000Z",
      newSuite,
      { "sgr.underline.color": "unsupported", "sgr.underline.curly": "supported", "sgr.bold": "unsupported" },
      { setting: "bold_opt", value: "true", default: "off", features: ["sgr.bold"], launchEvidence: "bold_opt=true" },
    )
    const newer48OtherCfg = buildRun(
      "r-newer-48-other",
      "7.0.0-48-generic",
      "/out/ghostty-newer.conf",
      "2026-12-25T10:00:00.000Z",
      newerSuite,
      { "sgr.underline.color": "unsupported", "sgr.underline.curly": "supported", "sgr.bold": "supported" },
    )

    const history = linearHistory(["1".repeat(40), "2".repeat(40), "3".repeat(40)])
    const proj = projectResults(
      [oldSameCfg, oldOtherCfg, newSameCfg, newer48OtherCfg],
      ids,
      { currentProbeHash: newerSuite.probeHash, reopened: [] },
      [],
    )
    const findKey = (osVersion: string, config: string) =>
      Object.keys(proj.contexts).find(
        (key) => proj.contexts[key]!.subject?.osVersion === osVersion && proj.contexts[key]!.subject?.config === config,
      )!
    const keyOldSame = findKey("7.0.0-43-generic", "/out/ghostty-default.conf")
    const keyOldOther = findKey("7.0.0-43-generic", "/out/ghostty-custom.conf")
    const keyNewSame = findKey("7.0.0-48-generic", "/out/ghostty-default.conf")
    const keyNewer48 = findKey("7.0.0-48-generic", "/out/ghostty-newer.conf")

    const subjects = new Map<string, CurrentResult>([
      [
        "term:ghostty",
        { routeKey: "ghostty", os: "linux", contextKey: keyNewer48, selected: proj.contexts[keyNewer48]! },
      ],
    ])
    const pub = publicResults(proj, subjects, undefined, history)

    const ctxOldSame = pub.projection.contexts[keyOldSame]!
    const ctxOldOther = pub.projection.contexts[keyOldOther]!
    const ctxNewSame = pub.projection.contexts[keyNewSame]!

    expect(ctxNewSame.standing).toBe("older setup")
    expect(ctxOldSame.standing).toBe("current")
    // Superseded answer leaves featureResults and moves to reopened with exact reason; counts and score update.
    expect(ctxOldSame.featureResults["sgr.underline.color"]).toBeUndefined()
    expect(ctxOldSame.reopened?.["sgr.underline.color"]).toBe(
      "A newer test of the same version gives the opposite answer.",
    )
    expect(ctxOldSame.counts.supported).toBe(2)
    expect(ctxOldSame.score.supported).toBe(2)
    expect(ctxOldSame.complete).toBe(false)
    // Neighbour in the same setup and feature-scoped nonDefaultSetting row both stay untouched.
    expect(ctxOldSame.featureResults["sgr.underline.curly"]?.status).toBe("supported")
    expect(ctxOldSame.featureResults["sgr.bold"]?.status).toBe("supported")
    // Same pair with another setting stays untouched.
    expect(ctxOldOther.featureResults["sgr.underline.color"]?.status).toBe("supported")
    expect(ctxOldOther.reopened).toBeUndefined()
    expect(ctxOldOther.counts.supported).toBe(3)
    // Newer answer itself stays untouched.
    expect(ctxNewSame.featureResults["sgr.underline.color"]?.status).toBe("unsupported")
    expect(ctxNewSame.reopened).toBeUndefined()
    // Page payload (selectedByBackend) stays untouched.
    expect(pub.selectedByBackend["term:ghostty"]!.selected.featureResults["sgr.underline.color"]?.status).toBe(
      "unsupported",
    )
    expect(pub.selectedByBackend["term:ghostty"]!.selected.reopened).toBeUndefined()
  })
})
