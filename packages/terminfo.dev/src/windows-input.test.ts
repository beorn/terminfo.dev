/**
 * @failure A console key or a click reaches an unrelated window after the captured window loses focus.
 * @level l1
 * @consumer Hosted Windows console input
 * @testonly none
 */
import { createHash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { expect, test } from "vitest"
import { ALL_PROBES, type TermProbeSource } from "@terminfo/probe-defs"
import { viewportScrollRoute, WINDOW_SIZE_LOST } from "./darwin-input.ts"
import { createHeldViewportReader } from "./held-viewport.ts"
import { hostedViewportKeys } from "./owned-terminal.ts"
import {
  LOCALE_NAME_MAX_LENGTH,
  readConsoleInputMode,
  readWindowsConsolePosition,
  readWindowsOsLocale,
} from "./windows-console-ffi.ts"
import { INVALID_HANDLE_VALUE, kernel32Declaration, type Kernel32 } from "./windows-kernel32.ts"
import {
  conhostInputSelection,
  consoleScrollInput,
  consoleWindowInput,
  createWindowsInputMechanism,
  installWindowsInput,
  type Win32InputOs,
  type Win32InputEvent,
  WINDOWS_TERMINAL_KEYS,
  type WindowsInputInstallOptions,
} from "./windows-input.ts"

test("only an explicit selection of supported console actions can install input", () => {
  expect(conhostInputSelection(undefined)).toBeUndefined()
  expect(conhostInputSelection([])).toBeUndefined()
  expect(conhostInputSelection(["input.xtest-key", "sgr.bold"])).toBeUndefined()
  expect(conhostInputSelection(["input.xtest-key", "input.future"])).toBeUndefined()
  expect(conhostInputSelection(["input.button-event-mouse"])).toBe("pointer")
  expect(conhostInputSelection(["scrollback.total-lines", "input.xtest-key"])).toBeUndefined()
  expect(conhostInputSelection(["scrollback.future"])).toBeUndefined()
  expect(conhostInputSelection(["erase.screen.scrollback", "scrollback.total-lines"])).toBe("scroll")
  expect(conhostInputSelection(["modes.bracketed-paste", "input.xtest-key"])).toBeUndefined()
  expect(conhostInputSelection(["extensions.osc52-write", "extensions.osc52-future"])).toBeUndefined()
  expect(
    conhostInputSelection([
      "extensions.clipboard-paste",
      "extensions.osc52-clipboard",
      "extensions.osc52-read",
      "extensions.osc52-write",
      "modes.bracketed-paste",
    ]),
  ).toBe("clipboard")
  expect(conhostInputSelection(["input.xtest-key", "modes.application-keypad"])).toBe("keys")
  expect(conhostInputSelection(["sgr.blink"])).toBe("keys")
  expect(conhostInputSelection(["extensions.reflow"])).toBe("keys")
  expect(conhostInputSelection(["modes.focus-tracking"])).toBe("keys")
  expect(conhostInputSelection(["extensions.reflow", "modes.utf8-mouse-1005"])).toBe("pointer")
  expect(conhostInputSelection(["extensions.reflow", "extensions.osc52-write"])).toBeUndefined()
  expect(conhostInputSelection(["input.xtest-key", "modes.mouse-all"])).toBe("pointer")
})

test("read the mode of stdin without opening, changing or closing a handle", () => {
  expect(kernel32Declaration({ u32: "DWORD", u64: "HANDLE", i32: "int", ptr: "ptr" }).GetStdHandle).toEqual({
    args: ["DWORD"],
    returns: "HANDLE",
  })
  const handle = 0xf000000000000123n
  const kernel = {
    ptr: (bytes: Buffer) => bytes,
    symbols: {
      GetStdHandle: (id: number) => {
        expect(id).toBe(4294967286)
        return handle
      },
      GetConsoleMode: (input: bigint, mode: Buffer) => {
        expect(input).toBe(handle)
        mode.writeUInt32LE(0x208)
        return 1
      },
      GetLastError: () => 6,
    },
  }
  const read = () => readConsoleInputMode(kernel as unknown as Kernel32)
  expect(read()).toBe(0x208)
  kernel.symbols.GetConsoleMode = () => 0
  expect(read).toThrow(/GetConsoleMode.*6/)
  kernel.symbols.GetStdHandle = () => INVALID_HANDLE_VALUE
  expect(read).toThrow(/GetStdHandle.*6/)
  kernel.symbols.GetStdHandle = () => 0n
  expect(read).toThrow(/stdin/)
})

test("the console's answer gives the window, the buffer's height and the cursor's row", async () => {
  // CONSOLE_SCREEN_BUFFER_INFO: size, cursor, attributes, window (left, top, right, bottom), largest window.
  const answer = [120, 9001, 5, 40, 7, 0, 11, 119, 40, 120, 63]
  let closed = 0
  const kernel = {
    ptr: (bytes: Buffer) => bytes,
    symbols: {
      CreateFileW: () => 7n,
      CloseHandle: () => ++closed,
      GetConsoleScreenBufferInfo: (_handle: bigint, info: Buffer) => {
        answer.forEach((value, index) => info.writeInt16LE(value, index * 2))
        return 1
      },
    },
  }
  expect(await readWindowsConsolePosition(kernel as unknown as Kernel32)).toEqual({
    left: 0,
    top: 11,
    right: 119,
    bottom: 40,
    bufferRows: 9001,
    cursorRow: 40,
  })
  expect(closed).toBe(1)
})

test("read the Windows OS locale and console code page without changing either", () => {
  const decl = kernel32Declaration({ u32: "DWORD", u64: "HANDLE", i32: "int", ptr: "ptr" })
  expect(decl.GetUserDefaultLocaleName).toEqual({ args: ["ptr", "int"], returns: "int" })
  expect(decl.GetConsoleOutputCP).toEqual({ args: [], returns: "DWORD" })

  const mockLocaleKernel = (tag: string | null, cp: number, tagErr = 0, cpErr = 0) => {
    let lastError = 0
    return {
      ptr: (bytes: Buffer) => bytes,
      symbols: {
        SetLastError: (code: number) => {
          lastError = code
          return 0
        },
        GetLastError: () => lastError,
        GetUserDefaultLocaleName: (buf: Buffer, maxChars: number) => {
          expect(maxChars).toBe(LOCALE_NAME_MAX_LENGTH)
          if (tag === null) {
            lastError = tagErr
            return 0
          }
          const written = Buffer.from(`${tag}\0`, "utf16le")
          written.copy(buf)
          return tag.length + 1
        },
        GetConsoleOutputCP: () => {
          if (cp === 0) lastError = cpErr
          return cp
        },
      },
    } as unknown as Kernel32
  }

  expect(readWindowsOsLocale(mockLocaleKernel("en-US", 65001))).toEqual({
    locale: "en-US.UTF-8",
    languageTag: "en-US",
    outputCodePage: 65001,
  })
  expect(readWindowsOsLocale(mockLocaleKernel("ja-JP", 65001))).toEqual({
    locale: "ja-JP.UTF-8",
    languageTag: "ja-JP",
    outputCodePage: 65001,
  })
  const nonUtf8 = readWindowsOsLocale(mockLocaleKernel("en-US", 437))
  expect(nonUtf8.locale).toBeNull()
  expect(nonUtf8.languageTag).toBe("en-US")
  expect(nonUtf8.outputCodePage).toBe(437)
  expect(nonUtf8.reason).toMatch(/437.*65001/)

  const badTag = readWindowsOsLocale(mockLocaleKernel(null, 65001, 122))
  expect(badTag.locale).toBeNull()
  expect(badTag.languageTag).toBeNull()
  expect(badTag.outputCodePage).toBe(65001)
  expect(badTag.reason).toMatch(/GetUserDefaultLocaleName.*122/)

  const badCp = readWindowsOsLocale(mockLocaleKernel("en-US", 0, 0, 6))
  expect(badCp.locale).toBeNull()
  expect(badCp.languageTag).toBe("en-US")
  expect(badCp.outputCodePage).toBeNull()
  expect(badCp.reason).toMatch(/GetConsoleOutputCP.*6/)

  const emptyTag = readWindowsOsLocale(mockLocaleKernel("", 65001))
  expect(emptyTag.locale).toBeNull()
  expect(emptyTag.languageTag).toBeNull()
  expect(emptyTag.reason).toMatch(/invalid length/)

  const weirdTag = readWindowsOsLocale(mockLocaleKernel("not a tag!", 65001))
  expect(weirdTag.locale).toBeNull()
  expect(weirdTag.languageTag).toBeNull()
  expect(weirdTag.reason).toMatch(/unexpected tag/)
})

test("scroll steps target the same owned window and never post keys", async () => {
  const { options, posted, state, lost } = consoleFixture()
  const scrolls: [bigint, number][] = []
  options.os.scrollConsole = (hwnd, step) => {
    scrolls.push([hwnd, step])
  }
  const scroll = consoleScrollInput(options)
  for (const name of ["SB_TOP", "SB_PAGEUP", "SB_PAGEDOWN", "SB_THUMBPOSITION"]) await scroll.injectKey(name)
  for (const name of ["a", "SB_BOTTOM"]) await expect(scroll.injectKey(name)).rejects.toThrow(/Unknown/)
  state.foreground = 456n
  await expect(scroll.injectKey("SB_TOP")).rejects.toThrow()
  expect(lost.signal.aborted).toBe(true)
  state.foreground = 123n
  await expect(scroll.injectKey("SB_THUMBPOSITION")).rejects.toThrow()
  expect(scrolls).toEqual([
    [123n, 6],
    [123n, 2],
    [123n, 3],
    [123n, (11 << 16) | 4],
  ])
  expect(posted).toEqual([])
})

test("with less than a page written, the way back goes to the buffer's first line", async () => {
  const { options } = consoleFixture()
  const scrolls: number[] = []
  options.os.scrollConsole = (_hwnd, step) => {
    scrolls.push(step)
  }
  options.readConsole = async () => ({ left: 0, top: 0, right: 79, bottom: 29, bufferRows: 9001, cursorRow: 5 })
  await consoleScrollInput(options).injectKey("SB_THUMBPOSITION")
  expect(scrolls).toEqual([4])
})

test("a timed-out scrollbar command stops any later action on that window", async () => {
  const { options, lost } = consoleFixture()
  let calls = 0
  options.os.scrollConsole = () => {
    calls++
    throw new Error("WM_VSCROLL timed out")
  }
  const scroll = consoleScrollInput(options)
  await expect(scroll.injectKey("SB_TOP")).rejects.toThrow(/timed out/)
  expect(lost.signal.aborted).toBe(true)
  await expect(scroll.injectKey("SB_PAGEUP")).rejects.toThrow(/timed out/)
  expect(calls).toBe(1)
})

test("a console that can't be read is not scrolled back by guess, and the run stops", async () => {
  const { options, lost } = consoleFixture()
  options.os.scrollConsole = () => {
    throw new Error("nothing may be sent")
  }
  options.readConsole = () => Promise.reject(new Error("buffer unreadable"))
  await expect(consoleScrollInput(options).injectKey("SB_THUMBPOSITION")).rejects.toThrow(/unreadable/)
  expect(lost.signal.aborted).toBe(true)
})

/** A console window with a 16x39 border that takes whole 8x16 cells and is at most as wide as `widest`. */
function resizeFixture(widest = 2000) {
  const { options, state, posted, lost } = consoleFixture()
  const client = { x: 20, y: 30, width: 960, height: 480 }
  const asked: [bigint, number, number][] = []
  const announced: { width: number; height: number }[] = []
  const window = { stuck: false }
  options.os.clientFrame = () => ({ ...client })
  options.os.windowFrame = () => ({ x: 12, y: 0, width: client.width + 16, height: client.height + 39 })
  options.os.resizeWindow = (hwnd, width, height) => {
    asked.push([hwnd, width, height])
    if (window.stuck) return
    client.width = Math.floor(Math.min(width - 16, widest) / 8) * 8
    client.height = Math.floor((height - 39) / 16) * 16
  }
  const resized = (size: { width: number; height: number }) => {
    announced.push({ width: size.width, height: size.height })
  }
  const input = consoleWindowInput({ ...options, consoleWindow: { ...options.consoleWindow, resized } })
  return { resizeWindow: input.resizeWindow!, options, state, posted, lost, client, asked, announced, window }
}

test("resize only the run's own console by its text area, say the real size, and go back", async () => {
  const { resizeWindow, asked, announced, posted, lost } = resizeFixture()
  expect(await resizeWindow(485, 480)).toMatchObject({ width: 960, height: 480 })
  await resizeWindow(960, 480)
  expect(asked).toEqual([
    [123n, 501, 519],
    [123n, 976, 519],
  ])
  expect(announced).toEqual([
    { width: 480, height: 480 },
    { width: 960, height: 480 },
  ])
  expect(posted).toEqual([])
  expect(lost.signal.aborted).toBe(false)
})

test("a screen too small for the asked size gives its real size", async () => {
  const { resizeWindow, announced } = resizeFixture(1264)
  await resizeWindow(1400, 600)
  expect(announced).toEqual([{ width: 1264, height: 592 }])
})

test("less than a cell more changes nothing and is no error, but a window that can't go back ends the run", async () => {
  const { resizeWindow, announced, window, lost } = resizeFixture()
  await resizeWindow(485, 480)
  expect(await resizeWindow(486, 480)).toMatchObject({ width: 480, height: 480 })
  expect(announced).toEqual([
    { width: 480, height: 480 },
    { width: 480, height: 480 },
  ])
  expect(lost.signal.aborted).toBe(false)
  window.stuck = true
  await expect(resizeWindow(960, 480)).rejects.toThrow(WINDOW_SIZE_LOST)
}, 10_000)

test("a window that takes a moment is read until its size stands still", async () => {
  const { resizeWindow, options, client, announced } = resizeFixture()
  const sizes = [960, 800, 600, 480]
  options.os.resizeWindow = () => {
    options.os.clientFrame = () => ({ ...client, width: sizes.length > 1 ? sizes.shift()! : sizes[0]! })
  }
  await resizeWindow(480, 480)
  expect(announced).toEqual([{ width: 480, height: 480 }])
})

test.each(["foreground", "focus", "stillOwned"] as const)(
  "no resize once the console has lost its %s",
  async (what) => {
    const { resizeWindow, state, asked, lost } = resizeFixture()
    if (what === "stillOwned") state.stillOwned = false
    else state[what] = 456n
    await expect(resizeWindow(480, 480)).rejects.toThrow()
    expect(asked).toEqual([])
    expect(lost.signal.aborted).toBe(true)
  },
)

test("stop if the console changes while it is resized", async () => {
  const { resizeWindow, options, state, lost } = resizeFixture()
  const resize = options.os.resizeWindow!
  options.os.resizeWindow = (...size) => {
    resize(...size)
    state.foreground = 456n
  }
  await expect(resizeWindow(480, 480)).rejects.toThrow()
  expect(lost.signal.aborted).toBe(true)
})

/** The console in front, and a second window of this process that may take the front from it. */
function focusFixture() {
  const { options, state, posted, lost } = consoleFixture()
  const own = 789n
  const steps: string[] = []
  const windows = { refuses: 0n, unfocused: 0n, nobodyBefore: 0n, nobodyMs: 30, attaches: false }
  let joined = false
  options.os.foreground = () => ({ hwnd: state.foreground, pid: state.foreground === own ? 1 : 42, tid: 5 })
  options.os.focusedWindow = () => ({ hwnd: state.focus, pid: state.focus === own ? 1 : 42 })
  options.os.setForeground = (hwnd) => {
    steps.push(`front ${hwnd}`)
    if (hwnd === windows.refuses && !joined) return false
    state.foreground = hwnd === windows.nobodyBefore ? 0n : hwnd
    if (state.foreground === 0n) setTimeout(() => (state.foreground = hwnd), windows.nobodyMs)
    // The keyboard focus follows a moment later.
    if (hwnd !== windows.unfocused) setTimeout(() => (state.focus = hwnd), 20)
    return true
  }
  const attached: number[] = []
  options.os.attachThreadInput = (_from, to, attach) => {
    attached.push(to)
    joined = attach && windows.attaches
    return windows.attaches
  }
  options.os.openWindow = () => {
    steps.push("open")
    return { hwnd: own, show: () => void steps.push("show"), hide: () => void steps.push("hide") }
  }
  const input = consoleWindowInput({ ...options, consoleWindow: { ...options.consoleWindow, resized: () => {} } })
  return { focusRoundTrip: input.focusRoundTrip!, state, posted, lost, steps, windows, attached }
}

test("the focus goes to a second window of this process and back, and nothing is typed there", async () => {
  const { focusRoundTrip, state, posted, lost, steps } = focusFixture()
  let during: unknown
  const trip = await focusRoundTrip(async (readFocus) => {
    during = [await readFocus(), state.focus]
  })
  expect(trip).toEqual({
    ownedWindowId: "0x7b",
    helperWindowId: "0x315",
    focusedWindowIds: ["0x7b", "0x315", "0x7b"],
  })
  expect(during).toEqual(["0x315", 789n])
  expect(state.focus).toBe(123n)
  expect(steps).toEqual(["open", "show", "front 789", "front 123", "hide"])
  expect(posted).toEqual([])
  expect(lost.signal.aborted).toBe(false)
  // Run 52844530956: a new window for each trip, and the blink test took the focus for unread.
  steps.length = 0
  expect(await focusRoundTrip()).toEqual(trip)
  expect(steps).toEqual(["show", "front 789", "front 123", "hide"])
})

test("the console gets the focus back and the second window is hidden, also when the work fails", async () => {
  const { focusRoundTrip, state, lost, steps } = focusFixture()
  await expect(focusRoundTrip(() => Promise.reject(new Error("work failed")))).rejects.toThrow("work failed")
  expect(state.foreground).toBe(123n)
  expect(steps.at(-1)).toBe("hide")
  expect(lost.signal.aborted).toBe(false)
})

test("a second window that never comes to the front is an error, not a result, and it is hidden", async () => {
  const { focusRoundTrip, state, lost, steps, windows } = focusFixture()
  windows.refuses = 789n
  await expect(focusRoundTrip()).rejects.toThrow(/0x315\) did not take/)
  expect(state.foreground).toBe(123n)
  expect(steps.at(-1)).toBe("hide")
  expect(lost.signal.aborted).toBe(false)
})

