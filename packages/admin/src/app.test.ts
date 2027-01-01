/**
 * @failure Terminal.app collector can persist an unreviewed run without its owned launch receipt or can close an unowned window on failure.
 * @level l1
 * @consumer App collector's private daemon and exclusive raw-run write.
 * @testonly none
 */
import { beforeEach, describe, expect, test, vi } from "vitest"
import { execFileSync, execSync, spawn, spawnSync } from "node:child_process"
import { EventEmitter } from "node:events"
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import {
  EDITOR_LOG_TRACED_PROBES,
  WARP_DEBUG_LOG_PROBES,
  WARP_LOG_SWITCH,
  launchEvidenceApplies,
  type AppLaunchReceipt,
} from "@terminfo/probe-defs"
import {
  assertOwnedWindowAssertion,
  expectedAppVersion,
  handleApp,
  launchPreparedCli,
  prepareCliLaunch,
  stopLaunchedApp,
  APP_NON_DEFAULT_SETTINGS,
  weztermConfigText,
  type AppLaunch,
} from "./app.ts"
import {
  createProbeRun,
  findOwnedDaemon,
  readRetainedDaemonProbeResponse,
  removeProbeRun,
  requestDaemonProbe,
  saveDaemonProbeRun,
  stopOwnedDaemon,
} from "../../terminfo.dev/src/daemon-client.ts"
import { captureTerminalAppReceipt, launchTerminalWindow } from "./terminal-app-receipt.ts"
import {
  assertIterm2SuiteLive,
  prepareIterm2Launch,
  resolveIterm2Window,
  teardownIterm2Suite,
  verifyIterm2IsolationAfterClose,
} from "./iterm2-launch.ts"
import {
  accountProcessesRunning,
  assertOwnedTerminalWindow,
  closeOwnedTerminalWindow,
  parseKittyIdentity,
  recordedOwnerTty,
  resolveOwnedProcessByMarker,
} from "../../terminfo.dev/src/terminal-app-window.ts"
import { launchCmuxInitialCommand } from "../../terminfo.dev/src/cmux-initial-command-launch.ts"
import { launchRexSession, type RexSessionLaunch } from "../../terminfo.dev/src/rex-session-launch.ts"
import { runScopedMarker } from "../../terminfo.dev/src/owned-process.ts"
import { CURSOR_APPLICATION_USER_STORAGE_KEY, CURSOR_BUNDLE_PINS } from "./cursor-onboarding.ts"
import { DatabaseSync } from "node:sqlite"
import { verifyTerminalIdentity } from "../../terminfo.dev/src/identity-guard.ts"
import { placeCheckedRun, stagePlacement } from "../placement-checks.ts"
import * as collectedRun from "./collected-run.ts"

vi.mock("../placement-checks.ts", () => ({ placeCheckedRun: vi.fn(), stagePlacement: vi.fn() }))
vi.mock("../../terminfo.dev/src/serve.ts", () => ({ getTrustedSuiteReceipt: () => ({ manifest: {} }) }))

test("the VS Code fixture opens its owned run script in Windows PowerShell", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  if (!platform) throw new Error("The test runtime does not declare process.platform")
  const previousSystemRoot = process.env.SystemRoot
  const directory = "/private/vscode-run"
  const scriptPath = directory + "/probe.ps1"
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  process.env.SystemRoot = "/windows"
  try {
    prepareCliLaunch("com.microsoft.VSCode", { id: "private-run", directory, scriptPath })
    const extension = vi
      .mocked(writeFileSync)
      .mock.calls.find(([path]) => String(path).endsWith("vscode-fixture/extension.cjs"))?.[1]
    expect(extension).toEqual(expect.any(String))
    expect(String(extension)).toContain('"shellPath":"/windows/System32/WindowsPowerShell/v1.0/powershell.exe"')
    expect(String(extension)).toContain(
      '"shellArgs":["-NoProfile","-NoLogo","-ExecutionPolicy","Bypass","-File","/private/vscode-run/probe.ps1"]',
    )
  } finally {
    Object.defineProperty(process, "platform", platform)
    if (previousSystemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = previousSystemRoot
  }
})

vi.mock("node:fs", () => ({
  closeSync: vi.fn(),
  existsSync: vi.fn((path) => path !== "/Applications/Grok Build.app"),
  lstatSync: vi.fn(() => ({})),
  fstatSync: vi.fn(),
  realpathSync: vi.fn((path: string) => path),
  mkdirSync: vi.fn(),
  openSync: vi.fn(),
  readFileSync: vi.fn(() => "/dev/ttys009\n"),
  rmdirSync: vi.fn(),
  unlinkSync: vi.fn(),
  writeFileSync: vi.fn(),
}))
vi.mock("node:os", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:os")>()
  return { ...original, homedir: vi.fn(original.homedir) }
})
// Cursor's prepare seeds application storage; the real round trip lives in cursor-onboarding.test.ts.
const sqlite = vi.hoisted(() => ({ exec: vi.fn(), run: vi.fn(), close: vi.fn() }))
vi.mock("node:sqlite", () => ({
  DatabaseSync: vi.fn(function () {
    return { exec: sqlite.exec, prepare: () => ({ run: sqlite.run }), close: sqlite.close }
  }),
}))
vi.mock("node:child_process", () => ({
  execFileSync: vi.fn((file, args) => {
    const binary = String(file)
    // D3/D4.6 measurements the owner launch record reads on a Darwin host.
    if (binary === "/bin/ps") return "Thu Oct 22 14:20:06 2026\n"
    if (binary === "/usr/sbin/sysctl") return "a1b2c3d4-1111-2222-3333-444455556666\n"
    if (binary === "/usr/bin/defaults") return "0\n"
    if (binary.endsWith("/stable") && args[0] === "--version") return "Oz v0.2026.12.09.08.19.stable_01\n"
    return binary.endsWith("/wezterm") && args[0] === "--version" ? "wezterm 2.15\n" : "2.15\n"
  }),
  execSync: vi.fn(() => "2.15\n"),
  spawn: vi.fn(),
  spawnSync: vi.fn(),
}))
vi.mock("../versions.ts", () => ({
  sourceSuiteEnvironment: vi.fn(() => ({ TERMINFO_PROBE_HASH: "suite", TERMINFO_SOURCE_REVISION: "source" })),
}))
vi.mock("../../terminfo.dev/src/identity-guard.ts", () => ({
  verifyTerminalIdentity: vi.fn(() => ({ checked: true, ok: true })),
}))
vi.mock("../../terminfo.dev/src/daemon-client.ts", () => ({
  createProbeRun: vi.fn(),
  findOwnedDaemon: vi.fn(),
  readRetainedDaemonProbeResponse: vi.fn(),
  removeProbeRun: vi.fn(),
  requestDaemonProbe: vi.fn(),
  saveDaemonProbeRun: vi.fn(),
  stopOwnedDaemon: vi.fn(),
  shellQuote: vi.fn((text: string) => `'${text}'`),
}))
vi.mock("./iterm2-launch.ts", () => ({
  assertIterm2SuiteLive: vi.fn(() => 42),
  prepareIterm2Launch: vi.fn(),
  resolveIterm2Window: vi.fn(),
  teardownIterm2Suite: vi.fn(() => ({
    suiteDomain: "dev.terminfo.iterm2.private-run",
    defaultsDeleted: true,
    defaultsAbsentVerified: true,
    stoppedServers: [],
    remainingServers: 0,
    removedDirs: [],
  })),
  verifyIterm2IsolationAfterClose: vi.fn(() => ({
    suiteDomain: "dev.terminfo.iterm2.private-run",
    suiteDomainPresentWhileLive: true,
    suiteDomainLiveReadBytes: 42,
    operatorPrefsBefore: {
      path: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      present: true,
      sha256: "a".repeat(64),
    },
    operatorPrefsAfter: {
      path: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      present: true,
      sha256: "a".repeat(64),
    },
  })),
}))
vi.mock("./terminal-app-receipt.ts", () => ({
  captureTerminalAppReceipt: vi.fn(),
  launchTerminalWindow: vi.fn(),
}))
vi.mock("../../terminfo.dev/src/cmux-initial-command-launch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminfo.dev/src/cmux-initial-command-launch.ts")>()),
  launchCmuxInitialCommand: vi.fn(),
}))
vi.mock("../../terminfo.dev/src/rex-session-launch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminfo.dev/src/rex-session-launch.ts")>()),
  launchRexSession: vi.fn(),
}))
vi.mock("../../terminfo.dev/src/terminal-app-window.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminfo.dev/src/terminal-app-window.ts")>()),
  accountProcessesRunning: vi.fn(),
  assertOwnedTerminalWindow: vi.fn(),
  closeOwnedTerminalWindow: vi.fn(),
  parseKittyIdentity: vi.fn(),
  recordedOwnerTty: vi.fn((text: string) => text.trim()),
  resolveOwnedProcessByMarker: vi.fn(),
}))
vi.mock("../../terminfo.dev/src/owned-process.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminfo.dev/src/owned-process.ts")>()),
  runScopedMarker: vi.fn(({ flag, value }: { flag: string; value: string }) => ({ flag, value })),
}))
const window = { provider: "terminal-app" as const, windowId: 14, tty: "/dev/ttys003" }
const registration = {
  pid: 555,
  port: 1234,
  runId: "private-run",
  token: "secret",
  terminal: "terminal-app",
  terminalVersion: "2.15",
}
const receipt: AppLaunchReceipt = {
  bundlePath: "/System/Applications/Utilities/Terminal.app",
  executablePath: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
  executableSha256: "a".repeat(64),
  cfBundleShortVersionString: "2.15",
  cfBundleVersion: "470.2",
  sourceArtifact: {
    kind: "sealed-macos-system-volume",
    macOSBuild: "25G83",
    snapshotUUID: "C1602FFF-7F1F-48FE-B3AC-3A74675B4416",
    snapshotName: "com.apple.os.update-example",
    sealed: true,
    codeSignature: { identifier: "com.apple.Terminal", cdHash: "f".repeat(40), strictVerified: true },
  },
}

beforeEach(() => {
  vi.resetAllMocks()
  // Default collection requires authoring-checkout replies before retention.
  vi.mocked(spawnSync).mockImplementation((file, args = []) => {
    const replies: Record<string, string> = {
      "/bin/ps -o lstart= -p 777": "Thu Oct 22 14:20:06 2026\n",
      "git rev-parse HEAD": "a".repeat(40),
      "git symbolic-ref --quiet --short HEAD": "task/fixture",
      "git symbolic-ref --quiet --short refs/remotes/origin/HEAD": "origin/main",
    }
    const command = [file, ...args].join(" ")
    const stdout = replies[command]
    if (stdout === undefined) throw new Error(`Unexpected fixture command: ${command}`)
    return { pid: 1, status: 0, signal: null, stdout, stderr: "", output: [null, stdout, ""] }
  })
  let nextDiagnosticFd = 100
  vi.mocked(openSync).mockImplementation(() => nextDiagnosticFd++)
  vi.mocked(createProbeRun).mockReturnValue({
    id: "private-run",
    directory: "/private/run",
    scriptPath: "/private/run/serve.sh",
  })
  vi.mocked(launchTerminalWindow).mockReturnValue(window)
  vi.mocked(findOwnedDaemon).mockResolvedValue({ filepath: "/private/registration", registration })
  vi.mocked(requestDaemonProbe).mockResolvedValue(new Response("{}"))
  vi.mocked(readRetainedDaemonProbeResponse).mockResolvedValue({
    kind: "captured",
    path: "/private/http-responses/digest",
    sha256: "d".repeat(64),
    run: {
      source: { kind: "live" },
      schemaVersion: 4,
      intendedSubject: { kind: "term", id: "terminal-app", version: "2.15" },
      runId: "private-run",
      origin: { kind: "collector" },
      subject: {
        kind: "term",
        id: "terminal-app",
        version: "2.15",
        os: "macos",
        osVersion: "26.6.2",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      identity: "unverified",
      suiteId: "suite",
      probeHash: "hash",
      sourceRevision: "source",
      measuredAt: "2026-09-28T00:00:00.000Z",
      rawReplies: { "collector.httpResponseSha256": "d".repeat(64) },
      assertions: [],
      screenshotRefs: [],
      results: [
        {
          featureId: "sgr.bold",
          status: "probe-todo",
          attempt: { scope: "none" },
          tests: [],
          reason: "Required test missing",
        },
      ],
    },
  })
  vi.mocked(captureTerminalAppReceipt).mockReturnValue({ receipt, trace: { daemonTty: "/dev/ttys003" } })
  vi.mocked(saveDaemonProbeRun).mockReturnValue("/raw/terminal-app.json")
  vi.mocked(placeCheckedRun).mockReturnValue({
    written: { destination: "/corpus/terminal-app.json", paths: [] },
    report: { flips: [] },
  } as unknown as ReturnType<typeof placeCheckedRun>)
  vi.mocked(stagePlacement).mockReturnValue({ messageFile: "/msg", command: "git commit -F /msg" })
  // #30932 S2: the shadow's own behaviour is pinned in unified.test.ts; here only that it reads the retained run.
  vi.spyOn(collectedRun, "shadowCollectedRun").mockResolvedValue(undefined)
  vi.mocked(stopOwnedDaemon).mockResolvedValue()
  vi.mocked(closeOwnedTerminalWindow).mockReturnValue(
    JSON.stringify({ windowId: 14, tty: "/dev/ttys003", status: 0, stdout: "0\n", stderr: "", remaining: 0 }),
  )
  vi.mocked(spawn).mockReturnValue({ unref: vi.fn() } as unknown as ReturnType<typeof spawn>)
  // Cursor's launch reads its installed bundle to prove its pinned launch quirks are still honoured.
  const shippedCursorBundle = CURSOR_BUNDLE_PINS.map((pin) =>
    "byVersion" in pin ? pin.byVersion["Cursor 3.32.4"] : pin.substring,
  ).join(";")
  vi.mocked(readFileSync).mockImplementation((path) =>
    String(path) === "/Applications/Cursor.app/Contents/Info.plist"
      ? "<key>CFBundleShortVersionString</key><string>3.32.4</string>"
      : String(path).startsWith("/Applications/Cursor.app/Contents/Resources/")
        ? shippedCursorBundle
        : "/dev/ttys009\n",
  )
})

// The hosted caller needs recipe preparation without the local daemon. Existing handleApp
// journeys cannot detect a hosted implementation leaking inherited environment into fixtures.
test("hosted preparation keeps inherited secrets in spawn memory and leaves the command caller-owned", () => {
  const secret = "hosted-inherited-secret-sentinel"
  vi.stubEnv("TERMINFO_TEST_INHERITED_SECRET", secret)
  const log = vi.spyOn(console, "log").mockImplementation(() => {})
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    const run = { id: "private-run", directory: "/private/run", scriptPath: "/private/run/serve.sh" }
    const prepared = prepareCliLaunch("cursor", run)
    expect(spawn).not.toHaveBeenCalled()
    expect(vi.mocked(writeFileSync).mock.calls.some(([path]) => path === run.scriptPath)).toBe(false)
    const launched = launchPreparedCli(prepared)
    expect(launched.identityPath).toBe("/private/run/owner-tty.txt")
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(spawn).mock.calls[0]?.[2]?.env?.TERMINFO_TEST_INHERITED_SECRET).toBe(secret)
    expect(findOwnedDaemon).not.toHaveBeenCalled()
    expect(requestDaemonProbe).not.toHaveBeenCalled()
    const retained = JSON.stringify({
      writes: vi.mocked(writeFileSync).mock.calls,
      log: log.mock.calls,
      warn: warn.mock.calls,
      error: error.mock.calls,
    })
    expect(retained).not.toContain(secret)
  } finally {
    vi.unstubAllEnvs()
    log.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  }
})

