import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import type { AppLaunchReceipt } from "@terminfo/probe-defs"
import {
  runningTerminal,
  assertOwnedTerminalWindow,
  type TerminalAppWindow,
  type OwnedTerminalWindow,
} from "../../terminfo.dev/src/terminal-app-window.ts"
import {
  ALACRITTY_VERSION_PATTERN,
  MAC_ALACRITTY_LAUNCH_DEVIATION,
  transformInvocation,
} from "../../run-parser/src/app-launch.ts"
import { APP_BUNDLE_IDS } from "../../terminfo.dev/src/app-bundles.ts"
import { argvCarriesMarker, run, tty } from "../../terminfo.dev/src/owned-process.ts"

export interface TerminalAppCapture {
  receipt?: AppLaunchReceipt
  trace: Record<string, string | number>
}

/** A cold Terminal.app start plus the window census, not a warm-app query. */
export const TERMINAL_LAUNCH_TIMEOUT_MS = 90_000

/** The Automation (TCC) denial and the unanswered launch look the same from here: no reply at all. */
const AUTOMATION_OR_UNANSWERED = /ETIMEDOUT|timed out|not authori[sz]ed|not permitted|errAEEventNotPermitted|-1743/iu

/** AppleScript takes a before-ID census and returns its new window ID plus the exact tab TTY. */
export function launchTerminalWindow(scriptPath: string): TerminalAppWindow {
  return launchTerminalWindowCensus(scriptPath).terminalWindow
}

/** The 12 shipped profiles in macOS 26.7.3 Terminal 2.15 (Contents/Resources/Initial Settings, #34529 piece 30). */
export const TERMINAL_APP_SHIPPED_PROFILES: ReadonlySet<string> = new Set([
  "Basic",
  "Clear Dark",
  "Clear Light",
  "Grass",
  "Homebrew",
  "Man Page",
  "Novel",
  "Ocean",
  "Pro",
  "Red Sands",
  "Silver Aerogel",
  "Solid Colors",
])

/** Keep only shipped Terminal profile names in run records; any user-created name is redacted. */
export function sanitizeTerminalProfileName(name: string): string {
  return TERMINAL_APP_SHIPPED_PROFILES.has(name) ? name : "another profile"
}

/** Font setup applied on the owned Terminal.app window before geometry measurement (#34529 condition 3). */
export interface TerminalFontSetup {
  readonly requested: string
  readonly readBack: string
  readonly cols: number
  readonly rows: number
  readonly bounds: readonly [number, number, number, number]
}

/** Profile setup applied on the owned Terminal.app window before geometry measurement (#34529 piece 30). */
export interface TerminalProfileSetup {
  readonly requested: string
  readonly before: string
  readonly after: string
  readonly cols: number
  readonly rows: number
  readonly bounds: readonly [number, number, number, number]
}

/** #33152 (@cto 5c2b1f65): the owned window plus the census this one transaction already computes. */
export interface TerminalLaunchCensus {
  terminalWindow: TerminalAppWindow
  beforeIds: number[]
  afterIds: number[]
  /** tty is the sole tab's tty; null for a window with more than one tab, which has no single tty. */
  newIds: Array<{ windowId: number; tabCount: number; tty: string | null }>
  initialProfile?: string
  profileSetup?: TerminalProfileSetup
  fontSetup?: TerminalFontSetup
}

