/**
 * The condition a Supported result carries: "only with enable_kitty_keyboard = true", "asks first (…)", "the app
 * supplies the colors". One function for the row on a terminal page, the opened card, the comparison pages and the
 * bars. The terminal page used to build it itself, and the card had a second copy that knew less, so a condition the
 * row named was missing in the card and in every comparison (page review of Dec 28, #45888).
 */
import type { RunNonDefaultSetting } from "@terminfo/probe-defs"
import { appSuppliesNote } from "./app-supplies.ts"
import { outerDependentNote } from "./mux-outer-demotion.ts"
import { filledSupportNote, nonDefaultSettingQualifier, rowSettingQualifier } from "./non-default-setting.ts"

export interface NotedRun {
  readonly subject?: { readonly kind: string; readonly id?: string | null }
  readonly nonDefaultSetting?: RunNonDefaultSetting
}

export function supportNote(input: {
  readonly run: NotedRun | undefined
  readonly featureId: string
  /** The id the run stored the result under, when the page shows it under another one. */
  readonly storedId?: string
  readonly status: string | undefined
  readonly result:
    | {
        readonly status?: string
        readonly reason?: string
        readonly supplement?: Parameters<typeof filledSupportNote>[1]
      }
    | undefined
}): string | undefined {
  const { run, featureId, status, result } = input
  return (
    nonDefaultSettingQualifier(run?.nonDefaultSetting, input.storedId ?? featureId) ??
    rowSettingQualifier(result) ??
    appSuppliesNote(run?.subject as Parameters<typeof appSuppliesNote>[0], featureId, status) ??
    outerDependentNote(run?.subject?.kind, featureId, status, run?.subject?.id) ??
    filledSupportNote(status, result?.supplement)
  )
}
