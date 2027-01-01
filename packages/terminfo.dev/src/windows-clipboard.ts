import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { PasteRoute } from "@terminfo/probe-defs"
import { createClipboardTransaction, type ClipboardAdapter } from "./linux-clipboard.ts"

/** What the clipboard holds while this process has it open. It is compared, never logged. */
export interface ClipboardContent {
  /** How many formats are on it. Zero means it is empty. */
  readonly formats: number
  /** The window that filled it, or 0 when no window did. */
  readonly owner: bigint
  /** Its text, or null when there is none short enough to be one of our test texts. */
  readonly text: string | null
}

export interface WindowMenuItem {
  readonly text: string
  readonly id: number
  readonly submenu: bigint
}

/** The native calls: windows-user32.ts in a run, a fake in tests. From `open` to `close` nothing may wait. */
export interface Win32ClipboardOs {
  /** False while another program has it open. */
  open(): boolean
  close(): void
  /** When `readText` is false, inspects only format count and owner without reading clipboard data bytes. */
  content(readText?: boolean): ClipboardContent
  /** Names the formats on it and the program that filled it, never what they hold. For a refusal. */
  holder(): string
  /** Empties the clipboard, then puts the text there, if one is given. */
  replace(text: string | null): void
  windowMenu(hwnd: bigint): readonly WindowMenuItem[]
  menuItems(menu: bigint): readonly WindowMenuItem[]
  /** The same message a click on this entry of the window's menu sends. */
  menuCommand(hwnd: bigint, id: number): void
}

/** This run's own console window, once its pictures and its keys are proven. */
export interface OwnedConsole {
  readonly hwnd: bigint
  readonly os: Win32ClipboardOs
  assertOwned(): void
  /** One action on the window, with its identity, size and focus checked before and after. */
  step(act: () => void): Promise<void>
}

const testText = /^terminfo-(?:paste|osc52)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const sameWindow = (left: bigint, right: bigint) => (left & 0xffffffffn) === (right & 0xffffffffn)

/** "&Paste\tCtrl-V" is shown as "Paste". The number behind it is read from this window, never assumed. */
function pasteCommand({ os, hwnd }: OwnedConsole): { id?: number; binding: string } {
  const named = (items: readonly WindowMenuItem[], name: string) =>
    items.filter(({ text }) => text.split("\t")[0]!.replaceAll("&", "") === name)
  const edit = named(os.windowMenu(hwnd), "Edit")
  const paste = edit.length === 1 ? named(os.menuItems(edit[0]!.submenu), "Paste") : []
  return paste.length === 1
    ? { id: paste[0]!.id, binding: `command ${paste[0]!.id} in this console window's own menu` }
    : {
        binding: `this console window's own menu has no single Edit > Paste (${edit.length} Edit, ${paste.length} Paste)`,
      }
}

/**
 * The clipboard of a disposable Windows machine, for the run's own classic console. The job has emptied it before
 * anything else ran. From then on it may hold only our own test text, or the text the console was asked to put there.
 * Anything else ends the run without being printed or overwritten.
 */
export function windowsClipboard(ownedConsole: () => OwnedConsole): ClipboardAdapter {
  const baseline = `terminfo-baseline-${randomUUID()}`
  /** The text we expect to find, or null while the clipboard must be empty. */
  let last: string | null = null
  let ended = false
  let refused: unknown

  const owned = (): OwnedConsole => {
    if (refused) throw refused
    if (ended) throw new Error("Windows clipboard fixture has ended")
    const own = ownedConsole()
    own.assertOwned()
    return own
  }

  /** Compare, and write when asked, while no other program can change the clipboard. */
  const access = async (write?: string | null): Promise<string | null> => {
    const { os, hwnd } = owned()
    try {
      // Windows itself opens the clipboard for a moment after each change.
      for (let wait = 10; !os.open(); wait *= 2) {
        if (wait > 500) throw new Error("Another program kept the Windows clipboard open")
        await sleep(wait)
      }
      try {
        // When `last === null`, the clipboard must be empty; pass `false` so pre-existing clipboard contents are never read.
        const { formats, owner, text } = os.content(last !== null)
        const expected = last === null ? formats === 0 : text === last
        // The console may replace our starting text, and only with the random text an OSC 52 test sent it.
        const written = last === baseline && !!text?.startsWith("terminfo-osc52-") && testText.test(text)
        const foreignWindow = last !== null && owner !== 0n && !sameWindow(owner, hwnd)
        if (foreignWindow || !(expected || written)) {
          const wanted = last === null ? "an empty one" : "our own test text"
          throw new Error(
            `The Windows clipboard is occupied or changed outside this test: expected ${wanted}, found ${os.holder()}`,
          )
        }
        if (write !== undefined) os.replace(write)
        last = write === undefined ? text : write
      } finally {
        os.close()
      }
      return last
    } catch (error) {
      refused = error
      throw error
    }
  }

  return {
    pasteboard: "windows",
    pasteboardApp: "conhost",
    profile: "default",
    config: null,
    permissions: "clipboard: read=allow,write=allow",
    summary: "Windows disposable conhost clipboard",
    // Read at each use: the run binds its window only after this adapter exists.
    get pasteRoute(): PasteRoute {
      const { id, binding } = pasteCommand(ownedConsole())
      return {
        selection: "clipboard",
        label: "Edit > Paste",
        binding,
        async press() {
          if (id === undefined) throw new Error(binding)
          if (!last?.startsWith("terminfo-paste-")) throw new Error("No test text to paste")
          await access()
          const { os, hwnd, step } = owned()
          await step(() => os.menuCommand(hwnd, id))
        },
      }
    },
    async assertOwned() {
      owned()
    },
    withClipboardFixture: createClipboardTransaction(
      baseline,
      {
        async readText(trace, kind, verify) {
          await verify()
          if (last === null) await access(baseline)
          const text = await access()
          if (text === null) throw new Error("The Windows clipboard did not keep the test text")
          trace({ kind, at: new Date().toISOString(), length: text.length })
          return text
        },
        async writeText(text, trace, kind, verify) {
          await verify()
          // The transaction restores after every failure, so the first refusal must come through here too.
          if (last === null) throw refused ?? new Error("The Windows clipboard was never filled")
          if (text !== baseline && !testText.test(text)) throw new Error("Expected a clipboard test text")
          await access(text)
          trace({ kind, at: new Date().toISOString(), length: text.length })
        },
      },
      { foreignReadDigest: "omit" },
    ),
    async dispose() {
      if (ended) return
      try {
        if (last !== null && !refused) await access(null)
      } finally {
        ended = true
      }
    },
  }
}