test("in front without the keyboard focus isn't away, and a console that doesn't get it back ends the run", async () => {
  const away = focusFixture()
  away.windows.unfocused = 789n
  await expect(away.focusRoundTrip()).rejects.toThrow(/0x315 is in front but never got the keyboard focus/)
  expect(away.steps.at(-1)).toBe("hide")
  expect(away.lost.signal.aborted).toBe(false)

  const back = focusFixture()
  back.windows.unfocused = 123n
  await expect(back.focusRoundTrip()).rejects.toThrow(/0x7b is in front but never got the keyboard focus/)
  expect(back.steps.at(-1)).toBe("hide")
  expect(back.lost.signal.aborted).toBe(true)
}, 10_000)

test.each([
  ["another program came to the front", { foreground: 456n }, /0x1c8 of pid 42 came to the front/],
  ["the console changed", { stillOwned: false }, /console changed/],
])("the focus isn't taken back when %s meanwhile, and the run ends", async (_case, change, message) => {
  const { focusRoundTrip, state, lost, steps } = focusFixture()
  await expect(focusRoundTrip(async () => void Object.assign(state, change))).rejects.toThrow(message)
  expect(steps).toEqual(["open", "show", "front 789", "hide"])
  expect(lost.signal.aborted).toBe(true)
})

