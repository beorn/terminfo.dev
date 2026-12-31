/**
 * @failure A right result reads as wrong because its card leaves out what decided it (page review of Dec 26, #45888):
 *   WezTerm's corner test hid that the move itself works, Zellij's graphics cards showed only the OK replies of earlier
 *   steps, WezTerm's keyboard flags looked as if the setting had been off, and Zellij's Sixel rows promised a picture in
 *   any terminal. Terminal.app's underline color card spoke of a line while its picture has none.
 * @level l1
 * @consumer the terminal pages' rows and cards
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { evidenceFacts, evidenceSentences, type StoredEvidence } from "../docs/data/evidence-messages.ts"
import { outerDependentNote } from "../docs/data/mux-outer-demotion.ts"
import { evenWithSettingNote } from "../docs/data/non-default-setting.ts"
import {
  cornerSaysWhatWorked,
  graphicsRefusalIsQuoted,
  onlyLongReportsPrint,
  runSentence,
} from "../docs/.vitepress/theme/card-explain.ts"

const red = (words: string) => ({
  measured: true,
  steps: [],
  readouts: [],
  closing: `${words}.`,
  truncated: false,
  verdict: { tone: "no" as const, text: `${words}.` },
  expected: { code: "", words: "what we expect" },
  received: { code: "", words },
})
const write = (sequence: string) => ({ kind: "write" as const, sequence })
const place = (row: number, col: number) => ({
  kind: "query" as const,
  sequence: "\x1b[6n",
  reason: "reply",
  match: [`\x1b[${row};${col}R`, String(row), String(col)],
})

describe("a red card says what decided it", () => {
  // WezTerm 11a8ef30, 2026-12-10 build: its own replies, then the picture without the X.
  const corner = (far: ReturnType<typeof place>) => [
    write("\x1b[1;1H"),
    place(1, 1),
    write("\x1b[24;80H"),
    place(24, 80),
    write("\x1b[1;1H"),
    place(1, 1),
    write("\x1b[999;999H"),
    far,
  ]
  const old = red("The X isn’t in the last row and column")

  it("says the cursor reached the corner when the terminal's own reply does", () => {
    const said = cornerSaysWhatWorked(old, "cursor.cup-boundaries", corner(place(24, 80)))
    expect(said.received?.words).toBe("The cursor gets there, but an X printed there isn’t in that cell")
    expect(said.verdict?.text).toBe("The cursor gets there, but an X printed there isn’t in that cell.")
  })

  it("keeps the plain sentence when the reply names another place, is missing, or belongs to another test", () => {
    expect(cornerSaysWhatWorked(old, "cursor.cup-boundaries", corner(place(1, 1)))).toBe(old)
    expect(cornerSaysWhatWorked(old, "cursor.cup-boundaries", [])).toBe(old)
    expect(cornerSaysWhatWorked(old, "cursor.hpa", corner(place(24, 80)))).toBe(old)
  })

  // Terminal.app 2.15, run ea72141b, and Warp, run af5975fa: the outcome sentence each run stores.
  it("says the underline is gone when the run saw plain text, and keeps the line where it stays", () => {
    const compared = "Compared row 3, columns 3–6 of the screen with the expected result. Those cells "
    const line = red("The line doesn’t have the chosen color")
    for (const test of ["sgr.underline-color-rgb", "sgr.underline.color"]) {
      const gone = runSentence(line, test, "term", `${compared}looked the same as plain text with no attribute set.`)
      expect(gone.received?.words, test).toBe("The underline is gone")
      expect(gone.verdict?.text, test).toBe("The underline is gone.")
      const kept = runSentence(line, test, "term", `${compared}kept the plain underline with no color change.`)
      expect(kept, test).toBe(line)
    }
  })

  // GNU Screen 5.0.3, run 64ab7114: four status reports of 47, 50, 3,220 and 4,168 characters, the cursor read after each.
  it("says only long reports print when the cursor stayed after the short ones", () => {
    const report = (length: number, row: number, col: number) => [
      write("\x1b[1;1H\x1b[2K"),
      write("\x1b]7501;".padEnd(length, "a")),
      place(row, col),
    ]
    const some = red("Something appears on the screen")
    const screen = [...report(47, 1, 1), ...report(50, 1, 1), ...report(3220, 20, 9), ...report(4168, 20, 42)]
    const said = onlyLongReportsPrint(some, "extensions.osc7501-silent", screen)
    expect(said.received?.words).toBe("Long reports move the cursor, short ones don’t")
    expect(said.verdict?.text).toBe("Long reports move the cursor, short ones don’t.")
    // Its OSC 7577 test ends with a second round read by a device check: that answer says nothing about the cursor.
    const round = { kind: "query", sequence: "\x1b[c", reason: "reply", match: ["\x1b[?1;2c"] }
    const resume = [...report(158, 1, 1), ...report(2048, 20, 57), write("\x1b]7577;".padEnd(65, "a")), round]
    expect(onlyLongReportsPrint(some, "extensions.osc7577-silent", resume)).not.toBe(some)
    // A short report that prints, or no report that stays silent: the plain sentence.
    const short = [...report(47, 1, 9), ...report(50, 1, 1), ...report(3220, 20, 9)]
    expect(onlyLongReportsPrint(some, "extensions.osc7501-silent", short)).toBe(some)
    expect(onlyLongReportsPrint(some, "extensions.osc7501-silent", report(47, 1, 9))).toBe(some)
    expect(onlyLongReportsPrint(some, "extensions.osc88-silent", screen)).toBe(some)
  })

  // Zellij 0.46.1, run 584e7058: the assertion's own words, its digests shortened to one repeated value.
  const digestOf = (letter: string) => `sha256:${letter.repeat(64)}`
  const same = digestOf("a")
  const refusal = (id: string, words: string) => [`\x1b_G${id};${words}\x1b\\`, id, words]
  const stored = (featureId: string, observed: unknown): StoredEvidence => ({
    runId: "584e70581492cf02c2cfbce8e1aa8d24",
    featureId,
    subjectKind: "mux",
    os: "linux",
    status: "unsupported",
    assertionType: "query_reply",
    frameKinds: ["pixels"],
    writes: [],
    queries: [],
    exchangeExtra: { captures: {} },
    assertions: [{ kind: "negative", expected: "", observed: JSON.stringify(observed) }],
  })
  const placeholders = (match: unknown) =>
    stored("extensions.kitty-graphics.unicode-placeholders", {
      region: { top: 3, left: 3, bottom: 4, right: 4 },
      virtualPlacement: { match },
      digests: { withImage: [same, same], withoutImage: same, blank: same },
    })
  const first = (one: StoredEvidence) => evidenceSentences(one.featureId, evidenceFacts(one))[0]

  it("quotes the terminal's own refusal, in the evidence and on the card", () => {
    const line = first(placeholders(refusal("i=144", "ENOTSUPPORTED:unicode placeholders are not supported")))
    expect(line).toBe(
      "The terminal answered “unicode placeholders are not supported”, and the cells look the same with and without the image.",
    )
    const card = graphicsRefusalIsQuoted(
      red("The image doesn’t show through the placeholders"),
      "extensions.kitty-graphics.unicode-placeholders",
      [line!],
    )
    expect(card.received).toMatchObject({
      words: "The image doesn’t show through the placeholders",
      value: "It answers “unicode placeholders are not supported”",
    })
  })

  it("doesn't say the cells changed when they show the placeholder characters with and without the image", () => {
    const stays = { withImage: [same, same], withoutImage: same, blank: digestOf("b") }
    const drawn = { ordinary: digestOf("c"), reference: digestOf("c") }
    const lines = (digests: object) => {
      const one = stored("extensions.kitty-graphics.unicode-placeholders", { digests })
      return evidenceSentences(one.featureId, evidenceFacts(one))
    }
    expect(lines({ ...stays, ...drawn })).toEqual([
      "The placeholder cells look the same with the image in place and without it.",
      "Placed over those cells the ordinary way, the same image did show.",
    ])
    expect(lines({ ...stays, ...drawn, reference: digestOf("d") })[1]).toMatch(/^Placed the image over the placeholder/)
    expect(lines({ ...stays, ...drawn, withoutImage: digestOf("e") })[0]).toBe(
      "The placeholder cells changed when the image was placed.",
    )
  })

  it("quotes nothing when the terminal said OK or nothing", () => {
    const line = first(placeholders(refusal("i=144", "OK")))
    expect(line).toBe("The placeholder cells look the same with the image in place and without it.")
    const plain = red("The image doesn’t show through the placeholders")
    expect(graphicsRefusalIsQuoted(plain, "extensions.kitty-graphics.unicode-placeholders", [line!])).toBe(plain)
  })
})

describe("a row says under which condition it was measured", () => {
  const setting = {
    setting: "enable_kitty_keyboard",
    value: "true",
    default: "off" as const,
    features: ["extensions.kitty-keyboard.report-text"],
  }
  it("names a setting that was on and did not help, on red rows only", () => {
    const flag16 = "extensions.kitty-keyboard.report-text"
    expect(evenWithSettingNote("unsupported", setting, flag16)).toBe("even with enable_kitty_keyboard = true")
    expect(evenWithSettingNote("supported", setting, flag16)).toBeUndefined()
    // cmux asks before a program may read the clipboard; a run that allowed it says so on a red row too (#34529).
    const read = "extensions.osc52-read"
    const allowed = { setting: "clipboard-read", value: "allow", default: "asks-first" as const, features: [read] }
    expect(evenWithSettingNote("unsupported", allowed, read)).toBe("even with clipboard-read = allow")
    expect(evenWithSettingNote("unsupported", allowed, "sgr.bold")).toBeUndefined()
    expect(evenWithSettingNote("unsupported", setting, "sgr.bold")).toBeUndefined()
    expect(evenWithSettingNote("unsupported", undefined, flag16)).toBeUndefined()
  })

  it("says a multiplexer's Sixel needs a terminal that draws it, and names no terminal", () => {
    expect(outerDependentNote("mux", "extensions.sixel", "supported")).toBe(
      "only in a terminal that shows Sixel images itself",
    )
    // tmux lists Sixel in its ID in every terminal, so that row can't promise pictures.
    expect(outerDependentNote("mux", "extensions.sixel-da1", "supported", "tmux")).toBe(
      "also in a terminal without Sixel",
    )
    expect(outerDependentNote("mux", "extensions.sixel-da1", "supported", "zellij")).toContain("only in a terminal")
    expect(outerDependentNote("term", "extensions.sixel", "supported")).toBeUndefined()
    expect(outerDependentNote("mux", "extensions.sixel", "unsupported")).toBeUndefined()
    expect(outerDependentNote("mux", "sgr.bold", "supported")).toBeUndefined()
  })
})
