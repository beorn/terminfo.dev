/**
 * @failure VS Code's or Cursor's own parser log makes a No out of a run whose OSC 4 or made-up 7779 control failed,
 *   whose two endings differ, or whose fence never arrived; or leaks unrelated log lines or machine paths into the record.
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
  editorParserTraceReading,
  lookAtEditorParserLog,
  parseUnknownOscLogEntries,
  type EditorLogAppId,
} from "./editor-parser-log.ts"

const outcome = (result: ReturnType<typeof gradeParserTrace>) => result.observation?.outcome ?? "open"

/** Format one xterm.js Unknown OSC sequence as VS Code's terminalLogService writes it (array-wrapped args). */
function xtermLogOsc(
  identifier: number,
  data: string,
  options: { readonly arrayWrapped?: boolean; readonly endData?: boolean; readonly splitAt?: number } = {},
): string {
  const { arrayWrapped = true, endData = true, splitAt } = options
  const fmt = (payload: object) =>
    `2026-12-31 02:44:46.500 [debug] Unknown OSC code:  ${JSON.stringify(arrayWrapped ? [payload] : payload)}`
  const chunks = splitAt === undefined ? [data] : [data.slice(0, splitAt), data.slice(splitAt)]
  return [
    fmt({ identifier, action: "START" }),
    ...chunks.map((chunk) => fmt({ identifier, action: "PUT", data: chunk })),
    fmt({ identifier, action: "END", data: endData }),
  ].join("\n")
}

interface FakeEditorOptions {
  readonly appId?: EditorLogAppId
  readonly commands?: readonly string[]
  readonly unknownIds?: ReadonlySet<number>
  readonly belOnlyIds?: ReadonlySet<number>
  readonly dropUnknownControl?: "both" | "st" | "abort"
  readonly logOsc4AsUnknown?: "bel" | "st"
  readonly color200Stuck?: boolean
  readonly restoreFails?: boolean
  readonly arrayWrapped?: boolean
  readonly logLevel?: string
  readonly writeLog?: boolean
  readonly lateLogAfterPolls?: number
  readonly failSendAt?: number
  readonly extraLines?: readonly string[]
  readonly corruptTargetPayload?: boolean
}

async function runFakeEditor(options: FakeEditorOptions = {}) {
  const {
    appId = "com.microsoft.VSCode",
    commands = ["22;pointer", "176;terminfo-test"],
    unknownIds = new Set([7779, 22, 176]),
    belOnlyIds = new Set<number>(),
    dropUnknownControl,
    logOsc4AsUnknown,
    color200Stuck = false,
    restoreFails = false,
    arrayWrapped = true,
    logLevel = "debug",
    writeLog = true,
    lateLogAfterPolls = 0,
    failSendAt,
    extraLines = [],
    corruptTargetPayload = false,
  } = options

  const root = mkdtempSync(join(tmpdir(), "terminfo-editor-log-test-"))
  const launchRunId = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
  const prefix = appId === "com.microsoft.VSCode" ? "vscode" : "cursor"
  const logDir = join(root, `${prefix}-${launchRunId}`, "logs", "20261231T024438")
  mkdirSync(logDir, { recursive: true })
  const logPath = join(logDir, "terminal.log")

  let color200 = "rgb:0000/0000/0000"
  const sent: string[] = []
  const logLines: string[] = [
    "2026-12-31 02:44:45.577 [warning] task queue exceeded allotted deadline by 34ms []",
    "2026-12-31 02:44:45.600 [debug] private-path-secret /Users/operator/secret-project []",
    xtermLogOsc(9999, "before-fence-unrelated"),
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
      nonce: "deadbeef",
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
            logLines.push(xtermLogOsc(4, data, { arrayWrapped }))
          }
          flushLog()
          return
        }
        if (id === 104) {
          if (!restoreFails) color200 = "rgb:0000/0000/0000"
          // Simulate trailing unrelated noise after our final fence.
          logLines.push(xtermLogOsc(8888, "after-fence-unrelated"))
          flushLog()
          return
        }
        if (id === 7779 && data === "deadbeef") {
          if (dropUnknownControl === "both") {
            flushLog()
            return
          }
          if (dropUnknownControl === "st" && isSt) {
            flushLog()
            return
          }
          logLines.push(xtermLogOsc(7779, data, { arrayWrapped, endData: dropUnknownControl !== "abort" }))
          flushLog()
          return
        }
        if (unknownIds.has(id)) {
          if (belOnlyIds.has(id) && isSt) {
            flushLog()
            return
          }
          const loggedData = id !== 7779 && corruptTargetPayload ? `${data}-wrong` : data
          const splitAt = id === 176 ? 4 : undefined
          logLines.push(xtermLogOsc(id, loggedData, { arrayWrapped, splitAt }))
          // Inject an unrelated OSC inside our fence window to prove filtering drops it.
          if (id === 22 && !isSt) logLines.push(xtermLogOsc(5555, "inside-fence-unrelated"))
        }
        flushLog()
      },
      queryColor200: async () => color200,
    })
    return { look, sent, root, color200 }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("parseUnknownOscLogEntries", () => {
  test("reconstructs START, chunked PUT and END lines in both array-wrapped and object forms", () => {
    const text = [
      "2026-12-31 02:44:45.577 [warning] unrelated line []",
      xtermLogOsc(777, "notify;title;body", { arrayWrapped: true, splitAt: 6 }),
      xtermLogOsc(3008, "start=a;type=command", { arrayWrapped: false }),
      xtermLogOsc(440, "aborted", { endData: false }),
    ].join("\n")
    const parsed = parseUnknownOscLogEntries(text)
    expect(parsed.entries).toEqual([
      { identifier: 777, data: "notify;title;body", completed: true },
      { identifier: 3008, data: "start=a;type=command", completed: true },
      { identifier: 440, data: "aborted", completed: false },
    ])
  })
})

