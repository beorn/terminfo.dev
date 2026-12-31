/**
 * Pure grading rules for cmux's `notification.list` control-socket reading (#34529 Piece 38/38c/38d + cooldown/retry).
 *
 * Rules:
 * - Ordered sequence: OSC 7999 (made-up) -> OSC 99 (full Kitty i=, d=1, p=title) ->
 *   OSC 99 three-part form as documented at cmux.com/docs/notifications ->
 *   OSC 99 simple form as documented at cmux.com/docs/notifications -> OSC 777 -> OSC 9.
 * - Ghostty (manaflow-ai/ghostty@cb1ef7091 src/Surface.zig:8303-8308) rate-limits desktop notifications to
 *   1 per second (`last.durationTo(now).toSeconds() < 1`), plus 1 per 5s for identical content (:8319-8326).
 *   After any entry that arrives, wait `CMUX_NOTIFICATION_COOLDOWN_MS` (2000ms = 1000ms limit + 1000ms reserve)
 *   before the next command.
 * - Any retryable step (`9`, `99`, `99-doc-3part`, `99-doc-simple`) that brings nothing on the first try is
 *   sent ONCE more with a fresh nonce/id after `CMUX_NOTIFICATION_COOLDOWN_MS` quiet time. If the first try
 *   arrives, no second try is sent. Both tries are recorded.
 * - No ONLY if BOTH tries bring nothing (each waiting >= max(2000ms, 3 * longestArrivalMs), with fresh text
 *   and cooldown >= 2000ms) AND OSC 777 arrived in the same run, while OSC 7999 stayed absent.
 */
import { decidedOn } from "./deciding-calls.ts"
import { notTestedResult } from "./helpers.ts"
import type {
  CmuxNotificationFieldMatch,
  CmuxNotificationMatch,
  CmuxNotificationReading,
  CmuxNotificationRetryReading,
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
  "99-title-body",
  "99-doc-3part",
  "99-doc-simple",
  "777",
  "9",
] as const

export const CMUX_NOTIFICATION_RETRY_STEPS: ReadonlySet<CmuxNotificationStepKey> = new Set([
  "9",
  "99",
  "99-title-body",
  "99-doc-3part",
  "99-doc-simple",
])

export const CMUX_NOTIFICATION_MIN_WAIT_MS = 2000
/** Ghostty src/Surface.zig:8303-8308 drops notifications < 1s after the last one; wait 1s + 1s reserve. */
export const CMUX_NOTIFICATION_COOLDOWN_MS = 2000
export const CMUX_DOC_OSC99_ONLY_NOTE = "takes it in the form its own documentation shows, not in Kitty's"
export const CMUX_TITLE_BODY_OSC99_ONLY_NOTE =
  "cmux shows it when it has a title and a body; with a title alone nothing arrived."

const FULL_OSC99_PATTERN = /^\x1b\]99;i=([^:;]+):d=1:p=title;.+?\x1b\\$/
const KITTY_OSC99_TITLE_BODY_PATTERN =
  /^\x1b\]99;i=([^:;]+):d=0:p=title;.+?\x1b\\\x1b\]99;i=\1:p=body;.+?\x1b\\$/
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

function entryMatchedExactly(selector: CmuxNotificationStepKey, entry: CmuxNotificationMatch | null): boolean {
  if (!entry) return false
  if (selector === "777") {
    return (
      entry.titleMatch?.field === "title" &&
      entry.titleMatch.exact &&
      entry.textMatch?.field === "body" &&
      entry.textMatch.exact
    )
  }
  if (selector === "9") {
    return entry.textMatch?.field === "body" && entry.textMatch.exact
  }
  if (selector === "99") {
    return entry.textMatch?.field === "title" && entry.textMatch.exact
  }
  if (selector === "99-title-body") {
    return (
      entry.titleMatch?.field === "title" &&
      entry.titleMatch.exact &&
      entry.textMatch?.field === "body" &&
      entry.textMatch.exact
    )
  }
  if (selector === "99-doc-3part") {
    return (
      entry.titleMatch?.field === "title" &&
      entry.titleMatch.exact &&
      entry.subtitleMatch?.field === "subtitle" &&
      entry.subtitleMatch.exact &&
      entry.textMatch?.field === "body" &&
      entry.textMatch.exact
    )
  }
  if (selector === "99-doc-simple") {
    return (entry.textMatch?.field === "title" || entry.textMatch?.field === "body") && entry.textMatch.exact
  }
  return false
}