test.each([789n, 123n])("a moment with no window in front isn't another program (on the way to %s)", async (hwnd) => {
  // Run 52845372603 ended here: it tried to attach to thread 0.
  const { focusRoundTrip, state, steps, lost, windows, attached } = focusFixture()
  windows.nobodyBefore = hwnd
  await focusRoundTrip()
  expect(steps).toEqual(["open", "show", "front 789", "front 123", "hide"])
  expect(state.foreground).toBe(123n)
  expect(attached).toEqual([])
  expect(lost.signal.aborted).toBe(false)
})

test("the second, attached try gives a window that moment too", async () => {
  const { focusRoundTrip, state, attached, lost, windows } = focusFixture()
  Object.assign(windows, { refuses: 789n, nobodyBefore: 789n, attaches: true })
  await focusRoundTrip()
  expect(attached).toEqual([5, 5])
  expect(state.foreground).toBe(123n)
  expect(lost.signal.aborted).toBe(false)
})

test("the way back waits for a window in front, and ends the run if none comes", async () => {
  const moment = focusFixture()
  await moment.focusRoundTrip(async () => {
    moment.state.foreground = 0n
    setTimeout(() => (moment.state.foreground = 789n), 30)
  })
  expect(moment.lost.signal.aborted).toBe(false)

  const never = focusFixture()
  Object.assign(never.windows, { nobodyBefore: 123n, nobodyMs: 60_000 })
  await expect(never.focusRoundTrip()).rejects.toThrow(/0x7b\) did not take, and no window came to the front/)
  expect(never.attached).toEqual([])
  expect(never.lost.signal.aborted).toBe(true)
}, 10_000)

