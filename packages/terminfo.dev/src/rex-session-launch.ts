/**
 * The one Rex launcher and stop (#41973, @cto e2a3d54f). Rex runs every session through Rex Server, a long-lived
 * per-user daemon (comm `rex`, ppid 1) that it shares with the operator's own Rex use; Rex.app is only its GUI
 * client. So the owner is two facts, never one: the pty is held by Rex Server, and the window by Rex.app.
 *
 * Measured on codimac, Rex 1.0.0 (2275), 2026-12-09 (S2 census, /hh/var/@dev11/41973-s2-census.md):
 * `new session named <n> running <command line>` starts the command under the chain
 * Rex Server -> /usr/bin/login (rex-login) -> zsh -> command; AppleScript `quit` is accepted and does nothing;
 * `lsof -c "Rex Server"` matches nothing because the comm is `rex`.
 *
 * Measured again on codimac, Rex 1.0.1 over ssh, 2026-12-10 (S3, /hh/var/@dev11/codimac-0045/s3-findings.md):
 * AppleScript's `application "Rex" is running` is false over ssh while Rex runs (Finder too), so the running check
 * asks System Events by bundle id; `show` does not bring Rex to the front over ssh, so System Events does; and
 * `perform "session.close"` unlists the session but leaves its login, shell and command running.
 *
 * Launch follows cmux's initial-command shape (cmux-initial-command-launch.ts): a run-scoped command file that
 * writes a started marker once and binds the receipt run id, refused before any Apple event when the id is not one.
 * It records our command and its shell by pid, parent, tty and start time. Stop closes OUR session by id, then hangs
 * up that command and shell only when the live processes still match all four facts and the shell's login is Rex
 * Server's child (Close Session leaves them running), quits and then SIGTERMs Rex.app only when this run started it,
 * never signals Rex Server or the login, and then proves no process still holds this run's tty; a leak ends the run
 * red by name (@cto 3c21b2b1).
 *
 * This runs only inside a booked window on that Mac: the chief's booking is the exclusion, as for cmux.
 */
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseLstart } from "./disposable-receipt.ts"
import { shellQuote } from "./shell-quote.ts"

/** Rex.app's GUI executable: the process that holds the window (CFBundleIdentifier com.superlogical.rex). */
export const REX_GUI_EXECUTABLE_PATH = "/Applications/Rex.app/Contents/MacOS/Rex"

/** The tail every Rex Server executable path ends with; the comm `ps` and `lsof -c` see is its last segment, `rex`. */
export const REX_SERVER_EXECUTABLE_SUFFIX = "/Rex Server.app/Contents/MacOS/rex"

/** Rex Server's executable under this account's home, as the S2 census measured it. */
export function rexServerExecutablePath(home: string): string {
  return join(
    home,
    "Library",
    "Application Support",
    "com.superlogical.rex",
    "RexServer",
    "Versions",
    "Current",
    `Rex Server.app/Contents/MacOS/rex`,
  )
}

/** The session's name: the run's marker title. It carries the receipt run id, so it names this run and no other. */
export function rexSessionName(runId: string): string {
  return `terminfo-rex-${runId}`
}

/** One live Rex.app process of this account with its `ps -o lstart=` start (UTC epoch seconds). */
export interface RexAppProcess {
  pid: number
  startedAtEpochSeconds: number
}

/** Rex.app's CFBundleIdentifier: how System Events finds it, over ssh too. */
const REX_BUNDLE_ID = "com.superlogical.rex"

/** One process of our session: the four facts stop must find unchanged before it signals it. */
export interface RexSessionProcess {
  pid: number
  ppid: number
  /** The device path, as the started marker records it: /dev/ttys004. */
  tty: string
  /** `ps -o lstart=` in UTC epoch seconds: a reused pid starts at another second. */
  startedAtEpochSeconds: number
}

/** A live process as `ps` reads it now. */
export interface RexProcessFacts extends RexSessionProcess {
  executable: string
}

