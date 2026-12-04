/**
 * @failure Sampled cells, stale frames or failed restoration manufacture a raster geometry.
 * @level l1
 * @consumer Collector once-per-run calibration before any probe fixture
 * @testonly none
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { expect, test, vi } from "vitest"
import {
  calibrateCaptureOrigin,
  type CaptureCalibrationRefusal,
  type CaptureChromeBand,
} from "./capture-calibration.ts"
import { command, type CapturedFrame } from "./capture-core.ts"
import { decodeRetainedPng } from "./testing/retained-png.ts"
import { hostedDarwinAppFromExecutablePath } from "./owned-terminal.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "@terminfo/probe-defs"

const geometry = { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 }

function modeOutcome(status: string): TerminalQueryOutcome {
  const raw = `\x1b[?25;${status}$y`
  return { reason: "reply", match: [raw, status], raw, rawBase64: Buffer.from(raw).toString("base64") }
}

function frame(size = 12): CapturedFrame {
  const rgba = new Uint8Array(size * size * 4)
  for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([0, 0, 0, 255], offset)
  return { width: size, height: size, rgba }
}
const blank = frame()

// Requirement: use only a visibly effective basic or reverse paint with measured colors;
// existing fixtures use fixed RGB and cannot expose a mux that ignores truecolor.
test.each(["basic", "reverse", "neither"] as const)(
  "calibration chooses witnessed %s paint with a nonstandard palette",
  async (available) => {
    const writes: string[] = []
    const labels: string[] = []
    const captures: Array<{ label: string; started: number; deadline: number }> = []
    let now = 0
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const paletteFrame = (stage: "solid" | "columns" | "rows") => {
      const result = rasterFrame(stage)
      for (let i = 0; i < result.rgba.length; i += 4) {
        if (result.rgba[i] === 255 && result.rgba[i + 2] === 255) result.rgba.set([173, 47, 199], i)
        else if (result.rgba[i] === 255) result.rgba.set([121, 38, 17], i)
        else if ((i / 4) % 12 >= 2 && (i / 4) % 12 < 10 && Math.floor(i / 48) >= 2 && Math.floor(i / 48) < 10) {
          result.rgba.set([13, 24, 31], i)
        }
      }
      return result
    }
    try {
      const result = calibrateCaptureOrigin({
        ctx: {
          rows: 4,
          cols: 4,
          write: (text: string) => writes.push(text),
          queryWithSentinelOutcome: async () => modeOutcome("1"),
          queryMode: async () => "set",
        } as unknown as TermProbeSource,
        timeoutMs: 100,
        captureRaw: async (label, deadline) => {
          labels.push(label)
          captures.push({ label, started: now, deadline })
          const isReverse = writes.some((write) => write.includes("\x1b[7m"))
          if (
            label.includes("solid grid paint") &&
            (available === "neither" || (available === "reverse" && !isReverse))
          ) {
            now += 40
            return blank
          }
          now++
          if (label.includes("solid grid paint")) return paletteFrame("solid")
          if (label.includes("column edge paint")) return paletteFrame("columns")
          if (label.includes("row edge paint")) return paletteFrame("rows")
          return blank
        },
      })
      if (available === "neither") {
        await expect(result).rejects.toMatchObject({
          name: "CaptureCalibrationRefused",
          message: expect.stringContaining("basic: not observed; reverse: not observed"),
        })
      } else {
        await expect(result).resolves.toMatchObject({
          pixelGeometry: geometry,
          basis: expect.stringContaining(
            available === "basic" ? "basic: observed" : "basic: not observed, reverse: observed",
          ),
        })
      }
      expect(writes.some((write) => /\x1b\[4[0-7]m/.test(write))).toBe(true)
      expect(writes.some((write) => write.includes("\x1b[7m"))).toBe(available !== "basic")
      expect(writes.join("")).not.toContain("\x1b[48;2;")
      expect(labels.filter((label) => label.includes("restore grid paint"))).toHaveLength(2)
      const basic = captures.filter(({ label }) => label.includes("solid grid paint basic"))
      const reverse = captures.filter(({ label }) => label.includes("solid grid paint reverse"))
      expect(basic.every(({ started, deadline }) => started < deadline)).toBe(true)
      if (available !== "basic") {
        expect(reverse.length).toBeGreaterThan(0)
        expect(writes.findIndex((write) => write.includes("\x1b[7m"))).toBeGreaterThan(
          writes.findIndex((write) => /\x1b\[4[0-7]m/.test(write)),
        )
        expect(reverse[0]!.started).toBeGreaterThanOrEqual(basic[0]!.deadline)
        expect(reverse[0]!.deadline).toBeGreaterThan(basic[0]!.deadline)
        expect(reverse.every(({ started, deadline }) => started < deadline)).toBe(true)
      }
    } finally {
      clock.mockRestore()
    }
  },
)

// The late 3px/1px pair has the same outer width and evades a two-cell sample.
function rasterFrame(
  stage: "solid" | "columns" | "rows",
  uneven = false,
  paint?: readonly [number, number, number],
): CapturedFrame {
  const result = frame()
  const edges = uneven ? [2, 4, 6, 9, 10] : [2, 4, 6, 8, 10]
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const rgb =
        stage === "solid"
          ? (paint ?? [255, 0, 255])
          : (stage === "columns" ? col : row) % 2 === 0
            ? (paint ?? [255, 0, 0])
            : [0, 0, 0]
      for (let y = 2 + row * 2; y < 4 + row * 2; y++) {
        for (let x = edges[col]!; x < edges[col + 1]!; x++) result.rgba.set([...rgb, 255], (y * 12 + x) * 4)
      }
    }
  }
  return result
}

/** A square frame whose grid is defined by absolute column and row edges, for stripe-shape rows. */
function gridFrame(
  size: number,
  columnEdges: readonly number[],
  rowEdges: readonly number[],
  stage: "solid" | "columns" | "rows",
  leading?: "top" | "left",
): CapturedFrame {
  const rgba = new Uint8Array(size * size * 4)
  for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([0, 0, 0, 255], offset)
  for (let row = 0; row < rowEdges.length - 1; row++) {
    for (let column = 0; column < columnEdges.length - 1; column++) {
      const rgb =
        stage === "solid" ? [255, 0, 255] : (stage === "columns" ? column : row) % 2 === 0 ? [255, 0, 0] : [0, 0, 0]
      for (let y = rowEdges[row]!; y < rowEdges[row + 1]!; y++) {
        for (let x = columnEdges[column]!; x < columnEdges[column + 1]!; x++) {
          rgba.set([...rgb, 255], (y * size + x) * 4)
        }
      }
    }
  }
  // The leading line is the grid's own first pixel line: the adjacent cell's paint at 217/255 over
  // black, exactly the line retained macOS frame measured at y=28.
  if (leading === "top") {
    for (let x = columnEdges[0]!; x < columnEdges[columnEdges.length - 1]!; x++) {
      const paint = (rowEdges[0]! * size + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        rgba[paint + channel] = Math.round((217 / 255) * rgba[paint + channel]!)
      }
    }
  } else if (leading === "left") {
    for (let y = rowEdges[0]!; y < rowEdges[rowEdges.length - 1]!; y++) {
      const paint = (y * size + columnEdges[0]!) * 4
      for (let channel = 0; channel < 3; channel++) {
        rgba[paint + channel] = Math.round((217 / 255) * rgba[paint + channel]!)
      }
    }
  }
  return { width: size, height: size, rgba }
}

type Stage =
  | "before grid paint"
  | "solid grid paint"
  | "column edge paint"
  | "row edge paint"
  | "reverse screen blank"
  | "reverse screen solid paint"
  | "reverse screen return"
  | "restore grid paint"

/** `source` with every pixel of the blank canvas colour (black) repainted `rgb`: the same paint on a reversed screen. */
function onCanvas(source: CapturedFrame, rgb: readonly [number, number, number]): CapturedFrame {
  const rgba = new Uint8Array(source.rgba)
  for (let offset = 0; offset < rgba.length; offset += 4) {
    if (rgba[offset] === 0 && rgba[offset + 1] === 0 && rgba[offset + 2] === 0) rgba.set(rgb, offset)
  }
  return { width: source.width, height: source.height, rgba }
}
const REVERSED_CANVAS = [250, 250, 250] as const
const reversedBlank = onCanvas(blank, REVERSED_CANVAS)

function calibration(
  options: {
    screenMode?: "reverse"
    geometry?: typeof geometry
    rows?: number
    cols?: number
    frames?: Partial<Record<Stage, CapturedFrame[]>>
    beforeCapture?: (label: string, writes: readonly string[]) => void
    collectorLaunched?: boolean
    chromeBand?: CaptureChromeBand
  } = {},
) {
  const defaults: Record<Stage, CapturedFrame> = {
    "before grid paint": blank,
    "solid grid paint": rasterFrame("solid"),
    "column edge paint": rasterFrame("columns"),
    "row edge paint": rasterFrame("rows"),
    "reverse screen blank": reversedBlank,
    "reverse screen solid paint": onCanvas(rasterFrame("solid", false, [10, 20, 30]), REVERSED_CANVAS),
    "reverse screen return": rasterFrame("solid"),
    "restore grid paint": blank,
  }
  const reads = new Map<Stage, number>()
  const writes: string[] = []
  // The recorded answers a terminal that declines DECRQM gives: a sentinel that is not a cursor report.
  const queries: string[] = []
  const budgets: Array<{ label: string; deadline: number }> = []
  let now = 0
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
  const promise = calibrateCaptureOrigin({
    ctx: {
      rows: options.rows ?? 4,
      cols: options.cols ?? 4,
      write: (text: string) => writes.push(text),
      queryMode: async (mode: number) => {
        queries.push(`mode ${String(mode)}`)
        return "unknown"
      },
      queryWithSentinelOutcome: async (sequence: string) => {
        queries.push(sequence)
        const raw = "\x1b[?1;2c"
        return { reason: "sentinel", match: null, raw, rawBase64: Buffer.from(raw).toString("base64") }
      },
      queryOutcome: async (sequence: string) => {
        queries.push(sequence)
        return { reason: "timeout", match: null, raw: "", rawBase64: "" }
      },
    } as unknown as TermProbeSource,
    pixelGeometry: options.geometry,
    collectorLaunched: options.collectorLaunched,
    chromeBand: options.chromeBand,
    ...(options.screenMode === undefined ? {} : { screenMode: options.screenMode }),
    timeoutMs: 100,
    captureRaw: async (label, deadline) => {
      options.beforeCapture?.(label, writes)
      budgets.push({ label, deadline })
      const stage = (Object.keys(defaults) as Stage[]).find((key) => label.includes(key))
      if (!stage) throw new Error(`Unexpected calibration checkpoint ${label}`)
      const count = reads.get(stage) ?? 0
      reads.set(stage, count + 1)
      const scripted = options.frames?.[stage]
      now += scripted && count >= scripted.length ? 100 : 1
      return scripted ? scripted[Math.min(count, scripted.length - 1)]! : defaults[stage]
    },
  }).finally(() => clock.mockRestore())
  return { promise, writes, reads, budgets, queries }
}

