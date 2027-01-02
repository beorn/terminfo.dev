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
import { ALL_PROBES, type LinuxMuxAttachmentProof, type ProbeAssertion } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { beginMuxSgrCommandRead, readAppSemanticState } from "./app-semantic-state.ts"
import { TMUX_SET_TITLES_CONFIG } from "./disposable-receipt.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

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
      disposableTerminal: true as const,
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

test(
  "PIECE 50 step 1: OSC 633;E in tmux 3.8a through runProbeBatch (real caller) -> No passes parseObservation; missing control/fence or forwarded line stays Open",
  LONG,
  async () => {
    const runTmux633eThroughBatch = async (opts: {
      readonly cpr?: boolean
      readonly titleControl?: boolean
      readonly forwardedLine?: string
    }) => {
      const directory = mkdtempSync(join(tmpdir(), "mux-piece50-tmux-633e-"))
      const origWrite = process.stdout.write
      const origRead = process.stdin.read
      try {
        const daemon = join(directory, "daemon.log")
        const artifacts = join(directory, "artifacts")
        mkdirSync(artifacts)
        writeFileSync(daemon, "")
        vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
        vi.stubEnv("TERMINFO_RUN_ID", RUN)
        vi.stubEnv("TERMINFO_MUX_KIND", "tmux")
        vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
        vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
        vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

        let written = ""
        process.stdout.write = ((chunk: string | Uint8Array) => {
          const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
          written += text
          if (text.includes("\x1b[6n") && (opts.cpr ?? true)) {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
          }
          const match = /tdv-title-[0-9a-f]{24}/.exec(written)
          if (match) {
            const name = match[0]
            const lines = [
              ...(opts.forwardedLine ? [opts.forwardedLine] : []),
              `draw ${name}`,
              ...((opts.titleControl ?? true) ? [`set_title ${name}`] : []),
              "",
            ]
            writeFileSync(daemon, lines.join("\n"))
          }
          return true
        }) as typeof process.stdout.write

        let semanticReaderCalls = 0
        const batch = await runProbeBatch({
          ids: ["extensions.osc633-e"],
          subject: {
            kind: "mux",
            id: "tmux",
            version: "3.8a",
            os: "linux",
            outerTerminal: "kitty",
            config: TMUX_SET_TITLES_CONFIG,
          },
          ownedTerminal: {
            geometrySource: "stty size on test PTY",
            geometryAtGrant: { status: "measured" as const, rows: 24, cols: 80, source: "stty size on test PTY" },
            summary: "{}",
            readGeometry: async () => ({
              status: "measured" as const,
              rows: 24,
              cols: 80,
              source: "stty size on test PTY",
            }),
            // Real Linux container runs always wire readAppSemanticState (owned-terminal.ts:3681).
            // Without the Piece 123 bypass in withAppSemanticObservation, this intercepts osc633-e
            // and reproduces Run 201's "No reviewed App semantic reader for tmux 3.8a extensions.osc633-e".
            readAppSemanticState: async (featureId) => {
              semanticReaderCalls += 1
              return {
                status: "unavailable" as const,
                reason: `No reviewed App semantic reader for tmux 3.8a ${featureId}`,
              }
            },
            dispose: async () => {},
            muxAttachmentProof: {
              platform: "linux",
              mux: "tmux",
              bootId: "fixture-boot",
              receiptSha256: `sha256:${"a".repeat(64)}`,
              launchRunId: RUN,
              captureRunId: RUN,
              preflightCollector: { pid: process.pid, startTicks: "1" },
              outerShell: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              outerTerminal: { pid: process.pid, startTicks: "1" },
              collector: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              attachedClient: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              chain: [],
            } satisfies LinuxMuxAttachmentProof,
          },
        })
        expect(semanticReaderCalls).toBe(0)
        return batch
      } finally {
        process.stdout.write = origWrite
        process.stdin.read = origRead
        vi.restoreAllMocks()
        vi.unstubAllEnvs()
        rmSync(directory, { recursive: true })
      }
    }

    const noBatch = await runTmux633eThroughBatch({})
    const featureId = "extensions.osc633-e"
    const row = noBatch.results.find((r) => r.featureId === featureId)
    const obs = noBatch.observations.find((o) => o.featureId === featureId)
    expect(row?.status).toBe("unsupported")
    expect(obs?.note ?? row?.reason).toMatch(/The multiplexer does not pass OSC 633;E on.*a setting asks for it/)
    const assertions: ProbeAssertion[] = noBatch.assertions.filter((a) => a.featureId === featureId)
    expect(assertions).toHaveLength(1)
    const parsed = parseObservation(
      {
        featureId,
        outcome: "unsupported",
        assertionType: row!.assertionType,
        rawReplyRef: row!.rawReplyRef,
        ...(obs?.note !== undefined && { note: obs.note }),
      },
      "mux-piece8-log.test",
      new Set([featureId]),
      noBatch.rawReplies,
      assertions,
      noBatch.screenshotRefs,
      noBatch.textSnapshotRefs,
      4,
    )
    expect(parsed.outcome).toBe("unsupported")
    expect(() =>
      validateCurrentAssertions(assertions, noBatch.rawReplies, noBatch.results, "mux", "mux-piece8-log.test"),
    ).not.toThrow()

    // Safeguard 1: missing title control -> Open
    const noTitle = await runTmux633eThroughBatch({ titleControl: false })
    expect(noTitle.results.find((r) => r.featureId === featureId)?.status).toBe("probe-todo")

    // Safeguard 2: OSC 633;E reached Kitty -> Open
    const forwarded = await runTmux633eThroughBatch({
      forwardedLine: "[1.234] [PARSE ERROR] Unknown OSC escape code: 633;E;ls -la;nonce123",
    })
    expect(forwarded.results.find((r) => r.featureId === featureId)?.status).toBe("probe-todo")

    // Safeguard 3: missing CPR fence -> Open
    const noCpr = await runTmux633eThroughBatch({ cpr: false })
    expect(noCpr.results.find((r) => r.featureId === featureId)?.status).toBe("probe-todo")
  },
)

