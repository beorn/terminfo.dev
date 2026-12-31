/**
 * @failure cmux notification probing breaks its command order (7999 -> 99 -> 777 -> 9), uses p=? instead of
 *   full Kitty OSC 99, calls cmux's socket notification-creation command, dismisses pre-existing notifications,
 *   waits less than max(2000ms, 3 * longestArrivalMs), ignores macOS UserNotificationCenter prompts or focus
 *   loss, or counts pre-existing entries (#34529 Piece 38).
 * @level l1
 * @consumer the hosted macOS collector (`serve.ts`), for cmux only.
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import type { CmuxConfigObservation } from "./cmux-owned-history.ts"
import {
  detectMacOsNotificationPrompt,
  findUnexpectedNewWindow,
  lookAtCmuxNotifications,
  parseCmuxNotificationList,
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
  readonly deliver?: ReadonlySet<"7999" | "99" | "777" | "9">
  readonly arrivalDelayMs?: Partial<Record<"7999" | "99" | "777" | "9", number>>
  readonly listShape?: "array" | "wrapped"
  readonly initialEntries?: readonly RawEntry[]
  readonly windowCheck?: (stepCalls: number) => MacOsWindowCheck
  readonly configAfter?: CmuxConfigObservation
  readonly failConfirmOn?: "7999" | "99" | "777" | "9"
  readonly preInjectNonceFor?: "7999" | "99" | "777" | "9"
  readonly otherNewEntryOn?: {
    readonly selector: "7999" | "99" | "777" | "9"
    readonly title: string
    readonly body: string
  }
}

function createFakeCmux(options: FakeCmuxOptions = {}) {
  const deliver = options.deliver ?? new Set<"7999" | "99" | "777" | "9">(["777", "9"])
  const arrivalDelayMs = options.arrivalDelayMs ?? {}
  let clockMs = 10_000
  let nextId = 1
  let nextUuid = 1
  let windowChecks = 0

  const stored: RawEntry[] = (options.initialEntries ?? []).map((entry) => ({ ...entry }))
  const pending: Array<{ readonly deliverAt: number; readonly entry: RawEntry }> = []
  const cliCalls: Array<readonly string[]> = []
  const sentSequences: string[] = []
  const dismissedIds: string[] = []

  const flushDelivered = () => {
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      if (pending[index]!.deliverAt <= clockMs) {
        stored.push(pending[index]!.entry)
        pending.splice(index, 1)
      }
    }
  }

  const randomId = () => `rand-${String(nextUuid++).padStart(4, "0")}`

  const sendAndConfirm = async (sequence: string): Promise<boolean> => {
    sentSequences.push(sequence)
    let selector: "7999" | "99" | "777" | "9"
    let title = ""
    let body = ""
    if (sequence.startsWith("\x1b]7999;")) {
      selector = "7999"
      body = sequence.slice("\x1b]7999;".length, -1)
    } else if (sequence.startsWith("\x1b]99;")) {
      selector = "99"
      const semi = sequence.indexOf(";", "\x1b]99;".length)
      title = sequence.slice(semi + 1, -2)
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

    if (options.failConfirmOn === selector) return false
    if (options.otherNewEntryOn?.selector === selector) {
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
    if (deliver.has(selector)) {
      const delay = arrivalDelayMs[selector] ?? 50
      pending.push({
        deliverAt: clockMs + delay,
        entry: {
          id: `notif-${nextId++}`,
          workspace_id: "ws-1",
          surface_id: "surface-1",
          is_read: false,
          title,
          subtitle: "",
          body,
          created_at: "2026-12-31T14:40:00Z",
        },
      })
    }
    return true
  }

  let preInjected = false
  const spawn = (args: readonly string[]) => {
    cliCalls.push([...args])
    flushDelivered()
    if (options.preInjectNonceFor && !preInjected && args[0] === "list-notifications" && sentSequences.length === 0) {
      // Inject an entry matching the upcoming random nonce before it is sent (rand-0001 for 7999, etc.).
      const preMap = {
        "7999": "terminfo-cmux-7999-rand-0001",
        "99": "terminfo-cmux-99-rand-0003",
        "777": "terminfo-cmux-777b-rand-0005",
        "9": "terminfo-cmux-9-rand-0006",
      }
      const titleMap = { "7999": "", "99": "", "777": "terminfo-cmux-777t-rand-0004", "9": "" }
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
      const payload = options.listShape === "wrapped" ? { notifications: stored } : stored
      return { status: 0, stdout: JSON.stringify(payload), stderr: "" }
    }
    if (args[0] === "dismiss-notification" && args[1] === "--id" && args[2]) {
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
          ? options.windowCheck(windowChecks)
          : { frontmostPid: 4242, promptOwner: null, visibleWindows: BASELINE_WINDOWS }
      },
      now: () => clockMs,
      sleep: async (ms) => {
        clockMs += ms
      },
      randomId,
      pollMs: 50,
    })

  return { run, cliCalls, sentSequences, dismissedIds, remainingEntries: () => [...stored] }
}

describe("parseCmuxNotificationList & detectMacOsNotificationPrompt", () => {
  test("parses both v1 array and v2 { notifications } JSON and rejects malformed output", () => {
    const raw = {
      id: "uuid-1",
      workspace_id: "ws-1",
      surface_id: "surf-1",
      is_read: false,
      title: "hello",
      subtitle: "",
      body: "world",
      created_at: "2026-12-31T00:00:00Z",
    }
    expect(parseCmuxNotificationList(JSON.stringify([raw]))).toHaveLength(1)
    expect(parseCmuxNotificationList(JSON.stringify({ notifications: [raw] }))[0]?.id).toBe("uuid-1")
    expect(parseCmuxNotificationList("No notifications")).toEqual([])
    expect(() => parseCmuxNotificationList("{not json")).toThrow(/non-JSON/)
    expect(() => parseCmuxNotificationList('{"other":[]}')).toThrow(/neither an array/)
    expect(() => parseCmuxNotificationList('[{"id":""}]')).toThrow(/non-empty string id/)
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
  test("sends 7999 -> full Kitty 99 -> 777 -> 9, never calls socket create, and clears only our own entries", async () => {
    const preexisting: RawEntry = {
      id: "user-existing-1",
      workspace_id: "ws-0",
      surface_id: "surf-0",
      is_read: false,
      title: "Existing build finished",
      subtitle: "",
      body: "Keep this notification untouched",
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
    expect(reading.order).toEqual(["7999", "99", "777", "9"])
    expect(reading.focused).toBe(true)
    expect(reading.macOsPromptDetected).toBe(false)
    expect(reading.configGuard).toBe("unchanged")
    expect(reading.baselineCount).toBe(1)

    // Full Kitty OSC 99 (i=, d=1, p=title), never only p=?
    expect(fake.sentSequences).toHaveLength(4)
    expect(fake.sentSequences[0]).toMatch(/^\x1b\]7999;terminfo-cmux-7999-/)
    expect(fake.sentSequences[1]).toMatch(/^\x1b\]99;i=ti99-[^:;]+:d=1:p=title;terminfo-cmux-99-.+?\x1b\\$/)
    expect(fake.sentSequences[2]).toMatch(/^\x1b\]777;notify;terminfo-cmux-777t-.+;terminfo-cmux-777b-/)
    expect(fake.sentSequences[3]).toMatch(/^\x1b\]9;terminfo-cmux-9-/)

    // Never uses cmux socket notification creation
    expect(fake.cliCalls.some((args) => args[0] === "notify" || args[0] === "notification.create")).toBe(false)

    // Results per step
    expect(reading.steps["7999"].matchedEntry).toBeNull()
    expect(reading.steps["99"].matchedEntry).toBeNull()
    expect(reading.steps["777"].matchedEntry?.body).toContain(reading.steps["777"].nonce)
    expect(reading.steps["777"].matchedEntry?.title).toContain(reading.steps["777"].titleNonce!)
    expect(reading.steps["9"].matchedEntry?.body).toContain(reading.steps["9"].nonce)

    // Only our own entries dismissed; pre-existing notification remains intact
    expect(reading.dismissedIds).toEqual(["notif-1", "notif-2"])
    expect(reading.cleanupErrors).toEqual([])
    expect(fake.remainingEntries().map((entry) => entry.id)).toEqual(["user-existing-1"])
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

  test("records otherNewEntries (count and titles) per step without dismissing them", async () => {
    const fake = createFakeCmux({
      deliver: new Set(["777", "9"]),
      otherNewEntryOn: { selector: "99", title: "cmux default title", body: "synthetic body" },
    })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(false)
    if ("unavailable" in reading) return
    expect(reading.steps["99"].matchedEntry).toBeNull()
    expect(reading.steps["99"].otherNewEntries).toEqual({ count: 1, titles: ["cmux default title"] })
    expect(reading.steps["7999"].otherNewEntries).toEqual({ count: 0, titles: [] })
    expect(reading.steps["777"].otherNewEntries).toEqual({ count: 0, titles: [] })
    expect(reading.steps["9"].otherNewEntries).toEqual({ count: 0, titles: [] })
    // The entry carrying none of our nonces is never dismissed in cleanup
    expect(fake.remainingEntries().map((entry) => entry.title)).toEqual(["cmux default title"])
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

  test("refuses if a step nonce was already in notification.list before sending", async () => {
    const fake = createFakeCmux({ preInjectNonceFor: "7999" })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    if ("unavailable" in reading) {
      expect(reading.unavailable).toContain("already present")
    }
    expect(fake.sentSequences).toHaveLength(0)
  })

  test("stops when cmux fails to answer the cursor position check behind a command", async () => {
    const fake = createFakeCmux({ failConfirmOn: "99" })
    const reading = await fake.run()
    expect("unavailable" in reading).toBe(true)
    expect(fake.sentSequences).toHaveLength(2)
  })
})
