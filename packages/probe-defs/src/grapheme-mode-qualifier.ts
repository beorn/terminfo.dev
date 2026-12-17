/**
 * The one wording of the status qualifier a row carries when it passes only with a setting on,
 * written and recognised here so a writer and a reader cannot drift apart. `text` goes into the passing
 * row's reason; `fromReason` recognises exactly one of these texts in a stored reason, so an older record
 * needs no new field.
 */
const QUALIFIERS = {
  graphemeMode: "off by default (CSI ? 2027 h)",
  /** WezTerm's own Unicode version switch, carried by text.wide.emoji-vs16 (@cpo/term 93add4da). */
  weztermUnicodeVersion: "off by default (OSC 1337;UnicodeVersion=14)",
} as const

export const graphemeModeQualifier = {
  text: QUALIFIERS.graphemeMode,
  weztermUnicodeVersion: QUALIFIERS.weztermUnicodeVersion,
  /** The qualifier a stored Supported reason carries, or undefined when the reason is not this wording. */
  fromReason(reason: string | undefined): string | undefined {
    const stored = reason?.trim()
    return Object.values(QUALIFIERS).find((text) => text === stored)
  },
} as const
