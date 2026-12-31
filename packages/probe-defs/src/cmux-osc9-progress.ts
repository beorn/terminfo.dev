/**
 * cmux 0.65.2 OSC 9;4 progress probe reading the whole window (including the left sidebar as delivered)
 * plus cmux's own control socket (`sidebar-state` + `set-progress`/`clear-progress` control) (#34529 Piece 59).
 *
 * Privacy & ownership invariants:
 * - Never records other workspaces, window titles, paths, or status/progress labels.
 * - Uses top-level made-up OSC 99999 (`@cto 34624-cmux-ruling-1024`), because in cmux's Ghostty parser
 *   (`osc9.zig`) any non-ConEmu `OSC 9;<text>` such as `9;7999` parses as `show_desktop_notification`.
 * - Stops immediately and stays open if the sidebar is hidden as delivered (calibrated text area starts at
 *   `originX < CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X`), if focus leaves cmux, if a macOS prompt appears, or if
 *   `cmuxOnly` config changed.
 *
 * Grading (@cpo/term Piece 59):
 * - Yes (`supported`): `9;4;1;50` (or `9;4;2;50` / `9;4;3`) visibly changes the window/sidebar and `9;4;0`
 *   restores the exact start picture, while made-up OSC 99999 changes nothing and every `CSI 6 n` answers.
 * - No (`unsupported`): `9;4;1;50`, `9;4;2;50`, `9;4;3`, and `9;4;0` change nothing in the window or socket
 *   AND in the same run `cmux set-progress 0.5` visibly changes the same window/sidebar (and socket when
 *   readable) and `cmux clear-progress` restores the exact start picture.
 * - Open (`probe-todo`): anything else, including when the `cmux set-progress` control did not work.
 */
import { notTestedResult } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

/** Minimum calibrated text-area `originX` (px) proving cmux's left sidebar is visible as delivered. */
export const CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X = 50

export const CMUX_OSC9_SETTLE_MS = 500
export const CMUX_OSC9_BASELINE_READINGS = 6
export const CMUX_OSC9_POLL_ATTEMPTS = 5

/** Progress-only slice parsed from `cmux sidebar-state`. Never carries titles, labels, paths, or other workspaces. */
export interface CmuxSidebarProgressState {
  readonly readable: boolean
  readonly present: boolean
  readonly value: number | null
  readonly error?: string
}

export interface CmuxProgressSnapshot {
  readonly windowDigest: string | undefined
  readonly windowRef?: string
  readonly socketProgress: CmuxSidebarProgressState
  readonly positionAnswered?: boolean
}

export interface CmuxProgressControlReading {
  readonly setOk: boolean
  readonly setError?: string
  readonly afterSet: CmuxProgressSnapshot
  readonly clearOk: boolean
  readonly clearError?: string
  readonly afterClear: CmuxProgressSnapshot
}

export interface CmuxOsc9ProgressReading {
  readonly madeUpOsc: "99999"
  readonly sidebarShownAsDelivered: boolean
  readonly originX?: number
  readonly configOk: boolean
  readonly configReason?: string
  readonly focused: boolean
  readonly promptOwner: string | null
  readonly baseline?: CmuxProgressSnapshot
  readonly baselineRepeat?: CmuxProgressSnapshot
  readonly paintedChanged?: boolean
  readonly paintRestored?: boolean
  readonly madeUpControl?: CmuxProgressSnapshot
  readonly normal50?: CmuxProgressSnapshot
  readonly error50?: CmuxProgressSnapshot
  readonly indeterminate?: CmuxProgressSnapshot
  readonly cleared?: CmuxProgressSnapshot
  readonly socketControl?: CmuxProgressControlReading
}

export interface CmuxOsc9ProgressDriver {
  readonly checkOwnershipAndFocus: () => Promise<{
    readonly configOk: boolean
    readonly configReason?: string
    readonly focused: boolean
    readonly promptOwner: string | null
  }>
  readonly readSidebarProgress: () => Promise<CmuxSidebarProgressState>
  readonly setProgressControl: (fraction: number) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly clearProgressControl: () => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly waitMs?: (ms: number) => Promise<void>
}

