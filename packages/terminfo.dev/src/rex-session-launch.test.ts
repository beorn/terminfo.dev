/**
 * @failure The Rex launcher can open a session for no receipt run, accept a started command outside Rex Server's
 *   login chain, signal the shared Rex Server or a Rex.app this run did not start, or end a run with its session
 *   still holding the tty.
 * @level l1
 * @consumer Admin probe's Rex arm (#41973, @cto e2a3d54f).
 * @testonly none
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import {
  REX_CLOSE_SESSION_SCRIPT,
  defaultRexStopDeps,
  launchRexSession,
  rexCommandFile,
  rexSessionName,
  stopRexSession,
  type RexLaunchDeps,
  type RexProcessFacts,
  type RexSessionOwner,
  type RexStopDeps,
} from "./rex-session-launch.ts"

const RUN_ID = "0123456789abcdef0123456789abcdef"
const SERVER =
  "/Users/codi/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
const APP = "/Applications/Rex.app/Contents/MacOS/Rex"
const PREFLIGHT_MS = 1_794_489_720_400
const PREFLIGHT = 1_794_489_720

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "rex-launch-"))
  const payloadPath = join(dir, "serve.sh")
  writeFileSync(payloadPath, "#!/bin/bash -p\nexit 0\n")
  return {
    dir,
    commandPath: join(dir, "rex-command.sh"),
    startedMarkerPath: join(dir, "rex-started.txt"),
    payloadPath,
  }
}

function opts(f: ReturnType<typeof fixture>, runId = RUN_ID) {
  return {
    runId,
    commandPath: f.commandPath,
    startedMarkerPath: f.startedMarkerPath,
    payloadPath: f.payloadPath,
    serverExecutable: SERVER,
    appExecutable: APP,
    timeoutMs: 50,
  }
}

/** The measured chain (S2 census): our command -> -zsh -> /usr/bin/login (rex-login) -> Rex Server -> launchd. */
const EXECUTABLES: Record<number, string> = {
  57125: "-zsh",
  57123: "/usr/bin/login",
  68127: SERVER,
  1: "/sbin/launchd",
}

/** Our session as ps reads it on codimac (S3 facts.txt): worker -> -zsh -> /usr/bin/login -> Rex Server, one tty. */
const STARTED = PREFLIGHT + 2
const LIVE: Record<number, RexProcessFacts> = {
  57129: { pid: 57129, ppid: 57125, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED, executable: "/bin/bash" },
  57125: { pid: 57125, ppid: 57123, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED, executable: "-zsh" },
  57123: { pid: 57123, ppid: 68127, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED, executable: "/usr/bin/login" },
}

function launchDeps(f: ReturnType<typeof fixture>, overrides: Partial<RexLaunchDeps> = {}, markerText?: string) {
  const calls = { newSession: [] as [string, string][], closeSession: [] as [string, string][] }
  let started = false
  // As measured on codimac (S3): the session environment names Rex and its own version.
  const marker = markerText ?? "57129 57125 /dev/ttys004 rex 1.0.1\n"
  const deps: RexLaunchDeps = {
    appProcesses: () => (started ? [{ pid: 57115, startedAtEpochSeconds: PREFLIGHT + 1 }] : []),
    newSession: (name, commandLine) => {
      calls.newSession.push([name, commandLine])
      started = true
      writeFileSync(f.startedMarkerPath, marker)
      return { id: "01a25e37", name }
    },
    closeSession: (id, name) => {
      calls.closeSession.push([id, name])
      return "closed"
    },
    sleep: async () => {},
    parentChain: (pid) => (pid === 57125 ? [57123, 68127, 1] : []),
    executableOf: (pid) => EXECUTABLES[pid] ?? null,
    processFacts: (pid) => LIVE[pid] ?? null,
    now: () => PREFLIGHT_MS,
    ...overrides,
  }
  return { deps, calls }
}

test("the command file carries the literal run id, the clean-launch marker, and writes the started marker once with its tty", () => {
  const content = rexCommandFile({
    runId: RUN_ID,
    startedMarkerPath: "/tmp/runs/x/rex-started.txt",
    payloadPath: "/tmp/runs/x/serve.sh",
  })
  expect(content).toContain(`# terminfo-rex-session ${RUN_ID}`)
  expect(content).toContain(`TERMINFO_RUN_ID='${RUN_ID}'`)
  expect(content).toContain(`TERMINFO_TERM_FEATURES_LAUNCH='${RUN_ID}'`)
  expect(content).toContain(
    `printf '%s %s %s %s %s\\n' "$$" "$PPID" "$(tty)" "\${TERM_PROGRAM:--}" "\${TERM_PROGRAM_VERSION:--}" > '/tmp/runs/x/rex-started.txt'`,
  )
  expect(content).toContain("set -o noclobber")
  expect(content).toContain("exec /bin/bash -p '/tmp/runs/x/serve.sh'")
})

