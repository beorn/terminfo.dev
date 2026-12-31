/**
 * Part C's own checks (@fixer/hightea 25 Dec: no test file named C1-C4, so the numbers the build prints came from
 * the same code that would have to catch them). Every case builds a card directly, so nothing here depends on
 * card-explain.ts, and each rule is asked for the one thing it promises: a mark moved only onto the step that asked
 * the question whose stored reply the card shows, a mark withheld when no step is proven, an example taken away unless
 * the credited run proves it, both sides dropped when they read the same, and a stored reply shown instead of
 * "doesn't answer".
 */
import { describe, expect, test } from "vitest"
import { cardStepCode, type CardModel, type CardStepRow } from "../docs/.vitepress/theme/card-explain.ts"
import { cardProofViolations, proveRedCard, type RunFacts } from "../docs/.vitepress/theme/card-proof.ts"
import type { TraceEvent } from "../docs/data/evidence-reader.ts"

const step = (code: string, extra: Partial<CardStepRow> = {}): CardStepRow => ({
  num: 0,
  code,
  words: "a step",
  ...extra,
})

const card = (over: Partial<CardModel> = {}): CardModel => ({
  measured: true,
  steps: [],
  readouts: [],
  closing: "",
  truncated: false,
  ...over,
})

const query = (sequence: string, reply: string | null): TraceEvent => ({
  kind: "query",
  sequence,
  match: reply === null ? null : [reply],
})

const answered = (asked: string, reply: string): RunFacts => ({
  status: "supported",
  answered: [{ asked, reply }],
  silent: false,
  lastAnswered: true,
})

