/**
 * @failure Multiplexer outer-log rows for Piece 8 (#34529): Zellij reverse video, Screen & Zellij OSC 12 and OSC 720,
 *   and Herdr OSC 633;E. Every No must turn into open (never unsupported) whenever a required control, answer fence, or
 *   version qualification is missing, or when Kitty's log shows the target reached it.
 * @level l1
 * @consumer modes.reverse-video, extensions.osc12-cursor-color, extensions.osc720-scroll-up, extensions.osc633-e
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => vi.unstubAllEnvs())

const RUN = "f".repeat(32)
const VERSIONS = { screen: "5.0.3", zellij: "0.46.1", herdr: "0.9.5" } as const
const MARKER = "\x1b[?1;2c"

type MuxId = keyof typeof VERSIONS

type Case = {
  mux: MuxId
  version?: string
  /** Extra lines written to Kitty's daemon.log before the controls. */
  log?: string[]
  /** Override the control lines written to daemon.log; defaults to printed text + mux-formatted title. */
  controls?: (name: string) => string[]
  /** Answer to queryCursorPosition; defaults to row 1 col 1. Set null to simulate missing CPR fence. */
  cpr?: { row: number; col: number } | null
  /** Answer to queryWithSentinelOutcome; undefined = fenced silence ("sentinel"), "timeout" = no sentinel. */
  sentinel?: "sentinel" | "timeout"
  /** Simulated pixel outcome for reverse-video (passed directly into muxReverseVideoGrade). */
  reverseVideoOutcome?: "supported" | "unsupported"
  /** Custom title lines for reverse-video's two title controls A and B. */
  reverseVideoControls?: (a: string, b: string) => string[]
}

function defaultControls(mux: MuxId, name: string): string[] {
  if (mux === "zellij") return [`draw ${name}    `, `set_title terminfo-session | ${name}`]
  if (mux === "herdr") return [`draw ${name}`, `set_title host1: ws1 | ${name}`]
  return [`draw ${name}`, `set_title ${name}`]
}

