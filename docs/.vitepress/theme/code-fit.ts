/**
 * #45920 — one size for the Expected and the Actual code, chosen by the longer.
 *
 * The card's contract (design, Dec 19): both codes stand at one size, the longer
 * decides; 16 px down to 12 in half steps; if even 12 does not fit side by side,
 * Expected goes above Actual at full width and the search starts again at 16.
 * Only a code that still does not fit at 12 on the full card width may break,
 * and only at spaces — the strip's CSS does that part.
 */
export const CODE_SIZES = [16, 15.5, 15, 14.5, 14, 13.5, 13, 12.5, 12] as const
export type CodeSize = (typeof CODE_SIZES)[number]

export interface CodeNeed {
  /** The whole code as the reader sees it. */
  readonly text: string
  /** The part drawn as the difference; its mark carries inline padding. */
  readonly marked?: string
}

/** How wide one code is at one size, in CSS px. */
export type CodeMeasure = (need: CodeNeed, size: CodeSize) => number

export interface CodeFit {
  readonly size: CodeSize
  readonly stacked: boolean
}

/** The largest size in half steps at which every need fits `width`, or undefined. */
export function chooseCodeSize(needs: readonly CodeNeed[], width: number, measure: CodeMeasure): CodeSize | undefined {
  if (needs.length === 0 || !(width > 0)) return undefined
  for (const size of CODE_SIZES) if (needs.every((need) => measure(need, size) <= width)) return size
  return undefined
}

/** `side` is one half's code width; `full` is the card's, used once the card stacks. */
export function fitCodeLayout(
  needs: readonly CodeNeed[],
  widths: { readonly side: number; readonly full: number },
  measure: CodeMeasure,
): CodeFit {
  const side = chooseCodeSize(needs, widths.side, measure)
  if (side !== undefined) return { size: side, stacked: false }
  const full = chooseCodeSize(needs, widths.full, measure)
  if (full !== undefined) return { size: full, stacked: true }
  return { size: CODE_SIZES[CODE_SIZES.length - 1], stacked: true }
}
