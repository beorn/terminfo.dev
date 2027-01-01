/**
 * @failure Classic conhost OSC 9;4 Step 2 taskbar probe misgrades Yes/No/Open, misses the ownership latch or reset errors, writes PNG files, or renders wrong Yes/No run cards.
 * @level l2
 * @consumer #34529 Piece 96 Step 2 classic conhost taskbar progress probe.
 * @testonly none
 * @reach none
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import { type ProbeSubject } from "@terminfo/probe-defs"
import { runTraceFacts } from "@terminfo/run-parser"
import { currentTrace } from "../../../docs/data/run-trace.ts"
import { buildCardModel } from "../../../docs/.vitepress/theme/card-explain.ts"
import { cardProofViolations } from "../../../docs/.vitepress/theme/card-proof.ts"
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
const BUTTON_PIXELS = [2 * W + 2, 2 * W + 3, 2 * W + 4, 2 * W + 5]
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
  client: { width: 8, height: 4 },
  window: { x: 0, y: 0, width: 20, height: 20 },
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
  if (opts.bar === "control") for (const p of BUTTON_PIXELS) setBgra(buf, p, 40, 200, 80)
  else if (opts.bar === "different") for (const p of BUTTON_PIXELS) setBgra(buf, p, 230, 190, 20)
  return buf
}

type BarMode = "none" | "control" | "different"

interface HarnessOptions {
  blank?: boolean
  controlShows?: boolean
  closingControlMode?: BarMode
  controlOnDelayFrames?: number
  controlClearDelayFrames?: number
  unknownMode?: BarMode
  belMode?: BarMode
  stMode?: BarMode
  belTransientFrames?: number
  belClears?: boolean
  stClears?: boolean
  ownTitleChangesOnBel?: boolean
  ownPicChangesOnSt?: boolean
  openExtraWindowAtEnd?: boolean
  throwOnCaptureIndex?: number
  setProgressError?: string
  failOffAtCall?: number
  failAllOff?: boolean
  failWriteOnClearCall?: number
  failAllWrites?: boolean
  loseOwnershipAtIdentityRead?: number
  loseOwnershipOnlyAtIdentityRead?: number
  blinkDuringFirstControlOn?: boolean
  unansweredQueryAtCall?: number
  /** An extra window stands only while OSC 9;4;1;50 is on, and goes with each clear. */
  windowDuringProgress?: boolean
  /** Our own window is missing from the list only while OSC 9;4;1;50 is on. */
  listGapDuringProgress?: boolean
  realClock?: boolean
}

