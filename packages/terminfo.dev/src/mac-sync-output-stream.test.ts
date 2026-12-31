/**
 * @failure Fast macOS `SCStream` probing for `modes.synchronized-output` (mode 2026; #34529 Piece 67 — Terminal & Warp,
 *   including CHANGED rules 1a–1e and 4') either:
 *   - fails to grade finished Yes (T > 100 or over 1,000, wait = min(300, T/2) >= 2x slowest control, >= 3 held frames,
 *     release >= 40 ms before T) or finished No (T <= 100, <= 100 ms in all 3 rounds, gap <= 40 ms, DECRPM doesn't name 2026)
 *     passing `parseObservation` and `parseRun`,
 *   - fails to grade self-release at T = 160 ms with end at 80 ms (marker at 110 ms = Yes; marker only at 160 ms = Open),
 *   - fails to stay Open on a marker at 101 ms, a 41 ms gap, a round that disagrees, no picture in the held time,
 *     slowest control > wait/2 ("lets go too soon to tell"), missing DECRPM end marker, DECRPM naming mode 2026 on No,
 *     decode-failed frame, unanswered CPR, temp dir cleanup failure, or stopped stream / macOS prompt,
 *   - stores duplicate frames in `assertions[].observed` or invents `capturedAt` not present in `frames`, OR
 *   - falls back to single-picture capture when the stream fails.
 * @level l1
 * @consumer `runProbeBatch`, `helpers.ts`, `macSyncOutputStreamResult`, `gradeMacSyncOutputStream`,
 *   `createDarwinSyncOutputStreamDriver`, `parseDarwinCaptureStreamOutput`, and `@terminfo/run-parser`.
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
  MAC_SYNC_OUTPUT_MAX_GAP_MS,
  gradeMacSyncOutputStream,
  type MacSmoothScrollDecrpmPs,
  type MacSmoothScrollFrameSummary,
  type MacStreamFrameStatus,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import { createDarwinSyncOutputStreamDriver, type DarwinCaptureStreamRunner } from "./darwin-capture.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const originalWrite = process.stdout.write
const MARKER_Y = 48
const BLANK_SHA = "0".repeat(64)
const MARKER_SHA = "1".repeat(64)
const BLANK_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-sync-blank", "utf8")
const CONTROL_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-sync-control", "utf8")
const HELD_BLANK_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-sync-held-blank", "utf8")
const HELD_SHOWN_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-sync-held-shown", "utf8")
const RELEASED_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452-sync-released", "utf8")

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
    at: "2026-12-31T20:50:00.000Z",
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
    dropDecrpmEndMarker?: boolean
    dropCprOnCall?: number
    /** Called for each cursor question with the time mode 2026 has been on; a real Warp answers only after it lets go. */
    onCursorQuestion?: (modeOn: boolean) => void
    onModeOn?: () => void
  } = {},
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "disposable",
    scope: "process",
  })
  const written = options.written ?? []
  let cprCalls = 0
  let modeOn = false
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    written.push(text)
    if (text.includes("\x1b[?2026h")) {
      modeOn = true
      options.onModeOn?.()
    }
    if (text.includes("\x1b[?2026l")) modeOn = false
    if (text.includes("\x1b[?2026$p")) {
      if (options.dropDecrpmEndMarker) return true
      const ps = options.decrpmSnapshot === undefined ? 0 : options.decrpmSnapshot
      const reply = ps === null ? "\x1b[?64;1c" : `\x1b[?2026;${ps}$y\x1b[?64;1c`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    } else if (text.includes("\x1b[5n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[0n")))
    } else if (text.includes("\x1b[6n")) {
      cprCalls += 1
      options.onCursorQuestion?.(modeOn)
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

interface SyntheticSyncOptions {
  /** Self-release time T (ms from paint) during the 1,000 ms long hold; null = never shows ("over 1,000"). */
  probeSelfReleaseMs: number | null
  /** Control paint latency (ms after write) in each round (default 30 ms). */
  controlLatencyMs?: number
  /**
   * When marker appears during HELD in each round (ms from held paint sent), or null if held stays blank.
   * Default: if probeSelfReleaseMs !== null && probeSelfReleaseMs <= 100 -> [probeSelfReleaseMs, ...], else [null, null, null].
   */
  heldMarkerAtMs?: readonly [number | null, number | null, number | null]
  /**
   * Delay after CSI ? 2026 l when the released marker shows (ms from releaseSentMs), default 30 ms.
   * Can also specify `releaseAtFromPaintMs` to simulate an app that ignores CSI ? 2026 l and only paints at T!
   */
  releaseDelayMs?: number
  releaseAtFromPaintMs?: number
  /** Inject an explicit gap (ms) before the held marker appears in round 2 (e.g. 41 ms). */
  gapMsInHeldRound2?: number
  /** Emit zero frames during the held window of round 2. */
  noFramesInHeldRound2?: boolean
  /** Inject a non-complete/non-idle frame status during round 2 held. */
  injectBadStatus?: MacStreamFrameStatus
  /** Use explicit `.idle` frames during held (proves VS Code / slow-app idle settling works). */
  useIdleInHeld?: boolean
  /** Simulate stopped stream or macOS prompt. */
  streamStopped?: { errorCode?: number | null; refusal: string; promptDetected?: boolean; permission?: boolean }
}

/**
 * In-memory fake helper matching `darwin-input-helper capture-stream`'s live wire protocol:
 * emits `ready`, tracks `sync-probe` / `probe-query` live against the virtual clock,
 * writes retained candidate PNGs for `sync-blank`, `sync-control`, `sync-held`, `sync-released`,
 * and outputs the final JSON summary on `stop`.
 */
function makeSyntheticSyncHelper(clock: { now: number }, opts: SyntheticSyncOptions): DarwinCaptureStreamRunner {
  const controlLat = opts.controlLatencyMs ?? 30
  const releaseDelay = opts.releaseDelayMs ?? 30
  const defaultHeld: readonly [number | null, number | null, number | null] =
    opts.probeSelfReleaseMs !== null && opts.probeSelfReleaseMs <= 100
      ? [opts.probeSelfReleaseMs, opts.probeSelfReleaseMs, opts.probeSelfReleaseMs]
      : [null, null, null]
  const heldAt = opts.heldMarkerAtMs ?? defaultHeld

  return (_helperPath, args, _timeoutMs, onReady, onProbeMarker) => {
    const outDir = args[args.indexOf("--out-dir") + 1]!
    const zero = clock.now
    let probeMarkTMs: number | null = null
    let resolveStop!: () => void
    const stopped = new Promise<void>((resolve) => {
      resolveStop = resolve
    })

    // Record exact write timeline by intercepting marks AND clock timestamps.
    // To reconstruct every round's exact control/held/release/clear spans even for rounds 2 & 3 (where mark is "idle"),
    // we record every write event via the `events` array passed in? Better: observe `written` OR record `mark` transitions!
    // Notice `macSyncOutputStreamResult` sends `mark("sync-blank")`, `mark("idle")`, `mark("sync-probe")`, `mark("idle")`,
    // and then per round calls `mark("sync-control"|"idle")`, `mark("idle")`, `mark("sync-held"|"idle")`, `mark("sync-released"|"idle")`, `mark("idle")`!
    // Wait: every `mark` call IS sent at every phase boundary, even when the phase is `"idle"`!
    const markEvents: Array<{ phase: string; tMs: number }> = []

    queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: zero }))

    const writeLine = (line: string) => {
      if (line === "stop") {
        resolveStop()
        return
      }
      if (line === "probe-query") {
        const answer =
          opts.probeSelfReleaseMs === null || probeMarkTMs === null
            ? null
            : Math.round((probeMarkTMs + opts.probeSelfReleaseMs) * 100) / 100
        queueMicrotask(() => onProbeMarker?.(answer))
        return
      }
      if (line.startsWith("mark ")) {
        const phase = line.slice(5).trim()
        const tMs = Math.round((clock.now - zero) * 100) / 100
        if (phase === "sync-probe") probeMarkTMs = tMs
        markEvents.push({ phase, tMs })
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

      // The mark sequence emitted by macSyncOutputStreamResult is strictly deterministic:
      // 0: sync-blank
      // 1: idle (gap before sync-probe; span 0)
      // 2: sync-probe (1000 ms long hold)
      // 3: idle (probe clear, 150 ms)
      // Then 3 rounds of 5 marks each (round 1 control-first, round 2 held-first, round 3 control-first):
      //   control-first: [control, control-clear(idle), held, released, held-clear(idle)]
      //   held-first:    [held, released, held-clear(idle), control, control-clear(idle)]
      // Final mark: idle at end.
      const totalEndMs = Math.round((clock.now - zero) * 100) / 100
      const spanOf = (idx: number) => {
        const cur = markEvents[idx]!
        const nextT = idx + 1 < markEvents.length ? markEvents[idx + 1]!.tMs : totalEndMs
        return { start: cur.tMs, end: nextT, span: Math.max(0, nextT - cur.tMs) }
      }

      // 0: sync-blank
      {
        const { start, span } = spanOf(0)
        for (let dt = 10; dt < span; dt += 16) {
          pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
          saveCandidate("sync-blank", BLANK_PNG, BLANK_SHA, frames.length - 1, start + dt)
        }
      }

      // 2: sync-probe (1,000 ms long hold)
      {
        const { start, span } = spanOf(2)
        if (opts.probeSelfReleaseMs === null) {
          for (let dt = 16; dt < span; dt += 16) {
            pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
          }
        } else {
          for (let dt = 16; dt < opts.probeSelfReleaseMs && dt < span; dt += 16) {
            pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
          }
          if (opts.probeSelfReleaseMs <= span) {
            pushFrame(start + opts.probeSelfReleaseMs, "complete", MARKER_SHA, MARKER_Y, 120)
            for (let dt = opts.probeSelfReleaseMs + 16; dt < span; dt += 16) {
              pushFrame(start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
            }
          }
        }
      }

      // 3: probe clear (back to blank)
      {
        const { start, span } = spanOf(3)
        for (let dt = 16; dt < span; dt += 16) {
          pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
        }
      }

      const emitControl = (idx: number, retainSlot: boolean) => {
        const { start, span } = spanOf(idx)
        for (let dt = 10; dt < controlLat && dt < span; dt += 16) {
          pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
        }
        for (let dt = controlLat; dt < span; dt += 16) {
          pushFrame(start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
          if (retainSlot) saveCandidate("sync-control", CONTROL_PNG, MARKER_SHA, frames.length - 1, start + dt)
        }
      }
      const emitClear = (idx: number) => {
        const { start, span } = spanOf(idx)
        for (let dt = 16; dt < span; dt += 16) {
          pushFrame(start + dt, "complete", BLANK_SHA, null, 0)
        }
      }
      const emitHeldAndRelease = (heldIdx: number, relIdx: number, roundNum: number, retainSlots: boolean) => {
        const held = spanOf(heldIdx)
        const rel = spanOf(relIdx)
        const markerAt = heldAt[roundNum - 1]!

        if (opts.noFramesInHeldRound2 && roundNum === 2) {
          // Emit zero frames inside held window!
        } else if (markerAt === null) {
          let emittedComplete = false
          for (let dt = 12; dt < held.span; dt += 16) {
            if (opts.injectBadStatus && roundNum === 2 && dt >= 28 && dt < 44) {
              pushFrame(held.start + dt, opts.injectBadStatus, null, null, null)
              continue
            }
            if (opts.useIdleInHeld && emittedComplete) {
              pushFrame(held.start + dt, "idle", null, null, null)
            } else {
              pushFrame(held.start + dt, "complete", BLANK_SHA, null, 0)
              emittedComplete = true
              if (retainSlots) saveCandidate("sync-held", HELD_BLANK_PNG, BLANK_SHA, frames.length - 1, held.start + dt)
            }
          }
        } else {
          // Marker appears inside held at `markerAt` ms.
          if (opts.gapMsInHeldRound2 !== undefined && roundNum === 2) {
            // Frame at dt = 4 ms, then jump straight to `4 + gapMs` so the gap is `gapMsInHeldRound2`!
            const preDt = 4
            pushFrame(held.start + preDt, "complete", BLANK_SHA, null, 0)
            const hitDt = preDt + opts.gapMsInHeldRound2
            pushFrame(held.start + hitDt, "complete", MARKER_SHA, MARKER_Y, 120)
            for (let dt = hitDt + 16; dt < held.span; dt += 16) {
              pushFrame(held.start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
            }
          } else {
            // Emit dense blank frames up to markerAt so max gap <= 16 ms unless markerAt itself is tested.
            for (let dt = 16; dt < markerAt && dt < held.span; dt += 16) {
              pushFrame(held.start + dt, "complete", BLANK_SHA, null, 0)
            }
            if (markerAt <= held.span) {
              pushFrame(held.start + markerAt, "complete", MARKER_SHA, MARKER_Y, 120)
              if (retainSlots) {
                saveCandidate("sync-held", HELD_SHOWN_PNG, MARKER_SHA, frames.length - 1, held.start + markerAt)
              }
              for (let dt = markerAt + 16; dt < held.span; dt += 16) {
                pushFrame(held.start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
                if (retainSlots) {
                  saveCandidate("sync-held", HELD_SHOWN_PNG, MARKER_SHA, frames.length - 1, held.start + dt)
                }
              }
            }
          }
        }

        // Release phase:
        const targetRelDt =
          opts.releaseAtFromPaintMs !== undefined ? Math.max(8, opts.releaseAtFromPaintMs - held.span) : releaseDelay
        for (let dt = 12; dt < targetRelDt && dt < rel.span; dt += 16) {
          if (markerAt !== null) {
            pushFrame(rel.start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
          } else {
            pushFrame(rel.start + dt, "complete", BLANK_SHA, null, 0)
          }
        }
        for (let dt = targetRelDt; dt < rel.span; dt += 16) {
          pushFrame(rel.start + dt, "complete", MARKER_SHA, MARKER_Y, 120)
          if (retainSlots) saveCandidate("sync-released", RELEASED_PNG, MARKER_SHA, frames.length - 1, rel.start + dt)
        }
      }

      // Round 1 (control-first): marks 4..8
      emitControl(4, true)
      emitClear(5)
      emitHeldAndRelease(6, 7, 1, true)
      emitClear(8)

      // Round 2 (held-first): marks 9..13
      emitHeldAndRelease(9, 10, 2, false)
      emitClear(11)
      emitControl(12, false)
      emitClear(13)

      // Round 3 (control-first): marks 14..18
      emitControl(14, false)
      emitClear(15)
      emitHeldAndRelease(16, 17, 3, false)
      emitClear(18)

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
          elapsedMs: totalEndMs,
          preCensusMs: 1.0,
          postCensusMs: 1.0,
          stillSha256: null,
          beforeY: null,
          afterY: null,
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

async function runMacSyncBatch(options: {
  appId?: "terminal-app" | "warp"
  streamOpts: SyntheticSyncOptions
  decrpmSnapshot?: MacSmoothScrollDecrpmPs | null
  dropDecrpmEndMarker?: boolean
  dropCprOnCall?: number
  /** The app answers nothing while mode 2026 is on until it lets go by itself after this time, as Warp does. */
  silentInModeForMs?: number
  env?: Record<string, string | undefined>
  capture?: ProbeCapture
  throwInWait?: Error
  /** The driver's own clock and waiting, as in a real run. */
  ownClock?: boolean
  /** The helper is cancelled and never reports its end. */
  helperNeverCloses?: boolean
  removeTempDir?: (dir: string) => void
  onHelperOutDir?: (outDir: string) => void
}) {
  const appId = options.appId ?? "warp"
  const dir = mkdtempSync(join(tmpdir(), "terminfo-mac-sync-"))
  const captureDirectory = join(dir, "artifacts")
  mkdirSync(captureDirectory, { recursive: true })
  const clock = options.ownClock
    ? {
        get now() {
          return Date.now()
        },
        set now(_passed: number) {},
      }
    : { now: 500_000 }
  let modeOnAt = 0
  const written = stubOwnedMacTty({
    decrpmSnapshot: options.decrpmSnapshot,
    dropDecrpmEndMarker: options.dropDecrpmEndMarker,
    dropCprOnCall: options.dropCprOnCall,
    ...(options.silentInModeForMs !== undefined && {
      onModeOn: () => {
        modeOnAt = clock.now
      },
      onCursorQuestion: (modeOn: boolean) => {
        if (modeOn) clock.now = Math.max(clock.now, modeOnAt + options.silentInModeForMs!)
      },
    }),
  })
  const baseHelper = makeSyntheticSyncHelper(clock, options.streamOpts)
  const driver = createDarwinSyncOutputStreamDriver({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 4242,
    windowId: 791,
    captureDirectory,
    onRetained: () => {},
    appLabel: appId === "warp" ? "Warp" : "Terminal",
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
    runHelper: (helperPath, args, timeoutMs, onReady, onProbeMarker) => {
      const idx = args.indexOf("--out-dir")
      if (idx >= 0) options.onHelperOutDir?.(args[idx + 1]!)
      const helper = baseHelper(helperPath, args, timeoutMs, onReady, onProbeMarker)
      if (!options.helperNeverCloses) return helper
      helper.result.catch(() => {})
      return { ...helper, cancel: () => {}, result: new Promise(() => {}) }
    },
  })
  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os"> = {
    kind: "term",
    id: appId,
    version: appId === "warp" ? "0.2026" : "2.15",
    os: "macos",
  }
  const batch = await runProbeBatch({
    ids: ["modes.synchronized-output"],
    subject,
    askReader: true,
    ownedTerminal: ownedGeometry(),
    captureRunId: "67000000000000000000000000006700",
    macSyncOutputStream: driver,
    ...(options.capture && { capture: options.capture }),
  })
  const storedPngs = readdirSync(captureDirectory).filter((f) => f.endsWith(".png"))
  const leftoverTmp = readdirSync(captureDirectory).filter((f) => f.startsWith(".scstream-tmp-"))
  rmSync(dir, { recursive: true, force: true })
  return { batch, written, storedPngs, leftoverTmp }
}

async function verifyThroughParseRun(
  batch: Awaited<ReturnType<typeof runProbeBatch>>,
  appId: "terminal-app" | "warp",
  expectedStatus: "supported" | "unsupported",
) {
  const obs = batch.observations.find((e) => e.featureId === "modes.synchronized-output")!
  expect(obs).toBeDefined()
  const parsedObs = parseObservation(
    JSON.parse(JSON.stringify(obs)),
    "mac-sync-output-stream",
    new Set(["modes.synchronized-output"]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "modes.synchronized-output"))),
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
    runId: "67000000000000000000000000006700",
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "a".repeat(40),
    intendedSubject: {
      kind: "term" as const,
      id: appId,
      version: appId === "warp" ? "0.2026" : "2.15",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    subject: {
      kind: "term" as const,
      id: appId,
      version: appId === "warp" ? "0.2026" : "2.15",
      os: "macos",
      osVersion: "15.4",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "verified" as const,
    measuredAt: "2026-12-31T20:50:00.000Z",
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
    "mac-sync-output-stream.json",
    JSON.stringify(runDocument),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  expect(loaded.results?.find((entry) => entry.featureId === "modes.synchronized-output")?.status).toBe(expectedStatus)
}

describe("macOS fast SCStream for modes.synchronized-output (#34529 Piece 67)", () => {
  test("finished YES (T over 1,000 ms, wait 300 ms, round 2 held-first, idle frames accepted): stores 4 PNGs, real capturedAt in frames, passes parseObservation & parseRun", async () => {
    let helperOutDir = ""
    const { batch, written, storedPngs, leftoverTmp } = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: null, controlLatencyMs: 30, useIdleInHeld: true },
      decrpmSnapshot: 2,
      onHelperOutDir: (d) => {
        helperOutDir = d
      },
      capture: async () => {
        throw new Error("Single-picture capture must not run when macSyncOutputStream is active")
      },
    })
    expect(helperOutDir.startsWith(tmpdir())).toBe(true)
    expect(helperOutDir).not.toContain("/artifacts/")
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})
    expect(written.join("").endsWith("\x1b[?2026l\x1b[0m\x1b[2J\x1b[H\x1b[?25h")).toBe(true)
    expect(ALL_PROBES.find((p) => p.id === "modes.synchronized-output")?.termNeedsGeometry).toBeUndefined()

    const row = batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(row.status).toBe("supported")
    expect(storedPngs).toHaveLength(4)
    expect(batch.screenshotRefs).toEqual([
      shaRef(BLANK_PNG),
      shaRef(CONTROL_PNG),
      shaRef(HELD_BLANK_PNG),
      shaRef(RELEASED_PNG),
    ])

    const assertion = batch.assertions.find((a) => a.featureId === "modes.synchronized-output")!
    expect(assertion.kind).toBe("positive")
    const observed = JSON.parse(assertion.observed)
    expect(observed.frames).toBeUndefined()
    expect(observed.selfReleaseLabel).toBe("over 1,000")
    expect(observed.roundHeldWaitMs).toBe(300)
    expect(observed.rounds.map((r: { heldFirst: boolean }) => r.heldFirst)).toEqual([false, true, false])

    const cbResp = JSON.parse(batch.rawReplies["modes.synchronized-output.callbackResponse"]!)
    expect(cbResp.frames.length).toBeGreaterThan(0)
    const frameEpochs = new Set(
      (cbResp.frames as Array<{ tMs: number }>).map((f) => Math.round(cbResp.startedAtEpochMs + f.tMs)),
    )
    const obs = batch.observations.find((e) => e.featureId === "modes.synchronized-output")!
    for (const frame of obs.frames!) {
      expect(frameEpochs.has(frame.capturedAt)).toBe(true)
    }
    for (let i = 1; i < obs.frames!.length; i += 1) {
      expect(obs.frames![i - 1]!.capturedAt).toBeLessThan(obs.frames![i]!.capturedAt)
    }

    await verifyThroughParseRun(batch, "warp", "supported")
  })

  test("finished NO (Terminal.app: T = 40 ms <= 100 ms, all 3 rounds show <= 100 ms with gap <= 40 ms, DECRPM null + end marker): stores 3 PNGs, real capturedAt in frames, passes parseObservation & parseRun", async () => {
    const { batch, storedPngs, leftoverTmp } = await runMacSyncBatch({
      appId: "terminal-app",
      streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40 },
      decrpmSnapshot: null,
    })
    expect(leftoverTmp).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    const row = batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(row.status).toBe("unsupported")
    expect(storedPngs).toHaveLength(3)
    expect(batch.screenshotRefs).toEqual([shaRef(BLANK_PNG), shaRef(CONTROL_PNG), shaRef(HELD_SHOWN_PNG)])

    const assertion = batch.assertions.find((a) => a.featureId === "modes.synchronized-output")!
    expect(assertion.kind).toBe("negative")
    const observed = JSON.parse(assertion.observed)
    expect(observed.frames).toBeUndefined()
    expect(observed.selfReleaseProbeMs).toBe(40)
    expect(observed.selfReleaseNote).toContain("Terminal shows held output after about 40 ms even without the end.")
    expect(observed.maxHeldGapMs).toBeLessThanOrEqual(MAC_SYNC_OUTPUT_MAX_GAP_MS)

    const cbResp = JSON.parse(batch.rawReplies["modes.synchronized-output.callbackResponse"]!)
    const frameEpochs = new Set(
      (cbResp.frames as Array<{ tMs: number }>).map((f) => Math.round(cbResp.startedAtEpochMs + f.tMs)),
    )
    const obs = batch.observations.find((e) => e.featureId === "modes.synchronized-output")!
    for (const frame of obs.frames!) {
      expect(frameEpochs.has(frame.capturedAt)).toBe(true)
    }

    await verifyThroughParseRun(batch, "terminal-app", "unsupported")
  })

  test("self-release at T = 160 ms with end at 80 ms: marker at 110 ms (>= 40 ms before T) = YES; marker only at 160 ms = OPEN; slowest control 45 ms = OPEN (lets go too soon)", async () => {
    const yesRun = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: 160, controlLatencyMs: 30, releaseAtFromPaintMs: 110 },
      decrpmSnapshot: 2,
    })
    const yesRow = yesRun.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(yesRow.status).toBe("supported")
    const yesObs = JSON.parse(
      yesRun.batch.assertions.find((a) => a.featureId === "modes.synchronized-output")!.observed,
    )
    expect(yesObs.roundHeldWaitMs).toBe(80)
    expect(yesObs.selfReleaseProbeMs).toBe(160)
    expect(yesObs.selfReleaseNote).toBe("Warp shows held output after about 160 ms even without the end.")
    await verifyThroughParseRun(yesRun.batch, "warp", "supported")

    const onlyAtLimit = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: 160, controlLatencyMs: 30, releaseAtFromPaintMs: 160 },
      decrpmSnapshot: 2,
    })
    const limitRow = onlyAtLimit.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(limitRow.status).toBe("probe-todo")
    expect(limitRow.reason).toMatch(/not at least 40 ms before T/)
    expect(onlyAtLimit.storedPngs).toEqual([])

    const tooSoon = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: 160, controlLatencyMs: 45, releaseAtFromPaintMs: 110 },
      decrpmSnapshot: 2,
    })
    const tooSoonRow = tooSoon.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(tooSoonRow.status).toBe("probe-todo")
    expect(tooSoonRow.reason).toMatch(/app lets go too soon to tell/)
    expect(tooSoon.storedPngs).toEqual([])
  })

  test("an app that answers nothing while the mode is on (Warp, 180 ms) is held for half of T, not for all of it", async () => {
    const { batch } = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: 180, controlLatencyMs: 20 },
      silentInModeForMs: 180,
      decrpmSnapshot: 2,
    })
    const row = batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(row.reason ?? "").not.toContain("not at least 40 ms before T")
    expect(row.status).toBe("supported")
    const observed = JSON.parse(batch.rawReplies["modes.synchronized-output.callbackResponse"]!)
    expect(observed.rounds.map((round: { heldDurationMs: number }) => round.heldDurationMs)).toEqual([90, 90, 90])
  })

  test("OPEN on marker at 101 ms, gap of 41 ms, a round that disagrees, and no picture in the held time", async () => {
    const at101 = await runMacSyncBatch({
      appId: "terminal-app",
      streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40, heldMarkerAtMs: [40, 101, 40] },
      decrpmSnapshot: 0,
    })
    const at101Row = at101.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(at101Row.status).toBe("probe-todo")
    expect(at101Row.reason).toMatch(/after 101 ms.*exceeds 100 ms/)
    expect(at101.storedPngs).toEqual([])

    const gap41 = await runMacSyncBatch({
      appId: "terminal-app",
      streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40, gapMsInHeldRound2: 41 },
      decrpmSnapshot: 0,
    })
    const gap41Row = gap41.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(gap41Row.status).toBe("probe-todo")
    expect(gap41Row.reason).toMatch(/41 ms gap around the paint.*limit 40 ms/)
    expect(gap41.storedPngs).toEqual([])

    const disagreed = await runMacSyncBatch({
      appId: "terminal-app",
      streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40, heldMarkerAtMs: [40, null, 40] },
      decrpmSnapshot: 0,
    })
    const disagreedRow = disagreed.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(disagreedRow.status).toBe("probe-todo")
    expect(disagreedRow.reason).toMatch(/rounds disagreed/)
    expect(disagreed.storedPngs).toEqual([])

    const noHeldPic = await runMacSyncBatch({
      appId: "warp",
      streamOpts: { probeSelfReleaseMs: null, controlLatencyMs: 30, noFramesInHeldRound2: true },
      decrpmSnapshot: 2,
    })
    const noHeldPicRow = noHeldPic.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(noHeldPicRow.status).toBe("probe-todo")
    expect(noHeldPicRow.reason).toMatch(/only 0 picture\(s\) during the held window/)
    expect(noHeldPic.storedPngs).toEqual([])
  })

  test(
    "DECRPM rules (Ps=4 unsupported, Ps=2 stays open on No, missing end marker stays open), decode-failed, stopped stream, temp dir cleanup failure, and never falls back",
    { timeout: 15_000 },
    async () => {
      // Ps=4 permanently off decides Unsupported immediately without needing stream frames.
      const permOff = await runMacSyncBatch({
        appId: "terminal-app",
        streamOpts: { probeSelfReleaseMs: null },
        decrpmSnapshot: 4,
      })
      expect(permOff.batch.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe("unsupported")

      // Ps=2 (app names mode 2026) cannot grade No even when marker appears at 40 ms.
      const namedMode = await runMacSyncBatch({
        appId: "warp",
        streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40 },
        decrpmSnapshot: 2,
      })
      const namedRow = namedMode.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
      expect(namedRow.status).toBe("probe-todo")
      expect(namedRow.reason).toMatch(/app names mode 2026 in DECRPM/)

      // Missing DECRPM end marker -> unknown -> OPEN, never No.
      const missingEnd = await runMacSyncBatch({
        appId: "terminal-app",
        streamOpts: { probeSelfReleaseMs: 40, controlLatencyMs: 40 },
        decrpmSnapshot: null,
        dropDecrpmEndMarker: true,
      })
      const missingEndRow = missingEnd.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
      expect(missingEndRow.status).toBe("probe-todo")
      expect(missingEndRow.reason).toMatch(/neither an answer nor the end marker/)

      // Decode-failed frame -> OPEN.
      const decodeFailed = await runMacSyncBatch({
        appId: "warp",
        streamOpts: { probeSelfReleaseMs: null, controlLatencyMs: 30, injectBadStatus: "decode-failed" },
        decrpmSnapshot: 2,
      })
      expect(decodeFailed.batch.results.find((e) => e.featureId === "modes.synchronized-output")?.reason).toMatch(
        /unknown or undecodable/,
      )

      // Stopped stream -> OPEN, zero fallback to single-picture capture.
      let fallbackCalls = 0
      const stopped = await runMacSyncBatch({
        appId: "warp",
        streamOpts: {
          probeSelfReleaseMs: null,
          streamStopped: { permission: false, errorCode: -3801, refusal: "SCStreamError -3801 (permission declined)" },
        },
        decrpmSnapshot: 2,
        capture: async () => {
          fallbackCalls += 1
          throw new Error("Must never fall back to single-picture capture")
        },
      })
      expect(fallbackCalls).toBe(0)
      expect(stopped.batch.results.find((e) => e.featureId === "modes.synchronized-output")?.status).toBe("probe-todo")
      expect(stopped.storedPngs).toEqual([])

      // Cleanup failure -> OPEN with path-free code.
      let failedTempDir = ""
      const cleanupFailed = await runMacSyncBatch({
        appId: "warp",
        streamOpts: { probeSelfReleaseMs: null, controlLatencyMs: 30 },
        decrpmSnapshot: 2,
        onHelperOutDir: (d) => {
          failedTempDir = d
        },
        removeTempDir: (d) => {
          rmSync(d, { recursive: true, force: true })
          throw Object.assign(new Error(`EACCES: permission denied, rmdir '${d}'`), { code: "EACCES" })
        },
      })
      const cleanupRow = cleanupFailed.batch.results.find((e) => e.featureId === "modes.synchronized-output")!
      expect(cleanupRow.status).toBe("probe-todo")
      expect(cleanupRow.reason).toContain("code EACCES")
      expect(cleanupRow.reason).not.toContain(failedTempDir)
    },
  )

  test("gradeMacSyncOutputStream rejects wrong round order (round 2 must be held-first)", () => {
    const verdict = gradeMacSyncOutputStream({
      permission: true,
      promptDetected: false,
      streamStopped: false,
      errorCode: null,
      refusal: null,
      snapshot: 0,
      snapshotEndAnswered: true,
      blankStartMs: 0,
      blankEndMs: 50,
      probeSentMs: 60,
      probePosAnswered: true,
      probeEndMs: 1060,
      probeClearSentMs: 1060,
      probeClearPosAnswered: true,
      probeClearEndMs: 1200,
      frames: [
        {
          index: 0,
          status: "complete",
          tMs: 10,
          displayMs: 10,
          receivedMs: 11,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 1,
          status: "complete",
          tMs: 30,
          displayMs: 30,
          receivedMs: 31,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 2,
          status: "complete",
          tMs: 100,
          displayMs: 100,
          receivedMs: 101,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 3,
          status: "complete",
          tMs: 500,
          displayMs: 500,
          receivedMs: 501,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 4,
          status: "complete",
          tMs: 900,
          displayMs: 900,
          receivedMs: 901,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 5,
          status: "complete",
          tMs: 1100,
          displayMs: 1100,
          receivedMs: 1101,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
        {
          index: 6,
          status: "complete",
          tMs: 1150,
          displayMs: 1150,
          receivedMs: 1151,
          sha256: BLANK_SHA,
          markerY: null,
          markerPixels: 0,
        },
      ],
      rounds: [
        {
          round: 1,
          heldFirst: false,
          controlSentMs: 1210,
          controlPosAnswered: true,
          controlEndMs: 1400,
          controlClearSentMs: 1400,
          controlClearPosAnswered: true,
          controlClearEndMs: 1500,
          heldSentMs: 1510,
          releaseSentMs: 1810,
          releasePosAnswered: true,
          releaseEndMs: 2000,
          heldClearSentMs: 2000,
          heldClearPosAnswered: true,
          heldClearEndMs: 2100,
        },
        {
          round: 2,
          heldFirst: false,
          controlSentMs: 2110,
          controlPosAnswered: true,
          controlEndMs: 2300,
          controlClearSentMs: 2300,
          controlClearPosAnswered: true,
          controlClearEndMs: 2400,
          heldSentMs: 2410,
          releaseSentMs: 2710,
          releasePosAnswered: true,
          releaseEndMs: 2900,
          heldClearSentMs: 2900,
          heldClearPosAnswered: true,
          heldClearEndMs: 3000,
        },
        {
          round: 3,
          heldFirst: false,
          controlSentMs: 3010,
          controlPosAnswered: true,
          controlEndMs: 3200,
          controlClearSentMs: 3200,
          controlClearPosAnswered: true,
          controlClearEndMs: 3300,
          heldSentMs: 3310,
          releaseSentMs: 3610,
          releasePosAnswered: true,
          releaseEndMs: 3800,
          heldClearSentMs: 3800,
          heldClearPosAnswered: true,
          heldClearEndMs: 3900,
        },
      ],
      blankPicture: { ref: shaRef(BLANK_PNG), pixelsSha256: BLANK_SHA, tMs: 30, capturedAt: 500_030 },
      controlPicture: null,
      heldPicture: null,
      releasedPicture: null,
    })
    expect(verdict.outcome).toBe("open")
    expect(verdict.reason).toMatch(/round 2 order mismatch/)
  })

  test("a run with the driver's own clock is graded: its replay reads the recorded times", async () => {
    const { batch } = await runMacSyncBatch({ ownClock: true, streamOpts: {} })
    const row = batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(row.reason ?? "").not.toContain("Incomplete")
    expect(row.status).not.toBe("probe-invalid")
  })

  test("a helper that isn't known to be closed is named beside the error and a folder left behind", async () => {
    const { batch, storedPngs } = await runMacSyncBatch({
      helperNeverCloses: true,
      throwInWait: Object.assign(new Error("EIO: write '/private/x'"), { code: "EIO" }),
      removeTempDir: (dir) => {
        rmSync(dir, { recursive: true, force: true })
        throw Object.assign(new Error(`EACCES: rmdir '${dir}'`), { code: "EACCES" })
      },
      streamOpts: {},
    })
    const row = batch.results.find((e) => e.featureId === "modes.synchronized-output")!
    expect(row.status).not.toMatch(/supported/)
    expect(row.reason).toContain("code EIO")
    expect(row.reason).toContain("helper close unconfirmed")
    expect(row.reason).toContain("code EACCES")
    expect(row.reason).not.toContain("/private/")
    expect(storedPngs).toEqual([])
  })
})

