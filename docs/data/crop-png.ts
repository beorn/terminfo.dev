/**
 * Pure-TypeScript PNG cropper for public screen-result thumbnails (#38269).
 *
 * Decodes 8-bit RGB, RGBA, grayscale, grayscale+alpha, and 1/2/4/8-bit indexed-palette PNGs
 * directly from content/artifacts/ without spawning ImageMagick, clamps every crop strictly inside
 * the calibrated terminal cell grid so no window title bar, chrome, or desktop can ever be emitted,
 * and encodes a compact non-interlaced RGBA PNG with its SHA-256 digest.
 */
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { decodePngBytes, PNG_SIGNATURE, type DecodedPng } from "../../packages/terminfo.dev/src/png-decode.ts"

// #39295: the decoder moved into the package so the retained-frame reader and this cropper share
// one implementation; the Linux collectors emit indexed-palette PNGs, macOS emits RGBA.
export { decodePngBytes }
export type { DecodedPng }

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CellGridCrop {
  readonly origin: { readonly x: number; readonly y: number }
  readonly cell: { readonly width: number; readonly height: number }
  readonly grid: { readonly columns: number; readonly rows: number }
}

export interface CroppedPng {
  readonly png: Buffer
  readonly width: number
  readonly height: number
  readonly sha256: string
  readonly rect: Rect
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(chunks: readonly Uint8Array[]): number {
  let c = 0xffffffff
  for (const buf of chunks) {
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, body: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, "latin1")
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(body.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32([typeBuf, body]), 0)
  return Buffer.concat([lenBuf, typeBuf, body, crcBuf])
}

/** Encode an 8-bit RGBA image as a non-interlaced PNG with None filtering and fast deflate. */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const raw = Buffer.allocUnsafe(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const dstRow = y * (stride + 1)
    const srcRow = y * stride
    raw[dstRow] = 0 // None filter (fast memcpy, compresses cleanly on flat terminal crops)
    raw.set(rgba.subarray(srcRow, srcRow + stride), dstRow + 1)
  }
  const compressed = deflateSync(raw, { level: 3 })
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

export interface CachedCroppedPng {
  readonly sha256: string
  readonly width: number
  readonly height: number
  readonly blobPath: string
}

const CROP_CACHE_VERSION = "png-rgba-f0-z3-v2"
const CROP_CACHE_BASE = process.env.TERMINFO_CROP_CACHE_DIR ?? process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache")
const CROP_CACHE_ROOT = join(CROP_CACHE_BASE || tmpdir(), `terminfo-crop-cache-${CROP_CACHE_VERSION}`)
const CROP_META_DIR = join(CROP_CACHE_ROOT, "meta")
const CROP_BLOB_DIR = join(CROP_CACHE_ROOT, "blobs")
let cropCacheDirsReady = false

function ensureCropCacheDirs(): void {
  if (cropCacheDirsReady) return
  mkdirSync(CROP_META_DIR, { recursive: true })
  mkdirSync(CROP_BLOB_DIR, { recursive: true })
  cropCacheDirsReady = true
}

function atomicWrite(targetPath: string, content: string | Buffer): void {
  const tmpPath = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(tmpPath, content)
  renameSync(tmpPath, targetPath)
}

/**
 * Deterministic content-addressed disk cache for cropped terminal PNGs.
 * Keyed by source artifact SHA-256 + crop parameters + codec version so repeated site/API/test passes
 * never re-decode thousands of screenshots or retain raw PNG Buffers in heap memory.
 */
export function cachedCropPng(cacheSpec: string, compute: () => CroppedPng): CachedCroppedPng {
  ensureCropCacheDirs()
  const key = createHash("sha256").update(`${CROP_CACHE_VERSION}\0${cacheSpec}`).digest("hex")
  const metaPath = join(CROP_META_DIR, `${key}.json`)
  if (existsSync(metaPath)) {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as {
      sha256?: unknown
      width?: unknown
      height?: unknown
    }
    if (
      typeof parsed.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(parsed.sha256) &&
      typeof parsed.width === "number" &&
      typeof parsed.height === "number"
    ) {
      const blobPath = join(CROP_BLOB_DIR, `${parsed.sha256}.png`)
      if (existsSync(blobPath)) {
        return { sha256: parsed.sha256, width: parsed.width, height: parsed.height, blobPath }
      }
    }
  }
  const cropped = compute()
  const blobPath = join(CROP_BLOB_DIR, `${cropped.sha256}.png`)
  if (!existsSync(blobPath)) {
    atomicWrite(blobPath, cropped.png)
  }
  atomicWrite(metaPath, JSON.stringify({ sha256: cropped.sha256, width: cropped.width, height: cropped.height }))
  return { sha256: cropped.sha256, width: cropped.width, height: cropped.height, blobPath }
}

/** Compute the exact calibrated terminal cell grid rectangle, clamped strictly inside the image. */
export function terminalGridRect(cellCrop: CellGridCrop, imageWidth: number, imageHeight: number): Rect {
  const x = Math.max(0, Math.min(imageWidth, Math.round(cellCrop.origin.x)))
  const y = Math.max(0, Math.min(imageHeight, Math.round(cellCrop.origin.y)))
  const right = Math.max(
    x,
    Math.min(imageWidth, Math.round(cellCrop.origin.x + cellCrop.grid.columns * cellCrop.cell.width)),
  )
  const bottom = Math.max(
    y,
    Math.min(imageHeight, Math.round(cellCrop.origin.y + cellCrop.grid.rows * cellCrop.cell.height)),
  )
  return { x, y, width: right - x, height: bottom - y }
}

/** Clamp a rectangle strictly inside `bounds` (the calibrated terminal cell grid, never window chrome or desktop). */
export function clampRectToBounds(rect: Rect, bounds: Rect): Rect {
  const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width, Math.round(rect.x)))
  const y = Math.max(bounds.y, Math.min(bounds.y + bounds.height, Math.round(rect.y)))
  const right = Math.max(x, Math.min(bounds.x + bounds.width, Math.round(rect.x + rect.width)))
  const bottom = Math.max(y, Math.min(bounds.y + bounds.height, Math.round(rect.y + rect.height)))
  return { x, y, width: right - x, height: bottom - y }
}

