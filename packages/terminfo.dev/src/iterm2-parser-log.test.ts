/**
 * Tests for iTerm2 3.7.10 debug-log unknown-OSC tracing (#34529 Piece 45 point 3).
 *
 * Exercises both the parser/extractor and the real caller (`runProbeBatch` via `withConsoleFacts` -> `gradeParserTrace`)
 * and verifies that removing any safeguard turns a test red and that no raw debug-log text or screen text is retained.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ITERM2_DEBUG_LOG_PROBES, ITERM2_LOG_NOT_HANDLED, TRACED_COMMANDS } from "@terminfo/probe-defs"
import * as terminalOwnership from "./owned-terminal.ts"
import {
  extractAndDeleteITerm2DebugLogFile,
  extractITerm2DebugLogLook,
  iterm2ParserTraceReading,
  runITerm2DebugLogSender,
  type ITerm2DebugLogPlan,
  type ITerm2ParserLogLook,
} from "./iterm2-parser-log.ts"
import { runProbeBatch } from "./probes/unified.ts"

const NONCE = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
const EXE_SHA = "cd9f91eb8c5322a37f2a5f72d19f4aeffa7ef263175a2d126ef1a27ffa29f883"
const TARGET_BODIES = ITERM2_DEBUG_LOG_PROBES.flatMap((id) => TRACED_COMMANDS[id] ?? [])

const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-iterm2-log-test-"))
  tempDirs.push(dir)
  return dir
}

/** Simulate iTerm2 3.7.10's VT100XtermParser + VT100Parser.m:180 debug log output for sent OSC sequences. */
function simulateITerm2Session(options?: {
  readonly version?: string
  readonly omitBodies?: readonly string[]
  readonly treatKnownAsUnsupported?: boolean
  readonly omitKnownRgbLog?: boolean
  readonly omitUnknownSt?: boolean
  readonly failColorEffect?: boolean
  readonly extraSecretScreenText?: string
}): {
  readonly send: (output: string) => Promise<void>
  readonly queryColor200: () => Promise<string | undefined>
  readonly buildDebugLog: () => string
} {
  let color200 = "rgb:0000/0000/0000"
  const lines: string[] = [
    `iTerm2 version: ${options?.version ?? "3.7.10"}`,
    "Date: 2026-12-31 08:00:00 +0000 (1798732800)",
    "------ END HEADER ------",
    "",
  ]
  if (options?.extraSecretScreenText) {
    lines.push(
      `1798732800.000001 VT100Parser.m:180 (-[VT100Parser addParsedTokensToVector:]) mut: <VT100Parser: 0x1>: control parser produced <VT100Token: 0x1 type=VT100_ASCIISTRING asciiData=\u201c${options.extraSecretScreenText}\u201d>`,
    )
    lines.push(
      `1798732800.000002 VT100Parser.m:180 (-[VT100Parser addParsedTokensToVector:]) mut: <VT100Parser: 0x2>: control parser produced <VT100Token: 0x2 type=VT100_NOTSUPPORT string=\u201cunrelated-secret-osc-payload\u201d>`,
    )
  }

  let ts = 10
  const emitToken = (type: string, payload: string) => {
    lines.push(
      `1798732800.${String(ts++).padStart(6, "0")} VT100Parser.m:180 (-[VT100Parser addParsedTokensToVector:]) mut: <VT100Parser: 0x1234>: control parser produced <VT100Token: 0x5678 type=${type} string=\u201c${payload}\u201d>`,
    )
  }

  const oscRe = /\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g
  let unknownCount = 0

  return {
    send: async (output) => {
      oscRe.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = oscRe.exec(output)) !== null) {
        const mode = Number.parseInt(match[1]!, 10)
        const payload = match[2]!
        const full = `${mode};${payload}`
        if (options?.omitBodies?.includes(full)) continue
        if (mode === 4) {
          const [, rgb] = payload.split(";")
          if (rgb && rgb !== "?" && !options?.failColorEffect) {
            const parts = rgb.replace(/^rgb:/i, "").split("/")
            color200 = `rgb:${parts.map((p) => (p.length === 2 ? p + p : p)).join("/")}`
          }
          if (options?.treatKnownAsUnsupported) {
            emitToken("VT100_NOTSUPPORT", payload)
          } else if (!options?.omitKnownRgbLog) {
            emitToken("XTERMCC_SET_RGB", payload)
          }
        } else if (mode === 104) {
          color200 = "rgb:0000/0000/0000"
        } else {
          if (payload.endsWith("-unknown")) {
            unknownCount += 1
            if (options?.omitUnknownSt && unknownCount === 2) continue
          }
          emitToken("VT100_NOTSUPPORT", payload)
        }
      }
    },
    queryColor200: async () => color200,
    buildDebugLog: () => lines.join("\n") + "\n------ BEGIN FOOTER -----\nPRIVATE_ENV_LINE=do-not-retain\n",
  }
}

