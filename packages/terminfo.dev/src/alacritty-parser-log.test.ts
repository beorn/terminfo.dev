/**
 * @failure Alacritty macOS VTE debug-log parsing, fencing, privacy filtering, raw-file cleanup, or grading regresses (#34529 Piece 129).
 * @level l1
 * @consumer Piece 129 macOS Alacritty 0.17.0 OSC 113/114/117/119 debug-log reading.
 * @testonly none
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import {
  ALACRITTY_LOG_NOT_HANDLED,
  ALACRITTY_LOG_SWITCH,
  ALACRITTY_MACOS_DEBUG_LOG_PROBES,
  TRACED_COMMANDS,
} from "@terminfo/probe-defs"
import { gradeParserTrace } from "../../probe-defs/src/console-facts.ts"
import {
  AlacrittyLogLeftBehind,
  alacrittyParserTraceReading,
  lookAtAlacrittyParserLog,
  parseAlacrittyUnhandledParams,
  parseAlacrittyVteLogEntries,
} from "./alacritty-parser-log.ts"

const ALL_ALACRITTY_TARGETS = [...new Set(ALACRITTY_MACOS_DEBUG_LOG_PROBES.flatMap((id) => TRACED_COMMANDS[id] ?? []))]

function formatVteParams(params: readonly string[]): string {
  return params.map((part) => `[${[...part].map((ch) => `'${ch}'`).join("")}],`).join("")
}

function simulateAlacrittyVteLog(
  sentOutputs: readonly string[],
  options: {
    readonly handledCodes?: ReadonlySet<string>
    readonly omitTrailingComma?: boolean
    readonly includeNoise?: boolean
  } = {},
): string {
  const handled = options.handledCodes ?? new Set(["0", "2"])
  const lines: string[] = []
  if (options.includeNoise) {
    lines.push('Created log file at "/var/folders/secret/Alacritty-12345.log"')
    lines.push("[0.001234567s] [INFO ] [alacritty] Welcome to Alacritty")
    lines.push("[0.002345678s] [DEBUG] [alacritty_winit_event] RedrawRequested")
    lines.push(
      "[0.003456789s] [DEBUG] [vte] [unhandled osc_dispatch]: [['9''9''9'],['p''r''i''v''a''t''e'],] at line 1341",
    )
  }
  let seq = 1
  for (const output of sentOutputs) {
    const osc = /^\x1b\]([^\x07\x1b]+)(?:\x07|\x1b\\)$/.exec(output)
    if (!osc) continue
    const params = osc[1]!.split(";")
    if (handled.has(params[0]!)) continue
    let formatted = formatVteParams(params)
    if (options.omitTrailingComma && formatted.endsWith(",")) formatted = formatted.slice(0, -1)
    lines.push(`[${seq}.123456789s] [DEBUG] [vte] [unhandled osc_dispatch]: [${formatted}] at line 1341`)
    seq += 1
  }
  if (options.includeNoise) {
    lines.push("[99.000000000s] [DEBUG] [vte] [unhandled osc_dispatch]: [['8''8''8'],['l''e''a''k'],] at line 1341")
  }
  return lines.join("\n") + "\n"
}

describe("Piece 129: Alacritty macOS VTE debug-log reader", () => {
  test("ALACRITTY_MACOS_DEBUG_LOG_PROBES registers the 4 dynamic-color reset rows", () => {
    expect(ALACRITTY_MACOS_DEBUG_LOG_PROBES).toEqual([
      "extensions.osc113-reset-pointer-fg",
      "extensions.osc114-reset-pointer-bg",
      "extensions.osc117-reset-highlight-bg",
      "extensions.osc119-reset-highlight-fg",
    ])
    expect(ALL_ALACRITTY_TARGETS).toEqual(["113", "114", "117", "119"])
  })

  test("parseAlacrittyUnhandledParams decodes vte quoted-char parameters with or without trailing comma", () => {
    expect(parseAlacrittyUnhandledParams("['1''1''3'],")).toEqual(["113"])
    expect(parseAlacrittyUnhandledParams("['1''1''3']")).toEqual(["113"])
    expect(parseAlacrittyUnhandledParams("['6''0''0''0''1'],['n''o''n''c''e''-''m''0'],")).toEqual([
      "60001",
      "nonce-m0",
    ])
    expect(parseAlacrittyUnhandledParams("[],['a'],")).toEqual(["", "a"])
    expect(parseAlacrittyUnhandledParams("bad")).toBeUndefined()
  })

  test("parseAlacrittyVteLogEntries keeps only [DEBUG] [vte] unhandled osc_dispatch lines", () => {
    const raw = [
      'Created log file at "/var/folders/secret/Alacritty-99.log"',
      "[0.100000000s] [INFO ] [alacritty] Welcome to Alacritty",
      "[0.200000000s] [DEBUG] [alacritty_terminal] [unhandled osc_dispatch]: [['1''1''3'],] at line 1341",
      "[0.300000000s] [DEBUG] [vte] [unhandled osc_dispatch]: [['1''1''3'],] at line 1341",
      "[0.400000000s] [DEBUG] [vte] [unhandled osc_dispatch]: [['1''1''9']] at line 1341",
    ].join("\n")
    const parsed = parseAlacrittyVteLogEntries(raw)
    expect(parsed.matchedLineCount).toBe(2)
    expect(parsed.entries).toEqual([
      { kind: "unhandled", params: ["113"] },
      { kind: "unhandled", params: ["119"] },
    ])
  })

  test("grades OSC 113, 114, 117, and 119 Unsupported, strips unrelated log noise, and unlinks private raw log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-alacritty-log-test-"))
    const rawLogPath = join(dir, "alacritty-stdout.log")
    try {
      const sent: string[] = []
      const look = await lookAtAlacrittyParserLog({
        nonce: "nonce-alacritty-1",
        commands: ALL_ALACRITTY_TARGETS,
        logSwitch: ALACRITTY_LOG_SWITCH,
        rawLogPath,
        send: async (output) => {
          sent.push(output)
          writeFileSync(rawLogPath, simulateAlacrittyVteLog(sent, { includeNoise: true }), "utf8")
          return true
        },
        waitMs: 100,
        pollMs: 5,
      })

      expect(existsSync(rawLogPath)).toBe(false)
      expect(JSON.stringify(look)).not.toContain("secret")
      expect(JSON.stringify(look)).not.toContain("private")
      expect(JSON.stringify(look)).not.toContain("leak")
      expect(JSON.stringify(look)).not.toContain("Alacritty-12345")

      for (const id of ALACRITTY_MACOS_DEBUG_LOG_PROBES) {
        const reading = alacrittyParserTraceReading(look, TRACED_COMMANDS[id]!, { nonce: "nonce-alacritty-1" })
        const graded = gradeParserTrace(reading)
        expect(graded.observation?.outcome, id).toBe("unsupported")
        expect(graded.note, id).toBe(ALACRITTY_LOG_NOT_HANDLED)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("keeps rows Open when switch is off, nonce mismatches, OSC 2 is unhandled, OSC 7999 is missing, or target is handled", async () => {
    const offLook = await lookAtAlacrittyParserLog({
      nonce: "nonce-off",
      commands: ["113"],
      logSwitch: undefined,
      send: async () => true,
    })
    expect(
      gradeParserTrace(alacrittyParserTraceReading(offLook, ["113"], { nonce: "nonce-off" })).observation,
    ).toBeUndefined()

    const sentBadKnown: string[] = []
    const badKnownLook = await lookAtAlacrittyParserLog({
      nonce: "nonce-bad-known",
      commands: ["113"],
      logSwitch: ALACRITTY_LOG_SWITCH,
      send: async (output) => {
        sentBadKnown.push(output)
        return true
      },
      readRawLog: () => simulateAlacrittyVteLog(sentBadKnown, { handledCodes: new Set() }),
      waitMs: 50,
      pollMs: 5,
    })
    expect(
      gradeParserTrace(alacrittyParserTraceReading(badKnownLook, ["113"], { nonce: "nonce-bad-known" })).observation,
    ).toBeUndefined()

    const sentHandled: string[] = []
    const handledLook = await lookAtAlacrittyParserLog({
      nonce: "nonce-handled",
      commands: ["113"],
      logSwitch: ALACRITTY_LOG_SWITCH,
      send: async (output) => {
        sentHandled.push(output)
        return true
      },
      readRawLog: () => simulateAlacrittyVteLog(sentHandled, { handledCodes: new Set(["2", "113"]) }),
      waitMs: 50,
      pollMs: 5,
    })
    expect(
      gradeParserTrace(alacrittyParserTraceReading(handledLook, ["113"], { nonce: "nonce-handled" })).observation,
    ).toBeUndefined()
    expect(
      gradeParserTrace(alacrittyParserTraceReading(handledLook, ["113"], { nonce: "wrong-nonce" })).observation,
    ).toBeUndefined()
  })

  test("records read errors as unreadable (distinct from absent) with fixed words and keeps all four rows Open", async () => {
    const look = await lookAtAlacrittyParserLog({
      nonce: "nonce-read-err",
      commands: ALL_ALACRITTY_TARGETS,
      logSwitch: ALACRITTY_LOG_SWITCH,
      send: async () => true,
      readRawLog: () => {
        const err = new Error(
          "EACCES: permission denied, open '/private/tmp/secret/alacritty-stdout.log'",
        ) as NodeJS.ErrnoException
        err.code = "EACCES"
        throw err
      },
      waitMs: 50,
      pollMs: 5,
    })

    expect(look.logFile).toBe("unreadable")
    expect(look.note).toBe("Alacritty's private debug log could not be read")
    expect(JSON.stringify(look)).not.toContain("secret")
    expect(JSON.stringify(look)).not.toContain("EACCES")

    for (const id of ALACRITTY_MACOS_DEBUG_LOG_PROBES) {
      const reading = alacrittyParserTraceReading(look, TRACED_COMMANDS[id]!, { nonce: "nonce-read-err" })
      const graded = gradeParserTrace(reading)
      expect(graded.observation, id).toBeUndefined()
    }
  })

  test("throws fixed-word AlacrittyLogLeftBehind with zero path/system text when raw-log unlink fails", async () => {
    const secretPath = "/private/tmp/secret-user-path/alacritty-stdout.log"
    await expect(
      lookAtAlacrittyParserLog({
        nonce: "nonce-unlink",
        commands: ["113"],
        logSwitch: undefined,
        rawLogPath: secretPath,
        removeRawLog: () => {
          const err = new Error(`EPERM: cannot unlink ${secretPath}`) as NodeJS.ErrnoException
          err.code = "EPERM"
          throw err
        },
        send: async () => true,
      }),
    ).rejects.toThrow(AlacrittyLogLeftBehind)

    try {
      await lookAtAlacrittyParserLog({
        nonce: "nonce-unlink-2",
        commands: ["113"],
        logSwitch: undefined,
        rawLogPath: secretPath,
        removeRawLog: () => {
          const err = new Error(`EPERM: cannot unlink ${secretPath}`) as NodeJS.ErrnoException
          err.code = "EPERM"
          throw err
        },
        send: async () => true,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(AlacrittyLogLeftBehind)
      expect((error as Error).message).toBe("Alacritty's private debug log couldn't be removed")
      expect((error as Error).message).not.toContain("secret-user-path")
      expect((error as Error).message).not.toContain("EPERM")
    }
  })
})
