/**
 * Tests for hosted macOS `NSCursor.currentSystem` probe for `extensions.osc22-pointer` (#34529 Piece 46 Step 4).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc22PointerResult`) and
 * `createDarwinPointerShapeDriver`, and sends BOTH the finished Yes AND the finished No through
 * `parseObservation` and `validateCurrentAssertions` in `packages/run-parser`.
 *
 * Verifies:
 * - Refuses everywhere except a disposable GitHub-hosted macOS runner (`darwin` + `GITHUB_ACTIONS=true` + `RUNNER_ENVIRONMENT=github-hosted`);
 * - Moving only inside our own window (NEVER leaves `[0, width) x [0, height)`, NEVER clicks or presses keys);
 * - Live-reader control uses title bar, or our own window's right edge when baseline is `arrow` (or title bar equals baseline);
 * - Zero app-name allowlist: works across Terminal.app, iTerm2, Warp, cmux, Cursor, etc.;
 * - Handles silent-DECRQM terminals (Terminal.app, Warp) while still refusing any `"set"` mouse mode;
 * - Every step's reading is stored in `response` and `assertion.observed` under `assertionType: "buffer_state"` (no PNGs/frames);
 * - Every unreadable/unknown read or safeguard failure stays Open (`probe-todo`), never Yes or No.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { MacOsc22PointerReading, ProbeAssertion } from "@terminfo/probe-defs"
import { gradeMacOsc22Pointer } from "../../probe-defs/src/mac-osc22-pointer.ts"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { createDarwinPointerShapeDriver } from "./darwin-input.ts"
import * as disposableReceipt from "./disposable-receipt.ts"
import type { DisposableReceipt } from "./disposable-receipt.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const DIGEST_IBEAM = `sha256:${"1".repeat(64)}`
const DIGEST_ARROW = `sha256:${"2".repeat(64)}`
const DIGEST_RESIZE = `sha256:${"3".repeat(64)}`
const DIGEST_CROSSHAIR = `sha256:${"4".repeat(64)}`
const DIGEST_POINTER = `sha256:${"5".repeat(64)}`
const DIGEST_UNKNOWN_DRIFT = `sha256:${"6".repeat(64)}`

const HOSTED_DARWIN_ENV: NodeJS.ProcessEnv = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
}

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

const DISPOSABLE_RECEIPT = {
  kind: "github-hosted-runner",
  runId: "fixture-mac-pointer",
  collectedAt: "2026-12-31T17:40:00Z",
  sha256: `sha256:${"a".repeat(64)}`,
} satisfies DisposableReceipt

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

interface PointerSimOpts {
  readonly appId?: string
  readonly appVersion?: string
  readonly frame?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly decrqmMode?: "reset" | "silent" | "mouse-1000-set"
  readonly baselineKind?: "iBeam" | "arrow"
  readonly titleBarMatchesBaseline?: boolean
  readonly supportsCrosshair?: boolean
  readonly supportsPointer?: boolean
  readonly sameDigestForBothTargets?: boolean
  readonly targetMatchesControl?: boolean
  readonly unknownNameChangesCursor?: boolean
  readonly failRestore?: boolean
  /** The app keeps its shape on an empty name and takes the normal shape's own name (cmux 0.65.2). */
  readonly ignoresEmptyName?: boolean
  readonly freezePreControl?: boolean
  readonly failPreControlReturn?: boolean
  readonly freezePostControl?: boolean
  readonly failPostControlReturn?: boolean
  readonly dropPositionAt?: "unknown" | "crosshair" | "pointer" | "restore" | "emptyReset"
  readonly unreadableAtRead?: number
  readonly loseFrontmostAtRead?: number
  readonly loseWindowInFrontAtRead?: number
  readonly pointerOutsideAtRead?: number
  readonly unstableAtRead?: number
  readonly throwMoveAt?: number
}

