// @failure Piece 128 card and cause fixes regress: Warp OSC 176/3008/666 or OSC 104, conhost OSC 112,
//   libvterm 1007/decsace, ghostty-native decsace, vterm OSC 9;4 or kitty-graphics.display, vt100/vt220
//   decsace or kitty-graphics.display, Kitty keypad, or iTerm2 notifications show false reasons (#34529 Piece 128).
// @level l1
// @consumer docs/data/run-trace.ts, docs/.vitepress/theme/card-explain.ts, docs/data/off-by-default.ts,
//   docs/data/run-sentences.ts
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { kittyTransmitSettingForDisplay } from "../docs/data/off-by-default.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"

function untestableCard(opts: {
  featureId: string
  subjectKind: "term" | "lib"
  shortSubjectName: string
  rawReason: string
  rawReply?: string
}) {
  const cause = classifyUntestableCause(opts.featureId, opts.subjectKind, opts.rawReason, opts.rawReply)
  // Published api/v3/data.json strips internal probe reasons (`publicResults`), leaving `reason` populated
  // only for manual review overrides while the trace supplies `untestableCause`.
  const card = buildCardModel({
    status: "untestable",
    featureId: opts.featureId,
    featureName: opts.featureId,
    subjectKind: opts.subjectKind,
    shortSubjectName: opts.shortSubjectName,
    untestableCause: cause,
  } as never)
  return { cause, card }
}