test.each([
  [true, 4, 4],
  [true, 3, 5],
  [false, 4, 4],
  [false, 3, 5],
] as const)(
  "calibration owned=%s at %sx%s restores only its visible fixture",
  async (collectorLaunched, rows, cols) => {
    const columnEdges = Array.from({ length: cols + 1 }, (_unused, index) => 2 + index * 2)
    const rowEdges = Array.from({ length: rows + 1 }, (_unused, index) => 2 + index * 2)
    const baseline = frame(16)
    const solid = gridFrame(16, columnEdges, rowEdges, "solid")
    const columns = gridFrame(16, columnEdges, rowEdges, "columns")
    const rowPattern = gridFrame(16, columnEdges, rowEdges, "rows")
    const clears: Array<string | undefined> = []
    const run = calibration({
      collectorLaunched,
      rows,
      cols,
      frames: {
        "before grid paint": [baseline, baseline],
        "solid grid paint": [solid, solid],
        "column edge paint": [columns, columns],
        "row edge paint": [rowPattern, rowPattern],
        "restore grid paint": [baseline, baseline],
      },
      beforeCapture: (label, writes) => {
        if (
          label === "collector raster calibration: before grid paint" ||
          label === "collector raster calibration: restore grid paint"
        ) {
          clears.push(writes.at(-1))
        }
      },
    })
    await expect(run.promise).resolves.toMatchObject({
      pixelGeometry: { cellWidth: 2, cellHeight: 2, textWidth: cols * 2, textHeight: rows * 2 },
    })
    const erase = collectorLaunched
      ? Array.from({ length: rows }, (_unused, index) => `\x1b[${index + 1};1H\x1b[2K`).join("") + "\x1b[H"
      : "\x1b[2J\x1b[H"
    expect(clears).toEqual([erase, `\x1b[0m${erase}`])
    expect(run.writes.slice(0, 2)).toEqual(["\x1b[0m", "\x1b[?25l"])
    if (collectorLaunched) {
      expect(run.writes.filter((text) => /\x1b\[[23]J/.test(text))).toEqual([])
    }
    expect(run.writes.at(-1)).toBe("\x1b[?25h")
    expect(run.reads.get("restore grid paint")).toBe(2)
  },
)

test("owned visible-row cleanup runs in finally after an unobserved paint", async () => {
  const run = calibration({ collectorLaunched: true, frames: { "solid grid paint": [blank] } })
  await expect(run.promise).rejects.toMatchObject({ name: "CaptureCalibrationRefused" })
  const erase = "\x1b[1;1H\x1b[2K\x1b[2;1H\x1b[2K\x1b[3;1H\x1b[2K\x1b[4;1H\x1b[2K\x1b[H"
  expect(run.writes[2]).toBe(erase)
  expect(run.writes.at(-2)).toBe(`\x1b[0m${erase}`)
  expect(run.writes.at(-1)).toBe("\x1b[?25h")
})

test("consecutive full frames confirm across the former disjoint-pair boundary", async () => {
  const changingChrome = frame()
  changingChrome.rgba.set([1, 2, 3, 255], 0)
  // The retained iTerm2 sequence contains stable pairs 3/4 and 5/6, each across
  // a discarded confirmation. Keep the same shape without copying the PNGs.
  const run = calibration({ frames: { "before grid paint": [changingChrome, blank, blank] } })
  await expect(run.promise).resolves.toMatchObject({ pixelGeometry: geometry })
  expect(run.reads.get("before grid paint")).toBe(3)
  expect(
    new Set(run.budgets.filter(({ label }) => label.includes("before grid paint")).map(({ deadline }) => deadline))
      .size,
  ).toBe(1)
})

test("complete witnessed raster establishes every edge without dividing padded window replies", async () => {
  const run = calibration({
    frames: { "solid grid paint": [blank, blank, rasterFrame("solid"), rasterFrame("solid")] },
  })
  await expect(run.promise).resolves.toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
  expect(run.reads.get("solid grid paint")).toBe(4)
  for (const stage of ["column edge paint", "row edge paint", "restore grid paint"] as Stage[]) {
    expect(run.reads.get(stage)).toBe(2)
  }
  expect(run.writes.join("")).toContain("\x1b[4;1H")
  expect(run.writes.at(-2)).toBe("\x1b[0m\x1b[2J\x1b[H")
  expect(run.writes.at(-1)).toBe("\x1b[?25h")
  expect(run.writes.at(-1)).not.toContain("48;2")
  expect(run.reads.get("before grid paint")).toBe(2)
  for (const stage of ["solid grid paint", "column edge paint", "row edge paint", "restore grid paint"] as Stage[]) {
    expect(new Set(run.budgets.filter(({ label }) => label.includes(stage)).map(({ deadline }) => deadline)).size).toBe(
      1,
    )
  }
})

test.each([
  "late uneven column",
  "hole",
  "extra patch",
  "reply disagreement",
  "missing column edge",
  "changed outside grid",
  "one column scanline",
  "one row scanline",
  "uneven rows",
] as const)("complete raster refuses %s and still confirms restoration", async (fault) => {
  const solid = rasterFrame("solid")
  const columns = rasterFrame("columns", fault === "late uneven column")
  const rows = rasterFrame("rows")
  if (fault === "one column scanline") columns.rgba.set([255, 0, 0, 255], (9 * 12 + 8) * 4)
  if (fault === "one row scanline") rows.rgba.set([255, 0, 0, 255], (8 * 12 + 9) * 4)
  if (fault === "uneven rows") {
    for (let x = 2; x < 10; x++) rows.rgba.set([255, 0, 0, 255], (8 * 12 + x) * 4)
  }
  if (fault === "hole") solid.rgba.set([0, 0, 0, 255], (5 * 12 + 5) * 4)
  if (fault === "extra patch") solid.rgba.set([255, 0, 255, 255], 0)
  if (fault === "changed outside grid") columns.rgba.set([255, 0, 0, 255], 0)
  if (fault === "missing column edge") {
    for (let y = 2; y < 10; y++) for (let x = 8; x < 10; x++) columns.rgba.set([255, 0, 0, 255], (y * 12 + x) * 4)
  }
  const run = calibration({
    frames: {
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
      "row edge paint": [rows, rows],
    },
    ...(fault === "reply disagreement" ? { geometry: { ...geometry, cellWidth: 3 } } : {}),
  })
  await expect(run.promise).rejects.toThrow(
    fault === "late uneven column" || fault === "uneven rows"
      ? /fractional pitch/
      : fault.includes("scanline")
        ? /nonuniform/
        : fault === "reply disagreement"
          ? /disagree/
          : fault === "missing column edge"
            ? /missing or extra grid edge/
            : fault === "changed outside grid"
              ? /outside/
              : /non-solid/,
  )
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test.each(["stale column frame", "unconfirmed column frame", "one-channel paint mismatch"] as const)(
  "calibration never derives geometry from %s",
  async (fault) => {
    const wrong = rasterFrame("columns")
    if (fault === "one-channel paint mismatch") {
      for (let offset = 0; offset < wrong.rgba.length; offset += 4) {
        if (wrong.rgba[offset] === 255) wrong.rgba[offset] = 254
      }
    }
    const frames =
      fault === "stale column frame"
        ? [rasterFrame("solid")]
        : fault === "unconfirmed column frame"
          ? [rasterFrame("columns"), rasterFrame("solid")]
          : [wrong]
    const run = calibration({ frames: { "column edge paint": frames } })
    await expect(run.promise).rejects.toThrow(/column edge paint.*timeout/)
    expect(run.reads.get("restore grid paint")).toBe(2)
  },
)

test("a restore mismatch is a run failure even after the complete grid was measured", async () => {
  const run = calibration({ frames: { "restore grid paint": [rasterFrame("rows")] } })
  await expect(run.promise).rejects.toMatchObject({
    name: "CaptureRestoreFailed",
    message: expect.stringMatching(/restore/),
  })
})

test("a pre-existing witness cannot be used as the requested paint", async () => {
  const witness = rasterFrame("solid")
  await expect(
    calibration({ frames: { "before grid paint": [witness, witness], "restore grid paint": [witness, witness] } })
      .promise,
  ).rejects.toThrow(/paint not observed/)
})

test("the normalized blank is confirmed twice before the first calibration paint", async () => {
  const run = calibration({
    beforeCapture: (label, writes) => {
      if (label.includes("before grid paint")) expect(writes).toEqual(["\x1b[0m", "\x1b[?25l", "\x1b[2J\x1b[H"])
    },
  })
  await expect(run.promise).resolves.toMatchObject({ pixelGeometry: geometry })
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("capture failure stays primary when starting-blank restoration cannot be proven", async () => {
  const writes: string[] = []
  // The retained hosted Cursor/VS Code failure occurs on the first baseline acquisition.
  const failure = Object.assign(new Error("Darwin window server refused image of the selected window"), {
    name: "DarwinCaptureCommandFailed",
  })
  const caught = await calibrateCaptureOrigin({
    ctx: {
      rows: 4,
      cols: 4,
      write: (text: string) => writes.push(text),
      queryMode: async () => "reset",
      queryWithSentinelOutcome: async () => modeOutcome("2"),
    } as unknown as TermProbeSource,
    timeoutMs: 100,
    captureRaw: async () => {
      throw failure
    },
  }).catch((error: unknown) => error)
  expect(caught).toBeInstanceOf(AggregateError)
  const error = caught as AggregateError
  expect(error).toMatchObject({ name: "CaptureRestoreFailed", cause: failure })
  expect(error.message).toMatch(/^DarwinCaptureCommandFailed: Darwin window server refused/)
  expect(error.errors).toHaveLength(2)
  expect(error.errors[0]).toBe(failure)
  // Bun prints these members separately, so the outer message alone cannot fix attribution.
  expect(error.errors[1].message).toMatch(/^Secondary restoration unverified after DarwinCaptureCommandFailed/)
  expect(error.errors[1].message).not.toContain("Starting blank was never confirmed")
  expect(writes.at(-2)).toContain("\x1b[0m\x1b[2J\x1b[H")
  expect(writes.at(-1)).toBe("\x1b[?25h")
})

test("an initial partial write with unprovable restoration is a fatal run failure", async () => {
  const writes: string[] = []
  await expect(
    calibrateCaptureOrigin({
      ctx: {
        rows: 4,
        cols: 4,
        write: (text: string) => {
          writes.push(text)
          if (writes.length === 1) throw new Error("Initial calibration output partially written")
        },
        queryMode: async () => "reset",
        queryWithSentinelOutcome: async () => modeOutcome("2"),
      } as unknown as TermProbeSource,
      timeoutMs: 100,
      captureRaw: async () => {
        if (writes.length > 0) throw new Error("Restored surface capture unavailable")
        return blank
      },
    }),
  ).rejects.toMatchObject({ name: "CaptureRestoreFailed" })
})

test("an unseen solid paint is a named refusal after the blank restore is freshly confirmed", async () => {
  const run = calibration({ frames: { "solid grid paint": [blank] } })
  await expect(run.promise).rejects.toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringMatching(/calibration paint not observed/),
    cause: expect.objectContaining({ message: expect.stringMatching(/solid grid paint.*timeout/) }),
  })
  expect(run.reads.get("restore grid paint")).toBe(2)
})

// Option A (@cto 2026-11-12): the cursor is hidden for the whole transaction and restored set, the shared
// lifecycle's promise, without a prior-mode query — Terminal.app never answers DECRQM ?25$p, so asking cost
// every one of its 80 calibration cells. A cursor the user had hidden comes back visible, as after every
// other pixel arm.
test("the cursor is hidden through both blank witnesses and restored set last", async () => {
  const run = calibration({
    collectorLaunched: false,
    beforeCapture: (_label, writes) => {
      expect(writes.join("")).toContain("\x1b[?25l")
      expect(writes.join("")).not.toContain("\x1b[?25h")
    },
  })
  await expect(run.promise).resolves.toMatchObject({ pixelGeometry: geometry })
  expect(run.writes.at(-1)).toBe("\x1b[?25h")
  expect(run.writes.join("")).not.toContain("\x1b[?25l\x1b[?25l")
})

// @dev/14 R2: the stub answers with the recorded non-report, so the path this change removes is reproduced
// rather than assumed. Against the previous production it ended in CaptureCalibrationRefused ("unreported
// mode") and calibrated nothing — the red is demonstrated in the change's own receipt, not claimed here.
test("a terminal that never reports its cursor mode calibrates, and is never queried", async () => {
  const run = calibration({})
  await expect(run.promise).resolves.toMatchObject({ pixelGeometry: geometry })
  expect(run.queries).toEqual([])
})

test.each([
  "adapter I/O",
  "dimensions changed",
  "invalid decoded frame",
  "Capture command xdotool deadline expired before invocation",
])("solid-paint %s stays a fatal apparatus error", async (message) => {
  const failure = new Error(message)
  const run = calibration({
    beforeCapture: (label) => {
      if (label.includes("solid grid paint")) throw failure
    },
  })
  await expect(run.promise).rejects.toBe(failure)
  expect(failure.name).not.toBe("CaptureCalibrationRefused")
  expect(run.writes.join("")).not.toContain("\x1b[7m")
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("a failed restore retains the original grid error and the restoration error", async () => {
  const run = calibration({
    frames: {
      "column edge paint": [rasterFrame("columns", true), rasterFrame("columns", true)],
      "restore grid paint": [rasterFrame("rows")],
    },
  })
  await expect(run.promise).rejects.toMatchObject({
    name: "CaptureRestoreFailed",
    cause: expect.objectContaining({ message: expect.stringMatching(/fractional pitch/) }),
    errors: expect.arrayContaining([
      expect.objectContaining({ message: expect.stringMatching(/restore grid paint.*timeout/) }),
    ]),
  })
})

// The compositor paints a window's rounded corners black in EVERY stage, independent of what the
// probe drew. The retained macOS specimen refused with `non-solid grid: 476392 pixels in
// 798x597`, whose 14 holes were exactly that mask (11 bottom-left, 3 bottom-right). A window-shaped
// grid must therefore calibrate, while an interior hole must still refuse.
function filletCorners(
  source: CapturedFrame,
  corners: ReadonlyArray<readonly [number, number]> = [
    [2, 2],
    [9, 2],
    [2, 9],
    [9, 9],
  ],
): CapturedFrame {
  const result = { width: source.width, height: source.height, rgba: new Uint8Array(source.rgba) }
  for (const [x, y] of corners) result.rgba.set([0, 0, 0, 255], (y * result.width + x) * 4)
  return result
}

// A cell boundary can fall inside a device pixel, so the paint covers part of the ONE line directly
// outside the grid: every pixel there is the adjacent cell's paint colour at one alpha over its own
// pre-paint value. The retained macOS frame measured exactly that on y=28, 217/255 of magenta over
// black. This fixture reproduces the measured line over the 8 px wide raster grid at 2,2.
function blendTop(source: CapturedFrame, alpha = 217 / 255): CapturedFrame {
  const result = { width: source.width, height: source.height, rgba: new Uint8Array(source.rgba) }
  for (let x = 2; x < 10; x++) {
    const line = (1 * result.width + x) * 4
    const paint = (2 * result.width + x) * 4
    const blended = [0, 1, 2].map((channel) => {
      const value = source.rgba[paint + channel]
      if (value === undefined) throw new Error(`fixture is missing byte ${paint + channel}`)
      return Math.round(alpha * value)
    })
    result.rgba.set([...blended, 255], line)
  }
  return result
}

/** The same measured blend outside any other edge of that grid, for the edges blendTop does not reach. */
function blendEdge(source: CapturedFrame, edge: "bottom" | "left" | "right", alpha = 217 / 255): CapturedFrame {
  const result = { width: source.width, height: source.height, rgba: new Uint8Array(source.rgba) }
  for (let position = 2; position < 10; position++) {
    const [x, y, paintX, paintY] =
      edge === "bottom"
        ? [position, 10, position, 9]
        : edge === "left"
          ? [1, position, 2, position]
          : [10, position, 9, position]
    const paint = (paintY * result.width + paintX) * 4
    const blended = [0, 1, 2].map((channel) => {
      const value = source.rgba[paint + channel]
      if (value === undefined) throw new Error(`fixture is missing byte ${paint + channel}`)
      return Math.round(alpha * value)
    })
    result.rgba.set([...blended, 255], (y * result.width + x) * 4)
  }
  return result
}

test("window corner fillets do not defeat calibration of an exact raster", async () => {
  const run = calibration({
    frames: {
      "solid grid paint": [filletCorners(rasterFrame("solid")), filletCorners(rasterFrame("solid"))],
      "column edge paint": [filletCorners(rasterFrame("columns")), filletCorners(rasterFrame("columns"))],
      "row edge paint": [filletCorners(rasterFrame("rows")), filletCorners(rasterFrame("rows"))],
    },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
  expect(measured.basis).toMatch(/corner fillets 4 px/)
})

// Terminal.app 2.15 on macOS 26.6.2 paints a rounded corner whose one-pixel antialiased rim is a
// blend (measured 23..32 against paint 28), so a rim pixel sometimes differs from the paint and
// joins the cut run. That row measures one cut column more than the row above it - the retained
// corner runs 10, 8, 5, 6, 3 - which is a rim, not an occlusion.
function cornerRows(rows: ReadonlyArray<readonly [number, number]>): CapturedFrame {
  const pixels: Array<readonly [number, number]> = []
  for (const [row, length] of rows) for (let column = 0; column < length; column++) pixels.push([2 + column, 2 + row])
  return filletCorners(rasterFrame("solid"), pixels)
}

test("a corner rim one pixel longer than the row above is tolerated as a rounded corner", async () => {
  const solid = cornerRows([
    [0, 6],
    [1, 4],
    [2, 3],
    [3, 4],
  ])
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  const measured = await run.promise
  expect(measured.origin).toEqual({ x: 2, y: 2 })
})

test("a corner cut that grows by more than the one-pixel rim still refuses", async () => {
  const solid = cornerRows([
    [0, 6],
    [1, 4],
    [2, 3],
    [3, 7],
  ])
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/not a monotone staircase/)
})

test("an interior hole is still refused once corner fillets are tolerated", async () => {
  const solid = filletCorners(rasterFrame("solid"))
  solid.rgba.set([0, 0, 0, 255], (5 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/non-solid grid/)
})

test("a hole on an edge but away from a corner still refuses", async () => {
  const solid = filletCorners(rasterFrame("solid"))
  solid.rgba.set([0, 0, 0, 255], (2 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/non-solid grid/)
})

// The mask is the solid stage's corner holes grown by one pixel, so a hole touching a fillet only
// diagonally sits inside that reach. It must still refuse: the mask may only grow from holes the
// corner staircase check already accepted, never absorb a neighbour into the tolerated region.
test("a hole one pixel diagonally from a corner fillet is not absorbed by the mask", async () => {
  const solid = filletCorners(rasterFrame("solid"))
  solid.rgba.set([0, 0, 0, 255], (3 * 12 + 3) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/holes or separate patches cannot supply geometry/)
})

test("a leading line beside an already-full first stripe refuses as a fractional pitch", async () => {
  // The line counts in cell 1, so a full first stripe beside it would be one pixel too long.
  const run = calibration({
    frames: {
      "solid grid paint": [blendTop(rasterFrame("solid")), blendTop(rasterFrame("solid"))],
      "column edge paint": [blendTop(rasterFrame("columns")), blendTop(rasterFrame("columns"))],
      "row edge paint": [blendTop(rasterFrame("rows")), blendTop(rasterFrame("rows"))],
    },
  })
  await expect(run.promise).rejects.toThrow(/fractional pitch: stripes of 3 and 2 px on the rows axis/)
})

test("a leading line is the grid's own first pixel line", async () => {
  // 46 rows of 13 px whose first pixel row is the 85% line: the authored text area is 598 px, not 597.
  const size = 640
  const rowEdges = Array.from({ length: 47 }, (_, index) => 28 + index * 13)
  const columnEdges = [10, 20, 30]
  const frames = (stage: "solid" | "columns" | "rows") => [
    gridFrame(size, columnEdges, rowEdges, stage, "top"),
    gridFrame(size, columnEdges, rowEdges, stage, "top"),
  ]
  const run = calibration({
    rows: 46,
    cols: 2,
    frames: {
      "before grid paint": [frame(size), frame(size)],
      "solid grid paint": frames("solid"),
      "column edge paint": frames("columns"),
      "row edge paint": frames("rows"),
      "restore grid paint": [frame(size), frame(size)],
    },
  })
  const measured = await run.promise
  expect(measured.origin).toEqual({ x: 10, y: 28 })
  expect(measured.pixelGeometry).toMatchObject({ cellWidth: 10, cellHeight: 13, textHeight: 598 })
  expect(measured.basis).toMatch(/leading line counted in cell 1: top y=28 alpha 0\.851/)
  expect(measured.basis).toMatch(/edge blend solid top y=28 alpha 0\.851 \(20 px\)/)
})

test("the reported text height is the authored extent, so 597 refuses where 598 passes", async () => {
  const size = 640
  const rowEdges = Array.from({ length: 47 }, (_, index) => 28 + index * 13)
  const columnEdges = [10, 20, 30]
  const frames = (stage: "solid" | "columns" | "rows") => [
    gridFrame(size, columnEdges, rowEdges, stage, "top"),
    gridFrame(size, columnEdges, rowEdges, stage, "top"),
  ]
  const stages = {
    "before grid paint": [frame(size), frame(size)],
    "solid grid paint": frames("solid"),
    "column edge paint": frames("columns"),
    "row edge paint": frames("rows"),
    "restore grid paint": [frame(size), frame(size)],
  }
  const authored = { cellWidth: 10, cellHeight: 13, textWidth: 20, textHeight: 598 }
  const passing = await calibration({ rows: 46, cols: 2, geometry: authored, frames: stages }).promise
  expect(passing.pixelGeometry).toMatchObject({ textHeight: 598 })
  const refusing = calibration({
    rows: 46,
    cols: 2,
    geometry: { ...authored, textHeight: 597 },
    frames: stages,
  })
  await expect(refusing.promise).rejects.toThrow(/reported geometry .* disagrees with witnessed grid/)
})

test("a leading column line is the grid's own first pixel column", async () => {
  const size = 20
  const columnEdges = [2, 4, 6, 8, 10]
  const rowEdges = [2, 5, 8, 11]
  const frames = (stage: "solid" | "columns" | "rows") => [
    gridFrame(size, columnEdges, rowEdges, stage, "left"),
    gridFrame(size, columnEdges, rowEdges, stage, "left"),
  ]
  const run = calibration({
    rows: 3,
    cols: 4,
    frames: {
      "before grid paint": [frame(size), frame(size)],
      "solid grid paint": frames("solid"),
      "column edge paint": frames("columns"),
      "row edge paint": frames("rows"),
      "restore grid paint": [frame(size), frame(size)],
    },
  })
  const measured = await run.promise
  expect(measured.origin).toEqual({ x: 2, y: 2 })
  expect(measured.pixelGeometry).toMatchObject({ cellWidth: 2, cellHeight: 3 })
  expect(measured.basis).toMatch(/leading line counted in cell 1: left x=2 alpha 0\.851/)
})

test("a grid with no leading line keeps its origin and pitch", async () => {
  const size = 20
  const columnEdges = [2, 4, 6, 8, 10]
  const rowEdges = [2, 5, 8, 11]
  const frames = (stage: "solid" | "columns" | "rows") => [
    gridFrame(size, columnEdges, rowEdges, stage),
    gridFrame(size, columnEdges, rowEdges, stage),
  ]
  const run = calibration({
    rows: 3,
    cols: 4,
    frames: {
      "before grid paint": [frame(size), frame(size)],
      "solid grid paint": frames("solid"),
      "column edge paint": frames("columns"),
      "row edge paint": frames("rows"),
      "restore grid paint": [frame(size), frame(size)],
    },
  })
  const measured = await run.promise
  expect(measured.origin).toEqual({ x: 2, y: 2 })
  expect(measured.pixelGeometry).toMatchObject({ cellWidth: 2, cellHeight: 3 })
  expect(measured.basis).not.toMatch(/leading line counted/)
})

test("a line outside the grid in another colour refuses", async () => {
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([217, 0, 0, 255], (1 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  // The stored rows quote the stable sentence; the measured detail rides beside it once per run (#37667).
  await expect(run.promise).rejects.toMatchObject({
    message: "Capture calibration paint changed pixels outside the witnessed grid",
    detail: expect.stringMatching(
      /^stage=solid, 8 pixel\(s\) outside grid \(2,2 8x8\) of 12x12, bbox \(2,1\)-\(9,1\), 2 distinct after-colour\(s\); first: \(2,1\) 0,0,0@255->217,0,217@255/,
    ),
    // The run archives the pair it judged, and the retry rule reads this code, never the sentence.
    code: "paint-outside-grid",
  })
  const refusal = (await run.promise.catch((error: unknown) => error)) as CaptureCalibrationRefusal
  expect(refusal.frames?.stage).toBe("solid")
  expect(Array.from(refusal.frames?.after.rgba ?? [])).not.toEqual(Array.from(refusal.frames?.before.rgba ?? []))
})

test("a partial blend line refuses", async () => {
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([0, 0, 0, 255], (1 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("two alphas on one line refuse", async () => {
  const solid = blendTop(rasterFrame("solid"))
  for (let x = 6; x < 10; x++) solid.rgba.set([128, 0, 128, 255], (1 * 12 + x) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a second line outside the same edge names unavailable calibration after confirmed restoration", async () => {
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([217, 0, 217, 255], (0 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringMatching(/paint changed pixels outside the witnessed grid/),
  })
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("corner fillets and the blend line together still calibrate", async () => {
  // The trailing edge stays outside coverage, so it cannot shorten the first stripe beside a fillet.
  const run = calibration({
    frames: {
      "solid grid paint": [
        blendEdge(filletCorners(rasterFrame("solid")), "bottom"),
        blendEdge(filletCorners(rasterFrame("solid")), "bottom"),
      ],
      "column edge paint": [
        blendEdge(filletCorners(rasterFrame("columns")), "bottom"),
        blendEdge(filletCorners(rasterFrame("columns")), "bottom"),
      ],
      "row edge paint": [
        blendEdge(filletCorners(rasterFrame("rows")), "bottom"),
        blendEdge(filletCorners(rasterFrame("rows")), "bottom"),
      ],
    },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
  expect(measured.basis).toMatch(/corner fillets 4 px/)
  expect(measured.basis).toMatch(/edge blend solid bottom y=10 alpha 0\.851 \(8 px\)/)
  expect(measured.basis).not.toMatch(/leading line counted/)
})

test("a blend whose alpha byte changes outside the grid refuses", async () => {
  // The model explains a colour, never opacity: the alpha byte stays exactly as the baseline had it.
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([0], (1 * 12 + 5) * 4 + 3)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a blend admitted only in the columns stage is recorded", async () => {
  // Every stage that admits a line names it; the solid stage alone is not the record.
  const run = calibration({
    frames: {
      "column edge paint": [blendTop(rasterFrame("columns")), blendTop(rasterFrame("columns"))],
    },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({ origin: { x: 2, y: 2 } })
  expect(measured.basis).toMatch(/edge blend columns top y=1 alpha 0\.851 \(8 px\)/)
  expect(measured.basis).not.toMatch(/edge blend solid/)
})

test("a blend admitted only in the rows stage is recorded", async () => {
  const run = calibration({
    frames: { "row edge paint": [blendTop(rasterFrame("rows")), blendTop(rasterFrame("rows"))] },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
  expect(measured.basis).toMatch(/edge blend rows top y=1 alpha 0\.851 \(8 px\)/)
  expect(measured.basis).not.toMatch(/edge blend (solid|columns)/)
})

test("a rows-stage blend whose alpha byte changes outside the grid refuses", async () => {
  const rows = blendTop(rasterFrame("rows"))
  rows.rgba.set([0], (1 * 12 + 5) * 4 + 3)
  const run = calibration({ frames: { "row edge paint": [rows, rows] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

for (const [edge, line] of [
  ["bottom", "bottom y=10"],
  ["left", "left x=1"],
  ["right", "right x=10"],
] as const) {
  test(`one uniform-alpha line outside the ${edge} edge is admitted and recorded`, async () => {
    const solid = blendEdge(rasterFrame("solid"), edge)
    const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
    const measured = await run.promise
    expect(measured).toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
    expect(measured.basis).toMatch(new RegExp(`edge blend solid ${line} alpha 0\\.851 \\(8 px\\)`))
  })
}

// Requirement: each pixel can prove a fractional blend even when one RGB component
// rounds to an endpoint. Existing red/magenta fixtures have no such component.
// The second palette puts that endpoint before the informative channel (076 run).
test.each([{ paint: [241, 77, 212] as const }, { paint: [77, 241, 212] as const }])(
  "a quantized edge component calibrates with paint $paint",
  async ({ paint }) => {
    const solid = blendEdge(rasterFrame("solid", false, paint), "bottom", 240 / 241)
    const columns = blendEdge(rasterFrame("columns", false, paint), "bottom", 240 / 241)
    const rows = blendEdge(rasterFrame("rows", false, paint), "bottom", 240 / 241)
    const run = calibration({
      geometry,
      frames: {
        "solid grid paint": [solid, solid],
        "column edge paint": [columns, columns],
        "row edge paint": [rows, rows],
      },
    })
    const measured = await run.promise
    expect(measured).toMatchObject({ origin: { x: 2, y: 2 }, pixelGeometry: geometry })
    expect(measured.basis).toContain("edge blend solid bottom y=10")
    expect(run.reads.get("restore grid paint")).toBe(2)
  },
)

// Requirement: a global alpha cannot excuse one wholly full-paint or unchanged
// informative pixel. Existing alpha-1/partial-line cases do not cover these
// near-endpoint pixels once another pixel has supplied a valid fractional alpha.
test.each([
  { pixel: "full paint", alpha: 240 / 241 },
  { pixel: "unchanged", alpha: 1 / 241 },
])("a quantized edge still refuses one $pixel pixel", async ({ pixel, alpha }) => {
  const paint = [77, 241, 212] as const
  const solid = rasterFrame("solid", false, paint)
  const columns = blendEdge(rasterFrame("columns", false, paint), "bottom", alpha)
  const rows = rasterFrame("rows", false, paint)
  columns.rgba.set([...(pixel === "full paint" ? paint : [0, 0, 0]), 255], (10 * 12 + 3) * 4)
  const run = calibration({
    frames: {
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
      "row edge paint": [rows, rows],
    },
  })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
  expect(run.reads.get("column edge paint")).toBe(2)
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("a blend pixel 2 levels off the line's alpha refuses", async () => {
  // 219 is alpha 0.859, inside the 0.01 alpha window but 2 levels from the line's 217.
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([219, 0, 217, 255], (1 * 12 + 5) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a line at the full paint colour outside the grid refuses", async () => {
  // Alpha 1 is a whole further cell line, never a cell boundary inside a device pixel.
  const columns = blendTop(rasterFrame("columns"), 1)
  const run = calibration({ frames: { "column edge paint": [columns, columns] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a blend line whose last pixel is another colour refuses", async () => {
  const solid = blendTop(rasterFrame("solid"))
  solid.rgba.set([217, 0, 0, 255], (1 * 12 + 9) * 4)
  const run = calibration({ frames: { "solid grid paint": [solid, solid] } })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a clipped last stripe calibrates and records its clip", async () => {
  // 4 columns of 2 px and 4 rows of 2,2,2,1: the far edge clips the last row by 1 px, which is a
  // clip rather than a fractional pitch, so the grid still calibrates on a 2 x 2 cell pitch.
  const columns = [2, 4, 6, 8, 10]
  const rows = [2, 4, 6, 8, 9]
  const run = calibration({
    frames: {
      "solid grid paint": [gridFrame(12, columns, rows, "solid"), gridFrame(12, columns, rows, "solid")],
      "column edge paint": [gridFrame(12, columns, rows, "columns"), gridFrame(12, columns, rows, "columns")],
      "row edge paint": [gridFrame(12, columns, rows, "rows"), gridFrame(12, columns, rows, "rows")],
    },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({
    origin: { x: 2, y: 2 },
    pixelGeometry: { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 },
    visible: { width: 8, height: 7 },
  })
  expect(measured.basis).toMatch(/rows clipped 1 px at the far edge/)
})

test("a wrong-colour pixel on a scanline the corner mask touches still refuses", async () => {
  // The top row carries two corner fillets so it yields no intact stripe measurement, but its
  // unmasked pixels must still match the pitch measured on the rows below.
  const solid = filletCorners(rasterFrame("solid"))
  const columns = filletCorners(rasterFrame("columns"))
  columns.rgba.set([255, 0, 0, 255], (2 * 12 + 5) * 4)
  const run = calibration({
    frames: {
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
    },
  })
  await expect(run.promise).rejects.toThrow(/at 5,2 on cell 2/)
})

test("mixed stripe widths refuse as a fractional pitch", async () => {
  // 12 px, 13 px and 1 px columns on a 26 px grid: the middle stripe differs, so this is not a clip.
  const columns = [2, 14, 27, 28]
  const rows = [2, 15, 28]
  const empty = frame(30)
  const run = calibration({
    rows: 2,
    cols: 3,
    frames: {
      "before grid paint": [empty, empty],
      "solid grid paint": [gridFrame(30, columns, rows, "solid"), gridFrame(30, columns, rows, "solid")],
      "column edge paint": [gridFrame(30, columns, rows, "columns"), gridFrame(30, columns, rows, "columns")],
      "restore grid paint": [empty, empty],
    },
  })
  await expect(run.promise).rejects.toThrow(/fractional pitch: stripes of 12 and 13 px/)
})

test("a last stripe longer than the pitch refuses by name", async () => {
  // 12, 12 and 14 px columns on a 38 px grid: a clip can only shorten the far edge, so a longer
  // last stripe is a wrong reading, not a clip. Callers report only clip > 0, so accepting it
  // would leave a negative clip silently unreported.
  const columns = [2, 14, 26, 40]
  const rows = [2, 14, 26]
  const blank = frame(40)
  const run = calibration({
    rows: 2,
    cols: 3,
    frames: {
      "before grid paint": [blank, blank],
      "solid grid paint": [gridFrame(40, columns, rows, "solid"), gridFrame(40, columns, rows, "solid")],
      "column edge paint": [gridFrame(40, columns, rows, "columns"), gridFrame(40, columns, rows, "columns")],
      "row edge paint": [gridFrame(40, columns, rows, "rows"), gridFrame(40, columns, rows, "rows")],
      "restore grid paint": [blank, blank],
    },
  })
  await expect(run.promise).rejects.toThrow(/last stripe is 14 px, longer than the 12 px pitch/)
})

// The retained macOS alacritty frame, rebuilt from its recorded numbers rather than transported as a binary:
// 800x628, a 798x597 magenta grid at y=29 for a 133x46 terminal, plus the documented corner
// staircase. FIXTURE MODEL, not measurement: the 6.00 px columns are the frame's own arithmetic,
// while the 13 px rows are a model of the clip reading (46 x 13 = 598, clipped to 597) and NOT a
// measured pitch — the retained frame fixes only the 597 px total. The requirement this pins is
// narrow: the corner mask must stop being the reason calibration refuses. What the geometry then
// measures is a separate question this test does not answer.
function roundedWindowSpecimen(stage: "solid" | "columns" | "rows"): CapturedFrame {
  const width = 800,
    height = 628
  const rgba = new Uint8Array(width * height * 4)
  for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([0, 0, 0, 255], offset)
  for (let y = 29; y < 626; y++) {
    for (let x = 0; x < 798; x++) {
      const column = Math.min(132, Math.floor(x / 6))
      const row = Math.min(45, Math.floor((y - 29) / 13))
      const rgb =
        stage === "solid" ? [255, 0, 255] : (stage === "columns" ? column : row) % 2 === 0 ? [255, 0, 0] : [0, 0, 0]
      rgba.set([...rgb, 255], (y * width + x) * 4)
    }
  }
  const staircase: Array<readonly [number, number]> = [
    [0, 621],
    [0, 622],
    [0, 623],
    [1, 623],
    [0, 624],
    [1, 624],
    [2, 624],
    [797, 624],
    [0, 625],
    [1, 625],
    [2, 625],
    [3, 625],
    [796, 625],
    [797, 625],
  ]
  for (const [x, y] of staircase) rgba.set([0, 0, 0, 255], (y * width + x) * 4)
  return { width, height, rgba }
}

test("the macOS alacritty window specimen no longer refuses for its corner fillets", async () => {
  // Opaque baseline. The retained frame's outside-grid pixels are black WITH alpha 255, so a
  // transparent baseline would make outsideUnchanged() throw "paint changed pixels outside the
  // witnessed grid" and this test would pass on that unrelated refusal.
  const empty = { width: 800, height: 628, rgba: new Uint8Array(800 * 628 * 4) }
  for (let offset = 3; offset < empty.rgba.length; offset += 4) empty.rgba[offset] = 255
  const solid = roundedWindowSpecimen("solid")
  // Fixture invariant for that trap: outside the 798x597 grid the specimen must equal the opaque
  // blank, alpha included. Checked here because outsideUnchanged() cannot reach it until the
  // corner mask stops refusing.
  const outsideMismatch: string[] = []
  for (let y = 0; y < solid.height; y++) {
    for (let x = 0; x < solid.width; x++) {
      if (x < 798 && y >= 29 && y < 626) continue
      const offset = (y * solid.width + x) * 4
      for (let channel = 0; channel < 4; channel++) {
        if (solid.rgba[offset + channel] !== empty.rgba[offset + channel]) {
          outsideMismatch.push(`${x},${y}[${channel}]`)
        }
      }
    }
  }
  expect(outsideMismatch).toEqual([])
  const run = calibration({
    rows: 46,
    cols: 133,
    frames: {
      "before grid paint": [empty, empty],
      "solid grid paint": [solid, solid],
      "column edge paint": [roundedWindowSpecimen("columns"), roundedWindowSpecimen("columns")],
      "row edge paint": [roundedWindowSpecimen("rows"), roundedWindowSpecimen("rows")],
      "restore grid paint": [empty, empty],
    },
  })
  const settled = await run.promise.then(
    () => ({ ok: true as const, message: "" }),
    (error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
  )
  // A cure may resolve this frame, or refuse it at the stripe stage. Both are acceptable here; a
  // refusal at the corner stage, a fractional-pitch reading of a clipped row, or an unrelated
  // failure is not.
  if (!settled.ok) {
    expect(settled.message).toMatch(/nonuniform rows|measured \d+ cells, expected 46|last stripe is \d+ px, longer/)
  }
  // Proven stage: column stripes are only captured after the solid grid is accepted, so this is
  // what distinguishes "past the corners" from "refused somewhere else".
  expect(run.reads.get("column edge paint")).toBeGreaterThan(0)
})

// The counted Alacritty run (workflow 43299582608, rev bcece93b) refused on 44 pixels, every one on
// a bottom corner rim. Measured from that run's own frames: the grid is x 1..798 by y 29..626 at a
// 6.00 px column pitch, the corner cuts hold 21 hole pixels on each side, and the rim just inside a
// cut holds the paint colour one least-significant bit off — (173,65,65) and (170,68,68) against red
// (172,66,66). The rim pixel is EXACT under the solid stage's magenta and off under the columns
// stage's red, so a mask measured on the solid stage alone cannot cover it. FIXTURE MODEL, not a
// transported binary: the numbers above are the frame's own, the 13 px row pitch is the same model
// the earlier alacritty specimen records.
const ALACRITTY_CUT: ReadonlyArray<readonly [number, number]> = [
  [1, 626],
  [2, 626],
  [3, 626],
  [4, 626],
  [5, 626],
  [6, 626],
  [7, 626],
  [792, 626],
  [793, 626],
  [794, 626],
  [795, 626],
  [796, 626],
  [797, 626],
  [798, 626],
  [1, 625],
  [2, 625],
  [3, 625],
  [4, 625],
  [795, 625],
  [796, 625],
  [797, 625],
  [798, 625],
  [1, 624],
  [2, 624],
  [3, 624],
  [4, 624],
  [795, 624],
  [796, 624],
  [797, 624],
  [798, 624],
  [1, 623],
  [2, 623],
  [3, 623],
  [796, 623],
  [797, 623],
  [798, 623],
  [1, 622],
  [798, 622],
  [1, 621],
  [798, 621],
  [1, 620],
  [798, 620],
]

/** The counted frame's four measured rim pixels: exact solid paint, one LSB off the columns paint. */
const ALACRITTY_RIM: ReadonlyArray<readonly [number, number]> = [
  [2, 622],
  [5, 625],
  [794, 625],
  [797, 622],
]

function countedAlacrittyWindow(stage: "solid" | "columns" | "rows"): CapturedFrame {
  const width = 800,
    height = 628
  const rgba = new Uint8Array(width * height * 4)
  for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([0, 0, 0, 255], offset)
  for (let y = 29; y <= 626; y++) {
    for (let x = 1; x <= 798; x++) {
      const column = Math.min(132, Math.floor((x - 1) / 6))
      const row = Math.min(45, Math.floor((y - 29) / 13))
      const rgb =
        stage === "solid" ? [255, 0, 255] : (stage === "columns" ? column : row) % 2 === 0 ? [255, 0, 0] : [0, 0, 0]
      rgba.set([...rgb, 255], (y * width + x) * 4)
    }
  }
  for (const [x, y] of ALACRITTY_CUT) rgba.set([0, 0, 0, 255], (y * width + x) * 4)
  if (stage === "columns") for (const [x, y] of ALACRITTY_RIM) rgba.set([254, 1, 1, 255], (y * width + x) * 4)
  return { width, height, rgba }
}

test("the counted alacritty run's corner rim does not refuse calibration", async () => {
  const empty = { width: 800, height: 628, rgba: new Uint8Array(800 * 628 * 4) }
  for (let offset = 3; offset < empty.rgba.length; offset += 4) empty.rgba[offset] = 255
  const solid = countedAlacrittyWindow("solid")
  const run = calibration({
    rows: 46,
    cols: 133,
    frames: {
      "before grid paint": [empty, empty],
      "solid grid paint": [solid, solid],
      "column edge paint": [countedAlacrittyWindow("columns"), countedAlacrittyWindow("columns")],
      "row edge paint": [countedAlacrittyWindow("rows"), countedAlacrittyWindow("rows")],
      "restore grid paint": [empty, empty],
    },
  })
  const settled = await run.promise.then(
    () => ({ ok: true as const, message: "" }),
    (error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }),
  )
  expect(settled.message).not.toMatch(/neither calibration nor blank/)
  // Proven stage: the row stripes are only read once the columns frame's paint validates, so a read
  // here means the rim was exempted rather than the frame refused before the corners mattered.
  expect(run.reads.get("row edge paint")).toBeGreaterThan(0)
})

/** Hosted run 42861023633's retained calibration frames, by stage, under their own sha256 names (33056). */
const WARP_FRAMES: Record<string, string> = {
  before: "003004e19b836de88bfa06de9f12166510f16b1339e166fffa94d708277ece96",
  solid: "ea3959854af83fd8cd7fa6186882ab655cd5ddbe1599924e4dfaa85dd454c63e",
  columns: "e73d56181065fb98e3f99382a2da7a5c781797787c97956637680afb85f8bf97",
  rows: "9a16232c6a334fa26a5eba8bdbdb0f03eeadaa647075aa9a2d0dc685532b9822",
  restore: "df0b0fdb3f16f6af6ed178a49e58e2a9d17724b24936ec44a952860dc00cee4c",
}

function retainedFrame(name: string, frames: Record<string, string> = WARP_FRAMES): CapturedFrame {
  return decodeRetainedPng(new URL(`../../../test-fixtures/artifacts/${frames[name]}.png`, import.meta.url))
}

// 33056 (@cto f15dec92): Warp's "Update Warp" pill repaints its title bar ~3 s after launch. Hosted run 42861023633
// retained these five frames; the pill is 797 px at x 835-925, y 6-29 on the row and restore frames only.
const WARP_TITLE_BAR: CaptureChromeBand = { y: 0, height: 40, reason: "Warp title bar" }
function warpRun(chromeBand?: CaptureChromeBand) {
  const [before, solid, columns, rows, restore] = ["before", "solid", "columns", "rows", "restore"].map((name) =>
    retainedFrame(name),
  )
  return calibration({
    rows: 39,
    cols: 123,
    collectorLaunched: true,
    ...(chromeBand ? { chromeBand } : {}),
    frames: {
      "before grid paint": [before!, before!],
      "solid grid paint": [solid!, solid!],
      "column edge paint": [columns!, columns!],
      "row edge paint": [rows!, rows!],
      "restore grid paint": [restore!, restore!],
    },
  })
}

test("the retained Warp pill refuses without a declared band", async () => {
  await expect(warpRun().promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("the retained Warp pill inside the declared title-bar band calibrates and records the excused count", async () => {
  const origin = await warpRun(WARP_TITLE_BAR).promise
  expect(origin.basis).toContain(
    "declared chrome band y 0..39 full width (Warp title bar), changed px excused: solid 0 px, columns 0 px, rows 797 px; restore 797 px",
  )
  expect(origin.basis).toContain("restore identical outside the declared chrome band confirmed")
})

// @failure confirmedFrame's stage-advance witness (!equal(current, changedFrom)) stayed whole-window strict, so a
//   band-only Warp pill repaint landing before the next stage painted was accepted as that stage's paint (#33432).
// @level l1
// @consumer calibrateCaptureOrigin -> confirmedFrame stage-advance witness with declared chromeBand.
test("a band-only Warp pill repaint before solid or column paint is not taken as the next stage's paint", async () => {
  const requireFrame = (name: string): CapturedFrame => {
    const frame = retainedFrame(name)
    if (!frame) throw new Error(`missing retained Warp frame ${name}`)
    return frame
  }
  const before = requireFrame("before")
  const solid = requireFrame("solid")
  const columns = requireFrame("columns")
  const rows = requireFrame("rows")
  const restore = requireFrame("restore")
  const bandBytes = 40 * before.width * 4
  const withPill = (frame: CapturedFrame): CapturedFrame => {
    const copy = cloneFrame(frame)
    copy.rgba.set(rows.rgba.subarray(0, bandBytes), 0)
    return copy
  }
  const beforeWithPill = withPill(before)
  const solidWithPill = withPill(solid)
  const columnsWithPill = withPill(columns)
  const origin = await calibration({
    rows: 39,
    cols: 123,
    collectorLaunched: true,
    chromeBand: WARP_TITLE_BAR,
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [beforeWithPill, beforeWithPill, solid, solid],
      "column edge paint": [solidWithPill, solidWithPill, columnsWithPill, columnsWithPill],
      "row edge paint": [rows, rows],
      "restore grid paint": [restore, restore],
    },
  }).promise
  expect(origin.pixelGeometry).toEqual({ cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 624 })
  expect(origin.basis).toContain(
    "declared chrome band y 0..39 full width (Warp title bar), changed px excused: solid 0 px, columns 797 px, rows 797 px; restore 797 px",
  )
})

test("a change outside both the grid and the declared band still refuses", async () => {
  const rows = rasterFrame("rows")
  rows.rgba.set([255, 255, 255, 255], (11 * 12 + 0) * 4)
  const run = calibration({
    chromeBand: { y: 0, height: 1, reason: "test strip" },
    frames: { "row edge paint": [rows, rows] },
  })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a declared band that reaches the grid is refused", async () => {
  const run = calibration({ chromeBand: { y: 0, height: 2, reason: "test strip" } })
  await expect(run.promise).rejects.toThrow(/chrome band y 0..1 overlaps the witnessed grid rows 2..9/)
})

// Captured from the row-band-only collector (main 92abecb3f) before the rectangle form existed.
const WARP_BASIS =
  "collector complete witnessed raster: 123 columns x 39 rows, every unmasked scanline measures 8x16, visible 984x624 grid at 17,46; paint basic (basic: observed); paint classes R<=1 G>=16 (solid 1, columns 1/1, rows 1/1 occupied triples); current paints and restore identical outside the declared chrome band confirmed; owned disposable session cursor explicitly set before calibration and restored set; declared chrome band y 0..39 full width (Warp title bar), changed px excused: solid 0 px, columns 0 px, rows 797 px; restore 797 px"
// 37222: the full-width default keeps Warp's whole record byte-identical to the row-band-only collector (@cto 4b98fa6f).
test("the retained Warp band's whole basis is unchanged by the rectangle form", async () => {
  const origin = await warpRun(WARP_TITLE_BAR).promise
  expect(origin.basis).toBe(WARP_BASIS)
})

// 37222: hosted Cursor 3.30.14 run 44688285702 refused "paint changed pixels outside the witnessed grid". Across its 268
// retained window frames the only change outside the 124x41 grid (x 20..887, y 78..651) is the terminal's overlay
// scrollbar thumb, fading in and out at x 890..903 inside rows 105..651; the toolbar and status bar never change
// (/hh/var/@dev2/cursor-run-44688285702/outside-grid-diff.md). The artifacts keep no frame order, so the sequence pairs
// the run's own erased, column and row frames (thumb hidden) with its solid frame that shows the thumb.
const CURSOR_FRAMES: Record<string, string> = {
  before: "c42f1b66902b967dc0df7925c5cad92028fce7486690adb000115841c5398c42",
  solid: "a70c42a9458b8de5f91c6abe2264ab5382365fcdff3f3ecbf586e3ef792729ca",
  columns: "dfbdb3096711e8744ebe75cd3a220fe8ae0468994f335a58b3b1a234ad5f5b6d",
  rows: "5c3c6ab2e3f79f614a80e5e7a854effd65f954fda6b2eaf91190ea620b03b945",
}
const CURSOR_SCROLLBAR = hostedDarwinAppFromExecutablePath(
  "/Applications/Cursor.app/Contents/MacOS/Cursor",
).captureChromeBand
function cursorRun(chromeBand?: CaptureChromeBand) {
  const [before, solid, columns, rows] = ["before", "solid", "columns", "rows"].map((name) =>
    retainedFrame(name, CURSOR_FRAMES),
  )
  return calibration({
    rows: 41,
    cols: 124,
    ...(chromeBand ? { chromeBand } : {}),
    frames: {
      "before grid paint": [before!, before!],
      "solid grid paint": [solid!, solid!],
      "column edge paint": [columns!, columns!],
      "row edge paint": [rows!, rows!],
      "restore grid paint": [before!, before!],
    },
  })
}

test("the retained Cursor scrollbar thumb refuses without a declared rectangle", async () => {
  await expect(cursorRun().promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("Cursor's declared scrollbar rectangle excuses the retained thumb and records it", async () => {
  expect(CURSOR_SCROLLBAR).toMatchObject({ x: 890, width: 14, y: 105, height: 547 })
  const origin = await cursorRun(CURSOR_SCROLLBAR).promise
  expect(origin.pixelGeometry).toMatchObject({ cellWidth: 7, cellHeight: 14, textWidth: 868, textHeight: 574 })
  expect(origin.basis).toContain(
    `declared chrome band y 105..651 x 890..903 (${CURSOR_SCROLLBAR!.reason}), changed px excused: solid 7476 px, columns 0 px, rows 0 px; restore 0 px`,
  )
})

test("a declared rectangle that reaches the grid's edge line is refused", async () => {
  // The synthetic grid is x 2..9, so its right edge line is x 10.
  const run = calibration({ chromeBand: { y: 0, height: 12, x: 10, width: 2, reason: "test strip" } })
  await expect(run.promise).rejects.toThrow(
    /chrome band y 0..11 x 10..11 overlaps the witnessed grid y 2..9 x 2..9 \(with its edge line\)/,
  )
})

test("a change in the rectangle's rows but outside its columns still refuses", async () => {
  const rows = rasterFrame("rows")
  rows.rgba.set([255, 255, 255, 255], (11 * 12 + 0) * 4)
  const run = calibration({
    chromeBand: { y: 10, height: 2, x: 11, width: 1, reason: "test strip" },
    frames: { "row edge paint": [rows, rows] },
  })
  await expect(run.promise).rejects.toThrow(/paint changed pixels outside the witnessed grid/)
})

test("a rectangle needs both x and width as integers inside the window's left edge", async () => {
  for (const chromeBand of [
    { y: 0, height: 1, x: 11, reason: "test strip" },
    { y: 0, height: 1, width: 1, reason: "test strip" },
    { y: 0, height: 1, x: -1, width: 1, reason: "test strip" },
    { y: 0, height: 1, x: 11, width: 0, reason: "test strip" },
  ]) {
    await expect(calibration({ chromeBand }).promise).rejects.toThrow(/chrome band must be/)
  }
})

// 34664: hosted iTerm2 3.6.11 run 44161536804 retained these calibration frames. Its rounded window corner is drawn in
// alpha: the bottom-left rim is alpha 0, 4, 70, 207 with the paint's RGB, so an RGB-only class counted the alpha-4
// pixel as paint, split the corner cut, and refused "non-solid grid: 203837 pixels in 560x364".
const ITERM2_FRAMES: Record<string, string> = {
  before: "1a21d43f55843b2466ba495fe9148e3d6851541c44914ac9563e194ef347d691",
  solid: "e9c56d4324b725634f54cea7130cc509602c37f91aaf65a50db2bcfce9b9c02d",
}

function iterm2SolidRun(solid = retainedFrame("solid", ITERM2_FRAMES)) {
  const before = retainedFrame("before", ITERM2_FRAMES)
  return calibration({
    rows: 25,
    cols: 80,
    collectorLaunched: true,
    frames: { "before grid paint": [before, before], "solid grid paint": [solid, solid] },
  })
}

test("the retained iTerm2 transparent corner rim joins the fillet instead of splitting the grid", async () => {
  // These frames were taken under iTerm2's 61 pt "clear scrollback history?" strip, raised by the run's own CSI 3 J,
  // whose shadow darkens rows 94..97 just above the grid in both frames. With the rim no longer splitting the corner,
  // calibration gets past the solid-grid check and refuses on that shadow instead, which is the next stage's
  // refusal. The hosted launch now sets PreventEscapeSequenceFromClearingHistory, so the strip is never raised.
  await expect(iterm2SolidRun().promise).rejects.toThrow(
    /^(?!.*non-solid grid).*paint changed pixels outside the witnessed grid/s,
  )
})

test("a translucent pixel inside the retained iTerm2 grid is still an interior hole", async () => {
  const solid = retainedFrame("solid", ITERM2_FRAMES)
  // The paint's own RGB at alpha 4, well inside the grid: a hole no corner reaches.
  solid.rgba[(300 * solid.width + 300) * 4 + 3] = 4
  await expect(iterm2SolidRun(solid).promise).rejects.toThrow(/holes or separate patches/)
})

// 34664: hosted iTerm2 3.6.11 run 44178738960 (suite eddeab8ab928), with no clear-scrollback strip. Every stage changes
// only the 560x425 grid at x 5..564, y 35..459, and the restore frame equals the before frame; six pixels of the rounded
// bottom-left corner are translucent (alpha 4 to 207) and take each stage's colour at their own alpha.
const ITERM2_RUN2_FRAMES: Record<string, string> = {
  firstBefore: "23c43a4df0e2a6c8403328b520b17be3641b04c7d6a4824bdeaae49848f715c1",
  before: "f2e561f72d5d8f8d87569a0beaac845122e9effd8caf23cbda8c50f3eb55e5b0",
  solid: "7ccdc0222c95134e45610327fce648675a98c81deda3e2fb8d8628da311caddc",
  columns: "ca266edce439840d0977e688c30dfc8fe3ed77718b540dbe594d5322705e1ad5",
  rows: "b74946be6e957f3b807853cdc7b92afcda8e37832832af7d65fb6cdd659ced97",
}

test("the retained strip-free iTerm2 calibration measures its 80x25 grid at 7x17 through a translucent corner", async () => {
  const frame = (name: string) => retainedFrame(name, ITERM2_RUN2_FRAMES)
  const run = calibration({
    rows: 25,
    cols: 80,
    collectorLaunched: true,
    frames: {
      // The run's own order: the first before capture still shows a title-bar button settling, the confirmations do not.
      "before grid paint": [frame("firstBefore"), frame("before"), frame("before"), frame("before")],
      "solid grid paint": Array.from({ length: 4 }, () => frame("solid")),
      "column edge paint": Array.from({ length: 4 }, () => frame("columns")),
      "row edge paint": Array.from({ length: 4 }, () => frame("rows")),
      "restore grid paint": Array.from({ length: 4 }, () => frame("before")),
    },
  })
  const measured = await run.promise
  expect(measured.basis).toMatch(/80 columns x 25 rows/)
  expect(measured.basis).toMatch(/7x17/)
})

test("a translucent window has no opaque paint and refuses where the opaque window calibrates", async () => {
  // The same frames at alpha 128 throughout: identical RGB, but no pixel the window covers opaquely.
  const translucent = (source: CapturedFrame): CapturedFrame => ({
    ...source,
    rgba: source.rgba.map((value, index) => (index % 4 === 3 ? 128 : value)),
  })
  // Scripted frames past their list's end advance the clock, so each stage repeats enough for the whole run.
  const repeated = (source: CapturedFrame) => Array.from({ length: 16 }, () => translucent(source))
  await expect(calibration().promise).resolves.toBeDefined()
  const run = calibration({
    frames: {
      "before grid paint": repeated(blank),
      "solid grid paint": repeated(rasterFrame("solid")),
      "column edge paint": repeated(rasterFrame("columns")),
      "row edge paint": repeated(rasterFrame("rows")),
      "restore grid paint": repeated(blank),
    },
  })
  const message = await run.promise.then(
    () => "calibrated",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  )
  expect(message).toMatch(/^Capture calibration/)
  expect(message).not.toMatch(/timed out|deadline/i)
})

// 34480 (@cto 34480-fresh-owner-contract-go-2141): deterministic +-1-code content-coordinate ordered dither
// (26 occupied triples in the 3x3x3 L_infinity ball around each paint mode, period 32x32) modeled from the
// retained Terminal.app 2.15 macOS specimen (860x499 window, 840x450 grid at 10,39 for 120x30 cells, 7x15 pitch).
const DITHER_DELTAS_26: ReadonlyArray<readonly [number, number, number]> = (() => {
  const out: Array<readonly [number, number, number]> = []
  for (const dr of [0, -1, 1]) {
    for (const dg of [0, -1, 1]) {
      for (const db of [0, -1, 1]) {
        if (dr === -1 && dg === -1 && db === -1) continue // 26 of 27 triples in B_inf(mode, 1)
        out.push([dr, dg, db])
      }
    }
  }
  return out
})()

function ditherDeltaAt(x: number, y: number, scale = 1): readonly [number, number, number] {
  const tileX = x & 31
  const tileY = y & 31
  const index = (tileY * 32 + tileX) % 64
  // ~40.6% modal (0,0,0), remainder distributed across the other 25 triples of DITHER_DELTAS_26
  const delta = index < 26 ? DITHER_DELTAS_26[index]! : [0, 0, 0]
  return [delta[0] * scale, delta[1] * scale, delta[2] * scale]
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, value))
}

function applyDitherRect(
  source: CapturedFrame,
  rect: { x: number; y: number; width: number; height: number },
  scale = 1,
): CapturedFrame {
  const rgba = new Uint8Array(source.rgba)
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const offset = (y * source.width + x) * 4
      const [dr, dg, db] = ditherDeltaAt(x, y, scale)
      rgba[offset] = clampByte(rgba[offset]! + dr)
      rgba[offset + 1] = clampByte(rgba[offset + 1]! + dg)
      rgba[offset + 2] = clampByte(rgba[offset + 2]! + db)
    }
  }
  return { width: source.width, height: source.height, rgba }
}

function ditheredBaseFrame(
  width = 12,
  height = 12,
  base: readonly [number, number, number] = [32, 35, 45],
): CapturedFrame {
  const rgba = new Uint8Array(width * height * 4)
  for (let offset = 0; offset < rgba.length; offset += 4) {
    rgba.set([base[0], base[1], base[2], 255], offset)
  }
  return applyDitherRect({ width, height, rgba }, { x: 0, y: 0, width, height }, 1)
}

function ditheredStageFrame(
  beforeFrame: CapturedFrame,
  stage: "solid" | "columns" | "rows",
  options: {
    columnEdges?: readonly number[]
    rowEdges?: readonly number[]
    form?: "basic" | "reverse"
    scale?: number
    solidMode?: readonly [number, number, number]
    calMode?: readonly [number, number, number]
    blankMode?: readonly [number, number, number]
  } = {},
): CapturedFrame {
  const columnEdges = options.columnEdges ?? [2, 4, 6, 8, 10]
  const rowEdges = options.rowEdges ?? [2, 4, 6, 8, 10]
  const form = options.form ?? "basic"
  const scale = options.scale ?? 1
  const solidMode = options.solidMode ?? [163, 117, 196]
  const calMode = options.calMode ?? (form === "reverse" ? solidMode : [180, 55, 55])
  const blankMode = options.blankMode ?? [25, 28, 36]
  const rgba = new Uint8Array(beforeFrame.rgba)
  for (let row = 0; row < rowEdges.length - 1; row++) {
    for (let col = 0; col < columnEdges.length - 1; col++) {
      const on = stage === "solid" || (stage === "columns" ? col : row) % 2 === 0
      for (let y = rowEdges[row]!; y < rowEdges[row + 1]!; y++) {
        for (let x = columnEdges[col]!; x < columnEdges[col + 1]!; x++) {
          const offset = (y * beforeFrame.width + x) * 4
          if (!on && form === "reverse" && options.blankMode === undefined) {
            // In reverse mode (`\x1b[27m`), blank cells keep the exact dithered baseline pixels from `beforeFrame`.
            continue
          }
          const mode = stage === "solid" ? solidMode : on ? calMode : blankMode
          const [dr, dg, db] = ditherDeltaAt(x, y, scale)
          rgba.set([clampByte(mode[0] + dr), clampByte(mode[1] + dg), clampByte(mode[2] + db), 255], offset)
        }
      }
    }
  }
  return { width: beforeFrame.width, height: beforeFrame.height, rgba }
}

test.each(["basic", "reverse"] as const)(
  "R=1 occupied-member paint classes calibrate a dithered Terminal.app 2.15 120x30 specimen in %s form and record the class basis (34480)",
  async (form) => {
    const width = 860
    const height = 499
    const cols = 120
    const rows = 30
    const columnEdges = Array.from({ length: cols + 1 }, (_, index) => 10 + index * 7)
    const rowEdges = Array.from({ length: rows + 1 }, (_, index) => 39 + index * 15)
    const before = ditheredBaseFrame(width, height, [32, 35, 45])
    const solid = ditheredStageFrame(before, "solid", { columnEdges, rowEdges, form })
    const columns = ditheredStageFrame(before, "columns", { columnEdges, rowEdges, form })
    const rowsFrame = ditheredStageFrame(before, "rows", { columnEdges, rowEdges, form })
    const run = calibration({
      rows,
      cols,
      geometry: { cellWidth: 7, cellHeight: 15, textWidth: 840, textHeight: 450 },
      frames: {
        "before grid paint": [before, before],
        "solid grid paint": form === "basic" ? [solid, solid] : [before, before, solid, solid],
        "column edge paint": [columns, columns],
        "row edge paint": [rowsFrame, rowsFrame],
        "restore grid paint": [before, before],
      },
      beforeCapture: (label) => {
        if (form === "reverse" && label === "collector raster calibration: solid grid paint basic confirmation") {
          throw Object.assign(new Error("Capture calibration solid grid paint basic: paint witness timeout"), {
            name: "CapturePaintTimeout",
          })
        }
      },
    })
    const measured = await run.promise
    expect(measured.origin).toEqual({ x: 10, y: 39 })
    expect(measured.pixelGeometry).toEqual({ cellWidth: 7, cellHeight: 15, textWidth: 840, textHeight: 450 })
    expect(measured.sentinel).toEqual({ form, rgb: [163, 117, 196] })
    expect(measured.basis).toContain(`paint classes R<=1 G>=16 (solid 26, columns 26/26, rows 26/26 occupied triples)`)
    expect(run.reads.get("restore grid paint")).toBe(2)
  },
)

test("R=1 occupied-member classes calibrate a dithered 4x4 grid with clipped last row and inherited row anchors (34480)", async () => {
  const before = ditheredBaseFrame(12, 12)
  const columnEdges = [2, 4, 6, 8, 10]
  const rowEdges = [2, 4, 6, 8, 9]
  const solid = ditheredStageFrame(before, "solid", { columnEdges, rowEdges })
  const columns = ditheredStageFrame(before, "columns", { columnEdges, rowEdges })
  const rowsFrame = ditheredStageFrame(before, "rows", { columnEdges, rowEdges })
  const run = calibration({
    rows: 4,
    cols: 4,
    geometry: { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 },
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
      "row edge paint": [rowsFrame, rowsFrame],
      "restore grid paint": [before, before],
    },
  })
  const measured = await run.promise
  expect(measured).toMatchObject({
    origin: { x: 2, y: 2 },
    pixelGeometry: { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 },
    visible: { width: 8, height: 7 },
  })
  expect(measured.basis).toMatch(/rows clipped 1 px at the far edge/)
  expect(measured.basis).toMatch(/paint classes R<=1 G>=16/)
})

test.each([
  "plus-or-minus-2 code spread outside R=1",
  "1-code-step drift chain reaching +2..+6 from mode",
  "antialiased foreign ramp across solid paint",
  "hole reusing existing baseline dither triple",
  "extra stripe reusing calibration paint class",
  "missing column edge reusing blank paint class",
  "fractional pitch reusing the two dithered stripe classes",
  "one column scanline shifted in dithered class",
  "wrong-class pixel on corner-fillet scanline",
  "columns stripe classes closer than G=16",
  "rows stripe classes closer than G=16",
] as const)("R=1 calibration refuses %s and still confirms baseline restoration (34480)", async (fault) => {
  const isWide = fault === "extra stripe reusing calibration paint class"
  const size = isWide ? 20 : 12
  const before = ditheredBaseFrame(size, size)
  const scale = fault === "plus-or-minus-2 code spread outside R=1" ? 2 : 1
  const columnEdges = isWide
    ? [2, 6, 10, 14, 18]
    : fault === "fractional pitch reusing the two dithered stripe classes"
      ? [2, 4, 6, 9, 10]
      : [2, 4, 6, 8, 10]
  const rowEdges = isWide ? [2, 6, 10, 14, 18] : [2, 4, 6, 8, 10]
  let solid = ditheredStageFrame(before, "solid", { columnEdges, rowEdges, scale })
  let columns = ditheredStageFrame(before, "columns", {
    columnEdges,
    rowEdges,
    scale,
    ...(fault === "columns stripe classes closer than G=16" ? { blankMode: [170, 55, 55] } : {}),
  })
  let rowsFrame = ditheredStageFrame(before, "rows", { columnEdges, rowEdges, scale })

  if (fault === "1-code-step drift chain reaching +2..+6 from mode") {
    for (let dx = 0; dx < 6; dx++) {
      const offset = (5 * 12 + (3 + dx)) * 4
      solid.rgba.set([163, 117, 196 + dx + 1, 255], offset)
    }
  } else if (fault === "antialiased foreign ramp across solid paint") {
    for (let dx = 0; dx < 6; dx++) {
      const t = (dx + 1) / 6
      const offset = (5 * 12 + (3 + dx)) * 4
      solid.rgba.set(
        [Math.round(163 + t * (32 - 163)), Math.round(117 + t * (35 - 117)), Math.round(196 + t * (45 - 196)), 255],
        offset,
      )
    }
  } else if (fault === "hole reusing existing baseline dither triple") {
    const offset = (5 * 12 + 5) * 4
    solid.rgba.set(before.rgba.slice(offset, offset + 4), offset)
  } else if (fault === "extra stripe reusing calibration paint class") {
    // Paint x=7..8 inside blank column 1 (x=6..9) with column 0's calibration triples so scanline sees 6 stripes
    for (let y = 2; y < 18; y++) {
      for (let x = 7; x <= 8; x++) {
        const src = (y * size + (x - 4)) * 4
        const dst = (y * size + x) * 4
        columns.rgba.set(columns.rgba.slice(src, src + 4), dst)
      }
    }
  } else if (fault === "missing column edge reusing blank paint class") {
    for (let y = 2; y < 10; y++) {
      for (let x = 6; x < 8; x++) {
        const src = (y * 12 + (x - 2)) * 4
        const dst = (y * 12 + x) * 4
        columns.rgba.set(columns.rgba.slice(src, src + 4), dst)
      }
    }
  } else if (fault === "one column scanline shifted in dithered class") {
    const src = (9 * 12 + 6) * 4
    const dst = (9 * 12 + 8) * 4
    columns.rgba.set(columns.rgba.slice(src, src + 4), dst)
  } else if (fault === "wrong-class pixel on corner-fillet scanline") {
    const corners: ReadonlyArray<readonly [number, number]> = [
      [2, 2],
      [9, 2],
      [2, 9],
      [9, 9],
    ]
    const cutToBefore = (source: CapturedFrame): CapturedFrame => {
      const out = { width: source.width, height: source.height, rgba: new Uint8Array(source.rgba) }
      for (const [x, y] of corners) {
        const off = (y * out.width + x) * 4
        out.rgba.set(before.rgba.slice(off, off + 4), off)
      }
      return out
    }
    solid = cutToBefore(solid)
    columns = cutToBefore(columns)
    rowsFrame = cutToBefore(rowsFrame)
    const calSrc = (4 * 12 + 2) * 4
    const blankDst = (2 * 12 + 5) * 4
    columns.rgba.set(columns.rgba.slice(calSrc, calSrc + 4), blankDst)
  } else if (fault === "rows stripe classes closer than G=16") {
    // Columns have modes (180,55,55) and (180,55,72) at distance 17 >= 16 with 0 spread, while rows have +-1 spread so distance drops to 15 < 16.
    columns = ditheredStageFrame(before, "columns", { calMode: [180, 55, 55], blankMode: [180, 55, 72], scale: 0 })
    rowsFrame = ditheredStageFrame(before, "rows", { calMode: [180, 55, 55], blankMode: [180, 55, 72], scale: 1 })
  }

  const run = calibration({
    rows: 4,
    cols: 4,
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
      "row edge paint": [rowsFrame, rowsFrame],
      "restore grid paint": [before, before],
    },
  })
  const expectedPattern =
    fault === "plus-or-minus-2 code spread outside R=1" ||
    fault === "1-code-step drift chain reaching +2..+6 from mode" ||
    fault === "antialiased foreign ramp across solid paint" ||
    fault === "hole reusing existing baseline dither triple"
      ? /non-solid grid/
      : fault === "extra stripe reusing calibration paint class" ||
          fault === "missing column edge reusing blank paint class"
        ? /missing or extra grid edge/
        : fault === "fractional pitch reusing the two dithered stripe classes"
          ? /fractional pitch/
          : fault === "one column scanline shifted in dithered class"
            ? /nonuniform columns/
            : fault === "wrong-class pixel on corner-fillet scanline"
              ? /at 5,2 on cell 2/
              : /separated by \d+ < 16 codes/
  await expect(run.promise).rejects.toThrow(expectedPattern)
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test.each(["flat dithered solid frame", "1-code change at 1 pixel inside before's own dither class"] as const)(
  "relational restore refuses %s even when calibration stages pass at R=1 (34480)",
  async (restoreFault) => {
    const before = ditheredBaseFrame(12, 12)
    const solid = ditheredStageFrame(before, "solid")
    const columns = ditheredStageFrame(before, "columns")
    const rowsFrame = ditheredStageFrame(before, "rows")
    const badRestore =
      restoreFault === "flat dithered solid frame"
        ? solid
        : (() => {
            const copy = { width: before.width, height: before.height, rgba: new Uint8Array(before.rgba) }
            const offset = (5 * 12 + 5) * 4
            copy.rgba[offset + 2] = copy.rgba[offset + 2] === 45 ? 44 : 45
            return copy
          })()
    const run = calibration({
      rows: 4,
      cols: 4,
      frames: {
        "before grid paint": [before, before],
        "solid grid paint": [solid, solid],
        "column edge paint": [columns, columns],
        "row edge paint": [rowsFrame, rowsFrame],
        "restore grid paint": [badRestore, badRestore],
      },
    })
    await expect(run.promise).rejects.toMatchObject({
      name: "CaptureRestoreFailed",
      message: expect.stringMatching(/restore grid paint.*timeout/),
    })
  },
)

test("calibration returns collector-local occupied background and sentinel paintClasses and refuses when their classes are closer than G=16 (34480)", async () => {
  const before = ditheredBaseFrame(12, 12)
  const solid = ditheredStageFrame(before, "solid")
  const columns = ditheredStageFrame(before, "columns")
  const rowsFrame = ditheredStageFrame(before, "rows")
  // Chrome outside the 8x8 grid at (2,2) carries a distinct title-bar colour (30,30,30) that must NOT enter background.members.
  before.rgba.set([30, 30, 30, 255], 0)
  solid.rgba.set([30, 30, 30, 255], 0)
  columns.rgba.set([30, 30, 30, 255], 0)
  rowsFrame.rgba.set([30, 30, 30, 255], 0)
  const ok = await calibration({
    rows: 4,
    cols: 4,
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [solid, solid],
      "column edge paint": [columns, columns],
      "row edge paint": [rowsFrame, rowsFrame],
      "restore grid paint": [before, before],
    },
  }).promise
  expect(ok.paintClasses).toBeDefined()
  expect(ok.paintClasses?.background.anchor).toEqual([32, 35, 45])
  expect(ok.paintClasses?.sentinel.anchor).toEqual([163, 117, 196])
  expect(ok.paintClasses?.background.members.has((30 << 16) | (30 << 8) | 30)).toBe(false)
  expect(ok.paintClasses?.background.members.has((32 << 16) | (35 << 8) | 45)).toBe(true)
  expect(ok.paintClasses?.sentinel.members.has((163 << 16) | (117 << 8) | 196)).toBe(true)

  // A solid witness whose occupied R=1 class is separated from the unmasked before background class by 15 < 16 codes refuses.
  const closeSolid = ditheredStageFrame(before, "solid", { solidMode: [32, 35, 62] })
  const closeRun = calibration({
    rows: 4,
    cols: 4,
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [closeSolid, closeSolid],
      "column edge paint": [columns, columns],
      "row edge paint": [rowsFrame, rowsFrame],
      "restore grid paint": [before, before],
    },
  })
  await expect(closeRun.promise).rejects.toThrow(
    /background class .* and witness class .* are separated by 15 < 16 codes/,
  )
})

// #34932 (@cto 34932-reverse-seam-ruling-2325 items 2, 3, 6): with the reverse screen mode requested, the
// same canvas and lifetime witnesses normal -> reverse -> normal. No existing case sets DECSCNM at all, so
// none of them can see a witness that is synthesized, skipped, kept after a failed return, or left set.
const DECSCNM_SET = "\x1b[?5h"
const DECSCNM_RESET = "\x1b[?5l"

test("an undeclared calibration never sets the reverse screen mode and returns no reverse witness", async () => {
  const run = calibration()
  const result = await run.promise
  expect(result.reverseScreen).toBeUndefined()
  expect(run.writes.join("")).not.toContain(DECSCNM_SET)
  expect(run.reads.get("reverse screen blank")).toBeUndefined()
})

test("a working inversion witnesses the reverse background and the sentinel paint actually seen under it", async () => {
  const run = calibration({ screenMode: "reverse" })
  const result = await run.promise
  // The normal reading is unchanged by the extra witness.
  expect(result).toMatchObject({ pixelGeometry: geometry, sentinel: { form: "basic", rgb: [255, 0, 255] } })
  expect(result.reverseScreen).toMatchObject({
    status: "witnessed",
    sentinel: { form: "basic", rgb: [10, 20, 30] },
    paintClasses: { background: { anchor: [250, 250, 250] }, sentinel: { anchor: [10, 20, 30] } },
  })
  // Normal -> reverse -> normal on one canvas: set after the row stage, reset before the return is proven.
  const all = run.writes.join("")
  const set = all.indexOf(DECSCNM_SET)
  const reset = all.indexOf(DECSCNM_RESET, set)
  expect(set).toBeGreaterThan(all.indexOf("\x1b[41m"))
  expect(reset).toBeGreaterThan(set)
  expect(run.reads.get("reverse screen return")).toBe(2)
  expect(run.reads.get("restore grid paint")).toBe(2)
  expect(run.writes.at(-1)).toBe("\x1b[?25h")
})

test("a sentinel paint the mode leaves unchanged is still the witnessed reverse pair", async () => {
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen solid paint": Array(2).fill(onCanvas(rasterFrame("solid"), REVERSED_CANVAS)) },
  })
  const result = await run.promise
  // Same sentinel colour as the normal paint, but measured on the reversed canvas: its background is the
  // reverse one, which no copy of the normal pair could carry.
  expect(result.reverseScreen).toMatchObject({
    status: "witnessed",
    sentinel: { rgb: [255, 0, 255] },
    paintClasses: { background: { anchor: [250, 250, 250] }, sentinel: { anchor: [255, 0, 255] } },
  })
})

// #34932 (@cpo/term 167a05b6; @cto 34932-equal-paint-amendment-0443): Alacritty on Linux ignores DECSCNM. An
// unavailable witness refused every read under the mode, so modes.reverse-video went from Unsupported (its pixel read
// saw no change) to PROBE INVALID. A current blank and a fresh sentinel paint, both confirmed under the mode and
// equal to the normal pair, are a witness; the probe, not calibration, still decides the feature.
test("an ignored reverse screen mode is witnessed with the measured paint, which equals the normal pair", async () => {
  const run = calibration({
    screenMode: "reverse",
    frames: {
      "reverse screen blank": [blank, blank],
      "reverse screen solid paint": Array(2).fill(rasterFrame("solid")),
    },
  })
  const result = await run.promise
  expect(result.reverseScreen?.status).toBe("witnessed")
  if (result.reverseScreen?.status !== "witnessed") throw new Error("expected a witnessed reverse screen")
  expect(result.reverseScreen.paintClasses).toEqual(result.paintClasses)
  expect(result.basis).toContain("reverse screen paint measured under DECSCNM stayed equal to the normal pair")
  // Measured under the mode, never copied: both reverse stages were read.
  expect(run.reads.get("reverse screen blank")).toBe(2)
  expect(run.reads.get("reverse screen solid paint")).toBe(2)
  expect(run.reads.get("reverse screen return")).toBe(2)
})

test("a reversing terminal's witness does not claim paint equal to the normal pair", async () => {
  const result = await calibration({ screenMode: "reverse" }).promise
  expect(result.reverseScreen?.status).toBe("witnessed")
  expect(result.basis).not.toContain("stayed equal to the normal pair")
})

test("a sentinel that differs from the normal pair on an equal reverse blank is a named unavailable witness", async () => {
  const other = rasterFrame("solid", false, [10, 20, 30])
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen blank": [blank, blank], "reverse screen solid paint": [other, other] },
  })
  const result = await run.promise
  expect(result.reverseScreen).toEqual({
    status: "unavailable",
    reason:
      "reverse screen blank stayed equal to the normal blank, but its measured sentinel paint classes differ from the normal pair",
  })
  expect(result.basis).not.toContain("stayed equal to the normal pair")
  expect(run.reads.get("reverse screen return")).toBe(2)
})

test("an ignored mode whose sentinel paint never shows is a named unavailable witness, never the normal pair", async () => {
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen blank": [blank, blank], "reverse screen solid paint": [blank, blank, blank, blank] },
  })
  const result = await run.promise
  expect(result.reverseScreen).toMatchObject({
    status: "unavailable",
    reason: expect.stringContaining("was not observed on the reversed blank canvas"),
  })
})

// #37240 (@cto 29fc67ff): WezTerm 20240203 on macOS (run 44826251291) and its Linux build (a60913e4) swap each
// cell's colours under DECSCNM, so the basic sentinel (a background-only SGR 45 space) shows the default foreground:
// every "reverse screen solid paint" confirmation equalled the grey reversed blank. The reverse stage now runs the
// same candidate loop as the normal stage, so the SGR 7 form is tried next and its measured paint is the witness.
test("a reverse screen that hides the basic sentinel witnesses the reverse form, named in the basis", async () => {
  const shown = onCanvas(rasterFrame("solid", false, [32, 32, 32]), REVERSED_CANVAS)
  const labels: string[] = []
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen solid paint": [shown, shown] },
    beforeCapture: (label) => {
      labels.push(label)
      if (label.includes("reverse screen solid paint basic")) {
        throw Object.assign(new Error("Capture calibration reverse screen solid paint basic: paint witness timeout"), {
          name: "CapturePaintTimeout",
        })
      }
    },
  })
  const result = await run.promise
  // The normal sentinel is unchanged; only the witness under the mode takes the next form.
  expect(result.sentinel).toMatchObject({ form: "basic" })
  expect(result.reverseScreen).toMatchObject({
    status: "witnessed",
    sentinel: { form: "reverse", rgb: [32, 32, 32] },
    paintClasses: { background: { anchor: [250, 250, 250] }, sentinel: { anchor: [32, 32, 32] } },
  })
  expect(result.basis).toContain(
    "reverse screen sentinel reverse (basic: not observed, reverse: observed) rgb 32,32,32 on reversed canvas 250,250,250",
  )
  expect(labels.some((label) => label.includes("reverse screen solid paint reverse"))).toBe(true)
  // The reverse form was painted under the mode, after DECSCNM was set and before it was reset.
  const all = run.writes.join("")
  const set = all.indexOf(DECSCNM_SET)
  expect(all.indexOf("\x1b[7m", set)).toBeGreaterThan(set)
  expect(all.indexOf("\x1b[7m", set)).toBeLessThan(all.indexOf(DECSCNM_RESET, set))
})

// #37240 (@cto 99c11b1d): WezTerm 20240203 paints every space as the default foreground under DECSCNM, so neither
// space form showed (Mac 44832680058: 19 basic and 18 reverse frames equal the reversed blank 66e9f8ed; Linux
// c373a1a6: equal to b83577df). The block form, a magenta glyph on magenta, is tried last and is the witness.
test("a reverse screen that hides both space forms witnesses the block form, written as a coloured full block", async () => {
  const shown = onCanvas(rasterFrame("solid", false, [204, 85, 204]), REVERSED_CANVAS)
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen solid paint": [shown, shown] },
    beforeCapture: (label) => {
      if (label.includes("reverse screen solid paint basic") || label.includes("reverse screen solid paint reverse")) {
        throw Object.assign(new Error(`Capture calibration ${label}: paint witness timeout`), {
          name: "CapturePaintTimeout",
        })
      }
    },
  })
  const result = await run.promise
  expect(result.sentinel).toMatchObject({ form: "basic" })
  expect(result.reverseScreen).toMatchObject({ status: "witnessed", sentinel: { form: "block", rgb: [204, 85, 204] } })
  expect(result.basis).toContain(
    "reverse screen sentinel block (basic: not observed, reverse: not observed, block: observed)",
  )
  const all = run.writes.join("")
  const set = all.indexOf(DECSCNM_SET)
  const block = all.indexOf("\x1b[35;45m\u2588", set)
  expect(block).toBeGreaterThan(set)
  expect(block).toBeLessThan(all.indexOf(DECSCNM_RESET, set))
})

test("an ambiguous reverse witness is a named unavailable outcome", async () => {
  const holed = onCanvas(rasterFrame("solid", false, [10, 20, 30]), REVERSED_CANVAS)
  holed.rgba.set([...REVERSED_CANVAS, 255], (5 * 12 + 5) * 4)
  const run = calibration({ screenMode: "reverse", frames: { "reverse screen solid paint": [holed, holed] } })
  const result = await run.promise
  expect(result.reverseScreen).toMatchObject({
    status: "unavailable",
    reason: expect.stringContaining("reverse screen witness ambiguous: Capture calibration non-solid grid"),
  })
})

/** Kitty 0.49.2's 800x600 Linux window: a 61x20 grid of 13x29 cells at 3,10 painted `paint`, black padding. */
function kittyWindow(paint: (column: number, row: number) => readonly [number, number, number]): CapturedFrame {
  const rgba = new Uint8Array(800 * 600 * 4)
  for (let offset = 3; offset < rgba.length; offset += 4) rgba[offset] = 255
  for (let row = 0; row < 20; row++) {
    for (let column = 0; column < 61; column++) {
      const rgb = paint(column, row)
      for (let y = 10 + row * 29; y < 10 + (row + 1) * 29; y++) {
        for (let x = 3 + column * 13; x < 3 + (column + 1) * 13; x++) rgba.set(rgb, (y * 800 + x) * 4)
      }
    }
  }
  return { width: 800, height: 600, rgba }
}

// #37278: kitty 0.49.2 on Linux (runs 2026-11-20T23-06-02-435Z-9469f807a970 and 2026-11-21T00-43-55-159Z-fa970343b55d)
// leaves its window padding black under DECSCNM and reverses only the cells (grey 221). The basic sentinel never shows
// under the mode (#35058), so the shared loop paints the SGR 7 form next, and that double inversion shows the black
// starting blank again (trace captures 28-29 equal capture 0, digest a7aff0f8e). Black was already visible in the
// padding: an ambiguous witness, the stage's named unavailable outcome. It was thrown as a plain error instead, so the
// calibration failed and all 264 rows with it, where the run before #37240 had installed it with the mode unavailable.
test("a reverse form that shows only the colour already in the window's padding is a named unavailable witness", async () => {
  const before = kittyWindow(() => [0, 0, 0])
  const solid = kittyWindow(() => [203, 30, 209])
  const run = calibration({
    screenMode: "reverse",
    rows: 20,
    cols: 61,
    frames: {
      "before grid paint": [before, before],
      "solid grid paint": [solid, solid],
      "column edge paint": Array(2).fill(kittyWindow((column) => (column % 2 === 0 ? [204, 4, 3] : [0, 0, 0]))),
      "row edge paint": Array(2).fill(kittyWindow((_column, row) => (row % 2 === 0 ? [204, 4, 3] : [0, 0, 0]))),
      "reverse screen blank": Array(2).fill(kittyWindow(() => [221, 221, 221])),
      "reverse screen solid paint": [before, before],
      "reverse screen return": [solid, solid],
      "restore grid paint": [before, before],
    },
    beforeCapture: (label) => {
      if (label.includes("reverse screen solid paint basic")) {
        throw Object.assign(new Error(`Capture calibration ${label}: paint witness timeout`), {
          name: "CapturePaintTimeout",
        })
      }
    },
  })
  const result = await run.promise
  expect(result).toMatchObject({
    origin: { x: 3, y: 10 },
    pixelGeometry: { cellWidth: 13, cellHeight: 29, textWidth: 793, textHeight: 580 },
    sentinel: { form: "basic", rgb: [203, 30, 209] },
  })
  expect(result.reverseScreen).toEqual({
    status: "unavailable",
    reason:
      "reverse screen witness ambiguous: Capture calibration grid witness colour was already visible before the requested paint",
  })
  // The SGR 7 form was the one painted under the mode, and the normal paint was still proven back.
  const all = run.writes.join("")
  const set = all.indexOf(DECSCNM_SET)
  expect(all.indexOf("\x1b[7m", set)).toBeGreaterThan(set)
  expect(all.indexOf("\x1b[7m", set)).toBeLessThan(all.indexOf(DECSCNM_RESET, set))
  expect(run.reads.get("reverse screen return")).toBe(2)
  expect(run.reads.get("restore grid paint")).toBe(2)
})

// #35058: kitty 0.49.2 on Linux. Its sentinel paint never showed on the reversed blank canvas, so the stage
// kept capturing until its deadline, and the last capture's own xdotool step then refused "deadline expired
// before invocation" inside the capture. That is the unseen-paint outcome the stage already names; it was
// rethrown as an apparatus error instead, so calibration failed and every row of the batch with it
// (run 2026-11-19T11-06-01-457Z-d1ff1d7e06b2: 264 of 273 rows probe-invalid, no capture returned).
test("an unseen reverse paint whose stage deadline expires inside a capture is a named unavailable witness", async () => {
  // The error the collector's own command step raises once the stage deadline handed to it has passed.
  const expired: unknown = await command("true", [], undefined, Date.now() - 1).catch((error: unknown) => error)
  expect(expired).toMatchObject({ message: "Capture command true deadline expired before invocation" })
  let solidReads = 0
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen solid paint": [reversedBlank, reversedBlank, reversedBlank] },
    beforeCapture: (label) => {
      if (label.includes("reverse screen solid paint") && ++solidReads === 3) throw expired
    },
  })
  const result = await run.promise
  expect(result.reverseScreen).toEqual({
    status: "unavailable",
    // #37240: both sentinel forms were tried under the mode before the witness is called unavailable.
    reason:
      "reverse screen sentinel paint (basic: not observed, reverse: not observed, block: not observed) was not observed on the reversed blank canvas",
  })
  // The mode is still reset and the normal paint proven before the result is returned.
  expect(run.reads.get("reverse screen return")).toBe(2)
})

// #35058: the same expiry can land in the blank stage (GNU screen, run 2026-11-19T11-36-03-419Z-a1cb26f9ea61, before
// an unchanged blank was accepted); here the blank never settles, so the stage runs out inside a capture.
test("a reverse blank whose stage deadline expires inside a capture is a named unavailable witness", async () => {
  const expired: unknown = await command("true", [], undefined, Date.now() - 1).catch((error: unknown) => error)
  let blankReads = 0
  const run = calibration({
    screenMode: "reverse",
    frames: { "reverse screen blank": [blank, reversedBlank, blank] },
    beforeCapture: (label) => {
      if (label.includes("reverse screen blank") && ++blankReads === 3) throw expired
    },
  })
  const result = await run.promise
  expect(result.reverseScreen).toEqual({
    status: "unavailable",
    reason: "reverse screen blank canvas was not confirmed after DECSCNM was set",
  })
  expect(run.reads.get("reverse screen solid paint")).toBeUndefined()
  expect(run.reads.get("reverse screen return")).toBe(2)
})

test("an apparatus error inside a reverse capture before its stage deadline stays fatal", async () => {
  const run = calibration({
    screenMode: "reverse",
    beforeCapture: (label) => {
      if (label.includes("reverse screen solid paint")) throw new Error("adapter I/O")
    },
  })
  await expect(run.promise).rejects.toThrow("adapter I/O")
})

test("a failed return to the normal paint invalidates the whole calibration", async () => {
  const stuck = onCanvas(rasterFrame("solid", false, [10, 20, 30]), REVERSED_CANVAS)
  const run = calibration({ screenMode: "reverse", frames: { "reverse screen return": [stuck] } })
  const refused = await run.promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
  // #37678: codimac Terminal.app refused here with nothing kept. The refusal carries the normal paint it waited
  // for and the last frame it saw, for the run's archive, and says what each capture of the stage did.
  expect(refused?.frames).toEqual({ before: rasterFrame("solid"), after: stuck, stage: "reverse screen return" })
  expect(refused?.detail).toMatch(
    /^stage=reverse screen return, 2 capture\(s\) in 100 ms: #1 1 ms not accepted; #2 100 ms ended after the deadline; last frame differs from the normal sentinel paint in \d+ pixel\(s\), bbox \(\d+,\d+\)-\(\d+,\d+\), \d+ distinct after-colour\(s\)/,
  )
  // The established restore still runs and is witnessed after the refusal.
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("a return seen once but not confirmed in time says the paint returned and the capture was slow", async () => {
  const run = calibration({ screenMode: "reverse", frames: { "reverse screen return": [rasterFrame("solid")] } })
  const refused = await run.promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused?.name).toBe("CaptureCalibrationRefused")
  // The stable sentence stays; the detail separates a slow capture from a paint that never came back.
  expect(refused?.detail).toBe(
    "stage=reverse screen return, 2 capture(s) in 100 ms: #1 1 ms accepted; #2 100 ms ended after the deadline; " +
      "last frame equals the normal sentinel paint",
  )
  expect(refused?.frames?.after).toEqual(rasterFrame("solid"))
})

test("an error while reversed still resets the mode before the restore is witnessed", async () => {
  const run = calibration({
    screenMode: "reverse",
    beforeCapture: (label) => {
      if (label.includes("reverse screen solid paint")) throw new Error("fixture capture lost")
    },
  })
  await expect(run.promise).rejects.toThrow("fixture capture lost")
  const restoreWrite = run.writes.findLastIndex((write) => write.includes(DECSCNM_RESET))
  expect(restoreWrite).toBeGreaterThan(run.writes.findLastIndex((write) => write.includes(DECSCNM_SET)))
  expect(run.writes[restoreWrite]).toMatch(/^\x1b\[0m\x1b\[\?5l/)
  expect(run.reads.get("restore grid paint")).toBe(2)
})

// #38084: when a transient outside-grid overlay (such as Ghostty's macOS scrollbar) is present in
// baseline and fades out during stage=solid, restoreGrid must verify the grid itself restored to
// baseline rather than waiting forever for the faded overlay to reappear and masking paint-outside-grid
// inside CaptureRestoreFailed.
test("after paint-outside-grid from a faded outside strip, restore verifies the grid and keeps code=paint-outside-grid (#38084)", async () => {
  const withOverlay = (frame: CapturedFrame): CapturedFrame => {
    const rgba = new Uint8Array(frame.rgba)
    for (let y = 10; y < 20; y++) {
      const offset = (y * frame.width + (frame.width - 2)) * 4
      rgba[offset] = 158
      rgba[offset + 1] = 160
      rgba[offset + 2] = 163
      rgba[offset + 3] = 255
    }
    return { width: frame.width, height: frame.height, rgba }
  }
  const beforeWithScrollbar = withOverlay(blank)
  // During solid paint, the overlay scrollbar faded away to blank background (outside the grid).
  // After erase, the grid matches baseline while the scrollbar stays gone.
  const run = calibration({
    frames: {
      "before grid paint": [beforeWithScrollbar, beforeWithScrollbar],
      "solid grid paint": [rasterFrame("solid"), rasterFrame("solid")],
      "restore grid paint": [blank, blank],
    },
  })
  const refused = await run.promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused).toMatchObject({
    name: "CaptureCalibrationRefused",
    code: "paint-outside-grid",
  })
  expect(refused?.frames?.stage).toBe("solid")
  expect(run.reads.get("restore grid paint")).toBe(2)
})

test("after paint-outside-grid, a grid that genuinely fails to restore still throws CaptureRestoreFailed (#38084)", async () => {
  const withOverlay = (frame: CapturedFrame): CapturedFrame => {
    const rgba = new Uint8Array(frame.rgba)
    for (let y = 10; y < 20; y++) {
      const offset = (y * frame.width + (frame.width - 2)) * 4
      rgba[offset] = 158
      rgba[offset + 1] = 160
      rgba[offset + 2] = 163
      rgba[offset + 3] = 255
    }
    return { width: frame.width, height: frame.height, rgba }
  }
  const beforeWithScrollbar = withOverlay(blank)
  // Grid stays painted solid during restore (never clears), so restoration genuinely failed.
  const run = calibration({
    frames: {
      "before grid paint": [beforeWithScrollbar, beforeWithScrollbar],
      "solid grid paint": [rasterFrame("solid"), rasterFrame("solid")],
      "restore grid paint": [rasterFrame("solid"), rasterFrame("solid")],
    },
  })
  const refused = await run.promise.then(
    () => undefined,
    (error: unknown) => error as AggregateError,
  )
  expect(refused?.name).toBe("CaptureRestoreFailed")
  expect(refused?.cause).toMatchObject({ name: "CaptureCalibrationRefused", code: "paint-outside-grid" })
})

/** Codimac Terminal.app 2.15 run f0449026's 8 retained calibration frames, by stage, under their own sha256 names (#37678). */
const TERMINAL_APP_F0449026_FRAMES: Record<string, string> = {
  before: "cf6d695a7e020339646c40c8be309495abb61ee176c85b0c15d68e6c67faf777",
  solid: "2206597ca409abda0e23badde55265c516c18809117c964e1ea5b05f6b0c9acb",
  columns: "fe1d94482e3836ed9659f03cfff95a666086a8201d698f31ed1241b6e4df2ef3",
  rows: "e97ab4c16044d1e0761fe210565caad33c8f28fe2659e10b05acd5d5f972f182",
  reverseBlank: "e52902d675c977bedbbc20621e36e8c19c162ce95e4d8d219a66c73415213cd0",
  reverseSolid: "de3aadebf1dc963de4d3d328822f3147722eacb3a2a967dbf201b1e63de7fe29",
  reverseReturn: "e14cb739838387a63111bb3609e168f47193b284cb5a970075f2d63f2777427a",
  restore: "f3dad45c7eaf285f683527a6638d380f98d12f6f01e3437c826a329e8502bdc8",
}

function cloneFrame(source: CapturedFrame): CapturedFrame {
  return { width: source.width, height: source.height, rgba: new Uint8Array(source.rgba) }
}

function terminalAppF0449026Frames() {
  return {
    before: retainedFrame("before", TERMINAL_APP_F0449026_FRAMES),
    solid: retainedFrame("solid", TERMINAL_APP_F0449026_FRAMES),
    columns: retainedFrame("columns", TERMINAL_APP_F0449026_FRAMES),
    rows: retainedFrame("rows", TERMINAL_APP_F0449026_FRAMES),
    reverseBlank: retainedFrame("reverseBlank", TERMINAL_APP_F0449026_FRAMES),
    reverseSolid: retainedFrame("reverseSolid", TERMINAL_APP_F0449026_FRAMES),
    reverseReturn: retainedFrame("reverseReturn", TERMINAL_APP_F0449026_FRAMES),
    restore: retainedFrame("restore", TERMINAL_APP_F0449026_FRAMES),
  }
}

function terminalAppF0449026Run(overrides?: { reverseReturn?: CapturedFrame; restore?: CapturedFrame }) {
  const f = terminalAppF0449026Frames()
  const reverseReturn = overrides?.reverseReturn ?? f.reverseReturn
  const restore = overrides?.restore ?? f.restore
  return calibration({
    rows: 30,
    cols: 120,
    screenMode: "reverse",
    frames: {
      "before grid paint": [f.before, f.before],
      "solid grid paint": [f.solid, f.solid],
      "column edge paint": [f.columns, f.columns],
      "row edge paint": [f.rows, f.rows],
      "reverse screen blank": [f.reverseBlank, f.reverseBlank],
      "reverse screen solid paint": [f.reverseSolid, f.reverseSolid],
      "reverse screen return": [reverseReturn, reverseReturn],
      "restore grid paint": [restore, restore],
    },
  })
}

// #37678 (@cto 5dd7b425 + c6b4ce8c): Terminal.app 2.15's DECSCNM reset repaints its top/bottom padding
// margins (y=32..38 and y=489..498, 6,800 px including 16 semi-transparent rounded-corner pixels) from
// AppKit's initial fill into Terminal.app's text-view fill (backgroundClass), while the 378,000 px grid,
// titlebar (y<32), and left/right margins stay byte-identical and post-DECSCNM restore stays byte-identical.
test("retained Terminal.app f0449026 DECSCNM margin settling calibrates and records settled counts (#37678)", async () => {
  const result = await terminalAppF0449026Run().promise
  expect(result.pixelGeometry).toEqual({ cellWidth: 7, cellHeight: 15, textWidth: 840, textHeight: 450 })
  expect(result.origin).toEqual({ x: 10, y: 39 })
  expect(result.reverseScreen?.status).toBe("witnessed")
  expect(result.basis).toContain("reverse return 6800 px settled to background class (16 semi-transparent)")
})

test("reverse screen return refuses a DECSCNM-painted margin pixel left white after reset (#37678)", async () => {
  const f = terminalAppF0449026Frames()
  const stuckWhite = cloneFrame(f.reverseReturn)
  // Top-margin pixel (100, 35) was painted white by DECSCNM; leave it white (226,226,226@255).
  stuckWhite.rgba.set([226, 226, 226, 255], (35 * stuckWhite.width + 100) * 4)
  const refused = await terminalAppF0449026Run({ reverseReturn: stuckWhite, restore: f.before }).promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
  expect(refused?.detail).toContain("stage=reverse screen return")
  expect(refused?.detail).toContain("(100,35)")
})

test("reverse screen return refuses one changed pixel outside the grid that DECSCNM never painted (#37678)", async () => {
  const f = terminalAppF0449026Frames()
  const titlebarMutated = cloneFrame(f.reverseReturn)
  // Titlebar pixel (100, 10) was unchanged under DECSCNM; even setting it to backgroundClass anchor (32,35,45@255) refuses.
  titlebarMutated.rgba.set([32, 35, 45, 255], (10 * titlebarMutated.width + 100) * 4)
  const refused = await terminalAppF0449026Run({ reverseReturn: titlebarMutated, restore: f.before }).promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
  expect(refused?.detail).toContain("(100,10)")
})

test("reverse screen return refuses a DECSCNM-painted margin pixel returning outside backgroundClass (#37678)", async () => {
  const f = terminalAppF0449026Frames()
  const wrongColour = cloneFrame(f.reverseReturn)
  // Top-margin pixel (100, 35) returns to (32,35,50@255) — outside R<=1 of (32,35,45).
  wrongColour.rgba.set([32, 35, 50, 255], (35 * wrongColour.width + 100) * 4)
  const refused = await terminalAppF0449026Run({ reverseReturn: wrongColour, restore: f.before }).promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refused).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
  expect(refused?.detail).toContain("(100,35)")
})

test("reverse screen return refuses a white or wrong-colour semi-transparent corner pixel (#37678)", async () => {
  const f = terminalAppF0449026Frames()
  const whiteCorner = cloneFrame(f.reverseReturn)
  // Rounded bottom-right corner pixel (855, 494) keeps alpha 26 from normalSolid, but stays reversed white (226,226,226@26).
  whiteCorner.rgba.set([226, 226, 226, 26], (494 * whiteCorner.width + 855) * 4)
  const refusedWhite = await terminalAppF0449026Run({ reverseReturn: whiteCorner, restore: f.before }).promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refusedWhite).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
  expect(refusedWhite?.detail).toContain("(855,494)")

  // Changed alpha at that same corner pixel also refuses even when RGB matches backgroundClass.
  const shiftedAlpha = cloneFrame(f.reverseReturn)
  shiftedAlpha.rgba.set([32, 35, 45, 27], (494 * shiftedAlpha.width + 855) * 4)
  const refusedAlpha = await terminalAppF0449026Run({ reverseReturn: shiftedAlpha, restore: f.before }).promise.then(
    () => undefined,
    (error: unknown) => error as CaptureCalibrationRefusal,
  )
  expect(refusedAlpha).toMatchObject({
    name: "CaptureCalibrationRefused",
    message: expect.stringContaining("the normal sentinel paint did not return after DECSCNM was reset"),
  })
})

test("restore grid paint after witnessed reverseReturn refuses an outside-grid drift from reverseReturn (#37678)", async () => {
  const f = terminalAppF0449026Frames()
  const driftedRestore = cloneFrame(f.restore)
  driftedRestore.rgba.set([32, 35, 45, 255], (10 * driftedRestore.width + 100) * 4)
  await expect(terminalAppF0449026Run({ restore: driftedRestore }).promise).rejects.toThrow(
    /restore grid paint confirmation: paint witness timeout/,
  )
})

test("calibrateCaptureOrigin witnesses alternate-1049 and alternate-47 at shifted origin (-16,-10 px equivalent) and refuses mismatched grid (#37701)", async () => {
  // 4x4 grid of 2x2 cells (8x8 total) inside a 16x16 window: primary sits at (4,4), alternate sits at (1,2) (-3,-2 px).
  const size = 16
  const empty = frame(size)
  const primaryGrid = (stage: "solid" | "columns" | "rows") =>
    gridFrame(size, [4, 6, 8, 10, 12], [4, 6, 8, 10, 12], stage)
  const altGridSameSize = () => gridFrame(size, [1, 3, 5, 7, 9], [2, 4, 6, 8, 10], "solid")
  const altGridWrongWidth = () => gridFrame(size, [1, 3, 5, 7, 10], [2, 4, 6, 8, 10], "solid")

  const runAlt = async (alt47Frame: CapturedFrame) => {
    const writes: string[] = []
    let now = 0
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const stageFrames: Array<[string, CapturedFrame]> = [
      ["before grid paint", empty],
      ["solid grid paint", primaryGrid("solid")],
      ["column edge paint", primaryGrid("columns")],
      ["row edge paint", primaryGrid("rows")],
      ["alternate-1049 screen blank", empty],
      ["alternate-1049 screen solid paint", altGridSameSize()],
      ["alternate-1049 screen return", primaryGrid("solid")],
      ["alternate-47 screen blank", empty],
      ["alternate-47 screen solid paint", alt47Frame],
      ["alternate-47 screen return", primaryGrid("solid")],
      ["restore grid paint", empty],
    ]
    try {
      const result = await calibrateCaptureOrigin({
        ctx: {
          rows: 4,
          cols: 4,
          write: (text: string) => writes.push(text),
          queryMode: async () => "unknown",
          queryWithSentinelOutcome: async () => ({ reason: "sentinel", match: null, raw: "", rawBase64: "" }),
          queryOutcome: async () => ({ reason: "timeout", match: null, raw: "", rawBase64: "" }),
        } as unknown as TermProbeSource,
        screenModes: ["alternate-1049", "alternate-47"],
        timeoutMs: 100,
        captureRaw: async (label) => {
          now += 1
          const matched = stageFrames.find(([key]) => label.includes(key))
          if (!matched) throw new Error(`Unexpected stage ${label}`)
          return matched[1]
        },
      })
      return { result, writes }
    } finally {
      clock.mockRestore()
    }
  }

  const bothWitnessed = await runAlt(altGridSameSize())
  expect(bothWitnessed.result.origin).toEqual({ x: 4, y: 4 })
  expect(bothWitnessed.result.alternateScreens?.["alternate-1049"]).toMatchObject({
    status: "witnessed",
    origin: { x: 1, y: 2 },
    pixelGeometry: { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 },
  })
  expect(bothWitnessed.result.alternateScreens?.["alternate-47"]).toMatchObject({
    status: "witnessed",
    origin: { x: 1, y: 2 },
    pixelGeometry: { cellWidth: 2, cellHeight: 2, textWidth: 8, textHeight: 8 },
  })
  expect(bothWitnessed.writes.some((w) => w.includes("\x1b[?1049h"))).toBe(true)
  expect(bothWitnessed.writes.some((w) => w.includes("\x1b[?1049l"))).toBe(true)
  expect(bothWitnessed.writes.some((w) => w.includes("\x1b[?47h"))).toBe(true)
  expect(bothWitnessed.writes.some((w) => w.includes("\x1b[?47l"))).toBe(true)

  // Mismatched alternate grid width -> alternate-47 stays unavailable with named reason while primary + 1049 succeed.
  const mismatch = await runAlt(altGridWrongWidth())
  expect(mismatch.result.alternateScreens?.["alternate-1049"]?.status).toBe("witnessed")
  expect(mismatch.result.alternateScreens?.["alternate-47"]).toEqual({
    status: "unavailable",
    reason: "alternate-47 grid 9x8 at 1,2 differs from primary grid 8x8 at 4,4",
  })
})

// #40673: Terminal.app 2.15 run 9544b6993d34. Leaving alternate screen 47 restored every pixel of the
// 840x450 text grid, but 114 pixels of window chrome above and below the right corner (x 843..859,
// y 32..498) settled to new values and stayed there through the final blank. Whole-window equality
// refused the run before any probe. These are the run's own six frames, by PNG hash.
const TERMINAL_APP_9544B699_FRAMES: Record<string, { png: string; pixels: string }> = {
  before: {
    png: "9aa17520f29d550ead99bf9ddf9a03486280f70e398ad223930a4a9dc438f689",
    pixels: "f97f518de78ad0cafc24afc4b0cca3766700ce38ef7ce9e3b9eff018fa7b34a2",
  },
  solid: {
    png: "d6e29f755300d370fed97ad141746e12d646a19add93246e7327da319c5d8b91",
    pixels: "2fbe8dc3a019cf1d8e5114ec1ec4a6b694720cff8533f67e4114482483d44bc4",
  },
  columns: {
    png: "1840dd76fa5010c4bffd4f48df5b2e2ff256caa30f9be1fe64b0c690de85e9ff",
    pixels: "8b91259dc4875ff51d3c5fcf4ec215a166fb6e8d1dde4636545157d2e49b9878",
  },
  rows: {
    png: "d07bd08eaf9f1531269bac6f52fb8f7c89a82229015a7ab5358ee6c2ea87c7d0",
    pixels: "025dadeb77dd946a318689ce14b11d9a837f01751c0324b01c2b7db1346f252a",
  },
  altReturn: {
    png: "243b1f359d2857baf572566877fbc6599f2fe4cf0b939dde6881b847f72f55ea",
    pixels: "91a09fe143f5233d324a3e540de92aac1272add6e2db69a86f2f7b11c2c0b607",
  },
  restore: {
    png: "b8c50787984c9d401e6b05422854bcc355a7db982cb1670da7030c74a41095a5",
    pixels: "35aaa4005f74c7799f1b5b0ac16404d2352da1f7efa29bd51d20aff88c73b02f",
  },
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

function terminalApp9544b699Frames() {
  const read = (name: string) =>
    retainedFrame(
      name,
      Object.fromEntries(Object.entries(TERMINAL_APP_9544B699_FRAMES).map(([key, { png }]) => [key, png])),
    )
  return {
    before: read("before"),
    solid: read("solid"),
    columns: read("columns"),
    rows: read("rows"),
    altReturn: read("altReturn"),
    restore: read("restore"),
  }
}

/** One changed colour byte at (x, y): the smallest difference a comparison can miss. */
function withPixelByteChanged(source: CapturedFrame, x: number, y: number): CapturedFrame {
  const changed = cloneFrame(source)
  const offset = (y * source.width + x) * 4
  changed.rgba[offset] = changed.rgba[offset]! ^ 1
  return changed
}

/**
 * The run as the collector drove it: alternate screen 47 only. In the retained trace the alternate blank and
 * alternate solid frames were the primary ones byte for byte, so they are read from the same two PNGs. Each stage
 * answers its scripted frames in order and then repeats the last one.
 */
async function terminalApp9544b699Run(
  overrides: { altReturn?: CapturedFrame[]; restore?: CapturedFrame[]; timeoutMs?: number } = {},
) {
  const f = terminalApp9544b699Frames()
  const script: Array<[string, CapturedFrame[]]> = [
    ["before grid paint", [f.before]],
    ["solid grid paint", [f.solid]],
    ["column edge paint", [f.columns]],
    ["row edge paint", [f.rows]],
    ["alternate-47 screen blank", [f.before]],
    ["alternate-47 screen solid paint", [f.solid]],
    ["alternate-47 screen return", overrides.altReturn ?? [f.altReturn]],
    ["restore grid paint", overrides.restore ?? [f.restore]],
  ]
  const reads = new Map<string, number>()
  let now = 0
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
  try {
    const result = await calibrateCaptureOrigin({
      ctx: {
        rows: 30,
        cols: 120,
        write: () => {},
        queryMode: async () => "unknown",
        queryWithSentinelOutcome: async () => ({ reason: "sentinel", match: null, raw: "", rawBase64: "" }),
        queryOutcome: async () => ({ reason: "timeout", match: null, raw: "", rawBase64: "" }),
      } as unknown as TermProbeSource,
      screenModes: ["alternate-47"],
      // The clock moves one millisecond per capture, so this is also the most captures one stage may take.
      timeoutMs: overrides.timeoutMs ?? 100,
      captureRaw: async (label) => {
        now += 1
        const matched = script.find(([key]) => label.includes(key))
        if (!matched) throw new Error(`Unexpected stage ${label}`)
        const [key, frames] = matched
        const read = reads.get(key) ?? 0
        reads.set(key, read + 1)
        return frames[Math.min(read, frames.length - 1)]!
      },
    })
    return { result, reads }
  } finally {
    clock.mockRestore()
  }
}

test("retained Terminal.app 9544b699: an identical grid after alternate screen calibrates, and the settled chrome is recorded (#40673)", async () => {
  // The replay grades the pixels that run kept: each PNG is the file its name hashes to, and decodes to the
  // pixel digest the run recorded.
  for (const { png, pixels } of Object.values(TERMINAL_APP_9544B699_FRAMES)) {
    const url = new URL(`../../../test-fixtures/artifacts/${png}.png`, import.meta.url)
    expect(sha256(readFileSync(url))).toBe(png)
    expect(sha256(decodeRetainedPng(url).rgba)).toBe(pixels)
  }
  const { result } = await terminalApp9544b699Run()
  expect(result.origin).toEqual({ x: 10, y: 39 })
  expect(result.pixelGeometry).toEqual({ cellWidth: 7, cellHeight: 15, textWidth: 840, textHeight: 450 })
  expect(result.alternateScreens?.["alternate-47"]).toMatchObject({ status: "witnessed", origin: { x: 10, y: 39 } })
  // @cpo/term condition 2: the record says how many outside-grid pixels were accepted, and where.
  expect(result.basis).toContain(
    "alternate-47 return restored the grid identically, 114 px outside the grid settled within x=843..859 y=32..498",
  )
  expect(result.basis).toContain("restore identical apart from the 114 settled px")
})

test("alternate screen return still refuses one changed byte inside the grid, at its leading edge and its far corner (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  for (const [x, y] of [
    [10, 39],
    [849, 488],
    [400, 250],
  ] as const) {
    const painted = withPixelByteChanged(f.altReturn, x, y)
    await expect(terminalApp9544b699Run({ altReturn: [painted], timeoutMs: 8 })).rejects.toThrow(
      /alternate-47: the normal sentinel paint did not return after leaving alternate screen/,
    )
  }
})

test("cleanup after an accepted alternate return still requires the original blank inside the grid (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  for (const [x, y] of [
    [10, 39],
    [849, 488],
  ] as const) {
    await expect(
      terminalApp9544b699Run({ restore: [withPixelByteChanged(f.restore, x, y)], timeoutMs: 8 }),
    ).rejects.toThrow(/Capture calibration restore failed: .*restore grid paint/)
  }
})

test("cleanup after an accepted alternate return refuses new drift outside the grid and a settled pixel that changed again (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  // (5, 5) is title bar that never changed; (859, 498) is one of the 114 settled pixels.
  for (const [x, y] of [
    [5, 5],
    [859, 498],
  ] as const) {
    await expect(
      terminalApp9544b699Run({ restore: [withPixelByteChanged(f.restore, x, y)], timeoutMs: 8 }),
    ).rejects.toThrow(/Capture calibration restore failed: .*restore grid paint/)
  }
})

test("alternate screen return waits for two identical whole frames, so chrome still moving is not accepted (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  const moving = withPixelByteChanged(f.altReturn, 859, 33)
  // A, B, B: both keep the grid, but the pair that confirms must be identical everywhere. Three reads.
  // Cleanup must then show the frame that was accepted, so the final blank carries the same byte.
  const settled = await terminalApp9544b699Run({
    altReturn: [f.altReturn, moving, moving],
    restore: [withPixelByteChanged(f.restore, 859, 33)],
  })
  expect(settled.reads.get("alternate-47 screen return")).toBe(3)
  // Never two alike: the stage times out and the calibration is refused.
  const flicker = Array.from({ length: 16 }, (_, index) => (index % 2 === 0 ? f.altReturn : moving))
  await expect(terminalApp9544b699Run({ altReturn: flicker, timeoutMs: 8 })).rejects.toThrow(
    /alternate-47: the normal sentinel paint did not return after leaving alternate screen/,
  )
})

test("alternate screen return refuses a window that changed size (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  const shorter: CapturedFrame = {
    width: f.altReturn.width,
    height: f.altReturn.height - 1,
    rgba: f.altReturn.rgba.slice(0, f.altReturn.width * (f.altReturn.height - 1) * 4),
  }
  await expect(terminalApp9544b699Run({ altReturn: [shorter] })).rejects.toThrow(/window dimensions changed/)
})

test("an alternate return identical everywhere records no settled pixels and keeps the identical-restore basis (#40673)", async () => {
  const f = terminalApp9544b699Frames()
  const { result } = await terminalApp9544b699Run({ altReturn: [f.solid], restore: [f.before] })
  expect(result.basis).not.toContain("settled")
  expect(result.basis).toContain("current paints and identical restore confirmed")
})
