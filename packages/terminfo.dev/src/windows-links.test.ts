// @failure Generic Windows URL opener, loopback link catcher, Ctrl+click input, or Windows OSC 8
// picture+pointer+Ctrl+click+direct-open-last probe breaks ordering, clicks extra locations, misgrades
// on Edge first-start prompt / new window / hover change / missing pointer proof, or hardcodes conhost
// outside collector wiring (#34529 Piece 80 point 6).
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> windowsOsc8LinkResult + windows-links.ts + windows-input.ts.
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { CapturePixelGeometry, ObservationFrame, WindowsOsc8VisibleWindow } from "@terminfo/probe-defs"
import { WINDOWS_OSC8_CLICK_WAIT_MS, WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"
import {
  conhostInputSelection,
  createWindowsInputMechanism,
  type Win32InputEvent,
  type Win32InputOs,
} from "./windows-input.ts"
import { createWindowsLinkCatcher, createWindowsOsc8LinkDriver, openWindowsUrl } from "./windows-links.ts"

const ROOT = fileURLToPath(new URL("../../..", import.meta.url))

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`

const GEOMETRY: CapturePixelGeometry = {
  cols: 80,
  rows: 24,
  textWidth: 640,
  textHeight: 384,
  cellWidth: 8,
  cellHeight: 16,
  windowWidth: 660,
  windowHeight: 404,
}
const TEXT_ORIGIN = { x: 10, y: 12 }

const OWNED_TERMINAL = {
  geometrySource: "GetConsoleScreenBufferInfo",
  geometryAtGrant: { status: "measured" as const, rows: 24, cols: 80, source: "GetConsoleScreenBufferInfo" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 24, cols: 80, source: "GetConsoleScreenBufferInfo" }),
  dispose: async () => {},
}

const BASELINE_WINDOWS: readonly WindowsOsc8VisibleWindow[] = [
  { className: "ConsoleWindowClass", height: 404, hwnd: "0x30182", own: true, ownerPid: 660, width: 660 },
  { className: "Shell_TrayWnd", height: 48, hwnd: "0x10010", own: false, ownerPid: 100, width: 1920 },
]

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
})

interface Osc8SimOptions {
  subjectId?: "conhost" | "windows-terminal" | "alacritty"
  pointerOffsetCol?: number
  sgr4MatchesPlain?: boolean
  osc8UnderlinedOnPrint?: boolean
  osc8ChangesOnHover?: boolean
  ctrlClickOpensLink?: boolean
  newWindowOnCtrlClick?: boolean
  otherAddressOnCtrlClick?: boolean
  lists?: "both-empty" | "last-empty"
  directOpenPromptBlocks?: boolean
  waitAfterCtrlClickMs?: number
  /** How long the machine takes to open a link directly. */
  directOpenTakesMs?: number
  lateOsc8HitDuringDirectOpen?: boolean
  conhostLowercaseMotion?: boolean
  /** A link that something before this test opened and never closed; this console underlines every linked word. */
  linkLeftOpen?: boolean
  /** Stand-in for classic conhost QuickEdit: a click with mouse reports off holds back every console write until a key arrives (#34529 Piece 89 A). */
  quickEditSelectOnClick?: boolean
  /** Guard refuses the post-Ctrl+click key. */
  refusePostClickKey?: boolean
  /** Post-Ctrl+click key answers a different byte (or empty string on timeout) instead of "a". */
  postClickKeyReply?: string
}

async function runWindowsOsc8Sim(opts: Osc8SimOptions = {}) {
  spies.push(vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true))
  const subjectId = opts.subjectId ?? "conhost"
  let fakeClockMs = 2_000_000
  const origDateNow = Date.now
  Date.now = () => fakeClockMs

  const eventOrder: string[] = []
  let mouse1000 = false
  let mouse1003 = false
  let mouse1006 = false
  let currentVisual = "blank"
  let openLink = opts.linkLeftOpen === true
  let printedOsc8Url: string | undefined
  let hovering = false
  let moveCount = 0
  let clickCount = 0
  let ctrlClickCount = 0
  let keyCount = 0
  let postClickKeyCount = 0
  let ctrlClicked = false
  let consoleSelecting = false
  let writesWhileSelecting = 0
  const warnings: string[] = []
  let windowAppeared = false
  let listCalls = 0
  let captureCount = 0
  const serverHits: Array<{ url: string; pathname: string; atMs: number }> = []

  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (consoleSelecting) {
      // QuickEdit CONSOLE_SELECTING holds back WriteConsoleWImpl until a key arrives: drop CPR replies to simulate block without hanging tests forever.
      writesWhileSelecting += 1
      eventOrder.push(`write-while-selecting:${JSON.stringify(text)}`)
      return true
    }
    if (text.includes("\x1b[?1000h")) mouse1000 = true
    if (text.includes("\x1b[?1000l")) mouse1000 = false
    if (text.includes("\x1b[?1003h")) mouse1003 = true
    if (text.includes("\x1b[?1003l")) mouse1003 = false
    if (text.includes("\x1b[?1006h")) mouse1006 = true
    if (text.includes("\x1b[?1006l")) mouse1006 = false

    if (/^\x1b\]8;;\x07/.test(text)) openLink = false
    if (openLink && text.includes("link-word")) {
      currentVisual = "osc8-underlined-word"
      eventOrder.push("write:linked")
    } else if (text.includes("\x1b[4mlink-word\x1b[24m")) {
      currentVisual = opts.sgr4MatchesPlain ? "plain-word" : "underlined-word"
      hovering = false
      eventOrder.push("write:underline")
    } else if (text.includes("\x1b]8;;http://127.0.0.1:")) {
      const m = /\x1b\]8;;(http:\/\/127\.0\.0\.1:\d+\/[^\x07]+)\x07/.exec(text)
      printedOsc8Url = m?.[1]
      currentVisual = opts.osc8UnderlinedOnPrint ? "osc8-underlined-word" : "plain-word"
      hovering = false
      eventOrder.push("write:osc8")
    } else if (text.includes("link-word")) {
      currentVisual = "plain-word"
      hovering = false
      eventOrder.push("write:plain")
    } else if (text.includes("\x1b[2J")) {
      currentVisual = "blank"
      hovering = false
    }

    if (text.includes("\x1b[6n")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[1;1R"))
      })
    }
    return true
  }) as typeof process.stdout.write

  const cellFor = (x: number, y: number) => ({
    col: Math.floor((x - TEXT_ORIGIN.x) / GEOMETRY.cellWidth) + 1 + (opts.pointerOffsetCol ?? 0),
    row: Math.floor((y - TEXT_ORIGIN.y) / GEOMETRY.cellHeight) + 1,
  })

  const injectKey = async (keys: string) => {
    keyCount += 1
    if (ctrlClicked) {
      postClickKeyCount += 1
      eventOrder.push(`postClickKey:${keys}`)
      if (opts.refusePostClickKey) throw new Error("guard refused post-click key")
      if (opts.postClickKeyReply !== undefined) {
        if (opts.postClickKeyReply !== "") {
          queueMicrotask(() => {
            process.stdin.emit("data", Buffer.from(opts.postClickKeyReply!))
          })
        }
        return
      }
      consoleSelecting = false
    } else {
      eventOrder.push(`key:${keys}`)
    }
    queueMicrotask(() => {
      process.stdin.emit("data", Buffer.from(keys))
    })
  }

  const injectMove = async (x: number, y: number) => {
    moveCount += 1
    const { col, row } = cellFor(x, y)
    eventOrder.push(`move:${col},${row}:${mouse1003 ? "on" : "off"}`)
    hovering = row >= 2 && col >= 5 && col <= 13
    if (mouse1003 && mouse1006) {
      const suffix = opts.conhostLowercaseMotion === false ? "M" : "m"
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(`\x1b[<35;${col};${row}${suffix}`))
      })
    }
  }

  const injectClick = async (_button: 1, position: { readonly x: number; readonly y: number }) => {
    clickCount += 1
    const { col, row } = cellFor(position.x, position.y)
    eventOrder.push(`click:${col},${row}:${mouse1000 ? "on" : "off"}`)
    if (mouse1000 && mouse1006) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(`\x1b[<0;${col};${row}M\x1b[<0;${col};${row}m`))
      })
    }
  }

  const injectCtrlClick = async (position: { readonly x: number; readonly y: number }) => {
    ctrlClickCount += 1
    ctrlClicked = true
    const { col, row } = cellFor(position.x, position.y)
    eventOrder.push(`ctrlClick:${col},${row}`)
    if (opts.quickEditSelectOnClick !== false && !mouse1000) {
      consoleSelecting = true
    }
    if (opts.ctrlClickOpensLink && printedOsc8Url) {
      serverHits.push({
        url: printedOsc8Url,
        pathname: new URL(printedOsc8Url).pathname,
        atMs: fakeClockMs + 30,
      })
    }
    if (opts.otherAddressOnCtrlClick) {
      serverHits.push({ url: "http://127.0.0.1:49152/other", pathname: "/other", atMs: fakeClockMs + 30 })
    }
    if (opts.newWindowOnCtrlClick) {
      windowAppeared = true
    }
  }

  const driver = createWindowsOsc8LinkDriver({
    createServer: () => ({
      baseUrl: "http://127.0.0.1:49152",
      hits: () => [...serverHits],
      close: () => {
        eventOrder.push("catcher:close")
      },
    }),
    now: () => fakeClockMs,
    sleepMs: async (ms: number) => {
      fakeClockMs += ms
    },
    settleAfterWriteMs: 10,
    waitAfterCtrlClickMs: opts.waitAfterCtrlClickMs ?? 3000,
    directOpenTimeoutMs: opts.directOpenTakesMs === undefined ? 1000 : WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS,
    pollMs: 25,
    openUrl: async (url: string) => {
      eventOrder.push(`openDirect:${new URL(url).pathname}`)
      if (opts.lateOsc8HitDuringDirectOpen && printedOsc8Url) {
        serverHits.push({
          url: printedOsc8Url,
          pathname: new URL(printedOsc8Url).pathname,
          atMs: fakeClockMs + 10,
        })
      }
      fakeClockMs += opts.directOpenTakesMs ?? 0
      if (!opts.directOpenPromptBlocks) {
        serverHits.push({
          url,
          pathname: new URL(url).pathname,
          atMs: fakeClockMs + 40,
        })
      }
    },
    injectMove,
    injectClick,
    injectCtrlClick,
    injectKey,
    ...(opts.postClickKeyReply !== undefined && {
      readKeyAfterClick: async (key: string) => {
        await injectKey(key)
        return { raw: opts.postClickKeyReply!, reason: opts.postClickKeyReply === "" ? "timeout" : "reply" }
      },
    }),
    logWarning: (line: string) => {
      warnings.push(line)
    },
    listVisibleWindows: async () => {
      listCalls += 1
      if (opts.lists === "both-empty" || (opts.lists === "last-empty" && listCalls > 1)) return []
      return windowAppeared
        ? [
            ...BASELINE_WINDOWS,
            { className: "Chrome_WidgetWin_1", height: 700, hwnd: "0x99999", own: false, ownerPid: 8888, width: 1000 },
          ]
        : BASELINE_WINDOWS
    },
  })

  const capture = async (request: { role: ObservationFrame["role"]; label: string }) => {
    captureCount += 1
    fakeClockMs += 20
    const visual =
      currentVisual === "plain-word" && hovering && opts.osc8ChangesOnHover && printedOsc8Url
        ? "osc8-hover-underlined"
        : currentVisual
    const cellDigest = digest(`cells:${visual}`)
    const blankDigest = digest("blank-beside")
    const ref = digest(`${request.label}#${captureCount}`)
    eventOrder.push(`capture:${request.label}`)
    return {
      frame: {
        role: request.role,
        label: request.label,
        capturedAt: fakeClockMs,
        ref,
        pixelsDigest: cellDigest,
        regionDigest: cellDigest,
        regionRectangle: { x: 42, y: 44, width: 72, height: 16 },
        controlRegionDigest: blankDigest,
        controlRegionRectangle: { x: 130, y: 44, width: 72, height: 16 },
        cellCrop: {
          origin: TEXT_ORIGIN,
          box: { x: 42, y: 44, width: 72, height: 16 },
        },
      },
      trace: { adapter: "windows-test", role: request.role, label: request.label },
    }
  }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc8"],
      subject: { kind: "term", id: subjectId, version: "10.0.26100.34029", os: "windows" },
      ownedTerminal: OWNED_TERMINAL,
      // Pass real options.input so unified.ts installs its real readPressed wrapper (CSI 6n before inject).
      input: {
        injectKey,
        injectClick: (button, position) => injectClick(button as 1, position ?? { x: 0, y: 0 }),
        injectMove,
        injectCtrlClick,
      } as never,
      capture,
      prepareCapture: async ({ source }) => {
        source.captureGeometry = {
          source: "test-raster",
          geometry: GEOMETRY,
        }
        return undefined
      },
      windowsOsc8Link: driver,
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.osc8")!,
      eventOrder,
      moveCount,
      clickCount,
      ctrlClickCount,
      keyCount,
      postClickKeyCount,
      writesWhileSelecting,
      warnings,
    }
  } finally {
    process.stdout.write = origWrite
    Date.now = origDateNow
  }
}

