// @failure A library's Supported row hides that the app supplied a value, or an app's own row claims it (#48916).
// @level l1
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { HISTORY_LINES_FROM_APP } from "../packages/probes/headless-terminal.ts"
import {
  appSuppliesNote,
  handsUnhandledToApp,
  libraryRunNote,
  noteFromSource,
  takesHandlersFromApp,
} from "../docs/data/app-supplies.ts"
import { supportNote } from "../docs/data/row-note.ts"

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8")

describe("what the app supplies to a library", () => {
  it("stands on a library's Supported row only", () => {
    const library = { kind: "lib", id: "alacritty" }
    expect(appSuppliesNote(library, "extensions.osc4-palette", "supported")).toBe("the app supplies the color")
    expect(appSuppliesNote({ kind: "lib", id: "libvterm" }, "charsets.utf8", "supported")).toBe(
      "the app switches UTF-8 on",
    )
    for (const id of ["kitty", "wezterm"])
      expect(appSuppliesNote({ kind: "lib", id }, "device.xtwinops-16", "supported")).toBe(
        "the app supplies the cell size",
      )
    expect(appSuppliesNote(library, "extensions.osc4-palette", "unsupported")).toBeUndefined()
    expect(appSuppliesNote({ kind: "term", id: "alacritty" }, "extensions.osc4-palette", "supported")).toBeUndefined()
    expect(appSuppliesNote({ kind: "lib", id: "xtermjs" }, "extensions.osc4-palette", "supported")).toBeUndefined()
    expect(appSuppliesNote(undefined, "extensions.osc4-palette", "supported")).toBeUndefined()
    // The number in the words is the one the run starts with.
    expect(appSuppliesNote({ kind: "lib", id: "vt100-rust" }, "scrollback.accumulate", "supported")).toBe(
      `the app says how many lines to keep; measured with ${HISTORY_LINES_FROM_APP["vt100-rust"]}. The short start, Parser::default(), keeps none`,
    )
    expect(appSuppliesNote({ kind: "lib", id: "kitty" }, "erase.screen.scrollback", "supported")).toBe(
      "measured with 1000 lines; by itself it keeps as many as the screen has",
    )
    expect(appSuppliesNote({ kind: "term", id: "kitty" }, "erase.screen.scrollback", "supported")).toBeUndefined()
  })

  it("names only library tests that exist", () => {
    const ids = [
      ...read("docs/data/app-supplies.ts").matchAll(
        /"((?:device|extensions|charsets|text|unicode|scrollback|erase|modes|input)\.[^"]+)"/g,
      ),
    ]
    const tests = new Set(ALL_PROBES.filter((probe) => probe.lib).map((probe) => probe.id))
    expect(ids.length).toBeGreaterThan(20)
    expect(ids.map((match) => match[1]).filter((id) => !tests.has(id!))).toEqual([])
  })

  it("is asked by the card and, through resultNote, by the rows and tables", () => {
    for (const file of ["docs/data/row-note.ts", "docs/.vitepress/theme/ResultEvidenceCell.vue"])
      expect(read(file), file).toContain("supportNote({")
    for (const file of [
      "docs/terminals/[id].md",
      "docs/.vitepress/theme/row-facts.ts",
      "docs/.vitepress/theme/matrix-cells.ts",
    ])
      expect(read(file), file).toContain("resultNote(")
  })
})

describe("how we ran a library, at the top of its page (#48916)", () => {
  it("speaks for the libraries that didn't start as they ship, and for our own build", () => {
    expect(libraryRunNote("wezterm")).toBe(
      "We measured tattoy-wezterm-term, the Tattoy project’s copy of WezTerm’s library, with a few small changes of our own.",
    )
    expect(libraryRunNote("libvterm")).toBe(
      "We measured our own build of this library, with one small repair for clipboard text.",
    )
  })

  it("says nothing for a library run as it ships, or for an app", () => {
    for (const id of [
      "xtermjs",
      "vterm",
      "alacritty",
      "vt100-rust",
      "ghostty-native",
      "headless-kitty",
      "kitty",
      "app-wezterm",
    ])
      expect(libraryRunNote(id)).toBeUndefined()
  })
})

