/**
 * Part C of @cpo/term's second repair list (2026-12-25, repairs-1225-2.md): a red card shows a detail only if the
 * stored run proves it. Not proven is left out, never guessed.
 *
 * Called as the last step after card-explain.ts has built the card, so it can only move one mark, put a stored reply
 * straight, or take a detail away; it never adds a step or a sentence of its own. card-explain.ts and docs/data stay
 * @dev/luna6's (part D). The build calls the same functions (scripts/generate-api.ts) and prints the numbers C5 asks
 * for.
 *
 * What each rule proves, and from where (@cpo/term 25 Dec, "what counts as proof, nothing else"):
 *  - C1 a red mark stands only where the run, or a row a person read, names the deciding step:
 *    (a) the failed assertion is about a reply, and the mark is on the step that asked the question whose stored
 *        reply is exactly what the card shows as its Actual — or, when the run asked and nothing came back, on the
 *        question it asked last;
 *    (b) a row in READ_STEPS names the step for this test and this terminal (the rows below were read by a person
 *        against the run: repairs-1225-2.md § C, fresh-3282-1225/2-critique.md P1-9);
 *    (c) the test is read from the screen, its own command appears exactly once among the steps, and every step after
 *        it only reads, moves the cursor or tidies up — then that command is the one that did not do it.
 *    Every other red card keeps no mark: Expected and Actual stand after the last step.
 *  - C2 an example stands only when the terminal it is credited to has its own result for this test, Supported, from
 *    its own run, and that run stored the reply this card shows. A run whose reply this build cannot read takes the
 *    example away too: not proven is left out (@cpo/term 25 Dec, the 714).
 *  - C3 characters that read the same on both sides compare nothing, so both drop and the two sentences carry it.
 *  - C4 "doesn't answer" stands only if the run asked and stored nothing. A reply that is there is shown instead.
 */
import { formatControlBytes, type TraceEvent } from "../../data/evidence-reader.ts"
import { ANSWER_MISMATCH_SENTENCE } from "../../data/result-categories.ts"
import type { CardModel, CardStepRow } from "./card-explain.ts"

/** One question the run asked and the reply it stored, in the run's own order. */
export interface StoredAnswer {
  readonly asked: string
  readonly reply: string
}

/** What one terminal's run for one test stored: the answers, and whether it asked and got nothing back. */
export interface RunFacts {
  readonly status?: string
  readonly answered: readonly StoredAnswer[]
  /** The run asked questions and got nothing back for any of them. */
  readonly silent: boolean
  /** The last question the run asked was answered: the read the verdict rests on. */
  readonly lastAnswered: boolean
}

/** What a run stored for one test, or undefined when that terminal has no run for it. */
export type RunOracle = (subject: string, featureId: string) => RunFacts | undefined

const EMPTY: RunFacts = { answered: [], silent: false, lastAnswered: false }

/**
 * The run's questions, minus the listening fence (`ESC [ c`) when it follows a real question: the fence proves the
 * terminal was listening, it is never the answer the result rests on.
 */
function subjectQuestions(events: readonly TraceEvent[] | undefined): TraceEvent[] {
  const all = (events ?? []).filter((event) => event.kind === "query")
  const real = all.filter((event, i) => i === 0 || (event.sequence ?? "").trim() !== "\x1b[c")
  return real.length > 0 ? real : all
}

/** Read the stored answers out of a run's own events (the reply each question got). */
export function runFacts(
  events: readonly TraceEvent[] | undefined,
  status?: string,
  decidingReply?: string | null,
  storedReport?: string | null,
): RunFacts {
  const asked = subjectQuestions(events)
  const answered: StoredAnswer[] = []
  for (const event of asked) {
    const reply = event.match?.[0]
    if (typeof reply === "string" && reply.length > 0) answered.push({ asked: event.sequence ?? "", reply })
  }
  // A run whose events lost the match still names the reply the result rests on, and that is proof enough of the
  // answer itself.
  if (answered.length === 0) {
    const named = [decidingReply, storedReport].find((v): v is string => typeof v === "string" && v.length > 0)
    if (named !== undefined) answered.push({ asked: "", reply: named })
  }
  const lastQuestion = asked.at(-1)
  const lastReply = lastQuestion?.match?.[0]
  const lastAnswered = typeof lastReply === "string" && lastReply.length > 0
  return { status, answered, silent: asked.length > 0 && answered.length === 0, lastAnswered }
}

