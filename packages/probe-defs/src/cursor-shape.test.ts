/**
 * @failure cursor.shape reads Invalid in Kitty. Kitty blinks for every odd cursor style, made-up ones too, so the
 *   cursor was missing from the picture of the made-up style (run 25db1cdde63591f3491bda044e9dc42b, #44173).
 * @level l1
 * @consumer cursor.shape app arm
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { cursorProbes } from "./cursor.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

/** Kitty 0.51.1 (screen.c, screen_set_cursor): odd styles blink, and a style above 6 takes the shape from the settings. */
function kitty(configuredShape: string): TermProbeSource {
  let [style, shown, taken] = [2, true, 0]
  const digest = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`
  const capture = async ({ role, label }: CaptureRequest): Promise<ObservationFrame> => {
    const shape = style > 6 ? configuredShape : ["block", "underline", "bar"][Math.ceil(style / 2) - 1]!
    // Each picture is taken at the worst moment: a blinking cursor is off.
    const seen = digest(shown && style % 2 === 0 ? shape : "no cursor")
    const regionRectangle = { x: 16, y: 16, width: 8, height: 16 }
    return {
      role,
      label,
      capturedAt: ++taken,
      ref: digest(`${taken}`),
      regionDigest: seen,
      pixelsDigest: seen,
      regionRectangle,
    }
  }
  return {
    now: () => Date.now(),
    capture,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "fixture",
    },
    input: { injectKey: async () => {} },
    readInput: async (pattern: RegExp) => pattern.exec("a"),
    queryCursorPosition: async () => ({ row: 2, col: 3 }),
    queryWithSentinelOutcome: async (_: string, pattern: RegExp) => ({
      match: pattern.exec("\x1bP1$r6 q\x1b\\"),
      reason: "reply",
    }),
    write: (bytes: string) => {
      for (const [, param, final] of bytes.matchAll(/\x1b\[(\??\d+)( q|[hl])/g)) {
        if (final === " q") style = Number(param)
        else if (param === "?25") shown = final === "h"
      }
    },
  } as unknown as TermProbeSource
}

test.each([
  ["block", "supported", /^Observed steady bar pixels distinct from steady block and underline/],
  ["bar", "probe-invalid", /^Made-up cursor style \d+ changed the steady block/],
])("the made-up style is a steady cursor in Kitty's configured shape (%s): %s", async (shape, status, reason) => {
  const result = await cursorProbes.find((probe) => probe.id === "cursor.shape")!.term!(kitty(shape))
  expect(result.tests).toEqual([
    expect.objectContaining({ id: "capture", status: "supported" }),
    expect.objectContaining({ id: "review", status, reason: expect.stringMatching(reason) }),
  ])
})
