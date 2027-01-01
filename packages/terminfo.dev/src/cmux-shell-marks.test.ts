/**
 * @failure cmux 0.65.2 shell-mark reading on hosted macOS either duplicates Ghostty's logic, skips the
 *   per-selection made-up clipboard sentinel, accepts an unchanged pasteboard, drops any of the eleven
 *   measurable rows (osc133-a/b/c/d/p, semantic-prompts, osc633-a/b/c/d, osc-633-vscode), or collides
 *   with cmux's appSemanticDeclarations (#34529 Piece 18).
 * @consumer Hosted macOS cmux shell-mark collection via `readCmuxMarks` and `createDarwinCmuxShellMarksDriver`.
 */
import { afterEach, expect, test, vi } from "vitest"
import type { ClipboardFixture, TermProbeSource } from "@terminfo/probe-defs"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import { command } from "./capture-core.ts"
import { createDarwinCmuxShellMarksDriver } from "./darwin-input.ts"
import { CMUX_SHELL_MARK_FEATURES, readCmuxMarks, type CmuxSelectionDriver } from "./ghostty-shell-marks.ts"

vi.mock("./capture-core.ts", () => ({ command: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
})

const RUN_ID = "0123456789abcdef"

function simulateCmuxMarks(options: {
  featureId: string
  osc633Supported?: boolean | ReadonlySet<string>
  fault?:
    | ""
    | "unchanged-clipboard"
    | "stale-sentinel"
    | "cell"
    | "history"
    | "unknown-cuts"
    | "d-no-effect"
    | "copy-throws"
}) {
  const { featureId, osc633Supported = false, fault = "" } = options
  const writes: string[] = []
  const events: string[] = []
  let pasteboard = "initial-pasteboard"
  let sentinels: string[] = []
  let rowIndex = 0
  const rows = new Map<
    number,
    {
      prefix: string
      nonce: string
      tail: string
      mark: string
      anchor?: string
    }
  >()

  const supports633 = (letter: string) =>
    typeof osc633Supported === "boolean" ? osc633Supported : osc633Supported.has(letter)

  const write = (bytes: string) => {
    writes.push(bytes)
    const priorMatch = /\x1b\[(\d+);1Hprior ([0-9a-f]{10}V?[ABCDP])$/.exec(bytes)
    if (priorMatch) {
      rows.set(Number(priorMatch[1]), {
        prefix: "",
        nonce: "",
        tail: "",
        mark: "",
        anchor: `prior ${priorMatch[2]}`,
      })
      return
    }
    const sampleMatch =
      /^\x1b\[(\d+);1H(?:\x1b\]133;[^\x07]+\x07)+(x+)(?:\r)?(\x1b\](?:99991|133|633);[^\x07]+\x07)?(?:\x1b\[\d+;\d+H)?([0-9a-f]{10}V?[ABCDP] (?:6|14))(?:\r)?\x1b\]133;[^\x07]+\x07(?:\x1b\[\d+;\d+H)?( end)$/.exec(
        bytes,
      )
    if (sampleMatch) {
      rows.set(Number(sampleMatch[1]), {
        prefix: sampleMatch[2]!,
        mark: sampleMatch[3] ?? "",
        nonce: sampleMatch[4]!,
        tail: sampleMatch[5]!,
      })
    }
  }

  let witnessCol = 0
  let witnessRow = 0
  const source = {
    captureGeometry: {
      geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 400 },
    },
    input: {
      injectClick: vi.fn(async (_button: number, pos: { x: number; y: number }) => {
        witnessCol = Math.floor((pos.x - 2) / 10) + 1
        witnessRow = Math.floor((pos.y - 4) / 20) + 1
        events.push(`witness:${witnessCol},${witnessRow}`)
      }),
    },
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    capture: async () => ({ cellCrop: { origin: { x: 2, y: 4 } } }),
    readInjected: async (_: RegExp, _ms: number, inject: () => Promise<void>) => {
      await inject()
      const col = fault === "cell" ? witnessCol + 1 : witnessCol
      const cell = `\x1b[<0;${col};${witnessRow}`
      return { reason: "reply" as const, raw: `${cell}M${cell}m` }
    },
  }

  let pendingSelection = ""
  const driver: CmuxSelectionDriver = {
    settleAfterWitnessMs: 0,
    async tripleClick() {
      events.push("triple-click")
      rowIndex++
      const row = rows.get(witnessRow)
      if (!row) throw new Error(`tripleClick on unwritten row ${witnessRow}`)
      if (row.anchor !== undefined) {
        pendingSelection = fault === "history" && rowIndex > 1 ? "lost" : row.anchor
        return
      }
      const { prefix, mark, nonce, tail } = row
      const plain = prefix + nonce
      const expected = nonce + tail
      if (mark === "") {
        pendingSelection = plain
      } else if (mark.startsWith("\x1b]99991;")) {
        pendingSelection = fault === "unknown-cuts" ? expected : plain
      } else if (mark.startsWith("\x1b]133;")) {
        const letter = mark.slice("\x1b]133;".length, -1).split(";")[0]!
        pendingSelection = fault === "d-no-effect" && letter === "D" ? plain : expected
      } else if (mark.startsWith("\x1b]633;")) {
        const letter = mark.slice("\x1b]633;".length, -1).split(";")[0]!
        pendingSelection = supports633(letter) ? expected : plain
      } else {
        pendingSelection = plain
      }
    },
    async copy() {
      events.push("copy:cmd+c")
      if (fault === "copy-throws") throw new Error("window not key")
      if (fault !== "unchanged-clipboard") {
        pasteboard = pendingSelection
      }
    },
  }

  const clipboard: ClipboardFixture = {
    baseline: "terminfo owned pasteboard test",
    writeText: async (text: string) => {
      sentinels.push(text)
      if (fault !== "stale-sentinel") pasteboard = text
    },
    readText: async () => pasteboard,
  }

  return {
    run: async () => {
      const reading = await readCmuxMarks(
        featureId,
        RUN_ID,
        source as unknown as TermProbeSource,
        write,
        clipboard,
        async () => {
          events.push("verify")
        },
        driver,
      )
      return {
        reading,
        outcome: gradeAppSemanticState(reading).observation?.outcome,
        writes,
        events,
        sentinels,
      }
    },
  }
}

test("all 5 OSC 133 marks and the semantic-prompts cycle read Supported via plain triple-click + Cmd+C", async () => {
  for (const featureId of [
    "extensions.osc133-a",
    "extensions.osc133-b",
    "extensions.osc133-c",
    "extensions.osc133-d",
    "extensions.osc133-p",
    "extensions.semantic-prompts",
  ]) {
    const res = await simulateCmuxMarks({ featureId }).run()
    expect(res.outcome, featureId).toBe("supported")
    expect(res.sentinels.length).toBeGreaterThanOrEqual(10)
    // Every selection primes the pasteboard with a distinct made-up sentinel carrying this run's id.
    expect(new Set(res.sentinels).size).toBe(res.sentinels.length)
    for (const s of res.sentinels) expect(s).toMatch(new RegExp(`^terminfo-cmux-mark-${RUN_ID}-\\d+$`))
    // Every triple-click is followed by verify -> copy:cmd+c -> verify.
    const tripleIdx = res.events.indexOf("triple-click")
    expect(tripleIdx).toBeGreaterThan(0)
    expect(res.events.slice(tripleIdx, tripleIdx + 4)).toEqual(["triple-click", "verify", "copy:cmd+c", "verify"])
  }
})

test("all 4 OSC 633 marks and osc-633-vscode read Unsupported when 133 works at the same columns and 633 does not", async () => {
  for (const featureId of [
    "extensions.osc633-a",
    "extensions.osc633-b",
    "extensions.osc633-c",
    "extensions.osc633-d",
    "extensions.osc-633-vscode",
  ]) {
    const res = await simulateCmuxMarks({ featureId, osc633Supported: false }).run()
    expect(res.outcome, featureId).toBe("unsupported")
  }
  // Verify 633-d writes A+B without C, uses 133;D as its working control, and tests 633;D.
  const d633 = await simulateCmuxMarks({ featureId: "extensions.osc633-d", osc633Supported: false }).run()
  const samples = d633.writes.filter((text) => text.includes("\x1b]133;A\x07\x1b]133;B\x07"))
  expect(samples).toHaveLength(8)
  expect(samples[2]).toContain("\x1b]133;D\x07")
  expect(samples[3]).toContain("\x1b]633;D\x07")
})

test("OSC 633 marks read Supported if cmux ever handles them, while mixed 633 keeps osc-633-vscode open", async () => {
  const yes = await simulateCmuxMarks({ featureId: "extensions.osc633-a", osc633Supported: true }).run()
  expect(yes.outcome).toBe("supported")
  const mixed = await simulateCmuxMarks({
    featureId: "extensions.osc-633-vscode",
    osc633Supported: new Set(["A"]),
  }).run()
  expect(mixed.outcome).toBeUndefined()
  expect(mixed.reading).toMatchObject({
    status: "unavailable",
    reason: expect.stringContaining("mark A showed its effect"),
  })
})

test("refuses unchanged pasteboard, failed sentinel write, wrong witness cell, lost history, and osc633-e / osc633-p", async () => {
  for (const fault of ["unchanged-clipboard", "stale-sentinel", "cell", "history", "unknown-cuts"] as const) {
    const res = await simulateCmuxMarks({ featureId: "extensions.osc133-a", fault }).run()
    expect(res.outcome, fault).toBeUndefined()
    expect(res.reading.status, fault).toBe("unavailable")
  }
  // 133 D without effect stays open (never a No on exit code); 633 E and 633 P are not handled here.
  const dOpen = await simulateCmuxMarks({ featureId: "extensions.osc133-d", fault: "d-no-effect" }).run()
  expect(dOpen.outcome).toBeUndefined()
  expect(dOpen.reading).toMatchObject({ status: "unavailable", reason: expect.stringContaining("exit code") })
  for (const excluded of ["extensions.osc633-e", "extensions.osc633-p"]) {
    const res = await simulateCmuxMarks({ featureId: excluded }).run()
    expect(res.reading.status, excluded).toBe("unavailable")
    expect(res.events).toHaveLength(0)
  }
  // A front/focus refusal from Cmd+C propagates rather than silently grading.
  await expect(simulateCmuxMarks({ featureId: "extensions.osc133-a", fault: "copy-throws" }).run()).rejects.toThrow(
    "window not key",
  )
})

test("createDarwinCmuxShellMarksDriver calls mouse triple-click and front-and-focus-proved key cmd+c on our pid/window", async () => {
  const logs: string[] = []
  vi.mocked(command)
    .mockResolvedValueOnce(Buffer.from("posted=triple-click count=3\n"))
    .mockResolvedValueOnce(Buffer.from("posted=key route=pid keyWindow=true\n"))
  const driver = createDarwinCmuxShellMarksDriver({
    helperPath: "/tmp/darwin-input-helper",
    appPid: 4242,
    windowId: 77,
    log: (line) => logs.push(line),
  })
  await driver.tripleClick()
  await driver.copy()
  expect(command).toHaveBeenNthCalledWith(1, "/tmp/darwin-input-helper", ["mouse", "triple-click", "4242", "77", "1"])
  expect(command).toHaveBeenNthCalledWith(2, "/tmp/darwin-input-helper", ["key", "4242", "77", "cmd+c"])
  expect(logs).toEqual(["posted=triple-click count=3", "posted=key route=pid keyWindow=true"])
})

test("appSemanticDeclarations with hasCmuxShellMarksReader drops exactly the 11 measured rows and keeps only osc633-e open", () => {
  expect(CMUX_SHELL_MARK_FEATURES.size).toBe(11)
  expect(CMUX_SHELL_MARK_FEATURES.has("extensions.osc633-e")).toBe(false)
  const reviewedRows = [...CMUX_SHELL_MARK_FEATURES, "extensions.osc633-e"].map((featureId) => ({
    kind: "term" as const,
    id: "cmux",
    version: "0.65.2",
    os: "macos" as const,
    featureId,
    reason: `Untestable (no way): fixture reviewed ${featureId}`,
    reviewed: { on: "2026-12-30", build: "cmux 0.65.2" },
  }))
  const withoutReader = appSemanticDeclarations(
    { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
    undefined,
    reviewedRows,
  )
  const withReader = appSemanticDeclarations(
    { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
    undefined,
    reviewedRows,
    { hasCmuxShellMarksReader: true },
  )
  for (const id of CMUX_SHELL_MARK_FEATURES) {
    expect(withoutReader[id], `without reader ${id}`).toBeDefined()
    expect(withReader[id], `with reader ${id}`).toBeUndefined()
  }
  expect(withReader["extensions.osc633-e"]).toBeDefined()
})