async function runOuterRow(featureId: string, opts: Case) {
  const definition = ALL_PROBES.find((probe) => probe.id === featureId)!
  const writes: string[] = []
  let uuidCounter = 0
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      mux: opts.mux === "screen" ? "screen" : undefined,
      backendName: opts.mux,
      backendVersion: opts.version ?? VERSIONS[opts.mux],
      insideMultiplexer: true,
      outerCommandLog: true,
      cols: 80,
      rows: 24,
      randomUUID: () => {
        uuidCounter += 1
        return `${String(uuidCounter).padStart(8, "0")}-89ab-cdef-0123-456789abcdef`
      },
      write: (bytes: string) => void writes.push(bytes),
      queryCursorPosition: async () => (opts.cpr === undefined ? { row: 1, col: 1 } : opts.cpr),
      queryWithSentinel: async () => null,
      queryWithSentinelOutcome: async () => {
        const reason = opts.sentinel ?? "sentinel"
        const raw = reason === "sentinel" ? MARKER : ""
        return {
          raw,
          rawBase64: btoa(raw),
          match: null,
          reason,
          ...(reason === "sentinel" && { sentinel: { atMs: 4, graceMs: 250 } }),
        }
      },
    },
    { mode: "record", log },
  )
  const directory = mkdtempSync(join(tmpdir(), "mux-piece8-"))
  try {
    const daemon = join(directory, "daemon.log")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, "")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", opts.mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId,
      subject: {
        kind: "mux",
        id: opts.mux,
        version: opts.version ?? VERSIONS[opts.mux],
        os: "linux",
        outerTerminal: "kitty",
        config: "empty",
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

async function runReverseVideoZellij(opts: {
  lines: (a: string, b: string) => string[]
  pixels?: "supported" | "unsupported"
  version?: string
}) {
  const definition = ALL_PROBES.find((probe) => probe.id === "modes.reverse-video")!
  const log = createCallLog()
  const a = "0000000189abcdef01234567"
  const b = "0000000289abcdef01234567"
  const recorded = withCallLog(
    {
      write: (_bytes: string) => {},
    },
    { mode: "record", log },
  )
  recorded.context.write("\x1b[?5h")
  recorded.context.write(`\x1b]2;tdv-title-${a}\x1b\\\x1b[?5l\x1b]2;tdv-title-${b}\x1b\\`)
  recorded.finish()
  const directory = mkdtempSync(join(tmpdir(), "mux-piece8-rv-"))
  try {
    const daemon = join(directory, "daemon.log")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, "")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", "zellij")
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId: "modes.reverse-video",
      subject: {
        kind: "mux",
        id: "zellij",
        version: opts.version ?? "0.46.1",
        os: "linux",
        outerTerminal: "kitty",
        config: "empty",
      },
      proof: { platform: "linux", mux: "zellij", launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") return `unavailable: ${read.reason}`
    writeFileSync(daemon, [...opts.lines(`tdv-title-${a}`, `tdv-title-${b}`), ""].join("\n"))
    const outer = await read.read(JSON.stringify(snapshotCallLog(log)))
    const callback = {
      pass: opts.pixels === "supported",
      criterionBranch: definition.outerCommands!.branch,
      observation: { outcome: opts.pixels ?? "unsupported", assertionType: "screenshot" as const },
    }
    const graded = definition.outerCommands!.grade(outer as never, callback as never)
    const status = graded.observation?.outcome ?? graded.tests?.[0]?.status ?? "open"
    return `${status}: ${graded.tests?.[0]?.reason ?? graded.observation?.note ?? graded.note ?? ""}`
  } finally {
    rmSync(directory, { recursive: true })
  }
}

const LONG = { timeout: 30_000 }

test(
  "Zellij reverse-video reads prefixed title controls A and B; missing control or held mode never gives a No",
  LONG,
  async () => {
    const results = await Promise.all([
      // Both Zellij-prefixed controls present, neither held mode 5 nor blank SGR 7 -> Unsupported
      runReverseVideoZellij({
        lines: (a, b) => [`set_title zellij-sess | ${a}`, `set_title zellij-sess | ${b}`],
      }),
      // Missing control A -> invalid (open), never Unsupported
      runReverseVideoZellij({
        lines: (_a, b) => [`set_title zellij-sess | ${b}`],
      }),
      // Missing control B -> invalid (open), never Unsupported
      runReverseVideoZellij({
        lines: (a) => [`set_title zellij-sess | ${a}`],
      }),
      // Mode 5 held before A while pixels say unchanged -> record-pixel disagreement (invalid), never Unsupported
      runReverseVideoZellij({
        lines: (a, b) => [
          "screen_set_mode 5 1",
          `set_title zellij-sess | ${a}`,
          "screen_reset_mode 5 1",
          `set_title zellij-sess | ${b}`,
        ],
      }),
      // Unaudiited Zellij version -> reader unavailable
      runReverseVideoZellij({
        version: "0.47.0",
        lines: (a, b) => [`set_title zellij-sess | ${a}`, `set_title zellij-sess | ${b}`],
      }),
    ])
    expect(results[0]).toMatch(/^unsupported: Unsupported: the multiplexer neither passed ESC\[\?5h/)
    expect(results[1]).toMatch(/^probe-invalid: .*no forwarding control line/)
    expect(results[2]).toMatch(/^probe-invalid: .*not the restore control B/)
    expect(results[3]).toMatch(/^probe-invalid: Record-pixel disagreement/)
    expect(results[4]).toMatch(/^unavailable:/)
  },
)

test(
  "OSC 12 in Screen and Zellij: No with controls and silence, open if any control or OSC 12 line fails",
  LONG,
  async () => {
    const results = await Promise.all([
      runOuterRow("extensions.osc12-cursor-color", { mux: "screen" }),
      runOuterRow("extensions.osc12-cursor-color", { mux: "zellij" }),
      // Missing title control -> open
      runOuterRow("extensions.osc12-cursor-color", { mux: "screen", controls: (n) => [`draw ${n}`] }),
      // Missing printed text -> open
      runOuterRow("extensions.osc12-cursor-color", { mux: "zellij", controls: (n) => [`set_title s | ${n}`] }),
      // OSC 12 query reached Kitty -> open (never Yes from log alone)
      runOuterRow("extensions.osc12-cursor-color", { mux: "screen", log: ["set_dynamic_color 12 ?"] }),
      // OSC 12 set reached Kitty -> open
      runOuterRow("extensions.osc12-cursor-color", { mux: "zellij", log: ["set_dynamic_color 12 rgb:12/34/56"] }),
      // Missing DA1 sentinel behind query -> open (never Unsupported)
      runOuterRow("extensions.osc12-cursor-color", { mux: "screen", sentinel: "timeout" }),
      // Unaudited version -> unavailable
      runOuterRow("extensions.osc12-cursor-color", { mux: "screen", version: "5.0.4" }),
    ])
    expect(results[0]).toMatch(/^unsupported: The multiplexer neither answers OSC 12 nor passes it on/)
    expect(results[1]).toMatch(/^unsupported: The multiplexer neither answers OSC 12 nor passes it on/)
    expect(results[2]).toMatch(/^probe-todo: .*not the title sent with it/)
    expect(results[3]).toMatch(/^probe-todo: .*doesn't show the text/)
    expect(results[4]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 12 on/)
    expect(results[5]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 12 on/)
    expect(results[6]).not.toMatch(/^(?:supported|unsupported):/)
    expect(results[7]).toMatch(/^unavailable:/)
  },
)

test(
  "OSC 720 in Screen and Zellij: No with CPR fence + controls, open without fence or control or if forwarded",
  LONG,
  async () => {
    const results = await Promise.all([
      runOuterRow("extensions.osc720-scroll-up", { mux: "screen" }),
      runOuterRow("extensions.osc720-scroll-up", { mux: "zellij" }),
      // Missing CPR fence behind OSC 720 -> open
      runOuterRow("extensions.osc720-scroll-up", { mux: "screen", cpr: null }),
      // Missing title control -> open
      runOuterRow("extensions.osc720-scroll-up", { mux: "zellij", controls: (n) => [`draw ${n}`] }),
      // Missing printed text -> open
      runOuterRow("extensions.osc720-scroll-up", { mux: "screen", controls: (n) => [`set_title ${n}`] }),
      // OSC 720 reached Kitty -> open
      runOuterRow("extensions.osc720-scroll-up", {
        mux: "zellij",
        log: ["[1.234] [PARSE ERROR] Unknown OSC escape code: 720;3"],
      }),
      // Unaudited version -> unavailable
      runOuterRow("extensions.osc720-scroll-up", { mux: "zellij", version: "0.47.0" }),
    ])
    expect(results[0]).toMatch(/^unsupported: The multiplexer neither scrolls the viewport on OSC 720 nor passes it on/)
    expect(results[1]).toMatch(/^unsupported: The multiplexer neither scrolls the viewport on OSC 720 nor passes it on/)
    expect(results[2]).toMatch(/^probe-todo: No cursor-position answer came back after OSC 720/)
    expect(results[3]).toMatch(/^probe-todo: .*not the title sent with it/)
    expect(results[4]).toMatch(/^probe-todo: .*doesn't show the text/)
    expect(results[5]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 720 on/)
    expect(results[6]).toMatch(/^unavailable:/)
  },
)

test(
  "OSC 633;E in Herdr 0.9.5: No with CPR fence + controls, open without fence or control or if forwarded",
  LONG,
  async () => {
    const results = await Promise.all([
      runOuterRow("extensions.osc633-e", { mux: "herdr" }),
      // Missing CPR fence behind OSC 633;E -> open
      runOuterRow("extensions.osc633-e", { mux: "herdr", cpr: null }),
      // Missing title control -> open
      runOuterRow("extensions.osc633-e", { mux: "herdr", controls: (n) => [`draw ${n}`] }),
      // Missing printed text -> open
      runOuterRow("extensions.osc633-e", { mux: "herdr", controls: (n) => [`set_title host1: ws1 | ${n}`] }),
      // OSC 633;E reached Kitty -> open
      runOuterRow("extensions.osc633-e", {
        mux: "herdr",
        log: ["[1.234] [PARSE ERROR] Unknown OSC escape code: 633;E;ls -la;nonce123"],
      }),
      // Zellij is NOT declared for outer-log osc633-e (keeps its own behavior)
      runOuterRow("extensions.osc633-e", { mux: "zellij" }),
      // Unaudited Herdr version -> unavailable
      runOuterRow("extensions.osc633-e", { mux: "herdr", version: "0.9.6" }),
    ])
    expect(results[0]).toMatch(/^unsupported: The multiplexer does not pass OSC 633;E on.*a setting asks for it/)
    expect(results[1]).toMatch(/^probe-todo: No cursor-position answer came back after OSC 633;E/)
    expect(results[2]).toMatch(/^probe-todo: .*not the title sent with it/)
    expect(results[3]).toMatch(/^probe-todo: .*doesn't show the text/)
    expect(results[4]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 633;E on/)
    expect(results[5]).toMatch(/^unavailable:/)
    expect(results[6]).toMatch(/^unavailable:/)
  },
)
