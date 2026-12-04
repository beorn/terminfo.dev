/**
 * Negatives that publish only beside a positive (#33034, @cto edab7573).
 *
 * A pixel negative such as the Kitty frame-two-only animation reading is decided from the probe's own bytes. If no
 * subject measured under the same suite (or the same probe definition / recorded protocol bytes; #39372) reads
 * Supported with those bytes, the bytes themselves are unproven, so the negative is held: the cell reads probe-invalid
 * with a reason in words, and the stored result stays the witnessed original.
 */
import { parseJsonStrict, type LoadedRun, type ProbeDigest, type RunTraceFacts } from "@terminfo/run-parser"
import type { SelectedContextCell } from "./selected-results.ts"

/** One negative branch whose publication needs a Supported reading of the same feature with the same probe bytes. */
export interface HeldNegative {
  readonly featureId: string
  readonly criterionBranch: string
  /** What the Supported reading proves, in a reader's words. */
  readonly needs: string
}

export const HELD_NEGATIVES: readonly HeldNegative[] = [
  {
    featureId: "extensions.kitty-graphics.animation",
    criterionBranch: "kitty-frame-two-only",
    needs: "a terminal that plays these exact frames shows the probe's bytes can animate",
  },
]

/** The cell's marker: the negative it held and why, so the move is visible and reversible. */
export interface HeldMarker {
  readonly criterionBranch: string
  readonly suiteId: string
  readonly needs: string
}

export type HeldWitnessRun = Pick<LoadedRun, "results" | "suiteId"> & {
  assertions: readonly { featureId: string; kind: string; assertionType?: string }[]
  probeDigests?: ReadonlyMap<string, Pick<ProbeDigest, "own">>
  rawReplies?: Readonly<Record<string, string>>
  readRaw?: () => Pick<RunTraceFacts, "rawReplies">
}

/** Witness identities collected from Supported screenshot runs for one held feature. */
export interface HeldWitnesses {
  readonly suites: ReadonlySet<string>
  readonly ownDigests: ReadonlySet<string>
  readonly runs: readonly HeldWitnessRun[]
  /** Lazy cache of normalized protocol signatures computed from `runs` only when needed. */
  readonly protocolSignatures: Set<string>
  scannedRuns: number
}

const KITTY_APC_PATTERN = /\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g

function normalizeKittyQuery(sequence: string): string | undefined {
  const frames = [...sequence.matchAll(KITTY_APC_PATTERN)]
  const first = frames[0]
  if (!first) return sequence
  const control = first[1] ?? ""
  const entries = control
    .split(",")
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const separator = entry.indexOf("=")
      if (separator <= 0) return undefined
      return [entry.slice(0, separator), entry.slice(separator + 1)] as const
    })
  if (entries.some((entry) => entry === undefined)) return undefined
  const params = entries as Array<readonly [string, string]>
  const action = params.find(([key]) => key === "a")?.[1]
  const format = params.find(([key]) => key === "f")?.[1]
  const isPixelTransfer = (action === "t" || action === "f" || action === "T") && format === "24"
  for (const continuation of frames.slice(1)) {
    const continuationControl = continuation[1] ?? ""
    for (const part of continuationControl.split(",").filter((entry) => entry.length > 0)) {
      const separator = part.indexOf("=")
      if (separator <= 0) return undefined
      const key = part.slice(0, separator)
      const value = part.slice(separator + 1)
      if (key === "m" || key === "q") continue
      if (key === "a" && value === action) continue
      return undefined
    }
  }
  const normalizedParams = params
    .filter(([key]) => key !== "m")
    .map(([key, value]) => {
      if (key === "i" || key === "I") return `${key}=<id>`
      if (isPixelTransfer && (key === "s" || key === "v")) return `${key}=<px>`
      return `${key}=${value}`
    })
    .join(",")
  let rgbTag = ""
  if (isPixelTransfer) {
    const base64 = frames.map((match) => match[2] ?? "").join("")
    const bytes = Buffer.from(base64, "base64")
    if (bytes.length < 3 || bytes.length % 3 !== 0) return undefined
    const r = bytes[0]
    const g = bytes[1]
    const b = bytes[2]
    let uniform = true
    for (let offset = 3; offset < bytes.length; offset += 3) {
      if (bytes[offset] !== r || bytes[offset + 1] !== g || bytes[offset + 2] !== b) {
        uniform = false
        break
      }
    }
    rgbTag = uniform ? `;rgb(${String(r)},${String(g)},${String(b)})` : `;nonuniform(${String(bytes.length)})`
  }
  const suffix = sequence.endsWith("\x1b[c") ? "+DA1" : ""
  return `G:${normalizedParams}${rgbTag}${suffix}`
}

/**
 * Normalize one feature's recorded Kitty protocol query sequence from a run's rawReplies so two runs that sent
 * the exact same animation commands and solid frame colours match across unrelated whole-suite hash moves (#39372),
 * while any change to protocol parameters (gap, loop, action, colour) produces a distinct signature.
 */