test("a launch names the session with the run, runs the command file, and proves the Rex Server login chain", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f)
  const launch = await launchRexSession(opts(f), deps)
  expect(calls.newSession).toEqual([[rexSessionName(RUN_ID), `/bin/bash -p '${f.commandPath}'`]])
  expect(rexSessionName(RUN_ID)).toContain(RUN_ID)
  expect(readFileSync(f.commandPath, "utf8")).toContain(`# terminfo-rex-session ${RUN_ID}`)
  expect(launch).toMatchObject({
    runId: RUN_ID,
    sessionId: "01a25e37",
    sessionName: rexSessionName(RUN_ID),
    startedPid: 57129,
    tty: "/dev/ttys004",
    serverPid: 68127,
    serverExecutablePath: SERVER,
    ownerPid: 57115,
    executablePath: APP,
    startedAtEpochSeconds: PREFLIGHT + 1,
    appLaunchedByRun: true,
    preflightAtEpochSeconds: PREFLIGHT,
    worker: { pid: 57129, ppid: 57125, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED },
    shell: { pid: 57125, ppid: 57123, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED },
    loginPid: 57123,
    sessionVersion: "1.0.1",
  })
  expect(calls.closeSession).toEqual([])
})

test("a session whose environment names no Rex version refuses and closes the session it opened: the run expects what the session reports (#41973)", async () => {
  for (const markerText of ["57129 57125 /dev/ttys004 - -\n", "57129 57125 /dev/ttys004 iTerm.app 3.6.11\n", "57129 57125 /dev/ttys004 rex 1.0.1;x\n"]) {
    const f = fixture()
    const { deps, calls } = launchDeps(f, {}, markerText)
    await expect(launchRexSession(opts(f), deps)).rejects.toThrow(/rex-session-version-unread/)
    expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
  }
})

test("a Rex.app already running before the launch is recorded as not launched by this run", async () => {
  const f = fixture()
  const operatorsRex = [{ pid: 40001, startedAtEpochSeconds: PREFLIGHT - 3600 }]
  const { deps } = launchDeps(f, { appProcesses: () => operatorsRex })
  const launch = await launchRexSession(opts(f), deps)
  expect(launch.appLaunchedByRun).toBe(false)
  expect(launch.ownerPid).toBe(40001)
})

test("a missing or malformed run id refuses before any session opens or any command file is written", async () => {
  for (const runId of ["", "workflow-123"]) {
    const f = fixture()
    const { deps, calls } = launchDeps(f)
    await expect(launchRexSession(opts(f, runId), deps)).rejects.toThrow("rex session launch: no receipt run id")
    expect(calls.newSession, JSON.stringify(runId)).toEqual([])
    expect(existsSync(f.commandPath)).toBe(false)
  }
})

test("several Rex.app processes before the launch refuse before any session opens", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f, {
    appProcesses: () => [
      { pid: 40001, startedAtEpochSeconds: PREFLIGHT - 10 },
      { pid: 40002, startedAtEpochSeconds: PREFLIGHT - 5 },
    ],
  })
  await expect(launchRexSession(opts(f), deps)).rejects.toThrow(/rex-app-ambiguous: 2 \S+ processes/)
  expect(calls.newSession).toEqual([])
})

test("a started command whose parents never reach Rex Server refuses, and the session it opened is closed by id", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f, {
    parentChain: () => [57123, 1],
    executableOf: (pid) => (pid === 1 ? "/sbin/launchd" : "/bin/zsh"),
  })
  await expect(launchRexSession(opts(f), deps)).rejects.toThrow(
    /rex-session-parent-mismatch: .*session 01a25e37.*Rex\.app started by this launch and left running: pid 57115/,
  )
  expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
})

test("a chain that reaches Rex Server without its /usr/bin/login hop refuses", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f, { parentChain: () => [68127, 1] })
  await expect(launchRexSession(opts(f), deps)).rejects.toThrow(/rex-session-not-login: .*\/usr\/bin\/login/)
  expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
})

test("a started marker read before its writer finishes is waited out, not refused", async () => {
  const f = fixture()
  let opened = false
  let sleeps = 0
  const { deps, calls } = launchDeps(f, {
    appProcesses: () => (opened ? [{ pid: 57115, startedAtEpochSeconds: PREFLIGHT + 1 }] : []),
    newSession: (name) => {
      opened = true
      writeFileSync(f.startedMarkerPath, "")
      return { id: "01a25e37", name }
    },
    sleep: async () => {
      sleeps += 1
      if (opened && sleeps >= 2) writeFileSync(f.startedMarkerPath, "57129 57125 /dev/ttys004 rex 1.0.1\n")
    },
  })
  const launch = await launchRexSession(opts(f), deps)
  expect(launch.startedPid).toBe(57129)
  expect(calls.closeSession).toEqual([])
})

