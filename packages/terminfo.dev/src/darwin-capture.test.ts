/**
 * @failure A Mac picture taken after the run's own window resize is refused as "bounds changed", so no resize test can
 *   ever be read; or, the other way round, a window somebody else moved or resized is photographed as the run's own.
 * @level l2
 * @consumer createDarwinCapture through serve.ts for a hosted Mac run (extensions.reflow, #34529)
 * @testonly none
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createDarwinCapture } from "./darwin-capture.ts"

let onScreen = { id: 791, x: 0, y: 25, width: 560, height: 425 }
let directory = ""
let refusesImage = false
let shots: string[][] = []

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
      shots.push(args)
      if (refusesImage && args.includes("-l")) {
        stderr?.(Buffer.from("could not create image from window"))
        throw new Error("exit 1")
      }
      writeFileSync(args.at(-1)!, "png")
      return Buffer.alloc(0)
    }
    const { id, ...bounds } = onScreen
    const row = { id, ownerPid: 41, layer: 0, bounds, alpha: 1, onscreen: true, namePresent: true, name: "run" }
    return Buffer.from(JSON.stringify({ rows: [row], innerMs: 1 }))
  },
  convertCapture: async () => ({
    png: Buffer.from("png"),
    frame: { width: onScreen.width, height: onScreen.height, rgba: Buffer.alloc(0) },
  }),
  finishCapture: async ({ trace }: { trace: unknown }) => ({ trace }),
}))

beforeEach(() => {
  refusesImage = false
  shots = []
  onScreen = { id: 791, x: 0, y: 25, width: 560, height: 425 }
  directory = mkdtempSync(join(tmpdir(), "terminfo-darwin-capture-"))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const install = () => createDarwinCapture(directory, { appPid: 41, onRetained: () => {} })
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
  expect(shots.map((args) => args.includes("-R"))).toEqual([false])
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
