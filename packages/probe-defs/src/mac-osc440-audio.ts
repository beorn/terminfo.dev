/**
 * Read-only macOS CoreAudio output-running probe for OSC 440 (#34529 Piece 45 point 5, @cpo/term e80c0be5 & 0f9f596a).
 *
 * Uses two read-only CoreAudio HAL metadata queries requiring ZERO recording and ZERO TCC permission:
 * - `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default output device
 * - `kAudioHardwarePropertyProcessObjectList` -> `kAudioProcessPropertyBundleID` + `kAudioProcessPropertyIsRunningOutput` (macOS 14.2+)
 *
 * Protocol (@cpo/term Dec 31 ruling + 0f9f596a):
 * 1. Inspect output devices at start of run (count + names into run evidence; installs nothing, creates no device, changes no volume).
 * 2. No output device (`outputDeviceCount === 0`): Untestable (no setup) — "Untestable (no setup): this machine has no sound output."
 * 3. Check that `/System/Library/Sounds/Ping.aiff` exists on disk (record its path + existence). Missing -> Open (`probe-todo`).
 * 4. Before EACH step, wait until nothing is playing on CoreAudio output (at most 5 s) so a previous bell tail never
 *    bleeds into the next step. Still playing after 5 s -> Open (`probe-todo`).
 * 5. Poll every 20 ms for 1.5 s across six steps (all OSCs ST-terminated `\x1b\\`, NEVER BEL):
 *    before (silence baseline), bellStart (`\x07`), made-up OSC 7999, OSC 440 with `bell.wav`, OSC 440 with
 *    `/System/Library/Sounds/Ping.aiff`, bellEnd (`\x07`).
 *    - Both bells seen, 7999 silent, BOTH 440 commands silent -> Unsupported (No; two equal runs on the site).
 *    - Both bells seen, 7999 silent, EITHER 440 command seen -> Supported (Yes).
 *    - Bell not seen (or baseline/7999 noisy, or not silent after 5 s, or too few samples) -> Open (`probe-todo`), never Untestable.
 */
import { declaredUntestableResult, notTestedResult } from "./helpers.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

/** cmux isn't here: its exact source shows 440 as unknown, so its row is reviewed Untestable (app-semantic-state.ts). */
export const MAC_OSC440_AUDIO_APPS: ReadonlySet<string> = new Set(["terminal-app", "warp"])

export const MAC_NO_SOUND_OUTPUT_REASON = "Untestable (no setup): this machine has no sound output."

export const MAC_AUDIO_SYSTEM_SOUND_PATH = "/System/Library/Sounds/Ping.aiff"
export const MAC_AUDIO_POLL_INTERVAL_MS = 20
export const MAC_AUDIO_POLL_DURATION_MS = 1_500
export const MAC_AUDIO_SILENT_MAX_WAIT_MS = 5_000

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

export interface MacAudioSilentWait {
  readonly step: string
  readonly silent: boolean
  readonly waitedMs: number
  readonly sampleCount: number
  readonly runningOutputBundles: readonly string[]
}

export interface MacOsc440AudioReading {
  readonly intervalMs: number
  readonly durationMs: number
  readonly silentMaxWaitMs: number
  readonly systemSoundPath: string
  readonly systemSoundExists?: boolean
  readonly devices: MacAudioDevicesSnapshot
  readonly silentWaits: readonly MacAudioSilentWait[]
  readonly before?: MacAudioPollSample
  readonly bellStart?: MacAudioPollSample
  readonly unknown7999?: MacAudioPollSample
  readonly target440Bell?: MacAudioPollSample
  readonly target440System?: MacAudioPollSample
  readonly bellEnd?: MacAudioPollSample
}

export interface MacOsc440AudioDriver {
  readonly readOutputDevices: () => Promise<MacAudioDevicesSnapshot>
  readonly pollOutputRunning: (intervalMs: number, durationMs: number) => Promise<MacAudioPollSample>
  readonly waitOutputSilent: (intervalMs: number, maxWaitMs: number) => Promise<Omit<MacAudioSilentWait, "step">>
  readonly soundFileExists: (path: string) => Promise<boolean>
}

const MIN_POLL_SAMPLES = 10

function normalizeDevice(device: MacAudioOutputDevice): MacAudioOutputDevice {
  return {
    channels: device.channels,
    id: device.id,
    isDefault: device.isDefault,
    name: device.name,
    runningSomewhere: device.runningSomewhere,
  }
}

