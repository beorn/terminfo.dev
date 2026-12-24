/**
 * #44175 (@cto f8672cfd, bad6bc50): the words a Supported cell carries when its run turned on a setting the app
 * ships off or behind a prompt. Pure, so the site theme and the data loaders share the one wording.
 */
import type { RunNonDefaultSetting } from "@terminfo/probe-defs"
import { graphemeModeQualifier } from "@terminfo/probe-defs/grapheme-mode-qualifier"

/** The qualifier for this feature's row, or undefined when the run's setting does not list the feature. */
export function nonDefaultSettingQualifier(
  setting: Pick<RunNonDefaultSetting, "setting" | "value" | "default" | "features"> | undefined,
  featureId: string,
): string | undefined {
  if (!setting?.features.includes(featureId)) return undefined
  return setting.default === "off"
    ? `off by default (${setting.setting} = ${setting.value})`
    : `asks first (${setting.setting})`
}

/** "Supported · off by default (enable_kitty_keyboard = true)": only a Supported row carries the qualifier. */
export function qualifiedStatusLabel(label: string, status: string | undefined, qualifier: string | undefined): string {
  return status === "supported" && qualifier ? `${label} · ${qualifier}` : label
}

/**
 * #44175 row 8 (@cpo/term fff8c662): what a second declared profile answered, beside a default result that differs
 * from it: "Unsupported · Supported with altscreen on and truecolor on". One rule for every profile, in the profile's
 * own declared words. The first half of the label and the mark in the tables stay the default's.
 */
export function secondProfileNote(
  status: string | undefined,
  supplement: { readonly filled: boolean; readonly noted?: string; readonly qualifier: string } | undefined,
): string | undefined {
  if (!supplement || supplement.filled || supplement.noted !== "supported" || status === "supported") return undefined
  return `Supported ${supplement.qualifier}`
}

/**
 * #44175 (@cpo/term 50acb845, 284a39c0): the sentence under the name line of an opened card whose result a profile's
 * run filled and that is not Supported: "Tested with clipboard read allowed (terminal.osc52 = CopyPaste)." The pill
 * stays plain. Written only where the profile states what the program does by default: without that the launch
 * changed no setting there (WezTerm has none for clipboard reading), and the sentence would be false. It never stands
 * beside secondProfileNote's line, which needs a result the profile did not fill.
 */
export function testedWithSentence(
  status: string | undefined,
  supplement: { readonly filled: boolean; readonly qualifier: string; readonly declaredDefault?: string } | undefined,
): string | undefined {
  if (!supplement?.filled || !supplement.declaredDefault || !status || status === "supported") return undefined
  return `Tested ${supplement.qualifier}.`
}

/**
 * The per-row qualifier a probe writes on its own supported result (#45557): the probe's one helper both writes the
 * reason text and recognises it here, so an older record without one reads plain Supported and no second pattern
 * exists to drift from the wording.
 */
export function rowSettingQualifier(
  result: { readonly status?: string; readonly reason?: string } | undefined,
): string | undefined {
  if (result?.status !== "supported") return undefined
  return graphemeModeQualifier.fromReason(result.reason)
}
