/**
 * #44175 (@cto f8672cfd, bad6bc50): the words a Supported cell carries when its run turned on a setting the app
 * ships off or behind a prompt. Pure, so the site theme and the data loaders share the one wording.
 */
import type { RunNonDefaultSetting } from "@terminfo/probe-defs"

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
