/**
 * Cards of a library that was asked whether it knows a mode, beside a made-up one (#48916, @cto 38ce2aac). No click is
 * made in these runs, so no card may say that one arrived. The records are the ones the ten libraries stored on Dec 27.
 */
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"

const reply = (mode: number, value: number) => `\x1b[?${mode};${value}$y`

/** The writes and questions of one run: off, on and off again for the mode, a known mode and the made-up one. */
function askedRun(mode: number, answers: readonly [number, number, number], asks = true) {
  const round = (one: number) =>
    ["l", "h", "l"].flatMap((to) => [`\x1b[?${one}${to}`, ...(asks ? [`\x1b[?${one}$p`] : [])])
  const [before, setReply, resetReply] = answers.map((value) => reply(mode, value))
  const observed = asks
    ? {
        before,
        setReply,
        resetReply,
        control: [2, 1, 2].map((value) => reply(1006, value)),
        madeUp: [0, 0, 0].map((value) => reply(9999, value)),
      }
    : {
        initial: false,
        setMode: true,
        resetMode: false,
        madeUp: { state: [false, false, false], unhandled: true },
      }
  return {
    observed,
    writes: asks ? [...round(mode), ...round(1006), ...round(9999)] : [...round(mode), ...round(9999)],
  }
}

function card(featureId: string, mode: number, status: "supported" | "unsupported", asks = true) {
  const { observed, writes } = askedRun(mode, status === "supported" ? [2, 1, 2] : [0, 0, 0], asks)
  const assertionType = asks ? "query_reply" : "buffer_state"
  const assertion = {
    assertionType,
    kind: status === "supported" ? "positive" : "negative",
    expected: `mouse mode ${mode} kept by the library`,
    observed: JSON.stringify(observed),
  }
  return buildCardModel({
    status,
    featureId,
    featureName: featureId,
    subjectKind: "lib",
    assertionType,
    parserState: observed,
    exchange: { writes, assertions: [assertion] },
  } as never)
}

describe("a library asked whether it knows a mouse mode", () => {
  it.each([
    ["input.button-event-mouse", 1002, "mouse drag reporting"],
    ["input.pixel-mouse", 1016, "pixel mouse mode"],
    ["input.urxvt-mouse", 1015, "urxvt mouse mode"],
    ["input.x10-mouse", 9, "X10 mouse reporting"],
  ] as const)("%s says so in both answers, never that a click arrived", (id, mode, name) => {
    const yes = card(id, mode, "supported")
    const no = card(id, mode, "unsupported")
    expect(yes.verdict).toEqual({ tone: "ok", text: `The library knows ${name} (mode ${mode}).` })
    expect(no.verdict).toEqual({ tone: "no", text: `The library doesn’t know ${name} (mode ${mode}).` })
    expect(yes.expected?.words).toBe(`The library knows ${name} (mode ${mode})`)
    // A no shows the reply it got, and what would have passed (modeQuestionSaysWhatItNeeded).
    expect(no.received?.code).toBe(`ESC [ ?${mode};0 $ y`)
    for (const model of [yes, no]) {
      expect(JSON.stringify([model.expected, model.received, model.topLine])).not.toMatch(/arrived|comes in|reported/)
      // The mark stands on the question asked while the mode was on.
      const marked = model.steps.flatMap((step, index) => (step.result ? [index] : []))
      expect(marked).toHaveLength(1)
      expect(model.steps[marked[0]!]!.code).toBe(`ESC [ ?${mode} $ p`)
      expect(model.steps[marked[0]! - 1]!.code).toBe(`ESC [ ?${mode} h`)
    }
  })

  it("marks the command itself where the library answers no question (the vt100 crate)", () => {
    const model = card("input.x10-mouse", 9, "supported", false)
    expect(model.verdict?.text).toBe("The library knows X10 mouse reporting (mode 9).")
    expect(model.steps.filter((step) => step.result).map((step) => step.code)).toEqual(["ESC [ ?9 h"])
  })

  it.each([
    ["input.pixel-mouse", 1016, "pixel mouse mode"],
    ["input.urxvt-mouse", 1015, "urxvt mouse mode"],
  ] as const)("says the same for a stored run from before the made-up mode: %s", (featureId, mode, name) => {
    // Alacritty's stored run c47f35e8 of Dec 27, 12:35 PST; the page still lets a reader pick it.
    const observed = {
      controlReset: reply(1006, 2),
      controlSet: reply(1006, 1),
      unknown: reply(9999, 0),
      targetBefore: reply(mode, 0),
      targetAfter: reply(mode, 0),
    }
    const model = buildCardModel({
      status: "unsupported",
      featureId,
      featureName: featureId,
      subjectKind: "lib",
      assertionType: "query_reply",
      parserState: observed,
      exchange: {
        writes: [`\x1b[?${mode}l`, `\x1b[?${mode}$p`, `\x1b[?${mode}h`, `\x1b[?${mode}$p`],
        assertions: [
          {
            assertionType: "query_reply",
            kind: "negative",
            expected: `mode ${mode} recognized after set`,
            observed: JSON.stringify(observed),
          },
        ],
      },
    } as never)
    expect(model.verdict).toEqual({ tone: "no", text: `The library doesn’t know ${name} (mode ${mode}).` })
    expect(JSON.stringify([model.expected, model.received, model.topLine])).not.toMatch(/comes in|come in|arrived/)
  })

  it("leaves a card alone whose click was really read", () => {
    const observed = { tracking: true, negativeControl: null, report: "\x1b[<32;5;3M" }
    const model = buildCardModel({
      status: "supported",
      featureId: "input.button-event-mouse",
      featureName: "x",
      subjectKind: "lib",
      assertionType: "input_bytes",
      exchange: {
        writes: ["\x1b[?1002h"],
        assertions: [{ assertionType: "input_bytes", expected: "\x1b[<32;5;3M", observed: JSON.stringify(observed) }],
      },
    } as never)
    expect(model.received?.words).toBe("Dragging the mouse is reported")
  })
})

describe("why a library row is Untestable", () => {
  it("tells a hook that gets everything from a command the library hands over by name", () => {
    const cause = (id: string, reason: string) => classifyUntestableCause(id, "lib", reason)
    expect(
      cause(
        "extensions.osc7-cwd",
        "Untestable (no way to tell): the library gives no sign whether it knows this command; its hook receives known and unknown commands alike.",
      ),
    ).toBe("lib-no-sign")
    expect(
      cause(
        "extensions.osc3008-context",
        "Kitty 0.49.2 hands the OSC 3008 text to the app; our bridge does not keep it and exposes no context effect to read.",
      ),
    ).toBe("lib-delegated-to-app")
  })
})
