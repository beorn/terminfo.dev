import { describe, expect, it } from "vitest"
import { buildCardModel, csiUNamesItsCommand } from "../docs/.vitepress/theme/card-explain.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"
import { NOT_TESTED } from "../docs/data/not-tested.ts"
import { meansOf } from "../docs/data/supported-means.ts"

describe("Piece 121 point 1: cards never claim something the test didn't see", () => {
  it("#2: skips 'Compared pictures...' method description in evidence[0] and shows evidence[1] outcome (conhost OSC 110)", () => {
    const card = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc110-reset-fg",
      featureName: "Reset foreground color (OSC 110)",
      shortSubjectName: "Windows Console Host",
      subjectKind: "term",
      assertionType: "screenshot",
      declaredSequence: "ESC ] 110 BEL",
      expectedSentence: "",
      traceEvidence: [
        "Compared pictures of the same cells before the color was set, with it set, and after the reset.",
        "The new color was still there after the reset.",
      ],
      exchange: {
        events: [{ kind: "write", sequence: "\x1b]110\x07" }],
        assertions: [{ kind: "negative", expected: "OSC 110 restores the original foreground color" }],
        evidence: [
          "Compared pictures of the same cells before the color was set, with it set, and after the reset.",
          "The new color was still there after the reset.",
        ],
      },
      hasPicture: true,
    } as never)
    expect(card.received?.words).not.toContain("Compared pictures")
    expect(card.received?.words).toContain("new color was still there")
  })

  it("#3: never appends 'Nothing changed' from the made-up control on a Supported card (Alacritty/tmux OSC 112)", () => {
    const card = buildCardModel({
      status: "supported",
      featureId: "extensions.osc112-reset-cursor",
      featureName: "Reset cursor color (OSC 112)",
      shortSubjectName: "Alacritty",
      subjectKind: "term",
      assertionType: "screenshot",
      declaredSequence: "ESC ] 112 BEL",
      expectedSentence: "",
      traceEvidence: [
        "Compared the cursor cell before changing its color, after a made-up command, after setting it with OSC 12, and after resetting it with OSC 112.",
        "OSC 12 changed the cursor cell, OSC 112 restored the original picture, and the made-up command changed nothing.",
      ],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]7110;rgb:12/34/56\x07" },
          { kind: "write", sequence: "\x1b]12;rgb:12/34/56\x07" },
          { kind: "write", sequence: "\x1b]112\x07" },
        ],
        assertions: [{ kind: "positive", expected: "OSC 112 restores the original cursor color" }],
        evidence: [
          "Compared the cursor cell before changing its color, after a made-up command, after setting it with OSC 12, and after resetting it with OSC 112.",
          "OSC 12 changed the cursor cell, OSC 112 restored the original picture, and the made-up command changed nothing.",
        ],
      },
      hasPicture: true,
    } as never)
    expect(card.received?.words).toBe("The original color is back")
    expect(card.received?.value).not.toBe("Nothing changed")
  })

  it("#4 & #13: tmux single OSC 133;C says 'The command' (not 'Both commands'), and semantic-prompts without 133;B omits 'typing'", () => {
    const singleC = buildCardModel({
      status: "supported",
      featureId: "extensions.osc133-c",
      featureName: "OSC 133;C command executed",
      shortSubjectName: "tmux",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 133 ; C BEL",
      expectedSentence: "",
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]133;Z\x07" },
          { kind: "write", sequence: "\x1b]133;A\x07" },
          { kind: "write", sequence: "\x1b]133;C\x07" },
        ],
        assertions: [{ kind: "positive", expected: "App stores this row's semantic state" }],
      },
    } as never)
    expect(singleC.expected?.words).toBe("The command is recorded as running")
    expect(singleC.received?.words).toBe("The command is recorded as running")

    const noB = buildCardModel({
      status: "supported",
      featureId: "extensions.semantic-prompts",
      featureName: "Semantic prompts (OSC 133)",
      shortSubjectName: "tmux",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 133 ; A BEL",
      expectedSentence: "",
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]133;Z\x07" },
          { kind: "write", sequence: "\x1b]133;A\x07" },
          { kind: "write", sequence: "\x1b]133;C\x07" },
          { kind: "write", sequence: "\x1b]133;D;0\x07" },
          { kind: "write", sequence: "\x1b]133;A\x07" },
          { kind: "write", sequence: "\x1b]133;C\x07" },
          { kind: "write", sequence: "\x1b]133;D;17\x07" },
        ],
        assertions: [{ kind: "positive", expected: "App stores this row's semantic state" }],
      },
    } as never)
    expect(noB.expected?.words).toBe("Both rounds are recorded: at the prompt, running, finished")
    expect(noB.received?.words).not.toContain("typing")
  })

  it("#6: when a run has no recorded sent commands, never print the doc syntax template ('start=id') as if it were sent", () => {
    const card = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc3008-context",
      featureName: "Systemd context (OSC 3008)",
      shortSubjectName: "Windows Console Host",
      subjectKind: "term",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 3008 ; start=id ST / ESC ] 3008 ; end=id ST",
      expectedSentence: "",
      exchange: {
        events: [],
        assertions: [{ kind: "negative", expected: "App reported this exact command as unhandled" }],
      },
    } as never)
    expect(card.steps[0]?.code).toBe("")
    expect(card.steps[0]?.codeMuted).toBe("not recorded")
    expect(card.steps[0]?.note).toBe("This run didn’t record the exact bytes")
    expect(JSON.stringify(card.steps)).not.toContain("start=id")
  })

  it("#7: library OSC 5 card asks for the special color instead of claiming bold text kept its default color", () => {
    const card = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc5-special-color",
      featureName: "Special color (OSC 5)",
      shortSubjectName: "libghostty-vt",
      subjectKind: "lib",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 5 ; 0 ; color BEL",
      expectedSentence: "",
      parserState: { before: { special: 0 }, after: { special: 2 }, reply: "" },
      exchange: {
        writes: ["\x1b]4;0;?\x07", "\x1b]5;0;rgb:12/34/56\x07", "\x1b]5;0;?\x07"],
        assertions: [{ kind: "negative", expected: "OSC 5 sets and answers a special colour" }],
      },
    } as never)
    expect(card.expected?.words).toBe("The library answers with the special color for bold text")
    expect(card.received?.words).toBe("The library doesn’t answer")
    expect(card.received?.words).not.toContain("bold text kept")
  })

  it("#11: Warp semantic-prompts log-only card names only unhandled C and D, never 'The prompt is marked'", () => {
    const card = buildCardModel({
      status: "unsupported",
      featureId: "extensions.semantic-prompts",
      featureName: "Semantic prompts (OSC 133)",
      shortSubjectName: "Warp",
      subjectKind: "term",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 133 ; A BEL",
      expectedSentence: "",
      traceEvidence: [
        "Read Warp's own debug log, which we switched on for this run.",
        "It lists ESC ]133;C BEL and ESC ]133;D;0 BEL as unhandled, just like a made-up command; it does handle the mark that starts a prompt.",
      ],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]133;C\x07" },
          { kind: "write", sequence: "\x1b]133;D;0\x07" },
        ],
        assertions: [{ kind: "negative", expected: "Warp's own log does not list the command as unknown" }],
        evidence: [
          "Read Warp's own debug log, which we switched on for this run.",
          "It lists ESC ]133;C BEL and ESC ]133;D;0 BEL as unhandled, just like a made-up command; it does handle the mark that starts a prompt.",
        ],
      },
    } as never)
    expect(card.received?.words).not.toContain("The prompt is marked")
    expect(card.received?.words).toBe("The terminal doesn’t handle the output and command-end marks (OSC 133;C and 133;D)")
  })

  it("#14 & #15: WezTerm lib csi-u reports xterm's older form when observed has 'report' without 'command', and green cards sending ESC [ >1 u include 'after Kitty’s command'", () => {
    const wez = buildCardModel({
      status: "unsupported",
      featureId: "input.csi-u",
      featureName: "CSI u Key Encoding",
      shortSubjectName: "WezTerm",
      subjectKind: "lib",
      assertionType: "input_bytes",
      declaredSequence: "ESC [ > 1 u",
      expectedSentence: "",
      exchange: {
        writes: ["\x1b[>1u", "\x1b[>4;1f", "\x1b[>4;2m"],
        assertions: [
          {
            kind: "negative",
            expected: "The library encodes Ctrl+I as CSI 105;5u",
            observed: JSON.stringify({ key: "ctrl+i", control: "a", kittyReport: "\t", report: "\x1b[27;5;105~" }),
          },
        ],
      },
    } as never)
    expect(wez.received?.words).toBe("Ctrl+I arrives in xterm’s older form, not as CSI u")

    const withKittyStep = csiUNamesItsCommand(
      {
        measured: true,
        steps: [
          { num: 1, code: "ESC [ >1 u", words: "Turn on Kitty keyboard flags" },
          { num: 2, code: "", words: "Key Ctrl+I, injected by the OS", result: "pass" },
        ],
        readouts: [],
        closing: "Ctrl+I sends its own code.",
        truncated: false,
        verdict: { tone: "ok", text: "Ctrl+I sends its own code." },
        expected: { words: "Ctrl+I sends its own code" },
        received: { words: "Ctrl+I sends its own code", code: "ESC [ 105;5 u" },
      },
      "input.csi-u",
      undefined,
    )
    expect(withKittyStep.expected?.words).toBe("Ctrl+I sends its own code after Kitty’s command")
    expect(withKittyStep.received?.words).toBe("Ctrl+I sends its own code after Kitty’s command")
  })

  it("#16: library altscreen-1047 with seedShown: true says the library stayed on the first screen", () => {
    const card = buildCardModel({
      status: "unsupported",
      featureId: "modes.altscreen-1047",
      featureName: "Alt screen clear-on-exit (?1047)",
      shortSubjectName: "Alacritty",
      subjectKind: "lib",
      assertionType: "buffer_state",
      declaredSequence: "ESC [ ? 1047 h",
      expectedSentence: "",
      parserState: { seedA: "PRIMARY-A", seedB: "PRIMARY-B", blankA: false, blankB: false, seedShown: true },
      exchange: {
        writes: ["\x1b[2J", "\x1b[?1047h", "\x1b[?1047l"],
        assertions: [
          {
            kind: "negative",
            expected: "alternate screen blank on entry",
            observed: JSON.stringify({ seedA: "PRIMARY-A", seedB: "PRIMARY-B", blankA: false, blankB: false, seedShown: true }),
          },
        ],
      },
    } as never)
    expect(card.received?.words).toBe("The library stayed on the first screen")
    expect(card.received?.words).not.toContain("isn’t empty at first")
  })

  it("#18: WezTerm lib mode 2026 Untestable card explains its multiplexer holds synchronized output, not 'no function'", () => {
    const rawReason =
      "X appeared in the grid before release. WezTerm’s multiplexer holds the output before it reaches this library."
    const cause = classifyUntestableCause("modes.synchronized-output", "lib", rawReason)
    expect(cause).toBe("lib-mux-holds-output")
    const card = buildCardModel({
      status: "untestable",
      featureId: "modes.synchronized-output",
      featureName: "Synchronized output (DECSET 2026)",
      shortSubjectName: "WezTerm",
      subjectKind: "lib",
      declaredSequence: "ESC [ ? 2026 h",
      expectedSentence: "",
      untestableCause: cause,
    } as never)
    expect(card.closing).toBe(
      "The library leaves this to WezTerm, which holds the output back before it reaches the library.",
    )
  })
})

