import type { DecidedOn, DecidingCalls, ProbeAssertion, ProbeCallbackResult } from "./types.ts"

/** What the replayed call log answers for a compared reading (`LocateCalls` in viprobe). */
type Locate = (read: DecidedOn["read"], sent?: string) => DecidingCalls | undefined

/**
 * Where a callback's check keeps what its verdict compared. A symbol, so no JSON text of a result ever holds it: some
 * tests store another test's whole result inside their own reply.
 */
export const DECIDED_ON: unique symbol = Symbol("what the check was decided on")

/**
 * Say what a result's one check compared. `undefined` when several answers decided it together: it also takes off what
 * a shared grader handed over for one of them. An undecided result has no check and stays as it is.
 */
export function decidedOn<Result extends ProbeCallbackResult>(reading: DecidedOn | undefined, result: Result): Result {
  if (!result.assertions) return result
  if (result.assertions.length !== 1) throw new Error("One reading decides one check; name it on each check instead")
  return { ...result, assertions: result.assertions.map((assertion) => ({ ...assertion, [DECIDED_ON]: reading })) }
}

/**
 * Replace what each verdict compared by the two recorded calls behind it (#48558). It takes the replayed callback's own
 * return value: the log finds a reading by identity, and a JSON copy has lost it. Without `locate` no log is kept, and
 * a pair the log does not settle is unclear; both leave the check without the field. An id typed into a test is dropped.
 */
export function withDecidingCalls(result: ProbeCallbackResult, locate: Locate | undefined): ProbeCallbackResult {
  if (!result.assertions) return result
  const assertions = result.assertions.map(({ [DECIDED_ON]: reading, decidingCalls: _typed, ...assertion }) => {
    const decidingCalls = reading && locate?.(reading.read, reading.sent)
    return { ...assertion, ...(decidingCalls && { decidingCalls }) }
  })
  return { ...result, assertions }
}

/** A check as a run keeps it. Without a reply reference it names no log, so it keeps no deciding calls either. */
export function storedAssertion(
  featureId: string,
  { decidingCalls, ...assertion }: Omit<ProbeAssertion, "featureId" | "rawReplyRef">,
  rawReplyRef: string | undefined,
): ProbeAssertion {
  return { featureId, ...assertion, ...(rawReplyRef && { rawReplyRef, ...(decidingCalls && { decidingCalls }) }) }
}

/**
 * Where a run keeps the call log of the test behind a reply: a repeat's reply has the repeat's log, which counts its
 * calls from 0 again, and every other reply the test's own (@cto 914b422d).
 */
export function callLogKey(rawReplyRef: string): string {
  const repeat = "collector.repeatResponse."
  const id = rawReplyRef.replace(/\.callbackResponse$/, "")
  return id.startsWith(repeat) ? `collector.repeatCallLog.${id.slice(repeat.length)}` : `${id}.callLog`
}

/** Why a stored check's deciding calls do not stand, or undefined when they do. A build stops on any answer. */
export function decidingCallsProblem(
  { decidingCalls, rawReplyRef }: Pick<ProbeAssertion, "decidingCalls" | "rawReplyRef">,
  callIds: (key: string) => ReadonlySet<number> | undefined,
): string | undefined {
  if (decidingCalls === undefined) return undefined
  // A stored run is data: `null` gets the same answer as any other wrong shape, not a crash that names no file.
  const { sent, read, ...unknown } = Object(decidingCalls) as DecidingCalls
  if (![sent, read].every(Number.isSafeInteger) || Object.keys(unknown).length > 0) return "need exactly sent and read"
  if (rawReplyRef === undefined) return "stand without a reply that names their call log"
  const key = callLogKey(rawReplyRef)
  const ids = callIds(key)
  if (ids === undefined) return `point into ${key}, which this run does not keep`
  const missing = [sent, read].find((id) => !ids.has(id))
  if (missing !== undefined) return `name call ${String(missing)}, which ${key} does not have`
  return read < sent ? `read in call ${String(read)}, before call ${String(sent)} sent the command` : undefined
}
