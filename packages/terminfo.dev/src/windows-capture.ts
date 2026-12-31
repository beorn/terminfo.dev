/**
 * Win32 owned-window pixel capture for hosted Windows terminals that expose no UIA TextPattern
 * or IPC cell reader (Alacritty 0.17.0 on Windows, #39551, @cto bc2cf99e).
 *
 * Single route only (measured on hosted windows-latest in run 46296222836):
 * - Enumerates top-level windows owned by the verified `appPid` and filters to live, visible,
 *   non-iconic windows with non-zero client area (`client.width > 0 && client.height > 0`),
 *   excluding winit's 0x0 `"Winit Thread Event Target"` helper window. Requires exactly one
 *   candidate; zero or several refuse by name.
 * - Captures ONLY via `PrintWindow(hwnd, hdcMem, PW_CLIENTONLY | PW_RENDERFULLCONTENT)` into a
 *   32bpp top-down GDI bitmap (`GetDIBits`), with no BitBlt/desktop-DC or console-buffer fallback.
 * - Encodes lossless deterministic depth-8 RGBA PNGs in-process via `encodeRgbaPng` and feeds
 *   `serve.ts`'s ONE existing `ProbeCapture` + `calibrateRaster` seam through `finishCapture`.
 */
import { mkdirSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { finishCapture, type CapturedFrame, type NamedTextOrigin, type OriginResolver } from "./capture-core.ts"
import { duringSettleRefused, settleMsRefused } from "./darwin-capture.ts"
import { encodeRgbaPng } from "./png-decode.ts"
import type { ProbeCapture } from "./probes/unified.ts"
import {
  CONSOLE_TITLE_UNITS,
  ensureWindowsVirtualTerminalOutput,
  readConsoleTitle,
  readWindowsConsoleIdentity,
} from "./windows-console-ffi.ts"
import { DPI_PER_MONITOR_AWARE_V2 } from "./windows-user32.ts"

/** `PrintWindow` flag: capture only the client area of the window (zero titlebar/border chrome). */
export const PW_CLIENTONLY = 0x00000001
/** `PrintWindow` flag: capture DWM-composed / OpenGL content (required for Mesa3D llvmpipe). */
export const PW_RENDERFULLCONTENT = 0x00000002
/** The one PrintWindow flags value this adapter uses (`PW_CLIENTONLY | PW_RENDERFULLCONTENT`). */
export const PRINT_WINDOW_CLIENT_FULL = PW_CLIENTONLY | PW_RENDERFULLCONTENT

/** `sizeof(BITMAPINFOHEADER)` on Windows (x86/x64): 40 bytes. */
export const BITMAPINFOHEADER_SIZE = 40

const GW_HWNDNEXT = 2
const DIB_RGB_COLORS = 0
const BI_RGB = 0
const ERROR_ACCESS_DENIED = 5
const MAX_TOP_LEVEL_WINDOWS = 4096
/** With the picture's own 30 ms this keeps the 38 to 63 ms after which every second picture was right. */
const LATE_PICTURE_GAP_MS = 30
/**
 * The same for a raw picture of an app that draws on its own, such as Windows Terminal: there 30 ms were too short for
 * 19 rows of run 52877649252. Nothing in a raw picture shows that it came late, while a read after a paint waits for it.
 */
const LATE_RAW_PICTURE_GAP_MS = 150

export interface Win32CaptureWindow {
  readonly hwnd: bigint
  readonly ownerPid: number
  readonly visible: boolean
  readonly iconic: boolean
  readonly className: string
  readonly dpi: number
  readonly client: { readonly width: number; readonly height: number }
  readonly window: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

export interface Win32OwnedWindow {
  readonly window: Win32CaptureWindow
  /** Exactly one owned window is `selected`; every other names the rule that passed it over. */
  readonly disposition: "selected" | "hidden" | "iconic" | "zero-client" | "rival"
}

export interface Win32WindowCensus {
  readonly selected: Win32OwnedWindow
  readonly ownedWindows: readonly Win32OwnedWindow[]
}

export interface Win32CaptureOs {
  /**
   * Top-level windows owned by `appPid`, plus `consoleHwnd` when this run is bound to a console
   * window that Windows names as owned by another process, with current visibility, DPI, class
   * name, and rects.
   */
  enumerateOwnedWindows(appPid: number, consoleHwnd?: bigint): Win32CaptureWindow[]
  windowTitle(hwnd: bigint): string
  /**
   * Capture `hwnd`'s client area via `PrintWindow(hwnd, hdcMem, PW_CLIENTONLY | PW_RENDERFULLCONTENT)`
   * and return raw top-down 32bpp BGRA bytes (`width * height * 4`). Throws loudly on any Win32 failure.
   */
  captureClientBgra(hwnd: bigint, width: number, height: number): Uint8Array
}

interface FfiModule {
  dlopen(
    path: string,
    symbols: Record<string, { args: readonly unknown[]; returns: unknown }>,
  ): { symbols: Record<string, (...args: never[]) => number | bigint> }
  FFIType: Record<string, unknown>
  ptr(data: Uint8Array): unknown
}

type Win32NumFn = (...args: never[]) => number
type Win32HandleFn = (...args: never[]) => bigint

interface CaptureUser32Symbols {
  SetProcessDpiAwarenessContext: Win32NumFn
  GetThreadDpiAwarenessContext: Win32HandleFn
  AreDpiAwarenessContextsEqual: Win32NumFn
  GetTopWindow: Win32HandleFn
  GetWindow: Win32HandleFn
  GetWindowThreadProcessId: Win32NumFn
  IsWindowVisible: Win32NumFn
  IsIconic: Win32NumFn
  GetClientRect: Win32NumFn
  GetWindowRect: Win32NumFn
  GetDpiForWindow: Win32NumFn
  GetClassNameW: Win32NumFn
  GetWindowTextW: Win32NumFn
  GetDC: Win32HandleFn
  ReleaseDC: Win32NumFn
  PrintWindow: Win32NumFn
}

interface CaptureGdi32Symbols {
  CreateCompatibleDC: Win32HandleFn
  DeleteDC: Win32NumFn
  CreateCompatibleBitmap: Win32HandleFn
  SelectObject: Win32HandleFn
  DeleteObject: Win32NumFn
  GetDIBits: Win32NumFn
}

interface CaptureKernel32Symbols {
  SetLastError: Win32NumFn
  GetLastError: Win32NumFn
}

export function windowsCaptureUser32Declaration(types: {
  ptr: unknown
  u32: unknown
  u64: unknown
  i32: unknown
}): Record<string, { args: readonly unknown[]; returns: unknown }> {
  return {
    SetProcessDpiAwarenessContext: { args: [types.u64], returns: types.i32 },
    GetThreadDpiAwarenessContext: { args: [], returns: types.u64 },
    AreDpiAwarenessContextsEqual: { args: [types.u64, types.u64], returns: types.i32 },
    GetTopWindow: { args: [types.u64], returns: types.u64 },
    GetWindow: { args: [types.u64, types.u32], returns: types.u64 },
    GetWindowThreadProcessId: { args: [types.u64, types.ptr], returns: types.u32 },
    IsWindowVisible: { args: [types.u64], returns: types.i32 },
    IsIconic: { args: [types.u64], returns: types.i32 },
    GetClientRect: { args: [types.u64, types.ptr], returns: types.i32 },
    GetWindowRect: { args: [types.u64, types.ptr], returns: types.i32 },
    GetDpiForWindow: { args: [types.u64], returns: types.u32 },
    GetClassNameW: { args: [types.u64, types.ptr, types.i32], returns: types.i32 },
    GetWindowTextW: { args: [types.u64, types.ptr, types.i32], returns: types.i32 },
    GetDC: { args: [types.u64], returns: types.u64 },
    ReleaseDC: { args: [types.u64, types.u64], returns: types.i32 },
    PrintWindow: { args: [types.u64, types.u64, types.u32], returns: types.i32 },
  }
}

export function windowsCaptureGdi32Declaration(types: {
  ptr: unknown
  u32: unknown
  u64: unknown
  i32: unknown
}): Record<string, { args: readonly unknown[]; returns: unknown }> {
  return {
    CreateCompatibleDC: { args: [types.u64], returns: types.u64 },
    DeleteDC: { args: [types.u64], returns: types.i32 },
    CreateCompatibleBitmap: { args: [types.u64, types.i32, types.i32], returns: types.u64 },
    SelectObject: { args: [types.u64, types.u64], returns: types.u64 },
    DeleteObject: { args: [types.u64], returns: types.i32 },
    // hdc, hbm, start, cLines, lpvBits, lpbmi, usage -> scanlines copied (int).
    GetDIBits: {
      args: [types.u64, types.u64, types.u32, types.u32, types.ptr, types.ptr, types.u32],
      returns: types.i32,
    },
  }
}

/**
 * 40-byte `BITMAPINFOHEADER` requesting top-down (`biHeight = -height`) 32bpp uncompressed `BI_RGB`
 * pixels from `GetDIBits`.
 */
export function encodeBitmapInfoHeader(width: number, height: number): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(`Windows capture requires positive integer dimensions; got ${String(width)}x${String(height)}`)
  }
  const bytes = new Uint8Array(BITMAPINFOHEADER_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, BITMAPINFOHEADER_SIZE, true) // biSize
  view.setInt32(4, width, true) // biWidth
  view.setInt32(8, -height, true) // biHeight (negative = top-down origin at top-left)
  view.setUint16(12, 1, true) // biPlanes
  view.setUint16(14, 32, true) // biBitCount (32bpp BGRA/BGRX)
  view.setUint32(16, BI_RGB, true) // biCompression
  return bytes
}

