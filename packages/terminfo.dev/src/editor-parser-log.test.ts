/**
 * @failure VS Code's or Cursor's own parser log makes a No out of a run whose OSC 4 or made-up control failed,
 *   whose two endings differ, whose Cursor payload length is wrong, or whose fence never arrived; or leaks unrelated
 *   log lines or machine paths into the record.
 * @level l1
 * @consumer the hosted macOS collector, for VS Code and Cursor only.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { EDITOR_LOG_NOT_HANDLED } from "@terminfo/probe-defs"
import { gradeParserTrace } from "../../probe-defs/src/console-facts.ts"
import {
  editorLogMarkerBase,
  editorParserTraceReading,
  lookAtEditorParserLog,
  parseEditorCsiCommand,
  parseUnknownOscLogEntries,
  type EditorLogAppId,
} from "./editor-parser-log.ts"

const outcome = (result: ReturnType<typeof gradeParserTrace>) => result.observation?.outcome ?? "open"

const SIX_COMMANDS = [
  "22;pointer",
  "176;terminfo-test",
  "440;440;10",
  "666;terminfo-test",
  "777;notify;terminfo;probe",
  "3008;start=a;type=command",
] as const

type LogWireFormat = "vscode" | "cursor"

/** Format one xterm.js Unknown OSC sequence as VS Code (`[obj]`) or Cursor (`["<redacted-json>"]`) writes it. */
function xtermLogOsc(
  identifier: number,
  data: string,
  options: { readonly format?: LogWireFormat; readonly endData?: boolean; readonly splitAt?: number } = {},
): string {
  const { format = "vscode", endData = true, splitAt } = options
  const fmt = (payload: Record<string, unknown>) => {
    if (format === "cursor") {
      const redacted: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(payload)) {
        redacted[key] = typeof value === "string" ? `<${value.length} chars>` : value
      }
      return `2026-12-31 04:34:39.902 [debug] Unknown OSC code:  ${JSON.stringify([JSON.stringify(redacted)])}`
    }
    return `2026-12-31 04:33:54.682 [debug] Unknown OSC code:  ${JSON.stringify([payload])}`
  }
  const chunks = data === "" ? [] : splitAt === undefined ? [data] : [data.slice(0, splitAt), data.slice(splitAt)]
  return [
    fmt({ identifier, action: "START" }),
    ...chunks.map((chunk) => fmt({ identifier, action: "PUT", data: chunk })),
    fmt({ identifier, action: "END", data: endData }),
  ].join("\n")
}

interface FakeEditorOptions {
  readonly appId?: EditorLogAppId
  readonly format?: LogWireFormat
  readonly commands?: readonly string[]
  readonly unknownIds?: ReadonlySet<number>
  readonly belOnlyIds?: ReadonlySet<number>
  readonly dropUnknownControl?: "both" | "st" | "abort"
  readonly dropEmptyUnknownControl?: "both" | "st" | "abort"
  readonly logOsc4AsUnknown?: "bel" | "st"
  readonly color200Stuck?: boolean
  readonly restoreFails?: boolean
  readonly logLevel?: string
  readonly writeLog?: boolean
  readonly lateLogAfterPolls?: number
  readonly failSendAt?: number
  readonly extraLines?: readonly string[]
  readonly corruptTargetPayload?: boolean
  readonly wrongTargetLengthDelta?: number
  readonly brokenCursorJsonFor?: number
}

