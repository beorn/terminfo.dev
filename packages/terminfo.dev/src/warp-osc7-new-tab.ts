/**
 * Hosted macOS Warp `extensions.osc7-cwd` reader via the working directory a new Warp tab starts in
 * (#34529 Piece 60b, @cpo/term db802795, 60725315 & @dev/43 e78e6617).
 *
 * Design invariants:
 * - Warp runs as delivered: no setting or workflow change.
 * - Before control: read our own tab's shell folder the same way (`lsof`, twice 1 s apart, <= 10 s).
 *   Record only `"same as our tab": "yes" | "no"`. A No requires P === our tab's shell folder; else Open
 *   (`"new tabs don't start in the folder of the tab in front"`). A Yes does not need it.
 * - Before EVERY `Cmd+T`: prove our tab is active by sending one harmless letter through the same input
 *   route and seeing it arrive in our own program. Doesn't arrive -> Open, NO `Cmd+T`. Record per step
 *   `"ourTabActive": true`.
 * - Order: control (new tab without a command -> start folder P; home = open), made-up OSC 7654 with
 *   folder A, OSC 7 with folder A, OSC 7 with folder B.
 * - New shell verification: exactly ONE new login shell with a TTY (not our own TTY), whose parent is
 *   our Warp process or Warp's known shell host child, still present across two confirmation reads.
 * - Folder read: `lsof -a -p <pid> -d cwd -Fn`, resolved via `realpath` (never falling back to raw text),
 *   read until the same resolved path twice 1 s apart, at most 10 s (and every later step gets at least
 *   the control tab's own appear/settle time).
 * - A failed `ps`, `lsof`, or `realpath` is unknown -> Open, never `"start folder"`, never raw text.
 * - SIGHUP ONLY to a shell proved a moment before: right before EVERY signal (also after a failed folder
 *   read), a fresh `ps` must show the exact same pid, parent, tty, still a login shell of our Warp. Gone,
 *   changed, or unknown -> NO signal, Open, no further steps, and stop the run if a tab may be left.
 * - Any failed `ps` after the signal counts: the step stays Open even if a later poll sees the shell gone.
 * - Error texts for `ps`, `lsof`, `realpath`, `mkdir`, `rmdir`, `kill`, and `onStopRun` use fixed words
 *   plus error code or exit status ONLY — never raw system error messages.
 * - Real folders and real hostname go ONLY through the private writer; no path, host, or user name
 *   appears in the record: every folder is classified solely as `"start folder" | "A" | "B" | "another"`.
 */
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, realpathSync, rmdirSync } from "node:fs"
import { homedir as osHomedir, hostname as osHostname } from "node:os"
import { basename, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AppSemanticReading } from "@terminfo/probe-defs"

export type WarpNewTabFolderLabel = "start folder" | "A" | "B" | "another"

export interface WarpProcessEntry {
  readonly pid: number
  readonly ppid: number
  readonly tty: string
  readonly comm: string
  readonly args: string
}

export interface WarpNewTabOsc7Options {
  readonly runId: string
  readonly warpPid: number
  readonly ownPid?: number
  readonly ownTty?: string
  readonly folderParent: string
  /** Private TTY writer: real hostname and runner paths bypass rawReplies.writes. */
  readonly privateWrite: (text: string) => void | Promise<void>
  /** Sends CSI 6 n after a private OSC so Warp has parsed up to the fence before Cmd+T. */
  readonly waitCprFence?: () => Promise<boolean>
  /** Sends one harmless letter through the same input route and returns true iff our program received it. */
  readonly verifyOurTabActive: () => Promise<boolean>
  /** Posts Cmd+T to our verified owned Warp window. */
  readonly postNewTabKey: () => Promise<void>
  /** Called if SIGHUP fails to end a verified new shell or a tab may be left behind, to stop the run immediately. */
  readonly onStopRun?: (reason: string) => void
  readonly listProcesses?: () => Promise<readonly WarpProcessEntry[]> | readonly WarpProcessEntry[]
  readonly readProcessCwd?: (pid: number) => Promise<string> | string
  readonly sendSighup?: (pid: number) => void | Promise<void>
  readonly makeDirectory?: (dir: string) => void
  readonly removeDirectory?: (dir: string) => void
  readonly realpath?: (path: string) => string
  readonly hostname?: () => string
  readonly homedir?: () => string
  readonly processCwd?: () => string
  readonly now?: () => number
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly appearTimeoutMs?: number
  readonly controlAppearTimeoutMs?: number
  readonly appearPollIntervalMs?: number
  readonly stabilityConfirmIntervalMs?: number
  readonly cwdReadDelayMs?: number
  readonly cwdSettleTimeoutMs?: number
  readonly sighupExitTimeoutMs?: number
  readonly sighupPollIntervalMs?: number
}

const DEFAULT_APPEAR_TIMEOUT_MS = 10_000
const DEFAULT_APPEAR_POLL_MS = 100
const DEFAULT_STABILITY_CONFIRM_MS = 150
const DEFAULT_CWD_READ_DELAY_MS = 1_000
const DEFAULT_CWD_SETTLE_TIMEOUT_MS = 10_000
const DEFAULT_SIGHUP_EXIT_TIMEOUT_MS = 5_000
const DEFAULT_SIGHUP_POLL_MS = 100

