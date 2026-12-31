/**
 * @failure Warp `extensions.osc7-cwd` new-tab shell cwd reader either fails to grade Yes/No through
 *   `runProbeBatch` + `parseObservation` + `validateCurrentAssertions` + `parseRun`, fails any of the three
 *   @cpo/term repairs (proving our tab active with a harmless letter before every Cmd+T; requiring
 *   `sameAsOurTab === "yes"` for No while allowing Yes without it; fixed error texts + code/status only with
 *   no OS message/unlisted paths from ps/lsof/mkdir/rmdir/kill/onStopRun), fails to give later steps at least
 *   control's own time, fails to stop the run if SIGHUP does not end the verified shell, or grades Yes/No on
 *   any guard failure (two new shells, foreign parent, failed ps, failed lsof, folder still changing, home as
 *   control, only A arrives) (#34529 Piece 60b).
 * @level l1
 * @consumer `readWarpNewTabOsc7`, `findOwnTabShell`, `formatSystemErrorCode`, `parsePsProcessList`,
 *   `parseLsofCwdOutput`, `isLoginShellWithTty`, `isWarpOwnedShellParent`, `runProbeBatch`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import {
  findOwnTabShell,
  formatSystemErrorCode,
  isLoginShellWithTty,
  isWarpOwnedShellParent,
  parseLsofCwdOutput,
  parsePsProcessList,
  type WarpNewTabOsc7Options,
  type WarpProcessEntry,
} from "./warp-osc7-new-tab.ts"
import { runProbeBatch } from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const RUN_ID = "60b60b60b60b60b60b60b60b60b60b60"
const WARP_PID = 4200
const WARP_HOST_PID = 4205
const OWN_SHELL_PID = 4201
const OWN_COLLECTOR_PID = 4202
const WARP_VERSION = "v0.2026.12.09.08.19.stable_01"
const SECRET_HOST = "mac-secret-host.local"
const SECRET_USER = "secret_runner_user"
const SECRET_HOME = `/Users/${SECRET_USER}`
const SECRET_START_FOLDER = `/private/var/run/secret-start-folder-P`
const SECRET_OWN_OTHER_FOLDER = `/private/var/run/secret-own-tab-folder-Q`
const UNLISTED_SECRET_PATH = `/Volumes/UnlistedSecretDrive/top-secret-client/vault`

const tempDirs: string[] = []
function makeTempParent(): string {
  const dir = mkdtempSync(join(tmpdir(), "warp-osc7-tab-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

interface HarnessOptions {
  /** Folder reported by lsof for our own tab's shell (defaults to SECRET_START_FOLDER so P === own tab). */
  readonly ownTabFolder?: string
  /** Maps phase index (0=control, 1=7654, 2=7A, 3=7B) to what cwd the new tab reports. */
  readonly resolveTabCwd?: (input: {
    readonly tabIndex: number
    readonly lastOsc7Path: string | null
    readonly readCount: number
    readonly folderA: string
    readonly folderB: string
  }) => string
  readonly viaLoginHost?: boolean
  /** As run 53034883683 showed: plain "bash" under Warp's own second process, with a helper shell of its own while it starts. */
  readonly plainBash?: boolean
  readonly spawnCount?: (tabIndex: number) => number
  readonly foreignParentOnTab?: number
  readonly failPsOnCall?: number
  readonly failLsofOnTab?: number
  readonly failLsofOwnShell?: boolean
  readonly failMkdirTag?: "A" | "B"
  readonly failRmdir?: boolean
  readonly failKillOnTab?: number
  readonly sighupIgnoredOnTab?: number
  /** Step index (0=control, 1=7654, 2=7A, 3=7B) at which our tab is NO LONGER active (dead tab in front). */
  readonly deadTabInFrontAtStep?: number
  /** Mutates a live new tab's shell identity after its first lsof read (tests @dev/43 repair 1). */
  readonly loseIdentityAfterFirstReadOnTab?: { readonly tabIndex: number; readonly mode: "gone" | "reused" }
  /** Fails ps once during the post-SIGHUP exit poll, then recovers (tests @dev/43 repair 2). */
  readonly failPsOnceAfterSighupOnTab?: number
  /** The first ps after Cmd+T fails: a tab may be open and nobody has proved its shell. */
  readonly failPsAfterNewTab?: boolean
  /** The shell survives SIGHUP but loses its parent and tty: changed isn't gone. */
  readonly detachOnSighupOnTab?: number
  /** Fails realpath for the named target (tests @dev/43 repair 3). */
  readonly failRealpathFor?: "new-tab" | "own-tab" | "folder-A" | "home"
  readonly shellAppearDelayMs?: (tabIndex: number) => number
  readonly appearTimeoutMs?: number
  readonly controlAppearTimeoutMs?: number
  readonly cwdSettleTimeoutMs?: number
}