test("no second window is opened while another program is in front", async () => {
  const { focusRoundTrip, state, steps, lost } = focusFixture()
  state.foreground = 456n
  await expect(focusRoundTrip()).rejects.toThrow()
  expect(steps).toEqual([])
  expect(lost.signal.aborted).toBe(true)
})

test("stop if the console changes during a scrollbar post", async () => {
  const { options, state, lost } = consoleFixture()
  options.os.scrollConsole = () => {
    state.stillOwned = false
  }
  const scroll = consoleScrollInput(options)
  await expect(scroll.injectKey("SB_PAGEUP")).rejects.toThrow(/console changed/)
  expect(lost.signal.aborted).toBe(true)
})

function consoleFixture() {
  const posted: Win32InputEvent[] = []
  const client = { x: 20, y: 30, width: 800, height: 480 }
  const owner = { pid: 42, hwnd: 123n }
  const state = { foreground: owner.hwnd, focus: owner.hwnd, atPoint: owner.hwnd, stillOwned: true }
  const os: Win32InputOs = {
    desktops: () => ({ input: "Default", thread: "Default" }),
    currentThreadId: () => 1,
    lastError: () => 0,
    integrityLevel: () => 0x2000,
    foreground: () => ({ ...owner, hwnd: state.foreground, tid: 5 }),
    focusedWindow: () => ({ ...owner, hwnd: state.focus }),
    rootOf: (hwnd) => hwnd,
    setForeground: () => {
      throw new Error("must not steal focus")
    },
    attachThreadInput: () => false,
    windowFrame: () => client,
    clientFrame: () => client,
    cursor: () => ({ x: 50, y: 70 }),
    windowAt: () => state.atPoint,
    virtualScreen: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    keyScan: (key) => ({ vk: key.toUpperCase().charCodeAt(0), shiftState: 0 }),
    scanCode: () => 44,
    sendInput(events) {
      posted.push(...events)
      return events.length
    },
  }
  const lost = new AbortController()
  const options = {
    os,
    pid: owner.pid,
    // Scrolled up over 41 written lines: the window that ends on the cursor's line starts at 11.
    readConsole: async () => ({ left: 0, top: 0, right: 79, bottom: 29, bufferRows: 9001, cursorRow: 40 }),
    consoleWindow: {
      hwnd: owner.hwnd,
      lost,
      assertOwned() {
        if (!state.stillOwned) throw new Error("console changed")
      },
    },
  }
  return { options, state, posted, lost }
}

