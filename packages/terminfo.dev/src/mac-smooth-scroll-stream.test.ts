/**
 * @failure Fast macOS `SCStream` probing for `modes.decsclm` (smooth scrolling, mode 4; #34529 Piece 64 Commit 2) either:
 *   - fails to grade finished Yes (>=2 intermediate pictures per pair on, 0 off) or finished No (straight jump
 *     on & off, max gap <=40 ms, app does not name mode 4 in DECRPM) passing `parseObservation` and `parseRun`,
 *   - fails to reverse off/on pair order once across the 3 pairs,
 *   - grades No despite a 41 ms gap around the jump, DECRPM naming mode 4 (Dec 30 18:56 ruling), a stopped stream,
 *     a macOS prompt, a decode-failed/unknown/blank frame, an unanswered CPR, or lines gliding with mode off too,
 *   - fails to retain mode-off glide pictures when mode-off glides, OR
 *   - falls back to single-picture capture when the stream fails.
 * @level l1
 * @consumer `runProbeBatch`, `helpers.ts`, `macSmoothScrollStreamResult`, `gradeMacSmoothScrollStream`,
 *   `createDarwinSmoothScrollStreamDriver`, `parseDarwinCaptureStreamOutput`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  ALL_PROBES,
  MAC_SMOOTH_SCROLL_MAX_GAP_MS,
  gradeMacSmoothScrollStream,
  type MacSmoothScrollDecrpmPs,
  type MacSmoothScrollFrameSummary,
  type MacSmoothScrollTrialTiming,
  type MacStreamFrameStatus,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import { createDarwinSmoothScrollStreamDriver, type DarwinCaptureStreamRunner } from "./darwin-capture.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const originalWrite = process.stdout.write
const BEFORE_Y = 500
const AFTER_Y = 320 // 180 px move for 9 lines (20 px/line)
const BLANK_SHA = "0".repeat(64)
const BEFORE_SHA = "1".repeat(64)
const AFTER_SHA = "2".repeat(64)
const MID_SHA_1 = "3".repeat(64)
const MID_SHA_2 = "4".repeat(64)
const BEFORE_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-smooth-before", "utf8")
const AFTER_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-smooth-after", "utf8")
const MID_ON_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-smooth-mid-on", "utf8")
const MID_OFF_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-smooth-mid-off", "utf8")

function shaRef(buf: Buffer): string {
  return `sha256:${createHash("sha256").update(buf).digest("hex")}`
}

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T20:25:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function stubOwnedMacTty(
  options: {
    written?: string[]
    decrpmSnapshot?: MacSmoothScrollDecrpmPs | null
    decrpmAfterSet?: MacSmoothScrollDecrpmPs | null
    /** Drop DA1 end marker on DECRPM call (1 = snapshot, 2 = afterSet). */
    dropDecrpmEndMarkerOnCall?: number
    dropCprOnCall?: number
  } = {},
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  const written = options.written ?? []
  let decrpmCalls = 0
  let cprCalls = 0
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    written.push(text)
    if (text.includes("\x1b[?4$p")) {
      decrpmCalls += 1
      if (options.dropDecrpmEndMarkerOnCall === decrpmCalls) {
        // Neither DECRPM reply nor DA1 sentinel arrives -> timeout (unknown).
        return true
      }
      const ps =
        decrpmCalls === 1
          ? options.decrpmSnapshot === undefined
            ? 0
            : options.decrpmSnapshot
          : options.decrpmAfterSet === undefined
            ? options.decrpmSnapshot === undefined
              ? 0
              : options.decrpmSnapshot
            : options.decrpmAfterSet
      const reply = ps === null ? "\x1b[?64;1c" : `\x1b[?4;${ps}$y\x1b[?64;1c`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[5n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
    } else if (text.includes("\x1b[6n")) {
      cprCalls += 1
      const drop = options.dropCprOnCall !== undefined && cprCalls === options.dropCprOnCall
      const reply = drop ? "\x1b[?64;1c" : "\x1b[1;1R\x1b[?64;1c"
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?64;1c")))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write
  return written
}

interface SyntheticSmoothOptions {
  /** Number of intermediate frames per mode-on trial (`[t1, t2, t3]`). */
  onIntermediates?: readonly [number, number, number]
  /** Number of intermediate frames per mode-off trial (`[t1, t2, t3]`). */
  offIntermediates?: readonly [number, number, number]
  /** Inject an explicit gap (ms) around the jump in trial 3 (e.g. 41 ms). */
  gapMsOnTrial?: { trialIndex: number; gapMs: number }
  /** Use explicit `.idle` frames after settling in trial 1. */
  useIdleAfterJump?: boolean
  /** Inject a stale old-place picture first in `"after"`, then settled new-place pictures (Repair 1). */
  staleOldFirstInAfter?: boolean
  /** Make the last two complete pictures in `"after"` differ (unsettled after phase). */
  unsettledAfter?: boolean
  /** Every picture in `"after"` differs from the one before it until this many ms, at the new place already. */
  changesInAfterUntilMs?: number
  /** One picture of the new place, then the stream's own "idle", or nothing at all. */
  oneAfterThen?: "idle" | "nothing"
  /** Inject a complete blank picture (no marker yet) at the start of `"before"` and each trial's `preFrames` (Repair 2). */
  blankBeforeMarkerInPre?: boolean
  /** Inject a non-complete/non-idle frame status during trial 2. */
  injectBadStatus?: MacStreamFrameStatus
  /** Put stray marker pixels on the blank screen. */
  blankMarkerPixels?: number
  /** Simulate stopped stream or prompt. */
  streamStopped?: { errorCode?: number | null; refusal: string; promptDetected?: boolean; permission?: boolean }
}

function makeSyntheticSmoothHelper(
  clock: { now: number },
  opts: SyntheticSmoothOptions = {},
): DarwinCaptureStreamRunner {
  const onIntermediates = opts.onIntermediates ?? [0, 0, 0]
  const offIntermediates = opts.offIntermediates ?? [0, 0, 0]

  return (_helperPath, args, _timeoutMs, onReady) => {
    const outDir = args[args.indexOf("--out-dir") + 1]!
    const marks: Array<{ phase: string; tMs: number }> = []
    let resolveStop!: () => void
    const stopped = new Promise<void>((resolve) => {
      resolveStop = resolve
    })
    const zero = clock.now
    queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: zero }))

    const writeLine = (line: string) => {
      if (line === "stop") resolveStop()
      else if (line.startsWith("mark ")) marks.push({ phase: line.slice(5).trim(), tMs: clock.now - zero })
    }

    const result = stopped.then(() => {
      if (opts.streamStopped) {
        return {
          status: 2,
          stdout: JSON.stringify({
            permission: opts.streamStopped.permission ?? true,
            promptDetected: opts.streamStopped.promptDetected ?? false,
            streamStopped: true,
            errorCode: opts.streamStopped.errorCode ?? -3801,
            refusal: opts.streamStopped.refusal,
            hostedOnly: true,
            targetWindowId: 791,
            requestedFps: 60,
            elapsedMs: 50,
            preCensusMs: 1.0,
            postCensusMs: null,
            stillSha256: null,
            beforeY: null,
            afterY: null,
            frameCount: 0,
            frames: [],
            retained: {},
          }),
          stderr: "",
        }
      }

      const frames: MacSmoothScrollFrameSummary[] = []
      const retained: Record<string, { path: string; pixelsSha256: string; frameIndex: number; tMs: number }> = {}
      const pushFrame = (
        tMs: number,
        status: MacStreamFrameStatus,
        sha256: string | null,
        markerY: number | null,
        markerPixels: number | null,
      ) => {
        const rounded = Math.round(tMs * 100) / 100
        frames.push({
          index: frames.length,
          status,
          tMs: rounded,
          displayMs: rounded,
          receivedMs: rounded + 1,
          sha256,
          markerY,
          markerPixels,
        })
      }
      const saveCandidate = (slot: string, buf: Buffer, sha: string, idx: number, tMs: number) => {
        const p = join(outDir, `${slot}.png`)
        writeFileSync(p, buf)
        retained[slot] = { path: p, pixelsSha256: sha, frameIndex: idx, tMs: Math.round(tMs * 100) / 100 }
      }

      const endMs = clock.now - zero
      let onIdx = 0
      let offIdx = 0
      let scrollTrialCounter = 0

      for (let i = 0; i < marks.length; i += 1) {
        const cur = marks[i]!
        const nextT = i + 1 < marks.length ? marks[i + 1]!.tMs : endMs
        const span = Math.max(0, nextT - cur.tMs)
        if (cur.phase === "blank") {
          for (let dt = 10; dt < span; dt += 16) {
            pushFrame(cur.tMs + dt, "complete", BLANK_SHA, null, opts.blankMarkerPixels ?? 0)
          }
        } else if (cur.phase === "before") {
          let first = true
          for (let dt = 10; dt < span; dt += 16) {
            if (first && opts.blankBeforeMarkerInPre) {
              first = false
              pushFrame(cur.tMs + dt, "complete", BLANK_SHA, null, 0)
              continue
            }
            first = false
            pushFrame(cur.tMs + dt, "complete", BEFORE_SHA, BEFORE_Y, 120)
            saveCandidate("before", BEFORE_PNG, BEFORE_SHA, frames.length - 1, cur.tMs + dt)
          }
        } else if (cur.phase === "after") {
          let count = 0
          for (let dt = 10; dt < span; dt += 16) {
            count += 1
            if (opts.oneAfterThen && count > 1) {
              if (opts.oneAfterThen === "idle") pushFrame(cur.tMs + dt, "idle", null, null, null)
              continue
            }
            if (dt < (opts.changesInAfterUntilMs ?? 0)) {
              pushFrame(
                cur.tMs + dt,
                "complete",
                createHash("sha256").update(`change ${count}`).digest("hex"),
                AFTER_Y,
                120,
              )
            } else if (opts.staleOldFirstInAfter && count <= 2) {
              pushFrame(cur.tMs + dt, "complete", BEFORE_SHA, BEFORE_Y, 120)
              saveCandidate("after", BEFORE_PNG, BEFORE_SHA, frames.length - 1, cur.tMs + dt)
            } else {
              pushFrame(cur.tMs + dt, "complete", AFTER_SHA, AFTER_Y, 120)
              saveCandidate("after", AFTER_PNG, AFTER_SHA, frames.length - 1, cur.tMs + dt)
            }
          }
          if (opts.unsettledAfter && frames.length > 0) {
            const last = frames[frames.length - 1]!
            frames[frames.length - 1] = { ...last, sha256: MID_SHA_1, markerY: AFTER_Y + 40 }
            saveCandidate("after", MID_ON_PNG, MID_SHA_1, frames.length - 1, last.tMs)
          }
        } else if (cur.phase === "idle") {
          let first = true
          for (let dt = 10; dt < span; dt += 16) {
            if (first && opts.blankBeforeMarkerInPre) {
              first = false
              pushFrame(cur.tMs + dt, "complete", BLANK_SHA, null, 0)
              continue
            }
            first = false
            pushFrame(cur.tMs + dt, "complete", BEFORE_SHA, BEFORE_Y, 120)
          }
        } else if (cur.phase === "scroll-on" || cur.phase === "scroll-off") {
          scrollTrialCounter += 1
          const isOn = cur.phase === "scroll-on"
          const mids = isOn ? (onIntermediates[onIdx++] ?? 0) : (offIntermediates[offIdx++] ?? 0)
          const gapSpec = opts.gapMsOnTrial?.trialIndex === scrollTrialCounter ? opts.gapMsOnTrial.gapMs : undefined

          // First frame right after send: still at old place (dt = 8 ms).
          pushFrame(cur.tMs + 8, "complete", BEFORE_SHA, BEFORE_Y, 120)
          let dt = 24
          if (gapSpec !== undefined) {
            dt = 8 + gapSpec // e.g., 8 + 41 = 49 ms -> 41 ms gap between old and new!
          }
          if (opts.injectBadStatus && scrollTrialCounter === 2) {
            pushFrame(cur.tMs + dt, opts.injectBadStatus, null, null, null)
            dt += 16
          }
          for (let k = 1; k <= mids; k += 1) {
            const frac = k / (mids + 1)
            const y = Math.round((BEFORE_Y - frac * (BEFORE_Y - AFTER_Y)) * 100) / 100
            const sha = k % 2 === 1 ? MID_SHA_1 : MID_SHA_2
            pushFrame(cur.tMs + dt, "complete", sha, y, 120)
            if (isOn && !retained["mid-on"]) {
              saveCandidate("mid-on", MID_ON_PNG, sha, frames.length - 1, cur.tMs + dt)
            }
            if (!isOn && !retained["mid-off"]) {
              saveCandidate("mid-off", MID_OFF_PNG, sha, frames.length - 1, cur.tMs + dt)
            }
            dt += 16
          }
          // Arrived at new place.
          while (dt < span) {
            if (opts.useIdleAfterJump && scrollTrialCounter === 1 && dt > 80) {
              pushFrame(cur.tMs + dt, "idle", null, null, null)
            } else {
              pushFrame(cur.tMs + dt, "complete", AFTER_SHA, AFTER_Y, 120)
            }
            dt += 16
          }
        }
      }

      return {
        status: 0,
        stdout: JSON.stringify({
          permission: true,
          promptDetected: false,
          streamStopped: false,
          errorCode: null,
          refusal: null,
          hostedOnly: true,
          targetWindowId: 791,
          requestedFps: 60,
          elapsedMs: Math.round(endMs * 100) / 100,
          preCensusMs: 1.0,
          postCensusMs: 1.0,
          stillSha256: null,
          beforeY: BEFORE_Y,
          afterY: AFTER_Y,
          frameCount: frames.length,
          frames,
          retained,
        }),
        stderr: "",
      }
    })

    return { result, writeLine, cancel: resolveStop }
  }
}