const KNOWN_SHELL_NAMES = new Set(["zsh", "bash", "sh", "fish", "ksh", "dash", "tcsh", "csh", "nu", "elvish"])
const WARP_SHELL_HOST_COMMS = new Set(["stable", "warp", "warp-server", "warp_server", "login"])

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Extracts ONLY a numeric exit status, POSIX signal name, or POSIX errno code — never error.message or paths. */
export function formatSystemErrorCode(error: unknown): string {
  if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>
    if (typeof record.status === "number" && Number.isInteger(record.status)) {
      return `exit status ${record.status}`
    }
    if (typeof record.signal === "string" && /^SIG[A-Z0-9]+$/.test(record.signal)) {
      return `signal ${record.signal}`
    }
    if (typeof record.code === "string" && /^E[A-Z0-9_]+$/.test(record.code)) {
      return `code ${record.code}`
    }
  }
  return "unknown error"
}

function normalizeTty(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/^\/dev\//, "")
  if (!trimmed || trimmed === "?" || trimmed === "??" || trimmed === "-" || trimmed === "(none)") return undefined
  return trimmed
}

function normalizePosixPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length > 1 && trimmed.endsWith("/")) return trimmed.slice(0, -1)
  return trimmed
}

function baseCommName(raw: string): string {
  const stripped = raw.trim().replace(/^-+/, "")
  return basename(stripped).toLowerCase()
}

export function parsePsProcessList(stdout: string): WarpProcessEntry[] {
  const entries: WarpProcessEntry[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    // Format from `ps -axo pid=,ppid=,tty=,args=`: three non-whitespace columns plus full command line.
    // Using args= alone avoids splitting macOS app names that contain spaces in comm= (e.g. "Control Center").
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line)
    if (!match) {
      throw Object.assign(new Error("ps parse failure"), { code: "EINVAL" })
    }
    const pid = Number(match[1])
    const ppid = Number(match[2])
    const tty = match[3]!
    const args = match[4]!.trim()
    const comm = args.split(/\s+/)[0] ?? args
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || ppid < 0 || !comm) {
      throw Object.assign(new Error("ps parse failure"), { code: "EINVAL" })
    }
    entries.push({ pid, ppid, tty, comm, args })
  }
  if (entries.length === 0) {
    throw Object.assign(new Error("ps empty"), { code: "ENODATA" })
  }
  return entries
}

export function parseLsofCwdOutput(stdout: string, expectedPid: number): string {
  let sawPid = false
  let sawCwdFd = false
  let foundPath: string | undefined
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue
    const tag = rawLine[0]
    const value = rawLine.slice(1)
    if (tag === "p") {
      sawPid = Number(value) === expectedPid
    } else if (tag === "f" && sawPid) {
      sawCwdFd = value === "cwd"
    } else if (tag === "n" && sawPid && sawCwdFd) {
      if (!value.startsWith("/") || /[\x00\r\n]/.test(value)) {
        throw Object.assign(new Error("lsof parse failure"), { code: "EINVAL" })
      }
      foundPath = value
      break
    }
  }
  if (!sawPid || !sawCwdFd || !foundPath) {
    throw Object.assign(new Error("lsof missing cwd"), { code: "ENODATA" })
  }
  return normalizePosixPath(foundPath)
}

function defaultListProcesses(): WarpProcessEntry[] {
  const stdout = execFileSync("ps", ["-axo", "pid=,ppid=,tty=,args="], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
  return parsePsProcessList(stdout)
}

function defaultReadProcessCwd(pid: number): string {
  const stdout = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 256 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
  return parseLsofCwdOutput(stdout, pid)
}

function defaultSendSighup(pid: number): void {
  try {
    process.kill(pid, "SIGHUP")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code !== "ESRCH") throw error
  }
}

function isKnownShellProcess(entry: WarpProcessEntry): boolean {
  const argv0 = entry.args.trim().split(/\s+/)[0] ?? entry.comm
  return KNOWN_SHELL_NAMES.has(baseCommName(entry.comm)) || KNOWN_SHELL_NAMES.has(baseCommName(argv0))
}

/** Warp starts its shells as plain "bash", not as login shells, so our own new tab is known by its parent and terminal. */
export function isShellOnAnotherTty(entry: WarpProcessEntry, ownTty: string | undefined): boolean {
  const tty = normalizeTty(entry.tty)
  if (!tty) return false
  if (ownTty !== undefined && tty === ownTty) return false
  return isKnownShellProcess(entry) && !runsOneCommand(entry)
}

/** `bash -c …` runs one command and ends: never a tab, so never something to close. */
function runsOneCommand(entry: WarpProcessEntry): boolean {
  return /\s-[a-z]*c(?:\s|$)/.test(entry.args)
}

export function isLoginShellWithTty(entry: WarpProcessEntry, ownTty: string | undefined): boolean {
  if (!isShellOnAnotherTty(entry, ownTty)) return false
  const argv0 = entry.args.trim().split(/\s+/)[0] ?? entry.comm
  const isLoginArgv0 = argv0.startsWith("-") || entry.comm.trim().startsWith("-")
  const hasLoginFlag = /\s(-l|--login)(?:\s|$)/.test(entry.args)
  return isLoginArgv0 || hasLoginFlag
}

export function isWarpOwnedShellParent(
  entry: WarpProcessEntry,
  byPid: ReadonlyMap<number, WarpProcessEntry>,
  warpPid: number,
): boolean {
  if (entry.ppid === warpPid) return true
  let cursorPid = entry.ppid
  const seen = new Set<number>([entry.pid])
  for (let hop = 0; hop < 3; hop++) {
    if (cursorPid <= 1 || seen.has(cursorPid)) return false
    seen.add(cursorPid)
    const parent = byPid.get(cursorPid)
    if (!parent) return false
    if (!WARP_SHELL_HOST_COMMS.has(baseCommName(parent.comm))) return false
    if (parent.ppid === warpPid) return true
    cursorPid = parent.ppid
  }
  return false
}