function describeNonExactMatch(selector: CmuxNotificationStepKey, entry: CmuxNotificationMatch | null): string {
  if (!entry) return `OSC ${selector} did not match`
  if (selector === "777") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) parts.push(describeFieldFailure("title", "title", entry.titleMatch))
    if (!bodyOk) parts.push(describeFieldFailure("body", "body", entry.textMatch))
    return `OSC 777 text did not equal the whole title and body fields (${parts.join("; ")})`
  }
  if (selector === "99-title-body") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) parts.push(describeFieldFailure("title", "title", entry.titleMatch))
    if (!bodyOk) parts.push(describeFieldFailure("body", "body", entry.textMatch))
    return `OSC 99 (Kitty title and body) text did not equal the whole title and body fields (${parts.join("; ")})`
  }
  if (selector === "99-doc-3part") {
    const titleOk = entry.titleMatch?.field === "title" && entry.titleMatch.exact
    const subtitleOk = entry.subtitleMatch?.field === "subtitle" && entry.subtitleMatch.exact
    const bodyOk = entry.textMatch?.field === "body" && entry.textMatch.exact
    const parts: string[] = []
    if (!titleOk) parts.push(describeFieldFailure("title", "title", entry.titleMatch))
    if (!subtitleOk) parts.push(describeFieldFailure("subtitle", "subtitle", entry.subtitleMatch))
    if (!bodyOk) parts.push(describeFieldFailure("body", "body", entry.textMatch))
    return `OSC 99 (cmux documented three-part) text did not equal the whole title, subtitle, and body fields (${parts.join("; ")})`
  }
  if (selector === "99-doc-simple") {
    if (!entry.textMatch) {
      return "OSC 99 (cmux documented simple) matched entry did not record a whole-field title or body match"
    }
    if (entry.textMatch.field === "title" || entry.textMatch.field === "body") {
      return `OSC 99 (cmux documented simple) text was only part of the ${entry.textMatch.field} field, not equal to the whole field`
    }
    return `OSC 99 (cmux documented simple) text appeared in ${entry.textMatch.field} (${entry.textMatch.exact ? "exact" : "partial"}), not equal to the whole title or body field`
  }
  const expectedField = selector === "9" ? "body" : "title"
  if (!entry.textMatch) {
    return `OSC ${selector} matched entry did not record a whole-field ${expectedField} match`
  }
  if (entry.textMatch.field === expectedField) {
    return `OSC ${selector} text was only part of the ${expectedField} field, not equal to the whole field`
  }
  return `OSC ${selector} text appeared in ${entry.textMatch.field} (${entry.textMatch.exact ? "exact" : "partial"}), not equal to the whole ${expectedField} field`
}

function stepAttemptMatched(
  step: CmuxNotificationStepReading,
): { readonly attempt: 1 | 2; readonly arrivalMs: number | null } | null {
  if (step.positionAnswered && entryMatchedExactly(step.selector, step.matchedEntry)) {
    return { attempt: 1, arrivalMs: step.arrivalMs }
  }
  const retry = step.retry
  if (
    retry &&
    retry.positionAnswered &&
    retry.nonce !== step.nonce &&
    entryMatchedExactly(step.selector, retry.matchedEntry)
  ) {
    return { attempt: 2, arrivalMs: retry.arrivalMs }
  }
  return null
}

