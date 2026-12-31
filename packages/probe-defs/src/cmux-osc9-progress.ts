/**
 * cmux 0.65.2 OSC 9;4 progress probe reading the whole window (including the left sidebar as delivered)
 * plus cmux's own control socket (`sidebar-state` + `set-progress`/`clear-progress` control)
 * (#34529 Piece 59 & @dev/43 repair).
 *
 * Privacy & ownership invariants:
 * - Never records other workspaces, window titles, paths, or status/progress labels.
 * - Uses top-level made-up OSC 99999 (`@cto 34624-cmux-ruling-1024`), because in cmux's Ghostty parser
 *   (`osc9.zig`) any non-ConEmu `OSC 9;<text>` such as `9;7999` parses as `show_desktop_notification`.
 * - Stops immediately and stays open if the sidebar is hidden as delivered, if workspace binding fails,
 *   if focus leaves cmux, if a macOS prompt appears, or if `cmuxOnly` config changed.
 * - Checks ownership, workspace binding, focus, and prompts at start, right BEFORE `set-progress`, and at end.
 * - Retains EVERY look of every step (including controls) in the record: a failed sidebar read on any look
 *   when another look was readable -> Open; progress observed at ANY look -> never a No; replay of
 *   `gradeCmuxOsc9Progress` decides strictly from the retained looks.
 * - Cleanup failure (`clear-progress` returning `ok: false` or throwing) is always recorded and keeps the row Open.
 */
import { notTestedResult } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

/** Minimum calibrated text-area `originX` (px) proving cmux's left sidebar is visible as delivered. */
export const CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X = 50

export const CMUX_OSC9_SETTLE_MS = 500
export const CMUX_OSC9_BASELINE_READINGS = 6
export const CMUX_OSC9_POLL_ATTEMPTS = 5
export const CMUX_OSC9_EFFECT_LOOKS = 3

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

export interface CmuxOwnershipGuardState {
  readonly configOk: boolean
  readonly configReason?: string
  readonly focused: boolean
  readonly promptOwner: string | null
}

export interface CmuxProgressControlReading {
  readonly setOk: boolean
  readonly setError?: string
  readonly afterSetLooks: readonly CmuxProgressSnapshot[]
  readonly clearOk: boolean
  readonly clearError?: string
  readonly afterClearLooks: readonly CmuxProgressSnapshot[]
}

export interface CmuxOsc9ProgressReading {
  readonly madeUpOsc: "99999"
  readonly sidebarShownAsDelivered: boolean
  readonly originX?: number
  readonly configOk: boolean
  readonly configReason?: string
  readonly focused: boolean
  readonly promptOwner: string | null
  readonly preControlGuard?: CmuxOwnershipGuardState
  readonly cleanupError?: string
  readonly baselineLooks?: readonly CmuxProgressSnapshot[]
  readonly paintedChanged?: boolean
  readonly paintRestored?: boolean
  readonly madeUpLooks?: readonly CmuxProgressSnapshot[]
  readonly normal50Looks?: readonly CmuxProgressSnapshot[]
  readonly error50Looks?: readonly CmuxProgressSnapshot[]
  readonly indeterminateLooks?: readonly CmuxProgressSnapshot[]
  readonly clearedLooks?: readonly CmuxProgressSnapshot[]
  readonly socketControl?: CmuxProgressControlReading
}