/**
 * Convert GDI 32bpp top-down BGRA/BGRX pixels to opaque depth-8 RGBA. GDI `BI_RGB` leaves the
 * fourth byte (`rgbReserved`) zeroed rather than carrying opacity, so alpha is written as 255.
 */
export function bgraToRgba(bgra: Uint8Array, width: number, height: number): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(
      `Windows capture BGRA conversion requires positive integer dimensions; got ${String(width)}x${String(height)}`,
    )
  }
  const expected = width * height * 4
  if (bgra.byteLength !== expected) {
    throw new Error(
      `Windows capture returned ${bgra.byteLength} BGRA bytes; ${width}x${height} at 32bpp requires ${expected}`,
    )
  }
  const rgba = new Uint8Array(expected)
  for (let i = 0; i < expected; i += 4) {
    rgba[i] = bgra[i + 2] ?? 0 // R
    rgba[i + 1] = bgra[i + 1] ?? 0 // G
    rgba[i + 2] = bgra[i] ?? 0 // B
    rgba[i + 3] = 255 // opaque A
  }
  return rgba
}

function formatHwnd(hwnd: bigint): string {
  return `0x${hwnd.toString(16)}`
}

function serializeOwnedWindows(windows: readonly Win32OwnedWindow[]): unknown[] {
  return windows.map((entry) => ({
    hwnd: formatHwnd(entry.window.hwnd),
    ownerPid: entry.window.ownerPid,
    visible: entry.window.visible,
    iconic: entry.window.iconic,
    className: entry.window.className,
    dpi: entry.window.dpi,
    client: entry.window.client,
    window: entry.window.window,
    disposition: entry.disposition,
  }))
}

