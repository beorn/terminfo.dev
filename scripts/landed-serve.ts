#!/usr/bin/env bun
/**
 * The terminfo.dev preview's landed serve: build the site when the served output is not the landing's own
 * revision, then serve that output read-only over the tailnet.
 *
 * This is the `terminfo-site` resident's command (28268 AC4). It used to be an inline `bun -e` server declared in
 * `hh.hab.tsx` over a dist built by hand inside a seat worktree, so the served corpus went stale on every
 * `vendor/terminfo.dev` advance until somebody ran `bun run build` in that worktree. Here the serve and the build
 * that feeds it are one program in the repository the corpus comes from.
 *
 * Build-if-needed: the build is skipped only when the output's own `/build.json` names the revision this checkout
 * is at. Any other state — absent, stale, unreadable — rebuilds into `<out>/staging` and swaps that in only on
 * success (`buildLanding`, #38423). A build that fails leaves the served dist untouched: the program keeps serving
 * the previous build, says on stderr which older landing is being shown, and records the failure on the rebuild
 * marker, because a 502 from a build that merely ran out of memory is worse than a preview that names its own
 * staleness — the health probe reads that failure as stale at once, so the staleness is never silent.
 *
 * Serve first (#30205, @cto 070ef158): when a previous build exists and the state root is set, the program serves it
 * AT ONCE and rebuilds the landing's code beside it through the one rebuilder the hourly runs already use
 * (`createSiteRebuilder`), so a landing restart is down for seconds instead of the whole build (measured p50 700 s,
 * p95 909 s on 2026-11-25), and nothing that restarts it waits for the build. The marker then names the build being
 * served (`serving`), which the health probe answers as healthy-with-a-rebuild-in-flight rather than `starting`. Only
 * a first start with no previous build at all (or a bare checkout with no state root) still builds before serving, and
 * it exits non-zero when that build fails, where serving nothing is the honest answer.
 *
 * `TERMINFO_SITE_OUT_DIR` roots every build write (see `./site-out.ts`), so this can run from a read-only landing.
 * While a rebuild runs it writes `rebuild.json` into that root, naming the revision being built TO; the health probe
 * reads it to answer `starting` (28268 AC4), so a mid-rebuild preview waits for readiness instead of reading stale.
 *
 * Hourly runs (@cto scope GO 2026-11-02): with `TERMINFO_SITE_WORKING_RUNS_DIR` set, the same rebuild check also
 * compares the newest COMPLETE hourly re-measure run (`docs/data/working-runs.ts`) with the run the served stamp
 * names, and a new one triggers ONE rebuild. That rebuild is not a code change: the served corpus stays the code's own,
 * so it builds into `<out>/staging` while the previous build keeps serving, and swaps in only on success. A failed run
 * rebuild keeps serving the previous build, says so on stderr, leaves the rebuild marker behind (as a failed code
 * rebuild does), and is not retried for the same run. The check runs at start and on changes under the runs directory
 * (an inotify watch inside this process; no new timer, service or gate).
 *
 * Only output this program produced is ever deleted. `<out>/staging` is reused when its own marker names a staging
 * tree this program created, and `<out>/dist.previous` when the retired dist's own `build.json` proves a terminfo
 * build wrote it; anything else — a tree that merely has the name — is renamed aside and reported on stderr, because
 * a pre-existing staging or retired tree of unproven origin is retained evidence, not scratch (@cto 2026-11-22,
 * #34952).
 */
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process"
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { recordSiteRebuildFailure, siteDistDir, siteOutRoot, writeSiteRebuildMarker } from "./site-out.ts"
import { peakCeilingBytes } from "./build-peak-guard.ts"
import { newestCompleteRun, runResultsKey, siteWorkingRunsDir } from "../docs/data/working-runs.ts"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const distDir = siteDistDir(repoRoot)
const hostname = process.env["TERMINFO_SITE_HOST"] ?? "100.87.90.48"
const port = Number(process.env["TERMINFO_SITE_PORT"] ?? "4173")

/**
 * hh#39590: a release has no gitdir of its own — the build step fills the copy while its landing's gitdir still
 * exists, records the code commit, then drops the gitfile — so git is the first answer and the record the second.
 * Neither present is a throw, never a guess: this process would otherwise serve a build it cannot name.
 */
/** The revision this checkout is at — for a landing, the gitlink of vendor/terminfo.dev. */
/**
 * hh#39590: a release sits under /hh, which is itself a git worktree, so `git -C <tree>` in a tree with no `.git`
 * of its own answers for the ANCESTOR repo: `ls-files -- content` there names nothing and `rev-parse HEAD` names the
 * root repo's commit. A tree with no `.git` therefore has no git answer about itself, and the fill and the revision
 * must read the record instead of trusting the ancestor (found in a release-shaped dry run under /hh, 2026-11-30).
 */
export function hasOwnGitdir(root: string): boolean {
  return existsSync(join(root, ".git"))
}

export function landingRevision(
  root: string = repoRoot,
  readGit: (dir: string) => string = (dir) =>
    execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
): string {
  try {
    if (!hasOwnGitdir(root)) {
      throw new Error(`${root} has no .git of its own, so git would answer for an ancestor repository`)
    }
    return readGit(root)
  } catch (error) {
    const record = readReleaseContentRecord(root)
    if (record !== null) return record.code
    throw error
  }
}

/** What a dist's own `/build.json` says it was built from: its code revision and the hourly run it shows. */
export interface ServedStamp {
  sourceCommit: string | null
  workingRunId: string | null
  /** The served run's results key (`runResultsKey`), or null when the stamp carries none. */
  workingResultsKey?: string | null
}

