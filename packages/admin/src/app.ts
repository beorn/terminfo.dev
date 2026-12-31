import {
  aggregateCurrentResults,
  currentCoverageSentence,
  currentSupportedShare,
} from "../../../docs/data/release-scope.ts"
/**
 * App probe mechanism — launch macOS terminal apps with serve daemon, probe via HTTP.
 *
 * Approach: launch terminal binary directly with `serve --start` command,
 * wait for daemon to register, probe it via HTTP, save results, kill the terminal.
 *
 * This avoids AppleScript keystrokes (which many terminals block) and uses
 * the full 128-probe set from the serve daemon.
 */

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import {
  EDITOR_LOG_TRACED_PROBES,
  WARP_DEBUG_LOG_PROBES,
  WARP_LOG_SWITCH,
  type NonDefaultSettingDeclaration,
} from "@terminfo/probe-defs"
import NON_DEFAULT_SETTINGS from "./non-default-settings.json" with { type: "json" }
import { dirname, isAbsolute, join } from "node:path"
import {
  createProbeRun,
  findOwnedDaemon,
  readRecordedDraftFailure,
  readRetainedDaemonProbeResponse,
  removeProbeRun,
  requestDaemonProbe,
  saveDaemonProbeRun,
  shellQuote,
  stopOwnedDaemon,
  type DaemonRegistration,
  type OwnedDaemon,
  type Run,
} from "../../terminfo.dev/src/daemon-client.ts"
import { expiredCollectionRun, rowsFromDraft } from "../../terminfo.dev/src/flush-expired-collection.ts"
import { homedir } from "node:os"
import { verifyTerminalIdentity } from "../../terminfo.dev/src/identity-guard.ts"
import { readWindowsWezTermRows } from "../../terminfo.dev/src/windows-wezterm-text.ts"
import { captureTerminalAppReceipt, launchTerminalWindow } from "./terminal-app-receipt.ts"
import {
  assertPrivateCollectionOutput,
  retainCollectedRun,
  shadowCollectedRun,
  writeCollectedRun,
} from "./collected-run.ts"
import { serveCommand } from "./serve-command.ts"
import { prepareOwnedWarpLaunch, WARP_BINARY_PATH, warpLaunchUri, warpRunName } from "./warp-launch.ts"
import { serializeOuterLaunchRecord } from "./outer-launch.ts"
import { KITTY_BINARY_PATH } from "./kitty-binary.ts"
import { APP_BUNDLE_IDS } from "../../terminfo.dev/src/app-bundles.ts"
import {
  launchCmuxInitialCommand,
  type CmuxInitialCommandLaunch,
} from "../../terminfo.dev/src/cmux-initial-command-launch.ts"
import {
  defaultRexLaunchDeps,
  launchRexSession,
  REX_GUI_EXECUTABLE_PATH,
  rexServerExecutablePath,
  type RexSessionLaunch,
} from "../../terminfo.dev/src/rex-session-launch.ts"
import { assertCursorBundlePinsShipped, dismissCursorCommandLinePrompt } from "./cursor-onboarding.ts"
import {
  assertIterm2SuiteLive,
  prepareIterm2Launch,
  resolveIterm2Window,
  teardownIterm2Suite,
  verifyIterm2IsolationAfterClose,
  type Iterm2Launch,
} from "./iterm2-launch.ts"
import {
  accountProcessesRunning,
  assertOwnedTerminalWindow,
  closeOwnedTerminalWindow,
  cmuxOwnedProcess,
  kittyOwnedProcess,
  parseKittyIdentity,
  rexOwnedProcess,
  recordedOwnerTty,
  readProcessBirth,
  resolveOwnedProcessByMarker,
  type CmuxWindow,
  type OwnedTerminalWindow,
  type KittyWindow,
  type RexWindow,
  type TerminalAppWindow,
} from "../../terminfo.dev/src/terminal-app-window.ts"
import type { ProcessOwnerAssertion } from "../../terminfo.dev/src/owned-terminal.ts"
import { run, runScopedMarker, tty, type ProcessMarker } from "../../terminfo.dev/src/owned-process.ts"
import {
  snapshotTerminalAppPlist,
  verifyTerminalAppPlistIsolation,
  type TerminalAppPlistSnapshot,
} from "./terminal-app-plist.ts"

const DAEMON_DIR = join(homedir(), ".terminfo-dev", "daemons")
const cursorBundle = existsSync("/Applications/Grok Build.app")
  ? "/Applications/Grok Build.app"
  : "/Applications/Cursor.app"

// ── App definitions ──

interface AppDef {
  name: string
  id: string // used in result filenames
  appPath: string
  binaryPath: string // direct path to the executable
  bundleId: string
  /** Where the version a run expects comes from, when not the bundle read before the launch: "session" is the
   * TERM_PROGRAM_VERSION the launched session's own environment names (#41973, @cto 0c57a949). */
  versionSource?: "session"
  /** A GUI app whose CLI hands the window to an already-resolved owner process. The owner is proven by
   * the run-scoped marker in its argv, never by the CLI shim's pid, which may exit after the handoff.
   * No recipe lands until its marker is measured on that reviewed head on a real host (28018). */
  cliLaunch?: {
    /** The binary the launch spawns. A CLI that hands off and then execs into the GUI belongs here
     * (`wezterm` execs into `wezterm-gui`), so the spawn path and the owner path are separate. */
    spawnPath: string
    /** The GUI owner binary the marker must be found on; never the CLI shim. */
    executablePath: string
    /** The argv flag whose value carries the run id. */
    markerFlag: string
    /** The marker value, derived from the run. It must contain the run id and no whitespace; both are
     * refused at launch rather than surfacing later as a misleading "no live process". */
    markerValue: (run: Run) => string
    /** The launch arguments, given the serve script and the run-scoped marker value. */
    args: (script: string, markerValue: string) => string[]
    /** App CLI configuration scoped to this launch, never the operator's profile. */
    env?: Record<string, string>
    /** Run-scoped files the marker refers to, written once the marker is validated and before the
     * launch. A marker that names a config file needs that file to exist; no other app needs this. */
    prepare?: (
      run: Run,
      markerValue: string,
      nonDefaultSetting?: NonDefaultSettingDeclaration,
      ligatureFontFamily?: string,
    ) => void
    /** #44175 (@cto bad6bc50): the setting prepare turns on that the app ships off; the run records it with the
     * config text prepare wrote, read back from the marker file, so a row cannot claim a setting the launch skipped. */
    nonDefaultSetting?: NonDefaultSettingDeclaration
  }
}

/** The one declaration per app (non-default-settings.json), shared with the Linux launcher and the macOS CI step. */
export const APP_NON_DEFAULT_SETTINGS: Readonly<Record<string, NonDefaultSettingDeclaration>> = (() => {
  const { $comment: _comment, ...apps } = NON_DEFAULT_SETTINGS as Record<string, unknown>
  return apps as Record<string, NonDefaultSettingDeclaration>
})()

/** The WezTerm Lua config line that applies a declared setting: "return { enable_kitty_keyboard = true }". */
export function weztermConfigText(setting: NonDefaultSettingDeclaration): string {
  return `return { ${setting.setting} = ${setting.value} }\n`
}

/** Ghostty's disposable config file, named with the run id so the marker satisfies runScopedMarker. */
const ghosttyConfigPath = (run: Run): string => join(run.directory, `ghostty-${run.id}`)

/**
 * The ONE argv every owned Ghostty launch uses (@cto D2, #30518). Ghostty's args.zig reads only
 * `--key=value`, so the two-token `--config-file <path>` this replaces was never read, and `-e` on a
 * direct spawn raised Ghostty's "Allow Ghostty to execute" alert. The run file's `command` runs the script.
 */
const ghosttyLaunchArgv = (runFile: string): string[] => ["--config-default-files=false", `--config-file=${runFile}`]

/** D2: the run file is exactly four lines. Its `command` line is unquoted, so the script path must be
 * absolute, carry this run's id and hold only [A-Za-z0-9/._-]; anything else refuses by name. */
function ghosttyRunFile(run: Run): string {
  const script = run.scriptPath
  const outside = [...new Set([...script].filter((char) => !/[A-Za-z0-9/._-]/.test(char)))]
  if (!isAbsolute(script) || !script.includes(run.id) || outside.length > 0) {
    throw new Error(
      `Ghostty script path ${JSON.stringify(script)} must be absolute, carry run id ${run.id} and hold only [A-Za-z0-9/._-] (outside: ${JSON.stringify(outside)}); no launch`,
    )
  }
  const lines = [
    `command = ${script}`,
    "confirm-close-surface = false",
    "quit-after-last-window-closed = true",
    "window-save-state = never",
  ]
  return `${lines.join("\n")}\n`
}

/** WezTerm's disposable config file, named with the run id so the marker satisfies runScopedMarker. */
const weztermConfigPath = (run: Run): string => join(run.directory, `wezterm-${run.id}.lua`)