describe("lookAtEditorParserLog and editorParserTraceReading", () => {
  test.each<EditorLogAppId>(["com.microsoft.VSCode", "cursor"])(
    "decides Unsupported with the shared card sentence for %s, keeping only fenced entries and no paths",
    async (appId) => {
      const { look, root, color200 } = await runFakeEditor({ appId })
      expect(color200).toBe("rgb:0000/0000/0000")
      expect(look.logSwitch).toEqual(["--log", "debug"])
      expect(look.logLevel).toBe("debug")
      expect(look.logFile).toBe("terminal.log")
      expect(look.known?.effect).toBe(true)
      const serialized = JSON.stringify(look)
      expect(serialized).not.toContain(root)
      expect(serialized).not.toContain("private-path-secret")
      expect(serialized).not.toContain("before-fence-unrelated")
      expect(serialized).not.toContain("after-fence-unrelated")
      expect(serialized).not.toContain("inside-fence-unrelated")

      const reading = editorParserTraceReading(look, ["22;pointer"])
      const graded = gradeParserTrace(reading)
      expect(outcome(graded)).toBe("unsupported")
      expect(graded.note).toBe(EDITOR_LOG_NOT_HANDLED)

      const chunkedReading = editorParserTraceReading(look, ["176;terminfo-test"])
      expect(outcome(gradeParserTrace(chunkedReading))).toBe("unsupported")
    },
  )

  test("waits for a late-flushing terminal.log until the final fence arrives", async () => {
    const { look } = await runFakeEditor({ lateLogAfterPolls: 3, arrayWrapped: false })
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
    "stays open when the made-up 7779 control fails (%s)",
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

    const handled = await runFakeEditor({ unknownIds: new Set([7779]) })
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
    let calls = 0
    await expect(
      lookAtEditorParserLog({
        appId: "com.microsoft.VSCode",
        nonce: "deadbeef",
        commands: ["22;pointer"],
        editorRunDirectory: undefined,
        launchRunId: undefined,
        readLogs: () => [],
        waitMs: 50,
        pollMs: 10,
        send: async (output) => {
          sent.push(output)
          calls++
          if (output.startsWith("\x1b]4;200;")) color200 = "rgb:1111/2222/3333"
          if (output === "\x1b]104;200\x07") {
            color200 = "rgb:0000/0000/0000"
            return
          }
          if (calls === 4) throw new Error("send failed mid-run")
        },
        queryColor200: async () => color200,
      }),
    ).rejects.toThrow("send failed mid-run")
    expect(sent).toContain("\x1b]104;200\x07")
    expect(color200).toBe("rgb:0000/0000/0000")
  })
})
