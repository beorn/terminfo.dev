/**
 * Four-surface OSC 9;4 progress probe for Terminal.app and Warp on macOS (#34529 Piece 45 point 6).
 *
 * Inspects all four candidate progress surfaces in one run (read-only on the Dock, never clicking anything):
 * 1. window (whole-window PNG capture),
 * 2. title bar (included in whole-window PNG + `window-state` AXTitle),
 * 3. tab bar (included in whole-window PNG + `window-state` AXTabGroup tabs),
 * 4. Dock icon (read-only `dock-icon` AX statusLabel/progressIndicators + Dock icon rect PNG capture).
 *
 * Sends in one run: baseline (`9;4;0`), plain paint/restore sensitivity check, made-up `9;7999` beside it,
 * `9;4;1;50` (normal), `9;4;2;50` (error), `9;4;3` (indeterminate), and clear `9;4;0`.
 *
 * Grading (@cpo/term Dec 31 ruling):
 * - Nothing anywhere across all four surfaces (and `9;7999` unchanged):
 *   - No (`unsupported`) ONLY if another command showed progress on those surfaces in the same run;
 *   - otherwise Untestable naming all four places (window, tab bar, title bar, Dock icon).
 * - Any of `9;4;1;50`, `9;4;2;50`, `9;4;3` changes one of the four surfaces AND clears back on `9;4;0`
 *   (while `9;7999` stays unchanged) -> Yes (`supported`).
 * - Any unreadable surface, failed control, or un-cleared change stays open (`probe-todo`).
 */
import { declaredUntestableResult, notTestedResult } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC9_PROGRESS_APPS: ReadonlySet<string> = new Set(["terminal-app", "warp"])

export const MAC_OSC9_PROGRESS_SURFACES = ["window", "tab bar", "title bar", "Dock icon"] as const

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
}

export interface MacOsc9ProgressReading {
  readonly surfaces: readonly string[]
  readonly baseline: MacProgressSurfaceSnapshot
  readonly baselineRepeat: MacProgressSurfaceSnapshot
  readonly paintedChanged: boolean
  readonly paintRestored: boolean
  readonly unknown9799: MacProgressSurfaceSnapshot
  readonly normal50: MacProgressSurfaceSnapshot
  readonly error50: MacProgressSurfaceSnapshot
  readonly indeterminate: MacProgressSurfaceSnapshot
  readonly cleared: MacProgressSurfaceSnapshot
  readonly otherProgressControlShown?: boolean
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
  readonly otherProgressControlShown?: boolean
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
  const snaps: readonly [string, MacProgressSurfaceSnapshot][] = [
    ["baseline", reading.baseline],
    ["baseline-repeat", reading.baselineRepeat],
    ["made-up 9;7999", reading.unknown9799],
    ["9;4;1;50", reading.normal50],
    ["9;4;2;50", reading.error50],
    ["9;4;3", reading.indeterminate],
    ["9;4;0 clear", reading.cleared],
  ]
  for (const [label, snap] of snaps) {
    const err = readable(snap)
    if (err) return notTestedResult(`Open: ${label}: ${err}`, reading)
  }
  if (!sameSnapshot(reading.baseline, reading.baselineRepeat)) {
    return notTestedResult("Open: baseline across window, tab bar, title bar and Dock icon was not stable", reading)
  }
  if (!reading.paintedChanged || !reading.paintRestored) {
    return notTestedResult("Open: plain paint/restore sensitivity check failed on the window capture", reading)
  }
  if (!sameSnapshot(reading.baseline, reading.unknown9799)) {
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

  if (reading.otherProgressControlShown === true) {
    const note =
      "Another command showed progress on these surfaces in the same run, while OSC 9;4;1;50, 9;4;2;50 and 9;4;3 left the window, tab bar, title bar and Dock icon unchanged."
    return {
      pass: false,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "screenshot",
        ...(reading.normal50.windowRef && { screenshotRef: reading.normal50.windowRef }),
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "negative",
          expected: "OSC 9;4 shows progress on window, tab bar, title bar, or Dock icon",
          observed: note,
        },
      ],
    }
  }

  return declaredUntestableResult(
    "Untestable (no way): OSC 9;4;1;50, 9;4;2;50 and 9;4;3 (beside made-up OSC 9;7999) left the window, tab bar, title bar and Dock icon unchanged in this run, and no other command showed progress there.",
    reading,
  )
}

function digestOf(frame: ObservationFrame): string | undefined {
  return frame.pixelsDigest ?? frame.regionDigest
}

/** Run the four-surface OSC 9;4 check on Terminal.app or Warp (window, tab bar, title bar, Dock icon). */
export async function macOsc9ProgressResult(
  ctx: TermProbeSource,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc9Progress
  const capture = ctx.capture
  if (!driver || !capture || ctx.captureKind === "text-cells") return fallback()

  const snap = async (role: ObservationFrame["role"], label: string): Promise<MacProgressSurfaceSnapshot> => {
    const win = await capture({ role, label: `extensions.osc9-progress: ${label}` })
    const aux = await driver.readAuxSurfaces(label)
    return {
      windowDigest: digestOf(win),
      windowRef: win.ref,
      ...aux,
    }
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
      baseline.windowDigest !== undefined && digestOf(painted) !== undefined && digestOf(painted) !== baseline.windowDigest
    const paintRestored =
      baseline.windowDigest !== undefined && digestOf(paintRestoredFrame) === baseline.windowDigest

    ctx.write("\x1b]9;7999\x07")
    const unknown9799 = await snap("control", "made-up-9-7999")

    ctx.write("\x1b]9;4;1;50\x07")
    const normal50 = await snap("target", "normal-50")

    ctx.write("\x1b]9;4;2;50\x07")
    const error50 = await snap("target", "error-50")

    ctx.write("\x1b]9;4;3\x07")
    const indeterminate = await snap("target", "indeterminate")

    ctx.write("\x1b]9;4;0\x07")
    const cleared = await snap("control", "cleared")

    return gradeMacOsc9Progress({
      surfaces: MAC_OSC9_PROGRESS_SURFACES,
      baseline,
      baselineRepeat,
      paintedChanged,
      paintRestored,
      unknown9799,
      normal50,
      error50,
      indeterminate,
      cleared,
      ...(driver.otherProgressControlShown !== undefined && {
        otherProgressControlShown: driver.otherProgressControlShown,
      }),
    })
  } finally {
    ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25h")
  }
}