export interface CmuxOsc9ProgressDriver {
  readonly checkOwnershipAndFocus: () => Promise<CmuxOwnershipGuardState>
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

function normalizeGuard(guard: CmuxOwnershipGuardState): CmuxOwnershipGuardState {
  return {
    configOk: guard.configOk,
    ...(guard.configReason !== undefined && { configReason: guard.configReason }),
    focused: guard.focused,
    promptOwner: guard.promptOwner,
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

function checkGuardFailure(guard: CmuxOwnershipGuardState, when: string): string | undefined {
  if (!guard.configOk) return guard.configReason ?? `cmux ownership/config guard failed ${when}`
  if (guard.promptOwner !== null) return `macOS prompt (${guard.promptOwner}) appeared ${when}`
  if (!guard.focused) return `cmux window lost focus ${when}`
  return undefined
}

export function gradeCmuxOsc9Progress(
  rawReading: CmuxOsc9ProgressReading,
  frames: readonly ObservationFrame[] = [],
): ProbeCallbackResult {
  const reading: CmuxOsc9ProgressReading = {
    ...(rawReading.baselineLooks && { baselineLooks: rawReading.baselineLooks.map(normalizeSnapshot) }),
    ...(rawReading.cleanupError !== undefined && { cleanupError: rawReading.cleanupError }),
    ...(rawReading.clearedLooks && { clearedLooks: rawReading.clearedLooks.map(normalizeSnapshot) }),
    configOk: rawReading.configOk,
    ...(rawReading.configReason !== undefined && { configReason: rawReading.configReason }),
    ...(rawReading.error50Looks && { error50Looks: rawReading.error50Looks.map(normalizeSnapshot) }),
    focused: rawReading.focused,
    ...(rawReading.indeterminateLooks && { indeterminateLooks: rawReading.indeterminateLooks.map(normalizeSnapshot) }),
    ...(rawReading.madeUpLooks && { madeUpLooks: rawReading.madeUpLooks.map(normalizeSnapshot) }),
    madeUpOsc: rawReading.madeUpOsc,
    ...(rawReading.normal50Looks && { normal50Looks: rawReading.normal50Looks.map(normalizeSnapshot) }),
    ...(rawReading.originX !== undefined && { originX: rawReading.originX }),
    ...(rawReading.paintRestored !== undefined && { paintRestored: rawReading.paintRestored }),
    ...(rawReading.paintedChanged !== undefined && { paintedChanged: rawReading.paintedChanged }),
    ...(rawReading.preControlGuard && { preControlGuard: normalizeGuard(rawReading.preControlGuard) }),
    promptOwner: rawReading.promptOwner,
    sidebarShownAsDelivered: rawReading.sidebarShownAsDelivered,
    ...(rawReading.socketControl && {
      socketControl: {
        afterClearLooks: rawReading.socketControl.afterClearLooks.map(normalizeSnapshot),
        afterSetLooks: rawReading.socketControl.afterSetLooks.map(normalizeSnapshot),
        ...(rawReading.socketControl.clearError !== undefined && { clearError: rawReading.socketControl.clearError }),
        clearOk: rawReading.socketControl.clearOk,
        ...(rawReading.socketControl.setError !== undefined && { setError: rawReading.socketControl.setError }),
        setOk: rawReading.socketControl.setOk,
      },
    }),
  }

  if (reading.cleanupError !== undefined) {
    return notTestedResult(`Open: cmux clear-progress cleanup failed (${reading.cleanupError})`, reading)
  }
  if (!reading.sidebarShownAsDelivered) {
    return notTestedResult(
      `Open: cmux sidebar is hidden as delivered (calibrated text area originX=${String(reading.originX)} < ${CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X}px); stopped without grading`,
      reading,
    )
  }
  if (reading.preControlGuard) {
    const preErr = checkGuardFailure(reading.preControlGuard, "right before cmux set-progress")
    if (preErr) return notTestedResult(`Open: ${preErr}`, reading)
  }
  const mainGuardErr = checkGuardFailure(reading, "during cmux progress check")
  if (mainGuardErr) return notTestedResult(`Open: ${mainGuardErr}`, reading)

  const { baselineLooks, madeUpLooks, normal50Looks, error50Looks, indeterminateLooks, clearedLooks } = reading
  if (
    !baselineLooks ||
    baselineLooks.length < 2 ||
    !madeUpLooks ||
    madeUpLooks.length === 0 ||
    !normal50Looks ||
    normal50Looks.length === 0 ||
    !error50Looks ||
    error50Looks.length === 0 ||
    !indeterminateLooks ||
    indeterminateLooks.length === 0 ||
    !clearedLooks ||
    clearedLooks.length === 0
  ) {
    return notTestedResult("Open: cmux progress check is missing required capture snapshots", reading)
  }

  const baseline = baselineLooks[baselineLooks.length - 2]!
  const baselineRepeat = baselineLooks[baselineLooks.length - 1]!
  const control = reading.socketControl

  const stepGroups: readonly (readonly [string, readonly CmuxProgressSnapshot[], boolean])[] = [
    ["baseline", baselineLooks, false],
    ["made-up OSC 99999", madeUpLooks, true],
    ["9;4;1;50", normal50Looks, true],
    ["9;4;2;50", error50Looks, true],
    ["9;4;3", indeterminateLooks, true],
    ["9;4;0 clear", clearedLooks, true],
    ...(control
      ? ([
          ["cmux set-progress", control.afterSetLooks, false],
          ["cmux clear-progress", control.afterClearLooks, false],
        ] as const)
      : []),
  ]

  const allLooks: CmuxProgressSnapshot[] = []
  for (const [label, looks, requirePos] of stepGroups) {
    if (looks.length === 0) {
      return notTestedResult(`Open: ${label}: missing capture looks`, reading)
    }
    for (const snap of looks) {
      allLooks.push(snap)
      if (!snap.windowDigest) {
        return notTestedResult(`Open: ${label}: whole-window capture returned no pixel digest`, reading)
      }
      if (requirePos && snap.positionAnswered !== true) {
        return notTestedResult(`Open: ${label}: cmux did not answer CSI 6 n`, reading)
      }
    }
  }

  // Every look counts: a failed sidebar-state read on ANY look when any other look succeeded is unknown -> Open.
  const anySocketReadable = allLooks.some((snap) => snap.socketProgress.readable)
  const anySocketUnreadable = allLooks.some((snap) => !snap.socketProgress.readable)
  if (anySocketReadable && anySocketUnreadable) {
    return notTestedResult("Open: cmux sidebar-state failed on at least one look while readable on others", reading)
  }
  const socketReadable = anySocketReadable

  if (!sameSnapshot(baseline, baselineRepeat)) {
    return notTestedResult("Open: cmux baseline across whole window and sidebar-state was not stable", reading)
  }
  if (baselineLooks.some((snap) => snap.socketProgress.readable && snap.socketProgress.present)) {
    return notTestedResult("Open: cmux sidebar already had an active progress bar before OSC 9;4 started", reading)
  }
  if (reading.paintedChanged !== true || reading.paintRestored !== true) {
    return notTestedResult("Open: plain paint/restore sensitivity check failed on cmux whole-window capture", reading)
  }
  if (madeUpLooks.some((snap) => !sameSnapshot(baseline, snap))) {
    return notTestedResult("Open: made-up OSC 99999 changed cmux window or sidebar progress state", reading)
  }

  // Progress seen at ANY look (1, 2, or 3) counts — never dropped when polling continues.
  const normalChangedLook = normal50Looks.find((snap) => snap.windowDigest !== baseline.windowDigest)
  const errorChangedLook = error50Looks.find((snap) => snap.windowDigest !== baseline.windowDigest)
  const indetChangedLook = indeterminateLooks.find((snap) => snap.windowDigest !== baseline.windowDigest)
  const anyWindowChanged =
    normalChangedLook !== undefined || errorChangedLook !== undefined || indetChangedLook !== undefined

  const oscLooks = [...normal50Looks, ...error50Looks, ...indeterminateLooks]
  const anySocketChanged = oscLooks.some((snap) => snap.socketProgress.readable && snap.socketProgress.present)

  const clearedFinal = clearedLooks[clearedLooks.length - 1]!
  const windowRestored = clearedFinal.windowDigest === baseline.windowDigest
  const socketRestored = !clearedFinal.socketProgress.readable || !clearedFinal.socketProgress.present

  if (anyWindowChanged) {
    if (!windowRestored || !socketRestored) {
      return notTestedResult(
        "Open: OSC 9;4 changed cmux's window/sidebar, but OSC 9;4;0 did not restore the start picture and sidebar state",
        reading,
      )
    }
    const shown = [
      ...(normalChangedLook ? [{ state: "9;4;1;50", snap: normalChangedLook }] : []),
      ...(errorChangedLook ? [{ state: "9;4;2;50", snap: errorChangedLook }] : []),
      ...(indetChangedLook ? [{ state: "9;4;3", snap: indetChangedLook }] : []),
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
      "Open: cmux sidebar-state socket reported progress at one or more looks after OSC 9;4, but the whole-window picture did not change",
      reading,
    )
  }

  if (!windowRestored || !socketRestored) {
    return notTestedResult("Open: cmux window or sidebar state drifted after OSC 9;4;0 clear", reading)
  }

  // Nothing showed in the three modes, yet a look after 9;4;0 differed: the effect may only have come late.
  if (clearedLooks.some((snap) => !sameSnapshot(baseline, snap))) {
    return notTestedResult("Open: cmux changed only after OSC 9;4;0, so progress may have shown late", reading)
  }

  // Nothing changed on OSC 9;4 at any look: a No requires the in-run `cmux set-progress` control to have worked.
  if (!control) {
    return notTestedResult("Open: OSC 9;4 changed nothing, and no cmux set-progress control ran", reading)
  }
  if (!control.setOk) {
    return notTestedResult(
      `Open: OSC 9;4 changed nothing, and cmux set-progress control failed${control.setError ? ` (${control.setError})` : ""}`,
      reading,
    )
  }
  const controlChangedLook = control.afterSetLooks.find((snap) => snap.windowDigest !== baseline.windowDigest)
  if (!controlChangedLook) {
    return notTestedResult(
      "Open: OSC 9;4 changed nothing, and cmux set-progress control did not visibly change the captured window/sidebar",
      reading,
    )
  }
  const controlSocketSaw = control.afterSetLooks.some(
    (snap) => snap.socketProgress.readable && snap.socketProgress.present,
  )
  if (socketReadable && !controlSocketSaw) {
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
  const controlClearedFinal = control.afterClearLooks[control.afterClearLooks.length - 1]!
  if (!controlClearedFinal.windowDigest || controlClearedFinal.windowDigest !== baseline.windowDigest) {
    return notTestedResult(
      "Open: cmux set-progress changed the sidebar, but cmux clear-progress did not restore the start picture",
      reading,
    )
  }
  if (controlClearedFinal.socketProgress.readable && controlClearedFinal.socketProgress.present) {
    return notTestedResult(
      "Open: cmux clear-progress restored pixels, but cmux sidebar-state still reported active progress",
      reading,
    )
  }

  const normal50Final = normal50Looks[normal50Looks.length - 1]!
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
      ...(normal50Final.windowRef && { screenshotRef: normal50Final.windowRef }),
      note,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "negative",
        expected:
          "OSC 9;4 draws progress in cmux's sidebar like cmux set-progress does in the same window and clears on 9;4;0",
        observed: `${note}. OSC 9;4;1;50 picture: ${normal50Final.windowRef}; cmux set-progress control picture: ${controlChangedLook.windowRef}`,
      },
    ],
  }
}

const defaultWaitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Run the cmux whole-window sidebar + control-socket OSC 9;4 progress check (#34529 Piece 59 & @dev/43 repair). */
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
  if (
    !sidebarShownAsDelivered ||
    !initialGuard.configOk ||
    !initialGuard.focused ||
    initialGuard.promptOwner !== null
  ) {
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

  const collectEffectLooks = async (
    role: ObservationFrame["role"],
    baseLabel: string,
    baselineDigest: string | undefined,
    positionAnswered?: boolean,
  ): Promise<CmuxProgressSnapshot[]> => {
    const looks: CmuxProgressSnapshot[] = []
    const first = await snap(role, baseLabel, positionAnswered)
    looks.push(first)
    for (let attempt = 2; attempt <= CMUX_OSC9_EFFECT_LOOKS; attempt += 1) {
      const prev = looks[looks.length - 1]!
      if (baselineDigest !== undefined && prev.windowDigest !== baselineDigest) break
      await waitMs(CMUX_OSC9_SETTLE_MS)
      looks.push(await snap(role, `${baseLabel}-${attempt}`, positionAnswered))
    }
    return looks
  }

  ctx.write("\x1b]9;4;0\x07\x1b[2J\x1b[H\x1b[?25l")
  let controlSetAttempted = false
  let cleanupError: string | undefined
  let caughtError: unknown
  try {
    await ctx.queryCursorPosition()
    const baselineLooks: CmuxProgressSnapshot[] = [
      await snap("control", "cmux-osc9-baseline-1"),
      await snap("control", "cmux-osc9-baseline-2"),
    ]
    for (let reading = 3; reading <= CMUX_OSC9_BASELINE_READINGS; reading += 1) {
      const a = baselineLooks[baselineLooks.length - 2]!
      const b = baselineLooks[baselineLooks.length - 1]!
      if (sameSnapshot(normalizeSnapshot(a), normalizeSnapshot(b))) break
      await waitMs(CMUX_OSC9_SETTLE_MS)
      baselineLooks.push(await snap("control", `cmux-osc9-baseline-${reading}`))
    }
    const baseline = baselineLooks[baselineLooks.length - 2]!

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
    const madeUpLooks = await collectEffectLooks("control", "cmux-osc9-made-up-99999", baseline.windowDigest, madeUpPos)

    const normalPos = await sendAndSettle("\x1b]9;4;1;50\x07")
    const normal50Looks = await collectEffectLooks("target", "cmux-osc9-normal-50", baseline.windowDigest, normalPos)

    const errorPos = await sendAndSettle("\x1b]9;4;2;50\x07")
    const error50Looks = await collectEffectLooks("target", "cmux-osc9-error-50", baseline.windowDigest, errorPos)

    const indetPos = await sendAndSettle("\x1b]9;4;3\x07")
    const indeterminateLooks = await collectEffectLooks(
      "target",
      "cmux-osc9-indeterminate",
      baseline.windowDigest,
      indetPos,
    )

    const clearPos = await sendAndSettle("\x1b]9;4;0\x07")
    const clearedLooks: CmuxProgressSnapshot[] = [await snap("control", "cmux-osc9-cleared", clearPos)]
    for (let attempt = 2; attempt <= CMUX_OSC9_POLL_ATTEMPTS; attempt += 1) {
      const prev = clearedLooks[clearedLooks.length - 1]!
      if (prev.windowDigest === baseline.windowDigest) break
      await waitMs(CMUX_OSC9_SETTLE_MS)
      clearedLooks.push(await snap("control", `cmux-osc9-cleared-${attempt}`, clearPos))
    }

    const oscLooks = [...normal50Looks, ...error50Looks, ...indeterminateLooks]
    const oscChangedAnything = oscLooks.some(
      (s) => s.windowDigest !== baseline.windowDigest || (s.socketProgress.readable && s.socketProgress.present),
    )
    const looksLikeBaseline = (s: CmuxProgressSnapshot) =>
      sameSnapshot(normalizeSnapshot(baseline), normalizeSnapshot(s))
    const madeUpClean = madeUpLooks.every(looksLikeBaseline)
    const clearClean = clearedLooks.every(looksLikeBaseline)

    let preControlGuard: CmuxOwnershipGuardState | undefined
    let socketControl: CmuxProgressControlReading | undefined
    if (!oscChangedAnything && madeUpClean && clearClean) {
      // Re-verify ownership, bound workspace, focus, and prompts right BEFORE mutating with set-progress.
      preControlGuard = await driver.checkOwnershipAndFocus()
      if (preControlGuard.configOk && preControlGuard.focused && preControlGuard.promptOwner === null) {
        controlSetAttempted = true
        const setRes = await driver.setProgressControl(0.5)
        await waitMs(CMUX_OSC9_SETTLE_MS)
        const afterSetLooks = setRes.ok
          ? await collectEffectLooks("control", "cmux-osc9-control-set-progress", baseline.windowDigest)
          : [await snap("control", "cmux-osc9-control-set-progress")]
        const clearRes = await driver.clearProgressControl()
        controlSetAttempted = false
        if (!clearRes.ok) {
          cleanupError = clearRes.error ?? "cmux clear-progress returned ok:false"
        }
        await waitMs(CMUX_OSC9_SETTLE_MS)
        const afterClearLooks: CmuxProgressSnapshot[] = [await snap("control", "cmux-osc9-control-clear-progress")]
        if (clearRes.ok) {
          for (let attempt = 2; attempt <= CMUX_OSC9_POLL_ATTEMPTS; attempt += 1) {
            const prev = afterClearLooks[afterClearLooks.length - 1]!
            if (prev.windowDigest === baseline.windowDigest) break
            await waitMs(CMUX_OSC9_SETTLE_MS)
            afterClearLooks.push(await snap("control", `cmux-osc9-control-clear-progress-${attempt}`))
          }
        }
        socketControl = {
          setOk: setRes.ok,
          ...(setRes.error !== undefined && { setError: setRes.error }),
          afterSetLooks,
          clearOk: clearRes.ok,
          ...(clearRes.error !== undefined && { clearError: clearRes.error }),
          afterClearLooks,
        }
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
        ...(preControlGuard && { preControlGuard }),
        ...(cleanupError !== undefined && { cleanupError }),
        baselineLooks,
        paintedChanged,
        paintRestored,
        madeUpLooks,
        normal50Looks,
        error50Looks,
        indeterminateLooks,
        clearedLooks,
        ...(socketControl && { socketControl }),
      },
      frames,
    )
  } catch (error) {
    caughtError = error
    throw error
  } finally {
    if (controlSetAttempted) {
      let finallyCleanupErr: string | undefined
      try {
        const res = await driver.clearProgressControl()
        if (!res.ok) finallyCleanupErr = res.error ?? "cmux clear-progress returned ok:false during cleanup"
      } catch (error) {
        finallyCleanupErr = error instanceof Error ? error.message : String(error)
      }
      if (finallyCleanupErr !== undefined) {
        ctx.write("\x1b]9;4;0\x07\x1b[?25h\x1b[2J\x1b[H")
        if (caughtError instanceof Error) {
          caughtError.message = `${caughtError.message}; cleanup also failed: ${finallyCleanupErr}`
        } else {
          throw new Error(`cmux clear-progress cleanup failed: ${finallyCleanupErr}`)
        }
      }
    }
    ctx.write("\x1b]9;4;0\x07\x1b[?25h\x1b[2J\x1b[H")
  }
}