/**
 * The classic console as Microsoft moves its window (microsoft/terminal v1.22.10352.0): 30 lines shown of a
 * 9,001-line buffer. `scroll` is VerticalScroll in window.cpp. New lines, ED2 and ED3 move the window as in
 * adaptDispatch.cpp. `holds` is a console that would keep its view while output arrives, which this one doesn't.
 */
function conhost(holds = false) {
  const rows = 30
  const cols = 120
  const history = 9001
  let bufferRows = history
  let lines: string[] = []
  // The page is where the program writes. The window can show another part of the buffer.
  let page = 0
  let top = 0
  let cursor = 0
  let main = { lines, page, cursor }
  const lineFeed = () => {
    cursor++
    if (cursor < page + rows) return
    if (cursor === bufferRows) {
      lines.shift()
      cursor--
      return
    }
    page++
    if (!holds || top === page - 1) top = page
  }
  return {
    rows,
    cols,
    onLastLine: () => top === page,
    write(text: string) {
      for (const token of text.match(/\x1b\][^\x07]*\x07|\x1bc|\x1b\[[0-9;?]*[A-Za-z]|\r\n|[^\x1b\r]+/g) ?? []) {
        const place = /^\x1b\[(\d+);1H$/.exec(token)
        if (token === "\r\n") lineFeed()
        else if (place) cursor = page + Number(place[1]) - 1
        else if (token === "\x1b[H") cursor = page
        else if (token === "\x1b[2K") lines[cursor] = ""
        else if (token === "\x1bc") {
          lines = []
          page = top = cursor = 0
        } else if (token === "\x1b[2J") {
          const below = lines.findLastIndex(Boolean) + 1
          cursor += below - page
          page = top = below
        } else if (token === "\x1b[3J") {
          lines = lines.slice(page, page + rows)
          cursor -= page
          page = top = 0
        } else if (token === "\x1b[?1049h") {
          main = { lines, page, cursor }
          lines = []
          page = top = cursor = 0
          bufferRows = rows
        } else if (token === "\x1b[?1049l") {
          ;({ lines, page, cursor } = main)
          top = page
          bufferRows = history
        } else if (!token.startsWith("\x1b")) lines[cursor] = (lines[cursor] ?? "") + token
      }
    },
    scroll(_hwnd: bigint, wParam: number) {
      const absolute = wParam >>> 16
      const end = bufferRows - rows
      const target = new Map([
        [2, top - (rows - 1)],
        [3, top + (rows - 1)],
        [4, absolute],
        [6, 0],
        [7, end],
      ]).get(wParam & 0xffff)
      if (target === undefined) throw new Error(`no such scroll command: ${wParam}`)
      top = Math.max(0, Math.min(target, end))
    },
    read: async () => ({ left: 0, top, right: cols - 1, bottom: top + rows - 1, bufferRows, cursorRow: cursor }),
    picture() {
      const rgba = new Uint8Array(rows * cols * 4)
      for (let row = 0; row < rows; row++) {
        const line = lines[top + row] ?? ""
        for (let col = 0; col < line.length; col++) rgba[(row * cols + col) * 4] = line.charCodeAt(col)
      }
      return { rgba, width: cols, height: rows }
    },
  }
}

/** The run's own reader, route and scrollbar adapter over that console. */
function scrolledConsole(featureId: string, holds?: boolean) {
  const console = conhost(holds)
  const { options } = consoleFixture()
  options.os.scrollConsole = console.scroll
  const { viewportKeys } = hostedViewportKeys({
    hostedAppId: "conhost",
    platform: "windows",
    targetVersion: "10.0.26100.34029",
    runId: "run",
    expectedLaunchRunId: "run",
    multiplexed: false,
  })!
  const input = consoleScrollInput({ ...options, readConsole: console.read })
  const viewportScroll = viewportScrollRoute(viewportKeys, { input })
  let last = 0
  const now = () => (last = Math.max(last + 1, Date.now()))
  const { read, reference } = createHeldViewportReader({
    featureId,
    route: () => viewportScroll,
    geometry: () => ({
      origin: { x: 0, y: 0 },
      cell: { width: 1, height: 1 },
      cols: console.cols,
      rows: console.rows,
      window: "fixture",
    }),
    captureRaw: async (label, _deadline, role) => {
      const decoded = console.picture()
      const ref = `sha256:${createHash("sha256").update(decoded.rgba).digest("hex")}`
      return { recorded: { label, role, ref, capturedAt: now() }, decoded }
    },
    mark: () => ({ mode: "record", started: 0, unsettled: 0, abandoned: false }),
    timeoutMs: 5000,
    readConsoleWindow: console.read,
  })
  const source = {
    rows: console.rows,
    cols: console.cols,
    now,
    randomUUID,
    write: console.write,
    queryCursorPosition: async () => "\x1b[30;1R",
    viewportScroll,
    readHeldViewport: read,
    readViewportReference: reference,
  } as unknown as TermProbeSource
  return { console, viewportScroll, source }
}

test.each([
  ["scrollback.accumulate", "supported"],
  ["scrollback.total-lines", "supported"],
  ["erase.screen.scrollback", "supported"],
  ["scrollback.alt-screen", "supported"],
  ["extensions.osc720-scroll-up", "unsupported"],
  ["scrollback.viewport-hold-output", "unsupported"],
  ["scrollback.viewport-hold-output", "supported", true],
])("%s is %s on a 9,001-line console, and the window ends on the last line", async (id, outcome, holds?: boolean) => {
  const { console, source } = scrolledConsole(id, holds)
  const result = await ALL_PROBES.find((probe) => probe.id === id)!.term!(source)
  expect(result.observation?.outcome, result.note).toBe(outcome)
  expect(console.onLastLine()).toBe(true)
  // The buffer's height travels with every picture: the whole buffer, or the one page of the alternate screen.
  for (const { label } of result.observation?.frames ?? [])
    expect(label).toMatch(/console rows \d+-\d+ of (9001|30)\)$/)
})

