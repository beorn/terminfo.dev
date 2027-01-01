/**
 * Hosted Windows input is bound to a Windows Terminal control or the run's classic console window.
 * The console never takes the focus from another program. It rechecks its capture binding and the window under the
 * pointer. The focus tests lend the focus to a second window of this process and take it back from there only.
 * Losing that target ends the run even if the same window comes back later.
 *
 * What a post must prove first (@cto 30723 round-2 corrections 1 and 4, /hh/var/@cto/do-20261114T1623/30723-hosted-input-r2-go.md):
 *
 * - The target is bound once, at creation, from UI Automation: exactly one `TermControl` under the
 *   run's proven WindowsTerminal.exe pid, the top-level window its own ancestry reaches, and that
 *   window's HWND. A TermControl is a XAML island element and may report no native handle; then the
 *   binding is by UIA ancestry alone and says so. With a handle, its root must be that same window.
 * - Before every post: the TermControl still holds keyboard focus (a tab, the search box or any other
 *   control of the same process would otherwise take the input), the foreground window is the bound
 *   one and belongs to the run's pid, GetGUIThreadInfo's hwndFocus belongs to the run's pid, the
 *   control lies inside the window's client area, and for a pointer post the pointer lies inside the
 *   control. A mismatch refuses by name before SendInput.
 * - SendInput's return is insertion into the input stream, never delivery: a short or zero insert is
 *   `WindowsInputNotInserted`, harness evidence that the unified runner records as an ungraded
 *   collector-error, never a terminal negative. Delivery is proven only by a byte on the run's TTY.
 * - Every key press is released in the same SendInput call, and a press whose release was not
 *   inserted is released again before the refusal (also when SendInput itself throws).
 * - Integrity: a terminal above the collector's integrity level would take insertion and drop
 *   delivery (UIPI, which SendInput does not report), so creation refuses it by name.
 *
 * Coordinates: the OS layer declares per-monitor-v2 DPI awareness before any read, so every rect here
 * is in physical pixels. The UIA child process keeps its own awareness, so its window rect is compared
 * with GetWindowRect's: a different size means UIA coordinates are scaled, and pointer posts refuse.
 *
 * Out of scope here (plan section 4): no first-existing-process fallback, no SendInput after a failed
 * focus, no second focus ladder, no app-level IPC substitute, no ad-hoc download.
 */
import { setTimeout as sleep } from "node:timers/promises"
import {
  createInjectedInput,
  provePointer,
  proveDrag,
  proveMove,
  type PointerTerminal,
  type PointerGrid,
  type InputButton,
  type InputMechanism,
  type OwnedFrame,
} from "./input-fixture.ts"
import { isRestoreRefused, POINTER_NOT_QUALIFIED, type InputFixture } from "@terminfo/probe-defs"
import { windowSteps } from "./darwin-input.ts"
import type { ConsolePosition } from "./windows-console-ffi.ts"
import { classifyPowerShellReply, runPowerShell, type PowerShellReply } from "./windows-terminal-text.ts"

export type Win32InputEvent =
  | {
      readonly kind: "mouse"
      readonly dx: number
      readonly dy: number
      readonly mouseData: number
      readonly flags: number
    }
  | { readonly kind: "key"; readonly vk: number; readonly scan: number; readonly flags: number }

/** The OS reads and the one write the mechanism makes; production is windows-user32.ts, tests a fake. */
export interface Win32InputOs {
  currentThreadId(): number
  lastError(): number
  /** The input desktop's name and the collector thread's desktop name; null where unreadable. */
  desktops(): { input: string | null; thread: string | null }
  integrityLevel(pid: number): number | null
  foreground(): { hwnd: bigint; pid: number; tid: number }
  windowAt(point: { x: number; y: number }): bigint
  focusedWindow(tid: number): { hwnd: bigint; pid: number } | null
  rootOf(hwnd: bigint): bigint
  setForeground(hwnd: bigint): boolean
  attachThreadInput(from: number, to: number, attach: boolean): boolean
  windowFrame(hwnd: bigint): OwnedFrame | null
  clientFrame(hwnd: bigint): OwnedFrame | null
  cursor(): { x: number; y: number } | null
  virtualScreen(): OwnedFrame
  keyScan(char: string): { vk: number; shiftState: number } | null
  scanCode(vk: number): number
  sendInput(events: readonly Win32InputEvent[]): number
  /** Send one WM_VSCROLL: the command in the low word of `wParam`, a line for the thumb in the high word. */
  scrollConsole?(hwnd: bigint, wParam: number): void
  /** Ask for a new outer size, in pixels. It doesn't wait, so the size is read back afterwards. */
  resizeWindow?(hwnd: bigint, width: number, height: number): void
  /** A small window of this process's own, for the moment the console must not have the focus. Hidden at first. */
  openWindow?(): { readonly hwnd: bigint; show(): void; hide(): void }
  /** Windows' "Animation effects" switch. The classic console blinks text only if it was on when its window opened. */
  animationEffects?(): boolean
  /** How long the cursor stays on or off, in milliseconds. 0xffffffff if it doesn't blink. */
  caretBlinkMs?(): number
}

/** One UIA reading of the run's TermControl. */
export type TermControlReading =
  | {
      readonly status: "read"
      /** The top-level window the control's own ancestry reaches. */
      readonly topLevel: bigint
      /** The control's NativeWindowHandle; 0n when the element has none. */
      readonly control: bigint
      readonly frame: OwnedFrame
      /** The top-level window's UIA rect, compared with GetWindowRect for scaling. */
      readonly window: OwnedFrame
      readonly focused: boolean
    }
  | { readonly status: "refused"; readonly reason: string }

/** A refusal before anything was inserted: the target, focus, geometry or binding is not proved. */
export class WindowsInputRefused extends Error {
  override name = "WindowsInputRefused"
}

/** SendInput inserted fewer events than requested. Harness evidence, never a terminal negative. */
export class WindowsInputNotInserted extends Error {
  override name = "WindowsInputNotInserted"
}

const MOUSEEVENTF_MOVE = 0x0001
const MOUSEEVENTF_LEFTDOWN = 0x0002
const MOUSEEVENTF_LEFTUP = 0x0004
const MOUSEEVENTF_WHEEL = 0x0800
const MOUSEEVENTF_VIRTUALDESK = 0x4000
const MOUSEEVENTF_ABSOLUTE = 0x8000
const WHEEL_DELTA = 120
const KEYEVENTF_EXTENDEDKEY = 0x0001
const KEYEVENTF_KEYUP = 0x0002

const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_LWIN = 0x5b

/** Integrity RIDs, for the refusal text. */
const INTEGRITY_NAMES: Readonly<Record<number, string>> = {
  0x1000: "low",
  0x2000: "medium",
  0x2100: "medium-plus",
  0x3000: "high",
  0x4000: "system",
}