describe("Piece 121 point 2: Supported means and Not tested (#1, #10, #19)", () => {
  it("keeps OSC 0, semantic-prompts, and scrollback.total-lines accurate", () => {
    expect(NOT_TESTED["extensions.osc0-icon-title"]).toContain("macOS and Windows")
    expect(NOT_TESTED["extensions.semantic-prompts"]).toContain("in tmux")
    expect(NOT_TESTED["scrollback.total-lines"]).toBe("the total size of the history.")
    expect(meansOf("extensions.osc133-c", "mux")).toContain("The command is recorded as running")
    expect(meansOf("extensions.osc133-c", "app")).not.toContain("The command is recorded as running")
    expect(meansOf("extensions.semantic-prompts", "mux")).toContain(
      "Both rounds are recorded: at the prompt, running, finished",
    )
    expect(meansOf("extensions.semantic-prompts", "app")).not.toContain(
      "Both rounds are recorded: at the prompt, running, finished",
    )
  })
})

describe("Piece 121 point 4c: iTerm2 OSC 52 read and other lost Untestable reasons", () => {
  it("classifies iTerm2 clipboard-read prompt as clipboard-read-asks-user and shows its own reason on the card", () => {
    const rawReason =
      "Untestable (no setup): iTerm2 asks before a program may read the clipboard. Allowing it for good needs an administrator’s password, so our test can’t get past the question."
    const cause = classifyUntestableCause("extensions.osc52-read", "term", rawReason)
    expect(cause).toBe("clipboard-read-asks-user")
    const card = buildCardModel({
      status: "untestable",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      shortSubjectName: "iTerm2",
      subjectKind: "term",
      assertionType: "clipboard",
      declaredSequence: "ESC ] 52 ; c ; ? BEL",
      expectedSentence: "",
      untestableCause: cause,
    } as never)
    expect(card.closing).toBe(
      "iTerm2 asks before a program may read the clipboard, and our test can’t answer that question for the user.",
    )
  })

  it("preserves DECCARA unchanged-with-both-extents and no-sound-output instead of collapsing to no-readback-surface", () => {
    expect(
      classifyUntestableCause(
        "editing.decsace",
        "term",
        "Untestable (no setup): DECCARA left the text unchanged with both extents. SGR 7 inverted the same cells, so there was no attribute change for DECSACE to control.",
      ),
    ).toBe("prereq-deccara-absent")
    expect(
      classifyUntestableCause(
        "extensions.osc440-audio",
        "term",
        "Untestable (no setup): this machine has no sound output.",
      ),
    ).toBe("no-sound-output")
  })
})

describe("Piece 121 point 4d: Not tested wording for progress bar and color push/pop", () => {
  it("uses the decided wording for OSC 9;4 and xtpushcolors/xtpopcolors", () => {
    expect(NOT_TESTED["extensions.osc9-progress"]).toBe(
      "the states error and paused, and in apps progress without a percentage.",
    )
    expect(NOT_TESTED["modes.xtpushcolors"]).toBe(
      "colors other than number 1, in GNU Screen other than the background.",
    )
    expect(NOT_TESTED["modes.xtpopcolors"]).toBe(
      "colors other than number 1, in GNU Screen other than the background.",
    )
  })
})