function prepareEditorFixture(run: Run, markerValue: string, prefix: "cursor" | "vscode"): void {
  let shell = { shellPath: "/bin/bash", shellArgs: ["-p", run.scriptPath] }
  if (prefix === "vscode" && process.platform === "win32") {
    const systemRoot = process.env.SystemRoot
    if (!systemRoot || !isAbsolute(systemRoot)) {
      throw new Error("The Windows VS Code fixture requires an absolute SystemRoot to locate Windows PowerShell")
    }
    shell = {
      shellPath: join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      shellArgs: ["-NoProfile", "-NoLogo", "-ExecutionPolicy", "Bypass", "-File", run.scriptPath],
    }
  }
  const fixture = join(run.directory, `${prefix}-fixture`)
  for (const directory of [markerValue, join(run.directory, `${prefix}-extensions`), fixture]) {
    mkdirSync(directory, { mode: 0o700 })
  }
  writeFileSync(
    join(fixture, "package.json"),
    JSON.stringify({
      name: `terminfo-${prefix}-${run.id}`,
      publisher: "terminfo",
      version: "0.0.0",
      engines: { vscode: "^1.74.0" },
      main: "./extension.cjs",
      activationEvents: ["onStartupFinished"],
    }),
    { flag: "wx", mode: 0o600 },
  )
  const terminal = {
    ...shell,
    cwd: run.directory,
    env: { TERMINFO_EDITOR_RUN_DIRECTORY: run.directory },
  }
  const terminalJson = JSON.stringify(terminal)
  const extension = `const vscode = require("vscode");
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
exports.activate = async (context) => {
${prefix === "cursor" ? '  await vscode.commands.executeCommand("workbench.action.closePanel");\n  await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");' : ""}
  const directory = ${JSON.stringify(run.directory)};
  const runId = ${JSON.stringify(run.id)};
  const activationNonce = randomUUID();
  const requestPath = join(directory, "editor-request.json");
  const replyDirectory = join(directory, "editor-replies-" + activationNonce);
  const app = { name: vscode.env.appName, version: vscode.version };
  if (typeof app.name !== "string" || !app.name || typeof app.version !== "string" || !app.version) {
    throw new Error("Editor fixture has no native App name/version");
  }
  fs.mkdirSync(replyDirectory, { mode: 0o700 });
  // Same-user files prove correlation with this activation, not which process wrote them.
  const activation = { runId, activationNonce, extensionPid: process.pid,
    activatedAt: Date.now(), app, requestPath, replyDirectory,
    evidenceLimit: "Same-user files prove correlation with this activation, not which process wrote them" };
  const publish = (path, value) => {
    const temporary = path + "." + randomUUID() + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    try { fs.linkSync(temporary, path); } finally { fs.unlinkSync(temporary); }
  };
  let terminal;
  let closed = false;
  let busy = false;
  let sequence = 0;
  let lastRequest;
  let lastEvaluation;
  const errors = join(directory, "editor-reader-errors.jsonl");
  // Native execution events (34666): own terminal only, one identity per execution object, explicit absence, and
  // each event delivered in exactly one reply: the window since the previous published reply. Never relabelled.
  const executionIds = new WeakMap();
  let executionCount = 0;
  let eventSequence = 0;
  let pendingExecutions = [];
  let executionWindowSince = activation.activatedAt;
  const executionApi = {};
  const recordExecution = (kind, event) => {
    if (closed || !terminal || !event || event.terminal !== terminal) return;
    try {
      const execution = event.execution;
      let id = execution ? executionIds.get(execution) : undefined;
      const firstSeen = id === undefined;
      if (firstSeen) {
        id = "execution-" + ++executionCount;
        if (execution) executionIds.set(execution, id);
      }
      const line = execution ? execution.commandLine : undefined;
      const field = (value, name) => value === undefined
        ? { present: false, reason: "Native execution.commandLine." + name + " is undefined" } : { present: true, value };
      const text = line && typeof line.value === "string" ? line.value : undefined;
      // The reply is retained into the committed run record, so it carries the command text's digest and length
      // only; the text itself stays in this run's private editor-executions.jsonl.
      const fact = { eventSequence: ++eventSequence, kind, at: Date.now(), execution: id,
        ...(kind === "end" ? { startSeen: !firstSeen } : {}),
        commandLine: line === undefined || line === null
          ? { present: false, reason: execution ? "Native execution.commandLine is undefined" : "Native event has no execution object" }
          : text === undefined
            ? { present: false, reason: "Native execution.commandLine.value is not a string",
                confidence: field(line.confidence, "confidence"), isTrusted: field(line.isTrusted, "isTrusted") }
            : { present: true, valueSha256: createHash("sha256").update(text).digest("hex"), valueLength: text.length,
                confidence: field(line.confidence, "confidence"), isTrusted: field(line.isTrusted, "isTrusted") },
        ...(kind === "end" ? { exitCode: event.exitCode === undefined
          ? { present: false, reason: "Native end event exitCode is undefined" }
          : { present: true, value: event.exitCode } } : {}) };
      pendingExecutions.push(fact);
      fs.appendFileSync(join(directory, "editor-executions.jsonl"),
        JSON.stringify({ runId, activationNonce, ...fact, ...(text === undefined ? {} : { commandLineValue: text }) }) + "\\n",
        { mode: 0o600 });
    } catch (error) {
      fs.appendFileSync(errors, JSON.stringify({ runId, activationNonce, extensionPid: process.pid, at: Date.now(),
        delivery: "execution-" + kind, status: "failed", reason: error.message || String(error) }) + "\\n", { mode: 0o600 });
    }
  };
  for (const [kind, name] of [["start", "onDidStartTerminalShellExecution"], ["end", "onDidEndTerminalShellExecution"]]) {
    if (typeof vscode.window[name] !== "function") {
      executionApi[kind] = { present: false, reason: "Native vscode.window." + name + " is absent in " + app.name + " " +
        app.version + "; the fixture manifest declares engines ^1.74.0" };
    } else {
      executionApi[kind] = { present: true };
      context.subscriptions.push(vscode.window[name]((event) => recordExecution(kind, event)));
    }
  }
  activation.executionApi = executionApi;
  const observe = async (delivery) => {
    if (closed || busy || !terminal) return;
    let request;
    let timer;
    try {
      let text;
      try { text = fs.readFileSync(requestPath, "utf8"); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
      if (text === lastRequest) return;
      lastRequest = text;
      request = JSON.parse(text);
      if (request.runId !== runId || request.activationNonce !== activationNonce ||
          typeof request.nonce !== "string" || !/^[a-f0-9-]{36}$/.test(request.nonce) ||
          typeof request.featureId !== "string" || typeof request.phase !== "string" ||
          (request.expectedCwd !== undefined && typeof request.expectedCwd !== "string") ||
          (request.publishAtDeadline !== undefined && typeof request.publishAtDeadline !== "boolean") ||
          (request.awaitEvent !== undefined && request.awaitEvent !== "start" && request.awaitEvent !== "end") ||
          !Number.isFinite(request.requestedAt) || !Number.isFinite(request.deadline) ||
          request.deadline <= request.requestedAt) {
        throw new Error("Editor request has invalid activation/run/phase/nonce/deadline binding");
      }
      if (Date.now() > request.deadline) throw new Error("Editor request deadline expired before evaluation");
      busy = true;
      const pid = await Promise.race([
        terminal.processId,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Editor processId deadline expired")),
            Math.max(0, Math.min(5000, request.deadline - Date.now())));
        }),
      ]);
      if (closed || Date.now() > request.deadline) throw new Error("Editor terminal closed or request deadline expired");
      const integration = terminal.shellIntegration;
      const cwd = integration && integration.cwd;
      const evaluatedAt = Date.now();
      const reply = {
        runId, featureId: request.featureId, phase: request.phase, nonce: request.nonce,
        requestedAt: request.requestedAt, deadline: request.deadline,
        activationNonce, extensionPid: process.pid, app, evaluatedAt,
        sequence: ++sequence, delivery, status: "observed",
        executionApi, executions: pendingExecutions.slice(),
        ...(request.awaitEvent === undefined ? {} : { awaitedEvent: { kind: request.awaitEvent,
          met: pendingExecutions.some((fact) => fact.kind === request.awaitEvent) } }),
        executionWindow: { since: executionWindowSince, until: evaluatedAt,
          attribution: "window-only: events that arrived since the previous published reply; not attributed to this request's stimulus" },
        terminal: {
          name: terminal.name,
          processId: pid === undefined ? { present: false, reason: "Native terminal.processId is undefined" }
            : { present: true, value: pid },
          shellIntegrationCwd: cwd === undefined
            ? { present: false, reason: integration === undefined
                ? "Native terminal.shellIntegration is undefined" : "Native terminal.shellIntegration.cwd is undefined" }
            : { present: true, value: cwd.toString(), components: {
                scheme: cwd.scheme, authority: cwd.authority, path: cwd.path, query: cwd.query, fragment: cwd.fragment } },
        },
      };
      lastEvaluation = reply;
      fs.appendFileSync(join(directory, "editor-evaluations.jsonl"), JSON.stringify(reply) + "\\n", { mode: 0o600 });
      if (request.expectedCwd !== undefined &&
          (!reply.terminal.shellIntegrationCwd.present || reply.terminal.shellIntegrationCwd.value !== request.expectedCwd)) {
        // #37240 (@cto 4d841f19): only an explicit target read opting into publishAtDeadline may
        // publish an unchanged CWD at the deadline bound, marked cwdAtDeadline: true so it is
        // never passed off as a change event. Controls and restoration keep strict refusal.
        if (request.publishAtDeadline === true && Date.now() >= request.deadline - 300) {
          reply.cwdAtDeadline = true;
        } else {
          // The existing deadline-bounded interval or API event will evaluate the native object again.
          // An unchanged cached value must not complete a known-state phase.
          lastRequest = undefined;
          return;
        }
      }
      if (reply.awaitedEvent && !reply.awaitedEvent.met && Date.now() < request.deadline - 300) {
        // 34685: a phase awaiting a native execution event holds until it arrives or the deadline nears, then
        // publishes what it has, so an empty answer is bounded by the deadline rather than read immediately.
        lastRequest = undefined;
        return;
      }
      const replyPath = join(replyDirectory, request.nonce + ".json");
      try {
        publish(replyPath, reply);
      } finally {
        // Delivered once the reply exists, even if the temporary file's cleanup threw: never in a later reply.
        if (fs.existsSync(replyPath)) {
          pendingExecutions = pendingExecutions.slice(reply.executions.length);
          executionWindowSince = evaluatedAt;
        }
      }
    } catch (error) {
      fs.appendFileSync(errors, JSON.stringify({ runId, activationNonce, extensionPid: process.pid,
        at: Date.now(), delivery, request, status: "failed", reason: error.message || String(error),
        ...(lastEvaluation && lastEvaluation.nonce === request?.nonce ? { lastEvaluation } : {}) }) + "\\n",
        { mode: 0o600 });
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  };
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, "editor-request.json"));
  const interval = setInterval(() => observe("interval"), 25);
  const stop = () => { closed = true; clearInterval(interval); };
  context.subscriptions.push(watcher,
    watcher.onDidCreate(() => observe("watcher")), watcher.onDidChange(() => observe("watcher")),
    vscode.window.onDidCloseTerminal((value) => { if (value === terminal) stop(); }),
    vscode.window.onDidChangeTerminalShellIntegration((event) => { if (event.terminal === terminal) observe("shell-integration"); }),
    { dispose: stop });
  publish(join(directory, "editor-activation.json"), activation);
  terminal = vscode.window.createTerminal(${terminalJson});
  context.subscriptions.push(terminal);
  terminal.show();
  await observe("startup");
};
`
  writeFileSync(join(fixture, "extension.cjs"), extension, { flag: "wx", mode: 0o600 })
}

const vscodeAdditionalStatePaths = [
  ["--shared-data-dir", "vscode-shared"],
  ["--agent-plugins-dir", "vscode-agent-plugins"],
  ["--agents-user-data-dir", "vscode-agents-data"],
  ["--agents-extensions-dir", "vscode-agents-extensions"],
  ["--crash-reporter-directory", "vscode-crash"],
] as const

const alacrittyBinaryPath = "/Applications/Alacritty.app/Contents/MacOS/alacritty"

