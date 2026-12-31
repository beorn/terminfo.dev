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
import { setTimeout as delay } from "node:timers/promises"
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

export type MacOsc1ChromePhase = "before-A" | "after-A" | "after-7999" | "after-B"

/** Cadence between consecutive outside-text-area chrome pictures while waiting for rest. */
export const CHROME_POLL_MS = 500
/** Base quiet time (ms) for before-A / after-A and floor for after-7999 / after-B. */
export const CHROME_BASE_QUIET_MS = 3_000
/** Quiet-time multiplier applied to the measured after-A delay for after-7999 and after-B. */
export const CHROME_DELAY_MULTIPLIER = 3
/** Maximum settle wait (ms) per chrome step before leaving the row open. */
export const CHROME_MAX_SETTLE_MS = 20_000
/** Exact open reason when outside-text-area pixels do not come to rest within CHROME_MAX_SETTLE_MS. */
export const CHROME_NOT_AT_REST_REASON = "the area outside the text did not come to rest"

export interface MacOsc1ChromeStepRecord {
  readonly phase: MacOsc1ChromePhase
  readonly pictures: number
  /** Elapsed ms from command write (or step start for before-A) to the last outside-text-area change, or null if unchanged. */
  readonly lastChangeMs: number | null
  readonly quietTimeMs: number
  readonly settled: boolean
  readonly finalRef: string | null
  /** Kept picture refs: every shot that differed from the one before, plus the last shot of the step. */
  readonly keptRefs: readonly string[]
}

export interface MacOsc1ChromeShot {
  readonly frame?: unknown
  readonly ref: string
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
  /** Calibrated text-area rectangle in image pixels; everything OUTSIDE this rectangle is compared. */
  readonly textArea: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
}

export interface OutsideTextAreaDiff {
  readonly comparable: boolean
  readonly reason?: string
  readonly outsidePixels: number
  readonly changedPixels: number
  readonly changedBounds?: {
    readonly minX: number
    readonly minY: number
    readonly maxX: number
    readonly maxY: number
  }
}

/**
 * Compare two window captures strictly OUTSIDE the calibrated text area (Warp and cmux custom-drawn
 * tab bars / sidebars; #34529 Piece 14 repair 1).
 */
export function diffOutsideTextArea(a: MacOsc1ChromeShot, b: MacOsc1ChromeShot): OutsideTextAreaDiff {
  if (a.width !== b.width || a.height !== b.height) {
    return {
      comparable: false,
      reason: `window image size changed (${a.width}x${a.height} vs ${b.width}x${b.height})`,
      outsidePixels: 0,
      changedPixels: 0,
    }
  }
  const expectedBytes = a.width * a.height * 4
  if (a.rgba.length !== expectedBytes || b.rgba.length !== expectedBytes) {
    return {
      comparable: false,
      reason: `decoded RGBA length mismatch for ${a.width}x${a.height}`,
      outsidePixels: 0,
      changedPixels: 0,
    }
  }
  const ta = a.textArea
  const tb = b.textArea
  if (ta.x !== tb.x || ta.y !== tb.y || ta.width !== tb.width || ta.height !== tb.height) {
    return {
      comparable: false,
      reason: `calibrated text area moved (${ta.width}x${ta.height}+${ta.x}+${ta.y} vs ${tb.width}x${tb.height}+${tb.x}+${tb.y})`,
      outsidePixels: 0,
      changedPixels: 0,
    }
  }
  if (
    ta.width < 1 ||
    ta.height < 1 ||
    ta.x < 0 ||
    ta.y < 0 ||
    ta.x + ta.width > a.width ||
    ta.y + ta.height > a.height
  ) {
    return {
      comparable: false,
      reason: `calibrated text area ${ta.width}x${ta.height}+${ta.x}+${ta.y} does not fit inside ${a.width}x${a.height}`,
      outsidePixels: 0,
      changedPixels: 0,
    }
  }
  const x0 = ta.x
  const x1 = ta.x + ta.width
  const y0 = ta.y
  const y1 = ta.y + ta.height
  let outsidePixels = 0
  let changedPixels = 0
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = -1
  let maxY = -1
  for (let py = 0; py < a.height; py++) {
    const inY = py >= y0 && py < y1
    const rowOffset = py * a.width * 4
    for (let px = 0; px < a.width; px++) {
      if (inY && px >= x0 && px < x1) continue
      outsidePixels++
      const idx = rowOffset + px * 4
      if (
        a.rgba[idx] !== b.rgba[idx] ||
        a.rgba[idx + 1] !== b.rgba[idx + 1] ||
        a.rgba[idx + 2] !== b.rgba[idx + 2] ||
        a.rgba[idx + 3] !== b.rgba[idx + 3]
      ) {
        changedPixels++
        if (px < minX) minX = px
        if (py < minY) minY = py
        if (px > maxX) maxX = px
        if (py > maxY) maxY = py
      }
    }
  }
  if (outsidePixels === 0) {
    return {
      comparable: false,
      reason: "text area covers the entire captured window; no pixels outside the text area",
      outsidePixels: 0,
      changedPixels: 0,
    }
  }
  return {
    comparable: true,
    outsidePixels,
    changedPixels,
    ...(changedPixels > 0 ? { changedBounds: { minX, minY, maxX, maxY } } : {}),
  }
}

