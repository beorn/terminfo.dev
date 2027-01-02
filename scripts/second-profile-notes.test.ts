/**
 * @failure A second declared profile's answer replaces a default result that could not be tested (Screen's
 *   alternate-screen exit would read Supported beside an Unsupported enter), or fills one the default launch left
 *   open (Screen's 24-bit colour would read plain Supported), a stored truecolor-only run loses its words or takes
 *   the new profile's, tmux's set-titles profile stops deciding its six rows, or the page says nothing beside a result
 *   a profile answered differently, because the data the browser gets left the marker out (#44175 row 8, @cpo/term
 *   fff8c662, 3b5afe1a).
 * @level l1
 * @consumer projectResults and publicResults, the one selection every page reads; loadClientProbes, the data the
 *   browser gets; and the label every card prints.
 * @testonly none
 */
import { describe, expect, test, vi } from "vitest"
import { loadFeatures } from "@terminfo/catalog"
import { MUX_OUTER_LOG_ROWS, MUX_OUTER_ROWS } from "@terminfo/probe-defs"
import type { LoadedRun } from "@terminfo/run-parser"
import { CONTENT_DIR, loadStoredRuns } from "../packages/admin/corpus-placement.ts"
import { probeHash } from "../packages/admin/versions.ts"
import { ZELLIJ_CLIPBOARD_READ_CONFIG } from "../packages/terminfo.dev/src/disposable-receipt.ts"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import {
  ALTSCREEN_TRUECOLOR_ON,
  LINUX_SUPPLEMENTS,
  MUX_DEFAULT_CONFIG,
  READ_ALLOWED,
  SCREEN_ALTSCREEN_TRUECOLOR_CONFIG,
  SCREEN_TRUECOLOR_CONFIG,
  SET_TITLES_ON,
  TRUECOLOR_ON,
  checkSupplement,
  supplementOf,
} from "../docs/data/context-supplements.ts"
import { compatibilitySubjects, contributingRuns, joinedAppCells } from "../docs/data/current-results.ts"
import { secondProfileNote, testedWithSentence } from "../docs/data/non-default-setting.ts"
import { loadClientProbes } from "../docs/data/probes.data.ts"
import { publicResults } from "../docs/data/public-results.ts"
import { isSameLaunchBut, projectResults } from "../docs/data/selected-results.ts"

// The page loader reads the whole stored corpus through loadCurrentResults. Here it is handed Screen's two stored
// runs of one pass instead, so the last test runs the loader itself, publication and the cut-down for the browser
// included, in seconds. Every other export of the module stays the real one.
vi.mock("../docs/data/current-results.ts", async (original) => ({
  ...(await original<typeof import("../docs/data/current-results.ts")>()),
  loadCurrentResults: async () => ({ projection: project([placedRun(SCREEN_DEFAULT), placedRun(SCREEN_TRUECOLOR)]) }),
}))

// Placed Screen 5.0.3 runs of one pass (Nov 29): the default launch and the truecolor-only launch.
const SCREEN_DEFAULT = "10c96c655e6382c035c3009f12e6f363"
const SCREEN_TRUECOLOR = "fc2fe4d918045a08c14fc85382d0e3ef"
// A placed Screen 5.0.3 default launch (Nov 27) that tried the three colour rows and could not decide them.
const SCREEN_UNDECIDED = "d8d79b06152b6ae1c0f24d620d21c187"
// Placed tmux 3.8 runs of one pass (Nov 28): the default launch reads the pointer row Untestable, set-titles decides it.
const TMUX_DEFAULT = "5f186b8bbb07576bd4d18d87eacf5efd"
const TMUX_SET_TITLES = "23ecc74f3376c6029f722389772e7167"
// A placed tmux 3.8 default launch (Dec 15) that did not try the rows read from the outer record.
const TMUX_NOT_TRIED = "875070c393e0124c3c33752b3dc66063"
// Placed Alacritty 0.17.0 runs of one pass (Nov 29): the default launch, and the launch with clipboard read allowed.
const ALACRITTY_DEFAULT = "06884aaf8f8df43cd438d2d5dc5882e6"
const ALACRITTY_READ_ALLOWED = "0a4fa5564e98528d2a1c99d27dab8077"
// Placed WezTerm runs of one pass (Dec 23): the default launch, and the launch the same profile makes there, which
// sets nothing, because WezTerm has no setting for clipboard reading.
const WEZTERM_DEFAULT = "30f926e989e85cde2fdc922b0f277480"
const WEZTERM_READ_ALLOWED = "855b26751a6137293f07a64f066bb129"
// Placed Zellij 0.46.1 & Herdr 0.9.5 default launches (Dec 30): osc52-write Supported, osc52-read & osc52-clipboard open.
const ZELLIJ_DEFAULT = "dd5ed6f9769e2162205bf4e4541c7a0d"
const HERDR_DEFAULT = "407808d66fc9972350475b4b50371c3e"
const PROFILE_RUN = "44175000000000000000000000000008"
const TITLES_RUN = "44175000000000000000000000000015"
const HIDDEN_NEWER_RUN = "34529000000000000000000000000116"
const HIDDEN_OLDER_RUN = "34529000000000000000000000000117"
const HIDDEN_SKIPPED_RUN = "34529000000000000000000000000118"
const KERNEL_48_DEFAULT_RUN = "34529000000000000000000000000148"
const KERNEL_48_SUP_RUN = "34529000000000000000000000000149"
const ZELLIJ_ALLOW_RUN = "34529000000000000000000000000119"
const HERDR_ALLOW_RUN = "34529000000000000000000000000121"
const ZELLIJ_CLIP_CFG_RUN = "34529000000000000000000000000123"

