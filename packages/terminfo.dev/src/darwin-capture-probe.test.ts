/**
 * @failure Cut 0 SCStream diagnostic caller (`runDarwinCaptureProbe`) either runs outside GitHub's hosted Mac,
 *   misaligns caller and helper clocks (instead of waiting for `{"ready":true,"startedAtEpochMs":...}`),
 *   shifts `displayMs` away from `startNs`, counts a stale colored frame when no clear frame came in between,
 *   reports a latency statement with fewer than 8 of 10 counted cycles, continues past `-3801` / missing
 *   permission / macOS prompt / post-census refusal, writes any image file or foreign stderr text into `$OUT`,
 *   emits a probe result, or fails to clean up sentinel state on error (#34529 Piece 48).
 * @level l1
 * @consumer Cut 0 diagnostic caller in `darwin-capture.ts` (`runDarwinCaptureProbe`).
 * @testonly none
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import {
  DarwinCaptureProbeRefusalError,
  parseDarwinCaptureProbeOutput,
  runDarwinCaptureProbe,
  type DarwinCaptureProbeFrameTiming,
  type DarwinCaptureProbeHandle,
  type DarwinCaptureProbeHelperOutput,
  type DarwinCaptureProbeHelperResult,
  type DarwinCaptureProbeOptions,
  type DarwinCaptureProbeRunner,
  type DarwinCaptureProbeSummary,
} from "./darwin-capture.ts"

const HOSTED_ENV = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
} as const

const tempDirs: string[] = []

function makeOutDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-cut0-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** Build 10 clean sentinel cycles anchored to helper `startNs` (first frame clear at `readyAtHelperMs`). */
function makeCleanCycleFrames(options: {
  readonly cycles: number
  readonly intervalMs: number
  readonly firstWriteHelperMs: number
  readonly displayLatencyMs: number
  readonly receiveLatencyMs: number
  readonly clearAfterMs?: number
  readonly omitDisplayMs?: boolean
}): DarwinCaptureProbeFrameTiming[] {
  const clearAfter = options.clearAfterMs ?? 60
  const frames: DarwinCaptureProbeFrameTiming[] = [
    // Initial complete clear frame at ready before any write.
    {
      displayMs: options.omitDisplayMs ? null : Math.max(0, options.firstWriteHelperMs - 50),
      receivedMs: Math.max(0, options.firstWriteHelperMs - 45),
      sentinelPixels: 0,
    },
  ]
  for (let i = 0; i < options.cycles; i += 1) {
    const w = options.firstWriteHelperMs + i * options.intervalMs
    frames.push({
      displayMs: options.omitDisplayMs ? null : w + options.displayLatencyMs,
      receivedMs: w + options.receiveLatencyMs,
      sentinelPixels: 48,
    })
    frames.push({
      displayMs: options.omitDisplayMs ? null : w + clearAfter,
      receivedMs: w + clearAfter + 4,
      sentinelPixels: 0,
    })
  }
  return frames
}

function makeHelperOutput(overrides: Partial<DarwinCaptureProbeHelperOutput> = {}): DarwinCaptureProbeHelperOutput {
  return {
    permission: true,
    promptDetected: false,
    errorCode: null,
    refusal: null,
    hostedOnly: true,
    targetWindowId: 791,
    durationMs: 1500,
    requestedFps: 60,
    elapsedMs: 1502.4,
    preCensusMs: 1.35,
    postCensusMs: 1.18,
    frameCount: 90,
    achievedFps: 59.9,
    gapsMs: { min: 15.9, p50: 16.67, p95: 17.2, max: 19.4 },
    frameTimings: makeCleanCycleFrames({
      cycles: 10,
      intervalMs: 100,
      firstWriteHelperMs: 120,
      displayLatencyMs: 24,
      receiveLatencyMs: 30,
    }),
    ...overrides,
  }
}