function recordedProtocolSignature(
  run: Pick<HeldWitnessRun, "rawReplies" | "readRaw">,
  featureId: string,
): string | undefined {
  const rawReplies = run.rawReplies ?? run.readRaw?.().rawReplies
  const raw = rawReplies?.[featureId]
  if (typeof raw !== "string" || raw.length === 0) return undefined
  const parsed = parseJsonStrict(`${featureId} held-negative trace`, raw)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  const queries = (parsed as { queries?: unknown }).queries
  if (!Array.isArray(queries) || queries.length === 0) return undefined
  const normalized: string[] = []
  for (const item of queries) {
    if (typeof item !== "object" || item === null) return undefined
    const sequence = (item as { sequence?: unknown }).sequence
    if (typeof sequence !== "string") return undefined
    const entry = normalizeKittyQuery(sequence)
    if (entry === undefined) return undefined
    normalized.push(entry)
  }
  return normalized.join("\n")
}

function isWitnessed(
  featureId: string,
  run: Pick<HeldWitnessRun, "suiteId" | "probeDigests" | "rawReplies" | "readRaw">,
  witness: ReadonlySet<string> | HeldWitnesses | undefined,
): boolean {
  if (witness === undefined) return false
  if ("has" in witness) return witness.has(run.suiteId)
  if (witness.suites.has(run.suiteId)) return true
  const own = run.probeDigests?.get(featureId)?.own
  if (own !== undefined && witness.ownDigests.has(own)) return true
  if (witness.runs.length === 0) return false
  const signature = recordedProtocolSignature(run, featureId)
  if (signature === undefined) return false
  if (witness.protocolSignatures.has(signature)) return true
  while (witness.scannedRuns < witness.runs.length) {
    const candidate = witness.runs[witness.scannedRuns]
    witness.scannedRuns++
    if (!candidate) continue
    const candidateSignature = recordedProtocolSignature(candidate, featureId)
    if (candidateSignature === undefined) continue
    witness.protocolSignatures.add(candidateSignature)
    if (candidateSignature === signature) return true
  }
  return false
}

/**
 * Suites (and per-probe own digests / lazy wire-command witnesses; #39372) in which at least one run reads each held
 * feature Supported by screenshot: a Supported result whose run holds a positive screenshot assertion for it. A
 * Supported from a path that never painted the probe's frames proves nothing about its bytes (@cto 413dbac4).
 */
export function supportedSuites(
  runs: readonly HeldWitnessRun[],
  held: readonly HeldNegative[],
): Map<string, HeldWitnesses> {
  const witnesses = new Map<
    string,
    {
      suites: Set<string>
      ownDigests: Set<string>
      runs: HeldWitnessRun[]
      protocolSignatures: Set<string>
      scannedRuns: number
    }
  >(
    held.map((row) => [
      row.featureId,
      {
        suites: new Set<string>(),
        ownDigests: new Set<string>(),
        runs: [],
        protocolSignatures: new Set<string>(),
        scannedRuns: 0,
      },
    ]),
  )
  for (const run of runs) {
    // A run with no results array recorded no reading at all, so it witnesses nothing.
    for (const result of run.results ?? []) {
      if (result.status !== "supported" || result.assertionType !== "screenshot") continue
      const bucket = witnesses.get(result.featureId)
      if (!bucket) continue
      const painted = run.assertions.some(
        (assertion) =>
          assertion.featureId === result.featureId &&
          assertion.kind === "positive" &&
          assertion.assertionType === "screenshot",
      )
      if (!painted) continue
      bucket.suites.add(run.suiteId)
      const own = run.probeDigests?.get(result.featureId)?.own
      if (own !== undefined) bucket.ownDigests.add(own)
      bucket.runs.push(run)
    }
  }
  return witnesses
}

/** Hold each unwitnessed negative in one context's cells; returns the held feature ids. */
export function applyHeld(
  cells: Record<string, SelectedContextCell>,
  held: readonly HeldNegative[],
  witnessed: ReadonlyMap<string, ReadonlySet<string> | HeldWitnesses>,
): string[] {
  const ids: string[] = []
  for (const row of held) {
    const cell = cells[row.featureId]
    const featureResult = cell?.featureResult
    if (!cell || !featureResult || featureResult.status !== "unsupported") continue
    if (cell.result.criterionBranch !== row.criterionBranch || cell.reopened) continue
    if (isWitnessed(row.featureId, cell.run, witnessed.get(row.featureId))) continue
    cells[row.featureId] = {
      ...cell,
      featureResult: { ...featureResult, status: "probe-invalid", strength: null },
      held: { criterionBranch: row.criterionBranch, suiteId: cell.run.suiteId, needs: row.needs },
    }
    ids.push(row.featureId)
  }
  return ids
}

export function publicHeldReason(marker: HeldMarker): string {
  return `Unsupported not published: no subject measured under suite ${marker.suiteId} reads Supported with the same bytes, and ${marker.needs}.`
}
