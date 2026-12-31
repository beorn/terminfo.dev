/**
 * Tests for hosted macOS OSC 5522 write probe on Terminal.app and iTerm2 (#34529 Piece 45 point 7, @cpo/term 7b5e5958).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc5522WriteResult`) and
 * `createDarwinOsc5522WriteDriver` and verifies:
 * - No when app's own Copy updates pbpaste, CSI c answers, no 5522 reply or error status arrives, and pbpaste still holds control text;
 * - Yes when status=DONE arrives before CSI c and pbpaste holds the written text;
 * - Initial DECRQM "4" (iTerm2) or silence (Terminal.app) alone decides nothing;
 * - Every safeguard mutation (control Copy fails, CSI c unanswered, dialog/sheet pops up, status=DONE without clipboard change,
 *   clipboard changes without status=DONE, status=EPERM/EBUSY) stays Open (`probe-todo`), never Yes or No;
 * - Prior clipboard text is never read or stored.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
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
  readonly dialogAfter?: boolean
}

async function runMacOsc5522(opts: Sim5522Opts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const appId = opts.appId ?? "terminal-app"
  let clipboard = "SENSITIVE_PRIOR_USER_CLIPBOARD_NEVER_READ"
  let screenText = ""
  const postedKeys: string[] = []
  let readPriorClipboard = false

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
    postKey: async (keysym) => {
      postedKeys.push(keysym)
      if (keysym === "super+c" && (opts.copyWorks ?? true)) {
        clipboard = `${screenText}\n`
      }
    },
    run: async (_file, args) => {
      expect(args[0]).toBe("dialogs")
      return JSON.stringify({
        frontmostPid: 1234,
        otherWindows: [],
        sheets: opts.dialogAfter && postedKeys.includes("super+c") && screenText !== "" ? 1 : 0,
        question: opts.dialogAfter ? "Allow paste?" : null,
      })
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
    }
  } finally {
    process.stdout.write = origWrite
  }
}

// @failure Hosted macOS OSC 5522 write probe skips Copy control, trusts DECRQM Ps=4 alone, reads prior clipboard, or ignores dialogs.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc5522WriteResult.
describe("Hosted macOS OSC 5522 write probe for Terminal.app and iTerm2 (Piece 45 point 7)", () => {
  it.each([
    ["terminal-app", ""],
    ["iterm2", "\x1b[?5522;4$y"],
  ] as const)(
    "grades %s unsupported when app Copy works, CSI c answers, no 5522 reply arrives, and pbpaste keeps control text",
    async (appId, decrpmReply) => {
      const { row, postedKeys, readPriorClipboard } = await runMacOsc5522({ appId, decrpmReply })
      expect(readPriorClipboard).toBe(false)
      expect(postedKeys).toEqual(["super+a", "super+c"])
      expect(row?.status).toBe("unsupported")
      expect(JSON.stringify(row)).not.toContain("SENSITIVE_PRIOR_USER_CLIPBOARD_NEVER_READ")
    },
  )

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
    // Safeguard 2: dialog/sheet opened -> open, nothing pressed
    expect((await runMacOsc5522({ dialogAfter: true })).row?.status).toBe("probe-todo")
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
})
