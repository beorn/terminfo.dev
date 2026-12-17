/**
 * The one wording of the status qualifier a row carries when it passes only with the mode
 * on, written and recognised here so a writer and a reader cannot drift apart. `text` goes into the passing row's
 * reason; `fromReason` recognises exactly that text in a stored reason, so an older record needs no new field.
 */
export const graphemeModeQualifier = {
  text: "off by default (CSI ? 2027 h)",
  /** The qualifier a stored Supported reason carries, or undefined when the reason is not this wording. */
  fromReason(reason: string | undefined): string | undefined {
    const stored = reason?.trim()
    return stored === graphemeModeQualifier.text ? stored : undefined
  },
} as const