/** The stamp of the output in `dir`, with nulls when there is no readable stamp. */
export function readServedStamp(dir: string): ServedStamp {
  const stamp = join(dir, "build.json")
  if (!existsSync(stamp)) return { sourceCommit: null, workingRunId: null }
  try {
    const parsed: unknown = JSON.parse(readFileSync(stamp, "utf8"))
    if (parsed === null || typeof parsed !== "object") return { sourceCommit: null, workingRunId: null }
    const source = (parsed as { sourceCommit?: unknown }).sourceCommit
    const working = (parsed as { workingRun?: { id?: unknown; resultsKey?: unknown } }).workingRun
    return {
      sourceCommit: typeof source === "string" ? source : null,
      workingRunId: typeof working?.id === "string" ? working.id : null,
      workingResultsKey: typeof working?.resultsKey === "string" ? working.resultsKey : null,
    }
  } catch (error) {
    // An unreadable or malformed stamp is not the same as an absent one: absent means "no build yet", but a stamp
    // that exists and cannot be parsed is a surprise worth a line, so the rebuild it triggers is attributable rather
    // than silent (NO SILENT ERRORS). The caller rebuilds either way, and the build verifies its own stamp after.
    console.warn(
      `terminfo-site: unreadable build stamp at ${stamp} (${
        error instanceof Error ? error.message : String(error)
      }); rebuilding`,
    )
    return { sourceCommit: null, workingRunId: null }
  }
}

/** The revision the served output was built from, or null when there is no readable stamp. */
function servedRevision(): string | null {
  return readServedStamp(distDir).sourceCommit
}

/**
 * The one rebuild check: `code` when the served output is not this landing's revision (a staged rebuild that keeps the
 * previous dist if it fails, #38423); `run` when the code matches and a newer complete hourly run exists whose results
 * differ from the ones the output shows; else null. Results are compared by key (`runResultsKey`): a newer run with
 * the same verdicts is not worth a build (#38962, @cpo/term 2e3f479b). An output with no key, from before keys or with
 * no run, rebuilds as before, and so does a caller that names no key.
 */
export function rebuildReason(
  target: string,
  stamp: ServedStamp,
  newestRunId: string | null,
  newestResultsKey: string | null = null,
): "code" | "run" | null {
  if (stamp.sourceCommit !== target) return "code"
  if (newestRunId === null || stamp.workingRunId === newestRunId) return null
  if (newestResultsKey !== null && stamp.workingResultsKey === newestResultsKey) return null
  return "run"
}

type RunBuild = (env: NodeJS.ProcessEnv) => Promise<number | null>

/**
 * Hosted builds carry the existing task declaration so the host judges their own memory ceiling. The host's ceiling is
 * the build's one declared ceiling, `TERMINFO_SITE_PEAK_CEILING_BYTES` (default 16 GiB, so 16384 MiB), never a second
 * number: a build that outgrows it is raised in one place, the service's env (33965).
 */
export function siteBuildArgs(env: NodeJS.ProcessEnv): string[] {
  const landingRoot = env["TERMINFO_SITE_LANDING_ROOT"]
  return landingRoot === undefined
    ? ["run", "build"]
    : [
        join(landingRoot, "tools", "gate-task-guard.ts"),
        "--task",
        "terminfo-site-build",
        "--max-rss-mib",
        String(Math.ceil(peakCeilingBytes(env) / 1024 ** 2)),
        "--",
        "bun",
        "run",
        "build",
      ]
}

/**
 * The marker this program writes into a staging root before a build writes there. It is what makes the tree
 * provably this program's scratch on a later run: the path alone proves nothing (@cto 2026-11-22, #34952).
 */
const STAGING_MARKER = ".terminfo-site-staging.json"
const STAGING_MARKER_SCHEMA = "terminfo-site-staging/1"

/** The `.unproven-<timestamp>` name a kept tree takes, so nothing of unknown origin is ever overwritten. */
function keptAside(path: string, now: Date): string {
  return `${path}.unproven-${now.toISOString().replace(/[:.]/g, "-")}`
}

function carriesStagingMarker(staging: string): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(staging, STAGING_MARKER), "utf8"))
    return (
      parsed !== null && typeof parsed === "object" && (parsed as { schema?: unknown }).schema === STAGING_MARKER_SCHEMA
    )
  } catch {
    // silent-fallback-allow: provenance test only — absent, unreadable or foreign marker all mean "not ours", which the caller keeps instead of deleting
    return false
  }
}

/**
 * Make `staging` a tree this program may build into and clear. A staging root carrying our own marker is reused,
 * including the remains of a build that failed (a retry must be free to replace those); anything else is renamed
 * aside and reported, never deleted. Returns the path an unproven tree was kept at, or null when there was nothing.
 */
export function claimStaging(
  staging: string,
  build: { target: string; runId: string | null },
  now: Date = new Date(),
): string | null {
  let kept: string | null = null
  if (existsSync(staging) && !carriesStagingMarker(staging)) {
    kept = keptAside(staging, now)
    renameSync(staging, kept)
    console.error(
      `terminfo-site: ${staging} is not this program's build scratch (no ${STAGING_MARKER} naming a terminfo ` +
        `build); kept it at ${kept} instead of deleting it`,
    )
  }
  mkdirSync(staging, { recursive: true })
  writeFileSync(
    join(staging, STAGING_MARKER),
    `${JSON.stringify({ schema: STAGING_MARKER_SCHEMA, ...build, startedAt: now.toISOString() })}\n`,
  )
  // raw-delete-allow: standalone component repository without hh's removely; the staged dist is this program's own scratch output under a staging root it just marked
  rmSync(join(staging, "dist"), { recursive: true, force: true })
  return kept
}

/**
 * Delete a retired dist only when its own `build.json` proves a terminfo build wrote it. `<out>/dist.previous` under
 * our root is normally the output the last swap retired, but the name is not proof: a tree of unproven origin is
 * renamed aside and reported, never deleted. Returns the kept path, or null.
 */
export function discardRetiredDist(retired: string, now: Date = new Date()): string | null {
  if (!existsSync(retired)) return null
  const source = readServedStamp(retired).sourceCommit
  if (source !== null && /^[0-9a-f]{40}$/.test(source)) {
    // raw-delete-allow: standalone component repository without hh's removely; the tree's own build stamp proves a terminfo build produced it
    rmSync(retired, { recursive: true, force: true })
    return null
  }
  const kept = keptAside(retired, now)
  renameSync(retired, kept)
  console.error(`terminfo-site: ${retired} carries no terminfo build stamp; kept it at ${kept} instead of deleting it`)
  return kept
}

