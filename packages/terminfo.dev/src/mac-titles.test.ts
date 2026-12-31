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
import type { ProbeAssertion, TermProbeSource } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { createDarwinOsc1WindowControl, type DarwinOsc1WindowControl } from "./darwin-input.ts"
import * as ownedTerminalModule from "./owned-terminal.ts"
import {
  CHROME_BASE_QUIET_MS,
  CHROME_DELAY_MULTIPLIER,
  CHROME_MAX_SETTLE_MS,
  CHROME_NOT_AT_REST_REASON,
  CHROME_POLL_MS,
  diffOutsideTextArea,
  MacWindowRestoreFailed,
  readMacOsc0,
  readMacOsc1,
  type MacOsc1ChromePhase,
  type MacOsc1ChromeShot,
  type MacOsc1ChromeStepRecord,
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

function makeChromeShot(options: {
  readonly ref: string
  readonly chromeFill: readonly [number, number, number, number]
  readonly insideFill?: readonly [number, number, number, number]
}): MacOsc1ChromeShot {
  const width = 10
  const height = 8
  const textArea = { x: 2, y: 2, width: 6, height: 4 }
  const rgba = new Uint8Array(width * height * 4)
  const inside = options.insideFill ?? [0, 0, 0, 255]
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const inText =
        px >= textArea.x && px < textArea.x + textArea.width && py >= textArea.y && py < textArea.y + textArea.height
      const pxColor = inText ? inside : options.chromeFill
      const idx = (py * width + px) * 4
      rgba[idx] = pxColor[0]
      rgba[idx + 1] = pxColor[1]
      rgba[idx + 2] = pxColor[2]
      rgba[idx + 3] = pxColor[3]
    }
  }
  return { ref: options.ref, width, height, rgba, textArea }
}

