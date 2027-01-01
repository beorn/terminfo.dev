/**
 * Four-surface OSC 9;4 progress probe for Terminal.app and Warp on macOS (#34529 Piece 45 point 6 & @dev/43 repair 2).
 *
 * Inspects all four candidate progress surfaces in one run (read-only on the Dock, never clicking anything):
 * 1. window (whole-window PNG capture, hashed over decoded RGBA pixels),
 * 2. title bar (included in whole-window PNG + owned-window `window-state --own-only` AXTitle),
 * 3. tab bar (included in whole-window PNG + owned-window `window-state --own-only` AXTabGroup tabs),
 * 4. Dock icon (read-only `dock-icon` AX facts for our app ONLY: found, frame, statusLabel present + equal-to-start
 *    boolean, progressValues, number/layer-only occlusion check, and decoded RGBA pixel digest of a deleted temp PNG;
 *    never keeps any Dock PNG in `$OUT`, never collects other windows' titles, never keeps raw status-label text).
 *
 * Sends in one run: baseline (`9;4;0`), plain paint/restore sensitivity check, made-up `9;7999` beside it,
 * `9;4;1;50` (normal), `9;4;2;50` (error), `9;4;3` (indeterminate), and clear `9;4;0`.
 * After every command (`9;7999`, `9;4;1;50`, `9;4;2;50`, `9;4;3`, `9;4;0`), waits for `CSI 6 n` reply and then
 * 1000 ms so the Dock has time to redraw before capturing.
 *
 * Grading (@cpo/term Dec 31 ruling, 7b5e5958 & @dev/43 repair 2):
 * - Nothing anywhere across all four surfaces (and `9;7999` unchanged) -> Untestable naming all four places
 *   (window, tab bar, title bar, Dock icon).
 * - Any of `9;4;1;50`, `9;4;2;50`, `9;4;3` changes one of the four surfaces AND clears back on `9;4;0`
 *   (while `9;7999` stays unchanged) -> Yes (`supported`).
 * - Any unreadable/missing surface, occluded Dock icon, missing `CSI 6 n` answer, failed control, or un-cleared
 *   change stays open (`probe-todo`) and explicitly names what reading is missing or covered.
 */
import { declaredUntestableResult, notTestedResult } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC9_PROGRESS_APPS: ReadonlySet<string> = new Set(["terminal-app", "warp"])

export const MAC_OSC9_PROGRESS_SURFACES = ["window", "tab bar", "title bar", "Dock icon"] as const

export const MAC_OSC9_DOCK_SETTLE_MS = 1_000
/** The Dock icon still moves for a moment after the app starts: read until two readings in a row agree, at most this often. */
export const MAC_OSC9_BASELINE_READINGS = 10