function normalizeSocket(s: CmuxSidebarProgressState): CmuxSidebarProgressState {
  return {
    ...(s.error !== undefined && { error: s.error }),
    present: s.present,
    readable: s.readable,
    value: s.value,
  }
}

function normalizeSnapshot(snap: CmuxProgressSnapshot): CmuxProgressSnapshot {
  return {
    ...(snap.positionAnswered !== undefined && { positionAnswered: snap.positionAnswered }),
    socketProgress: normalizeSocket(snap.socketProgress),
    windowDigest: snap.windowDigest,
    ...(snap.windowRef !== undefined && { windowRef: snap.windowRef }),
  }
}

function sameSocketProgress(a: CmuxSidebarProgressState, b: CmuxSidebarProgressState): boolean {
  if (!a.readable && !b.readable) return true
  return a.readable === b.readable && a.present === b.present && a.value === b.value
}

function sameSnapshot(a: CmuxProgressSnapshot, b: CmuxProgressSnapshot): boolean {
  return (
    a.windowDigest !== undefined &&
    a.windowDigest === b.windowDigest &&
    sameSocketProgress(a.socketProgress, b.socketProgress)
  )
}

function digestOf(frame: ObservationFrame): string | undefined {
  return frame.pixelsDigest ?? frame.regionDigest
}