async function runFakeEditor(options: FakeEditorOptions = {}) {
  const {
    appId = "com.microsoft.VSCode",
    format = appId === "cursor" ? "cursor" : "vscode",
    commands = ["22;pointer", "176;terminfo-test"],
    unknownIds = new Set([22, 176, 440, 555, 666, 777, 3008]),
    belOnlyIds = new Set<number>(),
    dropUnknownControl,
    dropEmptyUnknownControl,
    logOsc4AsUnknown,
    color200Stuck = false,
    restoreFails = false,
    logLevel = "debug",
    writeLog = true,
    lateLogAfterPolls = 0,
    failSendAt,
    extraLines = [],
    corruptTargetPayload = false,
    wrongTargetLengthDelta = 0,
    brokenCursorJsonFor,
  } = options

  const nonce = "deadbeef"
  const markerBase = editorLogMarkerBase(nonce)
  const root = mkdtempSync(join(tmpdir(), "terminfo-editor-log-test-"))
  const launchRunId = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
  const prefix = appId === "com.microsoft.VSCode" ? "vscode" : "cursor"
  const logDir = join(root, `${prefix}-${launchRunId}`, "logs", "20261231T043408")
  mkdirSync(logDir, { recursive: true })
  const logPath = join(logDir, "terminal.log")

  let color200 = "rgb:0000/0000/0000"
  const sent: string[] = []
  const logLines: string[] = [
    "2026-12-31 04:33:32.837 [warning] task queue exceeded allotted deadline by 21ms []",
    "2026-12-31 04:33:32.900 [debug] private-path-secret /Users/operator/secret-project []",
    xtermLogOsc(9999, "before-fence-unrelated", { format }),
    ...extraLines,
  ]
  const flushLog = () => {
    if (writeLog) writeFileSync(logPath, `${logLines.join("\n")}\n`, "utf8")
  }
  let sendCount = 0
  let polls = 0

  try {
    const look = await lookAtEditorParserLog({
      appId,
      nonce,
      commands,
      editorRunDirectory: root,
      launchRunId,
      logLevel,
      waitMs: 400,
      pollMs: 10,
      ...(lateLogAfterPolls > 0 && {
        readLogs: () => {
          polls++
          return polls > lateLogAfterPolls ? [`${logLines.join("\n")}\n`] : [""]
        },
      }),
      send: async (output) => {
        sent.push(output)
        sendCount++
        if (failSendAt !== undefined && sendCount === failSendAt) {
          throw new Error("editor did not answer")
        }
        const match = /^\x1b\](\d+)(?:;([\s\S]*?))?(\x07|\x1b\\)$/.exec(output)
        if (!match) return
        const id = Number(match[1])
        const data = match[2] ?? ""
        const isSt = match[3] === "\x1b\\"
        if (id === 4) {
          if (!color200Stuck) {
            const rgb = /^200;(rgb:[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2})$/.exec(data)?.[1]
            if (rgb) color200 = rgb.replace(/([0-9a-f]{2})/g, "$1$1")
          }
          if ((logOsc4AsUnknown === "bel" && !isSt) || (logOsc4AsUnknown === "st" && isSt)) {
            logLines.push(xtermLogOsc(4, data, { format }))
          }
          flushLog()
          return
        }
        if (id === 104) {
          if (!restoreFails) color200 = "rgb:0000/0000/0000"
          logLines.push(xtermLogOsc(8888, "after-fence-unrelated", { format }))
          flushLog()
          return
        }
        if (id === markerBase && data === nonce) {
          if (dropUnknownControl === "both") {
            flushLog()
            return
          }
          if (dropUnknownControl === "st" && isSt) {
            flushLog()
            return
          }
          logLines.push(xtermLogOsc(id, data, { format, endData: dropUnknownControl !== "abort" }))
          flushLog()
          return
        }
        if (id === markerBase - 1 && data === "") {
          if (dropEmptyUnknownControl === "both") {
            flushLog()
            return
          }
          if (dropEmptyUnknownControl === "st" && isSt) {
            flushLog()
            return
          }
          logLines.push(xtermLogOsc(id, "", { format, endData: dropEmptyUnknownControl !== "abort" }))
          flushLog()
          return
        }
        // Per-run numeric fences (`markerBase + 1 + k`) are always unknown to xterm.js.
        if (id > markerBase && id < markerBase + 100) {
          logLines.push(xtermLogOsc(id, data, { format }))
          flushLog()
          return
        }
        if (unknownIds.has(id)) {
          if (belOnlyIds.has(id) && isSt) {
            flushLog()
            return
          }
          if (brokenCursorJsonFor === id) {
            logLines.push('2026-12-31 04:34:40.168 [debug] Unknown OSC code:  ["{broken json"]')
            flushLog()
            return
          }
          let loggedData = corruptTargetPayload ? `${data}-wrong` : data
          if (wrongTargetLengthDelta > 0) loggedData += "x".repeat(wrongTargetLengthDelta)
          const splitAt = id === 176 ? 4 : undefined
          logLines.push(xtermLogOsc(id, loggedData, { format, splitAt }))
          // Inject an unrelated OSC inside our fence window to prove filtering drops it.
          if (id === 22 && !isSt) logLines.push(xtermLogOsc(5555, "inside-fence-unrelated", { format }))
        }
        flushLog()
      },
      queryColor200: async () => color200,
    })
    return { look, sent, root, color200, markerBase }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("parseUnknownOscLogEntries", () => {
  test("parses real VS Code 52901641434 lines as readable text entries", () => {
    const realVscodeLines = [
      '2026-12-31 04:33:54.682 [debug] Unknown OSC code:  [{"identifier":7779,"action":"START"}]',
      '2026-12-31 04:33:54.682 [debug] Unknown OSC code:  [{"identifier":7779,"action":"PUT","data":"97c666a3608633f565233ac72e1d98b8-m0"}]',
      '2026-12-31 04:33:54.682 [debug] Unknown OSC code:  [{"identifier":7779,"action":"END","data":true}]',
    ].join("\n")
    expect(parseUnknownOscLogEntries(realVscodeLines).entries).toEqual([
      { identifier: 7779, match: "text", data: "97c666a3608633f565233ac72e1d98b8-m0", completed: true },
    ])
  })

  test("parses real Cursor 52901693803 redacted lines as length entries", () => {
    const realCursorLines = [
      '2026-12-31 04:34:39.902 [debug] Unknown OSC code:  ["{\\"identifier\\":7779,\\"action\\":\\"<5 chars>\\"}"]',
      '2026-12-31 04:34:39.902 [debug] Unknown OSC code:  ["{\\"identifier\\":7779,\\"action\\":\\"<3 chars>\\",\\"data\\":\\"<35 chars>\\"}"]',
      '2026-12-31 04:34:39.902 [debug] Unknown OSC code:  ["{\\"identifier\\":7779,\\"action\\":\\"<3 chars>\\",\\"data\\":true}"]',
      '2026-12-31 04:34:40.168 [debug] Unknown OSC code:  ["{\\"identifier\\":22,\\"action\\":\\"<5 chars>\\"}"]',
      '2026-12-31 04:34:40.168 [debug] Unknown OSC code:  ["{\\"identifier\\":22,\\"action\\":\\"<3 chars>\\",\\"data\\":\\"<7 chars>\\"}"]',
      '2026-12-31 04:34:40.168 [debug] Unknown OSC code:  ["{\\"identifier\\":22,\\"action\\":\\"<3 chars>\\",\\"data\\":true}"]',
    ].join("\n")
    expect(parseUnknownOscLogEntries(realCursorLines).entries).toEqual([
      { identifier: 7779, match: "length", dataLength: 35, completed: true },
      { identifier: 22, match: "length", dataLength: 7, completed: true },
    ])
  })

  test("sums chunked PUT entries in both VS Code and Cursor forms and tracks aborted END", () => {
    const text = [
      "2026-12-31 04:33:32.837 [warning] unrelated line []",
      xtermLogOsc(777, "notify;title;body", { format: "vscode", splitAt: 6 }),
      xtermLogOsc(3008, "start=a;type=command", { format: "cursor", splitAt: 8 }),
      xtermLogOsc(440, "aborted", { format: "cursor", endData: false }),
    ].join("\n")
    expect(parseUnknownOscLogEntries(text).entries).toEqual([
      { identifier: 777, match: "text", data: "notify;title;body", completed: true },
      { identifier: 3008, match: "length", dataLength: "start=a;type=command".length, completed: true },
      { identifier: 440, match: "length", dataLength: "aborted".length, completed: false },
    ])
  })

  test("leaves bare objects, multi-entry lists, and broken/non-object JSON strings inside lists unread", () => {
    const invalid = [
      // Bare object (not a 1-element list)
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  {"identifier":22,"action":"START"}',
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  {"identifier":22,"action":"END","data":true}',
      // Multi-entry list
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  [{"identifier":22,"action":"START"}, "extra"]',
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  [{"identifier":22,"action":"END","data":true}, "extra"]',
      // Multi-entry string list
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  ["{\\"identifier\\":22,\\"action\\":\\"<5 chars>\\"}", "extra"]',
      // Broken JSON text inside 1-element list
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  ["{not-json"]',
      // Non-object JSON text inside 1-element list
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  ["42"]',
      '2026-12-31 04:34:00.000 [debug] Unknown OSC code:  ["[]"]',
      // Empty list
      "2026-12-31 04:34:00.000 [debug] Unknown OSC code:  []",
    ].join("\n")
    const parsed = parseUnknownOscLogEntries(invalid)
    expect(parsed.unknownOscLineCount).toBe(9)
    expect(parsed.entries).toEqual([])
  })
})

describe("lookAtEditorParserLog and editorParserTraceReading", () => {
  test.each<[EditorLogAppId, LogWireFormat, "text" | "length"]>([
    ["com.microsoft.VSCode", "vscode", "text"],
    ["cursor", "cursor", "length"],
  ])(
    "decides all six rows Unsupported for %s (%s -> payloadMatch=%s) with unique numeric fences and no paths",
    async (appId, format, expectedMatch) => {
      const { look, root, color200, markerBase } = await runFakeEditor({
        appId,
        format,
        commands: SIX_COMMANDS,
      })
      expect(color200).toBe("rgb:0000/0000/0000")
      expect(look.logSwitch).toEqual(["--log", "debug"])
      expect(look.logLevel).toBe("debug")
      expect(look.logFile).toBe("terminal.log")
      expect(look.payloadMatch).toBe(expectedMatch)
      expect(look.known?.markerBase).toBe(markerBase)
      expect(look.known?.effect).toBe(true)

      // Every fence slot uses a distinct numeric OSC id far above known OSC numbers.
      const fenceIds = new Set(look.slots?.flatMap((s) => [s.belStart, s.belEnd, s.stStart, s.stEnd]))
      expect(fenceIds.size).toBe(SIX_COMMANDS.length * 2 + 1)
      for (const id of fenceIds) expect(id).toBeGreaterThanOrEqual(60_000)

      const serialized = JSON.stringify(look)
      expect(serialized).not.toContain(root)
      expect(serialized).not.toContain("private-path-secret")
      expect(serialized).not.toContain("before-fence-unrelated")
      expect(serialized).not.toContain("after-fence-unrelated")
      expect(serialized).not.toContain("inside-fence-unrelated")

      for (const cmd of SIX_COMMANDS) {
        const graded = gradeParserTrace(editorParserTraceReading(look, [cmd]))
        expect(outcome(graded)).toBe("unsupported")
        expect(graded.note).toBe(EDITOR_LOG_NOT_HANDLED)
      }
    },
  )

  test.each<[EditorLogAppId, LogWireFormat, "text" | "length"]>([
    ["com.microsoft.VSCode", "vscode", "text"],
    ["cursor", "cursor", "length"],
  ])(
    "decides empty-body OSC 555 Unsupported for %s (%s -> payloadMatch=%s) using a matching empty-body made-up control",
    async (appId, format, expectedMatch) => {
      const { look, sent, markerBase } = await runFakeEditor({
        appId,
        format,
        commands: ["555"],
      })
      const emptyUnknownId = markerBase - 1
      expect(sent).toContain(`\x1b]${emptyUnknownId}\x07`)
      expect(sent).toContain(`\x1b]${emptyUnknownId}\x1b\\`)
      expect(sent).toContain("\x1b]555\x07")
      expect(sent).toContain("\x1b]555\x1b\\")
      expect(look.payloadMatch).toBe(expectedMatch)
      expect(look.emptyUnknownSlot?.id).toBe(emptyUnknownId)
      const graded = gradeParserTrace(editorParserTraceReading(look, ["555"]))
      expect(outcome(graded)).toBe("unsupported")
      expect(graded.note).toBe(EDITOR_LOG_NOT_HANDLED)
    },
  )

  test.each<"both" | "st" | "abort">(["both", "st", "abort"])(
    "keeps OSC 555 open when the empty-body made-up control fails (%s), even if the content-bearing control passed",
    async (mode) => {
      for (const [appId, format] of [
        ["com.microsoft.VSCode", "vscode"],
        ["cursor", "cursor"],
      ] as const) {
        const { look } = await runFakeEditor({
          appId,
          format,
          commands: ["22;pointer", "555"],
          dropEmptyUnknownControl: mode,
        })
        // Content-bearing control passed so OSC 22 still decides Unsupported, while empty OSC 555 MUST stay open.
        expect(outcome(gradeParserTrace(editorParserTraceReading(look, ["22;pointer"])))).toBe("unsupported")
        const osc555 = gradeParserTrace(editorParserTraceReading(look, ["555"]))
        expect(outcome(osc555)).toBe("open")
        expect(osc555.note).toMatch(/made-up command/)
      }
    },
  )

  test("stays open in Cursor length mode when the OSC number matches but the redacted length is wrong", async () => {
    const { look } = await runFakeEditor({
      appId: "cursor",
      format: "cursor",
      commands: ["22;pointer"],
      wrongTargetLengthDelta: 1,
    })
    expect(look.payloadMatch).toBe("length")
    const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
    expect(outcome(graded)).toBe("open")
    expect(graded.note).toMatch(/lacks OSC 22;pointer/)
  })

  test("stays open in Cursor mode when the target entry contains broken JSON text inside the list", async () => {
    const { look } = await runFakeEditor({
      appId: "cursor",
      format: "cursor",
      commands: ["22;pointer"],
      brokenCursorJsonFor: 22,
    })
    // Broken JSON line is unread, so slot has no entry for 22 -> looks handled -> never decides No.
    const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
    expect(outcome(graded)).toBe("open")
  })

  test("waits for a late-flushing terminal.log until the final fence arrives", async () => {
    const { look } = await runFakeEditor({ appId: "cursor", format: "cursor", lateLogAfterPolls: 3 })
    expect(look.payloadMatch).toBe("length")
    const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
    expect(outcome(graded)).toBe("unsupported")
  })

  test("stays open when the known OSC 4 control fails to change color 200", async () => {
    const { look } = await runFakeEditor({ color200Stuck: true })
    expect(look.known?.effect).toBe(false)
    const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
    expect(outcome(graded)).toBe("open")
    expect(graded.note).toMatch(/VS Code's own log doesn't show its known command/)
  })

  test("stays open when OSC 104 fails to restore color 200", async () => {
    const { look } = await runFakeEditor({ restoreFails: true })
    expect(look.known?.effect).toBe(false)
    expect(outcome(gradeParserTrace(editorParserTraceReading(look, ["22;pointer"])))).toBe("open")
  })

  test.each<"bel" | "st">(["bel", "st"])(
    "stays open when the known OSC 4 control is itself logged as unknown (%s)",
    async (ending) => {
      const { look } = await runFakeEditor({ logOsc4AsUnknown: ending })
      const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
      expect(outcome(graded)).toBe("open")
      expect(graded.note).toMatch(/known command/)
    },
  )

  test.each<"both" | "st" | "abort">(["both", "st", "abort"])(
    "stays open when the made-up unknown control fails (%s)",
    async (mode) => {
      const { look } = await runFakeEditor({ dropUnknownControl: mode })
      const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
      expect(outcome(graded)).toBe("open")
      expect(graded.note).toMatch(/made-up command/)
    },
  )

  test("stays open when a target command is logged with BEL only, not logged, or payload mismatches", async () => {
    const belOnly = await runFakeEditor({ belOnlyIds: new Set([22]) })
    const gBelOnly = gradeParserTrace(editorParserTraceReading(belOnly.look, ["22;pointer"]))
    expect(outcome(gBelOnly)).toBe("open")
    expect(gBelOnly.note).toMatch(/FAIL .* BEL and OK/)

    const handled = await runFakeEditor({ unknownIds: new Set() })
    const gHandled = gradeParserTrace(editorParserTraceReading(handled.look, ["22;pointer"]))
    expect(outcome(gHandled)).toBe("open")
    expect(gHandled.note).toMatch(/VS Code handles OSC 22;pointer/)

    const badPayload = await runFakeEditor({ corruptTargetPayload: true })
    const gBadPayload = gradeParserTrace(editorParserTraceReading(badPayload.look, ["22;pointer"]))
    expect(outcome(gBadPayload)).toBe("open")
    expect(gBadPayload.note).toMatch(/lacks OSC 22;pointer/)
  })

  test("returns unavailable (open) with redacted shape when terminal.log has unparseable Unknown OSC lines", async () => {
    const look = await lookAtEditorParserLog({
      appId: "com.microsoft.VSCode",
      nonce: "deadbeef",
      commands: ["22;pointer"],
      editorRunDirectory: undefined,
      launchRunId: undefined,
      logLevel: "debug",
      waitMs: 50,
      pollMs: 10,
      readLogs: () => ['2026-12-31 02:44:46.500 [debug] Unknown OSC code:  weird-format "secret-text"'],
      send: async () => {},
      queryColor200: async () => "rgb:0000/0000/0000",
    })
    expect(look.entries).toBeUndefined()
    expect(look.shape).toEqual(['Unknown OSC code:  weird-format "<len:11>"'])
    expect(JSON.stringify(look)).not.toContain("secret-text")
    const graded = gradeParserTrace(editorParserTraceReading(look, ["22;pointer"]))
    expect(outcome(graded)).toBe("open")
    expect(graded.note).toMatch(/no parser log from VS Code/)
  })

  test("returns unavailable (open) when terminal.log or editorRunDirectory is absent", async () => {
    const noFile = await runFakeEditor({ writeLog: false })
    expect(noFile.look.logFile).toBe("absent")
    expect(outcome(gradeParserTrace(editorParserTraceReading(noFile.look, ["22;pointer"])))).toBe("open")

    const noDir = await lookAtEditorParserLog({
      appId: "cursor",
      nonce: "deadbeef",
      commands: ["22;pointer"],
      editorRunDirectory: undefined,
      launchRunId: "abc",
      send: async () => {},
      queryColor200: async () => undefined,
    })
    expect(noDir.note).toMatch(/no private editor run directory/)
    expect(outcome(gradeParserTrace(editorParserTraceReading(noDir, ["22;pointer"])))).toBe("open")
  })

  test("restores palette index 200 via OSC 104 even if sending fails mid-run", async () => {
    const sent: string[] = []
    let color200 = "rgb:0000/0000/0000"
    await expect(
      lookAtEditorParserLog({
        appId: "com.microsoft.VSCode",
        nonce: "deadbeef",
        commands: ["22;pointer"],
        editorRunDirectory: undefined,
        launchRunId: undefined,
        logLevel: "debug",
        readLogs: () => [],
        send: async (output) => {
          sent.push(output)
          if (output.startsWith("\x1b]4;200;rgb:11/22/33")) {
            color200 = "rgb:1111/2222/3333"
            return
          }
          if (output === "\x1b]104;200\x07") {
            color200 = "rgb:0000/0000/0000"
            return
          }
          if (output.startsWith("\x1b]22;pointer")) throw new Error("write failed")
        },
        queryColor200: async () => color200,
      }),
    ).rejects.toThrow("write failed")
    expect(sent.at(-1)).toBe("\x1b]104;200\x07")
    expect(color200).toBe("rgb:0000/0000/0000")
  })
})

describe("Piece 129 C12: VS Code & Cursor CSI parser log (DECSACE CSI 2 * x)", () => {
  function xtermLogCsi(identifier: string, params: readonly number[], format: LogWireFormat): string {
    if (format === "cursor") {
      const redacted = { identifier: `<${identifier.length} chars>`, params }
      return `2026-12-31 04:34:39.902 [debug] Unknown CSI code:  ${JSON.stringify([JSON.stringify(redacted)])}`
    }
    return `2026-12-31 04:33:54.682 [debug] Unknown CSI code:  ${JSON.stringify([{ identifier, params }])}`
  }

  async function runCsiEditor(options: {
    readonly appId: EditorLogAppId
    readonly format?: LogWireFormat
    readonly logKnownCsi?: boolean
    readonly unknownCsiLines?: readonly string[]
    readonly targetCsiLines?: readonly string[]
  }) {
    const format: LogWireFormat = options.format ?? (options.appId === "cursor" ? "cursor" : "vscode")
    const nonce = "deadbeef"
    const markerBase = editorLogMarkerBase(nonce)
    let color200 = "rgb:0000/0000/0000"
    const logLines: string[] = [xtermLogCsi("*x", [2], format)]

    const look = await lookAtEditorParserLog({
      appId: options.appId,
      nonce,
      commands: ["CSI 2 * x"],
      editorRunDirectory: undefined,
      launchRunId: undefined,
      logLevel: "debug",
      waitMs: 100,
      pollMs: 10,
      readLogs: () => [`${logLines.join("\n")}\n`],
      send: async (output) => {
        if (output === "\x1b[0m") {
          if (options.logKnownCsi) logLines.push(xtermLogCsi("m", [0], format))
          return
        }
        if (output === "\x1b[9999*z") {
          const lines = options.unknownCsiLines ?? [xtermLogCsi("*z", [9999], format)]
          logLines.push(...lines)
          return
        }
        if (output === "\x1b[2*x") {
          const lines = options.targetCsiLines ?? [xtermLogCsi("*x", [2], format)]
          logLines.push(...lines)
          return
        }
        const oscMatch = /^\x1b\](\d+)(?:;([\s\S]*?))?(\x07|\x1b\\)$/.exec(output)
        if (!oscMatch) return
        const id = Number(oscMatch[1])
        const data = oscMatch[2] ?? ""
        if (id === 4) {
          const rgb = /^200;(rgb:[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2})$/.exec(data)?.[1]
          if (rgb) color200 = rgb.replace(/([0-9a-f]{2})/g, "$1$1")
          return
        }
        if (id === 104) {
          color200 = "rgb:0000/0000/0000"
          return
        }
        if (id === markerBase || (id > markerBase && id < markerBase + 100)) {
          logLines.push(xtermLogOsc(id, data, { format }))
        }
      },
      queryColor200: async () => color200,
    })
    return { look, graded: gradeParserTrace(editorParserTraceReading(look, ["CSI 2 * x"])) }
  }

  test("parseEditorCsiCommand parses CSI 2 * x, CSI 0 m, CSI 9999 * z and rejects OSC strings", () => {
    expect(parseEditorCsiCommand("CSI 2 * x")).toEqual({
      body: "CSI 2 * x",
      sequence: "\x1b[2*x",
      identifier: "*x",
      params: [2],
    })
    expect(parseEditorCsiCommand("CSI 0 m")).toEqual({
      body: "CSI 0 m",
      sequence: "\x1b[0m",
      identifier: "m",
      params: [0],
    })
    expect(parseEditorCsiCommand("22;pointer")).toBeUndefined()
  })

  test("VS Code text log grades DECSACE unsupported when controls and single *x [2] line match", async () => {
    const { look, graded } = await runCsiEditor({ appId: "com.microsoft.VSCode" })
    expect(look.payloadMatch).toBe("text")
    expect(outcome(graded)).toBe("unsupported")
    expect(graded.note).toBe(EDITOR_LOG_NOT_HANDLED)
  })

  test("Cursor length log grades DECSACE unsupported ONLY when exactly one 2-letter params [2] line sits between OSC fences", async () => {
    const good = await runCsiEditor({ appId: "cursor" })
    expect(good.look.payloadMatch).toBe("length")
    expect(outcome(good.graded)).toBe("unsupported")
    expect(good.graded.note).toBe(EDITOR_LOG_NOT_HANDLED)

    // 0 unknown CSI lines -> Open (handled / missing).
    const zero = await runCsiEditor({ appId: "cursor", targetCsiLines: [] })
    expect(outcome(zero.graded)).toBe("open")

    // 2 unknown CSI lines between the two OSC fences -> Open (even when one matches <2 chars> + [2]).
    const two = await runCsiEditor({
      appId: "cursor",
      targetCsiLines: [xtermLogCsi("*x", [2], "cursor"), xtermLogCsi("?q", [1], "cursor")],
    })
    expect(outcome(two.graded)).toBe("open")

    // Wrong letter count (<3 chars> or <1 chars>) -> Open.
    const threeLetters = await runCsiEditor({
      appId: "cursor",
      targetCsiLines: [xtermLogCsi("*$x", [2], "cursor")],
    })
    expect(outcome(threeLetters.graded)).toBe("open")

    // Wrong params ([0] or [2, 0]) -> Open.
    const wrongParams = await runCsiEditor({
      appId: "cursor",
      targetCsiLines: [xtermLogCsi("*x", [2, 0], "cursor")],
    })
    expect(outcome(wrongParams.graded)).toBe("open")

    // Known CSI control logged unknown -> Open.
    const badKnown = await runCsiEditor({ appId: "cursor", logKnownCsi: true })
    expect(outcome(badKnown.graded)).toBe("open")

    // Made-up CSI control missing or doubled -> Open.
    const missingUnknown = await runCsiEditor({ appId: "cursor", unknownCsiLines: [] })
    expect(outcome(missingUnknown.graded)).toBe("open")
    const doubledUnknown = await runCsiEditor({
      appId: "cursor",
      unknownCsiLines: [xtermLogCsi("*z", [9999], "cursor"), xtermLogCsi("*z", [9999], "cursor")],
    })
    expect(outcome(doubledUnknown.graded)).toBe("open")
  })

  test("VS Code stays open on wrong identifier, doubled lines, or mixed text/length mode and redacts unexpected identifiers", async () => {
    const wrongIdent = await runCsiEditor({
      appId: "com.microsoft.VSCode",
      targetCsiLines: [xtermLogCsi("*y", [2], "vscode")],
    })
    expect(outcome(wrongIdent.graded)).toBe("open")
    expect(JSON.stringify(wrongIdent.look)).not.toContain("*y")

    const doubled = await runCsiEditor({
      appId: "com.microsoft.VSCode",
      targetCsiLines: [xtermLogCsi("*x", [2], "vscode"), xtermLogCsi("*x", [2], "vscode")],
    })
    expect(outcome(doubled.graded)).toBe("open")

    const mixedMode = await runCsiEditor({
      appId: "com.microsoft.VSCode",
      targetCsiLines: [xtermLogCsi("*x", [2], "cursor")],
    })
    expect(outcome(mixedMode.graded)).toBe("open")
  })
})
