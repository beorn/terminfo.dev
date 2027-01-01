/**
 * Hosted macOS pointer-shape probe for `extensions.osc22-pointer` (#34529 Piece 46 Step 4).
 *
 * Uses `darwin-input-helper pointer-shape <pid> <window-id>` (`NSCursor.currentSystem` hashed over
 * decoded 8-bit sRGB RGBA pixels + hotspot, with zero PNGs and zero TCC writes) and window-relative
 * `darwin-input-helper mouse move <pid> <window-id> plain <x> <y>` (moving ONLY — no click, no key).
 *
 * Hard limits (@cpo/term ffde4a46):
 * - Runs ONLY on a disposable GitHub-hosted macOS runner (refused everywhere else).
 * - The pointer NEVER leaves our own window: live-reader control is the owned window's title bar,
 *   or our own window's right edge when the baseline shape is already an arrow (or title bar matches baseline).
 * - Zero app-name allowlist: applies uniformly to any hosted macOS terminal app.
 * - Every step's reading is stored; any failed/unreadable read is `unknown` (`readable: false, imageDigest: null`)
 *   and keeps the row Open (`probe-todo`), never `unsupported` or `supported`.
 * - Evidence kind is `buffer_state` (no PNG pictures/frames): live pointer-shape state snapshot parsed by
 *   `parseObservation` and `validateCurrentAssertions`.
 */
import { notTestedResult } from "./helpers.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC22_POINTER_SETTLE_MS = 150

export interface MacPointerPoint {
  readonly x: number
  readonly y: number
}