// Native semantic readers need the selected launch identity, even with no hosted caller.
test.each([undefined, "stale-parent"])("WezTerm preparation replaces inherited target hints: %s", (inherited) => {
  vi.stubEnv("TERMINFO_TARGET_ID", inherited)
  vi.stubEnv("TERMINFO_TARGET_VERSION", inherited)
  const version = "20240203-110809-5046fc22"
  vi.mocked(execFileSync).mockReturnValueOnce(`wezterm ${version}\n`)
  try {
    const prepared = prepareCliLaunch("wezterm", {
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve.sh",
    })
    expect(prepared.env).toMatchObject({
      TERMINFO_TARGET_ID: "wezterm",
      TERMINFO_TARGET_VERSION: version,
      TERMINFO_RUN_ID: "private-run",
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

// #44175 (@cto bad6bc50): the run records the setting its launch applied, with the config text read back as evidence.
test("WezTerm preparation hands the collector its one declared non-default setting and the config it wrote", () => {
  const version = "20240203-110809-5046fc22"
  vi.mocked(execFileSync).mockReturnValueOnce(`wezterm ${version}\n`)
  vi.mocked(readFileSync).mockImplementation(((path: string) =>
    path === "/private/run/wezterm-private-run.lua"
      ? "return { enable_kitty_keyboard = true }\n"
      : "/dev/ttys009\n") as never)
  try {
    const prepared = prepareCliLaunch("wezterm", {
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve.sh",
    })
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/wezterm-private-run.lua",
      weztermConfigText(APP_NON_DEFAULT_SETTINGS.wezterm!),
      { flag: "wx", mode: 0o600 },
    )
    expect(JSON.parse(prepared.env.TERMINFO_NON_DEFAULT_SETTING!)).toEqual({
      ...APP_NON_DEFAULT_SETTINGS.wezterm,
      launchEvidence: "return { enable_kitty_keyboard = true }\n",
    })
  } finally {
    vi.mocked(readFileSync).mockImplementation((() => "/dev/ttys009\n") as never)
  }
})

test("an app without a declared setting hands the collector none", () => {
  vi.mocked(execFileSync).mockReturnValueOnce("alacritty 0.17.0\n")
  const prepared = prepareCliLaunch("alacritty", {
    id: "private-run",
    directory: "/private/run",
    scriptPath: "/private/run/serve.sh",
  })
  expect(prepared.env.TERMINFO_NON_DEFAULT_SETTING).toBeUndefined()
})

// #44175 (@cto bad6bc50): the Linux launcher and the macOS CI step read the same declaration, never a typed copy.
test("the Linux launcher generates the WezTerm setting from the one declaration", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs")
  const { execFileSync: realExec } = await vi.importActual<typeof import("node:child_process")>("node:child_process")
  const root = join(import.meta.dirname, "..", "..", "..")
  const declaration = join(root, "packages", "admin", "src", "non-default-settings.json")
  const setting = APP_NON_DEFAULT_SETTINGS.wezterm!
  const linux = fs.readFileSync(join(root, "scripts", "linux-container-run.sh"), "utf8")
  // The launcher never types the setting: it reads the declaration file.
  expect(linux).toContain("packages/admin/src/non-default-settings.json")
  expect(linux).not.toMatch(new RegExp(`${setting.setting}\\s*=\\s*${setting.value}`))
  // The exact jq program the launcher runs gives the app def's config line.
  const linuxLine = realExec("jq", ["-r", '.wezterm | "return { \\(.setting) = \\(.value) }"', declaration], {
    encoding: "utf8",
  })
  expect(linux).toContain(`jq -r '"return { \\(.setting) = \\(.value) }"'`)
  expect(linuxLine).toBe(weztermConfigText(setting))
})

test("the macOS CI step generates the WezTerm --config from the one declaration", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs")
  const { execFileSync: realExec } = await vi.importActual<typeof import("node:child_process")>("node:child_process")
  const root = join(import.meta.dirname, "..", "..", "..")
  const declaration = join(root, "packages", "admin", "src", "non-default-settings.json")
  const setting = APP_NON_DEFAULT_SETTINGS.wezterm!
  const workflow = fs.readFileSync(join(root, ".github", "workflows", "macos-measurement.yml"), "utf8")
  // The workflow never types the setting: it reads the declaration file.
  expect(workflow).toContain("packages/admin/src/non-default-settings.json")
  expect(workflow).not.toMatch(new RegExp(`${setting.setting}\\s*=\\s*${setting.value}`))
  // The exact jq program the step runs gives the app def's setting=value.
  const ciArg = realExec("jq", ["-r", '.wezterm | "\\(.setting)=\\(.value)"', declaration], { encoding: "utf8" }).trim()
  expect(workflow).toContain(`jq -r '"\\(.setting)=\\(.value)"'`)
  expect(ciArg).toBe(`${setting.setting}=${setting.value}`)
})

test("the owned-window admission passes an iTerm2 run-scoped launch, with no live app", () => {
  const suiteDomain = "dev.terminfo.iterm2.private-run"
  expect(() =>
    assertOwnedWindowAssertion(
      { name: "iTerm2", id: "iterm2" },
      {
        proc: null,
        identityPath: "/private/run/owner-tty.txt",
        iterm2: {
          executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
          marker: { flag: "-suite", value: suiteDomain },
          targets: {
            suiteDomain,
            operatorPrefsPath: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
            suitePrefsPath: `/Users/alice/Library/Preferences/${suiteDomain}.plist`,
            appSupportDir: `/Users/alice/Library/Application Support/${suiteDomain}`,
            dotSuiteDir: `/Users/alice/.${suiteDomain}`,
          },
          operatorPrefsBefore: {
            path: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
            present: true,
            sha256: "a".repeat(64),
          },
          preflightAtEpochSeconds: 1794489720,
          beforeWindowIds: [1],
        },
      },
    ),
  ).not.toThrow()
})

test("the owned-window admission passes a cmux initial-command launch, with no live app", () => {
  expect(() =>
    assertOwnedWindowAssertion({ name: "cmux", id: "cmux" }, {
      proc: null,
      cmux: {
        runId: "run-34302-test",
        commandPath: "/private/run/cmux-command.sh",
        startedPid: 777,
        cmuxPid: 776,
        preflightAtEpochSeconds: 1794489720,
        removedStaleKey: false,
        restore: () => "exact" as const,
      },
    } as AppLaunch),
  ).not.toThrow()
})

// #35161 (@cto 58097869): a cmux run resolves its owner from the launcher's own proofs (the not-running
// preflight second and the parent-chain pid) plus a sole-instance census. Before this, no production code
// built a cmux owner, so every cmux run died at "cmux produced no owned window for this run".
describe("cmux owned window (#35161)", () => {
  const cmuxBinary = "/Applications/cmux.app/Contents/MacOS/cmux"
  const preflight = 1794489720
  function mockCmuxLaunch(restore: () => "exact" | "line-removed" | "removed") {
    vi.mocked(launchCmuxInitialCommand).mockResolvedValue({
      runId: "private-run",
      commandPath: "/private/run/cmux-command.sh",
      startedPid: 4321,
      removedStaleKey: false,
      restore,
      cmuxPid: 777,
      preflightAtEpochSeconds: preflight,
    })
  }

  test("a cmux launch yields its owned window: the probe claims it, stop closes it, and the config is restored", async () => {
    const restore = vi.fn(() => "exact" as const)
    mockCmuxLaunch(restore)
    vi.mocked(accountProcessesRunning).mockReturnValue([{ pid: 777, startedAtEpochSeconds: preflight + 1 }])
    await handleApp("cmux", {})
    const owner = {
      provider: "cmux",
      ownerPid: 777,
      executablePath: cmuxBinary,
      startedAtEpochSeconds: preflight + 1,
      tty: "/dev/ttys009",
    }
    expect(accountProcessesRunning).toHaveBeenCalledWith(cmuxBinary, "cmux")
    expect(vi.mocked(writeFileSync).mock.calls.find(([path]) => path === "/private/run/serve.sh")?.[1]).toContain(
      `printf '%s\\n' "$(tty)" > '/private/run/owner-tty.txt'`,
    )
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(owner, 555, "2.15")
    expect(assertOwnedTerminalWindow).toHaveBeenCalledWith(owner, 555)
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        process: {
          asserter: "terminfo-admin",
          launchRunId: "private-run",
          workerPid: 555,
          provider: "cmux",
          ownerPid: 777,
          executablePath: cmuxBinary,
          basis: { kind: "sole-instance", preflightAbsent: true },
          tty: "/dev/ttys009",
          intendedVersion: "2.15",
        },
      },
      undefined,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(owner)
    expect(restore).toHaveBeenCalledOnce()
  })

  // #43068 (@cto fc80bfb4): the receipt says we closed cmux, not that cmux quit by itself. Before this the
  // owner close ran in the finally block after the save, and its proof was discarded unprinted.
  const closeProof = JSON.stringify({
    provider: "cmux",
    ownerPid: 777,
    startedAtEpochSeconds: preflight + 1,
    ended: "SIGTERM",
    ownerRunning: false,
    layerZeroWindows: 0,
  })

  test("a successful cmux run closes its owner before the save and records the close proof in the receipt", async () => {
    mockCmuxLaunch(() => "exact" as const)
    vi.mocked(accountProcessesRunning).mockReturnValue([{ pid: 777, startedAtEpochSeconds: preflight + 1 }])
    vi.mocked(closeOwnedTerminalWindow).mockReturnValue(closeProof)
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      await handleApp("cmux", {})
      expect(log.mock.calls.flat().join("\n")).toContain(`cmux owner cleanup: ${closeProof}; ghostty config exact`)
    } finally {
      log.mockRestore()
    }
    expect(saveDaemonProbeRun).toHaveBeenCalledOnce()
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0].rawReplies["collector.windowDisposal"]).toBe(
      `cmux owner cleanup: ${closeProof}; ghostty config exact`,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
    expect(vi.mocked(stopOwnedDaemon).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]!,
    )
    expect(vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(saveDaemonProbeRun).mock.invocationCallOrder[0]!,
    )
  })

  test("a cmux run that fails after its owner resolves prints the stop path's close proof", async () => {
    mockCmuxLaunch(() => "exact" as const)
    vi.mocked(accountProcessesRunning).mockReturnValue([{ pid: 777, startedAtEpochSeconds: preflight + 1 }])
    vi.mocked(closeOwnedTerminalWindow).mockReturnValue(closeProof)
    vi.mocked(requestDaemonProbe).mockRejectedValue(new Error("fixture daemon request failed"))
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await expect(handleApp("cmux", {})).rejects.toThrow(/fixture daemon request failed/)
      expect(error.mock.calls.flat().join("\n")).toContain(`cmux owner cleanup: ${closeProof}; ghostty config exact`)
    } finally {
      error.mockRestore()
    }
    expect(saveDaemonProbeRun).not.toHaveBeenCalled()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
  })

  test.each([
    ["zero", [], /cmux owner refused: no \S+ process of this account runs after launch \(found none\)/],
    [
      "more than one",
      [
        { pid: 777, startedAtEpochSeconds: preflight + 1 },
        { pid: 778, startedAtEpochSeconds: preflight + 2 },
      ],
      /cmux owner refused: 2 \S+ processes of this account run after launch \(pid 777 started 1794489721, pid 778 started 1794489722\); exactly one is required/,
    ],
    [
      "an earlier start",
      [{ pid: 777, startedAtEpochSeconds: preflight }],
      /cmux owner refused: pid 777 started at second 1794489720, not after the launcher's preflight second 1794489720/,
    ],
    [
      "a pid mismatch",
      [{ pid: 778, startedAtEpochSeconds: preflight + 1 }],
      /cmux owner refused: the one \S+ process is pid 778 \(started 1794489721\), but the launch's parent chain reached pid 777/,
    ],
  ] as const)("refuses %s by name, probes nothing, and still restores the config", async (_case, rows, message) => {
    const restore = vi.fn(() => "exact" as const)
    mockCmuxLaunch(restore)
    vi.mocked(accountProcessesRunning).mockReturnValue([...rows])
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await expect(handleApp("cmux", {})).rejects.toThrow(message)
    } finally {
      error.mockRestore()
    }
    expect(requestDaemonProbe).not.toHaveBeenCalled()
    expect(closeOwnedTerminalWindow).not.toHaveBeenCalled()
    expect(restore).toHaveBeenCalledOnce()
  })
})

// #41973 (@cto e2a3d54f): Rex's owner is two facts. Rex Server (shared, never signalled) holds the pty, Rex.app holds
// the window, and the run-named session binds them. Stop closes our session and fails the run red when the tty is still
// held afterwards.
describe("Rex owned session (#41973)", () => {
  const rexApp = "/Applications/Rex.app/Contents/MacOS/Rex"
  const rexServer =
    "/Users/alice/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
  const rexLaunch: RexSessionLaunch = {
    runId: "private-run",
    commandPath: "/private/run/rex-command.sh",
    startedPid: 57129,
    preflightAtEpochSeconds: 1794489720,
    sessionVersion: "1.0.1",
    sessionId: "01a25e37",
    sessionName: "terminfo-rex-private-run",
    tty: "/dev/ttys009",
    serverPid: 68127,
    serverExecutablePath: rexServer,
    ownerPid: 57115,
    executablePath: rexApp,
    startedAtEpochSeconds: 1794489721,
    appLaunchedByRun: true,
  }
  const rexWindow = {
    provider: "rex",
    sessionId: "01a25e37",
    sessionName: "terminfo-rex-private-run",
    tty: "/dev/ttys009",
    serverPid: 68127,
    serverExecutablePath: rexServer,
    ownerPid: 57115,
    executablePath: rexApp,
    startedAtEpochSeconds: 1794489721,
    appLaunchedByRun: true,
  }
  const closeProof = JSON.stringify({
    provider: "rex",
    sessionId: "01a25e37",
    session: "closed",
    tty: "/dev/ttys009",
    ttyHolders: [],
    app: { pid: 57115, launchedByRun: true, ended: "SIGTERM" },
    server: { pid: 68127, touched: false },
  })

  test("the owned-window admission passes a Rex session launch, with no live app", () => {
    expect(() => assertOwnedWindowAssertion({ name: "Rex", id: "rex" }, { proc: null, rex: rexLaunch })).not.toThrow()
  })

  test("a Rex run claims the server's pty and Rex.app's window, and closes its session before the save", async () => {
    vi.mocked(launchRexSession).mockResolvedValue(rexLaunch)
    vi.mocked(closeOwnedTerminalWindow).mockReturnValue(closeProof)
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      await handleApp("rex", {})
    } finally {
      log.mockRestore()
    }
    expect(vi.mocked(launchRexSession).mock.calls[0]?.[0]).toMatchObject({
      runId: "private-run",
      commandPath: "/private/run/rex-command.sh",
      startedMarkerPath: "/private/run/rex-started.txt",
      payloadPath: "/private/run/serve.sh",
      appExecutable: rexApp,
    })
    expect(vi.mocked(launchRexSession).mock.calls[0]?.[0].serverExecutable).toMatch(
      /\/Rex Server\.app\/Contents\/MacOS\/rex$/,
    )
    expect(vi.mocked(writeFileSync).mock.calls.find(([path]) => path === "/private/run/serve.sh")?.[1]).toContain(
      `printf '%s\\n' "$(tty)" > '/private/run/owner-tty.txt'`,
    )
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(rexWindow, 555, "1.0.1") // the session reported 1.0.1; the mocked bundle reads 2.15
    expect(assertOwnedTerminalWindow).toHaveBeenCalledWith(rexWindow, 555)
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        process: {
          asserter: "terminfo-admin",
          launchRunId: "private-run",
          workerPid: 555,
          provider: "rex",
          ownerPid: 68127,
          executablePath: rexServer,
          basis: { kind: "session", name: "terminfo-rex-private-run" },
          tty: "/dev/ttys009",
          windowOwnerPid: 57115,
          intendedVersion: "1.0.1",
        },
      },
      undefined,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(rexWindow)
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0].rawReplies["collector.windowDisposal"]).toBe(
      `rex session cleanup: ${closeProof}`,
    )
    expect(vi.mocked(stopOwnedDaemon).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]!,
    )
    expect(vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(saveDaemonProbeRun).mock.invocationCallOrder[0]!,
    )
  })

  test("leak check: a tty still held after Close Session ends the run red by name and saves nothing", async () => {
    vi.mocked(launchRexSession).mockResolvedValue(rexLaunch)
    vi.mocked(closeOwnedTerminalWindow).mockImplementation(() => {
      throw new Error(
        "rex-session-leak: session 01a25e37 (terminfo-rex-private-run) still holds /dev/ttys009 (pids 57123, 57125) after Close Session; Rex Server pid 68127 was not touched",
      )
    })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      await expect(handleApp("rex", {})).rejects.toThrow(
        /rex-session-leak: session 01a25e37 \(terminfo-rex-private-run\) still holds \/dev\/ttys009/,
      )
    } finally {
      error.mockRestore()
      log.mockRestore()
    }
    expect(saveDaemonProbeRun).not.toHaveBeenCalled()
    // The close ran once, before the save; the failure path does not run it a second time.
    expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
  })

  test("a serve-script tty other than the session's refuses by name, probes nothing, and still closes our session", async () => {
    vi.mocked(launchRexSession).mockResolvedValue({ ...rexLaunch, tty: "/dev/ttys004" })
    vi.mocked(closeOwnedTerminalWindow).mockReturnValue(closeProof)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await expect(handleApp("rex", {})).rejects.toThrow(
        "rex owner refused: the serve script recorded /dev/ttys009, but session 01a25e37 opened /dev/ttys004",
      )
      expect(error.mock.calls.flat().join("\n")).toContain(`rex session cleanup: ${closeProof}`)
    } finally {
      error.mockRestore()
    }
    expect(requestDaemonProbe).not.toHaveBeenCalled()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith({ ...rexWindow, tty: "/dev/ttys004" })
  })

  test("stop closes the session from the launch record when no owner was adopted", () => {
    vi.mocked(closeOwnedTerminalWindow).mockReturnValue(closeProof)
    expect(stopLaunchedApp({ name: "Rex", id: "rex" }, { proc: null, rex: rexLaunch })).toBe(
      `rex session cleanup: ${closeProof}`,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(rexWindow)
  })
})

test("the owned-window admission refuses a launch carrying no proof, by the same sentence", () => {
  expect(() => assertOwnedWindowAssertion({ name: "iTerm2", id: "iterm2" }, { proc: null } as AppLaunch)).toThrow(
    "iTerm2 has no owned-window assertion; refusing to collect a run this probe cannot prove it launched",
  )
})

test("Kitty text collection owns a run-local socket and removes it with its one window", async () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stderr: "" } as ReturnType<typeof spawnSync>)
  vi.mocked(parseKittyIdentity).mockReturnValue({
    windowId: 7,
    kittyPid: 777,
    tty: "/dev/ttys009",
    term: "xterm-kitty",
  })
  await handleApp("kitty", {})
  const [binary, args] = vi.mocked(spawnSync).mock.calls[0]!
  expect(captureTerminalAppReceipt).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "kitty", kittyPid: 777 }),
    555,
    "2.15",
    [binary, ...args!],
  )
  expect(spawnSync).toHaveBeenCalledWith(
    "/Applications/kitty.app/Contents/MacOS/kitty",
    [
      "--detach",
      "--instance-group",
      "terminfo-private-run",
      "-1",
      "-o",
      "allow_remote_control=socket-only",
      "--listen-on",
      "unix:/private/run/kitty-private-run.sock",
      "--",
      "/bin/bash",
      "/private/run/serve.sh",
    ],
    { encoding: "utf8", timeout: 15_000 },
  )
  expect(vi.mocked(writeFileSync).mock.calls.find(([path]) => path === "/private/run/serve.sh")?.[1]).toContain(
    "TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'",
  )
  expect(requestDaemonProbe).toHaveBeenCalledWith(
    registration,
    expect.objectContaining({ process: expect.objectContaining({ provider: "kitty", ownerPid: 777 }) }),
    undefined,
  )
  expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(expect.objectContaining({ provider: "kitty", windowId: 7 }))
  expect(removeProbeRun).toHaveBeenCalledWith({
    id: "private-run",
    directory: "/private/run",
    scriptPath: "/private/run/serve.sh",
  })
})

