/**
 * Tests for read-only CoreAudio output-running OSC 440 probe (#34529 Piece 45 point 5, @cpo/term e80c0be5 & 0f9f596a).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc440AudioResult`) and
 * `createDarwinAudioOutputReader` and verifies:
 * - outputDeviceCount === 0 -> Untestable (no setup) with exact "this machine has no sound output" reason;
 * - Sends OSC 440 twice: `bell.wav` AND real macOS file `/System/Library/Sounds/Ping.aiff` (existence checked & path recorded);
 * - Waits until CoreAudio is silent (at most 5 s) before EACH of the 6 steps; still playing after 5 s -> Open (`probe-todo`);
 * - No requires BOTH `bell.wav` and `Ping.aiff` silent + both BELs heard + 7999 silent;
 * - Yes if EITHER `bell.wav` OR `Ping.aiff` heard + both BELs heard + 7999 silent;
 * - 7999 and both 440s are ST-terminated (ESC \), never BEL-terminated;
 * - Every safeguard mutation (missing Ping.aiff, wait-silent timeout, bell silent, noisy baseline, 7999 noisy, too few samples) -> Open.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { MAC_NO_SOUND_OUTPUT_REASON } from "@terminfo/probe-defs"
import { createDarwinAudioOutputReader } from "./darwin-input.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

afterEach(() => {
  vi.restoreAllMocks()
})

interface AudioSimOpts {
  readonly appId?: "cmux" | "terminal-app" | "warp"
  readonly hasOutputDevice?: boolean
  readonly pingExists?: boolean
  readonly failSilentAtWaitIndex?: number
  readonly beforeRunning?: boolean
  readonly bellStartRunning?: boolean
  readonly unknownRunning?: boolean
  readonly osc440BellRunning?: boolean
  readonly osc440PingRunning?: boolean
  readonly bellEndRunning?: boolean
  readonly pollSampleCount?: number
}

async function runOsc440Audio(opts: AudioSimOpts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const appId = opts.appId ?? "terminal-app"
  const hasOutputDevice = opts.hasOutputDevice ?? true
  const devices = hasOutputDevice
    ? [{ id: 42, name: "Mac mini Speakers", channels: 2, isDefault: true, runningSomewhere: false }]
    : []
  const sent: string[] = []
  let pollIdx = 0
  let waitIdx = 0

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    sent.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write

  const reader = createDarwinAudioOutputReader({
    helperPath: "/fixture/darwin-input-helper",
    fileExists: (path) => {
      expect(path).toBe("/System/Library/Sounds/Ping.aiff")
      return opts.pingExists ?? true
    },
    run: async (_file, args) => {
      if (args[0] === "audio-output-devices") {
        return JSON.stringify({
          outputDeviceCount: devices.length,
          outputDevices: devices,
          defaultOutputId: hasOutputDevice ? 42 : null,
          defaultRunningSomewhere: false,
          anyRunningSomewhere: false,
          runningOutputBundles: [],
        })
      }
      if (args[0] === "audio-output-wait-silent") {
        expect(args[1]).toBe("20")
        expect(args[2]).toBe("5000")
        const idx = waitIdx++
        const silent = opts.failSilentAtWaitIndex !== idx
        return JSON.stringify({
          silent,
          waitedMs: silent ? 20 : 5000,
          sampleCount: silent ? 2 : 250,
          runningOutputBundles: silent ? [] : ["com.apple.Terminal"],
        })
      }
      if (args[0] === "audio-output-poll") {
        expect(args[1]).toBe("20")
        expect(args[2]).toBe("1500")
        const phase = pollIdx++
        const running =
          (phase === 0 && (opts.beforeRunning ?? false)) ||
          (phase === 1 && (opts.bellStartRunning ?? true)) ||
          (phase === 2 && (opts.unknownRunning ?? false)) ||
          (phase === 3 && (opts.osc440BellRunning ?? false)) ||
          (phase === 4 && (opts.osc440PingRunning ?? false)) ||
          (phase === 5 && (opts.bellEndRunning ?? true))
        return JSON.stringify({
          outputDeviceCount: devices.length,
          outputDevices: devices,
          sampleCount: opts.pollSampleCount ?? 75,
          anyRunningSomewhere: running,
          runningSampleCount: running ? 6 : 0,
          runningOutputBundles: running ? ["com.apple.Terminal"] : [],
          firstRunningOffsetMs: running ? 40 : null,
        })
      }
      throw new Error(`Unexpected helper command: ${args.join(" ")}`)
    },
  })

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc440-audio"],
      subject: {
        kind: "term",
        id: appId,
        version: appId === "cmux" ? "0.65.2" : appId === "terminal-app" ? "2.15" : "v0.2026.12.09.08.19.stable_01",
        os: "macos",
      },
      ownedTerminal: OWNED_TERMINAL,
      macOsc440Audio: reader,
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.osc440-audio"),
      sent,
      waitCount: waitIdx,
    }
  } finally {
    process.stdout.write = origWrite
  }
}

// @failure CoreAudio OSC 440 probe skips Ping.aiff, fails to wait silent before every step, claims Untestable on bell failure, or uses BEL on OSCs.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc440AudioResult.
describe("Read-only macOS CoreAudio output-running OSC 440 probe (Piece 45 point 5)", () => {
  it.each(["terminal-app", "warp"] as const)(
    "declares %s Untestable (no setup) when CoreAudio reports zero output devices",
    async (appId) => {
      const { row, sent, waitCount } = await runOsc440Audio({ appId, hasOutputDevice: false })
      expect(row).toMatchObject({
        status: "untestable",
        reason: MAC_NO_SOUND_OUTPUT_REASON,
      })
      expect(sent).toEqual([])
      expect(waitCount).toBe(0)
    },
  )

  it("grades unsupported (No) only when both bells run, 7999 is silent, BOTH bell.wav and Ping.aiff are silent, and silent wait ran before all 6 steps", async () => {
    const { row, sent, waitCount } = await runOsc440Audio({ appId: "terminal-app" })
    expect(row?.status).toBe("unsupported")
    expect(waitCount).toBe(6)
    expect(sent).toEqual([
      "\x07",
      "\x1b]7999;terminfo-sound\x1b\\",
      "\x1b]440;bell.wav\x1b\\",
      "\x1b]440;/System/Library/Sounds/Ping.aiff\x1b\\",
      "\x07",
    ])
    expect(JSON.stringify(row)).toContain("/System/Library/Sounds/Ping.aiff")
  })

  it("grades supported (Yes) when Ping.aiff is heard even if bell.wav stays silent", async () => {
    const { row } = await runOsc440Audio({ appId: "warp", osc440BellRunning: false, osc440PingRunning: true })
    expect(row?.status).toBe("supported")
  })

  it("grades supported (Yes) when bell.wav is heard even if Ping.aiff stays silent", async () => {
    const { row } = await runOsc440Audio({ appId: "terminal-app", osc440BellRunning: true, osc440PingRunning: false })
    expect(row?.status).toBe("supported")
  })

  it("never starts the sound test in cmux, even when a reader is there: no bell, no 7999", async () => {
    const { sent, waitCount } = await runOsc440Audio({ appId: "cmux" })
    expect(waitCount).toBe(0)
    // All it sends: clear the line, the command itself, and the cursor question.
    expect(sent.join("")).toContain("\x1b[1;1H\x1b[2K\x1b]440;bell.wav\x07")
    expect(sent.join("").split("\x07")).toHaveLength(2)
    expect(sent.join("")).not.toMatch(/7999|Ping/)
  })

  it("stays open (never Untestable) when any safeguard fails", async () => {
    // Safeguard 1: Ping.aiff missing on disk -> open
    expect((await runOsc440Audio({ pingExists: false })).row?.status).toBe("probe-todo")
    // Safeguard 2: CoreAudio still playing after 5 s before a step -> open
    expect((await runOsc440Audio({ failSilentAtWaitIndex: 2 })).row?.status).toBe("probe-todo")
    // Safeguard 3: opening bell not seen -> open, NOT Untestable
    expect((await runOsc440Audio({ bellStartRunning: false })).row?.status).toBe("probe-todo")
    // Safeguard 4: closing bell not seen -> open, NOT Untestable
    expect((await runOsc440Audio({ bellEndRunning: false })).row?.status).toBe("probe-todo")
    // Safeguard 5: baseline already noisy -> open
    expect((await runOsc440Audio({ beforeRunning: true })).row?.status).toBe("probe-todo")
    // Safeguard 6: made-up OSC 7999 triggered audio -> open
    expect((await runOsc440Audio({ unknownRunning: true })).row?.status).toBe("probe-todo")
    // Safeguard 7: too few CoreAudio poll samples -> open
    expect((await runOsc440Audio({ pollSampleCount: 3 })).row?.status).toBe("probe-todo")
  })
})
