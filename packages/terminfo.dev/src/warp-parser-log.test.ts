/**
 * @failure Warp's ANSI debug-log reader misparses log lines, leaks non-whitelisted log content, grades No when any
 *   control/ending/position-answer/fence fails, grades 133 A/B/P as Yes or No, or decides OSC 7 from the log.
 * @level l1
 * @consumer Piece 62 — Warp macOS ANSI debug-log reader (`RUST_LOG=warp_terminal::model::ansi=debug`).
 * @testonly none
 */
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test, vi } from "vitest"
import {
  TRACED_COMMANDS,
  WARP_DEBUG_LOG_PROBES,
  WARP_LOG_NOT_HANDLED,
  WARP_LOG_SWITCH,
  WARP_SEMANTIC_PROMPTS_NOT_HANDLED,
} from "@terminfo/probe-defs"
import { gradeParserTrace } from "../../probe-defs/src/console-facts.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"
import {
  extractWarpParserLogLook,
  lookAtWarpParserLog,
  parseWarpAnsiLogEntries,
  parseWarpCsiCommand,
  parseWarpUnhandledParams,
  warpLogMarkerBase,
  warpParserTraceReading,
  type WarpParserLogLook,
} from "./warp-parser-log.ts"

/** Simulate Warp's `crates/warp_terminal/src/model/ansi/mod.rs` `osc_dispatch` and `csi_dispatch` debug logging. */
function simulateWarpOscLog(
  sentSequences: readonly string[],
  opts?: {
    readonly style?: "stderr-color" | "file-release" | "file-debug-target"
    readonly dropPredicate?: (body: string, terminator: "BEL" | "ST") => boolean
    readonly markOsc2Unhandled?: boolean
    readonly handleUnknown133Z?: boolean
    readonly handleUnknown7999?: boolean
    readonly drop133A?: boolean
    readonly drop133B?: boolean
    readonly drop133P?: boolean
    readonly markKnownCsiUnhandled?: boolean
    readonly handleUnknownIntermediateCsi?: boolean
    readonly handleUnknownSgrCsi?: boolean
    readonly dropCsiBodies?: ReadonlySet<string>
    readonly injectPrivacyNoise?: boolean
  },
): string {
  const style = opts?.style ?? "stderr-color"
  const lines: string[] = []
  const formatLine = (msg: string, target = "warp_terminal::model::ansi"): string => {
    if (style === "stderr-color") {
      return `12:34:56.789 \x1b[32m[DEBUG]\x1b[0m ${msg}`
    }
    if (style === "file-debug-target") {
      return `2026-12-31T19:30:00Z [DEBUG] [${target}] ${msg}`
    }
    return `2026-12-31T19:30:00Z [DEBUG] ${msg}`
  }

  if (opts?.injectPrivacyNoise) {
    lines.push("12:34:55.000 \x1b[34m[INFO]\x1b[0m Received Preexec hook command=sudo secret-before-fence")
    lines.push(
      "12:34:55.100 \x1b[34m[INFO]\x1b[0m Loaded account token Bearer warp_secret_tok_outside /Users/alice/private.pem",
    )
    lines.push(formatLine("[unhandled osc_dispatch]: [[133],[C],] at line 813"))
    lines.push(formatLine("[Unhandled CSI] action='x', params=[2], intermediates=[42]"))
  }

  for (const seq of sentSequences) {
    const csiMatch = /^\x1b\[([0-9;:]*)([\x20-\x2f]*)([\x40-\x7e])$/.exec(seq)
    if (csiMatch) {
      const params = csiMatch[1] ?? ""
      const interStr = csiMatch[2] ?? ""
      const action = csiMatch[3]!
      const intermediates = [...interStr].map((ch) => ch.charCodeAt(0))
      const body = `CSI ${params}${interStr ? ` ${interStr}` : ""} ${action}`.replace(/\s+/g, " ")
      if (opts?.injectPrivacyNoise) {
        lines.push(formatLine("[Unhandled CSI] action='q', params=[777], intermediates=[36]"))
      }
      if (opts?.dropCsiBodies?.has(body)) continue
      if (seq === "\x1b[0m") {
        if (opts?.markKnownCsiUnhandled) {
          lines.push(formatLine(`[Unhandled CSI] action='m', params=[0], intermediates=[]`))
        }
        continue
      }
      if (seq === "\x1b[9999*z" && opts?.handleUnknownIntermediateCsi) continue
      if (seq === "\x1b[9999m" && opts?.handleUnknownSgrCsi) continue
      lines.push(
        formatLine(
          `[Unhandled CSI] action='${action}', params=[${params}], intermediates=[${intermediates.join(", ")}]`,
        ),
      )
      continue
    }
    const match = /^\x1b\]([^\x07\x1b]+)(\x07|\x1b\\)$/.exec(seq)
    if (!match) continue
    const body = match[1]!
    const terminator = match[2] === "\x07" ? "BEL" : "ST"

    if (opts?.injectPrivacyNoise) {
      lines.push(
        "12:34:56.800 \x1b[34m[INFO]\x1b[0m user_path=/Users/alice/inside-fence/secret.key auth=Bearer_tok_999",
      )
      lines.push(formatLine("[unhandled osc_dispatch]: [[9999],[unsolicited_secret_payload],] at line 813"))
      if (style === "file-debug-target") {
        lines.push(formatLine("[unhandled osc_dispatch]: [[133],[C],] at line 813", "warp_app::other"))
      }
    }

    if (opts?.dropPredicate?.(body, terminator)) continue
    const params = body.split(";")
    const formatParams = (ps: readonly string[]) => ps.map((p) => `[${p}],`).join("")

    if (params[0] === "2") {
      if (opts?.markOsc2Unhandled) {
        lines.push(formatLine(`[unhandled osc_dispatch]: [${formatParams(params)}] at line 813`))
      }
      continue
    }
    if (params[0] === "133") {
      if (params[1] === "A") {
        if (!opts?.drop133A) lines.push(formatLine("Received prompt marker: StartPrompt { kind: Initial }"))
        continue
      }
      if (params[1] === "B") {
        if (!opts?.drop133B) lines.push(formatLine("Received prompt marker: EndPrompt"))
        continue
      }
      if (params[1] === "P") {
        if (!opts?.drop133P) lines.push(formatLine("Received prompt marker: StartPrompt { kind: Initial }"))
        continue
      }
      if (params[1] === "Z" && opts?.handleUnknown133Z) {
        lines.push(formatLine("Received prompt marker: StartPrompt { kind: Initial }"))
        continue
      }
      lines.push(formatLine(`[unhandled osc_dispatch]: [${formatParams(params)}] at line 813`))
      continue
    }
    if (params[0] === "7999" && opts?.handleUnknown7999) {
      continue
    }
    lines.push(formatLine(`[unhandled osc_dispatch]: [${formatParams(params)}] at line 813`))
  }

  if (opts?.injectPrivacyNoise) {
    lines.push("12:34:59.000 \x1b[34m[INFO]\x1b[0m Post-run private command=ssh prod-secret-host")
  }
  return lines.join("\n") + "\n"
}

