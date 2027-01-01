/**
 * Shared group contract-test + re-grade fixture harness (#28453).
 *
 * One fixture, one expected-cells table, one re-grade invocation, so each of #28018's eight group
 * steps is "contract + focused test" with no per-group reinvention. Precedent: #28001's 41
 * fixture/control tests and scripts/decrqss-regrade.test.ts (the working re-grade model).
 *
 * @fakes @terminfo/probe-defs
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  OBSERVATION_OUTCOMES,
  type ObservationOutcome,
  type ProbeDefinition,
  type ProbeCallbackResult,
  type TermProbeSource,
  type LibProbeSource,
  type TerminalQueryOutcome,
} from "../types.ts"
import { splitDecidableBasis } from "../decidable-basis.ts"
import { fencedSilenceStatus, isFencedSilence, withGuardedTerminalGeometry } from "../helpers.ts"

/** One feature's contract: the id, the outcome it must read when its controls hold, and its claim. */
export interface ContractRow {
  readonly id: string
  /** "decided" = a pass/fail is required; an explicit outcome = exactly that observation. */
  readonly expected: ObservationOutcome | "decided" | "not-tested"
  /** The one-line claim the focused test binds (#27832: every contract row binds a focused test). */
  readonly claim: string
}

export type GroupContract = readonly ContractRow[]

/**
 * A group's whole contract - the named set 28454 reviews: the group `name`, its `rows`, and the
 * focused test files that bind them. The test set is NAMED, never globbed from the definition
 * filename: terminfo's focused tests are grouped by observation/geometry category, so a group has no
 * `<def-file>*.test.ts` (measured 2026-10-09, @dev/3 - there is no `sgr*.test.ts`; SGR's probes are
 * exercised by `readback.test.ts` and `helper-observations.test.ts`).
 */
export interface GroupContractSpec {
  readonly group: string
  readonly rows: GroupContract
  /** Repo-relative paths of the focused test files that bind this group's observations. Named, never a glob. */
  readonly tests: readonly string[]
  /**
   * Named features the group declares but cannot bind here — a catalog id with no probe definition
   * in the current probe suite. They are carried so the contract NAMES them instead of silently dropping them
   * (the NotTestedCoverageResult reason at contract scope; @cto 27832: every contract row binds).
   */
  readonly namedUnavailable?: readonly NamedUnavailable[]
}

/** A named feature the contract reports but cannot bind, with the reason (reuses the coverage reason). */
export interface NamedUnavailable {
  readonly id: string
  readonly reason: "no-semantic-observable"
  /** The specific observable the current probe suite cannot expose for this id. */
  readonly noObservable: string
}

/**
 * The re-grade command for a group: its NAMED focused tests. terminfo.dev runs Vitest, so the runner
 * is `bunx --bun vitest run <paths>` - never Bun-native `bun test`.
 */
export function regradeCommand(spec: GroupContractSpec): string {
  return `cd vendor/terminfo.dev && bunx --bun vitest run ${spec.tests.join(" ")}`
}

/**
 * A contract is reviewable only when its named tests exist: a named path that is absent is a silent
 * gap, not a passing contract. Returns the missing paths (empty = the named set is real).
 */
export function missingContractTests(spec: GroupContractSpec, root: string): string[] {
  return spec.tests.filter((path) => !existsSync(join(root, path))).sort()
}

/** One stored observation, keyed by featureId — the run's measured outcome, never a placeholder. */
export interface StoredObservation {
  readonly outcome: string
  readonly note?: string
}

/** One stored run row, schema-v2, reduced to what a re-grade needs. */
export interface GroupRow {
  readonly file: string
  readonly terminal: string
  readonly version: string
  readonly runId: string
  /** The run's stored observations by featureId. An unobserved id is ABSENT here, never planted as "unknown". */
  readonly observations: Readonly<Record<string, StoredObservation>>
  readonly rawReplies: Readonly<Record<string, string>>
}

/**
 * One content directory a fixture reads. A directory is REQUIRED unless it is explicitly declared
 * `optional`; a required directory that cannot be read is a loud fault, never an empty fixture
 * (2026-10-09 @dev/10 review: a blanket catch turned missing/unreadable dirs into a silent pass).
 */
export interface GroupRowsSource {
  readonly dir: string
  /** A directory the fixture may legitimately not have. Its absence is reported in `excluded`, never dropped. */
  readonly optional?: boolean
}

