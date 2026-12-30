/**
 * @failure The generated analysis text counts or links the nine environment positions (`device.env-*`): "covers 28
 *   features" on the device page, "273 features" on the features index, "9 features have no recorded support", and
 *   an analysis entry for each environment feature page, though no public page may show them (@cpo/term f16a5a52 Q2).
 * @level l2
 * @consumer terminfo.dev category, standard, feature and index analysis (scripts/generate-analysis.ts, read by the
 *   route loaders through docs/data/load-probes.ts)
 * @reach fs-read vendor/terminfo.dev/content/*.json (the real feature, category, standard and terminal catalogues)
 * @testonly none
 */
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { loadFeatures } from "@terminfo/catalog"
import { isEnvironmentGroup } from "@terminfo/probe-defs"
import { generateAnalysis } from "./generate-analysis.ts"
import { featurePageCounts } from "../docs/data/app-cells.ts"
import { NOT_TESTED } from "../docs/data/not-tested.ts"
import { publicFeatureIds, publicFeatures } from "../docs/data/public-features.ts"

// One reviewed context over the REAL catalogue stands in for the stored corpus: every graded id Supported, the
// nine environment positions recorded as stored (ungraded), so the analysis runs its own code on every id.
const corpus = vi.hoisted(() => ({ context: undefined as unknown }))
vi.mock("../docs/data/current-results.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../docs/data/current-results.ts")>()),
  loadCurrentResults: () => {
    const fixture = corpus.context as { projection: unknown } | undefined
    if (!fixture) throw new Error("analysis-public-features.test: no corpus fixture was set")
    return { projection: fixture.projection }
  },
  compatibilitySubjects: () => (corpus.context as { subjects: unknown }).subjects,
  joinedAppCells: () => (corpus.context as { joined: unknown }).joined,
}))

const root = join(import.meta.dirname, "..")
const catalog = loadFeatures(join(root, "content"))
const catalogIds = Object.keys(catalog)
const shownIds = catalogIds.filter((id) => !isEnvironmentGroup(id))
const TERMINAL = "ghostty"

type Subject = {
  key: string
  id: string
  kind: string
  os: string
  routeKey?: string
  version?: string
  /** What a second run with a setting on answered, as the selection attaches it to every cell here. */
  supplement?: unknown
  status: (id: string) => string
}

function storeContexts(list: Subject[]): void {
  const history: Record<string, unknown> = {}
  const subjects = new Map<string, unknown>()
  const joined = new Map<string, unknown>()
  for (const { key, id, kind, os, routeKey = key, version = "1.2.0", supplement, status } of list) {
    const context = `${kind}:${key}`
    const cells = Object.fromEntries(
      catalogIds.map((featureId) => [
        featureId,
        isEnvironmentGroup(featureId)
          ? { result: { featureId, status: "probe-todo" } }
          : {
              result: { featureId, status: status(featureId) },
              featureResult: { featureId, status: status(featureId) },
              origin: { runId: `run-${key}`, resultId: featureId },
              ...(supplement ? { supplement } : {}),
            },
      ]),
    )
    const joinedCells = Object.fromEntries(
      shownIds.map((featureId) => [
        featureId,
        { status: status(featureId), from: [{ context, status: status(featureId) }] },
      ]),
    )
    history[context] = [
      {
        runId: `run-${key}`,
        sha256: "a".repeat(64),
        measuredAt: "2026-11-08T00:00:00Z",
        suiteId: "fixture",
        subject: { id, kind, os, version },
      },
    ]
    subjects.set(key, {
      contextKey: context,
      routeKey,
      os,
      selected: { subject: { id, kind }, cells, contributingRunIds: [`run-${key}`], catalogIds },
    })
    joined.set(key, { contexts: [context], cells: joinedCells, counts: {} })
  }
  corpus.context = { projection: { history }, subjects, joined }
}

function storeOneContext(): void {
  storeContexts([{ key: TERMINAL, id: TERMINAL, kind: "term", os: "macos", status: () => "supported" }])
}

describe("what a feature page says its test leaves out (#45888)", () => {
  it('belongs to a feature with a page of its own and completes "Not tested: …"', () => {
    const pages = new Set(publicFeatureIds(catalog))
    for (const [id, words] of Object.entries(NOT_TESTED)) {
      expect(pages.has(id), id).toBe(true)
      expect(words, id).toMatch(/^(?:[a-z]|<code>|OSC |DEC|CSI )[^]*\.$/)
    }
  })
})