const ALL_WARP_TARGETS = [...new Set(WARP_DEBUG_LOG_PROBES.flatMap((id) => TRACED_COMMANDS[id] ?? []))]

const DECIDABLE_NO_PROBES = [
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.semantic-prompts",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc633-p",
  "extensions.osc-633-vscode",
  "extensions.osc440-audio",
  "extensions.osc555-flash",
  "extensions.osc5522-clipboard",
  // #34529 Piece 128 B2: Warp osc_dispatch has no arm for 176, 3008, or 666.
  "extensions.osc176-app-id",
  "extensions.osc3008-context",
  "extensions.osc666-termprop",
  // #34529 Piece 129 C11: Warp csi_dispatch logs [Unhandled CSI] for DECSACE (CSI 2 * x) and SGR 59 (CSI 59 m).
  "editing.decsace",
  "sgr.underline-color-reset",
] as const

const PROMPT_MARKER_OPEN_PROBES = ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-p"] as const

// #34529 Piece 133: silent OSC queries whose own probe already returns Unsupported (query_reply) and whose
// command is also read from Warp's own ANSI debug log in the same run.
const QUERY_AND_LOG_PROBES = [
  "extensions.osc17-highlight-bg",
  "extensions.osc19-highlight-fg",
  "extensions.osc21-kitty-color",
  "extensions.osc99-kitty-notify",
  "extensions.osc701-locale",
  "extensions.osc7770-font-size",
  "extensions.osc7777-font-window-size",
] as const

