/** The history half of extensions.reflow (#45557, @cto 0eb89a90): a note beside the status, never the status. */
import type { ReflowHistory } from "../../packages/probe-defs/src/extensions.ts"

export type { ReflowHistory }

/**
 * The four measured words as note text. extensions.ts's own reflowHistoryWords says the same words for a probe's note;
 * scripts/reflow-history.test.ts holds the two together, so a wording change on one side fails rather than drifts.
 */
export function reflowHistoryWords(history: ReflowHistory): string {
  switch (history) {
    case "re-wrapped":
      return "re-wrapped"
    case "not-re-wrapped":
      return "not re-wrapped"
    case "left-to-the-host":
      return "left to the host"
    case "not-measured":
      return "not measured"
  }
}

/**
 * The history a stored result measured, read from its raw reply. Only a reflow result whose reply carries one of the
 * four words has it; an older result (a reply from before the probe recorded history), a reply for another feature, a
 * missing reply and a malformed one all read undefined, so a page shows nothing rather than a guess.
 */
export function reflowHistoryOf(
  run: { readonly rawReplies?: Record<string, string> },
  result: { readonly featureId: string; readonly rawReplyRef?: string | undefined },
): ReflowHistory | undefined {
  if (result.featureId !== "extensions.reflow" || result.rawReplyRef === undefined) return undefined
  const raw = run.rawReplies?.[result.rawReplyRef]
  if (raw === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  const history = (parsed as { history?: unknown } | null)?.history
  return history === "re-wrapped" ||
    history === "not-re-wrapped" ||
    history === "left-to-the-host" ||
    history === "not-measured"
    ? history
    : undefined
}