describe("C1 a red mark stands only where the run proves it", () => {
  test("moves the mark onto the question whose stored reply the card shows", () => {
    const model = card({
      steps: [step("ESC [ ?1007 h", { result: "fail" }), step("ESC [ 6 n"), step("ESC [ ?1049 h")],
      received: { code: "ESC [ 1;1 R", words: "The report" },
    })
    const report = proveRedCard(model, "modes.alt-scroll-1007", {
      events: [query("ESC [ 6 n", "\x1b[1;1R")],
      assertionType: "query_reply",
    })
    expect(report.applied).toContain("C1-move-mark")
    expect(report.markFrom).toBe("reply")
    expect(report.model.steps.map((one) => one.result)).toEqual([undefined, "fail", undefined])
  })

  test("keeps the mark on every command where the program's own word names each of them", () => {
    const link = "ESC ]8;id=terminfo;https://terminfo.dev/osc8 BEL"
    const failed = { result: "fail", underTest: true } as const
    const both = card({ steps: [step(link, failed), step("ESC ]8;; BEL", failed)] })
    const { model, markFrom } = proveRedCard(both, "extensions.osc8", { events: [], assertionType: "buffer_state" })
    expect([markFrom, model.steps.map(({ result }) => result)]).toEqual(["command", ["fail", "fail"]])
    // A marked step shows its whole command, so the long one isn't a bare "Send the command".
    expect(cardStepCode(model.steps[0]!).code).toBe(link)
    const one = card({ steps: [step(link, failed), step("ESC ]8;; BEL", { underTest: true })] })
    const guess = proveRedCard(one, "extensions.osc8", { events: [], assertionType: "buffer_state" })
    expect(guess.model.steps.map(({ result }) => result)).toEqual([undefined, undefined])
  })

  test("names WezTerm's end mark, the one of four that changed nothing", () => {
    const end = "ESC ]133;D;0 ESC \\"
    const model = card({
      steps: [
        step(end, { underTest: true }),
        step("ESC ]133;A ESC \\", { underTest: true }),
        step(end, { result: "fail" }),
      ],
    })
    const read = (subject: string) =>
      proveRedCard(model, "extensions.semantic-prompts", { events: [], assertionType: "buffer_state", subject })
    expect(read("wezterm").model.steps.map(({ result }) => result)).toEqual([undefined, undefined, "fail"])
    expect(read("kitty").applied).toContain("C1-withhold-mark")
  })

  test("withholds the mark when the events name no question", () => {
    const model = card({
      steps: [step("ESC [ 38;5;240 m", { result: "fail" }), step("XX")],
      received: { code: "ESC [ ?1;2 c", words: "The answer" },
    })
    const report = proveRedCard(model, "charsets.dec-line-drawing", { events: [], assertionType: "query_reply" })
    expect(report.applied).toContain("C1-withhold-mark")
    expect(report.withMarkedStep).toBe(false)
    expect(report.markFrom).toBeUndefined()
  })

  test("does not take a step that merely begins with the deciding question", () => {
    const model = card({
      steps: [step("ESC [ 1;", { result: "fail" }), step("ESC [ 1;2 c")],
      received: { code: "ESC [ ?62 c", words: "The answer" },
    })
    const report = proveRedCard(model, "device.da1", {
      events: [query("ESC [ 1;2 c", "\x1b[?62c")],
      assertionType: "query_reply",
    })
    expect(report.model.steps[0]?.result).toBeUndefined()
    expect(report.model.steps[1]?.result).toBe("fail")
  })

  test("puts decsscls's mark on the run's first slow scroll speed, not on ?4h", () => {
    const model = card({
      steps: [
        step("ESC [ ?4 h", { result: "fail" }),
        step("ESC [ 9 SP p"),
        step("ESC [ 0 SP p"),
        step("line 1"),
        step("ESC [ 0 SP p"),
      ],
    })
    const report = proveRedCard(model, "modes.decsscls", { assertionType: "screenshot" })
    expect(report.applied).toContain("C1-move-mark")
    expect(report.markFrom).toBe("row")
    expect(report.model.steps.map((one) => one.result)).toEqual([undefined, undefined, "fail", undefined, undefined])
  })

  test("keeps a person-read row's step when no reply names it", () => {
    const model = card({
      steps: [step("ESC [ ?40 h"), step("ESC [ ?3 l", { result: "fail" }), step("ESC [ ?3 h"), step("XXXX")],
    })
    const report = proveRedCard(model, "modes.deccolm", { assertionType: "screenshot" })
    expect(report.applied).toContain("C1-move-mark")
    expect(report.markFrom).toBe("row")
    expect(report.model.steps[2]?.result).toBe("fail")
  })

  test("marks the 132-column try with mode 40 on, not the control before it with mode 40 off (#45920)", () => {
    const model = card({
      steps: [
        step("ESC [ ?40 l"),
        step("ESC [ ?3 h"),
        step("ESC [ ?3 l"),
        step("ESC [ ?40 h"),
        step("ESC [ ?3 h"),
        step("ESC [ 18 t"),
        step("ESC [ ?40 l"),
        step("ESC [ ?3 h", { result: "fail" }),
      ],
    })
    const report = proveRedCard(model, "modes.deccolm", { assertionType: "buffer_state" })
    expect(report.model.steps.findIndex((one) => one.result === "fail")).toBe(4)
  })

  test("marks the test's own command when nothing after it can have failed", () => {
    const model = card({
      steps: [
        step("XX", { result: "fail" }),
        step("ESC [ 2;3;4;5;7;8 $ r", { underTest: true }),
        step("ESC [ 0 m"),
        step("ESC [ H"),
      ],
    })
    const report = proveRedCard(model, "editing.deccara", { assertionType: "buffer_state" })
    expect(report.markFrom).toBe("command")
    expect(report.model.steps[1]?.result).toBe("fail")
  })

  test("takes no mark when text follows the test's own command", () => {
    const model = card({
      steps: [step("ESC [ 2;3;4;5;7;8 $ r", { underTest: true, result: "fail" }), step("XX"), step("ESC [ H")],
    })
    const report = proveRedCard(model, "editing.deccara", { assertionType: "buffer_state" })
    expect(report.withMarkedStep).toBe(false)
  })
})

