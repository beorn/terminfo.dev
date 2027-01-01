/**
 * @failure Through the real app batch caller (`runProbeBatch`), cmux's `notification.list` reading either fails to
 *   store Supported/Unsupported verdicts and assertions in `batch.results`, `batch.observations`, and
 *   `batch.assertions`, OR turns a broken safeguard (including partial text matches, foreign entry leakage, or
 *   otherNewEntries) into a Yes/No instead of keeping the row Open (#34529 Piece 38/38b/38c).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) storing results, observations, assertions, and rawReplies.
 * @testonly none
 */
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  CMUX_DOC_OSC99_ONLY_NOTE,
  CMUX_NOTIFICATION_PROBES,
  CMUX_TITLE_BODY_OSC99_ONLY_NOTE,
  type CmuxNotificationReading,
  type ProbeAssertion,
} from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../../run-parser/src/observations.ts"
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
    order: ["7999", "99", "99-title-body", "99-doc-3part", "99-doc-simple", "777", "9"],
    minWaitMs: 2000,
    cooldownMs: 2000,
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
        totalWaitedMs: 18170,
        otherNewEntries: 0,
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
        totalWaitedMs: 16170,
        otherNewEntries: 0,
        retry: {
          sequence: "\x1b]99;i=ti99-abc2:d=1:p=title;nonce-99-retry\x1b\\",
          nonce: "nonce-99-retry",
          cooldownWaitedMs: 2000,
          positionAnswered: true,
          beforeCount: 0,
          afterCount: 0,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 14170,
          otherNewEntries: 0,
        },
      },
      "99-title-body": {
        selector: "99-title-body",
        sequence:
          "\x1b]99;i=ti99tb-xyz:d=0:p=title;title-99tb\x1b\\" +
          "\x1b]99;i=ti99tb-xyz:p=body;body-99tb\x1b\\",
        nonce: "body-99tb",
        titleNonce: "title-99tb",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 0,
        matchedEntry: null,
        arrivalMs: null,
        waitedMs: 2000,
        totalWaitedMs: 12170,
        otherNewEntries: 0,
        retry: {
          sequence:
            "\x1b]99;i=ti99tb-xyz2:d=0:p=title;title-99tb-retry\x1b\\" +
            "\x1b]99;i=ti99tb-xyz2:p=body;body-99tb-retry\x1b\\",
          nonce: "body-99tb-retry",
          titleNonce: "title-99tb-retry",
          cooldownWaitedMs: 2000,
          positionAnswered: true,
          beforeCount: 0,
          afterCount: 0,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 10170,
          otherNewEntries: 0,
        },
      },
      "99-doc-3part": {
        selector: "99-doc-3part",
        sequence:
          "\x1b]99;i=ti99d3-def;e=1;d=0;p=title:title-99d3\x1b\\" +
          "\x1b]99;i=ti99d3-def;e=1;d=0;p=subtitle:sub-99d3\x1b\\" +
          "\x1b]99;i=ti99d3-def;e=1;d=1;p=body:body-99d3\x1b\\",
        nonce: "body-99d3",
        titleNonce: "title-99d3",
        subtitleNonce: "sub-99d3",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 0,
        matchedEntry: null,
        arrivalMs: null,
        waitedMs: 2000,
        totalWaitedMs: 8170,
        otherNewEntries: 0,
        retry: {
          sequence:
            "\x1b]99;i=ti99d3-def2;e=1;d=0;p=title:title-99d3-retry\x1b\\" +
            "\x1b]99;i=ti99d3-def2;e=1;d=0;p=subtitle:sub-99d3-retry\x1b\\" +
            "\x1b]99;i=ti99d3-def2;e=1;d=1;p=body:body-99d3-retry\x1b\\",
          nonce: "body-99d3-retry",
          titleNonce: "title-99d3-retry",
          subtitleNonce: "sub-99d3-retry",
          cooldownWaitedMs: 2000,
          positionAnswered: true,
          beforeCount: 0,
          afterCount: 0,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6170,
          otherNewEntries: 0,
        },
      },
      "99-doc-simple": {
        selector: "99-doc-simple",
        sequence: "\x1b]99;i=ti99ds-ghi;e=1;d=0:nonce-99ds\x1b\\",
        nonce: "nonce-99ds",
        positionAnswered: true,
        beforeCount: 0,
        afterCount: 0,
        matchedEntry: null,
        arrivalMs: null,
        waitedMs: 2000,
        totalWaitedMs: 4170,
        otherNewEntries: 0,
        retry: {
          sequence: "\x1b]99;i=ti99ds-ghi2;e=1;d=0:nonce-99ds-retry\x1b\\",
          nonce: "nonce-99ds-retry",
          cooldownWaitedMs: 2000,
          positionAnswered: true,
          beforeCount: 0,
          afterCount: 0,
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 2170,
          otherNewEntries: 0,
        },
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
          surfaceId: "surface-1",
          isRead: false,
          titleMatch: { field: "title", exact: true },
          textMatch: { field: "body", exact: true },
        },
        arrivalMs: 120,
        waitedMs: 120,
        totalWaitedMs: 2170,
        postArrivalCooldownMs: 2000,
        otherNewEntries: 0,
      },
      "9": {
        selector: "9",
        sequence: "\x1b]9;nonce-9\x07",
        nonce: "nonce-9",
        positionAnswered: true,
        beforeCount: 1,
        afterCount: 1,
        matchedEntry: {
          id: "id-9",
          surfaceId: "surface-1",
          isRead: false,
          textMatch: { field: "body", exact: true },
        },
        arrivalMs: 50,
        waitedMs: 50,
        totalWaitedMs: 50,
        otherNewEntries: 0,
      },
    },
    dismissedIds: ["id-9"],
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
  test("end-to-end lookAtCmuxNotifications -> runProbeBatch stores 9=Yes, 777=Yes, 99=No in results, observations, assertions, and rawReplies without foreign data", async () => {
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
    }> = [
      {
        id: "foreign-pre-0",
        workspace_id: "ws-0",
        surface_id: "surface-0",
        is_read: false,
        title: "foreign-batch-title-0",
        subtitle: "foreign-batch-sub-0",
        body: "foreign-batch-body-0",
        created_at: "2026-12-31T14:00:00Z",
      },
    ]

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
          // Model cmux's real one-entry-per-surface replacement on surface-1.
          for (let i = list.length - 1; i >= 0; i -= 1) {
            if (list[i]!.surface_id === "surface-1") list.splice(i, 1)
          }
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
          for (let i = list.length - 1; i >= 0; i -= 1) {
            if (list[i]!.surface_id === "surface-1") list.splice(i, 1)
          }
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
    // Foreign notification stayed untouched and zero bytes of it appear in the batch record
    expect(list.map((entry) => entry.id)).toEqual(["foreign-pre-0"])
    const batchJson = JSON.stringify(batch)
    expect(batchJson).not.toContain("foreign-batch-title-0")
    expect(batchJson).not.toContain("foreign-batch-sub-0")
    expect(batchJson).not.toContain("foreign-batch-body-0")
    expect(batchJson).not.toContain("foreign-pre-0")
  })

  test("38d: end-to-end lookAtCmuxNotifications -> runProbeBatch grades OSC 99 Supported with the documented-form note when ONLY cmux's documented form arrives (even after 777/9 replace it on the surface)", async () => {
    const cfg: CmuxConfigObservation = { read: "present", sha256: "d".repeat(64) }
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
    const replaceOnSurface = (entry: (typeof list)[number]) => {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]!.surface_id === entry.surface_id) list.splice(i, 1)
      }
      list.push(entry)
    }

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
      randomId: () => `doc-${uuid++}`,
      pollMs: 50,
      sendAndConfirm: async (seq) => {
        const doc3 =
          /^\x1b\]99;i=([^:;]+);e=1;d=0;p=title:(.+?)\x1b\\\x1b\]99;i=\1;e=1;d=0;p=subtitle:(.+?)\x1b\\\x1b\]99;i=\1;e=1;d=1;p=body:(.+?)\x1b\\$/.exec(
            seq,
          )
        if (doc3) {
          replaceOnSurface({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: doc3[2]!,
            subtitle: doc3[3]!,
            body: doc3[4]!,
            created_at: "2026-12-31T14:40:00Z",
          })
        } else if (seq.startsWith("\x1b]777;notify;")) {
          const payload = seq.slice("\x1b]777;notify;".length, -1)
          const sep = payload.indexOf(";")
          replaceOnSurface({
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
          replaceOnSurface({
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
    expect(batch.results.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.status).toBe("supported")
    const obs99 = batch.observations.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")
    expect(obs99?.outcome).toBe("supported")
    expect(obs99?.note).toContain(CMUX_DOC_OSC99_ONLY_NOTE)
    expect(list).toEqual([])
  })

  test("38d: OSC 99 simple documented form alone (in title or body) grades Supported with the documented-form note", async () => {
    for (const field of ["title", "body"] as const) {
      const base = validReading()
      const batch = await runCmuxBatch({
        ...base,
        steps: {
          ...base.steps,
          "99-doc-simple": {
            ...base.steps["99-doc-simple"],
            matchedEntry: {
              id: "id-99-simple",
              surfaceId: "surface-1",
              isRead: false,
              textMatch: { field, exact: true },
            },
            arrivalMs: 70,
          },
        },
      })
      expect(batch.results.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.status).toBe(
        "supported",
      )
      expect(batch.observations.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.note).toContain(
        CMUX_DOC_OSC99_ONLY_NOTE,
      )
    }
  })

  test("records OSC 99 as Supported when full Kitty OSC 99 arrives with exact whole-field title match", async () => {
    const base = validReading()
    const reading: CmuxNotificationReading = {
      ...base,
      steps: {
        ...base.steps,
        "99": {
          ...base.steps["99"],
          matchedEntry: {
            id: "id-99",
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "title", exact: true },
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
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "body", exact: false },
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
        "777": { ...base.steps["777"], matchedEntry: null, arrivalMs: null, waitedMs: 2500, totalWaitedMs: 2500 },
        "9": { ...base.steps["9"], matchedEntry: null, arrivalMs: null, waitedMs: 2500, totalWaitedMs: 2500 },
      },
    })
    for (const id of CMUX_NOTIFICATION_PROBES) expectOpenInBatch(batch, id)
  })

  test("safeguard 4: wait before next command shorter than max(2000ms, 3 * longestArrivalMs) keeps silent rows Open even if totalWaitedMs is larger", async () => {
    const base = validReading()
    // 777 took 1000ms -> requires 3000ms BEFORE the next command, but 99 only waited 2000ms before 99-doc-3part (even though totalWaitedMs is 6500ms)
    const slowArrivalBatch = await runCmuxBatch({
      ...base,
      longestArrivalMs: 1000,
      requiredWaitMs: 3000,
      steps: {
        ...base.steps,
        "7999": { ...base.steps["7999"], waitedMs: 3000, totalWaitedMs: 9500 },
        "99": { ...base.steps["99"], waitedMs: 2000, totalWaitedMs: 6500 },
        "99-doc-3part": { ...base.steps["99-doc-3part"], waitedMs: 3000, totalWaitedMs: 4500 },
        "99-doc-simple": { ...base.steps["99-doc-simple"], waitedMs: 3000, totalWaitedMs: 3500 },
        "777": { ...base.steps["777"], arrivalMs: 1000 },
      },
    })
    expectOpenInBatch(slowArrivalBatch, "extensions.osc99-kitty-notify")

    // Short waitedMs on 99-doc-simple alone also blocks No on OSC 99
    const shortDocSimpleWait = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-simple": { ...base.steps["99-doc-simple"], waitedMs: 1500, totalWaitedMs: 2500 },
      },
    })
    expectOpenInBatch(shortDocSimpleWait, "extensions.osc99-kitty-notify")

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

  test("safeguard 15 (38d): missing/malformed documented OSC 99 forms, reused ids, partial matches, or otherNewEntries keep OSC 99 Open", async () => {
    const base = validReading()

    // Malformed 3-part documented form (colons instead of semicolons) -> Open
    const badDoc3Seq = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-3part": { ...base.steps["99-doc-3part"], sequence: "\x1b]99;i=ti99d3-def:d=1:p=title;body\x1b\\" },
      },
    })
    expectOpenInBatch(badDoc3Seq, "extensions.osc99-kitty-notify")

    // Malformed simple documented form -> Open
    const badDocSimpleSeq = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-simple": { ...base.steps["99-doc-simple"], sequence: "\x1b]99;i=ti99ds-ghi:d=0;nonce-99ds\x1b\\" },
      },
    })
    expectOpenInBatch(badDocSimpleSeq, "extensions.osc99-kitty-notify")

    // Reused notification id between Kitty form and documented simple form -> Open
    const reusedId = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-simple": { ...base.steps["99-doc-simple"], sequence: "\x1b]99;i=ti99-abc;e=1;d=0:nonce-99ds\x1b\\" },
      },
    })
    expectOpenInBatch(reusedId, "extensions.osc99-kitty-notify")

    // Partial match on 99-doc-3part (subtitle missing) -> Open (never Yes, never No)
    const partialDoc3 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-3part": {
          ...base.steps["99-doc-3part"],
          matchedEntry: {
            id: "id-doc3",
            surfaceId: "surface-1",
            isRead: false,
            titleMatch: { field: "title", exact: true },
            subtitleMatch: null,
            textMatch: { field: "body", exact: true },
          },
        },
      },
    })
    expectOpenInBatch(partialDoc3, "extensions.osc99-kitty-notify")

    // otherNewEntries on 99-doc-simple -> Open (never No)
    const otherOnDocSimple = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-doc-simple": { ...base.steps["99-doc-simple"], otherNewEntries: 1 },
      },
    })
    expectOpenInBatch(otherOnDocSimple, "extensions.osc99-kitty-notify")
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
    const batch = await runCmuxBatch(
      validReading({ order: ["9", "777", "99-doc-simple", "99-doc-3part", "99", "7999"] }),
    )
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

  test("safeguard 12 (38b/38c): otherNewEntries count in a silent step blocks No (Open with count only), while Yes is unaffected", async () => {
    const base = validReading()
    const batch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": { ...base.steps["99"], otherNewEntries: 1 },
        "9": { ...base.steps["9"], otherNewEntries: 1 },
      },
    })
    expectOpenInBatch(batch, "extensions.osc99-kitty-notify")
    const note99 =
      batch.notTested.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.noObservable ?? ""
    expect(note99).toContain("saw 1 new notification(s) without our text, so No is unsafe")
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
          waitedMs: 2500,
          totalWaitedMs: 2500,
          otherNewEntries: 2,
        },
      },
    })
    expectOpenInBatch(silent9Batch, "extensions.notifications")
    const note9 =
      silent9Batch.notTested.find((entry) => entry.featureId === "extensions.notifications")?.noObservable ?? ""
    expect(note9).toContain("saw 2 new notification(s) without our text, so No is unsafe")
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

  test("safeguard 14 (38c): partial field match (only part of field, not whole field) keeps 777, 9, and 99 Open and says so", async () => {
    const base = validReading()

    // OSC 777 title partial (exact=false) -> Open, never Yes or No
    const partial777Title = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "777": {
          ...base.steps["777"],
          matchedEntry: {
            id: "id-777",
            surfaceId: "surface-1",
            isRead: false,
            titleMatch: { field: "title", exact: false },
            textMatch: { field: "body", exact: true },
          },
        },
      },
    })
    expectOpenInBatch(partial777Title, "extensions.osc777-notify")
    expect(
      partial777Title.notTested.find((entry) => entry.featureId === "extensions.osc777-notify")?.noObservable,
    ).toContain("only part of the title field")

    // OSC 777 body partial (exact=false) -> Open, never Yes or No
    const partial777Body = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "777": {
          ...base.steps["777"],
          matchedEntry: {
            id: "id-777",
            surfaceId: "surface-1",
            isRead: false,
            titleMatch: { field: "title", exact: true },
            textMatch: { field: "body", exact: false },
          },
        },
      },
    })
    expectOpenInBatch(partial777Body, "extensions.osc777-notify")
    expect(
      partial777Body.notTested.find((entry) => entry.featureId === "extensions.osc777-notify")?.noObservable,
    ).toContain("only part of the body field")

    // OSC 9 body partial (exact=false) -> Open (never Yes and never No even though 777 matched)
    const partial9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: {
            id: "id-9",
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "body", exact: false },
          },
        },
      },
    })
    expectOpenInBatch(partial9, "extensions.notifications")
    expect(partial9.notTested.find((entry) => entry.featureId === "extensions.notifications")?.noObservable).toContain(
      "only part of the body field",
    )

    // OSC 99 title partial (exact=false) -> Open (never Yes and never No even though 777 and 9 matched)
    const partial99 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": {
          ...base.steps["99"],
          matchedEntry: {
            id: "id-99",
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "title", exact: false },
          },
        },
      },
    })
    expectOpenInBatch(partial99, "extensions.osc99-kitty-notify")
    expect(
      partial99.notTested.find((entry) => entry.featureId === "extensions.osc99-kitty-notify")?.noObservable,
    ).toContain("only part of the title field")

    // Wrong field (OSC 9 text in title instead of body, OSC 99 text in body instead of title) -> Open
    const wrongField = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: {
            id: "id-9",
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "title", exact: true },
          },
        },
        "99": {
          ...base.steps["99"],
          matchedEntry: {
            id: "id-99",
            surfaceId: "surface-1",
            isRead: false,
            textMatch: { field: "body", exact: true },
          },
        },
      },
    })
    expectOpenInBatch(wrongField, "extensions.notifications")
    expectOpenInBatch(wrongField, "extensions.osc99-kitty-notify")
  })

  test("run 52991972826 (777 at 597ms, 9 at 462ms) and run 53002625104 (777 at 345ms, 9 try 1 dropped at 483ms then arrives on try 2) both grade OSC 9 Supported", async () => {
    const base = validReading()

    // Run 52991972826 numbers: 777 arrives in 597ms (postArrivalCooldownMs=2000), 9 arrives on try 1 in 462ms (no retry)
    const run5299 = await runCmuxBatch({
      ...base,
      longestArrivalMs: 597,
      requiredWaitMs: 2000,
      steps: {
        ...base.steps,
        "777": { ...base.steps["777"], arrivalMs: 597, waitedMs: 914, postArrivalCooldownMs: 2000 },
        "9": { ...base.steps["9"], arrivalMs: 462, waitedMs: 462 },
      },
    })
    expect(run5299.results.find((e) => e.featureId === "extensions.notifications")?.status).toBe("supported")
    expect(run5299.results.find((e) => e.featureId === "extensions.osc777-notify")?.status).toBe("supported")
    expect(run5299.results.find((e) => e.featureId === "extensions.osc99-kitty-notify")?.status).toBe("unsupported")

    // Run 53002625104 pattern: 777 arrives in 345ms, 9 try 1 dropped (waitedMs=2476ms, matchedEntry=null),
    // then after 2000ms quiet cooldown try 2 with fresh text arrives in 462ms -> MUST grade Supported (Yes)!
    const run5300 = await runCmuxBatch({
      ...base,
      longestArrivalMs: 462,
      requiredWaitMs: 2000,
      dismissedIds: ["id-9-retry"],
      steps: {
        ...base.steps,
        "777": { ...base.steps["777"], arrivalMs: 345, waitedMs: 483, postArrivalCooldownMs: 2000 },
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2476,
          totalWaitedMs: 4938,
          retry: {
            sequence: "\x1b]9;nonce-9-retry\x07",
            nonce: "nonce-9-retry",
            cooldownWaitedMs: 2000,
            positionAnswered: true,
            beforeCount: 1,
            afterCount: 1,
            matchedEntry: {
              id: "id-9-retry",
              surfaceId: "surface-1",
              isRead: false,
              textMatch: { field: "body", exact: true },
            },
            arrivalMs: 462,
            waitedMs: 462,
            totalWaitedMs: 462,
            otherNewEntries: 0,
          },
        },
      },
    })
    expect(run5300.results.find((e) => e.featureId === "extensions.notifications")?.status).toBe("supported")
    expect(run5300.observations.find((e) => e.featureId === "extensions.notifications")?.note).toContain("on retry")
    expect(run5300.results.find((e) => e.featureId === "extensions.osc777-notify")?.status).toBe("supported")
    expect(run5300.results.find((e) => e.featureId === "extensions.osc99-kitty-notify")?.status).toBe("unsupported")
  })

  test("OSC 9 grades Unsupported ONLY when both tries bring nothing after >= 2000ms cooldown AND 777 arrived", async () => {
    const base = validReading()
    const silentRetry9 = {
      sequence: "\x1b]9;nonce-9-retry\x07",
      nonce: "nonce-9-retry",
      cooldownWaitedMs: 2000,
      positionAnswered: true,
      beforeCount: 1,
      afterCount: 1,
      matchedEntry: null,
      arrivalMs: null,
      waitedMs: 2000,
      totalWaitedMs: 2000,
      otherNewEntries: 0,
    }
    const bothSilentWith777 = await runCmuxBatch({
      ...base,
      dismissedIds: ["id-777"],
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
          retry: silentRetry9,
        },
      },
    })
    expect(bothSilentWith777.results.find((e) => e.featureId === "extensions.notifications")?.status).toBe(
      "unsupported",
    )
    // OSC 99 requires BOTH OSC 9 and OSC 777 to arrive before deciding No
    expectOpenInBatch(bothSilentWith777, "extensions.osc99-kitty-notify")

    // Safeguard: both tries of OSC 9 silent with valid retry, but OSC 777 did NOT arrive -> Open (never No)
    const silent777WithValidRetry9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "777": {
          ...base.steps["777"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
        },
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
          retry: silentRetry9,
        },
      },
    })
    expectOpenInBatch(silent777WithValidRetry9, "extensions.notifications")
    expectOpenInBatch(silent777WithValidRetry9, "extensions.osc99-kitty-notify")

    // Safeguard: missing retry on silent 9 -> Open
    const missingRetry9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 2000,
        },
      },
    })
    expectOpenInBatch(missingRetry9, "extensions.notifications")

    // Safeguard: short cooldownWaitedMs (< 2000ms) on silent 9 retry -> Open
    const shortCooldown9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 5000,
          retry: { ...silentRetry9, cooldownWaitedMs: 900 },
        },
      },
    })
    expectOpenInBatch(shortCooldown9, "extensions.notifications")

    // Safeguard: retry reuses try 1 nonce on silent 9 -> Open
    const reusedNonce9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
          retry: { ...silentRetry9, sequence: base.steps["9"].sequence, nonce: base.steps["9"].nonce },
        },
      },
    })
    expectOpenInBatch(reusedNonce9, "extensions.notifications")

    // Safeguard: retry reuses try 1 nonce even when matched -> Open (never Yes)
    const reusedNonceMatched9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
          retry: {
            ...silentRetry9,
            sequence: base.steps["9"].sequence,
            nonce: base.steps["9"].nonce,
            matchedEntry: {
              id: "id-9-reused",
              surfaceId: "surface-1",
              isRead: false,
              textMatch: { field: "body", exact: true },
            },
            arrivalMs: 100,
          },
        },
      },
    })
    expectOpenInBatch(reusedNonceMatched9, "extensions.notifications")

    // Safeguard: otherNewEntries > 0 on silent 9 retry -> Open
    const otherNewOnRetry9 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "9": {
          ...base.steps["9"],
          matchedEntry: null,
          arrivalMs: null,
          waitedMs: 2000,
          totalWaitedMs: 6000,
          retry: { ...silentRetry9, otherNewEntries: 1 },
        },
      },
    })
    expectOpenInBatch(otherNewOnRetry9, "extensions.notifications")

    // Safeguard: missing retry or reused notification id on silent OSC 99 -> Open
    const missingRetry99 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": { ...base.steps["99"], retry: undefined },
      },
    })
    expectOpenInBatch(missingRetry99, "extensions.osc99-kitty-notify")

    const reusedIdRetry99 = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99": {
          ...base.steps["99"],
          retry: {
            ...base.steps["99"].retry!,
            sequence: "\x1b]99;i=ti99-abc:d=1:p=title;nonce-99-retry\x1b\\",
          },
        },
      },
    })
    expectOpenInBatch(reusedIdRetry99, "extensions.osc99-kitty-notify")
  })

  test("fourth OSC 99 form (99-title-body): Yes by this form alone, all four silent = No (both through parseObservation), half entry = Open, unmatched dismissed = Open", async () => {
    const parseOsc99 = (
      batch: Awaited<ReturnType<typeof runProbeBatch>>,
      expectedOutcome: "supported" | "unsupported",
    ) => {
      const featureId = "extensions.osc99-kitty-notify"
      const row = batch.results.find((e) => e.featureId === featureId)
      expect(row?.status).toBe(expectedOutcome)
      const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === featureId)
      expect(assertions).toHaveLength(1)
      const parsed = parseObservation(
        {
          featureId,
          outcome: expectedOutcome,
          assertionType: row!.assertionType,
          rawReplyRef: row!.rawReplyRef,
          ...(row!.note !== undefined && { note: row!.note }),
        },
        "cmux-notifications-batch.test",
        new Set([featureId]),
        batch.rawReplies,
        assertions,
        batch.screenshotRefs,
        batch.textSnapshotRefs,
        4,
      )
      expect(parsed.outcome).toBe(expectedOutcome)
      expect(parsed.assertionType).toBe("notification")
      expect(() =>
        validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "term", "cmux-notifications-batch.test"),
      ).not.toThrow()
    }

    // 1) Yes by 99-title-body alone while title-only 99 was silent on both tries -> exact required note + passes parseObservation
    const cfg: CmuxConfigObservation = { read: "present", sha256: "e".repeat(64) }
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
    const replaceOnSurface = (entry: (typeof list)[number]) => {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]!.surface_id === entry.surface_id) list.splice(i, 1)
      }
      list.push(entry)
    }
    const titleBodyOnlyReading = await lookAtCmuxNotifications({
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
      randomId: () => `tb-${uuid++}`,
      pollMs: 50,
      sendAndConfirm: async (seq) => {
        const titleBody = /^\x1b\]99;i=([^:;]+):d=0:p=title;(.+?)\x1b\\\x1b\]99;i=\1:p=body;(.+?)\x1b\\$/.exec(seq)
        if (titleBody) {
          replaceOnSurface({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: titleBody[2]!,
            subtitle: "",
            body: titleBody[3]!,
            created_at: "2026-12-31T17:50:00Z",
          })
        } else if (seq.startsWith("\x1b]777;notify;")) {
          const payload = seq.slice("\x1b]777;notify;".length, -1)
          const sep = payload.indexOf(";")
          replaceOnSurface({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: payload.slice(0, sep),
            subtitle: "",
            body: payload.slice(sep + 1),
            created_at: "2026-12-31T17:50:00Z",
          })
        } else if (seq.startsWith("\x1b]9;")) {
          replaceOnSurface({
            id: `n-${notifId++}`,
            workspace_id: "ws-1",
            surface_id: "surface-1",
            is_read: false,
            title: "",
            subtitle: "",
            body: seq.slice("\x1b]9;".length, -1),
            created_at: "2026-12-31T17:50:00Z",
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
    const yesBatch = await runCmuxBatch(titleBodyOnlyReading)
    parseOsc99(yesBatch, "supported")
    expect(yesBatch.observations.find((e) => e.featureId === "extensions.osc99-kitty-notify")?.note).toBe(
      CMUX_TITLE_BODY_OSC99_ONLY_NOTE,
    )

    // 2) All four OSC 99 forms silent on both tries + both OSC 9 and OSC 777 arrived -> No, passes parseObservation
    const base = validReading()
    const noBatch = await runCmuxBatch(base)
    parseOsc99(noBatch, "unsupported")

    // 3) Half an entry on 99-title-body (only title or only body) -> Open (never Yes, never No)
    const onlyTitleBatch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-title-body": {
          ...base.steps["99-title-body"],
          matchedEntry: {
            id: "id-tb-half-title",
            surfaceId: "surface-1",
            isRead: false,
            titleMatch: { field: "title", exact: true },
            textMatch: null,
          },
        },
      },
    })
    expectOpenInBatch(onlyTitleBatch, "extensions.osc99-kitty-notify")

    const onlyBodyBatch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-title-body": {
          ...base.steps["99-title-body"],
          matchedEntry: {
            id: "id-tb-half-body",
            surfaceId: "surface-1",
            isRead: false,
            titleMatch: null,
            textMatch: { field: "body", exact: true },
          },
        },
      },
    })
    expectOpenInBatch(onlyBodyBatch, "extensions.osc99-kitty-notify")

    // 4) A dismissed entry without a recorded match -> Open (never No)
    const unmatchedDismissedBatch = await runCmuxBatch({
      ...base,
      dismissedIds: ["id-9", "id-unrecorded-late"],
    })
    expectOpenInBatch(unmatchedDismissedBatch, "extensions.osc99-kitty-notify")

    // 5) Mismatched id between title and body chunks on 99-title-body -> Open
    const mismatchedIdBatch = await runCmuxBatch({
      ...base,
      steps: {
        ...base.steps,
        "99-title-body": {
          ...base.steps["99-title-body"],
          sequence:
            "\x1b]99;i=ti99tb-a:d=0:p=title;title-99tb\x1b\\" +
            "\x1b]99;i=ti99tb-b:p=body;body-99tb\x1b\\",
        },
      },
    })
    expectOpenInBatch(mismatchedIdBatch, "extensions.osc99-kitty-notify")
  })
})
