/**
 * Pure grading rules for cmux's `notification.list` control-socket reading (#34529 Piece 38/38c/38d).
 *
 * Rules:
 * - Ordered sequence: OSC 7999 (made-up) -> OSC 99 (full Kitty i=, d=1, p=title) ->
 *   OSC 99 three-part form as documented at cmux.com/docs/notifications ->
 *   OSC 99 simple form as documented at cmux.com/docs/notifications -> OSC 777 -> OSC 9.
 * - Read `notification.list` before and after each command while cmux stays focused; never press anything
 *   and stop immediately if macOS raises a permission prompt. Never use cmux's socket create command.
 * - Because cmux keeps one entry per surface (a new notification replaces the prior one on that surface),
 *   each silent step must wait the full `max(2000 ms, 3 * longestArrivalMs)` BEFORE the next command is sent.
 * - OSC 9 and OSC 777: Supported only when our exact random text appears in `notification.list` and
 *   OSC 7999's text does not.
 * - OSC 99: Supported when any of the three forms arrives with exact whole-field match (if only cmux's
 *   documented form arrives, the note says so); Unsupported only when NONE of the three forms arrives after
 *   its full pre-next wait, OSC 9 or OSC 777 arrived through the same socket in the same run, and OSC 7999
 *   stayed absent.
 */
import { decidedOn } from "./deciding-calls.ts"
import { notTestedResult } from "./helpers.ts"
import type {
  CmuxNotificationFieldMatch,
  CmuxNotificationReading,
  CmuxNotificationStepKey,
  CmuxNotificationStepReading,
  ProbeCallbackResult,
} from "./types.ts"

export const CMUX_NOTIFICATION_PROBES: readonly string[] = [
  "extensions.osc99-kitty-notify",
  "extensions.osc777-notify",
  "extensions.notifications",
]

export const CMUX_NOTIFICATION_ORDER: readonly CmuxNotificationStepKey[] = [
  "7999",
  "99",
  "99-doc-3part",
  "99-doc-simple",
  "777",
  "9",
] as const

export const CMUX_NOTIFICATION_MIN_WAIT_MS = 2000
export const CMUX_DOC_OSC99_ONLY_NOTE = "takes it in the form its own documentation shows, not in Kitty's"

const FULL_OSC99_PATTERN = /^\x1b\]99;i=([^:;]+):d=1:p=title;.+?\x1b\\$/
const CMUX_DOC_OSC99_3PART_PATTERN =
  /^\x1b\]99;i=([^:;]+);e=1;d=0;p=title:.+?\x1b\\\x1b\]99;i=\1;e=1;d=0;p=subtitle:.+?\x1b\\\x1b\]99;i=\1;e=1;d=1;p=body:.+?\x1b\\$/
const CMUX_DOC_OSC99_SIMPLE_PATTERN = /^\x1b\]99;i=([^:;]+);e=1;d=0:.+?\x1b\\$/

function describeFieldFailure(
  label: string,
  expectedField: "title" | "subtitle" | "body",
  match: CmuxNotificationFieldMatch | null | undefined,
): string {
  if (match === undefined || match === null) return `${label} missing`
  if (match.field === expectedField) return `${label} was only part of the ${expectedField} field`
  return `${label} appeared in ${match.field} (${match.exact ? "exact" : "partial"})`
}

function stepMatchedExactly(step: CmuxNotificationStepReading): boolean {
  const entry = step.matchedEntry
  if (!entry) return false
  if (step.selector === "777") {
    return (
      entry.titleMatch?.field === "title" &&
      entry.titleMatch.exact &&
      entry.textMatch?.field === "body" &&
      entry.textMatch.exact
    )
  }
  if (step.selector === "9") {
    return entry.textMatch?.field === "body" && entry.textMatch.exact
  }
  if (step.selector === "99") {
    return entry.textMatch?.field === "title" && entry.textMatch.exact
  }
  if (step.selector === "99-doc-3part") {
    return (
      entry.titleMatch?.field === "title" &&
      entry.titleMatch.exact &&
      entry.subtitleMatch?.field === "subtitle" &&
      entry.subtitleMatch.exact &&
      entry.textMatch?.field === "body" &&
      entry.textMatch.exact
    )
  }
  if (step.selector === "99-doc-simple") {
    return (entry.textMatch?.field === "title" || entry.textMatch?.field === "body") && entry.textMatch.exact
  }
  return false
}