test("a started marker that never becomes readable refuses marker-invalid and closes the session it opened", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f, {}, "not a marker\n")
  await expect(launchRexSession(opts(f), deps)).rejects.toThrow(/rex-session-marker-invalid/)
  expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
})

test("no started marker within the bound refuses not-run and closes the session it opened", async () => {
  const f = fixture()
  const { deps, calls } = launchDeps(f, {
    newSession: (name) => ({ id: "01a25e37", name }),
  })
  await expect(launchRexSession(opts(f), deps)).rejects.toThrow("rex-session-not-run")
  expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
})

const OWNER: RexSessionOwner = {
  sessionId: "01a25e37",
  sessionName: rexSessionName(RUN_ID),
  tty: "/dev/ttys004",
  serverPid: 68127,
  serverExecutablePath: SERVER,
  ownerPid: 57115,
  executablePath: APP,
  startedAtEpochSeconds: PREFLIGHT + 1,
  appLaunchedByRun: true,
  worker: { pid: 57129, ppid: 57125, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED },
  shell: { pid: 57125, ppid: 57123, tty: "/dev/ttys004", startedAtEpochSeconds: STARTED },
  loginPid: 57123,
}

/**
 * Rex 1.0.1 as measured on codimac (S3 probe5.txt): Close Session unlists the session but leaves its login, shell and
 * command running; they exit once our command and shell are hung up, and the tty is free when all three are gone.
 */
function stopDeps(overrides: Partial<RexStopDeps> = {}) {
  const calls = {
    closeSession: [] as [string, string][],
    quit: 0,
    signals: [] as [number, string][],
    holders: [] as string[],
  }
  let appAlive = true
  const live = new Map(Object.entries(LIVE).map(([pid, facts]) => [Number(pid), facts]))
  const deps: RexStopDeps = {
    closeSession: (id, name) => {
      calls.closeSession.push([id, name])
      return "closed"
    },
    quitApp: () => {
      calls.quit += 1
    },
    appProcesses: () => (appAlive ? [{ pid: 57115, startedAtEpochSeconds: PREFLIGHT + 1 }] : []),
    signal: (pid, signal) => {
      calls.signals.push([pid, signal])
      if (pid === 57115 && signal === "SIGTERM") appAlive = false
      if (signal === "SIGHUP") live.delete(pid)
      // The session's login exits once its shell does.
      if (!live.has(57125)) live.delete(57123)
    },
    processFacts: (pid) => live.get(pid) ?? null,
    ttyHolders: (tty) => {
      calls.holders.push(tty)
      return [...live.values()].filter((row) => row.tty === tty).map((row) => row.pid)
    },
    sleep: () => {},
    ...overrides,
  }
  return { deps, calls }
}

test("stop closes our session, hangs up our own command and shell that Close Session leaves running, quits then SIGTERMs only the Rex.app this run started, never the server or the login, and proves the tty free", () => {
  const { deps, calls } = stopDeps()
  const proof = JSON.parse(stopRexSession(OWNER, deps))
  expect(calls.closeSession).toEqual([["01a25e37", rexSessionName(RUN_ID)]])
  expect(calls.quit).toBe(1)
  expect(calls.signals).toEqual([
    [57129, "SIGHUP"],
    [57125, "SIGHUP"],
    [57115, "SIGTERM"],
  ])
  expect(calls.signals.some(([pid]) => pid === OWNER.serverPid || pid === OWNER.loginPid)).toBe(false)
  expect(calls.holders.every((tty) => tty === "/dev/ttys004")).toBe(true)
  expect(proof).toMatchObject({
    closeLeftSessionRunning: true,
    sessionProcesses: { worker: "SIGHUP", shell: "SIGHUP" },
    provider: "rex",
    sessionId: "01a25e37",
    session: "closed",
    tty: "/dev/ttys004",
    ttyHolders: [],
    app: { pid: 57115, launchedByRun: true, ended: "SIGTERM" },
    server: { pid: 68127, touched: false },
  })
})

test("stop leaves a Rex.app this run did not start running: no quit, no signal", () => {
  const { deps, calls } = stopDeps()
  const proof = JSON.parse(stopRexSession({ ...OWNER, appLaunchedByRun: false }, deps))
  expect(calls.quit).toBe(0)
  // Our own session is still ended; the pre-existing Rex.app is never quit or signalled.
  expect(calls.signals.some(([pid]) => pid === 57115)).toBe(false)
  expect(proof.app).toEqual({ pid: 57115, launchedByRun: false, ended: "left-running" })
  expect(proof.ttyHolders).toEqual([])
})