/** What stop needs and what the owner assertion checks: the two owner facts and the session that binds them. */
export interface RexSessionOwner {
  /** Rex's own id for the session this run created, from its reply to `new session`. */
  sessionId: string
  /** The marker title the session was created with: rexSessionName(runId). */
  sessionName: string
  /** The tty the run's command opened, recorded by the command file itself. */
  tty: string
  /** The pty holder: Rex Server. Shared with the operator; never stopped or signalled. */
  serverPid: number
  serverExecutablePath: string
  /** The window holder: Rex.app's GUI process. */
  ownerPid: number
  executablePath: string
  startedAtEpochSeconds: number
  /** True only when no Rex.app ran before this launch; only then may stop quit or signal it. */
  appLaunchedByRun: boolean
  /** Our command: the started marker's own pid (the serve script after its exec). */
  worker: RexSessionProcess
  /** The shell Rex started our command under: the marker's ppid, whose parent is the session's login. */
  shell: RexSessionProcess
  /** The session's /usr/bin/login, Rex Server's child. Its parentage is checked; it is never signalled. */
  loginPid: number
}

export interface RexSessionLaunch extends RexSessionOwner {
  runId: string
  commandPath: string
  /** The command file's own pid (`$$`), whose parent chain was walked to Rex Server. */
  startedPid: number
  /** The epoch second of the Rex.app census before the session opened. */
  preflightAtEpochSeconds: number
  /** TERM_PROGRAM_VERSION as the session's environment named it at launch: the version the run expects. Rex 1.0.1
   * reports 1.0.1 there while its bundles read 1.0.0, and a capture is labelled by what the terminal reports. */
  sessionVersion: string
}

/** "closed": Rex listed it and no longer does; "absent": Rex never listed it; "app-not-running": no Apple event sent. */
export type RexSessionCloseStatus = "closed" | "absent" | "app-not-running" | "still-listed"

export interface RexLaunchDeps {
  /** Every live Rex.app process of this account; throws when the census itself fails. */
  appProcesses: () => RexAppProcess[]
  /** `tell application "Rex" to new session named <name> running <command line>`: Rex's reply, the session's id and name. */
  newSession: (name: string, commandLine: string) => { id: string; name: string }
  /** Close the session with this id, only if it carries this name; used when a launch fails after it opened one. */
  closeSession: (id: string, name: string) => RexSessionCloseStatus
  sleep: (ms: number) => Promise<void>
  /** Parent pids of `pid`, nearest first, ending at the root of the chain. */
  parentChain: (pid: number) => number[]
  /** `ps -o comm=` of a live pid, or null when it is gone. */
  executableOf: (pid: number) => string | null
  /** pid, ppid, tty, start and executable of a live pid; null when it is gone; a throw when ps itself fails. */
  processFacts: (pid: number) => RexProcessFacts | null
  now: () => number
}

export interface RexStopDeps {
  closeSession: (id: string, name: string) => RexSessionCloseStatus
  /** `tell application "Rex" to quit`, sent only to a Rex.app this run started. */
  quitApp: () => void
  appProcesses: () => RexAppProcess[]
  processFacts: (pid: number) => RexProcessFacts | null
  signal: (pid: number, signal: "SIGTERM" | "SIGHUP") => void
  /** Every pid holding this tty (`lsof -t -- <tty>`); empty when none does, a throw when lsof itself fails. */
  ttyHolders: (tty: string) => number[]
  sleep: (ms: number) => void
}

export interface RexSessionOptions {
  /** The receipt run id: 32 lowercase hex. */
  runId: string
  commandPath: string
  startedMarkerPath: string
  /** The script the session ultimately runs (the probe's serve line). */
  payloadPath: string
  serverExecutable: string
  appExecutable: string
  timeoutMs?: number
}

const KEY_HEADER = "# terminfo-rex-session "
const LOGIN = "/usr/bin/login"