/** An optional source that was absent or unreadable, named with its queried path and cause. */
export interface GroupRowsExclusion {
  readonly dir: string
  readonly path: string
  readonly cause: string
}

/** The fixture read: the rows, plus every optional source that was excluded (empty = none were). */
export interface GroupRowsRead {
  readonly rows: GroupRow[]
  readonly excluded: readonly GroupRowsExclusion[]
}

/**
 * Part 1 - the fixture. Reads content/ rows once; a group names only its own ids. Required sources
 * MUST read (a failure throws with the queried path); optional sources are declared and any that was
 * skipped is returned in `excluded`, so a caller can never read a missing directory as an empty set.
 */
export function loadGroupRows(
  contentDir: string,
  sources: readonly GroupRowsSource[] = [{ dir: "probes-apps" }, { dir: "probes-mux" }],
): GroupRowsRead {
  const rows: GroupRow[] = []
  const excluded: GroupRowsExclusion[] = []
  for (const source of sources) {
    const path = join(contentDir, source.dir)
    let names: string[]
    try {
      names = readdirSync(path)
    } catch (error) {
      const cause = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      if (source.optional === true) {
        excluded.push({ dir: source.dir, path, cause })
        continue
      }
      throw new Error(
        `loadGroupRows: required content directory ${source.dir} could not be read at ${path}: ${cause}`,
        {
          cause,
        },
      )
    }
    for (const name of names.filter((entry) => entry.endsWith(".json"))) {
      const data = JSON.parse(readFileSync(join(contentDir, source.dir, name), "utf8")) as {
        schemaVersion?: number
        runId?: unknown
        target?: { id?: string; version?: string }
        observations?: Array<{ featureId: string; outcome: string; note?: string }>
        rawReplies?: Record<string, string>
      }
      if (data.schemaVersion !== 2) {
        excluded.push({
          dir: source.dir,
          path: join(contentDir, source.dir, name),
          cause: `schemaVersion ${String(data.schemaVersion)} is not 2; the run was not loaded by name, not skipped in silence`,
        })
        continue
      }
      // #30815: a row is named by the identity its own bytes carry. The file name is a location,
      // never a substitute id, and an absent or empty id is NAMED here instead of being invented.
      if (typeof data.runId !== "string" || data.runId.length === 0) {
        excluded.push({
          dir: source.dir,
          path: join(contentDir, source.dir, name),
          cause: `runId ${JSON.stringify(data.runId)} is not a nonempty string; the run has no identity of its own and was not loaded by name, not skipped in silence`,
        })
        continue
      }
      const observations: Record<string, StoredObservation> = {}
      for (const item of data.observations ?? []) {
        if (typeof item?.featureId !== "string" || item.featureId.length === 0) continue
        observations[item.featureId] = { outcome: String(item.outcome), ...(item.note ? { note: item.note } : {}) }
      }
      rows.push({
        file: `${source.dir}/${name}`,
        terminal: data.target?.id ?? "unknown",
        version: data.target?.version ?? "unknown",
        runId: data.runId,
        observations,
        rawReplies: data.rawReplies ?? {},
      })
    }
  }
  return { rows, excluded }
}

/** The run's stored observation for a featureId, or undefined when the run did not observe it. */
export function storedObservation(row: GroupRow, featureId: string): StoredObservation | undefined {
  return row.observations[featureId]
}

/**
 * The stored observation a re-grade REQUIRES. A missing featureId is a loud fault naming the file and
 * the id (NO SILENT ERRORS), never an `unknown` placeholder a caller could mistake for a measurement.
 */
export function requireStoredObservation(row: GroupRow, featureId: string): StoredObservation {
  const found = row.observations[featureId]
  if (found === undefined) {
    throw new Error(
      `requireStoredObservation: ${row.file} carries no observation for ${featureId}; observed ids: ${Object.keys(row.observations).sort().join(", ") || "(none)"}`,
    )
  }
  return found
}

/**
 * Contract coverage: every probe id has a contract row, and no contract row names an unknown id.
 *
 * The decidable basis is the ONE `splitDecidableBasis` call (@cto 2026-10-10T15:49Z): a contract row
 * the schedule does not cover is `unknown` (red) UNLESS the spec explicitly annotates it in
 * `namedUnavailable`; the annotation is a checked note, never the predicate. The annotation is checked
 * the other way too — a named id the schedule DOES cover, or one outside the contract, is
 * `misdeclared`. There is no second copy of the set difference in this file.
 */
