/**
 * Hosted macOS whole-window picture probe for VS Code and Cursor `extensions.notifications` (OSC 9)
 * (#34529 Piece 80 point 4, @cpo/term 046284f0).
 *
 * Protocol (identical for both editors — no Cursor source required):
 * Every picture is followed by a list of the Mac's visible windows; a new window or a macOS question ends the row
 * Open at once, up to the very end. "At rest" always means two equal pictures directly after one another.
 * 1. Hide the cursor, clear the screen, wait until the window is at rest.
 * 2. Opening control: OSC 99 with our own random text and `w=2500`. The message must come to rest in the editor's OWN
 *    window and go away by the editor's own timeout. The window at rest afterwards is what OSC 9 is compared with (a dot
 *    on the bell may stay). Nothing is clicked and no close command is sent.
 * 3. OSC 9 with our own random text, twice (BEL, then ST), each watched for at least 3 s and three times what the first
 *    message needed to appear. The last picture starts at or after that time, and from the start of one picture to the end
 *    of the next never more time passes than the control message is shown, or the row stays Open. A changed picture is
 *    stored and stays Open, never a Yes.
 * 4. Closing control: OSC 99 once more, must come to rest in the window again and go away by itself.
 * No = both controls seen, every OSC 9 picture equal to the window at rest, all four cursor questions answered, no new
 * window in any list.
 */
import { notTestedResult } from "./helpers.ts"
import { beginCaptureLifecycle, endCaptureLifecycle } from "./region-readback.ts"
import { sourceNow, sourceRandomUUID } from "./source-clock.ts"
import {
  frameDigests,
  OTHER_WINDOW_OPENED,
  type ObservationFrame,
  type ProbeCallbackResult,
  type TermProbeSource,
} from "./types.ts"

export const EDITOR_OSC9_NOTIFICATION_APPS: ReadonlySet<string> = new Set(["com.microsoft.VSCode", "cursor"])

/** How long our own OSC 99 message asks to stay: long enough for two pictures on a slow Mac (run 53074343504 got one). */
export const EDITOR_OSC9_CONTROL_AUTOCLOSE_MS = 6_000
/** After OSC 9, at most this long from the start of one picture to the end of the next. */
export const EDITOR_OSC9_LONGEST_GAP_MS = 2_500
export const EDITOR_OSC9_APPEAR_TIMEOUT_MS = 5_000
export const EDITOR_OSC9_CLOSE_TIMEOUT_MS = 20_000
export const EDITOR_OSC9_MIN_SILENT_WAIT_MS = 3_000
export const EDITOR_OSC9_POLL_INTERVAL_MS = 250

/** Runs 53067846385 and 53068297088: with the first picture, two windows of this size turned up on the Mac's screen. */
const PICTURE_WINDOW_SIDE = 28

const MACOS_NOTIFICATION_PROMPT_OWNERS: ReadonlySet<string> = new Set(["UserNotificationCenter", "NotificationCenter"])

export interface EditorVisibleWindow {
  readonly owner: string
  readonly ownerPid?: number | null
  readonly windowNumber: number
  readonly width?: number
  readonly height?: number
}

export interface EditorOsc9NotificationDriver {
  readonly listVisibleWindows: () => Promise<readonly EditorVisibleWindow[]>
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly appearTimeoutMs?: number
  readonly closeTimeoutMs?: number
  readonly minSilentWaitMs?: number
  readonly pollIntervalMs?: number
}

export interface EditorOsc9SendSummary {
  readonly kind: "osc99-open" | "osc9-bel" | "osc9-st" | "osc99-close"
  readonly cprAnswered: boolean
  readonly changed: boolean
  readonly elapsedMs: number
  readonly closedOnItsOwn?: boolean
  readonly closedElapsedMs?: number
  readonly waitTargetMs?: number
  readonly polls: number
  /** Longest time a message could have gone unseen: from the start of one picture (first: the command) to the end of the next. */
  readonly longestGapMs?: number
}