/** The per-run command file: carries the literal run id and the clean-launch marker, and writes its started marker once. */
export function rexCommandFile(opts: { runId: string; startedMarkerPath: string; payloadPath: string }): string {
  return [
    "#!/bin/bash -p",
    `${KEY_HEADER}${opts.runId}`,
    // The session's own TERM_PROGRAM and TERM_PROGRAM_VERSION, read at launch: the version this run expects (#41973).
    `if ! ( set -o noclobber; printf '%s %s %s %s %s\\n' "$$" "$PPID" "$(tty)" "\${TERM_PROGRAM:--}" "\${TERM_PROGRAM_VERSION:--}" > ${shellQuote(opts.startedMarkerPath)} ) 2>/dev/null; then`,
    "  echo 'rex-session-already-started' >&2",
    "  exit 1",
    "fi",
    `TERMINFO_RUN_ID=${shellQuote(opts.runId)}`,
    `TERMINFO_TERM_FEATURES_LAUNCH=${shellQuote(opts.runId)}`,
    "export TERMINFO_RUN_ID TERMINFO_TERM_FEATURES_LAUNCH",
    `exec /bin/bash -p ${shellQuote(opts.payloadPath)}`,
    "",
  ].join("\n")
}

const NEW_SESSION_SCRIPT = [
  "on run argv",
  '  tell application "Rex"',
  "    set s to new session named (item 1 of argv) running (item 2 of argv)",
  "    return (id of s) & linefeed & (name of s)",
  "  end tell",
  "end run",
]

/**
 * Close one session by id, never another: the id must name exactly one listed session with our name, and after
 * `show` and System Events bringing Rex to the front it must be the current session before
 * `perform "session.close"` acts on it. Rex not running sends no Apple event to Rex at all (a `tell` would launch it).
 * The running check and the front both go through System Events by bundle id: over ssh, AppleScript's own
 * `is running` answers false while Rex runs, and `show` alone leaves Rex behind (S3 probes 3-5).
 */
export const REX_CLOSE_SESSION_SCRIPT = [
  "on run argv",
  "  set sid to item 1 of argv",
  "  set sname to item 2 of argv",
  `  tell application "System Events" to set rexUp to exists (first application process whose bundle identifier is "${REX_BUNDLE_ID}")`,
  '  if not rexUp then return "app-not-running"',
  '  tell application "Rex"',
  "    set found to {}",
  "    repeat with s in sessions",
  "      if (id of s) is sid then set end of found to contents of s",
  "    end repeat",
  '    if (count of found) is 0 then return "absent"',
  '    if (count of found) is not 1 then error "rex-session-close: " & (count of found) & " sessions carry id " & sid',
  "    set target to item 1 of found",
  '    if (name of target) is not sname then error "rex-session-close: session " & sid & " is named " & (name of target) & ", not " & sname & "; closing nothing"',
  "    show target",
  "  end tell",
  `  tell application "System Events" to set frontmost of (first application process whose bundle identifier is "${REX_BUNDLE_ID}") to true`,
  "  delay 0.5",
  '  tell application "Rex"',
  '    if (id of current session) is not sid then error "rex-session-close: after show the current session is " & (id of current session) & ", not " & sid & "; closing nothing"',
  '    perform "session.close"',
  "    repeat 50 times",
  "      set listed to 0",
  "      repeat with s in sessions",
  "        if (id of s) is sid then set listed to listed + 1",
  "      end repeat",
  '      if listed is 0 then return "closed"',
  "      delay 0.1",
  "    end repeat",
  '    return "still-listed"',
  "  end tell",
  "end run",
]

function osascript(lines: readonly string[], args: readonly string[], what: string): string {
  const argv = [...lines.flatMap((line) => ["-e", line]), ...args]
  const result = spawnSync("/usr/bin/osascript", argv, { encoding: "utf8", timeout: 30_000 })
  if (result.error || result.status !== 0) {
    throw new Error(
      `${what}: osascript ${result.error ? `could not run (${result.error.message})` : `exited ${String(result.status)}`}: ${String(result.stderr ?? "").trim()}`,
    )
  }
  return String(result.stdout ?? "").trim()
}

function closeSessionByOsascript(id: string, name: string): RexSessionCloseStatus {
  const status = osascript(REX_CLOSE_SESSION_SCRIPT, [id, name], `rex session ${id} close`)
  if (status !== "closed" && status !== "absent" && status !== "app-not-running" && status !== "still-listed") {
    throw new Error(`rex session ${id} close: unexpected reply ${JSON.stringify(status)}`)
  }
  return status
}

