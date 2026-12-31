/** Exact owned terminal window tests and live GUI process identity. No process runs at module load. */
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { basename } from "node:path"
import { hostname } from "node:os"
import { OwnedCwdReadError, untilAppSemanticRead } from "./app-semantic-state.ts"
import { CENSUS, censusDarwinWindows } from "./darwin-capture.ts"
import { parseLstart } from "./disposable-receipt.ts"
import {
  argvCarriesMarker,
  assertOwnedProcess,
  markerText,
  processCommand,
  processExecutable,
  run,
  tty,
  type OwnedProcess,
  type ProcessMarker,
} from "./owned-process.ts"
import { defaultRexStopDeps, stopRexSession, type RexSessionOwner } from "./rex-session-launch.ts"

/** A window this process launched and can still prove it owns. One authority, one assert, one close. */
export type OwnedTerminalWindow =
  | { provider: "terminal-app"; windowId: number; tty: string }
  | {
      provider: "kitty"
      windowId: number
      tty: string
      kittyPid: number
      /** The exact executable the launch invoked; the live pid must still be that binary. */
      executablePath: string
      /** The run-scoped instance group the launch passed; the live pid must still carry it. */
      instanceGroup: string
    }
  | {
      provider: "cli-process"
      /** The live pid the launch resolved and recorded. Assert and close read this pid and no other. */
      ownerPid: number
      ownerBirth: AccountProcess & {
        rawLstart: string
        observedAt: string
        observedByUid: number
        observedOnHost: string
      }
      tty: string
      /** The GUI owner's realpath, never the CLI shim's. */
      executablePath: string
      /** The run-scoped argv marker the launch passed; the live pid must still carry it. */
      marker: ProcessMarker
    }
  | {
      provider: "iterm2"
      /** The window server (CG) id of the one new layer-0 window the owner pid made; never iTerm's AppleScript id. */
      windowId: number
      /** The session TTY the run script recorded, verified against ps TTY and daemon ancestry. */
      tty: string
      /** The one iTerm2 process of this account after a preflight that found none. */
      ownerPid: number
      executablePath: string
      /** The owner's `ps -o lstart=` start (UTC epoch seconds), strictly later than the preflight read. */
      startedAtEpochSeconds: number
      /** The run-scoped `-suite dev.terminfo.iterm2.<runId>` argv marker; live owner must still carry it (#34080). */
      marker: ProcessMarker
    }
  | {
      /** #35161 (@cto 58097869): cmux's GUI argv carries no marker, so its basis is the sole-instance preflight. */
      provider: "cmux"
      /** The one cmux GUI process of this account: the pid the started surface's parent chain reached. */
      ownerPid: number
      executablePath: string
      /** The owner's `ps -o lstart=` start (UTC epoch seconds), strictly later than the launcher's preflight second. */
      startedAtEpochSeconds: number
      /** The surface TTY the serve script recorded, verified against ps TTY and daemon ancestry. */
      tty: string
    }
  /**
   * #41973 (@cto e2a3d54f): two facts. Rex Server holds the pty (serverPid; shared, never signalled) and Rex.app holds
   * the window (ownerPid, executablePath, startedAtEpochSeconds). The run-named session binds them.
   */
  | ({ provider: "rex" } & RexSessionOwner)

export type TerminalAppWindow = Extract<OwnedTerminalWindow, { provider: "terminal-app" }>
export type KittyWindow = Extract<OwnedTerminalWindow, { provider: "kitty" }>
export type CliProcessWindow = Extract<OwnedTerminalWindow, { provider: "cli-process" }>
export type Iterm2Window = Extract<OwnedTerminalWindow, { provider: "iterm2" }>
export type CmuxWindow = Extract<OwnedTerminalWindow, { provider: "cmux" }>
export type RexWindow = Extract<OwnedTerminalWindow, { provider: "rex" }>

/** The four fields the kitty serve script records, in order. */
export interface KittyIdentity {
  windowId: number
  kittyPid: number
  tty: string
  term: string
}

/** The TTY a launched window recorded for itself, normalized and refused by name when it is unusable.
 * A non-pty shell prints the literal "not a tty"; turning that into "/dev/not a tty" would record a TTY
 * no live window can own. */
export function recordedOwnerTty(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new Error("cli-process launch recorded no TTY in its launched window; refusing to guess the owner's TTY")
  }
  if (trimmed === "not a tty") {
    throw new Error(
      'cli-process launch recorded "not a tty": the serve script did not run in a pty, so the window has no controlling TTY; refusing to fabricate one',
    )
  }
  return tty(trimmed)
}

const positiveInteger = (value: string, name: string): number => {
  const parsed = Number(value)
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`kitty owner identity: ${name} is not a positive integer: ${JSON.stringify(value)}`)
  }
  return parsed
}

/**
 * Parse the record the serve script writes before it execs the daemon: window id, kitty pid, tty, TERM.
 * A stale or foreign record fails here by name; nothing falls back to a guess.
 */
export function parseKittyIdentity(text: string): KittyIdentity {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0)
  if (lines.length !== 4) {
    throw new Error(`kitty owner identity has ${lines.length} non-empty fields, expected 4: ${JSON.stringify(text)}`)
  }
  const [windowId, kittyPid, ttyValue, term] = lines as [string, string, string, string]
  if (!/^\/dev\/[A-Za-z0-9._-]+$/.test(ttyValue)) {
    throw new Error(`kitty owner identity: tty is not a device path: ${JSON.stringify(ttyValue)}`)
  }
  if (!term.startsWith("xterm-kitty")) {
    throw new Error(`kitty owner identity: TERM is not a kitty terminal: ${JSON.stringify(term)}`)
  }
  return {
    windowId: positiveInteger(windowId, "window id"),
    kittyPid: positiveInteger(kittyPid, "kitty pid"),
    tty: ttyValue,
    term,
  }
}

function closeTerminalAppWindowScript(window: TerminalAppWindow): string {
  if (!Number.isSafeInteger(window.windowId) || window.windowId < 1) throw new Error("Invalid owned Terminal window ID")
  const tabTty = tty(window.tty)
  return `tell application "Terminal"
  set matchingWindows to every window whose id is ${window.windowId}
  if (count of matchingWindows) is not 1 then error "owned Terminal window no longer exists uniquely"
  set w to item 1 of matchingWindows
  if (count of tabs of w) is not 1 then error "owned Terminal window has other tabs"
  if (tty of tab 1 of w) is not ${JSON.stringify(tabTty)} then error "owned Terminal tab TTY changed"
  -- Wait up to 5s for the owned tab's process to exit after SIGTERM/stop before issuing close,
  -- so Terminal.app never opens a "terminate running processes?" confirmation sheet (#34080).
  set busyWaited to 0
  repeat while (busy of tab 1 of w) is true and busyWaited < 50
    delay 0.1
    set busyWaited to busyWaited + 1
  end repeat
  close w
  set remaining to count of (every window whose id is ${window.windowId})
  -- A close is a request: run 42560226484 answered 1, still present, and the login shell was alive
  -- afterwards. Re-read for up to 5s before refusing, and keep the zero-match absence requirement.
  set waited to 0
  repeat while remaining is not 0 and waited < 50
    delay 0.1
    set remaining to count of (every window whose id is ${window.windowId})
    set waited to waited + 1
  end repeat
  return remaining
end tell`
}

/** The existing single-PID C-locale/UTC birth reader, shared with Ghostty outer-launch measurement. */
export function readProcessBirth(pid: number): CliProcessWindow["ownerBirth"] {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("Process birth requires a positive PID")
  const observedByUid = process.getuid?.()
  const observedOnHost = hostname()
  if (observedByUid === undefined || !observedOnHost.trim()) {
    throw new Error("Process birth observation context unavailable")
  }
  const result = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5_000,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  })
  if (result.error || result.signal || result.status !== 0) {
    throw new Error(
      `Process birth read failed for pid ${pid}: ${result.error?.message ?? result.stderr ?? result.status}`,
      { cause: result.error },
    )
  }
  const rawLstart = String(result.stdout ?? "")
  return {
    pid,
    rawLstart,
    startedAtEpochSeconds: parseLstart(rawLstart),
    observedAt: new Date().toISOString(),
    observedByUid,
    observedOnHost,
  }
}

function processAlive(pid: number, requireKnownState = false): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (requireKnownState && (error as NodeJS.ErrnoException).code !== "ESRCH") throw error
    return false
  }
}

const kittyMarker = (window: KittyWindow): ProcessMarker => ({ flag: "--instance-group", value: window.instanceGroup })

