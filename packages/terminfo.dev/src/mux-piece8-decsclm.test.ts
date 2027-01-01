/**
 * @failure Smooth scrolling (modes.decsclm) in tmux 3.8a, Zellij 0.46.1, and Herdr 0.9.5 (#34529, @cpo/term 4f1311bf /
 *   7422e370): equal 400-line scroll times + Kitty outer log silence decide Unsupported when the mux does not name
 *   mode 4 (tmux, Zellij) or is audited in SCROLL_MODE_READ (Herdr 0.9.5). Any missing control, missing CPR fence,
 *   unclear timing, unaudited mode-4-naming version, or forwarded `screen_set_mode 4 1` must stay open; slower = Yes.
 * @level l1
 * @consumer modes.decsclm
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"
import { TMUX_SET_TITLES_CONFIG } from "./disposable-receipt.ts"

afterEach(() => vi.unstubAllEnvs())

const RUN = "d".repeat(32)
const VERSIONS = { tmux: "3.8a", screen: "5.0.3", zellij: "0.46.1", herdr: "0.9.5" } as const
const MARKER = "\x1b[?1;2c"

type MuxId = keyof typeof VERSIONS

type Case = {
  mux: MuxId
  version?: string
  /** DECRPM Ps for mode 4 before and after setting; null = silence. */
  decrpm?: readonly [number | null, number | null]
  /** Elapsed ms per 400-line scroll: [off, on] for each of the 3 pairs. */
  pairMs?: readonly (readonly [number, number])[]
  /** Extra lines in Kitty's daemon.log before the controls. */
  log?: string[]
  /** Override control lines in daemon.log. */
  controls?: (name: string) => string[]
  /** Fail the final CPR fence right after ESC[?4h before the controls. */
  dropFinalFence?: boolean
  /** Override tmux config; defaults to set-titles for tmux. */
  config?: string
}

function defaultControls(mux: MuxId, name: string): string[] {
  if (mux === "zellij") return [`draw ${name}    `, `set_title terminfo-session | ${name}`]
  if (mux === "herdr") return [`draw ${name}`, `set_title host1: ws1 | ${name}`]
  return [`draw ${name}`, `set_title ${name}`]
}