test("a row that stops while scrolled up still gets back to the last line, also after more output", async () => {
  const { console, viewportScroll } = scrolledConsole("scrollback.accumulate", true)
  console.write(Array.from({ length: 40 }, (_, line) => `line ${line}`).join("\r\n"))
  await viewportScroll.press("pageUp")
  console.write("\r\nmore")
  expect(console.onLastLine()).toBe(false)
  expect(await viewportScroll.returnToBottom!()).toBe("bottom-pressed")
  expect(console.onLastLine()).toBe(true)
})

test("a captured console is checked again between pointer placement and click", async () => {
  const { options, posted, state, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  await mechanism.key("z")
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  expect(posted.map((event) => event.kind)).toEqual(["key", "key", "mouse"])
  state.atPoint = 456n
  await expect(mechanism.click(1)).rejects.toThrow(/window/)
  expect(lost.signal.aborted).toBe(true)
  state.atPoint = options.consoleWindow.hwnd
  await expect(mechanism.key("z")).rejects.toThrow(/window/)
  expect(posted).toHaveLength(3)
})

test("the foreground thread can report a sign-extended console handle", async () => {
  const { options, posted, state } = consoleFixture()
  options.consoleWindow.hwnd = state.foreground = 0x8000007bn
  state.atPoint = 0xffffffff8000007bn
  options.os.focusedWindow = (tid) => (tid === 0 ? { hwnd: state.atPoint, pid: options.pid } : null)
  const { mechanism } = createWindowsInputMechanism(options)
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  await mechanism.click(1)
  expect(posted).toHaveLength(3)
})

test.each(["foreground", "focus", "ownership", "covered point"])("a console stops on lost %s", async (which) => {
  const { options, posted, state, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  if (which === "foreground") state.foreground = 456n
  if (which === "focus") state.focus = 456n
  if (which === "ownership") state.stillOwned = false
  if (which === "covered point") state.atPoint = 456n
  await expect(mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })).rejects.toThrow(
    /foreground|focus|console/,
  )
  expect(lost.signal.aborted).toBe(true)
  await expect(mechanism.focus()).rejects.toThrow(lost.signal.reason)
  expect(posted).toHaveLength(0)
})