test("a selected probe list reaches the daemon as its exact ids", async () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stderr: "" } as ReturnType<typeof spawnSync>)
  vi.mocked(parseKittyIdentity).mockReturnValue({
    windowId: 7,
    kittyPid: 777,
    tty: "/dev/ttys009",
    term: "xterm-kitty",
  })
  await handleApp("kitty", { probeIds: ["cursor.mode", "kitty.graphics-protocol"] })
  expect(requestDaemonProbe).toHaveBeenCalledWith(
    registration,
    expect.objectContaining({ process: expect.objectContaining({ provider: "kitty" }) }),
    ["cursor.mode", "kitty.graphics-protocol"],
  )
})

test("an omitted selection sends no ids to the daemon", async () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stderr: "" } as ReturnType<typeof spawnSync>)
  vi.mocked(parseKittyIdentity).mockReturnValue({
    windowId: 7,
    kittyPid: 777,
    tty: "/dev/ttys009",
    term: "xterm-kitty",
  })
  await handleApp("kitty", {})
  expect(requestDaemonProbe).toHaveBeenCalledWith(
    registration,
    expect.objectContaining({ process: expect.objectContaining({ provider: "kitty" }) }),
    undefined,
  )
})

// The owned-Mac census found a fresh untitled login window beside the daemon window.
test("an isolated iTerm2 CLI launch verifies -suite marker basis, per-run prefs isolation, and exact-token teardown", async () => {
  const suiteDomain = "dev.terminfo.iterm2.private-run"
  const marker = { flag: "-suite", value: suiteDomain }
  const launch = {
    executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
    marker,
    targets: {
      suiteDomain,
      operatorPrefsPath: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      suitePrefsPath: `/Users/alice/Library/Preferences/${suiteDomain}.plist`,
      appSupportDir: `/Users/alice/Library/Application Support/${suiteDomain}`,
      dotSuiteDir: `/Users/alice/.${suiteDomain}`,
    },
    operatorPrefsBefore: {
      path: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      present: true as const,
      sha256: "a".repeat(64),
    },
    preflightAtEpochSeconds: 1794489720,
    beforeWindowIds: [10],
  }
  const owned = {
    provider: "iterm2" as const,
    windowId: 41,
    tty: "/dev/ttys009",
    ownerPid: 900,
    executablePath: launch.executablePath,
    startedAtEpochSeconds: 1794489721,
    marker,
  }
  vi.mocked(prepareIterm2Launch).mockReturnValue(launch)
  vi.mocked(resolveIterm2Window).mockReturnValue(owned)
  vi.mocked(closeOwnedTerminalWindow).mockReturnValue(undefined)
  await handleApp("iterm2", {})
  expect(
    vi
      .mocked(execFileSync)
      .mock.calls.filter(([path]) => path === "/usr/bin/defaults")
      .map(([, args]) => args),
  ).toEqual([["write", suiteDomain, "OpenNoWindowsAtStartup", "-bool", "YES"]])
  const preferenceWrite = vi.mocked(execFileSync).mock.calls.findIndex(([path]) => path === "/usr/bin/defaults")
  expect(vi.mocked(prepareIterm2Launch).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(execFileSync).mock.invocationCallOrder[preferenceWrite]!,
  )
  expect(vi.mocked(execFileSync).mock.invocationCallOrder[preferenceWrite]).toBeLessThan(
    vi.mocked(spawn).mock.invocationCallOrder[0]!,
  )
  // Project only the launch contract: a failing argv assertion must not dump the inherited environment.
  expect(
    vi.mocked(spawn).mock.calls.map(([command, args, options]) => [
      command,
      args,
      {
        detached: options?.detached,
        stdio: options?.stdio,
      },
    ]),
  ).toEqual([
    [
      launch.executablePath,
      ["-suite", suiteDomain, "--command=/private/run/serve.sh"],
      { detached: true, stdio: "ignore" },
    ],
  ])
  expect(prepareIterm2Launch).toHaveBeenCalledWith("/private/run/serve.sh", launch.executablePath, marker)
  const script = String(vi.mocked(writeFileSync).mock.calls.find(([path]) => path === "/private/run/serve.sh")?.[1])
  expect(script).toContain(`printf '%s\\n' "$(tty)" > '/private/run/owner-tty.txt'`)
  expect(script).toContain("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'")
  expect(resolveIterm2Window).toHaveBeenCalledWith(launch, "/dev/ttys009")
  expect(assertIterm2SuiteLive).toHaveBeenCalledWith(launch)
  expect(vi.mocked(assertIterm2SuiteLive).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(requestDaemonProbe).mock.invocationCallOrder[0]!,
  )
  expect(assertOwnedTerminalWindow).toHaveBeenCalledWith(owned, 555)
  expect(requestDaemonProbe).toHaveBeenCalledWith(
    registration,
    {
      process: {
        asserter: "terminfo-admin",
        launchRunId: "private-run",
        workerPid: 555,
        provider: "iterm2",
        ownerPid: 900,
        executablePath: launch.executablePath,
        basis: { kind: "marker", marker },
        tty: "/dev/ttys009",
        windowId: 41,
        intendedVersion: "2.15",
      },
    },
    undefined,
  )
  expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(owned)
  expect(verifyIterm2IsolationAfterClose).toHaveBeenCalledWith(launch, 42)
  expect(teardownIterm2Suite).toHaveBeenCalledWith(launch)
  expect(vi.mocked(verifyIterm2IsolationAfterClose).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(saveDaemonProbeRun).mock.invocationCallOrder[0]!,
  )
  const writtenRun = vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0] as { rawReplies?: Record<string, string> }
  expect(writtenRun?.rawReplies?.["collector.iterm2Isolation"]).toContain(suiteDomain)
  expect(writtenRun?.rawReplies?.["collector.iterm2Teardown"]).toContain(suiteDomain)
  // The isolated CLI launch, probe and cleanup send iTerm no Apple event.
  expect(vi.mocked(execFileSync).mock.calls.some(([file]) => file === "osascript")).toBe(false)
  expect(removeProbeRun).toHaveBeenCalled()
})

test("an iTerm2 run whose operator prefs sha256 changed refuses to save and still runs suite teardown", async () => {
  const suiteDomain = "dev.terminfo.iterm2.private-run"
  const marker = { flag: "-suite", value: suiteDomain }
  const launch = {
    executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
    marker,
    targets: {
      suiteDomain,
      operatorPrefsPath: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      suitePrefsPath: `/Users/alice/Library/Preferences/${suiteDomain}.plist`,
      appSupportDir: `/Users/alice/Library/Application Support/${suiteDomain}`,
      dotSuiteDir: `/Users/alice/.${suiteDomain}`,
    },
    operatorPrefsBefore: {
      path: "/Users/alice/Library/Preferences/com.googlecode.iterm2.plist",
      present: true as const,
      sha256: "a".repeat(64),
    },
    preflightAtEpochSeconds: 1794489720,
    beforeWindowIds: [10],
  }
  const owned = {
    provider: "iterm2" as const,
    windowId: 41,
    tty: "/dev/ttys009",
    ownerPid: 900,
    executablePath: launch.executablePath,
    startedAtEpochSeconds: 1794489721,
    marker,
  }
  vi.mocked(prepareIterm2Launch).mockReturnValue(launch)
  vi.mocked(resolveIterm2Window).mockReturnValue(owned)
  vi.mocked(closeOwnedTerminalWindow).mockReturnValue(undefined)
  vi.mocked(verifyIterm2IsolationAfterClose).mockImplementationOnce(() => {
    throw new Error("com.googlecode.iterm2.plist changed during run")
  })
  await expect(handleApp("iterm2", {})).rejects.toThrow(/com\.googlecode\.iterm2\.plist changed during run/)
  expect(saveDaemonProbeRun).not.toHaveBeenCalled()
  expect(teardownIterm2Suite).toHaveBeenCalledWith(launch)
})

test("prepares Alacritty with a run-owned config and starts the collector command", () => {
  const prepared = prepareCliLaunch("alacritty", {
    id: "private-run",
    directory: "/private/run",
    scriptPath: "/private/run/serve.sh",
  })
  const binary = "/Applications/Alacritty.app/Contents/MacOS/alacritty"
  const config = "/private/run/alacritty-private-run.toml"
  expect(prepared.spawnPath).toBe(binary)
  expect(prepared.executablePath).toBe(binary)
  expect(prepared.marker).toEqual({ flag: "--config-file", value: config })
  expect(prepared.args).toEqual(["--config-file", config, "-e", "/bin/bash", "-p", "/private/run/serve.sh"])
  expect(writeFileSync).toHaveBeenCalledWith(config, "[window.padding]\nx = 1\ny = 1\n", {
    flag: "wx",
    mode: 0o600,
  })
})

// A second process on the same PTY can invalidate the witness even when the terminal owner is proven.
test.each(["exclusive", "foreign-before", "foreign-after"] as const)(
  "Alacritty's retained launch trace brackets the probe request with exclusive TTY custody: %s",
  async (custody) => {
    const path = "/dev/ttys009"
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue({
      provider: "cli-process",
      ownerPid: 777,
      ownerBirth: {
        pid: 777,
        startedAtEpochSeconds: 1792678806,
        rawLstart: "Thu Oct 22 14:20:06 2026\n",
        observedAt: "2026-10-22T14:21:00.000Z",
        observedByUid: 501,
        observedOnHost: "owned-mac",
      },
      executablePath: "/Applications/Alacritty.app/Contents/MacOS/alacritty",
      marker: { flag: "--config-file", value: "/private/run/alacritty-private-run.toml" },
      tty: path,
    })
    vi.mocked(findOwnedDaemon).mockResolvedValue({
      filepath: "/private/registration",
      registration: { ...registration, terminal: "alacritty" },
    })
    const worker = "p555\nf0\nf1\nf2\n"
    const foreign = "p801\nf4\n"
    const command = vi.mocked(spawnSync).getMockImplementation()!
    vi.mocked(spawnSync).mockImplementation((file, args, options) => {
      if (file !== "/usr/sbin/lsof") return command(file, args, options)
      expect(args).toContain(path)
      const started = vi.mocked(requestDaemonProbe).mock.calls.length !== 0
      const stdout = worker + ((started ? custody === "foreign-after" : custody === "foreign-before") ? foreign : "")
      return { pid: 1, status: 0, signal: null, stdout, stderr: "", output: [null, stdout, ""] }
    })
    const retained = vi.spyOn(collectedRun, "retainCollectedRun").mockReturnValue("/private/out/alacritty.json")
    const shadow = vi.spyOn(collectedRun, "shadowCollectedRun").mockResolvedValue()
    try {
      if (custody !== "exclusive") {
        await expect(handleApp("alacritty", { output: "/private/out" })).rejects.toThrow(/exclusive.*tty.*801/i)
        expect(requestDaemonProbe).toHaveBeenCalledTimes(custody === "foreign-before" ? 0 : 1)
        expect(retained).not.toHaveBeenCalled()
        expect(stopOwnedDaemon).toHaveBeenCalledOnce()
        expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
        return
      }
      await handleApp("alacritty", { output: "/private/out" })
      const trace = retained.mock.calls[0]?.[0].rawReplies["collector.appLaunchTrace"]
      expect(trace && JSON.parse(trace)).toMatchObject({ tty: path, ttyBefore: worker, ttyAfter: worker })
    } finally {
      retained.mockRestore()
      shadow.mockRestore()
    }
  },
)

// The owned Warp route must leave its launch directory as it found it even if no worker registers.
test.each(["no-daemon", "spawn-error", "collision", "running-app"] as const)(
  "Warp launch preserves profile custody: %s",
  async (scenario) => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs")
    const home = fs.mkdtempSync(join(tmpdir(), "terminfo-warp-home-"))
    const directory = join(home, ".warp", "launch_configurations")
    const configuration = join(directory, "terminfo-private-run.yaml")
    const binary = "/Applications/Warp.app/Contents/MacOS/stable"
    vi.mocked(homedir).mockReturnValue(home)
    vi.mocked(lstatSync).mockImplementation(fs.lstatSync)
    vi.mocked(mkdirSync).mockImplementation(fs.mkdirSync)
    vi.mocked(openSync).mockImplementation(fs.openSync)
    vi.mocked(fstatSync).mockImplementation(fs.fstatSync)
    vi.mocked(closeSync).mockImplementation(fs.closeSync)
    vi.mocked(rmdirSync).mockImplementation(fs.rmdirSync)
    vi.mocked(unlinkSync).mockImplementation(fs.unlinkSync)
    vi.mocked(writeFileSync).mockImplementation((file, content, options) => {
      if (typeof file === "number" || String(file).startsWith(home)) fs.writeFileSync(file, content, options)
    })
    const defaultCommands = vi.mocked(spawnSync).getMockImplementation()!
    vi.mocked(spawnSync).mockImplementation((command, args, options) => {
      if (command !== "/bin/ps" || !args?.includes("pid=,comm=")) return defaultCommands(command, args, options)
      const stdout = scenario === "running-app" ? `987 ${binary}\n` : "1 /sbin/launchd\n"
      return { pid: 1, status: 0, signal: null, stdout, stderr: "", output: [null, stdout, ""] }
    })
    vi.mocked(findOwnedDaemon).mockResolvedValue(null)
    const ownedWarp = {
      provider: "cli-process" as const,
      ownerPid: 777,
      ownerBirth: {
        pid: 777,
        startedAtEpochSeconds: 1792678806,
        rawLstart: "Thu Oct 22 14:20:06 2026\n",
        observedAt: "2026-10-22T14:21:00.000Z",
        observedByUid: 501,
        observedOnHost: "owned-mac",
      },
      tty: "/dev/ttys009",
      executablePath: binary,
      marker: { flag: "--", value: "warp://launch/terminfo-private-run" },
    }
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWarp)
    vi.mocked(spawn).mockImplementation((file, args) => {
      expect(file).toBe(binary)
      expect(args).toEqual(["--", "warp://launch/terminfo-private-run"])
      expect(Bun.YAML.parse(fs.readFileSync(configuration, "utf8"))).toEqual({
        name: "terminfo-private-run",
        windows: [
          { tabs: [{ layout: { cwd: "/private/run", commands: [{ exec: "/bin/bash '/private/run/serve.sh'" }] } }] },
        ],
      })
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
      queueMicrotask(() => {
        if (scenario === "spawn-error") child.emit("error", new Error("EACCES Warp binary"))
        else child.emit("spawn")
      })
      return child as unknown as ReturnType<typeof spawn>
    })
    try {
      if (scenario === "collision") {
        fs.mkdirSync(directory, { recursive: true })
        fs.writeFileSync(configuration, "keep this configuration")
      }
      const failure = {
        "no-daemon": /Owned daemon did not register/,
        "spawn-error": /Warp.*EACCES/,
        collision: /EEXIST/,
        "running-app": /Warp.*already running.*987/,
      }[scenario]
      await expect(handleApp("warp", { output: "/private/out" })).rejects.toThrow(failure)
      expect(requestDaemonProbe).not.toHaveBeenCalled()
      expect(spawn).toHaveBeenCalledTimes(scenario === "no-daemon" || scenario === "spawn-error" ? 1 : 0)
      if (scenario === "no-daemon") expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(ownedWarp)
      else expect(closeOwnedTerminalWindow).not.toHaveBeenCalled()
      if (scenario === "collision") expect(fs.readFileSync(configuration, "utf8")).toBe("keep this configuration")
      else expect(fs.existsSync(join(home, ".warp"))).toBe(false)
    } finally {
      vi.mocked(homedir).mockReset()
      fs.rmSync(home, { recursive: true, force: true })
    }
  },
)

