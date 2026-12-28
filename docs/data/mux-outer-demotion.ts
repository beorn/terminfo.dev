/**
 * The one multiplexer-input demotion (#33665, @cto 042da091). Moved here from tools/terminfo-remeasure.ts so the
 * instrument's cells.json and the site's current-results read (composeContextSummaries) run the same rule; the
 * instrument supplies its outer reading from Kitty's bare App run. The site uses each input feature's newest
 * decided placed outer reading for the same OS and version. The site marks a demoted cell with `outerAbsent`
 * and keeps the original measured result beside it.
 */
import type { LoadedRun } from "@terminfo/run-parser"
import type { SelectedContextCell } from "./selected-results.ts"

type OuterRun = Pick<LoadedRun, "subject" | "measuredAt" | "runId" | "path" | "results"> & {
  selection?: { ids: readonly string[] } | undefined
}

/** The outer terminal reading one demotion leans on, or the file that was asked for when there is none. */
export type OuterTerminalLookup = Readonly<{
  /** What this lookup asked for: a cells path or last.json (instrument), or the placed runs searched (site). */
  queried: string
  reading?: Readonly<{
    terminalId: string
    runId: string
    /** The file the reading came from: an instrument cells.json, or a placed run document. */
    cellsPath: string
    states: Readonly<Record<string, string>>
    /** The version that run measured, or null with `versionSource` naming what was queried instead. */
    version: string | null
    versionSource: string
  }>
}>

/**
 * The rows outside the input family whose answer a multiplexer takes from the terminal around it, named one by one
 * (#44175 row 20, @cto 856131ce: three names are fine; a fourth such feature becomes a property of the test, "depends
 * on the outer terminal", instead of a longer list).
 */
const OUTER_DEPENDENT_ROWS: ReadonlySet<string> = new Set([
  "extensions.sixel",
  "extensions.sixel-da1",
  "extensions.sixel-geometry-report",
])

/**
 * What a multiplexer's green row owes its reader when the terminal around it has a say. It draws no image itself, so a
 * Sixel or a Kitty image shows only where that terminal has it too. The Kitty keyboard protocol is Zellij's own case
 * (options.rs, support_kitty_keyboard_protocol: "must also be supported by the host terminal"); herdr and tmux decide
 * their keys themselves. This only words a row, it demotes none, so OUTER_DEPENDENT_ROWS doesn't grow. No terminal is
 * named (#37631).
 */
export function outerDependentNote(
  kind: string | undefined,
  featureId: string,
  status: string | undefined,
  id?: string | null,
): string | undefined {
  if (kind !== "mux" || status !== "supported") return undefined
  if (/^extensions\.kitty-graphics(\.|$)/.test(featureId)) return "only in a terminal that shows Kitty graphics itself"
  if (id === "zellij" && (featureId === "input.csi-u" || /^extensions\.kitty-keyboard(\.|$)/.test(featureId)))
    return "only in a terminal that has the Kitty keyboard protocol itself"
  if (!OUTER_DEPENDENT_ROWS.has(featureId)) return undefined
  // tmux 3.8a, input.c:1586: built with Sixel, it lists 4 in every terminal, so its ID doesn't promise pictures.
  return id === "tmux" && featureId === "extensions.sixel-da1"
    ? "also in a terminal without Sixel"
    : "only in a terminal that shows Sixel images itself"
}

/**
 * @cto 1323b615 and e8a77a1d (replacing fa07833c, #33304): a multiplexer re-encodes the input encodings it passes
 * through, so a negative there cannot be attributed to it while its outer terminal shows the same absence. Where the
 * outer terminal's own bare run reads Unsupported on the same row, the input cell records To do naming that terminal,
 * its version and its run: measured only inside it, which itself reads no for this feature. The measured "no" stays
 * beside it. A row the outer terminal supports keeps the multiplexer's own reading.
 *
 * The three Sixel rows (OUTER_DEPENDENT_ROWS) are demoted the same way, for the same reason: a multiplexer passes the
 * picture on for the outer terminal to draw and fits its own answers to that terminal (Zellij's DA1 is 62;52 inside
 * Kitty and 62;4;52 inside WezTerm), so inside a terminal without Sixel its "no" is that terminal's. The same version
 * measured inside a terminal that has Sixel then decides the row through the join (app-cells.ts joinContextCells).
 *
 * Any other row is never demoted: tmux really does not implement DECDC, and that absence is the mux's own (#33300
 * a8326778).
 */
