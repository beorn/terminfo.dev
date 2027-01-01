/**
 * Read cmux's own `notification.list` through the owned `cmuxOnly` control socket while cmux stays
 * focused (#34529 Piece 38). Never calls `cmux notify` / `notification.create` (only terminal OSC bytes
 * count), clears only entries carrying this run's random nonces via `dismiss-notification --id`, and
 * stops immediately without pressing anything if macOS raises a notification permission dialog or focus
 * leaves cmux.
 */
import { randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import {
  CMUX_NOTIFICATION_COOLDOWN_MS,
  CMUX_NOTIFICATION_MIN_WAIT_MS,
  CMUX_NOTIFICATION_ORDER,
  CMUX_NOTIFICATION_RETRY_STEPS,
  type CmuxNotificationFieldMatch,
  type CmuxNotificationMatch,
  type CmuxNotificationReading,
  type CmuxNotificationRetryReading,
  type CmuxNotificationStepKey,
  type CmuxNotificationStepReading,
  type CmuxNotificationTextField,
  type CmuxUnexpectedWindow,
} from "@terminfo/probe-defs"
import { cmuxConfigGuard, type CmuxConfigObservation } from "./cmux-owned-history.ts"

export interface CmuxNotificationEntry {
  readonly id: string
  readonly workspaceId: string | null
  readonly surfaceId: string | null
  readonly isRead: boolean
  readonly title: string
  readonly subtitle: string
  readonly body: string
  readonly createdAt: string | null
}

export interface MacOsVisibleWindow {
  readonly owner: string
  readonly ownerPid?: number | null
  readonly windowNumber: number
  readonly width: number
  readonly height: number
  readonly onScreen?: boolean
}

export interface MacOsWindowCheck {
  readonly frontmostPid: number | null
  readonly promptOwner: string | null
  readonly visibleWindows: readonly MacOsVisibleWindow[]
}

interface CommandOutcome {
  status?: number | null
  signal?: NodeJS.Signals | null
  error?: Error
  stdout?: Buffer | string | null
  stderr?: Buffer | string | null
}

const PROMPT_WINDOW_OWNERS = new Set(["UserNotificationCenter"])

const textOf = (value: Buffer | string | null | undefined): string =>
  value == null ? "" : Buffer.isBuffer(value) ? value.toString("utf8") : value

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Parse `cmux list-notifications --json` output (array or `{ notifications: [...] }`). */
export function parseCmuxNotificationList(stdout: string): CmuxNotificationEntry[] {
  const trimmed = stdout.trim()
  if (trimmed === "" || trimmed === "No notifications") return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`cmux list-notifications --json returned non-JSON output (length ${trimmed.length})`)
  }
  const items = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.notifications)
      ? parsed.notifications
      : undefined
  if (!items) {
    throw new Error("cmux list-notifications --json returned neither an array nor { notifications: [...] }")
  }
  return items.map((item, index) => {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.trim() === "") {
      throw new Error(`cmux list-notifications entry ${index} lacks a non-empty string id`)
    }
    if (typeof item.title !== "string" || typeof item.subtitle !== "string" || typeof item.body !== "string") {
      throw new Error(`cmux list-notifications entry ${index} lacks string title/subtitle/body`)
    }
    return {
      id: item.id,
      workspaceId: typeof item.workspace_id === "string" ? item.workspace_id : null,
      surfaceId: typeof item.surface_id === "string" ? item.surface_id : null,
      isRead: item.is_read === true,
      title: item.title,
      subtitle: item.subtitle,
      body: item.body,
      createdAt: typeof item.created_at === "string" ? item.created_at : null,
    }
  })
}

/** Check whether any on-screen window belongs to macOS's notification permission prompt. */
export function detectMacOsNotificationPrompt(
  windows: readonly { readonly owner?: unknown; readonly onScreen?: unknown }[],
): string | null {
  for (const win of windows) {
    if (win.onScreen === false) continue
    if (typeof win.owner === "string" && PROMPT_WINDOW_OWNERS.has(win.owner)) return win.owner
  }
  return null
}

const visibleWindowKey = (win: Pick<MacOsVisibleWindow, "owner" | "windowNumber">): string =>
  `${win.owner}#${win.windowNumber}`

/** Return the first new visible window (not in baseline owner+number set) that does not belong to cmux. */
export function findUnexpectedNewWindow(
  windows: readonly MacOsVisibleWindow[],
  baselineKeys: ReadonlySet<string>,
  cmuxPid: number,
): CmuxUnexpectedWindow | null {
  for (const win of windows) {
    if (win.onScreen === false) continue
    if (baselineKeys.has(visibleWindowKey(win))) continue
    const isCmux =
      win.ownerPid !== undefined && win.ownerPid !== null
        ? win.ownerPid === cmuxPid
        : win.owner.toLowerCase() === "cmux"
    if (isCmux) continue
    return {
      owner: win.owner,
      ...(win.ownerPid !== undefined && { ownerPid: win.ownerPid }),
      windowNumber: win.windowNumber,
      width: win.width,
      height: win.height,
    }
  }
  return null
}

