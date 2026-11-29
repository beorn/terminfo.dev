import type { CaptureRectangle, ObservationFrame } from "./types.ts"

/**
 * #39295 (@cto 2026-11-29 04:31Z): exact crop pixels across a replay, from the run's own retained PNG.
 *
 * A frame's `rendering.rgb` and `rendering.coverage` are defined non-enumerably on purpose, so they never
 * reach a stored run record — a full-run record would carry millions of compared pixels. Every pixel
 * frame does name the retained PNG it was decoded from (`ref`, the sha256 of the PNG bytes) and the exact
 * rectangle its crop covers (`regionRectangle`), so the bytes are still in the run's artifacts. A reader
 * that needs exact colours on replay therefore crops that PNG again instead of refusing.
 *
 * The decode stays out of this module: probe definitions run against a log, and where the artifacts live is
 * the collector's knowledge. It arrives through {@link setRetainedPixelSource}, once per process, and is
 * consumed lazily — a frame whose pixels nobody reads costs nothing.
 */

/** One frame's crop as the exact-colour readers consume it: three bytes of RGB per pixel, plus coverage. */
export interface RetainedCropPixels {
  readonly rgb: Uint8Array
  readonly coverage: Uint8Array
}

/** The one place a retained crop is decoded. An implementation reads the PNG and crops `rectangle` out of it. */
export interface RetainedPixelSource {
  crop(pngRef: string, rectangle: CaptureRectangle): RetainedCropPixels
}

/** A retained crop could not be read, named by cause. Never a fallback: the reader then refuses the row. */
export class RetainedPixelRefusal extends Error {
  constructor(
    readonly code: "png-missing" | "png-digest-mismatch" | "png-undecodable" | "crop-outside-png",
    message: string,
  ) {
    super(message)
    this.name = "RetainedPixelRefusal"
  }
}

let retainedSource: RetainedPixelSource | undefined
const refusals = new WeakMap<object, string>()

/** Install (or clear) the process's retained-crop decoder. */
export function setRetainedPixelSource(source: RetainedPixelSource | undefined): void {
  retainedSource = source
}

/**
 * Attach a frame's crop pixels, lazily, from the retained PNG it names. A frame that already carries them
 * (a live capture), a text frame, or one with no registered crop is untouched.
 */
export function attachRetainedPixels(frame: ObservationFrame | undefined): void {
  if (frame === undefined || frame.kind === "text-cells") return
  const rendering = frame.rendering
  const rectangle = frame.regionRectangle
  if (rendering === undefined || rectangle === undefined || rendering.rgb !== undefined) return
  if (!Object.isExtensible(rendering)) return
  const ref = frame.ref
  let settled: RetainedCropPixels | undefined
  let attempted = false
  Object.defineProperty(rendering, "rgb", {
    enumerable: false,
    configurable: true,
    get() {
      if (!attempted) {
        attempted = true
        try {
          if (retainedSource === undefined) {
            throw new RetainedPixelRefusal(
              "png-missing",
              `no retained pixel source is installed in this process, so the crop ${ref} names cannot be read`,
            )
          }
          settled = retainedSource.crop(ref, rectangle)
        } catch (error) {
          refusals.set(
            rendering,
            error instanceof RetainedPixelRefusal
              ? `${error.code}: ${error.message}`
              : `crop-refused: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      if (settled === undefined) return undefined
      const pixels = settled
      // A read that succeeded settles both facts, so the second read is a plain one.
      Object.defineProperty(rendering, "coverage", { value: pixels.coverage, enumerable: false, configurable: true })
      Object.defineProperty(rendering, "rgb", { value: pixels.rgb, enumerable: false, configurable: true })
      return pixels.rgb
    },
  })
}

/** The named reason this frame's retained crop could not be read, once something tried. */
export function retainedPixelsRefusal(frame: ObservationFrame | undefined): string | undefined {
  const rendering = frame?.rendering
  return rendering === undefined ? undefined : refusals.get(rendering)
}
