/**
 * Hosted macOS whole-window picture probe for VS Code and Cursor `extensions.notifications` (OSC 9)
 * (#34529 Piece 80 point 4, @cpo/term 046284f0).
 *
 * Protocol (identical for both editors — no Cursor source required):
 * 1. Hide the cursor (`beginCaptureLifecycle`, restored in `finally`), clear the screen, verify no macOS
 *    notification prompt is on screen, record the on-screen macOS window baseline, and capture two
 *    consecutive byte-identical whole-window frames (`noOtherWindow: true`).
 * 2. Opening control: send OSC 99 with own random text and `w=2500` auto-close (`ESC ] 99 ; i=...:w=2500 ; <text> ESC \`),
 *    verify CPR answers, wait until the message appears in the editor's OWN window (recording `openControlAppearMs`),
 *    and wait until the message closes BY THE EDITOR'S OWN TIMEOUT — defined as two equal pictures in a row that differ
 *    from the message picture (so a persistent bell dot in the status bar does not waste the run). That settled picture
 *    becomes the new rest picture for everything after it, and the record notes whether it equals the first baseline.
 *    Nothing is clicked and no OSC 99 close command is sent. Missing appearance or failure to settle -> Open (`probe-todo`).
 * 3. Target twice: send OSC 9 with own random text twice (first BEL `\x07`, second ST `\x1b\\`). After each, verify
 *    CPR answers and poll whole-window captures + macOS visible windows across `max(3000 ms, 3 * openControlAppearMs)`.
 *    - Any new macOS window (`NotificationCenter`, `UserNotificationCenter`, or app dialog) -> Open immediately.
 *    - Whole window changes from the rest picture during an OSC 9 wait -> Open ("The window changed after OSC 9. Look at
 *      the picture.") with that picture stored; a Yes is never auto-graded from an arbitrary window change.
 * 4. Closing control: send OSC 99 with fresh own text once more, verify CPR answers, and confirm the message appears
 *    in the editor's own window (differs from the rest picture; then best-effort wait for it to close on its own).
 *    - Both OSC 99 controls seen, opening control settled before OSC 9, both OSC 9 sends left the whole window
 *      byte-identical to the rest picture across the full wait, all 4 CPRs answered, and zero new macOS windows -> Unsupported (No).
 */
import { notTestedResult } from "./helpers.ts"
import { beginCaptureLifecycle, captureStabilityPair, endCaptureLifecycle } from "./region-readback.ts"
import { sourceNow, sourceRandomUUID } from "./source-clock.ts"
import {
  frameDigests,
  OTHER_WINDOW_OPENED,
  type ObservationFrame,
  type ProbeCallbackResult,
  type TermProbeSource,
} from "./types.ts"

export const EDITOR_OSC9_NOTIFICATION_APPS: ReadonlySet<string> = new Set(["com.microsoft.VSCode", "cursor"])

export const EDITOR_OSC9_CONTROL_AUTOCLOSE_MS = 2_500
export const EDITOR_OSC9_APPEAR_TIMEOUT_MS = 5_000
export const EDITOR_OSC9_CLOSE_TIMEOUT_MS = 20_000
export const EDITOR_OSC9_MIN_SILENT_WAIT_MS = 3_000
export const EDITOR_OSC9_POLL_INTERVAL_MS = 250
export const EDITOR_OSC9_SILENT_POLL_INTERVAL_MS = 750

const MACOS_NOTIFICATION_PROMPT_OWNERS: ReadonlySet<string> = new Set([
  "UserNotificationCenter",
  "NotificationCenter",
])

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
  readonly silentPollIntervalMs?: number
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
}

export interface EditorOsc9NotificationReading {
  readonly baselineDigest: string
  readonly restDigest?: string
  readonly restMatchedInitialBaseline?: boolean
  readonly openControlAppearMs?: number
  readonly osc9WaitMs?: number
  readonly windowChecks: number
  readonly unexpectedWindow?: EditorVisibleWindow | string
  readonly steps: readonly EditorOsc9SendSummary[]
}

const windowKey = (win: Pick<EditorVisibleWindow, "owner" | "windowNumber">): string =>
  `${win.owner}#${win.windowNumber}`

function detectPromptOwner(windows: readonly EditorVisibleWindow[]): EditorVisibleWindow | undefined {
  return windows.find((win) => MACOS_NOTIFICATION_PROMPT_OWNERS.has(win.owner))
}

