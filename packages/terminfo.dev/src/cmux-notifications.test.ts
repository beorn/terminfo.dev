/**
 * @failure cmux notification probing breaks its command order (7999 -> 99 -> 777 -> 9), uses p=? instead of
 *   full Kitty OSC 99, calls cmux's socket notification-creation command, leaks foreign notification data or
 *   list stdout/stderr/entry-ids into records or errors, dismisses entries not created by a sent step, hides
 *   cleanup errors on early return, accepts partial field matches as exact, waits less than
 *   max(2000ms, 3 * longestArrivalMs), or ignores macOS prompts/focus loss (#34529 Piece 38/38b/38c).
 * @level l1
 * @consumer the hosted macOS collector (`serve.ts`), for cmux only.
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import type { CmuxNotificationStepKey } from "@terminfo/probe-defs"
import type { CmuxConfigObservation } from "./cmux-owned-history.ts"
import {
  detectMacOsNotificationPrompt,
  findUnexpectedNewWindow,
  lookAtCmuxNotifications,
  parseCmuxNotificationList,
  parseMacOsNotificationWindowState,
  type MacOsVisibleWindow,
  type MacOsWindowCheck,
} from "./cmux-notifications.ts"

const BASELINE_WINDOWS: readonly MacOsVisibleWindow[] = [
  { owner: "Window Server", ownerPid: 100, windowNumber: 1, width: 1440, height: 900 },
  { owner: "cmux", ownerPid: 4242, windowNumber: 42, width: 1000, height: 700 },
]

const UNCHANGED_CONFIG: CmuxConfigObservation = {
  read: "present",
  sha256: "a".repeat(64),
}

const CHANGED_CONFIG: CmuxConfigObservation = {
  read: "present",
  sha256: "b".repeat(64),
}

interface RawEntry {
  id: string
  workspace_id: string
  surface_id: string
  is_read: boolean
  title: string
  subtitle: string
  body: string
  created_at: string
}

interface FakeCmuxOptions {
  readonly deliver?: ReadonlySet<CmuxNotificationStepKey>
  /** Deliver only on the 2nd attempt (retry) for the named steps, dropping attempt 1. */
  readonly deliverOnlyOnRetry?: ReadonlySet<CmuxNotificationStepKey>
  /** Simulate Ghostty's 1s notification rate limit (src/Surface.zig:8303-8308): drop arrivals < N ms after last delivery. */
  readonly rateLimitMs?: number
  readonly arrivalDelayMs?: Partial<Record<CmuxNotificationStepKey, number>>
  readonly listShape?: "array" | "wrapped"
  readonly initialEntries?: readonly RawEntry[]
  readonly windowCheck?: (stepCalls: number, sentCount: number) => MacOsWindowCheck
  readonly configAfter?: CmuxConfigObservation
  readonly failConfirmOn?: CmuxNotificationStepKey
  readonly preInjectNonceFor?: CmuxNotificationStepKey
  readonly otherNewEntryOn?: {
    readonly selector: CmuxNotificationStepKey
    readonly title: string
    readonly body: string
  }
  readonly wrapDelivered?: Partial<
    Record<CmuxNotificationStepKey, { titlePrefix?: string; subtitlePrefix?: string; bodyPrefix?: string }>
  >
  readonly failDismiss?: { readonly stderr: string }
  readonly failListWithStderr?: string
  /** Simulate cmux's real TerminalNotificationStore behavior: one entry per surface (new replaces old). */
  readonly replacePerSurface?: boolean
  /** Simulate cursor-position confirmation latency inside sendAndConfirm. */
  readonly confirmDelayMs?: number
  /** Deliver documented simple form in body instead of title. */
  readonly docSimpleInBody?: boolean
}

