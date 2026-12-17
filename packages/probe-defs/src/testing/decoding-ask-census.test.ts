/**
 * @failure A row hands a non-ASCII glyph to a run whose launch decodes bytes as ISO-8859-1, so the row grades the launch's character mode as a terminal capability instead of asking for the measured decoding.
 * @level l0
 * @consumer The terminfo probe rows that compare plainly written glyphs (@28752, #28828) and the run's decoding context they read before grading.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES, type ProbeDefinition, type TermProbeSource } from "../index.ts"

// Run every app probe with quiet and answering sources. Both 8-bit passes must reject non-ASCII
// writes, including rows that only reach a glyph after a valid cursor or width answer in UTF-8.

const GEOMETRY = { rows: 24, cols: 80 } as const

/** A byte at or above 0x80 is where a Latin-1 launch and a UTF-8 launch disagree. */
const NON_ASCII = /[^\u0000-\u007f]/u

const APP_PROBES: ProbeDefinition[] = ALL_PROBES.filter((probe) => probe.term !== null)

/**
 * One recording terminal. `answers` is the whole difference between the two passes: the quiet one
 * answers nothing, the answering one advances the cursor a column per read and reports a width of
 * 1 for an ASCII sample and 2 for anything else. Queries stay null or a timeout in BOTH, so neither
 * pass invents a terminal that answers a query.
 */
function recordingTerm(
  decoding: "utf8" | "8-bit",
  answers: boolean,
  probeId: string,
): { ctx: TermProbeSource; handed: string[] } {
  const handed: string[] = []
  const note = (text: string) => handed.push(text)
  let column = 0
  const wrapReports = [
    { row: 1, col: GEOMETRY.cols },
    { row: 2, col: 2 },
    { row: 2, col: 3 },
  ]
  const timeout = async (sequence: string) => {
    note(sequence)
    return { match: null, reason: "timeout" as const, raw: "", rawBase64: "" }
  }
  const ctx: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => globalThis.crypto.randomUUID(),
    write: note,
    async queryCursorPosition() {
      if (!answers) return null
      if (probeId === "unicode.wrap-boundary") return wrapReports.shift() ?? null
      return { row: 1, col: ++column }
    },
    measureRenderedWidth: async (text) => {
      note(text)
      return answers ? (NON_ASCII.test(text) ? 2 : 1) : { kind: "no-reply", step: "sample" }
    },
    query: async (sequence) => {
      note(sequence)
      return null
    },
    queryWithSentinel: async (sequence) => {
      note(sequence)
      return null
    },
    queryOutcome: timeout,
    queryWithSentinelOutcome: timeout,
    queryMode: async () => null,
    utf8Decoding: async () => decoding,
    // The run's locale, named, so the ambiguous-width row reaches its glyph (#38772): a UTF-8 run, as measured.
    locale: () => "en_US.UTF-8",
    cols: GEOMETRY.cols,
    rows: GEOMETRY.rows,
  }
  return { ctx, handed }
}

/** The rows that handed the terminal a non-ASCII string in one whole pass, in run order. */
async function censusPass(decoding: "utf8" | "8-bit", answers: boolean): Promise<string[]> {
  const seen: string[] = []
  for (const probe of APP_PROBES) {
    const run = recordingTerm(decoding, answers, probe.id)
    await probe.term!(run.ctx)
    if (run.handed.some((text) => NON_ASCII.test(text))) seen.push(probe.id)
  }
  return seen
}

test("no probe hands a non-ASCII glyph to a run measured 8-bit without asking its decoding first", async () => {
  expect(APP_PROBES.length).toBeGreaterThan(0)

  const quiet = await censusPass("utf8", false)
  const answering = await censusPass("utf8", true)
  const union = [...new Set([...quiet, ...answering])].sort()
  const onlyAnswering = union.filter((id) => !quiet.includes(id))

  // Non-vacuity: the census is only evidence if real probes hand real non-ASCII glyphs to the
  // terminal. Nine did through the quiet pass (measured 2026-10-13 at M1), so a smaller union means
  // the check stopped seeing rows, not that the rows stopped needing it. Both counts are quoted so
  // a row that only the answering pass reaches is visible in the failure, not folded into a total.
  const censusLine =
    `the census saw ${quiet.length} row(s) quietly and ${answering.length} answering (union ${union.length}): ${union.join(", ")}` +
    (onlyAnswering.length > 0 ? ` — only the answering pass reaches: ${onlyAnswering.join(", ")}` : "")
  // Each pass is non-vacuous on its own, so neither can quietly stop seeing rows while the other
  // carries the count.
  expect(quiet.length, censusLine).toBeGreaterThanOrEqual(7)
  expect(answering.length, censusLine).toBeGreaterThanOrEqual(8)
  expect(union.length, censusLine).toBeGreaterThanOrEqual(8)
  expect(onlyAnswering, censusLine).toContain("unicode.wrap-boundary")

  const offenders: string[] = []
  for (const probe of APP_PROBES) {
    for (const answers of [false, true]) {
      const latin1 = recordingTerm("8-bit", answers, probe.id)
      await probe.term!(latin1.ctx)
      const received = latin1.handed.filter((text) => NON_ASCII.test(text))
      // The whole claim: an 8-bit run is a named cause, never a grade, so it must receive no glyph —
      // in either pass, because a row can reach the glyph by one route and not the other.
      if (received.length > 0) {
        offenders.push(`${probe.id} (${answers ? "answering" : "quiet"} pass) handed ${JSON.stringify(received)}`)
      }
    }
  }
  expect(
    offenders,
    "these rows handed a non-ASCII glyph to a run measured 8-bit without asking its decoding first",
  ).toEqual([])
})