export interface MacDockIconFrame {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MacDockOccludingWindow {
  readonly number: number
  readonly layer: number
}

export interface MacProgressSurfaceSnapshot {
  readonly windowDigest: string | undefined
  readonly windowRef?: string
  readonly windowReadable: boolean
  readonly windowMissingReason?: string
  readonly titleBar: string | null
  readonly tabBar: string
  readonly dockReadable: boolean
  readonly dockFound: boolean
  readonly dockFrame: MacDockIconFrame | null
  readonly dockDigest: string | undefined
  readonly dockOccluded: boolean
  readonly dockOccludingWindows: readonly MacDockOccludingWindow[]
  readonly dockStatusLabelPresent: boolean
  readonly dockStatusLabelEqualToStart: boolean
  readonly dockProgressValues: readonly string[]
  readonly dockMissingReason?: string
  readonly positionAnswered?: boolean
}

export interface MacOsc9ProgressReading {
  readonly surfaces: readonly string[]
  readonly settleAfterPositionMs: number
  readonly baseline: MacProgressSurfaceSnapshot
  readonly baselineRepeat: MacProgressSurfaceSnapshot
  readonly paintedChanged: boolean
  readonly paintRestored: boolean
  readonly unknown7999: MacProgressSurfaceSnapshot
  readonly normal50: MacProgressSurfaceSnapshot
  readonly error50: MacProgressSurfaceSnapshot
  readonly indeterminate: MacProgressSurfaceSnapshot
  readonly cleared: MacProgressSurfaceSnapshot
}

export interface MacOsc9ProgressDriver {
  readonly readAuxSurfaces: (label: string) => Promise<{
    readonly windowReadable: boolean
    readonly windowMissingReason?: string
    readonly titleBar: string | null
    readonly tabBar: string
    readonly dockReadable: boolean
    readonly dockFound: boolean
    readonly dockFrame: MacDockIconFrame | null
    readonly dockDigest: string | undefined
    readonly dockOccluded: boolean
    readonly dockOccludingWindows: readonly MacDockOccludingWindow[]
    readonly dockStatusLabelPresent: boolean
    readonly dockStatusLabelEqualToStart: boolean
    readonly dockProgressValues: readonly string[]
    readonly dockMissingReason?: string
  }>
  readonly waitMs?: (ms: number) => Promise<void>
}

function normalizeSnapshot(snap: MacProgressSurfaceSnapshot): MacProgressSurfaceSnapshot {
  return {
    dockDigest: snap.dockDigest,
    dockFound: snap.dockFound,
    dockFrame: snap.dockFrame
      ? {
          height: snap.dockFrame.height,
          width: snap.dockFrame.width,
          x: snap.dockFrame.x,
          y: snap.dockFrame.y,
        }
      : null,
    ...(snap.dockMissingReason !== undefined && { dockMissingReason: snap.dockMissingReason }),
    dockOccluded: snap.dockOccluded,
    dockOccludingWindows: snap.dockOccludingWindows.map((w) => ({ layer: w.layer, number: w.number })),
    dockProgressValues: [...snap.dockProgressValues],
    dockReadable: snap.dockReadable,
    dockStatusLabelEqualToStart: snap.dockStatusLabelEqualToStart,
    dockStatusLabelPresent: snap.dockStatusLabelPresent,
    ...(snap.positionAnswered !== undefined && { positionAnswered: snap.positionAnswered }),
    tabBar: snap.tabBar,
    titleBar: snap.titleBar,
    windowDigest: snap.windowDigest,
    ...(snap.windowMissingReason !== undefined && { windowMissingReason: snap.windowMissingReason }),
    windowReadable: snap.windowReadable,
    ...(snap.windowRef !== undefined && { windowRef: snap.windowRef }),
  }
}

function sameSnapshot(a: MacProgressSurfaceSnapshot, b: MacProgressSurfaceSnapshot): boolean {
  return (
    a.windowDigest !== undefined &&
    a.windowDigest === b.windowDigest &&
    a.titleBar === b.titleBar &&
    a.tabBar === b.tabBar &&
    a.dockDigest !== undefined &&
    a.dockDigest === b.dockDigest &&
    a.dockStatusLabelPresent === b.dockStatusLabelPresent &&
    a.dockStatusLabelEqualToStart === b.dockStatusLabelEqualToStart &&
    JSON.stringify(a.dockProgressValues) === JSON.stringify(b.dockProgressValues)
  )
}

function readable(snap: MacProgressSurfaceSnapshot): string | undefined {
  if (!snap.windowDigest) return "whole-window capture reading is missing (no pixel digest)"
  if (!snap.windowReadable) {
    return `window Accessibility reading is missing${snap.windowMissingReason ? ` (${snap.windowMissingReason})` : ""}`
  }
  if (!snap.dockReadable) {
    return `Dock icon Accessibility reading is missing${snap.dockMissingReason ? ` (${snap.dockMissingReason})` : ""}`
  }
  if (!snap.dockFound) {
    return `Dock icon for this app is missing${snap.dockMissingReason ? ` (${snap.dockMissingReason})` : ""}`
  }
  if (snap.dockOccluded) {
    const cover =
      snap.dockOccludingWindows.length > 0
        ? `covered by window(s) ${snap.dockOccludingWindows.map((w) => `#${w.number} (layer ${w.layer})`).join(", ")}`
        : (snap.dockMissingReason ?? "occlusion check did not prove the icon unobstructed")
    return `Dock icon reading is occluded: ${cover}`
  }
  if (!snap.dockDigest) {
    return `Dock icon pixel digest reading is missing${snap.dockMissingReason ? ` (${snap.dockMissingReason})` : ""}`
  }
  return undefined
}

export function gradeMacOsc9Progress(
  rawReading: MacOsc9ProgressReading,
  frames: readonly ObservationFrame[] = [],
): ProbeCallbackResult {
  // Normalize nested objects so viprobe replay (which sorts decoded keys) serializes identically.
  const reading: MacOsc9ProgressReading = {
    surfaces: [...rawReading.surfaces],
    settleAfterPositionMs: rawReading.settleAfterPositionMs,
    baseline: normalizeSnapshot(rawReading.baseline),
    baselineRepeat: normalizeSnapshot(rawReading.baselineRepeat),
    paintedChanged: rawReading.paintedChanged,
    paintRestored: rawReading.paintRestored,
    unknown7999: normalizeSnapshot(rawReading.unknown7999),
    normal50: normalizeSnapshot(rawReading.normal50),
    error50: normalizeSnapshot(rawReading.error50),
    indeterminate: normalizeSnapshot(rawReading.indeterminate),
    cleared: normalizeSnapshot(rawReading.cleared),
  }

  const snaps: readonly [string, MacProgressSurfaceSnapshot, boolean][] = [
    ["baseline", reading.baseline, false],
    ["baseline-repeat", reading.baselineRepeat, false],
    ["made-up 9;7999", reading.unknown7999, true],
    ["9;4;1;50", reading.normal50, true],
    ["9;4;2;50", reading.error50, true],
    ["9;4;3", reading.indeterminate, true],
    ["9;4;0 clear", reading.cleared, true],
  ]
  for (const [label, snap, requirePosition] of snaps) {
    const err = readable(snap)
    if (err) return notTestedResult(`Open: ${label}: ${err}`, reading)
    if (requirePosition && snap.positionAnswered !== true) {
      return notTestedResult(`Open: ${label}: terminal did not answer CSI 6 n before the Dock settle wait`, reading)
    }
  }
  if (!sameSnapshot(reading.baseline, reading.baselineRepeat)) {
    return notTestedResult("Open: baseline across window, tab bar, title bar and Dock icon was not stable", reading)
  }
  if (!reading.paintedChanged || !reading.paintRestored) {
    return notTestedResult("Open: plain paint/restore sensitivity check failed on the window capture", reading)
  }
  if (!sameSnapshot(reading.baseline, reading.unknown7999)) {
    return notTestedResult(
      "Open: made-up OSC 9;7999 changed one of the four progress surfaces (window, tab bar, title bar, or Dock icon)",
      reading,
    )
  }

  const changedNormal = !sameSnapshot(reading.baseline, reading.normal50)
  const changedError = !sameSnapshot(reading.baseline, reading.error50)
  const changedIndeterminate = !sameSnapshot(reading.baseline, reading.indeterminate)
  const anyChanged = changedNormal || changedError || changedIndeterminate
  const restored = sameSnapshot(reading.baseline, reading.cleared)

  if (anyChanged) {
    if (!restored) {
      return notTestedResult(
        "Open: OSC 9;4 changed a surface (window, tab bar, title bar, or Dock icon), but OSC 9;4;0 did not restore the baseline",
        reading,
      )
    }
    const states = [
      changedNormal ? "9;4;1;50" : undefined,
      changedError ? "9;4;2;50" : undefined,
      changedIndeterminate ? "9;4;3" : undefined,
    ].filter((s): s is string => s !== undefined)
    const note = `OSC 9;4 (${states.join(", ")}) changed a progress surface and cleared cleanly on 9;4;0 while made-up 9;7999 left all four surfaces unchanged`
    return {
      pass: true,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "supported", reason: note }],
      observation: {
        outcome: "supported",
        assertionType: "screenshot",
        ...(frames.length > 0 && { frames: [...frames] }),
        ...(reading.normal50.windowRef && { screenshotRef: reading.normal50.windowRef }),
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "positive",
          expected: "OSC 9;4 changes window, tab bar, title bar, or Dock icon and clears on 9;4;0",
          observed: `${note}. Window picture at 50 percent: ${reading.normal50.windowRef}`,
        },
      ],
    }
  }

  if (!restored) {
    return notTestedResult("Open: clearing with OSC 9;4;0 drifted from the baseline across the four surfaces", reading)
  }

  return declaredUntestableResult(
    "Untestable (no way): OSC 9;4;1;50, 9;4;2;50 and 9;4;3 (beside made-up OSC 9;7999) left the window, tab bar, title bar and Dock icon unchanged in this run.",
    reading,
  )
}