test(
  "PIECE 123 pt 3: readAppSemanticState never impersonates outer Kitty for Herdr/Zellij/Screen, and Herdr 0.9.5 OSC 633;E grades via outer Kitty log",
  LONG,
  async () => {
    // 1. Direct readAppSemanticState guard: non-tmux muxes must return unavailable immediately,
    //    never falling into Kitty's direct "report" reader and writing OSC 7654/7655.
    const directDir = mkdtempSync(join(tmpdir(), "mux-piece123-herdr-guard-"))
    try {
      const artifacts = join(directDir, "artifacts")
      mkdirSync(artifacts)
      writeFileSync(join(directDir, "daemon.log"), "")
      vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
      vi.stubEnv("TERMINFO_RUN_ID", RUN)
      vi.stubEnv("TERMINFO_MUX_KIND", "herdr")
      vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
      vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
      const directWrites: string[] = []
      const reading = await readAppSemanticState({
        appId: "kitty",
        mux: "herdr",
        featureId: "extensions.osc633-e",
        write: (text) => void directWrites.push(text),
        runId: RUN,
        executable: { path: "/usr/bin/kitty", sha256: "a".repeat(64) },
      })
      expect(reading.status).toBe("unavailable")
      expect(reading.status === "unavailable" ? reading.reason : "").toBe(
        "No reviewed App semantic reader for herdr extensions.osc633-e",
      )
      expect(directWrites).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      rmSync(directDir, { recursive: true })
    }

    // 2. End-to-end runProbeBatch for Herdr 0.9.5 with readAppSemanticState wired (matching Run 117):
    //    uses outer Kitty command record (draw + set_title + CPR fence), writes zero OSC 7654/7655,
    //    and grades Unsupported cleanly.
    const runHerdr633eThroughBatch = async (opts: {
      readonly cpr?: boolean
      readonly titleControl?: boolean
      readonly forwardedLine?: string
    }) => {
      const directory = mkdtempSync(join(tmpdir(), "mux-piece123-herdr-633e-"))
      const origWrite = process.stdout.write
      const origRead = process.stdin.read
      let written = ""
      try {
        const daemon = join(directory, "daemon.log")
        const artifacts = join(directory, "artifacts")
        mkdirSync(artifacts)
        writeFileSync(daemon, "")
        vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
        vi.stubEnv("TERMINFO_RUN_ID", RUN)
        vi.stubEnv("TERMINFO_MUX_KIND", "herdr")
        vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
        vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
        vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

        process.stdout.write = ((chunk: string | Uint8Array) => {
          const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
          written += text
          if (text.includes("\x1b[6n") && (opts.cpr ?? true)) {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
          }
          const match = /tdv-title-[0-9a-f]{24}/.exec(written)
          if (match) {
            const name = match[0]
            const lines = [
              ...(opts.forwardedLine ? [opts.forwardedLine] : []),
              `draw ${name}`,
              ...((opts.titleControl ?? true) ? [`set_title host1: ws1 | ${name}`] : []),
              "",
            ]
            writeFileSync(daemon, lines.join("\n"))
          }
          return true
        }) as typeof process.stdout.write

        const batch = await runProbeBatch({
          ids: ["extensions.osc633-e"],
          subject: {
            kind: "mux",
            id: "herdr",
            version: "0.9.5",
            os: "linux",
            outerTerminal: "kitty",
            config: "empty",
          },
          ownedTerminal: {
            geometrySource: "stty size on test PTY",
            geometryAtGrant: { status: "measured" as const, rows: 24, cols: 80, source: "stty size on test PTY" },
            summary: "{}",
            readGeometry: async () => ({
              status: "measured" as const,
              rows: 24,
              cols: 80,
              source: "stty size on test PTY",
            }),
            readAppSemanticState: (featureId, write) =>
              readAppSemanticState({
                appId: "kitty",
                mux: "herdr",
                featureId,
                write,
                runId: RUN,
                executable: { path: "/usr/bin/kitty", sha256: "a".repeat(64) },
              }),
            dispose: async () => {},
            muxAttachmentProof: {
              platform: "linux",
              mux: "herdr",
              bootId: "fixture-boot",
              receiptSha256: `sha256:${"a".repeat(64)}`,
              launchRunId: RUN,
              captureRunId: RUN,
              preflightCollector: { pid: process.pid, startTicks: "1" },
              outerShell: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              outerTerminal: { pid: process.pid, startTicks: "1" },
              collector: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              attachedClient: { pid: process.pid, startTicks: "1", ttyRdev: 0 },
              chain: [],
            } satisfies LinuxMuxAttachmentProof,
          },
        })
        return { batch, written }
      } finally {
        process.stdout.write = origWrite
        process.stdin.read = origRead
        vi.restoreAllMocks()
        vi.unstubAllEnvs()
        rmSync(directory, { recursive: true })
      }
    }

    const { batch: noBatch, written } = await runHerdr633eThroughBatch({})
    const featureId = "extensions.osc633-e"
    expect(written).not.toContain("7654;")
    expect(written).not.toContain("7655;")
    expect(noBatch.results.find((r) => r.featureId === featureId)?.status).toBe("unsupported")
    expect(
      (await runHerdr633eThroughBatch({ titleControl: false })).batch.results.find((r) => r.featureId === featureId)
        ?.status,
    ).toBe("probe-todo")
    expect(
      (
        await runHerdr633eThroughBatch({ forwardedLine: "[1.234] Ignoring OSC 633, use by Windows Terminal" })
      ).batch.results.find((r) => r.featureId === featureId)?.status,
    ).toBe("probe-todo")
    expect(
      (await runHerdr633eThroughBatch({ cpr: false })).batch.results.find((r) => r.featureId === featureId)?.status,
    ).toBe("probe-todo")
  },
)

