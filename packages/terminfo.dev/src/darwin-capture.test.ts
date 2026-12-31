/**
 * @failure A Mac picture taken after the run's own window resize is refused as "bounds changed", so no resize test can
 *   ever be read; or, the other way round, a window somebody else moved or resized, or another window or process, is
 *   photographed as the run's own.
 * @level l2
 * @consumer createDarwinCapture through serve.ts for a hosted Mac run (extensions.reflow, #34529)
 * @testonly none
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OTHER_WINDOW_OPENED } from "@terminfo/probe-defs"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createDarwinCapture } from "./darwin-capture.ts"

const own = { id: 791, ownerPid: 41, x: 0, y: 25, width: 560, height: 425 }
let onScreen = own
/** Window ids given to screencapture, in order. */
let photographed: string[] = []
/** Runs while the picture is being taken, after every check that comes before it. */
let duringPicture = () => {}
let directory = ""
let refusesImage = false
/** Optional 1-based screencapture shot number that fails during a series. */
let failShotNumber: number | undefined
/** Foreign window placed ahead of (or behind) ours in CG z-order. */
let foreign:
  | {
      id: number
      ownerPid: number
      x: number
      y: number
      width: number
      height: number
      inFront: boolean
      layer?: number
    }
  | undefined
/** Number of osascript census calls and convertCapture calls observed. */
let censusCalls = 0
let convertCalls = 0
let lastConvertBytes: Buffer | undefined
let nextConvert:
  | (() => { png: Buffer; frame: { width: number; height: number; rgba: Uint8Array } })
  | undefined
/** A second window of the same program. */
let second: { id: number; width: number; height: number; onscreen: boolean } | undefined

const { finishCapture } = vi.hoisted(() => ({
  finishCapture: vi.fn(
    async ({ trace, source }: { trace: unknown; source?: { captureStartedAt?: number; capturedAt?: number } }) => ({
      frame: { captureStartedAt: source?.captureStartedAt, capturedAt: source?.capturedAt },
      trace,
    }),
  ),
}))

vi.mock("./capture-core.ts", async (original) => ({
  ...(await original<typeof import("./capture-core.ts")>()),
  converterIdentity: async () => "fixture",
  command: async (
    file: string,
    args: string[],
    _input: unknown,
    _deadline: unknown,
    stderr?: (out: Buffer) => void,
  ) => {
    if (file.endsWith("screencapture")) {
      photographed.push(args[args.indexOf("-l") + 1]!)
      if ((refusesImage || failShotNumber === photographed.length) && args.includes("-l")) {
        stderr?.(Buffer.from("could not create image from window"))
        throw new Error("exit 1")
      }
      writeFileSync(args.at(-1)!, "png")
      duringPicture()
      return Buffer.alloc(0)
    }
    censusCalls += 1
    const { id, ownerPid, ...bounds } = onScreen
    const row = { id, ownerPid, layer: 0, bounds, alpha: 1, onscreen: true, namePresent: true, name: "run" }
    const other = second && {
      ...row,
      id: second.id,
      bounds: { x: 382, y: 256, width: second.width, height: second.height },
      onscreen: second.onscreen,
      name: null,
    }
    const foreignRow = foreign && {
      id: foreign.id,
      ownerPid: foreign.ownerPid,
      identityOnly: true,
      layer: foreign.layer ?? 0,
      bounds: { x: foreign.x, y: foreign.y, width: foreign.width, height: foreign.height },
      alpha: 1,
      onscreen: true,
    }
    const rows: unknown[] = []
    if (foreignRow && foreign!.inFront) rows.push(foreignRow)
    rows.push(row)
    if (other) rows.push(other)
    if (foreignRow && !foreign!.inFront) rows.push(foreignRow)
    return Buffer.from(JSON.stringify({ rows, innerMs: 1 }))
  },
  convertCapture: async (input: { bytes: Buffer }) => {
    convertCalls += 1
    lastConvertBytes = input.bytes
    if (nextConvert) {
      const fn = nextConvert
      nextConvert = undefined
      return fn()
    }
    return {
      png: Buffer.from("png"),
      frame: { width: onScreen.width, height: onScreen.height, rgba: Buffer.alloc(0) },
    }
  },
  finishCapture,
}))

