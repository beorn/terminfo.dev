/**
 * @failure The console's trace makes a No out of a run whose controls failed, whose two endings differ or whose event is
 *   missing, or a Yes out of an "OK"; or OSC 0 and OSC 1 are graded from a title that never obeyed OSC 2.
 * @level l1
 * @consumer the live half of the OSC rows, on Windows.
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import {
  BACKGROUND_NOT_CALIBRATED,
  BARE_NUMBER_IGNORED,
  EDITOR_LOG_NOT_HANDLED,
  gradeParserTrace,
  NOT_HANDLED,
  ONE_WINDOW_TITLE,
  TRACED_COMMANDS,
  withConsoleFacts,
} from "./console-facts.ts"
import { declaredUntestableResult, isDeclaredUntestable, notTestedResult, parserStateResult } from "./helpers.ts"
import { ALL_PROBES } from "./index.ts"
import type { ParserTraceReading, ProbeCallbackResult, ProbeDefinition, TermProbeSource } from "./types.ts"

type Read = Exclude<ParserTraceReading, { unavailable: string }>
const good: Read = {
  known: { body: "2;t", bel: "OK", st: "OK", effect: true },
  unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
  commands: [{ body: "133;A", bel: "FAIL", st: "FAIL" }],
}
const outcome = (result: ProbeCallbackResult) => result.observation?.outcome ?? "open"

test("a command the console reports as not handled is Unsupported, in the card's words", () => {
  const result = gradeParserTrace(good)
  expect(outcome(result)).toBe("unsupported")
  expect(result.note).toBe(NOT_HANDLED)
})

const openReadings: [string, ParserTraceReading, RegExp][] = [
  ["no trace", { unavailable: "no trace of the console's parser: x" }, /no trace/],
  ["the known command failed", { ...good, known: { ...good.known, st: "FAIL" } }, /known command/],
  ["the known command is missing", { ...good, known: { body: "2;t", effect: true } }, /known command/],
  ["the known command had no effect", { ...good, known: { ...good.known, effect: false } }, /in effect/],
  ["the made-up command is OK", { ...good, unknown: { body: "7779;n", bel: "OK", st: "OK" } }, /made-up/],
  ["the made-up command is OK once", { ...good, unknown: { body: "7779;n", bel: "FAIL", st: "OK" } }, /made-up/],
  ["the made-up command is missing", { ...good, unknown: { body: "7779;n" } }, /made-up/],
  ["the command is OK", { ...good, commands: [{ body: "8;;", bel: "OK", st: "OK" }] }, /handles OSC 8/],
  ["the endings differ", { ...good, commands: [{ body: "7;x", bel: "FAIL", st: "OK" }] }, /FAIL .* BEL and OK/],
  ["one ending is missing", { ...good, commands: [{ body: "7;x", bel: "FAIL" }] }, /lacks OSC 7/],
  ["one of a group is missing", { ...good, commands: [...good.commands, { body: "133;B" }] }, /lacks OSC 133;B/],
  ["nothing was sent", { ...good, commands: [] }, /no command/],
]
test.each(openReadings)("stays open when %s", (_name, reading, reason) => {
  const result = gradeParserTrace(reading)
  expect(outcome(result)).toBe("open")
  expect(result.note).toMatch(reason)
})

test("a command an editor's own log lists as unknown is Unsupported with the editor card sentence, and wrong controls stay open", async () => {
  const editorGood: Read = {
    source: "VS Code",
    cardNote: EDITOR_LOG_NOT_HANDLED,
    known: { body: "4;200;rgb:11/22/33", bel: "OK", st: "OK", effect: true },
    unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
    commands: [{ body: "22;pointer", bel: "FAIL", st: "FAIL" }],
  }
  const unsupported = gradeParserTrace(editorGood)
  expect(outcome(unsupported)).toBe("unsupported")
  expect(unsupported.note).toBe("The editor's own log lists the command as unknown.")

  const badKnown = gradeParserTrace({ ...editorGood, known: { ...editorGood.known, effect: false } })
  expect(outcome(badKnown)).toBe("open")
  expect(badKnown.note).toMatch(/VS Code's own log doesn't show its known command/)

  const badUnknown = gradeParserTrace({ ...editorGood, unknown: { body: "7779;n", bel: "OK", st: "OK" } })
  expect(outcome(badUnknown)).toBe("open")
  expect(badUnknown.note).toMatch(/VS Code's own log doesn't report a made-up command/)

  const row = {
    id: "extensions.osc22-pointer",
    term: async () => parserStateResult(true, "effect", {}),
  } as unknown as ProbeDefinition
  const conflict = await withConsoleFacts(row).term!({
    readParserTrace: async () => ({ ...editorGood, source: "Cursor" }),
  } as unknown as TermProbeSource)
  expect(outcome(conflict)).toBe("open")
  expect(conflict.note).toMatch(/Cursor reports it as not handled/)
})

describe("beside the row's own test", () => {
  const run = (own: ProbeCallbackResult | Error, reading: ParserTraceReading = good) => {
    const row = {
      id: "extensions.osc133-a",
      term: own instanceof Error ? () => Promise.reject(own) : async () => own,
    } as unknown as ProbeDefinition
    const readParserTrace = async (commands: readonly string[]) => {
      expect(commands).toEqual(["133;A"])
      return reading
    }
    return withConsoleFacts(row).term!({ readParserTrace } as unknown as TermProbeSource)
  }
  const own = notTestedResult("nothing found", {})

  test("the trace decides a row it left open, and says why it can't", async () => {
    expect(outcome(await run(own))).toBe("unsupported")
    expect((await run(own, { ...good, commands: [{ body: "133;A" }] })).note).toMatch(/lacks/)
    expect(await run(own, { unavailable: "x" })).toBe(own)
  })

  test("a picture with another background leaves the row to the trace, and every other error stands", async () => {
    const unread = new Error(`modal background (18,52,86) ${BACKGROUND_NOT_CALIBRATED} (12,12,12)`)
    expect(outcome(await run(unread))).toBe("unsupported")
    await expect(run(unread, { ...good, commands: [{ body: "133;A" }] })).rejects.toBe(unread)
    const other = new Error("the window is gone")
    await expect(run(other)).rejects.toBe(other)
  })

  test("a seen effect keeps the row open against a FAIL, and stands against anything else", async () => {
    const yes = parserStateResult(true, "effect", {})
    const conflict = await run(yes)
    expect(outcome(conflict)).toBe("open")
    expect(conflict.note).toMatch(/saw the command work/)
    expect(await run(yes, { ...good, commands: [{ body: "133;A", bel: "OK", st: "OK" }] })).toBe(yes)
    const no = parserStateResult(false, "effect", {})
    expect(await run(no)).toBe(no)
  })
})

describe("OSC 0 and OSC 1 where a window has one title", () => {
  /** `sets` are the commands that set this window's title; `restores` is false once it stops obeying after them. */
  async function run(id: string, sets: string[], reading?: ParserTraceReading, restores = true) {
    let title = "the shell's own"
    const writes: string[] = []
    const result = await ALL_PROBES.find((probe) => probe.id === id)!.term!({
      oneWindowTitle: ONE_WINDOW_TITLE,
      titleRereads: 1,
      readTitle: async () => title,
      write(text: string) {
        const [, code, value] = /^\x1b\](\d+);(.*)\x07$/.exec(text)!
        writes.push(code!)
        if (sets.includes(code!) && (restores || writes.length < 4)) title = value!
      },
      ...(reading && { readParserTrace: async () => reading }),
    } as unknown as TermProbeSource)
    return { outcome: outcome(result), note: result.note, title, writes, response: result.response }
  }
  const osc0 = "extensions.osc0-icon-title"
  const osc1 = "extensions.osc1-icon"

  test("OSC 0 that sets the title is a Yes, and names the document", async () => {
    const seen = await run(osc0, ["0", "2"])
    expect(seen).toMatchObject({ outcome: "supported", title: "the shell's own", writes: ["2", "7999", "0", "2"] })
    expect(seen.note).toBe("Windows has one title per window and no icon name.")
    expect(seen.response).toContain("learn.microsoft.com")
    expect(JSON.parse(seen.response!)).toMatchObject({ title: "terminfo-title-b", restored: "the shell's own" })
    expect(await run(osc0, ["2"])).toMatchObject({ outcome: "unsupported" })
  })

  test("OSC 1 that sets the title is a No", async () => {
    expect(await run(osc1, ["1", "2"])).toMatchObject({
      outcome: "unsupported",
      note: "The command changes the window title instead.",
      title: "the shell's own",
    })
  })

  test("OSC 1 that leaves the title alone is open, until the trace calls it not handled", async () => {
    expect(await run(osc1, ["2"])).toMatchObject({
      outcome: "open",
      note: expect.stringMatching(/left the window title/),
    })
    expect(await run(osc1, ["2"], good)).toMatchObject({ outcome: "unsupported", note: NOT_HANDLED })
  })

  test.each([osc0, osc1])("%s decides nothing without its controls or without the title put back", async (id) => {
    expect(await run(id, [])).toMatchObject({ outcome: "open", note: expect.stringMatching(/controls/) })
    expect(await run(id, ["0", "1", "2", "7999"])).toMatchObject({
      outcome: "open",
      note: expect.stringMatching(/controls/),
    })
    const stuck = await run(id, ["0", "1", "2"], undefined, false)
    expect(stuck).toMatchObject({ outcome: "open", note: expect.stringMatching(/not put back/) })
  })
})

