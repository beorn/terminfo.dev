/**
 * Part C of @cpo/term's second repair list (2026-12-25, repairs-1225-2.md): a red card shows a detail only if the
 * stored run proves it. Not proven is left out, never guessed.
 *
 * Called as the last step after card-explain.ts has built the card, so it can only move one mark, put a stored reply
 * straight, or take a detail away; it never adds a step or a sentence of its own. card-explain.ts and docs/data stay
 * @dev/luna6's (part D). The build calls the same functions (scripts/generate-api.ts) and prints the numbers C5 asks
 * for.
 *
 * What each rule proves, and from where:
 *  - C1 the mark stands on the step that asked the question whose stored reply the card's result is about. The run's
 *    own events carry every question and the reply it got, so the deciding question is the last one that was answered
 *    (or the last one asked, when nothing came back). A mark anywhere else moves there; with no question at all the
 *    mark comes off and Expected/Actual stand after the last step.
 *  - C2 an example stands only when the terminal it is credited to has its own result for this test, Supported, from
 *    its own current run, and that run stored the same reply this card shows.
 *  - C3 characters that read the same on both sides compare nothing, so both drop and the two sentences carry it.
 *  - C4 "doesn't answer" stands only if the run asked and stored nothing. A reply that is there is shown instead.
 */
import { formatControlBytes, type TraceEvent } from "../../data/evidence-reader.ts"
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
  /** C1: the run could name the deciding step and the mark stood elsewhere, so it moved there. */
  readonly markMoved: boolean
  /** C1: the run could not name the deciding step, so no step is marked. */
  readonly markWithheld: boolean
}

const NORMAL = (text: string) => text.replace(/\s+/g, "").toLowerCase()
const EXAMPLE_NOTE = /^For example, from (.+)$/
/** The assertion types whose result is a reply to a question: only these can say which step decided. */
const REPLY_FAMILIES = new Set(["query_reply", "input_bytes", "clipboard"])
const CLAIMS_NOTHING =
  /^(?:No answer|The terminal doesn.t answer|The multiplexer doesn.t answer|The library doesn.t answer|Nothing arrived|No input sequence received|No report received|No pasted text received)\.?$/i

function exampleFrom(model: CardModel): string | undefined {
  const note = model.expected?.codeNote
  return note ? EXAMPLE_NOTE.exec(note.trim())?.[1] : undefined
}

/** The step that asked `question`, `occurrence`-eth time; -1 when the card shows no such step. */
function stepForQuestion(model: CardModel, question: string, occurrence: number): number {
  const steps = model.steps
  if (question === "") {
    for (let i = steps.length - 1; i >= 0; i--) {
      if ((steps[i] as CardStepRow).code === "") return i
    }
    return steps.length === 0 ? -1 : steps.length - 1
  }
  const want = NORMAL(formatControlBytes(question))
  const matches = (code: string): boolean => {
    const shown = NORMAL(code)
    if (shown.length === 0) return false
    return (
      shown === want || (shown.length >= 4 && want.startsWith(shown)) || (want.length >= 4 && shown.startsWith(want))
    )
  }
  const hits = steps.map((step, i) => (matches(step.fullCode ?? step.code) ? i : -1)).filter((i) => i >= 0)
  return hits[occurrence - 1] ?? (hits.length > 0 ? hits[hits.length - 1]! : -1)
}

/** The question the result is about: the last one the run answered, else the last one it asked. */
function decidingQuestion(
  events: readonly TraceEvent[] | undefined,
): { question: string; occurrence: number } | undefined {
  const asked = subjectQuestions(events)
  let at = -1
  for (let i = 0; i < asked.length; i++) {
    const reply = asked[i]!.match?.[0]
    if (typeof reply === "string" && reply.length > 0) at = i
  }
  if (at < 0) at = asked.length - 1
  if (at < 0) return undefined
  const question = asked[at]!.sequence ?? ""
  let occurrence = 0
  for (let i = 0; i <= at; i++) {
    if ((asked[i]!.sequence ?? "") === question) occurrence++
  }
  return { question, occurrence }
}

/**
 * A red card, with every detail the stored run does not prove taken out or put straight. A Supported card is
 * returned untouched: the rules are about what a failure claims.
 */
export function proveRedCard(
  model: CardModel,
  featureId: string,
  options: { events?: readonly TraceEvent[]; run?: RunFacts; oracle?: RunOracle; assertionType?: string },
): RedCardReport {
  const applied: string[] = []
  let next = model
  const events = options.events
  const run = options.run ?? runFacts(events)

  // C2: an example stands only where that terminal's own current run stored the reply this card shows.
  const example = exampleFrom(next)
  if (example !== undefined && next.expected?.code !== undefined) {
    const theirs = options.oracle?.(example, featureId)
    const lastReply = theirs?.answered.at(-1)?.reply
    // Disproved: that terminal does not have this result, or its own run stored a different reply. A run whose stored
    // reply this build cannot read is reported rather than used to take the example away, so a gap in the reading
    // never passes as a finding.
    const disproved =
      theirs !== undefined &&
      (theirs.status !== "supported" ||
        (lastReply !== undefined && NORMAL(formatControlBytes(lastReply)) !== NORMAL(next.expected.code)))
    if (disproved) {
      const { codeNote: _note, ...expected } = next.expected
      next = { ...next, expected }
      applied.push("C2-example")
    } else if (theirs === undefined || lastReply === undefined) {
      applied.push("C2-unread")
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
  const storedReply = run.lastAnswered ? run.answered.at(-1)?.reply : undefined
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
      received: { ...kept, code, words: "The answer doesn't match what this test asked for" },
    }
    applied.push("C4-show-answer")
  }

  // C1: the mark stands on the step that asked the question the result is about, or nowhere.
  let markMoved = false
  let markWithheld = false
  const marks = next.steps.map((step, i) => (step.result !== undefined ? i : -1)).filter((i) => i >= 0)
  const failing = marks.filter((i) => next.steps[i]!.result === "fail")
  const replyFamily = REPLY_FAMILIES.has(options.assertionType ?? "")
  const decided = replyFamily ? decidingQuestion(events) : undefined
  const at = decided ? stepForQuestion(next, decided.question, decided.occurrence) : -1
  if (failing.length > 0 && replyFamily) {
    if (at >= 0) {
      const wrong = failing.filter((i) => i !== at)
      if (wrong.length > 0) {
        next = {
          ...next,
          steps: next.steps.map((step, i) =>
            i === at ? { ...step, result: "fail" as const } : wrong.includes(i) ? { ...step, result: undefined } : step,
          ),
        }
        markMoved = true
        applied.push("C1-move-mark")
      }
    } else {
      next = {
        ...next,
        steps: next.steps.map((step, i) => (failing.includes(i) ? { ...step, result: undefined } : step)),
      }
      markWithheld = true
      applied.push("C1-withhold-mark")
    }
  }

  const marked = next.steps.filter((step) => step.result !== undefined)

  return {
    model: next,
    applied,
    withMarkedStep: marked.length > 0,
    withExample: exampleFrom(next) !== undefined,
    markMoved,
    markWithheld,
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
