/**
 * #44175 (@cto f8672cfd, bad6bc50): the words a Supported cell carries when its run turned on a setting the app
 * ships off or behind a prompt. Pure, so the site theme and the data loaders share the one wording.
 */
import type { RunNonDefaultSetting } from "@terminfo/probe-defs"
import { graphemeModeQualifier } from "@terminfo/probe-defs/grapheme-mode-qualifier"

/** Kitty has no switch for a second color scheme: it takes two files in its folder (#34529). The rest is "name = value". */
function settingWords({ setting, value }: Pick<RunNonDefaultSetting, "setting" | "value">): string {
  return setting === "theme files" ? "a dark and a light theme file saved" : `${setting} = ${value}`
}

/**
 * The qualifier for this feature's row, or undefined when the run's setting does not list the feature. A green row says
 * "only with", never "off by default": those words stand on red rows we haven't tested with the setting on, and one page
 * gave them green and red (page review of Dec 26, #45888).
 */
export function nonDefaultSettingQualifier(
  setting: Pick<RunNonDefaultSetting, "setting" | "value" | "default" | "features"> | undefined,
  featureId: string,
): string | undefined {
  if (!setting?.features.includes(featureId)) return undefined
  return setting.default === "off" ? `only with ${settingWords(setting)}` : `asks first (${setting.setting})`
}

/**
 * The sentence under the name line of an opened Supported card when the row carries a condition qualifier
 * (#45888, #34529 Piece 123 pt 1). Keeps every existing qualifier (including per-row qualifiers such as
 * `after CSI ? 2027 h`), and on Ghostty's mode 2031 adds one plain sentence explaining why two themes are needed.
 */
export function conditionCardNote(
  qualifier: string | undefined,
  setting: Parameters<typeof nonDefaultSettingQualifier>[0],
  featureId: string,
): string | undefined {
  if (!qualifier) return undefined
  const base = `${qualifier[0]!.toUpperCase()}${qualifier.slice(1)}.`
  if (
    featureId === "modes.color-scheme-reporting" &&
    setting?.setting === "theme" &&
    setting.features.includes(featureId)
  ) {
    return `${base} Without two themes, Ghostty reports “light” after every switch.`
  }
  return base
}

/**
 * Some runs start the app without its scrollbar, because the bar fades in and out and no two pictures were the same.
 * Then every card about the lines above the screen says so (#34529). It reads the run's own start command.
 */
export function hiddenScrollbarNote(config: string | null | undefined, featureId: string): string | undefined {
  const aboutHistory = /^(?:scrollback\.|erase\.screen\.scrollback$|extensions\.osc720-)/.test(featureId)
  return aboutHistory && /\bscrollbar[= ]never\b/.test(config ?? "") ? "Measured with the scrollbar hidden." : undefined
}

/** Closed list of known ligature-capable fonts the setup installs (#34529). Never guess from free text. */
const KNOWN_LIGATURE_FONTS = ["JetBrains Mono"] as const

/**
 * Runs that measure font ligatures install a known font with ligatures as part of the setup, not as an app setting.
 * The card names it (#34529): "Measured with JetBrains Mono, a font with ligatures."
 */
export function ligatureFontNote(fontOrConfig: string | null | undefined, featureId: string): string | undefined {
  if (featureId !== "extensions.font-ligatures" || !fontOrConfig) return undefined
  const font = KNOWN_LIGATURE_FONTS.find((known) =>
    new RegExp(`(^|[^A-Za-z0-9])${known.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^A-Za-z0-9])`).test(fontOrConfig),
  )
  return font ? `Measured with ${font}, a font with ligatures.` : undefined
}

/**
 * Windows' classic console keeps blinking text still while Windows' animation effects are off, as they were on the
 * machine that measured it. Those runs switched them on before the console opened (#34529). Each run stores what it
 * found, so a version is named here only after its runs were read.
 */
const ANIMATION_EFFECTS_SWITCHED_ON: readonly string[] = ["10.0.26100.34029"]