/** `LC_ALL=C TZ=UTC ps -o pid=,ppid=,tty=,lstart=,comm= -p <pid>`: null when no such process, a throw on any other shape. */
function readProcessFacts(pid: number): RexProcessFacts | null {
  const result = spawnSync("/bin/ps", ["-o", "pid=,ppid=,tty=,lstart=,comm=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    timeout: 15_000,
  })
  const stdout = String(result.stdout ?? "").trim()
  // ps exits 1 with no rows when the pid is gone.
  if (!result.error && result.status === 1 && stdout === "") return null
  const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(\w{3} \w{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4})\s+(.+)$/.exec(stdout)
  if (result.error || result.status !== 0 || !match) {
    throw new Error(
      `rex process read: /bin/ps -p ${pid} ${result.error ? `could not run (${result.error.message})` : `exited ${String(result.status)}`}: ${JSON.stringify(stdout)} ${String(result.stderr ?? "").trim()}`,
    )
  }
  const [, rawPid, rawPpid, tty, lstart, executable] = match
  return {
    pid: Number(rawPid),
    ppid: Number(rawPpid),
    tty: tty === "??" ? "" : `/dev/${tty}`,
    startedAtEpochSeconds: parseLstart(lstart!.replace(/\s+/g, " ")),
    executable: executable!.trim(),
  }
}

/** Everything but the Rex.app census, which the caller supplies from the one account-process reader. */
export function defaultRexLaunchDeps(): Omit<RexLaunchDeps, "appProcesses"> {
  return {
    processFacts: readProcessFacts,
    newSession: (name, commandLine) => {
      const reply = osascript(NEW_SESSION_SCRIPT, [name, commandLine], "rex new session").split("\n")
      const [id, replyName] = reply
      if (reply.length !== 2 || id === undefined || id.trim() === "" || replyName === undefined) {
        throw new Error(`rex new session: Rex replied ${JSON.stringify(reply.join("\n"))}, not a session id and name`)
      }
      return { id: id.trim(), name: replyName.trim() }
    },
    closeSession: closeSessionByOsascript,
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms)
      }),
    parentChain: (pid) => {
      const chain: number[] = []
      let current = pid
      for (let depth = 0; depth < 128; depth++) {
        const result = spawnSync("/bin/ps", ["-o", "ppid=", "-p", String(current)], { encoding: "utf8" })
        const parent = Number.parseInt(String(result.stdout ?? "").trim(), 10)
        if (!Number.isSafeInteger(parent) || parent <= 0 || parent === current) break
        chain.push(parent)
        current = parent
      }
      return chain
    },
    executableOf: (pid) => {
      const result = spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" })
      const exe = String(result.stdout ?? "").trim()
      return exe === "" ? null : exe
    },
    now: () => Date.now(),
  }
}

/** Everything but the Rex.app census, which the caller supplies from the one account-process reader. */
export function defaultRexStopDeps(): Omit<RexStopDeps, "appProcesses"> {
  return {
    closeSession: closeSessionByOsascript,
    processFacts: readProcessFacts,
    quitApp: () => {
      // Only ever sent while this run's Rex.app is running, so the tell cannot launch a fresh one.
      osascript(['tell application "Rex" to quit'], [], "rex quit")
    },
    signal: (pid, signal) => {
      process.kill(pid, signal)
    },
    ttyHolders: (tty) => {
      // macOS removes a pty's device node once its last holder exits (S3 run 20261210-0124), so a node that is gone
      // is a tty nobody holds; lsof would call it a status error.
      if (!existsSync(tty)) return []
      const result = spawnSync("/usr/sbin/lsof", ["-nP", "-t", "--", tty], { encoding: "utf8", timeout: 15_000 })
      const stdout = String(result.stdout ?? "").trim()
      const stderr = String(result.stderr ?? "").trim()
      // lsof exits 1 with no output when nothing holds the file; any other shape is a failed read, never "free",
      // unless the node went away while lsof read it.
      if (!result.error && result.status === 1 && stdout === "" && stderr === "") return []
      if (result.error || result.status !== 0 || stderr !== "" || !/^[0-9]+(\n[0-9]+)*$/.test(stdout)) {
        if (!result.error && !existsSync(tty)) return []
        throw new Error(
          `rex tty holder read: /usr/sbin/lsof -nP -t -- ${tty} ${result.error ? `could not run (${result.error.message})` : `exited ${String(result.status)}`}: ${JSON.stringify(stdout)} ${stderr}`,
        )
      }
      return stdout.split("\n").map(Number)
    },
    sleep: (ms) => {
      spawnSync("/bin/sleep", [String(ms / 1000)])
    },
  }
}

