/**
 * @failure A classic console run reads the wrong window, mistakes its internal title for the visible caption, or loses its owned window during a read.
 * @level l2
 * @consumer Windows pixel capture on the classic conhost arm (#41648).
 * @testonly none
 * @reach none
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, expect, test, vi } from "vitest"
import { type ProbeSubject } from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"
import {
  createWindowsCapture,
  createWindowsSyncOutputStreamDriver,
  loadWin32CaptureOs,
  MAX_TOP_LEVEL_WINDOWS,
  scanBgraMarker,
  selectWindowsCaptureWindow,
  windowsCaptureGdi32Declaration,
  type Win32CaptureFfi,
  type Win32CaptureOs,
  type Win32CaptureWindow,
} from "./windows-capture.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))

afterEach(() => {
  vi.restoreAllMocks()
})

const APP_PID = 6112
const CONSOLE_PID = 660
const CONSOLE_HWND = 0x30182n
const OTHER_HWND = 0x40100n

const consoleWindow = (over: Partial<Win32CaptureWindow> = {}): Win32CaptureWindow => ({
  hwnd: CONSOLE_HWND,
  ownerPid: CONSOLE_PID,
  visible: true,
  iconic: false,
  className: "ConsoleWindowClass",
  dpi: 96,
  client: { width: 960, height: 480 },
  window: { x: 0, y: 0, width: 976, height: 519 },
  ...over,
})

const fakeOs = (rows: () => readonly Win32CaptureWindow[], asked: (bigint | undefined)[]) =>
  ({
    windowTitle(): string {
      throw new Error("unexpected caption read")
    },
    enumerateOwnedWindows(appPid: number, consoleHwnd?: bigint): Win32CaptureWindow[] {
      expect(appPid).toBe(APP_PID)
      asked.push(consoleHwnd)
      return [...rows()]
    },
    captureClientBgra(_hwnd: bigint, width: number, height: number): Uint8Array {
      return new Uint8Array(width * height * 4)
    },
  }) satisfies Win32CaptureOs

const checkpoint = (featureId: string) => ({ featureId, role: "target" as const, label: featureId })

test("selects the console window this run is bound to, though another process owns it", () => {
  const census = selectWindowsCaptureWindow([consoleWindow()], APP_PID, CONSOLE_HWND, CONSOLE_HWND)
  expect(census.selected.window.hwnd).toBe(CONSOLE_HWND)
  expect(census.selected.disposition).toBe("selected")
})

test("refuses the bound console window when the run passes no console handle", () => {
  expect(() => selectWindowsCaptureWindow([consoleWindow()], APP_PID)).toThrow("found 0 candidates")
})

test("still refuses a bound handle that is absent from a census taken without a console handle", () => {
  expect(() => selectWindowsCaptureWindow([consoleWindow()], APP_PID, CONSOLE_HWND)).toThrow("no longer present")
})

test("selects the console window beside a visible window of the measured app, which it names a rival", () => {
  const appWindow = consoleWindow({ hwnd: OTHER_HWND, ownerPid: APP_PID, className: "BunWindowClass" })
  const census = selectWindowsCaptureWindow([consoleWindow(), appWindow], APP_PID, CONSOLE_HWND, CONSOLE_HWND)
  expect(census.selected.window.hwnd).toBe(CONSOLE_HWND)
  expect(census.ownedWindows.find((row) => row.window.hwnd === OTHER_HWND)?.disposition).toBe("rival")
})

test("refuses a bound console window that is hidden", () => {
  expect(() =>
    selectWindowsCaptureWindow([consoleWindow({ visible: false })], APP_PID, CONSOLE_HWND, CONSOLE_HWND),
  ).toThrow("is unusable (hidden)")
})

test("asks the window list with the bound console handle at install and twice for each picture", async () => {
  const directory = mkdtempSync(join(tmpdir(), "conhost-capture-"))
  try {
    const asked: (bigint | undefined)[] = []
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      os: fakeOs(() => [consoleWindow()], asked),
      onRetained: () => {},
    })
    expect(capture.windowId).toBe("0x30182")
    expect(asked).toEqual([CONSOLE_HWND])
    await capture.captureRaw(checkpoint("conhost.window"))
    expect(asked).toEqual([CONSOLE_HWND, CONSOLE_HWND, CONSOLE_HWND])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("the console reads the visible caption and checks ownership on both sides of the read", async () => {
  const directory = mkdtempSync(join(tmpdir(), "conhost-title-"))
  const diagnostics = vi.spyOn(process.stderr, "write").mockReturnValue(true)
  try {
    let identity = CONSOLE_HWND
    let changeDuringRead = false
    let caption = "visible 🐚"
    let reads = 0
    let internalReads = 0
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(identity),
      readInternalTitle: () => {
        internalReads++
        return "🐚"
      },
      os: {
        ...fakeOs(() => [consoleWindow()], []),
        windowTitle(hwnd) {
          expect(hwnd).toBe(CONSOLE_HWND)
          reads++
          if (changeDuringRead) identity = OTHER_HWND
          return caption
        },
      },
      onRetained: () => {},
    })
    expect(capture.readTitle()).toBe("visible 🐚")
    expect(capture.readTitle()).toBe("visible 🐚")
    expect(internalReads).toBe(1)
    const log = diagnostics.mock.calls.map(([line]) => String(line)).join("")
    expect(log).toContain("prefixLength=8")
    expect(log).not.toContain("🐚")
    caption = ""
    expect(capture.readTitle()).toBe("")
    caption = "cannot restore\x07"
    expect(() => capture.readTitle()).toThrow(/control character/)
    caption = "visible"
    changeDuringRead = true
    expect(() => capture.readTitle()).toThrow(/different console/)
    expect(() => capture.readTitle()).toThrow(/different console/)
    expect(reads).toBe(5)
  } finally {
    diagnostics.mockRestore()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("another app's title is its own window's, never the hidden console's, and only while that window is there", async () => {
  const directory = mkdtempSync(join(tmpdir(), "other-windows-app-"))
  try {
    let windows = [consoleWindow({ ownerPid: APP_PID })]
    let closesDuringRead = false
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      readInternalTitle: () => {
        throw new Error("asked the hidden console")
      },
      os: {
        ...fakeOs(() => windows, []),
        windowTitle(hwnd) {
          expect(hwnd).toBe(CONSOLE_HWND)
          if (closesDuringRead) windows = []
          return "the tab's title"
        },
      },
      onRetained: () => {},
    })
    expect(capture.consoleWindow).toBeUndefined()
    expect(capture.readTitle()).toBe("the tab's title")
    closesDuringRead = true
    expect(() => capture.readTitle()).toThrow()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("the console refuses a new attachment even if the old window is still visible", async () => {
  const directory = mkdtempSync(join(tmpdir(), "conhost-input-"))
  try {
    let identity = CONSOLE_HWND
    let ownerPid = CONSOLE_PID
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(identity),
      os: fakeOs(() => [consoleWindow({ ownerPid })], []),
      onRetained: () => {},
    })
    expect(capture.consoleWindow).toMatchObject({ hwnd: CONSOLE_HWND, ownerPid: CONSOLE_PID })
    capture.consoleWindow!.assertOwned()
    identity = OTHER_HWND
    expect(() => capture.consoleWindow!.assertOwned()).toThrow(/different console/)
    identity = CONSOLE_HWND
    ownerPid = 777
    expect(() => capture.consoleWindow!.assertOwned()).toThrow(/changed during capture/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("only the size this run announced for its own window is accepted in a picture", async () => {
  const directory = mkdtempSync(join(tmpdir(), "conhost-resize-"))
  try {
    let client = { width: 960, height: 480 }
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(CONSOLE_HWND),
      os: fakeOs(() => [consoleWindow({ client })], []),
      onRetained: () => {},
    })
    client = { width: 480, height: 480 }
    await expect(capture.captureRaw(checkpoint("conhost.window"))).rejects.toThrow("changed during capture")
    capture.consoleWindow!.resized(client)
    const { decoded } = await capture.captureRaw(checkpoint("conhost.window"))
    expect([decoded.width, decoded.height]).toEqual([480, 480])
    client = { width: 960, height: 480 }
    await expect(capture.captureRaw(checkpoint("conhost.window"))).rejects.toThrow("changed during capture")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("refuses a picture when the console window's owner changes between the start and the picture", async () => {
  const directory = mkdtempSync(join(tmpdir(), "conhost-owner-"))
  try {
    let ownerPid = CONSOLE_PID
    const asked: (bigint | undefined)[] = []
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      os: fakeOs(() => [consoleWindow({ ownerPid })], asked),
      onRetained: () => {},
    })
    ownerPid = 777
    await expect(capture.captureRaw(checkpoint("conhost.window"))).rejects.toThrow("changed during capture")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("waits longer for a raw picture of an app that draws on its own than for a timed one", async () => {
  const directory = mkdtempSync(join(tmpdir(), "slow-drawing-"))
  try {
    let written = 0
    const pictures: number[] = []
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      os: {
        ...fakeOs(() => [consoleWindow({ ownerPid: APP_PID, className: "CASCADIA_HOSTING_WINDOW_CLASS" })], []),
        captureClientBgra(_hwnd, width, height) {
          pictures.push(performance.now())
          return new Uint8Array(width * height * 4).fill(performance.now() - written >= 120 ? 2 : 1)
        },
      },
      onRetained: () => {},
    })
    written = performance.now()
    expect((await capture.captureRaw(checkpoint("slow.drawing"))).decoded.rgba[0]).toBe(2)
    // A test with a time limit reads through this one. The best of three, so a busy machine can't fail it.
    const gaps: number[] = []
    for (let attempt = 0; attempt < 3; attempt += 1) {
      pictures.length = 0
      await capture
        .capture(checkpoint("slow.drawing"), () => {
          throw new Error("no origin in this fixture")
        })
        .catch(() => {})
      gaps.push(pictures[1]! - pictures[0]!)
    }
    expect(Math.min(...gaps)).toBeLessThan(120)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("shows the screen of now when the picture comes one late", async () => {
  const directory = mkdtempSync(join(tmpdir(), "late-picture-"))
  try {
    let screen = 1
    let presented = 1
    const capture = await createWindowsCapture(directory, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      os: {
        ...fakeOs(() => [consoleWindow()], []),
        captureClientBgra(_hwnd, width, height) {
          const picture = new Uint8Array(width * height * 4).fill(presented)
          presented = screen
          return picture
        },
      },
      onRetained: () => {},
    })
    screen = 2
    const { decoded } = await capture.captureRaw(checkpoint("late.picture"))
    expect(decoded.rgba[0]).toBe(2)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Stored classic conhost 10.0.26100.34029 values copied verbatim from:
// content/probes-apps/conhost-10.0.26100.34029-windows-713f41901c50bccf6d87fd715fc80545.json
const STORED_CONHOST_SUBJECT: ProbeSubject = {
  kind: "term",
  id: "conhost",
  os: "windows",
  version: "10.0.26100.34029",
}
const STORED_CONHOST_APP_PID = 7576
const STORED_CONHOST_OWNER_PID = 2772
const STORED_CONHOST_HWND = 0x60030n
const STORED_CONHOST_DECRPM_0 = "\u001b[?2026;0$y\u001b[?61;1;6;7;21;22;23;24;28;32;42c"
const STORED_CONHOST_WINDOWS: readonly Win32CaptureWindow[] = [
  {
    hwnd: 0x2008en,
    ownerPid: STORED_CONHOST_APP_PID,
    visible: false,
    iconic: false,
    className: "MSCTFIME UI",
    dpi: 96,
    client: { width: 0, height: 0 },
    window: { x: 0, y: 0, width: 0, height: 0 },
  },
  {
    hwnd: 0x400a2n,
    ownerPid: STORED_CONHOST_APP_PID,
    visible: false,
    iconic: false,
    className: "IME",
    dpi: 96,
    client: { width: 0, height: 0 },
    window: { x: 0, y: 0, width: 0, height: 0 },
  },
  {
    hwnd: STORED_CONHOST_HWND,
    ownerPid: STORED_CONHOST_OWNER_PID,
    visible: true,
    iconic: false,
    className: "ConsoleWindowClass",
    dpi: 96,
    client: { width: 960, height: 480 },
    window: { x: 31, y: 78, width: 993, height: 519 },
  },
]

test("Piece 74 Part C: GDI fast-capture ABI pins CreateDIBSection & GdiFlush and scanBgraMarker detects [255,0,255] on 960x480", () => {
  const gdi = windowsCaptureGdi32Declaration({ u32: "DWORD", u64: "HANDLE", i32: "int", ptr: "ptr" })
  expect(gdi.CreateDIBSection).toEqual({
    args: ["HANDLE", "ptr", "DWORD", "ptr", "HANDLE", "DWORD"],
    returns: "HANDLE",
  })
  expect(gdi.GdiFlush).toEqual({ args: [], returns: "int" })

  const blank = new Uint8Array(960 * 480 * 4)
  expect(scanBgraMarker(blank, 960, 480)).toEqual({ markerPixels: 0, markerY: null })

  // Paint one 96x16 magenta block at row 2 (y=16..31, x=8..103) in BGRA ([255, 0, 255, 0]).
  const marked = new Uint8Array(960 * 480 * 4)
  for (let y = 16; y < 32; y++) {
    for (let x = 8; x < 104; x++) {
      const o = (y * 960 + x) * 4
      marked[o] = 255
      marked[o + 1] = 0
      marked[o + 2] = 255
      marked[o + 3] = 0
    }
  }
  expect(scanBgraMarker(marked, 960, 480)).toEqual({ markerPixels: 96 * 16, markerY: 23.5 })
})

/** Small 64x32 BGRA test frame (same 32bpp BGRA layout & [255,0,255] marker, fast to encode in L1 tests). */
function makeBgraFrame(marker: boolean, width = 64, height = 32): Uint8Array {
  const buf = new Uint8Array(width * height * 4)
  if (marker) {
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 16; x++) {
        const o = (y * width + x) * 4
        buf[o] = 255
        buf[o + 1] = 0
        buf[o + 2] = 255
        buf[o + 3] = 0
      }
    }
  }
  return buf
}