/**
 * Finds our own Warp tab's shell process from a `ps` snapshot: prefers a shell ancestor of `ownPid`
 * owned by `warpPid` (on `ownTty` when known), falling back to a unique Warp-owned shell on `ownTty`.
 */
export function findOwnTabShell(
  list: readonly WarpProcessEntry[],
  ownPid: number,
  warpPid: number,
  ownTty: string | undefined,
): WarpProcessEntry | undefined {
  const byPid = new Map(list.map((entry) => [entry.pid, entry]))
  const seen = new Set<number>()
  let cursor: number | undefined = ownPid
  let ancestorShell: WarpProcessEntry | undefined
  for (let hop = 0; hop < 16 && cursor !== undefined && cursor > 1 && !seen.has(cursor); hop++) {
    seen.add(cursor)
    const row = byPid.get(cursor)
    if (!row) break
    if (
      isKnownShellProcess(row) &&
      isWarpOwnedShellParent(row, byPid, warpPid) &&
      (ownTty === undefined || normalizeTty(row.tty) === ownTty)
    ) {
      ancestorShell = row
    }
    if (row.ppid === warpPid) break
    cursor = row.ppid
  }
  if (ancestorShell) return ancestorShell
  if (ownTty !== undefined) {
    const matches = list.filter(
      (entry) =>
        normalizeTty(entry.tty) === ownTty &&
        isKnownShellProcess(entry) &&
        isWarpOwnedShellParent(entry, byPid, warpPid),
    )
    if (matches.length === 1) return matches[0]
  }
  return undefined
}