function createWarpTabHarness(opts: HarnessOptions = {}) {
  const folderParent = makeTempParent()
  let virtualNow = 0
  let nextPid = 5000
  let nextTtyNum = 10
  let tabCount = 0
  let activeCheckCalls = 0
  let psCalls = 0
  let lastOsc7Path: string | null = null
  const privateWrites: string[] = []
  const sighupPids: number[] = []
  const stopReasons: string[] = []
  const cmdTCalls: number[] = []

  const baseProcesses: WarpProcessEntry[] = [
    { pid: 1, ppid: 0, tty: "??", comm: "/sbin/launchd", args: "/sbin/launchd" },
    {
      pid: WARP_PID,
      ppid: 1,
      tty: "??",
      comm: "/Applications/Warp.app/Contents/MacOS/stable",
      args: "/Applications/Warp.app/Contents/MacOS/stable",
    },
    ...(opts.plainBash
      ? [
          {
            pid: WARP_HOST_PID,
            ppid: WARP_PID,
            tty: "??",
            comm: "/Applications/Warp.app/Contents/MacOS/stable",
            args: "/Applications/Warp.app/Contents/MacOS/stable terminal-server",
          },
          { pid: OWN_SHELL_PID, ppid: WARP_HOST_PID, tty: "ttys001", comm: "bash", args: "bash" },
        ]
      : [{ pid: OWN_SHELL_PID, ppid: WARP_PID, tty: "ttys001", comm: "-zsh", args: "-zsh" }]),
    { pid: OWN_COLLECTOR_PID, ppid: OWN_SHELL_PID, tty: "ttys001", comm: "bun", args: "bun terminfo" },
    { pid: 9000, ppid: 1, tty: "??", comm: "/Applications/Other.app/Contents/MacOS/Other", args: "Other" },
  ]

  interface LiveTab {
    readonly pid: number
    readonly helperPid?: number
    ppid: number
    tty: string
    comm: string
    args: string
    readonly tabIndex: number
    readonly appearAt: number
    readonly osc7AtOpen: string | null
    reads: number
    exited: boolean
    sighupReceived: boolean
    failedPostSighupPsOnce: boolean
  }
  const liveTabs: LiveTab[] = []

  const detectFolders = () => {
    const entries = readdirSync(folderParent)
    const aName = entries.find((name) => name.startsWith("warp-osc7-A-"))
    const bName = entries.find((name) => name.startsWith("warp-osc7-B-"))
    return {
      folderA: aName ? realpathSync(join(folderParent, aName)) : "",
      folderB: bName ? realpathSync(join(folderParent, bName)) : "",
    }
  }

  const driver: Omit<WarpNewTabOsc7Options, "runId" | "waitCprFence" | "verifyOurTabActive"> & {
    readonly postActiveLetterKey?: () => Promise<void>
    readonly verifyOurTabActive?: () => Promise<boolean>
  } = {
    warpPid: WARP_PID,
    ownPid: OWN_COLLECTOR_PID,
    ownTty: "/dev/ttys001",
    folderParent,
    hostname: () => SECRET_HOST,
    homedir: () => SECRET_HOME,
    processCwd: () => "/private/tmp/collector-cwd",
    realpath: (targetPath: string) => {
      if (opts.failRealpathFor === "folder-A" && targetPath.includes("warp-osc7-A-")) {
        throw Object.assign(new Error(`realpath failed on ${UNLISTED_SECRET_PATH}`), { code: "EACCES" })
      }
      if (opts.failRealpathFor === "home" && targetPath === SECRET_HOME) {
        throw Object.assign(new Error(`realpath failed on ${UNLISTED_SECRET_PATH}`), { code: "ENOENT" })
      }
      if (opts.failRealpathFor === "own-tab" && targetPath === (opts.ownTabFolder ?? SECRET_START_FOLDER)) {
        throw Object.assign(new Error(`realpath failed on ${UNLISTED_SECRET_PATH}`), { code: "EIO" })
      }
      if (opts.failRealpathFor === "new-tab" && targetPath === SECRET_START_FOLDER && liveTabs.length > 0) {
        throw Object.assign(new Error(`realpath failed on ${UNLISTED_SECRET_PATH}`), { code: "ENOENT" })
      }
      // For real temp folders created on disk, run real realpathSync; for synthetic test folders return normalized.
      if (targetPath.startsWith(folderParent)) return realpathSync(targetPath)
      return targetPath.replace(/\/+$/, "") || "/"
    },
    now: () => virtualNow,
    sleepMs: async (ms: number) => {
      virtualNow += ms
    },
    appearTimeoutMs: opts.appearTimeoutMs ?? 2_000,
    controlAppearTimeoutMs: opts.controlAppearTimeoutMs ?? 5_000,
    appearPollIntervalMs: 50,
    stabilityConfirmIntervalMs: 50,
    cwdReadDelayMs: 1_000,
    cwdSettleTimeoutMs: opts.cwdSettleTimeoutMs ?? 10_000,
    sighupExitTimeoutMs: 500,
    sighupPollIntervalMs: 50,
    ...(opts.failMkdirTag
      ? {
          makeDirectory: (dir: string) => {
            if (dir.includes(`warp-osc7-${opts.failMkdirTag}-`)) {
              throw Object.assign(new Error(`mkdir failed at ${UNLISTED_SECRET_PATH}`), { code: "EACCES" })
            }
            mkdirSync(dir)
          },
        }
      : {}),
    ...(opts.failRmdir
      ? {
          removeDirectory: () => {
            throw Object.assign(new Error(`rmdir failed at ${UNLISTED_SECRET_PATH}`), { code: "EBUSY" })
          },
        }
      : {}),
    privateWrite: (text: string) => {
      privateWrites.push(text)
      const osc7Match = /^\x1b\]7;file:\/\/([^/]+)(\/[^\x07]+)\x07$/.exec(text)
      if (osc7Match) {
        lastOsc7Path = decodeURIComponent(osc7Match[2]!)
      }
    },
    // Real stdin echo path for normal runs; instant deterministic boolean when simulating dead tab
    // so the test does not wait 2.5 s of wall clock on readResponse timeout.
    ...(opts.deadTabInFrontAtStep !== undefined
      ? {
          verifyOurTabActive: async () => {
            const stepIdx = activeCheckCalls++
            return stepIdx < opts.deadTabInFrontAtStep!
          },
        }
      : {
          postActiveLetterKey: async () => {
            activeCheckCalls++
            queueMicrotask(() => process.stdin.emit("data", Buffer.from("z")))
          },
        }),
    postNewTabKey: async () => {
      const idx = tabCount++
      cmdTCalls.push(idx)
      const delay = opts.shellAppearDelayMs?.(idx) ?? 0
      const count = opts.spawnCount?.(idx) ?? 1
      for (let i = 0; i < count; i++) {
        const helperPid = opts.viaLoginHost ? nextPid++ : undefined
        const pid = nextPid++
        const ppid = opts.foreignParentOnTab === idx ? 9000 : (helperPid ?? (opts.plainBash ? WARP_HOST_PID : WARP_PID))
        liveTabs.push({
          pid,
          ...(helperPid !== undefined ? { helperPid } : {}),
          ppid,
          tty: `ttys0${nextTtyNum++}`,
          comm: opts.plainBash ? "bash" : "-zsh",
          args: opts.plainBash ? "bash" : "-zsh",
          tabIndex: idx,
          appearAt: virtualNow + delay,
          osc7AtOpen: lastOsc7Path,
          reads: 0,
          exited: false,
          sighupReceived: false,
          failedPostSighupPsOnce: false,
        })
      }
    },
    listProcesses: () => {
      psCalls++
      if (opts.failPsOnCall === psCalls) {
        throw Object.assign(new Error(`ps failed reading ${UNLISTED_SECRET_PATH}`), { status: 1 })
      }
      if (opts.failPsAfterNewTab && liveTabs.length > 0) {
        throw Object.assign(new Error(`ps failed reading ${UNLISTED_SECRET_PATH}`), { status: 1 })
      }
      if (opts.failPsOnceAfterSighupOnTab !== undefined) {
        const target = liveTabs.find(
          (entry) =>
            entry.tabIndex === opts.failPsOnceAfterSighupOnTab && entry.sighupReceived && !entry.failedPostSighupPsOnce,
        )
        if (target) {
          target.failedPostSighupPsOnce = true
          throw Object.assign(new Error(`transient post-sighup ps failure on ${UNLISTED_SECRET_PATH}`), { status: 1 })
        }
      }
      const list: WarpProcessEntry[] = [...baseProcesses]
      for (const tab of liveTabs) {
        if (tab.exited || virtualNow < tab.appearAt) continue
        if (tab.helperPid !== undefined) {
          list.push({ pid: tab.helperPid, ppid: WARP_PID, tty: tab.tty, comm: "/usr/bin/login", args: "login -fp" })
        }
        list.push({ pid: tab.pid, ppid: tab.ppid, tty: tab.tty, comm: tab.comm, args: tab.args })
        if (opts.plainBash && virtualNow - tab.appearAt < 500) {
          list.push({ pid: tab.pid + 1000, ppid: tab.pid, tty: tab.tty, comm: "bash", args: "bash" })
          list.push({ pid: tab.pid + 2000, ppid: WARP_HOST_PID, tty: tab.tty, comm: "bash", args: "bash -c uname" })
        }
      }
      return list
    },
    readProcessCwd: (pid: number) => {
      if (pid === OWN_SHELL_PID) {
        if (opts.failLsofOwnShell) {
          throw Object.assign(new Error(`lsof failed on ${UNLISTED_SECRET_PATH}`), { status: 1 })
        }
        return opts.ownTabFolder ?? SECRET_START_FOLDER
      }
      const tab = liveTabs.find((entry) => entry.pid === pid && !entry.exited)
      if (!tab) throw Object.assign(new Error(`lsof: no such process ${UNLISTED_SECRET_PATH}`), { status: 1 })
      if (opts.failLsofOnTab === tab.tabIndex) {
        throw Object.assign(new Error(`lsof failed on ${UNLISTED_SECRET_PATH}`), { status: 1 })
      }
      tab.reads++
      if (
        opts.loseIdentityAfterFirstReadOnTab &&
        opts.loseIdentityAfterFirstReadOnTab.tabIndex === tab.tabIndex &&
        tab.reads === 1
      ) {
        if (opts.loseIdentityAfterFirstReadOnTab.mode === "gone") {
          tab.exited = true
        } else {
          // Simulate macOS reusing the PID for a foreign non-Warp process before the next ps / SIGHUP.
          tab.ppid = 9000
          tab.tty = "ttys099"
          tab.comm = "other-proc"
          tab.args = "other-proc"
        }
      }
      const { folderA, folderB } = detectFolders()
      if (opts.resolveTabCwd) {
        return opts.resolveTabCwd({
          tabIndex: tab.tabIndex,
          lastOsc7Path: tab.osc7AtOpen,
          readCount: tab.reads,
          folderA,
          folderB,
        })
      }
      return tab.osc7AtOpen ?? SECRET_START_FOLDER
    },
    sendSighup: (pid: number) => {
      sighupPids.push(pid)
      const tab = liveTabs.find((entry) => entry.pid === pid)
      if (tab) tab.sighupReceived = true
      if (tab && opts.failKillOnTab === tab.tabIndex) {
        throw Object.assign(new Error(`kill EPERM on ${UNLISTED_SECRET_PATH}`), { code: "EPERM" })
      }
      if (tab && opts.detachOnSighupOnTab === tab.tabIndex) {
        tab.ppid = 1
        tab.tty = "??"
      } else if (tab && opts.sighupIgnoredOnTab !== tab.tabIndex) {
        tab.exited = true
      }
    },
    onStopRun: (reason: string) => {
      stopReasons.push(reason)
    },
  }

  return { folderParent, driver, privateWrites, sighupPids, stopReasons, liveTabs, cmdTCalls }
}

