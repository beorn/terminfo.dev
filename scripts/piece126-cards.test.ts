// @failure Piece 126 card/page disclosures regress: query-only color resets claim "The original color is back",
//   application-keypad library cards hide who sends keys, WezTerm reverse-video hides ESC [ ?5;0 $ y,
//   kitty-graphics.display counts aren't derived from data, content/features.json mouse texts contradict the table,
//   or wrong stored sides.lib.yes strings return (#34529 Piece 126).
// @level l1
// @consumer card-explain.ts, card-sentences.ts, run-sentences.ts, run-trace.ts, app-supplies.ts, not-tested.ts,
//   supported-means.json, content/features.json
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { appSuppliesNote } from "../docs/data/app-supplies.ts"
import { SENTENCE_ROWS } from "../docs/data/card-sentences.ts"
import { featureNotTested, NOT_TESTED } from "../docs/data/not-tested.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"
import { meansOf } from "../docs/data/supported-means.ts"

describe("Piece 126 untestable causes and app-supplies notes (Items 1, 2, 3, 5)", () => {
  it("classifies every new Piece 126 library Untestable reason to a specific cause with honest plain words", () => {
    const cases = [
      [
        "modes.decsclm",
        "Untestable: smooth scrolling is drawn by the app; a headless library only stores the setting, so no scroll timing can be measured.",
        "lib-app-draws-scrolling",
        /app draws the scrolling/i,
      ],
      [
        "modes.application-keypad",
        "Untestable: @xterm/headless sends no keys, and xterm.js's own key handling never uses application keypad mode.",
        "lib-unused-keypad",
        /never uses application keypad mode/i,
      ],
      [
        "extensions.osc99-kitty-notify",
        "Untestable: Kitty's app shows notifications; our adapter answers the capability question in its place and drops real notifications.",
        "lib-adapter-answers-notify",
        /^The app shows notifications, not the library\. Our test setup answered the question in its place\.$/,
      ],
      [
        "extensions.osc701-locale",
        "Untestable: vterm.js answers with a fixed internal value that no app can read, and setting it changes nothing.",
        "lib-private-echo-value",
        /no app can read/i,
      ],
    ] as const
    for (const [featureId, rawReason, expectedCause, pattern] of cases) {
      expect(classifyUntestableCause(featureId, "lib", rawReason), featureId).toBe(expectedCause)
      const card = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        subjectKind: "lib",
        reason: rawReason,
        untestableCause: expectedCause,
      } as never)
      expect(card.verdict?.text, featureId).toMatch(pattern)
    }
  })

  it("Item 2b: marks state-only libraries with 'the app sends the keys' on modes.application-keypad", () => {
    for (const id of ["alacritty", "vterm", "vt100-rust", "vt100", "vt220"] as const) {
      expect(appSuppliesNote({ kind: "lib", id }, "modes.application-keypad", "supported"), id).toBe(
        "the app sends the keys",
      )
      expect(appSuppliesNote({ kind: "lib", id }, "modes.application-keypad", "unsupported"), id).toBeUndefined()
    }
    for (const id of ["ghostty-native", "libvterm", "xtermjs", "kitty", "wezterm"] as const) {
      expect(appSuppliesNote({ kind: "lib", id }, "modes.application-keypad", "supported"), id).toBeUndefined()
    }
  })
})