function serializeRawWindows(windows: readonly Win32CaptureWindow[]): unknown[] {
  return windows.map((window) => ({
    hwnd: formatHwnd(window.hwnd),
    ownerPid: window.ownerPid,
    visible: window.visible,
    iconic: window.iconic,
    className: window.className,
    dpi: window.dpi,
    client: window.client,
    window: window.window,
  }))
}

/** The app's own windows, plus the one console window this run is bound to: Windows may name another process as its owner. */
const belongs = (row: { ownerPid: number; hwnd: bigint }, appPid: number, consoleHwnd?: bigint): boolean =>
  row.ownerPid === appPid || row.hwnd === consoleHwnd

/**
 * Select the measured app's one visible, non-iconic, non-zero-client top-level window, or the
 * console window this run is bound to.
 *
 * Winit apps (Alacritty 0.17.0 on Windows, run 46296222836) create a second visible top-level
 * `"Winit Thread Event Target"` window with a `0x0` client rect. Filtering `client.width > 0 &&
 * client.height > 0` passes that helper over with disposition `"zero-client"`, while still refusing
 * zero or multiple non-zero-client windows by name.
 */
export function selectWindowsCaptureWindow(
  rows: readonly Win32CaptureWindow[],
  appPid: number,
  expectedHwnd?: bigint,
  consoleHwnd?: bigint,
): Win32WindowCensus {
  if (!Number.isSafeInteger(appPid) || appPid < 2 || !Array.isArray(rows)) {
    throw new Error("Windows owned window census requires a measured app PID and window list")
  }
  const owned = rows.filter((row) => belongs(row, appPid, consoleHwnd))
  const exclusion = (row: Win32CaptureWindow): "hidden" | "iconic" | "zero-client" | null =>
    !row.visible
      ? "hidden"
      : row.iconic
        ? "iconic"
        : !Number.isSafeInteger(row.client.width) ||
            !Number.isSafeInteger(row.client.height) ||
            row.client.width < 1 ||
            row.client.height < 1
          ? "zero-client"
          : null

  if (expectedHwnd !== undefined) {
    if (expectedHwnd <= 0n) {
      throw new Error(`Windows capture expected HWND is invalid: ${formatHwnd(expectedHwnd)}`)
    }
    const match = owned.find((row) => row.hwnd === expectedHwnd)
    if (!match) {
      throw new Error(
        `Windows capture expected owned window ${formatHwnd(expectedHwnd)} for app PID ${appPid}, ` +
          `but it is no longer present; owned windows: ${JSON.stringify(serializeRawWindows(owned))}`,
      )
    }
    const reason = exclusion(match)
    if (reason !== null) {
      throw new Error(
        `Windows capture expected owned window ${formatHwnd(expectedHwnd)} is unusable (${reason}); ` +
          `owned windows for app PID ${appPid}: ${JSON.stringify(serializeRawWindows(owned))}`,
      )
    }
    if (!Number.isSafeInteger(match.dpi) || match.dpi < 1) {
      throw new Error(
        `Windows capture expected owned window ${formatHwnd(expectedHwnd)} reported invalid DPI ${String(match.dpi)}`,
      )
    }
    const selected: Win32OwnedWindow = { window: match, disposition: "selected" }
    const ownedWindows: Win32OwnedWindow[] = owned.map((row) =>
      row === match ? selected : { window: row, disposition: exclusion(row) ?? "rival" },
    )
    return { selected, ownedWindows }
  }

  const candidates = owned.filter((row) => exclusion(row) === null)
  if (candidates.length !== 1) {
    throw new Error(
      `Windows capture requires one owned visible non-zero-client window for app PID ${appPid}; ` +
        `found ${candidates.length} candidates; owned windows: ${JSON.stringify(serializeRawWindows(owned))}`,
    )
  }
  const [only] = candidates
  if (only === undefined || only.hwnd <= 0n) {
    throw new Error(`Windows capture selected an invalid HWND for app PID ${appPid}`)
  }
  if (!Number.isSafeInteger(only.dpi) || only.dpi < 1) {
    throw new Error(`Windows capture selected window ${formatHwnd(only.hwnd)} reported invalid DPI ${String(only.dpi)}`)
  }
  const selected: Win32OwnedWindow = { window: only, disposition: "selected" }
  const ownedWindows: Win32OwnedWindow[] = owned.map((row) =>
    row === only ? selected : { window: row, disposition: exclusion(row) ?? "rival" },
  )
  return { selected, ownedWindows }
}

