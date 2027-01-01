/**
 * @failure A console paste result can use another window's clipboard or leave test text behind.
 * @level l1
 * @consumer Classic conhost on a disposable Windows runner
 * @testonly none
 */
import type { ProbeCallbackResult } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { windowsClipboard, type OwnedConsole, type Win32ClipboardOs } from "./windows-clipboard.ts"
import { loadWin32ClipboardOs, type FfiModule } from "./windows-user32.ts"

const paste = "terminfo-paste-853ca488-ab73-48b3-95c8-18c743cd7bba"
const osc = "terminfo-osc52-7fdcf9bb-41df-4ce0-a17a-777accd4ea57"
const consoleWindow = 0x9004c2n
const PASTE = 0xfff1
const passed: ProbeCallbackResult = { pass: true, observation: { outcome: "supported", assertionType: "query_reply" } }

function setup() {
  const state = {
    owned: true,
    held: 0,
    open: false,
    formats: 0,
    owner: 0n,
    text: null as string | null,
    writes: 0,
    edit: ["Mar&k\tCtrl-M", "&Paste\tCtrl-V"],
    pasted: [] as (string | null)[],
  }
  const put = (text: string | null, owner = 0n, formats = text === null ? 0 : 4) => {
    Object.assign(state, { text, owner, formats })
  }
  const whileOpen = () => {
    if (!state.open) throw new Error("the clipboard is not open")
  }
  const os: Win32ClipboardOs = {
    open: () => (state.open = state.held-- <= 0),
    close: () => {
      state.open = false
    },
    content(readText = true) {
      whileOpen()
      return { formats: state.formats, owner: state.owner, text: readText ? state.text : null }
    },
    holder() {
      whileOpen()
      return `${state.formats} formats from ${state.owner}`
    },
    replace(text) {
      whileOpen()
      put(text)
      state.writes++
    },
    windowMenu: (hwnd) => [
      { text: "&Close\tAlt+F4", id: 0xf060, submenu: 0n },
      { text: hwnd === consoleWindow ? "&Edit" : "&Other", id: 0xffffffff, submenu: 9n },
    ],
    menuItems: (menu) =>
      menu === 9n ? state.edit.map((text, index) => ({ text, id: PASTE - 1 + index, submenu: 0n })) : [],
    menuCommand(hwnd, id) {
      expect([hwnd, id, state.open]).toEqual([consoleWindow, PASTE, false])
      state.pasted.push(state.text)
    },
  }
  const own: OwnedConsole = {
    hwnd: consoleWindow,
    os,
    assertOwned() {
      if (!state.owned) throw new Error("console lost")
    },
    async step(act) {
      own.assertOwned()
      act()
    },
  }
  const adapter = windowsClipboard(() => own)
  const run = (work: Parameters<typeof adapter.withClipboardFixture>[0]) =>
    adapter.withClipboardFixture(
      work,
      () => {},
      async () => {},
    )
  return { adapter, state, put, run }
}

test("start empty, accept the console's own OSC 52 text, paste only a test text, and leave nothing behind", async () => {
  const { adapter, state, put, run } = setup()
  expect(state.writes).toBe(0)
  await expect(adapter.pasteRoute!.press()).rejects.toThrow(/No test text/)
  await run(async (fixture) => {
    expect(fixture.baseline).toMatch(/^terminfo-baseline-/)
    expect(state.text).toBe(fixture.baseline)
    // Windows can hand the same window back with its upper half filled.
    put(osc, 0xffffffff00000000n | consoleWindow)
    expect(await fixture.readText()).toBe(osc)
    return passed
  })
  await run(async (fixture) => {
    expect(state.text).toBe(fixture.baseline)
    await expect(fixture.writeText("some other text")).rejects.toThrow(/Expected a clipboard test text/)
    await fixture.writeText(paste)
    await adapter.pasteRoute!.press()
    return passed
  })
  expect(state.pasted).toEqual([paste])
  expect(adapter.pasteRoute!.binding).toBe("command 65521 in this console window's own menu")
  await adapter.dispose()
  expect(state.formats).toBe(0)
  await expect(adapter.assertOwned()).rejects.toThrow(/ended/)
})

test.each(["entry", "read", "paste", "restore", "dispose"])(
  "foreign data at %s is never overwritten or printed",
  async (phase) => {
    const { adapter, state, put, run } = setup()
    const foreign = "unrelated fixture"
    if (phase === "entry") put(foreign)
    const result = run(async (fixture) => {
      if (phase === "paste") await fixture.writeText(paste)
      if (phase !== "dispose") put(foreign)
      if (phase === "paste") await adapter.pasteRoute!.press()
      if (phase === "read") await fixture.readText()
      return passed
    })
    if (phase === "dispose") {
      await result
      put(foreign)
      await expect(adapter.dispose()).rejects.toThrow(/occupied or changed/)
    } else {
      await expect(result).rejects.toThrow(/occupied or changed/)
      await expect(result).rejects.not.toThrow(foreign)
      // The refusal stands for every later test of the run.
      await expect(adapter.assertOwned()).rejects.toThrow(/occupied or changed/)
      await adapter.dispose()
    }
    expect(state.text).toBe(foreign)
    expect(state.pasted).toEqual([])
    if (phase === "entry") expect(state.writes).toBe(0)
  },
)