function parseStartedMarker(
  text: string,
): { pid: number; parent: number; tty: string; program: string; version: string } | null {
  const [rawPid, rawParent, tty, program = "-", version = "-"] = text.trim().split(/\s+/)
  const pid = Number(rawPid)
  const parent = Number(rawParent)
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isSafeInteger(parent) || parent < 1) return null
  if (tty === undefined || !/^\/dev\/tty[A-Za-z0-9._-]+$/.test(tty)) return null
  return { pid, parent, tty, program, version }
}

const SESSION_VERSION = /^\d+(?:\.\d+){1,3}(?:[-+][a-zA-Z0-9.-]+)?$/

/** A session process read live at launch: it must still have the parent and tty the marker and chain name. */
function sessionProcess(
  deps: Pick<RexLaunchDeps, "processFacts">,
  role: string,
  pid: number,
  ppid: number,
  tty: string,
): RexSessionProcess {
  const facts = deps.processFacts(pid)
  if (facts === null) throw new Error(`rex-session-process-gone: the session's ${role} pid ${pid} exited during the launch`)
  if (facts.ppid !== ppid || facts.tty !== tty) {
    throw new Error(
      `rex-session-process-mismatch: the session's ${role} pid ${pid} has parent ${facts.ppid} on ${facts.tty || "no tty"}, not parent ${ppid} on ${tty}`,
    )
  }
  return { pid, ppid, tty, startedAtEpochSeconds: facts.startedAtEpochSeconds }
}