async function runBatchForWarp(
  driver: Omit<WarpNewTabOsc7Options, "runId" | "waitCprFence" | "verifyOurTabActive"> & {
    readonly postActiveLetterKey?: () => Promise<void>
    readonly verifyOurTabActive?: () => Promise<boolean>
  },
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T20:00:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  const ownedTerminal = {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    appPid: WARP_PID,
    tabTty: "/dev/ttys001",
    hostedAppId: "warp" as const,
    readGeometry: async () => measured,
    dispose: async () => {},
  }
  const subject = { kind: "term" as const, id: "warp", version: WARP_VERSION, os: "macos" as const }
  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
    }
    return true
  }) as typeof process.stdout.write
  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc7-cwd"],
      askReader: true,
      captureRunId: RUN_ID,
      subject,
      ownedTerminal,
      warpNewTabOsc7: driver,
    })
    const result = batch.results.find((entry) => entry.featureId === "extensions.osc7-cwd")!
    return { subject, batch, result }
  } finally {
    process.stdout.write = origWrite
  }
}

async function verifyThroughRunParser(
  subject: { kind: "term"; id: string; version: string; os: "macos" },
  batch: Awaited<ReturnType<typeof runProbeBatch>>,
) {
  const id = "extensions.osc7-cwd"
  const obs = batch.observations.find((entry) => entry.featureId === id)
  expect(obs).toBeDefined()
  const rawAssertions = JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id)))
  const parsedObs = parseObservation(
    JSON.parse(JSON.stringify(obs)),
    `piece60b:${id}`,
    new Set([id]),
    batch.rawReplies,
    rawAssertions,
    batch.screenshotRefs,
    batch.textSnapshotRefs,
  )
  const snapshot = probeSuiteSnapshot(ROOT)
  const suite = await derivedSuiteManifest(snapshot, ROOT)
  const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
  const fullResults = suite.catalogIds.map(
    (featureId) =>
      resultsById.get(featureId) ?? {
        featureId,
        status: "probe-todo" as const,
        attempt: { scope: "none" as const },
        tests: [],
        reason: "Required callback has not started",
      },
  )
  const fullSubject = {
    kind: "term" as const,
    id: subject.id,
    version: subject.version,
    os: "macos" as const,
    osVersion: "15.5",
    outerTerminal: null,
    mux: null,
    config: "default",
    permissions: null,
  }
  const runDoc = {
    schemaVersion: 4 as const,
    source: { kind: "live" as const },
    runId: RUN_ID,
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "b".repeat(40),
    intendedSubject: fullSubject,
    subject: fullSubject,
    identity: "verified" as const,
    measuredAt: "2026-12-31T20:00:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: fullResults,
  }
  const parsedRun = parseRun(
    "piece60b-warp-osc7.json",
    JSON.stringify(runDoc),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  validateCurrentAssertions(
    JSON.parse(JSON.stringify(batch.assertions)),
    batch.rawReplies,
    batch.results,
    "term",
    "piece60b-warp-osc7",
  )
  return { parsedObs, parsedRun }
}

