import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import type { CapturedFrame } from "./capture-core.ts"

/**
 * Decode one retained 8-bit RGBA, non-interlaced PNG (the collector's own frame format) without
 * magick. Promoted from `testing/retained-png.ts` for #39295: a replayed frame names the retained
 * PNG it was decoded from, and the exact-colour readers crop that PNG again instead of refusing.
 *
 * Anything outside the one format throws by name rather than returning pixels it cannot vouch for.
 */
export function decodeRetainedPngBytes(png: Uint8Array, label: string): CapturedFrame {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let sawHeader = false
  const data: Buffer[] = []
  while (offset < png.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString("latin1", offset + 4, offset + 8)
    const body = png.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      width = bytes.readUInt32BE(offset + 8)
      height = bytes.readUInt32BE(offset + 12)
      if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0) {
        throw new Error(`${label} is not 8-bit RGBA non-interlaced`)
      }
      sawHeader = true
    }
    if (type === "IDAT") data.push(Buffer.from(body))
    offset += 12 + length
  }
  if (!sawHeader || width < 1 || height < 1) throw new Error(`${label} carries no readable IHDR`)
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * 4
  if (raw.length !== height * (stride + 1)) {
    throw new Error(`${label} inflates to ${String(raw.length)} bytes, not ${String(height * (stride + 1))}`)
  }
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    if (filter > 4) throw new Error(`${label} row ${String(y)} names PNG filter ${String(filter)}`)
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[y * stride + x - 4]! : 0
      const up = y > 0 ? rgba[(y - 1) * stride + x]! : 0
      const corner = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4]! : 0
      const estimate = left + up - corner
      const [dl, du, dc] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - corner)]
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner
      const predictor = [0, left, up, (left + up) >> 1, paeth][filter]!
      rgba[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + predictor) & 255
    }
  }
  return { width, height, rgba }
}

/** Decode one retained PNG from disk; see {@link decodeRetainedPngBytes}. */
export function decodeRetainedPng(path: URL | string): CapturedFrame {
  return decodeRetainedPngBytes(readFileSync(path), String(path))
}
