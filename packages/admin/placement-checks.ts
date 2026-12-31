/**
 * Placement's two refusals (#37245, @cto 39b625fe, ff0c53b4, a256c184):
 *
 * 1. A run may not turn a cell the site serves as decided into an undecided one unless the placer accepts that exact
 *    count with a reason. A supported or unsupported verdict replaced by untestable counts the same way: a lost verdict
 *    is lost whatever the run says caused it (#39206, @cto ce588e48). "Served" is the site's own projection (loadCurrentResults + compatibilitySubjects), read
 *    once over the corpus and once with the candidate as a working run, so the check follows the projection's
 *    selection rules and never re-derives them.
 * 2. Placement stages exactly the paths it wrote, then every artifact the run cites must be in the git index.
 *    Present on disk is not committed: an untracked file passes an existence check, which is how a placement shipped
 *    without 933 of its artifacts (be7b2bb73) and then 208 more (983f0c94f).
 *
 * This module sits beside corpus-placement.ts, not inside it: the projection imports corpus-placement.ts.
 */
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { basename, isAbsolute, join, relative, resolve } from "node:path"
import type { ProbeSuiteManifest } from "@terminfo/probe-defs"
import type { LoadedRun } from "@terminfo/run-parser"
import { DECIDED_STATUSES } from "../../docs/data/app-cells.ts"
import { compatibilitySubjects, loadCurrentResults } from "../../docs/data/current-results.ts"
import { cellEntryHashes, suiteEntryHashes, type RunEntryHashes } from "../../docs/data/legacy-entry-hashes.ts"
import { loadProjectionInputs, projectSelectedResults, withPlacedRun } from "../../docs/data/selected-results.ts"
import { derivedSuiteManifest } from "./versions.ts"
import {
  CONTENT_DIR,
  citedArtifacts,
  collectGarbage,
  prepareCollectedRun,
  writePreparedRun,
  type PreparedRun,
  type WrittenRun,
} from "./corpus-placement.ts"

/** How many cells or paths a refusal names before it gives the count of the rest. */
const LIST_LIMIT = 20

export interface CellChange {
  featureId: string
  was: string
  now: string
  /** The run's own reason for its result, carried on a verdict lost to untestable so the refusal can name it. */
  reason?: string
}

/** What placing a run would change in the cells the site serves for its subject. */
export interface DowngradeReport {
  /** The run's (kind, id, OS). */
  subject: string
  /** The context the projection serves for the subject without the run, and with it; null when none is served. */
  before: string | null
  after: string | null
  /**
   * Decided before and undecided (or no longer served) after, or a supported/unsupported verdict replaced by
   * untestable: refused unless accepted at this exact count.
   */
  downgrades: CellChange[]
  /** Decided before, a different decided status after: listed, never refused. */
  flips: CellChange[]
}

export interface AcceptDowngrades {
  count: number
  reason: string
}

/** The definition every refusal states, so a reader can derive the count it prints. */
export const DOWNGRADE_DEFINITION =
  `a downgrade is a cell the site's projection serves as decided (${[...DECIDED_STATUSES].join(", ")}) ` +
  "without this run and as undecided with it, or as supported or unsupported without it and untestable with it"

function served(
  results: Awaited<ReturnType<typeof loadCurrentResults>>,
  contentDir: string,
  run: LoadedRun,
): { key: string; cells: Map<string, string> } | null {
  const os = run.subject.os ?? null
  for (const entry of compatibilitySubjects(results.projection, contentDir).values()) {
    const subject = entry.selected.subject
    if (!subject || subject.kind !== run.subject.kind || subject.id !== run.subject.id) continue
    if ((subject.os ?? null) !== os) continue
    const cells = new Map<string, string>()
    for (const [featureId, cell] of Object.entries(entry.selected.cells)) {
      cells.set(featureId, cell.featureResult?.status ?? cell.result.status)
    }
    return { key: entry.contextKey, cells }
  }
  return null
}

/** Compares runs with what the site serves today, and with each other: see downgradeCheck. */
export interface DowngradeCheck {
  /** The served cells of the run's subject, before and after placing it, compared cell by cell. */
  report(run: LoadedRun): DowngradeReport
  /** Every later report counts this run as placed. Nothing is written. */
  accept(prepared: PreparedRun): void
}