/** The real site build, run asynchronously so the previous build keeps serving while it runs. */
const siteBuild: RunBuild = (env) =>
  new Promise((resolve) => {
    const child = spawn("bun", siteBuildArgs(env), { cwd: repoRoot, stdio: "inherit", env })
    child.on("error", (error) => {
      console.error(`terminfo-site: cannot run the site build: ${error.message}`)
      resolve(null)
    })
    child.on("exit", (code) => resolve(code))
  })

/**
 * Retire the served dist and move a proven staged dist into place. Only trees this program produced are deleted;
 * `discardRetiredDist` keeps anything of unproven origin instead.
 */
function swapStagedDist(served: string, stagedDist: string, retired: string): void {
  discardRetiredDist(retired)
  if (existsSync(served)) renameSync(served, retired)
  renameSync(stagedDist, served)
  // raw-delete-allow: standalone component repository without hh's removely; this is exactly the served dist the swap above retired a moment ago
  rmSync(retired, { recursive: true, force: true })
}

/**
 * Rebuild for a new hourly run into `<outRoot>/staging` and swap the staged dist in only on success. On failure the
 * served dist is untouched, the failure is printed on stderr, and the rebuild marker stays behind; returns false.
 */
export async function rebuildForRun(args: {
  outRoot: string
  target: string
  runId: string
  runBuild?: RunBuild
}): Promise<boolean> {
  const served = join(args.outRoot, "dist")
  const staging = join(args.outRoot, "staging")
  const stagedDist = join(staging, "dist")
  const previous = readServedStamp(served).workingRunId ?? "none"
  const fail = (cause: string): false => {
    console.error(
      `terminfo-site: rebuild for hourly run ${args.runId} failed (${cause}); still serving the previous build ` +
        `(hourly run ${previous}) from ${served}; marker ${join(args.outRoot, "rebuild.json")} left in place`,
    )
    return false
  }
  console.log(
    `terminfo-site: hourly run ${args.runId} is newer than the served ${previous} — rebuilding into ${staging}`,
  )
  const clearMarker = writeSiteRebuildMarker(args.target, { TERMINFO_SITE_OUT_DIR: args.outRoot }, "run")
  claimStaging(staging, { target: args.target, runId: args.runId })
  const status = await (args.runBuild ?? siteBuild)({
    ...process.env,
    TERMINFO_SITE_OUT_DIR: staging,
    TERMINFO_SITE_CODE_GITLINK: args.target,
  })
  if (status !== 0) return fail(`site build exit ${String(status)}`)
  const staged = readServedStamp(stagedDist)
  if (staged.sourceCommit !== args.target || staged.workingRunId === null) {
    return fail(`staged build stamped ${staged.sourceCommit ?? "nothing"} / run ${staged.workingRunId ?? "none"}`)
  }
  const retired = join(args.outRoot, "dist.previous")
  swapStagedDist(served, stagedDist, retired)
  clearMarker?.()
  console.log(`terminfo-site: now serving hourly run ${staged.workingRunId} (${args.target.slice(0, 10)})`)
  return true
}

/**
 * The one rebuilder for a process that is already serving: a landing's code mismatch (#30205) and each new complete
 * hourly run, never two at once, and never a retry of a revision or run whose rebuild failed (a later one, or a
 * restart, tries again).
 */
export function createSiteRebuilder(args: { runsDir?: string; outRoot: string; target: string; runBuild?: RunBuild }): {
  check(): Promise<void>
} {
  const attempted = new Set<string>()
  let running: Promise<void> | null = null
  let again = false
  const once = async (): Promise<void> => {
    // #30205: a landing's code mismatch rebuilds through this same queue, beside the served build, once per landing
    // revision; a failure is recorded on the marker and is not retried in-process (a restart, or a later landing,
    // tries again). The code build reads the newest hourly run itself, so it needs no run read here.
    const stamp = readServedStamp(join(args.outRoot, "dist"))
    if (stamp.sourceCommit !== args.target) {
      const key = `code:${args.target}`
      if (attempted.has(key)) return
      attempted.add(key)
      await buildLanding({ outRoot: args.outRoot, target: args.target, runBuild: args.runBuild, beside: true })
      return
    }
    if (args.runsDir === undefined) return
    let newest: string
    let resultsKey: string
    try {
      const run = newestCompleteRun(args.runsDir)
      newest = run.id
      resultsKey = runResultsKey(run.dir)
    } catch (error) {
      console.error(
        `terminfo-site: cannot read hourly runs (${error instanceof Error ? error.message : String(error)}); ` +
          "still serving the previous build",
      )
      return
    }
    if (attempted.has(newest)) return
    if (rebuildReason(args.target, stamp, newest, resultsKey) !== "run") {
      if (stamp.workingRunId !== newest) {
        attempted.add(newest)
        console.log(
          `terminfo-site: hourly run ${newest} has the results of the served build (run ${stamp.workingRunId}); not rebuilding`,
        )
      }
      return
    }
    attempted.add(newest)
    await rebuildForRun({ outRoot: args.outRoot, target: args.target, runId: newest, runBuild: args.runBuild })
  }
  const check = async (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        await once()
      } while (again)
    })()
    try {
      await running
    } finally {
      running = null
    }
  }
  return { check }
}

/**
 * Build this landing into `<outRoot>/staging` and swap it in only on success (#38423) — before the first serve when
 * there is nothing to serve yet, or `beside` a previous build that keeps serving meanwhile (#30205). A failed build
 * leaves the served dist untouched: the preview keeps serving the previous build and names both commits, because a
 * 502 caused by a build that is merely over the memory ceiling is worse than a preview that says which older landing
 * it is showing, and the failure is recorded on the marker so it is read as failed, never as absent. The process
 * exits only when there is nothing at all to serve, where serving nothing is the honest answer. Returns true when the
 * staged build was swapped in.
 */
/** hh#37605 (@cto 86815108): every refusal about a landing's absent content names where content lives. */
export const LANDING_CONTENT_RULE = "content is materialized only in the preview's pinned landing"
/** Writing back 113k content files took about a minute on the build host; bounded well past that. */
const LANDING_CONTENT_FILL_TIMEOUT_MS = 10 * 60 * 1000
/**
 * hh#39590 (@cto b4c29515): a release is a hardlink copy of its landing, so it keeps the landing's `.git` gitfile and
 * that gitdir is reaped with the landing — the live release then answers "gitfile does not point to a valid
 * repository" and a rebuild cannot fill. The cure is for the release not to need the landing's gitdir at all: the
 * build step fills the copy while git still works, records how many content paths that produced here, and drops the
 * gitfile. This record is the proof the fill reads when git is gone; its absence is never treated as completeness.
 */
