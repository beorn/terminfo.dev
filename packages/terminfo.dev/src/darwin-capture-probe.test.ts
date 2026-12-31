/**
 * @failure Cut 0 SCStream diagnostic caller (`runDarwinCaptureProbe`) either runs outside GitHub's hosted Mac,
 *   continues past `-3801` / missing permission / macOS prompt / post-census refusal instead of hard-stopping,
 *   writes any picture file or foreign stderr text into `$OUT`, emits a probe result, or fails to clean up
 *   sentinel state on error (#34529 Piece 48).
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
  type DarwinCaptureProbeHelperOutput,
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

function makeHelperOutput(overrides: Partial<DarwinCaptureProbeHelperOutput> = {}): DarwinCaptureProbeHelperOutput {
  return {
    permission: true,
    promptDetected: false,
    errorCode: null,
    refusal: null,
    hostedOnly: true,
    targetWindowId: 791,
    durationMs: 1200,
    requestedFps: 60,
    elapsedMs: 1202.4,
    preCensusMs: 1.35,
    postCensusMs: 1.18,
    frameCount: 72,
    achievedFps: 59.88,
    gapsMs: { min: 15.9, p50: 16.67, p95: 17.2, max: 19.4 },
    frameTimings: [
      { displayMs: 0, receivedMs: 16, sentinelPixels: 0 },
      { displayMs: 100, receivedMs: 118, sentinelPixels: 48 },
      { displayMs: 150, receivedMs: 168, sentinelPixels: 0 },
      { displayMs: 200, receivedMs: 222, sentinelPixels: 48 },
      { displayMs: 250, receivedMs: 270, sentinelPixels: 0 },
      { displayMs: 300, receivedMs: 319, sentinelPixels: 48 },
    ],
    ...overrides,
  }
}

describe("Piece 48 Cut 0: runDarwinCaptureProbe", () => {
  test("refuses immediately outside GitHub-hosted macOS without invoking the helper or writing files", async () => {
    const outDir = makeOutDir()
    let called = false
    const runner = (async () => {
      called = true
      return { status: 0, stdout: JSON.stringify(makeHelperOutput()), stderr: "" }
    }) satisfies DarwinCaptureProbeRunner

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

  test("records numbers only in $OUT/scstream-cut0.json (zero image files, zero probe results) and computes write-to-frame delay", async () => {
    const outDir = makeOutDir()
    let clockMs = 0
    const sentinelEvents: Array<{ readonly cycle: number; readonly on: boolean; readonly atMs: number }> = []
    let receivedArgs: readonly string[] = []

    const runner = (async (_path, args) => {
      receivedArgs = args
      return {
        status: 0,
        stdout: JSON.stringify(makeHelperOutput()),
        stderr: "",
      }
    }) satisfies DarwinCaptureProbeRunner

    const opts = {
      helperPath: "/runner/work/darwin-input-helper",
      appPid: 4242,
      windowId: 791,
      outDir,
      durationMs: 1200,
      fps: 60,
      sentinelCycles: 3,
      sentinelIntervalMs: 100,
      env: HOSTED_ENV,
      now: () => clockMs,
      sleep: async (ms: number) => {
        clockMs += ms
      },
      writeSentinel: (cycle, on) => {
        sentinelEvents.push({ cycle, on, atMs: clockMs })
      },
      runHelper: runner,
    } satisfies DarwinCaptureProbeOptions

    const summary: DarwinCaptureProbeSummary = await runDarwinCaptureProbe(opts)

    expect(receivedArgs).toEqual([
      "capture-probe",
      "4242",
      "791",
      "--duration-ms",
      "1200",
      "--fps",
      "60",
      "--sentinel-rgb",
      "255,0,255",
    ])
    expect(summary.cut).toBe("scstream-cut0")
    expect(summary.hostedOnly).toBe(true)
    expect(summary.permission).toBe(true)
    expect(summary.promptDetected).toBe(false)
    expect(summary.errorCode).toBeNull()
    expect(summary.refusal).toBeNull()
    expect(summary.frameCount).toBe(72)
    expect(summary.achievedFps).toBe(59.88)
    expect(summary.preCensusMs).toBe(1.35)
    expect(summary.postCensusMs).toBe(1.18)
    expect(summary.gapsMs).toEqual({ min: 15.9, p50: 16.67, p95: 17.2, max: 19.4 })
    expect(summary.writeToFrameMs).toEqual({ min: 18, p50: 19, p95: 22, max: 22, samples: 3 })
    expect(summary.probeResultsEmitted).toBe(0)

    // $OUT holds ONLY scstream-cut0.json — zero PNG/JPG/RAW image files written to disk
    const files = readdirSync(outDir)
    expect(files).toEqual(["scstream-cut0.json"])
    const written = JSON.parse(readFileSync(join(outDir, "scstream-cut0.json"), "utf8")) as DarwinCaptureProbeSummary
    expect(written).toEqual(summary)
    // Sentinel cleaned up (final event clears sentinel)
    expect(sentinelEvents.at(-1)?.on).toBe(false)
  })

  test("hard-stops on -3801, permission=false, macOS prompt, post-census failure, or non-zero exit (even if helper returns frames)", async () => {
    const cases: Array<{
      readonly label: string
      readonly status: number
      readonly payload: DarwinCaptureProbeHelperOutput
      readonly expectText: string
    }> = [
      {
        label: "SCStreamError -3801",
        status: 2,
        payload: makeHelperOutput({
          permission: false,
          errorCode: -3801,
          refusal: "SCStreamError -3801 (permission declined)",
          frameCount: 0,
          achievedFps: 0,
          gapsMs: null,
          frameTimings: [],
        }),
        expectText: "-3801",
      },
      {
        label: "CGPreflightScreenCaptureAccess false",
        status: 2,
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
        payload: makeHelperOutput({
          promptDetected: true,
          refusal: "macOS prompt window appeared during capture-probe; stopped without pressing anything",
        }),
        expectText: "prompt window",
      },
      {
        label: "window moved in post-census",
        status: 2,
        payload: makeHelperOutput({
          refusal: "target window moved or resized during capture-probe",
        }),
        expectText: "moved or resized",
      },
      {
        label: "non-zero exit with clean payload",
        status: 1,
        payload: makeHelperOutput(),
        expectText: "exited with status 1",
      },
      {
        label: "isolated -3801 even with status=0 and null refusal",
        status: 0,
        payload: makeHelperOutput({ errorCode: -3801, refusal: null, permission: true, promptDetected: false }),
        expectText: "-3801 (permission declined)",
      },
      {
        label: "isolated promptDetected even with status=0 and null refusal",
        status: 0,
        payload: makeHelperOutput({ promptDetected: true, refusal: null, errorCode: null, permission: true }),
        expectText: "prompt window",
      },
      {
        label: "isolated permission=false even with status=0 and null refusal",
        status: 0,
        payload: makeHelperOutput({ permission: false, refusal: null, errorCode: null, promptDetected: false }),
        expectText: "permission absent",
      },
    ]

    for (const item of cases) {
      const outDir = makeOutDir()
      const runner = (async () => ({
        status: item.status,
        stdout: JSON.stringify(item.payload),
        stderr: "foreign-stderr-secret-should-never-leak",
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
    const runner = (async () => ({
      status: 2,
      stdout: "foreign-stdout-secret-111",
      stderr: "foreign-stderr-secret-222",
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

  test("clears sentinel in finally even when writeSentinel throws mid-run", async () => {
    const sentinelStates: Array<{ readonly cycle: number; readonly on: boolean }> = []
    const runner = (async () => ({
      status: 0,
      stdout: JSON.stringify(makeHelperOutput()),
      stderr: "",
    })) satisfies DarwinCaptureProbeRunner

    await expect(
      runDarwinCaptureProbe({
        helperPath: "/runner/work/darwin-input-helper",
        appPid: 4242,
        windowId: 791,
        sentinelCycles: 2,
        sentinelIntervalMs: 10,
        env: HOSTED_ENV,
        sleep: async () => {},
        writeSentinel: (cycle, on) => {
          sentinelStates.push({ cycle, on })
          if (cycle === 0 && on) throw new Error("simulated tty write error")
        },
        runHelper: runner,
      }),
    ).rejects.toThrow("simulated tty write error")

    expect(sentinelStates.at(-1)?.on).toBe(false)
  })

  test("parseDarwinCaptureProbeOutput rejects missing fields without leaking input", () => {
    expect(() => parseDarwinCaptureProbeOutput("not-json-secret-999")).toThrow(/length 19/)
    expect(() => parseDarwinCaptureProbeOutput("{}")).toThrow(/missing required numeric\/boolean fields/)
  })
})
