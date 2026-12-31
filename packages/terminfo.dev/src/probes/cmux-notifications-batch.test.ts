/**
 * @failure Through the real app batch caller (`runProbeBatch`), cmux's `notification.list` reading either fails to
 *   store Supported/Unsupported verdicts and assertions in `batch.results`, `batch.observations`, and
 *   `batch.assertions`, OR turns a broken safeguard into a Yes/No instead of keeping the row Open (#34529 Piece 38).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) storing results, observations, assertions, and rawReplies.
 * @testonly none
 */
import { afterEach, describe, expect, test, vi } from "vitest"
import { CMUX_NOTIFICATION_PROBES, type CmuxNotificationReading } from "@terminfo/probe-defs"
import type { CmuxConfigObservation } from "../cmux-owned-history.ts"
import { lookAtCmuxNotifications } from "../cmux-notifications.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const originalWrite = process.stdout.write

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T14:40:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    hostedAppId: "cmux" as const,
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function validReading(
  overrides: Partial<Exclude<CmuxNotificationReading, { unavailable: string }>> = {},
): Exclude<CmuxNotificationReading, { unavailable: string }> {
  return {
    channel: "terminal-only",
    surface: "surface-1",
    configGuard: "unchanged",
    focused: true,
    macOsPromptDetected: false,
    order: ["7999", "99", "777", "9"],
    minWaitMs: 2000,
    longestArrivalMs: 120,
    requiredWaitMs: 2000,
    baselineCount: 0,
    steps: {
      "7999": {
        selector: "7999",
        sequence: "\x1b]7999;nonce-7999\x07",
        nonce: "nonce-7999",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 0,
        matchedEntry: null,
        arrivalMs: null,
        waitedMs: 2000,
        totalWaitedMs: 4170,
        otherNewEntries: { count: 0, titles: [] },
      },
      "99": {
        selector: "99",
        sequence: "\x1b]99;i=ti99-abc:d=1:p=title;nonce-99\x1b\\",
        nonce: "nonce-99",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 0,
        matchedEntry: null,
        arrivalMs: null,
        waitedMs: 2000,
        totalWaitedMs: 2170,
        otherNewEntries: { count: 0, titles: [] },
      },
      "777": {
        selector: "777",
        sequence: "\x1b]777;notify;title-777;body-777\x07",
        nonce: "body-777",
        titleNonce: "title-777",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 1,
        matchedEntry: {
          id: "id-777",
          title: "title-777",
          subtitle: "",
          body: "body-777",
          surfaceId: "surface-1",
          isRead: false,
        },
        arrivalMs: 120,
        waitedMs: 120,
        totalWaitedMs: 170,
        otherNewEntries: { count: 0, titles: [] },
      },
      "9": {
        selector: "9",
        sequence: "\x1b]9;nonce-9\x07",
        nonce: "nonce-9",
        positionAnswered: true,
        beforeCount: 1,
        afterCount: 2,
        matchedEntry: {
          id: "id-9",
          title: "",
          subtitle: "",
          body: "nonce-9",
          surfaceId: "surface-1",
          isRead: false,
        },
        arrivalMs: 50,
        waitedMs: 50,
        totalWaitedMs: 50,
        otherNewEntries: { count: 0, titles: [] },
      },
    },
    dismissedIds: ["id-777", "id-9"],
    cleanupErrors: [],
    ...overrides,
  }
}

async function runCmuxBatch(reading: CmuxNotificationReading) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    // Answer the DA1 sentinel behind OSC 99's p=? query so OSC 99 reaches the cmux notification grader cleanly.
    if (text.includes("\x1b[c")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[?62;22c"))
      })
    }
    return true
  }) as typeof process.stdout.write

  return runProbeBatch({
    ids: [...CMUX_NOTIFICATION_PROBES],
    ownedTerminal: ownedGeometry(),
    readCmuxNotifications: async () => reading,
  })
}

function expectOpenInBatch(batch: Awaited<ReturnType<typeof runProbeBatch>>, id: string) {
  const result = batch.results.find((entry) => entry.featureId === id)
  expect(result).toBeDefined()
  expect(result?.status).not.toBe("supported")
  expect(result?.status).not.toBe("unsupported")
  const obs = batch.observations.find((entry) => entry.featureId === id)
  expect(obs?.outcome).not.toBe("supported")
  expect(obs?.outcome).not.toBe("unsupported")
  expect(batch.assertions.filter((a) => a.featureId === id)).toHaveLength(0)
  expect(batch.notTested.some((entry) => entry.featureId === id)).toBe(true)
}