/** Parse the JXA window census output; a missing or empty window list while our window is open is unknown and throws. */
export function parseMacOsNotificationWindowState(stdout: string): MacOsWindowCheck {
  const parsed = JSON.parse(stdout.trim()) as {
    frontmostPid?: unknown
    windows?: unknown
  }
  if (!Array.isArray(parsed.windows)) {
    throw new Error("macOS window check returned no window list (CGWindowListCopyWindowInfo failed); window state is unknown")
  }
  if (parsed.windows.length === 0) {
    throw new Error("macOS window check returned an empty window list although our window is open; window state is unknown")
  }
  const visibleWindows: MacOsVisibleWindow[] = parsed.windows.map((entry) => {
    const win = (entry ?? {}) as {
      owner?: unknown
      ownerPid?: unknown
      windowNumber?: unknown
      width?: unknown
      height?: unknown
    }
    return {
      owner: typeof win.owner === "string" ? win.owner : "",
      ownerPid: typeof win.ownerPid === "number" ? win.ownerPid : null,
      windowNumber: typeof win.windowNumber === "number" ? win.windowNumber : 0,
      width: typeof win.width === "number" ? win.width : 0,
      height: typeof win.height === "number" ? win.height : 0,
    }
  })
  return {
    frontmostPid: typeof parsed.frontmostPid === "number" ? parsed.frontmostPid : null,
    promptOwner: detectMacOsNotificationPrompt(visibleWindows),
    visibleWindows,
  }
}

/** Read-only macOS check for frontmost app PID, visible windows (owner/number/size), and `UserNotificationCenter`. Never clicks. */
export function readMacOsNotificationWindowState(): MacOsWindowCheck {
  if (process.platform !== "darwin") return { frontmostPid: null, promptOwner: null, visibleWindows: [] }
  const script = [
    "ObjC.import('AppKit');",
    "ObjC.import('CoreGraphics');",
    "var front = $.NSWorkspace.sharedWorkspace.frontmostApplication;",
    "var frontPid = front ? Number(front.processIdentifier) : null;",
    "var raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);",
    "if (!raw) {",
    "  JSON.stringify({ frontmostPid: frontPid, windows: null });",
    "} else {",
    "  var wins = [];",
    "  var count = Number($.CFArrayGetCount(raw));",
    "  for (var i = 0; i < count; i++) {",
    "    var dict = ObjC.castRefToObject($.CFArrayGetValueAtIndex(raw, i));",
    "    var owner = dict.objectForKey('kCGWindowOwnerName');",
    "    var ownerPid = dict.objectForKey('kCGWindowOwnerPID');",
    "    var winNum = dict.objectForKey('kCGWindowNumber');",
    "    var bounds = dict.objectForKey('kCGWindowBounds');",
    "    var width = bounds ? Number(ObjC.unwrap(bounds.objectForKey('Width')) || 0) : 0;",
    "    var height = bounds ? Number(ObjC.unwrap(bounds.objectForKey('Height')) || 0) : 0;",
    "    wins.push({",
    "      owner: owner ? String(ObjC.unwrap(owner)) : '',",
    "      ownerPid: ownerPid ? Number(ObjC.unwrap(ownerPid)) : null,",
    "      windowNumber: winNum ? Number(ObjC.unwrap(winNum)) : 0,",
    "      width: width,",
    "      height: height,",
    "    });",
    "  }",
    "  JSON.stringify({ frontmostPid: frontPid, windows: wins });",
    "}",
  ].join("\n")
  const result = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  })
  if (result.error || result.signal != null || result.status !== 0) {
    throw new Error(
      `macOS window check failed: ${result.error?.message ?? result.signal ?? `exit ${String(result.status)}`} ${textOf(result.stderr).trim()}`,
    )
  }
  return parseMacOsNotificationWindowState(textOf(result.stdout))
}

const NOTIFICATION_FIELDS: readonly CmuxNotificationTextField[] = ["title", "subtitle", "body"]

function locateFieldMatch(
  entry: CmuxNotificationEntry,
  needle: string,
  preferred?: CmuxNotificationTextField,
): CmuxNotificationFieldMatch | null {
  if (needle.length === 0) return null
  const order: CmuxNotificationTextField[] = preferred
    ? [preferred, ...NOTIFICATION_FIELDS.filter((field) => field !== preferred)]
    : [...NOTIFICATION_FIELDS]
  for (const field of order) {
    if (entry[field] === needle) return { field, exact: true }
  }
  for (const field of order) {
    if (entry[field].includes(needle)) return { field, exact: false }
  }
  return null
}

function toMatch(
  entry: CmuxNotificationEntry,
  selector: CmuxNotificationStepKey,
  nonce: string,
  titleNonce?: string,
  subtitleNonce?: string,
): CmuxNotificationMatch {
  if (selector === "777" || selector === "99-title-body") {
    const titleNeedle = titleNonce ?? nonce
    return {
      id: entry.id,
      surfaceId: entry.surfaceId,
      isRead: entry.isRead,
      textMatch: locateFieldMatch(entry, nonce, "body"),
      titleMatch: locateFieldMatch(entry, titleNeedle, "title"),
    }
  }
  if (selector === "99-doc-3part") {
    return {
      id: entry.id,
      surfaceId: entry.surfaceId,
      isRead: entry.isRead,
      textMatch: locateFieldMatch(entry, nonce, "body"),
      titleMatch: titleNonce !== undefined ? locateFieldMatch(entry, titleNonce, "title") : null,
      subtitleMatch: subtitleNonce !== undefined ? locateFieldMatch(entry, subtitleNonce, "subtitle") : null,
    }
  }
  const preferred: CmuxNotificationTextField | undefined =
    selector === "9" ? "body" : selector === "99" || selector === "99-doc-simple" ? "title" : undefined
  return {
    id: entry.id,
    surfaceId: entry.surfaceId,
    isRead: entry.isRead,
    textMatch: locateFieldMatch(entry, nonce, preferred),
  }
}