test("stop refuses to signal a Rex.app pid whose start time changed", () => {
  const { deps, calls } = stopDeps({ appProcesses: () => [{ pid: 57115, startedAtEpochSeconds: PREFLIGHT + 99 }] })
  expect(() => stopRexSession(OWNER, deps)).toThrow(/rex owner close: pid 57115 started at \d+, not the launched/)
  expect(calls.signals.some(([pid]) => pid === 57115)).toBe(false)
})

test("leak check: a tty still held after the close ends the run red, naming the session and the tty", () => {
  const { deps, calls } = stopDeps({ ttyHolders: () => [57123, 57125] })
  expect(() => stopRexSession(OWNER, deps)).toThrow(
    /rex-session-leak: session 01a25e37 \(terminfo-rex-0123456789abcdef0123456789abcdef\) still holds \/dev\/ttys004 \(pids 57123, 57125\)/,
  )
  // The app this run started is still stopped, and the server is still untouched.
  expect(calls.signals).toContainEqual([57115, "SIGTERM"])
  expect(calls.signals.some(([pid]) => pid === OWNER.serverPid)).toBe(false)
})

test("leak check: a session Rex still lists after Close Session ends the run red", () => {
  const { deps } = stopDeps({ closeSession: () => "still-listed" })
  expect(() => stopRexSession(OWNER, deps)).toThrow(/rex-session-leak: session 01a25e37 .* is still listed by Rex/)
})

test("a stale marker: a live pid with another start time (pid reused) signals nothing and ends the run red by name", () => {
  const reused = { ...LIVE[57125]!, startedAtEpochSeconds: STARTED + 40 }
  const { deps, calls } = stopDeps({ processFacts: (pid) => (pid === 57125 ? reused : (LIVE[pid] ?? null)) })
  expect(() => stopRexSession(OWNER, deps)).toThrow(
    /rex-session-leak: shell pid 57125 started at \d+, not \d+ \(pid reused\); signalled no session process/,
  )
  expect(calls.signals.filter(([, signal]) => signal === "SIGHUP")).toEqual([])
})

test("a shell whose login no longer descends from Rex Server, or whose tty is not ours, signals nothing", () => {
  for (const [label, facts] of [
    ["login", { 57123: { ...LIVE[57123]!, ppid: 1 } }],
    ["tty", { 57125: { ...LIVE[57125]!, tty: "/dev/ttys009" } }],
  ] as const) {
    const merged: Record<number, RexProcessFacts> = { ...LIVE, ...facts }
    const { deps, calls } = stopDeps({ processFacts: (pid) => merged[pid] ?? null })
    expect(() => stopRexSession(OWNER, deps), label).toThrow(/rex-session-leak: .*signalled no session process/)
    expect(
      calls.signals.filter(([, signal]) => signal === "SIGHUP"),
      label,
    ).toEqual([])
  }
})

test("a session whose processes already ended is reported gone and nothing is signalled to it", () => {
  const { deps, calls } = stopDeps({ processFacts: () => null, ttyHolders: () => [] })
  const proof = JSON.parse(stopRexSession(OWNER, deps))
  expect(proof).toMatchObject({ closeLeftSessionRunning: false, sessionProcesses: { worker: "gone", shell: "gone" } })
  expect(calls.signals.filter(([, signal]) => signal === "SIGHUP")).toEqual([])
})

test("leak check: a tty still held 10 s after the hang-up ends the run red", () => {
  let reads = 0
  const { deps } = stopDeps({
    ttyHolders: () => {
      reads += 1
      return [57999]
    },
  })
  expect(() => stopRexSession(OWNER, deps)).toThrow(/rex-session-leak: .*still holds \/dev\/ttys004 \(pids 57999\)/)
  expect(reads).toBe(101)
})

test("the close asks System Events, not AppleScript's is-running, whether Rex runs, and closes by the session.close action", () => {
  // Over ssh, `application "Rex" is running` is false while Rex runs (S3; Finder too); System Events sees it.
  const script = REX_CLOSE_SESSION_SCRIPT.join("\n")
  expect(script).not.toContain("is running")
  expect(script).toContain(`first application process whose bundle identifier is "com.superlogical.rex"`)
  expect(script).toContain("set frontmost of")
  expect(script).toContain(`perform "session.close"`)
})

test("a session tty whose device no longer exists is held by nobody: macOS removes a pty's node once its last holder exits", () => {
  // Measured on codimac (S3 run 20261210-0124): after the hang-up, `lsof -- /dev/ttys004` exits 1 with
  // "status error on /dev/ttys004: No such file or directory"; that is the tty freed, not a failed read.
  const gone = join(mkdtempSync(join(tmpdir(), "rex-tty-")), "ttys004")
  expect(defaultRexStopDeps().ttyHolders(gone)).toEqual([])
})
