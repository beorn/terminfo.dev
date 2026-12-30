/**
 * @failure A Mac picture taken after the run's own window resize is refused as "bounds changed", so no resize test can
 *   ever be read; or, the other way round, a window somebody else moved or resized, or another window or process, is
 *   photographed as the run's own.
 * @level l2
 * @consumer createDarwinCapture through serve.ts for a hosted Mac run (extensions.reflow, #34529)
 * @testonly none
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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

const { finishCapture } = vi.hoisted(() => ({
  finishCapture: vi.fn(async ({ trace }: { trace: unknown }) => ({ trace })),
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
      if (refusesImage && args.includes("-l")) {
        stderr?.(Buffer.from("could not create image from window"))
        throw new Error("exit 1")
      }
      writeFileSync(args.at(-1)!, "png")
      duringPicture()
      return Buffer.alloc(0)
    }
    const { id, ownerPid, ...bounds } = onScreen
    const row = { id, ownerPid, layer: 0, bounds, alpha: 1, onscreen: true, namePresent: true, name: "run" }
    return Buffer.from(JSON.stringify({ rows: [row], innerMs: 1 }))
  },
  convertCapture: async () => ({
    png: Buffer.from("png"),
    frame: { width: onScreen.width, height: onScreen.height, rgba: Buffer.alloc(0) },
  }),
  finishCapture,
}))

beforeEach(() => {
  refusesImage = false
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