function normalizeDevices(snap: MacAudioDevicesSnapshot): MacAudioDevicesSnapshot {
  return {
    anyRunningSomewhere: snap.anyRunningSomewhere,
    defaultOutputId: snap.defaultOutputId,
    defaultRunningSomewhere: snap.defaultRunningSomewhere,
    outputDeviceCount: snap.outputDeviceCount,
    outputDevices: snap.outputDevices.map(normalizeDevice),
    runningOutputBundles: [...snap.runningOutputBundles],
  }
}

function normalizePoll(sample: MacAudioPollSample): MacAudioPollSample {
  return {
    anyRunningSomewhere: sample.anyRunningSomewhere,
    firstRunningOffsetMs: sample.firstRunningOffsetMs,
    outputDeviceCount: sample.outputDeviceCount,
    outputDevices: sample.outputDevices.map(normalizeDevice),
    runningOutputBundles: [...sample.runningOutputBundles],
    runningSampleCount: sample.runningSampleCount,
    sampleCount: sample.sampleCount,
  }
}

function normalizeSilentWait(wait: MacAudioSilentWait): MacAudioSilentWait {
  return {
    runningOutputBundles: [...wait.runningOutputBundles],
    sampleCount: wait.sampleCount,
    silent: wait.silent,
    step: wait.step,
    waitedMs: wait.waitedMs,
  }
}

export function gradeMacOsc440Audio(rawReading: MacOsc440AudioReading): ProbeCallbackResult {
  // Normalize nested objects so viprobe replay (which sorts decoded keys) serializes identically.
  const reading: MacOsc440AudioReading = {
    intervalMs: rawReading.intervalMs,
    durationMs: rawReading.durationMs,
    silentMaxWaitMs: rawReading.silentMaxWaitMs,
    systemSoundPath: rawReading.systemSoundPath,
    ...(rawReading.systemSoundExists !== undefined && { systemSoundExists: rawReading.systemSoundExists }),
    devices: normalizeDevices(rawReading.devices),
    silentWaits: rawReading.silentWaits.map(normalizeSilentWait),
    ...(rawReading.before !== undefined && { before: normalizePoll(rawReading.before) }),
    ...(rawReading.bellStart !== undefined && { bellStart: normalizePoll(rawReading.bellStart) }),
    ...(rawReading.unknown7999 !== undefined && { unknown7999: normalizePoll(rawReading.unknown7999) }),
    ...(rawReading.target440Bell !== undefined && { target440Bell: normalizePoll(rawReading.target440Bell) }),
    ...(rawReading.target440System !== undefined && { target440System: normalizePoll(rawReading.target440System) }),
    ...(rawReading.bellEnd !== undefined && { bellEnd: normalizePoll(rawReading.bellEnd) }),
  }

  if (reading.devices.outputDeviceCount === 0) {
    return declaredUntestableResult(MAC_NO_SOUND_OUTPUT_REASON, reading)
  }
  if (reading.systemSoundExists !== true) {
    return notTestedResult(`Open: macOS system sound file ${reading.systemSoundPath} was not found on disk`, reading)
  }
  const notSilent = reading.silentWaits.find((wait) => !wait.silent)
  if (notSilent) {
    return notTestedResult(
      `Open: CoreAudio output was still playing after ${reading.silentMaxWaitMs} ms before ${notSilent.step}`,
      reading,
    )
  }

  const { before, bellStart, unknown7999, target440Bell, target440System, bellEnd } = reading
  const steps: readonly [string, MacAudioPollSample | undefined][] = [
    ["before", before],
    ["bell-start", bellStart],
    ["made-up OSC 7999", unknown7999],
    ["OSC 440 (bell.wav)", target440Bell],
    [`OSC 440 (${reading.systemSoundPath})`, target440System],
    ["bell-end", bellEnd],
  ]
  for (const [name, sample] of steps) {
    if (!sample) return notTestedResult(`Open: CoreAudio output poll missing for ${name}`, reading)
    if (sample.sampleCount < MIN_POLL_SAMPLES) {
      return notTestedResult(
        `Open: CoreAudio output poll for ${name} collected only ${sample.sampleCount} samples`,
        reading,
      )
    }
  }
  if (before!.anyRunningSomewhere) {
    return notTestedResult(
      "Open: CoreAudio output was already running during the silent baseline before the bell",
      reading,
    )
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

  const bellHeard = target440Bell!.anyRunningSomewhere
  const systemHeard = target440System!.anyRunningSomewhere
  if (!bellHeard && !systemHeard) {
    const note =
      `Both terminal bells (BEL) ran CoreAudio output while made-up OSC 7999, OSC 440 (bell.wav), ` +
      `and OSC 440 (${reading.systemSoundPath}) stayed silent across 1.5 s polls.`
    return {
      pass: false,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "notification",
        note,
      },
      assertions: [
        {
          assertionType: "notification",
          kind: "negative",
          expected: `OSC 440 (bell.wav or ${reading.systemSoundPath}) triggers CoreAudio output like the terminal's own BEL while OSC 7999 stays silent`,
          observed: note,
        },
      ],
    }
  }

  const which =
    bellHeard && systemHeard
      ? `both bell.wav and ${reading.systemSoundPath}`
      : bellHeard
        ? "bell.wav"
        : reading.systemSoundPath
  const note = `OSC 440 (${which}) and both terminal bells (BEL) ran CoreAudio output while made-up OSC 7999 stayed silent.`
  return {
    pass: true,
    note,
    response: JSON.stringify(reading),
    tests: [{ id: "criterion", status: "supported", reason: note }],
    observation: {
      outcome: "supported",
      assertionType: "notification",
      note,
    },
    assertions: [
      {
        assertionType: "notification",
        kind: "positive",
        expected: "OSC 440 triggers CoreAudio output while made-up OSC 7999 stays silent",
        observed: note,
      },
    ],
  }
}

