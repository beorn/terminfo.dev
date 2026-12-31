/**
 * Tests for hosted macOS OSC 5522 write probe on Terminal.app and iTerm2 (#34529 Piece 45 point 7 & @dev/43 repair 3).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc5522WriteResult`) and
 * `createDarwinOsc5522WriteDriver` and verifies:
 * - Dialog + owned-window frontmost/focus proof runs BEFORE Cmd+A/C; any dialog or focus doubt stops immediately
 *   as Open (`probe-todo`) with ZERO keys posted;
 * - Keeps ONLY counts and a boolean `hasQuestion` (never question text) in both logs and saved row;
 * - No when app's own Copy updates pbpaste, CSI c answers, no 5522 reply or error status arrives, and pbpaste keeps control text;
 * - Yes when status=DONE arrives before CSI c and pbpaste holds the written text;
 * - Initial DECRQM "4" (iTerm2) or silence (Terminal.app) alone decides nothing;
 * - Every safeguard mutation stays Open (`probe-todo`), never Yes or No;
 * - Prior clipboard text is never read or stored.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ProbeAssertion } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { createDarwinOsc5522WriteDriver } from "./darwin-input.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

interface Sim5522Opts {
  readonly appId?: "terminal-app" | "iterm2"
  readonly decrpmReply?: string
  readonly copyWorks?: boolean
  readonly writeReply?: string
  readonly writeUpdatesClipboard?: boolean
  readonly dropDa1?: boolean
  readonly dialogBeforeKey?: boolean
  readonly dialogAfter?: boolean
  readonly unknownBeforeKey?: "sheets" | "otherWindowsCount" | "hasQuestion" | "omitted"
  readonly unknownAfter?: "sheets" | "otherWindowsCount"
  readonly frontmostOwnedApp?: boolean
  readonly focusedOwnedWindow?: boolean
  readonly ownedWindowInFront?: boolean
}

async function runMacOsc5522(opts: Sim5522Opts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const appId = opts.appId ?? "terminal-app"
  let clipboard = "SENSITIVE_PRIOR_USER_CLIPBOARD_NEVER_READ"
  let screenText = ""
  const postedKeys: string[] = []
  const logs: string[] = []
  const timeline: string[] = []
  let readPriorClipboard = false
  let dialogInspectCount = 0

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (text.includes("terminfo-5522-ctrl-")) {
      const m = /terminfo-5522-ctrl-[^\x1b\r\n]+/.exec(text)
      if (m) screenText = m[0]
    }
    if (text.includes("\x1b[?5522$p")) {
      const reply = (opts.decrpmReply ?? "") + "\x1b[?1;2c"
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;20R")))
    } else if (text.includes("\x1b]5522;type=write")) {
      const wdataMatch = /\x1b\]5522;type=wdata:mime=[^;]+;([^\x1b]+)\x1b\\/.exec(text)
      if (opts.writeUpdatesClipboard && wdataMatch) {
        clipboard = Buffer.from(wdataMatch[1]!, "base64").toString("utf8")
      }
      const response = (opts.writeReply ?? "") + (opts.dropDa1 ? "" : "\x1b[?1;2c")
      if (response) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(response)))
      }
    }
    return true
  }) as typeof process.stdout.write

  const driver = createDarwinOsc5522WriteDriver({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 1234,
    windowId: 5678,
    log: (line) => logs.push(line),
    postKey: async (keysym) => {
      timeline.push(`key:${keysym}`)
      postedKeys.push(keysym)
      if (keysym === "super+c" && (opts.copyWorks ?? true)) {
        clipboard = `${screenText}\n`
      }
    },
    run: async (_file, args) => {
      expect(args).toEqual(["dialogs", "1234", "5678", "--counts-only"])
      dialogInspectCount += 1
      timeline.push(`dialogs:${dialogInspectCount}`)
      const showDialog =
        (dialogInspectCount === 1 && Boolean(opts.dialogBeforeKey)) ||
        (dialogInspectCount > 1 && Boolean(opts.dialogAfter))
      const unknownBefore = dialogInspectCount === 1 ? opts.unknownBeforeKey : undefined
      const unknownAfter = dialogInspectCount > 1 ? opts.unknownAfter : undefined
      const payload: Record<string, unknown> = {
        frontmostOwnedApp: opts.frontmostOwnedApp ?? true,
        focusedOwnedWindow: opts.focusedOwnedWindow ?? true,
        ownedWindowInFront: opts.ownedWindowInFront ?? true,
        // Even if a buggy helper leaked raw text, createDarwinOsc5522WriteDriver must drop it and never log it.
        question: showDialog ? "PRIVATE_DIALOG_TEXT_MUST_NEVER_BE_KEPT" : null,
      }
      if (unknownBefore !== "omitted") {
        payload.otherWindowsCount =
          unknownBefore === "otherWindowsCount" || unknownAfter === "otherWindowsCount" ? null : 0
        payload.sheets =
          unknownBefore === "sheets" || unknownAfter === "sheets" ? null : showDialog ? 1 : 0
        payload.hasQuestion = unknownBefore === "hasQuestion" ? null : showDialog
      }
      return JSON.stringify(payload)
    },
  })

  const ownedTerminal = {
    geometrySource: "stty size on test PTY",
    geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
    summary: "{}",
    readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
    dispose: async () => {},
    clipboard: {
      profile: "default" as const,
      pasteboard: "darwin" as const,
      pasteboardApp: appId,
      config: null,
      permissions: "clipboard: read=allow,write=allow",
      summary: "darwin disposable pasteboard",
      assertOwned: async () => {},
      dispose: async () => {},
      withClipboardFixture: async (work: any) =>
        work({
          readText: async () => {
            if (clipboard === "SENSITIVE_PRIOR_USER_CLIPBOARD_NEVER_READ") readPriorClipboard = true
            return clipboard
          },
          writeText: async (value: string) => {
            clipboard = value
          },
          launchProfile: "default",
        }),
    },
  }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc5522-clipboard"],
      subject: {
        kind: "term",
        id: appId,
        version: appId === "terminal-app" ? "2.15" : "3.7.10",
        os: "macos",
      },
      ownedTerminal,
      macOsc5522Write: {
        copyFromApp: driver.copyFromApp,
        inspectDialogs: driver.inspectDialogs,
        waitMs: async () => {},
      },
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.osc5522-clipboard"),
      postedKeys,
      readPriorClipboard,
      logs,
      timeline,
    }
  } finally {
    process.stdout.write = origWrite
  }
}

// @failure Hosted macOS OSC 5522 write probe presses Cmd+A/C before proving focus/no dialog, leaks question text, or trusts DECRQM Ps=4 alone.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc5522WriteResult.
describe("Hosted macOS OSC 5522 write probe for Terminal.app and iTerm2 (Piece 45 point 7 & @dev/43 repair 3)", () => {
  it.each([
    ["terminal-app", ""],
    ["iterm2", "\x1b[?5522;4$y"],
  ] as const)(
    "checks dialogs+focus BEFORE Cmd+A/C and grades %s unsupported when Copy works, CSI c answers, and pbpaste keeps control text",
    async (appId, decrpmReply) => {
      const { row, postedKeys, readPriorClipboard, timeline } = await runMacOsc5522({ appId, decrpmReply })
      expect(readPriorClipboard).toBe(false)
      expect(postedKeys).toEqual(["super+a", "super+c"])
      // Pre-key dialog & focus inspection MUST occur before any key is posted.
      expect(timeline.slice(0, 3)).toEqual(["dialogs:1", "key:super+a", "key:super+c"])
      expect(row?.status).toBe("unsupported")
      expect(JSON.stringify(row)).not.toContain("SENSITIVE_PRIOR_USER_CLIPBOARD_NEVER_READ")
    },
  )

  it("stops open with ZERO keys pressed and never logs/stores question text when a dialog or focus doubt exists before Copy (@dev/43 repair 3)", async () => {
    const dialogFirst = await runMacOsc5522({ dialogBeforeKey: true })
    expect(dialogFirst.row?.status).toBe("probe-todo")
    expect(dialogFirst.postedKeys).toEqual([])
    expect(JSON.stringify(dialogFirst.row)).not.toContain("PRIVATE_DIALOG_TEXT_MUST_NEVER_BE_KEPT")
    expect(dialogFirst.logs.join("\n")).not.toContain("PRIVATE_DIALOG_TEXT_MUST_NEVER_BE_KEPT")
    expect(dialogFirst.logs.join("\n")).toContain("hasQuestion=true")

    for (const focusFault of [
      { frontmostOwnedApp: false },
      { focusedOwnedWindow: false },
      { ownedWindowInFront: false },
    ] as const) {
      const unfocused = await runMacOsc5522(focusFault)
      expect(unfocused.row?.status).toBe("probe-todo")
      expect(unfocused.postedKeys).toEqual([])
    }
  })

  it.each(["sheets", "otherWindowsCount", "hasQuestion", "omitted"] as const)(
    "presses ZERO keys and stays open when %s is unknown/unreadable before Copy even with focus true (@dev/43 unknown-vs-0)",
    async (unknownField) => {
      const res = await runMacOsc5522({
        frontmostOwnedApp: true,
        focusedOwnedWindow: true,
        ownedWindowInFront: true,
        unknownBeforeKey: unknownField,
      })
      expect(res.postedKeys).toEqual([])
      expect(res.row?.status).toBe("probe-todo")
      expect(res.row?.reason).toContain("unknown")
      expect(res.row?.reason).toContain("no key was pressed")
    },
  )

  it("stays open when dialog counts become unknown after Copy", async () => {
    const res = await runMacOsc5522({ unknownAfter: "sheets" })
    expect(res.postedKeys).toEqual(["super+a", "super+c"])
    expect(res.row?.status).toBe("probe-todo")
    expect(res.row?.reason).toContain("unknown")
  })

  it("counts sheets via window AXChildren with AXRole == AXSheet (never unsupported AXSheets -25205) and rejects empty AXWindows", async () => {
    const swiftPath = join(import.meta.dirname, "../../../native/darwin-input/main.swift")
    const swift = readFileSync(swiftPath, "utf8")
    const start = swift.indexOf("func inspectAppDialogs(")
    const end = swift.indexOf("func postDrag(", start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = swift.slice(start, end)
    // Never query AXSheets (macOS answers -25205 kAXErrorAttributeUnsupported on AXWindow).
    expect(body).not.toMatch(/AXUIElementCopyAttributeValue\([^)]*"AXSheets"/)
    expect(body).toContain("kAXChildrenAttribute")
    expect(body).toContain('role == "AXSheet"')
    expect(body).toContain("!axWindows.isEmpty")

    // Model macOS's actual AX responses: AXSheets always returns -25205; AXChildren returns real children.
    type FakeAxWindow = { readonly children: readonly (string | null)[] | "ax-error" }
    const simulateInspectDialogs = (windows: readonly FakeAxWindow[] | "ax-error", ownedWindowExists: boolean) => {
      let sheetCount: number | null = null
      if (windows !== "ax-error" && (windows.length > 0 || !ownedWindowExists)) {
        let total = 0
        let allReadable = true
        for (const win of windows) {
          if (win.children === "ax-error") {
            allReadable = false
            continue
          }
          for (const role of win.children) {
            if (role === null) allReadable = false
            else if (role === "AXSheet") total += 1
          }
        }
        if (allReadable) sheetCount = total
      }
      return {
        frontmostOwnedApp: true,
        focusedOwnedWindow: true,
        ownedWindowInFront: true,
        otherWindowsCount: 0,
        sheets: sheetCount,
        hasQuestion: sheetCount === null ? null : sheetCount > 0,
      }
    }

    // 1. Plain macOS window (AXSplitGroup, AXButton — 0 AXSheet) -> sheets=0 -> keys are sent!
    const plain = simulateInspectDialogs([{ children: ["AXSplitGroup", "AXButton", "AXToolbar"] }], true)
    expect(plain.sheets).toBe(0)
    const plainRun = await runMacOsc5522()
    expect(plainRun.postedKeys).toEqual(["super+a", "super+c"])
    expect(plainRun.row?.status).toBe("unsupported")

    // 2. Window with an AXSheet child -> sheets=1 -> no key pressed, row open!
    const withSheet = simulateInspectDialogs([{ children: ["AXSplitGroup", "AXSheet"] }], true)
    expect(withSheet.sheets).toBe(1)
    const sheetRun = await runMacOsc5522({ dialogBeforeKey: true })
    expect(sheetRun.postedKeys).toEqual([])
    expect(sheetRun.row?.status).toBe("probe-todo")

    // 3. AXChildren fails, child AXRole fails, or AXWindows empty while owned window exists -> sheets=null -> no key, row open!
    expect(simulateInspectDialogs([{ children: "ax-error" }], true).sheets).toBeNull()
    expect(simulateInspectDialogs([{ children: ["AXSplitGroup", null] }], true).sheets).toBeNull()
    expect(simulateInspectDialogs([], true).sheets).toBeNull()
    const unknownRun = await runMacOsc5522({ unknownBeforeKey: "sheets" })
    expect(unknownRun.postedKeys).toEqual([])
    expect(unknownRun.row?.status).toBe("probe-todo")
  })

  it("grades unsupported when OSC 5522 write returns an error status (ENOSYS) and pbpaste keeps control text", async () => {
    const { row } = await runMacOsc5522({
      appId: "iterm2",
      decrpmReply: "\x1b[?5522;4$y",
      writeReply: "\x1b]5522;type=write:status=ENOSYS\x1b\\",
    })
    expect(row?.status).toBe("unsupported")
  })

  it("grades supported when status=DONE arrives before CSI c and pbpaste holds our written text", async () => {
    const { row } = await runMacOsc5522({
      appId: "iterm2",
      decrpmReply: "\x1b[?5522;2$y",
      writeReply: "\x1b]5522;type=write:status=DONE\x1b\\",
      writeUpdatesClipboard: true,
    })
    expect(row?.status).toBe("supported")
  })

  it("stays open when any safeguard fails (mutation check of every guard)", async () => {
    // Safeguard 1: app Copy control fails (even if DECRQM answered Ps=4!) -> open
    expect(
      (await runMacOsc5522({ appId: "iterm2", decrpmReply: "\x1b[?5522;4$y", copyWorks: false })).row?.status,
    ).toBe("probe-todo")
    // Safeguard 2: dialog/sheet opened after Copy -> open, question text never retained, truthful sentence
    const afterDialog = await runMacOsc5522({ dialogAfter: true })
    expect(afterDialog.row?.status).toBe("probe-todo")
    expect(afterDialog.row?.reason).toContain("no button of the dialog was pressed")
    expect(afterDialog.row?.reason).not.toContain("nothing was pressed")
    expect(JSON.stringify(afterDialog.row)).not.toContain("PRIVATE_DIALOG_TEXT_MUST_NEVER_BE_KEPT")
    expect(afterDialog.logs.join("\n")).not.toContain("PRIVATE_DIALOG_TEXT_MUST_NEVER_BE_KEPT")
    // Safeguard 3: status=DONE without clipboard changing -> open
    expect(
      (await runMacOsc5522({ writeReply: "\x1b]5522;type=write:status=DONE\x1b\\", writeUpdatesClipboard: false })).row
        ?.status,
    ).toBe("probe-todo")
    // Safeguard 4: clipboard changed without status=DONE -> open
    expect((await runMacOsc5522({ writeReply: "", writeUpdatesClipboard: true })).row?.status).toBe("probe-todo")
    // Safeguard 5: status=EPERM -> open
    expect((await runMacOsc5522({ writeReply: "\x1b]5522;type=write:status=EPERM\x1b\\" })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 6: status=EBUSY -> open
    expect((await runMacOsc5522({ writeReply: "\x1b]5522;type=write:status=EBUSY\x1b\\" })).row?.status).toBe(
      "probe-todo",
    )
    // Safeguard 7: CSI c unanswered -> open
    expect((await runMacOsc5522({ dropDa1: true })).row?.status).toBe("probe-todo")
  })

  it("PIECE 57: excludes pre-existing AXStandardWindow start window with 0 sheets when owned window is focused/in-front, keeps sheet/new-window/unreadable-subrole Open, records only excluded count (never title), and passes Yes/No through parseObservation", async () => {
    // 1) Verify Swift helper checks all four Piece 57 conditions and never returns titles in countsOnly.
    const swiftPath = join(import.meta.dirname, "../../../native/darwin-input/main.swift")
    const swift = readFileSync(swiftPath, "utf8")
    const start = swift.indexOf("func inspectAppDialogs(")
    const end = swift.indexOf("func postDrag(", start)
    const body = swift.slice(start, end)
    expect(body).toContain("initialOtherWindowIds.contains(matchId)")
    expect(body).toContain('axString(win, kAXSubroleAttribute) == "AXStandardWindow"')
    expect(body).toContain("winChildrenReadable && winSheets == 0")
    expect(body).toMatch(/if isOwnedAxWindow \{\s+ownedWindowSeen = true\s+continue\s+\}/)
    expect(body).toContain("if allChildrenReadable && ownedWindowSeen {")
    expect(body).toContain("frontmostOwnedApp && focusedOwnedWindow && ownedWindowInFront")
    expect(body).toContain('"excludedOtherWindowsCount": excludedIds.count')
    expect(swift).toContain("--initial-other-windows")

    // 2) Verify serve.ts stores initialOtherWindowIds once from installCensus before any test and passes it to the driver.
    const serveSrc = readFileSync(join(import.meta.dirname, "./serve.ts"), "utf8")
    expect(serveSrc).toContain("darwinCapture.installCensus.ownedWindows")
    expect(serveSrc).toContain("initialOtherWindowIds: darwinInitialOtherWindowIds")

    // 3) Model main.swift's exact Piece 57 exclusion logic and run through the real caller (createDarwinOsc5522WriteDriver + runProbeBatch).
    const START_WINDOW_TITLE = "runner — -bash — 120×30"
    type FakeOtherWindow = {
      readonly id: number
      readonly title: string
      readonly subrole: string | null
      readonly sheets: number
      readonly childrenReadable?: boolean
    }
    const evalSwiftDialogs = (
      otherWindows: readonly FakeOtherWindow[],
      args: readonly string[],
      focus: { frontmost: boolean; focused: boolean; inFront: boolean },
      ownedWindowListed: boolean,
    ) => {
      const flagIdx = args.indexOf("--initial-other-windows")
      const initialIds = new Set<number>(
        flagIdx >= 0 ? args[flagIdx + 1]!.split(",").map((s) => Number(s)) : [],
      )
      const ownedReady = focus.frontmost && focus.focused && focus.inFront
      let totalSheets = 0
      let allChildrenReadable = true
      const excludedIds = new Set<number>()
      const collectedTexts: string[] = []
      for (const w of otherWindows) {
        if (w.childrenReadable === false) allChildrenReadable = false
        totalSheets += w.sheets
        if (w.sheets > 0) collectedTexts.push("sheet-question")
        const excluded =
          ownedReady &&
          initialIds.has(w.id) &&
          w.subrole === "AXStandardWindow" &&
          w.childrenReadable !== false &&
          w.sheets === 0 &&
          !excludedIds.has(w.id)
        if (excluded) {
          excludedIds.add(w.id)
        } else {
          collectedTexts.push(w.title)
        }
      }
      const sheetCount = allChildrenReadable && ownedWindowListed ? totalSheets : null
      return {
        frontmostOwnedApp: focus.frontmost,
        focusedOwnedWindow: focus.focused,
        ownedWindowInFront: focus.inFront,
        otherWindowsCount: otherWindows.length - excludedIds.size,
        excludedOtherWindowsCount: excludedIds.size,
        sheets: sheetCount,
        hasQuestion: sheetCount === null && collectedTexts.length === 0 ? null : collectedTexts.length > 0,
      }
    }

    const driveScenario = async (opts: {
      readonly initialOtherWindowIds: readonly number[]
      readonly otherWindows: readonly FakeOtherWindow[]
      readonly focus?: { frontmost: boolean; focused: boolean; inFront: boolean }
      /** False when AXWindows leaves our own window out although AXFocusedWindow names it. */
      readonly ownedWindowListed?: boolean
      readonly writeReply?: string
      readonly writeUpdatesClipboard?: boolean
    }) => {
      vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
      let clipboard = "INITIAL_CLIPBOARD"
      let screenText = ""
      const postedKeys: string[] = []
      const logs: string[] = []
      const helperCalls: string[][] = []
      const origWrite = process.stdout.write
      process.stdout.write = ((chunk: string | Uint8Array) => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        if (text.includes("terminfo-5522-ctrl-")) {
          const m = /terminfo-5522-ctrl-[^\x1b\r\n]+/.exec(text)
          if (m) screenText = m[0]
        }
        if (text.includes("\x1b[?5522$p")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?1;2c")))
        } else if (text.includes("\x1b[6n")) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;20R")))
        } else if (text.includes("\x1b]5522;type=write")) {
          const wdataMatch = /\x1b\]5522;type=wdata:mime=[^;]+;([^\x1b]+)\x1b\\/.exec(text)
          if (opts.writeUpdatesClipboard && wdataMatch) {
            clipboard = Buffer.from(wdataMatch[1]!, "base64").toString("utf8")
          }
          const reply = (opts.writeReply ?? "") + "\x1b[?1;2c"
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
        }
        return true
      }) as typeof process.stdout.write

      const driver = createDarwinOsc5522WriteDriver({
        helperPath: "/fixture/darwin-input-helper",
        appPid: 1234,
        windowId: 5678,
        initialOtherWindowIds: opts.initialOtherWindowIds,
        log: (line) => logs.push(line),
        postKey: async (keysym) => {
          postedKeys.push(keysym)
          if (keysym === "super+c") clipboard = `${screenText}\n`
        },
        run: async (_file, args) => {
          helperCalls.push([...args])
          return JSON.stringify(
            evalSwiftDialogs(
              opts.otherWindows,
              args,
              opts.focus ?? { frontmost: true, focused: true, inFront: true },
              opts.ownedWindowListed ?? true,
            ),
          )
        },
      })

      try {
        const batch = await runProbeBatch({
          ids: ["extensions.osc5522-clipboard"],
          subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos" },
          ownedTerminal: {
            geometrySource: "stty size on test PTY",
            geometryAtGrant: { status: "measured", rows: 30, cols: 100, source: "stty size on test PTY" },
            summary: "{}",
            readGeometry: async () => ({ status: "measured", rows: 30, cols: 100, source: "stty size on test PTY" }),
            dispose: async () => {},
            clipboard: {
              profile: "default",
              pasteboard: "darwin",
              pasteboardApp: "terminal-app",
              config: null,
              permissions: "clipboard: read=allow,write=allow",
              summary: "darwin disposable pasteboard",
              assertOwned: async () => {},
              dispose: async () => {},
              withClipboardFixture: async (work: any) =>
                work({
                  readText: async () => clipboard,
                  writeText: async (value: string) => {
                    clipboard = value
                  },
                  launchProfile: "default",
                }),
            },
          },
          macOsc5522Write: {
            copyFromApp: driver.copyFromApp,
            inspectDialogs: driver.inspectDialogs,
            waitMs: async () => {},
          },
        })
        return {
          batch,
          row: batch.results.find((r) => r.featureId === "extensions.osc5522-clipboard")!,
          postedKeys,
          logs,
          helperCalls,
        }
      } finally {
        process.stdout.write = origWrite
      }
    }

    const assertThroughRunParser = (
      batch: Awaited<ReturnType<typeof driveScenario>>["batch"],
      expectedOutcome: "supported" | "unsupported",
    ) => {
      const featureId = "extensions.osc5522-clipboard"
      const row = batch.results.find((r) => r.featureId === featureId)!
      expect(row.status).toBe(expectedOutcome)
      const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === featureId)
      expect(assertions).toHaveLength(1)
      const parsed = parseObservation(
        {
          featureId,
          outcome: expectedOutcome,
          assertionType: row.assertionType,
          rawReplyRef: row.rawReplyRef,
          ...(row.note !== undefined && { note: row.note }),
        },
        "mac-osc5522-write.test",
        new Set([featureId]),
        batch.rawReplies,
        assertions,
        batch.screenshotRefs,
        batch.textSnapshotRefs,
        4,
      )
      expect(parsed.outcome).toBe(expectedOutcome)
      expect(() =>
        validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "term", "mac-osc5522-write.test"),
      ).not.toThrow()
    }

    // Case A: Pre-existing empty Terminal start window (id 33, AXStandardWindow, 0 sheets, our window focused/in front)
    // -> excluded from otherWindowsCount & hasQuestion, excludedOtherWindowsCount=1 in record, ZERO title text, row proceeds!
    const noRun = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 0 }],
    })
    assertThroughRunParser(noRun.batch, "unsupported")
    expect(noRun.postedKeys).toEqual(["super+a", "super+c"])
    expect(noRun.helperCalls[0]).toEqual(["dialogs", "1234", "5678", "--counts-only", "--initial-other-windows", "33"])
    const noCallback = JSON.parse(noRun.batch.rawReplies["extensions.osc5522-clipboard.callbackResponse"]!) as {
      dialogBeforeKey: { excludedOtherWindowsCount: number; otherWindowsCount: number; hasQuestion: boolean }
      dialogAfterCopy: { excludedOtherWindowsCount: number; otherWindowsCount: number; hasQuestion: boolean }
      dialogAfter: { excludedOtherWindowsCount: number; otherWindowsCount: number; hasQuestion: boolean }
    }
    expect(noCallback.dialogBeforeKey.excludedOtherWindowsCount).toBe(1)
    expect(noCallback.dialogBeforeKey.otherWindowsCount).toBe(0)
    expect(noCallback.dialogBeforeKey.hasQuestion).toBe(false)
    expect(noCallback.dialogAfterCopy.excludedOtherWindowsCount).toBe(1)
    expect(noCallback.dialogAfter.excludedOtherWindowsCount).toBe(1)
    expect(JSON.stringify(noRun.batch)).not.toContain(START_WINDOW_TITLE)
    expect(noRun.logs.join("\n")).toContain("excludedOtherWindowsCount=1")
    expect(noRun.logs.join("\n")).not.toContain(START_WINDOW_TITLE)

    // Finished Yes with the same excluded start window also passes parseObservation + validateCurrentAssertions.
    const yesRun = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 0 }],
      writeReply: "\x1b]5522;type=write:status=DONE\x1b\\",
      writeUpdatesClipboard: true,
    })
    assertThroughRunParser(yesRun.batch, "supported")
    expect(JSON.stringify(yesRun.batch)).not.toContain(START_WINDOW_TITLE)

    // Case B: Same start window (id 33) WITH an AXSheet child -> NOT excluded, ZERO keys, Open!
    const withSheet = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 1 }],
    })
    expect(withSheet.row.status).toBe("probe-todo")
    expect(withSheet.postedKeys).toEqual([])
    expect(JSON.stringify(withSheet.batch)).not.toContain(START_WINDOW_TITLE)

    // Case C: Brand-new window (id 99, NOT in initialOtherWindowIds) with the exact same title -> NOT excluded, ZERO keys, Open!
    const newWindow = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 99, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 0 }],
    })
    expect(newWindow.row.status).toBe("probe-todo")
    expect(newWindow.postedKeys).toEqual([])
    expect(JSON.stringify(newWindow.batch)).not.toContain(START_WINDOW_TITLE)

    // Case D: Start window (id 33) with unreadable AXSubrole (null) -> NOT excluded, ZERO keys, Open!
    const unreadableSubrole = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: null, sheets: 0 }],
    })
    expect(unreadableSubrole.row.status).toBe("probe-todo")
    expect(unreadableSubrole.postedKeys).toEqual([])
    expect(JSON.stringify(unreadableSubrole.batch)).not.toContain(START_WINDOW_TITLE)

    // Case E: Start window (id 33) when our window loses focus/in-front (condition d fails) -> NOT excluded, ZERO keys, Open!
    const lostFocus = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 0 }],
      focus: { frontmost: true, focused: false, inFront: true },
    })
    expect(lostFocus.row.status).toBe("probe-todo")
    expect(lostFocus.postedKeys).toEqual([])

    // Case F: our window has the focus, but the app's window list names only the start window (@dev/43 17bc6082):
    // nobody looked at our own window's sheets, so the count is unknown -> ZERO keys, Open.
    const partialList = await driveScenario({
      initialOtherWindowIds: [33],
      otherWindows: [{ id: 33, title: START_WINDOW_TITLE, subrole: "AXStandardWindow", sheets: 0 }],
      ownedWindowListed: false,
    })
    expect(partialList.row.status).toBe("probe-todo")
    expect(partialList.postedKeys).toEqual([])
    const partial = JSON.parse(partialList.batch.rawReplies["extensions.osc5522-clipboard.callbackResponse"]!) as {
      dialogBeforeKey: { sheets: number | null; hasQuestion: boolean | null }
    }
    expect(partial.dialogBeforeKey).toMatchObject({ sheets: null, hasQuestion: null })
  })
})
