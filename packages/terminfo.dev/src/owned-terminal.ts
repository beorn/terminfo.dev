import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  type BigIntStats,
} from "node:fs"
import { isatty, WriteStream } from "node:tty"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, win32 } from "node:path"
import {
  OSC7577_MUX_SENTINEL_TOKEN,
  type AppSemanticReading,
  type DarwinMuxAttachmentProof,
  type MuxAttachmentProof,
  type OwnerBasisScope,
  type OuterAppProof,
  type ProbeSubject,
  type TerminalScrollbackReading,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { createLinuxKittyMuxViewportDriver, readMuxViewportHold } from "./mux-viewport-hold.ts"
import { readTerminalChildEnvironment, type TerminalChildEnvironment } from "./terminal-child-environment.ts"
import {
  ITERM_PROMPT_FEATURES,
  createNativeEditorTitleReader,
  itermPromptTargetReviewed,
  readAppSemanticState,
  readITermPromptMarks,
  readWezTermCwd,
  weztermHyperlinkText,
  untilAppSemanticRead,
} from "./app-semantic-state.ts"
import { parseJsonStrict, measuredVersionTokens } from "@terminfo/run-parser"
import { retain } from "./capture-core.ts"
import type { CaptureChromeBand } from "./capture-calibration.ts"
import type { LaunchSettle } from "./launch-settle.ts"
import {
  readDisposableReceipt,
  parseLstart,
  parseMuxAttachmentProof,
  HOSTED_IDENTITY_SOURCES,
} from "./disposable-receipt.ts"
import { WEZTERM_LINUX_OSC7_CLI_VERSIONS } from "./wezterm-linux-reviewed.ts"
import { kittyAncestor, type LiveExecutable } from "./linux-capture.ts"
import {
  findAncestorComm,
  readProcessEnvironment,
  terminalBusState,
  type TerminalBusReading,
} from "./terminal-environment.ts"
import { createDarwinClipboardAdapter } from "./darwin-clipboard.ts"
import {
  clipboardReadDefault,
  createLinuxClipboardAdapter,
  isClipboardApp,
  readOwnedPaneMarks,
  type ClipboardAdapter,
} from "./linux-clipboard.ts"
import { herdrReadsMark } from "./herdr-output.ts"
import { readLinuxKittyScrollback } from "./linux-kitty-text.ts"
import { ownedHistoryReceipt, ttyName } from "./owned-history-receipt.ts"
import {
  cmuxConfigPath,
  cmuxHistoryIdentity,
  createOwnedCmuxWorkspaceCwdReader,
  observeCmuxConfig,
  ownedCmuxHistoryExecutable,
  parseCmuxCliShortVersion,
  type CmuxConfigObservation,
  type CmuxHistoryIdentity,
  type CmuxLastRead,
  type CmuxReadFacts,
  readOwnedCmuxHistory,
} from "./cmux-owned-history.ts"
import { assertWriteAllowed, readInjectedOutcome, wasCollectorOpenedControllingTTY } from "./tty.ts"
import {
  ALACRITTY_0_17_VIEWPORT_ROUTE,
  WINDOWS_CONHOST_VIEWPORT_ROUTE,
  GHOSTTY_1_4_VIEWPORT_ROUTE,
  HOSTED_PAGE_ROUTES,
  WARP_WHEEL_VIEWPORT_ROUTE,
  monitoredViewportKey,
  LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
  LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
  LINUX_KITTY_HOLD_ROUTE,
  LINUX_WEZTERM_HOLD_ROUTE,
  XTERM_411_VIEWPORT_ROUTE,
  ScrollbackReadingUnavailable,
  type InputFixture,
  TEXT_QUALIFICATION_OWNERSHIP_CELL,
  type TextQualificationOwnership,
  type TextQualificationRecipe,
  type ViewportStep,
} from "@terminfo/probe-defs"
import {
  readConsoleTitle,
  readWindowsConsoleGeometry,
  readWindowsConsoleIdentity,
  writeConsoleCellsRaw,
  writeConsoleTitle,
} from "./windows-console-ffi.ts"
import {
  consoleBufferOwner,
  consoleHostFromTable,
  consoleIdentityMismatch,
  readWindowsConsoleCells,
  readConsolePassThrough,
  resolveConsoleHostIdentity,
  type ConsoleCellRead,
  type ConsoleHostLookup,
} from "./windows-console-cells.ts"
import { kernelExecPath } from "./darwin-kernel-exec.ts"
import {
  mapSnapshotToCells,
  type OsascriptReply,
  readTerminalAppHistory,
  readTerminalTextSnapshot,
  terminalAppHistoryReader,
  type TerminalHistoryControl,
  type TerminalTextApp,
  type TerminalTextRead,
} from "./darwin-terminal-text.ts"
import { windowsClipboard, type OwnedConsole } from "./windows-clipboard.ts"
import { readConsoleGeometry } from "./windows-console-geometry.ts"
import {
  readITermCells,
  readITermLinks,
  readITermTabTitleState,
  withITermOsc7Session,
  withITermPromptSession,
  type ITermLinkRead,
  type ITermTabTitleState,
} from "./iterm2-protocol.ts"
import { readITermOsc7, readMacOsc7 } from "./mac-osc7.ts"
import { GHOSTTY_1_4_VIEWPORT_ACTIONS, ghosttyOwnedCwd, ghosttyViewportInput } from "./ghostty-applescript.ts"
import {
  HOSTED_WINDOWS_EXECUTABLE,
  hostedWindowsAppFromExecutablePath,
  readWindowsProcessTable,
  requireHostedWindowsAppAncestor,
  windowsProcessAncestry,
  type HostedWindowsApp,
  type HostedWindowsAppId,
} from "./windows-process-ancestry.ts"
import { loadKernel32 } from "./windows-kernel32.ts"
import {
  assertOwnedTerminalWindow,
  createTerminalAppTabTitleReader,
  terminalAppOwnedCwd,
  terminalAppOwnedDocument,
} from "./terminal-app-window.ts"
import {
  assertOwnedProcess,
  runScopedMarker,
  processCommand,
  argvCarriesMarker,
  requireOwnWorker,
  processExecutable,
  type ProcessOwnerBasis,
  type ProcessMarker,
} from "./owned-process.ts"
import { REX_GUI_EXECUTABLE_PATH, REX_SERVER_EXECUTABLE_SUFFIX, rexSessionName } from "./rex-session-launch.ts"
import {
  createLineRenditionTracker,
  readWindowsTerminalRows,
  readWindowsTerminalText,
} from "./windows-terminal-text.ts"
import {
  fenceWezTermText,
  paneTitleForFence,
  readWindowsWezTermRows,
  readWindowsWezTermText,
} from "./windows-wezterm-text.ts"
import {
  hostedWezTermPrerequisites,
  hostedWezTermOwnerProof,
  ownedWezTermHistoryExecutable,
  readOwnedWezTermHistory,
  readOwnedWezTermPane,
  socketHeldByPid,
  wezTermHistoryIdentity,
} from "./wezterm-owned-history.ts"

export { HOSTED_WINDOWS_EXECUTABLE, hostedWindowsAppFromExecutablePath, type HostedWindowsApp, type HostedWindowsAppId }

export type GeometrySource =
  | "stty size on a /proc/self/fd reopen of the verified output device"
  | "stty size on a /dev/fd reopen of the verified output device"
  | "GetConsoleScreenBufferInfo on the collector's own CONOUT$"
  | "`mode con` on the collector's own console"
  | "unavailable: no verified output device"

/** The two named Windows reads, in the design's order. Recorded per measurement, so a run says
 * WHICH read answered instead of naming the primary when the fallback did. */
const WINDOWS_FFI_SOURCE = "GetConsoleScreenBufferInfo on the collector's own CONOUT$" as const
const WINDOWS_MODE_CON_SOURCE = "`mode con` on the collector's own console" as const

export type GeometryMeasurement =
  | {
      status: "measured"
      at: string
      source: GeometrySource
      rows: number
      cols: number
      stdout: string
      stderr: string
    }
  | { status: "unavailable"; at: string; source: GeometrySource; diagnostic: string; stdout: string; stderr: string }

export interface TerminalAppOwnerAssertion {
  asserter: "terminfo-admin"
  launchRunId: string
  workerPid: number
  windowId: number
  tabTty: string
  intendedVersion: string
}

/**
 * The admin's claim for a process-backed Darwin arm, verified by the worker field by field. It names
 * the ONE shared process proof's own observables (owned-process.ts's OwnedProcess): the live pid, its
 * realpath executable, the ownership basis and the window TTY. The basis is the run-scoped argv marker
 * (kitty, cli-process) or, for iTerm2 and cmux (#35161, @cto 58097869), the launch preflight that found no
 * instance (@cto 11983ea0, condition 1). Only iTerm2 names a window id: the CG id the admin's census
 * proved new and owned, which the worker's capture pins its window to. Rex (#41973, @cto e2a3d54f) is two facts:
 * ownerPid is Rex Server, which holds the pty, on the run-named session basis, and windowOwnerPid is Rex.app,
 * which holds the window the capture reads.
 */
export interface ProcessOwnerAssertion {
  asserter: "terminfo-admin"
  launchRunId: string
  workerPid: number
  provider: "kitty" | "cli-process" | "iterm2" | "cmux" | "rex"
  ownerPid: number
  executablePath: string
  basis: ProcessOwnerBasis
  tty: string
  /** iTerm2 only, and required there: the CG window id. Refused on every other provider. */
  windowId?: number
  /** Rex only, and required there: Rex.app's pid, the window's process. Refused on every other provider. */
  windowOwnerPid?: number
  intendedVersion: string
}

/** The named refusal for a request still carrying the retired owned-Mac app claim (#34107, @cto bb35506c). */
export const RETIRED_OWNED_APP_REFUSAL =
  "ownedApp owner assertions were retired in #34107; use the process-owner assertion"

/** Exactly these keys, no more and no fewer. */
const exactKeys = (object: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key))

/** The basis is a tagged union: kitty, cli-process, and iTerm2 prove a run-scoped marker; legacy iTerm2
 * sole-instance remains parseable without a disposable basis, and cmux, whose GUI argv carries no marker, proves
 * sole-instance only (#35161, @cto 58097869). An unknown kind, or sole-instance on another provider, is invalid. */
function parseProcessOwnerBasis(value: unknown, provider: unknown): ProcessOwnerBasis | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const basis = value as Record<string, unknown>
  switch (basis.kind) {
    case "marker": {
      if (
        !exactKeys(basis, ["kind", "marker"]) ||
        (provider !== "kitty" && provider !== "cli-process" && provider !== "iterm2")
      ) {
        return undefined
      }
      const marker = basis.marker
      if (!marker || typeof marker !== "object" || Array.isArray(marker)) return undefined
      const markerObject = marker as Record<string, unknown>
      if (
        !exactKeys(markerObject, ["flag", "value"]) ||
        typeof markerObject.flag !== "string" ||
        markerObject.flag.length === 0 ||
        /\s/.test(markerObject.flag) ||
        typeof markerObject.value !== "string" ||
        markerObject.value.length === 0 ||
        /\s/.test(markerObject.value)
      ) {
        return undefined
      }
      return { kind: "marker", marker: { flag: markerObject.flag, value: markerObject.value } }
    }
    case "sole-instance":
      return exactKeys(basis, ["kind", "preflightAbsent"]) &&
        basis.preflightAbsent === true &&
        (provider === "iterm2" || provider === "cmux")
        ? { kind: "sole-instance", preflightAbsent: true }
        : undefined
    case "session":
      return exactKeys(basis, ["kind", "name"]) &&
        provider === "rex" &&
        typeof basis.name === "string" &&
        basis.name.length > 0 &&
        !/\s/.test(basis.name)
        ? { kind: "session", name: basis.name }
        : undefined
    default:
      return undefined
  }
}

/** The request is an admin assertion; the worker independently verifies every observable field. */
export function parseProcessOwnerAssertion(value: unknown): ProcessOwnerAssertion {
  const invalid = () => new Error("Invalid process owner assertion")
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid()
  const object = value as Record<string, unknown>
  const keys = [
    "asserter",
    "launchRunId",
    "workerPid",
    "provider",
    "ownerPid",
    "executablePath",
    "basis",
    "tty",
    ...(object.provider === "iterm2" ? ["windowId"] : []),
    ...(object.provider === "rex" ? ["windowOwnerPid"] : []),
    "intendedVersion",
  ]
  if (!exactKeys(object, keys)) throw invalid()
  const basis = parseProcessOwnerBasis(object.basis, object.provider)
  if (
    basis === undefined ||
    object.asserter !== "terminfo-admin" ||
    typeof object.launchRunId !== "string" ||
    !/^[0-9a-f]{32}$/.test(object.launchRunId) ||
    typeof object.workerPid !== "number" ||
    !Number.isSafeInteger(object.workerPid) ||
    object.workerPid < 1 ||
    (object.provider !== "kitty" &&
      object.provider !== "cli-process" &&
      object.provider !== "iterm2" &&
      object.provider !== "cmux" &&
      object.provider !== "rex") ||
    typeof object.ownerPid !== "number" ||
    !Number.isSafeInteger(object.ownerPid) ||
    object.ownerPid < 1 ||
    typeof object.executablePath !== "string" ||
    !object.executablePath.startsWith("/") ||
    typeof object.tty !== "string" ||
    !/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(object.tty) ||
    (object.provider === "iterm2" &&
      (typeof object.windowId !== "number" || !Number.isSafeInteger(object.windowId) || object.windowId < 1)) ||
    (object.provider === "rex" &&
      (typeof object.windowOwnerPid !== "number" ||
        !Number.isSafeInteger(object.windowOwnerPid) ||
        object.windowOwnerPid < 1 ||
        object.windowOwnerPid === object.ownerPid ||
        !object.executablePath.endsWith(REX_SERVER_EXECUTABLE_SUFFIX))) ||
    typeof object.intendedVersion !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,79}$/.test(object.intendedVersion)
  ) {
    throw invalid()
  }
  return {
    asserter: object.asserter,
    launchRunId: object.launchRunId,
    workerPid: object.workerPid,
    provider: object.provider,
    ownerPid: object.ownerPid,
    executablePath: object.executablePath,
    basis,
    tty: object.tty,
    ...(typeof object.windowId === "number" && { windowId: object.windowId }),
    ...(typeof object.windowOwnerPid === "number" && { windowOwnerPid: object.windowOwnerPid }),
    intendedVersion: object.intendedVersion,
  }
}

/** The request is an admin assertion; the worker independently verifies every observable field. */
export function parseTerminalAppOwner(value: unknown): TerminalAppOwnerAssertion {
  const invalid = () => new Error("Invalid Terminal.app owner assertion")
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid()
  const object = value as Record<string, unknown>
  const keys = ["asserter", "launchRunId", "workerPid", "windowId", "tabTty", "intendedVersion"]
  if (Object.keys(object).length !== keys.length || keys.some((key) => !Object.hasOwn(object, key))) throw invalid()
  if (
    object.asserter !== "terminfo-admin" ||
    typeof object.launchRunId !== "string" ||
    !/^[0-9a-f]{32}$/.test(object.launchRunId) ||
    typeof object.workerPid !== "number" ||
    !Number.isSafeInteger(object.workerPid) ||
    object.workerPid < 1 ||
    typeof object.windowId !== "number" ||
    !Number.isSafeInteger(object.windowId) ||
    object.windowId < 1 ||
    typeof object.tabTty !== "string" ||
    !/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(object.tabTty) ||
    typeof object.intendedVersion !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,79}$/.test(object.intendedVersion)
  ) {
    throw invalid()
  }
  return {
    asserter: object.asserter,
    launchRunId: object.launchRunId,
    workerPid: object.workerPid,
    windowId: object.windowId,
    tabTty: object.tabTty,
    intendedVersion: object.intendedVersion,
  }
}

/** One process's own environment and bus state; the environment itself never leaves the collector in a record. */
export interface NotificationEnvironmentReading {
  readonly status: "measured" | "refused"
  readonly reason: string
  readonly pid?: number
  readonly environment?: Readonly<Record<string, string>>
  readonly bus?: TerminalBusReading
}

export interface OwnedTerminal {
  readonly getScrollback?: TermProbeSource["getScrollback"]
  /** Terminal.app history reader's per-run control, once it has run (31741). */
  readonly historyControl?: () => TerminalHistoryControl | undefined
  readonly resetScrollback?: TermProbeSource["resetScrollback"]
  readonly readTitle?: TermProbeSource["readTitle"]
  /** Hosted macOS OSC 0/1 title reader using each app's exact osc2-title route without System Events (#34529 Piece 14). */
  readonly readMacWindowTitle?: TermProbeSource["readTitle"]
  /** Hosted macOS outer window title (kCGWindowName) for editor apps whose readMacWindowTitle reads terminal.name (#34529). */
  readonly readMacOuterWindowTitle?: TermProbeSource["readTitle"]
  /** Hosted macOS iTerm2 protobuf tab/session title reader (#34529 Piece 14). */
  readonly readITermTabTitleState?: () => Promise<ITermTabTitleState>
  readonly titleRereads?: TermProbeSource["titleRereads"]
  readonly readMuxProgress?: TermProbeSource["readMuxProgress"]
  readonly readMuxClient?: TermProbeSource["readMuxClient"]
  readonly readMuxViewportHold?: (
    ctx: Pick<TermProbeSource, "rows" | "cols" | "write" | "queryCursorPosition">,
  ) => Promise<import("@terminfo/probe-defs").MuxViewportHoldReading>
  readonly readTermFeatures?: TermProbeSource["readTermFeatures"]
  readonly readProgramResumeToken?: TermProbeSource["readProgramResumeToken"]
  /**
   * `recordCapture` receives every window capture the reader keeps, including a capture kept only in a
   * failed or invalid reading, so its file reference enters the run's typed screenshot list; a capture
   * that skips it is a placed reference with no file (35009).
   */
  readonly readAppSemanticState?: (
    featureId: string,
    write: (text: string) => void,
    recordCapture: (captured: unknown) => void,
    paneWindow?: Pick<TermProbeSource, "readSystemSize" | "input">,
  ) => ReturnType<NonNullable<TermProbeSource["readAppSemanticState"]>>
  /** When present, only these rows consume this owner's reader; other rows retain their term callbacks. */
  readonly appSemanticStateFeatures?: ReadonlySet<string>
  /**
   * The terminal process's own session bus, read from /proc rather than assumed from the collector's
   * environment (#33333). A mux reads the outer terminal, which is the process that would emit a Notify.
   */
  readonly readNotificationEnvironment?: () => NotificationEnvironmentReading
  readonly geometryAtGrant: GeometryMeasurement
  readonly geometrySource: Exclude<GeometrySource, "unavailable: no verified output device">
  readonly summary: string
  /** The verified PID of the app whose window holds this terminal, which a Darwin capture photographs.
   * A hosted arm measures the receipt-named app in this collector's process ancestry; the owned-process
   * arm takes the owner that assertOwnedProcess proved. Absent on every other arm. */
  readonly appPid?: number
  /** The verified controlling TTY of this tab on macOS, when bound on Darwin. */
  readonly tabTty?: string
  /** Window identity already proved by this arm's launch/owner evidence. */
  readonly expectedWindowId?: number
  /** Legacy hosted arms retain their census policy; new PID-only routes require a unique window. */
  readonly captureWindowSelection?: "largest" | "unique"
  /** Classic conhost only: the handle of the console window this run is bound to. */
  readonly consoleWindow?: string
  /** Canonical identity from the hosted receipt's executable mapping, shared by both platforms. */
  readonly hostedAppId?: HostedDarwinAppId | HostedWindowsAppId
  /**
   * The executable the hosted receipt launched, when this arm is a hosted Darwin one (#30723). The Accessibility
   * row a hosted run writes names the app, so the collector needs the app's own frame, not only its pid.
   */
  readonly appExecutablePath?: string
  /** Observer-only switches this arm turned on (#37780, @cto e81def55); outside subject identity. */
  readonly observers?: readonly string[]
  /** The hosted app's declared self-repainting chrome strip, for capture calibration (33056). Absent: whole window. */
  readonly captureChromeBand?: CaptureChromeBand
  /** The hosted app's declared wait after launch, before the first probe (37225). Absent: no wait. */
  readonly launchSettle?: LaunchSettle
  readonly clipboard?: ClipboardAdapter | Awaited<ReturnType<typeof createDarwinClipboardAdapter>>
  /** One verified attachment carrier for both platforms; clipboard is only a Linux adapter. */
  readonly muxAttachmentProof?: MuxAttachmentProof
  /**
   * The CLI this run reads its own history THROUGH, with the bytes and version it reported (31741).
   * Present only where the arm reads history through a separate program, so the artifact's history
   * identity names the program that produced the count instead of the launched shell.
   */
  readonly historyExecutable?: { readonly path: string; readonly sha256: string; readonly version: string }
  /**
   * Why this arm's CLI proof could not be measured. Present only beside `historyReadsThroughCli`: the reader
   * refuses to borrow another binary's proof, so an unmeasured arm must say so in its own words rather than
   * record an identity check with no executable (@cto REVISE at f1b0a7ffe).
   */
  readonly historyExecutableUnmeasured?: string
  /** True when this arm's scrollback count comes from the terminal's own CLI, so no other binary's proof applies. */
  readonly historyReadsThroughCli?: true
  /**
   * The cmux history arm as this run can prove it: the executable, the surface id acquired at grant, the
   * grant's outcome, and the last read reduced to facts. `lastRead` is a getter, so a record built after the
   * probes sees the latest read rather than the grant (@cto 81073ae1) — and it publishes no receipt text at
   * all, because that receipt carries the pane transcript (@cto REVISE 2026-11-13). The receipt and the
   * grant proof stay on this object, which no run record serializes.
   */
  readonly cmuxHistory?: {
    readonly executable: string
    readonly surface: string | null
    /** Whether the surface was proved at grant. The proof itself stays on this object, out of any record. */
    readonly grant: "proved" | "failed" | "not attempted"
    /** The path-free refusal code, with its reason only when the reason names no path. Null when proved. */
    readonly grantRefusal: string | null
    readonly grantProof: string
    readonly lastRead: CmuxLastRead | null
  }
  /** Owned cmux `cmuxOnly` control-socket facts for `notification.list` reading (#34529 Piece 38). */
  readonly cmuxNotifications?: {
    readonly executable: string
    readonly surface: string
    readonly workspaceId?: string
    readonly appPid: number
    readonly configAtLaunch: CmuxConfigObservation | undefined
    readonly observeConfig: () => CmuxConfigObservation
    readonly verifyOwner: () => Promise<void>
  }
  /**
   * Why this run has no owned read of the app's history — a PROBE TODO reason, never a grade (8c084f05, #34529).
   * The history rows say "hosted WezTerm pane published no socket" or "no pane read on this app" instead of
   * falling back to a screenshot arm that cannot read retained history.
   */
  readonly scrollbackProbeTodo?: string
  /**
   * The viewport keys of a subject whose screen and history are read only from pixels (34313, @cto
   * cf1ffd6d). Present exactly when the viewport route applies to this qualified subject: hosted alacritty
   * 0.17.0 on macOS, this run's own launch, no multiplexer. serve.ts installs keys-only input for it, and a
   * failed install stays a named apparatus TODO on the route rather than removing the route.
   */
  readonly viewportKeys?: {
    readonly route: string
    readonly keys: Readonly<Record<ViewportStep, string>>
    /** The key of the program's own command that empties the history, where CSI 3 J leaves it alone. */
    readonly clearHistory?: string
    /**
     * Present when the route performs its steps itself instead of pressing keys: hosted Ghostty 1.4.0's
     * AppleScript `perform action` on the owned TTY's terminal (#37249). serve.ts then installs no key input.
     */
    readonly input?: Pick<InputFixture, "injectKey">
  }
  /** Presence only, never the values: whether this run's pane published what an owned read needs (A0). */
  readonly wezTermPaneEnvironment?: { readonly socket: boolean; readonly paneId: boolean }
  readGeometry(): Promise<GeometryMeasurement>
  /** The arm's own cell read where a raster cannot answer: the hosted Windows arm reads the
   * visible window from the console host's buffer, and the two macOS terminals whose pixel geometry
   * cannot be calibrated answer with their own text snapshot, which carries no attributes by
   * construction. Absent on every other arm, where the pixel capture is the read. A macOS app's read
   * is not decisive until that app's hosted rows pass the five shapes — a mid-line gap, a trailing
   * gap, a soft wrap, an empty last row, and prior scrollback — with the empty-last-row shape run
   * WITH prior scrollback: an app that leaves trailing blank rows out of its contents would pull
   * scrollback onto the screen without refusing, which no separate shape can show. Until then the
   * text snapshot is admitted as non-measuring evidence. */
  readCells?(checkpoint?: {
    label: string
    directory: string
    onRetained: Parameters<typeof retain>[3]
  }): Promise<ConsoleCellRead | TerminalTextRead>
  /** The app's own per-cell links, bound to this owned TTY and measured grid; absent where it has none. */
  readonly readLinks?: () => Promise<ITermLinkRead>
  /** The qualification recipe of a terminal-owned `readCells`: the macOS text snapshot, or Windows
   * Terminal through UI Automation. Absent where the read is the console host's buffer. */
  readonly textRecipe?: TextQualificationRecipe
  /** Windows Terminal only: write U+0001 into the console host's buffer at the ownership cell, then
   * read that cell from the host and the row from the terminal, raw. The caller clears the screen
   * and orders this after its writes. */
  consoleHostOwnership?(): Promise<TextQualificationOwnership>
  /** Windows Terminal only: every probe write, so the read can refuse a screen that may hold a
   * double-width or double-height line, which UI Automation returns unmarked. */
  observeWrite?(text: string): void
  dispose(): Promise<void>
}

