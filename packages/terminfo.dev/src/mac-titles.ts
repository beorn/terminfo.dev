/**
 * Hosted macOS window-title and icon-name readers (#34529 Piece 14).
 *
 * - Commit 1: `extensions.osc0-icon-title` across all six Mac apps (cmux, Warp, iTerm2, Terminal.app,
 *   VS Code, Cursor). Per @cpo/term's rule (Dec 30, 21:30 PST) and Apple's `NSWindow.title` docs,
 *   setting the window title (or editor terminal tab title for VS Code/Cursor) is sufficient for OSC 0.
 * - Commit 2: `extensions.osc1-icon` across all six Mac apps, checking window title, tab title, and
 *   minimized Dock tile title (read-only Dock AX; minimizing/unminimizing via our own window's
 *   kAXMinimizedAttribute on GitHub's throwaway Mac only). If the window fails to unminimize,
 *   `MacWindowRestoreFailed` is thrown to stop the run immediately.
 */
import { randomUUID } from "node:crypto"
import { settledTitle, type AppSemanticReading } from "@terminfo/probe-defs"
import type { DarwinOsc1WindowControl, DarwinWindowStateSnapshot } from "./darwin-input.ts"
import type { ITermTabTitleState } from "./iterm2-protocol.ts"

const OSC0_FEATURE = "extensions.osc0-icon-title"
const OSC1_FEATURE = "extensions.osc1-icon"
const OSC0_CONTROL_A = "terminfo-osc0-control-A"
const OSC0_CONTROL_B = "terminfo-osc0-control-B"
const OSC0_NEGATIVE = "terminfo-osc0-negative"
const OSC0_TARGET = "osc0-icon-title"

export type MacTitleAppId = "cmux" | "warp" | "iterm2" | "terminal-app" | "com.microsoft.VSCode" | "cursor"

const MAC_TITLE_APPS: ReadonlySet<string> = new Set<MacTitleAppId>([
  "cmux",
  "warp",
  "iterm2",
  "terminal-app",
  "com.microsoft.VSCode",
  "cursor",
])

export function isMacTitleAppId(appId: string | undefined): appId is MacTitleAppId {
  return appId !== undefined && MAC_TITLE_APPS.has(appId)
}

export function isMacEditorTitleAppId(appId: MacTitleAppId): boolean {
  return appId === "com.microsoft.VSCode" || appId === "cursor"
}

/**
 * Thrown when our own window fails to come back after minimizing during `extensions.osc1-icon`.
 * Propagates out of `runProbeBatch` so the run stops right there (#34529 Piece 14 Condition 1).
 */
export class MacWindowRestoreFailed extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "MacWindowRestoreFailed"
  }
}

export interface MacOsc0Driver {
  readonly appId: MacTitleAppId
  readonly readTitle: () => Promise<string>
  readonly settleRereads?: number
}