/** kitty's arm is the shared proof with its run-scoped instance group as the marker. */
export function kittyOwnedProcess(window: KittyWindow): OwnedProcess {
  return {
    ownerPid: window.kittyPid,
    executablePath: window.executablePath,
    basis: { kind: "marker", marker: kittyMarker(window) },
    tty: window.tty,
  }
}

const cliOwnedProcess = (window: CliProcessWindow): OwnedProcess => ({
  ownerPid: window.ownerPid,
  executablePath: window.executablePath,
  basis: { kind: "marker", marker: window.marker },
  tty: window.tty,
})

/** iTerm2's arm combines the shared marker proof (`-suite dev.terminfo.iterm2.<runId>`) with sole-instance + CG window checks (#34080, @cto d43c34cc). */
export const iterm2OwnedProcess = (window: Iterm2Window): OwnedProcess => ({
  ownerPid: window.ownerPid,
  executablePath: window.executablePath,
  basis: { kind: "marker", marker: window.marker },
  tty: window.tty,
})

/** cmux's arm is the shared proof on the sole-instance basis: no argv read (#35161, @cto 58097869). */
export const cmuxOwnedProcess = (window: CmuxWindow): OwnedProcess => ({
  ownerPid: window.ownerPid,
  executablePath: window.executablePath,
  basis: { kind: "sole-instance", preflightAbsent: true },
  tty: window.tty,
})

/** Rex's pty arm: Rex Server on the run-named session basis. Rex.app, the window's process, is checked beside it. */
export const rexOwnedProcess = (window: RexWindow): OwnedProcess => ({
  ownerPid: window.serverPid,
  executablePath: window.serverExecutablePath,
  basis: { kind: "session", name: window.sessionName },
  tty: window.tty,
})

/** One live process of THIS account that runs the named executable, with its start time. */
export interface AccountProcess {
  pid: number
  startedAtEpochSeconds: number
}

const ACCOUNT_PROCESS_ROW =
  /^\s*([0-9]+)\s+((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} [ 1-3]?[0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4})\s+(\S.*)$/

/**
 * Every process of the current account (uid) whose executable realpath is `executablePath`. The listing
 * is restricted to this uid, so another account's process is never read (@cto 11983ea0, condition 4).
 * An unreadable listing or an unparseable row refuses by name; nothing is skipped silently.
 */
export function accountProcessesRunning(executablePath: string, who: string): AccountProcess[] {
  const uid = process.getuid?.()
  if (uid === undefined) throw new Error(`${who} process census needs this account's uid, and this platform has none`)
  const expected = realpathSync(executablePath)
  const args = ["-ww", "-U", String(uid), "-o", "pid=,lstart=,comm="]
  const result = spawnSync("/bin/ps", args, {
    encoding: "utf8",
    timeout: 5_000,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  })
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? (String(result.stderr ?? "").trim() || `exit ${String(result.status)}`)
    throw new Error(`${who} process census: /bin/ps ${args.join(" ")} failed: ${detail}`)
  }
  const found: AccountProcess[] = []
  for (const line of String(result.stdout ?? "").split(/\r?\n/)) {
    if (line.trim() === "") continue
    const [, rawPid, lstart, comm] = ACCOUNT_PROCESS_ROW.exec(line) ?? []
    if (rawPid === undefined || lstart === undefined || comm === undefined) {
      throw new Error(`${who} process census: unparseable ps row ${JSON.stringify(line)}`)
    }
    const command = comm.trim()
    // Only a row naming the same executable file is resolved; every other row is another program.
    if (basename(command) !== basename(expected) || realpathSync(command) !== expected) continue
    found.push({ pid: Number(rawPid), startedAtEpochSeconds: parseLstart(lstart) })
  }
  return found
}

/** The window server's rows, read by the one existing reader (darwin-capture.ts CENSUS); no Apple event. */
export function readDarwinWindowRows(): unknown[] {
  const rows: unknown = JSON.parse(run("/usr/bin/osascript", ["-l", "JavaScript", "-e", CENSUS]).stdout)
  if (!Array.isArray(rows)) throw new Error("Darwin window census returned no window list")
  return rows
}

/** The ids of every layer-0 window `pid` owns in one census read. */
export function layerZeroWindowIds(rows: readonly unknown[], pid: number): number[] {
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") throw new Error("Darwin window census contains a non-object row")
    const { id, ownerPid, layer } = row as Record<string, unknown>
    if (typeof id !== "number" || typeof ownerPid !== "number" || typeof layer !== "number") {
      throw new Error(`Darwin window census row lacks id, owner or layer: ${JSON.stringify(row)}`)
    }
    return ownerPid === pid && layer === 0 ? [id] : []
  })
}

/** The recorded owner as the uid-scoped census sees it now: undefined when it no longer runs that binary. */
function liveSoleOwner(window: Iterm2Window | CmuxWindow | RexWindow): AccountProcess | undefined {
  return accountProcessesRunning(window.executablePath, window.provider).find((row) => row.pid === window.ownerPid)
}

/** The recorded sole-instance owner still runs under this account with the start time the launch recorded. */
function assertUnchangedStart(window: Iterm2Window | CmuxWindow | RexWindow): void {
  const live = liveSoleOwner(window)
  if (live === undefined) {
    throw new Error(
      `${window.provider} owner assertion: recorded pid ${window.ownerPid} no longer runs ${window.executablePath} under this account`,
    )
  }
  if (live.startedAtEpochSeconds !== window.startedAtEpochSeconds) {
    throw new Error(
      `${window.provider} owner assertion: pid ${window.ownerPid} started at ${live.startedAtEpochSeconds}, not the launched owner's ${window.startedAtEpochSeconds}`,
    )
  }
}

/**
 * The shared process proof (pid, binary, daemon TTY, ancestry), the same start time the launch recorded,
 * and the CG window still owned by that pid. Nothing here sends iTerm2 an Apple event.
 */
function assertIterm2Window(window: Iterm2Window, daemonPid: number): void {
  assertOwnedProcess(iterm2OwnedProcess(window), daemonPid, "iterm2")
  assertUnchangedStart(window)
  censusDarwinWindows(readDarwinWindowRows(), window.ownerPid, window.windowId)
}

/**
 * Every live pid that runs `executablePath` and carries the marker as an exact argv token. The `ps` call
 * is `-A`, so it lists every user's processes, not only this account's: matching is by realpath and by an
 * exact argv token, and the fleet Mac runs no other user's marker-carrying processes, so a foreign match
 * would have to reproduce this run's marker value exactly (@cto 50d402239 carry).
 */
export function findOwnerPids(executablePath: string, marker: ProcessMarker): number[] {
  const expected = realpathSync(executablePath)
  const owners: number[] = []
  for (const line of run("/bin/ps", ["-ww", "-A", "-o", "pid=,command="]).stdout.split(/\r?\n/)) {
    const match = /^\s*([0-9]+)\s+(\S.*)$/.exec(line)
    if (match === null) continue
    const rawPid = match[1]
    const command = match[2]
    if (rawPid === undefined || command === undefined) continue
    if (!argvCarriesMarker(command.split(/\s+/), marker)) continue
    const pid = Number(rawPid)
    if (processExecutable(pid, "cli-process") === expected) owners.push(pid)
  }
  return owners
}

/**
 * Resolve the one owner a launch record names, once, right after the daemon registers. Zero live
 * matches means the marker vanished with the shim that carried it; several means the record cannot say
 * which process this run owns. Both are refusals: a guess here would let assert and close act on a
 * process the launch never created.
 */
export function resolveOwnedProcessByMarker(input: {
  executablePath: string
  marker: ProcessMarker
  tty: string
}): CliProcessWindow {
  const owners = findOwnerPids(input.executablePath, input.marker)
  const [onlyOwner] = owners
  if (onlyOwner === undefined) {
    throw new Error(
      `cli-process owner resolution: no live process runs ${input.executablePath} carrying the run-scoped marker ${markerText(input.marker)}`,
    )
  }
  if (owners.length > 1) {
    throw new Error(
      `cli-process owner resolution: ${owners.length} live processes run ${input.executablePath} carrying the run-scoped marker ${markerText(input.marker)}; the owner is ambiguous`,
    )
  }
  return {
    provider: "cli-process",
    ownerPid: onlyOwner,
    ownerBirth: readProcessBirth(onlyOwner),
    executablePath: input.executablePath,
    marker: input.marker,
    tty: input.tty,
  }
}

/** Re-read the recorded owner right before a signal: false when it is gone, a throw when the pid is
 * no longer the launched owner, true when it may be signaled. `stage` ends a refusal's message. */
