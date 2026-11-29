/**
 * @failure Screen keeps every underline-colour row To do because its colour capture cannot separate Screen from the
 *          outer kitty, although Screen's outer record shows it never forwards SGR 58 or 59 (#33630, run 0eede3773e7c).
 * @level   l1 — the probe arm and the collector's outer reader over a temporary daemon log; no terminal is started.
 * @consumer unified.ts's outer-command branch, through muxOuterRowGrade; @cto 04909b3f.
 * @testonly none.
 */
import { afterEach, expect, test, vi } from "vitest"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, withCallLog } from "viprobe"
import {
  MUX_OUTER_UNDERLINE_COLOUR_ROWS,
  isDeclaredUntestable,
  muxOuterRowGrade,
  sgrProbes,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

const CONTROL = /^\u001b\]2;(tdv-title-[0-9a-f]{24})\u001b\\$/
const randomUUID = () => globalThis.crypto.randomUUID()
const IDS = Object.keys(MUX_OUTER_UNDERLINE_COLOUR_ROWS).map((id) => [id] as const)

/** The redraw shapes Screen 5.0.3 left in the outer kitty 0.51.1 record of run 0eede3773e7c (no 58 or 59 line). */
const SCREEN_REDRAW = [
  "screen_cursor_position 1 1",
  "select_graphic_rendition 0",
  "select_graphic_rendition 4",
  "draw AaBb 0123456789 - terminal text",
  "select_graphic_rendition 24",
  "screen_linefeed",
  "",
].join("\n")

function definition(id: string) {
  const found = sgrProbes.find((probe) => probe.id === id)
  if (!found) throw new Error(`no sgr probe ${id}`)
  return found
}

async function arm(id: string, mux: "tmux" | "screen" | undefined) {
  const writes: string[] = []
  const source = { kind: "live", cols: 80, rows: 24, mux, write: (text: string) => void writes.push(text), randomUUID }
  const log = createCallLog()
  const session = withCallLog(source as unknown as TermProbeSource, { mode: "record", log })
  const term = definition(id).term as (ctx: TermProbeSource) => Promise<{ criterionBranch?: string }>
  const result = await term(session.context)
  session.finish()
  return { writes, result, callLog: JSON.stringify(log) }
}

const controlLine = (writes: string[]): string => {
  const nonces = writes.flatMap((text) => CONTROL.exec(text)?.[1] ?? [])
  if (nonces.length !== 1) throw new Error(`arm wrote ${nonces.length} forwarding controls; one is required`)
  return `set_title ${nonces[0]}`
}

async function read(id: string, record: (writes: string[]) => string) {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-underline-colour-"))
  const artifacts = join(directory, "artifacts")
  mkdirSync(artifacts)
  try {
    writeFileSync(join(directory, "daemon.log"), "")
    const runId = "c".repeat(32)
    vi.stubEnv("TERMINFO_RUN_ID", runId)
    vi.stubEnv("TERMINFO_MUX_KIND", "screen")
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
    const reader = beginMuxSgrCommandRead({
      featureId: id,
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
    if (reader.status !== "ready") return reader
    const armed = await arm(id, "screen")
    appendFileSync(join(directory, "daemon.log"), record(armed.writes))
    return await reader.read(armed.callLog)
  } finally {
    rmSync(directory, { recursive: true })
  }
}

test.each(IDS)(
  "%s: on Screen the arm sends the row's target, then the title control, and names its branch",
  async (id) => {
    const row = MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!
    const { writes, result } = await arm(id, "screen")
    expect(writes).toEqual([row.write, expect.stringMatching(CONTROL)])
    expect(result.criterionBranch).toBe(row.branch)
    expect(definition(id).outerCommands?.branch).toBe(row.branch)
  },
)

test.each(IDS)("%s: tmux and a direct terminal keep the row's own colour capture", async (id) => {
  const row = MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!
  for (const mux of ["tmux", undefined] as const) {
    // The row's own callback needs a capture surface this fake source lacks, so it fails in its own way; what matters
    // is that it ran, never the arm.
    const outcome = await arm(id, mux).then(
      ({ writes, result }) => ({ writes, branch: result.criterionBranch }),
      () => ({ writes: [] as string[], branch: undefined }),
    )
    expect(outcome.branch).not.toBe(row.branch)
    expect(outcome.writes.some((text) => CONTROL.test(text))).toBe(false)
  }
})

test.each(IDS)(
  "%s: Screen's record with the control and no 58/59 line reads not forwarded (Unsupported)",
  async (id) => {
    const result = await read(id, (writes) => `${SCREEN_REDRAW}${controlLine(writes)}\n`)
    expect(result).toMatchObject({ status: "measured", targetSent: false })
    const graded = muxOuterRowGrade(MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!)(result)
    expect(graded.pass).toBe(false)
    expect(JSON.stringify(graded)).toMatch(/did not forward/)
  },
  20_000,
)

test.each(IDS)(
  "%s: the row's own SGR line before the control reads forwarded, which stays To do",
  async (id) => {
    const line =
      id === "sgr.underline-color-reset" ? "select_graphic_rendition 59" : "select_graphic_rendition 58:2:0:255:0:128"
    const result = await read(id, (writes) => `${SCREEN_REDRAW}${line}\n${controlLine(writes)}\n`)
    expect(result).toMatchObject({ status: "measured", targetSent: true })
    const graded = muxOuterRowGrade(MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!)(result)
    expect(graded.tests?.[0]?.status).toBe("probe-todo")
  },
  20_000,
)

test.each(IDS)(
  "%s: a record with no control is a named invalid, never untestable (Screen forwards titles)",
  async (id) => {
    const result = await read(id, () => SCREEN_REDRAW)
    expect(result).toMatchObject({ status: "unavailable", titlesForwarded: true })
    const graded = muxOuterRowGrade(MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!)(result)
    expect(isDeclaredUntestable(graded)).toBe(false)
    expect(graded.tests?.[0]?.status).toBe("probe-invalid")
  },
  20_000,
)

test("an indexed colour 58 inside a 38 group is not an underline-colour line", async () => {
  const result = await read(
    "sgr.underline-color-indexed",
    (writes) => `select_graphic_rendition 38:5:58\n${controlLine(writes)}\n`,
  )
  expect(result).toMatchObject({ status: "measured", targetSent: false })
}, 20_000)