const APPS: AppDef[] = [
  {
    name: "Ghostty",
    id: "ghostty",
    appPath: "/Applications/Ghostty.app",
    binaryPath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
    bundleId: APP_BUNDLE_IDS.ghostty,
    // The binary is the GUI process itself; the run-scoped config file in its argv is the marker the
    // owner is resolved from, never the spawned handle, which a running instance can absorb.
    cliLaunch: {
      spawnPath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      markerFlag: "--config-file",
      markerValue: ghosttyConfigPath,
      prepare: (run, markerValue) => {
        writeFileSync(markerValue, ghosttyRunFile(run), { flag: "wx", mode: 0o600 })
      },
      args: (_script, markerValue) => ghosttyLaunchArgv(markerValue),
    },
  },
  {
    name: "Alacritty",
    id: "alacritty",
    appPath: "/Applications/Alacritty.app",
    binaryPath: alacrittyBinaryPath,
    bundleId: APP_BUNDLE_IDS.alacritty,
    cliLaunch: {
      spawnPath: alacrittyBinaryPath,
      executablePath: alacrittyBinaryPath,
      markerFlag: "--config-file",
      markerValue: (run) => join(run.directory, `alacritty-${run.id}.toml`),
      prepare: (_run, markerValue) => {
        // Match the padding used by the calibrated hosted Alacritty launch.
        writeFileSync(markerValue, "[window.padding]\nx = 1\ny = 1\n", { flag: "wx", mode: 0o600 })
      },
      args: (script, markerValue) => ["--config-file", markerValue, "-e", "/bin/bash", "-p", script],
    },
  },
  {
    name: "iTerm2",
    id: "iterm2",
    appPath: "/Applications/iTerm.app",
    binaryPath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
    bundleId: APP_BUNDLE_IDS.iterm2,
    // Disable iTerm's initial untitled window in this run's private defaults domain. The explicit
    // command still opens its own window, which the iTerm-specific arm proves after registration.
    cliLaunch: {
      spawnPath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
      executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
      markerFlag: "-suite",
      markerValue: (run) => `dev.terminfo.iterm2.${run.id}`,
      prepare: (_run, markerValue) => {
        execFileSync("/usr/bin/defaults", ["write", markerValue, "OpenNoWindowsAtStartup", "-bool", "YES"], {
          timeout: 5_000,
        })
      },
      args: (script, markerValue) => ["-suite", markerValue, `--command=${script}`],
    },
  },
  {
    name: "Terminal.app",
    id: "terminal-app",
    appPath: "/System/Applications/Utilities/Terminal.app",
    binaryPath: "", // Terminal.app uses AppleScript (its own API)
    bundleId: APP_BUNDLE_IDS["terminal-app"],
  },
  {
    name: "kitty",
    id: "kitty",
    appPath: "/Applications/kitty.app",
    binaryPath: KITTY_BINARY_PATH,
    bundleId: APP_BUNDLE_IDS.kitty,
  },
  {
    name: "WezTerm",
    id: "wezterm",
    appPath: "/Applications/WezTerm.app",
    binaryPath: "/Applications/WezTerm.app/Contents/MacOS/wezterm",
    bundleId: APP_BUNDLE_IDS.wezterm,
    // The CLI execs into this GUI binary, which is the process that carries the marker in its argv.
    cliLaunch: {
      spawnPath: "/Applications/WezTerm.app/Contents/MacOS/wezterm",
      executablePath: "/Applications/WezTerm.app/Contents/MacOS/wezterm-gui",
      markerFlag: "--config-file",
      markerValue: weztermConfigPath,
      // WezTerm ships the kitty keyboard protocol off by default; the app arm runs it on to measure what the
      // protocol can do, and the rows the setting qualifies carry "only with enable_kitty_keyboard = true".
      nonDefaultSetting: APP_NON_DEFAULT_SETTINGS.wezterm,
      prepare: (_run, markerValue) => {
        writeFileSync(markerValue, weztermConfigText(APP_NON_DEFAULT_SETTINGS.wezterm!), { flag: "wx", mode: 0o600 })
      },
      args: (script, markerValue) => [
        "--config-file",
        markerValue,
        "start",
        "--always-new-process",
        "--",
        "/bin/bash",
        "-p",
        script,
      ],
    },
  },
  {
    name: "Cursor",
    id: "cursor",
    appPath: cursorBundle,
    binaryPath: join(cursorBundle, "Contents/MacOS/Cursor"),
    bundleId: APP_BUNDLE_IDS.cursor,
    cliLaunch: {
      spawnPath: join(cursorBundle, "Contents/Resources/app/bin/cursor"),
      executablePath: join(cursorBundle, "Contents/MacOS/Cursor"),
      markerFlag: "--user-data-dir",
      markerValue: (run) => join(run.directory, `cursor-${run.id}`),
      env: { CURSOR_CLI_BLOCK_CURSOR_AGENT: "true" },
      prepare: (run, markerValue, nonDefaultSetting, ligatureFontFamily) => {
        assertCursorBundlePinsShipped(cursorBundle)
        prepareEditorFixture(run, markerValue, "cursor")
        const user = join(markerValue, "User")
        mkdirSync(user, { mode: 0o700 })
        // Without it the updater reaches "ready" and "New update available" covers the terminal.
        writeFileSync(
          join(user, "settings.json"),
          JSON.stringify({
            "update.mode": "none",
            "workbench.panel.opensMaximized": "always",
            "terminal.integrated.tabs.title": "${sequence}${separator}${progress}",
            ...(ligatureFontFamily ? { "terminal.integrated.fontFamily": ligatureFontFamily } : {}),
            ...(nonDefaultSetting ? { [nonDefaultSetting.setting]: jsonSettingValue(nonDefaultSetting.value) } : {}),
          }),
          { flag: "wx", mode: 0o600 },
        )
        // "Want to launch Cursor from the command line?" has no setting; pinned in ./cursor-onboarding.ts.
        dismissCursorCommandLinePrompt(markerValue)
      },
      args: (_script, markerValue) => {
        const directory = dirname(markerValue)
        return [
          "--new-window",
          "--classic",
          // Hidden flag: Cursor 3.25.9 out/vs/workbench/workbench.desktop.main.js maybeOnboard() returns when
          // environmentService.skipOnboarding (args["skip-onboarding"]) is set; pinned in ./cursor-onboarding.ts.
          "--skip-onboarding",
          "--user-data-dir",
          markerValue,
          "--extensions-dir",
          join(directory, "cursor-extensions"),
          "--extensionDevelopmentPath",
          join(directory, "cursor-fixture"),
        ]
      },
    },
  },
  {
    name: "VS Code",
    id: "com.microsoft.VSCode",
    appPath: "/Applications/Visual Studio Code.app",
    binaryPath: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
    bundleId: APP_BUNDLE_IDS["com.microsoft.VSCode"],
    cliLaunch: {
      spawnPath: "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      executablePath: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
      markerFlag: "--user-data-dir",
      markerValue: (run) => join(run.directory, `vscode-${run.id}`),
      prepare: (run, markerValue, nonDefaultSetting, ligatureFontFamily) => {
        prepareEditorFixture(run, markerValue, "vscode")
        const user = join(markerValue, "User")
        mkdirSync(user, { mode: 0o700 })
        writeFileSync(
          join(user, "settings.json"),
          JSON.stringify({
            "update.mode": "none",
            // Documented since 1.104: https://code.visualstudio.com/docs/copilot/setup
            "chat.disableAIFeatures": true,
            "workbench.startupEditor": "none",
            "workbench.welcomePage.experimentalOnboarding": false,
            "workbench.panel.opensMaximized": "always",
            "terminal.integrated.tabs.title": "${sequence}${separator}${progress}",
            ...(ligatureFontFamily ? { "terminal.integrated.fontFamily": ligatureFontFamily } : {}),
            ...(nonDefaultSetting ? { [nonDefaultSetting.setting]: jsonSettingValue(nonDefaultSetting.value) } : {}),
          }),
          { flag: "wx", mode: 0o600 },
        )
        for (const [, directory] of vscodeAdditionalStatePaths) {
          mkdirSync(join(run.directory, directory), { mode: 0o700 })
        }
      },
      args: (_script, markerValue) => {
        const directory = dirname(markerValue)
        return [
          "--new-window",
          "--user-data-dir",
          markerValue,
          "--extensions-dir",
          join(directory, "vscode-extensions"),
          ...vscodeAdditionalStatePaths.flatMap(([flag, path]) => [flag, join(directory, path)]),
          "--extensionDevelopmentPath",
          join(directory, "vscode-fixture"),
        ]
      },
    },
  },
  {
    name: "Warp",
    id: "warp",
    appPath: "/Applications/Warp.app",
    binaryPath: WARP_BINARY_PATH,
    bundleId: APP_BUNDLE_IDS.warp,
    cliLaunch: {
      spawnPath: WARP_BINARY_PATH,
      executablePath: WARP_BINARY_PATH,
      markerFlag: "--",
      markerValue: (run) => warpLaunchUri(warpRunName(run.id)),
      args: (_script, uri) => ["--", uri],
    },
  },
  {
    name: "cmux",
    id: "cmux",
    appPath: "/Applications/cmux.app",
    binaryPath: "/Applications/cmux.app/Contents/MacOS/cmux",
    bundleId: APP_BUNDLE_IDS.cmux,
  },
  {
    name: "Rex",
    id: "rex",
    appPath: "/Applications/Rex.app",
    binaryPath: REX_GUI_EXECUTABLE_PATH,
    bundleId: APP_BUNDLE_IDS.rex,
    // Rex 1.0.1 reports 1.0.1 in its sessions while both its bundles read 1.0.0 (build 2275).
    versionSource: "session",
  },
]

// ── Version detection ──

function getAppVersion(app: AppDef): string {
  const plistPath = join(app.appPath, "Contents", "Info.plist")
  // WezTerm's plist uses a placeholder and Warp's plist drops the "v...stable_NN" form its session reports;
  // the installed binary supplies the version the terminal itself names (#40851).
  const cliVersion = app.id === "wezterm" || app.id === "warp"
  const source = cliVersion ? `${app.binaryPath} --version` : plistPath
  try {
    const raw = execFileSync(
      cliVersion ? app.binaryPath : "/usr/libexec/PlistBuddy",
      cliVersion ? ["--version"] : ["-c", "Print :CFBundleShortVersionString", plistPath],
      {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 262144,
      },
    ).trim()
    const version = !cliVersion
      ? raw
      : app.id === "warp"
        ? /^Oz (v\S+)$/u.exec(raw)?.[1]
        : /^wezterm (\S+)$/.exec(raw)?.[1]
    if (!version) {
      throw new Error(
        app.id === "warp"
          ? `Expected "Oz <version>", received ${JSON.stringify(raw)}`
          : cliVersion
            ? `Expected "wezterm <version>", received ${JSON.stringify(raw)}`
            : "CFBundleShortVersionString is empty",
      )
    }
    return version
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Cannot read ${app.name} version from ${source}: ${detail}`, { cause })
  }
}

/**
 * The version a run expects. An app whose entry declares its session as the source expects what that session's
 * environment named at launch; the measured version stays the terminal's own reply, and the writer still refuses a
 * capture where the two disagree.
 */
export function expectedAppVersion(
  app: { name: string; versionSource?: "session" },
  bundleVersion: string,
  rex: { sessionVersion?: string },
): string {
  if (app.versionSource !== "session") return bundleVersion
  if (rex.sessionVersion === undefined) {
    throw new Error(
      `${app.name} declares its session as its version source, but the launch recorded no session version`,
    )
  }
  return rex.sessionVersion
}

// ── Launch terminal with serve daemon ──

export interface AppLaunch {
  proc: ChildProcess | null
  /** Actual spawn input, in memory only until the receipt owner transforms it. */
  invocation?: readonly string[]
  terminalWindow?: OwnedTerminalWindow
  /** Pre-launch key-level snapshot of com.apple.Terminal.plist (@cto 03d0efca). */
  terminalAppPlistBefore?: TerminalAppPlistSnapshot
  /** The owned iTerm2 launch record, resolved into its window once the daemon registers. */
  iterm2?: Iterm2Launch
  /** The cmux initial-command launch record: the started surface pid and the config restore (34302). */
  cmux?: CmuxInitialCommandLaunch
  /** The Rex session launch record: our session, the Rex Server that holds its pty, and Rex.app (#41973). */
  rex?: RexSessionLaunch
  identityPath?: string
  /** The run-scoped kitty instance group, and the detached launcher's retained stderr. */
  instanceGroup?: string
  launcherStderr?: string
  /** The cli-process launch record: the owner binary and the marker its live argv must still carry. */
  executablePath?: string
  marker?: ProcessMarker
  diagnosticOutput?: {
    stdoutPath: string
    stderrPath: string
    parentCloseErrors: string[]
  }
}

/** In-memory spawn input only: inherited environment must never be retained or logged. */
export interface PreparedCliLaunch {
  spawnPath: string
  args: string[]
  env: NodeJS.ProcessEnv
  recipeEnvKeys: string[]
  identityPath: string
  executablePath: string
  marker: ProcessMarker
}

const EDITOR_LOG_PROBES = new Set(EDITOR_LOG_TRACED_PROBES)
const WARP_LOG_PROBES = new Set(WARP_DEBUG_LOG_PROBES)

function parseWorkflowProbeIds(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined || raw === "" || raw === "null") return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    throw new Error(`Invalid PROBE_IDS JSON: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) {
    throw new Error("Invalid PROBE_IDS: expected a JSON array of probe ID strings")
  }
  return parsed
}

/** Only enable `--log debug` for VS Code / Cursor when the run explicitly includes one of the six log-traced rows. */
function needsEditorDebugLog(appId: string, probeIds?: readonly string[]): boolean {
  if (appId !== "cursor" && appId !== "com.microsoft.VSCode") return false
  const ids = probeIds ?? parseWorkflowProbeIds(process.env.PROBE_IDS)
  return ids !== undefined && ids.some((id) => EDITOR_LOG_PROBES.has(id))
}

/** Only enable `RUST_LOG=warp_terminal::model::ansi=debug` for Warp when the run explicitly includes a Piece 62 row. */
function needsWarpDebugLog(appId: string, probeIds?: readonly string[]): boolean {
  if (appId !== "warp") return false
  const ids = probeIds ?? parseWorkflowProbeIds(process.env.PROBE_IDS)
  return ids !== undefined && ids.some((id) => WARP_LOG_PROBES.has(id))
}

function jsonSettingValue(value: string): boolean | string {
  if (value === "true") return true
  if (value === "false") return false
  return value
}

/**
 * Only turn on a declared non-default setting for VS Code or Cursor when the run names it AND requests
 * only the feature ids that setting declares (#34529). Refuses any other app, setting, or probe list.
 */
function resolveEditorRunSetting(
  appId: string,
  probeIds?: readonly string[],
  settingName?: string,
): NonDefaultSettingDeclaration | undefined {
  if (appId !== "cursor" && appId !== "com.microsoft.VSCode") return undefined
  const name = settingName ?? (process.env.RUN_SETTING || undefined)
  if (!name) return undefined
  const declared = APP_NON_DEFAULT_SETTINGS[name]
  const ids = probeIds ?? parseWorkflowProbeIds(process.env.PROBE_IDS)
  if (
    !declared ||
    !name.startsWith(`${appId}-`) ||
    ids === undefined ||
    ids.length === 0 ||
    !ids.every((id) => declared.features.includes(id))
  ) {
    throw new Error(`Setting ${name} is not one for these tests in ${appId}; launch refused`)
  }
  return declared
}

/**
 * Setup font for single-row `extensions.font-ligatures` runs in VS Code / Cursor (#34529):
 * written into the run's own `<run.directory>/<prefix>-<run.id>/User/settings.json` before launch,
 * so the window opens in that font and grid measurement happens after the font is in force.
 */
function resolveEditorLigatureFont(appId: string, probeIds?: readonly string[]): string | undefined {
  if (appId !== "cursor" && appId !== "com.microsoft.VSCode") return undefined
  const family = process.env.TERMINFO_LIGATURE_FONT_FAMILY?.trim()
  if (!family) return undefined
  const ids = probeIds ?? parseWorkflowProbeIds(process.env.PROBE_IDS)
  if (!ids || ids.length !== 1 || ids[0] !== "extensions.font-ligatures") {
    throw new Error(
      `Ligature font ${family} may only be set for ["extensions.font-ligatures"] in ${appId}; launch refused`,
    )
  }
  return family
}

