/**
 * @failure DECRPM answering 0 ("mode not recognized") for the color scheme reporting extension is graded on its own,
 *   so a terminal that says it doesn't know mode 2031 and then does not answer the extension's own scheme question
 *   (CSI ? 996 n) keeps a row open that two independent signs have settled; or a terminal that answers 996 n (VS Code
 *   and Cursor answer 0 for 2031 and do answer it) is graded Unsupported on the 0 alone.
 * @level l1
 * @consumer modes.color-scheme-reporting (#44175 row 3, @cpo/term 895a76bf, @cto 301a89be), through decrpmModeProbe's
 *   answer-0 branch and the one recorder's fenced-silence rule.
 * @testonly none: the terminal is a stand-in with the two answers this branch reads (DECRPM and the 996 question).
 */
import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { withDecidingCalls } from "./deciding-calls.ts"
import { decrpmModeProbe, decrpmReplyPattern, isFencedSilence, recordExecutedProbe } from "./helpers.ts"
import type { Observation, ProbeAssertion, ProbeCallbackResult, SilenceDeclaration, TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const ID = "modes.color-scheme-reporting"
const DA1 = "\x1b[?62;22c"
const attempt = { scope: "probe", startedAt: "2026-12-24T09:30:00.000Z" } as const

const decrpm = (ps: 0 | 1 | 2 | 3 | 4) => decrpmReplyPattern(2031).exec(`\x1b[?2031;${String(ps)}$y`)
/** DA1 answered, the 996 question silent through its window: the measured silence. */
const silent: TerminalQueryOutcome = { match: null, reason: "sentinel", raw: DA1, rawBase64: "", sentinel: { atMs: 3, graceMs: 250 } }
const answered = (ps: 1 | 2): TerminalQueryOutcome => ({ match: [`\x1b[?997;${String(ps)}n`], reason: "reply", raw: `\x1b[?997;${String(ps)}n`, rawBase64: "" })
/** Bytes came back and the pattern could not read them: an answer we failed to read, not silence. */
const unread: TerminalQueryOutcome = { match: null, reason: "timeout", raw: "\x1b[?997", rawBase64: "" }

/** The terminal as this branch reads it: a queue of DECRPM answers, then what the 996 question got. */
function source(replies: (string[] | null)[], scheme: TerminalQueryOutcome): TermProbeSource {
  if (replies.length === 0) throw new Error("test built a source with no DECRPM answer")
  return {
    kind: "live",
    rows: 24,
    cols: 80,
    write: () => {},
    queryWithSentinel: async (sequence: string) => {
      if (sequence !== "\x1b[?2031$p") throw new Error(`unexpected question ${JSON.stringify(sequence)}`)
      const next = replies.shift()
      if (next === undefined) throw new Error("the probe asked for the mode more often than the test allows")
      return next
    },
    queryWithSentinelOutcome: async (sequence: string) => {
      if (sequence !== "\x1b[?996n") throw new Error(`unexpected question ${JSON.stringify(sequence)}`)
      return scheme
    },
  } as unknown as TermProbeSource
}

const run = async (replies: (string[] | null)[], scheme: TerminalQueryOutcome): Promise<ProbeCallbackResult> => {
  const term = decrpmModeProbe(ID, 2031, null, true).term
  if (term === undefined) throw new Error("the color scheme probe has no terminal arm")
  return term(source(replies, scheme))
}

/** What a collector hands the recorder, with the row's own declaration read from the catalogue. */
function record(result: ProbeCallbackResult, silence?: SilenceDeclaration) {
  if (result.observation === undefined) throw new Error("the probe returned no observation")
  const observation: Observation = { featureId: ID, ...result.observation, rawReplyRef: ID }
  const assertions: ProbeAssertion[] = (result.assertions ?? []).map((assertion) => ({ featureId: ID, ...assertion, rawReplyRef: ID }))
  return recordExecutedProbe({ featureId: ID, attempt, observation, assertions, rawReplyRef: ID, silence })
}

/** The one status a collector's reader hands on for a callback result: a coverage record, or the recorder's grade. */
function statusOf(result: ProbeCallbackResult): string {
  if (result.notTested !== undefined) return "probe-todo"
  if (result.observation === undefined) throw new Error("the probe returned neither an observation nor a coverage record")
  if (isFencedSilence(result.observation)) return record(result, declared()).status
  return result.observation.outcome === "unsupported" ? record(result, declared()).status : "probe-todo"
}

const declared = (): SilenceDeclaration | undefined =>
  (JSON.parse(readFileSync(new URL("../../../content/features.json", import.meta.url), "utf8")) as Record<string, { silence?: SilenceDeclaration }>)[ID]?.silence

test("the row declares no silence rule, so a measured silence here is Unsupported, as the design says", () => {
  expect(declared()).toBeUndefined()
})

test("answer 0, then CSI ? 996 n silent with the device attributes answered: Unsupported", async () => {
  const result = await run([decrpm(0)], silent)
  expect(isFencedSilence(result.observation), "the silence is marked, and decides nothing by itself").toBe(true)
  expect(result.note).toContain("Doesn't know mode 2031 (Ps 0) and doesn't answer the color scheme question (CSI ? 996 n)")
  expect(JSON.parse(result.response ?? "{}"), "both answers are kept in the reading").toMatchObject({ snapshot: 0 })
  const recorded = record(result, declared())
  expect(recorded.status, "the recorder grades the marked silence by the row's rule").toBe("unsupported")
  expect(recorded.reason).toContain("Doesn't know mode 2031")
})

test("that No rests on both answers, so its check names neither question as the one that decided", async () => {
  // This stand-in for the call log places every reading it is handed: a field here means one was handed over.
  const kept = withDecidingCalls(await run([decrpm(0)], silent), () => ({ sent: 1, read: 1 }))
  expect(kept.assertions?.map(({ kind }) => kind)).toEqual(["negative"])
  expect(kept.assertions?.[0]).not.toHaveProperty("decidingCalls")
})

test("answer 0, then CSI ? 996 n answered with 1 or 2: no result, and the note says it answers the scheme question", async () => {
  for (const scheme of [answered(1), answered(2)] as const) {
    const result = await run([decrpm(0)], scheme)
    expect(result.response, "no verdict comes out of this branch").not.toHaveProperty("observation")
    expect(result.note).toBe("Answers the color scheme question, but says it doesn't know mode 2031; no theme switch was watched")
    expect(result.notTested, "a coverage record, never a fifth outcome").toMatchObject({ reason: "no-semantic-observable" })
  }
})

test("answer 0, then bytes the pattern could not read: no result, never a silence", async () => {
  const result = await run([decrpm(0)], unread)
  expect(isFencedSilence(result.observation)).toBe(false)
  expect(result.note).toBe("No usable answer to the color scheme question after mode 2031 came back not recognized")
  expect(result.notTested).toMatchObject({ reason: "no-semantic-observable" })
})

test("answer 0 with bytes beside the device attributes answer: no result, because the terminal said something", async () => {
  // The three captures @dev/25 measured against `reason === "sentinel"` (verdict-row3.txt): an unreadable answer, a
  // cut-off frame, and a late answer 0 that arrived after the sentinel. All three are bytes, never a clean silence.
  const shapes = [
    ["an unreadable 997 answer before it", `\x1b[?997;3n${DA1}`],
    ["a cut-off 997 frame before it", `\x1b[?997;${DA1}`],
    ["answer 0 after it", `${DA1}\x1b[?997;0n`],
  ] as const
  for (const [why, raw] of shapes) {
    const scheme: TerminalQueryOutcome = { match: null, reason: "sentinel", raw, rawBase64: "", sentinel: { atMs: 3, graceMs: 250 } }
    const result = await run([decrpm(0)], scheme)
    expect(isFencedSilence(result.observation), `${why}: a marked silence would grade the row Unsupported`).toBe(false)
    expect(result.note, why).toBe("No usable answer to the color scheme question after mode 2031 came back not recognized")
    expect(statusOf(result), why).toBe("probe-todo")
  }
})

test("the branch is the answer 0 only: a reset mode that reads 1 after DECSET keeps today's open reading", async () => {
  const result = await run([decrpm(2), decrpm(1)], silent)
  expect(result.note, "the 996 question was never asked on this path").toContain("An unsolicited scheme-change report")
  expect(result.notTested).toMatchObject({ reason: "no-semantic-observable" })
})

test("answer 4 alone is no result: nothing watched a theme switch (#45888)", async () => {
  const result = await run([decrpm(4)], silent)
  expect(result.note).toContain("The terminal says mode 2031 is always off, and nothing tried it")
  expect(result.observation).toBeUndefined()
})

test.each([
  ["0 then silence", [0], silent, "unsupported"],
  ["0 then 996 answered 1", [0], answered(1), "probe-todo"],
  ["0 then 996 answered 2", [0], answered(2), "probe-todo"],
  ["0 then unread bytes", [0], unread, "probe-todo"],
  ["0 then bytes beside the sentinel", [0], { match: null, reason: "sentinel", raw: `${DA1}\x1b[?997;3n`, rawBase64: "", sentinel: { atMs: 3, graceMs: 250 } }, "probe-todo"],
  ["2 then 1 after DECSET", [2, 1], silent, "probe-todo"],
  ["4", [4], silent, "probe-todo"],
] as const)("one status per kind of evidence: %s", async (_name, reply, scheme, status) => {
  const result = await run(reply.map((ps) => decrpm(ps)), scheme)
  expect(statusOf(result)).toBe(status)
})