/**
 * Read the corpus once, for however many runs are placed together. Reading it and checking its artifacts took 164 of
 * the 167 s one placement cost (2026-12-30, 460 runs); the projection takes about a second and is a pure function of
 * what was read. An accepted run enters those inputs where a new read would find it, so each run is compared exactly as
 * if the runs before it had been placed one by one.
 */
export async function downgradeCheck(contentDir: string = CONTENT_DIR): Promise<DowngradeCheck> {
  // Never loadCurrentResults' per-process cache: a process that places again (terminfo-remeasure's supplements after
  // its default, #37256) must see the corpus as the previous placement left it.
  const currentManifest = await derivedSuiteManifest()
  const { probeHash, catalogEntrySha256 } = currentManifest
  let inputs = loadProjectionInputs(contentDir, probeHash, { currentManifest })
  const declared = suiteEntryHashes(contentDir)
  // #48382: a suite's first runs are checked before its suite file is written, so their own hashes come along.
  const own = (run: LoadedRun): [string, RunEntryHashes][] =>
    catalogEntrySha256 && run.suiteId === probeHash ? [[run.runId, { suiteId: run.suiteId, catalogEntrySha256 }]] : []
  const accepted = new Map<string, RunEntryHashes>()
  const project = (run: LoadedRun, workingRuns: LoadedRun[]) => {
    const entryHashes = cellEntryHashes(declared, new Map([...accepted, ...workingRuns.flatMap(own)]))
    return served({ projection: projectSelectedResults({ ...inputs, entryHashes }, { workingRuns }) }, contentDir, run)
  }
  return {
    report(run) {
      const before = project(run, [])
      collectGarbage()
      const after = project(run, [run])
      const reasons = new Map((run.results ?? []).map((row) => [row.featureId, row.reason]))
      return {
        subject: `${run.subject.kind}:${run.subject.id}@${run.subject.os ?? "unknown"}`,
        before: before?.key ?? null,
        after: after?.key ?? null,
        ...compareServedCells(before?.cells, after?.cells, (featureId) => reasons.get(featureId)),
      }
    },
    accept({ loaded, destination, artifacts }) {
      const bytes = new Map(artifacts.map((artifact) => [basename(artifact.destination), artifact.bytes]))
      const texts = citedArtifacts(loaded).flatMap(({ kind, ref, name }): [string, Uint8Array][] =>
        kind === "text-snapshot" ? [[ref, bytes.get(name)!]] : [],
      )
      inputs = withPlacedRun(inputs, { ...loaded, path: destination }, currentManifest, new Map(texts))
      for (const [runId, hashes] of own(loaded)) accepted.set(runId, hashes)
    },
  }
}

/**
 * Compare the served cells cell by cell. Decided before and undecided (or unserved) after is a downgrade, and so is a
 * supported or unsupported verdict that became untestable: that loses the verdict whatever the run's reason text
 * says (@cto ce588e48), so it carries the run's own reason for the refusal to name. Any other change between two
 * decided statuses is a flip, listed and never refused.
 */
export function compareServedCells(
  before: ReadonlyMap<string, string> | undefined,
  after: ReadonlyMap<string, string> | undefined,
  reasonFor: (featureId: string) => string | undefined,
): Pick<DowngradeReport, "downgrades" | "flips"> {
  const downgrades: CellChange[] = []
  const flips: CellChange[] = []
  for (const [featureId, was] of before ?? []) {
    if (!DECIDED_STATUSES.has(was)) continue
    const now = after?.get(featureId) ?? "missing"
    if (!DECIDED_STATUSES.has(now)) {
      downgrades.push({ featureId, was, now })
    } else if (now === "untestable" && was !== "untestable") {
      const reason = reasonFor(featureId)
      downgrades.push({ featureId, was, now, ...(reason !== undefined && reason !== "" ? { reason } : {}) })
    } else if (now !== was) {
      flips.push({ featureId, was, now })
    }
  }
  return { downgrades, flips }
}

function changeLine({ featureId, was, now, reason }: CellChange): string {
  return `${featureId} ${was} -> ${now}` + (reason === undefined ? "" : ` (${reason})`)
}

function listed(cells: readonly CellChange[]): string {
  const shown = cells.slice(0, LIST_LIMIT).map(changeLine)
  const rest = cells.length - shown.length
  return shown.join("; ") + (rest > 0 ? `; and ${rest} more` : "")
}

