/**
 * @failure Hosted macOS OSC 0 / OSC 1 window-title and icon-name verification misgrades Yes/No across
 *   the six Mac apps, uses wrong card notes for VS Code/Cursor vs window-title apps, misses a delayed
 *   made-up OSC 7999 mutation, clicks the Dock instead of using kAXMinimizedAttribute, continues a run
 *   after unminimize fails, or schedules OSC 1 before other rows / after OSC 8 links (#34529 Piece 14).
 * @level l1
 * @consumer runProbeBatch -> extensions.osc0-icon-title & extensions.osc1-icon -> readMacOsc0 / readMacOsc1
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import type { TermProbeSource } from "@terminfo/probe-defs"
import { createDarwinOsc1WindowControl, type DarwinOsc1WindowControl } from "./darwin-input.ts"
import * as ownedTerminalModule from "./owned-terminal.ts"
import {
  MacWindowRestoreFailed,
  readMacOsc0,
  readMacOsc1,
  type MacOsc1Driver,
  type MacTitleAppId,
} from "./mac-titles.ts"
import { runProbeBatch, scheduleAppProbes } from "./probes/unified.ts"

const SIX_MAC_APPS: readonly [MacTitleAppId, string, string][] = [
  ["cmux", "0.65.2", "macOS uses the window title for the minimized window too."],
  ["warp", "v0.2026.12.09.08.19.stable_01", "macOS uses the window title for the minimized window too."],
  ["iterm2", "3.7.10", "macOS uses the window title for the minimized window too."],
  ["terminal-app", "2.15", "macOS uses the window title for the minimized window too."],
  ["com.microsoft.VSCode", "1.151.0", "The editor has one title per terminal and no icon name."],
  ["cursor", "3.35.4", "The editor has one title per terminal and no icon name."],
]

function makeBaseSource(
  write: (text: string) => void,
  readAppSemanticState: TermProbeSource["readAppSemanticState"],
): TermProbeSource {
  return {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows: 24,
    cols: 80,
    write,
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
    readAppSemanticState,
  }
}

async function runOsc0(options: {
  readonly appId: MacTitleAppId
  readonly osc0Works?: boolean
  readonly osc2Works?: boolean
  readonly osc7999Mutates?: boolean
  readonly osc7999DelayedReads?: number
  readonly restoreWorks?: boolean
}) {
  const {
    appId,
    osc0Works = true,
    osc2Works = true,
    osc7999Mutates = false,
    osc7999DelayedReads = 0,
    restoreWorks = true,
  } = options
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")
  if (!probe?.term) throw new Error("extensions.osc0-icon-title probe missing")

  let title = "initial-shell"
  let seenOsc0 = false
  let pendingUnknown: { value: string; afterReads: number } | undefined
  const applyWrite = (chunk: string) => {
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
      if (osc7999DelayedReads > 0) pendingUnknown = { value, afterReads: osc7999DelayedReads }
      else title = value
    }
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source = makeBaseSource(applyWrite, (featureId, write) =>
    readMacOsc0(featureId, runId, write, {
      appId,
      readTitle: async () => {
        if (pendingUnknown) {
          if (pendingUnknown.afterReads <= 0) {
            title = pendingUnknown.value
            pendingUnknown = undefined
          } else {
            pendingUnknown.afterReads -= 1
          }
        }
        return title
      },
      settleRereads: osc7999DelayedReads > 0 ? osc7999DelayedReads + 1 : 0,
    }),
  )

  const result = await probe.term(source)
  return { result, finalTitle: title }
}

async function runOsc1(options: {
  readonly appId: MacTitleAppId
  readonly behavior:
    | "tab-yes"
    | "minimized-yes"
    | "window-no-kind1"
    | "nowhere-no-kind2"
    | "tab-missing-A"
    | "minimized-unreadable"
    | "editor-outer-B"
    | "editor-dock-B"
    | "osc7999-delayed-mutates"
    | "unminimize-fails"
  readonly hasTabBar?: boolean
  readonly compositeDockFormat?: boolean
}) {
  const { appId, behavior, hasTabBar = false, compositeDockFormat = false } = options
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc1-icon")
  if (!probe?.term) throw new Error("extensions.osc1-icon probe missing")

  let title = "initial-shell"
  let tab = "initial-shell"
  let dockTitle = "initial-shell"
  let outerTitle = "[Extension Development Host] Editor"
  let pendingUnknown: { value: string; afterReads: number } | undefined
  let minimizeCalls = 0
  let unminimizeCalls = 0

  const formatDock = (raw: string) => (compositeDockFormat ? `runner — ${raw} — -zsh — 120×30` : raw)

  const applyWrite = (chunk: string) => {
    for (const m of chunk.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
      const code = Number(m[1])
      const value = m[2]!
      if (code === 2 || code === 0) {
        title = value
        if (behavior !== "tab-missing-A") tab = value
        if (appId !== "com.microsoft.VSCode" && appId !== "cursor") {
          dockTitle = formatDock(value)
        } else {
          dockTitle = outerTitle
        }
      } else if (code === 7999 && behavior === "osc7999-delayed-mutates") {
        pendingUnknown = { value, afterReads: 1 }
      } else if (code === 1) {
        if (behavior === "tab-yes") tab = value
        else if (behavior === "minimized-yes") dockTitle = formatDock(value)
        else if (behavior === "window-no-kind1") title = value
        else if (behavior === "editor-outer-B") outerTitle = `Editor — ${value}`
        else if (behavior === "editor-dock-B") dockTitle = `Editor — ${value}`
      }
    }
  }

  const windowControl: DarwinOsc1WindowControl = {
    inspectWindowState: async () => ({
      windowCount: 1,
      axTitle: title,
      minimized: false,
      tabGroupCount: hasTabBar ? 1 : 0,
      tabs: hasTabBar ? [{ role: "AXRadioButton", subrole: "AXTabButton", title: tab }] : [],
      dockReadable: behavior !== "minimized-unreadable",
      dockMinimized: [],
    }),
    minimize: async () => {
      minimizeCalls += 1
      return {
        minimized: true,
        dockReadable: behavior !== "minimized-unreadable",
        dockBefore: ["Other App"],
        dockAfter: behavior === "minimized-unreadable" ? [] : ["Other App", dockTitle],
        newDockItems: behavior === "minimized-unreadable" ? [] : [dockTitle],
        cgNameWhileMinimized: dockTitle,
        axTitleWhileMinimized: dockTitle,
      }
    },
    unminimize: async () => {
      unminimizeCalls += 1
      if (behavior === "unminimize-fails") throw new Error("window stayed minimized")
      return { restored: true, keyProof: "frontmost=true pid=1234" }
    },
  }

  const driver: MacOsc1Driver = {
    appId,
    nonce: () => "abcd1234",
    settleRereads: behavior === "osc7999-delayed-mutates" ? 2 : 0,
    readTitle: async () => {
      if (pendingUnknown) {
        if (pendingUnknown.afterReads <= 0) {
          title = pendingUnknown.value
          pendingUnknown = undefined
        } else {
          pendingUnknown.afterReads -= 1
        }
      }
      return title
    },
    ...(appId === "com.microsoft.VSCode" || appId === "cursor" ? { readOuterWindowTitle: async () => outerTitle } : {}),
    ...(appId === "iterm2"
      ? {
          readITermTabState: async () => ({
            windowCount: 1,
            tabCount: 1,
            tabTitle: tab,
            presentationName: tab,
            autoName: tab,
            terminalIconName: tab,
            terminalWindowName: title,
          }),
        }
      : {}),
    windowControl,
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source = makeBaseSource(applyWrite, (featureId, write) => readMacOsc1(featureId, runId, write, driver))
  const result = await probe.term(source)
  return { result, finalTitle: title, minimizeCalls, unminimizeCalls }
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

  test("made-up OSC 7999 is settled with patience and a late mutation gives open (probe-invalid)", async () => {
    const delayed = await runOsc0({ appId: "cmux", osc7999Mutates: true, osc7999DelayedReads: 1 })
    expect(delayed.result.observation).toBeUndefined()
    expect(delayed.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(delayed.result.tests?.[0]?.reason).toMatch(/Made-up OSC 7999/)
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
})

describe("hosted macOS OSC 1 icon-name reader (Piece 14 Commit 2)", () => {
  test("VS Code & Cursor ruling: tab->B is No, unchanged+neither is No, B in outer/Dock is open", async () => {
    for (const appId of ["com.microsoft.VSCode", "cursor"] as const) {
      const changed = await runOsc1({ appId, behavior: "window-no-kind1" })
      expect(changed.result.observation?.outcome).toBe("unsupported")
      expect(changed.result.observation?.note).toBe("The command changes the terminal's title instead.")
      expect(changed.minimizeCalls).toBe(2)
      expect(changed.unminimizeCalls).toBe(2)

      const nowhere = await runOsc1({ appId, behavior: "nowhere-no-kind2" })
      expect(nowhere.result.observation?.outcome).toBe("unsupported")
      expect(nowhere.result.observation?.note).toBe(
        "The command doesn't change the terminal's title, and the editor has no icon name.",
      )

      const outerB = await runOsc1({ appId, behavior: "editor-outer-B" })
      expect(outerB.result.observation).toBeUndefined()
      expect(outerB.result.tests?.[0]?.status).toBe("probe-todo")
      expect(outerB.result.tests?.[0]?.reason).toMatch(/editor's outer window title/)

      const dockB = await runOsc1({ appId, behavior: "editor-dock-B" })
      expect(dockB.result.observation).toBeUndefined()
      expect(dockB.result.tests?.[0]?.status).toBe("probe-todo")
      expect(dockB.result.tests?.[0]?.reason).toMatch(/minimized window/)
    }
  })

  test("terminal apps: Yes in tab (iTerm2), Yes in composite minimized Dock tile (Terminal.app), No kind 1, No kind 2 with witnessed no-tab-bar, open on unreadable/missing-A", async () => {
    const itermYes = await runOsc1({ appId: "iterm2", behavior: "tab-yes" })
    expect(itermYes.result.observation?.outcome).toBe("supported")
    expect(itermYes.result.observation?.note).toContain("tab title")
    expect(itermYes.finalTitle).toBe("initial-shell")

    const termMinYes = await runOsc1({ appId: "terminal-app", behavior: "minimized-yes", compositeDockFormat: true })
    expect(termMinYes.result.observation?.outcome).toBe("supported")
    expect(termMinYes.result.observation?.note).toContain("minimized window")

    const noKind1 = await runOsc1({ appId: "warp", behavior: "window-no-kind1", hasTabBar: true })
    expect(noKind1.result.observation?.outcome).toBe("unsupported")
    expect(noKind1.result.observation?.note).toBe("The command changes the window title instead.")

    const noKind2 = await runOsc1({ appId: "cmux", behavior: "nowhere-no-kind2", hasTabBar: false })
    expect(noKind2.result.observation?.outcome).toBe("unsupported")
    expect(noKind2.result.observation?.note).toBe(
      "The command changes neither the window title, the tab nor the name of the minimized window.",
    )
    const parsedNo2 = JSON.parse(noKind2.result.response!) as { tabTitle: { hasPlace: boolean; source: string } }
    expect(parsedNo2.tabTitle.hasPlace).toBe(false)
    expect(parsedNo2.tabTitle.source).toMatch(/1 window, 0 AXTabGroup/)

    // If tab bar exists but did NOT show A after OSC 2, absence of B stays open (never false No!).
    const tabMissingA = await runOsc1({ appId: "warp", behavior: "tab-missing-A", hasTabBar: true })
    expect(tabMissingA.result.observation).toBeUndefined()
    expect(tabMissingA.result.tests?.[0]?.status).toBe("probe-todo")
    expect(tabMissingA.result.tests?.[0]?.reason).toMatch(/tab title did not show OSC 2 title A/)

    // If Dock is unreadable, stays open naming minimized window title.
    const minUnreadable = await runOsc1({ appId: "cmux", behavior: "minimized-unreadable" })
    expect(minUnreadable.result.observation).toBeUndefined()
    expect(minUnreadable.result.tests?.[0]?.status).toBe("probe-todo")
    expect(minUnreadable.result.tests?.[0]?.reason).toMatch(/minimized window title could not be read/)

    // Delayed made-up OSC 7999 mutation is caught by settledTitle -> probe-invalid.
    const late7999 = await runOsc1({ appId: "cmux", behavior: "osc7999-delayed-mutates" })
    expect(late7999.result.observation).toBeUndefined()
    expect(late7999.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(late7999.result.tests?.[0]?.reason).toMatch(/Made-up OSC 7999/)
  })

  test("Condition 1: Dock is read-only (never pressed in main.swift), minimize refuses off GitHub-hosted Mac, and unminimize failure stops runProbeBatch with MacWindowRestoreFailed", async () => {
    const swift = readFileSync(resolve(import.meta.dirname, "../../../native/darwin-input/main.swift"), "utf8")
    const dockSectionStart = swift.indexOf("func readDockMinimizedTitles()")
    const dockSectionEnd = swift.indexOf("func axBool(", dockSectionStart)
    const dockFn = swift.slice(dockSectionStart, dockSectionEnd)
    expect(dockFn).toContain("AXMinimizedWindowDockItem")
    expect(dockFn).not.toContain("AXPress")
    expect(dockFn).not.toContain("AXUIElementPerformAction")

    const offHosted = createDarwinOsc1WindowControl({
      helperPath: "/fixture/darwin-input-helper",
      appPid: 1234,
      windowId: 56,
      platform: "darwin",
      env: {},
    })
    await expect(offHosted.minimize()).rejects.toThrow(/GitHub-hosted macOS runner/)
    await expect(offHosted.unminimize()).rejects.toThrow(/GitHub-hosted macOS runner/)

    // Through real runProbeBatch: if unminimize fails, the entire run stops with MacWindowRestoreFailed.
    let title = "before-stop"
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
      await expect(
        runProbeBatch({
          ids: ["extensions.osc1-icon"],
          captureRunId: "0123456789abcdef0123456789abcdef",
          subject: { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
          ownedTerminal: {
            geometrySource: measuredGeometry.source,
            geometryAtGrant: measuredGeometry,
            summary: "{}",
            readGeometry: async () => measuredGeometry,
            dispose: async () => {},
          },
          macOsc1: {
            appId: "cmux",
            readTitle: async () => title,
            settleRereads: 0,
            windowControl: {
              inspectWindowState: async () => ({
                windowCount: 1,
                axTitle: title,
                minimized: false,
                tabGroupCount: 0,
                tabs: [],
                dockReadable: true,
                dockMinimized: [],
              }),
              minimize: async () => ({
                minimized: true,
                dockReadable: true,
                dockBefore: [],
                dockAfter: [title],
                newDockItems: [title],
                cgNameWhileMinimized: title,
                axTitleWhileMinimized: title,
              }),
              unminimize: async () => {
                throw new Error("window did not return")
              },
            },
          },
        }),
      ).rejects.toBeInstanceOf(MacWindowRestoreFailed)
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
    }
  })

  test("Condition 2: scheduleAppProbes places extensions.osc1-icon after other rows and strictly before extensions.osc8 links", () => {
    const requested = [
      { id: "extensions.osc8" },
      { id: "extensions.osc1-icon" },
      { id: "extensions.osc0-icon-title" },
      { id: "modes.color-scheme-reporting" },
      { id: "extensions.osc110-reset-fg" },
      { id: "modes.deccolm" },
    ]
    const ordered = scheduleAppProbes(requested, "cmux", true, true).map((p) => p.id)
    expect(ordered.slice(-2)).toEqual(["extensions.osc1-icon", "extensions.osc8"])
    expect(ordered.indexOf("modes.deccolm")).toBeLessThan(ordered.indexOf("extensions.osc1-icon"))
    expect(ordered.indexOf("extensions.osc110-reset-fg")).toBeLessThan(ordered.indexOf("extensions.osc1-icon"))

    const withoutLinks = scheduleAppProbes(requested, "cmux", false, true).map((p) => p.id)
    expect(withoutLinks.at(-1)).toBe("extensions.osc1-icon")
  })
})
