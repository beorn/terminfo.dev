/**
 * Tests for read-only CoreAudio output-running OSC 440 probe (#34529 Piece 45 point 5, @cpo/term e80c0be5).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc440AudioResult`) and
 * `createDarwinAudioOutputReader` and verifies:
 * - outputDeviceCount === 0 -> Untestable (no setup) with exact "this machine has no sound output" reason;
 * - Output device present + both BEL controls seen + 7999 & 440 silent -> Unsupported (No);
 * - Output device present + both BEL controls seen + 440 seen + 7999 silent -> Supported (Yes);
 * - 7999 and 440 are ST-terminated (ESC \), never BEL-terminated;
 * - Every safeguard mutation (bell silent, noisy baseline, 7999 triggers sound, too few poll samples) -> Open (`probe-todo`), never Untestable.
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
  readonly beforeRunning?: boolean
  readonly bellStartRunning?: boolean
  readonly unknownRunning?: boolean
  readonly osc440Running?: boolean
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

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    sent.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write

  const reader = createDarwinAudioOutputReader({
    helperPath: "/fixture/darwin-input-helper",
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
      if (args[0] === "audio-output-poll") {
        expect(args[1]).toBe("20")
        expect(args[2]).toBe("1500")
        const phase = pollIdx++
        const running =
          (phase === 0 && (opts.beforeRunning ?? false)) ||
          (phase === 1 && (opts.bellStartRunning ?? true)) ||
          (phase === 2 && (opts.unknownRunning ?? false)) ||
          (phase === 3 && (opts.osc440Running ?? false)) ||
          (phase === 4 && (opts.bellEndRunning ?? true))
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
    return { batch, row: batch.results.find((r) => r.featureId === "extensions.osc440-audio"), sent }
  } finally {
    process.stdout.write = origWrite
  }
}

// @failure CoreAudio OSC 440 probe claims Untestable when a device exists or bell fails, uses BEL on OSC 7999/440, or skips controls.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc440AudioResult.
describe("Read-only macOS CoreAudio output-running OSC 440 probe (Piece 45 point 5)", () => {
  it.each(["cmux", "terminal-app", "warp"] as const)(
    "declares %s Untestable (no setup) when CoreAudio reports zero output devices",
    async (appId) => {
      const { row, sent } = await runOsc440Audio({ appId, hasOutputDevice: false })
      expect(row).toMatchObject({
        status: "untestable",
        reason: MAC_NO_SOUND_OUTPUT_REASON,
      })
      expect(sent).toEqual([])
    },
  )

  it("grades unsupported (No) when both bells run CoreAudio output and ST-terminated 7999 & 440 stay silent", async () => {
    const { row, sent } = await runOsc440Audio({ appId: "terminal-app" })
    expect(row?.status).toBe("unsupported")
    expect(sent).toEqual(["\x07", "\x1b]7999;terminfo-sound\x1b\\", "\x1b]440;bell.wav\x1b\\", "\x07"])
  })

  it("grades supported (Yes) when both bells and OSC 440 run CoreAudio output while 7999 stays silent", async () => {
    const { row } = await runOsc440Audio({ appId: "warp", osc440Running: true })
    expect(row?.status).toBe("supported")
  })

  it("stays open (never Untestable) when any safeguard fails", async () => {
    // Safeguard 1: opening bell not seen -> open, NOT Untestable
    expect((await runOsc440Audio({ bellStartRunning: false })).row?.status).toBe("probe-todo")
    // Safeguard 2: closing bell not seen -> open, NOT Untestable
    expect((await runOsc440Audio({ bellEndRunning: false })).row?.status).toBe("probe-todo")
    // Safeguard 3: baseline already noisy -> open
    expect((await runOsc440Audio({ beforeRunning: true })).row?.status).toBe("probe-todo")
    // Safeguard 4: made-up OSC 7999 triggered audio -> open
    expect((await runOsc440Audio({ unknownRunning: true })).row?.status).toBe("probe-todo")
    // Safeguard 5: too few CoreAudio poll samples -> open
    expect((await runOsc440Audio({ pollSampleCount: 3 })).row?.status).toBe("probe-todo")
  })
})
