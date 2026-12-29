/**
 * The page review of Dec 28 (#45888): a card's sentence belonged to the feature, not to what the run saw. The records
 * here have the shape a library run stores: `writes`, a parser state, no events.
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { askedApart, describeReplyBytes, describeSentBytes } from "../docs/data/step-table.ts"
import { buildCardModel, muxForwardingNamesItsFailure, testedMethodOf } from "../docs/.vitepress/theme/card-explain.ts"
import { appSuppliesNote } from "../docs/data/app-supplies.ts"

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