export function launchTerminalWindowCensus(
  scriptPath: string,
  options?: { readonly fontName?: string; readonly profileName?: string },
): TerminalLaunchCensus {
  // The path is interpolated into `do script` verbatim, so a missing one reaches AppleScript as the
  // literal `undefined` and fails as a script error instead of naming the broken caller (30729).
  if (typeof scriptPath !== "string" || !isAbsolute(scriptPath)) {
    throw new Error(
      `Terminal launch requires the absolute path of the command script to run, but received ${JSON.stringify(scriptPath)}`,
    )
  }
  const profileName = (options?.profileName ?? process.env.TERMINFO_TERMINAL_PROFILE)?.trim()
  if (profileName && !TERMINAL_APP_SHIPPED_PROFILES.has(profileName)) {
    throw new Error(
      `Terminal launch refused unknown profile ${JSON.stringify(profileName)}; only shipped Terminal profiles are allowed`,
    )
  }
  const fontName = (options?.fontName ?? process.env.TERMINFO_LIGATURE_FONT_POSTSCRIPT)?.trim()
  const profileBlock = profileName
    ? `
        set current settings of tab 1 of window id windowId to settings set ${JSON.stringify(profileName)}
        delay 0.3
        set afterProfile to (name of current settings of tab 1 of window id windowId) as string
        set profileCols to (number of columns of tab 1 of window id windowId) as string
        set profileRows to (number of rows of tab 1 of window id windowId) as string
        set profileBounds to (bounds of window id windowId) as string
        set inventory to inventory & linefeed & "profile-after:" & afterProfile & linefeed & "profile-size:" & profileCols & "|" & profileRows & "|" & profileBounds`
    : ""
  const fontBlock = fontName
    ? `
        set font name of current settings of t to ${JSON.stringify(fontName)}
        delay 0.3
        set actualFont to (font name of current settings of t) as string
        set afterCols to (number of columns of t) as string
        set afterRows to (number of rows of t) as string
        set afterBounds to (bounds of w) as string
        set inventory to inventory & linefeed & "font:" & actualFont & "|" & afterCols & "|" & afterRows & "|" & afterBounds`
    : ""
  const script = `tell application "Terminal"
  set AppleScript's text item delimiters to ","
  set priorList to id of every window
  set priorIds to priorList as string
  set t to do script ${JSON.stringify(scriptPath)}
  set launchedTTY to (tty of t) as string
  set inventory to priorIds & linefeed & launchedTTY
  set postIds to id of every window
  repeat with idRef in postIds
    set windowId to contents of idRef
    if priorList does not contain windowId then
      set w to window id windowId
      set tabCount to count of tabs of w
      set onlyTTY to ""
      if tabCount is 1 then set onlyTTY to (tty of tab 1 of w) as string
      -- The cold start opens a startup window beside this one and never activates the app (run
      -- 42560226484: every Terminal window stayed onscreen:false, Finder frontmost). Activate, front
      -- THIS window and refuse a window the app did not actually put on screen.
      if onlyTTY is launchedTTY then
        activate
        set index of w to 1
        set inventory to inventory & linefeed & "tab-profile:" & ((name of current settings of tab 1 of window id windowId) as string)${profileBlock}${fontBlock}
        set wVisible to (visible of w)
        set wMiniaturized to (miniaturized of w)
        if (not wVisible) or wMiniaturized then error "owned Terminal window " & (windowId as string) & " is not visible after launch (visible=" & (wVisible as string) & ", miniaturized=" & (wMiniaturized as string) & ")"
      end if
      set inventory to inventory & linefeed & (windowId as string) & "|" & (tabCount as string) & "|" & onlyTTY
    end if
  end repeat
  -- #33152: the after census from this same transaction, so the run record can show the window was new.
  set inventory to inventory & linefeed & "after:" & (postIds as string)
  return inventory
end tell`
  let answered: string
  try {
    answered = run("osascript", ["-e", script], { timeoutMs: TERMINAL_LAUNCH_TIMEOUT_MS }).stdout
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    // Naming the permission is the difference between "a human grants this" and "a script broke".
    if (!AUTOMATION_OR_UNANSWERED.test(detail)) throw error
    throw new Error(
      `Automation (TCC) denied control of Terminal, or the launch did not answer within ${TERMINAL_LAUNCH_TIMEOUT_MS}ms; grant Automation to the process that sends this Apple event (/opt/hca/hosted-compute-agent on the hosted runner, osascript on a local Mac), not to Terminal, and rerun: ${detail}`,
    )
  }
  const output = answered.trimEnd()
  const lines = output.split(/\r?\n/)
  if (lines.length < 3) {
    throw new Error(`Terminal launch returned no new-window/TTY inventory: ${JSON.stringify(output)}`)
  }
  const [before, returnedTTY, ...rest] = lines
  const last = rest.at(-1)
  const afterLine = last?.startsWith("after:") ? last.slice("after:".length) : undefined
  const bodyLines = afterLine === undefined ? rest : rest.slice(0, -1)
  const tabProfileLine = bodyLines.find((line) => line.startsWith("tab-profile:"))
  const profileAfterLine = bodyLines.find((line) => line.startsWith("profile-after:"))
  const profileSizeLine = bodyLines.find((line) => line.startsWith("profile-size:"))
  const fontLine = bodyLines.find((line) => line.startsWith("font:"))
  const windows = bodyLines.filter(
    (line) =>
      !line.startsWith("font:") &&
      !line.startsWith("tab-profile:") &&
      !line.startsWith("profile-after:") &&
      !line.startsWith("profile-size:"),
  )
  const initialProfile =
    tabProfileLine !== undefined ? sanitizeTerminalProfileName(tabProfileLine.slice("tab-profile:".length)) : undefined
  let profileSetup: TerminalProfileSetup | undefined
  if (profileName) {
    if (tabProfileLine === undefined || profileAfterLine === undefined || profileSizeLine === undefined) {
      throw new Error(`Terminal launch requested profile ${profileName} but returned no profile/size readback`)
    }
    const rawAfter = profileAfterLine.slice("profile-after:".length)
    const sanitizedAfter = sanitizeTerminalProfileName(rawAfter)
    const parts = profileSizeLine.slice("profile-size:".length).split("|")
    const cols = Number(parts[0])
    const rows = Number(parts[1])
    const bounds = (parts[2] ?? "").split(",").map((value) => Number(value.trim()))
    if (
      rawAfter !== profileName ||
      !Number.isSafeInteger(cols) ||
      cols < 1 ||
      !Number.isSafeInteger(rows) ||
      rows < 1 ||
      bounds.length !== 4 ||
      bounds.some((n) => !Number.isFinite(n))
    ) {
      throw new Error(
        `Terminal launch profile readback mismatch for ${profileName}: got ${JSON.stringify(sanitizedAfter)} (${JSON.stringify(profileSizeLine)})`,
      )
    }
    profileSetup = {
      requested: profileName,
      before: initialProfile!,
      after: sanitizedAfter,
      cols,
      rows,
      bounds: [bounds[0]!, bounds[1]!, bounds[2]!, bounds[3]!],
    }
  }
  let fontSetup: TerminalFontSetup | undefined
  if (fontName) {
    if (!fontLine) {
      throw new Error(`Terminal launch requested font ${fontName} but returned no font/size readback`)
    }
    const parts = fontLine.slice("font:".length).split("|")
    const readBack = parts[0] ?? ""
    const cols = Number(parts[1])
    const rows = Number(parts[2])
    const bounds = (parts[3] ?? "").split(",").map((value) => Number(value.trim()))
    if (
      readBack !== fontName ||
      !Number.isSafeInteger(cols) ||
      cols < 1 ||
      !Number.isSafeInteger(rows) ||
      rows < 1 ||
      bounds.length !== 4 ||
      bounds.some((n) => !Number.isFinite(n))
    ) {
      throw new Error(`Terminal launch font readback mismatch for ${fontName}: got ${JSON.stringify(fontLine)}`)
    }
    fontSetup = {
      requested: fontName,
      readBack,
      cols,
      rows,
      bounds: [bounds[0]!, bounds[1]!, bounds[2]!, bounds[3]!],
    }
  }
  const launchedTTY = tty(returnedTTY ?? "")
  const priorIds = before?.trim() ? before.split(",").map((value) => Number(value.trim())) : []
  if (priorIds.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(priorIds).size !== priorIds.length) {
    throw new Error("Terminal returned invalid pre-launch window IDs")
  }
  const seen = new Set<number>()
  const matching: number[] = []
  const newIds: TerminalLaunchCensus["newIds"] = []
  for (const row of windows) {
    const match = /^([1-9]\d*)\|([0-9]+)\|(.*)$/.exec(row)
    const windowId = Number(match?.[1])
    const tabCount = Number(match?.[2])
    if (!match || !Number.isSafeInteger(windowId) || !Number.isSafeInteger(tabCount) || seen.has(windowId)) {
      throw new Error(`Terminal returned invalid or duplicate post-launch window row: ${JSON.stringify(row)}`)
    }
    seen.add(windowId)
    if (!priorIds.includes(windowId)) newIds.push({ windowId, tabCount, tty: match[3] ? tty(match[3]) : null })
    if (priorIds.includes(windowId) || tabCount !== 1 || !match[3]) continue
    if (tty(match[3]) === launchedTTY) matching.push(windowId)
  }
  const [windowId] = matching
  if (matching.length !== 1 || windowId === undefined) {
    throw new Error(
      `Expected exactly one new single-tab Terminal window with returned TTY ${launchedTTY}; found ${matching.length}`,
    )
  }
  const afterIds = afterLine?.trim() ? afterLine.split(",").map((value) => Number(value.trim())) : []
  if (
    afterLine === undefined ||
    !afterIds.includes(windowId) ||
    afterIds.some((id) => !Number.isSafeInteger(id) || id < 1)
  ) {
    throw new Error(
      `Terminal launch returned no valid after census containing window ${windowId}: ${JSON.stringify(afterLine)}`,
    )
  }
  return {
    terminalWindow: { provider: "terminal-app", windowId, tty: launchedTTY },
    beforeIds: priorIds,
    afterIds,
    newIds,
    ...(initialProfile !== undefined ? { initialProfile } : {}),
    ...(profileSetup ? { profileSetup } : {}),
    ...(fontSetup ? { fontSetup } : {}),
  }
}