const COLOUR = ["sgr.fg.truecolor", "sgr.bg.truecolor", "extensions.truecolor"]
const EXIT = "modes.alt-screen.exit"
const ALT_SCREEN = [
  "modes.alt-screen.enter",
  EXIT,
  "modes.altscreen-1047",
  "modes.altscreen-47",
  "scrollback.alt-screen",
]
const EIGHT = [...COLOUR, ...ALT_SCREEN]
const POINTER = "extensions.osc22-pointer"
// The rows read from the outer terminal's command record, by name (@cpo/term 25fbddeb).
const OUTER = [
  "extensions.kitty-graphics",
  "extensions.osc701-locale",
  "extensions.osc702-version",
  "extensions.osc776-cell-size",
  "extensions.osc7770-font-size",
]

const catalog = Object.keys(loadFeatures(CONTENT_DIR))
const fixtureIds = new Set([
  SCREEN_DEFAULT,
  SCREEN_TRUECOLOR,
  SCREEN_UNDECIDED,
  TMUX_DEFAULT,
  TMUX_SET_TITLES,
  TMUX_NOT_TRIED,
  ALACRITTY_DEFAULT,
  ALACRITTY_READ_ALLOWED,
  WEZTERM_DEFAULT,
  WEZTERM_READ_ALLOWED,
  ZELLIJ_DEFAULT,
  HERDR_DEFAULT,
])
const placed = loadStoredRuns(CONTENT_DIR, catalog, (run) => (fixtureIds.has(run.runId) ? run : null))

function placedRun(runId: string): LoadedRun {
  const run = placed.find((candidate) => candidate?.runId === runId)
  if (!run) throw new Error(`placed run ${runId} is absent from ${CONTENT_DIR}`)
  return run
}

/**
 * A launch of Screen's second profile that says yes to all eight: the placed truecolor-only run, a minute later, with
 * the new profile's recorded config and its own Supported colour answer copied onto the five alternate-screen rows.
 */
function profileRun(): LoadedRun {
  const truecolor = placedRun(SCREEN_TRUECOLOR)
  const yes = truecolor.results?.find((result) => result.featureId === "sgr.fg.truecolor")
  if (yes?.status !== "supported") throw new Error(`${SCREEN_TRUECOLOR} no longer reads sgr.fg.truecolor Supported`)
  return {
    ...truecolor,
    runId: PROFILE_RUN,
    measuredAt: new Date(Date.parse(truecolor.measuredAt) + 60_000).toISOString(),
    subject: { ...truecolor.subject, config: SCREEN_ALTSCREEN_TRUECOLOR_CONFIG },
    results: truecolor.results?.map((result) =>
      ALT_SCREEN.includes(result.featureId) ? { ...yes, featureId: result.featureId } : result,
    ),
  }
}

/**
 * The default launch of the Nov 29 pass, had it left `ids` open. A colour row takes the open result the Nov 27
 * default launch really stored for it (tried, the two frames read the same); another row takes that launch's open
 * foreground-colour result under its own id.
 */
function defaultLeavingOpen(ids: readonly string[]): LoadedRun {
  const base = placedRun(SCREEN_DEFAULT)
  const undecided = placedRun(SCREEN_UNDECIDED).results ?? []
  const openFor = (id: string) => {
    const from = COLOUR.includes(id) ? id : COLOUR[0]
    const open = undecided.find((result) => result.featureId === from)
    if (open?.status !== "probe-todo" || open.attempt.scope === "none") {
      throw new Error(`${SCREEN_UNDECIDED} no longer leaves ${from} open after trying it`)
    }
    return { ...open, featureId: id }
  }
  return {
    ...base,
    results: base.results?.map((result) => (ids.includes(result.featureId) ? openFor(result.featureId) : result)),
  }
}

function project(runs: LoadedRun[]) {
  return projectResults(runs, catalog, { currentProbeHash: probeHash() }, [])
}

function contextOf(runs: LoadedRun[], id: string) {
  const context = Object.values(project(runs).contexts).find((summary) => summary.subject?.id === id)
  if (!context) throw new Error(`no ${id} context composed from ${runs.map((run) => run.runId).join(", ")}`)
  return context
}

test("Screen's second profile answers exactly its eight results; the truecolor-only profile is kept for stored runs", () => {
  expect(LINUX_SUPPLEMENTS.screen).toEqual([ALTSCREEN_TRUECOLOR_ON])
  expect([...ALTSCREEN_TRUECOLOR_ON.featureIds].sort()).toEqual([...EIGHT].sort())
  for (const id of EIGHT) expect(catalog, id).toContain(id)
  expect(ALTSCREEN_TRUECOLOR_ON.launcherArgs).toEqual([
    "--clipboard-profile",
    "default",
    "--mux-profile",
    "altscreen-truecolor",
  ])
  const screen = (config: string) => ({ kind: "mux", id: "screen", os: "linux", config, permissions: null })
  expect(supplementOf(screen(SCREEN_ALTSCREEN_TRUECOLOR_CONFIG))).toBe(ALTSCREEN_TRUECOLOR_ON)
  expect(supplementOf(screen(SCREEN_TRUECOLOR_CONFIG))).toBe(TRUECOLOR_ON)
  expect(supplementOf(screen(MUX_DEFAULT_CONFIG))).toBeUndefined()
  expect(supplementOf({ ...screen(SCREEN_ALTSCREEN_TRUECOLOR_CONFIG), id: "tmux" })).toBeUndefined()
})