beforeEach(() => {
  refusesImage = false
  failShotNumber = undefined
  foreign = undefined
  censusCalls = 0
  convertCalls = 0
  lastConvertBytes = undefined
  nextConvert = undefined
  second = undefined
  onScreen = own
  photographed = []
  duringPicture = () => {}
  finishCapture.mockClear()
  directory = mkdtempSync(join(tmpdir(), "terminfo-darwin-capture-"))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const install = (expectedWindowId?: number) =>
  createDarwinCapture(directory, { appPid: 41, expectedWindowId, onRetained: () => {} })
const picture = (capture: Awaited<ReturnType<typeof install>>) =>
  capture.captureRaw({ featureId: "extensions.reflow", role: "target", label: "fixture" })

test("a picture after the run's own resize shows the new size, and the old one again afterwards", async () => {
  const capture = await install()
  onScreen = { ...onScreen, width: 420 }
  capture.ownResize({ width: 420.4, height: 425 })
  expect((await picture(capture)).result).toMatchObject({ trace: { window: { id: 791, bounds: { width: 420 } } } })
  onScreen = { ...onScreen, width: 560 }
  capture.ownResize({ width: 560, height: 425 })
  expect((await picture(capture)).result).toMatchObject({ trace: { window: { bounds: { width: 560 } } } })
})

test("a refused window picture stays a named failure, never a piece of the screen", async () => {
  const capture = await install()
  refusesImage = true
  await expect(picture(capture)).rejects.toThrow("no screen region is taken in its place")
  expect(photographed).toEqual(["791"])
})

test.each([
  ["a size nobody announced", {}, undefined],
  ["another size than the announced one", { width: 421 }, { width: 420, height: 425 }],
  ["another place", { width: 420, x: 7 }, { width: 420, height: 425 }],
])("refuses a window with %s", async (_name, change, announced) => {
  const capture = await install()
  onScreen = { ...onScreen, width: 420, ...change }
  if (announced) capture.ownResize(announced)
  await expect(picture(capture)).rejects.toThrow("identity or bounds changed during capture")
})

describe.each([
  ["another window of our app", { id: 792 }, undefined, "identity or bounds changed during capture"],
  ["a window of another process", { ownerPid: 77 }, undefined, "requires one owned visible window for app PID 41"],
  ["another window than the named one", { id: 792 }, 791, "names no window with that id for app PID 41"],
  [
    "another process under the named window's id",
    { ownerPid: 77 },
    791,
    "is owned by PID 77, not the launched app PID 41",
  ],
] as const)("%s", (_name, change, named, refusal) => {
  test("is not photographed", async () => {
    const capture = await install(named)
    onScreen = { ...own, ...change }
    await expect(picture(capture)).rejects.toThrow(refusal)
    expect(photographed).toEqual([])
  })

  test("in place of ours while the picture was taken: the picture is thrown away", async () => {
    const capture = await install(named)
    duringPicture = () => (onScreen = { ...own, ...change })
    await expect(picture(capture)).rejects.toThrow(refusal)
    expect(photographed).toEqual(["791"])
    expect(finishCapture).not.toHaveBeenCalled()
  })
})

/** cmux, Mac run 52832574210: a clipboard query, and a second window of its own, 260 by 224. */
test.each(["unique", "largest"] as const)(
  "keeps a picture of a window the program opened since the start, chosen by %s",
  async (windowSelection) => {
    second = { id: 44, width: 260, height: 224, onscreen: false }
    const capture = await createDarwinCapture(directory, { appPid: 41, windowSelection, onRetained: () => {} })
    const alone = () =>
      capture.captureRaw({ featureId: "extensions.osc52-read", role: "target", label: "fixture", noOtherWindow: true })
    expect((await alone()).result).toMatchObject({ trace: { window: { id: 791 } } })
    second.onscreen = true
    photographed = []
    await expect(alone()).rejects.toThrow(`${OTHER_WINDOW_OPENED} (260x224, title null, picture other-window-44.png)`)
    expect(photographed).toEqual(["44"])
    expect(readFileSync(join(directory, "other-window-44.png"), "utf8")).toBe("png")
    if (windowSelection === "largest") await expect(picture(capture)).resolves.toBeDefined()
  },
)

test("a second window that was there from the start is no question", async () => {
  second = { id: 44, width: 260, height: 224, onscreen: true }
  const capture = await install()
  await expect(
    capture.captureRaw({ featureId: "extensions.osc52-read", role: "target", label: "fixture", noOtherWindow: true }),
  ).resolves.toBeDefined()
})

const blinkSeriesRequests = (count = 16) =>
  Array.from({ length: count }, (_, index) => ({
    offsetMs: 0,
    checkpoint: { featureId: "sgr.blink", role: "target" as const, label: `sgr.blink sample ${index}` },
  }))
const seriesOrigin = { origin: { x: 10, y: 20 }, basis: "calibrated test origin" }

test("blink series checks the window once before and once after, converts at the end, and stamps both start and end times", async () => {
  const capture = await install()
  censusCalls = 0
  convertCalls = 0
  lastConvertBytes = undefined
  nextConvert = undefined
  let convertsDuringShots = 0
  duringPicture = () => {
    convertsDuringShots += convertCalls
  }
  const results = await capture.captureSeries(blinkSeriesRequests(16), seriesOrigin)
  expect(results).toHaveLength(16)
  expect(photographed).toHaveLength(16)
  expect(censusCalls).toBe(2)
  expect(convertsDuringShots).toBe(0)
  expect(convertCalls).toBe(16)
  for (const item of results) {
    const frame = item.frame as { captureStartedAt?: number; capturedAt?: number }
    expect(frame.captureStartedAt).toBeTypeOf("number")
    expect(frame.capturedAt).toBeTypeOf("number")
    expect(frame.captureStartedAt!).toBeLessThanOrEqual(frame.capturedAt!)
  }
})

test("blink series gives no result when the window moved during the series", async () => {
  const capture = await install()
  duringPicture = () => {
    if (photographed.length === 8) onScreen = { ...own, x: own.x + 12 }
  }
  await expect(capture.captureSeries(blinkSeriesRequests(16), seriesOrigin)).rejects.toThrow(
    "identity or bounds changed during capture",
  )
  expect(finishCapture).not.toHaveBeenCalled()
})

test("blink series gives no result when a foreign window sits overlapping in front at the end", async () => {
  const capture = await install()
  duringPicture = () => {
    if (photographed.length === 16) {
      foreign = { id: 901, ownerPid: 99, x: 50, y: 50, width: 200, height: 200, inFront: true }
    }
  }
  await expect(capture.captureSeries(blinkSeriesRequests(16), seriesOrigin)).rejects.toThrow(
    "foreign window 901 (PID 99, layer 0) overlaps owned window 791 in front during restore confirmation",
  )
  expect(finishCapture).not.toHaveBeenCalled()
})

test("blink series rejects a modal dialog in front (layer 8) and ignores system chrome (layer 24)", async () => {
  const capture = await install()
  foreign = { id: 904, ownerPid: 99, x: 50, y: 50, width: 200, height: 200, inFront: true, layer: 8 }
  await expect(capture.captureSeries(blinkSeriesRequests(4), seriesOrigin)).rejects.toThrow(
    "foreign window 904 (PID 99, layer 8) overlaps owned window 791 in front during window census",
  )
  expect(finishCapture).not.toHaveBeenCalled()
  foreign = { id: 905, ownerPid: 99, x: 0, y: 0, width: 560, height: 31, inFront: true, layer: 24 }
  await expect(capture.captureSeries(blinkSeriesRequests(4), seriesOrigin)).resolves.toHaveLength(4)
})

test("blink series ignores a foreign window behind ours or non-overlapping in front", async () => {
  const capture = await install()
  foreign = { id: 902, ownerPid: 99, x: 50, y: 50, width: 200, height: 200, inFront: false }
  await expect(capture.captureSeries(blinkSeriesRequests(4), seriesOrigin)).resolves.toHaveLength(4)
  foreign = { id: 903, ownerPid: 99, x: 900, y: 900, width: 200, height: 200, inFront: true }
  await expect(capture.captureSeries(blinkSeriesRequests(4), seriesOrigin)).resolves.toHaveLength(4)
})

test("blink series gives no result when one of the 16 pictures fails (never a shorter series)", async () => {
  const capture = await install()
  failShotNumber = 7
  await expect(capture.captureSeries(blinkSeriesRequests(16), seriesOrigin)).rejects.toThrow(
    "no screen region is taken in its place",
  )
  expect(photographed).toHaveLength(7)
  expect(finishCapture).not.toHaveBeenCalled()
})

test("blink series gives no result when the closing sentinel origin check fails", async () => {
  const capture = await install()
  await expect(
    capture.captureSeries(blinkSeriesRequests(4), seriesOrigin, async () => {
      throw new Error("sgr.blink series text origin moved")
    }),
  ).rejects.toThrow("sgr.blink series text origin moved")
  expect(finishCapture).not.toHaveBeenCalled()
})

test("series runs beforeShot right before each picture, after pre-check and before post-check and conversion", async () => {
  const capture = await install()
  censusCalls = 0
  convertCalls = 0
  lastConvertBytes = undefined
  nextConvert = undefined
  const order: string[] = []
  duringPicture = () => {
    order.push(`shot-${photographed.length}:census=${censusCalls}:convert=${convertCalls}`)
  }
  const results = await capture.captureSeries(
    [
      {
        offsetMs: 0,
        checkpoint: { featureId: "modes.synchronized-output", role: "target", label: "held 1" },
        beforeShot: () => order.push(`write-mode-on:census=${censusCalls}:convert=${convertCalls}`),
      },
      {
        offsetMs: 0,
        checkpoint: { featureId: "modes.synchronized-output", role: "target", label: "held 2" },
      },
      {
        offsetMs: 0,
        checkpoint: { featureId: "modes.synchronized-output", role: "control", label: "released" },
        beforeShot: () => order.push(`write-mode-off:census=${censusCalls}:convert=${convertCalls}`),
      },
    ],
    seriesOrigin,
  )
  expect(results).toHaveLength(3)
  expect(censusCalls).toBe(2)
  expect(convertCalls).toBe(3)
  expect(order).toEqual([
    "write-mode-on:census=1:convert=0",
    "shot-1:census=1:convert=0",
    "shot-2:census=1:convert=0",
    "write-mode-off:census=1:convert=0",
    "shot-3:census=1:convert=0",
  ])
  for (const item of results) {
    const frame = item.frame as { captureStartedAt?: number; capturedAt?: number }
    expect(frame.captureStartedAt).toBeTypeOf("number")
    expect(frame.capturedAt).toBeTypeOf("number")
    expect(frame.captureStartedAt!).toBeLessThanOrEqual(frame.capturedAt!)
  }
})

test("series gives no result when the window number or process changes between the two checks", async () => {
  const capture = await install()
  duringPicture = () => {
    if (photographed.length === 2) onScreen = { ...own, id: 792 }
  }
  await expect(capture.captureSeries(blinkSeriesRequests(3), seriesOrigin)).rejects.toThrow(
    "names no window with that id for app PID 41",
  )
  expect(finishCapture).not.toHaveBeenCalled()

  onScreen = own
  photographed = []
  const capture2 = await install()
  duringPicture = () => {
    if (photographed.length === 2) onScreen = { ...own, ownerPid: 77 }
  }
  await expect(capture2.captureSeries(blinkSeriesRequests(3), seriesOrigin)).rejects.toThrow(
    "is owned by PID 77, not the launched app PID 41",
  )
  expect(finishCapture).not.toHaveBeenCalled()
})

test("Piece 78b: acquireRaw zeroes raw bytes, png, and decoded rgba whenever post-capture conversion or scale check throws", async () => {
  const capture = await install()
  // 1. Throw inside convertCapture: raw captured bytes must be zeroed.
  nextConvert = () => {
    expect(lastConvertBytes && lastConvertBytes[0]).not.toBe(0)
    throw new Error("conversion exploded")
  }
  await expect(
    capture.acquireRaw({ featureId: "erase.screen.scrollback", role: "target", label: "convert-throw" }),
  ).rejects.toThrow("conversion exploded")
  expect(lastConvertBytes).toBeDefined()
  expect(Array.from(lastConvertBytes!).every((b) => b === 0)).toBe(true)

  // 2. Throw inside requireDarwinScale (wrong decoded dimensions): bytes, png, and decoded rgba must ALL be zeroed.
  const pngRef = Buffer.from([11, 22, 33, 44])
  const rgbaRef = new Uint8Array([55, 66, 77, 255])
  nextConvert = () => ({
    png: pngRef,
    frame: { width: own.width * 2, height: own.height, rgba: rgbaRef },
  })
  await expect(
    capture.acquireRaw({ featureId: "erase.screen.scrollback", role: "target", label: "scale-throw" }),
  ).rejects.toThrow()
  expect(Array.from(lastConvertBytes!).every((b) => b === 0)).toBe(true)
  expect(pngRef[0]).toBe(0)
  expect(Array.from(pngRef).every((b) => b === 0)).toBe(true)
  expect(rgbaRef[0]).toBe(0)
  expect(Array.from(rgbaRef).every((b) => b === 0)).toBe(true)
})