async function runMacSmoothBatch(options: {
  streamOpts?: SyntheticSmoothOptions
  decrpmSnapshot?: MacSmoothScrollDecrpmPs | null
  decrpmAfterSet?: MacSmoothScrollDecrpmPs | null
  dropDecrpmEndMarkerOnCall?: number
  dropCprOnCall?: number
  /** cmux 0.65.2 is on SCROLL_MODE_READ, any other version isn't. */
  version?: string
  env?: Record<string, string | undefined>
  capture?: ProbeCapture
  /** The driver's own clock and waiting, as in a real run. */
  ownClock?: boolean
  /** The helper is cancelled and never reports its end. */
  helperNeverCloses?: boolean
  throwInWait?: Error
  removeTempDir?: (dir: string) => void
  onHelperOutDir?: (outDir: string) => void
}) {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-mac-smooth-"))
  const captureDirectory = join(dir, "artifacts")
  mkdirSync(captureDirectory, { recursive: true })
  const clock = options.ownClock
    ? {
        get now() {
          return Date.now()
        },
        set now(_passed: number) {},
      }
    : { now: 300_000 }
  const written = stubOwnedMacTty({
    decrpmSnapshot: options.decrpmSnapshot,
    decrpmAfterSet: options.decrpmAfterSet,
    dropDecrpmEndMarkerOnCall: options.dropDecrpmEndMarkerOnCall,
    dropCprOnCall: options.dropCprOnCall,
  })
  const baseHelper = makeSyntheticSmoothHelper(clock, options.streamOpts)
  const driver = createDarwinSmoothScrollStreamDriver({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 4242,
    windowId: 791,
    captureDirectory,
    onRetained: () => {},
    readGrid: async () => ({ rows: 24, cols: 80 }),
    env: options.env ?? { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
    ...(!options.ownClock && {
      epochNow: () => clock.now,
      waitMs: async (ms: number) => {
        if (options.throwInWait) throw options.throwInWait
        clock.now += ms
      },
    }),
    ...(options.helperNeverCloses && { closeTimeoutMs: 20 }),
    ...(options.removeTempDir && { removeTempDir: options.removeTempDir }),
    runHelper: (helperPath, args, timeoutMs, onReady) => {
      const idx = args.indexOf("--out-dir")
      if (idx >= 0) options.onHelperOutDir?.(args[idx + 1]!)
      const helper = baseHelper(helperPath, args, timeoutMs, onReady)
      if (!options.helperNeverCloses) return helper
      helper.result.catch(() => {})
      return { ...helper, cancel: () => {}, result: new Promise(() => {}) }
    },
  })
  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os"> = {
    kind: "term",
    id: "cmux",
    version: options.version ?? "0.65.2",
    os: "macos",
  }
  const batch = await runProbeBatch({
    ids: ["modes.decsclm"],
    subject,
    askReader: true,
    ownedTerminal: ownedGeometry(),
    captureRunId: "64020000000000000000000000006402",
    macSmoothScrollStream: driver,
    ...(options.capture && { capture: options.capture }),
  })
  const storedPngs = readdirSync(captureDirectory).filter((f) => f.endsWith(".png"))
  const leftoverTmp = readdirSync(captureDirectory).filter((f) => f.startsWith(".scstream-tmp-"))
  rmSync(dir, { recursive: true, force: true })
  return { batch, written, storedPngs, leftoverTmp }
}