/** Prepare the existing CLI recipe without writing the caller's command or starting a daemon. */
export function prepareCliLaunch(
  appId: string,
  run: Run,
  probeIds?: readonly string[],
  settingName?: string,
): PreparedCliLaunch {
  const app = APPS.find((candidate) => candidate.id === appId)
  if (!app?.cliLaunch) {
    throw new Error(
      `No CLI launch recipe for ${appId}; known CLI app ids: ${APPS.filter((candidate) => candidate.cliLaunch)
        .map((candidate) => candidate.id)
        .join(", ")}`,
    )
  }
  const recipe = app.cliLaunch
  const editorDebugLog = needsEditorDebugLog(app.id, probeIds)
  const warpDebugLog = needsWarpDebugLog(app.id, probeIds)
  const editorSetting = resolveEditorRunSetting(app.id, probeIds, settingName)
  const editorLigatureFont = resolveEditorLigatureFont(app.id, probeIds)
  const marker = runScopedMarker({
    appName: app.name,
    runId: run.id,
    flag: recipe.markerFlag,
    value: recipe.markerValue(run),
  })
  recipe.prepare?.(run, marker.value, editorSetting, editorLigatureFont)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...recipe.env,
    TERMINFO_RUN_ID: run.id,
    TERMINFO_TERM_FEATURES_LAUNCH: run.id,
    ...(editorDebugLog && { TERMINFO_EDITOR_LOG_LEVEL: "debug" }),
    ...(warpDebugLog && {
      RUST_LOG: "warp_terminal::model::ansi=debug",
      TERMINFO_WARP_LOG_SWITCH: WARP_LOG_SWITCH,
    }),
  }
  if (recipe.nonDefaultSetting) {
    // The collector records this as the run's nonDefaultSetting; the run-parser checks launchEvidence applies it.
    env.TERMINFO_NON_DEFAULT_SETTING = JSON.stringify({
      ...recipe.nonDefaultSetting,
      launchEvidence: readFileSync(marker.value, "utf8"),
    })
  } else if (editorSetting) {
    env.TERMINFO_NON_DEFAULT_SETTING = JSON.stringify({
      ...editorSetting,
      launchEvidence: readFileSync(join(marker.value, "User", "settings.json"), "utf8"),
    })
  }
  if (app.id === "wezterm") {
    env.TERMINFO_TARGET_ID = app.id
    env.TERMINFO_TARGET_VERSION = getAppVersion(app)
  }
  // Only an export added by this freshly launched terminal may answer the child probe.
  delete env.TERM_FEATURES
  // #38699: likewise OSC7577_TOKEN; the spec forbids passing on a token, so only this terminal's own may answer.
  delete env.OSC7577_TOKEN
  const args = recipe.args(run.scriptPath, marker.value)
  return {
    spawnPath: recipe.spawnPath,
    args: editorDebugLog ? [...args, "--log", "debug"] : args,
    env,
    recipeEnvKeys: Object.keys(recipe.env ?? {}),
    identityPath: join(run.directory, "owner-tty.txt"),
    executablePath: recipe.executablePath,
    marker,
  }
}

/** Spawn once; GUI ownership is resolved separately after the caller's readiness handshake. */
export function launchPreparedCli(prepared: PreparedCliLaunch, diagnosticDirectory?: string): AppLaunch {
  const parentCloseErrors: string[] = []
  const closeParentFd = (fd: number): void => {
    try {
      closeSync(fd)
    } catch (cause) {
      parentCloseErrors.push(cause instanceof Error ? cause.message : String(cause))
    }
  }
  function throwWithCleanupErrors(primary: unknown): never {
    if (parentCloseErrors.length === 0) throw primary
    const cleanupErrors = parentCloseErrors.map((message) => new Error(message))
    throw new AggregateError(
      [primary, ...cleanupErrors],
      `CLI launch failed: ${primary instanceof Error ? primary.message : String(primary)}; parent descriptor close failed: ${parentCloseErrors.join("; ")}`,
      { cause: primary },
    )
  }

  const stdoutPath = diagnosticDirectory === undefined ? undefined : join(diagnosticDirectory, "app.stdout.log")
  const stderrPath = diagnosticDirectory === undefined ? undefined : join(diagnosticDirectory, "app.stderr.log")
  let stdoutFd: number | undefined
  let stderrFd: number | undefined
  if (stdoutPath !== undefined && stderrPath !== undefined) {
    try {
      stdoutFd = openSync(stdoutPath, "wx", 0o600)
      stderrFd = openSync(stderrPath, "wx", 0o600)
    } catch (primary) {
      if (stdoutFd !== undefined) closeParentFd(stdoutFd)
      throwWithCleanupErrors(primary)
    }
  }

  let child: ChildProcess
  try {
    child = spawn(
      prepared.spawnPath,
      prepared.args,
      stdoutFd === undefined || stderrFd === undefined
        ? { detached: true, stdio: "ignore", env: prepared.env }
        : { detached: true, stdio: ["ignore", stdoutFd, stderrFd], env: prepared.env },
    )
  } catch (primary) {
    if (stdoutFd !== undefined) closeParentFd(stdoutFd)
    if (stderrFd !== undefined) closeParentFd(stderrFd)
    throwWithCleanupErrors(primary)
  }
  child.unref()
  if (stdoutFd !== undefined) closeParentFd(stdoutFd)
  if (stderrFd !== undefined) closeParentFd(stderrFd)
  return {
    proc: child,
    invocation: [prepared.spawnPath, ...prepared.args],
    identityPath: prepared.identityPath,
    executablePath: prepared.executablePath,
    marker: prepared.marker,
    ...(stdoutPath === undefined || stderrPath === undefined
      ? {}
      : { diagnosticOutput: { stdoutPath, stderrPath, parentCloseErrors } }),
  }
}

/**
 * The cmux launch, kept apart from launchWithServe so that function stays synchronous: a caller that
 * spawns a child (Warp) must attach its spawn listener before anything yields.
 */
async function launchOwnedCmux(app: AppDef, run: Run, mode: "probe" | "hand-read"): Promise<AppLaunch> {
  // #35161 (@cto 58097869): the serve script records the surface TTY the owner is resolved with.
  const identityPath = writeServeScript(app, run, mode)
  // The one entry into cmux under cmuxOnly: an owned surface started by the shared initial-command
  // launcher (34302). The typed line is this run's serve script itself, not a new-workspace wrap;
  // the daemon it starts is a descendant of the cmux surface and so admitted.
  const cmux = await launchCmuxInitialCommand({
    configPath: join(homedir(), ".config", "ghostty", "config"),
    appBundle: app.appPath,
    cmuxExecutable: app.binaryPath,
    cmuxConfigDir: run.directory,
    commandPath: join(run.directory, "cmux-command.sh"),
    startedMarkerPath: join(run.directory, "cmux-started.txt"),
    payloadPath: run.scriptPath,
    runId: run.id,
  })
  return { proc: null, cmux, identityPath }
}

/**
 * The Rex launch (#41973, @cto e2a3d54f): `new session named <run> running <command file>`, the same shape as
 * cmux's initial command. The session runs under Rex Server, a per-user daemon this run neither starts nor stops.
 */
async function launchOwnedRex(app: AppDef, run: Run, mode: "probe" | "hand-read"): Promise<AppLaunch> {
  const identityPath = writeServeScript(app, run, mode)
  const rex = await launchRexSession(
    {
      runId: run.id,
      commandPath: join(run.directory, "rex-command.sh"),
      startedMarkerPath: join(run.directory, "rex-started.txt"),
      payloadPath: run.scriptPath,
      serverExecutable: rexServerExecutablePath(homedir()),
      appExecutable: app.binaryPath,
    },
    { ...defaultRexLaunchDeps(), appProcesses: () => accountProcessesRunning(app.binaryPath, "rex") },
  )
  return { proc: null, rex, identityPath }
}

/**
 * Write the run's serve script: the one entry every owned Mac launch runs inside the window it opens.
 * Returns the owner-identity file the script writes, when this app has one.
 */
function writeServeScript(app: AppDef, run: Run, mode: "probe" | "hand-read"): string | undefined {
  // Every owned Mac launch hands its collector the run's artifact directory (31743, @cto 0822). The
  // directory alone captures nothing: the collector installs a capture only for the window the owner
  // proof binds, and refuses a Darwin directory that arrives with no owner claim.
  const serveCmd = serveCommand(run, join(run.directory, "artifacts"), { bindCaptureRunId: app.id === "terminal-app" })
  const identityPath =
    app.id === "kitty"
      ? join(run.directory, "owner-identity.txt")
      : app.cliLaunch || app.id === "iterm2" || app.id === "cmux" || app.id === "rex"
        ? join(run.directory, "owner-tty.txt")
        : undefined
  const identityWrite =
    identityPath === undefined
      ? ""
      : app.cliLaunch || app.id === "iterm2" || app.id === "cmux" || app.id === "rex"
        ? `printf '%s\\n' "$(tty)" > ${shellQuote(identityPath)}\n`
        : `printf '%s\\n' "\${KITTY_WINDOW_ID:-}" "\${KITTY_PID:-}" "$(tty)" "\${TERM:-}" > ${shellQuote(identityPath)}\n`
  const retainedStderr = app.id === "terminal-app" ? ` 2> ${shellQuote(join(run.directory, "worker.stderr.log"))}` : ""
  // Only these three non-secret values are retained from this freshly launched child.
  const handBinding =
    mode === "hand-read"
      ? `printf '%s\\n' "\${TERMINFO_RUN_ID}" "\${WEZTERM_UNIX_SOCKET:-}" "\${WEZTERM_PANE:-}" > ${shellQuote(join(run.directory, "wezterm-hand-binding.txt"))}\n`
      : ""
  writeFileSync(run.scriptPath, `#!/bin/bash -p\n${identityWrite}${handBinding}${serveCmd}${retainedStderr}\n`, {
    flag: "wx",
    mode: 0o700,
  })
  return identityPath
}

function launchWithServe(
  app: AppDef,
  run: Run,
  mode: "probe" | "hand-read" = "probe",
  probeIds?: readonly string[],
): AppLaunch {
  const identityPath = writeServeScript(app, run, mode)

  if (app.cliLaunch) {
    // A CLI-launched GUI app owns its window, not the CLI shim: the shim may exit after handing the
    // launch to an already-running instance. The marker is what survives, so the owner is resolved
    // from it once the daemon has registered, never from this child handle.
    const iterm2 =
      app.id === "iterm2"
        ? prepareIterm2Launch(
            run.scriptPath,
            app.cliLaunch.executablePath,
            runScopedMarker({
              appName: app.name,
              runId: run.id,
              flag: app.cliLaunch.markerFlag,
              value: app.cliLaunch.markerValue(run),
            }),
          )
        : undefined
    const prepared = prepareCliLaunch(app.id, run, probeIds)
    const launched = launchPreparedCli(prepared, mode === "hand-read" ? run.directory : undefined)
    return iterm2 === undefined ? launched : { ...launched, iterm2 }
  }

  if (app.id === "kitty" && existsSync(app.binaryPath)) {
    // A run-unique instance group, no single-instance reuse, and a detached launch: measured 0-byte
    // stderr and a window that outlives the launcher, which the recorded kitty pid closes.
    const instanceGroup = `terminfo-${run.id}`
    const args = [
      "--detach",
      "--instance-group",
      instanceGroup,
      "-1",
      "-o",
      "allow_remote_control=socket-only",
      "--listen-on",
      `unix:${join(run.directory, `kitty-${run.id}.sock`)}`,
      "--",
      "/bin/bash",
      run.scriptPath,
    ]
    const launched = spawnSync(app.binaryPath, args, { encoding: "utf8", timeout: 15_000 })
    if (launched.error || launched.status !== 0) {
      throw new Error(
        `kitty launch failed: ${launched.error?.message ?? launched.stderr?.trim() ?? `exit ${String(launched.status)}`}`,
      )
    }
    return {
      proc: null,
      invocation: [app.binaryPath, ...args],
      identityPath,
      instanceGroup,
      launcherStderr: String(launched.stderr ?? ""),
    }
  }

  if (app.id === "terminal-app") {
    const terminalAppPlistBefore = process.platform === "darwin" ? snapshotTerminalAppPlist() : undefined
    const terminalWindow = launchTerminalWindow(run.scriptPath)
    return {
      proc: null,
      terminalWindow,
      ...(terminalAppPlistBefore !== undefined && { terminalAppPlistBefore }),
    }
  }

  throw new Error(`${app.name} requires manually starting the probe server`)
}