/** The admin CLI as a checkout runs it; `bun terminfo` is the npm CLI and has no place verb. */
const ADMIN = "bun packages/admin/src/index.ts"

/**
 * The routes the rulings allow past a downgrade refusal, one line each with its exact command (#40888). Text only:
 * the guard refuses the same runs either way. The author of #40818 stopped at a refusal that named no route.
 */
export function downgradeRoutes(source: string, count: number): string[] {
  return [
    "Allowed routes (pick the one that matches this run):",
    "- An observation that contradicts a published verdict, with a visible control: retire it through the override, " +
      `with the cause and control in the reason: ${ADMIN} place ${source} --accept-downgrades ${count} --reason "<why>" ` +
      "(@cto 6615611e, #40702)",
    "- Otherwise: rerun the whole suite on the new context and place that run whole: " +
      `${ADMIN} probe <app|mux> <terminal> --output <dir>, then ${ADMIN} place <dir>/<run>.json`,
  ]
}

/** Refuse unless the downgrades are none, or accepted at exactly their count and with a reason. */
export function checkDowngrades(source: string, report: DowngradeReport, accept?: AcceptDowngrades): void {
  const count = report.downgrades.length
  const named = count === 0 ? "" : `: ${listed(report.downgrades)}`
  if (accept === undefined) {
    if (count === 0) return
    throw new Error(
      `${source}: placing it would turn ${count} decided cell(s) of ${report.subject} undecided (${DOWNGRADE_DEFINITION})${named}.\n` +
        downgradeRoutes(source, count).join("\n"),
    )
  }
  if (accept.reason.trim() === "") {
    throw new Error(`${source}: --accept-downgrades ${accept.count} needs --reason "<why>"`)
  }
  if (accept.count !== count) {
    throw new Error(
      `${source}: --accept-downgrades ${accept.count} does not match the ${count} downgrade(s) this run makes ` +
        `(${DOWNGRADE_DEFINITION})${named}`,
    )
  }
}

export interface CheckedPlacement {
  prepared: PreparedRun
  written: WrittenRun
  report: DowngradeReport
  accepted: AcceptDowngrades | null
}

export interface PlacementOptions {
  /** By run source, as given: how many of its downgrades are accepted, and why. */
  accept?: ReadonlyMap<string, AcceptDowngrades>
  /** Place the other runs when one is refused. Without it one refusal writes nothing at all. */
  skipRefused?: boolean
}

export interface PlacementBatch {
  placements: CheckedPlacement[]
  refused: { source: string; error: Error }[]
}

/** A refusal with its run in front, once: most checks name the run themselves. */
export function refusalLine({ source, error }: PlacementBatch["refused"][number]): string {
  return error.message.startsWith(source) ? error.message : `${source}: ${error.message}`
}

function refuseAll(sources: readonly string[], refused: PlacementBatch["refused"]): never {
  const [first] = refused
  if (sources.length === 1 && first) throw first.error
  throw new Error(
    `${refused.length} of ${sources.length} runs refused; nothing was written.\n\n${refused.map(refusalLine).join("\n\n")}\n\n` +
      "To place the others: --skip-refused. To accept downgrades here: --accept-downgrades <run>=<count> for each run.",
    { cause: first?.error },
  )
}

/**
 * Every factual check of every run, then the downgrade check of each, then the writes. A refusal writes nothing, unless
 * `skipRefused` leaves the refused runs out by name.
 */
