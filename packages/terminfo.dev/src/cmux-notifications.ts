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
  CMUX_NOTIFICATION_MIN_WAIT_MS,
  CMUX_NOTIFICATION_ORDER,
  type CmuxNotificationMatch,
  type CmuxNotificationReading,
  type CmuxNotificationStepReading,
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

export interface MacOsWindowCheck {
  readonly frontmostPid: number | null
  readonly promptOwner: string | null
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
  } catch (cause) {
    throw new Error(`cmux list-notifications --json returned non-JSON output: ${trimmed.slice(0, 200)}`, { cause })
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
      throw new Error(`cmux list-notifications entry ${item.id} lacks string title/subtitle/body`)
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

/** Read-only macOS check for frontmost app PID and any on-screen `UserNotificationCenter` window. Never clicks. */
export function readMacOsNotificationWindowState(): MacOsWindowCheck {
  if (process.platform !== "darwin") return { frontmostPid: null, promptOwner: null }
  const script = [
    "ObjC.import('AppKit');",
    "ObjC.import('CoreGraphics');",
    "var front = $.NSWorkspace.sharedWorkspace.frontmostApplication;",
    "var frontPid = front ? Number(front.processIdentifier) : null;",
    "var raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);",
    "var wins = [];",
    "if (raw) {",
    "  var count = Number($.CFArrayGetCount(raw));",
    "  for (var i = 0; i < count; i++) {",
    "    var dict = ObjC.castRefToObject($.CFArrayGetValueAtIndex(raw, i));",
    "    var owner = dict.objectForKey('kCGWindowOwnerName');",
    "    wins.push({ owner: owner ? ObjC.unwrap(owner) : '' });",
    "  }",
    "}",
    "JSON.stringify({ frontmostPid: frontPid, windows: wins });",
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
  const parsed = JSON.parse(textOf(result.stdout).trim()) as {
    frontmostPid?: unknown
    windows?: Array<{ owner?: unknown }>
  }
  return {
    frontmostPid: typeof parsed.frontmostPid === "number" ? parsed.frontmostPid : null,
    promptOwner: detectMacOsNotificationPrompt(parsed.windows ?? []),
  }
}

function toMatch(entry: CmuxNotificationEntry): CmuxNotificationMatch {
  return {
    id: entry.id,
    title: entry.title,
    subtitle: entry.subtitle,
    body: entry.body,
    surfaceId: entry.surfaceId,
    isRead: entry.isRead,
  }
}

function findMatchingEntry(
  entries: readonly CmuxNotificationEntry[],
  selector: "7999" | "99" | "777" | "9",
  nonce: string,
  titleNonce?: string,
  excludeIds?: ReadonlySet<string>,
): CmuxNotificationEntry | undefined {
  return entries.find((entry) => {
    if (excludeIds?.has(entry.id)) return false
    if (selector === "777") {
      const titleNeedle = titleNonce ?? nonce
      return entry.title.includes(titleNeedle) && entry.body.includes(nonce)
    }
    return entry.title.includes(nonce) || entry.subtitle.includes(nonce) || entry.body.includes(nonce)
  })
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
      throw new Error(
        `cmux ${args[0] ?? "cli"} failed (${result.error?.message ?? result.signal ?? `exit ${String(result.status)}`}): ${textOf(result.stderr).trim()}`,
      )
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

  const checkFocusAndPrompt = (): { ok: true } | { ok: false; promptOwner: string | null; focused: boolean } => {
    const win = checkWindow()
    if (win.promptOwner !== null) return { ok: false, promptOwner: win.promptOwner, focused: false }
    if (win.frontmostPid !== options.appPid) {
      return { ok: false, promptOwner: null, focused: false }
    }
    return { ok: true }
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

  const nonce7999 = `terminfo-cmux-7999-${randomId()}`
  const id99 = `ti99-${randomId().slice(0, 12)}`
  const nonce99 = `terminfo-cmux-99-${randomId()}`
  const nonce777Title = `terminfo-cmux-777t-${randomId()}`
  const nonce777Body = `terminfo-cmux-777b-${randomId()}`
  const nonce9 = `terminfo-cmux-9-${randomId()}`
  const ownNonces = [nonce7999, nonce99, nonce777Title, nonce777Body, nonce9]

  const plan: ReadonlyArray<{
    readonly selector: "7999" | "99" | "777" | "9"
    readonly sequence: string
    readonly nonce: string
    readonly titleNonce?: string
  }> = [
    { selector: "7999", sequence: `\x1b]7999;${nonce7999}\x07`, nonce: nonce7999 },
    // Full Kitty OSC 99 notification per Kitty docs (i=, d=1, p=title), not only p=?.
    { selector: "99", sequence: `\x1b]99;i=${id99}:d=1:p=title;${nonce99}\x1b\\`, nonce: nonce99 },
    {
      selector: "777",
      sequence: `\x1b]777;notify;${nonce777Title};${nonce777Body}\x07`,
      nonce: nonce777Body,
      titleNonce: nonce777Title,
    },
    { selector: "9", sequence: `\x1b]9;${nonce9}\x07`, nonce: nonce9 },
  ]

  const baseline = listNotifications()
  let longestArrivalMs = 0
  let focused = true
  let macOsPromptDetected = false
  let promptOwner: string | undefined
  const executedOrder: Array<"7999" | "99" | "777" | "9"> = []
  const sentAtBySelector = new Map<"7999" | "99" | "777" | "9", number>()
  const beforeIdsBySelector = new Map<"7999" | "99" | "777" | "9", ReadonlySet<string>>()
  const stepMap: Partial<Record<"7999" | "99" | "777" | "9", CmuxNotificationStepReading>> = {}
  const dismissedIds: string[] = []
  const cleanupErrors: string[] = []
  let preExistingNonceError: string | undefined

  try {
    for (const item of plan) {
      const pre = checkFocusAndPrompt()
      if (!pre.ok) {
        focused = pre.focused
        macOsPromptDetected = pre.promptOwner !== null
        if (pre.promptOwner) promptOwner = pre.promptOwner
        break
      }

      const before = listNotifications()
      if (findMatchingEntry(before, item.selector, item.nonce, item.titleNonce) !== undefined) {
        preExistingNonceError = `OSC ${item.selector} nonce was already present in notification.list before sending`
        break
      }
      const beforeIds = new Set(before.map((entry) => entry.id))
      beforeIdsBySelector.set(item.selector, beforeIds)
      executedOrder.push(item.selector)
      const sentAt = now()
      sentAtBySelector.set(item.selector, sentAt)
      const positionAnswered = await options.sendAndConfirm(item.sequence)
      if (!positionAnswered) {
        stepMap[item.selector] = {
          selector: item.selector,
          sequence: item.sequence,
          nonce: item.nonce,
          ...(item.titleNonce !== undefined && { titleNonce: item.titleNonce }),
          positionAnswered: false,
          beforeCount: before.length,
          afterCount: before.length,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: Math.max(0, now() - sentAt),
          totalWaitedMs: Math.max(0, now() - sentAt),
        }
        break
      }

      let after = listNotifications()
      let matched = findMatchingEntry(after, item.selector, item.nonce, item.titleNonce, beforeIds)
      let arrivalMs: number | null = matched ? Math.max(0, now() - sentAt) : null
      while (!matched) {
        const winCheck = checkFocusAndPrompt()
        if (!winCheck.ok) {
          focused = winCheck.focused
          macOsPromptDetected = winCheck.promptOwner !== null
          if (winCheck.promptOwner) promptOwner = winCheck.promptOwner
          break
        }
        const elapsed = now() - sentAt
        const stepWaitBound = Math.max(minWaitMs, 3 * longestArrivalMs)
        if (elapsed >= stepWaitBound) break
        await sleep(Math.min(pollMs, stepWaitBound - elapsed))
        after = listNotifications()
        matched = findMatchingEntry(after, item.selector, item.nonce, item.titleNonce, beforeIds)
        if (matched) arrivalMs = Math.max(0, now() - sentAt)
      }
      if (arrivalMs !== null && arrivalMs > longestArrivalMs) {
        longestArrivalMs = arrivalMs
      }
      const waitedMs = Math.max(0, now() - sentAt)
      stepMap[item.selector] = {
        selector: item.selector,
        sequence: item.sequence,
        nonce: item.nonce,
        ...(item.titleNonce !== undefined && { titleNonce: item.titleNonce }),
        positionAnswered: true,
        beforeCount: before.length,
        afterCount: after.length,
        matchedEntry: matched ? toMatch(matched) : null,
        arrivalMs,
        waitedMs,
        totalWaitedMs: waitedMs,
      }
      if (!focused || macOsPromptDetected) break
    }

    const requiredWaitMs = Math.max(minWaitMs, 3 * longestArrivalMs)

    // Ensure any earlier silent step (7999 or 99) also has at least `max(2000, 3 * longestArrivalMs)`
    // elapsed since it was sent, then re-read notification.list once to catch any late arrival.
    if (focused && !macOsPromptDetected && executedOrder.length === CMUX_NOTIFICATION_ORDER.length) {
      for (;;) {
        let maxRemaining = 0
        for (const key of CMUX_NOTIFICATION_ORDER) {
          const step = stepMap[key]
          const sentAt = sentAtBySelector.get(key)
          if (step && step.matchedEntry === null && sentAt !== undefined) {
            const rem = requiredWaitMs - (now() - sentAt)
            if (rem > maxRemaining) maxRemaining = rem
          }
        }
        if (maxRemaining <= 0) break
        const winCheck = checkFocusAndPrompt()
        if (!winCheck.ok) {
          focused = winCheck.focused
          macOsPromptDetected = winCheck.promptOwner !== null
          if (winCheck.promptOwner) promptOwner = winCheck.promptOwner
          break
        }
        await sleep(Math.min(pollMs, maxRemaining))
      }
      if (focused && !macOsPromptDetected) {
        const finalList = listNotifications()
        const finalAt = now()
        for (const key of CMUX_NOTIFICATION_ORDER) {
          const step = stepMap[key]
          const sentAt = sentAtBySelector.get(key)
          if (!step || sentAt === undefined) continue
          const totalWaitedMs = Math.max(step.waitedMs, finalAt - sentAt)
          const lateMatch =
            step.matchedEntry === null
              ? findMatchingEntry(finalList, key, step.nonce, step.titleNonce, beforeIdsBySelector.get(key))
              : undefined
          stepMap[key] = {
            ...step,
            afterCount: finalList.length,
            totalWaitedMs,
            ...(lateMatch && {
              matchedEntry: toMatch(lateMatch),
              arrivalMs: Math.max(0, finalAt - sentAt),
            }),
          }
        }
      }
    }
  } finally {
    // Clear ONLY entries carrying this run's own nonces; never touch pre-existing notifications.
    try {
      const current = listNotifications()
      for (const entry of current) {
        if (!entryCarriesAnyNonce(entry, ownNonces)) continue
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

  const afterGuard = cmuxConfigGuard({ atLaunch: options.configAtLaunch, afterRun: options.observeConfig() })
  if (preExistingNonceError !== undefined) {
    return {
      unavailable: preExistingNonceError,
      macOsPromptDetected,
      focused,
    }
  }
  const missingStep = CMUX_NOTIFICATION_ORDER.find((key) => stepMap[key] === undefined)
  if (missingStep !== undefined) {
    return {
      unavailable: macOsPromptDetected
        ? `macOS raised a notification prompt (${promptOwner ?? "UserNotificationCenter"}) before OSC ${missingStep}; stopped without pressing anything`
        : !focused
          ? `cmux lost focus before OSC ${missingStep}`
          : `notification check stopped before OSC ${missingStep}`,
      macOsPromptDetected,
      focused,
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
    order: executedOrder,
    minWaitMs,
    longestArrivalMs,
    requiredWaitMs,
    baselineCount: baseline.length,
    steps: {
      "7999": stepMap["7999"]!,
      "99": stepMap["99"]!,
      "777": stepMap["777"]!,
      "9": stepMap["9"]!,
    },
    dismissedIds,
    cleanupErrors,
  }
}
