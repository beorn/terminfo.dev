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