/** Deterministic virtual monotonic clock so 1,000 ms holds and 50 ms flashes run in milliseconds with exact ms precision. */
function createVirtualClock(epochBase = 1798132469000) {
  let now = 0
  let seq = 0
  const queue: { wakeAt: number; seq: number; resolve: () => void }[] = []
  let pumpScheduled = false
  const pump = () => {
    pumpScheduled = false
    if (queue.length === 0) return
    queue.sort((a, b) => (a.wakeAt !== b.wakeAt ? a.wakeAt - b.wakeAt : a.seq - b.seq))
    const next = queue.shift()!
    if (next.wakeAt > now) now = next.wakeAt
    next.resolve()
    schedulePump()
  }
  const schedulePump = () => {
    if (pumpScheduled || queue.length === 0) return
    pumpScheduled = true
    setTimeout(pump, 0)
  }
  return {
    monotonicNow: () => now,
    epochNow: () => epochBase + Math.round(now),
    advance: (ms: number) => {
      now += ms
    },
    waitMs: (ms: number) =>
      new Promise<void>((resolve) => {
        queue.push({ wakeAt: now + Math.max(0, ms), seq: seq++, resolve })
        schedulePump()
      }),
  }
}

async function runWindowsSyncScenario(opts: {
  readonly holdsOutput: boolean
  readonly missFlash?: "before" | "after"
  readonly missFlashTries?: { readonly before?: number; readonly after?: number }
  readonly dropFlashCprAt?: { readonly which: "before" | "after"; readonly tryNumber: number }
  readonly printWindowDurationMs?: number
  readonly paceMs?: number
  readonly failOwnershipAtStep?: string
}) {
  const dir = mkdtempSync(join(tmpdir(), "win-sync-piece74-"))
  const retained: { path: string; sha256: string }[] = []
  const allocatedBuffers: { slot: string; buf: Uint8Array }[] = []
  const clock = createVirtualClock()
  const singleCapture = vi.fn<ProbeCapture>(async () => {
    throw new Error("single-picture capture must never run as fallback")
  })
  const origWrite = process.stdout.write
  let mode2026On = false
  let pendingMarker = false
  let visibleMarker = false
  let seenMode2026 = false
  let beforeFlashAttempt = 0
  let afterFlashAttempt = 0
  let mode2026Releases = 0
  let inFlashKind: "before" | "after" | null = null
  let cprInsideHold = 0
  const blankBgra = makeBgraFrame(false)
  const markerBgra = makeBgraFrame(true)

  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[?2026$p")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(STORED_CONHOST_DECRPM_0)))
    }
    if (text.includes("\x1b[?2026h")) {
      mode2026On = true
      seenMode2026 = true
      inFlashKind = null
    }
    if (text.includes("\x1b[48;2;255;0;255m")) {
      if (!mode2026On) {
        visibleMarker = true
        if (!seenMode2026) {
          beforeFlashAttempt++
          inFlashKind = "before"
        } else if (mode2026Releases >= 4) {
          // 1 long hold release + 3 round releases -> everything after is flashAfter.
          afterFlashAttempt++
          inFlashKind = "after"
        } else {
          inFlashKind = null
        }
      } else if (opts.holdsOutput) {
        pendingMarker = true
      } else {
        visibleMarker = true
      }
    }
    if (text.includes("\x1b[?2026l")) {
      if (mode2026On) mode2026Releases++
      mode2026On = false
      if (pendingMarker) {
        visibleMarker = true
        pendingMarker = false
      }
    }
    if (text.includes("\x1b[2J")) {
      visibleMarker = false
      pendingMarker = false
    }
    if (text.includes("\x1b[6n")) {
      if (mode2026On) cprInsideHold++
      const dropThisCpr =
        opts.dropFlashCprAt !== undefined &&
        inFlashKind === opts.dropFlashCprAt.which &&
        (inFlashKind === "before" ? beforeFlashAttempt : afterFlashAttempt) === opts.dropFlashCprAt.tryNumber
      if (!dropThisCpr) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R\x1b[?61;1;6;7;21;22;23;24;28;32;42c")))
      } else {
        // Answer only the DA1 sentinel without the CPR reply so queryWithSentinelOutcome returns match: null immediately.
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?61;1;6;7;21;22;23;24;28;32;42c")))
      }
    }
    return true
  }) as typeof process.stdout.write

  const missBeforeLimit = opts.missFlash === "before" ? 6 : (opts.missFlashTries?.before ?? 0)
  const missAfterLimit = opts.missFlash === "after" ? 6 : (opts.missFlashTries?.after ?? 0)

  let ownershipStepHit = ""
  const windowsSyncOutputStream = createWindowsSyncOutputStreamDriver({
    captureDirectory: dir,
    onRetained: (entry) => retained.push(entry),
    readGrid: async () => ({ rows: 30, cols: 120 }),
    width: () => 64,
    height: () => 32,
    appLabel: "Windows Console",
    paceMs: opts.paceMs ?? 10,
    monotonicNow: clock.monotonicNow,
    waitMs: clock.waitMs,
    epochNow: clock.epochNow,
    onSlotBufferAllocated: (slot, buf) => allocatedBuffers.push({ slot, buf }),
    assertWindowOwned: (step) => {
      if (opts.failOwnershipAtStep && step === opts.failOwnershipAtStep) {
        ownershipStepHit = step
        throw new Error(`window ${STORED_CONHOST_HWND.toString(16)} lost ownership at ${step}`)
      }
      selectWindowsCaptureWindow(
        STORED_CONHOST_WINDOWS,
        STORED_CONHOST_APP_PID,
        STORED_CONHOST_HWND,
        STORED_CONHOST_HWND,
      )
    },
    openFastReader: () => ({
      captureBgra: () => {
        clock.advance(opts.printWindowDurationMs ?? 4)
        // Simulate stale PrintWindow frames missing the configured number of before/after 50 ms flash tries.
        if (inFlashKind === "before" && beforeFlashAttempt <= missBeforeLimit) return blankBgra
        if (inFlashKind === "after" && afterFlashAttempt <= missAfterLimit) return blankBgra
        return visibleMarker ? markerBgra : blankBgra
      },
      dispose: () => {},
    }),
  })

  try {
    const batch = await runProbeBatch({
      ids: ["modes.synchronized-output"],
      subject: STORED_CONHOST_SUBJECT,
      ownedTerminal: {
        kind: "disposable",
        appPid: STORED_CONHOST_APP_PID,
        hostedAppId: "conhost",
        geometryAtGrant: { status: "measured", rows: 30, cols: 120 },
        geometrySource: "fixture",
        summary: "conhost stored fixture",
        readGeometry: async () => ({ status: "measured", rows: 30, cols: 120 }),
        dispose: async () => {},
      } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
      capture: singleCapture,
      windowsSyncOutputStream,
    })
    const snapshot = probeSuiteSnapshot(ROOT)
    const suite = await derivedSuiteManifest(snapshot, ROOT)
    const row = batch.results.find((r) => r.featureId === "modes.synchronized-output")
    const obs = batch.observations.find((o) => o.featureId === "modes.synchronized-output")
    if (obs) {
      parseObservation(
        JSON.parse(JSON.stringify(obs)),
        "piece74-conhost-sync.json",
        new Set(["modes.synchronized-output"]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "modes.synchronized-output"))),
        batch.screenshotRefs,
        batch.textSnapshotRefs,
      )
    }
    const storedRunSubject = {
      kind: "term" as const,
      id: "conhost",
      os: "windows",
      osVersion: "10.0.26100",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
      version: "10.0.26100.34029",
    }
    const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
    const runDoc = {
      schemaVersion: 4 as const,
      source: { kind: "live" as const },
      runId: "74000000000000000000000000007400",
      suiteId: suite.probeHash,
      probeHash: suite.probeHash,
      sourceRevision: "f024396f51c67674f9e96d36ccfe1368ea09da64",
      intendedSubject: storedRunSubject,
      subject: storedRunSubject,
      identity: "verified" as const,
      measuredAt: "2026-12-31T22:25:00.000Z",
      origin: { kind: "collector" as const },
      rawReplies: batch.rawReplies,
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      results: suite.catalogIds.map(
        (featureId) =>
          resultsById.get(featureId) ?? {
            featureId,
            status: "probe-todo" as const,
            attempt: { scope: "none" as const },
            tests: [],
            reason: "Not selected",
          },
      ),
    }
    const parsedRun = parseRun(
      "piece74-conhost-sync.json",
      JSON.stringify(runDoc),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    const filesOnDisk = readdirSync(dir)
    return {
      batch,
      row,
      parsedRow: parsedRun.results?.find((r) => r.featureId === "modes.synchronized-output"),
      obs,
      retained,
      filesOnDisk,
      allocatedBuffers,
      singleCapture,
      cprInsideHold,
      ownershipStepHit,
    }
  } finally {
    process.stdout.write = origWrite
    rmSync(dir, { recursive: true, force: true })
  }
}