async function runOsc1(options: {
  readonly appId: MacTitleAppId
  readonly behavior:
    | "tab-yes"
    | "minimized-yes"
    | "title-bar-yes"
    | "title-bar-only-B"
    | "both-yes"
    | "window-no-kind1"
    | "nowhere-no-kind2"
    | "tab-missing-A"
    | "minimized-unreadable"
    | "editor-outer-B"
    | "editor-dock-B"
    | "osc7999-delayed-mutates"
    | "unminimize-fails"
    | "minimize-throws-unminimize-ok"
    | "minimize-throws-unminimize-fails"
    | "iterm-inner-only-B"
    | "iterm-tab-title-null"
    | "chrome-changed-after-B"
    | "chrome-no-change-after-A"
    | "chrome-moved-after-7999"
    | "chrome-unavailable"
  readonly hasTabBar?: boolean
  readonly compositeDockFormat?: boolean
}) {
  const { appId, behavior, hasTabBar = false, compositeDockFormat = false } = options
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc1-icon")
  if (!probe?.term) throw new Error("extensions.osc1-icon probe missing")

  let title = "initial-shell"
  let tab: string | null = "initial-shell"
  let itermInner = "initial-shell"
  let dockTitle = "initial-shell"
  let outerTitle = "[Extension Development Host] Editor"
  let pendingUnknown: { value: string; afterReads: number } | undefined
  let minimizeCalls = 0
  let unminimizeCalls = 0
  let clockMs = 0
  let barTitle: string | undefined
  const eventLog: string[] = []

  const formatDock = (raw: string) => (compositeDockFormat ? `runner — ${raw} — -zsh — 120×30` : raw)

  const applyWrite = (chunk: string) => {
    for (const m of chunk.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
      const code = Number(m[1])
      const value = m[2]!
      if (code === 2 || code === 0) {
        title = value
        if (behavior === "iterm-tab-title-null") {
          tab = null
          itermInner = value
        } else if (behavior !== "tab-missing-A") {
          tab = value
          itermInner = value
        }
        if (appId !== "com.microsoft.VSCode" && appId !== "cursor") {
          dockTitle = formatDock(value)
        } else {
          dockTitle = outerTitle
        }
      } else if (code === 7999 && behavior === "osc7999-delayed-mutates") {
        pendingUnknown = { value, afterReads: 1 }
      } else if (code === 1) {
        if (behavior === "tab-yes") {
          tab = value
          itermInner = value
        } else if (behavior === "minimized-yes") {
          dockTitle = formatDock(value)
        } else if (behavior === "title-bar-yes") {
          // As Terminal 2.15 does it: the text goes beside the title, in the title bar and under the minimized window.
          barTitle = `runner — ${title} — ${value} — bun — 120×30`
          dockTitle = barTitle
        } else if (behavior === "title-bar-only-B") {
          barTitle = `runner — ${value} — bun — 120×30`
        } else if (behavior === "both-yes") {
          tab = value
          itermInner = value
          dockTitle = formatDock(value)
        } else if (behavior === "window-no-kind1") {
          title = value
        } else if (behavior === "editor-outer-B") {
          outerTitle = `Editor — ${value}`
        } else if (behavior === "editor-dock-B") {
          dockTitle = `Editor — ${value}`
        } else if (behavior === "iterm-inner-only-B") {
          itermInner = value
        }
      }
    }
  }

  const matchOurText = (actual: string, expected: string): "whole" | "part" | "none" =>
    actual === expected ? "whole" : actual.includes(expected) ? "part" : "none"

  const windowControl: DarwinOsc1WindowControl = {
    inspectWindowState: async () => ({
      windowCount: 1,
      axTitle: barTitle ?? title,
      minimized: false,
      tabGroupCount: hasTabBar ? 1 : 0,
      tabs: hasTabBar && tab !== null ? [{ role: "AXRadioButton", subrole: "AXTabButton", title: tab }] : [],
      dockReadable: behavior !== "minimized-unreadable",
    }),
    minimize: async (expectedText: string) => {
      minimizeCalls += 1
      eventLog.push("minimize")
      if (behavior === "minimize-throws-unminimize-ok" || behavior === "minimize-throws-unminimize-fails") {
        throw new Error("window did not report kAXMinimizedAttribute=true within 2 s")
      }
      const readable = behavior !== "minimized-unreadable"
      return {
        minimized: true,
        dockReadable: readable,
        ours: readable ? "yes" : "no",
        ourText: readable ? matchOurText(dockTitle, expectedText) : "none",
        newDockItemCount: readable ? 1 : 0,
      }
    },
    unminimize: async () => {
      unminimizeCalls += 1
      eventLog.push("unminimize")
      if (behavior === "unminimize-fails" || behavior === "minimize-throws-unminimize-fails") {
        throw new Error("window stayed minimized")
      }
      return { restored: true, keyProof: "frontmost=true pid=1234" }
    },
  }

  const captureChrome =
    appId === "warp" || appId === "cmux"
      ? behavior === "chrome-unavailable"
        ? async () => {
            throw new Error("calibrated text-area bounds unavailable")
          }
        : async (phase: MacOsc1ChromePhase): Promise<MacOsc1ChromeShot> => {
            eventLog.push(`chrome:${phase}`)
            const ref = `sha256:${phase.replace(/[^a-z0-9]/gi, "").padEnd(64, "0")}`
            // Vary inside-text-area fill on every phase (like a blinking cursor) to prove only OUTSIDE pixels count.
            const insideFill: readonly [number, number, number, number] =
              phase === "before-A"
                ? [10, 10, 10, 255]
                : phase === "after-A"
                  ? [20, 20, 20, 255]
                  : phase === "after-7999"
                    ? [30, 30, 30, 255]
                    : [40, 40, 40, 255]
            let chromeFill: readonly [number, number, number, number]
            if (phase === "before-A") {
              chromeFill = [100, 100, 100, 255]
            } else if (phase === "after-A") {
              chromeFill = behavior === "chrome-no-change-after-A" ? [100, 100, 100, 255] : [140, 140, 140, 255]
            } else if (phase === "after-7999") {
              chromeFill = behavior === "chrome-moved-after-7999" ? [150, 150, 150, 255] : [140, 140, 140, 255]
            } else {
              chromeFill = behavior === "chrome-changed-after-B" ? [180, 180, 180, 255] : [140, 140, 140, 255]
            }
            return makeChromeShot({ ref, chromeFill, insideFill })
          }
      : undefined

  const driver: MacOsc1Driver = {
    appId,
    nonce: () => "abcd1234",
    settleRereads: behavior === "osc7999-delayed-mutates" ? 2 : 0,
    now: () => clockMs,
    sleepMs: async (ms) => {
      clockMs += ms
    },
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
            presentationName: itermInner,
            autoName: itermInner,
            terminalIconName: itermInner,
            terminalWindowName: title,
          }),
        }
      : {}),
    ...(captureChrome ? { captureChrome } : {}),
    windowControl,
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source = makeBaseSource(applyWrite, (featureId, write) => readMacOsc1(featureId, runId, write, driver))
  const result = await probe.term(source)
  return { result, finalTitle: title, minimizeCalls, unminimizeCalls, eventLog }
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

  test("exact Yes card wording (tab only, minimized only, both) and Terminal.app 0 AXTabGroup no-tab-bar", async () => {
    const itermTabYes = await runOsc1({ appId: "iterm2", behavior: "tab-yes" })
    expect(itermTabYes.result.observation?.outcome).toBe("supported")
    expect(itermTabYes.result.observation?.note).toBe("The command changes the tab's title, not the window title.")
    expect(itermTabYes.finalTitle).toBe("initial-shell")

    const termMinYes = await runOsc1({ appId: "terminal-app", behavior: "minimized-yes", compositeDockFormat: true })
    expect(termMinYes.result.observation?.outcome).toBe("supported")
    expect(termMinYes.result.observation?.note).toBe(
      "The command changes the name of the minimized window, not the window title.",
    )

    const termBarYes = await runOsc1({ appId: "terminal-app", behavior: "title-bar-yes", compositeDockFormat: true })
    expect(termBarYes.result.observation?.outcome).toBe("supported")
    expect(termBarYes.result.observation?.note).toBe(
      "The command's text appears beside the window title, in the title bar and in the name of the minimized window.",
    )
    const termBarOnly = await runOsc1({ appId: "terminal-app", behavior: "title-bar-only-B" })
    expect(termBarOnly.result.tests?.[0]?.status).toBe("probe-todo")
    expect(termBarOnly.result.tests?.[0]?.reason).toMatch(/appeared in the title bar/)

    const itermBothYes = await runOsc1({ appId: "iterm2", behavior: "both-yes" })
    expect(itermBothYes.result.observation?.outcome).toBe("supported")
    expect(itermBothYes.result.observation?.note).toBe(
      "The command changes the tab's title and the name of the minimized window, not the window title.",
    )

    const termNo2 = await runOsc1({ appId: "terminal-app", behavior: "nowhere-no-kind2", hasTabBar: false })
    expect(termNo2.result.observation?.outcome).toBe("unsupported")
    expect(termNo2.result.observation?.note).toBe(
      "The command changes neither the window title, the tab nor the name of the minimized window.",
    )
    const parsedTermNo2 = JSON.parse(termNo2.result.response!) as { tabTitle: { hasPlace: boolean; source: string } }
    expect(parsedTermNo2.tabTitle.hasPlace).toBe(false)
    expect(parsedTermNo2.tabTitle.source).toMatch(/1 window, 0 AXTabGroup/)

    const termTabMissingA = await runOsc1({ appId: "terminal-app", behavior: "tab-missing-A", hasTabBar: true })
    expect(termTabMissingA.result.observation).toBeUndefined()
    expect(termTabMissingA.result.tests?.[0]?.status).toBe("probe-todo")
    expect(termTabMissingA.result.tests?.[0]?.reason).toMatch(/tab title did not show OSC 2 title A/)
  })

  test("Repair 1: Warp & cmux read custom tabs by outside-text-area pictures BEFORE minimizing; minimized Yes stays possible without them", async () => {
    for (const appId of ["warp", "cmux"] as const) {
      // Same picture after B as after A (while inside text area changes each shot) -> No kind 2, and all 4 pictures precede minimize.
      const noKind2 = await runOsc1({ appId, behavior: "nowhere-no-kind2" })
      expect(noKind2.result.observation?.outcome).toBe("unsupported")
      expect(noKind2.result.observation?.note).toBe(
        "The command changes neither the window title, the tab nor the name of the minimized window.",
      )
      const firstMinimizeIdx = noKind2.eventLog.indexOf("minimize")
      expect(firstMinimizeIdx).toBeGreaterThanOrEqual(4)
      const chromeEventsBeforeMin = noKind2.eventLog.slice(0, firstMinimizeIdx)
      const uniquePhases = chromeEventsBeforeMin.filter((ev, i) => i === 0 || chromeEventsBeforeMin[i - 1] !== ev)
      expect(uniquePhases).toEqual(["chrome:before-A", "chrome:after-A", "chrome:after-7999", "chrome:after-B"])
      const parsed = JSON.parse(noKind2.result.response!) as { tabTitle: { hasPlace: boolean; source: string } }
      expect(parsed.tabTitle.hasPlace).toBe(true)
      expect(parsed.tabTitle.source).toContain("outside-text-area picture")

      // Window title changed to B -> No kind 1.
      const noKind1 = await runOsc1({ appId, behavior: "window-no-kind1" })
      expect(noKind1.result.observation?.outcome).toBe("unsupported")
      expect(noKind1.result.observation?.note).toBe("The command changes the window title instead.")

      // Changed outside text area after B -> open for human picture inspection.
      const changedB = await runOsc1({ appId, behavior: "chrome-changed-after-B" })
      expect(changedB.result.observation).toBeUndefined()
      expect(changedB.result.tests?.[0]?.status).toBe("probe-todo")
      expect(changedB.result.tests?.[0]?.reason).toMatch(/changed after OSC 1 payload B/)

      // No change after A -> open.
      const noChangeA = await runOsc1({ appId, behavior: "chrome-no-change-after-A" })
      expect(noChangeA.result.observation).toBeUndefined()
      expect(noChangeA.result.tests?.[0]?.status).toBe("probe-todo")
      expect(noChangeA.result.tests?.[0]?.reason).toMatch(/no pixels outside the text area changed after OSC 2/)

      // Something else moved after made-up OSC 7999 -> open.
      const moved7999 = await runOsc1({ appId, behavior: "chrome-moved-after-7999" })
      expect(moved7999.result.observation).toBeUndefined()
      expect(moved7999.result.tests?.[0]?.status).toBe("probe-todo")
      expect(moved7999.result.tests?.[0]?.reason).toMatch(/changed after made-up OSC 7999/)

      // Pictures unavailable, yet minimized window got B -> Yes stays possible without pictures!
      const minYesNoPics = await runOsc1({ appId, behavior: "minimized-yes" })
      expect(minYesNoPics.result.observation?.outcome).toBe("supported")
      expect(minYesNoPics.result.observation?.note).toBe(
        "The command changes the name of the minimized window, not the window title.",
      )

      const unavailOpen = await runOsc1({ appId, behavior: "chrome-unavailable" })
      expect(unavailOpen.result.observation).toBeUndefined()
      expect(unavailOpen.result.tests?.[0]?.status).toBe("probe-todo")
      expect(unavailOpen.result.tests?.[0]?.reason).toMatch(/calibrated text-area bounds unavailable/)
    }

    // Direct test: chrome unavailable + minimized Dock shows B still grades Yes.
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc1-icon")!
    let t = "init"
    let dock = "init"
    const res = await probe.term!(
      makeBaseSource(
        (chunk) => {
          for (const m of chunk.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
            if (m[1] === "2" || m[1] === "0") t = m[2]!
            if (m[1] === "1") dock = m[2]!
          }
        },
        (featureId, write) =>
          readMacOsc1(featureId, "0123456789abcdef0123456789abcdef", write, {
            appId: "warp",
            nonce: () => "nopics01",
            settleRereads: 0,
            now: () => 0,
            sleepMs: async () => {},
            readTitle: async () => t,
            captureChrome: async () => {
              throw new Error("no calibration")
            },
            windowControl: {
              inspectWindowState: async () => ({
                windowCount: 1,
                axTitle: t,
                minimized: false,
                tabGroupCount: 0,
                tabs: [],
                dockReadable: true,
              }),
              minimize: async (expectedText: string) => ({
                minimized: true,
                dockReadable: true,
                ours: "yes",
                ourText: dock === expectedText ? "whole" : dock.includes(expectedText) ? "part" : "none",
                newDockItemCount: 1,
              }),
              unminimize: async () => ({ restored: true, keyProof: "ok" }),
            },
          }),
      ),
    )
    expect(res.observation?.outcome).toBe("supported")
    expect(res.observation?.note).toBe("The command changes the name of the minimized window, not the window title.")

    // diffOutsideTextArea unit check: ignores inside-text-area changes, catches outside changes and size drift.
    const s1 = makeChromeShot({ ref: "sha256:a", chromeFill: [1, 2, 3, 255], insideFill: [10, 10, 10, 255] })
    const s2 = makeChromeShot({ ref: "sha256:b", chromeFill: [1, 2, 3, 255], insideFill: [99, 99, 99, 255] })
    const s3 = makeChromeShot({ ref: "sha256:c", chromeFill: [4, 5, 6, 255], insideFill: [10, 10, 10, 255] })
    expect(diffOutsideTextArea(s1, s2)).toMatchObject({ comparable: true, outsidePixels: 56, changedPixels: 0 })
    expect(diffOutsideTextArea(s1, s3)).toMatchObject({ comparable: true, outsidePixels: 56, changedPixels: 56 })

    // Delayed made-up OSC 7999 mutation is caught by settledTitle -> probe-invalid.
    const late7999 = await runOsc1({ appId: "cmux", behavior: "osc7999-delayed-mutates" })
    expect(late7999.result.observation).toBeUndefined()
    expect(late7999.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(late7999.result.tests?.[0]?.reason).toMatch(/Made-up OSC 7999/)
  })

  test("Repair 2: minimize throws halfway -> unminimize is STILL called; if unminimize then fails, MacWindowRestoreFailed is thrown", async () => {
    const recovered = await runOsc1({ appId: "terminal-app", behavior: "minimize-throws-unminimize-ok" })
    expect(recovered.minimizeCalls).toBe(2)
    expect(recovered.unminimizeCalls).toBe(2)
    expect(recovered.result.observation).toBeUndefined()
    expect(recovered.result.tests?.[0]?.status).toBe("probe-todo")
    expect(recovered.result.tests?.[0]?.reason).toMatch(/minimize failed/)

    await expect(
      runOsc1({ appId: "terminal-app", behavior: "minimize-throws-unminimize-fails" }),
    ).rejects.toBeInstanceOf(MacWindowRestoreFailed)
  })

  test("Repair 3: iTerm2 reads ONLY tab.title (inner variables stay in raw record, never in values; tab.title null is unreadable)", async () => {
    // Inner variables (terminalIconName, autoName, presentationName) set to B while visible tab.title stays A -> NOT Yes!
    const innerOnly = await runOsc1({ appId: "iterm2", behavior: "iterm-inner-only-B" })
    expect(innerOnly.result.observation?.outcome).toBe("unsupported")
    expect(innerOnly.result.observation?.note).toBe(
      "The command changes neither the window title, the tab nor the name of the minimized window.",
    )
    const innerParsed = JSON.parse(innerOnly.result.response!) as {
      detail: { afterB: { tab: { values: string[]; raw: { terminalIconName: string; tabTitle: string } } } }
    }
    expect(innerParsed.detail.afterB.tab.values).toEqual(["terminfo-osc1-title-A-abcd1234"])
    expect(innerParsed.detail.afterB.tab.raw.terminalIconName).toBe("terminfo-osc1-icon-B-abcd1234")
    expect(innerParsed.detail.afterB.tab.raw.tabTitle).toBe("terminfo-osc1-title-A-abcd1234")

    // tab.title null -> unreadable with that exact reason, even when inner variables hold values.
    const tabNull = await runOsc1({ appId: "iterm2", behavior: "iterm-tab-title-null" })
    expect(tabNull.result.observation).toBeUndefined()
    expect(tabNull.result.tests?.[0]?.status).toBe("probe-todo")
    expect(tabNull.result.tests?.[0]?.reason).toContain("iTerm2 tab.title is null")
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
              }),
              minimize: async (expectedText: string) => ({
                minimized: true,
                dockReadable: true,
                ours: "yes",
                ourText: title === expectedText ? "whole" : title.includes(expectedText) ? "part" : "none",
                newDockItemCount: 1,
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

describe("hosted macOS OSC 1 quiet-time chrome settling through runProbeBatch", () => {
  async function runLateSidebarBatch(options: {
    readonly sidebarDelayMs: number
    readonly osc1ChangesSidebar: boolean
    readonly neverAtRest?: boolean
    /** After this command the sidebar shows another text for one second and then the old one again. */
    readonly flashAfter?: 1 | 7999
  }) {
    const { sidebarDelayMs, osc1ChangesSidebar, neverAtRest = false, flashAfter } = options
    let flashFrom: number | undefined
    let clockMs = 0
    let shotSeq = 0
    let windowTitle = "initial-shell"
    let dockTitle = "initial-shell"
    let topBarTitle = "initial-shell"
    let sidebarTitle = "initial-shell"
    let pendingSidebar: { value: string; readyAt: number } | undefined

    const syncSidebar = () => {
      if (pendingSidebar && clockMs >= pendingSidebar.readyAt) {
        sidebarTitle = pendingSidebar.value
        pendingSidebar = undefined
      }
    }

    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      for (const m of text.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
        const code = Number(m[1])
        const value = m[2]!
        if (code === 2 || code === 0) {
          windowTitle = value
          dockTitle = value
          topBarTitle = value
          if (sidebarDelayMs === 0) {
            sidebarTitle = value
            pendingSidebar = undefined
          } else {
            pendingSidebar = { value, readyAt: clockMs + sidebarDelayMs }
          }
        } else if (code === flashAfter) {
          flashFrom = clockMs + 1_000
        } else if (code === 1 && osc1ChangesSidebar) {
          if (sidebarDelayMs === 0) {
            sidebarTitle = value
            pendingSidebar = undefined
          } else {
            pendingSidebar = { value, readyAt: clockMs + sidebarDelayMs }
          }
        }
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T07:00:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows: 24,
      cols: 80,
      stdout: "24 80\n",
      stderr: "",
    }

    const colorForText = (label: string): number => {
      let hash = 17
      for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) % 251
      return hash + 1
    }

    try {
      const batch = await runProbeBatch({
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
          nonce: () => "late2000",
          settleRereads: 0,
          now: () => clockMs,
          sleepMs: async (ms) => {
            clockMs += ms
          },
          readTitle: async () => windowTitle,
          captureChrome: async (phase) => {
            syncSidebar()
            shotSeq += 1
            const width = 10
            const height = 8
            const textArea = { x: 2, y: 2, width: 6, height: 4 }
            const rgba = new Uint8Array(width * height * 4)
            const topColor = colorForText(topBarTitle)
            const flashing = flashFrom !== undefined && clockMs >= flashFrom && clockMs < flashFrom + 1_000
            const sideColor = neverAtRest ? ((shotSeq * 7) % 250) + 1 : colorForText(flashing ? "flash" : sidebarTitle)
            // Vary inside-text-area pixels on every shot so each shot has a distinct ref while outside pixels stay steady.
            const insideColor = (shotSeq * 13) % 255
            for (let py = 0; py < height; py++) {
              for (let px = 0; px < width; px++) {
                const idx = (py * width + px) * 4
                const inText =
                  px >= textArea.x &&
                  px < textArea.x + textArea.width &&
                  py >= textArea.y &&
                  py < textArea.y + textArea.height
                if (inText) {
                  rgba[idx] = insideColor
                  rgba[idx + 1] = insideColor
                  rgba[idx + 2] = insideColor
                  rgba[idx + 3] = 255
                } else if (px < textArea.x) {
                  rgba[idx] = sideColor
                  rgba[idx + 1] = 40
                  rgba[idx + 2] = 200
                  rgba[idx + 3] = 255
                } else {
                  rgba[idx] = topColor
                  rgba[idx + 1] = topColor
                  rgba[idx + 2] = topColor
                  rgba[idx + 3] = 255
                }
              }
            }
            const ref = `sha256:${shotSeq.toString(16).padStart(64, "0")}`
            return {
              frame: {
                kind: "pixels",
                role: phase === "after-B" ? "target" : "control",
                label: `OSC 1 chrome ${phase}`,
                capturedAt: clockMs,
                ref,
              },
              ref,
              width,
              height,
              rgba,
              textArea,
            }
          },
          windowControl: {
            inspectWindowState: async () => ({
              windowCount: 1,
              axTitle: windowTitle,
              minimized: false,
              tabGroupCount: 0,
              tabs: [],
              dockReadable: true,
            }),
            minimize: async (expectedText: string) => ({
              minimized: true,
              dockReadable: true,
              ours: "yes",
              ourText: dockTitle === expectedText ? "whole" : dockTitle.includes(expectedText) ? "part" : "none",
              newDockItemCount: 1,
            }),
            unminimize: async () => ({ restored: true, keyProof: "frontmost=true pid=1234" }),
          },
        },
      })
      const result = batch.results.find((entry) => entry.featureId === "extensions.osc1-icon")!
      const rawReply = JSON.parse(batch.rawReplies["extensions.osc1-icon"]!) as { evidence?: unknown }
      const assertion = batch.assertions.find((entry) => entry.featureId === "extensions.osc1-icon")
      const observed = assertion
        ? JSON.parse(assertion.observed)
        : typeof rawReply.evidence === "string"
          ? JSON.parse(rawReply.evidence)
          : rawReply.evidence
      const chromePictures = observed?.detail?.chromePictures as {
        afterADelayMs: number
        followQuietMs: number
        steps: Partial<Record<MacOsc1ChromePhase, MacOsc1ChromeStepRecord>>
      }
      return { batch, result, chromePictures, totalShots: shotSeq }
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
    }
  }

  test("(a) sidebar 2 s late and OSC 1 B ignored -> No, with 6 s quiet time and only changed/final pictures kept", async () => {
    const { batch, result, chromePictures, totalShots } = await runLateSidebarBatch({
      sidebarDelayMs: 2_000,
      osc1ChangesSidebar: false,
    })
    expect(result.status).toBe("unsupported")
    expect(result.reason).toBe(
      "The command changes neither the window title, the tab nor the name of the minimized window.",
    )
    expect(chromePictures.afterADelayMs).toBe(2_000)
    expect(chromePictures.followQuietMs).toBe(Math.max(CHROME_BASE_QUIET_MS, CHROME_DELAY_MULTIPLIER * 2_000))
    expect(chromePictures.steps["before-A"]?.quietTimeMs).toBe(CHROME_BASE_QUIET_MS)
    expect(chromePictures.steps["after-A"]?.lastChangeMs).toBe(2_000)
    expect(chromePictures.steps["after-7999"]?.quietTimeMs).toBe(6_000)
    expect(chromePictures.steps["after-7999"]?.lastChangeMs).toBeNull()
    expect(chromePictures.steps["after-B"]?.quietTimeMs).toBe(6_000)
    expect(chromePictures.steps["after-B"]?.lastChangeMs).toBeNull()
    // Kept pictures are strictly fewer than total polled pictures (unchanged intermediate frames dropped).
    expect(chromePictures.steps["after-7999"]?.pictures).toBe(6_000 / CHROME_POLL_MS + 1)
    expect(chromePictures.steps["after-7999"]?.keptRefs).toHaveLength(1)
    expect(chromePictures.steps["after-B"]?.keptRefs).toHaveLength(1)
    expect(batch.screenshotRefs.length).toBeLessThan(totalShots)
    const allKept = (["before-A", "after-A", "after-7999", "after-B"] as const).flatMap(
      (phase) => chromePictures.steps[phase]?.keptRefs ?? [],
    )
    expect(batch.screenshotRefs).toEqual(allKept)
  })

  test("(b) sidebar 2 s late and OSC 1 B changes sidebar at +2 s -> open, never a false No", async () => {
    const { result, chromePictures } = await runLateSidebarBatch({
      sidebarDelayMs: 2_000,
      osc1ChangesSidebar: true,
    })
    expect(result.status).toBe("probe-todo")
    expect(result.reason).toMatch(/changed after OSC 1 payload B/)
    expect(chromePictures.afterADelayMs).toBe(2_000)
    expect(chromePictures.followQuietMs).toBe(6_000)
    expect(chromePictures.steps["after-B"]?.lastChangeMs).toBe(2_000)
    expect(chromePictures.steps["after-B"]?.settled).toBe(true)
    // Two equal pictures at +0 and +500 ms did not stop early; the change at +2 s was caught and kept.
    expect(chromePictures.steps["after-B"]?.keptRefs.length).toBeGreaterThanOrEqual(2)
  })

  test("(c) outside-text area never comes to rest -> open with exact reason, never No", async () => {
    const { result, chromePictures } = await runLateSidebarBatch({
      sidebarDelayMs: 0,
      osc1ChangesSidebar: false,
      neverAtRest: true,
    })
    expect(result.status).toBe("probe-todo")
    expect(result.reason).toContain(CHROME_NOT_AT_REST_REASON)
    expect(chromePictures.steps["before-A"]?.settled).toBe(false)
    expect(chromePictures.steps["before-A"]?.pictures).toBe(CHROME_MAX_SETTLE_MS / CHROME_POLL_MS + 1)
    expect(chromePictures.steps["after-A"]).toBeUndefined()
  })

  test("(e) a text that shows for a moment and goes away again -> open, never No", async () => {
    const afterB = await runLateSidebarBatch({ sidebarDelayMs: 0, osc1ChangesSidebar: false, flashAfter: 1 })
    expect(afterB.result.status).toBe("probe-todo")
    expect(afterB.result.reason).toMatch(/for a moment after OSC 1 payload B/)
    const after7999 = await runLateSidebarBatch({ sidebarDelayMs: 0, osc1ChangesSidebar: false, flashAfter: 7999 })
    expect(after7999.result.status).toBe("probe-todo")
    expect(after7999.result.reason).toMatch(/for a moment after made-up OSC 7999/)
  })

  test("(d) sidebar follows at once -> 3 s quiet time, same verdict as before", async () => {
    const ignored = await runLateSidebarBatch({
      sidebarDelayMs: 0,
      osc1ChangesSidebar: false,
    })
    expect(ignored.result.status).toBe("unsupported")
    expect(ignored.chromePictures.afterADelayMs).toBe(0)
    expect(ignored.chromePictures.followQuietMs).toBe(CHROME_BASE_QUIET_MS)
    expect(ignored.chromePictures.steps["after-A"]?.lastChangeMs).toBe(0)
    expect(ignored.chromePictures.steps["after-7999"]?.quietTimeMs).toBe(CHROME_BASE_QUIET_MS)
    expect(ignored.chromePictures.steps["after-B"]?.quietTimeMs).toBe(CHROME_BASE_QUIET_MS)

    const changed = await runLateSidebarBatch({
      sidebarDelayMs: 0,
      osc1ChangesSidebar: true,
    })
    expect(changed.result.status).toBe("probe-todo")
    expect(changed.result.reason).toMatch(/changed after OSC 1 payload B/)
    expect(changed.chromePictures.steps["after-B"]?.lastChangeMs).toBe(0)
  })

  test("PIECE 53b: keeps only ours (yes/no) and ourText (whole/part/none) for minimized windows, never raw titles in record or log, and passes Yes/No through parseObservation", async () => {
    // 1) Verify native/darwin-input/main.swift never emits dockBefore, dockAfter, newDockItems, or dockMinimized raw titles.
    const swift = readFileSync(resolve(import.meta.dirname, "../../../native/darwin-input/main.swift"), "utf8")
    const minStart = swift.indexOf("func minimizeOwnedWindow(")
    const minEnd = swift.indexOf("func unminimizeOwnedWindow(", minStart)
    const minFn = swift.slice(minStart, minEnd)
    expect(minFn).toContain('"ours": isOurs ? "yes" : "no"')
    expect(minFn).toContain('"ourText": ourText')
    expect(minFn).not.toContain('"dockBefore"')
    expect(minFn).not.toContain('"dockAfter"')
    expect(minFn).not.toContain('"newDockItems"')
    expect(swift).not.toContain('"dockMinimized"')

    // 2) Verify createDarwinOsc1WindowControl strips any extra foreign title fields, passes --own-only & --expect,
    //    and NEVER writes raw titles into its log callback.
    const SECRET_OTHER_WINDOW = "Private-Bank-Statement-Other-Minimized-Window"
    const logged: string[] = []
    const helperCalls: string[][] = []
    const control = createDarwinOsc1WindowControl({
      helperPath: "/fixture/darwin-input-helper",
      appPid: 4321,
      windowId: 8765,
      platform: "darwin",
      env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
      log: (line) => logged.push(line),
      run: async (_file, args) => {
        helperCalls.push([...args])
        if (args[0] === "window-state") {
          return JSON.stringify({
            windowCount: 1,
            axTitle: "our-title",
            minimized: false,
            tabGroupCount: 0,
            tabs: [],
            dockReadable: true,
            dockMinimized: [SECRET_OTHER_WINDOW],
          })
        }
        if (args[0] === "minimize") {
          return JSON.stringify({
            minimized: true,
            dockReadable: true,
            ours: "yes",
            ourText: "part",
            newDockItemCount: 1,
            dockBefore: [SECRET_OTHER_WINDOW],
            dockAfter: [SECRET_OTHER_WINDOW, "our-title"],
            newDockItems: [SECRET_OTHER_WINDOW],
          })
        }
        return JSON.stringify({ restored: true, keyProof: "ok" })
      },
    })
    const winState = await control.inspectWindowState()
    const minRes = await control.minimize("expected-token")
    const unminRes = await control.unminimize()
    expect(helperCalls[0]).toEqual(["window-state", "4321", "8765", "--own-only"])
    expect(helperCalls[1]).toEqual(["minimize", "4321", "8765", "--expect", "expected-token"])
    expect(minRes).toEqual({
      minimized: true,
      dockReadable: true,
      ours: "yes",
      ourText: "part",
      newDockItemCount: 1,
    })
    expect(unminRes.restored).toBe(true)
    expect(JSON.stringify({ winState, minRes, unminRes })).not.toContain(SECRET_OTHER_WINDOW)
    expect(logged.join("\n")).not.toContain(SECRET_OTHER_WINDOW)
    expect(logged.join("\n")).toContain("ours=yes ourText=part")

    // 3) Drive BOTH finished Yes AND finished No through real runProbeBatch -> parseObservation + validateCurrentAssertions,
    //    plus an unprovable (ours: "no") case -> Open, verifying zero foreign minimized titles anywhere in record or log.
    const runBatchWithControl = async (mode: "yes-min-part" | "no" | "ambiguous-not-ours") => {
      let winTitle = "initial-shell"
      let dockTitle = "initial-shell"
      const batchLogs: string[] = []
      const origWrite = process.stdout.write.bind(process.stdout)
      process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
        const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
        for (const m of text.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
          const code = Number(m[1])
          const value = m[2]!
          if (code === 2 || code === 0) {
            winTitle = value
            dockTitle = `${value} — -zsh`
          } else if (code === 1 && mode === "yes-min-part") {
            dockTitle = `${winTitle} — ${value}`
          }
        }
        return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
      }) as typeof process.stdout.write
      const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
      const measuredGeometry = {
        status: "measured" as const,
        at: "2026-12-31T18:30:00.000Z",
        source: "stty size on a /dev/fd reopen of the verified output device" as const,
        rows: 24,
        cols: 80,
        stdout: "24 80\n",
        stderr: "",
      }
      try {
        const driverControl = createDarwinOsc1WindowControl({
          helperPath: "/fixture/darwin-input-helper",
          appPid: 4321,
          windowId: 8765,
          platform: "darwin",
          env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
          log: (line) => batchLogs.push(line),
          run: async (_file, args) => {
            if (args[0] === "window-state") {
              return JSON.stringify({
                windowCount: 1,
                axTitle: winTitle,
                minimized: false,
                tabGroupCount: 0,
                tabs: [],
                dockReadable: true,
              })
            }
            if (args[0] === "minimize") {
              const expected = args[4] ?? ""
              if (mode === "ambiguous-not-ours") {
                return JSON.stringify({
                  minimized: true,
                  dockReadable: true,
                  ours: "no",
                  ourText: "none",
                  newDockItemCount: 2,
                  dockBefore: [SECRET_OTHER_WINDOW],
                  dockAfter: [SECRET_OTHER_WINDOW, dockTitle, "Another-Foreign-Window"],
                })
              }
              const ourText =
                dockTitle === expected ? "whole" : dockTitle.includes(expected) ? "part" : "none"
              return JSON.stringify({
                minimized: true,
                dockReadable: true,
                ours: "yes",
                ourText,
                newDockItemCount: 1,
              })
            }
            return JSON.stringify({ restored: true, keyProof: "ok" })
          },
        })
        const batch = await runProbeBatch({
          ids: ["extensions.osc1-icon"],
          captureRunId: "0123456789abcdef0123456789abcdef",
          subject: { kind: "term", id: "terminal-app", version: "2.15", os: "macos" },
          ownedTerminal: {
            geometrySource: measuredGeometry.source,
            geometryAtGrant: measuredGeometry,
            summary: "{}",
            readGeometry: async () => measuredGeometry,
            dispose: async () => {},
          },
          macOsc1: {
            appId: "terminal-app",
            nonce: () => "priv53b1",
            settleRereads: 0,
            readTitle: async () => winTitle,
            windowControl: driverControl,
          },
        })
        return { batch, batchLogs }
      } finally {
        verifiedSpy.mockRestore()
        process.stdout.write = origWrite
      }
    }

    const assertParsed = (
      batch: Awaited<ReturnType<typeof runBatchWithControl>>["batch"],
      expectedOutcome: "supported" | "unsupported",
    ) => {
      const featureId = "extensions.osc1-icon"
      const row = batch.results.find((r) => r.featureId === featureId)!
      expect(row.status).toBe(expectedOutcome)
      const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === featureId)
      expect(assertions).toHaveLength(1)
      const parsed = parseObservation(
        {
          featureId,
          outcome: expectedOutcome,
          assertionType: row.assertionType,
          rawReplyRef: row.rawReplyRef,
          ...(row.note !== undefined && { note: row.note }),
        },
        "mac-titles.test",
        new Set([featureId]),
        batch.rawReplies,
        assertions,
        batch.screenshotRefs,
        batch.textSnapshotRefs,
        4,
      )
      expect(parsed.outcome).toBe(expectedOutcome)
      expect(() =>
        validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "term", "mac-titles.test"),
      ).not.toThrow()
      const observed = JSON.parse(assertions[0]!.observed) as {
        minimizedTitle: Record<string, unknown>
      }
      expect(observed.minimizedTitle.afterA).toBeUndefined()
      expect(observed.minimizedTitle.afterB).toBeUndefined()
      expect(observed.minimizedTitle.oursA).toBe("yes")
      expect(observed.minimizedTitle.oursB).toBe("yes")
      expect(["whole", "part", "none"]).toContain(observed.minimizedTitle.ourTextA)
      expect(["whole", "part", "none"]).toContain(observed.minimizedTitle.ourTextB)
    }

    const yesRun = await runBatchWithControl("yes-min-part")
    assertParsed(yesRun.batch, "supported")
    expect(JSON.stringify(yesRun.batch)).not.toContain(SECRET_OTHER_WINDOW)
    expect(yesRun.batchLogs.join("\n")).not.toContain(SECRET_OTHER_WINDOW)

    const noRun = await runBatchWithControl("no")
    assertParsed(noRun.batch, "unsupported")
    expect(JSON.stringify(noRun.batch)).not.toContain(SECRET_OTHER_WINDOW)
    expect(noRun.batchLogs.join("\n")).not.toContain(SECRET_OTHER_WINDOW)

    const ambiguousRun = await runBatchWithControl("ambiguous-not-ours")
    const ambRow = ambiguousRun.batch.results.find((r) => r.featureId === "extensions.osc1-icon")!
    expect(ambRow.status).toBe("probe-todo")
    expect(ambRow.reason).toContain("expected 1 new minimized Dock item")
    expect(JSON.stringify(ambiguousRun.batch)).not.toContain(SECRET_OTHER_WINDOW)
    expect(JSON.stringify(ambiguousRun.batch)).not.toContain("Another-Foreign-Window")
    expect(ambiguousRun.batchLogs.join("\n")).not.toContain(SECRET_OTHER_WINDOW)
  })
})
