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

function harness(report: string) {
  const writes: string[] = []
  let calls = 0
  const ctx = {
    write(sequence: string) {
      writes.push(sequence)
    },
    input: {
      injectKey: async () => undefined,
    },
    // The plain-a delivery control, then the Ctrl+I report under the flags push.
    readInput: async (_pattern: RegExp, _timeoutMs: number, inject?: () => Promise<void>) => {
      await inject?.()
      calls += 1
      return [calls === 1 ? "a" : report]
    },
  } as unknown as TermProbeSource
  return { ctx, writes }
}

test("A7: a CSI u encoding is Supported and legacy TAB is Unsupported", async () => {
  const csi = harness("\x1b[105;5u")
  const supported = await read(csi.ctx)
  expect(supported.observation).toMatchObject({ outcome: "supported" })
  expect(csi.writes).toEqual(["\x1b[>1u", "\x1b[<u"])

  const legacy = harness("\x09")
  const unsupported = await read(legacy.ctx)
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported" })
})

test("A7: a modifyOtherKeys encoding is not CSI u", async () => {
  const { ctx } = harness("\x1b[27;5;105~")
  const result = await read(ctx)
  expect(result.observation).toMatchObject({ outcome: "unsupported" })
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