function createFakeCmux(options: FakeCmuxOptions = {}) {
  const deliver = options.deliver ?? new Set<CmuxNotificationStepKey>(["777", "9"])
  const deliverOnlyOnRetry = options.deliverOnlyOnRetry ?? new Set<CmuxNotificationStepKey>()
  const arrivalDelayMs = options.arrivalDelayMs ?? {}
  let clockMs = 10_000
  let nextId = 1
  let nextUuid = 1
  let windowChecks = 0
  let lastDeliveredAt: number | null = null
  const attemptCounts = new Map<CmuxNotificationStepKey, number>()

  const stored: RawEntry[] = (options.initialEntries ?? []).map((entry) => ({ ...entry }))
  const pending: Array<{ readonly deliverAt: number; readonly entry: RawEntry }> = []
  const cliCalls: Array<readonly string[]> = []
  const sentSequences: string[] = []
  const sentTimesMs: number[] = []
  const dismissedIds: string[] = []

  const flushDelivered = () => {
    // Deliver in chronological order so later deliveries replace earlier ones when replacePerSurface is set.
    pending.sort((a, b) => a.deliverAt - b.deliverAt)
    while (pending.length > 0 && pending[0]!.deliverAt <= clockMs) {
      const next = pending.shift()!
      if (options.replacePerSurface) {
        for (let idx = stored.length - 1; idx >= 0; idx -= 1) {
          if (stored[idx]!.surface_id === next.entry.surface_id) stored.splice(idx, 1)
        }
      }
      stored.push(next.entry)
    }
  }

  const randomId = () => `rand-${String(nextUuid++).padStart(4, "0")}`

  const sendAndConfirm = async (sequence: string): Promise<boolean> => {
    sentSequences.push(sequence)
    sentTimesMs.push(clockMs)
    if (options.confirmDelayMs) clockMs += options.confirmDelayMs
    let selector: CmuxNotificationStepKey
    let title = ""
    let subtitle = ""
    let body = ""
    if (sequence.startsWith("\x1b]7999;")) {
      selector = "7999"
      body = sequence.slice("\x1b]7999;".length, -1)
    } else if (sequence.startsWith("\x1b]99;")) {
      const titleBody = /^\x1b\]99;i=([^:;]+):d=0:p=title;(.+?)\x1b\\\x1b\]99;i=\1:p=body;(.+?)\x1b\\$/.exec(sequence)
      const doc3 =
        /^\x1b\]99;i=([^:;]+);e=1;d=0;p=title:(.+?)\x1b\\\x1b\]99;i=\1;e=1;d=0;p=subtitle:(.+?)\x1b\\\x1b\]99;i=\1;e=1;d=1;p=body:(.+?)\x1b\\$/.exec(
          sequence,
        )
      const docSimple = /^\x1b\]99;i=[^:;]+;e=1;d=0:(.+?)\x1b\\$/.exec(sequence)
      if (titleBody) {
        selector = "99-title-body"
        title = titleBody[2]!
        body = titleBody[3]!
      } else if (doc3) {
        selector = "99-doc-3part"
        title = doc3[2]!
        subtitle = doc3[3]!
        body = doc3[4]!
      } else if (docSimple) {
        selector = "99-doc-simple"
        if (options.docSimpleInBody) body = docSimple[1]!
        else title = docSimple[1]!
      } else {
        selector = "99"
        const semi = sequence.indexOf(";", "\x1b]99;".length)
        title = sequence.slice(semi + 1, -2)
      }
    } else if (sequence.startsWith("\x1b]777;notify;")) {
      selector = "777"
      const payload = sequence.slice("\x1b]777;notify;".length, -1)
      const sep = payload.indexOf(";")
      title = payload.slice(0, sep)
      body = payload.slice(sep + 1)
    } else if (sequence.startsWith("\x1b]9;")) {
      selector = "9"
      body = sequence.slice("\x1b]9;".length, -1)
    } else {
      throw new Error(`Unexpected OSC sequence: ${JSON.stringify(sequence)}`)
    }

    const attempt = (attemptCounts.get(selector) ?? 0) + 1
    attemptCounts.set(selector, attempt)

    if (options.failConfirmOn === selector) return false
    if (options.otherNewEntryOn?.selector === selector && attempt === 1) {
      pending.push({
        deliverAt: clockMs + 30,
        entry: {
          id: `other-${nextId++}`,
          workspace_id: "ws-1",
          surface_id: "surface-1",
          is_read: false,
          title: options.otherNewEntryOn.title,
          subtitle: "",
          body: options.otherNewEntryOn.body,
          created_at: "2026-12-31T14:40:00Z",
        },
      })
    }
    const shouldDeliver = deliver.has(selector) || (deliverOnlyOnRetry.has(selector) && attempt === 2)
    if (shouldDeliver) {
      const rateLimited =
        options.rateLimitMs !== undefined && lastDeliveredAt !== null && clockMs - lastDeliveredAt < options.rateLimitMs
      if (!rateLimited) {
        const wrap = options.wrapDelivered?.[selector]
        const delay = arrivalDelayMs[selector] ?? 50
        lastDeliveredAt = clockMs + delay
        pending.push({
          deliverAt: clockMs + delay,
          entry: {
            id: `notif-${nextId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: `${wrap?.titlePrefix ?? ""}${title}`,
            subtitle: `${wrap?.subtitlePrefix ?? ""}${subtitle}`,
            body: `${wrap?.bodyPrefix ?? ""}${body}`,
            created_at: "2026-12-31T14:40:00Z",
          },
        })
      }
    }
    return true
  }

  let preInjected = false
  const spawn = (args: readonly string[]) => {
    cliCalls.push([...args])
    flushDelivered()
    if (options.preInjectNonceFor && !preInjected && args[0] === "list-notifications" && sentSequences.length === 0) {
      // Inject an entry matching the upcoming random nonce before it is sent (rand-0001..rand-0015).
      const preMap: Record<CmuxNotificationStepKey, string> = {
        "7999": "terminfo-cmux-7999-rand-0001",
        "99": "terminfo-cmux-99-rand-0003",
        "99-title-body": "terminfo-cmux-99tbb-rand-0006",
        "99-doc-3part": "terminfo-cmux-99d3b-rand-0010",
        "99-doc-simple": "terminfo-cmux-99ds-rand-0012",
        "777": "terminfo-cmux-777b-rand-0014",
        "9": "terminfo-cmux-9-rand-0015",
      }
      const titleMap: Record<CmuxNotificationStepKey, string> = {
        "7999": "",
        "99": "",
        "99-title-body": "terminfo-cmux-99tbt-rand-0005",
        "99-doc-3part": "terminfo-cmux-99d3t-rand-0008",
        "99-doc-simple": "",
        "777": "terminfo-cmux-777t-rand-0013",
        "9": "",
      }
      stored.push({
        id: "pre-injected",
        workspace_id: "ws-1",
        surface_id: "surface-1",
        is_read: false,
        title: titleMap[options.preInjectNonceFor],
        subtitle: "",
        body: preMap[options.preInjectNonceFor],
        created_at: "2026-12-31T14:39:00Z",
      })
      preInjected = true
    }
    if (args[0] === "list-notifications" && args[1] === "--json") {
      if (options.failListWithStderr !== undefined) {
        return { status: 1, stdout: "", stderr: options.failListWithStderr }
      }
      const payload = options.listShape === "wrapped" ? { notifications: stored } : stored
      return { status: 0, stdout: JSON.stringify(payload), stderr: "" }
    }
    if (args[0] === "dismiss-notification" && args[1] === "--id" && args[2]) {
      if (options.failDismiss !== undefined) {
        return { status: 1, stdout: "", stderr: options.failDismiss.stderr }
      }
      const targetId = args[2]
      dismissedIds.push(targetId)
      const idx = stored.findIndex((entry) => entry.id === targetId)
      if (idx >= 0) stored.splice(idx, 1)
      return { status: 0, stdout: "OK", stderr: "" }
    }
    return { status: 1, stdout: "", stderr: `unexpected cli command: ${args.join(" ")}` }
  }

  let configReads = 0
  const observeConfig = () => {
    configReads += 1
    return configReads === 1 ? UNCHANGED_CONFIG : (options.configAfter ?? UNCHANGED_CONFIG)
  }

  const run = () =>
    lookAtCmuxNotifications({
      executable: "/Applications/cmux.app/Contents/Resources/bin/cmux",
      surface: "surface-1",
      appPid: 4242,
      configAtLaunch: UNCHANGED_CONFIG,
      observeConfig,
      sendAndConfirm,
      spawn,
      checkWindow: () => {
        windowChecks += 1
        return options.windowCheck
          ? options.windowCheck(windowChecks, sentSequences.length)
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS }
      },
      now: () => clockMs,
      sleep: async (ms) => {
        clockMs += ms
      },
      randomId,
      pollMs: 50,
    })

  return { run, cliCalls, sentSequences, sentTimesMs, dismissedIds, remainingEntries: () => [...stored] }
}

describe("parseCmuxNotificationList & detectMacOsNotificationPrompt", () => {
  test("parses both v1 array and v2 { notifications } JSON and rejects malformed output without leaking output or entry ids", () => {
    const raw = {
      id: "uuid-1",
      workspace_id: "ws-1",
      surface_id: "surf-1",
      is_read: false,
      title: "synth-t1",
      subtitle: "",
      body: "synth-b1",
      created_at: "2026-12-31T00:00:00Z",
    }
    expect(parseCmuxNotificationList(JSON.stringify([raw]))).toHaveLength(1)
    expect(parseCmuxNotificationList(JSON.stringify({ notifications: [raw] }))[0]?.id).toBe("uuid-1")
    expect(parseCmuxNotificationList("No notifications")).toEqual([])

    // Non-JSON output must carry only length, never raw list text (and no cause leaking the input snippet)
    const nonJsonPayload = "{not-json-foreign-sentinel-98765"
    let caughtNonJson: unknown
    try {
      parseCmuxNotificationList(nonJsonPayload)
    } catch (error) {
      caughtNonJson = error
    }
    expect(caughtNonJson).toBeInstanceOf(Error)
    const nonJsonErr = caughtNonJson as Error
    expect(nonJsonErr.message).toContain(`length ${nonJsonPayload.length}`)
    expect(nonJsonErr.message).not.toContain("foreign-sentinel-98765")
    expect(nonJsonErr.cause).toBeUndefined()

    expect(() => parseCmuxNotificationList('{"other":[]}')).toThrow(/neither an array/)
    expect(() => parseCmuxNotificationList('[{"id":""}]')).toThrow(/entry 0 lacks a non-empty string id/)

    // Entry with invalid fields must name only index, never entry id
    const badFieldPayload = JSON.stringify([{ id: "foreign-entry-id-54321", title: 123, subtitle: "", body: "" }])
    let caughtBadField: unknown
    try {
      parseCmuxNotificationList(badFieldPayload)
    } catch (error) {
      caughtBadField = error
    }
    expect(caughtBadField).toBeInstanceOf(Error)
    const badFieldErr = caughtBadField as Error
    expect(badFieldErr.message).toContain("entry 0")
    expect(badFieldErr.message).not.toContain("foreign-entry-id-54321")
  })

  test("detects on-screen UserNotificationCenter prompt windows and ignores off-screen ones", () => {
    expect(detectMacOsNotificationPrompt([{ owner: "cmux" }, { owner: "UserNotificationCenter" }])).toBe(
      "UserNotificationCenter",
    )
    expect(detectMacOsNotificationPrompt([{ owner: "UserNotificationCenter", onScreen: false }])).toBeNull()
    expect(detectMacOsNotificationPrompt([{ owner: "cmux" }, { owner: "Window Server" }])).toBeNull()
  })

  test("findUnexpectedNewWindow ignores baseline and cmux windows and flags new non-cmux banners with owner and size", () => {
    const baseline = new Set(["Window Server#1", "cmux#42"])
    expect(
      findUnexpectedNewWindow(
        [...BASELINE_WINDOWS, { owner: "cmux", ownerPid: 4242, windowNumber: 43, width: 400, height: 200 }],
        baseline,
        4242,
      ),
    ).toBeNull()
    expect(
      findUnexpectedNewWindow(
        [
          ...BASELINE_WINDOWS,
          { owner: "NotificationCenter", ownerPid: 808, windowNumber: 777, width: 360, height: 96 },
        ],
        baseline,
        4242,
      ),
    ).toEqual({
      owner: "NotificationCenter",
      ownerPid: 808,
      windowNumber: 777,
      width: 360,
      height: 96,
    })
  })
})

describe("lookAtCmuxNotifications", () => {
  test("sends 7999 -> full Kitty 99 -> 777 -> 9, never calls socket create, records only field+exactness, and clears only our own entries", async () => {
    const preexisting: RawEntry = {
      id: "pre-entry-1",
      workspace_id: "ws-0",
      surface_id: "surf-0",
      is_read: false,
      title: "foreign-pre-title-a",
      subtitle: "foreign-pre-sub-a",
      body: "foreign-pre-body-a",
      created_at: "2026-12-31T10:00:00Z",
    }
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      arrivalDelayMs: { "777": 100, "9": 50 },
      listShape: "wrapped",
      initialEntries: [preexisting],
    })

    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return

    expect(reading.channel).toBe("terminal-only")
    expect(reading.order).toEqual(["7999", "99", "99-title-body", "99-doc-3part", "99-doc-simple", "777", "9"])
    expect(reading.cooldownMs).toBe(2000)
    expect(reading.focused).toBe(true)
    expect(reading.macOsPromptDetected).toBe(false)
    expect(reading.configGuard).toBe("unchanged")
    expect(reading.baselineCount).toBe(1)

    // 7999 once; 99, 99-title-body, 99-doc-3part, 99-doc-simple each try 1 + 1 retry (silent on try 1); 777 once (arrived); 9 once (arrived) = 11 sends
    expect(fake.sentSequences).toHaveLength(11)
    expect(fake.sentSequences[0]).toMatch(/^\x1b\]7999;terminfo-cmux-7999-/)
    expect(fake.sentSequences[1]).toMatch(/^\x1b\]99;i=ti99-[^:;]+:d=1:p=title;terminfo-cmux-99-.+?\x1b\\$/)
    expect(fake.sentSequences[2]).toMatch(/^\x1b\]99;i=ti99-[^:;]+:d=1:p=title;terminfo-cmux-99-.+?\x1b\\$/)
    expect(fake.sentSequences[2]).not.toBe(fake.sentSequences[1])
    expect(fake.sentSequences[3]).toMatch(
      /^\x1b\]99;i=(ti99tb-[^:;]+):d=0:p=title;terminfo-cmux-99tbt-.+?\x1b\\\x1b\]99;i=\1:p=body;terminfo-cmux-99tbb-.+?\x1b\\$/,
    )
    expect(fake.sentSequences[4]).toMatch(
      /^\x1b\]99;i=(ti99tb-[^:;]+):d=0:p=title;terminfo-cmux-99tbt-.+?\x1b\\\x1b\]99;i=\1:p=body;terminfo-cmux-99tbb-.+?\x1b\\$/,
    )
    expect(fake.sentSequences[4]).not.toBe(fake.sentSequences[3])
    expect(fake.sentSequences[5]).toMatch(
      /^\x1b\]99;i=(ti99d3-[^:;]+);e=1;d=0;p=title:terminfo-cmux-99d3t-.+?\x1b\\\x1b\]99;i=\1;e=1;d=0;p=subtitle:terminfo-cmux-99d3s-.+?\x1b\\\x1b\]99;i=\1;e=1;d=1;p=body:terminfo-cmux-99d3b-.+?\x1b\\$/,
    )
    expect(fake.sentSequences[6]).not.toBe(fake.sentSequences[5])
    expect(fake.sentSequences[7]).toMatch(/^\x1b\]99;i=ti99ds-[^:;]+;e=1;d=0:terminfo-cmux-99ds-.+?\x1b\\$/)
    expect(fake.sentSequences[8]).not.toBe(fake.sentSequences[7])
    expect(fake.sentSequences[9]).toMatch(/^\x1b\]777;notify;terminfo-cmux-777t-.+;terminfo-cmux-777b-/)
    expect(fake.sentSequences[10]).toMatch(/^\x1b\]9;terminfo-cmux-9-/)

    // Arrived steps had no second try; 777 waited 2000ms post-arrival cooldown before 9 was sent
    expect(reading.steps["777"].retry).toBeUndefined()
    expect(reading.steps["777"].postArrivalCooldownMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["9"].retry).toBeUndefined()
    // Silent retryable steps each recorded both tries with distinct nonces and >= 2000ms quiet cooldown
    for (const key of ["99", "99-title-body", "99-doc-3part", "99-doc-simple"] as const) {
      expect(reading.steps[key].retry).toBeDefined()
      expect(reading.steps[key].retry!.nonce).not.toBe(reading.steps[key].nonce)
      expect(reading.steps[key].retry!.cooldownWaitedMs).toBeGreaterThanOrEqual(2000)
    }

    // Never uses cmux socket notification creation
    expect(fake.cliCalls.some((args) => args[0] === "notify" || args[0] === "notification.create")).toBe(false)

    // Results per step: field + exactness only, no raw title/subtitle/body stored on matchedEntry
    expect(reading.steps["7999"].matchedEntry).toBeNull()
    expect(reading.steps["99"].matchedEntry).toBeNull()
    expect(reading.steps["99-title-body"].matchedEntry).toBeNull()
    expect(reading.steps["99-doc-3part"].matchedEntry).toBeNull()
    expect(reading.steps["99-doc-simple"].matchedEntry).toBeNull()
    expect(reading.steps["777"].matchedEntry).toEqual({
      id: "notif-1",
      surfaceId: "surface-1",
      isRead: false,
      titleMatch: { field: "title", exact: true },
      textMatch: { field: "body", exact: true },
    })
    expect(reading.steps["9"].matchedEntry).toEqual({
      id: "notif-2",
      surfaceId: "surface-1",
      isRead: false,
      textMatch: { field: "body", exact: true },
    })
    expect("title" in (reading.steps["777"].matchedEntry as object)).toBe(false)
    expect("subtitle" in (reading.steps["777"].matchedEntry as object)).toBe(false)
    expect("body" in (reading.steps["777"].matchedEntry as object)).toBe(false)

    // Nothing of the pre-existing foreign entry leaks into the serialized reading
    const serialized = JSON.stringify(reading)
    expect(serialized).not.toContain("foreign-pre-title-a")
    expect(serialized).not.toContain("foreign-pre-sub-a")
    expect(serialized).not.toContain("foreign-pre-body-a")
    expect(serialized).not.toContain("pre-entry-1")

    // Only our own entries dismissed; pre-existing notification remains intact
    expect(reading.dismissedIds).toEqual(["notif-1", "notif-2"])
    expect(reading.cleanupErrors).toEqual([])
    expect(fake.remainingEntries().map((entry) => entry.id)).toEqual(["pre-entry-1"])
  })

  test("extends silent-step wait to at least 3 * longestArrivalMs when 777 arrives slowly", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      arrivalDelayMs: { "777": 900, "9": 50 },
    })

    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return

    expect(reading.longestArrivalMs).toBe(900)
    expect(reading.requiredWaitMs).toBe(2700)
    expect(reading.steps["7999"].totalWaitedMs).toBeGreaterThanOrEqual(2700)
    expect(reading.steps["99"].totalWaitedMs).toBeGreaterThanOrEqual(2700)
    expect(reading.steps["99-title-body"].totalWaitedMs).toBeGreaterThanOrEqual(2700)
    expect(reading.steps["99-doc-3part"].totalWaitedMs).toBeGreaterThanOrEqual(2700)
    expect(reading.steps["99-doc-simple"].totalWaitedMs).toBeGreaterThanOrEqual(2700)
  })

  test("38d: one-entry-per-surface replacement never misses an earlier form and catches late arrivals before a later command overwrites them", async () => {
    // 1) All four (99-doc-3part, 99-doc-simple, 777, 9) arrive and each replaces the previous entry on surface-1
    const allReplaced = createFakeCmux({
      deliver: new Set(["99-doc-3part", "99-doc-simple", "777", "9"]),
      arrivalDelayMs: { "99-doc-3part": 80, "99-doc-simple": 70, "777": 60, "9": 50 },
      replacePerSurface: true,
    })
    const r1 = await allReplaced.run()
    expect("unavailable" in r1).toBe(false)
    if ("unavailable" in r1) return
    expect(r1.steps["99"].matchedEntry).toBeNull()
    expect(r1.steps["99-doc-3part"].matchedEntry).toMatchObject({
      titleMatch: { field: "title", exact: true },
      subtitleMatch: { field: "subtitle", exact: true },
      textMatch: { field: "body", exact: true },
    })
    expect(r1.steps["99-doc-simple"].matchedEntry).toMatchObject({
      textMatch: { field: "title", exact: true },
    })
    expect(r1.steps["777"].matchedEntry).toMatchObject({
      titleMatch: { field: "title", exact: true },
      textMatch: { field: "body", exact: true },
    })
    expect(r1.steps["9"].matchedEntry).toMatchObject({
      textMatch: { field: "body", exact: true },
    })
    // Only the final surviving entry (notif-4, from OSC 9) needed dismissing; cleanup had zero errors
    expect(r1.dismissedIds).toEqual(["notif-4"])
    expect(r1.cleanupErrors).toEqual([])
    expect(allReplaced.remainingEntries()).toEqual([])

    // 2) Late arrival of 99-doc-3part (2200ms, during 99-doc-simple's poll) replaced 200ms later by 99-doc-simple (400ms)
    //    on the same surface BEFORE 777's `before` read runs -> mid-poll late-match capture catches it before replacement.
    const lateBeforeReplace = createFakeCmux({
      deliver: new Set(["99-doc-3part", "99-doc-simple", "777", "9"]),
      arrivalDelayMs: { "99-doc-3part": 2200, "99-doc-simple": 400, "777": 60, "9": 50 },
      replacePerSurface: true,
    })
    const r2 = await lateBeforeReplace.run()
    expect("unavailable" in r2).toBe(false)
    if ("unavailable" in r2) return
    expect(r2.steps["99-doc-3part"].matchedEntry).toMatchObject({
      titleMatch: { field: "title", exact: true },
      subtitleMatch: { field: "subtitle", exact: true },
      textMatch: { field: "body", exact: true },
    })
    expect(r2.steps["99-doc-3part"].arrivalMs).toBeGreaterThanOrEqual(2200)
    expect(r2.steps["99-doc-simple"].matchedEntry).toMatchObject({
      textMatch: { field: "title", exact: true },
    })
  })

  test("38d: wait before the next command starts after cursor-position confirmation so confirm latency never shortens the wait", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      confirmDelayMs: 300,
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return
    expect(reading.steps["7999"].waitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["99"].waitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["99-title-body"].waitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["99-doc-3part"].waitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["99-doc-simple"].waitedMs).toBeGreaterThanOrEqual(2000)
    // Each silent step (0..3) took 300ms confirmDelay + full 2000ms post-confirm wait = >=2300ms before next send.
    for (let i = 0; i < 4; i += 1) {
      expect(fake.sentTimesMs[i + 1]! - fake.sentTimesMs[i]!).toBeGreaterThanOrEqual(2300)
    }
  })

  test("stops immediately without sending further commands when macOS raises UserNotificationCenter", async () => {
    const fake = createFakeCmux({
      // Prompt appears on the 3rd window check (during step 1 wait)
      windowCheck: (count) =>
        count >= 3
          ? {
              frontmostPid: 4242,
              promptOwner: "UserNotificationCenter",
              visibleWindows: [
                ...BASELINE_WINDOWS,
                { owner: "UserNotificationCenter", ownerPid: 700, windowNumber: 901, width: 420, height: 180 },
              ],
            }
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS },
    })

    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if (!("unavailable" in reading)) return
    expect(reading.macOsPromptDetected).toBe(true)
    expect(reading.unavailable).toContain("UserNotificationCenter")
    // Stopped during 7999; never moved on to 99, 777, or 9
    expect(fake.sentSequences).toHaveLength(1)
  })

  test("stops immediately and records owner and size when any new non-cmux window appears after the first command", async () => {
    const fake = createFakeCmux({
      // Banner under another owner (not UserNotificationCenter) appears during OSC 99 wait
      windowCheck: (count) =>
        count >= 5
          ? {
              frontmostPid: 4242,
              promptOwner: null,
              visibleWindows: [
                ...BASELINE_WINDOWS,
                { owner: "NotificationCenter", ownerPid: 808, windowNumber: 777, width: 360, height: 96 },
              ],
            }
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS },
    })

    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if (!("unavailable" in reading)) return
    expect(reading.unexpectedWindow).toEqual({
      owner: "NotificationCenter",
      ownerPid: 808,
      windowNumber: 777,
      width: 360,
      height: 96,
    })
    expect(reading.unavailable).toContain("NotificationCenter")
    expect(reading.unavailable).toContain("360x96")
    expect(fake.sentSequences.length).toBeLessThan(4)
  })

  test("allows new windows owned by cmux itself without stopping the run", async () => {
    const fake = createFakeCmux({
      windowCheck: (count) => ({
        frontmostPid: 4242,
        promptOwner: null,
        visibleWindows:
          count >= 3
            ? [...BASELINE_WINDOWS, { owner: "cmux", ownerPid: 4242, windowNumber: 43, width: 320, height: 80 }]
            : BASELINE_WINDOWS,
      }),
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
  })

  test("38c safeguard 1: otherNewEntries keeps only the count (never foreign titles/bodies/ids) and never dismisses foreign entries", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      otherNewEntryOn: { selector: "99", title: "foreign-other-title-x", body: "foreign-other-body-x" },
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return
    expect(reading.steps["99"].matchedEntry).toBeNull()
    expect(reading.steps["99"].otherNewEntries).toBe(1)
    expect(reading.steps["7999"].otherNewEntries).toBe(0)
    expect(reading.steps["777"].otherNewEntries).toBe(0)
    expect(reading.steps["9"].otherNewEntries).toBe(0)

    const serialized = JSON.stringify(reading)
    expect(serialized).not.toContain("foreign-other-title-x")
    expect(serialized).not.toContain("foreign-other-body-x")
    expect(serialized).not.toContain("other-1")

    // The entry carrying none of our sent nonces is never dismissed in cleanup
    expect(fake.remainingEntries().map((entry) => entry.id)).toEqual(["other-1"])
  })

  test("38c safeguard 1b: list-notifications stderr is not leaked into error reports (only stderr length)", async () => {
    const fake = createFakeCmux({
      failListWithStderr: "foreign-stderr-secret-token-444",
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if (!("unavailable" in reading)) return
    expect(reading.unavailable).toContain("stderr length")
    expect(reading.unavailable).not.toContain("foreign-stderr-secret-token-444")
    expect(JSON.stringify(reading)).not.toContain("foreign-stderr-secret-token-444")
  })

  test("38c safeguard 1c: partial field match records field + exact=false without storing wrapper text", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["99", "777", "9"]),
      wrapDelivered: {
        "99": { titlePrefix: "wrap-sentinel-99:" },
        "777": { titlePrefix: "wrap-sentinel-777t:", bodyPrefix: "wrap-sentinel-777b:" },
        "9": { bodyPrefix: "wrap-sentinel-9:" },
      },
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return
    expect(reading.steps["99"].matchedEntry?.textMatch).toEqual({ field: "title", exact: false })
    expect(reading.steps["777"].matchedEntry?.titleMatch).toEqual({ field: "title", exact: false })
    expect(reading.steps["777"].matchedEntry?.textMatch).toEqual({ field: "body", exact: false })
    expect(reading.steps["9"].matchedEntry?.textMatch).toEqual({ field: "body", exact: false })

    const serialized = JSON.stringify(reading)
    expect(serialized).not.toContain("wrap-sentinel-99:")
    expect(serialized).not.toContain("wrap-sentinel-777t:")
    expect(serialized).not.toContain("wrap-sentinel-777b:")
    expect(serialized).not.toContain("wrap-sentinel-9:")
  })

  test("stops immediately when focus leaves cmux before or during the check", async () => {
    const beforeRun = createFakeCmux({
      windowCheck: () => ({ frontmostPid: 9999, promptOwner: null, visibleWindows: BASELINE_WINDOWS }),
    })
    const res1 = await beforeRun.run()
    expect("unavailable" in res1).toBe(true)
    if ("unavailable" in res1) {
      expect(res1.focused).toBe(false)
    }
    expect(beforeRun.sentSequences).toHaveLength(0)

    const midRun = createFakeCmux({
      windowCheck: (count) =>
        count >= 4
          ? { frontmostPid: null, promptOwner: null, visibleWindows: BASELINE_WINDOWS }
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS },
    })
    const res2 = await midRun.run()
    expect("unavailable" in res2).toBe(true)
    if ("unavailable" in res2) {
      expect(res2.focused).toBe(false)
    }
    expect(midRun.sentSequences.length).toBeLessThan(4)
  })

  test("refuses when cmux config changes during the run", async () => {
    const fake = createFakeCmux({ configAfter: CHANGED_CONFIG })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return
    expect(reading.configGuard).toBe("changed")
  })

  test("38c safeguard 2: preInjectNonceFor 7999 sends nothing, dismisses nothing, and leaves the pre-existing entry intact", async () => {
    const fake = createFakeCmux({ preInjectNonceFor: "7999" })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if (!("unavailable" in reading)) return
    expect(reading.unavailable).toContain("already present")
    expect(fake.sentSequences).toHaveLength(0)
    expect(fake.dismissedIds).toEqual([])
    expect(reading.dismissedIds).toEqual([])
    expect(fake.cliCalls.some((args) => args[0] === "dismiss-notification")).toBe(false)
    expect(fake.remainingEntries().map((entry) => entry.id)).toEqual(["pre-injected"])
  })

  test("38c safeguard 2b: preInjectNonceFor 99 sends only 7999, never dismisses the pre-existing 99 entry", async () => {
    const fake = createFakeCmux({ preInjectNonceFor: "99" })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if (!("unavailable" in reading)) return
    expect(reading.unavailable).toContain("already present")
    expect(fake.sentSequences).toHaveLength(1)
    expect(fake.dismissedIds).toEqual([])
    expect(reading.dismissedIds).toEqual([])
    expect(fake.remainingEntries().map((entry) => entry.id)).toEqual(["pre-injected"])
  })

  test("38c safeguard 2c: an entry whose id was already in the list before a sent step is never dismissed even if it carries that step's nonce", async () => {
    // Edge case: entry already existed in baseline with a non-matching body, then its same id later contains a sent nonce
    const cfg = UNCHANGED_CONFIG
    let clockMs = 1_000
    let uuid = 1
    let step7999Sent = false
    const list: RawEntry[] = [
      {
        id: "existing-same-id",
        workspace_id: "ws-1",
        surface_id: "surface-1",
        is_read: false,
        title: "",
        subtitle: "",
        body: "synth-before",
        created_at: "2026-12-31T10:00:00Z",
      },
    ]
    const dismissed: string[] = []
    const reading = await lookAtCmuxNotifications({
      executable: "/Applications/cmux.app/Contents/Resources/bin/cmux",
      surface: "surface-1",
      appPid: 4242,
      configAtLaunch: cfg,
      observeConfig: () => cfg,
      checkWindow: () => ({ frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS }),
      now: () => clockMs,
      sleep: async (ms) => {
        clockMs += ms
      },
      randomId: () => `id-${uuid++}`,
      pollMs: 50,
      sendAndConfirm: async (seq) => {
        if (seq.startsWith("\x1b]7999;") && !step7999Sent) {
          step7999Sent = true
          // Mutate the pre-existing entry (same id that was in beforeIds) to contain the sent nonce
          list[0]!.body = seq.slice("\x1b]7999;".length, -1)
        }
        return true
      },
      spawn: (args) => {
        if (args[0] === "list-notifications") return { status: 0, stdout: JSON.stringify(list), stderr: "" }
        if (args[0] === "dismiss-notification" && args[2]) {
          dismissed.push(args[2])
          return { status: 0, stdout: "OK", stderr: "" }
        }
        return { status: 1, stdout: "", stderr: "" }
      },
    })
    expect("unavailable" in reading).toBe(false)
    expect(dismissed).toEqual([])
    expect(list.map((entry) => entry.id)).toEqual(["existing-same-id"])
  })

  test("38c safeguard 2d: cleanup errors stay visible on early returns without leaking dismiss stderr", async () => {
    // 1) missingStep early return (failConfirmOn 777 after 7999 arrived, so step 9 is missing)
    const missingStepCase = createFakeCmux({
      deliver: new Set(["7999"]),
      failConfirmOn: "777",
      failDismiss: { stderr: "dismiss-stderr-secret-888" },
    })
    const reading1 = await missingStepCase.run()
    expect("unavailable" in reading1).toBe(true)
    if (!("unavailable" in reading1)) return
    expect(reading1.cleanupErrors).toBeDefined()
    expect(reading1.cleanupErrors!.length).toBeGreaterThan(0)
    expect(reading1.cleanupErrors![0]).toContain("stderr length")
    expect(reading1.unavailable).toContain("cleanup errors")
    expect(JSON.stringify(reading1)).not.toContain("dismiss-stderr-secret-888")

    // 2) unexpectedWindow early return after 777 arrived
    let seen777 = false
    let checksAfter777 = 0
    const unexpectedWinCase = createFakeCmux({
      deliver: new Set(["777"]),
      failDismiss: { stderr: "dismiss-stderr-secret-999" },
      windowCheck: (_count, sentCount) => {
        // After 7999(1) + 99(2) + 99-title-body(2) + 99-doc-3part(2) + 99-doc-simple(2) + 777(1) = 10 sends, allow 777 to arrive then raise window
        if (sentCount >= 10) {
          checksAfter777 += 1
          if (checksAfter777 >= 3) seen777 = true
        }
        return seen777
          ? {
              frontmostPid: 4242,
              promptOwner: null,
              visibleWindows: [
                ...BASELINE_WINDOWS,
                { owner: "NotificationCenter", ownerPid: 808, windowNumber: 778, width: 320, height: 80 },
              ],
            }
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS }
      },
    })
    const reading2 = await unexpectedWinCase.run()
    expect("unavailable" in reading2).toBe(true)
    if (!("unavailable" in reading2)) return
    expect(reading2.unexpectedWindow?.owner).toBe("NotificationCenter")
    expect(reading2.cleanupErrors).toBeDefined()
    expect(reading2.cleanupErrors!.length).toBeGreaterThan(0)
    expect(reading2.unavailable).toContain("cleanup errors")
    expect(JSON.stringify(reading2)).not.toContain("dismiss-stderr-secret-999")
  })

  test("stops when cmux fails to answer the cursor position check behind a command", async () => {
    const fake = createFakeCmux({ failConfirmOn: "99" })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    expect(fake.sentSequences).toHaveLength(2)
  })

  test("cooldown after arrival defeats Ghostty's 1s rate limit (runs 52991972826 & 53002625104 timing)", async () => {
    // Run 53002625104 timing: 777 arrives in 345ms, Ghostty drops anything within 1000ms of last notification
    // (manaflow-ai/ghostty@cb1ef7091 src/Surface.zig:8303-8308). Waiting 2000ms post-arrival cooldown lets 9 arrive on try 1.
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      arrivalDelayMs: { "777": 345, "9": 462 },
      rateLimitMs: 1000,
      replacePerSurface: true,
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return

    expect(reading.steps["777"].matchedEntry).not.toBeNull()
    expect(reading.steps["777"].postArrivalCooldownMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["9"].matchedEntry).not.toBeNull()
    expect(reading.steps["9"].retry).toBeUndefined()
    // Sent time of OSC 9 must be >= 2000ms after OSC 777 arrived
    const idx777 = fake.sentSequences.findIndex((s) => s.startsWith("\x1b]777;"))
    const idx9 = fake.sentSequences.findIndex((s) => s.startsWith("\x1b]9;"))
    expect(fake.sentTimesMs[idx9]! - (fake.sentTimesMs[idx777]! + 345)).toBeGreaterThanOrEqual(2000)
  })

  test("when OSC 9 try 1 brings nothing (53002625104 drop), waits 2000ms cooldown, retries once with fresh text, records both tries, and dismisses retry entry", async () => {
    const preexisting: RawEntry = {
      id: "pre-entry-retry-test",
      workspace_id: "ws-0",
      surface_id: "surf-0",
      is_read: false,
      title: "foreign-retry-title",
      subtitle: "",
      body: "foreign-retry-body",
      created_at: "2026-12-31T10:00:00Z",
    }
    const fake = createFakeCmux({
      deliver: new Set(["777"]),
      deliverOnlyOnRetry: new Set(["9"]),
      arrivalDelayMs: { "777": 345, "9": 462 },
      initialEntries: [preexisting],
      replacePerSurface: true,
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return

    expect(reading.steps["9"].matchedEntry).toBeNull()
    expect(reading.steps["9"].waitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["9"].retry).toBeDefined()
    expect(reading.steps["9"].retry!.cooldownWaitedMs).toBeGreaterThanOrEqual(2000)
    expect(reading.steps["9"].retry!.nonce).not.toBe(reading.steps["9"].nonce)
    expect(reading.steps["9"].retry!.matchedEntry).toMatchObject({
      textMatch: { field: "body", exact: true },
    })
    // Retry entry was cleaned up while foreign entry stayed untouched
    expect(reading.dismissedIds).toHaveLength(1)
    expect(fake.remainingEntries().map((e) => e.id)).toEqual(["pre-entry-retry-test"])
  })

  test("when all retryable forms arrive on try 1, zero retries are sent (7 sequences total)", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["99", "99-title-body", "99-doc-3part", "99-doc-simple", "777", "9"]),
      arrivalDelayMs: { "99": 50, "99-title-body": 50, "99-doc-3part": 50, "99-doc-simple": 50, "777": 50, "9": 50 },
      rateLimitMs: 1000,
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return

    expect(fake.sentSequences).toHaveLength(7)
    for (const key of ["99", "99-title-body", "99-doc-3part", "99-doc-simple", "777", "9"] as const) {
      expect(reading.steps[key].matchedEntry).not.toBeNull()
      expect(reading.steps[key].retry).toBeUndefined()
    }
    for (const key of ["99", "99-title-body", "99-doc-3part", "99-doc-simple", "777"] as const) {
      expect(reading.steps[key].postArrivalCooldownMs).toBeGreaterThanOrEqual(2000)
    }
  })

  test("repair (c): parseMacOsNotificationWindowState throws on null, missing, or empty window list (and cmux stays unavailable)", async () => {
    expect(() => parseMacOsNotificationWindowState(JSON.stringify({ frontmostPid: 4242, windows: null }))).toThrow(
      /no window list/i,
    )
    expect(() => parseMacOsNotificationWindowState(JSON.stringify({ frontmostPid: 4242 }))).toThrow(/no window list/i)
    expect(() => parseMacOsNotificationWindowState(JSON.stringify({ frontmostPid: 4242, windows: [] }))).toThrow(
      /empty window list/i,
    )
    const ok = parseMacOsNotificationWindowState(
      JSON.stringify({
        frontmostPid: 4242,
        windows: [{ owner: "cmux", ownerPid: 4242, windowNumber: 42, width: 1000, height: 700 }],
      }),
    )
    expect(ok.frontmostPid).toBe(4242)
    expect(ok.visibleWindows).toHaveLength(1)

    const fake = createFakeCmux({
      windowCheck: () => parseMacOsNotificationWindowState(JSON.stringify({ frontmostPid: 4242, windows: [] })),
    })
    await expect(fake.run()).rejects.toThrow(/empty window list/i)
    expect(fake.sentSequences).toHaveLength(0)
  })
})