describe("Piece 128 false-reason card fixes (B2, B4–B13)", () => {
  it("B2: stored Warp OSC 176/3008/666 runs name the missing parser debug log instead of claiming no readback exists", () => {
    for (const featureId of [
      "extensions.osc176-app-id",
      "extensions.osc3008-context",
      "extensions.osc666-termprop",
    ] as const) {
      const { cause, card } = untestableCard({
        featureId,
        subjectKind: "term",
        shortSubjectName: "Warp",
        rawReason:
          "Untestable (no way): Warp v0.2026.12.09.08.19.stable_01 on macOS offers no way to read back this state. It gives no reply, changes nothing on screen, writes no default parser log, and its launch config is write-only.",
      })
      expect(cause, featureId).toBe("warp-parser-log-not-enabled")
      expect(card.closing, featureId).toBe(
        "This run didn’t record Warp’s own log, which can show whether Warp handles this command.",
      )
    }
  })

  it("B4: stored Warp OSC 104 third-colour recording says the color DID change, never that it couldn’t change", () => {
    const rawReason = "This terminal doesn't let programs change this color, so there is nothing to reset."
    const warpRawReply = JSON.stringify({
      evidence: {
        response: JSON.stringify({
          setup: {
            observation: {
              outcome: "unsupported",
              note: "extensions.osc104: while the ink colour differs: after #123456, expected #c1e3fe, seed #585858. the target paints a third colour, matching neither the seed nor the expected frame",
            },
          },
        }),
      },
    })
    const { cause, card } = untestableCard({
      featureId: "extensions.osc104-reset-palette",
      subjectKind: "term",
      shortSubjectName: "Warp",
      rawReason,
      rawReply: warpRawReply,
    })
    expect(cause).toBe("color-changed-third-frame")
    expect(card.closing).toBe(
      "The color changed, but not to the shade we expected, so our test stopped before it checked the reset.",
    )

    // Genuine NO_COLOUR_TO_RESET without third-colour note maps to prereq-color-setup-absent on apps,
    // while mux rows keep their mux-specific causes (Screen -> mux-screen-color-setup-blocked, other mux -> mux-or-outer-no-change).
    expect(classifyUntestableCause("extensions.osc104-reset-palette", "term", rawReason, "{}")).toBe(
      "prereq-color-setup-absent",
    )
    expect(
      classifyUntestableCause(
        "extensions.osc104-reset-palette",
        "mux",
        `${rawReason}; unchanged effect could have stopped at screen or its outer terminal kitty`,
      ),
    ).toBe("mux-screen-color-setup-blocked")
    expect(
      classifyUntestableCause(
        "extensions.osc104-reset-palette",
        "mux",
        `${rawReason}; unchanged effect could have stopped at tmux or its outer terminal kitty`,
      ),
    ).toBe("mux-or-outer-no-change")
  })

  it("B5: stored conhost OSC 112 recording with baseline #123456 explains the prior-test collision, never claiming color couldn’t change", () => {
    const rawReason = "This terminal doesn't let programs change this color, so there is nothing to reset."
    const conhostRawReply = JSON.stringify({
      evidence: {
        response: JSON.stringify({
          frames: [
            {
              label: "extensions.osc112-reset-cursor: shown second",
              rendering: { background: "#123456", inkColour: "#123456", inkCount: 0, contrast: 0 },
            },
            {
              label: "extensions.osc112-reset-cursor: colour set",
              rendering: { background: "#123456", inkColour: "#123456", inkCount: 0, contrast: 0 },
            },
          ],
        }),
      },
    })
    const { cause, card } = untestableCard({
      featureId: "extensions.osc112-reset-cursor",
      subjectKind: "term",
      shortSubjectName: "Windows Console",
      rawReason,
      rawReply: conhostRawReply,
    })
    expect(cause).toBe("cursor-already-test-color")
    expect(card.closing).toBe(
      "The cursor still had our test color from an earlier test, so setting it again couldn’t show a change.",
    )

    // Negative guard: a baseline with a different color stays prereq-color-setup-absent.
    const normalBaseline = JSON.stringify({
      evidence: {
        response: JSON.stringify({
          frames: [
            {
              label: "extensions.osc112-reset-cursor: shown second",
              rendering: { background: "#cccccc", inkColour: "#cccccc", inkCount: 0, contrast: 0 },
            },
          ],
        }),
      },
    })
    expect(classifyUntestableCause("extensions.osc112-reset-cursor", "term", rawReason, normalBaseline)).toBe(
      "prereq-color-setup-absent",
    )
  })

  it("B6: stored libvterm modes.alt-scroll-1007 names alternate-screen-off instead of lib-no-readback", () => {
    const { cause, card } = untestableCard({
      featureId: "modes.alt-scroll-1007",
      subjectKind: "lib",
      shortSubjectName: "libvterm",
      rawReason: "Untestable (no setup): libvterm ships with its alternate screen off, and mode 1007 runs only there.",
    })
    expect(cause).toBe("lib-alt-screen-off")
    expect(card.closing).toContain("alternate screen off")
    expect(card.closing).not.toContain("has no function")
  })

  it("B7 & B9: stored ghostty-native, libvterm, vt100, and vt220 editing.decsace map to prereq-deccara-absent", () => {
    const storedReasons = [
      [
        "Ghostty",
        "Untestable (no way): libghostty-vt 1.1.0 dispatches no CSI 2 * x handler and exposes no character-attribute extent to read.",
      ],
      [
        "libvterm",
        "libvterm 0.3.3 drops CSI with intermediate # or * in on_csi before its public fallback, and has no other hook.",
      ],
      ["vt100", "vt100 exposes no DECSACE extent state or effect reader through its public Screen API."],
      ["vt220", "vt220 exposes no DECSACE extent state or effect reader through its public Screen API."],
    ] as const
    for (const [shortSubjectName, rawReason] of storedReasons) {
      const { cause, card } = untestableCard({
        featureId: "editing.decsace",
        subjectKind: "lib",
        shortSubjectName,
        rawReason,
      })
      expect(cause, shortSubjectName).toBe("prereq-deccara-absent")
      expect(card.closing, shortSubjectName).toBe("DECSACE changes how DECCARA works, and DECCARA doesn’t work here.")
    }
  })

  it("B8: stored vterm extensions.osc9-progress maps to lib-progress-as-notification and new red card renders via buildCardModel", () => {
    const { cause, card } = untestableCard({
      featureId: "extensions.osc9-progress",
      subjectKind: "lib",
      shortSubjectName: "vterm.js",
      rawReason:
        "vterm.js exposes getNotifications() and tapParser(), but no public OSC 9;4 progress state, getter or unhandled-sequence report",
    })
    expect(cause).toBe("lib-progress-as-notification")
    expect(card.closing).toContain("plain notification")

    const parserState = {
      before: [],
      afterControl: ["terminfo-progress-control"],
      afterSet: ["terminfo-progress-control", "4;1;50"],
      afterClear: ["terminfo-progress-control", "4;1;50", "4;0"],
    }
    const redCard = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc9-progress",
      featureName: "Progress bar (OSC 9;4)",
      shortSubjectName: "vterm.js",
      subjectKind: "lib",
      assertionType: "buffer_state",
      parserState,
      exchange: {
        writes: ["\x1b]9;terminfo-progress-control\x07", "\x1b]9;4;1;50\x07", "\x1b]9;4;0\x07"],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 9;4 updates progress state instead of appending plain notifications",
            observed: JSON.stringify(parserState),
          },
        ],
      },
    } as never)
    expect(redCard.expected?.words).toBe("The progress is recorded")
    expect(redCard.received?.words).toBe("The library stores OSC 9;4 as a plain notification instead of a progress bar")
  })

  it("B10: stored vt100 & vt220 extensions.kitty-graphics.display map to prereq-kitty-transmit-absent", () => {
    for (const [name, rawReason] of [
      [
        "vt100",
        "vt100.js exposes createVt100Screen and is a strict DEC VT100 (1978) implementation, with no Kitty graphics reply writer",
      ],
      [
        "vt220",
        "vt220.js exposes createVt220Screen and declares sixel/Kitty graphics deliberately absent, with no Kitty graphics reply writer",
      ],
    ] as const) {
      const { cause, card } = untestableCard({
        featureId: "extensions.kitty-graphics.display",
        subjectKind: "lib",
        shortSubjectName: name,
        rawReason,
      })
      expect(cause, name).toBe("prereq-kitty-transmit-absent")
      expect(card.closing, name).toBe(
        "The library didn’t confirm our test image, so we couldn’t test showing or animating it.",
      )
    }
  })

  it("B11: kittyTransmitSettingForDisplay omits vterm.js (appMust) while keeping WezTerm (lib)", () => {
    expect(
      kittyTransmitSettingForDisplay({
        page: "vterm",
        subjectKind: "lib",
        featureId: "extensions.kitty-graphics.display",
        status: "untestable",
        version: "0.17.1",
        os: "linux",
      }),
    ).toBeUndefined()
    expect(
      kittyTransmitSettingForDisplay({
        page: "wezterm",
        subjectKind: "lib",
        featureId: "extensions.kitty-graphics.display",
        status: "untestable",
        version: "0.1.0-fork.5",
        os: "linux",
      }),
    ).toBe("enable_kitty_graphics() = true")
  })

  it("B12: Kitty modes.application-keypad says empty stubs and never claims 'leaves it to the app'", () => {
    for (const rawReason of [
      "Untestable (no way): Kitty 0.51.1 handles DECKPAM/DECKPNM only in the GUI; its public Screen has no keypad-state reader, and encode_key_for_tty has no keypad input.",
      "Untestable (no way): Kitty 0.51.1 Screen defines empty stubs for DECKPAM/DECKPNM with no callback or keypad-state reader, and encode_key_for_tty has no keypad input.",
    ]) {
      const { cause, card } = untestableCard({
        featureId: "modes.application-keypad",
        subjectKind: "lib",
        shortSubjectName: "Kitty",
        rawReason,
      })
      expect(cause).toBe("lib-empty-keypad")
      expect(card.closing).toBe(
        "The library ignores the keypad commands, and our test setup can’t send it a keypad key.",
      )
    }
  })

  it("B13: iTerm2 extensions.notifications names BOTH default-off profile notifications and macOS Allow, without touching Terminal.app or Warp", () => {
    const storedIterm = untestableCard({
      featureId: "extensions.notifications",
      subjectKind: "term",
      shortSubjectName: "iTerm2",
      rawReason:
        "Untestable (no setup): macOS asks the person before an app may show notifications. Our test never presses Allow, so it can't see whether this command would show one.",
    })
    expect(storedIterm.cause).toBe("macos-asks-first")
    expect(storedIterm.card.closing).toContain("notifications turned off in its default profile")
    expect(storedIterm.card.closing).toContain("macOS also asks")

    const newIterm = untestableCard({
      featureId: "extensions.notifications",
      subjectKind: "term",
      shortSubjectName: "iTerm2",
      rawReason:
        "Untestable (no setup): iTerm2 ships with profile notifications turned off by default, and macOS also asks the person before an app may show notifications. Our test uses default settings and never presses Allow.",
    })
    expect(newIterm.cause).toBe("iterm2-notifications-off-and-macos")
    expect(newIterm.card.closing).toBe(storedIterm.card.closing)

    for (const other of ["Terminal.app", "Warp"] as const) {
      const res = untestableCard({
        featureId: "extensions.notifications",
        subjectKind: "term",
        shortSubjectName: other,
        rawReason:
          "Untestable (no setup): macOS asks the person before an app may show notifications. Our test never presses Allow, so it can't see whether this command would show one.",
      })
      expect(res.cause, other).toBe("macos-asks-first")
      expect(res.card.closing, other).toBe(
        "macOS asks the person before an app may show notifications. Our test never presses Allow, so it can’t see whether one would arrive.",
      )
    }
  })
})