function retainTextReply(
  captureRunId: string,
  tty: string,
  geometry: Extract<GeometryMeasurement, { status: "measured" }>,
  checkpoint: NonNullable<Parameters<NonNullable<OwnedTerminal["readCells"]>>[0]>,
  bytes: Uint8Array,
): void {
  const reply = retain(checkpoint.directory, Buffer.from(bytes), "bin", checkpoint.onRetained)
  retain(
    checkpoint.directory,
    Buffer.from(
      JSON.stringify({
        captureRunId,
        checkpoint: checkpoint.label,
        tty,
        grid: { rows: geometry.rows, cols: geometry.cols },
        reply,
      }),
    ),
    "json",
    checkpoint.onRetained,
  )
}

type Device = { dev: string; rdev: string; ino: string }
const device = (stat: BigIntStats): Device => ({
  dev: stat.dev.toString(),
  rdev: stat.rdev.toString(),
  ino: stat.ino.toString(),
})
const sameDevice = (left: Device, right: Device): boolean =>
  left.dev === right.dev && left.rdev === right.rdev && left.ino === right.ino

type LinuxBinding = {
  platform: "linux"
  matched: "pty" | "dev-tty"
  selectedFd: number
  controllingTtyNr: number
  inputRdev: number
  outputRdev: number
  outputDevice: Device
}
type DarwinBinding = {
  platform: "darwin"
  selectedFd: number
  controllingTty: string
  tabTty: string
  inputDevice: Device
  outputDevice: Device
}
/** Hosted Windows has no fd device to compare; the console's OWN identity is the binding. */
type WindowsBinding = {
  platform: "windows"
  /** GetConsoleWindow's handle: stable inside one console, different for another (measured
   * 327766 twice in one console, 328074 in the previous), which is what makes a re-read meaningful. */
  consoleIdentity: string
}

export type HostedDarwinAppId =
  | "terminal-app"
  | "iterm2"
  | "ghostty"
  | "alacritty"
  | "wezterm"
  | "cursor"
  | "com.microsoft.VSCode"
  | "warp"
  | "cmux"
export type HostedDarwinApp = {
  id: HostedDarwinAppId
  comm: string
  /** Window-title method for this subject. The Darwin reader follows this and names no app. */
  titleRead: "window" | "none"
  /**
   * The measured reason this app's title cannot be read on a hosted runner (33821). Set only where a run
   * measured the window server's name and the reading did not certify the run's own title — the name was
   * the app's own title, or the read did not finish inside the cap. The hosted collector then refuses by
   * name instead of spending a 5 s System Events timeout per row.
   */
  titleUnavailable?: string
  /** Chrome strip the app repaints by itself; capture calibration excuses and counts changes there (33056). */
  captureChromeBand?: CaptureChromeBand
  /** A wait after launch, before the first probe, for an app whose frame is measured to move early (37225). */
  launchSettle?: LaunchSettle
  captureWindowSelection?: "largest" | "unique"
  scrollbackProbeTodo?: string
}
export type AncestryRow = {
  pid: number
  ppid: number
  /** argv0 as ps prints it, kept separate from measured kernel executable identity. */
  comm: string
  uid?: number
  startedAtEpochSeconds?: number
  ttyRdev?: number | null
  command?: string
  /** The kernel's executed path for a Darwin mux walk, or null when neither reader answered.
   * Absent when the walk does not request kernel identity; never guessed from `comm`. */
  kernelExecutable?: string | null
  kernelExecutableReader?: "proc_pidpath" | "KERN_PROCARGS2" | null
  kernelExecutableError?: string | null
  /** Every reader's outcome for this pid, so a refusal can name what each one said (#30518 A3). */
  kernelExecutableAttempts?: { reader: string; result: number | string | null; error: string | null }[]
}

/** The one text for an app without a read of its own pane. An open reason: nobody reviewed it as Untestable (#34529). */
const NO_PANE_READ = "no pane read on this app"
const EDITOR_SCROLLBACK_PROBE_TODO =
  "This run has no owned Page Up or wheel capture for the editor terminal's scrollback"

/**
 * alacritty 0.17.0's default viewport bindings outside the alternate screen (alacritty/src/config/bindings.rs
 * at v0.17.0: ScrollPageUp, ScrollPageDown, ScrollToTop, ScrollToBottom). Source, not a delivery proof: the
 * route's rows observe every step's effect before they trust it (34313).
 */
export const ALACRITTY_0_17_VIEWPORT_KEYS: Readonly<Record<ViewportStep, string>> = Object.freeze({
  pageUp: "shift+Page_Up",
  pageDown: "shift+Page_Down",
  top: "shift+Home",
  bottom: "shift+End",
})

/**
 * xterm 411's viewport steps on this Linux arm (#34632). xterm binds shift+Prior and shift+Next outside the
 * alternate screen but binds nothing to scroll-to-top/bottom, so the container script declares both through its
 * own launch (`XTerm*VT100.Translations: #override Shift<Key>Home: scroll-back(9999,line); Shift<Key>End:
 * scroll-forw(9999,line)`). Measured 2026-11-18 in terminfo-xterm-probe:default under a private Xvfb over 200
 * rows: shift+Home reaches the top (a Prior after it moves nothing) and shift+End returns byte-exact to the bottom
 * from both a page-up and the top. `scroll-forw` is this build's action name; `scroll-forward` is rejected
 * silently. Source and measurement, not a delivery proof: the held reader presses bottom and refuses when the
 * frame does not come back, so a launch without the translation names a mismatch instead of reading shifted rows.
 */
export const XTERM_411_VIEWPORT_KEYS: Readonly<Record<ViewportStep, string>> = Object.freeze({
  pageUp: "shift+Prior",
  pageDown: "shift+Next",
  top: "shift+Home",
  bottom: "shift+End",
})

/**
 * The xterm versions this route's keys were MEASURED on, each under a private Xvfb over 200 rows and with the
 * launcher's arguments: 411 and 412 in the probe image (2026-11-18), 414 outside a container with the image's own
 * build (2026-12-22, #44173). On each, shift+Home stops at the top (a Prior after it moves nothing), shift+End returns
 * byte-exact to the bottom from a page-up and from the top, and Shift+Insert still pastes PRIMARY, so the #override
 * merge left the default table in place. A new version does not qualify until its own measurement, so a bump
 * surfaces as the row's probe-todo, never as keys nobody pressed.
 */
export const XTERM_VIEWPORT_KEY_VERSIONS: readonly string[] = Object.freeze(["411", "412", "414"])

/**
 * Whether the viewport route applies to this qualified subject (34313): hosted alacritty at the reviewed 0.17.0 or
 * hosted ghostty at the reviewed 1.4.0 (#37249, @cto f584ccea) on macOS, this run's own launch, no multiplexer
 * between the run and the app. Decided from the subject alone, before any input install, so an install failure can
 * never remove the route. Ghostty's steps are its own actions through AppleScript on the owned tab's TTY, each one
 * re-proving the owner first, so that route carries its own input and nothing presses a key.
 */
export function hostedViewportKeys(subject: {
  readonly hostedAppId: string | undefined
  readonly platform: string
  readonly targetVersion: string | undefined
  readonly runId: string | undefined
  readonly expectedLaunchRunId: string
  readonly multiplexed: boolean
  readonly tabTty?: string
  readonly isOwnerLive?: () => boolean
}): { viewportKeys: NonNullable<OwnedTerminal["viewportKeys"]> } | undefined {
  if (!subject.expectedLaunchRunId || subject.runId !== subject.expectedLaunchRunId || subject.multiplexed) {
    return undefined
  }
  if (
    subject.platform === "windows" &&
    subject.hostedAppId === "conhost" &&
    subject.targetVersion === "10.0.26100.34029"
  ) {
    return {
      viewportKeys: {
        route: WINDOWS_CONHOST_VIEWPORT_ROUTE,
        keys: { pageUp: "SB_PAGEUP", pageDown: "SB_PAGEDOWN", top: "SB_TOP", bottom: "SB_THUMBPOSITION" },
      },
    }
  }
  if (subject.platform !== "darwin") return undefined
  if (subject.hostedAppId === "alacritty" && subject.targetVersion === "0.17.0") {
    return { viewportKeys: { route: ALACRITTY_0_17_VIEWPORT_ROUTE, keys: ALACRITTY_0_17_VIEWPORT_KEYS } }
  }
  const { tabTty, isOwnerLive } = subject
  const editor =
    subject.hostedAppId === "com.microsoft.VSCode" && subject.targetVersion === "1.151.0"
      ? HOSTED_PAGE_ROUTES.vscode
      : subject.hostedAppId === "cursor" && subject.targetVersion === "3.35.4"
        ? HOSTED_PAGE_ROUTES.cursor
        : undefined
  if (editor || (subject.hostedAppId === "iterm2" && subject.targetVersion === "3.7.10")) {
    return {
      viewportKeys: {
        route: editor ?? HOSTED_PAGE_ROUTES.iterm2,
        // iTerm2 hands plain Home and End to the program; its key map (DefaultGlobalKeyMap.plist) scrolls with these.
        keys: {
          pageUp: editor ? "Page_Up" : "shift+Page_Up",
          pageDown: editor ? "Page_Down" : "shift+Page_Down",
          top: "cmd+Home",
          bottom: "cmd+End",
        },
        // Edit > Clear Scrollback Buffer.
        ...(!editor && { clearHistory: "cmd+shift+k" }),
      },
    }
  }
  if (subject.hostedAppId === "terminal-app" && subject.targetVersion === "2.15") {
    // Apple Terminal User Guide ("Keyboard shortcuts in Terminal on Mac",
    // https://support.apple.com/guide/terminal/keyboard-shortcuts-trmlshtcts/mac):
    // "Page up: Command-Page Up", "Page down: Command-Page Down",
    // "Scroll to top: Command-Home", "Scroll to bottom: Command-End" (#34529 Piece 58).
    return {
      viewportKeys: {
        route: HOSTED_PAGE_ROUTES.terminalApp,
        keys: { pageUp: "cmd+Page_Up", pageDown: "cmd+Page_Down", top: "cmd+Home", bottom: "cmd+End" },
      },
    }
  }
  if (subject.hostedAppId === "cmux" && subject.targetVersion === "0.65.2") {
    // cmux v0.65.2 embeds Ghostty fork cb1ef7091cdef0b581ee2cbd83742b653253523e; its Darwin default bindings
    // (src/config/Config.zig:7024-7042) map super+page_up/page_down/home/end to
    // scroll_page_up, scroll_page_down, scroll_to_top, and scroll_to_bottom (#34529 Piece 58).
    return {
      viewportKeys: {
        route: HOSTED_PAGE_ROUTES.cmux,
        keys: { pageUp: "cmd+Page_Up", pageDown: "cmd+Page_Down", top: "cmd+Home", bottom: "cmd+End" },
      },
    }
  }
  if (subject.hostedAppId === "warp" && subject.targetVersion === "v0.2026.12.09.08.19.stable_01") {
    // #34529 Piece 68: Warp hands Page Up/Down/Home/End to the running program (Piece 58), but mouse wheel
    // events over the owned window (button 4 up, button 5 down) scrolled Warp's history cleanly in runs
    // 52887884103 and 52899731722 without keys or clicks.
    return {
      viewportKeys: {
        route: WARP_WHEEL_VIEWPORT_ROUTE,
        keys: { pageUp: "wheel-up", pageDown: "wheel-down", top: "wheel-top", bottom: "wheel-bottom" },
      },
    }
  }
  if (
    subject.hostedAppId === "ghostty" &&
    subject.targetVersion === "1.4.0" &&
    tabTty !== undefined &&
    isOwnerLive !== undefined
  ) {
    return {
      viewportKeys: {
        route: GHOSTTY_1_4_VIEWPORT_ROUTE,
        keys: GHOSTTY_1_4_VIEWPORT_ACTIONS,
        input: ghosttyViewportInput({
          tty: tabTty,
          check() {
            if (!isOwnerLive()) throw new Error("Ghostty viewport action has no live owned terminal")
          },
        }),
      },
    }
  }
  return undefined
}

export function viewportRouteApplies(route: string, id: string): boolean {
  if (route === WARP_WHEEL_VIEWPORT_ROUTE) {
    return [
      "scrollback.viewport-hold-output",
      "scrollback.accumulate",
      "scrollback.total-lines",
      "scrollback.alt-screen",
      "erase.screen.scrollback",
    ].includes(id)
  }
  if (!monitoredViewportKey(route) || id === "scrollback.viewport-hold-output") return true
  if (route === LINUX_KITTY_HOLD_ROUTE || route === LINUX_WEZTERM_HOLD_ROUTE) return false
  // #34529 Piece 58: Terminal.app 2.15 and cmux 0.65.2 are not yet in ENDPOINT_BOUND_ROUTES,
  // so only viewport-hold-output and osc720 may use these key routes until a live run proves top/bottom.
  if (route === HOSTED_PAGE_ROUTES.terminalApp || route === HOSTED_PAGE_ROUTES.cmux) {
    return id === "extensions.osc720-scroll-up"
  }
  return [
    "scrollback.accumulate",
    "scrollback.alt-screen",
    "scrollback.total-lines",
    "extensions.osc720-scroll-up",
    "erase.screen.scrollback",
  ].includes(id)
}

/** A scroll binding must be consumed by the app. Listen before dispatch and collect
 * even split key sequences for the entire reply window without writing a query. */
export function viewportKeyInput(
  route: string,
  input: Pick<InputFixture, "injectKey">,
): Pick<InputFixture, "injectKey"> {
  if (!monitoredViewportKey(route)) return input
  return {
    async injectKey(key) {
      const heard = await readInjectedOutcome(/(?!)/, 250, () => input.injectKey(key))
      if (heard.rawBase64) {
        const count = Buffer.from(heard.rawBase64, "base64").length
        throw new Error(`${key} reached the program as ${count} bytes, so the scroll binding was not proven`)
      }
    },
  }
}

/**
 * Wheel-only viewport adapter for Warp (#34529 Piece 68): posts ONLY button 4 (wheel up) and button 5
 * (wheel down) over the owned window (no keys, no clicks), and listens for leaked bytes at every notch, up and down,
 * so mouse reporting or mode-1007 arrow keys never pass as viewport scrolling.
 */
export function viewportWheelInput(input: Pick<InputFixture, "injectClick">): Pick<InputFixture, "injectKey"> {
  let wheelUps = 0
  const notch = async (step: "wheel-up" | "wheel-down") => {
    const heard = await readInjectedOutcome(/(?!)/, 250, () => input.injectClick(step === "wheel-up" ? 4 : 5))
    if (!heard.rawBase64) return
    const count = Buffer.from(heard.rawBase64, "base64").length
    throw new Error(`${step} reached the program as ${count} bytes, so the wheel did not scroll the view`)
  }
  return {
    async injectKey(step) {
      if (step === "wheel-up") {
        wheelUps += 1
        await notch("wheel-up")
        return
      }
      if (step === "wheel-down") {
        await notch("wheel-down")
        wheelUps = Math.max(0, wheelUps - 1)
        return
      }
      if (step === "wheel-bottom") {
        // Extra wheel-down notches bring the view back to the bottom even if new output scrolled it further up.
        const steps = Math.max(wheelUps + 2, 2)
        wheelUps = 0
        for (let i = 0; i < steps; i++) {
          await notch("wheel-down")
        }
        return
      }
      throw new Error(`Warp wheel viewport route does not support step ${JSON.stringify(step)}`)
    },
  }
}

/**
 * Whether the viewport route applies to this qualified Linux subject (#34632): this run's own container launch of
 * xterm at a measured version, no multiplexer between the run and the app. Decided from the subject alone, before any
 * input install, so an install failure can never remove the route - the same shape as hostedViewportKeys below,
 * for the arm whose keys the container script declares at launch.
 */
export function linuxViewportKeys(subject: {
  readonly launchConfig?: string | null
  readonly appId: string | undefined
  readonly platform: string
  readonly targetVersion: string | undefined
  readonly runId: string | undefined
  readonly expectedLaunchRunId: string
  readonly multiplexed: boolean
}): { viewportKeys: NonNullable<OwnedTerminal["viewportKeys"]> } | undefined {
  if (
    subject.platform !== "linux" ||
    !subject.expectedLaunchRunId ||
    subject.runId !== subject.expectedLaunchRunId ||
    subject.multiplexed
  ) {
    return undefined
  }
  if (subject.appId === "xterm" && XTERM_VIEWPORT_KEY_VERSIONS.includes(subject.targetVersion ?? "")) {
    return { viewportKeys: { route: XTERM_411_VIEWPORT_ROUTE, keys: XTERM_411_VIEWPORT_KEYS } }
  }
  if (
    subject.appId === "kitty" &&
    subject.targetVersion === "0.51.1" &&
    / -o scrollbar=never(?: |$)/.test(subject.launchConfig?.split(" bun ", 1)[0] ?? "")
  ) {
    return {
      viewportKeys: {
        route: LINUX_KITTY_HOLD_ROUTE,
        keys: {
          pageUp: "ctrl+shift+Page_Up",
          pageDown: "ctrl+shift+Page_Down",
          top: "ctrl+shift+Home",
          bottom: "ctrl+shift+End",
        },
      },
    }
  }
  if (subject.appId === "wezterm" && subject.targetVersion === "0-unstable-2026-12-10") {
    // Only reverse the one Page Up. The input adapter refuses an empty top binding.
    return {
      viewportKeys: {
        route: LINUX_WEZTERM_HOLD_ROUTE,
        keys: { pageUp: "shift+Page_Up", pageDown: "shift+Page_Down", top: "", bottom: "shift+Page_Down" },
      },
    }
  }
  // 34278 (@cto a6ed9b08): Alacritty 0.17.0's own default bindings through XTEST, its own route. The arm's
  // "no pane read" declaration stays for every other subject; this route is checked before it, as on macOS.
  if (subject.appId === "alacritty" && subject.targetVersion === "0.17.0") {
    return { viewportKeys: { route: LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE, keys: ALACRITTY_0_17_VIEWPORT_KEYS } }
  }
  // The overlay covered nine pixels of the next calibration (#37276). Only the isolated history
  // launch hides it. This version has the same four default viewport bindings as Alacritty.
  if (
    subject.appId === "ghostty" &&
    subject.targetVersion === "1.4.0" &&
    subject.launchConfig?.split(" ").includes("--scrollbar=never")
  ) {
    return { viewportKeys: { route: LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE, keys: ALACRITTY_0_17_VIEWPORT_KEYS } }
  }
  return undefined
}

/**
 * The app this run's terminal is, resolved in ONE place (@cto 8c084f05). On the hosted Darwin arm the receipt
 * already proved the app from the launched executable and the measured ancestry, so the launcher's
 * TERMINFO_TARGET_ID must not be a second source for that fact; the Linux arm has no such receipt and keeps the
 * launcher's value, unchanged. `hostedAppId` is only ever set by a hosted Darwin receipt.
 */
export function resolveOwnedAppId(input: {
  readonly platform: string
  readonly hostedAppId: string | undefined
  readonly launcherAppId: string | undefined
}): string | undefined {
  return input.platform === "darwin" && input.hostedAppId !== undefined ? input.hostedAppId : input.launcherAppId
}

/**
 * History arm for a Linux app that has no installed reader (#34278).
 * Alacritty exposes no pane read, as on macOS. Ghostty's scrollback-file action is an accepted read
 * (@cto a1663f9d) that this arm does not invoke. xterm has no reader among the installed ones
 * (kitty, screen, tmux, wezterm). Each is a missing arm, so the row stays work.
 * A reader already installed, or any non-Linux arm, returns nothing so this cannot replace it.
 * The two checks live here so createOwnedTerminal's complexity does not grow.
 */
export function linuxScrollbackArm(
  linux: object | undefined,
  readScrollback: unknown,
  appId: string | undefined,
): { readonly scrollbackProbeTodo?: string } {
  if (linux === undefined || readScrollback !== undefined) return {}
  if (appId === "alacritty") return { scrollbackProbeTodo: NO_PANE_READ }
  if (appId === "ghostty") {
    return { scrollbackProbeTodo: "this Linux arm does not invoke Ghostty's scrollback-file action" }
  }
  if (appId === "xterm") return { scrollbackProbeTodo: "this Linux arm has no history reader for xterm" }
  return {}
}

/** Terminal.app's own row: one object, so the map and the pasteboard fixture cannot disagree. */
const TERMINAL_APP_HOSTED: HostedDarwinApp = {
  id: "terminal-app",
  comm: "Terminal",
  titleRead: "none",
  titleUnavailable:
    "Hosted Darwin title read unavailable for Terminal.app: this run can only read the whole window title, not the title the program set. These results come from a run on our own Mac.",
  captureWindowSelection: "largest",
}

