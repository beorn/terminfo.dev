/**
 * Read-only macOS CoreAudio output-running probe for OSC 440 (#34529 Piece 45 point 5, @cpo/term e80c0be5).
 *
 * Uses two read-only CoreAudio HAL metadata queries requiring ZERO recording and ZERO TCC permission:
 * - `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default output device
 * - `kAudioHardwarePropertyProcessObjectList` -> `kAudioProcessPropertyBundleID` + `kAudioProcessPropertyIsRunningOutput` (macOS 14.2+)
 *
 * Protocol (@cpo/term Dec 31 ruling):
 * 1. Inspect output devices at start of run (count + names into run evidence; installs nothing, creates no device, changes no volume).
 * 2. No output device (`outputDeviceCount === 0`): Untestable (no setup) — "Untestable (no setup): this machine has no sound output."
 * 3. Output device present: control = the app's own bell (`\x07`). Poll every 20 ms for 1.5 s across five steps:
 *    before (silence baseline), bellStart (`\x07`), made-up OSC 7999 (ST-terminated `\x1b\\`), OSC 440 (ST-terminated `\x1b\\`),
 *    bellEnd (`\x07`).
 *    - Both bells seen, 7999 and 440 silent -> Unsupported (No; two equal runs on the site).
 *    - Both bells seen, 440 seen, 7999 silent -> Supported (Yes).
 *    - Bell not seen (or baseline/7999 noisy, or too few samples) -> Open (`probe-todo`), never Untestable.
 */
import { declaredUntestableResult, notTestedResult } from "./helpers.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC440_AUDIO_APPS: ReadonlySet<string> = new Set(["cmux", "terminal-app", "warp"])

export const MAC_NO_SOUND_OUTPUT_REASON = "Untestable (no setup): this machine has no sound output."

export const MAC_AUDIO_POLL_INTERVAL_MS = 20
export const MAC_AUDIO_POLL_DURATION_MS = 1_500

export interface MacAudioOutputDevice {
  readonly id: number
  readonly name: string
  readonly channels: number
  readonly isDefault: boolean
  readonly runningSomewhere: boolean
}

export interface MacAudioDevicesSnapshot {
  readonly outputDeviceCount: number
  readonly outputDevices: readonly MacAudioOutputDevice[]
  readonly defaultOutputId: number | null
  readonly defaultRunningSomewhere: boolean
  readonly anyRunningSomewhere: boolean
  readonly runningOutputBundles: readonly string[]
}

export interface MacAudioPollSample {
  readonly outputDeviceCount: number
  readonly outputDevices: readonly MacAudioOutputDevice[]
  readonly sampleCount: number
  readonly anyRunningSomewhere: boolean
  readonly runningSampleCount: number
  readonly runningOutputBundles: readonly string[]
  readonly firstRunningOffsetMs: number | null
}

export interface MacOsc440AudioReading {
  readonly intervalMs: number
  readonly durationMs: number
  readonly devices: MacAudioDevicesSnapshot
  readonly before?: MacAudioPollSample
  readonly bellStart?: MacAudioPollSample
  readonly unknown7999?: MacAudioPollSample
  readonly target440?: MacAudioPollSample
  readonly bellEnd?: MacAudioPollSample
}

export interface MacOsc440AudioDriver {
  readonly readOutputDevices: () => Promise<MacAudioDevicesSnapshot>
  readonly pollOutputRunning: (intervalMs: number, durationMs: number) => Promise<MacAudioPollSample>
}

const MIN_POLL_SAMPLES = 10

export function gradeMacOsc440Audio(reading: MacOsc440AudioReading): ProbeCallbackResult {
  if (reading.devices.outputDeviceCount === 0) {
    return declaredUntestableResult(MAC_NO_SOUND_OUTPUT_REASON, reading)
  }
  const { before, bellStart, unknown7999, target440, bellEnd } = reading
  const steps: readonly [string, MacAudioPollSample | undefined][] = [
    ["before", before],
    ["bell-start", bellStart],
    ["made-up OSC 7999", unknown7999],
    ["OSC 440", target440],
    ["bell-end", bellEnd],
  ]
  for (const [name, sample] of steps) {
    if (!sample) return notTestedResult(`Open: CoreAudio output poll missing for ${name}`, reading)
    if (sample.sampleCount < MIN_POLL_SAMPLES) {
      return notTestedResult(`Open: CoreAudio output poll for ${name} collected only ${sample.sampleCount} samples`, reading)
    }
  }
  if (before!.anyRunningSomewhere) {
    return notTestedResult("Open: CoreAudio output was already running during the silent baseline before the bell", reading)
  }
  if (!bellStart!.anyRunningSomewhere) {
    return notTestedResult("Open: the app's opening bell (BEL) was not seen on CoreAudio output", reading)
  }
  if (!bellEnd!.anyRunningSomewhere) {
    return notTestedResult("Open: the app's closing bell (BEL) was not seen on CoreAudio output", reading)
  }
  if (unknown7999!.anyRunningSomewhere) {
    return notTestedResult("Open: made-up OSC 7999 triggered CoreAudio output", reading)
  }
  if (!target440!.anyRunningSomewhere) {
    const note =
      "Both terminal bells (BEL) ran CoreAudio output while made-up OSC 7999 and OSC 440 stayed silent across 1.5 s polls."
    return {
      pass: false,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "process_state",
        note,
      },
      assertions: [
        {
          assertionType: "process_state",
          kind: "negative",
          expected: "OSC 440 triggers CoreAudio output like the terminal's own BEL while OSC 7999 stays silent",
          observed: note,
        },
      ],
    }
  }
  const note = "OSC 440 and both terminal bells (BEL) ran CoreAudio output while made-up OSC 7999 stayed silent."
  return {
    pass: true,
    note,
    response: JSON.stringify(reading),
    tests: [{ id: "criterion", status: "supported", reason: note }],
    observation: {
      outcome: "supported",
      assertionType: "process_state",
      note,
    },
    assertions: [
      {
        assertionType: "process_state",
        kind: "positive",
        expected: "OSC 440 triggers CoreAudio output while made-up OSC 7999 stays silent",
        observed: note,
      },
    ],
  }
}

/** Run the read-only CoreAudio output-device + BEL/7999/440/BEL probe for macOS OSC 440. */
export async function macOsc440AudioResult(
  ctx: TermProbeSource,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc440Audio
  if (!driver) return fallback()

  const devices = await driver.readOutputDevices()
  if (devices.outputDeviceCount === 0) {
    return gradeMacOsc440Audio({
      intervalMs: MAC_AUDIO_POLL_INTERVAL_MS,
      durationMs: MAC_AUDIO_POLL_DURATION_MS,
      devices,
    })
  }

  // Note: terminate OSC 7999 and OSC 440 with ST (ESC \) — NEVER BEL (\x07) — so BEL only ever occurs during the
  // two explicit bell controls.
  const before = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)
  ctx.write("\x07")
  const bellStart = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)
  ctx.write("\x1b]7999;terminfo-sound\x1b\\")
  const unknown7999 = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)
  ctx.write("\x1b]440;bell.wav\x1b\\")
  const target440 = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)
  ctx.write("\x07")
  const bellEnd = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  return gradeMacOsc440Audio({
    intervalMs: MAC_AUDIO_POLL_INTERVAL_MS,
    durationMs: MAC_AUDIO_POLL_DURATION_MS,
    devices,
    before,
    bellStart,
    unknown7999,
    target440,
    bellEnd,
  })
}
