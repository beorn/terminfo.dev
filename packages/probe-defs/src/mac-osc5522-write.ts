/**
 * Hosted macOS OSC 5522 write probe for Terminal.app and iTerm2 (#34529 Piece 45 point 7 & @dev/43 repair 3).
 *
 * Runs ONLY on a disposable GitHub-hosted Mac, never storing prior clipboard contents:
 * 1. Pre-key guard: BEFORE posting Cmd+A / Cmd+C, inspect dialogs and prove our owned window is frontmost and
 *    focused (`frontmostOwnedApp && focusedOwnedWindow && ownedWindowInFront && no dialogs`). Any dialog or focus
 *    doubt stops immediately as Open (`probe-todo`) with ZERO keys posted. Keeps ONLY counts and a boolean
 *    `hasQuestion`, never question text.
 * 2. Control: seed a distinct pre-sentinel on the clipboard, print a fresh per-run control token in the terminal,
 *    trigger the app's own Copy (`Cmd+A`, `Cmd+C`), and read it back via `pbpaste` (`fixture.readText()`).
 * 3. Target: send Kitty's documented OSC 5522 write sequence (`type=write`, `type=wdata:mime=<b64 text/plain>;<b64 nonce>`,
 *    `type=wdata`) followed by `CSI c` (DA1 fence).
 * 4. Check dialogs again (counts + boolean only) and read `pbpaste`, inspecting all replies before the DA1 answer.
 *
 * Grading (@cpo/term Dec 31 ruling + @dev/43 repair 3):
 * - Yes: focus proven before Copy, control worked, no dialog, clipboard holds our write text AND reply before `CSI c` is `status=DONE`.
 * - No: focus proven before Copy, control worked, no dialog, `CSI c` answered, no 5522 reply or an error status
 *   (other than EBUSY/EPERM), and clipboard still holds the exact control text (two equal runs on the site).
 * - Anything else, focus doubt, or macOS/app asks (dialog/sheet): Open (`probe-todo`), nothing pressed.
 * - An initial DECRQM answer of "4" alone still decides nothing.
 */
import { notTestedResult } from "./helpers.ts"
import { sourceRandomUUID } from "./source-clock.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const MAC_OSC5522_WRITE_APPS: ReadonlySet<string> = new Set(["terminal-app", "iterm2"])

export interface MacOsc5522DialogCheck {
  readonly frontmostOwnedApp: boolean
  readonly focusedOwnedWindow: boolean
  readonly ownedWindowInFront: boolean
  readonly sheets: number | null
  readonly otherWindowsCount: number | null
  /** Count of pre-existing app start windows left out under all four Piece 57 conditions (never titles). */
  readonly excludedOtherWindowsCount?: number | null
  readonly hasQuestion: boolean | null
}

export interface MacOsc5522WriteDriver {
  readonly copyFromApp: () => Promise<void>
  readonly inspectDialogs: () => Promise<MacOsc5522DialogCheck>
  readonly waitMs?: (ms: number) => Promise<void>
}

export type MacOsc5522ReplyKind = "done" | "error" | "none" | "invalid"

export interface MacOsc5522WriteReading {
  readonly decrpmRaw: string
  readonly controlCopyWorked: boolean
  readonly dialogBeforeKey: MacOsc5522DialogCheck
  readonly dialogAfterCopy?: MacOsc5522DialogCheck
  readonly dialogAfter?: MacOsc5522DialogCheck
  readonly da1Answered: boolean
  readonly beforeDa1Raw: string
  readonly replyKind: MacOsc5522ReplyKind
  readonly replyError?: string
  readonly clipboardMatchesControl: boolean
  readonly clipboardMatchesWrite: boolean
}

const DA1_REPLY_RE = /\x1b\[\?[\d;]*c/
const OSC5522_WRITE_REPLY_RE = /\x1b\]5522;([^\x07\x1b]*)(?:\x07|\x1b\\)/g

function base64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64")
}

export function kittyOsc5522WriteFrames(text: string): string {
  return (
    `\x1b]5522;type=write\x1b\\` +
    `\x1b]5522;type=wdata:mime=${base64("text/plain")};${base64(text)}\x1b\\` +
    `\x1b]5522;type=wdata\x1b\\`
  )
}

export function parseOsc5522ReplyBeforeDa1(raw: string): {
  readonly da1Answered: boolean
  readonly beforeDa1Raw: string
  readonly replyKind: MacOsc5522ReplyKind
  readonly replyError?: string
} {
  const da1 = DA1_REPLY_RE.exec(raw)
  const da1Answered = da1 !== null
  const beforeDa1Raw = da1 ? raw.slice(0, da1.index) : raw

  OSC5522_WRITE_REPLY_RE.lastIndex = 0
  const replies: string[] = []
  let match: RegExpExecArray | null
  while ((match = OSC5522_WRITE_REPLY_RE.exec(beforeDa1Raw)) !== null) {
    replies.push(match[1] ?? "")
  }
  if (replies.length === 0) {
    return { da1Answered, beforeDa1Raw, replyKind: "none" }
  }
  for (const meta of replies) {
    const statusMatch = /(?:^|:)status=([^:;]+)/.exec(meta)
    if (!statusMatch) return { da1Answered, beforeDa1Raw, replyKind: "invalid" }
    const status = statusMatch[1]!
    if (status === "DONE") return { da1Answered, beforeDa1Raw, replyKind: "done" }
    return { da1Answered, beforeDa1Raw, replyKind: "error", replyError: status }
  }
  return { da1Answered, beforeDa1Raw, replyKind: "none" }
}