describe("what a library leaves to its app, in the words of its cards (page review of Dec 27, #45888)", () => {
  it("says the app sends the clicks where the library only keeps the mouse mode", () => {
    for (const id of ["alacritty", "vterm", "vt100-rust"])
      for (const row of ["modes.mouse-tracking", "input.button-event-mouse", "modes.mouse-sgr"])
        expect(appSuppliesNote({ kind: "lib", id }, row, "supported")).toBe("the app sends the clicks")
    for (const id of ["kitty", "xtermjs", "wezterm", "libvterm", "ghostty-native"])
      expect(appSuppliesNote({ kind: "lib", id }, "modes.mouse-tracking", "supported")).toBeUndefined()
  })

  it("names the libraries that hand every command they don't handle to the app", () => {
    expect(handsUnhandledToApp({ kind: "lib", id: "libvterm" })).toBe(true)
    expect(handsUnhandledToApp({ kind: "lib", id: "vt100-rust" })).toBe(true)
    for (const id of ["kitty", "xtermjs", "wezterm", "vt100"])
      expect(handsUnhandledToApp({ kind: "lib", id })).toBe(false)
    expect(handsUnhandledToApp({ kind: "term", id: "libvterm" })).toBe(false)
  })

  it("says that an app can add its own handler to xterm.js, and to no other library", () => {
    for (const id of ["kitty", "libvterm", "vt100-rust", "wezterm", "ghostty", "vterm", "vt100", "vt220", "alacritty"])
      expect(takesHandlersFromApp({ kind: "lib", id }), id).toBe(false)
    expect(takesHandlersFromApp({ kind: "app", id: "xtermjs" })).toBe(false)
    const xtermjs = { kind: "lib", id: "xtermjs" }
    const words = buildCardModel({
      ...{ status: "unsupported", featureId: "extensions.osc7-cwd", featureName: "Current directory (OSC 7)" },
      ...{ subjectKind: "lib", assertionType: "buffer_state", reason: "library reported this sequence as unhandled" },
      declaredSequence: "ESC ] 7 ; URI ST",
      parserState: { unhandled: { target: { kind: "osc", code: "7" }, added: [{ kind: "osc", code: "7" }] } },
      takesHandlersFromApp: takesHandlersFromApp(xtermjs),
    } as never).received?.words
    expect(words).toBe("The library doesn’t handle OSC 7. An app can add its own handler for it")
    expect(noteFromSource(xtermjs, "extensions.osc9-progress", "unsupported")).toMatch(/@xterm\/addon-progress/)
    expect(noteFromSource(xtermjs, "extensions.osc9-progress", "supported")).toBeUndefined()
    for (const id of ["extensions.osc52-write", "extensions.osc52-read", "extensions.osc52-clipboard"]) {
      expect(noteFromSource(xtermjs, id, "unsupported"), id).toMatch(/@xterm\/addon-clipboard/)
      expect(noteFromSource(xtermjs, id, "supported"), id).toBeUndefined()
    }
    const ghostty = { kind: "lib", id: "ghostty-native" }
    expect(noteFromSource(ghostty, "extensions.osc5-special-color", "unsupported")).toContain("own handler")
  })

  it("says what libvterm does do with margins, on its red row only", () => {
    const libvterm = { kind: "lib", id: "libvterm" }
    expect(noteFromSource(libvterm, "modes.left-right-margin", "unsupported")).toMatch(/scrolls inside them/)
    expect(noteFromSource(libvterm, "modes.left-right-margin", "supported")).toBeUndefined()
    expect(noteFromSource({ kind: "lib", id: "kitty" }, "modes.left-right-margin", "unsupported")).toBeUndefined()
  })

  it("says what tmux needs besides its settings, and never names the terminal around it (#37631)", () => {
    const tmux = { kind: "mux", id: "tmux" }
    expect(noteFromSource(tmux, "input.csi-u", "unsupported")).toContain("ESC [ >4;2m")
    const underline = noteFromSource(tmux, "sgr.underline-color-reset", "unsupported")
    expect(underline).toContain("“ol”")
    expect(underline).not.toMatch(/kitty/i)
    expect(noteFromSource({ kind: "term", id: "tmux" }, "input.csi-u", "unsupported")).toBeUndefined()
  })

  it("notes beside Herdr's OSC 5522 red result that its source accepts writes (#34529 Piece 133)", () => {
    const herdr = { kind: "mux", id: "herdr" }
    expect(noteFromSource(herdr, "extensions.osc5522-clipboard", "unsupported")).toBe(
      "Herdr answers that it doesn't support this protocol. Its source code does accept clipboard writes sent this way; we haven't tested that.",
    )
    expect(noteFromSource(herdr, "extensions.osc5522-clipboard", "supported")).toBeUndefined()
    expect(noteFromSource({ kind: "term", id: "herdr" }, "extensions.osc5522-clipboard", "unsupported")).toBeUndefined()
  })

  // libvterm 0.3.3's stored record of Dec 27, run e73e2b413686.
  it("says on the red card that the library hands the command on, and doesn't say it of a library that drops it", () => {
    const sent = "\u001b]8;;https://example.com/osc8-proof\u0007"
    const card = (handsOn: boolean) =>
      buildCardModel({
        status: "unsupported",
        featureId: "extensions.osc8",
        featureName: "Hyperlinks (OSC 8)",
        shortSubjectName: "libvterm",
        subjectKind: "lib",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 8 ; params ; URI BEL",
        reason: "library reported this sequence as unhandled",
        parserState: {
          evidence: { sequence: sent },
          unhandled: {
            control: "\u001b]2;terminfo-unhandled-report-control\u0007",
            target: { kind: "osc", code: "8" },
            added: [{ code: "8", kind: "osc" }],
          },
        },
        handsUnhandledToApp: handsOn,
      }).received?.words
    expect(card(true)).toBe(
      "The library doesn’t handle OSC 8. It passes unknown commands on, so an app can handle it itself",
    )
    expect(card(false)).toBe("The library doesn’t handle OSC 8")
  })

  // The vt100 crate 0.18.1, run of Dec 27: both kinds come from its Callbacks, so both rows say the same (#48916).
  it("says it on a CSI row too", () => {
    const words = buildCardModel({
      status: "unsupported",
      featureId: "device.primary-da",
      featureName: "Primary device attributes",
      subjectKind: "lib",
      assertionType: "buffer_state",
      reason: "library reported this sequence as unhandled",
      parserState: { unhandled: { target: { kind: "csi", code: "0c" }, added: [{ kind: "csi", code: "0c" }] } },
      handsUnhandledToApp: true,
    } as never).received?.words
    expect(words).toMatch(/It passes unknown commands on, so an app can handle it itself$/)
  })

  it("calls a library a library where a test image was refused", () => {
    const why = (subjectKind: string) =>
      buildCardModel({
        status: "untestable",
        featureId: "extensions.kitty-graphics.display",
        featureName: "Kitty graphics: display",
        subjectKind,
        untestableCause: "prereq-kitty-transmit-absent",
      } as never).closing
    expect(why("lib")).toMatch(/^The library didn’t confirm our test image/)
    expect(why("term")).toMatch(/^The terminal didn’t confirm our test image/)
  })

  it("says beside tmux's focus tracking which setting was on, now that links say just tmux", () => {
    const tmux = (config: string) => ({ kind: "mux", id: "tmux", config })
    const note = (config: string, feature = "modes.focus-tracking", status = "supported") =>
      appSuppliesNote(tmux(config), feature, status)
    expect(note("tmux: focus-events on")).toBe("tested with focus-events on")
    expect(note("tmux: focus-events on", "sgr.bold")).toBeUndefined()
    expect(note("tmux: focus-events on", "modes.focus-tracking", "unsupported")).toBeUndefined()
    expect(note("/out/mux-empty.conf")).toBeUndefined()
    // A comparison shows only a mark, so the opened card and the mark's name say it too.
    const cell = readFileSync(new URL("../docs/.vitepress/theme/ResultEvidenceCell.vue", import.meta.url), "utf8")
    expect(cell).toMatch(/settingThatWasOn\.value \?\?\s*conditionNote\.value/u)
    expect(cell).toMatch(
      /profileNote\.value \?\?\s*\(effectiveStatus\.value === "supported"\s*\? settingQualifier\.value/u,
    )
  })
})

describe("a look a reader doesn't expect (#45872)", () => {
  const note = (id: string, featureId: string, status: string) =>
    supportNote({ run: { subject: { kind: "term", id } }, featureId, status, result: { status } })

  it("says how the console draws bold and reports moves, on those rows and nowhere else", () => {
    expect(note("conhost", "sgr.bold", "supported")).toBe("bold is drawn brighter, not thicker")
    expect(note("conhost", "sgr.bold", "unsupported")).toBeUndefined()
    expect(note("conhost", "modes.mouse-all", "supported")).toBe(
      "moves without a button end in a small m, like a release",
    )
    expect(note("conhost", "sgr.inverse", "supported")).toBeUndefined()
    expect(note("windows-terminal", "sgr.bold", "supported")).toBeUndefined()
  })
})

describe("Request Setting (DECRQSS): one setting answered is Supported, and the row says which (#34529)", () => {
  const note = (kind: string, id: string, status = "supported") =>
    supportNote({ run: { subject: { kind, id } }, featureId: "device.decrqss", status, result: { status } })

  it("names the refused text style on the three that refuse it, and on nobody else", () => {
    for (const [kind, id] of [
      ["lib", "vterm"],
      ["lib", "wezterm"],
      ["term", "wezterm"],
      ["mux", "tmux"],
    ] as const)
      expect(note(kind, id), id).toMatch(/; refuses the text style$/)
    for (const id of ["kitty", "xterm", "ghostty"]) expect(note("term", id), id).toBeUndefined()
    expect(note("mux", "tmux", "unsupported")).toBeUndefined()
  })

  it("shows the answer on the card, not the refusals before it", () => {
    // vterm.js 0.17.1's stored reply: two refusals, each with the listening check behind it, then the conformance level.
    const refusal = "ESC P0$r ESC \\ ESC [ ?62;4 c "
    const card = buildCardModel({
      status: "supported",
      featureId: "device.decrqss",
      featureName: "Request Setting (DECRQSS)",
      subjectKind: "lib",
      assertionType: "query_reply",
      traceEvidence: [`The library sent back 1 reply: ${refusal}${refusal}ESC P 1 $ r 62;1 " p ESC \\.`],
    } as never)
    expect(card.received?.code).toBe('ESC P 1 $ r 62;1 " p ESC \\')
  })
})
