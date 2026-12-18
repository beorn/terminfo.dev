/**
 * Rules 16 and 17 (@cpo/term, Dec 18 2026): a terminal with under half its tests decided leaves the ranking and the
 * Baseline, behind one "Measured soon" line, and its open cards say "Not measured here yet". The share is the decided
 * cells (Supported or Unsupported) over the catalog's ids for that context; the bar's tooltip names the same subject
 * (id, OS, OS version, and the multiplexer or outer terminal where the context sets one).
 */

export interface DecidedShareInput {
  readonly counts: Readonly<Partial<Record<string, number>>>
  readonly catalogIds: readonly string[]
}

export interface DecidedShare {
  readonly decided: number
  readonly total: number
  /** 0 to 1; 0 when the catalog is empty. */
  readonly share: number
  /** True when fewer than half the catalog's ids are decided: the context leaves the ranking (rule 16). */
  readonly measuredSoon: boolean
}

export function decidedShare({ counts, catalogIds }: DecidedShareInput): DecidedShare {
  const total = catalogIds.length
  const decided = (counts.supported ?? 0) + (counts.unsupported ?? 0)
  return { decided, total, share: total === 0 ? 0 : decided / total, measuredSoon: decided * 2 < total }
}

/** Rule 17: the words a result bar's tooltip shows for one context's subject. */
export function subjectTooltip(subject: {
  readonly id: string
  readonly os?: string
  readonly osVersion?: string
  readonly mux?: string | null
  readonly outerTerminal?: string | null
}): string {
  const system = [subject.os, subject.osVersion].filter(Boolean).join(" ")
  const path = [subject.mux, subject.outerTerminal].filter(Boolean).join(" on ")
  return [subject.id, system, path].filter(Boolean).join(" · ")
}
