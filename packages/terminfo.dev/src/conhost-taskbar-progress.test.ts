/**
 * @failure Classic conhost OSC 9;4 Step 1 taskbar trial misgrades as Yes/No, leaks unmasked taskbar pixels, leaves the ITaskbarList3 control turned on after a throw, or fails real-caller runProbeBatch / run-parser ingestion.
 * @level l2
 * @consumer #34529 Piece 96 Step 1 classic conhost taskbar trial.
 * @testonly none
 * @reach none
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import { type ProbeSubject } from "@terminfo/probe-defs"
import { parseObservation } from "@terminfo/run-parser"
import * as terminalOwnership from "./owned-terminal.ts"
import { decodePngBytes } from "./png-decode.ts"
import { runProbeBatch } from "./probes/unified.ts"
import {
  createWindowsCapture,
  setWindowsTaskbarProgress,
  type Win32CaptureOs,
  type Win32CaptureWindow,
  type Win32VisibleWindow,
} from "./windows-capture.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const APP_PID = 6112
const CONSOLE_PID = 660
const CONSOLE_HWND = 0x30182n
const TASKBAR_HWND = 0x10040n
const W = 12
const H = 4
// Pixels [2..5] on row 2 belong to our console button's progress fill.
const BUTTON_PIXELS = [2 * W + 2, 2 * W + 3, 2 * W + 4, 2 * W + 5]
// Pixel (0, 0) is a steady non-button taskbar icon; pixel (11, 3) is a ticking clock.
const ICON_PIXEL = 0
const CLOCK_PIXEL = 3 * W + 11

const consoleWin = (): Win32CaptureWindow => ({
  hwnd: CONSOLE_HWND,
  ownerPid: CONSOLE_PID,
  visible: true,
  iconic: false,
  className: "ConsoleWindowClass",
  dpi: 96,
  client: { width: 960, height: 480 },
  window: { x: 0, y: 0, width: 976, height: 519 },
})

const setBgra = (buf: Uint8Array, p: number, r: number, g: number, b: number) => {
  buf[p * 4] = b
  buf[p * 4 + 1] = g
  buf[p * 4 + 2] = r
  buf[p * 4 + 3] = 255
}

const makeTaskbarFrame = (opts: {
  blank?: boolean
  bar?: "none" | "control" | "different"
  clockTick?: number
}): Uint8Array => {
  const buf = new Uint8Array(W * H * 4)
  if (opts.blank) return buf
  // Non-uniform taskbar background + steady icon + ticking clock.
  for (let p = 0; p < W * H; p++) setBgra(buf, p, 32, 32, 36)
  setBgra(buf, ICON_PIXEL, 220, 180, 40)
  setBgra(buf, CLOCK_PIXEL, 200, ((opts.clockTick ?? 0) * 37) & 255, 210)
  if (opts.bar === "control") {
    for (const p of BUTTON_PIXELS) setBgra(buf, p, 40, 200, 80)
  } else if (opts.bar === "different") {
    for (const p of BUTTON_PIXELS) setBgra(buf, p, 230, 190, 20)
  }
  return buf
}

interface HarnessOptions {
  blank?: boolean
  controlShows?: boolean
  controlClearDelayFrames?: number
  osc94Mode?: "at rest" | "like the control" | "different"
  openExtraWindowAtEnd?: boolean
  throwOnCaptureIndex?: number
  setProgressError?: string
  realClock?: boolean
}

async function setupHarness(opts: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "piece96-step1-"))
  const retained: { path: string; sha256: string }[] = []
  const rawBuffers: Uint8Array[] = []
  const progressCalls: (number | null)[] = []
  const writes: string[] = []
  let nowMs = 1_700_000_000_000
  let clockTick = 0
  let captureCount = 0
  let controlBar: "none" | "control" = "none"
  let oscBar: "none" | "control" | "different" = "none"
  let pendingClearFrames = 0
  let extraWindow = false

  const visibleWindows = (): Win32VisibleWindow[] => [
    { hwnd: CONSOLE_HWND, ownerPid: CONSOLE_PID, className: "ConsoleWindowClass", width: 976, height: 519 },
    { hwnd: TASKBAR_HWND, ownerPid: 900, className: "Shell_TrayWnd", width: W, height: H },
    ...(extraWindow
      ? [{ hwnd: 0x99999n, ownerPid: 1234, className: "SecretDialogClass", width: 300, height: 200 }]
      : []),
  ]

  const os: Win32CaptureOs = {
    windowTitle: () => "PRIVATE_WINDOW_TITLE_SHOULD_NEVER_APPEAR",
    enumerateOwnedWindows: () => [consoleWin()],
    enumerateVisibleWindows: visibleWindows,
    captureClientBgra(hwnd, width, height) {
      captureCount++
      if (opts.throwOnCaptureIndex === captureCount) throw new Error("PrintWindow exploded mid-trial")
      if (hwnd !== TASKBAR_HWND) return new Uint8Array(width * height * 4)
      clockTick++
      let bar: "none" | "control" | "different" = "none"
      if (controlBar === "control") bar = "control"
      else if (pendingClearFrames > 0) {
        pendingClearFrames--
        bar = "control"
      } else if (oscBar !== "none") {
        bar = oscBar
      }
      const buf = makeTaskbarFrame({ blank: opts.blank, bar, clockTick })
      rawBuffers.push(buf)
      return buf
    },
  }

  const capture = await createWindowsCapture(dir, {
    appPid: APP_PID,
    consoleHwnd: CONSOLE_HWND,
    readConsoleIdentity: () => String(CONSOLE_HWND),
    os,
    onRetained: (entry) => retained.push(entry),
  })

  const setProgress = async (pct: number | null) => {
    progressCalls.push(pct)
    if (pct !== null && opts.setProgressError) throw new Error(opts.setProgressError)
    if (pct !== null && opts.controlShows !== false && !opts.blank) {
      controlBar = "control"
    } else if (pct === null) {
      if (controlBar === "control" && (opts.controlClearDelayFrames ?? 0) > 0) {
        pendingClearFrames = opts.controlClearDelayFrames!
      }
      controlBar = "none"
    }
  }

  const write = (seq: string) => {
    writes.push(seq)
    if (seq === "\x1b]9;4;1;50\x07") {
      if (opts.osc94Mode === "like the control") oscBar = "control"
      else if (opts.osc94Mode === "different") oscBar = "different"
      else oscBar = "none"
    } else if (seq === "\x1b]9;4;0\x07") {
      oscBar = "none"
      if (opts.openExtraWindowAtEnd) extraWindow = true
    }
  }

  const trial = capture.createTaskbarProgress!(
    opts.realClock
      ? { setProgress, pollMs: 1 }
      : {
          setProgress,
          now: () => nowMs,
          sleepMs: async (ms) => {
            nowMs += ms
          },
          pollMs: 100,
        },
  )

  return {
    dir,
    capture,
    trial,
    retained,
    rawBuffers,
    progressCalls,
    write,
    writes,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test("blank taskbar returns Open with blankTaskbar=true, maskPixels=0, and zero retained pictures", async () => {
  const h = await setupHarness({ blank: true })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    expect(res.pass).toBe(false)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.observation).toBeUndefined()
    expect(res.note).toContain("Open:")
    expect(res.note).toContain("the control didn't show")
    expect(res.note).toContain("blank/uniform")
    const state = JSON.parse(res.response!)
    expect(state).toMatchObject({
      taskbarSize: { width: W, height: H },
      blankTaskbar: true,
      maskPixels: 0,
      controlMs: null,
      windowsBefore: 2,
      windowsAfter: 2,
      newWindows: 0,
    })
    expect(h.retained).toHaveLength(0)
    expect(h.progressCalls).toEqual([50, null, null])
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

test("non-blank taskbar where control changes nothing returns Open with maskPixels=0", async () => {
  const h = await setupHarness({ blank: false, controlShows: false })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    expect(res.pass).toBe(false)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("the control didn't show")
    expect(res.note).toContain("non-blank")
    const state = JSON.parse(res.response!)
    expect(state.blankTaskbar).toBe(false)
    expect(state.maskPixels).toBe(0)
    expect(h.retained).toHaveLength(0)
  } finally {
    h.cleanup()
  }
})

test("control error records controlError and still returns Open without waiting 3s", async () => {
  const h = await setupHarness({ setProgressError: "ITaskbarList3 failed (0x80004005)" })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    expect(res.pass).toBe(false)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("0x80004005")
    const state = JSON.parse(res.response!)
    expect(state.controlError).toBe("ITaskbarList3 failed (0x80004005)")
    expect(state.maskPixels).toBe(0)
    expect(h.progressCalls.at(-1)).toBeNull()
  } finally {
    h.cleanup()
  }
})

for (const outcome of ["at rest", "like the control", "different"] as const) {
  test(`mask found with afterOsc94="${outcome}" stays Open and saves 3 masked PNGs with non-mask pixels black`, async () => {
    const h = await setupHarness({
      osc94Mode: outcome,
      controlClearDelayFrames: 2,
      openExtraWindowAtEnd: outcome === "at rest",
    })
    try {
      const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
      // Step 1 ALWAYS stays Open (never Yes or No).
      expect(res.pass).toBe(false)
      expect(res.notTested).toBeUndefined()
      expect(res.tests).toEqual([expect.objectContaining({ id: "criterion", status: "probe-todo" })])
      expect(res.observation?.outcome).toBe("inconclusive")
      expect(res.observation?.reason).toBe("insufficient-evidence")
      expect(res.observation?.frames?.map((f) => f.label)).toEqual([
        "taskbar-rest",
        "taskbar-control",
        "taskbar-after-9-4-1-50",
      ])
      expect(res.response).not.toContain("PRIVATE_WINDOW_TITLE")

      const state = JSON.parse(res.response!)
      expect(state).toMatchObject({
        taskbarSize: { width: W, height: H },
        blankTaskbar: false,
        maskPixels: BUTTON_PIXELS.length,
        afterOsc94: outcome,
        backAtRest: true,
        positionAnswered: { set: true, clear: true },
        windowsBefore: 2,
        windowsAfter: outcome === "at rest" ? 3 : 2,
        newWindows: outcome === "at rest" ? 1 : 0,
      })

      // Exactly 3 masked PNGs retained; every pixel outside MASK (including icons & ticking clock) is opaque black.
      expect(h.retained).toHaveLength(3)
      const maskSet = new Set(BUTTON_PIXELS)
      for (const [idx, entry] of h.retained.entries()) {
        const decoded = decodePngBytes(readFileSync(entry.path), entry.sha256)
        expect(decoded.width).toBe(W)
        expect(decoded.height).toBe(H)
        for (let p = 0; p < W * H; p++) {
          const [r, g, b, a] = [
            decoded.rgba[p * 4],
            decoded.rgba[p * 4 + 1],
            decoded.rgba[p * 4 + 2],
            decoded.rgba[p * 4 + 3],
          ]
          expect(a).toBe(255)
          if (!maskSet.has(p)) {
            expect([r, g, b]).toEqual([0, 0, 0])
          } else if (idx === 0) {
            expect([r, g, b]).toEqual([32, 32, 36])
          } else if (idx === 1) {
            expect([r, g, b]).toEqual([40, 200, 80])
          } else if (outcome === "at rest") {
            expect([r, g, b]).toEqual([32, 32, 36])
          } else if (outcome === "like the control") {
            expect([r, g, b]).toEqual([40, 200, 80])
          } else {
            expect([r, g, b]).toEqual([230, 190, 20])
          }
        }
      }
      // Every raw taskbar BGRA buffer is zeroed in memory before returning.
      expect(h.rawBuffers.length).toBeGreaterThan(0)
      expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
    } finally {
      h.cleanup()
    }
  })
}

test("a throw in the middle still clears OSC 9;4, switches the control off, and zeroes raw buffers", async () => {
  const h = await setupHarness({ throwOnCaptureIndex: 4 })
  try {
    await expect(h.trial(h.write, async () => ({ row: 1, col: 1 }))).rejects.toThrow("PrintWindow exploded mid-trial")
    expect(h.progressCalls).toEqual([50, null])
    expect(h.writes).toContain("\x1b]9;4;0\x07")
    expect(h.rawBuffers.length).toBeGreaterThan(0)
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

test("runs without a fake clock passed in (real Date.now and timers/promises sleep)", async () => {
  const h = await setupHarness({ osc94Mode: "like the control", realClock: true })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    const state = JSON.parse(res.response!)
    expect(state.maskPixels).toBe(BUTTON_PIXELS.length)
    expect(state.afterOsc94).toBe("like the control")
    expect(res.observation?.outcome).toBe("inconclusive")
  } finally {
    h.cleanup()
  }
})

test("setWindowsTaskbarProgress builds PowerShell 5.1 / C# ITaskbarList3 script and validates results", async () => {
  const seen: string[] = []
  const okRun = (script: string, _timeoutMs?: number) => {
    seen.push(script)
    return { status: 0, stdout: "0\r\n", stderr: "", timedOut: false, error: undefined }
  }
  await setWindowsTaskbarProgress(0x30182n, 50, okRun)
  await setWindowsTaskbarProgress(0x30182n, null, okRun)
  expect(seen[0]).toContain("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf")
  expect(seen[0]).toContain("56fdf344-fd6d-11d0-958a-006097c9a090")
  expect(seen[0]).toContain("HrInit()")
  expect(seen[0]).toContain("SetProgressValue")
  expect(seen[0]).toContain("SetProgressState")
  expect(seen[0]).toContain("[int64]196994,50")
  expect(seen[1]).toContain("[int64]196994,-1")

  await expect(
    setWindowsTaskbarProgress(0x30182n, 50, () => ({
      status: 0,
      stdout: "-2147467259",
      stderr: "C:\\Users\\secret\\path.ps1",
      timedOut: false,
      error: undefined,
    })),
  ).rejects.toThrow("ITaskbarList3 failed (0x80004005)")

  await expect(
    setWindowsTaskbarProgress(0x30182n, 50, () => ({
      status: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      error: undefined,
    })),
  ).rejects.toThrow("ITaskbarList3 failed (status 0)")

  await expect(
    setWindowsTaskbarProgress(0x30182n, 50, () => ({
      status: 1,
      stdout: "",
      stderr: "secret stderr",
      timedOut: true,
      error: undefined,
    })),
  ).rejects.toThrow("ITaskbarList3 failed (status 1)")

  await expect(setWindowsTaskbarProgress(0n, 50, okRun)).rejects.toThrow("Invalid ITaskbarList3 arguments")
  await expect(setWindowsTaskbarProgress(0x30182n, 101, okRun)).rejects.toThrow("Invalid ITaskbarList3 arguments")
  await expect(setWindowsTaskbarProgress(0x30182n, -1, okRun)).rejects.toThrow("Invalid ITaskbarList3 arguments")
})

test("real caller (runProbeBatch -> extensions.ts -> unified.ts -> parseObservation) records Open with 3 masked frames", async () => {
  const h = await setupHarness({ osc94Mode: "at rest" })
  const origWrite = process.stdout.write
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    h.write(text)
    if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R\x1b[?61;1;6;7;21;22;23;24;28;32;42c")))
    }
    return true
  }) as typeof process.stdout.write
  try {
    const subject: ProbeSubject = {
      kind: "term",
      id: "conhost",
      os: "windows",
      osVersion: "10.0.26100",
      version: "10.0.26100.34029",
    }
    const batch = await runProbeBatch({
      ids: ["extensions.osc9-progress"],
      subject,
      askReader: true,
      conhostTaskbarProgress: h.trial,
      ownedTerminal: {
        kind: "disposable",
        appPid: APP_PID,
        hostedAppId: "conhost",
        geometryAtGrant: { status: "measured", rows: 30, cols: 120 },
        geometrySource: "fixture",
        summary: "conhost fixture",
        readGeometry: async () => ({ status: "measured", rows: 30, cols: 120 }),
        dispose: async () => {},
      } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
    })

    expect(batch.ungradedDiagnostics["extensions.osc9-progress"]).toBeUndefined()
    const row = batch.results.find((r) => r.featureId === "extensions.osc9-progress")
    expect(row?.status).toBe("probe-todo")
    const obs = batch.observations.find((o) => o.featureId === "extensions.osc9-progress")
    expect(obs?.outcome).toBe("inconclusive")
    expect(obs?.frames).toHaveLength(3)
    expect(obs?.frames?.map((f) => f.label)).toEqual(["taskbar-rest", "taskbar-control", "taskbar-after-9-4-1-50"])
    for (const f of obs!.frames!) expect(batch.screenshotRefs).toContain(f.ref)
    parseObservation(
      JSON.parse(JSON.stringify(obs)),
      "piece96-conhost-taskbar.json",
      new Set(["extensions.osc9-progress"]),
      batch.rawReplies,
      JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc9-progress"))),
      batch.screenshotRefs,
      batch.textSnapshotRefs,
    )
    const state = JSON.parse(batch.rawReplies["extensions.osc9-progress.callbackResponse"]!)
    expect(state.afterOsc94).toBe("at rest")
    expect(state.maskPixels).toBe(BUTTON_PIXELS.length)
    expect(state.positionAnswered).toEqual({ set: true, clear: true })
  } finally {
    process.stdout.write = origWrite
    h.cleanup()
  }
})

test("real caller (runProbeBatch) keeps blank taskbar Open in notTested with zero diagnostics", async () => {
  const h = await setupHarness({ blank: true })
  const origWrite = process.stdout.write
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  process.stdout.write = ((chunk: string | Uint8Array) => {
    h.write(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc9-progress"],
      subject: { kind: "term", id: "conhost", os: "windows", osVersion: "10.0.26100", version: "10.0.26100.34029" },
      askReader: true,
      conhostTaskbarProgress: h.trial,
      ownedTerminal: {
        kind: "disposable",
        appPid: APP_PID,
        hostedAppId: "conhost",
        geometryAtGrant: { status: "measured", rows: 30, cols: 120 },
        geometrySource: "fixture",
        summary: "conhost fixture",
        readGeometry: async () => ({ status: "measured", rows: 30, cols: 120 }),
        dispose: async () => {},
      } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
    })
    expect(batch.ungradedDiagnostics["extensions.osc9-progress"]).toBeUndefined()
    expect(batch.results.find((r) => r.featureId === "extensions.osc9-progress")?.status).toBe("probe-todo")
    expect(batch.observations.find((o) => o.featureId === "extensions.osc9-progress")).toBeUndefined()
    expect(batch.notTested.find((n) => n.featureId === "extensions.osc9-progress")?.noObservable).toContain(
      "the control didn't show",
    )
  } finally {
    process.stdout.write = origWrite
    h.cleanup()
  }
})

test("real caller (runProbeBatch) does not wire conhostTaskbarProgress for non-conhost Windows terminals", async () => {
  let called = false
  const dir = mkdtempSync(join(tmpdir(), "piece96-nonconhost-"))
  const origWrite = process.stdout.write
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  process.stdout.write = (() => true) as typeof process.stdout.write
  try {
    const captureNoConsole = await createWindowsCapture(dir, {
      appPid: APP_PID,
      os: {
        windowTitle: () => "Windows Terminal",
        enumerateOwnedWindows: () => [
          { ...consoleWin(), ownerPid: APP_PID, className: "CASCADIA_HOSTING_WINDOW_CLASS" },
        ],
        captureClientBgra: (_h, w, hh) => new Uint8Array(w * hh * 4),
      },
      onRetained: () => {},
    })
    expect(captureNoConsole.createTaskbarProgress).toBeUndefined()

    const batch = await runProbeBatch({
      ids: ["extensions.osc9-progress"],
      subject: { kind: "term", id: "windows-terminal", os: "windows", osVersion: "10.0.26100", version: "1.22" },
      conhostTaskbarProgress: async () => {
        called = true
        throw new Error("should not run for windows-terminal")
      },
      ownedTerminal: {
        kind: "disposable",
        appPid: APP_PID,
        hostedAppId: "windows-terminal",
        geometryAtGrant: { status: "measured", rows: 30, cols: 120 },
        geometrySource: "fixture",
        summary: "wt fixture",
        readGeometry: async () => ({ status: "measured", rows: 30, cols: 120 }),
        dispose: async () => {},
      } as unknown as Parameters<typeof runProbeBatch>[0]["ownedTerminal"],
    })
    expect(called).toBe(false)
    expect(batch.ungradedDiagnostics["extensions.osc9-progress"]).toBeUndefined()
  } finally {
    process.stdout.write = origWrite
    rmSync(dir, { recursive: true, force: true })
  }
})