export interface RedCardReport {
  /** The card after the rules: never more than it had. */
  readonly model: CardModel
  /** The rules that moved or took something away, by name. */
  readonly applied: readonly string[]
  /** C5's numbers, from the card as it now stands. */
  readonly withMarkedStep: boolean
  readonly withExample: boolean
  /** C1: where the mark that stands was proven — a stored reply, a person-read row, or the test's own command. */
  readonly markFrom?: "reply" | "row" | "command"
}

const NORMAL = (text: string) => text.replace(/\s+/g, "").toLowerCase()
const EXAMPLE_NOTE = /^For example, from (.+)$/
/** The assertion types whose result is a reply to a question: only these can say which step decided. */
const REPLY_FAMILIES = new Set(["query_reply", "input_bytes", "clipboard"])
const CLAIMS_NOTHING =
  /^(?:No answer|The terminal doesn.t answer|The multiplexer doesn.t answer|The library doesn.t answer|Nothing arrived|No input sequence received|No report received|No pasted text received)\.?$/i
/** The listening fence a question carries when the run proved the terminal was listening (DA1, with or without 0). */
const FENCE = /(?:\x1b\[0?c|esc\[0?c)$/

/** Bytes compared as the card draws them: no spaces, no case, no listening fence, no elision sign at the end. */
const bytesKey = (text: string): string =>
  NORMAL(text)
    .replace(FENCE, "")
    .replace(/(?:…|\.\.\.)$/, "")

/**
 * Whether a step shows the bytes the run recorded. Exact once the fence and an elision sign are taken out — never a
 * prefix, because a step showing "CSI 1;" is not the step that asked "CSI 1;2c" (@fixer/hightea 25 Dec).
 */
const sameBytes = (shown: string, recorded: string): boolean => {
  const a = bytesKey(shown)
  const b = bytesKey(recorded)
  return a !== "" && b !== "" && a === b
}

/** The steps that show exactly these bytes; with `nth`, only that one (the last when fewer are drawn). */
const stepsShowing = (model: CardModel, bytes: string, nth?: number): number[] => {
  const hits = model.steps
    .map((step, i) => {
      const shown = step.fullCode ?? step.code
      const match = sameBytes(shown, bytes) || sameBytes(shown, formatControlBytes(bytes))
      return match ? i : -1
    })
    .filter((i) => i >= 0)
  if (nth === undefined || hits.length === 0) return hits
  return [hits[Math.min(nth, hits.length) - 1]!]
}

/** A step a person read as the deciding one for this test and this terminal, where the run alone cannot name it. */
interface ReadStep {
  readonly feature: string
  /** The terminal, by the run's own subject id; absent when the row holds for every terminal. */
  readonly subject?: string
  /** The bytes the card shows for that step, as the card draws them. */
  readonly step: string
  readonly nth?: number
  /** Count only from the first step with these bytes on, when the card shows it. */
  readonly after?: string
  /** Where the row was read, so a later reader can check it. */
  readonly why: string
}

/**
 * The C1(b) rows: a person read each against its run (@cpo/term, repairs-1225-2.md section C and
 * fresh-3282-1225/2-critique.md P1-9, 25 Dec; each row's wording given by @cpo/term 25 Dec 17:14Z).
 * A row says where a mark belongs; it never puts one on a step the card does not draw.
 * conhost's osc104 and osc110 are the two he read as "no mark" — the reset comes before any color is set — so they
 * stay out of this table and keep no mark.
 */
const READ_STEPS: readonly ReadStep[] = [
  {
    feature: "modes.deccolm",
    step: "ESC [ ?3 h",
    // The libraries first try it with mode 40 off, where the width has to stay (#45920).
    after: "ESC [ ?40 h",
    why: "?3h is the line the width has to come back on; ?3l is where it was turned off",
  },
  {
    feature: "modes.decsscls",
    step: "ESC [ 0 SP p",
    nth: 1,
    why:
      "the run sets the slow speed with the first ESC [ 0 SP p and prints the lines after it; ?4h is only the comparison " +
      "and 9 SP p is the jump (@cpo/term 25 Dec 740966e6, read on Alacritty's card)",
  },
  {
    feature: "modes.left-right-margin",
    step: "ABCDE",
    nth: 2,
    why:
      "the run prints ABCDE twice: the first without margins is the control and worked, the second is printed after " +
      "ESC [ 3;6 s and is the one the result rests on (@cpo/term 25 Dec, repairs-1225-3 E2)",
  },
  {
    feature: "extensions.semantic-prompts",
    subject: "wezterm",
    step: "ESC ]133;D;0 ESC \\",
    nth: 2,
    why:
      "WezTerm's own record changed at A, B and C, and stayed at input at D, tried at two places; the second D is the " +
      "one the card names (@cpo/term 31 Dec, #34529, runs 260 and 261)",
  },
  {
    feature: "input.x10-mouse",
    step: "ESC [ ?9 $ p",
    nth: 2,
    why:
      "a library answers the mode question before the command, after it and after switching it off; the second answer is " +
      "the one the card shows (@cpo/term 29 Dec, second reading by feature, #45888)",
  },
  {
    feature: "extensions.osc5522-clipboard",
    step: "ESC ]5522;type=wdata ESC \\",
    why:
      "the write closes at the final empty wdata chunk, after which CSI c answered with no OSC 5522 reply and the " +
      "clipboard still held the control text (mac45-terminal-clipboard, #34529)",
  },
  {
    feature: "extensions.osc22-pointer",
    step: "ESC ]22;crosshair BEL",
    why:
      "the run sets a made-up name, crosshair and pointer; macOS showed the same pointer each time, and crosshair is the " +
      "name that decides (Terminal.app, #34529)",
  },
  {
    feature: "extensions.osc9-progress",
    step: "ESC ]9;4;1;50 BEL",
    why:
      "the run tries normal 50 %, error 50 %, indeterminate, and clear; none drew a progress bar, so the first progress " +
      "command carries the mark (mac49-cmux-progress, #34529)",
  },
  {
    feature: "editing.decrqcra",
    step: "ESC [ 1;1;1;1;1;5 * y",
    why:
      "the checksum request is followed by a made-up command and a window title to prove outer byte capture worked; the " +
      "request itself is what neither answered nor passed on (linux254-screen, linux256-tmux, #34529)",
  },
  {
    feature: "device.tertiary-da",
    step: "ESC [ = c",
    after: "ESC [ 5 n",
    why:
      "the first ESC [ = c is followed by a DA1 fence, which matches Terminal's own DA1 reply; the second ESC [ = c " +
      "stands ahead of a clean DSR 5n fence and proves it answered with DA1 instead of a unit ID (mac42-terminal, #34529)",
  },
]

const readStepFor = (featureId: string, subject: string | undefined, model: CardModel): number[] => {
  for (const row of READ_STEPS) {
    if (row.feature !== featureId) continue
    if (row.subject !== undefined && subject !== undefined && row.subject !== subject) continue
    const at = readStep(row, model)
    if (at.length > 0) return at
  }
  return []
}

const readStep = (row: ReadStep, model: CardModel): number[] => {
  const from = row.after === undefined ? undefined : stepsShowing(model, row.after)[0]
  if (from !== undefined)
    return stepsShowing(model, row.step)
      .filter((at) => at > from)
      .slice(0, 1)
  return stepsShowing(model, row.step, row.nth)
}

/**
 * C1(c): a step that only reads (a query), moves the cursor, saves or restores it, or tidies the screen. Anything
 * else — text, another command, a mode switched on or off, a style set — could be what failed instead.
 */
const onlyReadingOrTidy = (step: CardStepRow): boolean => {
  if (step.codeMuted || step.code === "") return true
  const raw = bytesKey(step.fullCode ?? step.code)
  if (raw === "") return true
  if (/^esc\[(?:c|\?[0-9;]*\$p|[0-9]*n|\?[0-9;]*n|[0-9]*t|\?[0-9;]*t|#r)$/.test(raw)) return true
  if (/^esc\[(?:[0-9]*;[0-9]*[hfda]|[0-9]*[hfabcdgdsu])$/.test(raw)) return true
  if (/^esc\[(?:0m|[0-9]*j|[0-9]*k|[0-9]*x|\?25[hl]|\?1049[hl])$/.test(raw)) return true
  return false
}

const afterIsOnlyReading = (steps: readonly CardStepRow[], at: number): boolean =>
  steps.slice(at + 1).every(onlyReadingOrTidy)

/** The tests read from the screen, which are the only ones rule (c) is about (@cpo/term 25 Dec). */
const SCREEN_READ = new Set(["screenshot", "buffer_state"])

/** Rule (c): the test's own command, drawn exactly once, with nothing after it but reading, moves and tidying. */
const screenCommandStep = (model: CardModel): number[] => {
  const own = model.steps.map((step, i) => (step.underTest === true ? i : -1)).filter((i) => i >= 0)
  if (own.length !== 1) return []
  const at = own[0]!
  const step = model.steps[at]!
  if (step.codeMuted || step.code === "") return []
  return afterIsOnlyReading(model.steps, at) ? [at] : []
}

/** The question whose stored reply is exactly the card's own Actual: the last one the card draws that got it. */
const questionStepForActual = (model: CardModel, events: readonly TraceEvent[] | undefined): number[] => {
  const shown = model.received?.code
  if (shown === undefined || bytesKey(shown) === "") return []
  const seen = new Map<string, number>()
  const hits: number[] = []
  for (const event of subjectQuestions(events)) {
    const question = event.sequence ?? ""
    const nth = (seen.get(question) ?? 0) + 1
    seen.set(question, nth)
    const reply = event.match?.[0]
    if (typeof reply !== "string" || reply.length === 0) continue
    if (!sameBytes(formatControlBytes(reply), shown) && !sameBytes(reply, shown)) continue
    // The step that asked THIS question: the nth time the card draws it, so a run that asks the same question three
    // times marks the one whose reply the card shows.
    const at = stepsShowing(model, question, nth)
    if (at.length > 0) hits.push(at[0]!)
  }
  return hits.length > 0 ? [hits[hits.length - 1]!] : []
}

/**
 * The question the card's own Expected reply answers, when a test asks more than one of the same shape: a DECRQM reply
 * names the mode it answers (`?7;1$y` answers `?7$p`), a terminfo reply names the capability (`+r544e=` answers
 * `+q544e`). Without one, the card can only say the last question went unanswered.
 */
const questionExpectedAnswers = (model: CardModel, asked: readonly TraceEvent[]): TraceEvent | undefined => {
  const expected = model.expected?.code ?? ""
  // A question's event carries the listening fence after it (`\x1b[?7$p\x1b[c`), and a terminfo question carries the
  // string terminator, so the bytes are read back without either before the question is recognised.
  const bytes = (event: TraceEvent): string =>
    (event.sequence ?? "")
      .replace(/\x1b\[c/g, "")
      .replace(/\s+/g, "")
      .replace(/\x1b\\$/, "")
  const mode = /\?\s*(\d+);\d+ \$ y$/.exec(expected)?.[1]
  if (mode !== undefined) {
    const match = asked.find((event) => new RegExp(`\\?${mode}\\$p$`).test(bytes(event)))
    if (match !== undefined) return match
  }
  const name = /\+r([0-9a-f]+)=/.exec(expected.replace(/\s+/g, ""))?.[1]
  if (name !== undefined) {
    const match = asked.find((event) => new RegExp(`\\+q${name}$`).test(bytes(event)))
    if (match !== undefined) return match
  }
  return undefined
}

/** The question a run asked and got nothing back for, when the card says the terminal doesn't answer. */
const silentQuestionStep = (model: CardModel, events: readonly TraceEvent[] | undefined): number[] => {
  const asked = subjectQuestions(events)
  if (asked.length === 0) return []
  const answered = asked.some((event) => typeof event.match?.[0] === "string" && event.match[0].length > 0)
  if (answered) return []
  // E3 (@cpo/term, repairs-1225-3): a test that asks two questions marks the one its Expected reply belongs to, not
  // whichever it asked last — decrpm's mode 7 beside mode 2026, xtgettcap's TN beside Co.
  const wanted = questionExpectedAnswers(model, asked)
  const last = wanted ?? asked.at(-1)
  return last === undefined ? [] : stepsShowing(model, last.sequence ?? "")
}

/**
 * Four tests try more than once, and the mark stood on the wrong try (page reviews of Dec 28 and 29, #45888).
 * DECCOLM: only the switch sent while 132 columns are allowed counts, and on a red card the size read right after it;
 * after the switch back, 80 columns are right. XTGETTCAP asks for TN, then for Co, and XTGETXRES for saveLines, then
 * for termName. A red card means neither was answered, so both questions carry the ✕. An image that gets no answer is
 * followed by a question about images in general; what we expected is the answer to the image.
 */
const ALL_FAILED: Readonly<Record<string, string>> = {
  "device.xtgettcap": "ESC P+q",
  "device.xtgetxres": "ESC P+Q",
  "extensions.kitty-graphics.transmit": "ESC _Ga=t",
}

export function decidingTry(steps: readonly CardStepRow[], featureId: string, mark: "pass" | "fail"): number[] {
  const failed = mark === "fail" ? ALL_FAILED[featureId] : undefined
  if (failed) {
    return steps.flatMap((step, i) =>
      step.code.startsWith(failed) && !(featureId === "device.xtgetxres" && step.words.includes("made-up")) ? [i] : [],
    )
  }
  if (featureId === "input.button-event-mouse" || featureId === "modes.mouse-all") {
    const back = steps.findIndex((step) => /\?1049 l$/.test(step.code))
    const gesture = back >= 0 ? steps.findIndex((step, i) => i > back && step.code === "") : -1
    return gesture >= 0 ? [gesture] : []
  }
  if (featureId !== "modes.deccolm") return []
  const allowed = steps.findIndex((step) => /\?40 h$/.test(step.code))
  const on = steps.findIndex((step, i) => allowed >= 0 && i > allowed && /\?3 h$/.test(step.code))
  if (on < 0 || mark === "pass") return on < 0 ? [] : [on]
  const read = steps.findIndex((step, i) => i > on && /18 t$/.test(step.code))
  return read < 0 ? [] : [read]
}

const exampleFrom = (model: CardModel): string | undefined => {
  const note = model.expected?.codeNote
  return note ? EXAMPLE_NOTE.exec(note.trim())?.[1] : undefined
}

/**
 * A red card, with every detail the stored run does not prove taken out or put straight. A Supported card is
 * returned untouched: the rules are about what a failure claims.
 */
export function proveRedCard(
  model: CardModel,
  featureId: string,
  options: {
    events?: readonly TraceEvent[]
    run?: RunFacts
    oracle?: RunOracle
    assertionType?: string
    /** The run's own subject id ("kitty", "conhost"), so a C1(b) row can name its terminal. */
    subject?: string
    /** The cell's own status: any card that is not a failure is returned untouched. */
    status?: string
  },
): RedCardReport {
  const applied: string[] = []
  let next = model
  const events = options.events
  // The rules are about what a failure claims: a Supported or undecided card comes back exactly as it was built.
  if (options.status !== undefined && options.status !== "unsupported") {
    return {
      model,
      applied,
      withMarkedStep: model.steps.some((step) => step.result !== undefined),
      withExample: exampleFrom(model) !== undefined,
    }
  }
  const run = options.run ?? runFacts(events)

  // C2: an example stands only where that terminal's own run stored the reply this card shows.
  const example = exampleFrom(next)
  if (example !== undefined && next.expected?.code !== undefined) {
    const theirs = options.oracle?.(example, featureId)
    const lastReply = theirs?.answered.at(-1)?.reply
    // Not proven — that terminal has no run for this test, its run stored a different reply, or this build cannot read
    // the reply it stored — so the terminal's name goes (@cpo/term 25 Dec: the 714 unconfirmed examples go). The reply
    // stays as the shape of an answer and says so: bare, "ESC P>|kitty(0.49.2)" read as if Windows Console had to call
    // itself Kitty (page review of Dec 26, #45888).
    const proven =
      theirs !== undefined &&
      theirs.status === "supported" &&
      lastReply !== undefined &&
      NORMAL(formatControlBytes(lastReply)) === NORMAL(next.expected.code)
    if (!proven) {
      next = { ...next, expected: { ...next.expected, codeNote: "For example" } }
      applied.push(theirs === undefined || lastReply === undefined ? "C2-unread-taken" : "C2-example")
    }
  }

  // C3: the same characters on both sides compare nothing.
  if (next.expected?.code !== undefined && next.received?.code !== undefined) {
    if (NORMAL(next.expected.code) === NORMAL(next.received.code)) {
      const { code: _e, fullCode: _ef, differs: _ed, ...expected } = next.expected
      const { code: _r, fullCode: _rf, differs: _rd, ...received } = next.received
      next = { ...next, expected, received }
      applied.push("C3-same-characters")
    }
  }

  // C4: "doesn't answer" only where the run asked and stored nothing; a reply that is there is shown.
  const received = next.received
  const claimsNothing =
    received === undefined ||
    (received.code === undefined && (received.codeMuted === "nothing" || CLAIMS_NOTHING.test(received.words.trim())))
  // A card whose own store proves nothing arrived for the thing it asks — a click the run saw no report for
  // (#45920 E7) — keeps that: a cursor report or a screen read elsewhere in the same cell is not its answer.
  const storedReply =
    received?.notReported === true ? undefined : run.lastAnswered ? run.answered.at(-1)?.reply : undefined
  if (claimsNothing && storedReply !== undefined) {
    const code = formatControlBytes(storedReply)
    const {
      codeMuted: _muted,
      nothingArrived: _nothing,
      ...kept
    } = (received ?? { words: "" }) as {
      codeMuted?: "nothing"
      nothingArrived?: true
      words: string
    }
    next = {
      ...next,
      received: { ...kept, code, words: ANSWER_MISMATCH_SENTENCE },
    }
    applied.push("C4-show-answer")
  }

  // C1: the mark stands only where (a) a stored reply, (b) a person-read row, or (c) the test's own command proves it.
  let markFrom: RedCardReport["markFrom"] = undefined
  const failMarks = next.steps.map((step, i) => (step.result === "fail" ? i : -1)).filter((i) => i >= 0)
  // Every step failed by the program's own word (its log or parser names each command): there is none to choose.
  const each = failMarks.length > 1 && failMarks.length === next.steps.length
  if (each) markFrom = "command"
  else if (failMarks.length > 0) {
    const replyFamily = REPLY_FAMILIES.has(options.assertionType ?? "")
    // Only a run that stored its questions proves which one failed.
    const tries = replyFamily && subjectQuestions(events).length > 0 ? decidingTry(next.steps, featureId, "fail") : []
    let at: number | undefined = tries[0]
    let from: RedCardReport["markFrom"] = at === undefined ? undefined : "reply"
    if (at === undefined && replyFamily) {
      const byReply = questionStepForActual(next, events)
      const bySilence = byReply.length === 0 && claimsNothing ? silentQuestionStep(next, events) : []
      at = (byReply.length > 0 ? byReply : bySilence)[0]
      from = at === undefined ? undefined : "reply"
    }
    if (at === undefined) {
      const row = readStepFor(featureId, options.subject, next)
      if (row.length > 0) {
        at = row[0]
        from = "row"
      }
    }
    if (at === undefined && SCREEN_READ.has(options.assertionType ?? "")) {
      const own = screenCommandStep(next)
      if (own.length > 0) {
        at = own[0]
        from = "command"
      }
    }
    if (at === undefined) {
      next = {
        ...next,
        steps: next.steps.map((step, i) => (failMarks.includes(i) ? { ...step, result: undefined } : step)),
      }
      applied.push("C1-withhold-mark")
    } else {
      markFrom = from
      const right = tries.length > 0 ? tries : [at]
      const wrong = failMarks.filter((i) => !right.includes(i))
      if (wrong.length > 0 || right.some((i) => !failMarks.includes(i))) {
        next = {
          ...next,
          steps: next.steps.map((step, i) =>
            right.includes(i)
              ? { ...step, result: "fail" as const }
              : wrong.includes(i)
                ? { ...step, result: undefined }
                : step,
          ),
        }
        applied.push("C1-move-mark")
      }
    }
  }

  const marked = next.steps.filter((step) => step.result !== undefined)

  return {
    model: next,
    applied,
    withMarkedStep: marked.length > 0,
    withExample: exampleFrom(next) !== undefined,
    markFrom: marked.length > 0 ? markFrom : undefined,
  }
}

/** C5: the checks that must not be true of any card this build draws. */
export function cardProofViolations(model: CardModel, where: string): string[] {
  const violations: string[] = []
  if (
    model.expected?.code !== undefined &&
    model.received?.code !== undefined &&
    NORMAL(model.expected.code) === NORMAL(model.received.code)
  ) {
    violations.push(`${where}: Expected and Actual read the same characters after C3`)
  }
  const received = model.received
  if (received !== undefined && CLAIMS_NOTHING.test(received.words.trim()) && received.code !== undefined) {
    violations.push(`${where}: "doesn't answer" stands beside the shown reply after C4`)
  }
  return violations
}
