/**
 * @failure The Windows window census refuses the console window a run is bound to, so classic conhost keeps grading as if it had no window; or a console handle widens the census for a run that passed none.
 * @level l2
 * @consumer Windows pixel capture on the classic conhost arm (#41648).
 * @testonly none
 * @reach none
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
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

test.each([
  { pictureComesLate: true, shown: 2 },
  { pictureComesLate: false, shown: 1 },
])(
  "shows screen $shown when the picture comes one late and pictureComesLate is $pictureComesLate",
  async ({ pictureComesLate, shown }) => {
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
        pictureComesLate,
        onRetained: () => {},
      })
      screen = 2
      const { decoded } = await capture.captureRaw(checkpoint("late.picture"))
      expect(decoded.rgba[0]).toBe(shown)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)