function plist(bundlePath: string, key: string): string {
  const value = run("/usr/libexec/PlistBuddy", [
    "-c",
    `Print :${key}`,
    join(bundlePath, "Contents", "Info.plist"),
  ]).stdout.trim()
  if (!value) throw new Error(`Terminal Info.plist ${key} is empty`)
  return value
}

function field(raw: string, name: string): string {
  const match = new RegExp(`^\\s*${name}:\\s*(\\S+)\\s*$`, "m").exec(raw)
  if (!match?.[1]) throw new Error(`Terminal system volume missing ${name}`)
  return match[1]
}

const DEVELOPER_ID_REQUIREMENT =
  "=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"

/** Measure the bundle of the verified process owner. */
function captureProcessBundle(
  window: Exclude<OwnedTerminalWindow, TerminalAppWindow>,
  daemonPid: number,
  intendedVersion: string,
  invocation?: readonly string[],
): TerminalAppCapture {
  assertOwnedTerminalWindow(window, daemonPid)
  const executablePath = realpathSync(window.executablePath)
  const separator = executablePath.indexOf(".app/Contents/MacOS/")
  if (separator < 0) throw new Error("Owned app executable has no measured macOS bundle path")
  const bundlePath = realpathSync(executablePath.slice(0, separator + 4))
  const measure = () => ({
    cfBundleShortVersionString: plist(bundlePath, "CFBundleShortVersionString"),
    cfBundleVersion: plist(bundlePath, "CFBundleVersion"),
    executableSha256: createHash("sha256").update(readFileSync(executablePath)).digest("hex"),
  })
  const first = measure()
  // Bundle versions are distinct from the selected CLI version; WezTerm's plist is a placeholder.
  type Command = { command: string; argv: string[]; status: number | null; stdout: string; stderr: string }
  const signature = (): (
    | { absent: string }
    | { codeSignature: { identifier: string; cdHash: string; strictVerified: true } }
  ) & { raw: string; commands: Command[] } => {
    const commands: Command[] = []
    const codesign = (argv: string[]) => {
      const result = spawnSync("codesign", argv, { encoding: "utf8", timeout: 15_000 })
      commands.push({
        command: "codesign",
        argv,
        status: result.status,
        stdout: String(result.stdout ?? ""),
        stderr: String(result.stderr ?? ""),
      })
      return result
    }
    const strict = codesign(["--verify", "--strict", bundlePath])
    if (strict.error || strict.signal || strict.status === null || strict.status === 2) {
      throw new Error("Owned app codesign strict verification failed: " + (strict.error?.message ?? strict.stderr))
    }
    const requirement =
      strict.status === 0 ? codesign(["--verify", "--strict", "-R", DEVELOPER_ID_REQUIREMENT, bundlePath]) : undefined
    const details = codesign(["-dv", "--verbose=4", bundlePath])
    const raw = String(details.stderr ?? "") + String(details.stdout ?? "")
    if (details.error || details.signal) throw new Error("Owned app codesign display could not run")
    if (strict.status !== 0) {
      if (/code object is not signed at all|^Signature=adhoc$/m.test(raw)) {
        return { absent: "unsigned or ad-hoc", raw, commands }
      }
      throw new Error("Owned app signature is invalid or modified: " + strict.stderr)
    }
    if (!requirement || requirement.error || requirement.signal || details.status !== 0) {
      throw new Error("Owned app codesign requirement or display failed")
    }
    if (requirement.status === 3) return { absent: "not Developer ID", raw, commands }
    if (requirement.status !== 0) {
      throw new Error(
        "Owned app Developer ID requirement failed with exit " + String(requirement.status) + ": " + requirement.stderr,
      )
    }
    const identifier = /^Identifier=(.+)$/m.exec(raw)?.[1]?.trim()
    const cdHash = /^CDHash=([a-fA-F0-9]+)$/m.exec(raw)?.[1]?.toLowerCase()
    if (!identifier || !cdHash || !/^[a-f0-9]{40}$/.test(cdHash)) {
      throw new Error("Owned app codesign identifier or CDHash is invalid")
    }
    return { codeSignature: { identifier, cdHash, strictVerified: true as const }, raw, commands }
  }
  const ownerTrace: Record<string, string | number> = {
    ownerPid: window.provider === "kitty" ? window.kittyPid : window.ownerPid,
    ...(window.provider === "cli-process" && {
      ownerBirthPid: window.ownerBirth.pid,
      ownerBirthRawLstart: window.ownerBirth.rawLstart,
      ownerBirthStartedAtEpochSeconds: window.ownerBirth.startedAtEpochSeconds,
      ownerBirthObservedAt: window.ownerBirth.observedAt,
      ownerBirthObservedByUid: window.ownerBirth.observedByUid,
      ownerBirthObservedOnHost: window.ownerBirth.observedOnHost,
    }),
  }
  const argv = invocation && transformInvocation(invocation)
  const argvTrace: Record<string, string> = argv
    ? {
        argvRedactedIndexes: JSON.stringify(
          argv.flatMap((value, index) => (value === invocation?.[index] ? [] : [index])),
        ),
      }
    : { argvAbsentReason: "invocation array was not supplied by the launch owner" }
  if (window.provider === "cli-process" && executablePath.endsWith("/Contents/MacOS/alacritty")) {
    if (plist(bundlePath, "CFBundleIdentifier") !== APP_BUNDLE_IDS.alacritty) {
      throw new Error(`Owned Alacritty bundle ${bundlePath} does not identify itself as ${APP_BUNDLE_IDS.alacritty}`)
    }
    if (
      !argv ||
      !invocation?.[0] ||
      realpathSync(invocation[0]) !== executablePath ||
      !argvCarriesMarker(invocation, window.marker)
    ) {
      throw new Error(
        "Owned Alacritty receipt requires the collector's direct executable invocation and its launch marker",
      )
    }
    // Alacritty's identity is the measured executable and its own version output (40819).
    const { stdout: versionStdout } = run(executablePath, ["--version"], { timeoutMs: 5000 })
    const version = ALACRITTY_VERSION_PATTERN.exec(versionStdout.trim())?.[1]
    if (version !== intendedVersion) {
      throw new Error(
        `Measured Alacritty version ${JSON.stringify(versionStdout.trim())} differs from intended ${intendedVersion}`,
      )
    }
    assertOwnedTerminalWindow(window, daemonPid)
    if (realpathSync(window.executablePath) !== executablePath || JSON.stringify(measure()) !== JSON.stringify(first)) {
      throw new Error("Owned Alacritty bundle facts changed during receipt capture")
    }
    return {
      receipt: {
        bundlePath,
        ...first,
        executablePath,
        sourceArtifact: { path: executablePath, sha256: first.executableSha256 },
        argv,
        launchDeviation: `The collector directly launched Alacritty with ${MAC_ALACRITTY_LAUNCH_DEVIATION}.`,
      },
      trace: { ...ownerTrace, ...argvTrace, versionStdout },
    }
  }
  const observed = signature()
  if ("absent" in observed) {
    return {
      trace: {
        ...ownerTrace,
        argvAbsentReason: observed.absent,
        codesignDetailsRaw: observed.raw,
        codesignCommandsRaw: JSON.stringify(observed.commands),
      },
    }
  }
  assertOwnedTerminalWindow(window, daemonPid)
  const last = measure()
  const checked = signature()
  if (
    realpathSync(window.executablePath) !== executablePath ||
    JSON.stringify(last) !== JSON.stringify(first) ||
    "absent" in checked ||
    JSON.stringify(checked.codeSignature) !== JSON.stringify(observed.codeSignature)
  ) {
    throw new Error("Owned app bundle facts or signature changed during receipt capture")
  }
  return {
    receipt: {
      bundlePath,
      ...first,
      executablePath,
      sourceArtifact: { kind: "developer-id-signed-bundle", codeSignature: observed.codeSignature },
      ...(argv && { argv }),
    },
    trace: {
      ...ownerTrace,
      codesignDetailsRaw: observed.raw,
      codesignCommandsRaw: JSON.stringify(observed.commands),
      codesignRecheckCommandsRaw: JSON.stringify(checked.commands),
      ...argvTrace,
    },
  }
}

