/**
 * Decode one retained 8-bit RGBA, non-interlaced PNG (the collector's own frame format) without
 * magick, so a test can grade the exact pixels a run retained.
 *
 * The decoder itself is production code since #39295 (`../retained-png.ts`), because a replayed
 * frame's exact-colour readers crop the retained PNG again; this name stays for the tests that
 * already read a run's own artifact.
 */
export { decodeRetainedPng } from "../retained-png.ts"