/** X keysym names the probes send, as Windows virtual keys; `extended` sets KEYEVENTF_EXTENDEDKEY. */
const NAMED_KEYS: Readonly<Record<string, { vk: number; extended: boolean }>> = {
  Return: { vk: 0x0d, extended: false },
  Tab: { vk: 0x09, extended: false },
  space: { vk: 0x20, extended: false },
  Space: { vk: 0x20, extended: false },
  Escape: { vk: 0x1b, extended: false },
  BackSpace: { vk: 0x08, extended: false },
  Delete: { vk: 0x2e, extended: true },
  Insert: { vk: 0x2d, extended: true },
  Up: { vk: 0x26, extended: true },
  Down: { vk: 0x28, extended: true },
  Left: { vk: 0x25, extended: true },
  Right: { vk: 0x27, extended: true },
  Home: { vk: 0x24, extended: true },
  End: { vk: 0x23, extended: true },
  Prior: { vk: 0x21, extended: true },
  Page_Up: { vk: 0x21, extended: true },
  Next: { vk: 0x22, extended: true },
  Page_Down: { vk: 0x22, extended: true },
  KP_Add: { vk: 0x6b, extended: false },
  KP_Subtract: { vk: 0x6d, extended: false },
  KP_Multiply: { vk: 0x6a, extended: false },
  KP_Divide: { vk: 0x6f, extended: true },
  KP_Enter: { vk: 0x0d, extended: true },
}

/** X keysym names for printable characters; the character then goes through the layout's VkKeyScan. */
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  bracketleft: "[",
  bracketright: "]",
  braceleft: "{",
  braceright: "}",
  minus: "-",
  equal: "=",
  plus: "+",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  apostrophe: "'",
  grave: "`",
}

const MODIFIERS: Readonly<Record<string, { vk: number; extended: boolean; shiftBit: number }>> = {
  shift: { vk: VK_SHIFT, extended: false, shiftBit: 1 },
  ctrl: { vk: VK_CONTROL, extended: false, shiftBit: 2 },
  control: { vk: VK_CONTROL, extended: false, shiftBit: 2 },
  alt: { vk: VK_MENU, extended: false, shiftBit: 4 },
  meta: { vk: VK_MENU, extended: false, shiftBit: 4 },
  super: { vk: VK_LWIN, extended: true, shiftBit: 0 },
  cmd: { vk: VK_LWIN, extended: true, shiftBit: 0 },
}

/**
 * The SendInput records for one keysym: modifier presses, the key press and release, then the
 * modifier releases in reverse, so every press has its release in the same call. A character goes
 * through the layout's own VkKeyScan, and any shift state the layout needs joins the named modifiers.
 */
export function keyEvents(keys: string, os: Pick<Win32InputOs, "keyScan" | "scanCode">): Win32InputEvent[] {
  // "+" alone, or last after a modifier ("ctrl++"), is the plus character itself.
  const plus = keys === "+" || keys.endsWith("++")
  const parts = plus ? (keys === "+" ? [] : keys.slice(0, -2).split("+")) : keys.split("+")
  const name = plus ? "+" : (parts.pop() ?? "")
  if (name.length === 0) throw new WindowsInputRefused(`Windows key ${JSON.stringify(keys)}: no key named`)
  const modifiers: { vk: number; extended: boolean }[] = []
  const add = (modifier: { vk: number; extended: boolean }) => {
    if (!modifiers.some((held) => held.vk === modifier.vk)) modifiers.push(modifier)
  }
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (!modifier) throw new WindowsInputRefused(`Windows key ${JSON.stringify(keys)}: unknown modifier ${part}`)
    add(modifier)
  }
  let key: { vk: number; extended: boolean }
  const named = NAMED_KEYS[name]
  if (named) {
    key = named
  } else if (name.startsWith("code:")) {
    throw new WindowsInputRefused(
      `Windows key ${JSON.stringify(keys)}: code: names a macOS virtual keycode, which has no Windows meaning`,
    )
  } else {
    const character = NAMED_CHARACTERS[name] ?? name
    if ([...character].length !== 1) {
      throw new WindowsInputRefused(
        `Windows key ${JSON.stringify(keys)}: expected one printable character, a named key, or modifier+ prefixes`,
      )
    }
    const scan = os.keyScan(character)
    if (!scan) {
      throw new WindowsInputRefused(
        `Windows key ${JSON.stringify(keys)}: no key on this keyboard layout types ${character}`,
      )
    }
    for (const modifier of Object.values(MODIFIERS)) {
      if (modifier.shiftBit !== 0 && (scan.shiftState & modifier.shiftBit) !== 0) add(modifier)
    }
    key = { vk: scan.vk, extended: false }
  }
  const record = (entry: { vk: number; extended: boolean }, up: boolean): Win32InputEvent => ({
    kind: "key",
    vk: entry.vk,
    scan: os.scanCode(entry.vk),
    flags: (entry.extended ? KEYEVENTF_EXTENDEDKEY : 0) | (up ? KEYEVENTF_KEYUP : 0),
  })
  return [
    ...modifiers.map((modifier) => record(modifier, false)),
    record(key, false),
    record(key, true),
    ...[...modifiers].reverse().map((modifier) => record(modifier, true)),
  ]
}

/**
 * What Windows Terminal does itself as delivered, by measured version, from that version's defaults.json and
 * userDefaults.json, the settings it writes on its first start: tabs, windows, panes, scrolling, menus, clipboard and
 * font size. Keys this module has no name for (F4, F11, Menu) can't be sent anyway. 1.25.261109001 is what the program
 * of release 1.25.3131.0 calls itself.
 */
export const WINDOWS_TERMINAL_KEYS: Readonly<Record<string, readonly string[]>> = {
  "1.25.261109001": [
    ..."acdfkmnptvw123456789".split("").map((key) => `ctrl+shift+${key}`),
    ...["space", "comma", "period", "Tab", "Down", "Up", "Next", "Prior", "Home", "End"].map(
      (key) => `ctrl+shift+${key}`,
    ),
    ...["comma", "Tab", "Insert", "equal", "minus", "KP_Add", "KP_Subtract", "0"].map((key) => `ctrl+${key}`),
    ...["comma", "Left", ..."123456789"].map((key) => `ctrl+alt+${key}`),
    ...["Return", "space", "Down", "Left", "Right", "Up"].map((key) => `alt+${key}`),
    ...["minus", "equal", "Down", "Left", "Right", "Up"].map((key) => `alt+shift+${key}`),
    "shift+Insert",
    // From userDefaults.json: copy, paste and duplicate pane.
    "ctrl+c",
    "ctrl+v",
    "alt+shift+d",
  ],
}

/**
 * Windows Terminal's keys never reach the program in it, and some open a shell in the same window: Ctrl+Shift+D did in
 * run 52871415766, and the keys after it were typed there. So they are refused before anything is sent. A version
 * without a list loses every key with Alt or with Ctrl and Shift.
 */
