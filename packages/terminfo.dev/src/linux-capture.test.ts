/**
 * @failure A Linux picture shows another process's window, or the run's own window after somebody moved or covered it,
 *   and its pixels decide a row about our app.
 * @level l2
 * @consumer createLinuxCapture through serve.ts, for every Linux row that reads a picture (#34529)
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createLinuxCapture } from "./linux-capture.ts"

const ROOT = "706"
const OWN = "4194314"
const HELPER = "6291457"
const FOREIGN = "8388609"
const HELPER_PID = "51"

/** A pretend X server: who owns which window, what is visible, and which window was photographed. */
let screen: {
  owner: Record<string, string>
  visible: string[]
  place: Record<string, [x: number, y: number, width: number, height: number]>
  photographed: string[]
  /** Runs while the picture is being taken, after every check that comes before it. */
  duringPicture?: () => void
}
let directory = ""

const { finishCapture } = vi.hoisted(() => ({
  finishCapture: vi.fn(async ({ trace }: { trace: unknown }) => ({ trace })),
}))
vi.mock("./capture-core.ts", () => ({
  converterIdentity: async () => "fixture",
  command: async (file: string, args: string[]) => Buffer.from(answer(file, args)),
  convertCapture: async () => ({
    png: Buffer.from("png"),
    frame: { width: 800, height: 600, rgba: Buffer.alloc(0) },
  }),
  finishCapture,
}))

function answer(file: string, args: string[]): string {
  if (file === "xdpyinfo") return "  dimensions:    1280x800 pixels (338x211 millimeters)\n  root window id:    0x2c2\n"
  if (file === "xwd") {
    screen.photographed.push(args[args.indexOf("-id") + 1]!)
    screen.duringPicture?.()
    return "picture"
  }
  const last = args.at(-1)!
  if (args[0] === "search") {
    const pid = args[args.indexOf("--pid") + 1]
    return `${(args.includes("--pid") ? screen.visible.filter((id) => screen.owner[id] === pid) : [ROOT, ...screen.visible]).join("\n")}\n`
  }
  if (args[0] === "getwindowpid") return `${screen.owner[last]}\n`
  if (args[0] === "getwindowgeometry") {
    const [x, y, width, height] = screen.place[last]!
    return `WINDOW=${last}\nX=${x}\nY=${y}\nWIDTH=${width}\nHEIGHT=${height}\nSCREEN=0\n`
  }
  throw new Error(`unexpected command ${file} ${args.join(" ")}`)
}

// The collector looks for the terminal among its own ancestors: here this very process stands for it.
const path = realpathSync("/proc/self/exe")
const executable = { path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") }

beforeEach(() => {
  vi.stubEnv("DISPLAY", ":77")
  vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", HELPER)
  vi.stubEnv("TERMINFO_FOCUS_HELPER_PID", HELPER_PID)
  directory = mkdtempSync(join(tmpdir(), "terminfo-linux-capture-"))
  finishCapture.mockClear()
  screen = {
    owner: { [OWN]: String(process.pid), [HELPER]: HELPER_PID, [FOREIGN]: "77" },
    visible: [OWN, HELPER],
    place: { [OWN]: [0, 0, 800, 600], [HELPER]: [900, 0, 200, 100], [FOREIGN]: [0, 0, 800, 600] },
    photographed: [],
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

const install = () => createLinuxCapture(directory, executable, () => {})
const picture = (capture: Awaited<ReturnType<typeof install>>) =>
  capture.captureRaw({ featureId: "sgr.bold", role: "target", label: "fixture" })

test("the picture is of the run's own window, and says whose it is", async () => {
  const { result } = await picture(await install())
  expect(screen.photographed).toEqual([OWN])
  expect(result).toMatchObject({ trace: { windowId: OWN, kittyPid: process.pid } })
})

type Case = [name: string, change: () => void, refusal: string]

const wrong: Case[] = [
  ["the window belongs to another process", () => (screen.owner[OWN] = "77"), "no longer belongs to Kitty"],
  ["another window appeared", () => (screen.visible = [OWN, HELPER, FOREIGN]), "only its owned visible top-level"],
  ["the window is gone", () => (screen.visible = [HELPER]), "only its owned visible top-level"],
  ["the window moved", () => (screen.place[OWN] = [5, 0, 800, 600]), "geometry changed during sgr.bold"],
  ["the window has another size", () => (screen.place[OWN] = [0, 0, 800, 590]), "geometry changed during sgr.bold"],
]

test.each<Case>([
  ...wrong,
  ["the helper lies over the window", () => (screen.place[HELPER] = [700, 0, 200, 100]), "intersects the owned"],
  ["the helper belongs to another process", () => (screen.owner[HELPER] = "77"), "not the recorded PID"],
  ["the helper is gone", () => (screen.visible = [OWN]), "is not a visible top-level window during capture"],
])("no picture is taken when %s", async (_name, change, refusal) => {
  const capture = await install()
  change()
  await expect(picture(capture)).rejects.toThrow(refusal)
  expect(screen.photographed).toEqual([])
})

test.each(wrong)("a picture is thrown away when, while it was taken, %s", async (_name, change, refusal) => {
  const capture = await install()
  screen.duringPicture = change
  await expect(picture(capture)).rejects.toThrow(refusal)
  expect(screen.photographed).toEqual([OWN])
  expect(finishCapture).not.toHaveBeenCalled()
})

test("a run without a helper refuses every second window", async () => {
  vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", "")
  await expect(install()).rejects.toThrow("only its owned visible top-level window")
  screen.visible = [OWN]
  await picture(await install())
  expect(screen.photographed).toEqual([OWN])
})
