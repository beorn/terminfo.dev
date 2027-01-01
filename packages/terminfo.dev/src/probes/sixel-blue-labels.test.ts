/**
 * @failure In run 52981003137 the second (blue) image captures of extensions.sixel and extensions.iterm2-images
 *   stored the red captures' labels in batch.observations because unified.ts persists frames as captured rather
 *   than relabeled post-hoc. Labels must be assigned when each picture is taken (#34529 Piece 37a).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) storing frames into `batch.observations`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const originalWrite = process.stdout.write
const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-09-28T00:00:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function digestOf(tag: string) {
  return `sha256:${createHash("sha256").update(tag).digest("hex")}`
}

function solidRendering(hex: string) {
  return {
    background: hex,
    inkCount: 0,
    pixelCount: 128,
    inkCoverage: 0,
    contrast: 0,
    maskDigest: digestOf(`mask:${hex}`),
  }
}

it.each(["extensions.sixel", "extensions.iterm2-images"] as const)(
  "through runProbeBatch: %s records distinct blue-image labels in batch.observations.frames",
  async (id) => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const writes: string[] = []
    process.stdout.write = ((chunk: string | Uint8Array) => {
      writes.push(Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write

    let witnessTick = 0
    const batch = await runProbeBatch({
      ids: [id],
      ownedTerminal: ownedGeometry(),
      prepareCapture: async ({ source }) => {
        source.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      },
      capture: async ({ role, label, region }) => {
        const isBlue = label.includes("second image (blue)")
        const isWitness =
          label.includes("—") ||
          (region !== undefined &&
            region.top === region.bottom &&
            region.left === region.right &&
            label.endsWith("baseline"))
        const rect = region
          ? {
              x: (region.left - 1) * geometry.cellWidth,
              y: (region.top - 1) * geometry.cellHeight,
              width: (region.right - region.left + 1) * geometry.cellWidth,
              height: (region.bottom - region.top + 1) * geometry.cellHeight,
            }
          : { x: 0, y: 0, width: geometry.cellWidth, height: geometry.cellHeight }

        // Distinct witness digests so paint witness always succeeds, and shifted solid colours on target
        // (#ff2500 vs #ff0000 for red; #0000c4 vs #0000c0 for blue) so the second (blue) image pass runs.
        let color = "#212734"
        let tag = label
        if (label.endsWith(": capture stability 1") || label.endsWith(": capture stability 2")) {
          tag = isBlue ? "stable-blue" : "stable-red"
        } else if (isWitness || label.includes("witness")) {
          witnessTick += 1
          tag = `witness-${witnessTick}`
        } else if (label.endsWith(": pre-edit seed")) {
          color = "#212734"
          tag = `seed-${color}`
        } else if (label.endsWith(": post-sequence target")) {
          color = isBlue ? "#0000c4" : "#ff2500"
          tag = `after-${color}`
        } else if (label.endsWith(": expected frame")) {
          color = isBlue ? "#0000c0" : "#ff0000"
          tag = `expected-${color}`
        } else if (label.endsWith(": ignored-attribute frame")) {
          color = "#212734"
          tag = `ignored-${isBlue ? "blue" : "red"}`
        } else {
          witnessTick += 1
          tag = `other-${witnessTick}`
        }

        const regionDigest = digestOf(`region:${tag}`)
        const pixelsDigest = digestOf(`whole:${tag}`)
        return {
          frame: {
            role,
            label,
            capturedAt: Date.now(),
            ref: digestOf(`ref:${label}:${witnessTick}`),
            pixelsDigest,
            regionDigest,
            regionRectangle: rect,
            rendering: solidRendering(color),
          },
          trace: {},
        }
      },
    })

    expect(batch.ungradedDiagnostics).toEqual({})
    const obs = batch.observations.find((entry) => entry.featureId === id)
    expect(obs).toMatchObject({ featureId: id, outcome: "supported", assertionType: "screenshot" })

    const labels = (obs?.frames ?? []).map((frame) => frame.label)
    expect(labels).toContain(`${id}: pre-edit seed`)
    expect(labels).toContain(`${id}: post-sequence target`)
    expect(labels).toContain(`${id}: expected frame`)
    expect(labels).toContain(`${id}: ignored-attribute frame`)
    expect(labels).toContain(`${id}: second image (blue): capture stability 1`)
    expect(labels).toContain(`${id}: second image (blue): pre-edit seed`)
    expect(labels).toContain(`${id}: second image (blue): post-sequence target`)
    expect(labels).toContain(`${id}: second image (blue): expected frame`)
    expect(labels).toContain(`${id}: second image (blue): ignored-attribute frame`)

    // Every frame stored in batch.observations has a unique label (no red/blue collisions).
    const counted = new Map<string, number>()
    for (const l of labels) counted.set(l, (counted.get(l) ?? 0) + 1)
    expect([...counted.entries()].filter(([, n]) => n > 1)).toEqual([])
  },
)