const HOSTED_DARWIN_EXECUTABLE: Record<string, HostedDarwinApp> = {
  Terminal: TERMINAL_APP_HOSTED,
  // The System Events permission dialog hangs a hosted iTerm2 collector (#33017).
  iTerm2: { id: "iterm2", comm: "iTerm2", titleRead: "none", captureWindowSelection: "largest" },
  // Ghostty's own scrollback-file action is an acceptable read under @cto a1663f9d's five conditions, so the
  // absence here is Alacritty/Code/Cursor only.
  ghostty: { id: "ghostty", comm: "ghostty", titleRead: "window" },
  alacritty: {
    id: "alacritty",
    comm: "alacritty",
    titleRead: "window",
    scrollbackProbeTodo: NO_PANE_READ,
  },
  Alacritty: {
    id: "alacritty",
    comm: "alacritty",
    titleRead: "window",
    scrollbackProbeTodo: NO_PANE_READ,
  },
  // WezTerm.app's CFBundleExecutable is wezterm-gui; the `wezterm` CLI only starts it.
  "wezterm-gui": { id: "wezterm", comm: "wezterm-gui", titleRead: "window" },
  // On 33821 calibration run 43325922491 the run wrote its own marker title and the window server still
  // reported "[Extension Development Host] Cursor" (other-title). That is the app's window title, so the
  // read could not observe the run's title; the counted runs attempted no title-row read (titleRead none).
  // Cursor's terminal overlay scrollbar fades in and out beside the grid: across the 268 window frames of hosted run
  // 44688285702 (Cursor 3.30.14, grid x 20-887, y 78-651) the only change outside the grid is its thumb at x 890-903
  // in rows 105-651, while the toolbar and status bar never change (from outside-grid diff of that run).
  // Calibration excuses exactly that rectangle and records the count (#37222).
  Cursor: {
    id: "cursor",
    comm: "Cursor",
    titleRead: "none",
    captureChromeBand: { y: 105, height: 547, x: 890, width: 14, reason: "Cursor terminal scrollbar" },
    scrollbackProbeTodo: EDITOR_SCROLLBACK_PROBE_TODO,
    titleUnavailable:
      "Hosted Darwin title read unavailable for Cursor: on 33821 calibration run 43325922491 the read saw the window server report the app's own window title (\"[Extension Development Host] Cursor\") rather than that run's title, so it could not observe the title and the row recorded other-title; the counted runs attempted no title-row read (titleRead none)",
  },
  // On 33821 calibration run 43325922491 the last poll was killed at the 2 s census cap with
  // "[Extension Development Host] Visual Studio Code" observed, so the row recorded read-failed with
  // that name observed; the counted runs attempted no title-row read (titleRead none).
  Code: {
    id: "com.microsoft.VSCode",
    comm: "Code",
    titleRead: "none",
    scrollbackProbeTodo: EDITOR_SCROLLBACK_PROBE_TODO,
    titleUnavailable:
      "Hosted Darwin title read unavailable for com.microsoft.VSCode: on 33821 calibration run 43325922491 the poll was killed at the 2 s census cap with its last observation the app's own window title (\"[Extension Development Host] Visual Studio Code\") rather than that run's title, so the row recorded read-failed with that name observed; the counted runs attempted no title-row read (titleRead none)",
  },
  // Warp's title bar shows an "Update Warp" pill ~3 s after launch (797 px at y 6-29 on run 42861023633; grid from
  // y 46), so calibration excuses the bar, y 0-35, and records the count (33056, @cto f15dec92). Not lower: with
  // JetBrains Mono the grid starts at y 39 (run 52941249881).
  stable: {
    id: "warp",
    comm: "stable",
    titleRead: "window",
    captureChromeBand: { y: 0, height: 36, reason: "Warp title bar: Update Warp pill" },
    // Run 44687076948: launch 06:24:15Z, six reads 06:25:11-06:26:23Z refused off the calibrated origin, and the
    // first read on it came 139 s after launch (83 s after the first probe). Ruling C on 33774 (@chief b83b016c,
    // 2411997): grade only settled frames, with a wait of 90 s or more once before the first probe (37225, @cto 4fe1d8be).
    launchSettle: {
      seconds: 90,
      reason: "ruling C on 33774: run 44687076948 first held its calibrated origin 139 s after launch",
    },
  },
  // On 33821 calibration run 43327254711 the 2 s window-name measurement was killed at 2003 ms with its
  // last observation "Terminal", the pre-marker name. Every raster-capture census of the same cmux window
  // (id 36, /Applications/cmux.app) after the marker write did record that run's title, through
  // 23:17:27.999Z — so the receipt showed a capped read, not an app that can never expose its title.
  // #34155: the refusal used to throw before the reader could spawn, so no hosted run ever attempted the
  // read; cmux now takes the same CG window-name reader as the other window-title rows. Measured on hosted
  // run 45185185819 at c0c5edf8: OSC 2 reads returned the run's control and target titles inside the budget
  // (extensions.osc2-title supported, four values, seven rereads each), so the "Terminal" observation was
  // the capped calibration measurement, not an app that cannot expose its title. OSC 0 icon+title keeps its
  // own row: its title-clause controls did not read back in the same run.
  cmux: {
    id: "cmux",
    comm: "cmux",
    titleRead: "window",
  },
}
const CMUX_GUI_EXECUTABLE_PATH = "/Applications/cmux.app/Contents/MacOS/cmux"

const HOSTED_DARWIN_COMMS = new Set([
  "Terminal",
  "iTerm2",
  "ghostty",
  "alacritty",
  "wezterm-gui",
  "Cursor",
  "Code",
  "stable",
  "cmux",
])

/** macOS `ps -o comm=` prints a full executable path; match and stop on the last segment. */
function hostedDarwinCommBase(comm: string): string {
  const trimmed = comm.trim()
  const slash = trimmed.lastIndexOf("/")
  return slash === -1 ? trimmed : trimmed.slice(slash + 1)
}

/** Map a github-hosted-runner appLaunch.executablePath to the hosted Mac apps. */
export function hostedDarwinAppFromExecutablePath(executablePath: string): HostedDarwinApp {
  const base = executablePath.split("/").pop() ?? ""
  const app =
    base === "cmux" && executablePath !== CMUX_GUI_EXECUTABLE_PATH ? undefined : HOSTED_DARWIN_EXECUTABLE[base]
  if (!app) {
    throw new Error(
      `Hosted Darwin receipt executable is not one of Terminal, iTerm2, ghostty, alacritty, wezterm, Cursor, Code, stable, cmux: ${JSON.stringify(executablePath)}`,
    )
  }
  return app
}

/**
 * Grant-time process identity: the probe's ancestry must reach the receipt's app, never a different terminal.
 * Rows follow the measured collector-to-launchd chain, so the last app match is its outermost ancestor.
 */
export function requireHostedDarwinAppAncestor(
  expectedComm: string,
  rows: AncestryRow[],
  receiptExecutablePath?: string,
): AncestryRow {
  const other = rows.find((row) => {
    const base = hostedDarwinCommBase(row.comm)
    return (
      HOSTED_DARWIN_COMMS.has(base) &&
      base !== expectedComm &&
      (base !== "cmux" || row.comm.trim() === CMUX_GUI_EXECUTABLE_PATH)
    )
  })
  if (other) {
    throw new Error(
      `Hosted Darwin ancestry reached ${other.comm} (pid ${other.pid}) while the receipt names ${expectedComm}`,
    )
  }
  const named = rows.findLast((row) =>
    expectedComm === "cmux"
      ? receiptExecutablePath === CMUX_GUI_EXECUTABLE_PATH && row.comm.trim() === receiptExecutablePath
      : receiptExecutablePath === undefined
        ? hostedDarwinCommBase(row.comm) === expectedComm
        : row.comm.trim() === receiptExecutablePath,
  )
  if (!named) {
    const found = [...rows]
      .reverse()
      .map((row) => `${row.comm} (pid ${row.pid})`)
      .join(", ")
    throw new Error(`Hosted Darwin ancestry never reached ${expectedComm}; found ${found}`)
  }
  return named
}

/**
 * One line naming every hop the hosted Darwin proof walked, kernel path included, so a run's
 * collector.log carries the chain #30392 Acceptance 4 cites instead of only the refusal that used it.
 * A row whose kernel read failed says so by name rather than printing argv0 as if it were the path.
 */
export function formatHostedDarwinAncestry(rows: AncestryRow[]): string {
  return rows
    .map((row) => {
      const hop = `${String(row.pid)}:${row.comm.trim()}`
      if (row.kernelExecutableError) return `${hop} <kernel-error: ${row.kernelExecutableError}>`
      return row.kernelExecutable ? `${hop} <${row.kernelExecutable}>` : hop
    })
    .join(" <- ")
}

function readProcessAncestry(startPid: number, stopPid?: number, kernelIdentity = false): AncestryRow[] {
  const rows: AncestryRow[] = []
  const seen = new Set<number>()
  let pid = startPid
  while (pid > 0 && !seen.has(pid)) {
    seen.add(pid)
    const measured = process.platform === "darwin" && stopPid !== undefined
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" }
    const birth = () =>
      parseLstart(
        execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
          encoding: "utf8",
          timeout: 1000,
          maxBuffer: 256,
          env,
        }),
      )
    const before = measured ? birth() : undefined
    const line = execFileSync(
      "/bin/ps",
      measured
        ? ["-p", String(pid), "-o", "pid=,ppid=,uid=,ruid=,tty="]
        : ["-p", String(pid), "-o", "pid=", "-o", "ppid=", "-o", "comm="],
      {
        encoding: "utf8",
        timeout: 1000,
        maxBuffer: 256,
        env,
      },
    ).trim()
    const match = (measured ? /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/ : /^(\d+)\s+(\d+)\s+(.+)$/).exec(line)
    const pidText = match?.[1]
    const ppidText = match?.[2]
    const comm = measured
      ? execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], {
          encoding: "utf8",
          timeout: 1000,
          maxBuffer: 256,
          env,
        }).trim()
      : match?.[3]
    if (!pidText || !ppidText || comm === undefined || Number(pidText) !== pid) {
      throw new Error(`Hosted Darwin ancestry ps parse failed for pid ${pid}: ${JSON.stringify(line)}`)
    }
    const row: AncestryRow = { pid: Number(pidText), ppid: Number(ppidText), comm: comm.trim() }
    if (kernelIdentity && process.platform === "darwin") {
      // Tmux attachment and hosted ancestry evidence both need kernel paths, never argv0 as a substitute.
      // The measured mux walk keeps this read inside its existing birth check.
      const kernel = kernelExecPath(row.pid)
      row.kernelExecutable = kernel.path
      row.kernelExecutableReader = kernel.reader
      row.kernelExecutableError = kernel.error
      row.kernelExecutableAttempts = kernel.attempts
    }
    if (measured) {
      row.uid = Number(match?.[3])
      row.startedAtEpochSeconds = before
      const tty = match?.[5]
      if (tty === "??") row.ttyRdev = null
      else {
        if (!tty || !/^tty[a-zA-Z0-9._-]+$/.test(tty)) throw new Error(`Darwin pid ${pid} has no measured TTY name`)
        let raw: string
        try {
          raw = execFileSync("/usr/bin/stat", ["-f", "%r", `/dev/${tty}`], {
            encoding: "utf8",
            timeout: 1000,
            maxBuffer: 256,
          })
        } catch (error) {
          throw new Error(
            `Darwin pid ${pid} TTY /dev/${tty} could not be measured: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
        if (!/^[0-9]+\n?$/.test(raw)) {
          throw new Error(`Darwin pid ${pid} TTY rdev is not decimal: ${JSON.stringify(raw)}`)
        }
        row.ttyRdev = Number(raw.trim())
      }
      const command = processCommand(pid)
      if (command === null) throw new Error(`Darwin pid ${pid} command could not be measured`)
      row.command = command
      if (birth() !== before) throw new Error(`Darwin pid ${pid} birth changed during measurement`)
    }
    rows.push(row)
    if (pid === stopPid) break
    if (hostedDarwinCommBase(row.comm) === "launchd" || row.pid === 1 || row.ppid === 0 || row.ppid === row.pid) break
    pid = row.ppid
  }
  return rows
}

type DarwinMuxInput = { subject: ProbeSubject; outerApp: OuterAppProof }

/** Complete the existing proof from the one ancestry reader. Historical launch bytes stay intact;
 * the existing placement owner performs their strict outer-launch join. */
function readDarwinMuxAttachment(
  input: DarwinMuxInput,
  assertion: ProcessOwnerAssertion,
  captureRunId: string,
): DarwinMuxAttachmentProof {
  const { subject, outerApp } = input
  const mux = subject.id
  if (subject.kind !== "mux" || mux !== "tmux" || subject.mux !== mux || !subject.config) {
    throw new Error("Darwin mux target has no measured mux/configuration")
  }
  const rows = readProcessAncestry(process.pid, assertion.ownerPid, true)
  const chain = rows.map((row) => {
    if (row.uid === undefined || row.startedAtEpochSeconds === undefined || row.ttyRdev === undefined) {
      throw new Error(`Darwin pid ${row.pid} lacks measured birth, UID or TTY`)
    }
    return {
      pid: row.pid,
      ppid: row.ppid,
      uid: row.uid,
      startedAtEpochSeconds: row.startedAtEpochSeconds,
      executablePath: row.comm,
      ttyRdev: row.ttyRdev,
      kernelExecutable: row.kernelExecutable,
      kernelExecutableReader: row.kernelExecutableReader,
      kernelExecutableError: row.kernelExecutableError,
      kernelExecutableAttempts: row.kernelExecutableAttempts,
    }
  })
  const collector = chain[0],
    shell = chain.at(-3),
    owner = chain.at(-1)
  const server = chain[1]
  if (!collector || !shell || !owner || !server?.kernelExecutable) {
    throw new Error("Darwin mux ancestry lacks named roles")
  }
  const binary = server.kernelExecutable
  const run = (args: string[]) => {
    const result = spawnSync(binary, args, {
      encoding: "utf8",
      timeout: 1000,
      maxBuffer: 4096,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    })
    if (result.error || result.signal || result.status !== 0) {
      throw new Error(`Darwin mux ${binary} ${args.join(" ")} failed: ${JSON.stringify(result)}`)
    }
    return { stdout: String(result.stdout), stderr: String(result.stderr) }
  }
  const argv = rows[1]?.command?.split(/\s+/) ?? []
  if (/\s/.test(subject.config) || !argvCarriesMarker(argv, { flag: "-f", value: subject.config })) {
    throw new Error("Darwin mux live argv differs from its explicit configuration")
  }
  const named = argv.indexOf("-S")
  const selected = named >= 0 && argv.lastIndexOf("-S") === named ? argv[named + 1] : undefined
  if (!selected) throw new Error("Darwin mux live argv names no unique socket/session")
  const socketPath = selected
  if (!isAbsolute(socketPath)) throw new Error("Darwin tmux socket is not an absolute measured path")
  const listed = run([
    "-S",
    socketPath,
    "list-clients",
    "-F",
    "#{client_pid}\t#{client_tty}\t#{session_id}\t#{client_session}",
  ])
    .stdout.trim()
    .split("\n")
  const fields = listed[0]?.split("\t")
  if (listed.length !== 1 || !fields || fields.length !== 4) {
    throw new Error("Darwin tmux has no unique measured attached client")
  }
  const [clientPid, clientTty, sessionId, sessionName] = fields
  if (!clientPid || !clientTty || !sessionId || !sessionName || !/^[0-9]+$/.test(clientPid)) {
    throw new Error("Darwin tmux attached-client fields are missing or malformed")
  }
  const clientRows = readProcessAncestry(Number(clientPid), assertion.ownerPid, true)
  const row = clientRows[0]
  if (
    !row ||
    row.uid === undefined ||
    row.startedAtEpochSeconds === undefined ||
    row.ttyRdev === undefined ||
    clientRows[1]?.pid !== shell.pid ||
    row.kernelExecutable !== binary
  ) {
    throw new Error("Darwin tmux client is not the measured outer shell child")
  }
  if (!/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(clientTty) || statSync(clientTty).rdev !== row.ttyRdev) {
    throw new Error("Darwin tmux listed client TTY differs from the measured client")
  }
  const client = {
    ...row,
    startedAtEpochSeconds: row.startedAtEpochSeconds,
    ttyRdev: row.ttyRdev,
    executablePath: row.comm,
    uid: row.uid,
  }
  const session = sessionName
  const serverPid = run(["-S", socketPath, "display-message", "-p", "#{pid}"]).stdout.trim()
  const panes = run([
    "-S",
    socketPath,
    "list-panes",
    "-a",
    "-F",
    "#{session_id}\t#{pane_id}\t#{pane_pid}\t#{pane_tty}\t#{socket_path}",
  ])
    .stdout.trim()
    .split("\n")
  const pane = panes
    .map((line) => line.split("\t"))
    .filter((row) => row[0] === sessionId && row[2] === String(collector.pid) && row[4] === socketPath)
  if (serverPid !== String(server.pid) || pane.length !== 1) {
    throw new Error("Darwin tmux socket/session does not join the measured collector/server")
  }
  const paneTty = pane[0]?.[3]
  if (!paneTty || !/^\/dev\/tty[a-zA-Z0-9._-]+$/.test(paneTty) || statSync(paneTty).rdev !== collector.ttyRdev) {
    throw new Error("Darwin tmux listed pane TTY differs from the measured collector")
  }
  if (!statSync(socketPath).isSocket()) throw new Error(`Darwin mux socket ${socketPath} is not a socket`)
  const rawPreflight = outerApp.rawReplies["collector.preflightIdentity"]
  const launch = outerApp.rawReplies["collector.outerLaunch"]
  if (!rawPreflight || !launch) throw new Error("Darwin mux lacks retained preflight identity or outer launch bytes")
  const value = parseJsonStrict("Darwin mux outer preflight", rawPreflight)
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Darwin mux preflight identity is not an object")
  }
  const preflight = value as Record<string, unknown>
  if (preflight.launchRunId !== assertion.launchRunId) throw new Error("Darwin mux preflight names another launch run")
  const bootReader = HOSTED_IDENTITY_SOURCES.macOS.sources.bootIdSha256
  const bootId = execFileSync(`/usr/sbin/${bootReader.command}`, [...bootReader.args], {
    encoding: "utf8",
    timeout: 1000,
    maxBuffer: 256,
  }).trim()
  const version = run(["-V"])
  const versionText = version.stdout + version.stderr
  const tokens = measuredVersionTokens(versionText)
  if (tokens.length !== 1) throw new Error("Darwin tmux version has no unique measured version")
  const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex")
  const proof = parseMuxAttachmentProof({
    platform: "darwin",
    mux,
    bootId,
    receiptSha256: digest(launch),
    launchRunId: assertion.launchRunId,
    captureRunId,
    preflightCollector: { pid: preflight.pid, startedAtEpochSeconds: preflight.startedAtEpochSeconds },
    outerShell: { pid: shell.pid, startedAtEpochSeconds: shell.startedAtEpochSeconds, ttyRdev: shell.ttyRdev },
    outerTerminal: { pid: assertion.ownerPid, startedAtEpochSeconds: owner.startedAtEpochSeconds },
    collector: {
      pid: collector.pid,
      startedAtEpochSeconds: collector.startedAtEpochSeconds,
      ttyRdev: collector.ttyRdev,
    },
    attachedClient: { pid: client.pid, startedAtEpochSeconds: client.startedAtEpochSeconds, ttyRdev: client.ttyRdev },
    chain,
    executable: {
      path: binary,
      sha256: digest(readFileSync(binary)),
      version: tokens[0],
    },
    config: { path: subject.config, sha256: digest(readFileSync(subject.config)) },
    socketPath,
    session,
  })
  if (proof.platform !== "darwin") throw new Error("Darwin mux producer returned another platform")
  return proof
}
type OutputBinding = LinuxBinding | DarwinBinding | WindowsBinding

function selectedFd(out: NodeJS.WriteStream): number {
  const fd = (out as { fd?: unknown }).fd
  if (
    typeof fd !== "number" ||
    !Number.isSafeInteger(fd) ||
    fd < 0 ||
    (out !== process.stdout && !(out instanceof WriteStream))
  ) {
    throw new Error(`Owned output is not a real TTY stream (fd ${String(fd)})`)
  }
  if (!isatty(0)) throw new Error("Owned input fd 0 is not a TTY")
  if (!isatty(fd)) throw new Error(`Owned output fd ${fd} is not a TTY`)
  return fd
}

/** Linux keeps the existing controlling tty_nr and collector-opened alias rule. */
function linuxOutput(out: NodeJS.WriteStream): LinuxBinding {
  const fd = selectedFd(out)
  const stat = readFileSync("/proc/self/stat", "utf8")
  const fields = stat
    .slice(stat.lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/)
  const ttyNumber = Number(fields[4])
  if (!Number.isInteger(ttyNumber) || ttyNumber < -2147483648 || ttyNumber > 2147483647) {
    throw new Error(`Invalid controlling tty_nr ${String(fields[4])}`)
  }
  const controlling = ttyNumber >>> 0
  const inputDevice = device(fstatSync(0, { bigint: true }))
  if (controlling === 0 || inputDevice.rdev !== String(controlling)) {
    throw new Error(`Owned input device ${inputDevice.rdev} differs from controlling tty_nr ${controlling}`)
  }
  const inputRdev = controlling
  const outputDevice = device(fstatSync(fd, { bigint: true }))
  if (outputDevice.rdev === String(controlling)) {
    return {
      platform: "linux",
      matched: "pty",
      selectedFd: fd,
      controllingTtyNr: controlling,
      inputRdev,
      outputRdev: controlling,
      outputDevice,
    }
  }
  if (wasCollectorOpenedControllingTTY(out) && outputDevice.rdev === "1280") {
    return {
      platform: "linux",
      matched: "dev-tty",
      selectedFd: fd,
      controllingTtyNr: controlling,
      inputRdev,
      outputRdev: 1280,
      outputDevice,
    }
  }
  throw new Error(`Owned output device ${outputDevice.rdev} differs from controlling tty_nr ${controlling}`)
}

const LINUX_CONTROLLING_PTS_TTY = /^\/dev\/pts\/[0-9]+$/u

function readLinuxWezTermControllingTty(controllingTtyNr: number): {
  readonly ttyPath: string
  readonly inputDevice: Device
} {
  const ttyPath = realpathSync("/proc/self/fd/0")
  if (!LINUX_CONTROLLING_PTS_TTY.test(ttyPath)) {
    throw new Error(
      `Owned Linux WezTerm controlling TTY ${JSON.stringify(ttyPath)} does not match admitted ${String(LINUX_CONTROLLING_PTS_TTY)}`,
    )
  }
  const inputDevice = device(fstatSync(0, { bigint: true }))
  if (inputDevice.rdev !== String(controllingTtyNr)) {
    throw new Error(
      `Owned Linux WezTerm fd 0 device rdev ${inputDevice.rdev} differs from controlling tty_nr ${controllingTtyNr}`,
    )
  }
  const ttyDevice = device(statSync(ttyPath, { bigint: true }))
  if (ttyDevice.rdev !== String(controllingTtyNr)) {
    throw new Error(
      `Owned Linux WezTerm controlling TTY ${ttyPath} rdev ${ttyDevice.rdev} differs from controlling tty_nr ${controllingTtyNr}`,
    )
  }
  if (!sameDevice(ttyDevice, inputDevice)) {
    throw new Error(
      `Owned Linux WezTerm controlling TTY ${ttyPath} device ${JSON.stringify(ttyDevice)} differs from fd 0 device ${JSON.stringify(inputDevice)}`,
    )
  }
  return { ttyPath, inputDevice }
}

/** Darwin's ps name is paired with a same-read stat of that named PTY. Both Darwin claim arms bind
 * through this one function: they differ in how the TTY was proven, never in the device binding. */
function darwinOutput(out: NodeJS.WriteStream, assertedTty: string): DarwinBinding {
  if (out !== process.stdout || (out as { fd?: unknown }).fd !== 1) {
    throw new Error("Owned Darwin output requires the daemon's real stdout PTY")
  }
  selectedFd(out)
  const controllingTty = execFileSync("/bin/ps", ["-p", String(process.pid), "-o", "tty="], {
    encoding: "utf8",
    timeout: 1000,
    maxBuffer: 256,
  }).trim()
  if (!/^tty[a-zA-Z0-9._-]+$/.test(controllingTty)) {
    throw new Error(`Owned Darwin worker has no valid controlling TTY: ${JSON.stringify(controllingTty)}`)
  }
  if (`/dev/${controllingTty}` !== assertedTty) {
    throw new Error(`Owned Darwin worker TTY /dev/${controllingTty} differs from asserted tab ${assertedTty}`)
  }
  const inputDevice = device(fstatSync(0, { bigint: true }))
  const outputDevice = device(fstatSync(1, { bigint: true }))
  const tabDevice = device(statSync(assertedTty, { bigint: true }))
  if (!sameDevice(inputDevice, outputDevice) || !sameDevice(outputDevice, tabDevice)) {
    throw new Error("Owned Darwin input, selected stdout and asserted tab PTY device identities differ")
  }
  return { platform: "darwin", selectedFd: 1, controllingTty, tabTty: assertedTty, inputDevice, outputDevice }
}

/** Hosted Darwin PTY bind: fd0, selected out, and ps-tty are one device. Never calls darwinOutput. */
function darwinHostedOutput(out: NodeJS.WriteStream): DarwinBinding {
  if (process.platform !== "darwin") throw new Error("Owned Darwin hosted terminal requires Darwin")
  const fd = selectedFd(out)
  const controllingTty = execFileSync("/bin/ps", ["-p", String(process.pid), "-o", "tty="], {
    encoding: "utf8",
    timeout: 1000,
    maxBuffer: 256,
  }).trim()
  if (!/^tty[a-zA-Z0-9._-]+$/.test(controllingTty)) {
    throw new Error(`Hosted Darwin worker has no valid controlling TTY: ${JSON.stringify(controllingTty)}`)
  }
  const ttyPath = `/dev/${controllingTty}`
  const inputDevice = device(fstatSync(0, { bigint: true }))
  const outputDevice = device(fstatSync(fd, { bigint: true }))
  const ttyDevice = device(statSync(ttyPath, { bigint: true }))
  if (!sameDevice(inputDevice, outputDevice) || !sameDevice(outputDevice, ttyDevice)) {
    throw new Error("Hosted Darwin input, selected output and controlling TTY device identities differ")
  }
  return {
    platform: "darwin",
    selectedFd: fd,
    controllingTty,
    tabTty: ttyPath,
    inputDevice,
    outputDevice,
  }
}

/** Hosted Windows console bind. There is no fd device to compare on Windows - the collector's own
 * CONOUT$ stream or inherited TTY stdout IS the console - so the bind is (a) this is the
 * collector's own controlling output stream and (b) the console window handle the geometry read
 * is checked against. */
function windowsHostedOutput(out: NodeJS.WriteStream, consoleIdentity: string): WindowsBinding {
  if (process.platform !== "win32") throw new Error("Owned Windows hosted terminal requires Windows")
  const isInheritedConsoleStdout = out === process.stdout && process.stdout.isTTY === true
  if (!wasCollectorOpenedControllingTTY(out) && !isInheritedConsoleStdout) {
    throw new Error("Owned Windows hosted terminal requires the collector's own CONOUT$ output stream")
  }
  return { platform: "windows", consoleIdentity }
}

/** What a child-environment reading names as its terminal: the measured device, or on Windows the console window. */
export const childTerminalName = (binding: OutputBinding): string =>
  binding.platform === "linux"
    ? `tty_nr=${binding.controllingTtyNr};fd=${binding.selectedFd};rdev=${binding.outputRdev}`
    : binding.platform === "darwin"
      ? binding.controllingTty
      : `console=${binding.consoleIdentity}`

const geometrySource = (binding: OutputBinding): OwnedTerminal["geometrySource"] =>
  binding.platform === "linux"
    ? "stty size on a /proc/self/fd reopen of the verified output device"
    : binding.platform === "darwin"
      ? "stty size on a /dev/fd reopen of the verified output device"
      : WINDOWS_FFI_SOURCE

/** Always reopen the selected output, verify that clone, then ask stty for a fresh size. */
async function readBoundGeometry(
  binding: OutputBinding,
  windowsKernel?: ReturnType<typeof loadKernel32>,
): Promise<GeometryMeasurement> {
  // The Windows arm is the one read with no fd to reopen: the console read IS the verified read, on
  // the console windowsHostedOutput bound this process to.
  if (binding.platform === "windows") return readWindowsBoundGeometry(windowsKernel)
  const at = new Date().toISOString()
  const source = geometrySource(binding)
  const unavailable = (diagnostic: string, stdout = "", stderr = ""): GeometryMeasurement => ({
    status: "unavailable",
    at,
    source,
    diagnostic,
    stdout,
    stderr,
  })
  return new Promise((resolve) => {
    let stdout = ""
    let stderr = ""
    let diagnostic: string | undefined
    let settled = false
    let inputFd: number | undefined
    try {
      const path = binding.platform === "linux" ? "/proc/self/fd" : "/dev/fd"
      inputFd = openSync(`${path}/${binding.selectedFd}`, constants.O_RDONLY | constants.O_NOCTTY)
      const reopened = device(fstatSync(inputFd, { bigint: true }))
      if (!isatty(inputFd) || !sameDevice(reopened, binding.outputDevice)) {
        closeSync(inputFd)
        inputFd = undefined
        resolve(unavailable(`stty reopened selected output fd ${binding.selectedFd} is not the verified output device`))
        return
      }
    } catch (error) {
      if (inputFd !== undefined) closeSync(inputFd)
      resolve(
        unavailable(
          `stty could not reopen selected output fd ${binding.selectedFd}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      return
    }
    let child: ChildProcess
    try {
      child = spawn(binding.platform === "darwin" ? "/bin/stty" : "stty", ["size"], {
        stdio: [inputFd, "pipe", "pipe"],
      })
    } catch (error) {
      closeSync(inputFd)
      resolve(unavailable(`stty size failed to start: ${error instanceof Error ? error.message : String(error)}`))
      return
    }
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      closeSync(inputFd)
      if (!diagnostic && code !== 0) diagnostic = `stty size exited ${String(code)}`
      const match = /^(\d+) (\d+)\n?$/.exec(stdout)
      const rows = Number(match?.[1])
      const cols = Number(match?.[2])
      if (!diagnostic && match && Number.isSafeInteger(rows) && rows > 0 && Number.isSafeInteger(cols) && cols > 0) {
        resolve({ status: "measured", at, source, rows, cols, stdout, stderr })
      } else {
        resolve(unavailable(diagnostic ?? "stty size returned invalid rows and cols", stdout, stderr))
      }
    }
    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString("utf8")
      if (Buffer.byteLength(next) > 256) {
        diagnostic = "stty size output exceeded 256 bytes"
        child.kill("SIGKILL")
      }
      return next.slice(0, 256)
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on("error", (error) => {
      diagnostic = `stty size failed: ${error.message}`
      finish(null)
    })
    child.on("close", finish)
    const timer = setTimeout(() => {
      diagnostic = "stty size timed out after 1000 ms"
      child.kill("SIGKILL")
      finish(null)
    }, 1000)
  })
}

