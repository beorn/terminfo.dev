// @failure Piece 127 (#34529) multiplexer cards regress:
//   - B1: stored Screen 5.0.3 color-reset/stack cards blame outer Kitty instead of Screen;
//   - B3: stored or measured Screen 5.0.3 OSC 0/1 cards hide that Screen turns an icon name into a new window title;
//   - C1/C2/C14/C15: new controlled Kitty-log cards fail evidence/sentence validation, Screen kitty-graphics children
//     fail to derive Unsupported from a buffer_state transmit No, or SET_TITLES_ON misses osc1/117/119.
// @level l1
// @consumer card-explain.ts, run-trace.ts, evidence-messages.ts, run-sentences.ts, derived-cells.ts, context-supplements.ts
import { describe, expect, it } from "vitest"
import { MUX_CONTROLLED_KITTY_LOG_ROWS } from "@terminfo/probe-defs"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { SET_TITLES_ON } from "../docs/data/context-supplements.ts"
import { applyDerived, DERIVED_ROWS } from "../docs/data/derived-cells.ts"
import { evidenceFacts, evidenceSentences, type StoredEvidence } from "../docs/data/evidence-messages.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"

describe("Piece 127 false-reason fixes (B1 & B3)", () => {
  it("B1: stored Screen 5.0.3 color reset/stack rows never blame outer Kitty", () => {
    const storedReason =
      "This terminal doesn't let programs change this color, so there is nothing to reset.; unchanged effect could have stopped at screen or its outer terminal kitty"
    const ids = [
      "extensions.osc104-reset-palette",
      "extensions.osc110-reset-fg",
      "extensions.osc112-reset-cursor",
      "extensions.osc30001-color-stack-push",
      "extensions.osc30101-color-stack-pop",
    ] as const
    for (const featureId of ids) {
      const cause = classifyUntestableCause(featureId, "mux", storedReason)
      expect(cause, featureId).toBe("mux-screen-color-setup-blocked")
      const card = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        subjectKind: "mux",
        reason: storedReason,
        untestableCause: cause,
      } as never)
      expect(card.verdict?.text, featureId).toContain("Screen")
      expect(card.verdict?.text, featureId).toContain("Kitty supports this command")
      expect(card.verdict?.text, featureId).not.toMatch(/either the multiplexer or its outer terminal/i)
    }
  })

  it("B3: stored Screen 5.0.3 OSC 0 and OSC 1 say Screen turns an icon name into a new window title; tmux stays mux-no-icon", () => {
    const screenReason =
      "Untestable (no way): a multiplexer has no icon name; the outer terminal's row applies. GNU Screen 5.0.3. Read the StringEnd OSC dispatch in ansi.c:1228-1311 in screen-5.0.3.tar.gz (SHA256 941c98ff): OSC 1 is in the title/colour list at ansi.c:1272. That title is not an icon name."
    for (const featureId of ["extensions.osc0-icon-title", "extensions.osc1-icon"] as const) {
      const cause = classifyUntestableCause(featureId, "mux", screenReason)
      expect(cause, featureId).toBe("mux-screen-icon-sets-title")
      const card = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        subjectKind: "mux",
        reason: screenReason,
        untestableCause: cause,
      } as never)
      expect(card.verdict?.text, featureId).toContain("turns an icon name into a new window title")
    }

    const tmuxReason =
      "Untestable (no way): a multiplexer has no icon name; the outer terminal's row applies. tmux 3.8a."
    expect(classifyUntestableCause("extensions.osc1-icon", "mux", tmuxReason)).toBe("mux-no-icon")
  })

  it("B3 measured: Screen OSC 1 outer-title No says the multiplexer turns an icon name into a new window title", () => {
    const nonce = "0123456789abcdef01234567"
    const writes = [
      `\x1b]2;tdv-first-${nonce}\x1b\\`,
      `\x1b]7654;tdv-made-${nonce}\x07`,
      `\x1b]1;tdv-second-${nonce}\x07`,
      `\x1b[1;1H\x1b[2K\x1b[38;5;200mtdv-title-${nonce}\x1b[0m`,
      `\x1b]2;tdv-last-${nonce}\x1b\\`,
    ]
    const callback = {
      readFrom: "the outer terminal's log",
      outerCommands: {
        status: "measured",
        passedOn: "title",
        findings: { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: true },
      },
    }
    const stored = {
      runId: "r".repeat(32),
      featureId: "extensions.osc1-icon",
      subjectKind: "mux",
      subjectId: "screen",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      frameKinds: [],
      writes,
      queries: [],
      exchangeExtra: {},
      assertions: [
        {
          kind: "negative",
          expected: "OSC 1 reaches the outer terminal as the icon name and leaves the window title alone",
          observed: JSON.stringify(callback),
        },
      ],
      callback,
    } as unknown as StoredEvidence
    const ev = evidenceSentences("extensions.osc1-icon", evidenceFacts(stored))
    expect(ev[1]).toBe("The name we sent arrived as the window title, not as the icon name.")
    const events = writes.map((sequence) => ({ kind: "write" as const, sequence }))
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc1-icon",
      featureName: "OSC 1",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 1 ; Pt BEL",
      expectedSentence: "",
      traceEvidence: ev,
      exchange: { status: "unsupported", evidence: ev, writes, events, assertions: stored.assertions },
    } as never)
    expect(model.received?.words).toBe("The multiplexer turns an icon name into a new window title")
  })
})