export interface MacPointerFrame {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MacPointerShapeSnapshot {
  readonly readable: boolean
  readonly reason?: string
  readonly frontmostOwnedApp: boolean
  readonly ownedWindowInFront: boolean
  readonly pointerInsideOwnedWindow: boolean
  readonly width: number | null
  readonly height: number | null
  readonly hotSpot: MacPointerPoint | null
  readonly imageDigest: string | null
  readonly matchedStandard: string | null
  readonly windowFrame: MacPointerFrame | null
  readonly pointer: MacPointerPoint | null
  readonly positionAnswered?: boolean
}

export interface MacOsc22PointerReading {
  readonly reader: "darwin-nscursor-currentSystem"
  readonly settleAfterPositionMs: number
  readonly decrqmAnswered: boolean
  readonly mouseModes: readonly { readonly mode: number; readonly reading: string | null }[]
  readonly visibility: string | null
  readonly targetPoint: MacPointerPoint | null
  readonly controlKind: "title-bar" | "window-edge" | null
  readonly controlPoint: MacPointerPoint | null
  readonly initialWindow?: MacPointerShapeSnapshot
  readonly baseline1?: MacPointerShapeSnapshot
  readonly baseline2?: MacPointerShapeSnapshot
  readonly preControlTitleBar?: MacPointerShapeSnapshot
  readonly preControlEdge?: MacPointerShapeSnapshot
  readonly preControl?: MacPointerShapeSnapshot
  readonly preControlReturn?: MacPointerShapeSnapshot
  readonly unknownName?: MacPointerShapeSnapshot
  readonly crosshair1?: MacPointerShapeSnapshot
  readonly crosshair2?: MacPointerShapeSnapshot
  readonly pointer1?: MacPointerShapeSnapshot
  readonly pointer2?: MacPointerShapeSnapshot
  /** What an empty OSC 22 left, read twice, when the app ignores it and the normal shape was asked for by name. */
  readonly emptyReset1?: MacPointerShapeSnapshot
  readonly emptyReset2?: MacPointerShapeSnapshot
  readonly restoredBy?: "text" | "default"
  readonly restored1?: MacPointerShapeSnapshot
  readonly restored2?: MacPointerShapeSnapshot
  readonly postControl?: MacPointerShapeSnapshot
  readonly postControlReturn?: MacPointerShapeSnapshot
  readonly moveError?: string
  readonly restoreError?: string
}

export interface MacOsc22PointerDriver {
  readonly readPointerShape: () => Promise<MacPointerShapeSnapshot>
  readonly movePointer: (x: number, y: number) => Promise<void>
  readonly waitMs?: (ms: number) => Promise<void>
}

const SHA256_RE = /^sha256:[0-9a-f]{64}$/

function normalizePoint(pt: MacPointerPoint | null): MacPointerPoint | null {
  return pt ? { x: pt.x, y: pt.y } : null
}

function normalizeFrame(frame: MacPointerFrame | null): MacPointerFrame | null {
  return frame ? { height: frame.height, width: frame.width, x: frame.x, y: frame.y } : null
}

function normalizeSnapshot(snap: MacPointerShapeSnapshot): MacPointerShapeSnapshot {
  return {
    frontmostOwnedApp: snap.frontmostOwnedApp,
    height: snap.height,
    hotSpot: normalizePoint(snap.hotSpot),
    imageDigest: snap.imageDigest,
    matchedStandard: snap.matchedStandard,
    ownedWindowInFront: snap.ownedWindowInFront,
    pointer: normalizePoint(snap.pointer),
    pointerInsideOwnedWindow: snap.pointerInsideOwnedWindow,
    ...(snap.positionAnswered !== undefined && { positionAnswered: snap.positionAnswered }),
    readable: snap.readable,
    ...(snap.reason !== undefined && { reason: snap.reason }),
    width: snap.width,
    windowFrame: normalizeFrame(snap.windowFrame),
  }
}

function normalizeReading(raw: MacOsc22PointerReading): MacOsc22PointerReading {
  return {
    ...(raw.baseline1 !== undefined && { baseline1: normalizeSnapshot(raw.baseline1) }),
    ...(raw.baseline2 !== undefined && { baseline2: normalizeSnapshot(raw.baseline2) }),
    controlKind: raw.controlKind,
    controlPoint: normalizePoint(raw.controlPoint),
    ...(raw.crosshair1 !== undefined && { crosshair1: normalizeSnapshot(raw.crosshair1) }),
    ...(raw.crosshair2 !== undefined && { crosshair2: normalizeSnapshot(raw.crosshair2) }),
    decrqmAnswered: raw.decrqmAnswered,
    ...(raw.emptyReset1 !== undefined && { emptyReset1: normalizeSnapshot(raw.emptyReset1) }),
    ...(raw.emptyReset2 !== undefined && { emptyReset2: normalizeSnapshot(raw.emptyReset2) }),
    ...(raw.restoredBy !== undefined && { restoredBy: raw.restoredBy }),
    ...(raw.initialWindow !== undefined && { initialWindow: normalizeSnapshot(raw.initialWindow) }),
    mouseModes: raw.mouseModes.map((entry) => ({ mode: entry.mode, reading: entry.reading })),
    ...(raw.moveError !== undefined && { moveError: raw.moveError }),
    ...(raw.pointer1 !== undefined && { pointer1: normalizeSnapshot(raw.pointer1) }),
    ...(raw.pointer2 !== undefined && { pointer2: normalizeSnapshot(raw.pointer2) }),
    ...(raw.postControl !== undefined && { postControl: normalizeSnapshot(raw.postControl) }),
    ...(raw.postControlReturn !== undefined && { postControlReturn: normalizeSnapshot(raw.postControlReturn) }),
    ...(raw.preControl !== undefined && { preControl: normalizeSnapshot(raw.preControl) }),
    ...(raw.preControlEdge !== undefined && { preControlEdge: normalizeSnapshot(raw.preControlEdge) }),
    ...(raw.preControlReturn !== undefined && { preControlReturn: normalizeSnapshot(raw.preControlReturn) }),
    ...(raw.preControlTitleBar !== undefined && { preControlTitleBar: normalizeSnapshot(raw.preControlTitleBar) }),
    reader: raw.reader,
    ...(raw.restoreError !== undefined && { restoreError: raw.restoreError }),
    ...(raw.restored1 !== undefined && { restored1: normalizeSnapshot(raw.restored1) }),
    ...(raw.restored2 !== undefined && { restored2: normalizeSnapshot(raw.restored2) }),
    settleAfterPositionMs: raw.settleAfterPositionMs,
    targetPoint: normalizePoint(raw.targetPoint),
    ...(raw.unknownName !== undefined && { unknownName: normalizeSnapshot(raw.unknownName) }),
    visibility: raw.visibility,
  }
}

function validOwnedReading(
  label: string,
  snap: MacPointerShapeSnapshot | undefined,
  requirePosition: boolean,
): string | undefined {
  if (!snap) return `${label}: pointer-shape reading is missing (unknown)`
  if (!snap.readable) {
    return `${label}: pointer-shape reading is unknown${snap.reason ? ` (${snap.reason})` : ""}`
  }
  if (!snap.imageDigest || !SHA256_RE.test(snap.imageDigest)) {
    return `${label}: pointer-shape imageDigest is missing or invalid (unknown)`
  }
  if (!snap.frontmostOwnedApp) {
    return `${label}: owned app is not frontmost during pointer-shape read`
  }
  if (!snap.ownedWindowInFront) {
    return `${label}: owned window is not the front layer-0 window during pointer-shape read`
  }
  if (!snap.pointerInsideOwnedWindow) {
    return `${label}: pointer is not inside the owned window during pointer-shape read`
  }
  if (requirePosition && snap.positionAnswered !== true) {
    return `${label}: terminal did not answer CSI 6 n after OSC 22 write`
  }
  return undefined
}

/** The normal shape's own OSC 22 name, once two sound and equal readings show that an empty name left another shape. */
function resetNameAfterEmpty(
  empty1: MacPointerShapeSnapshot | undefined,
  empty2: MacPointerShapeSnapshot | undefined,
  baseline: MacPointerShapeSnapshot | undefined,
): "text" | "default" | undefined {
  if (
    validOwnedReading("emptyReset1", empty1, true) !== undefined ||
    validOwnedReading("emptyReset2", empty2, true) !== undefined ||
    validOwnedReading("baseline2", baseline, false) !== undefined ||
    empty1!.imageDigest !== empty2!.imageDigest ||
    empty1!.imageDigest === baseline!.imageDigest
  ) {
    return undefined
  }
  if (baseline!.matchedStandard === "iBeam") return "text"
  if (baseline!.matchedStandard === "arrow") return "default"
  return undefined
}

export function gradeMacOsc22Pointer(rawReading: MacOsc22PointerReading): ProbeCallbackResult {
  const reading = normalizeReading(rawReading)
  const open = (reason: string): ProbeCallbackResult => ({
    ...notTestedResult(reason, reading),
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  })

  // Mouse reporting modes: refuse any active mode; allow all-null when DECRQM is unanswered (e.g. Terminal.app, Warp).
  const answeredModes = reading.mouseModes.filter((m) => m.reading !== null)
  for (const mode of reading.mouseModes) {
    if (mode.reading === "set" || mode.reading === "permanent-set") {
      return open(`Open: mouse reporting mode ${mode.mode} is set (${mode.reading})`)
    }
    if (mode.reading !== null && mode.reading !== "reset" && mode.reading !== "unknown") {
      return open(`Open: mouse reporting mode ${mode.mode} reported unexpected DECRQM value ${mode.reading}`)
    }
  }
  if (answeredModes.length > 0 && answeredModes.length < reading.mouseModes.length) {
    return open("Open: DECRQM answered only some mouse reporting modes")
  }
  if (
    reading.decrqmAnswered &&
    reading.visibility !== "set" &&
    reading.visibility !== "reset"
  ) {
    return open("Open: DECTCEM visibility was not answered while DECRQM was active")
  }

  if (reading.initialWindow) {
    if (!reading.initialWindow.frontmostOwnedApp) {
      return open("Open: initialWindow: owned app is not frontmost before pointer move")
    }
    if (!reading.initialWindow.ownedWindowInFront) {
      return open("Open: initialWindow: owned window is not the front layer-0 window before pointer move")
    }
  }
  if (reading.preControlTitleBar) {
    const titleBarErr = validOwnedReading("preControlTitleBar", reading.preControlTitleBar, false)
    if (titleBarErr) return open(`Open: ${titleBarErr}`)
  }
  if (reading.moveError) {
    return open(`Open: owned-window pointer move failed (${reading.moveError})`)
  }
  if (reading.restoreError) {
    return open(`Open: OSC 22 pointer restoration failed (${reading.restoreError})`)
  }
  if (!reading.targetPoint || !reading.controlPoint || !reading.controlKind) {
    return open("Open: owned window geometry did not produce valid target and live-reader control points")
  }

  const requiredSteps: readonly [string, MacPointerShapeSnapshot | undefined, boolean][] = [
    ["baseline1", reading.baseline1, false],
    ["baseline2", reading.baseline2, false],
    ["preControl", reading.preControl, false],
    ["preControlReturn", reading.preControlReturn, false],
    ["unknownName", reading.unknownName, true],
    ["crosshair1", reading.crosshair1, true],
    ["crosshair2", reading.crosshair2, true],
    ["pointer1", reading.pointer1, true],
    ["pointer2", reading.pointer2, true],
    ["restored1", reading.restored1, true],
    ["restored2", reading.restored2, true],
    ["postControl", reading.postControl, false],
    ["postControlReturn", reading.postControlReturn, false],
  ]
  for (const [label, snap, requirePosition] of requiredSteps) {
    const err = validOwnedReading(label, snap, requirePosition)
    if (err) return open(`Open: ${err}`)
  }

  const baselineDigest = reading.baseline1!.imageDigest!
  if (reading.baseline2!.imageDigest !== baselineDigest) {
    return open("Open: baseline pointer shape was not stable across two reads before any OSC 22 write")
  }

  const preControlDigest = reading.preControl!.imageDigest!
  if (preControlDigest === baselineDigest) {
    return open(
      `Open: pre-target live-reader control (${reading.controlKind}) did not change NSCursor.currentSystem away from baseline`,
    )
  }
  if (reading.preControlReturn!.imageDigest !== baselineDigest) {
    return open(
      `Open: returning from pre-target live-reader control (${reading.controlKind}) did not restore exact baseline pointer shape`,
    )
  }

  if (reading.unknownName!.imageDigest !== baselineDigest) {
    return open("Open: made-up OSC 22 name (terminfo-unknown-shape) changed the baseline pointer shape")
  }

  const crosshairDigest = reading.crosshair1!.imageDigest!
  if (reading.crosshair2!.imageDigest !== crosshairDigest) {
    return open("Open: OSC 22 crosshair pointer shape was not stable across two reads")
  }
  const pointerDigest = reading.pointer1!.imageDigest!
  if (reading.pointer2!.imageDigest !== pointerDigest) {
    return open("Open: OSC 22 pointer shape was not stable across two reads")
  }

  if (reading.restoredBy !== undefined || reading.emptyReset1 || reading.emptyReset2) {
    const name = resetNameAfterEmpty(reading.emptyReset1, reading.emptyReset2, reading.baseline2)
    if (name === undefined || name !== reading.restoredBy) {
      return open("Open: the readings after the empty OSC 22 don't justify the reset by name")
    }
  }
  if (reading.restored1!.imageDigest !== baselineDigest || reading.restored2!.imageDigest !== baselineDigest) {
    return open("Open: neither an empty OSC 22 nor the normal shape's name restored the exact baseline pointer shape")
  }

  const postControlDigest = reading.postControl!.imageDigest!
  if (postControlDigest === baselineDigest) {
    return open(
      `Open: post-target live-reader control (${reading.controlKind}) did not change NSCursor.currentSystem away from baseline`,
    )
  }
  if (reading.postControlReturn!.imageDigest !== baselineDigest) {
    return open(
      `Open: returning from post-target live-reader control (${reading.controlKind}) did not restore exact baseline pointer shape`,
    )
  }

  const crosshairChanged = crosshairDigest !== baselineDigest
  const pointerChanged = pointerDigest !== baselineDigest
  const serialized = JSON.stringify(reading)

  if (!crosshairChanged && !pointerChanged) {
    const note =
      `OSC 22 crosshair and pointer (and made-up terminfo-unknown-shape) all answered CSI 6 n and kept the exact ` +
      `baseline pointer shape (${reading.baseline1!.matchedStandard ?? "custom"}), while the owned-window ` +
      `${reading.controlKind} live-reader control changed and restored NSCursor.currentSystem both before and after.`
    return {
      pass: false,
      note,
      response: serialized,
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "buffer_state",
        note,
      },
      assertions: [
        {
          assertionType: "buffer_state",
          kind: "negative",
          expected:
            "OSC 22 crosshair or pointer produces a non-baseline NSCursor.currentSystem shape, while owned-window live-reader controls pass before and after",
          observed: serialized,
        },
      ],
    }
  }

