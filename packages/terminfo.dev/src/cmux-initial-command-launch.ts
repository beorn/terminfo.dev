/**
 * The one cmux initial-command launcher (34302, @cto 340f4d9f R1): the only code that writes the
 * `initial-command` key cmux reads from the Ghostty config, called by the measurement workflow and
 * by the admin probe's cmux arm. Starting a process inside a cmux surface is how a probe enters
 * cmux under `automation.socketControlMode = cmuxOnly`: admission is process ancestry, so the
 * surface shell's children are admitted and an ssh-launched process is not.
 *
 * This runs only inside a booked window on that Mac (@cto a620a643): the chief's booking is the
 * exclusion, one run at a time; there is no code-level run slot and this adds none.
 *
 * The config file is the operator's own Ghostty config on the fleet Mac, so the rules are strict:
 * append exactly one line, never rewrite the file; restore by line in the finally path (C1); a key
 * this launcher wrote in an earlier, killed run is recognised by its run-scoped command file,
 * removed, and reported — only a key it cannot recognise refuses (C2); the started pid's parent
 * chain must reach the cmux process before anything is closed (C4).
 */
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { shellQuote } from "./daemon-client.ts"

export interface CmuxLaunchDeps {
  /** Open the app bundle with this run's marker env (`open -a <bundle> --env K=V …`); throws on failure. */
  openApp: (appBundle: string, env: readonly string[]) => void
  /** True when a process of this bundle is running; throws when the check itself fails (#38933). */
  isRunning: (appBundle: string) => boolean
  sleep: (ms: number) => Promise<void>
  /** Parent pids of `pid`, nearest first, ending at the root of the chain. */
  parentChain: (pid: number) => number[]
  /** Executable path of a live pid, or null when it is gone. */
  executableOf: (pid: number) => string | null
  /** The wall clock in ms; the preflight second is read from it. */
  now: () => number
}

export interface CmuxInitialCommandLaunch {
  runId: string
  commandPath: string
  startedPid: number
  /**
   * The cmux GUI pid the started pid's parent chain reached (C4). Required, never optional: the owner is
   * resolved from it, so a launch with no walk result can never become an owner (#35161, @cto 58097869).
   */
  cmuxPid: number
  /**
   * The epoch second of the not-running preflight read; the open waits until the clock is past it, so the
   * one cmux this launch starts has a start second strictly greater (#35161, @cto 58097869).
   */
  preflightAtEpochSeconds: number
  /** True when a stale key from an earlier run by this launcher was removed first (C2). */
  removedStaleKey: boolean
  /** Remove our line from the config: "exact" when the file was otherwise untouched; "removed" when the run created it. */
  restore: () => "exact" | "line-removed" | "removed"
}

export interface CmuxInitialCommandOptions {
  /** The Ghostty config cmux reads (on the fleet Mac: ~/.config/ghostty/config). */
  configPath: string
  appBundle: string
  /** The cmux GUI executable a started pid's parent chain must reach. */
  cmuxExecutable: string
  /** Directory holding this run's command file and started marker (run-scoped). */
  cmuxConfigDir: string
  commandPath: string
  startedMarkerPath: string
  /** The script the surface shell ultimately runs (the probe's serve line). */
  payloadPath: string
  /** The receipt run id: 32 lowercase hex, carried as the clean-launch marker env (#38933). */
  runId: string
  timeoutMs?: number
}

const KEY_HEADER = "# terminfo-cmux-initial-command "

/** The per-run command file: carries the literal run id (R4) and self-invalidates after one start (C2). */
export function cmuxCommandFile(opts: { runId: string; startedMarkerPath: string; payloadPath: string }): string {
  return [
    "#!/bin/bash -p",
    `${KEY_HEADER}${opts.runId}`,
    `if ! ( set -o noclobber; printf '%s %s\\n' "$$" "$PPID" > ${shellQuote(opts.startedMarkerPath)} ) 2>/dev/null; then`,
    "  echo 'cmux-initial-command-already-started' >&2",
    "  exit 1",
    "fi",
    `TERMINFO_RUN_ID=${shellQuote(opts.runId)}`,
    "export TERMINFO_RUN_ID",
    `exec /bin/bash -p ${shellQuote(opts.payloadPath)}`,
    "",
  ].join("\n")
}