export async function readWarpNewTabOsc7(options: WarpNewTabOsc7Options): Promise<AppSemanticReading> {
  const {
    runId,
    warpPid,
    ownPid = process.pid,
    folderParent,
    privateWrite,
    waitCprFence,
    verifyOurTabActive,
    postNewTabKey,
    onStopRun,
    listProcesses = defaultListProcesses,
    readProcessCwd = defaultReadProcessCwd,
    sendSighup = defaultSendSighup,
    makeDirectory = (dir: string) => mkdirSync(dir),
    removeDirectory = (dir: string) => rmdirSync(dir),
    realpath = (path: string) => realpathSync(path),
    hostname = osHostname,
    homedir = osHomedir,
    processCwd = () => process.cwd(),
    now = () => Date.now(),
    sleepMs = sleep,
    appearTimeoutMs = DEFAULT_APPEAR_TIMEOUT_MS,
    controlAppearTimeoutMs = Math.max(appearTimeoutMs, 20_000),
    appearPollIntervalMs = DEFAULT_APPEAR_POLL_MS,
    stabilityConfirmIntervalMs = DEFAULT_STABILITY_CONFIRM_MS,
    cwdReadDelayMs = DEFAULT_CWD_READ_DELAY_MS,
    cwdSettleTimeoutMs = DEFAULT_CWD_SETTLE_TIMEOUT_MS,
    sighupExitTimeoutMs = DEFAULT_SIGHUP_EXIT_TIMEOUT_MS,
    sighupPollIntervalMs = DEFAULT_SIGHUP_POLL_MS,
  } = options

  const safeRealpath = (
    raw: string,
    subject: string,
  ): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string } => {
    try {
      const resolved = normalizePosixPath(realpath(raw))
      if (!resolved.startsWith("/")) {
        return { ok: false, reason: `Resolving ${subject} with realpath failed (code EINVAL); folder is unknown` }
      }
      return { ok: true, path: resolved }
    } catch (error) {
      return {
        ok: false,
        reason: `Resolving ${subject} with realpath failed (${formatSystemErrorCode(error)}); folder is unknown`,
      }
    }
  }

  const machineHost = hostname().trim()
  if (!machineHost || /[\x00-\x20\x7f/\\@:?#]/.test(machineHost)) {
    return {
      status: "invalid",
      reader: "warp-new-tab-osc7",
      reason: "Machine hostname cannot be encoded cleanly in an OSC 7 file URI",
    }
  }

  if (!Number.isInteger(warpPid) || warpPid <= 1) {
    return {
      status: "invalid",
      reader: "warp-new-tab-osc7",
      reason: "Warp new-tab OSC 7 reader requires a verified Warp app PID",
    }
  }

  const ownTty = normalizeTty(options.ownTty)
  const homeRaw = homedir().trim()
  const cwdBeforeRaw = processCwd()
  const nonce = randomUUID().slice(0, 8)
  const made: Array<{ readonly tag: "A" | "B"; readonly dir: string }> = []

  let folderA = ""
  let folderB = ""
  let homeReal = ""
  let cwdBeforeReal = ""
  let rawOwnTabFolder: string | undefined
  let rawStartFolder: string | undefined

  const steps: Record<string, unknown>[] = []
  let attemptedMutation = false
  let allTabsClosedBySighup = true
  let stoppedRunReason: string | undefined

  const detail: Record<string, unknown> = {
    reader: "warp-new-tab-osc7",
    runId,
    nonce,
    steps,
  }

  const makeFolder = (
    tag: "A" | "B",
  ): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string } => {
    const dir = join(folderParent, `warp-osc7-${tag}-${nonce}`)
    try {
      makeDirectory(dir)
      made.push({ tag, dir })
    } catch (error) {
      return { ok: false, reason: `Creating run-owned folder ${tag} failed (${formatSystemErrorCode(error)})` }
    }
    const resolved = safeRealpath(dir, `run-owned folder ${tag}`)
    if (!resolved.ok) return resolved
    if (!/^\/[A-Za-z0-9._/-]*$/.test(resolved.path)) {
      return { ok: false, reason: `Run-owned folder ${tag} cannot be encoded literally in an OSC 7 file URI` }
    }
    return resolved
  }

  const safeListProcesses = async (): Promise<
    { readonly ok: true; readonly list: readonly WarpProcessEntry[] } | { readonly ok: false; readonly reason: string }
  > => {
    try {
      const list = await listProcesses()
      if (!Array.isArray(list) || list.length === 0) {
        return { ok: false, reason: "Process list (ps) failed (code ENODATA); new-tab shell state is unknown" }
      }
      return { ok: true, list }
    } catch (error) {
      return {
        ok: false,
        reason: `Process list (ps) failed (${formatSystemErrorCode(error)}); new-tab shell state is unknown`,
      }
    }
  }

  const safeReadCwd = async (
    pid: number,
    subject: string,
  ): Promise<{ readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string }> => {
    let raw: string
    try {
      raw = await readProcessCwd(pid)
    } catch (error) {
      return {
        ok: false,
        reason: `Reading ${subject} with lsof failed (${formatSystemErrorCode(error)}); folder is unknown`,
      }
    }
    if (!raw || !raw.startsWith("/")) {
      return { ok: false, reason: `Reading ${subject} with lsof failed (code ENODATA); folder is unknown` }
    }
    return safeRealpath(raw, subject)
  }

  const matchesVerifiedNewShell = (
    list: readonly WarpProcessEntry[],
    shell: WarpProcessEntry,
  ): "same" | "gone" | "changed" => {
    const byPid = new Map(list.map((entry) => [entry.pid, entry]))
    const current = byPid.get(shell.pid)
    if (!current) return "gone"
    if (
      current.ppid === shell.ppid &&
      normalizeTty(current.tty) === normalizeTty(shell.tty) &&
      isShellOnAnotherTty(current, ownTty) &&
      isWarpOwnedShellParent(current, byPid, warpPid)
    ) {
      return "same"
    }
    return "changed"
  }

  const matchesOwnShell = (list: readonly WarpProcessEntry[], shell: WarpProcessEntry): boolean => {
    const byPid = new Map(list.map((entry) => [entry.pid, entry]))
    const current = byPid.get(shell.pid)
    if (!current) return false
    return (
      current.ppid === shell.ppid &&
      normalizeTty(current.tty) === normalizeTty(shell.tty) &&
      isKnownShellProcess(current) &&
      isWarpOwnedShellParent(current, byPid, warpPid)
    )
  }

  const readSettledShellCwd = async (
    shell: WarpProcessEntry,
    settleBudgetMs: number,
    subjectLabel: string,
    isNewTabShell: boolean,
  ): Promise<
    | { readonly ok: true; readonly path: string; readonly settleMs: number }
    | { readonly ok: false; readonly reason: string; readonly settleMs: number }
  > => {
    const tSettleStart = now()
    let prevPath: string | undefined
    while (true) {
      const readRes = await safeReadCwd(shell.pid, `${subjectLabel} folder`)
      if (!readRes.ok) {
        return { ok: false, reason: readRes.reason, settleMs: Math.max(0, now() - tSettleStart) }
      }
      if (prevPath !== undefined && readRes.path === prevPath) {
        return { ok: true, path: readRes.path, settleMs: Math.max(0, now() - tSettleStart) }
      }
      prevPath = readRes.path
      if (now() - tSettleStart >= settleBudgetMs) {
        return {
          ok: false,
          reason: `${subjectLabel} folder was still changing after ${settleBudgetMs} ms`,
          settleMs: Math.max(0, now() - tSettleStart),
        }
      }
      if (cwdReadDelayMs > 0) await sleepMs(cwdReadDelayMs)
      const aliveSnap = await safeListProcesses()
      if (!aliveSnap.ok) {
        return { ok: false, reason: aliveSnap.reason, settleMs: Math.max(0, now() - tSettleStart) }
      }
      const stillMatches = isNewTabShell
        ? matchesVerifiedNewShell(aliveSnap.list, shell) === "same"
        : matchesOwnShell(aliveSnap.list, shell)
      if (!stillMatches) {
        return {
          ok: false,
          reason: `${subjectLabel} identity was lost before its folder settled across two reads`,
          settleMs: Math.max(0, now() - tSettleStart),
        }
      }
    }
  }

  type CloseShellResult =
    | { readonly closed: true; readonly exitMs: number }
    | {
        readonly closed: false
        readonly status: "unavailable" | "invalid"
        readonly reason: string
        readonly stopRun: boolean
      }

  const closeVerifiedShell = async (shell: WarpProcessEntry, phase: string): Promise<CloseShellResult> => {
    if (!Number.isInteger(shell.pid) || shell.pid <= 1 || shell.pid === process.pid || shell.pid === warpPid) {
      const reason = `Refused SIGHUP to unsafe PID during ${phase}; stopping the run`
      allTabsClosedBySighup = false
      stoppedRunReason = reason
      onStopRun?.(reason)
      return { closed: false, status: "invalid", reason, stopRun: true }
    }

    // @dev/43 repair 1: right before EVERY SIGHUP (including after a failed folder read), a fresh ps must
    // still prove the exact same pid, parent, tty, still a login shell of our Warp. Gone, changed or unknown:
    // NO signal, Open, no further steps, and stop the run if a tab may be left.
    const preSignalSnap = await safeListProcesses()
    if (!preSignalSnap.ok) {
      const reason = `Fresh ps failed right before SIGHUP during ${phase}; refusing to signal and stopping the run`
      allTabsClosedBySighup = false
      stoppedRunReason = reason
      onStopRun?.(reason)
      return { closed: false, status: "unavailable", reason, stopRun: true }
    }
    const identityState = matchesVerifiedNewShell(preSignalSnap.list, shell)
    if (identityState === "gone") {
      return {
        closed: false,
        status: "unavailable",
        reason: `Verified new Warp shell was already gone before SIGHUP during ${phase}; no signal sent`,
        stopRun: false,
      }
    }
    if (identityState === "changed") {
      const reason = `Verified new Warp shell identity changed before SIGHUP during ${phase}; refusing to signal reused PID and stopping the run`
      allTabsClosedBySighup = false
      stoppedRunReason = reason
      onStopRun?.(reason)
      return { closed: false, status: "unavailable", reason, stopRun: true }
    }

    try {
      await sendSighup(shell.pid)
    } catch (error) {
      const reason = `Sending SIGHUP to verified new Warp shell failed during ${phase} (${formatSystemErrorCode(error)}); stopping the run`
      allTabsClosedBySighup = false
      stoppedRunReason = reason
      onStopRun?.(reason)
      return { closed: false, status: "invalid", reason, stopRun: true }
    }

    // @dev/43 repair 2: any failed ps AFTER the signal counts — even if a later poll sees the shell gone,
    // keep the failure so the step stays Open and no further steps run.
    let psFailureAfterSignal: string | undefined
    const t0 = now()
    while (true) {
      const snap = await safeListProcesses()
      if (!snap.ok) {
        if (psFailureAfterSignal === undefined) {
          psFailureAfterSignal = snap.reason
        }
      } else if (matchesVerifiedNewShell(snap.list, shell) === "gone") {
        if (psFailureAfterSignal !== undefined) {
          return {
            closed: false,
            status: "unavailable",
            reason: `After SIGHUP during ${phase}: ${psFailureAfterSignal}`,
            stopRun: false,
          }
        }
        return { closed: true, exitMs: Math.max(0, now() - t0) }
      }
      if (now() - t0 >= sighupExitTimeoutMs) {
        const reason = `Verified new Warp shell did not exit after SIGHUP during ${phase}; stopping the run`
        allTabsClosedBySighup = false
        stoppedRunReason = reason
        onStopRun?.(reason)
        return { closed: false, status: "invalid", reason, stopRun: true }
      }
      if (sighupPollIntervalMs > 0) await sleepMs(sighupPollIntervalMs)
    }
  }

  type TabStepResult =
    | {
        readonly ok: true
        readonly rawPath: string
        readonly appearMs: number
        readonly settleMs: number
        readonly closeMs: number
        readonly ourTabActive: true
      }
    | { readonly ok: false; readonly status: "unavailable" | "invalid"; readonly reason: string }

  /** After Cmd+T a step that ends without a proved shell may leave a tab in front: no further row of this run. */
  const runNewTabStep = async (
    phase: string,
    minAppearBudgetMs: number,
    minSettleBudgetMs: number,
  ): Promise<TabStepResult> => {
    const posted = { newTabKey: false, shellProved: false }
    const result = await runNewTabStepInner(phase, minAppearBudgetMs, minSettleBudgetMs, posted)
    if (!result.ok && posted.newTabKey && !posted.shellProved) {
      allTabsClosedBySighup = false
      const reason = `${result.reason}; a new Warp tab may be left open, stopping the run`
      stoppedRunReason = reason
      onStopRun?.(reason)
      return { ...result, reason }
    }
    return result
  }

  const runNewTabStepInner = async (
    phase: string,
    minAppearBudgetMs: number,
    minSettleBudgetMs: number,
    posted: { newTabKey: boolean; shellProved: boolean },
  ): Promise<TabStepResult> => {
    // Prove our tab is active before EVERY Cmd+T by sending one harmless letter through
    // the same input route and seeing it arrive in our own program. Doesn't arrive = open, no Cmd+T.
    let active = false
    try {
      active = await verifyOurTabActive()
    } catch (error) {
      steps.push({ phase, ourTabActive: false, outcome: "active-check-failed" })
      return {
        ok: false,
        status: "unavailable",
        reason: `Checking whether our Warp tab is active failed (${formatSystemErrorCode(error)}); refusing Cmd+T`,
      }
    }
    if (!active) {
      steps.push({ phase, ourTabActive: false, outcome: "our-tab-not-active" })
      return {
        ok: false,
        status: "unavailable",
        reason: "Our Warp tab was not active before Cmd+T (harmless letter did not arrive in our program)",
      }
    }

    const beforeSnap = await safeListProcesses()
    if (!beforeSnap.ok) {
      steps.push({ phase, ourTabActive: true, outcome: "ps-failed-before" })
      return { ok: false, status: "unavailable", reason: beforeSnap.reason }
    }
    const beforePids = new Set(beforeSnap.list.map((entry) => entry.pid))

    posted.newTabKey = true
    try {
      await postNewTabKey()
    } catch (error) {
      steps.push({ phase, ourTabActive: true, outcome: "cmd-t-failed" })
      return {
        ok: false,
        status: "unavailable",
        reason: `Posting Cmd+T to our Warp window failed (${formatSystemErrorCode(error)})`,
      }
    }

    const appearBudgetMs = Math.max(
      appearTimeoutMs,
      minAppearBudgetMs > 0 ? minAppearBudgetMs + appearPollIntervalMs : 0,
    )
    const tAppearStart = now()
    let verifiedShell: WarpProcessEntry | undefined
    let appearMs = 0

    const inspectNewShells = (list: readonly WarpProcessEntry[]) => {
      const byPid = new Map(list.map((entry) => [entry.pid, entry]))
      const newShells = list.filter((entry) => !beforePids.has(entry.pid) && isShellOnAnotherTty(entry, ownTty))
      const owned = newShells.filter((entry) => isWarpOwnedShellParent(entry, byPid, warpPid))
      // A starting shell runs short helper shells of its own; only a login shell elsewhere is somebody else's tab.
      const foreign = newShells.filter(
        (entry) => isLoginShellWithTty(entry, ownTty) && !isWarpOwnedShellParent(entry, byPid, warpPid),
      )
      const oneCommand = list.filter(
        (entry) => !beforePids.has(entry.pid) && isKnownShellProcess(entry) && runsOneCommand(entry),
      ).length
      return { owned, foreign, oneCommand }
    }

    while (true) {
      const snap = await safeListProcesses()
      if (!snap.ok) {
        steps.push({ phase, ourTabActive: true, outcome: "ps-failed-poll" })
        return { ok: false, status: "unavailable", reason: snap.reason }
      }
      const { owned, foreign, oneCommand } = inspectNewShells(snap.list)
      if (foreign.length > 0) {
        steps.push({
          phase,
          ourTabActive: true,
          outcome: "foreign-parent",
          ownedCount: owned.length,
          foreignCount: foreign.length,
        })
        return {
          ok: false,
          status: "unavailable",
          reason: "A new login shell appeared under a foreign parent (not our Warp process or its shell host)",
        }
      }
      if (owned.length > 1) {
        steps.push({ phase, ourTabActive: true, outcome: "multiple-shells", ownedCount: owned.length })
        return {
          ok: false,
          status: "unavailable",
          reason: `Expected exactly one new login shell under Warp after Cmd+T, saw ${owned.length}`,
        }
      }
      if (owned.length === 1) {
        const candidate = owned[0]!
        appearMs = Math.max(0, now() - tAppearStart)
        let confirmed = true
        for (let checkIdx = 0; checkIdx < 2; checkIdx++) {
          if (stabilityConfirmIntervalMs > 0) await sleepMs(stabilityConfirmIntervalMs)
          const confirmSnap = await safeListProcesses()
          if (!confirmSnap.ok) {
            steps.push({ phase, ourTabActive: true, outcome: "ps-failed-confirm" })
            return { ok: false, status: "unavailable", reason: confirmSnap.reason }
          }
          const recheck = inspectNewShells(confirmSnap.list)
          if (recheck.foreign.length > 0) {
            steps.push({
              phase,
              ourTabActive: true,
              outcome: "foreign-parent-confirm",
              foreignCount: recheck.foreign.length,
            })
            return {
              ok: false,
              status: "unavailable",
              reason: "A new login shell appeared under a foreign parent while confirming the new Warp tab",
            }
          }
          if (recheck.owned.length > 1) {
            steps.push({
              phase,
              ourTabActive: true,
              outcome: "multiple-shells-confirm",
              ownedCount: recheck.owned.length,
            })
            return {
              ok: false,
              status: "unavailable",
              reason: `More than one new login shell appeared under Warp while confirming the new tab (${recheck.owned.length})`,
            }
          }
          const stillSame = recheck.owned.find(
            (entry) =>
              entry.pid === candidate.pid &&
              entry.ppid === candidate.ppid &&
              normalizeTty(entry.tty) === normalizeTty(candidate.tty),
          )
          if (!stillSame) {
            confirmed = false
            break
          }
        }
        if (!confirmed) {
          steps.push({ phase, ourTabActive: true, outcome: "shell-did-not-persist" })
          return {
            ok: false,
            status: "unavailable",
            reason: "The new Warp login shell did not remain present across two confirmation reads",
          }
        }
        verifiedShell = candidate
        posted.shellProved = true
        break
      }
      if (now() - tAppearStart >= appearBudgetMs) {
        steps.push({ phase, ourTabActive: true, outcome: "no-new-shell", appearBudgetMs, oneCommandShells: oneCommand })
        return {
          ok: false,
          status: "unavailable",
          reason: `No verified new login shell appeared under Warp within ${appearBudgetMs} ms`,
        }
      }
      if (appearPollIntervalMs > 0) await sleepMs(appearPollIntervalMs)
    }

    const settleBudgetMs = Math.max(cwdSettleTimeoutMs, minSettleBudgetMs)
    const settled = await readSettledShellCwd(verifiedShell, settleBudgetMs, "New Warp shell", true)

    const closed = await closeVerifiedShell(verifiedShell, phase)
    if (!closed.closed) {
      steps.push({
        phase,
        ourTabActive: true,
        outcome: closed.stopRun ? "close-stopped-run" : "close-not-verified",
        appearMs,
        settleMs: settled.settleMs,
      })
      const reason = !settled.ok && !closed.stopRun ? `${settled.reason}; ${closed.reason}` : closed.reason
      return { ok: false, status: closed.status, reason }
    }

    if (!settled.ok) {
      steps.push({
        phase,
        ourTabActive: true,
        outcome: "cwd-unsettled-or-lsof-failed",
        appearMs,
        settleMs: settled.settleMs,
        closeMs: closed.exitMs,
      })
      return { ok: false, status: "unavailable", reason: settled.reason }
    }

    return {
      ok: true,
      rawPath: settled.path,
      appearMs,
      settleMs: settled.settleMs,
      closeMs: closed.exitMs,
      ourTabActive: true,
    }
  }

  const sendOscAndFence = async (seq: string, phase: string): Promise<string | undefined> => {
    try {
      await privateWrite(seq)
    } catch (error) {
      return `Writing ${phase} failed (${formatSystemErrorCode(error)})`
    }
    if (waitCprFence) {
      const answered = await waitCprFence()
      if (!answered) {
        return `Warp did not answer CSI 6 n after ${phase}`
      }
    }
    return undefined
  }

  const classifyFolder = (rawPath: string): WarpNewTabFolderLabel => {
    if (rawPath === folderA) return "A"
    if (rawPath === folderB) return "B"
    if (rawStartFolder !== undefined && rawPath === rawStartFolder) return "start folder"
    return "another"
  }

  let reading: AppSemanticReading
  try {
    const homeResolved = homeRaw
      ? safeRealpath(homeRaw, "user home folder")
      : { ok: false as const, reason: "User home folder is empty; home comparison is unknown" }
    const cwdBeforeResolved = homeResolved.ok ? safeRealpath(cwdBeforeRaw, "test program folder") : undefined
    const madeA = cwdBeforeResolved?.ok ? makeFolder("A") : undefined
    const madeB = madeA?.ok ? makeFolder("B") : undefined

    if (!homeResolved.ok) {
      reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: homeResolved.reason, detail }
    } else if (!cwdBeforeResolved || !cwdBeforeResolved.ok) {
      reading = {
        status: "unavailable",
        reader: "warp-new-tab-osc7",
        reason: cwdBeforeResolved ? cwdBeforeResolved.reason : "Resolving test program folder failed (unknown error)",
        detail,
      }
    } else if (!madeA || !madeA.ok) {
      reading = {
        status: "unavailable",
        reader: "warp-new-tab-osc7",
        reason: madeA ? madeA.reason : "Creating run-owned folder A failed (unknown error)",
        detail,
      }
    } else if (!madeB || !madeB.ok) {
      reading = {
        status: "unavailable",
        reader: "warp-new-tab-osc7",
        reason: madeB ? madeB.reason : "Creating run-owned folder B failed (unknown error)",
        detail,
      }
    } else {
      homeReal = homeResolved.path
      cwdBeforeReal = cwdBeforeResolved.path
      folderA = madeA.path
      folderB = madeB.path
      if (
        folderA === folderB ||
        folderA === cwdBeforeReal ||
        folderB === cwdBeforeReal ||
        folderA === homeReal ||
        folderB === homeReal
      ) {
        reading = {
          status: "unavailable",
          reader: "warp-new-tab-osc7",
          reason: "Run-owned OSC 7 folders must differ from each other, from home, and from the test program's folder",
          detail,
        }
      } else {
        // Read our own tab's shell folder via lsof + realpath twice (1 s apart, <= 10 s) before the control.
        const initialSnap = await safeListProcesses()
        if (!initialSnap.ok) {
          reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: initialSnap.reason, detail }
        } else {
          const ownShell = findOwnTabShell(initialSnap.list, ownPid, warpPid, ownTty)
          if (!ownShell) {
            reading = {
              status: "unavailable",
              reader: "warp-new-tab-osc7",
              reason: "Could not identify our own Warp tab's shell in ps; new-tab baseline is unknown",
              detail,
            }
          } else {
            const ownSettled = await readSettledShellCwd(ownShell, cwdSettleTimeoutMs, "Our Warp tab's shell", false)
            if (!ownSettled.ok) {
              reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: ownSettled.reason, detail }
            } else {
              rawOwnTabFolder = ownSettled.path
              const uriA = `file://${machineHost}${pathToFileURL(folderA).pathname}`
              const uriB = `file://${machineHost}${pathToFileURL(folderB).pathname}`

              // 1. Control: new tab without sending any command -> start folder P (home = open).
              const controlStep = await runNewTabStep("control", controlAppearTimeoutMs, 0)
              if (!controlStep.ok) {
                reading = {
                  status: controlStep.status,
                  reader: "warp-new-tab-osc7",
                  reason: controlStep.reason,
                  detail,
                }
              } else if (controlStep.rawPath === homeReal) {
                steps.push({
                  phase: "control",
                  ourTabActive: controlStep.ourTabActive,
                  label: "another",
                  wasHome: true,
                  appearMs: controlStep.appearMs,
                  settleMs: controlStep.settleMs,
                  closeMs: controlStep.closeMs,
                })
                reading = {
                  status: "unavailable",
                  reader: "warp-new-tab-osc7",
                  reason:
                    "Control new tab started in the user's home folder; Warp's default new-tab folder cannot be told apart from home",
                  detail,
                }
              } else if (controlStep.rawPath === folderA || controlStep.rawPath === folderB) {
                steps.push({ phase: "control", ourTabActive: controlStep.ourTabActive, outcome: "matched-test-folder" })
                reading = {
                  status: "unavailable",
                  reader: "warp-new-tab-osc7",
                  reason: "Control new tab started in a run-owned test folder before OSC 7 was sent",
                  detail,
                }
              } else {
                rawStartFolder = controlStep.rawPath
                const sameAsOurTab: "yes" | "no" = rawStartFolder === rawOwnTabFolder ? "yes" : "no"
                detail["same as our tab"] = sameAsOurTab
                const controlAppearMs = controlStep.appearMs
                const controlSettleMs = controlStep.settleMs
                steps.push({
                  phase: "control",
                  ourTabActive: controlStep.ourTabActive,
                  label: "start folder",
                  appearMs: controlAppearMs,
                  settleMs: controlSettleMs,
                  closeMs: controlStep.closeMs,
                })

                // 2. Made-up OSC 7654 with folder A (must leave new tab at start folder).
                const fence7654Err = await sendOscAndFence(`\x1b]7654;${uriA}\x07`, "made-up OSC 7654")
                if (fence7654Err) {
                  reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: fence7654Err, detail }
                } else {
                  const unknownStep = await runNewTabStep("unknown-osc7654", controlAppearMs, controlSettleMs)
                  if (!unknownStep.ok) {
                    reading = {
                      status: unknownStep.status,
                      reader: "warp-new-tab-osc7",
                      reason: unknownStep.reason,
                      detail,
                    }
                  } else {
                    const unknownLabel = classifyFolder(unknownStep.rawPath)
                    steps.push({
                      phase: "unknown-osc7654",
                      ourTabActive: unknownStep.ourTabActive,
                      label: unknownLabel,
                      appearMs: unknownStep.appearMs,
                      settleMs: unknownStep.settleMs,
                      closeMs: unknownStep.closeMs,
                    })

                    // 3. OSC 7 with folder A.
                    attemptedMutation = true
                    const fenceAErr = await sendOscAndFence(`\x1b]7;${uriA}\x07`, "OSC 7 folder A")
                    if (fenceAErr) {
                      reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: fenceAErr, detail }
                    } else {
                      const stepA = await runNewTabStep("osc7-A", controlAppearMs, controlSettleMs)
                      if (!stepA.ok) {
                        reading = { status: stepA.status, reader: "warp-new-tab-osc7", reason: stepA.reason, detail }
                      } else {
                        const labelA = classifyFolder(stepA.rawPath)
                        steps.push({
                          phase: "osc7-A",
                          ourTabActive: stepA.ourTabActive,
                          label: labelA,
                          appearMs: stepA.appearMs,
                          settleMs: stepA.settleMs,
                          closeMs: stepA.closeMs,
                        })

                        // 4. OSC 7 with folder B.
                        const fenceBErr = await sendOscAndFence(`\x1b]7;${uriB}\x07`, "OSC 7 folder B")
                        if (fenceBErr) {
                          reading = { status: "unavailable", reader: "warp-new-tab-osc7", reason: fenceBErr, detail }
                        } else {
                          const stepB = await runNewTabStep("osc7-B", controlAppearMs, controlSettleMs)
                          if (!stepB.ok) {
                            reading = {
                              status: stepB.status,
                              reader: "warp-new-tab-osc7",
                              reason: stepB.reason,
                              detail,
                            }
                          } else {
                            const labelB = classifyFolder(stepB.rawPath)
                            steps.push({
                              phase: "osc7-B",
                              ourTabActive: stepB.ourTabActive,
                              label: labelB,
                              appearMs: stepB.appearMs,
                              settleMs: stepB.settleMs,
                              closeMs: stepB.closeMs,
                            })
                            const cwdAfterResolved = safeRealpath(processCwd(), "test program folder")
                            if (!cwdAfterResolved.ok) {
                              reading = {
                                status: "unavailable",
                                reader: "warp-new-tab-osc7",
                                reason: cwdAfterResolved.reason,
                                detail,
                              }
                            } else {
                              const programFolderUnchanged: "yes" | "no" =
                                cwdAfterResolved.path === cwdBeforeReal ? "yes" : "no"
                              detail.programFolderUnchanged = programFolderUnchanged
                              const allStepsOurTabActive =
                                controlStep.ourTabActive &&
                                unknownStep.ourTabActive &&
                                stepA.ourTabActive &&
                                stepB.ourTabActive
                              reading = {
                                status: "measured",
                                reader: "warp-new-tab-osc7",
                                runId,
                                programFolderUnchanged,
                                sameAsOurTab,
                                control: "start folder",
                                unknown: unknownLabel,
                                targetA: labelA,
                                targetB: labelB,
                                controlShellAppearMs: controlAppearMs,
                                controlCwdSettleMs: controlSettleMs,
                                allStepsOurTabActive,
                                allTabsClosedBySighup,
                                detail,
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  } catch (error) {
    reading = {
      status: "unavailable",
      reader: "warp-new-tab-osc7",
      reason: `Warp new-tab OSC 7 read failed (${formatSystemErrorCode(error)})`,
      detail,
    }
  }

  // Restore OSC 7 back to the original start folder if we mutated it and did not stop the run.
  let restoreError: string | undefined
  if (attemptedMutation && rawStartFolder !== undefined && !stoppedRunReason) {
    try {
      const restoreUri = `file://${machineHost}${pathToFileURL(rawStartFolder).pathname}`
      if (!/[\x00-\x1f\x7f]/u.test(restoreUri)) {
        await privateWrite(`\x1b]7;${restoreUri}\x07`)
      }
    } catch (error) {
      restoreError = `restoring OSC 7 failed (${formatSystemErrorCode(error)})`
    }
  }

  // Remove ONLY the two run-owned folders created for this run.
  const cleanupErrors: string[] = []
  for (const item of [...made].reverse()) {
    try {
      removeDirectory(item.dir)
    } catch (error) {
      cleanupErrors.push(`Removing run-owned folder ${item.tag} failed (${formatSystemErrorCode(error)})`)
    }
  }

  const tailIssues = [restoreError, ...cleanupErrors].filter((s): s is string => Boolean(s))
  if (tailIssues.length > 0) {
    const tail = tailIssues.join("; ")
    if (reading.status === "measured") {
      return {
        status: "invalid",
        reader: "warp-new-tab-osc7",
        reason: `Warp new-tab OSC 7 was read, but ${tail}`,
        detail,
      }
    }
    return {
      status: reading.status,
      reader: "warp-new-tab-osc7",
      reason: `${reading.reason}; then ${tail}`,
      detail,
    }
  }

  return reading
}
