/**
 * @failure A desktop notification that comes late on a busy machine, or a notification record that has stopped, reads
 *   as "this terminal sends no notifications" (#34529).
 * @level l1
 * @consumer the app arms of extensions.notifications, extensions.osc777-notify and extensions.osc99-kitty-notify
 * @testonly none
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import type { NotificationFixture, TerminalQueryOutcome, TermProbeSource } from "./types.ts"

/** How long the collector waits for the answer to a position question (tty.ts `query`). */
const POSITION_LIMIT_MS = 1000
const STOPPED = "the owned recorder did not see the control"

/** One run, in milliseconds after the notification command was written. */
type Run = {
  /** The terminal reads the command, and answers the position question behind it. */
  reads: number
  /** Its notification reaches the record. Left out, it never sends one. */
  notifies?: number
  /** The record stops. Its first controls arrived before the command, so they don't show it. */
  recordStops?: number
  insideMultiplexer?: true
  /** The terminal around the multiplexer answers the OSC 99 question, after the multiplexer's own answer to the marker. */
  outerAnswers?: true
  /** The run has no desktop of its own that could see a notification. */
  unobserved?: true
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function terminal(run: Run) {
  let writtenAt = 0
  let nonce = ""
  const since = () => Date.now() - writtenAt
  const stopped = () => run.recordStops !== undefined && since() >= run.recordStops
  const recorded = (at: number) => at <= since() && !(run.recordStops !== undefined && at >= run.recordStops)
  const fixture: NotificationFixture = {
    control: { nonce: "control", id: 1 },
    recordPath: "/run/notify.jsonl",
    deadlineMs: 1000,
    terminalBus: { state: "same", reason: "" },
    terminalSideControl: { nonce: "terminal control", id: 2, latencyMs: 5 },
    profile: { state: "default", reason: "" },
    cursor: () => 0,
    readSince: () => ({
      entries:
        run.notifies !== undefined && recorded(run.notifies)
          ? [{ id: 3, appName: "terminal", summary: nonce, body: nonce }]
          : [],
      problems: [],
    }),
    closingControl: async () => {
      await sleep(5)
      return stopped() ? { refusal: STOPPED } : { nonce: "closing control", id: 4, latencyMs: 5 }
    },
  }
  const source = {
    ...(run.insideMultiplexer && { insideMultiplexer: true }),
    now: () => Date.now(),
    randomUUID: () => globalThis.crypto.randomUUID(),
    write: (bytes: string) => {
      writtenAt = Date.now()
      nonce = /terminfo-notify-[-0-9a-f]+/.exec(bytes)?.[0] ?? ""
    },
    queryCursorPosition: async () => {
      await sleep(Math.min(run.reads, POSITION_LIMIT_MS))
      return run.reads <= POSITION_LIMIT_MS ? { row: 1, col: 1 } : null
    },
    queryWithSentinelOutcome: async (_question: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const id = /i=([^:]+):p=\\\?/.exec(pattern.source)?.[1]
      if (run.outerAnswers && id) {
        const raw = `\x1b[?62c\x1b]99;i=${id}:p=?;p=title,body\x1b\\`
        return {
          match: pattern.exec(raw),
          reason: "reply",
          raw,
          rawBase64: btoa(raw),
          sentinel: { atMs: 0, graceMs: 250 },
        }
      }
      return {
        match: null,
        reason: "sentinel",
        raw: "\x1b[?62c",
        rawBase64: btoa("\x1b[?62c"),
      }
    },
    input: {
      focusRoundTrip: async (work?: (readFocus: () => Promise<string>) => Promise<void>) => {
        await work?.(async () => "helper")
        return { ownedWindowId: "owned", helperWindowId: "helper", focusedWindowIds: ["owned", "helper", "owned"] }
      },
    },
    ...(!run.unobserved && {
      withNotificationObserver: async (work: Parameters<NonNullable<TermProbeSource["withNotificationObserver"]>>[0]) =>
        work(fixture),
    }),
  }
  return source as unknown as TermProbeSource
}

async function result(id: string, run: Run) {
  const reading = Promise.resolve(extensionsProbes.find((definition) => definition.id === id)!.term!(terminal(run)))
  await vi.runAllTimersAsync()
  const graded = await reading
  const [row] = graded.tests ?? []
  return { status: row?.status ?? graded.observation?.outcome, text: row?.reason ?? graded.note }
}

const ROWS = ["extensions.notifications", "extensions.osc777-notify", "extensions.osc99-kitty-notify"]

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test.each(ROWS)("%s: a terminal that read the command and stayed silent doesn't have it", async (id) => {
  expect(await result(id, { reads: 10 })).toEqual({
    status: "unsupported",
    text: expect.stringContaining("after the terminal had read it"),
  })
})

test.each(ROWS)("%s: a busy terminal gets its full second from the moment it read the command", async (id) => {
  expect((await result(id, { reads: 900, notifies: 1200 })).status).toBe("supported")
})

test.each(ROWS)("%s: an answer that comes too late leaves the row open", async (id) => {
  const late = await result(id, { reads: 1500, notifies: 2700 })
  expect(late.status).toBe("probe-todo")
  expect(late.text).toContain("didn't answer the position question")
})

test.each(ROWS)("%s: a record that stopped after its first controls leaves the row open", async (id) => {
  expect(await result(id, { reads: 10, notifies: 200, recordStops: 100 })).toEqual({
    status: "probe-todo",
    text: STOPPED,
  })
})

test("a notification that is there before the last control still counts", async () => {
  expect((await result(ROWS[0]!, { reads: 10, notifies: 1012 })).status).toBe("supported")
})

test("a notification counts even when the terminal answers no position question", async () => {
  expect((await result(ROWS[0]!, { reads: 1500, notifies: 1600 })).status).toBe("supported")
})

test("inside a multiplexer the text says who had read the command", async () => {
  expect((await result(ROWS[0]!, { reads: 10, insideMultiplexer: true })).text).toContain(
    "after the multiplexer had read it",
  )
})

// @failure Kitty's answer to the OSC 99 question ends the row, so nobody looks whether Zellij delivers one (#34529).
test("inside a multiplexer the notification decides OSC 99, not the outer terminal's answer", async () => {
  const mux = { insideMultiplexer: true, outerAnswers: true, reads: 10 } as const
  expect((await result(ROWS[2]!, { ...mux, notifies: 50 })).status).toBe("supported")
  expect(await result(ROWS[2]!, mux)).toEqual({
    status: "unsupported",
    text: expect.stringContaining("after the multiplexer had read it"),
  })
  // With nobody watching the desktop, the outer terminal's answer still says nothing about the multiplexer.
  const open = terminal({ ...mux, unobserved: true })
  const graded = await extensionsProbes.find((definition) => definition.id === ROWS[2])!.term!(open)
  expect(graded.observation).toBeUndefined()
  expect(JSON.stringify(graded)).toContain("so it came from the terminal around it")
})