export interface EditorOsc9NotificationReading {
  readonly baselineDigest: string
  readonly restDigest?: string
  readonly restMatchedInitialBaseline?: boolean
  readonly openControlAppearMs?: number
  readonly osc9WaitMs?: number
  readonly closingControlWentAway?: boolean
  readonly windowChecks: number
  /** The 28x28 Window Server windows left out: there before the first message, this many at most, in that process. */
  readonly pictureWindows?: { readonly atMost: number; readonly ownerPid: number; readonly numbers: readonly number[] }
  readonly unexpectedWindow?: EditorVisibleWindow | string
  readonly steps: readonly EditorOsc9SendSummary[]
}

const windowKey = (win: Pick<EditorVisibleWindow, "owner" | "windowNumber">): string =>
  `${win.owner}#${win.windowNumber}`

function detectPromptOwner(windows: readonly EditorVisibleWindow[]): EditorVisibleWindow | undefined {
  return windows.find((win) => MACOS_NOTIFICATION_PROMPT_OWNERS.has(win.owner))
}

/** The only kind of window that may come with our pictures. */
const canComeWithPictures = (win: EditorVisibleWindow): win is EditorVisibleWindow & { readonly ownerPid: number } =>
  win.owner === "Window Server" &&
  typeof win.ownerPid === "number" &&
  win.ownerPid > 0 &&
  win.width === PICTURE_WINDOW_SIDE &&
  win.height === PICTURE_WINDOW_SIDE

function describeWindow(win: EditorVisibleWindow): string {
  const size = win.width !== undefined && win.height !== undefined ? ` (${win.width}x${win.height})` : ""
  return `${win.owner}#${win.windowNumber}${size}`
}

/** Ends the row as Open, from wherever the test stands. */
class RowStaysOpen extends Error {
  constructor(
    reason: string,
    readonly window?: EditorVisibleWindow | string,
  ) {
    super(reason)
  }
}

