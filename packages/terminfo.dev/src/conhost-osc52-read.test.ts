// @failure Classic Windows conhost OSC 52 read grades No without writing & reading back invented text,
// asking twice (BEL and ESC \) with CPR after each, confirming the clipboard still holds that text,
// confirming no new window appeared, and never reading or storing pre-existing clipboard contents (#34529 Piece 80 point 5).
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> liveClipboardProbe (conhostOsc52ReadWindowCheck).
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"
import { windowsClipboard, type OwnedConsole, type Win32ClipboardOs } from "./windows-clipboard.ts"

const ROOT = fileURLToPath(new URL("../../..", import.meta.url))

const OWNED_TERMINAL = {
  geometrySource: "GetConsoleScreenBufferInfo on test console",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "GetConsoleScreenBufferInfo" },
  summary: "{}",
  readGeometry: async () => ({
    status: "measured" as const,
    rows: 30,
    cols: 100,
    source: "GetConsoleScreenBufferInfo",
  }),
  dispose: async () => {},
}

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
})

interface ConhostOsc52SimOpts {
  subjectId?: "conhost" | "windows-terminal"
  preExistingClipboardText?: string
  belReply?: "cpr-only" | "osc52-nonce" | "extra-bytes" | "timeout"
  stReply?: "cpr-only" | "osc52-nonce" | "extra-bytes" | "timeout"
  corruptClipboardAfterRead?: boolean
  newWindowAppears?: boolean
  /** Window appears this many ms after the second OSC 52 query is answered (real timer). */
  lateWindowDelayMs?: number
  lists?: "both-empty" | "last-empty" | "last-without-console"
}

async function runConhostOsc52Read(opts: ConhostOsc52SimOpts = {}) {
  spies.push(vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true))
  const subjectId = opts.subjectId ?? "conhost"
  const belReply = opts.belReply ?? "cpr-only"
  const stReply = opts.stReply ?? "cpr-only"

  const clipState = {
    open: false,
    formats: opts.preExistingClipboardText ? 1 : 0,
    owner: opts.preExistingClipboardText ? 0x1234n : 0n,
    text: opts.preExistingClipboardText ?? (null as string | null),
    readTextCallsWithPreExisting: 0,
  }
  const consoleHwnd = 0x9004c2n
  const clipOs: Win32ClipboardOs = {
    open: () => (clipState.open = true),
    close: () => {
      clipState.open = false
    },
    content(readText = true) {
      if (!readText) {
        return { formats: clipState.formats, owner: clipState.owner, text: null }
      }
      if (clipState.text === opts.preExistingClipboardText && opts.preExistingClipboardText !== undefined) {
        clipState.readTextCallsWithPreExisting += 1
      }
      return { formats: clipState.formats, owner: clipState.owner, text: clipState.text }
    },
    holder: () => `${clipState.formats} formats from foreign window`,
    replace(text) {
      clipState.text = text
      clipState.formats = text === null ? 0 : 1
      clipState.owner = 0n
    },
    windowMenu: () => [],
    menuItems: () => [],
    menuCommand: () => {},
  }
  const ownConsole: OwnedConsole = {
    hwnd: consoleHwnd,
    os: clipOs,
    assertOwned: () => {},
    step: async (act) => act(),
  }
  const clipboard = windowsClipboard(() => ownConsole)

  const writes: string[] = []
  let queryCount = 0
  let windowCheckCalls = 0
  let lateWindowVisible = false
  let lateWindowTimer: ReturnType<typeof setTimeout> | undefined
  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    writes.push(text)
    if (text.includes("\x1b]52;c;?\x07\x1b[6n")) {
      queryCount += 1
      if (belReply === "cpr-only") {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      } else if (belReply === "osc52-nonce") {
        const b64 = Buffer.from(clipState.text ?? "", "utf8").toString("base64")
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b]52;c;${b64}\x07\x1b[1;1R`)))
      } else if (belReply === "extra-bytes") {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("noise\x1b[1;1R")))
      }
    } else if (text.includes("\x1b]52;c;?\x1b\\\x1b[6n")) {
      queryCount += 1
      if (opts.corruptClipboardAfterRead) {
        clipState.text = "terminfo-osc52-00000000-0000-4000-8000-000000000000"
      }
      if (stReply === "cpr-only") {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      } else if (stReply === "osc52-nonce") {
        const b64 = Buffer.from(clipState.text ?? "", "utf8").toString("base64")
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b]52;c;${b64}\x1b\\\x1b[1;1R`)))
      } else if (stReply === "extra-bytes") {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b]52;c;\x1b[1;1R")))
      }
      if (opts.lateWindowDelayMs !== undefined) {
        lateWindowTimer = setTimeout(() => {
          lateWindowVisible = true
        }, opts.lateWindowDelayMs)
      }
    } else if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
    }
    return true
  }) as typeof process.stdout.write

  const baselineWin = {
    own: true,
    hwnd: "0x9004c2",
    ownerPid: 4242,
    className: "ConsoleWindowClass",
    width: 800,
    height: 600,
  }
  const popupWin = { own: false, hwnd: "0xdeadbeef", ownerPid: 7777, className: "#32770", width: 320, height: 180 }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc52-read"],
      subject: {
        kind: "term",
        id: subjectId,
        version: subjectId === "conhost" ? "10.0.26100.34029" : "1.25.261109001",
        os: "windows",
      },
      ownedTerminal: { ...OWNED_TERMINAL, clipboard },
      conhostOsc52ReadWindowCheck: {
        assertOwned: () => {},
        listVisibleWindows: async () => {
          windowCheckCalls += 1
          if (opts.lists === "both-empty") return []
          if (opts.lists && windowCheckCalls > 1) return opts.lists === "last-empty" ? [] : [popupWin]
          if (opts.lateWindowDelayMs !== undefined) {
            return lateWindowVisible ? [baselineWin, popupWin] : [baselineWin]
          }
          return opts.newWindowAppears && windowCheckCalls > 1 ? [baselineWin, popupWin] : [baselineWin]
        },
      },
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.osc52-read")!,
      writes,
      queryCount,
      clipState,
    }
  } finally {
    if (lateWindowTimer !== undefined) clearTimeout(lateWindowTimer)
    process.stdout.write = origWrite
    await clipboard.dispose()
  }
}