function describeNonExactMatch(step: CmuxNotificationStepReading): string {
  const entry = step.matchedEntry
  if (!entry) return `OSC ${step.selector} did not match`
  if (step.selector === "777") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) parts.push(describeFieldFailure("title", "title", entry.titleMatch))
    if (!bodyOk) parts.push(describeFieldFailure("body", "body", entry.textMatch))
    return `OSC 777 text did not equal the whole title and body fields (${parts.join("; ")})`
  }
  if (step.selector === "99-doc-3part") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const subtitleOk = entry.subtitleMatch?.field === "subtitle" && entry.subtitleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) parts.push(describeFieldFailure("title", "title", entry.titleMatch))
    if (!subtitleOk) parts.push(describeFieldFailure("subtitle", "subtitle", entry.subtitleMatch))
    if (!bodyOk) parts.push(describeFieldFailure("body", "body", entry.textMatch))
    return `OSC 99 (cmux documented three-part) text did not equal the whole title, subtitle, and body fields (${parts.join("; ")})`
  }
  if (step.selector === "99-doc-simple") {
    if (!entry.textMatch) {
      return "OSC 99 (cmux documented simple) matched entry did not record a whole-field title or body match"
    }
    if (entry.textMatch.field === "title" || entry.textMatch.field === "body") {
      return `OSC 99 (cmux documented simple) text was only part of the ${entry.textMatch.field} field, not equal to the whole field`
    }
    return `OSC 99 (cmux documented simple) text appeared in ${entry.textMatch.field} (${entry.textMatch.exact ? "exact" : "partial"}), not equal to the whole title or body field`
  }
  const expectedField = step.selector === "9" ? "body" : "title"
  if (!entry.textMatch) {
    return `OSC ${step.selector} matched entry did not record a whole-field ${expectedField} match`
  }
  if (entry.textMatch.field === expectedField) {
    return `OSC ${step.selector} text was only part of the ${expectedField} field, not equal to the whole field`
  }
  return `OSC ${step.selector} text appeared in ${entry.textMatch.field} (${entry.textMatch.exact ? "exact" : "partial"}), not equal to the whole ${expectedField} field`
}

function cmuxNotificationDecision(
  pass: boolean,
  expected: string,
  reading: CmuxNotificationReading,
  note: string,
): ProbeCallbackResult {
  const observed = JSON.stringify(reading)
  return decidedOn(
    { read: reading },
    {
      pass,
      response: observed,
      note,
      observation: {
        outcome: pass ? "supported" : "unsupported",
        assertionType: "notification",
        note,
      },
      assertions: [
        {
          assertionType: "notification",
          kind: pass ? "positive" : "negative",
          expected,
          observed,
        },
      ],
    },
  )
}