describe("Piece 77: pulled-picture limits (tBeforeMs/tAfterMs) for mode 2026 without changing Mac streams", () => {
  type PulledInput = Parameters<typeof gradeMacSyncOutputStream>[0]

  function buildCleanPulledSeries(
    opts: {
      /** Override the marker call interval inside flashBefore (offsets from flashBefore.sentMs). */
      flashBeforeMarker?: readonly [number, number]
      /** Override flashBefore.clearSentMs offset from flashBefore.sentMs (default 50). */
      flashBeforeClearOffsetMs?: number
      /** Long-hold blank offsets (start of 4 ms calls from probeSentMs). */
      probeBlankOffsets?: readonly number[]
      /** Long-hold first marker call [startOffset, endOffset] from probeSentMs, or null if never shows. */
      probeMarkerWindow?: readonly [number, number] | null
      /** Round held wait duration (default 150 for T<=600, 300 for T=null). */
      roundHeldWaitMs?: number
      /** Offset of the first release marker's END (tAfterMs) from heldSentMs (call is [end-4, end]). */
      releaseMarkerEndFromPaintMs?: number
      /** Inject an overlapping marker call [startOff, endOff] relative to round 1 releaseSentMs. */
      round1OverlapReleaseMarker?: readonly [number, number]
      /** Replace round 1 held blank calls with [startOff, endOff] relative to round 1 releaseSentMs. */
      round1HeldBlankRelativeToRelease?: ReadonlyArray<readonly [number, number]>
    } = {},
  ): PulledInput {
    const baseEpoch = 1_798_700_000_000
    const frames: MacSmoothScrollFrameSummary[] = []
    const pushPulled = (kind: "blank" | "marker", tBeforeMs: number, tAfterMs: number) => {
      const tMs = kind === "blank" ? tBeforeMs : tAfterMs
      frames.push({
        index: frames.length,
        status: "complete",
        tMs,
        tBeforeMs,
        tAfterMs,
        displayMs: tBeforeMs,
        receivedMs: tAfterMs,
        sha256: kind === "blank" ? BLANK_SHA : MARKER_SHA,
        markerY: kind === "blank" ? null : MARKER_Y,
        markerPixels: kind === "blank" ? 0 : 120,
      })
    }

    // 1. Blank baseline: 0..100 ms.
    for (let t = 10; t <= 90; t += 10) pushPulled("blank", t, t + 4)
    const blankPic = { ref: shaRef(BLANK_PNG), pixelsSha256: BLANK_SHA, tMs: 90, capturedAt: baseEpoch + 94 }

    // 2. Flash before: sentMs = 100, clearSentMs = 150 (or override), clearEndMs = 300.
    const fbSent = 100
    const fbClearSent = fbSent + (opts.flashBeforeClearOffsetMs ?? 50)
    const fbClearEnd = fbSent + 200
    if (opts.flashBeforeMarker) {
      pushPulled("marker", fbSent + opts.flashBeforeMarker[0], fbSent + opts.flashBeforeMarker[1])
    } else {
      pushPulled("marker", fbSent + 10, fbSent + 14)
      pushPulled("marker", fbSent + 25, fbSent + 29)
    }
    pushPulled("blank", fbClearEnd - 40, fbClearEnd - 36)
    pushPulled("blank", fbClearEnd - 20, fbClearEnd - 16)

    // 3. Long hold: probeSentMs = 300, probeEndMs = 1300, probeClearSentMs = 1300, probeClearEndMs = 1450.
    const probeSent = 300
    const probeEnd = 1300
    const probeClearSent = 1300
    const probeClearEnd = 1450
    const markerWin = opts.probeMarkerWindow === undefined ? null : opts.probeMarkerWindow
    const blankOffsets =
      opts.probeBlankOffsets ??
      (markerWin === null
        ? [10, 100, 300, 600, 990]
        : [10, 100, Math.max(20, markerWin[0] - 20)])
    for (const off of blankOffsets) pushPulled("blank", probeSent + off, probeSent + off + 4)
    if (markerWin !== null) {
      pushPulled("marker", probeSent + markerWin[0], probeSent + markerWin[1])
      pushPulled("marker", probeSent + markerWin[1] + 10, probeSent + markerWin[1] + 14)
    }
    pushPulled("blank", probeClearSent + 40, probeClearSent + 44)
    pushPulled("blank", probeClearSent + 80, probeClearSent + 84)

    const heldWait = opts.roundHeldWaitMs ?? (markerWin === null ? 300 : Math.round(markerWin[1] / 2))
    const releaseEndFromPaint = opts.releaseMarkerEndFromPaintMs ?? heldWait + 20

    // 4. Three rounds (round 1 control-first, round 2 held-first, round 3 control-first).
    let cursor = 1500
    let controlPic: PulledInput["controlPicture"] = null
    let heldPic: PulledInput["heldPicture"] = null
    let releasedPic: PulledInput["releasedPicture"] = null
    const rounds: PulledInput["rounds"][number][] = []

    for (let r = 1; r <= 3; r += 1) {
      const heldFirst = r === 2
      const addControl = () => {
        const controlSentMs = cursor
        pushPulled("marker", controlSentMs + 10, controlSentMs + 14)
        pushPulled("marker", controlSentMs + 20, controlSentMs + 24)
        const controlEndMs = controlSentMs + 100
        if (r === 1) {
          controlPic = {
            ref: shaRef(CONTROL_PNG),
            pixelsSha256: MARKER_SHA,
            tMs: controlSentMs + 24,
            capturedAt: baseEpoch + controlSentMs + 24,
          }
        }
        const controlClearSentMs = controlEndMs
        pushPulled("blank", controlClearSentMs + 20, controlClearSentMs + 24)
        pushPulled("blank", controlClearSentMs + 40, controlClearSentMs + 44)
        const controlClearEndMs = controlClearSentMs + 100
        cursor = controlClearEndMs + 20
        return {
          controlSentMs,
          controlPosAnswered: true,
          controlEndMs,
          controlClearSentMs,
          controlClearPosAnswered: true,
          controlClearEndMs,
        }
      }
      const addHeld = () => {
        const heldSentMs = cursor
        const releaseSentMs = heldSentMs + heldWait
        if (r === 1 && opts.round1HeldBlankRelativeToRelease) {
          for (const [s, e] of opts.round1HeldBlankRelativeToRelease) {
            pushPulled("blank", releaseSentMs + s, releaseSentMs + e)
          }
        } else {
          pushPulled("blank", heldSentMs + 10, heldSentMs + 14)
          pushPulled("blank", heldSentMs + 40, heldSentMs + 44)
          pushPulled("blank", releaseSentMs - 14, releaseSentMs - 10)
        }
        if (r === 1) {
          const lastHeldT = opts.round1HeldBlankRelativeToRelease
            ? releaseSentMs + opts.round1HeldBlankRelativeToRelease[0]![0]
            : releaseSentMs - 14
          heldPic = {
            ref: shaRef(HELD_BLANK_PNG),
            pixelsSha256: BLANK_SHA,
            tMs: lastHeldT,
            capturedAt: baseEpoch + lastHeldT + 4,
          }
        }
        if (r === 1 && opts.round1OverlapReleaseMarker) {
          pushPulled(
            "marker",
            releaseSentMs + opts.round1OverlapReleaseMarker[0],
            releaseSentMs + opts.round1OverlapReleaseMarker[1],
          )
        }
        const firstRelEnd = heldSentMs + releaseEndFromPaint
        const firstRelStart = Math.max(releaseSentMs, firstRelEnd - 4)
        pushPulled("marker", firstRelStart, firstRelEnd)
        pushPulled("marker", firstRelEnd + 10, firstRelEnd + 14)
        const releaseEndMs = Math.max(releaseSentMs + 250, firstRelEnd + 40)
        if (r === 1) {
          releasedPic = {
            ref: shaRef(RELEASED_PNG),
            pixelsSha256: MARKER_SHA,
            tMs: firstRelEnd + 14,
            capturedAt: baseEpoch + firstRelEnd + 14,
          }
        }
        const heldClearSentMs = releaseEndMs
        pushPulled("blank", heldClearSentMs + 20, heldClearSentMs + 24)
        pushPulled("blank", heldClearSentMs + 40, heldClearSentMs + 44)
        const heldClearEndMs = heldClearSentMs + 100
        cursor = heldClearEndMs + 20
        return {
          heldSentMs,
          releaseSentMs,
          releasePosAnswered: true,
          releaseEndMs,
          heldClearSentMs,
          heldClearPosAnswered: true,
          heldClearEndMs,
        }
      }
      if (heldFirst) {
        const held = addHeld()
        const ctrl = addControl()
        rounds.push({ round: r, heldFirst, ...ctrl, ...held })
      } else {
        const ctrl = addControl()
        const held = addHeld()
        rounds.push({ round: r, heldFirst, ...ctrl, ...held })
      }
    }

    // 5. Flash after.
    const faSent = cursor
    const faClearSent = faSent + 50
    const faClearEnd = faSent + 200
    pushPulled("marker", faSent + 10, faSent + 14)
    pushPulled("blank", faClearSent + 20, faClearSent + 24)
    pushPulled("blank", faClearSent + 40, faClearSent + 44)

    return {
      permission: true,
      promptDetected: false,
      streamStopped: false,
      errorCode: null,
      refusal: null,
      startedAtEpochMs: baseEpoch,
      appLabel: "Windows Console",
      reader: "win32-printwindow-sync-output",
      requireFlashChecks: true,
      flashBefore: { sentMs: fbSent, flashEndMs: fbClearSent, clearSentMs: fbClearSent, clearPosAnswered: true, clearEndMs: fbClearEnd },
      flashAfter: { sentMs: faSent, flashEndMs: faClearSent, clearSentMs: faClearSent, clearPosAnswered: true, clearEndMs: faClearEnd },
      snapshot: 0,
      snapshotEndAnswered: true,
      blankStartMs: 0,
      blankEndMs: 100,
      probeSentMs: probeSent,
      probePosAnswered: true,
      probeEndMs: probeEnd,
      probeClearSentMs: probeClearSent,
      probeClearPosAnswered: true,
      probeClearEndMs: probeClearEnd,
      frames,
      rounds,
      blankPicture: blankPic,
      controlPicture: controlPic,
      heldPicture: heldPic,
      releasedPicture: releasedPic,
    }
  }

  test("clean pulled series stays Supported (both T = over 1,000 and finite T = 300)", () => {
    const infiniteT = gradeMacSyncOutputStream(buildCleanPulledSeries())
    expect(infiniteT.outcome).toBe("supported")
    expect(infiniteT.selfReleaseProbeMs).toBeNull()

    const finiteT = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        probeBlankOffsets: [10, 100, 260],
        probeMarkerWindow: [296, 300],
        roundHeldWaitMs: 150,
        releaseMarkerEndFromPaintMs: 170, // <= 260 - 40 = 220 ms
      }),
    )
    expect(finiteT.outcome).toBe("supported")
    expect(finiteT.selfReleaseProbeMs).toBe(300)
  })

  test("Rule 1 (@dev/43 case 1): flash marker call +49..+120 is now Open (missed flash), naming the deciding numbers", () => {
    const verdict = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        flashBeforeMarker: [49, 120],
      }),
    )
    expect(verdict.outcome).toBe("open")
    expect(verdict.reason).toContain("50 ms self-check flash (before)")
    expect(verdict.reason).toContain("+49..+120 ms")
    expect(verdict.reason).toContain("+50 ms")

    // Also rejected if marker began before flash was sent (-5..+20) or ended after early clear (+10..+48 with clear at +45).
    const earlyStart = gradeMacSyncOutputStream(buildCleanPulledSeries({ flashBeforeMarker: [-5, 20] }))
    expect(earlyStart.outcome).toBe("open")
    expect(earlyStart.reason).toContain("-5..+20 ms")

    const pastClear = gradeMacSyncOutputStream(
      buildCleanPulledSeries({ flashBeforeMarker: [10, 48], flashBeforeClearOffsetMs: 45 }),
    )
    expect(pastClear.outcome).toBe("open")
    expect(pastClear.reason).toContain("+10..+48 ms")
    expect(pastClear.reason).toContain("+45 ms")
  })

  test("Rule 2 (@dev/43 case 2): last blank +220, marker +225..+300 with return at +250 is now Open while T stays 300; same when long hold never shows marker", () => {
    const verdict = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        probeBlankOffsets: [10, 100, 220],
        probeMarkerWindow: [225, 300],
        roundHeldWaitMs: 150,
        releaseMarkerEndFromPaintMs: 250, // Old code compared 250 <= 300-40=260 (Supported); new compares 250 <= 220-40=180 (Open).
      }),
    )
    expect(verdict.outcome).toBe("open")
    expect(verdict.selfReleaseProbeMs).toBe(300)
    expect(verdict.reason).toContain("250 ms")
    expect(verdict.reason).toContain("220 ms")
    expect(verdict.reason).toContain("180 ms")

    // Long hold never shows marker, last blank at +340 ms, release marker at +310 ms (> 340 - 40 = 300 ms -> Open, not 1,000 - 40 = 960 ms).
    const neverShows = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        probeBlankOffsets: [10, 150, 340],
        probeMarkerWindow: null,
        roundHeldWaitMs: 300,
        releaseMarkerEndFromPaintMs: 310,
      }),
    )
    expect(neverShows.outcome).toBe("open")
    expect(neverShows.selfReleaseProbeMs).toBeNull()
    expect(neverShows.reason).toContain("310 ms")
    expect(neverShows.reason).toContain("340 ms")
    expect(neverShows.reason).toContain("300 ms")
  })

  test("Rule 3 (@dev/43 case 3): marker overlapping CSI ? 2026 l (release-5..+7) makes the round Open; overlapping blank counts for neither side", () => {
    const overlapMarker = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        round1OverlapReleaseMarker: [-5, 7],
      }),
    )
    expect(overlapMarker.outcome).toBe("open")
    expect(overlapMarker.reason).toContain("round 1")
    expect(overlapMarker.reason).toContain("-5 ms to +7 ms")

    // Only 2 blank calls strictly ending <= releaseSentMs + 1 overlapping blank call (-2..+2):
    // overlapping blank counts for neither side -> heldFrameCount = 2 < 3 -> Open.
    const overlapBlank = gradeMacSyncOutputStream(
      buildCleanPulledSeries({
        round1HeldBlankRelativeToRelease: [
          [-280, -276],
          [-150, -146],
          [-2, 2],
        ],
      }),
    )
    expect(overlapBlank.outcome).toBe("open")
    expect(overlapBlank.reason).toContain("only 2 picture(s) during the held window in round 1")
  })
})