async function runMacPointer(opts: PointerSimOpts = {}) {
  vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/fixture/disposable-receipt.json")
  vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue(DISPOSABLE_RECEIPT)
  vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const frame = opts.frame ?? { x: 250, y: 143, width: 800, height: 500 }
  const decrqmMode = opts.decrqmMode ?? "reset"
  const baselineKind = opts.baselineKind ?? "iBeam"
  const baselineDigest = baselineKind === "arrow" ? DIGEST_ARROW : DIGEST_IBEAM

  let osc22State: "default" | "unknown" | "crosshair" | "pointer" = "default"
  let currentX = Math.floor(frame.width / 2)
  let currentY = Math.floor(frame.height * 0.75)
  let readIndex = 0
  let moveIndex = 0
  let emptyResetSent = false
  let csi6nStage: "none" | "unknown" | "crosshair" | "pointer" | "restore" = "none"
  const helperCalls: string[][] = []
  const movedPoints: { x: number; y: number }[] = []
  const sentWrites: string[] = []

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    sentWrites.push(text)

    // DECRQM query: CSI ? <mode> $ p (sent with DA1 sentinel CSI c by queryWithSentinel)
    const decrqmMatch = /\x1b\[\?(\d+)\$p/.exec(text)
    if (decrqmMatch) {
      const mode = Number(decrqmMatch[1])
      if (decrqmMode === "reset") {
        const pm = mode === 25 ? 1 : 2
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[?${mode};${pm}$y\x1b[?1;2c`)))
      } else if (decrqmMode === "mouse-1000-set") {
        const pm = mode === 1000 || mode === 25 ? 1 : 2
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[?${mode};${pm}$y\x1b[?1;2c`)))
      } else {
        // Silent DECRQM (Terminal.app 2.15 / Warp): answer only the DA1 sentinel.
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?1;2c")))
      }
      return true
    }

    if (text.includes("\x1b]22;terminfo-unknown-shape\x07")) {
      osc22State = "unknown"
      csi6nStage = "unknown"
    } else if (text.includes("\x1b]22;crosshair\x07")) {
      osc22State = "crosshair"
      csi6nStage = "crosshair"
    } else if (text.includes("\x1b]22;pointer\x07")) {
      osc22State = "pointer"
      csi6nStage = "pointer"
    } else if (/\x1b\]22;(?:text|default)?\x07/.test(text)) {
      const ignored = opts.failRestore || (opts.ignoresEmptyName && text.includes("\x1b]22;\x07"))
      osc22State = ignored ? "pointer" : "default"
      emptyResetSent = text.includes("\x1b]22;\x07")
      csi6nStage = "restore"
    }

    if (text.includes("\x1b[6n")) {
      const dropped =
        opts.dropPositionAt === csi6nStage || (opts.dropPositionAt === "emptyReset" && emptyResetSent)
      if (!dropped) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?1;2c")))
    }
    return true
  }) as typeof process.stdout.write

  let sawPostPhase = false
  let sawPreReturn = false

  const setup = createDarwinPointerShapeDriver({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 4321,
    windowId: 8765,
    env: HOSTED_DARWIN_ENV,
    platform: "darwin",
    waitMs: async () => {},
    run: async (_file, args) => {
      helperCalls.push([...args])
      if (args[0] === "mouse") {
        expect(args[1]).toBe("move")
        expect(args[4]).toBe("plain")
        moveIndex += 1
        if (opts.throwMoveAt === moveIndex) {
          throw new Error("window covered by system dialog")
        }
        const x = Number(args[5])
        const y = Number(args[6])
        // Hard limit: pointer NEVER leaves our own window [0, width) x [0, height).
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThan(frame.width)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y).toBeLessThan(frame.height)
        currentX = x
        currentY = y
        movedPoints.push({ x, y })
        return "posted=move owned=true"
      }
      expect(args).toEqual(["pointer-shape", "4321", "8765"])
      readIndex += 1

      if (opts.unreadableAtRead === readIndex) {
        return JSON.stringify({
          readable: false,
          reason: "NSCursor.currentSystem returned nil",
          frontmostOwnedApp: true,
          ownedWindowInFront: true,
          pointerInsideOwnedWindow: true,
          width: null,
          height: null,
          hotSpot: null,
          imageDigest: null,
          matchedStandard: null,
          windowFrame: frame,
          pointer: { x: currentX, y: currentY },
        })
      }

      const onTitleBar = currentY <= 20
      const onRightEdge = currentX >= Math.floor(frame.width) - 2
      if (csi6nStage === "restore") sawPostPhase = true

      let digest = baselineDigest
      let matchedStandard: string | null = baselineKind

      if (onTitleBar) {
        if (opts.titleBarMatchesBaseline || (!sawPostPhase && opts.freezePreControl) || (sawPostPhase && opts.freezePostControl)) {
          digest = baselineDigest
          matchedStandard = baselineKind
        } else {
          digest = DIGEST_ARROW
          matchedStandard = "arrow"
        }
      } else if (onRightEdge) {
        if ((!sawPostPhase && opts.freezePreControl) || (sawPostPhase && opts.freezePostControl)) {
          digest = baselineDigest
          matchedStandard = baselineKind
        } else {
          digest = DIGEST_RESIZE
          matchedStandard = "resizeLeftRight"
        }
      } else {
        // Inside text area.
        if (!sawPostPhase && readIndex >= 5 && !sawPreReturn && opts.failPreControlReturn) {
          sawPreReturn = true
          digest = DIGEST_ARROW
          matchedStandard = "arrow"
        } else if (sawPostPhase && opts.failPostControlReturn && readIndex >= 13) {
          digest = DIGEST_ARROW
          matchedStandard = "arrow"
        } else if (osc22State === "unknown" && opts.unknownNameChangesCursor) {
          digest = DIGEST_UNKNOWN_DRIFT
          matchedStandard = null
        } else if (osc22State === "crosshair" && opts.supportsCrosshair) {
          digest = opts.targetMatchesControl ? DIGEST_ARROW : DIGEST_CROSSHAIR
          matchedStandard = opts.targetMatchesControl ? "arrow" : "crosshair"
        } else if (osc22State === "pointer" && opts.supportsPointer) {
          digest = opts.sameDigestForBothTargets
            ? DIGEST_CROSSHAIR
            : opts.targetMatchesControl
              ? DIGEST_ARROW
              : DIGEST_POINTER
          matchedStandard = opts.sameDigestForBothTargets
            ? "crosshair"
            : opts.targetMatchesControl
              ? "arrow"
              : "pointingHand"
        }
      }

      if (opts.unstableAtRead === readIndex) {
        digest = DIGEST_UNKNOWN_DRIFT
        matchedStandard = null
      }

      return JSON.stringify({
        readable: true,
        frontmostOwnedApp: opts.loseFrontmostAtRead === readIndex ? false : true,
        ownedWindowInFront: opts.loseWindowInFrontAtRead === readIndex ? false : true,
        pointerInsideOwnedWindow: opts.pointerOutsideAtRead === readIndex ? false : true,
        width: 32,
        height: 32,
        hotSpot: { x: 16, y: 16 },
        imageDigest: digest,
        matchedStandard,
        windowFrame: frame,
        pointer: { x: currentX, y: currentY },
      })
    },
  })

  if (setup.status !== "ready") {
    throw new Error(`Expected hosted darwin setup to be ready: ${setup.reason}`)
  }

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc22-pointer"],
      subject: {
        kind: "term",
        id: opts.appId ?? "terminal-app",
        version: opts.appVersion ?? "2.15",
        os: "macos",
      },
      ownedTerminal: OWNED_TERMINAL,
      macOsc22Pointer: setup.driver,
    })
    const row = batch.results.find((r) => r.featureId === "extensions.osc22-pointer")
    const assertions = batch.assertions.filter((a) => a.featureId === "extensions.osc22-pointer")
    return { batch, row, assertions, helperCalls, movedPoints, sentWrites }
  } finally {
    process.stdout.write = origWrite
  }
}

