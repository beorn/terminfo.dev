/**
 * @failure A passed card prints an answer under a question that got a different one, or a stored value that isn't the
 *   tested one, so a reader who sees only the card can't agree with "Supported" (#45888, blind reading of 1,102 cards).
 * @level l1
 * @consumer ResultEvidenceCell.vue's comparison box and step list on every terminal and library page
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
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
