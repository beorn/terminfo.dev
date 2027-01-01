/**
 * @failure A key or a click on Linux goes to another window than the run's own, and the app's silence reads as a
 *   missing feature; or a focus test counts a change of focus that never happened; or the helper window lies over
 *   cells that a picture reads.
 * @level l2
 * @consumer createLinuxInput through serve.ts, for every Linux run that presses keys, clicks or moves focus (#34529)
 * @testonly none
 */
import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { createLinuxInput } from "./linux-input.ts"

const OWN = "4194314"
const HELPER = "6291457"
const FOREIGN = "8388609"

/** A pretend X server: what xdotool answers, and which window each key and click arrived in. */
let screen: {
  extensions: string
  ownWindows: string[]
  place: Record<string, [x: number, y: number, width: number, height: number]>
  focus: string
  /** Windows that never take the focus. */
  refusesFocus: string[]
  /** What xdotool names under the pointer; GTK under Xvfb names 0 for the run's own window. */
  underPointer: string
  /** The size a resize lands on, when it isn't the one asked for. */
  landsOn?: [number, number]
  arrived: string[]
}

vi.mock("./capture-core.ts", () => ({
  command: async (file: string, args: string[]) => Buffer.from(answer(file, args)),
}))

function answer(file: string, args: string[]): string {
  if (file === "xdpyinfo") return `number of extensions:    2\n    ${screen.extensions}\n`
  const [verb, ...rest] = args
  const last = rest.at(-1)!
  switch (verb) {
    case "search":
      return `${screen.ownWindows.join("\n")}\n`
    case "getwindowgeometry": {
      const [x, y, width, height] = screen.place[last]!
      return `WINDOW=${last}\nX=${x}\nY=${y}\nWIDTH=${width}\nHEIGHT=${height}\nSCREEN=0\n`
    }
    case "windowfocus":
      if (!screen.refusesFocus.includes(last)) screen.focus = last
      return ""
    case "getwindowfocus":
      return `${screen.focus}\n`
    case "getmouselocation":
      return `X=400\nY=300\nSCREEN=0\nWINDOW=${screen.underPointer}\n`
    case "mousemove":
      return ""
    case "windowsize":
      screen.place[rest[0]!]!.splice(2, 2, ...(screen.landsOn ?? [Number(rest[1]), Number(rest[2])]))
      return ""
    // `--window 0` sends to whatever holds the focus.
    case "key":
    case "click":
    case "mousedown":
    case "mouseup":
      screen.arrived.push(`${verb} ${last} in ${screen.focus}`)
      return ""
    default:
      throw new Error(`unexpected command ${file} ${args.join(" ")}`)
  }
}