type OwnerRecheck = (stage: "signaling it" | "escalating to SIGKILL") => boolean

/** The marker arms' recheck: the pid still runs the launched binary and still carries the marker. */
function markerRecheck(
  owned: { ownerPid: number; executablePath: string; ownerBirth?: CliProcessWindow["ownerBirth"] },
  marker: ProcessMarker,
  who: string,
): OwnerRecheck {
  return (stage) => {
    if (who === "cli-process") {
      const birth = owned.ownerBirth
      if (
        !birth ||
        birth.pid !== owned.ownerPid ||
        !Number.isSafeInteger(birth.startedAtEpochSeconds) ||
        !Number.isSafeInteger(birth.observedByUid) ||
        birth.observedByUid < 0 ||
        typeof birth.observedOnHost !== "string" ||
        !birth.observedOnHost.trim() ||
        typeof birth.observedAt !== "string" ||
        !Number.isFinite(Date.parse(birth.observedAt))
      ) {
        throw new Error(`cli-process owner birth evidence invalid for pid ${owned.ownerPid}; not ${stage}`)
      }
      let parsed: number
      try {
        parsed = parseLstart(birth.rawLstart)
      } catch (cause) {
        throw new Error(`cli-process owner birth evidence malformed; not ${stage}`, { cause })
      }
      if (parsed !== birth.startedAtEpochSeconds) {
        throw new Error(`cli-process owner birth raw/epoch disagree; not ${stage}`)
      }
    }
    const liveExecutable = processExecutable(owned.ownerPid, who, who === "cli-process")
    if (liveExecutable === null) return false
    if (liveExecutable !== realpathSync(owned.executablePath)) {
      throw new Error(
        `${who} owner close: pid ${owned.ownerPid} runs ${liveExecutable}, not the launched ${owned.executablePath}; not ${stage}`,
      )
    }
    const argv = processCommand(owned.ownerPid)?.split(/\s+/) ?? []
    if (!argvCarriesMarker(argv, marker)) {
      throw new Error(
        `${who} owner close: pid ${owned.ownerPid} does not carry the launched marker ${markerText(marker)}; not ${stage}`,
      )
    }
    if (who === "cli-process") {
      const liveBirth = readProcessBirth(owned.ownerPid)
      if (liveBirth.startedAtEpochSeconds !== owned.ownerBirth?.startedAtEpochSeconds) {
        throw new Error(`cli-process owner birth changed for pid ${owned.ownerPid}; not ${stage}`)
      }
    }
    return true
  }
}

/** The sole-instance arms' recheck (@cto 11983ea0 condition 3 + @cto d43c34cc): the same pid, binary and start
 * time, read from this account's processes only; iTerm2 also keeps its exact run-scoped `-suite` argv marker,
 * and cmux, whose argv carries none, does not (#35161, @cto 58097869). */
function soleOwnerRecheck(window: Iterm2Window | CmuxWindow): OwnerRecheck {
  return (stage) => {
    const live = liveSoleOwner(window)
    if (live === undefined) return false
    if (live.startedAtEpochSeconds !== window.startedAtEpochSeconds) {
      throw new Error(
        `${window.provider} owner close: pid ${window.ownerPid} started at ${live.startedAtEpochSeconds}, not the launched owner's ${window.startedAtEpochSeconds}; not ${stage}`,
      )
    }
    if (window.provider === "cmux") return true
    const argv = processCommand(window.ownerPid)?.split(/\s+/) ?? []
    if (!argvCarriesMarker(argv, window.marker)) {
      throw new Error(
        `iterm2 owner close: pid ${window.ownerPid} does not carry the launched marker ${markerText(window.marker)}; not ${stage}`,
      )
    }
    return true
  }
}

/**
 * Recheck the recorded owner and signal only it. The pid is never re-resolved: close signals the one
 * process the launch recorded, and refuses when the recheck says it is no longer that owner, so a pid
 * with an observed birth mismatch is refused. Native lstart has whole-second resolution, and a
 * check-to-signal interval remains; this is not an atomic process handle. No process group is involved.
 */
function closeOwnedProcess(
  ownerPid: number,
  who: string,
  recheck: OwnerRecheck,
  requireKnownState = false,
): "already-exited" | "SIGTERM" | "SIGKILL" {
  if (!recheck("signaling it")) return "already-exited"
  process.kill(ownerPid, "SIGTERM")
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!processAlive(ownerPid, requireKnownState)) return "SIGTERM"
    spawnSync("sleep", ["0.1"])
  }
  // SIGTERM is a request, not a guarantee: kitty was measured surviving it for the whole window and
  // exiting only on SIGKILL (run a9710c8a3f4e6abcfd53da1e147d9b4b, 2026-10-19). The pid was verified
  // before SIGTERM, but it may have exited and been REUSED during those 5s, so it is rechecked before
  // escalating. Refuse an observed mismatch before sending that signal.
  if (!recheck("escalating to SIGKILL")) return "SIGTERM"
  process.kill(ownerPid, "SIGKILL")
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!processAlive(ownerPid, requireKnownState)) return "SIGKILL"
    spawnSync("sleep", ["0.1"])
  }
  throw new Error(`${who} owner close: pid ${ownerPid} survived SIGTERM (5000ms) and SIGKILL (5000ms)`)
}

/** After the owner exits, the window server must list no window for its pid. Re-read for up to 5s:
 * the server drops a dead process's windows asynchronously. */
function requireNoWindowsForPid(pid: number, who: string): void {
  let remaining = layerZeroWindowIds(readDarwinWindowRows(), pid)
  for (let attempt = 0; remaining.length > 0 && attempt < 50; attempt += 1) {
    spawnSync("sleep", ["0.1"])
    remaining = layerZeroWindowIds(readDarwinWindowRows(), pid)
  }
  if (remaining.length > 0) {
    throw new Error(
      `${who} owner close: the window server still lists layer-0 windows ${JSON.stringify(remaining)} for pid ${pid} after its exit`,
    )
  }
}

/**
 * cmux's close (#35161, @cto 58097869): recheck and signal the recorded pid, prove this account no longer runs
 * it as cmux and the window server lists no window for it, and return that proof. An owner that already exited
 * is a normal outcome (cmux quits when its last surface ends) and still yields a proof; anything still running
 * is a refusal that names it.
 */
function closeCmuxOwner(window: CmuxWindow): string {
  const ended = closeOwnedProcess(window.ownerPid, "cmux", soleOwnerRecheck(window))
  const still = liveSoleOwner(window)
  if (still !== undefined) {
    throw new Error(
      `cmux owner close: pid ${still.pid} (started ${still.startedAtEpochSeconds}) still runs ${window.executablePath} after close (${ended})`,
    )
  }
  requireNoWindowsForPid(window.ownerPid, "cmux")
  return JSON.stringify({
    provider: "cmux",
    ownerPid: window.ownerPid,
    startedAtEpochSeconds: window.startedAtEpochSeconds,
    ended,
    ownerRunning: false,
    layerZeroWindows: 0,
  })
}

/** Refresh the owner's window assertion before handing the worker a claim. */
export function assertOwnedTerminalWindow(window: OwnedTerminalWindow, daemonPid: number): void {
  switch (window.provider) {
    case "terminal-app": {
      if (!Number.isSafeInteger(daemonPid) || daemonPid < 1) throw new Error("Invalid owned daemon PID")
      if (!Number.isSafeInteger(window.windowId) || window.windowId < 1) {
        throw new Error("Invalid owned Terminal window ID")
      }
      const tabTty = tty(window.tty)
      const preflight = `Terminal.app ownership preflight for ${tabTty}`
      // Verify the process before addressing an Apple event, which can launch an absent app.
      try {
        runningTerminal()
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        throw new Error(`${preflight}: ${reason}. No probes started.`, { cause })
      }
      const { stdout } = run("osascript", [
        "-l",
        "JavaScript",
        "-e",
        TERMINAL_APP_TAB_TITLE_SCRIPT,
        tabTty,
        String(window.windowId),
      ])
      const result = stdout.trim()
      if (result !== "owned") {
        throw new Error(`${preflight}: ${result || "osascript returned no result"}`)
      }
      return
    }
    case "kitty":
      assertOwnedProcess(kittyOwnedProcess(window), daemonPid, "kitty")
      return
    case "cli-process":
      assertOwnedProcess(cliOwnedProcess(window), daemonPid, "cli-process")
      return
    case "iterm2":
      assertIterm2Window(window, daemonPid)
      return
    case "cmux":
      // #35161 (@cto 58097869): pid, binary, daemon TTY and ancestry on the sole-instance basis, then the
      // same start second. There is no CG window id: the capture is by pid, as for kitty and cli-process.
      assertOwnedProcess(cmuxOwnedProcess(window), daemonPid, "cmux")
      assertUnchangedStart(window)
      return
    case "rex":
      // #41973 (@cto e2a3d54f): Rex Server owns the daemon's TTY and ancestry; Rex.app, the window, still runs
      // with the start second the launch recorded. The capture is by Rex.app's pid.
      assertOwnedProcess(rexOwnedProcess(window), daemonPid, "rex")
      assertUnchangedStart(window)
      return
    default: {
      const unreachable: never = window
      throw new Error(`Owned-window assertion has no provider arm: ${JSON.stringify(unreachable)}`)
    }
  }
}

