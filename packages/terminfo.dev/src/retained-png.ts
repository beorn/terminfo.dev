import { readFileSync } from "node:fs"
import type { CapturedFrame } from "./capture-core.ts"
import { decodePngBytes } from "./png-decode.ts"

/**
 * Decode one retained PNG into the collector's frame format without magick. Promoted from
 * `testing/retained-png.ts` for #39295: a replayed frame names the retained PNG it was decoded
 * from, and the exact-colour readers crop that PNG again instead of refusing.
 *
 * macOS collectors emit 8-bit RGBA; Linux collectors (Alacritty, Screen, …) emit indexed-palette
 * PNGs, so this delegates to the repo's one generic decoder ({@link decodePngBytes}, colour types
 * 0/2/3/4/6). Before #39295 it accepted only 8-bit RGBA non-interlaced and refused every Linux
 * artifact by name ("png-undecodable"), leaving every exact-colour row undecided.
 */
export function decodeRetainedPngBytes(png: Uint8Array, label: string): CapturedFrame {
  const decoded = decodePngBytes(png, label)
  return { width: decoded.width, height: decoded.height, rgba: decoded.rgba }
}

/** Decode one retained PNG from disk; see {@link decodeRetainedPngBytes}. */
export function decodeRetainedPng(path: URL | string): CapturedFrame {
  return decodeRetainedPngBytes(readFileSync(path), String(path))
}
