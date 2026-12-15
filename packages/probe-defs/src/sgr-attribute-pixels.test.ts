/**
 * @failure A solid center hides a curly underline, or a weak first glyph hides italic slant across the sample.
 * @level l1
 * @consumer SGR 3 and 4:3 app and mux screenshot grades
 * @testonly none
 */
import { expect, test } from "vitest"
import { italicPixels, sgrPixelsOf, underlineCurlyPixels } from "./sgr-attribute-pixels.ts"
import type { PixelObservationFrame } from "./types.ts"

function pixelFrame(rows: readonly string[]): PixelObservationFrame {
  const rgb = Uint8Array.from(
    rows
      .join("")
      .split("")
      .flatMap((pixel) => Array<number>(3).fill(pixel === "1" ? 255 : 0)),
  )
  return {
    kind: "pixels",
    role: "target",
    label: "sample",
    ref: "sample-crop",
    capturedAt: 0,
    regionRectangle: { x: 0, y: 0, width: rows[0]!.length, height: rows.length },
    rendering: { background: "#000000", inkColour: "#ffffff", contrast: 255, inkCount: 0, rgb },
  }
}

function underlineFrame(upper: string, lower: string, center = "1111111"): PixelObservationFrame {
  // The WezTerm crop has a solid center and offset ink on the outer rows. Repeat its seven-pixel cell.
  return pixelFrame(["0111100", "0011000", "0000000", upper, center, lower].map((row) => row.repeat(8)))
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

test.each([
  [[true, true, true, false, false, false], "supported"],
  [[true, true, true, true, true, true], "probe-todo"],
] as const)("italic uses a change of slant across the sample: %j", (shifted, status) => {
  const row = "001100".repeat(5)
  const plain = sgrPixelsOf(pixelFrame(shifted.map(() => row)), 5, true)!
  const target = sgrPixelsOf(
    pixelFrame(shifted.map((shift) => "001100" + (shift ? "000110" : "001100").repeat(4))),
    5,
    true,
  )!
  expect(target.firstCellCentroids).toEqual(plain.firstCellCentroids)
  expect(italicPixels({ plain, target, unchanged: false, sameAs: () => false, reference: () => null }).status).toBe(
    status,
  )
})