describe("Generic Windows URL opener, loopback link catcher, and Ctrl+click input (#34529 Piece 80 point 6)", () => {
  test("openWindowsUrl refuses non-loopback URLs; createWindowsLinkCatcher catches real 127.0.0.1 HTTP hits and returns arrived=false on timeout", async () => {
    await expect(openWindowsUrl("https://example.com/x")).rejects.toThrow(/non-loopback/i)
    await expect(openWindowsUrl("http://localhost:8080/x")).rejects.toThrow(/non-loopback/i)

    const catcher = createWindowsLinkCatcher({
      openUrl: async (url) => {
        if (url.endsWith("/good-hit")) {
          const res = await fetch(url)
          expect(res.status).toBe(200)
        }
      },
      pollMs: 10,
    })
    try {
      const { baseUrl } = await catcher.startCatcher()
      expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      const ok = await catcher.openDirect("/good-hit", 2000)
      expect(ok.arrived).toBe(true)
      expect(ok.elapsedMs).toBeGreaterThanOrEqual(1)
      expect((await catcher.readCatcherHits()).map((h) => h.pathname)).toEqual(["/good-hit"])

      const blocked = await catcher.openDirect("/edge-prompt-blocked", 40)
      expect(blocked.arrived).toBe(false)
    } finally {
      await catcher.closeCatcher()
    }
  })

  test("openDirect counts a hit only when its own timestamp is within timeoutMs (30,000 ms vs 30,001 ms)", async () => {
    let clock = 1_000_000
    const hits: Array<{ url: string; pathname: string; atMs: number }> = []
    const catcher = createWindowsLinkCatcher({
      createServer: () => ({
        baseUrl: "http://127.0.0.1:49152",
        hits: () => [...hits],
        close: () => {},
      }),
      now: () => clock,
      sleepMs: async (ms) => {
        clock += ms
      },
      openUrl: async (url) => {
        const pathname = new URL(url).pathname
        const started = clock
        clock += 30_050
        hits.push({
          url,
          pathname,
          atMs: started + (pathname === "/at-limit" ? 30_000 : 30_001),
        })
      },
    })
    try {
      await catcher.startCatcher()
      const atLimit = await catcher.openDirect("/at-limit", 30_000)
      expect(atLimit).toEqual({ arrived: true, elapsedMs: 30_000 })

      const pastLimit = await catcher.openDirect("/past-limit", 30_000)
      expect(pastLimit).toEqual({ arrived: false, elapsedMs: 30_001 })
    } finally {
      await catcher.closeCatcher()
    }
  })

  test("conhostInputSelection selects pointer for extensions.osc8 and createWindowsInputMechanism.ctrlClick posts atomic Ctrl+click with release guard", async () => {
    expect(conhostInputSelection(["extensions.osc8"])).toBe("pointer")

    const posted: Win32InputEvent[][] = []
    let cursor = { x: 0, y: 0 }
    let fault: "throw" | "focus lost" | "failed release" | number | undefined
    let frontPid = 660
    const hwnd = 0x30182n
    const os: Win32InputOs = {
      currentThreadId: () => 1,
      lastError: () => 0,
      desktops: () => ({ input: "Default", thread: "Default" }),
      integrityLevel: () => 0x2000,
      foreground: () => ({ hwnd: frontPid === 660 ? hwnd : 0x777n, pid: frontPid, tid: 2 }),
      windowAt: () => hwnd,
      focusedWindow: () => ({ hwnd, pid: 660 }),
      rootOf: () => hwnd,
      setForeground: () => true,
      attachThreadInput: () => true,
      windowFrame: () => ({ x: 100, y: 100, width: 660, height: 404 }),
      clientFrame: () => ({ x: 100, y: 100, width: 640, height: 384 }),
      cursor: () => cursor,
      virtualScreen: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      keyScan: () => ({ vk: 0x5a, shiftState: 0 }),
      scanCode: (vk) => (vk === 0x11 ? 0x1d : 0),
      sendInput: (events) => {
        posted.push([...events])
        if (events.length === 1 && events[0]!.kind === "mouse") {
          cursor = { x: 180, y: 160 }
        }
        if (fault === undefined || events.length !== 4)
          return fault === "failed release" && events.length === 2 ? 1 : events.length
        if (fault === "throw") throw new Error("lost")
        if (fault === "focus lost") frontPid = 999
        return typeof fault === "number" ? fault : 2
      },
    }
    const fresh = () =>
      createWindowsInputMechanism({
        pid: 660,
        os,
        consoleWindow: { hwnd, ownerPid: 660, assertOwned: () => {}, lost: new AbortController() },
      }).ctrlClick
    await fresh()(80, 60)
    expect(posted).toHaveLength(2)
    expect(posted[1]!).toEqual([
      { kind: "key", vk: 0x11, scan: 0x1d, flags: 0 },
      { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: 0x0002 },
      { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: 0x0004 },
      { kind: "key", vk: 0x11, scan: 0x1d, flags: 0x0002 },
    ])

    const buttonUp = { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: 0x0004 }
    const ctrlUp = { kind: "key", vk: 0x11, scan: 0x1d, flags: 0x0002 }
    // Move, click, and exactly one release of exactly what is still held; nothing at all once another window is in front.
    for (const [what, released, says] of [
      [0, [], /inserted 0 of 4 events for a Ctrl\+click \(GetLastError 0\); insertion/],
      [1, [[ctrlUp]], /released 1 of 1 owed presses; insertion/],
      [2, [[buttonUp, ctrlUp]], /released 2 of 2 owed presses; insertion/],
      [3, [[ctrlUp]], /released 1 of 1 owed presses; insertion/],
      ["throw", [[buttonUp, ctrlUp]], /SendInput threw for a Ctrl\+click.*released 2 of 2 owed presses/],
      ["failed release", [[buttonUp, ctrlUp]], /released 1 of 2 owed presses; a key or button may still be held/],
      ["focus lost", [], /the release threw.*a key or button may still be held/],
    ] as const) {
      posted.length = 0
      frontPid = 660
      fault = what
      const ctrlClick = fresh()
      await expect(ctrlClick(80, 60), String(what)).rejects.toThrow(says)
      expect(posted.slice(2), String(what)).toEqual(released)
      // The first failure ends all input of the run: another click posts nothing and names the same failure.
      const sofar = posted.length
      await expect(ctrlClick(80, 60), `${what} again`).rejects.toThrow()
      expect(posted, `${what} again`).toHaveLength(sofar)
    }
  })
})

