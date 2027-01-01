/**
 * #45888 (reviews of Dec 28): a card's words come from what this run sent, not from what the newest test sends. The
 * writes here are those of stored runs, shortened to 8 columns.
 */
import { describe, expect, it } from "vitest"
import {
  buildCardModel,
  effectStepIndex,
  judgedStepIndex,
  runSentence,
  vendorExtensionOrigin,
} from "../docs/.vitepress/theme/card-explain.ts"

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

// Readers compared 2,281 cards with their runs on Dec 28 (#45888): one in five said something else than the run's own
// comparison. Each case here is a stored condition and what the card said before.
describe("a card claims what its run compared", () => {
  const judged = (featureId: string, status: Status, expected: string, writes: readonly string[], more = {}) =>
    card(featureId, status, writes, {
      captures: undefined,
      hasPicture: false,
      ...more,
      exchange: {
        status,
        evidence: [],
        events: writes.map((sequence) => ({ kind: "write", sequence })),
        assertions: [{ kind: status === "supported" ? "positive" : "negative", expected }],
      },
    })

  it("says what about the icon name failed, not the title", () => {
    const { expected, received } = judged(
      "extensions.osc0-icon-title",
      "unsupported",
      "Icon name is absent, still A, or unchanged",
      ["\x1b]0;icon-name-b-0288ecac\x07"],
    )
    expect(expected?.words).toBe("The icon name becomes the test text")
    expect(received?.words).toBe("The icon name doesn’t become the test text")
  })

  it("names both rounds of saved titles when both failed", () => {
    const writes = ["\x1b]2;pushed-title\x07", "\x1b[22;0t", "\x1b]2;new-title\x07", "\x1b[23;0t"]
    const model = judged(
      "device.xtwinops-22",
      "unsupported",
      "XTWINOPS 22/23 restores both controlled pushed titles",
      writes,
    )
    expect(model.received?.words).toBe("The saved titles don’t both come back")
    expect(model.steps.map((step) => step.words)).toContain("Save window title and icon name")
  })

  // The conditions and commands of WezTerm dc9e0fb60d, iTerm2 400af2993c and VS Code 9a5243d637.
  it("speaks of two folders only when the run sent two with this command", () => {
    const failed = "App semantic control changes its own state; this command leaves it unchanged"
    const one = ["\x1b]7;file:///terminfo-control-1\x07", "\x1b]633;P;Cwd=/terminfo-target-1\x07"]
    const two = ["\x1b]633;P;Cwd=/terminfo-633-cwd-A-1\x07", "\x1b]633;P;Cwd=/terminfo-633-cwd-B-1\x07"]
    expect(judged("extensions.osc633-p", "unsupported", failed, one).received?.words).toBe(
      "The folder we sent isn’t recorded",
    )
    expect(judged("extensions.osc633-p", "unsupported", failed, two).received?.words).toBe(
      "Neither of the two folders we sent is recorded",
    )
    const passed = ["\x1b]633;P;Cwd=/terminfo-control-1\x07", "\x1b]633;P;Cwd=/terminfo-target-1\x07"]
    expect(
      judged("extensions.osc633-p", "supported", "App stores this row's semantic state", passed).received?.words,
    ).toBe("Both folders we sent are recorded, one after the other")
  })

  // Ghostty's library 1.4.0 (run aa00c951) answered with an empty color, and that passes too.
  it("doesn't call an empty answer the text color", () => {
    const answer = (color: string) =>
      runSentence(
        {
          ...judged("extensions.osc21-kitty-color", "supported", "", ["\x1b]21;foreground=?\x1b\\"]),
          verdict: { tone: "ok", text: "" },
          received: { words: "", code: `ESC ]21;foreground=${color} ESC \\` },
        },
        "extensions.osc21-kitty-color",
        "lib",
        "",
        "OSC 21 replies with foreground RGB or an explicitly undefined value",
      ).received?.words
    expect(answer("rgb:dd/dd/dd")).toBe("The library answers with the text color")
    expect(answer("")).toBe("The library answers that it has no text color set")
  })

  it("reads Screen's title command as one command", () => {
    const words = judged("device.xtwinops-21", "supported", "CSI 21 t returns the exact window title set by OSC 2", [
      "\x1bktest-title\x1b\\",
      "\x1b[21t",
    ]).steps.map((step) => step.words)
    expect(words).toContain("Set the window title (Screen’s own command)")
    expect(words).not.toContain("Send Escape")
  })

  // The conditions as the tests store them; the replies and states are shortened (#34529).
  const said = (id: string, status: Status, expected: string, more: Readonly<Record<string, unknown>> = {}) =>
    runSentence(
      { ...judged(id, status, expected, ["x"]), received: { words: "", ...((more.received as object) ?? {}) } },
      id,
      (more.kind as string) ?? "term",
      (more.stored as string) ?? "",
      expected,
    ).received?.words
  const flags = "Acknowledged flags include mask 24"
  const key = "OS XTEST ctrl+i arrives as CSI 105;5u after CSI > 1 u and a plain-a delivery control"
  const shifted = "OS XTEST ctrl+shift+d arrives as CSI 100:68;6u after CSI > 5 u and a plain-a delivery control"
  const reset = (name: string) =>
    `sgr.selective-reset.${name}: measured setup attributes clear on Y and unrelated attributes remain set`
  const after = (set: object) =>
    JSON.stringify({ before: { bold: true, italic: true }, after: { bg: { r: 1 }, bold: false, dim: false, ...set } })
  const marks = "Each target feed appends exactly one prompt start at its observed screen position"
  const kept = (first: object[], second: object[]) =>
    JSON.stringify({ before: [], first, secondBefore: first, second, cell: "X" })
  const mark = { startCol: 0, startRow: 0, type: "prompt" }
  const ends =
    "Each target feed appends exactly one command-end with its exact raw status and preserves earlier history"
  const lib = { kind: "lib" }

  it.each<[string, Status, string, string, Readonly<Record<string, unknown>>?]>([
    [
      "modes.decsclm",
      "supported",
      "Only mode 4 shows intermediate motion while scrolling nine lines",
      "With mode 4 on, the text scrolls smoothly",
    ],
    [
      "modes.decsclm",
      "unsupported",
      "Only mode 4 shows intermediate motion while scrolling nine lines",
      "The text jumps, with the mode on just as without it",
    ],
    [
      "modes.synchronized-output",
      "unsupported",
      "The new paint stays hidden until release",
      "The output appears before synchronized output is turned off",
    ],
    [
      "extensions.kitty-keyboard.report-text",
      "unsupported",
      flags,
      "The multiplexer answers that flags 8 and 16 are off",
      { kind: "mux", received: { code: "ESC [ ?1 u" } },
    ],
    [
      "extensions.kitty-keyboard.report-text",
      "unsupported",
      flags,
      "The multiplexer answers that flag 8 is on, but flag 16 is off",
      { kind: "mux", received: { code: "ESC [ ?9 u" } },
    ],
    [
      "extensions.kitty-keyboard.report-text",
      "unsupported",
      flags,
      "The library answers that flag 16 is on, but flag 8 is off",
      { ...lib, received: { code: "ESC [ ?17 u" } },
    ],
    [
      "extensions.kitty-keyboard.disambiguate",
      "unsupported",
      key,
      "Ctrl+I arrives as a tab",
      { stored: JSON.stringify({ flags: 1, report: "\t" }) },
    ],
    [
      "extensions.kitty-keyboard.disambiguate",
      "unsupported",
      key,
      "Ctrl+I arrives in xterm’s older form",
      { stored: JSON.stringify({ flags: 1, report: "\x1b[27;5;105~" }) },
    ],
    [
      "extensions.kitty-keyboard.report-alternate",
      "unsupported",
      shifted,
      "Ctrl+Shift+D arrives without its shifted form",
      { stored: JSON.stringify({ flags: 5, report: "\x1b[100;6u" }) },
    ],
    ...[
      ["key", "report"],
      ["report", "key"],
    ].map(
      (order) =>
        [
          "extensions.kitty-keyboard.report-alternate",
          "unsupported",
          shifted,
          "Ctrl+Shift+G arrives without its shifted form",
          { stored: JSON.stringify({ key: "ctrl+shift+g", report: "\x1b[103;6u" }, order) },
        ] as const,
    ),
    [
      "extensions.osc99-kitty-notify",
      "supported",
      "The terminal sends a Notify carrying the target OSC nonce to the owned desktop service",
      "A notification arrived",
    ],
    [
      "modes.alt-screen.exit",
      "unsupported",
      "CSI ? 1049 l restores the primary buffer and the saved cursor",
      "The text is back, but the cursor isn’t where it was",
    ],
    [
      "modes.auto-wrap",
      "unsupported",
      "the overflow character wraps only with DECAWM set and stops wrapping after reset",
      "The extra character starts the next row with auto-wrap off too",
      { stored: "ESC [ ?7;1 $ y, ESC [ 1;1 R, ESC [ 1;80 R, ESC [ 2;2 R and 2 more." },
    ],
    [
      "text.wide.emoji-flags",
      "supported",
      "Each flag is a single drawing across two columns. Overwriting its second column clears both.",
      "The flag is drawn as one character",
    ],
    [
      "text.wide.emoji-flags",
      "supported",
      "Each flag is one drawing across two columns. Overwriting its second column leaves the first letter.",
      "The flag is one picture, two columns wide",
    ],
    [
      "text.wide.emoji-flags",
      "unsupported",
      "Each flag is a single drawing across two columns. Overwriting its second column clears both.",
      "The flag is drawn as two separate letters",
    ],
    [
      "sgr.selective-reset.underline",
      "unsupported",
      reset("underline"),
      "Underline is off, but bold is gone too",
      { ...lib, stored: after({ underline: false }) },
    ],
    [
      "sgr.selective-reset.inverse",
      "unsupported",
      reset("inverse"),
      "Reverse video is off, but bold is gone too",
      { ...lib, stored: after({ inverse: false }) },
    ],
    [
      "sgr.selective-reset.italic",
      "unsupported",
      reset("italic"),
      "Italic is off, but bold is gone too",
      { ...lib, stored: after({ italic: false }) },
    ],
    [
      "sgr.selective-reset.bold",
      "unsupported",
      reset("bold"),
      "Bold is off, but italic is gone too",
      { ...lib, stored: after({ italic: false }) },
    ],
    [
      "extensions.osc133-a",
      "unsupported",
      marks,
      "Neither of the two marks is stored",
      { ...lib, stored: kept([], []) },
    ],
    [
      "extensions.osc133-a",
      "unsupported",
      marks,
      "The two marks aren’t both stored as we sent them",
      { ...lib, stored: kept([mark], [mark]) },
    ],
    ["extensions.osc633-d", "unsupported", ends, "Neither of the two ends is stored", { ...lib, stored: kept([], []) }],
    [
      "extensions.osc633-d",
      "unsupported",
      ends,
      "The two ends aren’t both stored as we sent them",
      { ...lib, stored: kept([mark], [mark]) },
    ],
  ])("%s, %s: says which part of the test decided", (id, status, expected, words, more) => {
    expect(said(id, status, expected, more)).toBe(words)
  })

  it("keeps the plain sentence when the style that should go is still there", () => {
    const stored = after({ underline: true })
    expect(said("sgr.selective-reset.underline", "unsupported", reset("underline"), { ...lib, stored })).toBe("")
  })

  it.each([
    ["erase.el-with-attrs", "The erased cells don’t have the background color"],
    ["text.reverse-index-scroll", "The region doesn’t move down"],
    ["scrollback.set-region", "The region doesn’t scroll"],
  ])("%s has a No of its own", (id, words) => {
    expect(card(id, "unsupported", ["\x1b[2K"]).received?.words).toBe(words)
  })

  it("says so when the step list leaves out what a reader needs to repeat the test", () => {
    const line = "\x1b[0m\x1b[2J\x1b[H"
    const short = card("text.wrap", "supported", [`\x1b[?7l${line}XXXXXXXX!`, `\x1b[?7h${line}XXXXXXXX!`])
    expect(short.stepsNote).toBe("This is a short list: cursor moves, clears, resets and repeats are left out.")
    expect(card("sgr.bold", "supported", ["\x1b[1mAaBb"]).stepsNote).toBeUndefined()
  })
})

