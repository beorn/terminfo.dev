import { randomUUID } from "node:crypto"
import { createClipboardTransaction, type ClipboardAdapter } from "./linux-clipboard.ts"

const probes = new Set([
  "extensions.clipboard-paste",
  "extensions.osc52-clipboard",
  "extensions.osc52-read",
  "extensions.osc52-write",
  "modes.bracketed-paste",
])

export function conhostClipboardSelection(ids: readonly string[] | undefined): boolean {
  return !!ids?.length && ids.every((id) => probes.has(id))
}

/** Native access is synchronous inside OpenClipboard/CloseClipboard. Only the empty
 * starting clipboard and text owned by this run's exact console can reach the callback. */
export interface ConsoleClipboard {
  access(change: (current: string | null) => string | null | undefined): void
  paste(): void
}

const fixtureText = /^terminfo-(?:paste|osc52)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

/** Created only for the verified hosted console. Nothing opens the clipboard before the
 * first selected probe, when the capture has bound the window and raw VT input is live. */
export function windowsClipboard(assertOwned: () => Promise<ConsoleClipboard>): ClipboardAdapter {
  const baseline = `terminfo-baseline-${randomUUID()}`
  let last: string | null = null
  let disposed = false
  let refused: unknown
  const check = async () => {
    if (refused) throw refused
    if (disposed) throw new Error("Windows clipboard fixture has ended")
    return assertOwned()
  }
  const access = async (write?: string | null, observe = false) => {
    try {
      const os = await check()
      os.access((current) => {
        if (current !== last) {
          // Only a terminal OSC 52 write may change the nonce independently.
          if (!observe || last !== baseline || !current?.startsWith("terminfo-osc52-") || !fixtureText.test(current)) {
            throw new Error("The Windows clipboard is occupied or changed outside this test")
          }
        }
        last = write === undefined ? current : write
        return write
      })
      return last
    } catch (error) {
      refused = error
      throw error
    }
  }
  const transaction = createClipboardTransaction(
    baseline,
    {
      async readText(trace, kind, verify) {
        await verify()
        if (last === null) await access(baseline)
        const text = await access(undefined, kind === "clipboard-read")
        if (text === null) throw new Error("Windows clipboard did not retain the test value")
        trace({ kind, at: new Date().toISOString(), length: text.length })
        return text
      },
      async writeText(text, trace, kind, verify) {
        await verify()
        if (last === null) throw new Error("Windows clipboard was never seeded")
        if (text !== baseline && !fixtureText.test(text)) throw new Error("Expected a clipboard test nonce")
        await access(text)
        trace({ kind, at: new Date().toISOString(), length: text.length })
      },
    },
    { foreignReadDigest: "omit" },
  )
  return {
    pasteboard: "windows",
    pasteboardApp: "conhost",
    profile: "default",
    config: null,
    permissions: "clipboard: read=allow,write=allow",
    summary: "Windows disposable conhost clipboard",
    withClipboardFixture: transaction,
    assertOwned: async () => {
      await check()
    },
    pasteRoute: {
      selection: "clipboard",
      label: "Edit > Paste",
      binding: "The owned conhost window's current system menu",
      async press() {
        if (!last?.startsWith("terminfo-paste-")) throw new Error("No paste nonce in this test")
        const os = await check()
        await access()
        os.paste()
      },
    },
    async dispose() {
      if (disposed) return
      try {
        if (last !== null && !refused) await access(null)
      } finally {
        disposed = true
      }
    },
  }
}