async function runDecsclm(opts: Case) {
  const definition = ALL_PROBES.find((probe) => probe.id === "modes.decsclm")!
  const writes: string[] = []
  const decrpm = opts.decrpm ?? (opts.mux === "tmux" ? [0, 0] : opts.mux === "herdr" ? [2, 1] : [null, null])
  const pairMs = opts.pairMs ?? [
    [10, 12],
    [10, 11],
    [10, 12],
  ]
  let decrpmIndex = 0
  let clock = 0
  // scrollPace calls queryCursorPosition twice per mode (6 pairs * 2 = 12 calls), then 1 final fence call (#13).
  let cprCalls = 0
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      mux: opts.mux === "tmux" ? "tmux" : undefined,
      backendName: opts.mux,
      backendVersion: opts.version ?? VERSIONS[opts.mux],
      insideMultiplexer: true,
      outerCommandLog: true,
      cols: 80,
      rows: 24,
      now: () => clock,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: (bytes: string) => void writes.push(bytes),
      queryCursorPosition: async () => {
        cprCalls += 1
        // Even calls 2,4,6,8,10,12 are right after writing 400 lines.
        if (cprCalls <= 12 && cprCalls % 2 === 0) {
          const half = cprCalls / 2 - 1 // 0..5
          const pairIndex = Math.floor(half / 2)
          const isOn = half % 2 === 1
          clock += pairMs[pairIndex]![isOn ? 1 : 0]
        }
        if (cprCalls === 13 && opts.dropFinalFence) return null
        return { row: 1, col: 1 }
      },
      queryWithSentinel: async (_seq: string, pattern: RegExp) => {
        const ps = decrpm[decrpmIndex++] ?? null
        if (ps === null) return null
        return pattern.exec(`\x1b[?4;${ps}$y`)
      },
      queryWithSentinelOutcome: async (_seq: string, pattern: RegExp) => {
        const ps = decrpm[decrpmIndex++] ?? null
        const raw = ps === null ? MARKER : `\x1b[?4;${ps}$y${MARKER}`
        const match = ps === null ? null : pattern.exec(raw)
        return {
          raw,
          rawBase64: btoa(raw),
          match: match && [...match],
          reason: match ? "reply" : "sentinel",
          sentinel: { atMs: 4, graceMs: 250 },
        }
      },
    },
    { mode: "record", log },
  )
  const directory = mkdtempSync(join(tmpdir(), "mux-piece8-decsclm-"))
  try {
    const daemon = join(directory, "daemon.log")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, "")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", opts.mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const config = opts.config ?? (opts.mux === "tmux" ? TMUX_SET_TITLES_CONFIG : "empty")
    const read = beginMuxSgrCommandRead({
      featureId: "modes.decsclm",
      subject: {
        kind: "mux",
        id: opts.mux,
        version: opts.version ?? VERSIONS[opts.mux],
        os: "linux",
        outerTerminal: "kitty",
        config,
      },
      proof: { platform: "linux", mux: opts.mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") return `unavailable: ${read.reason}`
    type Term = (ctx: unknown) => Promise<{
      criterionBranch?: string
      observation?: { outcome: string; note?: string }
      tests?: { status: string; reason?: string }[]
      note?: string
    }>
    const result = await (definition.term as Term)(recorded.context)
    recorded.finish()
    if (result.criterionBranch !== definition.outerCommands!.branch) {
      const status = result.observation?.outcome ?? result.tests?.[0]?.status ?? "open"
      return `${status}: ${result.tests?.[0]?.reason ?? result.observation?.note ?? result.note ?? ""}`
    }
    const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
    const controlLines = opts.controls ? opts.controls(name) : defaultControls(opts.mux, name)
    writeFileSync(daemon, [...(opts.log ?? []), ...controlLines, ""].join("\n"))
    const outer = await read.read(JSON.stringify(snapshotCallLog(log)))
    const graded = definition.outerCommands!.grade(outer as never, result as never)
    const status = graded.observation?.outcome ?? graded.tests?.[0]?.status ?? "open"
    return `${status}: ${graded.tests?.[0]?.reason ?? graded.observation?.note ?? graded.note ?? ""}`
  } finally {
    rmSync(directory, { recursive: true })
  }
}

const LONG = { timeout: 30_000 }

test(
  "smooth scrolling decides No in tmux 3.8a, Zellij 0.46.1 and Herdr 0.9.5 only when all controls and timing hold",
  LONG,
  async () => {
    const results = await Promise.all([
      // tmux 3.8a (Ps=0, same times, set-titles, no screen_set_mode 4 1) -> Unsupported
      runDecsclm({ mux: "tmux" }),
      // Zellij 0.46.1 (silent DECRPM, same times, controls, no screen_set_mode 4 1) -> Unsupported
      runDecsclm({ mux: "zellij" }),
      // Herdr 0.9.5 (Ps=2/1, audited in SCROLL_MODE_READ, same times, controls, no screen_set_mode 4 1) -> Unsupported
      runDecsclm({ mux: "herdr" }),
      // Slower in all 3 pairs -> Supported (Yes)
      runDecsclm({
        mux: "herdr",
        pairMs: [
          [10, 50],
          [10, 45],
          [10, 60],
        ],
      }),
      // Missing title control (e.g. tmux without set-titles) -> open
      runDecsclm({ mux: "tmux", config: "empty", controls: (n) => [`draw ${n}`] }),
      // Missing printed text -> open
      runDecsclm({ mux: "zellij", controls: (n) => [`set_title s | ${n}`] }),
      // Missing final CPR fence behind mode 4 -> open
      runDecsclm({ mux: "herdr", dropFinalFence: true }),
      // Mode 4 reached Kitty's log -> open
      runDecsclm({ mux: "tmux", log: ["screen_set_mode 4 1"] }),
      // Unclear timing (one pair slower, two same) -> open
      runDecsclm({
        mux: "zellij",
        pairMs: [
          [10, 50],
          [10, 12],
          [10, 12],
        ],
      }),
      // Mux names mode 4 on an unaudited version -> unavailable (and even if graded, stays open)
      runDecsclm({ mux: "herdr", version: "0.9.6" }),
      // Unaudited mux naming mode 4 (e.g. if Zellij ever returned Ps=2) -> open because not in SCROLL_MODE_READ
      runDecsclm({ mux: "zellij", decrpm: [2, 1] }),
      // GNU Screen 5.0.3 (silent DECRPM, same times, native title, no screen_set_mode 4 1) -> Unsupported (Piece 112)
      runDecsclm({ mux: "screen" }),
    ])
    expect(results[0]).toMatch(/^unsupported: The multiplexer neither slows scrolling with mode 4 on.*a setting asks/)
    expect(results[1]).toMatch(/^unsupported: The multiplexer neither slows scrolling with mode 4 on/)
    expect(results[2]).toMatch(/^unsupported: The multiplexer neither slows scrolling with mode 4 on.*a setting asks/)
    expect(results[3]).toMatch(/^supported: With the mode on, the text moves one line at a time/)
    expect(results[4]).toMatch(/^probe-todo: .*not the title sent with it/)
    expect(results[5]).toMatch(/^probe-todo: .*doesn't show the text/)
    expect(results[6]).toMatch(/^probe-todo: No cursor-position answer came back after mode 4/)
    expect(results[7]).toMatch(/^probe-todo: Open: the multiplexer passed mode 4 \(smooth scrolling\) on/)
    expect(results[8]).toMatch(/^probe-todo: The time for 400 lines didn't settle whether mode 4 works/)
    expect(results[9]).toMatch(/^unavailable:/)
    expect(results[10]).toMatch(/^probe-todo: The multiplexer names mode 4.*source has not been read/)
    expect(results[11]).toMatch(/^unsupported: The multiplexer neither slows scrolling with mode 4 on/)
    expect(results[11]).not.toMatch(/a setting asks/)
  },
)