describe("Piece 71: classic Windows console trace covers extensions.osc8 and extensions.osc52-read", () => {
  test.each([
    ["extensions.osc8", "8;;https://example.com/terminfo-osc8"],
    ["extensions.osc52-read", "52;c;?"],
  ] as const)("%s: FAIL with both endings beside good controls is Unsupported; OK stays open (never Yes)", async (id, body) => {
    expect(TRACED_COMMANDS[id]).toEqual([body])
    const ownOpen = notTestedResult("nothing visible", {})
    const row = {
      id,
      term: async () => ownOpen,
    } satisfies Pick<ProbeDefinition, "id" | "term">
    const wrapped = withConsoleFacts(row as ProbeDefinition)

    const failReading: Read = {
      known: { body: "2;t", bel: "OK", st: "OK", effect: true },
      unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
      commands: [{ body, bel: "FAIL", st: "FAIL" }],
    }
    const noResult = await wrapped.term!({
      readParserTrace: async (commands) => {
        expect(commands).toEqual([body])
        return failReading
      },
    } as TermProbeSource)
    expect(outcome(noResult)).toBe("unsupported")
    expect(noResult.note).toBe(NOT_HANDLED)

    const okReading: Read = {
      ...failReading,
      commands: [{ body, bel: "OK", st: "OK" }],
    }
    const openResult = await wrapped.term!({
      readParserTrace: async () => okReading,
    } as TermProbeSource)
    expect(outcome(openResult)).toBe("open")
    expect(openResult.note).toContain(`handles OSC ${body}`)

    const mixedReading: Read = {
      ...failReading,
      commands: [{ body, bel: "FAIL", st: "OK" }],
    }
    const mixedResult = await wrapped.term!({
      readParserTrace: async () => mixedReading,
    } as TermProbeSource)
    expect(outcome(mixedResult)).toBe("open")
  })
})

