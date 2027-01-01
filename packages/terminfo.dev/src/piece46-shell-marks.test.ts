/**
 * Tests for Piece 46 Step 1: VS Code, Cursor, and iTerm2 shell marks graded by state (#34529, @cpo/term Dec 31 07:59).
 *
 * Exercises the real caller (`runProbeBatch` -> `readAppSemanticState` -> `gradeAppSemanticState`):
 * - iTerm2 133;P: Yes when a new prompt mark stands on the command's line at two different lines, 133;Z sets none,
 *   history is unchanged, with note "iTerm2 marks whole lines; the column wasn't tested."; No stays strict; every
 *   safeguard mutation stays Open/Invalid.
 * - VS Code & Cursor 133-a/633-a/133-p/133-b/633-b: Yes when A/P reaches Medium (omitted & 9999 stay Low, twin works)
 *   or B starts execution (omitted & 9999 start none, twin works), with note "The column wasn't tested."; No stays
 *   strict; every safeguard mutation stays Open.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  readAppSemanticState,
  readITermPromptMarks,
  type ITermPromptMark,
  type ITermPromptRead,
} from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const RUN_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

// ---------------------------------------------------------------------------
// 1. iTerm2 OSC 133;P
// ---------------------------------------------------------------------------
interface ITerm133POpts {
  readonly pSetsMark?: boolean
  readonly pOnlyFirstLine?: boolean
  readonly pWrongLine?: boolean
  readonly zSetsMark?: boolean
  readonly mutateHistoryOnP?: boolean
  readonly breakAControl?: boolean
  readonly cursorUnreadable?: boolean
}

async function runITerm133P(opts: ITerm133POpts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", "")

  let cursorRow = 0
  let cursorColumn = 0
  let lastMarkRow = -1
  let fence = ""
  let nextId = 1
  let originY = 100n
  const marks = new Map<string, ITermPromptMark>()
  const order: string[] = []
  let pCount = 0

  // As iTerm2 3.7.10 did it in run 52887884103: a mark above the last one first scrolls everything up to that one
  // away, and A (not P) begins a new line when the cursor isn't at the left edge.
  const place = (freshLine: boolean) => {
    if (cursorRow <= lastMarkRow) {
      originY += BigInt(lastMarkRow + 1)
      lastMarkRow = -1
    }
    if (freshLine && cursorColumn > 0) {
      cursorRow += 1
      cursorColumn = 0
    }
    lastMarkRow = cursorRow
  }

  const addMark = (line: number, finished = false) => {
    const id = `prompt-${nextId++}`
    const y = (originY + BigInt(line)).toString()
    const mark: ITermPromptMark = {
      uniquePromptId: id,
      promptState: finished ? "FINISHED" : "EDITING",
      promptRange: { start: { x: 0, y }, end: { x: 0, y } },
      ...(finished && {
        commandRange: { start: { x: 2, y }, end: { x: 10, y } },
        outputRange: { start: { x: 0, y }, end: { x: 0, y } },
        exitStatus: 0,
      }),
    }
    marks.set(id, mark)
    order.push(id)
    return mark
  }

  const feed = (text: string) => {
    // Walk control sequences in order so cursor moves and OSCs stay synchronized.
    const tokenRe = /\x1b\[2J\x1b\[3J\x1b\[H|\x1b\[(\d+);(\d+)H|\r\n|\x1b\]([^\x07]*)\x07/g
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(text)) !== null) {
      const tok = m[0]
      if (tok === "\x1b[2J\x1b[3J\x1b[H") {
        originY += 30n
        lastMarkRow = -1
        cursorRow = 0
        cursorColumn = 0
      } else if (m[1] !== undefined) {
        cursorRow = Number.parseInt(m[1], 10) - 1
        cursorColumn = Number.parseInt(m[2]!, 10) - 1
      } else if (tok === "\r\n") {
        cursorRow += 1
        cursorColumn = 0
      } else if (m[3] !== undefined) {
        const body = m[3]
        if (body.startsWith("1337;SetUserVar=terminfo_fence=")) {
          fence = Buffer.from(body.slice("1337;SetUserVar=terminfo_fence=".length), "base64").toString("utf8")
        } else if (body === "133;A") {
          const isBaseline = cursorRow === 3
          if (isBaseline || !opts.breakAControl) {
            place(true)
            addMark(cursorRow, isBaseline)
          }
        } else if (body === "133;Z") {
          if (opts.zSetsMark) addMark(cursorRow)
        } else if (body === "133;P") {
          pCount += 1
          if (opts.mutateHistoryOnP && order.length > 0) {
            const firstId = order[0]!
            const prev = marks.get(firstId)!
            marks.set(firstId, { ...prev, exitStatus: 99 })
          }
          if (opts.pSetsMark ?? true) {
            if (opts.pOnlyFirstLine && pCount > 1) continue
            place(false)
            const line = opts.pWrongLine ? 0 : cursorRow
            addMark(line)
          }
        }
      }
    }
  }

  const readPrompt = async (id?: string): Promise<ITermPromptRead> => {
    const targetId = id ?? order.at(-1)
    if (!targetId) return { status: "prompt-unavailable" }
    const mark = marks.get(targetId)
    return mark ? { status: "mark", mark } : { status: "prompt-unavailable" }
  }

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
      ids: ["extensions.osc133-p"],
      subject: { kind: "term", id: "iterm2", version: "3.7.10", os: "macos" },
      ownedTerminal: {
        ...OWNED_TERMINAL,
        readAppSemanticState: (featureId) =>
          readITermPromptMarks({
            featureId,
            runId: RUN_ID,
            write: feed,
            withSession: async (work) =>
              work({
                readPrompt,
                listPrompts: async () => [...order],
                readCursorLine: async () => {
                  if (opts.cursorUnreadable) throw new Error("no cursor")
                  return originY + BigInt(cursorRow)
                },
                readUserVariable: async () => fence,
              }),
          }),
      },
    })
    return batch.results.find((r) => r.featureId === "extensions.osc133-p")
  } finally {
    process.stdout.write = origWrite
  }
}

// ---------------------------------------------------------------------------
// 2. VS Code & Cursor native editor execution shell marks
// ---------------------------------------------------------------------------
interface EditorSimOpts {
  readonly appId?: "com.microsoft.VSCode" | "cursor"
  readonly featureId:
    | "extensions.osc133-a"
    | "extensions.osc633-a"
    | "extensions.osc133-p"
    | "extensions.osc133-b"
    | "extensions.osc633-b"
  readonly supported?: Set<string>
  readonly unknownMatchesTarget?: boolean
}

async function runNativeEditorMark(opts: EditorSimOpts) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const appId = opts.appId ?? "com.microsoft.VSCode"
  const dir = makeTempDir("terminfo-p46-editor-")
  const captureDir = join(dir, "captures")
  const replyDir = join(dir, "replies")
  mkdirSync(captureDir, { recursive: true })
  mkdirSync(replyDir, { recursive: true })

  const requestPath = join(dir, "editor-request.json")
  const activation = {
    runId: RUN_ID,
    activationNonce: "11111111-2222-3333-4444-555555555555",
    extensionPid: process.pid,
    activatedAt: Date.now() - 10,
    app: {
      name: appId === "cursor" ? "Cursor" : "Visual Studio Code",
      version: appId === "cursor" ? "3.35.4" : "1.151.0",
    },
    requestPath,
    replyDirectory: replyDir,
  }
  writeFileSync(join(dir, "editor-activation.json"), JSON.stringify(activation))

  vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
  vi.stubEnv("TERMINFO_MUX_KIND", "")
  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", captureDir)
  vi.stubEnv("TERMINFO_EDITOR_RUN_DIRECTORY", dir)

  const supported =
    opts.supported ?? new Set(["133;A", "633;A", "133;P", "133;B", "633;B", "133;C", "633;C", "133;D", "633;D"])
  let hasPromptStart = false
  let hasCommandStart = false
  let execId = 0
  let evSeq = 0
  let activeExec: string | undefined
  let facts: Array<{
    eventSequence: number
    kind: "start" | "end"
    at: number
    execution: string
    commandLine?: {
      present: boolean
      valueSha256?: string
      confidence: { present: boolean; value: number }
      isTrusted: { present: boolean; value: boolean }
    }
    exitCode?: { present: boolean; value: number }
  }> = []
  let seq = 0

  const handleWrite = (text: string) => {
    const oscRe = /\x1b\](\d+);([A-Z])(?:;([^\x07]*))?\x07/g
    let m: RegExpExecArray | null
    while ((m = oscRe.exec(text)) !== null) {
      const selector = m[1]!
      const letter = m[2]!
      const arg = m[3]
      const key = `${selector};${letter}`
      const isRecognized = supported.has(key) || (opts.unknownMatchesTarget === true && selector === "9999")
      if (!isRecognized) continue
      if (letter === "A" || letter === "P") {
        hasPromptStart = true
      } else if (letter === "B") {
        hasCommandStart = true
      } else if (letter === "C") {
        if (hasCommandStart) {
          activeExec = `exec-${++execId}`
          const conf = hasPromptStart ? 1 : 0 // 1 = Medium, 0 = Low
          facts.push({
            eventSequence: ++evSeq,
            kind: "start",
            at: Date.now(),
            execution: activeExec,
            commandLine: {
              present: true,
              valueSha256: createHash("sha256").update("true").digest("hex"),
              confidence: { present: true, value: conf },
              isTrusted: { present: true, value: false },
            },
          })
        }
      } else if (letter === "D") {
        if (activeExec !== undefined) {
          facts.push({
            eventSequence: ++evSeq,
            kind: "end",
            at: Date.now(),
            execution: activeExec,
            exitCode: { present: true, value: Number(arg ?? "0") },
          })
        }
        hasPromptStart = false
        hasCommandStart = false
        activeExec = undefined
      }
    }
  }

  // Poll requestPath in-process while readAppSemanticState runs and publish atomic reply files.
  let lastNonce = ""
  const timer = setInterval(() => {
    if (!existsSync(requestPath)) return
    let req: {
      runId: string
      featureId: string
      phase: string
      nonce: string
      activationNonce: string
      requestedAt: number
      deadline: number
      awaitEvent?: "start" | "end"
    }
    try {
      req = JSON.parse(readFileSync(requestPath, "utf8"))
    } catch {
      return
    }
    if (req.nonce === lastNonce) return
    lastNonce = req.nonce
    const batchFacts = facts
    facts = []
    const reply = {
      runId: req.runId,
      featureId: req.featureId,
      phase: req.phase,
      nonce: req.nonce,
      activationNonce: req.activationNonce,
      extensionPid: activation.extensionPid,
      requestedAt: req.requestedAt,
      deadline: req.deadline,
      evaluatedAt: Math.min(Math.max(Date.now(), req.requestedAt), req.deadline),
      sequence: ++seq,
      delivery: "watcher",
      status: "observed",
      app: activation.app,
      terminal: {
        name: "terminfo-test-shell",
        processId: { present: true, value: process.pid },
        shellIntegrationCwd: { present: false, reason: "fixture" },
      },
      executionApi: {
        start: { present: true },
        end: { present: true },
      },
      ...(req.awaitEvent !== undefined && {
        awaitedEvent: {
          kind: req.awaitEvent,
          met: batchFacts.some((f) => f.kind === req.awaitEvent),
        },
      }),
      executions: batchFacts,
    }
    writeFileSync(join(replyDir, `${req.nonce}.json`), JSON.stringify(reply))
  }, 5)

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
      ids: [opts.featureId],
      subject: {
        kind: "term",
        id: appId,
        version: appId === "cursor" ? "3.35.4" : "1.151.0",
        os: "macos",
      },
      ownedTerminal: {
        ...OWNED_TERMINAL,
        readAppSemanticState: (featureId) =>
          readAppSemanticState({
            featureId,
            runId: RUN_ID,
            write: handleWrite,
            editor: {
              appId,
              assertProcess: async () => {},
              capture: async () => ({ phase: "fixture" }),
            },
          }),
      },
    })
    return batch.results.find((r) => r.featureId === opts.featureId)
  } finally {
    clearInterval(timer)
    process.stdout.write = origWrite
  }
}

// @failure iTerm2 133;P or VS Code/Cursor 133/633 A/B/P stays stuck open, drops the column-untested note, or skips made-up selector / history guards.
// @consumer serve.ts -> runProbeBatch -> readAppSemanticState -> gradeAppSemanticState.
describe("Piece 46 Step 1: shell marks graded by state in iTerm2, VS Code, and Cursor", () => {
  it("iTerm2 133;P grades supported when two different lines get new marks, 133;Z sets none, and history stays unchanged", async () => {
    const row = await runITerm133P({ pSetsMark: true })
    expect(row?.status).toBe("supported")
    expect(row?.reason).toContain("iTerm2 marks whole lines; the column wasn't tested.")
  })

  it("iTerm2 133;P keeps No strict when 133;P sets nothing at both lines and history stays unchanged", async () => {
    const row = await runITerm133P({ pSetsMark: false })
    expect(row?.status).toBe("unsupported")
  })

  it("iTerm2 133;P stays open/invalid when any safeguard fails", async () => {
    // Made-up 133;Z sets a mark -> invalid
    expect((await runITerm133P({ zSetsMark: true }))?.status).toBe("probe-invalid")
    // Both P marks land on the same line (wrong line) -> open
    expect((await runITerm133P({ pWrongLine: true }))?.status).toBe("probe-todo")
    // Only one of the two lines marked -> open
    expect((await runITerm133P({ pOnlyFirstLine: true }))?.status).toBe("probe-todo")
    // Earlier history mutated -> open
    expect((await runITerm133P({ mutateHistoryOnP: true }))?.status).toBe("probe-todo")
    // 133;A control fails -> open
    expect((await runITerm133P({ breakAControl: true }))?.status).toBe("probe-todo")
    // The cursor's line can't be read -> open
    const blind = await runITerm133P({ cursorUnreadable: true })
    expect(blind?.status).toBe("probe-todo")
    expect(blind?.reason).toContain("no cursor")
  })

  it.each([
    ["com.microsoft.VSCode", "extensions.osc133-a"],
    ["com.microsoft.VSCode", "extensions.osc633-a"],
    ["com.microsoft.VSCode", "extensions.osc133-p"],
    ["com.microsoft.VSCode", "extensions.osc133-b"],
    ["com.microsoft.VSCode", "extensions.osc633-b"],
    ["cursor", "extensions.osc133-a"],
    ["cursor", "extensions.osc633-a"],
    ["cursor", "extensions.osc133-b"],
    ["cursor", "extensions.osc633-b"],
  ] as const)(
    "%s %s grades supported with column-untested note when state and controls qualify",
    async (appId, featureId) => {
      const row = await runNativeEditorMark({ appId, featureId })
      expect(row?.status).toBe("supported")
      expect(row?.reason).toContain("The column wasn't tested.")
    },
  )

  it("VS Code/Cursor keep No strict for A/P and B when target fails while twin control works", async () => {
    const noP = await runNativeEditorMark({
      appId: "com.microsoft.VSCode",
      featureId: "extensions.osc133-p",
      supported: new Set(["133;A", "633;A", "133;B", "633;B", "133;C", "633;C", "133;D", "633;D"]),
    })
    expect(noP?.status).toBe("unsupported")

    const noB = await runNativeEditorMark({
      appId: "cursor",
      featureId: "extensions.osc633-b",
      supported: new Set(["133;A", "633;A", "133;B", "133;C", "633;C", "133;D", "633;D"]),
    })
    expect(noB?.status).toBe("unsupported")
  })

  it("VS Code/Cursor stay non-decided when made-up selector (9999) triggers state or twin control fails", async () => {
    // Made-up selector 9999;A moves confidence to Medium -> invalid (unknown control moved state)
    expect(
      (
        await runNativeEditorMark({
          appId: "com.microsoft.VSCode",
          featureId: "extensions.osc133-a",
          unknownMatchesTarget: true,
        })
      )?.status,
    ).toBe("probe-invalid")
    // Made-up selector 9999;B starts an execution -> invalid (unknown control moved state)
    expect(
      (
        await runNativeEditorMark({
          appId: "cursor",
          featureId: "extensions.osc133-b",
          unknownMatchesTarget: true,
        })
      )?.status,
    ).toBe("probe-invalid")
    // Twin selector (633;A) fails -> invalid (handled control failed)
    expect(
      (
        await runNativeEditorMark({
          appId: "com.microsoft.VSCode",
          featureId: "extensions.osc133-a",
          supported: new Set(["133;A", "133;B", "633;B", "133;C", "633;C", "133;D", "633;D"]),
        })
      )?.status,
    ).toBe("probe-invalid")
  })
})
