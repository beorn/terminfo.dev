/**
 * @failure Piece 127 (#34529) multiplexer probes/readers regress:
 *   - Screen 104/110/112/30001/30101/kitty-graphics.transmit, Zellij 112, or all-four-muxes 117/119 fail to grade
 *     Unsupported (buffer_state) when command is absent, printed text + title arrive, CPR fence is answered, and
 *     direct Kitty control confirms that command; OR grade Unsupported when ANY of those four gates is missing
 *     ("No control = open") or when the command arrives in Kitty's log;
 *   - Screen-only / Screen+Zellij rows leak onto tmux or Herdr;
 *   - Herdr 0.9.5 sgr.underline-color-reset (SGR 59) lacks outer-log declaration or fails to grade;
 *   - sgr.ts finalizeVisualResult blames outer Kitty for Screen color-setup no-change rows;
 *   - scripts/linux-container-run.sh extract_outer_kitty_commands_control_record misparses daemon.log.
 * @level l1
 * @consumer MUX_CONTROLLED_KITTY_LOG_ROWS, muxControlledKittyLogGrade, withMuxControlledKittyLogRows,
 *   beginMuxSgrCommandRead, finalizeVisualResult, scripts/linux-container-run.sh
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  ALL_PROBES,
  MUX_CONTROLLED_KITTY_LOG_ROWS,
  finalizeVisualResult,
  recordExecutedProbe,
  type Observation,
  type ProbeAssertion,
  type ProbeResult,
} from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"
import { TMUX_SET_TITLES_CONFIG } from "./disposable-receipt.ts"

afterEach(() => vi.unstubAllEnvs())

const RUN_ID = "d".repeat(32)
const CONTROL_RUN_ID = "330".padEnd(32, "0")
const VERSIONS = { screen: "5.0.3", tmux: "3.8a", zellij: "0.46.1", herdr: "0.9.5" } as const
type MuxId = keyof typeof VERSIONS

function defaultControls(mux: MuxId, name: string): string[] {
  if (mux === "zellij") return [`draw ${name}    `, `set_title terminfo-session | ${name}`]
  if (mux === "herdr") return [`draw ${name}`, `set_title host1: ws1 | ${name}`]
  return [`draw ${name}`, `set_title ${name}`]
}

interface MeasureOpts {
  mux: MuxId
  extraLog?: readonly string[]
  controls?: (name: string) => string[]
  cpr?: { row: number; col: number } | null
  controlRecord?: "valid" | "unset" | "wrong-version" | "command-absent" | "missing-error"
}

async function measureControlledRow(featureId: string, opts: MeasureOpts) {
  const definition = ALL_PROBES.find((probe) => probe.id === featureId)!
  const writes: string[] = []
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      // Matches real unified.ts: probeContextMux sets mux only for screen/tmux, and backendName is undefined on mux runs.
      mux: opts.mux === "screen" || opts.mux === "tmux" ? opts.mux : undefined,
      insideMultiplexer: true,
      outerCommandLog: true,
      disposableTerminal: true as const,
      cols: 80,
      rows: 24,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: (bytes: string) => void writes.push(bytes),
      queryCursorPosition: async () => (opts.cpr === undefined ? { row: 1, col: 1 } : opts.cpr),
    },
    { mode: "record", log },
  )
  const dir = mkdtempSync(join(tmpdir(), "piece127-mux-"))
  try {
    const artifacts = join(dir, "artifacts")
    const daemon = join(dir, "daemon.log")
    mkdirSync(artifacts)
    writeFileSync(daemon, "")
    const mode = opts.controlRecord ?? "valid"
    if (mode !== "unset") {
      const controlPath = join(dir, "outer-kitty-commands-control.json")
      const allCommands = Object.fromEntries(
        Object.keys(MUX_CONTROLLED_KITTY_LOG_ROWS).map((id) => [
          id,
          mode === "command-absent" && id === featureId ? false : true,
        ]),
      )
      const payload =
        mode === "missing-error"
          ? { missing: "direct Kitty control daemon.log is missing or unreadable" }
          : {
              terminalId: "kitty",
              controlRunId: CONTROL_RUN_ID,
              version: mode === "wrong-version" ? "0.49.2" : "0.51.1",
              executableSha256: "e".repeat(64),
              daemonLogSha256: "a".repeat(64),
              commands: allCommands,
            }
      writeFileSync(controlPath, JSON.stringify(payload))
      vi.stubEnv("TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD", controlPath)
    } else {
      vi.stubEnv("TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD", "")
    }
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
    vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
    vi.stubEnv("TERMINFO_MUX_KIND", opts.mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId,
      subject: {
        kind: "mux",
        id: opts.mux,
        version: VERSIONS[opts.mux],
        os: "linux",
        outerTerminal: "kitty",
        config: opts.mux === "tmux" ? TMUX_SET_TITLES_CONFIG : "empty",
      },
      proof: { platform: "linux", mux: opts.mux, launchRunId: RUN_ID, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") return { status: "unavailable", reason: read.reason, assertionType: undefined }
    type Term = (ctx: unknown) => Promise<{ criterionBranch?: string; response?: string }>
    const raw = await (definition.term as Term)(recorded.context)
    recorded.finish()
    expect(raw.criterionBranch).toBe(definition.outerCommands!.branch)
    const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
    const controlLines = opts.controls ? opts.controls(name) : defaultControls(opts.mux, name)
    writeFileSync(daemon, [...(opts.extraLog ?? []), ...controlLines, ""].join("\n"))
    const outer = await read.read(JSON.stringify(snapshotCallLog(log)))
    const graded = definition.outerCommands!.grade(outer as never, raw as never)
    const status = graded.observation?.outcome ?? graded.tests?.[0]?.status ?? "open"
    const reason = graded.tests?.[0]?.reason ?? graded.observation?.note ?? graded.note ?? ""
    return { status, reason, assertionType: graded.observation?.assertionType, response: graded.response }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("Piece 127 controlled Kitty-log multiplexer rows (#34529 Items 1, 3, 5)", () => {
  test(
    "every declared (mux, featureId) pair grades Unsupported (buffer_state) when all four gates hold",
    { timeout: 30_000 },
    async () => {
      const pairs: Array<[MuxId, string]> = [
        // Item 1: Screen-only 104, 110, 112, 30001, 30101
        ["screen", "extensions.osc104-reset-palette"],
        ["screen", "extensions.osc110-reset-fg"],
        ["screen", "extensions.osc112-reset-cursor"],
        ["screen", "extensions.osc30001-color-stack-push"],
        ["screen", "extensions.osc30101-color-stack-pop"],
        // Item 5: Screen and tmux Kitty graphics transmit
        ["screen", "extensions.kitty-graphics.transmit"],
        ["tmux", "extensions.kitty-graphics.transmit"],
        // Item 3: Zellij 112
        ["zellij", "extensions.osc112-reset-cursor"],
        // Item 3: OSC 117 and 119 on all four muxes
        ["screen", "extensions.osc117-reset-highlight-bg"],
        ["tmux", "extensions.osc117-reset-highlight-bg"],
        ["zellij", "extensions.osc117-reset-highlight-bg"],
        ["herdr", "extensions.osc117-reset-highlight-bg"],
        ["screen", "extensions.osc119-reset-highlight-fg"],
        ["tmux", "extensions.osc119-reset-highlight-fg"],
        ["zellij", "extensions.osc119-reset-highlight-fg"],
        ["herdr", "extensions.osc119-reset-highlight-fg"],
      ]
      const results = await Promise.all(pairs.map(([mux, id]) => measureControlledRow(id, { mux })))
      results.forEach((res, idx) => {
        const [mux, id] = pairs[idx]!
        expect(res.status, `${mux} ${id}`).toBe("unsupported")
        expect(res.assertionType, `${mux} ${id}`).toBe("buffer_state")
        expect(res.reason, `${mux} ${id}`).toContain(CONTROL_RUN_ID)
      })
    },
  )

  test(
    "stays Open (probe-todo) whenever ANY gate fails: command arrived, missing control, wrong version, missing CPR, missing text/title",
    { timeout: 30_000 },
    async () => {
      const cases: Array<{ label: string; id: string; opts: MeasureOpts; match: RegExp }> = [
        {
          label: "104 arrived in Kitty log",
          id: "extensions.osc104-reset-palette",
          opts: { mux: "screen", extraLog: ["set_color_table_color 104 0"] },
          match: /passed OSC 104 on to kitty/,
        },
        {
          label: "110 arrived in Kitty log",
          id: "extensions.osc110-reset-fg",
          opts: { mux: "screen", extraLog: ["set_dynamic_color 110 "] },
          match: /passed OSC 110 on to kitty/,
        },
        {
          label: "112 arrived in Kitty log (Zellij)",
          id: "extensions.osc112-reset-cursor",
          opts: { mux: "zellij", extraLog: ["set_dynamic_color 112 "] },
          match: /passed OSC 112 on to kitty/,
        },
        {
          label: "117 arrived in Kitty log (tmux)",
          id: "extensions.osc117-reset-highlight-bg",
          opts: { mux: "tmux", extraLog: ["set_dynamic_color 117 "] },
          match: /passed OSC 117 on to kitty/,
        },
        {
          label: "119 arrived in Kitty log (Herdr)",
          id: "extensions.osc119-reset-highlight-fg",
          opts: { mux: "herdr", extraLog: ["set_dynamic_color 119 "] },
          match: /passed OSC 119 on to kitty/,
        },
        {
          label: "30001 arrived in Kitty log",
          id: "extensions.osc30001-color-stack-push",
          opts: { mux: "screen", extraLog: ["screen_push_dynamic_colors"] },
          match: /passed OSC 30001 on to kitty/,
        },
        {
          label: "30101 arrived in Kitty log",
          id: "extensions.osc30101-color-stack-pop",
          opts: { mux: "screen", extraLog: ["screen_pop_dynamic_colors"] },
          match: /passed OSC 30101 on to kitty/,
        },
        {
          label: "kitty-graphics transmit arrived in Kitty log",
          id: "extensions.kitty-graphics.transmit",
          opts: { mux: "screen", extraLog: ['graphics_command {"action": "t", "format": 24, "image_number": 31}'] },
          match: /passed Kitty graphics transmit on to kitty/,
        },
        {
          label: "no direct Kitty control record (unset) -> Open",
          id: "extensions.osc104-reset-palette",
          opts: { mux: "screen", controlRecord: "unset" },
          match: /TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD unset/,
        },
        {
          label: "direct Kitty control version mismatch -> Open",
          id: "extensions.osc117-reset-highlight-bg",
          opts: { mux: "tmux", controlRecord: "wrong-version" },
          match: /differs from outer Kitty/,
        },
        {
          label: "direct Kitty control lacks this command -> Open",
          id: "extensions.osc112-reset-cursor",
          opts: { mux: "zellij", controlRecord: "command-absent" },
          match: /did not confirm extensions\.osc112-reset-cursor/,
        },
        {
          label: "direct Kitty control reports missing error -> Open",
          id: "extensions.kitty-graphics.transmit",
          opts: { mux: "screen", controlRecord: "missing-error" },
          match: /daemon\.log is missing or unreadable/,
        },
        {
          label: "CPR fence unanswered -> Open",
          id: "extensions.osc110-reset-fg",
          opts: { mux: "screen", cpr: null },
          match: /cursor-position answer/,
        },
        {
          label: "title missing in Kitty log -> Open",
          id: "extensions.osc119-reset-highlight-fg",
          opts: { mux: "screen", controls: (n) => [`draw ${n}`] },
          match: /not the title sent with it/,
        },
        {
          label: "printed text missing in Kitty log -> Open",
          id: "extensions.osc30001-color-stack-push",
          opts: { mux: "screen", controls: (n) => [`set_title ${n}`] },
          match: /doesn't show the text printed/,
        },
      ]
      const results = await Promise.all(cases.map((c) => measureControlledRow(c.id, c.opts)))
      results.forEach((res, idx) => {
        const c = cases[idx]!
        expect(res.status, c.label).toBe("probe-todo")
        expect(res.reason, c.label).toMatch(c.match)
      })
    },
  )

  test("isolation: Screen-only and Screen+Zellij rows never declare outer-log readers on other multiplexers", () => {
    const disallowed: Array<[MuxId, string]> = [
      ["tmux", "extensions.osc104-reset-palette"],
      ["tmux", "extensions.osc110-reset-fg"],
      ["tmux", "extensions.osc112-reset-cursor"],
      ["tmux", "extensions.osc30001-color-stack-push"],
      ["tmux", "extensions.osc30101-color-stack-pop"],
      ["zellij", "extensions.osc104-reset-palette"],
      ["zellij", "extensions.osc110-reset-fg"],
      ["zellij", "extensions.osc30001-color-stack-push"],
      ["zellij", "extensions.osc30101-color-stack-pop"],
      ["zellij", "extensions.kitty-graphics.transmit"],
      ["herdr", "extensions.osc104-reset-palette"],
      ["herdr", "extensions.osc110-reset-fg"],
      ["herdr", "extensions.osc112-reset-cursor"],
      ["herdr", "extensions.osc30001-color-stack-push"],
      ["herdr", "extensions.osc30101-color-stack-pop"],
      ["herdr", "extensions.kitty-graphics.transmit"],
    ]
    for (const [mux, featureId] of disallowed) {
      const read = beginMuxSgrCommandRead({
        featureId,
        subject: { kind: "mux", id: mux, version: VERSIONS[mux], os: "linux", outerTerminal: "kitty", config: "empty" },
      })
      expect(read.status, `${mux} ${featureId}`).toBe("unavailable")
      if (read.status === "unavailable") {
        expect(read.reason, `${mux} ${featureId}`).toContain("No qualified outer command reader")
      }
    }
  })

  test("Piece 131 (e): tmux extensions.kitty-graphics.transmit uses outer Kitty log ONLY with set-titles on; default setup keeps direct query probe", async () => {
    for (const config of ["empty", null, undefined] as const) {
      const read = beginMuxSgrCommandRead({
        featureId: "extensions.kitty-graphics.transmit",
        subject: { kind: "mux", id: "tmux", version: VERSIONS.tmux, os: "linux", outerTerminal: "kitty", config },
      })
      expect(read.status, `tmux config=${String(config)}`).toBe("unavailable")
      if (read.status === "unavailable") {
        expect(read.reason).toContain("set-titles on")
      }
    }
    // Without outerCommandLog (default tmux setup), the probe keeps its pre-Piece-127 direct query_reply path and
    // grades Unsupported on fenced silence without needing an outer Kitty log or control run 330.
    const definition = ALL_PROBES.find((probe) => probe.id === "extensions.kitty-graphics.transmit")!
    const sentinel = {
      raw: "\x1b[?1;2c",
      rawBase64: btoa("\x1b[?1;2c"),
      match: null,
      reason: "sentinel" as const,
      sentinel: { atMs: 4, graceMs: 250 },
    }
    const raw = await (
      definition.term as (ctx: unknown) => Promise<{ observation?: Observation; assertions?: ProbeAssertion[] }>
    )({
      kind: "live",
      mux: "tmux",
      backendName: "tmux",
      backendVersion: VERSIONS.tmux,
      insideMultiplexer: true,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: () => {},
      queryWithSentinelOutcome: async () => sentinel,
    })
    expect(raw.observation?.outcome).toBe("inconclusive")
    expect(raw.observation?.reason).toBe("fenced-silence")
    expect(raw.observation?.assertionType).toBe("query_reply")
    const recorded = recordExecutedProbe({
      featureId: definition.id,
      attempt: { scope: "probe" },
      observation: raw.observation,
      assertions: raw.assertions ?? [],
      silence: definition.silence,
    })
    expect(recorded.status).toBe("unsupported")
    expect(recorded.assertionType).toBe("query_reply")
  })

  test(
    "Item 3 (C13) & Piece 131 (a): Herdr 0.9.5 underline-colour rows (SGR 58/59) read outer Kitty log and pass finalizeVisualResult",
    { timeout: 20_000 },
    async () => {
      const runHerdrUnderline = async (featureId: string, extra: string[]) => {
        const definition = ALL_PROBES.find((probe) => probe.id === featureId)!
        const writes: string[] = []
        const log = createCallLog()
        const recorded = withCallLog(
          {
            kind: "live",
            mux: undefined,
            backendName: "herdr",
            backendVersion: "0.9.5",
            insideMultiplexer: true,
            outerCommandLog: true,
            randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
            write: (bytes: string) => void writes.push(bytes),
          },
          { mode: "record", log },
        )
        const dir = mkdtempSync(join(tmpdir(), "piece127-herdr-ul-"))
        try {
          mkdirSync(join(dir, "artifacts"))
          writeFileSync(join(dir, "daemon.log"), "")
          vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(dir, "artifacts"))
          vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
          vi.stubEnv("TERMINFO_MUX_KIND", "herdr")
          vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
          vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
          const subject = {
            kind: "mux" as const,
            id: "herdr",
            version: "0.9.5",
            os: "linux",
            outerTerminal: "kitty",
            config: "empty",
          }
          const read = beginMuxSgrCommandRead({
            featureId,
            subject,
            proof: { platform: "linux", mux: "herdr", launchRunId: RUN_ID, collector: { pid: process.pid } } as never,
          })
          if (read.status !== "ready") throw new Error(read.reason)
          const raw = await (definition.term as (ctx: unknown) => Promise<{ criterionBranch?: string }>)(
            recorded.context,
          )
          recorded.finish()
          expect(raw.criterionBranch).toBe(definition.outerCommands!.branch)
          const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
          writeFileSync(join(dir, "daemon.log"), [...extra, ...defaultControls("herdr", name), ""].join("\n"))
          const outer = await read.read(JSON.stringify(snapshotCallLog(log)))
          const graded = definition.outerCommands!.grade(outer as never, raw as never)
          const status = graded.observation?.outcome ?? graded.tests?.[0]?.status ?? "open"
          const finalized = finalizeVisualResult(
            {
              featureId,
              status: status as ProbeResult["status"],
              criterionBranch: graded.criterionBranch,
              assertionType: graded.observation?.assertionType,
              attempt: { scope: "probe" },
              reason: graded.observation?.note ?? graded.tests?.[0]?.reason,
              tests: (graded.tests ?? []).map((t) => ({
                ...t,
                attempt: { scope: "probe" as const },
                assertionRefs: t.assertionRefs ?? [],
              })),
            },
            subject,
            [],
          )
          return finalized.status
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      const underlineCases = [
        ["sgr.underline.color", "select_graphic_rendition 58:2::255:0:128"],
        ["sgr.underline-color-indexed", "select_graphic_rendition 58:5:2"],
        ["sgr.underline-color-rgb", "select_graphic_rendition 58:2::255:0:128"],
        ["sgr.underline-color-reset", "select_graphic_rendition 59"],
      ] as const
      const underlineResults = await Promise.all(
        underlineCases.map(async ([featureId, forwardedLine]) => {
          const [dropped, forwarded] = await Promise.all([
            runHerdrUnderline(featureId, []),
            runHerdrUnderline(featureId, [forwardedLine]),
          ])
          return { featureId, dropped, forwarded }
        }),
      )
      for (const { featureId, dropped, forwarded } of underlineResults) {
        expect(dropped, `${featureId} dropped`).toBe("unsupported")
        expect(forwarded, `${featureId} forwarded`).toBe("probe-todo")
      }
    },
  )

  test("Item 1 (B1): finalizeVisualResult never blames outer Kitty for Screen's five color reset/stack rows", () => {
    const fiveIds = [
      "extensions.osc104-reset-palette",
      "extensions.osc110-reset-fg",
      "extensions.osc112-reset-cursor",
      "extensions.osc30001-color-stack-push",
      "extensions.osc30101-color-stack-pop",
    ]
    for (const featureId of fiveIds) {
      const recorded: ProbeResult = {
        featureId,
        status: "untestable",
        attempt: { scope: "probe" },
        reason: "This terminal doesn't let programs change this color, so there is nothing to reset.",
        tests: [
          {
            id: "declared-untestable",
            status: "untestable",
            attempt: { scope: "probe" },
            reason: "This terminal doesn't let programs change this color, so there is nothing to reset.",
          },
        ],
      }
      const finalized = finalizeVisualResult(recorded, { kind: "mux", id: "screen", outerTerminal: "kitty" }, [])
      expect(finalized.reason, featureId).toContain("outer terminal kitty supports it")
      expect(finalized.reason, featureId).not.toContain("could have stopped at screen or its outer terminal kitty")
    }
  })

  test("scripts/linux-container-run.sh extract_outer_kitty_commands_control_record parses all 8 command lines accurately", () => {
    const scriptPath = resolve(import.meta.dirname, "../../../scripts/linux-container-run.sh")
    const source = readFileSync(scriptPath, "utf8")
    const fnStart = source.indexOf("extract_outer_kitty_bytes_control_record()")
    const fnEnd = source.indexOf("\n# #34529 Piece 54:", fnStart)
    expect(fnStart).toBeGreaterThan(0)
    expect(fnEnd).toBeGreaterThan(fnStart)
    const fnSource = source.slice(fnStart, fnEnd)

    const scratch = mkdtempSync(join(tmpdir(), "kitty-commands-extract-"))
    try {
      const runJson = join(scratch, "v3-run.draft.json")
      const daemonLog = join(scratch, "daemon.log")
      const outJson = join(scratch, "out.json")
      writeFileSync(
        runJson,
        JSON.stringify({
          runId: CONTROL_RUN_ID,
          subject: { kind: "term", id: "kitty", version: "0.51.1", mux: null, outerTerminal: null },
          provenance: { executable: { sha256: "e".repeat(64) } },
        }),
      )
      const fullLog = [
        "set_color_table_color 104 0",
        "set_dynamic_color 110 ",
        "set_dynamic_color 112 ",
        "set_dynamic_color 117 ",
        "set_dynamic_color 119 ",
        "screen_push_dynamic_colors",
        "screen_pop_dynamic_colors",
        'graphics_command {"action": "t", "format": 24, "image_number": 31}',
        "",
      ].join("\n")
      writeFileSync(daemonLog, fullLog)

      const okRes = spawnSync(
        "bash",
        ["-c", `${fnSource}\nextract_outer_kitty_commands_control_record "$1" "$2"`, "_", runJson, outJson],
        { encoding: "utf8" },
      )
      expect(okRes.status, okRes.stderr).toBe(0)
      const parsed = JSON.parse(readFileSync(outJson, "utf8"))
      expect(parsed).toEqual({
        terminalId: "kitty",
        controlRunId: CONTROL_RUN_ID,
        version: "0.51.1",
        executableSha256: "e".repeat(64),
        daemonLogSha256: createHash("sha256").update(fullLog).digest("hex"),
        commands: {
          "extensions.osc104-reset-palette": true,
          "extensions.osc110-reset-fg": true,
          "extensions.osc112-reset-cursor": true,
          "extensions.osc117-reset-highlight-bg": true,
          "extensions.osc119-reset-highlight-fg": true,
          "extensions.osc30001-color-stack-push": true,
          "extensions.osc30101-color-stack-pop": true,
          "extensions.kitty-graphics.transmit": true,
        },
      })

      // Missing OSC 112 and graphics transmit -> those two false, others true
      const partialLog = [
        "set_color_table_color 104 0",
        "set_dynamic_color 110 ",
        "set_dynamic_color 117 ",
        "set_dynamic_color 119 ",
        "screen_push_dynamic_colors",
        "screen_pop_dynamic_colors",
        "",
      ].join("\n")
      writeFileSync(daemonLog, partialLog)
      const partialRes = spawnSync(
        "bash",
        ["-c", `${fnSource}\nextract_outer_kitty_commands_control_record "$1" "$2"`, "_", runJson, outJson],
        { encoding: "utf8" },
      )
      expect(partialRes.status, partialRes.stderr).toBe(0)
      expect(JSON.parse(readFileSync(outJson, "utf8")).commands).toMatchObject({
        "extensions.osc112-reset-cursor": false,
        "extensions.kitty-graphics.transmit": false,
        "extensions.osc104-reset-palette": true,
        "extensions.osc117-reset-highlight-bg": true,
      })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