export async function launchRexSession(opts: RexSessionOptions, deps: RexLaunchDeps): Promise<RexSessionLaunch> {
  const timeoutMs = opts.timeoutMs ?? 30_000
  // The session name and the command file carry this id, so it must be the receipt id they are checked against.
  if (!/^[0-9a-f]{32}$/.test(opts.runId)) throw new Error("rex session launch: no receipt run id")
  if (existsSync(opts.startedMarkerPath)) {
    throw new Error(
      `rex-session-already-started: ${opts.startedMarkerPath} already exists before launch; opening no session`,
    )
  }
  const sessionName = rexSessionName(opts.runId)
  const preflightAtEpochSeconds = Math.floor(deps.now() / 1000)
  const before = deps.appProcesses()
  if (before.length > 1) {
    throw new Error(
      `rex-app-ambiguous: ${before.length} ${opts.appExecutable} processes of this account run before the launch (${before.map((row) => `pid ${row.pid}`).join(", ")}); opening no session`,
    )
  }
  writeFileSync(
    opts.commandPath,
    rexCommandFile({ runId: opts.runId, startedMarkerPath: opts.startedMarkerPath, payloadPath: opts.payloadPath }),
    { flag: "wx", mode: 0o700 },
  )
  // As for cmux (#35161): lstart has whole-second resolution, so a Rex.app this open starts must start in a later
  // second than the census that found none.
  if (before.length === 0) {
    const waitMs = (preflightAtEpochSeconds + 1) * 1000 - deps.now()
    if (waitMs > 0) await deps.sleep(waitMs)
  }
  const reply = deps.newSession(sessionName, `/bin/bash -p ${shellQuote(opts.commandPath)}`)
  try {
    if (reply.name !== sessionName) {
      throw new Error(
        `rex-session-name-mismatch: Rex named session ${reply.id} ${JSON.stringify(reply.name)}, not ${sessionName}`,
      )
    }
    const deadline = Date.now() + timeoutMs
    let started: ReturnType<typeof parseStartedMarker> = null
    let markerSeen = false
    while (Date.now() <= deadline) {
      if (existsSync(opts.startedMarkerPath)) {
        markerSeen = true
        // The writer creates the marker before its one printf lands, so an unreadable read is a marker
        // still being written: wait it out like a missing one, and refuse only at the deadline.
        started = parseStartedMarker(readFileSync(opts.startedMarkerPath, "utf8"))
        if (started !== null) break
      }
      await deps.sleep(100)
    }
    if (started === null) {
      throw new Error(
        markerSeen
          ? `rex-session-marker-invalid: ${opts.startedMarkerPath} does not hold "<pid> <ppid> <tty> <TERM_PROGRAM> <TERM_PROGRAM_VERSION>"`
          : `rex-session-not-run: no started marker at ${opts.startedMarkerPath} within ${timeoutMs}ms`,
      )
    }
    if (started.program !== "rex" || !SESSION_VERSION.test(started.version)) {
      throw new Error(
        `rex-session-version-unread: the session named TERM_PROGRAM ${JSON.stringify(started.program)} and TERM_PROGRAM_VERSION ${JSON.stringify(started.version)}, not rex and a version; the run has no version to expect`,
      )
    }
    // The session chain the S2 census measured: Rex Server -> /usr/bin/login (rex-login) -> zsh -> our command.
    const chain = [started.parent, ...deps.parentChain(started.parent)]
    const serverIndex = chain.findIndex((pid) => deps.executableOf(pid) === opts.serverExecutable)
    if (serverIndex === -1) {
      throw new Error(
        `rex-session-parent-mismatch: started pid ${started.pid} (chain ${chain.join(" -> ")}) does not descend from ${opts.serverExecutable}`,
      )
    }
    const serverPid = chain[serverIndex]!
    const belowServer = serverIndex === 0 ? started.pid : chain[serverIndex - 1]!
    const belowExecutable = deps.executableOf(belowServer)
    if (belowExecutable !== LOGIN) {
      throw new Error(
        `rex-session-not-login: the hop under Rex Server pid ${serverPid} is pid ${belowServer} (${String(belowExecutable)}), not ${LOGIN}`,
      )
    }
    // Close Session leaves the command and its shell running (S3), so stop ends them itself; record the four facts it
    // must find unchanged before it may: the command's own, and the shell's under the session's login.
    if (serverIndex !== 2) {
      throw new Error(
        `rex-session-chain-shape: started pid ${started.pid} runs under ${chain.slice(0, serverIndex + 1).join(" -> ")}, not a shell under ${LOGIN} under Rex Server pid ${serverPid}`,
      )
    }
    const loginPid = chain[1]!
    const worker = sessionProcess(deps, "command", started.pid, started.parent, started.tty)
    const shell = sessionProcess(deps, "shell", started.parent, loginPid, started.tty)
    const after = deps.appProcesses()
    const found = after.map((row) => `pid ${row.pid} started ${row.startedAtEpochSeconds}`).join(", ") || "none"
    const [app] = after
    if (app === undefined || after.length !== 1) {
      throw new Error(
        `rex-app-ambiguous: ${after.length} ${opts.appExecutable} processes of this account run after the launch (${found}); exactly one is required`,
      )
    }
    const prior = before[0]
    if (prior !== undefined && (prior.pid !== app.pid || prior.startedAtEpochSeconds !== app.startedAtEpochSeconds)) {
      throw new Error(
        `rex-app-changed: Rex.app was pid ${prior.pid} (started ${prior.startedAtEpochSeconds}) before the launch and is ${found} after it`,
      )
    }
    if (prior === undefined && app.startedAtEpochSeconds <= preflightAtEpochSeconds) {
      throw new Error(
        `rex-app-not-new: pid ${app.pid} started at second ${app.startedAtEpochSeconds}, not after the census second ${preflightAtEpochSeconds} that found no Rex.app`,
      )
    }
    return {
      runId: opts.runId,
      commandPath: opts.commandPath,
      startedPid: started.pid,
      preflightAtEpochSeconds,
      sessionVersion: started.version,
      sessionId: reply.id,
      sessionName,
      tty: started.tty,
      serverPid,
      serverExecutablePath: opts.serverExecutable,
      ownerPid: app.pid,
      executablePath: opts.appExecutable,
      startedAtEpochSeconds: app.startedAtEpochSeconds,
      appLaunchedByRun: prior === undefined,
      worker,
      shell,
      loginPid,
    }
  } catch (error) {
    // Never leave the session this launch opened: close it by id, and say what that did.
    let cleanup: string
    try {
      cleanup = `the session it opened, ${reply.id}, closed: ${deps.closeSession(reply.id, sessionName)}`
    } catch (closeError) {
      cleanup = `the session it opened, ${reply.id}, could NOT be closed: ${closeError instanceof Error ? closeError.message : String(closeError)}`
    }
    // A Rex.app this launch started is not stopped here (no owner was proven), so it is named instead.
    if (before.length === 0) {
      try {
        const started = deps.appProcesses()
        if (started.length > 0) {
          cleanup += `; Rex.app started by this launch and left running: ${started.map((row) => `pid ${row.pid}`).join(", ")}`
        }
      } catch (censusError) {
        cleanup += `; the Rex.app census after the failure failed: ${censusError instanceof Error ? censusError.message : String(censusError)}`
      }
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${message}; session ${reply.id}: ${cleanup}`, { cause: error })
  }
}

type AppEnd = "left-running" | "already-exited" | "quit" | "SIGTERM"

/** Stop Rex.app only when this run started it: quit, a bounded wait, then SIGTERM after rechecking pid and start. */
function stopRexApp(owner: RexSessionOwner, deps: RexStopDeps): AppEnd {
  if (!owner.appLaunchedByRun) return "left-running"
  const live = (stage: string): boolean => {
    const row = deps.appProcesses().find((candidate) => candidate.pid === owner.ownerPid)
    if (row === undefined) return false
    if (row.startedAtEpochSeconds !== owner.startedAtEpochSeconds) {
      throw new Error(
        `rex owner close: pid ${owner.ownerPid} started at ${row.startedAtEpochSeconds}, not the launched Rex.app's ${owner.startedAtEpochSeconds}; not ${stage}`,
      )
    }
    return true
  }
  const waitGone = (ms: number, stage: string): boolean => {
    for (let waited = 0; waited < ms; waited += 100) {
      if (!live(stage)) return true
      deps.sleep(100)
    }
    return !live(stage)
  }
  if (!live("asking it to quit")) return "already-exited"
  // Measured: `quit` is accepted and does nothing; it is still asked first, and SIGTERM follows a bounded wait.
  deps.quitApp()
  if (waitGone(3000, "signaling it")) return "quit"
  deps.signal(owner.ownerPid, "SIGTERM")
  if (waitGone(5000, "waiting for its exit")) return "SIGTERM"
  throw new Error(`rex owner close: Rex.app pid ${owner.ownerPid} survived quit and SIGTERM (5000ms)`)
}