/**
 * 37257 close path (@chief 2026-11-26): a Terminal window whose login shell is still alive answers `close` with its
 * own "Do you want to terminate running processes in this window?" sheet, so the window stays and the run's
 * zero-match obligation fails even though nothing is wrong with the measurement. The sheet is Terminal's own, on the
 * run's own window: this pass finds that window by the recorded id, matches the accessibility window on the window's
 * exact name, presses the sheet's Terminate button through AX (System Events is not permitted on the run host), and the
 * caller then re-reads the id's count until it is zero. Nothing here is a title read or a window observation.
 */
export const TERMINAL_APP_CLOSE_SHEET_SCRIPT = `ObjC.import("AppKit"); ObjC.import("ApplicationServices");
function run(argv) {
  var windowId = Number(argv[0]);
  function attribute(element, name) {
    var ref = Ref();
    var error = Number($.AXUIElementCopyAttributeValue(element, $(name), ref));
    return { error: error, value: error === 0 ? ref[0] : undefined };
  }
  function text(value) {
    if (value === undefined) return null;
    var object = ObjC.castRefToObject(value);
    if (object.isKindOfClass($.NSString)) return ObjC.unwrap(object);
    return null;
  }
  try {
    var app = Application("Terminal");
    if (!app.running()) return JSON.stringify({ status: "no-window", reason: "Terminal is not running" });
    var matches = [];
    for (var w = 0; w < app.windows.length; w++) if (Number(app.windows[w].id()) === windowId) matches.push(app.windows[w]);
    if (matches.length !== 1) return JSON.stringify({ status: "no-window", reason: "the owned window id is not present exactly once" });
    var name = String(matches[0].name());
    if (!Boolean($.AXIsProcessTrusted())) return JSON.stringify({ status: "refused", reason: "osascript is not trusted for Accessibility" });
    var running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.Terminal");
    if (Number(running.count) !== 1) return JSON.stringify({ status: "refused", reason: Number(running.count) + " running Terminal processes" });
    var list = attribute($.AXUIElementCreateApplication(Number(running.objectAtIndex(0).processIdentifier)), "AXWindows");
    if (list.error !== 0) return JSON.stringify({ status: "refused", reason: "AXWindows AXError " + list.error });
    // Terminate ends somebody's program, so it is pressed only when a single window has the owned window's title,
    // here and in Terminal's own list: this list can lack the owned window. Several can have it, or the asking one
    // another title (measured 2026-11-26: candidates 4, sheets 0 while the sheet was on the owned window). Then
    // nothing is pressed, the window stays, and the reply says so.
    var windows = ObjC.castRefToObject(list.value), candidates = 0, sheets = 0, elsewhere = 0, mine = null;
    var observed = [];
    function sheetButtons(win) {
      var children = attribute(win, "AXChildren");
      if (children.error !== 0) return null;
      var kids = ObjC.castRefToObject(children.value), found = { sheets: 0, buttons: [] };
      for (var c = 0; c < Number(kids.count); c++) {
        var kid = kids.objectAtIndex(c);
        if (text(attribute(kid, "AXRole").value) !== "AXSheet") continue;
        found.sheets += 1;
        var sheetChildren = attribute(kid, "AXChildren");
        if (sheetChildren.error !== 0) continue;
        var buttons = ObjC.castRefToObject(sheetChildren.value);
        for (var b = 0; b < Number(buttons.count); b++) {
          var button = buttons.objectAtIndex(b);
          if (text(attribute(button, "AXRole").value) !== "AXButton") continue;
          if (text(attribute(button, "AXTitle").value) !== "Terminate") continue;
          found.buttons.push(button);
        }
      }
      return found;
    }
    function press(found) {
      var count = 0;
      for (var b = 0; b < found.buttons.length; b++) {
        if (Number($.AXUIElementPerformAction(found.buttons[b], $("AXPress"))) === 0) count += 1;
      }
      return count;
    }
    for (var i = 0; i < Number(windows.count); i++) {
      var win = windows.objectAtIndex(i);
      var title = text(attribute(win, "AXTitle").value);
      var found = sheetButtons(win);
      observed.push({ title: title, sheets: found === null ? null : found.sheets });
      if (found === null) continue;
      if (title === name) {
        candidates += 1;
        sheets += found.sheets;
        mine = found;
      } else if (found.buttons.length > 0) {
        elsewhere += 1;
      }
    }
    var named = 0;
    for (var n = 0; n < app.windows.length; n++) {
      var other = null;
      try { other = app.windows[n].name(); } catch (unread) {}
      if (typeof other !== "string" || other === name) named += 1;
    }
    var pressed = candidates === 1 && named === 1 ? press(mine) : 0;
    return JSON.stringify({
      status: pressed > 0 ? "pressed" : candidates === 0 && elsewhere === 0 ? "no-window" : sheets === 0 && elsewhere === 0 ? "no-sheet" : "no-terminate",
      candidates: candidates,
      sheets: sheets,
      pressed: pressed,
      elsewhere: elsewhere,
      named: named,
      windows: observed,
    });
  } catch (error) {
    return JSON.stringify({ status: "refused", reason: "the dismissal raised", message: String(error && error.message ? error.message : error) });
  }
}`

/** Close one window by its recorded id; returns how many it asked Terminal to close. */
export const TERMINAL_APP_CLOSE_SCRIPT = `function run(argv) {
  var windowId = Number(argv[0]);
  var app = Application("Terminal");
  if (!app.running()) return "0";
  var closed = 0;
  for (var w = 0; w < app.windows.length; w++) {
    var id;
    try { id = Number(app.windows[w].id()); } catch (error) {
      if (/-(1719|1728)\\b/.test(String(error && error.message ? error.message : error))) continue;
      throw error;
    }
    if (id !== windowId) continue;
    try {
      if (typeof app.windows.byId === "function") app.windows.byId(windowId).close();
      else app.windows[w].close();
      closed += 1;
    } catch (error) {
      if (/-(1719|1728)\\b/.test(String(error && error.message ? error.message : error))) continue;
      throw error;
    }
  }
  return String(closed);
}`

/** Ask Terminal to close every window with one recorded id; a count, never an absence claim. */
export function closeTerminalAppWindows(windowId: number, run: TerminalAppCloseRun = defaultCloseRun): number {
  if (!Number.isSafeInteger(windowId) || windowId < 1) throw new Error("Terminal.app window close: invalid window id")
  const result = run(TERMINAL_APP_CLOSE_SCRIPT, [String(windowId)])
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Terminal.app window close: osascript ${result.error ? "could not start" : `exit ${String(result.status)}`}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  const text = result.stdout.trim()
  if (!/^[0-9]+$/.test(text)) throw new Error(`Terminal.app window close: not a count: ${result.stdout}`)
  return Number(text)
}

/**
 * A Terminal window whose tab has already gone (tabs = 0, measured 2026-11-26) is invisible to AX and AppleScript's
 * `close` silently ignores it. Activate Terminal, re-find the recorded window by id after activation (never reuse a
 * pre-activate positional index, which can land on a neighbour window when the list shrinks), front it by id, and
 * close it with the Window menu's own shortcut; the front-window id is re-read before the keystroke so a vanished
 * window cannot close another one. Only gone-window errors (-1719, -1728) become absent; any other error throws.
 */
