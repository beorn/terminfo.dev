/**
 * @failure GNU Screen 5.0.3 `modes.synchronized-output` through `runProbeBatch` + `beginMuxSgrCommandRead` either
 *   fails to grade `unsupported` citing `screen-5.0.3/ansi.c:1076-1196` (`SetMode`) and run 143's control id when
 *   all log conditions hold (and runs zero pictures), OR grades `unsupported`/`supported` instead of `probe-todo`
 *   when `screen_set_mode 2026 1` arrives in Kitty's log anyway, when control 143 lacks `screen_set_mode 2026 1`
 *   (or is unset/wrong version), when the title or CPR fence is missing, OR invokes `capture`/`captureSeries` for
 *   Screen, OR alters tmux (#34529 Piece 87 Part C).
 * @level l1
 * @consumer `runProbeBatch`, `beginMuxSgrCommandRead`, `muxScreenSyncOutputGrade`, `@terminfo/run-parser`
 * @testonly none
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  MUX_PRINTED_CONTROL_WRITE,
  MUX_SCREEN_SYNC_OUTPUT_ROW,
  MUX_TITLE_CONTROL_WRITE,
  SCREEN_KITTY_LOG_NOTE,
  SCREEN_SYNC_OUTPUT_SOURCE,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation } from "@terminfo/run-parser"
import type { MuxAttachmentProof } from "./disposable-receipt.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const originalWrite = process.stdout.write
const RUN_ID = "11100000000000000000000000000111"
const CTRL_RUN_ID = "14300000000000000000000000000143"

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function ownedMuxTerminal(mux: "screen" | "tmux", runId: string) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T17:25:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  const proof = {
    schemaVersion: 1,
    platform: "linux",
    mux,
    captureRunId: runId,
    launchRunId: runId,
    outerTerminal: "kitty",
    session: `terminfo-${runId}`,
    socket: `/tmp/${mux}-${runId}`,
    executable: { path: `/usr/bin/${mux}`, version: mux === "screen" ? "5.0.3" : "3.8a", sha256: "a".repeat(64) },
    config: { profile: "default", contents: "", sha256: "b".repeat(64) },
    collector: { pid: process.pid, startTicks: "1" },
  } as unknown as MuxAttachmentProof
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    muxAttachmentProof: proof,
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

interface SyncBatchOptions {
  readonly mux?: "screen" | "tmux"
  /** Control 143 record mode: valid, lacks-command, missing-obj, version-mismatch, unset. */
  readonly controlMode?: "valid" | "lacks-command" | "missing-obj" | "version-mismatch" | "unset"
  /** Extra Kitty `--dump-commands` lines emitted before printed text (e.g. mode 2026 arrives anyway). */
  readonly extraKittyLines?: readonly string[]
  readonly omitTitleInLog?: boolean
  readonly omitCpr?: boolean
}

