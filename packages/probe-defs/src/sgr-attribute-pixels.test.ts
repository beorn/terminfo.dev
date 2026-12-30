/**
 * @failure Antialiasing, colour changes or a shared underline pattern can misidentify a style.
 * @level l1
 * @consumer SGR app and mux screenshot grades
 * @testonly none
 */
import { expect, test } from "vitest"
import {
  boldPixels,
  faintPixels,
  inversePixels,
  italicPixels,
  sgrPixelsOf,
  underlineCropRowsBelow,
  underlineCurlyPixels,
  underlineDashedPixels,
  underlineDoublePixels,
} from "./sgr-attribute-pixels.ts"
import type { PixelObservationFrame } from "./types.ts"

function pixelFrame(rows: readonly string[], intensity = 255, fringe = 0): PixelObservationFrame {
  const rgb = Uint8Array.from(
    rows
      .join("")
      .split("")
      .flatMap((pixel) => Array<number>(3).fill(pixel === "1" ? intensity : pixel === "2" ? fringe : 0)),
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

test("inverse reads the common ink when a coloured edge is just as far from the background", () => {
  const sample = pixelFrame(["21100000", "00100000"], 204)
  sample.rendering!.rgb!.set([118, 177, 204])
  const plain = sgrPixelsOf(sample, 2)!
  const target = sgrPixelsOf(pixelFrame(["00011111", "11011111"], 204), 2)!
  const verdict = inversePixels({ plain, target, unchanged: false, sameAs: () => false, reference: () => null })
  expect(verdict.status, verdict.note).toBe("supported")
})

test("bold can brighten the same strokes, but a colour fringe or a shifted glyph is inconclusive", () => {
  const plain = sgrPixelsOf(pixelFrame(["011000", "010000"], 204), 1, true)!
  const read = (row: string, intensity: number) =>
    boldPixels({
      plain,
      target: sgrPixelsOf(pixelFrame([row, "010000"], intensity), 1, true)!,
      unchanged: false,
      sameAs: () => false,
      reference: () => null,
    })
  expect(read("011000", 242)).toMatchObject({ status: "supported", note: expect.stringContaining("brighter") })
  expect(read("011000", 205).status).toBe("probe-todo")
  expect(read("001100", 242).status).toBe("probe-todo")
})

test("brighter bold needs the original background even when contrast increases", () => {
  const plain = sgrPixelsOf(pixelFrame(["011000", "010000"], 204), 1, true)!
  const target = sgrPixelsOf(pixelFrame(["211222", "212222"], 242, 17), 1, true)!
  expect(target.contrast).toBeGreaterThan(plain.contrast)
  const verdict = boldPixels({ plain, target, unchanged: false, sameAs: () => false, reference: () => null })
  expect(verdict.status, verdict.note).toBe("probe-todo")
})

test("brighter strokes against white are fainter, so they cannot prove bold", () => {
  const onWhite = (ink: number) => sgrPixelsOf(pixelFrame(["122111", "121111"], 255, ink), 1, true)!
  const plain = onWhite(60)
  const target = onWhite(120)
  const verdict = boldPixels({ plain, target, unchanged: false, sameAs: () => false, reference: () => null })
  expect(verdict.status, verdict.note).toBe("probe-todo")
})

test("three pixels on and one off count as dashes only beside a distinct dotted underline", () => {
  const line = (pattern: string) =>
    sgrPixelsOf(pixelFrame(["01100000", "00100000", "00000000", pattern].map((row) => row.repeat(5))), 5)!
  const plain = line("00000000")
  const target = line("11101110")
  const read = (dots?: string) =>
    underlineDashedPixels({
      plain,
      target,
      unchanged: false,
      sameAs: () => false,
      reference: (name) => (dots && name === "dotted underline" ? line(dots) : null),
    }).status
  expect(read("10101010")).toBe("supported")
  expect(read("11101110")).toBe("probe-todo")
  expect(read("00000000")).toBe("probe-todo")
  expect(read()).toBe("probe-todo")
})

test.each([
  ["lighter glyphs in the same cells", "lighter", "supported"],
  ["the terminal ignores SGR 2", "unchanged", "unsupported"],
  ["a glyph disappears", "missing", "probe-todo"],
  ["the strokes are just slightly dimmer", "contrast-only", "probe-todo"],
] as const)("faint grades %s (%s) as %s", (_, effect, status) => {
  const plainGlyph = ["001110", "001010", "001100", "000000"]
  const lightGlyph = ["001100", "001010", "001000", "000000"]
  const plain = sgrPixelsOf(pixelFrame(plainGlyph.map((row) => row.repeat(3))), 3, true)!
  const unchanged = effect === "unchanged"
  const targetGlyph = effect === "lighter" || effect === "missing" ? lightGlyph : plainGlyph
  const target = sgrPixelsOf(
    pixelFrame(
      targetGlyph.map((row) => (effect === "missing" ? row.repeat(2) + "000000" : row.repeat(3))),
      unchanged ? 255 : 236,
    ),
    3,
    true,
  )!
  const verdict = faintPixels({ plain, target, unchanged, sameAs: () => false, reference: () => null })
  expect(verdict.status, verdict.note).toBe(status)
})

test("faint stays open when only the antialiasing fringe loses ink", () => {
  const glyphs = ["021120", "021120", "001110", "000000"].map((row) => row.repeat(3))
  const plain = sgrPixelsOf(pixelFrame(glyphs, 255, 56), 3, true)!
  const target = sgrPixelsOf(pixelFrame(glyphs, 255, 25), 3, true)!
  expect(target.inkCount).toBeLessThan(plain.inkCount * 0.9)
  const verdict = faintPixels({ plain, target, unchanged: false, sameAs: () => false, reference: () => null })
  expect(verdict.status, verdict.note).toBe("probe-todo")
})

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
