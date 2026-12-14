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
  const writes: string[] = []
  const queries: string[] = []
  // Screen 5.0.3 ansi.c case 21 replies ESC ] l <w_title> ESC \ with the title exactly as ESC k stored it,
  // so the fake answers with whatever the probe set (a canned reply hid a padded title, @cpo/term d03f5adb).
  let title = "bash"
  const ctx = {
    mux: "screen",
    write(sequence: string) {
      writes.push(sequence)
      const aka = /^\x1bk(.*)\x1b\\$/su.exec(sequence)
      if (aka) title = aka[1]!
    },
    queryWithSentinelOutcome: async (query: string, pattern: RegExp) => {
      queries.push(query)
      const raw = `\x1b]l${title}\x1b\\`
      return { match: pattern.exec(raw), reason: "reply" as const, raw, rawBase64: btoa(raw) }
    },
  } as unknown as TermProbeSource
  const result = await read(ctx)
  expect(result.observation).toMatchObject({ outcome: "supported" })
  expect(writes[0]).toBe("\x1bktest-title\x1b\\")
  expect(queries).toEqual(["\x1b[21t"])
})