describe("WezTerm cli-process arm", () => {
  const ownedWindow = {
    provider: "cli-process" as const,
    ownerPid: 777,
    ownerBirth: {
      pid: 777,
      startedAtEpochSeconds: 1792678806,
      rawLstart: "Thu Oct 22 14:20:06 2026\n",
      observedAt: "2026-10-22T14:21:00.000Z",
      observedByUid: 501,
      observedOnHost: "owned-mac",
    },
    tty: "/dev/ttys009",
    executablePath: "/Applications/WezTerm.app/Contents/MacOS/wezterm-gui",
    marker: { flag: "--config-file", value: "/private/run/wezterm-private-run.lua" },
  }

  // 34076: the hand operation must use the real app lifetime without entering collection.
  // Existing tests exercise collection, so none detects a diagnostic accidentally grading a run.
  test("hand-read retains one own-pane snapshot and closes its fresh fixture without collecting", async () => {
    vi.mocked(realpathSync).mockImplementation((path) =>
      String(path).replace("/Applications/WezTerm.app", "/private/VerifiedWezTerm.app"),
    )
    vi.mocked(existsSync).mockImplementation((path) => !String(path).endsWith("hand-read.json"))
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    vi.mocked(readFileSync).mockImplementation((path) =>
      String(path).endsWith("wezterm-hand-binding.txt")
        ? "private-run\n/private/run/wezterm.sock\n4\n"
        : "/dev/ttys009\n",
    )
    const stdout = '[{"pane_id":4,"cwd":"file:///private/app-reported","size":{"rows":2,"cols":24}}]\n'
    const text = "owned fixture text\n\n"
    const previous = vi.mocked(spawnSync).getMockImplementation()!
    vi.mocked(spawnSync).mockImplementation((file, args, options) => {
      if (String(file).endsWith("/wezterm") && args?.includes("get-text")) {
        return {
          pid: 9,
          status: 0,
          signal: null,
          stdout: Buffer.from(text),
          stderr: Buffer.alloc(0),
          output: [null, Buffer.from(text), Buffer.alloc(0)],
        }
      }
      if (String(file).endsWith("/wezterm") && args?.includes("list")) {
        return { pid: 8, status: 0, signal: null, stdout, stderr: "", output: [null, stdout, ""] }
      }
      return previous(file, args, options)
    })

    const retain = vi.spyOn(collectedRun, "retainCollectedRun").mockReturnValue("/private/unwanted-collection.json")
    try {
      await handleApp("wezterm", { handRead: true, output: "/private/hand" })

      expect(spawn).toHaveBeenCalledTimes(1)
      expect(requestDaemonProbe).not.toHaveBeenCalled()
      expect(retain).not.toHaveBeenCalled()
      expect(readRetainedDaemonProbeResponse).not.toHaveBeenCalled()
      expect(placeCheckedRun).not.toHaveBeenCalled()
      const reads = vi.mocked(spawnSync).mock.calls.filter((call) => call[1]?.includes("list"))
      expect(reads).toHaveLength(1)
      expect(reads[0]?.[0]).toBe("/private/VerifiedWezTerm.app/Contents/MacOS/wezterm")
      expect(reads[0]?.[1]).toEqual([
        "--config-file",
        "/private/run/wezterm-private-run.lua",
        "cli",
        "--no-auto-start",
        "list",
        "--format",
        "json",
      ])
      expect(reads[0]?.[2]?.env?.WEZTERM_UNIX_SOCKET).toBe("/private/run/wezterm.sock")
      expect(reads[0]?.[2]?.env?.WEZTERM_PANE).toBe("4")
      // B2: the list-only journey cannot prove this bound pane was read before its owner closed.
      const textReads = vi
        .mocked(spawnSync)
        .mock.calls.flatMap((call, index) => (call[1]?.includes("get-text") ? [{ call, index }] : []))
      expect(textReads).toHaveLength(1)
      const textRead = textReads[0]!
      expect(textRead.call[0]).toBe("/private/VerifiedWezTerm.app/Contents/MacOS/wezterm")
      expect(textRead.call[1]).not.toContain("--start-line")
      expect(textRead.call[1]?.[textRead.call[1].indexOf("--pane-id") + 1]).toBe("4")
      expect(textRead.call[2]?.env?.WEZTERM_UNIX_SOCKET).toBe("/private/run/wezterm.sock")
      expect(textRead.call[2]?.env?.WEZTERM_PANE).toBe("4")
      const textOrder = vi.mocked(spawnSync).mock.invocationCallOrder[textRead.index]!
      expect(textOrder).toBeLessThan(vi.mocked(stopOwnedDaemon).mock.invocationCallOrder[0]!)
      expect(textOrder).toBeLessThan(vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]!)
      expect(stopOwnedDaemon).toHaveBeenCalledTimes(1)
      expect(closeOwnedTerminalWindow).toHaveBeenCalledExactlyOnceWith(ownedWindow)
      const saved = vi.mocked(writeFileSync).mock.calls.find((call) => String(call[0]).endsWith("hand-read.json"))
      expect(saved).toBeDefined()
      const diagnostic = JSON.parse(String(saved![1]))
      expect(diagnostic).toHaveProperty("bundle.cliPath", reads[0]?.[0])
      expect(diagnostic).toMatchObject({
        primaryFailure: null,
        read: { stdout, pane: { pane_id: 4, cwd: "file:///private/app-reported" } },
        cleanup: { errors: [] },
      })
      expect(JSON.stringify(diagnostic)).toContain(Buffer.from(text).toString("base64"))
      expect(diagnostic).not.toHaveProperty("results")
      expect(JSON.stringify(diagnostic)).not.toContain('"featureId"')
      expect(JSON.stringify(diagnostic)).not.toContain('"grade"')
    } finally {
      retain.mockRestore()
    }
  })

  test("hand-read refuses another app before creating a fixture", async () => {
    await expect(handleApp("ghostty", { handRead: true, output: "/private/hand" })).rejects.toThrow(/WezTerm/)
    expect(createProbeRun).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  // Each row breaks a different boundary of the one hand operation. The old collection
  // journeys cannot detect a wrong socket/pane or a lost primary error in this mode.
  test.each<{
    name: string
    binding?: string
    stdout?: string
    status?: number
    textStatus?: number
    cleanupFailure?: boolean
    ownerFailure?: boolean
    message: RegExp
  }>([
    { name: "missing socket", binding: "private-run\n\n4\n", message: /launch binding/ },
    { name: "stale run", binding: "other-run\n/private/run/wezterm.sock\n4\n", message: /launch binding/ },
    { name: "foreign pane", stdout: '[{"pane_id":9,"cwd":"file:///foreign"}]', message: /0 candidates/ },
    { name: "ambiguous pane", stdout: '[{"pane_id":4,"cwd":"a"},{"pane_id":4,"cwd":"b"}]', message: /2 candidates/ },
    { name: "malformed JSON", stdout: "not-json", message: /invalid JSON/ },
    { name: "CLI failure", status: 2, message: /exit 2/ },
    { name: "missing native rows", stdout: '[{"pane_id":4,"cwd":"file:///private/own"}]', message: /native row count/ },
    { name: "text read and close failure", textStatus: 17, cleanupFailure: true, message: /get-text unavailable/ },
    { name: "read and close failure", status: 2, cleanupFailure: true, message: /exit 2/ },
    // 34076: a cleanup-only failure must not be mislabeled as a primary read failure in CLI JSON.
    { name: "close failure only", cleanupFailure: true, message: /close failed/ },
    { name: "unresolved owner", ownerFailure: true, message: /ambiguous owner/ },
  ])("hand-read preserves $name and only closes an acquired owner", async (fault) => {
    vi.mocked(existsSync).mockImplementation((path) => !String(path).endsWith("hand-read.json"))
    vi.mocked(readFileSync).mockImplementation((path) =>
      String(path).endsWith("wezterm-hand-binding.txt")
        ? (fault.binding ?? "private-run\n/private/run/wezterm.sock\n4\n")
        : "/dev/ttys009\n",
    )
    if (fault.ownerFailure) {
      vi.mocked(resolveOwnedProcessByMarker).mockImplementation(() => {
        throw new Error("ambiguous owner")
      })
    } else vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    if (fault.cleanupFailure) {
      vi.mocked(closeOwnedTerminalWindow).mockImplementation(() => {
        throw new Error("close failed")
      })
    }
    const previous = vi.mocked(spawnSync).getMockImplementation()!
    vi.mocked(spawnSync).mockImplementation((file, args, options) => {
      if (String(file).endsWith("/wezterm") && args?.includes("get-text")) {
        const stdout = Buffer.from("owned diagnostic text\n\n")
        const stderr = Buffer.from("owned text stderr")
        return { pid: 9, status: fault.textStatus ?? 0, signal: null, stdout, stderr, output: [null, stdout, stderr] }
      }
      if (String(file).endsWith("/wezterm") && args?.includes("list")) {
        const stdout = fault.stdout ?? '[{"pane_id":4,"cwd":"file:///private/own","size":{"rows":2,"cols":24}}]'
        return {
          pid: 8,
          status: fault.status ?? 0,
          signal: null,
          stdout,
          stderr: "diagnostic stderr",
          output: [null, stdout, "diagnostic stderr"],
        }
      }
      return previous(file, args, options)
    })
    const summaryLog =
      fault.name === "close failure only" ? vi.spyOn(console, "log").mockImplementation(() => {}) : undefined
    try {
      await expect(handleApp("wezterm", { handRead: true, output: "/private/hand" })).rejects.toThrow(fault.message)
      expect(requestDaemonProbe).not.toHaveBeenCalled()
      expect(placeCheckedRun).not.toHaveBeenCalled()
      expect(stopOwnedDaemon).toHaveBeenCalledTimes(1)
      expect(closeOwnedTerminalWindow).toHaveBeenCalledTimes(fault.ownerFailure ? 0 : 1)
      const saved = vi.mocked(writeFileSync).mock.calls.find((call) => String(call[0]).endsWith("hand-read.json"))
      expect(saved).toBeDefined()
      const diagnostic: unknown = JSON.parse(String(saved![1]))
      expect(diagnostic).toMatchObject({ primaryFailure: summaryLog ? null : expect.stringMatching(fault.message) })
      if (fault.textStatus !== undefined) {
        expect(JSON.stringify(diagnostic)).toContain(Buffer.from("owned diagnostic text\n\n").toString("base64"))
        expect(JSON.stringify(diagnostic)).toContain(Buffer.from("owned text stderr").toString("base64"))
      }
      if (summaryLog) {
        expect(summaryLog).toHaveBeenCalledExactlyOnceWith(expect.any(String))
        const summary: unknown = JSON.parse(String(summaryLog.mock.calls[0]?.[0]))
        expect(summary).toEqual({
          kind: "app-hand-read",
          receipt: "/private/hand/hand-read.json",
          error: expect.stringMatching(/close failed/),
        })
        expect(summary).not.toHaveProperty("primaryFailure")
      }
      expect(diagnostic).toMatchObject({
        cleanup: {
          errors: fault.cleanupFailure || fault.ownerFailure ? expect.arrayContaining([expect.any(String)]) : [],
        },
      })
    } finally {
      summaryLog?.mockRestore()
    }
  })

  test("launches through the CLI with the run-scoped config marker and owns the GUI process", async () => {
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    await handleApp("wezterm", {})
    // The real recipe must deliver private artifacts without measuring Ghostty preferences.
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/serve.sh",
      expect.stringContaining("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'"),
      { flag: "wx", mode: 0o700 },
    )
    expect(vi.mocked(execFileSync).mock.calls.some(([file]) => String(file) === "/usr/bin/defaults")).toBe(false)
    expect(vi.mocked(readFileSync).mock.calls.some(([file]) => String(file).includes("com.mitchellh.ghostty"))).toBe(
      false,
    )
    const [binary, args] = vi.mocked(spawn).mock.calls[0]!
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(ownedWindow, 555, "2.15", [binary, ...args!])
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/wezterm-private-run.lua",
      "return { enable_kitty_keyboard = true }\n",
      {
        flag: "wx",
        mode: 0o600,
      },
    )
    expect(runScopedMarker).toHaveBeenCalledWith({
      appName: "WezTerm",
      runId: "private-run",
      flag: "--config-file",
      value: "/private/run/wezterm-private-run.lua",
    })
    // Compare argv separately: a mismatch must never dump the inherited spawn environment.
    const call = vi.mocked(spawn).mock.calls[0]
    expect(call?.[0]).toBe("/Applications/WezTerm.app/Contents/MacOS/wezterm")
    expect(call?.[1]).toEqual([
      "--config-file",
      "/private/run/wezterm-private-run.lua",
      "start",
      "--always-new-process",
      "--",
      "/bin/bash",
      "-p",
      "/private/run/serve.sh",
    ])
    expect(call?.[2]?.detached).toBe(true)
    expect(call?.[2]?.stdio).toBe("ignore")
    expect(call?.[2]?.env !== undefined).toBe(true)
    expect(findOwnedDaemon).toHaveBeenCalledWith("private-run", expect.any(String), "wezterm")
    expect(resolveOwnedProcessByMarker).toHaveBeenCalledWith({
      executablePath: "/Applications/WezTerm.app/Contents/MacOS/wezterm-gui",
      marker: { flag: "--config-file", value: "/private/run/wezterm-private-run.lua" },
      tty: "/dev/ttys009",
    })
    expect(recordedOwnerTty).toHaveBeenCalledWith("/dev/ttys009\n")
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        process: {
          asserter: "terminfo-admin",
          launchRunId: "private-run",
          workerPid: 555,
          provider: "cli-process",
          ownerPid: 777,
          executablePath: "/Applications/WezTerm.app/Contents/MacOS/wezterm-gui",
          basis: { kind: "marker", marker: { flag: "--config-file", value: "/private/run/wezterm-private-run.lua" } },
          tty: "/dev/ttys009",
          intendedVersion: "2.15",
        },
      },
      undefined,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(ownedWindow)
  })

  test("retains a measured unsupported-signature reason without inventing a receipt", async () => {
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    vi.mocked(captureTerminalAppReceipt).mockReturnValueOnce({
      trace: { argvAbsentReason: "not Developer ID", codesignDetailsRaw: "Identifier=fixture" },
    })
    await handleApp("wezterm", {})
    const saved = vi.mocked(saveDaemonProbeRun).mock.calls[0]![0]
    expect(saved.origin).toEqual({ kind: "collector" })
    expect(saved.rawReplies["collector.appLaunchTrace"]).toBe(
      JSON.stringify({ argvAbsentReason: "not Developer ID", codesignDetailsRaw: "Identifier=fixture" }),
    )
  })

  // #34018 R2 (@dev/17 peer REVISE): the handoff and collision boundary, on the App owner's own
  // suite. A handed identity is one run's name, so it is checked for a live registration first and
  // then reaches the run construction unchanged; a selection that would have to reuse it, or a run
  // already registered under it, refuses before anything is launched or written.
  test("a handed run id is checked for a live daemon and reaches the run construction unchanged", async () => {
    const handed = "0123456789abcdef0123456789abcdef"
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    // A handed id is free (the single no-wait check passes) and the later launch wait still finds
    // the daemon it started, which is the only difference a handed id makes before launch.
    vi.mocked(findOwnedDaemon).mockImplementation(async (_id, _dir, _app, timeout) =>
      timeout === 0 ? null : ({ filepath: "/private/registration", registration } as never),
    )
    vi.mocked(createProbeRun).mockReturnValueOnce({
      id: handed,
      directory: "/private/run",
      scriptPath: "/private/run/serve.sh",
    })
    await handleApp("wezterm", { runId: handed })
    expect(findOwnedDaemon).toHaveBeenNthCalledWith(1, handed, expect.any(String), "wezterm", 0)
    expect(createProbeRun).toHaveBeenCalledWith(handed)
    // Direct local use keeps minting: no id handed in means no collision check and no id passed on.
    vi.mocked(createProbeRun).mockClear()
    vi.mocked(findOwnedDaemon).mockClear()
    await handleApp("wezterm", {})
    expect(createProbeRun).toHaveBeenCalledWith(undefined)
    expect(findOwnedDaemon).toHaveBeenCalledWith("private-run", expect.any(String), "wezterm")
    expect(vi.mocked(findOwnedDaemon).mock.calls.some((call) => call[3] === 0)).toBe(false)
  })

  test("refuses a handed id already registered by a live daemon, before any launch or write", async () => {
    const handed = "fedcba9876543210fedcba9876543210"
    vi.mocked(findOwnedDaemon).mockResolvedValueOnce({ filepath: "/private/registration", registration })
    await expect(handleApp("wezterm", { runId: handed })).rejects.toThrow(
      `run id ${handed} is already registered by a live daemon`,
    )
    expect(findOwnedDaemon).toHaveBeenCalledWith(handed, expect.any(String), "wezterm", 0)
    expect(createProbeRun).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
    expect(writeFileSync).not.toHaveBeenCalled()
  })

  test("refuses a handed id across a multi-app selection before any run starts", async () => {
    const handed = "00112233445566778899aabbccddeeff"
    await expect(handleApp(undefined, { all: true, runId: handed })).rejects.toThrow(
      /--run-id names one run and \d+ apps would run/,
    )
    expect(createProbeRun).not.toHaveBeenCalled()
    expect(findOwnedDaemon).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe("Ghostty cli-process arm", () => {
  const ownedWindow = {
    provider: "cli-process" as const,
    ownerPid: 777,
    ownerBirth: {
      pid: 777,
      startedAtEpochSeconds: 1792678806,
      rawLstart: "Thu Oct 22 14:20:06 2026\n",
      observedAt: "2026-10-22T14:21:00.000Z",
      observedByUid: 501,
      observedOnHost: "owned-mac",
    },
    tty: "/dev/ttys009",
    executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
    marker: { flag: "--config-file", value: "/private/run/ghostty-private-run" },
  }

  test("launches through the binary with the run-scoped config marker and owns the GUI process", async () => {
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    // D2: the script carries the run id, as createProbeRun names it.
    vi.mocked(createProbeRun).mockReturnValue({
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve-private-run.sh",
    })
    await handleApp("ghostty", {})
    const [binary, args] = vi.mocked(spawn).mock.calls[0]!
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(ownedWindow, 555, "2.15", [binary, ...args!])
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/ghostty-private-run",
      "command = /private/run/serve-private-run.sh\nconfirm-close-surface = false\nquit-after-last-window-closed = true\nwindow-save-state = never\n",
      { flag: "wx", mode: 0o600 },
    )
    // Every owned launch's collector gets the artifact directory (31743; Ghostty's D5 route keeps it).
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/serve-private-run.sh",
      expect.stringContaining("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'"),
      { flag: "wx", mode: 0o700 },
    )
    expect(runScopedMarker).toHaveBeenCalledWith({
      appName: "Ghostty",
      runId: "private-run",
      flag: "--config-file",
      value: "/private/run/ghostty-private-run",
    })
    expect(spawn).toHaveBeenCalledWith(
      "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      ["--config-default-files=false", "--config-file=/private/run/ghostty-private-run"],
      { detached: true, stdio: "ignore", env: expect.any(Object) },
    )
    expect(openSync).not.toHaveBeenCalled()
    expect(closeSync).not.toHaveBeenCalled()
    expect(findOwnedDaemon).toHaveBeenCalledWith("private-run", expect.any(String), "ghostty")
    expect(resolveOwnedProcessByMarker).toHaveBeenCalledWith({
      executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      marker: { flag: "--config-file", value: "/private/run/ghostty-private-run" },
      tty: "/dev/ttys009",
    })
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        process: {
          asserter: "terminfo-admin",
          launchRunId: "private-run",
          workerPid: 555,
          provider: "cli-process",
          ownerPid: 777,
          executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
          basis: { kind: "marker", marker: { flag: "--config-file", value: "/private/run/ghostty-private-run" } },
          tty: "/dev/ttys009",
          intendedVersion: "2.15",
        },
      },
      undefined,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(ownedWindow)
    // D4.6: the owner launch record is measured once and retained as the reply a mux proof cites.
    const retained = vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0] as { rawReplies?: Record<string, string> }
    const record = retained.rawReplies?.["collector.outerLaunch"]
    expect(record).toBeDefined()
    expect(JSON.parse(String(record))).toMatchObject({
      launchRunId: "private-run",
      executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      marker: { flag: "--config-file", value: "/private/run/ghostty-private-run" },
      outerTerminal: { pid: 777, startedAtEpochSeconds: 1792678806 },
      bootId: "a1b2c3d4-1111-2222-3333-444455556666",
      autoUpdate: { key: "SUEnableAutomaticChecks", value: "0", plistSha256: expect.any(String) },
    })
    expect(record).toBe(JSON.stringify(JSON.parse(String(record))))
  })

  // D2: the script reaches Ghostty only through the run file's unquoted `command` line, so a path that
  // is relative, belongs to another run or holds anything outside [A-Za-z0-9/._-] refuses by name.
  test.each([
    { name: "a relative path", scriptPath: "private-run/serve.sh" },
    { name: "another run's script", scriptPath: "/private/run/serve-other-run.sh" },
    { name: "a space", scriptPath: "/private/run/serve private-run.sh" },
  ])("refuses $name before writing the run file", ({ scriptPath }) => {
    expect(() => prepareCliLaunch("ghostty", { id: "private-run", directory: "/private/run", scriptPath })).toThrow(
      /^Ghostty script path .*; no launch$/,
    )
    expect(writeFileSync).not.toHaveBeenCalled()
  })

  test("returns the spawned child and records a failed first descriptor close while attempting both closes", () => {
    const child = { unref: vi.fn() }
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
    vi.mocked(openSync).mockReturnValueOnce(101).mockReturnValueOnce(102)
    vi.mocked(closeSync)
      .mockImplementationOnce(() => {
        throw new Error("stdout parent close failed")
      })
      .mockImplementationOnce(() => {})

    const prepared = prepareCliLaunch("ghostty", {
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve-private-run.sh",
    })
    const launched = launchPreparedCli(prepared, "/private/run")

    expect(openSync).toHaveBeenNthCalledWith(1, "/private/run/app.stdout.log", "wx", 0o600)
    expect(openSync).toHaveBeenNthCalledWith(2, "/private/run/app.stderr.log", "wx", 0o600)
    expect(spawn).toHaveBeenCalledWith(prepared.spawnPath, prepared.args, {
      detached: true,
      stdio: ["ignore", 101, 102],
      env: prepared.env,
    })
    expect(closeSync).toHaveBeenNthCalledWith(1, 101)
    expect(closeSync).toHaveBeenNthCalledWith(2, 102)
    expect(launched).toMatchObject({
      proc: child,
      identityPath: prepared.identityPath,
      executablePath: prepared.executablePath,
      marker: prepared.marker,
      diagnosticOutput: {
        stdoutPath: "/private/run/app.stdout.log",
        stderrPath: "/private/run/app.stderr.log",
        parentCloseErrors: ["stdout parent close failed"],
      },
    })
  })

  test("does not spawn after a partial diagnostic-file open and preserves both open and close errors", () => {
    const openError = new Error("stderr open failed")
    const closeError = new Error("stdout parent close failed")
    vi.mocked(openSync)
      .mockReturnValueOnce(201)
      .mockImplementationOnce(() => {
        throw openError
      })
    vi.mocked(closeSync).mockImplementationOnce(() => {
      throw closeError
    })
    const prepared = prepareCliLaunch("ghostty", {
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve-private-run.sh",
    })

    let failure: unknown
    try {
      launchPreparedCli(prepared, "/private/run")
    } catch (cause) {
      failure = cause
    }

    expect(spawn).not.toHaveBeenCalled()
    expect(closeSync).toHaveBeenCalledExactlyOnceWith(201)
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors[0]).toBe(openError)
    expect((failure as AggregateError).errors[1]).toMatchObject({ message: closeError.message })
    expect((failure as Error & { cause?: unknown }).cause).toBe(openError)
  })

  test("preserves a synchronous spawn error and both descriptor-close outcomes", () => {
    const spawnError = new Error("spawn failed")
    const closeError = new Error("stdout parent close failed")
    vi.mocked(openSync).mockReturnValueOnce(301).mockReturnValueOnce(302)
    vi.mocked(spawn).mockImplementationOnce(() => {
      throw spawnError
    })
    vi.mocked(closeSync)
      .mockImplementationOnce(() => {
        throw closeError
      })
      .mockImplementationOnce(() => {})
    const prepared = prepareCliLaunch("ghostty", {
      id: "private-run",
      directory: "/private/run",
      scriptPath: "/private/run/serve-private-run.sh",
    })

    let failure: unknown
    try {
      launchPreparedCli(prepared, "/private/run")
    } catch (cause) {
      failure = cause
    }

    expect(closeSync).toHaveBeenNthCalledWith(1, 301)
    expect(closeSync).toHaveBeenNthCalledWith(2, 302)
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors[0]).toBe(spawnError)
    expect((failure as AggregateError).errors[1]).toMatchObject({ message: closeError.message })
    expect((failure as Error & { cause?: unknown }).cause).toBe(spawnError)
  })
})