export const TERMINAL_APP_FORCE_CLOSE_SCRIPT = `function run(argv) {
  var windowId = Number(argv[0]);
  var app = Application("Terminal");
  if (!app.running()) return JSON.stringify({ status: "absent", reason: "Terminal is not running" });
  function goneError(error) {
    var text = String(error && error.message ? error.message : error);
    var match = /-(1719|1728)\\b/.exec(text);
    return match ? { code: "-" + match[1], text: text } : null;
  }
  function findUnique() {
    var present = 0, found = null;
    for (var w = 0; w < app.windows.length; w++) {
      var win = app.windows[w];
      var id;
      try { id = Number(win.id()); } catch (error) {
        if (goneError(error) !== null) continue;
        throw error;
      }
      if (id !== windowId) continue;
      present += 1;
      found = win;
    }
    return { present: present, win: found };
  }
  function windowById(found) {
    return typeof app.windows.byId === "function" ? app.windows.byId(windowId) : found;
  }
  var before = findUnique();
  if (before.present !== 1) return JSON.stringify({ status: "absent", reason: "the owned window id is not present exactly once" });
  var tabs;
  try {
    tabs = Number(windowById(before.win).tabs.length);
  } catch (error) {
    var goneTabs = goneError(error);
    if (goneTabs !== null) {
      return JSON.stringify({ status: "absent", reason: "owned window gone before activate (" + goneTabs.code + "): " + goneTabs.text });
    }
    throw error;
  }
  app.activate();
  var after = findUnique();
  if (after.present !== 1) {
    return JSON.stringify({ status: "absent", reason: "the owned window id disappeared after activate", tabs: tabs });
  }
  try {
    windowById(after.win).index.set(1);
  } catch (error) {
    var goneIndex = goneError(error);
    if (goneIndex !== null) {
      return JSON.stringify({ status: "absent", reason: "owned window gone while fronting (" + goneIndex.code + "): " + goneIndex.text, tabs: tabs });
    }
    throw error;
  }
  if (!Boolean(app.frontmost())) return JSON.stringify({ status: "absent", reason: "Terminal is not frontmost yet", tabs: tabs });
  var frontId;
  try {
    frontId = Number(app.windows[0].id());
  } catch (error) {
    var goneFront = goneError(error);
    if (goneFront !== null) {
      return JSON.stringify({ status: "absent", reason: "owned window gone before keystroke (" + goneFront.code + "): " + goneFront.text, tabs: tabs });
    }
    throw error;
  }
  if (frontId !== windowId) {
    return JSON.stringify({ status: "absent", reason: "the owned window did not come to the front", tabs: tabs });
  }
  Application("System Events").keystroke("w", { using: "command down" });
  return JSON.stringify({ status: "pressed", tabs: tabs });
}`

export type TerminalAppForceCloseReply =
  | { status: "pressed"; tabs: number }
  | { status: "absent"; reason: string; tabs?: number }

/** Force one recorded window shut; a reply, never an absence claim (the caller still counts the id). */
export function forceCloseTerminalAppWindow(
  windowId: number,
  run: TerminalAppCloseRun = defaultCloseRun,
): TerminalAppForceCloseReply {
  if (!Number.isSafeInteger(windowId) || windowId < 1) {
    throw new Error("Terminal.app window force close: invalid window id")
  }
  const result = run(TERMINAL_APP_FORCE_CLOSE_SCRIPT, [String(windowId)])
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Terminal.app window force close: osascript ${result.error ? "could not start" : `exit ${String(result.status)}`}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  let reply: Record<string, unknown>
  try {
    reply = JSON.parse(result.stdout) as Record<string, unknown>
  } catch {
    throw new Error(`Terminal.app window force close: stdout was not JSON: ${result.stdout}`)
  }
  const ok =
    reply !== null && (reply.status === "pressed" || (reply.status === "absent" && typeof reply.reason === "string"))
  if (!ok) throw new Error(`Terminal.app window force close: the reply had no known shape: ${result.stdout}`)
  return reply as TerminalAppForceCloseReply
}

/** Count the windows with one recorded id; zero is the only success, and Terminal being gone is zero. */
export const TERMINAL_APP_WINDOW_COUNT_SCRIPT = `function run(argv) {
  var windowId = Number(argv[0]);
  var app = Application("Terminal");
  if (!app.running()) return "0";
  var count = 0;
  for (var w = 0; w < app.windows.length; w++) {
    var id;
    try { id = Number(app.windows[w].id()); } catch (error) {
      if (/-(1719|1728)\\b/.test(String(error && error.message ? error.message : error))) continue;
      throw error;
    }
    if (id === windowId) count += 1;
  }
  return String(count);
}`

export type TerminalAppCloseSheetReply =
  | { status: "pressed"; candidates: number; sheets: number; pressed: number }
  | {
      status: "no-window" | "no-sheet" | "no-terminate"
      candidates: number
      sheets: number
      pressed: number
      reason?: string
    }
  | { status: "refused"; reason: string; message?: string }

/** One JXA osascript run of a close-path script; the default spawns /usr/bin/osascript with a 10 s kill. */
export type TerminalAppCloseRun = (
  script: string,
  argv: readonly string[],
) => { stdout: string; stderr: string; status: number | null; error?: Error }

const defaultCloseRun: TerminalAppCloseRun = (script, argv) => {
  const result = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, ...argv], {
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
  })
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    status: result.status,
    ...(result.error !== undefined && { error: result.error }),
  }
}

/** Press the owned window's own close sheet, if it has one; anything but a press is reported by name. */
export function dismissTerminalAppCloseSheet(
  windowId: number,
  run: TerminalAppCloseRun = defaultCloseRun,
): TerminalAppCloseSheetReply {
  if (!Number.isSafeInteger(windowId) || windowId < 1) throw new Error("Terminal.app close sheet: invalid window id")
  const result = run(TERMINAL_APP_CLOSE_SHEET_SCRIPT, [String(windowId)])
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Terminal.app close sheet: osascript ${result.error ? "could not start" : `exit ${String(result.status)}`}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  const reply = JSON.parse(result.stdout) as Record<string, unknown>
  const ok =
    typeof reply === "object" &&
    reply !== null &&
    (reply.status === "pressed" ||
      reply.status === "no-window" ||
      reply.status === "no-sheet" ||
      reply.status === "no-terminate" ||
      reply.status === "refused")
  if (!ok) throw new Error(`Terminal.app close sheet: the reply had no known shape: ${result.stdout}`)
  return reply as TerminalAppCloseSheetReply
}

/** How many Terminal windows carry one recorded id; a missing or unreadable count is a thrown failure. */
export function countTerminalAppWindows(windowId: number, run: TerminalAppCloseRun = defaultCloseRun): number {
  if (!Number.isSafeInteger(windowId) || windowId < 1) throw new Error("Terminal.app window count: invalid window id")
  const result = run(TERMINAL_APP_WINDOW_COUNT_SCRIPT, [String(windowId)])
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Terminal.app window count: osascript ${result.error ? "could not start" : `exit ${String(result.status)}`}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  const text = result.stdout.trim()
  if (!/^[0-9]+$/.test(text)) throw new Error(`Terminal.app window count: not a count: ${result.stdout}`)
  return Number(text)
}

/** Recheck and close atomically in the same operation: AppleScript closes Terminal; kitty, cli-process, iTerm2
 * and cmux signal their recorded pid, and iTerm2 and cmux then prove the window server lists none of its
 * windows; Terminal and cmux return that proof. */
