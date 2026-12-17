/**
 * @failure A silent OSC 5 query is decided by the reply gate alone: a program that paints the index-0
 *   bold colour without answering reads Unsupported (or To do) though the screen shows it, and a set
 *   that repaints all text or a broken made-up control would be credited as the bold colour.
 * @level l1
 * @consumer The OSC 5 app arm on photographed runs: the bold-colour set is read from the screen.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type {
  CaptureCells,
  CaptureRequest,
  ObservationFrame,
  ProbeCallbackResult,
  TermProbeSource,
  TerminalQueryOutcome,
} from "./types.ts"

const GEOMETRY = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
const RECT = { x: 16, y: 32, width: 8, height: 16 }
const SAMPLE = "3,3,3,3"
const WITNESS = "1,1,1,1"

/** The measured grid, refused exactly as the collector refuses it when the declaration is missing. */
function geometry(): { rows: number; cols: number } {
  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc5-special-color")
  if (probe?.termNeedsGeometry !== true) {
    const error = new Error(
      "App callback extensions.osc5-special-color accessed undeclared or unavailable terminal geometry",
    )
    error.name = "UndeclaredTerminalGeometry"
    throw error
  }
  return { rows: 24, cols: 80 }
}

interface Paint {
  readonly bold: boolean
  readonly seen: "none" | "made-up" | "set" | "reset"
  readonly text: string
}

function lastPaint(writes: readonly string[]): Paint {
  const paint = writes.filter((entry) => entry.includes("\x1b[2J\x1b[3;3H")).at(-1) ?? ""
  const seen = paint.includes("\x1b]9999;")
    ? "made-up"
    : paint.includes("\x1b]5;0;rgb:12/34/56")
      ? "set"
      : paint.includes("\x1b]105;0")
        ? "reset"
        : "none"
  return { bold: paint.includes("\x1b[1mX"), seen, text: paint }
}

function fakeTerminal(options: {
  /** Whether the capture can tell bold text from plain at all. */
  boldVisible?: boolean
  /** What the index-0 set paints: bold text, all text, or nothing. */
  setPaints?: "bold" | "all" | "nothing"
  madeUpPaints?: boolean
  resetRestores?: boolean
  capture?: boolean
}): { ctx: TermProbeSource; writes: string[] } {
  const boldVisible = options.boldVisible ?? true
  const setPaints = options.setPaints ?? "bold"
  const madeUpPaints = options.madeUpPaints ?? false
  const resetRestores = options.resetRestores ?? true
  const writes: string[] = []
  let refs = 0
  let colourSet = false
  /** The cells the fixture shows: the witness from its last glyph, the sample from its newest paint. */
  const screenDigest = (cell: string): string => {
    if (cell === WITNESS) {
      const all = writes.join("")
      const at = all.lastIndexOf("\x1b[1;1H")
      return `witness|${at < 0 ? "" : all.slice(at + 6, at + 7)}`
    }
    const paint = lastPaint(writes)
    if (paint.text.length === 0) return "empty"
    if (paint.seen === "made-up" && madeUpPaints) return "bold|made-up"
    if (!paint.bold) return colourSet && setPaints === "all" ? "plain|set" : "plain|none"
    if (!boldVisible) return "plain|none"
    return colourSet && setPaints !== "nothing" ? "bold|set" : "bold|none"
  }
  const ctx: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    // The collector's own source refuses a cell read unless the definition declares terminal geometry,
    // so the fake refuses it too: a capture test is red without the declaration.
    get rows() {
      return geometry().rows
    },
    get cols() {
      return geometry().cols
    },
    write(sequence) {
      writes.push(sequence)
      if (sequence.includes("\x1b]5;0;rgb:12/34/56")) colourSet = true
      if (sequence.includes("\x1b]105;0") && resetRestores) colourSet = false
    },
    queryCursorPosition: async () => ({ row: 2, col: 1 }),
    query: async () => null,
    queryWithSentinel: async () => null,
    queryMode: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
    queryWithSentinelOutcome: async (): Promise<TerminalQueryOutcome> => ({
      match: null,
      reason: "sentinel",
      raw: "\x1b[?62;4c",
      rawBase64: "",
      sentinel: { atMs: 12, graceMs: 240 },
    }),
    captureGeometry: { geometry: GEOMETRY, source: "measured by complete raster calibration" },
  }
  if (options.capture !== false) {
    ctx.captureKind = "pixels"
    ctx.capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
      refs += 1
      const cells = request.cells as CaptureCells
      const cell = `${cells.top},${cells.left},${cells.bottom},${cells.right}`
      const digest = `${cell}|${screenDigest(cell)}`
      return {
        kind: "pixels",
        role: request.role,
        label: request.label,
        ref: `sha256:${String(refs).padStart(2, "0").repeat(32)}`,
        capturedAt: refs,
        regionRectangle: RECT,
        regionDigest: digest,
        pixelsDigest: `frame|${digest}`,
      }
    }
  }
  return { ctx, writes }
}

function probeOsc5(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc5-special-color")!
  return definition.term!(ctx)
}

async function statusOf(options: Parameters<typeof fakeTerminal>[0]): Promise<ProbeCallbackResult> {
  return probeOsc5(fakeTerminal(options).ctx)
}

test("a set that paints bold text decides Supported from the screen", async () => {
  const result = await statusOf({})
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
  expect(result.note).toContain("repainted the bold sample")
})

test("a set that paints nothing keeps the row Unsupported with the screen as evidence", async () => {
  const result = await statusOf({ setPaints: "nothing" })
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("left the bold sample at its default frame")
})

test("a set that repaints plain text too says what it saw", async () => {
  const result = await statusOf({ setPaints: "all" })
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("changed the color of normal text too, not only of bold text")
})

test("a made-up OSC that changes the sample is Test broken, never a negative", async () => {
  const result = await statusOf({ madeUpPaints: true })
  expect(result.tests?.[0]?.status).toBe("probe-invalid")
  expect(result.note).toContain("Test broken")
})

test("a capture that cannot see bold text keeps the row To do", async () => {
  const result = await statusOf({ boldVisible: false })
  expect(result.tests?.[0]?.status).toBe("probe-todo")
  expect(result.note).toContain("draws bold and plain text identically")
})

test("an OSC 105;0 that does not restore names the leftover colour", async () => {
  const result = await statusOf({ resetRestores: false })
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
  expect(result.note).toContain("OSC 105;0 did not return the bold sample")
})

test("without a pixel capture a silent query keeps its measured gap", async () => {
  const result = await statusOf({ capture: false })
  expect(result.notTested?.reason).toBe("no-semantic-observable")
  expect(result.note).toContain("OSC 5 query was silent")
})