export const RELEASE_CONTENT_RECORD = ".content-complete.json"
/** One record per release copy: the tracked content paths the build proved present, and when it proved it. */
export interface ReleaseContentRecord {
  readonly schema: "hh.release-content/1"
  /** The code commit the copy was built from: the only thing that can name a landing once git is gone. */
  readonly code: string
  readonly paths: number
  readonly at: string
}

/** Every file under `content/`, counted without git: the same set `git ls-files -- content` names for a worktree. */
export function countContentFiles(root: string): number {
  let count = 0
  const walk = (dir: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else count += 1
    }
  }
  walk(join(root, "content"))
  return count
}

/** The record beside a release copy, or null when it is absent or unreadable; a malformed record is never a pass. */
export function readReleaseContentRecord(root: string): ReleaseContentRecord | null {
  let text: string
  try {
    text = readFileSync(join(root, RELEASE_CONTENT_RECORD), "utf8")
  } catch {
    // silent-fallback-allow: an absent record is a release built before this record existed; no caller treats it as
    // complete — fill falls through to git's own refusal, and landingRevision rethrows git's error naming the release.
    return null
  }
  try {
    const held = JSON.parse(text) as Partial<ReleaseContentRecord>
    if (
      held.schema !== "hh.release-content/1" ||
      typeof held.code !== "string" ||
      !/^[0-9a-f]{40}$/u.test(held.code) ||
      typeof held.paths !== "number" ||
      typeof held.at !== "string"
    ) {
      return null
    }
    return { schema: held.schema, code: held.code, paths: held.paths, at: held.at }
  } catch {
    // silent-fallback-allow: a malformed record is never a pass, it degrades to the git path, so the operator sees
    // git's failure or the path-count mismatch naming both numbers, never a silent "complete".
    return null
  }
}

/** Write the record the fill reads once git is gone; refuses a count that is not a whole non-negative number. */
export function writeReleaseContentRecord(
  root: string,
  paths: number,
  code: string,
  now: Date = new Date(),
): ReleaseContentRecord {
  if (!Number.isInteger(paths) || paths < 0) {
    throw new Error(`release content count must be a whole number, not ${paths}`)
  }
  if (!/^[0-9a-f]{40}$/u.test(code)) {
    throw new Error(`release content record needs the code commit it was built from, not ${code}`)
  }
  const record: ReleaseContentRecord = { schema: "hh.release-content/1", code, paths, at: now.toISOString() }
  writeFileSync(join(root, RELEASE_CONTENT_RECORD), `${JSON.stringify(record)}\n`)
  return record
}

/**
 * hh#39590 (@dev/1, live drill 2026-11-30T03:19Z): dropping the gitfile is not enough. The site BUILD inside a release
 * still needs git HISTORY — `generate-analysis` resolves source revisions the results data names (e.g. 613d11aa), and
 * with no gitdir it fails "Source revision … is not in <release>; a full-history checkout is required". So the release
 * gets a gitdir of its OWN, assembled while the source still answers: the source's objects are HARD-LINKED in (same
 * inodes, no extra blocks — the doctrine of the content copy, #39564), its refs are carried, HEAD is written to the
 * code the record names, and the index is read from that commit so `ls-files` and `diff` answer about THIS tree. Every
 * answer is verified before the borrowed gitfile is replaced, so a release that cannot answer git is never switched in.
 */
export const RELEASE_GITDIR_RULE = "a release answers git from its own gitdir"
/** Assembled here and renamed over the gitfile only after it verifies, so a failed step leaves no half gitdir. */
export const RELEASE_OWN_GITDIR = ".git.own"

/**
 * What the step runs, injectable so a test drives the decision through a git that refuses on purpose. The default is git
 * exactly as the deploy build step's shell would run it.
 */
export type ReleaseGitRunner = (argv: readonly string[]) => { status: number | null; stdout: string; stderr: string }

/**
 * Give the release copy at `root` a gitdir of its own and prove it answers, returning the code commit it is pinned to.
 * Runs BEFORE the fill on purpose: while the copy still shares its landing's gitdir, a fill would clear the landing's
 * skip-worktree bits in the ONE index both worktrees use, and the landing would then report 132,052 deleted content
 * paths and page shared-main-landing-dirty (measured live 2026-11-30). With its own gitdir and its own index first, the
 * fill writes only into this release. Throws with {@link RELEASE_GITDIR_RULE} when the copy has no gitfile of its own,
 * the source gitdir cannot be read, the objects are on another filesystem, or the history is not local.
 */