  // The crosshair decides, as in the picture test on Linux: both name lists in use have it (X11's and CSS's), while
  // "pointer" is only in CSS's. iTerm2 3.7.10 documents X11's names and answers "pointer" with its default shape.
  const isNewShape = (digest: string) => digest !== preControlDigest && digest !== postControlDigest
  if (
    crosshairChanged &&
    isNewShape(crosshairDigest) &&
    (!pointerChanged || (crosshairDigest !== pointerDigest && isNewShape(pointerDigest)))
  ) {
    const crosshairShape = `OSC 22 crosshair (${reading.crosshair1!.matchedStandard ?? "custom"})`
    const against =
      `baseline (${reading.baseline1!.matchedStandard ?? "custom"}) and the owned-window ${reading.controlKind} ` +
      `control, made-up terminfo-unknown-shape kept baseline, and ${
        reading.restoredBy ? `the name "${reading.restoredBy}" restored baseline, though an empty name did not` : "OSC 22 reset restored baseline"
      }.`
    const note = pointerChanged
      ? `${crosshairShape} and pointer (${reading.pointer1!.matchedStandard ?? "custom"}) produced two distinct ` +
        `pointer shapes different from ${against}`
      : `${crosshairShape} produced a pointer shape different from ${against} The name "pointer" gave the baseline shape.`
    return {
      pass: true,
      note,
      response: serialized,
      tests: [{ id: "criterion", status: "supported", reason: note }],
      observation: {
        outcome: "supported",
        assertionType: "buffer_state",
        note,
      },
      assertions: [
        {
          assertionType: "buffer_state",
          kind: "positive",
          expected:
            "OSC 22 crosshair produces a non-baseline, non-control NSCursor.currentSystem shape and OSC 22 reset restores baseline",
          observed: serialized,
        },
      ],
    }
  }