export async function placeCheckedRuns(
  sources: readonly string[],
  trustedSuite: ProbeSuiteManifest,
  contentDir: string = CONTENT_DIR,
  { accept, skipRefused = false }: PlacementOptions = {},
): Promise<PlacementBatch> {
  const refused: PlacementBatch["refused"] = []
  const orRefuse = async <T>(source: string, step: () => T | Promise<T>): Promise<T | undefined> => {
    try {
      return await step()
    } catch (error) {
      refused.push({ source, error: error instanceof Error ? error : new Error(String(error)) })
      return undefined
    }
  }
  const prepared: PreparedRun[] = []
  for (const source of sources) {
    const run = await orRefuse(source, async () => {
      const one = await prepareCollectedRun(source, trustedSuite, contentDir)
      // The second would refuse to overwrite the first, after the first is written.
      if (prepared.some(({ destination }) => destination === one.destination)) {
        throw new Error(`run ${one.loaded.runId} is given twice`)
      }
      return one
    })
    if (run) prepared.push(run)
  }
  // Before the corpus is read: that takes minutes.
  if (refused.length > 0 && (!skipRefused || prepared.length === 0)) refuseAll(sources, refused)
  const check = await downgradeCheck(contentDir)
  const ready: Omit<CheckedPlacement, "written">[] = []
  for (const run of prepared) {
    const accepted = accept?.get(run.source)
    const report = await orRefuse(run.source, () => {
      const found = check.report(run.loaded)
      checkDowngrades(run.source, found, accepted)
      return found
    })
    if (!report) continue
    ready.push({ prepared: run, report, accepted: accepted ?? null })
    if (run !== prepared.at(-1)) check.accept(run)
  }
  if (refused.length > 0 && (!skipRefused || ready.length === 0)) refuseAll(sources, refused)
  return { placements: ready.map((one) => ({ ...one, written: writePreparedRun(one.prepared) })), refused }
}

/** The one-run case, which the collectors use. */
export async function placeCheckedRun(
  source: string,
  trustedSuite: ProbeSuiteManifest,
  contentDir: string = CONTENT_DIR,
  accept?: AcceptDowngrades,
): Promise<CheckedPlacement> {
  const options = accept && { accept: new Map([[source, accept]]) }
  return (await placeCheckedRuns([source], trustedSuite, contentDir, options)).placements[0]!
}

function git(repoRoot: string, args: readonly string[], env?: NodeJS.ProcessEnv, input?: string) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(input !== undefined && { input }),
    ...(env && { env: { ...process.env, ...env } }),
  })
  if (result.error) throw new Error(`git ${args[0]} in ${repoRoot} failed to start`, { cause: result.error })
  if (result.status !== 0) {
    const outcome = result.signal === null ? `exited ${result.status}` : `was killed by ${result.signal}`
    throw new Error(`git ${args[0]} in ${repoRoot} ${outcome}: ${result.stderr.trim()}`)
  }
  return result.stdout
}

/** A corpus write belongs on an authoring branch: never on the default one, never on a detached HEAD. */
export function assertAuthoringBranch(repoRoot: string): void {
  const branch = git(repoRoot, ["branch", "--show-current"]).trim()
  if (branch === "") throw new Error(`Cannot write corpus: HEAD is detached in ${repoRoot}; use an authoring branch`)
  const origin = git(repoRoot, ["for-each-ref", "--format=%(symref:short)", "refs/remotes/origin/HEAD"]).trim()
  if (branch === "main" || `origin/${branch}` === origin) {
    throw new Error(`Cannot write corpus: HEAD is the default branch (${branch}); use an authoring branch`)
  }
}

