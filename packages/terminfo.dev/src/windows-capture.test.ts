/**
 * @failure A classic console run reads the wrong window, mistakes its internal title for the visible caption, or loses its owned window during a read.
 * @level l2
 * @consumer Windows pixel capture on the classic conhost arm (#41648).
 * @testonly none
 * @reach none
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import {
  createWindowsCapture,
  selectWindowsCaptureWindow,
  type Win32CaptureOs,
  type Win32CaptureWindow,
} from "./windows-capture.ts"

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