function parseFinishedResultThroughRunParser(
  batch: Awaited<ReturnType<typeof runMacPointer>>["batch"],
  expectedOutcome: "supported" | "unsupported",
) {
  const featureId = "extensions.osc22-pointer"
  const row = batch.results.find((r) => r.featureId === featureId)
  expect(row).toBeDefined()
  expect(row!.status).toBe(expectedOutcome)
  expect(row!.assertionType).toBe("buffer_state")
  expect(row!.frames).toBeUndefined()
  expect(row!.screenshotRef).toBeUndefined()

  const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === featureId)
  expect(assertions).toHaveLength(1)
  expect(assertions[0]!.assertionType).toBe("buffer_state")
  expect(assertions[0]!.kind).toBe(expectedOutcome === "supported" ? "positive" : "negative")

  const parsed = parseObservation(
    {
      featureId,
      outcome: expectedOutcome,
      assertionType: row!.assertionType,
      rawReplyRef: row!.rawReplyRef,
      ...(row!.note !== undefined && { note: row!.note }),
    },
    "mac-osc22-pointer.test",
    new Set([featureId]),
    batch.rawReplies,
    assertions,
    batch.screenshotRefs,
    batch.textSnapshotRefs,
    4,
  )
  expect(parsed.outcome).toBe(expectedOutcome)
  expect(parsed.assertionType).toBe("buffer_state")

  expect(() =>
    validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "term", "mac-osc22-pointer.test"),
  ).not.toThrow()
}