type ProcessEnd = "gone" | "SIGHUP"

/** Each fact of `want` the live process no longer has; empty when it is the same process. */
function changedFacts(live: RexProcessFacts, want: RexSessionProcess): string[] {
  const changed: string[] = []
  if (live.startedAtEpochSeconds !== want.startedAtEpochSeconds) {
    changed.push(`started at ${live.startedAtEpochSeconds}, not ${want.startedAtEpochSeconds} (pid reused)`)
  }
  if (live.ppid !== want.ppid) changed.push(`has parent ${live.ppid}, not ${want.ppid}`)
  if (live.tty !== want.tty) changed.push(`is on ${live.tty || "no tty"}, not ${want.tty}`)
  return changed
}

/**
 * Hang up our command and shell, which Close Session leaves running (Rex 1.0.1, S3). Every live one must still match
 * its pid, parent, tty and start time, and a live shell's login must still be Rex Server's child on our tty; any
 * mismatch signals nothing at all. Rex Server and the login are never signalled.
 */
function hangUpSession(owner: RexSessionOwner, deps: RexStopDeps): { worker: ProcessEnd; shell: ProcessEnd } {
  const refuse = (why: string): never => {
    throw new Error(
      `rex-session-leak: ${why}; signalled no session process (session ${owner.sessionId}, ${owner.tty}; Rex Server pid ${owner.serverPid} untouched)`,
    )
  }
  const roles = [
    ["command", owner.worker],
    ["shell", owner.shell],
  ] as const
  const live = roles.map(([role, want]) => {
    if (want.pid === owner.serverPid || want.pid === owner.loginPid) refuse(`${role} pid ${want.pid} is Rex Server or the login`)
    const facts = deps.processFacts(want.pid)
    if (facts === null) return false
    const changed = changedFacts(facts, want)
    if (changed.length > 0) refuse(`${role} pid ${want.pid} ${changed.join(", ")}`)
    return true
  })
  if (live[1]) {
    const login = deps.processFacts(owner.loginPid)
    if (login === null) refuse(`the shell's login pid ${owner.loginPid} is gone while the shell runs`)
    else if (login.ppid !== owner.serverPid || login.executable !== LOGIN || login.tty !== owner.tty) {
      refuse(
        `the shell's login pid ${owner.loginPid} is ${login.executable} with parent ${login.ppid} on ${login.tty || "no tty"}, not ${LOGIN} under Rex Server pid ${owner.serverPid} on ${owner.tty}`,
      )
    }
  }
  // The command first, so its shell does not outlive it as the tty's last holder.
  roles.forEach(([, want], index) => {
    if (live[index]) deps.signal(want.pid, "SIGHUP")
  })
  return { worker: live[0] ? "SIGHUP" : "gone", shell: live[1] ? "SIGHUP" : "gone" }
}