export function isChromePictureTabAppId(appId: MacTitleAppId): boolean {
  return appId === "warp" || appId === "cmux"
}

export interface MacOsc1Driver {
  readonly appId: MacTitleAppId
  readonly readTitle: () => Promise<string>
  /** Outer OS window title (kCGWindowName) for editor apps whose `readTitle` is `terminal.name`. */
  readonly readOuterWindowTitle?: () => Promise<string>
  /** iTerm2 authenticated protobuf tab/session title reader. */
  readonly readITermTabState?: () => Promise<ITermTabTitleState>
  /** Capture our own window + calibrated text area for apps whose tabs are custom-drawn (Warp, cmux). */
  readonly captureChrome?: (phase: MacOsc1ChromePhase) => Promise<MacOsc1ChromeShot>
  /** Record only kept chrome pictures (the last of each step plus any that differ from the one before). */
  readonly recordChromeShot?: (shot: MacOsc1ChromeShot) => void
  /** Clock seam for unit tests (default Date.now). */
  readonly now?: () => number
  /** Sleep seam for unit tests (default timers/promises delay). */
  readonly sleepMs?: (ms: number) => Promise<void>
  /** Override poll interval between chrome pictures (default CHROME_POLL_MS = 500 ms). */
  readonly chromePollMs?: number
  /** Override base quiet time (default CHROME_BASE_QUIET_MS = 3_000 ms). */
  readonly chromeBaseQuietMs?: number
  /** Override max settle wait per chrome step (default CHROME_MAX_SETTLE_MS = 20_000 ms). */
  readonly chromeMaxSettleMs?: number
  /** Window-state / minimize / unminimize controller backed by `darwin-input-helper` (hosted Mac only). */
  readonly windowControl: DarwinOsc1WindowControl
  readonly settleRereads?: number
  readonly nonce?: () => string
}