test("a copied picture at the start and our own text in another window's hands are both refused", async () => {
  const picture = setup()
  picture.put(null, 0n, 1)
  await expect(picture.run(async () => passed)).rejects.toThrow(/expected an empty one, found 1 formats from 0$/)
  expect(picture.state.writes).toBe(0)

  const copied = setup()
  const result = copied.run(async (fixture) => {
    copied.put(fixture.baseline!, 0x777n)
    await fixture.readText()
    return passed
  })
  await expect(result).rejects.toThrow(/expected our own test text, found 4 formats from 1911$/)
})

test("OSC 52 text that arrives late is put away, but it never replaces another test's text", async () => {
  const { state, put, run } = setup()
  let baseline: string | undefined
  await run(async (fixture) => {
    baseline = fixture.baseline
    put(osc, consoleWindow)
    return passed
  })
  expect(state.text).toBe(baseline)
  // A test's own paste text is never something the console may put there.
  const pasted = setup()
  const misplaced = pasted.run(async (fixture) => {
    pasted.put(paste, consoleWindow)
    await fixture.readText()
    return passed
  })
  await expect(misplaced).rejects.toThrow(/occupied or changed/)
  const replaced = run(async (fixture) => {
    await fixture.writeText(paste)
    put(osc, consoleWindow)
    await fixture.readText()
    return passed
  })
  await expect(replaced).rejects.toThrow(/occupied or changed/)
})

test("wait for a clipboard another program has open, but not for long", async () => {
  const short = setup()
  short.state.held = 3
  await expect(short.run(async () => passed)).resolves.toEqual(passed)

  const long = setup()
  long.state.held = 1000
  await expect(long.run(async () => passed)).rejects.toThrow(/kept the Windows clipboard open/)
  expect(long.state.writes).toBe(0)
})

test.each([[["Cop&y\tEnter"]], [["&Paste\tCtrl-V", "&Paste"]]])(
  "without exactly one Edit > Paste in the window's own menu, nothing is sent: %j",
  async (edit) => {
    const { adapter, state, run } = setup()
    state.edit = edit
    const pasted = run(async (fixture) => {
      await fixture.writeText(paste)
      await adapter.pasteRoute!.press()
      return passed
    })
    await expect(pasted).rejects.toThrow(/no single Edit > Paste/)
    expect(state.pasted).toEqual([])
    // The other clipboard tests don't paste and still run.
    await run(async (fixture) => {
      expect(await fixture.readText()).toBe(fixture.baseline)
      return passed
    })
  },
)

test("a run without its window ends at the first ownership check, with that reason", async () => {
  const adapter = windowsClipboard(() => {
    throw new Error("no console window")
  })
  await expect(adapter.assertOwned()).rejects.toThrow("no console window")
  await adapter.dispose()
})

test("lost window stops paste and cleanup", async () => {
  const { adapter, state, run } = setup()
  await expect(
    run(async (fixture) => {
      await fixture.writeText(paste)
      state.owned = false
      await adapter.pasteRoute!.press()
      return passed
    }),
  ).rejects.toThrow(/console lost/)
  expect(state.text).toBe(paste)
  expect(state.pasted).toEqual([])
})