test("Piece 74 Part C: conhost No (paints immediately under mode 2026) passes parseRun with 3 PNGs, both 50ms flashes, per-round ownership, and 0 CPR inside hold", async () => {
  const res = await runWindowsSyncScenario({ holdsOutput: false, printWindowDurationMs: 4, paceMs: 10 })
  expect(res.row?.status).toBe("unsupported")
  expect(res.parsedRow?.status).toBe("unsupported")
  expect(res.cprInsideHold).toBe(0)
  expect(res.singleCapture).not.toHaveBeenCalled()
  expect(res.retained).toHaveLength(3)
  expect(res.filesOnDisk).toHaveLength(new Set(res.retained.map((r) => r.sha256)).size)
  const evidence = JSON.parse(res.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
  expect(evidence.reader).toBe("win32-printwindow-sync-output")
  expect(evidence.requireFlashChecks).toBe(true)
  expect(evidence.maxFrameGapMs).toBeLessThanOrEqual(40)
  expect(evidence.ownershipChecks.map((c: { step: string }) => c.step)).toEqual(
    expect.arrayContaining([
      "before round 1",
      "after round 1",
      "before round 2",
      "after round 2",
      "before round 3",
      "after round 3",
    ]),
  )
  // Condition 2: blank frames use tBeforeMs, marker frames use tAfterMs.
  const blankFrames = evidence.frames.filter((f: { markerPixels: number }) => f.markerPixels === 0)
  const markerFrames = evidence.frames.filter((f: { markerPixels: number }) => f.markerPixels >= 16)
  expect(blankFrames.length).toBeGreaterThan(0)
  expect(markerFrames.length).toBeGreaterThan(0)
  for (const f of blankFrames) expect(f.tMs).toBe(f.tBeforeMs)
  for (const f of markerFrames) expect(f.tMs).toBe(f.tAfterMs)
})

test("Piece 74 Part C: terminal that holds output under mode 2026 grades Yes with 4 PNGs and 0 CPR inside hold", async () => {
  const res = await runWindowsSyncScenario({ holdsOutput: true, printWindowDurationMs: 4, paceMs: 10 })
  expect(res.row?.status).toBe("supported")
  expect(res.parsedRow?.status).toBe("supported")
  expect(res.cprInsideHold).toBe(0)
  expect(res.singleCapture).not.toHaveBeenCalled()
  expect(res.retained).toHaveLength(4)
  expect(res.filesOnDisk).toHaveLength(new Set(res.retained.map((r) => r.sha256)).size)
})

test.each(["before", "after"] as const)(
  "Piece 74/79 Condition 1: missing all 6 %s 50ms flash tries invalidates the whole series (stays open, 0 PNGs, selfReleaseLabel='not read')",
  async (which) => {
    const res = await runWindowsSyncScenario({ holdsOutput: false, missFlash: which })
    expect(res.row?.status).toBe("probe-todo")
    expect(res.row?.reason).toContain(`50 ms self-check flash (${which}) on all 6 tries`)
    expect(res.retained).toHaveLength(0)
    expect(res.filesOnDisk).toHaveLength(0)
    expect(res.singleCapture).not.toHaveBeenCalled()
    const evidence = JSON.parse(res.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
    expect(evidence.selfReleaseLabel).toBe("not read")
    expect(evidence.selfReleaseNote).toBe("not read")
    const tries = which === "before" ? evidence.flashBeforeTries : evidence.flashAfterTries
    expect(tries).toHaveLength(6)
    expect(tries.every((t: { caught: boolean }) => !t.caught)).toBe(true)
    const steps = evidence.ownershipChecks.map((c: { step: string }) => c.step)
    for (let k = 1; k <= 6; k++) {
      expect(steps).toContain(`before ${which} 50ms flash try ${k}`)
      expect(steps).toContain(`after ${which} 50ms flash try ${k}`)
    }
  },
)

test.each([false, true] as const)(
  "Piece 79 Rule 6: catching the 2nd flash try stops retrying at try 2 and succeeds (holdsOutput=%s)",
  async (holdsOutput) => {
    const res = await runWindowsSyncScenario({
      holdsOutput,
      missFlashTries: { before: 1, after: 1 },
    })
    expect(res.row?.status).toBe(holdsOutput ? "supported" : "unsupported")
    const evidence = JSON.parse(res.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
    expect(evidence.flashBeforeTries).toHaveLength(2)
    expect(evidence.flashBeforeTries.map((t: { caught: boolean }) => t.caught)).toEqual([false, true])
    expect(evidence.flashAfterTries).toHaveLength(2)
    expect(evidence.flashAfterTries.map((t: { caught: boolean }) => t.caught)).toEqual([false, true])
    if (!holdsOutput) {
      expect(res.row?.reason).toContain("The paint appeared within")
      expect(res.row?.reason).toContain("while synchronized output was on, in all three rounds.")
    }
  },
)

test("Piece 79 Rule 5: unanswered cursor position during a flash try stops retrying and leaves row Open", async () => {
  const res = await runWindowsSyncScenario({
    holdsOutput: false,
    missFlashTries: { before: 2 },
    dropFlashCprAt: { which: "before", tryNumber: 2 },
  })
  expect(res.row?.status).toBe("probe-todo")
  expect(res.row?.reason).toContain("50 ms self-check flash (before) try 2 cursor position question went unanswered")
  expect(res.retained).toHaveLength(0)
  const evidence = JSON.parse(res.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
  expect(evidence.flashBeforeTries).toHaveLength(2)
  expect(evidence.flashBeforeTries[1]?.clearPosAnswered).toBe(false)
  expect(evidence.selfReleaseLabel).toBe("not read")
})

test("Piece 79 Rule 5: ownership loss during flash try 2 purges buffers and leaves row Open", async () => {
  const res = await runWindowsSyncScenario({
    holdsOutput: false,
    missFlashTries: { before: 2 },
    failOwnershipAtStep: "before before 50ms flash try 2",
  })
  expect(res.ownershipStepHit).toBe("before before 50ms flash try 2")
  expect(res.row?.status).toBe("probe-todo")
  expect(res.row?.reason).toContain("window ownership failed (before before 50ms flash try 2)")
  expect(res.retained).toHaveLength(0)
  expect(res.filesOnDisk).toHaveLength(0)
})

test("Piece 79 Rule 2: pulled-picture No allows gap > 40 ms when worst-case first marker <= 100 ms (and keeps maxFrameGapMs recorded), while > 100 ms stays open without fallback", async () => {
  // With printWindowDurationMs=22 and paceMs=25, gap = 47 ms > 40 ms, but worst-case first marker <= 100 ms -> No!
  const resNo = await runWindowsSyncScenario({ holdsOutput: false, printWindowDurationMs: 22, paceMs: 25 })
  expect(resNo.row?.status).toBe("unsupported")
  expect(resNo.row?.reason).toContain("The paint appeared within")
  const evidenceNo = JSON.parse(resNo.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
  expect(evidenceNo.maxFrameGapMs).toBeGreaterThan(40)
  expect(evidenceNo.worstAppearedMs).toBeLessThanOrEqual(100)
  expect(resNo.singleCapture).not.toHaveBeenCalled()

  // With printWindowDurationMs=105 and paceMs=110, every marker call ends past 100 ms (and misses 50 ms flash) -> Open, never falls back.
  const resOpen = await runWindowsSyncScenario({ holdsOutput: false, printWindowDurationMs: 105, paceMs: 110 })
  expect(resOpen.row?.status).toBe("probe-todo")
  expect(resOpen.retained).toHaveLength(0)
  expect(resOpen.filesOnDisk).toHaveLength(0)
  expect(resOpen.singleCapture).not.toHaveBeenCalled()
})

test("Piece 74 Part C Condition 4: per-round ownership failure immediately purges & zero-fills every in-memory buffer and keeps 0 PNGs", async () => {
  const res = await runWindowsSyncScenario({ holdsOutput: false, failOwnershipAtStep: "after round 1" })
  expect(res.ownershipStepHit).toBe("after round 1")
  expect(res.row?.status).toBe("probe-todo")
  expect(res.row?.reason).toContain("window ownership failed (after round 1)")
  expect(res.retained).toHaveLength(0)
  expect(res.filesOnDisk).toHaveLength(0)
  expect(res.singleCapture).not.toHaveBeenCalled()
  // Round 1 had already allocated retained buffers for blank/control/held; every single one MUST be zero-filled in memory!
  expect(res.allocatedBuffers.length).toBeGreaterThanOrEqual(2)
  for (const { slot, buf } of res.allocatedBuffers) {
    expect(
      buf.every((byte) => byte === 0),
      `slot ${slot} must be zero-filled on ownership loss`,
    ).toBe(true)
  }
  const evidence = JSON.parse(res.batch.rawReplies["modes.synchronized-output.callbackResponse"] ?? "{}")
  expect(evidence.frames).toEqual([])
})

function createFakeWin32CaptureFfi(
  over: {
    getTopWindow?: () => bigint
    getWindow?: (hwnd: bigint) => bigint
    gdiFlush?: () => number
    printWindow?: () => number
    selectObject?: (hdc: bigint, obj: bigint, callIndex: number) => bigint
    deleteObject?: () => number
    deleteDC?: () => number
    releaseDC?: () => number
    getLastError?: () => number
  } = {},
): Win32CaptureFfi {
  const ptrMap = new Map<number, Uint8Array>()
  let nextPtr = 0x10000
  let selectCall = 0
  return {
    FFIType: { ptr: "ptr", u32: "u32", u64: "u64", i32: "i32", void: "void" },
    ptr(data: Uint8Array) {
      const id = nextPtr
      nextPtr += 0x1000
      ptrMap.set(id, data)
      return id
    },
    toArrayBuffer(_pointer: number, _byteOffset = 0, byteLength = 0) {
      return new ArrayBuffer(byteLength)
    },
    dlopen(path: string) {
      if (path === "user32.dll") {
        return {
          symbols: {
            SetProcessDpiAwarenessContext: () => 1,
            GetThreadDpiAwarenessContext: () => 1n,
            AreDpiAwarenessContextsEqual: () => 1,
            GetTopWindow: () => (over.getTopWindow ? over.getTopWindow() : 0n),
            GetWindow: (hwnd: bigint) => (over.getWindow ? over.getWindow(hwnd) : 0n),
            GetWindowThreadProcessId: () => 1,
            IsWindowVisible: () => 1,
            IsIconic: () => 0,
            GetClientRect: () => 1,
            GetWindowRect: () => 1,
            GetDpiForWindow: () => 96,
            GetClassNameW: () => 0,
            GetWindowTextW: () => 0,
            GetDC: () => 0x101n,
            ReleaseDC: () => (over.releaseDC ? over.releaseDC() : 1),
            PrintWindow: () => (over.printWindow ? over.printWindow() : 1),
          },
        }
      }
      if (path === "gdi32.dll") {
        return {
          symbols: {
            CreateCompatibleDC: () => 0x202n,
            DeleteDC: () => (over.deleteDC ? over.deleteDC() : 1),
            CreateCompatibleBitmap: () => 0x303n,
            CreateDIBSection: (_hdc: unknown, _bmi: unknown, _usage: unknown, ppvBitsPtr: number) => {
              const buf = ptrMap.get(ppvBitsPtr)
              if (buf) new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setBigUint64(0, 0x90000n, true)
              return 0x404n
            },
            SelectObject: (hdc: bigint, obj: bigint) => {
              const idx = selectCall++
              return over.selectObject ? over.selectObject(hdc, obj, idx) : 0x505n
            },
            DeleteObject: () => (over.deleteObject ? over.deleteObject() : 1),
            GetDIBits: (_hdc: unknown, _hbm: unknown, _start: unknown, cLines: number) => cLines,
            GdiFlush: () => (over.gdiFlush ? over.gdiFlush() : 1),
          },
        }
      }
      return {
        symbols: {
          SetLastError: () => 0,
          GetLastError: () => (over.getLastError ? over.getLastError() : 87),
        },
      }
    },
  }
}

test("Part C GDI hardening: openFastWindowReader checks GdiFlush, SelectObject HGDI_ERROR, and dispose cleanup without masking primary errors", () => {
  // 1. GdiFlush() === 0 throws loudly in fast capture.
  const flushOs = loadWin32CaptureOs(createFakeWin32CaptureFfi({ gdiFlush: () => 0, getLastError: () => 6 }))
  const flushReader = flushOs.openFastWindowReader!(STORED_CONHOST_HWND, 8, 4)
  expect(() => flushReader.captureBgra()).toThrow(/GdiFlush\(\) failed.*GetLastError 6/)
  expect(() => flushReader.dispose()).not.toThrow()

  // 2. SelectObject returning HGDI_ERROR (-1) on entry throws loudly.
  const hgdiOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({ selectObject: () => 0xffffffffffffffffn, getLastError: () => 5 }),
  )
  expect(() => hgdiOs.openFastWindowReader!(STORED_CONHOST_HWND, 8, 4)).toThrow(
    /Windows fast capture: SelectObject failed.*GetLastError 5/,
  )

  // 3. dispose() checks SelectObject(restore), DeleteObject, DeleteDC, ReleaseDC.
  const disposeOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      selectObject: (_hdc, _obj, idx) => (idx === 0 ? 0x505n : 0n),
      deleteObject: () => 0,
      getLastError: () => 6,
    }),
  )
  const disposeReader = disposeOs.openFastWindowReader!(STORED_CONHOST_HWND, 8, 4)
  expect(() => disposeReader.dispose()).toThrow(
    /GDI cleanup failed.*SelectObject\(restore\) failed.*DeleteObject failed/,
  )

  // 4. Setup failure + cleanup failure keeps BOTH errors (never masks primary error).
  const bothOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      selectObject: () => 0n,
      deleteDC: () => 0,
      getLastError: () => 8,
    }),
  )
  let caught: unknown
  try {
    bothOs.openFastWindowReader!(STORED_CONHOST_HWND, 8, 4)
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(Error)
  expect((caught as Error).message).toContain("Windows fast capture: SelectObject failed")
  expect((caught as Error).message).toContain("GDI cleanup failed")
  expect((caught as Error).message).toContain("DeleteDC failed")
  expect((caught as Error & { cause?: Error }).cause?.message).toContain("SelectObject failed")
})

