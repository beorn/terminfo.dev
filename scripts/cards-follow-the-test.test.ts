/**
 * #45888 (reviews of Dec 28): a card's words come from what this run sent, not from what the newest test sends. The
 * writes here are those of stored runs, shortened to 8 columns.
 */
import { describe, expect, it } from "vitest"
import { buildCardModel, vendorExtensionOrigin } from "../docs/.vitepress/theme/card-explain.ts"

type Status = "supported" | "unsupported"

const picture = { url: "/api/v3/captures/0.png", sha256: "0", width: 10, height: 18 }

function card(
  featureId: string,
  status: Status,
  writes: readonly string[],
  more: Readonly<Record<string, unknown>> = {},
) {
  const evidence = [
    "Compared row 2, column 1 of the screen with the expected result.",
    status === "supported" ? "Those cells matched the expected result." : "Those cells did not change.",
  ]
  return buildCardModel({
    status,
    featureId,
    featureName: featureId,
    shortSubjectName: "Alacritty",
    subjectKind: "term",
    assertionType: "screenshot",
    declaredSequence: "ESC [ ? Pm s",
    expectedSentence: "",
    traceEvidence: evidence,
    hasPicture: true,
    captures: { observed: picture, expected: picture },
    exchange: { status, evidence, events: writes.map((sequence) => ({ kind: "write", sequence })), assertions: [] },
    ...more,
  } as never)
}

describe("a card follows its own run", () => {
  const line = "\x1b[0m\x1b[2J\x1b[HXXXXXXXX!"
  const [on, off] = ["\x1b[?7h", "\x1b[?7l"]
  const test = (saved: string, changed: string) => [`${off}${line}${saved}\x1b[?7s${changed}\x1b[?7r${line}`]

  it.each([
    [on, off, "Auto-wrap is on again: “!” in row 2", "Auto-wrap stays off: no “!” in row 2", "“!” in row 2"],
    [off, on, "Auto-wrap is off again: no “!” in row 2", "Auto-wrap stays on: “!” went to row 2", "no “!” in row 2"],
  ])("says which state of auto-wrap was saved (%j)", (saved, changed, good, bad, row) => {
    for (const id of ["modes.xtsave", "modes.xtrestore"]) {
      expect(card(id, "supported", test(saved, changed)).received?.value).toBe(good)
      const failed = card(id, "unsupported", test(saved, changed))
      expect(failed.received?.value).toBe(bad)
      expect(failed.expected?.words).toBe(`The saved mode is back: ${row}`)
    }
  })

  it("calls mode 1048 what it is: save now, restore now", () => {
    const writes = ["\x1b[5;10H", "\x1b[?1048h", "\x1b[15;20H", "\x1b[?1048l"]
    const words = card("modes.altscreen-1048", "supported", writes).steps.map((step) => step.words)
    expect(words).toContain("Save the cursor")
    expect(words).toContain("Restore the saved cursor")
    expect(words.join()).not.toMatch(/Turn o(?:n|ff) save/)
  })

  // Windows Terminal 1.25, charsets.dec-special: the test asks for the cursor between its pictures, to know that the
  // screen is drawn. Those answers stood beside other questions, and the ✓ on the last of them.
  it("leaves out the questions a picture test asks only to know that the screen is drawn", () => {
    const [w, q] = [
      (sequence: string) => ({ kind: "write", sequence }),
      (at: string) => ({ kind: "query", sequence: "\x1b[6n", match: [`\x1b[${at}R`] }),
    ]
    const setup = "\x1b[0m\x1b[2J\x1b[H\x1b[1;1Hqqq\x1b[2;1H"
    const drawn = (n: number) => [w("\x1b[2;1H"), q("2;1"), w(`\x1b[3;1H${n}`), q("3;2"), q("3;2")]
    const events = [
      q("2;1"),
      q("2;1"),
      w(setup),
      ...drawn(0),
      w(`${setup}\x1b[1;2H\x1b(0q\x1b(B\x1b[2;1H`),
      ...drawn(1),
      w("\x1b[1;1Hq─q"),
      ...drawn(2),
    ]
    const model = card("charsets.dec-special", "supported", [], {
      assertionType: "buffer_state",
      declaredSequence: "ESC ( 0",
      captures: { textCells: "q─q", regionText: "row 1, columns 1–3" },
      exchange: { status: "supported", evidence: [], events, assertions: [] },
    })
    expect(model.steps.filter((step) => step.words.startsWith("Ask where the cursor is"))).toEqual([])
    expect(model.steps.filter((step) => step.result).map((step) => step.words)).toEqual([
      "Select line-drawing charset (G0)",
    ])
  })

  it("puts the listening check where the run sent it, and only where an answer decides", () => {
    const asked = [
      { kind: "write", sequence: "\x1b[1;1H" },
      { kind: "write", sequence: "\x1b[2K" },
      { kind: "write", sequence: "ABC" },
      { kind: "query", sequence: "\x1b[6n\x1b[c", match: ["\x1b[1;4R"] },
      { kind: "write", sequence: "\x1b[3;1H" },
      { kind: "write", sequence: "ABCDE" },
      { kind: "query", sequence: "\x1b[6n\x1b[c", match: ["\x1b[3;6R"] },
    ]
    const words = card("cursor.position-report", "supported", [], {
      assertionType: "query_reply",
      declaredSequence: "ESC [ 6 n",
      captures: undefined,
      hasPicture: false,
      exchange: { status: "supported", evidence: [], events: asked, assertions: [] },
    }).steps.map((step) => step.words)
    expect(words.indexOf("Check that the terminal is listening")).toBe(words.indexOf("Move to 3;1") - 1)
    const drawn = card("sgr.bold", "supported", ["\x1bP$qm\x1b\\\x1b[c", "\x1b[1mAaBb"], {
      declaredSequence: "ESC [ 1 m",
    })
    expect(drawn.steps.map((step) => step.words)).not.toContain("Check that the terminal is listening")
  })

  it("doesn't call a variable a command", () => {
    expect(vendorExtensionOrigin("device.term-features", undefined, "Kitty")).toBe("iTerm2's feature list")
    expect(vendorExtensionOrigin("extensions.osc1337-capabilities", ["iterm2"], "Kitty")).toBe(
      "iTerm2's command, tested in Kitty",
    )
  })
})
