/**
 * @failure The CSI u row is graded from the kitty keyboard flags reply, so a terminal that never
 *   encodes a key as CSI u can still read Supported (FIXLIST A7).
 * @level l1
 * @consumer input.csi-u term arm, fed Ctrl+I after the flags push.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const read = ALL_PROBES.find((entry) => entry.id === "input.csi-u")?.term
if (!read) throw new Error("input.csi-u has no term arm")

/** Ctrl+I arrives as a tab before any command, then as each report in turn. */
function harness(...after: (string | undefined)[]) {
  const reports = ["\x09", ...after]
  const writes: string[] = []
  let calls = 0
  const ctx = {
    write(sequence: string) {
      writes.push(sequence)
    },
    input: {
      injectKey: async () => undefined,
    },
    // The plain-a delivery control, then each Ctrl+I report in turn; the last one repeats.
    readInput: async (_pattern: RegExp, _timeoutMs: number, inject?: () => Promise<void>) => {
      await inject?.()
      calls += 1
      if (calls === 1) return ["a"]
      return [reports[Math.min(calls - 2, reports.length - 1)]]
    },
  } as unknown as TermProbeSource
  return { ctx, writes }
}

const FLAGS_PUSH = "\x1b[>1u"
const FLAGS_POP = "\x1b[<u"
const XTERM_KEY_FORMAT = "\x1b[>4;1f"
const XTERM_MODIFY_OTHER_KEYS = "\x1b[>4;2m"

test("A7: a CSI u encoding is Supported and legacy TAB is Unsupported", async () => {
  const csi = harness("\x1b[105;5u")
  const supported = await read(csi.ctx)
  expect(supported.observation).toMatchObject({ outcome: "supported" })
  expect(JSON.parse(supported.response!)).toMatchObject({ command: "Kitty's", report: "\x1b[105;5u" })
  expect(csi.writes).toEqual([FLAGS_PUSH, FLAGS_POP])

  const legacy = harness("\x09")
  const unsupported = await read(legacy.ctx)
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported" })
})

test("A7: a modifyOtherKeys encoding is not CSI u", async () => {
  const { ctx, writes } = harness("\x1b[27;5;105~")
  const result = await read(ctx)
  expect(result.observation).toMatchObject({ outcome: "unsupported" })
  expect(JSON.parse(result.response!)).toMatchObject({ command: null, report: "\x1b[27;5;105~" })
  expect(writes).toEqual([FLAGS_PUSH, XTERM_KEY_FORMAT, XTERM_MODIFY_OTHER_KEYS, "\x1b[>4;0m", "\x1b[>4;0f", FLAGS_POP])
})

// #45888 (@cto 48e073eb): after Kitty's flags push brings no CSI u form, xterm's own pair is sent and the
// result names the command that brought the answer.
test("A7: a terminal that answers only xterm's two commands is Supported and names them", async () => {
  const { ctx, writes } = harness("\x09", "\x1b[105;5u")
  const result = await read(ctx)
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
  expect(JSON.parse(result.response!)).toMatchObject({
    command: "xterm's",
    report: "\x1b[105;5u",
    kittyReport: "\x09",
  })
  expect(writes).toEqual([FLAGS_PUSH, XTERM_KEY_FORMAT, XTERM_MODIFY_OTHER_KEYS, "\x1b[>4;0m", "\x1b[>4;0f", FLAGS_POP])
})

// #48560 (@dev/4): a first press that brings nothing ends the row at once; xterm's commands are not sent
// under Kitty's flags, so a late CSI u form cannot be stored as xterm's.
test("A7: a silent first press is no result and xterm's commands are never written", async () => {
  const { ctx, writes } = harness(undefined, "\x1b[105;5u")
  const result = await read(ctx)
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([
    {
      id: "criterion",
      status: "probe-todo",
      reason: "The key pressed after the setting did not arrive, so nothing shows how the terminal sends it",
    },
  ])
  expect(JSON.parse(result.response!)).toMatchObject({ command: null, key: "ctrl+i", report: null })
  expect(writes).toEqual([FLAGS_PUSH, FLAGS_POP])
})

/** The three tests that read a pressed Ctrl key, and what each says of a press that gave no form it reads. */
const pressed = async (id: string, arrived: string): Promise<string> => {
  const term = ALL_PROBES.find((entry) => entry.id === id)!.term!
  const ctx = {
    write() {},
    input: { injectKey: async () => undefined },
    readInput: async () => ["a"],
    // As the collector answers when nothing matched in time: no match, and every byte that came.
    readInjected: async () => ({ match: null, reason: "timeout", raw: arrived, rawBase64: btoa(arrived) }),
  } as unknown as TermProbeSource
  try {
    const result = await term(ctx)
    expect(result.observation?.outcome, "no verdict on the terminal").not.toBe("unsupported")
    return JSON.stringify(result)
  } catch (error) {
    return (error as Error).message
  }
}

test.each(["input.csi-u", "input.modify-other-keys", "input.xtest-key"])(
  "%s names a key that arrives in no form the test reads, and calls only silence silence (#44175)",
  async (id) => {
    const plain = await pressed(id, "i")
    expect(plain).toMatch(/arrived as \\?"i\\?", a form this test does not read/)
    expect(plain).not.toMatch(/did not (arrive|reach)/)
    expect(await pressed(id, "")).toMatch(/did not (arrive|reach)/)
  },
)