/** Zellij 0.46.1's run, one round of two: each round ends every command with code 0 before the next one (#34529). */
describe("a multiplexer's own record of the shell", () => {
  const before = "\x1b]133;A\x07\x1b]2;08a533bb-1\x07$ \x1b]133;B\x07cmd\x1b]133;C\x07"
  const round = (end: string) => [before, `\x1b]${end}\x07\x1b]2;08a533bb-2\x07`, "\x1b]133;D;0\x07\r\n"]
  const shell = (featureId: string, declaredSequence: string, ends: readonly string[]) =>
    card(featureId, "supported", [...ends.flatMap(round), "\x1b]2;/nix/store/abc-bun/bin/bun serve\x07"], {
      subjectKind: "mux",
      assertionType: "buffer_state",
      hasPicture: false,
      captures: undefined,
      declaredSequence,
      exchange: {
        status: "supported",
        evidence: [],
        events: [...ends.flatMap(round), "\x1b]2;/nix/store/abc-bun/bin/bun serve\x07"].map((sequence) => ({
          kind: "write",
          sequence,
        })),
        assertions: [
          { kind: "positive", expected: "App stores this row's semantic state; unknown command leaves it unchanged" },
        ],
      },
    })
  const marked = (model: { steps: readonly { code: string; result?: string }[] }) =>
    model.steps.filter((step) => step.result).map((step) => step.code)

  it("marks the exit code the test looks for, not the zero that ends each round", () => {
    const d133 = shell("extensions.osc133-d", "OSC 133 ; D ST", ["7999;D;17", "633;D;17", "133;D;17"])
    expect(marked(d133)).toEqual(["ESC ]133;D;17 BEL"])
    const d633 = shell("extensions.osc633-d", "OSC 633 ; D ST", ["7999;D;17", "133;D;17", "633;D;17"])
    expect(marked(d633)).toEqual(["ESC ]633;D;17 BEL"])
    expect(d133.received?.words).toBe("Both commands are recorded as finished, with exit codes 17 and 23")
  })

  it("lists none of the test's own titles, and calls the made-up command unknown", () => {
    const { steps } = shell("extensions.osc133-d", "OSC 133 ; D ST", ["7999;D;17", "133;D;17"])
    expect(steps.map((step) => step.code).join()).not.toMatch(/\]2;/)
    expect(steps.find((step) => step.code.includes("]7999;"))?.words).toBe("Send an unknown command, to compare")
  })

  // tmux's older run has the same stored condition, but one command and one exit code.
  it("says two commands only where the run sent two", () => {
    const old = shell("extensions.osc133-d", "OSC 133 ; D ST", ["133;Z", "133;D;17"])
    expect(old.received?.words).not.toMatch(/Both|23/)
  })
})

