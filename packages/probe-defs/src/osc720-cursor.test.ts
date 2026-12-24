/**
 * @failure #44175 15: a refused click on a hosted Mac threw out of the OSC 720 restore and skipped the capture
 * lifecycle, so the cursor stayed hidden for every test after it.
 * @level l1
 * @consumer Owned app OSC 720 callback -> wheel+capture route -> capture lifecycle under a refused click
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import { POINTER_NOT_QUALIFIED } from "./helpers.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc720-scroll-up")!

test("closes the capture lifecycle, cursor first, when the wheel click is refused", async () => {
  const writes: string[] = []
  let count = 0
  const context = {
    rows: 24,
    cols: 80,
    captureKind: "pixels",
    write: (text: string) => {
      writes.push(text)
    },
    now: () => Date.now(),
    readInput: async () => "a",
    capture: async ({ role, label }: { role: "control" | "target"; label: string }) => ({
      kind: "pixels" as const,
      role,
      label,
      ref: `frame:${(count += 1)}`,
      capturedAt: Date.now(),
      pixelsDigest: "same",
      regionDigest: "same",
    }),
    input: {
      injectKey: async () => {},
      injectClick: async () => {
        throw new Error(`macOS left refused: ${POINTER_NOT_QUALIFIED}; this hosted install posts keys only (34313)`)
      },
    },
  } as unknown as TermProbeSource
  await expect(probe.term!(context)).rejects.toThrow(POINTER_NOT_QUALIFIED)
  // The lifecycle hides the cursor when it opens and shows it when it closes; a restore that throws must not
  // skip the second half, or every later test on this host measures a screen with no cursor.
  expect(writes).toContain("\x1b[?25l")
  expect(writes.slice(-2)).toEqual(["\x1b[?25h", "\x1b[0m\x1b[2J\x1b[H"])
}, 30_000)