function initialCommandLines(content: string): { line: string; command: string }[] {
  const found: { line: string; command: string }[] = []
  for (const line of content.split("\n")) {
    const match = /^initial-command\s*=\s*(.+)$/.exec(line.trim())
    if (match?.[1] !== undefined) found.push({ line, command: match[1].trim() })
  }
  return found
}

/** The command file path a key points at, when it is a `/bin/bash <path>` key like ours. */
function keyBashPath(command: string): string | null {
  const match = /^\/bin\/bash\s+(.+)$/.exec(command)
  if (match?.[1] === undefined) return null
  const raw = match[1].trim()
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replaceAll("'\\''", "'")
  return raw.split(/\s+/)[0] ?? null
}

/**
 * Ours: the file the key names carries this launcher's header (C2 recognition). Nothing else proves it: a
 * file name is shared by anyone, so a key whose file is gone (a crashed run whose run directory was later
 * removed, @agy/1 34302 finding 2) is refused by name and left in place for the operator, never removed on a
 * guess (@cto 7a21b97a). A file that exists but cannot be read is refused the same way (Fail Loud).
 */
export function isOurKey(command: string): boolean {
  const path = keyBashPath(command)
  if (path === null) return false
  if (!existsSync(path)) {
    throw new Error(
      `cmux-initial-command-unproven: the initial-command key names ${path}, which no longer exists, so nothing proves this launcher wrote it; the line is left in place: remove it from the config by hand if it is a crashed run's`,
    )
  }
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    throw new Error(
      `cmux-initial-command-unreadable: the initial-command key names ${path}, which exists but could not be read (${String(error)}); refusing to judge whose key it is`,
    )
  }
  return text.includes(KEY_HEADER)
}

function defaultDeps(): CmuxLaunchDeps {
  return {
    openApp: (appBundle, env) => {
      const result = spawnSync("open", ["-a", appBundle, ...env.flatMap((pair) => ["--env", pair])], {
        encoding: "utf8",
        timeout: 15_000,
      })
      if (result.error || result.status !== 0) {
        throw new Error(`cmux open --env exited ${result.status ?? result.error?.message}; no plain-open fallback`)
      }
    },
    isRunning: (appBundle) => {
      const result = spawnSync("/usr/bin/pgrep", ["-f", "--", `^${appBundle}/Contents/MacOS/`], {
        encoding: "utf8",
        timeout: 5000,
      })
      if (result.status === 0) return true
      if (result.status === 1) return false
      throw new Error(`cmux pgrep before open failed (${result.status ?? result.error?.message})`)
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms)
      }),
    parentChain: (pid) => {
      const chain: number[] = []
      let current = pid
      for (let depth = 0; depth < 128; depth++) {
        const result = spawnSync("ps", ["-o", "ppid=", "-p", String(current)], { encoding: "utf8" })
        const parent = Number.parseInt((result.stdout ?? "").trim(), 10)
        if (!Number.isSafeInteger(parent) || parent <= 0 || parent === current) break
        chain.push(parent)
        current = parent
      }
      return chain
    },
    executableOf: (pid) => {
      const result = spawnSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" })
      const exe = (result.stdout ?? "").trim()
      return exe === "" ? null : exe
    },
    now: () => Date.now(),
  }
}

