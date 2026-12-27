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

/**
 * A red row measured with the setting switched on: "even with enable_kitty_keyboard = true". WezTerm's keyboard flags 8
 * and 16 stood plain red beside flags 1, 2 and 4, which name the setting, as if ours had been off (#45888). "Even with"
 * keeps it from sounding as if the setting helped.
 */
export function evenWithSettingNote(
  status: string | undefined,
  setting: Parameters<typeof nonDefaultSettingQualifier>[0],
  featureId: string,
): string | undefined {
  if (status !== "unsupported" || setting?.default !== "off" || !setting.features.includes(featureId)) return undefined
  return `even with ${setting.setting} = ${setting.value}`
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

/** What a program does as delivered, in the row's few words, from a profile's own declared default. */
function asDelivered(declaredDefault: string | undefined): string | undefined {
  if (!declaredDefault) return undefined
  return /asks first/i.test(declaredDefault) ? "reading asks first by default" : "off by default"
}

/**
 * #45888 (page review of Dec 26): a Supported result that only a run with the setting switched on gave stands on every
 * row with what the program does as delivered. Kitty's clipboard read stood there as plain Supported, while Kitty asks
 * the person first; a result with a note of its own (WezTerm's keyboard) already said it.
 */
export function filledSupportNote(
  status: string | undefined,
  supplement: { readonly filled: boolean; readonly declaredDefault?: string } | undefined,
): string | undefined {
  return status === "supported" && supplement?.filled ? asDelivered(supplement.declaredDefault) : undefined
}

/**
 * #44175 (@cpo/term 50acb845, 284a39c0): the sentence under the name line of an opened card whose result a profile's
 * run filled: "Tested with clipboard read allowed (terminal.osc52 = CopyPaste)." Where the result is Supported it also
 * says what the program does as delivered (#45888). Written only where the profile states what the program does by default: without that the launch
 * changed no setting there (WezTerm has none for clipboard reading), and the sentence would be false. It never stands
 * beside secondProfileNote's line, which needs a result the profile did not fill.
 */
export function testedWithSentence(
  status: string | undefined,
  supplement: { readonly filled: boolean; readonly qualifier: string; readonly declaredDefault?: string } | undefined,
): string | undefined {
  if (!supplement?.filled || !supplement.declaredDefault || !status) return undefined
  const tested = `Tested ${supplement.qualifier}.`
  const note = filledSupportNote(status, supplement)
  return note ? `${tested} ${note[0]!.toUpperCase()}${note.slice(1)}.` : tested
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
