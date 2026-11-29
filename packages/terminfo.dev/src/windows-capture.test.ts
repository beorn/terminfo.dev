/**
 * @failure A hosted Windows pixel capture reads a foreign/winit-helper/minimized/scaled window,
 *   silently falls back past PrintWindow(PW_CLIENTONLY|PW_RENDERFULLCONTENT), drops GDI alpha or
 *   corrupts BGRA->RGBA/PNG encoding, skips bound terminal ownership verification, or accepts
 *   unsupported duringSettle/settleMs fields (#39551, @cto bc2cf99e).
 * @level l1
 * @consumer createWindowsCapture, the hosted Windows Alacritty pixel-capture route behind serve.ts.
 * @testonly none
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { decodePngBytes, encodeRgbaPng, PNG_SIGNATURE } from "./png-decode.ts"
import { ensureWindowsVirtualTerminalOutput } from "./windows-console-ffi.ts"
import type { Kernel32 } from "./windows-kernel32.ts"
import {
  BITMAPINFOHEADER_SIZE,
  PRINT_WINDOW_CLIENT_FULL,
  PW_CLIENTONLY,
  PW_RENDERFULLCONTENT,
  bgraToRgba,
  createWindowsCapture,
  encodeBitmapInfoHeader,
  selectWindowsCaptureWindow,
  windowsCaptureGdi32Declaration,
  windowsCaptureUser32Declaration,
  type Win32CaptureOs,
  type Win32CaptureWindow,
} from "./windows-capture.ts"

const ALACRITTY_PID = 7160
const REAL_HWND = 0x301ccn
const WINIT_HELPER_HWND = 0x201d0n

function alacrittyWindow(overrides: Partial<Win32CaptureWindow> = {}): Win32CaptureWindow {
  return {
    hwnd: REAL_HWND,
    ownerPid: ALACRITTY_PID,
    visible: true,
    iconic: false,
    className: "Window Class",
    dpi: 96,
    client: { width: 8, height: 4 },
    window: { x: 86, y: 109, width: 24, height: 43 },
    ...overrides,
  }
}

function winitHelperWindow(overrides: Partial<Win32CaptureWindow> = {}): Win32CaptureWindow {
  return {
    hwnd: WINIT_HELPER_HWND,
    ownerPid: ALACRITTY_PID,
    visible: true,
    iconic: false,
    className: "Winit Thread Event Target",
    dpi: 96,
    client: { width: 0, height: 0 },
    window: { x: 0, y: 0, width: 16, height: 16 },
    ...overrides,
  }
}

/** Build a synthetic GDI 32bpp BGRA buffer where rgbReserved (byte 3) is 0, matching GetDIBits BI_RGB. */
function makeGdiBgra(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const bgra = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const offset = (y * width + x) * 4
      bgra[offset] = b
      bgra[offset + 1] = g
      bgra[offset + 2] = r
      bgra[offset + 3] = 0 // GDI BI_RGB leaves rgbReserved zeroed
    }
  }
  return bgra
}

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe("Win32 capture FFI layout and pixel codec (#39551)", () => {
  it("pins PRINT_WINDOW_CLIENT_FULL, BITMAPINFOHEADER x64 layout, and user32/gdi32 declarations", () => {
    expect(PW_CLIENTONLY).toBe(0x1)
    expect(PW_RENDERFULLCONTENT).toBe(0x2)
    expect(PRINT_WINDOW_CLIENT_FULL).toBe(0x3)

    const bmi = encodeBitmapInfoHeader(800, 595)
    expect(bmi.byteLength).toBe(BITMAPINFOHEADER_SIZE)
    const view = new DataView(bmi.buffer)
    expect(view.getUint32(0, true)).toBe(40)
    expect(view.getInt32(4, true)).toBe(800)
    expect(view.getInt32(8, true)).toBe(-595) // top-down
    expect(view.getUint16(12, true)).toBe(1)
    expect(view.getUint16(14, true)).toBe(32)
    expect(view.getUint32(16, true)).toBe(0) // BI_RGB

    expect(() => encodeBitmapInfoHeader(0, 10)).toThrow(/positive integer dimensions/)

    const types = { ptr: "ptr", u32: "u32", u64: "u64", i32: "i32" }
    const user32 = windowsCaptureUser32Declaration(types)
    const gdi32 = windowsCaptureGdi32Declaration(types)
    expect(user32.PrintWindow).toEqual({ args: ["u64", "u64", "u32"], returns: "i32" })
    expect(user32.GetDpiForWindow).toEqual({ args: ["u64"], returns: "u32" })
    expect(user32.SetProcessDpiAwarenessContext).toEqual({ args: ["u64"], returns: "i32" })
    expect(gdi32.GetDIBits).toEqual({ args: ["u64", "u64", "u32", "u32", "ptr", "ptr", "u32"], returns: "i32" })
  })

  it("converts GDI BGRA (alpha=0) to opaque RGBA (alpha=255) and round-trips deterministically through PNG", () => {
    const bgra = makeGdiBgra(3, 2, (x, y) => [x * 80 + 10, y * 100 + 20, (x + y) * 40 + 30])
    const rgba = bgraToRgba(bgra, 3, 2)
    expect(rgba.slice(0, 4)).toEqual(new Uint8Array([10, 20, 30, 255]))
    expect(rgba.slice(4, 8)).toEqual(new Uint8Array([90, 20, 70, 255]))

    const png1 = encodeRgbaPng({ width: 3, height: 2, rgba })
    const png2 = encodeRgbaPng({ width: 3, height: 2, rgba })
    expect(png1.subarray(0, 8)).toEqual(PNG_SIGNATURE)
    expect(png1.equals(png2)).toBe(true)

    const decoded = decodePngBytes(png1, "windows-capture-test")
    expect(decoded.width).toBe(3)
    expect(decoded.height).toBe(2)
    expect(decoded.rgba).toEqual(rgba)

    expect(() => bgraToRgba(new Uint8Array(4), 3, 2)).toThrow(/returned 4 BGRA bytes; 3x2 at 32bpp requires 24/)
  })
})