test("Part C GDI hardening: captureClientBgra checks SelectObject(restore) before GetDIBits and preserves primary error on cleanup failure", () => {
  // 1. SelectObject(restore) before GetDIBits failing throws loudly.
  const restoreOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      selectObject: (_hdc, _obj, idx) => (idx === 0 ? 0x505n : 0xffffffffffffffffn),
      getLastError: () => 6,
    }),
  )
  expect(() => restoreOs.captureClientBgra(STORED_CONHOST_HWND, 8, 4)).toThrow(
    /SelectObject\(restore\) before GetDIBits failed.*GetLastError 6/,
  )

  // 2. PrintWindow failure + ReleaseDC failure preserves BOTH errors.
  const bothOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      printWindow: () => 0,
      releaseDC: () => 0,
      getLastError: () => 1400,
    }),
  )
  let caught: unknown
  try {
    bothOs.captureClientBgra(STORED_CONHOST_HWND, 8, 4)
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(Error)
  expect((caught as Error).message).toContain("PrintWindow(")
  expect((caught as Error).message).toContain("GDI cleanup failed")
  expect((caught as Error).message).toContain("ReleaseDC failed")
  expect((caught as Error & { cause?: Error }).cause?.message).toContain("PrintWindow(")
})

test("Part C GDI hardening: createWindowsSyncOutputStreamDriver preserves prior ownership failure when reader.dispose() also fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-win-sync-dispose-"))
  try {
    const driver = createWindowsSyncOutputStreamDriver({
      captureDirectory: dir,
      onRetained: () => {},
      readGrid: async () => ({ rows: 30, cols: 120 }),
      width: () => 8,
      height: () => 4,
      assertWindowOwned: (step) => {
        if (step === "after series") throw new Error("window lost after series")
      },
      openFastReader: () => ({
        captureBgra: () => new Uint8Array(8 * 4 * 4),
        dispose: () => {
          throw new Error("Windows fast capture: GDI cleanup failed for 0x30182: DeleteDC failed (GetLastError 6)")
        },
      }),
    })
    await expect(
      driver.run(async () => ({
        blankStartMs: 0,
        blankEndMs: 1,
        probeSentMs: 1,
        probePosAnswered: false,
        probeEndMs: 2,
        probeClearSentMs: 2,
        probeClearPosAnswered: false,
        probeClearEndMs: 3,
        rounds: [],
      })),
    ).rejects.toThrow(
      /window ownership failed \(after series\): window lost after series; Windows fast capture: GDI cleanup failed.*DeleteDC failed/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Piece 80 point 5 repair (d): consoleWindow.listVisibleWindows throws when enumerateVisibleWindows is missing (no fallback to owned windows)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-win-list-vis-"))
  try {
    const owned = consoleWindow()
    const baseOs: Win32CaptureOs = {
      enumerateOwnedWindows: () => [owned],
      windowTitle: () => "Windows PowerShell",
      captureClientBgra: () => new Uint8Array(owned.client.width * owned.client.height * 4),
    }
    const withoutDesktopEnum = await createWindowsCapture(dir, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(CONSOLE_HWND),
      onRetained: () => {},
      os: baseOs,
    })
    expect(() => withoutDesktopEnum.consoleWindow!.listVisibleWindows()).toThrow(
      /enumerateVisibleWindows is unavailable; refusing to fall back to owned windows alone/,
    )

    const withDesktopEnum = await createWindowsCapture(dir, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(CONSOLE_HWND),
      onRetained: () => {},
      os: {
        ...baseOs,
        enumerateVisibleWindows: () => [
          { hwnd: CONSOLE_HWND, ownerPid: CONSOLE_PID, className: "ConsoleWindowClass", width: 800, height: 600 },
          { hwnd: 0x5555n, ownerPid: 9999, className: "#32770", width: 320, height: 180 },
        ],
      },
    })
    expect(withDesktopEnum.consoleWindow!.listVisibleWindows()).toEqual([
      { own: true, hwnd: "0x30182", ownerPid: CONSOLE_PID, className: "ConsoleWindowClass", width: 800, height: 600 },
      { own: false, hwnd: "0x5555", ownerPid: 9999, className: "#32770", width: 320, height: 180 },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a list of visible windows counts only when it reads the same twice and holds the run's own console", async () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-win-list-twice-"))
  const own = { hwnd: CONSOLE_HWND, ownerPid: CONSOLE_PID, className: "ConsoleWindowClass", width: 800, height: 600 }
  const popup = { hwnd: 0x5555n, ownerPid: 9999, className: "#32770", width: 320, height: 180 }
  const listing = async (walks: (typeof own)[][]) => {
    const owned = consoleWindow()
    let n = 0
    const made = await createWindowsCapture(dir, {
      appPid: APP_PID,
      consoleHwnd: CONSOLE_HWND,
      readConsoleIdentity: () => String(CONSOLE_HWND),
      onRetained: () => {},
      os: {
        enumerateOwnedWindows: () => [owned],
        windowTitle: () => "Windows PowerShell",
        captureClientBgra: () => new Uint8Array(owned.client.width * owned.client.height * 4),
        enumerateVisibleWindows: () => walks[Math.min(n++, walks.length - 1)]!,
      },
    })
    return () => made.consoleWindow!.listVisibleWindows().map((row) => row.hwnd)
  }
  try {
    // The first walk was cut short by a closing window; the popup behind it is found all the same.
    expect((await listing([[own], [own, popup], [own, popup]]))()).toEqual(["0x30182", "0x5555"])
    expect(await listing([[popup]])).toThrow(/lacks the run's own console/)
    expect(await listing([[]])).toThrow(/lacks the run's own console/)
    const changing = [[own], [own, popup], [own], [own, popup], [own], [own, popup], [own]]
    expect(await listing(changing)).toThrow(/never read the same twice/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a walk over the visible windows throws when it is empty or comes back to a window it had seen", () => {
  const empty = loadWin32CaptureOs(createFakeWin32CaptureFfi({ getTopWindow: () => 0n, getWindow: () => 0n }))
  expect(() => empty.enumerateVisibleWindows!()).toThrow(/found no window at all/)
  const circle = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({ getTopWindow: () => 10n, getWindow: (hwnd) => (hwnd === 10n ? 11n : 10n) }),
  )
  expect(() => circle.enumerateVisibleWindows!()).toThrow(/came back to a window it had seen/)
})

test("Piece 80 point 5 repair (e): enumerateVisibleWindows throws when MAX_TOP_LEVEL_WINDOWS is reached instead of truncating silently", () => {
  const truncatedOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      getTopWindow: () => 1n,
      getWindow: (hwnd) => (hwnd <= BigInt(MAX_TOP_LEVEL_WINDOWS) ? hwnd + 1n : 0n),
    }),
  )
  expect(() => truncatedOs.enumerateVisibleWindows!()).toThrow(
    new RegExp(`reached MAX_TOP_LEVEL_WINDOWS \\(${MAX_TOP_LEVEL_WINDOWS}\\); window census is incomplete`),
  )

  const smallOs = loadWin32CaptureOs(
    createFakeWin32CaptureFfi({
      getTopWindow: () => 10n,
      getWindow: (hwnd) => (hwnd === 10n ? 11n : 0n),
    }),
  )
  expect(smallOs.enumerateVisibleWindows!().map((row) => row.hwnd)).toEqual([10n, 11n])
})
