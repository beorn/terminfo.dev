/**
 * #39295 (@cto 2026-11-29 04:31Z, PNG first): an SGR pixel row grades from a capture frame's
 * `rendering.rgb`, which `renderedAxes` attaches non-enumerably so run records stay small. Grading a
 * live-completed probe happens on a REPLAY of the probe's own serialized call log
 * (packages/probes/headless-batch.ts:1030-1049), so the replayed frame has no pixels of its own. It does
 * name the retained PNG it was decoded from (`ref`) and the crop it covers (`regionRectangle`), so the
 * reader crops that PNG again — and refuses by name when it cannot.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { createCallLog, readCallLog, withCallLog } from "viprobe"
import { describe, expect, test } from "vitest"
import { attachRetainedPixels, retainedPixelsRefusal, sgrPixelsOf, setRetainedPixelSource } from "@terminfo/probe-defs"
import { renderedAxes } from "./capture-core.ts"
import { createRetainedPixelSource } from "./retained-pixel-source.ts"

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length)
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body])
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(typed))
  return Buffer.concat([head, typed, tail])
}

/** One 8-bit RGBA non-interlaced PNG (the collector's own frame format) built from raw pixels. */
const png = (width: number, height: number, rgba: number[]): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const rows = Buffer.alloc(height * (width * 4 + 1))
  for (let row = 0; row < height; row++) {
    rgba.slice(row * width * 4, (row + 1) * width * 4).forEach((byte, index) => {
      rows[row * (width * 4 + 1) + 1 + index] = byte
    })
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** A 2x1 crop: one black pixel, one white. The RGB a row reads is exactly these six bytes. */
const CROP_RGB = [0, 0, 0, 255, 255, 255]
const retained = png(2, 1, [0, 0, 0, 255, 255, 255, 255])
const retainedRef = `sha256:${createHash("sha256").update(retained).digest("hex")}`

const frame = () => ({
  kind: "pixels" as const,
  role: "after",
  label: "sample",
  capturedAt: 1,
  ref: retainedRef,
  pixelsDigest: "sha256:pixels",
  regionDigest: "sha256:region",
  rendering: renderedAxes({
    background: "#000000",
    inkColour: "#ffffff",
    inkCount: 1,
    contrast: 255,
    rgb: new Uint8Array(CROP_RGB),
    coverage: new Uint8Array([0, 255]),
  }),
  regionRectangle: { x: 0, y: 0, width: 2, height: 1 },
})

const source = () => ({
  kind: "live" as const,
  cols: 80,
  rows: 24,
  mux: "screen" as const,
  randomUUID: () => globalThis.crypto.randomUUID(),
  capture: async () => frame(),
})

const capture = (context: unknown) => (context as { capture(): Promise<unknown> }).capture() as Promise<unknown>

/** Record once, then replay exactly as headless-batch grades: from the serialized log. */
async function replayFrames(): Promise<Record<"live" | "replayed", unknown>> {
  const log = createCallLog()
  const record = withCallLog(source() as never, { mode: "record", log })
  const live = await capture(record.context)
  record.finish()
  const replay = withCallLog(null as never, { mode: "replay", log: readCallLog(JSON.parse(JSON.stringify(log))) })
  const replayed = await capture(replay.context)
  replay.finish()
  return { live, replayed }
}

const livesIn = <T>(directory: string, work: () => Promise<T> | T): Promise<T> | T => {
  setRetainedPixelSource(createRetainedPixelSource(directory))
  try {
    return work()
  } finally {
    setRetainedPixelSource(undefined)
  }
}

describe("#39295 — pixel facts across the replay boundary", () => {
  test("the live frame carries the pixels a row reads", () => {
    expect(sgrPixelsOf(frame() as never, 2)?.width).toBe(2)
  })

  test("a replayed frame reads its crop back from the retained PNG it names", async () => {
    const directory = mkdtempSync(join(tmpdir(), "retained-39295-"))
    writeFileSync(join(directory, `${retainedRef.slice("sha256:".length)}.png`), retained)
    const { live, replayed } = await replayFrames()
    const reading = await livesIn(directory, () => sgrPixelsOf(replayed as never, 2))
    expect(sgrPixelsOf(live as never, 2)?.width).toBe(2)
    expect(reading).not.toBeNull()
    // Same two colours as the live frame, measured from the retained bytes rather than remembered.
    expect(reading?.background).toBe(0x000000)
    expect(reading?.ink).toBe(0xffffff)
    expect(retainedPixelsRefusal(replayed as never)).toBeUndefined()
  })

  test("a replayed frame recovers coverage when the colour comparison reads it before RGB", async () => {
    const directory = mkdtempSync(join(tmpdir(), "retained-39295-coverage-"))
    writeFileSync(join(directory, `${retainedRef.slice("sha256:".length)}.png`), retained)
    const { replayed } = await replayFrames()
    const captured = replayed as ReturnType<typeof frame>

    livesIn(directory, () => {
      attachRetainedPixels(captured as never)
      expect(captured.rendering.coverage).toEqual(new Uint8Array([0, 255]))
      expect(captured.rendering.rgb).toEqual(new Uint8Array(CROP_RGB))
      expect(captured.rendering).toEqual({ background: "#000000", inkColour: "#ffffff", inkCount: 1, contrast: 255 })
    })
  })

  test("a replayed frame whose retained PNG is gone refuses by name and never guesses", async () => {
    const directory = mkdtempSync(join(tmpdir(), "retained-39295-missing-"))
    const { replayed } = await replayFrames()
    const reading = await livesIn(directory, () => sgrPixelsOf(replayed as never, 2))
    expect(reading).toBeNull()
    expect(retainedPixelsRefusal(replayed as never)).toMatch(/^png-missing: /u)
  })

  test("a retained PNG that does not hash to the frame's ref refuses by name", async () => {
    const directory = mkdtempSync(join(tmpdir(), "retained-39295-tampered-"))
    writeFileSync(
      join(directory, `${retainedRef.slice("sha256:".length)}.png`),
      png(2, 1, [1, 2, 3, 255, 4, 5, 6, 255]),
    )
    const { replayed } = await replayFrames()
    const reading = await livesIn(directory, () => sgrPixelsOf(replayed as never, 2))
    expect(reading).toBeNull()
    expect(retainedPixelsRefusal(replayed as never)).toMatch(/^png-digest-mismatch: /u)
  })

  test("the crop is read at the frame's own offset inside a larger retained PNG", () => {
    // 3x2 source, every pixel a different colour; the frame registers the 2x1 crop at x=1,y=1.
    // Every pixel a distinct RGB triple, so a wrong offset cannot pass: (10,11,12) (20,21,22) (30,31,32)
    // on the first row, (40,41,42) (50,51,52) (60,61,62) on the second.
    const source = png(
      3,
      2,
      [10, 11, 12, 255, 20, 21, 22, 255, 30, 31, 32, 255, 40, 41, 42, 255, 50, 51, 52, 255, 60, 61, 62, 255],
    )
    const directory = mkdtempSync(join(tmpdir(), "retained-39295-crop-"))
    const digest = createHash("sha256").update(source).digest("hex")
    writeFileSync(join(directory, `${digest}.png`), source)
    const pixels = createRetainedPixelSource(directory).crop(`sha256:${digest}`, { x: 1, y: 1, width: 2, height: 1 })
    expect(Array.from(pixels.rgb)).toEqual([50, 51, 52, 60, 61, 62])
    expect(pixels.coverage.length).toBe(2)
  })
})