function digestOf(frame: ObservationFrame): string | undefined {
  return frame.pixelsDigest ?? frame.regionDigest
}

const defaultWaitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Run the four-surface OSC 9;4 check on Terminal.app or Warp (window, tab bar, title bar, Dock icon). */
export async function macOsc9ProgressResult(
  ctx: TermProbeSource,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc9Progress
  const read = ctx.capture
  if (!driver || !read || ctx.captureKind === "text-cells") return fallback()
  // A Yes by pictures is stored only together with its pictures.
  const frames: ObservationFrame[] = []
  const capture: typeof read = async (request) => {
    const frame = await read(request)
    frames.push(frame)
    return frame
  }
  const waitMs = driver.waitMs ?? defaultWaitMs

  const snap = async (
    role: ObservationFrame["role"],
    label: string,
    positionAnswered?: boolean,
  ): Promise<MacProgressSurfaceSnapshot> => {
    const frame = await capture({ role, label })
    const aux = await driver.readAuxSurfaces(label)
    return {
      windowDigest: digestOf(frame),
      ...(frame.ref && { windowRef: frame.ref }),
      ...aux,
      ...(positionAnswered !== undefined && { positionAnswered }),
    }
  }

  const sendAndSettle = async (seq: string): Promise<boolean> => {
    ctx.write(seq)
    const pos = await ctx.queryCursorPosition()
    if (!pos) return false
    await waitMs(MAC_OSC9_DOCK_SETTLE_MS)
    return true
  }

  // Start clean and verify baseline stability + plain paint sensitivity. A blinking cursor would change the picture.
  ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25l")
  try {
    await ctx.queryCursorPosition()
    let baseline = await snap("control", "osc9-progress-baseline-1")
    let baselineRepeat = await snap("control", "osc9-progress-baseline-2")
    for (let reading = 3; reading <= MAC_OSC9_BASELINE_READINGS; reading += 1) {
      if (sameSnapshot(normalizeSnapshot(baseline), normalizeSnapshot(baselineRepeat))) break
      await waitMs(MAC_OSC9_DOCK_SETTLE_MS)
      baseline = baselineRepeat
      baselineRepeat = await snap("control", `osc9-progress-baseline-${reading}`)
    }

    ctx.write("\x1b[2;2HX")
    await ctx.queryCursorPosition()
    const paintedFrame = await capture({ role: "control", label: "osc9-progress-plain-paint" })
    ctx.write("\x1b[2;2H \x1b[H")
    await ctx.queryCursorPosition()
    const restoredFrame = await capture({ role: "control", label: "osc9-progress-plain-restore" })
    const paintedDigest = digestOf(paintedFrame)
    const restoredDigest = digestOf(restoredFrame)
    const paintedChanged =
      baseline.windowDigest !== undefined && paintedDigest !== undefined && paintedDigest !== baseline.windowDigest
    const paintRestored =
      baseline.windowDigest !== undefined && restoredDigest !== undefined && restoredDigest === baseline.windowDigest

    // Send made-up 9;7999 and every OSC 9;4 state, each followed by CSI 6 n + 1000 ms Dock settle wait.
    const unknownPos = await sendAndSettle("\x1b]9;7999\x07")
    const unknown7999 = await snap("control", "osc9-progress-unknown-7999", unknownPos)

    const normalPos = await sendAndSettle("\x1b]9;4;1;50\x07")
    const normal50 = await snap("target", "osc9-progress-normal-50", normalPos)

    const errorPos = await sendAndSettle("\x1b]9;4;2;50\x07")
    const error50 = await snap("target", "osc9-progress-error-50", errorPos)

    const indetPos = await sendAndSettle("\x1b]9;4;3\x07")
    const indeterminate = await snap("target", "osc9-progress-indeterminate", indetPos)

    const clearPos = await sendAndSettle("\x1b]9;4;0\x07")
    const cleared = await snap("target", "osc9-progress-clear", clearPos)

    return gradeMacOsc9Progress(
      {
        surfaces: [...MAC_OSC9_PROGRESS_SURFACES],
        settleAfterPositionMs: MAC_OSC9_DOCK_SETTLE_MS,
        baseline,
        baselineRepeat,
        paintedChanged,
        paintRestored,
        unknown7999,
        normal50,
        error50,
        indeterminate,
        cleared,
      },
      frames,
    )
  } finally {
    // Also after a failed picture: no progress left standing, cursor back.
    ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25h")
  }
}