export async function readMacOsc0(
  featureId: string,
  runId: string,
  write: (bytes: string) => void,
  driver: MacOsc0Driver,
): Promise<AppSemanticReading> {
  const editorOnly = isMacEditorTitleAppId(driver.appId)
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    editorOnly,
  }
  const unavailable = (reason: string): AppSemanticReading => ({
    status: "unavailable",
    reader: "mac-osc0",
    reason,
    detail,
  })
  const invalid = (reason: string): AppSemanticReading => ({
    status: "invalid",
    reader: "mac-osc0",
    reason,
    detail,
  })

  if (featureId !== OSC0_FEATURE || !runId) {
    return unavailable("Missing the OSC 0 row or run id")
  }

  let before: string
  try {
    before = await driver.readTitle()
  } catch (error) {
    return unavailable(
      `Owned macOS title reader unavailable before OSC 0: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  detail.before = before

  let first = ""
  let second = ""
  let negative = ""
  let after = ""
  let outcome: AppSemanticReading | undefined
  let failure: unknown

  try {
    write(`\x1b]2;${OSC0_CONTROL_A}\x07`)
    const s1 = await settledTitle(driver.readTitle, OSC0_CONTROL_A, before, driver.settleRereads)
    first = s1.value

    write(`\x1b]2;${OSC0_CONTROL_B}\x07`)
    const s2 = await settledTitle(driver.readTitle, OSC0_CONTROL_B, [before, first], driver.settleRereads)
    second = s2.value
    detail.controls = { before, first, second, rereads: [s1.rereads, s2.rereads] }

    if (first !== OSC0_CONTROL_A || second !== OSC0_CONTROL_B) {
      outcome = unavailable("Owned title reader failed the OSC 2 positive controls before OSC 0")
    } else {
      // Same settle patience as a real command so a late change cannot slip into the next step (@cpo/term 5cb2255e).
      write(`\x1b]7999;${OSC0_NEGATIVE}\x07`)
      const sNeg = await settledTitle(driver.readTitle, OSC0_NEGATIVE, OSC0_CONTROL_B, driver.settleRereads)
      negative = sNeg.value
      detail.unknown = { code: "7999", sent: OSC0_NEGATIVE, after: negative, rereads: sNeg.rereads }
      if (negative !== OSC0_CONTROL_B) {
        outcome = invalid(`Made-up OSC 7999 changed the title to ${JSON.stringify(negative)}`)
      } else {
        write(`\x1b]0;${OSC0_TARGET}\x07`)
        const s3 = await settledTitle(driver.readTitle, OSC0_TARGET, OSC0_CONTROL_B, driver.settleRereads)
        after = s3.value
        detail.target = { expected: OSC0_TARGET, after, rereads: s3.rereads }
        outcome = {
          status: "measured",
          reader: "mac-osc0",
          runId,
          editorOnly,
          controls: {
            before,
            first,
            second,
            expectedFirst: OSC0_CONTROL_A,
            expectedSecond: OSC0_CONTROL_B,
          },
          unknown: { after: negative },
          target: { after, expected: OSC0_TARGET },
          detail,
        }
      }
    }
  } catch (error) {
    failure = error
    return unavailable(
      `Owned macOS title read failed during OSC 0: ${error instanceof Error ? error.message : String(error)}`,
    )
  } finally {
    try {
      write(`\x1b]2;${before}\x07`)
      const restored = await settledTitle(
        driver.readTitle,
        before,
        [OSC0_CONTROL_A, OSC0_CONTROL_B, OSC0_TARGET],
        driver.settleRereads,
      )
      detail.restored = restored.value
      if (restored.value !== before && failure === undefined && outcome?.status === "measured") {
        outcome = unavailable(
          `Owned title restoration was not read back after OSC 0: expected ${JSON.stringify(before)}, saw ${JSON.stringify(restored.value)}`,
        )
      }
    } catch (restoreError) {
      detail.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError)
      if (failure === undefined && outcome?.status === "measured") {
        outcome = unavailable(`Owned title restoration failed after OSC 0: ${String(detail.restoreError)}`)
      }
    }
  }

  return outcome ?? unavailable("OSC 0 produced no reading")
}

export interface MacOsc1Driver {
  readonly appId: MacTitleAppId
  readonly readTitle: () => Promise<string>
  /** Outer OS window title (kCGWindowName) for editor apps whose `readTitle` is `terminal.name`. */
  readonly readOuterWindowTitle?: () => Promise<string>
  /** iTerm2 authenticated protobuf tab/session title reader. */
  readonly readITermTabState?: () => Promise<ITermTabTitleState>
  /** Window-state / minimize / unminimize controller backed by `darwin-input-helper` (hosted Mac only). */
  readonly windowControl: DarwinOsc1WindowControl
  readonly settleRereads?: number
  readonly nonce?: () => string
}

function tabStringsFromSnapshot(snapshot: DarwinWindowStateSnapshot): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const tab of snapshot.tabs) {
    for (const candidate of [tab.title, tab.value, tab.description]) {
      if (typeof candidate === "string" && candidate.trim().length > 0 && !seen.has(candidate)) {
        seen.add(candidate)
        out.push(candidate)
      }
    }
  }
  return out
}

function matchText(haystack: string | null, needle: string, mode: "exact" | "substring"): boolean {
  if (haystack === null) return false
  return mode === "exact" ? haystack === needle : haystack.includes(needle)
}

export async function readMacOsc1(
  featureId: string,
  runId: string,
  write: (bytes: string) => void,
  driver: MacOsc1Driver,
): Promise<AppSemanticReading> {
  const editorOnly = isMacEditorTitleAppId(driver.appId)
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    editorOnly,
  }
  const unavailable = (reason: string): AppSemanticReading => ({
    status: "unavailable",
    reader: "mac-osc1",
    reason,
    detail,
  })
  const invalid = (reason: string): AppSemanticReading => ({
    status: "invalid",
    reader: "mac-osc1",
    reason,
    detail,
  })

  if (featureId !== OSC1_FEATURE || !runId) {
    return unavailable("Missing the OSC 1 row or run id")
  }

  let before: string
  try {
    before = await driver.readTitle()
  } catch (error) {
    return unavailable(
      `Owned macOS title reader unavailable before OSC 1: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  detail.before = before

  const tag = (driver.nonce?.() ?? randomUUID().slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, "")
  const titleA = `terminfo-osc1-title-A-${tag}`
  const negativeText = `terminfo-osc1-negative-${tag}`
  const payloadB = `terminfo-osc1-icon-B-${tag}`
  detail.tokens = { titleA, negativeText, payloadB }

  /** Minimize our own window, read Dock AXMinimizedWindowDockItem title, and ALWAYS unminimize.
   *  If the window does not come back, throw MacWindowRestoreFailed to stop the run immediately. */
  const readMinimizedOnce = async (
    phase: string,
  ): Promise<{ title: string | null; unreadableReason?: string; raw?: unknown }> => {
    let minResult: Awaited<ReturnType<DarwinOsc1WindowControl["minimize"]>> | undefined
    let minimizeSucceeded = false
    try {
      minResult = await driver.windowControl.minimize()
      minimizeSucceeded = minResult.minimized
    } catch (error) {
      return {
        title: null,
        unreadableReason: `minimize failed at ${phase}: ${error instanceof Error ? error.message : String(error)}`,
      }
    } finally {
      if (minimizeSucceeded) {
        let restored: Awaited<ReturnType<DarwinOsc1WindowControl["unminimize"]>> | undefined
        try {
          restored = await driver.windowControl.unminimize()
        } catch (error) {
          throw new MacWindowRestoreFailed(
            `Window did not come back after minimize at ${phase}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
        if (!restored?.restored) {
          throw new MacWindowRestoreFailed(`Window unminimize at ${phase} returned restored=false`)
        }
      }
    }
    if (!minResult.dockReadable) {
      return { title: null, unreadableReason: "Dock Accessibility tree was not readable", raw: minResult }
    }
    if (minResult.newDockItems.length !== 1) {
      return {
        title: null,
        unreadableReason: `expected 1 new minimized Dock item at ${phase}, saw ${minResult.newDockItems.length}`,
        raw: minResult,
      }
    }
    return { title: minResult.newDockItems[0]!, raw: minResult }
  }

  const readTabPlace = async (
    phase: string,
  ): Promise<{
    hasPlace: boolean
    source: string
    values: string[]
    summary: string | null
    unreadableReason?: string
    raw?: unknown
  }> => {
    if (editorOnly) {
      return {
        hasPlace: true,
        source: "editor terminal.name (same as readTitle)",
        values: [],
        summary: null,
      }
    }
    if (driver.appId === "iterm2") {
      if (!driver.readITermTabState) {
        return {
          hasPlace: true,
          source: "iterm2 protobuf",
          values: [],
          summary: null,
          unreadableReason: "iTerm2 tab-title protobuf reader not installed",
        }
      }
      try {
        const st = await driver.readITermTabState()
        const candidates = [st.tabTitle, st.presentationName, st.autoName, st.terminalIconName].filter(
          (v): v is string => typeof v === "string" && v.length > 0,
        )
        return {
          hasPlace: true,
          source: `iterm2 protobuf (${st.windowCount} window(s), ${st.tabCount} tab(s))`,
          values: candidates,
          summary: st.tabTitle ?? st.presentationName ?? st.autoName ?? st.terminalIconName ?? null,
          raw: st,
        }
      } catch (error) {
        return {
          hasPlace: true,
          source: "iterm2 protobuf",
          values: [],
          summary: null,
          unreadableReason: `iTerm2 protobuf tab read failed at ${phase}: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }
    let snap: DarwinWindowStateSnapshot
    try {
      snap = await driver.windowControl.inspectWindowState()
    } catch (error) {
      return {
        hasPlace: true,
        source: "darwin-input window-state",
        values: [],
        summary: null,
        unreadableReason: `window-state failed at ${phase}: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    const tabStrings = tabStringsFromSnapshot(snap)
    if (snap.windowCount === 1 && snap.tabGroupCount === 0 && snap.tabs.length === 0) {
      return {
        hasPlace: false,
        source: `no tab bar (witnessed: 1 window, 0 AXTabGroup elements, 0 AXTab/AXRadioButton elements)`,
        values: [],
        summary: null,
        raw: snap,
      }
    }
    return {
      hasPlace: true,
      source: `darwin-input AX (${snap.windowCount} window(s), ${snap.tabGroupCount} AXTabGroup, ${snap.tabs.length} tab item(s))`,
      values: tabStrings,
      summary: tabStrings.join(" | ") || null,
      ...(tabStrings.length === 0
        ? { unreadableReason: `AX reported ${snap.tabGroupCount} tab group(s) with no readable tab text` }
        : {}),
      raw: snap,
    }
  }

  let outcome: AppSemanticReading | undefined
  let restoreFatal: MacWindowRestoreFailed | undefined
  let otherFailure: unknown

  try {
    // 1. Positive control: OSC 2 sets title A.
    write(`\x1b]2;${titleA}\x07`)
    const sA = await settledTitle(driver.readTitle, titleA, before, driver.settleRereads)
    const winAfterA = sA.value
    if (winAfterA !== titleA) {
      outcome = unavailable(
        `OSC 2 did not set title A before OSC 1 (expected ${JSON.stringify(titleA)}, saw ${JSON.stringify(winAfterA)})`,
      )
    } else {
      // 2. Negative control: made-up OSC 7999 with the same settle patience as a real command (@cpo/term 5cb2255e).
      write(`\x1b]7999;${negativeText}\x07`)
      const sNeg = await settledTitle(driver.readTitle, negativeText, titleA, driver.settleRereads)
      const afterUnknown = sNeg.value
      detail.unknown = { code: "7999", sent: negativeText, after: afterUnknown, rereads: sNeg.rereads }
      if (afterUnknown !== titleA) {
        outcome = invalid(`Made-up OSC 7999 changed the title to ${JSON.stringify(afterUnknown)}`)
      } else {
        // 3. Read all places after OSC 2 set A (positive control for tab & minimized window).
        const tabAfterA = await readTabPlace("after-A")
        let outerAfterA: string | null = null
        let outerUnreadableA: string | undefined
        if (editorOnly) {
          if (!driver.readOuterWindowTitle) {
            outerUnreadableA = "outer editor window title reader not installed"
          } else {
            try {
              outerAfterA = await driver.readOuterWindowTitle()
            } catch (error) {
              outerUnreadableA = error instanceof Error ? error.message : String(error)
            }
          }
        }
        const minAfterA = await readMinimizedOnce("after-A")
        detail.afterA = {
          windowTitle: winAfterA,
          tab: tabAfterA,
          minimized: minAfterA,
          ...(editorOnly ? { outerWindowTitle: outerAfterA, outerUnreadable: outerUnreadableA } : {}),
        }

        const tabMatchMode: "exact" | "substring" | "none" = !tabAfterA.hasPlace
          ? "none"
          : tabAfterA.values.some((v) => v === titleA)
            ? "exact"
            : tabAfterA.values.some((v) => v.includes(titleA))
              ? "substring"
              : "none"
        const minMatchMode: "exact" | "substring" | "none" =
          minAfterA.title === null
            ? "none"
            : minAfterA.title === titleA
              ? "exact"
              : minAfterA.title.includes(titleA)
                ? "substring"
                : "none"

        // 4. Send target OSC 1 with payload B and settle.
        write(`\x1b]1;${payloadB}\x07`)
        const sB = await settledTitle(driver.readTitle, payloadB, titleA, driver.settleRereads)
        const winAfterB = sB.value

        const tabAfterB = await readTabPlace("after-B")
        let outerAfterB: string | null = null
        let outerUnreadableB: string | undefined
        if (editorOnly) {
          if (!driver.readOuterWindowTitle) {
            outerUnreadableB = "outer editor window title reader not installed"
          } else {
            try {
              outerAfterB = await driver.readOuterWindowTitle()
            } catch (error) {
              outerUnreadableB = error instanceof Error ? error.message : String(error)
            }
          }
        }
        const minAfterB = await readMinimizedOnce("after-B")
        detail.afterB = {
          windowTitle: winAfterB,
          rereads: sB.rereads,
          tab: tabAfterB,
          minimized: minAfterB,
          ...(editorOnly ? { outerWindowTitle: outerAfterB, outerUnreadable: outerUnreadableB } : {}),
        }

        const tabMatchedB =
          tabAfterB.hasPlace &&
          tabAfterB.values.some((v) => (tabMatchMode === "exact" ? v === payloadB : v.includes(payloadB)))
        const minMatchedB =
          minAfterB.title !== null &&
          (minMatchMode === "exact"
            ? matchText(minAfterB.title, payloadB, "exact")
            : matchText(minAfterB.title, payloadB, "substring"))
        const outerMatchedB = outerAfterB !== null && outerAfterB.includes(payloadB)

        outcome = {
          status: "measured",
          reader: "mac-osc1",
          runId,
          editorOnly,
          titleA,
          payloadB,
          unknown: { code: "7999", after: afterUnknown },
          windowTitle: { afterA: winAfterA, afterB: winAfterB },
          tabTitle: {
            hasPlace: editorOnly ? true : tabAfterA.hasPlace || tabAfterB.hasPlace,
            source: tabAfterA.source,
            afterA: editorOnly ? winAfterA : tabAfterA.summary,
            afterB: editorOnly ? winAfterB : tabAfterB.summary,
            matchedA: editorOnly ? winAfterA === titleA : tabMatchMode !== "none",
            matchedB: editorOnly ? winAfterB === payloadB : tabMatchedB,
            ...((tabAfterA.unreadableReason ?? tabAfterB.unreadableReason)
              ? { unreadableReason: tabAfterA.unreadableReason ?? tabAfterB.unreadableReason }
              : {}),
          },
          minimizedTitle: {
            afterA: minAfterA.title,
            afterB: minAfterB.title,
            matchedA: minMatchMode !== "none",
            matchedB: minMatchedB,
            matchMode: minMatchMode,
            ...((minAfterA.unreadableReason ?? minAfterB.unreadableReason)
              ? { unreadableReason: minAfterA.unreadableReason ?? minAfterB.unreadableReason }
              : {}),
          },
          ...(editorOnly
            ? {
                outerWindowTitle: {
                  afterA: outerAfterA,
                  afterB: outerAfterB,
                  matchedB: outerMatchedB,
                  ...((outerUnreadableA ?? outerUnreadableB)
                    ? { unreadableReason: outerUnreadableA ?? outerUnreadableB }
                    : {}),
                },
              }
            : {}),
          detail,
        }
      }
    }
  } catch (error) {
    if (error instanceof MacWindowRestoreFailed) {
      restoreFatal = error
      throw error
    }
    otherFailure = error
    return unavailable(`Owned macOS OSC 1 read failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (!restoreFatal) {
      try {
        write(`\x1b]0;${before}\x07\x1b]2;${before}\x07`)
        const restored = await settledTitle(driver.readTitle, before, [titleA, payloadB], driver.settleRereads)
        detail.restored = restored.value
        if (restored.value !== before && otherFailure === undefined && outcome?.status === "measured") {
          outcome = unavailable(
            `Owned title restoration was not read back after OSC 1: expected ${JSON.stringify(before)}, saw ${JSON.stringify(restored.value)}`,
          )
        }
      } catch (restoreError) {
        detail.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError)
        if (otherFailure === undefined && outcome?.status === "measured") {
          outcome = unavailable(`Owned title restoration failed after OSC 1: ${String(detail.restoreError)}`)
        }
      }
    }
  }

  return outcome ?? unavailable("OSC 1 produced no reading")
}