describe("Warp ANSI debug-log parsing and privacy", () => {
  test("WARP_DEBUG_LOG_PROBES covers the 18 No rows + 3 prompt-marker rows + 7 query-and-log rows and excludes OSC 7", () => {
    expect(WARP_DEBUG_LOG_PROBES).toHaveLength(28)
    for (const id of [...DECIDABLE_NO_PROBES, ...PROMPT_MARKER_OPEN_PROBES, ...QUERY_AND_LOG_PROBES]) {
      expect(WARP_DEBUG_LOG_PROBES).toContain(id)
    }
    expect(WARP_DEBUG_LOG_PROBES).not.toContain("extensions.osc7-cwd")
    // OSC 5522 sends only the MIME-list query (base64 "."), never a write or clipboard payload.
    expect(TRACED_COMMANDS["extensions.osc5522-clipboard"]).toEqual(["5522;type=read;Lg=="])
    expect(TRACED_COMMANDS["extensions.osc17-highlight-bg"]).toEqual(["17;?"])
    expect(TRACED_COMMANDS["extensions.osc19-highlight-fg"]).toEqual(["19;?"])
    expect(TRACED_COMMANDS["extensions.osc21-kitty-color"]).toEqual(["21;foreground=?"])
    expect(TRACED_COMMANDS["extensions.osc99-kitty-notify"]).toEqual(["99;i=terminfo:p=?;"])
    expect(TRACED_COMMANDS["extensions.osc701-locale"]).toEqual(["701;?"])
    expect(TRACED_COMMANDS["extensions.osc7770-font-size"]).toEqual(["7770;?"])
    expect(TRACED_COMMANDS["extensions.osc7777-font-window-size"]).toEqual(["7777;?"])
  })

  test("parseWarpUnhandledParams parses exact bracketed parameter lists and rejects malformed text", () => {
    expect(parseWarpUnhandledParams("[133],[C],")).toEqual(["133", "C"])
    expect(parseWarpUnhandledParams("[555],")).toEqual(["555"])
    expect(parseWarpUnhandledParams("[633],[E],[ls -la],[nonce123],")).toEqual(["633", "E", "ls -la", "nonce123"])
    expect(parseWarpUnhandledParams("[21],[foreground=?],")).toEqual(["21", "foreground=?"])
    expect(parseWarpUnhandledParams("[99],[i=terminfo:p=?],[],")).toEqual(["99", "i=terminfo:p=?", ""])
    expect(parseWarpUnhandledParams("")).toBeUndefined()
    expect(parseWarpUnhandledParams("[133];[C]")).toBeUndefined()
    expect(parseWarpUnhandledParams("[133")).toBeUndefined()
  })

  test("parseWarpAnsiLogEntries handles colored stderr, release file, and debug-target lines while dropping noise", () => {
    const raw = [
      "12:00:00.001 \x1b[32m[DEBUG]\x1b[0m [unhandled osc_dispatch]: [[133],[C],] at line 813",
      "2026-12-31T19:30:00Z [DEBUG] Received prompt marker: StartPrompt { kind: Initial }",
      "2026-12-31T19:30:01Z [DEBUG] [warp_terminal::model::ansi] Received prompt marker: EndPrompt",
      "2026-12-31T19:30:02Z [DEBUG] [warp_app::other] [unhandled osc_dispatch]: [[555],] at line 813",
      "2026-12-31T19:30:03Z [INFO] Received Preexec hook secret-cmd",
    ].join("\n")

    const parsed = parseWarpAnsiLogEntries(raw)
    expect(parsed.entries).toEqual([
      { kind: "unhandled", params: ["133", "C"] },
      { kind: "prompt-marker", marker: "StartPrompt { kind: Initial }" },
      { kind: "prompt-marker", marker: "EndPrompt" },
    ])
  })

  test("extracts ONLY fenced whitelisted entries, never leaks user commands/paths/tokens, and deletes raw stderr file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-warp-log-test-"))
    const rawLogPath = join(dir, "warp-stderr.log")
    const sent: string[] = []
    try {
      const look = await lookAtWarpParserLog({
        nonce: "nonce-privacy-1",
        commands: ALL_WARP_TARGETS,
        logSwitch: WARP_LOG_SWITCH,
        rawLogPath,
        send: async (output) => {
          sent.push(output)
          writeFileSync(rawLogPath, simulateWarpOscLog(sent, { style: "stderr-color", injectPrivacyNoise: true }))
          return true
        },
        waitMs: 500,
        pollMs: 10,
      })

      expect(existsSync(rawLogPath)).toBe(false)
      expect(look.logFile).toBe("stderr")
      expect(look.logSwitch).toBe(WARP_LOG_SWITCH)
      expect(look.entries?.length).toBeGreaterThan(0)

      const serialized = JSON.stringify(look)
      expect(serialized).not.toContain("secret-before-fence")
      expect(serialized).not.toContain("warp_secret_tok_outside")
      expect(serialized).not.toContain("inside-fence")
      expect(serialized).not.toContain("Bearer_tok_999")
      expect(serialized).not.toContain("unsolicited_secret_payload")
      expect(serialized).not.toContain("prod-secret-host")
      expect(serialized).not.toContain(rawLogPath)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("unlinks raw stderr file even when fences are missing, and throws loudly on non-ENOENT unlink failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-warp-unlink-test-"))
    const rawLogPath = join(dir, "warp-stderr.log")
    try {
      writeFileSync(rawLogPath, "12:00:00.000 [INFO] unrelated startup log\n")
      const look = await lookAtWarpParserLog({
        nonce: "nonce-no-fences",
        commands: ["133;C"],
        logSwitch: WARP_LOG_SWITCH,
        rawLogPath,
        send: async () => true,
        waitMs: 40,
        pollMs: 10,
      })
      expect(existsSync(rawLogPath)).toBe(false)
      expect(look.entries).toBeUndefined()
      expect(look.note).toMatch(/fence markers/)

      await expect(
        lookAtWarpParserLog({
          nonce: "nonce-unlink-fail",
          commands: ["133;C"],
          logSwitch: WARP_LOG_SWITCH,
          rawLogPath,
          send: async () => true,
          removeRawLog: () => {
            throw Object.assign(new Error(`EACCES: permission denied, unlink '${rawLogPath}'`), { code: "EACCES" })
          },
          waitMs: 20,
          pollMs: 10,
        }),
      ).rejects.toThrow(/^Warp's private debug log couldn't be removed$/)

      // Another failure to read is recorded as unreadable (distinct from absent) with fixed words and no path or errno.
      const unread = await lookAtWarpParserLog({
        nonce: "nonce-unread",
        commands: ["133;C"],
        logSwitch: WARP_LOG_SWITCH,
        rawLogPath,
        readRawLog: () => {
          throw Object.assign(new Error(`EACCES: permission denied, open '${rawLogPath}'`), { code: "EACCES" })
        },
        send: async () => true,
        waitMs: 20,
        pollMs: 10,
      })
      expect(unread.logFile).toBe("unreadable")
      expect(unread.note).toBe("Warp's private debug log could not be read")
      expect(unread.entries).toBeUndefined()
      expect(JSON.stringify(unread)).not.toContain(dir)
      expect(JSON.stringify(unread)).not.toContain("EACCES")
      expect(warpParserTraceReading(unread, ["133;C"])).toMatchObject({
        unavailable: "Warp's private debug log could not be read",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("Warp ANSI debug-log grading rules (Rules 1-5)", () => {
  async function runSimulatedLook(
    commands: readonly string[],
    opts?: Parameters<typeof simulateWarpOscLog>[1] & {
      readonly logSwitch?: string
      readonly failPositionAt?: number
    },
  ): Promise<WarpParserLogLook> {
    const sent: string[] = []
    let count = 0
    return lookAtWarpParserLog({
      nonce: "nonce-grade-1",
      commands,
      logSwitch: opts && "logSwitch" in opts ? opts.logSwitch : WARP_LOG_SWITCH,
      send: async (output) => {
        count += 1
        sent.push(output)
        return opts?.failPositionAt !== undefined ? count !== opts.failPositionAt : true
      },
      readRawLog: () => simulateWarpOscLog(sent, opts),
      waitMs: 100,
      pollMs: 10,
    })
  }

  test.each(["stderr-color", "file-release", "file-debug-target"] as const)(
    "grades all 13 No rows unsupported and keeps 133 A/B/P open with recorded log markers (%s)",
    async (style) => {
      const look = await runSimulatedLook(ALL_WARP_TARGETS, {
        style,
        injectPrivacyNoise: true,
      })

      const ownedSpy = vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
      vi.stubEnv("TERMINFO_SENTINEL_GRACE_MS", "1")
      const origWrite = process.stdout.write
      process.stdout.write = ((chunk: string | Uint8Array) => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        if (text.includes("\x1b[6n")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
        } else if (text.includes("\x1b[?2026$p\x1b[c")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?2026;2$y\x1b[?62c")))
        } else if (text.includes("\x1b[c")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62c")))
        }
        return true
      }) as typeof process.stdout.write
      try {
        const batch = await runProbeBatch({
          ids: [...WARP_DEBUG_LOG_PROBES],
          subject: { kind: "term", id: "warp", version: "v0.2026.12.09.08.19.stable_01", os: "macos" },
          ownedTerminal: {
            kind: "disposable",
            appPid: 4242,
            hostedAppId: "warp",
            geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
            geometrySource: "fixture",
            summary: "warp fixture",
            readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
            dispose: async () => {},
          } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
          readParserTrace: async (cmds) => warpParserTraceReading(look, cmds, { nonce: "nonce-grade-1" }),
        })

        for (const id of DECIDABLE_NO_PROBES) {
          const row = batch.results.find((r) => r.featureId === id)
          expect(row, id).toBeDefined()
          expect(row!.status, id).toBe("unsupported")
          const expectedNote =
            id === "extensions.semantic-prompts" ? WARP_SEMANTIC_PROMPTS_NOT_HANDLED : WARP_LOG_NOT_HANDLED
          if (id === "sgr.underline-color-reset") expect(row!.reason, id).toContain(expectedNote)
          else expect(row!.reason, id).toBe(expectedNote)
          expect(row!.reason, id).toContain(WARP_LOG_SWITCH)
        }

        for (const id of PROMPT_MARKER_OPEN_PROBES) {
          const row = batch.results.find((r) => r.featureId === id)
          expect(row, id).toBeDefined()
          expect(row!.status, id).toBe("probe-todo")
          const response = batch.rawReplies[`${id}.callbackResponse`] ?? ""
          expect(response, id).toContain(WARP_LOG_SWITCH)
          expect(response, id).toContain(id === "extensions.osc133-b" ? "EndPrompt" : "StartPrompt { kind: Initial }")
        }

        for (const id of QUERY_AND_LOG_PROBES) {
          const row = batch.results.find((r) => r.featureId === id)
          expect(row, id).toBeDefined()
          expect(row!.status, id).toBe("unsupported")
          const reading = warpParserTraceReading(look, TRACED_COMMANDS[id]!, { nonce: "nonce-grade-1" })
          const graded = gradeParserTrace(reading)
          expect(graded.observation?.outcome, id).toBe("unsupported")
          expect(graded.note, id).toBe(WARP_LOG_NOT_HANDLED)
        }

        // OSC 7 is NOT decided by Warp's debug log even when the log ran in the same session.
        const osc7Reading = warpParserTraceReading(look, TRACED_COMMANDS["extensions.osc7-cwd"]!, {
          nonce: "nonce-grade-1",
        })
        expect("unavailable" in osc7Reading).toBe(true)
      } finally {
        process.stdout.write = origWrite
        vi.unstubAllEnvs()
        ownedSpy.mockRestore()
      }
    },
  )

  test("stays Open whenever any control, ending, position answer, fence, or logSwitch fails", async () => {
    const cases: Array<[string, Promise<WarpParserLogLook>]> = [
      ["logSwitch absent", runSimulatedLook(["133;C"], { logSwitch: undefined })],
      ["133;A prompt marker missing", runSimulatedLook(["133;C"], { drop133A: true })],
      ["OSC 2 marked unhandled", runSimulatedLook(["133;C"], { markOsc2Unhandled: true })],
      ["133;Z handled instead of unhandled", runSimulatedLook(["133;C"], { handleUnknown133Z: true })],
      ["OSC 7999 missing", runSimulatedLook(["133;C"], { handleUnknown7999: true })],
      [
        "target BEL line missing",
        runSimulatedLook(["133;C"], { dropPredicate: (b, t) => b === "133;C" && t === "BEL" }),
      ],
      ["target ST line missing", runSimulatedLook(["133;C"], { dropPredicate: (b, t) => b === "133;C" && t === "ST" })],
      ["CSI 6 n position answer missing", runSimulatedLook(["133;C"], { failPositionAt: 5 })],
    ]

    for (const [label, lookPromise] of cases) {
      const look = await lookPromise
      const reading = warpParserTraceReading(look, ["133;C"], { nonce: "nonce-grade-1" })
      const graded = gradeParserTrace(reading)
      expect(graded.observation?.outcome ?? "open", label).toBe("open")
      expect(graded.notTested, label).toBeDefined()
    }

    for (const ending of ["BEL", "ST"] as const) {
      const look = await runSimulatedLook(["5522;type=read;Lg=="], {
        dropPredicate: (b, t) => b === "5522;type=read;Lg==" && t === ending,
      })
      const graded = gradeParserTrace(warpParserTraceReading(look, ["5522;type=read;Lg=="], { nonce: "nonce-grade-1" }))
      expect(graded.observation?.outcome ?? "open", `5522 missing ${ending}`).toBe("open")
      expect(graded.notTested, `5522 missing ${ending}`).toBeDefined()
    }
  })

  test("Rule 3: semantic-prompts requires A and B taken AND C and D unhandled; osc-633-vscode requires A, C and D unhandled", async () => {
    // Missing 133;B prompt marker -> semantic-prompts stays Open and NEVER emits the Rule 3 sentence.
    const missingB = await runSimulatedLook(["133;A", "133;B", "133;C", "133;D;0"], { drop133B: true })
    const semMissingB = gradeParserTrace(
      warpParserTraceReading(missingB, TRACED_COMMANDS["extensions.semantic-prompts"]!, { nonce: "nonce-grade-1" }),
    )
    expect(semMissingB.observation?.outcome ?? "open").toBe("open")
    expect(semMissingB.notTested).toBeDefined()
    expect(semMissingB.note).not.toContain("Warp reads the marks for the prompt")

    // Missing 133;D -> semantic-prompts stays Open.
    const missingD = await runSimulatedLook(["133;A", "133;B", "133;C", "133;D;0"], {
      dropPredicate: (b) => b === "133;D;0",
    })
    const semMissingD = gradeParserTrace(
      warpParserTraceReading(missingD, TRACED_COMMANDS["extensions.semantic-prompts"]!, { nonce: "nonce-grade-1" }),
    )
    expect(semMissingD.observation?.outcome ?? "open").toBe("open")
    expect(semMissingD.notTested).toBeDefined()

    // osc-633-vscode: 633 A, C, D all unhandled -> No even if 633 B was absent.
    const acdOnly = await runSimulatedLook(["633;A", "633;C", "633;D;0"])
    const vscodeNo = gradeParserTrace(
      warpParserTraceReading(acdOnly, TRACED_COMMANDS["extensions.osc-633-vscode"]!, { nonce: "nonce-grade-1" }),
    )
    expect(vscodeNo.observation?.outcome).toBe("unsupported")
    expect(vscodeNo.note).toBe(WARP_LOG_NOT_HANDLED)

    // osc-633-vscode: missing 633;C -> Open.
    const missing633C = await runSimulatedLook(["633;A", "633;B", "633;C", "633;D;0"], {
      dropPredicate: (b) => b === "633;C",
    })
    const vscodeOpen = gradeParserTrace(
      warpParserTraceReading(missing633C, TRACED_COMMANDS["extensions.osc-633-vscode"]!, { nonce: "nonce-grade-1" }),
    )
    expect(vscodeOpen.observation?.outcome ?? "open").toBe("open")
    expect(vscodeOpen.notTested).toBeDefined()
  })

  test.each(["133;A", "133;B", "133;P"])("OSC %s stays open even where the log calls it unhandled", async (body) => {
    const look = await runSimulatedLook(["133;A", "133;B", "133;P", "133;C"])
    const slot = look.slots!.find((one) => one.body === body)!
    const inside = (fence: { id: number; label: string }) =>
      look.entries!.findIndex((entry) => entry.kind === "unhandled" && entry.params[1] === fence.label)
    // Warp's line for this command, turned into "unhandled" at both endings; the controls stay as they were.
    const entries = [...look.entries!]
    for (const start of [slot.belStart, slot.stStart])
      entries[inside(start) + 1] = { kind: "unhandled", params: slot.params }
    const graded = gradeParserTrace(warpParserTraceReading({ ...look, entries }, [body], { nonce: "nonce-grade-1" }))
    expect(graded.observation?.outcome ?? "open").toBe("open")
    expect(JSON.stringify(graded)).toContain("although its source takes it")
  })

  test("the prompt set stays open where the log calls all four marks unhandled, although the control's A was taken", async () => {
    const set = TRACED_COMMANDS["extensions.semantic-prompts"]!
    const look = await runSimulatedLook([...set])
    const entries = [...look.entries!]
    for (const slot of look.slots!)
      for (const start of [slot.belStart, slot.stStart]) {
        const fence = entries.findIndex((entry) => entry.kind === "unhandled" && entry.params[1] === start.label)
        entries[fence + 1] = { kind: "unhandled", params: slot.params }
      }
    // A replay of the stored look reads the same: nothing for the grader, so never a No.
    const reading = warpParserTraceReading(JSON.parse(JSON.stringify({ ...look, entries })), set, {
      nonce: "nonce-grade-1",
    })
    expect(reading.unavailable).toContain("A and B taken with both endings")
    const graded = gradeParserTrace(reading)
    expect(graded.observation?.outcome ?? "open").toBe("open")
    expect(graded.notTested).toBeDefined()
  })

  test("extractWarpParserLogLook stays Open when outer fences are reversed or missing", () => {
    const base = warpLogMarkerBase("nonce-rev")
    const startFence = { id: base + 1, label: "nonce-rev-m0" }
    const finalFence = { id: base + 2, label: "nonce-rev-m1" }
    const plan = {
      nonce: "nonce-rev",
      markerBase: base,
      logSwitch: WARP_LOG_SWITCH,
      startFence,
      finalFence,
      fences: [startFence, finalFence],
      controls: {
        osc133A: {
          body: "133;A",
          params: ["133", "A"],
          belStart: startFence,
          belEnd: finalFence,
          stStart: startFence,
          stEnd: finalFence,
        },
        osc2: {
          belBody: "2;a",
          belParams: ["2", "a"],
          stBody: "2;b",
          stParams: ["2", "b"],
          belStart: startFence,
          belEnd: finalFence,
          stStart: startFence,
          stEnd: finalFence,
        },
        osc133Z: {
          body: "133;Z",
          params: ["133", "Z"],
          belStart: startFence,
          belEnd: finalFence,
          stStart: startFence,
          stEnd: finalFence,
        },
        osc7999: {
          body: "7999",
          params: ["7999"],
          belStart: startFence,
          belEnd: finalFence,
          stStart: startFence,
          stEnd: finalFence,
        },
      },
      slots: [],
      positionAnswersOk: true,
      positionAnswerCount: 2,
    }
    const reversedLog = [
      `12:00:00.001 [DEBUG] [unhandled osc_dispatch]: [[${finalFence.id}],[${finalFence.label}],] at line 813`,
      `12:00:00.002 [DEBUG] [unhandled osc_dispatch]: [[${startFence.id}],[${startFence.label}],] at line 813`,
    ].join("\n")
    const look = extractWarpParserLogLook(reversedLog, plan, "stderr")
    expect(look.entries).toBeUndefined()
    expect(look.note).toMatch(/fence markers/)
  })

  test("Piece 97 Part B: real caller with both Warp appDeclarations and debug log grades 133 A/B/P Untestable while keeping semantic-prompts No", async () => {
    const look = await runSimulatedLook(
      [...TRACED_COMMANDS["extensions.semantic-prompts"]!, ...TRACED_COMMANDS["extensions.osc133-p"]!],
      { style: "stderr-color", injectPrivacyNoise: true },
    )
    const subject = {
      kind: "term" as const,
      id: "warp",
      version: "v0.2026.12.09.08.19.stable_01",
      os: "macos" as const,
    }
    const ownedSpy = vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[6n")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      else if (text.includes("\x1b[c")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62c")))
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: [
          "extensions.osc133-a",
          "extensions.osc133-b",
          "extensions.osc133-c",
          "extensions.osc133-d",
          "extensions.osc133-p",
          "extensions.semantic-prompts",
        ],
        subject,
        appDeclarations: appSemanticDeclarations(subject),
        ownedTerminal: {
          kind: "disposable",
          appPid: 4242,
          hostedAppId: "warp",
          geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
          geometrySource: "fixture",
          summary: "warp fixture",
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
          dispose: async () => {},
        } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
        readParserTrace: async (cmds) => warpParserTraceReading(look, cmds, { nonce: "nonce-grade-1" }),
      })

      for (const id of PROMPT_MARKER_OPEN_PROBES) {
        const row = batch.results.find((r) => r.featureId === id)
        expect(row, id).toMatchObject({ status: "untestable" })
        expect(row!.reason, id).toContain(
          "Warp reads this mark only in the shell's own prompt, not from a running program.",
        )
        expect(row!.reason, id).toContain("727a73297312")
        expect(row!.reason, id).toContain("7c3f1f9e7850")
        expect(batch.ungradedDiagnostics[id], id).toBeUndefined()
        // Debug-log evidence stays recorded in callbackResponse while declaration decides Untestable.
        expect(batch.rawReplies[`${id}.callbackResponse`], id).toContain(WARP_LOG_SWITCH)
      }
      // semantic-prompts still reads A & B taken from the log and stays Unsupported (No) by C & D.
      expect(batch.results.find((r) => r.featureId === "extensions.semantic-prompts")).toMatchObject({
        status: "unsupported",
        reason: WARP_SEMANTIC_PROMPTS_NOT_HANDLED,
      })
      for (const id of ["extensions.osc133-c", "extensions.osc133-d"] as const) {
        expect(batch.results.find((r) => r.featureId === id)).toMatchObject({
          status: "unsupported",
          reason: WARP_LOG_NOT_HANDLED,
        })
      }
    } finally {
      process.stdout.write = origWrite
      ownedSpy.mockRestore()
    }
  })

  test("Piece 98 #1: ops-53086335801 with pixel capture + advancing CPR + appDeclarations grades 133 A/B/P Untestable with log reading kept and zero screenshotRef/collision faults", async () => {
    const look = await runSimulatedLook(
      [
        ...TRACED_COMMANDS["extensions.osc133-a"]!,
        ...TRACED_COMMANDS["extensions.osc133-b"]!,
        ...TRACED_COMMANDS["extensions.osc133-p"]!,
        ...TRACED_COMMANDS["extensions.osc5522-clipboard"]!,
      ],
      { style: "stderr-color", injectPrivacyNoise: true },
    )
    const subject = {
      kind: "term" as const,
      id: "warp",
      version: "v0.2026.12.09.08.19.stable_01",
      os: "macos" as const,
    }
    const ownedSpy = vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const origWrite = process.stdout.write
    let cursorCol = 1
    let captureCount = 0
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[H") || text.includes("\x1b[1;1H")) cursorCol = 1
      if (text.includes("X")) cursorCol = 2
      if (text.includes("\x1b[6n")) {
        const reply = `\x1b[1;${cursorCol}R`
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
      } else if (text.includes("\x1b[c")) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62c")))
      }
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-p", "extensions.osc5522-clipboard"],
        subject,
        appDeclarations: appSemanticDeclarations(subject),
        captureGeometry: {
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 624, originX: 17, originY: 46 },
          source: "calibrated-pixel-geometry",
        },
        capture: async (req) => {
          captureCount += 1
          const ref = `sha256:${String(captureCount).padStart(64, "0")}`
          return {
            ref,
            kind: "pixels",
            role: req.role,
            label: req.label,
            capturedAt: Date.now(),
            pixelsDigest: ref,
            regionDigest: "sha256:510671d1c1348783e2a2c6a3e8fca810679f2e21ce8ba68ba326b90cb13c78aa",
            regionRectangle: { x: 17, y: 78, width: 320, height: 48 },
          }
        },
        ownedTerminal: {
          kind: "disposable",
          appPid: 7257,
          hostedAppId: "warp",
          geometryAtGrant: { status: "measured", rows: 39, cols: 123 },
          geometrySource: "fixture",
          summary: "warp ops-53086335801 fixture",
          readGeometry: async () => ({ status: "measured", rows: 39, cols: 123 }),
          dispose: async () => {},
        } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
        readParserTrace: async (cmds) => warpParserTraceReading(look, cmds, { nonce: "nonce-grade-1" }),
      })

      // 133 A/B/P skip the 16-shot boundary picture test because their reviewed declaration + debug log cover them.
      expect(captureCount).toBe(0)
      for (const id of PROMPT_MARKER_OPEN_PROBES) {
        const row = batch.results.find((r) => r.featureId === id)
        expect(row, id).toMatchObject({ status: "untestable" })
        expect(row!.reason, id).toContain("Warp reads this mark only in the shell's own prompt")
        expect(batch.ungradedDiagnostics[id], id).toBeUndefined()
        expect(batch.rawReplies[`${id}.declarationCollision`], id).toBeUndefined()
        // Debug-log reading stays in callbackResponse even when cursorArm's real CPR check advanced 1;1 -> 1;2.
        const saved = batch.rawReplies[`${id}.callbackResponse`]
        expect(saved, id).toContain(WARP_LOG_SWITCH)
        expect(saved, id).toMatch(/StartPrompt|EndPrompt/)
      }
      expect(batch.results.find((r) => r.featureId === "extensions.osc5522-clipboard")).toMatchObject({
        status: "unsupported",
        reason: WARP_LOG_NOT_HANDLED,
      })
    } finally {
      process.stdout.write = origWrite
      ownedSpy.mockRestore()
    }
  })

  test("Piece 98 #1 audit: non-declared Warp prompt-mark row with inconclusive picture + Open debug log carries screenshotRef", async () => {
    const subject = {
      kind: "term" as const,
      id: "warp",
      version: "v0.2026.12.09.08.19.stable_01",
      os: "macos" as const,
    }
    const ownedSpy = vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const origWrite = process.stdout.write
    let captureCount = 0
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[6n")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      else if (text.includes("\x1b[c")) queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62c")))
      return true
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc133-c"],
        subject,
        appDeclarations: appSemanticDeclarations(subject),
        captureGeometry: {
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 624, originX: 17, originY: 46 },
          source: "calibrated-pixel-geometry",
        },
        capture: async (req) => {
          captureCount += 1
          const ref = `sha256:${String(captureCount).padStart(64, "a")}`
          return {
            ref,
            kind: "pixels",
            role: req.role,
            label: req.label,
            capturedAt: Date.now(),
            pixelsDigest: ref,
            regionDigest: "sha256:510671d1c1348783e2a2c6a3e8fca810679f2e21ce8ba68ba326b90cb13c78aa",
            regionRectangle: { x: 17, y: 78, width: 320, height: 48 },
          }
        },
        ownedTerminal: {
          kind: "disposable",
          appPid: 7257,
          hostedAppId: "warp",
          geometryAtGrant: { status: "measured", rows: 39, cols: 123 },
          geometrySource: "fixture",
          summary: "warp fixture",
          readGeometry: async () => ({ status: "measured", rows: 39, cols: 123 }),
          dispose: async () => {},
        } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
        readParserTrace: async () => ({
          source: "Warp",
          known: { body: "133;A & 2", bel: "OK", st: "OK", effect: true },
          unknown: { body: "133;Z & 7999", bel: "FAIL", st: "FAIL" },
          commands: [{ body: "133;C", bel: "OK", st: "OK" }],
        }),
      })
      const row = batch.results.find((r) => r.featureId === "extensions.osc133-c")
      expect(row?.status).toBe("probe-todo")
      expect(row?.reason).not.toContain("requires screenshotRef")
    } finally {
      process.stdout.write = origWrite
      ownedSpy.mockRestore()
    }
  })

  test("Piece 129 C11: CSI log parsing, privacy, controls, and grading for DECSACE (CSI 2 * x) and SGR 59 (CSI 59 m)", async () => {
    expect(parseWarpCsiCommand("CSI 2 * x")).toEqual({
      body: "CSI 2 * x",
      sequence: "\x1b[2*x",
      action: "x",
      params: "2",
      intermediates: [42],
    })
    expect(parseWarpCsiCommand("CSI 59 m")).toEqual({
      body: "CSI 59 m",
      sequence: "\x1b[59m",
      action: "m",
      params: "59",
      intermediates: [],
    })
    expect(parseWarpCsiCommand("176;terminfo-test")).toBeUndefined()

    const parsed = parseWarpAnsiLogEntries(
      [
        "12:00:00.001 \x1b[32m[DEBUG]\x1b[0m [Unhandled CSI] action='x', params=[2], intermediates=[42]",
        "12:00:00.002 \x1b[32m[DEBUG]\x1b[0m [Unhandled CSI] action='m', params=[59], intermediates=[]",
        "2026-12-31T19:30:02Z [DEBUG] [warp_app::other] [Unhandled CSI] action='x', params=[2], intermediates=[42]",
      ].join("\n"),
    )
    expect(parsed.entries).toEqual([
      { kind: "unhandled-csi", action: "x", params: "2", intermediates: [42] },
      { kind: "unhandled-csi", action: "m", params: "59", intermediates: [] },
    ])

    const runCsi = async (
      commands: readonly string[],
      opts?: Parameters<typeof simulateWarpOscLog>[1],
    ): Promise<WarpParserLogLook> => {
      const sent: string[] = []
      return lookAtWarpParserLog({
        nonce: "nonce-csi-1",
        commands,
        logSwitch: WARP_LOG_SWITCH,
        send: async (output) => {
          sent.push(output)
          return true
        },
        readRawLog: () => simulateWarpOscLog(sent, opts),
        waitMs: 100,
        pollMs: 10,
      })
    }

    const look = await runCsi(["CSI 2 * x", "CSI 59 m"], { injectPrivacyNoise: true })
    expect(JSON.stringify(look)).not.toContain("777")
    for (const body of ["CSI 2 * x", "CSI 59 m"]) {
      const graded = gradeParserTrace(warpParserTraceReading(look, [body], { nonce: "nonce-csi-1" }))
      expect(graded.observation?.outcome, body).toBe("unsupported")
      expect(graded.note, body).toBe(WARP_LOG_NOT_HANDLED)
    }

    const badKnown = await runCsi(["CSI 2 * x"], { markKnownCsiUnhandled: true })
    expect(
      gradeParserTrace(warpParserTraceReading(badKnown, ["CSI 2 * x"], { nonce: "nonce-csi-1" })).observation,
    ).toBeUndefined()

    const badInter = await runCsi(["CSI 2 * x"], { handleUnknownIntermediateCsi: true })
    expect(
      gradeParserTrace(warpParserTraceReading(badInter, ["CSI 2 * x"], { nonce: "nonce-csi-1" })).observation,
    ).toBeUndefined()

    const badSgr = await runCsi(["CSI 59 m"], { handleUnknownSgrCsi: true })
    expect(
      gradeParserTrace(warpParserTraceReading(badSgr, ["CSI 59 m"], { nonce: "nonce-csi-1" })).observation,
    ).toBeUndefined()

    const missingTarget = await runCsi(["CSI 2 * x", "CSI 59 m"], {
      dropCsiBodies: new Set(["CSI 2 * x"]),
    })
    expect(
      gradeParserTrace(warpParserTraceReading(missingTarget, ["CSI 2 * x"], { nonce: "nonce-csi-1" })).observation,
    ).toBeUndefined()
    expect(
      gradeParserTrace(warpParserTraceReading(missingTarget, ["CSI 59 m"], { nonce: "nonce-csi-1" })).observation
        ?.outcome,
    ).toBe("unsupported")
  })
})