test("takes the codes and the mark off a wheel turn the card never draws", () => {
  const model = card({
    steps: [step("ESC [ ?1007 l"), step("ESC [ ?1007 h"), step("", { words: "Send test key press", result: "fail" })],
    expected: { code: "ESC [ A", words: "The wheel sends arrow keys" },
    received: { code: "ESC [ A", words: "Mode 1007 doesn't change what the wheel sends" },
  })
  const report = proveRedCard(model, "modes.alt-scroll-1007", {
    events: [query("ESC [ 6 n", "\x1b[1;1R")],
    assertionType: "input_bytes",
    decidingReply: "\x1b[A\x1b[A\x1b[Aa",
  })
  expect(report.applied).toContain("C3-same-characters")
  expect(report.applied).toContain("C1-withhold-mark")
  expect(report.markFrom).toBeUndefined()
  expect(report.model.expected?.code).toBeUndefined()
  expect(report.model.received?.code).toBeUndefined()
  expect(report.model.received?.words).toBe("Mode 1007 doesn't change what the wheel sends")
})

describe("E3 (@cpo/term, repairs-1225-3): the mark stands on the question the Expected reply belongs to", () => {
  test("decrpm marks mode 7, not the mode 2026 it asked last", () => {
    const model = card({
      steps: [step("ESC [ ?7 $ p"), step("ESC [ c"), step("ESC [ ?2026 $ p", { result: "fail" })],
      expected: { code: "ESC [ ?7;1 $ y", words: "The terminal answers that mode 7 is on" },
      received: { words: "The terminal doesn’t answer", codeMuted: "nothing" },
    })
    const report = proveRedCard(model, "device.decrpm", {
      events: [query("\x1b[?7$p", null), query("\x1b[?2026$p", null)],
      assertionType: "query_reply",
    })
    expect(report.applied).toContain("C1-move-mark")
    expect(report.model.steps.map((one) => one.result)).toEqual(["fail", undefined, undefined])
  })

  test("the red 132-column card marks the size read while the switch was on, not one after the switch back", () => {
    const codes = [
      "ESC [ 18 t",
      "ESC [ ?40 h",
      "ESC [ ?3 l",
      "ESC [ 18 t",
      "ESC [ ?3 h",
      "ESC [ 18 t",
      "ESC [ ?3 l",
      "ESC [ 18 t",
    ]
    const model = card({
      steps: codes.map((code, i) => step(code, i === 7 ? { result: "fail" } : {})),
      expected: { code: "ESC [ 8;24;132 t", words: "The terminal answers with 80 columns, then 132, then 80" },
      received: { words: "The terminal never answers with 132 columns", code: "ESC [ 8;24;80 t" },
    })
    const report = proveRedCard(model, "modes.deccolm", {
      events: codes.map((code) =>
        query(code.replaceAll(" ", "").replace("ESC", "\x1b"), code.endsWith("t") ? "\x1b[8;24;80t" : null),
      ),
      assertionType: "query_reply",
    })
    expect(report.model.steps.findIndex((one) => one.result === "fail")).toBe(5)
    expect(report.model.steps.filter((one) => one.result !== undefined)).toHaveLength(1)
  })

  test("xtgettcap marks both capability questions: neither was answered", () => {
    const model = card({
      steps: [step("ESC P+q544e ESC \\"), step("ESC [ c"), step("ESC P+q436f ESC \\", { result: "fail" })],
      expected: { code: "ESC P1+r544e=787465726d2d6b69747479 ESC \\", words: "The terminal answers" },
      received: { words: "The terminal doesn’t answer", codeMuted: "nothing" },
    })
    const report = proveRedCard(model, "device.xtgettcap", {
      events: [query("\x1bP+q544e\x1b\\", null), query("\x1bP+q436f\x1b\\", null)],
      assertionType: "query_reply",
    })
    expect(report.model.steps.map((one) => one.result)).toEqual(["fail", undefined, "fail"])
  })

  test("xtgetxres marks both questions, an unanswered image the image and not the question after it", () => {
    const marks = (featureId: string, first: string, second: string) => {
      const model = card({
        steps: [step(first), step("ESC [ c"), step(second, { result: "fail" })],
        received: { words: "The terminal doesn’t answer", codeMuted: "nothing" },
      })
      const sent = (code: string) => query(code.replaceAll("ESC", "\x1b").replaceAll(" ", ""), null)
      const report = proveRedCard(model, featureId, {
        events: [sent(first), sent(second)],
        assertionType: "query_reply",
      })
      return report.model.steps.map((one) => one.result)
    }
    const settings = ["ESC P+Q736176654c696e6573 ESC \\", "ESC P+Q7465726d4e616d65 ESC \\"] as const
    expect(marks("device.xtgetxres", ...settings)).toEqual(["fail", undefined, "fail"])
    const images = ["ESC _Ga=t,f=24,s=1,v=1,I=2097;AAAA ESC \\", "ESC _Gi=31,s=1,v=1,a=q;AAAA ESC \\"] as const
    expect(marks("extensions.kitty-graphics.transmit", ...images)).toEqual(["fail", undefined, undefined])
  })
})