describe("Piece 93 #1: withConsoleFacts keeps our Open reason and stored answer beside an OK trace (#34529)", () => {
  test("run 53077125924 values: keeps the 10662 ms direct-open reason and stored answer, with the trace sentence second", async () => {
    // Real values from ops-53077125924 (win32-conhost-53077125924-1/run.json): openDirect elapsedMs=10662, wait=30000.
    const ownReason = "Open: opening a link directly took 10662 ms, so 30000 ms after the Ctrl+click was too short"
    const ownAnswer = { ctrlClickWaitedMs: 30000, directElapsedMs: 10662, neededWaitMs: 31986 }
    const ownOpen: ProbeCallbackResult = {
      pass: false,
      note: ownReason,
      response: JSON.stringify(ownAnswer),
      tests: [{ id: "criterion", status: "probe-todo", reason: ownReason }],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "screenshot",
        frames: [],
        note: ownReason,
      },
    }
    const reading: Read = {
      known: { body: "2;terminfo-trace-0127838449e21c3c67e2954fbee070df", bel: "OK", st: "OK", effect: true },
      unknown: { body: "7779;0127838449e21c3c67e2954fbee070df", bel: "FAIL", st: "FAIL" },
      commands: [{ body: "8;;https://example.com/terminfo-osc8", bel: "OK", st: "OK" }],
    }
    const row = { id: "extensions.osc8", term: async () => ownOpen } as unknown as ProbeDefinition
    const result = await withConsoleFacts(row).term!({
      readParserTrace: async () => reading,
    } as unknown as TermProbeSource)

    expect(outcome(result)).toBe("inconclusive")
    expect(result.note).toBe(
      "Open: opening a link directly took 10662 ms, so 30000 ms after the Ctrl+click was too short. " +
        "The console handles OSC 8;;https://example.com/terminfo-osc8, which doesn't show that it has an effect.",
    )
    expect(result.tests?.[0]?.reason).toBe(result.note)
    expect(result.observation?.note).toBe(result.note)
    expect(JSON.parse(result.response!)).toEqual(ownAnswer)
  })

  test("falls back to the trace answer when our own Open result carries no stored response", async () => {
    const ownOpen: ProbeCallbackResult = {
      pass: false,
      note: "OSC 133;A was not cleanly consumed",
      tests: [{ id: "criterion", status: "probe-todo", reason: "OSC 133;A was not cleanly consumed" }],
    }
    const reading: Read = {
      source: "Warp",
      known: { body: "133;A & 2", bel: "OK", st: "OK", effect: true },
      unknown: { body: "133;Z & 7999", bel: "FAIL", st: "FAIL" },
      commands: [{ body: "133;A", bel: "OK", st: "OK" }],
    }
    const row = { id: "extensions.osc133-a", term: async () => ownOpen } as unknown as ProbeDefinition
    const result = await withConsoleFacts(row).term!({
      readParserTrace: async () => reading,
    } as unknown as TermProbeSource)

    expect(result.note).toContain("OSC 133;A was not cleanly consumed.")
    expect(result.note).toContain("Warp handles OSC 133;A")
    expect(JSON.parse(result.response!)).toMatchObject({ source: "Warp", commands: [{ body: "133;A", bel: "OK", st: "OK" }] })
  })

  test("Piece 98 #1: keeps the trace reading when our own Open is a notTested cursor check", async () => {
    const ownOpen = notTestedResult("No query returns OSC 133;A prompt state; cursor sanity check passed.", {
      home: { row: 1, col: 1 },
      target: { row: 1, col: 2 },
      control: { row: 1, col: 1 },
    })
    const reading: Read = {
      source: "Warp",
      known: { body: "133;A & 2", bel: "OK", st: "OK", effect: true },
      unknown: { body: "133;Z & 7999", bel: "FAIL", st: "FAIL" },
      commands: [{ body: "133;A", bel: "OK", st: "OK" }],
    }
    const row = { id: "extensions.osc133-a", term: async () => ownOpen } as unknown as ProbeDefinition
    const result = await withConsoleFacts(row).term!({
      readParserTrace: async () => reading,
    } as unknown as TermProbeSource)

    expect(result.notTested).toBeDefined()
    expect(result.note).toContain("No query returns OSC 133;A prompt state; cursor sanity check passed.")
    expect(result.note).toContain("Warp handles OSC 133;A")
    expect(JSON.parse(result.response!)).toEqual({ ...reading, own: ownOpen.response })
  })
})

