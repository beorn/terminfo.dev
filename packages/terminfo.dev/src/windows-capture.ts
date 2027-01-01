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
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import {
  MAC_SYNC_OUTPUT_MARKER_RGB,
  SYNC_OUTPUT_FLASH_DURATION_MS,
  SYNC_OUTPUT_FLASH_MAX_TRIES,
  isSyncOutputFlashTryCaught,
  notTestedResult,
  parserStateResult,
  windowsOpenedBetween,
  type MacSmoothScrollFrameSummary,
  type ObservationFrame,
  type TermProbeSource,
  type WindowsOsc8VisibleWindow,
} from "@terminfo/probe-defs"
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
import { runPowerShell } from "./windows-terminal-text.ts"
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
const HGDI_ERROR = 0xffffffffffffffffn
export const MAX_TOP_LEVEL_WINDOWS = 4096

const isSelectObjectFailure = (handleValue: bigint): boolean => handleValue === 0n || handleValue === HGDI_ERROR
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

export interface Win32FastWindowReader {
  /** Capture `hwnd`'s client area via PrintWindow(PW_CLIENTONLY | PW_RENDERFULLCONTENT) into one reused 32bpp BGRA buffer. */
  captureBgra(): Uint8Array
  /** Zero-fill the reused buffer and release GDI handles. */
  dispose(): void
}

export interface Win32VisibleWindow {
  readonly hwnd: bigint
  readonly ownerPid: number
  readonly className: string
  readonly width: number
  readonly height: number
}

export interface Win32CaptureOs {
  /**
   * Top-level windows owned by `appPid`, plus `consoleHwnd` when this run is bound to a console
   * window that Windows names as owned by another process, with current visibility, DPI, class
   * name, and rects.
   */
  enumerateOwnedWindows(appPid: number, consoleHwnd?: bigint): Win32CaptureWindow[]
  /** Optional desktop-wide census of visible non-iconic top-level windows (#34529 Piece 80 point 5). */
  enumerateVisibleWindows?(): Win32VisibleWindow[]
  windowTitle(hwnd: bigint): string
  /**
   * Capture `hwnd`'s client area via `PrintWindow(hwnd, hdcMem, PW_CLIENTONLY | PW_RENDERFULLCONTENT)`
   * and return raw top-down 32bpp BGRA bytes (`width * height * 4`). Throws loudly on any Win32 failure.
   */
  captureClientBgra(hwnd: bigint, width: number, height: number): Uint8Array
  /**
   * Optional reused-DIBSection fast PrintWindow reader for high-rate bursts (#34529 Piece 74 Part C).
   * Falls back to `captureClientBgra` in L1 test fixtures that omit it.
   */
  openFastWindowReader?(hwnd: bigint, width: number, height: number): Win32FastWindowReader
}

