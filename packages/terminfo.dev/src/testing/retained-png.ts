import { readFileSync } from "node:fs"
import type { CapturedFrame } from "../capture-core.ts"
import { decodeRetainedPngBytes } from "../retained-png.ts"

/**
 * Decode one retained PNG from a run's own artifact so a test can grade the exact pixels that run
 * kept, without magick.
 *
 * The decoder itself is production code since #39295 (`../retained-png.ts`, {@link decodeRetainedPngBytes}),
 * because a replayed frame's exact-colour readers crop the retained PNG again. What only a test does
 * is open the file, and that reading lives here: the production module exports no test-only reader, so
 * the `@testonly` gate has nothing to ratchet and production keeps the byte decoder it really uses.
 */
export function decodeRetainedPng(path: URL | string): CapturedFrame {
  return decodeRetainedPngBytes(readFileSync(path), String(path))
}