function windowsTerminalKeeps(version: string | undefined, os: Pick<Win32InputOs, "keyScan" | "scanCode">) {
  const pressed = (keys: string) =>
    new Set(keyEvents(keys, os).flatMap((event) => (event.kind === "key" ? [event.vk] : [])))
  const named = (vks: Set<number>) => [...vks].sort((a, b) => a - b).join()
  const listed = version !== undefined && Object.hasOwn(WINDOWS_TERMINAL_KEYS, version)
  const own = listed ? new Set(WINDOWS_TERMINAL_KEYS[version]!.map((keys) => named(pressed(keys)))) : undefined
  return (keys: string) => {
    const vks = pressed(keys)
    return own ? own.has(named(vks)) : vks.has(VK_MENU) || (vks.has(VK_CONTROL) && vks.has(VK_SHIFT))
  }
}

/**
 * The releases still owed after `inserted` of `events` went in: each press inserted whose release was
 * not. `inserted` null means SendInput threw and the count is unknown, so every press is released.
 */
export function owedReleases(events: readonly Win32InputEvent[], inserted: number | null): Win32InputEvent[] {
  const limit = inserted ?? events.length
  const owed: Win32InputEvent[] = []
  events.forEach((event, index) => {
    if (event.kind === "mouse" && event.flags === MOUSEEVENTF_LEFTDOWN && index < limit) {
      // A press posted alone is released by its own later post. A click or a whole drag brings its release along.
      const at = events.findIndex(
        (later, position) => position > index && later.kind === "mouse" && later.flags === MOUSEEVENTF_LEFTUP,
      )
      const up = events[at]
      if (up && (inserted === null || at >= limit)) owed.unshift(up)
    }
    if (event.kind !== "key" || (event.flags & KEYEVENTF_KEYUP) !== 0 || (inserted !== null && index >= limit)) return
    const releasedAt = events.findIndex(
      (later, at) =>
        at > index && later.kind === "key" && later.vk === event.vk && (later.flags & KEYEVENTF_KEYUP) !== 0,
    )
    if (inserted === null || releasedAt === -1 || releasedAt >= limit) {
      owed.unshift({ ...event, flags: event.flags | KEYEVENTF_KEYUP })
    }
  })
  return owed
}

/**
 * A physical screen point as SendInput's absolute coordinate over the whole virtual desktop:
 * 0..65535 across SM_X/YVIRTUALSCREEN and SM_CX/CYVIRTUALSCREEN, so the left and top edges are 0 and
 * the last pixel is 65535; rounded to the nearest unit. A point outside the virtual desktop refuses.
 */
export function toAbsolute(point: { x: number; y: number }, screen: OwnedFrame): { dx: number; dy: number } {
  if (screen.width < 2 || screen.height < 2) {
    throw new WindowsInputRefused(`the virtual screen ${screen.width}x${screen.height} is too small to address`)
  }
  const across = (value: number, origin: number, size: number, axis: string): number => {
    if (value < origin || value >= origin + size) {
      throw new WindowsInputRefused(
        `pointer ${axis}=${value} is outside the virtual screen ${origin}..${origin + size - 1}`,
      )
    }
    return Math.round(((value - origin) * 65535) / (size - 1))
  }
  return { dx: across(point.x, screen.x, screen.width, "x"), dy: across(point.y, screen.y, screen.height, "y") }
}

/** Runs a synchronous verb as the port's promise, so a refusal rejects instead of throwing at the call. */
const later = <T>(action: () => T | Promise<T>): Promise<T> => Promise.resolve().then(action)

/** HWNDs are significant in their low 32 bits on 64-bit Windows; UIA hands them back as 32-bit ints. */
const hwnd32 = (hwnd: bigint): bigint => hwnd & 0xffffffffn
const hex = (hwnd: bigint): string => `0x${hwnd32(hwnd).toString(16)}`

const contains = (outer: OwnedFrame, inner: OwnedFrame): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height

const inside = (frame: OwnedFrame, point: { x: number; y: number }): boolean =>
  point.x >= frame.x && point.y >= frame.y && point.x < frame.x + frame.width && point.y < frame.y + frame.height

export interface WindowsInputBinding {
  readonly pid: number
  readonly topLevel: bigint
  readonly control: bigint
  /** How the control was tied to the top-level window, for the run's evidence. */
  readonly evidence: string
}

interface ConsoleInputWindow {
  readonly hwnd: bigint
  readonly lost: AbortController
  assertOwned(): void
}

export type WindowsInputOptions = {
  /** The owner of the verified window. The console's owner can differ from the launched app. */
  readonly pid: number
  readonly os: Win32InputOs
  /** The collector's own pid, for the integrity comparison. */
  readonly collectorPid?: number
} & (
  | { readonly readControl: () => TermControlReading; readonly consoleWindow?: never }
  | { readonly readControl?: never; readonly consoleWindow: ConsoleInputWindow }
)

const FRONT_POLL_MS = 10
const FRONT_POLLS = 100

/** Windows can name no window at all while one hands the front to the next. That is a moment, not another program. */
async function windowInFront(os: Win32InputOs): Promise<ReturnType<Win32InputOs["foreground"]>> {
  let front = os.foreground()
  for (let poll = 0; front.hwnd === 0n && poll < FRONT_POLLS; poll++) {
    await sleep(FRONT_POLL_MS)
    front = os.foreground()
  }
  return front
}

/** Put one of the run's own windows in front, or say which window stayed there. */
async function bringToFront(os: Win32InputOs, hwnd: bigint): Promise<void> {
  if (hwnd32(os.foreground().hwnd) === hwnd32(hwnd)) return
  os.setForeground(hwnd)
  const foreground = await windowInFront(os)
  if (hwnd32(foreground.hwnd) === hwnd32(hwnd)) return
  if (foreground.hwnd === 0n) {
    throw new WindowsInputRefused(`SetForegroundWindow(${hex(hwnd)}) did not take, and no window came to the front`)
  }
  // One bounded attach, on the desktop proven at creation, to the current foreground thread.
  const self = os.currentThreadId()
  if (!os.attachThreadInput(self, foreground.tid, true)) {
    throw new WindowsInputRefused(
      `SetForegroundWindow(${hex(hwnd)}) did not take and AttachThreadInput to thread ` +
        `${foreground.tid} failed (GetLastError ${os.lastError()})`,
    )
  }
  try {
    os.setForeground(hwnd)
  } finally {
    os.attachThreadInput(self, foreground.tid, false)
  }
  const after = await windowInFront(os)
  if (hwnd32(after.hwnd) !== hwnd32(hwnd)) {
    throw new WindowsInputRefused(
      `the foreground window is still ${hex(after.hwnd)} of pid ${after.pid} after one attached ` +
        `SetForegroundWindow(${hex(hwnd)})`,
    )
  }
}