/**
 * The Windows geometry read. The source names WHICH read answered (the ffi console read, or the
 * `mode con` fallback) rather than claiming the primary; with neither answering, the result is
 * `unavailable` carrying both attempts' diagnostics, so the caller keeps today's loud note instead
 * of grading on a guessed size.
 */
async function readWindowsBoundGeometry(kernel?: ReturnType<typeof loadKernel32>): Promise<GeometryMeasurement> {
  const at = new Date().toISOString()
  // The arm loads kernel32 once; the geometry read reuses that binding instead of loading a second.
  const read = await readConsoleGeometry({ ffi: () => readWindowsConsoleGeometry(kernel) })
  if (read.status === "measured") {
    return {
      status: "measured",
      at,
      source: read.via === "ffi" ? WINDOWS_FFI_SOURCE : WINDOWS_MODE_CON_SOURCE,
      rows: read.rows,
      cols: read.cols,
      stdout: "",
      stderr: "",
    }
  }
  return {
    status: "unavailable",
    at,
    source: WINDOWS_FFI_SOURCE,
    diagnostic: read.diagnostic,
    stdout: "",
    stderr: "",
  }
}

const verifiedTerminalOwners = new WeakMap<
  OwnedTerminal,
  {
    captureRunId: string
    out: NodeJS.WriteStream
    processOwnerBasis?: string
    /**
     * What the basis covers. Only the process arm issues one, and it covers the whole app instance
     * ("process"). A basis that names no scope covers nothing, and admission refuses it rather than
     * guessing; "window" stays readable for stored runs but no arm may issue it (#34148, @cto
     * condition 1 as revised).
     */
    processOwnerBasisScope?: "process"
  }
>()

export function ownedTerminalVerifiedFor(
  owner: OwnedTerminal | undefined,
  captureRunId: string,
  out: NodeJS.WriteStream,
): boolean {
  const grant = owner && verifiedTerminalOwners.get(owner)
  return grant !== undefined && grant.captureRunId === captureRunId && grant.out === out
}

/**
 * A verified owner basis: the sentence a run carries AND what it covers, returned together so the two
 * can never disagree. A basis without a scope does not exist by construction (#34148, @cto revise).
 */
export interface OwnedTerminalBasis {
  readonly basis: string
  readonly scope: OwnerBasisScope
}

/** The verified process arm's lifetime basis and scope, bound to the same live capture grant. */
export function ownedTerminalProcessBasisFor(
  owner: OwnedTerminal | undefined,
  captureRunId: string,
  out: NodeJS.WriteStream,
): OwnedTerminalBasis | undefined {
  if (!owner || !ownedTerminalVerifiedFor(owner, captureRunId, out)) return undefined
  const grant = verifiedTerminalOwners.get(owner)
  if (grant?.processOwnerBasis === undefined) return undefined
  // The scope is recorded by whichever arm issued the basis. An arm that issued one without naming
  // its scope is a defect, not a default: refuse loudly rather than guess a coverage.
  if (grant.processOwnerBasisScope === undefined) {
    throw new Error(`owner basis ${JSON.stringify(grant.processOwnerBasis)} was issued without a scope`)
  }
  return { basis: grant.processOwnerBasis, scope: grant.processOwnerBasisScope }
}

/**
 * A read reduced to what a record may publish: which read it was, the receipt's hash and length so the
 * receipt can be matched without being shown, and the counts it proved (@cto REVISE 2026-11-13).
 */
const cmuxReadRecord = (kind: "grant" | "read", receipt: string, facts: CmuxReadFacts): CmuxLastRead => ({
  kind,
  receiptSha256: createHash("sha256").update(receipt).digest("hex"),
  receiptLength: receipt.length,
  ...facts,
})

const pathSeparator = /[\\/]/u

/**
 * A refusal's code is always publishable; its reason is a diagnostic the CLI wrote and may name the path it
 * failed on. A reason carrying a separator is withheld by name rather than published or silently dropped.
 */
const publishedRefusal = (failure: string): string => {
  const split = failure.indexOf(": ")
  const code = split === -1 ? failure : failure.slice(0, split)
  const reason = split === -1 ? "" : failure.slice(split + 2)
  if (reason === "") return code
  return pathSeparator.test(reason) ? code + " (reason withheld: names a host path)" : failure
}

/**
 * 34959: the hosted-cmux private writer (osc633-p) consulted only ownership, never the run's abort edge, so a
 * run whose client had left could still paint a private URI onto a pane nobody reads. It now consults 34941's
 * edge through `assertWriteAllowed`, then writes to the stream directly: the text carries a private URI and
 * must NOT enter the recorded write log, which is why it is not routed through `writeTTY`.
 * `check` keeps the ownership gate on both sides of the write.
 */
export function gatedPrivateWrite(
  check: () => Promise<void>,
  out: NodeJS.WriteStream,
): (text: string) => Promise<void> {
  return async (text: string) => {
    await check()
    assertWriteAllowed()
    out.write(text)
    await check()
  }
}

async function readHostedCmuxSemanticCwd(input: {
  readonly featureId: string
  readonly write: (text: string) => void
  readonly out: NodeJS.WriteStream
  readonly expectedLaunchRunId: string
  readonly muxAttachmentProof: MuxAttachmentProof | undefined
  readonly hostedCmuxOwnerCheck: (() => Promise<void>) | undefined
  readonly ownedCmuxCli: string | undefined
  readonly ownedCmuxIdentity: CmuxHistoryIdentity | undefined
  readonly hostedAppExecutablePath: string | undefined
  readonly cmuxGrantFailure: string | undefined
  readonly cmuxGrantReceipt: string | undefined
  readonly cmuxSurface: string | undefined
  readonly cmuxConfigAtLaunch: CmuxConfigObservation | undefined
  readonly retainCmuxTranscript: (stdout: string) => string
  readonly onRetained: Parameters<typeof retain>[3] | undefined
  readonly isOwnerLive: () => boolean
}) {
  if (input.featureId !== "extensions.osc633-p") {
    return {
      status: "unavailable" as const,
      reason: "No owned App semantic reader for this feature on macOS",
    }
  }
  const reviewedVersions = new Set(["0.65.2", "0.65.2.2"])
  const cliVersion = parseCmuxCliShortVersion(input.ownedCmuxIdentity?.historyExecutable?.version)
  const launchValid =
    cliVersion !== undefined &&
    reviewedVersions.has(cliVersion) &&
    process.env.TERMINFO_TARGET_VERSION === cliVersion &&
    process.env.TERMINFO_RUN_ID === input.expectedLaunchRunId &&
    input.muxAttachmentProof === undefined &&
    !process.env.TERMINFO_MUX_KIND
  if (!launchValid) {
    return {
      status: "invalid" as const,
      reason: "cmux cwd has no reviewed CLI version bound to this App launch",
    }
  }
  const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
  const executableProof = input.ownedCmuxIdentity?.historyExecutable
  if (
    input.hostedCmuxOwnerCheck === undefined ||
    input.ownedCmuxCli === undefined ||
    executableProof === undefined ||
    input.hostedAppExecutablePath === undefined ||
    input.cmuxGrantFailure !== undefined ||
    input.cmuxGrantReceipt === undefined ||
    input.cmuxSurface === undefined ||
    !captureDirectory ||
    !isAbsolute(captureDirectory) ||
    input.onRetained === undefined
  ) {
    return {
      status: "invalid" as const,
      reason: "cmux cwd needs an owned surface grant, measured CLI and private capture with its artifact observer",
    }
  }
  try {
    const guiRealpath = realpathSync(input.hostedAppExecutablePath)
    const contentsDir = dirname(dirname(guiRealpath))
    const cliRealpath = realpathSync(input.ownedCmuxCli)
    const validBundleCli =
      guiRealpath === join(contentsDir, "MacOS", "cmux") &&
      (cliRealpath === join(contentsDir, "MacOS", "cmux") ||
        cliRealpath === join(contentsDir, "Resources", "bin", "cmux"))
    if (!validBundleCli) {
      throw new Error("cmux CLI is outside the verified App bundle")
    }
    const ownerCheck = input.hostedCmuxOwnerCheck
    const check = async () => {
      if (!input.isOwnerLive()) throw new Error("cmux cwd ownership is no longer live")
      await ownerCheck()
    }
    const readCwd = createOwnedCmuxWorkspaceCwdReader({
      executable: input.ownedCmuxCli,
      surface: input.cmuxSurface,
      declaredWorkspaceId: process.env.CMUX_WORKSPACE_ID,
      configAtLaunch: input.cmuxConfigAtLaunch,
      observeConfig: () => observeCmuxConfig(cmuxConfigPath(homedir())),
      retainTranscript: input.retainCmuxTranscript,
      checkOwner: check,
      noEventCompletionQualified: /^[a-f0-9]{64}$/u.test(executableProof.sha256),
    })
    return await readAppSemanticState({
      appId: "cmux",
      featureId: input.featureId,
      onRetained: input.onRetained,
      runId: input.expectedLaunchRunId,
      executable: executableProof,
      write: input.write,
      privateWrite: gatedPrivateWrite(check, input.out),
      readCwd,
    })
  } catch (error) {
    return { status: "invalid" as const, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Ghostty 1.4.0 on macOS emits `log.warn("resetting dynamic color {s} not implemented", ...)` (`stream_handler.zig:17,1706-1715`,
 * scoped as `.io_handler`) through `main_ghostty.logFn` (`main_ghostty.zig:118-149,175-199`, `main_c.zig:32`, `global.zig:395-402`)
 * into Apple unified logging (`subsystem == "com.mitchellh.ghostty"`, `category == "io_handler"`, `OS_LOG_TYPE_ERROR`, message
 * prefixed with `"io_handler: "`) unredacted via `os_log_with_type(log, type, "%{public}s", message)` (`pkg/macos/os/zig_macos.c:10`)
 * with zero workflow or environment changes. Uses the exact same handled (`110`) and sentinel (`116` for `113`, `113` for
 * `114`/`117`/`119`) controls as Linux Ghostty 1.4.0 (`app-semantic-state.ts:391-416`).
 */
export const GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS: Readonly<
  Record<
    string,
    {
      readonly code: string
      readonly targetLine: string
      readonly sentinel: { readonly code: string; readonly body: string; readonly line: string }
    }
  >
> = {
  "extensions.osc113-reset-pointer-fg": {
    code: "113",
    targetLine: "resetting dynamic color pointer_foreground not implemented",
    sentinel: {
      code: "116",
      body: "116",
      line: "resetting dynamic color tektronix_background not implemented",
    },
  },
  "extensions.osc114-reset-pointer-bg": {
    code: "114",
    targetLine: "resetting dynamic color pointer_background not implemented",
    sentinel: {
      code: "113",
      body: "113",
      line: "resetting dynamic color pointer_foreground not implemented",
    },
  },
  "extensions.osc117-reset-highlight-bg": {
    code: "117",
    targetLine: "resetting dynamic color highlight_background not implemented",
    sentinel: {
      code: "113",
      body: "113",
      line: "resetting dynamic color pointer_foreground not implemented",
    },
  },
  "extensions.osc119-reset-highlight-fg": {
    code: "119",
    targetLine: "resetting dynamic color highlight_foreground not implemented",
    sentinel: {
      code: "113",
      body: "113",
      line: "resetting dynamic color pointer_foreground not implemented",
    },
  },
}

const GHOSTTY_MACOS_HANDLED_DYNAMIC_COLOR = {
  code: "110",
  body: "110",
  line: "resetting dynamic color foreground not implemented",
} as const

export interface GhosttyUnifiedLogEvent {
  readonly processID?: number
  readonly subsystem?: string
  readonly category?: string
  readonly eventMessage?: string
}

function formatMacLogShowStamp(epochMs: number, ceilSecond = false): string {
  const sec = ceilSecond ? Math.ceil(epochMs / 1000) : Math.floor(epochMs / 1000)
  return `${new Date(sec * 1000).toISOString().slice(0, 19).replace("T", " ")}+0000`
}

export type GhosttyUnifiedLogErrorCode = "command-failed" | "not-json" | "not-an-array" | "owner-lost" | "read-failed"

class GhosttyUnifiedLogReadError extends Error {
  readonly code: GhosttyUnifiedLogErrorCode
  constructor(code: GhosttyUnifiedLogErrorCode) {
    super(code)
    this.code = code
  }
}

export function runGhosttyUnifiedLogCommand(
  command: string,
  args: readonly string[],
): readonly GhosttyUnifiedLogEvent[] {
  let raw: string
  try {
    raw = execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 8_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, TZ: "UTC" },
    })
  } catch {
    throw new GhosttyUnifiedLogReadError("command-failed")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new GhosttyUnifiedLogReadError("not-json")
  }
  if (!Array.isArray(parsed)) throw new GhosttyUnifiedLogReadError("not-an-array")
  return parsed.filter(
    (entry): entry is GhosttyUnifiedLogEvent => typeof entry === "object" && entry !== null && !Array.isArray(entry),
  )
}

function defaultReadGhosttyUnifiedLog(pid: number, startMs: number, endMs: number): readonly GhosttyUnifiedLogEvent[] {
  const predicate = `processID == ${pid} AND subsystem == "com.mitchellh.ghostty" AND category == "io_handler"`
  return runGhosttyUnifiedLogCommand("/usr/bin/log", [
    "show",
    "--style",
    "json",
    "--start",
    formatMacLogShowStamp(startMs, false),
    "--end",
    formatMacLogShowStamp(endMs, true),
    "--predicate",
    predicate,
  ])
}

function countGhosttyDynamicColorLines(
  events: readonly GhosttyUnifiedLogEvent[],
  pid: number,
  lines: { readonly handled: string; readonly target: string; readonly sentinel: string },
): { readonly handled: number; readonly target: number; readonly sentinel: number } {
  let handled = 0
  let target = 0
  let sentinel = 0
  for (const event of events) {
    if (event.processID !== pid || event.subsystem !== "com.mitchellh.ghostty" || event.category !== "io_handler") continue
    const msg = event.eventMessage
    if (typeof msg !== "string") continue
    if (msg === `io_handler: ${lines.handled}`) handled += 1
    if (msg === `io_handler: ${lines.target}`) target += 1
    if (msg === `io_handler: ${lines.sentinel}`) sentinel += 1
  }
  return { handled, target, sentinel }
}

/**
 * Read Ghostty 1.4.0's default macOS unified log for OSC 113/114/117/119 (#34529 Piece 129 pt 3).
 * Never retains raw system log entries — only exact fixed-string match counts for this Ghostty PID.
 */