export function demoteMuxInputRows(input: {
  context: string
  states: Readonly<Record<string, string>>
  reasons: Readonly<Record<string, string>>
  subject: { kind: string; outerTerminal?: string | null }
  /** The outer terminal version the mux run itself recorded (outerApp.subject.version). */
  outerVersion?: string | null
  results: readonly { featureId: string; status: string; assertionType?: string }[]
  /** The outer reading, or a reader called once a demotion can apply. */
  outer: OuterTerminalLookup | (() => OuterTerminalLookup)
}): { states: Record<string, string>; reasons: Record<string, string>; demoted: string[]; refusals: string[] } {
  const states = { ...input.states }
  const reasons = { ...input.reasons }
  const refusals: string[] = []
  const unchanged = { states, reasons, demoted: [], refusals }
  if (input.subject.kind !== "mux") return unchanged
  const rows = input.results.filter(
    (result) =>
      result.status === "unsupported" &&
      (result.assertionType === "input_bytes" || OUTER_DEPENDENT_ROWS.has(result.featureId)) &&
      input.states[result.featureId] === "unsupported",
  )
  if (rows.length === 0) return unchanged
  const keeps = rows.length === 1 ? "1 Unsupported row keeps" : `${rows.length} Unsupported rows keep`
  const outerTerminal = input.subject.outerTerminal
  if (outerTerminal === null || outerTerminal === undefined || outerTerminal === "") {
    refusals.push(`${input.context}: the mux names no outer terminal; ${keeps} this run's reading`)
    return unchanged
  }
  const outer = typeof input.outer === "function" ? input.outer() : input.outer
  const { reading } = outer
  if (reading === undefined) {
    refusals.push(
      `${input.context}: no decided bare reading of outer terminal ${outerTerminal} in ${outer.queried}; ${keeps} this run's reading`,
    )
    return unchanged
  }
  if (reading.terminalId !== outerTerminal) {
    refusals.push(
      `${input.context}: outer baseline ${reading.cellsPath} names ${reading.terminalId}, not ${outerTerminal}; ${keeps} this run's reading`,
    )
    return unchanged
  }
  if (reading.version === null) {
    refusals.push(
      `${input.context}: outer terminal ${reading.terminalId} run ${reading.runId} records no readable version (queried ${reading.versionSource}); ${keeps} this run's reading`,
    )
    return unchanged
  }
  const outerVersion = input.outerVersion
  if (outerVersion === null || outerVersion === undefined || outerVersion === "") {
    refusals.push(`${input.context}: the mux run records no outer terminal version; ${keeps} this run's reading`)
    return unchanged
  }
  if (outerVersion !== reading.version) {
    refusals.push(
      `${input.context}: outer terminal ${reading.terminalId} run ${reading.runId} is ${reading.version}, the mux run recorded ${outerVersion}; ${keeps} this run's reading`,
    )
    return unchanged
  }
  // 33341 (@cto 8ce68510) and e8a77a1d: the outer terminal is our choice of host and it lacks the feature, so the row
  // is a test we have not run, not one we cannot run. The reason names that terminal, its version and the run it read.
  const sentence = `measured only inside ${reading.terminalId} ${reading.version} (run ${reading.runId}), which itself reads Unsupported on this feature`
  const demoted = rows
    .filter((result) => reading.states[result.featureId] === "unsupported")
    .map((result) => result.featureId)
  for (const featureId of demoted) {
    states[featureId] = "probe-todo"
    const existing = reasons[featureId]
    const own = existing === undefined || existing === "" ? "" : `${existing}; `
    reasons[featureId] = `To do (no setup): ${own}${sentence}`
  }
  return { states, reasons, demoted, refusals }
}

/**
 * The cell's marker (#33665 condition 9): a demoted cell is countable apart from other To do cells. `measured` is
 * the status the run recorded; `reason` combines the run's own reason with the outer terminal reading.
 */