function validateSilentRetry(
  step: CmuxNotificationStepReading,
  minRequired: number,
  madeUpNonce: string,
): string | null {
  const retry: CmuxNotificationRetryReading | undefined = step.retry
  if (!retry) {
    return `OSC ${step.selector} brought nothing on try 1 and has no recorded second try after quiet cooldown`
  }
  if (!retry.positionAnswered) {
    return `cmux did not answer the cursor position check behind OSC ${step.selector} retry`
  }
  if (retry.cooldownWaitedMs < CMUX_NOTIFICATION_COOLDOWN_MS) {
    return `OSC ${step.selector} retry waited only ${retry.cooldownWaitedMs}ms quiet cooldown (< ${CMUX_NOTIFICATION_COOLDOWN_MS}ms)`
  }
  if (retry.nonce === step.nonce || retry.nonce === madeUpNonce) {
    return `OSC ${step.selector} retry did not use a fresh made-up text distinct from try 1`
  }
  if (step.titleNonce !== undefined && retry.titleNonce === step.titleNonce) {
    return `OSC ${step.selector} retry did not use a fresh title text distinct from try 1`
  }
  if (step.subtitleNonce !== undefined && retry.subtitleNonce === step.subtitleNonce) {
    return `OSC ${step.selector} retry did not use a fresh subtitle text distinct from try 1`
  }
  if (retry.matchedEntry !== null) {
    return describeNonExactMatch(step.selector, retry.matchedEntry)
  }
  if (retry.waitedMs < minRequired || retry.totalWaitedMs < minRequired) {
    return `OSC ${step.selector} retry waited only ${Math.min(retry.waitedMs, retry.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`
  }
  if (retry.otherNewEntries > 0) {
    return `OSC ${step.selector} retry saw ${retry.otherNewEntries} new notification(s) without our text, so No is unsafe`
  }
  return null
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
    ...CMUX_NOTIFICATION_ORDER.flatMap((key) => {
      const s = reading.steps[key]
      return [s.arrivalMs ?? 0, s.retry?.arrivalMs ?? 0]
    }),
  )
  const minRequired = Math.max(CMUX_NOTIFICATION_MIN_WAIT_MS, 3 * observedLongestArrivalMs)
  if (reading.minWaitMs < CMUX_NOTIFICATION_MIN_WAIT_MS || reading.requiredWaitMs < minRequired) {
    return open(
      `wait bound ${reading.requiredWaitMs}ms is shorter than required max(${CMUX_NOTIFICATION_MIN_WAIT_MS}ms, 3 * ${observedLongestArrivalMs}ms)`,
    )
  }

  const madeUp = reading.steps["7999"]
  const osc99 = reading.steps["99"]
  const osc99TitleBody = reading.steps["99-title-body"]
  const osc99Doc3 = reading.steps["99-doc-3part"]
  const osc99DocSimple = reading.steps["99-doc-simple"]
  const osc777 = reading.steps["777"]
  const osc9 = reading.steps["9"]
  const step = reading.steps[selector]

  const recordedMatchedIds = new Set<string>()
  for (const key of CMUX_NOTIFICATION_ORDER) {
    const s = reading.steps[key]
    if (s.matchedEntry) recordedMatchedIds.add(s.matchedEntry.id)
    if (s.retry?.matchedEntry) recordedMatchedIds.add(s.retry.matchedEntry.id)
  }
  const unmatchedDismissedCount = reading.dismissedIds.filter((id) => !recordedMatchedIds.has(id)).length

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

  const osc9Match = stepAttemptMatched(osc9)
  const osc777Match = stepAttemptMatched(osc777)
  const osc9Matched = osc9Match !== null
  const osc777Matched = osc777Match !== null

  if (selector === "9" || selector === "777") {
    if (!step.positionAnswered) {
      return open(`cmux did not answer the cursor position check behind OSC ${selector}`)
    }
    const expected = `OSC ${selector} delivers our exact random text into cmux notification.list while made-up OSC 7999 does not`
    const hit = selector === "9" ? osc9Match : osc777Match
    if (hit !== null) {
      const via = hit.attempt === 2 ? ` on retry (${hit.arrivalMs ?? 0}ms)` : ` (${hit.arrivalMs ?? 0}ms)`
      return cmuxNotificationDecision(
        true,
        expected,
        reading,
        `OSC ${selector} arrived in cmux notification.list${via}; made-up OSC 7999 stayed absent`,
      )
    }
    if (step.matchedEntry !== null) {
      return open(describeNonExactMatch(step.selector, step.matchedEntry))
    }
    if (step.waitedMs < minRequired || step.totalWaitedMs < minRequired) {
      return open(
        `OSC ${selector} waited only ${Math.min(step.waitedMs, step.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`,
      )
    }
    if (step.otherNewEntries > 0) {
      return open(`OSC ${selector} saw ${step.otherNewEntries} new notification(s) without our text, so No is unsafe`)
    }
    if (unmatchedDismissedCount > 0) {
      return open(
        `cleanup dismissed ${unmatchedDismissedCount} notification(s) without a recorded step match, so No is unsafe`,
      )
    }
    if (selector === "9") {
      const retryErr = validateSilentRetry(step, minRequired, madeUp.nonce)
      if (retryErr !== null) return open(retryErr)
      if (!osc777Matched) {
        return open(
          "OSC 777 did not arrive through cmux notification.list in this run, so silence on OSC 9 cannot decide No",
        )
      }
      return cmuxNotificationDecision(
        false,
        expected,
        reading,
        `OSC 9 did not appear in cmux notification.list on either try (${step.waitedMs}ms, retry ${step.retry!.waitedMs}ms after ${step.retry!.cooldownWaitedMs}ms quiet cooldown) while OSC 777 arrived through the same socket`,
      )
    }
    // selector === "777"
    if (!osc9Matched) {
      return open(
        "neither OSC 9 nor OSC 777 arrived through cmux notification.list in this run, so silence on OSC 777 cannot decide No",
      )
    }
    return cmuxNotificationDecision(
      false,
      expected,
      reading,
      `OSC 777 did not appear in cmux notification.list after ${step.waitedMs}ms before the next command while OSC 9 arrived through the same socket`,
    )
  }

  // OSC 99: check all four forms (Kitty title-only, Kitty title+body, cmux doc 3-part, cmux doc simple; each try 1 or try 2).
  const osc99Steps = [osc99, osc99TitleBody, osc99Doc3, osc99DocSimple] as const
  for (const s of osc99Steps) {
    if (!s.positionAnswered) {
      return open(`cmux did not answer the cursor position check behind OSC ${s.selector}`)
    }
  }
  const kittyMatch = FULL_OSC99_PATTERN.exec(osc99.sequence)
  if (!kittyMatch) {
    return open("OSC 99 must send Kitty's full notification form (i=, d=1, p=title), not only p=?")
  }
  const titleBodyMatch = KITTY_OSC99_TITLE_BODY_PATTERN.exec(osc99TitleBody.sequence)
  if (!titleBodyMatch) {
    return open(
      "OSC 99 must also send Kitty's title-and-body form (i=<id>:d=0:p=title;<title> then i=<id>:p=body;<body>)",
    )
  }
  const doc3Match = CMUX_DOC_OSC99_3PART_PATTERN.exec(osc99Doc3.sequence)
  if (!doc3Match) {
    return open("OSC 99 must also send cmux's documented three-part form (i=;e=1;d=0;p=title/subtitle, d=1;p=body)")
  }
  const docSimpleMatch = CMUX_DOC_OSC99_SIMPLE_PATTERN.exec(osc99DocSimple.sequence)
  if (!docSimpleMatch) {
    return open("OSC 99 must also send cmux's documented simple form (i=;e=1;d=0:TEXT)")
  }
  const try1Ids = [kittyMatch[1]!, titleBodyMatch[1]!, doc3Match[1]!, docSimpleMatch[1]!]
  if (new Set(try1Ids).size !== 4) {
    return open("OSC 99 forms must each use their own distinct notification id")
  }
  const distinctNonces = new Set([
    osc99.nonce,
    osc99TitleBody.titleNonce,
    osc99TitleBody.nonce,
    osc99Doc3.titleNonce,
    osc99Doc3.subtitleNonce,
    osc99Doc3.nonce,
    osc99DocSimple.nonce,
  ])
  if (
    !osc99TitleBody.titleNonce ||
    !osc99Doc3.titleNonce ||
    !osc99Doc3.subtitleNonce ||
    distinctNonces.size !== 7 ||
    distinctNonces.has(madeUp.nonce)
  ) {
    return open("OSC 99 forms must each use distinct made-up texts")
  }

  const expected =
    "OSC 99 (Kitty title-only, Kitty title+body, or cmux's documented three-part/simple forms) delivers our exact random text into cmux notification.list while made-up OSC 7999 does not"

  const kittyHit = stepAttemptMatched(osc99)
  if (kittyHit !== null) {
    const via = kittyHit.attempt === 2 ? ` on retry (${kittyHit.arrivalMs ?? 0}ms)` : ` (${kittyHit.arrivalMs ?? 0}ms)`
    return cmuxNotificationDecision(
      true,
      expected,
      reading,
      `OSC 99 (Kitty form) arrived in cmux notification.list${via}; made-up OSC 7999 stayed absent`,
    )
  }
  const titleBodyHit = stepAttemptMatched(osc99TitleBody)
  const doc3Hit = stepAttemptMatched(osc99Doc3)
  const docSimpleHit = stepAttemptMatched(osc99DocSimple)
  if (titleBodyHit !== null) {
    const titleOnlySilentBothTries =
      osc99.matchedEntry === null && osc99.retry !== undefined && osc99.retry.matchedEntry === null
    if (doc3Hit === null && docSimpleHit === null && titleOnlySilentBothTries) {
      return cmuxNotificationDecision(true, expected, reading, CMUX_TITLE_BODY_OSC99_ONLY_NOTE)
    }
    const via =
      titleBodyHit.attempt === 2 ? ` on retry (${titleBodyHit.arrivalMs ?? 0}ms)` : ` (${titleBodyHit.arrivalMs ?? 0}ms)`
    return cmuxNotificationDecision(
      true,
      expected,
      reading,
      `OSC 99 (Kitty title and body form) arrived in cmux notification.list${via}; made-up OSC 7999 stayed absent`,
    )
  }
  if (doc3Hit !== null || docSimpleHit !== null) {
    const arrivedForms = [
      ...(doc3Hit ? [`three-part${doc3Hit.attempt === 2 ? " retry" : ""} (${doc3Hit.arrivalMs ?? 0}ms)`] : []),
      ...(docSimpleHit
        ? [`simple${docSimpleHit.attempt === 2 ? " retry" : ""} (${docSimpleHit.arrivalMs ?? 0}ms)`]
        : []),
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
      return open(describeNonExactMatch(s.selector, s.matchedEntry))
    }
    if (s.retry && s.retry.matchedEntry !== null) {
      return open(describeNonExactMatch(s.selector, s.retry.matchedEntry))
    }
  }
  if (unmatchedDismissedCount > 0) {
    return open(
      `cleanup dismissed ${unmatchedDismissedCount} notification(s) without a recorded step match, so No is unsafe`,
    )
  }
  for (const s of osc99Steps) {
    if (s.waitedMs < minRequired || s.totalWaitedMs < minRequired) {
      return open(
        `OSC ${s.selector} waited only ${Math.min(s.waitedMs, s.totalWaitedMs)}ms before the next command (< ${minRequired}ms)`,
      )
    }
    if (s.otherNewEntries > 0) {
      return open(`OSC ${s.selector} saw ${s.otherNewEntries} new notification(s) without our text, so No is unsafe`)
    }
    const retryErr = validateSilentRetry(s, minRequired, madeUp.nonce)
    if (retryErr !== null) return open(retryErr)
  }
  // Verify retry sequences for OSC 99 forms also match their protocol shapes and use fresh ids distinct from try 1.
  const retryKittyMatch = FULL_OSC99_PATTERN.exec(osc99.retry!.sequence)
  const retryTitleBodyMatch = KITTY_OSC99_TITLE_BODY_PATTERN.exec(osc99TitleBody.retry!.sequence)
  const retryDoc3Match = CMUX_DOC_OSC99_3PART_PATTERN.exec(osc99Doc3.retry!.sequence)
  const retryDocSimpleMatch = CMUX_DOC_OSC99_SIMPLE_PATTERN.exec(osc99DocSimple.retry!.sequence)
  if (!retryKittyMatch || !retryTitleBodyMatch || !retryDoc3Match || !retryDocSimpleMatch) {
    return open("OSC 99 retry sequences must keep their full Kitty / title+body / documented cmux forms")
  }
  const allIds = [
    ...try1Ids,
    retryKittyMatch[1]!,
    retryTitleBodyMatch[1]!,
    retryDoc3Match[1]!,
    retryDocSimpleMatch[1]!,
  ]
  if (new Set(allIds).size !== 8) {
    return open("OSC 99 retries must each use a fresh notification id distinct from try 1 and other forms")
  }
  if (!osc777Matched || !osc9Matched) {
    return open(
      "both OSC 9 and OSC 777 must arrive through cmux notification.list in this run before silence on OSC 99 can decide No",
    )
  }
  return cmuxNotificationDecision(
    false,
    expected,
    reading,
    `none of the four OSC 99 forms (Kitty i=, d=1, p=title; Kitty title+body; cmux documented three-part; cmux documented simple) appeared in cmux notification.list across two tries each (try 1: ${osc99.waitedMs}ms, ${osc99TitleBody.waitedMs}ms, ${osc99Doc3.waitedMs}ms, ${osc99DocSimple.waitedMs}ms; retry: ${osc99.retry!.waitedMs}ms, ${osc99TitleBody.retry!.waitedMs}ms, ${osc99Doc3.retry!.waitedMs}ms, ${osc99DocSimple.retry!.waitedMs}ms) while OSC 9 and OSC 777 arrived through the same socket`,
  )
}