/**
 * The one owned-window admission: a run may only be collected when the launch it made carries a proof
 * this probe can re-verify (a Terminal.app window, a marker-owned process, an iTerm2 sole instance, or
 * kitty's run-local socket window). It reads the launch record and nothing else, so it is called once,
 * right after the launch, and a test can prove both outcomes with synthetic records.
 *
 * It cannot be hoisted above staging on the ssh route: the ssh route runs this whole process on the
 * target host after the source copy, and before a launch there is no launch record to judge. The
 * static refusals that ARE reachable before any copy are the app's own route refusals (an unknown app,
 * a manual-server app such as Warp, and an unknown probe selection) — see the selection check in
 * release1-collection.ts, which runs before the transport argv exists (@cto 737a99e3 condition 4).
 */
export function assertOwnedWindowAssertion(app: Pick<AppDef, "name" | "id">, launch: AppLaunch): void {
  if (
    launch.terminalWindow === undefined &&
    app.id !== "kitty" &&
    launch.marker === undefined &&
    launch.iterm2 === undefined &&
    launch.cmux === undefined &&
    launch.rex === undefined
  ) {
    throw new Error(
      `${app.name} has no owned-window assertion; refusing to collect a run this probe cannot prove it launched`,
    )
  }
}

export function stopLaunchedApp(app: Pick<AppDef, "name" | "id">, launch: AppLaunch): string | void {
  if (launch.rex !== undefined) {
    // #41973 (@cto e2a3d54f): the launch record already names our session (Rex's own id for it, the run-named
    // title and the tty its command opened), so the session is closed even when no owner was adopted. Rex Server is
    // never signalled; Rex.app only when this run started it; a tty still held afterwards throws by name.
    const proof = closeOwnedTerminalWindow(launch.terminalWindow ?? rexWindow(launch.rex))
    if (proof === undefined) throw new Error("rex session close returned no tty-free proof")
    return `rex session cleanup: ${proof}`
  }
  if (launch.cmux !== undefined) {
    // The launch's started PID is historical, not close authority after the daemon has stopped.
    // Restore our config line even when no owner was acquired or its close refuses a changed identity.
    const outcome = launch.cmux.restore()
    if (launch.terminalWindow === undefined) {
      return `cmux owner not acquired; no process signaled; surface closure unverified; ghostty config ${outcome}`
    }
    const proof = closeOwnedTerminalWindow(launch.terminalWindow)
    // #43068 (@cto fc80bfb4): this line is the run's recorded close proof, so a close without one refuses.
    if (proof === undefined) {
      throw new Error(`cmux owner close returned no surface absence proof; ghostty config ${outcome}`)
    }
    return `cmux owner cleanup: ${proof}; ghostty config ${outcome}`
  }
  if (launch.terminalWindow) {
    return closeOwnedTerminalWindow(launch.terminalWindow)
  }
  // A cli-process launch whose owner was never resolved leaves only the CLI shim in hand. That shim is
  // not the window we launched, so there is nothing here we may signal — but a window may still be open
  // under that marker, so say which one rather than returning silently.
  if (launch.marker !== undefined) {
    console.error(
      `  WARNING: ${app.name} launched with the run-scoped marker ${launch.marker.flag} ${launch.marker.value} but its owner was never resolved; no process was signaled. A window may still be open — find the live process carrying that marker and close it.`,
    )
    return
  }
  // An iTerm2 launch whose owner was never resolved has no proven pid, and no Apple event may follow
  // the launch (@cto 11983ea0, condition 3), so nothing is signaled or closed; say so.
  if (launch.iterm2 !== undefined) {
    console.error(
      `  WARNING: ${app.name} launched (${launch.iterm2.executablePath}) but its owner was never resolved; no process was signaled. A window may still be open — quit iTerm2 by hand.`,
    )
    return
  }
  if (launch.proc) {
    launch.proc.kill("SIGTERM")
  }
}

// ── Probe a daemon ──

interface ProbeOptions {
  captureBundleRoot?: string
  appId: string
  version: string
  /** The exact probe ids this run asked for; absent means the whole app suite (#mac-probe-selection). */
  ids?: string[]
  /** The window this run launched and must still own. An app the probe launched never runs without one. */
  ownedWindow: OwnedTerminalWindow
  invocation?: readonly string[]
  outputDirectory?: string
  /** The detached kitty launcher's stderr, retained with the run whether or not it is empty. */
  launcherStderr?: string
  /** The Darwin owner launch record's exact text, retained as collector.outerLaunch (#30518 D4.6). */
  outerLaunch?: string
  /** Terminal.app, iTerm2 and cmux defer the existing writer until their launcher proves disposal. */
  beforeSave?: (run: Parameters<typeof writeCollectedRun>[0]) => Promise<void>
}

/** The daemon writes to fd 1. List all holders of that exact slave PTY, without a PID filter. */
function readAlacrittyTtyCustody(tabTty: string, workerPid: number, when: "before" | "after"): string {
  const diagnostic = `Alacritty exclusive TTY custody ${when} probing ${tabTty}`
  let listing: ReturnType<typeof run>
  try {
    listing = run("/usr/sbin/lsof", ["-nP", "-Fpf", "--", tabTty], { timeoutMs: 5000 })
  } catch (cause) {
    throw new Error(`${diagnostic}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
  const { stdout, stderr } = listing
  const [holder, ...descriptors] = stdout.trimEnd().split("\n")
  if (
    stderr.trim() ||
    holder !== `p${workerPid}` ||
    !descriptors.includes("f1") ||
    descriptors.some((fd) => !/^f\d+$/.test(fd))
  ) {
    throw new Error(
      `${diagnostic}: expected stdout fd 1 under only worker PID ${workerPid}; lsof returned ${JSON.stringify(stdout)} ${stderr.trim()}`,
    )
  }
  return stdout
}

/**
 * #45040: a probe cut off after admission keeps what it measured. The daemon's last draft checkpoint
 * already holds every finished row; this names each unfinished id with the same expiry writer the macOS
 * measurement workflow uses (killed-mid-probe / never-started), fills the identity the daemon cannot
 * know from outside (the launched app's version and launch receipt), and retains the result through the
 * immutable writer. The caller keeps its own cut-off error: the run is incomplete, and says so.
 *
 * A collection that failed by itself was not cut off, and nothing of it is retained (#34529): what broke it may have
 * touched the rows before it. The caller gets its reason, and the draft stays where it is.
 */
export function retainCutOffProbeRun(args: {
  draftPath: string
  outputDirectory: string
  appId: string
  version: string
  appLaunch?: unknown
}): { retained: string | undefined; detail: string } {
  if (!existsSync(args.draftPath)) {
    return { retained: undefined, detail: `nothing retained: no draft at ${args.draftPath}` }
  }
  const draft = JSON.parse(readFileSync(args.draftPath, "utf8")) as Record<string, unknown>
  const rawReplies = draft.rawReplies
  if (typeof rawReplies !== "object" || rawReplies === null || Array.isArray(rawReplies)) {
    throw new Error(`${args.draftPath}: cut-off draft carries no retained replies`)
  }
  const attempt = JSON.parse(
    String((rawReplies as Record<string, unknown>)["collector.collectionAttempt"] ?? "null"),
  ) as { startedAt?: unknown; result?: unknown; error?: unknown } | null
  if (attempt?.result === "failed") {
    return { retained: undefined, detail: `nothing retained: the collection failed: ${String(attempt.error)}` }
  }
  if (!Array.isArray(draft.results)) throw new Error(`${args.draftPath}: cut-off draft carries no results`)
  const selection = JSON.parse(String((rawReplies as Record<string, unknown>)["collector.selection"] ?? "null")) as {
    ids?: unknown
  } | null
  if (!selection || !Array.isArray(selection.ids) || !selection.ids.every((id) => typeof id === "string")) {
    throw new Error(`${args.draftPath}: cut-off draft names no probe selection, so its missing ids cannot be named`)
  }
  const startedAt = typeof attempt?.startedAt === "string" ? attempt.startedAt : undefined
  if (startedAt === undefined || Number.isNaN(Date.parse(startedAt))) {
    throw new Error(`${args.draftPath}: cut-off draft has no collection start, so its duration cannot be recorded`)
  }
  const fromDraft = rowsFromDraft(draft)
  // Every row the draft carries stays. Only a selected row with no test was cut off; the expiration
  // writer re-adds that one with its harness outcome. Rows outside the selection (an environment group,
  // a gated probe) are the run's own not-executed rows and dropping them would make the run unplaceable.
  const selected = new Set(selection.ids as string[])
  const kept = (draft.results as { featureId?: unknown; tests?: unknown }[]).filter(
    (row) =>
      typeof row.featureId === "string" &&
      !(selected.has(row.featureId) && !(Array.isArray(row.tests) && row.tests.length > 0)),
  )
  // The last selected row the draft left without a test is the one the poll interrupted; an
  // unselected row is not part of this attempt and never names that probe.
  const startedId = (draft.results as { featureId?: unknown; tests?: unknown }[]).findLast(
    (row) =>
      typeof row.featureId === "string" &&
      selected.has(row.featureId) &&
      !(Array.isArray(row.tests) && row.tests.length > 0),
  )?.featureId as string | undefined
  const flushed = expiredCollectionRun({
    ids: selection.ids as string[],
    existing: { ...draft, results: kept },
    ...(startedId !== undefined && { startedId }),
    collectorDurationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
  }) as Record<string, unknown>
  for (const key of ["subject", "identity", "measuredAt", "origin"] as const) {
    if (flushed[key] === undefined) {
      throw new Error(
        `${args.draftPath}: cut-off draft has no ${key}; a daemon from before the #45040 identity ` +
          `checkpoint cannot label its measured rows`,
      )
    }
  }
  const origin = flushed.origin as { kind: "collector" } & Record<string, unknown>
  const run = {
    ...flushed,
    origin: { ...origin, ...(args.appLaunch !== undefined && { appLaunch: args.appLaunch }) },
  }
  const retained = saveDaemonProbeRun(run as Parameters<typeof saveDaemonProbeRun>[0], args.outputDirectory, {
    kind: "term",
    id: args.appId,
    version: args.version,
  })
  const missing = (run.results as { featureId: string; harnessOutcome?: string }[])
    .filter((row) => row.harnessOutcome !== undefined)
    .map((row) => row.featureId)
  // A row counts as finished only when it carries a test result; an untouched not-executed row does not.
  const measured = fromDraft.finished.length
  console.error(
    `  Probe cut off: retained the incomplete run ${retained} (${String(measured)} measured, ` +
      `${String(missing.length)} missing: ${missing.join(", ")})`,
  )
  return {
    retained,
    detail: `retained incomplete run ${retained} (${String(measured)} finished, ${String(missing.length)} named missing)`,
  }
}

