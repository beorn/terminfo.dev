/**
 * Pure grading rules for cmux's `notification.list` control-socket reading (#34529 Piece 38).
 *
 * Rules:
 * - Ordered sequence: OSC 7999 (made-up) -> OSC 99 (full Kitty i=, d=1, p=title) -> OSC 777 -> OSC 9.
 * - Read `notification.list` before and after each command while cmux stays focused; never press anything
 *   and stop immediately if macOS raises a permission prompt. Never use cmux's socket create command.
 * - Wait at least `max(2000 ms, 3 * longestArrivalMs)` for any silent command.
 * - OSC 9 and OSC 777: Supported only when our exact random text appears in `notification.list` and
 *   OSC 7999's text does not.
 * - OSC 99: Unsupported only when OSC 9 or OSC 777 arrived through the same socket in the same run,
 *   the full Kitty OSC 99 command was sent and parsed, its text is in no entry after the full wait,
 *   and OSC 7999 stayed absent.
 */
import { decidedOn } from "./deciding-calls.ts"
import { notTestedResult } from "./helpers.ts"
import type { CmuxNotificationReading, CmuxNotificationStepReading, ProbeCallbackResult } from "./types.ts"

export const CMUX_NOTIFICATION_PROBES: readonly string[] = [
  "extensions.osc99-kitty-notify",
  "extensions.osc777-notify",
  "extensions.notifications",
]

export const CMUX_NOTIFICATION_ORDER = ["7999", "99", "777", "9"] as const
export const CMUX_NOTIFICATION_MIN_WAIT_MS = 2000

const FULL_OSC99_PATTERN = /^\x1b\]99;i=[^:;]+:d=1:p=title;.+?\x1b\\$/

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
  return false
}

function describeNonExactMatch(step: CmuxNotificationStepReading): string {
  const entry = step.matchedEntry
  if (!entry) return `OSC ${step.selector} did not match`
  if (step.selector === "777") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) {
      parts.push(
        entry.titleMatch === undefined || entry.titleMatch === null
          ? "title missing"
          : entry.titleMatch.field === "title"
            ? "title was only part of the title field"
            : `title appeared in ${entry.titleMatch.field} (${entry.titleMatch.exact ? "exact" : "partial"})`,
      )
    }
    if (!bodyOk) {
      parts.push(
        entry.textMatch === null
          ? "body missing"
          : entry.textMatch.field === "body"
            ? "body was only part of the body field"
            : `body appeared in ${entry.textMatch.field} (${entry.textMatch.exact ? "exact" : "partial"})`,
      )
    }
    return `OSC 777 text did not equal the whole title and body fields (${parts.join("; ")})`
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
  const osc777 = reading.steps["777"]
  const osc9 = reading.steps["9"]
  const step = reading.steps[selector]

  if (!madeUp.positionAnswered) {
    return open("cmux did not answer the cursor position check behind the made-up OSC 7999 control")
  }
  if (madeUp.matchedEntry !== null || madeUp.totalWaitedMs < minRequired) {
    return open(
      madeUp.matchedEntry !== null
        ? "made-up OSC 7999 control appeared in cmux notification.list"
        : `made-up OSC 7999 control waited only ${madeUp.totalWaitedMs}ms (< ${minRequired}ms)`,
    )
  }
  if (!step.positionAnswered) {
    return open(`cmux did not answer the cursor position check behind OSC ${selector}`)
  }

  const osc9Matched = osc9.positionAnswered && stepMatchedExactly(osc9)
  const osc777Matched = osc777.positionAnswered && stepMatchedExactly(osc777)

  if (selector === "9" || selector === "777") {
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
    if (step.totalWaitedMs < minRequired) {
      return open(`OSC ${selector} waited only ${step.totalWaitedMs}ms (< ${minRequired}ms)`)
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
      `OSC ${selector} did not appear in cmux notification.list after ${step.totalWaitedMs}ms while OSC ${selector === "9" ? "777" : "9"} arrived through the same socket`,
    )
  }

  // OSC 99 (Kitty notification protocol)
  if (!FULL_OSC99_PATTERN.test(osc99.sequence)) {
    return open("OSC 99 must send Kitty's full notification form (i=, d=1, p=title), not only p=?")
  }
  const expected =
    "OSC 99 (full Kitty i=, d=1, p=title) delivers our exact random text into cmux notification.list while made-up OSC 7999 does not"
  if (stepMatchedExactly(osc99)) {
    return cmuxNotificationDecision(
      true,
      expected,
      reading,
      `OSC 99 arrived in cmux notification.list (${osc99.arrivalMs ?? 0}ms); made-up OSC 7999 stayed absent`,
    )
  }
  if (osc99.matchedEntry !== null) {
    return open(describeNonExactMatch(osc99))
  }
  if (osc99.totalWaitedMs < minRequired) {
    return open(`OSC 99 waited only ${osc99.totalWaitedMs}ms (< ${minRequired}ms)`)
  }
  if (!osc9Matched && !osc777Matched) {
    return open(
      "neither OSC 9 nor OSC 777 arrived through cmux notification.list in this run, so silence on OSC 99 cannot decide No",
    )
  }
  if (osc99.otherNewEntries > 0) {
    return open(`OSC 99 saw ${osc99.otherNewEntries} new notification(s) without our text, so No is unsafe`)
  }
  const arrivedLabel = osc9Matched && osc777Matched ? "OSC 9 and OSC 777" : osc9Matched ? "OSC 9" : "OSC 777"
  return cmuxNotificationDecision(
    false,
    expected,
    reading,
    `OSC 99 (i=, d=1, p=title) did not appear in cmux notification.list after ${osc99.totalWaitedMs}ms while ${arrivedLabel} arrived through the same socket`,
  )
}