/** Run after private runId registration and /info verification, before the immutable raw write. */
export function captureTerminalAppReceipt(
  window: OwnedTerminalWindow,
  daemonPid: number,
  intendedVersion: string,
  invocation?: readonly string[],
): TerminalAppCapture {
  if (window.provider !== "terminal-app") return captureProcessBundle(window, daemonPid, intendedVersion, invocation)
  if (!Number.isSafeInteger(daemonPid) || daemonPid < 1) throw new Error("Invalid owned daemon PID")
  const daemonTtyRaw = run("ps", ["-p", String(daemonPid), "-o", "tty="]).stdout
  const daemonTty = tty(daemonTtyRaw)
  if (daemonTty !== tty(window.tty)) {
    throw new Error(`Owned daemon TTY ${daemonTty} differs from launched tab ${window.tty}`)
  }

  const first = runningTerminal()
  const bundlePath = realpathSync(first.app.bundlePath)
  const executablePath = realpathSync(first.app.executablePath)
  if (bundlePath !== "/System/Applications/Utilities/Terminal.app") {
    throw new Error(`Running Terminal bundle ${bundlePath} is not on the sealed macOS system volume`)
  }
  if (!executablePath.startsWith(`${bundlePath}/Contents/MacOS/`)) {
    throw new Error("Running Terminal executable is outside its resolved bundle")
  }
  const processPathRaw = run("ps", ["-p", String(first.app.pid), "-o", "comm="]).stdout.trim()
  if (realpathSync(processPathRaw) !== executablePath) {
    throw new Error("Running Terminal process executable changed after the initial lookup")
  }
  if (plist(bundlePath, "CFBundleIdentifier") !== "com.apple.Terminal") {
    throw new Error("Running bundle is not com.apple.Terminal")
  }
  const cfBundleShortVersionString = plist(bundlePath, "CFBundleShortVersionString")
  const cfBundleVersion = plist(bundlePath, "CFBundleVersion")
  if (cfBundleShortVersionString !== intendedVersion) {
    throw new Error(
      `Measured Terminal.app version ${cfBundleShortVersionString} differs from intended ${intendedVersion}`,
    )
  }
  const executableSha256 = createHash("sha256").update(readFileSync(executablePath)).digest("hex")

  run("codesign", ["--verify", "--strict", executablePath])
  const signature = run("codesign", ["-dv", "--verbose=4", executablePath])
  const details = `${signature.stdout}\n${signature.stderr}`
  const identifier = /^Identifier=(\S+)$/m.exec(details)?.[1]
  const cdHash = /^CDHash=([a-f\d]{40})$/im.exec(details)?.[1]?.toLowerCase()
  if (identifier !== "com.apple.Terminal" || !cdHash) {
    throw new Error("Terminal code signature identifier or CDHash is invalid")
  }

  const macOSBuild = run("sw_vers", ["-buildVersion"]).stdout.trim()
  if (!macOSBuild) throw new Error("Observed macOS build is empty")
  const diskutilInfo = run("diskutil", ["info", "/"]).stdout
  const snapshotUUID = field(diskutilInfo, "APFS Snapshot UUID")
  const snapshotName = field(diskutilInfo, "APFS Snapshot Name")
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(snapshotUUID)) throw new Error("Invalid APFS snapshot UUID")
  if (field(diskutilInfo, "Sealed") !== "Yes") throw new Error("Terminal system volume is not sealed")

  const last = runningTerminal()
  if (
    last.app.pid !== first.app.pid ||
    realpathSync(last.app.bundlePath) !== bundlePath ||
    realpathSync(last.app.executablePath) !== executablePath
  ) {
    throw new Error("Running Terminal PID or executable changed during receipt capture")
  }
  const receipt: AppLaunchReceipt = {
    bundlePath,
    cfBundleShortVersionString,
    cfBundleVersion,
    executablePath,
    executableSha256,
    sourceArtifact: {
      kind: "sealed-macos-system-volume",
      macOSBuild,
      snapshotUUID,
      snapshotName,
      sealed: true,
      codeSignature: { identifier, cdHash, strictVerified: true },
    },
  }
  return {
    receipt,
    trace: {
      windowId: window.windowId,
      tabTty: window.tty,
      daemonPid,
      daemonTty,
      daemonTtyRaw,
      argvAbsentReason: "AppleScript wrapper does not observe the Terminal.app invocation array",
      runningApplicationsRaw: first.raw,
      processPathRaw,
      codesignVerify: "exit 0",
      codesignDetailsRaw: details,
      diskutilInfoRaw: diskutilInfo,
      macOSBuild,
      stableRunningApplicationsRaw: last.raw,
    },
  }
}