async function runSimulatedLook(options?: Parameters<typeof simulateITerm2Session>[0]): Promise<{
  plan: ITerm2DebugLogPlan
  look: ITerm2ParserLogLook
  rawLog: string
}> {
  const sim = simulateITerm2Session(options)
  const plan = await runITerm2DebugLogSender({
    nonce: NONCE,
    commands: TARGET_BODIES,
    send: sim.send,
    queryColor200: sim.queryColor200,
  })
  const rawLog = sim.buildDebugLog()
  const look = extractITerm2DebugLogLook(rawLog, plan, EXE_SHA)
  return { plan, look, rawLog }
}

// @failure iTerm2 3.7.10 debug-log reader leaks screen text, fails to delete /tmp/debuglog.txt, or grades No without every safeguard.
// @consumer serve.ts -> runProbeBatch -> withConsoleFacts -> gradeParserTrace.
describe("iTerm2 3.7.10 debug-log unknown-OSC reader (Piece 45 points 3 & 9b)", () => {
  it("grades all five rows (176, 3008, 440, 666, 777) as unsupported through runProbeBatch and strips all raw/screen text", async () => {
    expect(ITERM2_DEBUG_LOG_PROBES).toContain("extensions.osc777-notify")
    expect(ITERM2_DEBUG_LOG_PROBES).toHaveLength(5)
    const { plan, rawLog } = await runSimulatedLook({
      extraSecretScreenText: "SUPER_SECRET_SCREEN_BUFFER_TEXT",
    })
    const dir = makeTempDir()
    const logPath = join(dir, "debuglog.txt")
    writeFileSync(logPath, rawLog, "utf8")

    const look = extractAndDeleteITerm2DebugLogFile(logPath, plan, EXE_SHA)
    // Privacy safeguard: raw debug log file must be deleted immediately and zero screen/footer/unrelated text retained.
    expect(existsSync(logPath)).toBe(false)
    const serialized = JSON.stringify(look)
    expect(serialized).not.toContain("SUPER_SECRET_SCREEN_BUFFER_TEXT")
    expect(serialized).not.toContain("unrelated-secret-osc-payload")
    expect(serialized).not.toContain("PRIVATE_ENV_LINE")
    expect(serialized).not.toContain("END HEADER")
    expect(look.logSwitch).toBe("StartDebugLoggingAutomatically")
    expect(look.appVersion).toBe("3.7.10")

    // Real caller: runProbeBatch -> withConsoleFacts -> gradeParserTrace
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: [...ITERM2_DEBUG_LOG_PROBES],
        subject: { kind: "term", id: "iterm2", version: "3.7.10", os: "macos" },
        ownedTerminal: OWNED_TERMINAL,
        readParserTrace: async (commands) =>
          iterm2ParserTraceReading(look, commands, {
            nonce: NONCE,
            appVersion: "3.7.10",
            executableSha256: EXE_SHA,
          }),
      })
      for (const id of ITERM2_DEBUG_LOG_PROBES) {
        const row = batch.results.find((result) => result.featureId === id)
        expect(row).toMatchObject({
          status: "unsupported",
          reason: ITERM2_LOG_NOT_HANDLED,
        })
      }
    } finally {
      process.stdout.write = origWrite
    }
  })

  it("stays open when any single safeguard fails (mutation check of every guard)", async () => {
    const base = await runSimulatedLook()
    const checkStatus = async (
      look: ITerm2ParserLogLook,
      expected?: Parameters<typeof iterm2ParserTraceReading>[2],
    ) => {
      vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
      const origWrite = process.stdout.write
      process.stdout.write = ((chunk: string | Uint8Array) => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        if (text.includes("\x1b[6n")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
        }
        return true
      }) as typeof process.stdout.write
      try {
        const batch = await runProbeBatch({
          ids: ["extensions.osc176-app-id"],
          subject: { kind: "term", id: "iterm2", version: "3.7.10", os: "macos" },
          ownedTerminal: OWNED_TERMINAL,
          readParserTrace: async (commands) => iterm2ParserTraceReading(look, commands, expected),
        })
        return batch.results.find((result) => result.featureId === "extensions.osc176-app-id")?.status
      } finally {
        process.stdout.write = origWrite
      }
    }

    const expected = { nonce: NONCE, appVersion: "3.7.10", executableSha256: EXE_SHA }

    // Positive baseline: unmutated reading produces unsupported.
    expect(await checkStatus(base.look, expected)).toBe("unsupported")

    // Safeguard 1: debug logging switch absent
    expect(await checkStatus({ ...base.look, logSwitch: "not-enabled" }, expected)).toBe("probe-todo")
    // Safeguard 2: version mismatch
    expect(await checkStatus({ ...base.look, appVersion: "3.7.9" }, expected)).toBe("probe-todo")
    // Safeguard 3: nonce mismatch
    expect(await checkStatus(base.look, { ...expected, nonce: "different-nonce" })).toBe("probe-todo")
    // Safeguard 4: executable SHA mismatch
    expect(await checkStatus(base.look, { ...expected, executableSha256: "deadbeef" })).toBe("probe-todo")
    // Safeguard 5: known OSC 4 failed its live color effect
    const noEffect = await runSimulatedLook({ failColorEffect: true })
    expect(await checkStatus(noEffect.look, expected)).toBe("probe-todo")
    // Safeguard 6: known OSC 4 logged as VT100_NOTSUPPORT
    const knownBad = await runSimulatedLook({ treatKnownAsUnsupported: true })
    expect(await checkStatus(knownBad.look, expected)).toBe("probe-todo")
    // Safeguard 7: known OSC 4 missing XTERMCC_SET_RGB log entry
    const knownSilent = await runSimulatedLook({ omitKnownRgbLog: true })
    expect(await checkStatus(knownSilent.look, expected)).toBe("probe-todo")
    // Safeguard 8: made-up unknown OSC missing ST entry
    const missingUnknownSt = await runSimulatedLook({ omitUnknownSt: true })
    expect(await checkStatus(missingUnknownSt.look, expected)).toBe("probe-todo")
    // Safeguard 9: target command missing from debug log
    const missingTarget = await runSimulatedLook({ omitBodies: ["176;terminfo-test"] })
    expect(await checkStatus(missingTarget.look, expected)).toBe("probe-todo")
    // Safeguard 10: fences missing -> log file still deleted even when fences fail
    const dir = makeTempDir()
    const badPath = join(dir, "debuglog.txt")
    writeFileSync(badPath, "iTerm2 version: 3.7.10\nno fences here\n", "utf8")
    const noFenceLook = extractAndDeleteITerm2DebugLogFile(badPath, base.plan, EXE_SHA)
    expect(existsSync(badPath)).toBe(false)
    expect(await checkStatus(noFenceLook, expected)).toBe("probe-todo")
  })

  it("throws loudly and refuses to hide a failed deletion of the raw debug log (@dev/43 repair 1)", async () => {
    const { plan, rawLog } = await runSimulatedLook()
    const dir = makeTempDir()
    const logPath = join(dir, "debuglog.txt")
    writeFileSync(logPath, rawLog, "utf8")

    expect(() =>
      extractAndDeleteITerm2DebugLogFile(logPath, plan, EXE_SHA, () => {
        const err = new Error("EACCES: permission denied, unlink") as NodeJS.ErrnoException
        err.code = "EACCES"
        throw err
      }),
    ).toThrow(/Failed to delete iTerm2 raw debug log.*EACCES/)
    expect(existsSync(logPath)).toBe(true)
  })

  it("records non-ENOENT read errors as unreadable with fixed words (no path or error text) and keeps rows open", async () => {
    const base = await runSimulatedLook()
    const dir = makeTempDir()
    const expected = { appVersion: "3.7.10", executableSha256: EXE_SHA, nonce: base.plan.nonce }

    // Reading a directory triggers EISDIR with the host path in error.message; look must record unreadable with fixed words.
    const unreadableLook = extractAndDeleteITerm2DebugLogFile(dir, base.plan, EXE_SHA, () => {})
    expect(unreadableLook.logFile).toBe("unreadable")
    expect(unreadableLook.note).toBe("iTerm2's private debug log could not be read")
    expect(unreadableLook.entries).toBeUndefined()
    expect(JSON.stringify(unreadableLook)).not.toContain(dir)
    expect(JSON.stringify(unreadableLook)).not.toContain("EISDIR")
    expect(iterm2ParserTraceReading(unreadableLook, ["176;terminfo-test"], expected)).toEqual({
      unavailable: "iTerm2's private debug log could not be read",
    })

    // Missing file stays distinct as absent with fixed words and no host path.
    const missingPath = join(dir, "missing-debuglog.txt")
    const absentLook = extractAndDeleteITerm2DebugLogFile(missingPath, base.plan, EXE_SHA)
    expect(absentLook.logFile).toBe("absent")
    expect(absentLook.note).toBe("iTerm2's private debug log was not found")
    expect(JSON.stringify(absentLook)).not.toContain(dir)
    expect(iterm2ParserTraceReading(absentLook, ["176;terminfo-test"], expected)).toEqual({
      unavailable: "iTerm2's private debug log was not found",
    })
  })
})