describe("selectWindowsCaptureWindow (#39551)", () => {
  it("filters out winit's 0x0 helper window and selects the one real visible client window", () => {
    const census = selectWindowsCaptureWindow(
      [winitHelperWindow(), alacrittyWindow(), alacrittyWindow({ hwnd: 0x999n, ownerPid: 9999 })],
      ALACRITTY_PID,
    )
    expect(census.selected.window.hwnd).toBe(REAL_HWND)
    expect(census.selected.disposition).toBe("selected")
    expect(census.ownedWindows.map((entry) => [entry.window.className, entry.disposition])).toEqual([
      ["Winit Thread Event Target", "zero-client"],
      ["Window Class", "selected"],
    ])
  })

  it("refuses zero candidates, rival non-zero-client windows, hidden/iconic states, and invalid DPI", () => {
    expect(() => selectWindowsCaptureWindow([winitHelperWindow()], ALACRITTY_PID)).toThrow(
      /requires one owned visible non-zero-client window for app PID 7160; found 0 candidates/,
    )
    expect(() =>
      selectWindowsCaptureWindow([alacrittyWindow(), alacrittyWindow({ hwnd: 0x30200n })], ALACRITTY_PID),
    ).toThrow(/found 2 candidates/)
    expect(() => selectWindowsCaptureWindow([alacrittyWindow({ visible: false })], ALACRITTY_PID)).toThrow(
      /found 0 candidates/,
    )
    expect(() => selectWindowsCaptureWindow([alacrittyWindow({ iconic: true })], ALACRITTY_PID)).toThrow(
      /found 0 candidates/,
    )
    expect(() => selectWindowsCaptureWindow([alacrittyWindow({ dpi: 0 })], ALACRITTY_PID)).toThrow(/invalid DPI 0/)
    expect(() => selectWindowsCaptureWindow([alacrittyWindow({ iconic: true })], ALACRITTY_PID, REAL_HWND)).toThrow(
      /expected owned window 0x301cc is unusable \(iconic\)/,
    )
    expect(() => selectWindowsCaptureWindow([], ALACRITTY_PID, REAL_HWND)).toThrow(
      /expected owned window 0x301cc for app PID 7160, but it is no longer present/,
    )
  })
})

