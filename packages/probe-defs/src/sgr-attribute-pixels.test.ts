/**
 * @failure A per-feature SGR pixel predicate credits a collapsed style, a moved antialiasing pixel,
 * or a control it does not carry; the shared differs-from-plain table is what this replaces.
 * @level l1
 * @consumer The `attributePixelCapture` argument each `sgrProbe` attribute row now carries.
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import type { ObservationFrame, PixelObservationFrame } from "./types.ts"
import {
  boldPixels,
  faintPixels,
  hiddenPixels,
  inversePixels,
  italicPixels,
  overlinePixels,
  sgrPixelsOf,
  strikethroughPixels,
  underlineCurlyPixels,
  underlineDashedPixels,
  underlineDottedPixels,
  underlineDoublePixels,
  underlineSinglePixels,
  type SgrPixelPredicate,
  type SgrPixelReading,
} from "./sgr-attribute-pixels.ts"

const CELLS = 31
const CELL_WIDTH = 8
const CELL_HEIGHT = 16
const BACKGROUND = 0x000000
const INK = 0xd0d0d0
const WIDTH = CELLS * CELL_WIDTH

const hex = (colour: number) => `#${colour.toString(16).padStart(6, "0")}`
let drawn = 0

type Painter = { ink: (x: number, y: number) => void; line: (y: number, from?: number, to?: number) => void }

/** A glyph-ish raster: four inked columns per cell over nine rows plus a crossbar. It is a shape
 * stand-in, not a font: the predicates read bands, rows, centroids and run lengths, never glyphs. */
function glyph(paint: Painter, options: { slant?: number; bold?: boolean; cellWidth?: number } = {}) {
  for (let cell = 0; cell < CELLS; cell++) {
    const origin = cell * (options.cellWidth ?? CELL_WIDTH)
    for (let row = 3; row <= 11; row++) {
      const shift = options.slant === undefined ? 0 : Math.round((11 - row) * options.slant)
      const left = origin + 2 + shift
      for (let x = left; x < left + (options.bold ? 5 : 4); x++) paint.ink(x, row)
    }
    for (let x = origin + 1; x <= origin + 6; x++) {
      paint.ink(x, 5)
      paint.ink(x, 6)
    }
  }
}

function draw(
  paint: (tool: Painter) => void,
  options: {
    background?: number
    ink?: number
    role?: ObservationFrame["role"]
    label?: string
    cellWidth?: number
    cellHeight?: number
  } = {},
): PixelObservationFrame {
  const background = options.background ?? BACKGROUND
  const inkColour = options.ink ?? INK
  const height = options.cellHeight ?? CELL_HEIGHT
  const width = CELLS * (options.cellWidth ?? CELL_WIDTH)
  const rgb = new Uint8Array(width * height * 3)
  for (let index = 0; index < width * height; index++) {
    rgb[index * 3] = (background >> 16) & 0xff
    rgb[index * 3 + 1] = (background >> 8) & 0xff
    rgb[index * 3 + 2] = background & 0xff
  }
  const put = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return
    const offset = (y * width + x) * 3
    rgb[offset] = (inkColour >> 16) & 0xff
    rgb[offset + 1] = (inkColour >> 8) & 0xff
    rgb[offset + 2] = inkColour & 0xff
  }
  const tool: Painter = {
    ink: put,
    line: (y, from = 0, to = width) => {
      for (let x = from; x < to; x++) put(x, y)
    },
  }
  paint(tool)
  drawn += 1
  let inkCount = 0
  for (let index = 0; index < width * height; index++) {
    const packed = (rgb[index * 3]! << 16) | (rgb[index * 3 + 1]! << 8) | rgb[index * 3 + 2]!
    if (packed !== background) inkCount++
  }
  const channel = (left: number, right: number) =>
    Math.max(
      Math.abs(((left >> 16) & 0xff) - ((right >> 16) & 0xff)),
      Math.abs(((left >> 8) & 0xff) - ((right >> 8) & 0xff)),
      Math.abs((left & 0xff) - (right & 0xff)),
    )
  return {
    kind: "pixels",
    role: options.role ?? "target",
    label: options.label ?? "sample",
    capturedAt: 1,
    ref: `sha256:${options.label ?? "sample"}-${drawn}`,
    regionDigest: `digest:${options.label ?? "sample"}-${drawn}`,
    pixelsDigest: "whole",
    regionRectangle: { x: 0, y: 0, width, height },
    rendering: {
      background: hex(background),
      inkColour: hex(inkCount === 0 ? background : inkColour),
      inkCount,
      contrast: inkCount === 0 ? 0 : channel(inkColour, background),
      rgb,
    },
  }
}

