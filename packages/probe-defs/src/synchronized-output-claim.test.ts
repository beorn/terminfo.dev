/**
 * @failure An app reports mode 2026 and draws half-finished output all the same, and the row stays open for good; or an
 * app that lets go by itself after a while reads as a No because the picture came late (#34529).
 * @level l1
 * @consumer modes.synchronized-output in apps, with owned pictures
 */
import { expect, test } from "vitest"
import { modesProbes } from "./modes.ts"
import type { CaptureRequest, TermProbeSource } from "./types.ts"

/** `holds`: how long the app keeps new output back while the mode is on. `quick`: how long a picture without waiting takes. */
async function measure({ holds = 0, quick = 30, report = 2, keys = true }) {
  let now = 1000
  let on = false
  let painted = false
  let shown = false
  let releaseAt = Infinity
  let shots = 0
  const box = { x: 790, y: 0, width: 10, height: 20 }
  const source = {
    rows: 24,
    cols: 80,
    now: () => now,
    captureDuringSettle: true,
    syncOutputRenderedHold: true,
    captureGeometry: {
      geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 },
      sentinel: { form: "basic", rgb: { r: 205, g: 0, b: 205 } },
    },
    write: (text: string) => {
      if (text.includes("\x1b[?2026h")) on = true
      if (text.includes("\x1b[45m")) painted = true
      else if (text.includes("\x1b[1;80H")) painted = false
      if (text.includes("\x1b[?2026l")) on = false
      releaseAt = on ? now + holds : now
    },
    queryWithSentinel: async (_sent: string, pattern: RegExp) => pattern.exec(`\x1b[?2026;${report}$y`),
    input: { injectKey: async () => {} },
    readInput: async (pattern: RegExp, _timeoutMs: number, inject: () => Promise<void>) => {
      await inject()
      return keys ? pattern.exec("a") : null
    },
    capture: async ({ role, label, settleMs }: CaptureRequest) => {
      now += settleMs === 0 ? quick : 400
      if (now >= releaseAt) shown = painted
      return {
        kind: "pixels",
        role,
        label,
        ref: "shot-" + ++shots,
        capturedAt: now,
        pixelsDigest: shown ? "painted" : "blank",
        located: shown ? { rectangle: box, pixels: 200 } : null,
      }
    },
  }
  const probe = modesProbes.find(({ id }) => id === "modes.synchronized-output")!
  return await probe.term!(source as unknown as TermProbeSource)
}

test("an app that reports mode 2026 and never holds is a No from three pictures within 100 ms", async () => {
  const result = await measure({})
  expect(result.observation?.outcome, result.note).toBe("unsupported")
  expect(result.note).toContain("in three trials. Yet the status answer names this command")
  expect((await measure({ report: 0 })).note).not.toContain("Yet")
})

test("an app that holds is Supported, also when it lets go by itself before the first slow picture", async () => {
  expect((await measure({ holds: Infinity })).observation?.outcome).toBe("supported")
  expect((await measure({ holds: 150 })).observation?.outcome).toBe("supported")
})

test.each([
  ["the pictures take longer than 100 ms", { quick: 101 }, "Three matching controls within 100 ms are required"],
  ["the key does not arrive", { keys: false }, "a key pressed after the pictures did not arrive"],
])("an unheld paint stays open when %s", async (_, options, reason) => {
  const result = await measure(options)
  expect(result.observation).toBeUndefined()
  expect(result.tests?.[0]).toMatchObject({ status: "probe-todo", reason: expect.stringContaining(reason) })
})