function tabStringsFromSnapshot(snapshot: DarwinWindowStateSnapshot): string[] {
  if (!Array.isArray(snapshot.tabs)) return []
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

export async function readMacOsc1(
  featureId: string,
  runId: string,
  write: (bytes: string) => void,
  driver: MacOsc1Driver,
): Promise<AppSemanticReading> {
  const editorOnly = isMacEditorTitleAppId(driver.appId)
  const usesChromePictures = isChromePictureTabAppId(driver.appId)
  const now = driver.now ?? (() => Date.now())
  const sleepMs = driver.sleepMs ?? ((ms: number) => delay(ms))
  const chromePollMs = driver.chromePollMs ?? CHROME_POLL_MS
  const chromeBaseQuietMs = driver.chromeBaseQuietMs ?? CHROME_BASE_QUIET_MS
  const chromeMaxSettleMs = driver.chromeMaxSettleMs ?? CHROME_MAX_SETTLE_MS
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    editorOnly,
    usesChromePictures,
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
  const dockControlA = `terminfo-osc1-dock-A-${tag}`
  const negativeText = `terminfo-osc1-negative-${tag}`
  const payloadB = `terminfo-osc1-icon-B-${tag}`
  detail.tokens = { titleA, dockControlA, negativeText, payloadB }

  /**
   * Minimize our own window, check whether our single newly minimized Dock item matches `expectedText`,
   * and ALWAYS call unminimize once minimize has been started (even if minimize throws halfway through —
   * e.g. timeout or bad JSON). If unminimize fails, throw MacWindowRestoreFailed to stop the run immediately.
   *
   * Privacy (#34529 Piece 53b): keeps ONLY `ours: "yes" | "no"` and `ourText: "whole" | "part" | "none"`,
   * never a raw title of another minimized window or a window we cannot prove is ours.
   */
  type MinimizedRead = {
    ours: "yes" | "no"
    ourText: "whole" | "part" | "none"
    unreadableReason?: string
    raw?: {
      minimized: boolean
      dockReadable: boolean
      ours: "yes" | "no"
      ourText: "whole" | "part" | "none"
      newDockItemCount?: number
    }
  }

  const readMinimizedOnce = async (phase: string, expectedText: string): Promise<MinimizedRead> => {
    let minResult: Awaited<ReturnType<DarwinOsc1WindowControl["minimize"]>> | undefined
    let minimizeStarted = false
    let minimizeError: unknown
    try {
      minimizeStarted = true
      minResult = await driver.windowControl.minimize(expectedText)
    } catch (error) {
      minimizeError = error
    } finally {
      if (minimizeStarted) {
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
    if (minimizeError !== undefined) {
      return {
        ours: "no",
        ourText: "none",
        unreadableReason: `minimize failed at ${phase}: ${minimizeError instanceof Error ? minimizeError.message : String(minimizeError)}`,
      }
    }
    const ours: "yes" | "no" = minResult?.ours === "yes" ? "yes" : "no"
    const ourText: "whole" | "part" | "none" =
      ours === "yes" && (minResult?.ourText === "whole" || minResult?.ourText === "part" || minResult?.ourText === "none")
        ? minResult.ourText
        : "none"
    const safeRaw = minResult
      ? {
          minimized: minResult.minimized === true,
          dockReadable: minResult.dockReadable === true,
          ours,
          ourText,
          ...(typeof minResult.newDockItemCount === "number" ? { newDockItemCount: minResult.newDockItemCount } : {}),
        }
      : undefined
    if (!minResult?.minimized) {
      return {
        ours: "no",
        ourText: "none",
        unreadableReason: `minimize returned minimized=false at ${phase}`,
        raw: safeRaw,
      }
    }
    if (!minResult.dockReadable) {
      return {
        ours: "no",
        ourText: "none",
        unreadableReason: "Dock Accessibility tree was not readable",
        raw: safeRaw,
      }
    }
    if (ours !== "yes") {
      return {
        ours: "no",
        ourText: "none",
        unreadableReason: `expected 1 new minimized Dock item at ${phase}, saw ${minResult.newDockItemCount ?? "unknown"}`,
        raw: safeRaw,
      }
    }
    return { ours: "yes", ourText, raw: safeRaw }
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
        // Only tab.title is what the tab shows; terminalIconName, autoName and presentationName stay in raw only.
        if (typeof st.tabTitle !== "string" || st.tabTitle.length === 0) {
          return {
            hasPlace: true,
            source: `iterm2 protobuf (${st.windowCount} window(s), ${st.tabCount} tab(s))`,
            values: [],
            summary: null,
            unreadableReason: st.tabTitle === null ? "iTerm2 tab.title is null" : "iTerm2 tab.title is empty",
            raw: st,
          }
        }
        return {
          hasPlace: true,
          source: `iterm2 protobuf (${st.windowCount} window(s), ${st.tabCount} tab(s))`,
          values: [st.tabTitle],
          summary: st.tabTitle,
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
    if (!Array.isArray(snap.tabs)) {
      return {
        hasPlace: true,
        source: `darwin-input AX (${snap.windowCount} window(s), tab list unreadable)`,
        values: [],
        summary: null,
        unreadableReason: snap.windowUnreadableReason ?? "window Accessibility tab list unreadable (tabs is null)",
        raw: snap,
      }
    }
    const tabStrings = tabStringsFromSnapshot(snap)
    // Only Terminal.app uses macOS AXTabGroup for its tabs; 0 AXTabGroup may only mean "no tab bar" there.
    if (
      driver.appId === "terminal-app" &&
      snap.windowCount === 1 &&
      snap.tabGroupCount === 0 &&
      snap.tabs.length === 0
    ) {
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
    // For Warp & cmux, settle outside-text-area pictures BEFORE minimizing anything.
    let chromeBeforeA: MacOsc1ChromeShot | undefined
    let chromeAfterA: MacOsc1ChromeShot | undefined
    let chromeAfter7999: MacOsc1ChromeShot | undefined
    let chromeAfterB: MacOsc1ChromeShot | undefined
    let chromeCaptureError: string | undefined
    let afterADelayMs = 0
    const chromeSteps: Partial<Record<MacOsc1ChromePhase, MacOsc1ChromeStepRecord>> = {}

    const captureChromeStep = async (
      phase: MacOsc1ChromePhase,
      commandAt: number | undefined,
      quietTimeMs: number,
      priorSettledShot?: MacOsc1ChromeShot,
    ): Promise<MacOsc1ChromeShot | undefined> => {
      if (!usesChromePictures || chromeCaptureError !== undefined) return undefined
      if (!driver.captureChrome) {
        chromeCaptureError = "outside-text-area capture adapter not installed"
        return undefined
      }
      const stepStart = now()
      const originAt = commandAt ?? stepStart
      const deadline = originAt + chromeMaxSettleMs
      let pictures = 0
      let prevShot: MacOsc1ChromeShot | undefined
      let lastShotAt = stepStart
      let lastChangeAt = originAt
      let observedChange = false
      let settled = false
      const keptShots: MacOsc1ChromeShot[] = []
      const keepShot = (shot: MacOsc1ChromeShot) => {
        if (keptShots.at(-1) !== shot && !keptShots.some((entry) => entry.ref === shot.ref)) {
          keptShots.push(shot)
        }
      }
      try {
        const firstShot = await driver.captureChrome(phase)
        lastShotAt = now()
        pictures = 1
        prevShot = firstShot
        if (phase === "before-A") {
          lastChangeAt = lastShotAt
        } else if (phase === "after-A") {
          lastChangeAt = lastShotAt
          if (priorSettledShot) {
            const firstDiff = diffOutsideTextArea(priorSettledShot, firstShot)
            if (!firstDiff.comparable) {
              chromeCaptureError = `outside-text-area diff at ${phase} not comparable: ${firstDiff.reason}`
            } else if (firstDiff.changedPixels > 0) {
              observedChange = true
              keepShot(firstShot)
            }
          }
        } else if (priorSettledShot) {
          const firstDiff = diffOutsideTextArea(priorSettledShot, firstShot)
          if (!firstDiff.comparable) {
            chromeCaptureError = `outside-text-area diff at ${phase} not comparable: ${firstDiff.reason}`
          } else if (firstDiff.changedPixels > 0) {
            observedChange = true
            lastChangeAt = lastShotAt
            keepShot(firstShot)
          } else {
            // Unchanged since commandAt: count quiet time from the command write.
            lastChangeAt = originAt
          }
        }

        while (chromeCaptureError === undefined) {
          if (pictures >= 2 && lastShotAt - lastChangeAt >= quietTimeMs) {
            settled = true
            break
          }
          const currentNow = now()
          if (currentNow >= deadline) {
            chromeCaptureError = CHROME_NOT_AT_REST_REASON
            break
          }
          const waitMs = Math.min(chromePollMs, Math.max(1, deadline - currentNow))
          await sleepMs(waitMs)
          const nextShot = await driver.captureChrome(phase)
          lastShotAt = now()
          pictures += 1
          const stepDiff = diffOutsideTextArea(prevShot, nextShot)
          if (!stepDiff.comparable) {
            prevShot = nextShot
            chromeCaptureError = `outside-text-area diff at ${phase} not comparable: ${stepDiff.reason}`
            break
          }
          if (stepDiff.changedPixels > 0) {
            observedChange = true
            lastChangeAt = lastShotAt
            keepShot(nextShot)
          }
          prevShot = nextShot
        }

        if (prevShot) keepShot(prevShot)
        for (const kept of keptShots) {
          driver.recordChromeShot?.(kept)
        }
        chromeSteps[phase] = {
          phase,
          pictures,
          lastChangeMs: observedChange ? Math.max(0, lastChangeAt - originAt) : null,
          quietTimeMs,
          settled,
          finalRef: prevShot?.ref ?? null,
          keptRefs: keptShots.map((shot) => shot.ref),
        }
        if (phase === "after-A" && settled) {
          afterADelayMs = observedChange ? Math.max(0, lastChangeAt - originAt) : 0
        }
        return settled ? prevShot : undefined
      } catch (error) {
        if (prevShot) keepShot(prevShot)
        for (const kept of keptShots) {
          driver.recordChromeShot?.(kept)
        }
        chromeSteps[phase] = {
          phase,
          pictures,
          lastChangeMs: observedChange ? Math.max(0, lastChangeAt - originAt) : null,
          quietTimeMs,
          settled: false,
          finalRef: prevShot?.ref ?? null,
          keptRefs: keptShots.map((shot) => shot.ref),
        }
        chromeCaptureError = `outside-text-area capture failed at ${phase}: ${error instanceof Error ? error.message : String(error)}`
        return undefined
      }
    }

    chromeBeforeA = await captureChromeStep("before-A", undefined, chromeBaseQuietMs)

    // 1. Positive control: OSC 2 sets title A.
    const writeAAt = now()
    write(`\x1b]2;${titleA}\x07`)
    const sA = await settledTitle(driver.readTitle, titleA, before, driver.settleRereads)
    const winAfterA = sA.value
    if (winAfterA !== titleA) {
      outcome = unavailable(
        `OSC 2 did not set title A before OSC 1 (expected ${JSON.stringify(titleA)}, saw ${JSON.stringify(winAfterA)})`,
      )
    } else {
      chromeAfterA = await captureChromeStep("after-A", writeAAt, chromeBaseQuietMs, chromeBeforeA)
      const followQuietMs = Math.max(chromeBaseQuietMs, CHROME_DELAY_MULTIPLIER * afterADelayMs)

      // 2. Negative control: made-up OSC 7999 with the same settle patience as a real command (@cpo/term 5cb2255e).
      const write7999At = now()
      write(`\x1b]7999;${negativeText}\x07`)
      const sNeg = await settledTitle(driver.readTitle, negativeText, titleA, driver.settleRereads)
      const afterUnknown = sNeg.value
      detail.unknown = { code: "7999", sent: negativeText, after: afterUnknown, rereads: sNeg.rereads }
      if (afterUnknown !== titleA) {
        outcome = invalid(`Made-up OSC 7999 changed the title to ${JSON.stringify(afterUnknown)}`)
      } else {
        chromeAfter7999 = await captureChromeStep("after-7999", write7999At, followQuietMs, chromeAfterA)

        if (usesChromePictures) {
          // 3 (Warp/cmux): send OSC 1 payload B and settle the 4th picture BEFORE minimizing anything.
          const writeBAt = now()
          write(`\x1b]1;${payloadB}\x07`)
          const sB = await settledTitle(driver.readTitle, payloadB, titleA, driver.settleRereads)
          const winAfterB = sB.value
          chromeAfterB = await captureChromeStep("after-B", writeBAt, followQuietMs, chromeAfter7999)

          let chromeMatchedA = false
          let chromeChangedAfterB = false
          let chromeUnreadableReason = chromeCaptureError
          if (chromeCaptureError === undefined && chromeBeforeA && chromeAfterA && chromeAfter7999 && chromeAfterB) {
            const diffBeforeToA = diffOutsideTextArea(chromeBeforeA, chromeAfterA)
            const diffATo7999 = diffOutsideTextArea(chromeAfterA, chromeAfter7999)
            const diffAToB = diffOutsideTextArea(chromeAfterA, chromeAfterB)
            detail.chromePictures = {
              refs: {
                beforeA: chromeBeforeA.ref,
                afterA: chromeAfterA.ref,
                after7999: chromeAfter7999.ref,
                afterB: chromeAfterB.ref,
              },
              afterADelayMs,
              followQuietMs,
              steps: chromeSteps,
              image: { width: chromeAfterA.width, height: chromeAfterA.height },
              textArea: chromeAfterA.textArea,
              diffBeforeToA,
              diffATo7999,
              diffAToB,
            }
            if (!diffBeforeToA.comparable) {
              chromeUnreadableReason = `outside-text-area diff before-A -> after-A not comparable: ${diffBeforeToA.reason}`
            } else if (!diffATo7999.comparable) {
              chromeUnreadableReason = `outside-text-area diff after-A -> after-7999 not comparable: ${diffATo7999.reason}`
            } else if (!diffAToB.comparable) {
              chromeUnreadableReason = `outside-text-area diff after-A -> after-B not comparable: ${diffAToB.reason}`
            } else if (diffBeforeToA.changedPixels === 0) {
              chromeMatchedA = false
              chromeUnreadableReason = `no pixels outside the text area changed after OSC 2 title A (${chromeBeforeA.ref} vs ${chromeAfterA.ref})`
            } else if (diffATo7999.changedPixels > 0) {
              chromeMatchedA = false
              chromeUnreadableReason = `pixels outside the text area changed after made-up OSC 7999 (${diffATo7999.changedPixels} px; ${chromeAfterA.ref} vs ${chromeAfter7999.ref})`
            } else if (chromeSteps["after-7999"]?.lastChangeMs != null) {
              // A change that went away again by the last picture still means that this place doesn't hold still.
              chromeMatchedA = false
              chromeUnreadableReason = `the area outside the text changed for a moment after made-up OSC 7999 (at ${chromeSteps["after-7999"].lastChangeMs} ms)`
            } else if (diffAToB.changedPixels > 0) {
              chromeMatchedA = true
              chromeChangedAfterB = true
              chromeUnreadableReason = `pixels outside the text area changed after OSC 1 payload B (${diffAToB.changedPixels} px; inspect ${chromeAfterA.ref} vs ${chromeAfterB.ref})`
            } else if (chromeSteps["after-B"]?.lastChangeMs != null) {
              chromeMatchedA = true
              chromeChangedAfterB = true
              chromeUnreadableReason = `the area outside the text changed for a moment after OSC 1 payload B (at ${chromeSteps["after-B"].lastChangeMs} ms; inspect the pictures)`
            } else {
              chromeMatchedA = true
              chromeUnreadableReason = undefined
            }
          } else {
            detail.chromePictures = {
              error: chromeCaptureError ?? "outside-text-area captures incomplete",
              afterADelayMs,
              followQuietMs,
              steps: chromeSteps,
              refs: {
                beforeA: chromeBeforeA?.ref ?? null,
                afterA: chromeAfterA?.ref ?? null,
                after7999: chromeAfter7999?.ref ?? null,
                afterB: chromeAfterB?.ref ?? null,
              },
            }
          }

          // 4 (Warp/cmux): now check minimized Dock tile (after-B first, then OSC 2 dockControlA if needed for No).
          const minAfterB = await readMinimizedOnce("after-B", payloadB)
          const minMatchedB = minAfterB.ours === "yes" && (minAfterB.ourText === "whole" || minAfterB.ourText === "part")
          let minAfterA: MinimizedRead = { ours: "no", ourText: "none" }
          let minMatchMode: "exact" | "substring" | "none" =
            minAfterB.ours !== "yes"
              ? "none"
              : minAfterB.ourText === "whole"
                ? "exact"
                : minAfterB.ourText === "part"
                  ? "substring"
                  : "none"
          if (!minMatchedB && winAfterB === titleA) {
            write(`\x1b]2;${dockControlA}\x07`)
            const sDock = await settledTitle(driver.readTitle, dockControlA, [titleA, payloadB], driver.settleRereads)
            if (sDock.value !== dockControlA) {
              minAfterA = {
                ours: "no",
                ourText: "none",
                unreadableReason: `OSC 2 dock control title did not settle (expected ${JSON.stringify(dockControlA)}, saw ${JSON.stringify(sDock.value)})`,
              }
            } else {
              minAfterA = await readMinimizedOnce("control-A", dockControlA)
              minMatchMode =
                minAfterA.ours !== "yes"
                  ? "none"
                  : minAfterA.ourText === "whole"
                    ? "exact"
                    : minAfterA.ourText === "part"
                      ? "substring"
                      : "none"
            }
          }
          detail.afterA = { windowTitle: winAfterA, minimized: minAfterA }
          detail.afterB = { windowTitle: winAfterB, rereads: sB.rereads, minimized: minAfterB }

          outcome = {
            status: "measured",
            reader: "mac-osc1",
            runId,
            editorOnly: false,
            titleA,
            payloadB,
            unknown: { code: "7999", after: afterUnknown },
            windowTitle: { afterA: winAfterA, afterB: winAfterB },
            tabTitle: {
              hasPlace: true,
              source: "outside-text-area picture (before A, after A, after OSC 7999, after B)",
              afterA: chromeAfterA?.ref ?? null,
              afterB: chromeAfterB?.ref ?? null,
              matchedA: chromeMatchedA,
              matchedB: false,
              ...(chromeChangedAfterB ? { chromeChangedAfterB: true } : {}),
              ...(chromeUnreadableReason ? { unreadableReason: chromeUnreadableReason } : {}),
            },
            minimizedTitle: {
              oursA: minAfterA.ours,
              ourTextA: minAfterA.ourText,
              oursB: minAfterB.ours,
              ourTextB: minAfterB.ourText,
              matchedA: minMatchMode !== "none",
              matchedB: minMatchedB,
              matchMode: minMatchMode,
              ...((minAfterB.unreadableReason ?? minAfterA.unreadableReason)
                ? { unreadableReason: minAfterB.unreadableReason ?? minAfterA.unreadableReason }
                : {}),
            },
            detail,
          }
        } else {
          // 3 (Terminal.app, iTerm2, VS Code, Cursor): read all places after OSC 2 set A.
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
          const minAfterA = await readMinimizedOnce("after-A", titleA)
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
            minAfterA.ours !== "yes"
              ? "none"
              : minAfterA.ourText === "whole"
                ? "exact"
                : minAfterA.ourText === "part"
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
          const minAfterB = await readMinimizedOnce("after-B", payloadB)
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
            minAfterB.ours === "yes" &&
            (minMatchMode === "exact"
              ? minAfterB.ourText === "whole"
              : minAfterB.ourText === "whole" || minAfterB.ourText === "part")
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
              oursA: minAfterA.ours,
              ourTextA: minAfterA.ourText,
              oursB: minAfterB.ours,
              ourTextB: minAfterB.ourText,
              matchedA: minMatchMode !== "none",
              matchedB: minMatchedB,
              matchMode: minMatchMode,
              ...((minAfterA.unreadableReason ?? minAfterB.unreadableReason)
                ? { unreadableReason: minAfterA.unreadableReason ?? minAfterB.unreadableReason }
                : {}),
            },
            ...(driver.appId === "terminal-app" && tabAfterA.raw && tabAfterB.raw
              ? {
                  shownTitle: {
                    afterA: (tabAfterA.raw as DarwinWindowStateSnapshot).axTitle ?? "",
                    afterB: (tabAfterB.raw as DarwinWindowStateSnapshot).axTitle ?? "",
                  },
                }
              : {}),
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
        const restored = await settledTitle(
          driver.readTitle,
          before,
          [titleA, dockControlA, payloadB],
          driver.settleRereads,
        )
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