interface Look {
  readonly frame: ObservationFrame
  readonly digest: string
  readonly startedAt: number
  readonly endedAt: number
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/** Whole-window picture probe for VS Code & Cursor `extensions.notifications` (OSC 9). */
export async function editorOsc9NotificationResult(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const id = "extensions.notifications"
  const driver = ctx.editorOsc9Notification
  if (!driver) {
    return notTestedResult("No editor notification picture driver configured for OSC 9", { id })
  }
  if (!ctx.capture || ctx.captureKind === "text-cells") {
    return notTestedResult("Open: whole-window pixel capture is required for editor OSC 9 notifications", { id })
  }

  const sleep = driver.sleepMs ?? defaultSleep
  const appearTimeoutMs = Math.max(1, driver.appearTimeoutMs ?? EDITOR_OSC9_APPEAR_TIMEOUT_MS)
  const closeTimeoutMs = Math.max(1, driver.closeTimeoutMs ?? EDITOR_OSC9_CLOSE_TIMEOUT_MS)
  const minSilentWaitMs = Math.max(1, driver.minSilentWaitMs ?? EDITOR_OSC9_MIN_SILENT_WAIT_MS)
  const pollIntervalMs = Math.max(1, driver.pollIntervalMs ?? EDITOR_OSC9_POLL_INTERVAL_MS)
  const capture = ctx.capture

  const steps: EditorOsc9SendSummary[] = []
  const retainedFrames: ObservationFrame[] = []
  let windowChecks = 0
  let baselineDigest = ""
  let restDigest: string | undefined
  let restMatchedInitialBaseline: boolean | undefined
  let openControlAppearMs: number | undefined
  let osc9WaitMs: number | undefined
  let closingControlWentAway: boolean | undefined
  let baselineWindowKeys: ReadonlySet<string> | undefined
  let pictureWindows: { atMost: number; ownerPid: number; numbers: number[] } | undefined
  let messageSent = false
  let current: { kind: EditorOsc9SendSummary["kind"]; sentAt: number; cprAnswered: boolean; polls: number } | undefined

  const makeReading = (unexpectedWindow?: EditorVisibleWindow | string): EditorOsc9NotificationReading => ({
    baselineDigest,
    ...(restDigest !== undefined && { restDigest }),
    ...(restMatchedInitialBaseline !== undefined && { restMatchedInitialBaseline }),
    ...(openControlAppearMs !== undefined && { openControlAppearMs }),
    ...(osc9WaitMs !== undefined && { osc9WaitMs }),
    ...(closingControlWentAway !== undefined && { closingControlWentAway }),
    windowChecks,
    ...(pictureWindows && { pictureWindows }),
    ...(unexpectedWindow !== undefined && { unexpectedWindow }),
    steps: [...steps],
  })

  const open = (reason: string, unexpectedWindow?: EditorVisibleWindow | string): ProbeCallbackResult =>
    notTestedResult(reason, makeReading(unexpectedWindow))

  const checkMacWindows = async (when: string): Promise<void> => {
    const windows = await driver.listVisibleWindows()
    windowChecks += 1
    let leftOut = 0
    const isNew = (win: EditorVisibleWindow): boolean => {
      if (baselineWindowKeys!.has(windowKey(win))) return false
      if (!canComeWithPictures(win)) return true
      leftOut += 1
      // How many of them the pictures bring is learned before the first message; one more afterwards is new.
      if (!messageSent) {
        pictureWindows ??= { atMost: 0, ownerPid: win.ownerPid, numbers: [] }
        pictureWindows.atMost = Math.max(pictureWindows.atMost, leftOut)
      }
      if (!pictureWindows || win.ownerPid !== pictureWindows.ownerPid || leftOut > pictureWindows.atMost) return true
      if (!pictureWindows.numbers.includes(win.windowNumber)) pictureWindows.numbers.push(win.windowNumber)
      return false
    }
    const found = baselineWindowKeys ? windows.find(isNew) : detectPromptOwner(windows)
    if (found) throw new RowStaysOpen(`Open: a macOS window ${when} (${describeWindow(found)})`, found)
    baselineWindowKeys ??= new Set(windows.map(windowKey))
  }

  /** One whole-window picture, and the list of visible windows right after it. */
  const look = async (role: "control" | "target", label: string, when: string): Promise<Look> => {
    const startedAt = sourceNow(ctx)
    let frame: ObservationFrame
    try {
      frame = await capture({ role, label: `${id}: ${label}`, noOtherWindow: true })
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(OTHER_WINDOW_OPENED)) {
        throw new RowStaysOpen(`Open: ${error.message}`, error.message)
      }
      throw error
    }
    const endedAt = sourceNow(ctx)
    const digest = frameDigests(frame).whole
    if (frame.kind === "text-cells" || !digest) {
      throw new Error(`${id}: whole-window pixel capture returned no pixel digest`)
    }
    if (current) current.polls += 1
    await checkMacWindows(`appeared ${when}`)
    return { frame, digest, startedAt, endedAt }
  }

  /** Waits for two equal pictures directly after one another that differ from `from`. */
  const atRest = async (
    from: string | undefined,
    label: string,
    when: string,
    since: number,
    timeoutMs: number,
  ): Promise<{ look?: Look; changedAfterMs?: number; lastChanged?: Look }> => {
    let previous: Look | undefined
    let changedAfterMs: number | undefined
    let lastChanged: Look | undefined
    for (let n = 1; ; n += 1) {
      const shot = await look("control", `${label} ${n}`, when)
      if (shot.digest === from) {
        // Back to the old picture: what was seen before this doesn't count.
        previous = undefined
        changedAfterMs = undefined
      } else {
        changedAfterMs ??= Math.max(1, sourceNow(ctx) - since)
        lastChanged = shot
        if (previous?.digest === shot.digest) return { look: shot, changedAfterMs, lastChanged }
        previous = shot
      }
      const elapsed = sourceNow(ctx) - since
      if (elapsed >= timeoutMs) return { ...(lastChanged && { lastChanged }) }
      await sleep(Math.min(pollIntervalMs, timeoutMs - elapsed))
    }
  }

  const send = async (kind: EditorOsc9SendSummary["kind"], command: string, what: string): Promise<number> => {
    messageSent = true
    const sentAt = sourceNow(ctx)
    current = { kind, sentAt, cprAnswered: false, polls: 0 }
    ctx.write(command)
    if (!(await ctx.queryCursorPosition())) {
      throw new RowStaysOpen(`Open: cursor position was not answered after ${what}`)
    }
    current.cprAnswered = true
    return sentAt
  }
  const finish = (step: Partial<EditorOsc9SendSummary> & { readonly changed: boolean }): void => {
    if (!current) return
    const { sentAt, ...rest } = current
    steps.push({ elapsedMs: sourceNow(ctx) - sentAt, ...rest, ...step })
    current = undefined
  }