describe("Piece 126 Part B: sentences that match what the test actually saw (Items 7–12)", () => {
  it("Item 7: query-only color resets say 'It reports the original color again', while picture runs keep 'The original color is back'", () => {
    const resets = [
      ["extensions.osc104-reset-palette", "\x1b]104;0\x07", "\x1b]4;0;?\x07", "\x1b]4;0;rgb:0000/0000/0000\x07"],
      ["extensions.osc110-reset-fg", "\x1b]110\x07", "\x1b]10;?\x07", "\x1b]10;rgb:dddd/dddd/dddd\x07"],
      ["extensions.osc111-reset-bg", "\x1b]111\x07", "\x1b]11;?\x07", "\x1b]11;rgb:0000/0000/0000\x07"],
      ["extensions.osc112-reset-cursor", "\x1b]112\x07", "\x1b]12;?\x07", "\x1b]12;rgb:cccc/cccc/cccc\x07"],
      ["extensions.osc113-reset-pointer-fg", "\x1b]113\x07", "\x1b]13;?\x07", "\x1b]13;rgb:0000/0000/0000\x07"],
      ["extensions.osc114-reset-pointer-bg", "\x1b]114\x07", "\x1b]14;?\x07", "\x1b]14;rgb:ffff/ffff/ffff\x07"],
      ["extensions.osc117-reset-highlight-bg", "\x1b]117\x07", "\x1b]17;?\x07", "\x1b]17;rgb:ffff/fafa/cdcd\x07"],
      ["extensions.osc119-reset-highlight-fg", "\x1b]119\x07", "\x1b]19;?\x07", "\x1b]19;rgb:0000/0000/0000\x07"],
    ] as const
    for (const [featureId, write, query, reply] of resets) {
      const replyCard = buildCardModel({
        status: "supported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Terminal",
        subjectKind: "term",
        assertionType: "query_reply",
        exchange: {
          events: [
            { kind: "write", sequence: write },
            { kind: "query", sequence: query, match: [reply] },
          ],
          assertions: [{ kind: "positive", expected: "color restored" }],
        },
      } as never)
      expect(replyCard.expected?.words, featureId).toBe("It reports the original color again")
      expect(replyCard.received?.words, featureId).toBe("It reports the original color again")
      expect(replyCard.verdict?.text, featureId).toBe("It reports the original color again.")
      expect(meansOf(featureId, "app"), `${featureId} app supported-means`).toContain(
        "It reports the original color again",
      )
      expect(meansOf(featureId, "lib"), `${featureId} lib supported-means`).toContain(
        "It reports the original color again",
      )
    }

    const pictureCard = buildCardModel({
      status: "supported",
      featureId: "extensions.osc112-reset-cursor",
      featureName: "Reset cursor color (OSC 112)",
      shortSubjectName: "Alacritty",
      subjectKind: "term",
      assertionType: "screenshot",
      hasPicture: true,
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]12;rgb:12/34/56\x07" },
          { kind: "write", sequence: "\x1b]112\x07" },
        ],
        assertions: [{ kind: "positive", expected: "OSC 112 restores the original cursor color" }],
      },
    } as never)
    expect(pictureCard.expected?.words).toBe("The original color is back")
    expect(pictureCard.received?.words).toBe("The original color is back")
  })

  it("Item 7: query-only color stack runs say 'It reports the saved color again', while picture/state stacks keep 'The saved color is back'", () => {
    for (const featureId of ["extensions.osc30001-color-stack-push", "extensions.osc30101-color-stack-pop"] as const) {
      const card = buildCardModel({
        status: "supported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Kitty",
        subjectKind: "term",
        assertionType: "query_reply",
        exchange: {
          events: [
            { kind: "write", sequence: "\x1b]30001\x1b\\" },
            { kind: "write", sequence: "\x1b]30101\x1b\\" },
            { kind: "query", sequence: "\x1b]10;?\x1b\\", match: ["\x1b]10;rgb:dddd/dddd/dddd\x1b\\"] },
          ],
          assertions: [{ kind: "positive", expected: "saved foreground restored" }],
        },
      } as never)
      expect(card.expected?.words, featureId).toBe("It reports the saved color again")
      expect(card.received?.words, featureId).toBe("It reports the saved color again")
      expect(meansOf(featureId, "app"), featureId).toContain("It reports the saved color again")
      expect(meansOf(featureId, "lib"), featureId).toContain("It reports the saved color again")
    }

    const xtPushPicture = buildCardModel({
      status: "supported",
      featureId: "modes.xtpushcolors",
      featureName: "Push palette",
      shortSubjectName: "xterm",
      subjectKind: "term",
      assertionType: "screenshot",
      hasPicture: true,
      exchange: { events: [{ kind: "write", sequence: "\x1b[#P" }], assertions: [] },
    } as never)
    expect(xtPushPicture.expected?.words).toBe("The saved color is back")
  })

  it("Item 8: modes.application-keypad library cards say the library stores the setting and who sends the keys (and switch to key-code wording when encodeKey runs)", () => {
    const stateCard = buildCardModel({
      status: "supported",
      featureId: "modes.application-keypad",
      featureName: "Application keypad (DECKPAM)",
      shortSubjectName: "Alacritty",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState: { setMode: true, resetMode: false },
      exchange: {
        writes: ["\x1b=", "\x1b>"],
        assertions: [
          {
            kind: "positive",
            expected: "DECKPAM true then DECKPNM false",
            observed: JSON.stringify({ setMode: true, resetMode: false }),
          },
        ],
      },
    } as never)
    expect(stateCard.expected?.words).toBe("The library stores application keypad mode; the app sends the keys")
    expect(stateCard.received?.words).toBe("The library stores application keypad mode; the app sends the keys")
    expect(stateCard.received?.value).toBe("On after setting it, off after resetting it")
    expect(meansOf("modes.application-keypad", "lib")).toContain(
      "The library stores application keypad mode; the app sends the keys",
    )

    const encodedState = {
      key: "NumpadAdd",
      numericBefore: "+",
      application: "\x1bOk",
      numericAfter: "+",
      setMode: true,
      resetMode: false,
    }
    const encodedCard = buildCardModel({
      status: "supported",
      featureId: "modes.application-keypad",
      featureName: "Application keypad (DECKPAM)",
      shortSubjectName: "Ghostty",
      subjectKind: "lib",
      assertionType: "input_bytes",
      parserState: encodedState,
      exchange: {
        writes: ["\x1b=", "\x1b>"],
        assertions: [
          {
            kind: "positive",
            expected: "NumpadAdd yields + under DECKPNM, SS3 k or SS3 l under DECKPAM, and + after DECKPNM",
            observed: JSON.stringify(encodedState),
          },
        ],
      },
    } as never)
    expect(encodedCard.expected?.words).toBe("The + key sends the keypad code")
    expect(encodedCard.received?.words).toBe("The + key sends the keypad code")
    expect(encodedCard.received?.value).toBe("ESC O k")
    expect(meansOf("modes.application-keypad", "lib")).toContain("The + key sends the keypad code")
  })

  it("Item 9: WezTerm's library card for modes.reverse-video shows that it answered 'not recognized' to the mode question", () => {
    const weztermState = {
      prior: {
        setReply: "\x1b[?5;0$y\x1b[?65;4;6;18;22;52c",
        resetReply: "\x1b[?5;0$y\x1b[?65;4;6;18;22;52c",
        setMode: true,
        resetMode: false,
      },
      initial: false,
      set: true,
      reset: false,
      unknown: false,
      otherKey: "applicationCursor",
      otherBefore: false,
      otherSet: false,
      otherReset: false,
      otherUnknown: false,
    }
    const card = buildCardModel({
      status: "supported",
      featureId: "modes.reverse-video",
      featureName: "Reverse video (DECSCNM)",
      shortSubjectName: "WezTerm",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState: weztermState,
      traceEvidence: ["The library's state after the test is shown below."],
      exchange: {
        writes: [
          "\x1b[?5h",
          "\x1b[?5$p",
          "\x1b[?5l",
          "\x1b[?5$p",
          "\x1b[?5l",
          "\x1b[?5h",
          "\x1b[?5l",
          "\x1b[?9999h",
          "\x1b[?5l",
        ],
        assertions: [
          {
            kind: "positive",
            expected: "reverseVideo state measured; presentation unmeasured",
            observed: JSON.stringify(weztermState),
          },
        ],
      },
    } as never)
    expect(card.received?.value).toContain("not recognized")
    expect(card.received?.value).toContain("ESC [ ?5;0 $ y")

    const vt100Card = buildCardModel({
      status: "supported",
      featureId: "modes.reverse-video",
      featureName: "Reverse video (DECSCNM)",
      shortSubjectName: "vt100",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState: { ...weztermState, prior: { setReply: "", resetReply: "", setMode: true, resetMode: false } },
      traceEvidence: ["The library's state after the test is shown below."],
      exchange: { writes: ["\x1b[?5h", "\x1b[?5l"], assertions: [] },
    } as never)
    expect(vt100Card.received?.value ?? "").not.toContain("not recognized")
  })

  it("Item 10: extensions.kitty-graphics.display Not tested computes OK-only vs picture counts from data", () => {
    const nineOfTwelve = featureNotTested("extensions.kitty-graphics.display", [
      ...Array.from({ length: 9 }, () => "query_reply"),
      ...Array.from({ length: 3 }, () => "screenshot"),
    ])
    expect(nineOfTwelve).toContain("9 of the 12 Supported results")
    expect(nineOfTwelve).toContain("only the OK reply, not a picture")
    expect(nineOfTwelve).toContain(NOT_TESTED["extensions.kitty-graphics.display"]!)

    const twoOfSix = featureNotTested("extensions.kitty-graphics.display", [
      "query_reply",
      "query_reply",
      "screenshot",
      "screenshot",
      "screenshot",
      "screenshot",
    ])
    expect(twoOfSix).toContain("2 of the 6 Supported results")

    const allPictures = featureNotTested("extensions.kitty-graphics.display", ["screenshot", "screenshot"])
    expect(allPictures).toBe(NOT_TESTED["extensions.kitty-graphics.display"])

    const allReplies = featureNotTested("extensions.kitty-graphics.display", ["query_reply", "query_reply"])
    expect(allReplies).toContain("all 2 Supported results")
  })

  it("Item 11: content/features.json mouse texts do not contradict the table", () => {
    const features = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "content", "features.json"), "utf8"),
    ) as Record<string, { probe?: string }>
    for (const id of [
      "input.pixel-mouse",
      "input.urxvt-mouse",
      "input.x10-mouse",
      "input.button-event-mouse",
    ] as const) {
      const probe = features[id]?.probe ?? ""
      expect(probe, id).not.toContain("Alacritty")
      expect(probe, id).not.toContain("no encoder is Untestable")
      expect(probe, id).toMatch(/checked reply about the mode/i)
    }
  })

  it("Item 12: stored sides.lib.yes sentences for modes.reverse-video and modes.focus-tracking match library knowledge", () => {
    const reverse = SENTENCE_ROWS["modes.reverse-video"]
    const focus = SENTENCE_ROWS["modes.focus-tracking"]
    if (!reverse || !("sides" in reverse) || !focus || !("sides" in focus)) {
      throw new Error("Expected sides entries for modes.reverse-video and modes.focus-tracking")
    }
    expect(reverse.sides.lib?.yes).not.toBe("The colors were swapped.")
    expect(reverse.sides.lib?.yes).toBe("The terminal knows reverse video (mode 5).")
    expect(focus.sides.lib?.yes).not.toBe("Both focus reports arrived.")
    expect(focus.sides.lib?.yes).toBe("The terminal knows focus tracking (mode 1004).")
  })
})