export function animationEffectsNote(
  subject: { readonly kind?: string | null; readonly id?: string | null; readonly version?: string | null } | undefined,
  featureId: string,
  status: string | undefined,
): string | undefined {
  return featureId === "sgr.blink" &&
    status === "supported" &&
    subject?.kind === "term" &&
    subject.id === "conhost" &&
    ANIMATION_EFFECTS_SWITCHED_ON.includes(subject.version ?? "")
    ? "Measured with Windows’ animation effects on. With them off, the text doesn’t blink."
    : undefined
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
  // Off or asking first, the setting was on: a red row that didn't say so would read as the app as delivered (#34529).
  if (status !== "unsupported" || !setting?.features.includes(featureId)) return undefined
  return `even with ${settingWords(setting)}`
}

/**
 * #44175 row 8 (@cpo/term fff8c662): what a second declared profile answered, beside a default result that differs
 * from it: "Unsupported · off by default, passed with altscreen on". One rule for every profile, in the profile's own
 * declared words. The first half of the label and the mark in the tables stay the default's. The words used to be
 * "Supported with …" and stood over a run that had failed, so a reader took that run for the passed one (page review
 * of Dec 28, #45888).
 */
export function secondProfileNote(
  status: string | undefined,
  supplement:
    | {
        readonly filled: boolean
        readonly noted?: string
        readonly qualifier: string
        readonly declaredDefault?: string
      }
    | undefined,
): string | undefined {
  if (!supplement || supplement.filled || status === "supported") return undefined
  if (supplement.noted === "supported") {
    // Only a red row says what the program ships: an untestable one isn't explained by the setting.
    const delivered = status === "unsupported" ? asDelivered(supplement.declaredDefault) : undefined
    return `${delivered ? `${delivered}, ` : ""}passed ${supplement.qualifier}`
  }
  // Screen's mode 1047 stood plain red beside rows that name altscreen, as if it failed with the option on too (#45888).
  return status === "unsupported" && supplement.noted === "untestable"
    ? `untestable ${supplement.qualifier}`
    : undefined
}

/**
 * The same in an opened card, which shows the default run: the reader has to know that this is the run that failed, and
 * that another one passed.
 */
export function secondProfileSentence(note: string | undefined): string | undefined {
  if (note === undefined) return undefined
  const [delivered, passed] = note.includes(", passed ")
    ? note.split(", passed ")
    : [undefined, note.split("passed ")[1]]
  const first = delivered ? `${delivered[0]!.toUpperCase()}${delivered.slice(1)}. ` : ""
  return passed === undefined
    ? `This is the run at default settings. The test was ${note}.`
    : `${first}This is the run at default settings. Another run of ours passed ${passed}.`
}

const OFF = "off by default"

/** What a program does as delivered, in the row's few words, from a profile's own declared default. */
function asDelivered(declaredDefault: string | undefined): string | undefined {
  if (!declaredDefault) return undefined
  return /asks first/i.test(declaredDefault) ? "reading asks first by default" : OFF
}

/**
 * #45888 (page review of Dec 26): a Supported result that only a run with the setting switched on gave stands on every
 * row with what the program does as delivered. Kitty's clipboard read stood there as plain Supported, while Kitty asks
 * the person first; a result with a note of its own (WezTerm's keyboard) already said it.
 */
export function filledSupportNote(
  status: string | undefined,
  supplement: { readonly filled: boolean; readonly qualifier?: string; readonly declaredDefault?: string } | undefined,
): string | undefined {
  if (status !== "supported" || !supplement?.filled) return undefined
  const delivered = asDelivered(supplement.declaredDefault)
  return delivered === OFF && supplement.qualifier ? `only ${supplement.qualifier}` : delivered
}

/**
 * #44175 (@cpo/term 50acb845, 284a39c0): the sentence under the name line of an opened card whose result a profile's
 * run filled: "Tested with clipboard read allowed (terminal.osc52 = "CopyPaste")." Where the result is Supported it also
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
  const note = status === "supported" ? asDelivered(supplement.declaredDefault) : undefined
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
  // The stored words are "off by default (CSI ? 2027 h)": a program switches it on itself, with that command.
  return graphemeModeQualifier.fromReason(result.reason)?.replace(/^off by default \((.+)\)$/, "after $1")
}