export interface OuterAbsentMarker {
  readonly terminalId: string
  readonly version: string
  readonly runId: string
  readonly measured: string
  readonly reason: string
}

/**
 * Reader-safe public explanation for a mux input cell demoted because its outer terminal also read Unsupported
 * (#39484): names the outer terminal and version without leaking raw private assertion JSON or 32-char run hashes.
 */
export function publicOuterAbsentReason(marker: Pick<OuterAbsentMarker, "terminalId" | "version">): string {
  return `Measured only inside ${marker.terminalId} ${marker.version}, which itself reads Unsupported on this feature, so the multiplexer’s own handling could not be isolated.`
}

/**
 * The newest placed bare run that selected and decided this input feature on the same OS and version.
 * Older decided evidence survives unselected and inconclusive attempts. If no run has the measured
 * version, name the available version in the refusal without using its evidence.
 */
export function placedOuterTerminalRun(
  runs: readonly OuterRun[],
  terminalId: string,
  os: string | null | undefined,
  version: string | null | undefined,
  featureId: string,
): OuterTerminalLookup {
  const bare = runs
    .filter((run) => run.subject.kind === "term" && run.subject.id === terminalId && run.subject.os === os)
    .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt) || b.runId.localeCompare(a.runId))
  const queried = `placed ${terminalId}/${os ?? "unknown"} runs (${bare.length}) for ${featureId}`
  const matching = bare.filter((run) => run.subject.version === version)
  for (const run of matching) {
    if (run.selection && !run.selection.ids.includes(featureId)) continue
    const result = run.results?.find((row) => row.featureId === featureId)
    if (
      !result ||
      result.attempt.scope === "none" ||
      (result.status !== "supported" && result.status !== "unsupported")
    ) {
      continue
    }
    return {
      queried,
      reading: {
        terminalId,
        runId: run.runId,
        cellsPath: run.path,
        states: { [featureId]: result.status },
        version: run.subject.version || null,
        versionSource: run.path,
      },
    }
  }
  const otherVersion = matching.length === 0 ? bare[0] : undefined
  if (otherVersion === undefined) return { queried }
  return {
    queried,
    reading: {
      terminalId,
      runId: otherVersion.runId,
      cellsPath: otherVersion.path,
      states: {},
      version: otherVersion.subject.version || null,
      versionSource: otherVersion.path,
    },
  }
}

/**
 * Apply the demotion to each composed mux input cell. Keep its original measurement and cite the
 * particular placed outer run that establishes this feature's absence.
 */
export function applyOuterAbsent(
  contextKey: string,
  cells: Record<string, SelectedContextCell>,
  placedRuns: readonly OuterRun[],
): string[] {
  const refusals: string[] = []
  for (const [featureId, cell] of Object.entries(cells)) {
    const { run, result, featureResult } = cell
    if (run.subject.kind !== "mux" || !featureResult) continue
    let lookup: OuterTerminalLookup | undefined
    const demotion = demoteMuxInputRows({
      context: `${contextKey} run ${run.runId}`,
      states: { [featureId]: featureResult.status },
      reasons: result.reason ? { [featureId]: result.reason } : {},
      subject: run.subject,
      outerVersion: run.outerApp?.subject.version,
      results: [result],
      outer: () =>
        (lookup = placedOuterTerminalRun(
          placedRuns,
          run.subject.outerTerminal ?? "",
          run.subject.os,
          run.outerApp?.subject.version,
          featureId,
        )),
    })
    refusals.push(...demotion.refusals)
    if (demotion.demoted.length === 0) continue
    const reading = lookup?.reading
    if (!reading?.version) {
      throw new Error(`${contextKey}: ${featureId} demoted without a versioned outer reading`)
    }
    cells[featureId] = {
      ...cell,
      featureResult: { ...featureResult, status: "probe-todo", strength: null },
      outerAbsent: {
        terminalId: reading.terminalId,
        version: reading.version,
        runId: reading.runId,
        measured: result.status,
        reason: demotion.reasons[featureId] ?? "",
      },
    }
  }
  return refusals
}
