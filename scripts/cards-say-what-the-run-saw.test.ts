/**
 * The page review of Dec 28 (#45888): a card's sentence belonged to the feature, not to what the run saw. The records
 * here have the shape a library run stores: `writes`, a parser state, no events.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { askedApart, describeReplyBytes, describeSentBytes } from "../docs/data/step-table.ts"
import {
  buildCardModel,
  linkClickCarriesTheMark,
  linkClicksAreShown,
  selectedTextIsShown,
  themeSwitchesAreShown,
  muxForwardingNamesItsFailure,
  reverseWrapMarksWhatDecided,
  reverseWrapNamesItsFailure,
  runSentence,
  testedMethodOf,
} from "../docs/.vitepress/theme/card-explain.ts"
import { evidenceFacts, evidenceSentences, type StoredEvidence } from "../docs/data/evidence-messages.ts"
import { cardProofViolations, proveRedCard } from "../docs/.vitepress/theme/card-proof.ts"
import { appSuppliesNote, handsUnhandledToApp, takesHandlersFromApp } from "../docs/data/app-supplies.ts"
import { offByDefaultOf } from "../docs/data/off-by-default.ts"
import { classifyUntestableCause, currentTrace, macFolderCommands } from "../docs/data/run-trace.ts"
import { muxOsc9ProgressGrade } from "@terminfo/probe-defs"
import { runTraceFacts } from "@terminfo/run-parser"
import { preloadStoredRuns, storedRow } from "./stored-row.fixture.ts"

interface Stored {
  readonly status: "supported" | "unsupported"
  readonly assertionType: string
  readonly declaredSequence: string
  readonly parserState: unknown
  readonly writes: readonly string[]
  readonly observed?: string
  readonly evidence?: string
}

function card(featureId: string, stored: Stored, more: Readonly<Record<string, unknown>> = {}) {
  const evidence = [stored.evidence ?? "The library's state after the test is shown below."]
  const assertions = [
    { kind: "positive", expected: "", observed: stored.observed ?? JSON.stringify(stored.parserState) },
  ]
  return buildCardModel({
    status: stored.status,
    featureId,
    featureName: featureId,
    shortSubjectName: "library",
    subjectKind: "lib",
    assertionType: stored.assertionType,
    declaredSequence: stored.declaredSequence,
    expectedSentence: "",
    traceEvidence: evidence,
    exchange: { ...stored, evidence, assertions, withheldReply: false },
    parserState: stored.parserState,
    ...more,
  } as never)
}

describe("a row decided by the Windows console's own report (#34529)", () => {
  const answer = (body: string, verdict: string) => ({ body, bel: verdict, st: verdict })
  const report = (commands: readonly object[], more: object = {}) => ({
    known: { ...answer("2;terminfo-trace", "OK"), effect: true },
    unknown: answer("7779;x", "FAIL"),
    commands,
    ...more,
  })
  const sentences = (observed: object, extra: object = {}) => {
    const stored = {
      runId: "0".repeat(32),
      featureId: "extensions.osc133-a",
      subjectKind: "term",
      os: "windows",
      status: "unsupported",
      frameKinds: [],
      writes: ["\x1b]133;A\x07"],
      assertionType: "buffer_state",
      assertions: [{ kind: "negative", expected: "", observed: JSON.stringify(observed) }],
      callback: observed,
      exchangeExtra: {},
      ...extra,
    } as unknown as StoredEvidence
    return evidenceSentences(stored.featureId, evidenceFacts(stored))
  }

  it("says what the console said, for one command and for several", () => {
    const one = sentences(report([answer("133;A", "FAIL")]))
    expect(one.join(" ")).toBe(
      "Read the console's own report on each command it got. It reported this command as not handled, like a made-up one, and a known command as handled.",
    )
    expect(sentences(report([answer("133;A", "FAIL"), answer("133;B", "FAIL")]))[1]).toMatch(/all 2 commands/)
    const model = card(
      "extensions.osc133-a",
      {
        status: "unsupported",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 133 ; A BEL",
        parserState: undefined,
        writes: ["\x1b]133;A\x07"],
        observed: JSON.stringify(report([answer("133;A", "FAIL")])),
        evidence: one[1]!,
      },
      { subjectKind: "app", shortSubjectName: "Windows Console Host" },
    )
    expect(model.expected?.words).toBe("The console handles the command")
    expect(model.received?.words).toBe("The console says it doesn’t handle the command")
  })

  it("names the editor's log instead of the console, and shows the command as it was sent (#34529)", () => {
    const observed = report([answer("22;pointer", "FAIL")], { source: "VS Code" })
    const said = sentences(observed)
    expect(said.join(" ")).toBe(
      "Read the editor's own log of the commands it doesn't know. It lists ESC ]22;pointer BEL as unknown, just like a made-up command; a command the app knows isn't listed.",
    )
    const evidence = said as readonly string[]
    const stored = {
      status: "unsupported" as const,
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 22 ; pointer BEL",
      parserState: undefined,
      writes: [],
      observed: JSON.stringify(observed),
    }
    const model = card("extensions.osc22-pointer", stored, {
      subjectKind: "app",
      shortSubjectName: "VS Code",
      exchange: {
        ...stored,
        evidence,
        assertions: [{ kind: "negative", expected: "" }],
        withheldReply: false,
      },
    })
    expect(model.expected?.words).toBe("The editor knows the command")
    expect(model.received?.words).toBe("The editor’s own log lists the command as unknown")
    expect(model.steps.map(({ code, result }) => [code, result])).toEqual([["ESC ]22;pointer BEL", "fail"]])
    // Ghostty's parser and xterm's trace say it for the app: nobody listened for a sound.
    for (const [app, line, actual] of [
      ["Ghostty", "It doesn't recognize ESC ]440;x BEL, just like", "Ghostty’s own parser doesn’t know the command"],
      [
        "xterm",
        "It calls ESC ]440;x BEL an unrecognized code, just like",
        "xterm’s own trace doesn’t recognize the command",
      ],
    ] as const) {
      const own = [`Asked.`, `${line} a made-up command; it does recognize the title command.`]
      const said = card("extensions.osc440-audio", stored, {
        subjectKind: "app",
        shortSubjectName: app,
        exchange: {
          ...stored,
          evidence: own,
          assertions: [{ kind: "negative", expected: "" }],
          withheldReply: false,
        },
      })
      expect(said.expected?.words).toBe(`${app} knows the command`)
      expect(said.received?.words).toBe(actual)
      expect(said.steps.map(({ code }) => code)).toEqual(["ESC ]440;x BEL"])
    }
    // The flash test takes pictures before it asks the log, and its command is a bare number (run 52951451529).
    const flash = report([answer("555", "FAIL")], { source: "Cursor" })
    const pictures = { featureId: "extensions.osc555-flash", exchangeExtra: { captures: [] } }
    expect(sentences(flash, pictures)[1]).toMatch(/^It lists ESC \]555 BEL as unknown/)
    expect(() => sentences({ ...observed, source: "Other" })).toThrow("without words of its own")
    // iTerm2 keeps such a log too, in its own words (run 53008731074).
    const iterm2 = sentences(report([answer("176;terminfo-test", "FAIL")], { source: "iTerm2" }))
    expect(iterm2.join(" ")).toBe(
      "Read iTerm2's own debug log. It lists ESC ]176;terminfo-test BEL as not supported, just like a made-up command; a command the app knows isn't listed.",
    )
    // Warp's log, switched on for the run (run 53032741002). The set names what is read and what isn't.
    const warp = sentences(report([answer("133;C", "FAIL"), answer("133;D;0", "FAIL")], { source: "Warp" }))
    expect(warp.join(" ")).toBe(
      "Read Warp's own debug log, which we switched on for this run. It lists ESC ]133;C BEL and ESC ]133;D;0 BEL as unhandled, just like a made-up command; it does handle the mark that starts a prompt.",
    )
    const set = card(
      "extensions.semantic-prompts",
      { ...stored, evidence: warp.join(" ") },
      {
        subjectKind: "app",
        shortSubjectName: "Warp",
        exchange: {
          ...stored,
          evidence: warp as readonly string[],
          assertions: [{ kind: "negative", expected: "" }],
          withheldReply: false,
        },
      },
    )
    expect(set.received?.words).toBe("The terminal doesn’t handle the output and command-end marks (OSC 133;C and 133;D)")
    expect(set.steps.map(({ words, code, result }) => [words, code, result])).toEqual([
      ["Send the command", "ESC ]133;C BEL", "fail"],
      ["Send the command", "ESC ]133;D;0 BEL", "fail"],
    ])
    const shown = card(
      "extensions.osc176-app-id",
      { ...stored, declaredSequence: "ESC ] 176 ; id ST" },
      {
        subjectKind: "app",
        shortSubjectName: "iTerm2",
        exchange: {
          ...stored,
          evidence: iterm2 as readonly string[],
          assertions: [{ kind: "negative", expected: "" }],
          withheldReply: false,
        },
      },
    )
    expect(shown.expected?.words).toBe("iTerm2 knows the command")
    expect(shown.received?.words).toBe("iTerm2’s own debug log lists the command as not supported")
    // Warp answers for mode 2026 in the same row (run 53090325628). That number says nothing about OSC 5522.
    const clipboard = card(
      "extensions.osc5522-clipboard",
      { ...stored, assertionType: "query_reply", declaredSequence: "ESC ] 5522 ; type=read ; <base64 MIME> ST" },
      {
        subjectKind: "app",
        shortSubjectName: "Warp",
        exchange: {
          ...stored,
          evidence: sentences(report([answer("5522;type=read;Lg==", "FAIL")], { source: "Warp" })) as readonly string[],
          events: [
            { kind: "query", sequence: "\x1b[?5522$p\x1b[c", raw: "\x1b[?62c" },
            { kind: "query", sequence: "\x1b[?2026$p\x1b[c", raw: "\x1b[?2026;2$y\x1b[?62c", match: ["\x1b[?2026;2$y"] },
          ],
          assertions: [{ kind: "negative", expected: "" }],
          withheldReply: false,
        },
      },
    )
    expect(clipboard.expected).toEqual({ words: "Warp knows the command" })
    expect(clipboard.received).toEqual({ words: "Warp’s own debug log lists the command as unhandled" })
    expect(() => sentences(report([answer("22;\x1b", "FAIL")], { source: "Cursor" }))).toThrow("plain text")
  })

  it("refuses a report whose controls failed, or that calls the command handled", () => {
    const fail = [answer("133;A", "FAIL")]
    expect(() => sentences(report([answer("133;A", "OK")]))).toThrow("doesn't prove")
    expect(() => sentences(report([{ body: "133;A", bel: "FAIL" }]))).toThrow("doesn't prove")
    expect(() => sentences(report(fail, { unknown: answer("7779;x", "OK") }))).toThrow("doesn't prove")
    expect(() => sentences(report(fail, { known: { ...answer("2;t", "OK"), effect: false } }))).toThrow("doesn't prove")
  })
})

describe("the reply a card shows, from an app's stored calls (#34529)", () => {
  type Reply = readonly [sequence: string, match: readonly (string | null)[] | null]
  function shown(featureId: string, assertionType: string, replies: readonly Reply[], observed: object) {
    const queries = replies.map(([sequence, match]) => ({
      sequence,
      reason: match ? "reply" : "sentinel",
      raw: match?.[0] ?? "\x1b[?1;2c",
      match,
      ...(!match && { sentinel: { atMs: 1, graceMs: 250 } }),
    }))
    const raw = {
      schemaVersion: 4,
      runId: "0".repeat(32),
      sha256: "0".repeat(64),
      subject: { kind: "term", id: "terminal-app", os: "macos" },
      identity: { subject: { kind: "term", id: "terminal-app", os: "macos" } },
      results: [
        {
          featureId,
          status: "supported",
          assertionType,
          attempt: { scope: "probe" },
          rawReplyRef: featureId,
          tests: [{ id: "criterion", status: "supported", assertionRefs: [0], rawReplyRef: featureId }],
        },
      ],
      assertions: [
        {
          featureId,
          assertionType,
          kind: "positive",
          expected: "",
          observed: JSON.stringify(observed),
          rawReplyRef: featureId,
        },
      ],
      rawReplies: { [featureId]: JSON.stringify({ writes: [], queries }) },
    }
    const trace = currentTrace({ ...raw, readRaw: () => runTraceFacts(raw as never) } as never)
    return trace!.document.featureResults[featureId]!
  }

  it("shows the key that came after the soft reset, not the one from before it", () => {
    const keys = ["\x1b[Aa", "\x1bOAa", "\x1b[Aa"].map((key): Reply => ["", [key]])
    const observed = { before: null, control: "\x1b[Aa", enabled: "\x1bOAa", after: "\x1b[Aa" }
    expect(shown("reset.soft", "input_bytes", keys, observed).decidingReply).toBe("\x1b[Aa")
  })

  it("reads a reply in which an optional part didn't occur", () => {
    const reply = "\x1b]7501;?\x1b\\"
    const cell = shown(
      "extensions.osc7501-query",
      "query_reply",
      [
        ["\x1b]7501;?\x1b\\\x1b[c", [reply, null]],
        ["\x1b]7999;?\x1b\\\x1b[c", null],
      ],
      {},
    )
    expect(cell.evidence?.[0]).toContain("all five states; all three kinds")
  })
})

describe("a library that keeps the text of OSC 5522 in its own clipboard (#34529)", () => {
  const texts = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"].map(
    (id) => `terminfo-osc5522-${id}`,
  )
  const write = (text: string) =>
    `\x1b]5522;type=write\x1b\\\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;${btoa(text)}\x1b\\\x1b]5522;type=wdata\x1b\\`
  const card = (observed: readonly string[]) =>
    buildCardModel({
      ...{ status: "supported", featureId: "extensions.osc5522-clipboard", featureName: "OSC 5522 clipboard" },
      ...{ subjectKind: "lib", assertionType: "query_reply", parserState: "\x1b[?5522;2$y" },
      exchange: {
        writes: ["\x1b[?5522$p", ...texts.map(write)],
        assertions: observed.map((text) => ({ kind: "positive", expected: "", observed: text })),
      },
    } as never)

  it("says what the clipboard held, with the mark on the last write", () => {
    const model = card(texts)
    expect(model.received?.words).toBe("The library’s clipboard holds the test text")
    expect(model.received?.value).toContain("terminfo-osc5522-222222")
    expect(model.steps.map((step) => step.result).filter(Boolean)).toEqual(["pass"])
    expect(model.steps.at(-1)?.result).toBe("pass")
  })

  it("claims only the mode when the clipboard was never read", () => {
    expect(card([]).received?.words).not.toContain("holds the test text")
  })
})

describe("a card says what its run saw", () => {
  const three = [
    { kind: "csi", code: ">1u" },
    { kind: "csi", code: ">4;1f" },
    { kind: "csi", code: ">4;2m" },
  ]
  const keys: Stored = {
    status: "unsupported",
    assertionType: "buffer_state",
    declaredSequence: "ESC [ > 1 u",
    parserState: {
      evidence: { featureId: "input.csi-u", body: '{"keyEncoderAvailable":false}' },
      unhandled: { control: "\x1b[0m\x1b[1mC", target: three, added: three },
    },
    writes: ["\x1b[0m\x1b[1mC", "\x1b[0m", "\x1b[>1u\x1b[>4;1f\x1b[>4;2m"],
  }

  it("quotes a library that reported several commands as unknown, and never compares keys nobody pressed", () => {
    const model = card("input.csi-u", keys)
    expect(model.received?.words).toBe("The library doesn’t handle CSI > 1 u")
    expect(JSON.stringify(model)).not.toContain("same code as Tab")
    expect(card("input.csi-u", keys, { handsUnhandledToApp: true }).received?.words).toBe(
      "The library doesn’t handle CSI > 1 u. It passes unknown commands on, so an app can handle it itself",
    )
  })

  it("puts a clipboard callback's ✓ on the copy, not on a question nobody answered", () => {
    const control = "\x1b]52;c;dGVybWluZm8tb3NjNTItY29udHJvbC01OGY5MTA5MA==\x07"
    const copy = "\x1b]52;c;dGVybWluZm8tb3NjNTItZDY1ZWI3YzI=\x07"
    const model = card("extensions.osc52-write", {
      status: "supported",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 52 ; c ; <base64> BEL",
      parserState: { selector: "c", payload: "dGVybWluZm8tb3NjNTItZDY1ZWI3YzI=" },
      writes: [control, copy, "\x1b]52;c;?\x07"],
    })
    expect(model.received?.words).toBe("The library hands the test text to the app")
    expect(model.steps.map((step) => step.result)).toEqual([undefined, "pass", undefined])
    expect(model.steps[2]?.words).toBe("Ask for the clipboard’s text")
    // The stored type says "reply", but nobody replied (page review of Dec 28).
    expect(testedMethodOf("query_reply", "lib", model)).toBe("callback")
  })

  it("lets a color answer say only that a color was answered", () => {
    const model = card("extensions.osc5-special-color", {
      status: "supported",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 5 ; c ; spec BEL",
      parserState: "\x1b]5;0;rgb:0000/0000/0000\x1b\\\x1b[?62;4c",
      evidence: "The library sent back ESC ]5;0;rgb:0000/0000/0000 ESC \\ ESC [ ?62;4 c.",
      writes: ["\x1b]5;0;?\x07"],
      observed: "\x1b]5;0;rgb:0000/0000/0000\x1b\\",
    })
    expect(model.received?.words).toBe("The library answers with the special color for bold text")
    expect(testedMethodOf("query_reply", "lib", model)).toBe("reply")
    expect(model.expected?.words).toBe(model.received?.words)
  })

  it("words sgr.faint light-on-black step plainly without SGR 37;40 (#34529 Piece 90)", () => {
    const model = card("sgr.faint", {
      status: "supported",
      assertionType: "screenshot",
      declaredSequence: "ESC [ 2 m",
      parserState: undefined,
      writes: ["\x1b[2m", "\x1b[3;3H\x1b[37;40m\x1b[2mAaBb"],
      observed: "{}",
    })
    expect(model.steps.some((s) => s.words === "Use light text on a black background")).toBe(true)
    expect(model.steps.some((s) => s.words.includes("SGR 37;40"))).toBe(false)
  })

  it("calls the Kitty keyboard protocol on only when a flag is on", () => {
    const words = (flags: number) =>
      card("input.csi-u", {
        status: "supported",
        assertionType: "query_reply",
        declaredSequence: "ESC [ > 1 u",
        parserState: `\x1b[?${flags}u`,
        evidence: `The library sent back ESC [ ?${flags} u.`,
        writes: ["\x1b[>1u", "\x1b[?u"],
        observed: `\x1b[?${flags}u`,
      }).received?.words
    expect(words(1)).toBe("The library answers that the Kitty keyboard protocol is on")
    expect(words(0)).not.toContain("is on")
  })

  it("names the one shell mark a card is about", () => {
    const words = (id: string) =>
      buildCardModel({
        status: "untestable",
        featureId: id,
        featureName: id,
        subjectKind: "term",
        untestableCause: "no-readback-surface",
      } as never).closing
    expect(words("extensions.osc133-p")).toContain("OSC 133;P")
    expect(words("extensions.osc133-p")).not.toContain("prompt marks")
  })

  it("says that our test can’t see the marks, not that this terminal refused one", () => {
    const words = (id: string, subjectKind: string) =>
      buildCardModel({
        status: "untestable",
        featureId: id,
        featureName: id,
        subjectKind,
        untestableCause: "no-readback-surface",
      } as never).closing
    expect(words("extensions.osc-633-vscode", "term")).toBe(
      "Our test can’t see whether the terminal stores VS Code’s shell marks (OSC 633).",
    )
    expect(words("extensions.osc-633-vscode", "mux")).toContain("whether the multiplexer stores VS Code’s shell marks")
  })

  it("reads Herdr resize shell marks (133 A/B/D/P/set and 633 A/B/D/set) without Zellij bleed and refuses bad controls (#34529 Piece 90)", () => {
    const wholeRows = "Herdr works with whole rows here; the column wasn't tested."
    const makeMarkDetail = (
      featureId: string,
      effect: "position" | "phase",
      worked: boolean,
      overrides?: { note?: string; histAfter?: string; unknownAfter?: string; handledAfter?: string },
    ) => {
      const before = effect === "position" ? "above and first and second" : featureId.endsWith("-b") ? "$ kept" : "cleared"
      const expected0 = effect === "position" ? "above" : featureId.endsWith("-b") ? "$ input" : "$ output"
      const expected1 =
        effect === "position" ? "above and first" : featureId.endsWith("-b") ? "long-prompt$ input" : "long-prompt$ output"
      const before1 = effect === "position" ? "above and first and second" : featureId.endsWith("-b") ? "long-prompt$ kept" : "cleared"
      const mkSample = (b: string, e: string) => ({
        status: "measured",
        reader: "state",
        detail: {
          prompt: "133;A;redraw=1",
          ...(effect === "position" ? { note: overrides?.note ?? wholeRows } : {}),
        },
        unknown: { before: b, after: overrides?.unknownAfter ?? b },
        handled: { before: b, after: overrides?.handledAfter ?? e, expected: e },
        target: { before: b, after: worked ? e : b, expected: e },
      })
      return {
        featureId,
        effect,
        control: "mark",
        settings: "default",
        history: { before: "history-11223344", after: overrides?.histAfter ?? "history-11223344" },
        samples: [mkSample(before, expected0), mkSample(before1, expected1)],
      }
    }
    const makeStored = (featureId: string, status: "supported" | "unsupported", detail: Record<string, unknown>): StoredEvidence => ({
      runId: "test-herdr-mark",
      featureId,
      subjectKind: "mux",
      subjectId: "herdr",
      os: "linux",
      status,
      assertionType: "buffer_state",
      frameKinds: [],
      writes: ["\x1b]7999;D\x07", "\x1b]133;A;redraw=1\x07"],
      queries: [],
      exchangeExtra: {},
      callback: { status: "measured", reader: "state", detail },
      assertions: [
        {
          kind: status === "supported" ? "positive" : "negative",
          expected: "App stores this row's semantic state; unknown command leaves it unchanged",
          observed: JSON.stringify({ status: "measured", reader: "state", detail }),
        },
      ],
    })

    // Single marks: 133 A, P, B, D (Yes) and 633 A, B, D (No)
    const aYes = evidenceSentences("extensions.osc133-a", evidenceFacts(makeStored("extensions.osc133-a", "supported", makeMarkDetail("extensions.osc133-a", "position", true))))
    expect(aYes[1]).toBe("When the window changes size, Herdr clears the prompt from the marked line down, so the shell can draw it again.")

    const aNo = evidenceSentences("extensions.osc633-a", evidenceFacts(makeStored("extensions.osc633-a", "unsupported", makeMarkDetail("extensions.osc633-a", "position", false))))
    const aNoCard = card(
      "extensions.osc633-a",
      {
        status: "unsupported",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 633 ; A BEL",
        parserState: undefined,
        evidence: aNo.join(" "),
        writes: ["\x1b]7999;A\x07", "\x1b]633;A\x07"],
        observed: "measured",
      },
      {
        subjectKind: "mux",
        shortSubjectName: "Herdr",
        exchange: {
          status: "unsupported",
          writes: ["\x1b]7999;A\x07", "\x1b]633;A\x07"],
          evidence: aNo,
          assertions: [{ kind: "negative", expected: "App semantic control changes; target leaves state unchanged", observed: "measured" }],
          withheldReply: false,
        },
      },
    )
    expect(aNoCard.received?.words).toBe("When the window changes size, the prompt stays")

    const bYes = evidenceSentences("extensions.osc133-b", evidenceFacts(makeStored("extensions.osc133-b", "supported", makeMarkDetail("extensions.osc133-b", "phase", true))))
    expect(bYes[1]).toContain("B starts the input, so the text after it no longer counts as output")

    const dYes = evidenceSentences("extensions.osc133-d", evidenceFacts(makeStored("extensions.osc133-d", "supported", makeMarkDetail("extensions.osc133-d", "phase", true))))
    expect(dYes[1]).toContain("D ends the input, so the text after it counts as output")
    const dYesCard = card(
      "extensions.osc133-d",
      {
        status: "supported",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 133 ; D BEL",
        parserState: undefined,
        evidence: dYes.join(" "),
        writes: ["\x1b]7999;D\x07", "\x1b]133;A;redraw=1\x07", "\x1b]133;D\x07"],
        observed: "measured",
      },
      {
        subjectKind: "mux",
        shortSubjectName: "Herdr",
        exchange: {
          status: "supported",
          writes: ["\x1b]7999;D\x07", "\x1b]133;A;redraw=1\x07", "\x1b]133;D\x07"],
          evidence: dYes,
          assertions: [
            {
              kind: "positive",
              expected: "App stores this row's semantic state; unknown command leaves it unchanged",
              observed: "measured",
            },
          ],
          withheldReply: false,
        },
      },
    )
    expect(dYesCard.expected?.words).toBe("D ends the input, so the text after it counts as output")
    expect(dYesCard.received?.words).toBe("D ends the input, so the text after it counts as output")
    expect(dYesCard.closing).not.toContain("exit codes 17 and 23")

    const dNo = evidenceSentences("extensions.osc633-d", evidenceFacts(makeStored("extensions.osc633-d", "unsupported", makeMarkDetail("extensions.osc633-d", "phase", false))))
    const dNoCard = card(
      "extensions.osc633-d",
      {
        status: "unsupported",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 633 ; D BEL",
        parserState: undefined,
        evidence: dNo.join(" "),
        writes: ["\x1b]7999;D\x07", "\x1b]133;A;redraw=1\x07", "\x1b]633;D\x07"],
        observed: "measured",
      },
      {
        subjectKind: "mux",
        shortSubjectName: "Herdr",
        exchange: {
          status: "unsupported",
          writes: ["\x1b]7999;D\x07", "\x1b]133;A;redraw=1\x07", "\x1b]633;D\x07"],
          evidence: dNo,
          assertions: [
            {
              kind: "negative",
              expected: "App semantic control changes; target leaves state unchanged",
              observed: "measured",
            },
          ],
          withheldReply: false,
        },
      },
    )
    expect(dNoCard.expected?.words).toBe("D ends the input, so the text after it counts as output")
    expect(dNoCard.received?.words).toBe("The text after D still counts as input")
    expect(dNoCard.expected?.words).not.toContain("exit code 17")

    // Sets: semantic-prompts Yes (derives Ev2 from all four samples) and osc-633-vscode No
    const set133 = evidenceSentences(
      "extensions.semantic-prompts",
      evidenceFacts(
        makeStored("extensions.semantic-prompts", "supported", {
          marks: ["A", "B", "C", "D"],
          readings: [
            makeMarkDetail("extensions.osc133-a", "position", true),
            makeMarkDetail("extensions.osc133-b", "phase", true),
            makeMarkDetail("extensions.osc133-c", "phase", true),
            makeMarkDetail("extensions.osc133-d", "phase", true),
          ],
        }),
      ),
    )
    expect(set133).toEqual([
      "Tested each of the four marks (A, B, C and D) by narrowing the window and reading the pane back.",
      "On resize, A cleared the prompt from the marked line down, B cleared the text after it, and C and D kept the text after them.",
    ])
    const set133Card = card(
      "extensions.semantic-prompts",
      {
        status: "supported",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 133 ; A BEL",
        parserState: undefined,
        evidence: set133.join(" "),
        writes: ["\x1b]7999;A\x07", "\x1b]133;A;redraw=1\x07"],
        observed: "measured",
      },
      {
        subjectKind: "mux",
        shortSubjectName: "Herdr",
        exchange: {
          status: "supported",
          writes: ["\x1b]7999;A\x07", "\x1b]133;A;redraw=1\x07"],
          evidence: set133,
          assertions: [{ kind: "positive", expected: "App stores this row's semantic state; unknown command leaves it unchanged", observed: "measured" }],
          withheldReply: false,
        },
      },
    )
    expect(set133Card.expected?.words).toBe("The prompt, the command, the output and the end are each marked")
    expect(set133Card.received?.words).toBe("The prompt, the command, the output and the end are each marked")

    const set633 = evidenceSentences(
      "extensions.osc-633-vscode",
      evidenceFacts(
        makeStored("extensions.osc-633-vscode", "unsupported", {
          marks: ["A", "C", "D"],
          readings: [
            makeMarkDetail("extensions.osc633-a", "position", false),
            makeMarkDetail("extensions.osc633-c", "phase", false),
            makeMarkDetail("extensions.osc633-d", "phase", false),
          ],
        }),
      ),
    )
    expect(set633[0]).toContain("three marks (A, C and D)")

    // Refusals: missing whole-row note on A, lost history anchor, disturbed unknown, failed control
    expect(() =>
      evidenceFacts(makeStored("extensions.osc133-a", "supported", makeMarkDetail("extensions.osc133-a", "position", true, { note: "" }))),
    ).toThrow()
    expect(() =>
      evidenceFacts(makeStored("extensions.osc133-b", "supported", makeMarkDetail("extensions.osc133-b", "phase", true, { histAfter: "" }))),
    ).toThrow()
    expect(() =>
      evidenceFacts(makeStored("extensions.osc133-d", "supported", makeMarkDetail("extensions.osc133-d", "phase", true, { unknownAfter: "$ output" }))),
    ).toThrow()
    expect(() =>
      evidenceFacts(makeStored("extensions.osc633-d", "unsupported", makeMarkDetail("extensions.osc633-d", "phase", false, { handledAfter: "cleared" }))),
    ).toThrow()
  })

  it("explains a command-end mark whose window stayed unchanged in one plain sentence (#34529, runs 53056524360 and 53057775097)", () => {
    for (const [featureId, label, code] of [
      ["extensions.osc133-d", "OSC 133 D", "OSC 133;D"],
      ["extensions.osc633-d", "OSC 633 D", "OSC 633;D"],
    ] as const) {
      const rawReason =
        `Untestable (no way): Terminal.app 2.15 (470.2) on macOS exposes no reply, menu, scripting property, or accessibility attribute that reads back an ${label} command-end mark, and the whole window with its title bar stayed unchanged in this run after D;0, D;17, and the made-up mark while Terminal's own mark and our own title showed and the title came back. Its scripting dictionary and menus match across macOS 26.6.2 (25G83) and 26.7.3 (25G342), though the accessibility tree was walked only on 25G83.`
      const cause = classifyUntestableCause(featureId, "term", rawReason)
      expect(cause).toBe("command-end-nowhere")
      const card = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        shortSubjectName: "Terminal",
        subjectKind: "term",
        untestableCause: cause,
      } as never)
      expect(card.closing).toBe(
        `Nothing changed in the window or its title bar after ${code}, and the terminal gives no other way to see whether it stored the end of a command.`,
      )
      expect(card.closing).not.toMatch(/scripting dictionary|accessibility|25G83/i)
    }
  })

  it("says a multiplexer dropped an underline color only when its run shows that", () => {
    const red = {
      steps: [],
      readouts: [],
      expected: { words: "The line has the chosen color" },
      received: { words: "The line doesn’t have the chosen color" },
      verdict: { tone: "no", text: "The line doesn’t have the chosen color." },
    } as never
    const said = (line: string) => muxForwardingNamesItsFailure(red, "sgr.underline-color-rgb", [line], "mux").received
    expect(
      said("The SGR 58 RGB underline-colour command did not reach it, but the title change sent after it did.")?.words,
    ).toBe("The multiplexer doesn’t pass the command on")
    expect(said("Checked the screen after the test.")?.words).toBe("The line doesn’t have the chosen color")
  })

  it("says who supplies a library's pasted text", () => {
    for (const id of ["libvterm", "vterm", "wezterm", "kitty"])
      expect(appSuppliesNote({ kind: "lib", id }, "extensions.clipboard-paste", "supported")).toBe(
        "the app supplies the text",
      )
    expect(appSuppliesNote({ kind: "term", id: "kitty" }, "extensions.clipboard-paste", "supported")).toBeUndefined()
  })

  it("prints no second sentence under Technical details, and no other question's answers as the library's state", () => {
    const vue = readFileSync(new URL("../docs/.vitepress/theme/ResultEvidenceCell.vue", import.meta.url), "utf8")
    const details = vue.slice(vue.indexOf('class="rc-details-body"'))
    expect(details.slice(0, details.indexOf("</template>"))).not.toContain("cardModel.closing")
    expect(vue).toContain("derived.value && !isAppOnly.value")
  })
})

// @failure four cards listed three commands above "1;1 R 1;2 R 1;1 R": the questions between them were missing, so the
// replies read as the terminal's answer to a mark it never answered (page review of Dec 28, #45888).
describe("the bytes under Technical details", () => {
  const mark = "\x1b]133;B\x07"
  const ask = { kind: "query", sequence: "\x1b[6n", match: ["\x1b[1;1R"] }
  const source = { status: "untestable", assertions: [] }

  it("stand in the run's order, questions included", () => {
    const events = [{ kind: "write", sequence: mark }, ask, { kind: "write", sequence: "X" }, ask]
    expect(describeSentBytes({ ...source, events })?.full).toBe("ESC ]133;B BEL ESC [ 6 n X ESC [ 6 n")
    expect(describeReplyBytes({ ...source, events })?.full).toBe("ESC [ 1;1 R  ESC [ 1;1 R")
    expect(askedApart({ ...source, events })).toBeUndefined()
  })

  it("name the questions apart where an older run lost their place", () => {
    const old = { ...source, writes: [mark, "X"], queries: [{ sequence: "\x1b[6n", match: ["\x1b[1;1R"] }] }
    expect(describeSentBytes(old)?.full).toBe("ESC ]133;B BEL X")
    expect(askedApart(old)).toBe("ESC [ 6 n")
  })
})

describe("the complete reading of Dec 29 (#45888): a card claims no more than its run saw", () => {
  const unknown = (writes: readonly string[]): Stored => ({
    status: "unsupported",
    assertionType: "buffer_state",
    declaredSequence: "ESC ] 133 ; C BEL",
    parserState: {
      unhandled: {
        control: "\x1b]2;x\x07",
        target: { kind: "osc", code: "133" },
        added: [{ kind: "osc", code: "133" }],
      },
    },
    writes,
  })

  it("names the one shell mark a library was asked for, not all of OSC 133", () => {
    const mark = card("extensions.osc133-c", unknown(["\x1b]2;x\x07", "\x1b]133;C\x07"]))
    expect([mark.expected?.words, mark.received?.words?.split(".")[0]]).toEqual([
      "The library handles OSC 133;C",
      "The library doesn’t handle OSC 133;C",
    ])
  })

  it("shows no click where the library reported the prompt mark itself as unknown", () => {
    const stored = {
      ...unknown(["\x1b]2;x\x07", "\x1b]133;A;click_events=1\x07"]),
      declaredSequence: "ESC ] 133 ; A ; click_events=1 BEL",
    }
    const steps = (expected: string) =>
      buildCardModel({
        status: "unsupported",
        featureId: "input.kitty-click-events",
        featureName: "click",
        shortSubjectName: "library",
        subjectKind: "lib",
        assertionType: stored.assertionType,
        declaredSequence: stored.declaredSequence,
        expectedSentence: "",
        traceEvidence: [],
        exchange: {
          ...stored,
          evidence: [],
          assertions: [{ kind: "negative", expected, observed: JSON.stringify(stored.parserState) }],
          withheldReply: false,
        },
        parserState: stored.parserState,
      } as never).steps.map((step) => step.words)
    expect(steps("OSC 133: the library's own report carries this exact code")).not.toContain("Click inside the prompt")
    expect(steps("Click inside a prompt marked click_events=1 reports a mouse click")).toContain(
      "Click inside the prompt",
    )
  })

  it("puts a library's click after its mouse modes are off again", () => {
    const words = card("input.kitty-click-events", {
      status: "unsupported",
      assertionType: "input_bytes",
      declaredSequence: "ESC ] 133 ; A ; click_events=1 BEL",
      parserState: { report: null },
      writes: [
        "\x1b[?1000h\x1b[?1006h",
        "\x1b[3;1H\x1b]133;A;click_events=1\x07$    ",
        "\x1b[?1000l\x1b[?1006l",
        "\x1b]133;B\x07",
      ],
    }).steps.map((step) => step.words)
    expect(words.indexOf("Click inside the prompt")).toBe(words.indexOf("Turn off SGR mouse mode") + 1)
  })

  it("prints no blank for the second half of a wide character, and keeps an erased cell's", () => {
    const after = (cells: readonly string[]) =>
      card("charsets.utf8", {
        status: "supported",
        assertionType: "buffer_state",
        declaredSequence: "é世",
        parserState: { before: [["A", "x", "y", " ", "Z"]], after: [cells] },
        writes: ["Axy Z", "\x1b[1;2Hé", "\x1b[1;3H世"],
      }).received?.value
    expect(after(["A", "é", "世", "", "Z"])).toContain("“Aé世Z”")
    expect(after(["A", "é", "b", "", "Z"])).toContain("“Aéb Z”")
  })

  it("reads a character's width from the answer right after it, not after the letter that follows", () => {
    const ask = (reply: string) => ({
      kind: "query",
      sequence: "\x1b[6n",
      reason: "reply",
      match: [reply, ...(reply.match(/\d+/g) ?? [])],
    })
    const put = (sequence: string) => ({ kind: "write", sequence })
    const events = [
      ...[put("\x1b[2;1H"), ask("\x1b[2;1R"), put("\x1b[1;1HA"), ask("\x1b[1;2R")],
      ...[put("\x1b[1;1H中"), ask("\x1b[1;3R"), put("A"), ask("\x1b[1;4R"), put("\x1b8")],
    ]
    const width = card(
      "text.wide.cjk",
      {
        status: "supported",
        assertionType: "query_reply",
        declaredSequence: "中",
        parserState: undefined,
        writes: [],
        observed: "",
      },
      {
        subjectKind: "term",
        declaredSequence: undefined,
        exchange: {
          events,
          evidence: [],
          assertions: [{ kind: "positive", expected: "中 occupies two columns after ASCII calibration" }],
          withheldReply: false,
        },
      },
    )
    const decided = width.steps.findIndex((step) => step.result !== undefined)
    expect(width.steps[decided - 1]?.code).toBe("中")
    expect(width.received?.code).toContain("1;3")
  })

  it.each([
    ["text.combining", "é", 2],
    ["unicode.east-asian-ambiguous", "●", 2],
    ["unicode.grapheme-cursor", "👨‍👩‍👧", 7],
  ])("reads %s at the sample's own answer too", (id, sample, column) => {
    const ask = (row: number, col: number) => ({
      ...{ kind: "query", sequence: "\x1b[6n", reason: "reply" },
      match: [`\x1b[${row};${col}R`, String(row), String(col)],
    })
    const put = (sequence: string) => ({ kind: "write", sequence })
    const events = [
      ...[put("\x1b[2;1H"), ask(2, 1), put("\x1b[1;1HA"), ask(1, 2), put("\x1b[1;1H" + sample), ask(1, column)],
      ...[put("A"), ask(1, column + 1), put("\x1b8")],
    ]
    const width = card(
      id,
      {
        ...{ status: column > 3 ? "unsupported" : "supported", assertionType: "query_reply" },
        ...{ declaredSequence: "", parserState: undefined, writes: [] },
      },
      {
        ...{ subjectKind: "term", declaredSequence: undefined },
        exchange: { events, evidence: [], assertions: [{ kind: "positive", expected: "" }], withheldReply: false },
      },
    )
    const decided = width.steps.find((step) => step.result !== undefined)
    expect(decided?.num).toBe(width.steps.findIndex((step) => step.code === "A" && step.num > 6))
    expect(width.received?.code).toContain(`1;${column} R`)
  })

  it("puts a library's ✕ for mode 9 on the question after the command", () => {
    const off = "\x1b[?9;0$y"
    const built = card("input.x10-mouse", {
      status: "unsupported",
      assertionType: "query_reply",
      declaredSequence: "ESC [ ? 9 h",
      parserState: { before: off, setReply: off, resetReply: off },
      writes: ["\x1b[?9l", "\x1b[?9$p", "\x1b[?9h", "\x1b[?9$p", "\x1b[?9l", "\x1b[?9$p"],
    })
    const { model } = proveRedCard(built, "input.x10-mouse", {
      ...{ events: undefined, assertionType: "query_reply", subject: "libvterm", status: "unsupported" },
    } as never)
    const crossed = model.steps.findIndex((step) => step.result === "fail")
    expect(model.steps[crossed]?.words).toMatch(/^Ask: do you know mode 9/)
    expect(model.steps[crossed - 1]?.words).toMatch(/^Turn on X10/)
  })
})

// #34529: Herdr opens a link on Ctrl+click, and a run notes each address its stand-in for the browser gets.
describe("a multiplexer's row decided by what happened, not by a reply (#34529)", () => {
  const runId = "59a2591d41379359b47bc5962d6806ef"
  const at = (letter: string) => `https://example.com/${runId.slice(0, 10)}${letter}`
  const stored = (more: object): StoredEvidence =>
    ({
      ...{ runId, subjectKind: "mux", subjectId: "herdr", os: "linux", frameKinds: [], writes: [], queries: [] },
      ...{ exchangeExtra: {}, assertions: [{ kind: "positive", expected: "", observed: "{}" }], ...more },
    }) as never
  const clicks = (opened: readonly string[], status = "supported") => {
    const steps = opened.map((address) => ({ opened: address }))
    const callback = { reader: "state", detail: { opener: "a recorder", steps } }
    return stored({ featureId: "extensions.osc8", assertionType: "buffer_state", status, callback })
  }
  const said = (one: StoredEvidence) => evidenceSentences(one.featureId, evidenceFacts(one))

  it("says what each click opened, and refuses a run whose controls did something else", () => {
    expect(said(clicks([at("a"), "", "", at("d"), "", at("f")]))[1]).toMatch(
      /^The word with the link opened the link's/,
    )
    expect(said(clicks([at("a"), "", "", "", "", at("f")], "unsupported"))[1]).toMatch(
      /^The word with the link opened nothing/,
    )
    for (const wrong of [
      ["", "", "", at("d"), "", at("f")],
      [at("a"), at("a"), "", at("d"), "", at("f")],
      [at("a"), "", at("c"), at("d"), "", at("f")],
      [at("a"), "", "", at("a"), "", at("f")],
      [at("a"), "", "", "", "", at("f")],
    ]) {
      expect(() => said(clicks(wrong)), wrong.join()).toThrow(/clicks on a link without the controls/)
    }
  })

  it("shows the click after each text, not the commands that found the place on screen", () => {
    const evidence = said(clicks([at("a"), "", "", at("d"), "", at("f")]))
    const find = ["\x1b[?1000h", "\x1b[?1006h", "\x1b[?1006l", "\x1b[?1000l"]
    const writes = [...find, at("a"), ...find, `\x1b]8;;${at("d")}\x07`, "link-word", "\x1b]8;;\x07", ...find]
    const model = buildCardModel({
      ...{ status: "supported", featureId: "extensions.osc8", featureName: "OSC 8", shortSubjectName: "Herdr" },
      ...{ subjectKind: "mux", assertionType: "buffer_state", expectedSentence: "", traceEvidence: evidence },
      exchange: {
        events: writes.map((sequence) => ({ kind: "write", sequence })),
        ...{ evidence, assertions: [{ kind: "positive", expected: "", observed: "{}" }], withheldReply: false },
      },
    } as never)
    expect(model.expected?.words).toBe("The link opens when it’s clicked with Ctrl held")
    expect(model.received?.words).toBe("The link opens when it’s clicked with Ctrl held")
    expect(model.steps.map((step) => step.words)).toEqual([
      ...["Print text", "Click it with Ctrl held"],
      ...["Start hyperlink", "Print text", "End hyperlink", "Click it with Ctrl held"],
    ])
    expect(model.steps.map((step) => step.num)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it("names plain left click vs Ctrl held for Linux Alacritty and Ghostty links and checks their controls (#34529 Piece 90)", () => {
    const linuxLink = (
      status: "supported" | "unsupported",
      detailExtra: Record<string, unknown>,
      opened = status === "supported" ? [at("a"), "", "", at("d"), "", at("f")] : [at("a"), "", "", "", "", at("f")],
    ) =>
      stored({
        featureId: "extensions.osc8",
        subjectKind: "app",
        status,
        assertionType: "buffer_state",
        callback: {
          status: "measured",
          reader: "state",
          detail: {
            opener: "a recorder named xdg-open",
            pointerProof: { target: { col: 40, row: 12 }, move: { col: 40, row: 12 }, click: { col: 40, row: 12 } },
            timing: { slowestOpenMs: 20, waitedOnTargetMs: 3000, requiredNoWaitMs: 3000 },
            ...(status === "unsupported" ? { directSelfTest: { ok: true } } : {}),
            ...detailExtra,
            steps: opened.map((uri) => ({ opened: uri })),
          },
        },
        assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "", observed: "{}" }],
      })

    const alacrittyYes = said(linuxLink("supported", { gesture: "click", program: "alacritty" }))
    expect(alacrittyYes[0]).toBe("Clicked 6 places with no key held; our test noted the address instead of opening a browser.")
    const alacrittyNo = said(linuxLink("unsupported", { gesture: "click", program: "alacritty" }))
    expect(alacrittyNo[0]).toBe("Clicked 6 places with no key held; our test noted the address instead of opening a browser.")
    expect(alacrittyNo[1]).toBe("The word with the link opened nothing, while an address in plain sight was opened.")

    const find = ["\x1b[?1002l", "\x1b[?1000h", "\x1b[?1003h", "\x1b[?1006h", "\x1b[?1006l", "\x1b[?1003l", "\x1b[?1000l"]
    const writes = [...find, at("a"), `\x1b]8;;${at("d")}\x07`, "link-word", "\x1b]8;;\x07"]
    const model = buildCardModel({
      ...{ status: "unsupported", featureId: "extensions.osc8", featureName: "OSC 8", shortSubjectName: "Alacritty" },
      ...{ subjectKind: "app", assertionType: "buffer_state", expectedSentence: "", traceEvidence: alacrittyNo },
      exchange: {
        events: writes.map((sequence) => ({ kind: "write", sequence })),
        evidence: alacrittyNo,
        assertions: [{ kind: "negative", expected: "", observed: "{}" }],
        withheldReply: false,
      },
    } as never)
    expect(model.expected?.words).toBe("The link opens when it's clicked")
    expect(model.received?.words).toBe("The link doesn't open when it's clicked")
    expect(model.steps.map((step) => step.words)).toEqual([
      "Print text",
      "Click it",
      "Start hyperlink",
      "Print text",
      "End hyperlink",
      "Click it",
    ])

    const ghosttyNo = said(linuxLink("unsupported", { gesture: "ctrl-click", program: "ghostty", portal: { checked: true, active: false } }))
    expect(ghosttyNo[0]).toBe("Clicked 6 places with Ctrl held; our test noted the address instead of opening a browser.")

    // Refusals for missing or failed controls.
    expect(() => said(linuxLink("unsupported", { gesture: "ctrl-click", program: "ghostty" }))).toThrow(/portal/)
    expect(() =>
      said(linuxLink("unsupported", { gesture: "ctrl-click", program: "ghostty", portal: { checked: true } })),
    ).toThrow(/portal/)
    expect(() => said(linuxLink("unsupported", { gesture: "ctrl-click", portal: { checked: true, active: true } }))).toThrow(/portal/)
    expect(() => said(linuxLink("unsupported", { gesture: "click", directSelfTest: { ok: false } }))).toThrow(/self-test/)
    expect(() =>
      said(linuxLink("unsupported", { gesture: "click", timing: { slowestOpenMs: 20, waitedOnTargetMs: 1000, requiredNoWaitMs: 3000 } })),
    ).toThrow(/post-click wait/)
    expect(() =>
      said(linuxLink("supported", { gesture: "click", pointerProof: { target: { col: 40, row: 12 }, move: { col: 45, row: 12 }, click: { col: 40, row: 12 } } })),
    ).toThrow(/calibration/)
    expect(() => said(linuxLink("supported", { gesture: "middle-click" }))).toThrow(/gesture/)
  })

  it("names the clipboard's old text as the reason for a No, only when it was this run's own", () => {
    const write = (observed: string) =>
      stored({
        ...{ featureId: "extensions.osc52-write", assertionType: "clipboard", status: "unsupported" },
        queries: [{ sequence: "\x1b[6n", match: ["\x1b[1;35R"], timeoutMs: 200 }],
        assertions: [{ kind: "negative", expected: "", observed }],
      })
    expect(said(write(`terminfo-owned-clipboard-${runId}`))).toEqual([
      "Read the clipboard after the command.",
      "It still held the text our test had put there before.",
    ])
    expect(said(write("terminfo-owned-clipboard-of-another-run")).join(" ")).not.toContain("still held")
  })
})

// #34529: the Mac's own readers. Each record has the shape packages/terminfo.dev writes; the controls decide what may be said.
describe("titles, links and folders read on macOS (#34529)", () => {
  const [ok, no] = ["supported", "unsupported"]
  const say = (feature: string, status: string, callback: object, exchangeExtra: object = {}) => {
    const stored = {
      ...{ runId: "r", featureId: `extensions.${feature}`, subjectKind: "app", os: "macos", status, frameKinds: [] },
      ...{ writes: [], queries: [], exchangeExtra, assertionType: "buffer_state", callback },
      assertions: [{ kind: "positive", expected: "", observed: "{}" }],
    } as unknown as StoredEvidence
    return evidenceSentences(stored.featureId, evidenceFacts(stored))
  }
  const card = (feature: string, status: string, callback: object) =>
    runSentence(
      {
        steps: [],
        expected: { words: "" },
        received: { words: "" },
        verdict: { tone: status === ok ? "ok" : "no" },
      } as never,
      ...([`extensions.${feature}`, "term", say(feature, status, callback).join(" ")] as const),
    ).received?.words

  it("reads the title after two known commands, a made-up one and OSC 0", () => {
    const controls = { first: "A", expectedFirst: "A", second: "B", expectedSecond: "B" }
    const title = (after: string, more: object = {}) => ({
      ...{ reader: "mac-osc0", editorOnly: false, controls, unknown: { after: "B" }, target: { after, expected: "C" } },
      ...more,
    })
    expect(say("osc0-icon-title", ok, title("C"))[1]).toBe("This command then set it to the test text.")
    expect(card("osc0-icon-title", ok, title("C"))).toBe("The title becomes the test text")
    expect(card("osc0-icon-title", no, title("B"))).toBe("The title doesn’t become the test text")
    expect(say("osc0-icon-title", ok, title("C", { editorOnly: true }))[0]).toContain("terminal's title")
    for (const wrong of [title("D"), title("B"), title("C", { unknown: { after: "X" } })]) {
      expect(() => say("osc0-icon-title", ok, wrong)).toThrow(/title reading/)
    }
  })

  it("says where the text of OSC 1 showed, and never names a place nobody could read", () => {
    const record = (more: object = {}) => ({
      ...{ reader: "mac-osc1", editorOnly: false, titleA: "A", payloadB: "B", unknown: { after: "A" } },
      ...{ windowTitle: { afterA: "A", afterB: "A" }, tabTitle: { hasPlace: true, matchedB: false } },
      ...{ minimizedTitle: { matchedB: false }, ...more },
    })
    const tab = { tabTitle: { hasPlace: true, matchedB: true } }
    const window = { minimizedTitle: { matchedB: true } }
    expect(card("osc1-icon", ok, record(tab))).toBe("The text shows in the tab, and the title stays")
    expect(card("osc1-icon", ok, record(window))).toBe("The text shows with the minimized window, and the title stays")
    expect(card("osc1-icon", ok, record({ ...tab, ...window }))).toBe(
      "The text shows in the tab and with the minimized window, and the title stays",
    )
    expect(card("osc1-icon", ok, record({ ...window, shownTitle: { afterB: "x — A — B" } }))).toBe(
      "The text shows beside the title, which stays",
    )
    expect(card("osc1-icon", no, record())).toBe("The text shows in none of the places we read")
    expect(card("osc1-icon", no, record({ windowTitle: { afterB: "B" } }))).toBe(
      "The command changes the title instead",
    )
    expect(say("osc1-icon", no, record())[0]).toContain(
      "the window title, the tab and the name of the minimized window",
    )
    const blind = record({ tabTitle: { hasPlace: true, matchedB: false, unreadableReason: "no tab group" } })
    expect(say("osc1-icon", no, blind)[0]).not.toContain("the tab")
    expect(() => say("osc1-icon", ok, record())).toThrow(/doesn't fit/)
    expect(() => say("osc1-icon", no, record(tab))).toThrow(/doesn't fit/)
    expect(() => say("osc1-icon", no, record({ minimizedTitle: { unreadableReason: "gone" } }))).toThrow(/minimized/)
  })

  it("names the gesture that opens a link, and needs the plain address before it says nothing opened", () => {
    const clicks = (label: string, opened: string, more: object = {}) => ({
      ...{ reader: "link-click", bare: "", unknown: "", beside: "", target: { opened, expected: "u/target" } },
      ...{
        visible: { opened: "u/visible", expected: "u/visible" },
        detail: { gesture: { label }, steps: [1, 2, 3, 4, 5] },
      },
      ...more,
    })
    expect(card("osc8", ok, clicks("Cmd+click", "u/target"))).toBe("The link opens when it’s clicked with Cmd held")
    expect(card("osc8", ok, clicks("Cmd+double-click", "u/target"))).toBe(
      "The link opens when it’s double-clicked with Cmd held",
    )
    expect(card("osc8", no, clicks("Cmd+click", ""))).toBe("The link doesn’t open when it’s clicked with Cmd held")
    // cmux shows the address beside the text, and its run stores pictures too.
    const opens = clicks("Cmd+click", "u/target")
    expect(say("osc8", ok, opens, { captures: [] })).toEqual(say("osc8", ok, opens))
    const deaf = clicks("Cmd+click", "", { visible: { opened: "", expected: "u/visible" } })
    expect(() => say("osc8", no, deaf)).toThrow(/controls/)
    expect(() => say("osc8", ok, clicks("Cmd+click", "u/target", { beside: "u/beside" }))).toThrow(/controls/)
    const model = linkClicksAreShown(
      { steps: [{ num: 1, words: "Print text", code: "link" }] } as never,
      ...(["extensions.osc8", say("osc8", ok, clicks("Cmd+double-click", "u/target"))] as const),
    )
    expect(model.steps.map((step) => step.words)).toEqual(["Print text", "Double-click it with Cmd held"])
    const link = (name: string) => ({ words: "Start hyperlink", code: `ESC ]8;;u/${name} BEL` })
    const [text, end] = [
      { words: "Print text", code: "link-word" },
      { words: "End hyperlink", code: "ESC ]8;; BEL" },
    ]
    const rows = [link("a-target"), text, end, link("a-beside"), text, end, { ...text, code: "plain-word" }]
    const marked = linkClickCarriesTheMark(
      linkClicksAreShown(
        { steps: rows.map((row, index) => (index === 3 ? { ...row, result: "fail" } : row)) } as never,
        ...(["extensions.osc8", say("osc8", no, clicks("Cmd+click", ""))] as const),
      ),
      "extensions.osc8",
    ).steps
    expect(marked.map((step) => step.words).join(" / ")).toBe(
      "Start hyperlink / Print text / End hyperlink / Click it with Cmd held / Start hyperlink / Print text / End hyperlink / Print text / Click it with Cmd held",
    )
    expect(marked.flatMap((step, index) => (step.result ? [[index, step.result]] : []))).toEqual([[3, "fail"]])
    // Since piece 32 the link comes last, and a Yes ends there: an editor's own browser tab moves the terminal.
    const last = clicks("Cmd+click", "u/target", {
      visible: undefined,
      detail: { gesture: { label: "Cmd+click" }, steps: [1, 2, 3, 4] },
    })
    expect(card("osc8", ok, last)).toBe("The link opens when it’s clicked with Cmd held")
    expect(say("osc8", ok, last)[0]).toMatch(/^Clicked 4 places with Cmd held/)
    const four = [link("a-beside"), text, end, { ...text, code: "plain-word" }, link("a-target"), text, end]
    const shown = linkClicksAreShown({ steps: four } as never, "extensions.osc8", say("osc8", ok, last)).steps
    expect(shown.map((step) => step.words).join(" / ")).toBe(
      "Start hyperlink / Print text / End hyperlink / Print text / Click it with Cmd held / Start hyperlink / Print text / End hyperlink / Click it with Cmd held",
    )
    expect(() => say("osc8", no, { ...last, target: { opened: "", expected: "u/target" } })).toThrow(/controls/)
  })

  it("follows the folder only when both folders came back, and says no only when the reading worked", () => {
    const folder = (a: string, b: string, verified = true) => ({
      ...{ reader: "mac-osc7", programFolderUnchanged: "yes", expectedA: "/a", expectedB: "/b" },
      ...{ before: ["/", "/"], unknown: ["/", "/"], targetA: [a, a], targetB: [b, b], routeControl: { verified } },
    })
    expect(card("osc7-cwd", ok, folder("/a", "/b"))).toBe("The folder we sent is recorded")
    expect(card("osc7-cwd", no, folder("/", "/"))).toBe("The folder we sent isn’t recorded")
    expect(() => say("osc7-cwd", no, folder("/", "/", false))).toThrow(/folder reading/)
    expect(() => say("osc7-cwd", ok, folder("/a", "/a"))).toThrow(/folder reading/)
    expect(say("osc7-cwd", ok, folder("/a", "/b")).join(" ")).not.toMatch(/\/a|\/b/)
  })

  // Terminal.app 2.15, run 52934852917: the mark stood on the first window title, sent only to find the window.
  it("marks the folder command, taken from the reading that leaves out the machine's name", () => {
    const sent = ["OSC 7654;", "OSC 7;", "OSC 7;"].map((code, index) => `${code}file://<host>/run-owned/osc7-${index}`)
    const reading = (list: readonly string[]) => ({
      reader: "mac-osc7",
      detail: { phases: [{}, ...list.map((command) => ({ sent: command }))] },
    })
    const writes = macFolderCommands(reading(sent))
    expect(writes).toEqual(sent.map((command) => `\x1b]${command.slice(4)}\x07`))
    expect(macFolderCommands(reading(["OSC 7;file://my-mac/Users/me"]))).toEqual([])
    expect(macFolderCommands({ reader: "mac-osc1" })).toBeUndefined()
    const { steps } = buildCardModel({
      ...{ status: ok, featureId: "extensions.osc7-cwd", featureName: "OSC 7", shortSubjectName: "Terminal" },
      ...{ subjectKind: "term", assertionType: "buffer_state", exchange: { writes, assertions: [] } },
      declaredSequence: "ESC ] 7 ; file://host/path ST",
    } as never)
    const marked = steps.filter((step) => step.result)
    expect(marked.map((step) => [step.fullCode ?? step.code, step.result])).toEqual([
      [expect.stringContaining("ESC ]7;file://<host>/run-owned/osc7-"), "pass"],
    ])
  })
})

describe("light and dark, switched by the system (#34529)", () => {
  const [light, dark] = ["\x1b[?997;2n", "\x1b[?997;1n"]
  const told = (status: string, reports: string[], answers: (string | null)[], grounds: string[], before = ["c"]) => {
    const turn = (index: number) => ({
      ...{ report: reports[index], answer: answers[index] ?? undefined, textBackground: grounds[index] },
    })
    const stored = {
      ...{ runId: "r", featureId: "modes.color-scheme-reporting", subjectKind: "app", os: "macos", status, writes: [] },
      ...{ frameKinds: [], exchangeExtra: {}, assertionType: "query_reply" },
      queries: [{ sequence: "\x1b[6n", reason: "reply", raw: "\x1b[1;1R", match: ["\x1b[1;1R", "1", "1"] }],
      ...{ assertions: [{ kind: "positive", expected: "", observed: "{}" }] },
      callback: { snapshot: null, off: turn(0), on: [turn(1), turn(2)], offAgain: turn(3) },
    } as unknown as StoredEvidence
    const evidence = evidenceSentences(stored.featureId, evidenceFacts(stored))!
    const codes = ["?2031 $ p", ...before, "6 n", "?996 n", "?2031 h", "?996 n", "?996 n", "?2031 l", "?996 n"]
    const model = {
      steps: codes.map((code, index) => ({ num: index + 1, words: code, code: `ESC [ ${code}` })),
      expected: { words: "", code: "ESC [ ?2031;… $ y" },
      received: { words: "", code: "ESC [ ?997;2 n" },
      verdict: { tone: status === "supported" ? "ok" : "no" },
    } as never
    const shown = themeSwitchesAreShown(model, evidence)
    const card = runSentence(shown, stored.featureId, "term", evidence.join(" "), "CSI ? 997 ; 2 n after the switch")
    return {
      ...{ saw: evidence[1], received: card.received?.words, code: shown.received?.code ?? shown.received?.codeMuted },
      expected: shown.expected?.code,
      steps: shown.steps.map((step) => `${step.words}${step.result ? ` ${step.result}` : ""}`).join(" / "),
    }
  }
  const [none, quiet, still] = [
    ["", "", "", ""],
    [null, null, null, null],
    ["#111111", "#111111", "#111111", "#111111"],
  ]
  const follows = ["#212734", "#ffffff", "#212734", "#ffffff"]

  it("names each switch and marks the last one made with the mode on", () => {
    expect(told("supported", ["", light, dark, ""], quiet, still)).toEqual({
      saw: "The right report came both times the mode was on, and none while it was off.",
      received: "The terminal reports each switch between light and dark",
      code: "ESC [ ?997;2 n",
      expected: "ESC [ ?2031;… $ y",
      steps:
        "?2031 $ p / c / Switch the system to dark / ?2031 h / Switch the system to light → “Light theme” / Switch the system to dark → “Dark theme” pass / ?2031 l / Switch the system to light",
    })
  })

  it("keeps the question's own on and off at the top, and turns the mode on once for the switches", () => {
    const { steps } = told("supported", ["", light, dark, ""], quiet, still, ["c", "?2031 h", "?2031 $ p", "?2031 l"])
    expect(steps.split(" / ").slice(0, 7)).toEqual([
      ...["?2031 $ p", "c", "?2031 h", "?2031 $ p", "?2031 l", "Switch the system to dark", "?2031 h"],
    ])
    expect(steps.match(/\?2031 [hl]/g)).toEqual(["?2031 h", "?2031 l", "?2031 h", "?2031 l"])
  })

  it("says how the app showed that it followed, and never that it doesn't know the mode", () => {
    const byGround = told("unsupported", none, quiet, follows)
    expect(byGround.saw).toBe("No report came, although the app changed its own background each time.")
    expect(byGround.received).toBe("The terminal sends no report when the system switches")
    expect(byGround.code).toBe("nothing")
    expect(byGround.expected, "the report of the switch to dark").toBe("ESC [ ?997;1 n")
    expect(byGround.steps).not.toContain("?996")
    const byAnswer = told("unsupported", none, ["1", "2", "1", "2"], still)
    expect(byAnswer.saw).toBe("No report came, although each time we asked, the app named the right theme.")
    expect(byAnswer.steps.match(/\?996/g)).toHaveLength(4)
  })

  it("refuses a result that its own reading contradicts", () => {
    expect(() => told("unsupported", none, quiet, still)).toThrow(/light\/dark reading/)
    expect(() => told("unsupported", ["", light, dark, ""], quiet, follows)).toThrow(/light\/dark reading/)
    expect(() => told("supported", ["", light, dark, light], quiet, follows)).toThrow(/light\/dark reading/)
  })
})

describe("ligatures: each pair against its characters drawn apart (#34529)", () => {
  const digest = (letter: string) => `sha256:${letter.repeat(64)}`
  const say = (status: string, together: readonly string[], font?: string) => {
    const row = (phase: string, from: number, letters: readonly string[], step: number) =>
      letters.map((letter, index) => ({ phase, column: from + index * step, digest: digest(letter) }))
    const pairs = together.map((letter, index) => ({
      ...{ phase: "target", column: 3 + Math.floor(index / 2) * 3 + (index % 2), digest: digest(letter) },
    }))
    const samples = [...row("first", 3, ["a", "b"], 3), ...row("second", 4, ["c", "d"], 3), ...pairs]
    const stored = {
      ...{ runId: "r", featureId: "extensions.font-ligatures", subjectKind: "app", os: "macos", status, writes: [] },
      ...{ frameKinds: ["pixels"], queries: [], exchangeExtra: {}, assertionType: "screenshot" },
      ...{ assertions: [{ kind: "positive", expected: "", observed: "{}" }] },
      callback: { samples, configuredLigatureFont: font },
    } as unknown as StoredEvidence
    return evidenceSentences(stored.featureId, evidenceFacts(stored))
  }

  it("counts the pairs, names the font, and refuses a result that the pictures contradict", () => {
    expect(say("supported", ["e", "f", "b", "d"], "JetBrains Mono")).toEqual([
      "Compared 2 pairs of characters with the same characters drawn apart, in JetBrains Mono, a font with ligatures.",
      "Only 1 of the 2 pairs looked different when drawn together.",
    ])
    expect(say("supported", ["a", "f", "b", "e"])[1]).toBe("All 2 pairs looked different when drawn together.")
    expect(say("unsupported", ["a", "c", "b", "d"])).toEqual([
      "Compared 2 pairs of characters with the same characters drawn apart.",
      "None of the pairs looked different when drawn together.",
    ])
    expect(() => say("supported", ["a", "c", "b", "d"])).toThrow(/don't fit/)
    expect(() => say("unsupported", ["e", "c", "b", "d"])).toThrow(/don't fit/)
  })

  it("notes the font-in-use check on a No with fontProof and refuses an unqualified fontProof (#34529 Piece 90)", () => {
    const row = (phase: string, from: number, letters: readonly string[], step: number) =>
      letters.map((letter, index) => ({ phase, column: from + index * step, digest: digest(letter) }))
    const pairs = ["a", "c", "b", "d"].map((letter, index) => ({
      phase: "target",
      column: 3 + Math.floor(index / 2) * 3 + (index % 2),
      digest: digest(letter),
    }))
    const samples = [...row("first", 3, ["a", "b"], 3), ...row("second", 4, ["c", "d"], 3), ...pairs]
    const withProof = (qualified: boolean, fontName = "JetBrains Mono") =>
      ({
        runId: "r",
        featureId: "extensions.font-ligatures",
        subjectKind: "app",
        os: "linux",
        status: "unsupported",
        writes: [],
        frameKinds: ["pixels"],
        queries: [],
        exchangeExtra: {},
        assertionType: "screenshot",
        assertions: [{ kind: "negative", expected: "", observed: "{}" }],
        callback: {
          samples,
          configuredLigatureFont: "JetBrains Mono",
          qualifiedLigatureFont: `${fontName} (${"a".repeat(64)})`,
          fontProof: { font: fontName, shapeMatch: { qualified } },
        },
      }) as unknown as StoredEvidence
    expect(evidenceSentences("extensions.font-ligatures", evidenceFacts(withProof(true)))).toEqual([
      "Compared 2 pairs of characters with the same characters drawn apart, in JetBrains Mono, a font with ligatures.",
      "None of the pairs looked different when drawn together. Another check showed that the font was in use.",
    ])
    expect(() => evidenceFacts(withProof(false))).toThrow(/shape match/)
    expect(() => evidenceFacts(withProof(true, "DejaVu Sans Mono"))).toThrow(/shape match/)
  })
})

describe("country flags in an app say how they were drawn (#34529)", () => {
  it("tells one character, one picture over two characters, and two letters apart", () => {
    const say = (status: string, expected: string) => {
      const stored = {
        ...{ runId: "r", featureId: "text.wide.emoji-flags", subjectKind: "app", os: "macos", status, writes: [] },
        ...{ frameKinds: ["pixels"], queries: [], exchangeExtra: {}, assertionType: "screenshot" },
        ...{ assertions: [{ kind: "positive", expected, observed: "{}" }], callback: {} },
      } as unknown as StoredEvidence
      return evidenceSentences(stored.featureId, evidenceFacts(stored))[1]
    }
    const one = "Each flag is a single drawing across two columns. Overwriting its second column clears both."
    const picture =
      "Each flag is one drawing across two columns. Overwriting its second column leaves the first letter."
    expect(say("supported", one)).toBe("Each flag was one drawing, and all of it went away.")
    expect(say("supported", picture)).toBe("Each flag was one drawing; its first letter stayed.")
    expect(say("unsupported", one)).toBe("Both flags began with the same drawing, the letter they share.")
  })
})

describe("shell marks read by a triple click say so (#34529)", () => {
  // cmux 0.65.2 on macOS, run 52930611889, shortened.
  const sample = (after: string, more: object = {}) => ({
    detail: { attempts: [{ selected: "xxxxxM 6" }, { selected: "M 6 end" }], protocol: "633" },
    unknown: { before: "xxxxxM 6", after: "xxxxxM 6" },
    handled: { before: "xxxxxM 6", after: "M 6 end", expected: "M 6 end" },
    target: { before: "xxxxxM 6", after, expected: "M 6 end" },
    ...more,
  })
  const say = (status: string, detail: object, feature = "osc633-d") => {
    const stored = {
      ...{ runId: "r", featureId: `extensions.${feature}`, subjectKind: "app", os: "macos", status, writes: [] },
      ...{ frameKinds: [], queries: [], exchangeExtra: {}, assertionType: "app-state" },
      ...{ assertions: [], callback: { reader: "state", detail } },
    } as unknown as StoredEvidence
    return evidenceSentences(stored.featureId, evidenceFacts(stored))
  }
  it("tells a mark that stopped the selection from one that didn't", () => {
    expect(say("supported", { samples: [sample("M 6 end"), sample("M 6 end")] })[1]).toBe(
      "Only the text after the mark was selected; with a made-up command, the text before it was too.",
    )
    const both = { samples: [sample("xxxxxM 6"), sample("xxxxxM 6")] }
    expect(say("unsupported", both)[1]).toBe(
      "The text before the mark was selected too; with the same mark as OSC 133, it wasn't.",
    )
    expect(say("unsupported", { readings: [both, both, both] })[0]).toBe(
      "Put each of the three marks into two lines, triple-clicked the text after it, and copied the selection.",
    )
  })
  // Ghostty 1.4.0 on Linux, run 0c0cde4739: measured before the test wrote the family's number down.
  it("reads the older record of an OSC 133 mark, which names no family", () => {
    const attempts = [{ selected: "xxxxxM 6" }, { selected: "M 6 end" }]
    const older = {
      samples: [sample("M 6 end", { detail: { attempts } }), sample("M 6 end", { detail: { attempts } })],
    }
    expect(say("supported", older, "osc133-b")).toEqual(
      say("supported", { samples: [sample("M 6 end"), sample("M 6 end")] }, "osc133-b"),
    )
    expect(() => say("supported", older)).toThrow("don't fit")
  })
  it("refuses a result its controls don't carry", () => {
    expect(() => say("supported", { samples: [sample("M 6 end"), sample("xxxxxM 6")] })).toThrow("don't fit")
    const dead = { handled: { before: "xxxxxM 6", after: "xxxxxM 6", expected: "M 6 end" } }
    expect(() => say("unsupported", { samples: [sample("xxxxxM 6", dead)] })).toThrow("don't fit")
    const loud = { unknown: { before: "xxxxxM 6", after: "M 6 end" } }
    expect(() => say("supported", { samples: [sample("M 6 end", loud)] })).toThrow("don't fit")
  })
  it("shows one triple click instead of four mouse commands", () => {
    const codes = ["ESC ]133;N BEL", "end", "ESC [ ?1000 h", "ESC [ ?1006 h", "ESC [ ?1006 l", "ESC [ ?1000 l"]
    const model = { steps: codes.map((code) => ({ words: "w", code })) } as never
    expect(selectedTextIsShown(model, ["triple-clicked the text after it"]).steps.map((step) => step.words)).toEqual([
      "Mark the start of a new prompt, to compare",
      "w",
      "Triple-click the text and copy it",
    ])
    expect(selectedTextIsShown(model, ["Read the cursor."])).toBe(model)
  })
})

describe("a color that is right, but not to the last digit (#34529)", () => {
  const say = (featureId: string, colorDecision: unknown, status = "supported") => {
    const stored = {
      ...{ runId: "r", featureId, subjectKind: "app", os: "macos", status, writes: [], callback: { colorDecision } },
      ...{ frameKinds: ["pixels"], queries: [], exchangeExtra: {}, assertionType: "screenshot" },
      ...{ assertions: [{ kind: "positive", expected: "", observed: "{}" }] },
    } as unknown as StoredEvidence
    return evidenceSentences(featureId, evidenceFacts(stored))
  }
  // iTerm2 3.7.10's images (run 52981003137) and Terminal 2.15's erased cells.
  const images = {
    ...{ ok: true, decidedBy: "nearest", found: { red: "#ff2500", blue: "#0533ff" } },
    references: { first: "#ff0000", second: "#0000ff", seed: "#fafafa", defaultBackground: "#fafafa" },
  }
  const erased = {
    ...{ ok: true, decidedBy: "nearest", found: "#68a46e" },
    references: { setBackground: "#6caa71", defaultBackground: "#212734", defaultCommandAfter: "#212734" },
  }

  it("names the color it saw and the one it should be", () => {
    for (const id of ["extensions.sixel", "extensions.iterm2-images"]) {
      expect(say(id, images)).toEqual([
        "Compared a red and a blue image with cells that have the same colors as their background.",
        "The app draws image colors slightly differently: red as #ff2500 instead of #ff0000, blue as #0533ff instead of #0000ff.",
      ])
    }
    expect(say("erase.el-with-attrs", erased)).toEqual([
      "Compared the erased cells with cells written on the same background color.",
      "The app draws erased cells in a slightly different shade, #68a46e instead of #6caa71.",
    ])
  })

  it("says it for reverse video too (Terminal 2.15, run 53015833521)", () => {
    const reversed = {
      ...{ ok: true, decidedBy: "nearest", found: { on: "#e6e6e6", off: "#212734" } },
      references: { swapped: "#dcdcdd", normal: "#212734" },
    }
    expect(say("modes.reverse-video", reversed)).toEqual([
      "Compared the background with reverse video on and with it off.",
      "On, the app draws it in #e6e6e6, almost the text's own color #dcdcdd, and off brings #212734 back.",
    ])
  })

  it("stays out of an exact match, and stops when a color is missing", () => {
    expect(say("extensions.sixel", { ...images, decidedBy: "exact" }).join(" ")).not.toContain("slightly")
    expect(() => say("extensions.sixel", { ...images, found: { red: "#ff2500" } })).toThrow(/without its two colors/)
  })
})

describe("Terminal's own prompt mark beside the command (#34529, run 53015833521)", () => {
  const row = (changed: boolean) => ({ beforeDigest: "sha256:a", afterDigest: changed ? "sha256:b" : "sha256:a" })
  const say = (status: string, marks: readonly boolean[]) => {
    const [ownStart, ownEnd, targetRow1, targetRow2, unknown] = marks.map(row)
    const stored = {
      ...{ runId: "r", featureId: "extensions.osc133-a", subjectKind: "app", os: "macos", status, writes: [] },
      ...{ callback: { ownStart, ownEnd, targetRow1, targetRow2, unknown }, frameKinds: ["pixels"], queries: [] },
      ...{ exchangeExtra: {}, assertionType: "screenshot" },
      ...{ assertions: [{ kind: "negative", expected: "", observed: "{}" }] },
    } as unknown as StoredEvidence
    return evidenceSentences("extensions.osc133-a", evidenceFacts(stored))[1]
  }

  it("says whether the command left the same mark", () => {
    expect(say("unsupported", [true, true, false, false, false])).toBe(
      "The app's own marks showed up both times, but this command left none.",
    )
    expect(say("supported", [true, true, true, true, false])).toBe(
      "All four lines got the same mark, and a made-up command left none.",
    )
  })

  it("stops where the marks don't fit the result", () => {
    for (const marks of [
      [true, false, false, false, false],
      [true, true, true, false, false],
      [true, true, false, false, true],
    ]) {
      expect(() => say("unsupported", marks)).toThrow(/prompt marks that don't fit/)
    }
  })
})

describe("reverse wrap marks the question that decided (#34529)", () => {
  const reads = (rows: string, extra: object) =>
    JSON.stringify({
      measured: rows.split(" ").map((at, i) => {
        const [row, col] = at.split(";").map(Number)
        const steps = "home wrapped reverted rewrapped held hard-break-set hard-reverted hard-break-reset hard-held"
        return { step: steps.split(" ")[i], report: { row, col } }
      }),
      hardRows: [5, 6],
      ...extra,
    })
  const card = (tone: "ok" | "no") =>
    ({
      steps: Array.from({ length: 9 }, () => [
        { words: "Backspace", code: "BS" },
        { words: "Ask where the cursor is", code: "ESC [ 6 n" },
      ]).flat(),
      verdict: { tone, text: "x" },
      expected: { words: "e", code: "ESC [ 1;80 R" },
      received: { words: "r", code: "ESC [ 1;80 R" },
    }) as unknown as Parameters<typeof reverseWrapMarksWhatDecided>[0]
  const marked = (model: ReturnType<typeof card>) =>
    model.steps.filter((step) => step.words.startsWith("Ask")).map((step) => step.result ?? step.words.slice(24))

  it("over the line break when only that one told the modes apart", () => {
    const iterm2 = reads("1;1 2;2 1;80 2;2 1;80 6;1 5;80 6;1 6;1", { decidedBy: "line break" })
    const model = reverseWrapMarksWhatDecided(card("ok"), "cursor.reverse-wrap", iterm2)
    expect(marked(model)[6]).toBe("pass")
    expect(marked(model).filter((mark) => mark === "pass")).toHaveLength(1)
    expect(marked(model)[8]).toBe("→ “At 6;1”")
    expect([model.expected?.code, model.received?.code]).toEqual(["ESC [ 5;80 R", "ESC [ 5;80 R"])
  })

  it("at the wrapped line when the mode decided there, and with the mode off when that broke the rule", () => {
    const both = reads("1;1 2;2 1;80 2;2 2;1 6;1 5;80 6;1 6;1", { decidedBy: "both" })
    expect(marked(reverseWrapMarksWhatDecided(card("ok"), "cursor.reverse-wrap", both))[2]).toBe("pass")
    const terminal = reads("1;1 2;2 1;120 2;2 1;120 6;1 6;1 6;1 6;1", {})
    const model = reverseWrapMarksWhatDecided(card("no"), "cursor.reverse-wrap", terminal)
    expect(marked(model)[4]).toBe("fail")
    expect(model.received?.code).toBe("ESC [ 1;120 R")
  })

  // @failure Library runs of Dec 31 stopped the site build, and a cursor that stayed in row 2 was said to have gone back.
  it("in a library's run, which counts rows from 0 and asks no questions", () => {
    const at = (row: number, col: number) => ({ row, col })
    const library = (cursor: object, held: object, decidedBy?: string) =>
      JSON.stringify({ cols: 80, cursor, held, hardRows: [5, 6], ...(decidedBy && { decidedBy }) })
    const model = (tone: "ok" | "no") => {
      const codes = ["ESC [ ?45 h", "BS BS", "ESC [ ?45 l", "BS BS", "ESC [ ?45 h", "BS", "ESC [ ?45 l", "BS"]
      const steps = codes.map((code, i) => ({ words: code, code, ...(i === 4 && { result: "pass" }) }))
      return { ...card(tone), steps } as ReturnType<typeof card>
    }
    const read = (tone: "ok" | "no", stored: string) => {
      const named = reverseWrapNamesItsFailure(model(tone), "cursor.reverse-wrap", stored)
      const done = reverseWrapMarksWhatDecided(named, "cursor.reverse-wrap", stored)
      return [done.received?.words, ...done.steps.flatMap((step, i) => (step.result ? [`${i} ${step.result}`] : []))]
    }
    // vt100-rust 0.18.1 stays in row 2 with the mode on; Kitty 0.51.1 goes back with it off too.
    expect(read("no", library(at(1, 0), at(1, 0)))).toEqual(["r", "1 fail"])
    expect(read("no", library(at(0, 79), at(0, 79)))).toEqual([
      "The cursor went back to row 1, column 80, although reverse wrap is off",
      "3 fail",
    ])
    expect(read("ok", library(at(0, 79), at(1, 0), "both"))).toEqual(["r", "1 pass"])
    expect(read("ok", library(at(0, 79), at(0, 79), "line break"))).toEqual(["r", "5 pass"])
  })

  it("leaves older runs and a card with other questions alone", () => {
    const old = card("ok")
    expect(reverseWrapMarksWhatDecided(old, "cursor.reverse-wrap", '{"measured":[]}')).toBe(old)
    const short = { ...old, steps: old.steps.slice(2) }
    const full = reads("1;1 2;2 1;80 2;2 2;1 6;1 5;80 6;1 6;1", { decidedBy: "both" })
    expect(reverseWrapMarksWhatDecided(short, "cursor.reverse-wrap", full)).toBe(short)
  })
})

// Zellij 0.46.1, run 34529-watching-134: the general words named the wrong step or left out what was drawn (#34529).
describe("a multiplexer's card marks the step that decided and says what came instead", () => {
  const card = (feature: string, tone: string, codes: readonly string[], stored: string, checks: string) =>
    runSentence(
      {
        steps: codes.map((code, index) => ({
          num: index + 1,
          code,
          words: "",
          ...(index === 0 && { result: "pass" }),
        })),
        ...{ expected: { words: "" }, received: { words: "general words" }, verdict: { tone } },
      } as never,
      ...([feature, "mux", stored, checks] as const),
    )
  const marked = (model: ReturnType<typeof card>) => model.steps.filter((step) => step.result).map((step) => step.code)

  it("names the one capability that was answered", () => {
    const codes = ["ESC P+q544e ESC \\", "ESC [ c", "ESC P+q436f ESC \\", "ESC P+q4d73 ESC \\"]
    const model = card(
      "device.xtgettcap",
      "ok",
      codes,
      "",
      "complete XTGETTCAP status 1 for Ms with even-length hex value and ST",
    )
    expect(marked(model)).toEqual(["ESC P+q4d73 ESC \\"])
    expect(model.received?.words).toBe("The multiplexer answers with the value for Ms (clipboard)")
    expect(marked(card("device.xtgettcap", "ok", codes, "", "complete XTGETTCAP status 1 for TN"))).toEqual([codes[0]])
  })

  it("marks auto-wrap where it is turned on, not at the question before it", () => {
    const codes = ["ESC [ c", "ESC [ ?7 l", "WWW", "ESC [ ?7 h", "WWW", "ESC [ ?7 h"]
    const checks = "the overflow character wraps only with DECAWM set and stops wrapping after reset"
    expect(card("modes.auto-wrap", "ok", codes, "", checks).steps.findIndex((step) => step.result)).toBe(3)
  })

  it("says that characters were inserted only when the run saw that", () => {
    const seen = 'equal to the alternative paint "characters were inserted instead of moving the text to the left"'
    expect(card("editing.sl", "no", [], seen, "").received?.words).toContain("inserts characters instead")
    expect(card("editing.sl", "no", [], "Those cells changed", "").received?.words).toBe("general words")
  })
})

describe("Piece 70: cards for the five new picture tests (#34529)", () => {
  const digest = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`
  const forbidden = /\b(?:stream|frames?|driver|DECRPM)\b/i

  const storedFor = (
    featureId: string,
    status: "supported" | "unsupported",
    callback: unknown,
    assertionType: "screenshot" | "buffer_state" = "screenshot",
    expected = "",
  ): StoredEvidence =>
    ({
      runId: "0".repeat(32),
      featureId,
      subjectKind: "term",
      os: "macos",
      status,
      frameKinds: assertionType === "screenshot" ? ["pixels"] : [],
      writes: [],
      queries: [],
      assertionType,
      assertions: [
        { kind: status === "supported" ? "positive" : "negative", expected, observed: JSON.stringify(callback) },
      ],
      callback,
      exchangeExtra: {},
    }) as unknown as StoredEvidence

  const fullCard = (
    featureId: string,
    status: "supported" | "unsupported",
    callback: unknown,
    expected: string,
    writes: readonly string[],
    assertionType: "screenshot" | "buffer_state" = "screenshot",
    queries: readonly object[] = [],
  ) => {
    const evidence = evidenceSentences(
      featureId,
      evidenceFacts(storedFor(featureId, status, callback, assertionType, expected)),
    )
    const model = buildCardModel({
      status,
      featureId,
      featureName: featureId,
      shortSubjectName: "Terminal",
      subjectKind: "term",
      os: "macos",
      assertionType,
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: evidence,
      hasPicture: assertionType === "screenshot",
      exchange: {
        status,
        evidence,
        writes,
        events: [
          ...writes.map((sequence) => ({ kind: "write", sequence })),
          ...queries.map((q) => ({ kind: "query", ...q })),
        ],
        assertions: [
          { kind: status === "supported" ? "positive" : "negative", expected, observed: JSON.stringify(callback) },
        ],
      },
    } as never)
    return { evidence, model }
  }

  it("1. extensions.osc555-flash rapid pictures: Yes, No, step mark, and refusal on bad controls", () => {
    const expected =
      "OSC 555 flashes the window and returns by itself in all three rounds while made-up OSC 7999 leaves the window unchanged"
    const rounds = (flashed: boolean) =>
      [1, 2, 3].map((round) => ({
        round,
        ownFlashBeforeSeen: true,
        ownFlashBeforeReturned: true,
        ownFlashAfterSeen: true,
        ownFlashAfterReturned: true,
        osc7999PositionAnswered: true,
        osc7999Changed: false,
        osc555PositionAnswered: true,
        osc555Changed: flashed,
        osc555Returned: true,
        unknownFrames: 0,
      }))
    const base = {
      permission: true,
      promptDetected: false,
      streamStopped: false,
      reader: "scstream-osc555",
      maxGapMs: 21,
    }
    const writes = ["\x1b[?1049h", "\x1b]7999\x1b\\", "\x1b]555\x1b\\", "\x1b[?1049l"]

    const yes = fullCard(
      "extensions.osc555-flash",
      "supported",
      { ...base, effectRef: digest("e"), rounds: rounds(true) },
      expected,
      writes,
    )
    expect(yes.evidence.join(" ")).not.toMatch(forbidden)
    expect(yes.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(yes.evidence[1]).toContain("flashed and returned by itself after OSC 555")
    expect(yes.model.received?.words).toBe("The screen flashes and returns by itself")
    expect(yes.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC ]555 ESC \\")

    const no = fullCard("extensions.osc555-flash", "unsupported", { ...base, rounds: rounds(false) }, expected, writes)
    expect(no.evidence.join(" ")).not.toMatch(forbidden)
    expect(no.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(no.evidence[1]).toContain("stayed unchanged after OSC 555")
    expect(no.evidence[1]).toContain("our own brief flash showed before and after")
    expect(no.model.received?.words).toBe("The window stays unchanged after OSC 555")
    expect(no.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC ]555 ESC \\")

    expect(() =>
      evidenceFacts(
        storedFor("extensions.osc555-flash", "unsupported", { ...base, maxGapMs: 55, rounds: rounds(false) }),
      ),
    ).toThrow(/flash reading/)
    expect(() =>
      evidenceFacts(
        storedFor("extensions.osc555-flash", "unsupported", {
          ...base,
          rounds: rounds(false).map((r, i) => (i === 0 ? { ...r, ownFlashAfterSeen: false } : r)),
        }),
      ),
    ).toThrow(/flash reading/)
  })

  it("2. modes.decsclm rapid pictures: Yes, No without mode name, No naming mode 4, and refusal", () => {
    const expected =
      "With mode 4 on, at least two pictures in every pair show the nine lines between the old and new places, and with mode 4 off none does"
    const trials = (onMid: number) =>
      [
        [1, false],
        [1, true],
        [2, true],
        [2, false],
        [3, false],
        [3, true],
      ].map(([pair, modeOn]) => ({
        pair,
        modeOn,
        startedAtOld: true,
        reachedNew: true,
        posBeforeAnswered: true,
        posAfterAnswered: true,
        intermediateFrames: modeOn ? onMid : 0,
        unknownFrames: 0,
      }))
    const base = {
      reader: "scstream-smooth-scroll",
      permission: true,
      promptDetected: false,
      streamStopped: false,
      glidedWithModeOff: false,
      maxJumpGapMs: 20,
      snapshot: null as number | null,
      snapshotEndAnswered: true,
      afterSet: null as number | null,
      afterSetEndAnswered: true,
    }
    const writes = ["\x1b[?4h", "\x1b[?4l", "\x1b[?4h"]

    const yes = fullCard(
      "modes.decsclm",
      "supported",
      { ...base, midOnRef: digest("m"), trials: trials(3) },
      expected,
      writes,
    )
    expect(yes.evidence.join(" ")).not.toMatch(forbidden)
    expect(yes.model.received?.words).toBe("With mode 4 on, the text scrolls smoothly")
    expect(yes.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ ?4 h")

    const noPlain = fullCard("modes.decsclm", "unsupported", { ...base, trials: trials(0) }, expected, writes)
    expect(noPlain.evidence.join(" ")).not.toMatch(forbidden)
    expect(noPlain.evidence[1]).not.toContain("names the mode")
    expect(noPlain.model.received?.words).toBe("The text jumps, with the mode on just as without it")

    const noNamed = fullCard(
      "modes.decsclm",
      "unsupported",
      { ...base, snapshot: 2, afterSet: 1, trials: trials(0) },
      expected,
      writes,
      "screenshot",
      [{ sequence: "\x1b[?4$p", reason: "reply", raw: "\x1b[?4;1$y", match: ["\x1b[?4;1$y"] }],
    )
    expect(noNamed.evidence.join(" ")).not.toMatch(forbidden)
    expect(noNamed.evidence[1]).toContain("the app names the mode when asked, but does nothing with it")
    expect(noNamed.model.received?.words).toBe(
      "The text jumps, with the mode on just as without it; the app names the mode, but does nothing with it",
    )
    expect(noNamed.model.received?.modeValue).toBeUndefined()
    expect(noNamed.model.expected?.codeNote).toBe("Compared picture by picture, with the mode on and off")

    expect(() =>
      evidenceFacts(storedFor("modes.decsclm", "unsupported", { ...base, maxJumpGapMs: 45, trials: trials(0) })),
    ).toThrow(/smooth-scroll reading/)
  })

  it("3. modes.synchronized-output rapid pictures: Yes with self-release ~150 ms, Yes held over 1s, No, and refusal", () => {
    const expected =
      "In all three rounds (round 2 held first), paint stays off screen across the held wait (min(300 ms, T/2) >= 2x slowest control, >= 3 pictures) and appears after CSI ? 2026 l at least 40 ms before T"
    const roundsYes = [1, 2, 3].map((round) => ({
      round,
      heldFirst: round === 2,
      controlLatencyMs: 25.1,
      controlSettled: true,
      controlCleared: true,
      heldDurationMs: 76,
      heldFrameCount: 4,
      heldShowedMarker: false,
      heldFirstMarkerMs: null,
      heldGapMs: 17.5,
      releasedShowedMarker: true,
      releasedFromPaintMs: 95.4,
      releasedSettled: true,
      heldCleared: true,
      unknownFrames: 0,
      allPositionsAnswered: true,
    }))
    // Exact round shape from real Terminal run macos-terminal-app-53039990273-1/run.json.
    const roundsNo = [
      {
        round: 1,
        heldFirst: false,
        controlLatencyMs: 47.12,
        heldFirstMarkerMs: 38.73,
        heldGapMs: 16.92,
        releasedFromPaintMs: 213.72,
      },
      {
        round: 2,
        heldFirst: true,
        controlLatencyMs: 49.21,
        heldFirstMarkerMs: 39.83,
        heldGapMs: 17.39,
        releasedFromPaintMs: 215.21,
      },
      {
        round: 3,
        heldFirst: false,
        controlLatencyMs: 42.34,
        heldFirstMarkerMs: 50.72,
        heldGapMs: 17.29,
        releasedFromPaintMs: 207.28,
      },
    ].map((r) => ({
      ...r,
      controlSettled: true,
      controlCleared: true,
      heldDurationMs: 201,
      heldFrameCount: 12,
      heldShowedMarker: true,
      releasedShowedMarker: true,
      releasedSettled: true,
      heldCleared: true,
      unknownFrames: 0,
      allPositionsAnswered: true,
    }))
    const base = {
      reader: "scstream-sync-output",
      permission: true,
      promptDetected: false,
      streamStopped: false,
      snapshot: null as number | null,
      snapshotEndAnswered: true,
    }
    const writes = ["X", "\x1b[?2026hX", "\x1b[?2026l"]

    const yes150 = fullCard(
      "modes.synchronized-output",
      "supported",
      { ...base, selfReleaseProbeMs: 152, releasedRef: digest("r"), rounds: roundsYes },
      expected,
      writes,
    )
    expect(yes150.evidence.join(" ")).not.toMatch(forbidden)
    expect(yes150.evidence[1]).toContain("left open, the app lets go by itself after about 150 ms.")
    expect(yes150.model.received?.words).toBe("Output stays hidden until synchronized output is turned off")
    expect(yes150.model.received?.codeNote).toBe("If the mode stays on, the output appears by itself after about 150 ms")
    expect(yes150.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ ?2026 h")

    const yesLong = fullCard(
      "modes.synchronized-output",
      "supported",
      { ...base, selfReleaseProbeMs: null, releasedRef: digest("r"), rounds: roundsYes },
      expected,
      writes,
    )
    expect(yesLong.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(yesLong.evidence[1]).toBe(
      "The block stayed hidden while the mode was on and appeared once it was turned off, all three times.",
    )

    const no = fullCard(
      "modes.synchronized-output",
      "unsupported",
      { ...base, selfReleaseProbeMs: 31, rounds: roundsNo },
      expected,
      writes,
    )
    expect(no.evidence.join(" ")).not.toMatch(forbidden)
    expect(no.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(no.model.received?.words).toBe("The output appears before synchronized output is turned off")

    // Piece 82 Point 2: measureSeries (helpers.ts:2915-3115, 899102ad23) takes two frames per phase
    // (control, control cleared, released) and accepts either frame (.some), while keeping held frames strict.
    const box = { x: 1, y: 1, w: 8, h: 16 }
    const seriesReads = (heldLocated: readonly (typeof box | null)[], releasedLocated: readonly (typeof box | null)[]) => [
      { phase: "baseline", ref: "r0", requestedMs: 0, capturedMs: 10, returnedMs: 15, located: null },
      { phase: "control", ref: "r1", requestedMs: 20, capturedMs: 25, returnedMs: 40, located: null },
      { phase: "control", ref: "r2", requestedMs: 30, capturedMs: 45, returnedMs: 55, located: box },
      { phase: "control cleared", ref: "r3", requestedMs: 60, capturedMs: 65, returnedMs: 75, located: box },
      { phase: "control cleared", ref: "r4", requestedMs: 70, capturedMs: 80, returnedMs: 90, located: null },
      ...heldLocated.map((located, i) => ({
        phase: "held",
        ref: `h${i}`,
        requestedMs: 100 + i * 30,
        capturedMs: 110 + i * 30,
        returnedMs: 120 + i * 30,
        located,
      })),
      ...releasedLocated.map((located, i) => ({
        phase: "released",
        ref: `rel${i}`,
        requestedMs: 160 + i * 10,
        capturedMs: 165 + i * 20,
        returnedMs: 175 + i * 20,
        located,
      })),
    ]
    const seriesBase = {
      snapshot: 2,
      cell: { row: 1, col: 1 },
      rgb: [255, 0, 0],
      form: "basic",
      controlLatencyMs: 25,
      controlLatencyBasis: "capturedAt",
      afterRestore: 2,
      writes: [{ phase: "held", atMs: 100, bytes: "\x1b[?2026hX" }],
    }
    const seriesYes = fullCard(
      "modes.synchronized-output",
      "supported",
      { ...seriesBase, reads: seriesReads([null, null], [null, box]) },
      "a no-set paint shows, the same paint after DECSET 2026 stays off every frame for longer than the control took, and DECRST 2026 shows it with the control's footprint",
      ["\x1b[?2026h", "\x1b[?2026l"],
    )
    expect(seriesYes.model.expected?.words).toBe("Output stays hidden until synchronized output is turned off")
    expect(seriesYes.model.received?.words).toBe("Output stays hidden until synchronized output is turned off")
    expect(seriesYes.evidence).toEqual([
      "Drew a colored cell without synchronized output and again with synchronized output turned on.",
      "The cell stayed hidden while the mode was on and appeared once it was turned off.",
    ])

    const seriesNo = fullCard(
      "modes.synchronized-output",
      "unsupported",
      { ...seriesBase, reads: seriesReads([box, box], [null, box]) },
      "The new paint stays hidden until release",
      ["\x1b[?2026h", "\x1b[?2026l"],
    )
    expect(seriesNo.model.received?.words).toBe("The output appears before synchronized output is turned off")

    // Refusals: held shows paint on a Yes, or neither released/control frame shows the sentinel.
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "supported", {
          ...seriesBase,
          reads: seriesReads([box, box], [null, box]),
        }),
      ),
    ).toThrow(/basic synchronized-output reads/)
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "supported", {
          ...seriesBase,
          reads: seriesReads([null, null], [null, null]),
        }),
      ),
    ).toThrow(/basic synchronized-output reads/)

    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "unsupported", {
          ...base,
          snapshot: 2,
          selfReleaseProbeMs: 30,
          rounds: roundsNo,
        }),
      ),
    ).toThrow(/synchronized-output reading/)
  })

  it("3b. Piece 81.2: Windows Console modes.synchronized-output No from 1bae72a50b grader over run 53055755607 stored frames", () => {
    const expected =
      "In all three rounds (round 2 held first), paint stays off screen across the held wait (min(300 ms, T/2) >= 2x slowest control, >= 3 pictures) and appears after CSI ? 2026 l at least 40 ms before T"
    const writes = ["\x1b[?25l\x1b[?2026l\x1b[0m\x1b[2J\x1b[H", "\x1b[?2026hX", "\x1b[?2026l"]
    // Produced verbatim by running gradeMacSyncOutputStream (1bae72a50b / edbc6fef4f) over the stored 144 frames
    // and callLog moments of win32-conhost run 53055755607 with an invented 2nd after-flash try that catches the flash.
    const graded53055755607 = {
      reader: "win32-printwindow-sync-output",
      permission: true,
      promptDetected: false,
      streamStopped: false,
      requireFlashChecks: true,
      flashBefore: {
        tryNumber: 1,
        sentMs: 127,
        flashEndMs: 193,
        clearSentMs: 193,
        clearPosAnswered: true,
        clearEndMs: 360,
        caught: true,
      },
      flashAfter: {
        tryNumber: 2,
        sentMs: 5035,
        flashEndMs: 5085,
        clearSentMs: 5085,
        clearPosAnswered: true,
        clearEndMs: 5240,
        caught: true,
      },
      flashBeforeTries: [
        {
          tryNumber: 1,
          sentMs: 127,
          flashEndMs: 193,
          clearSentMs: 193,
          clearPosAnswered: true,
          clearEndMs: 360,
          caught: true,
        },
      ],
      flashAfterTries: [
        {
          tryNumber: 1,
          sentMs: 4796,
          flashEndMs: 4872,
          clearSentMs: 4872,
          clearPosAnswered: true,
          clearEndMs: 5031,
          caught: false,
        },
        {
          tryNumber: 2,
          sentMs: 5035,
          flashEndMs: 5085,
          clearSentMs: 5085,
          clearPosAnswered: true,
          clearEndMs: 5240,
          caught: true,
        },
      ],
      ownershipChecks: [
        { ok: true, step: "before series" },
        { ok: true, step: "after series" },
      ],
      snapshot: 0,
      snapshotEndAnswered: true,
      selfReleaseProbeMs: 43.22,
      selfReleaseLabel: "40",
      selfReleaseNote: "Windows Console shows held output after about 40 ms even without the end.",
      slowestControlMs: 133,
      roundHeldWaitMs: 200,
      maxHeldGapMs: 78.27,
      worstAppearedMs: 60.44,
      maxFrameGapMs: 89.99,
      blankRef: "sha256:a783aeec47d0d9c65ba2e04a8f4e5d770eefdc61476a8fdf484e4203604c2c64",
      controlRef: "sha256:0444d504f3444b5920e5fa458c581441c6e732f4c1cecaf569849ec1f0b04b8e",
      heldRef: "sha256:0444d504f3444b5920e5fa458c581441c6e732f4c1cecaf569849ec1f0b04b8e",
      frameCount: 147,
      rounds: [
        {
          round: 1,
          heldFirst: false,
          controlLatencyMs: 133,
          controlSettled: true,
          controlCleared: true,
          heldDurationMs: 234,
          heldFrameCount: 6,
          heldShowedMarker: true,
          heldFirstMarkerMs: 29.89,
          heldGapMs: 61.39,
          releasedShowedMarker: true,
          releasedFromPaintMs: 278.64,
          releasedSettled: true,
          heldCleared: true,
          unknownFrames: 0,
          allPositionsAnswered: true,
        },
        {
          round: 2,
          heldFirst: true,
          controlLatencyMs: 76.17,
          controlSettled: true,
          controlCleared: true,
          heldDurationMs: 203,
          heldFrameCount: 6,
          heldShowedMarker: true,
          heldFirstMarkerMs: 60.44,
          heldGapMs: 60.29,
          releasedShowedMarker: true,
          releasedFromPaintMs: 216.61,
          releasedSettled: true,
          heldCleared: true,
          unknownFrames: 0,
          allPositionsAnswered: true,
        },
        {
          round: 3,
          heldFirst: false,
          controlLatencyMs: 56.61,
          controlSettled: true,
          controlCleared: true,
          heldDurationMs: 221,
          heldFrameCount: 6,
          heldShowedMarker: true,
          heldFirstMarkerMs: 44.35,
          heldGapMs: 78.27,
          releasedShowedMarker: true,
          releasedFromPaintMs: 280.36,
          releasedSettled: true,
          heldCleared: true,
          unknownFrames: 0,
          allPositionsAnswered: true,
        },
      ],
    }

    const card = fullCard("modes.synchronized-output", "unsupported", graded53055755607, expected, writes)
    expect(card.evidence.join(" ")).not.toMatch(/\b(marker|round|rounds|stream)\b/i)
    expect(card.evidence[1]).toBe(
      "The output appears at once, although the program asked the terminal to hold it back.",
    )
    expect(card.model.received?.words).toBe(
      "The output appears at once, although the program asked the terminal to hold it back",
    )
    expect(card.model.expected?.codeNote).toBe("Watched three times, with the mode on and off")
    expect(card.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ ?2026 h")

    // Refusals: missing caught flash, "not read" selfReleaseLabel, worstAppearedMs > 100, or snapshot === 2.
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "unsupported", {
          ...graded53055755607,
          flashAfterTries: [graded53055755607.flashAfterTries[0]],
        }),
      ),
    ).toThrow(/Windows synchronized-output reading/)
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "unsupported", {
          ...graded53055755607,
          selfReleaseLabel: "not read",
        }),
      ),
    ).toThrow(/Windows synchronized-output reading/)
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "unsupported", {
          ...graded53055755607,
          worstAppearedMs: 101,
        }),
      ),
    ).toThrow(/Windows synchronized-output reading/)
    expect(() =>
      evidenceFacts(
        storedFor("modes.synchronized-output", "unsupported", {
          ...graded53055755607,
          snapshot: 2,
        }),
      ),
    ).toThrow(/Windows synchronized-output reading/)
  })

  it("4. extensions.osc7-cwd Warp new tabs: Yes, No, 4 steps with OSC 7 command, and refusal", () => {
    const base = {
      reader: "warp-new-tab-osc7",
      programFolderUnchanged: "yes",
      allStepsOurTabActive: true,
      allTabsClosedBySighup: true,
      sameAsOurTab: "yes",
      control: "start folder",
      unknown: "start folder",
    }
    const yes = fullCard(
      "extensions.osc7-cwd",
      "supported",
      { ...base, targetA: "A", targetB: "B" },
      "A new Warp tab starts in the folder set by OSC 7 (both A and B); the control tab and made-up OSC 7654 stay in the start folder.",
      [],
      "buffer_state",
    )
    expect(yes.evidence.join(" ")).not.toMatch(forbidden)
    expect(yes.model.received?.words).toBe("A new tab starts in the folder we sent")
    expect(yes.model.steps.map((s) => s.code)).toEqual([
      "",
      "ESC ]7654;file://<host>/… BEL",
      "ESC ]7;file://<host>/… BEL",
      "ESC ]7;file://<host>/… BEL",
    ])
    expect(yes.model.steps[3]?.result).toBe("pass")

    const no = fullCard(
      "extensions.osc7-cwd",
      "unsupported",
      { ...base, targetA: "start folder", targetB: "start folder" },
      "A new Warp tab stayed in the start folder after OSC 7 for both A and B.",
      [],
      "buffer_state",
    )
    expect(no.model.received?.words).toBe("New tabs stay in the start folder")
    expect(no.model.steps[3]?.result).toBe("fail")

    expect(() =>
      evidenceFacts(
        storedFor(
          "extensions.osc7-cwd",
          "unsupported",
          { ...base, sameAsOurTab: "no", targetA: "start folder", targetB: "start folder" },
          "buffer_state",
        ),
      ),
    ).toThrow(/new-tab folder reading/)
  })

  it("5. modes.decsscls Terminal scroll rate: Yes and No put the mark on the first slow speed, not cleanup", () => {
    const writes = ["\x1b[?4h", "\x1b[9 p", "line 1", "\x1b[0 p", "line 1", "\x1b[0 p", "\x1b[?4l"]
    const base = {
      controlChanged: false,
      controlLooks: 3,
      targetChanged: true,
      targetFirstBandElapsedMs: 2056,
      throttledDurationMs: 3889,
      lines: 64,
      marker: { settledRow: 22, control: [true, true], target: [true, true] },
    }
    const no = fullCard(
      "modes.decsscls",
      "unsupported",
      base,
      "The marker band was already at its settled row in the target's first band capture",
      writes,
    )
    expect(no.evidence.join(" ")).not.toMatch(forbidden)
    expect(no.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(no.model.received?.words).toBe("The scroll doesn’t slow to the chosen speed")
    const noSlowSteps = no.model.steps.filter((s) => s.code === "ESC [ 0 SP p")
    expect(noSlowSteps[0]?.result).toBe("fail")
    expect(noSlowSteps[1]?.result).toBeUndefined()

    const yes = fullCard(
      "modes.decsscls",
      "supported",
      { ...base, marker: { settledRow: 22, control: [true, true], target: [false, true] } },
      "The marker band reached its settled row between the two target frames",
      writes,
    )
    expect(yes.evidence.join(" ")).not.toMatch(forbidden)
    expect(yes.evidence.join(" ")).not.toMatch(/\bms\b/)
    expect(yes.model.received?.words).toBe("The scroll slows to the chosen speed")
    const yesSlowSteps = yes.model.steps.filter((s) => s.code === "ESC [ 0 SP p")
    expect(yesSlowSteps[0]?.result).toBe("pass")
    expect(yesSlowSteps[1]?.result).toBeUndefined()
  })

  it("6. Warp mouse-wheel history (5 rows from Piece 68): viewport-hold-output, accumulate, total-lines, alt-screen, erase.screen.scrollback", () => {
    const route =
      "hosted warp v0.2026.12.09.08.19.stable_01 mouse wheel over owned window (button 4/5 CGEvent, no keys, no clicks)"

    // 6a. scrollback.viewport-hold-output (Yes, No snapped, No followed)
    const holdExpected =
      "ordinary and synchronized output preserve the held view; snapping or following output does not"
    const holdWrites = ["abcd-g001", "abcd-o001"]
    // Copied from Warp's run 53053762149: the two bottom pictures differ in the scrollbar alone.
    const holdYes = fullCard(
      "scrollback.viewport-hold-output",
      "supported",
      {
        route,
        phases: [
          {
            phase: "ordinary",
            controlShift: 3,
            before: "sha256:800eaaebacfd6e625ea7fff749d959e1e7c873dc714f5334a368310f65d730d6",
            bottom: "sha256:70e32c5669f5a7b86a89fad5d84e2036a62409c73dc21e2fe2ebec5d53baaff2",
            restored: "sha256:782abb42b320c9fe26b33d781e26a8e6b38788e8e4a119c8f1984ef858ca409d",
            shift: 4,
            held: "sha256:a3aae21556618e796c0194134fb646430a8a17b30430bc5416382bbd608c7dd7",
            reference: "sha256:a32491dc71cd5b48d6ee05f3d1fbff6e0abdecce0d9672315f58086fe9ec4e6f",
          },
          {
            phase: "synchronized",
            controlShift: 3,
            before: "sha256:d6fa9febdcec428f5e3f6c5f535013b3e43f21c0e081d80d544663b0894a48f3",
            bottom: "sha256:a1d64dffc1a4f66e04983273315538010c79aa9c100abb66d950ac3ec2abd480",
            restored: "sha256:83bffdf38bcb6d84df0fec946b57639f164dc9a9d84c52b1ee9d130d395dce2c",
            shift: 4,
            held: "sha256:2ae406ee9cceba9615ff17f94d367bee55b7348c22d62d61890895512284222d",
            reference: "sha256:cf29b9e1603a41fb8f51febc0f42ad51e21a307d0b3a997f8a2cd5980a6f0164",
          },
        ],
      },
      holdExpected,
      holdWrites,
    )
    expect(holdYes.evidence.join(" ")).not.toMatch(forbidden)
    expect(holdYes.evidence[0]).toContain("mouse wheel")
    expect(holdYes.model.received?.words).toBe("The view stays in place")

    const holdSnap = fullCard(
      "scrollback.viewport-hold-output",
      "unsupported",
      {
        route,
        phases: [
          {
            phase: "ordinary",
            controlShift: 10,
            before: digest("b1"),
            bottom: digest("bot1"),
            restored: digest("bot1"),
            outcome: "snapped",
            held: [digest("bot1"), digest("bot1")],
          },
        ],
      },
      holdExpected,
      holdWrites,
    )
    expect(holdSnap.evidence[1]).toContain("jumped back to the bottom")
    expect(holdSnap.model.received?.words).toBe("The view jumps back down as soon as a new line is printed")

    const holdFollow = fullCard(
      "scrollback.viewport-hold-output",
      "unsupported",
      {
        route,
        phases: [
          {
            phase: "synchronized",
            controlShift: 10,
            before: digest("b1"),
            bottom: digest("bot1"),
            restored: digest("bot1"),
            shift: 10,
            held: digest("f1"),
            reference: digest("r1"),
          },
        ],
      },
      holdExpected,
      holdWrites,
    )
    expect(holdFollow.evidence[1]).toContain("moved down one line with the new output inside a synchronized update")
    expect(holdFollow.model.received?.words).toBe("The view moves with new output instead of staying in place")

    // 6b & 6c. scrollback.accumulate and scrollback.total-lines (Yes — names lines read back & end not reached)
    const readBackExpected = "a line written more than one screen above the bottom is seen again after the wheel"
    const readBackCb = {
      shift: 12,
      readBackLines: 12,
      endOfHistoryReached: false,
      route,
      held: digest("h"),
      reference: digest("r"),
    }
    const acc = fullCard("scrollback.accumulate", "supported", readBackCb, readBackExpected, ["abcd-g001", "abcd-g012"])
    expect(acc.evidence.join(" ")).not.toMatch(forbidden)
    expect(acc.evidence[1]).toBe("We read back 12 lines of history; we didn't reach the end of the history.")
    expect(acc.model.received?.words).toBe("The scroll history grows")

    const tot = fullCard("scrollback.total-lines", "supported", readBackCb, readBackExpected, [
      "abcd-g001",
      "abcd-g012",
    ])
    expect(tot.evidence[1]).toBe("We read back 12 lines of history; we didn't reach the end of the history.")
    expect(tot.model.received?.words).toBe("Older lines can be scrolled back into view")

    expect(() =>
      evidenceFacts(storedFor("scrollback.total-lines", "supported", { ...readBackCb, endOfHistoryReached: true })),
    ).toThrow(/mouse-wheel history/)

    // 6d. scrollback.alt-screen (Yes & No)
    const altExpected = "ESC [ ? 1049 keeps the alternate screen's scrollback separate from the primary's"
    const altWrites = ["\x1b[?1007l", "\x1b[?1049h", "alt000", "\x1b[?1049l", "\x1b[?1007l"]
    const altYes = fullCard(
      "scrollback.alt-screen",
      "supported",
      { route, prior1007: "reset", shift: 6, beforeHeld: digest("bh"), held: digest("bh"), reference: digest("r") },
      altExpected,
      altWrites,
    )
    expect(altYes.evidence.join(" ")).not.toMatch(forbidden)
    expect(altYes.evidence[1]).toContain("read back the same 6 lines")
    expect(altYes.evidence[1]).toContain("we didn't reach the end of the history")
    expect(altYes.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ ?1049 h")

    const altNo = fullCard(
      "scrollback.alt-screen",
      "unsupported",
      { route, prior1007: "reset", shift: 12, beforeHeld: digest("bh"), held: digest("ah"), reference: digest("r") },
      altExpected,
      altWrites,
    )
    expect(altNo.evidence[1]).toContain("including lines written on the alternate screen")
    expect(altNo.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ ?1049 h")

    // 6e. erase.screen.scrollback (Yes & No)
    const eraseExpected = "ED3 erases the lines above the screen while leaving the screen unchanged"
    const eraseWrites = ["abcd-g001", "\x1b[3J"]
    const eraseYes = fullCard(
      "erase.screen.scrollback",
      "supported",
      {
        route,
        beforeShift: 12,
        beforeHeld: digest("bh"),
        beforeReference: digest("br"),
        afterScreen: digest("as"),
        afterHeld: [digest("as"), digest("as")],
      },
      eraseExpected,
      eraseWrites,
    )
    expect(eraseYes.evidence.join(" ")).not.toMatch(forbidden)
    expect(eraseYes.evidence[0]).toContain("Read back 12 lines of history with the mouse wheel")
    expect(eraseYes.model.received?.words).toBe("After erasing, scrolling up no longer shows the old lines")
    expect(eraseYes.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ 3 J")

    const eraseNo = fullCard(
      "erase.screen.scrollback",
      "unsupported",
      {
        route,
        shift: 12,
        beforeHeld: digest("bh"),
        held: digest("bh"),
        reference: digest("r"),
        afterScreen: digest("as"),
      },
      eraseExpected,
      eraseWrites,
    )
    expect(eraseNo.evidence[1]).toContain("still showed the same 12 older lines")
    expect(eraseNo.model.received?.words).toBe("The older lines are still there after erasing")
    expect(eraseNo.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ 3 J")

    // 6f. Piece 81.3: Warp erase.screen.scrollback Yes with rows above ours painted over (1bae72a50b Piece 78b fixture shape).
    const paintedSample = {
      route,
      initialScreen: digest("init"),
      beforeShift: 3,
      beforeHeld: digest("bh3"),
      beforeReference: digest("br3"),
      afterScreen: digest("as3"),
      afterHeld: [digest("ah3a"), digest("ah3b")],
      afterRestored: digest("ar3"),
      n: 3,
      shiftPx: 48,
      matchedOwnRows: 13,
      bandsAboveChecked: 33,
      nonBlankBandsAbove: 33,
      matchedHistoryRows: 0,
      comparison: "exact comparison of the text area without the scrollbar strip",
      paintedOver: "rows above ours painted over",
    }
    const erasePainted = fullCard("erase.screen.scrollback", "supported", paintedSample, eraseExpected, eraseWrites)
    expect(erasePainted.evidence.join(" ")).not.toMatch(forbidden)
    expect(erasePainted.evidence[0]).toBe(
      "Read back 3 lines of history with the mouse wheel, sent ESC [ 3 J, and tried the mouse wheel again.",
    )
    expect(erasePainted.evidence[1]).toBe(
      "The older lines are gone, and the screen stays as it was. In the picture, lines above that are not from our test are painted over.",
    )
    expect(erasePainted.model.received?.words).toBe("The older lines are gone, and the screen stays as it was")
    expect(erasePainted.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ 3 J")

    // Refusals: matched history rows > 0, too few own rows, wrong paintedOver text, or missing shift count.
    for (const bad of [
      { matchedHistoryRows: 1 },
      { matchedOwnRows: 4 },
      { bandsAboveChecked: 0 },
      { paintedOver: "not painted" },
      { comparison: "different comparison" },
      { n: undefined },
    ]) {
      expect(() =>
        evidenceFacts(storedFor("erase.screen.scrollback", "supported", { ...paintedSample, ...bad })),
      ).toThrow(/painted-over mouse-wheel erase/)
    }
  })

  it("6g. Piece 81.4: prompt set decided No because first mark A is No (real Terminal runs 16b66ec2 & 6d9bbd08)", () => {
    const features = JSON.parse(readFileSync("content/features.json", "utf8")) as Record<
      string,
      { name: string; sequence?: string; expected?: string }
    >
    for (const path of [
      "content/probes-apps/terminal-app-2.15-macos-16b66ec268e36b8b51739293374658f2.json",
      "content/probes-apps/terminal-app-2.15-macos-6d9bbd08de553a243320f78a46bfbf77.json",
    ]) {
      for (const [featureId, protocol] of [
        ["extensions.semantic-prompts", "133"],
        ["extensions.osc-633-vscode", "633"],
      ] as const) {
        const loaded = storedRow(path, featureId)
        const cell = loaded.traceCell()
        const feat = features[featureId]!
        const model = buildCardModel({
          status: cell.status,
          featureId,
          featureName: feat.name,
          shortSubjectName: "Terminal",
          subjectKind: "term",
          assertionType: cell.assertionType,
          declaredSequence: feat.sequence ?? "",
          expectedSentence: feat.expected ?? "",
          traceEvidence: cell.evidence ?? [],
          exchange: cell,
        } as never)
        expect(cell.evidence).toEqual([
          `Tested the command that marks the start of a prompt (OSC ${protocol};A) first, since the set cannot work without it.`,
          "The terminal doesn't take the command that marks the start of a prompt (A), and the set needs it.",
        ])
        expect(cell.evidence!.join(" ")).not.toMatch(forbidden)
        expect(model.received?.words).toBe(
          "The terminal doesn't take the command that marks the start of a prompt (A), and the set needs it",
        )
        expect(model.expected?.words).toBe("The terminal takes the command that marks the start of a prompt (A)")
      }
    }

    // Refusal when the assertion claims first-mark requirement without naming the first mark reading.
    expect(() =>
      evidenceFacts({
        runId: "test",
        featureId: "extensions.semantic-prompts",
        subjectKind: "term",
        subjectId: "terminal-app",
        os: "macos",
        status: "unsupported",
        assertionType: "screenshot",
        frameKinds: [],
        writes: [],
        queries: [],
        exchangeExtra: {},
        assertions: [
          {
            kind: "negative",
            expected: "extensions.semantic-prompts requires its first mark (extensions.osc133-a) to be supported",
            observed: "missing first-mark reference",
          },
        ],
      }),
    ).toThrow(/prompt-set No missing its first mark/)
  })

  it("7. cmux moving images (d9bfb6f7535): says the image shows but doesn't move, plain reason without file names", () => {
    const still = "sha256:a4a620a2b3a4eb5b81ba1037a2ddeb142cfe178b1e4c54b46fa4fdbe8dde793c"
    const whole = "sha256:f240194cc2355b19be17ce56b688ad7187d189663a51b8398f3ec14c441d2d15"
    const cb = {
      id: "extensions.kitty-graphics.animation",
      region: { row: 1, col: 1, rows: 2, cols: 2 },
      gapMs: 250,
      loop: 1,
      playbackElapsedMs: 1200,
      playbackTotalElapsedMs: 1250,
      playbackSamples: Array.from({ length: 5 }, (_, i) => ({
        digest: still,
        wholeDigest: whole,
        completedAtMs: 1798752405486 + i * 250,
        captureMs: 1621,
      })),
      playback: "unsupported",
      sourceRefusal:
        'v0.65.2 pins ghostty cb1ef7091cde, whose src/terminal/kitty/graphics_exec.zig:153-156 answers a=f, a=a and a=c with "ERROR: unimplemented action", and graphics_command.zig:308-310 and 340-342 send no answer that has no image id',
      placementAck: "\x1b_Gi=101;OK\x1b\\",
      replies: [],
      digests: {
        blank: "sha256:e3bf5e9c49b2a41d1e9f8899d18f1207ab8b45d84ff401fbfc63fa14f860c62d",
        reference: still,
        secondReference: "sha256:7347d0b5bd9c13fd90b126446e449189b2428b0de38276c68f4ff43cef83d7f7",
        still: [still, still],
        playback: [still, still],
        retry: [still, still],
        playbackWhole: [whole, whole, whole, whole, whole],
        clientFrame: [still, still],
        clientFrameWhole: [whole, whole],
      },
      frames: [],
    }
    const writes = [
      "\x1b_Ga=T,f=24,s=1,v=1,i=101;AAAA\x1b\\",
      "\x1b_Ga=f,f=24,s=1,v=1,i=101,z=250;BBBB\x1b\\",
      "\x1b_Ga=a,i=101,s=3,v=1\x1b\\",
      "\x1b_Ga=a,i=101,c=2\x1b\\",
      "\x1b_Ga=d,d=i,i=101\x1b\\",
    ]
    const card = fullCard("extensions.kitty-graphics.animation", "unsupported", cb, "animation", writes)
    expect(card.evidence.join(" ")).not.toMatch(forbidden)
    expect(card.evidence.join(" ")).not.toMatch(/\.zig|graphics_exec|graphics_command/)
    expect(card.evidence).toEqual([
      "The still image showed, nothing moved across several turns, and asking for the second picture changed nothing either.",
      "This version's own code refuses the animation commands without sending an answer back.",
    ])
    expect(card.model.verdict?.text).toBe("The image shows, but it doesn’t move.")
    expect(card.model.received?.words).toBe("The image shows, but it doesn’t move")
    expect(card.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC _Ga=a,i=101,s=3,v=1 ESC \\")

    expect(() =>
      evidenceFacts(
        storedFor("extensions.kitty-graphics.animation", "unsupported", {
          ...cb,
          digests: { ...cb.digests, clientFrameWhole: [whole, digest("diff")] },
        }),
      ),
    ).toThrow(/moving-image pictures/)
  })

  it("8. Piece 72: Kitty progress bar, cmux pointer step labels, iTerm2 xtgetxres, and proveRedCard marks", () => {
    // 8a. Kitty progress bar (linux245-kitty shape): non-bare evidence, marks 73%, refuses contradictory digests
    const base = digest("base")
    const p37 = digest("p37")
    const p73 = digest("p73")
    const frame = (suffix: string, pixelsDigest: string) => ({
      label: `extensions.osc9-progress: ${suffix}`,
      pixelsDigest,
    })
    const progressFrames = [
      frame("stable first", base),
      frame("stable second", base),
      frame("made-up OSC control", base),
      frame("numbered text-notification control", base),
      frame("normal 37 first", p37),
      frame("normal 37 second", p37),
      frame("normal 37 cleared", base),
      frame("normal 73 first", p73),
      frame("normal 73 second", p73),
      frame("normal 73 cleared", base),
      frame("normal 37 replay first", p37),
      frame("normal 37 replay second", p37),
      frame("normal 37 replay cleared", base),
    ]
    const progressCard = fullCard(
      "extensions.osc9-progress",
      "supported",
      { frames: progressFrames },
      "OSC9 normal 37/73/37 produces stable, distinct and repeatable captured-window changes",
      [
        "\x1b]9;4;0\x07",
        "X",
        "\x1b]99999\x07",
        "\x1b]9;4;1;37\x07",
        "\x1b]9;4;0\x07",
        "\x1b]9;4;1;73\x07",
        "\x1b]9;4;0\x07",
      ],
    )
    expect(progressCard.evidence.join(" ")).not.toContain("Checked the screen after the test")
    expect(progressCard.evidence.join(" ")).not.toMatch(forbidden)
    expect(progressCard.evidence[0]).toContain("37% and 73% progress")
    expect(progressCard.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC ]9;4;1;73 BEL")
    expect(() =>
      evidenceFacts(
        storedFor("extensions.osc9-progress", "supported", {
          frames: progressFrames.map((f) => (f.label.endsWith("normal 73 first") ? { ...f, pixelsDigest: p37 } : f)),
        }),
      ),
    ).toThrow(/progress-bar pictures/)

    // 8b. cmux pointer (mac46-cmux-pointer): each shape and reset has its own plain label
    const pointerModel = buildCardModel({
      status: "supported",
      featureId: "extensions.osc22-pointer",
      featureName: "Pointer shape",
      shortSubjectName: "cmux",
      subjectKind: "term",
      os: "macos",
      assertionType: "screenshot",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: ["Asked macOS for the shape of the mouse pointer over the window."],
      hasPicture: true,
      exchange: {
        status: "supported",
        evidence: ["Asked macOS for the shape of the mouse pointer over the window."],
        writes: [
          "\x1b]22;terminfo-unknown-shape\x07",
          "\x1b]22;crosshair\x07",
          "\x1b]22;pointer\x07",
          "\x1b]22;\x07",
          "\x1b]22;text\x07",
        ],
        events: [
          "\x1b]22;terminfo-unknown-shape\x07",
          "\x1b]22;crosshair\x07",
          "\x1b]22;pointer\x07",
          "\x1b]22;\x07",
          "\x1b]22;text\x07",
        ].map((sequence) => ({ kind: "write", sequence })),
        assertions: [{ kind: "positive", expected: "", observed: "" }],
      },
    } as never)
    expect(pointerModel.steps.map((s) => s.words)).toEqual([
      "Set a made-up shape, to compare",
      "Set pointer shape to “crosshair”",
      "Set pointer shape to “pointer”",
      "Reset pointer shape",
      "Set pointer shape to “text”",
    ])
    expect(pointerModel.steps.find((s) => s.result === "pass")?.words).toBe("Set pointer shape to “crosshair”")

    // 8c. iTerm2 xtgetxres (mac57-iterm2-resources): 5 real + 1 made-up all not-set; 5 real marked, proveRedCard leaves them
    const toHex = (s: string) => Buffer.from(s, "utf8").toString("hex")
    const xresNames = ["saveLines", "background", "foreground", "cursorColor", "scrollBar", "terminfoNoSuchXres"]
    const xresCb = {
      queries: xresNames.map((name) => ({
        name,
        query: `\x1bP+Q${toHex(name)}\x1b\\`,
        status: "not-set",
        frame: `\x1bP0+R${toHex(name)}\x1b\\`,
      })),
    }
    const xresEvents = xresNames.flatMap((name) => [
      { kind: "query", sequence: `\x1bP+Q${toHex(name)}\x1b\\\x1b[c`, match: [`\x1bP0+R${toHex(name)}\x1b\\`] },
      { kind: "query", sequence: "\x1b[6n", match: ["\x1b[1;1R", "1", "1"] },
    ])
    const xresStored = {
      ...storedFor("device.xtgetxres", "unsupported", xresCb, "buffer_state", "XTGETXRES"),
      assertionType: "query_reply",
    } as unknown as StoredEvidence
    const xresEv = evidenceSentences("device.xtgetxres", evidenceFacts(xresStored))
    expect(xresEv).toEqual([
      "Asked for five xterm settings (saveLines, background, foreground, cursorColor, scrollBar) and one made-up name (terminfoNoSuchXres).",
      "The terminal answered “not set” to every one.",
    ])
    const xresModel = buildCardModel({
      status: "unsupported",
      featureId: "device.xtgetxres",
      featureName: "XTGETXRES",
      shortSubjectName: "iTerm2",
      subjectKind: "term",
      os: "macos",
      assertionType: "query_reply",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: xresEv,
      hasPicture: false,
      exchange: {
        status: "unsupported",
        evidence: xresEv,
        writes: [],
        events: xresEvents,
        assertions: [{ kind: "negative", expected: "XTGETXRES", observed: JSON.stringify(xresCb) }],
      },
    } as never)
    expect(xresModel.steps.filter((s) => s.result === "fail").map((s) => s.words)).toEqual([
      "Ask for the xterm setting “saveLines”",
      "Ask for the xterm setting “background”",
      "Ask for the xterm setting “foreground”",
      "Ask for the xterm setting “cursorColor”",
      "Ask for the xterm setting “scrollBar”",
    ])
    expect(xresModel.steps.some((s) => s.words === "Ask for a made-up xterm setting, to compare" && !s.result)).toBe(
      true,
    )
    const xresRed = proveRedCard(xresModel, "device.xtgetxres", {
      events: xresEvents as never,
      assertionType: "query_reply",
      subject: "iterm2",
      status: "unsupported",
    })
    expect(xresRed.applied).toEqual([])
    expect(xresRed.model.steps.filter((s) => s.result === "fail")).toHaveLength(5)

    // 8d. proveRedCard keeps marks on OSC 5522 clipboard, OSC 9 progress No, and Screen/tmux DECRQCRA
    for (const [fid, subject, assertionType, writes, evidenceLines, expectedText, expectedCode] of [
      [
        "extensions.osc5522-clipboard",
        "terminal-app",
        "clipboard",
        [
          "\x1b]5522;type=write\x1b\\",
          "\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;YWJj\x1b\\",
          "\x1b]5522;type=wdata\x1b\\",
        ],
        ["Read the clipboard after the command.", "It still held the text our test had put there before."],
        "OSC 5522 write returns status=DONE and replaces the control text in pbpaste",
        "ESC ]5522;type=wdata ESC \\",
      ],
      [
        "extensions.osc9-progress",
        "cmux",
        "screenshot",
        ["\x1b]9;4;0\x07", "X", "\x1b]99999\x07", "\x1b]9;4;1;50\x07", "\x1b]9;4;2;50\x07", "\x1b]9;4;0\x07"],
        [
          "Compared the whole window, side bar included, after each command, and asked cmux itself whether it had a progress.",
        ],
        "draws progress in cmux's sidebar",
        "ESC ]9;4;1;50 BEL",
      ],
      [
        "editing.decrqcra",
        "tmux",
        "buffer_state",
        ["ABCDE", "\x1b[1;1;1;1;1;5*y", "\x1b[c", "\x1b[1;1;1;1;1;5*k", "\x1b]2;tdv-title-abc\x1b\\"],
        [
          "Read every byte the outer terminal got.",
          "The checksum request did not reach it, but the title sent after it did, with the multiplexer's set-titles setting on.",
        ],
        "direct Kitty raw-bytes control contains DECRQCRA",
        "ESC [ 1;1;1;1;1;5 * y",
      ],
    ] as const) {
      const m = buildCardModel({
        status: "unsupported",
        featureId: fid,
        featureName: fid,
        shortSubjectName: subject,
        subjectKind: subject === "tmux" ? "mux" : "term",
        os: subject === "tmux" ? "linux" : "macos",
        assertionType,
        declaredSequence: "",
        expectedSentence: "",
        traceEvidence: [...evidenceLines],
        hasPicture: assertionType === "screenshot",
        exchange: {
          status: "unsupported",
          evidence: [...evidenceLines],
          writes: [...writes],
          events: writes.map((sequence) => ({ kind: "write", sequence })),
          assertions: [{ kind: "negative", expected: expectedText, observed: "" }],
        },
      } as never)
      const r = proveRedCard(m, fid, {
        events: writes.map((sequence) => ({ kind: "write", sequence })) as never,
        assertionType,
        subject,
        status: "unsupported",
      })
      expect(r.applied).toEqual([])
      expect(r.model.steps.find((s) => s.result === "fail")?.code).toBe(expectedCode)
    }
  })

  it("9. Piece 73 Commit 1: bare-card record readers (cursor.hide, silent OSCs, reflow, held scrollback, basic sync, decsace, osc112, osc22, decsclm, osc104/111)", () => {
    const say = (fid: string, status: "supported" | "unsupported", cb: unknown) => {
      const ev = evidenceSentences(fid, evidenceFacts(storedFor(fid, status, cb)))
      expect(ev.join(" ")).not.toContain("Checked the screen after the test")
      expect(ev.join(" ")).not.toMatch(forbidden)
      return ev
    }

    // 1. cursor.hide
    const hideEv = say("cursor.hide", "supported", {
      rows: 24,
      cols: 80,
      cursor: { row: 2, col: 3 },
      digests: [{ cells: digest("shown") }, { cells: digest("hidden") }, { cells: digest("shown") }],
    })
    expect(hideEv[0]).toContain("row 2, column 3")
    expect(hideEv[1]).toContain("changed while the cursor was hidden")
    expect(() =>
      evidenceFacts(
        storedFor("cursor.hide", "supported", {
          cursor: { row: 2, col: 3 },
          digests: [{ cells: digest("same") }, { cells: digest("same") }, { cells: digest("same") }],
        }),
      ),
    ).toThrow(/cursor-hide digests/)

    // 2. Silent OSCs; the shape is that of alacritty-0.17.0-linux-aab171986f72
    const screenEntry = JSON.stringify({
      seed: digest("s"),
      after: digest("s"),
      expected: digest("s"),
      ignored: digest("diff"),
    })
    for (const fid of ["extensions.osc88-silent", "extensions.osc7501-silent", "extensions.osc7577-silent"]) {
      const ev = say(fid, "supported", {
        control: "cursor row 1 col 3",
        readings: [
          { label: "arm with cmd=/bin/true (ST)", shown: "cursor row 1 col 1" },
          { label: "clear (BEL)", shown: "cursor row 1 col 1" },
        ],
        screen: [screenEntry, screenEntry],
      })
      expect(ev[0]).toBe("Sent 2 reports and checked the cursor and the screen after each one.")
    }
    expect(() =>
      evidenceFacts(
        storedFor("extensions.osc88-silent", "supported", {
          control: "cursor row 1 col 3",
          readings: [{ label: "clear (BEL)", shown: "cursor row 1 col 2" }],
          screen: [screenEntry],
        }),
      ),
    ).toThrow(/silent-OSC/)

    // 3. extensions.reflow (supported)
    const reflowEv = say("extensions.reflow", "supported", {
      initial: { cols: 80 },
      targetNarrowCols: 40,
      mainShrink: { outcome: "reflowed-history" },
      mainGrow: { outcome: "reflowed one row lower" },
    })
    expect(reflowEv[0]).toContain("from 80 to 40 columns")
    expect(reflowEv[1]).toBe("The lines rewrapped both when the window got narrower and when it got wider.")
    // wezterm-0-unstable-2026-12-10-linux-e8cc9a4f6e08: one line followed through two rounds
    const turn = { narrow: { outcome: "reflowed" }, wide: { outcome: "reflowed" } }
    const lost = { narrow: { outcome: "reflowed" }, wide: { outcome: "preserved" } }
    const wez = (sameLineRounds: unknown) => ({
      initial: { cols: 80 },
      targetNarrowCols: 53,
      mainShrink: { outcome: "reflowed" },
      mainGrow: { outcome: "preserved" },
      sameLineRounds,
    })
    expect(say("extensions.reflow", "supported", wez([turn, turn]))[1]).toContain("whole again in the wide one")
    expect(() => evidenceFacts(storedFor("extensions.reflow", "supported", wez([turn, lost])))).toThrow(
      /reflow outcomes/,
    )
    expect(() => evidenceFacts(storedFor("extensions.reflow", "supported", wez(undefined)))).toThrow(/reflow outcomes/)

    // 4. Held-viewport scrollback (non-wheel)
    const route = "hosted alacritty Shift+Page_Up/Page_Down"
    expect(say("scrollback.accumulate", "supported", { route, shift: 10 })[1]).toContain("10 written lines")
    expect(say("scrollback.total-lines", "supported", { route, growth: 12 })[1]).toContain("all 12 extra lines")
    expect(
      say("scrollback.alt-screen", "supported", { route, shift: 6, held: digest("h"), reference: digest("h") })[1],
    ).toContain("held only its own 6 lines")
    expect(say("erase.screen.scrollback", "supported", { route })[1]).toContain("older lines were erased")
    expect(say("erase.screen.scrollback", "unsupported", { route, shift: 8 })[1]).toContain(
      "still showed the older lines",
    )
    // alacritty-0.17.0-linux-6fa9cc2b3098
    const wheel = {
      control: "a",
      bottom: digest("b"),
      history: digest("h"),
      restored: digest("b"),
      erased: digest("b"),
      after: digest("b"),
    }
    expect(say("erase.screen.scrollback", "supported", wheel)[1]).toContain("after it the screen didn't move")
    expect(() =>
      evidenceFacts(storedFor("erase.screen.scrollback", "supported", { ...wheel, after: digest("h") })),
    ).toThrow(/wheel pictures/)
    // ghostty-1.4.0-linux-27e6b111f6ae: its scrollbar goes with the lines, so the bottom itself looks different
    const bar = { ...wheel, erased: digest("e"), after: digest("e") }
    expect(say("erase.screen.scrollback", "supported", bar)[1]).toContain("after it the screen didn't move")
    // cmux-0.65.2-macos-000e67d5b1bd
    const counted = { row: "scrollback.alt-screen", rows: 36, k0: 38, m: 39, k1: 38, k2: 39 }
    expect(say("scrollback.alt-screen", "supported", counted)[1]).toContain("held 38 lines before and after")
    expect(say("scrollback.alt-screen", "unsupported", { ...counted, k1: 77 })[1]).toContain("from 38 to 77 lines")
    expect(() => evidenceFacts(storedFor("scrollback.alt-screen", "supported", { ...counted, k2: 38 }))).toThrow(
      /history counts/,
    )
    expect(say("extensions.osc720-scroll-up", "supported", { route, shift: 5 })[1]).toContain("5 lines up")
    expect(
      say("extensions.osc720-scroll-up", "unsupported", {
        route,
        bottom: digest("b"),
        held: [digest("b"), digest("b")],
        pageUp: digest("p"),
      })[1],
    ).toContain("stayed at the bottom after OSC 720")

    // 5. modes.synchronized-output (basic form)
    const located = { box: { height: 17, width: 8, x: 10, y: 10 }, pixels: 136 }
    const basicBase = [
      { phase: "baseline", located: null },
      { phase: "control", located },
      { phase: "control cleared", located: null },
    ]
    expect(
      say("modes.synchronized-output", "supported", {
        form: "basic",
        reads: [...basicBase, { phase: "held", located: null }, { phase: "released", located }],
      })[1],
    ).toContain("stayed hidden while the mode was on")
    expect(
      say("modes.synchronized-output", "unsupported", {
        form: "basic",
        reads: [...basicBase, { phase: "held", located }],
      })[1],
    ).toContain("appeared while the mode was still on")

    // 6. editing.decsace
    expect(
      say("editing.decsace", "supported", {
        kind: "cells",
        digests: [digest("seed"), digest("rect"), digest("span")],
      })[0],
    ).toContain("rectangle mode (DECSACE 2)")

    // 7. extensions.osc112-reset-cursor
    const before = digest("before")
    const set = digest("set")
    expect(
      say("extensions.osc112-reset-cursor", "supported", {
        cursor: { row: 2, col: 3 },
        frames: [
          { label: "extensions.osc112-reset-cursor: shown second", regionDigest: before },
          { label: "extensions.osc112-reset-cursor: hidden", regionDigest: digest("hidden") },
          { label: "extensions.osc112-reset-cursor: shown restored", regionDigest: before },
          { label: "extensions.osc112-reset-cursor: made-up OSC", regionDigest: before },
          { label: "extensions.osc112-reset-cursor: colour set", regionDigest: set },
        ],
        reset: { digest: before },
      })[1],
    ).toContain("OSC 112 restored the original picture")

    // 8. extensions.osc22-pointer (Linux Xvfb pixels)
    const pBase = digest("pb")
    const pCross = digest("pc")
    expect(
      say("extensions.osc22-pointer", "supported", {
        frames: [
          { label: "extensions.osc22-pointer: baseline second", pixelsDigest: pBase },
          { label: "extensions.osc22-pointer: pointer outside the owned window", pixelsDigest: digest("away") },
          { label: "extensions.osc22-pointer: motion restores pointer", pixelsDigest: pBase },
          { label: "extensions.osc22-pointer: made-up name at baseline", pixelsDigest: pBase },
          { label: "extensions.osc22-pointer: crosshair first", pixelsDigest: pCross },
          { label: "extensions.osc22-pointer: crosshair second", pixelsDigest: pCross },
        ],
      })[1],
    ).toContain("changed its shape for “crosshair”")

    // 9. modes.decsclm (samples & pace forms)
    expect(
      say("modes.decsclm", "unsupported", {
        samples: [
          { label: "marker at bottom", y: 464 },
          { label: "paced control at 3 lines", y: 416 },
          { label: "paced control at 9 lines", y: 320 },
          { label: "trial 1, mode off: scroll", y: 320 },
          { label: "trial 1, mode on: scroll", y: 320 },
        ],
      })[1],
    ).toContain("jumped straight to the end")
    expect(
      say("modes.decsclm", "unsupported", {
        snapshot: 0,
        afterSet: 0,
        samples: [
          { label: "marker at bottom", y: 464 },
          { label: "paced control at 3 lines", y: 416 },
          { label: "paced control at 9 lines", y: 320 },
          { label: "trial 1, mode off: scroll", y: 320 },
          { label: "trial 1, mode on: scroll", y: 320 },
        ],
      })[1],
    ).toBe(
      "With mode 4 on, the marker jumped straight to the end just as with it off. Asked about mode 4, the terminal answers 0: it doesn't know it.",
    )
    expect(
      say("modes.decsclm", "supported", {
        snapshot: 2,
        afterSet: 1,
        samples: [
          { label: "marker at bottom", y: 464 },
          { label: "paced control at 3 lines", y: 416 },
          { label: "paced control at 9 lines", y: 320 },
          { label: "trial 1, mode off: scroll", y: 320 },
          { label: "trial 1, mode on: scroll", y: 400 },
          { label: "trial 1, mode on: scroll", y: 320 },
          { label: "trial 2, mode off: scroll", y: 320 },
          { label: "trial 2, mode on: scroll", y: 400 },
          { label: "trial 2, mode on: scroll", y: 320 },
          { label: "trial 3, mode off: scroll", y: 320 },
          { label: "trial 3, mode on: scroll", y: 400 },
          { label: "trial 3, mode on: scroll", y: 320 },
        ],
      })[1],
    ).toContain("With the mode on, the text moves one line at a time")
    expect(
      say("modes.decsclm", "supported", {
        snapshot: 2,
        afterSet: 1,
        pace: {
          verdict: "slower",
          pairs: [
            { on: 450, off: 12 },
            { on: 460, off: 14 },
            { on: 455, off: 13 },
          ],
        },
      }),
    ).toEqual([
      "Scrolled 400 lines three times with mode 4 off and three times with it on, and timed each scroll.",
      "With the mode on, each scroll took at least twice as long and at least 20 ms longer (450 ms on, 12 ms off; 460 ms on, 14 ms off; 455 ms on, 13 ms off).",
    ])
    expect(() =>
      evidenceFacts(
        storedFor("modes.decsclm", "supported", {
          snapshot: 2,
          afterSet: 1,
          pace: { verdict: "same", pairs: [{ on: 20, off: 20 }, { on: 20, off: 20 }, { on: 20, off: 20 }] },
        }),
      ),
    ).toThrow(/400-line pace/)
    expect(() =>
      evidenceFacts(
        storedFor("modes.decsclm", "supported", {
          snapshot: 2,
          afterSet: 1,
          pace: { verdict: "slower", pairs: [{ on: 20, off: 5 }, { on: 20, off: 5 }, { on: 20, off: 5 }] },
        }),
      ),
    ).toThrow(/400-line pace/)

    // 10. OSC 104 as linux134-zellij stored it, OSC 111 as win-osc111 did
    const pic = (seed: string, after: string) => ({
      response: JSON.stringify({ seed: digest(seed), after: digest(after), expected: digest("reference") }),
    })
    const zellij = {
      control: pic("first", "first"),
      setup: pic("first", "set"),
      madeUp: pic("first", "set"),
      again: pic("first", "first"),
    }
    expect(say("extensions.osc104-reset-palette", "supported", zellij)[1]).toBe(
      "The reset brought the first picture back; the made-up command changed nothing.",
    )
    const conhost = { control: pic("first", "first"), setup: pic("first", "set"), again: pic("set", "set") }
    expect(say("extensions.osc111-reset-bg", "unsupported", conhost)[1]).toBe(
      "The new color was still there after the reset.",
    )
    for (const wrong of [
      { ...zellij, madeUp: pic("first", "first") },
      { ...zellij, again: pic("set", "set") },
      conhost,
    ])
      expect(() => evidenceFacts(storedFor("extensions.osc104-reset-palette", "supported", wrong))).toThrow(
        /color-reset/,
      )
  })

  it("10. Piece 73 Commit 2: repeated step words disambiguated with plain names and hex (#34529)", () => {
    // Real stored writes from:
    // - content/probes-libs/alacritty-0.26.0-linux-4ed8d168-4729-4426-91e1-f70165d8055e.json (sgr.bg.truecolor)
    // - content/probes-apps/alacritty-0.17.0-linux-adb37c28a743c9dc2638cb712fff889c.json (osc66, osc30001, xtwinops-20, xtwinops-22)
    // - linux245-kitty (a43f0b1b) & mac49-cmux-progress (53029127937) (osc9-progress)
    // - preview trace of alacritty/linux (osc88-silent, osc7501-silent, osc7577-silent)
    const wordsOf = (featureId: string, writes: readonly string[], subjectKind: "term" | "lib" = "term") =>
      buildCardModel({
        status: "supported",
        featureId,
        featureName: featureId,
        shortSubjectName: subjectKind === "lib" ? "library" : "Alacritty",
        subjectKind,
        os: "linux",
        assertionType: subjectKind === "lib" ? "buffer_state" : "screenshot",
        declaredSequence: "",
        expectedSentence: "",
        traceEvidence: ["Checked the run."],
        hasPicture: subjectKind === "term",
        exchange: {
          status: "supported",
          evidence: ["Checked the run."],
          writes: [...writes],
          events: writes.map((sequence) => ({ kind: "write", sequence })),
          assertions: [{ kind: "positive", expected: "", observed: "" }],
        },
      } as never).steps.map((s) => s.words)

    // Progress bar always names its percentage / error / busy / paused
    expect(
      wordsOf("extensions.osc9-progress", [
        "\x1b]9;4;0\x07",
        "\x1b]9;4;1;37\x07",
        "\x1b]9;4;1;73\x07",
        "\x1b]9;4;1;50\x07",
        "\x1b]9;4;2;50\x07",
        "\x1b]9;4;3\x07",
        "\x1b]9;4;4;25\x07",
        "\x1b]9;99999\x07",
      ]),
    ).toEqual([
      "Clear the progress bar",
      "Set progress bar to 37%",
      "Set progress bar to 73%",
      "Set progress bar to 50%",
      "Set error progress bar to 50%",
      "Set a progress bar without a percentage",
      "Set paused progress bar to 25%",
      "Send a made-up notification, to compare (OSC 9)",
    ])

    // OSC 66, 88, 7501, 7577, 3008
    expect(wordsOf("extensions.osc66-text-sizing", ["\x1b]66;w=2; \x07", "\x1b]66;s=2; \x07"])).toEqual([
      "Print text at width 2 (OSC 66)",
      "Print text at scale 2× (OSC 66)",
    ])
    expect(wordsOf("extensions.osc88-silent", ["\x1b]88;arm;cmd=L2Jpbi90cnVl\x1b\\", "\x1b]88;clear\x07"])).toEqual([
      "Set the resume command (OSC 88)",
      "Clear the resume command (OSC 88)",
    ])
    expect(
      wordsOf("extensions.osc7501-silent", [
        "\x1b]7501;state=working:app=terminfo:progress=50\x1b\\",
        "\x1b]7501;state=blocked:kind=permission:app=terminfo\x07",
      ]),
    ).toEqual(["Send program status report: working, 50% (OSC 7501)", "Send program status report: blocked (OSC 7501)"])
    expect(
      wordsOf("extensions.osc7577-silent", [
        "\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\",
        "\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:mac=35cb9098\x1b\\",
        "\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==\x07",
      ]),
    ).toEqual([
      "Send program resume report for “lazygit” with folder (OSC 7577)",
      "Send program resume report for “lazygit” with short tag (OSC 7577)",
      "Send program resume report for “nvim” (OSC 7577)",
    ])
    expect(
      wordsOf("extensions.osc3008-context", [
        "\x1b]3008;start=terminfo-probe;type=command\x1b\\",
        "\x1b]3008;end=terminfo-probe\x1b\\",
      ]),
    ).toEqual(["Start shell context (OSC 3008)", "End shell context (OSC 3008)"])

    // Colliding colors: plain name where one exists, hex #rrggbb otherwise, never raw rgb: codes
    expect(
      wordsOf(
        "sgr.bg.truecolor",
        ["C", "\x1b[41m", "A", "\x1b[44m", "B", "\x1b[48;2;0;255;128m", "X", "\x1b[48;2;17;97;201m", "Y"],
        "lib",
      ).filter((w) => w !== "Print text"),
    ).toEqual([
      "Set the background to red",
      "Set the background to blue",
      "Set the background to #00ff80",
      "Set the background to #1161c9",
    ])
    expect(wordsOf("modes.xtpushcolors", ["\x1b]4;1;rgb:00/00/ff\x07", "\x1b]4;1;rgb:00/ff/00\x07"])).toEqual([
      "Set palette color 1 to blue",
      "Set palette color 1 to green",
    ])
    expect(
      wordsOf("extensions.osc30001-color-stack-push", ["\x1b]10;rgb:12/34/56\x07", "\x1b]10;rgb:aa/bb/cc\x07"]),
    ).toEqual(["Set text color to #123456", "Set text color to #aabbcc"])
    // Single non-colliding color keeps its short label without adding a value
    expect(wordsOf("sgr.bg.standard", ["\x1b[41m"], "lib")).toEqual(["Set background color"])

    // Colliding titles & clears
    expect(wordsOf("device.xtwinops-22", ["\x1b]2;pushed-title\x07", "\x1b]2;new-title\x07"])).toEqual([
      "Set window title to “pushed-title”",
      "Set window title to “new-title”",
    ])
    expect(wordsOf("device.xtwinops-20", ["\x1b]1;test-icon\x07", "\x1b]1;\x07"])).toEqual([
      "Set icon title",
      "Clear icon title",
    ])
  })

  it("says Terminal answered DA3 with its general ID (DA1), verified against mac42-terminal (#34529)", () => {
    // Copied verbatim from mac42-terminal (run 48af7c62ecb0bda18c133ccca41ee247, apps/macos-terminal-app-53015833521-1/run.json).
    const rawReply = JSON.stringify({
      writes: [],
      queries: [
        {
          sequence: "\x1b[=c\x1b[c",
          timeoutMs: 2000,
          reason: "sentinel",
          raw: "\x1b[?1;2c\x1b[?1;2c",
          rawBase64: "G1s/MTsyYxtbPzE7MmM=",
          match: null,
          sentinel: { atMs: 1, graceMs: 250 },
        },
        {
          sequence: "\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[0n",
          rawBase64: "G1swbg==",
          match: ["\x1b[0n"],
        },
        {
          sequence: "\x1b[=c\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[?1;2c\x1b[0n",
          rawBase64: "G1s/MTsyYxtbMG4=",
          match: ["\x1b[0n"],
        },
        {
          sequence: "\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[0n",
          rawBase64: "G1swbg==",
          match: ["\x1b[0n"],
        },
      ],
      events: [
        {
          kind: "query",
          sequence: "\x1b[=c\x1b[c",
          timeoutMs: 2000,
          reason: "sentinel",
          raw: "\x1b[?1;2c\x1b[?1;2c",
          rawBase64: "G1s/MTsyYxtbPzE7MmM=",
          match: null,
          sentinel: { atMs: 1, graceMs: 250 },
        },
        {
          kind: "query",
          sequence: "\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[0n",
          rawBase64: "G1swbg==",
          match: ["\x1b[0n"],
        },
        {
          kind: "query",
          sequence: "\x1b[=c\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[?1;2c\x1b[0n",
          rawBase64: "G1s/MTsyYxtbMG4=",
          match: ["\x1b[0n"],
        },
        {
          kind: "query",
          sequence: "\x1b[5n",
          timeoutMs: 1000,
          reason: "reply",
          raw: "\x1b[0n",
          rawBase64: "G1swbg==",
          match: ["\x1b[0n"],
        },
      ],
    })
    const raw = {
      schemaVersion: 4,
      runId: "48af7c62ecb0bda18c133ccca41ee247",
      identity: "unverified",
      subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos", osVersion: "26.7.3" },
      measuredAt: "2026-12-31T18:28:45.838Z",
      results: [
        {
          featureId: "device.tertiary-da",
          status: "unsupported",
          assertionType: "query_reply",
          rawReplyRef: "device.tertiary-da",
          reason:
            "CSI = c answered with primary device attributes (DA1) instead of a DECRPTUI frame, verified against a clean DSR 5n fence.",
          tests: [{ id: "criterion", status: "unsupported", assertionRefs: [0], rawReplyRef: "device.tertiary-da" }],
        },
      ],
      assertions: [
        {
          featureId: "device.tertiary-da",
          assertionType: "query_reply",
          kind: "negative",
          expected: "complete DECRPTUI DCS !| followed by four hexadecimal pairs and ST",
          observed: "\x1b[?1;2c",
          rawReplyRef: "device.tertiary-da",
        },
      ],
      rawReplies: { "device.tertiary-da": rawReply },
    }
    const traced = currentTrace({ ...raw, sha256: "0".repeat(64), readRaw: () => runTraceFacts(raw) } as never)
    const feat = traced!.document.featureResults["device.tertiary-da"]!
    expect(feat.withheldReply).toBe(false)
    expect(feat.evidence).toEqual([
      "Asked for the terminal's unit ID (ESC [ = c) ahead of a status check (ESC [ 5 n).",
      "It answered with its general ID (ESC [ ?1;2 c) instead of a unit ID.",
    ])
    const model = buildCardModel({
      status: "unsupported",
      featureId: "device.tertiary-da",
      featureName: "Tertiary Device Attributes (DA3)",
      shortSubjectName: "Terminal",
      subjectKind: "app",
      assertionType: "query_reply",
      declaredSequence: "ESC [ = c",
      expectedSentence: "",
      traceEvidence: feat.evidence,
      exchange: feat,
    } as never)
    expect(model.expected?.code).toBe("ESC P!|00000000 ESC \\")
    expect(model.received?.code).toBe("ESC [ ?1;2 c")
    expect(model.received?.silent).toBeUndefined()
    expect(model.verdict?.text).toBe("The terminal answered with its general ID (DA1) instead of a unit ID.")
    const proofOpts = {
      declaredSequence: "ESC [ = c",
      events: feat.events,
      writes: feat.writes,
      status: "unsupported" as const,
    }
    const proved = proveRedCard(model, "device.tertiary-da", proofOpts)
    expect(proved.applied).toEqual([])
    expect(cardProofViolations(proved.model, "device.tertiary-da", proofOpts)).toEqual([])
    expect(proved.model.steps.filter((s) => s.result === "fail").map((s) => s.code)).toEqual(["ESC [ = c"])
  })

  it("names the console menu on Windows paste steps (conhost run 001f00ef, #34529)", () => {
    // Copied verbatim from conhost 10.0.26100.34029 run 001f00ef trace.
    const exchange = {
      status: "supported",
      assertionType: "input_bytes",
      storedReport: "\x1b[200~terminfo-paste-2368348e-c948-495a-8076-c7791051b40d\x1b[201~",
      evidence: ["The terminal sent back 10 replies: ESC [ ?2004;2 $ y, ESC [ 1;1 R, a, ESC [ 1;1 R and 6 more."],
      events: [
        { kind: "query", sequence: "\x1b[?2004$p\x1b[c", reason: "reply", match: ["\x1b[?2004;2$y", "2"] },
        { kind: "query", sequence: "\x1b[6n", reason: "reply", match: ["\x1b[1;1R", "1", "1"] },
        { kind: "query", sequence: "", reason: "reply", match: ["a"] },
        { kind: "write", sequence: "\x1b[?2004l" },
        { kind: "query", sequence: "\x1b[6n", reason: "reply", match: ["\x1b[1;1R", "1", "1"] },
        {
          kind: "query",
          sequence: "",
          reason: "reply",
          match: ["terminfo-paste-2368348e-c948-495a-8076-c7791051b40d"],
        },
        { kind: "write", sequence: "\x1b[?2004h" },
        { kind: "query", sequence: "\x1b[6n", reason: "reply", match: ["\x1b[1;1R", "1", "1"] },
        {
          kind: "query",
          sequence: "",
          reason: "reply",
          match: ["\x1b[200~terminfo-paste-2368348e-c948-495a-8076-c7791051b40d\x1b[201~"],
        },
        { kind: "write", sequence: "\x1b[?2004l" },
      ],
      assertions: [
        {
          kind: "positive",
          expected:
            "OS SendInput Edit > Paste paste of clipboard nonce as CSI 200~nonce201~ after plain-a delivery control",
        },
      ],
    }
    const model = buildCardModel({
      status: "supported",
      featureId: "extensions.clipboard-paste",
      featureName: "Clipboard paste",
      shortSubjectName: "Windows Console Host",
      subjectKind: "app",
      assertionType: "input_bytes",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: exchange.evidence,
      exchange,
    } as never)
    expect(model.steps.at(-1)?.words).toBe("Paste the test text with the console’s own menu (Edit > Paste)")
  })
})

describe("Piece 82 Point 1: multiplexer scrollback.viewport-hold-output (#34529)", () => {
  // Exact outputs from gradeMuxViewportHold (packages/probe-defs/src/mux-viewport-hold.ts, 899102ad23).
  const expected =
    "ordinary and synchronized output keep the exact same first visible line number while scrolled back; snapping to bottom or following output by 1 line does not"
  const yesReading = {
    mux: "tmux",
    route: "tmux delivered copy-mode keys (Ctrl+b [ then Page_Up; exit with q)",
    phases: {
      ordinary: {
        phase: "ordinary",
        bottomBeforeFirstLine: 20,
        controlScrolledFirstLine: 5,
        controlRestoredFirstLine: 20,
        beforeOutputFirstLine: 5,
        quietWaitMs: 250,
        quietFirstLine: 5,
        positionAnswered: true,
        afterOutputFirstLine: 5,
        afterOutputFirstLineConfirm: 5,
        bottomAfterFirstLine: 21,
      },
      synchronized: {
        phase: "synchronized",
        bottomBeforeFirstLine: 20,
        controlScrolledFirstLine: 5,
        controlRestoredFirstLine: 20,
        beforeOutputFirstLine: 5,
        quietWaitMs: 250,
        quietFirstLine: 5,
        positionAnswered: true,
        afterOutputFirstLine: 5,
        afterOutputFirstLineConfirm: 5,
        bottomAfterFirstLine: 21,
      },
    },
  }
  const followReading = {
    mux: "screen",
    route: "GNU Screen delivered copy-mode keys (Ctrl+a [ then Ctrl+b; exit with Escape)",
    phases: {
      ordinary: { ...yesReading.phases.ordinary, afterOutputFirstLine: 6, afterOutputFirstLineConfirm: 6 },
      synchronized: yesReading.phases.synchronized,
    },
  }
  const snapReading = {
    mux: "zellij",
    route: "Zellij delivered scroll commands (zellij action page-scroll-up; return with zellij action scroll-to-bottom)",
    phases: {
      ordinary: { ...yesReading.phases.ordinary, afterOutputFirstLine: 21, afterOutputFirstLineConfirm: 21 },
      synchronized: yesReading.phases.synchronized,
    },
  }

  const cardFor = (status: "supported" | "unsupported", callback: unknown) => {
    const events = [
      { kind: "write" as const, sequence: "\x1bc\x1b[3J\x1b[?25l\x1b[H" },
      { kind: "write" as const, sequence: "mvh00000001-L0000" },
      { kind: "query" as const, sequence: "\x1b[6n", reason: "reply", raw: "\x1b[24;1R", match: ["\x1b[24;1R", "24", "1"] },
      { kind: "write" as const, sequence: "\r\nmvh00000001-L0044" },
      { kind: "query" as const, sequence: "\x1b[6n", reason: "reply", raw: "\x1b[24;1R", match: ["\x1b[24;1R", "24", "1"] },
    ]
    const writes = events.filter((e) => e.kind === "write").map((e) => e.sequence)
    const stored = {
      runId: "piece82-p1",
      featureId: "scrollback.viewport-hold-output",
      subjectKind: "mux",
      os: "linux",
      status,
      assertionType: "buffer_state",
      writes,
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: status === "supported" ? "positive" : "negative", expected, observed: JSON.stringify(callback) }],
    } as unknown as StoredEvidence
    const evidence = evidenceSentences("scrollback.viewport-hold-output", evidenceFacts(stored))
    const model = buildCardModel({
      status,
      featureId: "scrollback.viewport-hold-output",
      featureName: "Viewport holds position on new output",
      shortSubjectName: "tmux",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: evidence,
      exchange: { status, evidence, writes, events, assertions: stored.assertions },
    } as never)
    return { evidence, model }
  }

  it("renders Yes, No (one line on), and No (jump) naming the scroll key or command from record.route", () => {
    const yes = cardFor("supported", yesReading)
    expect(yes.model.expected?.words).toBe("The view stays in place")
    expect(yes.model.received?.words).toBe("The view stays in place")
    expect(yes.model.received?.value).toBeUndefined()
    expect(yes.evidence).toEqual([
      "Scrolled back with Ctrl+b [ then Page Up, printed new lines, and compared the first visible line before and after.",
      "The first visible line stayed in place for both ordinary and synchronized output.",
    ])
    expect(yes.evidence.join(" ").toLowerCase()).not.toContain("end of the history")
    expect(yes.model.steps.find((s) => s.result === "pass")?.code).toBe("mvh00000001-L0044")

    const follow = cardFor("unsupported", followReading)
    expect(follow.model.expected?.words).toBe("The view stays in place")
    expect(follow.model.received?.words).toBe("The view moves with new output instead of staying in place")
    expect(follow.evidence[0]).toBe(
      "Scrolled back with Ctrl+a [ then Ctrl+b, printed new lines, and compared the first visible line before and after.",
    )
    expect(follow.model.steps.find((s) => s.result === "fail")?.code).toBe("mvh00000001-L0044")

    const snap = cardFor("unsupported", snapReading)
    expect(snap.model.expected?.words).toBe("The view stays in place")
    expect(snap.model.received?.words).toBe("The view jumps to the bottom")
    expect(snap.evidence[0]).toBe(
      "Scrolled back with zellij action page-scroll-up, printed new lines, and compared the first visible line before and after.",
    )
    expect(snap.evidence[1]).toBe("As soon as the new line arrived, the view jumped to the bottom.")
    expect(snap.model.steps.find((s) => s.result === "fail")?.code).toBe("mvh00000001-L0044")
  })

  it("refuses drift, failed quiet control, verdict mismatches, and unknown or missing route", () => {
    const drift = {
      ...yesReading,
      phases: {
        ...yesReading.phases,
        ordinary: { ...yesReading.phases.ordinary, afterOutputFirstLine: 9, afterOutputFirstLineConfirm: 9 },
      },
    }
    expect(() => cardFor("unsupported", drift)).toThrow(/multiplexer viewport-hold phases/)
    expect(() => cardFor("supported", snapReading)).toThrow(/multiplexer viewport-hold phases/)
    const shortQuiet = {
      ...yesReading,
      phases: { ...yesReading.phases, ordinary: { ...yesReading.phases.ordinary, quietWaitMs: 50 } },
    }
    expect(() => cardFor("supported", shortQuiet)).toThrow(/multiplexer viewport-hold phases/)
    expect(() => cardFor("supported", { ...yesReading, route: undefined })).toThrow()
    expect(() => cardFor("supported", { ...yesReading, route: "" })).toThrow()
    expect(() => cardFor("supported", { ...yesReading, route: "some unknown scroll route" })).toThrow(
      /recognized scroll key or command/,
    )
    expect(() =>
      cardFor("supported", {
        ...yesReading,
        route: "tmux delivered copy-mode keys (kitty Page_Up; exit with q)",
      }),
    ).toThrow(/recognized scroll key or command/)
  })
})

describe("Piece 82 Point 4 & Piece 131 (b): Herdr extensions.osc9-progress (#34529)", () => {
  // Wire the real Herdr grader (muxOsc9ProgressGrade) into the page reader (evidenceFacts) so the two cannot drift.
  type ProgressOuterRead = Parameters<typeof muxOsc9ProgressGrade>[0]
  const seen = { herdrProgressCheck: true, wholeWindowUnchanged: true, fenceAnswered: true }
  const outerRead = (passedOn: "title" | "title-by-setting" = "title-by-setting"): ProgressOuterRead => ({
    status: "measured",
    outer: { app: "kitty", version: "0.51.1" },
    target: "OSC 9;4 (progress)",
    targetSent: false,
    passedOn,
    trace: { lines: 12, sha256: "a".repeat(64), window: { offset: 0, endOffset: 512 } },
    detail: { nonce: "tdv-prog-1", commands: { control: 10, titleBySetting: 11 }, unknown: { lines: [] } },
  })
  const storedFromGrader = (read: ProgressOuterRead = outerRead()) => {
    const graded = muxOsc9ProgressGrade(read, { pass: false, response: JSON.stringify(seen) })
    expect(graded.observation?.outcome).toBe("unsupported")
    expect(graded.response).toBeDefined()
    return {
      runId: "piece131-b",
      subjectId: "herdr",
      featureId: "extensions.osc9-progress",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b]9;4;1;50\x07", "\x1b]2;tdv-prog-1\x07", "tdv-prog-1"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback: JSON.parse(graded.response!) as Record<string, unknown>,
      assertions: graded.assertions ?? [],
    } as unknown as StoredEvidence
  }

  it("renders the decided Expected, Actual and window-title+text+window evidence from the real Herdr grader", () => {
    const stored = storedFromGrader(outerRead("title-by-setting"))
    const evidence = evidenceSentences("extensions.osc9-progress", evidenceFacts(stored))
    const events = stored.writes.map((sequence) => ({ kind: "write" as const, sequence }))
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc9-progress",
      featureName: "Progress indicator",
      shortSubjectName: "Herdr",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: evidence,
      exchange: { status: "unsupported", evidence, writes: stored.writes, events, assertions: stored.assertions },
    } as never)
    expect(model.expected?.words).toBe("The window shows the progress")
    expect(model.received?.words).toBe(
      "The window doesn't change; Herdr uses this command only for coding agents it knows",
    )
    expect(model.steps.find((s) => s.result === "fail")?.code).toBe("ESC ]9;4;1;50 BEL")
    expect(evidence[1]).toBe(
      "The OSC 9;4 command did not reach the terminal around it, but the window title and the text sent after it did, with the multiplexer's window_title setting on. Nothing changed in the window.",
    )
    const directTitle = evidenceSentences("extensions.osc9-progress", evidenceFacts(storedFromGrader(outerRead("title"))))
    expect(directTitle[1]).toBe(
      "The OSC 9;4 command did not reach the terminal around it, but the window title and the text sent after it did. Nothing changed in the window.",
    )
  })

  it("refuses when the window title, printed text control, or wholeWindowUnchanged is missing", () => {
    const base = storedFromGrader(outerRead("title-by-setting"))
    const cb = base.callback as { outerCommands: Record<string, unknown>; seen: Record<string, unknown> }
    expect(() =>
      evidenceFacts({
        ...base,
        callback: { ...cb, outerCommands: { ...cb.outerCommands, passedOn: undefined } },
      }),
    ).toThrow(/progress outer-log reading/)
    expect(() =>
      evidenceFacts({
        ...base,
        callback: { ...cb, seen: { ...cb.seen, wholeWindowUnchanged: false } },
      }),
    ).toThrow(/progress outer-log reading/)
    expect(() =>
      evidenceFacts({
        ...base,
        callback: {
          ...cb,
          outerCommands: {
            ...cb.outerCommands,
            detail: { nonce: "tdv-prog-1", commands: { titleBySetting: 11 }, unknown: { lines: [] } },
          },
        },
      }),
    ).toThrow(/progress outer-log reading/)
  })
})

describe("Piece 91: Herdr extensions.kitty-graphics.animation first-frame-only (#34529)", () => {
  const blank = `sha256:${"0".repeat(64)}`
  const frame1 = `sha256:${"1".repeat(64)}`
  const whole = `sha256:${"2".repeat(64)}`
  const baseCb = {
    playbackElapsedMs: 300,
    playbackSamples: Array.from({ length: 5 }, (_, i) => ({ digest: frame1, wholeDigest: whole, completedAtMs: 1000 + i * 300 })),
    outerPlaysAnimation: { controlRunId: "539844bd99c5080400e866d488ea4923", terminalId: "kitty", version: "0.51.1" },
    replies: [{ label: "start playback", readback: { match: ["\x1b_Gi=173534041;OK\x1b\\", "i=173534041", "OK"], reason: "reply" } }],
    digests: {
      blank,
      reference: frame1,
      still: [frame1, frame1],
      clientFrame: [frame1, frame1],
      clientFrameWhole: [whole, whole],
    },
  }
  const mkAnim = (callback: unknown) =>
    ({
      runId: "piece91-herdr-anim",
      featureId: "extensions.kitty-graphics.animation",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "screenshot",
      writes: ["\x1b_Ga=t,i=173534041,f=24,s=16,v=32;/wAA\x1b\\"],
      queries: [],
      frameKinds: ["pixels"],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "negative", expected: "The static image matches...", observed: JSON.stringify(callback) }],
    }) as unknown as StoredEvidence

  it("renders decided Herdr animation No without naming the outer terminal or run id", () => {
    const stored = mkAnim(baseCb)
    const ev = evidenceSentences("extensions.kitty-graphics.animation", evidenceFacts(stored))
    expect(ev).toEqual([
      "Sent a two-frame animation and checked both timed playback and manual frame selection.",
      "The first image showed, and neither timed playback nor selecting the second frame changed it.",
    ])
    expect(ev.join(" ").toLowerCase()).not.toContain("kitty")
    const events = [
      { kind: "write" as const, sequence: "\x1b_Ga=t,i=173534041,f=24,s=16,v=32;/wAA\x1b\\" },
      { kind: "query" as const, sequence: "\x1b_Ga=a,i=173534041,s=3,v=1\x1b\\", reason: "reply", raw: "\x1b_Gi=173534041;OK\x1b\\", match: ["\x1b_Gi=173534041;OK\x1b\\"] },
    ]
    const m = buildCardModel({
      status: "unsupported",
      featureId: "extensions.kitty-graphics.animation",
      featureName: "Kitty graphics animation",
      shortSubjectName: "Herdr",
      subjectKind: "mux",
      assertionType: "screenshot",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: ev,
      exchange: { status: "unsupported", evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
    } as never)
    expect(m.expected?.words).toBe("The animation plays")
    expect(m.received?.words).toBe("The multiplexer accepts the animation, but only the first image shows")
    expect(m.steps.find((s) => s.result === "fail")?.code).toMatch(/^ESC _Ga=a,.*\bs=3/)
  })

  it("refuses mux animation reading when outer control, playback samples, or hand selection are missing", () => {
    expect(() => evidenceFacts(mkAnim({ ...baseCb, outerPlaysAnimation: { controlRunId: "", terminalId: "kitty", version: "0.51.1" } }))).toThrow(
      /multiplexer moving-image pictures/,
    )
    expect(() => evidenceFacts(mkAnim({ ...baseCb, playbackSamples: baseCb.playbackSamples.slice(0, 2) }))).toThrow(
      /multiplexer moving-image pictures/,
    )
    expect(() =>
      evidenceFacts(mkAnim({ ...baseCb, digests: { ...baseCb.digests, clientFrame: [frame1, blank] } })),
    ).toThrow(/multiplexer moving-image pictures/)
  })
})

describe("Piece 91: tmux sgr.overline and sgr.underline-color-indexed client capability (#34529)", () => {
  const mkTmuxSgr = (featureId: "sgr.overline" | "sgr.underline-color-indexed", features: string[]) => {
    const inner = {
      picture: { region: { top: 3, left: 3, bottom: 3, right: 10 } },
      tmuxClient: { terminal: "ghostty 1.4.0", features },
      ...(featureId === "sgr.underline-color-indexed"
        ? {
            colors: [
              { index: 2, outer: "181,189,104", tmux: "0,128,0", apart: true },
              { index: 6, outer: "138,190,183", tmux: "0,128,128", apart: true },
            ],
          }
        : {}),
    }
    const callback = featureId === "sgr.overline" ? { sgr: "16", capture: JSON.stringify(inner) } : inner
    const writes =
      featureId === "sgr.overline"
        ? ["\x1b[0m\x1b[2J\x1b[3;3H\x1b[53mAaBb 0123456789 - terminal text\x1b[0m"]
        : ["\x1b[0m\x1b[2J\x1b[3;3H\x1b[4m\x1b[58:5:2mAaBb\x1b[0m", "\x1b[0m\x1b[2J\x1b[3;3H\x1b[4m\x1b[58:5:6mAaBb\x1b[0m"]
    return {
      runId: "piece91-tmux-sgr",
      featureId,
      subjectKind: "mux",
      os: "linux",
      status: "supported",
      assertionType: "screenshot",
      writes,
      queries: [],
      frameKinds: ["pixels"],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "positive", expected: featureId, observed: JSON.stringify(inner) }],
    } as unknown as StoredEvidence
  }

  it("renders decided tmux Yes sentences without naming the outer terminal", () => {
    for (const [id, want, stepCode] of [
      ["sgr.overline", "tmux draws the line when the terminal around it says that it can", /^ESC \[ 53 m$/],
      [
        "sgr.underline-color-indexed",
        "tmux passes the palette number on when the terminal around it says that it takes one",
        /^ESC \[ 58:5:2 m$/,
      ],
    ] as const) {
      const stored = mkTmuxSgr(id, ["256", "RGB", "overline", "usstyle"])
      const ev = evidenceSentences(id, evidenceFacts(stored))
      expect(ev.join(" ").toLowerCase()).not.toContain("ghostty")
      const events = stored.writes.map((sequence) => ({ kind: "write" as const, sequence }))
      const m = buildCardModel({
        status: "supported",
        featureId: id,
        featureName: id,
        shortSubjectName: "tmux",
        subjectKind: "mux",
        assertionType: "screenshot",
        declaredSequence: id === "sgr.overline" ? "ESC [ 53 m" : "ESC [ 58 : 5 : Ps m",
        expectedSentence: "",
        traceEvidence: ev,
        exchange: { status: "supported", evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
      } as never)
      expect(m.received?.words).toBe(want)
      expect(m.steps.find((s) => s.result === "pass")?.code).toMatch(stepCode)
    }
  })

  it("refuses tmux client SGR reading when the required capability is missing", () => {
    expect(() => evidenceFacts(mkTmuxSgr("sgr.overline", ["256", "RGB"]))).toThrow(/tmux client capability reading/)
    expect(() => evidenceFacts(mkTmuxSgr("sgr.underline-color-indexed", ["256", "overline"]))).toThrow(
      /tmux client capability reading/,
    )
  })
})

describe("Piece 91: multiplexer extensions.osc52-read Yes and outer-log No (#34529)", () => {
  it("renders decided mux Yes and outer-log No sentences with real writes/events and mark on OSC 52 query", () => {
    const yesEvents = [
      { kind: "write" as const, sequence: "\x1b]52;c;dGVybWluZm8tb3NjNTItMQ==\x07" },
      { kind: "query" as const, sequence: "\x1b]52;c;?\x07", reason: "reply", raw: "\x1b]52;c;dGVybWluZm8tb3NjNTItMQ==\x07\x1b[?62;52c", match: ["\x1b]52;c;dGVybWluZm8tb3NjNTItMQ==\x07"] },
    ]
    const mYes = buildCardModel({
      status: "supported",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      shortSubjectName: "Zellij",
      subjectKind: "mux",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 52 ; c ; ? BEL",
      expectedSentence: "",
      traceEvidence: ["The terminal sent back 2 replies: ESC [ 1;1 R, terminfo-osc52-1."],
      exchange: {
        status: "supported",
        evidence: ["The terminal sent back 2 replies: ESC [ 1;1 R, terminfo-osc52-1."],
        writes: [yesEvents[0]!.sequence],
        events: yesEvents,
        assertions: [
          {
            kind: "positive",
            expected: "OSC 52 c returns the independently written nonce",
            observed: "\x1b]52;c;dGVybWluZm8tb3NjNTItMQ==\x07",
          },
        ],
      },
    } as never)
    expect(mYes.received?.words).toBe(
      "The multiplexer passes the question on, and the terminal around it has to allow reading",
    )
    expect(mYes.steps.find((s) => s.result === "pass")?.code).toBe("ESC ]52;c;? BEL")

    const noEvents = [
      { kind: "write" as const, sequence: "\x1b]52;c;dGVybWluZm8tb3NjNTItMg==\x07" },
      { kind: "query" as const, sequence: "\x1b]52;c;?\x07", reason: "sentinel", raw: "\x1b[?62;52c", match: null },
      { kind: "write" as const, sequence: "\x1b[1;1H\x1b[2Ktdv-title-111111111111111111111111\x1b[0m" },
      { kind: "write" as const, sequence: "\x1b]2;tdv-title-111111111111111111111111\x1b\\" },
    ]
    const evNo = [
      "Read the log of the terminal around the multiplexer to see which commands it got.",
      "The question for the clipboard did not reach it, but the text and the title sent after it did.",
    ]
    const mNo = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      shortSubjectName: "Herdr",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 52 ; c ; ? BEL",
      expectedSentence: "",
      traceEvidence: evNo,
      exchange: {
        status: "unsupported",
        evidence: evNo,
        writes: noEvents.filter((e) => e.kind === "write").map((e) => e.sequence),
        events: noEvents,
        assertions: [
          {
            kind: "negative",
            expected:
              "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no the question for the clipboard (OSC 52) line",
            observed: "{}",
          },
        ],
      },
    } as never)
    expect(mNo.received?.words).toBe(
      "The multiplexer lets a program write to the clipboard, but doesn't answer when it asks to read it",
    )
    expect(mNo.steps.find((s) => s.result === "fail")?.code).toBe("ESC ]52;c;? BEL")
  })
})

describe("Piece 91: multiplexer modes.color-scheme-reporting portal switch (#34529)", () => {
  const mk2031 = (status: "supported" | "unsupported") => {
    const callback = {
      off: { report: "", answer: "1" },
      on: [
        { report: status === "supported" ? "\x1b[?997;2n" : "", answer: "2" },
        { report: status === "supported" ? "\x1b[?997;1n" : "", answer: "1" },
      ],
      offAgain: { report: "", answer: "2" },
    }
    return {
      runId: "piece91-2031",
      featureId: "modes.color-scheme-reporting",
      subjectKind: "mux",
      os: "linux",
      status,
      assertionType: "query_reply",
      writes: ["\x1b[?2031h", "\x1b[?2031l"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "2031", observed: JSON.stringify(callback) }],
    } as unknown as StoredEvidence
  }

  it("renders decided mux Yes, proposed mux No, and says multiplexer (not app) in evidence", () => {
    for (const [status, want] of [
      ["supported", "The multiplexer tells the program when the terminal around it switches between light and dark"],
      ["unsupported", "The multiplexer doesn't tell the program when the terminal around it switches between light and dark"],
    ] as const) {
      const stored = mk2031(status)
      const ev = evidenceSentences("modes.color-scheme-reporting", evidenceFacts(stored))
      if (status === "unsupported") expect(ev[1]).toContain("the multiplexer named the right theme")
      const events = [
        { kind: "write" as const, sequence: "\x1b[?2031h" },
        { kind: "query" as const, sequence: "", reason: status === "supported" ? "reply" : "timeout", raw: status === "supported" ? "\x1b[?997;2n" : "", match: status === "supported" ? ["\x1b[?997;2n"] : null },
        { kind: "write" as const, sequence: "\x1b[?2031l" },
      ]
      const m = buildCardModel({
        status,
        featureId: "modes.color-scheme-reporting",
        featureName: "Color scheme reporting",
        shortSubjectName: "Zellij",
        subjectKind: "mux",
        assertionType: "query_reply",
        declaredSequence: "ESC [ ? 2031 h",
        expectedSentence: "",
        traceEvidence: ev,
        exchange: { status, evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
      } as never)
      expect(m.received?.words).toBe(want)
    }
  })
})

describe("Piece 91: Screen modes.alt-scroll-1007 single-screen outer-log (#34529)", () => {
  const samePic = `sha256:${"a".repeat(64)}`
  const graded = {
    outerCommands: {
      status: "measured",
      outer: { app: "kitty", version: "0.51.1" },
      target: "mode 1007",
      targetSent: false,
      passedOn: "title",
      detail: { nonce: "tdv-title-1007", commands: { control: 0, title: 40 }, unknown: { lines: [] } },
    },
    seen: {
      control: "\x1b[<64;31;11Ma",
      reset: "\x1b[A\x1b[A\x1b[Aa",
      set: "\x1b[A\x1b[A\x1b[Aa",
      again: "\x1b[A\x1b[A\x1b[Aa",
      pictures: { main: samePic, alternate: samePic, restored: samePic, switches: false },
      screenSingleScreen: true,
    },
  }
  const mk1007 = (callback: unknown) =>
    ({
      runId: "piece91-1007",
      featureId: "modes.alt-scroll-1007",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b[?1049h", "\x1b[?1007l", "\x1b[?1007h", "\x1b[?1007l", "\x1b[?1049l", "tdv-title-1007"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "negative", expected: "no mode 1007 line", observed: JSON.stringify(callback) }],
    }) as unknown as StoredEvidence

  it("renders Screen single-screen alt-scroll No via run-sentences with note only in evidence", () => {
    const stored = mk1007(graded)
    const ev = evidenceSentences("modes.alt-scroll-1007", evidenceFacts(stored))
    expect(ev[1]).toContain("Screen has no second screen as delivered, so the wheel was tried on the one it has")
    const events = [
      { kind: "write" as const, sequence: "\x1b[?1049h" },
      { kind: "write" as const, sequence: "\x1b[?1007l" },
      { kind: "query" as const, sequence: "", reason: "reply", raw: "\x1b[<64;31;11Ma", match: ["\x1b[<64;31;11Ma"] },
      { kind: "query" as const, sequence: "", reason: "reply", raw: "\x1b[A\x1b[A\x1b[Aa", match: ["\x1b[A\x1b[A\x1b[Aa"] },
      { kind: "write" as const, sequence: "\x1b[?1007h" },
      { kind: "query" as const, sequence: "", reason: "reply", raw: "\x1b[A\x1b[A\x1b[Aa", match: ["\x1b[A\x1b[A\x1b[Aa"] },
      { kind: "write" as const, sequence: "\x1b[?1007l" },
      { kind: "query" as const, sequence: "", reason: "reply", raw: "\x1b[A\x1b[A\x1b[Aa", match: ["\x1b[A\x1b[A\x1b[Aa"] },
      { kind: "write" as const, sequence: "\x1b[?1049l" },
    ]
    const m = buildCardModel({
      status: "unsupported",
      featureId: "modes.alt-scroll-1007",
      featureName: "Alternate scroll",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC [ ? 1007 h",
      expectedSentence: "",
      traceEvidence: ev,
      exchange: { status: "unsupported", evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
    } as never)
    expect(m.received?.words).toBe("The wheel sends arrow keys here whether the mode is on or off")
    expect(m.received?.value).toBeUndefined()
    expect(m.contextNote).toBeUndefined()
    expect(m.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ ?1007 h")
  })

  it("refuses Screen single-screen alt-scroll reading when pictures differ or wheel replies are missing", () => {
    expect(() =>
      evidenceFacts(
        mk1007({
          ...graded,
          seen: { ...graded.seen, pictures: { ...graded.seen.pictures, alternate: `sha256:${"b".repeat(64)}` } },
        }),
      ),
    ).toThrow(/single-screen alt-scroll reading/)
    expect(() => evidenceFacts(mk1007({ ...graded, seen: { ...graded.seen, set: "a" } }))).toThrow(
      /single-screen alt-scroll reading/,
    )
  })
})

describe("Piece 91: Screen modes.synchronized-output outer-log & SGR 59 reset (#34529)", () => {
  const graded = {
    outerCommands: {
      status: "measured",
      outer: { app: "kitty", version: "0.51.1" },
      target: "DEC mode 2026 (synchronized output)",
      targetSent: false,
      findings: { directKittyControlVerified: true },
      passedOn: "title",
      trace: { lines: 2, sha256: "a".repeat(64) },
      detail: {
        nonce: "tdv-title-sync1",
        commands: { control: 0, title: 40 },
        unknown: { lines: [] },
        directControl: { commandPresent: true, controlRunId: "14300000000000000000000000000143" },
      },
    },
    seen: { screenSyncOutputLog: true, fence: { row: 1, col: 1 } },
  }
  const mkSync = (callback: unknown) =>
    ({
      runId: "piece91-sync",
      featureId: "modes.synchronized-output",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b[?2026h", "\x1b[?2026l", "tdv-title-sync1", "\x1b]2;tdv-title-sync1\x1b\\"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [
        {
          kind: "negative",
          expected:
            "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no DEC mode 2026 (synchronized output) line",
          observed: JSON.stringify(callback),
        },
      ],
    }) as unknown as StoredEvidence

  it("renders Screen synchronized-output outer-log No and SGR 59 reset outer-log No", () => {
    const stored = mkSync(graded)
    const ev = evidenceSentences("modes.synchronized-output", evidenceFacts(stored))
    expect(ev[1]).toBe(
      "The command that turns synchronized output on did not reach it, but the text and the title sent after it did.",
    )
    const events = stored.writes.map((sequence) => ({ kind: "write" as const, sequence }))
    const m = buildCardModel({
      status: "unsupported",
      featureId: "modes.synchronized-output",
      featureName: "Synchronized output",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC [ ? 2026 h",
      expectedSentence: "",
      traceEvidence: ev,
      exchange: { status: "unsupported", evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
    } as never)
    expect(m.received?.words).toBe("The multiplexer doesn’t pass the command on")
    expect(m.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ ?2026 h")

    const sgr59Ev = [
      "Read the log of the terminal around the multiplexer to see which commands it got.",
      "The SGR 59 underline-colour reset did not reach it, but the title change sent after it did.",
    ]
    const sgr59Writes = ["\x1b[4m\x1b[58:2::255:0:0mA\x1b[59mB\x1b[0m"]
    const m59 = buildCardModel({
      status: "unsupported",
      featureId: "sgr.underline-color-reset",
      featureName: "Reset underline color",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC [ 59 m",
      expectedSentence: "",
      traceEvidence: sgr59Ev,
      exchange: {
        status: "unsupported",
        evidence: sgr59Ev,
        writes: sgr59Writes,
        events: sgr59Writes.map((sequence) => ({ kind: "write" as const, sequence })),
        assertions: [],
      },
    } as never)
    expect(m59.received?.words).toBe("The multiplexer doesn’t pass the command on")
  })

  it("refuses Screen synchronized-output outer-log reading without direct control or fence", () => {
    expect(() =>
      evidenceFacts(
        mkSync({
          ...graded,
          outerCommands: { ...graded.outerCommands, findings: { directKittyControlVerified: false } },
        }),
      ),
    ).toThrow(/synchronized-output outer-log reading/)
    expect(() => evidenceFacts(mkSync({ ...graded, seen: { screenSyncOutputLog: true } }))).toThrow(
      /synchronized-output outer-log reading/,
    )
  })
})

describe("Piece 113: Screen modes.color-scheme-reporting outer-log (#34529)", () => {
  it("renders Screen color-scheme outer-log No, refuses missing checks, and keeps Screen OSC 3008 and DECSCLM", () => {
    const nonce = "tdv-title-scheme1"
    const graded = {
      outerCommands: {
        status: "measured",
        outer: { app: "kitty", version: "0.51.1" },
        target: "DEC mode 2031 (color scheme reporting)",
        targetSent: false,
        findings: { directKittyControlVerified: true },
        passedOn: "title",
        trace: { lines: 2, sha256: "b".repeat(64) },
        detail: {
          nonce,
          commands: { control: 0, title: 40 },
          unknown: { lines: [] },
          directControl: { commandPresent: true, controlRunId: "31300000000000000000000000000313" },
        },
      },
      seen: {
        screenColorSchemeLog: true,
        command: "\x1b[?2031h",
        schemeQuery: "\x1b[?996n",
        schemeRaw: "\x1b[?62;c",
        schemeSilent: true,
        noReport997: true,
        postModeRaw: "\x1b[1;1R\x1b[?62;c",
        fence: { row: 1, col: 1 },
      },
    }
    const writes = [
      "\x1b[?996n",
      "\x1b[?2031h",
      "\x1b[?2031l",
      `\x1b[1;1H\x1b[2K\x1b[38;5;34m${nonce}\x1b[0m`,
      `\x1b]2;${nonce}\x1b\\`,
    ]
    const queries = [
      { sequence: "\x1b[?996n", match: null, reason: "sentinel" },
      { sequence: "\x1b[6n", match: ["\x1b[1;1R"], reason: "match" },
    ]
    const events = [
      { kind: "query" as const, sequence: "\x1b[?996n", match: null },
      { kind: "write" as const, sequence: "\x1b[?2031h" },
      { kind: "write" as const, sequence: "\x1b[?2031l" },
      { kind: "query" as const, sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
      { kind: "write" as const, sequence: `\x1b[1;1H\x1b[2K\x1b[38;5;34m${nonce}\x1b[0m` },
      { kind: "write" as const, sequence: `\x1b]2;${nonce}\x1b\\` },
    ]
    const mkScheme = (callback: unknown, status: "supported" | "unsupported" = "unsupported") =>
      ({
        runId: "piece113-scheme",
        featureId: "modes.color-scheme-reporting",
        subjectKind: "mux",
        os: "linux",
        status,
        assertionType: "buffer_state",
        writes,
        queries,
        frameKinds: [],
        exchangeExtra: {},
        callback,
        assertions: [
          {
            kind: "negative",
            expected:
              "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no DEC mode 2031 (color scheme reporting) line",
            observed: JSON.stringify(callback),
          },
        ],
      }) as unknown as StoredEvidence

    const stored = mkScheme(graded)
    const ev = evidenceSentences("modes.color-scheme-reporting", evidenceFacts(stored))
    expect(ev).toEqual([
      "Read the log of the terminal around the multiplexer to see which commands it got: the command that turns color scheme reporting on did not reach it, while the text and the title sent after it did.",
      "The multiplexer did not answer the light-or-dark question and sent no color-scheme report.",
    ])
    const m = buildCardModel({
      status: "unsupported",
      featureId: "modes.color-scheme-reporting",
      featureName: "Color scheme reporting",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC [ ? 2031 h",
      expectedSentence: "",
      traceEvidence: ev,
      exchange: { status: "unsupported", evidence: ev, writes, events, assertions: stored.assertions },
    } as never)
    expect(m.expected?.words).toBe("The program learns whether the terminal is light or dark")
    expect(m.expected?.code).toBe("ESC [ ?997;1 n")
    expect(m.expected?.codeNote).toBe("1 = dark, 2 = light")
    expect(m.received?.words).toBe(
      "The multiplexer doesn't say whether it's light or dark, and doesn't pass the request on to the terminal around it",
    )
    expect(m.verdict?.tone).toBe("no")
    expect(m.verdict?.text).toBe(
      "The multiplexer doesn't say whether it's light or dark, and doesn't pass the request on to the terminal around it.",
    )
    expect(m.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ ?2031 h")

    // Any missing or wrong required proof field must stop the build.
    for (const bad of [
      mkScheme({ ...graded, seen: { ...graded.seen, schemeSilent: false } }),
      mkScheme({ ...graded, seen: { ...graded.seen, schemeSilent: undefined } }),
      mkScheme({ ...graded, seen: { ...graded.seen, noReport997: false } }),
      mkScheme({ ...graded, seen: { ...graded.seen, noReport997: undefined } }),
      mkScheme({ ...graded, seen: { ...graded.seen, fence: null } }),
      mkScheme({
        ...graded,
        outerCommands: { ...graded.outerCommands, findings: { directKittyControlVerified: false } },
      }),
      mkScheme({
        ...graded,
        outerCommands: {
          ...graded.outerCommands,
          detail: { ...graded.outerCommands.detail, directControl: { commandPresent: false } },
        },
      }),
      mkScheme({ ...graded, outerCommands: { ...graded.outerCommands, targetSent: true } }),
      mkScheme({ ...graded, outerCommands: { ...graded.outerCommands, passedOn: "nothing" } }),
      mkScheme(graded, "supported"),
    ]) {
      expect(() => evidenceFacts(bad)).toThrow(/color-scheme outer-log reading/)
    }

    // Screen's two other new answers (OSC 3008 & DECSCLM via Kitty outer log) already have card sentences and readers.
    const osc3008Callback = {
      outerCommands: {
        status: "measured",
        outer: { app: "kitty", version: "0.51.1" },
        target: "OSC 3008",
        targetSent: false,
        passedOn: "title",
        trace: { lines: 2, sha256: "c".repeat(64) },
        detail: { nonce: "tdv-osc3008-1", commands: { control: 0, title: 12 }, unknown: { lines: [] } },
      },
    }
    const osc3008Stored = {
      runId: "piece113-osc3008",
      featureId: "extensions.osc3008-context",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b]3008;start=1;type=command\x1b\\", "tdv-osc3008-1", "\x1b]2;tdv-osc3008-1\x1b\\"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback: osc3008Callback,
      assertions: [
        {
          kind: "negative",
          expected:
            "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no OSC 3008 line",
          observed: JSON.stringify(osc3008Callback),
        },
      ],
    } as unknown as StoredEvidence
    const osc3008Ev = evidenceSentences("extensions.osc3008-context", evidenceFacts(osc3008Stored))
    const m3008 = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc3008-context",
      featureName: "OSC 3008 context",
      shortSubjectName: "Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 3008 ; ... ST",
      expectedSentence: "",
      traceEvidence: osc3008Ev,
      exchange: {
        status: "unsupported",
        evidence: osc3008Ev,
        writes: osc3008Stored.writes,
        events: osc3008Stored.writes.map((sequence) => ({ kind: "write" as const, sequence })),
        assertions: osc3008Stored.assertions,
      },
    } as never)
    expect(m3008.expected?.words).toBe("The multiplexer passes the command on")
    expect(m3008.received?.words).toBe("The multiplexer doesn’t pass the command on")
  })
})

describe("Piece 91: multiplexer outer-title log rows (OSC 0/1/2, XTWINOPS 22/23) (#34529)", () => {
  const titleWrites = (code: 0 | 1 | 2) => [
    "\x1b]2;tdv-first-111111111111111111111111\x1b\\",
    "\x1b]7654;tdv-made-111111111111111111111111\x07",
    `\x1b]${code};tdv-second-111111111111111111111111\x07`,
    "\x1b[1;1H\x1b[2K\x1b[38;5;34mtdv-title-111111111111111111111111\x1b[0m",
    "\x1b]2;tdv-last-111111111111111111111111\x1b\\",
  ]
  const stackWrites = [
    "\x1b]2;tdv-first-111111111111111111111111\x1b\\",
    "\x1b[22;0t",
    "\x1b]2;tdv-second-111111111111111111111111\x1b\\",
    "\x1b[23;0t",
    "\x1b[1;1H\x1b[2K\x1b[38;5;34mtdv-title-111111111111111111111111\x1b[0m",
    "\x1b]2;tdv-last-111111111111111111111111\x1b\\",
  ]
  const mk = (
    featureId: string,
    status: "supported" | "unsupported",
    expected: string,
    findings: Record<string, boolean>,
    writes: string[],
  ) => {
    const callback = {
      readFrom: "the outer terminal's log",
      outerCommands: { status: "measured", passedOn: "title", findings },
    }
    return {
      runId: "piece91-title",
      featureId,
      subjectKind: "mux",
      os: "linux",
      status,
      assertionType: "buffer_state",
      writes,
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: status === "supported" ? "positive" : "negative", expected, observed: JSON.stringify(callback) }],
    } as unknown as StoredEvidence
  }

  it("renders OSC 0/1/2 and XTWINOPS 22/23 cards with real writes/events and exact step marks", () => {
    const build = (stored: StoredEvidence, featureName: string, shortSubjectName: string, declaredSequence: string) => {
      const ev = evidenceSentences(stored.featureId, evidenceFacts(stored))
      const events = stored.writes.map((sequence) => ({ kind: "write" as const, sequence }))
      const model = buildCardModel({
        status: stored.status,
        featureId: stored.featureId,
        featureName,
        shortSubjectName,
        subjectKind: "mux",
        assertionType: "buffer_state",
        declaredSequence,
        expectedSentence: "",
        traceEvidence: ev,
        exchange: { status: stored.status, evidence: ev, writes: stored.writes, events, assertions: stored.assertions },
      } as never)
      return { ev, model }
    }

    const osc0No = build(
      mk(
        "extensions.osc0-icon-title",
        "unsupported",
        "OSC 0 reaches the outer terminal as the window title and as the icon name",
        { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: true },
        titleWrites(0),
      ),
      "OSC 0",
      "Zellij",
      "ESC ] 0 ; Pt BEL",
    )
    expect(osc0No.model.received?.words).toBe("The multiplexer passes the title on, but not the icon name")
    expect(osc0No.model.steps.find((s) => s.result === "fail")?.code).toMatch(/^ESC \]0;/)

    const osc1Ignored = build(
      mk(
        "extensions.osc1-icon",
        "unsupported",
        "OSC 1 reaches the outer terminal as the icon name and leaves the window title alone",
        { first: true, made: false, title: false, icon: false, restored: false, other: false, closed: true },
        titleWrites(1),
      ),
      "OSC 1",
      "Herdr",
      "ESC ] 1 ; Pt BEL",
    )
    expect(osc1Ignored.model.received?.words).toBe("The multiplexer passes the title on, but not the icon name")
    expect(osc1Ignored.model.steps.find((s) => s.result === "fail")?.code).toMatch(/^ESC \]1;/)

    // OSC 1 title change decides without closing text (closed: false).
    const osc1Replaces = build(
      mk(
        "extensions.osc1-icon",
        "unsupported",
        "OSC 1 reaches the outer terminal as the icon name and leaves the window title alone",
        { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: false },
        titleWrites(1),
      ),
      "OSC 1",
      "Zellij",
      "ESC ] 1 ; Pt BEL",
    )
    expect(osc1Replaces.ev[1]).toBe("The name we sent arrived as the window title, not as the icon name.")
    expect(osc1Replaces.model.received?.words).toBe("The multiplexer turns an icon name into a new window title")
    expect(osc1Replaces.model.steps.find((s) => s.result === "fail")?.code).toMatch(/^ESC \]1;/)

    // OSC 1 changing both title and icon name says "changes the window title too".
    const osc1Both = build(
      mk(
        "extensions.osc1-icon",
        "unsupported",
        "OSC 1 reaches the outer terminal as the icon name and leaves the window title alone",
        { first: true, made: false, title: true, icon: true, restored: false, other: false, closed: true },
        titleWrites(1),
      ),
      "OSC 1",
      "Zellij",
      "ESC ] 1 ; Pt BEL",
    )
    expect(osc1Both.ev[1]).toBe("The name we sent arrived as the window title and as the icon name.")
    expect(osc1Both.model.received?.words).toBe("The multiplexer changes the window title too")

    const osc2Yes = build(
      mk(
        "extensions.osc2-title",
        "supported",
        "OSC 2 reaches the outer terminal as the window title",
        { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: true },
        titleWrites(2),
      ),
      "OSC 2 window title",
      "Herdr",
      "ESC ] 2 ; Pt BEL",
    )
    expect(osc2Yes.model.received?.words).toBe("The multiplexer passes the title on to the terminal around it")
    expect(osc2Yes.model.steps.find((s) => s.result === "pass")?.code).toMatch(/^ESC \]2;tdv-second-/)

    const xt22Yes = build(
      mk(
        "device.xtwinops-22",
        "supported",
        "the first title reaches the outer terminal again after the pop",
        { first: true, made: false, title: true, icon: false, restored: true, other: false, closed: true },
        stackWrites,
      ),
      "XTWINOPS 22",
      "Screen",
      "ESC [ 22 ; 0 t",
    )
    expect(xt22Yes.model.received?.words).toBe("The multiplexer brings the first title back after the pop")
    expect(xt22Yes.model.steps.find((s) => s.result === "pass")?.code).toBe("ESC [ 22;0 t")

    const xt23No = build(
      mk(
        "device.xtwinops-23",
        "unsupported",
        "the first title reaches the outer terminal again after the pop",
        { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: true },
        stackWrites,
      ),
      "XTWINOPS 23",
      "Zellij",
      "ESC [ 23 ; 0 t",
    )
    expect(xt23No.model.received?.words).toBe("The first title doesn't come back after the pop")
    expect(xt23No.model.steps.find((s) => s.result === "fail")?.code).toBe("ESC [ 23;0 t")
  })

  it("refuses mux outer-title readings whose controls fail, including OSC 0 without title", () => {
    const missingClose = mk(
      "extensions.osc0-icon-title",
      "unsupported",
      "OSC 0 reaches the outer terminal as the window title and as the icon name",
      { first: true, made: false, title: true, icon: false, restored: false, other: false, closed: false },
      titleWrites(0),
    )
    expect(() => evidenceFacts(missingClose)).toThrow(/multiplexer title log reading/)
    const osc0NoTitle = mk(
      "extensions.osc0-icon-title",
      "unsupported",
      "OSC 0 reaches the outer terminal as the window title and as the icon name",
      { first: true, made: false, title: false, icon: false, restored: false, other: false, closed: true },
      titleWrites(0),
    )
    expect(() => evidenceFacts(osc0NoTitle)).toThrow(/multiplexer title log reading/)
    const madeArrived = mk(
      "extensions.osc2-title",
      "supported",
      "OSC 2 reaches the outer terminal as the window title",
      { first: true, made: true, title: true, icon: false, restored: false, other: false, closed: true },
      titleWrites(2),
    )
    expect(() => evidenceFacts(madeArrived)).toThrow(/multiplexer title log reading/)
  })
})

describe("Piece 82 Point 7: multiplexer modes.decsclm outer-log + 400-line pace (#34529)", () => {
  // Exact output from muxSmoothScrollGrade (packages/probe-defs/src/mux-outer-rows.ts:917-952, 899102ad23).
  const expected =
    "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no mode 4 (smooth scrolling) line"
  const graded = {
    outerCommands: {
      status: "measured",
      outer: { app: "kitty", version: "0.51.1" },
      target: "mode 4 (smooth scrolling)",
      targetSent: false,
      passedOn: "title",
      trace: { lines: 12, sha256: "a".repeat(64) },
      detail: { nonce: "tdv-decsclm-1", commands: { control: 10, title: 11 }, unknown: { lines: [] } },
    },
    seen: {
      fence: { row: 1, col: 1 },
      claimed: false,
      pace: {
        verdict: "same",
        pairs: [
          { off: 18, on: 19 },
          { off: 17, on: 18 },
          { off: 19, on: 18 },
        ],
      },
    },
  }
  const storedForDecsclm = (callback: unknown) =>
    ({
      runId: "piece82-p7",
      featureId: "modes.decsclm",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b[?4h", "tdv-decsclm-1"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "negative", expected, observed: JSON.stringify(callback) }],
    }) as unknown as StoredEvidence

  it("renders Expected, Actual, and the 400-line measured times sentence", () => {
    const stored = storedForDecsclm(graded)
    const evidence = evidenceSentences("modes.decsclm", evidenceFacts(stored))
    const model = buildCardModel({
      status: "unsupported",
      featureId: "modes.decsclm",
      featureName: "Smooth scrolling",
      shortSubjectName: "Zellij",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: evidence,
      exchange: { status: "unsupported", evidence, writes: stored.writes, events: [], assertions: stored.assertions },
    } as never)
    expect(model.expected?.words).toBe("With mode 4 on, the text scrolls smoothly")
    expect(model.received?.words).toBe(
      "The multiplexer doesn't pass the mode on, and the text scrolls just as fast with it as without it",
    )
    expect(evidence[1]).toBe(
      "Scrolling 400 lines took about as long with mode 4 on as off (19 ms on, 18 ms off; 18 ms on, 17 ms off; 18 ms on, 19 ms off).",
    )
  })

  it("refuses when pace verdict is not equal or measured times are missing", () => {
    expect(() =>
      evidenceFacts(
        storedForDecsclm({
          ...graded,
          seen: { ...graded.seen, pace: { verdict: "mixed", pairs: graded.seen.pace.pairs } },
        }),
      ),
    ).toThrow(/smooth-scrolling outer-log reading/)
    expect(() =>
      evidenceFacts(
        storedForDecsclm({
          ...graded,
          seen: { ...graded.seen, pace: { verdict: "same", pairs: [] } },
        }),
      ),
    ).toThrow(/smooth-scrolling outer-log reading/)
  })
})

describe("Piece 82 Point 6: multiplexer modes.focus-tracking outer-log (#34529, watching-139)", () => {
  it("keeps Expected and uses the decided Actual sentence for Screen's mode 1004 outer-log No", () => {
    // Exact assertion & outerCommands fields from stored 34529-watching-139 (Screen 5.0.3).
    const expected =
      "the outer terminal's command record shows the text printed right after it and the window title, passed on the same way, and no mode 1004 line"
    const callback = {
      outerCommands: {
        status: "measured",
        target: "mode 1004",
        targetSent: false,
        findings: { mouse: true },
        passedOn: "title",
        outer: { app: "kitty", version: "0.51.1" },
        trace: { sha256: "bca9ea06d4784781119ed1cc22da1fb10359217acbc33262b57198e167ec673b", lines: 11 },
        detail: {
          nonce: "tdv-title-372248a96ffb44219da1a308",
          commands: { control: 278, title: 381, also: { mouse: true } },
          unknown: { count: 0, lines: [] },
        },
      },
      seen: { decrpm: null, enabled: "a", reset: "a" },
    }
    const stored = {
      runId: "24415b95f27726f8e450d503d7561904",
      featureId: "modes.focus-tracking",
      subjectKind: "mux",
      os: "linux",
      status: "unsupported",
      assertionType: "buffer_state",
      writes: ["\x1b[?1004h", "\x1b[?1004l", "\x1b]2;tdv-title-372248a96ffb44219da1a308\x1b\\"],
      queries: [],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "negative", expected, observed: JSON.stringify(callback) }],
    } as unknown as StoredEvidence
    const evidence = evidenceSentences("modes.focus-tracking", evidenceFacts(stored))
    const model = buildCardModel({
      status: "unsupported",
      featureId: "modes.focus-tracking",
      featureName: "Focus tracking",
      shortSubjectName: "GNU Screen",
      subjectKind: "mux",
      assertionType: "buffer_state",
      declaredSequence: "",
      expectedSentence: "",
      traceEvidence: evidence,
      exchange: { status: "unsupported", evidence, writes: stored.writes, events: [], assertions: stored.assertions },
    } as never)
    expect(model.expected?.words).toBe("Losing and gaining focus are reported")
    expect(model.received?.words).toBe("The multiplexer doesn't pass the mode on, so the program gets no focus reports")
  })
})

describe("Piece 82 Point 5: multiplexer text.wide.emoji-flags (#34529)", () => {
  it("uses the same three flag sentences for multiplexers as for terminals", () => {
    const draw = (status: "supported" | "unsupported", expected: string) =>
      buildCardModel({
        status,
        featureId: "text.wide.emoji-flags",
        featureName: "Emoji flags",
        shortSubjectName: "tmux",
        subjectKind: "mux",
        assertionType: "screenshot",
        declaredSequence: "",
        expectedSentence: "",
        traceEvidence: ["Compared pictures of two countries' flags with plain letters and a wide character, then wrote over each second column."],
        exchange: {
          status,
          writes: ["\u{1F1FA}\u{1F1F8}"],
          events: [{ kind: "write", sequence: "\u{1F1FA}\u{1F1F8}" }],
          assertions: [{ kind: status === "supported" ? "positive" : "negative", expected, observed: "{}" }],
        },
      } as never)

    const yes = draw("supported", "Each flag is a single drawing across two columns")
    expect(yes.expected?.words).toBe("The flag is one character, two columns wide")
    expect(yes.received?.words).toBe("The flag is drawn as one character")

    const no = draw("unsupported", "Each flag is a single drawing across two columns")
    expect(no.expected?.words).toBe("The flag is one character, two columns wide")
    expect(no.received?.words).toBe("The flag is drawn as two separate letters")

    const shaped = draw("supported", "Each flag is one drawing across two columns")
    expect(shaped.expected?.words).toBe("The flag is one picture, two columns wide")
    expect(shaped.received?.words).toBe("The flag is one picture, two columns wide")
  })

  it("names the installed color emoji font and refuses a split-flag No without a drawn color control (#34529 Piece 90)", () => {
    const flagStored = (status: "supported" | "unsupported", colorEmojiControl: Record<string, unknown>) =>
      ({
        runId: "piece90-flags",
        featureId: "text.wide.emoji-flags",
        subjectKind: "app",
        os: "linux",
        status,
        assertionType: "screenshot",
        writes: ["\u{1F600}", "\u{1F1FA}\u{1F1F8}", "\u{1F1FA}\u{1F1E6}"],
        queries: [],
        frameKinds: ["pixels"],
        exchangeExtra: {},
        callback: { colorEmojiControl },
        assertions: [
          {
            kind: status === "supported" ? "positive" : "negative",
            expected: "Each flag is a single drawing across two columns. Overwriting its second column clears both.",
            observed: "{}",
          },
        ],
      }) as unknown as StoredEvidence

    const yes = evidenceSentences(
      "text.wide.emoji-flags",
      evidenceFacts(flagStored("supported", { drawn: true, inColor: true, font: { family: "Noto Color Emoji", version: "2.051" } })),
    )
    expect(yes).toEqual([
      "Compared pictures of two countries' flags with plain letters and a wide character, with Noto Color Emoji as the color emoji font, then wrote over each second column.",
      "Each flag was one drawing, and all of it went away.",
    ])

    const no = evidenceSentences(
      "text.wide.emoji-flags",
      evidenceFacts(flagStored("unsupported", { drawn: true, inColor: true, font: { family: "Noto Color Emoji", version: "2.051" } })),
    )
    expect(no).toEqual([
      "Compared pictures of two countries' flags with plain letters and a wide character, with Noto Color Emoji as the color emoji font, then wrote over each second column.",
      "Both flags began with the same drawing, the letter they share.",
    ])

    expect(() =>
      evidenceFacts(flagStored("unsupported", { drawn: true, inColor: false, font: { family: "Noto Color Emoji", version: "2.051" } })),
    ).toThrow(/color emoji control/)
    expect(() =>
      evidenceFacts(flagStored("unsupported", { drawn: false, inColor: false, font: { family: "Noto Color Emoji", version: "2.051" } })),
    ).toThrow(/color emoji control/)
  })
})

describe("Piece 82 Point 8: Zellij shell marks record and 133;Z / 633;Z sent pattern (#34529)", () => {
  it("says 'the multiplexer's own record' and matches 133;Z and 633;Z in the sent pattern", () => {
    const zellijState = (
      featureId: string,
      status: "supported" | "unsupported",
      after: string,
      expectedState: string,
      madeUp: string,
      extraWrites: readonly string[] = [],
    ) => {
      const callback = {
        status: "measured",
        reader: "state",
        runId: "piece82-p8",
        detail: { effect: "command-phase", note: "The column wasn't tested." },
        unknown: { before: "Running", after: "Running" },
        handled: { before: "AtPrompt", after: "Running", expected: "Running" },
        target: { before: "Running", after, expected: expectedState },
      }
      const stored = {
        runId: "piece82-p8",
        featureId,
        subjectKind: "mux",
        os: "linux",
        status,
        assertionType: "buffer_state",
        writes: [madeUp, ...extraWrites],
        queries: [],
        frameKinds: [],
        exchangeExtra: {},
        callback,
        assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "App stores this row's semantic state", observed: JSON.stringify(callback) }],
      } as unknown as StoredEvidence
      const evidence = evidenceSentences(featureId, evidenceFacts(stored))
      const model = buildCardModel({
        status,
        featureId,
        featureName: featureId,
        shortSubjectName: "Zellij",
        subjectKind: "mux",
        assertionType: "buffer_state",
        declaredSequence: "",
        expectedSentence: "",
        traceEvidence: evidence,
        exchange: {
          status,
          evidence,
          writes: [madeUp, ...extraWrites],
          events: [madeUp, ...extraWrites].map((sequence) => ({ kind: "write", sequence })),
          assertions: stored.assertions,
        },
      } as never)
      return { evidence, model }
    }

    const a = zellijState("extensions.osc133-a", "supported", "AtPrompt", "AtPrompt", "\x1b]133;Z\x07")
    expect(a.model.expected?.words).toBe("The start of the prompt is marked")
    expect(a.model.received?.words).toBe("The start of the prompt is marked")
    expect(a.evidence[0]).toBe("Read the multiplexer's own record of the command before and after it.")

    const b633 = zellijState("extensions.osc633-b", "unsupported", "AtPrompt", "Typing", "\x1b]633;Z\x07")
    expect(b633.model.expected?.words).toBe("The end of the prompt is marked")
    expect(b633.model.received?.words).toBe("The end of the prompt isn’t marked")
    expect(b633.evidence[0]).toBe("Read the multiplexer's own record of the command before and after it.")

    const c = zellijState(
      "extensions.osc133-c",
      "supported",
      '["Running","cmd-0"]',
      '["Running","cmd-0"]',
      "\x1b]133;Z\x07",
      ["\x1b]133;A\x07", "\x1b]133;C\x07", "\x1b]133;D;0\x07", "\x1b]133;A\x07", "\x1b]133;C\x07"],
    )
    expect(c.model.expected?.words).toBe("Both commands are recorded as running")
    expect(c.model.received?.words).toBe("Both commands are recorded as running")

    const c633 = zellijState(
      "extensions.osc633-c",
      "supported",
      '["Running","cmd-0"]',
      '["Running","cmd-0"]',
      "\x1b]633;Z\x07",
      ["\x1b]633;A\x07", "\x1b]633;C\x07", "\x1b]633;D;0\x07", "\x1b]633;A\x07", "\x1b]633;C\x07"],
    )
    expect(c633.model.expected?.words).toBe("Both commands are recorded as running")
  })
})

describe("Piece 82 Point 9: modes.altscreen-1047 with retentionEmpties (#34529)", () => {
  it("puts the mode-47 note as the second evidence sentence word for word", () => {
    // 3-part array shape produced by primaryRestoreCapture (packages/probe-defs/src/modes.ts:325-413, 899102ad23).
    const callback = [
      {
        response: JSON.stringify({ match: "expected", region: { top: 1, left: 1, bottom: 1, right: 8 } }),
        tests: [{ id: "primary-marker-restored", status: "supported" }],
      },
      {
        response: JSON.stringify({ match: "ignored", region: { top: 1, left: 1, bottom: 1, right: 8 } }),
        tests: [{ id: "alternate-retained-on-reentry", status: "unsupported" }],
      },
      {
        response: JSON.stringify({ match: "expected", region: { top: 1, left: 1, bottom: 1, right: 8 } }),
        tests: [{ id: "alternate-cleared-on-exit", status: "supported" }],
      },
    ]
    const stored = {
      runId: "piece82-p9",
      featureId: "modes.altscreen-1047",
      subjectKind: "mux",
      os: "linux",
      status: "supported",
      assertionType: "screenshot",
      writes: [],
      queries: [],
      frameKinds: ["pixels"],
      exchangeExtra: {},
      callback,
      assertions: [{ kind: "positive", expected: "primary-marker-restored", observed: "{}" }],
    } as unknown as StoredEvidence
    const evidence = evidenceSentences("modes.altscreen-1047", evidenceFacts(stored))
    expect(evidence).toEqual([
      "Compared row 1, columns 1–8 of the screen with the expected result.",
      "Mode 47 empties the second screen too, so we can't tell which command did it here.",
    ])

    // Normal 1047 (where mode 47 retained) keeps the ordinary screen evidence.
    const normal = {
      ...stored,
      callback: [
        callback[0],
        { ...callback[1], tests: [{ id: "alternate-retained-on-reentry", status: "supported" }] },
        callback[2],
      ],
    } as unknown as StoredEvidence
    expect(evidenceSentences("modes.altscreen-1047", evidenceFacts(normal))[1]).not.toContain("Mode 47 empties")
  })
})

describe("Piece 83 Point 1: extensions.notifications in VS Code and Cursor (#34529)", () => {
  // Exact callback output produced by editorOsc9NotificationResult (packages/probe-defs/src/editor-osc9-notifications.ts, 7839c87533).
  const graderCallback = {
    baselineDigest: "sha256:1c171e25d3fa4fb46e6936aa0ddcb6e8a81f569c2ebf26faff7478e139b44ff2",
    restDigest: "sha256:1c171e25d3fa4fb46e6936aa0ddcb6e8a81f569c2ebf26faff7478e139b44ff2",
    restMatchedInitialBaseline: true,
    openControlAppearMs: 350,
    osc9WaitMs: 3000,
    closingControlWentAway: true,
    windowChecks: 38,
    steps: [
      { elapsedMs: 350, kind: "osc99-open", cprAnswered: true, polls: 12, changed: true, closedOnItsOwn: true, closedElapsedMs: 2450 },
      { elapsedMs: 3050, kind: "osc9-bel", cprAnswered: true, polls: 5, changed: false, waitTargetMs: 3000, longestGapMs: 850 },
      { elapsedMs: 3050, kind: "osc9-st", cprAnswered: true, polls: 5, changed: false, waitTargetMs: 3000, longestGapMs: 850 },
      { elapsedMs: 650, kind: "osc99-close", cprAnswered: true, polls: 3, changed: true },
    ],
  }

  const makeStored = (callback: Record<string, unknown>) =>
    ({
      runId: "piece83-p1",
      featureId: "extensions.notifications",
      subjectKind: "term",
      os: "macos",
      status: "unsupported",
      assertionType: "screenshot",
      writes: [
        "\x1b]99;i=ti-open-00000000:w=2500;terminfo-osc99-open-00000000\x1b\\",
        "\x1b]9;terminfo-osc9-00000000\x07",
        "\x1b]9;terminfo-osc9-00000000\x1b\\",
        "\x1b]99;i=ti-close-00000000:w=2500;terminfo-osc99-close-00000000\x1b\\",
      ],
      queries: [],
      frameKinds: ["pixels"],
      exchangeExtra: {},
      callback,
      assertions: [
        {
          kind: "negative",
          expected: "OSC 9 shows a message inside the editor's own window like the OSC 99 controls",
          observed: "{}",
        },
      ],
    }) as unknown as StoredEvidence

  it("reads the editor OSC 9 No card with exact Expected, Actual and Evidence", () => {
    const stored = makeStored(graderCallback)
    const evidence = evidenceSentences("extensions.notifications", evidenceFacts(stored))
    expect(evidence).toEqual([
      "Sent one message with OSC 99, two with OSC 9 and one more with OSC 99, and compared pictures of the whole window.",
      "Only the two OSC 99 messages appeared.",
    ])
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.notifications",
      featureName: "Desktop notifications (OSC 9)",
      subjectKind: "app",
      shortSubjectName: "VS Code",
      assertionType: "screenshot",
      traceEvidence: evidence,
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]99;i=ti-open-00000000:w=2500;terminfo-osc99-open-00000000\x1b\\" },
          { kind: "write", sequence: "\x1b]9;terminfo-osc9-00000000\x07" },
          { kind: "write", sequence: "\x1b]9;terminfo-osc9-00000000\x1b\\" },
          { kind: "write", sequence: "\x1b]99;i=ti-close-00000000:w=2500;terminfo-osc99-close-00000000\x1b\\" },
        ],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 9 shows a message inside the editor's own window like the OSC 99 controls",
            observed: "{}",
          },
        ],
      },
    })
    expect(model.expected?.words).toBe("A notification arrives")
    expect(model.received?.words).toBe("No message appears, although the terminal shows Kitty's notifications (OSC 99)")
    expect(model.verdict?.text).toBe("No message appears, although the terminal shows Kitty's notifications (OSC 99).")
    expect(model.steps.find((s) => s.result === "fail")?.code).toMatch(/^ESC \]9;/)
  })

  it("refuses unless all 4 CPRs answered, both OSC 99s changed, OSC 9s stayed unchanged with longestGapMs <= 2500, closingControlWentAway present, and no unexpected window", () => {
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          steps: graderCallback.steps.map((s, i) => (i === 1 ? { ...s, cprAnswered: false } : s)),
        }),
      ),
    ).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          steps: graderCallback.steps.map((s, i) => (i === 3 ? { ...s, changed: false } : s)),
        }),
      ),
    ).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          steps: graderCallback.steps.map((s, i) => (i === 1 ? { ...s, changed: true } : s)),
        }),
      ),
    ).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          steps: graderCallback.steps.map((s, i) => (i === 2 ? { ...s, elapsedMs: 1500 } : s)),
        }),
      ),
    ).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          steps: graderCallback.steps.map((s, i) => (i === 1 ? { ...s, longestGapMs: 2501 } : s)),
        }),
      ),
    ).toThrow()
    const { closingControlWentAway: _omit, ...withoutClosing } = graderCallback
    expect(() => evidenceFacts(makeStored(withoutClosing))).toThrow()
    expect(() => evidenceFacts(makeStored({ ...graderCallback, closingControlWentAway: false }))).toThrow()
    expect(() =>
      evidenceFacts(makeStored({ ...graderCallback, unexpectedWindow: { owner: "NotificationCenter", windowNumber: 7 } })),
    ).toThrow()
  })
})

describe("Piece 83 Point 2: extensions.osc52-read on Windows console (#34529)", () => {
  // Exact callback output produced by conhostOsc52ReadWindowCheck in liveClipboardProbe (extensions.ts, acfc8ebe17).
  const graderCallback = {
    bel: { bytes: 6, reply: "cursor only" },
    st: { bytes: 6, reply: "cursor only" },
    clipboardMatchedBefore: true,
    clipboardMatchedAfter: true,
    beforeWindowCount: 1,
    afterWindowCount: 1,
    newWindows: [],
  }

  const makeStored = (callback: Record<string, unknown>, status: "unsupported" | "supported" = "unsupported") =>
    ({
      runId: "piece83-p2",
      featureId: "extensions.osc52-read",
      subjectKind: "term",
      os: "windows",
      status,
      assertionType: "query_reply",
      writes: [],
      queries: [
        { sequence: "\x1b]52;c;?\x07\x1b[6n", reason: "reply", match: ["\x1b[1;1R"], raw: "\x1b[1;1R" },
        { sequence: "\x1b]52;c;?\x1b\\\x1b[6n", reason: "reply", match: ["\x1b[1;1R"], raw: "\x1b[1;1R" },
      ],
      frameKinds: [],
      exchangeExtra: {},
      callback,
      assertions: [
        {
          kind: "negative",
          expected: "OSC 52 c returns the independently written invented text",
          observed: "clipboard=verified-before-and-after; bel=cursor only; st=cursor only; newWindows=0",
        },
      ],
    }) as unknown as StoredEvidence

  it("reads the Windows console OSC 52 read No card with exact Expected, Actual and Evidence", () => {
    const stored = makeStored(graderCallback)
    const evidence = evidenceSentences("extensions.osc52-read", evidenceFacts(stored))
    expect(evidence).toEqual([
      "Put a made-up text on the clipboard and asked for it twice.",
      "Only the cursor question sent after each was answered, and the clipboard still held the text.",
    ])
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      subjectKind: "app",
      shortSubjectName: "Windows Console",
      assertionType: "query_reply",
      traceEvidence: evidence,
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b]52;c;?\x07\x1b[6n", reason: "reply", match: ["\x1b[1;1R"] },
          { kind: "query", sequence: "\x1b]52;c;?\x1b\\\x1b[6n", reason: "reply", match: ["\x1b[1;1R"] },
        ],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 52 c returns the independently written invented text",
            observed: "clipboard=verified-before-and-after; bel=cursor only; st=cursor only; newWindows=0",
          },
        ],
      },
    })
    expect(model.expected?.words).toBe("The terminal answers with the text that was written")
    expect(model.received?.words).toBe("The terminal doesn't answer when a program asks for the clipboard")
    expect(model.verdict?.text).toBe("The terminal doesn't answer when a program asks for the clipboard.")
    expect(model.steps.find((s) => s.result === "fail")?.code).toBe("ESC ]52;c;? ESC \\")
  })

  it("Windows clipboard step omits 'by our fixture' and states our test put the text on the clipboard, while fixture runs keep theirs", () => {
    const stored = makeStored(graderCallback)
    const evidence = evidenceSentences("extensions.osc52-read", evidenceFacts(stored))
    const winCard = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      subjectKind: "term",
      shortSubjectName: "Windows Console",
      assertionType: "query_reply",
      traceEvidence: evidence,
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b]52;c;?\x07\x1b[6n", reason: "reply", match: ["\x1b[1;1R"] },
          { kind: "query", sequence: "\x1b]52;c;?\x1b\\\x1b[6n", reason: "reply", match: ["\x1b[1;1R"] },
        ],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 52 c returns the independently written invented text",
            observed: "clipboard=verified-before-and-after; bel=cursor only; st=cursor only; newWindows=0",
          },
        ],
      },
    })
    expect(winCard.steps[0]?.words).toBe("Put our test text on the clipboard")
    expect(winCard.steps[0]?.codeMuted).toBeUndefined()
    expect(winCard.steps[0]?.note).toBe("Our test put this text on the clipboard before it asked the terminal")

    const fixtureCard = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      subjectKind: "term",
      shortSubjectName: "xterm",
      assertionType: "query_reply",
      exchange: {
        events: [{ kind: "query", sequence: "\x1b]52;c;?\x07\x1b[c", reason: "sentinel", match: null }],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 52 c returns the independently written nonce",
            observed: "sentinel",
          },
        ],
      },
    })
    expect(fixtureCard.steps[0]?.codeMuted).toBe("by our fixture")
    expect(fixtureCard.steps[0]?.note).toBe(
      "The clipboard is the test’s own, so the text is there before the terminal is asked",
    )
  })

  it("refuses non-cursor-only replies, raw bytes, supported status, clipboard drift, missing window list, or new windows", () => {
    expect(() => evidenceFacts(makeStored({ ...graderCallback, bel: { bytes: 20, reply: "our text" } }))).toThrow()
    expect(() => evidenceFacts(makeStored({ ...graderCallback, st: { bytes: 12, reply: "other" } }))).toThrow()
    expect(() => evidenceFacts(makeStored({ ...graderCallback, st: { bytes: 0, reply: "silent" } }))).toThrow()
    expect(() =>
      evidenceFacts(makeStored({ ...graderCallback, bel: { bytes: 6, reply: "cursor only", raw: "\x1b[1;1R" } })),
    ).toThrow()
    expect(() => evidenceFacts(makeStored(graderCallback, "supported"))).toThrow()
    expect(() => evidenceFacts(makeStored({ ...graderCallback, clipboardMatchedAfter: false }))).toThrow()
    expect(() => evidenceFacts(makeStored({ ...graderCallback, beforeWindowCount: 0 }))).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored({
          ...graderCallback,
          newWindows: [{ className: "#32770", hwnd: "0xdeadbeef", ownerPid: 7777, width: 320, height: 180 }],
        }),
      ),
    ).toThrow()
  })
})

describe("Piece 83 Point 3: extensions.osc8 by windows-osc8-link.ts (#34529)", () => {
  // Exact callback outputs produced by windowsOsc8LinkResult (packages/probe-defs/src/windows-osc8-link.ts, acfc8ebe17).
  const graderNo = {
    ctrlClickWaitedMs: 3000,
    directSelfTestMs: 40,
    hoverMatchedPrinted: true,
    newWindowsAfterClick: 0,
    printedMatchedPlain: true,
    reportedClickCell: { col: 9, row: 4 },
    reportedMoveCell: { col: 9, row: 4 },
    underlineDifferedFromPlain: true,
  }
  const graderYes = {
    ctrlClickWaitedMs: 3000,
    opened: true,
    reportedClickCell: { col: 9, row: 4 },
    reportedMoveCell: { col: 9, row: 4 },
  }

  const makeStored = (status: "supported" | "unsupported", callback: Record<string, unknown>, observed = "{}") =>
    ({
      runId: "piece83-p3",
      featureId: "extensions.osc8",
      subjectKind: "term",
      os: "windows",
      status,
      assertionType: "screenshot",
      writes: [
        "\x1b[0m\x1b[2J\x1b[4;5H\x1b[4mlink-word\x1b[24m\x1b[1;1H",
        "\x1b[0m\x1b[2J\x1b[4;5Hlink-word\x1b[1;1H",
        "\x1b[0m\x1b[2J\x1b[4;5H\x1b]8;;http://127.0.0.1:49152/osc8-22222222-222\x07link-word\x1b]8;;\x07\x1b[1;1H",
      ],
      queries: [],
      frameKinds: ["pixels"],
      exchangeExtra: {},
      callback,
      assertions: [
        {
          kind: status === "supported" ? "positive" : "negative",
          expected:
            status === "supported"
              ? "Ctrl+click on the OSC 8 link opens the exact hidden loopback address"
              : "OSC 8 underlines or highlights on hover or opens its hidden loopback link on Ctrl+click",
          observed,
        },
      ],
    }) as unknown as StoredEvidence

  it("reads the Windows OSC 8 No and Yes cards with exact Expected, Actual and Evidence", () => {
    const noEvidence = evidenceSentences("extensions.osc8", evidenceFacts(makeStored("unsupported", graderNo)))
    expect(noEvidence).toEqual([
      "Compared pictures of the same word underlined, plain, and as a link, with the pointer over it, and clicked the link with Ctrl held.",
      "The link looked like plain text even on hover and nothing opened, while a link opened directly afterwards reached our test.",
    ])
    const noModel = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc8",
      featureName: "Hyperlinks (OSC 8)",
      subjectKind: "app",
      shortSubjectName: "Windows Console",
      assertionType: "screenshot",
      traceEvidence: noEvidence,
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[?1002l\x1b[?1000h\x1b[?1003h\x1b[?1006h\x1b[?1006l\x1b[?1003l\x1b[?1000l" },
          { kind: "write", sequence: "\x1b[0m\x1b[2J\x1b[4;5H\x1b[4mlink-word\x1b[24m\x1b[1;1H" },
          { kind: "write", sequence: "\x1b[0m\x1b[2J\x1b[4;5Hlink-word\x1b[1;1H" },
          { kind: "write", sequence: "\x1b[0m\x1b[2J\x1b[4;5H\x1b]8;;http://127.0.0.1:49152/osc8-22222222-222\x07link-word\x1b]8;;\x07\x1b[1;1H" },
        ],
        assertions: [
          {
            kind: "negative",
            expected: "OSC 8 underlines or highlights on hover or opens its hidden loopback link on Ctrl+click",
            observed: "{}",
          },
        ],
      },
    })
    expect(noModel.expected?.words).toBe("The link looks different from plain text, or opens when clicked with Ctrl held")
    expect(noModel.received?.words).toBe("The link looks like plain text, and a click with Ctrl held opens nothing")
    expect(noModel.verdict?.text).toBe("The link looks like plain text, and a click with Ctrl held opens nothing.")
    expect(noModel.steps.some((s) => /^ESC \[ \?100[0236] [hl]$/.test(s.code))).toBe(false)
    expect(noModel.steps.find((s) => s.result === "fail")?.words).toBe("Click the link with Ctrl held")
    const linkStart = noModel.steps.findIndex((s) => s.words === "Start hyperlink")
    expect(linkStart).toBeGreaterThan(0)
    expect(noModel.steps.slice(0, linkStart).every((s) => s.setup === true)).toBe(true)

    const yesEvidence = evidenceSentences(
      "extensions.osc8",
      evidenceFacts(makeStored("supported", graderYes, JSON.stringify({ openedPath: "/osc8-22222222-222" }))),
    )
    expect(yesEvidence).toEqual([
      "Compared pictures of the same word underlined, plain, and as a link, with the pointer over it, and clicked the link with Ctrl held.",
      "The link opened the hidden address.",
    ])
    const yesModel = buildCardModel({
      status: "supported",
      featureId: "extensions.osc8",
      featureName: "Hyperlinks (OSC 8)",
      subjectKind: "app",
      shortSubjectName: "Windows Console",
      assertionType: "screenshot",
      traceEvidence: yesEvidence,
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[0m\x1b[2J\x1b[4;5H\x1b]8;;http://127.0.0.1:49152/osc8-22222222-222\x07link-word\x1b]8;;\x07\x1b[1;1H" },
        ],
        assertions: [
          {
            kind: "positive",
            expected: "Ctrl+click on the OSC 8 link opens the exact hidden loopback address",
            observed: JSON.stringify({ openedPath: "/osc8-22222222-222" }),
          },
        ],
      },
    })
    expect(yesModel.expected?.words).toBe("The link looks different from plain text, or opens when clicked with Ctrl held")
    expect(yesModel.received?.words).toBe("The link opens when it’s clicked with Ctrl held")
    expect(yesModel.verdict?.text).toBe("The link opens when it’s clicked with Ctrl held.")
    expect(yesModel.steps.at(-1)?.words).toBe("Click the link with Ctrl held")
  })

  it("refuses No when wait < 3x direct open, hover changed, or new window appeared; refuses Yes on new window, unexpected hit, or missing opened=true", () => {
    expect(() =>
      evidenceFacts(makeStored("unsupported", { ...graderNo, ctrlClickWaitedMs: 2500, directSelfTestMs: 1000 })),
    ).toThrow()
    expect(() => evidenceFacts(makeStored("unsupported", { ...graderNo, hoverMatchedPrinted: false }))).toThrow()
    expect(() => evidenceFacts(makeStored("unsupported", { ...graderNo, newWindowsAfterClick: 1 }))).toThrow()
    expect(() => evidenceFacts(makeStored("supported", { ...graderYes, opened: false }))).toThrow()
    expect(() =>
      evidenceFacts(
        makeStored("supported", {
          ...graderYes,
          newWindows: [{ className: "Chrome_WidgetWin_1", hwnd: "0x99999", ownerPid: 8888, width: 1000, height: 700 }],
        }),
      ),
    ).toThrow()
    expect(() => evidenceFacts(makeStored("supported", { ...graderYes, hits: ["/other"] }))).toThrow()
  })
})

describe("Piece 83 Point 4: device.decrqss for vterm.js (#34529)", () => {
  // Exact 5 replies + writes produced by decrqssFacilityProbe (packages/probe-defs/src/device.ts, acfc8ebe17).
  const vtermReplies =
    '\x1bP0$r\x1b\\\x1b[?62;4c\x1bP0$r\x1b\\\x1b[?62;4c\x1bP1$r62;1"p\x1b\\\x1b[?62;4c\x1bP1$r62;1"p\x1b\\\x1b[?62;4c\x1bP0$r\x1b\\\x1b[?62;4c'
  const writes = [
    "\x1b[0m\x1b[1m",
    "\x1bP$qm\x1b\\",
    "\x1b[0m",
    "\x1b[3;6r",
    "\x1bP$qr\x1b\\",
    "\x1b[r",
    '\x1bP$q"p\x1b\\',
    '\x1b[63;1"p',
    '\x1bP$q"p\x1b\\',
    '\x1b[62;1"p',
    "\x1b[6 q",
    "\x1bP$q q\x1b\\",
    "\x1b[0 q",
  ]
  const assertions = [
    {
      kind: "negative" as const,
      expected: "complete DECRQSS status 1 DECSCUSR reply ending SP q and ST",
      observed: "\x1bP0$r\x1b\\",
    },
  ]

  it("reads the vterm.js DECRQSS No card in {who} form, keeps Expected, and shows each question with its refusal/reply", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "device.decrqss",
      featureName: "Request status string (DECRQSS)",
      subjectKind: "lib",
      shortSubjectName: "vterm.js",
      assertionType: "query_reply",
      parserState: vtermReplies,
      exchange: { writes, assertions },
    })
    expect(model.expected?.words).toBe("The library answers with the current setting")
    expect(model.received?.words).toBe(
      "The library answers that it can't report these settings. The only one it reports never changes",
    )
    expect(model.verdict?.text).toBe(
      "The library answers that it can't report these settings. The only one it reports never changes.",
    )
    expect(model.received?.code).toBe("ESC P 0 $ r ESC \\")
    const asked = model.steps.filter((s) => /^ESC P \$ q /.test(s.fullCode ?? s.code))
    expect(asked.map((s) => [s.words, s.note, s.result])).toEqual([
      ["Ask for the current text style", "Refused (ESC P 0 $ r ESC \\)", undefined],
      ["Ask for the scroll region", "Refused (ESC P 0 $ r ESC \\)", undefined],
      ["Ask for the conformance level", 'Answered ESC P 1 $ r 62;1 " p ESC \\', undefined],
      ["Ask for the conformance level", 'Still answered ESC P 1 $ r 62;1 " p ESC \\', undefined],
      ["Ask for the cursor shape", "Refused (ESC P 0 $ r ESC \\)", "fail"],
    ])
    expect(model.steps.find((s) => s.words === "Ask for the cursor shape")?.code).toBe("ESC P $ q SP q ESC \\")
  })

  it("uses {who} ('The terminal') for app runs and refuses to fire if DECSCL changed", () => {
    const appModel = buildCardModel({
      status: "unsupported",
      featureId: "device.decrqss",
      featureName: "Request status string (DECRQSS)",
      subjectKind: "app",
      shortSubjectName: "Example",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "query", sequence: "\x1bP$qm\x1b\\", reason: "reply", match: ["\x1bP0$r\x1b\\"] },
          { kind: "query", sequence: "\x1bP$qr\x1b\\", reason: "reply", match: ["\x1bP0$r\x1b\\"] },
          { kind: "query", sequence: '\x1bP$q"p\x1b\\', reason: "reply", match: ['\x1bP1$r62;1"p\x1b\\'] },
          { kind: "query", sequence: '\x1bP$q"p\x1b\\', reason: "reply", match: ['\x1bP1$r62;1"p\x1b\\'] },
          { kind: "query", sequence: "\x1bP$q q\x1b\\", reason: "reply", match: ["\x1bP0$r\x1b\\"] },
        ],
        assertions,
      },
    })
    expect(appModel.received?.words).toBe(
      "The terminal answers that it can't report these settings. The only one it reports never changes",
    )

    const changedLevel = vtermReplies.replace('62;1"p\x1b\\\x1b[?62;4c\x1bP1$r62;1"p', '62;1"p\x1b\\\x1b[?62;4c\x1bP1$r63;1"p')
    const notConstant = buildCardModel({
      status: "unsupported",
      featureId: "device.decrqss",
      featureName: "Request status string (DECRQSS)",
      subjectKind: "lib",
      shortSubjectName: "vterm.js",
      assertionType: "query_reply",
      parserState: changedLevel,
      exchange: { writes, assertions },
    })
    expect(notConstant.received?.words).not.toContain("never changes")
  })
})

describe("Piece 83 Point 5: reviewed Untestable causes (#34529)", () => {
  it("gives Kitty's library clipboard rows their own cause and exact sentence, and keeps cmux 176/666/440 on the same cause", () => {
    const kittyReason =
      "Untestable: Kitty's library asks a person before answering a clipboard read, and our adapter grants reads in the app's place."
    for (const featureId of ["extensions.osc52-read", "extensions.osc52-clipboard"] as const) {
      const cause = classifyUntestableCause(featureId, "lib", kittyReason)
      expect(cause).toBe("lib-clipboard-asks-person")
      const model = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        subjectKind: "lib",
        shortSubjectName: "Kitty",
        untestableCause: cause,
      })
      expect(model.closing).toBe(
        "Whether a program may read the clipboard is up to the app around the library, and in our test that app is our own.",
      )
    }

    const cmuxCauses = (
      [
        [
          "extensions.osc176-app-id",
          "Untestable (no way): cmux 0.65.2 on macOS drops an application id (OSC 176) silently inside its embedded parser with no reply, screen change, log line, or control-socket read.",
        ],
        [
          "extensions.osc666-termprop",
          "Untestable (no way): cmux 0.65.2 on macOS drops a terminal property (OSC 666) silently inside its embedded parser with no reply, screen change, log line, or control-socket read.",
        ],
        [
          "extensions.osc440-audio",
          "Untestable (no way): cmux 0.65.2 on macOS drops OSC 440 silently inside its embedded Ghostty parser.",
        ],
      ] as const
    ).map(([id, reason]) => classifyUntestableCause(id, "app", reason))
    expect(cmuxCauses).toEqual(["no-readback-surface", "no-readback-surface", "no-readback-surface"])
  })
})

describe("Piece 99: Warp mouse, Warp 133 A/B/P, and console taskbar cards (#34529)", () => {
  const warp1002Callback = {
    mode: "1002",
    sizes: { before: { rows: 39, cols: 123 }, alt: { rows: 39, cols: 123 }, after: { rows: 39, cols: 123 } },
    altScreen: {
      on: [
        "\x1b[<0;50;17M\x1b[<32;51;17M\x1b[<32;54;17M\x1b[<0;54;17ma",
        "\x1b[<0;50;17M\x1b[<32;52;17M\x1b[<32;57;17M\x1b[<0;57;17ma",
      ],
      off: "a",
    },
    normalScreen: {
      clearingDrag: "\x1b[<0;48;16M\x1b[<0;55;16ma",
      on: ["\x1b[<0;48;16M\x1b[<0;52;16ma", "\x1b[<0;48;16M\x1b[<0;55;16ma", "\x1b[<0;48;16M\x1b[<0;52;16ma"],
      off: "a",
    },
  }
  const warp1003Callback = {
    mode: "1003",
    points: [484, 500],
    y: 312,
    sizes: { before: { rows: 39, cols: 123 }, alt: { rows: 39, cols: 123 }, after: { rows: 39, cols: 123 } },
    altScreen: {
      on: ["\x1b[<35;62;18M\x1b[<35;61;18Ma", "\x1b[<35;64;18M\x1b[<35;63;18Ma"],
      off: "a",
    },
    normalScreen: { clearingDrag: "\x1b[<0;48;16M\x1b[<0;52;16ma", on: ["a", "a", "a"], off: "a" },
  }
  const dualEvents = (mode: "1002" | "1003") => [
    { kind: "query" as const, sequence: "\x1b[18t", match: ["\x1b[8;39;123t"] },
    { kind: "write" as const, sequence: "\x1b[?1049h" },
    { kind: "query" as const, sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
    { kind: "write" as const, sequence: `\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?${mode}h\x1b[?1006h` },
    { kind: "query" as const, sequence: "", match: ["a"] },
    { kind: "write" as const, sequence: "\x1b[?1049l" },
    { kind: "write" as const, sequence: `\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?${mode}h\x1b[?1006h` },
    { kind: "query" as const, sequence: "", match: ["a"] },
  ]

  it("A: Warp 1002 and 1003 No cards drop stray 'a', order both screens, pass proveRedCard, and handle Yes", () => {
    for (const [featureId, mode, expectedCheck, callback, ev1, ev2, expWords, yesWords] of [
      [
        "input.button-event-mouse",
        "1002",
        "Warp reports button-held drags on both the normal screen and the second screen",
        warp1002Callback,
        "On the second screen each of 2 drags brought reports, such as ESC [<32;51;17M.",
        "On the normal screen 3 drags brought the press and the release only, such as ESC [<0;48;16M ESC [<0;52;16m.",
        "Dragging the mouse is reported on the normal screen and on the second screen",
        "Dragging the mouse is reported on both screens",
      ],
      [
        "modes.mouse-all",
        "1003",
        "Warp reports buttonless mouse moves on both the normal screen and the second screen",
        warp1003Callback,
        "On the second screen each of 2 moves brought reports, such as ESC [<35;62;18M.",
        "On the normal screen 3 moves brought nothing; the key we pressed after each one arrived.",
        "Every mouse move is reported on the normal screen and on the second screen",
        "Every mouse move is reported on both screens",
      ],
    ] as const) {
      const events = dualEvents(mode)
      const stored: StoredEvidence = {
        runId: "849efe51efb5e1172994d4afca5ea366",
        featureId,
        subjectKind: "term",
        subjectId: "warp",
        os: "macos",
        status: "unsupported",
        assertionType: "input_bytes",
        frameKinds: [],
        writes: events.filter((e) => e.kind === "write").map((e) => e.sequence),
        queries: events.filter((e) => e.kind === "query"),
        exchangeExtra: {},
        callback,
        assertions: [{ kind: "negative", expected: expectedCheck, observed: JSON.stringify(callback) }],
      }
      const sentences = evidenceSentences(featureId, evidenceFacts(stored))
      expect(sentences).toEqual([ev1, ev2])
      expect(sentences.join(" ")).not.toMatch(/39x123|123x39|250 ms|cursor/)

      const built = buildCardModel({
        status: "unsupported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Warp",
        subjectKind: "term",
        assertionType: "input_bytes",
        traceEvidence: sentences,
        exchange: { events, assertions: stored.assertions },
      })
      const proved = proveRedCard(built, featureId, {
        events,
        assertionType: "input_bytes",
        subject: "warp",
        status: "unsupported",
      })
      expect(cardProofViolations(proved.model, featureId)).toEqual([])
      expect(proved.withMarkedStep).toBe(true)
      expect(proved.markFrom).toBe("reply")
      expect(proved.model.expected?.words).toBe(expWords)
      expect(proved.model.received?.words).toBe(
        mode === "1002"
          ? "Warp reports drags only while a program uses the second screen"
          : "Warp reports mouse moves only while a program uses the second screen",
      )
      // Without bytes or "nothing" here the site build stops (validate-style5-cards.ts, rule 8a).
      expect([proved.model.received?.code, proved.model.received?.codeMuted, proved.model.received?.codeNote]).toEqual(
        mode === "1002"
          ? ["ESC [<0;48;16M ESC [<0;52;16m", undefined, "Press and release only, no drag"]
          : [undefined, "nothing", undefined],
      )
      expect(proved.model.steps.map((s) => s.result)).toEqual([undefined, undefined, "pass", undefined, undefined, "fail"])
      expect(JSON.stringify(proved.model.steps)).not.toContain("alternate screen with saved cursor")

      const yesCallback =
        mode === "1002"
          ? {
              ...callback,
              normalScreen: {
                ...callback.normalScreen,
                on: ["\x1b[<0;48;16M\x1b[<32;49;16M\x1b[<0;52;16ma", "\x1b[<0;48;16M\x1b[<32;50;16M\x1b[<0;55;16ma"],
              },
            }
          : {
              ...callback,
              normalScreen: { ...callback.normalScreen, on: ["\x1b[<35;60;17Ma", "\x1b[<35;62;17Ma"] },
            }
      const yesStored: StoredEvidence = { ...stored, status: "supported", callback: yesCallback }
      const yesSentences = evidenceSentences(featureId, evidenceFacts(yesStored))
      expect(yesSentences[1]).toContain("On the normal screen each of 2")
      const yesCard = buildCardModel({
        status: "supported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Warp",
        subjectKind: "term",
        assertionType: "input_bytes",
        traceEvidence: yesSentences,
        exchange: { events, assertions: stored.assertions },
      })
      expect(yesCard.received?.words).toBe(yesWords)
      expect(yesCard.received?.code).toBe(mode === "1002" ? "ESC [<32;49;16M" : "ESC [<35;60;17M")
      expect(yesCard.steps.map((s) => s.result)).toEqual([undefined, undefined, "pass", undefined, undefined, "pass"])

      const badStored: StoredEvidence = {
        ...stored,
        callback: { ...callback, altScreen: { on: ["a"], off: "a" } },
      }
      expect(() => evidenceFacts(badStored)).toThrow(/missing second-screen motion reports/)
    }
  })

  it("B: Warp 133 A/B/P cards use the exact plain closing line with no Rust details or 6-sequences noise", () => {
    const rawReason =
      "Untestable (no way): Warp reads this mark only in the shell's own prompt, not from a running program. Warp v0.2026.12.09.08.19.stable_01 on macOS (Warp.dmg SHA-256 727a73297312; warpdotdev/warp commit 7c3f1f9e7850) ignores OSC 133;A while a command runs (blocks.rs:4037-4044), and between commands with default honor_ps1=false."
    for (const featureId of ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-p"] as const) {
      const cause = classifyUntestableCause(featureId, "term", rawReason)
      expect(cause).toBe("warp-prompt-mark-shell-only")
      const ev = evidenceSentences(
        featureId,
        evidenceFacts({
          runId: "849efe51efb5e1172994d4afca5ea366",
          featureId,
          subjectKind: "term",
          subjectId: "warp",
          os: "macos",
          status: "untestable",
          frameKinds: [],
          writes: ["\x1b[1;1H\x1b[2K", "\x1b]133;A\x07X", "\x1b[1;1H"],
          queries: [
            { sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
            { sequence: "\x1b[6n", match: ["\x1b[1;2R"] },
            { sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
          ],
          exchangeExtra: {},
          callback: { source: "Warp", commands: [{ body: "133;A", bel: "OK", st: "OK" }] },
          assertions: [],
        }),
      )
      expect(ev).toEqual([
        `Warp's own debug log shows that OSC 133;${featureId.slice(-1).toUpperCase()} arrived.`,
        "What Warp does with it we read in its newest public source code, which may not match this version exactly.",
      ])
      expect(ev.join(" ")).not.toMatch(/blocks\.rs|honor_ps1|7c3f1f9e7850/)
      const model = buildCardModel({
        status: "untestable",
        featureId,
        featureName: featureId,
        shortSubjectName: "Warp",
        subjectKind: "term",
        reason: rawReason,
        untestableCause: cause,
        traceEvidence: ev,
      })
      expect(model.closing).toBe(
        "Warp reads this mark only in the shell's own prompt, not from a running program. We read this in Warp's newest public source code, which may not match this version exactly.",
      )
      expect(JSON.stringify(model)).not.toMatch(/blocks\.rs|honor_ps1|7c3f1f9e7850|727a73297312/)
    }
  })

  it("C: console taskbar OSC 9;4 Yes/No cards match 2018ff9f0b words, pass proveRedCard, and refuse bad records", () => {
    const writes = ["\x1b[?25l", "\x1b]9;7999;1;50\x07", "\x1b]9;4;1;50\x07", "\x1b]9;4;0\x07", "\x1b]9;4;1;50\x1b\\", "\x1b]9;4;0\x1b\\", "\x1b[?25h"]
    const events = writes.map((sequence) => ({ kind: "write" as const, sequence }))
    for (const verdict of ["supported", "unsupported"] as const) {
      const notes =
        verdict === "supported"
          ? ["at rest", "like the control, back at rest", "like the control, back at rest", "same pixels and colors, back at rest"]
          : ["at rest", "at rest", "at rest", "same pixels and colors, back at rest"]
      const callback = { maskPixels: 4, taskbarNotes: notes }
      const stored: StoredEvidence = {
        runId: "96000000000000000000000000009600",
        featureId: "extensions.osc9-progress",
        subjectKind: "term",
        subjectId: "conhost",
        os: "windows",
        status: verdict,
        assertionType: "buffer_state",
        frameKinds: [],
        writes,
        queries: [],
        exchangeExtra: {},
        callback,
        assertions: [
          {
            kind: verdict === "supported" ? "positive" : "negative",
            expected: "The taskbar button of the console shows the progress",
            observed: JSON.stringify(callback),
          },
        ],
      }
      const ev = evidenceSentences("extensions.osc9-progress", evidenceFacts(stored))
      const seen = verdict === "supported" ? "the same change, then back" : "no change"
      expect(ev).toEqual([
        `Our own progress signal changed 4 pixels of the console's taskbar button, at the start and at the end. Made-up OSC 9;7999: no change; OSC 9;4;1;50 ended by BEL: ${seen}; ended by ESC \\: ${seen}.`,
      ])
      const built = buildCardModel({
        status: verdict,
        featureId: "extensions.osc9-progress",
        featureName: "OSC 9;4 progress bar",
        shortSubjectName: "Windows Console",
        subjectKind: "term",
        assertionType: "buffer_state",
        traceEvidence: ev,
        exchange: { events, assertions: stored.assertions },
      })
      const model =
        verdict === "unsupported"
          ? proveRedCard(built, "extensions.osc9-progress", {
              events,
              assertionType: "buffer_state",
              subject: "conhost",
              status: "unsupported",
            }).model
          : built
      expect(cardProofViolations(model, `conhost-${verdict}`)).toEqual([])
      expect(model.expected?.words).toBe("The taskbar button of the console shows the progress")
      expect(model.received?.words).toBe(
        verdict === "supported"
          ? "The taskbar button of the console shows the progress"
          : "The console’s taskbar button doesn’t change. Our own progress signal showed there in the same run",
      )
      expect(model.steps.some((s) => s.words === "Send an unknown command, to compare")).toBe(true)
      expect(JSON.stringify(model.steps)).not.toContain("Send notification (OSC 9)")
      expect(JSON.stringify(model.steps)).not.toContain("4;1;50”")
      expect(model.steps.filter((s) => /^ESC \]9;4;1;50 /.test(s.code)).map((s) => s.words)).toEqual([
        "Set progress bar to 50%, ended with BEL",
        "Set progress bar to 50%, ended with ESC \\",
      ])
      if (verdict === "unsupported") {
        expect(model.steps.find((s) => s.result === "fail")?.code).toBe("ESC ]9;4;1;50 BEL")
      }
    }
    expect(() =>
      evidenceFacts({
        runId: "96000000000000000000000000009600",
        featureId: "extensions.osc9-progress",
        subjectKind: "term",
        subjectId: "conhost",
        os: "windows",
        status: "unsupported",
        assertionType: "buffer_state",
        frameKinds: [],
        writes: [],
        queries: [],
        exchangeExtra: {},
        callback: { maskPixels: 4, taskbarNotes: ["at rest", "unexpected-note", "at rest", "at rest"] },
        assertions: [],
      }),
    ).toThrow(/unexpected values/)
  })
})

describe("Piece 102: library 133;P, Kitty display off-by-default closing, and mode 1005 widen step (#34529)", () => {
  const LIB_VTERM = "content/probes-libs/vterm-0.17.1-linux-b1c7c297-3504-45e3-ab24-0f33f976d352.json"
  const LIB_WEZTERM = "content/probes-libs/wezterm-0.1.0-fork.5-linux-87cb523d-a014-429b-8138-d566053b3658.json"
  const LIB_ALACRITTY = "content/probes-libs/alacritty-0.26.0-linux-4f511aeb-41bd-4180-b3cb-06181726410f.json"
  const LIB_LIBVTERM = "content/probes-libs/libvterm-0.3.3-linux-441e1f9b-7051-4222-84c5-1b3d8b87da52.json"
  const LIB_XTERMJS = "content/probes-libs/xtermjs-6.0.0-linux-948a1f91-d1cd-49f2-89c1-e2e6c7ae7bb1.json"
  const LIB_VT100_RUST = "content/probes-libs/vt100-rust-0.18.1-linux-451c8ec8-1a58-430e-b8eb-58a9d870e92f.json"
  const LIB_KITTY = "content/probes-libs/kitty-0.51.1-linux-200d6cf4-d322-4168-be37-b0cc865684ce.json"
  const APP_XTERM = "content/probes-apps/xterm-414-linux-91ad08a6cf3f89c3e8517f74aada9850.json"
  const APP_CMUX = "content/probes-apps/cmux-0.65.2-macos-7adefd3d2c4e6a4bab32a751d8b2fc54.json"
  const MUX_ZELLIJ = "content/probes-mux/zellij-0.46.1-linux-1924a5ebbfe49abeea9af0867f3586c4.json"
  const MUX_SCREEN = "content/probes-mux/screen-5.0.3-linux-64ab7114f68c560f9eb702cf1c4e8808.json"
  const APP_CURSOR = "content/probes-apps/cursor-3.35.4-macos-6c1db5ee170f1f569f07391e1378621f.json"

  const catalog = JSON.parse(readFileSync("content/features.json", "utf8")) as Record<
    string,
    { name: string; sequence?: string; probe?: string }
  >

  function buildRealCard(gitPath: string, featureId: string, overrides: Readonly<Record<string, unknown>> = {}) {
    const loaded = storedRow(gitPath, featureId)
    const cell = loaded.traceCell()
    const subject = loaded.version.subject
    const desc = catalog[featureId]
    return buildCardModel({
      status: cell.status,
      featureId,
      featureName: desc?.name ?? featureId,
      shortSubjectName: subject.id,
      subjectKind: subject.kind,
      subjectPage: subject.id,
      subjectVersion: subject.version,
      subjectOs: subject.os,
      nonDefaultSetting: loaded.version.nonDefaultSetting,
      assertionType: cell.assertionType,
      declaredSequence: desc?.sequence,
      untestableCause: cell.untestableCause,
      traceEvidence: cell.evidence,
      exchange: cell,
      parserState: cell.parserState,
      handsUnhandledToApp: handsUnhandledToApp(subject),
      takesHandlersFromApp: takesHandlersFromApp(subject),
      ...overrides,
    } as never)
  }

  it("#6 OSC 133;P uses the same library-unhandled words as 133;A, and leaves non-forwarding libraries unchanged", () => {
    preloadStoredRuns([
      [LIB_LIBVTERM, "extensions.osc133-p"],
      [LIB_LIBVTERM, "extensions.osc133-a"],
      [LIB_VT100_RUST, "extensions.osc133-p"],
      [LIB_VT100_RUST, "extensions.osc133-a"],
      [LIB_XTERMJS, "extensions.osc133-p"],
      [LIB_XTERMJS, "extensions.osc133-a"],
      [LIB_ALACRITTY, "extensions.osc133-p"],
      [LIB_KITTY, "extensions.osc133-p"],
    ])
    for (const path of [LIB_LIBVTERM, LIB_VT100_RUST]) {
      const pCard = buildRealCard(path, "extensions.osc133-p")
      const aCard = buildRealCard(path, "extensions.osc133-a")
      expect(pCard.received?.words).toBe(aCard.received?.words.replace("OSC 133;A", "OSC 133;P"))
      expect(pCard.received?.words).toBe(
        "The library doesn’t handle OSC 133;P. It passes unknown commands on, so an app can handle it itself",
      )
    }
    const xtermP = buildRealCard(LIB_XTERMJS, "extensions.osc133-p")
    const xtermA = buildRealCard(LIB_XTERMJS, "extensions.osc133-a")
    expect(xtermP.received?.words).toBe(xtermA.received?.words.replace("OSC 133;A", "OSC 133;P"))
    expect(xtermP.received?.words).toBe("The library doesn’t handle OSC 133;P. An app can add its own handler for it")
    // Negative guards: Alacritty (no forwarding/handler API) and Kitty (stores no mark) must not gain app-handler words.
    expect(buildRealCard(LIB_ALACRITTY, "extensions.osc133-p").received?.words).toBe(
      "The library doesn’t handle OSC 133;P",
    )
    expect(buildRealCard(LIB_KITTY, "extensions.osc133-p").received?.words).toBe("The library doesn’t store the mark")
  })

  it("#8 Kitty graphics display names the transmit setting on default WezTerm (lib), never on vterm.js (Piece 128 B11), Alacritty or non-default runs, with no row badge", () => {
    preloadStoredRuns([
      [LIB_WEZTERM, "extensions.kitty-graphics.display"],
      [LIB_VTERM, "extensions.kitty-graphics.display"],
      [LIB_ALACRITTY, "extensions.kitty-graphics.display"],
    ])
    expect(buildRealCard(LIB_WEZTERM, "extensions.kitty-graphics.display").closing).toBe(
      "The library takes no Kitty images as delivered, so there was nothing to show. Its setting enable_kitty_graphics() = true turns them on.",
    )
    // Negative guards: vterm.js kittyGraphicsImages only answers a=q (appMust draw images, Piece 128 B11);
    // Alacritty has no off-by-default transmit entry; a non-default run must not claim default delivery.
    const fallback = "The library didn’t confirm our test image, so we couldn’t test showing or animating it."
    expect(buildRealCard(LIB_VTERM, "extensions.kitty-graphics.display").closing).toBe(fallback)
    expect(buildRealCard(LIB_ALACRITTY, "extensions.kitty-graphics.display").closing).toBe(fallback)
    expect(
      buildRealCard(LIB_WEZTERM, "extensions.kitty-graphics.display", {
        nonDefaultSetting: {
          setting: "enable_kitty_graphics",
          value: "true",
          default: "false",
          features: ["extensions.kitty-graphics.transmit"],
        },
      }).closing,
    ).toBe(fallback)
    // No "off by default" row badge on Untestable display rows.
    const wez = storedRow(LIB_WEZTERM, "extensions.kitty-graphics.display")
    expect(
      offByDefaultOf(
        "extensions.kitty-graphics.display",
        { page: "wezterm", sources: { r1: { subject: wez.version.subject } } },
        { status: "untestable", origin: { runId: "r1" } },
      ),
    ).toBeUndefined()
  })

  it("#12 mode 1005 inserts the window-widen step from CSI 18 t answers on widened runs and omits it when width didn't change", () => {
    preloadStoredRuns([
      [APP_XTERM, "modes.utf8-mouse-1005"],
      [APP_CMUX, "modes.utf8-mouse-1005"],
      [MUX_ZELLIJ, "modes.utf8-mouse-1005"],
      [MUX_SCREEN, "modes.utf8-mouse-1005"],
      [APP_CURSOR, "modes.utf8-mouse-1005"],
    ])
    const xtermSteps = buildRealCard(APP_XTERM, "modes.utf8-mouse-1005").steps
    expect(xtermSteps[1]?.code).toBe("ESC [ 18 t")
    expect(xtermSteps[2]).toMatchObject({ code: "", words: "Widen the window from 100 to 107 columns" })
    expect(xtermSteps[2]?.result).toBeUndefined()
    expect(xtermSteps.at(-1)).toMatchObject({ words: "Click the left mouse button", result: "pass" })

    const cmuxSteps = buildRealCard(APP_CMUX, "modes.utf8-mouse-1005").steps
    expect(cmuxSteps[1]?.code).toBe("ESC [ 18 t")
    expect(cmuxSteps[2]).toMatchObject({ code: "", words: "Widen the window from 94 to 126 columns" })

    const zellijSteps = buildRealCard(MUX_ZELLIJ, "modes.utf8-mouse-1005").steps
    expect(zellijSteps[1]?.code).toBe("ESC [ 18 t")
    expect(zellijSteps[2]).toMatchObject({ code: "", words: "Widen the window from 61 to 107 columns" })

    // Red widened mux card: proveRedCard keeps the widen step and passes cardProofViolations.
    const screenRow = storedRow(MUX_SCREEN, "modes.utf8-mouse-1005")
    const screenCell = screenRow.traceCell()
    const screenBuilt = buildRealCard(MUX_SCREEN, "modes.utf8-mouse-1005")
    const screenProved = proveRedCard(screenBuilt, "modes.utf8-mouse-1005", {
      events: screenCell.events,
      assertionType: screenCell.assertionType,
      subject: screenRow.version.subject.id,
      status: "unsupported",
    }).model
    expect(screenBuilt.steps.at(-1)).toMatchObject({ words: "Click the left mouse button", result: "fail" })
    expect(screenProved.steps[2]).toMatchObject({ code: "", words: "Widen the window from 61 to 107 columns" })
    expect(cardProofViolations(screenProved, "screen-1005")).toEqual([])

    // Negative guard: Cursor's window stayed 124 columns wide, so no widen step may appear.
    const cursorSteps = buildRealCard(APP_CURSOR, "modes.utf8-mouse-1005").steps
    expect(cursorSteps.some((step) => step.words.includes("Widen the window"))).toBe(false)
  })
})