describe("Classic Windows conhost OSC 52 read (#34529 Piece 80 point 5)", () => {
  test("grades Unsupported (No) when invented text is written & read back, BEL and ST both return only CPR, clipboard keeps text, and no new window appears; passes parseObservation, validateCurrentAssertions, and parseRun", async () => {
    const { batch, row, writes } = await runConhostOsc52Read()
    expect(row.status).toBe("unsupported")
    const obs = batch.observations.find((o) => o.featureId === "extensions.osc52-read")!
    expect(obs.outcome).toBe("unsupported")
    expect(obs.assertionType).toBe("query_reply")
    const joined = writes.join("")
    expect(joined).toContain("\x1b]52;c;?\x07\x1b[6n")
    expect(joined).toContain("\x1b]52;c;?\x1b\\\x1b[6n")
    const summary = JSON.parse(batch.rawReplies["extensions.osc52-read.callbackResponse"]!)
    expect(summary).toMatchObject({
      bel: { reply: "cursor only", bytes: 6 },
      st: { reply: "cursor only", bytes: 6 },
      clipboardMatchedBefore: true,
      clipboardMatchedAfter: true,
      newWindows: [],
    })
    // Never logs the clipboard nonce itself inside summary.
    expect(JSON.stringify(summary)).not.toContain("terminfo-osc52-")

    const parsedObs = parseObservation(
      JSON.parse(JSON.stringify(obs)),
      "run.json",
      new Set(["extensions.osc52-read"]),
      batch.rawReplies,
      JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc52-read"))),
      batch.screenshotRefs,
    )
    expect(parsedObs.outcome).toBe("unsupported")
    expect(() =>
      validateCurrentAssertions(
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc52-read"))),
        batch.rawReplies,
        JSON.parse(JSON.stringify([row])),
        "term",
        "run.json",
      ),
    ).not.toThrow()

    const snapshot = probeSuiteSnapshot(ROOT)
    const suite = await derivedSuiteManifest(snapshot, ROOT)
    const subject = {
      kind: "term" as const,
      id: "conhost",
      version: "10.0.26100.34029",
      os: "windows" as const,
      osVersion: "10.0.26100",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    }
    const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
    const parsedRun = parseRun(
      "run.json",
      JSON.stringify({
        schemaVersion: 4,
        source: { kind: "live" },
        runId: "b".repeat(32),
        suiteId: suite.probeHash,
        probeHash: suite.probeHash,
        sourceRevision: "0".repeat(40),
        intendedSubject: subject,
        subject,
        identity: "verified",
        measuredAt: "2026-12-31T23:55:00.000Z",
        origin: { kind: "collector" },
        results: suite.catalogIds.map(
          (id) =>
            resultsById.get(id) ?? {
              featureId: id,
              status: "probe-todo" as const,
              attempt: { scope: "none" as const },
              tests: [],
              reason: "Not selected",
            },
        ),
        assertions: batch.assertions,
        rawReplies: {
          ...batch.rawReplies,
          "collector.traceManifest": JSON.stringify({ blobs: [] }),
        },
        screenshotRefs: batch.screenshotRefs,
      }),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc52-read")?.status).toBe("unsupported")
  })

  test("an answer with our own text stays Open, after every check has run, and its bytes stay out of the row", async () => {
    for (const which of ["belReply", "stReply"] as const) {
      const { batch, row, queryCount } = await runConhostOsc52Read({ [which]: "osc52-nonce" })
      expect(row.status).toBe("probe-todo")
      expect(row.tests[0]?.reason).toContain("our text came back")
      expect(queryCount).toBe(2)
      const summary = JSON.parse(batch.rawReplies["extensions.osc52-read.callbackResponse"]!)
      expect(JSON.stringify(summary)).toContain('"reply":"our text"')
      expect(JSON.stringify([summary, row, batch.observations])).not.toMatch(/\]52;c;|terminfo-osc52-/)
      const windowToo = await runConhostOsc52Read({ [which]: "osc52-nonce", newWindowAppears: true })
      expect(windowToo.row.status).toBe("probe-todo")
    }
    const noise = await runConhostOsc52Read({ belReply: "extra-bytes" })
    expect(JSON.stringify([noise.row, noise.batch.observations])).not.toContain("noise")
  }, 15_000)

  test("a list of windows that is empty or lacks our own console is never a No", async () => {
    for (const lists of ["both-empty", "last-empty", "last-without-console"] as const) {
      const { row } = await runConhostOsc52Read({ lists })
      expect(row.status, lists).toBe("probe-todo")
      expect(row.tests[0]?.reason).toContain("lacks our own console window")
    }
  }, 15_000)

  test("stays Open (probe-todo) if CPR fails, extra bytes arrive, clipboard changes, or a new window appears", async () => {
    expect((await runConhostOsc52Read({ belReply: "extra-bytes" })).row.status).toBe("probe-todo")
    expect((await runConhostOsc52Read({ stReply: "extra-bytes" })).row.status).toBe("probe-todo")
    expect((await runConhostOsc52Read({ belReply: "timeout" })).row.status).toBe("probe-todo")
    expect((await runConhostOsc52Read({ stReply: "timeout" })).row.status).toBe("probe-todo")
    const newWin = await runConhostOsc52Read({ newWindowAppears: true })
    expect(newWin.row.status).toBe("probe-todo")
    expect(newWin.row.tests[0]?.reason).toContain("#32770")
    expect(newWin.row.tests[0]?.reason).toContain("0xdeadbeef")
  }, 20_000)

  test("leaves the row Open (probe-todo) when a window appears 500 ms after the last answer", async () => {
    const lateWin = await runConhostOsc52Read({ lateWindowDelayMs: 500 })
    expect(lateWin.row.status).toBe("probe-todo")
    expect(lateWin.row.tests[0]?.reason).toContain("#32770")
    expect(lateWin.row.tests[0]?.reason).toContain("0xdeadbeef")
  }, 10_000)

  test("refuses immediately without reading or storing pre-existing clipboard text", async () => {
    const secret = "SECRET-PREEXISTING-CLIPBOARD-DO-NOT-READ"
    let readWithPreExisting = 0
    const clipOs: Win32ClipboardOs = {
      open: () => true,
      close: () => {},
      content(readText = true) {
        if (readText) readWithPreExisting += 1
        return { formats: 1, owner: 0x1234n, text: readText ? secret : null }
      },
      holder: () => "1 formats from foreign window",
      replace: () => {
        throw new Error("should never overwrite pre-existing clipboard")
      },
      windowMenu: () => [],
      menuItems: () => [],
      menuCommand: () => {},
    }
    const ownConsole: OwnedConsole = {
      hwnd: 0x9004c2n,
      os: clipOs,
      assertOwned: () => {},
      step: async (act) => act(),
    }
    const clipboard = windowsClipboard(() => ownConsole)
    spies.push(vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true))
    await expect(
      runProbeBatch({
        ids: ["extensions.osc52-read"],
        subject: { kind: "term", id: "conhost", version: "10.0.26100.34029", os: "windows" },
        ownedTerminal: { ...OWNED_TERMINAL, clipboard },
        conhostOsc52ReadWindowCheck: {
          assertOwned: () => {},
          listVisibleWindows: async () => [],
        },
      }),
    ).rejects.toThrow("expected an empty one")
    expect(readWithPreExisting).toBe(0)
    await clipboard.dispose()
  })

  test("does not pass conhostOsc52ReadWindowCheck to non-conhost Windows terminals", async () => {
    const res = await runConhostOsc52Read({ subjectId: "windows-terminal" })
    expect(res.row.status).toBe("probe-todo")
  })
})