test.each(["move", "click", "wheel"])("a wrong cursor position stops the console at %s", async (step) => {
  const { options, posted, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  const move = () => mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  if (step !== "move") await move()
  options.os.cursor = () => ({ x: 80, y: 90 })
  await expect(step === "move" ? move() : mechanism.click(step === "click" ? 1 : 4)).rejects.toThrow(/pointer/)
  expect(lost.signal.aborted).toBe(true)
  expect(posted).toHaveLength(1)
})

test.each(["short", "throw", "covered", "failed release"])("console click stops after a %s insert", async (fault) => {
  const { options, lost, state } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  const attempts: number[][] = []
  options.os.sendInput = (events) => {
    attempts.push(events.map((event) => event.flags))
    if (attempts.length === 1) {
      if (fault === "covered") state.atPoint = 456n
      if (fault === "throw") throw new Error("SendInput threw")
      return 1
    }
    return fault === "failed release" ? 0 : events.length
  }
  await expect(mechanism.click(1)).rejects.toThrow(fault === "failed release" ? /released 0 of 1/ : /SendInput|window/)
  expect(lost.signal.aborted).toBe(true)
  await expect(mechanism.key("z")).rejects.toThrow()
  expect(attempts).toEqual(fault === "covered" ? [[2, 4]] : [[2, 4], [4]])
})

test.each([1, 2, null])("a drag of which only %s of three events went in lets the button go", async (inserted) => {
  const { options, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  let point = { x: 50, y: 70 }
  options.os.cursor = () => point
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  const attempts: number[][] = []
  options.os.sendInput = (events) => {
    attempts.push(events.map((event) => event.flags))
    if (attempts.length > 1) return events.length
    if (inserted !== 1) point = { x: 80, y: 70 }
    if (inserted === null) throw new Error("SendInput threw")
    return inserted
  }
  await expect(mechanism.drag!({ x: 30, y: 40 }, { x: 60, y: 40 })).rejects.toThrow(/released 1 of 1/)
  expect(attempts).toEqual([[2, 0xc001, 4], [4]])
  expect(lost.signal.aborted).toBe(true)
})

test.each(["start", "end"])("a drag stops when the pointer isn't at its %s", async (which) => {
  const { options, posted, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  let point = { x: 50, y: 70 }
  options.os.cursor = () => point
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  // Before the press the pointer has left the start; or everything went in, and it stands at the start all the same.
  if (which === "start") point = { x: 65, y: 70 }
  await expect(mechanism.drag!({ x: 30, y: 40 }, { x: 60, y: 40 })).rejects.toThrow(/pointer/)
  expect(posted).toHaveLength(which === "start" ? 1 : 4)
  expect(lost.signal.aborted).toBe(true)
})

test("a drag to a point that another window covers is never begun", async () => {
  const { options, posted, lost } = consoleFixture()
  const { mechanism } = createWindowsInputMechanism(options)
  await mechanism.moveTo(30, 40, { dragged: false, verifyPointer: true })
  options.os.windowAt = ({ x }) => (x === 80 ? 456n : options.consoleWindow.hwnd)
  await expect(mechanism.drag!({ x: 30, y: 40 }, { x: 60, y: 40 })).rejects.toThrow(/another window covers/)
  expect(posted).toHaveLength(1)
  expect(lost.signal.aborted).toBe(true)
})

test.each([null, "zz", "noise", "z"])("the console requires its own raw z echo, got %j", async (echo) => {
  const { options, posted } = consoleFixture()
  const installed = installWindowsInput({
    ...options,
    async selfTest(inject, mode) {
      expect(mode).toBe("raw")
      await inject()
      return echo
    },
  })
  if (echo !== "z") {
    await expect(installed).rejects.toThrow(/not delivered to.*console/)
  } else {
    const keys = await installed
    await expect(keys.injectClick(1)).rejects.toThrow(/refused/)
    await expect(keys.injectDrag!(1)).rejects.toThrow(/refused/)
    await keys.injectKey("a")
  }
  expect(posted.map((event) => event.kind)).toEqual(Array(echo === "z" ? 4 : 2).fill("key"))
})

const pointerOutcomes = [
  "both",
  "lowercase motion",
  "release only",
  "wrong return cell",
  "motion while off",
  "click only",
  "wrong cell",
  "covered",
  "covered during move",
  "drag without movement",
  "drag in one cell",
  "drag that moves without the button",
  "drag whose movement ends in m",
]
test.each(pointerOutcomes)("console pointer proof: %s", async (outcome) => {
  const { options, state, posted, lost } = consoleFixture()
  let point = { x: 0, y: 0 }
  const send = options.os.sendInput
  options.os.cursor = () => point
  options.os.sendInput = (events) => {
    const event = events.find((sent) => sent.kind === "mouse" && (sent.flags & 1) !== 0)
    if (event?.kind === "mouse") {
      point = { x: Math.round((event.dx * 1279) / 65535), y: Math.round((event.dy * 719) / 65535) }
    }
    return send(events)
  }
  let prove: Parameters<NonNullable<WindowsInputInstallOptions["pointer"]>>[0] | undefined
  const input = await installWindowsInput({
    ...options,
    selfTest: async (post) => {
      await post()
      return "z"
    },
    pointer: (given) => {
      prove = given
    },
  })
  await expect(input.injectClick(1)).rejects.toThrow(/proof|proved/)
  expect(posted).toHaveLength(2)
  if (!prove) throw new Error("missing console proof")
  if (outcome === "covered") state.atPoint = 789n
  let beforeMove: number | undefined
  const final = outcome === "both" ? "M" : "m"
  const move = outcome === "release only" ? 0 : 35
  const reports = [
    "\x1b[<0;51;19M\x1b[<0;51;19m",
    outcome === "wrong cell" ? "\x1b[<0;51;19M\x1b[<0;51;19m" : "\x1b[<0;25;8M\x1b[<0;25;8m",
    "a",
    outcome === "click only" ? "a" : `\x1b[<${move};25;8${final}a`,
    outcome === "wrong return cell" ? "\x1b[<35;25;8ma" : `\x1b[<35;51;19${final}a`,
    outcome === "motion while off" ? "\x1b[<35;25;8ma" : "a",
  ]
  // The pointer goes to the start first, and the console reports that move without a button.
  const held = outcome === "drag that moves without the button" ? "35;57;19M" : "32;57;19M"
  const dragReport =
    `\x1b[<35;51;19${final}\x1b[<0;51;19M` +
    (outcome === "drag without movement"
      ? ""
      : `\x1b[<${outcome === "drag whose movement ends in m" ? held.replace("M", "m") : held}`) +
    `\x1b[<0;${outcome === "drag in one cell" ? 51 : 57};19m`
  const fact = prove(
    {
      write: (text) => {
        if (outcome === "covered during move" && text.includes("?1003h")) {
          beforeMove = posted.length
          state.atPoint = 789n
        }
      },
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      readInjected: async (_pattern, _timeout, post) => {
        await post()
        // Press, move and release in one post: only a drag looks like that.
        const dragged = isDeepStrictEqual(
          posted.slice(-3).map(({ flags }) => flags),
          [2, 0xc001, 4],
        )
        const raw = dragged ? dragReport : (reports.shift() ?? "")
        return { match: null, reason: "reply", raw, rawBase64: btoa(raw) }
      },
    },
    { origin: { x: 0, y: 0 }, cell: { width: 8, height: 16 }, cols: 100, rows: 30 },
  )
  if (outcome === "covered" || outcome === "covered during move") {
    await expect(fact).rejects.toThrow(/covers/)
    expect(lost.signal.aborted).toBe(true)
    if (outcome === "covered during move") expect(beforeMove).toBeGreaterThan(2)
    expect(posted).toHaveLength(beforeMove ?? 2)
    return
  }
  const proof = await fact
  const count = posted.length
  const drags = outcome !== "wrong cell" && !outcome.startsWith("drag ")
  if (drags) {
    expect(proof).toContain("drags proved")
    await input.injectDrag!(1)
    expect(posted.splice(count).map(({ flags }) => flags)).toEqual([0xc001, 2, 0xc001, 4])
  } else {
    await expect(input.injectDrag!(1)).rejects.toThrow(outcome === "wrong cell" ? /arrived in cell/ : /drags refused/)
    expect(posted).toHaveLength(count)
  }
  if (outcome === "wrong cell") {
    expect(proof).toMatch(/arrived in cell/)
    await expect(input.injectClick(4)).rejects.toThrow(/arrived in cell/)
    await expect(input.injectMove!(200, 100)).rejects.toThrow()
    expect(posted).toHaveLength(count)
    return
  }
  expect(proof).toContain("clicks proved")
  await input.injectClick(4)
  const moves = outcome === "both" || outcome === "lowercase motion" || outcome.startsWith("drag ")
  if (moves) {
    expect(reports).toEqual([])
    expect(proof).toContain("moves proved")
    await input.injectMove!(200, 100)
  } else {
    await expect(input.injectMove!(200, 100)).rejects.toThrow(/move/)
  }
  expect(posted).toHaveLength(count + (moves ? 3 : 2))
})

test("Windows Terminal still uses keyboard focus on its UI Automation control and refuses pointers", async () => {
  const { options, posted } = consoleFixture()
  const { pid, os, consoleWindow } = options
  let focused = true
  const frame = os.clientFrame(consoleWindow.hwnd)!
  const input = await installWindowsInput({
    pid,
    os,
    readControl: () => ({ status: "read", topLevel: consoleWindow.hwnd, control: 0n, frame, window: frame, focused }),
    async selfTest(inject) {
      await inject()
      return "z"
    },
  })
  await expect(input.injectClick(1)).rejects.toThrow(/refused/)
  await input.injectKey("a")
  focused = false
  await expect(input.injectKey("a")).rejects.toThrow(/TermControl/)
  expect(posted.map((event) => event.kind)).toEqual(["key", "key", "key", "key"])
})

test.each([
  ["a measured version", "1.25.261109001"],
  ["a version without a list", undefined],
])("Windows Terminal's own keys are refused before anything is sent: %s", async (_name, appVersion) => {
  // The shell opened by Ctrl+Shift+D in run 52871415766 got every key after it.
  const { options, posted } = consoleFixture()
  const { pid, os, consoleWindow } = options
  const facts: string[] = []
  const frame = os.clientFrame(consoleWindow.hwnd)!
  const selfTest = async (inject: () => Promise<void>) => {
    await inject()
    return "z"
  }
  const input = await installWindowsInput({
    pid,
    os,
    readControl: () => ({
      status: "read",
      topLevel: consoleWindow.hwnd,
      control: 0n,
      frame,
      window: frame,
      focused: true,
    }),
    selfTest,
    appVersion,
    report: (fact) => facts.push(fact),
  })
  expect(facts.join()).toContain(
    appVersion ? `refusing the keys of Windows Terminal ${appVersion}` : "for lack of a list",
  )
  posted.length = 0
  const kept = WINDOWS_TERMINAL_KEYS["1.25.261109001"]!
  for (const key of [...kept, "shift+ctrl+d", "ctrl+shift+Page_Up", "ctrl+c", "ctrl+v", "alt+shift+d"]) {
    if (!appVersion && !/alt|ctrl\+shift|shift\+ctrl/.test(key)) continue
    expect(input.keepsForItself!(key), key).toBe(true)
    await expect(input.injectKey(key)).rejects.toThrow("Windows Terminal keeps it for itself")
  }
  if (!appVersion) await expect(input.injectKey("ctrl+shift+g")).rejects.toThrow("Windows Terminal keeps it for itself")
  expect(posted).toEqual([])
  // Every key the tests press in an App, apart from the one that opened the shell.
  for (const key of ["a", "i", "q", "ctrl+b", "ctrl+e", "ctrl+i", "ctrl+shift+g", "Escape", "KP_Add", "Return", "Up"]) {
    if (!appVersion && key === "ctrl+shift+g") continue
    posted.length = 0
    await input.injectKey(key)
    expect(posted.length, key).toBeGreaterThan(0)
  }
  posted.length = 0
  const console = await installWindowsInput({ ...options, selfTest })
  expect(console.keepsForItself).toBeUndefined()
  posted.length = 0
  await console.injectKey("ctrl+shift+d")
  expect(posted).toHaveLength(6)
})