function findUnexpectedMacWindow(
  windows: readonly EditorVisibleWindow[],
  baselineKeys: ReadonlySet<string>,
): EditorVisibleWindow | undefined {
  for (const win of windows) {
    if (!baselineKeys.has(windowKey(win))) return win
  }
  return undefined
}

function describeWindow(win: EditorVisibleWindow): string {
  const size =
    win.width !== undefined && win.height !== undefined ? ` (${win.width}x${win.height})` : ""
  return `${win.owner}#${win.windowNumber}${size}`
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
  const silentPollIntervalMs = Math.max(1, driver.silentPollIntervalMs ?? EDITOR_OSC9_SILENT_POLL_INTERVAL_MS)
  const capture = ctx.capture

  const steps: EditorOsc9SendSummary[] = []
  const retainedFrames: ObservationFrame[] = []
  let windowChecks = 0
  let baselineDigest = ""
  let restDigest: string | undefined
  let restMatchedInitialBaseline: boolean | undefined
  let openControlAppearMs: number | undefined
  let osc9WaitMs: number | undefined

  const makeReading = (unexpectedWindow?: EditorVisibleWindow | string): EditorOsc9NotificationReading => ({
    baselineDigest,
    ...(restDigest !== undefined && { restDigest }),
    ...(restMatchedInitialBaseline !== undefined && { restMatchedInitialBaseline }),
    ...(openControlAppearMs !== undefined && { openControlAppearMs }),
    ...(osc9WaitMs !== undefined && { osc9WaitMs }),
    windowChecks,
    ...(unexpectedWindow !== undefined && { unexpectedWindow }),
    steps: [...steps],
  })

  const open = (reason: string, unexpectedWindow?: EditorVisibleWindow | string): ProbeCallbackResult =>
    notTestedResult(reason, makeReading(unexpectedWindow))

  const shoot = async (
    role: "control" | "target",
    label: string,
  ): Promise<{ frame: ObservationFrame; digest: string } | { opened: string }> => {
    try {
      const frame = await capture({ role, label: `${id}: ${label}`, noOtherWindow: true })
      const digest = frameDigests(frame).whole
      if (frame.kind === "text-cells" || !digest) {
        throw new Error(`${id}: whole-window pixel capture returned no pixel digest`)
      }
      return { frame, digest }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(OTHER_WINDOW_OPENED)) {
        return { opened: error.message }
      }
      throw error
    }
  }

  // Record baseline macOS on-screen windows before touching the terminal.
  const initialWindows = await driver.listVisibleWindows()
  windowChecks += 1
  const initialPrompt = detectPromptOwner(initialWindows)
  if (initialPrompt) {
    return open(
      `Open: a macOS notification window (${describeWindow(initialPrompt)}) was already on screen before OSC 9`,
      initialPrompt,
    )
  }
  const baselineWindowKeys = new Set(initialWindows.map(windowKey))

  const checkMacWindows = async (): Promise<EditorVisibleWindow | undefined> => {
    const windows = await driver.listVisibleWindows()
    windowChecks += 1
    return findUnexpectedMacWindow(windows, baselineWindowKeys)
  }

  beginCaptureLifecycle(ctx)
  try {
    ctx.write("\x1b[2J\x1b[H")
    const firstShot = await shoot("control", "baseline first")
    if ("opened" in firstShot) return open(`Open: ${firstShot.opened}`, firstShot.opened)
    let prev = { frame: firstShot.frame, pixelsDigest: firstShot.digest, regionDigest: firstShot.digest }
    const nextStable = async (label: string) => {
      const shot = await shoot("control", label)
      if ("opened" in shot) return shot
      return { frame: shot.frame, pixelsDigest: shot.digest, regionDigest: shot.digest }
    }
    const secondCandidate = await nextStable("baseline second")
    if ("opened" in secondCandidate) return open(`Open: ${secondCandidate.opened}`, secondCandidate.opened)
    let pair = await captureStabilityPair(id, "screenshot", () => Promise.resolve(prev), () => Promise.resolve(secondCandidate))
    for (let retry = 1; pair.refusal && retry <= 5; retry += 1) {
      prev = pair.second
      const candidate = await nextStable(`baseline settle ${retry}`)
      if ("opened" in candidate) return open(`Open: ${candidate.opened}`, candidate.opened)
      pair = await captureStabilityPair(id, "screenshot", () => Promise.resolve(prev), () => Promise.resolve(candidate))
    }
    if (pair.refusal) {
      return open("Open: the editor window did not reach a stable baseline before OSC 9")
    }
    baselineDigest = pair.second.pixelsDigest
    retainedFrames.push(pair.second.frame)
    const baselineUnexpected = await checkMacWindows()
    if (baselineUnexpected) {
      return open(
        `Open: a macOS window appeared during baseline stabilization (${describeWindow(baselineUnexpected)})`,
        baselineUnexpected,
      )
    }

    const shortId = () => sourceRandomUUID(ctx).slice(0, 8)

    // Step 1: Opening OSC 99 control (appears in editor's own window, then closes by editor's own timeout).
    const openToken = shortId()
    const openSentAt = sourceNow(ctx)
    ctx.write(`\x1b]99;i=ti-open-${openToken}:w=${EDITOR_OSC9_CONTROL_AUTOCLOSE_MS};terminfo-osc99-open-${openToken}\x1b\\`)
    const openCpr = await ctx.queryCursorPosition()
    if (!openCpr) {
      steps.push({ kind: "osc99-open", cprAnswered: false, changed: false, elapsedMs: sourceNow(ctx) - openSentAt, polls: 0 })
      return open("Open: cursor position was not answered after the opening OSC 99 control")
    }

    let openShownFrame: ObservationFrame | undefined
    let openShownDigest = ""
    let openShownSettled = false
    let openPolls = 0
    for (;;) {
      const unexpected = await checkMacWindows()
      if (unexpected) {
        steps.push({ kind: "osc99-open", cprAnswered: true, changed: false, elapsedMs: sourceNow(ctx) - openSentAt, polls: openPolls })
        return open(
          `Open: a macOS window appeared after the opening OSC 99 control (${describeWindow(unexpected)})`,
          unexpected,
        )
      }
      openPolls += 1
      const shot = await shoot("control", `opening OSC 99 control poll ${openPolls}`)
      if ("opened" in shot) {
        steps.push({ kind: "osc99-open", cprAnswered: true, changed: false, elapsedMs: sourceNow(ctx) - openSentAt, polls: openPolls })
        return open(`Open: ${shot.opened}`, shot.opened)
      }
      if (shot.digest !== baselineDigest) {
        openControlAppearMs ??= Math.max(1, sourceNow(ctx) - openSentAt)
        // The message fades in, so its picture counts once two in a row are equal. A half-faded one would make the
        // fully shown message look like "gone" below.
        openShownSettled = openShownFrame !== undefined && shot.digest === openShownDigest
        openShownFrame = shot.frame
        openShownDigest = shot.digest
        if (openShownSettled) break
      }
      const elapsed = sourceNow(ctx) - openSentAt
      if (elapsed >= appearTimeoutMs) break
      await sleep(Math.min(pollIntervalMs, appearTimeoutMs - elapsed))
    }
    if (!openShownFrame || openControlAppearMs === undefined) {
      steps.push({
        kind: "osc99-open",
        cprAnswered: true,
        changed: false,
        elapsedMs: sourceNow(ctx) - openSentAt,
        polls: openPolls,
      })
      return open("Open: the opening OSC 99 control message did not appear in the editor window")
    }
    retainedFrames.push(openShownFrame)
    if (!openShownSettled) {
      return open("Open: the opening OSC 99 control message did not come to rest in the editor window")
    }

    // Wait for the opening OSC 99 message to disappear on its own (editor's own timeout — never click, never send p=close).
    // Gone = two equal pictures in a row that differ from the message picture (a status-bar bell dot may remain).
    const closeWaitStart = sourceNow(ctx)
    let openGoneFrame: ObservationFrame | undefined
    let prevGoneDigest: string | undefined
    let closePolls = 0
    for (;;) {
      const elapsed = sourceNow(ctx) - closeWaitStart
      if (elapsed >= closeTimeoutMs) break
      await sleep(Math.min(pollIntervalMs, closeTimeoutMs - elapsed))
      const unexpected = await checkMacWindows()
      if (unexpected) {
        steps.push({
          kind: "osc99-open",
          cprAnswered: true,
          changed: true,
          elapsedMs: openControlAppearMs,
          closedOnItsOwn: false,
          closedElapsedMs: sourceNow(ctx) - closeWaitStart,
          polls: openPolls + closePolls,
        })
        return open(
          `Open: a macOS window appeared while waiting for the opening OSC 99 control to close (${describeWindow(unexpected)})`,
          unexpected,
        )
      }
      closePolls += 1
      const shot = await shoot("control", `opening OSC 99 gone poll ${closePolls}`)
      if ("opened" in shot) {
        steps.push({
          kind: "osc99-open",
          cprAnswered: true,
          changed: true,
          elapsedMs: openControlAppearMs,
          closedOnItsOwn: false,
          closedElapsedMs: sourceNow(ctx) - closeWaitStart,
          polls: openPolls + closePolls,
        })
        return open(`Open: ${shot.opened}`, shot.opened)
      }
      if (shot.digest === openShownDigest) {
        prevGoneDigest = undefined
      } else if (prevGoneDigest !== undefined && shot.digest === prevGoneDigest) {
        openGoneFrame = shot.frame
        restDigest = shot.digest
        restMatchedInitialBaseline = restDigest === baselineDigest
        break
      } else {
        prevGoneDigest = shot.digest
      }
    }
    const openClosedElapsedMs = sourceNow(ctx) - closeWaitStart
    steps.push({
      kind: "osc99-open",
      cprAnswered: true,
      changed: true,
      elapsedMs: openControlAppearMs,
      closedOnItsOwn: openGoneFrame !== undefined,
      closedElapsedMs: openClosedElapsedMs,
      polls: openPolls + closePolls,
    })
    if (!openGoneFrame || restDigest === undefined) {
      return open("Open: the opening OSC 99 control message did not close on its own before OSC 9")
    }
    retainedFrames.push(openGoneFrame)

    // Step 2: Send OSC 9 with own text twice (BEL then ST), waiting max(3000 ms, 3 * openControlAppearMs) each time.
    osc9WaitMs = Math.max(minSilentWaitMs, openControlAppearMs * 3)
    const osc9Sends: readonly { kind: "osc9-bel" | "osc9-st"; terminator: string; label: string }[] = [
      { kind: "osc9-bel", terminator: "\x07", label: "first OSC 9 (BEL)" },
      { kind: "osc9-st", terminator: "\x1b\\", label: "second OSC 9 (ST)" },
    ]
    let osc9ShownFrame: ObservationFrame | undefined
    let lastOsc9Frame: ObservationFrame | undefined

    for (const send of osc9Sends) {
      const token = shortId()
      const sentAt = sourceNow(ctx)
      ctx.write(`\x1b]9;terminfo-osc9-${token}${send.terminator}`)
      const cpr = await ctx.queryCursorPosition()
      if (!cpr) {
        steps.push({
          kind: send.kind,
          cprAnswered: false,
          changed: false,
          elapsedMs: sourceNow(ctx) - sentAt,
          waitTargetMs: osc9WaitMs,
          polls: 0,
        })
        return open(`Open: cursor position was not answered after ${send.label}`)
      }
      let polls = 0
      let lastFrame: ObservationFrame | undefined
      let changed = false
      for (;;) {
        const unexpected = await checkMacWindows()
        if (unexpected) {
          steps.push({
            kind: send.kind,
            cprAnswered: true,
            changed: false,
            elapsedMs: sourceNow(ctx) - sentAt,
            waitTargetMs: osc9WaitMs,
            polls,
          })
          return open(`Open: a macOS window appeared after ${send.label} (${describeWindow(unexpected)})`, unexpected)
        }
        polls += 1
        const shot = await shoot("target", `${send.label} poll ${polls}`)
        if ("opened" in shot) {
          steps.push({
            kind: send.kind,
            cprAnswered: true,
            changed: false,
            elapsedMs: sourceNow(ctx) - sentAt,
            waitTargetMs: osc9WaitMs,
            polls,
          })
          return open(`Open: ${shot.opened}`, shot.opened)
        }
        lastFrame = shot.frame
        if (shot.digest !== restDigest) {
          changed = true
          osc9ShownFrame = shot.frame
          break
        }
        const elapsed = sourceNow(ctx) - sentAt
        if (elapsed >= osc9WaitMs) break
        await sleep(Math.min(silentPollIntervalMs, osc9WaitMs - elapsed))
      }
      steps.push({
        kind: send.kind,
        cprAnswered: true,
        changed,
        elapsedMs: sourceNow(ctx) - sentAt,
        waitTargetMs: osc9WaitMs,
        polls,
      })
      if (lastFrame) {
        lastOsc9Frame = lastFrame
        retainedFrames.push(lastFrame)
      }
      if (changed) break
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

    // Step 3: Closing OSC 99 control (must appear in the editor's own window — differ from restDigest).
    const closeToken = shortId()
    const closeSentAt = sourceNow(ctx)
    ctx.write(`\x1b]99;i=ti-close-${closeToken}:w=${EDITOR_OSC9_CONTROL_AUTOCLOSE_MS};terminfo-osc99-close-${closeToken}\x1b\\`)
    const closeCpr = await ctx.queryCursorPosition()
    if (!closeCpr) {
      steps.push({ kind: "osc99-close", cprAnswered: false, changed: false, elapsedMs: sourceNow(ctx) - closeSentAt, polls: 0 })
      return open("Open: cursor position was not answered after the closing OSC 99 control")
    }
    let closeShownFrame: ObservationFrame | undefined
    let closeShownDigest = ""
    let closeAppearPolls = 0
    for (;;) {
      const unexpected = await checkMacWindows()
      if (unexpected) {
        steps.push({
          kind: "osc99-close",
          cprAnswered: true,
          changed: false,
          elapsedMs: sourceNow(ctx) - closeSentAt,
          polls: closeAppearPolls,
        })
        return open(
          `Open: a macOS window appeared after the closing OSC 99 control (${describeWindow(unexpected)})`,
          unexpected,
        )
      }
      closeAppearPolls += 1
      const shot = await shoot("control", `closing OSC 99 control poll ${closeAppearPolls}`)
      if ("opened" in shot) {
        steps.push({
          kind: "osc99-close",
          cprAnswered: true,
          changed: false,
          elapsedMs: sourceNow(ctx) - closeSentAt,
          polls: closeAppearPolls,
        })
        return open(`Open: ${shot.opened}`, shot.opened)
      }
      if (shot.digest !== restDigest) {
        closeShownFrame = shot.frame
        closeShownDigest = shot.digest
        break
      }
      const elapsed = sourceNow(ctx) - closeSentAt
      if (elapsed >= appearTimeoutMs) break
      await sleep(Math.min(pollIntervalMs, appearTimeoutMs - elapsed))
    }
    steps.push({
      kind: "osc99-close",
      cprAnswered: true,
      changed: closeShownFrame !== undefined,
      elapsedMs: sourceNow(ctx) - closeSentAt,
      polls: closeAppearPolls,
    })
    if (!closeShownFrame) {
      return open("Open: the closing OSC 99 control message did not appear in the editor window")
    }
    retainedFrames.push(closeShownFrame)

    // Best-effort wait for the closing OSC 99 control to settle on its own so the next probe starts on a clean window.
    const cleanupStart = sourceNow(ctx)
    let prevCleanupDigest: string | undefined
    while (sourceNow(ctx) - cleanupStart < closeTimeoutMs) {
      await sleep(Math.min(pollIntervalMs, closeTimeoutMs - (sourceNow(ctx) - cleanupStart)))
      const cleanupShot = await shoot("control", "closing OSC 99 cleanup poll")
      if ("opened" in cleanupShot) break
      if (cleanupShot.digest === closeShownDigest) {
        prevCleanupDigest = undefined
      } else if (prevCleanupDigest !== undefined && cleanupShot.digest === prevCleanupDigest) {
        break
      } else {
        prevCleanupDigest = cleanupShot.digest
      }
    }

    const note =
      `Both OSC 99 controls appeared inside the editor's own window (the first closed on its own), ` +
      `both OSC 9 commands (BEL and ST) left the whole window unchanged across ${osc9WaitMs} ms waits, ` +
      `the cursor position answered after each send, and no macOS window appeared.`
    const targetFrame = lastOsc9Frame ?? closeShownFrame
    const observed = JSON.stringify({
      baseline: frameEvidence(pair.second.frame),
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
  } finally {
    endCaptureLifecycle(ctx)
  }
}