function normalizeDialog(check: MacOsc5522DialogCheck): MacOsc5522DialogCheck {
  return {
    ...(check.excludedOtherWindowsCount !== undefined && {
      excludedOtherWindowsCount: check.excludedOtherWindowsCount,
    }),
    focusedOwnedWindow: check.focusedOwnedWindow,
    frontmostOwnedApp: check.frontmostOwnedApp,
    hasQuestion: check.hasQuestion,
    otherWindowsCount: check.otherWindowsCount,
    ownedWindowInFront: check.ownedWindowInFront,
    sheets: check.sheets,
  }
}

function hasDialog(check: MacOsc5522DialogCheck | undefined): boolean {
  if (!check) return false
  return (
    (check.sheets !== null && check.sheets > 0) ||
    (check.otherWindowsCount !== null && check.otherWindowsCount > 0) ||
    check.hasQuestion === true
  )
}

function dialogReadUnknown(check: MacOsc5522DialogCheck | undefined): boolean {
  if (!check) return false
  return check.sheets === null || check.otherWindowsCount === null || check.hasQuestion === null
}

function ownedWindowFocusedInFront(check: MacOsc5522DialogCheck | undefined): boolean {
  if (!check) return false
  return check.frontmostOwnedApp && check.focusedOwnedWindow && check.ownedWindowInFront
}

/** Pure grader for hosted macOS OSC 5522 write probe (Terminal.app & iTerm2). */
export function gradeMacOsc5522Write(rawReading: MacOsc5522WriteReading): ProbeCallbackResult {
  // Normalize nested objects so viprobe replay (which sorts decoded keys) serializes identically.
  const reading: MacOsc5522WriteReading = {
    ...rawReading,
    dialogBeforeKey: normalizeDialog(rawReading.dialogBeforeKey),
    ...(rawReading.dialogAfterCopy !== undefined && { dialogAfterCopy: normalizeDialog(rawReading.dialogAfterCopy) }),
    ...(rawReading.dialogAfter !== undefined && { dialogAfter: normalizeDialog(rawReading.dialogAfter) }),
  }
  if (hasDialog(reading.dialogBeforeKey)) {
    return notTestedResult(
      "Open: macOS or the terminal had a dialog open before Cmd+A/C; no key was pressed",
      reading,
    )
  }
  if (dialogReadUnknown(reading.dialogBeforeKey)) {
    return notTestedResult(
      "Open: dialog counts were unknown (unreadable) before Cmd+A/C; no key was pressed",
      reading,
    )
  }
  if (!ownedWindowFocusedInFront(reading.dialogBeforeKey)) {
    return notTestedResult(
      "Open: owned terminal window was not proven in front with focus before Cmd+A/C; no key was pressed",
      reading,
    )
  }
  if (hasDialog(reading.dialogAfterCopy) || hasDialog(reading.dialogAfter)) {
    return notTestedResult(
      "Open: macOS or the terminal opened a dialog during the OSC 5522 write check; no button of the dialog was pressed",
      reading,
    )
  }
  if (dialogReadUnknown(reading.dialogAfterCopy) || dialogReadUnknown(reading.dialogAfter)) {
    return notTestedResult(
      "Open: dialog counts were unknown (unreadable) after the OSC 5522 write check; cannot confirm no dialog opened",
      reading,
    )
  }
  if (!reading.controlCopyWorked) {
    return notTestedResult("Open: the app's own Copy control did not place its made-up token onto pbpaste", reading)
  }
  if (!reading.da1Answered) {
    return notTestedResult("Open: CSI c did not answer after the OSC 5522 write sequence", reading)
  }

  if (reading.replyKind === "done" && reading.clipboardMatchesWrite) {
    const note = "OSC 5522 write returned status=DONE before CSI c and pbpaste held the written text."
    return {
      pass: true,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "supported", reason: note }],
      observation: {
        outcome: "supported",
        assertionType: "clipboard",
        note,
      },
      assertions: [
        {
          assertionType: "clipboard",
          kind: "positive",
          expected: "OSC 5522 write returns status=DONE before CSI c and updates pbpaste",
          observed: note,
        },
      ],
    }
  }

  if (reading.replyKind === "error" && (reading.replyError === "EPERM" || reading.replyError === "EBUSY")) {
    return notTestedResult(
      `Open: OSC 5522 write answered status=${reading.replyError}, which does not decide protocol support`,
      reading,
    )
  }

  if (
    (reading.replyKind === "none" || reading.replyKind === "error") &&
    reading.clipboardMatchesControl &&
    !reading.clipboardMatchesWrite
  ) {
    const why =
      reading.replyKind === "error"
        ? `OSC 5522 write answered status=${reading.replyError ?? "error"}`
        : "no OSC 5522 reply arrived before CSI c"
    const note = `The app's own Copy updated pbpaste, CSI c answered, ${why}, and pbpaste still held the control text.`
    return {
      pass: false,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "clipboard",
        note,
      },
      assertions: [
        {
          assertionType: "clipboard",
          kind: "negative",
          expected: "OSC 5522 write returns status=DONE and replaces the control text in pbpaste",
          observed: note,
        },
      ],
    }
  }

  return notTestedResult(
    `Open: OSC 5522 write produced mixed evidence (replyKind=${reading.replyKind}, matchesControl=${String(reading.clipboardMatchesControl)}, matchesWrite=${String(reading.clipboardMatchesWrite)})`,
    reading,
  )
}

const defaultWaitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Run the hosted macOS OSC 5522 write probe (Terminal.app & iTerm2) using the app's own Copy + Kitty write + CSI c + pbpaste. */
export async function macOsc5522WriteResult(
  ctx: TermProbeSource,
  decrpmRaw: string,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.macOsc5522Write
  if (!driver || !ctx.withClipboardFixture) return fallback()
  const waitMs = driver.waitMs ?? defaultWaitMs

  return ctx.withClipboardFixture(async (fixture) => {
    const preSentinel = `terminfo-5522-pre-${sourceRandomUUID(ctx)}`
    const controlToken = `terminfo-5522-ctrl-${sourceRandomUUID(ctx)}`
    const writeToken = `terminfo-5522-write-${sourceRandomUUID(ctx)}`

    // Never read or store what was on the clipboard before; seed directly with our own pre-sentinel.
    await fixture.writeText(preSentinel)

    // Step 1: Print controlToken, then prove no dialog AND our owned window is in front with focus BEFORE Cmd+A/C.
    ctx.write(`\x1b[2J\x1b[1;1H${controlToken}`)
    await ctx.queryCursorPosition()
    const dialogBeforeKey = await driver.inspectDialogs()
    if (
      hasDialog(dialogBeforeKey) ||
      dialogReadUnknown(dialogBeforeKey) ||
      !ownedWindowFocusedInFront(dialogBeforeKey)
    ) {
      return gradeMacOsc5522Write({
        decrpmRaw,
        controlCopyWorked: false,
        dialogBeforeKey,
        da1Answered: false,
        beforeDa1Raw: "",
        replyKind: "none",
        clipboardMatchesControl: false,
        clipboardMatchesWrite: false,
      })
    }

    await driver.copyFromApp()

    let copied = preSentinel
    for (let attempt = 0; attempt < 30; attempt += 1) {
      copied = await fixture.readText()
      if (copied !== preSentinel && copied.includes(controlToken)) break
      await waitMs(50)
    }

    const dialogAfterCopy = await driver.inspectDialogs()
    const controlCopyWorked = copied !== preSentinel && copied.includes(controlToken)
    if (!controlCopyWorked || hasDialog(dialogAfterCopy) || dialogReadUnknown(dialogAfterCopy)) {
      return gradeMacOsc5522Write({
        decrpmRaw,
        controlCopyWorked,
        dialogBeforeKey,
        dialogAfterCopy,
        da1Answered: false,
        beforeDa1Raw: "",
        replyKind: "none",
        clipboardMatchesControl: false,
        clipboardMatchesWrite: false,
      })
    }

    // Step 2: Kitty's documented OSC 5522 write followed by CSI c (queryWithSentinelOutcome appends CSI c).
    const writeFrames = kittyOsc5522WriteFrames(writeToken)
    const outcome = await ctx.queryWithSentinelOutcome(writeFrames, /\x1b\]5522;[^\x07\x1b]*(?:\x07|\x1b\\)/)

    // Step 3: Check dialogs (counts + boolean only) and read pbpaste.
    const dialogAfter = await driver.inspectDialogs()
    const afterClipboard = await fixture.readText()
    const parsed = parseOsc5522ReplyBeforeDa1(outcome.raw)
    const da1Answered = parsed.da1Answered || outcome.reason === "sentinel"

    return gradeMacOsc5522Write({
      decrpmRaw,
      controlCopyWorked,
      dialogBeforeKey,
      dialogAfterCopy,
      dialogAfter,
      da1Answered,
      beforeDa1Raw: parsed.beforeDa1Raw,
      replyKind: parsed.replyKind,
      ...(parsed.replyError !== undefined && { replyError: parsed.replyError }),
      clipboardMatchesControl: afterClipboard === copied,
      clipboardMatchesWrite: afterClipboard.trim() === writeToken,
    })
  })
}
