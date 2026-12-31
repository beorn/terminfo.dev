/**
 * @failure Through the real Linux capture adapter (`createLinuxCapture`), `finishCapture`, and `runProbeBatch`,
 *   `modes.synchronized-output` for tmux 3.8a, Zellij 0.46.1, and Herdr 0.9.5 either fails to use Linux
 *   timed series capture (one pre-check, rapid xwd shots with zero inline conversion, one post-check) under
 *   Piece 35's unchanged rules, OR fails to grade DECRPM Ps=4 as No, OR grades Ps=1/Ps=2 alone without proof,
 *   OR grades Supported/Unsupported when the window moves/changes/gets covered during the series or when a
 *   held frame flushes late or a not-held control exceeds 100 ms (#34529 Piece 43 Step 2).
 * @level l2
 * @consumer `createLinuxCapture` + `finishCapture` + `runProbeBatch` + `modes.synchronized-output`
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { NamedTextOrigin } from "./capture-core.ts"
import { createLinuxCapture } from "./linux-capture.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { encodeRgbaPng } from "./png-decode.ts"
import { runProbeBatch } from "./probes/unified.ts"
import * as disposableReceipt from "./disposable-receipt.ts"

const ROOT = "706"
const OWN = "4194314"
const HELPER = "6291457"
const FOREIGN = "8388609"
const HELPER_PID = "51"
const WIDTH = 800
const HEIGHT = 480
const ORIGIN: NamedTextOrigin = {
  origin: { x: 0, y: 0 },
  source: "measured by complete raster calibration",
  pixelGeometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 },
}
const SENTINEL_RGB = [205, 0, 205] as const

function makeRgba(paintSentinel: boolean): Uint8Array {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 24
    rgba[i + 1] = 24
    rgba[i + 2] = 24
    rgba[i + 3] = 255
  }
  if (paintSentinel) {
    // Row 1, col 80: x 790..799, y 0..19
    for (let y = 0; y < 20; y++) {
      for (let x = 790; x < 800; x++) {
        const idx = (y * WIDTH + x) * 4
        rgba[idx] = SENTINEL_RGB[0]
        rgba[idx + 1] = SENTINEL_RGB[1]
        rgba[idx + 2] = SENTINEL_RGB[2]
      }
    }
  }
  return rgba
}

const BLANK_RGBA = makeRgba(false)
const BLANK_PNG = encodeRgbaPng({ width: WIDTH, height: HEIGHT, rgba: BLANK_RGBA })
const PAINTED_RGBA = makeRgba(true)
const PAINTED_PNG = encodeRgbaPng({ width: WIDTH, height: HEIGHT, rgba: PAINTED_RGBA })

interface LinuxSim {
  now: number
  owner: Record<string, string>
  visible: string[]
  place: Record<string, [x: number, y: number, width: number, height: number]>
  mode2026: boolean
  painted: boolean
  shown: boolean
  releaseAt: number
  holdDurationMs: number | null
  shotMs: number
  shotCount: number
  convertCalls: number
  convertCountByShot: number[]
  onShot?: (shotNumber: number) => void
}

let sim: LinuxSim
let directory = ""
const originalWrite = process.stdout.write

vi.mock("./capture-core.ts", async (original) => ({
  ...(await original<typeof import("./capture-core.ts")>()),
  converterIdentity: async () => "fixture",
  command: async (file: string, args: string[]) => {
    if (file === "xdpyinfo") {
      return Buffer.from("  dimensions:    1280x800 pixels (338x211 millimeters)\n  root window id:    0x2c2\n")
    }
    if (file === "xwd") {
      sim.shotCount += 1
      sim.convertCountByShot.push(sim.convertCalls)
      sim.now += sim.shotMs
      if (sim.now >= sim.releaseAt) sim.shown = sim.painted
      const tag = sim.shown ? "PAINTED" : "BLANK"
      sim.onShot?.(sim.shotCount)
      return Buffer.from(tag)
    }
    const last = args.at(-1)!
    if (args[0] === "search") {
      const pid = args[args.indexOf("--pid") + 1]
      const list = args.includes("--pid") ? sim.visible.filter((id) => sim.owner[id] === pid) : [ROOT, ...sim.visible]
      return Buffer.from(`${list.join("\n")}\n`)
    }
    if (args[0] === "getwindowpid") return Buffer.from(`${sim.owner[last]}\n`)
    if (args[0] === "getwindowgeometry") {
      const [x, y, width, height] = sim.place[last]!
      return Buffer.from(`WINDOW=${last}\nX=${x}\nY=${y}\nWIDTH=${width}\nHEIGHT=${height}\nSCREEN=0\n`)
    }
    throw new Error(`unexpected command ${file} ${args.join(" ")}`)
  },
  convertCapture: async ({ bytes }: { bytes: Buffer }) => {
    sim.convertCalls += 1
    const isPainted = bytes.toString("utf8") === "PAINTED"
    return {
      png: isPainted ? PAINTED_PNG : BLANK_PNG,
      frame: { width: WIDTH, height: HEIGHT, rgba: isPainted ? PAINTED_RGBA : BLANK_RGBA },
    }
  },
}))

const exePath = realpathSync("/proc/self/exe")
const executable = { path: exePath, sha256: createHash("sha256").update(readFileSync(exePath)).digest("hex") }

beforeEach(() => {
  vi.stubEnv("DISPLAY", ":77")
  vi.stubEnv("TERMINFO_FOCUS_HELPER_WINDOW", HELPER)
  vi.stubEnv("TERMINFO_FOCUS_HELPER_PID", HELPER_PID)
  vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/test/disposable-receipt.json")
  directory = mkdtempSync(join(tmpdir(), "terminfo-mux-sync-"))
  sim = {
    now: 50_000,
    owner: { [OWN]: String(process.pid), [HELPER]: HELPER_PID, [FOREIGN]: "77" },
    visible: [OWN, HELPER],
    place: { [OWN]: [0, 0, WIDTH, HEIGHT], [HELPER]: [900, 0, 200, 100], [FOREIGN]: [0, 0, WIDTH, HEIGHT] },
    mode2026: false,
    painted: false,
    shown: false,
    releaseAt: Infinity,
    holdDurationMs: Infinity,
    shotMs: 20,
    shotCount: 0,
    convertCalls: 0,
    convertCountByShot: [],
  }
  vi.spyOn(Date, "now").mockImplementation(() => sim.now)
  vi.spyOn(performance, "now").mockImplementation(() => sim.now)
  const realSetTimeout = globalThis.setTimeout
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (typeof ms === "number" && ms > 0 && ms <= 100) {
      sim.now += ms
      queueMicrotask(() => fn(...args))
      return 0 as unknown as ReturnType<typeof setTimeout>
    }
    return realSetTimeout(fn, ms, ...args)
  }) as typeof setTimeout)
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
})

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

interface MuxSyncScenario {
  readonly mux: "tmux" | "zellij" | "herdr"
  readonly version: string
  readonly decrpmPs: 0 | 1 | 2 | 4 | null
  readonly holdDurationMs?: number | null
  readonly shotMs?: number
  readonly onShot?: (shotNumber: number) => void
  readonly keyArrives?: boolean
}

async function runMuxSync(scenario: MuxSyncScenario) {
  sim.holdDurationMs = scenario.holdDurationMs === undefined ? Infinity : scenario.holdDurationMs
  sim.shotMs = scenario.shotMs ?? 20
  sim.onShot = scenario.onShot

  vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue({
    kind: "linux-xvfb-container",
    runId: "mux-sync-run",
    declaredTarget: { kind: "mux", id: scenario.mux, os: "linux" },
  } as never)

  const linuxCapture = await createLinuxCapture(directory, executable, () => {})

  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      return true
    }
    if (text.includes("\x1b[5n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
      return true
    }
    if (text.includes("\x1b[?2026$p")) {
      const reply = scenario.decrpmPs === null ? "\x1b[?62;22c" : `\x1b[?2026;${scenario.decrpmPs}$y\x1b[?62;22c`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
      return true
    }
    if (text.includes("\x1b[?2026h")) {
      sim.mode2026 = true
      sim.releaseAt = sim.holdDurationMs === null ? sim.now : sim.now + sim.holdDurationMs
    }
    if (text.includes("\x1b[45m")) {
      sim.painted = true
      if (!sim.mode2026 || sim.now >= sim.releaseAt) sim.shown = true
    } else if (text.includes("\x1b[1;80H")) {
      sim.painted = false
      if (!sim.mode2026 || sim.now >= sim.releaseAt) sim.shown = false
    }
    if (text.includes("\x1b[?2026l")) {
      sim.mode2026 = false
      sim.releaseAt = sim.now
      sim.shown = sim.painted
    }
    return true
  }) as typeof process.stdout.write

  const measured = {
    status: "measured" as const,
    at: "2026-12-31T08:40:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }

  return runProbeBatch({
    ids: ["modes.synchronized-output"],
    subject: { kind: "mux", id: scenario.mux, version: scenario.version, os: "linux", outerTerminal: "kitty" },
    capture: (checkpoint) => linuxCapture.capture(checkpoint, ORIGIN),
    captureSeries: (requests) => linuxCapture.captureSeries(requests, ORIGIN),
    prepareCapture: async ({ source }) => {
      source.captureGeometry = {
        geometry: ORIGIN.pixelGeometry,
        source: ORIGIN.source,
        sentinel: { form: "basic", rgb: [205, 0, 205] },
      }
      source.now = () => sim.now
    },
    input: {
      injectKey: async (key: string) => {
        if (scenario.keyArrives !== false) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(key)))
        }
      },
    } as never,
    ownedTerminal: {
      geometrySource: measured.source,
      geometryAtGrant: measured,
      summary: "{}",
      readGeometry: async () => measured,
      dispose: async () => {},
    },
  })
}

describe("Piece 43 Step 2: modes.synchronized-output for tmux 3.8a, Zellij 0.46.1, Herdr 0.9.5 (Linux series)", () => {
  test.each([
    ["tmux", "3.8a", 2],
    ["zellij", "0.46.1", 0],
    ["herdr", "0.9.5", 2],
  ] as const)(
    "%s %s (DECRPM Ps=%i): through createLinuxCapture.captureSeries + runProbeBatch grades Supported when held and converts only after shots",
    async (mux, version, decrpmPs) => {
      const batch = await runMuxSync({ mux, version, decrpmPs, holdDurationMs: Infinity, shotMs: 20 })
      const res = batch.results.find((e) => e.featureId === "modes.synchronized-output")
      expect(res?.status, String(res?.reason)).toBe("supported")
      expect(sim.shotCount).toBeGreaterThanOrEqual(9)
      expect(sim.convertCalls).toBeGreaterThanOrEqual(9)
      // Zero conversions while controlArm's 5 shots run; constant 5 while heldArm's 4 shots run.
      expect(sim.convertCountByShot.slice(0, 5)).toEqual([0, 0, 0, 0, 0])
      expect(sim.convertCountByShot.slice(5, 9)).toEqual([5, 5, 5, 5])
    },
  )

  test("DECRPM Ps=4 (permanently off) is enough for Unsupported; Ps=1 alone stays Open", async () => {
    const off = await runMuxSync({ mux: "zellij", version: "0.46.1", decrpmPs: 4 })
    expect(off.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe("unsupported")
    expect(sim.shotCount).toBe(0)

    const setAlone = await runMuxSync({ mux: "tmux", version: "3.8a", decrpmPs: 1 })
    expect(setAlone.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe("probe-todo")
    expect(sim.shotCount).toBe(0)
  })

  test("not-held output grades Unsupported ONLY with three matching controls within 100 ms; 101 ms stays Open", async () => {
    const fastZellij = await runMuxSync({
      mux: "zellij",
      version: "0.46.1",
      decrpmPs: 0,
      holdDurationMs: null,
      shotMs: 25,
    })
    expect(fastZellij.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe("unsupported")

    const fastClaimedHerdr = await runMuxSync({
      mux: "herdr",
      version: "0.9.5",
      decrpmPs: 2,
      holdDurationMs: null,
      shotMs: 25,
      keyArrives: true,
    })
    expect(fastClaimedHerdr.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe(
      "unsupported",
    )

    const slowMux = await runMuxSync({ mux: "tmux", version: "3.8a", decrpmPs: 2, holdDurationMs: null, shotMs: 105 })
    const slowRes = slowMux.results.find((e) => e.featureId === "modes.synchronized-output")
    expect(slowRes?.status).toBe("probe-todo")
    expect(slowRes?.reason).toContain("Three matching controls within 100 ms")
  })

  test("safeguards: window move, foreign window, owner change, focus-helper overlap during series, or late auto-flush all stay Open", async () => {
    const seriesTamperCases: Array<[string, () => void, string]> = [
      ["window moves during series", () => (sim.place[OWN] = [8, 0, WIDTH, HEIGHT]), "geometry changed"],
      [
        "foreign window appears during series",
        () => (sim.visible = [OWN, HELPER, FOREIGN]),
        "only its owned visible top-level",
      ],
      ["window owner changes during series", () => (sim.owner[OWN] = "77"), "no longer belongs to Kitty"],
      [
        "focus helper overlaps window during series",
        () => (sim.place[HELPER] = [700, 0, 200, 100]),
        "intersects the owned",
      ],
    ]
    for (const [label, tamper, expectedReason] of seriesTamperCases) {
      sim.owner = { [OWN]: String(process.pid), [HELPER]: HELPER_PID, [FOREIGN]: "77" }
      sim.visible = [OWN, HELPER]
      sim.place = { [OWN]: [0, 0, WIDTH, HEIGHT], [HELPER]: [900, 0, 200, 100], [FOREIGN]: [0, 0, WIDTH, HEIGHT] }
      sim.shotCount = 0
      sim.convertCalls = 0
      sim.convertCountByShot = []
      const batch = await runMuxSync({
        mux: "tmux",
        version: "3.8a",
        decrpmPs: 2,
        holdDurationMs: Infinity,
        shotMs: 20,
        onShot: (shot) => {
          if (shot === 2) tamper()
        },
      })
      const res = batch.results.find((e) => e.featureId === "modes.synchronized-output")
      expect(res?.status, label).toBe("probe-todo")
      expect(res?.reason, label).toContain(expectedReason)
      expect(sim.convertCalls, `${label}: no post-series convert on tampered series`).toBe(0)
    }

    // Second held frame ends after auto-flush (holdDurationMs = 30, shotMs = 20 -> held1 at +20ms blank, held2 at +45ms painted)
    sim.owner = { [OWN]: String(process.pid), [HELPER]: HELPER_PID, [FOREIGN]: "77" }
    sim.visible = [OWN, HELPER]
    sim.place = { [OWN]: [0, 0, WIDTH, HEIGHT], [HELPER]: [900, 0, 200, 100], [FOREIGN]: [0, 0, WIDTH, HEIGHT] }
    sim.shotCount = 0
    sim.convertCalls = 0
    const flushed = await runMuxSync({ mux: "herdr", version: "0.9.5", decrpmPs: 2, holdDurationMs: 30, shotMs: 20 })
    const flushedRes = flushed.results.find((e) => e.featureId === "modes.synchronized-output")
    expect(flushedRes?.status).toBe("probe-todo")
    expect(flushedRes?.reason).toContain("already showed the paint")
  })
})
