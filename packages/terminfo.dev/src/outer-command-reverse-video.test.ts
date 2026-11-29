/**
 * @failure Screen's reverse video stays To do because its pixels cannot say whether Screen or the outer kitty dropped
 *          DEC mode 5; the outer record of run 0eede3773e7c had mode-5 lines but no control tying any to the row.
 * @level   l1 — the collector's outer reader over a temporary daemon log, then the row's grade with its own pixels.
 * @consumer unified.ts's outer-command branch (grade receives the arm's result); @cto 7cacdfb5, @cpo/term 2bbd1a0c.
 * @testonly none.
 */
import { afterEach, expect, test, vi } from "vitest"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, withCallLog } from "viprobe"
import {
  MUX_OUTER_REVERSE_VIDEO_ROW,
  finalizeVisualResult,
  isDeclaredUntestable,
  modesProbes,
  muxReverseVideoGrade,
  muxTitleControlWrite,
  type ProbeCallbackResult,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

const A = "a".repeat(24)
const B = "b".repeat(24)
const SEED = `\x1b[?5l\x1b[0m\x1b[2J\x1b[H${" ".repeat(8)}`

/** The arm's writes in order: the DECRPM set and reset, the seed, the target, then the expected frame with A, ?5l, B. */
function callLog(): string {
  const log = createCallLog()
  const source = { kind: "live", cols: 80, rows: 24, mux: "screen", write: () => {} }
  const session = withCallLog(source as unknown as TermProbeSource, { mode: "record", log })
  for (const text of [
    "\x1b[?5h",
    "\x1b[?5l",
    SEED,
    `${SEED}\x1b[?5h`,
    `${muxTitleControlWrite(A)}\x1b[?5l${muxTitleControlWrite(B)}\x1b[?5l\x1b[0m\x1b[2J\x1b[H\x1b[7m${" ".repeat(8)}\x1b[0m`,
  ]) {
    session.context.write(text)
  }
  session.finish()
  return JSON.stringify(log)
}

const pixels = (outcome: "supported" | "unsupported"): ProbeCallbackResult => ({
  pass: outcome === "supported",
  observation: { outcome, assertionType: "screenshot" },
})

async function grade(record: string, outcome: "supported" | "unsupported" = "supported") {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-reverse-video-"))
  const artifacts = join(directory, "artifacts")
  mkdirSync(artifacts)
  try {
    writeFileSync(join(directory, "daemon.log"), "")
    const runId = "d".repeat(32)
    vi.stubEnv("TERMINFO_RUN_ID", runId)
    vi.stubEnv("TERMINFO_MUX_KIND", "screen")
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
    const reader = beginMuxSgrCommandRead({
      featureId: "modes.reverse-video",
      subject: {
        kind: "mux",
        id: "screen",
        version: "5.0.3",
        os: "linux",
        outerTerminal: "kitty",
        config: "/out/mux-empty.conf",
      },
      proof: {
        platform: "linux",
        mux: "screen",
        launchRunId: runId,
        collector: { pid: process.pid, startTicks: "1", ttyRdev: 1 },
      },
    })
    if (reader.status !== "ready") throw new Error(`reader not ready: ${JSON.stringify(reader)}`)
    appendFileSync(join(directory, "daemon.log"), record)
    const read = await reader.read(callLog())
    return { read, graded: muxReverseVideoGrade(read, pixels(outcome)) }
  } finally {
    rmSync(directory, { recursive: true })
  }
}

const lines = (...rows: string[]) => `${rows.join("\n")}\n`
const ctlA = `set_title ${A}`
const ctlB = `set_title ${B}`
const reason = (graded: ProbeCallbackResult) => JSON.stringify(graded)

test("a held mode 5 at control A with a reset before B reads Supported, passed to the outer terminal", async () => {
  const { graded } = await grade(
    lines("screen_set_mode 5 1", "screen_reset_mode 5 1", "screen_set_mode 5 1", ctlA, "screen_reset_mode 5 1", ctlB),
  )
  expect(graded.pass).toBe(true)
  expect(graded.criterionBranch).toBe(MUX_OUTER_REVERSE_VIDEO_ROW.branch)
  expect(reason(graded)).toMatch(/Supported: reverse video passed to the outer terminal; /)
}, 20_000)

test("a reversed redraw of the blank cells with an unreversed redraw before B reads Supported, Screen redraws", async () => {
  const { graded } = await grade(
    lines("select_graphic_rendition 7", "draw         ", ctlA, "select_graphic_rendition 0", "draw         ", ctlB),
  )
  expect(graded.pass).toBe(true)
  expect(reason(graded)).toMatch(/Supported: reverse video Screen redraws the screen reversed; /)
}, 20_000)

test("both routes before A are both named (@cto 7cacdfb5 rule 1)", async () => {
  const { graded } = await grade(
    lines("screen_set_mode 5 1", "select_graphic_rendition 7", "draw         ", ctlA, "screen_reset_mode 5 1", ctlB),
  )
  expect(graded.pass).toBe(true)
  expect(reason(graded)).toMatch(/passed to the outer terminal and Screen redraws the screen reversed/)
}, 20_000)

test("a flash pair before A is not a held mode: unchanged pixels read Unsupported, naming neither route", async () => {
  const { graded } = await grade(lines("screen_set_mode 5 1", "screen_reset_mode 5 1", ctlA, ctlB), "unsupported")
  expect(graded.pass).toBe(false)
  expect(graded.observation?.outcome).toBe("unsupported")
  expect(reason(graded)).toMatch(/neither passed ESC\[\?5h to the outer terminal nor redrew the screen reversed/)
}, 20_000)

test("drawn cells reversed and blank cells not reads Unsupported, naming 'Screen reverses drawn cells only'", async () => {
  const { graded } = await grade(
    lines("select_graphic_rendition 7", "draw AaBb", "select_graphic_rendition 27", ctlA, ctlB),
    "unsupported",
  )
  expect(graded.observation?.outcome).toBe("unsupported")
  expect(reason(graded)).toMatch(/Screen reverses drawn cells only/)
}, 20_000)

test("a route without the restore reads Unsupported, naming the route", async () => {
  const { graded } = await grade(lines("screen_set_mode 5 1", ctlA, ctlB))
  expect(graded.observation?.outcome).toBe("unsupported")
  expect(reason(graded)).toMatch(/passed to the outer terminal, but ESC\[\?5l did not restore/)
}, 20_000)

// @cto 7cacdfb5 rule 2, the required disagreement fixture: run 0eede3773e7c's pixels did not change. A record reading a
// held ESC[?5h at kitty beside those pixels is a named invalid, never Supported; so is the reverse case.
test("record-pixel disagreement: a held mode beside unchanged pixels is a named invalid", async () => {
  const { graded } = await grade(lines("screen_set_mode 5 1", ctlA, "screen_reset_mode 5 1", ctlB), "unsupported")
  expect(graded.tests).toEqual([
    expect.objectContaining({
      status: "probe-invalid",
      reason: expect.stringMatching(
        /^Record-pixel disagreement: the outer record shows reverse video passed to the outer terminal/,
      ),
    }),
  ])
}, 20_000)

test("record-pixel disagreement: reversed pixels with neither route is a named invalid, not Unsupported", async () => {
  const { graded } = await grade(lines(ctlA, ctlB), "supported")
  expect(graded.tests).toEqual([
    expect.objectContaining({
      status: "probe-invalid",
      reason: expect.stringMatching(/^Record-pixel disagreement: the blank cells read reversed/),
    }),
  ])
}, 20_000)

test("a record with no control is a named invalid, never untestable (Screen forwards titles)", async () => {
  const { read, graded } = await grade(lines("screen_set_mode 5 1"))
  expect(read).toMatchObject({ status: "unavailable", titlesForwarded: true })
  expect(isDeclaredUntestable(graded)).toBe(false)
  expect(graded.tests?.[0]?.status).toBe("probe-invalid")
}, 20_000)

test("control A without control B is a named invalid", async () => {
  const { graded } = await grade(lines("screen_set_mode 5 1", ctlA))
  expect(graded.tests?.[0]).toMatchObject({
    status: "probe-invalid",
    reason: expect.stringMatching(/not the restore control B/),
  })
}, 20_000)

test("the reverse-video definition reads the outer record only for its Screen branch, and the finalizer keeps it", async () => {
  const definition = modesProbes.find((probe) => probe.id === "modes.reverse-video")
  expect(definition?.outerCommands?.branch).toBe(MUX_OUTER_REVERSE_VIDEO_ROW.branch)
  const frame = { role: "target" as const, ref: "own.png", capturedAt: 1, label: "own" }
  const decided = {
    featureId: "modes.reverse-video",
    status: "unsupported" as const,
    criterionBranch: MUX_OUTER_REVERSE_VIDEO_ROW.branch,
    assertionType: "screenshot" as const,
    screenshotRef: frame.ref,
    attempt: { scope: "probe" as const, startedAt: "2026-11-29T12:00:00.000Z" },
    reason: "Unsupported: Screen neither passed ESC[?5h to the outer terminal nor redrew the screen reversed",
    tests: [{ id: "parser", status: "unsupported" as const, attempt: { scope: "probe" as const }, assertionRefs: [0] }],
  }
  expect(finalizeVisualResult(decided as never, { kind: "mux", outerTerminal: "kitty" }, [frame]).status).toBe(
    "unsupported",
  )
  // tmux's pixel branch keeps today's demotion to the outer-reader To do.
  const tmux = { ...decided, criterionBranch: "reverse-video-pixels" }
  expect(finalizeVisualResult(tmux as never, { kind: "mux", outerTerminal: "kitty" }, [frame]).status).toBe(
    "probe-todo",
  )
})