export function closeOwnedTerminalWindow(window: OwnedTerminalWindow): string | void {
  switch (window.provider) {
    case "terminal-app": {
      const argv = ["-e", closeTerminalAppWindowScript(window)]
      const result = spawnSync("osascript", argv, { encoding: "utf8", timeout: 15_000 })
      const trace: Record<string, unknown> = {
        windowId: window.windowId,
        tty: window.tty,
        command: "osascript",
        argv,
        status: result.status,
        stdout: String(result.stdout ?? ""),
        stderr: String(result.stderr ?? ""),
        ...(result.error && { error: result.error.message }),
      }
      if (result.error || result.status !== 0) {
        throw Object.assign(new Error("Owned Terminal window close and zero-match absence could not be proved"), {
          name: "CaptureRestoreFailed",
          captureCommand: trace,
        })
      }
      const trimmed = String(trace.stdout).trim()
      if (!/^[0-9]+$/.test(trimmed)) {
        throw Object.assign(new Error("Owned Terminal window close and zero-match absence could not be proved"), {
          name: "CaptureRestoreFailed",
          captureCommand: trace,
        })
      }
      if (trimmed !== "0") {
        // 37257: the window stayed because Terminal put up its own "terminate running processes?" sheet for a
        // still-live process. Terminate ends one process per round (the serve script, then the login shell), and the
        // window still has to be closed again afterwards, so close and dismiss repeat until the id's count is zero.
        const rounds: Array<Record<string, unknown>> = []
        trace.rounds = rounds
        let remaining = 0
        let refused: string | undefined
        try {
          remaining = countTerminalAppWindows(window.windowId)
          for (let round = 0; remaining !== 0 && round < 5 && refused === undefined; round += 1) {
            const closed = closeTerminalAppWindows(window.windowId)
            // Terminal raises the sheet a moment after close returns; poll it before deciding there is none.
            let dismissal = dismissTerminalAppCloseSheet(window.windowId)
            for (let attempt = 0; dismissal.status === "no-sheet" && attempt < 10; attempt += 1) {
              spawnSync("sleep", ["0.2"])
              dismissal = dismissTerminalAppCloseSheet(window.windowId)
            }
            const entry: Record<string, unknown> = { closed, dismissal }
            rounds.push(entry)
            if (dismissal.status === "refused") refused = dismissal.reason
            // A tab that has already gone leaves a window AppleScript's close ignores and AX cannot see at all — the
            // measured reply is status no-window with candidates 0 against the idle windows — so no sheet can appear.
            // Re-count by id first: if the ordinary close already removed the window, do not activate Terminal or press
            // Cmd-W; absent from force-close never counts as closed without a zero window-list count afterwards.
            if (dismissal.status === "no-sheet" || dismissal.status === "no-window") {
              remaining = countTerminalAppWindows(window.windowId)
              entry.remainingBeforeForce = remaining
              if (remaining === 0) break
              const forced = forceCloseTerminalAppWindow(window.windowId)
              entry.forced = forced
              trace.forced = forced
            }
            for (let attempt = 0; remaining !== 0 && attempt < 30; attempt += 1) {
              spawnSync("sleep", ["0.1"])
              remaining = countTerminalAppWindows(window.windowId)
            }
          }
          trace.remainingAfterDismissal = remaining
        } catch (error) {
          trace.remainingAfterDismissal = remaining
          const message = error instanceof Error ? error.message : String(error)
          throw Object.assign(new Error(message), {
            name: "CaptureRestoreFailed",
            captureCommand: trace,
            cause: error,
          })
        }
        if (refused !== undefined) {
          throw Object.assign(
            new Error(`Owned Terminal window close and zero-match absence could not be proved: ${refused}`),
            { name: "CaptureRestoreFailed", captureCommand: trace },
          )
        }
        if (remaining !== 0) {
          throw Object.assign(
            new Error(
              `Owned Terminal window close and zero-match absence could not be proved: closing and dismissing its sheets left the window id listed (rounds ${JSON.stringify(trace.rounds)})`,
            ),
            { name: "CaptureRestoreFailed", captureCommand: trace },
          )
        }
      }
      return JSON.stringify({ ...trace, remaining: 0 })
    }
    case "kitty": {
      closeOwnedProcess(
        window.kittyPid,
        "kitty",
        markerRecheck(kittyOwnedProcess(window), kittyMarker(window), "kitty"),
      )
      return
    }
    case "cli-process": {
      closeOwnedProcess(window.ownerPid, "cli-process", markerRecheck(window, window.marker, "cli-process"), true)
      return
    }
    case "iterm2": {
      closeOwnedProcess(window.ownerPid, "iterm2", soleOwnerRecheck(window))
      requireNoWindowsForPid(window.ownerPid, "iterm2")
      return
    }
    case "cmux":
      return closeCmuxOwner(window)
    case "rex":
      // Close our session by id, stop Rex.app only if this run started it, never Rex Server; then the leak check.
      return stopRexSession(window, {
        ...defaultRexStopDeps(),
        appProcesses: () => accountProcessesRunning(window.executablePath, "rex"),
      })
    default: {
      const unreachable: never = window
      throw new Error(`Owned-window close has no provider arm: ${JSON.stringify(unreachable)}`)
    }
  }
}

interface RunningTerminal {
  pid: number
  bundlePath: string
  executablePath: string
}

/** Resolve the current user's sealed Terminal executable even from an SSH login outside the GUI registry. */
export function runningTerminal(): { app: RunningTerminal; raw: string } {
  const uid = process.getuid?.()
  if (uid === undefined) throw new Error("Cannot identify the current user's UID")
  // Darwin pgrep normally skips its ancestors, including Terminal when it launched this worker.
  const terminal = spawnSync("/usr/bin/pgrep", ["-a", "-x", "-U", String(uid), "Terminal"], {
    encoding: "utf8",
    timeout: 15_000,
  })
  if (terminal.status === 1) throw new Error("Terminal is not running for this user")
  if (terminal.error || terminal.status !== 0) {
    const reason = terminal.error?.message ?? (terminal.stderr?.trim() || terminal.signal || `exit ${terminal.status}`)
    throw new Error(`Terminal process lookup failed: ${reason}`)
  }
  const pidLines = terminal.stdout.trim().split(/\r?\n/u)
  if (pidLines.length !== 1) {
    throw new Error(`Expected exactly one running Terminal process for this user, found ${pidLines.length}`)
  }
  const pid = Number(pidLines[0])
  if (!/^[1-9]\d*$/u.test(pidLines[0] ?? "") || !Number.isSafeInteger(pid)) {
    throw new Error("Terminal process lookup returned an invalid PID")
  }
  const executablePath = processExecutable(pid, "Terminal.app", true)
  const bundlePath = "/System/Applications/Utilities/Terminal.app"
  if (executablePath !== `${bundlePath}/Contents/MacOS/Terminal`) {
    throw new Error(
      `Terminal PID ${pid} does not resolve to the sealed Terminal.app executable: ${String(executablePath)}`,
    )
  }
  const app = { pid, bundlePath, executablePath }
  return { app, raw: JSON.stringify([app]) }
}

/**
 * 34870 (@cto 34870-terminalapp-cwd-r1): Terminal.app 2.15's working directory as its window's AXDocument, the read
 * 34841's owned run qualified (/hh/var/@dev3/34841/ax-0..6.json: OSC 7 moved it, 633 P left it). One constant JXA
 * script, the TTY and the fence passed as argv, never placed in source. It goes through the Accessibility API
 * itself (ApplicationServices), NOT System Events: a hosted `tell application "System Events"` raises an Automation
 * dialog nobody answers (33821). An untrusted caller gets an AXError number back, never a dialog.
 *
 * The owned tab is the one whose TTY is the run's, alone in its window; the AX window is the single one of
 * Terminal's whose title carries the fence. A window without the fence yet answers fence-pending.
 */
export const TERMINAL_APP_DOCUMENT_SCRIPT = `ObjC.import("AppKit"); ObjC.import("ApplicationServices");
function run(argv) {
  var ttyPath = argv[0], fence = argv[1];
  function reply(value) { return JSON.stringify(value) }
  function attribute(element, name) {
    var ref = Ref();
    var error = Number($.AXUIElementCopyAttributeValue(element, $(name), ref));
    return { error: error, value: error === 0 ? ref[0] : undefined };
  }
  function text(value) {
    var object = ObjC.castRefToObject(value);
    if (object.isKindOfClass($.NSURL)) return ObjC.unwrap(object.absoluteString);
    if (object.isKindOfClass($.NSString)) return ObjC.unwrap(object);
    return null;
  }
  function owned(app) {
    var hits = [];
    for (var w = 0; w < app.windows.length; w++) {
      var tabs = app.windows[w].tabs;
      for (var t = 0; t < tabs.length; t++) if (String(tabs[t].tty()) === ttyPath) hits.push(app.windows[w]);
    }
    return hits;
  }
  try {
    var app = Application("Terminal");
    if (!app.running()) return reply({ status: "refused", phase: "owner", reason: "Terminal is not running" });
    var windows = owned(app);
    if (windows.length !== 1) return reply({ status: "refused", phase: "owner", reason: "the owned TTY is in " + windows.length + " Terminal windows" });
    var win = windows[0], windowId = Number(win.id());
    if (win.tabs.length !== 1) return reply({ status: "refused", phase: "owner", reason: "the owned Terminal window has " + win.tabs.length + " tabs" });
    if (String(win.name()).indexOf(fence) < 0) return reply({ status: "fence-pending", windowId: windowId });
    var running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.Terminal");
    if (Number(running.count) !== 1) return reply({ status: "refused", phase: "owner", reason: Number(running.count) + " running Terminal processes" });
    var trusted = Boolean($.AXIsProcessTrusted());
    var list = attribute($.AXUIElementCreateApplication(Number(running.objectAtIndex(0).processIdentifier)), "AXWindows");
    if (list.error !== 0) return reply({ status: "ax-error", phase: "AXWindows", axError: list.error, trusted: trusted });
    var axWindows = ObjC.castRefToObject(list.value), matches = [];
    for (var i = 0; i < Number(axWindows.count); i++) {
      var title = attribute(axWindows.objectAtIndex(i), "AXTitle");
      if (title.error === 0 && String(text(title.value)).indexOf(fence) >= 0) matches.push(axWindows.objectAtIndex(i));
    }
    if (matches.length !== 1) return reply({ status: "refused", phase: "ax-match", reason: matches.length + " accessibility windows carry the fence", trusted: trusted });
    var roleAttr = attribute(matches[0], "AXRole");
    var axRole = roleAttr.error === 0 ? text(roleAttr.value) : null;
    var document = attribute(matches[0], "AXDocument");
    var uri = null;
    if (document.error === -25212) {
      uri = null;
    } else if (document.error !== 0) {
      return reply({ status: "ax-error", phase: "AXDocument", axError: document.error, trusted: trusted });
    } else {
      uri = text(document.value);
      if (uri === null) return reply({ status: "refused", phase: "AXDocument", reason: "AXDocument is neither a URL nor a string", trusted: trusted });
    }
    var after = owned(app);
    if (after.length !== 1 || Number(after[0].id()) !== windowId || after[0].tabs.length !== 1) {
      return reply({ status: "refused", phase: "owner", reason: "the owned Terminal window changed during the read" });
    }
    return reply({ status: "read", document: uri, windowId: windowId, trusted: trusted, axRole: axRole, axTitleMatched: true });
  } catch (error) {
    return reply({ status: "refused", phase: "script", reason: "the read raised", errorNumber: error && typeof error.errorNumber === "number" ? error.errorNumber : null, message: String(error && error.message ? error.message : error) });
  }
}`

