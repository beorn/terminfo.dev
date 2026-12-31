/**
 * @failure Hosted macOS OSC 0 title verification misgrades Yes/No across the six Mac apps, uses the
 *   wrong card note for VS Code/Cursor vs window-title apps, accepts a broken made-up OSC 7999
 *   control or failed title restore, or diverges on runProbeBatch offline replay (#34529 Piece 14).
 * @level l1
 * @consumer runProbeBatch -> extensions.osc0-icon-title -> readMacOsc0 (hosted macOS only)
 * @testonly none
 */
import { describe, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import type { TermProbeSource } from "@terminfo/probe-defs"
import * as ownedTerminalModule from "./owned-terminal.ts"
import { readMacOsc0, type MacTitleAppId } from "./mac-titles.ts"
import { runProbeBatch } from "./probes/unified.ts"

const SIX_MAC_APPS: readonly [MacTitleAppId, string, string][] = [
  ["cmux", "0.65.2", "macOS uses the window title for the minimized window too."],
  ["warp", "v0.2026.12.09.08.19.stable_01", "macOS uses the window title for the minimized window too."],
  ["iterm2", "3.7.10", "macOS uses the window title for the minimized window too."],
  ["terminal-app", "2.15", "macOS uses the window title for the minimized window too."],
  ["com.microsoft.VSCode", "1.151.0", "The editor has one title per terminal and no icon name."],
  ["cursor", "3.35.4", "The editor has one title per terminal and no icon name."],
]

async function runOsc0(options: {
  readonly appId: MacTitleAppId
  readonly osc0Works?: boolean
  readonly osc2Works?: boolean
  readonly osc7999Mutates?: boolean
  readonly restoreWorks?: boolean
}) {
  const { appId, osc0Works = true, osc2Works = true, osc7999Mutates = false, restoreWorks = true } = options
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")
  if (!probe?.term) throw new Error("extensions.osc0-icon-title probe missing")

  let title = "initial-shell"
  let seenOsc0 = false
  const writes: string[] = []
  const applyWrite = (chunk: string) => {
    writes.push(chunk)
    const m = /^\x1b\](\d+);([^\x07]*)\x07$/.exec(chunk)
    if (!m) return
    const code = Number(m[1])
    const value = m[2]!
    if (code === 2) {
      if (seenOsc0 && !restoreWorks) return
      if (osc2Works) title = value
    } else if (code === 0) {
      seenOsc0 = true
      if (osc0Works) title = value
    } else if (code === 7999 && osc7999Mutates) {
      title = value
    }
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows: 24,
    cols: 80,
    write: applyWrite,
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    measureRenderedWidth: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    readInput: async () => null,
    utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
    locale: () => "en_US.UTF-8",
    readAppSemanticState: (featureId, write) =>
      readMacOsc0(featureId, runId, write, {
        appId,
        readTitle: async () => title,
        settleRereads: 0,
      }),
  }

  const result = await probe.term(source)
  return { result, finalTitle: title, writes }
}

describe("hosted macOS OSC 0 title reader (Piece 14 Commit 1)", () => {
  test.each(SIX_MAC_APPS)(
    "%s (%s) grades Yes with exact ruled card note, grades No when OSC 0 leaves title alone after OSC 2 controls, and restores initial title",
    async (appId, _version, expectedYesNote) => {
      const yes = await runOsc0({ appId, osc0Works: true })
      expect(yes.result.pass).toBe(true)
      expect(yes.result.observation?.outcome).toBe("supported")
      expect(yes.result.observation?.note).toBe(expectedYesNote)
      expect(yes.finalTitle).toBe("initial-shell")

      const no = await runOsc0({ appId, osc0Works: false })
      expect(no.result.pass).toBe(false)
      expect(no.result.observation?.outcome).toBe("unsupported")
      expect(no.finalTitle).toBe("initial-shell")
    },
  )

  test("made-up OSC 7999 changing the title gives open (probe-invalid)", async () => {
    const bad = await runOsc0({ appId: "cmux", osc7999Mutates: true })
    expect(bad.result.observation).toBeUndefined()
    expect(bad.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(bad.result.tests?.[0]?.reason).toMatch(/Made-up OSC 7999/)
  })

  test("failed OSC 2 controls or failed title restoration stay open (probe-todo)", async () => {
    const noControl = await runOsc0({ appId: "iterm2", osc2Works: false })
    expect(noControl.result.observation).toBeUndefined()
    expect(noControl.result.tests?.[0]?.status).toBe("probe-todo")
    expect(noControl.result.tests?.[0]?.reason).toMatch(/OSC 2 positive controls/)

    const badRestore = await runOsc0({ appId: "terminal-app", restoreWorks: false })
    expect(badRestore.result.observation).toBeUndefined()
    expect(badRestore.result.tests?.[0]?.status).toBe("probe-todo")
    expect(badRestore.result.tests?.[0]?.reason).toMatch(/restoration was not read back/)
  })

  test("runProbeBatch wires macOsc0 through real offline replay for editor apps (bypassing readNativeEditorState)", async () => {
    let title = "vscode-before"
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      const m = /\x1b\]([02]);([^\x07]*)\x07/.exec(text)
      if (m) title = m[2]!
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T06:00:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows: 24,
      cols: 80,
      stdout: "24 80\n",
      stderr: "",
    }
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc0-icon-title"],
        captureRunId: "0123456789abcdef0123456789abcdef",
        subject: { kind: "term", id: "com.microsoft.VSCode", version: "1.151.0", os: "macos" },
        ownedTerminal: {
          geometrySource: measuredGeometry.source,
          geometryAtGrant: measuredGeometry,
          summary: "{}",
          readGeometry: async () => measuredGeometry,
          readAppSemanticState: async () => ({
            status: "unavailable",
            reason: "Native editor API supplies no typed observable for this row",
          }),
          dispose: async () => {},
        },
        macOsc0: {
          appId: "com.microsoft.VSCode",
          readTitle: async () => title,
          settleRereads: 0,
        },
      })
      const row = batch.results.find((entry) => entry.featureId === "extensions.osc0-icon-title")
      expect(row?.status, row?.reason).toBe("supported")
      expect(title).toBe("vscode-before")
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
    }
  })
})