export function gradeCmuxNotification(
  reading: CmuxNotificationReading,
  selector: "9" | "777" | "99",
): ProbeCallbackResult {
  const open = (reason: string) => notTestedResult(`Open: ${reason}`, reading)
  if ("unavailable" in reading) return open(reading.unavailable)
  if (reading.macOsPromptDetected) {
    return open(
      `macOS raised a notification prompt (${reading.promptOwner ?? "UserNotificationCenter"}); stopped without pressing anything`,
    )
  }
  if (reading.unexpectedWindow) {
    const win = reading.unexpectedWindow
    return open(
      `new non-cmux window appeared (${win.owner}, ${win.width}x${win.height}, #${win.windowNumber}); stopped without pressing anything`,
    )
  }
  if (!reading.focused) {
    return open("cmux window did not remain focused throughout the notification check")
  }
  if (reading.configGuard !== "unchanged") {
    return open("cmux config changed during the run, so cmuxOnly socket ownership is unproven")
  }
  if (reading.channel !== "terminal-only") {
    return open("only notifications delivered through the terminal count")
  }
  if (
    reading.order.length !== CMUX_NOTIFICATION_ORDER.length ||
    reading.order.some((key, index) => key !== CMUX_NOTIFICATION_ORDER[index])
  ) {
    return open(`cmux notifications ran out of required order (${reading.order.join(" -> ")})`)
  }
  const observedLongestArrivalMs = Math.max(
    0,
    reading.longestArrivalMs,
    ...CMUX_NOTIFICATION_ORDER.map((key) => reading.steps[key].arrivalMs ?? 0),
  )
  const minRequired = Math.max(CMUX_NOTIFICATION_MIN_WAIT_MS, 3 * observedLongestArrivalMs)
  if (reading.minWaitMs < CMUX_NOTIFICATION_MIN_WAIT_MS || reading.requiredWaitMs < minRequired) {
    return open(
      `wait bound ${reading.requiredWaitMs}ms is shorter than required max(${CMUX_NOTIFICATION_MIN_WAIT_MS}ms, 3 * ${observedLongestArrivalMs}ms)`,
    )
  }

  const madeUp = reading.steps["7999"]
  const osc99 = reading.steps["99"]
  const osc99Doc3 = reading.steps["99-doc-3part"]
  const osc99DocSimple = reading.steps["99-doc-simple"]
  const osc777 = reading.steps["777"]
  const osc9 = reading.steps["9"]
  const step = reading.steps[selector]

  if (!madeUp.positionAnswered) {
    return open("cmux did not answer the cursor position check behind the made-up OSC 7999 control")
  }
  if (madeUp.matchedEntry !== null) {
    return open("made-up OSC 7999 control appeared in cmux notification.list")
  }
  if (madeUp.waitedMs < minRequired || madeUp.totalWaitedMs < minRequired) {
    return open(
      `made-up OSC 7999 control waited only ${Math.min(madeUp.waitedMs, madeUp.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`,
    )
  }

  const osc9Matched = osc9.positionAnswered && stepMatchedExactly(osc9)
  const osc777Matched = osc777.positionAnswered && stepMatchedExactly(osc777)

  if (selector === "9" || selector === "777") {
    if (!step.positionAnswered) {
      return open(`cmux did not answer the cursor position check behind OSC ${selector}`)
    }
    const expected = `OSC ${selector} delivers our exact random text into cmux notification.list while made-up OSC 7999 does not`
    const matched = selector === "9" ? osc9Matched : osc777Matched
    if (matched) {
      return cmuxNotificationDecision(
        true,
        expected,
        reading,
        `OSC ${selector} arrived in cmux notification.list (${step.arrivalMs ?? 0}ms); made-up OSC 7999 stayed absent`,
      )
    }
    if (step.matchedEntry !== null) {
      return open(describeNonExactMatch(step))
    }
    if (step.waitedMs < minRequired || step.totalWaitedMs < minRequired) {
      return open(
        `OSC ${selector} waited only ${Math.min(step.waitedMs, step.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`,
      )
    }
    const siblingArrived = selector === "9" ? osc777Matched : osc9Matched
    if (!siblingArrived) {
      return open(
        `neither OSC 9 nor OSC 777 arrived through cmux notification.list in this run, so silence on OSC ${selector} cannot decide No`,
      )
    }
    if (step.otherNewEntries > 0) {
      return open(`OSC ${selector} saw ${step.otherNewEntries} new notification(s) without our text, so No is unsafe`)
    }
    return cmuxNotificationDecision(
      false,
      expected,
      reading,
      `OSC ${selector} did not appear in cmux notification.list after ${step.waitedMs}ms before the next command while OSC ${selector === "9" ? "777" : "9"} arrived through the same socket`,
    )
  }

  // OSC 99: check Kitty form first, then cmux's documented three-part and simple forms.
  const osc99Steps = [osc99, osc99Doc3, osc99DocSimple] as const
  for (const s of osc99Steps) {
    if (!s.positionAnswered) {
      return open(`cmux did not answer the cursor position check behind OSC ${s.selector}`)
    }
  }
  const kittyMatch = FULL_OSC99_PATTERN.exec(osc99.sequence)
  if (!kittyMatch) {
    return open("OSC 99 must send Kitty's full notification form (i=, d=1, p=title), not only p=?")
  }
  const doc3Match = CMUX_DOC_OSC99_3PART_PATTERN.exec(osc99Doc3.sequence)
  if (!doc3Match) {
    return open("OSC 99 must also send cmux's documented three-part form (i=;e=1;d=0;p=title/subtitle, d=1;p=body)")
  }
  const docSimpleMatch = CMUX_DOC_OSC99_SIMPLE_PATTERN.exec(osc99DocSimple.sequence)
  if (!docSimpleMatch) {
    return open("OSC 99 must also send cmux's documented simple form (i=;e=1;d=0:TEXT)")
  }
  if (new Set([kittyMatch[1], doc3Match[1], docSimpleMatch[1]]).size !== 3) {
    return open("OSC 99 forms must each use their own distinct notification id")
  }
  const distinctNonces = new Set([
    osc99.nonce,
    osc99Doc3.titleNonce,
    osc99Doc3.subtitleNonce,
    osc99Doc3.nonce,
    osc99DocSimple.nonce,
  ])
  if (
    !osc99Doc3.titleNonce ||
    !osc99Doc3.subtitleNonce ||
    distinctNonces.size !== 5 ||
    distinctNonces.has(madeUp.nonce)
  ) {
    return open("OSC 99 forms must each use distinct made-up texts")
  }

  const expected =
    "OSC 99 (Kitty i=, d=1, p=title or cmux's documented three-part/simple forms) delivers our exact random text into cmux notification.list while made-up OSC 7999 does not"

  if (stepMatchedExactly(osc99)) {
    return cmuxNotificationDecision(
      true,
      expected,
      reading,
      `OSC 99 (Kitty form) arrived in cmux notification.list (${osc99.arrivalMs ?? 0}ms); made-up OSC 7999 stayed absent`,
    )
  }
  const doc3Exact = stepMatchedExactly(osc99Doc3)
  const docSimpleExact = stepMatchedExactly(osc99DocSimple)
  if (doc3Exact || docSimpleExact) {
    const arrivedForms = [
      ...(doc3Exact ? [`three-part (${osc99Doc3.arrivalMs ?? 0}ms)`] : []),
      ...(docSimpleExact ? [`simple (${osc99DocSimple.arrivalMs ?? 0}ms)`] : []),
    ]
    return cmuxNotificationDecision(
      true,
      expected,
      reading,
      `OSC 99 ${CMUX_DOC_OSC99_ONLY_NOTE} (${arrivedForms.join(", ")}); made-up OSC 7999 stayed absent`,
    )
  }
  for (const s of osc99Steps) {
    if (s.matchedEntry !== null) {
      return open(describeNonExactMatch(s))
    }
  }
  for (const s of osc99Steps) {
    if (s.waitedMs < minRequired || s.totalWaitedMs < minRequired) {
      return open(
        `OSC ${s.selector} waited only ${Math.min(s.waitedMs, s.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`,
      )
    }
  }
  if (!osc9Matched && !osc777Matched) {
    return open(
      "neither OSC 9 nor OSC 777 arrived through cmux notification.list in this run, so silence on OSC 99 cannot decide No",
    )
  }
  for (const s of osc99Steps) {
    if (s.otherNewEntries > 0) {
      return open(`OSC ${s.selector} saw ${s.otherNewEntries} new notification(s) without our text, so No is unsafe`)
    }
  }
  const arrivedLabel = osc9Matched && osc777Matched ? "OSC 9 and OSC 777" : osc9Matched ? "OSC 9" : "OSC 777"
  return cmuxNotificationDecision(
    false,
    expected,
    reading,
    `none of the three OSC 99 forms (Kitty i=, d=1, p=title; cmux documented three-part; cmux documented simple) appeared in cmux notification.list after full waits (${osc99.waitedMs}ms, ${osc99Doc3.waitedMs}ms, ${osc99DocSimple.waitedMs}ms) while ${arrivedLabel} arrived through the same socket`,
  )
}
