import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  RetainedPixelRefusal,
  setRetainedPixelSource,
  type CaptureRectangle,
  type RetainedCropPixels,
  type RetainedPixelSource,
} from "@terminfo/probe-defs"
import { decodeRetainedPngBytes } from "./retained-png.ts"
import { renderingAxes } from "./rendering-axes.ts"

/**
 * The one decoder behind `attachRetainedPixels` (#39295, @cto 2026-11-29 04:31Z): a run's artifacts are
 * `<sha256>.png` files in the directory the capture arm retains into, so a replayed frame's crop is
 * decoded from exactly the bytes its `pixelsDigest` hashed and its `ref` names.
 *
 * The digest is verified before anything is cropped: a mismatch is a refusal, never a best guess, because
 * a crop from the wrong image would be a pixel fact about some other frame.
 */
export function createRetainedPixelSource(directory: string): RetainedPixelSource {
  const decoded = new Map<string, { width: number; height: number; rgba: Uint8Array }>()
  const crops = new Map<string, RetainedCropPixels>()
  return {
    crop(pngRef: string, rectangle: CaptureRectangle): RetainedCropPixels {
      const stem = /^sha256:([0-9a-f]{64})$/u.exec(pngRef)?.[1]
      if (stem === undefined) {
        throw new RetainedPixelRefusal("png-missing", `frame names ${pngRef}, which is not a sha256 PNG digest`)
      }
      const { x, y, width, height } = rectangle
      if (
        ![x, y, width, height].every((value) => Number.isSafeInteger(value)) ||
        width < 1 ||
        height < 1 ||
        x < 0 ||
        y < 0
      ) {
        throw new RetainedPixelRefusal(
          "crop-outside-png",
          `frame registers ${String(width)}x${String(height)}+${String(x)}+${String(y)}, which is not a pixel rectangle`,
        )
      }
      const key = `${stem}@${String(x)},${String(y)},${String(width)}x${String(height)}`
      const cached = crops.get(key)
      if (cached !== undefined) return cached
      const path = join(directory, `${stem}.png`)
      let frame: { width: number; height: number; rgba: Uint8Array } | undefined
      if (decoded.has(stem)) {
        frame = decoded.get(stem)
      } else {
        let bytes: Buffer
        try {
          bytes = readFileSync(path)
        } catch (error) {
          throw new RetainedPixelRefusal(
            "png-missing",
            `retained PNG ${stem}.png is not in ${directory}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        const actual = createHash("sha256").update(bytes).digest("hex")
        if (actual !== stem) {
          throw new RetainedPixelRefusal("png-digest-mismatch", `retained ${stem}.png hashes to ${actual}`)
        }
        try {
          frame = decodeRetainedPngBytes(bytes, `${stem}.png`)
        } catch (error) {
          throw new RetainedPixelRefusal(
            "png-undecodable",
            `retained ${stem}.png: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        decoded.set(stem, frame)
      }
      if (x + width > frame.width || y + height > frame.height) {
        throw new RetainedPixelRefusal(
          "crop-outside-png",
          `frame registers ${String(width)}x${String(height)}+${String(x)}+${String(y)} on a ${String(frame.width)}x${String(frame.height)} PNG`,
        )
      }
      const cropped = new Uint8Array(width * height * 4)
      for (let row = 0; row < height; row++) {
        const from = ((y + row) * frame.width + x) * 4
        cropped.set(frame.rgba.subarray(from, from + width * 4), row * width * 4)
      }
      const axes = renderingAxes(cropped)
      const pixels: RetainedCropPixels = { rgb: axes.rgb!, coverage: axes.coverage! }
      crops.set(key, pixels)
      return pixels
    },
  }
}

/**
 * Install the reader for one run's artifact directory. Every capture in a collector process retains into
 * the same directory, and the replay that grades its rows runs in that process, so this is the one wiring
 * that serves both the live frame and the replayed one.
 */
export function installRetainedPixelSource(directory: string): void {
  setRetainedPixelSource(createRetainedPixelSource(directory))
}