// 31743: the directory reaches the run script before ownership is known, so ownership is what gates
// capture. An editor launch whose owner resolution refuses (no live marked process, or more than one)
// never sends the probe request, so its collector gets no owner claim and no row is captured or written.
test.each([
  { input: "cursor", refusal: "no live process runs Cursor carrying the run-scoped marker" },
  { input: "cursor", refusal: "2 live processes run Cursor carrying the run-scoped marker; the owner is ambiguous" },
  { input: "com.microsoft.VSCode", refusal: "no live process runs Code carrying the run-scoped marker" },
  {
    input: "com.microsoft.VSCode",
    refusal: "2 live processes run Code carrying the run-scoped marker; the owner is ambiguous",
  },
])("$input refusing its owner ($refusal) sends no probe and writes no run", async ({ input, refusal }) => {
  vi.mocked(resolveOwnedProcessByMarker).mockImplementation(() => {
    throw new Error(`cli-process owner resolution: ${refusal}`)
  })
  await expect(handleApp(input, {})).rejects.toThrow(refusal)
  expect(requestDaemonProbe).not.toHaveBeenCalled()
  expect(saveDaemonProbeRun).not.toHaveBeenCalled()
  expect(stopOwnedDaemon).toHaveBeenCalledOnce()
})

// Editor recipes deliver a terminal through the extension API without workspace
// tasks or input synthesis. The canonical mixed-case VS Code id also exercises selection.
test.each([
  { input: "cursor", prefix: "cursor", appPath: "/Applications/Cursor.app", executable: "Cursor", helper: "cursor" },
  {
    input: "com.microsoft.VSCode",
    prefix: "vscode",
    appPath: "/Applications/Visual Studio Code.app",
    executable: "Code",
    helper: "code",
  },
])(
  "$input prepares a private editor fixture and forwards the GUI owner assertion",
  async ({ input, prefix, appPath, executable, helper }) => {
    const ownedWindow = {
      provider: "cli-process" as const,
      ownerPid: 778,
      ownerBirth: {
        pid: 778,
        startedAtEpochSeconds: 1792678806,
        rawLstart: "Thu Oct 22 14:20:06 2026\n",
        observedAt: "2026-10-22T14:21:00.000Z",
        observedByUid: 501,
        observedOnHost: "owned-mac",
      },
      tty: "/dev/ttys009",
      executablePath: `${appPath}/Contents/MacOS/${executable}`,
      marker: { flag: "--user-data-dir", value: `/private/run/${prefix}-private-run` },
    }
    vi.mocked(resolveOwnedProcessByMarker).mockReturnValue(ownedWindow)
    await handleApp(input, {})
    expect(spawn).toHaveBeenCalledTimes(1)
    const [spawnPath, args, options] = vi.mocked(spawn).mock.calls[0]!
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(ownedWindow, 555, "2.15", [spawnPath, ...args!])
    const bundleReads = vi
      .mocked(readFileSync)
      .mock.calls.flatMap(([path], index) =>
        String(path).startsWith(`${appPath}/Contents/Resources/`)
          ? [{ path: String(path), order: vi.mocked(readFileSync).mock.invocationCallOrder[index]! }]
          : [],
      )
    if (prefix === "cursor") {
      expect([...new Set(bundleReads.map(({ path }) => path))].sort()).toEqual(
        [...new Set(CURSOR_BUNDLE_PINS.map((pin) => `${appPath}/${pin.file}`))].sort(),
      )
      expect(bundleReads.every(({ order }) => order < vi.mocked(spawn).mock.invocationCallOrder[0]!)).toBe(true)
    } else {
      expect(bundleReads).toEqual([])
    }
    expect(spawnPath).toBe(`${appPath}/Contents/Resources/app/bin/${helper}`)
    expect(args).toEqual([
      "--new-window",
      ...(prefix === "cursor" ? ["--classic", "--skip-onboarding"] : []),
      "--user-data-dir",
      ownedWindow.marker.value,
      "--extensions-dir",
      `/private/run/${prefix}-extensions`,
      ...(prefix === "vscode"
        ? [
            "--shared-data-dir",
            "/private/run/vscode-shared",
            "--agent-plugins-dir",
            "/private/run/vscode-agent-plugins",
            "--agents-user-data-dir",
            "/private/run/vscode-agents-data",
            "--agents-extensions-dir",
            "/private/run/vscode-agents-extensions",
            "--crash-reporter-directory",
            "/private/run/vscode-crash",
          ]
        : []),
      "--extensionDevelopmentPath",
      `/private/run/${prefix}-fixture`,
    ])
    expect(options?.detached).toBe(true)
    expect(options?.stdio).toBe("ignore")
    const env = options?.env
    expect(env?.HOME).toBe(process.env.HOME)
    if (prefix === "cursor") expect(env?.CURSOR_CLI_BLOCK_CURSOR_AGENT).toBe("true")
    if (prefix === "vscode") {
      const cursorKeys = Object.keys(env ?? {})
        .filter((key) => key.startsWith("CURSOR_"))
        .sort()
      expect(cursorKeys).toEqual(
        Object.keys(process.env)
          .filter((key) => key.startsWith("CURSOR_"))
          .sort(),
      )
      expect(cursorKeys.filter((key) => env?.[key] !== process.env[key])).toEqual([])
    }
    const privateDirectories = [
      `${prefix}-private-run`,
      `${prefix}-extensions`,
      `${prefix}-fixture`,
      ...(prefix === "cursor" ? ["cursor-private-run/User", "cursor-private-run/User/globalStorage"] : []),
      ...(prefix === "vscode"
        ? [
            "vscode-private-run/User",
            "vscode-shared",
            "vscode-agent-plugins",
            "vscode-agents-data",
            "vscode-agents-extensions",
            "vscode-crash",
          ]
        : []),
    ]
    expect(vi.mocked(mkdirSync).mock.calls).toEqual(
      privateDirectories.map((directory) => [`/private/run/${directory}`, { mode: 0o700 }]),
    )
    expect(resolveOwnedProcessByMarker).toHaveBeenCalledWith({
      executablePath: ownedWindow.executablePath,
      marker: ownedWindow.marker,
      tty: ownedWindow.tty,
    })
    const writes = vi.mocked(writeFileSync).mock.calls
    expect(writes.every(([path]) => String(path).startsWith("/private/run/"))).toBe(true)
    const manifest = writes.find(([path]) => String(path).endsWith(`${prefix}-fixture/package.json`))
    expect(manifest?.[2]).toEqual({ flag: "wx", mode: 0o600 })
    expect(manifest?.[1]).toBe(
      JSON.stringify({
        name: `terminfo-${prefix}-private-run`,
        publisher: "terminfo",
        version: "0.0.0",
        engines: { vscode: "^1.74.0" },
        main: "./extension.cjs",
        activationEvents: ["onStartupFinished"],
      }),
    )
    const settings = writes.find(([path]) => String(path).endsWith(`${prefix}-private-run/User/settings.json`))
    if (prefix === "vscode") {
      expect(settings?.[2]).toEqual({ flag: "wx", mode: 0o600 })
      expect(JSON.parse(String(settings?.[1]))).toEqual({
        "update.mode": "none",
        "chat.disableAIFeatures": true,
        "workbench.startupEditor": "none",
        "workbench.welcomePage.experimentalOnboarding": false,
        "workbench.panel.opensMaximized": "always",
        "terminal.integrated.tabs.title": "${sequence}${separator}${progress}",
      })
      expect(DatabaseSync).not.toHaveBeenCalled()
    } else {
      // Cursor's updater is Disabled before any check under update.mode "none", so no update toast.
      expect(settings?.[2]).toEqual({ flag: "wx", mode: 0o600 })
      expect(JSON.parse(String(settings?.[1]))).toEqual({
        "update.mode": "none",
        "workbench.panel.opensMaximized": "always",
        "terminal.integrated.tabs.title": "${sequence}${separator}${progress}",
      })
      // Application storage records the command-line prompt as dismissed, so it never schedules.
      expect(DatabaseSync).toHaveBeenCalledWith("/private/run/cursor-private-run/User/globalStorage/state.vscdb")
      expect(sqlite.run).toHaveBeenCalledWith(
        CURSOR_APPLICATION_USER_STORAGE_KEY,
        JSON.stringify({ cmdLineHookState: { ignored: true, timesShown: 0 } }),
      )
      expect(sqlite.close).toHaveBeenCalledTimes(1)
      expect(sqlite.close.mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(spawn).mock.invocationCallOrder[0]!)
    }
    // 31743: an owned editor launch gets the same capture directory as every other owned Mac launch, so
    // its collector can retain evidence; before, only the per-app list and declared recipes received it.
    expect(writeFileSync).toHaveBeenCalledWith(
      "/private/run/serve.sh",
      expect.stringContaining("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'"),
      { flag: "wx", mode: 0o700 },
    )
    const script = writes.find(([path]) => String(path).endsWith(`${prefix}-fixture/extension.cjs`))
    expect(script?.[2]).toEqual({ flag: "wx", mode: 0o600 })
    // The emitted extension's actual activation and native reads are exercised below.
    // Keep this launch test on arguments/private config/owner forwarding, not exact source text.
    expect(script?.[1]).toEqual(expect.any(String))
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        process: expect.objectContaining({
          ownerPid: 778,
          executablePath: ownedWindow.executablePath,
          basis: { kind: "marker", marker: ownedWindow.marker },
        }),
      },
      undefined,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(ownedWindow)
  },
)