export async function readHostedGhosttyDynamicColorLog(input: {
  readonly featureId: string
  readonly write: (text: string) => void
  readonly appPid: number | undefined
  readonly expectedLaunchRunId: string
  readonly muxAttachmentProof: MuxAttachmentProof | undefined
  readonly isOwnerLive: () => boolean
  readonly targetVersion?: string
  readonly envRunId?: string
  readonly envMuxKind?: string
  readonly readUnifiedLog?: (pid: number, startMs: number, endMs: number) => readonly GhosttyUnifiedLogEvent[]
  readonly now?: () => number
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly waitMs?: number
  readonly pollMs?: number
}): Promise<AppSemanticReading> {
  const row = GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS[input.featureId]
  if (!row) {
    return {
      status: "unavailable",
      reason: "No Ghostty macOS unified-log reader for this feature",
    }
  }
  const targetVersion = input.targetVersion ?? process.env.TERMINFO_TARGET_VERSION
  const envRunId = input.envRunId ?? process.env.TERMINFO_RUN_ID
  const envMuxKind = input.envMuxKind ?? process.env.TERMINFO_MUX_KIND
  const launchValid =
    targetVersion === "1.4.0" &&
    envRunId === input.expectedLaunchRunId &&
    input.muxAttachmentProof === undefined &&
    !envMuxKind
  if (!launchValid) {
    return {
      status: "invalid",
      reader: "report",
      reason: "Ghostty macOS dynamic-color log has no reviewed 1.4.0 version bound to this App launch",
    }
  }
  if (input.appPid === undefined || !Number.isSafeInteger(input.appPid) || input.appPid < 2) {
    return {
      status: "invalid",
      reader: "report",
      reason: "Ghostty macOS dynamic-color log needs a verified owned Ghostty PID",
    }
  }
  const pid = input.appPid
  const readLog = input.readUnifiedLog ?? defaultReadGhosttyUnifiedLog
  const now = input.now ?? Date.now
  const sleepMs = input.sleepMs ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const waitMs = input.waitMs ?? 5_000
  const pollMs = input.pollMs ?? 150
  const lines = {
    handled: GHOSTTY_MACOS_HANDLED_DYNAMIC_COLOR.line,
    target: row.targetLine,
    sentinel: row.sentinel.line,
  }
  const runPhase = async (name: "handled" | "target", feed: string) => {
    if (!input.isOwnerLive()) throw new GhosttyUnifiedLogReadError("owner-lost")
    const windowStart = now() - 2_000
    const before = countGhosttyDynamicColorLines(readLog(pid, windowStart, now() + 1_000), pid, lines)
    input.write(`${feed}\x1b]${row.sentinel.body}\x07`)
    const deadline = now() + waitMs
    let after = before
    while (true) {
      if (!input.isOwnerLive()) throw new GhosttyUnifiedLogReadError("owner-lost")
      after = countGhosttyDynamicColorLines(readLog(pid, windowStart, now() + 1_000), pid, lines)
      if (after.sentinel >= before.sentinel + 1) {
        return {
          complete: true as const,
          name,
          deltas: {
            handled: after.handled - before.handled,
            target: after.target - before.target,
            sentinel: after.sentinel - before.sentinel,
          },
        }
      }
      if (now() >= deadline) {
        return {
          complete: false as const,
          name,
          deltas: {
            handled: after.handled - before.handled,
            target: after.target - before.target,
            sentinel: after.sentinel - before.sentinel,
          },
        }
      }
      await sleepMs(pollMs)
    }
  }
  try {
    const handledPhase = await runPhase("handled", `\x1b]${GHOSTTY_MACOS_HANDLED_DYNAMIC_COLOR.body}\x07`)
    if (!handledPhase.complete) {
      return {
        status: "unavailable",
        reader: "report",
        reason: `Ghostty macOS unified log did not emit sentinel OSC ${row.sentinel.code} during handled phase`,
        detail: { source: "macos-unified-log", subsystem: "com.mitchellh.ghostty", category: "io_handler", handledPhase },
      }
    }
    if (handledPhase.deltas.handled > 0) {
      return {
        status: "invalid",
        reader: "report",
        reason: `Ghostty handled OSC ${GHOSTTY_MACOS_HANDLED_DYNAMIC_COLOR.code} reported a refusal`,
        detail: { source: "macos-unified-log", subsystem: "com.mitchellh.ghostty", category: "io_handler", handledPhase },
      }
    }
    const targetPhase = await runPhase("target", `\x1b]${row.code}\x07`)
    if (!targetPhase.complete) {
      return {
        status: "unavailable",
        reader: "report",
        reason: `Ghostty macOS unified log did not emit sentinel OSC ${row.sentinel.code} during target phase`,
        detail: {
          source: "macos-unified-log",
          subsystem: "com.mitchellh.ghostty",
          category: "io_handler",
          handledPhase,
          targetPhase,
        },
      }
    }
    return {
      status: "measured",
      reader: "report",
      runId: input.expectedLaunchRunId,
      unknown: { code: row.sentinel.code, reports: [row.sentinel.code], kind: "unimplemented-real" },
      handled: { applied: true, reports: [] },
      target: { code: row.code, reports: targetPhase.deltas.target > 0 ? [row.code] : [] },
      detail: {
        source: "macos-unified-log",
        subsystem: "com.mitchellh.ghostty",
        category: "io_handler",
        handledPhase,
        targetPhase,
      },
    }
  } catch (error) {
    const errorCode: GhosttyUnifiedLogErrorCode =
      error instanceof GhosttyUnifiedLogReadError ? error.code : "read-failed"
    return {
      status: "unavailable",
      reader: "report",
      reason: "Ghostty's system log could not be read",
      detail: {
        source: "macos-unified-log",
        subsystem: "com.mitchellh.ghostty",
        category: "io_handler",
        errorCode,
      },
    }
  }
}

