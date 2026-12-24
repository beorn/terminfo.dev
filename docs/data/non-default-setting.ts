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