describe("the generated analysis covers the public catalogue only", () => {
  it("prints no count line of its own: the bar above the Analysis states the counts (#45920)", async () => {
    storeOneContext()
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const analysis = await generateAnalysis()
      const terminal = Object.entries(analysis).filter(([key]) => key.startsWith("terminals/"))
      expect(terminal.length).toBeGreaterThan(0)
      for (const [key, entry] of terminal) {
        expect(entry.analysis, key).not.toMatch(/\d+(?: of \d+)? supported · \d+ (?:un)?supported/)
      }
    } finally {
      warning.mockRestore()
    }
  })

  it("counts, lists and links no environment position", async () => {
    storeOneContext()
    // The fixture stores one context, so the generator names every other terminal as having no current runs; any
    // other warning fails the test.
    const warnings: string[] = []
    const warning = vi.spyOn(console, "warn").mockImplementation((message: unknown) => warnings.push(String(message)))
    const analysis = await generateAnalysis()
    warning.mockRestore()
    expect(analysis["reset/backend-reset-method"]).toBeUndefined()
    expect(analysis["reset/ris-full-reset"]?.analysis).toContain(
      "1 supported · 0 unsupported · 0 untestable · 0 no result yet",
    )
    expect(warnings.filter((line) => !/^Warning: Terminal .+ has no stored current runs$/.test(line))).toEqual([])
    const hiddenKeys = catalogIds
      .filter((id) => isEnvironmentGroup(id))
      .map((id) => `${id.split(".")[0]}/${catalog[id]?.slug ?? id.replaceAll(".", "-")}`)
    expect.soft(Object.keys(analysis).filter((key) => hiddenKeys.includes(key))).toEqual([])

    const device = shownIds.filter((id) => id.startsWith("device.") || catalog[id]?.tags?.includes("device"))
    expect.soft(analysis.device?.analysis).toContain(`category covers ${device.length} features`)
    expect.soft(analysis["features-index"]?.analysis).toContain(`covers <strong>${shownIds.length}</strong> features`)
    // Every graded id is Supported here, so a feature with no support could only be an environment position.
    expect.soft(analysis["features-index"]?.analysis).not.toContain("no recorded support")
    const tagged = (tag: string) => shownIds.filter((id) => catalog[id]?.tags?.includes(tag)).length
    expect.soft(analysis.iterm2?.analysis).toContain(`We test ${tagged("iterm2")} `)
    for (const [key, entry] of Object.entries(analysis)) {
      expect
        .soft(
          hiddenKeys.filter((page) => entry.analysis.includes(`/${page}"`)),
          key,
        )
        .toEqual([])
    }
  })
})

