/**
 * @failure Classic conhost OSC 9;4 Step 1b taskbar trial writes after losing ownership, swallows reset failures or claims back-at-rest after failed resets, lets a blinking pixel into the mask, or writes PNG files to disk.
 * @level l2
 * @consumer #34529 Piece 96 Step 1b classic conhost taskbar trial.
 * @testonly none
 * @reach none
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import { type ProbeSubject } from "@terminfo/probe-defs"
import * as terminalOwnership from "./owned-terminal.ts"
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
// Pixel (0, 0) is a steady non-button icon; (11, 3) ticks every frame; (10, 3) blinks during cycle 1 only.
const ICON_PIXEL = 0
const CLOCK_PIXEL = 3 * W + 11
const BLINK_PIXEL = 3 * W + 10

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
  blinkOn?: boolean
}): Uint8Array => {
  const buf = new Uint8Array(W * H * 4)
  if (opts.blank) return buf
  for (let p = 0; p < W * H; p++) setBgra(buf, p, 32, 32, 36)
  setBgra(buf, ICON_PIXEL, 220, 180, 40)
  setBgra(buf, CLOCK_PIXEL, 200, ((opts.clockTick ?? 0) * 37) & 255, 210)
  if (opts.blinkOn) setBgra(buf, BLINK_PIXEL, 255, 90, 90)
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
  failOffAtCall?: number
  failAllOff?: boolean
  failWriteOnClearCall?: number
  failAllWrites?: boolean
  loseOwnershipAtIdentityRead?: number
  blinkDuringFirstControlOn?: boolean
  realClock?: boolean
}

async function setupHarness(opts: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "piece96-step1b-"))
  const retained: { path: string; sha256: string }[] = []
  const rawBuffers: Uint8Array[] = []
  const progressCalls: (number | null)[] = []
  const writes: string[] = []
  let nowMs = 1_700_000_000_000
  let clockTick = 0
  let captureCount = 0
  let identityReads = 0
  let controlOnCount = 0
  let offCallCount = 0
  let clearWriteCount = 0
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
      const blinkOn = Boolean(opts.blinkDuringFirstControlOn && controlBar === "control" && controlOnCount === 1)
      const buf = makeTaskbarFrame({ blank: opts.blank, bar, clockTick, blinkOn })
      rawBuffers.push(buf)
      return buf
    },
  }

  const capture = await createWindowsCapture(dir, {
    appPid: APP_PID,
    consoleHwnd: CONSOLE_HWND,
    readConsoleIdentity: () => {
      identityReads++
      if (opts.loseOwnershipAtIdentityRead !== undefined && identityReads >= opts.loseOwnershipAtIdentityRead) {
        return "0xdeadbeef"
      }
      return String(CONSOLE_HWND)
    },
    os,
    onRetained: (entry) => retained.push(entry),
  })

  const setProgress = async (pct: number | null) => {
    progressCalls.push(pct)
    if (pct !== null) {
      controlOnCount++
      if (opts.setProgressError) throw new Error(opts.setProgressError)
      if (opts.controlShows !== false && !opts.blank) controlBar = "control"
      return
    }
    offCallCount++
    if (opts.failAllOff || opts.failOffAtCall === offCallCount) {
      throw new Error(`ITaskbarList3 off failed (#${offCallCount})`)
    }
    if (controlBar === "control" && (opts.controlClearDelayFrames ?? 0) > 0) {
      pendingClearFrames = opts.controlClearDelayFrames!
    }
    controlBar = "none"
  }

  const write = (seq: string) => {
    writes.push(seq)
    if (opts.failAllWrites) throw new Error("stdout write broken")
    if (seq === "\x1b]9;4;1;50\x07") {
      if (opts.osc94Mode === "like the control") oscBar = "control"
      else if (opts.osc94Mode === "different") oscBar = "different"
      else oscBar = "none"
    } else if (seq === "\x1b]9;4;0\x07") {
      clearWriteCount++
      if (opts.failWriteOnClearCall === clearWriteCount) throw new Error(`OSC clear write failed (#${clearWriteCount})`)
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

// --- 6 named Step 1b tests (each red on 52bcc96683) ---

test("Step 1b #1: first ownership check fails — nothing written and run stops with MutationRestoreRefused", async () => {
  const h = await setupHarness({ loseOwnershipAtIdentityRead: 1 })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("clean-up incomplete: our window was no longer ours")
    expect(h.progressCalls).toEqual([])
    expect(h.writes).toEqual([])
    expect(readdirSync(h.dir)).toEqual([])
  } finally {
    h.cleanup()
  }
})

test("Step 1b #2: ownership lost during the control — nothing written afterwards and run stops", async () => {
  // Read 1 = start, read 2 = r1, read 3 = r2, read 4 = before first setProgress(50); read 5 fails during first control poll.
  const h = await setupHarness({ loseOwnershipAtIdentityRead: 5 })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    } catch (e) {
      caught = e
    }
    expect(h.progressCalls).toEqual([50])
    expect(h.writes).toEqual([])
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("clean-up incomplete: our window was no longer ours")
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

test("Step 1b #3a: both resets fail at end of trial — both named, back at rest never claimed, run stops", async () => {
  // Cycle 1 off (#1) and Cycle 2 off (#2) succeed; OSC clear (#1) succeeds; finally resets (clear #2 + off #3) BOTH fail.
  const h = await setupHarness({ osc94Mode: "at rest", failWriteOnClearCall: 2, failOffAtCall: 3 })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("OSC clear write failed (#2)")
    expect((caught as Error).message).toContain("ITaskbarList3 off failed (#3)")
  } finally {
    h.cleanup()
  }
})

test("Step 1b #3b: earlier throw plus both resets failing — first error kept as first cause and both resets named", async () => {
  const h = await setupHarness({ throwOnCaptureIndex: 4, failAllWrites: true, failAllOff: true })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(AggregateError)
    const agg = caught as AggregateError
    expect(agg.name).toBe("MutationRestoreRefused")
    expect((agg.errors[0] as Error).message).toContain("PrintWindow exploded mid-trial")
    expect(agg.message).toContain("PrintWindow exploded mid-trial")
    expect(agg.message).toContain("stdout write broken")
    expect(agg.message).toContain("ITaskbarList3 off failed")
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

test("Step 1b #4: first reset fails in finally — second reset (ITaskbarList3 off) is still tried", async () => {
  const h = await setupHarness({ osc94Mode: "at rest", failWriteOnClearCall: 2 })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("OSC clear write failed (#2)")
    // Both cycle offs + the final reset off were called even though the OSC reset threw first.
    expect(h.progressCalls).toEqual([50, null, 50, null, null])
  } finally {
    h.cleanup()
  }
})

test("Step 1b #5: one unrelated blinking pixel beside a real control is excluded from the mask", async () => {
  const h = await setupHarness({ osc94Mode: "at rest", blinkDuringFirstControlOn: true })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    const state = JSON.parse(res.response!)
    expect(state.maskPixels).toBe(BUTTON_PIXELS.length)
    expect(state.controlShowed).toBe(true)
    expect(h.progressCalls).toEqual([50, null, 50, null, null])
  } finally {
    h.cleanup()
  }
})

test("Step 1b #6: no file written to disk and no observation/frames retained even when mask is found", async () => {
  const h = await setupHarness({ osc94Mode: "like the control" })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    expect(readdirSync(h.dir)).toEqual([])
    expect(h.retained).toEqual([])
    expect(res.observation).toBeUndefined()
    expect(res.pass).toBe(false)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
  } finally {
    h.cleanup()
  }
})

// --- Core behavior & real-caller tests ---

test("blank taskbar returns Open with blankTaskbar=true, controlShowed=false, maskPixels=0, and 0 files", async () => {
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
      controlShowed: false,
      maskPixels: 0,
      controlMs: null,
      windowsBefore: 2,
      windowsAfter: 2,
      newWindows: 0,
    })
    expect(h.retained).toEqual([])
    expect(readdirSync(h.dir)).toEqual([])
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
    expect(state.controlShowed).toBe(false)
    expect(state.maskPixels).toBe(0)
    expect(readdirSync(h.dir)).toEqual([])
  } finally {
    h.cleanup()
  }
})

test("control error records controlError and returns Open when clean-up resets succeed", async () => {
  const h = await setupHarness({ setProgressError: "ITaskbarList3 failed (0x80004005)" })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    expect(res.pass).toBe(false)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("0x80004005")
    const state = JSON.parse(res.response!)
    expect(state.controlShowed).toBe(false)
    expect(state.controlError).toBe("ITaskbarList3 failed (0x80004005)")
    expect(state.maskPixels).toBe(0)
    expect(h.progressCalls.at(-1)).toBeNull()
  } finally {
    h.cleanup()
  }
})

for (const outcome of ["at rest", "like the control", "different"] as const) {
  test(`mask found with afterOsc94="${outcome}" stays Open (notTestedResult) with digests and zero files`, async () => {
    const h = await setupHarness({
      osc94Mode: outcome,
      controlClearDelayFrames: 2,
      openExtraWindowAtEnd: outcome === "at rest",
    })
    try {
      const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
      expect(res.pass).toBe(false)
      expect(res.notTested?.reason).toBe("no-semantic-observable")
      expect(res.observation).toBeUndefined()
      expect(res.response).not.toContain("PRIVATE_WINDOW_TITLE")

      const state = JSON.parse(res.response!)
      expect(state).toMatchObject({
        taskbarSize: { width: W, height: H },
        blankTaskbar: false,
        controlShowed: true,
        maskPixels: BUTTON_PIXELS.length,
        afterOsc94: outcome,
        backAtRest: true,
        positionAnswered: { set: true, clear: true },
        windowsBefore: 2,
        windowsAfter: outcome === "at rest" ? 3 : 2,
        newWindows: outcome === "at rest" ? 1 : 0,
      })
      expect(state.digests.rest).toMatch(/^[a-f0-9]{64}$/)
      expect(state.digests.control).toMatch(/^[a-f0-9]{64}$/)
      expect(state.digests.after).toMatch(/^[a-f0-9]{64}$/)
      expect(state.digests.cleared).toBe(state.digests.rest)
      expect(h.retained).toEqual([])
      expect(readdirSync(h.dir)).toEqual([])
      expect(h.rawBuffers.length).toBeGreaterThan(0)
      expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
    } finally {
      h.cleanup()
    }
  })
}

test("runs without a fake clock passed in (real Date.now and timers/promises sleep)", async () => {
  const h = await setupHarness({ osc94Mode: "like the control", realClock: true })
  try {
    const res = await h.trial(h.write, async () => ({ row: 1, col: 1 }))
    const state = JSON.parse(res.response!)
    expect(state.controlShowed).toBe(true)
    expect(state.maskPixels).toBe(BUTTON_PIXELS.length)
    expect(state.afterOsc94).toBe("like the control")
    expect(readdirSync(h.dir)).toEqual([])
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

test("real caller (runProbeBatch) records Open in notTested with numbers/digests and 0 screenshotRefs", async () => {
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
    expect(batch.results.find((r) => r.featureId === "extensions.osc9-progress")?.status).toBe("probe-todo")
    expect(batch.observations.find((o) => o.featureId === "extensions.osc9-progress")).toBeUndefined()
    expect(batch.screenshotRefs).toEqual([])
    expect(batch.notTested.find((n) => n.featureId === "extensions.osc9-progress")?.noObservable).toContain(
      "after 9;4;1;50: at rest",
    )
    expect(readdirSync(h.dir)).toEqual([])
    const state = JSON.parse(batch.rawReplies["extensions.osc9-progress.callbackResponse"]!)
    expect(state.controlShowed).toBe(true)
    expect(state.afterOsc94).toBe("at rest")
    expect(state.maskPixels).toBe(BUTTON_PIXELS.length)
  } finally {
    process.stdout.write = origWrite
    h.cleanup()
  }
})

test("real caller (runProbeBatch) stops the whole run on MutationRestoreRefused without running later probes", async () => {
  const h = await setupHarness({ loseOwnershipAtIdentityRead: 1 })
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
    await expect(
      runProbeBatch({
        ids: ["extensions.osc9-progress", "extensions.osc110-reset-fg"],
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
      }),
    ).rejects.toMatchObject({ name: "MutationRestoreRefused" })
    expect(h.writes.join("")).not.toContain("\x1b]110")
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
