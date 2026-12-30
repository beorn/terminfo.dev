/**
 * @failure A stored library check names a control instead of the command it tests, or a call from the wrong log. A
 *   repeat counts its calls from 0 again, so the same number means another call there than in the first run.
 * @level l1
 * @consumer The deciding calls a result card reads from a stored library run (#48558).
 * @testonly none
 */
import { createVt100Backend } from "@termless/vt100"
import { createXtermBackend } from "@termless/xtermjs"
import { ALL_PROBES, callLogKey } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { collectBatch } from "./headless-batch.ts"

const LIBRARIES = { xtermjs: createXtermBackend, vt100: createVt100Backend }

function definition(id: string) {
  const probe = ALL_PROBES.find((one) => one.id === id)
  if (!probe?.lib) throw new Error(`missing library probe ${id}`)
  return { ...probe, lib: probe.lib }
}

/** The recorded calls of one stored log, each under its own number. */
function calls(batch: Awaited<ReturnType<typeof collectBatch>>, key: string) {
  return (JSON.parse(batch.rawReplies[key] ?? "") as { calls: { path: string; args: unknown[] }[] }).calls
}

test.each([
  // The letter the command painted. The test writes and reads a control letter in the same cell right after it.
  { library: "xtermjs", id: "sgr.bold", sent: "\x1b[1mX", read: "getCell", args: [0, 0], later: 1 },
  { library: "xtermjs", id: "cursor.move.absolute", sent: "\x1b[5;10H", read: "getCursor", args: [], later: 1 },
  // A grid is many calls. Its last cell completes the reading.
  { library: "xtermjs", id: "editing.decic", sent: "\x1b[2;3H\x1b[2'}", read: "getCell", args: [2, 7], later: 25 },
  { library: "xtermjs", id: "modes.bracketed-paste", sent: "\x1b[?2004$p", read: "queryWithSentinelOutcome", later: 0 },
  // The library's own list of what it did not understand, read right after the command.
  {
    library: "vt100",
    id: "extensions.osc7-cwd",
    sent: "\x1b]7;file://localhost/terminfo-cwd\x07",
    read: "getUnhandledSequences",
    args: [],
    later: 1,
  },
] as const)("$library $id names its command and the reading its verdict compared", async (row) => {
  const batch = await collectBatch(async () => LIBRARIES[row.library](), row.library, [definition(row.id)])
  const { rawReplyRef, decidingCalls } = batch.assertions[0]!
  const log = calls(batch, callLogKey(rawReplyRef!))
  expect(log[decidingCalls!.sent]?.args[0]).toBe(row.sent)
  expect(log[decidingCalls!.read]).toMatchObject({
    path: `context.${row.read}`,
    ...("args" in row && { args: row.args }),
  })
  expect(decidingCalls!.read - decidingCalls!.sent).toBe(row.later)
})

test("a grid test with several steps names nothing, because no step says it is the command", async () => {
  const batch = await collectBatch(async () => createXtermBackend(), "xtermjs", [definition("charsets.dec-special")])
  expect(batch.assertions).toMatchObject([{ kind: "positive", rawReplyRef: "charsets.dec-special" }])
  expect(batch.assertions[0]).not.toHaveProperty("decidingCalls")
})

test("a first run and its repeat each name the silent question by the number in their own log", async () => {
  // xterm.js answers nothing to DA3, so its row is measured again on a fresh engine. Only the first run's engine
  // carries this title, so only that run makes one call more before the question.
  const id = "device.tertiary-da"
  const probe = definition(id)
  let instance = 0
  const batch = await collectBatch(
    async () => {
      const backend = createXtermBackend()
      if (instance++ !== 1) return backend
      const init = backend.init.bind(backend)
      backend.init = (options) => {
        init(options)
        backend.feed(new TextEncoder().encode("\x1b]2;first run\x07"))
      }
      return backend
    },
    "xtermjs",
    [
      {
        ...probe,
        lib(ctx) {
          if (ctx.getTitle() === "first run") ctx.feed("\x1b[1;1H")
          return probe.lib(ctx)
        },
      },
    ],
  )
  expect(batch.assertions.map(({ rawReplyRef, decidingCalls }) => ({ rawReplyRef, decidingCalls }))).toEqual([
    { rawReplyRef: id, decidingCalls: { sent: 2, read: 2 } },
    { rawReplyRef: `collector.repeatResponse.${id}`, decidingCalls: { sent: 1, read: 1 } },
  ])
  for (const { rawReplyRef, decidingCalls } of batch.assertions) {
    const question = calls(batch, callLogKey(rawReplyRef!))[decidingCalls!.read]
    expect(question).toMatchObject({ path: "context.queryWithSentinelOutcome" })
    expect(question?.args[0]).toBe("\x1b[=c")
  }
  // The repeat's number, read in the first run's log, is the extra call.
  expect(calls(batch, callLogKey(id))[1]).toMatchObject({ path: "context.feed", args: ["\x1b[1;1H"] })
  // The repeat's own copies stand beside the first run's reply name, so they carry no number at all.
  expect(batch.rawReplies["collector.repeatPasses"]).toContain("secondAssertions")
  expect(batch.rawReplies["collector.repeatPasses"]).not.toContain("decidingCalls")
})