async function probeDaemon(
  daemon: DaemonRegistration,
  options: ProbeOptions,
): Promise<{ summary: string; mode: "retained" | "written" }> {
  const { appId, version, ownedWindow, invocation, outputDirectory, launcherStderr, outerLaunch, ids } = options
  const appLaunch =
    invocation === undefined
      ? captureTerminalAppReceipt(ownedWindow, daemon.pid, version)
      : captureTerminalAppReceipt(ownedWindow, daemon.pid, version, invocation)
  assertOwnedTerminalWindow(ownedWindow, daemon.pid)
  const custodyTty = appId === "alacritty" ? tty(ownedWindow.tty) : undefined
  const ttyBefore = custodyTty && readAlacrittyTtyCustody(custodyTty, daemon.pid, "before")
  // One owner claim per request, never two: Terminal.app sends its window assertion, while kitty and
  // cli-process send the shared process proof's own observables so the worker can re-verify them.
  const res = await requestDaemonProbe(
    daemon,
    ownedWindow.provider === "terminal-app"
      ? {
          terminalApp: {
            asserter: "terminfo-admin",
            launchRunId: daemon.runId,
            workerPid: daemon.pid,
            windowId: ownedWindow.windowId,
            tabTty: ownedWindow.tty,
            intendedVersion: version,
          },
        }
      : {
          process: processOwnerAssertion(ownedWindow, daemon.runId, daemon.pid, version),
        },
    ids,
  )
  let retained: Awaited<ReturnType<typeof readRetainedDaemonProbeResponse>>
  try {
    retained = await readRetainedDaemonProbeResponse(res)
  } catch (error) {
    // #45040: the cut-off error must say what was kept. Every route appends one sentence: the retained
    // run and its counts, or the exact resource that was missing, so "kept 225 rows" never reads like
    // "kept nothing".
    if (error instanceof Error && (error.name === "DaemonStreamEnded" || error.name === "TimeoutError")) {
      let note: string
      if (options.captureBundleRoot === undefined) {
        note = "nothing retained: no capture bundle root"
      } else {
        const draftPath = join(options.captureBundleRoot, "artifacts", `${daemon.runId}.draft.json`)
        // A structured daemon refusal measured nothing, so it stays the answer; anything else that kept
        // finished rows is retained as an incomplete run before the cut-off error is thrown.
        const recorded = readRecordedDraftFailure(draftPath)
        if (recorded !== undefined) throw recorded
        if (options.outputDirectory === undefined) {
          note = "nothing retained: no output directory"
        } else {
          try {
            note = retainCutOffProbeRun({
              draftPath,
              outputDirectory: options.outputDirectory,
              appId,
              version,
              ...(appLaunch.receipt !== undefined && { appLaunch: appLaunch.receipt }),
            }).detail
          } catch (retention) {
            throw new Error(`${error.message}; the cut-off run was not retained`, { cause: retention })
          }
        }
      }
      error.message = `${error.message}; ${note}`
    }
    throw error
  }
  console.log(`  Retained private HTTP response ${retained.path}; SHA256 ${retained.sha256}`)
  if (retained.kind === "empty-selection") throw new Error("Empty selection where a capture was required")
  let ttyCustody: Record<string, string> | undefined
  if (custodyTty !== undefined && ttyBefore !== undefined) {
    assertOwnedTerminalWindow(ownedWindow, daemon.pid)
    ttyCustody = {
      tty: custodyTty,
      ttyBefore,
      ttyAfter: readAlacrittyTtyCustody(custodyTty, daemon.pid, "after"),
    }
  }
  const data = retained.run
  const identityCheck = verifyTerminalIdentity(appId, data.rawReplies)
  const run = {
    ...data,
    ...(appLaunch.receipt && { origin: { ...data.origin, appLaunch: appLaunch.receipt } }),
    rawReplies: {
      ...data.rawReplies,
      ...(outerLaunch !== undefined && { "collector.outerLaunch": outerLaunch }),
      "collector.identityCheck": JSON.stringify(identityCheck),
      "collector.appLaunchTrace": JSON.stringify({ ...appLaunch.trace, ...ttyCustody }),
      ...(launcherStderr !== undefined && {
        "collector.kittyLauncher": JSON.stringify({ exitStatus: 0, stderr: launcherStderr }),
      }),
      ...(ownedWindow.provider === "kitty" && {
        "collector.kittyOwner": JSON.stringify({
          windowId: ownedWindow.windowId,
          kittyPid: ownedWindow.kittyPid,
          tty: ownedWindow.tty,
          executablePath: ownedWindow.executablePath,
          instanceGroup: ownedWindow.instanceGroup,
        }),
      }),
    },
  }
  await options.beforeSave?.(run)
  const mode = outputDirectory === undefined ? "written" : "retained"
  let retainedRun: string
  if (outputDirectory !== undefined) {
    retainedRun = retainCollectedRun(
      run,
      retained.path,
      { kind: "term", id: appId, version },
      outputDirectory,
      options.captureBundleRoot,
    )
    console.log(`  Retained private development run ${retainedRun}`)
  } else {
    retainedRun = (
      await writeCollectedRun(run, retained.path, { kind: "term", id: appId, version }, options.captureBundleRoot)
    ).retained
  }
  // #30932 S2: once, for either path, from the saved private run.
  await shadowCollectedRun(retainedRun)
  const catalogIds = run.results.map((result) => result.featureId)
  const aggregate = aggregateCurrentResults(run.results, catalogIds)
  return { summary: `${currentSupportedShare(aggregate)} · ${currentCoverageSentence(aggregate, catalogIds)}`, mode }
}

// ── Run one app ──

/** Build the kitty owner from the record the serve script wrote; the assertions live in the owner authority. */
function ownedKittyWindow(app: AppDef, launch: AppLaunch): KittyWindow {
  if (launch.identityPath === undefined) throw new Error("kitty launch recorded no owner identity path")
  if (launch.instanceGroup === undefined) throw new Error("kitty launch recorded no instance group")
  if (app.binaryPath === undefined || app.binaryPath.length === 0) {
    throw new Error("kitty launch has no binary path to compare the live process against")
  }
  const identity = parseKittyIdentity(readFileSync(launch.identityPath, "utf8"))
  return {
    provider: "kitty",
    windowId: identity.windowId,
    tty: identity.tty,
    kittyPid: identity.kittyPid,
    executablePath: app.binaryPath,
    instanceGroup: launch.instanceGroup,
  }
}

/**
 * Build the cli-process window record once, after the daemon registers. The owner is resolved from the
 * run-scoped marker at this single moment and recorded as the arm's pid; assert and close then read only
 * that pid, so a later handoff or a reused pid can never move the owner underneath the run.
 */
export function ownedCliProcessWindow(launch: AppLaunch): OwnedTerminalWindow | undefined {
  if (launch.marker === undefined || launch.executablePath === undefined || launch.identityPath === undefined) {
    return undefined
  }
  return resolveOwnedProcessByMarker({
    executablePath: launch.executablePath,
    marker: launch.marker,
    tty: recordedOwnerTty(readFileSync(launch.identityPath, "utf8")),
  })
}

/** The iTerm2 window record, once the daemon registers and the run script has recorded its TTY. */
function ownedIterm2Window(launch: AppLaunch & { iterm2: Iterm2Launch }): OwnedTerminalWindow {
  if (launch.identityPath === undefined) throw new Error("iTerm2 launch recorded no owner TTY path")
  return resolveIterm2Window(launch.iterm2, tty(readFileSync(launch.identityPath, "utf8")))
}

/**
 * The cmux owner, once the daemon registers (#35161, @cto 58097869). The launcher proved no cmux ran at its
 * preflight second and that the started surface descends from `cmuxPid`; this census then requires exactly one
 * cmux of this account, started strictly after that second, with that same pid. Zero, several, an earlier start
 * or another pid each refuse by name; it never chooses among candidates.
 */
function ownedCmuxWindow(app: AppDef, launch: AppLaunch & { cmux: CmuxInitialCommandLaunch }): CmuxWindow {
  if (launch.identityPath === undefined) throw new Error("cmux launch recorded no owner TTY path")
  if (app.binaryPath === undefined || app.binaryPath.length === 0) {
    throw new Error("cmux launch has no binary path to compare the live process against")
  }
  const { cmuxPid, preflightAtEpochSeconds } = launch.cmux
  const processes = accountProcessesRunning(app.binaryPath, "cmux")
  const found = processes.map((row) => `pid ${row.pid} started ${row.startedAtEpochSeconds}`).join(", ")
  const [owner] = processes
  if (owner === undefined) {
    throw new Error(
      `cmux owner refused: no ${app.binaryPath} process of this account runs after launch (found none); the launch's parent chain reached pid ${cmuxPid}`,
    )
  }
  if (processes.length !== 1) {
    throw new Error(
      `cmux owner refused: ${processes.length} ${app.binaryPath} processes of this account run after launch (${found}); exactly one is required and none is chosen among them`,
    )
  }
  if (owner.startedAtEpochSeconds <= preflightAtEpochSeconds) {
    throw new Error(
      `cmux owner refused: pid ${owner.pid} started at second ${owner.startedAtEpochSeconds}, not after the launcher's preflight second ${preflightAtEpochSeconds}; it is not proven this run's instance`,
    )
  }
  if (owner.pid !== cmuxPid) {
    throw new Error(
      `cmux owner refused: the one ${app.binaryPath} process is pid ${owner.pid} (started ${owner.startedAtEpochSeconds}), but the launch's parent chain reached pid ${cmuxPid}`,
    )
  }
  return {
    provider: "cmux",
    ownerPid: owner.pid,
    executablePath: app.binaryPath,
    startedAtEpochSeconds: owner.startedAtEpochSeconds,
    // The live process assertion checks this against ps TTY and daemon ancestry before every use.
    tty: recordedOwnerTty(readFileSync(launch.identityPath, "utf8")),
  }
}

/** The Rex window record from the launch's own proof; the owner assertion re-reads every live fact before each use. */
function rexWindow(launch: RexSessionLaunch): RexWindow {
  return {
    provider: "rex",
    sessionId: launch.sessionId,
    sessionName: launch.sessionName,
    tty: launch.tty,
    serverPid: launch.serverPid,
    serverExecutablePath: launch.serverExecutablePath,
    ownerPid: launch.ownerPid,
    executablePath: launch.executablePath,
    startedAtEpochSeconds: launch.startedAtEpochSeconds,
    appLaunchedByRun: launch.appLaunchedByRun,
    worker: launch.worker,
    shell: launch.shell,
    loginPid: launch.loginPid,
  }
}

/** The Rex owner once the daemon registers: the serve script's recorded TTY must be the one the session opened. */
function ownedRexWindow(launch: AppLaunch & { rex: RexSessionLaunch }): RexWindow {
  if (launch.identityPath === undefined) throw new Error("rex launch recorded no owner TTY path")
  const recorded = recordedOwnerTty(readFileSync(launch.identityPath, "utf8"))
  if (recorded !== launch.rex.tty) {
    throw new Error(
      `rex owner refused: the serve script recorded ${recorded}, but session ${launch.rex.sessionId} opened ${launch.rex.tty}`,
    )
  }
  return rexWindow(launch.rex)
}

/** A process-backed window's claim: the shared proof's observables and its ownership basis, kitty's
 * instance group as its marker. Terminal.app's window id is not part of it — the worker cannot check
 * one; iTerm2's CG window id is, because the worker's capture pins that window. */
function processOwnerAssertion(
  window: Exclude<OwnedTerminalWindow, { provider: "terminal-app" }>,
  launchRunId: string,
  workerPid: number,
  intendedVersion: string,
): ProcessOwnerAssertion {
  const claim = { asserter: "terminfo-admin", launchRunId, workerPid } as const
  switch (window.provider) {
    case "kitty": {
      const owned = kittyOwnedProcess(window)
      return {
        ...claim,
        provider: "kitty",
        ownerPid: owned.ownerPid,
        executablePath: owned.executablePath,
        basis: owned.basis,
        tty: owned.tty,
        intendedVersion,
      }
    }
    case "cli-process":
      return {
        ...claim,
        provider: "cli-process",
        ownerPid: window.ownerPid,
        executablePath: window.executablePath,
        basis: { kind: "marker", marker: window.marker },
        tty: window.tty,
        intendedVersion,
      }
    case "iterm2":
      return {
        ...claim,
        provider: "iterm2",
        ownerPid: window.ownerPid,
        executablePath: window.executablePath,
        basis: { kind: "marker", marker: window.marker },
        tty: window.tty,
        windowId: window.windowId,
        intendedVersion,
      }
    case "cmux": {
      // #35161 (@cto 58097869): the sole-instance basis; no window id, so the capture is by pid.
      const owned = cmuxOwnedProcess(window)
      return {
        ...claim,
        provider: "cmux",
        ownerPid: owned.ownerPid,
        executablePath: owned.executablePath,
        basis: owned.basis,
        tty: owned.tty,
        intendedVersion,
      }
    }
    case "rex": {
      // #41973 (@cto e2a3d54f): the pty's owner is Rex Server on the run-named session basis; the window's is Rex.app.
      const owned = rexOwnedProcess(window)
      return {
        ...claim,
        provider: "rex",
        ownerPid: owned.ownerPid,
        executablePath: owned.executablePath,
        basis: owned.basis,
        tty: owned.tty,
        windowOwnerPid: window.ownerPid,
        intendedVersion,
      }
    }
    default: {
      const unreachable: never = window
      throw new Error(`Process owner assertion has no provider arm: ${JSON.stringify(unreachable)}`)
    }
  }
}