export function gradeCmuxOsc9Progress(
  rawReading: CmuxOsc9ProgressReading,
  frames: readonly ObservationFrame[] = [],
): ProbeCallbackResult {
  const reading: CmuxOsc9ProgressReading = {
    ...(rawReading.baseline && { baseline: normalizeSnapshot(rawReading.baseline) }),
    ...(rawReading.baselineRepeat && { baselineRepeat: normalizeSnapshot(rawReading.baselineRepeat) }),
    ...(rawReading.cleared && { cleared: normalizeSnapshot(rawReading.cleared) }),
    configOk: rawReading.configOk,
    ...(rawReading.configReason !== undefined && { configReason: rawReading.configReason }),
    ...(rawReading.error50 && { error50: normalizeSnapshot(rawReading.error50) }),
    focused: rawReading.focused,
    ...(rawReading.indeterminate && { indeterminate: normalizeSnapshot(rawReading.indeterminate) }),
    ...(rawReading.madeUpControl && { madeUpControl: normalizeSnapshot(rawReading.madeUpControl) }),
    madeUpOsc: rawReading.madeUpOsc,
    ...(rawReading.normal50 && { normal50: normalizeSnapshot(rawReading.normal50) }),
    ...(rawReading.originX !== undefined && { originX: rawReading.originX }),
    ...(rawReading.paintRestored !== undefined && { paintRestored: rawReading.paintRestored }),
    ...(rawReading.paintedChanged !== undefined && { paintedChanged: rawReading.paintedChanged }),
    promptOwner: rawReading.promptOwner,
    sidebarShownAsDelivered: rawReading.sidebarShownAsDelivered,
    ...(rawReading.socketControl && {
      socketControl: {
        afterClear: normalizeSnapshot(rawReading.socketControl.afterClear),
        afterSet: normalizeSnapshot(rawReading.socketControl.afterSet),
        ...(rawReading.socketControl.clearError !== undefined && { clearError: rawReading.socketControl.clearError }),
        clearOk: rawReading.socketControl.clearOk,
        ...(rawReading.socketControl.setError !== undefined && { setError: rawReading.socketControl.setError }),
        setOk: rawReading.socketControl.setOk,
      },
    }),
  }

  if (!reading.sidebarShownAsDelivered) {
    return notTestedResult(
      `Open: cmux sidebar is hidden as delivered (calibrated text area originX=${String(reading.originX)} < ${CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X}px); stopped without grading`,
      reading,
    )
  }
  if (!reading.configOk) {
    return notTestedResult(`Open: ${reading.configReason ?? "cmuxOnly config guard failed"}`, reading)
  }
  if (reading.promptOwner !== null) {
    return notTestedResult(`Open: macOS prompt (${reading.promptOwner}) appeared during cmux progress check`, reading)
  }
  if (!reading.focused) {
    return notTestedResult("Open: cmux window lost focus during progress check", reading)
  }

  const { baseline, baselineRepeat, madeUpControl, normal50, error50, indeterminate, cleared } = reading
  if (!baseline || !baselineRepeat || !madeUpControl || !normal50 || !error50 || !indeterminate || !cleared) {
    return notTestedResult("Open: cmux progress check is missing required capture snapshots", reading)
  }

  const requiredSnaps: readonly [string, CmuxProgressSnapshot, boolean][] = [
    ["baseline", baseline, false],
    ["baseline-repeat", baselineRepeat, false],
    ["made-up OSC 99999", madeUpControl, true],
    ["9;4;1;50", normal50, true],
    ["9;4;2;50", error50, true],
    ["9;4;3", indeterminate, true],
    ["9;4;0 clear", cleared, true],
  ]
  for (const [label, snap, requirePos] of requiredSnaps) {
    if (!snap.windowDigest) {
      return notTestedResult(`Open: ${label}: whole-window capture returned no pixel digest`, reading)
    }
    if (requirePos && snap.positionAnswered !== true) {
      return notTestedResult(`Open: ${label}: cmux did not answer CSI 6 n`, reading)
    }
  }
  // A read of sidebar-state that failed is unknown, never "no progress": it is readable everywhere or used nowhere.
  const control = reading.socketControl
  const socketReads = [...requiredSnaps.map(([, snap]) => snap), ...(control ? [control.afterSet, control.afterClear] : [])]
  const socketReadable = baseline.socketProgress.readable
  if (socketReads.some((snap) => snap.socketProgress.readable !== socketReadable)) {
    return notTestedResult("Open: cmux sidebar-state could be read at some steps and not at others", reading)
  }
  if (!sameSnapshot(baseline, baselineRepeat)) {
    return notTestedResult("Open: cmux baseline across whole window and sidebar-state was not stable", reading)
  }
  if (baseline.socketProgress.readable && baseline.socketProgress.present) {
    return notTestedResult("Open: cmux sidebar already had an active progress bar before OSC 9;4 started", reading)
  }
  if (reading.paintedChanged !== true || reading.paintRestored !== true) {
    return notTestedResult("Open: plain paint/restore sensitivity check failed on cmux whole-window capture", reading)
  }
  if (!sameSnapshot(baseline, madeUpControl)) {
    return notTestedResult("Open: made-up OSC 99999 changed cmux window or sidebar progress state", reading)
  }

  const normalWindowChanged = normal50.windowDigest !== baseline.windowDigest
  const errorWindowChanged = error50.windowDigest !== baseline.windowDigest
  const indetWindowChanged = indeterminate.windowDigest !== baseline.windowDigest
  const anyWindowChanged = normalWindowChanged || errorWindowChanged || indetWindowChanged

  const anySocketChanged =
    (normal50.socketProgress.readable && normal50.socketProgress.present) ||
    (error50.socketProgress.readable && error50.socketProgress.present) ||
    (indeterminate.socketProgress.readable && indeterminate.socketProgress.present)

  const windowRestored = cleared.windowDigest === baseline.windowDigest
  const socketRestored = !cleared.socketProgress.readable || !cleared.socketProgress.present

  if (anyWindowChanged) {
    if (!windowRestored || !socketRestored) {
      return notTestedResult(
        "Open: OSC 9;4 changed cmux's window/sidebar, but OSC 9;4;0 did not restore the start picture and sidebar state",
        reading,
      )
    }
    const shown = [
      ...(normalWindowChanged ? [{ state: "9;4;1;50", snap: normal50 }] : []),
      ...(errorWindowChanged ? [{ state: "9;4;2;50", snap: error50 }] : []),
      ...(indetWindowChanged ? [{ state: "9;4;3", snap: indeterminate }] : []),
    ]
    const picture = shown[0]!
    const note = `OSC 9;4 (${shown.map((one) => one.state).join(", ")}) changed the picture of cmux's whole window and cleared back on 9;4;0 while made-up OSC 99999 left it unchanged`
    return {
      pass: true,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "supported", reason: note }],
      observation: {
        outcome: "supported",
        assertionType: "screenshot",
        ...(frames.length > 0 && { frames: [...frames] }),
        ...(picture.snap.windowRef && { screenshotRef: picture.snap.windowRef }),
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "positive",
          expected: "OSC 9;4 changes cmux's window and clears back on 9;4;0 while made-up OSC 99999 changes nothing",
          observed: `${note}. OSC ${picture.state} picture: ${picture.snap.windowRef}`,
        },
      ],
    }
  }

  if (anySocketChanged) {
    return notTestedResult(
      "Open: cmux sidebar-state socket reported progress after OSC 9;4, but the whole-window picture did not change",
      reading,
    )
  }

  if (!windowRestored || !socketRestored) {
    return notTestedResult("Open: cmux window or sidebar state drifted after OSC 9;4;0 clear", reading)
  }

  // Nothing changed on OSC 9;4 anywhere: a No requires the in-run `cmux set-progress` control to have worked.
  if (!control) {
    return notTestedResult("Open: OSC 9;4 changed nothing, and no cmux set-progress control ran", reading)
  }
  if (!control.setOk) {
    return notTestedResult(
      `Open: OSC 9;4 changed nothing, and cmux set-progress control failed${control.setError ? ` (${control.setError})` : ""}`,
      reading,
    )
  }
  if (!control.afterSet.windowDigest || control.afterSet.windowDigest === baseline.windowDigest) {
    return notTestedResult(
      "Open: OSC 9;4 changed nothing, and cmux set-progress control did not visibly change the captured window/sidebar",
      reading,
    )
  }
  if (control.afterSet.socketProgress.readable && !control.afterSet.socketProgress.present) {
    return notTestedResult(
      "Open: cmux set-progress changed pixels, but cmux sidebar-state still reported no progress",
      reading,
    )
  }
  if (!control.clearOk) {
    return notTestedResult(
      `Open: cmux set-progress changed the sidebar, but cmux clear-progress failed${control.clearError ? ` (${control.clearError})` : ""}`,
      reading,
    )
  }
  if (!control.afterClear.windowDigest || control.afterClear.windowDigest !== baseline.windowDigest) {
    return notTestedResult(
      "Open: cmux set-progress changed the sidebar, but cmux clear-progress did not restore the start picture",
      reading,
    )
  }
  if (control.afterClear.socketProgress.readable && control.afterClear.socketProgress.present) {
    return notTestedResult(
      "Open: cmux clear-progress restored pixels, but cmux sidebar-state still reported active progress",
      reading,
    )
  }

  const note =
    `OSC 9;4 (1;50, 2;50, 3) changed ${socketReadable ? "neither the picture of cmux's whole window nor sidebar-state" : "nothing in the picture of cmux's whole window"}, ` +
    "while cmux set-progress visibly drew progress in the same sidebar and cmux clear-progress restored the start picture"
  return {
    pass: false,
    note,
    response: JSON.stringify(reading),
    tests: [{ id: "criterion", status: "unsupported", reason: note }],
    observation: {
      outcome: "unsupported",
      assertionType: "screenshot",
      ...(frames.length > 0 && { frames: [...frames] }),
      ...(normal50.windowRef && { screenshotRef: normal50.windowRef }),
      note,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "negative",
        expected:
          "OSC 9;4 draws progress in cmux's sidebar like cmux set-progress does in the same window and clears on 9;4;0",
        observed: `${note}. OSC 9;4;1;50 picture: ${normal50.windowRef}; cmux set-progress control picture: ${control.afterSet.windowRef}`,
      },
    ],
  }
}

const defaultWaitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Run the cmux whole-window sidebar + control-socket OSC 9;4 progress check (#34529 Piece 59). */
export async function cmuxOsc9ProgressResult(
  ctx: TermProbeSource,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.cmuxOsc9Progress
  const read = ctx.capture
  if (!driver || !read || ctx.captureKind === "text-cells") return fallback()

  const frames: ObservationFrame[] = []
  const capture: typeof read = async (request) => {
    const frame = await read(request)
    frames.push(frame)
    return frame
  }

  let originX: number | undefined
  if (ctx.captureGeometry) {
    const originFrame = await read({
      role: "control",
      label: "cmux-osc9-sidebar-origin",
      cells: { top: 1, left: 1, bottom: 1, right: 1 },
      pixelGeometry: ctx.captureGeometry.geometry,
    })
    originX = originFrame.cellCrop?.origin.x
  }
  const sidebarShownAsDelivered = originX !== undefined && originX >= CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X
  const initialGuard = await driver.checkOwnershipAndFocus()
  if (!sidebarShownAsDelivered || !initialGuard.configOk || !initialGuard.focused || initialGuard.promptOwner !== null) {
    return gradeCmuxOsc9Progress({
      madeUpOsc: "99999",
      sidebarShownAsDelivered,
      ...(originX !== undefined && { originX }),
      configOk: initialGuard.configOk,
      ...(initialGuard.configReason !== undefined && { configReason: initialGuard.configReason }),
      focused: initialGuard.focused,
      promptOwner: initialGuard.promptOwner,
    })
  }
  const waitMs = driver.waitMs ?? defaultWaitMs

  const snap = async (
    role: ObservationFrame["role"],
    label: string,
    positionAnswered?: boolean,
  ): Promise<CmuxProgressSnapshot> => {
    const frame = await capture({ role, label })
    const socketProgress = await driver.readSidebarProgress()
    return {
      windowDigest: digestOf(frame),
      ...(frame.ref && { windowRef: frame.ref }),
      socketProgress,
      ...(positionAnswered !== undefined && { positionAnswered }),
    }
  }

  const sendAndSettle = async (seq: string): Promise<boolean> => {
    ctx.write(seq)
    const pos = await ctx.queryCursorPosition()
    if (!pos) return false
    await waitMs(CMUX_OSC9_SETTLE_MS)
    return true
  }

  ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25l")
  let controlSetAttempted = false
  try {
    await ctx.queryCursorPosition()
    let baseline = await snap("control", "cmux-osc9-baseline-1")
    let baselineRepeat = await snap("control", "cmux-osc9-baseline-2")
    for (let reading = 3; reading <= CMUX_OSC9_BASELINE_READINGS; reading += 1) {
      if (sameSnapshot(normalizeSnapshot(baseline), normalizeSnapshot(baselineRepeat))) break
      await waitMs(CMUX_OSC9_SETTLE_MS)
      baseline = baselineRepeat
      baselineRepeat = await snap("control", `cmux-osc9-baseline-${reading}`)
    }

    ctx.write("\x1b[2;2HX")
    await ctx.queryCursorPosition()
    const paintedFrame = await capture({ role: "control", label: "cmux-osc9-plain-paint" })
    ctx.write("\x1b[2;2H \x1b[H")
    await ctx.queryCursorPosition()
    const restoredFrame = await capture({ role: "control", label: "cmux-osc9-plain-restore" })
    const paintedDigest = digestOf(paintedFrame)
    const restoredDigest = digestOf(restoredFrame)
    const paintedChanged =
      baseline.windowDigest !== undefined && paintedDigest !== undefined && paintedDigest !== baseline.windowDigest
    const paintRestored =
      baseline.windowDigest !== undefined && restoredDigest !== undefined && restoredDigest === baseline.windowDigest

    const madeUpPos = await sendAndSettle("\x1b]99999\x07")
    const madeUpControl = await snap("control", "cmux-osc9-made-up-99999", madeUpPos)

    const normalPos = await sendAndSettle("\x1b]9;4;1;50\x07")
    let normal50 = await snap("target", "cmux-osc9-normal-50", normalPos)
    for (let attempt = 2; normal50.windowDigest === baseline.windowDigest && attempt <= 3; attempt += 1) {
      await waitMs(CMUX_OSC9_SETTLE_MS)
      normal50 = await snap("target", `cmux-osc9-normal-50-${attempt}`, normalPos)
    }

    // Each form gets as many looks as the set-progress control below: a silent one must have had the same time.
    const errorPos = await sendAndSettle("\x1b]9;4;2;50\x07")
    let error50 = await snap("target", "cmux-osc9-error-50", errorPos)
    for (let attempt = 2; error50.windowDigest === baseline.windowDigest && attempt <= 3; attempt += 1) {
      await waitMs(CMUX_OSC9_SETTLE_MS)
      error50 = await snap("target", `cmux-osc9-error-50-${attempt}`, errorPos)
    }

    const indetPos = await sendAndSettle("\x1b]9;4;3\x07")
    let indeterminate = await snap("target", "cmux-osc9-indeterminate", indetPos)
    for (let attempt = 2; indeterminate.windowDigest === baseline.windowDigest && attempt <= 3; attempt += 1) {
      await waitMs(CMUX_OSC9_SETTLE_MS)
      indeterminate = await snap("target", `cmux-osc9-indeterminate-${attempt}`, indetPos)
    }

    const clearPos = await sendAndSettle("\x1b]9;4;0\x07")
    let cleared = await snap("control", "cmux-osc9-cleared", clearPos)
    for (
      let attempt = 2;
      cleared.windowDigest !== baseline.windowDigest && attempt <= CMUX_OSC9_POLL_ATTEMPTS;
      attempt += 1
    ) {
      await waitMs(CMUX_OSC9_SETTLE_MS)
      cleared = await snap("control", `cmux-osc9-cleared-${attempt}`, clearPos)
    }

    const oscChangedAnything =
      normal50.windowDigest !== baseline.windowDigest ||
      error50.windowDigest !== baseline.windowDigest ||
      indeterminate.windowDigest !== baseline.windowDigest ||
      (normal50.socketProgress.readable && normal50.socketProgress.present) ||
      (error50.socketProgress.readable && error50.socketProgress.present) ||
      (indeterminate.socketProgress.readable && indeterminate.socketProgress.present)

    let socketControl: CmuxProgressControlReading | undefined
    if (!oscChangedAnything && sameSnapshot(normalizeSnapshot(baseline), normalizeSnapshot(madeUpControl))) {
      controlSetAttempted = true
      const setRes = await driver.setProgressControl(0.5)
      await waitMs(CMUX_OSC9_SETTLE_MS)
      let afterSet = await snap("control", "cmux-osc9-control-set-progress")
      if (setRes.ok) {
        for (let attempt = 2; afterSet.windowDigest === baseline.windowDigest && attempt <= 3; attempt += 1) {
          await waitMs(CMUX_OSC9_SETTLE_MS)
          afterSet = await snap("control", `cmux-osc9-control-set-progress-${attempt}`)
        }
      }
      const clearRes = await driver.clearProgressControl()
      controlSetAttempted = false
      await waitMs(CMUX_OSC9_SETTLE_MS)
      let afterClear = await snap("control", "cmux-osc9-control-clear-progress")
      if (clearRes.ok) {
        for (
          let attempt = 2;
          afterClear.windowDigest !== baseline.windowDigest && attempt <= CMUX_OSC9_POLL_ATTEMPTS;
          attempt += 1
        ) {
          await waitMs(CMUX_OSC9_SETTLE_MS)
          afterClear = await snap("control", `cmux-osc9-control-clear-progress-${attempt}`)
        }
      }
      socketControl = {
        setOk: setRes.ok,
        ...(setRes.error !== undefined && { setError: setRes.error }),
        afterSet,
        clearOk: clearRes.ok,
        ...(clearRes.error !== undefined && { clearError: clearRes.error }),
        afterClear,
      }
    }

    const finalGuard = await driver.checkOwnershipAndFocus()
    return gradeCmuxOsc9Progress(
      {
        madeUpOsc: "99999",
        sidebarShownAsDelivered,
        ...(originX !== undefined && { originX }),
        configOk: finalGuard.configOk,
        ...(finalGuard.configReason !== undefined && { configReason: finalGuard.configReason }),
        focused: finalGuard.focused,
        promptOwner: finalGuard.promptOwner,
        baseline,
        baselineRepeat,
        paintedChanged,
        paintRestored,
        madeUpControl,
        normal50,
        error50,
        indeterminate,
        cleared,
        ...(socketControl && { socketControl }),
      },
      frames,
    )
  } finally {
    if (controlSetAttempted) {
      try {
        await driver.clearProgressControl()
      } catch {
        // Best-effort cleanup of the positive control bar before restoring terminal state.
      }
    }
    ctx.write("\x1b]9;4;0\x07\x1b[?25h\x1b[2J\x1b[H")
  }
}