const plain = draw((tool) => glyph(tool), { role: "control" })
const blank = draw(() => {}, { role: "control", label: "blank" })

function reading(
  target: PixelObservationFrame,
  options: {
    same?: readonly string[]
    references?: Record<string, PixelObservationFrame>
    base?: PixelObservationFrame
  } = {},
): SgrPixelReading {
  const base = options.base ?? plain
  const pixels = (frame: ObservationFrame | undefined) => {
    const measured = sgrPixelsOf(frame, CELLS)
    if (!measured) throw new Error("test raster carries no readable pixels")
    return measured
  }
  return {
    plain: pixels(base),
    target: pixels(target),
    unchanged: target.regionDigest === base.regionDigest,
    sameAs: (name) => (options.same ?? []).includes(name),
    reference: (name) => {
      const frame = options.references?.[name]
      return frame === undefined ? null : pixels(frame)
    },
  }
}

const judge = (predicate: SgrPixelPredicate, target: PixelObservationFrame, options?: Parameters<typeof reading>[1]) =>
  predicate(reading(target, options))

describe("an SGR attribute row's own pixel predicate", () => {
  test("bold reads a thicker stroke, and nothing else", () => {
    const bold = draw((tool) => glyph(tool, { bold: true }))
    expect(judge(boldPixels, bold)).toMatchObject({ status: "supported" })
    expect(judge(boldPixels, plain)).toMatchObject({ status: "unsupported", note: "drew nothing for this SGR" })
    const inverse = draw((tool) => glyph(tool), { background: INK, ink: BACKGROUND, label: "inverse" })
    expect(judge(boldPixels, inverse, { same: ["inverse"] })).toMatchObject({
      status: "unsupported",
      note: "drawn as inverse",
    })
    const underlined = draw((tool) => {
      glyph(tool, { bold: true })
      tool.line(14)
    })
    expect(judge(boldPixels, underlined)).toMatchObject({ status: "probe-todo" })
  })

  test("faint reads reduced contrast, not a thinner stroke", () => {
    const faint = draw((tool) => glyph(tool), { ink: 0x5a5a5a })
    expect(judge(faintPixels, faint)).toMatchObject({ status: "supported" })
    const brighter = draw((tool) => glyph(tool), { ink: 0xf0f0f0 })
    expect(judge(faintPixels, brighter)).toMatchObject({ status: "probe-todo" })
  })

  test("italic reads a slanted first glyph at unchanged ink", () => {
    const italic = draw((tool) => glyph(tool, { slant: 0.25 }))
    expect(judge(italicPixels, italic)).toMatchObject({ status: "supported" })
    const same = draw((tool) => glyph(tool), { ink: 0x5a5a5a })
    expect(judge(italicPixels, same)).toMatchObject({ status: "probe-todo" })
  })

  test("underline styles separate one line, two lines, a wave and the two dash patterns", () => {
    const single = draw((tool) => {
      glyph(tool)
      tool.line(14)
    })
    const double = draw((tool) => {
      glyph(tool)
      tool.line(13, 0, 160)
      tool.line(12)
      tool.line(14)
    })
    expect(judge(underlineSinglePixels, single)).toMatchObject({ status: "supported" })
    expect(judge(underlineSinglePixels, double)).toMatchObject({
      status: "unsupported",
      note: "drawn as a double underline",
    })
    expect(judge(underlineDoublePixels, double)).toMatchObject({ status: "supported" })
    expect(judge(underlineDoublePixels, single)).toMatchObject({
      status: "unsupported",
      note: "drawn as single underline",
    })

    const wave = draw((tool) => {
      glyph(tool)
      // A wave across three rows below the glyphs: partial rows, never a straight full-width line.
      for (let x = 0; x < WIDTH; x += 8) {
        tool.ink(x, 13)
        tool.ink(x + 1, 13)
        tool.ink(x + 2, 14)
        tool.ink(x + 3, 14)
        tool.ink(x + 4, 15)
        tool.ink(x + 5, 15)
      }
    })
    expect(judge(underlineCurlyPixels, wave)).toMatchObject({ status: "supported" })
    expect(judge(underlineCurlyPixels, single, { same: ["single underline"] })).toMatchObject({
      status: "unsupported",
      note: "drawn as single underline",
    })
    expect(judge(underlineCurlyPixels, single, { same: ["italic underline"] })).toMatchObject({
      status: "unsupported",
      note: "drawn as italic text over a single underline (4:3 read as 4;3)",
    })

    const dots = draw((tool) => {
      glyph(tool)
      for (let x = 0; x < WIDTH; x += 4) tool.ink(x, 14)
    })
    const dashes = draw((tool) => {
      glyph(tool)
      for (let x = 0; x < WIDTH; x += 8) {
        for (let mark = 0; mark < 6; mark++) tool.ink(x + mark, 14)
      }
    })
    expect(judge(underlineDottedPixels, dots)).toMatchObject({ status: "supported" })
    expect(judge(underlineDottedPixels, dashes)).toMatchObject({ status: "probe-todo" })
    expect(judge(underlineDottedPixels, dashes).note).toContain("not dots")
    expect(judge(underlineDashedPixels, dashes)).toMatchObject({ status: "supported" })
    expect(judge(underlineDashedPixels, dots)).toMatchObject({ status: "probe-todo" })
    expect(judge(underlineDashedPixels, dots).note).toContain("not dashes")
    expect(judge(underlineDashedPixels, single)).toMatchObject({
      status: "unsupported",
      note: "drawn as a solid underline",
    })
  })

  test("7x15 underline samples distinguish no line from an unqualified measurement", () => {
    // #40702: Terminal.app 324b283efb6a tinted the curly target gold, with no underline ink.
    // Digest inequality alone left this open despite its visible same-run single-underline control.
    const size = { cellWidth: 7, cellHeight: 15 }
    const smallGlyph = (tool: Painter) => {
      glyph(tool, size)
      // The real crop has sparse glyph antialiasing on row 12, below the 20% line-reading floor.
      tool.ink(0, 12)
    }
    const base = draw(smallGlyph, { ...size, background: 0x20232d })
    const target = draw(smallGlyph, { ...size, background: 0xb6a35b })
    const single = draw((tool) => {
      smallGlyph(tool)
      tool.line(14)
    }, size)
    const wave = draw((tool) => {
      smallGlyph(tool)
      for (let x = 0; x < CELLS * size.cellWidth; x++) tool.ink(x, 12 + (Math.floor((x % 7) / 2) % 3))
    }, size)
    const dots = draw((tool) => {
      smallGlyph(tool)
      for (let x = 0; x < CELLS * size.cellWidth; x += 4) tool.ink(x, 14)
    }, size)
    const dashes = draw((tool) => {
      smallGlyph(tool)
      for (let x = 0; x < CELLS * size.cellWidth; x += 8) tool.line(14, x, x + 5)
    }, size)
    const references = { "single underline": single }
    const throughGlyph = draw((tool) => {
      smallGlyph(tool)
      tool.line(12)
    }, size)
    const lowContrastSingle = draw(
      (tool) => {
        smallGlyph(tool)
        tool.line(14)
      },
      { ...size, background: 0x202020, ink: 0x212121 },
    )
    for (const [predicate, positive] of [
      [underlineCurlyPixels, wave],
      [underlineDottedPixels, dots],
      [underlineDashedPixels, dashes],
    ] as const) {
      expect(judge(predicate, positive, { base, references }).status).toBe("supported")
      expect(judge(predicate, single, { base, references }).status).toBe("unsupported")
      const absent = judge(predicate, target, { base, references })
      expect(absent.status).toBe("unsupported")
      expect(absent.note).toContain("no underline drawn")
      expect(absent.note).toContain("#20232d to #b6a35b")
      expect(judge(predicate, target, { base }).status).toBe("probe-todo")
      expect(judge(predicate, target, { base, references: { "single underline": base } }).status).toBe("probe-todo")
      expect(judge(predicate, target, { base, references: { "single underline": throughGlyph } }).status).toBe(
        "probe-todo",
      )
      expect(judge(predicate, target, { base, references: { "single underline": lowContrastSingle } }).status).toBe(
        "probe-todo",
      )
      const residual = draw(
        (tool) => {
          smallGlyph(tool)
          tool.ink(0, 14)
        },
        { ...size, background: 0xb6a35b },
      )
      expect(judge(predicate, residual, { base, references }).status).toBe("probe-todo")
    }
  })

  // #39295 follow-up (@dev/2, Alacritty 0609031b): the dash reader demanded a 4 px mean mark, and the
  // crop's own edges cut Alacritty's 4 on / 5 off dashes to `+2` at both ends, so a terminal that does
  // draw dashed read probe-todo and the site would have lost a served Supported.
  test("a dash period cut by the crop's own edges still reads as one", () => {
    const clipped = draw((tool) => {
      glyph(tool)
      // Start two pixels in, so the first and last visible marks are half a dash, as a screenshot crops them.
      for (let x = -2; x < WIDTH; x += 9) {
        for (let mark = 0; mark < 4; mark++) tool.ink(x + mark, 14)
      }
    })
    expect(judge(underlineDashedPixels, clipped)).toMatchObject({ status: "supported" })
    expect(judge(underlineDashedPixels, clipped).note).toContain("marks 4.0 px, gaps 5.0 px")
    expect(judge(underlineDottedPixels, clipped)).toMatchObject({ status: "probe-todo" })
  })

  // Measured: ghostty and cmux draw dotted as `+2-1+4-1`, marks up to 4 px packed with 1 px gaps. A mark
  // length alone would read that as dashed, so the two readers share one period and split on the gap.
  test("a dot period with 4 px marks and 1 px gaps stays dotted", () => {
    const packedDots = draw((tool) => {
      glyph(tool)
      for (let x = 0; x < WIDTH; x += 8) {
        tool.ink(x, 14)
        tool.ink(x + 1, 14)
        for (let mark = 0; mark < 4; mark++) tool.ink(x + 3 + mark, 14)
      }
    })
    expect(judge(underlineDottedPixels, packedDots)).toMatchObject({ status: "supported" })
    expect(judge(underlineDashedPixels, packedDots)).toMatchObject({ status: "probe-todo" })
  })

  // Measured: Terminal.app reads `+2-3+2-1+6-1+5-2+5-9+5-1+14-1…` — long marks with no period, and the
  // same pattern on its dashed and dotted rows. Neither reader may claim it.
  test("long marks with no period are claimed by neither reader", () => {
    const chaotic = draw((tool) => {
      glyph(tool)
      const marks = [2, 6, 5, 5, 14, 5, 2, 5, 2, 3, 5, 4, 6]
      const gaps = [3, 1, 2, 9, 1, 5, 2, 2, 4, 3, 27, 4, 1]
      let x = 0
      marks.forEach((mark, index) => {
        for (let step = 0; step < mark; step++) tool.ink(x + step, 14)
        x += mark + (gaps[index] ?? 1)
      })
    })
    expect(judge(underlineDashedPixels, chaotic)).toMatchObject({ status: "probe-todo" })
    expect(judge(underlineDottedPixels, chaotic)).toMatchObject({ status: "probe-todo" })
  })

  test("strikethrough and overline read one line between or above the glyphs, never below them", () => {
    const strike = draw((tool) => {
      glyph(tool)
      tool.line(7)
    })
    const over = draw((tool) => {
      glyph(tool)
      tool.line(1)
    })
    const under = draw((tool) => {
      glyph(tool)
      tool.line(14)
    })
    expect(judge(strikethroughPixels, strike)).toMatchObject({ status: "supported" })
    expect(judge(strikethroughPixels, under)).toMatchObject({ status: "unsupported", note: "drawn as underline" })
    const lineFree = draw((tool) => glyph(tool), { ink: 0xf0f0f0 })
    expect(judge(strikethroughPixels, lineFree)).toMatchObject({ status: "probe-todo" })
    expect(judge(overlinePixels, over)).toMatchObject({ status: "supported" })
    expect(judge(overlinePixels, under)).toMatchObject({ status: "unsupported", note: "drawn as underline" })
  })

  test("inverse reads a swapped ink and background, not any changed pixels", () => {
    const inverse = draw((tool) => glyph(tool), { background: INK, ink: BACKGROUND })
    const tinted = draw((tool) => glyph(tool), { background: 0x102030 })
    expect(judge(inversePixels, inverse)).toMatchObject({ status: "supported" })
    expect(judge(inversePixels, tinted)).toMatchObject({ status: "probe-todo" })
  })

  test("hidden reads a blank target against an inked sample, and names a blank control that is not blank", () => {
    expect(judge(hiddenPixels, blank, { references: { blank } })).toMatchObject({ status: "supported" })
    expect(judge(hiddenPixels, plain, { references: { blank } })).toMatchObject({
      status: "unsupported",
      note: "the text stayed visible",
    })
    const inked = draw((tool) => glyph(tool, { bold: true }))
    expect(judge(hiddenPixels, inked, { references: { blank } })).toMatchObject({ status: "probe-todo" })
    const brokenBlank = draw((tool) => tool.line(4, 0, WIDTH / 2), { label: "broken blank" })
    expect(judge(hiddenPixels, blank, { references: { blank: brokenBlank } })).toMatchObject({
      status: "probe-todo",
    })
  })

  test("a frame without in-process pixels refuses instead of guessing", () => {
    const { rendering: _rendering, ...withoutPixels } = plain
    expect(sgrPixelsOf(withoutPixels as ObservationFrame, CELLS)).toBeNull()
    expect(sgrPixelsOf({ ...plain, kind: "text-cells" } as unknown as ObservationFrame, CELLS)).toBeNull()
  })
})