function findMatchingEntry(
  entries: readonly CmuxNotificationEntry[],
  selector: CmuxNotificationStepKey,
  nonce: string,
  titleNonce?: string,
  subtitleNonce?: string,
  excludeIds?: ReadonlySet<string>,
): CmuxNotificationEntry | undefined {
  const candidates = entries.filter((entry) => !excludeIds?.has(entry.id))
  if (selector === "777" || selector === "99-title-body") {
    const titleNeedle = titleNonce ?? nonce
    return (
      candidates.find((entry) => entry.title === titleNeedle && entry.body === nonce) ??
      candidates.find(
        (entry) =>
          locateFieldMatch(entry, titleNeedle, "title") !== null && locateFieldMatch(entry, nonce, "body") !== null,
      ) ??
      candidates.find(
        (entry) =>
          locateFieldMatch(entry, titleNeedle, "title") !== null || locateFieldMatch(entry, nonce, "body") !== null,
      )
    )
  }
  if (selector === "99-doc-3part") {
    const titleNeedle = titleNonce ?? ""
    const subNeedle = subtitleNonce ?? ""
    return (
      candidates.find((entry) => entry.title === titleNeedle && entry.subtitle === subNeedle && entry.body === nonce) ??
      candidates.find(
        (entry) =>
          locateFieldMatch(entry, titleNeedle, "title") !== null &&
          locateFieldMatch(entry, subNeedle, "subtitle") !== null &&
          locateFieldMatch(entry, nonce, "body") !== null,
      ) ??
      candidates.find(
        (entry) =>
          locateFieldMatch(entry, titleNeedle, "title") !== null ||
          locateFieldMatch(entry, subNeedle, "subtitle") !== null ||
          locateFieldMatch(entry, nonce, "body") !== null,
      )
    )
  }
  if (selector === "99-doc-simple") {
    return (
      candidates.find((entry) => entry.title === nonce || entry.body === nonce) ??
      candidates.find((entry) => locateFieldMatch(entry, nonce, "title") !== null)
    )
  }
  const preferred: CmuxNotificationTextField | undefined =
    selector === "9" ? "body" : selector === "99" ? "title" : undefined
  return (
    (preferred ? candidates.find((entry) => entry[preferred] === nonce) : undefined) ??
    candidates.find((entry) => locateFieldMatch(entry, nonce, preferred) !== null)
  )
}

function entryCarriesAnyNonce(entry: CmuxNotificationEntry, nonces: readonly string[]): boolean {
  return nonces.some(
    (nonce) =>
      nonce.length > 0 && (entry.title.includes(nonce) || entry.subtitle.includes(nonce) || entry.body.includes(nonce)),
  )
}

export interface LookAtCmuxNotificationsOptions {
  readonly executable: string
  readonly surface: string
  readonly appPid: number
  readonly configAtLaunch: CmuxConfigObservation | undefined
  readonly observeConfig: () => CmuxConfigObservation
  /** Write the OSC bytes to the owned cmux surface and confirm parsing via cursor position query. */
  readonly sendAndConfirm: (sequence: string) => Promise<boolean>
  readonly spawn?: (args: readonly string[]) => CommandOutcome
  readonly checkWindow?: () => MacOsWindowCheck
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly randomId?: () => string
  readonly minWaitMs?: number
  readonly cooldownMs?: number
  readonly pollMs?: number
}

/**
 * Run the ordered cmux notification sequence (`7999 -> 99 -> 777 -> 9`) over the terminal while reading
 * `notification.list` through cmux's `cmuxOnly` control socket, then dismiss ONLY entries carrying our nonces.
 */