describe("Terminal.app app collection", () => {
  test("attaches measured receipt and window disposal proof before the single exclusive raw write", async () => {
    await handleApp("terminal-app", {})
    expect(findOwnedDaemon).toHaveBeenCalledWith("private-run", expect.any(String), "terminal-app")
    expect(captureTerminalAppReceipt).toHaveBeenCalledWith(window, 555, "2.15")
    expect(assertOwnedTerminalWindow).toHaveBeenCalledWith(window, 555)
    expect(requestDaemonProbe).toHaveBeenCalledWith(
      registration,
      {
        terminalApp: {
          asserter: "terminfo-admin",
          launchRunId: "private-run",
          workerPid: 555,
          windowId: 14,
          tabTty: "/dev/ttys003",
          intendedVersion: "2.15",
        },
      },
      undefined,
    )
    const requestOrder = vi.mocked(requestDaemonProbe).mock.invocationCallOrder[0]!
    expect(vi.mocked(captureTerminalAppReceipt).mock.invocationCallOrder[0]).toBeLessThan(requestOrder)
    expect(vi.mocked(assertOwnedTerminalWindow).mock.invocationCallOrder[0]).toBeLessThan(requestOrder)
    expect(vi.mocked(readRetainedDaemonProbeResponse).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(saveDaemonProbeRun).mock.invocationCallOrder[0]!,
    )
    expect(saveDaemonProbeRun).toHaveBeenCalledOnce()
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[1]).toBe("/private/http-responses")
    expect(placeCheckedRun).toHaveBeenCalledWith("/raw/terminal-app.json", {}, undefined, undefined)
    expect(collectedRun.shadowCollectedRun).toHaveBeenCalledOnce()
    expect(collectedRun.shadowCollectedRun).toHaveBeenCalledWith("/raw/terminal-app.json")
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0]).toMatchObject({
      origin: { kind: "collector", appLaunch: receipt },
      rawReplies: {
        "collector.httpResponseSha256": "d".repeat(64),
        "collector.appLaunchTrace": JSON.stringify({ daemonTty: "/dev/ttys003" }),
      },
    })
    expect(stopOwnedDaemon).toHaveBeenCalledOnce()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(window)
    expect(vi.mocked(readRetainedDaemonProbeResponse).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(stopOwnedDaemon).mock.invocationCallOrder[0]!,
    )
    expect(vi.mocked(stopOwnedDaemon).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]!,
    )
    expect(vi.mocked(closeOwnedTerminalWindow).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(saveDaemonProbeRun).mock.invocationCallOrder[0]!,
    )
    expect(closeOwnedTerminalWindow).toHaveBeenCalledTimes(1)
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0].rawReplies["collector.windowDisposal"]).toContain(
      '"remaining":0',
    )
    const script = vi.mocked(writeFileSync).mock.calls.find(([path]) => path === "/private/run/serve.sh")?.[1]
    expect(script).toContain("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'")
    expect(script).toContain("2> '/private/run/worker.stderr.log'")
    expect(removeProbeRun).toHaveBeenCalledOnce()
  })

  test.each(["daemon startup", "daemon stop", "owned close"])(
    "retains the private launch directory after %s failure",
    async (failure) => {
      if (failure === "daemon startup") vi.mocked(findOwnedDaemon).mockResolvedValueOnce(null)
      else if (failure === "daemon stop") {
        vi.mocked(stopOwnedDaemon).mockRejectedValueOnce(new Error("daemon stop failed"))
      } else {
        vi.mocked(closeOwnedTerminalWindow).mockImplementationOnce(() => {
          throw new Error("owned close failed")
        })
      }
      const error = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        await expect(handleApp("terminal-app", {})).rejects.toThrow(
          failure === "daemon startup"
            ? /Owned daemon did not register/
            : failure === "daemon stop"
              ? /daemon stop failed/
              : /owned close failed/,
        )
        expect(saveDaemonProbeRun).not.toHaveBeenCalled()
        expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(window)
        expect(stopOwnedDaemon).toHaveBeenCalledTimes(failure === "daemon startup" ? 0 : 1)
        expect(writeFileSync).toHaveBeenCalledWith("/private/run/collection-error.json", expect.any(String), {
          flag: "wx",
          mode: 0o600,
        })
        expect(removeProbeRun).not.toHaveBeenCalled()
        expect(error.mock.calls.flat().join("\n")).toContain("/private/run")
      } finally {
        error.mockRestore()
      }
    },
  )

  test("a failed receipt refuses raw write and closes only the newly owned windows", async () => {
    vi.mocked(captureTerminalAppReceipt).mockImplementationOnce(() => {
      throw new Error("unsealed snapshot")
    })
    await expect(handleApp("terminal-app", {})).rejects.toThrow(/unsealed snapshot/)
    expect(requestDaemonProbe).not.toHaveBeenCalled()
    expect(saveDaemonProbeRun).not.toHaveBeenCalled()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(window)
  })

  test("a refused window assertion prevents the probe request and raw write", async () => {
    vi.mocked(assertOwnedTerminalWindow).mockImplementationOnce(() => {
      throw new Error("owned Terminal tab TTY changed")
    })
    await expect(handleApp("terminal-app", {})).rejects.toThrow(/tab TTY changed/)
    expect(requestDaemonProbe).not.toHaveBeenCalled()
    expect(saveDaemonProbeRun).not.toHaveBeenCalled()
    expect(stopOwnedDaemon).toHaveBeenCalledOnce()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(window)
  })

  test("retention failure blocks the enriched save", async () => {
    vi.mocked(readRetainedDaemonProbeResponse).mockRejectedValueOnce(
      new Error("private response directory is permissive"),
    )
    await expect(handleApp("terminal-app", {})).rejects.toThrow(/private response directory/)
    expect(saveDaemonProbeRun).not.toHaveBeenCalled()
    expect(stopOwnedDaemon).toHaveBeenCalledOnce()
  })

  test("a placement refusal retains the negative identity trace privately and still cleans up", async () => {
    vi.mocked(verifyTerminalIdentity).mockReturnValueOnce({
      checked: true,
      ok: false,
      reason: "measured reply differs",
    })
    vi.mocked(placeCheckedRun).mockImplementationOnce(() => {
      throw new Error("/raw/terminal-app.json: identity-replies-mismatch")
    })
    await expect(handleApp("terminal-app", {})).rejects.toThrow(/identity-replies-mismatch/)
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[0].rawReplies["collector.identityCheck"]).toBe(
      JSON.stringify({ checked: true, ok: false, reason: "measured reply differs" }),
    )
    expect(saveDaemonProbeRun).toHaveBeenCalledOnce()
    expect(vi.mocked(saveDaemonProbeRun).mock.calls[0]?.[1]).toBe("/private/http-responses")
    expect(stopOwnedDaemon).toHaveBeenCalledOnce()
    expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(window)
  })
})

describe("App version diagnostics", () => {
  // The native WezTerm plist is 0.1.0; its executable reports this build tag instead.
  // Listing and collection use the same private version producer.
  test.each(["wezterm 20240203-110809-5046fc22\n", "", "unexpected version text"])(
    "WezTerm version comes from its executable: %j",
    async (reply) => {
      const output = vi.spyOn(console, "log").mockImplementation(() => {})
      vi.mocked(execFileSync).mockImplementation((file, args = []) => {
        if (String(file).endsWith("/wezterm") && args[0] === "--version") return reply
        if (String(file).endsWith("/stable") && args[0] === "--version") return "Oz v0.2026.12.09.08.19.stable_01\n"
        return String(args.at(-1)).includes("WezTerm.app") ? "0.1.0\n" : "2.15\n"
      })
      try {
        if (reply.startsWith("wezterm ")) {
          await handleApp(undefined, {})
          expect(output.mock.calls.map(([line]) => String(line)).find((line) => line.includes("WezTerm"))).toContain(
            "20240203-110809-5046fc22",
          )
        } else {
          await expect(handleApp(undefined, {})).rejects.toThrow(/WezTerm.*wezterm.*--version/)
        }
        expect(createProbeRun).not.toHaveBeenCalled()
      } finally {
        output.mockRestore()
      }
    },
  )

  // Warp's plist reads 0.2026.12.09.08.19.01 while its binary and session name v0.2026.12.09.08.19.stable_01.
  test.each(["Oz v0.2026.12.09.08.19.stable_01\n", "", "Oz\n"])(
    "Warp version comes from its executable: %j",
    async (reply) => {
      const output = vi.spyOn(console, "log").mockImplementation(() => {})
      vi.mocked(execFileSync).mockImplementation((file, args = []) => {
        if (String(file).endsWith("/stable") && args[0] === "--version") return reply
        if (String(file).endsWith("/wezterm") && args[0] === "--version") return "wezterm 2.15\n"
        return String(args.at(-1)).includes("Warp.app") ? "0.2026.12.09.08.19.01\n" : "2.15\n"
      })
      try {
        if (reply.startsWith("Oz v")) {
          await handleApp(undefined, {})
          expect(output.mock.calls.map(([line]) => String(line)).find((line) => line.includes("Warp"))).toContain(
            "v0.2026.12.09.08.19.stable_01",
          )
        } else {
          await expect(handleApp(undefined, {})).rejects.toThrow(/Warp.*Expected "Oz/)
        }
        expect(createProbeRun).not.toHaveBeenCalled()
      } finally {
        output.mockRestore()
      }
    },
  )

  test.each(["missing plist", "permission denied"])(
    "listing refuses %s instead of printing unknown",
    async (reason) => {
      const cause = new Error(reason)
      vi.mocked(execSync).mockImplementationOnce(() => {
        throw cause
      })
      vi.mocked(execFileSync).mockImplementationOnce(() => {
        throw cause
      })
      await expect(handleApp(undefined, {})).rejects.toMatchObject({
        message: expect.stringMatching(new RegExp(`Ghostty.*Info\\.plist.*${reason}`)),
        cause,
      })
    },
  )

  test("listing refuses an empty version instead of printing unknown", async () => {
    vi.mocked(execSync).mockReturnValueOnce(" \n")
    vi.mocked(execFileSync).mockReturnValueOnce(" \n")
    await expect(handleApp(undefined, {})).rejects.toThrow(/Ghostty.*Info\.plist.*empty/)
  })
})

describe("cli-process stop when the owner was never resolved", () => {
  test("keeps the shim unsignaled and names the marker that may still own a window", () => {
    const kill = vi.fn()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      stopLaunchedApp(
        { name: "WezTerm", id: "wezterm" },
        {
          proc: { kill } as unknown as AppLaunch["proc"],
          marker: { flag: "--config-file", value: "/tmp/terminfo-0f3c9a7d/wezterm.lua" },
        },
      )
      expect(kill).not.toHaveBeenCalled()
      expect(error).toHaveBeenCalledTimes(1)
      const warning = String(error.mock.calls[0]?.[0])
      expect(warning).toContain("WezTerm")
      expect(warning).toContain("--config-file /tmp/terminfo-0f3c9a7d/wezterm.lua")
      expect(warning).toContain("never resolved")
    } finally {
      error.mockRestore()
    }
  })
})

describe("cmux stop closes what the arm opened", () => {
  // The earlier arbitrary-PID case called the host's real kill and could pass solely on ESRCH.
  // Cleanup must use the acquired owner and preserve its close result after the daemon stops.
  test.each(["exited", "reused"] as const)("uses the owned close result for an %s surface", (state) => {
    const restore = vi.fn(() => "line-removed" as const)
    const owner = {
      provider: "cmux" as const,
      ownerPid: 777,
      executablePath: "/Applications/cmux.app/Contents/MacOS/cmux",
      startedAtEpochSeconds: 1794489721,
      tty: "/dev/ttys009",
    }
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    vi.mocked(closeOwnedTerminalWindow).mockImplementationOnce(() => {
      if (state === "reused") throw new Error("fixture owned identity changed; closing nothing")
      return "fixture acquired owner already exited; surface closure unverified"
    })
    const launch: AppLaunch = {
      proc: null,
      terminalWindow: owner,
      cmux: {
        runId: "run-34302-test",
        commandPath: "/private/run/cmux-command.sh",
        startedPid: 987654,
        cmuxPid: 777,
        preflightAtEpochSeconds: 1794489720,
        removedStaleKey: true,
        restore,
      },
    }
    try {
      if (state === "reused") {
        expect(() => stopLaunchedApp({ name: "cmux", id: "cmux" }, launch)).toThrow(/identity changed/)
      } else {
        const proof = stopLaunchedApp({ name: "cmux", id: "cmux" }, launch)
        expect(proof).toContain("already exited; surface closure unverified")
        expect(proof).toContain("line-removed")
      }
      expect(kill).not.toHaveBeenCalled()
      expect(closeOwnedTerminalWindow).toHaveBeenCalledOnce()
      expect(closeOwnedTerminalWindow).toHaveBeenCalledWith(owner)
      expect(restore).toHaveBeenCalledOnce()
    } finally {
      kill.mockRestore()
    }
  })

  // #43068 (@cto fc80bfb4): the stop line is recorded as the close proof, so a close with none refuses by name.
  test("refuses an owner close that returns no proof, after restoring the config", () => {
    const restore = vi.fn(() => "exact" as const)
    vi.mocked(closeOwnedTerminalWindow).mockReturnValueOnce(undefined)
    const launch: AppLaunch = {
      proc: null,
      terminalWindow: {
        provider: "cmux",
        ownerPid: 777,
        executablePath: "/Applications/cmux.app/Contents/MacOS/cmux",
        startedAtEpochSeconds: 1794489721,
        tty: "/dev/ttys009",
      },
      cmux: {
        runId: "run-34302-test",
        commandPath: "/private/run/cmux-command.sh",
        startedPid: 987654,
        cmuxPid: 777,
        preflightAtEpochSeconds: 1794489720,
        removedStaleKey: false,
        restore,
      },
    }
    expect(() => stopLaunchedApp({ name: "cmux", id: "cmux" }, launch)).toThrow(
      "cmux owner close returned no surface absence proof; ghostty config exact",
    )
    expect(restore).toHaveBeenCalledOnce()
  })
})

