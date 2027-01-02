/**
 * @failure Fast macOS `SCStream` probing for `extensions.osc555-flash` (#34529 Piece 64 Commit 1) either:
 *   - fails to grade finished Yes or finished No passing the run's own reader (`parseObservation` and `parseRun`),
 *   - stores extra PNGs beyond still + own-flash (+ effect on Yes) or omits refs from `screenshotRefs`/`assertions[].observed`,
 *   - sends BEL instead of ESC \ or leaves the cursor hidden,
 *   - grades No despite a 41 ms gap, a missed own 50 ms flash, a stopped stream, a macOS prompt, a change after OSC 7999,
 *     an unknown/decode-failed frame, an idle frame after a changed frame, a late effect, or an unanswered CPR, OR
 *   - falls back to single-picture capture when the stream fails.
 * @level l1
 * @consumer `runProbeBatch`, `extensions.ts`, `macOsc555StreamResult`, `gradeMacOsc555Stream`,
 *   `createDarwinOsc555StreamDriver`, `parseDarwinCaptureStreamOutput`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  MAC_OSC555_MAX_GAP_MS,
  gradeMacOsc555Stream,
  type MacOsc555RoundTiming,
  type MacStreamFrameStatus,
  type MacStreamFrameSummary,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import {
  createDarwinOsc555StreamDriver,
  parseDarwinCaptureStreamOutput,
  type DarwinCaptureStreamRunner,
} from "./darwin-capture.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const originalWrite = process.stdout.write
const STILL_SHA = "1".repeat(64)
const FLASH_SHA = "2".repeat(64)
const EFFECT_SHA = "3".repeat(64)
/** The cleared window just after a change, where the app draws it a little differently once it is at rest. */
const AWAKE_SHA = "4".repeat(64)
const STILL_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-still", "utf8")
const FLASH_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-own-flash", "utf8")
const EFFECT_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-osc555-effect", "utf8")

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
    at: "2026-12-31T20:10:00.000Z",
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
    dropCprAfter?: (chunk: string) => boolean
  } = {},
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  const written = options.written ?? []
  let lastCmd = ""
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    written.push(text)
    if (text.includes("\x1b]")) lastCmd = text
    if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
      const cmd = lastCmd
      lastCmd = ""
      const drop = options.dropCprAfter?.(cmd) ?? false
      const reply = drop ? "\x1b[?64;1c" : "\x1b[1;1R\x1b[?64;1c"
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[6n")) {
      const cmd = lastCmd
      lastCmd = ""
      const drop = options.dropCprAfter?.(cmd) ?? false
      const reply = drop ? "\x1b[?64;1c" : "\x1b[1;1R"
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?64;1c")))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write
  return written
}

interface SyntheticStreamOptions {
  /** As Terminal does: the window looks a little different until this long after its last change. */
  atRestAfterMs?: number
  /** Whether OSC 555 triggers a flash + self-return in each round (`[r1, r2, r3]`). */
  osc555Flashes?: readonly [boolean, boolean, boolean]
  /** Whether OSC 555 returns to still after flashing (`[r1, r2, r3]`). */
  osc555Returns?: readonly [boolean, boolean, boolean]
  /** Inject an explicit gap (ms) inside round 2's OSC 555 1 s window (e.g. 41). */
  gapMsInRound2?: number
  /** Inject explicit `.idle` frames in round 1's OSC 555 1 s window (valid unchanged). */
  useIdleInRound1?: boolean
  /** Miss own 50 ms flash before or after a specific round (1-based). */
  missOwnFlashBeforeRound?: number
  missOwnFlashAfterRound?: number
  /** Inject a change during made-up OSC 7999 in a specific round (1-based). */
  changeAfter7999Round?: number
  /** Inject a late effect right after the 1000 ms target window (at +1005 ms) in round 2. */
  lateEffectAfter1sRound2?: boolean
  /** Inject a decode-failed or unknown frame during round 2's OSC 555 window. */
  injectFrameStatusInRound2?: MacStreamFrameStatus
  /** Make the last complete frame in `"still"` differ from the previous one (unsettled still phase). */
  unsettledStill?: boolean
  /** One picture of the still window, then the stream's own "idle", or nothing at all. */
  oneStillThen?: "idle" | "nothing"
  /** Point retained.still at a nonexistent file to verify path-free error message + code. */
  missingRetainedStill?: boolean
  /** Simulate stream stopping mid-run with error code or refusal. */
  streamStopped?: { errorCode?: number | null; refusal: string; promptDetected?: boolean; permission?: boolean }
}