test(
  "PIECE 123 pt 4: OSC 5522 in Zellij 0.46.1 reads Kitty's outer command log after DECRPM silence; open without fence/control/sentinel or if forwarded",
  LONG,
  async () => {
    const results = await Promise.all([
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij" }),
      // Missing CPR fence behind OSC 5522 -> open
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", cpr: null }),
      // Missing title control -> open
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", controls: (n) => [`draw ${n}`] }),
      // Missing printed text -> open
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", controls: (n) => [`set_title s | ${n}`] }),
      // OSC 5522 write reached Kitty -> open
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", log: ["clipboard_control 5522 type=write"] }),
      // DECRPM 5522 reached Kitty -> open
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", log: ["report_mode_status 5522 1"] }),
      // Missing DA1 sentinel on CSI ? 5522 $ p -> open (never Unsupported)
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", sentinel: "timeout" }),
      // Unaudited Zellij version -> unavailable
      runOuterRow("extensions.osc5522-clipboard", { mux: "zellij", version: "0.46.2" }),
    ])
    expect(results[0]).toMatch(/^unsupported: The multiplexer neither answers OSC 5522 nor passes it on/)
    expect(results[1]).toMatch(/^probe-todo: No cursor-position answer came back after OSC 5522/)
    expect(results[2]).toMatch(/^probe-todo: .*not the title sent with it/)
    expect(results[3]).toMatch(/^probe-todo: .*doesn't show the text/)
    expect(results[4]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 5522 on/)
    expect(results[5]).toMatch(/^probe-todo: Open: the multiplexer passed OSC 5522 on/)
    expect(results[6]).not.toMatch(/^(?:supported|unsupported):/)
    expect(results[7]).toMatch(/^unavailable:/)
  },
)

test("PIECE 123 pt 5: direct OSC 3008 writes start+end+CPR only when TERMINFO_DUMP_COMMANDS=1 and keeps probe-todo", async () => {
  const definition = ALL_PROBES.find((probe) => probe.id === "extensions.osc3008-context")!
  const runOnce = async (dumpCommands: string | undefined) => {
    vi.unstubAllEnvs()
    if (dumpCommands !== undefined) vi.stubEnv("TERMINFO_DUMP_COMMANDS", dumpCommands)
    const writes: string[] = []
    let cprCalls = 0
    const result = await definition.term!({
      kind: "live",
      cols: 80,
      rows: 24,
      write: (bytes: string) => void writes.push(bytes),
      queryCursorPosition: async () => {
        cprCalls += 1
        return { row: 1, col: 1 }
      },
    } as never)
    return { writes, cprCalls, result }
  }

  const normal = await runOnce("")
  expect(normal.writes).toEqual([])
  expect(normal.cprCalls).toBe(0)
  expect(normal.result.pass).toBe(false)
  expect(normal.result.observation).toBeUndefined()
  expect(normal.result.notTested?.reason).toBe("no-semantic-observable")

  const control = await runOnce("1")
  expect(control.writes).toEqual([
    "\x1b]3008;start=terminfo-probe;type=command\x07",
    "\x1b]3008;end=terminfo-probe\x07",
  ])
  expect(control.cprCalls).toBe(1)
  expect(control.result.pass).toBe(false)
  expect(control.result.observation).toBeUndefined()
  expect(control.result.notTested?.reason).toBe("no-semantic-observable")
})
