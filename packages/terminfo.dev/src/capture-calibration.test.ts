import { describe, expect, it } from "vitest"
import { type CapturedFrame } from "./capture-core.ts"
import { calibrateCaptureOrigin, gridMostlyChanged } from "./capture-calibration.ts"
import type { TermProbeSource } from "@terminfo/probe-defs"

// #44175 row 5 (@cpo/term round2 package-m): the solid-grid candidate loop checks the witness colour inside the loop,
// so a form whose paint is already on screen is answered by the next form instead of refusing the whole calibration.
// These frames carry no terminal: only the loop and the first stage after it are exercised.
const WIDTH = 48
const HEIGHT = 36
const GRID = { x: 8, y: 8, width: 28, height: 22 } as const
const BACKGROUND = [25, 26, 27] as const
const BLACK = [0, 0, 0] as const
const WHITE = [255, 255, 255] as const
const PAINT = [200, 0, 0] as const

const frame = (paint?: readonly [number, number, number]): CapturedFrame => {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const insideGrid = x >= GRID.x && x < GRID.x + GRID.width && y >= GRID.y && y < GRID.y + GRID.height
      const colour = paint && insideGrid ? paint : y < 2 && x < 8 ? BLACK : y < 2 && x < 16 ? WHITE : BACKGROUND
      const offset = (y * WIDTH + x) * 4
      rgba[offset] = colour[0]
      rgba[offset + 1] = colour[1]
      rgba[offset + 2] = colour[2]
      rgba[offset + 3] = 255
    }
  }
  return { width: WIDTH, height: HEIGHT, rgba }
}

// A window whose edge shows black and white, which is what Kitty stores for its unreversed padding.
const blank = frame()
const blackPaint = frame(BLACK)
const whitePaint = frame(WHITE)
const freshPaint = frame(PAINT)

const run = async (solidFrames: Record<"basic" | "reverse" | "block", CapturedFrame>) => {
  const writes: string[] = []
  const labels: string[] = []
  let accepted: CapturedFrame | undefined
  const ctx = {
    kind: "live",
    rows: 2,
    cols: 2,
    write: (text: string) => {
      writes.push(text)
    },
  } as unknown as TermProbeSource
  const captureRaw = async (label: string): Promise<CapturedFrame> => {
    labels.push(label)
    const form = /solid grid paint (basic|reverse|block)/.exec(label)?.[1] as keyof typeof solidFrames | undefined
    if (form) return (accepted = solidFrames[form])
    // Every later stage sees the accepted solid frame, so it cannot confirm a new paint and times out there.
    if (label.includes("column edge paint")) return accepted ?? blank
    // The restore, and every stage a refused run never reaches, sees the untouched window.
    return blank
  }
  const failure = await calibrateCaptureOrigin({ ctx, timeoutMs: 20, captureRaw }).then(
    () => undefined,
    (cause: unknown) => cause as Error,
  )
  return { failure, writes, labels }
}

describe("the solid-grid sentinel loop", () => {
  it("answers a form whose colour is already on screen with the next form", async () => {
    const { failure, writes } = await run({ basic: blank, reverse: blackPaint, block: freshPaint })
    // The third form's paint is witnessed and the calibration moves on to the column stage under that form.
    expect(failure?.name).toBe("CapturePaintTimeout")
    expect(failure?.message).toMatch(/column edge paint/)
    expect(writes.some((text) => text.includes("\x1b[31;41m\u2588"))).toBe(true)
  })

  it("does not take a late picture of the refused form as the next form", async () => {
    const { failure } = await run({ basic: blank, reverse: blackPaint, block: blackPaint })
    expect(failure?.name).toBe("CaptureCalibrationRefused")
    expect(failure?.message).toMatch(/paint not observed/)
    expect(failure?.message).toContain("basic: not observed")
    expect(failure?.message).toContain("reverse: its colour was already on screen")
    expect(failure?.message).toContain("block: not observed")
  })

  it("takes the first form that changes the picture, as many pictures as before", async () => {
    const { failure, writes, labels } = await run({ basic: freshPaint, reverse: blackPaint, block: freshPaint })
    expect(failure?.name).toBe("CapturePaintTimeout")
    expect(labels.filter((label) => label.includes("solid grid paint basic"))).toHaveLength(2)
    expect(writes.some((text) => text.includes("\x1b[41m "))).toBe(true)
    expect(writes.some((text) => text.includes("\x1b[35;45m"))).toBe(false)
  })

  it("refuses and names every form when all three show only colours already on screen", async () => {
    const { failure } = await run({ basic: blank, reverse: blackPaint, block: whitePaint })
    expect(failure?.name).toBe("CaptureCalibrationRefused")
    expect(failure?.message).toContain("basic: not observed")
    expect(failure?.message).toContain("reverse: its colour was already on screen")
    expect(failure?.message).toContain("block: its colour was already on screen")
  })
})

// #44175 row 4: the empty second screen is taken only when most of the text area changed, not when the picture
// still shows the paint and differs somewhere in the window (VS Code run b77f37d5 stored our own magenta).
describe("the empty-screen check", () => {
  const stripes = (): CapturedFrame => {
    const painted = frame()
    for (let y = GRID.y; y < GRID.y + GRID.height; y++) {
      for (let x = GRID.x; x < GRID.x + GRID.width; x++) {
        const offset = (y * WIDTH + x) * 4
        const colour = (x - GRID.x) % 2 === 0 ? PAINT : BLACK
        painted.rgba[offset] = colour[0]
        painted.rgba[offset + 1] = colour[1]
        painted.rgba[offset + 2] = colour[2]
      }
    }
    return painted
  }
  const titleTouched = (base: CapturedFrame): CapturedFrame => {
    const touched = { ...base, rgba: base.rgba.slice() }
    const offset = (WIDTH * 4 + 40) * 4
    touched.rgba[offset] = 90
    return touched
  }
  const mostlyChanged = gridMostlyChanged({ x: GRID.x, y: GRID.y, width: GRID.width, height: GRID.height })

  it("does not take a picture that still shows the paint, even when the title bar changed", () => {
    expect(mostlyChanged(freshPaint)(titleTouched(freshPaint))).toBe(false)
    expect(mostlyChanged(freshPaint)(blank)).toBe(true)
  })

  it("never takes the paint itself, so the caller ends with the blank not confirmed", () => {
    expect(mostlyChanged(freshPaint)(freshPaint)).toBe(false)
  })

  it("takes an empty screen after red and black stripes", () => {
    expect(mostlyChanged(stripes())(blank)).toBe(true)
  })

  it("refuses a pair whose window size changed", () => {
    const wider = { width: WIDTH * 2, height: HEIGHT, rgba: new Uint8Array(WIDTH * 2 * HEIGHT * 4).fill(7) }
    expect(() => mostlyChanged(wider)(blank)).toThrow(/window dimensions changed/)
  })
})