describe("Piece 127 controlled Kitty-log cards, derived Kitty graphics, and SET_TITLES_ON", () => {
  it("renders valid outer-log evidence and card sentences for every MUX_CONTROLLED_KITTY_LOG_ROWS entry", () => {
    const nonce = "tdv-title-0123456789abcdef01234567"
    for (const [featureId, row] of Object.entries(MUX_CONTROLLED_KITTY_LOG_ROWS)) {
      const callback = {
        outerCommands: {
          status: "measured",
          target: row.label,
          targetSent: false,
          passedOn: "title",
          findings: { directKittyControlVerified: true },
          outer: { app: "kitty", version: "0.51.1" },
          trace: { sha256: "b".repeat(64), lines: 4 },
          detail: {
            nonce,
            commands: { control: 0, title: 1 },
            unknown: { lines: [] },
            directControl: {
              terminalId: "kitty",
              controlRunId: "330".padEnd(32, "0"),
              version: "0.51.1",
              daemonLogSha256: "a".repeat(64),
              commandPresent: true,
            },
          },
        },
        seen: {
          controlledKittyLog: true,
          mux: row.muxes[0],
          command: row.write,
          fence: { row: 1, col: 1 },
        },
      }
      const stored = {
        runId: "r".repeat(32),
        featureId,
        subjectKind: "mux",
        subjectId: row.muxes[0],
        os: "linux",
        status: "unsupported",
        assertionType: "buffer_state",
        frameKinds: [],
        writes: [row.write, `\x1b[1;1H\x1b[2K\x1b[38;5;200m${nonce}\x1b[0m`, `\x1b]2;${nonce}\x1b\\`],
        queries: [],
        exchangeExtra: {},
        assertions: [
          {
            kind: "negative",
            expected: `the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no ${row.label} line`,
            observed: JSON.stringify(callback),
          },
        ],
        callback,
      } as unknown as StoredEvidence
      const facts = evidenceFacts(stored)
      const ev = evidenceSentences(featureId, facts)
      expect(ev[0], featureId).toContain("Read the log of the terminal around the multiplexer")
      expect(ev[1], featureId).toContain("did not reach it")
      const events = stored.writes.map((sequence) => ({ kind: "write" as const, sequence }))
      const model = buildCardModel({
        status: "unsupported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Screen",
        subjectKind: "mux",
        assertionType: "buffer_state",
        expectedSentence: "",
        traceEvidence: ev,
        exchange: {
          status: "unsupported",
          writes: stored.writes,
          events,
          assertions: stored.assertions,
          parserState: callback,
          evidence: ev,
        },
      } as never)
      expect(model.expected?.words, featureId).toContain("passes")
      expect(model.received?.words, featureId).toContain("doesn’t pass")
    }
  })

  it("rejects a controlled outer-log reading whose direct Kitty control or CPR fence is missing", () => {
    const nonce = "tdv-title-0123456789abcdef01234567"
    const base = {
      runId: "r".repeat(32),
      featureId: "extensions.osc104-reset-palette",
      subjectKind: "mux",
      subjectId: "screen",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      frameKinds: [],
      writes: ["\x1b]104;0\x07", `\x1b]2;${nonce}\x1b\\`],
      queries: [],
      exchangeExtra: {},
      assertions: [{ kind: "negative", expected: "outer terminal's command record", observed: "{}" }],
    }
    const missingControl = {
      ...base,
      callback: {
        outerCommands: {
          status: "measured",
          targetSent: false,
          passedOn: "title",
          findings: { directKittyControlVerified: false },
          detail: { nonce, commands: { control: 0 }, unknown: { lines: [] } },
        },
        seen: { controlledKittyLog: true, mux: "screen", fence: { row: 1, col: 1 } },
      },
    } as unknown as StoredEvidence
    expect(() => evidenceFacts(missingControl)).toThrow(/direct Kitty control/)

    const missingFence = {
      ...base,
      callback: {
        outerCommands: {
          status: "measured",
          targetSent: false,
          passedOn: "title",
          findings: { directKittyControlVerified: true },
          detail: { nonce, commands: { control: 0 }, unknown: { lines: [] }, directControl: { commandPresent: true } },
        },
        seen: { controlledKittyLog: true, mux: "screen", fence: null },
      },
    } as unknown as StoredEvidence
    expect(() => evidenceFacts(missingFence)).toThrow(/cursor fence/)
  })

  it("Item 5 (C2 Screen): buffer_state Unsupported on extensions.kitty-graphics.transmit derives display, animation, and unicode-placeholders", () => {
    const mkCell = (featureId: string, status: string, assertionType?: string) => ({
      run: { runId: "screen-new-run" },
      result: { featureId, status, ...(assertionType && { assertionType }), reason: `${featureId} reason` },
      featureResult: { featureId, status, strength: null },
      origin: { runId: "screen-new-run", resultId: featureId },
    })
    const cells: Record<string, unknown> = {
      "extensions.kitty-graphics.transmit": mkCell("extensions.kitty-graphics.transmit", "unsupported", "buffer_state"),
      "extensions.kitty-graphics.display": mkCell("extensions.kitty-graphics.display", "untestable"),
      "extensions.kitty-graphics.animation": mkCell("extensions.kitty-graphics.animation", "untestable"),
      "extensions.kitty-graphics.unicode-placeholders": mkCell(
        "extensions.kitty-graphics.unicode-placeholders",
        "untestable",
      ),
    }
    const derived = applyDerived("mux:screen:5.0.3:linux", cells as never, DERIVED_ROWS)
    expect(derived.sort()).toEqual([
      "extensions.kitty-graphics.animation",
      "extensions.kitty-graphics.display",
      "extensions.kitty-graphics.unicode-placeholders",
    ])
    for (const child of derived) {
      expect((cells[child] as { featureResult: { status: string } }).featureResult.status, child).toBe("unsupported")
    }
  })

  it("Item 3 & 5 (C1, C2, C15): SET_TITLES_ON includes osc1-icon, osc117, osc119, kitty-graphics.transmit and excludes osc0-icon-title", () => {
    expect(SET_TITLES_ON.featureIds).toContain("extensions.osc1-icon")
    expect(SET_TITLES_ON.featureIds).toContain("extensions.osc117-reset-highlight-bg")
    expect(SET_TITLES_ON.featureIds).toContain("extensions.osc119-reset-highlight-fg")
    expect(SET_TITLES_ON.featureIds).toContain("extensions.kitty-graphics.transmit")
    expect(SET_TITLES_ON.featureIds).not.toContain("extensions.osc0-icon-title")
  })
})
