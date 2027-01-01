/**
 * @failure A passed card prints an answer under a question that got a different one, or a stored value that isn't the
 *   tested one, so a reader who sees only the card can't agree with "Supported" (#45888, blind reading of 1,102 cards).
 * @level l1
 * @consumer ResultEvidenceCell.vue's comparison box and step list on every terminal and library page
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  buildCardModel,
  effectStepIndex,
  firstStepInSight,
  judgedStepIndex,
  storedScreenText,
} from "../docs/.vitepress/theme/card-explain.ts"
import { proveRedCard } from "../docs/.vitepress/theme/card-proof.ts"
import { isLight, mostCommonColor } from "../docs/.vitepress/theme/screen-background.ts"

const card = (input: Record<string, unknown>) =>
  buildCardModel({ status: "supported", featureName: "", subjectKind: "term", ...input } as never)
const passes = (model: ReturnType<typeof card>) =>
  model.steps.flatMap((step, i) => (step.underTest && step.result === "pass" ? [i] : []))
const cell = (char: string, more: Record<string, unknown> = {}) => ({ char, fg: null, bg: null, ...more })

describe("the ✓ stands at the question that got the printed answer", () => {
  it("marks the second cursor question, whose answer the card prints", () => {
    // Zellij: ESC [ 1;4 R after ABC in row 1, ESC [ 3;6 R after the second text.
    const model = card({
      featureId: "cursor.position-report",
      featureName: "Cursor position report (DSR 6)",
      shortSubjectName: "zellij",
      subjectKind: "mux",
      assertionType: "query_reply",
      declaredSequence: "ESC [ 6 n → ESC [ row ; col R",
      traceEvidence: ["Reported cursor positions 1;4, 3;6 as requested."],
      exchange: {
        decidingReply: "\x1b[3;6R",
        events: [
          { kind: "write", sequence: "\x1b[1;1H" },
          { kind: "write", sequence: "\x1b[2K" },
          { kind: "write", sequence: "ABC" },
          { kind: "query", sequence: "\x1b[6n\x1b[c", reason: "reply", match: ["\x1b[1;4R", "1", "4"] },
          { kind: "write", sequence: "\x1b[3;1H" },
          { kind: "write", sequence: "\x1b[2K" },
          { kind: "write", sequence: "ABCDE" },
          { kind: "query", sequence: "\x1b[6n\x1b[c", reason: "reply", match: ["\x1b[3;6R", "3", "6"] },
        ],
      },
    })
    expect(model.received?.code).toBe("ESC [ 3;6 R")
    const asked = model.steps.flatMap((step, i) => (step.words === "Ask where the cursor is" ? [i] : []))
    expect(asked).toHaveLength(2)
    expect(passes(model)).toEqual([asked[1]])
  })

  it("marks the style question the terminal answered, not the one it refused", () => {
    // WezTerm refuses "m" with ESC P 0 $ r and answers "r".
    const model = card({
      featureId: "device.decrqss",
      assertionType: "query_reply",
      declaredSequence: "ESC P $ q setting ESC \\",
      traceEvidence: ["The terminal sent back 2 replies: ESC P0$r ESC \\, ESC P 1 $ r 1;24 r ESC \\."],
      exchange: {
        events: [
          { kind: "query", sequence: "\x1bP$qm\x1b\\\x1b[c", match: ["\x1bP0$r\x1b\\"] },
          { kind: "query", sequence: "\x1bP$qr\x1b\\\x1b[c", match: ["\x1bP1$r1;24r\x1b\\"] },
        ],
      },
    })
    expect(model.received?.code).toContain("1;24 r")
    expect(passes(model).map((i) => model.steps[i]!.code)).toEqual(["ESC P $ q r ESC \\"])
  })
})

describe("a passed library card names the tested cells", () => {
  const says = (featureId: string, parserState: unknown) =>
    card({ featureId, subjectKind: "lib", assertionType: "buffer_state", parserState }).received?.value

  it("gives both colors, and stays with the shared reading where the library stored none", () => {
    const red = { r: 128, g: 0, b: 0, index: 1 }
    const blue = { r: 0, g: 0, b: 128, index: 4 }
    const state = { baseline: cell("C"), first: cell("X", { fg: red }), second: cell("Y", { fg: blue }) }
    expect(says("sgr.fg.standard", state)).toBe("“X” has text color rgb(128, 0, 0), “Y” has rgb(0, 0, 128)")
    expect(says("sgr.fg.standard", { ...state, second: cell("Y") })).toContain("cell “Y” has plain style")
  })

  it("says what the reset took away", () => {
    const before = cell("X", { bold: true, italic: true, underline: "single" })
    expect(says("sgr.reset", { baseline: cell("C"), before, after: cell("Y") })).toBe(
      "“X” before the reset: bold, italic, underline; “Y” after it: plain",
    )
    const still = says("sgr.reset", { baseline: cell("C"), before, after: cell("Y", { bold: true }) })
    expect(still).not.toContain("plain")
  })

  it("says the first screen is back only if both seeds are and the mark isn't", () => {
    const seeds = { seedA: "PRIMARY-A", seedB: "PRIMARY-B", mark: "ALT-MARK" }
    const back = { ...seeds, restoredA: "PRIMARY-A", restoredB: "PRIMARY-B", leaked: false }
    const said = "Back on the first screen: “PRIMARY-A” and “PRIMARY-B” are there, “ALT-MARK” isn’t"
    expect(says("modes.altscreen-47", back)).toBe(said)
    expect(says("modes.altscreen-47", { ...back, leaked: true })).not.toBe(said)
  })
})

describe("entering the second screen passes by the way back", () => {
  const words = "The first screen is back, without the second screen’s text"
  const input = { featureId: "modes.alt-screen.enter", featureName: "Enter alt screen (DECSET 1049)" }

  it("says so where the run looked at the screen", () => {
    const captures = { observed: { url: "actual.png", sha256: "a".repeat(64), width: 90, height: 24 } }
    const model = card({ ...input, assertionType: "screenshot", captures, hasPicture: true })
    expect([model.expected?.words, model.received?.words]).toEqual([words, words])
  })

  it("claims no such look for a pass by the mode reply alone", () => {
    const model = card({
      ...input,
      assertionType: "query_reply",
      exchange: { events: [{ kind: "query", sequence: "\x1b[?1049$p\x1b[c", match: ["\x1b[?1049;2$y", "2"] }] },
    })
    expect(model.received?.words).not.toBe(words)
  })
})

describe("mode 47 passes by the screen it brings back (#45557)", () => {
  it("says so and marks the way back, not the text kept on the second screen", () => {
    const observed = { url: "actual.png", sha256: "a".repeat(64), width: 90, height: 24 }
    const writes = ["\x1b[?47l", "MAIN47", "\x1b[?47h", "ALT47", "\x1b[?47l", "\x1b[?47h"]
    const model = card({
      featureId: "modes.altscreen-47",
      assertionType: "screenshot",
      captures: { observed, part: { name: "", index: 0, of: 2 } },
      exchange: { events: writes.map((sequence) => ({ kind: "write", sequence })) },
    })
    expect(model.received?.words).toBe("The original screen is back")
    expect(passes(model)).toEqual([4])
  })
})

describe("a passed library card reads its stored answer aloud", () => {
  const says = (featureId: string, parserState: unknown) =>
    card({ featureId, subjectKind: "lib", assertionType: "buffer_state", parserState }).received?.value

  it("decodes the name and value that come in hex, in both shapes the runs store", () => {
    const answer = "\x1bP1+R7465726d4e616d65=767465726d\x1b\\\x1b[?62;4c"
    expect(says("device.xtgetxres", answer)).toBe("The answer in words: termName = vterm")
    expect(says("device.xtgetxres", ['{"query":"","raw":""}', answer])).toBe("The answer in words: termName = vterm")
  })

  it("doesn't claim an answer the run never got", () => {
    // WezTerm's library: no reply, one image more on its screen.
    const silent = { imageId: 1, before: 0, after: 1, readback: { match: null, reason: "sentinel" } }
    const image = card({
      featureId: "extensions.kitty-graphics.display",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState: silent,
    })
    expect(image.expected?.words).toBe("The image is on the screen")
    expect(image.received).toMatchObject({
      words: "The image is on the screen",
      value: "Images on the screen: 0 before, 1 after",
    })
  })

  it("shows the effect under the step with the ✓, not under a clean-up sent after it", () => {
    const steps = [
      { num: 1, code: "", words: "Send a small test image" },
      { num: 2, code: "", words: "Show the image", result: "pass" as const },
      { num: 3, code: "", words: "Delete the image" },
    ]
    expect(effectStepIndex("extensions.kitty-graphics.display", steps, judgedStepIndex(steps))).toBe(1)
    const checked = [steps[0]!, { num: 2, code: "ESC [ c", words: "Check that the terminal is listening" }]
    expect(effectStepIndex("extensions.kitty-graphics.display", checked, judgedStepIndex(checked))).toBe(1)
  })

  it("keeps the two blank columns that prove a shift right", () => {
    const row = ["", "", "A", "B", "C", "D", "E", "F", "G"]
    const model = card({
      featureId: "editing.sr",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState: { before: [["A", "B", "C", "D", "E", "F", "G", "H", "I"]], after: [row] },
    })
    expect(model.received?.value).toBe("Two blank columns, then “ABCDEFG”; nine columns are shown")
  })

  it("prints the palette answer a library stored beside its commands", () => {
    const color = "\x1b]4;0;rgb:aaaa/bbbb/cccc\x07"
    const controls = [
      { write: "\x1b]4;0;rgb:aa/bb/cc\x07", response: "" },
      { write: "\x1b]4;0;?\x07", response: color },
    ]
    const model = card({
      featureId: "extensions.osc4-palette",
      subjectKind: "lib",
      assertionType: "query_reply",
      parserState: { query: "\x1b]4;0;?\x07", controls },
    })
    expect(model.received?.code).toBe("ESC ]4;0;rgb:aaaa/bbbb/cccc BEL")
  })

  it("says why the wide character is in row 2, and what the double-size space did", () => {
    expect(says("unicode.wrap-boundary", { before: ["A"], setup: [{ x: 79, y: 0 }], after: ["A", "中"] })).toBe(
      "No room for “中” in column 80, so it starts row 2",
    )
    const stored = { before: { row: 0, col: 0 }, width: { row: 0, col: 2 }, scale: { row: 0, col: 4 } }
    expect(says("extensions.osc66-text-sizing", stored)).toBe("The cursor went from column 3 to column 5")
  })
})

describe("a library card's strip shows the cells the run stored", () => {
  it("draws a row stored as a plain list of letters as one row, not as blank lines", () => {
    expect(storedScreenText("modes.insert-replace", ["X", "A", "B", "C"])).toBe("XABC")
    expect(storedScreenText("unicode.wrap-boundary", ["A", "中"])).toBeUndefined()
  })

  it("shows every measured row, styled cells and blanks included", () => {
    const scrolled = [
      ["K", "!"],
      ["", ""],
      ["", ""],
      [cell("M"), cell("R")],
    ]
    expect(storedScreenText("text.reverse-index-scroll", scrolled)).toBe("K!\n  \n  \nMR")
    expect(storedScreenText("erase.screen.all", [["", ""]])).toBe("  ")
    expect(storedScreenText("editing.decic", undefined)).toBeUndefined()
  })
})

describe("a passed card says what its picture can't show", () => {
  const observed = { url: "actual.png", sha256: "a".repeat(64), width: 26, height: 29 }
  const shown = (featureId: string, sequence: string, more: Record<string, unknown> = {}) =>
    card({
      featureId,
      assertionType: "screenshot",
      hasPicture: true,
      captures: { observed },
      traceEvidence: [
        "Compared row 3, columns 5–6 of the screen with the expected result.",
        "Those cells matched the expected result.",
      ],
      exchange: { events: [{ kind: "write", sequence }] },
      ...more,
    })

  it("names the letter that moved out of the scroll region", () => {
    // Zellij's own bytes.
    const sent =
      "\x1b[0m\x1b[2J\x1b[H\x1b[r\x1b[1;1HFIXED\x1b[2;1HS\x1b[3;1HA\x1b[4;1HB\x1b[5;1HC\x1b[7;1H\x1b[3;6r\x1b[6;1H\n\x1b[r\x1b[7;1H"
    expect(shown("scrollback.decstbm", sent).received?.value).toBe(
      "“A” scrolled out of the region, “S” above it stayed",
    )
  })

  it("stays silent when the run sent other letters, and when it failed", () => {
    const sent = "\x1b[0m\x1b[2J\x1b[3;3H\x1b[1;4mXX\x1b[24mYY\x1b[4;1H"
    const says = "“YY” was printed after it: bold, but not underlined"
    const at = "sgr.selective-reset.underline"
    expect(shown(at, sent).received?.value).toBe(says)
    expect(shown(at, sent.replace("YY", "ZZ")).received?.value).toBeUndefined()
    expect(shown(at, sent, { status: "unsupported" }).received?.value).not.toBe(says)
  })

  it("says where the cursor was before the move, from the answer read there", () => {
    const events = [
      { kind: "write", sequence: "ABC" },
      { kind: "query", sequence: "\x1b[6n\x1b[c", reason: "reply", match: ["\x1b[1;4R", "1", "4"] },
      { kind: "write", sequence: "\x1b[2D" },
      { kind: "query", sequence: "\x1b[6n\x1b[c", reason: "reply", match: ["\x1b[1;2R", "1", "2"] },
    ]
    const note = (kept: typeof events) =>
      card({
        featureId: "cursor.move.back",
        assertionType: "query_reply",
        declaredSequence: "ESC [ 2 D",
        exchange: { decidingReply: "\x1b[1;2R", events: kept },
      }).received?.codeNote
    expect(note(events)).toBe("Cursor in row 1, column 2, before in column 4")
    expect(note(events.slice(2))).toBe("Cursor in row 1, column 2")
  })

  it("gives the width before and after beside the one the terminal reported in between", () => {
    const size = (width: number) => ({
      kind: "query",
      sequence: "\x1b[18t\x1b[c",
      reason: "reply",
      match: [`\x1b[8;30;${width}t`],
    })
    const note = (...widths: number[]) =>
      card({
        featureId: "modes.deccolm",
        assertionType: "query_reply",
        declaredSequence: "ESC [ ? 3 h",
        exchange: { decidingReply: "\x1b[8;30;132t", events: widths.map(size) },
      }).received?.codeNote
    expect(note(100, 80, 132, 80, 100)).toBe("80 columns before, 132 now, 80 after the switch back")
    expect(note(100, 132, 100)).toBeUndefined()
  })

  it("says that Windows Console's two lines touch, and says it of no other terminal", () => {
    const at = (shortSubjectName: string) =>
      shown("sgr.underline.double", "\x1b[21mAaBb\x1b[0m", { shortSubjectName }).received?.value
    expect(at("Windows Console Host")).toBe("At this type size the two lines touch and look like one thick line")
    expect(at("Kitty")).toBeUndefined()
  })

  it("keeps a styled cell out of the plain strip", () => {
    const styled = [[cell("a", { inverse: true }), cell("Z")]]
    expect(storedScreenText("editing.deccara", styled)).toBeUndefined()
    expect(storedScreenText("editing.decrara", [[cell("a", { inverse: false }), cell("Z")]])).toBe("aZ")
  })

  it.each(["device.xtwinops-22", "device.xtwinops-23"])(
    "%s gives the title after the pop, not the cleanup's",
    (featureId) => {
      const model = card({
        featureId,
        subjectKind: "mux",
        assertionType: "terminal_state",
        traceEvidence: ['After the push and pop, "pushed-title"; at the end, "test-title"'],
      })
      expect(model.received?.value).toBe("After the pop, “pushed-title” again")
    },
  )

  it("puts the pointer's shape under the question that got it, and calls it a question (#45888)", () => {
    // Kitty 0.51.1: "0" at first, "text" after text, "pointer" after pointer, "0" after the reset.
    const ask = (shape: string) => ({
      kind: "query",
      sequence: "\x1b]22;?__current__\x07",
      reason: "reply",
      match: [`\x1b]22;${shape}\x1b\\`, shape],
    })
    const set = (shape: string) => ({ kind: "write", sequence: `\x1b]22;${shape}\x07` })
    const { steps } = card({
      featureId: "extensions.osc22-pointer",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 22 ; shape BEL",
      exchange: {
        decidingReply: "\x1b]22;0\x1b\\",
        events: [ask("0"), set("text"), ask("text"), set("pointer"), ask("pointer"), set(""), ask("0")],
      },
    })
    const at = steps.findIndex((step) => step.result === "pass")
    expect(steps[at]?.words).toBe("Ask for the pointer shape")
    expect(steps[at - 1]?.code).toBe("ESC ]22;pointer BEL")
    // Not under test itself: ResultEvidenceCell.vue then keeps the "As expected" box under it.
    expect(steps[at]?.underTest).toBeUndefined()
  })

  it("marks the command itself where a library's state is read without a question (#45888)", () => {
    // Ghostty's library: "wait", "text", "pointer", an unknown shape that changes nothing, "text" again.
    const { steps } = card({
      featureId: "extensions.osc22-pointer",
      subjectKind: "lib",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 22 ; shape BEL",
      traceEvidence: ["The library's state after the test is shown below."],
      parserState: {
        readings: { initial: "text", control: "wait", second: "text", target: "pointer", restored: "text" },
      },
      exchange: {
        writes: ["wait", "text", "pointer", "terminfo-unknown-shape", "text"].map((shape) => `\x1b]22;${shape}\x07`),
      },
    })
    expect(steps.filter((step) => step.result).map((step) => step.code)).toEqual(["ESC ]22;pointer BEL"])
  })

  it("marks the real shape on a card judged by its picture, not the made-up one sent first (#45888)", () => {
    // Ghostty 1.4.0, Linux: the ✓ stood on "terminfo-unknown-shape" beside "The pointer has the chosen shape".
    const set = (shape: string) => ({ kind: "write", sequence: `\x1b]22;${shape}\x07` })
    for (const [status, result] of [
      ["supported", "pass"],
      ["unsupported", "fail"],
    ]) {
      const { steps } = card({
        status,
        featureId: "extensions.osc22-pointer",
        assertionType: "screenshot",
        declaredSequence: "ESC ] 22 ; shape BEL",
        exchange: { events: ["terminfo-unknown-shape", "crosshair", "xterm"].map(set) },
      })
      const marked = steps.filter((step) => step.result)
      expect(marked.map((step) => [step.code, step.result])).toEqual([["ESC ]22;crosshair BEL", result]])
      expect(steps.find((step) => step.code?.includes("unknown-shape"))?.words).toBe("Set a made-up shape, to compare")
    }
  })

  it("shows that mouse tracking is off again before the click that decides Kitty's click events (#45888)", () => {
    // xterm 414 reports the first click, with tracking on; the test is about the second one, with tracking off.
    const write = (sequence: string) => ({ kind: "write", sequence })
    const { steps } = card({
      status: "unsupported",
      featureId: "input.kitty-click-events",
      assertionType: "input_bytes",
      exchange: {
        events: [
          write("\x1b[?1000h\x1b[?1006h"),
          { kind: "query", sequence: "", reason: "reply", match: ["\x1b[<0;31;12M"] },
          write("\x1b[?1000l\x1b[?1006l"),
          { kind: "query", sequence: "", reason: "timeout", match: null },
          write("\x1b[12;1H\x1b]133;A;click_events=1\x07$          "),
          { kind: "query", sequence: "", reason: "timeout", match: null },
          write("\x1b]133;B\x07\x1b[12;1H\x1b[2K\x1b[H"),
        ],
      },
    })
    const at = (code: string) => steps.findIndex((step) => step.code === code)
    expect(at("ESC [ ?1000 l")).toBeGreaterThan(at("ESC [ ?1000 h"))
    expect(at("ESC [ ?1006 l")).toBeGreaterThan(at("ESC [ ?1000 l"))
    expect(at("ESC ]133;A;click_events=1 BEL")).toBeGreaterThan(at("ESC [ ?1006 l"))
  })

  it("marks a library's question about the set pointer, not the one after the reset (#45888)", () => {
    const ask = "\x1b]22;?__current__\x07"
    const set = (shape: string) => `\x1b]22;${shape}\x07`
    const reading = (shape: string) => ({ shape })
    const { steps, received } = card({
      featureId: "extensions.osc22-pointer",
      subjectKind: "lib",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 22 ; shape BEL",
      traceEvidence: ["The library's state after the test is shown below."],
      parserState: {
        readings: {
          initial: reading("0"),
          control: reading("text"),
          target: reading("pointer"),
          restored: reading("0"),
        },
      },
      exchange: { writes: [ask, set("text"), ask, set("pointer"), ask, set(""), ask] },
    })
    expect(received?.value).toBe("“pointer”")
    expect(steps.map((step) => step.result)).toEqual([...Array(4), "pass", ...Array(2)])
    expect(effectStepIndex("extensions.osc22-pointer", steps, judgedStepIndex(steps))).toBe(4)
  })

  it("marks the switch to 132 columns that the picture shows, not the reset before it (#45888)", () => {
    const line = `${"X".repeat(132)}A`
    const switched = (status: string) =>
      card({
        featureId: "modes.deccolm",
        subjectKind: "mux",
        assertionType: "screenshot",
        declaredSequence: "CSI ? 3 h/l",
        status,
        hasPicture: true,
        exchange: {
          events: [
            { kind: "write", sequence: `\x1b[?40h\x1b[?3l\x1b[?7h\x1b[2J\x1b[H${line}\x1b[?3h\x1b[2J\x1b[H${line}` },
          ],
        },
      })
    for (const [status, result] of [
      ["supported", "pass"],
      ["unsupported", "fail"],
    ] as const) {
      const marked = switched(status).steps.filter((step) => step.result === result)
      expect(marked.map((step) => step.words)).toEqual(["Turn on 132-column mode"])
    }
    expect(switched("unsupported").expected?.words).toBe(
      "With 132 columns, 132 “X” fill row 1 and “A” starts row 2, the row shown here",
    )
    const { steps } = switched("supported")
    const at = effectStepIndex("modes.deccolm", steps, judgedStepIndex(steps))
    expect(steps.slice(0, at).some((step) => step.words === "Turn on 132-column mode")).toBe(true)
  })

  it("marks the letter that proves an overwrite and the second of two characters (#45888)", () => {
    const drawn = (featureId: string, sequence: string) => {
      const { steps } = card({
        featureId,
        assertionType: "screenshot",
        hasPicture: true,
        exchange: { events: [{ kind: "write", sequence }] },
      })
      const marked = steps.filter((step) => step.result === "pass").map((step) => step.words)
      return [marked, steps[effectStepIndex(featureId, steps, judgedStepIndex(steps))]?.words]
    }
    // Ghostty's own bytes.
    expect(drawn("text.overwrite", "\x1b[0m\x1b[2J\x1b[H\x1b[1;1HAB\x1b[2;1H\x1b[1;2HX\x1b[2;1H")).toEqual([
      ["Print “X”"],
      "Print “X”",
    ])
    expect(drawn("charsets.utf8", "\x1b[1;1H\x1b[2KAxy Z\x1b[2;1H\x1b[1;2Hé\x1b[1;3H世\x1b[2;1H")).toEqual([
      ["Print 世"],
      "Print 世",
    ])
  })

  it("marks the tested command, not the same one sent to prepare or to clean up (#45888)", () => {
    const DECLARED: Record<string, string> = {
      "erase.screen.all": "ESC [ 2 J",
      "scrollback.decstbm-reset": "ESC [ r",
      "sgr.reset": "ESC [ 0 m",
      "extensions.osc9-progress": "ESC ] 9 ; 4 ; state ; percent BEL",
      "extensions.osc8": "ESC ] 8 ; params ; uri BEL",
      "scrollback.decstbm": "ESC [ top ; bottom r",
      "scrollback.set-region": "ESC [ top ; bottom r",
      "editing.decsace": "ESC [ Ps * x",
      "cursor.cup-scroll-region": "ESC [ ?6 h",
    }
    // The step above the mark, the marked step and the one the box stands under; bytes as the runs sent them.
    const place = (featureId: string, ...sent: string[]) => {
      const events = sent.map((sequence) => ({ kind: "write", sequence }))
      const { steps } = shown(featureId, "", { declaredSequence: DECLARED[featureId], exchange: { events } })
      const name = (i: number) => [steps[i]?.words, steps[i]?.code].filter(Boolean).join(" ")
      const marks = steps.flatMap((step, i) => (step.result ? [i] : []))
      expect(marks).toHaveLength(1)
      expect(steps.map((step) => step.words).filter((words) => words.includes("background"))).toEqual([])
      return [name(marks[0]! - 1), name(marks[0]!), name(effectStepIndex(featureId, steps, judgedStepIndex(steps)))]
    }
    const CLEAR = "Clear screen ESC [ 2 J"
    const scrolls = "Scroll down one row (reverse index in the top row) ESC M"
    expect(
      place(
        "erase.screen.all",
        "\x1b[0m\x1b[2J\x1b[H\x1b[1;1HAAAAA\x1b[2;1HBBBBB\x1b[3;1HCCCCC\x1b[4;1H\x1b[2;3H\x1b[2J\x1b[4;1H",
      ),
    ).toEqual(["Move to 2;3 ESC [ 2;3 H", CLEAR, CLEAR])
    expect(
      place(
        "scrollback.decstbm-reset",
        "\x1b[0m\x1b[2J\x1b[H\x1b[r\x1b[2;1HB\x1b[3;1HC\x1b[1;1H\x1bMA\x1b[7;1H\x1b[4;6r\x1b[4;1H\x1bM\x1b[r\x1b[1;1H\x1bM\x1b[7;1H",
      ),
    ).toEqual([scrolls, "Reset scroll region ESC [ r", scrolls])
    // Our own positioning marks between two rounds, with the round's style and parking place, are no step of the test.
    expect(
      place(
        "sgr.reset",
        "\x1b[1;3;7m\x1b[3;5HYY\x1b[4;1H",
        "\x1b8\x1b[1;3;7m\x1b[4;1H",
        "\x1b[1;4H\x1b[0m\x1b[45m \x1b[2;5H\x1b[45m \x1b[0m\x1b8\x1b[1;3;7m\x1b[4;1H",
        "\x1b[99m\x1b[3;5HYY\x1b[4;1H",
        "\x1b[1;4H\x1b[0m \x1b[2;5H \x1b[0m\x1b8\x1b[1;3;7m\x1b[4;1H",
        "\x1b[0m\x1b[3;5HYY\x1b[4;1H",
        "\x1b8\x1b[4;1H",
      )[1],
    ).toMatch(/^Reset text style/)
    // Pop is tested by the first round, blue; the second one, magenta, belongs to the push (page review of Dec 28).
    const set = (color: string) => `\x1b]4;1;rgb:${color}\x07`
    const round = (saved: string) => [
      `\x1b[0m\x1b[2J\x1b[1;1H${set(saved)}\x1b[#P`,
      `${set("00/ff/00")}\x1b[38;5;1mX`,
      "\x1b[#Q",
      "\x1b[38;5;1mY",
    ]
    const cards = ["modes.xtpopcolors", "modes.xtpushcolors"].map(
      (featureId) =>
        shown(featureId, "", {
          declaredSequence: "ESC [ # Q",
          subjectKind: "lib",
          assertionType: "buffer_state",
          exchange: { writes: [...round("00/00/ff"), ...round("ff/00/ff")] },
        }).steps,
    )
    const pops = cards.map((steps) =>
      steps.flatMap((step, i) => (step.words === "Pop palette from stack" ? [[i, step.result ?? ""]] : [])),
    )
    expect(pops.map((of) => of.map(([, result]) => result))).toEqual([
      ["pass", ""],
      ["", "pass"],
    ])
    // The steps before it, from the color that is saved, stay in sight.
    const from = firstStepInSight(cards[0]!, Number(pops[0]![0]![0]), "The saved color is back")
    expect(cards[0]!.slice(from, from + 2).map((step) => step.words)).toEqual([
      "Set palette color 1 to blue",
      "Push palette onto stack",
    ])
    const bar = (state: string) => `\x1b]9;4;${state}\x07`
    const progress = place("extensions.osc9-progress", bar("0"), "X", bar("1;37"), bar("0"), bar("1;73"), bar("0"))
    expect(progress.slice(1)).toEqual(["Set progress bar to 73% ESC ]9;4;1;73 BEL", "Set progress bar to 73% ESC ]9;4;1;73 BEL"])
    const link = place(
      "extensions.osc8",
      "\x1b]8;;\x07",
      "after\x1b]8;;https://terminfo.dev/\x07linked\x1b]8;;\x07after",
      "\x1b]8;;\x07",
    )
    expect(link[1]).toMatch(/^Start hyperlink/)
    expect(link[2]).toBe("Print text linked")
    // Setting a scroll region moves nothing yet: the rows move at the new line, the cells turn at "Set inverse", and the
    // "<" stands in row 5 once it's printed.
    const region = (rows: string, last: string, text: string) =>
      place(
        rows === "3;6" ? "scrollback.decstbm" : "scrollback.set-region",
        `${text}\x1b[${rows}r\x1b[${last};1H\n\x1b[r`,
      )
    const letters = "\x1b[r\x1b[1;1HFIXED\x1b[2;1HS\x1b[3;1HA\x1b[4;1HB\x1b[5;1HC\x1b[7;1H"
    expect(region("3;6", "6", letters).slice(1)).toEqual(["Set scroll region rows 3–6 ESC [ 3;6 r", "New line LF"])
    expect(region("5;10", "10", "\x1b[4;1HS\x1b[5;1HA\x1b[6;1HB\x1b[11;1H").slice(1)).toEqual([
      "Set scroll region rows 5–10 ESC [ 5;10 r",
      "New line LF",
    ])
    const area = "\x1b[0m\x1b[2J\x1b[H\x1b[1;1Habcdefgh\x1b[2;1Hijklmnop"
    const chosen = place("editing.decsace", area, `${area}\x1b[2*x\x1b[1;2;2;3;7$r`, `${area}\x1b[0*x\x1b[1;2;2;3;7$r`)
    expect(chosen[1]).toMatch(/^Set rectangular edit mode/)
    expect(chosen[2]).toMatch(/^Set inverse \(7\) in rows 1–2, columns 2–3/)
    expect(place("cursor.cup-scroll-region", "\x1b[16;1H", "\x1b[5;15r\x1b[?6h\x1b[1;1H<\x1b[?6l\x1b[r")[2]).toBe(
      "Print text <",
    )
  })

  it("answers in the words of its own expectation (#45888)", () => {
    // Expected says "The library knows … (mode …)"; "Mode 1000 is on" read as an answer to another question. Real reads of
    // Ghostty's and vterm.js's libraries.
    const said = (featureId: string, parserState: Record<string, unknown>, writes: string[] = []) =>
      card({ featureId, subjectKind: "lib", assertionType: "query_reply", parserState, exchange: { writes } }).received
    const reply = "\x1b[?1000;1$y\x1b[?62;22c"
    const mouse = said("modes.mouse-tracking", { reply, mode: true }, ["\x1b[?1000h", "\x1b[?1000$p", "\x1b[?1000l"])
    expect([mouse?.words, mouse?.value]).toContain("It knows mode 1000: on after setting it")
    const wheel = said("modes.alt-scroll-1007", {
      setReply: "\x1b[?1007;1$y",
      resetReply: "\x1b[?1007;2$y",
      setMode: true,
      resetMode: false,
    })
    expect([wheel?.words, wheel?.value]).toContain("It knows mode 1007: on after setting it, off after resetting it")
    // A passed question without a box says under its step that the answer is the expected one.
    const vue = readFileSync(join(import.meta.dirname, "../docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain("return `It answered, as expected: ${actual.code}`")
  })

  it("names the key it pressed, in every wording the tests use (#45888)", () => {
    // The runs' own criteria; "Send test key press" left the reader to guess which key ESC [ 105;5 u stands for.
    const pressed = (featureId: string, expected: string, reply: string) =>
      card({
        featureId,
        assertionType: "input_bytes",
        exchange: {
          decidingReply: reply,
          events: [
            { kind: "write", sequence: "\x1b[>1u" },
            { kind: "query", sequence: "", reason: "reply", match: [reply] },
          ],
          assertions: [{ kind: "positive", expected }],
        },
      }).steps.find((step) => step.result)?.words
    const tail = "after CSI > 1 u and a plain-a delivery control"
    expect(pressed("input.csi-u", `OS CGEvent ctrl+i arrives as CSI 105;5u ${tail}`, "\x1b[105;5u")).toBe(
      "Key Ctrl+I, injected by the OS",
    )
    expect(pressed("input.csi-u", "OS XTEST ctrl+i encodes as CSI 105;5u after a flags push", "\x1b[105;5u")).toBe(
      "Key Ctrl+I, injected by the OS",
    )
    expect(
      pressed("input.modify-other-keys-3", "OS XTEST unmodified i report under modifyOtherKeys 3", "\x1b[27;1;105~"),
    ).toBe("Key i, injected by the OS")
    expect(
      pressed("modes.application-cursor", "Up is CSI A with DECCKM reset, SS3 A with it set, then CSI A", "\x1bOA"),
    ).toBe("Press the Up key")
  })

  it("says between which widths the window changed, and nothing when the run didn't record them (#45888)", () => {
    // xterm's own answers: 100 columns, 66 while it prints, 100 again when the picture is taken.
    const size = (columns: number) => ({
      kind: "query",
      sequence: "\x1b[18t\x1b[c",
      reason: "reply",
      match: [`\x1b[8;30;${columns}t`, "30", String(columns)],
    })
    const last = (...columns: number[]) =>
      card({
        featureId: "extensions.reflow",
        status: "unsupported",
        assertionType: "screenshot",
        hasPicture: true,
        exchange: { events: [...columns.map(size), { kind: "write", sequence: "\x1b[HG1-alphaxxxxG2-Z\r\nHARD-a" }] },
      }).steps.at(-1)
    expect(last(100, 66, 100)).toMatchObject({ words: "Widen the window from 66 to 100 columns", result: "fail" })
    expect(last()?.words).toBe("Change the window's width")
    // xterm's and WezTerm's own evidence: the red picture shows the line still broken where the narrow window broke it.
    const said = (evidence: string) =>
      card({
        featureId: "extensions.reflow",
        status: "unsupported",
        assertionType: "screenshot",
        hasPicture: true,
        traceEvidence: ["Resized the terminal between 100 and 66 columns and checked the screen cells.", evidence],
        exchange: { events: [...[100, 66, 100].map(size), { kind: "write", sequence: "\x1b[HG1-alphaxxxxG2-Z" }] },
      }).received?.value
    expect(said("Lines were clipped on shrink and preserved on grow rather than rewrapped.")).toBe(
      "The line broken at 66 columns stays broken",
    )
    expect(said("Lines were preserved on shrink and clipped on grow rather than rewrapped.")).toBeUndefined()
    expect(last(100, 66, 80)?.words).toBe("Change the window's width")
  })

  it("tells the two tries of the rewrap test, not the thousands of lines it draws to compare with (#34529)", () => {
    const steps = (exchange: object, status = "supported", traceEvidence: string[] = []) =>
      card({ ...{ featureId: "extensions.reflow", status, exchange, traceEvidence }, assertionType: "screenshot" })
        .steps
    const size = (columns: number) => ({
      ...{ kind: "query", sequence: "\x1b[18t\x1b[c", reason: "reply" },
      match: [`\x1b[8;30;${columns}t`, "30", String(columns)],
    })
    const print = (line: string) => ({ kind: "write", sequence: `\x1b[2J\x1b[H${line}\r\nHARD-a\r\nHARD-b\r\n` })
    const [grow, shrink] = ["G1-alpha" + "x".repeat(32) + "G2-Z", "S1-alpha" + "y".repeat(32) + "S2-Z"]
    const drawn = Array.from({ length: 40 }, () => print(grow))
    const events = [
      size(61),
      size(40),
      print(grow),
      size(61),
      ...drawn,
      print(shrink),
      size(40),
      print("S2-Z"),
      size(61),
    ]
    const words = [
      "Print a line longer than the window",
      "Widen the window from 40 to 61 columns",
      "Print a line that fits in one row",
      "Narrow the window from 61 to 40 columns",
    ]
    expect(steps({ events }).map((step) => step.words)).toEqual(words)
    expect(steps({ events }).map((step) => step.result)).toEqual([undefined, "pass", undefined, undefined])
    // The ✗ stands on the try that failed: the first, unless only the narrower window broke the line.
    const failed = (shrink: string, grow: string) =>
      steps({ events }, "unsupported", [
        `Lines were ${shrink} on shrink and ${grow} on grow rather than rewrapped.`,
      ]).findIndex((step) => step.result === "fail")
    expect(failed("clipped", "preserved")).toBe(1)
    expect(failed("clipped", "reflowed")).toBe(3)
    // A run that stopped after the first try keeps the steps it has.
    expect(steps({ events: events.slice(0, 4) }).at(-1)?.words).toBe(words[1])
    // A library sets its width by a call; the row of W before each try shows how wide it was.
    const width = (columns: number) => "\x1b[2J\x1b[H" + "W".repeat(columns) + "Z"
    const text = "\x1b[2J\x1b[HABCDEFGHIJKLMNOPQR\r\nHARD-a\r\nHARD-b\r\n"
    const writes = [width(12), text, width(20), width(20), text, width(12), width(12), text]
    expect(
      steps({ events: writes.map((sequence) => ({ kind: "write", sequence })) }).map((step) => step.words),
    ).toEqual([words[0], "Widen the window from 12 to 20 columns", words[2], "Narrow the window from 20 to 12 columns"])
  })

  it("says what the picture of an erased line still shows (#45888)", () => {
    const says = (featureId: string, sequence: string) => shown(featureId, sequence).received?.value
    const ERASED = "\x1b[1;1HABCDE\x1b[2;1HKEEP!\x1b[3;1H\x1b[1;3H\x1b[2K\x1b[3;1H"
    expect(says("erase.line.all", ERASED)).toBe("“ABCDE” in row 1 is gone, “KEEP!” below it stays")
    const above = "\x1b[1;1HAAAAA\x1b[2;1HBBBBB\x1b[3;1HCCCCC\x1b[4;1H\x1b[2;3H\x1b[1J\x1b[4;1H"
    expect(says("erase.screen.above", above)).toBe("“AAAAA” is gone, and “BBBBB” up to the cursor")
    // Terminal.app is read as text cells, without a photo: the same line stands there instead of the list of rows.
    const cells = {
      captures: { textCells: "     \nKEEP!", regionText: "rows 1–2, columns 1–5" },
      hasPicture: false,
      assertionType: "buffer_state",
      traceEvidence: [
        "Read rows 1–2, columns 1–5 as text from the terminal's own text snapshot, not from its pixels.",
        "Those cells matched the expected result.",
      ],
    }
    expect(shown("erase.line.all", ERASED, cells).received?.value).toBe(
      "“ABCDE” in row 1 is gone, “KEEP!” below it stays",
    )
    // What stood there before the command: the bytes every terminal got.
    const row = "\x1b[0m\x1b[2J\x1b[H\x1b[1;1HABCDEZQH\x1b[2;1H\x1b[1;3H"
    expect(says("editing.insert-chars", row + "\x1b[1@\x1b[2;1H")).toBe("The row was \u201CABCDEZQH\u201D before")
    expect(says("editing.delete-chars", row + "\x1b[1P\x1b[2;1H")).toBe("The row was \u201CABCDEZQH\u201D before")
    expect(says("editing.delete-chars", row + "\x1b[1@\x1b[2;1H")).toBeUndefined()
    const five = "\x1b[1;1HA\x1b[2;1HB\x1b[3;1HC\x1b[4;1HD\x1b[5;1HE\x1b[2;4r\x1b[6;1H\x1b[2;1H\x1b[S\x1b[r\x1b[6;1H"
    expect(says("scrollback.scroll-up", five)).toBe(
      "Only rows 2\u20134 scroll: \u201CB\u201D went out, \u201CA\u201D and \u201CE\u201D stay",
    )
  })

  it("asks for the text area’s size, not the window’s, with CSI 14 t (#45888)", () => {
    const { steps } = card({
      featureId: "device.xtwinops-14",
      assertionType: "query_reply",
      exchange: { events: [{ kind: "query", sequence: "\x1b[14t\x1b[c", match: ["\x1b[4;810;1300t"] }] },
    })
    expect(steps[0]?.words).toBe("Ask for the text area’s size in pixels")
  })

  it("says in words what a red library card's picture shows (#45888)", () => {
    // vt100.js 0.17.0, both as stored.
    const red = (featureId: string, parserState: unknown) =>
      card({
        featureId,
        subjectKind: "lib",
        status: "unsupported",
        assertionType: "buffer_state",
        parserState,
        exchange: { parserState },
      }).received?.words
    const rows = (first: string) => [first, "U", "C", "D", "E", "", "Z"].map((char) => [char, "", ""])
    expect(red("modes.origin", { before: rows("A"), setup: [], after: rows("X") })).toBe(
      "The X is in row 1, but the area starts in row 3",
    )
    const width = {
      before: ["A", "Q"],
      setup: [{ x: 0, y: 0 }],
      after: ["X", "Q", "", ""],
      locale: "C.UTF-8",
      width: 0,
    }
    expect(red("unicode.east-asian-ambiguous", width)).toBe("The ● takes no column: the X stands in its place")
    expect(red("unicode.east-asian-ambiguous", { ...width, width: 2 })).toBe("The ● isn’t one column wide")
  })

  it("shows a sentence about a letter under the step that prints it, never above (#45888)", () => {
    const under = (featureId: string, said: string, ...sent: string[]) => {
      const events = sent.map((sequence) => ({ kind: "write", sequence }))
      const declaredSequence = featureId === "sgr.bold" ? "ESC [ 1 m" : "ESC [ 999 ; 999 H"
      const { steps } = card({
        featureId,
        declaredSequence,
        assertionType: "screenshot",
        hasPicture: true,
        exchange: { events },
      })
      const at = steps[effectStepIndex(featureId, steps, judgedStepIndex(steps), false, said)]!
      return [at.words, at.code].join(" ")
    }
    const corner = "The X isn’t in the last row and column"
    // WezTerm's own bytes: the X lands beside the screen, and only printing it shows that.
    expect(under("cursor.cup-boundaries", corner, "\x1b[0m\x1b[2J\x1b[2;1H\x1b[999;999HX")).toBe("Print text X")
    expect(under("sgr.bold", "The library marks the text as bold Cell “X” has bold", "\x1b[1mX")).toBe("Print text X")
    // Without a word about the letter the place stays.
    expect(under("cursor.cup-boundaries", "The cursor moved", "\x1b[0m\x1b[2J\x1b[2;1H\x1b[999;999HX")).toBe(
      "Move to 999;999 ESC [ 999;999 H",
    )
  })

  it("keeps the step that colored X in sight when the card names X and Y (#45888)", () => {
    // Real writes of the libraries' 24-bit background test. With the first color folded away, #00ff80 read as wrong.
    const writes = ["C", "\x1b[41m", "A", "\x1b[44m", "B", "\x1b[48;2;0;255;128m", "X", "\x1b[48;2;17;97;201m", "Y"]
    const { steps } = card({
      featureId: "sgr.bg.truecolor",
      declaredSequence: "ESC [ 48;2;r;g;b m",
      subjectKind: "lib",
      assertionType: "parser-state",
      exchange: { writes },
      parserState: { targetFirst: cell("X"), targetSecond: cell("Y") },
    })
    const judged = judgedStepIndex(steps)
    expect(steps[judged]!.code).toBe("ESC [ 48;2;17;97;201 m")
    const first = firstStepInSight(
      steps,
      judged,
      "Both cells have the exact color we sent Cell X: #00ff80; cell Y: #1161c9",
    )
    expect(steps[first]!.code).toBe("ESC [ 48;2;0;255;128 m")
    // Without two named cells the steps before the judged one may fold.
    expect(firstStepInSight(steps, judged, "The text is dimmer")).toBe(judged)
    const vue = readFileSync(join(import.meta.dirname, "../docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain("const start = entry < 0 ? firstStepInSight(steps, at, said) : entry")
  })

  it("keeps every blank inside the quoted screen text (#45888)", () => {
    // Real library records: with two cells erased the row is "A  DE"; one blank read as one cell erased.
    const row = (text: string) => [...text].map((char) => (char === " " ? "" : char))
    const said = (featureId: string, declaredSequence: string, writes: string[], before: string, after: string) =>
      card({
        featureId,
        declaredSequence,
        subjectKind: "lib",
        assertionType: "buffer_state",
        exchange: { writes },
        parserState: { before: [row(before)], setup: [], after: [row(after)] },
      }).received?.value
    expect(said("erase.character", "ESC [ n X", ["\x1b[1;1HABCDE", "\x1b[1;2H\x1b[2X"], "ABCDE ", "A  DE ")).toBe(
      "Before “ABCDE”, after “A  DE”",
    )
    expect(said("editing.repeat-char", "ESC [ n b", ["\x1b[1;1HAX   Z", "\x1b[1;2HX\x1b[3b"], "AX   Z", "AXXXXZ")).toBe(
      "Before “AX   Z”, after “AXXXXZ”",
    )
    const vue = readFileSync(join(import.meta.dirname, "../docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain('.replace(/ {2,}/g, (run) => "\\u00a0".repeat(run.length))')
  })

  describe("shows what a question brought back under that question, never above (#45888)", () => {
    // Real records: a library stores its writes and its state, an app its events. The place is asked for as the page does.
    const shown = (featureId: string, declaredSequence: string, record: Record<string, unknown>) => {
      const library = "writes" in record
      const { parserState } = record
      const { steps, expected, received } = card({
        featureId,
        declaredSequence,
        subjectKind: library ? "lib" : "term",
        assertionType: record.assertionType ?? "query_reply",
        parserState,
        exchange: record,
      })
      const name = (at: number) => `${at + 1} ${steps[at]?.words}`
      const said = [expected?.words, received?.words, received?.value].join(" ")
      const at = effectStepIndex(
        featureId,
        steps,
        judgedStepIndex(steps),
        Boolean(received?.code),
        said,
        received?.code,
      )
      return [name(steps.findIndex((step) => step.result && step.underTest)), name(at)]
    }
    const mode = (id: number, ...more: string[]) => [`\x1b[?${id}h`, `\x1b[?${id}$p`, `\x1b[?${id}l`, ...more]

    it("a mode that is on after setting it", () => {
      // xterm.js, and Kitty's library: the test's last command switches the mode off, neither mark nor box belongs there.
      const focus = { writes: mode(1004), parserState: { reply: "\x1b[?1004;1$y\x1b[?1;2c", mode: true } }
      expect(shown("modes.focus-tracking", "ESC [ ? 1004 h", focus)).toEqual([
        "1 Turn on focus tracking",
        "2 Ask: do you know mode 1004?",
      ])
      const utf8 = { writes: mode(1005), parserState: { reply: "\x1b[?1005;1$y\x1b[?62;52;c", mode: null } }
      expect(shown("modes.utf8-mouse-1005", "CSI ? 1005 h/l", utf8)).toEqual([
        "1 Turn on UTF-8 mouse mode",
        "2 Ask: do you know mode 1005?",
      ])
    })

    it("a mode asked again after it was switched off, and a color read after the reset", () => {
      const parserState = {
        setReply: "\x1b[?2031;1$y\x1b[?62;52;c",
        resetReply: "\x1b[?2031;2$y\x1b[?62;52;c",
        setMode: true,
        resetMode: false,
      }
      const both = { writes: mode(2031, "\x1b[?2031$p"), parserState }
      expect(shown("modes.color-scheme-reporting", "ESC [ ? 2031 h", both)[1]).toBe("4 Ask: do you know mode 2031?")
      const color = "\x1b]10;?\x07"
      const reset = {
        writes: [color, "\x1b]10;rgb:aa/bb/cc\x07", color, "\x1b]110\x07", color],
        parserState: { original: "rgb:dddd/dddd/dddd", changed: "rgb:aaaa/bbbb/cccc", restored: "rgb:dddd/dddd/dddd" },
      }
      const [mark, box] = shown("extensions.osc110-reset-fg", "ESC ] 110 BEL", reset)
      expect(mark).toMatch(/^4 Reset the text color/)
      expect(box).toBe("5 Ask for the text color")
    })

    it("the tab tests: the round the answer comes from, and never the clean-up", () => {
      const read = (column: number) => ({
        kind: "query",
        sequence: "\x1b[6n",
        reason: "reply",
        match: [`\x1b[1;${column}R`, "1", String(column)],
      })
      const usual = "\x1b[3g\x1b[1;9H\x1bH\x1b[1;17H\x1bH\x1b[1;1H"
      const app = {
        decidingReply: "\x1b[1;6R",
        events: [
          { kind: "write", sequence: "\x1b[3g\x1b[1;1H" },
          read(1),
          { kind: "write", sequence: "\x1b[1;9H\x1bH\x1b[1;1H" },
          { kind: "write", sequence: "\t" },
          read(9),
          { kind: "write", sequence: "\x1b[1;6H\x1bH\x1b[1;1H" },
          { kind: "write", sequence: "\t" },
          read(6),
          { kind: "write", sequence: usual },
        ],
      }
      // Alacritty: column 6 is the second round's stop; the first one was at column 9.
      expect(shown("text.tab", "ESC H", app)).toEqual(["10 Set a tab stop here", "13 Ask where the cursor is"])
      const said = card({
        featureId: "text.tab",
        declaredSequence: "ESC H",
        assertionType: "query_reply",
        exchange: app,
      })
      expect(said.received?.codeNote).toBe("Cursor in row 1, column 6, where the stop was set")
      const library = {
        assertionType: "buffer_state",
        writes: ["\x1b[3g\x1b[1;9H\x1bH\x1b[1;1H\t", "X", "\x1b[3g\x1b[1;9H\x1bH\x1bH\x1bH\x1b[1;1H"],
        parserState: { cell: cell("X") },
      }
      expect(shown("text.tab", "ESC H", library)[0]).toBe("3 Set a tab stop here")
      expect(shown("text.hts", "ESC H", library)[0]).toBe("3 Set a tab stop here")
      const cleared = ["\x1b[3g", "\x1b[1;9H\x1bH", "\x1b[1;1H\t", "\x1b[3g\x1b[1;1H\t", "\x1b[3g\x1b[1;9H\x1bH"]
      expect(shown("text.tbc", "CSI Ps g", { ...library, writes: cleared })).toEqual(["6 Clear all tab stops", "8 Tab"])
    })

    it("the auto-wrap that the text shows, not the one that cleans up", () => {
      const writes = ["\x1b[?7h", `${"X".repeat(80)}Y`, "\x1b[?7h"]
      const parserState = {
        rows: 24,
        cols: 80,
        originallyEnabled: true,
        enabled: true,
        last: cell("X"),
        next: cell("Y"),
      }
      expect(shown("modes.auto-wrap", "ESC [ ? 7 h", { assertionType: "buffer_state", writes, parserState })).toEqual([
        "1 Turn on auto-wrap",
        "2 Print text",
      ])
    })
  })

  it("calls the line's color the default where it equals the one measured before any was set (#45888)", () => {
    const cell = (char: string, underlineColor: unknown) => ({ char, underline: "single", underlineColor })
    const white = { r: 255, g: 255, b: 255 }
    const pink = { r: 255, g: 0, b: 128 }
    const said = (after: unknown) =>
      card({
        featureId: "sgr.underline-color-reset",
        subjectKind: "lib",
        assertionType: "buffer_state",
        parserState: { baseline: cell("C", white), before: cell("X", pink), after: cell("Y", after) },
      }).received?.value
    expect(said(white)).toBe("The line under “X” is rgb(255, 0, 128), under “Y” the default")
    expect(said(null)).toBe("The line under “X” is rgb(255, 0, 128), under “Y” the default")
    expect(said(pink)).not.toContain("the default")
  })

  it("says that a library's rows were the same before a failed edit, and only then (#45888)", () => {
    const rows = [[..."ABCDEFGHI"], [..."JKLMNOPQR"]]
    const said = (after: unknown, more: Record<string, unknown> = {}) =>
      card({
        featureId: "editing.sl",
        subjectKind: "lib",
        status: "unsupported",
        assertionType: "buffer_state",
        parserState: { before: rows, after },
        ...more,
      }).received?.value
    expect(said(rows)).toBe("It looked the same before the command")
    expect(said([[..."CDEFGHI"], [..."JKLMNOPQR"]])).not.toBe("It looked the same before the command")
    expect(said(rows, { status: "supported" })).not.toBe("It looked the same before the command")
  })

  it("says beside an empty Expected picture what row 2 would show (#45888)", () => {
    const saved = (status: string) =>
      card({
        featureId: "modes.xtsave",
        subjectKind: "term",
        assertionType: "screenshot",
        status,
        traceEvidence: ["compared the region at row 2, column 1"],
        // What the run sent says which state was saved: here auto-wrap was off.
        exchange: {
          status,
          evidence: ["compared the region at row 2, column 1"],
          events: [{ kind: "write", sequence: "\x1b[?7l\x1b[?7s\x1b[?7h\x1b[?7r\x1b[0m\x1b[2J\x1b[HXXXXXXXX!" }],
          assertions: [],
        },
      })
    expect(saved("unsupported").expected?.words).toBe("The saved mode is back: no “!” in row 2")
    expect(saved("unsupported").received?.value).toBe("Auto-wrap stays on: “!” went to row 2")
    expect(saved("supported").expected?.words).toBe("The saved mode is back")
  })
})

describe("the seventh reading's last places (#45888)", () => {
  const commands: Record<string, string> = {
    "extensions.kitty-graphics": "ESC _ G i=31,s=1,v=1,a=q,t=d,f=24 ; AAAA ST → ESC _ G i=31 ; OK ST",
    "extensions.osc52-write": "ESC ] 52 ; c ; base64 BEL",
    "extensions.osc9-progress": "ESC ] 9 ; 4 ; state ; percent BEL",
    "extensions.osc112-reset-cursor": "ESC ] 112 BEL",
    "reset.decaln": "ESC # 8",
    "extensions.osc104-reset-palette": "ESC ] 104 ; c BEL",
    "extensions.osc-633-vscode": "ESC ] 633 ; A BEL",
    "extensions.osc633-e": "ESC ] 633 ; E ; commandline [ ; nonce ] BEL",
    "extensions.semantic-prompts": "ESC ] 133 ; A BEL",
  }
  // Real records, drawn as the page does: a failed card passes the proof program first.
  const drawn = (featureId: string, subjectKind: string, status: string, record: Record<string, unknown>) => {
    const { assertionType, evidence, parserState, events } = record
    const built = card({
      featureId,
      subjectKind,
      status,
      assertionType,
      declaredSequence: commands[featureId],
      traceEvidence: evidence,
      parserState,
      exchange: record,
      captures: record.captures,
      hasPicture: Boolean(record.captures),
    })
    const model =
      status === "unsupported"
        ? proveRedCard(built, featureId, { events, assertionType, subject: "", status } as never).model
        : built
    const { steps, expected, received } = model
    const passed = status === "supported" && Boolean(received?.code)
    const said = [expected?.words, received?.words, received?.value].join(" ")
    const at = effectStepIndex(featureId, steps, judgedStepIndex(steps), passed, said, received?.code)
    const name = (i: number) => (i < 0 ? "none" : `${i + 1} ${steps[i]!.words}`)
    return {
      mark: name(steps.findIndex((step) => step.result)),
      box: name(at),
      code: steps[at]?.code,
      expected,
      received,
    }
  }
  const write = (sequence: string) => ({ kind: "write", sequence })
  const place = (row: number) => ({
    kind: "query",
    sequence: "\x1b[6n",
    reason: "reply",
    match: [`\x1b[${row};1R`, String(row), "1"],
  })

  it("a multiplexer that passes no image on: under the image question, not under the title that shows it listens", () => {
    const tmux = drawn("extensions.kitty-graphics", "mux", "unsupported", {
      assertionType: "buffer_state",
      evidence: [
        "Read the log of the terminal around the multiplexer to see which commands it got.",
        "The Kitty graphics query did not reach it, but the title change sent after it did.",
      ],
      events: [write("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\"), write("\x1b]2;tdv-title-1a81e7dd\x1b\\")],
    })
    expect(tmux.box).toBe("1 Ask whether the terminal takes images")
  })

  it("three stored progress states: under the command that ended the progress", () => {
    const tmux = drawn("extensions.osc9-progress", "mux", "supported", {
      assertionType: "buffer_state",
      evidence: [
        "Read the multiplexer's stored OSC 9;4 progress after each write — before any write: state 0 at 0%; the first control: state 1 at 37%; the second control: state 1 at 73%; the indeterminate write: state 3 at 73%; the clear: state 0 at 73%; the restore: state 0 at 0%.",
      ],
      events: ["1;37", "1;73", "3", "0", "0;0"].map((state) => write(`\x1b]9;4;${state}\x07`)),
    })
    expect(tmux.received?.value).toBe("Stored 37%, then 73%, then no progress")
    expect(tmux.code).toBe("ESC ]9;4;0 BEL")
  })

  it("a clipboard that doesn't hold the text: under the step that read it", () => {
    const screen = drawn("extensions.osc52-write", "mux", "unsupported", {
      assertionType: "clipboard",
      evidence: [
        "The terminal sent back 2 replies: ESC [ 20;8 R, ESC [ 20;8 R.",
        "The other query got no reply within 200 ms.",
      ],
      events: [write("\x1b]52;c;dGVybWluZm8tb3NjNTItZTdmYWVh\x07")],
    })
    expect(screen.box).toBe("2 Read the clipboard")
  })

  it("a library that answers nothing once the color is reset: under the last question", () => {
    const seed = "\x1b]12;rgb:aa/bb/cc\x07"
    const ask = "\x1b]12;?\x07"
    const told = "\x1b]12;rgb:aaaa/bbbb/cccc\x07"
    const alacritty = drawn("extensions.osc112-reset-cursor", "lib", "supported", {
      assertionType: "query_reply",
      evidence: ["The library's state after the test is shown below."],
      writes: [ask, seed, ask, "\x1b]7110\x07", ask, "\x1b]112\x07", ask],
      parserState: {
        query: ask,
        controls: [
          { write: seed, response: "" },
          { write: ask, response: told },
          { write: "\x1b]7110\x07", response: "" },
          { write: ask, response: told },
          { write: "\x1b]112\x07", response: "" },
          { write: ask, response: "" },
        ],
      },
    })
    expect(alacritty.mark).toMatch(/^6 Reset the cursor color/)
    expect(alacritty.box).toBe("7 Ask for the cursor color")
  })

  it("a library whose palette color is read from a printed cell: under the text printed after the reset", () => {
    const ask = "\x1b]4;0;?\x07"
    const seed = "\x1b]4;0;rgb:aa/bb/cc\x07"
    const letter = (column: number, char: string) => `\x1b[1;${column}H\x1b[38;5;0m${char}\x1b[0m`
    const alacritty = drawn("extensions.osc104-reset-palette", "lib", "supported", {
      assertionType: "query_reply",
      evidence: ["The library's state after the test is shown below."],
      writes: [ask, letter(1, "D"), seed, letter(2, "S"), ask, "\x1b]104;0\x07", letter(3, "F"), ask],
      parserState: {
        query: ask,
        controls: [
          { write: seed, response: "" },
          { write: ask, response: "\x1b]4;0;rgb:aaaa/bbbb/cccc\x07" },
          { write: "\x1b]104;0\x07", response: "" },
          { write: ask, response: "" },
        ],
      },
    })
    expect(alacritty.mark).toMatch(/^12 Reset the palette color/)
    expect([alacritty.box, alacritty.code]).toEqual(["15 Print text", "F"])
  })

  it("a history that grows: the ✓ stands at the printed lines, not at the cursor question after them", () => {
    const lines = (count: number, text: (i: number) => string) =>
      Array.from({ length: count }, (_, i) => write(`${text(i)}\r\n`))
    const events = [
      write("\x1b[0m\x1b[2J\x1b[H"),
      place(1),
      ...lines(19, () => "c"),
      place(20),
      write("\x1b[H"),
      ...lines(30, (i) => `line ${i}`),
      place(20),
    ]
    for (const id of ["scrollback.accumulate", "scrollback.total-lines"]) {
      const kitty = drawn(id, "term", "supported", {
        assertionType: "buffer_state",
        evidence: ["Counted the terminal's lines, history included: 20 before the test wrote more lines and 31 after."],
        events,
      })
      expect(kitty.mark).toMatch(/^\d+ Print 30 lines/)
      expect(kitty.box).toBe(kitty.mark)
    }
  })

  it("a screen full of E: names the cells the run checked, not more", () => {
    const kitty = drawn("reset.decaln", "term", "supported", {
      assertionType: "screenshot",
      evidence: [
        "Compared rows 2–3, columns 1–8 of the screen with the expected result.",
        "Those cells matched the expected result.",
      ],
      events: [write("\x1b#8")],
      captures: { observed: { url: "/captures/e.png", width: 96, height: 48 } },
    })
    expect(kitty.received?.value).toBe("We checked columns 1–8 of rows 2 and 3: only E")
    expect(kitty.expected?.words).toBe("All the cells we check show an E")
  })

  describe("the small check of Dec 26: a card shows why its result is what it is", () => {
    it("the Up key: names the code it sent before", () => {
      const read = (reply: string) => ({ kind: "query", sequence: "", reason: "reply", match: [reply] })
      const record = (...events: unknown[]) => ({
        assertionType: "input_bytes",
        evidence: [],
        decidingReply: "\x1bOAa",
        events,
      })
      const before = [write("\x1b[?1l"), read("\x1b[Aa")]
      const herdr = record(...before, write("\x1b[?1h"), read("\x1bOAa"), write("\x1b[?1l"), read("\x1b[Aa"))
      expect(drawn("modes.application-cursor", "mux", "supported", herdr).received).toMatchObject({
        value: "Before mode 1 was on, it sent ESC [ A",
        code: "ESC O A",
      })
      // Only read after mode 1 was off again: that is no "before".
      const late = record(write("\x1b[?1h"), read("\x1bOAa"), write("\x1b[?1l"), read("\x1b[Aa"))
      expect(drawn("modes.application-cursor", "mux", "supported", late).received?.value).toBeUndefined()
    })

    it("a link read from the program's record: names the unknown command sent for comparison", () => {
      const text = (row: number, sent: string) => write(`\x1b[${row};1H\x1b[2K${sent} after Q`)
      const link = text(3, "\x1b]8;id=ex-link-1;https://terminfo.dev/osc8\x07linked\x1b]8;;\x07")
      const unknown = text(1, "\x1b]888;id=ex-link-1;https://terminfo.dev/osc8\x07linked\x1b]888;;\x07")
      const kitty = (evidence: string, ...events: unknown[]) =>
        drawn("extensions.osc8", "term", "supported", {
          assertionType: "buffer_state",
          evidence: ["Read the app's own record of the command before and after it.", evidence],
          events,
        }).received?.value
      const changed = "It changed to what the command sets."
      expect(kitty(changed, unknown, link)).toBe("It was stored; an unknown command, sent for comparison, wasn’t")
      expect(kitty(changed, link) ?? "").not.toContain("unknown command")
      // tmux, the end of a command: here the comparison was an unknown mark.
      const tmux = drawn("extensions.osc133-d", "mux", "supported", {
        assertionType: "buffer_state",
        evidence: [changed],
        events: [write("\x1b]133;Z\x07marked Q"), write("\x1b]133;D;0\x07marked Q")],
      })
      expect(tmux.received?.value).toBe("It was stored; an unknown mark, sent for comparison, wasn’t")
      expect(kitty("It did not change.", unknown, link) ?? "").not.toContain("unknown command")
    })

    it("an editor's shell marks: ticks what the test judges, never mark A, whose own result is open", () => {
      // VS Code 1.151.0, run b1903f4a: its events, with shorter names.
      const round = (osc: string, d: string, e = "", c = "C") => [
        write(`\x1b]${osc};A\x07$ \x1b]${osc};B\x07true${e}`),
        write(`\x1b]${osc};${c}\x07\r\nok`),
        write(`\x1b]${osc};D;${d}\x07\r\n`),
      ]
      const line = (name: string) => `\x1b]633;E;terminfo-${name}-ecd7b395-49db-4b06-a2b3-794b8dfa4ff3;066857b7\x07`
      const editor = (featureId: string, events: unknown[]) => {
        const model = card({
          featureId,
          assertionType: "buffer_state",
          declaredSequence: commands[featureId],
          traceEvidence: [
            "Read the app's own record of the command before and after it.",
            "It changed to what the command sets.",
          ],
          exchange: { events },
        })
        const ticked = model.steps.filter((step) => step.result).map((step) => step.code)
        return { ticked, words: [model.expected?.words, model.received?.words] }
      }
      const prompts = [...round("133", "0"), ...round("133", "1"), ...round("133", "0", "", "Y")]
      const said = "The command’s end and exit code are recorded"
      expect(editor("extensions.semantic-prompts", prompts)).toEqual({
        ticked: ["ESC ]133;D;1 BEL"],
        words: [said, said],
      })
      const lines = [...round("633", "0"), ...round("633", "0", line("control")), ...round("633", "0", line("target"))]
      for (const id of ["extensions.osc-633-vscode", "extensions.osc633-e"]) {
        expect(editor(id, lines).ticked, id).toEqual([expect.stringMatching(/^ESC \]633;E;terminfo-target-/)])
      }
    })

    const lib = (featureId: string, writes: string[], parserState: unknown, assertionType: string) => {
      const model = card({
        featureId,
        subjectKind: "lib",
        assertionType,
        parserState,
        exchange: { writes, parserState },
      })
      const said = [model.expected?.words, model.received?.words, model.received?.value].join(". ")
      return { ...model, box: effectStepIndex(featureId, model.steps, judgedStepIndex(model.steps), false, said) + 1 }
    }

    it("a mode the test never set isn't called on after setting it", () => {
      const libvterm = lib("device.decrpm", ["\x1b[?7$p"], "\x1b[?7;1$y\x1b[?1;2c", "query_reply")
      expect(libvterm.received?.value).toBe("It answered ESC [ ?7;1 $ y: mode 7 is on")
      // An older run of vterm.js: the answer is stored, the commands aren't.
      const older = card({
        featureId: "device.decrpm",
        subjectKind: "lib",
        assertionType: "query_reply",
        declaredSequence: "CSI ? 7 $ p",
        parserState: "\x1b[?7;1$y\x1b[?1;2c",
      })
      expect(older.received?.value).toBe("It answered ESC [ ?7;1 $ y: mode 7 is on")
      const kitty = lib("extensions.osc5522-clipboard", ["\x1b[?5522$p"], "\x1b[?5522;2$y\x1b[?62;52;c", "query_reply")
      expect(kitty.received?.value).toBe("It answered ESC [ ?5522;2 $ y: it knows mode 5522, off right now")
      const state = { reply: "\x1b[?1004;1$y\x1b[?1;2c", mode: true }
      const set = lib("modes.focus-tracking", ["\x1b[?1004h", "\x1b[?1004$p", "\x1b[?1004l"], state, "query_reply")
      expect(set.received?.value).toBe("It knows mode 1004: on after setting it")
    })

    it("line by line the change may leave the chosen columns, and the card expects that", () => {
      const area = "\x1b[0m\x1b[2J\x1b[H\x1b[1;1Habcdefgh\x1b[2;1Hijklmnop"
      const writes = [`${area}\x1b[2*x\x1b[1;2;2;3;7$r`, `${area}\x1b[0*x\x1b[1;2;2;3;7$r`, "\x1b[r"]
      const kitty = lib(
        "editing.decsace",
        writes,
        { rect: ".##.....|.##.....", stream: ".#######|###....." },
        "buffer_state",
      )
      const both =
        "As a rectangle, only columns 2–3 change; line by line, everything from row 1, column 2 to row 2, column 3"
      expect([kitty.expected?.words, kitty.received?.words]).toEqual([both, both])
      expect(kitty.received?.value).toContain("line by line “.####### / ###.....”")
    })

    it("alternate scroll asked twice: the box stands under the second question", () => {
      const parserState = {
        setReply: "\x1b[?1007;1$y\x1b[?6c",
        resetReply: "\x1b[?1007;2$y\x1b[?6c",
        setMode: true,
        resetMode: false,
      }
      const writes = ["\x1b[?1007h", "\x1b[?1007$p", "\x1b[?1007l", "\x1b[?1007$p"]
      expect(lib("modes.alt-scroll-1007", writes, parserState, "query_reply").box).toBe(4)
    })
  })
})

describe("a picture's strip has the terminal's own background", () => {
  const pixels = (...colors: [number, number, number, number][]) =>
    colors.flatMap(([times, r, g, b]) => Array.from({ length: times }, () => [r, g, b, 255]).flat())

  it("is the color most of the screenshot has", () => {
    expect(mostCommonColor(pixels([3, 255, 0, 0], [5, 249, 249, 249], [2, 0, 0, 0]))).toEqual({
      r: 249,
      g: 249,
      b: 249,
    })
    expect(mostCommonColor([])).toBeUndefined()
  })

  it("turns the strip's words dark on a light screen only", () => {
    expect(isLight({ r: 252, g: 252, b: 252 })).toBe(true)
    expect(isLight({ r: 40, g: 44, b: 52 })).toBe(false)
  })
})