/**
 * Create an in-memory fake helper runner matching `darwin-input-helper capture-stream`'s exact wire protocol:
 * reads `--out-dir` from args, emits `ready`, observes `mark <phase>` / `stop` lines against a virtual clock,
 * writes candidate PNGs to `--out-dir`, and returns the final JSON summary.
 */
function makeSyntheticStreamHelper(
  clock: { now: number },
  opts: SyntheticStreamOptions = {},
): DarwinCaptureStreamRunner {
  const osc555Flashes = opts.osc555Flashes ?? [false, false, false]
  const osc555Returns = opts.osc555Returns ?? [true, true, true]

  return (_helperPath, args, _timeoutMs, onReady) => {
    const outDirIdx = args.indexOf("--out-dir")
    const outDir = outDirIdx >= 0 ? args[outDirIdx + 1]! : ""
    const marks: Array<{ phase: string; tMs: number }> = []
    let resolveStop!: () => void
    const stopped = new Promise<void>((resolve) => {
      resolveStop = resolve
    })
    const startedAtEpochMs = clock.now
    queueMicrotask(() => {
      if (!opts.streamStopped) {
        onReady({ ready: true, startedAtEpochMs })
      } else {
        onReady({ ready: true, startedAtEpochMs })
      }
    })

    const writeLine = (line: string) => {
      if (line === "stop") {
        resolveStop()
        return
      }
      if (line.startsWith("mark ")) {
        marks.push({ phase: line.slice(5).trim(), tMs: clock.now - startedAtEpochMs })
      }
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
            elapsedMs: 120,
            preCensusMs: 1.1,
            postCensusMs: null,
            stillSha256: null,
            frameCount: 0,
            frames: [],
            retained: {},
          }),
          stderr: "",
        }
      }

      const frames: MacStreamFrameSummary[] = []
      const pushFrame = (tMs: number, status: MacStreamFrameStatus, sha256: string | null) => {
        const rounded = Math.round(tMs * 100) / 100
        frames.push({
          index: frames.length,
          status,
          tMs: rounded,
          displayMs: rounded,
          receivedMs: rounded + 1,
          sha256,
        })
      }

      const retained: Record<string, { path: string; pixelsSha256: string; frameIndex: number; tMs: number }> = {}
      const saveCandidate = (slot: string, buf: Buffer, pixelsSha256: string, frameIndex: number, tMs: number) => {
        const p = join(outDir, `${slot}.png`)
        writeFileSync(p, buf)
        retained[slot] = { path: p, pixelsSha256, frameIndex, tMs: Math.round(tMs * 100) / 100 }
      }

      const stillSha = () => retained.still?.pixelsSha256 ?? STILL_SHA
      const totalEndMs = clock.now - startedAtEpochMs
      let lastChangeMs = 0
      const cleared = (tMs: number) =>
        opts.atRestAfterMs !== undefined && tMs - lastChangeMs < opts.atRestAfterMs ? AWAKE_SHA : STILL_SHA
      let ownFlashCounter = 0
      let osc7999Counter = 0
      let osc555Counter = 0

      for (let m = 0; m < marks.length; m += 1) {
        const cur = marks[m]!
        const nextT = m + 1 < marks.length ? marks[m + 1]!.tMs : totalEndMs
        const span = Math.max(0, nextT - cur.tMs)

        if (cur.phase === "still") {
          const stillStartIdx = frames.length
          for (let dt = 10; dt < span; dt += 16) {
            if (opts.oneStillThen && frames.length > stillStartIdx) {
              if (opts.oneStillThen === "idle") pushFrame(cur.tMs + dt, "idle", null)
              continue
            }
            const sha = cleared(cur.tMs + dt)
            pushFrame(cur.tMs + dt, "complete", sha)
            saveCandidate("still", STILL_PNG, sha, frames.length - 1, cur.tMs + dt)
          }
          if (opts.unsettledStill && frames.length > stillStartIdx) {
            const last = frames[frames.length - 1]!
            frames[frames.length - 1] = { ...last, sha256: FLASH_SHA }
            saveCandidate("still", FLASH_PNG, FLASH_SHA, frames.length - 1, last.tMs)
          }
          if (opts.missingRetainedStill && retained.still) {
            retained.still = { ...retained.still, path: join(outDir, "missing-still.png") }
          }
        } else if (cur.phase === "own-flash") {
          ownFlashCounter += 1
          const roundIdx = Math.ceil(ownFlashCounter / 2)
          const isBefore = ownFlashCounter % 2 === 1
          const missed =
            (isBefore && opts.missOwnFlashBeforeRound === roundIdx) ||
            (!isBefore && opts.missOwnFlashAfterRound === roundIdx)
          for (let dt = 10; dt < span; dt += 16) {
            const isDuringFlash = !missed && dt >= 16 && dt <= 55
            if (dt >= 16 && dt <= 55) lastChangeMs = cur.tMs + dt
            const sha = isDuringFlash ? FLASH_SHA : cleared(cur.tMs + dt)
            pushFrame(cur.tMs + dt, "complete", sha)
            // As the helper does: the first picture of this phase that isn't the still one.
            if (sha !== stillSha() && !retained["own-flash"]) {
              saveCandidate("own-flash", FLASH_PNG, sha, frames.length - 1, cur.tMs + dt)
            }
          }
        } else if (cur.phase === "osc7999") {
          osc7999Counter += 1
          for (let dt = 10; dt < span; dt += 16) {
            const changed = opts.changeAfter7999Round === osc7999Counter && dt >= 40 && dt <= 80
            pushFrame(cur.tMs + dt, "complete", changed ? EFFECT_SHA : cleared(cur.tMs + dt))
          }
        } else if (cur.phase === "osc555") {
          osc555Counter += 1
          const rIdx = osc555Counter - 1
          const flashes = osc555Flashes[rIdx] ?? false
          const returns = osc555Returns[rIdx] ?? true
          let dt = 10
          while (dt < span) {
            if (opts.gapMsInRound2 !== undefined && osc555Counter === 2 && dt >= 300 && dt < 300 + opts.gapMsInRound2) {
              dt = 300 + opts.gapMsInRound2
              continue
            }
            if (opts.injectFrameStatusInRound2 !== undefined && osc555Counter === 2 && dt >= 400 && dt < 416) {
              pushFrame(cur.tMs + dt, opts.injectFrameStatusInRound2, null)
              dt += 16
              continue
            }
            if (opts.useIdleInRound1 && osc555Counter === 1 && dt >= 200 && dt <= 700) {
              pushFrame(cur.tMs + dt, "idle", null)
              dt += 16
              continue
            }
            const inFlash = flashes && dt >= 30 && (returns ? dt <= 90 : true)
            const lateHit = opts.lateEffectAfter1sRound2 && osc555Counter === 2 && dt >= 1002
            if (inFlash || lateHit) {
              pushFrame(cur.tMs + dt, "complete", EFFECT_SHA)
              if (!retained.osc555) {
                saveCandidate("osc555", EFFECT_PNG, EFFECT_SHA, frames.length - 1, cur.tMs + dt)
              }
              lastChangeMs = cur.tMs + dt
            } else {
              const sha = cleared(cur.tMs + dt)
              pushFrame(cur.tMs + dt, "complete", sha)
              if (sha !== stillSha() && !retained.osc555) {
                saveCandidate("osc555", EFFECT_PNG, sha, frames.length - 1, cur.tMs + dt)
              }
            }
            dt += 16
          }
          // Ensure a tail frame right before span ends so no artificial tail gap occurs unless injected.
          if (span > 20 && !opts.lateEffectAfter1sRound2) {
            pushFrame(cur.tMs + span - 5, "complete", flashes && !returns ? EFFECT_SHA : cleared(cur.tMs + span - 5))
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
          elapsedMs: Math.round(totalEndMs * 100) / 100,
          preCensusMs: 1.2,
          postCensusMs: 1.1,
          stillSha256: stillSha(),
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

async function runMacOsc555Batch(options: {
  streamOpts?: SyntheticStreamOptions
  dropCprAfter?: (chunk: string) => boolean
  env?: Record<string, string | undefined>
  capture?: ProbeCapture
  extraLateMs?: number
  /** The driver's own clock and waiting, as in a real run. */
  ownClock?: boolean
  /** The helper is cancelled and never reports its end. */
  helperNeverCloses?: boolean
  /** Other pauses than the test's own. */
  pauses?: { stillSettleMs: number; settleMs: number }
  throwInWait?: Error
  removeTempDir?: (dir: string) => void
  onHelperOutDir?: (outDir: string) => void
}) {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-mac-osc555-"))
  const captureDirectory = join(dir, "artifacts")
  mkdirSync(captureDirectory, { recursive: true })
  const retainedPaths: string[] = []
  const clock = options.ownClock
    ? {
        get now() {
          return Date.now()
        },
        set now(_passed: number) {},
      }
    : { now: 100_000 }
  const written = stubOwnedMacTty({ ...(options.dropCprAfter && { dropCprAfter: options.dropCprAfter }) })
  const baseHelper = makeSyntheticStreamHelper(clock, options.streamOpts)
  const driver = createDarwinOsc555StreamDriver({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 4242,
    windowId: 791,
    captureDirectory,
    onRetained: (artifact) => retainedPaths.push(artifact.path),
    env: options.env ?? { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" },
    ...(!options.ownClock && {
      epochNow: () => clock.now,
      waitMs: async (ms: number) => {
        if (options.throwInWait) throw options.throwInWait
        clock.now += ms
      },
    }),
    ...(options.helperNeverCloses && { closeTimeoutMs: 20 }),
    targetWindowMs: 1000 + (options.extraLateMs ?? 0),
    ...options.pauses,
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
    id: "warp",
    version: "0.2026",
    os: "macos",
  }
  const batch = await runProbeBatch({
    ids: ["extensions.osc555-flash"],
    subject,
    askReader: true,
    ownedTerminal: ownedGeometry(),
    captureRunId: "64000000000000000000000000000064",
    macOsc555Stream: driver,
    ...(options.capture && { capture: options.capture }),
  })
  const storedPngs = readdirSync(captureDirectory).filter((name) => name.endsWith(".png"))
  const leftoverTmp = readdirSync(captureDirectory).filter((name) => name.startsWith(".scstream-tmp-"))
  rmSync(dir, { recursive: true, force: true })
  return { batch, written, storedPngs, retainedPaths, leftoverTmp }
}

async function verifyThroughParseRun(
  batch: Awaited<ReturnType<typeof runProbeBatch>>,
  expectedStatus: "supported" | "unsupported",
) {
  const obs = batch.observations.find((e) => e.featureId === "extensions.osc555-flash")!
  expect(obs).toBeDefined()
  const parsedObs = parseObservation(
    JSON.parse(JSON.stringify(obs)),
    "mac-osc555-stream",
    new Set(["extensions.osc555-flash"]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "extensions.osc555-flash"))),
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
    runId: "64000000000000000000000000000064",
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "a".repeat(40),
    intendedSubject: {
      kind: "term" as const,
      id: "warp",
      version: "0.2026",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    subject: {
      kind: "term" as const,
      id: "warp",
      version: "0.2026",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "verified" as const,
    measuredAt: "2026-12-31T20:10:00.000Z",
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
    "mac-osc555-stream.json",
    JSON.stringify(runDocument),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  expect(loaded.results?.find((entry) => entry.featureId === "extensions.osc555-flash")?.status).toBe(expectedStatus)
}

describe("macOS fast SCStream for extensions.osc555-flash (#34529 Piece 64 Commit 1)", () => {
  test("finished YES: all 3 rounds flash and return by themselves, stores 3 PNGs, uses ESC \\ never BEL, passes parseObservation & parseRun", async () => {
    const forbiddenCaptureCalls: string[] = []
    const { batch, written, storedPngs, leftoverTmp } = await runMacOsc555Batch({
      streamOpts: { osc555Flashes: [true, true, true], osc555Returns: [true, true, true] },
      capture: async (req) => {
        forbiddenCaptureCalls.push(req.label)
        throw new Error(`Single-picture capture must not run when macOsc555Stream is active: ${req.label}`)
      },
    })
    expect(forbiddenCaptureCalls).toEqual([])
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    const joined = written.join("")
    expect(joined).toContain("\x1b[?25l")
    expect(joined.endsWith("\x1b[0m\x1b[2J\x1b[H\x1b[?1049l\x1b[?25h")).toBe(true)
    expect(joined.match(/\x1b\]7999\x1b\\/g)).toHaveLength(3)
    expect(joined.match(/\x1b\]555\x1b\\/g)).toHaveLength(3)
    expect(joined).not.toContain("\x07")

    const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.status).toBe("supported")
    expect(storedPngs).toHaveLength(3)
    expect(batch.screenshotRefs).toEqual([shaRef(STILL_PNG), shaRef(FLASH_PNG), shaRef(EFFECT_PNG)])

    const assertion = batch.assertions.find((a) => a.featureId === "extensions.osc555-flash")!
    expect(assertion.kind).toBe("positive")
    const observed = JSON.parse(assertion.observed)
    expect(observed.stillRef).toBe(shaRef(STILL_PNG))
    expect(observed.ownFlashRef).toBe(shaRef(FLASH_PNG))
    expect(observed.effectRef).toBe(shaRef(EFFECT_PNG))
    expect(observed.rounds).toHaveLength(3)
    expect(observed.frames).toBeUndefined()
    const cbResp = JSON.parse(batch.rawReplies["extensions.osc555-flash.callbackResponse"]!)
    expect(cbResp.frames.length).toBeGreaterThan(0)

    await verifyThroughParseRun(batch, "supported")
  })

  test("finished NO: 1 s unchanged with <=40 ms gaps (incl. explicit SCStream .idle frames), own 50 ms flash before+after all 3 rounds, stores 2 PNGs only, every capturedAt stands in frames, temp dir in os.tmpdir(), passes parseObservation & parseRun", async () => {
    let helperOutDir = ""
    const { batch, storedPngs, leftoverTmp } = await runMacOsc555Batch({
      streamOpts: { osc555Flashes: [false, false, false], useIdleInRound1: true },
      onHelperOutDir: (outDir) => {
        helperOutDir = outDir
      },
    })
    expect(helperOutDir.startsWith(tmpdir())).toBe(true)
    expect(helperOutDir).not.toContain("/artifacts/")
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.status).toBe("unsupported")
    expect(storedPngs).toHaveLength(2)
    expect(batch.screenshotRefs).toEqual([shaRef(STILL_PNG), shaRef(FLASH_PNG)])

    const assertion = batch.assertions.find((a) => a.featureId === "extensions.osc555-flash")!
    expect(assertion.kind).toBe("negative")
    const observed = JSON.parse(assertion.observed)
    expect(observed.stillRef).toBe(shaRef(STILL_PNG))
    expect(observed.ownFlashRef).toBe(shaRef(FLASH_PNG))
    expect(observed.effectRef).toBeUndefined()
    expect(observed.frames).toBeUndefined()
    expect(observed.maxGapMs).toBeLessThanOrEqual(MAC_OSC555_MAX_GAP_MS)
    expect(
      observed.rounds.every(
        (r: { ownFlashBeforeSeen: boolean; ownFlashAfterSeen: boolean }) => r.ownFlashBeforeSeen && r.ownFlashAfterSeen,
      ),
    ).toBe(true)

    // Repair 3 test: every capturedAt in a finished No stands in frames (real time of round 3's last still frame,
    // never an invented ownFlash + 1).
    const cbResp = JSON.parse(batch.rawReplies["extensions.osc555-flash.callbackResponse"]!)
    expect(cbResp.frames.length).toBeGreaterThan(0)
    const frameEpochs = new Set(
      (cbResp.frames as Array<{ tMs: number }>).map((f) => Math.round(cbResp.startedAtEpochMs + f.tMs)),
    )
    const obs = batch.observations.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(obs.frames).toHaveLength(3)
    for (const frame of obs.frames!) {
      expect(frameEpochs.has(frame.capturedAt)).toBe(true)
    }
    expect(obs.frames![0]!.capturedAt).toBeLessThan(obs.frames![1]!.capturedAt)
    expect(obs.frames![1]!.capturedAt).toBeLessThan(obs.frames![2]!.capturedAt)
    // Round 3's second is several seconds after round 1's own flash, never ownFlash + 1.
    expect(obs.frames![2]!.capturedAt - obs.frames![1]!.capturedAt).toBeGreaterThan(1000)

    await verifyThroughParseRun(batch, "unsupported")
  })

  test("one still picture with the stream's own idle behind it is settled; one picture alone is not", async () => {
    const idle = await runMacOsc555Batch({ streamOpts: { oneStillThen: "idle" } })
    expect(idle.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("unsupported")
    await verifyThroughParseRun(idle.batch, "unsupported")
    const alone = await runMacOsc555Batch({ streamOpts: { oneStillThen: "nothing" } })
    const row = alone.batch.results.find((e) => e.featureId === "extensions.osc555-flash")
    expect(row?.status).toBe("probe-todo")
    expect(row?.reason).toMatch(/no settled picture during the still phase/)
  })

  test("OPEN when still phase does not settle, temp dir cleanup fails, or retained PNG cannot be read (path-free error + code)", async () => {
    const unsettled = await runMacOsc555Batch({ streamOpts: { unsettledStill: true } })
    expect(unsettled.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(unsettled.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /last two complete still pictures did not match/,
    )

    let failedTempDir = ""
    const cleanupFailed = await runMacOsc555Batch({
      onHelperOutDir: (outDir) => {
        failedTempDir = outDir
      },
      removeTempDir: (dir) => {
        rmSync(dir, { recursive: true, force: true })
        throw Object.assign(new Error(`EACCES: permission denied, rmdir '${dir}'`), { code: "EACCES" })
      },
    })
    const cleanupRow = cleanupFailed.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(cleanupRow.status).toBe("probe-todo")
    expect(cleanupRow.reason).toContain("code EACCES")
    expect(cleanupRow.reason).not.toContain(failedTempDir)
    expect(cleanupFailed.storedPngs).toEqual([])

    let missingDir = ""
    const unreadable = await runMacOsc555Batch({
      streamOpts: { missingRetainedStill: true },
      onHelperOutDir: (outDir) => {
        missingDir = outDir
      },
    })
    const unreadableRow = unreadable.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(unreadableRow.status).toBe("probe-todo")
    expect(unreadableRow.reason).toContain("code ENOENT")
    expect(unreadableRow.reason).not.toContain(missingDir)
  })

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
      const { batch, storedPngs } = await runMacOsc555Batch({ ...over, removeTempDir })
      const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
      expect(row.status).not.toMatch(/supported/)
      expect(row.reason).toContain(says)
      expect(row.reason).toContain("failed to remove capture-stream temp dir (code EACCES)")
      expect(dirs).toHaveLength(1)
      expect(row.reason).not.toContain(dirs[0]!)
      expect(row.reason).not.toContain("/private/")
      expect(storedPngs).toEqual([])
    }
    const cleaned = await runMacOsc555Batch({ throwInWait: systemError })
    const row = cleaned.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.reason).toContain("capture-stream stopped by an error (code EIO)")
    expect(row.reason).not.toContain("/private/")
  })

  test("an app that draws its window differently once it is at rest: No and Yes still get decided", async () => {
    const no = await runMacOsc555Batch({ streamOpts: { atRestAfterMs: 1000 } })
    const noRow = no.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(noRow.reason ?? "").not.toMatch(/inconclusive/)
    expect(noRow.status).toBe("unsupported")
    await verifyThroughParseRun(no.batch, "unsupported")

    const yes = await runMacOsc555Batch({
      streamOpts: { atRestAfterMs: 1000, osc555Flashes: [true, true, true], osc555Returns: [true, true, true] },
    })
    expect(yes.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!.status).toBe("supported")
    expect(yes.batch.screenshotRefs).toEqual([shaRef(STILL_PNG), shaRef(FLASH_PNG), shaRef(EFFECT_PNG)])
    await verifyThroughParseRun(yes.batch, "supported")
  })

  test("the look just after a change never counts as our own flash, nor as a flash by OSC 555", async () => {
    for (const missed of [{ missOwnFlashBeforeRound: 1 }, { missOwnFlashAfterRound: 2 }]) {
      const { batch } = await runMacOsc555Batch({ streamOpts: { atRestAfterMs: 1000, ...missed } })
      const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
      expect(row.status).toBe("probe-todo")
      expect(row.reason).toMatch(/missed our own 50 ms flash/)
    }
    // Pauses too short for this app: the change at rest falls into the second after OSC 555.
    const short = await runMacOsc555Batch({
      streamOpts: { atRestAfterMs: 1000 },
      pauses: { stillSettleMs: 150, settleMs: 200 },
    })
    const row = short.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/changed after OSC 555 without returning/)
  })

  test("OPEN on a 41 ms gap between pictures inside the 1 s OSC 555 window", async () => {
    const { batch, storedPngs } = await runMacOsc555Batch({
      streamOpts: { gapMsInRound2: 41 },
    })
    const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.status).toBe("probe-todo")
    expect(row.reason).toMatch(/gap between pictures.*limit 40 ms/)
    expect(batch.observations).toHaveLength(0)
    expect(storedPngs).toEqual([])
  })

  test("OPEN on a missed own 50 ms flash (before round 2 or after round 3)", async () => {
    const missedBefore = await runMacOsc555Batch({ streamOpts: { missOwnFlashBeforeRound: 2 } })
    const rowBefore = missedBefore.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(rowBefore.status).toBe("probe-todo")
    expect(rowBefore.reason).toMatch(/missed our own 50 ms flash before round 2/)
    expect(missedBefore.storedPngs).toEqual([])

    const missedAfter = await runMacOsc555Batch({ streamOpts: { missOwnFlashAfterRound: 3 } })
    const rowAfter = missedAfter.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(rowAfter.status).toBe("probe-todo")
    expect(rowAfter.reason).toMatch(/missed our own 50 ms flash after round 3/)
    expect(missedAfter.storedPngs).toEqual([])
  })

  test("OPEN on a stopped stream or macOS prompt, and NEVER falls back to single-picture capture", async () => {
    const fallbackCaptureCalls: string[] = []
    const stopped = await runMacOsc555Batch({
      streamOpts: {
        streamStopped: {
          permission: false,
          errorCode: -3801,
          refusal: "SCStreamError -3801 (permission declined)",
        },
      },
      capture: async (req) => {
        fallbackCaptureCalls.push(req.label)
        throw new Error("Must never fall back to single-picture capture when stream fails")
      },
    })
    expect(fallbackCaptureCalls).toEqual([])
    const rowStopped = stopped.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(rowStopped.status).toBe("probe-todo")
    expect(rowStopped.reason).toMatch(/permission absent|ended/i)
    expect(stopped.storedPngs).toEqual([])

    const prompted = await runMacOsc555Batch({
      streamOpts: {
        streamStopped: {
          permission: true,
          promptDetected: true,
          errorCode: null,
          refusal: "macOS permission prompt detected",
        },
      },
    })
    const rowPrompt = prompted.batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(rowPrompt.status).toBe("probe-todo")
    expect(rowPrompt.reason).toMatch(/macOS prompt appeared/)
  })

  test("OPEN on change after OSC 7999, decode-failed/unknown frame, unanswered CPR, late effect, partial rounds, or non-hosted env", async () => {
    const bad7999 = await runMacOsc555Batch({ streamOpts: { changeAfter7999Round: 1 } })
    expect(bad7999.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(bad7999.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.reason).toMatch(/OSC 7999/)

    const decodeFailed = await runMacOsc555Batch({ streamOpts: { injectFrameStatusInRound2: "decode-failed" } })
    expect(decodeFailed.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(decodeFailed.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /unknown or undecodable/,
    )

    const blankFrame = await runMacOsc555Batch({ streamOpts: { injectFrameStatusInRound2: "blank" } })
    expect(blankFrame.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")

    let osc555Count = 0
    const noCpr = await runMacOsc555Batch({
      dropCprAfter: (cmd) => {
        if (!cmd.includes("555")) return false
        osc555Count += 1
        return osc555Count === 2
      },
    })
    expect(noCpr.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(noCpr.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /cursor position answer/,
    )

    const lateEffect = await runMacOsc555Batch({ streamOpts: { lateEffectAfter1sRound2: true }, extraLateMs: 30 })
    expect(lateEffect.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")

    const partialRounds = await runMacOsc555Batch({
      streamOpts: { osc555Flashes: [true, false, true], osc555Returns: [true, true, true] },
    })
    expect(partialRounds.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe(
      "probe-todo",
    )

    const noReturn = await runMacOsc555Batch({
      streamOpts: { osc555Flashes: [true, true, true], osc555Returns: [true, false, true] },
    })
    expect(noReturn.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")

    const nonHosted = await runMacOsc555Batch({ env: { GITHUB_ACTIONS: "false", RUNNER_ENVIRONMENT: "self-hosted" } })
    expect(nonHosted.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.status).toBe("probe-todo")
    expect(nonHosted.batch.results.find((e) => e.featureId === "extensions.osc555-flash")?.reason).toMatch(
      /GitHub-hosted/,
    )
  })

  test("gradeMacOsc555Stream treats an idle frame after a changed frame (or before any complete frame) as NOT equal-still", () => {
    const round: MacOsc555RoundTiming = {
      round: 1,
      ownFlashBeforeStartMs: 100,
      ownFlashBeforeClearMs: 150,
      ownFlashBeforeEndMs: 350,
      osc7999SentMs: 360,
      osc7999PositionAnswered: true,
      osc7999EndMs: 660,
      osc555SentMs: 670,
      osc555PositionAnswered: true,
      osc555EndMs: 1670,
      ownFlashAfterStartMs: 1680,
      ownFlashAfterClearMs: 1730,
      ownFlashAfterEndMs: 1930,
    }
    const basePic = { ref: shaRef(STILL_PNG), pixelsSha256: STILL_SHA, tMs: 20, capturedAt: 100_020 }
    const flashPic = { ref: shaRef(FLASH_PNG), pixelsSha256: FLASH_SHA, tMs: 130, capturedAt: 100_130 }
    const verdict = gradeMacOsc555Stream({
      permission: true,
      promptDetected: false,
      streamStopped: false,
      errorCode: null,
      refusal: null,
      stillSha256: STILL_SHA,
      stillStartMs: 0,
      stillEndMs: 90,
      frames: [
        { index: 0, status: "idle", tMs: 10, displayMs: 10, receivedMs: 11, sha256: null },
        { index: 1, status: "complete", tMs: 20, displayMs: 20, receivedMs: 21, sha256: STILL_SHA },
      ],
      rounds: [round, { ...round, round: 2 }, { ...round, round: 3 }],
      stillPicture: basePic,
      ownFlashPicture: flashPic,
      effectPicture: null,
    })
    expect(verdict.outcome).toBe("open")
    expect(verdict.reason).toMatch(/unknown or undecodable/)
  })

  test("parseDarwinCaptureStreamOutput accepts valid JSON after a ready line and refuses malformed statuses", () => {
    const ok = parseDarwinCaptureStreamOutput(
      '{"ready":true,"startedAtEpochMs":1000}\n' +
        JSON.stringify({
          permission: true,
          promptDetected: false,
          streamStopped: false,
          errorCode: null,
          refusal: null,
          hostedOnly: true,
          targetWindowId: 791,
          requestedFps: 60,
          elapsedMs: 100,
          preCensusMs: 1.2,
          postCensusMs: 1.1,
          stillSha256: STILL_SHA,
          frameCount: 1,
          frames: [{ index: 0, status: "complete", tMs: 16, displayMs: 16, receivedMs: 17, sha256: STILL_SHA }],
          retained: {},
        }),
    )
    expect(ok.frameCount).toBe(1)
    expect(() =>
      parseDarwinCaptureStreamOutput(
        JSON.stringify({
          permission: true,
          promptDetected: false,
          streamStopped: false,
          errorCode: null,
          refusal: null,
          hostedOnly: true,
          targetWindowId: 791,
          requestedFps: 60,
          elapsedMs: 100,
          preCensusMs: 1.2,
          postCensusMs: 1.1,
          stillSha256: STILL_SHA,
          frameCount: 1,
          frames: [{ index: 0, status: "bogus-status", tMs: 16, displayMs: 16, receivedMs: 17, sha256: null }],
          retained: {},
        }),
      ),
    ).toThrow(/malformed/)
  })

  // Real-clock waits sum to 150 + 3 * (50 + 200 + 300 + 1000 + 50 + 200) = 5,550 ms (> Vitest's 5,000 ms default).
  test("a run with the driver's own clock is graded: its replay reads the recorded times", async () => {
    const { batch } = await runMacOsc555Batch({
      ownClock: true,
      pauses: { stillSettleMs: 150, settleMs: 200 },
    })
    const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.reason ?? "").not.toContain("Incomplete")
    expect(row.status).not.toBe("probe-invalid")
  }, 15_000)

  test("a helper that isn't known to be closed is named beside the error and a folder left behind", async () => {
    const { batch, storedPngs } = await runMacOsc555Batch({
      helperNeverCloses: true,
      throwInWait: Object.assign(new Error("EIO: write '/private/x'"), { code: "EIO" }),
      removeTempDir: (dir) => {
        rmSync(dir, { recursive: true, force: true })
        throw Object.assign(new Error(`EACCES: rmdir '${dir}'`), { code: "EACCES" })
      },
    })
    const row = batch.results.find((e) => e.featureId === "extensions.osc555-flash")!
    expect(row.status).not.toMatch(/supported/)
    expect(row.reason).toContain("code EIO")
    expect(row.reason).toContain("helper close unconfirmed")
    expect(row.reason).toContain("code EACCES")
    expect(row.reason).not.toContain("/private/")
    expect(storedPngs).toEqual([])
  })
})
