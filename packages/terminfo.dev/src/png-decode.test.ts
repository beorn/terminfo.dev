/**
 * @consumer packages/terminfo.dev/src/retained-png.ts (retained frame decode) and
 *   docs/data/crop-png.ts (site cropper) — both call `decodePngBytes`.
 *
 * #39295: the real Alacritty run refused 24 artifacts as "not 8-bit RGBA non-interlaced" because
 * Linux collectors emit indexed-palette PNGs (colour type 3) while the reader accepted only RGBA.
 * Every exact-colour row stayed undecided. These fixtures pin the palette and RGB paths, the
 * sub-byte indexed unpacking, and the fail-loud refusals.
 */
import { describe, expect, it } from "vitest"
import { deflateSync } from "node:zlib"
import { decodePngBytes } from "./png-decode.ts"

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, "latin1")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, crc])
}

interface PngFixture {
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  readonly colorType: number
  readonly rows: readonly Buffer[]
  readonly plte?: Buffer
  readonly trns?: Buffer
  readonly interlace?: number
}

/** Build a non-interlaced PNG whose rows all carry filter 0 (None), so raw bytes are the samples. */
function png({ width, height, bitDepth, colorType, rows, plte, trns, interlace = 0 }: PngFixture): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = bitDepth
  ihdr[9] = colorType
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = interlace
  const raw = Buffer.concat(rows.map((row) => Buffer.concat([Buffer.from([0]), row])))
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)]
  if (plte) parts.push(chunk("PLTE", plte))
  if (trns) parts.push(chunk("tRNS", trns))
  parts.push(chunk("IDAT", deflateSync(raw)))
  parts.push(chunk("IEND", Buffer.alloc(0)))
  return Buffer.concat(parts)
}

describe("decodePngBytes — #39295 collector formats", () => {
  it("decodes an indexed-palette PNG (colour type 3) through PLTE and tRNS", () => {
    // 3x1: indices 0, 1, 2 — red, green, and a fully transparent blue.
    const image = png({
      width: 3,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      rows: [Buffer.from([0, 1, 2])],
      plte: Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255]),
      trns: Buffer.from([255, 255, 0]),
    })
    const decoded = decodePngBytes(image)
    expect(decoded.width).toBe(3)
    expect(decoded.height).toBe(1)
    expect([...decoded.rgba]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 0])
  })

  it("unpacks sub-byte indexed samples (bit depth 4)", () => {
    // 4x1: indices 1, 0, 1, 0 packed high-nibble-first as 0x10 0x10.
    const image = png({
      width: 4,
      height: 1,
      bitDepth: 4,
      colorType: 3,
      rows: [Buffer.from([0x10, 0x10])],
      plte: Buffer.from([10, 20, 30, 200, 100, 50]),
    })
    const decoded = decodePngBytes(image)
    expect([...decoded.rgba]).toEqual([200, 100, 50, 255, 10, 20, 30, 255, 200, 100, 50, 255, 10, 20, 30, 255])
  })

  it("decodes 8-bit RGB (colour type 2) as opaque RGBA", () => {
    const image = png({ width: 2, height: 1, bitDepth: 8, colorType: 2, rows: [Buffer.from([1, 2, 3, 4, 5, 6])] })
    const decoded = decodePngBytes(image)
    expect([...decoded.rgba]).toEqual([1, 2, 3, 255, 4, 5, 6, 255])
  })

  it("still decodes 8-bit RGBA unchanged", () => {
    const image = png({ width: 1, height: 1, bitDepth: 8, colorType: 6, rows: [Buffer.from([9, 8, 7, 6])] })
    expect([...decodePngBytes(image).rgba]).toEqual([9, 8, 7, 6])
  })

  it("refuses an indexed PNG with no PLTE by name", () => {
    const image = png({ width: 1, height: 1, bitDepth: 8, colorType: 3, rows: [Buffer.from([0])] })
    expect(() => decodePngBytes(image, "fixture.png")).toThrow(/indexed PNG missing PLTE/)
  })

  it("refuses an interlaced PNG by name", () => {
    const image = png({ width: 1, height: 1, bitDepth: 8, colorType: 0, rows: [Buffer.from([0])], interlace: 1 })
    expect(() => decodePngBytes(image, "fixture.png")).toThrow(/interlaced PNGs are not supported/)
  })
})