test("under Screen's second profile every default result stays the main one, the one that could not be tested included", () => {
  const before = contextOf([placedRun(SCREEN_DEFAULT)], "screen")
  const screen = contextOf([placedRun(SCREEN_DEFAULT), profileRun()], "screen")
  for (const id of ALT_SCREEN) {
    const cell = screen.cells[id]
    expect(cell?.origin, id).toEqual({ runId: SCREEN_DEFAULT, resultId: id })
    expect(cell?.featureResult?.status, id).toBe(id === EXIT ? "untestable" : "unsupported")
    // Status, reason and tests are the default run's own, untouched.
    expect(cell?.result, id).toEqual(before.cells[id]?.result)
    expect(cell?.supplement, id).toEqual({
      name: "altscreen-truecolor-on",
      qualifier: "with altscreen on",
      runId: PROFILE_RUN,
      declaredDefault: ALTSCREEN_TRUECOLOR_ON.declaredDefaults.screen,
      filled: false,
      noted: "supported",
    })
  }
}, 60_000)

test("the stored truecolor-only run keeps its own words, until a run of the second profile is newer", () => {
  const stored = contextOf([placedRun(SCREEN_DEFAULT), placedRun(SCREEN_TRUECOLOR)], "screen")
  for (const id of COLOUR) {
    expect(stored.cells[id]?.featureResult?.status, id).toBe("unsupported")
    expect(stored.cells[id]?.supplement, id).toMatchObject({
      name: "truecolor-on",
      qualifier: "with truecolor on",
      runId: SCREEN_TRUECOLOR,
      filled: false,
      noted: "supported",
    })
  }
  for (const id of ALT_SCREEN) expect(stored.cells[id]?.supplement, id).toBeUndefined()
  const later = contextOf([placedRun(SCREEN_DEFAULT), placedRun(SCREEN_TRUECOLOR), profileRun()], "screen")
  for (const id of EIGHT) {
    expect(later.cells[id]?.origin.runId, id).toBe(SCREEN_DEFAULT)
    expect(later.cells[id]?.supplement, id).toMatchObject({
      name: "altscreen-truecolor-on",
      qualifier: (COLOUR as readonly string[]).includes(id) ? "with truecolor on" : "with altscreen on",
      runId: PROFILE_RUN,
      filled: false,
      noted: "supported",
    })
  }
}, 60_000)

test("neither of Screen's profiles fills a result the default launch left open", () => {
  const staysOpen = (runs: LoadedRun[], ids: readonly string[]) => {
    const screen = contextOf(runs, "screen")
    for (const id of ids) {
      // Still the default launch's own open result: no profile run behind it, no line beside it.
      expect(screen.cells[id]?.origin, id).toEqual({ runId: SCREEN_DEFAULT, resultId: id })
      expect(screen.cells[id]?.result.status, id).toBe("probe-todo")
      expect(screen.cells[id]?.supplement, id).toBeUndefined()
    }
    return screen
  }
  // The stored truecolor-only run said Supported for all three; before this rule it became their result.
  staysOpen([defaultLeavingOpen(COLOUR), placedRun(SCREEN_TRUECOLOR)], COLOUR)
  // The second profile, beside a default launch that decided none of its eight.
  staysOpen([defaultLeavingOpen(EIGHT), profileRun()], EIGHT)
  // A decided result in the same launch still gets its line.
  const mixed = staysOpen([defaultLeavingOpen(COLOUR), profileRun()], COLOUR)
  for (const id of ALT_SCREEN) {
    expect(mixed.cells[id]?.supplement, id).toMatchObject({ runId: PROFILE_RUN, filled: false, noted: "supported" })
  }
  // Declared for every id each profile answers, so an id added to one later cannot fill either.
  expect(TRUECOLOR_ON.notesOnly).toEqual(TRUECOLOR_ON.featureIds)
  expect(ALTSCREEN_TRUECOLOR_ON.notesOnly).toEqual(ALTSCREEN_TRUECOLOR_ON.featureIds)
}, 60_000)

test("a profile that may replace an untestable default but not note beside a decided one is refused by name", () => {
  expect(() => checkSupplement(SET_TITLES_ON)).not.toThrow()
  expect(() => checkSupplement({ ...SET_TITLES_ON, notesDecided: undefined })).toThrow(
    "Context supplement set-titles-on: replacesUntestable needs notesDecided",
  )
})

test("tmux's set-titles profile is the one profile that replaces a default result that could not be tested", () => {
  // Every declared profile: the ones the collection runs, and the stored truecolor-only one.
  const declared = [...new Set([...Object.values(LINUX_SUPPLEMENTS).flat(), TRUECOLOR_ON])]
  expect(declared.filter((profile) => profile.replacesUntestable).map((profile) => profile.name)).toEqual([
    SET_TITLES_ON.name,
  ])
  const alone = contextOf([placedRun(TMUX_DEFAULT)], "tmux")
  expect(alone.cells[POINTER]?.featureResult?.status).toBe("untestable")
  const tmux = contextOf([placedRun(TMUX_DEFAULT), placedRun(TMUX_SET_TITLES)], "tmux")
  expect(tmux.cells[POINTER]?.origin).toEqual({ runId: TMUX_SET_TITLES, resultId: POINTER })
  expect(tmux.cells[POINTER]?.featureResult?.status).toBe("unsupported")
  expect(tmux.cells[POINTER]?.supplement).toMatchObject({ name: "set-titles-on", filled: true })
}, 60_000)