/** Bind the run's own target and refuse any post whose destination cannot be confirmed. */
export function createWindowsInputMechanism(options: WindowsInputOptions): {
  mechanism: InputMechanism
  binding: WindowsInputBinding
  ctrlClick(x: number, y: number): Promise<void>
} {
  const { pid, os } = options
  const windowKind = options.consoleWindow ? "console" : "WindowsTerminal"
  function checkedWindow<T>(read: () => T): T {
    const lost = options.consoleWindow?.lost
    lost?.signal.throwIfAborted()
    try {
      return read()
    } catch (error) {
      lost?.abort(error)
      throw error
    }
  }
  const desktops = os.desktops()
  if (desktops.input === null || desktops.input !== desktops.thread) {
    throw new WindowsInputRefused(
      `no interactive input desktop shared with the collector: input desktop ${desktops.input ?? "unreadable"}, ` +
        `collector thread desktop ${desktops.thread ?? "unreadable"}`,
    )
  }
  const collectorPid = options.collectorPid ?? process.pid
  const terminalLevel = os.integrityLevel(pid)
  const collectorLevel = os.integrityLevel(collectorPid)
  if (terminalLevel === null || collectorLevel === null) {
    throw new WindowsInputRefused(
      `integrity levels unreadable (${windowKind} pid ${pid}: ${terminalLevel ?? "unreadable"}, collector pid ` +
        `${collectorPid}: ${collectorLevel ?? "unreadable"}); UIPI cannot be ruled out`,
    )
  }
  if (terminalLevel > collectorLevel) {
    const name = (level: number) => INTEGRITY_NAMES[level] ?? `0x${level.toString(16)}`
    throw new WindowsInputRefused(
      `UIPI: ${windowKind} (pid ${pid}) runs at ${name(terminalLevel)} integrity, above the collector's ` +
        `${name(collectorLevel)}; SendInput would insert and the terminal would not receive`,
    )
  }
  const bound = options.consoleWindow
    ? { status: "console" as const, topLevel: options.consoleWindow.hwnd, control: options.consoleWindow.hwnd }
    : options.readControl()
  if (bound.status === "refused") throw new WindowsInputRefused(`the run's TermControl is not bound: ${bound.reason}`)
  if (bound.topLevel === 0n) {
    throw new WindowsInputRefused(`the ${windowKind} top-level window reports no native handle`)
  }
  if (hwnd32(os.rootOf(bound.topLevel)) !== hwnd32(bound.topLevel)) {
    throw new WindowsInputRefused(`the ${windowKind} window ${hex(bound.topLevel)} is not a root window`)
  }
  let evidence: string
  if (bound.status === "console") {
    checkedWindow(() => options.consoleWindow!.assertOwned())
    evidence = `the run's console window ${hex(bound.topLevel)}, owned by pid ${pid}`
  } else if (bound.control === 0n) {
    evidence = `the only TermControl under pid ${pid} has no native handle; bound to ${hex(bound.topLevel)} by UIA ancestry`
  } else {
    const root = os.rootOf(bound.control)
    if (hwnd32(root) !== hwnd32(bound.topLevel)) {
      throw new WindowsInputRefused(
        `the TermControl's handle ${hex(bound.control)} has root ${hex(root)}, not UIA's top-level ${hex(bound.topLevel)}`,
      )
    }
    evidence = `the only TermControl under pid ${pid}, handle ${hex(bound.control)}, has root ${hex(bound.topLevel)}`
  }
  const binding: WindowsInputBinding = { pid, topLevel: bound.topLevel, control: bound.control, evidence }

  let buttonHeld = false
  /** Where the pointer may be: the place of the last move, or both ends of a drag while it is posted. */
  let destinations: { x: number; y: number }[] = []

  /** Every check a post needs, read fresh; returns the control's frame in physical screen pixels. */
  const target = (pointer: boolean) => checkedWindow(() => verifiedFrame(pointer))
  function verifiedFrame(pointer: boolean): OwnedFrame {
    options.consoleWindow?.assertOwned()
    const reading = options.readControl?.()
    if (reading?.status === "refused") {
      throw new WindowsInputRefused(`the run's TermControl cannot be read: ${reading.reason}`)
    }
    if (reading && hwnd32(reading.topLevel) !== hwnd32(binding.topLevel)) {
      throw new WindowsInputRefused(
        `the TermControl is now under ${hex(reading.topLevel)}, not the bound window ${hex(binding.topLevel)}`,
      )
    }
    if (reading && !reading.focused) {
      throw new WindowsInputRefused(
        "keyboard focus is not on the run's TermControl (UIA HasKeyboardFocus is false); another control of " +
          "Windows Terminal, such as a tab or the search box, would receive the input",
      )
    }
    const foreground = os.foreground()
    if (hwnd32(foreground.hwnd) !== hwnd32(binding.topLevel) || foreground.pid !== pid) {
      throw new WindowsInputRefused(
        `the foreground window is ${hex(foreground.hwnd)} of pid ${foreground.pid}, not the bound ` +
          `${hex(binding.topLevel)} of pid ${pid}`,
      )
    }
    // For the console, query the foreground input queue. The attached program named
    // as the window owner may have no GUI queue. Both the PID and window must match.
    const focus = os.focusedWindow(options.consoleWindow ? 0 : foreground.tid)
    if (!focus || focus.pid !== pid) {
      throw new WindowsInputRefused(
        focus
          ? `hwndFocus ${hex(focus.hwnd)} belongs to pid ${focus.pid}, not ${windowKind} pid ${pid}`
          : `GetGUIThreadInfo names no focus window for thread ${foreground.tid}`,
      )
    }
    const client = os.clientFrame(binding.topLevel)
    if (!client) throw new WindowsInputRefused(`the client area of ${hex(binding.topLevel)} cannot be read`)
    if (!reading) {
      if (hwnd32(focus.hwnd) !== hwnd32(binding.topLevel))
        throw new WindowsInputRefused("another window has console keyboard focus")
      return client
    }
    if (!contains(client, reading.frame)) {
      throw new WindowsInputRefused(
        `the TermControl ${JSON.stringify(reading.frame)} is not inside the window's client area ${JSON.stringify(client)}`,
      )
    }
    if (pointer) {
      const window = os.windowFrame(binding.topLevel)
      if (!window || window.width !== reading.window.width || window.height !== reading.window.height) {
        throw new WindowsInputRefused(
          `UIA reports the window as ${reading.window.width}x${reading.window.height} and GetWindowRect as ` +
            `${window ? `${window.width}x${window.height}` : "unreadable"}: UIA coordinates are scaled, so no pointer is placed`,
        )
      }
    }
    return reading.frame
  }

  function insert(events: readonly Win32InputEvent[], what: string): void {
    checkedWindow(() => send(events, what))
  }

  function send(events: readonly Win32InputEvent[], what: string): void {
    let inserted: number | null = null
    let failure = ""
    try {
      inserted = os.sendInput(events)
    } catch (error) {
      failure = String(error)
    } finally {
      const code = inserted === events.length ? 0 : os.lastError()
      const owed = owedReleases(events, inserted)
      // The release has its own try: a fault here is reported beside the original outcome, never in place of it.
      let released = "0"
      try {
        if (owed.length > 0) {
          if (options.consoleWindow) {
            if (owed[0]?.kind === "mouse") pointerInside(target(true), "click release")
            else target(false)
          }
          released = String(os.sendInput(owed))
        }
      } catch (releaseError) {
        released = `none (the release threw: ${releaseError instanceof Error ? releaseError.message : String(releaseError)})`
      }
      if (inserted !== events.length) {
        throw new WindowsInputNotInserted(
          (inserted === null
            ? `SendInput threw for ${what}: ${failure}`
            : `SendInput inserted ${inserted} of ${events.length} events for ${what} (GetLastError ${code})`) +
            (owed.length > 0
              ? `; released ${released} of ${owed.length} owed presses` +
                (released === String(owed.length) ? "" : "; a key or button may still be held")
              : "") +
            "; insertion is not delivery, and a short insert is harness evidence, never the terminal's answer",
        )
      }
    }
  }

  function pointerInside(frame: OwnedFrame, verb: string): void {
    checkedWindow(() => verifyCursor(frame, verb))
  }

  function verifyCursor(frame: OwnedFrame, verb: string): void {
    const cursor = os.cursor()
    if (!cursor || !inside(frame, cursor)) {
      throw new WindowsInputRefused(
        `${verb} refused: the pointer is at ${cursor ? `${cursor.x},${cursor.y}` : "an unreadable position"}, ` +
          `outside the ${windowKind} input area ${JSON.stringify(frame)}`,
      )
    }
    if (
      options.consoleWindow &&
      !destinations.some(({ x, y }) => Math.abs(cursor.x - x) <= 1 && Math.abs(cursor.y - y) <= 1)
    ) {
      throw new WindowsInputRefused(`${verb} refused: the pointer is no longer at the intended console position`)
    }
    checkWindowAt(cursor)
  }

  function checkWindowAt(point: { x: number; y: number }) {
    if (!options.consoleWindow) return
    checkedWindow(() => {
      if (hwnd32(os.windowAt(point)) !== hwnd32(binding.topLevel)) {
        throw new WindowsInputRefused(`another window covers the console at ${point.x},${point.y}`)
      }
    })
  }

  /** The move to a point of the input area, checked to be the bound window's; nothing is posted yet. */
  function moveInto(x: number, y: number): { point: { x: number; y: number }; event: Win32InputEvent } {
    const frame = target(true)
    if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
      throw new WindowsInputRefused(
        `pointer ${x},${y} is outside the ${windowKind} input area ${frame.width}x${frame.height}; nothing was sent`,
      )
    }
    const point = { x: frame.x + x, y: frame.y + y }
    checkWindowAt(point)
    const flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    return { point, event: { kind: "mouse", ...toAbsolute(point, os.virtualScreen()), mouseData: 0, flags } }
  }

  /** A held primary button is let go before a refusal, so a failed drag leaves no button down. */
  function releasingHeld<T>(action: () => T): T {
    try {
      return action()
    } catch (error) {
      if (buttonHeld) {
        buttonHeld = false
        os.sendInput([{ kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTUP }])
      }
      throw error
    }
  }

  const mechanism: InputMechanism = {
    focus: () =>
      later(async () => {
        if (options.consoleWindow) {
          // Never take focus from another application for an interactive console test.
          target(false)
          return
        }
        await bringToFront(os, binding.topLevel)
      }),
    geometry: () =>
      later(() => {
        const frame = target(true)
        return { x: 0, y: 0, width: frame.width, height: frame.height }
      }),
    moveTo: (x, y, moveOptions) =>
      later(() =>
        releasingHeld(() => {
          const { point, event } = moveInto(x, y)
          insert([event], moveOptions.dragged ? "a dragged pointer move" : "a pointer move")
          if (options.consoleWindow) {
            destinations = [point]
            pointerInside(target(true), "a pointer move")
          } else if (moveOptions.verifyPointer) {
            const cursor = os.cursor()
            if (!cursor || Math.abs(cursor.x - point.x) > 1 || Math.abs(cursor.y - point.y) > 1) {
              throw new WindowsInputRefused(
                `the pointer read back at ${cursor ? `${cursor.x},${cursor.y}` : "an unreadable position"}, not ${point.x},${point.y}`,
              )
            }
          }
        }),
      ),
    click: (button: InputButton) =>
      later(() =>
        releasingHeld(() => {
          pointerInside(target(true), "a click")
          const events: Win32InputEvent[] =
            button === 1
              ? [
                  { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTDOWN },
                  { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTUP },
                ]
              : [
                  {
                    kind: "mouse",
                    dx: 0,
                    dy: 0,
                    mouseData: button === 4 ? WHEEL_DELTA : -WHEEL_DELTA,
                    flags: MOUSEEVENTF_WHEEL,
                  },
                ]
          insert(events, button === 1 ? "a primary click" : `one wheel notch (button ${button})`)
        }),
      ),
    press: (button: InputButton) =>
      later(() => {
        if (button !== 1) throw new WindowsInputRefused(`button ${button} has no press: it is a wheel notch`)
        pointerInside(target(true), "a button press")
        insert([{ kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTDOWN }], "a primary press")
        buttonHeld = true
      }),
    release: (button: InputButton) =>
      later(() => {
        if (button !== 1) throw new WindowsInputRefused(`button ${button} has no release: it is a wheel notch`)
        releasingHeld(() => {
          pointerInside(target(true), "a button release")
          buttonHeld = false
          insert([{ kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTUP }], "a primary release")
        })
      }),
    key: (keys: string) =>
      later(() => {
        const events = keyEvents(keys, os)
        target(false)
        insert(events, `key ${JSON.stringify(keys)}`)
      }),
    // Press, move and release go in as one post, so nothing can come between them and no button stays down.
    ...(options.consoleWindow && {
      drag: (_from: { x: number; y: number }, to: { x: number; y: number }) =>
        later(() => {
          const { point, event } = moveInto(to.x, to.y)
          pointerInside(target(true), "a drag")
          const button = (flags: number): Win32InputEvent => ({ kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags })
          destinations.push(point)
          insert([button(MOUSEEVENTF_LEFTDOWN), event, button(MOUSEEVENTF_LEFTUP)], "a primary drag")
          destinations = [point]
          pointerInside(target(true), "a drag")
        }),
    }),
  }
  /** Move to (x, y) inside the owned window, verify placement, and post Ctrl, press, release, Ctrl in one batch. */
  const ctrlClick = (x: number, y: number): Promise<void> =>
    later(() =>
      releasingHeld(() => {
        const { point, event } = moveInto(x, y)
        insert([event], "a pointer move for Ctrl+click")
        if (options.consoleWindow) {
          destinations = [point]
          pointerInside(target(true), "a Ctrl+click")
        } else {
          const cursor = os.cursor()
          if (!cursor || Math.abs(cursor.x - point.x) > 1 || Math.abs(cursor.y - point.y) > 1) {
            throw new WindowsInputRefused(
              `Ctrl+click refused: the pointer read back at ${cursor ? `${cursor.x},${cursor.y}` : "an unreadable position"}, not ${point.x},${point.y}`,
            )
          }
        }
        const ctrlScan = os.scanCode(VK_CONTROL)
        const events: Win32InputEvent[] = [
          { kind: "key", vk: VK_CONTROL, scan: ctrlScan, flags: 0 },
          { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTDOWN },
          { kind: "mouse", dx: 0, dy: 0, mouseData: 0, flags: MOUSEEVENTF_LEFTUP },
          { kind: "key", vk: VK_CONTROL, scan: ctrlScan, flags: KEYEVENTF_KEYUP },
        ]
        // A short or failed post releases what is still held in `send`, which checks the window first and reports it.
        insert(events, "a Ctrl+click")
      }),
    )
  return { mechanism, binding, ctrlClick }
}