/** The box with Expected and Actual finds its step by the step's words, so a step can't be renamed alone. */
describe("the result box finds its step", () => {
  it.each([
    ["extensions.kitty-graphics.animation", ["\x1b_Ga=a,i=7,r=1,z=250\x1b\\", "\x1b_Ga=a,i=7,s=3,v=1\x1b\\"], 1],
    ["scrollback.decstbm-reset", ["\x1b[r", "\x1bM"], 1],
  ] as const)("%s", (featureId, writes, at) => {
    const { steps } = card(featureId, "supported", writes, { declaredSequence: "" })
    const shown = steps.filter((step) => step.code).map((step) => step.words)
    expect(steps[effectStepIndex(featureId, steps, judgedStepIndex(steps))]?.words).toBe(shown[at])
  })

  // Piece 95/99 (#34529): Warp's own debug log decides OSC 5522 as unhandled; the card uses BUILD's debug-log wording
  // rather than misreading the sibling DECRPM mode 2026 reply as "mode 5522 is off".
  it("says Warp's debug log lists OSC 5522 as unhandled when Warp's debug log decides the row", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc5522-clipboard",
      featureName: "OSC 5522 Clipboard",
      shortSubjectName: "Warp",
      subjectKind: "term",
      assertionType: "buffer_state",
      reason: "Warp's own debug log (RUST_LOG=warp_terminal::model::ansi=debug) lists the command as unhandled.",
      exchange: {
        status: "unsupported",
        evidence: [
          "Read Warp's own debug log, which we switched on for this run.",
          "It lists ESC ]5522;type=read;Lg== BEL as unhandled, just like a made-up command; it does handle the mark that starts a prompt.",
        ],
        events: [
          { kind: "query", sequence: "\x1b[?5522$p\x1b[c", raw: "\x1b[?62c" },
          { kind: "query", sequence: "\x1b[?2026$p\x1b[c", raw: "\x1b[?2026;2$y\x1b[?62c", match: ["\x1b[?2026;2$y"] },
        ],
        assertions: [
          {
            kind: "negative",
            expected: "Warp's own log does not list the command as unknown",
            observed: '{"source":"Warp","commands":[{"body":"5522;type=read;Lg==","bel":"FAIL","st":"FAIL"}]}',
          },
        ],
      },
    } as never)
    expect(model.expected?.words).toBe("Warp knows the command")
    expect(model.received?.words).toBe("Warp’s own debug log lists the command as unhandled")
    expect(model.verdict).toEqual({ tone: "no", text: "Warp’s own debug log lists the command as unhandled." })
    expect(model.steps[0]?.words).toBe("Read the clipboard (OSC 5522)")
  })

  // Piece 97 (#34529): Warp dual-screen 1002/1003 No cards say what works (second screen only), and Warp 133 A/B/P
  // reviewed Untestable cards show the plain shell-prompt sentence.
  it.each([
    [
      "input.button-event-mouse",
      "Button-event mouse (1002)",
      "Warp reports button-held drags on both the normal screen and the second screen",
      "Dragging the mouse is reported on the normal screen and on the second screen",
      "Warp reports drags only while a program uses the second screen",
    ],
    [
      "modes.mouse-all",
      "All-motion mouse (1003)",
      "Warp reports buttonless mouse moves on both the normal screen and the second screen",
      "Every mouse move is reported on the normal screen and on the second screen",
      "Warp reports mouse moves only while a program uses the second screen",
    ],
  ] as const)("says Warp reports moves only on the second screen for %s", (featureId, featureName, check, expected, actual) => {
    const model = buildCardModel({
      status: "unsupported",
      featureId,
      featureName,
      shortSubjectName: "Warp",
      subjectKind: "term",
      assertionType: "input_bytes",
      reason: "Warp reports these moves only while a program uses the second screen.",
      exchange: {
        status: "unsupported",
        evidence: [],
        events: [],
        assertions: [{ kind: "negative", expected: check, observed: "{}" }],
      },
    } as never)
    expect(model.expected?.words).toBe(expected)
    expect(model.received?.words).toBe(actual)
    expect(model.verdict).toEqual({
      tone: "no",
      text: `${actual}.`,
    })
  })

  it("shows the reviewed shell-prompt sentence for Warp 133 A/B/P Untestable cards", async () => {
    const { classifyUntestableCause } = await import("../docs/data/run-trace.ts")
    const { appSemanticDeclarations } = await import("../packages/terminfo.dev/src/app-semantic-state.ts")
    const decls = appSemanticDeclarations({
      kind: "term",
      id: "warp",
      version: "v0.2026.12.09.08.19.stable_01",
      os: "macos",
    })
    for (const featureId of ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-p"] as const) {
      const cause = classifyUntestableCause(featureId, "term", decls[featureId])
      expect(cause, featureId).toBe("warp-prompt-mark-shell-only")
      const model = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        shortSubjectName: "Warp",
        subjectKind: "term",
        untestableCause: cause,
      } as never)
      expect(model.closing, featureId).toBe(
        "Warp reads this mark only in the shell's own prompt, not from a running program. We read this in Warp's newest public source code, which may not match this version exactly.",
      )
    }
  })
})