export function contractGaps(
  probes: readonly ProbeDefinition[],
  contract: GroupContract,
  namedUnavailable: readonly NamedUnavailable[] = [],
): { readonly uncovered: string[]; readonly unknown: string[]; readonly misdeclared: string[] } {
  const probeIds = new Set(probes.map((entry) => entry.id))
  const contractIds = contract.map((entry) => entry.id)
  const contractIdSet = new Set(contractIds)
  const { unavailableIds } = splitDecidableBasis(contractIds, [...probeIds])
  const annotated = new Set(namedUnavailable.map((entry) => entry.id))
  return {
    uncovered: [...probeIds].filter((id) => !contractIdSet.has(id)).sort(),
    // A contract row the schedule does not cover is red UNLESS it is explicitly annotated.
    unknown: unavailableIds.filter((id) => !annotated.has(id)).sort(),
    // A named-unavailable id must be absent from the probes and present in the contract, else it is a contradiction.
    misdeclared: namedUnavailable
      .filter((entry) => !unavailableIds.includes(entry.id) || !contractIdSet.has(entry.id))
      .map((entry) => entry.id)
      .sort(),
  }
}

/**
 * Part 2 - the expected-cell check. A regraded observation satisfies a row when it is a known
 * outcome and, for a "decided" row, it is not `inconclusive`/`not-tested`.
 */
export function satisfiesContract(row: ContractRow, observation: ObservationOutcome | undefined): boolean {
  if (observation === undefined) return false
  if (!(OBSERVATION_OUTCOMES as readonly string[]).includes(observation)) return false
  return row.expected === "decided"
    ? observation === "supported" || observation === "unsupported"
    : observation === row.expected
}

/**
 * Part 3 - the re-grade invocation. A group supplies only the LibProbeSource fields its headless
 * semantics need; the harness fills the inert remainder, so no group reinvents the whole fake.
 */
export interface HeadlessModel extends Partial<LibProbeSource> {
  readonly cols: number
  feed(text: string): void
  /** These semantic models address their active screen, rather than retained history. */
  getCell(row: number, col: number): ReturnType<LibProbeSource["getCell"]>
  getCursor(): ReturnType<LibProbeSource["getCursor"]>
}

export function libProbeSource(model: HeadlessModel): LibProbeSource {
  const getText = (): string => {
    const lines: string[] = []
    for (let row = 0; row < 24; row++) {
      let line = ""
      for (let col = 0; col < model.cols; col++) line += model.getCell(row, col).char || " "
      lines.push(line.replace(/\s+$/u, ""))
    }
    return lines.join("\n")
  }
  let draws = 0
  const source: LibProbeSource = {
    backendName: "scripted-model",
    kind: "live",
    locale: () => "en_US.UTF-8",
    // A fixture draw is deterministic and different per call, so a test can see order without live randomness.
    randomUUID: () => `00000000-0000-4000-8000-${String(++draws).padStart(12, "0")}`,
    getHyperlinkAt: () => null,
    feedCapture: (text) => {
      model.feed(text)
      return getText()
    },
    getMode: () => false,
    getText,
    getScrollback: () => ({ viewportOffset: 0, totalLines: 24, screenLines: 24 }),
    getTitle: () => "",
    reset: () => {},
    capabilities: {
      truecolor: false,
      kittyKeyboard: false,
      kittyGraphics: false,
      sixel: false,
      osc8Hyperlinks: false,
      semanticPrompts: false,
      reflow: false,
      unicode: "6.0.0",
      extensions: new Set<string>(),
    },
    ...model,
    getCursor: model.getCursor,
    getCell: (row, col) => {
      const { totalLines, screenLines } = source.getScrollback()
      return model.getCell(row - (totalLines - screenLines), col)
    },
    feed: model.feed,
    cols: model.cols,
  }
  return source
}

/**
 * Inert LibProbeSource for the catalogue-wide do-nothing check: feed ignored, no replies, every mode
 * false, encodeMouse returns null, extensions empty, and every cell is an unstyled space.
 */