describe("Hosted Windows OSC 8 probe (#34529 Piece 80 point 6)", () => {
  test("ends a link that was left open before the test, so its plain words are plain", async () => {
    const { row, eventOrder } = await runWindowsOsc8Sim({ subjectId: "conhost", linkLeftOpen: true })
    expect(eventOrder).toContain("write:plain")
    expect(eventOrder).not.toContain("write:linked")
    expect(row.status).toBe("unsupported")
  })

  test("grades Unsupported (No) in exact order (pointer+pictures -> Ctrl+click -> direct open LAST) with zero extra clicks; passes parseObservation, validateCurrentAssertions, and parseRun", async () => {
    const { batch, row, eventOrder, clickCount, ctrlClickCount } = await runWindowsOsc8Sim({ subjectId: "conhost" })
    expect(row.status).toBe("unsupported")
    // Only ONE click during mouse-report pointer proof and ONE Ctrl+click on the link — no other click anywhere.
    expect(clickCount).toBe(1)
    expect(ctrlClickCount).toBe(1)

    const clickIdx = eventOrder.findIndex((e) => e.startsWith("click:"))
    const writeOsc8Idx = eventOrder.findIndex((e) => e === "write:osc8")
    const ctrlClickIdx = eventOrder.findIndex((e) => e.startsWith("ctrlClick:"))
    const directOpenIdx = eventOrder.findIndex((e) => e.startsWith("openDirect:/selftest-"))
    expect(clickIdx).toBeGreaterThanOrEqual(0)
    expect(writeOsc8Idx).toBeGreaterThan(clickIdx)
    expect(ctrlClickIdx).toBeGreaterThan(writeOsc8Idx)
    expect(directOpenIdx).toBeGreaterThan(ctrlClickIdx)

    const obs = batch.observations.find((o) => o.featureId === "extensions.osc8")!
    expect(obs.outcome).toBe("unsupported")
    expect(obs.assertionType).toBe("screenshot")
    expect(obs.frames).toHaveLength(5)
    expect(obs.screenshotRef).toBe(obs.frames![4]!.ref)

    const parsedObs = parseObservation(
      JSON.parse(JSON.stringify(obs)),
      "run.json",
      new Set(["extensions.osc8"]),
      batch.rawReplies,
      JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc8"))),
      batch.screenshotRefs,
    )
    expect(parsedObs.outcome).toBe("unsupported")

    const assertions = batch.assertions.filter((a) => a.featureId === "extensions.osc8")
    expect(() =>
      validateCurrentAssertions(
        JSON.parse(JSON.stringify(assertions)),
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
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc8")?.status).toBe("unsupported")
  })

  test("generic Windows probe works for non-conhost terminals too (grades Supported when Ctrl+click opens the hidden OSC 8 URL)", async () => {
    const { row, eventOrder } = await runWindowsOsc8Sim({
      subjectId: "windows-terminal",
      conhostLowercaseMotion: false,
      ctrlClickOpensLink: true,
    })
    expect(row.status).toBe("supported")
    // Direct open wasn't needed because Ctrl+click already proved the catcher with the unguessable hidden URL.
    expect(eventOrder.some((e) => e.startsWith("openDirect:"))).toBe(false)
  })

  // @failure Run 53077125924: everything was silent, but opening a link took 10.7 s there and the click had only got 30 s.
  test("the delivered wait after the click is long enough for the slowest direct opening we accept", async () => {
    const slow = { directOpenTakesMs: 10_662 }
    expect((await runWindowsOsc8Sim({ ...slow, waitAfterCtrlClickMs: 30_000 })).row.status).toBe("probe-todo")
    expect((await runWindowsOsc8Sim({ ...slow, waitAfterCtrlClickMs: WINDOWS_OSC8_CLICK_WAIT_MS })).row.status).toBe(
      "unsupported",
    )
    expect(WINDOWS_OSC8_CLICK_WAIT_MS).toBeGreaterThanOrEqual(3 * WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS)

    // Boundary through the real caller: 30,000 ms arrives and grades No; 30,001 ms times out direct open.
    const atLimit = await runWindowsOsc8Sim({
      directOpenTakesMs: WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS - 40,
      waitAfterCtrlClickMs: WINDOWS_OSC8_CLICK_WAIT_MS,
    })
    expect(atLimit.row.status).toBe("unsupported")
    const pastLimit = await runWindowsOsc8Sim({
      directOpenTakesMs: WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS - 39,
      waitAfterCtrlClickMs: WINDOWS_OSC8_CLICK_WAIT_MS,
    })
    expect(pastLimit.row.status).toBe("probe-todo")
    expect(pastLimit.row.tests[0]?.reason).toMatch(/prompted on first start.*nothing pressed/i)
  })

  test("stays Open (probe-todo) on Edge first-start prompt, new window, hover/print pixel change, bad pointer cell, missing underline control, or late OSC 8 hit", async () => {
    const promptBlocked = await runWindowsOsc8Sim({ directOpenPromptBlocks: true })
    expect(promptBlocked.row.status).toBe("probe-todo")
    expect(promptBlocked.row.tests[0]?.reason).toMatch(/prompted on first start.*nothing pressed/i)

    const tooShort = await runWindowsOsc8Sim({ waitAfterCtrlClickMs: 500 })
    expect(tooShort.row.status).toBe("probe-todo")
    expect(tooShort.row.tests[0]?.reason).toMatch(/after the Ctrl\+click was too short/)

    const newWin = await runWindowsOsc8Sim({ newWindowOnCtrlClick: true })
    expect(newWin.row.status).toBe("probe-todo")
    expect(newWin.row.tests[0]?.reason).toMatch(/Chrome_WidgetWin_1.*nothing pressed/i)

    const hoverChanged = await runWindowsOsc8Sim({ osc8ChangesOnHover: true })
    expect(hoverChanged.row.status).toBe("probe-todo")
    expect(hoverChanged.row.tests[0]?.reason).toMatch(/changed on hover/i)
    expect(hoverChanged.batch.observations.find((o) => o.featureId === "extensions.osc8")?.screenshotRef).toBeTruthy()

    const printChanged = await runWindowsOsc8Sim({ osc8UnderlinedOnPrint: true })
    expect(printChanged.row.status).toBe("probe-todo")
    expect(printChanged.row.tests[0]?.reason).toMatch(/differed from plain text/i)
    expect(printChanged.batch.observations.find((o) => o.featureId === "extensions.osc8")?.screenshotRef).toBeTruthy()

    // The link's own address arriving decides nothing beside a new window or another address.
    for (const beside of ["newWindowOnCtrlClick", "otherAddressOnCtrlClick"] as const) {
      const both = await runWindowsOsc8Sim({ ctrlClickOpensLink: true, [beside]: true })
      expect(both.row.status, beside).toBe("probe-todo")
    }
    for (const lists of ["both-empty", "last-empty"] as const) {
      for (const ctrlClickOpensLink of [true, false]) {
        const incomplete = await runWindowsOsc8Sim({ lists, ctrlClickOpensLink })
        expect(incomplete.row.status, lists).toBe("probe-todo")
        expect(incomplete.row.tests[0]?.reason).toContain("lacks our own console window")
      }
    }

    const wrongCell = await runWindowsOsc8Sim({ pointerOffsetCol: 4 })
    expect(wrongCell.row.status).toBe("probe-todo")
    expect(wrongCell.row.tests[0]?.reason).toMatch(/arrived at/i)

    const noUnderlineControl = await runWindowsOsc8Sim({ sgr4MatchesPlain: true })
    expect(noUnderlineControl.row.status).toBe("probe-todo")
    expect(noUnderlineControl.row.tests[0]?.reason).toMatch(/SGR 4 underline control/i)

    const lateHit = await runWindowsOsc8Sim({ lateOsc8HitDuringDirectOpen: true })
    expect(lateHit.row.status).toBe("probe-todo")
    expect(lateHit.row.tests[0]?.reason).toMatch(/arrived late/i)
  })

  // @failure On classic conhost with QuickEdit on, a Ctrl+click with mouse reports off holds back every console write
  //   until a key arrives; writing CSI 6n (via queryCursorPosition or readPressed) or endCaptureLifecycle hangs forever
  //   (#34529 Piece 89 A, run 53069241607).
  test("QuickEdit selection after Ctrl+click: ordinary readPressed would write CSI 6n into a held-back console, while readKeyAfterClick sends 'a' first and unblocks writes", async () => {
    // 1. Prove the real caller with options.input + QuickEdit selection-on-click finishes cleanly with ZERO writes while selecting.
    const noRun = await runWindowsOsc8Sim({ subjectId: "conhost", quickEditSelectOnClick: true })
    expect(noRun.row.status).toBe("unsupported")
    expect(noRun.writesWhileSelecting).toBe(0)
    expect(noRun.warnings).toEqual([])
    expect(noRun.moveCount).toBe(6)
    expect(noRun.clickCount).toBe(1)
    expect(noRun.ctrlClickCount).toBe(1)
    expect(noRun.keyCount).toBe(3)
    expect(noRun.postClickKeyCount).toBe(1)
    const ctrlIdx = noRun.eventOrder.findIndex((e) => e.startsWith("ctrlClick:"))
    const postKeyIdx = noRun.eventOrder.indexOf("postClickKey:a")
    expect(postKeyIdx).toBeGreaterThan(ctrlIdx)

    // 2. Prove that unified.ts's real readPressed (installed whenever options.input is present) writes CSI 6n
    //    into a held-back console BEFORE calling injectKey, so using ctx.readInjected after Ctrl+click would hang.
    let selecting = true
    let blockedWrite = false
    let keySent = false
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (selecting && text.includes("\x1b[6n")) {
        blockedWrite = true
        // Bounded stand-in: drop reply so queryCursorPosition times out cleanly instead of hanging forever.
        return true
      }
      return origWrite(chunk)
    }) as typeof process.stdout.write
    try {
      const batch = await runProbeBatch({
        ids: ["input.xtest-key"],
        subject: { kind: "term", id: "conhost", version: "10.0.26100.34029", os: "windows" },
        ownedTerminal: OWNED_TERMINAL,
        input: {
          injectKey: async () => {
            keySent = true
            selecting = false
          },
          injectClick: async () => {},
        } as never,
      })
      expect(blockedWrite).toBe(true)
      expect(keySent).toBe(false)
      expect(batch.results.find((r) => r.featureId === "input.xtest-key")?.status).toBe("probe-todo")
    } finally {
      process.stdout.write = origWrite
    }
  })

  test("no-key exits after Ctrl+click send no key on new window/incomplete list/foreign hit, skip endCaptureLifecycle writes, and log one plain sentence to stderr", async () => {
    for (const [label, opts, expectPostKey] of [
      ["new window", { newWindowOnCtrlClick: true }, 0],
      ["incomplete window list", { lists: "last-empty" as const }, 0],
      ["foreign address", { otherAddressOnCtrlClick: true }, 0],
      ["guard refuses key", { refusePostClickKey: true }, 1],
      ["key answers wrong byte", { postClickKeyReply: "b" }, 1],
      ["key answers empty", { postClickKeyReply: "" }, 1],
    ] as const) {
      const res = await runWindowsOsc8Sim({ subjectId: "conhost", quickEditSelectOnClick: true, ...opts })
      expect(res.row.status, label).toBe("probe-todo")
      expect(res.postClickKeyCount, label).toBe(expectPostKey)
      expect(res.writesWhileSelecting, label).toBe(0)
      expect(res.warnings, label).toHaveLength(1)
      expect(res.warnings[0], label).toContain("exited after Ctrl+click and no key came back")
      expect(res.warnings[0], label).toContain("may still hold back writes")
      if (label === "new window") expect(res.keyCount).toBe(2)
      if (label === "guard refuses key")
        expect(res.row.tests[0]?.reason).toMatch(/guarded key after Ctrl\+click was refused/)
      if (label === "key answers wrong byte") expect(res.row.tests[0]?.reason).toMatch(/answered "b" instead of "a"/)
    }
  })
})