function repoRelative(repoRoot: string, path: string): string {
  const rel = relative(repoRoot, resolve(path))
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Placement wrote ${path}, outside the repository at ${repoRoot}`)
  }
  return rel
}

/**
 * The cited artifacts of `run` that the index `repoRoot` reads (or the one `indexFile` names) does not hold, as
 * repository paths. An index, never the filesystem: a file on disk but untracked is exactly what this exists to catch.
 */
export function citedArtifactsMissingFromIndex(
  repoRoot: string,
  contentDir: string,
  run: Pick<LoadedRun, "screenshotRefs" | "textSnapshotRefs">,
  indexFile?: string,
): { cited: number; missing: string[] } {
  const paths = [
    ...new Set(citedArtifacts(run).map(({ name }) => repoRelative(repoRoot, join(contentDir, "artifacts", name)))),
  ]
  if (paths.length === 0) return { cited: 0, missing: [] }
  const env = indexFile === undefined ? undefined : { GIT_INDEX_FILE: resolve(indexFile) }
  // One read of every tracked path under artifacts/, then a set difference: one process, whatever the count.
  const artifactsDir = repoRelative(repoRoot, join(contentDir, "artifacts"))
  const tracked = new Set(git(repoRoot, ["ls-files", "-z", "--cached", "--", artifactsDir], env).split("\0"))
  return { cited: paths.length, missing: paths.filter((path) => !tracked.has(path)) }
}

/** Refuse, naming the first paths and the count, when any cited artifact is not in the index. */
export function checkCitedInIndex(
  repoRoot: string,
  contentDir: string,
  run: Pick<LoadedRun, "screenshotRefs" | "textSnapshotRefs">,
  staged: readonly string[] = [],
  indexFile?: string,
): void {
  const { cited, missing } = citedArtifactsMissingFromIndex(repoRoot, contentDir, run, indexFile)
  if (missing.length === 0) return
  const shown = missing.slice(0, LIST_LIMIT).join(", ")
  const rest = missing.length > LIST_LIMIT ? ` and ${missing.length - LIST_LIMIT} more` : ""
  const unstage =
    staged.length === 0
      ? ""
      : ` This placement wrote and staged ${staged.length} path(s); to unstage them (the files stay): ` +
        `git -C ${repoRoot} reset -q -- ${staged.join(" ")}`
  throw new Error(
    `${missing.length} of the ${cited} artifact(s) this run cites are not in the git index: ${shown}${rest}.${unstage}`,
  )
}

/** The changed cells of one placement, then the record of its accepted downgrades. */
function placementDetails({ report, accepted }: Pick<CheckedPlacement, "report" | "accepted">): string[] {
  const lines: string[] = []
  if (report.downgrades.length > 0) {
    lines.push("", "Downgraded cells:", ...report.downgrades.map((c) => `- ${changeLine(c).replace(" ", ": ")}`))
  }
  if (report.flips.length > 0) {
    lines.push("", "Changed decided values (listed, not refused):")
    lines.push(...report.flips.map((c) => `- ${c.featureId}: ${c.was} -> ${c.now}`))
  }
  if (accepted !== null && report.downgrades.length > 0) {
    lines.push(
      "",
      `Accepted-Downgrades: ${accepted.count}`,
      `Downgrade-Reason: ${accepted.reason.replace(/\s+/g, " ").trim()}`,
    )
  }
  return lines
}

/** The commit message placement writes; the record of an accepted downgrade lives in git, not beside the run. */
export function placementCommitMessage(
  ...placements: readonly Pick<CheckedPlacement, "prepared" | "report" | "accepted">[]
): string {
  const named = placements.map((placement) => {
    const { subject, runId } = placement.prepared.loaded
    return { ...placement, name: `${subject.id} ${subject.version} ${subject.os ?? "unknown"} run ${runId}` }
  })
  const counts = (of: readonly Pick<CheckedPlacement, "report">[]) => {
    const total = (key: "downgrades" | "flips") => of.reduce((sum, { report }) => sum + report[key].length, 0)
    return `${total("downgrades")} downgrade(s), ${total("flips")} changed decided value(s)`
  }
  const [only, ...others] = named
  const single = only !== undefined && others.length === 0
  const lines = [
    `data(terminfo): place ${single ? only.name : `${named.length} runs`}`,
    "",
    `Placed by terminfo place. ${counts(named)}; ${DOWNGRADE_DEFINITION}.`,
  ]
  for (const one of named) {
    if (!single) lines.push("", `${one.name}: ${counts([one])}`)
    lines.push(...placementDetails(one))
  }
  return lines.join("\n") + "\n"
}

/**
 * Stage exactly what the placement wrote (explicit paths, never -A or a directory), refuse when any cited artifact is
 * still outside the index, then write the commit message and return the one command that commits it. That command
 * takes no pathspec: a pathspec commit would leave the staged artifacts out, which is the trap this closes.
 */
export function stagePlacement(
  repoRoot: string,
  ...placements: readonly CheckedPlacement[]
): { messageFile: string; command: string; staged: number } {
  const written = placements.flatMap((placement) => placement.written.paths)
  const staged = [...new Set(written)].map((path) => repoRelative(repoRoot, path))
  // Over stdin: the artifacts of many runs don't fit one command line.
  // --sparse: a checkout that leaves stored evidence out (#47859) refuses to add into those folders without it.
  git(
    repoRoot,
    ["--literal-pathspecs", "add", "--sparse", "--pathspec-from-file=-", "--pathspec-file-nul"],
    undefined,
    staged.join("\0"),
  )
  for (const { prepared } of placements) checkCitedInIndex(repoRoot, prepared.contentDir, prepared.loaded, staged)
  const messageFile = resolve(repoRoot, git(repoRoot, ["rev-parse", "--git-path", "terminfo-place-message"]).trim())
  writeFileSync(messageFile, placementCommitMessage(...placements))
  return { messageFile, command: `git -C ${repoRoot} commit -F ${messageFile}`, staged: staged.length }
}