/** The fixture over the Windows mechanism: the one adapter body, labelled SendInput in refusals. */
export function createWindowsInput(mechanism: InputMechanism): InputFixture {
  return createInjectedInput(mechanism, "SendInput")
}

/**
 * The Windows PowerShell 5.1 script that reads the run's TermControl: exactly one under `pid`, the
 * top-level window its own raw-view ancestry reaches (which must be the window it was found under),
 * that window's handle and rect, the control's handle (0 when it has none), rect and keyboard focus.
 */
export function termControlScript(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new Error(`Windows TermControl read: pid is not a count: ${String(pid)}`)
  }
  return `$ErrorActionPreference = 'Stop'
$ownerPid = ${String(pid)}
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding($false)))
function Send([string]$json) { $stdout.Write($json); $stdout.Flush() }
function Refuse([string]$reason) { Send ('{"status":"refused","reason":' + (ConvertTo-Json -InputObject $reason -Compress) + '}') }
function Rect($r) { return '{"x":' + [int][Math]::Round($r.X) + ',"y":' + [int][Math]::Round($r.Y) + ',"width":' + [int][Math]::Round($r.Width) + ',"height":' + [int][Math]::Round($r.Height) + '}' }
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $element = [System.Windows.Automation.AutomationElement]
  $scope = [System.Windows.Automation.TreeScope]
  $byPid = New-Object System.Windows.Automation.PropertyCondition($element::ProcessIdProperty, $ownerPid)
  $byClass = New-Object System.Windows.Automation.PropertyCondition($element::ClassNameProperty, 'TermControl')
  $windows = New-Object System.Collections.Generic.List[System.Windows.Automation.AutomationElement]
  $controls = New-Object System.Collections.Generic.List[System.Windows.Automation.AutomationElement]
  foreach ($window in $element::RootElement.FindAll($scope::Children, $byPid)) {
    foreach ($control in $window.FindAll($scope::Descendants, $byClass)) { $windows.Add($window); $controls.Add($control) }
  }
  if ($controls.Count -ne 1) {
    Refuse ('Windows Terminal (pid ' + $ownerPid + ') exposes ' + $controls.Count + ' TermControl elements; exactly one is required')
    exit 0
  }
  $window = $windows[0]
  $control = $controls[0]
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $node = $control
  $top = $null
  for ($depth = 0; $depth -lt 64; $depth++) {
    $parent = $walker.GetParent($node)
    if ($parent -eq $null) { break }
    if ([System.Windows.Automation.Automation]::Compare($parent, $element::RootElement)) { $top = $node; break }
    $node = $parent
  }
  if ($top -eq $null -or -not [System.Windows.Automation.Automation]::Compare($top, $window)) {
    Refuse ('the TermControl''s own ancestry does not reach the window it was found under (pid ' + $ownerPid + ')')
    exit 0
  }
  $current = $control.Current
  if ($current.BoundingRectangle.IsEmpty) { Refuse 'the TermControl reports an empty bounding rectangle'; exit 0 }
  $focused = if ($current.HasKeyboardFocus) { 'true' } else { 'false' }
  Send ('{"status":"read","topLevel":' + [uint32]$window.Current.NativeWindowHandle + ',"control":' + [uint32]$current.NativeWindowHandle + ',"frame":' + (Rect $current.BoundingRectangle) + ',"window":' + (Rect $window.Current.BoundingRectangle) + ',"focused":' + $focused + '}')
} catch {
  Refuse ('UI Automation read failed: ' + $_.Exception.Message)
}
`
}