async function setupHarness(opts: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "piece96-step2-"))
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
  let queryCount = 0
  let controlBar: BarMode = "none"
  let oscBar: BarMode = "none"
  let pendingOnFrames = 0
  let pendingClearFrames = 0
  let pendingTransientFrames = 0
  let extraWindow = false
  let ownTitle = "PRIVATE_CONSOLE_CAPTION"
  let ownPicByte = 10

  let listGap = false
  const visibleWindows = (): Win32VisibleWindow[] => [
    ...(listGap
      ? []
      : [{ hwnd: CONSOLE_HWND, ownerPid: CONSOLE_PID, className: "ConsoleWindowClass", width: 20, height: 20 }]),
    { hwnd: TASKBAR_HWND, ownerPid: 900, className: "Shell_TrayWnd", width: W, height: H },
    ...(extraWindow
      ? [{ hwnd: 0x99999n, ownerPid: 1234, className: "SecretDialogClass", width: 300, height: 200 }]
      : []),
  ]

  const os: Win32CaptureOs = {
    windowTitle: () => ownTitle,
    enumerateOwnedWindows: () => [consoleWin()],
    enumerateVisibleWindows: visibleWindows,
    captureClientBgra(hwnd, width, height) {
      captureCount++
      if (opts.throwOnCaptureIndex === captureCount) throw new Error("PrintWindow exploded mid-trial")
      if (hwnd !== TASKBAR_HWND) {
        const ownBuf = new Uint8Array(width * height * 4).fill(ownPicByte)
        rawBuffers.push(ownBuf)
        return ownBuf
      }
      clockTick++
      let bar: BarMode = "none"
      if (controlBar !== "none") {
        if (pendingOnFrames > 0) pendingOnFrames--
        else bar = controlBar
      } else if (pendingClearFrames > 0) {
        pendingClearFrames--
        bar = "control"
      } else if (pendingTransientFrames > 0) {
        pendingTransientFrames--
        bar = "different"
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
      if (
        (opts.loseOwnershipAtIdentityRead !== undefined && identityReads >= opts.loseOwnershipAtIdentityRead) ||
        opts.loseOwnershipOnlyAtIdentityRead === identityReads
      ) {
        return "0xdeadbeef"
      }
      return String(CONSOLE_HWND)
    },
    readInternalTitle: () => ownTitle,
    os,
    onRetained: (entry) => retained.push(entry),
  })

  const setProgress = async (pct: number | null) => {
    progressCalls.push(pct)
    if (pct !== null) {
      controlOnCount++
      if (opts.setProgressError) throw new Error(opts.setProgressError)
      if (opts.controlShows === false || opts.blank) return
      controlBar = controlOnCount === 3 ? (opts.closingControlMode ?? "control") : "control"
      pendingOnFrames = opts.controlOnDelayFrames ?? 0
      return
    }
    offCallCount++
    if (opts.failAllOff || opts.failOffAtCall === offCallCount) {
      throw new Error(`ITaskbarList3 off failed (#${offCallCount})`)
    }
    if (controlBar !== "none" && (opts.controlClearDelayFrames ?? 0) > 0) {
      pendingClearFrames = opts.controlClearDelayFrames!
    }
    controlBar = "none"
  }

  const write = (seq: string) => {
    writes.push(seq)
    if (opts.failAllWrites) throw new Error("stdout write broken")
    if (seq.startsWith("\x1b]9;4;")) {
      if (opts.windowDuringProgress) extraWindow = seq.startsWith("\x1b]9;4;1;")
      if (opts.listGapDuringProgress) listGap = seq.startsWith("\x1b]9;4;1;")
    }
    if (seq === "\x1b]9;7999;1;50\x07") {
      oscBar = opts.unknownMode ?? "none"
    } else if (seq === "\x1b]9;4;1;50\x07") {
      oscBar = opts.belMode ?? "none"
      if (opts.belTransientFrames) pendingTransientFrames = opts.belTransientFrames
      if (opts.ownTitleChangesOnBel) ownTitle = "CHANGED_CAPTION"
    } else if (seq === "\x1b]9;4;1;50\x1b\\") {
      oscBar = opts.stMode ?? "none"
      if (opts.ownPicChangesOnSt) ownPicByte = 99
    } else if (seq === "\x1b]9;4;0\x07" || seq === "\x1b]9;4;0\x1b\\") {
      clearWriteCount++
      if (opts.failWriteOnClearCall === clearWriteCount) throw new Error(`OSC clear write failed (#${clearWriteCount})`)
      const isBel = seq.endsWith("\x07")
      if ((isBel && opts.belClears !== false) || (!isBel && opts.stClears !== false)) oscBar = "none"
      if (opts.openExtraWindowAtEnd && !isBel) extraWindow = true
    }
  }

  const queryPos = async () => {
    queryCount++
    return opts.unansweredQueryAtCall === queryCount ? null : { row: 1, col: 1 }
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
    trial,
    retained,
    rawBuffers,
    progressCalls,
    write,
    writes,
    queryPos,
    nowMs: () => nowMs,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

// --- YES & NO verdicts ---

test("YES: both BEL and ST match the 50% control, clear on 9;4;0, 7999 clean, closing control matches, 0 files", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", controlClearDelayFrames: 1 })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.pass).toBe(true)
    expect(res.observation?.outcome).toBe("supported")
    expect(res.observation?.assertionType).toBe("buffer_state")
    expect(res.note).toBe("The taskbar button of the console shows the progress.")
    expect(res.response).not.toContain("PRIVATE_CONSOLE_CAPTION")
    const state = JSON.parse(res.response!)
    expect(state).toMatchObject({
      blankTaskbar: false,
      controlShowed: true,
      maskPixels: BUTTON_PIXELS.length,
      taskbarNotes: [
        "at rest",
        "like the control, back at rest",
        "like the control, back at rest",
        "same pixels and colors, back at rest",
      ],
      ownWindow: { title: "unchanged", picture: "unchanged" },
    })
    expect(h.writes).toContain("\x1b[?25l")
    expect(h.writes).toContain("\x1b[?25h")
    expect(h.writes).toContain("\x1b]9;7999;1;50\x07")
    expect(h.writes).toContain("\x1b]9;4;1;50\x07")
    expect(h.writes).toContain("\x1b]9;4;1;50\x1b\\")
    expect(h.retained).toEqual([])
    expect(readdirSync(h.dir)).toEqual([])
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

test("NO: both BEL and ST leave mask at rest over >= max(3s, 3*controlMs), own window unchanged, closing control matches", async () => {
  // controlOnDelayFrames: 15 -> 1500 ms control time -> wait must be >= 4500 ms per ending!
  const h = await setupHarness({ belMode: "none", stMode: "none", controlOnDelayFrames: 15 })
  const tStart = h.nowMs()
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.pass).toBe(false)
    expect(res.observation?.outcome).toBe("unsupported")
    expect(res.observation?.assertionType).toBe("buffer_state")
    expect(res.note).toBe(
      "The console's taskbar button doesn't change. Our own progress signal showed there in the same run.",
    )
    const state = JSON.parse(res.response!)
    expect(state.controlMs).toBeGreaterThanOrEqual(1_500)
    // 3s for 7999 + >=4.5s for BEL + >=4.5s for ST => >= 12s elapsed
    expect(h.nowMs() - tStart).toBeGreaterThanOrEqual(12_000)
    expect(state).toMatchObject({
      controlShowed: true,
      maskPixels: BUTTON_PIXELS.length,
      taskbarNotes: ["at rest", "at rest", "at rest", "same pixels and colors, back at rest"],
      ownWindow: { title: "unchanged", picture: "unchanged" },
    })
    expect(readdirSync(h.dir)).toEqual([])
    expect(h.rawBuffers.every((b) => b.every((v) => v === 0))).toBe(true)
  } finally {
    h.cleanup()
  }
})