describe("E2 (@cpo/term, repairs-1225-3): the margin mark stands on the guarded print", () => {
  test("marks the second ABCDE, the one printed after the margins are set", () => {
    const model = card({
      steps: [
        step("ESC [ ?69 h"),
        step("ABCDE", { result: "fail" }),
        step("ESC [ 3;6 s"),
        step("ESC [ 1;3 H"),
        step("ABCDE"),
      ],
      expected: { words: "The text wraps at the right margin" },
      received: { words: "The text doesn’t wrap at the right margin" },
    })
    const report = proveRedCard(model, "modes.left-right-margin", { assertionType: "screenshot" })
    expect(report.markFrom).toBe("row")
    expect(report.model.steps.map((one) => one.result)).toEqual([undefined, undefined, undefined, undefined, "fail"])
  })
})

describe("an X10 card without an answer carries no cross", () => {
  // Two readers of Dec 29 (#45888) put it elsewhere than the reader of Dec 25: the command or the click after it.
  test("neither the click that arrived before the command, nor the command, nor the click after it", () => {
    const model = card({
      steps: [step("ESC [ ?1000 h"), step("", { result: "pass" }), step("ESC [ ?9 h"), step("", { result: "fail" })],
      expected: { words: "The click comes in the old X10 format" },
      received: { words: "The click isn’t reported", codeMuted: "nothing", notReported: true },
    })
    const report = proveRedCard(model, "input.x10-mouse", { events: [], assertionType: "input_bytes" })
    expect(report.model.steps.map((one) => one.result)).toEqual([undefined, "pass", undefined, undefined])
  })
})

describe("C2 an example stands only where the credited run proves it", () => {
  const withExample = card({
    steps: [step("ESC [ 6 n")],
    expected: { code: "ESC [ 1;1 R", codeNote: "For example, from Kitty" },
    received: { code: "ESC [ 9;9 R", words: "The report" },
  })

  test("takes the example away when the credited run stored a different reply", () => {
    const report = proveRedCard(withExample, "device.dsr-cpr", {
      events: [],
      assertionType: "query_reply",
      oracle: () => answered("ESC [ 6 n", "\x1b[3;3R"),
    })
    expect(report.applied).toContain("C2-example")
    // The terminal's name goes; the reply stays an example. Bare, it read as the one right answer (#45888).
    expect(report.model.expected).toMatchObject({ code: "ESC [ 1;1 R", codeNote: "For example" })
  })

  test("takes it away, and says so, when no run of that terminal can be read", () => {
    const report = proveRedCard(withExample, "device.dsr-cpr", {
      events: [],
      assertionType: "query_reply",
      oracle: () => undefined,
    })
    expect(report.applied).toContain("C2-unread-taken")
    expect(report.withExample).toBe(false)
  })

  test("keeps it when that run answered the same question and reads the same", () => {
    const report = proveRedCard(withExample, "device.dsr-cpr", {
      events: [],
      assertionType: "query_reply",
      oracle: () => answered("ESC [ 6 n", "\x1b[1;1R"),
    })
    expect(report.applied).not.toContain("C2-example")
    expect(report.withExample).toBe(true)
  })
})