// The collector looks for the terminal among its own ancestors: here this very process stands for it.
const path = realpathSync("/proc/self/exe")
const executable = { path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") }

beforeEach(() => {
  vi.stubEnv("DISPLAY", ":77")
  vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", HELPER)
  screen = {
    extensions: "XTEST",
    ownWindows: [OWN],
    place: { [OWN]: [0, 0, 800, 600], [HELPER]: [900, 0, 200, 100] },
    focus: OWN,
    refusesFocus: [],
    underPointer: OWN,
    arrived: [],
  }
})
afterEach(() => vi.unstubAllEnvs())

test("a key and a click arrive in the run's own window, wherever the focus was", async () => {
  const input = await createLinuxInput(executable)
  screen.focus = FOREIGN
  await input.injectKey("a")
  screen.focus = FOREIGN
  await input.injectClick(1)
  screen.underPointer = "0"
  await input.injectClick(4)
  expect(screen.arrived).toEqual([`key a in ${OWN}`, `click 1 in ${OWN}`, `click 4 in ${OWN}`])
})

test("nothing is sent when the focus read back isn't on the run's own window", async () => {
  const input = await createLinuxInput(executable)
  screen.focus = FOREIGN
  screen.refusesFocus = [OWN]
  const refusal = `requires the owned window ${OWN} to be focused; getwindowfocus is ${FOREIGN}`
  await expect(input.injectKey("a")).rejects.toThrow(refusal)
  await expect(input.injectClick(1)).rejects.toThrow(refusal)
  await expect(input.injectMove!(10, 10)).rejects.toThrow(refusal)
  expect(screen.arrived).toEqual([])
})

test("no click goes out while another window lies under the pointer", async () => {
  const input = await createLinuxInput(executable)
  screen.underPointer = FOREIGN
  await expect(input.injectClick(1)).rejects.toThrow(
    `pointer is not on the owned window ${OWN}; getmouselocation WINDOW is ${FOREIGN}`,
  )
  await expect(input.injectDrag!(1)).rejects.toThrow("pointer is not on the owned window")
  expect(screen.arrived).toEqual([])
})

test.each([
  ["covers a corner", [700, 500, 200, 200], true],
  ["lies inside", [100, 100, 50, 50], true],
  ["shares one column of pixels", [799, 0, 200, 100], true],
  ["only touches the right edge", [800, 0, 200, 100], false],
  ["only touches the bottom edge", [0, 600, 200, 100], false],
] as const)("a helper window that %s", async (_name, place, overlaps) => {
  screen.place[HELPER] = [...place]
  const created = createLinuxInput(executable)
  await (overlaps
    ? expect(created).rejects.toThrow("an obscured capture is not a reading")
    : expect(created).resolves.toBeDefined())
})

test("a focus round trip names the three windows as read back, and lets work look in between", async () => {
  const input = await createLinuxInput(executable)
  let between = ""
  const trip = await input.focusRoundTrip!(async (readFocus) => {
    between = await readFocus()
  })
  expect(between).toBe(HELPER)
  expect(trip).toEqual({ ownedWindowId: OWN, helperWindowId: HELPER, focusedWindowIds: [OWN, HELPER, OWN] })
})

test("a focus round trip that never left the run's window is refused, and work isn't run", async () => {
  const input = await createLinuxInput(executable)
  screen.refusesFocus = [HELPER]
  const work = vi.fn(async () => {})
  await expect(input.focusRoundTrip!(work)).rejects.toThrow(`expected ${HELPER}; getwindowfocus -f is ${OWN}`)
  expect(work).not.toHaveBeenCalled()
})

test("the focus comes back to the run's window when work fails", async () => {
  const input = await createLinuxInput(executable)
  await expect(
    input.focusRoundTrip!(async () => {
      throw new Error("the picture was missing")
    }),
  ).rejects.toThrow("the picture was missing")
  expect(screen.focus).toBe(OWN)
})

test.each<[name: string, change: () => void, refusal: string]>([
  ["two visible windows", () => (screen.ownWindows = [OWN, FOREIGN]), "owns 2 visible windows; expected one"],
  ["no visible window", () => (screen.ownWindows = []), "owns 0 visible windows; expected one"],
  ["its own window as the helper", () => vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", OWN), "the witness needs two"],
  ["no helper", () => vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", ""), "focus helper window is missing"],
  ["a display without XTEST", () => (screen.extensions = "RENDER"), "lacks the XTEST extension"],
])("no input for a run with %s", async (_name, change, refusal) => {
  change()
  await expect(createLinuxInput(executable)).rejects.toThrow(refusal)
})

test("a resize is announced only once the window has the size asked for", async () => {
  const announced = vi.fn()
  const input = await createLinuxInput(executable, { onResizeWindow: announced })
  expect(await input.resizeWindow(640, 480, "extensions.reflow")).toEqual({ width: 800, height: 600 })
  expect(announced).toHaveBeenCalledExactlyOnceWith(640, 480, "extensions.reflow")
  screen.landsOn = [640, 470]
  await expect(input.resizeWindow(640, 490, "extensions.reflow")).rejects.toThrow("getwindowgeometry is 640x470")
  expect(announced).toHaveBeenCalledOnce()
})