describe("Piece 48 Cut 0: runDarwinCaptureProbe", () => {
  test("refuses immediately outside GitHub-hosted macOS without invoking the helper or writing files", async () => {
    const outDir = makeOutDir()
    let called = false
    const runner = (() => ({
      cancel: () => {},
      result: (async () => {
        called = true
        return { status: 0, stdout: JSON.stringify(makeHelperOutput()), stderr: "" }
      })(),
    })) satisfies DarwinCaptureProbeRunner

    const baseOpts = {
      helperPath: "/nonexistent/darwin-input-helper",
      appPid: 4242,
      windowId: 791,
      outDir,
      runHelper: runner,
    } satisfies Omit<DarwinCaptureProbeOptions, "env">

    await expect(runDarwinCaptureProbe({ ...baseOpts, env: {} })).rejects.toThrow("GitHub-hosted macOS runner")
    await expect(
      runDarwinCaptureProbe({ ...baseOpts, env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" } }),
    ).rejects.toThrow("GitHub-hosted macOS runner")
    expect(called).toBe(false)
    expect(readdirSync(outDir)).toEqual([])
  })

  test("repair 1 & 2: helper zero 400 ms later than caller, real latency 30 ms received / 24 ms displayed -> reports exact 30 ms and 24 ms", async () => {
    const outDir = makeOutDir()
    // Caller launches helper at wall-clock epoch 10_000; helper takes 400 ms to start + pass census + SCShareableContent,
    // so helper's startNs corresponds to epoch 10_400, and its first complete frame arrives at epoch 10_420 (+20 ms).
    let wallEpochMs = 10_000
    const helperEpochZero = 10_400
    const readyWallMs = 10_420
    const writeWallTimes: number[] = []
    let receivedArgs: readonly string[] = []
    let readySentBeforeFirstWrite = false

    const runner = ((_path, args, _timeoutMs, onReady) => ({
      cancel: () => {},
      result: (async () => {
        receivedArgs = args
        // Advance wall clock by 420 ms before helper emits {"ready":true,"startedAtEpochMs":10400}.
        wallEpochMs = readyWallMs
        readySentBeforeFirstWrite = writeWallTimes.length === 0
        onReady({ ready: true, startedAtEpochMs: helperEpochZero })
        // Wait for caller's 10 sentinel cycles to finish writing before emitting final JSON.
        await Promise.resolve()
        // Each cycle i wrote at helper clock (readyWallMs - helperEpochZero) + (i+1)*100 = 20 + (i+1)*100 = 120 + i*100.
        const frames = makeCleanCycleFrames({
          cycles: 10,
          intervalMs: 100,
          firstWriteHelperMs: 120,
          displayLatencyMs: 24,
          receiveLatencyMs: 30,
        })
        const readyLine = JSON.stringify({ ready: true, startedAtEpochMs: helperEpochZero })
        const finalLine = JSON.stringify(makeHelperOutput({ frameTimings: frames }))
        return { status: 0, stdout: `${readyLine}\n${finalLine}\n`, stderr: "" }
      })(),
    })) satisfies DarwinCaptureProbeRunner

    const opts = {
      helperPath: "/runner/work/darwin-input-helper",
      appPid: 4242,
      windowId: 791,
      outDir,
      durationMs: 1500,
      fps: 60,
      sentinelCycles: 10,
      sentinelIntervalMs: 100,
      env: HOSTED_ENV,
      epochNow: () => wallEpochMs,
      sleep: async (ms: number) => {
        wallEpochMs += ms
      },
      writeSentinel: (_cycle, on) => {
        if (on) writeWallTimes.push(wallEpochMs)
      },
      runHelper: runner,
    } satisfies DarwinCaptureProbeOptions

    const summary: DarwinCaptureProbeSummary = await runDarwinCaptureProbe(opts)

    expect(readySentBeforeFirstWrite).toBe(true)
    expect(writeWallTimes).toHaveLength(10)
    expect(receivedArgs).toEqual([
      "capture-probe",
      "4242",
      "791",
      "--duration-ms",
      "1500",
      "--fps",
      "60",
      "--sentinel-rgb",
      "255,0,255",
    ])
    expect(summary.cut).toBe("scstream-cut0")
    expect(summary.hostedOnly).toBe(true)
    expect(summary.permission).toBe(true)
    expect(summary.attemptedCycles).toBe(10)
    expect(summary.countedCycles).toBe(10)
    expect(summary.droppedCycles).toBe(0)
    expect(summary.sufficientSamples).toBe(true)
    expect(summary.statement).toBe("measured")
    expect(summary.writeToDisplayedMs).toEqual({ min: 24, p50: 24, p95: 24, max: 24, samples: 10 })
    expect(summary.writeToReceivedMs).toEqual({ min: 30, p50: 30, p95: 30, max: 30, samples: 10 })
    expect(summary.probeResultsEmitted).toBe(0)

    // $OUT holds ONLY scstream-cut0.json — zero PNG/JPG/RAW image files written to disk
    expect(readdirSync(outDir)).toEqual(["scstream-cut0.json"])
    const written = JSON.parse(readFileSync(join(outDir, "scstream-cut0.json"), "utf8")) as DarwinCaptureProbeSummary
    expect(written).toEqual(summary)
  })

  test("repair 1 (@dev/43): stand-in that stays alive until cancelled is cancelled on timeout and awaited for confirmed close", async () => {
    const outDir = makeOutDir()
    let wroteAnySentinel = false
    let cancelCalled = false
    let helperClosed = false
    let resolveClose!: (res: DarwinCaptureProbeHelperResult) => void

    const runner = (() => {
      const result = new Promise<DarwinCaptureProbeHelperResult>((resolve) => {
        resolveClose = resolve
      })
      return {
        result,
        cancel: () => {
          cancelCalled = true
          // Simulate helper taking 20 ms to tear down after SIGKILL before closing.
          setTimeout(() => {
            helperClosed = true
            resolveClose({ status: null, stdout: "", stderr: "" })
          }, 20)
        },
      } satisfies DarwinCaptureProbeHandle
    }) satisfies DarwinCaptureProbeRunner

    let caught: unknown
    try {
      await runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        outDir,
        readyTimeoutMs: 25,
        closeTimeoutMs: 500,
        sentinelCycles: 10,
        env: HOSTED_ENV,
        writeSentinel: () => {
          wroteAnySentinel = true
        },
        runHelper: runner,
      })
    } catch (error) {
      caught = error
    }
    expect(cancelCalled).toBe(true)
    expect(helperClosed).toBe(true)
    expect(caught).toBeInstanceOf(DarwinCaptureProbeRefusalError)
    const err = caught as DarwinCaptureProbeRefusalError
    expect(err.message).toContain("no ready line")
    expect(err.summary.helperState).toBe("stopped")
    expect(err.summary.promptDetected).toBeNull()
    expect(wroteAnySentinel).toBe(false)
    expect(readdirSync(outDir)).toEqual(["scstream-cut0.json"])
    const written = JSON.parse(readFileSync(join(outDir, "scstream-cut0.json"), "utf8")) as DarwinCaptureProbeSummary
    expect(written.helperState).toBe("stopped")
    expect(written.promptDetected).toBeNull()
    expect(written.statement).toBe("no-statement")
    expect(written.probeResultsEmitted).toBe(0)
  })

  test("repair 1 (@dev/43): helper that stays alive even after cancel records helperState='unknown', NEVER 'stopped'", async () => {
    const outDir = makeOutDir()
    let cancelCalled = false
    let releaseLater!: (res: DarwinCaptureProbeHelperResult) => void

    const runner = (() => {
      const result = new Promise<DarwinCaptureProbeHelperResult>((resolve) => {
        releaseLater = resolve
      })
      return {
        result,
        cancel: () => {
          cancelCalled = true
          // Deliberately does NOT close within closeTimeoutMs.
        },
      } satisfies DarwinCaptureProbeHandle
    }) satisfies DarwinCaptureProbeRunner

    let caught: unknown
    try {
      await runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        outDir,
        readyTimeoutMs: 20,
        closeTimeoutMs: 35,
        sentinelCycles: 2,
        env: HOSTED_ENV,
        runHelper: runner,
      })
    } catch (error) {
      caught = error
    } finally {
      releaseLater({ status: null, stdout: "", stderr: "" })
    }

    expect(cancelCalled).toBe(true)
    expect(caught).toBeInstanceOf(DarwinCaptureProbeRefusalError)
    const err = caught as DarwinCaptureProbeRefusalError
    expect(err.summary.helperState).toBe("unknown")
    expect(err.summary.promptDetected).toBeNull()
    expect(err.summary.refusal).toContain("state unknown")
    const written = JSON.parse(readFileSync(join(outDir, "scstream-cut0.json"), "utf8")) as DarwinCaptureProbeSummary
    expect(written.helperState).toBe("unknown")
    expect(written.promptDetected).toBeNull()
  })

  test("Piece 52 (@dev/43): helper that rejects on cancel without closing records helperState='unknown', NEVER 'stopped'", async () => {
    const outDir = makeOutDir()
    let cancelCalled = false
    let rejectResult!: (err: Error) => void

    const runner = (() => {
      const result = new Promise<DarwinCaptureProbeHelperResult>((_resolve, reject) => {
        rejectResult = reject
      })
      return {
        result,
        cancel: () => {
          cancelCalled = true
          // Simulate child "error" event (e.g. failed kill) rejecting without a "close" event.
          rejectResult(new Error("kill EPERM"))
        },
      } satisfies DarwinCaptureProbeHandle
    }) satisfies DarwinCaptureProbeRunner

    let caught: unknown
    try {
      await runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        outDir,
        readyTimeoutMs: 20,
        closeTimeoutMs: 500,
        sentinelCycles: 2,
        env: HOSTED_ENV,
        runHelper: runner,
      })
    } catch (error) {
      caught = error
    }

    expect(cancelCalled).toBe(true)
    expect(caught).toBeInstanceOf(DarwinCaptureProbeRefusalError)
    const err = caught as DarwinCaptureProbeRefusalError
    expect(err.summary.helperState).toBe("unknown")
    expect(err.summary.promptDetected).toBeNull()
    expect(err.summary.refusal).toContain("state unknown")
    const written = JSON.parse(readFileSync(join(outDir, "scstream-cut0.json"), "utf8")) as DarwinCaptureProbeSummary
    expect(written.helperState).toBe("unknown")
    expect(written.promptDetected).toBeNull()
  })

  test("repair 3: stale colored frame with no intervening clear frame is dropped (never counted), and < 8 of 10 yields no-statement", async () => {
    // 1) Drop 2 cycles (8 of 10 counted) -> still measured with droppedCycles=2, never counting the stale frame's 5ms delta.
    const runWithDrops = async (droppedSet: ReadonlySet<number>) => {
      let wallEpochMs = 20_000
      const helperZero = 20_100
      const frames: DarwinCaptureProbeFrameTiming[] = [{ displayMs: 10, receivedMs: 15, sentinelPixels: 0 }]
      for (let i = 0; i < 10; i += 1) {
        const w = 120 + i * 100
        if (droppedSet.has(i)) {
          // Previous cycle's color lingered past the clear window (no clear frame before this cycle's write):
          // a stale colored frame appears 5 ms after w — must NOT be counted as 5 ms latency!
          frames.push({ displayMs: w + 4, receivedMs: w + 5, sentinelPixels: 48 })
          // Finally clears at +75 ms so the NEXT cycle can cleanly count again
          frames.push({ displayMs: w + 70, receivedMs: w + 75, sentinelPixels: 0 })
        } else {
          frames.push({ displayMs: w + 25, receivedMs: w + 30, sentinelPixels: 48 })
          // Only emit a clear frame after cycle i if cycle i+1 is NOT testing a missing clear
          if (!droppedSet.has(i + 1)) {
            frames.push({ displayMs: w + 60, receivedMs: w + 64, sentinelPixels: 0 })
          }
        }
      }

      const runner = ((_p, _a, _t, onReady) => ({
        cancel: () => {},
        result: (async () => {
          wallEpochMs = 20_120
          onReady({ ready: true, startedAtEpochMs: helperZero })
          return { status: 0, stdout: JSON.stringify(makeHelperOutput({ frameTimings: frames })), stderr: "" }
        })(),
      })) satisfies DarwinCaptureProbeRunner

      return runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        sentinelCycles: 10,
        sentinelIntervalMs: 100,
        env: HOSTED_ENV,
        epochNow: () => wallEpochMs,
        sleep: async (ms: number) => {
          wallEpochMs += ms
        },
        writeSentinel: () => {},
        runHelper: runner,
      })
    }

    const eightOfTen = await runWithDrops(new Set([2, 6]))
    expect(eightOfTen.attemptedCycles).toBe(10)
    expect(eightOfTen.countedCycles).toBe(8)
    expect(eightOfTen.droppedCycles).toBe(2)
    expect(eightOfTen.sufficientSamples).toBe(true)
    expect(eightOfTen.statement).toBe("measured")
    // Crucially, stale 5ms frames were NEVER counted — min stayed 30ms / 25ms!
    expect(eightOfTen.writeToReceivedMs).toEqual({ min: 30, p50: 30, p95: 30, max: 30, samples: 8 })
    expect(eightOfTen.writeToDisplayedMs).toEqual({ min: 25, p50: 25, p95: 25, max: 25, samples: 8 })

    // 2) Drop 3 cycles (7 of 10 counted < 8) -> statement="no-statement", latencies withheld (null)
    const sevenOfTen = await runWithDrops(new Set([2, 5, 8]))
    expect(sevenOfTen.attemptedCycles).toBe(10)
    expect(sevenOfTen.countedCycles).toBe(7)
    expect(sevenOfTen.droppedCycles).toBe(3)
    expect(sevenOfTen.sufficientSamples).toBe(false)
    expect(sevenOfTen.statement).toBe("no-statement")
    expect(sevenOfTen.writeToReceivedMs).toBeNull()
    expect(sevenOfTen.writeToDisplayedMs).toBeNull()
  })

  test("repair 2: null displayMs never silently substitutes receivedMs", async () => {
    let wallEpochMs = 30_000
    const helperZero = 30_100
    const frames = makeCleanCycleFrames({
      cycles: 10,
      intervalMs: 100,
      firstWriteHelperMs: 120,
      displayLatencyMs: 24,
      receiveLatencyMs: 30,
      omitDisplayMs: true,
    })
    const runner = ((_p, _a, _t, onReady) => ({
      cancel: () => {},
      result: (async () => {
        wallEpochMs = 30_120
        onReady({ ready: true, startedAtEpochMs: helperZero })
        return { status: 0, stdout: JSON.stringify(makeHelperOutput({ frameTimings: frames })), stderr: "" }
      })(),
    })) satisfies DarwinCaptureProbeRunner

    const summary = await runDarwinCaptureProbe({
      helperPath: "/runner/work/darwin-input-helper",
      appPid: 4242,
      windowId: 791,
      sentinelCycles: 10,
      sentinelIntervalMs: 100,
      env: HOSTED_ENV,
      epochNow: () => wallEpochMs,
      sleep: async (ms: number) => {
        wallEpochMs += ms
      },
      writeSentinel: () => {},
      runHelper: runner,
    })
    expect(summary.statement).toBe("measured")
    expect(summary.writeToReceivedMs).toEqual({ min: 30, p50: 30, p95: 30, max: 30, samples: 10 })
    expect(summary.writeToDisplayedMs).toBeNull()
  })

  test("hard-stops on -3801, permission=false, macOS prompt, post-census failure, missing ready, or non-zero exit", async () => {
    const cases: Array<{
      readonly label: string
      readonly status: number
      readonly emitReady: boolean
      readonly payload: DarwinCaptureProbeHelperOutput
      readonly expectText: string
    }> = [
      {
        label: "SCStreamError -3801",
        status: 2,
        emitReady: false,
        payload: makeHelperOutput({
          permission: false,
          errorCode: -3801,
          refusal: "SCStreamError -3801 (permission declined)",
          frameCount: 0,
          achievedFps: 0,
          gapsMs: null,
          frameTimings: [],
        }),
        expectText: "-3801 (permission declined)",
      },
      {
        label: "CGPreflightScreenCaptureAccess false",
        status: 2,
        emitReady: false,
        payload: makeHelperOutput({
          permission: false,
          refusal: "CGPreflightScreenCaptureAccess returned false",
          frameCount: 0,
          achievedFps: 0,
          gapsMs: null,
          frameTimings: [],
        }),
        expectText: "CGPreflightScreenCaptureAccess",
      },
      {
        label: "macOS prompt detected mid-run",
        status: 2,
        emitReady: true,
        payload: makeHelperOutput({
          promptDetected: true,
          refusal: "macOS prompt window appeared during capture-probe; stopped without pressing anything",
        }),
        expectText: "prompt window",
      },
      {
        label: "window moved in post-census",
        status: 2,
        emitReady: true,
        payload: makeHelperOutput({
          refusal: "target window moved or resized during capture-probe",
        }),
        expectText: "moved or resized",
      },
      {
        label: "non-zero exit with clean payload",
        status: 1,
        emitReady: true,
        payload: makeHelperOutput(),
        expectText: "exited with status 1",
      },
      {
        label: "isolated -3801 even with status=0 and null refusal",
        status: 0,
        emitReady: true,
        payload: makeHelperOutput({ errorCode: -3801, refusal: null, permission: true, promptDetected: false }),
        expectText: "-3801 (permission declined)",
      },
      {
        label: "isolated promptDetected even with status=0 and null refusal",
        status: 0,
        emitReady: true,
        payload: makeHelperOutput({ promptDetected: true, refusal: null, errorCode: null, permission: true }),
        expectText: "prompt window",
      },
      {
        label: "isolated permission=false even with status=0 and null refusal",
        status: 0,
        emitReady: true,
        payload: makeHelperOutput({ permission: false, refusal: null, errorCode: null, promptDetected: false }),
        expectText: "permission absent",
      },
      {
        label: "mid-run overlap + stopCapture failure",
        status: 2,
        emitReady: true,
        payload: makeHelperOutput({
          errorCode: -3808,
          refusal: "non-owned window overlapped target window; SCStream stopCapture failed (code -3808)",
        }),
        expectText: "stopCapture failed",
      },
      {
        label: "SCStream stopCapture timed out",
        status: 2,
        emitReady: true,
        payload: makeHelperOutput({
          refusal: "SCStream stopCapture timed out",
        }),
        expectText: "stopCapture timed out",
      },
      {
        label: "clean exit without emitting ready line",
        status: 0,
        emitReady: false,
        payload: makeHelperOutput(),
        expectText: "without emitting a ready line",
      },
    ]

    for (const item of cases) {
      const outDir = makeOutDir()
      const runner = ((_p, _a, _t, onReady) => ({
        cancel: () => {},
        result: (async () => {
          if (item.emitReady) onReady({ ready: true, startedAtEpochMs: 10_000 })
          return {
            status: item.status,
            stdout: JSON.stringify(item.payload),
            stderr: "foreign-stderr-secret-should-never-leak",
          }
        })(),
      })) satisfies DarwinCaptureProbeRunner

      let caught: unknown
      try {
        await runDarwinCaptureProbe({
          helperPath: "/runner/work/darwin-input-helper",
          appPid: 4242,
          windowId: 791,
          outDir,
          env: HOSTED_ENV,
          runHelper: runner,
        })
      } catch (error) {
        caught = error
      }
      expect(caught, item.label).toBeInstanceOf(DarwinCaptureProbeRefusalError)
      const err = caught as DarwinCaptureProbeRefusalError
      expect(err.message).toContain(item.expectText)
      expect(err.message).not.toContain("foreign-stderr-secret-should-never-leak")
      expect(err.summary.probeResultsEmitted).toBe(0)

      // Refusal JSON written to $OUT has ONLY numbers/booleans/static refusal — zero images, zero foreign stderr
      expect(readdirSync(outDir)).toEqual(["scstream-cut0.json"])
      const raw = readFileSync(join(outDir, "scstream-cut0.json"), "utf8")
      expect(raw).not.toContain("foreign-stderr-secret-should-never-leak")
    }
  })

  test("non-JSON helper output hard-stops without leaking raw stdout or stderr and cleans up sentinel on error", async () => {
    const outDir = makeOutDir()
    const sentinelStates: boolean[] = []
    const runner = ((_p, _a, _t, onReady) => ({
      cancel: () => {},
      result: (async () => {
        onReady({ ready: true, startedAtEpochMs: 10_000 })
        return {
          status: 2,
          stdout: "foreign-stdout-secret-111",
          stderr: "foreign-stderr-secret-222",
        }
      })(),
    })) satisfies DarwinCaptureProbeRunner

    let caught: unknown
    try {
      await runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        outDir,
        sentinelCycles: 2,
        sentinelIntervalMs: 10,
        env: HOSTED_ENV,
        epochNow: () => 10_050,
        sleep: async () => {},
        writeSentinel: (_cycle, on) => {
          sentinelStates.push(on)
        },
        runHelper: runner,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DarwinCaptureProbeRefusalError)
    const err = caught as DarwinCaptureProbeRefusalError
    expect(err.message).toContain("stderrLength=")
    expect(err.message).not.toContain("foreign-stdout-secret-111")
    expect(err.message).not.toContain("foreign-stderr-secret-222")
    expect(sentinelStates.at(-1)).toBe(false)
    const raw = readFileSync(join(outDir, "scstream-cut0.json"), "utf8")
    expect(raw).not.toContain("foreign-stdout-secret-111")
    expect(raw).not.toContain("foreign-stderr-secret-222")
  })

  test("clears sentinel and cancels helper in finally even when writeSentinel throws mid-run", async () => {
    const sentinelStates: Array<{ readonly cycle: number; readonly on: boolean }> = []
    let cancelCalled = false
    let resolveHelper!: (res: DarwinCaptureProbeHelperResult) => void
    const runner = ((_p, _a, _t, onReady) => ({
      cancel: () => {
        cancelCalled = true
        resolveHelper({ status: null, stdout: "", stderr: "" })
      },
      result: new Promise<DarwinCaptureProbeHelperResult>((resolve) => {
        resolveHelper = resolve
        queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: 10_000 }))
      }),
    })) satisfies DarwinCaptureProbeRunner

    await expect(
      runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        sentinelCycles: 2,
        sentinelIntervalMs: 10,
        closeTimeoutMs: 500,
        env: HOSTED_ENV,
        epochNow: () => 10_050,
        sleep: async () => {},
        writeSentinel: (cycle, on) => {
          sentinelStates.push({ cycle, on })
          if (cycle === 0 && on) throw new Error("simulated tty write error")
        },
        runHelper: runner,
      }),
    ).rejects.toThrow("simulated tty write error")

    expect(cancelCalled).toBe(true)
    expect(sentinelStates.at(-1)?.on).toBe(false)
  })

  test("parseDarwinCaptureProbeOutput skips ready line and rejects missing fields without leaking input", () => {
    const twoLines = `${JSON.stringify({ ready: true, startedAtEpochMs: 12345 })}\n${JSON.stringify(makeHelperOutput())}\n`
    expect(parseDarwinCaptureProbeOutput(twoLines).frameCount).toBe(90)
    expect(() => parseDarwinCaptureProbeOutput("not-json-secret-999")).toThrow(/length 19/)
    expect(() => parseDarwinCaptureProbeOutput("{}")).toThrow(/missing required numeric\/boolean fields/)
  })
})
