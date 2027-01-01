/**
 * One generic, pure-TypeScript PNG decoder for every reader in this repo (#39295).
 *
 * The site cropper (`docs/data/crop-png.ts`) and the retained-frame reader the SGR collectors use
 * (`packages/terminfo.dev/src/retained-pixel-source.ts`) both decode collector output, and the Linux
 * collectors emit indexed-palette PNGs while macOS emits RGBA. Two decoders drifted: the retained
 * reader accepted only bit depth 8 / colour type 6 and refused every palette PNG by name, so the
 * exact-colour rows stayed undecided. This module is the single implementation both call.
 *
 * Supports standard non-interlaced PNGs: colour types 0, 2, 3, 4, 6; bit depths 1/2/4/8 for indexed,
 * 1/2/4/8/16 for greyscale, 8/16 for the rest. Anything else throws by name rather than returning
 * pixels it cannot vouch for.
 */
import { deflateSync, inflateSync } from "node:zlib"

export interface DecodedPng {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let crc = i
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
    table[i] = crc >>> 0
  }
  return table
})()

function pngCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, 4, "ascii")
  chunk.set(data, 8)
  chunk.writeUInt32BE(pngCrc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)
  return chunk
}

/**
 * Deterministic, lossless depth-8 RGBA PNG encoder with no metadata/timestamp chunks (#39551).
 * Pairs with `decodePngBytes` so pixel-capture routes that already hold raw RGBA in memory can
 * emit canonical retained PNGs without an external converter subprocess.
 */