export function giveReleaseItsOwnGitdir(
  root: string = repoRoot,
  run: ReleaseGitRunner = defaultReleaseGitRunner,
): string {
  // The source must be THIS copy's own gitdir. Without one, `git -C <copy>` under /hh answers for an ancestor repo
  // (measured live 2026-11-30T03:44Z: the release's gitfile had already been dropped, and the step happily hard-linked
  // an ancestor's objects and failed later, "failed to unpack tree object"). A tree with no gitdir of its own is
  // refused here, so the deploy fails on the real cause instead of on a symptom three steps away.
  if (!hasOwnGitdir(root)) {
    throw new Error(
      `${RELEASE_GITDIR_RULE}: ${root} has no .git of its own, so git would take an ancestor repository's history; ` +
        "the copy must keep its gitfile until this step replaces it",
    )
  }
  // The pin is what the copy was checked out at, read while git still answers for the landing; `--record-content`
  // writes the same commit into the record afterwards and the serve prefers git, so the two can only agree.
  const code = landingRevision(root)
  const git = (args: readonly string[]): string => {
    const answered = run(["git", ...args])
    if (answered.status !== 0) {
      const why = answered.stderr.trim() || answered.stdout.trim() || `exit ${String(answered.status)}`
      throw new Error(`${RELEASE_GITDIR_RULE}: git ${args.join(" ")} failed in ${root}: ${why}`)
    }
    return answered.stdout
  }
  // The source gitdir is the landing's while the landing lives; its objects are what the release must keep. Absolute
  // on purpose: `--git-common-dir` prints a path relative to the PROCESS cwd, and the deploy step's cwd is the release
  // itself, so a relative answer resolved against `root` names a different tree (measured live: 18 of 2521 object
  // files copied, and the build then failed "failed to unpack tree object", 2026-11-30T03:39Z).
  const commonDir = git(["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"]).trim()
  if (!commonDir.startsWith("/")) {
    throw new Error(
      `${RELEASE_GITDIR_RULE}: git named ${JSON.stringify(commonDir)} as ${root}'s common dir, not an absolute path`,
    )
  }
  const sourceObjects = join(commonDir, "objects")
  if (!existsSync(sourceObjects)) {
    throw new Error(`${RELEASE_GITDIR_RULE}: ${commonDir} names no objects directory, so ${root} has nothing to copy`)
  }
  const rootDevice = statSync(root).dev
  const sourceDevice = statSync(sourceObjects).dev
  if (rootDevice !== sourceDevice) {
    throw new Error(
      `${RELEASE_GITDIR_RULE}: ${root} (device ${String(rootDevice)}) and its gitdir ${sourceObjects} ` +
        `(device ${String(sourceDevice)}) are on different filesystems, so the objects cannot be hard-linked in`,
    )
  }

  // A landing's worktree gitdir usually reaches its objects through `objects/info/alternates` (measured here: the
  // gitdir held ONE file, an alternates pointer to the component's real store). Copying that pointer would hand the
  // release a dangling path — the same borrowed-history bug in a new place — so every store in the chain is followed
  // and its objects hard-linked in, and the alternates file is dropped because the objects are now local.
  const stores = objectStores([join(commonDir, "objects")])
  for (const store of stores) {
    if (statSync(store).dev !== rootDevice) {
      throw new Error(
        `${RELEASE_GITDIR_RULE}: object store ${store} is on another filesystem than ${root}, so it cannot be ` +
          "hard-linked in",
      )
    }
  }
  const own = join(root, RELEASE_OWN_GITDIR)
  // Only ever this program's own transient path: a half-written attempt from a retried build is replaced, and `.git`
  // itself is touched only by the rename below, after every proof has passed.
  rmSync(own, { recursive: true, force: true })
  mkdirSync(own, { recursive: true })
  for (const store of stores) linkObjectStore(store, join(own, "objects"))
  for (const carried of ["refs", "packed-refs"]) {
    if (!existsSync(join(commonDir, carried))) continue
    const ok = run(["cp", "-a", join(commonDir, carried), join(own, carried)])
    if (ok.status !== 0) {
      throw new Error(
        `${RELEASE_GITDIR_RULE}: copying ${join(commonDir, carried)} failed: ` +
          (ok.stderr.trim() || `exit ${String(ok.status)}`),
      )
    }
  }
  writeFileSync(join(own, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n")
  writeFileSync(join(own, "HEAD"), `${code}\n`)
  const scoped = [`--git-dir=${own}`, `--work-tree=${root}`]
  git([...scoped, "read-tree", code])

  const head = git([...scoped, "rev-parse", "HEAD"]).trim()
  if (head !== code) {
    throw new Error(`${RELEASE_GITDIR_RULE}: the copy's HEAD is ${head}, not the code it was copied at, ${code}`)
  }
  git([...scoped, "cat-file", "-e", `${code}^{commit}`])
  // History, not just the tip: the build asks for revisions the results name. This walk can only reach objects that
  // are IN this gitdir now, so it is the proof that nothing is still borrowed.
  const reachable = git([...scoped, "rev-list", "--count", code]).trim()
  if (reachable === "" || reachable === "0" || !/^[0-9]+$/u.test(reachable)) {
    throw new Error(`${RELEASE_GITDIR_RULE}: ${root}'s own gitdir walks ${JSON.stringify(reachable)} commits from ${code}`)
  }
  // Replace, never merge: the gitfile is the landing's, and removing that dependence is the whole point of this step.
  rmSync(join(root, ".git"), { force: true, recursive: true })
  renameSync(own, join(root, ".git"))
  return code
}

function defaultReleaseGitRunner(argv: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const answered = spawnSync(argv[0] as string, argv.slice(1), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (answered.error !== undefined) throw answered.error
  return { status: answered.status, stdout: answered.stdout ?? "", stderr: answered.stderr ?? "" }
}

/**
 * The tracked paths whose content differs from the commit this copy is at, answered by the copy's own gitdir. Empty is
 * the answer a release needs: `--record-content` refuses a tree that would record a pin it does not match, and the
 * serve would then build a site it cannot name.
 */
export function releaseDiffFromPin(root: string = repoRoot, run: ReleaseGitRunner = defaultReleaseGitRunner): string[] {
  const answered = run(["git", "-C", root, "diff", "--name-only", "HEAD", "--"])
  if (answered.status !== 0) {
    const why = answered.stderr.trim() || answered.stdout.trim() || `exit ${String(answered.status)}`
    throw new Error(`${RELEASE_GITDIR_RULE}: git diff failed in ${root}: ${why}`)
  }
  return answered.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
}

/**
 * Every object store reachable from the starting stores through `objects/info/alternates`, depth-first and cycle-safe.
 * A named store that does not exist is refused rather than skipped: a dangling alternate is exactly the borrowed
 * history this step exists to remove, so it fails here with the path it could not find.
 */
function objectStores(starts: readonly string[], level = 0, seen = new Set<string>()): string[] {
  const stores: string[] = []
  if (level > 8) {
    throw new Error(`${RELEASE_GITDIR_RULE}: the alternates chain is deeper than 8 object stores`)
  }
  for (const objectsDir of starts) {
    if (seen.has(objectsDir)) continue
    seen.add(objectsDir)
    if (!existsSync(objectsDir)) {
      throw new Error(`${RELEASE_GITDIR_RULE}: ${objectsDir} names no object store`)
    }
    stores.push(objectsDir)
    const alternates = join(objectsDir, "info", "alternates")
    if (!existsSync(alternates)) continue
    const named = readFileSync(alternates, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => (line.startsWith("/") ? line : resolve(objectsDir, line)))
    stores.push(...objectStores(named, level + 1, seen))
  }
  return stores
}

/**
 * Hard-link one store's objects into `into`: same inodes, so the release costs no extra blocks and the source can be
 * reaped without taking the history away. The alternates pointer is never carried — the objects it named are here.
 * Two stores that disagree about the same object path are refused, because mixing histories would be corruption.
 */
function linkObjectStore(store: string, into: string, relative = ""): void {
  for (const entry of readdirSync(join(store, relative), { withFileTypes: true })) {
    const rel = relative === "" ? entry.name : join(relative, entry.name)
    if (rel === join("info", "alternates")) continue
    if (entry.isDirectory()) {
      linkObjectStore(store, into, rel)
      continue
    }
    const from = join(store, rel)
    const to = join(into, rel)
    mkdirSync(dirname(to), { recursive: true })
    try {
      linkSync(from, to)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new Error(`${RELEASE_GITDIR_RULE}: linking ${from} into ${into} failed: ${(error as Error).message}`)
      }
      if (statSync(from).ino !== statSync(to).ino) {
        throw new Error(`${RELEASE_GITDIR_RULE}: two object stores disagree about ${rel}; refusing to mix histories`)
      }
    }
  }
}

/**
 * hh#37605: hh's landing trees leave this checkout's `content/` out (a sparse checkout set before first checkout),
 * because only the landing the preview serves reads it. Fill it here, in that landing, before a build reads it.
 * Returns null when every tracked content path is present, else the reason it is not, naming the landing and
 * {@link LANDING_CONTENT_RULE}.
 *
 * hh#39564 (@cto df15e4c3): the test is the index, never the directory. A release is a copy of the landing's
 * worktree whose submodule gitdir — and so whose index stat cache — is the same file, and `git sparse-checkout
 * disable` only writes the entries whose skip-worktree bit it clears: it trusts the index for the rest. A directory
 * that exists can therefore still be missing most of its files, which killed a preview build with the catalog present
 * and an artifact absent (2026-11-29). So probe `git ls-files -d`, and after the disable write exactly the remaining
 * paths, which also heals a fill that was interrupted part-way.
 *
 * Asynchronous on purpose: the fill writes back ~113k files (about 20 s on the build host), and it runs in the process that
 * serves the previous build. A synchronous fill froze that server past hab's 15 s health probe, so the follow read
 * the site as dead and rolled the pin back (landing 48f59313, 2026-11-26 05:43Z, @dev/4 d50473a3).
 */
export async function fillLandingContent(
  root: string = repoRoot,
  git: (args: readonly string[], stdin?: string) => Promise<string> = (args, stdin) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        [...args],
        { cwd: root, timeout: LANDING_CONTENT_FILL_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error === null) resolve(stdout)
          else reject(Object.assign(error, { stderr }))
        },
      )
      child.stdin?.end(stdin ?? "")
    }),
): Promise<string | null> {
  const content = join(root, "content")
  // Two facts make a content path absent here: the worktree lacks a tracked file (`-d`), or the sparse checkout
  // marks it skip-worktree (`-t` shows S) so no file was ever meant to be written. The directory's existence says
  // nothing about either (#39564).
  const missingContent = async (): Promise<string[]> => {
    // hh#39590: with no `.git` of its own this tree is under /hh, and git would answer for the root repo — naming no
    // content paths at all. Refuse the answer here so the record decides, rather than calling a short tree complete.
    if (!hasOwnGitdir(root)) {
      throw new Error(`${root} has no .git of its own, so git answers for an ancestor repository`)
    }
    const split = (listed: string): string[] => listed.split("\0").filter((rel) => rel.length > 0)
    const deleted = split(await git(["-C", root, "ls-files", "-z", "-d", "--", "content"]))
    const skipped = split(await git(["-C", root, "ls-files", "-z", "-t", "--", "content"]))
      .filter((entry) => entry.startsWith("S "))
      .map((entry) => entry.slice(2))
    return [...new Set([...deleted, ...skipped])]
  }
  const describe = (missing: readonly string[]): string =>
    `${String(missing.length)} of this landing's content paths are absent${missing[0] === undefined ? "" : ` (first: ${missing[0]})`}`
  const failed = (error: unknown): string => {
    const stderr = (error as { stderr?: Buffer | string }).stderr?.toString().trim()
    return `${LANDING_CONTENT_RULE}: the fill failed in ${root}: ${stderr || (error instanceof Error ? error.message : String(error))}`
  }
  /**
   * hh#39590: a release keeps its landing's `.git` gitfile, and that gitdir is reaped with the landing, so git fails
   * here rather than answering. The build step's record then decides: a matching count is completeness, a mismatch
   * names both numbers, and NO record leaves git's own failure to speak (never a silent pass).
   */
  const completeByRecord = (): string | null | undefined => {
    const record = readReleaseContentRecord(root)
    if (record === null) return undefined
    const present = countContentFiles(root)
    if (present !== record.paths) {
      return `${LANDING_CONTENT_RULE}: ${root} has no usable gitdir and ${String(present)} of the ${String(record.paths)} content paths its ${RELEASE_CONTENT_RECORD} recorded (at ${record.at}) are present`
    }
    console.log(
      `terminfo-site: ${content} is complete as built (${String(present)} paths, recorded ${record.at}); no gitdir to fill from`,
    )
    return null
  }
  try {
    let missing = await missingContent()
    if (missing.length === 0) return null
    console.log(`terminfo-site: ${content} is incomplete (${LANDING_CONTENT_RULE}); materialising ${describe(missing)}`)
    // The disable clears the skip-worktree bits and writes what the index calls absent; with an index shared with a
    // sibling worktree that is not the whole miss set, so re-probe and write exactly the remainder.
    await git(["-C", root, "sparse-checkout", "disable"])
    missing = await missingContent()
    if (missing.length > 0) {
      await git(["-C", root, "checkout-index", "-z", "--stdin"], missing.map((rel) => `${rel}\0`).join(""))
      missing = await missingContent()
    }
    if (missing.length > 0) return `${LANDING_CONTENT_RULE}: git exited 0 in ${root} but ${describe(missing)}`
    return null
  } catch (error) {
    const byRecord = completeByRecord()
    return byRecord === undefined ? failed(error) : byRecord
  }
}