describe("Piece 60b: Warp extensions.osc7-cwd by new-tab shell cwd", () => {
  it("parses ps and lsof outputs strictly (including macOS paths with spaces), locates own tab shell, and formats error codes without messages", () => {
    const procs = parsePsProcessList(
      [
        "  1 0 ?? /sbin/launchd",
        " 312 1 ?? /System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter",
        " 410 1 ?? /Applications/Visual Studio Code.app/Contents/MacOS/Code --flag",
        " 4200 1 ?? /Applications/Warp.app/Contents/MacOS/stable",
        " 4201 4200 ttys001 -zsh",
        " 4202 4201 ttys001 bun terminfo",
        " 4210 4200 ttys002 /usr/bin/login -fp runner",
        " 4211 4210 ttys002 -zsh",
        " 9001 9000 ttys003 -bash",
        " 4212 4200 ?? -zsh",
        " 4213 4200 ttys004 zsh -c echo",
      ].join("\n"),
    )
    const byPid = new Map(procs.map((p) => [p.pid, p]))
    expect(findOwnTabShell(procs, 4202, 4200, "ttys001")?.pid).toBe(4201)
    expect(isLoginShellWithTty(byPid.get(4211)!, "ttys001")).toBe(true)
    expect(isLoginShellWithTty(byPid.get(4211)!, "ttys002")).toBe(false)
    expect(isLoginShellWithTty(byPid.get(4212)!, "ttys001")).toBe(false)
    expect(isLoginShellWithTty(byPid.get(4213)!, "ttys001")).toBe(false)
    expect(isWarpOwnedShellParent(byPid.get(4211)!, byPid, 4200)).toBe(true)
    expect(isWarpOwnedShellParent(byPid.get(9001)!, byPid, 4200)).toBe(false)

    expect(parseLsofCwdOutput("p4211\nfcwd\nn/private/tmp/work/\n", 4211)).toBe("/private/tmp/work")
    expect(() => parseLsofCwdOutput("p9999\nfcwd\nn/tmp\n", 4211)).toThrow()
    expect(() => parseLsofCwdOutput("p4211\nfcwd\n", 4211)).toThrow()
    expect(() => parsePsProcessList("")).toThrow()

    expect(formatSystemErrorCode(Object.assign(new Error(UNLISTED_SECRET_PATH), { status: 2 }))).toBe("exit status 2")
    expect(formatSystemErrorCode(Object.assign(new Error(UNLISTED_SECRET_PATH), { code: "EPERM" }))).toBe("code EPERM")
    expect(formatSystemErrorCode(Object.assign(new Error(UNLISTED_SECRET_PATH), { signal: "SIGKILL" }))).toBe(
      "signal SIGKILL",
    )
    expect(formatSystemErrorCode(new Error(UNLISTED_SECRET_PATH))).toBe("unknown error")
  })

  it("grades finished Yes through runProbeBatch + parseObservation + validateCurrentAssertions + parseRun (even when same as our tab is no) with ourTabActive:true per step and zero private leakage", async () => {
    // Also proves Repair 2: "A Yes doesn't need it" (ownTabFolder !== SECRET_START_FOLDER -> same as our tab: "no").
    const h = createWarpTabHarness({ viaLoginHost: true, ownTabFolder: SECRET_OWN_OTHER_FOLDER })
    const { subject, batch, result } = await runBatchForWarp(h.driver)
    expect(result.status).toBe("supported")
    expect(h.sighupPids).toHaveLength(4)
    expect(h.stopReasons).toEqual([])
    expect(h.privateWrites.some((w) => w.includes(`7654;file://${SECRET_HOST}`))).toBe(true)
    expect(h.privateWrites.filter((w) => w.includes(`]7;file://${SECRET_HOST}`)).length).toBeGreaterThanOrEqual(2)
    expect(readdirSync(h.folderParent)).toEqual([])

    const rawReading = JSON.parse(batch.rawReplies["extensions.osc7-cwd.callbackResponse"]!) as {
      sameAsOurTab: string
      allStepsOurTabActive: boolean
      detail: {
        "same as our tab": string
        steps: Array<{ phase: string; ourTabActive: boolean }>
      }
    }
    expect(rawReading.sameAsOurTab).toBe("no")
    expect(rawReading.detail["same as our tab"]).toBe("no")
    expect(rawReading.allStepsOurTabActive).toBe(true)
    expect(rawReading.detail.steps).toHaveLength(4)
    for (const step of rawReading.detail.steps) {
      expect(step.ourTabActive).toBe(true)
    }

    const serialized = JSON.stringify({
      results: batch.results,
      observations: batch.observations,
      rawReplies: batch.rawReplies,
    })
    expect(serialized).not.toContain(SECRET_HOST)
    expect(serialized).not.toContain(SECRET_USER)
    expect(serialized).not.toContain(SECRET_START_FOLDER)
    expect(serialized).not.toContain(SECRET_OWN_OTHER_FOLDER)
    expect(serialized).not.toContain(h.folderParent)

    const { parsedObs, parsedRun } = await verifyThroughRunParser(subject, batch)
    expect(parsedObs.outcome).toBe("supported")
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc7-cwd")?.status).toBe("supported")
  })

  it("grades finished No through runProbeBatch + parseObservation + validateCurrentAssertions + parseRun when P matches our own tab's shell folder", async () => {
    const h = createWarpTabHarness({
      ownTabFolder: SECRET_START_FOLDER,
      resolveTabCwd: () => SECRET_START_FOLDER,
    })
    const { subject, batch, result } = await runBatchForWarp(h.driver)
    expect(result.status).toBe("unsupported")
    expect(h.sighupPids).toHaveLength(4)
    expect(h.stopReasons).toEqual([])

    const rawReading = JSON.parse(batch.rawReplies["extensions.osc7-cwd.callbackResponse"]!) as {
      sameAsOurTab: string
      detail: { "same as our tab": string; steps: Array<{ ourTabActive: boolean }> }
    }
    expect(rawReading.sameAsOurTab).toBe("yes")
    expect(rawReading.detail["same as our tab"]).toBe("yes")
    expect(rawReading.detail.steps.every((s) => s.ourTabActive === true)).toBe(true)

    const { parsedObs, parsedRun } = await verifyThroughRunParser(subject, batch)
    expect(parsedObs.outcome).toBe("unsupported")
    expect(parsedRun.results?.find((r) => r.featureId === "extensions.osc7-cwd")?.status).toBe("unsupported")
  })

  it("finds and closes the plain bash that Warp starts under its own second process, with its helper shell beside it", async () => {
    for (const yes of [true, false]) {
      const h = createWarpTabHarness({
        plainBash: true,
        ownTabFolder: SECRET_START_FOLDER,
        ...(!yes && { resolveTabCwd: () => SECRET_START_FOLDER }),
      })
      const { subject, batch, result } = await runBatchForWarp(h.driver)
      expect(result.status).toBe(yes ? "supported" : "unsupported")
      expect(h.sighupPids).toHaveLength(4)
      expect(h.sighupPids.every((pid) => pid >= 5000 && pid < 6000)).toBe(true)
      expect(h.stopReasons).toEqual([])
      const { parsedObs } = await verifyThroughRunParser(subject, batch)
      expect(parsedObs.outcome).toBe(yes ? "supported" : "unsupported")
    }
  })

  it("Repair 1 & 2: stays Open (never No) if a dead tab stays in front after control OR if new tabs do not start in our tab's folder", async () => {
    // Repair 1: dead tab stays in front after control (step 1 active check fails -> Open, no second Cmd+T).
    const deadTab = createWarpTabHarness({
      ownTabFolder: SECRET_START_FOLDER,
      resolveTabCwd: () => SECRET_START_FOLDER,
      deadTabInFrontAtStep: 1,
    })
    const resDead = await runBatchForWarp(deadTab.driver)
    expect(resDead.result.status).toBe("probe-todo")
    expect(resDead.result.reason).toContain("not active before Cmd+T")
    expect(deadTab.cmdTCalls).toEqual([0]) // only control posted Cmd+T; step 2 refused before Cmd+T
    expect(deadTab.sighupPids).toHaveLength(1)

    // Repair 2: new tabs start in P !== our own tab's shell folder -> Open ("new tabs don't start in the folder of the tab in front"), never No.
    const differentBaseline = createWarpTabHarness({
      ownTabFolder: SECRET_OWN_OTHER_FOLDER,
      resolveTabCwd: () => SECRET_START_FOLDER,
    })
    const resDiff = await runBatchForWarp(differentBaseline.driver)
    expect(resDiff.result.status).toBe("probe-todo")
    expect(resDiff.result.reason).toContain("new tabs don't start in the folder of the tab in front")
    const rawDiff = JSON.parse(resDiff.batch.rawReplies["extensions.osc7-cwd.callbackResponse"]!) as {
      detail: { "same as our tab": string }
    }
    expect(rawDiff.detail["same as our tab"]).toBe("no")
  })

  it("Repair 3: error texts for ps, lsof, mkdir, rmdir, kill and onStopRun use fixed words + code/status only and never leak unlisted system paths", async () => {
    const checkNoUnlistedLeak = (
      batch: Awaited<ReturnType<typeof runProbeBatch>>,
      stopReasons: readonly string[],
      expectedCodeFragment: string,
    ) => {
      const serialized = JSON.stringify({
        results: batch.results,
        observations: batch.observations,
        rawReplies: batch.rawReplies,
        stopReasons,
      })
      expect(serialized).not.toContain("UnlistedSecretDrive")
      expect(serialized).not.toContain("top-secret-client")
      expect(serialized).not.toContain(UNLISTED_SECRET_PATH)
      expect(serialized).toContain(expectedCodeFragment)
    }

    // 1. ps failure with unlisted path
    const psFail = createWarpTabHarness({ failPsOnCall: 1 })
    const resPs = await runBatchForWarp(psFail.driver)
    expect(resPs.result.status).toBe("probe-todo")
    checkNoUnlistedLeak(resPs.batch, psFail.stopReasons, "exit status 1")

    // 2. lsof failure with unlisted path (on own shell and on new tab)
    const lsofOwnFail = createWarpTabHarness({ failLsofOwnShell: true })
    const resLsofOwn = await runBatchForWarp(lsofOwnFail.driver)
    expect(resLsofOwn.result.status).toBe("probe-todo")
    checkNoUnlistedLeak(resLsofOwn.batch, lsofOwnFail.stopReasons, "exit status 1")

    const lsofTabFail = createWarpTabHarness({ failLsofOnTab: 0 })
    const resLsofTab = await runBatchForWarp(lsofTabFail.driver)
    expect(resLsofTab.result.status).toBe("probe-todo")
    checkNoUnlistedLeak(resLsofTab.batch, lsofTabFail.stopReasons, "exit status 1")

    // 3. mkdir failure with unlisted path
    const mkdirFail = createWarpTabHarness({ failMkdirTag: "A" })
    const resMkdir = await runBatchForWarp(mkdirFail.driver)
    expect(resMkdir.result.status).toBe("probe-todo")
    checkNoUnlistedLeak(resMkdir.batch, mkdirFail.stopReasons, "code EACCES")

    // 4. rmdir failure with unlisted path
    const rmdirFail = createWarpTabHarness({ failRmdir: true })
    const resRmdir = await runBatchForWarp(rmdirFail.driver)
    expect(resRmdir.result.status).toBe("probe-invalid")
    checkNoUnlistedLeak(resRmdir.batch, rmdirFail.stopReasons, "code EBUSY")

    // 5. kill (SIGHUP) failure + onStopRun with unlisted path
    const killFail = createWarpTabHarness({ failKillOnTab: 0 })
    const resKill = await runBatchForWarp(killFail.driver)
    expect(resKill.result.status).toBe("probe-invalid")
    expect(killFail.stopReasons).toHaveLength(1)
    checkNoUnlistedLeak(resKill.batch, killFail.stopReasons, "code EPERM")
  })

  it("gives every later step at least the control tab's own shell-start time", async () => {
    const h = createWarpTabHarness({
      appearTimeoutMs: 500,
      controlAppearTimeoutMs: 3_000,
      shellAppearDelayMs: () => 1_200,
    })
    const { result } = await runBatchForWarp(h.driver)
    expect(result.status).toBe("supported")
    expect(h.sighupPids).toHaveLength(4)
  })

  it("stays Open on every required failing condition: two new shells, foreign parent, failed ps, failed lsof, folder still changing, home as control, only A arrives", async () => {
    // 1. Two new shells
    const twoShells = createWarpTabHarness({ spawnCount: (tab) => (tab === 1 ? 2 : 1) })
    const resTwo = await runBatchForWarp(twoShells.driver)
    expect(resTwo.result.status).toBe("probe-todo")
    expect(resTwo.result.reason).toContain("Expected exactly one new login shell")
    expect(twoShells.sighupPids).toHaveLength(1)

    // 2. Foreign parent
    const foreign = createWarpTabHarness({ foreignParentOnTab: 0 })
    const resForeign = await runBatchForWarp(foreign.driver)
    expect(resForeign.result.status).toBe("probe-todo")
    expect(resForeign.result.reason).toContain("foreign parent")
    expect(foreign.sighupPids).toEqual([])

    // 3. Failed ps during poll
    const badPs = createWarpTabHarness({ failPsOnCall: 3 })
    const resPs = await runBatchForWarp(badPs.driver)
    expect(resPs.result.status).toBe("probe-todo")
    expect(resPs.result.reason).toContain("ps")

    // 4. Failed lsof on step 2 (still closes verified shell by SIGHUP, never treats as P)
    const badLsof = createWarpTabHarness({ failLsofOnTab: 2 })
    const resLsof = await runBatchForWarp(badLsof.driver)
    expect(resLsof.result.status).toBe("probe-todo")
    expect(resLsof.result.reason).toContain("lsof")
    expect(badLsof.sighupPids).toHaveLength(3)

    // 5. Folder still changing after 10 s
    const changing = createWarpTabHarness({
      resolveTabCwd: ({ tabIndex, readCount }) =>
        tabIndex === 2 ? `/private/tmp/changing-${readCount}` : SECRET_START_FOLDER,
    })
    const resChanging = await runBatchForWarp(changing.driver)
    expect(resChanging.result.status).toBe("probe-todo")
    expect(resChanging.result.reason).toContain("still changing")
    expect(changing.sighupPids).toHaveLength(3)

    // 6. Home as control
    const homeCtrl = createWarpTabHarness({
      resolveTabCwd: () => SECRET_HOME,
    })
    const resHome = await runBatchForWarp(homeCtrl.driver)
    expect(resHome.result.status).toBe("probe-todo")
    expect(resHome.result.reason).toContain("home folder")
    expect(homeCtrl.sighupPids).toHaveLength(1)

    // 7. Only A arrives (B stays at start folder)
    const onlyA = createWarpTabHarness({
      resolveTabCwd: ({ tabIndex, folderA }) => (tabIndex === 2 ? folderA : SECRET_START_FOLDER),
    })
    const resOnlyA = await runBatchForWarp(onlyA.driver)
    expect(resOnlyA.result.status).toBe("probe-todo")
    expect(resOnlyA.result.reason).toContain("osc7A=A, osc7B=start folder")
    expect(onlyA.sighupPids).toHaveLength(4)
  })

  it("stops the run immediately if a verified new shell does not exit after SIGHUP", async () => {
    const stuck = createWarpTabHarness({ sighupIgnoredOnTab: 0 })
    const { result } = await runBatchForWarp(stuck.driver)
    expect(result.status).toBe("probe-invalid")
    expect(result.reason).toContain("did not exit after SIGHUP")
    expect(stuck.stopReasons).toHaveLength(1)
    expect(stuck.liveTabs).toHaveLength(1)
  })

  it("@dev/43 repairs: no SIGHUP if shell identity is lost between reads, post-SIGHUP ps failure stays Open, and failed realpath never falls back to raw", async () => {
    // 1a. Identity lost (shell exited on its own between two lsof reads): NO signal sent, Open, no further steps.
    const goneMidRead = createWarpTabHarness({
      loseIdentityAfterFirstReadOnTab: { tabIndex: 0, mode: "gone" },
    })
    const resGone = await runBatchForWarp(goneMidRead.driver)
    expect(resGone.result.status).toBe("probe-todo")
    expect(goneMidRead.sighupPids).toEqual([])
    expect(goneMidRead.liveTabs).toHaveLength(1)

    // 1b. Identity lost (PID reused by foreign process between two lsof reads): NO signal sent, stops run, Open, no further steps.
    const reusedMidRead = createWarpTabHarness({
      loseIdentityAfterFirstReadOnTab: { tabIndex: 0, mode: "reused" },
    })
    const resReused = await runBatchForWarp(reusedMidRead.driver)
    expect(resReused.result.status).toBe("probe-todo")
    expect(resReused.result.reason).toContain("refusing to signal reused PID")
    expect(reusedMidRead.sighupPids).toEqual([])
    expect(reusedMidRead.stopReasons).toHaveLength(1)
    expect(reusedMidRead.liveTabs).toHaveLength(1)

    // 2. ps fails ONCE during closing (after SIGHUP), then succeeds showing shell gone -> stays Open, never Yes/No, no further steps.
    const postSighupPsFail = createWarpTabHarness({
      failPsOnceAfterSighupOnTab: 0,
    })
    const resPostPs = await runBatchForWarp(postSighupPsFail.driver)
    expect(resPostPs.result.status).toBe("probe-todo")
    expect(resPostPs.result.reason).toContain("After SIGHUP")
    expect(resPostPs.result.reason).toContain("exit status 1")
    expect(resPostPs.result.reason).not.toContain("UnlistedSecretDrive")
    expect(postSighupPsFail.sighupPids).toHaveLength(1)
    expect(postSighupPsFail.liveTabs).toHaveLength(1)

    // 2b. The shell lives on after SIGHUP without its parent and tty: that isn't closed. Open, and the run stops.
    const detached = createWarpTabHarness({ detachOnSighupOnTab: 0 })
    const resDetached = await runBatchForWarp(detached.driver)
    expect(resDetached.result.status).not.toMatch(/^(?:supported|unsupported)$/)
    expect(detached.stopReasons).toHaveLength(1)
    expect(detached.liveTabs).toHaveLength(1)

    // 2c. No proved shell after Cmd+T (ps fails, or nothing appears): a tab may be left, so the run stops.
    for (const opts of [{ failPsAfterNewTab: true }, { spawnCount: () => 0 }, { spawnCount: () => 2 }]) {
      const unproved = createWarpTabHarness(opts)
      const { result } = await runBatchForWarp(unproved.driver)
      expect(result.status).toBe("probe-todo")
      expect(result.reason).toContain("a new Warp tab may be left open, stopping the run")
      expect(result.reason).not.toContain("UnlistedSecretDrive")
      expect(unproved.stopReasons).toHaveLength(1)
      expect(unproved.sighupPids).toEqual([])
      expect(unproved.cmdTCalls).toHaveLength(1)
    }

    // 3a. realpath fails for the new tab's folder -> Open (never compares raw text)
    const rpNewTab = createWarpTabHarness({
      ownTabFolder: SECRET_OWN_OTHER_FOLDER,
      failRealpathFor: "new-tab",
    })
    const resRpNew = await runBatchForWarp(rpNewTab.driver)
    expect(resRpNew.result.status).toBe("probe-todo")
    expect(resRpNew.result.reason).toContain("realpath failed (code ENOENT)")
    expect(resRpNew.result.reason).not.toContain("UnlistedSecretDrive")

    // 3b. realpath fails for our own tab's folder -> Open
    const rpOwnTab = createWarpTabHarness({ failRealpathFor: "own-tab" })
    const resRpOwn = await runBatchForWarp(rpOwnTab.driver)
    expect(resRpOwn.result.status).toBe("probe-todo")
    expect(resRpOwn.result.reason).toContain("realpath failed (code EIO)")
    expect(resRpOwn.result.reason).not.toContain("UnlistedSecretDrive")

    // 3c. realpath fails for folder A -> Open
    const rpFolderA = createWarpTabHarness({ failRealpathFor: "folder-A" })
    const resRpA = await runBatchForWarp(rpFolderA.driver)
    expect(resRpA.result.status).toBe("probe-todo")
    expect(resRpA.result.reason).toContain("realpath failed (code EACCES)")
    expect(resRpA.result.reason).not.toContain("UnlistedSecretDrive")
    expect(readdirSync(rpFolderA.folderParent)).toEqual([]) // folder A was still cleaned up

    // 3d. realpath fails for user home folder -> Open
    const rpHome = createWarpTabHarness({ failRealpathFor: "home" })
    const resRpHome = await runBatchForWarp(rpHome.driver)
    expect(resRpHome.result.status).toBe("probe-todo")
    expect(resRpHome.result.reason).toContain("realpath failed (code ENOENT)")
    expect(resRpHome.result.reason).not.toContain("UnlistedSecretDrive")
  })
})
