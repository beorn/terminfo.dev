/**
 * @failure Piece 35 Step A: modes.synchronized-output on macOS uses one window check before each arm's
 *   series and one after it instead of checking around every picture; if the window moves, loses the front
 *   or changes its window number between the two checks, or if a held picture ends after the app flushed on
 *   its own (or starts at/before control latency), the row MUST stay open (`probe-todo`), never `supported`
 *   or `unsupported`, and a No still requires three matching controls within 100 ms.
 * @level l2
 * @consumer createDarwinCapture + finishCapture + runProbeBatch + modes.synchronized-output (syncOutputRenderedHold)
 * @testonly none
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import type { NamedTextOrigin } from "./capture-core.ts"
import { encodeRgbaPng } from "./png-decode.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { createDarwinCapture } from "./darwin-capture.ts"
import { runProbeBatch } from "./probes/unified.ts"

const WIDTH = 587
const HEIGHT = 462
const ORIGIN = { x: 5, y: 35 }
const GEOM = { cellWidth: 7, cellHeight: 17, textWidth: 560, textHeight: 425 }
const SENTINEL_RGB = [205, 0, 205] as const
const OWN = { id: 791, ownerPid: 41, x: 0, y: 25, width: WIDTH, height: HEIGHT }

function makeRgba(options: { readonly paintSentinel?: boolean; readonly titleBarDiffPixels?: number }): Uint8Array {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248
    rgba[i + 1] = 248
    rgba[i + 2] = 248
    rgba[i + 3] = 255
  }
  if (options.paintSentinel) {
    // Row 1, col 80 inside calibrated text area (x: 5 + 79*7 = 558..564, y: 35..51).
    for (let y = 35; y < 52; y++) {
      for (let x = 558; x < 565; x++) {
        const idx = (y * WIDTH + x) * 4
        rgba[idx] = SENTINEL_RGB[0]
        rgba[idx + 1] = SENTINEL_RGB[1]
        rgba[idx + 2] = SENTINEL_RGB[2]
      }
    }
  }
  if (options.titleBarDiffPixels && options.titleBarDiffPixels > 0) {
    const coords: Array<[number, number]> = [
      [84, 10],
      [574, 21],
    ]
    for (let y = 10; y <= 21 && coords.length < options.titleBarDiffPixels; y++) {
      for (let x = 84; x <= 115 && coords.length < options.titleBarDiffPixels; x++) {
        if ((x === 84 && y === 10) || (x === 574 && y === 21)) continue
        coords.push([x, y])
      }
    }
    for (const [x, y] of coords) {
      const idx = (y * WIDTH + x) * 4
      rgba[idx] = 80
      rgba[idx + 1] = 80
      rgba[idx + 2] = 80
    }
  }
  return rgba
}

const BLANK_RGBA = makeRgba({})
const BLANK_PNG = encodeRgbaPng({ width: WIDTH, height: HEIGHT, rgba: BLANK_RGBA })
const PAINTED_RGBA = makeRgba({ paintSentinel: true })
const PAINTED_PNG = encodeRgbaPng({ width: WIDTH, height: HEIGHT, rgba: PAINTED_RGBA })
const TITLEBAR_DIFF_RGBA = makeRgba({ titleBarDiffPixels: 318 })
const TITLEBAR_DIFF_PNG = encodeRgbaPng({ width: WIDTH, height: HEIGHT, rgba: TITLEBAR_DIFF_RGBA })

interface SimState {
  now: number
  onScreen: typeof OWN
  foreign?: {
    id: number
    ownerPid: number
    x: number
    y: number
    width: number
    height: number
    inFront: boolean
    layer?: number
  }
  mode2026: boolean
  painted: boolean
  shown: boolean
  releaseAt: number
  holdTimeoutMs: number | null
  censusMs: number
  shotMs: (shotNumber: number) => number
  overrideShown?: (shotNumber: number, actualShown: boolean) => boolean
  titleBarDiffOnHeld: boolean
  censusCalls: number
  convertCalls: number
  convertsDuringShots: number
  shotCount: number
  onShot?: (shotNumber: number) => void
}

let sim: SimState

vi.mock("./capture-core.ts", async (original) => ({
  ...(await original<typeof import("./capture-core.ts")>()),
  converterIdentity: async () => "fixture",
  command: async (file: string, args: string[]) => {
    if (file.endsWith("screencapture")) {
      sim.shotCount += 1
      sim.convertsDuringShots += sim.convertCalls
      const duration = sim.shotMs(sim.shotCount)
      sim.now += duration
      if (sim.now >= sim.releaseAt) sim.shown = sim.painted
      const shownForShot = sim.overrideShown ? sim.overrideShown(sim.shotCount, sim.shown) : sim.shown
      const tag = shownForShot ? "PAINTED" : sim.titleBarDiffOnHeld && sim.mode2026 ? "TITLEBAR" : "BLANK"
      writeFileSync(args.at(-1)!, tag)
      sim.onShot?.(sim.shotCount)
      return Buffer.alloc(0)
    }
    sim.censusCalls += 1
    sim.now += sim.censusMs
    const { id, ownerPid, ...bounds } = sim.onScreen
    const row = { id, ownerPid, layer: 0, bounds, alpha: 1, onscreen: true, namePresent: true, name: "run" }
    const foreignRow = sim.foreign && {
      id: sim.foreign.id,
      ownerPid: sim.foreign.ownerPid,
      identityOnly: true,
      layer: sim.foreign.layer ?? 0,
      bounds: { x: sim.foreign.x, y: sim.foreign.y, width: sim.foreign.width, height: sim.foreign.height },
      alpha: 1,
      onscreen: true,
    }
    const rows: unknown[] = []
    if (foreignRow && sim.foreign!.inFront) rows.push(foreignRow)
    rows.push(row)
    if (foreignRow && !sim.foreign!.inFront) rows.push(foreignRow)
    return Buffer.from(JSON.stringify({ rows, innerMs: 1 }))
  },
  convertCapture: async ({ bytes }: { bytes: Buffer }) => {
    sim.convertCalls += 1
    const tag = bytes.toString("utf8")
    if (tag === "PAINTED") return { png: PAINTED_PNG, frame: { width: WIDTH, height: HEIGHT, rgba: PAINTED_RGBA } }
    if (tag === "TITLEBAR") {
      return { png: TITLEBAR_DIFF_PNG, frame: { width: WIDTH, height: HEIGHT, rgba: TITLEBAR_DIFF_RGBA } }
    }
    return { png: BLANK_PNG, frame: { width: WIDTH, height: HEIGHT, rgba: BLANK_RGBA } }
  },
}))

const originalStdoutWrite = process.stdout.write
const originalDisposableReceipt = process.env.TERMINFO_DISPOSABLE_RECEIPT
let directory = ""

function validDisposableReceipt() {
  return {
    schemaVersion: 1,
    kind: "linux-xvfb-container",
    runId: "b".repeat(32),
    collectedAt: "2026-12-31T14:30:00Z",
    runtime: {
      imageId: "sha256:3f263739c9bebf6e015166eb0aa9c62dd37baf47384391d87875158eeae0bc8d",
      imageTarSha256: "22ab7b15460795eb0c774b68f0d8c5f853d87597bacbffdd809e0fcac9130333",
      arch: "amd64",
      nixLockRevision: "f2e16882cd75b5180bf14f77740fcb8643b35c10",
      sourceRevision: "d".repeat(40),
      sourceTreeStatus: "clean",
      rootRevision: "e".repeat(40),
      suiteHash: "f".repeat(12),
    },
    runnerArtifact: {
      frozenRunnerSha256: "d0a6b28177cce4be5dc241fe53adc636cbfba8a60e9362b38e5ccf3c5074d4c6",
      buildReceiptSha256: "63648108c641030f0d0cc0ee7ba92d27cb4627dc1da5ba953f0bd632f4de2044",
    },
    declaredTarget: { kind: "app", id: "vscode", version: "1.99.0", os: "macos" },
    preset: "current",
    clipboardProfile: "default",
  }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "terminfo-piece35a-"))
  const receiptPath = join(directory, "disposable-receipt.json")
  writeFileSync(receiptPath, JSON.stringify(validDisposableReceipt()))
  process.env.TERMINFO_DISPOSABLE_RECEIPT = receiptPath
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
})

afterEach(() => {
  process.stdout.write = originalStdoutWrite
  process.stdin.removeAllListeners("data")
  if (originalDisposableReceipt === undefined) delete process.env.TERMINFO_DISPOSABLE_RECEIPT
  else process.env.TERMINFO_DISPOSABLE_RECEIPT = originalDisposableReceipt
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

async function runSyncOutputSeriesBatch(options: {
  readonly snapshot?: 0 | 2 | 4
  readonly holdTimeoutMs: number | null
  readonly censusMs?: number
  readonly shotMs?: number | ((shotNumber: number) => number)
  readonly overrideShown?: (shotNumber: number, actualShown: boolean) => boolean
  readonly titleBarDiffOnHeld?: boolean
  readonly onShot?: (shotNumber: number) => void
  readonly overrideSeriesOffsets?: (offsetMs: number) => number
}) {
  const snapshot = options.snapshot ?? 2
  sim = {
    now: 100_000,
    onScreen: { ...OWN },
    mode2026: false,
    painted: false,
    shown: false,
    releaseAt: Number.POSITIVE_INFINITY,
    holdTimeoutMs: options.holdTimeoutMs,
    censusMs: options.censusMs ?? 180,
    shotMs: typeof options.shotMs === "function" ? options.shotMs : () => options.shotMs ?? 191,
    overrideShown: options.overrideShown,
    titleBarDiffOnHeld: options.titleBarDiffOnHeld ?? false,
    censusCalls: 0,
    convertCalls: 0,
    convertsDuringShots: 0,
    shotCount: 0,
    onShot: options.onShot,
  }
  vi.spyOn(Date, "now").mockImplementation(() => sim.now)
  vi.spyOn(performance, "now").mockImplementation(() => sim.now)
  vi.spyOn(Bun, "sleep").mockImplementation((async (ms: number | Date) => {
    if (typeof ms === "number" && ms > 0) sim.now += ms
  }) as typeof Bun.sleep)

  const writes: string[] = []
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    writes.push(text)
    if (text.includes("\x1b[?2026$p")) {
      const replyPs = snapshot === 2 && sim.mode2026 ? 1 : snapshot
      process.stdin.emit("data", Buffer.from(`\x1b[?2026;${replyPs}$y\x1b[?62;22c`))
    } else if (text.includes("\x1b[c")) {
      process.stdin.emit("data", Buffer.from("\x1b[?62;22c"))
    }
    if (text.includes("\x1b[?2026h") && sim.holdTimeoutMs !== null) {
      sim.mode2026 = true
      sim.releaseAt = sim.now + sim.holdTimeoutMs
    }
    if (text.includes("\x1b[45m")) {
      sim.painted = true
      if (!sim.mode2026) sim.shown = true
    } else if (text.includes("\x1b[0m \x1b8")) {
      sim.painted = false
      if (!sim.mode2026) sim.shown = false
    }
    if (text.includes("\x1b[?2026l")) {
      sim.mode2026 = false
      sim.releaseAt = sim.now
      sim.shown = sim.painted
    }
    return true
  }) as typeof process.stdout.write

  const darwin = await createDarwinCapture(directory, { appPid: 41, expectedWindowId: 791, onRetained: () => {} })
  // Reset counters after install census so counts measure only the probe's own series/captures.
  sim.censusCalls = 0
  sim.convertCalls = 0
  sim.convertsDuringShots = 0

  const calibratedOrigin: NamedTextOrigin = {
    origin: ORIGIN,
    basis: "calibrated test origin",
    pixelGeometry: GEOM,
  }
  const geometryAtGrant = {
    status: "measured" as const,
    rows: 25,
    cols: 80,
    source: "stty size fixture",
  }
  const batch = await runProbeBatch({
    ids: ["modes.synchronized-output"],
    subject: { kind: "term", id: "vscode", version: "1.99.0", os: "macos" },
    ownedTerminal: {
      geometrySource: geometryAtGrant.source,
      geometryAtGrant,
      summary: "{}",
      readGeometry: async () => geometryAtGrant,
      dispose: async () => {},
    },
    prepareCapture: async ({ source }) => {
      source.captureGeometry = {
        geometry: GEOM,
        source: "measured by complete raster calibration",
        sentinel: { form: "basic", rgb: SENTINEL_RGB },
      }
    },
    capture: (checkpoint) => darwin.capture(checkpoint, calibratedOrigin),
    captureSeries: (requests) =>
      darwin.captureSeries(
        options.overrideSeriesOffsets
          ? requests.map((req) => ({ ...req, offsetMs: options.overrideSeriesOffsets!(req.offsetMs) }))
          : requests,
        calibratedOrigin,
      ),
  })
  const row = batch.results.find((entry) => entry.featureId === "modes.synchronized-output")!
  return { batch, row, writes }
}

describe("Piece 35 Step A: modes.synchronized-output macOS series capture through real caller", () => {
  test("VS Code-shaped hold (180 ms check, 191 ms picture, 1000 ms limit) passes as supported with 2 checks per arm and title-bar vibrancy ignored", async () => {
    const { batch, row, writes } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      censusMs: 180,
      shotMs: 191,
      titleBarDiffOnHeld: true,
    })
    expect(row.status, row.reason).toBe("supported")
    // 2 censuses for control arm + 2 censuses for held arm + 2 censuses for single-shot restore verify = 6 total
    // (instead of 20 censuses if every single shot took 2 checks around it).
    expect(sim.censusCalls).toBe(6)
    expect(sim.shotCount).toBe(10) // 5 control arm + 4 held arm + 1 restored
    expect(sim.convertCalls).toBe(10)
    // Control arm converted after all 5 shots; held arm converted after all 4 shots (shots 1..5 see 0 converts;
    // shots 6..9 see only the 5 converts from the already-finished control arm, never mid-series converts).
    expect(sim.convertsDuringShots).toBe(0 * 5 + 5 * 4 + 9)
    const obs = batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")
    expect(obs?.outcome).toBe("supported")
    expect(obs?.frames?.slice(0, 9).every((frame) => typeof frame.captureStartedAt === "number")).toBe(true)
    const response = JSON.parse(batch.rawReplies["modes.synchronized-output.callbackResponse"]!) as {
      controlLatencyMs: number
      controlLatencyBasis: string
      reads: Array<{ phase: string; requestedMs: number; capturedMs: number }>
    }
    expect(response.controlLatencyBasis).toBe("capturedAt")
    expect(response.controlLatencyMs).toBe(191)
    const heldReads = response.reads.filter((r) => r.phase === "held")
    expect(heldReads).toHaveLength(2)
    // Second held picture started strictly after control latency (196 > 191) and ended at 387 ms (< 1000 ms).
    expect(heldReads[1]!.requestedMs - heldReads[0]!.requestedMs).toBeGreaterThan(response.controlLatencyMs)
    expect(heldReads[1]!.capturedMs - heldReads[0]!.requestedMs).toBeLessThan(1000)
    expect(writes.some((w) => w.includes("\x1b[?2026l\x1b[?25h"))).toBe(true)
    expect(writes.at(-1)).toBe("\x1b[?2026$p\x1b[c")
  })

  test("window moves between pre-check and post-check -> open (probe-todo), whole series discarded", async () => {
    const { batch, row, writes } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      onShot: (shot) => {
        // Shot 7 is held #2 inside the held arm series (control arm = shots 1..5, held arm = shots 6..9).
        if (shot === 7) sim.onScreen = { ...OWN, x: OWN.x + 12 }
      },
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("identity or bounds changed during capture")
    expect(batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")).toBeUndefined()
    // Only the 5 control arm frames converted; 0 frames converted from the failed held series.
    expect(sim.convertCalls).toBe(5)
    expect(writes.some((w) => w.includes("\x1b[?2026l\x1b[?25h"))).toBe(true)
  })

  test("window loses the front (overlapping foreign window) between pre-check and post-check -> open (probe-todo)", async () => {
    const { batch, row } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      onShot: (shot) => {
        if (shot === 7) {
          sim.foreign = { id: 901, ownerPid: 99, x: 50, y: 50, width: 200, height: 200, inFront: true }
        }
      },
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("foreign window 901")
    expect(row.reason).toContain("overlaps owned window 791 in front during restore confirmation")
    expect(batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")).toBeUndefined()
    expect(sim.convertCalls).toBe(5)
  })

  test("window changes its window number between pre-check and post-check -> open (probe-todo)", async () => {
    const { batch, row } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      onShot: (shot) => {
        if (shot === 7) sim.onScreen = { ...OWN, id: 792 }
      },
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("names no window with that id for app PID 41")
    expect(batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")).toBeUndefined()
    expect(sim.convertCalls).toBe(5)
  })

  test("held #2 ends after the app let go by itself (300 ms limit vs 387 ms end) -> open (probe-todo)", async () => {
    const { batch, row } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 300,
      shotMs: 191,
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("second held picture ended")
    expect(row.reason).toContain("already showed the paint")
    expect(batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")).toBeUndefined()
  })

  test("held #1 ends after the app let go by itself (150 ms limit vs 191 ms end, > 100 ms) -> open (probe-todo)", async () => {
    const { batch, row } = await runSyncOutputSeriesBatch({
      snapshot: 0,
      holdTimeoutMs: 150,
      shotMs: 191,
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("Three matching controls within 100 ms")
    expect(batch.observations.find((entry) => entry.featureId === "modes.synchronized-output")).toBeUndefined()
  })

  test("missing hold becomes unsupported ONLY with three matching controls within 100 ms; 101 ms on trial 3 stays open", async () => {
    const fastNo = await runSyncOutputSeriesBatch({
      snapshot: 0,
      holdTimeoutMs: null,
      censusMs: 20,
      shotMs: 40,
    })
    expect(fastNo.row.status, fastNo.row.reason).toBe("unsupported")
    expect(fastNo.row.reason).toContain("40, 40, 40 ms in three trials")

    // Trial 3's held #1 is shot #24 (each trial = 5 control + 4 held = 9 shots; trial 3 held #1 = 9*2 + 6 = 24).
    const lateThird = await runSyncOutputSeriesBatch({
      snapshot: 0,
      holdTimeoutMs: null,
      censusMs: 20,
      shotMs: (shot) => (shot === 24 ? 101 : 40),
    })
    expect(lateThird.row.status).toBe("probe-todo")
    expect(lateThird.row.reason).toContain("Three matching controls within 100 ms")
  })

  test("35b control: text only in second picture -> still supported with latency to second picture end; in neither -> open", async () => {
    // Shot 2 (control #1) is blank; shot 3 (control #2) shows the sentinel -> latency = 191 + 191 = 382 ms.
    const secondOk = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 2 ? false : actual),
    })
    expect(secondOk.row.status, secondOk.row.reason).toBe("supported")
    const parsed = JSON.parse(secondOk.batch.rawReplies["modes.synchronized-output.callbackResponse"]!) as {
      controlLatencyMs: number
      reads: Array<{ phase: string; requestedMs: number; capturedMs: number }>
    }
    expect(parsed.controlLatencyMs).toBe(382)
    const heldReads = parsed.reads.filter((r) => r.phase === "held")
    expect(heldReads[1]!.requestedMs - heldReads[0]!.requestedMs).toBeGreaterThan(382)

    // Neither shot 2 nor shot 3 shows the sentinel -> open.
    const neither = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 2 || shot === 3 ? false : actual),
    })
    expect(neither.row.status).toBe("probe-todo")
    expect(neither.row.reason).toContain("neither control frame showed the sentinel")
  })

  test("35b control cleared: cleared only in second picture -> still supported (held compares against cleared #2); in neither -> open", async () => {
    // Shot 4 (cleared #1) still shows paint; shot 5 (cleared #2) is blank -> held compares against cleared #2.
    const secondOk = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 4 ? true : actual),
    })
    expect(secondOk.row.status, secondOk.row.reason).toBe("supported")
    const parsed = JSON.parse(secondOk.batch.rawReplies["modes.synchronized-output.callbackResponse"]!) as {
      reads: Array<{ phase: string; ref: string; windowComparison?: { against: string } }>
    }
    const clearedReads = parsed.reads.filter((r) => r.phase === "control cleared")
    const heldReads = parsed.reads.filter((r) => r.phase === "held")
    expect(heldReads[0]!.windowComparison?.against).toBe(clearedReads[1]!.ref)
    expect(heldReads[1]!.windowComparison?.against).toBe(clearedReads[1]!.ref)

    // Neither shot 4 nor shot 5 clears -> open.
    const neither = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 4 || shot === 5 ? true : actual),
    })
    expect(neither.row.status).toBe("probe-todo")
    expect(neither.row.reason).toContain("neither control cleared frame cleared the sentinel")
  })

  test("35b released: text only in second picture -> still supported; in neither -> open", async () => {
    // Shot 8 (released #1) is blank; shot 9 (released #2) shows the sentinel -> still supported.
    const secondOk = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 8 ? false : actual),
    })
    expect(secondOk.row.status, secondOk.row.reason).toBe("supported")

    // Neither shot 8 nor shot 9 shows the sentinel -> open.
    const neither = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 8 || shot === 9 ? false : actual),
    })
    expect(neither.row.status).toBe("probe-todo")
    expect(neither.row.reason).toContain("neither released frame showed the sentinel")
  })

  test("35b slow control (text only in picture 2 -> 382 ms) makes second held picture start too early -> open (probe-todo)", async () => {
    // Control #1 (shot 2) blank, control #2 (shot 3) painted -> latency = 382 ms.
    // With held #2 starting immediately after held #1 (191 ms <= 382 ms), the row stays open.
    const { row } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: 191,
      overrideShown: (shot, actual) => (shot === 2 ? false : actual),
      overrideSeriesOffsets: () => 0,
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("not strictly after the 382 ms control latency")
  })

  test("second held picture starting at or before control latency stays open (probe-todo)", async () => {
    // Control takes 200 ms, held #1 takes 190 ms, and offsetMs is forced to 0 so held #2 starts at 190 ms <= 200 ms.
    const { row } = await runSyncOutputSeriesBatch({
      snapshot: 2,
      holdTimeoutMs: 1000,
      shotMs: (shot) => (shot === 2 ? 200 : 190),
      overrideSeriesOffsets: () => 0,
    })
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toContain("not strictly after the 200 ms control latency")
  })

  test("nothing else uses captureSeries: unified.ts withholds it from other probes and serve.ts refuses other featureIds", async () => {
    const serveSource = readFileSync(join(import.meta.dirname, "serve.ts"), "utf8")
    expect(serveSource).toContain(
      'checkpoint.featureId !== "sgr.blink" && checkpoint.featureId !== "modes.synchronized-output"',
    )
    // Verify a third probe (modes.decsclm) does NOT receive captureSeries through runProbeBatch.
    const decsclm = ALL_PROBES.find((p) => p.id === "modes.decsclm")!
    const origTerm = decsclm.term
    let sawCaptureSeries: unknown = "unset"
    try {
      decsclm.term = async (ctx) => {
        sawCaptureSeries = ctx.captureSeries
        return { pass: false, tests: [{ id: "criterion", status: "probe-todo", reason: "inspect" }] }
      }
      const geometryAtGrant = {
        status: "measured" as const,
        rows: 25,
        cols: 80,
        source: "stty size fixture",
      }
      await runProbeBatch({
        ids: ["modes.decsclm"],
        subject: { kind: "term", id: "vscode", version: "1.99.0", os: "macos" },
        ownedTerminal: {
          geometrySource: geometryAtGrant.source,
          geometryAtGrant,
          summary: "{}",
          readGeometry: async () => geometryAtGrant,
          dispose: async () => {},
        },
        capture: async () => {
          throw new Error("not called")
        },
        captureSeries: async () => {
          throw new Error("must not be called")
        },
      })
      expect(sawCaptureSeries).toBeUndefined()
    } finally {
      decsclm.term = origTerm
    }
  })
})