async function verifyThroughParseRun(
  batch: Awaited<ReturnType<typeof runProbeBatch>>,
  expectedStatus: "supported" | "unsupported",
) {
  const obs = batch.observations.find((e) => e.featureId === "modes.decsclm")!
  expect(obs).toBeDefined()
  const parsedObs = parseObservation(
    JSON.parse(JSON.stringify(obs)),
    "mac-smooth-scroll-stream",
    new Set(["modes.decsclm"]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "modes.decsclm"))),
    batch.screenshotRefs,
    batch.textSnapshotRefs,
  )
  expect(parsedObs.outcome).toBe(expectedStatus)

  const snapshot = probeSuiteSnapshot(ROOT)
  const suite = await derivedSuiteManifest(snapshot, ROOT)
  const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
  const runDocument = {
    schemaVersion: 4 as const,
    source: { kind: "live" as const },
    runId: "64020000000000000000000000006402",
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "a".repeat(40),
    intendedSubject: {
      kind: "term" as const,
      id: "cmux",
      version: "0.65.2",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    subject: {
      kind: "term" as const,
      id: "cmux",
      version: "0.65.2",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "verified" as const,
    measuredAt: "2026-12-31T20:25:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: suite.catalogIds.map(
      (featureId) =>
        resultsById.get(featureId) ?? {
          featureId,
          status: "probe-todo" as const,
          attempt: { scope: "none" as const },
          tests: [],
          reason: "Not selected",
        },
    ),
  }
  const loaded = parseRun(
    "mac-smooth-scroll-stream.json",
    JSON.stringify(runDocument),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  expect(loaded.results?.find((entry) => entry.featureId === "modes.decsclm")?.status).toBe(expectedStatus)
}

describe("macOS fast SCStream for modes.decsclm smooth scrolling (#34529 Piece 64 Commit 2)", () => {
  test("finished YES: >=2 intermediate pictures per pair with mode on, 0 with mode off, order reversed once, stores 3 PNGs, passes parseObservation & parseRun", async () => {
    const { batch, written, storedPngs, leftoverTmp } = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [3, 2, 2], offIntermediates: [0, 0, 0] },
      decrpmSnapshot: 2,
      decrpmAfterSet: 1,
      capture: async () => {
        throw new Error("Single-picture capture must not run when macSmoothScrollStream is active")
      },
    })
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})
    expect(written.join("").endsWith("\x1b[?4l\x1b[0m\x1b[2J\x1b[H\x1b[?25h")).toBe(true)

    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("supported")
    expect(storedPngs).toHaveLength(3)
    expect(batch.screenshotRefs).toEqual([shaRef(BEFORE_PNG), shaRef(AFTER_PNG), shaRef(MID_ON_PNG)])

    const assertion = batch.assertions.find((a) => a.featureId === "modes.decsclm")!
    expect(assertion.kind).toBe("positive")
    const observed = JSON.parse(assertion.observed)
    expect(observed.beforeRef).toBe(shaRef(BEFORE_PNG))
    expect(observed.afterRef).toBe(shaRef(AFTER_PNG))
    expect(observed.midOnRef).toBe(shaRef(MID_ON_PNG))
    expect(observed.totalMovePx).toBe(180)
    expect(observed.frames).toBeUndefined()
    expect(observed.trials.map((t: { modeOn: boolean }) => t.modeOn)).toEqual([false, true, true, false, false, true])
    const cbResp = JSON.parse(batch.rawReplies["modes.decsclm.callbackResponse"]!)
    expect(cbResp.frames.length).toBeGreaterThan(0)
    expect(ALL_PROBES.find((p) => p.id === "modes.decsclm")?.termNeedsGeometry).toBeUndefined()

    await verifyThroughParseRun(batch, "supported")
  })

  test("finished NO: straight jump on & off in all 3 pairs, max gap <=40 ms, app does not name mode 4 in DECRPM (incl. null + sentinel), stores 2 PNGs, every capturedAt stands in frames, temp dir in os.tmpdir(), passes parseObservation & parseRun", async () => {
    let helperOutDir = ""
    const { batch, storedPngs, leftoverTmp } = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], useIdleAfterJump: true },
      decrpmSnapshot: null,
      decrpmAfterSet: null,
      onHelperOutDir: (outDir) => {
        helperOutDir = outDir
      },
    })
    expect(helperOutDir.startsWith(tmpdir())).toBe(true)
    expect(helperOutDir).not.toContain("/artifacts/")
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("unsupported")
    expect(storedPngs).toHaveLength(2)
    expect(batch.screenshotRefs).toEqual([shaRef(BEFORE_PNG), shaRef(AFTER_PNG)])

    const assertion = batch.assertions.find((a) => a.featureId === "modes.decsclm")!
    expect(assertion.kind).toBe("negative")
    const observed = JSON.parse(assertion.observed)
    expect(observed.maxJumpGapMs).toBeLessThanOrEqual(MAC_SMOOTH_SCROLL_MAX_GAP_MS)
    expect(observed.midOnRef).toBeUndefined()
    expect(observed.frames).toBeUndefined()

    const cbResp = JSON.parse(batch.rawReplies["modes.decsclm.callbackResponse"]!)
    expect(cbResp.frames.length).toBeGreaterThan(0)
    const frameEpochs = new Set(
      (cbResp.frames as Array<{ tMs: number }>).map((f) => Math.round(cbResp.startedAtEpochMs + f.tMs)),
    )
    const obs = batch.observations.find((e) => e.featureId === "modes.decsclm")!
    for (const frame of obs.frames!) {
      expect(frameEpochs.has(frame.capturedAt)).toBe(true)
    }
    expect(obs.frames![0]!.capturedAt).toBeLessThan(obs.frames![1]!.capturedAt)

    await verifyThroughParseRun(batch, "unsupported")
  })

  test("stale old-place picture first in 'after', then settled new-place pictures = still a Yes and a No (Repair 1); unsettled 'after' = OPEN", async () => {
    const yesRun = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [2, 2, 2], offIntermediates: [0, 0, 0], staleOldFirstInAfter: true },
      decrpmSnapshot: 2,
      decrpmAfterSet: 1,
    })
    expect(yesRun.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("supported")
    await verifyThroughParseRun(yesRun.batch, "supported")

    const noRun = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], staleOldFirstInAfter: true },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(noRun.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("unsupported")
    await verifyThroughParseRun(noRun.batch, "unsupported")

    const unsettled = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], unsettledAfter: true },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    const unsettledRow = unsettled.batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(unsettledRow.status).toBe("probe-todo")
    expect(unsettledRow.reason).toMatch(/last two complete after pictures did not match/)
  })

  test("a window that keeps changing for a moment after the first scroll is waited for", async () => {
    // Run 53054856950, VS Code 1.151.0: the last change came 134 ms after the start of "after", the old wait was 150 ms.
    const row = async (changesInAfterUntilMs: number) => {
      const { batch } = await runMacSmoothBatch({
        streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], changesInAfterUntilMs },
        decrpmSnapshot: 0,
        decrpmAfterSet: 0,
      })
      return batch.results.find((e) => e.featureId === "modes.decsclm")!
    }
    expect((await row(135)).status).toBe("unsupported")
    expect((await row(460)).status).toBe("unsupported")
    expect((await row(10_000)).status).toBe("probe-todo")
  })

  test("one picture of the new place with the stream's own idle behind it is settled; one alone is not", async () => {
    const run = (oneAfterThen: "idle" | "nothing") =>
      runMacSmoothBatch({
        streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], oneAfterThen },
        decrpmSnapshot: 0,
        decrpmAfterSet: 0,
      })
    const idle = await run("idle")
    expect(idle.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("unsupported")
    await verifyThroughParseRun(idle.batch, "unsupported")
    const row = (await run("nothing")).batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/no settled picture during the after phase/)
  })

  test("one blank complete picture before the marker paints in preFrames = fine (Repair 2)", async () => {
    const noRun = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0], blankBeforeMarkerInPre: true },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(noRun.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("unsupported")
    await verifyThroughParseRun(noRun.batch, "unsupported")

    const yesRun = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [2, 2, 2], offIntermediates: [0, 0, 0], blankBeforeMarkerInPre: true },
      decrpmSnapshot: 2,
      decrpmAfterSet: 1,
    })
    expect(yesRun.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("supported")
    await verifyThroughParseRun(yesRun.batch, "supported")
  })

  test(
    "OPEN when DECRPM gets neither a reply nor the end marker (Repair 4) or temp dir cleanup fails (Repair 5)",
    { timeout: 15_000 },
    async () => {
      const missingEnd = await runMacSmoothBatch({
        streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0] },
        decrpmSnapshot: null,
        decrpmAfterSet: null,
        dropDecrpmEndMarkerOnCall: 2,
      })
      const missingEndRow = missingEnd.batch.results.find((e) => e.featureId === "modes.decsclm")!
      expect(missingEndRow.status).toBe("probe-todo")
      expect(missingEndRow.reason).toMatch(/neither a mode-4 reply nor the end marker/)
      expect(missingEnd.storedPngs).toEqual([])

      const missingSnapEnd = await runMacSmoothBatch({
        streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0] },
        decrpmSnapshot: null,
        decrpmAfterSet: null,
        dropDecrpmEndMarkerOnCall: 1,
      })
      expect(missingSnapEnd.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")

      let failedTempDir = ""
      const cleanupFailed = await runMacSmoothBatch({
        streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0] },
        decrpmSnapshot: 0,
        decrpmAfterSet: 0,
        onHelperOutDir: (outDir) => {
          failedTempDir = outDir
        },
        removeTempDir: (dir) => {
          rmSync(dir, { recursive: true, force: true })
          throw Object.assign(new Error(`EPERM: operation not permitted, rmdir '${dir}'`), { code: "EPERM" })
        },
      })
      const cleanupRow = cleanupFailed.batch.results.find((e) => e.featureId === "modes.decsclm")!
      expect(cleanupRow.status).toBe("probe-todo")
      expect(cleanupRow.reason).toContain("code EPERM")
      expect(cleanupRow.reason).not.toContain(failedTempDir)
      expect(cleanupFailed.storedPngs).toEqual([])
    },
  )

  test("a private folder that can't be removed is named beside every other failure, without a path", async () => {
    const systemError = Object.assign(new Error("EIO: write '/private/x'"), { code: "EIO" })
    let dirs: string[] = []
    const removeTempDir = (dir: string) => {
      dirs.push(dir)
      rmSync(dir, { recursive: true, force: true })
      throw Object.assign(new Error(`EACCES: permission denied, rmdir '${dir}'`), { code: "EACCES" })
    }
    const cases = [
      { over: { streamOpts: { streamStopped: { refusal: "window check failed" } } }, says: "window check failed" },
      { over: { throwInWait: systemError }, says: "capture-stream stopped by an error (code EIO)" },
      { over: { throwInWait: new Error("our own words") }, says: "our own words" },
    ]
    for (const { over, says } of cases) {
      dirs = []
      const { batch, storedPngs } = await runMacSmoothBatch({
        ...over,
        removeTempDir,
        decrpmSnapshot: 0,
        decrpmAfterSet: 0,
      })
      const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
      expect(row.status).not.toMatch(/supported/)
      expect(row.reason).toContain(says)
      expect(row.reason).toContain("failed to remove capture-stream temp dir (code EACCES)")
      expect(dirs).toHaveLength(1)
      expect(row.reason).not.toContain(dirs[0]!)
      expect(row.reason).not.toContain("/private/")
      expect(storedPngs).toEqual([])
    }
    const cleaned = await runMacSmoothBatch({ throwInWait: systemError, decrpmSnapshot: 0, decrpmAfterSet: 0 })
    const row = cleaned.batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.reason).toContain("capture-stream stopped by an error (code EIO)")
    expect(row.reason).not.toContain("/private/")
  })

  test("OPEN on a 41 ms gap around the jump", async () => {
    const { batch, storedPngs } = await runMacSmoothBatch({
      streamOpts: { gapMsOnTrial: { trialIndex: 3, gapMs: 41 } },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/41 ms gap around the jump.*limit 40 ms/)
    expect(storedPngs).toEqual([])
  })

  test("finished NO for a version that names mode 4 and whose source was read: the reason says where", async () => {
    const { batch, storedPngs } = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0] },
      decrpmSnapshot: 2,
      decrpmAfterSet: 1,
    })
    expect(batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("unsupported")
    const observation = batch.observations.find((e) => e.featureId === "modes.decsclm")!
    expect(JSON.stringify(observation)).toContain("modes.zig:247")
    expect(JSON.stringify(observation)).not.toContain("does not name mode 4")
    expect(storedPngs).toHaveLength(2)
    await verifyThroughParseRun(batch, "unsupported")
  })

  test("OPEN when app names mode 4 in DECRPM even though lines jumped (ruling of Dec 30 18:56)", async () => {
    const { batch, storedPngs } = await runMacSmoothBatch({
      version: "0.65.3",
      streamOpts: { onIntermediates: [0, 0, 0], offIntermediates: [0, 0, 0] },
      decrpmSnapshot: 2,
      decrpmAfterSet: 1,
    })
    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/app names mode 4 in DECRPM/)
    expect(storedPngs).toEqual([])
  })

  test("OPEN when lines glide with mode 4 off too, and retains pictures with glidedWithModeOff=true", async () => {
    const { batch, storedPngs } = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [2, 2, 2], offIntermediates: [2, 0, 0] },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/glided with mode 4 off too/)
    expect(storedPngs).toHaveLength(3)
    const cbResp = JSON.parse(batch.rawReplies["modes.decsclm.callbackResponse"]!)
    expect(cbResp.glidedWithModeOff).toBe(true)
    expect(cbResp.midOffRef).toBe(shaRef(MID_OFF_PNG))
  })

  test("OPEN on stopped stream, macOS prompt, only 1 intermediate frame, decode-failed frame, blank marker, unanswered CPR, or non-hosted env — never falls back", async () => {
    let fallbackCalls = 0
    const stopped = await runMacSmoothBatch({
      streamOpts: {
        streamStopped: { permission: false, errorCode: -3801, refusal: "SCStreamError -3801 (permission declined)" },
      },
      capture: async () => {
        fallbackCalls += 1
        throw new Error("Must never fall back to single-picture capture")
      },
    })
    expect(fallbackCalls).toBe(0)
    expect(stopped.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")
    expect(stopped.storedPngs).toEqual([])

    const prompted = await runMacSmoothBatch({
      streamOpts: {
        streamStopped: { permission: true, promptDetected: true, errorCode: null, refusal: "prompt window appeared" },
      },
    })
    expect(prompted.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(/macOS prompt appeared/)

    const onlyOneMid = await runMacSmoothBatch({
      streamOpts: { onIntermediates: [1, 2, 2], offIntermediates: [0, 0, 0] },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(onlyOneMid.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")
    expect(onlyOneMid.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(
      /fewer than 2 intermediate/,
    )

    const decodeFailed = await runMacSmoothBatch({
      streamOpts: { injectBadStatus: "decode-failed" },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(decodeFailed.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")
    expect(decodeFailed.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(
      /unknown or undecodable/,
    )

    const dirtyBlank = await runMacSmoothBatch({
      streamOpts: { blankMarkerPixels: 40 },
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(dirtyBlank.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")
    expect(dirtyBlank.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(
      /already visible on the blank window/,
    )

    const noCpr = await runMacSmoothBatch({
      dropCprOnCall: 6,
      decrpmSnapshot: 0,
      decrpmAfterSet: 0,
    })
    expect(noCpr.batch.results.find((e) => e.featureId === "modes.decsclm")?.status).toBe("probe-todo")
    expect(noCpr.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(/cursor position question/)

    const nonHosted = await runMacSmoothBatch({
      env: { GITHUB_ACTIONS: "false", RUNNER_ENVIRONMENT: "self-hosted" },
    })
    expect(nonHosted.batch.results.find((e) => e.featureId === "modes.decsclm")?.reason).toMatch(/GitHub-hosted/)
  })

  test("gradeMacSmoothScrollStream refuses pairs that never reversed off/on order", () => {
    const mkTrial = (pair: number, modeOn: boolean, orderIndex: 0 | 1, t: number): MacSmoothScrollTrialTiming => ({
      pair,
      modeOn,
      orderIndex,
      beforeSettleStartMs: t,
      sentMs: t + 100,
      posBeforeAnswered: true,
      posAfterAnswered: true,
      endMs: t + 300,
    })
    const verdict = gradeMacSmoothScrollStream({
      permission: true,
      promptDetected: false,
      streamStopped: false,
      errorCode: null,
      refusal: null,
      snapshot: 0,
      snapshotEndAnswered: true,
      afterSet: 0,
      afterSetEndAnswered: true,
      blankStartMs: 0,
      blankEndMs: 50,
      beforeStartMs: 51,
      beforeEndMs: 70,
      afterStartMs: 71,
      afterEndMs: 90,
      beforeY: BEFORE_Y,
      afterY: AFTER_Y,
      frames: [
        {
          index: 0,
          status: "complete",
          tMs: 20,
          displayMs: 20,
          receivedMs: 21,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 1,
          status: "complete",
          tMs: 55,
          displayMs: 55,
          receivedMs: 56,
          sha256: BEFORE_SHA,
          markerY: BEFORE_Y,
          markerPixels: 120,
        },
        {
          index: 2,
          status: "complete",
          tMs: 60,
          displayMs: 60,
          receivedMs: 61,
          sha256: BEFORE_SHA,
          markerY: BEFORE_Y,
          markerPixels: 120,
        },
        {
          index: 3,
          status: "complete",
          tMs: 75,
          displayMs: 75,
          receivedMs: 76,
          sha256: AFTER_SHA,
          markerY: AFTER_Y,
          markerPixels: 120,
        },
        {
          index: 4,
          status: "complete",
          tMs: 80,
          displayMs: 80,
          receivedMs: 81,
          sha256: AFTER_SHA,
          markerY: AFTER_Y,
          markerPixels: 120,
        },
      ],
      trials: [
        mkTrial(1, false, 0, 100),
        mkTrial(1, true, 1, 500),
        mkTrial(2, false, 0, 900),
        mkTrial(2, true, 1, 1300),
        mkTrial(3, false, 0, 1700),
        mkTrial(3, true, 1, 2100),
      ],
      beforePicture: { ref: shaRef(BEFORE_PNG), pixelsSha256: BEFORE_SHA, tMs: 60, capturedAt: 1060 },
      afterPicture: { ref: shaRef(AFTER_PNG), pixelsSha256: AFTER_SHA, tMs: 80, capturedAt: 1080 },
      midOnPicture: null,
      midOffPicture: null,
    })
    expect(verdict.outcome).toBe("open")
    expect(verdict.reason).toMatch(/did not reverse off\/on order/)
  })

  // Real-clock waits sum to 2500 (rest) + 100 (blank) + 500 + 500 (before/after) + 6 * (150 + 350) = 6,600 ms.
  test("a run with the driver's own clock is graded: its replay reads the recorded times", async () => {
    const { batch } = await runMacSmoothBatch({ ownClock: true })
    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.reason ?? "").not.toContain("Incomplete")
    expect(row.status).not.toBe("probe-invalid")
  }, 15_000)

  test("a helper that isn't known to be closed is named beside the error and a folder left behind", async () => {
    const { batch, storedPngs } = await runMacSmoothBatch({
      helperNeverCloses: true,
      throwInWait: Object.assign(new Error("EIO: write '/private/x'"), { code: "EIO" }),
      removeTempDir: (dir) => {
        rmSync(dir, { recursive: true, force: true })
        throw Object.assign(new Error(`EACCES: rmdir '${dir}'`), { code: "EACCES" })
      },
    })
    const row = batch.results.find((e) => e.featureId === "modes.decsclm")!
    expect(row.status).not.toMatch(/supported/)
    expect(row.reason).toContain("code EIO")
    expect(row.reason).toContain("helper close unconfirmed")
    expect(row.reason).toContain("code EACCES")
    expect(row.reason).not.toContain("/private/")
    expect(storedPngs).toEqual([])
  })
})