function resolveBunFfi(): FfiModule {
  const mod =
    typeof process.getBuiltinModule === "function"
      ? (process.getBuiltinModule("bun:ffi") as Partial<FfiModule> | undefined)
      : undefined
  if (!mod || typeof mod.dlopen !== "function" || typeof mod.ptr !== "function" || !mod.FFIType) {
    throw new Error("Windows capture: bun:ffi is not available in this runtime")
  }
  return mod as FfiModule
}

function readRect(bytes: Uint8Array): { left: number; top: number; right: number; bottom: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    left: view.getInt32(0, true),
    top: view.getInt32(4, true),
    right: view.getInt32(8, true),
    bottom: view.getInt32(12, true),
  }
}

/**
 * Production Win32 capture OS layer backed by `user32.dll` + `gdi32.dll` via `bun:ffi`.
 * Declares `DPI_PER_MONITOR_AWARE_V2` before any window read so client/window rects are always
 * physical pixels, never virtualized.
 */
export function loadWin32CaptureOs(): Win32CaptureOs {
  const ffi = resolveBunFfi()
  const t = ffi.FFIType
  const user32 = ffi.dlopen(
    "user32.dll",
    windowsCaptureUser32Declaration({ ptr: t.ptr, u32: t.u32, u64: t.u64, i32: t.i32 }),
  ).symbols as unknown as CaptureUser32Symbols
  const gdi32 = ffi.dlopen(
    "gdi32.dll",
    windowsCaptureGdi32Declaration({ ptr: t.ptr, u32: t.u32, u64: t.u64, i32: t.i32 }),
  ).symbols as unknown as CaptureGdi32Symbols
  const kernel32 = ffi.dlopen("kernel32.dll", {
    SetLastError: { args: [t.u32], returns: t.void },
    GetLastError: { args: [], returns: t.u32 },
  }).symbols as unknown as CaptureKernel32Symbols

  const ptr = (data: Uint8Array) => ffi.ptr(data) as never
  const handle = (value: bigint) => value as never
  const num = (value: number) => value as never

  if (user32.SetProcessDpiAwarenessContext(handle(DPI_PER_MONITOR_AWARE_V2)) === 0) {
    const error = kernel32.GetLastError()
    const already =
      error === ERROR_ACCESS_DENIED &&
      user32.AreDpiAwarenessContextsEqual(
        handle(user32.GetThreadDpiAwarenessContext()),
        handle(DPI_PER_MONITOR_AWARE_V2),
      ) !== 0
    if (!already) {
      throw new Error(
        `Windows capture: SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2) failed (GetLastError ${String(error)}) ` +
          "and the thread is not already per-monitor-v2; client rects would be scaled, so capture is refused",
      )
    }
  }

  return {
    windowTitle(hwnd) {
      // A full buffer can be a truncated caption. Allow one extra unit beyond the console title limit.
      const capacity = CONSOLE_TITLE_UNITS + 2
      const buffer = Buffer.alloc(2 * capacity)
      const destination = ptr(buffer)
      kernel32.SetLastError(num(0))
      const count = user32.GetWindowTextW(handle(hwnd), destination, num(capacity))
      if (count === 0) {
        const error = kernel32.GetLastError()
        if (error !== 0) throw new Error(`GetWindowTextW failed for ${formatHwnd(hwnd)} with error ${error}`)
      }
      if (count < 0 || count >= capacity - 1) throw new Error("GetWindowTextW returned an incomplete caption")
      return buffer.toString("utf16le", 0, count * 2)
    },
    enumerateOwnedWindows(appPid: number, consoleHwnd?: bigint): Win32CaptureWindow[] {
      const results: Win32CaptureWindow[] = []
      const seen = new Set<bigint>()
      const pidBuf = new Uint8Array(4)
      const pidView = new DataView(pidBuf.buffer)
      const clientBuf = new Uint8Array(16)
      const winBuf = new Uint8Array(16)
      const classBuf = new Uint8Array(512)

      let hwnd = user32.GetTopWindow(handle(0n))
      while (hwnd !== 0n && !seen.has(hwnd) && seen.size < MAX_TOP_LEVEL_WINDOWS) {
        seen.add(hwnd)
        pidView.setUint32(0, 0, true)
        user32.GetWindowThreadProcessId(handle(hwnd), ptr(pidBuf))
        const ownerPid = pidView.getUint32(0, true)
        if (belongs({ ownerPid, hwnd }, appPid, consoleHwnd)) {
          const visible = user32.IsWindowVisible(handle(hwnd)) !== 0
          const iconic = user32.IsIconic(handle(hwnd)) !== 0
          const clientOk = user32.GetClientRect(handle(hwnd), ptr(clientBuf)) !== 0
          const winOk = user32.GetWindowRect(handle(hwnd), ptr(winBuf)) !== 0
          const clientRect = clientOk ? readRect(clientBuf) : { left: 0, top: 0, right: 0, bottom: 0 }
          const winRect = winOk ? readRect(winBuf) : { left: 0, top: 0, right: 0, bottom: 0 }
          const dpi = user32.GetDpiForWindow(handle(hwnd))
          const classChars = user32.GetClassNameW(handle(hwnd), ptr(classBuf), num(256))
          const className =
            classChars > 0 ? new TextDecoder("utf-16le").decode(classBuf.subarray(0, classChars * 2)) : ""
          results.push({
            hwnd,
            ownerPid,
            visible,
            iconic,
            className,
            dpi,
            client: { width: clientRect.right - clientRect.left, height: clientRect.bottom - clientRect.top },
            window: {
              x: winRect.left,
              y: winRect.top,
              width: winRect.right - winRect.left,
              height: winRect.bottom - winRect.top,
            },
          })
        }
        hwnd = user32.GetWindow(handle(hwnd), num(GW_HWNDNEXT))
      }
      return results
    },

    captureClientBgra(hwnd: bigint, width: number, height: number): Uint8Array {
      const bmi = encodeBitmapInfoHeader(width, height)
      // Use the desktop screen DC (0n) to build the compatible bitmap, matching spike run 46296222836
      // so we never hold the target OpenGL/WGL window's own DC across PrintWindow + GetDIBits.
      const hdcScreen = user32.GetDC(handle(0n))
      if (hdcScreen === 0n) {
        throw new Error(
          `Windows capture: GetDC(0x0) returned null for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
        )
      }
      let hdcMem = 0n
      let hBitmap = 0n
      let oldObj = 0n
      let selected = false
      try {
        hdcMem = gdi32.CreateCompatibleDC(handle(hdcScreen))
        if (hdcMem === 0n) {
          throw new Error(
            `Windows capture: CreateCompatibleDC failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        hBitmap = gdi32.CreateCompatibleBitmap(handle(hdcScreen), num(width), num(height))
        if (hBitmap === 0n) {
          throw new Error(
            `Windows capture: CreateCompatibleBitmap(${width}x${height}) failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        oldObj = gdi32.SelectObject(handle(hdcMem), handle(hBitmap))
        if (oldObj === 0n) {
          throw new Error(
            `Windows capture: SelectObject failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        selected = true
        const printed = user32.PrintWindow(handle(hwnd), handle(hdcMem), num(PRINT_WINDOW_CLIENT_FULL))
        if (printed === 0) {
          throw new Error(
            `Windows capture: PrintWindow(${formatHwnd(hwnd)}, PW_CLIENTONLY|PW_RENDERFULLCONTENT) failed ` +
              `(GetLastError ${String(kernel32.GetLastError())}); no fallback capture route is permitted`,
          )
        }
        // Deselect bitmap before GetDIBits as required by Win32 GDI rules.
        gdi32.SelectObject(handle(hdcMem), handle(oldObj))
        selected = false

        const bgra = new Uint8Array(width * height * 4)
        const scanlines = gdi32.GetDIBits(
          handle(hdcMem),
          handle(hBitmap),
          num(0),
          num(height),
          ptr(bgra),
          ptr(bmi),
          num(DIB_RGB_COLORS),
        )
        if (scanlines !== height) {
          throw new Error(
            `Windows capture: GetDIBits copied ${String(scanlines)} of ${String(height)} scanlines for ${formatHwnd(hwnd)} ` +
              `(GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        return bgra
      } finally {
        if (selected && hdcMem !== 0n && oldObj !== 0n) gdi32.SelectObject(handle(hdcMem), handle(oldObj))
        if (hBitmap !== 0n) gdi32.DeleteObject(handle(hBitmap))
        if (hdcMem !== 0n) gdi32.DeleteDC(handle(hdcMem))
        user32.ReleaseDC(handle(0n), handle(hdcScreen))
      }
    },
  }
}

export async function createWindowsCapture(
  directory: string,
  {
    appPid,
    consoleHwnd,
    readConsoleIdentity = readWindowsConsoleIdentity,
    readInternalTitle = readConsoleTitle,
    os,
    assertTerminalOwned,
    ensureVtOutput,
    onRetained,
  }: {
    appPid: number
    /** Classic conhost only: the console window this run is bound to, which Windows may name as owned by another process. */
    consoleHwnd?: bigint
    readConsoleIdentity?: () => string
    readInternalTitle?: () => string
    /** Override for L1 tests; production loads user32/gdi32 via bun:ffi. */
    os?: Win32CaptureOs
    /** Re-verifies bound terminal/console ownership before install and every capture. */
    assertTerminalOwned?: () => Promise<void>
    /** Ensures CONOUT$ has VT output processing enabled; defaults to production FFI when `os` is omitted. */
    ensureVtOutput?: () => Promise<{ readonly before: number; readonly after: number; readonly changed: boolean }>
    onRetained: Parameters<typeof finishCapture>[0]["onRetained"]
  },
) {
  if (!Number.isSafeInteger(appPid) || appPid < 2) {
    throw new Error(`Windows capture requires a measured app PID >= 2; got ${String(appPid)}`)
  }
  const winOs = os ?? loadWin32CaptureOs()
  await assertTerminalOwned?.()
  const vtMode = await (ensureVtOutput ?? (os ? undefined : ensureWindowsVirtualTerminalOutput))?.()
  const installed = selectWindowsCaptureWindow(
    winOs.enumerateOwnedWindows(appPid, consoleHwnd),
    appPid,
    consoleHwnd,
    consoleHwnd,
  )
  const target = installed.selected.window
  const windowId = formatHwnd(target.hwnd)
  // The only size a picture may have. It changes only when this run resizes its own window and says so.
  let client: { readonly width: number; readonly height: number } = target.client
  if (vtMode !== undefined) {
    process.stderr.write(
      `Windows capture installed: hwnd=${windowId} client=${target.client.width}x${target.client.height} ` +
        `dpi=${target.dpi} stdoutIsTTY=${String(Boolean(process.stdout.isTTY))} ` +
        `conoutMode=0x${vtMode.before.toString(16)}->0x${vtMode.after.toString(16)}\n`,
    )
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })

  const assertOwned = (step: "window census" | "restore confirmation"): Win32WindowCensus => {
    const current = selectWindowsCaptureWindow(
      winOs.enumerateOwnedWindows(appPid, consoleHwnd),
      appPid,
      target.hwnd,
      consoleHwnd,
    )
    const now = current.selected.window
    if (
      now.ownerPid !== target.ownerPid ||
      now.dpi !== target.dpi ||
      now.client.width !== client.width ||
      now.client.height !== client.height
    ) {
      throw new Error(
        `Windows owned window ${windowId} (${step}) changed during capture: ` +
          `expected ${client.width}x${client.height} @ ${target.dpi} DPI (pid ${target.ownerPid}), ` +
          `got ${now.client.width}x${now.client.height} @ ${now.dpi} DPI (pid ${now.ownerPid})`,
      )
    }
    return current
  }

  const acquire = async (gapMs = LATE_PICTURE_GAP_MS) => {
    await assertTerminalOwned?.()
    // The first picture after a write can still show the screen before it: Windows Terminal (run 51941726529) and the
    // console host (run 52031022502, where the read then wiped a character). So one picture is thrown away.
    winOs.captureClientBgra(target.hwnd, client.width, client.height)
    await sleep(gapMs)
    const censusStart = performance.now()
    const preCapture = assertOwned("window census")
    const censusMs = Math.round(performance.now() - censusStart)

    const { width, height } = preCapture.selected.window.client
    const imageStart = performance.now()
    const bgra = winOs.captureClientBgra(target.hwnd, width, height)
    const imageMs = Math.round(performance.now() - imageStart)
    const capturedAt = Date.now()

    const restoreStart = performance.now()
    assertOwned("restore confirmation")
    const restoreMs = Math.round(performance.now() - restoreStart)

    const encodeStart = performance.now()
    const rgba = bgraToRgba(bgra, width, height)
    const decoded: CapturedFrame = { width, height, rgba }
    const png = encodeRgbaPng(decoded)
    const encodeMs = Math.round(performance.now() - encodeStart)

    const trace = {
      platform: "win32",
      captureRoute: "PrintWindow(PW_CLIENTONLY|PW_RENDERFULLCONTENT)",
      window: {
        hwnd: windowId,
        ownerPid: target.ownerPid,
        className: target.className,
        dpi: target.dpi,
        client,
        bounds: preCapture.selected.window.window,
      },
      ownedWindows: serializeOwnedWindows(preCapture.ownedWindows),
      measuredAppPid: appPid,
      scale: 1,
      censusMs,
      imageMs,
      restoreMs,
      encodeMs,
    }
    const source = { bytes: png, format: "png" as const, width, height, capturedAt }
    return { source, png, decoded, trace }
  }

  const capture = async (checkpoint: Parameters<ProbeCapture>[0], origin: NamedTextOrigin | OriginResolver) => {
    if (checkpoint.duringSettle !== undefined) throw duringSettleRefused(checkpoint.label)
    if (checkpoint.settleMs !== undefined) throw settleMsRefused(checkpoint.label)
    const acquired = await acquire()
    return finishCapture({ directory, onRetained, checkpoint, ...acquired, origin })
  }

  const captureRaw = async (checkpoint: Parameters<ProbeCapture>[0], _deadline?: number) => {
    if (checkpoint.duringSettle !== undefined) throw duringSettleRefused(checkpoint.label)
    if (checkpoint.settleMs !== undefined) throw settleMsRefused(checkpoint.label)
    const { source, png, decoded, trace } = await acquire(
      consoleHwnd === undefined ? LATE_RAW_PICTURE_GAP_MS : undefined,
    )
    const result = await finishCapture({
      directory,
      onRetained,
      checkpoint: { ...checkpoint, cells: undefined, controlCells: undefined, pixelGeometry: undefined },
      source,
      png,
      decoded,
      origin: () => {
        throw new Error("Windows calibration raw capture cannot map cells before a named origin")
      },
      trace,
    })
    return { decoded, result }
  }

  const assertConsole = () => {
    if (target.hwnd === 0n || readConsoleIdentity() !== String(target.hwnd)) {
      throw new Error(`Windows collector is attached to a different console than ${windowId}`)
    }
    assertOwned("window census")
  }
  let comparedTitle = false
  /** The visible caption of this run's own window. Only the classic console has a second title to compare it with. */
  const readTitle = () => {
    const assertWindow = consoleHwnd === undefined ? () => void assertOwned("window census") : assertConsole
    assertWindow()
    const caption = winOs.windowTitle(target.hwnd)
    const internal = comparedTitle || consoleHwnd === undefined ? undefined : readInternalTitle()
    assertWindow()
    if (internal !== undefined) {
      // Identify a window decoration without copying private title text into the job log.
      const prefixLength = internal && caption.endsWith(internal) ? caption.length - internal.length : "unknown"
      process.stderr.write(
        `Windows caption hwnd=${windowId} matches console title=${caption === internal} prefixLength=${prefixLength}\n`,
      )
      comparedTitle = true
    }
    // The probes restore the starting caption with OSC 2, so only plain title text can be returned.
    if (/[\x00-\x1f\x7f-\x9f]/u.test(caption)) throw new Error("Windows caption contains a control character")
    return caption
  }
  const consoleWindow =
    consoleHwnd === undefined
      ? undefined
      : {
          hwnd: target.hwnd,
          ownerPid: target.ownerPid,
          assertOwned: assertConsole,
          resized(size: { readonly width: number; readonly height: number }) {
            client = { width: size.width, height: size.height }
          },
        }

  return {
    capture,
    captureRaw,
    windowId,
    readTitle,
    consoleWindow,
    writesDuringSettle: false,
  }
}