  // The list of the Mac's visible windows before the terminal is touched.
  try {
    await checkMacWindows("asking something was already on screen before OSC 9")
  } catch (error) {
    if (error instanceof RowStaysOpen) return open(error.message, error.window)
    throw error
  }

  beginCaptureLifecycle(ctx)
  try {
    ctx.write("\x1b[2J\x1b[H")
    const baseline = (await atRest(undefined, "baseline", "before the first message", sourceNow(ctx), appearTimeoutMs))
      .look
    if (!baseline) return open("Open: the editor window did not reach a stable baseline before OSC 9")
    baselineDigest = baseline.digest
    retainedFrames.push(baseline.frame)

    const shortId = () => sourceRandomUUID(ctx).slice(0, 8)
    const message99 = (name: string) => {
      const token = shortId()
      return `\x1b]99;i=ti-${name}-${token}:w=${EDITOR_OSC9_CONTROL_AUTOCLOSE_MS};terminfo-osc99-${name}-${token}\x1b\\`
    }

    // Step 1: the opening control appears in the editor's own window and goes away by the editor's own timeout.
    const openSentAt = await send("osc99-open", message99("open"), "the opening OSC 99 control")
    const shown = await atRest(
      baselineDigest,
      "opening OSC 99 control",
      "after the opening OSC 99 control",
      openSentAt,
      appearTimeoutMs,
    )
    if (!shown.look || shown.changedAfterMs === undefined) {
      if (shown.lastChanged) retainedFrames.push(shown.lastChanged.frame)
      throw new RowStaysOpen(
        shown.lastChanged
          ? "Open: the opening OSC 99 control message did not come to rest in the editor window"
          : "Open: the opening OSC 99 control message did not appear in the editor window",
      )
    }
    const openShownFrame = shown.look.frame
    openControlAppearMs = shown.changedAfterMs
    retainedFrames.push(openShownFrame)
    const closeWaitStart = sourceNow(ctx)
    const gone = await atRest(
      shown.look.digest,
      "opening OSC 99 gone",
      "while the opening OSC 99 control was closing",
      closeWaitStart,
      closeTimeoutMs,
    )
    finish({
      changed: true,
      elapsedMs: openControlAppearMs,
      closedOnItsOwn: gone.look !== undefined,
      closedElapsedMs: sourceNow(ctx) - closeWaitStart,
    })
    if (!gone.look) return open("Open: the opening OSC 99 control message did not close on its own before OSC 9")
    const openGoneFrame = gone.look.frame
    restDigest = gone.look.digest
    restMatchedInitialBaseline = restDigest === baselineDigest
    retainedFrames.push(openGoneFrame)

    // Step 2: OSC 9 twice.
    osc9WaitMs = Math.max(minSilentWaitMs, openControlAppearMs * 3)
    let osc9ShownFrame: ObservationFrame | undefined
    let lastOsc9Frame = openGoneFrame
    for (const [kind, end, label] of [
      ["osc9-bel", "\x07", "first OSC 9 (BEL)"],
      ["osc9-st", "\x1b\\", "second OSC 9 (ST)"],
    ] as const) {
      const sentAt = await send(kind, `\x1b]9;terminfo-osc9-${shortId()}${end}`, label)
      let previousAt = sentAt
      let longestGapMs = 0
      for (let n = 1; ; n += 1) {
        const shot = await look("target", `${label} ${n}`, `after ${label}`)
        longestGapMs = Math.max(longestGapMs, shot.endedAt - previousAt)
        previousAt = shot.startedAt
        lastOsc9Frame = shot.frame
        if (shot.digest !== restDigest) {
          osc9ShownFrame = shot.frame
          break
        }
        // The last picture itself starts at or after the whole wait, however long the looks before it took.
        if (shot.startedAt - sentAt >= osc9WaitMs) break
        const left = osc9WaitMs - (sourceNow(ctx) - sentAt)
        if (left > 0) await sleep(Math.min(pollIntervalMs, left))
      }
      finish({ changed: osc9ShownFrame !== undefined, waitTargetMs: osc9WaitMs, longestGapMs })
      retainedFrames.push(lastOsc9Frame)
      if (osc9ShownFrame) break
      if (longestGapMs > EDITOR_OSC9_LONGEST_GAP_MS) {
        return open(
          `Open: after the ${label} up to ${longestGapMs} ms passed without a finished picture, long enough to miss a message`,
        )
      }
    }

    const frameEvidence = (frame: ObservationFrame) => ({
      ref: frame.ref,
      pixelsDigest: frameDigests(frame).whole,
    })

    if (osc9ShownFrame) {
      const reason = "The window changed after OSC 9. Look at the picture."
      return {
        pass: false,
        note: reason,
        response: JSON.stringify(makeReading()),
        tests: [{ id: "criterion", status: "probe-todo", reason }],
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "screenshot",
          frames: retainedFrames,
          screenshotRef: osc9ShownFrame.ref,
          note: reason,
        },
      }
    }