/** sha256 of a file's exact bytes; an unreadable file is loud, never an empty digest. */
function fileSha256(path: string, what: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex")
  } catch (cause) {
    throw new Error(`${what} ${path} is unreadable: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

/** Ghostty's update-check setting, read once and never written (D4.6). An absent key is a value. */
function ghosttyAutoUpdate(): {
  key: "SUEnableAutomaticChecks"
  value: "0" | "1" | "absent"
  plistPath: string
  plistSha256: string | null
} {
  const plistPath = join(homedir(), "Library", "Preferences", "com.mitchellh.ghostty.plist")
  const plistSha256 = existsSync(plistPath) ? fileSha256(plistPath, "Ghostty preferences") : null
  let value: "0" | "1" | "absent" = "absent"
  try {
    const read = String(
      execFileSync("/usr/bin/defaults", ["read", "com.mitchellh.ghostty", "SUEnableAutomaticChecks"], {
        encoding: "utf8",
      }),
    ).trim()
    if (read !== "0" && read !== "1") {
      throw new Error(`SUEnableAutomaticChecks read ${JSON.stringify(read)}, not 0 or 1`)
    }
    value = read
  } catch (cause) {
    // `defaults read` exits 1 with "does not exist" for an unset key; that exact refusal is the measured
    // absence. Any other exit 1 (unreadable plist, bad domain) is loud, never recorded as "absent"
    // (@cto 72e4b60b).
    const status = typeof cause === "object" && cause !== null ? (cause as { status?: unknown }).status : undefined
    const stderr = typeof cause === "object" && cause !== null ? (cause as { stderr?: unknown }).stderr : undefined
    if (status !== 1) throw cause
    if (typeof stderr !== "string" || !stderr.includes("does not exist")) throw cause
  }
  return { key: "SUEnableAutomaticChecks", value, plistPath, plistSha256 }
}

/**
 * The Darwin owner launch record (#30518 D4.6): measured here, by the side that resolved the owner
 * and wrote the run file, then serialised once as strict JSON. It is retained as
 * `collector.outerLaunch` and its source text is what a mux proof cites as receiptSha256.
 */
function measureOuterLaunchRecord(run: Run, launch: AppLaunch, ownerPid: number): string {
  if (launch.identityPath === undefined || launch.marker === undefined || launch.executablePath === undefined) {
    throw new Error("Darwin capture launch has no cli-process launch record (identity path, marker or owner binary)")
  }
  return serializeOuterLaunchRecord({
    launchRunId: run.id,
    executablePath: launch.executablePath,
    marker: launch.marker,
    identityFile: { path: launch.identityPath, sha256: fileSha256(launch.identityPath, "owner identity record") },
    outerTerminal: { pid: ownerPid, startedAtEpochSeconds: readProcessBirth(ownerPid).startedAtEpochSeconds },
    bootId: String(execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" })).trim(),
    runFileSha256: fileSha256(launch.marker.value, "run file"),
    autoUpdate: ghosttyAutoUpdate(),
  })
}

interface HandReadDiagnostic {
  kind: "app-hand-read"
  runId: string
  app: string
  version: string
  runDirectory: string
  owner?: OwnedTerminalWindow
  binding?: { path: string; raw: string }
  bundle?: { cliPath: string; cliSha256: string; guiPath: string; guiSha256: string }
  read: {
    command: string
    argv: string[]
    socket: string
    paneId: number
    startedAt: string
    finishedAt: string | null
    status: number | null
    signal: string | null
    stdout: string
    stderr: string
    pane: Record<string, unknown> | null
    text: ReturnType<typeof readWindowsWezTermRows> | null
  } | null
  primaryFailure: string | null
  cleanup: { daemon: string; window: string; errors: string[]; proof?: string }
}

/** One app-native read after the shared lifecycle has acquired this run's owner. No probe or result writer. */
function readOwnedWeztermPane(
  app: AppDef,
  run: Run,
  owner: OwnedTerminalWindow,
  workerPid: number,
  diagnostic: HandReadDiagnostic,
): void {
  if (owner.provider !== "cli-process") throw new Error("WezTerm hand read requires this run's cli-process owner")
  const bindingPath = join(run.directory, "wezterm-hand-binding.txt")
  const raw = readFileSync(bindingPath, "utf8")
  diagnostic.binding = { path: bindingPath, raw }
  const fields = raw.split(/\r?\n/u)
  if (fields.at(-1) === "") fields.pop()
  const [runId, socket, pane] = fields
  if (
    fields.length !== 3 ||
    runId !== run.id ||
    !socket ||
    !isAbsolute(socket) ||
    !pane ||
    !/^\d+$/u.test(pane) ||
    !Number.isSafeInteger(Number(pane))
  ) {
    throw new Error(
      `WezTerm hand read requires this run's socket and pane in ${bindingPath}; missing or invalid launch binding`,
    )
  }
  const cliPath = realpathSync(app.binaryPath)
  const guiPath = realpathSync(owner.executablePath)
  const bundlePath = realpathSync(app.appPath)
  if (dirname(cliPath) !== dirname(guiPath) || !cliPath.startsWith(`${bundlePath}/Contents/MacOS/`)) {
    throw new Error(`WezTerm CLI ${cliPath} is not inside the same bundle as owned GUI ${guiPath}`)
  }
  diagnostic.bundle = {
    cliPath,
    cliSha256: fileSha256(cliPath, "WezTerm bundle CLI"),
    guiPath,
    guiSha256: fileSha256(guiPath, "WezTerm owned GUI"),
  }
  assertOwnedTerminalWindow(owner, workerPid)
  const argv = ["--config-file", owner.marker.value, "cli", "--no-auto-start", "list", "--format", "json"]
  const read: NonNullable<HandReadDiagnostic["read"]> = {
    command: cliPath,
    argv,
    socket,
    paneId: Number(pane),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: null,
    signal: null,
    stdout: "",
    stderr: "",
    pane: null,
    text: null,
  }
  diagnostic.read = read
  const result = spawnSync(cliPath, argv, {
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, WEZTERM_UNIX_SOCKET: socket, WEZTERM_PANE: pane },
  })
  read.finishedAt = new Date().toISOString()
  read.status = result.status
  read.signal = result.signal
  read.stdout = result.stdout ?? ""
  read.stderr = result.stderr ?? ""
  writeFileSync(join(run.directory, "hand-read.stdout"), read.stdout, { flag: "wx", mode: 0o600 })
  writeFileSync(join(run.directory, "hand-read.stderr"), read.stderr, { flag: "wx", mode: 0o600 })
  if (result.error || result.status !== 0) {
    throw new Error(
      `WezTerm pane read failed: ${result.error?.message ?? `exit ${String(result.status)}`}; ${read.stderr}`,
    )
  }
  let rows: unknown
  try {
    rows = JSON.parse(read.stdout)
  } catch (cause) {
    throw new Error(
      `WezTerm pane read returned invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
  if (!Array.isArray(rows)) throw new Error("WezTerm pane read did not return a JSON array")
  const matches = rows.filter(
    (row): row is Record<string, unknown> =>
      typeof row === "object" && row !== null && "pane_id" in row && row.pane_id === Number(pane),
  )
  if (matches.length !== 1) {
    throw new Error(`WezTerm pane read found ${matches.length} candidates for this run's pane ${pane}; expected one`)
  }
  const selected = matches[0]
  if (selected === undefined) throw new Error(`WezTerm pane read lost this run's pane ${pane}`)
  if (typeof selected.cwd !== "string" || selected.cwd.length === 0) {
    throw new Error(`WezTerm pane ${pane} reported no cwd surface`)
  }
  assertOwnedTerminalWindow(owner, workerPid)
  read.pane = selected
  const size = selected.size
  if (
    typeof size !== "object" ||
    size === null ||
    !("rows" in size) ||
    typeof size.rows !== "number" ||
    !Number.isSafeInteger(size.rows) ||
    size.rows <= 0
  ) {
    throw new Error(`WezTerm pane ${pane} reported no valid native row count`)
  }
  read.text = readWindowsWezTermRows({ executable: cliPath, socket, pane, rows: size.rows })
  assertOwnedTerminalWindow(owner, workerPid)
  if (read.text.status === "refused") throw new Error(read.text.reason)
}