const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value)

const frameOf = (value: unknown): OwnedFrame | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const { x, y, width, height } = value as Record<string, unknown>
  return integer(x) && integer(y) && integer(width) && integer(height) && width > 0 && height > 0
    ? { x, y, width, height }
    : undefined
}

const handleOf = (value: unknown): bigint | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
    ? BigInt(value)
    : undefined

/** One UIA reading of the TermControl under `pid`; `run` is the test seam, production runs powershell.exe. */
export function readTermControl(options: {
  readonly pid: number
  readonly timeoutMs?: number
  readonly run?: (script: string) => PowerShellReply
}): TermControlReading {
  const run = options.run ?? ((script: string) => runPowerShell(script, options.timeoutMs ?? 15_000))
  const classified = classifyPowerShellReply(run(termControlScript(options.pid)), {
    subject: "Windows Terminal's TermControl",
    read: "the UI Automation focus read",
    noun: "reading",
  })
  if (classified.status === "refused") return classified
  const parsed = classified.value as Record<string, unknown>
  const topLevel = handleOf(parsed.topLevel)
  const control = handleOf(parsed.control)
  const frame = frameOf(parsed.frame)
  const window = frameOf(parsed.window)
  if (
    parsed.status !== "read" ||
    topLevel === undefined ||
    control === undefined ||
    !frame ||
    !window ||
    typeof parsed.focused !== "boolean"
  ) {
    return { status: "refused", reason: "Windows Terminal's TermControl returned an unrecognised reading" }
  }
  return { status: "read", topLevel, control, frame, window, focused: parsed.focused }
}

/** The one key posted before delivery is proven; its echo on the run's own TTY is the receiving evidence. */
export const WINDOWS_INPUT_SELF_TEST_KEYSYM = "z"

/** The opt-in a declared qualification job sets; without it the hosted Windows arm installs no input. */
export const WINDOWS_INPUT_ENV = "TERMINFO_WINDOWS_INPUT"

// The only list of console tests that may use input: the workflow passes on its switches and names no test.
const consoleKeys = new Set([
  "input.xtest-key",
  "input.csi-u",
  "input.modify-other-keys",
  "input.modify-other-keys-3",
  "modes.application-cursor",
  "modes.application-keypad",
  "extensions.reflow",
  "modes.focus-tracking",
  // The console blinks text only while its window has the focus, which the key check proves.
  "sgr.blink",
])
const consolePointer = new Set([
  "extensions.osc8",
  "input.button-event-mouse",
  "input.kitty-click-events",
  "input.pixel-mouse",
  "input.urxvt-mouse",
  "input.x10-mouse",
  "input.xtest-click",
  "input.xtest-wheel",
  "modes.alt-scroll-1007",
  "modes.mouse-all",
  "modes.mouse-sgr",
  "modes.mouse-tracking",
  "modes.utf8-mouse-1005",
])

const consoleScroll = new Set([
  "erase.screen.scrollback",
  "extensions.osc720-scroll-up",
  "scrollback.accumulate",
  "scrollback.alt-screen",
  "scrollback.total-lines",
  "scrollback.viewport-hold-output",
])

const consoleClipboard = new Set([
  "extensions.clipboard-paste",
  "extensions.osc52-clipboard",
  "extensions.osc52-read",
  "extensions.osc52-write",
  "modes.bracketed-paste",
])