export type TerminalAppDocumentReply =
  | {
      status: "read"
      document: string | null
      windowId: number
      trusted: boolean
      axRole?: string | null
      axTitleMatched?: boolean
    }
  | { status: "fence-pending"; windowId: number }
  | {
      status: "refused"
      phase: string
      reason: string
      trusted?: boolean
      errorNumber?: number | null
      message?: string
    }
  | { status: "ax-error"; phase: string; axError: number; trusted: boolean }

/** One osascript run of the document script; the default spawns /usr/bin/osascript with a 10 s kill. */
export type TerminalAppDocumentRun = (argv: readonly [tty: string, fence: string]) => {
  stdout: string
  stderr: string
  status: number | null
  signal: NodeJS.Signals | null
  error?: Error
}

const defaultDocumentRun: TerminalAppDocumentRun = ([ttyPath, fence]) => {
  const result = spawnSync(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", TERMINAL_APP_DOCUMENT_SCRIPT, ttyPath, fence],
    {
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
    },
  )
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    status: result.status,
    signal: result.signal,
    ...(result.error !== undefined && { error: result.error }),
  }
}

/** Parse one reply; anything that is not one of the four shapes is a failure, never a reading. */
export function readTerminalAppDocument(
  ttyPath: string,
  fence: string,
  run: TerminalAppDocumentRun = defaultDocumentRun,
): TerminalAppDocumentReply {
  if (!/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(ttyPath)) {
    throw new OwnedCwdReadError("owner", "the owned TTY is not a device path", `not a TTY: ${JSON.stringify(ttyPath)}`)
  }
  if (!/^[A-Za-z0-9-]{8,}$/.test(fence)) {
    throw new Error(`Terminal.app fence is not a plain nonce: ${JSON.stringify(fence)}`)
  }
  const result = run([ttyPath, fence])
  if (result.error !== undefined || result.signal !== null || result.status !== 0) {
    const how =
      result.signal !== null
        ? `killed by ${result.signal}`
        : result.error
          ? "could not start"
          : `exit ${String(result.status)}`
    throw new OwnedCwdReadError(
      "osascript",
      `osascript ${how}`,
      `${how}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new OwnedCwdReadError("osascript", "the reply was not JSON", `unparsed reply: ${result.stdout}`)
  }
  const reply = parsed as Record<string, unknown>
  const ok =
    typeof reply === "object" &&
    reply !== null &&
    ((reply.status === "read" &&
      (typeof reply.document === "string" || reply.document === null) &&
      typeof reply.trusted === "boolean") ||
      (reply.status === "fence-pending" && typeof reply.windowId === "number") ||
      (reply.status === "refused" && typeof reply.phase === "string" && typeof reply.reason === "string") ||
      (reply.status === "ax-error" &&
        typeof reply.phase === "string" &&
        Number.isSafeInteger(reply.axError) &&
        typeof reply.trusted === "boolean"))
  if (!ok) throw new OwnedCwdReadError("osascript", "the reply had no known shape", `unknown reply: ${result.stdout}`)
  return reply as TerminalAppDocumentReply
}

/**
 * 37257 (@cto 4dfae597, 2026-11-26): Terminal.app's *tab* title, the value OSC 2 sets. The window's `name` is the
 * app's composition of several settings (directory, custom title, process, geometry) and must never be read as the
 * protocol value -- 28fb8b2e6 removed that read for this app. Terminal's scripting dictionary keeps the tab's own
 * title as `custom title`, separate from the window's composite: the JXA pass below reads exactly that property on
 * the tab whose TTY is the run's -- one owned window, one tab, or a refusal by name.
 * At launch the same lookup checks the recorded window id without reading a title.
 *
 * Measured on codimac 2026-11-26 (macOS 26.7.3, Terminal 2.15): after `ESC ] 2 ; probe-title-abc BEL`,
 * `custom title of tab 1 of window id N` read back `probe-title-abc`, and a second write changed it to
 * `probe-title-def`; at that moment `name of window id N` was `codi — probe-title-def — -zsh — 120x30`. The
 * Accessibility tree is NOT used: a single-tab window exposes no AX tab element at all (AX-MEASUREMENT.md keeps the
 * detail), and reading the composite is exactly what the row forbids. A tab whose `custom title` equals the window
 * composite is refused by name. No fence is written: a title reader must not change the title it reads.
 */
export const TERMINAL_APP_TAB_TITLE_SCRIPT = `function run(argv) {
  var ttyPath = argv[0];
  var expectedWindowId = argv[1];
  function reply(value) {
    if (expectedWindowId === undefined) return JSON.stringify(value);
    return value.message ? value.reason + ": " + value.message : value.reason;
  }
  function text(value) { return value === null || value === undefined ? null : String(value) }
  function owned(app) {
    var ids = app.windows.id();
    var ttys = app.windows.tabs.tty();
    var hits = [];
    for (var w = 0; w < ids.length; w++) {
      var wttys = ttys[w] || [];
      for (var t = 0; t < wttys.length; t++) {
        if (String(wttys[t]) === ttyPath) hits.push({ id: Number(ids[w]), tabIndex: t, tabCount: wttys.length });
      }
    }
    return hits;
  }
  try {
    var app = Application("Terminal");
    if (expectedWindowId === undefined && !app.running()) return reply({ status: "refused", phase: "owner", reason: "Terminal is not running" });
    var hits = owned(app);
    if (hits.length !== 1) return reply({ status: "refused", phase: "owner", reason: "the owned TTY is the TTY of " + hits.length + " Terminal tabs" });
    var hit = hits[0], windowId = hit.id;
    if (hit.tabCount !== 1) return reply({ status: "refused", phase: "owner", reason: "the owned Terminal window has " + hit.tabCount + " tabs" });
    if (expectedWindowId !== undefined) {
      if (windowId !== Number(expectedWindowId)) return reply({ status: "refused", phase: "owner", reason: "the owned TTY belongs to Terminal window " + windowId + ", expected " + expectedWindowId });
      return "owned";
    }
    var win = app.windows.byId(windowId);
    var windowTitle = String(win.name());
    if (windowTitle.length === 0) return reply({ status: "refused", phase: "owner", reason: "the owned Terminal window has an empty name" });
    var custom;
    try {
      custom = text(win.tabs[hit.tabIndex].customTitle());
    } catch (error) {
      return reply({ status: "refused", phase: "custom-title", reason: "the owned tab has no readable custom title", errorNumber: error && typeof error.errorNumber === "number" ? error.errorNumber : null });
    }
    if (custom === null) return reply({ status: "refused", phase: "custom-title", reason: "the owned tab's custom title is not a string" });
    var after = owned(app);
    if (after.length !== 1 || after[0].id !== windowId || after[0].tabCount !== 1) {
      return reply({ status: "refused", phase: "owner", reason: "the owned Terminal window changed during the read" });
    }
    return reply({ status: "read", title: custom, windowTitle: windowTitle, windowId: windowId });
  } catch (error) {
    return reply({ status: "refused", phase: "script", reason: "the read raised", errorNumber: error && typeof error.errorNumber === "number" ? error.errorNumber : null, message: String(error && error.message ? error.message : error) });
  }
}`

export type TerminalAppTabTitleReply =
  | { status: "read"; title: string; windowTitle: string; windowId: number }
  | {
      status: "refused"
      phase: string
      reason: string
      windowTitle?: string
      errorNumber?: number | null
      message?: string
    }

/** One osascript run of the tab-title script; the default spawns /usr/bin/osascript with a 10 s kill. */
export type TerminalAppTabTitleRun = (argv: readonly [tty: string]) => {
  stdout: string
  stderr: string
  status: number | null
  signal: NodeJS.Signals | null
  error?: Error
}

const defaultTabTitleRun: TerminalAppTabTitleRun = ([ttyPath]) => {
  const result = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", TERMINAL_APP_TAB_TITLE_SCRIPT, ttyPath], {
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
  })
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    status: result.status,
    signal: result.signal,
    ...(result.error !== undefined && { error: result.error }),
  }
}

/** Parse one reply; anything that is not one of the two shapes is a failure, never a reading. */
export function readTerminalAppTabTitle(
  ttyPath: string,
  run: TerminalAppTabTitleRun = defaultTabTitleRun,
): TerminalAppTabTitleReply {
  if (!/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(ttyPath)) {
    throw new Error(`Terminal.app tab title read: the owned TTY is not a device path: ${JSON.stringify(ttyPath)}`)
  }
  const result = run([ttyPath])
  if (result.error !== undefined || result.signal !== null || result.status !== 0) {
    const how =
      result.signal !== null
        ? `killed by ${result.signal}`
        : result.error
          ? "could not start"
          : `exit ${String(result.status)}`
    throw new Error(
      `Terminal.app tab title read: osascript ${how}: ${result.stderr.trim() || result.error?.message || ""}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new Error(`Terminal.app tab title read: stdout was not JSON: ${result.stdout}`)
  }
  const reply = parsed as Record<string, unknown>
  const ok =
    typeof reply === "object" &&
    reply !== null &&
    ((reply.status === "read" &&
      typeof reply.title === "string" &&
      typeof reply.windowTitle === "string" &&
      typeof reply.windowId === "number") ||
      (reply.status === "refused" && typeof reply.phase === "string" && typeof reply.reason === "string"))
  if (!ok) throw new Error(`Terminal.app tab title read: the reply had no known shape: ${result.stdout}`)
  return reply as TerminalAppTabTitleReply
}