// --- Every OPEN reason ---

test("OPEN: blank taskbar", async () => {
  const h = await setupHarness({ blank: true })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("blank/uniform")
    expect(JSON.parse(res.response!).controlShowed).toBe(false)
  } finally {
    h.cleanup()
  }
})

test("OPEN: non-blank taskbar where control doesn't show", async () => {
  const h = await setupHarness({ controlShows: false })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("non-blank")
  } finally {
    h.cleanup()
  }
})

test("OPEN: another picture in the mask", async () => {
  const h = await setupHarness({ belMode: "different", stMode: "different" })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("another picture")
  } finally {
    h.cleanup()
  }
})

test("OPEN: one ending yes and the other no", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "none" })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("one ending changed")
  } finally {
    h.cleanup()
  }
})

test("OPEN: closing control missing or changed at the end", async () => {
  const h = await setupHarness({ belMode: "none", stMode: "none", closingControlMode: "none" })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("closing control")
  } finally {
    h.cleanup()
  }
})

test("OPEN: closing control draws different colors even when BEL and ST looked Yes", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", closingControlMode: "different" })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("closing control")
  } finally {
    h.cleanup()
  }
})

test("OPEN: a new window opened during the test (blocks both Yes and No)", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", openExtraWindowAtEnd: true })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("new window")
    expect(JSON.parse(res.response!).windows[2]).toBe(1)
  } finally {
    h.cleanup()
  }
})

test("OPEN: a window that comes with the progress and goes with each clear", async () => {
  const h = await setupHarness({ windowDuringProgress: true })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("a new window opened")
    expect(JSON.parse(res.response!).windows).toEqual([2, 2, 1])
  } finally {
    h.cleanup()
  }
})