test("tmux's set-titles profile also decides the five results read from the outer terminal's record", () => {
  const [NOT_TRIED, DECIDED] = ["extensions.osc701-locale", "extensions.osc702-version"]
  const base = placedRun(TMUX_DEFAULT)
  for (const id of OUTER) expect(base.results?.find((result) => result.featureId === id)?.status, id).toBe("untestable")
  // The default launch as placed, but for two rows: OSC 701 as the Dec 15 launch stored it (not tried), and OSC 702
  // decided by the launch itself, with this run's own Supported title result under its id.
  const notTried = placedRun(TMUX_NOT_TRIED).results?.find((result) => result.featureId === NOT_TRIED)
  expect([notTried?.status, notTried?.attempt.scope]).toEqual(["probe-todo", "none"])
  const yes = base.results?.find((result) => result.featureId === "extensions.osc2-title")
  expect(yes?.status).toBe("supported")
  const defaults: LoadedRun = {
    ...base,
    results: base.results?.map((result) =>
      result.featureId === NOT_TRIED
        ? notTried!
        : result.featureId === DECIDED
          ? { ...yes!, featureId: DECIDED }
          : result,
    ),
  }
  // The placed set-titles run, a minute later, answering the five as it answered the pointer row: tmux forwarded none.
  const titles = placedRun(TMUX_SET_TITLES)
  const no = titles.results?.find((result) => result.featureId === POINTER)
  expect(no?.status).toBe("unsupported")
  const answering: LoadedRun = {
    ...titles,
    runId: TITLES_RUN,
    measuredAt: new Date(Date.parse(titles.measuredAt) + 60_000).toISOString(),
    results: titles.results?.map((result) =>
      OUTER.includes(result.featureId) ? { ...no!, featureId: result.featureId } : result,
    ),
  }
  const tmux = contextOf([defaults, answering], "tmux")
  // Not tried, or Untestable under the default config: the profile's answer is the result, and says whose it is.
  for (const id of OUTER.filter((id) => id !== DECIDED)) {
    expect(tmux.cells[id]?.origin, id).toEqual({ runId: TITLES_RUN, resultId: id })
    expect(tmux.cells[id]?.featureResult?.status, id).toBe("unsupported")
    expect(tmux.cells[id]?.supplement, id).toMatchObject({ name: "set-titles-on", filled: true })
  }
  // A result the default launch decided itself stays; the profile's answer is a note beside it.
  expect(tmux.cells[DECIDED]?.origin).toEqual({ runId: TMUX_DEFAULT, resultId: DECIDED })
  expect(tmux.cells[DECIDED]?.featureResult?.status).toBe("supported")
  expect(tmux.cells[DECIDED]?.supplement).toMatchObject({ runId: TITLES_RUN, filled: false, noted: "unsupported" })
  // The profile's rows by name: pointer, checksum, OSC 633 E, DECSCLM, OSC 1/117/119 (Piece 127), and both outer-record lists, no other (#34529 Piece 116 / Piece 127).
  expect([...SET_TITLES_ON.featureIds].sort()).toEqual(
    [
      POINTER,
      "editing.decrqcra",
      "extensions.osc633-e",
      "modes.decsclm",
      "extensions.osc1-icon",
      "extensions.osc117-reset-highlight-bg",
      "extensions.osc119-reset-highlight-fg",
      "extensions.kitty-graphics.transmit",
      ...Object.keys(MUX_OUTER_ROWS),
      ...Object.keys(MUX_OUTER_LOG_ROWS),
    ].sort(),
  )
}, 60_000)

test("a default launch that was refused the clipboard read keeps its no, with the allow launch's yes beside it", () => {
  const READ = "extensions.osc52-read"
  const allowed = placedRun(ALACRITTY_READ_ALLOWED)
  // This stored launch holds both answers a read can give, each decided from the reply: its read row, and its sum row.
  const stored = (id: string, status: string) => {
    const result = allowed.results?.find((entry) => entry.featureId === id)
    if (result?.status !== status) throw new Error(`${ALACRITTY_READ_ALLOWED} no longer reads ${id} ${status}`)
    return { ...result, featureId: READ }
  }
  const reading = (run: LoadedRun, read: ReturnType<typeof stored>): LoadedRun => ({
    ...run,
    results: run.results?.map((result) => (result.featureId === READ ? read : result)),
  })
  const alacritty = contextOf(
    [
      reading(placedRun(ALACRITTY_DEFAULT), stored(READ, "unsupported")),
      reading(allowed, stored("extensions.osc52-clipboard", "supported")),
    ],
    "alacritty",
  )
  const cell = alacritty.cells[READ]
  expect(cell?.origin.runId).toBe(ALACRITTY_DEFAULT)
  expect(cell?.featureResult?.status).toBe("unsupported")
  expect(cell?.supplement).toMatchObject({ name: "read-allowed", filled: false, noted: "supported" })
  expect(secondProfileNote(cell?.featureResult?.status, cell?.supplement)).toBe(
    'off by default, passed with clipboard read allowed (terminal.osc52 = "CopyPaste")',
  )
}, 60_000)

test("a card says which setting a profile's run tested with, only where the profile states the program's default", () => {
  const READ = "extensions.osc52-read"
  const said = (runs: LoadedRun[], subject: string, id: string) => {
    const projection = project(runs)
    const subjects = compatibilitySubjects(projection, CONTENT_DIR)
    const published = publicResults(projection, subjects, joinedAppCells(projection, subjects, CONTENT_DIR))
    const context = Object.values(published.projection.contexts).find((summary) => summary.subject?.id === subject)
    if (!context) throw new Error(`no published ${subject} context`)
    const result = context.featureResults[id]
    return [
      result?.status,
      result?.supplement?.filled,
      testedWithSentence(result?.status, result?.supplement),
      secondProfileNote(result?.status, result?.supplement),
    ]
  }
  // Every profile that names a setting states what the program does without it; the sentence depends on that.
  for (const [supplement, subject] of [
    [SET_TITLES_ON, "tmux"],
    [TRUECOLOR_ON, "screen"],
    [ALTSCREEN_TRUECOLOR_ON, "screen"],
    [READ_ALLOWED, "alacritty"],
  ] as const) {
    expect(supplement.declaredDefaults[subject], supplement.name).toMatch(/^by default: /)
  }
  expect(said([placedRun(TMUX_DEFAULT), placedRun(TMUX_SET_TITLES)], "tmux", POINTER)).toEqual([
    "unsupported",
    true,
    "Tested with set-titles on.",
    undefined,
  ])
  expect(said([placedRun(ALACRITTY_DEFAULT), placedRun(ALACRITTY_READ_ALLOWED)], "alacritty", READ)).toEqual([
    "unsupported",
    true,
    'Tested with clipboard read allowed (terminal.osc52 = "CopyPaste").',
    undefined,
  ])
  // WezTerm has no setting for clipboard reading: the profile states no default for it, its launch sets nothing, and
  // its two results stay without the sentence.
  expect(READ_ALLOWED.declaredDefaults.wezterm).toBeUndefined()
  for (const id of [READ, "extensions.osc52-clipboard"]) {
    expect(said([placedRun(WEZTERM_DEFAULT), placedRun(WEZTERM_READ_ALLOWED)], "wezterm", id), id).toEqual([
      "unsupported",
      true,
      undefined,
      undefined,
    ])
  }
  // A result the profile only noted keeps its bold line and gets no sentence: a card never has both.
  expect(said([placedRun(SCREEN_DEFAULT), placedRun(SCREEN_TRUECOLOR)], "screen", COLOUR[0]!)).toEqual([
    "unsupported",
    false,
    undefined,
    "off by default, passed with truecolor on",
  ])
}, 60_000)

