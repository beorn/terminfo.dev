/**
 * @failure A solid center hides a curly underline, or a weak first glyph hides italic slant across the sample.
 * @level l1
 * @consumer SGR 3 and 4:3 app and mux screenshot grades
 * @testonly none
 */
import { expect, test } from "vitest"
import {
  italicPixels,
  sgrPixelsOf,
  underlineCropRowsBelow,
  underlineCurlyPixels,
  underlineDoublePixels,
} from "./sgr-attribute-pixels.ts"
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

/** Three glyph rows, then full-width lines on the named rows of an otherwise empty crop. */
function bandFrame(lines: readonly number[]): PixelObservationFrame {
  const rows = ["0111100", "0011000", "0000000", ...Array<string>(6).fill("0000000")]
  for (const row of lines) rows[row] = "1111111"
  return pixelFrame(rows.map((row) => row.repeat(8)))
}

test.each([
  [{ target: [3], single: [3] }, "unsupported"],
  [{ target: [3, 4], single: [3] }, "supported"],
  [{ target: [3, 5], single: [3] }, "supported"],
  // A terminal that draws a plain single line for 4:2 at a size where one line is two pixels thick: both are two
  // pixels, so the one line below is not "half again" the same-run single and the row still reads No.
  [{ target: [3, 4], single: [3, 4] }, "unsupported"],
] as const)(
  "double underline reads lines on rows %j with the single reference on %j as %s",
  ({ target, single }, status) => {
    const plain = sgrPixelsOf(bandFrame([]), 8)!
    const singleFrame = sgrPixelsOf(bandFrame(single), 8)!
    const targetFrame = sgrPixelsOf(bandFrame(target), 8)!
    expect(
      underlineDoublePixels({
        plain,
        target: targetFrame,
        unchanged: false,
        sameAs: () => false,
        reference: (name) => (name === "single underline" ? singleFrame : null),
      }).status,
    ).toBe(status)
  },
)

test("only the double underline widens its crop; the other styles keep the old size", () => {
  expect(underlineCropRowsBelow("sgr.underline.double")).toBe(1)
  for (const id of [
    "sgr.underline.single",
    "sgr.underline.curly",
    "sgr.underline.dotted",
    "sgr.underline.dashed",
    "sgr.bold",
  ]) {
    expect(underlineCropRowsBelow(id), id).toBe(0)
  }
})