export function conhostInputSelection(
  ids: readonly string[] | undefined,
): "keys" | "pointer" | "scroll" | "clipboard" | undefined {
  if (!ids?.length) return undefined
  if (ids.every((id) => consoleScroll.has(id))) return "scroll"
  if (ids.every((id) => consoleClipboard.has(id))) return "clipboard"
  if (!ids.every((id) => consoleKeys.has(id) || consolePointer.has(id))) return undefined
  return ids.some((id) => consolePointer.has(id)) ? "pointer" : "keys"
}

/**
 * One bounded action on the run's own console window. Its identity, size and focus are checked before and after.
 * A failed action ends the run, because its late effect could land in the next test.
 */
export function consoleStep(options: WindowsInputOptions & { consoleWindow: ConsoleInputWindow }) {
  const { mechanism } = createWindowsInputMechanism(options)
  const { lost } = options.consoleWindow
  return async (act: () => void | Promise<void>): Promise<void> => {
    await mechanism.focus()
    try {
      await act()
    } catch (error) {
      lost.abort(error)
      throw error
    }
    await mechanism.focus()
  }
}

/**
 * Use the existing owned viewport step queue, with no injected key and no focus transfer. The way back is the
 * scrollbar's thumb, dragged to the window that ends on the cursor's line. SB_BOTTOM goes to the end of the whole
 * buffer, thousands of empty lines below our last one (window.cpp VerticalScroll, microsoft/terminal v1.22.10352.0).
 */
export function consoleScrollInput(
  options: WindowsInputOptions & { consoleWindow: ConsoleInputWindow; readConsole: () => Promise<ConsolePosition> },
) {
  const step = consoleStep(options)
  const { os, consoleWindow, readConsole } = options
  const commands = new Map([
    ["SB_PAGEUP", 2],
    ["SB_PAGEDOWN", 3],
    ["SB_THUMBPOSITION", 4],
    ["SB_TOP", 6],
  ])
  return {
    async injectKey(name: string) {
      const command = commands.get(name)
      if (command === undefined || !os.scrollConsole) throw new Error(`Unknown console scroll action ${name}`)
      await step(async () => {
        let line = 0
        if (name === "SB_THUMBPOSITION") {
          const { top, bottom, cursorRow } = await readConsole()
          line = Math.max(0, cursorRow - (bottom - top))
        }
        consoleWindow.assertOwned()
        os.scrollConsole!(consoleWindow.hwnd, (line << 16) | command)
      })
    },
  }
}

const RESIZE_POLL_MS = 50
const RESIZE_POLLS = 20

/**
 * What a test may do to the run's own console window besides keys and clicks: resize it, and take the focus away for
 * a moment. The focus goes only to a second window of this process and comes back to the console, whose identity and
 * keyboard focus are checked before and after. Nothing is ever typed into the second window.
 *
 * Sizes are those of the text area, going in and coming back. The console takes
 * whole cells and no more than the screen has, so it may give less than was asked, or not change at all: `resized` and
 * the caller's own reading get the size it really has. A window that doesn't get its old size back ends the run.
 */
export function consoleWindowInput(
  options: WindowsInputOptions & {
    consoleWindow: ConsoleInputWindow & { resized(size: { width: number; height: number }): void }
  },
): Pick<InputFixture, "resizeWindow" | "focusRoundTrip"> {
  const { mechanism } = createWindowsInputMechanism(options)
  const step = consoleStep(options)
  const { os, consoleWindow } = options
  const { hwnd } = consoleWindow
  const frame = (read: (hwnd: bigint) => OwnedFrame | null) => {
    const found = read(hwnd)
    if (!found) throw new Error(`the console window ${hex(hwnd)} has no readable size`)
    return found
  }
  const geometry = async () => frame(os.clientFrame)
  // One second window for the whole run: tests compare its number before and after. It goes with this process.
  let second: ReturnType<NonNullable<Win32InputOs["openWindow"]>> | undefined
  /** In front isn't enough: the keyboard focus follows a moment later, and only then has the other window lost it. */
  const giveFocus = async (to: bigint) => {
    await bringToFront(os, to)
    for (let poll = 0; poll < RESIZE_POLLS; poll++) {
      if (hwnd32(os.focusedWindow(0)?.hwnd ?? 0n) === hwnd32(to)) return
      await sleep(RESIZE_POLL_MS)
    }
    throw new WindowsInputRefused(`window ${hex(to)} is in front but never got the keyboard focus`)
  }
  return windowSteps(
    {
      geometry,
      focus: () => mechanism.focus(),
      async away() {
        const own = (second ??= os.openWindow!())
        own.show()
        const back = async () => {
          try {
            const front = await windowInFront(os)
            consoleWindow.assertOwned()
            if (![hwnd, own.hwnd].some((window) => hwnd32(window) === hwnd32(front.hwnd))) {
              throw new WindowsInputRefused(
                `window ${hex(front.hwnd)} of pid ${front.pid} came to the front, so the console doesn't take the focus back`,
              )
            }
            await giveFocus(hwnd)
          } catch (error) {
            consoleWindow.lost.abort(error)
            throw error
          } finally {
            own.hide()
          }
          await mechanism.focus()
        }
        try {
          await giveFocus(own.hwnd)
        } catch (error) {
          await back()
          throw error
        }
        return { helper: hex(own.hwnd), front: async () => hex(os.foreground().hwnd), back }
      },
      async resize(width, height) {
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
          throw new Error(`a console window can't be ${width}x${height}`)
        }
        const before = await geometry()
        let after = before
        await step(async () => {
          const outer = frame(os.windowFrame)
          consoleWindow.assertOwned()
          os.resizeWindow!(hwnd, width + outer.width - before.width, height + outer.height - before.height)
          for (let poll = 0; poll < RESIZE_POLLS; poll++) {
            await sleep(RESIZE_POLL_MS)
            const now = await geometry()
            const settled = now.width === after.width && now.height === after.height
            after = now
            if (settled && (now.width !== before.width || now.height !== before.height)) break
          }
          consoleWindow.resized(after)
        })
        return { before, after }
      },
    },
    hex(hwnd),
  )
}

/**
 * The hosted Windows limit over the mechanism (#30723 plan section 4): pointer verbs refuse until this
 * context's hosted qualification gives a pointer witness, and until a key comes back through the run's
 * own TTY only the self-test key may be posted. A key echo is never pointer proof.
 */
export function windowsKeysOnly(mechanism: InputMechanism, delivered: () => boolean): InputMechanism {
  const refused = (verb: string): Promise<never> =>
    Promise.reject(
      new WindowsInputRefused(`Windows ${verb} refused: ${POINTER_NOT_QUALIFIED}; a key echo is not pointer proof`),
    )
  return {
    focus: () => mechanism.focus(),
    geometry: () => refused("pointer placement"),
    moveTo: () => refused("pointer movement"),
    click: () => refused("a click"),
    press: () => refused("a button press"),
    release: () => refused("a button release"),
    key(keys: string) {
      if (!delivered() && keys !== WINDOWS_INPUT_SELF_TEST_KEYSYM) {
        return Promise.reject(
          new WindowsInputRefused(
            `Windows key ${JSON.stringify(keys)} refused: only the self-test key "${WINDOWS_INPUT_SELF_TEST_KEYSYM}" ` +
              "may be posted until one comes back through the run's own TTY",
          ),
        )
      }
      return mechanism.key(keys)
    },
  }
}