test("the page says beside each of the eight what the profile answered, in the profile's own words", () => {
  const said = (runs: LoadedRun[]) => {
    const projection = project(runs)
    const subjects = compatibilitySubjects(projection, CONTENT_DIR)
    const published = publicResults(projection, subjects, joinedAppCells(projection, subjects, CONTENT_DIR))
    const screen = Object.values(published.projection.contexts).find((summary) => summary.subject?.id === "screen")
    if (!screen) throw new Error("no published Screen context")
    return Object.fromEntries(
      EIGHT.map((id) => {
        const result = screen.featureResults[id]
        return [id, [result?.status, secondProfileNote(result?.status, result?.supplement)]]
      }),
    )
  }
  // Today's stored runs, with no new run: the three colour results get their line.
  expect(said([placedRun(SCREEN_DEFAULT), placedRun(SCREEN_TRUECOLOR)])).toEqual({
    ...Object.fromEntries(COLOUR.map((id) => [id, ["unsupported", "off by default, passed with truecolor on"]])),
    ...Object.fromEntries(ALT_SCREEN.map((id) => [id, [id === EXIT ? "untestable" : "unsupported", undefined]])),
  })
  expect(said([placedRun(SCREEN_DEFAULT), profileRun()])).toEqual(
    Object.fromEntries(
      EIGHT.map((id) => [
        id,
        [
          id === EXIT ? "untestable" : "unsupported",
          (COLOUR as readonly string[]).includes(id)
            ? "off by default, passed with truecolor on"
            : id === EXIT
              ? "passed with altscreen on"
              : "off by default, passed with altscreen on",
        ],
      ]),
    ),
  )
  // A result the default launch left open is not published as Supported, and no line stands beside it.
  const open = said([defaultLeavingOpen(COLOUR), placedRun(SCREEN_TRUECOLOR)])
  for (const id of COLOUR) {
    expect(open[id]?.[0], id).not.toBe("supported")
    expect(open[id]?.[1], id).toBeUndefined()
  }
}, 60_000)

test("the data the browser gets still carries the profile's line", async () => {
  // The real loader: stored runs, selection, publication, then the cut-down every page component reads.
  const client = await loadClientProbes()
  const screen = Object.values(client.selectedByBackend).find((entry) => entry.selected.subject?.id === "screen")
  if (!screen) throw new Error("the client data holds no Screen context")
  for (const id of COLOUR) {
    const result = screen.selected.featureResults[id]
    expect(result?.status, id).toBe("unsupported")
    expect(result?.supplement, id).toEqual({
      name: "truecolor-on",
      qualifier: "with truecolor on",
      runId: SCREEN_TRUECOLOR,
      declaredDefault: TRUECOLOR_ON.declaredDefaults.screen,
      filled: false,
      noted: "supported",
    })
    expect(secondProfileNote(result?.status, result?.supplement), id).toBe("off by default, passed with truecolor on")
  }
  for (const id of ALT_SCREEN) expect(screen.selected.featureResults[id]?.supplement, id).toBeUndefined()
}, 120_000)

// @failure Kitty and Ghostty got a second setup, and the clipboard run measured on its own then filled no row (#34529).
describe("a second launch finds the setup it was started like", () => {
  const launch = (config: string) => ({ config }) as never
  const plain = "/bin/kitty --config NONE --listen-on unix:/out/kitty-aa.sock bun index.js"
  const allowed =
    "/bin/kitty --config NONE --listen-on unix:/out/kitty-bb.sock -o clipboard_control=read-clipboard bun index.js"

  test("takes the launch that differs only by the one setting", () => {
    expect(isSameLaunchBut(launch(plain), launch(allowed))).toBe(true)
  })

  test("refuses a launch with another setting of its own, or without one of the shared ones", () => {
    const bare = plain.replace("--config NONE ", "")
    const scrollbar = plain.replace(" bun", " -o scrollbar=never bun")
    for (const other of [bare, scrollbar, allowed]) {
      expect(isSameLaunchBut(launch(other), launch(allowed)), other).toBe(false)
    }
  })
})