// Requirement: the emitted extension, not a fake reader, samples its exact native Terminal
// afresh for each phase and still answers when a watcher notification is missed.
// Existing launch tests only create/show a Terminal; they never request or retain an API read.
test.each(["vscode", "cursor"] as const)(
  "%s fixture retains activation-bound fresh native observations with interval delivery",
  async (prefix) => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { randomUUID } = await import("node:crypto")
    const directory = fs.mkdtempSync(join(tmpdir(), "terminfo-editor-observation-"))
    const subscriptions: Array<{ dispose: () => void }> = []
    const intervals: Array<() => unknown> = []
    const watcher = {
      onDidCreate: vi.fn(() => ({ dispose: vi.fn() })),
      onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
      dispose: vi.fn(),
    }
    let rejectPanel = false
    const executeCommand = vi.fn(async () => {
      if (rejectPanel) throw new Error("panel command failed")
    })
    let nativeReads = 0
    let nativeCwd: string | undefined = "file:///native/first"
    const nativeTerminal = {
      name: "native terminal name",
      processId: Promise.resolve(4321),
      get shellIntegration() {
        nativeReads++
        return nativeCwd === undefined
          ? undefined
          : {
              cwd: {
                scheme: "file",
                authority: "",
                path: new URL(nativeCwd).pathname,
                query: "",
                fragment: "",
                toString: () => nativeCwd,
              },
            }
      },
      show: vi.fn(),
      dispose: vi.fn(),
    }
    const createTerminal = vi.fn(() => nativeTerminal)
    try {
      prepareCliLaunch(prefix === "vscode" ? "com.microsoft.VSCode" : prefix, {
        id: "private-run",
        directory,
        scriptPath: join(directory, "serve.sh"),
      })
      const emitted = vi
        .mocked(writeFileSync)
        .mock.calls.find(([path]) => String(path).endsWith(`${prefix}-fixture/extension.cjs`))
      expect(emitted?.[1]).toEqual(expect.any(String))
      const exported: { activate?: (context: { subscriptions: typeof subscriptions }) => unknown } = {}
      runInNewContext(String(emitted?.[1]), {
        exports: exported,
        process: { pid: process.pid },
        setInterval: (callback: () => unknown) => {
          intervals.push(callback)
          return 1
        },
        clearInterval: vi.fn(),
        setTimeout,
        clearTimeout,
        require: (id: string) => {
          if (id === "node:fs") return fs
          if (id === "node:path") return { join }
          if (id === "node:crypto") return { randomUUID }
          if (id !== "vscode") throw new Error(`Unexpected emitted fixture import: ${id}`)
          return {
            version: "native-version",
            env: { appName: `Native ${prefix}` },
            RelativePattern: class {
              constructor(
                readonly base: string,
                readonly pattern: string,
              ) {}
            },
            workspace: { createFileSystemWatcher: vi.fn(() => watcher) },
            commands: { executeCommand },
            window: {
              createTerminal,
              onDidCloseTerminal: vi.fn(() => ({ dispose: vi.fn() })),
              onDidChangeTerminalShellIntegration: vi.fn(() => ({ dispose: vi.fn() })),
            },
          }
        },
      })
      await exported.activate!({ subscriptions })
      expect(createTerminal).toHaveBeenCalledWith({
        shellPath: "/bin/bash",
        shellArgs: ["-p", join(directory, "serve.sh")],
        cwd: directory,
        env: { TERMINFO_EDITOR_RUN_DIRECTORY: directory },
      })
      expect(nativeTerminal.show).toHaveBeenCalledOnce()
      expect(subscriptions.some((value) => value === nativeTerminal)).toBe(true)
      if (prefix === "cursor") {
        expect(executeCommand.mock.calls).toEqual([
          ["workbench.action.closePanel"],
          ["workbench.action.toggleMaximizedPanel"],
        ])
        expect(executeCommand.mock.invocationCallOrder[1]).toBeLessThan(createTerminal.mock.invocationCallOrder[0]!)
      } else expect(executeCommand).not.toHaveBeenCalled()
      const activationPath = join(directory, "editor-activation.json")
      expect(fs.existsSync(activationPath), "generated extension must retain its own activation before requests").toBe(
        true,
      )
      const activation = JSON.parse(fs.readFileSync(activationPath, "utf8")) as {
        runId: string
        activationNonce: string
        extensionPid: number
        app: { name: string; version: string }
        requestPath: string
        replyDirectory: string
      }
      expect(activation).toMatchObject({
        runId: "private-run",
        extensionPid: process.pid,
        app: { name: `Native ${prefix}`, version: "native-version" },
      })
      expect(activation.activationNonce).toEqual(expect.any(String))
      expect(intervals).toHaveLength(1)
      const replies = []
      const nativeReadsBeforeRequests = nativeReads
      for (const [index, cwd] of ["file:///native/first", "file:///native/first", undefined].entries()) {
        nativeCwd = cwd
        const request = {
          runId: "private-run",
          featureId: "extensions.osc633-p",
          phase: `phase-${index}`,
          activationNonce: activation.activationNonce,
          nonce: randomUUID(),
          requestedAt: Date.now(),
          deadline: Date.now() + 5000,
        }
        fs.writeFileSync(activation.requestPath, JSON.stringify(request))
        // Deliberately deliver no watcher event. The production interval must evaluate native state.
        await intervals[0]!()
        const replyPath = join(activation.replyDirectory, `${request.nonce}.json`)
        await vi.waitFor(() => expect(fs.existsSync(replyPath)).toBe(true))
        const reply = JSON.parse(fs.readFileSync(replyPath, "utf8")) as {
          evaluatedAt: number
          sequence: number
          terminal: {
            name: string
            processId: { present: boolean; value?: number }
            shellIntegrationCwd: { present: boolean; value?: string; reason?: string }
          }
        }
        expect(reply).toMatchObject({
          ...request,
          activationNonce: activation.activationNonce,
          extensionPid: process.pid,
          delivery: "interval",
          app: activation.app,
          terminal: { name: "native terminal name", processId: { present: true, value: 4321 } },
        })
        expect(reply.evaluatedAt).toBeGreaterThanOrEqual(request.requestedAt)
        expect(reply.sequence).toBe(index + 1)
        if (cwd === undefined) {
          expect(reply.terminal.shellIntegrationCwd).toMatchObject({ present: false, reason: expect.any(String) })
          expect(reply.terminal.shellIntegrationCwd).not.toHaveProperty("value")
        } else {
          expect(reply.terminal.shellIntegrationCwd).toMatchObject({ present: true, value: cwd })
        }
        replies.push(reply)
      }
      expect(nativeReads - nativeReadsBeforeRequests).toBe(3)
      const first = replies[0]
      const second = replies[1]
      if (first === undefined || second === undefined) throw new Error("Fixture did not return two native replies")
      expect(first.terminal).toEqual(second.terminal)
      expect(first.sequence).not.toBe(second.sequence)
      // A PTY fence does not order delivery to the extension API. A phase requesting a
      // known state must wait for its actual native value, retaining intermediate reads.
      nativeCwd = "file:///native/before-delivery"
      const delayed = {
        runId: "private-run",
        featureId: "extensions.osc633-p",
        phase: "delayed-native-delivery",
        activationNonce: activation.activationNonce,
        nonce: randomUUID(),
        requestedAt: Date.now(),
        deadline: Date.now() + 5000,
        expectedCwd: "file:///native/after-delivery",
      }
      fs.writeFileSync(activation.requestPath, JSON.stringify(delayed))
      await intervals[0]!()
      const delayedPath = join(activation.replyDirectory, `${delayed.nonce}.json`)
      expect(fs.existsSync(delayedPath), "a stale API value must not complete a known-state request").toBe(false)
      nativeCwd = delayed.expectedCwd
      await intervals[0]!()
      await vi.waitFor(() => expect(fs.existsSync(delayedPath)).toBe(true))
      expect(JSON.parse(fs.readFileSync(delayedPath, "utf8"))).toMatchObject({
        nonce: delayed.nonce,
        phase: delayed.phase,
        terminal: { shellIntegrationCwd: { present: true, value: delayed.expectedCwd } },
      })
      const evaluations = fs
        .readFileSync(join(directory, "editor-evaluations.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { nonce: string; terminal: { shellIntegrationCwd: { value: string } } })
        .filter((value) => value.nonce === delayed.nonce)
      expect(evaluations.map((value) => value.terminal.shellIntegrationCwd.value)).toEqual([
        "file:///native/before-delivery",
        delayed.expectedCwd,
      ])
      // #37240 (@cto 4d841f19): only a target request explicitly opting into publishAtDeadline may
      // publish an unchanged CWD near the deadline, marked cwdAtDeadline: true. A control without
      // publishAtDeadline must keep refusing even inside the deadline-300ms window.
      nativeCwd = "file:///native/unchanged"
      const now = Date.now()
      const strictControl = {
        runId: "private-run",
        featureId: "extensions.osc7-cwd",
        phase: "handled-after",
        activationNonce: activation.activationNonce,
        nonce: randomUUID(),
        requestedAt: now - 4400,
        deadline: now + 100,
        expectedCwd: "file:///native/never-arrived",
      }
      fs.writeFileSync(activation.requestPath, JSON.stringify(strictControl))
      await intervals[0]!()
      expect(
        fs.existsSync(join(activation.replyDirectory, `${strictControl.nonce}.json`)),
        "controls without publishAtDeadline must never publish an unchanged CWD",
      ).toBe(false)

      const deadlineTarget = {
        runId: "private-run",
        featureId: "extensions.osc7-cwd",
        phase: "target-after",
        activationNonce: activation.activationNonce,
        nonce: randomUUID(),
        requestedAt: now - 4400,
        deadline: now + 100,
        expectedCwd: "file:///native/never-arrived",
        publishAtDeadline: true,
      }
      fs.writeFileSync(activation.requestPath, JSON.stringify(deadlineTarget))
      await intervals[0]!()
      const deadlinePath = join(activation.replyDirectory, `${deadlineTarget.nonce}.json`)
      await vi.waitFor(() => expect(fs.existsSync(deadlinePath)).toBe(true))
      expect(JSON.parse(fs.readFileSync(deadlinePath, "utf8"))).toMatchObject({
        nonce: deadlineTarget.nonce,
        phase: "target-after",
        cwdAtDeadline: true,
        terminal: { shellIntegrationCwd: { present: true, value: "file:///native/unchanged" } },
      })
      if (prefix === "cursor") {
        rejectPanel = true
        await expect(exported.activate!({ subscriptions: [] })).rejects.toThrow("panel command failed")
        expect(createTerminal).toHaveBeenCalledOnce()
      }
    } finally {
      for (const disposable of subscriptions.reverse()) disposable.dispose()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  },
)

// Requirement (34666, @cto 34666-editor-observer-scope-1245 amendments 1, 2, 4): the emitted extension subscribes
// to the native execution events before its terminal exists, keeps only its own terminal's events, gives start and
// end of one execution object one identity, records command line and exit code with explicit absence, and delivers
// each event in exactly one reply (the window since the previous published reply), so a cached event is never
// relabelled onto a later phase. A missing event API is a named absence, never a crash of the osc633-p route.
// The existing fixture test above has no execution events at all, so it cannot see any of this.
test.each([
  { prefix: "vscode", api: true },
  { prefix: "cursor", api: true },
  { prefix: "vscode", api: false },
] as const)(
  "$prefix fixture binds native execution events to one reply each (event API $api)",
  async ({ prefix, api }) => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { randomUUID, createHash } = await import("node:crypto")
    const directory = fs.mkdtempSync(join(tmpdir(), "terminfo-editor-execution-"))
    const subscriptions: Array<{ dispose: () => void }> = []
    const intervals: Array<() => unknown> = []
    const handlers: { start?: (event: object) => void; end?: (event: object) => void } = {}
    const order: string[] = []
    const nativeTerminal = {
      name: "native terminal name",
      processId: Promise.resolve(4321),
      shellIntegration: undefined,
      show: vi.fn(),
      dispose: vi.fn(),
    }
    const otherTerminal = { name: "another terminal" }
    const subscribe = (kind: "start" | "end") =>
      vi.fn((handler: (event: object) => void) => {
        order.push(`subscribe-${kind}`)
        handlers[kind] = handler
        return { dispose: vi.fn() }
      })
    try {
      prepareCliLaunch(prefix === "vscode" ? "com.microsoft.VSCode" : prefix, {
        id: "private-run",
        directory,
        scriptPath: join(directory, "serve.sh"),
      })
      const emitted = vi
        .mocked(writeFileSync)
        .mock.calls.find(([path]) => String(path).endsWith(`${prefix}-fixture/extension.cjs`))
      const exported: { activate?: (context: { subscriptions: typeof subscriptions }) => unknown } = {}
      runInNewContext(String(emitted?.[1]), {
        exports: exported,
        process: { pid: process.pid },
        setInterval: (callback: () => unknown) => {
          intervals.push(callback)
          return 1
        },
        clearInterval: vi.fn(),
        setTimeout,
        clearTimeout,
        require: (id: string) => {
          if (id === "node:fs") return fs
          if (id === "node:path") return { join }
          if (id === "node:crypto") return { randomUUID, createHash }
          if (id !== "vscode") throw new Error(`Unexpected emitted fixture import: ${id}`)
          return {
            version: "native-version",
            env: { appName: `Native ${prefix}` },
            RelativePattern: class {},
            workspace: {
              createFileSystemWatcher: () => ({
                onDidCreate: () => ({ dispose() {} }),
                onDidChange: () => ({ dispose() {} }),
                dispose() {},
              }),
            },
            commands: { executeCommand: async () => {} },
            window: {
              createTerminal: () => {
                order.push("createTerminal")
                return nativeTerminal
              },
              onDidCloseTerminal: () => ({ dispose() {} }),
              onDidChangeTerminalShellIntegration: () => ({ dispose() {} }),
              ...(api && {
                onDidStartTerminalShellExecution: subscribe("start"),
                onDidEndTerminalShellExecution: subscribe("end"),
              }),
            },
          }
        },
      })
      await exported.activate!({ subscriptions })
      const activation = JSON.parse(fs.readFileSync(join(directory, "editor-activation.json"), "utf8")) as {
        activationNonce: string
        requestPath: string
        replyDirectory: string
        executionApi: Record<"start" | "end", { present: boolean; reason?: string }>
      }
      type Fact = {
        eventSequence: number
        kind: "start" | "end"
        at: number
        execution: string
        startSeen?: boolean
        commandLine: {
          present: boolean
          valueSha256?: string
          valueLength?: number
          confidence?: { present: boolean; value?: number; reason?: string }
          isTrusted?: { present: boolean; value?: boolean; reason?: string }
          reason?: string
        }
        exitCode?: { present: boolean; value?: number; reason?: string }
      }
      const sample = async (phase: string) => {
        const request = {
          runId: "private-run",
          featureId: "extensions.osc633-d",
          phase,
          activationNonce: activation.activationNonce,
          nonce: randomUUID(),
          requestedAt: Date.now(),
          deadline: Date.now() + 5000,
        }
        fs.writeFileSync(activation.requestPath, JSON.stringify(request))
        await intervals[0]!()
        const replyPath = join(activation.replyDirectory, `${request.nonce}.json`)
        await vi.waitFor(() => expect(fs.existsSync(replyPath)).toBe(true))
        return JSON.parse(fs.readFileSync(replyPath, "utf8")) as {
          evaluatedAt: number
          executionApi: typeof activation.executionApi
          executions: Fact[]
          executionWindow: { since: number; until: number; attribution: string }
        }
      }
      if (!api) {
        // Fail named: the absence, the app and version, and the manifest's ^1.74.0 claim are all on record.
        for (const kind of ["start", "end"] as const) {
          expect(activation.executionApi[kind].present).toBe(false)
          expect(activation.executionApi[kind].reason).toContain(`Native ${prefix} native-version`)
          expect(activation.executionApi[kind].reason).toContain("^1.74.0")
        }
        const reply = await sample("initial")
        expect(reply.executionApi).toEqual(activation.executionApi)
        expect(reply.executions).toEqual([])
        return
      }
      expect(activation.executionApi).toEqual({ start: { present: true }, end: { present: true } })
      // Subscribed before the terminal (and so before any stimulus) exists.
      expect(order).toEqual(["subscribe-start", "subscribe-end", "createTerminal"])
      const first = await sample("initial")
      expect(first.executions).toEqual([])
      const ok = { commandLine: { value: "printf ok", confidence: 2, isTrusted: true } }
      const failing = { commandLine: { value: "false", confidence: 1, isTrusted: false } }
      const bare = {}
      handlers.start!({ terminal: otherTerminal, execution: { commandLine: { value: "not ours", confidence: 2 } } })
      handlers.start!({ terminal: nativeTerminal, execution: ok })
      handlers.end!({ terminal: nativeTerminal, execution: ok, exitCode: 0 })
      handlers.start!({ terminal: nativeTerminal, execution: failing })
      handlers.end!({ terminal: nativeTerminal, execution: failing, exitCode: 17 })
      handlers.end!({ terminal: nativeTerminal, execution: bare, exitCode: undefined })
      handlers.end!({ terminal: otherTerminal, execution: bare, exitCode: 1 })
      const target = await sample("target")
      expect(target.executionWindow).toMatchObject({ since: first.evaluatedAt, until: target.evaluatedAt })
      // Co-location in a window is not stimulus attribution, and the fact says so (@dev/11 peer, 34666).
      expect(target.executionWindow.attribution).toContain("not attributed to this request's stimulus")
      const digest = (text: string) => createHash("sha256").update(text).digest("hex")
      expect(target.executions.map((fact) => [fact.kind, fact.execution, fact.commandLine.valueSha256])).toEqual([
        ["start", "execution-1", digest("printf ok")],
        ["end", "execution-1", digest("printf ok")],
        ["start", "execution-2", digest("false")],
        ["end", "execution-2", digest("false")],
        ["end", "execution-3", undefined],
      ])
      // The reply is retained into the committed run record, so it carries no command text (@dev/11 peer, 34666).
      expect(JSON.stringify(target)).not.toContain("printf ok")
      expect(target.executions.map((fact) => fact.eventSequence)).toEqual([1, 2, 3, 4, 5])
      for (const fact of target.executions) {
        expect(fact.at).toBeGreaterThanOrEqual(first.evaluatedAt)
        expect(fact.at).toBeLessThanOrEqual(target.evaluatedAt)
      }
      expect(target.executions[0]!.commandLine).toEqual({
        present: true,
        valueSha256: digest("printf ok"),
        valueLength: 9,
        confidence: { present: true, value: 2 },
        isTrusted: { present: true, value: true },
      })
      expect(target.executions[2]!.commandLine).toMatchObject({
        confidence: { present: true, value: 1 },
        isTrusted: { present: true, value: false },
      })
      expect(target.executions[1]).toMatchObject({ startSeen: true, exitCode: { present: true, value: 0 } })
      expect(target.executions[3]).toMatchObject({ startSeen: true, exitCode: { present: true, value: 17 } })
      expect(target.executions[4]).toMatchObject({
        startSeen: false,
        commandLine: { present: false, reason: expect.any(String) },
        exitCode: { present: false, reason: expect.any(String) },
      })
      expect(target.executions[4]!.exitCode).not.toHaveProperty("value")
      // Delivered once: the next phase starts empty, then carries only what arrived after the target reply.
      // A native command line without confidence or trust records each absence by name.
      const later = { commandLine: { value: "printf later" } }
      const restore = await sample("restore")
      expect(restore.executions).toEqual([])
      handlers.start!({ terminal: nativeTerminal, execution: later })
      const after = await sample("after")
      expect(after.executions.map((fact) => [fact.eventSequence, fact.execution])).toEqual([[6, "execution-4"]])
      expect(after.executions[0]!.commandLine).toMatchObject({
        present: true,
        confidence: { present: false, reason: expect.any(String) },
        isTrusted: { present: false, reason: expect.any(String) },
      })
      // Private evidence keeps every owned event in arrival order; the other terminal's never appear.
      const logged = fs
        .readFileSync(join(directory, "editor-executions.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Fact & { activationNonce: string })
      expect(logged.map((fact) => fact.eventSequence)).toEqual([1, 2, 3, 4, 5, 6])
      expect(logged.every((fact) => fact.activationNonce === activation.activationNonce)).toBe(true)
      // The raw command text lives only in this private run-directory log.
      expect(logged.map((fact) => (fact as unknown as { commandLineValue?: string }).commandLineValue)).toEqual([
        "printf ok",
        "printf ok",
        "false",
        "false",
        undefined,
        "printf later",
      ])
      expect(JSON.stringify(logged)).not.toContain("not ours")
      // A phase awaiting a native event holds its reply until that event arrives or the deadline nears, and says
      // which (34685, @cto 1435 amendment 1): an immediate empty read cannot decide that the callback never comes.
      const awaitPhase = (phase: string, awaitEvent: "start" | "end", deadlineIn: number) => {
        const request = {
          runId: "private-run",
          featureId: "extensions.osc633-c",
          phase,
          activationNonce: activation.activationNonce,
          nonce: randomUUID(),
          requestedAt: Date.now(),
          deadline: Date.now() + deadlineIn,
          awaitEvent,
        }
        fs.writeFileSync(activation.requestPath, JSON.stringify(request))
        return join(activation.replyDirectory, `${request.nonce}.json`)
      }
      type Held = { executions: Fact[]; awaitedEvent: { kind: string; met: boolean } }
      const heldPath = awaitPhase("await-start", "start", 5000)
      await intervals[0]!()
      expect(fs.existsSync(heldPath), "no start event yet: the reply is held").toBe(false)
      handlers.start!({ terminal: nativeTerminal, execution: { commandLine: { value: "awaited" } } })
      await intervals[0]!()
      await vi.waitFor(() => expect(fs.existsSync(heldPath)).toBe(true))
      const held = JSON.parse(fs.readFileSync(heldPath, "utf8")) as Held
      expect(held.awaitedEvent).toEqual({ kind: "start", met: true })
      expect(held.executions.map((fact) => [fact.kind, fact.execution])).toEqual([["start", "execution-5"]])
      const quietPath = awaitPhase("await-quiet", "end", 600)
      await intervals[0]!()
      expect(fs.existsSync(quietPath), "the deadline is not near yet: still held").toBe(false)
      await vi.waitFor(
        async () => {
          await intervals[0]!()
          expect(fs.existsSync(quietPath)).toBe(true)
        },
        { timeout: 2000, interval: 50 },
      )
      const quiet = JSON.parse(fs.readFileSync(quietPath, "utf8")) as Held
      expect(quiet.awaitedEvent).toEqual({ kind: "end", met: false })
      expect(quiet.executions).toEqual([])
    } finally {
      for (const disposable of subscriptions.reverse()) disposable.dispose()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  },
)

describe("the version a run expects (#41973)", () => {
  test("an app whose entry names its session as the version source expects what the session reported at launch", () => {
    // Rex 1.0.1 reports 1.0.1 in its session while its bundles read 1.0.0 (S3 run 20261210-0139, @cto 0c57a949).
    expect(expectedAppVersion({ name: "Rex", versionSource: "session" }, "1.0.0", { sessionVersion: "1.0.1" })).toBe(
      "1.0.1",
    )
    expect(() => expectedAppVersion({ name: "Rex", versionSource: "session" }, "1.0.0", {})).toThrow(
      /Rex declares its session as its version source/,
    )
  })

  test("an app with no declared source keeps the version read before the launch", () => {
    expect(expectedAppVersion({ name: "Ghostty" }, "1.3.1", { sessionVersion: "9.9.9" })).toBe("1.3.1")
  })
})

describe("editor debug log switch (#34529)", () => {
  const run = { id: "a".repeat(32), directory: "/private/run", scriptPath: "/private/run/serve.sh" }

  test.each(["com.microsoft.VSCode", "cursor"] as const)(
    "omits --log debug for %s when no log-traced probe is selected",
    (appId) => {
      const previous = process.env.PROBE_IDS
      try {
        delete process.env.PROBE_IDS
        const noIds = prepareCliLaunch(appId, run)
        expect(noIds.args).not.toContain("--log")
        expect(noIds.env.TERMINFO_EDITOR_LOG_LEVEL).toBeUndefined()

        process.env.PROBE_IDS = "null"
        const fullSuite = prepareCliLaunch(appId, run)
        expect(fullSuite.args).not.toContain("--log")
        expect(fullSuite.env.TERMINFO_EDITOR_LOG_LEVEL).toBeUndefined()

        process.env.PROBE_IDS = JSON.stringify(["sgr.blink", "modes.synchronized-output"])
        const otherProbes = prepareCliLaunch(appId, run)
        expect(otherProbes.args).not.toContain("--log")
        expect(otherProbes.env.TERMINFO_EDITOR_LOG_LEVEL).toBeUndefined()
      } finally {
        if (previous === undefined) delete process.env.PROBE_IDS
        else process.env.PROBE_IDS = previous
      }
    },
  )

  test.each(EDITOR_LOG_TRACED_PROBES)(
    "adds --log debug and TERMINFO_EDITOR_LOG_LEVEL=debug for VS Code and Cursor when %s is selected",
    (probeId) => {
      const previous = process.env.PROBE_IDS
      try {
        delete process.env.PROBE_IDS
        for (const appId of ["com.microsoft.VSCode", "cursor"] as const) {
          const viaArg = prepareCliLaunch(appId, run, [probeId])
          expect(viaArg.args.slice(-2)).toEqual(["--log", "debug"])
          expect(viaArg.env.TERMINFO_EDITOR_LOG_LEVEL).toBe("debug")
        }
        process.env.PROBE_IDS = JSON.stringify([probeId])
        for (const appId of ["com.microsoft.VSCode", "cursor"] as const) {
          const viaEnv = prepareCliLaunch(appId, run)
          expect(viaEnv.args.slice(-2)).toEqual(["--log", "debug"])
          expect(viaEnv.env.TERMINFO_EDITOR_LOG_LEVEL).toBe("debug")
        }
        const alacritty = prepareCliLaunch("alacritty", run, [probeId])
        expect(alacritty.args).not.toContain("--log")
        expect(alacritty.env.TERMINFO_EDITOR_LOG_LEVEL).toBeUndefined()
      } finally {
        if (previous === undefined) delete process.env.PROBE_IDS
        else process.env.PROBE_IDS = previous
      }
    },
  )

  test("refuses malformed PROBE_IDS loudly rather than silently dropping --log debug", () => {
    const previous = process.env.PROBE_IDS
    try {
      process.env.PROBE_IDS = "{not-json"
      expect(() => prepareCliLaunch("com.microsoft.VSCode", run)).toThrow(/Invalid PROBE_IDS JSON/)
      process.env.PROBE_IDS = '{"not":"array"}'
      expect(() => prepareCliLaunch("cursor", run)).toThrow(/expected a JSON array/)
    } finally {
      if (previous === undefined) delete process.env.PROBE_IDS
      else process.env.PROBE_IDS = previous
    }
  })
})

describe("Warp ANSI debug log switch (#34529 Piece 62)", () => {
  const run = { id: "b".repeat(32), directory: "/private/run", scriptPath: "/private/run/serve.sh" }

  test("omits RUST_LOG for Warp when no Piece 62 probe is selected (including OSC 7 and full suite)", () => {
    const previous = process.env.PROBE_IDS
    const prevRust = process.env.RUST_LOG
    try {
      delete process.env.PROBE_IDS
      delete process.env.RUST_LOG
      for (const probeIds of [undefined, ["sgr.bold"], ["extensions.osc7-cwd"]] as const) {
        const prepared = prepareCliLaunch("warp", run, probeIds)
        expect(prepared.env.RUST_LOG).toBeUndefined()
        expect(prepared.env.TERMINFO_WARP_LOG_SWITCH).toBeUndefined()
      }
      process.env.PROBE_IDS = "null"
      const fullSuite = prepareCliLaunch("warp", run)
      expect(fullSuite.env.RUST_LOG).toBeUndefined()
      expect(fullSuite.env.TERMINFO_WARP_LOG_SWITCH).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.PROBE_IDS
      else process.env.PROBE_IDS = previous
      if (prevRust === undefined) delete process.env.RUST_LOG
      else process.env.RUST_LOG = prevRust
    }
  })

  test.each(WARP_DEBUG_LOG_PROBES)(
    "sets RUST_LOG=warp_terminal::model::ansi=debug for Warp (and never other apps) when %s is selected",
    (probeId) => {
      const previous = process.env.PROBE_IDS
      const prevRust = process.env.RUST_LOG
      try {
        delete process.env.PROBE_IDS
        delete process.env.RUST_LOG
        const viaArg = prepareCliLaunch("warp", run, [probeId])
        expect(viaArg.env.RUST_LOG).toBe("warp_terminal::model::ansi=debug")
        expect(viaArg.env.TERMINFO_WARP_LOG_SWITCH).toBe(WARP_LOG_SWITCH)

        process.env.PROBE_IDS = JSON.stringify([probeId])
        const viaEnv = prepareCliLaunch("warp", run)
        expect(viaEnv.env.RUST_LOG).toBe("warp_terminal::model::ansi=debug")
        expect(viaEnv.env.TERMINFO_WARP_LOG_SWITCH).toBe(WARP_LOG_SWITCH)

        const alacritty = prepareCliLaunch("alacritty", run, [probeId])
        expect(alacritty.env.RUST_LOG).toBeUndefined()
        expect(alacritty.env.TERMINFO_WARP_LOG_SWITCH).toBeUndefined()
      } finally {
        if (previous === undefined) delete process.env.PROBE_IDS
        else process.env.PROBE_IDS = previous
        if (prevRust === undefined) delete process.env.RUST_LOG
        else process.env.RUST_LOG = prevRust
      }
    },
  )
})

describe("editor text-blinking non-default setting (#34529)", () => {
  const run = { id: "b".repeat(32), directory: "/private/run", scriptPath: "/private/run/serve.sh" }

  test.each([
    ["com.microsoft.VSCode", "com.microsoft.VSCode-text-blinking", "vscode"],
    ["cursor", "cursor-text-blinking", "cursor"],
  ] as const)(
    "writes terminal.integrated.textBlinking into %s's run-scoped User/settings.json only when named for sgr.blink",
    (appId, settingName, prefix) => {
      const settingsPath = `/private/run/${prefix}-${run.id}/User/settings.json`
      const prevSetting = process.env.RUN_SETTING
      const prevProbes = process.env.PROBE_IDS
      const written = new Map<string, string>()
      const origWrite = vi.mocked(writeFileSync).getMockImplementation()
      const origRead = vi.mocked(readFileSync).getMockImplementation()
      vi.mocked(writeFileSync).mockImplementation(((path: string, data: string) => {
        written.set(String(path), String(data))
      }) as never)
      vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: unknown[]) =>
        written.has(String(path))
          ? written.get(String(path))!
          : origRead
            ? (origRead as (...args: unknown[]) => unknown)(path, ...rest)
            : "/dev/ttys009\n") as never)
      try {
        delete process.env.RUN_SETTING
        delete process.env.PROBE_IDS
        const plain = prepareCliLaunch(appId, run)
        expect(plain.env.TERMINFO_NON_DEFAULT_SETTING).toBeUndefined()
        expect(JSON.parse(written.get(settingsPath)!)).not.toHaveProperty("terminal.integrated.textBlinking")

        written.clear()
        process.env.RUN_SETTING = settingName
        process.env.PROBE_IDS = JSON.stringify(["sgr.blink"])
        const enabled = prepareCliLaunch(appId, run)
        const parsedSettings = JSON.parse(written.get(settingsPath)!)
        expect(parsedSettings["terminal.integrated.textBlinking"]).toBe(true)
        // Written strictly inside run.directory, never into the operator's home folder.
        expect([...written.keys()].every((path) => path.startsWith(run.directory + "/"))).toBe(true)
        const handedOver = JSON.parse(enabled.env.TERMINFO_NON_DEFAULT_SETTING!)
        expect(handedOver).toEqual({
          ...APP_NON_DEFAULT_SETTINGS[settingName],
          launchEvidence: written.get(settingsPath),
        })
        expect(launchEvidenceApplies(handedOver, handedOver.launchEvidence)).toBe(true)
        expect(launchEvidenceApplies(handedOver, JSON.stringify({ "terminal.integrated.textBlinking": false }))).toBe(
          false,
        )

        // Refuses wrong app, extra probes, or full suite.
        const otherApp = appId === "cursor" ? "com.microsoft.VSCode" : "cursor"
        expect(() => prepareCliLaunch(otherApp, run, ["sgr.blink"], settingName)).toThrow(/launch refused/)
        expect(() => prepareCliLaunch(appId, run, ["sgr.blink", "sgr.bold"], settingName)).toThrow(/launch refused/)
        delete process.env.PROBE_IDS
        expect(() => prepareCliLaunch(appId, run, undefined, settingName)).toThrow(/launch refused/)
      } finally {
        if (origWrite) vi.mocked(writeFileSync).mockImplementation(origWrite)
        if (origRead) vi.mocked(readFileSync).mockImplementation(origRead)
        if (prevSetting === undefined) delete process.env.RUN_SETTING
        else process.env.RUN_SETTING = prevSetting
        if (prevProbes === undefined) delete process.env.PROBE_IDS
        else process.env.PROBE_IDS = prevProbes
      }
    },
  )
})

describe("editor font-ligatures setup and non-default setting (#34529)", () => {
  const run = { id: "d".repeat(32), directory: "/private/run", scriptPath: "/private/run/serve.sh" }

  test.each([
    ["com.microsoft.VSCode", "com.microsoft.VSCode-font-ligatures", "vscode"],
    ["cursor", "cursor-font-ligatures", "cursor"],
  ] as const)(
    "writes JetBrains Mono into %s's run-scoped User/settings.json for ligatures and enables fontLigatures only when named",
    (appId, settingName, prefix) => {
      const settingsPath = `/private/run/${prefix}-${run.id}/User/settings.json`
      const prevFont = process.env.TERMINFO_LIGATURE_FONT_FAMILY
      const prevSetting = process.env.RUN_SETTING
      const prevProbes = process.env.PROBE_IDS
      const written = new Map<string, string>()
      const origWrite = vi.mocked(writeFileSync).getMockImplementation()
      const origRead = vi.mocked(readFileSync).getMockImplementation()
      vi.mocked(writeFileSync).mockImplementation(((path: string, data: string) => {
        written.set(String(path), String(data))
      }) as never)
      vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: unknown[]) =>
        written.has(String(path))
          ? written.get(String(path))!
          : origRead
            ? (origRead as (...args: unknown[]) => unknown)(path, ...rest)
            : "/dev/ttys009\n") as never)
      try {
        // Default ligature run: font alone, no fontLigatures.enabled switch.
        process.env.TERMINFO_LIGATURE_FONT_FAMILY = "JetBrains Mono"
        delete process.env.RUN_SETTING
        process.env.PROBE_IDS = JSON.stringify(["extensions.font-ligatures"])
        const fontOnly = prepareCliLaunch(appId, run)
        expect(fontOnly.env.TERMINFO_NON_DEFAULT_SETTING).toBeUndefined()
        const fontOnlySettings = JSON.parse(written.get(settingsPath)!)
        expect(fontOnlySettings["terminal.integrated.fontFamily"]).toBe("JetBrains Mono")
        expect(fontOnlySettings).not.toHaveProperty("terminal.integrated.fontLigatures.enabled")
        expect([...written.keys()].every((path) => path.startsWith(run.directory + "/"))).toBe(true)

        // Switch-on run: both font and terminal.integrated.fontLigatures.enabled = true.
        written.clear()
        process.env.RUN_SETTING = settingName
        const switchOn = prepareCliLaunch(appId, run)
        const switchSettings = JSON.parse(written.get(settingsPath)!)
        expect(switchSettings["terminal.integrated.fontFamily"]).toBe("JetBrains Mono")
        expect(switchSettings["terminal.integrated.fontLigatures.enabled"]).toBe(true)
        const handedOver = JSON.parse(switchOn.env.TERMINFO_NON_DEFAULT_SETTING!)
        expect(handedOver).toEqual({
          ...APP_NON_DEFAULT_SETTINGS[settingName],
          launchEvidence: written.get(settingsPath),
        })
        expect(launchEvidenceApplies(handedOver, handedOver.launchEvidence)).toBe(true)

        // Refuses ligature font on any run that selects another probe.
        delete process.env.RUN_SETTING
        expect(() => prepareCliLaunch(appId, run, ["extensions.font-ligatures", "sgr.bold"])).toThrow(/launch refused/)
      } finally {
        if (origWrite) vi.mocked(writeFileSync).mockImplementation(origWrite)
        if (origRead) vi.mocked(readFileSync).mockImplementation(origRead)
        if (prevFont === undefined) delete process.env.TERMINFO_LIGATURE_FONT_FAMILY
        else process.env.TERMINFO_LIGATURE_FONT_FAMILY = prevFont
        if (prevSetting === undefined) delete process.env.RUN_SETTING
        else process.env.RUN_SETTING = prevSetting
        if (prevProbes === undefined) delete process.env.PROBE_IDS
        else process.env.PROBE_IDS = prevProbes
      }
    },
  )
})

