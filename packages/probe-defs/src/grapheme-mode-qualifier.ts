/**
 * The one wording of the status qualifier a row carries when it passes only with a setting on,
 * written and recognised here so a writer and a reader cannot drift apart. `text` goes into the passing
 * row's reason; `fromReason` recognises exactly one of these texts in a stored reason, so an older record
 * needs no new field.
 */
const QUALIFIERS = {
  graphemeMode: "off by default (CSI ? 2027 h)",
  /** WezTerm's own Unicode version switch, carried by text.wide.emoji-vs16. */
  weztermUnicodeVersion: "off by default (OSC 1337;UnicodeVersion=14)",
  /** Ghostty ships mode 1035 on, and that keeps its keypad numeric (1.4.0 modes.zig:394, key_encode.zig:654-660). */
  keypadNumLock: "off by default (CSI ? 1035 l)",
} as const

export const graphemeModeQualifier = {
  text: QUALIFIERS.graphemeMode,
  weztermUnicodeVersion: QUALIFIERS.weztermUnicodeVersion,
  keypadNumLock: QUALIFIERS.keypadNumLock,
  /** The qualifier a stored Supported reason carries, or undefined when the reason is not this wording. */
  fromReason(reason: string | undefined): string | undefined {
    const stored = reason?.trim()
    return Object.values(QUALIFIERS).find((text) => text === stored)
  },
} as const