describe("no silent drop of hidden supplement answers and mux clipboard supplements (#34529 Piece 116)", () => {
  const ALLOWED_PERMS = "clipboard: read=allow,write=allow"
  const READ = "extensions.osc52-read"
  const CLIP = "extensions.osc52-clipboard"
  // A row outside SET_TITLES_ON.featureIds that tmux default leaves open or untestable.
  const UNLISTED_ROW = "extensions.osc8"

  test("a newer supplement run holding a decided row outside its featureIds stops the build by name", () => {
    const base = placedRun(TMUX_DEFAULT)
    const titles = placedRun(TMUX_SET_TITLES)
    const no = titles.results?.find((entry) => entry.featureId === POINTER)
    expect(no?.status).toBe("unsupported")
    const notTried = placedRun(TMUX_NOT_TRIED).results?.find((entry) => entry.featureId === "extensions.osc701-locale")
    expect(notTried?.status).toBe("probe-todo")
    const defaultOpen: LoadedRun = {
      ...base,
      results: base.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...notTried!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    const newerHidden: LoadedRun = {
      ...titles,
      runId: HIDDEN_NEWER_RUN,
      measuredAt: new Date(Date.parse(base.measuredAt) + 60_000).toISOString(),
      results: titles.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...no!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    expect(() => compatibilitySubjects(project([defaultOpen, newerHidden]), CONTENT_DIR)).toThrow(
      new RegExp(`${HIDDEN_NEWER_RUN}.*${UNLISTED_ROW}|${UNLISTED_ROW}.*${HIDDEN_NEWER_RUN}`),
    )
  }, 60_000)

  test("an older supplement run holding an unlisted decided row does not stop the build", () => {
    const base = placedRun(TMUX_DEFAULT)
    const titles = placedRun(TMUX_SET_TITLES)
    const no = titles.results?.find((entry) => entry.featureId === POINTER)
    const untestable = base.results?.find((entry) => entry.featureId === POINTER)
    expect(untestable?.status).toBe("untestable")
    // Default tried UNLISTED_ROW later than the supplement run (and even left it untestable).
    const defaultLater: LoadedRun = {
      ...base,
      results: base.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...untestable!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    const olderHidden: LoadedRun = {
      ...titles,
      runId: HIDDEN_OLDER_RUN,
      measuredAt: new Date(Date.parse(base.measuredAt) - 60_000).toISOString(),
      results: titles.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...no!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    expect(() => compatibilitySubjects(project([defaultLater, olderHidden]), CONTENT_DIR)).not.toThrow()
  }, 60_000)

  test("both untestable on an unlisted row does not stop, while a Yes or No against untestable still stops", () => {
    const base = placedRun(TMUX_DEFAULT)
    const titles = placedRun(TMUX_SET_TITLES)
    const no = titles.results?.find((entry) => entry.featureId === POINTER)!
    const untestable = base.results?.find((entry) => entry.featureId === POINTER)!
    expect(no.status).toBe("unsupported")
    expect(untestable.status).toBe("untestable")
    const defaultUntestable: LoadedRun = {
      ...base,
      results: base.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...untestable, featureId: UNLISTED_ROW } : entry,
      ),
    }
    const newerBothUntestable: LoadedRun = {
      ...titles,
      runId: HIDDEN_NEWER_RUN,
      measuredAt: new Date(Date.parse(base.measuredAt) + 60_000).toISOString(),
      results: titles.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...untestable, featureId: UNLISTED_ROW } : entry,
      ),
    }
    expect(() => compatibilitySubjects(project([defaultUntestable, newerBothUntestable]), CONTENT_DIR)).not.toThrow()

    const newerNoAgainstUntestable: LoadedRun = {
      ...titles,
      runId: HIDDEN_NEWER_RUN,
      measuredAt: new Date(Date.parse(base.measuredAt) + 60_000).toISOString(),
      results: titles.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...no, featureId: UNLISTED_ROW } : entry,
      ),
    }
    expect(() => compatibilitySubjects(project([defaultUntestable, newerNoAgainstUntestable]), CONTENT_DIR)).toThrow(
      new RegExp(`${HIDDEN_NEWER_RUN}.*${UNLISTED_ROW}|${UNLISTED_ROW}.*${HIDDEN_NEWER_RUN}`),
    )
  }, 60_000)

  test("a newer default run that skipped the row (attempt scope none) does not hide an older supplement answer", () => {
    const base = placedRun(TMUX_DEFAULT)
    const titles = placedRun(TMUX_SET_TITLES)
    const no = titles.results?.find((entry) => entry.featureId === POINTER)
    const notTried = placedRun(TMUX_NOT_TRIED).results?.find((entry) => entry.featureId === "extensions.osc701-locale")
    expect(notTried?.status).toBe("probe-todo")
    expect(notTried?.attempt.scope).toBe("none")
    // Default run is NEWER than the supplement run, but never tried UNLISTED_ROW (scope: "none").
    const defaultNewerSkipped: LoadedRun = {
      ...base,
      results: base.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...notTried!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    const olderSupplementOnlyAnswer: LoadedRun = {
      ...titles,
      runId: HIDDEN_SKIPPED_RUN,
      measuredAt: new Date(Date.parse(base.measuredAt) - 60_000).toISOString(),
      results: titles.results?.map((entry) =>
        entry.featureId === UNLISTED_ROW ? { ...no!, featureId: UNLISTED_ROW } : entry,
      ),
    }
    expect(() => compatibilitySubjects(project([defaultNewerSkipped, olderSupplementOnlyAnswer]), CONTENT_DIR)).toThrow(
      new RegExp(`${HIDDEN_SKIPPED_RUN}.*${UNLISTED_ROW}|${UNLISTED_ROW}.*${HIDDEN_SKIPPED_RUN}`),
    )
  }, 60_000)

  test("two contexts (kernels 43 and 48): hidden answer only in the unpicked older kernel does not stop; in the picked kernel it stops, and publicResults omits hiddenSupplementAnswers", () => {
    const base = placedRun(TMUX_DEFAULT)
    const titles = placedRun(TMUX_SET_TITLES)
    const no = titles.results?.find((entry) => entry.featureId === POINTER)!
    const notTried = placedRun(TMUX_NOT_TRIED).results?.find((entry) => entry.featureId === "extensions.osc701-locale")!

    const HIDDEN_ROW = "extensions.osc2-title"
    const osc2 = base.results?.find((entry) => entry.featureId === HIDDEN_ROW)!
    expect(osc2.status).toBe("supported")
    const def43: LoadedRun = {
      ...base,
      subject: { ...base.subject, osVersion: "7.0.0-43-generic" },
      results: base.results?.map((entry) =>
        entry.featureId === HIDDEN_ROW ? { ...notTried, featureId: HIDDEN_ROW } : entry,
      ),
    }
    const sup43Hidden: LoadedRun = {
      ...base,
      runId: HIDDEN_NEWER_RUN,
      sha256: HIDDEN_NEWER_RUN.repeat(2),
      measuredAt: new Date(Date.parse(base.measuredAt) + 60_000).toISOString(),
      subject: { ...titles.subject, osVersion: "7.0.0-43-generic" },
      results: base.results?.map((entry) =>
        entry.featureId === HIDDEN_ROW ? osc2 : { ...notTried, featureId: entry.featureId },
      ),
    }
    const laterRev = placedRun(TMUX_NOT_TRIED).sourceRevision
    const def48: LoadedRun = {
      ...base,
      runId: KERNEL_48_DEFAULT_RUN,
      sha256: KERNEL_48_DEFAULT_RUN.repeat(2),
      sourceRevision: laterRev,
      measuredAt: new Date(Date.parse(base.measuredAt) + 86_400_000).toISOString(),
      subject: { ...base.subject, osVersion: "7.0.0-48-generic" },
      results: base.results?.map((entry) =>
        entry.featureId === HIDDEN_ROW ? { ...notTried, featureId: HIDDEN_ROW } : entry,
      ),
    }
    // Hidden answer is ONLY in the older 7.0.0-43-generic context (not picked): compatibilitySubjects passes!
    const projOldOnly = project([def43, sup43Hidden, def48])
    const subjectsOldOnly = compatibilitySubjects(projOldOnly, CONTENT_DIR)
    expect(subjectsOldOnly.get("tmux")?.selected.subject?.osVersion).toBe("7.0.0-48-generic")
    // Verify the unpicked 43 context holds hiddenSupplementAnswers internally, and publicResults omits it everywhere.
    const raw43 = Object.values(projOldOnly.contexts).find((c) => c.subject?.osVersion === "7.0.0-43-generic")
    expect(raw43?.hiddenSupplementAnswers?.length).toBe(1)
    const pub = publicResults(projOldOnly, subjectsOldOnly, joinedAppCells(projOldOnly, subjectsOldOnly, CONTENT_DIR))
    for (const ctx of Object.values(pub.projection.contexts)) {
      expect("hiddenSupplementAnswers" in ctx).toBe(false)
    }

    // Same hidden answer in the picked 7.0.0-48-generic context: compatibilitySubjects stops by name!
    const sup48Hidden: LoadedRun = {
      ...sup43Hidden,
      runId: KERNEL_48_SUP_RUN,
      sha256: KERNEL_48_SUP_RUN.repeat(2),
      sourceRevision: laterRev,
      measuredAt: new Date(Date.parse(def48.measuredAt) + 60_000).toISOString(),
      subject: { ...titles.subject, osVersion: "7.0.0-48-generic" },
    }
    const projPicked = project([def43, sup43Hidden, def48, sup48Hidden])
    expect(() => compatibilitySubjects(projPicked, CONTENT_DIR)).toThrow(
      new RegExp(`${KERNEL_48_SUP_RUN}.*${HIDDEN_ROW}|${HIDDEN_ROW}.*${KERNEL_48_SUP_RUN}`),
    )
  }, 60_000)

  test("Zellij 119 and Herdr 121 (outer Kitty allow, default mux config) fill osc52-read and osc52-clipboard with Piece 91 card wording", () => {
    const makeMuxAllowRun = (base: LoadedRun, runId: string, readStatus: "supported" | "unsupported"): LoadedRun => {
      const writeRes = base.results?.find((entry) => entry.featureId === "extensions.osc52-write")
      expect(writeRes?.status).toBe("supported")
      const readRes =
        readStatus === "supported"
          ? {
              ...writeRes!,
              featureId: READ,
              status: "supported" as const,
              assertionType: "query_reply" as const,
              reason: "allow: kitty -o clipboard_control=write-clipboard read-clipboard",
            }
          : {
              ...writeRes!,
              featureId: READ,
              status: "unsupported" as const,
              assertionType: "buffer_state" as const,
              reason:
                "Unsupported: the multiplexer lets a program write to the clipboard, but doesn't answer when it asks to read it.",
            }
      return {
        ...base,
        runId,
        measuredAt: new Date(Date.parse(base.measuredAt) + 60_000).toISOString(),
        // Exact subject shape scripts/linux-container-run.sh:2449-2454 writes for --mux <mux> --clipboard-profile allow.
        subject: { ...base.subject, config: MUX_DEFAULT_CONFIG, permissions: ALLOWED_PERMS },
        outerApp: base.outerApp
          ? { ...base.outerApp, subject: { ...base.outerApp.subject, permissions: ALLOWED_PERMS } }
          : undefined,
        results: base.results?.map((entry) =>
          entry.featureId === READ
            ? readRes
            : entry.featureId === CLIP
              ? { ...readRes, featureId: CLIP }
              : { ...entry, status: "probe-todo" as const, attempt: { scope: "none" as const }, tests: [] },
        ),
      }
    }

    const zDefault = placedRun(ZELLIJ_DEFAULT)
    const run119 = makeMuxAllowRun(zDefault, ZELLIJ_ALLOW_RUN, "unsupported")
    expect(supplementOf(run119.subject)?.featureIds).toEqual(expect.arrayContaining([READ, CLIP]))
    const zellij = contextOf([zDefault, run119], "zellij")
    expect(zellij.cells[READ]?.origin).toEqual({ runId: ZELLIJ_ALLOW_RUN, resultId: READ })
    expect(zellij.cells[READ]?.featureResult?.status).toBe("unsupported")
    expect(zellij.cells[READ]?.supplement?.filled).toBe(true)
    expect(zellij.cells[CLIP]?.featureResult?.status).toBe("unsupported")
    // Mux itself is as delivered: no false "Tested with <mux setting>." sentence.
    expect(
      testedWithSentence(zellij.cells[READ]?.featureResult?.status, zellij.cells[READ]?.supplement),
    ).toBeUndefined()

    const hDefault = placedRun(HERDR_DEFAULT)
    const run121 = makeMuxAllowRun(hDefault, HERDR_ALLOW_RUN, "supported")
    const herdr = contextOf([hDefault, run121], "herdr")
    expect(herdr.cells[READ]?.origin).toEqual({ runId: HERDR_ALLOW_RUN, resultId: READ })
    expect(herdr.cells[READ]?.featureResult?.status).toBe("supported")
    expect(herdr.cells[CLIP]?.featureResult?.status).toBe("supported")
    // Piece 91 card wording says the terminal around it has to allow reading.
    const cardYes = buildCardModel({
      status: "supported",
      featureId: READ,
      featureName: "Clipboard read (OSC 52)",
      shortSubjectName: "Herdr",
      subjectKind: "mux",
      assertionType: "query_reply",
      reason: herdr.cells[READ]?.result.reason ?? "",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: ["The terminal sent back terminfo-osc52-1."],
      exchange: {
        status: "supported",
        evidence: ["The terminal sent back terminfo-osc52-1."],
        writes: [],
        events: [],
        assertions: [
          { kind: "positive", expected: "OSC 52 c returns the independently written nonce", observed: "ok" },
        ],
      },
    } as never)
    expect(cardYes.received?.words).toBe(
      "The multiplexer passes the question on, and the terminal around it has to allow reading",
    )
  }, 60_000)

  test("Zellij 123 (clipboard-read config + outer Kitty allow): config wins over permission, never fills an open row, notes beside 119", () => {
    const zDefault = placedRun(ZELLIJ_DEFAULT)
    const writeRes = zDefault.results?.find((entry) => entry.featureId === "extensions.osc52-write")!
    const run123: LoadedRun = {
      ...zDefault,
      runId: ZELLIJ_CLIP_CFG_RUN,
      measuredAt: new Date(Date.parse(zDefault.measuredAt) + 120_000).toISOString(),
      // Exact subject shape scripts/linux-container-run.sh:2449-2454 writes for --mux zellij --mux-profile clipboard-read --clipboard-profile allow.
      subject: { ...zDefault.subject, config: ZELLIJ_CLIPBOARD_READ_CONFIG, permissions: ALLOWED_PERMS },
      outerApp: zDefault.outerApp
        ? { ...zDefault.outerApp, subject: { ...zDefault.outerApp.subject, permissions: ALLOWED_PERMS } }
        : undefined,
      results: zDefault.results?.map((entry) =>
        entry.featureId === READ
          ? {
              ...writeRes,
              featureId: READ,
              status: "supported" as const,
              assertionType: "query_reply" as const,
              reason: "allow: kitty -o clipboard_control=write-clipboard read-clipboard",
            }
          : { ...entry, status: "probe-todo" as const, attempt: { scope: "none" as const }, tests: [] },
      ),
    }

    // Config must win over permission when looking up the supplement.
    const sup123 = supplementOf(run123.subject)
    expect(sup123?.config?.zellij).toBe(ZELLIJ_CLIPBOARD_READ_CONFIG)
    expect(sup123?.notesOnly).toContain(READ)

    // With default open and only 123 present, osc52-read stays open (never filled).
    const only123 = contextOf([zDefault, run123], "zellij")
    expect(only123.cells[READ]?.result.status).toBe("probe-todo")
    expect(only123.cells[READ]?.supplement).toBeUndefined()

    // With 119 (earlier) filling osc52-read as unsupported and 123 (newer) passing, 119 fills and 123 notes beside it.
    const run119: LoadedRun = {
      ...zDefault,
      runId: ZELLIJ_ALLOW_RUN,
      measuredAt: new Date(Date.parse(zDefault.measuredAt) + 60_000).toISOString(),
      subject: { ...zDefault.subject, config: MUX_DEFAULT_CONFIG, permissions: ALLOWED_PERMS },
      outerApp: zDefault.outerApp
        ? { ...zDefault.outerApp, subject: { ...zDefault.outerApp.subject, permissions: ALLOWED_PERMS } }
        : undefined,
      results: zDefault.results?.map((entry) =>
        entry.featureId === READ
          ? { ...writeRes, featureId: READ, status: "unsupported" as const, assertionType: "buffer_state" as const }
          : { ...entry, status: "probe-todo" as const, attempt: { scope: "none" as const }, tests: [] },
      ),
    }
    const both = contextOf([zDefault, run119, run123], "zellij")
    expect(both.cells[READ]?.origin).toEqual({ runId: ZELLIJ_ALLOW_RUN, resultId: READ })
    expect(both.cells[READ]?.featureResult?.status).toBe("unsupported")
    expect(both.cells[READ]?.supplement).toMatchObject({
      runId: ZELLIJ_CLIP_CFG_RUN,
      filled: false,
      noted: "supported",
    })
    expect(secondProfileNote(both.cells[READ]?.featureResult?.status, both.cells[READ]?.supplement)).toBe(
      "off by default, passed with dangerously_enable_paste_buffer_read true",
    )
    // Neither the filling supplement run (119) nor the noting supplement run (123) may enter contributingRuns.
    const contributingIds = contributingRuns(both).map((run) => run.runId)
    expect(contributingIds).not.toContain(ZELLIJ_ALLOW_RUN)
    expect(contributingIds).not.toContain(ZELLIJ_CLIP_CFG_RUN)
  }, 60_000)
})