describe("C3 and C4", () => {
  test("C3 drops both sides when they read the same characters", () => {
    const model = card({
      steps: [step("ESC [ ?1007 h")],
      expected: { code: "ESC [ A" },
      received: { code: "ESC [ A", words: "The wheel's bytes" },
    })
    const report = proveRedCard(model, "modes.alt-scroll-1007", { events: [], assertionType: "input_bytes" })
    expect(report.applied).toContain("C3-same-characters")
    expect(report.model.expected?.code).toBeUndefined()
    expect(report.model.received?.code).toBeUndefined()
    expect(cardProofViolations(report.model, "c3")).toEqual([])
  })

  test("C4 shows the reply the run stored instead of 'doesn't answer'", () => {
    const model = card({
      steps: [step("ESC [ 6 n")],
      received: { words: "The terminal doesn't answer" },
    })
    const report = proveRedCard(model, "device.dsr-cpr", {
      events: [query("ESC [ 6 n", "\x1b[1;1R")],
      assertionType: "query_reply",
    })
    expect(report.applied).toContain("C4-show-answer")
    expect(report.model.received?.code).toBe("ESC [ 1;1 R")
    expect(report.model.received?.words).toBe("The answer doesn't match what this test asked for")
  })

  test("a run that asked and stored nothing keeps 'doesn't answer'", () => {
    const model = card({
      steps: [step("ESC [ ?996 n", { result: "fail" })],
      received: { words: "The terminal doesn't answer" },
    })
    const report = proveRedCard(model, "device.dsr-996-color-scheme", {
      events: [query("ESC [ ?996 n", null)],
      assertionType: "query_reply",
    })
    expect(report.applied).not.toContain("C4-show-answer")
    expect(report.model.received?.words).toBe("The terminal doesn't answer")
    // The question was asked and got nothing, so the mark belongs on it rather than nowhere.
    expect(report.markFrom).toBe("reply")
    expect(report.model.steps[0]?.result).toBe("fail")
  })

  // #45920 E7 (@cpo/term, repairs-1225-3): a click the run saw no report for says exactly that. The cell also asked
  // for the cursor and read the screen ("a"), so the run stored answers — none of them is the click's report.
  test("a click the run saw no report for keeps its own sentence, not a cursor or screen read", () => {
    const model = card({
      steps: [step("Click / move mouse in terminal", { result: "fail" })],
      received: {
        words: "The click isn’t reported",
        codeMuted: "nothing",
        nothingArrived: true,
        notReported: true,
      },
    })
    const report = proveRedCard(model, "input.kitty-click-events", {
      events: [query("\x1b[6n", "\x1b[15;46R"), query("", "a")],
      assertionType: "input_bytes",
    })
    expect(report.applied).not.toContain("C4-show-answer")
    expect(report.model.received).toEqual(model.received)
    // The same cell's card without that proof still shows the reply the run stored.
    const plain = card({
      steps: [step("ESC [ 6 n")],
      received: { words: "Nothing arrived" },
    })
    expect(
      proveRedCard(plain, "input.kitty-click-events", {
        events: [query("\x1b[6n", "\x1b[15;46R")],
        assertionType: "input_bytes",
      }).applied,
    ).toContain("C4-show-answer")
  })
})

describe("what the rules never do", () => {
  test("a Supported card comes back untouched", () => {
    const model = card({
      steps: [step("ESC [ 1 m", { result: "pass" })],
      expected: { code: "ESC [ ?1;2 c", codeNote: "For example, from Kitty" },
      received: { code: "ESC [ ?1;2 c", words: "DA1" },
    })
    const report = proveRedCard(model, "device.da1", { events: [], assertionType: "query_reply", status: "supported" })
    expect(report.model).toBe(model)
    expect(report.applied).toEqual([])
  })

  test("a card with no mark is never given one", () => {
    const model = card({ steps: [step("ESC [ 6 n"), step("XX")] })
    const report = proveRedCard(model, "device.dsr-cpr", {
      events: [query("ESC [ 6 n", "\x1b[1;1R")],
      assertionType: "query_reply",
    })
    expect(report.model.steps.every((one) => one.result === undefined)).toBe(true)
  })
})