/**
 * The owned title port for a Terminal.app arm (37257). Every read re-derives the owned tab from the run's TTY and
 * refuses any other number of windows or tabs; `check` re-proves the live owner before and after each native read. A
 * "read" reply whose tab title equals the window composite is refused by name: the protocol value is then not
 * observable through this boundary, and stripping the app's decoration is exactly what the row forbids.
 */
export function createTerminalAppTabTitleReader(options: {
  readonly tty: string
  readonly windowId?: number
  readonly check: () => void
  readonly run?: TerminalAppTabTitleRun
}): () => Promise<string> {
  return () => {
    try {
      options.check()
      const reply = readTerminalAppTabTitle(options.tty, options.run)
      options.check()
      if (reply.status === "refused") {
        throw new Error(`Terminal.app tab title read refused at ${reply.phase}: ${reply.reason}`)
      }
      if (options.windowId !== undefined && reply.windowId !== options.windowId) {
        throw new Error(
          `Terminal.app tab title read: the owned tab is in window ${String(reply.windowId)}, not the measured window ${String(options.windowId)}`,
        )
      }
      if (reply.title === reply.windowTitle) {
        throw new Error(
          "Terminal.app tab title read: the owned tab's custom title is the window's composite, so the protocol value is not observable through this boundary",
        )
      }
      return Promise.resolve(reply.title)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

/**
 * The owned cwd port for readAppSemanticState (34870). Every read, the baseline included, writes its own OSC 2 fence
 * (the phase's marker, or a fresh baseline nonce) and polls the bounded reader until the owned window's name carries
 * it; only then is AXDocument read, so each phase's value is fresh. `check` re-proves the live owner around every
 * native read. Only a "read" reply is a value: every other outcome throws an OwnedCwdReadError naming its phase and
 * error number, with the raw reply kept as the private diagnostic.
 */
export function terminalAppOwnedCwd(options: {
  readonly tty: string
  readonly write: (text: string) => void
  readonly check: () => void
  readonly run?: TerminalAppDocumentRun
}) {
  return async (checkpoint?: { row: number; marker: string }) => {
    const fence = checkpoint?.marker ?? `terminfo-baseline-${randomUUID()}`
    const reads: TerminalAppDocumentReply[] = []
    options.check()
    options.write(`\x1b]2;${fence}\x07`)
    try {
      await untilAppSemanticRead(
        () => {
          options.check()
          const reply = readTerminalAppDocument(options.tty, fence, options.run)
          reads.push(reply)
          options.check()
          return reply.status
        },
        (status) => status !== "fence-pending",
        "Terminal.app title fence",
        [],
      )
    } catch (error) {
      if (error instanceof OwnedCwdReadError) throw error
      if (reads.at(-1)?.status === "fence-pending") {
        throw new OwnedCwdReadError("fence", "the window title never carried the fence", JSON.stringify(reads))
      }
      throw error
    }
    const last = reads.at(-1) as TerminalAppDocumentReply
    if (last.status === "read") {
      if (last.document === null) {
        throw new OwnedCwdReadError(
          "AXDocument",
          `AXError -25212 (process trusted for Accessibility: ${String(last.trusted)})`,
          JSON.stringify(reads),
        )
      }
      return { uri: last.document, detail: { tty: options.tty, fence, reads } }
    }
    if (last.status === "ax-error") {
      throw new OwnedCwdReadError(
        last.phase,
        `AXError ${last.axError} (process trusted for Accessibility: ${String(last.trusted)})`,
        JSON.stringify(reads),
      )
    }
    if (last.status === "refused") {
      const number = last.errorNumber === undefined || last.errorNumber === null ? "" : ` (error ${last.errorNumber})`
      throw new OwnedCwdReadError(last.phase, `${last.reason}${number}`, JSON.stringify(reads))
    }
    throw new Error(`Terminal.app document read ended on ${last.status}`)
  }
}

/**
 * The owned AXDocument reader for Terminal.app OSC 7 (#34529 Piece 21 c). Unlike `terminalAppOwnedCwd` (used by
 * OSC 633 P), an unset baseline (`AXError -25212` / `kAXErrorNoValue`) is returned as `uri: null` rather than
 * throwing, and the same AX window's `axRole` and `axTitleMatched` are returned as the same-run route control.
 */
export function terminalAppOwnedDocument(options: {
  readonly tty: string
  readonly write: (text: string) => void
  readonly check: () => void
  readonly run?: TerminalAppDocumentRun
}) {
  return async (phase: string) => {
    const safePhase = phase.replace(/[^A-Za-z0-9-]/g, "-")
    const fence = `terminfo-osc7-${safePhase}-${randomUUID().slice(0, 8)}`
    const reads: TerminalAppDocumentReply[] = []
    options.check()
    options.write(`\x1b]2;${fence}\x07`)
    try {
      await untilAppSemanticRead(
        () => {
          options.check()
          const reply = readTerminalAppDocument(options.tty, fence, options.run)
          reads.push(reply)
          options.check()
          return reply.status
        },
        (status) => status !== "fence-pending",
        "Terminal.app title fence",
        [],
      )
    } catch (error) {
      if (error instanceof OwnedCwdReadError) throw error
      if (reads.at(-1)?.status === "fence-pending") {
        throw new OwnedCwdReadError("fence", "the window title never carried the fence", JSON.stringify(reads))
      }
      throw error
    }
    const last = reads.at(-1) as TerminalAppDocumentReply
    if (last.status === "read") {
      return {
        uri: last.document,
        windowId: last.windowId,
        trusted: last.trusted,
        axRole: last.axRole ?? null,
        axTitleMatched: last.axTitleMatched === true,
        detail: { tty: options.tty, fence, reads },
      }
    }
    if (last.status === "ax-error") {
      throw new OwnedCwdReadError(
        last.phase,
        `AXError ${last.axError} (process trusted for Accessibility: ${String(last.trusted)})`,
        JSON.stringify(reads),
      )
    }
    if (last.status === "refused") {
      const number = last.errorNumber === undefined || last.errorNumber === null ? "" : ` (error ${last.errorNumber})`
      throw new OwnedCwdReadError(last.phase, `${last.reason}${number}`, JSON.stringify(reads))
    }
    throw new Error(`Terminal.app document read ended on ${last.status}`)
  }
}