async function runSyncBatch(options: SyncBatchOptions = {}) {
  const mux = options.mux ?? "screen"
  const version = mux === "screen" ? "5.0.3" : "3.8a"
  const dir = mkdtempSync(join(tmpdir(), "screen-sync-output-"))
  const artifacts = join(dir, "artifacts")
  mkdirSync(artifacts)
  const daemonLog = join(dir, "daemon.log")
  writeFileSync(daemonLog, "")

  const controlMode = options.controlMode ?? "valid"
  if (controlMode !== "unset") {
    const controlPath = join(dir, "outer-kitty-sync-control.json")
    const payload =
      controlMode === "valid"
        ? {
            terminalId: "kitty",
            controlRunId: CTRL_RUN_ID,
            version: "0.51.1",
            executableSha256: "c".repeat(64),
            daemonLogSha256: "d".repeat(64),
            commandPresent: true,
          }
        : controlMode === "lacks-command"
          ? {
              terminalId: "kitty",
              controlRunId: CTRL_RUN_ID,
              version: "0.51.1",
              executableSha256: "c".repeat(64),
              daemonLogSha256: "d".repeat(64),
              commandPresent: false,
            }
          : controlMode === "missing-obj"
            ? { missing: "direct Kitty control daemon.log does not contain screen_set_mode 2026 1" }
            : {
                terminalId: "kitty",
                controlRunId: CTRL_RUN_ID,
                version: "0.49.2",
                executableSha256: "c".repeat(64),
                daemonLogSha256: "d".repeat(64),
                commandPresent: true,
              }
    writeFileSync(controlPath, JSON.stringify(payload))
    vi.stubEnv("TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD", controlPath)
  } else {
    vi.stubEnv("TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD", "")
  }

  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", mux)
  vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
  vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })

  let fakeNow = Date.now()
  vi.spyOn(Date, "now").mockImplementation(() => fakeNow)
  vi.spyOn(Bun, "sleep").mockImplementation(async (ms) => {
    fakeNow += typeof ms === "number" ? ms : 25
  })

  const capture = vi.fn(async () => {
    throw new Error("capture must never run for Screen modes.synchronized-output")
  })
  const captureSeries = vi.fn(async () => {
    throw new Error("captureSeries must never run for Screen modes.synchronized-output")
  })

  const cpr = "\x1b[1;1R"
  const da1 = "\x1b[?62;c"
  const pending: string[] = [...(options.extraKittyLines ?? [])]
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    const printed = MUX_PRINTED_CONTROL_WRITE.exec(text)?.[1]
    if (printed) {
      for (const line of pending.splice(0)) appendFileSync(daemonLog, `${line}\n`)
      appendFileSync(daemonLog, `draw ${printed}\n`)
    }
    const titled = MUX_TITLE_CONTROL_WRITE.exec(text)?.[1]
    if (titled && !options.omitTitleInLog) {
      appendFileSync(daemonLog, `set_title ${titled}\n`)
    }
    if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
      const reply = options.omitCpr ? da1 : `${cpr}${da1}`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[6n")) {
      if (!options.omitCpr) queueMicrotask(() => process.stdin.emit("data", Buffer.from(cpr)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(da1)))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write

  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os" | "outerTerminal"> = {
    kind: "mux",
    id: mux,
    version,
    os: "linux",
    outerTerminal: "kitty",
  }

  try {
    const batch = await runProbeBatch({
      ids: ["modes.synchronized-output"],
      subject,
      captureRunId: RUN_ID,
      ownedTerminal: ownedMuxTerminal(mux, RUN_ID) as never,
      capture: capture as never,
      captureSeries: captureSeries as never,
    })
    const row = batch.results.find((entry) => entry.featureId === "modes.synchronized-output")!
    return { batch, row, capture, captureSeries }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("GNU Screen 5.0.3 modes.synchronized-output via Kitty log (Piece 87 Part C)", () => {
  test("grades unsupported with ansi.c SetMode citation + control 143 id, 0 captures, and parses cleanly", async () => {
    const { batch, row, capture, captureSeries } = await runSyncBatch({ controlMode: "valid" })
    expect(capture).not.toHaveBeenCalled()
    expect(captureSeries).not.toHaveBeenCalled()
    expect(row.status).toBe("unsupported")
    expect(row.criterionBranch).toBe(MUX_SCREEN_SYNC_OUTPUT_ROW.branch)
    expect(row.reason).toContain(SCREEN_KITTY_LOG_NOTE)
    expect(row.reason).toContain(SCREEN_SYNC_OUTPUT_SOURCE)
    expect(row.reason).toContain(CTRL_RUN_ID)
    expect(row.reason).toContain("trace sha256 ")

    const obs = batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")!
    expect(obs).toBeDefined()
    const parsedObs = parseObservation(
      JSON.parse(JSON.stringify(obs)),
      "screen-sync-output:modes.synchronized-output",
      new Set(["modes.synchronized-output"]),
      batch.rawReplies,
      JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "modes.synchronized-output"))),
      batch.screenshotRefs,
      batch.textSnapshotRefs,
    )
    expect(parsedObs.outcome).toBe("unsupported")
    expect(parsedObs.note).toContain(SCREEN_SYNC_OUTPUT_SOURCE)
  })

  test("arrives anyway: screen_set_mode 2026 1 in Kitty log stays Open (probe-todo), never Yes", async () => {
    const { row, capture, captureSeries } = await runSyncBatch({
      controlMode: "valid",
      extraKittyLines: ["screen_set_mode 2026 1"],
    })
    expect(capture).not.toHaveBeenCalled()
    expect(captureSeries).not.toHaveBeenCalled()
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/passed.*2026/i)
  })

  test("143 lacks the command (commandPresent false, missing object, unset, or wrong version): stays Open", async () => {
    const cases: Array<[SyncBatchOptions["controlMode"], RegExp]> = [
      ["lacks-command", /did not confirm screen_set_mode 2026 1/i],
      ["missing-obj", /does not contain screen_set_mode 2026 1/i],
      ["unset", /TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD unset/i],
      ["version-mismatch", /differs from outer Kitty 0\.51\.1/i],
    ]
    for (const [mode, pat] of cases) {
      const { row, capture, captureSeries } = await runSyncBatch({ controlMode: mode })
      expect(capture, mode).not.toHaveBeenCalled()
      expect(captureSeries, mode).not.toHaveBeenCalled()
      expect(row.status, mode).toBe("probe-todo")
      expect(row.reason, mode).toMatch(pat)
    }
  })

  test("missing same-run title or missing CPR fence keeps the row Open", async () => {
    const noTitle = await runSyncBatch({ controlMode: "valid", omitTitleInLog: true })
    expect(noTitle.row.status).toBe("probe-todo")
    expect(noTitle.row.reason).toMatch(/not the title sent with it/i)

    const noCpr = await runSyncBatch({ controlMode: "valid", omitCpr: true })
    expect(noCpr.row.status).toBe("probe-todo")
    expect(noCpr.row.reason).toMatch(/cursor-position/i)
  })

  test("even without an outer command log, GNU Screen never reaches syncOutputRenderedHold (0 capture and 0 captureSeries calls)", async () => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
      basis: "disposable",
      scope: "process",
    })
    const capture = vi.fn(async () => {
      throw new Error("GNU Screen must never reach syncOutputRenderedHold capture")
    })
    const captureSeries = vi.fn(async () => {
      throw new Error("GNU Screen must never reach syncOutputRenderedHold captureSeries")
    })
    process.stdout.write = (() => true) as typeof process.stdout.write
    const batch = await runProbeBatch({
      ids: ["modes.synchronized-output"],
      captureRunId: RUN_ID,
      subject: { kind: "mux", id: "screen", version: "5.0.3", os: "linux", outerTerminal: "kitty" },
      ownedTerminal: ownedMuxTerminal("screen", RUN_ID) as never,
      capture: capture as never,
      captureSeries: captureSeries as never,
    })
    const row = batch.results.find((entry) => entry.featureId === "modes.synchronized-output")!
    expect(capture).not.toHaveBeenCalled()
    expect(captureSeries).not.toHaveBeenCalled()
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("no outer command log is active")
  })

  test("Piece 112: GNU Screen 5.0.3 modes.color-scheme-reporting via Kitty log + Ghostty 1.4.0 osc3008 review", async () => {
    const runScheme = async (opts: {
      controlMode?: "valid" | "lacks-command" | "missing-obj" | "version-mismatch" | "unset"
      extraKittyLines?: readonly string[]
      schemeReply?: string
      postModeReply?: string
      omitTitleInLog?: boolean
      omitCpr?: boolean
    }) => {
      const dir = mkdtempSync(join(tmpdir(), "screen-color-scheme-"))
      const artifacts = join(dir, "artifacts")
      mkdirSync(artifacts)
      const daemonLog = join(dir, "daemon.log")
      writeFileSync(daemonLog, "")
      const controlMode = opts.controlMode ?? "valid"
      if (controlMode !== "unset") {
        const controlPath = join(dir, "outer-kitty-color-scheme-control.json")
        const payload =
          controlMode === "valid"
            ? {
                terminalId: "kitty",
                controlRunId: CTRL_RUN_ID,
                version: "0.51.1",
                executableSha256: "c".repeat(64),
                daemonLogSha256: "d".repeat(64),
                commandPresent: true,
              }
            : controlMode === "lacks-command"
              ? {
                  terminalId: "kitty",
                  controlRunId: CTRL_RUN_ID,
                  version: "0.51.1",
                  executableSha256: "c".repeat(64),
                  daemonLogSha256: "d".repeat(64),
                  commandPresent: false,
                }
              : controlMode === "missing-obj"
                ? { missing: "direct Kitty control daemon.log does not contain screen_set_mode 2031 1" }
                : {
                    terminalId: "kitty",
                    controlRunId: CTRL_RUN_ID,
                    version: "0.49.2",
                    executableSha256: "c".repeat(64),
                    daemonLogSha256: "d".repeat(64),
                    commandPresent: true,
                  }
        writeFileSync(controlPath, JSON.stringify(payload))
        vi.stubEnv("TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RECORD", controlPath)
      } else {
        vi.stubEnv("TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RECORD", "")
      }
      vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", artifacts)
      vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
      vi.stubEnv("TERMINFO_MUX_KIND", "screen")
      vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
      vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
      vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
      vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
        basis: "disposable",
        scope: "process",
      })
      let fakeNow = Date.now()
      vi.spyOn(Date, "now").mockImplementation(() => fakeNow)
      vi.spyOn(Bun, "sleep").mockImplementation(async (ms) => {
        fakeNow += typeof ms === "number" ? ms : 25
      })
      const capture = vi.fn(async () => {
        throw new Error("capture must never run for Screen modes.color-scheme-reporting")
      })
      const cpr = "\x1b[1;1R"
      const da1 = "\x1b[?62;c"
      const pending: string[] = [...(opts.extraKittyLines ?? [])]
      const write = (chunk: string | Uint8Array): boolean => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        const printed = MUX_PRINTED_CONTROL_WRITE.exec(text)?.[1]
        if (printed) {
          for (const line of pending.splice(0)) appendFileSync(daemonLog, `${line}\n`)
          appendFileSync(daemonLog, `draw ${printed}\n`)
        }
        const titled = MUX_TITLE_CONTROL_WRITE.exec(text)?.[1]
        if (titled && !opts.omitTitleInLog) appendFileSync(daemonLog, `set_title ${titled}\n`)
        if (text.includes("\x1b[?996n")) {
          const reply = opts.schemeReply ?? da1
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
        } else if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
          const reply = opts.postModeReply ?? (opts.omitCpr ? da1 : `${cpr}${da1}`)
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
        } else if (text.includes("\x1b[6n")) {
          if (!opts.omitCpr) queueMicrotask(() => process.stdin.emit("data", Buffer.from(opts.postModeReply ?? cpr)))
        } else if (text.includes("\x1b[c")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(da1)))
        }
        return true
      }
      process.stdout.write = write as typeof process.stdout.write
      try {
        const batch = await runProbeBatch({
          ids: ["modes.color-scheme-reporting"],
          subject: { kind: "mux", id: "screen", version: "5.0.3", os: "linux", outerTerminal: "kitty" },
          captureRunId: RUN_ID,
          ownedTerminal: ownedMuxTerminal("screen", RUN_ID) as never,
          capture: capture as never,
        })
        const row = batch.results.find((entry) => entry.featureId === "modes.color-scheme-reporting")!
        return { batch, row, capture }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    const valid = await runScheme({ controlMode: "valid" })
    expect(valid.capture).not.toHaveBeenCalled()
    expect(valid.row.status).toBe("unsupported")
    expect(valid.row.criterionBranch).toBe("screen-color-scheme-mux-outer-command")
    expect(valid.row.reason).toContain(CTRL_RUN_ID)
    expect(valid.row.reason).toContain("trace sha256 ")

    const passedOn = await runScheme({ controlMode: "valid", extraKittyLines: ["screen_set_mode 2031 1"] })
    expect(passedOn.row.status).toBe("probe-todo")
    expect(passedOn.row.reason).toMatch(/passed.*2031/i)

    const sent997 = await runScheme({ controlMode: "valid", schemeReply: "\x1b[?997;1n\x1b[?62;c" })
    expect(sent997.row.status).toBe("probe-todo")

    const post997 = await runScheme({ controlMode: "valid", postModeReply: "\x1b[?997;2n\x1b[1;1R\x1b[?62;c" })
    expect(post997.row.status).toBe("probe-todo")

    const noCtrl = await runScheme({ controlMode: "unset" })
    expect(noCtrl.row.status).toBe("probe-todo")

    const lacksCtrl = await runScheme({ controlMode: "lacks-command" })
    expect(lacksCtrl.row.status).toBe("probe-todo")

    const noTitle = await runScheme({ controlMode: "valid", omitTitleInLog: true })
    expect(noTitle.row.status).toBe("probe-todo")

    const noCpr = await runScheme({ controlMode: "valid", omitCpr: true })
    expect(noCpr.row.status).toBe("probe-todo")

    // Ghostty 1.4.0 Linux OSC 3008 reviewed Untestable (exact build only)
    const ghostty14 = appSemanticDeclarations({ kind: "term", id: "ghostty", version: "1.4.0", os: "linux" })
    expect(ghostty14["extensions.osc3008-context"]).toContain("Untestable (no way)")
    expect(
      appSemanticDeclarations({ kind: "term", id: "ghostty", version: "1.4.1", os: "linux" })[
        "extensions.osc3008-context"
      ],
    ).toBeUndefined()
  })
})