describe("Piece 38 cmux notifications through runProbeBatch (stored record + safeguard matrix)", () => {
  test("end-to-end lookAtCmuxNotifications -> runProbeBatch stores 9=Yes, 777=Yes, 99=No in results, observations, assertions, and rawReplies", async () => {
    const cfg: CmuxConfigObservation = { read: "present", sha256: "c".repeat(64) }
    let clockMs = 1_000
    let uuid = 1
    let notifId = 1
    const list: Array<{
      id: string
      workspace_id: string
      surface_id: string
      is_read: boolean
      title: string
      subtitle: string
      body: string
      created_at: string
    }> = []

    const reading = await lookAtCmuxNotifications({
      executable: "/Applications/cmux.app/Contents/Resources/bin/cmux",
      surface: "surface-1",
      appPid: 5150,
      configAtLaunch: cfg,
      observeConfig: () => cfg,
      checkWindow: () => ({
        frontmostPid: 5150,
        promptOwner: null,
        visibleWindows: [{ owner: "cmux", ownerPid: 5150, windowNumber: 10, width: 900, height: 600 }],
      }),
      now: () => clockMs,
      sleep: async (ms) => {
        clockMs += ms
      },
      randomId: () => `u-${uuid++}`,
      pollMs: 50,
      sendAndConfirm: async (seq) => {
        if (seq.startsWith("\x1b]777;notify;")) {
          const payload = seq.slice("\x1b]777;notify;".length, -1)
          const sep = payload.indexOf(";")
          list.push({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: payload.slice(0, sep),
            subtitle: "",
            body: payload.slice(sep + 1),
            created_at: "2026-12-31T14:40:00Z",
          })
        } else if (seq.startsWith("\x1b]9;")) {
          list.push({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: "",
            subtitle: "",
            body: seq.slice("\x1b]9;".length, -1),
            created_at: "2026-12-31T14:40:00Z",
          })
        }
        return true
      },
      spawn: (args) => {
        if (args[0] === "list-notifications") return { status: 0, stdout: JSON.stringify(list), stderr: "" }
        if (args[0] === "dismiss-notification") {
          const idx = list.findIndex((e) => e.id === args[2])
          if (idx >= 0) list.splice(idx, 1)
          return { status: 0, stdout: "OK", stderr: "" }
        }
        return { status: 1, stdout: "", stderr: "bad" }
      },
    })

    const batch = await runCmuxBatch(reading)

    // Stored results
    expect(batch.results.find((entry) => entry.featureId === "extensions.notifications")?.status).toBe("supported")
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc777-notify")?.status).toBe("supported")
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.status).toBe(
      "unsupported",
    )

    // Stored observations
    expect(batch.observations.find((entry) => entry.featureId === "extensions.notifications")).toMatchObject({
      outcome: "supported",
      assertionType: "notification",
    })
    expect(batch.observations.find((entry) => entry.featureId === "extensions.osc777-notify")).toMatchObject({
      outcome: "supported",
      assertionType: "notification",
    })
    expect(batch.observations.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")).toMatchObject({
      outcome: "unsupported",
      assertionType: "notification",
    })

    // Stored assertions + rawReplies references
    for (const [id, kind] of [
      ["extensions.notifications", "positive"],
      ["extensions.osc777-notify", "positive"],
      ["extensions.osc99-kitty-notify", "negative"],
    ] as const) {
      const assertions = batch.assertions.filter((a) => a.featureId === id)
      expect(assertions).toHaveLength(1)
      expect(assertions[0]?.kind).toBe(kind)
      expect(assertions[0]?.assertionType).toBe("notification")
      expect(assertions[0]?.rawReplyRef).toBeDefined()
      expect(batch.rawReplies[assertions[0]!.rawReplyRef!]).toBeDefined()
    }
    expect(list).toHaveLength(0)
  })

  test("records OSC 99 as Supported when full Kitty OSC 99 arrives in notification.list", async () => {
    const base = validReading()
    const reading: CmuxNotificationReading = {
      ...base,
      steps: {
        ...base.steps,
        "99": {
          ...base.steps["99"],
          matchedEntry: {
            id: "id-99",
            title: "nonce-99",
            subtitle: "",
            body: "",
            surfaceId: "surface-1",
            isRead: false,
          },
          arrivalMs: 80,
        },
      },
    }
    const batch = await runCmuxBatch(reading)
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.status).toBe("supported")
    expect(batch.observations.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.outcome).toBe(
      "supported",
    )
    expect(batch.assertions.find((a) => a.featureId === "extensions.osc99-kitty-notify")?.kind).toBe("positive")
  })

  test("safeguard 1: made-up OSC 7999 appearing in notification.list keeps all 3 rows Open", async () => {
    const base = validReading()
    const batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "7999": {
          ...base.steps["7999"],
          matchedEntry: {
            id: "id-7999",
            title: "",
            subtitle: "",
            body: "nonce-7999",
            surfaceId: "surface-1",
            isRead: false,
          },
          arrivalMs: 40,
        },
      },
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 2: OSC 99 using only p=? instead of full Kitty i=, d=1, p=title keeps OSC 99 Open", async () => {
    const base = validReading()
    const batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": {
          ...base.steps["99"],
          sequence: "\x1b]99;i=ti99-abc:p=?;\x1b\\",
        },
      },
    })
    expectOpenInBatch(batch, "extensions.osc99-kitty-notify")
  })

  test("safeguard 3: neither OSC 9 nor OSC 777 arriving keeps OSC 99, 9, and 777 Open (never No)", async () => {
    const base = validReading()
    const batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "777": { ...base.steps["777"], matchedEntry: null, arrivalMs: null, totalWaitedMs: 2500 },
        "9": { ...base.steps["9"], matchedEntry: null, arrivalMs: null, totalWaitedMs: 2500 },
      },
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 4: wait shorter than max(2000ms, 3 * longestArrivalMs) keeps silent rows Open", async () => {
    const base = validReading()
    // 777 took 1000ms -> requires 3000ms, but 99 only waited 2500ms
    const slowArrivalBatch = await runCmuxBatch({
      ...base,
      longestArrivalMs: 1000,
      requiredWaitMs: 3000,
      steps: {
        ...base.steps,
        "7999": { ...base.steps["7999"], totalWaitedMs: 4500 },
        "99": { ...base.steps["99"], totalWaitedMs: 2500 },
        "777": { ...base.steps["777"], arrivalMs: 1000 },
      },
    })
    expectOpenInBatch(slowArrivalBatch, "extensions.osc99-kitty-notify")

    // Also catches an understated longestArrivalMs header when a step actually took 1000ms
    const understatedHeaderBatch = await runCmuxBatch({
      ...base,
      longestArrivalMs: 100,
      requiredWaitMs: 2000,
      steps: {
        ...base.steps,
        "777": { ...base.steps["777"], arrivalMs: 1000 },
      },
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(understatedHeaderBatch, id)
  })

  test("safeguard 5: macOS permission prompt keeps all 3 rows Open", async () => {
    const batch = await runCmuxBatch(validReading({ macOsPromptDetected: true, promptOwner: "UserNotificationCenter" }))
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 6: cmux losing focus keeps all 3 rows Open", async () => {
    const batch = await runCmuxBatch(validReading({ focused: false }))
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 7: cmux config change keeps all 3 rows Open", async () => {
    const batch = await runCmuxBatch(validReading({ configGuard: "changed" }))
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 8: wrong command order keeps all 3 rows Open", async () => {
    const batch = await runCmuxBatch(validReading({ order: ["9", "777", "99", "7999"] }))
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 9: missing cursor-position answer behind OSC 7999 or target keeps row Open", async () => {
    const base = validReading()
    const batch7999 = await runCmuxBatch({
      ...base,
      steps: { ...base.steps, "7999": { ...base.steps["7999"], positionAnswered: false } },
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch7999, id)

    const batch99 = await runCmuxBatch({
      ...base,
      steps: { ...base.steps, "99": { ...base.steps["99"], positionAnswered: false } },
    })
    expectOpenInBatch(batch99, "extensions.osc99-kitty-notify")
  })

  test("safeguard 10: unavailable reading keeps all 3 rows Open", async () => {
    const batch = await runCmuxBatch({
      unavailable: "macOS raised a notification prompt (UserNotificationCenter); stopped without pressing anything",
      macOsPromptDetected: true,
      focused: false,
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 11: non-terminal-only channel keeps all 3 rows Open", async () => {
    const badChannel = { ...validReading(), channel: "socket-created" } as unknown as CmuxNotificationReading
    const batch = await runCmuxBatch(badChannel)
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 12 (38b): otherNewEntries in a silent step blocks No (keeps row Open), while a Yes is unaffected", async () => {
    const base = validReading()
    // OSC 99 got no exact nonce match, but a new entry without our text appeared -> OSC 99 must stay Open,
    // while OSC 9 (which matched our text AND also saw an unrelated entry) still grades Supported.
    const batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": { ...base.steps["99"], otherNewEntries: { count: 1, titles: ["Terminal notification"] } },
        "9": { ...base.steps["9"], otherNewEntries: { count: 1, titles: ["Unrelated alert"] } },
      },
    })
    expectOpenInBatch(batch, "extensions.osc99-kitty-notify")
    expect(batch.results.find((entry) => entry.featureId === "extensions.notifications")?.status).toBe("supported")
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc777-notify")?.status).toBe("supported")

    // Also blocks No on OSC 9 when OSC 9 was silent (777 arrived) and saw an entry without our text
    const silent9Batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          totalWaitedMs: 2500,
          otherNewEntries: { count: 1, titles: ["Fallback title"] },
        },
      },
    })
    expectOpenInBatch(silent9Batch, "extensions.notifications")
  })

  test("safeguard 13 (38b): new non-cmux visible window keeps all 3 rows Open and records owner and size", async () => {
    const batch = await runCmuxBatch(
      validReading({
        unexpectedWindow: {
          owner: "NotificationCenter",
          ownerPid: 808,
          windowNumber: 777,
          width: 360,
          height: 96,
        },
      }),
    )
    for (const id of CMUX_NOTIFICATION_PROBES) {
      expectOpenInBatch(batch, id)
      expect(batch.rawReplies[`${id}.callbackResponse`]).toContain("NotificationCenter")
      expect(batch.rawReplies[`${id}.callbackResponse`]).toContain("360")
    }
  })
})
