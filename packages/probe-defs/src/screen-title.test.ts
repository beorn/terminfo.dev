/**
 * @failure The window-title probe sets the title with OSC 2 inside Screen, which Screen stores as its
 *   hardstatus while CSI 21 t reports its own window title, so a working Screen is published
 *   Unsupported (FIXLIST A9).
 * @level l1
 * @consumer device.xtwinops-21 term arm under mux=screen.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

test("A9: Screen is asked its own window title after ESC k sets it", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === "device.xtwinops-21")?.term
  if (!read) throw new Error("device.xtwinops-21 has no term arm")
  const raw = "\x1b]ltest-title\x07"
  const writes: string[] = []
  const queries: string[] = []
  const ctx = {
    mux: "screen",
    write(sequence: string) {
      writes.push(sequence)
    },
    queryWithSentinelOutcome: async (query: string) => {
      queries.push(query)
      return { match: [raw], reason: "reply" as const, raw, rawBase64: btoa(raw) }
    },
  } as unknown as TermProbeSource
  const result = await read(ctx)
  expect(result.observation).toMatchObject({ outcome: "supported" })
  expect(writes[0]).toBe("\x1bk test-title \x1b\\")
  expect(queries).toEqual(["\x1b[21t"])
})
