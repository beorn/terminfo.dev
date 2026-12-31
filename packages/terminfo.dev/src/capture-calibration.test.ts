import { describe, expect, it } from "vitest"
import { type CapturedFrame } from "./capture-core.ts"
import { calibrateCaptureOrigin, gridMostlyChanged, type CaptureChromeBand } from "./capture-calibration.ts"
import { hostedDarwinAppFromExecutablePath } from "./owned-terminal.ts"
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

// #34529 piece 5 (@cpo/term): on alternate screens, painting a 1-cell-inset rectangle keeps window corners
// and alternate-screen margin-color extension out of the witness without raising CORNER_FILLET_BOUND (8 px).
describe("alternate-screen interior calibration", () => {
  const W = 72
  const H = 92
  const CELL_W = 12
  const CELL_H = 16
  const ROWS = 4
  const COLS = 4
  const ORIGIN = { x: 8, y: 12 } as const
  const BG: readonly [number, number, number] = [250, 250, 250]
  const MAGENTA: readonly [number, number, number] = [192, 64, 190]
  const RED: readonly [number, number, number] = [205, 49, 49]
  const DARK: readonly [number, number, number] = [20, 20, 20]

  const renderGrid = (
    mode: "blank" | "solid" | "columns" | "rows" | "inset",
    options?: {
      primaryCornerRows?: number
      insetHole?: boolean
      insetExtraWidth?: number
    },
  ): CapturedFrame => {
    const rgba = new Uint8Array(W * H * 4)
    const gridW = COLS * CELL_W
    const gridH = ROWS * CELL_H
    const cornerRows = options?.primaryCornerRows ?? 3
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const off = (y * W + x) * 4
        let rgb = BG
        let alpha = 255
        const inGrid = x >= ORIGIN.x && x < ORIGIN.x + gridW && y >= ORIGIN.y && y < ORIGIN.y + gridH
        if (inGrid) {
          const col = Math.floor((x - ORIGIN.x) / CELL_W)
          const row = Math.floor((y - ORIGIN.y) / CELL_H)
          if (mode === "solid") {
            rgb = MAGENTA
          } else if (mode === "columns") {
            rgb = col % 2 === 0 ? RED : DARK
          } else if (mode === "rows") {
            rgb = row % 2 === 0 ? RED : DARK
          } else if (mode === "inset") {
            const xEnd = ORIGIN.x + (COLS - 1) * CELL_W + (options?.insetExtraWidth ?? 0)
            const inInset =
              x >= ORIGIN.x + CELL_W && x < xEnd && y >= ORIGIN.y + CELL_H && y < ORIGIN.y + (ROWS - 1) * CELL_H
            if (inInset) rgb = MAGENTA
          }
          // Bottom-left rounded corner staircase on the primary grid boundary.
          const dyFromBottom = ORIGIN.y + gridH - 1 - y
          const dxFromLeft = x - ORIGIN.x
          if (dyFromBottom < cornerRows && dxFromLeft < Math.max(1, cornerRows - dyFromBottom)) {
            alpha = 0
          }
        }
        if (options?.insetHole && mode === "inset" && x === ORIGIN.x + CELL_W + 4 && y === ORIGIN.y + CELL_H + 4) {
          rgb = BG
        }
        rgba[off] = rgb[0]
        rgba[off + 1] = rgb[1]
        rgba[off + 2] = rgb[2]
        rgba[off + 3] = alpha
      }
    }
    return { width: W, height: H, rgba }
  }

  const runAlt = async (options?: {
    primaryCornerRows?: number
    insetHole?: boolean
    insetExtraWidth?: number
    staleAltBgUntilNonNull?: boolean
    altNeverClears?: boolean
    chromeBand?: CaptureChromeBand
  }) => {
    const writes: string[] = []
    let inAlt = false
    let stage: "blank" | "solid" | "columns" | "rows" | "inset" = "blank"
    const stripCsi = (value: string) => value.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    const ctx = {
      kind: "live",
      rows: ROWS,
      cols: COLS,
      write: (text: string) => {
        writes.push(text)
        if (text.includes("\x1b[?1049h") || text.includes("\x1b[?47h")) {
          inAlt = true
          if (options?.altNeverClears) {
            // A screen that genuinely never clears keeps showing the primary solid fill.
          } else if (options?.staleAltBgUntilNonNull) {
            // Mirrors xterm.js WebGL: buffer switch keeps stale background rectangles while only null cells arrive.
            const afterEnter = text.replace(/^[\s\S]*?\x1b\[\?(?:1049|47)h/, "")
            if (stripCsi(afterEnter).length > 0) stage = "blank"
          } else {
            stage = "blank"
          }
        } else if (text.includes("\x1b[?1049l") || text.includes("\x1b[?47l")) {
          inAlt = false
          stage = "blank"
        } else if (text.includes("\x1b[45m ")) {
          // Verify alternate screen paints only interior cells (row 2..3, col 2..3), never row 1 or col 1.
          stage = inAlt ? "inset" : "solid"
        } else if (text.includes("\x1b[41m ")) {
          stage = text.includes("\x1b[1;1H\x1b[41m \x1b[40m ") ? "columns" : "rows"
        } else if (text.includes("\x1b[2J") || text.includes("\x1b[2K")) {
          stage = "blank"
        }
      },
    } as unknown as TermProbeSource
    const result = await calibrateCaptureOrigin({
      ctx,
      timeoutMs: 200,
      screenModes: ["alternate-1049", "alternate-47"],
      captureRaw: async () => renderGrid(stage, options),
      ...(options?.chromeBand && { chromeBand: options.chromeBand }),
    })
    return { result, writes }
  }

  it("calibrates alternate-1049 and alternate-47 from the 1-cell-inset rectangle without touching corners", async () => {
    const { result, writes } = await runAlt()
    expect(result.origin).toEqual(ORIGIN)
    expect(result.alternateScreens?.["alternate-1049"]).toMatchObject({ status: "witnessed", origin: ORIGIN })
    expect(result.alternateScreens?.["alternate-47"]).toMatchObject({ status: "witnessed", origin: ORIGIN })
    // Confirm the alternate-screen solid write starts at row 2, col 2 and skips the outer ring.
    const altSolidWrite = writes[writes.findIndex((w) => w.includes("\x1b[?1049h")) + 2]!
    expect(altSolidWrite).toContain("\x1b[2;2H")
    expect(altSolidWrite).not.toContain("\x1b[1;1H")
    expect(altSolidWrite).not.toContain("\x1b[4;1H")
  })

  // Run 52941249881: with JetBrains Mono 35 rows of 18 px start at y 39, and Warp's title bar ends at y 35.
  it("keeps Warp's title-bar strip clear of a grid that starts at y 39", async () => {
    const band = hostedDarwinAppFromExecutablePath("/Applications/Warp.app/Contents/MacOS/stable").captureChromeBand!
    const height = band.height - (39 - ORIGIN.y)
    expect((await runAlt({ chromeBand: { ...band, height } })).result.origin).toEqual(ORIGIN)
    // The "Update Warp" pill the strip is for stands at y 6..29.
    expect(band.y + band.height).toBeGreaterThan(30)
  })

  it("calibrates a screen that keeps stale background rectangles on an all-null alternate buffer", async () => {
    const { result, writes } = await runAlt({ staleAltBgUntilNonNull: true })
    expect(result.alternateScreens?.["alternate-1049"]).toMatchObject({ status: "witnessed", origin: ORIGIN })
    expect(result.alternateScreens?.["alternate-47"]).toMatchObject({ status: "witnessed", origin: ORIGIN })
    const enter1049 = writes.find((w) => w.includes("\x1b[?1049h"))!
    const enter47 = writes.find((w) => w.includes("\x1b[?47h"))!
    expect(enter1049).toMatch(/ \x1b\[H$/)
    expect(enter47).toMatch(/ \x1b\[H$/)
  })

  it("keeps alternate-1049 and alternate-47 unavailable when a screen genuinely never clears", async () => {
    const { result } = await runAlt({ altNeverClears: true })
    expect(result.alternateScreens?.["alternate-1049"]).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("blank canvas was not confirmed"),
    })
    expect(result.alternateScreens?.["alternate-47"]).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("blank canvas was not confirmed"),
    })
  })

  it("refuses alternate-screen calibration when a stray hole appears inside the inset rectangle", async () => {
    const { result } = await runAlt({ insetHole: true })
    expect(result.alternateScreens?.["alternate-1049"]).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("non-solid grid"),
    })
  })

  it("refuses alternate-screen calibration when the inset width differs by even 1 px", async () => {
    const { result } = await runAlt({ insetExtraWidth: 1 })
    expect(result.alternateScreens?.["alternate-1049"]).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("differs from expected interior"),
    })
  })

  it("keeps the 8 px primary corner bound unchanged (9 rows still refuses)", async () => {
    await expect(runAlt({ primaryCornerRows: 9 })).rejects.toThrow(/beyond the 8 px corner bound/)
  })
})