export async function buildLanding(
  args: { outRoot: string; target: string; runBuild?: RunBuild; beside?: boolean; contentRoot?: string },
  now: Date = new Date(),
): Promise<boolean> {
  const served = join(args.outRoot, "dist")
  const staging = join(args.outRoot, "staging")
  const stagedDist = join(staging, "dist")
  const previous = readServedStamp(served).sourceCommit
  console.log(
    `terminfo-site: served output is ${previous ?? "absent"}, landing is ${args.target} — rebuilding into ${staging}`,
  )
  // The marker the health probe reads while this rebuild runs (28268 AC4); see `writeSiteRebuildMarker`. It is
  // cleared on success because the build landed, and kept with the failure recorded on it otherwise (#30205). Beside
  // a serving previous build it names that build, so readiness is not held for this one.
  const markerEnv = { TERMINFO_SITE_OUT_DIR: args.outRoot }
  const clearMarker = writeSiteRebuildMarker(
    args.target,
    markerEnv,
    "code",
    args.beside === true && previous !== null ? previous : null,
  )
  claimStaging(staging, { target: args.target, runId: null }, now)
  // The build records the CODE gitlink it was made from into the dist's stamp, so the health probe can read which
  // CODE pin the served corpus belongs to straight from /build.json with no walk of the CODE root (28620). This
  // checkout's HEAD is that pin, and `target` is it; the build has no other way to know a landing is the caller.
  // hh#37605: a landing that left content out gets it here, beside the served build; a failed fill is a failed build,
  // so the previous build keeps serving and the marker records why.
  const unfilled = await fillLandingContent(args.contentRoot ?? repoRoot)
  const status =
    unfilled !== null
      ? null
      : await (args.runBuild ?? siteBuild)({
          ...process.env,
          TERMINFO_SITE_OUT_DIR: staging,
          TERMINFO_SITE_CODE_GITLINK: args.target,
        })
  const staged = readServedStamp(stagedDist)
  const failure = unfilled ?? (status !== 0 ? `site build failed (exit ${String(status)})` : null)
  const mismatch =
    failure === null && staged.sourceCommit !== args.target
      ? `build stamped ${staged.sourceCommit ?? "nothing"}, expected ${args.target}`
      : null
  if (failure !== null || mismatch !== null) {
    if (previous === null) {
      console.error(`terminfo-site: ${failure ?? mismatch}; no previous build to serve`)
      process.exit(1)
    }
    console.error(
      `terminfo-site: ${failure ?? mismatch}; NOT serving ${args.target.slice(0, 12)} — still serving the previous ` +
        `build ${previous.slice(0, 12)} from ${served} until a build passes; failure recorded on ` +
        `${join(args.outRoot, "rebuild.json")}`,
    )
    recordSiteRebuildFailure(failure ?? mismatch ?? "unknown build failure", markerEnv)
    return false
  }
  const was = readServedStamp(served)
  swapStagedDist(served, stagedDist, join(args.outRoot, "dist.previous"))
  clearMarker?.()
  // #30205: the swap is said once, as the hourly path says "now serving"; a beside rebuild otherwise lands silently.
  const build = (stamp: ServedStamp): string =>
    stamp.sourceCommit === null ? "none" : `${stamp.sourceCommit.slice(0, 12)} run ${stamp.workingRunId ?? "none"}`
  console.log(
    `terminfo-site: swapped in build ${build(staged)} for landing ${args.target.slice(0, 12)} (was ${build(was)})`,
  )
  return true
}