/**
 * How the self-test reads its echo back. A Windows console read outside raw mode is line input
 * (ENABLE_LINE_INPUT): ReadConsoleW returns no byte until Enter, so a lone posted key never reaches the
 * reader (run 46151931460 echoed nothing with every pre-post check passing). Raw mode delivers it at
 * once, as the probe batch's own raw lease does for every input row.
 */
export type WindowsSelfTestRead = "raw" | "cooked"

export interface WindowsInputInstallOptions {
  /** Only a selected classic console job may request proof after grid calibration. */
  readonly pointer?: (prove: (terminal: PointerTerminal, grid: PointerGrid) => Promise<string>) => void
  /** The process Windows names as the bound window's owner. */
  readonly pid: number
  readonly consoleWindow?: ConsoleInputWindow
  /** Windows Terminal's own version, which decides the keys it keeps for itself. */
  readonly appVersion?: string
  /** Post the self-test key through the fresh adapter and return what the run's own TTY echoed, or null. */
  readonly selfTest: (inject: () => Promise<void>, read: WindowsSelfTestRead) => Promise<string | null>
  /** Records the route and self-test outcome on the run; never silent. */
  readonly report?: (fact: string) => void
  /** Test seams: the OS layer and the UIA read in place of user32 and powershell.exe. */
  readonly os?: Win32InputOs
  readonly readControl?: () => TermControlReading
}

/**
 * Bind the run's window, gate it to keys, and prove delivery by one key echoed on the run's own TTY
 * before any probe may post. A key that does not come back refuses the install by name: SendInput's count
 * is insertion, and only the echo is receiving evidence (@cto 30723 r2 corrections 1 and 4).
 */
export async function installWindowsInput(options: WindowsInputInstallOptions): Promise<InputFixture> {
  // user32 is loaded only here, so importing this module makes no native call off Windows.
  const os = options.os ?? (await import("./windows-user32.ts")).loadWin32InputOs()
  const { mechanism: windowKeys, binding, ctrlClick } = createWindowsInputMechanism({
    pid: options.pid,
    os,
    ...(options.consoleWindow
      ? { consoleWindow: options.consoleWindow }
      : { readControl: options.readControl ?? (() => readTermControl({ pid: options.pid })) }),
  })
  const keepsForItself = options.consoleWindow ? undefined : windowsTerminalKeeps(options.appVersion, os)
  const mechanism = keepsForItself
    ? {
        ...windowKeys,
        async key(keys: string) {
          if (keepsForItself(keys)) {
            throw new WindowsInputRefused(
              `Windows key ${JSON.stringify(keys)} refused: Windows Terminal keeps it for itself`,
            )
          }
          return windowKeys.key(keys)
        },
      }
    : windowKeys
  let proven = false
  const input = createWindowsInput(windowsKeysOnly(mechanism, () => proven))
  const echoed = await options.selfTest(() => input.injectKey(WINDOWS_INPUT_SELF_TEST_KEYSYM), "raw")
  const delivered = options.consoleWindow
    ? echoed === WINDOWS_INPUT_SELF_TEST_KEYSYM
    : echoed?.includes(WINDOWS_INPUT_SELF_TEST_KEYSYM)
  if (!delivered) {
    throw new Error(
      `input not delivered to ${options.consoleWindow ? "classic console" : "Windows Terminal"}: ` +
        `SendInput posted keysym "${WINDOWS_INPUT_SELF_TEST_KEYSYM}" to pid ` +
        `${options.pid} (${binding.evidence}) and the run's TTY, read in raw mode, echoed ${echoed === null ? "nothing" : JSON.stringify(echoed)}; ` +
        "refusing to measure input rows through it",
    )
  }
  proven = true
  options.report?.(
    `windows input installed (keys only until this context's hosted qualification gives a pointer witness): ` +
      `pid ${options.pid}, ${binding.evidence}, self-test echoed ${JSON.stringify(echoed)}` +
      (keepsForItself
        ? `, refusing ${Object.hasOwn(WINDOWS_TERMINAL_KEYS, options.appVersion ?? "") ? "the keys" : "every Alt and Ctrl+Shift key, for lack of a list,"} of Windows Terminal ${options.appVersion}`
        : ""),
  )
  const consoleWindow = options.consoleWindow
  if (keepsForItself) return { ...input, keepsForItself }
  if (!consoleWindow || !options.pointer) return input

  // Only the shared proof can use the pointer before the run has witnessed delivery.
  const proving = createWindowsInput(mechanism)
  let clickRefusal: string | undefined = "this run has not proved a click"
  let moveRefusal: string | undefined = "this run has not proved a move"
  let dragRefusal: string | undefined = "this run has not proved a drag"
  options.pointer(async (terminal, grid) => {
    let clicks: string
    try {
      clicks = await provePointer(proving, terminal, grid)
    } catch (error) {
      consoleWindow.lost.signal.throwIfAborted()
      if (isRestoreRefused(error)) throw error
      clickRefusal = `clicks refused: ${String(error)}`
      return clickRefusal
    }
    clickRefusal = undefined
    let moves: string
    try {
      moves = `moves proved: ${await proveMove(proving, terminal, grid, "conhost")}`
      moveRefusal = undefined
    } catch (error) {
      consoleWindow.lost.signal.throwIfAborted()
      if (isRestoreRefused(error)) throw error
      moves = moveRefusal = `moves refused: ${String(error)}`
    }
    let drags: string
    try {
      drags = `drags proved: ${await proveDrag(proving, terminal, grid)}`
      dragRefusal = undefined
    } catch (error) {
      consoleWindow.lost.signal.throwIfAborted()
      if (isRestoreRefused(error)) throw error
      drags = dragRefusal = `drags refused: ${String(error)}`
    }
    return `clicks proved: ${clicks}; ${moves}; ${drags}`
  })
  const refuse = (reason: string): never => {
    throw new WindowsInputRefused(`${POINTER_NOT_QUALIFIED}: ${reason}`)
  }
  return {
    ...input,
    async injectClick(button, position) {
      if (clickRefusal) return refuse(clickRefusal)
      return proving.injectClick(button, position)
    },
    async injectMove(x, y) {
      if (clickRefusal) return refuse(clickRefusal)
      if (moveRefusal) return refuse(moveRefusal)
      if (!proving.injectMove) return refuse("no console pointer movement")
      return proving.injectMove(x, y)
    },
    async injectDrag(button) {
      if (clickRefusal) return refuse(clickRefusal)
      if (dragRefusal) return refuse(dragRefusal)
      return proving.injectDrag!(button)
    },
    async injectCtrlClick(position) {
      if (clickRefusal) return refuse(clickRefusal)
      return ctrlClick(position.x, position.y)
    },
  }
}