export async function lookAtCmuxNotifications(
  options: LookAtCmuxNotificationsOptions,
): Promise<CmuxNotificationReading> {
  const now = options.now ?? (() => Date.now())
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      }))
  const randomId = options.randomId ?? (() => randomUUID())
  const minWaitMs = Math.max(CMUX_NOTIFICATION_MIN_WAIT_MS, options.minWaitMs ?? CMUX_NOTIFICATION_MIN_WAIT_MS)
  const cooldownMs = Math.max(CMUX_NOTIFICATION_COOLDOWN_MS, options.cooldownMs ?? CMUX_NOTIFICATION_COOLDOWN_MS)
  const pollMs = Math.max(10, options.pollMs ?? 50)
  const checkWindow = options.checkWindow ?? readMacOsNotificationWindowState

  const runCli = (args: readonly string[]): string => {
    // Hard invariant: never invoke cmux's socket notification-creation command; only terminal OSC bytes count.
    if (args[0] === "notify" || args[0] === "notification.create") {
      throw new Error("cmux notification test must never invoke socket notification creation")
    }
    const result =
      options.spawn === undefined
        ? spawnSync(options.executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 })
        : options.spawn(args)
    if (result.error || result.signal != null || result.status !== 0) {
      const reason = result.error?.message ?? result.signal ?? `exit ${String(result.status)}`
      const stderrLength = textOf(result.stderr).trim().length
      throw new Error(`cmux ${args[0] ?? "cli"} failed (${reason}; stderr length ${stderrLength})`)
    }
    return textOf(result.stdout)
  }

  const listNotifications = () => parseCmuxNotificationList(runCli(["list-notifications", "--json"]))
  const dismissNotification = (id: string) => {
    runCli(["dismiss-notification", "--id", id])
  }

  const launchGuard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
  if (launchGuard.status === "refused") {
    return { unavailable: launchGuard.reason }
  }

  const checkFocusAndPrompt = (
    baselineWindowKeys?: ReadonlySet<string>,
  ):
    | { ok: true; visibleWindows: readonly MacOsVisibleWindow[] }
    | {
        ok: false
        promptOwner: string | null
        focused: boolean
        unexpectedWindow: CmuxUnexpectedWindow | null
      } => {
    const win = checkWindow()
    if (win.promptOwner !== null) {
      return { ok: false, promptOwner: win.promptOwner, focused: false, unexpectedWindow: null }
    }
    if (baselineWindowKeys !== undefined) {
      const unexpected = findUnexpectedNewWindow(win.visibleWindows, baselineWindowKeys, options.appPid)
      if (unexpected !== null) {
        return { ok: false, promptOwner: null, focused: true, unexpectedWindow: unexpected }
      }
    }
    if (win.frontmostPid !== options.appPid) {
      return { ok: false, promptOwner: null, focused: false, unexpectedWindow: null }
    }
    return { ok: true, visibleWindows: win.visibleWindows }
  }

  const initialWindow = checkFocusAndPrompt()
  if (!initialWindow.ok) {
    return {
      unavailable: initialWindow.promptOwner
        ? `macOS prompt (${initialWindow.promptOwner}) present before notification check; stopped without pressing anything`
        : "cmux window was not focused before notification check",
      macOsPromptDetected: initialWindow.promptOwner !== null,
      focused: initialWindow.focused,
    }
  }
  // Remember visible windows (owner + window number) before the first command so any new non-cmux banner/dialog stops the test.
  const baselineWindowKeys = new Set(
    initialWindow.visibleWindows.filter((win) => win.onScreen !== false).map(visibleWindowKey),
  )

  const makeStepPayload = (
    selector: CmuxNotificationStepKey,
  ): {
    readonly selector: CmuxNotificationStepKey
    readonly sequence: string
    readonly nonce: string
    readonly titleNonce?: string
    readonly subtitleNonce?: string
    readonly nonces: readonly string[]
  } => {
    if (selector === "7999") {
      const nonce = `terminfo-cmux-7999-${randomId()}`
      return { selector, sequence: `\x1b]7999;${nonce}\x07`, nonce, nonces: [nonce] }
    }
    if (selector === "99") {
      const id = `ti99-${randomId().slice(0, 12)}`
      const nonce = `terminfo-cmux-99-${randomId()}`
      return { selector, sequence: `\x1b]99;i=${id}:d=1:p=title;${nonce}\x1b\\`, nonce, nonces: [nonce] }
    }
    if (selector === "99-title-body") {
      const id = `ti99tb-${randomId().slice(0, 12)}`
      const titleNonce = `terminfo-cmux-99tbt-${randomId()}`
      const nonce = `terminfo-cmux-99tbb-${randomId()}`
      return {
        selector,
        sequence:
          `\x1b]99;i=${id}:d=0:p=title;${titleNonce}\x1b\\` +
          `\x1b]99;i=${id}:p=body;${nonce}\x1b\\`,
        nonce,
        titleNonce,
        nonces: [titleNonce, nonce],
      }
    }
    if (selector === "99-doc-3part") {
      const id = `ti99d3-${randomId().slice(0, 12)}`
      const titleNonce = `terminfo-cmux-99d3t-${randomId()}`
      const subtitleNonce = `terminfo-cmux-99d3s-${randomId()}`
      const nonce = `terminfo-cmux-99d3b-${randomId()}`
      return {
        selector,
        sequence:
          `\x1b]99;i=${id};e=1;d=0;p=title:${titleNonce}\x1b\\` +
          `\x1b]99;i=${id};e=1;d=0;p=subtitle:${subtitleNonce}\x1b\\` +
          `\x1b]99;i=${id};e=1;d=1;p=body:${nonce}\x1b\\`,
        nonce,
        titleNonce,
        subtitleNonce,
        nonces: [titleNonce, subtitleNonce, nonce],
      }
    }
    if (selector === "99-doc-simple") {
      const id = `ti99ds-${randomId().slice(0, 12)}`
      const nonce = `terminfo-cmux-99ds-${randomId()}`
      return { selector, sequence: `\x1b]99;i=${id};e=1;d=0:${nonce}\x1b\\`, nonce, nonces: [nonce] }
    }
    if (selector === "777") {
      const titleNonce = `terminfo-cmux-777t-${randomId()}`
      const nonce = `terminfo-cmux-777b-${randomId()}`
      return {
        selector,
        sequence: `\x1b]777;notify;${titleNonce};${nonce}\x07`,
        nonce,
        titleNonce,
        nonces: [titleNonce, nonce],
      }
    }
    const nonce = `terminfo-cmux-9-${randomId()}`
    return { selector, sequence: `\x1b]9;${nonce}\x07`, nonce, nonces: [nonce] }
  }

  const plan = CMUX_NOTIFICATION_ORDER.map((selector) => makeStepPayload(selector))

  let baselineCount = 0
  let longestArrivalMs = 0
  let focused = true
  let macOsPromptDetected = false
  let promptOwner: string | undefined
  let unexpectedWindow: CmuxUnexpectedWindow | undefined
  const executedOrder: CmuxNotificationStepKey[] = []
  const sentSteps: Array<{
    readonly selector: CmuxNotificationStepKey
    readonly nonces: readonly string[]
    readonly beforeIds: ReadonlySet<string>
  }> = []
  const sentAtBySelector = new Map<CmuxNotificationStepKey, number>()
  const beforeIdsBySelector = new Map<CmuxNotificationStepKey, ReadonlySet<string>>()
  const otherNewBySelector = new Map<CmuxNotificationStepKey, Set<string>>()
  const retrySentAtBySelector = new Map<CmuxNotificationStepKey, number>()
  const retryBeforeIdsBySelector = new Map<CmuxNotificationStepKey, ReadonlySet<string>>()
  const retryOtherNewBySelector = new Map<CmuxNotificationStepKey, Set<string>>()
  const stepMap: Partial<Record<CmuxNotificationStepKey, CmuxNotificationStepReading>> = {}
  const dismissedIds: string[] = []
  const cleanupErrors: string[] = []
  const seenBeforeCatchUp = new Set<string>()
  let preExistingNonceError: string | undefined
  let runtimeError: string | undefined

  const isCreatedBySentStep = (entry: CmuxNotificationEntry): boolean =>
    sentSteps.some((step) => !step.beforeIds.has(entry.id) && entryCarriesAnyNonce(entry, step.nonces))

  /**
   * cmux keeps one entry per surface, so a later notification replaces an earlier one. Check every
   * poll for late arrivals of earlier still-unmatched steps (both try 1 and retry) so a later command
   * can never overwrite a late match before the end-of-run catch-up poll sees it.
   */
  const catchLateMatchesForEarlierSteps = (entries: readonly CmuxNotificationEntry[], observedAt: number) => {
    for (const key of executedOrder) {
      const existing = stepMap[key]
      if (!existing) continue
      if (existing.matchedEntry === null) {
        const sentAt = sentAtBySelector.get(key)
        if (sentAt !== undefined) {
          const late = findMatchingEntry(
            entries,
            key,
            existing.nonce,
            existing.titleNonce,
            existing.subtitleNonce,
            beforeIdsBySelector.get(key),
          )
          if (late) {
            const lateArrivalMs = Math.max(0, observedAt - sentAt)
            if (lateArrivalMs > longestArrivalMs) longestArrivalMs = lateArrivalMs
            stepMap[key] = {
              ...existing,
              matchedEntry: toMatch(late, key, existing.nonce, existing.titleNonce, existing.subtitleNonce),
              arrivalMs: lateArrivalMs,
              totalWaitedMs: Math.max(existing.totalWaitedMs, lateArrivalMs),
            }
          }
        }
      }
      const latest = stepMap[key]
      if (latest?.retry && latest.retry.matchedEntry === null) {
        const retrySentAt = retrySentAtBySelector.get(key)
        if (retrySentAt !== undefined) {
          const lateRetry = findMatchingEntry(
            entries,
            key,
            latest.retry.nonce,
            latest.retry.titleNonce,
            latest.retry.subtitleNonce,
            retryBeforeIdsBySelector.get(key),
          )
          if (lateRetry) {
            const lateArrivalMs = Math.max(0, observedAt - retrySentAt)
            if (lateArrivalMs > longestArrivalMs) longestArrivalMs = lateArrivalMs
            stepMap[key] = {
              ...latest,
              retry: {
                ...latest.retry,
                matchedEntry: toMatch(
                  lateRetry,
                  key,
                  latest.retry.nonce,
                  latest.retry.titleNonce,
                  latest.retry.subtitleNonce,
                ),
                arrivalMs: lateArrivalMs,
                totalWaitedMs: Math.max(latest.retry.totalWaitedMs, lateArrivalMs),
              },
            }
          }
        }
      }
    }
  }

  const recordOtherNew = (
    entries: readonly CmuxNotificationEntry[],
    beforeIds: ReadonlySet<string>,
    bucket: Set<string>,
  ) => {
    for (const entry of entries) {
      seenBeforeCatchUp.add(entry.id)
      if (beforeIds.has(entry.id)) continue
      if (isCreatedBySentStep(entry)) continue
      bucket.add(entry.id)
    }
  }

  const applyWindowCheck = (): boolean => {
    const winCheck = checkFocusAndPrompt(baselineWindowKeys)
    if (!winCheck.ok) {
      focused = winCheck.focused
      macOsPromptDetected = winCheck.promptOwner !== null
      if (winCheck.promptOwner) promptOwner = winCheck.promptOwner
      if (winCheck.unexpectedWindow) unexpectedWindow = winCheck.unexpectedWindow
      return false
    }
    return true
  }

  /**
   * Wait a quiet cooldown window (Ghostty rate-limits desktop notifications to 1s in
   * manaflow-ai/ghostty@cb1ef7091 src/Surface.zig:8303-8308; we wait 2000ms = 1s + 1s reserve),
   * polling window/focus state and checking for late arrivals throughout.
   */
  const waitQuietCooldown = async (durationMs: number): Promise<number> => {
    const start = now()
    if (durationMs <= 0) return 0
    for (;;) {
      if (!applyWindowCheck()) break
      const elapsed = now() - start
      if (elapsed >= durationMs) break
      await sleep(Math.min(pollMs, durationMs - elapsed))
      const polled = listNotifications()
      catchLateMatchesForEarlierSteps(polled, now())
    }
    return Math.max(0, now() - start)
  }

  try {
    const baseline = listNotifications()
    baselineCount = baseline.length
    for (const entry of baseline) seenBeforeCatchUp.add(entry.id)
    for (let stepIndex = 0; stepIndex < plan.length; stepIndex += 1) {
      const item = plan[stepIndex]!
      const hasNextStep = stepIndex < plan.length - 1
      if (!applyWindowCheck()) break

      const before = listNotifications()
      catchLateMatchesForEarlierSteps(before, now())
      for (const entry of before) seenBeforeCatchUp.add(entry.id)
      if (before.some((entry) => entryCarriesAnyNonce(entry, item.nonces))) {
        preExistingNonceError = `OSC ${item.selector} nonce was already present in notification.list before sending`
        break
      }
      const beforeIds = new Set(before.map((entry) => entry.id))
      beforeIdsBySelector.set(item.selector, beforeIds)
      const stepOtherNew = new Set<string>()
      otherNewBySelector.set(item.selector, stepOtherNew)
      executedOrder.push(item.selector)
      const sentAt = now()
      sentAtBySelector.set(item.selector, sentAt)
      sentSteps.push({ selector: item.selector, nonces: item.nonces, beforeIds })
      const positionAnswered = await options.sendAndConfirm(item.sequence)
      if (!positionAnswered) {
        stepMap[item.selector] = {
          selector: item.selector,
          sequence: item.sequence,
          nonce: item.nonce,
          ...(item.titleNonce !== undefined && { titleNonce: item.titleNonce }),
          ...(item.subtitleNonce !== undefined && { subtitleNonce: item.subtitleNonce }),
          positionAnswered: false,
          beforeCount: before.length,
          afterCount: before.length,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: Math.max(0, now() - sentAt),
          totalWaitedMs: Math.max(0, now() - sentAt),
          otherNewEntries: 0,
        }
        break
      }

      // Start the pre-next wait clock after cursor-position confirmation so the full wait elapses
      // before the next command can be sent and potentially replace this surface's single entry.
      const confirmedAt = now()
      let after = listNotifications()
      catchLateMatchesForEarlierSteps(after, now())
      recordOtherNew(after, beforeIds, stepOtherNew)
      let matched = findMatchingEntry(after, item.selector, item.nonce, item.titleNonce, item.subtitleNonce, beforeIds)
      let arrivalMs: number | null = matched ? Math.max(0, now() - sentAt) : null
      while (!matched) {
        if (!applyWindowCheck()) break
        const elapsedSinceConfirm = now() - confirmedAt
        const stepWaitBound = Math.max(minWaitMs, 3 * longestArrivalMs)
        if (elapsedSinceConfirm >= stepWaitBound) break
        await sleep(Math.min(pollMs, stepWaitBound - elapsedSinceConfirm))
        after = listNotifications()
        catchLateMatchesForEarlierSteps(after, now())
        recordOtherNew(after, beforeIds, stepOtherNew)
        matched = findMatchingEntry(after, item.selector, item.nonce, item.titleNonce, item.subtitleNonce, beforeIds)
        if (matched) arrivalMs = Math.max(0, now() - sentAt)
      }
      // Also check window state right after an immediate arrival so a new non-cmux banner is never missed.
      if (focused && !macOsPromptDetected && unexpectedWindow === undefined) {
        applyWindowCheck()
      }
      if (arrivalMs !== null && arrivalMs > longestArrivalMs) {
        longestArrivalMs = arrivalMs
      }
      const waitedMs = Math.max(0, now() - confirmedAt)
      stepMap[item.selector] = {
        selector: item.selector,
        sequence: item.sequence,
        nonce: item.nonce,
        ...(item.titleNonce !== undefined && { titleNonce: item.titleNonce }),
        ...(item.subtitleNonce !== undefined && { subtitleNonce: item.subtitleNonce }),
        positionAnswered: true,
        beforeCount: before.length,
        afterCount: after.length,
        matchedEntry: matched ? toMatch(matched, item.selector, item.nonce, item.titleNonce, item.subtitleNonce) : null,
        arrivalMs,
        waitedMs,
        totalWaitedMs: waitedMs,
        otherNewEntries: stepOtherNew.size,
      }
      if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break

      // If try 1 arrived, wait the quiet cooldown before sending the next command so Ghostty's 1s
      // desktop notification rate limit cannot drop the next notification.
      if (matched !== undefined) {
        if (hasNextStep) {
          const postArrivalCooldownMs = await waitQuietCooldown(cooldownMs)
          stepMap[item.selector] = { ...stepMap[item.selector]!, postArrivalCooldownMs }
          if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break
        }
        continue
      }

      // If a retryable step (9, 99, 99-doc-3part, 99-doc-simple) brought nothing on try 1, wait the
      // same quiet cooldown and send ONCE more with a fresh made-up text (and fresh id for 99 forms).
      if (CMUX_NOTIFICATION_RETRY_STEPS.has(item.selector)) {
        const cooldownWaitedMs = await waitQuietCooldown(cooldownMs)
        if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break
        // If try 1 arrived late during the quiet cooldown, do not send a second try.
        if (stepMap[item.selector]!.matchedEntry !== null) {
          if (hasNextStep) {
            const postArrivalCooldownMs = await waitQuietCooldown(cooldownMs)
            stepMap[item.selector] = { ...stepMap[item.selector]!, postArrivalCooldownMs }
            if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break
          }
          continue
        }

        const retryItem = makeStepPayload(item.selector)
        const retryBefore = listNotifications()
        catchLateMatchesForEarlierSteps(retryBefore, now())
        for (const entry of retryBefore) seenBeforeCatchUp.add(entry.id)
        if (stepMap[item.selector]!.matchedEntry !== null) {
          if (hasNextStep) {
            const postArrivalCooldownMs = await waitQuietCooldown(cooldownMs)
            stepMap[item.selector] = { ...stepMap[item.selector]!, postArrivalCooldownMs }
            if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break
          }
          continue
        }
        if (retryBefore.some((entry) => entryCarriesAnyNonce(entry, retryItem.nonces))) {
          preExistingNonceError = `OSC ${item.selector} retry nonce was already present in notification.list before sending`
          break
        }
        const retryBeforeIds = new Set(retryBefore.map((entry) => entry.id))
        retryBeforeIdsBySelector.set(item.selector, retryBeforeIds)
        const retryOtherNew = new Set<string>()
        retryOtherNewBySelector.set(item.selector, retryOtherNew)
        const retrySentAt = now()
        retrySentAtBySelector.set(item.selector, retrySentAt)
        sentSteps.push({ selector: item.selector, nonces: retryItem.nonces, beforeIds: retryBeforeIds })

        const retryPositionAnswered = await options.sendAndConfirm(retryItem.sequence)
        if (!retryPositionAnswered) {
          stepMap[item.selector] = {
            ...stepMap[item.selector]!,
            retry: {
              sequence: retryItem.sequence,
              nonce: retryItem.nonce,
              ...(retryItem.titleNonce !== undefined && { titleNonce: retryItem.titleNonce }),
              ...(retryItem.subtitleNonce !== undefined && { subtitleNonce: retryItem.subtitleNonce }),
              cooldownWaitedMs,
              positionAnswered: false,
              beforeCount: retryBefore.length,
              afterCount: retryBefore.length,
              matchedEntry: null,
              arrivalMs: null,
              waitedMs: Math.max(0, now() - retrySentAt),
              totalWaitedMs: Math.max(0, now() - retrySentAt),
              otherNewEntries: 0,
            },
          }
          break
        }

        const retryConfirmedAt = now()
        let retryAfter = listNotifications()
        catchLateMatchesForEarlierSteps(retryAfter, now())
        recordOtherNew(retryAfter, retryBeforeIds, retryOtherNew)
        let retryMatched = findMatchingEntry(
          retryAfter,
          item.selector,
          retryItem.nonce,
          retryItem.titleNonce,
          retryItem.subtitleNonce,
          retryBeforeIds,
        )
        let retryArrivalMs: number | null = retryMatched ? Math.max(0, now() - retrySentAt) : null
        while (!retryMatched) {
          if (!applyWindowCheck()) break
          const elapsedSinceConfirm = now() - retryConfirmedAt
          const stepWaitBound = Math.max(minWaitMs, 3 * longestArrivalMs)
          if (elapsedSinceConfirm >= stepWaitBound) break
          await sleep(Math.min(pollMs, stepWaitBound - elapsedSinceConfirm))
          retryAfter = listNotifications()
          catchLateMatchesForEarlierSteps(retryAfter, now())
          recordOtherNew(retryAfter, retryBeforeIds, retryOtherNew)
          retryMatched = findMatchingEntry(
            retryAfter,
            item.selector,
            retryItem.nonce,
            retryItem.titleNonce,
            retryItem.subtitleNonce,
            retryBeforeIds,
          )
          if (retryMatched) retryArrivalMs = Math.max(0, now() - retrySentAt)
        }
        if (focused && !macOsPromptDetected && unexpectedWindow === undefined) {
          applyWindowCheck()
        }
        if (retryArrivalMs !== null && retryArrivalMs > longestArrivalMs) {
          longestArrivalMs = retryArrivalMs
        }
        const retryWaitedMs = Math.max(0, now() - retryConfirmedAt)
        stepMap[item.selector] = {
          ...stepMap[item.selector]!,
          retry: {
            sequence: retryItem.sequence,
            nonce: retryItem.nonce,
            ...(retryItem.titleNonce !== undefined && { titleNonce: retryItem.titleNonce }),
            ...(retryItem.subtitleNonce !== undefined && { subtitleNonce: retryItem.subtitleNonce }),
            cooldownWaitedMs,
            positionAnswered: true,
            beforeCount: retryBefore.length,
            afterCount: retryAfter.length,
            matchedEntry: retryMatched
              ? toMatch(retryMatched, item.selector, retryItem.nonce, retryItem.titleNonce, retryItem.subtitleNonce)
              : null,
            arrivalMs: retryArrivalMs,
            waitedMs: retryWaitedMs,
            totalWaitedMs: retryWaitedMs,
            otherNewEntries: retryOtherNew.size,
          },
        }
        if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break

        if (retryMatched !== undefined && hasNextStep) {
          const postArrivalCooldownMs = await waitQuietCooldown(cooldownMs)
          stepMap[item.selector] = { ...stepMap[item.selector]!, postArrivalCooldownMs }
          if (!focused || macOsPromptDetected || unexpectedWindow !== undefined) break
        }
      }
    }

    const requiredWaitMs = Math.max(minWaitMs, 3 * longestArrivalMs)

    // Ensure any earlier silent step (try 1 or retry) also has at least `max(2000, 3 * longestArrivalMs)`
    // total elapsed time since it was sent, then re-read notification.list once to catch any late arrival.
    if (
      focused &&
      !macOsPromptDetected &&
      unexpectedWindow === undefined &&
      executedOrder.length === CMUX_NOTIFICATION_ORDER.length
    ) {
      for (;;) {
        let maxRemaining = 0
        for (const key of CMUX_NOTIFICATION_ORDER) {
          const step = stepMap[key]
          const sentAt = sentAtBySelector.get(key)
          if (step && step.matchedEntry === null && sentAt !== undefined) {
            const rem = requiredWaitMs - (now() - sentAt)
            if (rem > maxRemaining) maxRemaining = rem
          }
          const retrySentAt = retrySentAtBySelector.get(key)
          if (step?.retry && step.retry.matchedEntry === null && retrySentAt !== undefined) {
            const rem = requiredWaitMs - (now() - retrySentAt)
            if (rem > maxRemaining) maxRemaining = rem
          }
        }
        if (maxRemaining <= 0) break
        if (!applyWindowCheck()) break
        await sleep(Math.min(pollMs, maxRemaining))
      }
      if (focused && !macOsPromptDetected && unexpectedWindow === undefined) {
        const finalList = listNotifications()
        const finalAt = now()
        catchLateMatchesForEarlierSteps(finalList, finalAt)
        const lateOtherNew = finalList.filter(
          (entry) => !seenBeforeCatchUp.has(entry.id) && !isCreatedBySentStep(entry),
        )
        for (const key of CMUX_NOTIFICATION_ORDER) {
          const step = stepMap[key]
          const sentAt = sentAtBySelector.get(key)
          if (!step || sentAt === undefined) continue
          const totalWaitedMs = Math.max(step.waitedMs, finalAt - sentAt)
          const stepOther = otherNewBySelector.get(key) ?? new Set<string>()
          if (step.matchedEntry === null) {
            for (const entry of lateOtherNew) {
              stepOther.add(entry.id)
            }
          }
          let nextRetry = step.retry
          const retrySentAt = retrySentAtBySelector.get(key)
          if (nextRetry && retrySentAt !== undefined) {
            const retryTotalWaitedMs = Math.max(nextRetry.waitedMs, finalAt - retrySentAt)
            const retryOther = retryOtherNewBySelector.get(key) ?? new Set<string>()
            if (nextRetry.matchedEntry === null) {
              for (const entry of lateOtherNew) {
                retryOther.add(entry.id)
              }
            }
            nextRetry = {
              ...nextRetry,
              afterCount: finalList.length,
              totalWaitedMs: retryTotalWaitedMs,
              otherNewEntries: retryOther.size,
            }
          }
          stepMap[key] = {
            ...step,
            afterCount: finalList.length,
            totalWaitedMs,
            otherNewEntries: stepOther.size,
            ...(nextRetry !== undefined && { retry: nextRetry }),
          }
        }
      }
    }
  } catch (error) {
    runtimeError = error instanceof Error ? error.message : String(error)
  } finally {
    // Clear ONLY entries carrying the text of a step that was really sent AND whose id was not in the list before that step.
    if (sentSteps.length > 0) {
      try {
        const current = listNotifications()
        for (const entry of current) {
          if (!isCreatedBySentStep(entry)) continue
          try {
            dismissNotification(entry.id)
            dismissedIds.push(entry.id)
          } catch (error) {
            cleanupErrors.push(`dismiss ${entry.id}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      } catch (error) {
        cleanupErrors.push(`list cleanup: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const cleanupSuffix = cleanupErrors.length > 0 ? `; cleanup errors: ${cleanupErrors.join("; ")}` : ""
  const withCleanup = { dismissedIds, cleanupErrors }

  if (runtimeError !== undefined) {
    return {
      unavailable: `${runtimeError}${cleanupSuffix}`,
      macOsPromptDetected,
      focused,
      ...(unexpectedWindow !== undefined && { unexpectedWindow }),
      ...withCleanup,
    }
  }

  const afterGuard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
  if (preExistingNonceError !== undefined) {
    return {
      unavailable: `${preExistingNonceError}${cleanupSuffix}`,
      macOsPromptDetected,
      focused,
      ...withCleanup,
    }
  }
  const missingStep = CMUX_NOTIFICATION_ORDER.find((key) => stepMap[key] === undefined)
  if (unexpectedWindow !== undefined) {
    return {
      unavailable: `new non-cmux window appeared (${unexpectedWindow.owner}, ${unexpectedWindow.width}x${unexpectedWindow.height}, #${unexpectedWindow.windowNumber}); stopped without pressing anything${cleanupSuffix}`,
      macOsPromptDetected,
      focused,
      unexpectedWindow,
      ...withCleanup,
    }
  }
  if (missingStep !== undefined) {
    return {
      unavailable: `${
        macOsPromptDetected
          ? `macOS raised a notification prompt (${promptOwner ?? "UserNotificationCenter"}) before OSC ${missingStep}; stopped without pressing anything`
          : !focused
            ? `cmux lost focus before OSC ${missingStep}`
            : `notification check stopped before OSC ${missingStep}`
      }${cleanupSuffix}`,
      macOsPromptDetected,
      focused,
      ...withCleanup,
    }
  }

  const requiredWaitMs = Math.max(minWaitMs, 3 * longestArrivalMs)
  return {
    channel: "terminal-only",
    surface: options.surface,
    configGuard: afterGuard.status === "unchanged" ? "unchanged" : "changed",
    focused,
    macOsPromptDetected,
    ...(promptOwner !== undefined && { promptOwner }),
    ...(unexpectedWindow !== undefined && { unexpectedWindow }),
    order: executedOrder,
    minWaitMs,
    cooldownMs,
    longestArrivalMs,
    requiredWaitMs,
    baselineCount,
    steps: {
      "7999": stepMap["7999"]!,
      "99": stepMap["99"]!,
      "99-title-body": stepMap["99-title-body"]!,
      "99-doc-3part": stepMap["99-doc-3part"]!,
      "99-doc-simple": stepMap["99-doc-simple"]!,
      "777": stepMap["777"]!,
      "9": stepMap["9"]!,
    },
    dismissedIds,
    cleanupErrors,
  }
}
