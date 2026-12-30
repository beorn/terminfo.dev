/**
 * The two recorded calls a check was decided on (#48558). Runs of the next test version already carry them. Until that
 * version is on main, the page's reader checks them here; then `decidingCallsProblem` of @terminfo/probe-defs takes its
 * place and this file goes.
 */
function callLogKey(rawReplyRef: string): string {
  const repeat = "collector.repeatResponse."
  const id = rawReplyRef.replace(/\.callbackResponse$/, "")
  return id.startsWith(repeat) ? `collector.repeatCallLog.${id.slice(repeat.length)}` : `${id}.callLog`
}

/** Why a stored check's deciding calls do not stand, or undefined when they do. A build stops on any answer. */
export function decidingCallsProblem(
  { decidingCalls, rawReplyRef }: { readonly decidingCalls?: unknown; readonly rawReplyRef?: string },
  callIds: (key: string) => ReadonlySet<number> | undefined,
): string | undefined {
  if (decidingCalls === undefined) return undefined
  // A stored run is data: `null` gets the same answer as any other wrong shape, not a crash that names no file.
  const { sent, read, ...unknown } = Object(decidingCalls) as { sent: number; read: number }
  if (![sent, read].every(Number.isSafeInteger) || Object.keys(unknown).length > 0) return "need exactly sent and read"
  if (rawReplyRef === undefined) return "stand without a reply that names their call log"
  const key = callLogKey(rawReplyRef)
  const ids = callIds(key)
  if (ids === undefined) return `point into ${key}, which this run does not keep`
  const missing = [sent, read].find((id) => !ids.has(id))
  if (missing !== undefined) return `name call ${String(missing)}, which ${key} does not have`
  return read < sent ? `read in call ${String(read)}, before call ${String(sent)} sent the command` : undefined
}