test("no result at all from a window list that lacks our own window while the progress is on", async () => {
  const h = await setupHarness({ listGapDuringProgress: true })
  try {
    await expect(h.trial(h.write, h.queryPos)).rejects.toThrow("lacks the run's own console")
    expect(h.writes.at(-2)).toBe("\x1b]9;4;0\x07")
    expect(h.progressCalls.at(-1)).toBeNull()
  } finally {
    h.cleanup()
  }
})

test("OPEN: made-up OSC 9;7999 changed the taskbar mask", async () => {
  const h = await setupHarness({ unknownMode: "control", belMode: "control", stMode: "control" })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("9;7999")
  } finally {
    h.cleanup()
  }
})

test("OPEN: own console window title or client picture changed during OSC 9;4", async () => {
  for (const extra of [{ ownTitleChangesOnBel: true }, { ownPicChangesOnSt: true }]) {
    const h = await setupHarness({ belMode: "none", stMode: "none", ...extra })
    try {
      const res = await h.trial(h.write, h.queryPos)
      expect(res.notTested?.reason).toBe("no-semantic-observable")
      expect(res.note).toContain("own console window changed")
    } finally {
      h.cleanup()
    }
  }
})

test("OPEN: OSC 9;4;0 did not return the taskbar button to rest", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", belClears: false })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("did not return")
  } finally {
    h.cleanup()
  }
})

test("OPEN: transient change in taskbar mask during OSC 9;4;1;50", async () => {
  const h = await setupHarness({ belMode: "none", stMode: "none", belTransientFrames: 1 })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("transiently")
  } finally {
    h.cleanup()
  }
})

test("OPEN: cursor position question went unanswered", async () => {
  const h = await setupHarness({ belMode: "none", stMode: "none", unansweredQueryAtCall: 3 })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.notTested?.reason).toBe("no-semantic-observable")
    expect(res.note).toContain("cursor position")
  } finally {
    h.cleanup()
  }
})

// --- Ownership latch, resets, blinking pixel, real clock, PowerShell helper ---

test("Step 2 latch: one failed ownership read followed by good reads still stops all further writes", async () => {
  const h = await setupHarness({ loseOwnershipOnlyAtIdentityRead: 5 })
  try {
    let caught: unknown
    try {
      await h.trial(h.write, h.queryPos)
    } catch (e) {
      caught = e
    }
    expect(h.progressCalls).toEqual([50])
    expect(h.writes).toEqual([])
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("clean-up incomplete: our window was no longer ours")
  } finally {
    h.cleanup()
  }
})

test("first ownership check fails: nothing written and run stops", async () => {
  const h = await setupHarness({ loseOwnershipAtIdentityRead: 1 })
  try {
    await expect(h.trial(h.write, h.queryPos)).rejects.toMatchObject({ name: "MutationRestoreRefused" })
    expect(h.progressCalls).toEqual([])
    expect(h.writes).toEqual([])
  } finally {
    h.cleanup()
  }
})

test("both resets fail (with and without earlier throw): both named, first cause kept, run stops", async () => {
  // After normal run: clear writes #1 (BEL) and #2 (ST) succeed; finally clear #3 and finally off #4 fail.
  const h1 = await setupHarness({ belMode: "none", stMode: "none", failWriteOnClearCall: 3, failOffAtCall: 4 })
  try {
    let caught: unknown
    try {
      await h1.trial(h1.write, h1.queryPos)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as Error).name).toBe("MutationRestoreRefused")
    expect((caught as Error).message).toContain("OSC clear write failed (#3)")
    expect((caught as Error).message).toContain("ITaskbarList3 off failed (#4)")
  } finally {
    h1.cleanup()
  }

  // With earlier throw: primary error kept at errors[0], both resets named.
  const h2 = await setupHarness({ throwOnCaptureIndex: 4, failAllWrites: true, failAllOff: true })
  try {
    let caught: unknown
    try {
      await h2.trial(h2.write, h2.queryPos)
    } catch (e) {
      caught = e
    }
    const agg = caught as AggregateError
    expect(agg).toBeInstanceOf(AggregateError)
    expect(agg.name).toBe("MutationRestoreRefused")
    expect((agg.errors[0] as Error).message).toContain("PrintWindow exploded mid-trial")
    expect(agg.message).toContain("stdout write broken")
    expect(agg.message).toContain("ITaskbarList3 off failed")
  } finally {
    h2.cleanup()
  }
})