/**
 * Resolve one request path inside the dist the way Cloudflare Pages does for this site's clean URLs: an exact file
 * wins, then `<path>.html`, then `<path>/index.html`. `<path>.html` deliberately outranks a same-named directory,
 * because VitePress builds `cleanUrls: true` pages that sit beside a directory of the same name (`cursor.html` plus
 * `cursor/`), and a directory must never shadow its own page. Returns null for a miss, a malformed escape, or a path
 * that escapes the dist; the caller answers 404, never 500 (30757).
 */
export function resolveServedPath(distDir: string, requestPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(requestPath)
  } catch {
    // silent-fallback-allow: malformed URI percent-encoding in an HTTP request path is a client 404 miss, not a server error (30757)
    return null
  }
  const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded
  const candidate = resolve(distDir, `.${relative}`)
  if (!candidate.startsWith(distDir + "/")) return null
  if (isFile(candidate)) return candidate
  const withHtml = `${candidate}.html`
  if (!decoded.endsWith(".html") && isFile(withHtml)) return withHtml
  if (isDirectory(candidate)) {
    const index = join(candidate, "index.html")
    if (isFile(index)) return index
  }
  return null
}

function isFile(path: string): boolean {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat !== undefined && stat.isFile()
}

function isDirectory(path: string): boolean {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat !== undefined && stat.isDirectory()
}

const COMPRESSIBLE_EXT = /\.(?:html|js|mjs|css|json|svg|xml|txt)$/i

function serveStaticFile(filePath: string, status: number, request: Request): Response {
  const file = Bun.file(filePath)
  const acceptEncoding = request.headers.get("accept-encoding") ?? ""
  if (COMPRESSIBLE_EXT.test(filePath) && acceptEncoding.includes("gzip")) {
    const raw = readFileSync(filePath)
    if (raw.byteLength >= 1024) {
      // Plain header records: the repo lint's globals carry `Response` but not `Headers` (no-undef).
      const headers: Record<string, string> = {
        "content-type": file.type || "application/octet-stream",
        "content-encoding": "gzip",
        vary: "Accept-Encoding",
        ...(filePath.includes("/assets/") ? { "cache-control": "public, max-age=31536000, immutable" } : {}),
      }
      if (request.method === "HEAD") return new Response(null, { status, headers })
      const compressed = Bun.gzipSync(raw)
      return new Response(compressed, {
        status,
        headers: { ...headers, "content-length": String(compressed.byteLength) },
      })
    }
  }
  const headers: Record<string, string> = filePath.includes("/assets/")
    ? { "cache-control": "public, max-age=31536000, immutable" }
    : {}
  return new Response(request.method === "HEAD" ? null : file, { status, headers })
}

