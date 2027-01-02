/**
 * @failure The look at the console's own trace keeps what another console showed, leaves the trace running after a
 *   failed send, or says "not handled" about a run whose made-up command never appeared.
 * @level l1
 * @consumer the hosted Windows collector, for the classic console only.
 * @testonly none
 */
import { existsSync, writeFileSync } from "node:fs"
import { expect, test } from "vitest"
import type { ProbeDefinition, TermProbeSource } from "@terminfo/probe-defs"
import { BARE_NUMBER_IGNORED, NOT_HANDLED, gradeParserTrace, withConsoleFacts } from "../../probe-defs/src/console-facts.ts"
import { declaredUntestableResult, isDeclaredUntestable } from "../../probe-defs/src/helpers.ts"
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

test("Piece 139 C: real run 53335887097 conhost bare-number traces stay Open without bare 7779 control, and grade No only with matching bare 7779 control, handled title, and lost === 0", async () => {
  // Exact real lines from ops-53335887097/apps/win32-conhost-53335887097-1/run.json (pid 5340, lost 0):
  // bare OSC 113/114/117/119 left NO `]113` line — only `{ pid: 5340, handled: true, text: "\\" }` from ESC \.
  const run53335887097Nonce = "35b9d0e86520cb5b32381711c7e727dd"
  const run53335887097Sequences = [
    { pid: 5340, handled: true, text: `]2;terminfo-trace-${run53335887097Nonce}\xbf` },
    { pid: 5340, handled: true, text: `]2;terminfo-trace-${run53335887097Nonce}\xbf\\` },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
    { pid: 5340, handled: false, text: `]7779;${run53335887097Nonce}\xbf` },
    { pid: 5340, handled: false, text: `]7779;${run53335887097Nonce}\xbf\\` },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
    { pid: 5340, handled: true, text: "\\" },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
    { pid: 5340, handled: true, text: "\\" },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
    { pid: 5340, handled: true, text: "\\" },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
    { pid: 5340, handled: true, text: "\\" },
    { pid: 5340, handled: true, text: "[6n" },
    { pid: 5340, handled: true, text: "[c" },
  ] as const

  // 1. Run 53335887097 verbatim (no bare 7779 control) -> Open, and through withConsoleFacts never untestable.
  const withoutBareControl = parserTraceReading(
    {
      steps: { start: "0", stop: "0", read: "0" },
      known: {
        nonce: run53335887097Nonce,
        sent: `terminfo-trace-${run53335887097Nonce}`,
        title: `terminfo-trace-${run53335887097Nonce}`,
      },
      lost: 0,
      pid: 5340,
      sequences: run53335887097Sequences,
    },
    ["113"],
  )
  const gradedWithoutControl = gradeParserTrace(withoutBareControl)
  expect(gradedWithoutControl.observation?.outcome).not.toBe("unsupported")
  expect(gradedWithoutControl.notTested?.noObservable).toContain("made-up bare-number control OSC 7779")

  const untestableOwnProbe = {
    id: "extensions.osc113-reset-pointer-fg",
    term: async () =>
      declaredUntestableResult(
        "Untestable (no setup): OSC 13/14/17/19 colour setup does not work on this app, so this command has nothing to act on.",
        { colorSetup: false },
      ),
  } as unknown as ProbeDefinition
  const wrapped113 = withConsoleFacts(untestableOwnProbe)
  const openNotUntestable = await wrapped113.term!({
    readParserTrace: async () => withoutBareControl,
  } as unknown as TermProbeSource)
  expect(isDeclaredUntestable(openNotUntestable)).toBe(false)
  expect(openNotUntestable.notTested?.noObservable).toContain("made-up bare-number control OSC 7779")

  // 2. Full lookAtConsoleTrace with bare-number commands 113/114/117/119: emits fenced bare 7779 control
  // and simulates conhost's exact run 53335887097 behavior (`StateMachine_Sequence_OK` `"\\"` for each bare ESC \).
  const bareBodies = ["113", "114", "117", "119"] as const
  const xmlEvents: string[] = []
  const sentChunks: string[] = []
  const { result } = look({
    nonce: run53335887097Nonce,
    commands: [...bareBodies],
    send: async (output) => {
      sentChunks.push(output)
      // Simulate real conhost 10.0.26100.34029 parser tracing:
      // - OSC with `;` emits StateMachine_Sequence_OK (OSC 2) or FAIL (OSC 7779;...)
      // - bare-number OSC (no `;`) emits nothing for BEL and StateMachine_Sequence_OK `\\` for ESC \
      for (const m of output.matchAll(/\x1b\]([^\x07\x1b]*)(\x07|\x1b\\)/g)) {
        const body = m[1]!
        const end = m[2]! === "\x07" ? "&#191;" : "&#191;\\"
        if (body.includes(";")) {
          const task = body.startsWith("2;") ? "StateMachine_Sequence_OK" : "StateMachine_Sequence_FAIL"
          xmlEvents.push(event(5340, task, `]${body}${end}`))
        } else if (m[2] === "\x1b\\") {
          xmlEvents.push(event(5340, "StateMachine_Sequence_OK", "\\"))
        }
      }
      xmlEvents.push(event(5340, "StateMachine_Sequence_OK", "[6n"))
      xmlEvents.push(event(5340, "StateMachine_Sequence_OK", "[c"))
    },
    readTitle: async () => `terminfo-trace-${run53335887097Nonce}`,
    readXml: () => '<Event><EventData><Data Name="EventsLost">0</Data></EventData></Event>' + xmlEvents.join(""),
  })
  const tracedLook = await result
  expect(sentChunks.some((chunk) => chunk.includes("\x1b]7779\x07\x1b]7779\x1b\\"))).toBe(true)
  expect(tracedLook.bareSlots?.control).toBeDefined()

  for (const body of bareBodies) {
    const reading = parserTraceReading(tracedLook, [body])
    const graded = gradeParserTrace(reading)
    expect(graded.observation?.outcome, body).toBe("unsupported")
    expect(graded.note, body).toBe(BARE_NUMBER_IGNORED)
    expect(graded.note, body).not.toBe(NOT_HANDLED)
  }

  // 3. Negative gates: every contradiction, loss, missing control, wrong shape, or extra entry stays Open.
  // Direct FAIL on 113 contradicts classic conhost's bare-number drop -> Open (both with lost === 0 and lost > 0).
  const directFailSequences = [
    ...tracedLook.sequences!,
    { pid: 5340, handled: false, text: "]113\xbf" },
    { pid: 5340, handled: false, text: "]113\xbf\\" },
  ]
  const directFailNoLoss = gradeParserTrace(
    parserTraceReading({ ...tracedLook, lost: 0, sequences: directFailSequences }, ["113"]),
  )
  expect(directFailNoLoss.observation?.outcome).not.toBe("unsupported")
  expect(directFailNoLoss.notTested?.noObservable).toContain("contradicting classic conhost")

  const directFailWithLoss = gradeParserTrace(
    parserTraceReading({ ...tracedLook, lost: 1, sequences: directFailSequences }, ["113"]),
  )
  expect(directFailWithLoss.observation?.outcome).not.toBe("unsupported")
  expect(directFailWithLoss.notTested?.noObservable).toContain("contradicting classic conhost")

  // Direct OK on 113 also contradicts classic conhost -> Open (and does not keep declared untestable).
  const directOkEntries = [
    { pid: 5340, handled: true, text: "]113\xbf" },
    { pid: 5340, handled: true, text: "]113\xbf\\" },
  ] as const
  const directOkReading = parserTraceReading(
    {
      ...tracedLook,
      lost: 0,
      sequences: [...tracedLook.sequences!, ...directOkEntries],
    },
    ["113"],
  )
  expect(gradeParserTrace(directOkReading).observation?.outcome).not.toBe("unsupported")
  const directOkWrapped = await wrapped113.term!({
    readParserTrace: async () => directOkReading,
  } as unknown as TermProbeSource)
  expect(isDeclaredUntestable(directOkWrapped)).toBe(false)

  // Conflicting direct OK + FAIL for both endings (directFailSequences + directOkEntries) -> slot not used, Open.
  const conflictingBothReading = parserTraceReading(
    {
      ...tracedLook,
      lost: 0,
      sequences: [...directFailSequences, ...directOkEntries],
    },
    ["113"],
  )
  expect("unavailable" in conflictingBothReading ? undefined : conflictingBothReading.commands[0]?.trace).toBeUndefined()
  expect(gradeParserTrace(conflictingBothReading).observation?.outcome).not.toBe("unsupported")
  const conflictingBothWrapped = await wrapped113.term!({
    readParserTrace: async () => conflictingBothReading,
  } as unknown as TermProbeSource)
  expect(isDeclaredUntestable(conflictingBothWrapped)).toBe(false)

  // Conflicting direct OK + FAIL for just one ending (the other ending missing) -> slot not used, Open.
  for (const ending of ["\xbf", "\xbf\\"] as const) {
    const conflictingOneReading = parserTraceReading(
      {
        ...tracedLook,
        lost: 0,
        sequences: [
          ...tracedLook.sequences!,
          { pid: 5340, handled: true, text: `]113${ending}` },
          { pid: 5340, handled: false, text: `]113${ending}` },
        ],
      },
      ["113"],
    )
    expect("unavailable" in conflictingOneReading ? undefined : conflictingOneReading.commands[0]?.trace).toBeUndefined()
    expect(gradeParserTrace(conflictingOneReading).observation?.outcome).not.toBe("unsupported")
  }

  // Any direct "]113" entry without a standard ending ("]113", "]113;x") skips the slot -> Open;
  // a longer number like "]1130..." does NOT count as 113 and still grades Unsupported.
  for (const unexpectedDirect of ["]113", "]113;x"] as const) {
    const unexpectedReading = parserTraceReading(
      {
        ...tracedLook,
        lost: 0,
        sequences: [...tracedLook.sequences!, { pid: 5340, handled: false, text: unexpectedDirect }],
      },
      ["113"],
    )
    expect("unavailable" in unexpectedReading ? undefined : unexpectedReading.commands[0]?.trace).toBeUndefined()
    expect(gradeParserTrace(unexpectedReading).observation?.outcome, unexpectedDirect).not.toBe("unsupported")
  }
  const longerNumberReading = parserTraceReading(
    {
      ...tracedLook,
      lost: 0,
      sequences: [...tracedLook.sequences!, { pid: 5340, handled: false, text: "]1130\xbf" }],
    },
    ["113"],
  )
  const longerNumberGraded = gradeParserTrace(longerNumberReading)
  expect(longerNumberGraded.observation?.outcome).toBe("unsupported")
  expect(longerNumberGraded.note).toBe(BARE_NUMBER_IGNORED)

  // Loss 1 and loss unknown -> Open.
  const lostOne = gradeParserTrace(parserTraceReading({ ...tracedLook, lost: 1 }, ["113"]))
  expect(lostOne.observation?.outcome).not.toBe("unsupported")
  expect(lostOne.notTested?.noObservable).toContain("lost 1 events")

  const lostMissing = gradeParserTrace(parserTraceReading({ ...tracedLook, lost: undefined }, ["113"]))
  expect(lostMissing.observation?.outcome).not.toBe("unsupported")
  expect(lostMissing.notTested?.noObservable).toContain("lost-event count")

  // Missing made-up 7779;<nonce> FAIL control -> Open.
  const noUnknownSemis = gradeParserTrace(
    parserTraceReading(
      {
        ...tracedLook,
        sequences: tracedLook.sequences!.filter((seq) => !seq.text.startsWith(`]7779;${run53335887097Nonce}\xbf`)),
      },
      ["113"],
    ),
  )
  expect(noUnknownSemis.observation?.outcome).not.toBe("unsupported")
  expect(noUnknownSemis.notTested?.noObservable).toContain("made-up command")

  // Title not in effect -> Open.
  const titleNoEffect = gradeParserTrace(
    parserTraceReading({ ...tracedLook, known: { ...tracedLook.known!, title: "other" } }, ["113"]),
  )
  expect(titleNoEffect.observation?.outcome).not.toBe("unsupported")
  expect(titleNoEffect.notTested?.noObservable).toContain("handled and in effect")

  // Two equal but different entries (both bare 7779 and 113 contain `[6n` instead of `\\`) -> Open.
  const [ctrlStart, ctrlEnd] = tracedLook.bareSlots!.control
  const [start113, end113] = tracedLook.bareSlots!.commands["113"]!
  const bothEqualButWrong = tracedLook.sequences!.map((seq, idx, arr) => {
    const inCtrl = idx > 0 && arr[idx - 1]!.text.startsWith(`]${ctrlStart}`) && arr[idx + 1]?.text.startsWith(`]${ctrlEnd}`)
    const in113 = idx > 0 && arr[idx - 1]!.text.startsWith(`]${start113}`) && arr[idx + 1]?.text.startsWith(`]${end113}`)
    return inCtrl || in113 ? { ...seq, text: "[6n" } : seq
  })
  const equalWrongGraded = gradeParserTrace(parserTraceReading({ ...tracedLook, sequences: bothEqualButWrong }, ["113"]))
  expect(equalWrongGraded.observation?.outcome).not.toBe("unsupported")
  expect(equalWrongGraded.notTested?.noObservable).toContain("single OK backslash entry")

  // Extra entry inside 113's slot (`\\` plus `[6n`) -> Open.
  const withExtraEntry = tracedLook.sequences!.flatMap((seq, idx, arr) =>
    idx > 0 && arr[idx - 1]!.text.startsWith(`]${start113}`) && arr[idx + 1]?.text.startsWith(`]${end113}`)
      ? [seq, { pid: 5340, handled: true, text: "[6n" }]
      : [seq],
  )
  const extraGraded = gradeParserTrace(parserTraceReading({ ...tracedLook, sequences: withExtraEntry }, ["113"]))
  expect(extraGraded.observation?.outcome).not.toBe("unsupported")
  expect(extraGraded.notTested?.noObservable).toContain("single OK backslash entry")

  // 4. Bare commands outside the fixed 4 (111 and 555) behave exactly as at 9ccc5a311f6:
  // no bare 7779 control sent, no bareSlots recorded, standard direct FAIL/FAIL grades NOT_HANDLED.
  const nonFourSent: string[] = []
  const nonFourXml = [
    '<Event><EventData><Data Name="EventsLost">0</Data></EventData></Event>',
    event(5340, "StateMachine_Sequence_OK", `]2;terminfo-trace-n111&#191;`),
    event(5340, "StateMachine_Sequence_OK", `]2;terminfo-trace-n111&#191;\\`),
    event(5340, "StateMachine_Sequence_FAIL", `]7779;n111&#191;`),
    event(5340, "StateMachine_Sequence_FAIL", `]7779;n111&#191;\\`),
    event(5340, "StateMachine_Sequence_FAIL", `]111&#191;`),
    event(5340, "StateMachine_Sequence_FAIL", `]111&#191;\\`),
    event(5340, "StateMachine_Sequence_FAIL", `]555&#191;`),
    event(5340, "StateMachine_Sequence_FAIL", `]555&#191;\\`),
  ].join("")
  const nonFourLook = await look({
    nonce: "n111",
    commands: ["111", "555"],
    send: async (output) => {
      nonFourSent.push(output)
    },
    readTitle: async () => "terminfo-trace-n111",
    readXml: () => nonFourXml,
  }).result
  expect(nonFourSent.slice(0, 4)).toEqual([
    "\x1b]2;terminfo-trace-n111\x07\x1b]2;terminfo-trace-n111\x1b\\",
    "\x1b]7779;n111\x07\x1b]7779;n111\x1b\\",
    "\x1b]111\x07\x1b]111\x1b\\",
    "\x1b]555\x07\x1b]555\x1b\\",
  ])
  expect(nonFourSent.join("")).not.toContain("\x1b]7779\x07")
  expect(nonFourLook.bareSlots).toBeUndefined()
  for (const body of ["111", "555"] as const) {
    const graded = gradeParserTrace(parserTraceReading(nonFourLook, [body]))
    expect(graded.observation?.outcome, body).toBe("unsupported")
    expect(graded.note, body).toBe(NOT_HANDLED)
  }
})
