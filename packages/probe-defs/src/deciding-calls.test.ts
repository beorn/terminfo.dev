/**
 * @failure A check stores a step the test typed in by hand, or a step from a log its reply doesn't name; or what a
 *   verdict compared leaks into the stored run.
 * @level l1
 * @consumer Both collectors and the offline replay, which store every check through these two functions (#48558).
 * @testonly none
 */
import { createCallLog, readCallLog, withCallLog } from "../../viprobe/src/index.ts"
import { expect, test } from "vitest"
import { callLogKey, DECIDED_ON, decidedOn, storedAssertion, withDecidingCalls } from "./deciding-calls.ts"
import { cellWidthTransition, parserStateResult } from "./helpers.ts"
import { underlineColourIndexedCaptureResult } from "./sgr-colour-capture.ts"
import type { CaptureRequest, ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

const MOVE = "\x1b[5C"

/** Replay one small measurement: a cursor reading before the command and an equal one after it. */
function measure() {
  const terminal = { feed: (_text: string) => {}, getCursor: () => ({ x: 5, y: 0 }) }
  const probe = (ctx: typeof terminal) => {
    const before = ctx.getCursor()
    ctx.feed(MOVE)
    ctx.feed("\x1b[24;1H")
    return { before, after: ctx.getCursor() }
  }
  const log = createCallLog()
  const live = withCallLog(terminal, { mode: "record", log })
  probe(live.context)
  live.finish()
  const replay = withCallLog<typeof terminal>(null, {
    mode: "replay",
    log: readCallLog(JSON.parse(JSON.stringify(log))),
  })
  const readings = probe(replay.context)
  replay.finish()
  return { ...readings, locate: replay.locate }
}

const moved = (read: object) => decidedOn({ sent: MOVE, read }, parserStateResult(true, "cursor at column 5", { read }))

test("what the verdict compared becomes the two recorded calls, and nothing else of it is stored", () => {
  const { after, locate } = measure()
  const [check] = withDecidingCalls(moved(after), locate).assertions!
  expect(check).toEqual({
    assertionType: "buffer_state",
    kind: "positive",
    expected: "cursor at column 5",
    observed: JSON.stringify({ read: { x: 5, y: 0 } }),
    decidingCalls: { sent: 1, read: 3 },
  })
})

test.each([
  ["the reading came before the command", (run: ReturnType<typeof measure>) => run.before],
  ["the reading is a copy the log doesn't hold", (run: ReturnType<typeof measure>) => ({ ...run.after })],
])("no calls are named when %s", (_case, reading) => {
  const run = measure()
  expect(withDecidingCalls(moved(reading(run)), run.locate).assertions![0]).not.toHaveProperty("decidingCalls")
})

test("a number typed into a test is dropped, with a log and without one", () => {
  const { after, locate } = measure()
  const result = moved(after)
  const typed = {
    ...result,
    assertions: result.assertions!.map((one) => ({ ...one, decidingCalls: { sent: 0, read: 0 } })),
  } as ProbeCallbackResult
  expect(withDecidingCalls(typed, locate).assertions![0]!.decidingCalls).toEqual({ sent: 1, read: 3 })
  expect(withDecidingCalls(typed, undefined).assertions![0]).not.toHaveProperty("decidingCalls")
})

test("a result kept as text inside another test's reply holds nothing of what its verdict compared", () => {
  const plain = parserStateResult(true, "cursor at column 5", { read: { x: 5 } })
  const handed = decidedOn({ sent: MOVE, read: { x: 5 } }, plain)
  expect(handed.assertions![0]![DECIDED_ON]).toEqual({ sent: MOVE, read: { x: 5 } })
  expect(JSON.stringify(handed)).toBe(JSON.stringify(plain))
})

test("a check without a reply names no log, so it is stored without its calls", () => {
  const { after, locate } = measure()
  const [check] = withDecidingCalls(moved(after), locate).assertions!
  expect(storedAssertion("cursor.cuf", check!, "cursor.cuf")).toMatchObject({ decidingCalls: { sent: 1, read: 3 } })
  expect(storedAssertion("cursor.cuf", check!, undefined)).not.toHaveProperty("decidingCalls")
})

test("an undecided result stays as it is, and one reading never decides two checks", () => {
  const undecided = parserStateResult(null, "cursor at column 5", {})
  expect(decidedOn({ read: {} }, undecided)).toBe(undecided)
  const [check] = moved({}).assertions!
  expect(() => decidedOn({ read: {} }, { ...undecided, assertions: [check!, check!] } as ProbeCallbackResult)).toThrow(
    "One reading decides one",
  )
})

test.each([
  ["cursor.cuf", "cursor.cuf.callLog"],
  ["cursor.cuf.callbackResponse", "cursor.cuf.callLog"],
  ["collector.repeatResponse.cursor.cuf", "collector.repeatCallLog.cursor.cuf"],
])("the reply %s belongs to the log %s", (reply, log) => {
  expect(callLogKey(reply)).toBe(log)
})

test("a colour test hands over the picture of the tested colour and its command, not a comparison picture", async () => {
  // A terminal that paints 58:5:N as it paints 38:5:N, photographed after every write.
  const writes: string[] = []
  const frames: ObservationFrame[] = []
  const context = {
    kind: "live",
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    write: (text: string) => void writes.push(text),
    queryCursorPosition: async () => ({ row: 2, col: 1 }),
    queryWithSentinelOutcome: async () => ({ match: ["", "16", "8"], reason: "reply", raw: "", rawBase64: "" }),
    capture: async ({ role, label, cells }: CaptureRequest) => {
      // The test watches the top left cell until its mark is painted, then photographs the sample.
      const cell = cells?.top === 1
      const sample = writes.findLast((text) => text.startsWith("\x1b[0m\x1b[2J")) ?? ""
      const shown = cell ? (writes.at(-1)?.split("\x1b[1;1H").at(-1) ?? "") : sample.replace("58:5", "38:5")
      const frame = {
        kind: "pixels",
        role,
        label,
        capturedAt: frames.length,
        ref: `sha256:${String(frames.length).padStart(64, "0")}`,
        regionDigest: shown,
        pixelsDigest: shown,
        regionRectangle: cell ? { x: 0, y: 0, width: 8, height: 16 } : { x: 16, y: 32, width: 32, height: 16 },
      } as unknown as ObservationFrame
      frames.push(frame)
      return frame
    },
  } as unknown as TermProbeSource
  const result = await underlineColourIndexedCaptureResult(context)
  expect(result?.observation).toMatchObject({ outcome: "supported" })
  const { [DECIDED_ON]: compared } = result!.assertions![0]!
  expect(writes).toContain(compared?.sent)
  expect(compared?.sent).toContain("\x1b[58:5:")
  expect(frames.find((frame) => frame === compared?.read)?.role).toBe("target")
})

// A width that moves is judged on every sweep, so naming the one after the set command would be wrong there.
test.each([
  ["stays, by the sweep after the set command", 80, 80, true],
  ["moves and comes back, by nothing", 132, 80, false],
  ["moves and stays there, by nothing", 132, 132, false],
] as const)("a column width that %s", (_, enabled, restored, names) => {
  const sweep = (width: 80 | 132) => ({ kind: "width" as const, width, cursor: { x: width === 80 ? 53 : 1, y: 1 } })
  const reads = {
    initial: sweep(80),
    gateBefore: sweep(80),
    enabled: sweep(enabled),
    restored: sweep(restored),
    gateAfter: sweep(restored),
    decrpm: null,
    reply18t: { initial: null, enabled: null, restored: null },
  }
  const decided = cellWidthTransition(reads, "the set command").assertions?.[0]?.[DECIDED_ON]
  expect(decided?.sent).toBe(names ? "the set command" : undefined)
  expect(decided?.read).toBe(names ? reads.enabled.cursor : undefined)
})