export interface Win32CaptureFfi {
  dlopen(
    path: string,
    symbols: Record<string, { args: readonly unknown[]; returns: unknown }>,
  ): { symbols: Record<string, (...args: never[]) => number | bigint> }
  FFIType: Record<string, unknown>
  ptr(data: Uint8Array): unknown
  toArrayBuffer?(pointer: number, byteOffset?: number, byteLength?: number): ArrayBuffer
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
  CreateDIBSection: Win32HandleFn
  SelectObject: Win32HandleFn
  DeleteObject: Win32NumFn
  GetDIBits: Win32NumFn
  GdiFlush: Win32NumFn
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
    // hdc, pbmi, usage, ppvBits (out void**), hSection, offset -> HBITMAP.
    CreateDIBSection: {
      args: [types.u64, types.ptr, types.u32, types.ptr, types.u64, types.u32],
      returns: types.u64,
    },
    SelectObject: { args: [types.u64, types.u64], returns: types.u64 },
    DeleteObject: { args: [types.u64], returns: types.i32 },
    // hdc, hbm, start, cLines, lpvBits, lpbmi, usage -> scanlines copied (int).
    GetDIBits: {
      args: [types.u64, types.u64, types.u32, types.u32, types.ptr, types.ptr, types.u32],
      returns: types.i32,
    },
    GdiFlush: { args: [], returns: types.i32 },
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

function resolveBunFfi(): Win32CaptureFfi {
  const mod =
    typeof process.getBuiltinModule === "function"
      ? (process.getBuiltinModule("bun:ffi") as Partial<Win32CaptureFfi> | undefined)
      : undefined
  if (!mod || typeof mod.dlopen !== "function" || typeof mod.ptr !== "function" || !mod.FFIType) {
    throw new Error("Windows capture: bun:ffi is not available in this runtime")
  }
  return mod as Win32CaptureFfi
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
export function loadWin32CaptureOs(ffiOverride?: Win32CaptureFfi): Win32CaptureOs {
  const ffi = ffiOverride ?? resolveBunFfi()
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

  const releaseGdiHandles = (handles: {
    readonly hdcScreen: bigint
    readonly hdcMem: bigint
    readonly hBitmap: bigint
    readonly oldObj: bigint
    readonly restoreOldObj: boolean
  }): string[] => {
    const errors: string[] = []
    if (handles.restoreOldObj && handles.oldObj !== 0n && handles.hdcMem !== 0n) {
      const restored = gdi32.SelectObject(handle(handles.hdcMem), handle(handles.oldObj))
      if (isSelectObjectFailure(restored)) {
        errors.push(`SelectObject(restore) failed (GetLastError ${String(kernel32.GetLastError())})`)
      }
    }
    if (handles.hBitmap !== 0n && gdi32.DeleteObject(handle(handles.hBitmap)) === 0) {
      errors.push(`DeleteObject failed (GetLastError ${String(kernel32.GetLastError())})`)
    }
    if (handles.hdcMem !== 0n && gdi32.DeleteDC(handle(handles.hdcMem)) === 0) {
      errors.push(`DeleteDC failed (GetLastError ${String(kernel32.GetLastError())})`)
    }
    if (handles.hdcScreen !== 0n && user32.ReleaseDC(handle(0n), handle(handles.hdcScreen)) === 0) {
      errors.push(`ReleaseDC failed (GetLastError ${String(kernel32.GetLastError())})`)
    }
    return errors
  }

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
      while (hwnd !== 0n && !seen.has(hwnd)) {
        if (seen.size >= MAX_TOP_LEVEL_WINDOWS) {
          throw new Error(
            `Windows capture: enumerateVisibleWindows reached MAX_TOP_LEVEL_WINDOWS (${MAX_TOP_LEVEL_WINDOWS}); window census is incomplete`,
          )
        }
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

    enumerateVisibleWindows(): Win32VisibleWindow[] {
      const results: Win32VisibleWindow[] = []
      const seen = new Set<bigint>()
      const pidBuf = new Uint8Array(4)
      const pidView = new DataView(pidBuf.buffer)
      const winBuf = new Uint8Array(16)
      const classBuf = new Uint8Array(512)

      let hwnd = user32.GetTopWindow(handle(0n))
      while (hwnd !== 0n && !seen.has(hwnd)) {
        if (seen.size >= MAX_TOP_LEVEL_WINDOWS) {
          throw new Error(
            `Windows capture: enumerateVisibleWindows reached MAX_TOP_LEVEL_WINDOWS (${MAX_TOP_LEVEL_WINDOWS}); window census is incomplete`,
          )
        }
        seen.add(hwnd)
        const visible = user32.IsWindowVisible(handle(hwnd)) !== 0
        const iconic = user32.IsIconic(handle(hwnd)) !== 0
        if (visible && !iconic) {
          pidView.setUint32(0, 0, true)
          user32.GetWindowThreadProcessId(handle(hwnd), ptr(pidBuf))
          const ownerPid = pidView.getUint32(0, true)
          const winOk = user32.GetWindowRect(handle(hwnd), ptr(winBuf)) !== 0
          const winRect = winOk ? readRect(winBuf) : { left: 0, top: 0, right: 0, bottom: 0 }
          const classChars = user32.GetClassNameW(handle(hwnd), ptr(classBuf), num(256))
          const className =
            classChars > 0 ? new TextDecoder("utf-16le").decode(classBuf.subarray(0, classChars * 2)) : ""
          results.push({
            hwnd,
            ownerPid,
            className,
            width: winRect.right - winRect.left,
            height: winRect.bottom - winRect.top,
          })
        }
        hwnd = user32.GetWindow(handle(hwnd), num(GW_HWNDNEXT))
      }
      if (hwnd !== 0n || seen.size === 0) {
        throw new Error(
          `Windows capture: enumerateVisibleWindows ${seen.size === 0 ? "found no window at all" : "came back to a window it had seen"}; window census is incomplete`,
        )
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
      let primaryError: Error | null = null
      let result: Uint8Array | null = null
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
        if (isSelectObjectFailure(oldObj)) {
          oldObj = 0n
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
        const restored = gdi32.SelectObject(handle(hdcMem), handle(oldObj))
        selected = false
        if (isSelectObjectFailure(restored)) {
          throw new Error(
            `Windows capture: SelectObject(restore) before GetDIBits failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }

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
        result = bgra
      } catch (error) {
        primaryError = error instanceof Error ? error : new Error(String(error))
      } finally {
        const cleanupErrors = releaseGdiHandles({
          hdcScreen,
          hdcMem,
          hBitmap,
          oldObj,
          restoreOldObj: selected,
        })
        if (cleanupErrors.length > 0) {
          const cleanupSummary = `GDI cleanup failed for ${formatHwnd(hwnd)}: ${cleanupErrors.join("; ")}`
          if (primaryError) {
            primaryError = new Error(`${primaryError.message}; ${cleanupSummary}`, { cause: primaryError })
          } else {
            primaryError = new Error(`Windows capture: ${cleanupSummary}`)
          }
        }
      }
      if (primaryError) throw primaryError
      return result!
    },

    openFastWindowReader(hwnd: bigint, width: number, height: number): Win32FastWindowReader {
      if (typeof ffi.toArrayBuffer !== "function") {
        return {
          captureBgra: () => this.captureClientBgra(hwnd, width, height),
          dispose: () => {},
        }
      }
      const bmi = encodeBitmapInfoHeader(width, height)
      const hdcScreen = user32.GetDC(handle(0n))
      if (hdcScreen === 0n) {
        throw new Error(
          `Windows fast capture: GetDC(0x0) returned null for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
        )
      }
      let hdcMem = 0n
      let hBitmap = 0n
      let oldObj = 0n
      let disposed = false
      let view: Uint8Array | null = null
      try {
        hdcMem = gdi32.CreateCompatibleDC(handle(hdcScreen))
        if (hdcMem === 0n) {
          throw new Error(
            `Windows fast capture: CreateCompatibleDC failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        const ppvBits = new BigUint64Array(1)
        const ppvBytes = new Uint8Array(ppvBits.buffer)
        hBitmap = gdi32.CreateDIBSection(
          handle(hdcMem),
          ptr(bmi),
          num(DIB_RGB_COLORS),
          ptr(ppvBytes),
          handle(0n),
          num(0),
        )
        const bitsAddr = ppvBits[0] ?? 0n
        if (hBitmap === 0n || bitsAddr === 0n) {
          throw new Error(
            `Windows fast capture: CreateDIBSection(${width}x${height}) failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        oldObj = gdi32.SelectObject(handle(hdcMem), handle(hBitmap))
        if (isSelectObjectFailure(oldObj)) {
          oldObj = 0n
          throw new Error(
            `Windows fast capture: SelectObject failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
          )
        }
        view = new Uint8Array(ffi.toArrayBuffer(Number(bitsAddr), 0, width * height * 4))
      } catch (error) {
        const primary = error instanceof Error ? error : new Error(String(error))
        const cleanupErrors = releaseGdiHandles({
          hdcScreen,
          hdcMem,
          hBitmap,
          oldObj,
          restoreOldObj: oldObj !== 0n,
        })
        if (cleanupErrors.length > 0) {
          throw new Error(
            `${primary.message}; GDI cleanup failed for ${formatHwnd(hwnd)}: ${cleanupErrors.join("; ")}`,
            { cause: primary },
          )
        }
        throw primary
      }
      return {
        captureBgra() {
          if (disposed || !view) throw new Error("Windows fast capture reader was already disposed")
          const printed = user32.PrintWindow(handle(hwnd), handle(hdcMem), num(PRINT_WINDOW_CLIENT_FULL))
          if (printed === 0) {
            throw new Error(
              `Windows fast capture: PrintWindow(${formatHwnd(hwnd)}, PW_CLIENTONLY|PW_RENDERFULLCONTENT) failed ` +
                `(GetLastError ${String(kernel32.GetLastError())}); no fallback capture route is permitted`,
            )
          }
          if (gdi32.GdiFlush() === 0) {
            throw new Error(
              `Windows fast capture: GdiFlush() failed for ${formatHwnd(hwnd)} (GetLastError ${String(kernel32.GetLastError())})`,
            )
          }
          return view
        },
        dispose() {
          if (disposed) return
          disposed = true
          if (view) {
            view.fill(0)
            view = null
          }
          const cleanupErrors = releaseGdiHandles({
            hdcScreen,
            hdcMem,
            hBitmap,
            oldObj,
            restoreOldObj: oldObj !== 0n,
          })
          oldObj = 0n
          hBitmap = 0n
          hdcMem = 0n
          if (cleanupErrors.length > 0) {
            throw new Error(
              `Windows fast capture: GDI cleanup failed for ${formatHwnd(hwnd)}: ${cleanupErrors.join("; ")}`,
            )
          }
        },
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
          listVisibleWindows() {
            if (!winOs.enumerateVisibleWindows) {
              throw new Error(
                "Windows capture: enumerateVisibleWindows is unavailable; refusing to fall back to owned windows alone",
              )
            }
            // A window closing under the walk cuts it short without an error, so only two equal walks count.
            const walk = () => winOs.enumerateVisibleWindows!()
            const names = (rows: readonly Win32VisibleWindow[]) =>
              rows
                .map((row) => String(row.hwnd))
                .sort()
                .join()
            let rows = walk()
            for (let tries = 1; ; tries += 1) {
              const again = walk()
              const same = names(again) === names(rows)
              rows = again
              if (same) break
              if (tries === 5) {
                throw new Error("Windows capture: the list of visible windows never read the same twice")
              }
            }
            if (!rows.some((row) => row.hwnd === target.hwnd)) {
              throw new Error("Windows capture: the list of visible windows lacks the run's own console")
            }
            return rows.map((row) => ({
              own: row.hwnd === target.hwnd,
              hwnd: formatHwnd(row.hwnd),
              ownerPid: row.ownerPid,
              className: row.className,
              width: row.width,
              height: row.height,
            }))
          },
          resized(size: { readonly width: number; readonly height: number }) {
            client = { width: size.width, height: size.height }
          },
        }

  const createSyncOutputStream =
    consoleWindow === undefined
      ? undefined
      : (streamOpts: {
          readonly captureDirectory: string
          readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
          readonly appLabel?: string
          readonly paceMs?: number
          readonly monotonicNow?: () => number
          readonly waitMs?: (ms: number) => Promise<void>
          readonly epochNow?: () => number
          readonly longHoldMs?: number
          readonly controlWindowMs?: number
          readonly releaseWindowMs?: number
          readonly clearSettleMs?: number
          readonly blankSettleMs?: number
          readonly flashDurationMs?: number
        }) =>
          createWindowsSyncOutputStreamDriver({
            ...streamOpts,
            onRetained,
            width: () => client.width,
            height: () => client.height,
            assertWindowOwned: async () => {
              await assertTerminalOwned?.()
              assertConsole()
            },
            openFastReader: (w, h) =>
              winOs.openFastWindowReader
                ? winOs.openFastWindowReader(target.hwnd, w, h)
                : {
                    captureBgra: () => winOs.captureClientBgra(target.hwnd, w, h),
                    dispose: () => {},
                  },
          })

  const runTaskbarTrial =
    (o?: {
      setProgress?: (p: number | null) => Promise<void>
      now?: () => number
      sleepMs?: (m: number) => Promise<void>
      pollMs?: number
    }) =>
    async (write: (s: string) => void, queryPos: () => Promise<unknown>) => {
      const [now, wait] = [o?.now ?? Date.now, () => (o?.sleepMs ?? sleep)(Math.max(1, o?.pollMs ?? 100))]
      const setProg = o?.setProgress ?? ((p: number | null) => setWindowsTaskbarProgress(target.hwnd, p))
      const raw: Uint8Array[] = []
      let [lost, cursorHidden]: [unknown, boolean] = [null, false]
      const own = () => {
        if (lost !== null) throw lost
        try {
          consoleWindow!.assertOwned()
        } catch (e) {
          throw (lost = e ?? new Error("ownership lost"))
        }
      }
      // Every look lists the windows too: one that came and went in between counts as new (@dev/43, 1573e8cb).
      // A list that isn't whole, or lacks our own window, never gets here: listVisibleWindows throws.
      let winBefore: readonly WindowsOsc8VisibleWindow[] | undefined
      const newWindows = new Set<string>()
      const windows = () => {
        const now = (own(), consoleWindow!.listVisibleWindows())
        for (const w of windowsOpenedBetween((winBefore ??= now), now).opened) newWindows.add(String(w.hwnd))
        return now
      }
      const shot = () => {
        const [t, extra] = windows().filter((w) => w.className === "Shell_TrayWnd")
        if (!t || extra) throw new Error(`Expected 1 Shell_TrayWnd, found ${t ? "several" : 0}`)
        const bgra = winOs.captureClientBgra(BigInt(t.hwnd), t.width, t.height)
        if (raw.push(bgra) > 1 && bgra.length !== raw[0]!.length) throw new Error("Taskbar size changed")
        return { w: t.width, h: t.height, at: now(), bgra }
      }
      const readOwn = () => {
        const t = (own(), winOs.windowTitle(target.hwnd))
        const b = (own(), winOs.captureClientBgra(target.hwnd, client.width, client.height))
        return (raw.push(b), own(), [t, createHash("sha256").update(b).digest("hex")] as const)
      }
      const poll = async (m: readonly number[], r: string, rest: boolean, waitMs = 3_000) => {
        const [t0, fs] = [now(), [] as Uint8Array[]]
        for (let ch = -1, chAt = 0, prev = ""; ; await wait()) {
          const f = shot()
          const [cur, n] = [maskSha(f.bgra, m), fs.push(f.bgra)]
          if (!rest && ch < 0 && cur !== r) [ch, chAt] = [n - 1, f.at - t0]
          const stop = rest
            ? n >= 2 && ((cur === r && prev === r) || now() - t0 >= 1_500)
            : (ch >= 0 && ((n - ch >= 2 && cur === prev) || n - ch >= 6)) || (ch < 0 && n >= 2 && now() - t0 >= waitMs)
          const out = rest && cur === r && prev !== r ? "unsettled" : cur
          if (stop) return [f.bgra, fs.slice(-2), out, ch < 0 ? null : chAt] as const
          prev = cur
        }
      }
      const primary: unknown[] = []
      try {
        const [atStart, r1] = [windows(), shot()]
        const [b1, b2] = [r1.bgra, (await wait(), shot().bgra)]
        const blankTaskbar = !b1.some((v, i) => (i & 3) !== 3 && v !== b1[i & 3])
        const steady = [...Array(r1.w * r1.h).keys()].filter((p) => eq(b1, b2, p * 4))
        const steadyD = maskSha(b1, steady)
        let ctrlErr: string | undefined
        const cycle = async (m: readonly number[], d: string) => {
          if ((own(), await setProg(50).catch((e) => (ctrlErr ??= errMsg(e)))) || ctrlErr) return null
          const [on, , , ms] = await poll(m, d, false)
          return { on, off: (own(), await setProg(null), (await poll(m, d, true))[1]), ms }
        }
        const c1 = await cycle(steady, steadyD)
        const c2 = c1 && (await cycle(steady, steadyD))
        const off = c2 ? [...c1!.off, ...c2.off] : []
        const inMask = (p: number) =>
          !eq(b1, c1!.on, p * 4) && eq(c1!.on, c2!.on, p * 4) && off.every((b) => eq(b1, b, p * 4))
        const mask = c2 ? steady.filter(inMask) : []
        let controlMs = c1?.ms ?? null
        const finish = (why: string | undefined, yes: boolean, extra?: Record<string, unknown>) => {
          const a = windows()
          if (mask.length && newWindows.size) why = "a new window opened"
          const state = { taskbarSize: [r1.w, r1.h], blankTaskbar, controlShowed: mask.length > 0 }
          Object.assign(state, { maskPixels: mask.length, controlMs, ...(ctrlErr && { controlError: ctrlErr }) }, extra)
          Object.assign(state, { windows: [atStart.length, a.length, newWindows.size] })
          const exp = "The taskbar button of the console shows the progress"
          const no =
            "The console's taskbar button doesn't change. Our own progress signal showed there in the same run."
          return why ? notTestedResult(`Open: ${why}`, state) : parserStateResult(yes, exp, state, yes ? `${exp}.` : no)
        }
        if (!mask.length) {
          const d = blankTaskbar ? "blank/uniform taskbar picture" : (ctrlErr ?? "non-blank taskbar picture")
          return finish(`taskbar test — the control didn't show (${d})`, false)
        }
        const [restD, ctrlD] = [maskSha(b1, mask), maskSha(c1!.on, mask)]
        controlMs = Math.max(c1!.ms ?? 0, c2!.ms ?? 0)
        const send = async (s: string) => (own(), write(s), (await queryPos()) !== null)
        const posHide = (own(), write("\x1b[?25l"), (cursorHidden = true), (await queryPos()) !== null)
        const [own0, pos7999] = [readOwn(), await send("\x1b]9;7999;1;50\x07")]
        const [, , unkD, unkMs] = await poll(mask, restD, false, 3_000)
        const [Y, R] = ["like the control, back at rest", "at rest"]
        const runEnd = async (end: string) => {
          const p1 = await send(`\x1b]9;4;1;50${end}`)
          const [, , d, ch] = await poll(mask, restD, false, Math.max(3_000, 3 * controlMs!))
          const [ownA, p2] = [readOwn(), await send(`\x1b]9;4;0${end}`)]
          const [, , clr] = await poll(mask, restD, true)
          let s = d === restD ? "changed transiently" : "different"
          if (ch === null && d === restD && clr === restD) s = R
          else if (d === ctrlD) s = clr === restD ? Y : "like the control, did not clear"
          return { pos: p1 && p2, d, s, ownA }
        }
        const [bel, st] = [await runEnd("\x07"), await runEnd("\x1b\\")]
        const c3 = (own(), write("\x1b[?25h"), (cursorHidden = false), await cycle(mask, restD))
        const endD = c3 ? maskSha(c3.on, mask) : null
        const closingOk = Boolean(c3 && endD === ctrlD && c3.off.every((b) => maskSha(b, mask) === restD))
        const [ownT, ownP] = [0, 1].map((i) => bel.ownA[i] === own0[i] && st.ownA[i] === own0[i])
        const [unkOk, b, s, yes] = [unkMs === null && unkD === restD, bel.s, st.s, bel.s === Y && st.s === Y]
        let why: string | undefined
        if (!closingOk) why = "the closing control didn't match the starting control"
        else if (!unkOk) why = "made-up OSC 9;7999 changed the taskbar mask"
        else if (!(posHide && pos7999 && bel.pos && st.pos)) why = "a cursor position question went unanswered"
        else if (b === R && s === R) why = ownT && ownP ? undefined : "our own console window changed"
        else if ((b === Y && s === R) || (b === R && s === Y)) why = "one ending changed, the other left at rest"
        else if (b === "different" || s === "different") why = "another picture appeared in the taskbar mask"
        else if (b.includes("clear") || s.includes("clear")) why = "OSC 9;4;0 did not return to rest"
        else if (!yes) why = "mask changed transiently"
        const endNote = closingOk ? "same pixels and colors, back at rest" : "missing or changed"
        return finish(why, yes, {
          taskbarNotes: [unkOk ? R : "changed", b, s, endNote],
          ownWindow: { title: ownT ? "unchanged" : "changed", picture: ownP ? "unchanged" : "changed" },
          positionAnswered: [posHide, pos7999, bel.pos, st.pos],
          digests: [restD, ctrlD, unkD, bel.d, st.d, endD, own0[1], bel.ownA[1], st.ownA[1]],
        })
      } catch (e) {
        primary.push(e)
      } finally {
        raw.forEach((b) => b.fill(0))
        const lostMsg = "clean-up incomplete: our window was no longer ours"
        const errs: [string, unknown][] = lost === null ? [] : [[lostMsg, lost]]
        const run = async (label: string, fn: () => unknown) => {
          if (lost !== null) return
          let step = lostMsg
          try {
            await ((own(), (step = label)), fn())
          } catch (e) {
            errs.push([step, e])
          }
        }
        await run("OSC 9;4;0 reset failed", () => write("\x1b]9;4;0\x07"))
        await run("ITaskbarList3 off reset failed", () => setProg(null))
        if (cursorHidden) await run("cursor restore failed", () => ((cursorHidden = false), write("\x1b[?25h")))
        if (errs.length) {
          const msg = [...primary.map(errMsg), ...errs.map(([l, e]) => `${l}: ${errMsg(e)}`)].join("; ")
          const err = new AggregateError([...primary, ...errs.map(([, e]) => e)], msg)
          throw ((err.name = "MutationRestoreRefused"), err)
        }
      }
      throw primary[0]
    }

  return {
    capture,
    captureRaw,
    windowId,
    readTitle,
    consoleWindow,
    createSyncOutputStream,
    createTaskbarProgress: consoleWindow ? runTaskbarTrial : undefined,
    writesDuringSettle: false,
  }
}

export async function setWindowsTaskbarProgress(hwnd: bigint, pct: number | null, run = runPowerShell) {
  if (hwnd <= 0n || (pct !== null && (!Number.isSafeInteger(pct) || pct < 0 || pct > 100)))
    throw new Error("Invalid ITaskbarList3 arguments")
  const r = run(
    `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\nusing System;using System.Runtime.InteropServices;\n[ComImport,Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface ITbl3{[PreserveSig]int HrInit();[PreserveSig]int AddTab(IntPtr h);[PreserveSig]int DeleteTab(IntPtr h);[PreserveSig]int ActivateTab(IntPtr h);[PreserveSig]int SetActiveAlt(IntPtr h);[PreserveSig]int MarkFullscreenWindow(IntPtr h,[MarshalAs(UnmanagedType.Bool)]bool f);[PreserveSig]int SetProgressValue(IntPtr h,ulong c,ulong t);[PreserveSig]int SetProgressState(IntPtr h,int s);}\n[ComImport,Guid("56fdf344-fd6d-11d0-958a-006097c9a090"),ClassInterface(ClassInterfaceType.None)]public class Tbl3{}\npublic static class WinTbl{public static int Set(long h,int p){var t=(ITbl3)new Tbl3();try{int r=t.HrInit();return r<0?r:p<0?t.SetProgressState(new IntPtr(h),0):t.SetProgressValue(new IntPtr(h),(ulong)p,100UL);}finally{Marshal.ReleaseComObject(t);}}}\n'@\n[Console]::Write([WinTbl]::Set([int64]${hwnd},${pct ?? -1}))`,
    15_000,
  )
  const s = !r.error && !r.timedOut && r.status === 0 ? r.stdout.trim() : ""
  const hr = /^-?\d+$/.test(s) ? Number(s) : Number.NaN
  const ok = Number.isSafeInteger(hr)
  if (!ok || hr < 0)
    throw new Error(`ITaskbarList3 failed (${ok ? `0x${(hr >>> 0).toString(16)}` : `status ${r.status}`})`)
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const eq = (a: Uint8Array, b: Uint8Array, o: number) => a[o] === b[o] && a[o + 1] === b[o + 1] && a[o + 2] === b[o + 2]
const maskSha = (bgra: Uint8Array, mask: readonly number[]) => {
  const b = new Uint8Array(mask.length * 3)
  mask.forEach((p, i) => b.set(bgra.subarray(p * 4, p * 4 + 3), i * 3))
  return [createHash("sha256").update(b).digest("hex"), b.fill(0)][0] as string
}

const SYNC_MARKER_TOLERANCE = 12
const SYNC_MARKER_MIN_PIXELS = 16
const RETAINED_SYNC_SLOTS = new Set(["sync-blank", "sync-control", "sync-held", "sync-released"])

function roundTwoMs(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Scan raw 32bpp top-down BGRA bytes in-place for the synchronized-output marker color `[255, 0, 255]`.
 * Zero heap allocation so fast bursts stay well inside the 20 ms per-frame budget (#34529 Piece 74 Part C).
 */
export function scanBgraMarker(
  bgra: Uint8Array,
  width: number,
  height: number,
  targetRgb: readonly [number, number, number] = MAC_SYNC_OUTPUT_MARKER_RGB,
  tolerance = SYNC_MARKER_TOLERANCE,
): { readonly markerPixels: number; readonly markerY: number | null } {
  const [tr, tg, tb] = targetRgb
  let pixels = 0
  let sumY = 0
  for (let y = 0; y < height; y++) {
    const rowBase = y * width * 4
    for (let x = 0; x < width; x++) {
      const o = rowBase + x * 4
      const b = bgra[o]!
      const g = bgra[o + 1]!
      const r = bgra[o + 2]!
      if (Math.abs(r - tr) <= tolerance && Math.abs(g - tg) <= tolerance && Math.abs(b - tb) <= tolerance) {
        pixels++
        sumY += y
      }
    }
  }
  return {
    markerPixels: pixels,
    markerY: pixels > 0 ? roundTwoMs(sumY / pixels) : null,
  }
}

class SyncOwnershipLostError extends Error {
  readonly step: string
  constructor(step: string, message: string) {
    super(message)
    this.name = "SyncOwnershipLostError"
    this.step = step
  }
}

export interface WindowsSyncOutputStreamDriverOptions {
  readonly captureDirectory: string
  readonly onRetained: Parameters<typeof finishCapture>[0]["onRetained"]
  readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
  readonly width: () => number
  readonly height: () => number
  readonly assertWindowOwned: (step: string) => void | Promise<void>
  readonly openFastReader: (width: number, height: number) => Win32FastWindowReader
  readonly appLabel?: string
  readonly paceMs?: number
  readonly monotonicNow?: () => number
  readonly waitMs?: (ms: number) => Promise<void>
  readonly epochNow?: () => number
  readonly longHoldMs?: number
  readonly controlWindowMs?: number
  readonly releaseWindowMs?: number
  readonly clearSettleMs?: number
  readonly blankSettleMs?: number
  readonly flashDurationMs?: number
  readonly flashMaxTries?: number
  /** Test-only hook observing the retained slot buffers so Condition 4 zero-fill can be asserted directly. */
  readonly onSlotBufferAllocated?: (slot: string, buf: Uint8Array) => void
}

/**
 * Fast Windows PrintWindow reader for `modes.synchronized-output` (mode 2026) on classic conhost
 * (#34529 Piece 74 Part C):
 * - Condition 1: requires a 50 ms self-check flash before and after the series.
 * - Condition 2: records `tBeforeMs` before PrintWindow and `tAfterMs` after; marker ("was already there")
 *   uses `tAfterMs`, blank ("wasn't there yet") uses `tBeforeMs`.
 * - Condition 3: Piece 67 rules unchanged, PrintWindow only (no WGC, no single-picture fallback).
 * - Condition 4: checks owned window before and after every round (and flashes/long hold); on any failure,
 *   immediately zero-fills and drops every pixel buffer in memory and retains nothing.
 */
export function createWindowsSyncOutputStreamDriver(
  options: WindowsSyncOutputStreamDriverOptions,
): NonNullable<TermProbeSource["windowsSyncOutputStream"]> {
  const pendingPngs = new Map<string, Buffer>()
  const monotonicNow = options.monotonicNow ?? (() => performance.now())
  const waitMs = options.waitMs ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const epochNow = options.epochNow ?? (() => Date.now())
  const paceMs = options.paceMs ?? 10

  const zeroAndClearPendingPngs = () => {
    for (const png of pendingPngs.values()) png.fill(0)
    pendingPngs.clear()
  }

  return {
    appLabel: options.appLabel ?? "Windows Console",
    reader: "win32-printwindow-sync-output",
    requireFlashChecks: true,
    noQueryInsideHold: true,
    flashDurationMs: options.flashDurationMs ?? SYNC_OUTPUT_FLASH_DURATION_MS,
    flashMaxTries: options.flashMaxTries ?? SYNC_OUTPUT_FLASH_MAX_TRIES,
    readGrid: options.readGrid,
    waitMs,
    epochNow,
    ...(options.longHoldMs !== undefined && { longHoldMs: options.longHoldMs }),
    ...(options.controlWindowMs !== undefined && { controlWindowMs: options.controlWindowMs }),
    ...(options.releaseWindowMs !== undefined && { releaseWindowMs: options.releaseWindowMs }),
    ...(options.clearSettleMs !== undefined && { clearSettleMs: options.clearSettleMs }),
    ...(options.blankSettleMs !== undefined && { blankSettleMs: options.blankSettleMs }),

    commitFrames: async (frames: readonly ObservationFrame[]) => {
      try {
        mkdirSync(options.captureDirectory, { recursive: true, mode: 0o700 })
        for (const frame of frames) {
          const png = pendingPngs.get(frame.ref)
          if (!png) {
            throw new Error(`windowsSyncOutputStream: missing retained PNG buffer for ${frame.ref} (${frame.label})`)
          }
          const hex = frame.ref.replace(/^sha256:/, "")
          const path = join(options.captureDirectory, `${hex}.png`)
          writeFileSync(path, png)
          options.onRetained({
            path,
            sha256: hex,
          })
        }
      } finally {
        zeroAndClearPendingPngs()
      }
    },

    run: async (execute) => {
      zeroAndClearPendingPngs()
      const ownershipChecks: { readonly step: string; readonly ok: boolean }[] = []
      const retainedRaw = new Map<
        string,
        {
          readonly bgra: Uint8Array
          readonly sha256: string
          readonly tMs: number
          readonly capturedAt: number
        }
      >()
      const frames: MacSmoothScrollFrameSummary[] = []
      let currentPhase = "idle"
      let probeFirstMarkerTMs: number | null = null
      let stopped = false
      let refusal: string | null = null
      let loopError: unknown = null
      let reader: Win32FastWindowReader | null = null

      const purgeAllBuffers = () => {
        for (const slot of retainedRaw.values()) slot.bgra.fill(0)
        retainedRaw.clear()
        zeroAndClearPendingPngs()
        frames.length = 0
        probeFirstMarkerTMs = null
      }

      const emptyTiming = {
        blankStartMs: 0,
        blankEndMs: 0,
        probeSentMs: 0,
        probePosAnswered: false,
        probeEndMs: 0,
        probeClearSentMs: 0,
        probeClearPosAnswered: false,
        probeClearEndMs: 0,
        rounds: [],
      }

      const checkOwnership = async (step: string) => {
        try {
          await options.assertWindowOwned(step)
          ownershipChecks.push({ step, ok: true })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ownershipChecks.push({ step, ok: false })
          stopped = true
          refusal = `window ownership failed (${step}): ${message}`
          purgeAllBuffers()
          throw new SyncOwnershipLostError(step, refusal)
        }
      }

      try {
        await checkOwnership("before series")
        const w = options.width()
        const h = options.height()
        reader = options.openFastReader(w, h)
        const startedAtEpochMs = epochNow()
        const startMonoMs = monotonicNow()
        let frameIndex = 0

        const captureOne = () => {
          if (stopped || !reader) return
          const tBeforeMs = roundTwoMs(monotonicNow() - startMonoMs)
          const bgra = reader.captureBgra()
          const tAfterMs = roundTwoMs(monotonicNow() - startMonoMs)
          if (stopped) return
          const { markerPixels, markerY } = scanBgraMarker(bgra, w, h, MAC_SYNC_OUTPUT_MARKER_RGB)
          const sha256 = createHash("sha256").update(bgra).digest("hex")
          const isMarker = markerPixels >= SYNC_MARKER_MIN_PIXELS && markerY !== null
          const isBlank = markerPixels === 0 && markerY === null
          // Condition 2: time AFTER call for "was already there" (marker), BEFORE call for "wasn't there yet" (blank).
          const tMs = isBlank ? tBeforeMs : tAfterMs
          const frame: MacSmoothScrollFrameSummary = {
            index: frameIndex++,
            status: "complete",
            tMs,
            tBeforeMs,
            tAfterMs,
            displayMs: tBeforeMs,
            receivedMs: tAfterMs,
            sha256,
            markerY: isBlank ? null : markerY,
            markerPixels,
          }
          frames.push(frame)
          if (currentPhase === "sync-probe" && isMarker && probeFirstMarkerTMs === null) {
            probeFirstMarkerTMs = tMs
          }
          if (RETAINED_SYNC_SLOTS.has(currentPhase)) {
            const prev = retainedRaw.get(currentPhase)
            let copy: Uint8Array
            if (prev && prev.bgra.byteLength === bgra.byteLength) {
              copy = prev.bgra
            } else {
              if (prev) prev.bgra.fill(0)
              copy = new Uint8Array(bgra.byteLength)
              options.onSlotBufferAllocated?.(currentPhase, copy)
            }
            copy.set(bgra)
            retainedRaw.set(currentPhase, {
              bgra: copy,
              sha256,
              tMs,
              capturedAt: startedAtEpochMs + Math.round(tAfterMs),
            })
          }
        }

        const loopPromise = (async () => {
          while (!stopped) {
            const iterStart = monotonicNow()
            try {
              captureOne()
            } catch (error) {
              loopError = error
              stopped = true
              purgeAllBuffers()
              return
            }
            if (stopped) return
            const elapsed = monotonicNow() - iterStart
            const sleepDuration = Math.max(1, Math.ceil(paceMs - elapsed))
            await waitMs(sleepDuration)
          }
        })()

        let timing: Awaited<ReturnType<typeof execute>>
        try {
          timing = await execute({
            startedAtEpochMs,
            mark(phase) {
              currentPhase = phase
            },
            queryMarkerTMs: async () => probeFirstMarkerTMs,
            checkOwnership,
            checkFlashCaught: async (flash) => isSyncOutputFlashTryCaught(frames, flash),
          })
        } finally {
          stopped = true
          await loopPromise
        }

        if (loopError !== null) {
          const message = loopError instanceof Error ? loopError.message : String(loopError)
          purgeAllBuffers()
          return {
            permission: true,
            promptDetected: false,
            streamStopped: true,
            errorCode: null,
            refusal: message,
            reader: "win32-printwindow-sync-output",
            requireFlashChecks: true,
            ownershipChecks,
            startedAtEpochMs,
            ...timing,
            frames: [],
            blankPicture: null,
            controlPicture: null,
            heldPicture: null,
            releasedPicture: null,
          }
        }

        // Final ownership check BEFORE encoding or keeping any picture in memory.
        await checkOwnership("after series")

        const encodeSlot = (slotName: string) => {
          const entry = retainedRaw.get(slotName)
          if (!entry) return null
          const rgba = bgraToRgba(entry.bgra, w, h)
          const png = encodeRgbaPng({ width: w, height: h, rgba })
          const ref = `sha256:${createHash("sha256").update(png).digest("hex")}`
          pendingPngs.set(ref, png)
          // Zero raw BGRA + intermediate RGBA immediately after encoding.
          entry.bgra.fill(0)
          rgba.fill(0)
          retainedRaw.delete(slotName)
          return {
            ref,
            pixelsSha256: entry.sha256,
            tMs: entry.tMs,
            capturedAt: entry.capturedAt,
          }
        }

        const blankPicture = encodeSlot("sync-blank")
        const controlPicture = encodeSlot("sync-control")
        const heldPicture = encodeSlot("sync-held")
        const releasedPicture = encodeSlot("sync-released")

        return {
          permission: true,
          promptDetected: false,
          streamStopped: false,
          errorCode: null,
          refusal: null,
          reader: "win32-printwindow-sync-output",
          requireFlashChecks: true,
          ownershipChecks,
          startedAtEpochMs,
          ...timing,
          frames,
          blankPicture,
          controlPicture,
          heldPicture,
          releasedPicture,
        }
      } catch (error) {
        purgeAllBuffers()
        const message =
          refusal ?? (error instanceof Error ? error.message : String(error))
        return {
          permission: true,
          promptDetected: false,
          streamStopped: true,
          errorCode: null,
          refusal: message,
          reader: "win32-printwindow-sync-output",
          requireFlashChecks: true,
          ownershipChecks,
          ...emptyTiming,
          frames: [],
          blankPicture: null,
          controlPicture: null,
          heldPicture: null,
          releasedPicture: null,
        }
      } finally {
        stopped = true
        for (const slot of retainedRaw.values()) slot.bgra.fill(0)
        retainedRaw.clear()
        if (reader) {
          try {
            reader.dispose()
          } catch (disposeError) {
            purgeAllBuffers()
            const disposeMsg = disposeError instanceof Error ? disposeError.message : String(disposeError)
            const prior =
              refusal ?? (loopError !== null ? (loopError instanceof Error ? loopError.message : String(loopError)) : null)
            if (prior) {
              throw new Error(`${prior}; ${disposeMsg}`, { cause: disposeError })
            }
            throw disposeError
          }
        }
      }
    },
  }
}