describe("a page about a group of features never turns a missing result into a No (#45888)", () => {
  const GROUPS = ["text", "vt100", "baseline/core", "baseline/legacy", "dec-private-modes"]
  let links: Record<string, string> = {}
  const analyse = async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    const analysis = await generateAnalysis()
    warning.mockRestore()
    links = Object.fromEntries(Object.entries(analysis).map(([key, entry]) => [key, entry.analysis]))
    return Object.fromEntries(
      Object.entries(analysis).map(([key, entry]) => [key, entry.analysis.replace(/<[^>]+>/g, "")]),
    )
  }

  it("names nobody as the lowest, and an app and a library of the same name stay apart", async () => {
    storeContexts([
      {
        key: "app-wezterm",
        id: "wezterm",
        kind: "term",
        os: "linux",
        status: (id) => (id === "text.basic" ? "unsupported" : "supported"),
      },
      { key: "wezterm", id: "wezterm", kind: "lib", os: "linux", status: () => "supported" },
      { key: "kitty", id: "kitty", kind: "term", os: "macos", status: () => "probe-todo" },
    ])
    const said = await analyse()
    for (const key of GROUPS) {
      expect(said[key], key).toContain("Supported in:")
      expect(said[key], key).toContain("library WezTerm")
      // Kitty has no result here at all. The old box said "Lowest: Kitty, with 0 of 57 VT100 features supported".
      expect(said[key], key).not.toMatch(/Kitty/)
      expect(said[key], key).not.toMatch(/Lowest|Less than full|\b0 of \d/)
    }
    expect(said.text).toMatch(/are Supported in: library WezTerm\. In each of the others/)
    expect(said.text).toMatch(/Among the most often Unsupported: .+ \(once\)/)
    expect(said["baseline/legacy"]).toMatch(/are Supported in: app WezTerm; library WezTerm\./)
    // Each name opens its own page: the app's results, not its library's.
    expect(links["baseline/legacy"]).toMatch(
      /app <a href="\/terminals\/app-wezterm"[^>]*>WezTerm<\/a>; library <a href="\/terminals\/wezterm"[^>]*>WezTerm<\/a>/,
    )
  })

  // @failure the sentence named no setting at all, because it asked the joined cells, which carry no run (@dev/37, Dec 28).
  it("says how many of the red results have a setting, from the list and from our own second run", async () => {
    const CHECKSUM = "editing.decrqcra"
    const status = (id: string) => (id === CHECKSUM ? "unsupported" : "supported")
    const xterm = { key: "xterm", id: "xterm", kind: "term", os: "linux", version: "414", status }
    const own = {
      ...{ key: "ghostty", id: "ghostty", kind: "term", os: "linux", status },
      supplement: {
        filled: false,
        noted: "supported",
        qualifier: "with checksums on",
        declaredDefault: "by default: checksums off",
      },
    }
    const sentence = async (list: Subject[]) => {
      storeContexts(list)
      return /Among the most often Unsupported: ([^.]+)/.exec((await analyse())["baseline/legacy"]!)?.[1]
    }
    const name = publicFeatures(catalog)[CHECKSUM]!.name
    expect(await sentence([xterm])).toBe(`${name} (once, off by default)`)
    expect(await sentence([xterm, own])).toBe(`${name} (2 times, each time off by default)`)
    const kitty = { key: "kitty", id: "kitty", kind: "term", os: "macos", status }
    expect(await sentence([xterm, own, kitty])).toBe(`${name} (3 times, 2 of them off by default)`)
    expect(await sentence([kitty])).toBe(`${name} (once)`)
  })

  it("says so when nobody has all of them", async () => {
    storeContexts([{ key: "kitty", id: "kitty", kind: "term", os: "macos", status: () => "probe-todo" }])
    const said = await analyse()
    for (const key of GROUPS) {
      expect(said[key], key).toContain("In every terminal and library at least one result is")
      expect(said[key], key).not.toContain("most often Unsupported")
    }
  })

  it("recommends a baseline for a framework and doesn't say the framework requires it", async () => {
    storeOneContext()
    const said = (await analyse())["framework/textual"]
    expect(said).toContain("We recommend the Modern TUI baseline for Textual, ")
    expect(said).not.toMatch(/requires|\b\d+ of \d+/)
  })
})

describe("the feature summary counts only the displayed apps and headless backends", () => {
  it("keeps untestable and missing rows out of failures and skips excluded and multiplexer rows", () => {
    const rows = [
      { name: "Ghostty", type: "term", result: "supported" },
      { name: "iTerm2", type: "term", result: "unsupported" },
      { name: "Terminal", type: "term", result: "untestable" },
      { name: "Kitty", type: "term", result: "unknown" },
      { name: "vterm", type: "lib", result: "supported" },
      { name: "libvterm", type: "lib", result: "app-only" },
      { name: "tmux", type: "mux", result: "supported" },
    ]
    expect(featurePageCounts(rows, "fixture")).toBe("2 supported · 1 unsupported · 1 untestable · 1 no result yet")
  })

  it("reports no failures when every app is untestable", () => {
    const rows = Array.from({ length: 19 }, (_, i) => ({ name: String(i), type: "term", result: "untestable" }))
    expect(featurePageCounts(rows, "fixture")).toBe("0 supported · 0 unsupported · 19 untestable · 0 no result yet")
  })

  it("still refuses an undecided status from the page loader", () => {
    expect(() => featurePageCounts([{ name: "Kitty", type: "term", result: "probe-invalid" }], "fixture")).toThrow(
      "Kitty: fixture reached the feature page with undecided result",
    )
  })
})