/** Crop `decoded` to `rect` and encode as a compact RGBA PNG. Throws loudly if the rectangle is empty. */
export function cropDecodedPng(decoded: DecodedPng, rect: Rect, label = "crop"): CroppedPng {
  const clamped = clampRectToBounds(rect, { x: 0, y: 0, width: decoded.width, height: decoded.height })
  if (clamped.width <= 0 || clamped.height <= 0) {
    throw new Error(`${label}: empty crop rectangle ${JSON.stringify(rect)} in ${decoded.width}x${decoded.height}`)
  }
  const out = new Uint8Array(clamped.width * clamped.height * 4)
  for (let row = 0; row < clamped.height; row++) {
    const srcOffset = ((clamped.y + row) * decoded.width + clamped.x) * 4
    const dstOffset = row * clamped.width * 4
    out.set(decoded.rgba.subarray(srcOffset, srcOffset + clamped.width * 4), dstOffset)
  }
  const png = encodeRgbaPng(clamped.width, clamped.height, out)
  const sha256 = createHash("sha256").update(png).digest("hex")
  return { png, width: clamped.width, height: clamped.height, sha256, rect: clamped }
}

/**
 * Crop the read cells from a decoded capture, adding `padPx` breathing room clamped STRICTLY inside
 * the calibrated terminal cell grid so no window title bar, tab bar, or desktop pixel can leak.
 */
export function cropReadCellsFromDecoded(
  decoded: DecodedPng,
  regionRectangle: Rect,
  cellCrop: CellGridCrop,
  padPx = 0,
  label = "read-cells",
): CroppedPng {
  const grid = terminalGridRect(cellCrop, decoded.width, decoded.height)
  if (grid.width <= 0 || grid.height <= 0) {
    throw new Error(`${label}: calibrated terminal grid is empty in ${decoded.width}x${decoded.height}`)
  }
  const padded: Rect = {
    x: regionRectangle.x - padPx,
    y: regionRectangle.y - padPx,
    width: regionRectangle.width + padPx * 2,
    height: regionRectangle.height + padPx * 2,
  }
  return cropDecodedPng(decoded, clampRectToBounds(padded, grid), label)
}

/** Crop the whole terminal cell grid (never window title bar, chrome, or desktop) for the "Full screenshot" view. */
export function cropTerminalGridFromDecoded(
  decoded: DecodedPng,
  cellCrop: CellGridCrop,
  label = "terminal-grid",
): CroppedPng {
  const grid = terminalGridRect(cellCrop, decoded.width, decoded.height)
  return cropDecodedPng(decoded, grid, label)
}

/** Describe a pixel rectangle in 1-based terminal cell coordinates, e.g. "row 3, column 3" or "rows 3–4, columns 3–33". */
export function describeCellRegion(regionRectangle: Rect, cellCrop: CellGridCrop): string {
  const startRow = Math.max(1, Math.round((regionRectangle.y - cellCrop.origin.y) / cellCrop.cell.height) + 1)
  const startCol = Math.max(1, Math.round((regionRectangle.x - cellCrop.origin.x) / cellCrop.cell.width) + 1)
  const rowSpan = Math.max(1, Math.round(regionRectangle.height / cellCrop.cell.height))
  const colSpan = Math.max(1, Math.round(regionRectangle.width / cellCrop.cell.width))
  const rowPart = rowSpan === 1 ? `row ${startRow}` : `rows ${startRow}–${startRow + rowSpan - 1}`
  const colPart = colSpan === 1 ? `column ${startCol}` : `from column ${startCol}`
  return `${rowPart}, ${colPart}`
}