/** Run the read-only CoreAudio output-device + wait-silent + BEL/7999/440(bell.wav)/440(Ping.aiff)/BEL probe for macOS OSC 440. */
export async function macOsc440AudioResult(
  ctx: TermProbeSource,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc440Audio
  if (!driver) return fallback()

  const devices = await driver.readOutputDevices()
  const base = {
    intervalMs: MAC_AUDIO_POLL_INTERVAL_MS,
    durationMs: MAC_AUDIO_POLL_DURATION_MS,
    silentMaxWaitMs: MAC_AUDIO_SILENT_MAX_WAIT_MS,
    systemSoundPath: MAC_AUDIO_SYSTEM_SOUND_PATH,
    devices,
  }
  if (devices.outputDeviceCount === 0) {
    return gradeMacOsc440Audio({ ...base, silentWaits: [] })
  }

  const systemSoundExists = await driver.soundFileExists(MAC_AUDIO_SYSTEM_SOUND_PATH)
  if (!systemSoundExists) {
    return gradeMacOsc440Audio({ ...base, systemSoundExists, silentWaits: [] })
  }

  const silentWaits: MacAudioSilentWait[] = []
  const waitBefore = async (step: string): Promise<boolean> => {
    const wait = await driver.waitOutputSilent(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_SILENT_MAX_WAIT_MS)
    silentWaits.push({ step, ...wait })
    return wait.silent
  }

  // Note: terminate OSC 7999 and both OSC 440s with ST (ESC \) — NEVER BEL (\x07) — so BEL only ever occurs during
  // the two explicit bell controls. Wait until CoreAudio is silent (at most 5 s) before every single step.
  if (!(await waitBefore("before"))) {
    return gradeMacOsc440Audio({ ...base, systemSoundExists, silentWaits })
  }
  const before = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  if (!(await waitBefore("bell-start"))) {
    return gradeMacOsc440Audio({ ...base, systemSoundExists, silentWaits, before })
  }
  ctx.write("\x07")
  const bellStart = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  if (!(await waitBefore("unknown-7999"))) {
    return gradeMacOsc440Audio({ ...base, systemSoundExists, silentWaits, before, bellStart })
  }
  ctx.write("\x1b]7999;terminfo-sound\x1b\\")
  const unknown7999 = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  if (!(await waitBefore("osc440-bell"))) {
    return gradeMacOsc440Audio({ ...base, systemSoundExists, silentWaits, before, bellStart, unknown7999 })
  }
  ctx.write("\x1b]440;bell.wav\x1b\\")
  const target440Bell = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  if (!(await waitBefore("osc440-system"))) {
    return gradeMacOsc440Audio({
      ...base,
      systemSoundExists,
      silentWaits,
      before,
      bellStart,
      unknown7999,
      target440Bell,
    })
  }
  ctx.write(`\x1b]440;${MAC_AUDIO_SYSTEM_SOUND_PATH}\x1b\\`)
  const target440System = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  if (!(await waitBefore("bell-end"))) {
    return gradeMacOsc440Audio({
      ...base,
      systemSoundExists,
      silentWaits,
      before,
      bellStart,
      unknown7999,
      target440Bell,
      target440System,
    })
  }
  ctx.write("\x07")
  const bellEnd = await driver.pollOutputRunning(MAC_AUDIO_POLL_INTERVAL_MS, MAC_AUDIO_POLL_DURATION_MS)

  return gradeMacOsc440Audio({
    ...base,
    systemSoundExists,
    silentWaits,
    before,
    bellStart,
    unknown7999,
    target440Bell,
    target440System,
    bellEnd,
  })
}
