/**
 * @failure erase.screen.scrollback read its answer off a mouse wheel on every program that had pictures and keys, so
 *   a WezTerm or cmux on a hosted Mac left a working line count for a wheel that was refused, and a Yes from the
 *   wheel had no check that the wheel still worked (package-t.md row 10, #44175).
 * @level l1
 * @consumer erase.screen.scrollback app arm
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { eraseProbes } from "./erase.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const ROWS = 24

/**
 * An owned program session the test drives: the history count answers the readings given, in order. A complete mouse
 * input is present unless the test says the clicks refuse, and every click and picture is counted, because this row
 * must send no click and take no picture at all.
 */
function terminal(
  readings: readonly number[],
  options: { readonly clicksRefuse?: boolean; readonly reset?: boolean; readonly resetFails?: boolean; readonly cursorSilent?: boolean; readonly screen?: number } = {},
) {
  const digest = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`
  const written: string[] = [], clicks: number[] = [], captures: string[] = []
  let taken = 0
  // Screen 5.0.3 keeps a fixed buffer and moves a cleared page into its history, and a reset terminal counts one
  // line beside what is written past the screen (measured by @dev/25 at :55). So the count a Screen session answers
  // is a function of the bytes this run writes and of the one order it resets in, not a number the test hands over.
  let history = options.screen ?? 0
  let resetSince = false
  const screenModel = options.screen !== undefined
  const lineCount = (bytes: string) => bytes.split("\r\n").length - 1
  const next = () => {
    const count = readings[taken]
    if (count === undefined) throw new Error("the run asked for more history readings than the test gave")
    taken += 1
    return count
  }
  const source = {
    rows: ROWS,
    cols: 80,
    mux: "tmux",
    now: () => Date.now(),
    write: (bytes: string) => {
      written.push(bytes)
      if (!screenModel) return
      if (bytes.includes("\x1b[3J")) history = 0
      if (bytes.includes("\x1b[2J")) history += ROWS
      const lines = lineCount(bytes)
      if (lines > 0) {
        history += Math.max(0, lines - ROWS) + (resetSince ? 1 : 0)
        resetSince = false
      }
    },
    getScrollback: async () => {
      const lines = screenModel ? history : next()
      return { totalLines: ROWS + lines, screenLines: ROWS }
    },
    ...(options.reset === true && {
      resetScrollback: async () => {
        if (options.resetFails === true) throw new Error("screen 0 exited 2")
        if (screenModel) {
          history = 0
          resetSince = true
        }
        return { status: "reset", capacity: 100 }
      },
    }),
    queryCursorPosition: async () => (options.cursorSilent === true ? null : { row: 2, col: 3 }),
    input: { injectClick: async (button: number) => { clicks.push(button); if (options.clicksRefuse === true) throw new Error("the click was refused") } },
    readInput: async (pattern: RegExp) => pattern.exec("a"),
    capture: async ({ label }: CaptureRequest): Promise<ObservationFrame> => {
      captures.push(label)
      const seen = digest(label)
      return { role: "control", label, capturedAt: ++taken, ref: digest(`${taken}`), regionDigest: seen, pixelsDigest: seen,
        regionRectangle: { x: 0, y: 0, width: 80, height: 24 } }
    },
  } as unknown as TermProbeSource
  return { source, written, clicks, captures }
}

const run = (source: TermProbeSource) => eraseProbes.find((probe) => probe.id === "erase.screen.scrollback")!.term!(source)

test("the line count answers 31, 0, 29 with a complete mouse input present: supported, no click sent, no picture taken", async () => {
  const { source, clicks, captures, written } = terminal([31, 0, 29])
  const result = await run(source)
  expect(result.pass, "the reader saw history and ED3 removed it").toBe(true)
  expect(result.observation?.outcome).toBe("supported")
  expect(clicks, "this row never sends a click").toEqual([])
  expect(captures, "and takes no picture").toEqual([])
  expect(written.length).toBeGreaterThan(0)
})

test("the line count answers 31, 31: unsupported, with both counts in the words", async () => {
  const { source, clicks } = terminal([31, 31])
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.observation?.note).toContain("31 -> 31")
  expect(clicks).toEqual([])
})

test("the line count answers 31, 0, 0: no result, because the reader stopped answering", async () => {
  const { source } = terminal([31, 0, 0])
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.observation?.note).toContain("0 again")
})

test("no line count and no picture reader: open, and not one byte written", async () => {
  const { source, written } = terminal([])
  delete (source as unknown as { getScrollback?: unknown }).getScrollback
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.notTested?.noObservable, "the run says what it lacks, not a silent skip").toContain("neither the program's own line count nor a scroll route")
  expect(written, "nothing is written to a run that cannot answer").toEqual([])
})

test("tmux at 1989, 0, 24: supported on the count alone, as the multiplexer's own count always did", async () => {
  const { source, clicks, captures } = terminal([1989, 0, 24])
  const result = await run(source)
  expect(result.pass).toBe(true)
  expect(result.observation?.note).toContain("1989 -> 0")
  expect(clicks).toEqual([])
  expect(captures).toEqual([])
})

test("Screen is reset first, and then 31, 31 is unsupported", async () => {
  const { source, clicks } = terminal([31, 31], { reset: true })
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(clicks).toEqual([])
})

test("Screen's own buffer: clearing the page before the reset leaves the seed's 31, not the page's 55", async () => {
  const { source, clicks } = terminal([], { reset: true, screen: 0 })
  const result = await run(source)
  expect(
    result.pass,
    "with the reset first the model reads 55 here and the run stops at 'the history reset left no known buffer'",
  ).toBe(true)
  expect(result.observation?.outcome).toBe("supported")
  expect(result.observation?.note).toContain("31 -> 0")
  expect(clicks).toEqual([])
})

test("after a reset, a buffer that reads 1000, 1000 is no result: the reset never happened", async () => {
  const { source } = terminal([1000, 1000], { reset: true })
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.observation?.note).toContain("31 was expected")
})

test("an input that refuses every click, with a line count: supported, because no click is sent", async () => {
  const { source, clicks } = terminal([31, 0, 29], { clicksRefuse: true })
  const result = await run(source)
  expect(result.pass).toBe(true)
  expect(clicks, "the mouse was never asked").toEqual([])
})

test("a reset that fails is named, never graded", async () => {
  const { source } = terminal([31, 31], { reset: true, resetFails: true })
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.observation?.note).toContain("the history reset failed: screen 0 exited 2")
})

test("a silent cursor stops a reset run before it seeds, with the fence named", async () => {
  const { source, written } = terminal([31, 31], { reset: true, cursorSilent: true })
  const result = await run(source)
  expect(result.pass).toBe(false)
  expect(result.observation?.note).toContain("no cursor-position reply to fence the history reset")
  expect(written, "the page clear is the one byte before the fence; not a seed line, and no count was read").toEqual([
    "\x1b[2J\x1b[H",
  ])
})