export function encodeRgbaPng(frame: DecodedPng): Buffer {
  const { width, height, rgba } = frame
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(`encodeRgbaPng: invalid dimensions ${String(width)}x${String(height)}`)
  }
  const expected = width * height * 4
  if (rgba.byteLength !== expected) {
    throw new Error(`encodeRgbaPng: expected ${expected} RGBA bytes for ${width}x${height}; got ${rgba.byteLength}`)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression: deflate
  ihdr[11] = 0 // filter: adaptive
  ihdr[12] = 0 // interlace: none
  const stride = width * 4
  const scanlines = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1)
    scanlines[dst] = 0 // filter type 0 (None)
    scanlines.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1)
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Decode any standard non-interlaced PNG (color types 0, 2, 3, 4, 6; bit depths 1/2/4/8 for indexed, 8 for others). */
export function decodePngBytes(png: Uint8Array, label = "png"): DecodedPng {
  if (png.length < 8 || !Buffer.from(png.subarray(0, 8)).equals(PNG_SIGNATURE)) {
    throw new Error(`${label}: not a valid PNG`)
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let plte: Uint8Array | undefined
  let trns: Uint8Array | undefined
  const idat: Uint8Array[] = []
  const view = Buffer.from(png.buffer, png.byteOffset, png.byteLength)

  while (offset + 8 <= png.length) {
    const length = view.readUInt32BE(offset)
    const type = view.toString("latin1", offset + 4, offset + 8)
    const body = png.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      width = view.readUInt32BE(offset + 8)
      height = view.readUInt32BE(offset + 12)
      bitDepth = body[8]!
      colorType = body[9]!
      interlace = body[12]!
    } else if (type === "PLTE") {
      plte = body
    } else if (type === "tRNS") {
      trns = body
    } else if (type === "IDAT") {
      idat.push(body)
    } else if (type === "IEND") {
      break
    }
    offset += 12 + length
  }

  if (width <= 0 || height <= 0) throw new Error(`${label}: invalid PNG dimensions ${width}x${height}`)
  if (interlace !== 0) throw new Error(`${label}: interlaced PNGs are not supported`)

  const channelsByType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
  const channels = channelsByType[colorType]
  if (channels === undefined) throw new Error(`${label}: unsupported PNG color type ${colorType}`)
  if (colorType === 3) {
    if (![1, 2, 4, 8].includes(bitDepth)) throw new Error(`${label}: unsupported indexed bit depth ${bitDepth}`)
    if (!plte) throw new Error(`${label}: indexed PNG missing PLTE`)
  } else if (colorType === 0) {
    if (![1, 2, 4, 8, 16].includes(bitDepth)) {
      throw new Error(`${label}: unsupported PNG bit depth ${bitDepth} for color type ${colorType}`)
    }
  } else if (bitDepth !== 8 && bitDepth !== 16) {
    throw new Error(`${label}: unsupported PNG bit depth ${bitDepth} for color type ${colorType}`)
  }

  const raw = inflateSync(Buffer.concat(idat))
  const bitsPerPixel = channels * bitDepth
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const stride = Math.ceil((width * bitsPerPixel) / 8)
  const scanlines = new Uint8Array(height * stride)

  for (let y = 0; y < height; y++) {
    const srcRow = y * (stride + 1)
    const filter = raw[srcRow]!
    const dstRow = y * stride
    if (filter === 0) {
      scanlines.set(raw.subarray(srcRow + 1, srcRow + 1 + stride), dstRow)
    } else if (filter === 1) {
      for (let x = 0; x < bpp; x++) scanlines[dstRow + x] = raw[srcRow + 1 + x]!
      for (let x = bpp; x < stride; x++) {
        scanlines[dstRow + x] = (raw[srcRow + 1 + x]! + scanlines[dstRow + x - bpp]!) & 0xff
      }
    } else if (filter === 2) {
      if (y === 0) {
        scanlines.set(raw.subarray(srcRow + 1, srcRow + 1 + stride), dstRow)
      } else {
        const prevRow = dstRow - stride
        for (let x = 0; x < stride; x++) {
          scanlines[dstRow + x] = (raw[srcRow + 1 + x]! + scanlines[prevRow + x]!) & 0xff
        }
      }
    } else if (filter === 3) {
      const prevRow = dstRow - stride
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? scanlines[dstRow + x - bpp]! : 0
        const b = y > 0 ? scanlines[prevRow + x]! : 0
        scanlines[dstRow + x] = (raw[srcRow + 1 + x]! + ((a + b) >> 1)) & 0xff
      }
    } else if (filter === 4) {
      const prevRow = dstRow - stride
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? scanlines[dstRow + x - bpp]! : 0
        const b = y > 0 ? scanlines[prevRow + x]! : 0
        const c = x >= bpp && y > 0 ? scanlines[prevRow + x - bpp]! : 0
        scanlines[dstRow + x] = (raw[srcRow + 1 + x]! + paethPredictor(a, b, c)) & 0xff
      }
    } else {
      throw new Error(`${label}: unsupported PNG filter ${filter}`)
    }
  }

  if (colorType === 6 && bitDepth === 8) {
    return { width, height, rgba: scanlines }
  }
  if (colorType === 2 && bitDepth === 8) {
    const rgba = new Uint8Array(width * height * 4)
    const pixels = width * height
    for (let p = 0, s = 0, d = 0; p < pixels; p++, s += 3, d += 4) {
      rgba[d] = scanlines[s]!
      rgba[d + 1] = scanlines[s + 1]!
      rgba[d + 2] = scanlines[s + 2]!
      rgba[d + 3] = 255
    }
    return { width, height, rgba }
  }

  const rgba = new Uint8Array(width * height * 4)
  const sampleShift = bitDepth === 16 ? 2 : 1
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4
      if (colorType === 6) {
        const src = rowStart + x * 4 * sampleShift
        rgba[dst] = scanlines[src]!
        rgba[dst + 1] = scanlines[src + sampleShift]!
        rgba[dst + 2] = scanlines[src + 2 * sampleShift]!
        rgba[dst + 3] = scanlines[src + 3 * sampleShift]!
      } else if (colorType === 2) {
        const src = rowStart + x * 3 * sampleShift
        rgba[dst] = scanlines[src]!
        rgba[dst + 1] = scanlines[src + sampleShift]!
        rgba[dst + 2] = scanlines[src + 2 * sampleShift]!
        rgba[dst + 3] = 255
      } else if (colorType === 0) {
        let g: number
        if (bitDepth === 8) {
          g = scanlines[rowStart + x]!
        } else if (bitDepth === 16) {
          g = scanlines[rowStart + x * 2]!
        } else {
          const pixelsPerByte = 8 / bitDepth
          const byte = scanlines[rowStart + Math.floor(x / pixelsPerByte)]!
          const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1)
          const rawVal = (byte >>> shift) & ((1 << bitDepth) - 1)
          g = Math.round((rawVal * 255) / ((1 << bitDepth) - 1))
        }
        rgba[dst] = g
        rgba[dst + 1] = g
        rgba[dst + 2] = g
        rgba[dst + 3] = 255
      } else if (colorType === 4) {
        const src = rowStart + x * 2 * sampleShift
        const g = scanlines[src]!
        rgba[dst] = g
        rgba[dst + 1] = g
        rgba[dst + 2] = g
        rgba[dst + 3] = scanlines[src + sampleShift]!
      } else {
        // Indexed palette (colorType === 3)
        let idx: number
        if (bitDepth === 8) {
          idx = scanlines[rowStart + x]!
        } else {
          const pixelsPerByte = 8 / bitDepth
          const byte = scanlines[rowStart + Math.floor(x / pixelsPerByte)]!
          const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1)
          idx = (byte >>> shift) & ((1 << bitDepth) - 1)
        }
        const p = idx * 3
        rgba[dst] = plte![p] ?? 0
        rgba[dst + 1] = plte![p + 1] ?? 0
        rgba[dst + 2] = plte![p + 2] ?? 0
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx]! : 255
      }
    }
  }
  return { width, height, rgba }
}
