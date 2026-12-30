/**
 * @failure A stored check names a call that did not decide it: another reading with the same contents, the test's own
 *   later writes, or a guess where the log allows two answers.
 * @level l0
 * @consumer The collectors' `withDecidingCalls` (#48558).
 * @testonly none
 */
import { expect, test } from "vitest"
import { createCallLog, readCallLog, withCallLog } from "../src/index.ts"

const ESC = "\x1b"

/** A small terminal: it keeps what was written and answers in objects, strings and one combined question. */
function terminal() {
  const written: string[] = []
  return {
    write(bytes: string) {
      written.push(bytes)
    },
    cursor: async () => ({ row: 1, col: 1 }),
    text: () => written.filter((bytes) => !bytes.startsWith(ESC)).join(""),
    width: async (sample: string) => sample.length,
    ask: async (question: string) => ({ reason: "reply", raw: `${question}!`, match: [`${question}!`] }),
    async matchResponse(_pattern: RegExp, send: (write: (bytes: string) => void) => void) {
      send((bytes) => written.push(bytes))
      return { raw: "answer" }
    },
  }
}

type Terminal = ReturnType<typeof terminal>

/** Record `body` on the small terminal and hand it the replay, as the collectors do. */
async function replay<Result>(body: (context: Terminal) => Promise<Result>) {
  const log = createCallLog()
  const live = withCallLog(terminal(), { mode: "record", log })
  await body(live.context)
  live.finish()
  const session = withCallLog<Terminal>(null, { mode: "replay", log: readCallLog(JSON.parse(JSON.stringify(log))) })
  const result = await body(session.context)
  session.finish()
  return { result, locate: session.locate }
}

test("an equal reading before the command is told apart from the one after it", async () => {
  const { result, locate } = await replay(async (context) => {
    const before = await context.cursor()
    context.write(`${ESC}[5C`)
    context.write(`${ESC}[24;1H`)
    const after = await context.cursor()
    return { before, after }
  })
  expect(result.before).toEqual(result.after)
  expect(locate(result.after, `${ESC}[5C`)).toEqual({ sent: 1, read: 3 })
  // The first reading came before the command, so the pair does not stand.
  expect(locate(result.before, `${ESC}[5C`)).toBeUndefined()
})

test("a question that sends and reads in one call stands there twice, and so does a part of its answer", async () => {
  const { result, locate } = await replay(async (context) => {
    context.write("seed")
    return context.ask(`${ESC}[c`)
  })
  expect(locate(result, `${ESC}[c`)).toEqual({ sent: 1, read: 1 })
  expect(locate(result)).toEqual({ sent: 1, read: 1 })
  expect(locate(result.match)).toEqual({ sent: 1, read: 1 })
})

test("a write inside the reading call counts as that call, not as a later one", async () => {
  const { result, locate } = await replay((context) => context.matchResponse(/answer/, (write) => write(`${ESC}[6n`)))
  expect(locate(result, `${ESC}[6n`)).toEqual({ sent: 0, read: 0 })
})

test("a string is named only when one call after the command returned it", async () => {
  const { result, locate } = await replay(async (context) => {
    context.write("A")
    const before = context.text()
    context.write(`${ESC}[K`)
    const after = context.text()
    context.write(`${ESC}[J`)
    const twice = [context.text(), context.text()]
    return { before, after, twice }
  })
  expect(result).toEqual({ before: "A", after: "A", twice: ["A", "A"] })
  // Four calls returned "A"; three of them came after `ESC[K`, two after `ESC[J`.
  expect(locate(result.after, `${ESC}[K`)).toBeUndefined()
  expect(locate(result.twice[1]!, `${ESC}[J`)).toBeUndefined()

  const single = await replay(async (context) => {
    context.write("A")
    context.text()
    context.write(`${ESC}[K`)
    return context.text()
  })
  expect(single.locate(single.result, `${ESC}[K`)).toEqual({ sent: 2, read: 3 })
})

test("a number is named by the call that measured this sample, unless a later call gave the same one", async () => {
  const { result, locate } = await replay(async (context) => ({
    control: await context.width("AA"),
    sample: await context.width("éa"),
    again: await context.width("BB"),
    last: await context.width("ab"),
  }))
  expect(result).toEqual({ control: 2, sample: 2, again: 2, last: 2 })
  expect(locate(result.last, "ab")).toEqual({ sent: 3, read: 3 })
  expect(locate(result.sample, "éa")).toBeUndefined()
  expect(locate(3, "ab")).toBeUndefined()
})

test("a copy, an unknown command and a live session name nothing", async () => {
  const { result, locate } = await replay(async (context) => {
    context.write(`${ESC}[5C`)
    return context.cursor()
  })
  expect(locate({ ...result }, `${ESC}[5C`)).toBeUndefined()
  expect(locate(result, `${ESC}[6C`)).toBeUndefined()
  const live = withCallLog(terminal(), { mode: "record", log: createCallLog() })
  expect(() => (live as unknown as { locate: typeof locate }).locate(result)).toThrow("Only a replay")
})