export async function launchCmuxInitialCommand(
  opts: CmuxInitialCommandOptions,
  deps: CmuxLaunchDeps = defaultDeps(),
): Promise<CmuxInitialCommandLaunch> {
  const timeoutMs = opts.timeoutMs ?? 30_000
  // #38933 (@cto c743635d): the marker env names this run, so the id must be the receipt id it is checked against.
  if (!/^[0-9a-f]{32}$/.test(opts.runId)) throw new Error("cmux clean-launch marker: no receipt run id")
  const prior = existsSync(opts.configPath) ? readFileSync(opts.configPath, "utf8") : null
  let content = prior ?? ""
  let removedStaleKey = false
  for (const key of initialCommandLines(content)) {
    if (!isOurKey(key.command)) {
      throw new Error(
        `cmux-initial-command-foreign: ${opts.configPath} holds an initial-command this launcher did not write (${key.command}); refusing to launch cmux`,
      )
    }
    content = content
      .split("\n")
      .filter((line) => line !== key.line)
      .join("\n")
    removedStaleKey = true
  }
  if (existsSync(opts.startedMarkerPath)) {
    throw new Error(
      `cmux-initial-command-already-started: ${opts.startedMarkerPath} already exists before launch; refusing to launch cmux`,
    )
  }
  mkdirSync(opts.cmuxConfigDir, { recursive: true })
  mkdirSync(dirname(opts.configPath), { recursive: true })
  writeFileSync(
    opts.commandPath,
    cmuxCommandFile({ runId: opts.runId, startedMarkerPath: opts.startedMarkerPath, payloadPath: opts.payloadPath }),
    { flag: "wx", mode: 0o700 },
  )
  // Append our one line; the file is never rewritten from a snapshot (C1). Only the stale-key
  // cleanup above may rewrite, and only when it actually removed a key.
  const ourLine = `initial-command = /bin/bash ${shellQuote(opts.commandPath)}`
  if (removedStaleKey) writeFileSync(opts.configPath, content, { mode: 0o600 })
  if (content !== "" && !content.endsWith("\n")) appendFileSync(opts.configPath, "\n", { mode: 0o600 })
  appendFileSync(opts.configPath, `${ourLine}\n`, { mode: 0o600 })
  const withKey = `${content}${content === "" || content.endsWith("\n") ? "" : "\n"}${ourLine}\n`

  // The bytes a clean restore returns to: the config as it stood once stale own keys were removed.
  const baseContent = content
  const restore = (): "exact" | "line-removed" | "removed" => {
    const now = existsSync(opts.configPath) ? readFileSync(opts.configPath, "utf8") : ""
    const remaining =
      now === withKey
        ? baseContent
        : now
            .split("\n")
            .filter((line) => line !== ourLine)
            .join("\n")
    // The run created the file: leave none behind when nothing but our line was ever in it.
    if (prior === null && remaining.trim() === "") {
      if (existsSync(opts.configPath)) unlinkSync(opts.configPath)
      if (existsSync(opts.configPath)) {
        throw new Error(`cmux-initial-command-restore: ${opts.configPath} is still present after its removal`)
      }
      return "removed"
    }
    // The mode applies only if the file was deleted meanwhile; an existing file keeps its own.
    writeFileSync(opts.configPath, remaining, { mode: 0o600 })
    return now === withKey ? "exact" : "line-removed"
  }

  try {
    // #38933 (@cto c743635d): refuse a running cmux immediately before the open that carries the marker;
    // a reused process never reads this run's key or env, and there is no plain-open fallback.
    const preflightAtEpochSeconds = Math.floor(deps.now() / 1000)
    if (deps.isRunning(opts.appBundle)) {
      throw new Error("cmux is running immediately before open; a reused process cannot carry this run's marker")
    }
    // #35161 (@cto 58097869): lstart has whole-second resolution, so open only once the clock is past the
    // preflight's second; the cmux this open starts then has a start second strictly greater than it.
    const waitMs = (preflightAtEpochSeconds + 1) * 1000 - deps.now()
    if (waitMs > 0) await deps.sleep(waitMs)
    deps.openApp(opts.appBundle, [`TERMINFO_TERM_FEATURES_LAUNCH=${opts.runId}`, `TERMINFO_RUN_ID=${opts.runId}`])
    const deadline = Date.now() + timeoutMs
    let started: { pid: number; parent: number } | null = null
    while (Date.now() <= deadline) {
      if (existsSync(opts.startedMarkerPath)) {
        const fields = readFileSync(opts.startedMarkerPath, "utf8").trim().split(/\s+/)
        const pid = Number(fields[0])
        const parent = Number(fields[1])
        if (Number.isSafeInteger(pid) && Number.isSafeInteger(parent)) started = { pid, parent }
        break
      }
      await deps.sleep(100)
    }
    if (started === null) {
      throw new Error(
        `cmux-initial-command-not-run: no started marker at ${opts.startedMarkerPath} within ${timeoutMs}ms after open -a ${opts.appBundle} (is cmux already running without reading the key?); the window ends here`,
      )
    }
    const chain = [started.parent, ...deps.parentChain(started.parent)]
    const cmuxPid = chain.find((pid) => deps.executableOf(pid) === opts.cmuxExecutable)
    if (cmuxPid === undefined) {
      throw new Error(
        `cmux-initial-command-parent-mismatch: started pid ${started.pid} (parent ${started.parent}) does not descend from ${opts.cmuxExecutable}; closing nothing`,
      )
    }
    return {
      runId: opts.runId,
      commandPath: opts.commandPath,
      startedPid: started.pid,
      cmuxPid,
      preflightAtEpochSeconds,
      removedStaleKey,
      restore,
    }
  } catch (error) {
    restore()
    throw error
  }
}