/** user32 and kernel32 as far as these calls need them, refusing every argument that doesn't fit its declared type. */
function win32(programOf?: (pid: number) => string) {
  const blocks = new Map<bigint, Uint8Array>()
  const place = (bytes: Uint8Array) => {
    const address = BigInt(blocks.size + 1) * 0x10000n
    blocks.set(address, bytes)
    return address
  }
  const state = { open: false, text: 0n, owner: 0x55n, error: 0, sent: [] as unknown[], formats: [] as number[] }
  const write = (text: unknown, value: string) =>
    (blocks.get(BigInt(text as number)) as Buffer).write(value, "utf16le") / 2
  const menus: Record<string, [text: string, id: number, submenu: bigint][]> = {
    "7": [["&Edit", 0xffffffff, 8n]],
    "8": [["&Paste\tCtrl-V", PASTE, 0n]],
  }
  const items = (menu: unknown) => menus[String(menu)] ?? []
  const calls: Record<string, (...args: any[]) => unknown> = {
    OpenClipboard: (owner) => (owner === 0n && !state.open ? ((state.open = true), 1) : 0),
    CloseClipboard: () => (state.open ? ((state.open = false), 1) : 0),
    EmptyClipboard: () => ((state.text = 0n), (state.owner = 0n), state.open ? 1 : 0),
    CountClipboardFormats: () => (state.text ? 4 : 0),
    GetClipboardOwner: () => state.owner,
    EnumClipboardFormats: (after) => state.formats[state.formats.indexOf(after) + 1] ?? 0,
    GetClipboardFormatNameW: (format, text) => write(text, format === 0xc009 ? "DataObject" : ""),
    GetClassNameW: (hwnd, text) => write(text, hwnd === 0x55n ? "CLIPBRDWNDCLASS" : ""),
    GetWindowThreadProcessId: (_hwnd, pid) => (blocks.get(BigInt(pid)) as Buffer).writeUInt32LE(4242),
    GetClipboardData: (format) => (format === 13 ? state.text : 0n),
    SetClipboardData: (format, memory) => (state.error || format !== 13 ? 0n : (state.text = memory)),
    GetSystemMenu: (hwnd, revert) => (hwnd === consoleWindow && revert === 0 ? 7n : 0n),
    GetMenuItemCount: (menu) => items(menu).length || -1,
    GetMenuItemID: (menu, position) => items(menu)[position]![1],
    GetSubMenu: (menu, position) => items(menu)[position]![2],
    GetMenuStringW(menu, position, text, units, flags) {
      expect([units > 20, flags]).toEqual([true, 0x400])
      return (blocks.get(BigInt(text)) as Buffer).write(items(menu)[position]![0], "utf16le") / 2
    },
    SendMessageTimeoutW: (...sent) => (state.sent.push(sent.slice(0, 6)), state.error ? 0n : 1n),
    // Windows rounds a block up, so what follows the text is not ours.
    GlobalAlloc: (flags, bytes) => (flags === 2 ? place(Buffer.alloc(Number(bytes) + 16, "x")) : 0n),
    GlobalFree: (memory) => (blocks.delete(memory), 0n),
    GlobalLock: (memory) => memory,
    GlobalUnlock: () => 0,
    GlobalSize: (memory) => BigInt(blocks.get(memory)!.length),
    RtlMoveMemory: (to, from, bytes) => blocks.get(to)!.set(blocks.get(from)!.subarray(0, Number(bytes))),
    GetLastError: () => state.error,
  }
  const fits: Record<string, string> = { u64: "bigint", u32: "number", i32: "number", ptr: "number" }
  const ffi: FfiModule = {
    FFIType: { u64: "u64", u32: "u32", i32: "i32", ptr: "ptr", void: "void" },
    ptr: (bytes) => Number(place(bytes)),
    dlopen: (_library, declared) => ({
      symbols: Object.fromEntries(
        Object.entries(declared).map(([name, { args }]) => [
          name,
          (...given: unknown[]) => {
            expect([name, ...given.map((value) => typeof value)]).toEqual([
              name,
              ...args.map((type) => fits[String(type)]),
            ])
            return calls[name]!(...given) as bigint
          },
        ]),
      ),
    }),
  }
  return { os: loadWin32ClipboardOs(ffi, programOf), state, blocks }
}

test("the native calls write a text, read it back without what follows it, and empty the clipboard", () => {
  const { os } = win32()
  expect(os.open()).toBe(true)
  expect(os.open()).toBe(false)
  os.replace(osc)
  expect(os.content()).toEqual({ formats: 4, owner: 0n, text: osc })
  os.replace(null)
  expect(os.content()).toEqual({ formats: 0, owner: 0n, text: null })
  os.close()
  expect(() => os.close()).toThrow(/CloseClipboard failed/)
})

test("a long foreign text is not copied, and a refused write names its error and frees its memory", () => {
  const { os, state, blocks } = win32()
  os.open()
  os.replace("x".repeat(600))
  expect(os.content()).toEqual({ formats: 4, owner: 0n, text: null })
  state.error = 1418
  const before = blocks.size
  expect(() => os.replace(osc)).toThrow("SetClipboardData failed (GetLastError 1418)")
  // One block for the text's own bytes stays in this fake; the clipboard's block is gone.
  expect(blocks.size).toBe(before + 1)
})

test("a refusal can name the formats and the program behind them, but not what they hold", () => {
  const { os, state } = win32((pid) => {
    if (pid !== 4242 || state.error) throw new Error("no such process")
    return "C:\\Windows\\System32\\svchost.exe"
  })
  os.open()
  os.replace(osc)
  state.formats = [13, 0xc009]
  state.owner = 0x55n
  const found = '4 formats (13, "DataObject") from window class "CLIPBRDWNDCLASS" of pid 4242'
  expect(os.holder()).toBe(`${found} (svchost.exe)`)
  state.error = 5
  expect(os.holder()).toBe(`${found} (no such process)`)
  state.owner = 0n
  expect(os.holder()).toBe('4 formats (13, "DataObject") from no window')
})

test("Edit > Paste is found in the window's own menu and sent to that window", () => {
  const { os, state } = win32()
  const [edit] = os.windowMenu(consoleWindow)
  expect(edit).toEqual({ text: "&Edit", id: 0xffffffff, submenu: 8n })
  expect(os.menuItems(edit!.submenu)).toEqual([{ text: "&Paste\tCtrl-V", id: PASTE, submenu: 0n }])
  expect(os.windowMenu(1n)).toEqual([])
  os.menuCommand(consoleWindow, PASTE)
  expect(state.sent).toEqual([[consoleWindow, 0x112, BigInt(PASTE), 0n, 0x22, 1000]])
  state.error = 1460
  expect(() => os.menuCommand(consoleWindow, PASTE)).toThrow(/WM_SYSCOMMAND 65521 failed \(GetLastError 1460\)/)
})