describe("createWindowsCapture (#39551)", () => {
  it("captures lossless PNG frames through PrintWindow(PW_CLIENTONLY|PW_RENDERFULLCONTENT) and retains exact pixels", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-win-capture-"))
    dirs.push(dir)
    const retained: Array<{ path: string; sha256: string }> = []
    let ownershipChecks = 0
    const bgra = makeGdiBgra(8, 4, (x, y) => (x < 4 ? [200, 30, 40] : [24, 24, 24 + y]))
    const captureCalls: Array<{ hwnd: bigint; width: number; height: number }> = []
    const os: Win32CaptureOs = {
      enumerateOwnedWindows: () => [winitHelperWindow(), alacrittyWindow()],
      captureClientBgra: (hwnd, width, height) => {
        captureCalls.push({ hwnd, width, height })
        return bgra
      },
    }

    const adapter = await createWindowsCapture(dir, {
      appPid: ALACRITTY_PID,
      os,
      assertTerminalOwned: async () => {
        ownershipChecks += 1
      },
      onRetained: (artifact) => retained.push(artifact),
    })

    expect(adapter.writesDuringSettle).toBe(false)
    expect(adapter.windowId).toBe("0x301cc")
    expect(ownershipChecks).toBe(1)

    const { decoded, result } = await adapter.captureRaw({
      featureId: "collector.captureCalibration",
      role: "control",
      label: "calibration blank",
    })
    expect(ownershipChecks).toBe(2)
    expect(captureCalls).toEqual([{ hwnd: REAL_HWND, width: 8, height: 4 }])
    expect(decoded.width).toBe(8)
    expect(decoded.height).toBe(4)
    expect(decoded.rgba.slice(0, 4)).toEqual(new Uint8Array([200, 30, 40, 255]))
    expect(result.trace.platform).toBe("win32")
    expect(result.trace.captureRoute).toBe("PrintWindow(PW_CLIENTONLY|PW_RENDERFULLCONTENT)")
    expect(retained.length).toBeGreaterThanOrEqual(1)

    const pngArtifact = retained.find((entry) => entry.path.endsWith(".png"))
    expect(pngArtifact).toBeDefined()
    const roundTripped = decodePngBytes(readFileSync(pngArtifact!.path), "retained")
    expect(roundTripped).toEqual(decoded)
  })

  it("refuses DPI/bounds drift during capture, ownership failure, PrintWindow failure, and duringSettle/settleMs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-win-capture-refuse-"))
    dirs.push(dir)
    let windows: Win32CaptureWindow[] = [alacrittyWindow()]
    let owned = true
    let failCapture = false
    const os: Win32CaptureOs = {
      enumerateOwnedWindows: () => windows,
      captureClientBgra: (hwnd, width, height) => {
        if (failCapture) {
          throw new Error(
            "Windows capture: PrintWindow(0x301cc, PW_CLIENTONLY|PW_RENDERFULLCONTENT) failed (GetLastError 5)",
          )
        }
        return makeGdiBgra(width, height, () => [24, 24, 24])
      },
    }

    const adapter = await createWindowsCapture(dir, {
      appPid: ALACRITTY_PID,
      os,
      assertTerminalOwned: async () => {
        if (!owned) throw new Error("Owned geometry console changed")
      },
      onRetained: () => {},
    })

    await expect(
      adapter.captureRaw({ featureId: "f", role: "target", label: "settle-check", duringSettle: "x" }),
    ).rejects.toThrow(/duringSettle is not supported/)
    await expect(
      adapter.captureRaw({ featureId: "f", role: "target", label: "wait-check", settleMs: 100 }),
    ).rejects.toThrow(/settleMs is not supported/)

    owned = false
    await expect(adapter.captureRaw({ featureId: "f", role: "target", label: "owner-lost" })).rejects.toThrow(
      /Owned geometry console changed/,
    )
    owned = true

    windows = [alacrittyWindow({ dpi: 144 })]
    await expect(adapter.captureRaw({ featureId: "f", role: "target", label: "dpi-drift" })).rejects.toThrow(
      /changed during capture: expected 8x4 @ 96 DPI.*got 8x4 @ 144 DPI/,
    )

    windows = [alacrittyWindow({ client: { width: 10, height: 4 } })]
    await expect(adapter.captureRaw({ featureId: "f", role: "target", label: "size-drift" })).rejects.toThrow(
      /changed during capture: expected 8x4 @ 96 DPI.*got 10x4 @ 96 DPI/,
    )

    windows = [alacrittyWindow()]
    failCapture = true
    await expect(adapter.captureRaw({ featureId: "f", role: "target", label: "printwindow-failed" })).rejects.toThrow(
      /PrintWindow\(0x301cc, PW_CLIENTONLY\|PW_RENDERFULLCONTENT\) failed/,
    )
  })

  it("enables ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING on CONOUT$ and logs mode on install", async () => {
    const setModes: number[] = []
    let currentMode = 0x0003 // ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT (missing 0x0004 VT)
    let setOk = 1
    let closed = 0
    const unexpected = (name: string) => () => {
      throw new Error(`unexpected kernel32 call: ${name}`)
    }
    const fakeKernel: Kernel32 = {
      ptr: (data: Uint8Array) => data,
      symbols: {
        CreateFileW: () => 42n,
        GetConsoleScreenBufferInfo: unexpected("GetConsoleScreenBufferInfo"),
        ReadConsoleOutputW: unexpected("ReadConsoleOutputW"),
        GetConsoleMode: (_handle: unknown, out: unknown) => {
          if (!(out instanceof Uint8Array)) throw new Error("expected Uint8Array mode buffer")
          new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(0, currentMode, true)
          return 1
        },
        SetConsoleMode: (_handle: unknown, next: unknown) => {
          if (typeof next !== "number") throw new Error("expected numeric console mode")
          setModes.push(next)
          if (setOk) currentMode = next
          return setOk
        },
        WriteConsoleW: unexpected("WriteConsoleW"),
        GetConsoleWindow: unexpected("GetConsoleWindow"),
        CreateToolhelp32Snapshot: unexpected("CreateToolhelp32Snapshot"),
        Process32FirstW: unexpected("Process32FirstW"),
        Process32NextW: unexpected("Process32NextW"),
        OpenProcess: unexpected("OpenProcess"),
        QueryFullProcessImageNameW: unexpected("QueryFullProcessImageNameW"),
        GetProcessTimes: unexpected("GetProcessTimes"),
        GetLastError: () => 5,
        CloseHandle: () => {
          closed++
          return 1
        },
      },
    }

    const first = await ensureWindowsVirtualTerminalOutput(fakeKernel)
    expect(first).toEqual({ before: 0x0003, after: 0x0007, changed: true })
    expect(setModes).toEqual([0x0007])
    expect(closed).toBe(1)

    const second = await ensureWindowsVirtualTerminalOutput(fakeKernel)
    expect(second).toEqual({ before: 0x0007, after: 0x0007, changed: false })
    expect(setModes).toEqual([0x0007])
    expect(closed).toBe(2)

    currentMode = 0x0000
    setOk = 0
    await expect(ensureWindowsVirtualTerminalOutput(fakeKernel)).rejects.toThrow(
      /SetConsoleMode could not enable VT output processing \(0x0 -> 0x5\): error 5/,
    )
    expect(closed).toBe(3)

    const dir = mkdtempSync(join(tmpdir(), "terminfo-win-cap-vt-"))
    dirs.push(dir)
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      await createWindowsCapture(dir, {
        appPid: ALACRITTY_PID,
        os: {
          enumerateOwnedWindows: () => [alacrittyWindow()],
          captureClientBgra: (_hwnd, width, height) => makeGdiBgra(width, height, () => [24, 24, 24]),
        },
        ensureVtOutput: async () => ({ before: 0x3, after: 0x7, changed: true }),
        onRetained: () => {},
      })
      const output = stderrSpy.mock.calls.map((call) => String(call[0])).join("")
      expect(output).toMatch(
        /Windows capture installed: hwnd=0x301cc client=8x4 dpi=96 stdoutIsTTY=(true|false) conoutMode=0x3->0x7/,
      )
    } finally {
      stderrSpy.mockRestore()
    }
  })
})