/**
 * Close this run's session, end its command and shell, stop the Rex.app this run started, and prove the tty is free.
 * Rex Server is never signalled. Every step runs even when an earlier one fails, and any failure, the leak check's
 * included, throws one error naming them all, so a run never ends green with its session left behind.
 */
export function stopRexSession(owner: RexSessionOwner, deps: RexStopDeps): string {
  const errors: string[] = []
  let session: RexSessionCloseStatus | "failed" = "failed"
  try {
    session = deps.closeSession(owner.sessionId, owner.sessionName)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }
  // A measured property of Rex 1.0.1, recorded in the result rather than counted as our failure (@cto 3c21b2b1).
  let closeLeftSessionRunning: boolean | "unread" = "unread"
  let sessionProcesses: { worker: ProcessEnd; shell: ProcessEnd } | "failed" = "failed"
  try {
    closeLeftSessionRunning = deps.processFacts(owner.shell.pid) !== null || deps.processFacts(owner.worker.pid) !== null
    sessionProcesses = hangUpSession(owner, deps)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }
  let ended: AppEnd | "failed" = "failed"
  try {
    ended = stopRexApp(owner, deps)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }
  if (session === "still-listed") {
    errors.push(
      `rex-session-leak: session ${owner.sessionId} (${owner.sessionName}) is still listed by Rex after Close Session; its tty is ${owner.tty}`,
    )
  }
  let holders: number[] | undefined
  try {
    holders = deps.ttyHolders(owner.tty)
    // A hang-up is a request: the session's command, shell and login exit a moment after it. Re-read for up to 10 s
    // before calling it a leak.
    for (let attempt = 0; holders.length > 0 && attempt < 100; attempt += 1) {
      deps.sleep(100)
      holders = deps.ttyHolders(owner.tty)
    }
    if (holders.length > 0) {
      errors.push(
        `rex-session-leak: session ${owner.sessionId} (${owner.sessionName}) still holds ${owner.tty} (pids ${holders.join(", ")}) 10 s after Close Session and the hang-up; Rex Server pid ${owner.serverPid} was not touched`,
      )
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }
  if (errors.length > 0) throw new Error(errors.join("; "))
  return JSON.stringify({
    provider: "rex",
    sessionId: owner.sessionId,
    sessionName: owner.sessionName,
    session,
    closeLeftSessionRunning,
    sessionProcesses,
    tty: owner.tty,
    ttyHolders: holders,
    app: { pid: owner.ownerPid, launchedByRun: owner.appLaunchedByRun, ended },
    server: { pid: owner.serverPid, touched: false },
  })
}