test("first reset fails in finally: second reset (ITaskbarList3 off) is still tried", async () => {
  const h = await setupHarness({ belMode: "none", stMode: "none", failWriteOnClearCall: 3 })
  try {
    await expect(h.trial(h.write, h.queryPos)).rejects.toMatchObject({ name: "MutationRestoreRefused" })
    // 2 start cycles + 1 closing cycle + finally off reset = 4 nulls
    expect(h.progressCalls).toEqual([50, null, 50, null, 50, null, null])
  } finally {
    h.cleanup()
  }
})

test("one unrelated blinking pixel beside a real control is excluded from the mask", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", blinkDuringFirstControlOn: true })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.pass).toBe(true)
    expect(JSON.parse(res.response!).maskPixels).toBe(BUTTON_PIXELS.length)
  } finally {
    h.cleanup()
  }
})

test("runs without a fake clock passed in (real Date.now and sleep) with control showing fast", async () => {
  const h = await setupHarness({ belMode: "control", stMode: "control", realClock: true })
  try {
    const res = await h.trial(h.write, h.queryPos)
    expect(res.pass).toBe(true)
    expect(JSON.parse(res.response!).maskPixels).toBe(BUTTON_PIXELS.length)
  } finally {
    h.cleanup()
  }
})

test("setWindowsTaskbarProgress validates PowerShell/C# ITaskbarList3 script and error handling", async () => {
  const seen: string[] = []
  const okRun = (script: string) => {
    seen.push(script)
    return { status: 0, stdout: "0\r\n", stderr: "", timedOut: false, error: undefined }
  }
  await setWindowsTaskbarProgress(0x30182n, 50, okRun)
  await setWindowsTaskbarProgress(0x30182n, null, okRun)
  expect(seen[0]).toContain("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf")
  expect(seen[0]).toContain("[int64]196994,50")
  expect(seen[1]).toContain("[int64]196994,-1")
  await expect(
    setWindowsTaskbarProgress(0x30182n, 50, () => ({
      status: 0,
      stdout: "-2147467259",
      stderr: "secret",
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
  await expect(setWindowsTaskbarProgress(0n, 50, okRun)).rejects.toThrow("Invalid ITaskbarList3 arguments")
})

// --- Real caller (runProbeBatch) + run-card rendering for BOTH YES and NO ---

for (const verdict of ["yes", "no"] as const) {
  test(`real caller (runProbeBatch -> currentTrace -> buildCardModel) renders valid ${verdict.toUpperCase()} card with 0 violations`, async () => {
    const h = await setupHarness({
      belMode: verdict === "yes" ? "control" : "none",
      stMode: verdict === "yes" ? "control" : "none",
    })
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
      const row = batch.results.find((r) => r.featureId === "extensions.osc9-progress")!
      expect(row.status).toBe(verdict === "yes" ? "supported" : "unsupported")
      expect(batch.screenshotRefs).toEqual([])
      expect(readdirSync(h.dir)).toEqual([])

      const raw = {
        schemaVersion: 4,
        source: { kind: "live" },
        runId: "96000000000000000000000000009600",
        subject: { ...subject, outerTerminal: null, mux: null, config: null, permissions: null },
        intendedSubject: { ...subject, outerTerminal: null, mux: null, config: null, permissions: null },
        identity: "verified",
        measuredAt: "2026-12-31T22:25:00.000Z",
        origin: { kind: "collector" },
        rawReplies: batch.rawReplies,
        assertions: batch.assertions,
        observations: batch.observations,
        notTested: batch.notTested,
        screenshotRefs: batch.screenshotRefs,
        results: [row],
      }
      const ct = currentTrace({ ...raw, sha256: "0".repeat(64), readRaw: () => runTraceFacts(raw as never) } as never)
      const feat = ct?.document.featureResults["extensions.osc9-progress"]
      expect(feat?.evidence?.length).toBeGreaterThan(0)
      const model = buildCardModel({
        status: row.status as "supported" | "unsupported",
        featureId: "extensions.osc9-progress",
        featureName: "OSC 9;4 progress bar",
        shortSubjectName: "Windows Console",
        subjectKind: "app",
        assertionType: "buffer_state",
        declaredSequence: "ESC ] 9 ; 4 ; state ; percent BEL",
        expectedSentence: "The taskbar button of the console shows the progress",
        traceEvidence: feat?.evidence ?? [],
        exchange: feat as never,
      })
      expect(cardProofViolations(model, `conhost-${verdict}`)).toEqual([])
      const words = JSON.stringify(model)
      expect(words).toContain("Send an unknown command, to compare")
      expect(words).not.toContain("Send notification (OSC 9)")
      const seen = verdict === "yes" ? "the same change, then back" : "no change"
      expect(words).toContain(
        `Made-up OSC 9;7999: no change; OSC 9;4;1;50 ended by BEL: ${seen}; ended by ESC \\\\: ${seen}`,
      )
      if (verdict === "yes") {
        expect(model.verdict?.text).toBe("The taskbar button of the console shows the progress.")
      } else {
        expect(model.verdict?.text).toBe(
          "The console’s taskbar button doesn’t change. Our own progress signal showed there in the same run.",
        )
      }
    } finally {
      process.stdout.write = origWrite
      h.cleanup()
    }
  })
}

test("real caller (runProbeBatch) stops run on MutationRestoreRefused without running later probes", async () => {
  const h = await setupHarness({ loseOwnershipOnlyAtIdentityRead: 5 })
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

// The collector's own log look asks about OSC 9;4;0 alone. A "not handled" there may not turn what the taskbar left
// open into a No, and a Yes beside it is a contradiction (@dev/43, 1573e8cb).
for (const [name, opts, status, reason] of [
  ["an Open stays Open", { belMode: "control", stMode: "none" }, "probe-todo", "one ending changed"],
  ["a window in between stays Open", { windowDuringProgress: true }, "probe-todo", "a new window opened"],
  ["a No is the taskbar's own", {}, "unsupported", "taskbar button doesn't change"],
  ["a Yes becomes Open", { belMode: "control", stMode: "control" }, "probe-todo", "this run saw the command work"],
] as const)
  test(`real caller with the console's log rejecting OSC 9;4;0: ${name}`, async () => {
    const h = await setupHarness(opts)
    const origWrite = process.stdout.write
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
      basis: "disposable",
      scope: "process",
    })
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      h.write(text)
      if (text.includes("\x1b[6n"))
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R\x1b[?61;1;6;7;21;22;23;24;28;32;42c")))
      return true
    }) as typeof process.stdout.write
    const asked: string[][] = []
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc9-progress"],
        subject: { kind: "term", id: "conhost", os: "windows", osVersion: "10.0.26100", version: "10.0.26100.34029" },
        askReader: true,
        conhostTaskbarProgress: h.trial,
        readParserTrace: async (commands) => {
          asked.push([...commands])
          return {
            known: { body: "2;title", bel: "OK", st: "OK", effect: true },
            unknown: { body: "7779;made-up", bel: "FAIL", st: "FAIL" },
            commands: commands.map((body) => ({ body, bel: "FAIL" as const, st: "FAIL" as const })),
          }
        },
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
      const row = batch.results.find((r) => r.featureId === "extensions.osc9-progress")!
      expect([row.status, batch.ungradedDiagnostics["extensions.osc9-progress"]]).toEqual([status, undefined])
      expect(JSON.stringify([row, batch.notTested])).toContain(reason)
      // The log was really there to be asked, except beside a No, which needs no second opinion.
      expect(asked).toEqual(status === "unsupported" ? [] : [["9;4;0"]])
    } finally {
      process.stdout.write = origWrite
      h.cleanup()
    }
  })