async function readHostedGhosttySemanticCwd(input: {
  readonly featureId: string
  readonly write: (text: string) => void
  readonly tabTty: string
  readonly expectedLaunchRunId: string
  readonly muxAttachmentProof: MuxAttachmentProof | undefined
  readonly hostedAppExecutablePath: string | undefined
  readonly onRetained: Parameters<typeof retain>[3] | undefined
  readonly isOwnerLive: () => boolean
}) {
  if (input.featureId !== "extensions.osc7-cwd" && input.featureId !== "extensions.osc633-p") {
    return {
      status: "unavailable" as const,
      reason: "No owned App semantic reader for this feature on macOS",
    }
  }
  const launchValid =
    process.env.TERMINFO_TARGET_VERSION === "1.4.0" &&
    process.env.TERMINFO_RUN_ID === input.expectedLaunchRunId &&
    input.muxAttachmentProof === undefined &&
    !process.env.TERMINFO_MUX_KIND
  if (!launchValid) {
    return {
      status: "invalid" as const,
      reason: "Ghostty cwd has no reviewed version bound to this App launch",
    }
  }
  if (input.hostedAppExecutablePath === undefined || input.onRetained === undefined) {
    return {
      status: "invalid" as const,
      reason: "Ghostty cwd needs the hosted App executable and its artifact observer",
    }
  }
  try {
    const sha256 = createHash("sha256").update(readFileSync(input.hostedAppExecutablePath)).digest("hex")
    return await readAppSemanticState({
      appId: "ghostty",
      featureId: input.featureId,
      onRetained: input.onRetained,
      runId: input.expectedLaunchRunId,
      executable: { path: input.hostedAppExecutablePath, sha256 },
      write: input.write,
      readCwd: ghosttyOwnedCwd({
        tty: input.tabTty,
        write: input.write,
        check() {
          if (!input.isOwnerLive()) throw new Error("Ghostty cwd ownership is no longer live")
        },
      }),
    })
  } catch (error) {
    return { status: "invalid" as const, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** The mark and folder rows a Linux multiplexer's own pane can decide. Every other one goes to the reader for apps. */
export function paneAnswersMark(mux: string, featureId: string): boolean {
  if (mux === "zellij") return ITERM_PROMPT_FEATURES.has(featureId) || featureId === "extensions.osc7-cwd"
  if (mux !== "herdr") return false
  return featureId === "extensions.osc7-cwd" || featureId === "extensions.osc633-p" || herdrReadsMark(featureId)
}

/** The only path that registers a grant: platform validation, optional Linux fixture, then geometry. */
export async function createOwnedTerminal(options: {
  captureRunId: string
  onRetained?: Parameters<typeof retain>[3]
  out: NodeJS.WriteStream
  expectedLaunchRunId: string
  linux?: { receiptPath: string; executable: LiveExecutable }
  terminalApp?: TerminalAppOwnerAssertion
  process?: ProcessOwnerAssertion
  darwinMux?: DarwinMuxInput
  /** Retain this outer collector's identity before the launcher attaches a mux. */
  darwinPreflight?: boolean
  darwinHosted?: { receiptPath: string }
  windowsHosted?: {
    receiptPath: string
    /** The caption of the app's own window. The collector hands it over for each app whose titles it reads. */
    readCaption?: TermProbeSource["readTitle"]
    /** Present only in a run of the classic console's clipboard tests. It answers once the window has proven keys. */
    ownedConsole?: () => OwnedConsole
  }
  /** The collector's already-owned window capture, called before native semantic fixture restoration. */
  appSemanticCapture?: (featureId: string, phase: string) => Promise<unknown>
  /** The collector's one installed Darwin capture owner, bound after this terminal is constructed. */
  readDarwinTitle?: TermProbeSource["readTitle"]
  /** Test seam for the 37257 Terminal.app tab-title read; production builds it from the owner assertion. */
  terminalAppTabTitle?: () => Promise<string>
}): Promise<OwnedTerminal> {
  const {
    captureRunId,
    out,
    expectedLaunchRunId,
    linux,
    terminalApp,
    process: processOwner,
    darwinMux,
    darwinPreflight,
    darwinHosted,
    windowsHosted,
  } = options
  if (!/^[0-9a-f]{32}$/.test(captureRunId)) throw new Error("Invalid capture run ID for owned terminal")
  if (!/^[0-9a-f]{32}$/.test(expectedLaunchRunId)) throw new Error("Invalid launch run ID for owned terminal")
  const armCount = [linux, terminalApp, processOwner, darwinHosted, windowsHosted].filter(Boolean).length
  if (armCount !== 1) throw new Error("Owned terminal requires exactly one platform receipt")
  let binding: OutputBinding
  let hostedApp: HostedDarwinApp | undefined
  /** The receipt's own executable path, kept for the per-read ancestry re-check (8c084f05). */
  let hostedAppExecutablePath: string | undefined
  let hostedWindowsApp: HostedWindowsApp | undefined
  let windowsProductVersion: string | undefined
  let windowsWezTermExecutable: string | undefined
  let hostedAncestor: AncestryRow | undefined
  let processOwnerPid: number | undefined
  let terminalAppPid: number | undefined
  let expectedWindowId: number | undefined
  let processOwnerBasis: string | undefined
  /** The process arm issues a basis that covers its whole instance. */
  let processOwnerBasisScope: "process" | undefined
  let darwinAttachment: DarwinMuxAttachmentProof | undefined
  /** The owned-process arm's own proof, re-run before a later history read (31741). */
  let processOwnerRecheck: (() => void) | undefined
  let preflightIdentity: { pid: number; startedAtEpochSeconds: number; launchRunId: string } | undefined
  let hostedReceiptSha256: string | undefined
  let hostedPid1Comm: string | undefined
  /** The console host whose buffer the Windows cell read sees, or the reason none could be
   * selected. Windows Terminal draws the window and the host owns the buffer, so the name must come
   * from the process table and never from the drawing program. */
  let windowsConsoleHost: ConsoleHostLookup | undefined
  /** The console identity this run bound to, re-checked before every cell read. */
  let windowsConsoleIdentity: string | undefined
  /** One kernel32 binding for the whole arm: the identity, table, geometry and cell reads share it. */
  let windowsKernel: ReturnType<typeof loadKernel32> | undefined
  if (linux) {
    if (process.platform !== "linux") throw new Error("Owned Linux fixture requires Linux")
    binding = linuxOutput(out)
  } else if (terminalApp) {
    if (process.platform !== "darwin") throw new Error("Terminal.app owner requires Darwin")
    const assertion = parseTerminalAppOwner(terminalApp)
    expectedWindowId = assertion.windowId
    requireOwnWorker(assertion, expectedLaunchRunId, "Terminal.app")
    binding = darwinOutput(out, assertion.tabTty)
    // The app's pid, for macOS keys posted to that pid only (33587, @cto 60e39dfc b): the assertion
    // names the window and tab, not the app, so it is read from this collector's own ancestry. A
    // chain that never reaches Terminal leaves the pid absent and says so here; input then refuses
    // by name ("no measured app PID") and nothing else on the run changes. The pid read is printed
    // by the input install's own report.
    try {
      terminalAppPid = requireHostedDarwinAppAncestor("Terminal", readProcessAncestry(process.pid)).pid
    } catch (error) {
      process.stderr.write(`Terminal.app pid not read: ${error instanceof Error ? error.message : String(error)}\n`)
    }
  } else if (processOwner) {
    if (process.platform !== "darwin") throw new Error("Owned process owner requires Darwin")
    const assertion = parseProcessOwnerAssertion(processOwner)
    requireOwnWorker(assertion, expectedLaunchRunId, assertion.provider)
    let basis: ProcessOwnerBasis
    let disposableBasis: string | undefined
    switch (assertion.basis.kind) {
      case "marker": {
        // The marker must carry THIS launch run id, by runScopedMarker's own rule: a marker from another
        // run would let a live process belonging to that run satisfy this one's proof.
        const marker = runScopedMarker({
          appName: assertion.provider,
          runId: expectedLaunchRunId,
          flag: assertion.basis.marker.flag,
          value: assertion.basis.marker.value,
        })
        basis = { kind: "marker", marker }
        disposableBasis = `Disposable prerequisite satisfied by run-scoped process owner pid ${assertion.ownerPid}, marker ${marker.flag} ${marker.value}`
        break
      }
      case "sole-instance":
        // iTerm2 (@cto 11983ea0) and cmux (#35161, @cto 58097869): the admin's preflight found no instance, so there is no argv to read;
        // the pid, executable, TTY and ancestry below are re-verified here. It runs the operator's own
        // profile, so it makes no disposable-prerequisite claim.
        basis = assertion.basis
        break
      case "session":
        // Rex (#41973, @cto e2a3d54f): the session this run opened carries this launch's own run id as its name.
        // Rex Server is shared with the operator, so it makes no disposable-prerequisite claim either.
        if (assertion.basis.name !== rexSessionName(expectedLaunchRunId)) {
          throw new Error(
            `rex owner assertion: session ${JSON.stringify(assertion.basis.name)} is not this launch's ${rexSessionName(expectedLaunchRunId)}`,
          )
        }
        basis = assertion.basis
        break
      default: {
        const unknown: never = assertion.basis
        throw new Error(`Process owner assertion has an unknown ownership basis: ${JSON.stringify(unknown)}`)
      }
    }
    if (darwinMux) darwinAttachment = readDarwinMuxAttachment(darwinMux, assertion, captureRunId)
    // The one process proof, not a second reading of ps/argv/ancestry: the same function the admin
    // calls, with the daemon (this worker) as the process that must descend from the owner.
    const ownedProcess = {
      ownerPid: assertion.ownerPid,
      executablePath: assertion.executablePath,
      basis,
      tty: assertion.tty,
    }
    const ownerDaemonPid = darwinAttachment ? darwinAttachment.attachedClient.pid : process.pid
    // Rex's window is held by Rex.app, not by the pty's owner: it must still run Rex.app's own executable.
    const windowOwnerPid = assertion.provider === "rex" ? assertion.windowOwnerPid : undefined
    const assertRexWindowOwner = () => {
      if (windowOwnerPid === undefined) return
      const live = processExecutable(windowOwnerPid, "rex")
      if (live !== realpathSync(REX_GUI_EXECUTABLE_PATH)) {
        throw new Error(
          `rex owner assertion: window pid ${windowOwnerPid} runs ${String(live)}, not ${REX_GUI_EXECUTABLE_PATH}`,
        )
      }
    }
    assertOwnedProcess(ownedProcess, ownerDaemonPid, assertion.provider)
    assertRexWindowOwner()
    if (assertion.provider === "iterm2") expectedWindowId = assertion.windowId
    // A history read that happens later re-runs this same proof rather than trusting the grant: the
    // pid may be reused and the marker may be gone, and a reading must not outlive the ownership it
    // claims (31741).
    processOwnerRecheck = () => {
      assertOwnedProcess(ownedProcess, ownerDaemonPid, assertion.provider)
      assertRexWindowOwner()
    }
    processOwnerBasis = disposableBasis
    // This arm started the terminal process and owns its whole instance, which is what the 8 colour
    // resets and the pasteboard cell are admitted under today. Unchanged by #34148.
    processOwnerBasisScope = "process"
    // The capture reads the window's process: Rex.app for Rex, the owner itself for every other arm.
    processOwnerPid = windowOwnerPid ?? assertion.ownerPid
    binding = darwinAttachment ? darwinHostedOutput(out) : darwinOutput(out, assertion.tty)
    if (darwinPreflight) {
      const collector = readProcessAncestry(process.pid, process.pid)[0]
      if (!collector || collector.startedAtEpochSeconds === undefined) {
        throw new Error("Darwin outer collector birth could not be measured")
      }
      preflightIdentity = {
        pid: collector.pid,
        startedAtEpochSeconds: collector.startedAtEpochSeconds,
        launchRunId: expectedLaunchRunId,
      }
    }
  } else if (darwinHosted) {
    if (process.platform !== "darwin") throw new Error("Owned Darwin hosted terminal requires Darwin")
    const receipt = readDisposableReceipt(darwinHosted.receiptPath)
    if (receipt.kind !== "github-hosted-runner") {
      throw new Error(
        `Owned Darwin hosted terminal requires a github-hosted-runner receipt, not ${JSON.stringify(receipt.kind)}`,
      )
    }
    const executablePath = receipt.appLaunch?.executablePath
    if (!executablePath) {
      throw new Error("Hosted Darwin github-hosted-runner receipt names no appLaunch executable")
    }
    hostedApp = hostedDarwinAppFromExecutablePath(executablePath)
    // The editors' launcher gives each launch an id of its own, with the launch marker beside it.
    const editorLaunch =
      (hostedApp.id === "cursor" || hostedApp.id === "com.microsoft.VSCode") &&
      process.env.TERMINFO_TERM_FEATURES_LAUNCH === expectedLaunchRunId
    if (receipt.runId !== expectedLaunchRunId && !editorLaunch) {
      throw new Error(`Hosted Darwin receipt run id ${receipt.runId} differs from this launch ${expectedLaunchRunId}`)
    }
    hostedAppExecutablePath = executablePath
    binding = darwinHostedOutput(out)
    const ancestry = readProcessAncestry(process.pid, undefined, true)
    // Prints before the app check, so a refusal by requireHostedDarwinAppAncestor still leaves the
    // measured chain in the artifact; the binding itself runs earlier, on darwinHostedOutput.
    process.stderr.write(`Hosted Darwin measured process ancestry: ${formatHostedDarwinAncestry(ancestry)}\n`)
    hostedAncestor = requireHostedDarwinAppAncestor(hostedApp.comm, ancestry, executablePath)
    hostedReceiptSha256 = receipt.sha256
    hostedPid1Comm = execFileSync("/bin/ps", ["-p", "1", "-o", "comm="], {
      encoding: "utf8",
      timeout: 1000,
      maxBuffer: 256,
    }).trim()
    process.stderr.write(`Hosted Darwin measured ps -p 1 -o comm=: ${JSON.stringify(hostedPid1Comm)}\n`)
  } else {
    if (!windowsHosted) throw new Error("Owned terminal requires exactly one platform receipt")
    if (process.platform !== "win32") throw new Error("Owned Windows hosted terminal requires Windows")
    const receipt = readDisposableReceipt(windowsHosted.receiptPath)
    if (receipt.kind !== "github-hosted-runner") {
      throw new Error(
        `Owned Windows hosted terminal requires a github-hosted-runner receipt, not ${JSON.stringify(receipt.kind)}`,
      )
    }
    const appLaunch = receipt.appLaunch
    // The win32 member of the appLaunch union is the discriminator, so a receipt from another
    // platform cannot pass as this one's.
    if (appLaunch?.platform !== "win32") {
      throw new Error("Hosted Windows github-hosted-runner receipt names no win32 appLaunch")
    }
    hostedWindowsApp = hostedWindowsAppFromExecutablePath(appLaunch.executablePath)
    windowsProductVersion = appLaunch.productVersion
    if (hostedWindowsApp.id === "wezterm") {
      windowsWezTermExecutable = win32.join(win32.dirname(appLaunch.executablePath), "wezterm.exe")
    }
    // The receipt's own launch id must be THIS launch, the same claim the Terminal.app arm makes.
    if (receipt.runId !== expectedLaunchRunId) {
      throw new Error(`Hosted Windows receipt run id ${receipt.runId} differs from this launch ${expectedLaunchRunId}`)
    }
    // The walk runs and PRINTS before the CONOUT$ precondition is checked: a refusal at the binding
    // must not leave the toolhelp32 layout - the one read here never yet seen from real bytes - unread
    // in the artifact. The Darwin arm prints its ps evidence to stderr the same way.
    windowsKernel = loadKernel32()
    // The TABLE, not the ancestry walk: the console host is the terminal's other child, a sibling
    // of the shell, so a chain from this process can never contain it.
    const windowsTable = readWindowsProcessTable(process, windowsKernel)
    const windowsAncestry = windowsProcessAncestry(windowsTable, process.pid)
    process.stderr.write(
      `Hosted Windows measured process ancestry: ${windowsAncestry
        .map((row) => `${String(row.pid)}:${row.comm}`)
        .join(" <- ")}\n`,
    )
    hostedAncestor = requireHostedWindowsAppAncestor(hostedWindowsApp.comm, windowsAncestry)
    // Classic conhost.exe is itself the console host (it does not spawn a second child host); every
    // other hosted Windows terminal keeps the sibling table lookup (#39390, @cto 8abe5a30).
    windowsConsoleHost =
      hostedWindowsApp.id === "conhost"
        ? { status: "named", host: { image: "conhost.exe", pid: hostedAncestor.pid, ppid: hostedAncestor.ppid } }
        : consoleHostFromTable(hostedAncestor.pid, windowsTable)
    process.stderr.write(
      `Hosted Windows console buffer owner: ${
        windowsConsoleHost.status === "named"
          ? `${windowsConsoleHost.host.image} (pid ${String(windowsConsoleHost.host.pid)}, parent ${String(windowsConsoleHost.host.ppid)})`
          : `refused: ${windowsConsoleHost.reason}`
      }\n`,
    )
    windowsConsoleIdentity = readWindowsConsoleIdentity(windowsKernel)
    binding = windowsHostedOutput(out, windowsConsoleIdentity)
    hostedReceiptSha256 = receipt.sha256
  }
  let clipboard: OwnedTerminal["clipboard"]
  const kittyOwner =
    binding.platform === "darwin" && processOwner?.provider === "kitty"
      ? parseProcessOwnerAssertion(processOwner)
      : undefined
  // The two macOS terminals that answer no cell geometry: their read is the app's own text
  // snapshot, selected by the owned tab's TTY. Every other Darwin app keeps the capture path.
  const darwinTextApp: TerminalTextApp | "kitty" | undefined =
    binding.platform === "darwin"
      ? kittyOwner
        ? "kitty"
        : terminalApp
          ? "terminal-app"
          : hostedApp?.id === "terminal-app" || hostedApp?.id === "iterm2"
            ? hostedApp.id
            : undefined
      : undefined
  const darwinTextTty = binding.platform === "darwin" ? binding.tabTty : undefined
  // One executable digest per console host per run: the identity is resolved on every read because
  // a pid can be reused, but a 598-capture run has no reason to hash the same file 598 times.
  const windowsExecutableDigests = new Map<string, string>()
  try {
    if (linux) {
      clipboard = await createLinuxClipboardAdapter(
        linux.receiptPath,
        expectedLaunchRunId,
        linux.executable,
        captureRunId,
        async () => {
          const geometry = await readBoundGeometry(binding, windowsKernel)
          return geometry.status === "measured" ? geometry.rows : undefined
        },
      )
    } else if (darwinHosted && hostedApp) {
      // #30724 (@cto 41cd2559 condition 1 and 2): the hosted arm is the same implementation as the
      // owned-host sentinel path, told apart only by the disposable fact this branch already proved
      // - the receipt above is a github-hosted-runner or this run never got here. A fresh runner's
      // pasteboard starts empty, so without the sentinel a negative grade has nothing to compare
      // against. Restore of earlier contents stays off: a single-use machine has none to restore.
      clipboard = await createDarwinClipboardAdapter({
        appComm: hostedApp.comm,
        appId: hostedApp.id,
        disposableHost: { receiptKind: "github-hosted-runner" },
        // #37240: the hosted job's default launch at the version macos-measurement.yml exported, so a cited default
        // grades the read and an uncited version names the citation it is missing.
        ...((isClipboardApp(hostedApp.id) || hostedApp.id === "warp") && {
          readDefaultChoice: clipboardReadDefault(hostedApp.id, "default", process.env.TERMINFO_TARGET_VERSION),
        }),
        assertOwned: () =>
          process.platform === "darwin"
            ? Promise.resolve()
            : Promise.reject(new Error("Darwin pasteboard read left Darwin")),
      })
    } else if (hostedWindowsApp?.id === "conhost" && windowsHosted?.ownedConsole) {
      clipboard = windowsClipboard(windowsHosted.ownedConsole)
    }
    if (!clipboard && binding.platform === "darwin" && terminalApp) {
      // @cto 1c7e19df and @dev/3's REVISE: condition 4 is about the machine's SHARED pasteboard, so
      // the platform alone is not ownership. The first pbcopy in the adapter below must be preceded
      // by the admin's own window assert, run here with this worker's pid: the window and tab the
      // launch recorded must still be the run's, or nothing touches the shared pasteboard at all.
      const ownedShell = parseTerminalAppOwner(terminalApp)
      // 31741's follow-on: the owned Terminal.app window is the app this run owns, so its pasteboard
      // is a fixture for the subject the run measures. Without this the artifact records no
      // clipboard fixture at all and the OSC 52 rows cannot say anything but "no fixture".
      clipboard = await createDarwinClipboardAdapter({
        appComm: TERMINAL_APP_HOSTED.comm,
        appId: TERMINAL_APP_HOSTED.id,
        ownedHost: true,
        // Synchronous checks; the executor turns a throw into the rejection the adapter awaits.
        assertOwned: () =>
          new Promise<void>((resolve) => {
            if (process.platform !== "darwin") throw new Error("Darwin pasteboard read left Darwin")
            assertOwnedTerminalWindow(
              { provider: "terminal-app", windowId: ownedShell.windowId, tty: ownedShell.tabTty },
              process.pid,
            )
            resolve()
          }),
      })
    }
    const muxAttachmentProof = binding.platform === "darwin" ? darwinAttachment : clipboard?.muxAttachmentProof
    // The Terminal.app arm reads its tab through the reader installed below, so a window observation never stands
    // in for that separate tab boundary. A mux keeps its own pane reader rather than an outer title.
    const darwinWindowTitle = binding.platform === "darwin" && !terminalApp && !muxAttachmentProof
    const darwinTitleRefusal =
      darwinWindowTitle && hostedApp?.titleRead === "none"
        ? (hostedApp.titleUnavailable ?? "Hosted Darwin title read does not use System Events")
        : undefined
    const windowsCaption = binding.platform === "windows" ? windowsHosted?.readCaption : undefined
    const windowTitleReader = darwinWindowTitle
      ? options.readDarwinTitle
      : terminalApp
        ? undefined
        : clipboard && "readTitle" in clipboard
          ? clipboard.readTitle?.bind(clipboard)
          : undefined
    // The mux's own stored OSC 9;4 progress (#44175 B6); only the tmux adapter installs one.
    const readMuxProgress =
      clipboard && "readMuxProgress" in clipboard ? clipboard.readMuxProgress?.bind(clipboard) : undefined
    const readMuxClient =
      clipboard && "readMuxClient" in clipboard ? clipboard.readMuxClient?.bind(clipboard) : undefined
    // A mux's own reader wins; foreign terminal variables never select an App reader.
    //
    // The app id is resolved in ONE place (@cto 8c084f05): the hosted Darwin arm's receipt already proved it from
    // the launched executable and the measured ancestry, so a launcher-typed variable must not be a second source
    // for a fact the receipt carries; the Linux arm has no such receipt and keeps the launcher's value unchanged.
    const launcherAppId = process.env.TERMINFO_TARGET_ID
    const ownedAppId = resolveOwnedAppId({
      platform: binding.platform,
      hostedAppId: hostedApp?.id,
      launcherAppId,
    })
    // 37257 (@cto 9aad8b5e): Terminal.app's protocol title is its owned tab's AppleScript dictionary `custom title`.
    // The window title carries decorations and is checked only so a composite-only tab is refused by name. No fence
    // is written: a title reader must not change the title it reads. Built on first use because the owner object
    // carrying the live-capture check is created below this point.
    const terminalAppAssertion = terminalApp === undefined ? undefined : parseTerminalAppOwner(terminalApp)
    let terminalAppTitle: (() => Promise<string>) | undefined
    const terminalAppTitleTty =
      terminalAppAssertion?.tabTty ??
      (binding.platform === "darwin" && ownedAppId === "terminal-app" ? binding.tabTty : undefined)
    const readTerminalAppTabTitleOfOwner = async (): Promise<string> => {
      terminalAppTitle ??=
        options.terminalAppTabTitle ??
        createTerminalAppTabTitleReader({
          tty: terminalAppTitleTty as string,
          ...(terminalAppAssertion?.windowId !== undefined ? { windowId: terminalAppAssertion.windowId } : {}),
          check: () => {
            if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned title read has no live bound capture")
          },
        })
      return terminalAppTitle()
    }
    const terminalAppTitleReader =
      binding.platform === "darwin" && terminalAppAssertion !== undefined && !muxAttachmentProof
        ? readTerminalAppTabTitleOfOwner
        : undefined
    const hostedTerminalAppTitleReader =
      binding.platform === "darwin" &&
      ownedAppId === "terminal-app" &&
      terminalAppTitleTty !== undefined &&
      !muxAttachmentProof
        ? readTerminalAppTabTitleOfOwner
        : undefined
    const withIconNameFixture = clipboard?.withIconNameFixture?.bind(clipboard)
    const assertIconOwner = clipboard?.assertOwned.bind(clipboard)
    const nativeEditorId =
      binding.platform === "darwin" &&
      !muxAttachmentProof &&
      (ownedAppId === "cursor" || ownedAppId === "com.microsoft.VSCode")
        ? ownedAppId
        : undefined
    const assertNativeEditorProcess = (pid: number, collectorAncestor = false) => {
      if (!hostedApp || !hostedAncestor) throw new Error("Native editor read has no measured hosted App ancestor")
      const actual = requireHostedDarwinAppAncestor(
        hostedApp.comm,
        readProcessAncestry(pid),
        hostedAppExecutablePath,
      ).pid
      if (actual !== hostedAncestor.pid) {
        throw new Error(`Native editor ancestor is now pid ${actual}, not pid ${hostedAncestor.pid} measured at launch`)
      }
      if (collectorAncestor && !readProcessAncestry(process.pid).some((ancestor) => ancestor.pid === pid)) {
        throw new Error(`Native terminal pid ${pid} is not an ancestor of this collector`)
      }
    }
    const readTitle =
      nativeEditorId === undefined
        ? (windowsCaption ?? windowTitleReader ?? terminalAppTitleReader)
        : createNativeEditorTitleReader({ runId: expectedLaunchRunId, assertProcess: assertNativeEditorProcess })
    // The Darwin clipboard adapter's assertOwned resolves without proving anything, so it stays bound to the
    // launcher variable exactly as before: it is a Linux-arm ownership proof and never a Darwin one (8c084f05).
    const appClipboard =
      !muxAttachmentProof && (launcherAppId === "kitty" || launcherAppId === "wezterm") ? clipboard : undefined
    // Presence only, never the values (A0, folded into this change by 8c084f05's addendum): the receipt records
    // whether the pane published the two things an owned read needs, which decides whether a reader can exist.
    const wezTermPaneEnvironment = {
      socket: (process.env.WEZTERM_UNIX_SOCKET ?? "").trim() !== "",
      paneId: (process.env.WEZTERM_PANE ?? "").trim() !== "",
    }
    // Why an owned WezTerm read cannot exist on this arm, in the history row's own words. This is a PROBE TODO
    // reason, never a declaration: the app may well expose a read; this arm has no way to reach it.
    const wezTermOwnedReadProbeTodo =
      binding.platform === "darwin" && darwinHosted !== undefined && ownedAppId === "wezterm"
        ? hostedWezTermPrerequisites({
            socketPresent: wezTermPaneEnvironment.socket,
            paneIdPresent: wezTermPaneEnvironment.paneId,
            measuredTty: binding.platform === "darwin" ? binding.tabTty : undefined,
          })
        : undefined
    const scrollbackProbeTodo = wezTermOwnedReadProbeTodo ?? hostedApp?.scrollbackProbeTodo
    const kittySocket = process.env.KITTY_LISTEN_ON
    const kittyWindow = process.env.KITTY_WINDOW_ID
    const resetScrollback = clipboard?.resetScrollback?.bind(clipboard)
    // Terminal.app keeps its history on the owned tab: the same JXA read as its screen text (31741).
    let historyControl: TerminalHistoryControl | undefined
    let terminalAppHistory: (() => Promise<TerminalScrollbackReading>) | undefined
    let lastHistoryReply: OsascriptReply | undefined
    let retainHistoryFailure: ((reply: OsascriptReply) => void) | undefined
    const readTerminalAppHistoryReading =
      darwinTextApp === "terminal-app" && darwinTextTty !== undefined
        ? async () => {
            lastHistoryReply = undefined
            if (!terminalAppHistory) {
              const geometry = await readBoundGeometry(binding, windowsKernel)
              if (geometry.status !== "measured") {
                throw new ScrollbackReadingUnavailable(
                  `Terminal.app history needs a measured grid: ${geometry.diagnostic}`,
                )
              }
              const directory = process.env.TERMINFO_CAPTURE_DIRECTORY
              const onRetained = options.onRetained
              if (directory && onRetained) {
                retainHistoryFailure = (reply) =>
                  retainTextReply(
                    captureRunId,
                    darwinTextTty,
                    geometry,
                    { label: "Terminal.app history snapshot", directory, onRetained },
                    Buffer.from(reply.stdout),
                  )
              }
              terminalAppHistory = terminalAppHistoryReader({
                read: () =>
                  readTerminalAppHistory({
                    tty: darwinTextTty,
                    cols: geometry.cols,
                    rows: geometry.rows,
                    onReply: (reply: OsascriptReply) => {
                      lastHistoryReply = reply
                    },
                  }),
                write: (text) => {
                  out.write(text)
                },
                rows: geometry.rows,
                nonce: captureRunId,
                onControl: (control) => {
                  historyControl = control
                },
              })
            }
            try {
              return await terminalAppHistory()
            } catch (error) {
              if (lastHistoryReply !== undefined) retainHistoryFailure?.(lastHistoryReply)
              throw error
            } finally {
              lastHistoryReply = undefined
            }
          }
        : undefined
    // An owned WezTerm pane answers history on the owned-process arm too: that arm has no pasteboard
    // adapter, so its live proof is the same assertOwnedProcess the grant ran, re-run at each read.
    // Read at CALL time, never bound here: the adapter's assertOwned is a live field, and a copy taken at
    // construction would answer a check the run has since replaced.
    const processOwnerCheck = processOwnerRecheck
    // The hosted Darwin arm's ownership proof: all three, re-checked before EVERY read, because a reading of a
    // second WezTerm or a recycled pane is not this run's history (@cto 8c084f05).
    const hostedWezTermOwnerCheck =
      binding.platform === "darwin" &&
      darwinHosted !== undefined &&
      ownedAppId === "wezterm" &&
      wezTermOwnedReadProbeTodo === undefined
        ? (): Promise<void> => {
            if (hostedApp === undefined) {
              return Promise.reject(new Error("Hosted WezTerm read has no receipt app"))
            }
            // The three proofs, in order: the same ancestor pid, that pid's own socket, and a measured tty —
            // every one re-read here, before each read (@cto 8c084f05). The check is the first await of the
            // reader, so a refusal means no read was attempted.
            const proof = hostedWezTermOwnerProof({
              readAncestorPid: () =>
                requireHostedDarwinAppAncestor(
                  hostedApp.comm,
                  readProcessAncestry(process.pid, undefined, true),
                  hostedAppExecutablePath,
                ).pid,
              measuredPid: hostedAncestor?.pid,
              socket: process.env.WEZTERM_UNIX_SOCKET,
              heldSockets: (socketPath, pid) => socketHeldByPid({ socketPath, pid }),
              measuredTty: binding.platform === "darwin" ? binding.tabTty : undefined,
            })
            return proof.status === "refused" ? Promise.reject(new Error(proof.reason)) : Promise.resolve()
          }
        : undefined
    // The Darwin pasteboard adapter is not a WezTerm proof, even when the launcher hint names WezTerm.
    // Process-owned arms retain their independent live process-owner check.
    const linuxWezTermTty =
      binding.platform === "linux" && ownedAppId === "wezterm" && appClipboard !== undefined
        ? readLinuxWezTermControllingTty(binding.controllingTtyNr)
        : undefined
    const assertLinuxWezTermTty =
      binding.platform === "linux" && linuxWezTermTty !== undefined
        ? () => {
            const current = readLinuxWezTermControllingTty(binding.controllingTtyNr)
            if (current.ttyPath !== linuxWezTermTty.ttyPath) {
              throw new Error(
                `Owned Linux WezTerm controlling TTY changed from ${JSON.stringify(linuxWezTermTty.ttyPath)} to ${JSON.stringify(current.ttyPath)}`,
              )
            }
            if (!sameDevice(current.inputDevice, linuxWezTermTty.inputDevice)) {
              throw new Error(
                `Owned Linux WezTerm fd 0 device changed from ${JSON.stringify(linuxWezTermTty.inputDevice)} to ${JSON.stringify(current.inputDevice)}`,
              )
            }
          }
        : undefined
    const wezTermOwnerCheck =
      hostedWezTermOwnerCheck ??
      (binding.platform !== "darwin" && appClipboard !== undefined
        ? async () => {
            await appClipboard.assertOwned()
            assertLinuxWezTermTty?.()
          }
        : processOwnerCheck === undefined
          ? undefined
          : () => Promise.resolve(processOwnerCheck()))
    const ownedWezTermCli = ownedWezTermHistoryExecutable({
      platform: binding.platform,
      ownsWezTermPane: ownedAppId === "wezterm" && wezTermOwnerCheck !== undefined,
      ...(linux === undefined ? {} : { linuxExecutablePath: linux.executable.path }),
      environment: process.env,
    })
    // The CLI proof answers "which WezTerm produced this count" (31741): it hashes the bundle's own CLI and
    // reads the version that CLI reports. It runs on EVERY platform, not only macOS: the reader refuses to
    // borrow another binary's proof, so a Linux arm that skipped the proof would record an identity check with
    // no executable at all (@cto REVISE at f1b0a7ffe).
    const ownedWezTermIdentity = wezTermHistoryIdentity(ownedWezTermCli)
    const measuredWezTermTty = binding.platform === "darwin" ? binding.tabTty : linuxWezTermTty?.ttyPath
    const ownedWezTermHistory =
      wezTermOwnerCheck !== undefined && ownedWezTermCli !== undefined
        ? async (): Promise<TerminalScrollbackReading> => {
            await wezTermOwnerCheck()
            const geometry = await readBoundGeometry(binding, windowsKernel)
            if (geometry.status !== "measured") {
              throw new Error(`Owned WezTerm history needs a measured grid: ${geometry.diagnostic}`)
            }
            const pane = process.env.WEZTERM_PANE
            const socket = process.env.WEZTERM_UNIX_SOCKET
            const read =
              binding.platform === "darwin" || binding.platform === "linux"
                ? readOwnedWezTermHistory({
                    executable: ownedWezTermCli,
                    pane,
                    socket,
                    ...(measuredWezTermTty === undefined ? {} : { tty: measuredWezTermTty }),
                    rows: geometry.rows,
                  })
                : (() => {
                    const rows = readWindowsWezTermRows({
                      executable: ownedWezTermCli,
                      pane,
                      socket,
                      cols: geometry.cols,
                      rows: geometry.rows,
                      startLine: -2147483648,
                    })
                    if (rows.status === "refused") return rows
                    // Windows has no pane list and no tty to compare, so the record names the pane and the
                    // socket's presence and leaves the two tty fields absent rather than guessing one.
                    const identity = ownedHistoryReceipt({
                      surface: "wezterm",
                      pane,
                      socketPresent: socket !== undefined && socket.trim() !== "",
                      executable: ownedWezTermCli,
                    })
                    if (identity.status === "refused") return { status: "refused" as const, reason: identity.reason }
                    return {
                      status: "read" as const,
                      totalLines: rows.rows.length,
                      screenLines: geometry.rows,
                      receipt: identity.receipt,
                    }
                  })()
            await wezTermOwnerCheck()
            if (read.status === "refused") throw new Error(read.reason)
            return { totalLines: read.totalLines, screenLines: read.screenLines, receipt: read.receipt }
          }
        : undefined
    // A cmux surface answers history through its own CLI, and the collector runs INSIDE that surface: the
    // hosted launch writes the initial-command key and opens the app, which is the only caller cmuxOnly
    // admits (@cto plan GO af8608c3, corrected in f6cc9bb8). Ownership is the receipt's app plus the nonce
    // line the run writes into the surface it is running in: a read of any other surface cannot carry it.
    const hostedCmuxOwnerCheck =
      binding.platform === "darwin" && darwinHosted !== undefined && ownedAppId === "cmux"
        ? (): Promise<void> => {
            if (hostedApp === undefined) return Promise.reject(new Error("Hosted cmux read has no receipt app"))
            const ancestorPid = requireHostedDarwinAppAncestor(
              hostedApp.comm,
              readProcessAncestry(process.pid),
              hostedAppExecutablePath,
            ).pid
            return hostedAncestor?.pid !== undefined && ancestorPid !== hostedAncestor.pid
              ? Promise.reject(
                  new Error(
                    "Hosted cmux ancestor is now pid " +
                      ancestorPid +
                      ", not pid " +
                      hostedAncestor.pid +
                      " measured at launch",
                  ),
                )
              : Promise.resolve()
          }
        : undefined
    const ownedCmuxCli = ownedCmuxHistoryExecutable({
      platform: binding.platform,
      ownsCmuxSurface: hostedCmuxOwnerCheck !== undefined,
      ...(hostedAppExecutablePath === undefined ? {} : { declaredExecutable: hostedAppExecutablePath }),
    })
    const ownedCmuxIdentity = ownedCmuxCli === undefined ? undefined : cmuxHistoryIdentity(ownedCmuxCli)
    const cmuxConfigAtLaunch = ownedCmuxCli === undefined ? undefined : observeCmuxConfig(cmuxConfigPath(homedir()))
    // Ownership is proved ONCE here, before the probe writes anything: the nonce line goes into the surface
    // this process is running in and a read that carries it exactly once is this run's own history. Every
    // later read names that surface and writes nothing, so the instrument never moves what it measures
    // (@cto REVISE F1 at 9ae6fad2459). A proof that never reads back leaves every read refusing by name.
    let cmuxSurface: string | undefined
    let cmuxGrantReceipt: string | undefined
    let cmuxGrantFailure: string | undefined
    let cmuxLastRead: CmuxLastRead | undefined
    const retainCmuxTranscript = (stdout: string): string => {
      const directory = process.env.TERMINFO_CAPTURE_DIRECTORY
      if (!directory || !isAbsolute(directory) || options.onRetained === undefined) {
        throw new Error("Owned cmux native evidence needs a private capture directory and its artifact observer")
      }
      return retain(directory, Buffer.from(stdout), "bin", options.onRetained)
    }
    if (hostedCmuxOwnerCheck !== undefined && ownedCmuxCli !== undefined) {
      const published = (process.env.CMUX_SURFACE_ID ?? "").trim()
      if (published === "") {
        // Without a published id every later read would have to let the CLI pick "whatever surface is
        // current", which is the unnamed read this arm must never make: a second surface in the same
        // instance could then answer for ours (@dev/1 peer read 2026-11-13). Refuse at grant instead.
        cmuxGrantFailure =
          "cmux-surface-not-owned: the app published no CMUX_SURFACE_ID, so no read can name the surface this run acquired"
      } else {
        cmuxSurface = published
        out.write("\nCMUX-" + captureRunId + "-BEGIN\n")
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const proof = readOwnedCmuxHistory({
            executable: ownedCmuxCli,
            surface: published,
            retainTranscript: retainCmuxTranscript,
            ownership: { kind: "nonce", nonce: captureRunId },
            configAtLaunch: cmuxConfigAtLaunch,
            observeConfig: () => observeCmuxConfig(cmuxConfigPath(homedir())),
          })
          if (proof.status === "read" || proof.status === "owned-unreadable") {
            // Ownership was proved independently of whether the paired responses yielded a usable count.
            // Keep that grant even when the plain read failed or the two responses disagreed.
            cmuxGrantReceipt = proof.receipt
            cmuxLastRead = cmuxReadRecord("grant", proof.receipt, proof.facts)
            break
          }
          if (proof.refusal !== "cmux-surface-not-owned") {
            cmuxGrantFailure = `${proof.refusal}: ${proof.reason}`
            break
          }
          // The sentinel may not have rendered yet; a bounded wait is the only thing the grant proof retries.
          await new Promise((resolve) => {
            setTimeout(resolve, 250)
          })
        }
        if (cmuxGrantReceipt === undefined && cmuxGrantFailure === undefined) {
          cmuxGrantFailure = "cmux-surface-not-owned: this run's nonce line never read back from its own surface"
        }
      }
    }
    const ownedCmuxHistory =
      hostedCmuxOwnerCheck !== undefined && ownedCmuxCli !== undefined
        ? async (): Promise<TerminalScrollbackReading> => {
            await hostedCmuxOwnerCheck()
            if (cmuxGrantFailure !== undefined) throw new ScrollbackReadingUnavailable(cmuxGrantFailure)
            const read = readOwnedCmuxHistory({
              executable: ownedCmuxCli,
              ...(cmuxSurface === undefined ? {} : { surface: cmuxSurface }),
              retainTranscript: retainCmuxTranscript,
              ownership: { kind: "surface" },
              configAtLaunch: cmuxConfigAtLaunch,
              observeConfig: () => observeCmuxConfig(cmuxConfigPath(homedir())),
            })
            await hostedCmuxOwnerCheck()
            if (read.status !== "read") throw new ScrollbackReadingUnavailable(read.refusal + ": " + read.reason)
            cmuxLastRead = cmuxReadRecord("read", read.receipt, read.facts)
            return read.reading
          }
        : undefined
    const readScrollback =
      clipboard?.getScrollback?.bind(clipboard) ??
      (linux && appClipboard && ownedAppId !== "wezterm"
        ? async () => {
            await appClipboard.assertOwned()
            if (kittySocket === undefined || kittyWindow === undefined) {
              throw new Error("Owned Kitty history requires KITTY_LISTEN_ON and KITTY_WINDOW_ID from its child")
            }
            const kitten = join(dirname(linux.executable.path), "kitten")
            const read = readLinuxKittyScrollback({ kitten, socket: kittySocket, window: kittyWindow })
            await appClipboard.assertOwned()
            if (read.status === "refused") throw new Error(read.reason)
            const identity = ownedHistoryReceipt({
              surface: "kitty",
              pane: kittyWindow,
              socketPresent: kittySocket.trim() !== "",
              executable: kitten,
            })
            if (identity.status === "refused") throw new Error(identity.reason)
            return { totalLines: read.totalLines, screenLines: read.screenLines, receipt: identity.receipt }
          }
        : undefined) ??
      ownedWezTermHistory ??
      ownedCmuxHistory ??
      readTerminalAppHistoryReading
    const geometryAtGrant = await readBoundGeometry(binding, windowsKernel)
    const source = geometrySource(binding)
    const summary = JSON.stringify({
      platform: binding.platform,
      outputBinding: binding,
      geometryAtGrant,
      ...(muxAttachmentProof && { muxAttachment: muxAttachmentProof }),
      ...(ownedWezTermCli !== undefined && {
        // The count's own provenance, including the reason when the version could not be read.
        wezTermHistory:
          ownedWezTermIdentity?.historyExecutable === undefined
            ? {
                executable: ownedWezTermCli,
                // Never an `unmeasured` with no reason: an absent proof is a bug in this file, said out loud.
                unmeasured:
                  ownedWezTermIdentity?.historyExecutableUnmeasured ??
                  `WezTerm CLI ${JSON.stringify(ownedWezTermCli)} proof was never attempted`,
              }
            : { executable: ownedWezTermCli, proof: ownedWezTermIdentity.historyExecutable },
      }),
      ...(preflightIdentity && { preflightIdentity }),
      ...(terminalApp && {
        ownerAssertion: parseTerminalAppOwner(terminalApp),
        ownerAssertionSource: "authenticated-admin-request",
      }),
      ...(processOwner && {
        processOwnerAssertion: parseProcessOwnerAssertion(processOwner),
        ownerAssertionSource: "authenticated-admin-request",
      }),
      ...(hostedWindowsApp && {
        windowsHosted: {
          appId: hostedWindowsApp.id,
          ancestor: hostedAncestor,
          // Which program's buffer a cell read returns, so the evidence can name it.
          consoleHost: windowsConsoleHost?.status === "named" ? windowsConsoleHost.host : null,
          consoleHostRefusal: windowsConsoleHost?.status === "refused" ? windowsConsoleHost.reason : null,
          // The files the two processes really run, so a result can rest on this console host (#45872).
          ...(hostedWindowsApp.id === "windows-terminal" && {
            passThrough: readConsolePassThrough(hostedAncestor?.pid, windowsConsoleHost, {
              kernel: windowsKernel,
              cache: windowsExecutableDigests,
            }),
          }),
          receiptKind: "github-hosted-runner",
          receiptSha256: hostedReceiptSha256,
        },
      }),
      ...(hostedApp && {
        darwinHosted: {
          appId: hostedApp.id,
          ancestor: hostedAncestor,
          receiptKind: "github-hosted-runner",
          receiptSha256: hostedReceiptSha256,
          pid1Comm: hostedPid1Comm,
        },
      }),
      // Presence booleans only: a reader that needs a socket records whether the pane published one, so a
      // missing route is a named fact in the artifact rather than an inference from an empty result (A0).
      ...(ownedAppId === "wezterm" && { wezTermPaneEnvironment }),
    })
    const hostedAppId = hostedApp?.id ?? hostedWindowsApp?.id
    const appPid = hostedAncestor?.pid ?? processOwnerPid ?? terminalAppPid
    const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
    if (hostedApp === TERMINAL_APP_HOSTED && captureDirectory) {
      expectedWindowId = readTerminalLaunchWindowId(dirname(captureDirectory))
    }
    // WT uses UIA; WezTerm's candidate uses the owned pane CLI. Both must pass the shared writer's
    // mapping and host-ownership witnesses. Alacritty retains its explicitly unqualified host read.
    const windowsTerminalPid = hostedWindowsApp?.id === "windows-terminal" ? hostedAncestor?.pid : undefined
    const wezTermExecutable = windowsWezTermExecutable
    const readOwnedWindowsRows =
      windowsTerminalPid !== undefined
        ? (geometry: { rows: number; cols: number }) =>
            readWindowsTerminalRows({ pid: windowsTerminalPid, rows: geometry.rows })
        : wezTermExecutable !== undefined
          ? (geometry: { rows: number; cols: number }) =>
              readWindowsWezTermRows({
                executable: wezTermExecutable,
                pane: process.env.WEZTERM_PANE,
                socket: process.env.WEZTERM_UNIX_SOCKET,
                ...geometry,
                startLine: 0,
              })
          : undefined
    const readCurrentOutputBinding = () => {
      const current = linux
        ? linuxOutput(out)
        : terminalApp
          ? darwinOutput(out, parseTerminalAppOwner(terminalApp).tabTty)
          : processOwner && !darwinAttachment
            ? darwinOutput(out, parseProcessOwnerAssertion(processOwner).tty)
            : darwinHostedOutput(out)
      if (
        current.platform !== binding.platform ||
        current.selectedFd !== binding.selectedFd ||
        !sameDevice(current.outputDevice, binding.outputDevice) ||
        (current.platform === "linux" &&
          binding.platform === "linux" &&
          current.controllingTtyNr !== binding.controllingTtyNr)
      ) {
        throw new Error("Owned geometry output binding changed")
      }
      return current
    }
    const assertDarwinTitleOwner = () => {
      if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned title read has no live bound capture")
      if (processOwnerRecheck) processOwnerRecheck()
      else if (darwinHosted && hostedApp && hostedAncestor) {
        const actual = requireHostedDarwinAppAncestor(
          hostedApp.comm,
          readProcessAncestry(process.pid, undefined, true),
          hostedAppExecutablePath,
        )
        if (actual.pid !== hostedAncestor.pid) throw new Error("Owned title read App ancestor changed")
      } else throw new Error("Owned Darwin title read has no measured process owner")
      readCurrentOutputBinding()
    }
    const renditions = windowsTerminalPid === undefined ? undefined : createLineRenditionTracker()
    const readConsoleHostCells = async (): Promise<ConsoleCellRead> => {
      if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned cell read has no live bound capture")
      // The console is re-checked as the geometry read re-checks its device: a cell read on a
      // different console than this run bound to is not this run's frame.
      const identity = readWindowsConsoleIdentity(windowsKernel)
      const mismatch = consoleIdentityMismatch(identity, windowsConsoleIdentity)
      if (mismatch !== undefined) throw new Error(mismatch)
      const bufferOwner = consoleBufferOwner(windowsConsoleHost)
      if (bufferOwner.status === "refused") return { status: "refused", reason: bufferOwner.reason }
      const hostIdentity = resolveConsoleHostIdentity(bufferOwner.host, {
        kernel: windowsKernel,
        cache: windowsExecutableDigests,
      })
      if (hostIdentity.status === "refused") return { status: "refused", reason: hostIdentity.reason }
      return readWindowsConsoleCells({ bufferOwner: hostIdentity.host, kernel: windowsKernel })
    }
    const owner: OwnedTerminal = {
      geometryAtGrant,
      geometrySource: source,
      summary,
      ...(appPid !== undefined && { appPid }),
      ...(expectedWindowId !== undefined && { expectedWindowId }),
      ...(binding.platform === "darwin" && { captureWindowSelection: hostedApp?.captureWindowSelection ?? "unique" }),
      ...(hostedAppId && { hostedAppId }),
      ...(hostedAppExecutablePath !== undefined && { appExecutablePath: hostedAppExecutablePath }),
      ...(hostedWindowsApp?.id === "conhost" &&
        binding.platform === "windows" && { consoleWindow: binding.consoleIdentity }),
      ...(hostedApp?.captureChromeBand && { captureChromeBand: hostedApp.captureChromeBand }),
      ...(hostedApp?.launchSettle && { launchSettle: hostedApp.launchSettle }),
      // 34313: chosen here, from the qualified subject, BEFORE any input install, so a failed install keeps the
      // route (and its named TODO) instead of leaving the rows on the missing pane read below.
      ...hostedViewportKeys({
        hostedAppId,
        platform: binding.platform,
        targetVersion: binding.platform === "windows" ? windowsProductVersion : process.env.TERMINFO_TARGET_VERSION,
        runId: process.env.TERMINFO_RUN_ID,
        expectedLaunchRunId,
        multiplexed: muxAttachmentProof !== undefined,
        ...(binding.platform === "darwin" && { tabTty: binding.tabTty }),
        isOwnerLive: () => verifiedTerminalOwners.has(owner),
      }),
      // 34632: the same question for the Linux arm's own xterm launch, answered from the same subject shape.
      ...linuxViewportKeys({
        launchConfig: clipboard?.config,
        appId: ownedAppId,
        platform: binding.platform,
        targetVersion: process.env.TERMINFO_TARGET_VERSION,
        runId: process.env.TERMINFO_RUN_ID,
        expectedLaunchRunId,
        multiplexed: muxAttachmentProof !== undefined,
      }),
      ...(binding.platform === "darwin" && { tabTty: binding.tabTty }),
      ...(scrollbackProbeTodo && { scrollbackProbeTodo }),
      // No installed reader: name the arm instead of leaving the history rows on the screenshot todo.
      ...linuxScrollbackArm(linux, readScrollback, ownedAppId),
      ...(ownedAppId === "wezterm" && { wezTermPaneEnvironment }),
      ...(clipboard && { clipboard }),
      // This arm counts through the terminal's own CLI, so its evidence may name only that program: the
      // reader in serve.ts refuses to borrow another binary's proof for it (31741, @dev/18 peer read).
      ...(wezTermOwnerCheck === undefined ? undefined : ownedWezTermIdentity),
      ...(hostedCmuxOwnerCheck === undefined ? undefined : ownedCmuxIdentity),
      ...(ownedCmuxCli !== undefined && {
        cmuxHistory: {
          executable: ownedCmuxCli,
          surface: cmuxSurface ?? null,
          grant:
            cmuxGrantReceipt !== undefined ? "proved" : cmuxGrantFailure !== undefined ? "failed" : "not attempted",
          grantRefusal: cmuxGrantFailure === undefined ? null : publishedRefusal(cmuxGrantFailure),
          grantProof: cmuxGrantReceipt ?? cmuxGrantFailure ?? "not attempted",
          // A getter, not a captured value: this object is built once at owner creation, so a snapshot
          // would pin the field to the grant receipt and never show a later read (@cto 81073ae1).
          get lastRead(): CmuxLastRead | null {
            return cmuxLastRead ?? null
          },
        },
      }),
      ...((readTitle || darwinTitleRefusal !== undefined) && {
        async readTitle() {
          if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned title read has no live bound capture")
          if (nativeEditorId === undefined && darwinTitleRefusal !== undefined) throw new Error(darwinTitleRefusal)
          if (!readTitle) throw new Error("Owned title read has no installed reader")
          if (!darwinWindowTitle) return readTitle()
          assertDarwinTitleOwner()
          const title = await readTitle()
          assertDarwinTitleOwner()
          return title
        },
      }),
      ...(binding.platform === "darwin" &&
        !muxAttachmentProof &&
        (nativeEditorId !== undefined ||
          hostedTerminalAppTitleReader !== undefined ||
          (darwinWindowTitle && options.readDarwinTitle !== undefined)) && {
          async readMacWindowTitle() {
            if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned title read has no live bound capture")
            if (nativeEditorId !== undefined && readTitle) return readTitle()
            if (hostedTerminalAppTitleReader !== undefined) return hostedTerminalAppTitleReader()
            if (options.readDarwinTitle === undefined)
              throw new Error("Owned Darwin title read has no installed reader")
            assertDarwinTitleOwner()
            const title = await options.readDarwinTitle()
            assertDarwinTitleOwner()
            return title
          },
        }),
      ...(binding.platform === "darwin" &&
        !muxAttachmentProof &&
        nativeEditorId !== undefined &&
        options.readDarwinTitle !== undefined && {
          async readMacOuterWindowTitle() {
            if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned outer title read has no live bound capture")
            assertDarwinTitleOwner()
            const title = await options.readDarwinTitle!()
            assertDarwinTitleOwner()
            return title
          },
        }),
      ...(darwinTextApp === "iterm2" &&
        darwinTextTty !== undefined &&
        muxAttachmentProof === undefined && {
          async readITermTabTitleState() {
            if (!verifiedTerminalOwners.has(owner)) throw new Error("iTerm2 tab title read has no live owned terminal")
            return readITermTabTitleState({ tty: darwinTextTty, deadlineMs: 15_000 })
          },
        }),
      ...(readMuxProgress && {
        async readMuxProgress() {
          if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned mux progress read has no live bound capture")
          return readMuxProgress()
        },
      }),
      ...(readMuxClient && {
        async readMuxClient() {
          if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned mux client read has no live bound capture")
          return readMuxClient()
        },
      }),
      ...(readTerminalAppHistoryReading && { historyControl: () => historyControl }),
      ...(readScrollback && {
        async getScrollback() {
          if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned history read has no live bound capture")
          return readScrollback()
        },
      }),
      ...(resetScrollback && {
        async resetScrollback() {
          if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned history reset has no live bound capture")
          return resetScrollback()
        },
      }),
      ...(muxAttachmentProof && { muxAttachmentProof }),
      ...(() => {
        // One child-environment read serves both rows (#38699, @cto ee6b7fd9); each call re-checks ownership.
        const read = async <K extends keyof TerminalChildEnvironment>(key: K, name: string) => {
          if (!verifiedTerminalOwners.has(owner)) {
            return { status: "unavailable" as const, reason: `${name} child read has no live owned capture` }
          }
          // Reuses this owner's device check; geometry need not be measurable to bind the TTY.
          await owner.readGeometry()
          return readTerminalChildEnvironment(
            process.env,
            expectedLaunchRunId,
            process.pid,
            childTerminalName(binding),
            muxAttachmentProof ? OSC7577_MUX_SENTINEL_TOKEN : undefined,
          )[key]
        }
        return {
          readTermFeatures: () =>
            read("termFeatures", "TERM_FEATURES") as Promise<TerminalChildEnvironment["termFeatures"]>,
          readProgramResumeToken: () =>
            read("programResumeToken", "OSC7577_TOKEN") as Promise<TerminalChildEnvironment["programResumeToken"]>,
        }
      })(),
      ...(nativeEditorId !== undefined && {
        async readAppSemanticState(
          featureId: string,
          write: (text: string) => void,
          recordCapture: (captured: unknown) => void,
        ) {
          if (!verifiedTerminalOwners.has(owner)) {
            return { status: "invalid" as const, reason: "Native editor read has no live owned terminal" }
          }
          const windowCapture = options.appSemanticCapture
          // 35009: every editor capture, target or failed-read, is recorded as it is kept.
          const capture =
            windowCapture &&
            (async (captureFeatureId: string, phase: string) => {
              const captured = await windowCapture(captureFeatureId, phase)
              recordCapture(captured)
              return captured
            })
          if (!capture) {
            return { status: "unavailable" as const, reason: "Native editor read has no owned window capture" }
          }
          await owner.readGeometry()
          assertNativeEditorProcess(process.pid)
          return readAppSemanticState({
            featureId,
            write,
            runId: expectedLaunchRunId,
            editor: { appId: nativeEditorId, assertProcess: assertNativeEditorProcess, capture },
          })
        },
      }),
      ...(linux && {
        readNotificationEnvironment(): NotificationEnvironmentReading {
          if (!verifiedTerminalOwners.has(owner)) {
            return { status: "refused", reason: "Notification environment read has no live owned terminal" }
          }
          try {
            // A mux run's Notify would come from the outer terminal, which the owned Linux mux launch
            // refuses to be anything but Kitty; a direct app is its own process.
            const pid = muxAttachmentProof ? findAncestorComm("kitty") : kittyAncestor(linux.executable)
            const environment = readProcessEnvironment(pid)
            return {
              status: "measured",
              reason: "Terminal process environment read from /proc",
              pid,
              environment,
              bus: terminalBusState(environment, process.env),
            }
          } catch (error) {
            return { status: "refused", reason: `Terminal process environment unreadable: ${(error as Error).message}` }
          }
        },
      }),
      // 34870 (@cto 34870-terminalapp-cwd-r1) & #34529 Piece 21 c): the hosted Terminal.app 2.15 tab's OSC 633 P
      // and OSC 7, read through its owned window's AXDocument (JXA Accessibility, never System Events). The owner
      // re-proves itself around every read, and private writes keep machine hostnames and paths out of the trace.
      ...(darwinTextApp === "terminal-app" &&
        darwinTextTty !== undefined &&
        muxAttachmentProof === undefined && {
          appSemanticStateFeatures: new Set(["extensions.osc633-p", "extensions.osc7-cwd"]),
          async readAppSemanticState(featureId: string, write: (text: string) => void) {
            const check = () => {
              if (!verifiedTerminalOwners.has(owner)) {
                throw new Error("Terminal.app cwd read has no live owned terminal")
              }
            }
            if (featureId !== "extensions.osc633-p" && featureId !== "extensions.osc7-cwd") {
              return {
                status: "unavailable" as const,
                reason: "No owned Terminal.app semantic reader for this feature",
              }
            }
            const onRetained = options.onRetained
            if (
              process.env.TERMINFO_TARGET_VERSION !== "2.15" ||
              process.env.TERMINFO_RUN_ID !== expectedLaunchRunId ||
              Boolean(process.env.TERMINFO_MUX_KIND)
            ) {
              return {
                status: "invalid" as const,
                ...(featureId === "extensions.osc7-cwd" ? { reader: "mac-osc7" as const } : {}),
                reason: "Terminal.app cwd has no reviewed 2.15 version bound to this App launch",
              }
            }
            if (featureId === "extensions.osc7-cwd") {
              const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
              if (!captureDirectory || !isAbsolute(captureDirectory)) {
                return {
                  status: "invalid" as const,
                  reader: "mac-osc7" as const,
                  reason: "Terminal.app OSC 7 needs an absolute capture directory for run-owned folders",
                }
              }
              try {
                check()
                const readDoc = terminalAppOwnedDocument({ tty: darwinTextTty, write, check })
                return await readMacOsc7({
                  surface: "terminal-app-axdocument",
                  runId: expectedLaunchRunId,
                  folderParent: dirname(captureDirectory),
                  privateWrite(text) {
                    check()
                    out.write(text)
                    check()
                  },
                  readOnce: async (phase) => {
                    const doc = await readDoc(phase)
                    return {
                      path: doc.uri,
                      rawUri: doc.uri,
                      routeControl: {
                        kind: "terminal-app-ax-window",
                        verified: doc.trusted && doc.axTitleMatched && doc.axRole === "AXWindow",
                        detail: `trusted=${String(doc.trusted)} axRole=${String(doc.axRole)} axTitleMatched=${String(doc.axTitleMatched)}`,
                      },
                    }
                  },
                })
              } catch (error) {
                return {
                  status: "invalid" as const,
                  reader: "mac-osc7" as const,
                  reason: error instanceof Error ? error.message : String(error),
                }
              }
            }
            if (hostedAppExecutablePath === undefined || onRetained === undefined) {
              return {
                status: "invalid" as const,
                reason: "Terminal.app cwd needs the hosted App executable and its artifact observer",
              }
            }
            try {
              check()
              const sha256 = createHash("sha256").update(readFileSync(hostedAppExecutablePath)).digest("hex")
              return await readAppSemanticState({
                featureId,
                onRetained,
                runId: expectedLaunchRunId,
                executable: { path: hostedAppExecutablePath, sha256 },
                write,
                privateWrite(text) {
                  check()
                  out.write(text)
                  check()
                },
                readCwd: terminalAppOwnedCwd({ tty: darwinTextTty, write, check }),
              })
            } catch (error) {
              return { status: "invalid" as const, reason: error instanceof Error ? error.message : String(error) }
            }
          },
        }),
      // 34570: the hosted iTerm2 tab's own prompt marks, through the same API owner and TTY-matched
      // session as its cell read. Only the prompt rows (OSC 133, and OSC 633 since 34866) and OSC 7
      // (#34529 Piece 21 c) take it; every other row keeps its own callback.
      ...(darwinTextApp === "iterm2" &&
        muxAttachmentProof === undefined && {
          observers: ["iterm2: EnableAPIServer true"] as const,
        }),
      ...(darwinTextApp === "iterm2" &&
        darwinTextTty !== undefined &&
        muxAttachmentProof === undefined && {
          appSemanticStateFeatures: new Set([...ITERM_PROMPT_FEATURES, "extensions.osc7-cwd"]),
          async readAppSemanticState(featureId: string, write: (text: string) => void) {
            const check = () => {
              if (!verifiedTerminalOwners.has(owner)) throw new Error("iTerm2 prompt read has no live owned terminal")
            }
            const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
            const onRetained = options.onRetained
            if (
              !itermPromptTargetReviewed(process.env.TERMINFO_TARGET_VERSION) ||
              process.env.TERMINFO_RUN_ID !== expectedLaunchRunId ||
              !captureDirectory ||
              !isAbsolute(captureDirectory) ||
              onRetained === undefined
            ) {
              return {
                status: "invalid" as const,
                ...(featureId === "extensions.osc7-cwd" ? { reader: "mac-osc7" as const } : {}),
                reason:
                  "iTerm2 prompt read requires a reviewed target (3.6.11, 3.7.9 or 3.7.10), this run's launch id and a capture directory",
              }
            }
            try {
              check()
              await owner.readGeometry()
              if (featureId === "extensions.osc7-cwd") {
                return await readITermOsc7({
                  runId: expectedLaunchRunId,
                  folderParent: dirname(captureDirectory),
                  privateWrite(text) {
                    check()
                    out.write(text)
                    check()
                  },
                  withSession: (work) =>
                    withITermOsc7Session(
                      {
                        tty: darwinTextTty,
                        deadlineMs: 45_000,
                        onReply: (bytes) => {
                          retain(captureDirectory, Buffer.from(bytes), "bin", onRetained)
                        },
                      },
                      async (session) => {
                        const reading = await work({
                          readPath: async () => {
                            check()
                            return session.readPath()
                          },
                          readUserVariable: async (name) => {
                            check()
                            return session.readUserVariable(name)
                          },
                        })
                        check()
                        return reading
                      },
                    ),
                })
              }
              return await readITermPromptMarks({
                featureId,
                runId: expectedLaunchRunId,
                write,
                // 34866: P's restoration feed carries the session's own directory, so it bypasses the trace.
                privateWrite(text) {
                  check()
                  out.write(text)
                  check()
                },
                withSession: (work) =>
                  withITermPromptSession(
                    {
                      tty: darwinTextTty,
                      deadlineMs: 45_000,
                      // Raw server frames only, as the cell read keeps them; never auth headers.
                      onReply: (bytes) => {
                        retain(captureDirectory, Buffer.from(bytes), "bin", onRetained)
                      },
                    },
                    async (session) => {
                      const reading = await work({
                        readPrompt: async (uniquePromptId) => {
                          check()
                          return session.readPrompt(uniquePromptId)
                        },
                        listPrompts: async () => {
                          check()
                          return session.listPrompts()
                        },
                        readCursorLine: async () => {
                          check()
                          return session.readCursorLine()
                        },
                        readUserVariable: async (name) => {
                          check()
                          return session.readUserVariable(name)
                        },
                      })
                      check()
                      return reading
                    },
                  ),
              })
            } catch (error) {
              return {
                status: "invalid" as const,
                reason: `iTerm2 prompt read failed: ${error instanceof Error ? error.message : String(error)}`,
              }
            }
          },
        }),
      ...(binding.platform === "darwin" &&
        (ownedAppId === "wezterm" || ownedAppId === "ghostty" || ownedAppId === "cmux") && {
          appSemanticStateFeatures: new Set(
            ownedAppId === "cmux"
              ? ["extensions.osc633-p"]
              : [
                  "extensions.osc7-cwd",
                  "extensions.osc633-p",
                  // 34646: WezTerm's bundle CLI get-text --escapes reads OSC 8 state, as on Linux.
                  ...(ownedAppId === "wezterm" ? ["extensions.osc8"] : []),
                  // #34529 Piece 129 pt 3: Ghostty 1.4.0 on macOS logs dynamic color reset warnings to os_log.
                  ...(ownedAppId === "ghostty" ? Object.keys(GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS) : []),
                ],
          ),
        }),
      ...(linux &&
        clipboard &&
        ownedAppId === "kitty" &&
        muxAttachmentProof?.platform === "linux" &&
        (kittySocket || expectedLaunchRunId) && {
          readMuxViewportHold: async (ctx) => {
            const socket = kittySocket ?? `unix:/out/kitty-${expectedLaunchRunId}.sock`
            const driver = createLinuxKittyMuxViewportDriver({
              proof: muxAttachmentProof,
              kittyExecutablePath: linux.executable.path,
              kittySocket: socket,
              ...(kittyWindow ? { kittyWindowId: kittyWindow } : {}),
              assertOwned: async () => {
                if (!verifiedTerminalOwners.has(owner)) throw new Error("Mux viewport hold lost live terminal owner")
                await clipboard.assertOwned()
              },
            })
            return readMuxViewportHold({ driver, ctx })
          },
        }),
      ...((linux ||
        (ownedAppId === "wezterm" && (binding.platform === "linux" || binding.platform === "darwin")) ||
        ((ownedAppId === "ghostty" || ownedAppId === "cmux") && binding.platform === "darwin")) && {
        async readAppSemanticState(
          featureId: string,
          write: (text: string) => void,
          _capture: (captured: unknown) => void,
          paneWindow?: Pick<TermProbeSource, "readSystemSize" | "input">,
        ) {
          if (!verifiedTerminalOwners.has(owner)) {
            return { status: "invalid" as const, reason: "App semantic read has no live owned terminal" }
          }
          if (
            linux &&
            clipboard &&
            muxAttachmentProof?.platform === "linux" &&
            paneAnswersMark(muxAttachmentProof.mux, featureId)
          ) {
            await owner.readGeometry()
            return readOwnedPaneMarks(
              muxAttachmentProof,
              clipboard,
              featureId,
              write,
              gatedPrivateWrite(async () => {
                if (!verifiedTerminalOwners.has(owner) || !clipboard)
                  throw new Error("Pane ownership is no longer live")
                await clipboard.assertOwned()
              }, out),
              paneWindow,
            )
          }
          // 34905: cmux 0.65.2 on macOS reads cwd through its owned control-socket workspace.current current_directory.
          if (binding.platform === "darwin" && ownedAppId === "cmux") {
            return readHostedCmuxSemanticCwd({
              featureId,
              write,
              out,
              expectedLaunchRunId,
              muxAttachmentProof,
              hostedCmuxOwnerCheck,
              ownedCmuxCli,
              ownedCmuxIdentity,
              hostedAppExecutablePath,
              cmuxGrantFailure,
              cmuxGrantReceipt,
              cmuxSurface,
              cmuxConfigAtLaunch,
              retainCmuxTranscript,
              onRetained: options.onRetained,
              isOwnerLive: () => verifiedTerminalOwners.has(owner),
            })
          }
          // 34601 & #34529 Piece 129 pt 3: Ghostty 1.4.0 on macOS reads dynamic-color reset warnings from its
          // default macOS unified log (OSC 113/114/117/119) and cwd through its AppleScript terminal (OSC 7/633;P).
          if (binding.platform === "darwin" && ownedAppId === "ghostty") {
            if (Object.hasOwn(GHOSTTY_MACOS_DYNAMIC_COLOR_ROWS, featureId)) {
              return readHostedGhosttyDynamicColorLog({
                featureId,
                write,
                appPid,
                expectedLaunchRunId,
                muxAttachmentProof,
                isOwnerLive: () => verifiedTerminalOwners.has(owner),
              })
            }
            return readHostedGhosttySemanticCwd({
              featureId,
              write,
              tabTty: binding.tabTty,
              expectedLaunchRunId,
              muxAttachmentProof,
              hostedAppExecutablePath,
              onRetained: options.onRetained,
              isOwnerLive: () => verifiedTerminalOwners.has(owner),
            })
          }
          const ownedPromptCwd = binding.platform === "darwin" && featureId === "extensions.osc633-p"
          const ownedOsc8 = binding.platform === "darwin" && featureId === "extensions.osc8"
          if (ownedAppId === "wezterm" && (featureId === "extensions.osc7-cwd" || ownedPromptCwd || ownedOsc8)) {
            // Exact reviewed CLI versions: Linux audited builds live in wezterm-linux-reviewed.ts (#38127).
            const reviewedVersions =
              binding.platform === "linux" ? WEZTERM_LINUX_OSC7_CLI_VERSIONS : new Set(["20240203-110809-5046fc22"])
            const cliVersion = /^wezterm (\S+)/m.exec(ownedWezTermIdentity?.historyExecutable?.version ?? "")?.[1]
            const targetVersion = process.env.TERMINFO_TARGET_VERSION
            if (
              cliVersion === undefined ||
              targetVersion === undefined ||
              cliVersion !== targetVersion ||
              !reviewedVersions.has(cliVersion) ||
              process.env.TERMINFO_RUN_ID !== expectedLaunchRunId ||
              muxAttachmentProof !== undefined ||
              Boolean(process.env.TERMINFO_MUX_KIND)
            ) {
              return {
                status: "invalid" as const,
                reason: "WezTerm OSC7 has no reviewed CLI version bound to this App launch",
              }
            }
            const socket = process.env.WEZTERM_UNIX_SOCKET
            const pane = process.env.WEZTERM_PANE
            const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
            const onRetained = options.onRetained
            if (
              wezTermOwnerCheck === undefined ||
              ownedWezTermCli === undefined ||
              ownedWezTermIdentity?.historyExecutable === undefined ||
              !socket ||
              !pane ||
              !/^\d+$/.test(pane) ||
              !captureDirectory ||
              !isAbsolute(captureDirectory) ||
              onRetained === undefined
            ) {
              return {
                status: "invalid" as const,
                reason: "WezTerm OSC7 needs an owned pane, measured CLI and private capture with its artifact observer",
              }
            }
            // Every command uses the current owner, including the private restoration write. In
            // particular, never pass the callback's publishable writer a URI from the host's pane.
            const check = async () => {
              if (!verifiedTerminalOwners.has(owner)) throw new Error("WezTerm OSC7 ownership is no longer live")
              await wezTermOwnerCheck()
            }
            let ownershipReceipt: string | undefined
            const nativeReads: string[] = []
            const retainNative = (transcript: string) => {
              try {
                nativeReads.push(retain(captureDirectory, Buffer.from(transcript), "json", onRetained))
              } catch (error) {
                throw new Error("WezTerm OSC7 native evidence retention failed", { cause: error })
              }
            }
            const readPane = async () => {
              await check()
              const read = readOwnedWezTermPane({ executable: ownedWezTermCli, socket, pane })
              await check()
              if (read.status === "refused") throw new Error(read.reason)
              retainNative(read.privateTranscript)
              if (read.matchingPanes !== 1) throw new Error("WezTerm OSC7 owned pane is ambiguous")
              if (measuredWezTermTty !== undefined && ttyName(read.tty) !== ttyName(measuredWezTermTty)) {
                throw new Error(
                  `WezTerm OSC7 pane TTY differs from the measured owner (${JSON.stringify(read.tty ?? null)} vs ${JSON.stringify(measuredWezTermTty)})`,
                )
              }
              if (
                typeof read.cwd !== "string" ||
                !read.cwd.startsWith("file://") ||
                // eslint-disable-next-line no-control-regex -- raw OSC restoration data must contain no terminal controls
                /[\x00-\x1f\x7f]/.test(read.cwd)
              ) {
                throw new Error("WezTerm OSC7 owned pane has no safe public directory URI")
              }
              const identity = ownedHistoryReceipt({
                surface: "wezterm",
                pane,
                listedTty: read.tty,
                measuredTty: measuredWezTermTty,
                socketPresent: true,
                executable: ownedWezTermCli,
              })
              if (identity.status === "refused") throw new Error(identity.reason)
              ownershipReceipt = identity.receipt
              return read.cwd
            }
            const readText = async () => {
              await check()
              const geometry = await owner.readGeometry()
              await check()
              if (geometry.status !== "measured") throw new Error("WezTerm OSC7 text fence needs measured geometry")
              const read = readWindowsWezTermRows({
                executable: ownedWezTermCli,
                socket,
                pane,
                rows: geometry.rows,
                startLine: 0,
              })
              await check()
              if (read.status === "refused") throw new Error(read.reason)
              retainNative(read.receipt)
              return read.rows.join("\n")
            }
            const bundleCli = () => {
              const appExecutablePath =
                ownedAppId === "wezterm" && processOwner?.provider === "cli-process"
                  ? processOwner.executablePath
                  : hostedAppExecutablePath
              if (
                appExecutablePath === undefined ||
                realpathSync(ownedWezTermCli) !== join(dirname(realpathSync(appExecutablePath)), "wezterm")
              ) {
                throw new Error("WezTerm CLI is outside the verified App bundle")
              }
            }
            if (ownedOsc8) {
              try {
                bundleCli()
                return await readAppSemanticState({
                  appId: "wezterm",
                  featureId,
                  onRetained,
                  runId: expectedLaunchRunId,
                  executable: ownedWezTermIdentity.historyExecutable,
                  write,
                  async readRows(escapes) {
                    await check()
                    const read = readWindowsWezTermRows({
                      executable: ownedWezTermCli,
                      socket,
                      pane,
                      rows: 3,
                      startLine: 0,
                      escapes,
                    })
                    await check()
                    if (read.status === "refused") throw new Error(read.reason)
                    retainNative(read.receipt)
                    return weztermHyperlinkText(read.rows)
                  },
                })
              } catch (error) {
                return { status: "invalid" as const, reason: error instanceof Error ? error.message : String(error) }
              }
            }
            if (ownedPromptCwd) {
              try {
                bundleCli()
                return await readAppSemanticState({
                  appId: "wezterm",
                  featureId,
                  onRetained,
                  runId: expectedLaunchRunId,
                  executable: ownedWezTermIdentity.historyExecutable,
                  write,
                  async readCwd(checkpoint) {
                    if (checkpoint !== undefined) {
                      await untilAppSemanticRead(
                        readText,
                        (text) => (text.split("\n")[checkpoint.row - 1] ?? "").includes(checkpoint.marker),
                        "owned cwd checkpoint",
                        [],
                      )
                    }
                    const uri = await readPane()
                    return { uri, detail: { ownershipReceipt, nativeReads } }
                  },
                })
              } catch (error) {
                return { status: "invalid" as const, reason: error instanceof Error ? error.message : String(error) }
              }
            }
            const reading = await readWezTermCwd({
              runId: expectedLaunchRunId,
              captureDirectory,
              onRetained,
              async write(text) {
                await check()
                out.write(text)
                await check()
              },
              readPane,
              readText,
            })
            if (ownershipReceipt !== undefined && typeof reading.detail === "object" && reading.detail !== null) {
              Object.assign(reading.detail, { ownershipReceipt, nativeReads })
            }
            return reading
          }
          if (!linux) {
            return { status: "invalid" as const, reason: "No owned App semantic reader for this feature on macOS" }
          }
          await owner.readGeometry()
          return readAppSemanticState({
            appId: ownedAppId,
            featureId,
            write,
            runId: expectedLaunchRunId,
            executable: linux.executable,
            ...(withIconNameFixture &&
              !muxAttachmentProof && {
                readTitle: owner.readTitle,
                withIconNameFixture: (write, work) =>
                  withIconNameFixture(write, work, async () => {
                    if (!assertIconOwner || !verifiedTerminalOwners.has(owner)) {
                      throw new Error("Owned icon read has no live terminal owner")
                    }
                    await assertIconOwner()
                  }),
              }),
            ...(muxAttachmentProof && { mux: muxAttachmentProof.mux }),
          })
        },
      }),
      async readGeometry() {
        if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned geometry read has no live bound capture")
        // A Windows console has no device to re-open, so the re-read is the console's own identity:
        // a changed window handle means these probes no longer write where the geometry came from.
        if (binding.platform === "windows") {
          const identity = readWindowsConsoleIdentity(windowsKernel)
          if (identity !== binding.consoleIdentity) {
            throw new Error(
              `Owned geometry console changed: window handle ${identity}, bound to ${binding.consoleIdentity}`,
            )
          }
          return readBoundGeometry(binding, windowsKernel)
        }
        return readBoundGeometry(readCurrentOutputBinding(), windowsKernel)
      },
      ...(wezTermExecutable !== undefined && {
        textRecipe: "wezterm-windows-text-cells-v1" as const,
        async readCells(): Promise<TerminalTextRead> {
          // This collector IS the verified terminal child. Read its environment only after the
          // live owner/console recheck, never from the workflow parent or a pane-list fallback.
          const geometry = await owner.readGeometry()
          if (geometry.status !== "measured") {
            return { status: "refused", reason: `WezTerm owned text needs a measured grid: ${geometry.diagnostic}` }
          }
          // #41648: the CSI 6n barrier proves only that ConPTY's console host has the writes; this fence proves
          // WezTerm's own model has drawn them, and refuses the read by name when it cannot.
          const pane = process.env.WEZTERM_PANE
          const socket = process.env.WEZTERM_UNIX_SOCKET
          if (!socket || !pane || !/^\d+$/.test(pane)) {
            return {
              status: "refused",
              reason: "WezTerm owned child has no explicit WEZTERM_UNIX_SOCKET and numeric WEZTERM_PANE",
            }
          }
          const fenced = await fenceWezTermText({
            pane,
            readConsoleTitle: () => readConsoleTitle(windowsKernel),
            writeConsoleTitle: (title) => writeConsoleTitle(title, windowsKernel),
            readPaneTitle: (timeoutMs) =>
              paneTitleForFence(
                { pane, socket },
                readOwnedWezTermPane({ executable: wezTermExecutable, pane, socket, timeoutMs }),
              ),
            nonce: () => randomUUID(),
            now: () => Date.now(),
            pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          })
          if (fenced.status === "refused") return fenced
          return readWindowsWezTermText({
            executable: wezTermExecutable,
            pane,
            socket,
            cols: geometry.cols,
            rows: geometry.rows,
          })
        },
      }),
      ...(windowsTerminalPid !== undefined && {
        textRecipe: "windows-terminal-text-cells-v1" as const,
        observeWrite: (written: string) => renditions?.observe(written),
        async readCells(): Promise<TerminalTextRead> {
          // The geometry read re-checks the live owner and the bound console before every frame.
          const geometry = await owner.readGeometry()
          if (geometry.status !== "measured") {
            return {
              status: "refused",
              reason: `the Windows Terminal text read needs a measured grid: ${geometry.diagnostic}`,
            }
          }
          const doubled = renditions?.refusal()
          if (doubled !== undefined) return { status: "refused", reason: doubled }
          return readWindowsTerminalText({ pid: windowsTerminalPid, cols: geometry.cols, rows: geometry.rows })
        },
      }),
      ...(readOwnedWindowsRows !== undefined && {
        async consoleHostOwnership(): Promise<TextQualificationOwnership> {
          const geometry = await owner.readGeometry()
          if (geometry.status !== "measured") {
            throw new Error(`The ownership witness needs a measured grid: ${geometry.diagnostic}`)
          }
          const { row, col } = TEXT_QUALIFICATION_OWNERSHIP_CELL
          // The caller cleared the screen and homed the cursor, so the raw write lands on this cell.
          await writeConsoleCellsRaw("\u0001", windowsKernel)
          const host = await readConsoleHostCells()
          if (host.status === "refused") throw new Error(`The console host's read refused: ${host.reason}`)
          const observer = readOwnedWindowsRows(geometry)
          if (observer.status === "refused") throw new Error(`Owned Windows text read refused: ${observer.reason}`)
          const observerRow = observer.rows[row - 1]
          if (observerRow === undefined) throw new Error(`Owned Windows text returned no row ${String(row)}`)
          return { cell: { row, col }, host: host.grid.text[row - 1]?.charAt(col - 1) ?? "", observerRow }
        },
      }),
      ...(darwinTextApp !== undefined &&
        darwinTextTty !== undefined && {
          textRecipe:
            darwinTextApp === "iterm2" ? ("iterm2-api-text-cells-v1" as const) : ("macos-text-cells-v1" as const),
          ...(darwinTextApp === "iterm2" && {
            readLinks: async (): Promise<ITermLinkRead> => {
              const geometry = await owner.readGeometry()
              if (geometry.status !== "measured") {
                return {
                  status: "refused",
                  reason: `the iTerm2 link read needs a measured grid: ${geometry.diagnostic}`,
                }
              }
              return readITermLinks({ tty: darwinTextTty, cols: geometry.cols, rows: geometry.rows })
            },
          }),
          async readCells(checkpoint?: Parameters<NonNullable<OwnedTerminal["readCells"]>>[0]) {
            if (!verifiedTerminalOwners.has(owner)) throw new Error("Owned cell read has no live bound capture")
            const geometry = await owner.readGeometry()
            if (geometry.status !== "measured") {
              return {
                status: "refused",
                reason: `the ${darwinTextApp} text snapshot needs a measured grid: ${geometry.diagnostic}`,
              } satisfies TerminalTextRead
            }
            if (darwinTextApp === "kitty") {
              const assertion = parseProcessOwnerAssertion(processOwner)
              const captureDirectory = process.env.TERMINFO_CAPTURE_DIRECTORY
              const socket = process.env.KITTY_LISTEN_ON
              const windowId = process.env.KITTY_WINDOW_ID
              if (
                !captureDirectory ||
                !isAbsolute(captureDirectory) ||
                socket !== `unix:${join(dirname(captureDirectory), `kitty-${expectedLaunchRunId}.sock`)}` ||
                process.env.KITTY_PID !== String(assertion.ownerPid) ||
                !windowId ||
                !/^[1-9]\d*$/u.test(windowId)
              ) {
                return {
                  status: "refused",
                  reason:
                    "Kitty text read requires this run's capture-directory socket, verified owner PID and window ID",
                } satisfies TerminalTextRead
              }
              let stdout: Buffer
              try {
                stdout = execFileSync(
                  join(dirname(assertion.executablePath), "kitten"),
                  ["@", "--to", socket, "get-text", "--extent", "screen", "--match", `id:${windowId}`],
                  { encoding: "buffer", timeout: 5000, maxBuffer: 1024 * 1024 },
                )
              } catch (cause) {
                return {
                  status: "refused",
                  reason: `Kitty window ${windowId} text read through ${socket} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                } satisfies TerminalTextRead
              }
              if (!options.onRetained) throw new Error("Kitty text retention requires its artifact observer")
              const ref = retain(captureDirectory, stdout, "bin", options.onRetained)
              const snapshot = stdout.toString("utf8")
              const lines = snapshot === "" ? [] : snapshot.replace(/\n$/u, "").split("\n")
              // The shared macOS mapper does not witness DECDWL/DECDHL; unknown character widths remain unmeasurable.
              const cells = mapSnapshotToCells(lines, geometry.cols, geometry.rows, 0)
              if (typeof cells === "string") {
                const lineByteLengths: number[] = []
                let lineStart = 0
                let lineFeeds = 0
                for (let index = 0; index < stdout.length; index++) {
                  if (stdout[index] !== 0x0a) continue
                  lineFeeds++
                  if (lineByteLengths.length < geometry.rows) lineByteLengths.push(index - lineStart)
                  lineStart = index + 1
                }
                if (lineStart < stdout.length && lineByteLengths.length < geometry.rows) {
                  lineByteLengths.push(stdout.length - lineStart)
                }
                const preview = Array.from(
                  stdout.subarray(0, 256),
                  (byte) => `\\x${byte.toString(16).padStart(2, "0")}`,
                ).join("")
                return {
                  status: "refused",
                  reason: `Kitty get-text: ${cells}; stdout=${ref}; bytes=${stdout.length}; lf=${lineFeeds}; lineBytes=${JSON.stringify(lineByteLengths)}; first256bytes=${JSON.stringify(preview)}`,
                }
              }
              return { status: "read", app: "kitty", cells }
            }
            // Each app's raw reply is kept with its checkpoint, so a refused read keeps what the app returned.
            const retainReply =
              checkpoint &&
              ((bytes: Uint8Array) => retainTextReply(captureRunId, darwinTextTty, geometry, checkpoint, bytes))
            if (darwinTextApp === "iterm2") {
              return readITermCells({
                tty: darwinTextTty,
                cols: geometry.cols,
                rows: geometry.rows,
                ...(retainReply && { onReply: retainReply }),
              })
            }
            return readTerminalTextSnapshot({
              app: darwinTextApp,
              tty: darwinTextTty,
              cols: geometry.cols,
              rows: geometry.rows,
              ...(retainReply && { onReply: (reply: OsascriptReply) => retainReply(Buffer.from(reply.stdout)) }),
            })
          },
        }),
      ...(ownedCmuxCli !== undefined &&
        cmuxSurface !== undefined &&
        cmuxGrantReceipt !== undefined &&
        hostedCmuxOwnerCheck !== undefined &&
        hostedAncestor?.pid !== undefined && {
          cmuxNotifications: {
            executable: ownedCmuxCli,
            surface: cmuxSurface,
            ...((process.env.CMUX_WORKSPACE_ID ?? "").trim() !== "" && {
              workspaceId: (process.env.CMUX_WORKSPACE_ID ?? "").trim(),
            }),
            appPid: hostedAncestor.pid,
            configAtLaunch: cmuxConfigAtLaunch,
            observeConfig: () => observeCmuxConfig(cmuxConfigPath(homedir())),
            verifyOwner: hostedCmuxOwnerCheck,
          },
        }),
      async dispose() {
        verifiedTerminalOwners.delete(owner)
        await clipboard?.dispose()
      },
    }
    verifiedTerminalOwners.set(owner, {
      captureRunId,
      out,
      ...(processOwnerBasis && { processOwnerBasis, processOwnerBasisScope: processOwnerBasisScope }),
    })
    return owner
  } catch (error) {
    await clipboard?.dispose()
    throw error
  }
}

export function readTerminalLaunchWindowId(artifactDirectory: string): number {
  const record = join(artifactDirectory, "terminal-launch.json")
  if (!existsSync(record)) {
    throw new Error(
      `Terminal.app capture requires the launch receipt ${record} that names the owned window id; that record is absent`,
    )
  }
  const raw = readFileSync(record, "utf8")
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    // A malformed receipt is the operator's evidence to read, never a bare parser error.
    throw new Error(
      `Terminal.app launch receipt ${record} is not JSON: ${cause instanceof Error ? cause.message : String(cause)}: ${raw}`,
    )
  }
  const row = parsed as { appId?: unknown; terminalWindow?: { provider?: unknown; windowId?: unknown } }
  const windowId = row.terminalWindow?.windowId
  if (
    row.appId !== "terminal-app" ||
    row.terminalWindow?.provider !== "terminal-app" ||
    typeof windowId !== "number" ||
    !Number.isSafeInteger(windowId) ||
    windowId < 1
  ) {
    throw new Error(`Terminal.app launch receipt ${record} names no owned window id: ${raw}`)
  }
  return windowId
}
