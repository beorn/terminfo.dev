import type { CaptureRenderingAxes } from "@terminfo/probe-defs"

/**
 * The two readings of one cropped RGBA frame: the axes a run record carries, and the frame's own view of
 * them. Moved out of `capture-core.ts` for #39295 so the retained-PNG crop reader can measure a crop
 * without importing the capture finalizer back (and closing a module cycle).
 *
 * The frame's own view is what `capture-core` attaches: the coverage and RGB arrays are non-enumerable so
 * they are readable in this process and invisible to JSON serialization.
 */
export function renderedAxes(axes: CaptureRenderingAxes): CaptureRenderingAxes {
  const rendering: CaptureRenderingAxes = {
    background: axes.background,
    inkColour: axes.inkColour,
    inkCount: axes.inkCount,
    contrast: axes.contrast,
  }
  if (axes.coverage) Object.defineProperty(rendering, "coverage", { value: axes.coverage, enumerable: false })
  if (axes.rgb) Object.defineProperty(rendering, "rgb", { value: axes.rgb, enumerable: false })
  return rendering
}

/**
 * The rendering axes of one already-cropped RGBA frame, measured from the same bytes its
 * `regionDigest` hashed, plus the per-pixel coverage they came from. Ties are broken on the lowest
 * packed colour so two identical crops never disagree about which colour is modal.
 */
export function renderingAxes(cropped: Buffer): CaptureRenderingAxes {
  const pixels = cropped.byteLength / 4
  const counts = new Map<number, number>()
  for (let index = 0; index < pixels; index++) {
    const offset = index * 4
    const packed = ((cropped[offset] ?? 0) << 16) | ((cropped[offset + 1] ?? 0) << 8) | (cropped[offset + 2] ?? 0)
    counts.set(packed, (counts.get(packed) ?? 0) + 1)
  }
  let background = 0
  let backgroundCount = -1
  for (const [packed, count] of counts) {
    if (count > backgroundCount || (count === backgroundCount && packed < background)) {
      background = packed
      backgroundCount = count
    }
  }
  // The MODAL ink colour, and the count of every pixel that is not the background: the floor the
  // reader applies is about how much ink the crop carries, not how much of it is the modal colour.
  let ink = background
  let inkMode = 0
  let inkCount = 0
  for (const [packed, count] of counts) {
    if (packed === background) continue
    inkCount += count
    if (count > inkMode || (count === inkMode && packed < ink)) {
      ink = packed
      inkMode = count
    }
  }
  const channel = (packed: number, shift: number) => (packed >> shift) & 0xff
  const distance = (packed: number) =>
    Math.max(
      Math.abs(channel(packed, 16) - channel(background, 16)),
      Math.abs(channel(packed, 8) - channel(background, 8)),
      Math.abs(channel(packed, 0) - channel(background, 0)),
    )
  const contrast = distance(ink)
  const coverage = new Uint8Array(pixels)
  const rgb = new Uint8Array(pixels * 3)
  for (let index = 0; index < pixels; index++) {
    rgb[index * 3] = cropped[index * 4] ?? 0
    rgb[index * 3 + 1] = cropped[index * 4 + 1] ?? 0
    rgb[index * 3 + 2] = cropped[index * 4 + 2] ?? 0
  }
  if (contrast > 0) {
    for (let index = 0; index < pixels; index++) {
      const offset = index * 4
      const packed = ((cropped[offset] ?? 0) << 16) | ((cropped[offset + 1] ?? 0) << 8) | (cropped[offset + 2] ?? 0)
      coverage[index] = Math.min(255, Math.round((255 * distance(packed)) / contrast))
    }
  }
  const hex = (packed: number) => `#${packed.toString(16).padStart(6, "0")}`
  return {
    background: hex(background),
    inkColour: hex(ink),
    inkCount,
    contrast,
    coverage,
    rgb,
  }
}