describe("VS Code follow-system non-default setting (#34529)", () => {
  const run = { id: "f".repeat(32), directory: "/private/run", scriptPath: "/private/run/serve.sh" }

  test("writes window.autoDetectColorScheme into VS Code's run-scoped User/settings.json only when named for modes.color-scheme-reporting", () => {
    const appId = "com.microsoft.VSCode"
    const settingName = "com.microsoft.VSCode-follow-system"
    const settingsPath = `/private/run/vscode-${run.id}/User/settings.json`
    const prevSetting = process.env.RUN_SETTING
    const prevProbes = process.env.PROBE_IDS
    const written = new Map<string, string>()
    const origWrite = vi.mocked(writeFileSync).getMockImplementation()
    const origRead = vi.mocked(readFileSync).getMockImplementation()
    vi.mocked(writeFileSync).mockImplementation(((path: string, data: string) => {
      written.set(String(path), String(data))
    }) as never)
    vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: unknown[]) =>
      written.has(String(path))
        ? written.get(String(path))!
        : origRead
          ? (origRead as (...args: unknown[]) => unknown)(path, ...rest)
          : "/dev/ttys009\n") as never)
    try {
      // Plain run without the setting stays unchanged.
      delete process.env.RUN_SETTING
      process.env.PROBE_IDS = JSON.stringify(["modes.color-scheme-reporting"])
      const plain = prepareCliLaunch(appId, run)
      expect(plain.env.TERMINFO_NON_DEFAULT_SETTING).toBeUndefined()
      expect(JSON.parse(written.get(settingsPath)!)).not.toHaveProperty("window.autoDetectColorScheme")

      // Named run writes window.autoDetectColorScheme = true and hands over store readback.
      written.clear()
      process.env.RUN_SETTING = settingName
      const enabled = prepareCliLaunch(appId, run)
      const parsedSettings = JSON.parse(written.get(settingsPath)!)
      expect(parsedSettings["window.autoDetectColorScheme"]).toBe(true)
      expect([...written.keys()].every((path) => path.startsWith(run.directory + "/"))).toBe(true)
      const handedOver = JSON.parse(enabled.env.TERMINFO_NON_DEFAULT_SETTING!)
      expect(handedOver).toEqual({
        ...APP_NON_DEFAULT_SETTINGS[settingName],
        launchEvidence: written.get(settingsPath),
      })
      expect(launchEvidenceApplies(handedOver, handedOver.launchEvidence)).toBe(true)
      expect(launchEvidenceApplies(handedOver, JSON.stringify({ "window.autoDetectColorScheme": false }))).toBe(false)

      // Refuses unknown name, wrong app, extra probe, or full suite.
      expect(() =>
        prepareCliLaunch(appId, run, ["modes.color-scheme-reporting"], "com.microsoft.VSCode-follow-unknown"),
      ).toThrow(/launch refused/)
      expect(() => prepareCliLaunch("cursor", run, ["modes.color-scheme-reporting"], settingName)).toThrow(
        /launch refused/,
      )
      expect(() => prepareCliLaunch(appId, run, ["modes.color-scheme-reporting", "sgr.bold"], settingName)).toThrow(
        /launch refused/,
      )
      delete process.env.PROBE_IDS
      expect(() => prepareCliLaunch(appId, run, undefined, settingName)).toThrow(/launch refused/)
    } finally {
      if (origWrite) vi.mocked(writeFileSync).mockImplementation(origWrite)
      if (origRead) vi.mocked(readFileSync).mockImplementation(origRead)
      if (prevSetting === undefined) delete process.env.RUN_SETTING
      else process.env.RUN_SETTING = prevSetting
      if (prevProbes === undefined) delete process.env.PROBE_IDS
      else process.env.PROBE_IDS = prevProbes
    }
  })
})