  return open(
    `Open: mixed or non-distinct OSC 22 pointer change (crosshairChanged=${String(crosshairChanged)}, ` +
      `pointerChanged=${String(pointerChanged)}, distinct=${String(crosshairDigest !== pointerDigest)})`,
  )
}

const defaultWaitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Run the hosted macOS `NSCursor.currentSystem` probe for `extensions.osc22-pointer`. */
export async function macOsc22PointerResult(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc22Pointer
  if (!driver) {
    return notTestedResult("Open: hosted macOS pointer-shape driver is not installed", {})
  }
  const waitMs = driver.waitMs ?? defaultWaitMs
  const settleMs = MAC_OSC22_POINTER_SETTLE_MS

  const mouseModes: { mode: number; reading: string | null }[] = []
  for (const mode of [9, 1000, 1001, 1002, 1003]) {
    const reading = await ctx.queryMode(mode)
    mouseModes.push({ mode, reading })
  }
  const decrqmAnswered = mouseModes.some((m) => m.reading !== null)
  const visibility = decrqmAnswered ? await ctx.queryMode(25) : null

  const state: {
    initialWindow?: MacPointerShapeSnapshot
    targetPoint: MacPointerPoint | null
    controlKind: "title-bar" | "window-edge" | null
    controlPoint: MacPointerPoint | null
    baseline1?: MacPointerShapeSnapshot
    baseline2?: MacPointerShapeSnapshot
    preControlTitleBar?: MacPointerShapeSnapshot
    preControlEdge?: MacPointerShapeSnapshot
    preControl?: MacPointerShapeSnapshot
    preControlReturn?: MacPointerShapeSnapshot
    unknownName?: MacPointerShapeSnapshot
    crosshair1?: MacPointerShapeSnapshot
    crosshair2?: MacPointerShapeSnapshot
    pointer1?: MacPointerShapeSnapshot
    pointer2?: MacPointerShapeSnapshot
    emptyReset1?: MacPointerShapeSnapshot
    emptyReset2?: MacPointerShapeSnapshot
    restoredBy?: "text" | "default"
    restored1?: MacPointerShapeSnapshot
    restored2?: MacPointerShapeSnapshot
    postControl?: MacPointerShapeSnapshot
    postControlReturn?: MacPointerShapeSnapshot
    moveError?: string
    restoreError?: string
  } = {
    targetPoint: null,
    controlKind: null,
    controlPoint: null,
  }

  const buildReading = (): MacOsc22PointerReading => ({
    reader: "darwin-nscursor-currentSystem",
    settleAfterPositionMs: settleMs,
    decrqmAnswered,
    mouseModes,
    visibility,
    ...state,
  })

  // Fail fast if mouse modes or DECRQM state already disqualify the run before touching the pointer.
  const anySetMode = mouseModes.some((m) => m.reading === "set" || m.reading === "permanent-set")
  const partialDecrqm = decrqmAnswered && mouseModes.some((m) => m.reading === null)
  const badModeValue = mouseModes.some(
    (m) => m.reading !== null && m.reading !== "reset" && m.reading !== "unknown",
  )
  const badVisibility = decrqmAnswered && visibility !== "set" && visibility !== "reset"
  if (anySetMode || partialDecrqm || badModeValue || badVisibility) {
    return gradeMacOsc22Pointer(buildReading())
  }

  let pointerWritten = false
  let frameWidth = 0
  let frameHeight = 0

  const wiggleTo = async (pt: MacPointerPoint) => {
    // Stay strictly inside our own window [0, floor(width)) x [0, floor(height)).
    const maxX = Math.max(1, Math.floor(frameWidth) - 1)
    const asideX = pt.x >= maxX ? Math.max(0, pt.x - 1) : pt.x + 1
    await driver.movePointer(asideX, pt.y)
    await driver.movePointer(pt.x, pt.y)
    await waitMs(settleMs)
  }

  const moveControl = async (pt: MacPointerPoint) => {
    await driver.movePointer(pt.x, pt.y)
    await waitMs(settleMs)
  }

  try {
    state.initialWindow = await driver.readPointerShape()
    const frame = state.initialWindow.windowFrame
    if (
      !state.initialWindow.frontmostOwnedApp ||
      !state.initialWindow.ownedWindowInFront ||
      !frame ||
      frame.width < 120 ||
      frame.height < 80
    ) {
      return gradeMacOsc22Pointer(buildReading())
    }
    frameWidth = frame.width
    frameHeight = frame.height

    const targetPoint: MacPointerPoint = {
      x: Math.floor(frameWidth / 2),
      y: Math.max(40, Math.min(Math.floor(frameHeight) - 36, Math.floor(frameHeight * 0.75))),
    }
    const titleBarPoint: MacPointerPoint = {
      x: Math.max(80, Math.min(Math.floor(frameWidth) - 40, Math.floor(frameWidth * 0.75))),
      y: 10,
    }
    const windowEdgePoint: MacPointerPoint = {
      x: Math.floor(frameWidth) - 1,
      y: targetPoint.y,
    }
    state.targetPoint = targetPoint

    // 1. Baseline (x2) before any OSC 22 write.
    await wiggleTo(targetPoint)
    state.baseline1 = await driver.readPointerShape()
    await waitMs(settleMs)
    state.baseline2 = await driver.readPointerShape()

    if (
      validOwnedReading("baseline1", state.baseline1, false) !== undefined ||
      validOwnedReading("baseline2", state.baseline2, false) !== undefined ||
      state.baseline1.imageDigest !== state.baseline2.imageDigest
    ) {
      return gradeMacOsc22Pointer(buildReading())
    }

    const baselineDigest = state.baseline2.imageDigest!

    // 2. Pre-target live-reader control (strictly inside our own window: title bar, or window edge if start is arrow).
    if (state.baseline2.matchedStandard === "arrow") {
      state.controlKind = "window-edge"
      state.controlPoint = windowEdgePoint
      await moveControl(windowEdgePoint)
      state.preControlEdge = await driver.readPointerShape()
      state.preControl = state.preControlEdge
    } else {
      await moveControl(titleBarPoint)
      state.preControlTitleBar = await driver.readPointerShape()
      const titleBarErr = validOwnedReading("preControlTitleBar", state.preControlTitleBar, false)
      if (titleBarErr !== undefined) {
        // Lost focus, lost ownership, or unreadable at title bar: stay Open immediately, never fall back to edge.
        state.controlKind = "title-bar"
        state.controlPoint = titleBarPoint
        state.preControl = state.preControlTitleBar
        return gradeMacOsc22Pointer(buildReading())
      }
      if (state.preControlTitleBar.imageDigest !== baselineDigest) {
        state.controlKind = "title-bar"
        state.controlPoint = titleBarPoint
        state.preControl = state.preControlTitleBar
      } else {
        // Known unchanged shape on owned title bar: try our own window's right edge.
        state.controlKind = "window-edge"
        state.controlPoint = windowEdgePoint
        await moveControl(windowEdgePoint)
        state.preControlEdge = await driver.readPointerShape()
        state.preControl = state.preControlEdge
      }
    }

    await wiggleTo(targetPoint)
    state.preControlReturn = await driver.readPointerShape()

    if (
      validOwnedReading("preControl", state.preControl, false) !== undefined ||
      validOwnedReading("preControlReturn", state.preControlReturn, false) !== undefined ||
      state.preControl.imageDigest === baselineDigest ||
      state.preControlReturn.imageDigest !== baselineDigest
    ) {
      return gradeMacOsc22Pointer(buildReading())
    }

    // 3. Made-up shape name.
    pointerWritten = true
    ctx.write("\x1b]22;terminfo-unknown-shape\x07")
    const unknownPos = Boolean(await ctx.queryCursorPosition())
    await wiggleTo(targetPoint)
    state.unknownName = { ...(await driver.readPointerShape()), positionAnswered: unknownPos }

    // 4. Target 1: crosshair (x2).
    ctx.write("\x1b]22;crosshair\x07")
    const crosshairPos = Boolean(await ctx.queryCursorPosition())
    await wiggleTo(targetPoint)
    state.crosshair1 = { ...(await driver.readPointerShape()), positionAnswered: crosshairPos }
    await waitMs(settleMs)
    state.crosshair2 = { ...(await driver.readPointerShape()), positionAnswered: crosshairPos }

    // 5. Target 2: pointer (x2).
    ctx.write("\x1b]22;pointer\x07")
    const pointerPos = Boolean(await ctx.queryCursorPosition())
    await wiggleTo(targetPoint)
    state.pointer1 = { ...(await driver.readPointerShape()), positionAnswered: pointerPos }
    await waitMs(settleMs)
    state.pointer2 = { ...(await driver.readPointerShape()), positionAnswered: pointerPos }
  } catch (error) {
    state.moveError = error instanceof Error ? error.message : String(error)
  } finally {
    try {
      if (pointerWritten && state.targetPoint) {
        // 6. Restore the normal shape (x2): with an empty name, or by its own name where the app ignores the empty one
        // (cmux 0.65.2, GitHub run 53021808656: crosshair and pointer worked, the empty name changed nothing).
        const target = state.targetPoint
        const restore = async (name: string) => {
          ctx.write(`\x1b]22;${name}\x07`)
          const answered = Boolean(await ctx.queryCursorPosition())
          await wiggleTo(target)
          state.restored1 = { ...(await driver.readPointerShape()), positionAnswered: answered }
          await waitMs(settleMs)
          state.restored2 = { ...(await driver.readPointerShape()), positionAnswered: answered }
        }
        await restore("")
        const name = state.moveError
          ? undefined
          : resetNameAfterEmpty(state.restored1, state.restored2, state.baseline2)
        if (name !== undefined) {
          state.emptyReset1 = state.restored1
          state.emptyReset2 = state.restored2
          state.restoredBy = name
          await restore(name)
        }

        // 7. Post-target live-reader control (same owned-window control point as pre-target).
        if (state.controlPoint && !state.moveError) {
          await moveControl(state.controlPoint)
          state.postControl = await driver.readPointerShape()
          await wiggleTo(state.targetPoint)
          state.postControlReturn = await driver.readPointerShape()
        }
      }
    } catch (error) {
      state.restoreError = error instanceof Error ? error.message : String(error)
    } finally {
      if (visibility === "reset") ctx.write("\x1b[?25l")
    }
  }

  return gradeMacOsc22Pointer(buildReading())
}
