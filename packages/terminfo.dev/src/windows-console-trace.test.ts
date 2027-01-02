/**
 * @failure The look at the console's own trace keeps what another console showed, leaves the trace running after a
 *   failed send, or says "not handled" about a run whose made-up command never appeared.
 * @level l1
 * @consumer the hosted Windows collector, for the classic console only.
 * @testonly none
 */
import { existsSync, writeFileSync } from "node:fs"
import { expect, test } from "vitest"
import { consoleSequences, lookAtConsoleTrace, parserTraceReading, type TraceTool } from "./windows-console-trace.ts"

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
    commands: ["133;A", "22;pointer"],
    send: async (output) => {
      sent.push(output)
      title = [...output.matchAll(/\x1b\]2;([^\x07\x1b]*)/g)].at(-1)?.[1] ?? title
    },
    readTitle: async () => title,
    readXml: () =>
      '<Event><EventData><Data Name="EventsLost">       3</Data></EventData></Event>' +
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
    known: { nonce: "n0nce", sent: "terminfo-trace-n0nce", title: "terminfo-trace-n0nce" },
    lost: 3,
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
  // Each command once with either ending, and the console has answered before the next one is sent.
  expect(sent.slice(1, 4)).toEqual([
    "\x1b]7779;n0nce\x07\x1b]7779;n0nce\x1b\\",
    "\x1b]133;A\x07\x1b]133;A\x1b\\",
    "\x1b]22;pointer\x07\x1b]22;pointer\x1b\\",
  ])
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

test("ends the link a traced OSC 8 opened, after the trace, even when a later command isn't answered", async () => {
  const osc8 = "8;;https://example.com/terminfo-osc8"
  const openLink = (sent: readonly string[]) => [...sent.join("").matchAll(/\x1b\]8;[^;]*;([^\x07\x1b]*)/g)].at(-1)?.[1]
  const answered = look({ commands: [osc8, "133;A"] })
  await answered.result
  expect(answered.sent.join("")).toContain(osc8)
  expect(openLink(answered.sent)).toBe("")

  const sent: string[] = []
  const unanswered = look({
    commands: [osc8, "133;A"],
    send: async (output) => {
      sent.push(output)
      if (output.includes("133;A")) throw new Error("no answer")
    },
  })
  await expect(unanswered.result).rejects.toThrow("no answer")
  expect(openLink(sent)).toBe("")

  expect(look({ commands: ["133;A"] }).sent.join("")).not.toContain("]8;")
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
  const seen = await result
  expect(seen.known).toEqual({ nonce: "n0nce", sent: "terminfo-trace-n0nce", title: "before" })
  expect(parserTraceReading(seen, [])).toMatchObject({ known: { effect: false } })
})

test("reads each command's verdict for either ending, as the first run wrote them", () => {
  // Run 52855124589: tracerpt writes BEL and ESC as &#191;, so ESC \\ is &#191; and a backslash.
  const xml =
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;") +
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;\\") +
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;") +
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;\\") +
    event(40, "StateMachine_Sequence_FAIL", "]133;A&#191;") +
    event(40, "StateMachine_Sequence_OK", "]9;a&amp;b&#191;") +
    event(40, "StateMachine_Sequence_FAIL", "]9;a&amp;b&#191;") +
    event(40, "StateMachine_Sequence_FAIL", "]1111&#191;")
  const known = { nonce: "n", sent: "t", title: "t" }
  const reading = parserTraceReading({ steps: {}, known, sequences: consoleSequences(xml) }, ["133;A", "9;a&b", "111"])
  expect(reading).toEqual({
    known: { body: "2;t", bel: "OK", st: "OK", effect: true },
    unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
    // One ending only, two verdicts for the same command, and another command that begins alike.
    commands: [{ body: "133;A", bel: "FAIL" }, { body: "9;a&b" }, { body: "111" }],
  })
  expect(parserTraceReading({ steps: {}, note: "why" }, [])).toEqual({
    unavailable: "no trace of the console's parser: why",
  })
})

test("reads no verdict from an event without a process", () => {
  expect(consoleSequences(event(1, "StateMachine_Sequence_OK", "a").replace("ProcessID", "Other"))).toEqual([])
})

test("Piece 71: reads BEL and ST verdicts for OSC 8 and OSC 52;c;? cleanly", () => {
  const osc8 = "8;;https://example.com/terminfo-osc8"
  const osc52 = "52;c;?"
  const xml =
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;") +
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;\\") +
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;") +
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;\\") +
    event(40, "StateMachine_Sequence_FAIL", `]${osc8}&#191;`) +
    event(40, "StateMachine_Sequence_FAIL", `]${osc8}&#191;\\`) +
    event(40, "StateMachine_Sequence_OK", `]${osc52}&#191;`) +
    event(40, "StateMachine_Sequence_OK", `]${osc52}&#191;\\`)
  const reading = parserTraceReading(
    { steps: {}, known: { nonce: "n", sent: "t", title: "t" }, sequences: consoleSequences(xml) },
    [osc8, osc52],
  )
  expect(reading).toEqual({
    known: { body: "2;t", bel: "OK", st: "OK", effect: true },
    unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
    commands: [
      { body: osc8, bel: "FAIL", st: "FAIL" },
      { body: osc52, bel: "OK", st: "OK" },
    ],
  })
})

test("Piece 133: reads BEL and ST verdicts for OSC 17/19/21/99/701/7770/7777 and 5522 cleanly", () => {
  const bodies = [
    "17;?",
    "19;?",
    "21;foreground=?",
    "99;i=terminfo:p=?;",
    "701;?",
    "7770;?",
    "7777;?",
    "5522;type=read;Lg==",
  ] as const
  const xml = [
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;"),
    event(40, "StateMachine_Sequence_OK", "]2;t&#191;\\"),
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;"),
    event(40, "StateMachine_Sequence_FAIL", "]7779;n&#191;\\"),
    ...bodies.flatMap((body) => [
      event(40, "StateMachine_Sequence_FAIL", `]${body}&#191;`),
      event(40, "StateMachine_Sequence_FAIL", `]${body}&#191;\\`),
    ]),
  ].join("")
  const reading = parserTraceReading(
    { steps: {}, known: { nonce: "n", sent: "t", title: "t" }, sequences: consoleSequences(xml) },
    bodies,
  )
  expect(reading).toEqual({
    known: { body: "2;t", bel: "OK", st: "OK", effect: true },
    unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
    commands: bodies.map((body) => ({ body, bel: "FAIL", st: "FAIL" })),
  })
})
