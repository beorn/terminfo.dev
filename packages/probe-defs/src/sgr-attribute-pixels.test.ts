/**
 * @failure A curly underline with a solid center row is graded as straight even when its peaks and troughs alternate.
 * @level l1
 * @consumer SGR 4:3 app and mux screenshot grades
 * @testonly none
 */
import { expect, test } from "vitest"
import { sgrPixelsOf, underlineCurlyPixels } from "./sgr-attribute-pixels.ts"
import type { PixelObservationFrame } from "./types.ts"

function underlineFrame(upper: string, lower: string, center = "1111111"): PixelObservationFrame {
  // The WezTerm crop has a solid center and offset ink on the outer rows. Repeat its seven-pixel cell.
  const rows = ["0111100", "0011000", "0000000", upper, center, lower].map((row) => row.repeat(8))
  const rgb = Uint8Array.from(
    rows
      .join("")
      .split("")
      .flatMap((pixel) => Array<number>(3).fill(pixel === "1" ? 255 : 0)),
  )
  return {
    kind: "pixels",
    role: "target",
    label: "underline",
    ref: "underline-crop",
    capturedAt: 0,
    regionRectangle: { x: 0, y: 0, width: 56, height: rows.length },
    rendering: { background: "#000000", inkColour: "#ffffff", contrast: 255, inkCount: 0, rgb },
  }
}

test.each([
  ["1110000", "0000111", "supported"],
  ["1110000", "1110000", "unsupported"],
] as const)("curly underline with a solid center and edge masks %s / %s is %s", (upper, lower, status) => {
  const empty = "0000000"
  const targetFrame = underlineFrame(upper, lower)
  const plain = sgrPixelsOf(underlineFrame(empty, empty, empty), 8)!
  const target = sgrPixelsOf(targetFrame, 8)!
  const single = sgrPixelsOf(underlineFrame(empty, empty), 8)!
  expect(target.bands).toEqual([4])
  expect(
    underlineCurlyPixels(
      {
        plain,
        target,
        unchanged: false,
        sameAs: () => false,
        reference: (name) => (name === "single underline" ? single : null),
      },
      targetFrame,
    ).status,
  ).toBe(status)
})
