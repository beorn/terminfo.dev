/**
 * @failure The look at the console's own trace keeps what another console showed, leaves the trace running after a
 *   failed send, or says "not handled" about a run whose made-up command never appeared.
 * @level l1
 * @consumer the hosted Windows collector, for the classic console only.
 * @testonly none
 */
import { existsSync, writeFileSync } from "node:fs"
import { expect, test } from "vitest"
import { consoleSequences, lookAtConsoleTrace, type TraceTool } from "./windows-console-trace.ts"

const event = (pid: number, name: string, text: string) =>
  `<Event xmlns="x"><System><Execution ProcessID="${pid}" ThreadID="7"/></System>` +
  `<EventData><Data Name="_sequenceTrace.c_str()">${text}</Data></EventData>` +
  `<RenderingInfo Culture="en-US"><Task>${name}</Task></RenderingInfo></Event>`

function look(overrides: Partial<Parameters<typeof lookAtConsoleTrace>[0]> = {}, fails?: string) {
  const calls: string[] = []
  const sent: string[] = []
  const files: string[] = []
  let title = "before"
  const tool: TraceTool = (command, args) => {
    calls.push([command, ...args].join(" "))
    // Windows' tools leave the raw trace behind, with every console's text in it.
    const file = args[args.indexOf("-o") + 1]!
    if (args.includes("-o")) {
      files.push(file)
      writeFileSync(file, "somebody else's")
    }
    return calls.at(-1)!.startsWith(fails ?? "none")
      ? { status: 5, output: "Access is denied." }
      : { status: 0, output: "" }
  }
  const result = lookAtConsoleTrace({
    nonce: "n0nce",
    ids: ["extensions.osc133-a", "extensions.osc8"],
    send: async (output) => {
      sent.push(output)
      title = [...output.matchAll(/\x1b\]2;([^\x07\x1b]*)/g)].at(-1)?.[1] ?? title
    },
    readTitle: async () => title,
    readXml: () =>
      event(40, "StateMachine_Sequence_FAIL", "]7779;n0nce") +
      event(41, "StateMachine_Sequence_OK", "somebody else's") +
      event(40, "StateMachine_Action", "OscDispatch") +
      event(40, "StateMachine_Sequence_OK", "]2;terminfo-trace-n0nce"),
    tool,
    ...overrides,
  })
  return { result, calls, sent, files, title: () => title }
}

test("keeps the verdicts of the console that showed this run's made-up command, and no other", async () => {
  const { result, calls, sent, files, title } = look()
  expect(await result).toEqual({
    steps: { start: "0", stop: "0", read: "0" },
    known: { sent: "terminfo-trace-n0nce", title: "terminfo-trace-n0nce" },
    pid: 40,
    sequences: [
      { pid: 40, handled: false, text: "]7779;n0nce" },
      { pid: 40, handled: true, text: "]2;terminfo-trace-n0nce" },
    ],
    others: { 41: 1 },
  })
  expect(calls.map((call) => call.split(" ")[0])).toEqual(["logman.exe", "logman.exe", "tracerpt.exe"])
  expect(calls[1]).toContain("stop")
  expect(files.map((file) => [file.split(".").at(-1), existsSync(file)])).toEqual([
    ["etl", false],
    ["xml", false],
  ])
  // Each command once with either ending, and only those that were chosen and have no other reading.
  expect(sent[1]).toBe("\x1b]7779;n0nce\x07\x1b]7779;n0nce\x1b\\\x1b]133;A\x07\x1b]133;A\x1b\\")
  expect(title()).toBe("before")
})

test("keeps nothing when no console shows the made-up command", async () => {
  const { result } = look({ readXml: () => event(41, "StateMachine_Sequence_OK", "somebody else's") })
  const seen = await result
  expect(seen.note).toBe("this run's made-up command is in none of 1 sequences, 1 events")
  expect(JSON.stringify(seen)).not.toContain("somebody")
  // What the events look like stays, so that a reader can be fitted to them.
  expect(seen.shape).toContain('<Data Name="_sequenceTrace.c_str()">15</Data>')
  expect(seen.shape).toContain("<Task>StateMachine_Sequence_OK</Task>")
})

test("sends nothing when the trace can't start, and names the reason", async () => {
  const { result, sent, calls } = look({}, "logman.exe start")
  expect(await result).toEqual({
    steps: { start: "5: Access is denied.", stop: "0" },
    note: "the trace could not be started",
  })
  expect(sent).toEqual([])
  expect(calls).toHaveLength(2)
})

test("says so when the trace can't be read", async () => {
  const { result } = look({}, "tracerpt.exe")
  expect(await result).toMatchObject({ steps: { read: "5: Access is denied." }, note: "the trace could not be read" })
})

test("stops the trace even when the console doesn't answer", async () => {
  const { result, calls, files } = look({ send: () => Promise.reject(new Error("no answer")) })
  await expect(result).rejects.toThrow("no answer")
  expect(calls.some((call) => call.startsWith("logman.exe stop"))).toBe(true)
  expect(files.map((file) => existsSync(file))).toEqual([false])
})

test("records the title Windows shows when the known command had no effect", async () => {
  const { result } = look({ readTitle: async () => "before" })
  expect((await result).known).toEqual({ sent: "terminfo-trace-n0nce", title: "before" })
})

test("reads no verdict from an event without a process", () => {
  expect(consoleSequences(event(1, "StateMachine_Sequence_OK", "a").replace("ProcessID", "Other"))).toEqual([])
})
