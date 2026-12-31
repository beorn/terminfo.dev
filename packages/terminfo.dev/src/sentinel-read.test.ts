import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import type { CaptureCells } from "@terminfo/probe-defs"
import { decodePngBytes } from "./png-decode.ts"
import { readThroughSentinel } from "./sentinel-read.ts"

// Real pictures of Windows Console, run 52031022502 (#45872). The console had been sent "Aé世Z" before each of them.
const picture = (name: string) =>
  decodePngBytes(readFileSync(join(import.meta.dirname, "fixtures/console-late-picture", `${name}.png`)))
const TOO_EARLY = picture("before-too-early")
const TEXT_ROW: CaptureCells = { top: 1, left: 1, bottom: 1, right: 5 }
const WITNESS_CELL: CaptureCells = { top: 3, left: 1, bottom: 3, right: 1 }

/** `before` and `after` are the pictures before and after each paint, in order; the last of each repeats. */
function read(
  after: typeof TOO_EARLY | (typeof TOO_EARLY)[],
  regions: CaptureCells[],
  before: (typeof TOO_EARLY)[] = [TOO_EARLY],
  reading = { x: 0, y: 0 },
  background?: { allowed: readonly [number, number, number] },
) {
  const writes: string[] = []
  const afters = [after].flat()
  const next = (pictures: (typeof TOO_EARLY)[]) => (pictures.length > 1 ? pictures.shift()! : pictures[0]!)
  const result = readThroughSentinel({
    source: { rows: 30, cols: 120, write: (text: string) => void writes.push(text) },
    prePaint: async () => next(before),
    capture: async (resolve) =>
      resolve({
        frame: next(afters),
        pixelGeometry: { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 },
      }),
    label: "charsets.utf8",
    sentinel: { form: "basic", rgb: [136, 23, 152] },
    regions,
    reading,
    cell: { width: 8, height: 16 },
    deadline: Date.now() + 5_000,
    ...(background && {
      otherBackground: background.allowed,
      settled: {
        origin: { x: 0, y: 0 },
        basis: "calibrated",
        pixelGeometry: { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 },
        paintClasses: {
          background: { anchor: [12, 12, 12] as const, members: new Set([0x0c0c0c]) },
          sentinel: { anchor: [136, 23, 152] as const, members: new Set([0x881798]) },
        },
      },
    }),
  })
  return { result, writes }
}

test("refuses the read whose sentinel lies on text the earlier picture did not show yet (#45872)", async () => {
  const { result, writes } = read(picture("sentinel-on-text"), [WITNESS_CELL])
  await expect(result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 1,2 looked empty, but text appeared beside it"),
    changedOutside: 134,
  })
  // Painted and cleared once: a second try would only measure the screen the first one damaged.
  expect(writes).toHaveLength(2)
  expect(writes[0]).toContain("\x1b[1;2H")
})

const TEXT_WITHOUT_E = picture("text-wiped")
test.each([
  { name: "the next picture shows the text", before: [TOO_EARLY, TEXT_WITHOUT_E], then: "sentinel-on-empty" },
  { name: "the next picture is late as well", before: [TOO_EARLY, TOO_EARLY], then: "sentinel-on-text" },
])("refuses after a first try whose paint no picture showed: $name (#45872)", async ({ before, then }) => {
  const { result } = read([TOO_EARLY, picture(then)], [WITNESS_CELL], before)
  await expect(result).rejects.toMatchObject({
    name: "SentinelFrameMoved",
    message: expect.stringContaining("cell 1,2 looked empty, but text appeared beside it"),
  })
})

/** The same picture with the cells of one row, from `left` to `right`, emptied. */
function emptied(frame: typeof TOO_EARLY, left: number, right: number) {
  const rgba = new Uint8Array(frame.rgba)
  for (let y = 0; y < 16; y++) {
    for (let x = (left - 1) * 8; x < right * 8; x++) rgba.set([12, 12, 12, 255], (y * frame.width + x) * 4)
  }
  return { ...frame, rgba }
}

test.each([
  { side: "left", from: 3, to: 5 },
  { side: "right", from: 1, to: 1 },
])("one side is enough: refuses with text only on the $side of the sentinel (#45872)", async ({ from, to }) => {
  const { result } = read(emptied(picture("sentinel-on-text"), from, to), [WITNESS_CELL])
  await expect(result).rejects.toThrow("cell 1,2 looked empty")
})

test("keeps the read when the text beside the sentinel is the compared text itself (#45872)", async () => {
  // The compared cell is the "A" in 1,1, beside the sentinel in 1,2: WezTerm's reverse-video reads look like this.
  const { result, writes } = read(emptied(picture("sentinel-on-text"), 3, 5), [
    { top: 1, left: 1, bottom: 1, right: 1 },
  ])
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
  expect(writes[0]).toContain("\x1b[1;2H")
})

test("keeps the read whose sentinel lies on empty cells, although the earlier picture was late too (#45872)", async () => {
  const { result, writes } = read(picture("sentinel-on-empty"), [TEXT_ROW])
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 }, changedOutside: 174 })
  expect(writes[0]).toContain("\x1b[2;1H")
})

/** The same picture on another background. */
function on(frame: typeof TOO_EARLY, color: readonly [number, number, number]) {
  const rgba = new Uint8Array(frame.rgba)
  for (let at = 0; at < rgba.length; at += 4) {
    if (rgba[at] === 12 && rgba[at + 1] === 12 && rgba[at + 2] === 12) rgba.set(color, at)
  }
  return { ...frame, rgba }
}

const SET = [18, 52, 86] as const
test.each([
  { name: "the calibrated one", color: [12, 12, 12] as const, refused: false },
  { name: "the one the test set", color: SET, refused: false },
  { name: "a third one", color: [18, 52, 87] as const, refused: true },
])("a test that sets the background may read a picture on $name: refused $refused", async ({ color, refused }) => {
  const pictures = [on(picture("sentinel-on-empty"), color), [TEXT_ROW], [on(TOO_EARLY, color)]] as const
  const { result } = read(pictures[0], [...pictures[1]], [...pictures[2]], undefined, { allowed: SET })
  if (refused) {
    await expect(result).rejects.toThrow("(18,52,87) differs from calibrated background anchor (12,12,12)")
  } else await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
})

test("keeps the read after the text moved up a pixel, when only the pair's lower cell reaches beside the upper one", async () => {
  // The reading says the text begins at y 1, the picture draws it at y 0: Cursor on a Mac after a resize.
  const { result } = read(picture("sentinel-on-empty"), [TEXT_ROW], [TOO_EARLY], { x: 0, y: 1 })
  await expect(result).resolves.toMatchObject({ origin: { x: 0, y: 0 } })
})