// @failure Hosted macOS OSC 22 pointer probe runs off GitHub Mac, moves pointer outside owned window, emits unparseable evidence, or misgrades unreadable/partial reads as Yes/No.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc22PointerResult -> run-parser parseObservation.
describe("Hosted macOS NSCursor.currentSystem probe for extensions.osc22-pointer (Piece 46 Step 4)", () => {
  it("refuses everywhere except a disposable GitHub-hosted macOS runner", () => {
    const cases: readonly [string, NodeJS.ProcessEnv, NodeJS.Platform, string | undefined][] = [
      ["local kept Mac (no GitHub env)", {}, "darwin", "/fixture/darwin-input-helper"],
      ["self-hosted Mac runner", { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, "darwin", "/fixture/darwin-input-helper"],
      ["missing GITHUB_ACTIONS", { RUNNER_ENVIRONMENT: "github-hosted" }, "darwin", "/fixture/darwin-input-helper"],
      ["hosted Linux runner", HOSTED_DARWIN_ENV, "linux", "/fixture/darwin-input-helper"],
      ["missing helperPath on hosted Mac", HOSTED_DARWIN_ENV, "darwin", "   "],
    ]
    for (const [label, env, platform, helperPath] of cases) {
      const result = createDarwinPointerShapeDriver({
        helperPath,
        appPid: 100,
        windowId: 200,
        env,
        platform,
      })
      expect(result.status, label).toBe("refused")
    }
  })

  it("normalizes missing or malformed imageDigest into readable=false and imageDigest=null (unknown, never empty/0)", async () => {
    const setup = createDarwinPointerShapeDriver({
      helperPath: "/fixture/darwin-input-helper",
      appPid: 100,
      windowId: 200,
      env: HOSTED_DARWIN_ENV,
      platform: "darwin",
      run: async () =>
        JSON.stringify({
          readable: true,
          frontmostOwnedApp: true,
          ownedWindowInFront: true,
          pointerInsideOwnedWindow: true,
          imageDigest: "",
          matchedStandard: "",
          width: 0,
          height: -1,
        }),
    })
    expect(setup.status).toBe("ready")
    if (setup.status !== "ready") return
    const snap = await setup.driver.readPointerShape()
    expect(snap.readable).toBe(false)
    expect(snap.imageDigest).toBeNull()
    expect(snap.matchedStandard).toBeNull()
    expect(snap.width).toBeNull()
    expect(snap.height).toBeNull()
    expect(snap.reason).toContain("imageDigest")
  })

  it("grades finished Yes and finished No cleanly and passes BOTH through run-parser parseObservation and validateCurrentAssertions", async () => {
    const yesRun = await runMacPointer({
      appId: "iterm2",
      appVersion: "3.7.10",
      supportsCrosshair: true,
      supportsPointer: true,
    })
    parseFinishedResultThroughRunParser(yesRun.batch, "supported")

    const yesReading = JSON.parse(yesRun.assertions[0]!.observed) as MacOsc22PointerReading
    expect(yesReading.controlKind).toBe("title-bar")
    expect(yesReading.baseline1?.imageDigest).toBe(DIGEST_IBEAM)
    expect(yesReading.crosshair2?.imageDigest).toBe(DIGEST_CROSSHAIR)
    expect(yesReading.pointer2?.imageDigest).toBe(DIGEST_POINTER)
    expect(yesReading.restored2?.imageDigest).toBe(DIGEST_IBEAM)
    expect(yesReading.preControl?.imageDigest).toBe(DIGEST_ARROW)
    expect(yesReading.postControl?.imageDigest).toBe(DIGEST_ARROW)

    // Only pointer-shape and mouse move plain were ever issued — zero clicks, zero keys.
    expect(yesRun.helperCalls.every((args) => args[0] === "pointer-shape" || (args[0] === "mouse" && args[1] === "move" && args[4] === "plain"))).toBe(true)

    const noRun = await runMacPointer({
      appId: "terminal-app",
      appVersion: "2.15",
      decrqmMode: "silent",
      supportsCrosshair: false,
      supportsPointer: false,
    })
    parseFinishedResultThroughRunParser(noRun.batch, "unsupported")

    const noReading = JSON.parse(noRun.assertions[0]!.observed) as MacOsc22PointerReading
    expect(noReading.decrqmAnswered).toBe(false)
    expect(noReading.controlKind).toBe("title-bar")
    expect(noReading.crosshair2?.imageDigest).toBe(DIGEST_IBEAM)
    expect(noReading.pointer2?.imageDigest).toBe(DIGEST_IBEAM)
    expect(noReading.preControl?.imageDigest).toBe(DIGEST_ARROW)
    expect(noReading.postControl?.imageDigest).toBe(DIGEST_ARROW)
  })

  // iTerm2 3.7.10 in GitHub run 53020962285: its documentation lists X11's names, "crosshair" among them, not "pointer".
  it("says Yes when the crosshair works and the app doesn't know the name 'pointer'", async () => {
    const run = await runMacPointer({ appId: "iterm2", appVersion: "3.7.10", supportsCrosshair: true, supportsPointer: false })
    parseFinishedResultThroughRunParser(run.batch, "supported")
    const reading = JSON.parse(run.assertions[0]!.observed) as MacOsc22PointerReading
    expect(reading.crosshair2?.imageDigest).toBe(DIGEST_CROSSHAIR)
    expect(reading.pointer2?.imageDigest).toBe(DIGEST_IBEAM)
    expect(JSON.stringify(run.row)).toContain("gave the baseline shape")
  })

  it("asks for the normal shape by name when the app ignores the empty one (cmux 0.65.2, run 53021808656)", async () => {
    for (const [baselineKind, name] of [
      ["iBeam", "text"],
      ["arrow", "default"],
    ] as const) {
      const run = await runMacPointer({
        ...{ appId: "cmux", appVersion: "0.65.2", supportsCrosshair: true, supportsPointer: true },
        ...{ ignoresEmptyName: true, baselineKind },
      })
      parseFinishedResultThroughRunParser(run.batch, "supported")
      const reading = JSON.parse(run.assertions[0]!.observed) as MacOsc22PointerReading
      expect(reading.restoredBy).toBe(name)
      expect(reading.emptyReset1?.imageDigest).toBe(DIGEST_POINTER)
      expect(reading.emptyReset2?.imageDigest).toBe(DIGEST_POINTER)
      expect(reading.restored2?.imageDigest).toBe(reading.baseline1?.imageDigest)
      expect(gradeMacOsc22Pointer(reading).tests?.[0]?.status).toBe("supported")
      const kept = { ...reading.emptyReset1!, imageDigest: DIGEST_UNKNOWN_DRIFT }
      for (const change of [
        { emptyReset1: kept },
        { emptyReset1: undefined },
        { emptyReset2: { ...reading.emptyReset2!, frontmostOwnedApp: false } },
        { emptyReset2: { ...reading.emptyReset2!, positionAnswered: false } },
        { restoredBy: undefined },
        { restoredBy: name === "text" ? ("default" as const) : ("text" as const) },
      ]) {
        const replayed = gradeMacOsc22Pointer({ ...reading, ...change })
        expect(replayed.tests?.[0]).toMatchObject({
          status: "probe-todo",
          reason: expect.stringContaining("don't justify the reset by name"),
        })
      }
    }
  })

  it("asks for no shape by name after a broken or unstable reading of the empty reset", async () => {
    const cmux = {
      ...{ appId: "cmux", appVersion: "0.65.2", supportsCrosshair: true, supportsPointer: true },
      ignoresEmptyName: true,
    }
    // Reads 11 and 12 are the two after the empty OSC 22.
    for (const [change, reason] of [
      [{ loseFrontmostAtRead: 11 }, "restored1: owned app is not frontmost"],
      [{ loseWindowInFrontAtRead: 11 }, "restored1: owned window is not the front"],
      [{ unreadableAtRead: 11 }, "restored1: pointer-shape reading is unknown"],
      [{ loseFrontmostAtRead: 12 }, "restored2: owned app is not frontmost"],
      [{ dropPositionAt: "emptyReset" }, "restored1: terminal did not answer CSI 6 n"],
      [{ unstableAtRead: 11 }, "restored the exact baseline"],
    ] as const) {
      const run = await runMacPointer({ ...cmux, ...change })
      expect(run.row?.status).toBe("probe-todo")
      expect(run.row?.reason).toContain(reason)
      expect(run.sentWrites.join("")).toContain("\x1b]22;\x07")
      expect(run.sentWrites.join("")).not.toContain("\x1b]22;text\x07")
    }
  })

  it("works with zero app-name allowlist across Warp, cmux, and Cursor, and uses owned window-edge control when baseline is arrow or title bar matches baseline", async () => {
    const warpArrow = await runMacPointer({
      appId: "warp",
      appVersion: "v0.2026.12.09.08.19.stable_01",
      decrqmMode: "silent",
      baselineKind: "arrow",
      supportsCrosshair: false,
      supportsPointer: false,
    })
    parseFinishedResultThroughRunParser(warpArrow.batch, "unsupported")
    const warpReading = JSON.parse(warpArrow.assertions[0]!.observed) as MacOsc22PointerReading
    expect(warpReading.controlKind).toBe("window-edge")
    expect(warpReading.controlPoint?.x).toBe(799)
    expect(warpReading.preControl?.matchedStandard).toBe("resizeLeftRight")
    expect(warpReading.postControl?.matchedStandard).toBe("resizeLeftRight")

    const cmuxFallback = await runMacPointer({
      appId: "cmux",
      appVersion: "0.65.2",
      titleBarMatchesBaseline: true,
      supportsCrosshair: true,
      supportsPointer: true,
    })
    parseFinishedResultThroughRunParser(cmuxFallback.batch, "supported")
    const cmuxReading = JSON.parse(cmuxFallback.assertions[0]!.observed) as MacOsc22PointerReading
    expect(cmuxReading.controlKind).toBe("window-edge")

    const cursorYes = await runMacPointer({
      appId: "cursor",
      appVersion: "2.4.0",
      supportsCrosshair: true,
      supportsPointer: true,
    })
    parseFinishedResultThroughRunParser(cursorYes.batch, "supported")
  })

  it("stays Open (probe-todo), never Yes or No, when any safeguard fails", async () => {
    const safeguards: readonly [string, PointerSimOpts][] = [
      ["active mouse reporting mode 1000", { decrqmMode: "mouse-1000-set" }],
      ["unreadable NSCursor.currentSystem (unknown) on baseline", { unreadableAtRead: 2 }],
      ["unreadable NSCursor.currentSystem (unknown) on target", { unreadableAtRead: 8 }],
      ["owned app lost frontmost", { loseFrontmostAtRead: 7 }],
      ["owned window lost layer-0 front", { loseWindowInFrontAtRead: 9 }],
      ["pointer reported outside owned window", { pointerOutsideAtRead: 6 }],
      ["pre-target live-reader control did not change cursor", { freezePreControl: true }],
      ["pre-target live-reader control did not restore baseline", { failPreControlReturn: true }],
      ["post-target live-reader control froze (stale currentSystem)", { freezePostControl: true }],
      ["post-target live-reader control did not restore baseline", { failPostControlReturn: true }],
      ["made-up OSC 22 name changed cursor", { unknownNameChangesCursor: true }],
      ["missing CSI 6 n answer on crosshair", { dropPositionAt: "crosshair" }],
      ["missing CSI 6 n answer on pointer", { dropPositionAt: "pointer" }],
      ["only crosshair changed, to the control's shape", { supportsCrosshair: true, supportsPointer: false, targetMatchesControl: true }],
      ["only pointer changed (partial/mixed)", { supportsCrosshair: false, supportsPointer: true }],
      ["crosshair and pointer collapsed to identical digest", { supportsCrosshair: true, supportsPointer: true, sameDigestForBothTargets: true }],
      ["target matched control cursor digest", { supportsCrosshair: true, supportsPointer: true, targetMatchesControl: true }],
      ["OSC 22 reset failed to restore baseline", { supportsCrosshair: true, supportsPointer: true, failRestore: true }],
      ["unstable baseline repeat read", { unstableAtRead: 3 }],
      ["unstable crosshair repeat read", { supportsCrosshair: true, supportsPointer: true, unstableAtRead: 9 }],
      ["pointer move refused by helper (dialog occlusion)", { throwMoveAt: 4 }],
    ]

    for (const [label, opts] of safeguards) {
      const run = await runMacPointer(opts)
      expect(run.row?.status, label).toBe("probe-todo")
    }
  }, 20_000)

  it("PIECE 53: checks bounds and topmost receiver before every move step, and keeps lost focus/ownership Open everywhere (initialWindow and title-bar control)", async () => {
    // 1) Verify native/darwin-input/main.swift checks insideWindow + requireTopmost on EVERY actual stepPoint BEFORE postMouse.
    const swiftPath = resolve(import.meta.dirname, "../../../native/darwin-input/main.swift")
    const swiftSrc = readFileSync(swiftPath, "utf8")
    const moveIdx = swiftSrc.indexOf('case "move":')
    const dragIdx = swiftSrc.indexOf('case "drag":', moveIdx)
    const moveBlock = swiftSrc.slice(moveIdx, dragIdx)
    const loopIdx = moveBlock.indexOf("for step in steps")
    expect(loopIdx).toBeGreaterThan(-1)
    const loopBody = moveBlock.slice(loopIdx, moveBlock.indexOf("var arrived", loopIdx))
    const insideIdx = loopBody.indexOf("insideWindow(stepPoint, stepOwned.frame)")
    const topmostIdx = loopBody.indexOf('requireTopmost(stepPoint, pid, target, "move")')
    const postIdx = loopBody.indexOf("postMouse(")
    expect(insideIdx).toBeGreaterThan(-1)
    expect(topmostIdx).toBeGreaterThan(insideIdx)
    expect(postIdx).toBeGreaterThan(topmostIdx)

    // 2) Covered second intermediate step (step = 8): helper refuses BEFORE posting to the covered spot -> nothing posted there and row stays Open.
    const postedSpots: { x: number; y: number }[] = []
    const coveredSpot = { x: 400 + 8, y: 375 }
    vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/fixture/disposable-receipt.json")
    vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue(DISPOSABLE_RECEIPT)
    vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      const decrqmMatch = /\x1b\[\?(\d+)\$p/.exec(text)
      if (decrqmMatch) {
        const mode = Number(decrqmMatch[1])
        const pm = mode === 25 ? 1 : 2
        queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[?${mode};${pm}$y\x1b[?1;2c`)))
      }
      return true
    }) as typeof process.stdout.write
    try {
      const setup = createDarwinPointerShapeDriver({
        helperPath: "/fixture/darwin-input-helper",
        appPid: 4321,
        windowId: 8765,
        env: HOSTED_DARWIN_ENV,
        platform: "darwin",
        waitMs: async () => {},
        run: async (_file, args) => {
          if (args[0] === "pointer-shape") {
            return JSON.stringify({
              readable: true,
              frontmostOwnedApp: true,
              ownedWindowInFront: true,
              pointerInsideOwnedWindow: true,
              width: 32,
              height: 32,
              hotSpot: { x: 16, y: 16 },
              imageDigest: DIGEST_IBEAM,
              matchedStandard: "iBeam",
              windowFrame: { x: 250, y: 143, width: 800, height: 500 },
              pointer: { x: 400, y: 375 },
            })
          }
          // Model main.swift's per-step loop: [12, 8, 4, 0], checking requireTopmost before each post.
          const x = Number(args[5])
          const y = Number(args[6])
          const aside = x > 400 ? -1 : 1
          for (const offset of [12, 8, 4, 0]) {
            const sx = x + aside * offset
            if (sx === coveredSpot.x && y === coveredSpot.y) {
              throw new Error(`point ${sx},${y} hit-tests to foreign window 99; refusing the move`)
            }
            postedSpots.push({ x: sx, y })
          }
          return "posted=move owned=true"
        },
      })
      expect(setup.status).toBe("ready")
      if (setup.status !== "ready") return
      const coveredBatch = await runProbeBatch({
        ids: ["extensions.osc22-pointer"],
        subject: { kind: "term", id: "iterm2", version: "3.7.10", os: "macos" },
        ownedTerminal: OWNED_TERMINAL,
        macOsc22Pointer: setup.driver,
      })
      expect(coveredBatch.results.find((r) => r.featureId === "extensions.osc22-pointer")?.status).toBe("probe-todo")
      expect(postedSpots.some((p) => p.x === coveredSpot.x && p.y === coveredSpot.y)).toBe(false)
    } finally {
      process.stdout.write = origWrite
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
    }

    // 3) Lost focus or ownership at initialWindow (read 1): ZERO moves posted and row stays Open.
    const initLostFocus = await runMacPointer({ loseFrontmostAtRead: 1 })
    expect(initLostFocus.row?.status).toBe("probe-todo")
    expect(initLostFocus.movedPoints).toEqual([])

    const initLostFront = await runMacPointer({ loseWindowInFrontAtRead: 1 })
    expect(initLostFront.row?.status).toBe("probe-todo")
    expect(initLostFront.movedPoints).toEqual([])

    // 4) Lost focus, lost ownership, or unreadable at title-bar control (read 4): NEVER falls back to window edge, stays Open!
    for (const [label, opts] of [
      ["title bar lost frontmost", { loseFrontmostAtRead: 4 }],
      ["title bar lost window-in-front", { loseWindowInFrontAtRead: 4 }],
      ["title bar unreadable (unknown)", { unreadableAtRead: 4 }],
    ] as const) {
      const run = await runMacPointer({ ...opts, supportsCrosshair: true, supportsPointer: true })
      expect(run.row?.status, label).toBe("probe-todo")
      // Never fell back to the window edge (x === 799)
      expect(run.movedPoints.some((pt) => pt.x === 799), label).toBe(false)
    }
  })
})