async function runApp(
  app: AppDef,
  opts: { force?: boolean; output?: string; probeIds?: string[]; runId?: string; mode?: "probe" | "hand-read" },
): Promise<{ success: boolean; skipped?: boolean; error?: string }> {
  if (!existsSync(app.appPath)) return { success: false, error: "not installed" }
  const bundleVersion = getAppVersion(app)
  let version = bundleVersion
  if (app.id === "warp") {
    if (!opts.output) {
      return { success: false, error: "Owned Warp collection requires a private --output directory" }
    }
    assertPrivateCollectionOutput(opts.output)
  }

  // #34018: a run identity handed in must be free before anything is launched. A daemon already
  // registered under it is an earlier run of that name, and binding to it would grade one run's
  // daemon as another's. Refuse by name and write nothing (single check, no wait: timeout 0).
  if (opts.runId !== undefined && (await findOwnedDaemon(opts.runId, DAEMON_DIR, app.id, 0)) !== null) {
    return {
      success: false,
      error: `run id ${opts.runId} is already registered by a live daemon; a handed identity names one run and is never reused`,
    }
  }
  const run = createProbeRun(opts.runId)
  const mode = opts.mode ?? "probe"
  const progress = mode === "hand-read" ? console.error : console.log
  const hand: HandReadDiagnostic | undefined =
    mode === "hand-read"
      ? {
          kind: "app-hand-read",
          runId: run.id,
          app: app.id,
          version,
          runDirectory: run.directory,
          read: null,
          primaryFailure: null,
          cleanup: { daemon: "not-created", window: "not-launched", errors: [] },
        }
      : undefined
  let launch: AppLaunch | undefined
  let disposeLaunchFixture: (() => void) | undefined
  let daemon: OwnedDaemon | null = null
  let daemonStopAttempted = false
  let windowCloseAttempted = false
  let iterm2TeardownAttempted = false
  let outcome: { success: boolean; error?: string } = { success: false, error: "probe did not complete" }
  try {
    progress(`  Launching ${app.name} v${version}...`)
    if (app.id === "warp") disposeLaunchFixture = prepareOwnedWarpLaunch(run)
    launch =
      app.id === "cmux"
        ? await launchOwnedCmux(app, run, mode)
        : app.id === "rex"
          ? await launchOwnedRex(app, run, mode)
          : launchWithServe(app, run, mode, opts.probeIds)
    if (app.id === "warp" && launch.proc !== null) {
      // ChildProcess reports an exec failure asynchronously. Attach before yielding so the fixture
      // still reaches this run's cleanup and the failed child is never treated as a live owner.
      try {
        await once(launch.proc, "spawn")
      } catch (cause) {
        launch = undefined
        throw new Error(`Warp could not start ${app.binaryPath}: ${String(cause)}`, { cause })
      }
    }
    assertOwnedWindowAssertion(app, launch)
    progress(`  Waiting for owned daemon...`)
    daemon = await findOwnedDaemon(run.id, DAEMON_DIR, app.id)
    if (!daemon) throw new Error("Owned daemon did not register within 30s")
    const iterm2Launch = launch.iterm2
    const cmuxLaunch = launch.cmux
    const rexLaunch = launch.rex
    version = expectedAppVersion(app, bundleVersion, rexLaunch ?? {})
    if (version !== bundleVersion) {
      progress(`  ${app.name} session reports v${version} (bundle v${bundleVersion}); the run expects v${version}`)
      if (hand !== undefined) hand.version = version
    }
    const ownedWindow =
      app.id === "kitty"
        ? ownedKittyWindow(app, launch)
        : iterm2Launch !== undefined
          ? ownedIterm2Window({ ...launch, iterm2: iterm2Launch })
          : cmuxLaunch !== undefined
            ? ownedCmuxWindow(app, { ...launch, cmux: cmuxLaunch })
            : rexLaunch !== undefined
              ? ownedRexWindow({ ...launch, rex: rexLaunch })
              : (launch.terminalWindow ?? ownedCliProcessWindow(launch))
    if (ownedWindow === undefined) throw new Error(`${app.name} produced no owned window for this run`)
    launch.terminalWindow = ownedWindow
    const iterm2SuiteLiveReadBytes = iterm2Launch === undefined ? undefined : assertIterm2SuiteLive(iterm2Launch)
    if (hand) {
      hand.owner = ownedWindow
      readOwnedWeztermPane(app, run, ownedWindow, daemon.registration.pid, hand)
      outcome = { success: true }
    } else {
      const outerLaunch =
        app.id === "ghostty"
          ? measureOuterLaunchRecord(
              run,
              launch,
              ownedWindow.provider === "cli-process" || ownedWindow.provider === "kitty"
                ? ownedWindow.provider === "kitty"
                  ? ownedWindow.kittyPid
                  : ownedWindow.ownerPid
                : (() => {
                    throw new Error(
                      `${app.name} needs an outer launch record but its owned window has no process owner`,
                    )
                  })(),
            )
          : undefined
      console.log(`  Probing on port ${daemon.registration.port}...`)
      const capturedDaemon = daemon
      const capturedLaunch = launch
      const result = await probeDaemon(daemon.registration, {
        captureBundleRoot: run.directory,
        appId: app.id,
        version,
        ownedWindow,
        invocation: launch.invocation,
        outputDirectory: opts.output,
        ids: opts.probeIds,
        launcherStderr: launch.launcherStderr,
        outerLaunch,
        ...(ownedWindow.provider === "terminal-app" && {
          beforeSave: async (captured: Parameters<typeof writeCollectedRun>[0]) => {
            daemonStopAttempted = true
            await stopOwnedDaemon(capturedDaemon)
            windowCloseAttempted = true
            const proof = stopLaunchedApp(app, capturedLaunch)
            if (proof === undefined) {
              throw Object.assign(new Error("Terminal.app close returned no absence proof"), {
                name: "CaptureRestoreFailed",
              })
            }
            captured.rawReplies["collector.windowDisposal"] = proof
            if (capturedLaunch.terminalAppPlistBefore !== undefined) {
              const plistReceipt = verifyTerminalAppPlistIsolation(
                capturedLaunch.terminalAppPlistBefore,
                snapshotTerminalAppPlist(),
              )
              captured.rawReplies["collector.terminalAppPlistIsolation"] = JSON.stringify(plistReceipt)
            }
            captured.rawReplies["collector.workerStderr"] = readFileSync(
              join(run.directory, "worker.stderr.log"),
              "utf8",
            )
          },
        }),
        ...(ownedWindow.provider === "iterm2" &&
          iterm2Launch !== undefined && {
            beforeSave: async (captured: Parameters<typeof writeCollectedRun>[0]) => {
              daemonStopAttempted = true
              await stopOwnedDaemon(capturedDaemon)
              windowCloseAttempted = true
              stopLaunchedApp(app, capturedLaunch)
              const isolation = verifyIterm2IsolationAfterClose(iterm2Launch, iterm2SuiteLiveReadBytes ?? 0)
              iterm2TeardownAttempted = true
              const teardown = teardownIterm2Suite(iterm2Launch)
              captured.rawReplies["collector.iterm2Isolation"] = JSON.stringify(isolation)
              captured.rawReplies["collector.iterm2Teardown"] = JSON.stringify(teardown)
            },
          }),
        // #43068 (@cto fc80bfb4): close the proven cmux owner before the save, as Terminal.app does, so the
        // receipt records that this run closed it rather than that cmux quit by itself. Rex (#41973) does the same:
        // the receipt carries the session close, the app stop and the leak check, and a leak fails the save.
        ...((ownedWindow.provider === "cmux" || ownedWindow.provider === "rex") && {
          beforeSave: async (captured: Parameters<typeof writeCollectedRun>[0]) => {
            daemonStopAttempted = true
            await stopOwnedDaemon(capturedDaemon)
            windowCloseAttempted = true
            const proof = stopLaunchedApp(app, capturedLaunch)
            if (proof === undefined) {
              const what =
                ownedWindow.provider === "cmux"
                  ? "cmux owner close returned no surface absence proof"
                  : "rex session close returned no tty-free proof"
              throw Object.assign(new Error(what), {
                name: "CaptureRestoreFailed",
              })
            }
            console.log(`  ${proof}`)
            captured.rawReplies["collector.windowDisposal"] = proof
          },
        }),
      })
      console.log(`  ${result.summary} (${result.mode})`)
      outcome = { success: true }
    }
  } catch (err) {
    outcome = { success: false, error: err instanceof Error ? err.message : String(err) }
    if (hand) hand.primaryFailure = outcome.error ?? null
    if (app.id === "terminal-app" || (err instanceof Error && "captureCommand" in err)) {
      writeFileSync(
        join(run.directory, "collection-error.json"),
        JSON.stringify({
          name: err instanceof Error ? err.name : "Error",
          error: outcome.error,
          ...(err instanceof Error && "captureCommand" in err ? { captureCommand: err.captureCommand } : {}),
        }),
        { flag: "wx", mode: 0o600 },
      )
    }
  } finally {
    const cleanupErrors: string[] = []
    if (daemon && !daemonStopAttempted) {
      try {
        await stopOwnedDaemon(daemon)
        if (hand) hand.cleanup.daemon = "stop-requested"
      } catch (err) {
        cleanupErrors.push(`daemon: ${String(err)}`)
        if (hand) hand.cleanup.daemon = "failed"
      }
    }
    if (launch) {
      if (app.id === "kitty" && launch.terminalWindow === undefined) {
        try {
          if (launch.identityPath === undefined || !existsSync(launch.identityPath)) {
            throw new Error("the launch recorded no identity file")
          }
          launch.terminalWindow = ownedKittyWindow(app, launch)
        } catch (err) {
          cleanupErrors.push(`window: could not adopt the launched kitty window for close: ${String(err)}`)
        }
      }
      if (
        app.id === "warp" &&
        launch.terminalWindow === undefined &&
        launch.identityPath &&
        existsSync(launch.identityPath)
      ) {
        try {
          launch.terminalWindow = ownedCliProcessWindow(launch)
        } catch (err) {
          cleanupErrors.push(`window: could not resolve the launched Warp owner for close: ${String(err)}`)
        }
      }
      const iterm2Launch = launch.iterm2
      if (iterm2Launch !== undefined && launch.terminalWindow === undefined) {
        try {
          launch.terminalWindow = ownedIterm2Window({ ...launch, iterm2: iterm2Launch })
        } catch (err) {
          cleanupErrors.push(`window: could not adopt the launched iTerm2 window for close: ${String(err)}`)
        }
      }
      // #35161 (@cto 58097869): a run that failed before selection still closes the cmux owner it can prove.
      const cmuxLaunch = launch.cmux
      if (
        cmuxLaunch !== undefined &&
        launch.terminalWindow === undefined &&
        launch.identityPath !== undefined &&
        existsSync(launch.identityPath)
      ) {
        try {
          launch.terminalWindow = ownedCmuxWindow(app, { ...launch, cmux: cmuxLaunch })
        } catch (err) {
          cleanupErrors.push(`window: could not adopt the launched cmux owner for close: ${String(err)}`)
        }
      }
      try {
        if (!windowCloseAttempted) {
          const proof = stopLaunchedApp(app, launch)
          // #43068 (@cto fc80bfb4): a run that fails before the save has no receipt, so the cmux stop path
          // records its close (or that no owner was acquired) on the run's own log instead.
          if ((launch.cmux !== undefined || launch.rex !== undefined) && typeof proof === "string") {
            console.error(`  ${proof}`)
          }
          if (hand) {
            hand.cleanup.window = launch.terminalWindow === undefined ? "unresolved" : "closed"
            if (typeof proof === "string") hand.cleanup.proof = proof
            if (launch.terminalWindow === undefined) {
              cleanupErrors.push("window: launched owner unresolved; no close was authorized")
            }
          }
        }
      } catch (err) {
        cleanupErrors.push(`window: ${String(err)}`)
        if (hand) hand.cleanup.window = "failed"
      }
      if (launch.iterm2 !== undefined && !iterm2TeardownAttempted) {
        try {
          teardownIterm2Suite(launch.iterm2)
        } catch (err) {
          cleanupErrors.push(`iterm2-teardown: ${String(err)}`)
        }
      }
    }
    try {
      disposeLaunchFixture?.()
    } catch (err) {
      cleanupErrors.push(`launch fixture: ${String(err)}`)
    }
    if (outcome.success && cleanupErrors.length === 0 && !hand) {
      try {
        removeProbeRun(run)
      } catch (err) {
        cleanupErrors.push(`script: ${String(err)}`)
      }
    } else if (!hand) {
      console.error(`  Retained private failed ${app.name} launch directory: ${run.directory}`)
    }
    if (cleanupErrors.length > 0) {
      outcome = {
        success: false,
        error: [outcome.success ? undefined : outcome.error, ...cleanupErrors].filter(Boolean).join("; "),
      }
    }
    if (hand) {
      hand.cleanup.errors = cleanupErrors
      if (opts.output === undefined) throw new Error("WezTerm hand read requires a private output directory")
      writeFileSync(join(opts.output, "hand-read.json"), `${JSON.stringify(hand, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      })
    }
  }
  return outcome
}

// ── Main ──

export async function handleApp(
  terminal: string | undefined,
  opts: { all?: boolean; force?: boolean; output?: string; probeIds?: string[]; runId?: string; handRead?: boolean },
): Promise<void> {
  if (opts.handRead) {
    if (terminal?.toLowerCase() !== "wezterm" || opts.all || opts.probeIds !== undefined) {
      throw new Error("--hand-read requires WezTerm only, without --all or --probe-ids")
    }
    if (!opts.output) throw new Error("WezTerm --hand-read requires an explicit private --output directory")
    assertPrivateCollectionOutput(opts.output)
    mkdirSync(opts.output, { recursive: true, mode: 0o700 })
    const receipt = join(opts.output, "hand-read.json")
    if (existsSync(receipt)) throw new Error(`WezTerm hand-read receipt already exists: ${receipt}`)
    const app = APPS.find((candidate) => candidate.id === "wezterm")
    if (app === undefined) throw new Error("WezTerm is missing from the configured app inventory")
    const result = await runApp(app, { output: opts.output, runId: opts.runId, mode: "hand-read" })
    console.log(JSON.stringify({ kind: "app-hand-read", receipt, error: result.error ?? null }))
    if (!result.success) throw new Error(`WezTerm hand read failed: ${result.error}`)
    return
  }
  if (!terminal && !opts.all) {
    console.log("\nAvailable terminal apps:\n")
    for (const app of APPS) {
      const installed = existsSync(app.appPath)
      const version = installed ? getAppVersion(app) : ""
      const method = app.binaryPath ? "binary" : "applescript"
      console.log(`  ${installed ? "+" : "-"} ${app.name.padEnd(16)} ${version.padEnd(10)} (${method})`)
    }
    console.log("\nProbe all:  terminfo probe app --all")
    console.log("Probe one:  terminfo probe app ghostty")
    console.log(`\nApproach: launches terminal → starts serve daemon → probes via HTTP → kills terminal`)
    return
  }

  let appsToRun = APPS
  if (terminal) {
    const name = terminal.toLowerCase()
    appsToRun = APPS.filter((app) => app.id.toLowerCase() === name || app.name.toLowerCase() === name)
    if (appsToRun.length === 0) {
      throw new Error(`Unknown terminal. Available: ${APPS.map((a) => a.id).join(", ")}`)
    }
  }

  appsToRun = appsToRun.filter((app) => existsSync(app.appPath))
  if (appsToRun.length === 0) {
    throw new Error("No terminal apps available to test.")
  }

  console.log(`\nProbing ${appsToRun.length} terminal(s)\n`)

  const results: Array<{ app: AppDef; result: Awaited<ReturnType<typeof runApp>> }> = []

  // One identity names one run and one run measures one app: a handed id with a multi-app selection
  // would have to be reused, so it refuses by name before any launch (#34018).
  if (opts.runId !== undefined && appsToRun.length > 1) {
    throw new Error(
      `--run-id names one run and ${appsToRun.length} apps would run; pass --run-id only with a single app selection`,
    )
  }
  for (const app of appsToRun) {
    console.log(`--- ${app.name} ---`)
    const result = await runApp(app, {
      force: opts.force,
      output: opts.output,
      probeIds: opts.probeIds,
      runId: opts.runId,
    })
    results.push({ app, result })

    if (result.skipped) {
      console.log(`  Cached (128+ probes). Use --force to re-run.`)
    } else if (!result.success) {
      console.log(`  FAILED: ${result.error}`)
    }

    // Brief pause between launches
    if (appsToRun.indexOf(app) < appsToRun.length - 1) {
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 2000)
      })
    }
  }

  console.log("\n=== Summary ===\n")
  for (const { app, result } of results) {
    const status = result.skipped ? "cached" : result.success ? "OK" : `FAIL: ${result.error}`
    console.log(`  ${app.name.padEnd(16)} ${status}`)
  }

  const failures = results.filter(({ result }) => !result.success)
  if (failures.length > 0) {
    throw new Error(
      `App collection failed: ${failures.map(({ app, result }) => `${app.id}: ${result.error}`).join("; ")}`,
    )
  }
}