describe("Piece 139: declared untestable stays untestable on handled logs, becomes Open on missing controls", () => {
  const untestableOwn = declaredUntestableResult("Untestable (no setup): prerequisite missing", { setup: false })

  test.each([
    {
      name: "VS Code",
      featureId: "editing.decsace",
      handled: {
        source: "VS Code",
        known: { body: "CSI 0 m", csi: "OK" as const, effect: true },
        unknown: { body: "CSI 9999 * z", csi: "FAIL" as const },
        commands: [{ body: "CSI 2 * x", csi: "OK" as const }],
      },
      missingControl: {
        source: "VS Code",
        known: { body: "CSI 0 m", csi: "OK" as const, effect: true },
        unknown: { body: "CSI 9999 * z" },
        commands: [{ body: "CSI 2 * x", csi: "FAIL" as const }],
      },
    },
    {
      name: "Warp",
      featureId: "editing.decsace",
      handled: {
        source: "Warp",
        known: { body: "CSI 0 m", csi: "OK" as const, effect: true },
        unknown: { body: "CSI 9999 * z & CSI 9999 m", csi: "FAIL" as const },
        commands: [{ body: "CSI 2 * x", csi: "OK" as const }],
      },
      missingControl: {
        source: "Warp",
        known: { body: "CSI 0 m", csi: "OK" as const, effect: true },
        unknown: { body: "CSI 9999 * z & CSI 9999 m" },
        commands: [{ body: "CSI 2 * x", csi: "FAIL" as const }],
      },
    },
    {
      name: "Alacritty",
      featureId: "extensions.osc113-reset-pointer-fg",
      handled: {
        source: "Alacritty",
        known: { body: "2", bel: "OK" as const, st: "OK" as const, effect: true },
        unknown: { body: "7999", bel: "FAIL" as const, st: "FAIL" as const },
        commands: [{ body: "113", bel: "OK" as const, st: "OK" as const }],
      },
      missingControl: {
        source: "Alacritty",
        known: { body: "2", bel: "OK" as const, st: "OK" as const, effect: true },
        unknown: { body: "7999" },
        commands: [{ body: "113", bel: "FAIL" as const, st: "FAIL" as const }],
      },
    },
  ])("$name keeps untestable when handled, becomes Open when control is missing", async ({
    featureId,
    handled,
    missingControl,
  }) => {
    const row = withConsoleFacts({ id: featureId, term: async () => untestableOwn } as unknown as ProbeDefinition)

    const kept = await row.term!({ readParserTrace: async () => handled } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(kept)).toBe(true)
    expect(kept.tests?.[0]?.status).toBe("untestable")

    const opened = await row.term!({ readParserTrace: async () => missingControl } as unknown as TermProbeSource)
    expect(isDeclaredUntestable(opened)).toBe(false)
    expect(opened.notTested?.noObservable).toContain("made-up command")
  })

  test("conhost bare-number Unsupported uses BARE_NUMBER_IGNORED instead of NOT_HANDLED", () => {
    const bareReading: Read = {
      lost: 0,
      bareControl: { body: "7779", trace: [{ handled: true, text: "\\" }] },
      known: { body: "2;t", bel: "OK", st: "OK", effect: true },
      unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
      commands: [{ body: "113", trace: [{ handled: true, text: "\\" }] }],
    }
    const graded = gradeParserTrace(bareReading)
    expect(outcome(graded)).toBe("unsupported")
    expect(graded.note).toBe(BARE_NUMBER_IGNORED)
    expect(graded.note).not.toBe(NOT_HANDLED)
  })
})