/** The read-only GET/HEAD handler over one dist directory; exported so the tests drive the real routing. */
export function createPreviewHandler(distDir: string): (request: Request) => Response {
  const notFound = join(distDir, "404.html")
  return (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("read-only", { status: 405 })
    const resolved = resolveServedPath(distDir, new URL(request.url).pathname)
    return resolved === null ? serveStaticFile(notFound, 404, request) : serveStaticFile(resolved, 200, request)
  }
}

async function serveLanded(): Promise<void> {
  const target = landingRevision()
  const runsDir = siteWorkingRunsDir()
  const outRoot = siteOutRoot()
  if (runsDir !== undefined && outRoot === undefined) {
    throw new Error(
      "TERMINFO_SITE_WORKING_RUNS_DIR needs TERMINFO_SITE_OUT_DIR: an hourly rebuild stages beside the served build",
    )
  }
  // A code mismatch with a previous build to show and a state root to stage in is rebuilt BESIDE the served build by
  // the one rebuilder below (#30205). Only with nothing to serve yet (or no state root) does the build come first; it
  // reads the newest hourly run itself, and a failure keeps any previous build serving (#38423).
  const served = servedRevision()
  if (served !== target && (served === null || outRoot === undefined)) {
    await buildLanding({ outRoot: outRoot ?? resolve(repoRoot, "docs", ".vitepress"), target })
  }

  const shown = servedRevision()
  console.log(
    `terminfo-site: serving ${distDir} (${(shown ?? "none").slice(0, 10)}${
      shown === target ? "" : `, rebuilding ${target.slice(0, 10)} beside it`
    }) at http://${hostname}:${port}/`,
  )
  Bun.serve({ hostname, port, fetch: createPreviewHandler(distDir) })
  if (outRoot === undefined) return
  const rebuilder = createSiteRebuilder({ runsDir, outRoot, target })
  void rebuilder.check()
  if (runsDir === undefined) return
  // The re-measure writes summary.json last; settle briefly after the last change so a half-written file is not read.
  let settle: ReturnType<typeof setTimeout> | undefined
  watch(runsDir, { recursive: true }, () => {
    clearTimeout(settle)
    settle = setTimeout(() => void rebuilder.check(), 5000)
  })
  console.log(`terminfo-site: rebuilding on each new complete hourly run under ${runsDir}`)
}

/**
 * hh#39590: the build step's two calls, over the same fill and the same count the server uses, so the copy that
 * records completeness is filled and proven by one implementation and then needs no gitdir. A refusal names what is
 * missing and exits 1, which fails the deploy's build step rather than switching an unproven release in.
 */
function buildStepMode(argv: readonly string[]): "server" | "step" {
  const flag = argv.find((word) => word === "--fill-content" || word === "--record-content" || word === "--own-gitdir")
  if (flag === undefined) return "server"
  const root = argv[argv.indexOf(flag) + 1]
  if (root === undefined || root.startsWith("--")) {
    console.error(`landed-serve ${flag}: name the tree to act on, e.g. ${flag} <release>/vendor/terminfo.dev`)
    process.exitCode = 64
    return "step"
  }
  void (async (): Promise<number> => {
    if (flag === "--fill-content") {
      const unfilled = await fillLandingContent(root)
      if (unfilled !== null) {
        console.error(`terminfo-site: fill refused: ${unfilled}`)
        return 1
      }
      console.log(`terminfo-site: ${root} content is complete`)
      return 0
    }
    // --own-gitdir: the release keeps a gitdir of its own, made and proven while the source still answers, so neither
    // its landing's removal nor shared main can take git away from the site build it has to run (#39590).
    if (flag === "--own-gitdir") {
      try {
        const code = giveReleaseItsOwnGitdir(root)
        console.log(`terminfo-site: ${root} answers git from its own gitdir, pinned to ${code}`)
        return 0
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        return 1
      }
    }
    // --record-content: the count git calls tracked must equal the count on disk, or the record would be a lie.
    if (!hasOwnGitdir(root)) {
      console.error(
        `terminfo-site: refusing to record ${root}: it has no .git of its own, so git would count an ancestor repository's paths`,
      )
      return 1
    }
    let tracked: number
    try {
      // A release's content is ~130k paths (about 9 MB of listing), so the default 1 MiB buffer fails as a bare
      // "git exited null"; -z also keeps a path containing a newline from counting as two (#39590, measured).
      const listed = spawnSync("git", ["-C", root, "ls-files", "-z", "--", "content"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
      if (listed.error !== undefined) throw listed.error
      if (listed.status !== 0) throw new Error((listed.stderr || "").trim() || `git exited ${String(listed.status)}`)
      tracked = listed.stdout.split("\0").filter((line) => line.length > 0).length
    } catch (error) {
      console.error(
        `terminfo-site: cannot count ${root}'s tracked content: ${error instanceof Error ? error.message : String(error)}`,
      )
      return 1
    }
    const present = countContentFiles(root)
    if (present !== tracked) {
      console.error(
        `terminfo-site: refusing to record ${root}: git names ${String(tracked)} content paths but ${String(present)} are on disk`,
      )
      return 1
    }
    // The code commit is what `landingRevision` answers with once the gitfile is gone, so it is read here, while git
    // still answers, and written into the same record the fill reads.
    const code = landingRevision(root)
    // The copy must BE the code it records: one tracked path that differs and the release would build a site it cannot
    // name, so the record would be a lie about content as well as count. The copy's own gitdir answers this.
    let differing: string[]
    try {
      differing = releaseDiffFromPin(root)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 1
    }
    if (differing.length > 0) {
      console.error(
        `terminfo-site: refusing to record ${root}: it differs from ${code}: ${differing.slice(0, 5).join(", ")}`,
      )
      return 1
    }
    const record = writeReleaseContentRecord(root, tracked, code)
    console.log(
      `terminfo-site: recorded ${String(record.paths)} content paths and code ${record.code.slice(0, 10)} for ${root} at ${record.at}`,
    )
    return 0
    // The step sets the exit code and lets the loop drain: an exit here would truncate the verdict the deploy log
    // keeps, and a synchronous exit would beat the fill this mode exists to run (#39590, found in a live-shaped run).
  })().then((code) => {
    process.exitCode = code
  })
  return "step"
}

if (import.meta.main) {
  const code = buildStepMode(process.argv.slice(2))
  if (code === "server") void serveLanded()
}