export function inertLibProbeSource(): LibProbeSource {
  let draws = 0
  return {
    backendName: "inert-model",
    kind: "live",
    locale: () => "en_US.UTF-8",
    // Deterministic, and different per draw, so a test can see order and identity without live randomness.
    randomUUID: () => `00000000-0000-4000-8000-${String(++draws).padStart(12, "0")}`,
    cols: 80,
    feed: () => {},
    feedCapture: () => "",
    getHyperlinkAt: () => null,
    getCell: () => ({
      char: " ",
      bold: false,
      dim: false,
      italic: false,
      underline: false,
      underlineColor: null,
      strikethrough: false,
      inverse: false,
      hidden: false,
      blink: false,
      overline: false,
      fg: null,
      bg: null,
      wide: false,
    }),
    getCursor: () => ({ x: 0, y: 0, visible: true, style: null }),
    getMode: () => false,
    getText: () => "",
    getScrollback: () => ({ viewportOffset: 0, totalLines: 24, screenLines: 24 }),
    encodeMouse: () => null,
    getTitle: () => "",
    reset: () => {},
    capabilities: {
      truecolor: false,
      kittyKeyboard: false,
      kittyGraphics: false,
      sixel: false,
      osc8Hyperlinks: false,
      semanticPrompts: false,
      reflow: false,
      unicode: "6.0.0",
      extensions: new Set<string>(),
    },
  }
}

/** A stored query, the shape scripts/decrqss-regrade.test.ts replays. */
export interface StoredQuery {
  readonly sequence: string
  readonly match: string[] | null
  readonly reason: TerminalQueryOutcome["reason"]
  readonly raw: string
  readonly sentinel?: { readonly atMs: number; readonly graceMs: number }
}

/** Part 3 (query rows) - a TermProbeSource whose queries replay stored raw, not a terminal. */
export function replayTermProbeSource(
  bySequence: ReadonlyMap<string, StoredQuery>,
  defaults: Partial<TermProbeSource> = {},
  probe?: Pick<ProbeDefinition, "id" | "termNeedsGeometry">,
): TermProbeSource {
  const outcome = (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
    const stored = bySequence.get(sequence)
    if (stored === undefined) return { match: null, reason: "timeout", raw: "", rawBase64: "" }
    return {
      match: stored.reason === "reply" ? pattern.exec(stored.raw) : null,
      reason: stored.reason,
      raw: stored.raw,
      rawBase64: Buffer.from(stored.raw).toString("base64"),
      ...(stored.sentinel !== undefined && { sentinel: stored.sentinel }),
    }
  }
  let draws = 0
  const geometry = { rows: defaults.rows ?? 24, cols: defaults.cols ?? 80 }
  const { rows: _rows, cols: _cols, ...rest } = defaults
  const source = {
    kind: "live" as const,
    now: () => Date.now(),
    randomUUID: () => `00000000-0000-4000-8000-${String(++draws).padStart(12, "0")}`,
    write: () => {},
    queryCursorPosition: async () => null,
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
    query: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern).match,
    queryWithSentinel: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern).match,
    queryOutcome: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => outcome(sequence, pattern),
    queryMode: async () => null,
    locale: () => "en_US.UTF-8",
    ...rest,
  }
  return probe ? withGuardedTerminalGeometry(source, probe, geometry) : { ...source, ...geometry }
}

export interface RegradeResult {
  readonly id: string
  readonly before: string | undefined
  readonly after: ObservationOutcome | undefined
  readonly moved: boolean
  readonly satisfies: boolean
}

/**
 * The outcome a callback result records for a default-rule row: a marked fenced silence takes the row's
 * silence rule in the recorder (#33165), and these contract rows declare none, so it reads as its status.
 */
export function gradedOutcome(result: ProbeCallbackResult | undefined): ObservationOutcome | undefined {
  return isFencedSilence(result?.observation) ? fencedSilenceStatus() : result?.observation?.outcome
}

/** Part 3 (runner) - re-grade one row through its probe and compare to the contract. */
export async function regradeRow(
  probe: ProbeDefinition,
  row: ContractRow,
  sources: { readonly headless?: LibProbeSource; readonly term?: TermProbeSource },
): Promise<RegradeResult> {
  let result: ProbeCallbackResult | undefined
  if (probe.lib && sources.headless !== undefined) result = probe.lib(sources.headless)
  else if (probe.term && sources.term !== undefined) {
    const term = sources.term
    const clone = Object.defineProperties(
      Object.create(Object.getPrototypeOf(term) as object),
      Object.getOwnPropertyDescriptors(term),
    ) as TermProbeSource
    const guarded = withGuardedTerminalGeometry(
      clone,
      probe,
      probe.termNeedsGeometry ? { rows: term.rows, cols: term.cols } : undefined,
    )
    result = await probe.term(guarded)
  }
  const after = gradedOutcome(result)
  return {
    id: probe.id,
    before: undefined,
    after,
    moved: false,
    satisfies: satisfiesContract(row, after),
  }
}
