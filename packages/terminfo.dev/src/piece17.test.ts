/**
 * @failure
 *   1. Piece 17(b): macOS title-bar vibrancy changes outside the calibrated text area (318 px on
 *      iTerm2 run 52911954749) stop `modes.synchronized-output`, or a changed pixel inside the text
 *      area is missed, or post-screenshot restore/convert latency pushes the held loop past iTerm2's
 *      1.0 s flush timeout.
 *   2. Piece 17(c): on a GitHub-hosted Mac, a Swift helper that fails to build only logs a refusal
 *      and lets the run exit 0 with open rows instead of ending at once with the compiler's first
 *      error line (while a kept Mac must remain unchanged).
 * @level l1
 * @consumer finishCapture + modes.synchronized-output (syncOutputRenderedHold) and serve.ts installDarwinInput
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, test } from "vitest"
import { modesProbes } from "@terminfo/probe-defs"
import type { CaptureRequest, TermProbeSource } from "@terminfo/probe-defs"
import { finishCapture } from "./capture-core.ts"
import { DarwinInputHelperBuildError, firstCompilerErrorLine } from "./darwin-input.ts"
import { encodeRgbaPng } from "./png-decode.ts"

const ITERM_WIDTH = 587
const ITERM_HEIGHT = 462
const ITERM_ORIGIN = { x: 5, y: 35 }
const ITERM_GEOM = { cellWidth: 7, cellHeight: 17, textWidth: 560, textHeight: 425 }
const SENTINEL_RGB = [205, 0, 205] as const

function makeFrameRgba(options: {
  readonly paintSentinel?: boolean
  readonly titleBarDiffPixels?: number
  readonly insideGridPixel?: { readonly x: number; readonly y: number }
}): Uint8Array {
  const rgba = new Uint8Array(ITERM_WIDTH * ITERM_HEIGHT * 4)
  // Light background fill across the whole 587x462 window.
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248
    rgba[i + 1] = 248
    rgba[i + 2] = 248
    rgba[i + 3] = 255
  }
  if (options.paintSentinel) {
    // Row 1, col 80 cell inside the calibrated text area (x: 5 + 79*7 = 558..564, y: 35..51 = 7x17 = 119 px).
    for (let y = 35; y < 52; y++) {
      for (let x = 558; x < 565; x++) {
        const idx = (y * ITERM_WIDTH + x) * 4
        rgba[idx] = SENTINEL_RGB[0]
        rgba[idx + 1] = SENTINEL_RGB[1]
        rgba[idx + 2] = SENTINEL_RGB[2]
      }
    }
  }
  if (options.titleBarDiffPixels && options.titleBarDiffPixels > 0) {
    // Exact title-bar rectangle observed on iTerm2 run 52911954749: y=10..21, x=84..574 (318 px total).
    // Place pixels at both ends of the bounding box (84,10) and (574,21) plus the remaining count in y=10..21.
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
      const idx = (y * ITERM_WIDTH + x) * 4
      rgba[idx] = 80
      rgba[idx + 1] = 80
      rgba[idx + 2] = 80
    }
  }
  if (options.insideGridPixel) {
    const { x, y } = options.insideGridPixel
    const idx = (y * ITERM_WIDTH + x) * 4
    rgba[idx] = 10
    rgba[idx + 1] = 20
    rgba[idx + 2] = 30
  }
  return rgba
}

async function runSyncHoldThroughFinishCapture(options: {
  readonly calibrated: boolean
  readonly heldTitleBarDiffPixels?: number
  readonly heldInsideGridPixel?: { readonly x: number; readonly y: number }
  readonly controlImageMs?: number
  readonly controlPostMs?: number
  readonly heldImageMs?: number
  readonly heldPostMs?: number
  readonly holdTimeoutMs?: number
  readonly capturedAtBeforePicture?: boolean
}) {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-piece17b-"))
  try {
    let now = 10_000
    let mode2026 = false
    let painted = false
    let shown = false
    let releaseAt = Number.POSITIVE_INFINITY
    const holdTimeoutMs = options.holdTimeoutMs ?? 1000
    const controlImageMs = options.controlImageMs ?? 366
    const controlPostMs = options.controlPostMs ?? 227
    const heldImageMs = options.heldImageMs ?? 305
    const heldPostMs = options.heldPostMs ?? 186

    const blankRgba = makeFrameRgba({})
    const blankPng = encodeRgbaPng({ width: ITERM_WIDTH, height: ITERM_HEIGHT, rgba: blankRgba })
    const paintedRgba = makeFrameRgba({ paintSentinel: true })
    const paintedPng = encodeRgbaPng({ width: ITERM_WIDTH, height: ITERM_HEIGHT, rgba: paintedRgba })
    const heldRgba = makeFrameRgba({
      titleBarDiffPixels: options.heldTitleBarDiffPixels,
      insideGridPixel: options.heldInsideGridPixel,
    })
    const heldPng = encodeRgbaPng({ width: ITERM_WIDTH, height: ITERM_HEIGHT, rgba: heldRgba })

    const origin = options.calibrated
      ? { origin: ITERM_ORIGIN, basis: "calibrated test origin", pixelGeometry: ITERM_GEOM }
      : { origin: ITERM_ORIGIN, basis: "uncalibrated test origin" }

    let heldShots = 0
    const source = {
      rows: 25,
      cols: 80,
      now: () => now,
      syncOutputRenderedHold: true,
      captureGeometry: {
        geometry: ITERM_GEOM,
        source: "measured by complete raster calibration" as const,
        sentinel: { form: "basic" as const, rgb: SENTINEL_RGB },
      },
      write: (text: string) => {
        if (text.includes("\x1b[?2026h")) mode2026 = true
        if (text.includes("\x1b[45m")) painted = true
        else if (text.includes("\x1b[1;80H")) painted = false
        if (text.includes("\x1b[?2026l")) mode2026 = false
        releaseAt = mode2026 ? now + holdTimeoutMs : now
        if (!mode2026) shown = painted
      },
      queryWithSentinel: async (_sent: string, pattern: RegExp) => pattern.exec("\x1b[?2026;2$y"),
      capture: async (request: CaptureRequest) => {
        const isHeld = request.label.includes("held")
        const isControl = request.label === "synchronized-output control"
        const imageMs = isControl ? controlImageMs : isHeld ? heldImageMs : 150
        const postMs = isControl ? controlPostMs : isHeld ? heldPostMs : 100
        const beforePicture = now
        now += imageMs
        if (now >= releaseAt) shown = painted
        const capturedAt = options.capturedAtBeforePicture ? beforePicture - 5 : now
        now += postMs
        const isHeldFrame = isHeld && !shown
        if (isHeld) heldShots++
        const rgba = shown ? paintedRgba : isHeldFrame ? heldRgba : blankRgba
        const png = shown ? paintedPng : isHeldFrame ? heldPng : blankPng
        const finished = await finishCapture({
          directory: dir,
          onRetained: () => {},
          checkpoint: { featureId: "modes.synchronized-output", ...request },
          source: { bytes: png, format: "png", width: ITERM_WIDTH, height: ITERM_HEIGHT, capturedAt },
          png,
          origin,
          trace: { platform: "darwin" },
          decoded: { width: ITERM_WIDTH, height: ITERM_HEIGHT, rgba },
        })
        return finished.frame
      },
    }
    const probe = modesProbes.find(({ id }) => id === "modes.synchronized-output")!
    const result = await probe.term!(source as unknown as TermProbeSource)
    return { result, heldShots }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("Piece 17(b): modes.synchronized-output text-area comparison and capturedAt latency", () => {
  test("318 title-bar pixels outside calibrated text area (52911954749) do not stop the hold, and stay recorded with their rectangle", async () => {
    const { result, heldShots } = await runSyncHoldThroughFinishCapture({
      calibrated: true,
      heldTitleBarDiffPixels: 318,
      // Exact 52911903998 Pass 1 timing: control image 366ms + restore/convert 227ms = 593ms;
      // held image 305ms + restore/convert 186ms = 491ms; iTerm2 1.0s flush timeout.
      controlImageMs: 366,
      controlPostMs: 227,
      heldImageMs: 305,
      heldPostMs: 186,
      holdTimeoutMs: 1000,
    })
    expect(result.observation?.outcome, result.note).toBe("supported")
    // Option A: held #2 is requested at 491ms > 366ms (capturedAt), so 2 held frames finish safely under 1000ms.
    expect(heldShots).toBe(2)
    const parsed = JSON.parse(result.response!) as {
      controlLatencyMs: number
      controlLatencyBasis: string
      reads: Array<{
        phase: string
        windowComparison?: {
          changedInsideTextArea?: number
          changedOutsideTextArea?: number
          outsideChangedBounds?: { x: number; y: number; width: number; height: number }
          textArea?: { x: number; y: number; width: number; height: number }
        }
      }>
    }
    expect(parsed.controlLatencyBasis).toBe("capturedAt")
    expect(parsed.controlLatencyMs).toBe(366)
    const heldRead = parsed.reads.find((r) => r.phase === "held")
    expect(heldRead?.windowComparison).toMatchObject({
      textArea: { x: 5, y: 35, width: 560, height: 425 },
      changedInsideTextArea: 0,
      changedOutsideTextArea: 318,
      outsideChangedBounds: { x: 84, y: 10, width: 491, height: 12 },
    })
  })

  test("1 changed pixel INSIDE the calibrated text area still stops the hold", async () => {
    const { result } = await runSyncHoldThroughFinishCapture({
      calibrated: true,
      heldInsideGridPixel: { x: 50, y: 100 },
    })
    expect(result.observation).toBeUndefined()
    expect(result.tests?.[0]).toMatchObject({
      status: "probe-todo",
      reason: expect.stringContaining("a held frame differs from the cleared baseline"),
    })
    const parsed = JSON.parse(result.response!) as {
      reads: Array<{ phase: string; windowComparison?: { changedInsideTextArea?: number } }>
    }
    expect(parsed.reads.find((r) => r.phase === "held")?.windowComparison?.changedInsideTextArea).toBe(1)
  })

  test("no calibrated text area falls back to whole-window comparison (as today)", async () => {
    const { result } = await runSyncHoldThroughFinishCapture({
      calibrated: false,
      heldTitleBarDiffPixels: 318,
    })
    expect(result.observation).toBeUndefined()
    expect(result.tests?.[0]).toMatchObject({
      status: "probe-todo",
      reason: expect.stringContaining("a held frame differs from the cleared baseline"),
    })
  })

  test("an adapter that stamps capturedAt before the picture falls back to returnedMs", async () => {
    const { result, heldShots } = await runSyncHoldThroughFinishCapture({
      calibrated: true,
      controlImageMs: 366,
      controlPostMs: 227,
      heldImageMs: 305,
      heldPostMs: 186,
      holdTimeoutMs: 5000,
      capturedAtBeforePicture: true,
    })
    expect(result.observation?.outcome).toBe("supported")
    // With returnedMs (593ms) instead of capturedAt (366ms), 491 <= 593 forces a 3rd held frame.
    expect(heldShots).toBe(3)
    const parsed = JSON.parse(result.response!) as { controlLatencyMs: number; controlLatencyBasis: string }
    expect(parsed.controlLatencyBasis).toBe("returnedMs")
    expect(parsed.controlLatencyMs).toBe(593)
  })
})

describe("Piece 17(c): GitHub-hosted Mac helper build failure ends the run at once; kept Mac unchanged", () => {
  test("firstCompilerErrorLine extracts Swift's first error line past warnings", () => {
    const stderr = [
      "native/darwin-input/main.swift:12:5: warning: unused variable 'foo'",
      "native/darwin-input/main.swift:699:48: error: cannot find 'kAXSheetsAttribute' in scope",
      "        if AXUIElementCopyAttributeValue(window, kAXSheetsAttribute as CFString, &sheetsRaw) == .success,",
    ].join("\n")
    expect(firstCompilerErrorLine(stderr)).toBe(
      "native/darwin-input/main.swift:699:48: error: cannot find 'kAXSheetsAttribute' in scope",
    )
    expect(new DarwinInputHelperBuildError("msg", "err line").firstErrorLine).toBe("err line")
  })

  test.each([
    ["GitHub-hosted Mac", true],
    ["kept Mac", false],
  ] as const)("%s through real serve.ts caller when buildDarwinInputHelper fails", (_label, hosted) => {
    if (process.platform !== "linux") return
    const packageRoot = resolve(import.meta.dirname, "..", "..", "..")
    const dir = mkdtempSync(join(tmpdir(), "terminfo-piece17c-"))
    const scriptPath = join(dir, "driver.ts")
    const outPath = join(dir, "result.json")
    const home = join(dir, "home")
    const captureDir = join(dir, "capture")
    const runId = "c".repeat(32)
    const swiftError = "native/darwin-input/main.swift:699:48: error: cannot find 'kAXSheetsAttribute' in scope"
    const script = `
import assert from "node:assert/strict"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { mock } from "bun:test"

const outPath = process.env.RESULT_PATH!
const home = process.env.HOME!
const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY!
const src = (name: string) => \`\${process.cwd()}/packages/terminfo.dev/src/\${name}\`
mkdirSync(home, { recursive: true })
mkdirSync(captureDir, { recursive: true })

const owned = await import(src("owned-terminal.ts"))
const tty = await import(src("tty.ts"))
const receipt = await import(src("disposable-receipt.ts"))
const unified = await import(src("probes/unified.ts"))
const darwinInput = await import(src("darwin-input.ts"))
const catalog = await import(\`\${process.cwd()}/packages/catalog/src/index.ts\`)
;(globalThis as Record<string, unknown>).__TERMINFO_BUNDLED_SUITE__ = {
  manifest: {
    schemaVersion: 4,
    catalogIds: Object.keys(catalog.loadFeatures(\`\${process.cwd()}/content\`)).sort(),
    probeHash: "a".repeat(12),
    probes: { term: unified.ALL_PROBES.map((p: { id: string }) => p.id).sort() },
  },
  collectorRevision: "b".repeat(40),
}

const linuxClipboard = await import(src("linux-clipboard.ts"))
mock.module(src("linux-clipboard.ts"), () => ({
  ...linuxClipboard,
  createLinuxClipboardAdapter: async () => ({
    profile: "allow",
    assertOwned: async () => {},
    dispose: async () => {},
  }),
}))
mock.module(src("detect.ts"), () => ({
  detectTerminal: () => ({ name: "cmux", version: "0.65.2", os: "macos", osVersion: "15.0" }),
}))
mock.module(src("disposable-receipt.ts"), () => ({
  ...receipt,
  readDisposableReceipt: () => undefined,
}))
const realCreateOwnedTerminal = owned.createOwnedTerminal
mock.module(src("owned-terminal.ts"), () => ({
  ...owned,
  createOwnedTerminal: async (opts: { captureRunId: string; out: NodeJS.WriteStream; expectedLaunchRunId: string }) => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true })
    const realOwner = await realCreateOwnedTerminal({
      captureRunId: opts.captureRunId,
      out: opts.out,
      expectedLaunchRunId: opts.expectedLaunchRunId,
      linux: { receiptPath: "/dev/null", executable: "/usr/bin/env" },
    })
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
    Object.assign(realOwner, { hostedAppId: "cmux", appPid: 4242 })
    return realOwner
  },
}))
mock.module(src("darwin-capture.ts"), () => ({
  createDarwinCapture: async () => ({
    installCensus: {
      window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 587, height: 462 } },
      observations: {},
      ownedWindows: [],
      takenAt: "2026-12-31T05:00:00.000Z",
    },
    capture: async () => { throw new Error("unexpected capture") },
    captureRaw: async () => { throw new Error("unexpected captureRaw") },
  }),
}))
mock.module(src("darwin-input.ts"), () => ({
  ...darwinInput,
  buildDarwinInputHelper: () => {
    throw new darwinInput.DarwinInputHelperBuildError(
      "macOS input helper build failed during compilation for native/darwin-input/main.swift: " + ${JSON.stringify(swiftError)},
      ${JSON.stringify(swiftError)},
    )
  },
}))
const calibration = await import(src("capture-calibration.ts"))
mock.module(src("capture-calibration.ts"), () => ({
  ...calibration,
  calibrateCaptureOrigin: async () => {
    throw Object.assign(new Error("fixture stop calibration"), { name: "CaptureCalibrationRefused" })
  },
}))
mock.module(src("tty.ts"), () => ({
  ...tty,
  withRawMode: async <T>(cb: () => Promise<T>) => cb(),
  drainStdin: async () => {},
  writeTTY: () => {},
  queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
    const raw =
      sequence === "\\x1b[18t"
        ? "\\x1b[8;24;80t"
        : sequence === "\\x1b[>0q"
          ? "\\x1bP>|cmux 0.65.2\\x1b\\\\"
          : "\\x1b[?64;1;2c"
    return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
  },
}))

Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
const { collectProbeRun } = await import(src("serve.ts"))
const collected = await collectProbeRun({ out: process.stdout, ids: ["cursor.hide"] })
assert.ok(Array.isArray(collected.results))
writeFileSync(outPath, JSON.stringify({ kind: "run", results: collected.results.length }))
process.exit(0)
`
    writeFileSync(scriptPath, script)
    try {
      const run = spawnSync(
        "script",
        ["-qefc", `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`, "/dev/null"],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            HOME: home,
            RESULT_PATH: outPath,
            TERMINFO_RUN_ID: runId,
            TERMINFO_PROBE_HASH: "a".repeat(12),
            TERMINFO_SOURCE_REVISION: "b".repeat(40),
            TERMINFO_CAPTURE_DIRECTORY: captureDir,
            TERMINFO_DISPOSABLE_RECEIPT: join(dir, "unused-receipt.json"),
            TERMINFO_TARGET_ID: "cmux",
            TERMINFO_TARGET_VERSION: "0.65.2",
            TERMINFO_MUX_KIND: "",
            GITHUB_ACTIONS: hosted ? "true" : "",
            RUNNER_ENVIRONMENT: hosted ? "github-hosted" : "",
          },
          encoding: "utf8",
          timeout: 20_000,
        },
      )
      if (hosted) {
        expect(run.status).not.toBe(0)
        expect(`${run.stdout}\n${run.stderr}`).toContain(swiftError)
      } else {
        expect(run.status, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0)
        const outcome = JSON.parse(readFileSync(outPath, "utf8")) as { kind: string; results: number }
        expect(outcome.kind).toBe("run")
        expect(outcome.results).toBeGreaterThan(0)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