    // Step 3: the closing control appears once more; then the window is watched until the message has gone.
    const closeSentAt = await send("osc99-close", message99("close"), "the closing OSC 99 control")
    const closing = await atRest(
      restDigest,
      "closing OSC 99 control",
      "after the closing OSC 99 control",
      closeSentAt,
      appearTimeoutMs,
    )
    if (!closing.look) {
      if (closing.lastChanged) retainedFrames.push(closing.lastChanged.frame)
      throw new RowStaysOpen(
        closing.lastChanged
          ? "Open: the closing OSC 99 control message did not come to rest in the editor window"
          : "Open: the closing OSC 99 control message did not appear in the editor window",
      )
    }
    const closeShownFrame = closing.look.frame
    retainedFrames.push(closeShownFrame)
    finish({ changed: true })
    const cleaned = await atRest(
      closing.look.digest,
      "closing OSC 99 gone",
      "while the closing OSC 99 control was closing",
      sourceNow(ctx),
      closeTimeoutMs,
    )
    closingControlWentAway = cleaned.look !== undefined
    await checkMacWindows("appeared at the end of the test")
    if (!closingControlWentAway) return open("Open: the closing OSC 99 control message did not go away again")

    const silentSteps = steps.filter((step) => step.kind === "osc9-bel" || step.kind === "osc9-st")
    const note =
      `Both OSC 99 controls appeared inside the editor's own window (the first closed on its own). ` +
      `The ${silentSteps.map((step) => step.polls).join(" and ")} pictures after the two OSC 9 commands (BEL and ST) equal the window at rest; ` +
      `the last one of each started at least ${osc9WaitMs} ms after the command, and from the start of one picture to the end of the next at most ${silentSteps.map((step) => step.longestGapMs).join(" and ")} ms passed. ` +
      `The cursor position answered after each send, and none of the ${windowChecks} lists of visible windows held a new one` +
      (pictureWindows
        ? `, apart from windows of 28x28 that belong to macOS' Window Server: up to ${pictureWindows.atMost} at a time were there before the first message, and later never more. What they are isn't known.`
        : ".")
    const targetFrame = lastOsc9Frame
    const observed = JSON.stringify({
      baseline: frameEvidence(baseline.frame),
      open99Shown: frameEvidence(openShownFrame),
      open99Gone: frameEvidence(openGoneFrame),
      osc9Target: frameEvidence(targetFrame),
      close99Shown: frameEvidence(closeShownFrame),
    })
    return {
      pass: false,
      note,
      response: JSON.stringify(makeReading()),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "screenshot",
        frames: retainedFrames,
        screenshotRef: targetFrame.ref,
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "negative",
          expected: "OSC 9 shows a message inside the editor's own window like the OSC 99 controls",
          observed,
        },
      ],
    }
  } catch (error) {
    if (!(error instanceof RowStaysOpen)) throw error
    finish({ changed: false })
    return open(error.message, error.window)
  } finally {
    endCaptureLifecycle(ctx)
  }
}
