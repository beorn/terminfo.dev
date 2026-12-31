/**
 * Four-surface OSC 9;4 progress probe for Terminal.app and Warp on macOS (#34529 Piece 45 point 6).
 *
 * Inspects all four candidate progress surfaces in one run (read-only on the Dock, never clicking anything):
 * 1. window (whole-window PNG capture, hashed over decoded RGBA pixels),
 * 2. title bar (included in whole-window PNG + `window-state` AXTitle),
 * 3. tab bar (included in whole-window PNG + `window-state` AXTabGroup tabs),
 * 4. Dock icon (read-only `dock-icon` AX statusLabel/progressIndicators + Dock icon rect PNG hashed over decoded RGBA pixels).
 *
 * Sends in one run: baseline (`9;4;0`), plain paint/restore sensitivity check, made-up `9;7999` beside it,
 * `9;4;1;50` (normal), `9;4;2;50` (error), `9;4;3` (indeterminate), and clear `9;4;0`.
 * After every command (`9;7999`, `9;4;1;50`, `9;4;2;50`, `9;4;3`, `9;4;0`), waits for `CSI 6 n` reply and then
 * 1000 ms so the Dock has time to redraw before capturing.
 *
 * Grading (@cpo/term Dec 31 ruling, 7b5e5958):
 * - Nothing anywhere across all four surfaces (and `9;7999` unchanged) -> Untestable naming all four places
 *   (window, tab bar, title bar, Dock icon).
 * - Any of `9;4;1;50`, `9;4;2;50`, `9;4;3` changes one of the four surfaces AND clears back on `9;4;0`
 *   (while `9;7999` stays unchanged) -> Yes (`supported`).
 * - Any unreadable surface, missing `CSI 6 n` answer, failed control, or un-cleared change stays open (`probe-todo`).
 */
import { declaredUntestableResult, notTestedResult } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC9_PROGRESS_APPS: ReadonlySet<string> = new Set(["terminal-app", "warp"])

export const MAC_OSC9_PROGRESS_SURFACES = ["window", "tab bar", "title bar", "Dock icon"] as const

export const MAC_OSC9_DOCK_SETTLE_MS = 1_000

export interface MacProgressSurfaceSnapshot {
  readonly windowDigest: string | undefined
  readonly windowRef?: string
  readonly titleBar: string | null
  readonly tabBar: string
  readonly dockReadable: boolean
  readonly dockFound: boolean
  readonly dockDigest: string | undefined
  readonly dockRef?: string
  readonly dockStatusLabel: string | null
  readonly dockProgressValues: readonly string[]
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
    readonly titleBar: string | null
    readonly tabBar: string
    readonly dockReadable: boolean
    readonly dockFound: boolean
    readonly dockDigest: string | undefined
    readonly dockRef?: string
    readonly dockStatusLabel: string | null
    readonly dockProgressValues: readonly string[]
  }>
  readonly waitMs?: (ms: number) => Promise<void>
}

function sameSnapshot(a: MacProgressSurfaceSnapshot, b: MacProgressSurfaceSnapshot): boolean {
  return (
    a.windowDigest !== undefined &&
    a.windowDigest === b.windowDigest &&
    a.titleBar === b.titleBar &&
    a.tabBar === b.tabBar &&
    a.dockDigest !== undefined &&
    a.dockDigest === b.dockDigest &&
    a.dockStatusLabel === b.dockStatusLabel &&
    JSON.stringify(a.dockProgressValues) === JSON.stringify(b.dockProgressValues)
  )
}

function readable(snap: MacProgressSurfaceSnapshot): string | undefined {
  if (!snap.windowDigest) return "whole-window capture returned no pixel digest"
  if (!snap.dockReadable || !snap.dockFound || !snap.dockDigest) {
    return "Dock icon picture or Accessibility state was not readable"
  }
  return undefined
}

export function gradeMacOsc9Progress(reading: MacOsc9ProgressReading): ProbeCallbackResult {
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
        ...(reading.normal50.windowRef && { screenshotRef: reading.normal50.windowRef }),
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "positive",
          expected: "OSC 9;4 changes window, tab bar, title bar, or Dock icon and clears on 9;4;0",
          observed: note,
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
  const capture = ctx.capture
  if (!driver || !capture || ctx.captureKind === "text-cells") return fallback()
  const waitMs = driver.waitMs ?? defaultWaitMs

  const snap = async (
    role: ObservationFrame["role"],
    label: string,
    positionAnswered?: boolean,
  ): Promise<MacProgressSurfaceSnapshot> => {
    const win = await capture({ role, label: `extensions.osc9-progress: ${label}` })
    const aux = await driver.readAuxSurfaces(label)
    return {
      windowDigest: digestOf(win),
      windowRef: win.ref,
      ...aux,
      ...(positionAnswered !== undefined && { positionAnswered }),
    }
  }

  const sendAndSnap = async (
    sequence: string,
    role: ObservationFrame["role"],
    label: string,
  ): Promise<MacProgressSurfaceSnapshot> => {
    ctx.write(sequence)
    const pos = await ctx.queryCursorPosition()
    await waitMs(MAC_OSC9_DOCK_SETTLE_MS)
    return snap(role, label, pos !== null)
  }

  ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25l")
  try {
    const baseline = await snap("control", "baseline-1")
    const baselineRepeat = await snap("control", "baseline-2")

    ctx.write("\x1b[2;2HX")
    const painted = await capture({ role: "control", label: "extensions.osc9-progress: plain-paint" })
    ctx.write("\x1b[2;2H \x1b[H")
    const paintRestoredFrame = await capture({ role: "control", label: "extensions.osc9-progress: plain-restore" })
    const paintedChanged =
      baseline.windowDigest !== undefined &&
      digestOf(painted) !== undefined &&
      digestOf(painted) !== baseline.windowDigest
    const paintRestored = baseline.windowDigest !== undefined && digestOf(paintRestoredFrame) === baseline.windowDigest

    const unknown7999 = await sendAndSnap("\x1b]9;7999\x07", "control", "made-up-9-7999")
    const normal50 = await sendAndSnap("\x1b]9;4;1;50\x07", "target", "normal-50")
    const error50 = await sendAndSnap("\x1b]9;4;2;50\x07", "target", "error-50")
    const indeterminate = await sendAndSnap("\x1b]9;4;3\x07", "target", "indeterminate")
    const cleared = await sendAndSnap("\x1b]9;4;0\x07", "control", "cleared")

    return gradeMacOsc9Progress({
      surfaces: MAC_OSC9_PROGRESS_SURFACES,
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
    })
  } finally {
    ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25h")
  }
}
