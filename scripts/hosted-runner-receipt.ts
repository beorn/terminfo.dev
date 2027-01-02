#!/usr/bin/env node
/** 27910: the one hosted receipt producer. Runs with Node's type stripping before checkout,
 * importing only the parser and Node built-ins. Later workflows add OS sources to the same owner. */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { sampleHostedIdentity, parseDisposableReceipt } from "../packages/terminfo.dev/src/disposable-receipt.ts"
import {
  ALACRITTY_VERSION_PATTERN,
  MAC_ALACRITTY_LAUNCH_DEVIATION,
  MAC_GHOSTTY_LAUNCH_DEVIATION,
  MAC_WARP_LAUNCH_DEVIATION,
  MAC_WARP_STOCK_HEADER_DEVIATION,
  MINTTY_VERSION_PATTERN,
  WINDOWS_MESA_RENDERER_DLLS,
  parseAppLaunchReceipt,
  transformInvocation,
} from "../packages/run-parser/src/app-launch.ts"

function required(key: string): string {
  const value = process.env[key]
  if (!value) throw new Error(`Hosted receipt requires environment ${key}; no value was provided`)
  return value
}

function decimal(key: string): string {
  const value = required(key)
  if (/[^0-9]/.test(value)) throw new Error(`Hosted receipt ${key} must contain decimal digits`)
  return value
}

/** Run a measuring command and return its raw stdout. A non-zero exit, a signal, or no output is
 * loud and named: the receipt never substitutes a declared, detected or assumed value (28216). */
function measured(label: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8" })
  const detail = result.error?.message ?? (result.stderr || "").trim()
  if (result.error || result.status !== 0) {
    throw new Error(
      `Hosted receipt appLaunch: ${label} failed (${command} exit ${String(result.status)}, signal ${String(result.signal)}): ${detail}`,
    )
  }
  if (!result.stdout.trim()) {
    throw new Error(`Hosted receipt appLaunch: ${label} produced no value (${command}); refusing to invent one`)
  }
  return result.stdout
}

/** sha256 of the exact bytes at `path`. A missing, unreadable or empty file refuses BY NAME: an
 * all-zero or absent digest is what a placeholder looks like, and 28240 refuses those downstream. */
function hashBytes(where: string, path: string): string {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (cause) {
    throw new Error(
      `Hosted receipt appLaunch: cannot read ${where} at ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
  if (bytes.length === 0) throw new Error(`Hosted receipt appLaunch: ${where} at ${path} is empty; no bytes to hash`)
  return createHash("sha256").update(bytes).digest("hex")
}

function plistValue(plistPath: string, key: string): string {
  return measured(`Info.plist ${key}`, "plutil", ["-extract", key, "raw", "-o", "-", plistPath]).trim()
}

/**
 * A job that fetched its own installer records the digests of what it downloaded beside the file, as
 * `<app>-installer.json` (`{app,url,expectedSha256,actualSha256}`). The receipt reads that record rather than
 * a Homebrew cache path such a job never asked Homebrew to make — Ghostty's Mac job failed on exactly that
 * path, while WezTerm's branch already read its record (#44173). Lives here, not in its own file, because every
 * job downloads this one script and adding another to a workflow's download list needs the App's workflows
 * permission, which it does not have.
 */
export function recordedInstaller(
  artifacts: string,
  app: string,
  archive: { matches: (name: string) => boolean; what: string },
): { path: string; sha256: string } {
  const recordPath = join(artifacts, `${app}-installer.json`)
  let record: { app?: unknown; actualSha256?: unknown }
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8")) as typeof record
  } catch (cause) {
    throw new Error(`Hosted receipt appLaunch: cannot read ${app}'s installer record ${recordPath}`, { cause })
  }
  if (record.app !== app || typeof record.actualSha256 !== "string") {
    throw new Error(
      `Hosted receipt appLaunch: ${app}'s installer record ${recordPath} does not name its app and digest; refusing by name`,
    )
  }
  const found = readdirSync(artifacts).filter(archive.matches)
  if (found.length !== 1) {
    throw new Error(
      `Hosted receipt appLaunch: ${artifacts} holds ${String(found.length)} files matching ${archive.what} for a job that recorded one download; refusing by name`,
    )
  }
  const path = join(artifacts, found[0]!)
  const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex")
  if (sha256 !== record.actualSha256) {
    throw new Error(
      `Hosted receipt appLaunch: the downloaded ${archive.what} at ${path} hashes to ${sha256}, not the recorded ${record.actualSha256}; refusing by name`,
    )
  }
  return { path, sha256 }
}

/** Terminal.app is an OS component, not something this job installed: its source artifact is the
 * sealed system volume's snapshot and code signature, measured exactly as the owned Terminal.app
 * route measured it (packages/admin/src/terminal-app-receipt.ts), never a path plus a placeholder. */
function measureSealedSystemVolume(bundlePath: string, executablePath: string): Record<string, unknown> {
  if (bundlePath !== "/System/Applications/Utilities/Terminal.app") {
    throw new Error(
      `Hosted receipt appLaunch: terminal-app resolved to ${bundlePath}, not the sealed macOS system volume; refusing by name`,
    )
  }
  const verify = spawnSync("codesign", ["--verify", "--strict", executablePath], { encoding: "utf8" })
  if (verify.error || verify.status !== 0) {
    throw new Error(
      `Hosted receipt appLaunch: codesign --verify --strict refused ${executablePath}: ${verify.error?.message ?? (verify.stderr || "").trim()}`,
    )
  }
  const signature = spawnSync("codesign", ["-dv", "--verbose=4", executablePath], { encoding: "utf8" })
  const details = `${signature.stdout}${signature.stderr}`
  const identifier = /^Identifier=(\S+)$/m.exec(details)?.[1]
  const cdHash = /^CDHash=([a-f\d]{40})$/im.exec(details)?.[1]?.toLowerCase()
  if (identifier !== "com.apple.Terminal" || !cdHash) {
    throw new Error(
      `Hosted receipt appLaunch: Terminal code signature identifier or CDHash is invalid (${JSON.stringify({ identifier, cdHash })}); refusing by name`,
    )
  }
  const macOSBuild = measured("sw_vers -buildVersion", "sw_vers", ["-buildVersion"]).trim()
  const diskutilInfo = measured("diskutil info /", "diskutil", ["info", "/"])
  const field = (name: string): string => {
    const match = new RegExp(`^\\s*${name}:\\s*(\\S+)\\s*$`, "m").exec(diskutilInfo)?.[1]
    if (!match) throw new Error(`Hosted receipt appLaunch: diskutil info / does not report ${name}; refusing by name`)
    return match
  }
  const snapshotUUID = field("APFS Snapshot UUID")
  const snapshotName = field("APFS Snapshot Name")
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(snapshotUUID)) {
    throw new Error(`Hosted receipt appLaunch: invalid APFS snapshot UUID ${JSON.stringify(snapshotUUID)}`)
  }
  if (field("Sealed") !== "Yes") throw new Error("Hosted receipt appLaunch: the Terminal system volume is not sealed")
  return {
    kind: "sealed-macos-system-volume",
    macOSBuild,
    snapshotUUID,
    snapshotName,
    sealed: true,
    codeSignature: { identifier, cdHash, strictVerified: true },
  }
}

/** The launch receipt for the app this job installed and launched. Every field is measured from the
 * bundle's own Info.plist, the executable's bytes, or the installer bytes this job installed; the
 * collector only copies the parsed block into origin.appLaunch (28216). */
function measureAppLaunch(): Record<string, unknown> {
  const appId = required("APP_ID")
  const bundlePath = realpathSync(required("APP_BUNDLE"))
  const plistPath = join(bundlePath, "Contents", "Info.plist")
  const cfBundleShortVersionString = plistValue(plistPath, "CFBundleShortVersionString")
  let executablePath: string
  try {
    executablePath = realpathSync(join(bundlePath, "Contents", "MacOS", plistValue(plistPath, "CFBundleExecutable")))
  } catch (cause) {
    throw new Error(
      `Hosted receipt appLaunch: cannot resolve the CFBundleExecutable of ${bundlePath}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
  if (!executablePath.startsWith(`${bundlePath}/Contents/MacOS/`)) {
    throw new Error(
      `Hosted receipt appLaunch: executable ${executablePath} is outside its resolved bundle ${bundlePath}`,
    )
  }
  let sourceArtifact: Record<string, unknown>
  if (appId === "terminal-app") {
    sourceArtifact = measureSealedSystemVolume(bundlePath, executablePath)
  } else if (appId === "iterm2") {
    const installerName = `iTerm2-${cfBundleShortVersionString.replaceAll(".", "_")}.zip`
    const installer = join(required("RUNNER_TEMP"), installerName)
    sourceArtifact = { path: installer, sha256: hashBytes(`the installed ${installerName}`, installer) }
  } else if (appId === "alacritty") {
    const installer = join(required("RUNNER_TEMP"), "Alacritty.dmg")
    sourceArtifact = { path: installer, sha256: hashBytes("the installed Alacritty.dmg", installer) }
  } else if (appId === "warp") {
    const installer = join(required("RUNNER_TEMP"), "Warp.dmg")
    sourceArtifact = { path: installer, sha256: hashBytes("the installed Warp.dmg", installer) }
  } else if (appId === "cmux") {
    const installer = join(required("RUNNER_TEMP"), "cmux.dmg")
    sourceArtifact = { path: installer, sha256: hashBytes("the installed cmux.dmg", installer) }
  } else if (appId === "cursor" || appId === "com.microsoft.VSCode") {
    // Cursor and VS Code install a .zip; Grok Build a universal .pkg.
    const temp = required("RUNNER_TEMP")
    const installerName = existsSync(join(temp, "editor-installer.pkg"))
      ? "editor-installer.pkg"
      : "editor-installer.zip"
    const installer = join(temp, installerName)
    sourceArtifact = { path: installer, sha256: hashBytes(`the installed ${installerName}`, installer) }
  } else if (appId === "wezterm") {
    // A job that fetched WezTerm's pinned ZIP itself records its app name and both digests, and leaves exactly one
    // WezTerm-macos archive beside the record; the cask cache path names a download such a job never asked Homebrew
    // to make. Otherwise the app came from the cask and its cache entry is the installer.
    const artifacts = join(required("RUNNER_TEMP"), "measurement-artifacts")
    if (existsSync(join(artifacts, "wezterm-installer.json"))) {
      sourceArtifact = recordedInstaller(artifacts, "wezterm", {
        matches: (name) => name.startsWith("WezTerm-macos-") && name.endsWith(".zip"),
        what: "WezTerm-macos archive",
      })
    } else {
      const installer = measured("brew --cache --cask wezterm", "brew", ["--cache", "--cask", "wezterm"]).trim()
      sourceArtifact = { path: installer, sha256: hashBytes("the cached wezterm cask installer", installer) }
    }
  } else if (appId === "ghostty") {
    // Ghostty's Mac job downloads Ghostty.dmg itself and writes ghostty-installer.json beside it, so the cask
    // cache path it used to read names a download that job never made (#44173: run mac6-51384572210). A job with
    // no record has no measured installer here and is refused by name, not pointed at a cache entry.
    sourceArtifact = recordedInstaller(join(required("RUNNER_TEMP"), "measurement-artifacts"), "ghostty", {
      matches: (name) => name === "Ghostty.dmg",
      what: "Ghostty.dmg",
    })
  } else {
    throw new Error(
      `Hosted receipt appLaunch: no measured source-artifact route for APP_ID=${JSON.stringify(appId)}; name the installer it was installed from`,
    )
  }
  return {
    bundlePath,
    cfBundleShortVersionString,
    cfBundleVersion: plistValue(plistPath, "CFBundleVersion"),
    executablePath,
    executableSha256: hashBytes(`the ${appId} executable`, executablePath),
    sourceArtifact,
  }
}

/**
 * 33000: Mac Warp's launch deviation, stated only when this job's own preference step recorded SnackbarEnabled
 * read back as the string false. The step writes its record on every Warp launch, so a missing, unprepared or
 * unconfirmed record refuses the receipt by name instead of publishing a run without its deviation.
 */
function warpLaunchDeviation(setupPath: string): string {
  let setup: {
    prepared?: unknown
    commands?: Array<{ label?: unknown; status?: unknown; stdout?: unknown }>
    snackbar?: { mode?: unknown; written?: unknown; absent?: unknown }
  }
  try {
    setup = JSON.parse(readFileSync(setupPath, "utf8")) as typeof setup
  } catch (cause) {
    throw new Error(`Hosted receipt appLaunch: cannot read Warp's preference record ${setupPath}`, { cause })
  }
  if (setup.prepared !== true) {
    throw new Error(`Hosted receipt appLaunch: Warp's preference record ${setupPath} is not prepared`)
  }
  // #34899: the block-chrome run leaves SnackbarEnabled at stock and writes nothing, so its record states that mode
  // and the receipt names the different deviation. A stock record that claims a write, or carries no read of the
  // prior setting, refuses by name rather than publishing a run whose chrome custody is unknown.
  if (setup.snackbar !== undefined) {
    if (setup.snackbar.mode === "stock") {
      if (setup.snackbar.written !== false) {
        throw new Error(
          `Hosted receipt appLaunch: Warp's preference record ${setupPath} names an unknown snackbar mode`,
        )
      }
      const prior = Array.isArray(setup.commands)
        ? setup.commands.find((command) => command.label === "snackbar-before")
        : undefined
      if (!prior || (prior.status !== 0 && prior.status !== 1)) {
        throw new Error(
          `Hosted receipt appLaunch: Warp's preference record ${setupPath} does not read SnackbarEnabled before the launch`,
        )
      }
      return MAC_WARP_STOCK_HEADER_DEVIATION
    }
    // #34899: the header-off record now names its own mode instead of relying on the field's absence. It must
    // confirm the write it claims; the readback below then proves the value the run actually launched with.
    if (setup.snackbar.mode === "hidden") {
      if (setup.snackbar.written !== true) {
        throw new Error(
          `Hosted receipt appLaunch: Warp's preference record ${setupPath} says the sticky header was hidden but confirms no write`,
        )
      }
      // The stock branch already refuses a record that cannot say what it overwrote; so does this one.
      if (typeof setup.snackbar.absent !== "boolean") {
        throw new Error(
          `Hosted receipt appLaunch: Warp's preference record ${setupPath} says the sticky header was hidden but does not record whether SnackbarEnabled existed before`,
        )
      }
    } else {
      throw new Error(`Hosted receipt appLaunch: Warp's preference record ${setupPath} names an unknown snackbar mode`)
    }
  }
  const readback = Array.isArray(setup.commands)
    ? setup.commands.find((command) => command.label === "snackbar-readback")
    : undefined
  if (!readback || readback.status !== 0 || typeof readback.stdout !== "string" || readback.stdout.trim() !== "false") {
    throw new Error(
      `Hosted receipt appLaunch: Warp's preference record ${setupPath} does not show SnackbarEnabled read back as false`,
    )
  }
  return MAC_WARP_LAUNCH_DEVIATION
}

/** Measure an executable's version on Windows from its own `--version` output (Alacritty, mintty).
 * Refuses loudly on nonzero exit, signal termination, timeout, empty output, or no regex match, and logs raw stdout to stderr. */
function measureWindowsCliVersion(label: string, executablePath: string, pattern: RegExp): string {
  const result = spawnSync(executablePath, ["--version"], { encoding: "utf8", timeout: 3_000, windowsHide: true })
  const rawStdout = result.stdout ?? ""
  const rawStderr = result.stderr ?? ""
  process.stderr.write(
    `${label} --version stdout (${Buffer.byteLength(rawStdout)} bytes): ${JSON.stringify(rawStdout)}\n`,
  )
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    throw new Error(`Hosted receipt appLaunch: ${label} --version timed out at ${executablePath}`)
  }
  if (result.signal) {
    throw new Error(
      `Hosted receipt appLaunch: ${label} --version terminated by signal ${result.signal} (${executablePath})`,
    )
  }
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? rawStderr.trim()
    throw new Error(
      `Hosted receipt appLaunch: ${label} --version failed (${executablePath} exit ${String(result.status)}): ${detail}`,
    )
  }
  if (!rawStdout.trim()) {
    throw new Error(`Hosted receipt appLaunch: ${label} --version produced empty output (${executablePath})`)
  }
  const match = pattern.exec(rawStdout.trim())
  if (!match?.[1]) {
    throw new Error(
      `Hosted receipt appLaunch: ${label} --version output did not match version regex (${executablePath}): ${JSON.stringify(rawStdout)}`,
    )
  }
  return match[1]
}

/** Measure the portable app process and the artifact this job retained, through the existing apparatus. */
function measureWindowsAppLaunch() {
  const appId = required("APP_ID")
  required("APP_EXECUTABLE")
  required("APP_SOURCE_ARTIFACT")
  let value: unknown
  if (appId === "windows-terminal" || appId === "wezterm") {
    const expectedExecutable = appId === "windows-terminal" ? "WindowsTerminal.exe" : "wezterm-gui.exe"
    const script = `$ErrorActionPreference = 'Stop'
$expected = Get-Item -LiteralPath $env:APP_EXECUTABLE
if ($expected.PSIsContainer -or $expected.Name -cne '${expectedExecutable}') { throw 'APP_EXECUTABLE must name ${expectedExecutable}' }
$processes = @(Get-CimInstance Win32_Process -Filter "Name='${expectedExecutable}'" | Where-Object { $_.ExecutablePath -ieq $expected.FullName })
if ($processes.Count -ne 1) { throw "Expected exactly one launched ${expectedExecutable} at $($expected.FullName); found $($processes.Count)" }
$executable = Get-Item -LiteralPath $processes[0].ExecutablePath
$zip = Get-Item -LiteralPath $env:APP_SOURCE_ARTIFACT
if ($zip.PSIsContainer -or $zip.Extension -ine '.zip' -or $zip.Length -eq 0 -or $executable.Length -eq 0) { throw 'Windows executable and retained portable ZIP must be nonempty files' }
$productVersion = $executable.VersionInfo.ProductVersion
if ([string]::IsNullOrWhiteSpace($productVersion)) { throw "No measured ProductVersion on $($executable.FullName)" }
[ordered]@{
  platform = 'win32'
  executablePath = $executable.FullName
  productVersion = $productVersion
  executableSha256 = (Get-FileHash -LiteralPath $executable.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  sourceArtifact = @{ kind = 'portable-zip'; path = $zip.FullName; sha256 = (Get-FileHash -LiteralPath $zip.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
} | ConvertTo-Json -Compress -Depth 4`
    value = JSON.parse(
      measured(`launched ${expectedExecutable} version and retained ZIP bytes`, "powershell.exe", [
        "-NoProfile",
        "-Command",
        script,
      ]),
    )
  } else if (appId === "alacritty") {
    required("MESA_UPSTREAM")
    required("MESA_VERSION")
    required("MESA_ARCHIVE_PATH")
    const script = `$ErrorActionPreference = 'Stop'
$expected = Get-Item -LiteralPath $env:APP_EXECUTABLE
if ($expected.PSIsContainer -or $expected.Name -ine 'alacritty.exe') { throw 'APP_EXECUTABLE must name alacritty.exe' }
$processes = @(Get-CimInstance Win32_Process -Filter "Name='alacritty.exe'" | Where-Object { $_.ExecutablePath -ieq $expected.FullName })
if ($processes.Count -ne 1) { throw "Expected exactly one launched alacritty.exe at $($expected.FullName); found $($processes.Count)" }
$executable = Get-Item -LiteralPath $processes[0].ExecutablePath
$sourceExe = Get-Item -LiteralPath $env:APP_SOURCE_ARTIFACT
if ($sourceExe.PSIsContainer -or $sourceExe.Extension -ine '.exe' -or $sourceExe.Length -eq 0 -or $executable.Length -eq 0) { throw 'Alacritty executable and retained portable EXE must be nonempty files' }
$mesaArchive = Get-Item -LiteralPath $env:MESA_ARCHIVE_PATH
if ($mesaArchive.PSIsContainer -or $mesaArchive.Length -eq 0) { throw 'Mesa renderer archive must be a nonempty file' }
$dllFiles = @(Get-ChildItem -LiteralPath $executable.DirectoryName -Filter '*.dll' -File | Sort-Object Name)
${WINDOWS_MESA_RENDERER_DLLS.map((dll) => `if ($dllFiles.Count -eq 0 -or -not ($dllFiles | Where-Object { $_.Name -ieq '${dll}' })) { throw "Expected ${dll} beside $($executable.FullName)" }`).join("\n")}
$dlls = @($dllFiles | ForEach-Object {
  [ordered]@{
    name = $_.Name
    path = $_.FullName
    sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
})
[ordered]@{
  platform = 'win32'
  executablePath = $executable.FullName
  executableSha256 = (Get-FileHash -LiteralPath $executable.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  sourceArtifact = @{ kind = 'portable-exe'; path = $sourceExe.FullName; sha256 = (Get-FileHash -LiteralPath $sourceExe.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
  mesaRenderer = [ordered]@{
    upstream = $env:MESA_UPSTREAM
    version = $env:MESA_VERSION
    archivePath = $mesaArchive.FullName
    archiveSha256 = (Get-FileHash -LiteralPath $mesaArchive.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    dlls = $dlls
  }
} | ConvertTo-Json -Compress -Depth 6`
    const measuredLaunch = JSON.parse(
      measured("launched alacritty.exe, retained portable EXE, and Mesa3D DLL bytes", "powershell.exe", [
        "-NoProfile",
        "-Command",
        script,
      ]),
    ) as Record<string, unknown>
    if (typeof measuredLaunch.executablePath !== "string") {
      throw new Error("Hosted receipt appLaunch: powershell measurement returned no executablePath")
    }
    const productVersion = measureWindowsCliVersion(
      "alacritty",
      measuredLaunch.executablePath,
      ALACRITTY_VERSION_PATTERN,
    )
    value = { ...measuredLaunch, productVersion }
  } else if (appId === "conhost" || appId === "mintty") {
    required("ImageOS")
    required("ImageVersion")
    const expectedExecutable = appId === "conhost" ? "conhost.exe" : "mintty.exe"
    if (appId === "conhost") required("APP_LAUNCH_COMMAND")
    const findProcessBlock =
      appId === "conhost"
        ? `$all = @(Get-CimInstance Win32_Process)
$byPid = @{}
foreach ($p in $all) { $byPid[[int]$p.ProcessId] = $p }
$shells = @($all | Where-Object { $_.Name -ieq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($env:APP_LAUNCH_COMMAND, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($shells.Count -ne 1) { throw "Expected exactly one launched powershell.exe for $($env:APP_LAUNCH_COMMAND); found $($shells.Count)" }
$processes = @()
$chain = @()
$cur = $shells[0]
$seen = @{}
while ($cur -and -not $seen.ContainsKey([int]$cur.ProcessId)) {
  $seen[[int]$cur.ProcessId] = $true
  $chain += "$($cur.ProcessId):$($cur.Name)(ppid=$($cur.ParentProcessId))"
  if ($cur.Name -ieq 'conhost.exe' -and $cur.ExecutablePath -ieq $expected.FullName) { $processes += $cur }
  $cur = $byPid[[int]$cur.ParentProcessId]
}
if ($processes.Count -ne 1) { throw "Expected exactly one launched conhost.exe at $($expected.FullName); found $($processes.Count); shell ancestry: $($chain -join ' <- ')" }`
        : `$allMintty = @(Get-CimInstance Win32_Process -Filter "Name='mintty.exe'" | Where-Object { $_.ExecutablePath -ieq $expected.FullName })
$minttyPids = @{}
foreach ($p in $allMintty) { $minttyPids[[int]$p.ProcessId] = $true }
$processes = @($allMintty | Where-Object { -not $minttyPids.ContainsKey([int]$_.ParentProcessId) })
if ($processes.Count -ne 1) {
  $detail = ($allMintty | ForEach-Object { "$($_.ProcessId)(ppid=$($_.ParentProcessId)):$($_.CommandLine)" }) -join '; '
  throw "Expected exactly one top-level launched mintty.exe at $($expected.FullName); found $($processes.Count) top-level of $($allMintty.Count) total [$detail]"
}`
    const versionBlock =
      appId === "conhost"
        ? `$productVersion = $executable.VersionInfo.ProductVersion
if ([string]::IsNullOrWhiteSpace($productVersion)) { throw "No measured ProductVersion on $($executable.FullName)" }
`
        : ""
    const versionField = appId === "conhost" ? "  productVersion = $productVersion\n" : ""
    const script = `$ErrorActionPreference = 'Stop'
$expected = Get-Item -LiteralPath $env:APP_EXECUTABLE
if ($expected.PSIsContainer -or $expected.Name -ine '${expectedExecutable}') { throw 'APP_EXECUTABLE must name ${expectedExecutable}' }
${findProcessBlock}
$executable = Get-Item -LiteralPath $processes[0].ExecutablePath
$sourceExe = Get-Item -LiteralPath $env:APP_SOURCE_ARTIFACT
if ($sourceExe.PSIsContainer -or $sourceExe.FullName -ine $executable.FullName -or $executable.Length -eq 0) { throw 'Preinstalled Windows executable must match APP_SOURCE_ARTIFACT and be nonempty' }
${versionBlock}$exeSha = (Get-FileHash -LiteralPath $executable.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
[ordered]@{
  platform = 'win32'
  executablePath = $executable.FullName
${versionField}  executableSha256 = $exeSha
  sourceArtifact = [ordered]@{
    kind = 'preinstalled-exe'
    path = $sourceExe.FullName
    sha256 = $exeSha
    imageOS = $env:ImageOS
    imageVersion = $env:ImageVersion
  }
} | ConvertTo-Json -Compress -Depth 4`
    const measuredLaunch = JSON.parse(
      measured(`launched preinstalled ${expectedExecutable} bytes and runner image`, "powershell.exe", [
        "-NoProfile",
        "-Command",
        script,
      ]),
    ) as Record<string, unknown>
    if (appId === "mintty") {
      if (typeof measuredLaunch.executablePath !== "string") {
        throw new Error("Hosted receipt appLaunch: powershell measurement returned no executablePath")
      }
      const productVersion = measureWindowsCliVersion("mintty", measuredLaunch.executablePath, MINTTY_VERSION_PATTERN)
      value = { ...measuredLaunch, productVersion }
    } else {
      value = measuredLaunch
    }
  } else {
    throw new Error(
      `Hosted Windows receipt requires APP_ID=windows-terminal, alacritty, wezterm, conhost, or mintty; received ${JSON.stringify(appId)}`,
    )
  }
  const receipt = parseAppLaunchReceipt(value, "collector", "term", "Hosted Windows launch measurement")
  if (receipt?.platform !== "win32") throw new Error("Hosted Windows launch measurement has no win32 receipt")
  return receipt
}

/** The jobs API registers a job's runner name slightly after the job starts. One bounded re-observe
 * closes that race: a COMPLETE scan that matches nothing is re-read while the attempt's window lasts.
 * A transient failure — the API unreachable, HTTP 5xx/429, or a full scan that still matched nothing —
 * retries with a FRESH window under the attempt cap, because a one-off Actions outage must not void a
 * whole measurement run (30321). Everything non-transient — a malformed body, an unreadable id, more
 * than one match, a 4xx other than 429 — refuses at once, unchanged. No assumed identity, no fallback. */
const JOBS_LOOKUP_BUDGET_MS = 30_000
const JOBS_LOOKUP_RESCAN_MS = 1_000
const JOBS_LOOKUP_ATTEMPTS = 3
const JOBS_LOOKUP_RETRY_MS = 2_000

interface JobsLookup {
  jobId: number
  scans: number
  pages: number
  attempts: number
}

/** A failure the lookup may retry with a fresh window. Everything else throws a plain Error and ends
 * the lookup at once, so an ambiguity or an unsafe id is never laundered into a retry. */
class TransientJobsLookup extends Error {
  readonly status: number | null

  constructor(reason: string, status: number | null = null) {
    super(reason)
    this.name = "TransientJobsLookup"
    this.status = status
  }
}

async function lookupJobId(input: { endpoint: string; name: string; token: string }): Promise<JobsLookup> {
  // performance.now() never steps with the wall clock, so an NTP correction or a VM suspend/resume
  // cannot stretch or collapse any attempt's window.
  const overallStarted = performance.now()
  let scans = 0
  let pages = 0
  let attempts = 0
  let lastStatus: number | null = null
  let lastFailure = "no attempt ran"

  for (attempts = 1; attempts <= JOBS_LOOKUP_ATTEMPTS; attempts += 1) {
    // Every attempt gets its own window: a retry never inherits an expired remainder.
    const ended = performance.now() + JOBS_LOOKUP_BUDGET_MS
    const remaining = (): number => ended - performance.now()
    const counts: number[] = []
    const diagnose = (reason: string, count = counts.at(-1) ?? 0): Error =>
      new Error(
        `Hosted receipt requires exactly one jobs-API RUNNER_NAME match for ${JSON.stringify(input.name)} at ${input.endpoint}; found ${count} (${reason}; attempt ${attempts} of ${JOBS_LOOKUP_ATTEMPTS}, scans ${scans}, pages ${pages}, elapsed ${Math.round(performance.now() - overallStarted)}ms, match counts ${JSON.stringify(counts)}); refusing to guess the job id`,
      )
    try {
      for (;;) {
        scans += 1
        pages = 0
        const ids: number[] = []
        for (let page = 1; ; page += 1) {
          // AbortSignal.timeout requires an integer delay and refuses a fractional one, so the monotonic
          // remainder is rounded UP: never shorter than the window left, and never passed as a fraction.
          const budget = Math.ceil(remaining())
          if (budget <= 0) {
            throw new TransientJobsLookup(
              ids.length === 1
                ? "the window expired before the scan could confirm its one match"
                : "the window expired and the runner name never appeared in the jobs API",
              lastStatus,
            )
          }
          pages += 1
          const url = `${input.endpoint}?per_page=100&page=${page}`
          let response: Response
          try {
            response = await fetch(url, {
              headers: { Authorization: `Bearer ${input.token}`, Accept: "application/vnd.github+json" },
              signal: AbortSignal.timeout(budget),
            })
          } catch (cause) {
            throw new TransientJobsLookup(
              `jobs API ${url} could not be read within the remaining ${budget}ms of this ${JOBS_LOOKUP_BUDGET_MS}ms window (${cause instanceof Error ? cause.message : String(cause)})`,
              lastStatus,
            )
          }
          lastStatus = response.status
          if (!response.ok) {
            const detail = `jobs API ${url} returned HTTP ${response.status}`
            // A 5xx or an explicit rate limit is the API's own transient state; any other non-2xx is
            // this request's permanent refusal and is never retried.
            if (response.status === 429 || response.status >= 500) {
              throw new TransientJobsLookup(detail, response.status)
            }
            throw new Error(`Hosted receipt ${detail}; no numeric job id can be measured`)
          }
          let body: { jobs?: unknown }
          try {
            body = (await response.json()) as { jobs?: unknown }
          } catch (cause) {
            throw new Error(
              `Hosted receipt jobs API ${url} returned a body that is not JSON (${cause instanceof Error ? cause.message : String(cause)})`,
            )
          }
          if (!Array.isArray(body.jobs)) throw new Error(`Hosted receipt jobs API ${url} returned no jobs array`)
          for (const job of body.jobs as Array<{ runner_name?: unknown; id?: unknown }>) {
            if (job.runner_name !== input.name) continue
            if (typeof job.id !== "number" || !Number.isSafeInteger(job.id) || job.id < 0) {
              throw new Error(
                `Hosted receipt jobs API ${url}: matching RUNNER_NAME has no safe numeric id; GITHUB_JOB is a YAML key`,
              )
            }
            ids.push(job.id)
            // The approved rule is IMMEDIATE refusal: a second safe match is already ambiguity, so no
            // further page is requested and no further scan happens. Waiting for the walk to finish
            // would spend more of the window to learn something this page already proved.
            if (ids.length > 1) throw diagnose("several live jobs claim this runner name", ids.length)
          }
          if (body.jobs.length < 100) break
        }
        counts.push(ids.length)
        if (ids.length > 1) throw diagnose("several live jobs claim this runner name")
        const [onlyJobId] = ids
        if (onlyJobId !== undefined) return { jobId: onlyJobId, scans, pages, attempts }
        const wait = Math.min(JOBS_LOOKUP_RESCAN_MS, Math.ceil(remaining()))
        if (wait <= 0) throw new TransientJobsLookup("the runner name never appeared in the jobs API", lastStatus)
        await new Promise<void>((resolve) => {
          setTimeout(resolve, wait)
        })
      }
    } catch (cause) {
      if (!(cause instanceof TransientJobsLookup)) throw cause
      lastStatus = cause.status ?? lastStatus
      lastFailure = cause.message
      if (attempts >= JOBS_LOOKUP_ATTEMPTS) break
      await new Promise<void>((resolve) => {
        setTimeout(resolve, JOBS_LOOKUP_RETRY_MS)
      })
    }
  }
  throw new Error(
    `Hosted receipt jobs API lookup for ${JSON.stringify(input.name)} at ${input.endpoint} failed after ${attempts} attempt(s) (cap ${JOBS_LOOKUP_ATTEMPTS}) of ${JOBS_LOOKUP_BUDGET_MS}ms each, total bound ${JOBS_LOOKUP_ATTEMPTS * JOBS_LOOKUP_BUDGET_MS}ms; last HTTP status ${lastStatus === null ? "none" : String(lastStatus)}; elapsed ${Math.round(performance.now() - overallStarted)}ms; last failure: ${lastFailure}; no numeric job id can be measured`,
  )
}

async function context(mode: "start" | "emit") {
  const repository = required("GITHUB_REPOSITORY")
  const githubRunId = decimal("GITHUB_RUN_ID")
  const githubRunAttempt = decimal("GITHUB_RUN_ATTEMPT")
  const name = required("RUNNER_NAME")
  const endpoint = `${required("GITHUB_API_URL")}/repos/${repository}/actions/runs/${githubRunId}/attempts/${githubRunAttempt}/jobs`
  const token = required("GH_TOKEN")
  const { jobId, attempts } = await lookupJobId({ endpoint, name, token })
  // The run's own log and, when GitHub supplies one, the step output say how many attempts the lookup
  // spent, so a slow bootstrap is attributable to the API rather than to the measurement (30321).
  process.stdout.write(`hosted receipt jobs-API lookup: ${attempts} attempt(s) of cap ${JOBS_LOOKUP_ATTEMPTS}\n`)
  if (mode === "start" && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `jobs-api-attempts=${attempts}\n`)
  }
  return {
    job: {
      repository,
      workflow: required("GITHUB_WORKFLOW"),
      workflowRef: required("GITHUB_WORKFLOW_REF"),
      githubRunId,
      githubRunAttempt,
      job: required("GITHUB_JOB"),
      jobId: String(jobId),
    },
    runner: {
      environment: required("RUNNER_ENVIRONMENT"),
      name,
      os: required("RUNNER_OS"),
      arch: required("RUNNER_ARCH"),
      imageOS: required("ImageOS"),
      imageVersion: required("ImageVersion"),
      trackingId: required("RUNNER_TRACKING_ID"),
    },
  }
}

/**
 * The receipt's run id, from the job identity alone, so the launch step can name it before the receipt exists
 * (32555: the TERM_FEATURES clean-launch marker must equal the run id the receipt later carries).
 */
function hostedRunId(job: {
  repository: string
  githubRunId: string
  githubRunAttempt: string
  jobId: string
}): string {
  return createHash("sha256")
    .update(["github-hosted-runner", job.repository, job.githubRunId, job.githubRunAttempt, job.jobId].join("\n"))
    .digest("hex")
    .slice(0, 32)
}

async function main(): Promise<void> {
  const [mode, startPath, receiptPath, extra] = process.argv.slice(2)
  if (mode === "--app-argv") {
    if (startPath !== undefined) {
      throw new Error("Usage: hosted-runner-receipt.ts --app-argv < NUL-separated invocation")
    }
    const input = readFileSync(0, "utf8")
    const argv = input.length === 0 ? [] : input.split("\0")
    if (argv.at(-1) === "") argv.pop()
    process.stdout.write(JSON.stringify(transformInvocation(argv)) + "\n")
    return
  }
  if (mode === "run-id") {
    // 32555 (@cto c8b7704b): the launch helper reads the id from the job-start sample; no API call, no write.
    if (!startPath || !isAbsolute(startPath) || receiptPath !== undefined) {
      throw new Error("Usage: hosted-runner-receipt.ts run-id <absolute-start.json>")
    }
    let sample: { phase?: string; job?: Parameters<typeof hostedRunId>[0] }
    try {
      sample = JSON.parse(readFileSync(startPath, "utf8")) as typeof sample
    } catch (cause) {
      throw new Error(`Hosted receipt cannot read job-start sample ${startPath} for the launch run id`, { cause })
    }
    const job = sample.job
    if (
      sample.phase !== "job-start" ||
      !job ||
      ![job.repository, job.githubRunId, job.githubRunAttempt, job.jobId].every(
        (v) => typeof v === "string" && v.length > 0,
      )
    ) {
      throw new Error(`Hosted receipt job-start sample ${startPath} has no complete job identity; no launch run id`)
    }
    process.stdout.write(hostedRunId(job) + "\n")
    return
  }
  if ((mode !== "start" && mode !== "emit") || !startPath || (mode === "emit" ? !receiptPath : receiptPath) || extra) {
    throw new Error(
      "Usage: hosted-runner-receipt.ts start <absolute-start.json> | emit <absolute-start.json> <absolute-host-measured.json> | run-id <absolute-start.json>",
    )
  }
  if (!isAbsolute(startPath) || (receiptPath && !isAbsolute(receiptPath))) {
    throw new Error("Hosted receipt output paths must be absolute")
  }
  if (required("RUNNER_ENVIRONMENT") !== "github-hosted") {
    throw new Error("Hosted receipt requires RUNNER_ENVIRONMENT=github-hosted; never assumed")
  }
  // Sampling precedes API lookup/setup. No raw source value leaves this function.
  const identity = sampleHostedIdentity(required)
  const current = await context(mode)
  if (mode === "start") {
    mkdirSync(dirname(startPath), { recursive: true })
    writeFileSync(startPath, JSON.stringify({ phase: "job-start", ...current, identity }) + "\n", {
      flag: "wx",
      mode: 0o600,
    })
    return
  }
  let first: Awaited<ReturnType<typeof context>> & { phase: string; identity: Record<string, string> }
  try {
    first = JSON.parse(readFileSync(startPath, "utf8")) as typeof first
  } catch (cause) {
    throw new Error(
      `Hosted receipt cannot read job-start sample ${startPath}; sample in the first job step before collecting`,
      { cause },
    )
  }
  if (
    !first ||
    first.phase !== "job-start" ||
    JSON.stringify(first.job) !== JSON.stringify(current.job) ||
    JSON.stringify(first.runner) !== JSON.stringify(current.runner)
  ) {
    throw new Error(
      `Hosted receipt job-start sample ${startPath} does not describe this job/runner; refuse the handoff`,
    )
  }
  const runId = hostedRunId(current.job)
  // Both hosted app routes measure their launch; a declared installation version is never evidence.
  const os = required("RUNNER_OS")
  let appLaunch = os === "macOS" ? measureAppLaunch() : os === "Windows" ? measureWindowsAppLaunch() : undefined
  const appId = os === "Linux" ? undefined : required("APP_ID")
  if (!receiptPath) throw new Error("Hosted receipt emit requires its explicit receipt path")
  const direct =
    appId !== undefined &&
    ((os === "macOS" && ["ghostty", "wezterm", "alacritty"].includes(appId)) ||
      (os === "Windows" && ["windows-terminal", "wezterm", "alacritty", "conhost", "mintty"].includes(appId)))
  if (direct) {
    // The workflow has already transformed this exact launch array before its first disk write.
    // Read only this handoff; never reconstruct argv from a process command line or another recipe.
    const handoff = join(dirname(receiptPath), "app-argv.json")
    let argv: unknown
    try {
      argv = JSON.parse(readFileSync(handoff, "utf8"))
    } catch (cause) {
      throw new Error(`Hosted receipt cannot read transformed invocation handoff ${handoff}`, { cause })
    }
    if (!Array.isArray(argv)) throw new Error(`Hosted receipt invocation handoff ${handoff} must contain an array`)
    // Describe the approved GUI override only when this recorded invocation actually carries it.
    const alacrittyFlags =
      os === "macOS" && appId === "alacritty" ? (argv[1] === "-vv" ? argv.slice(2) : argv.slice(1)) : []
    const paddedAlacritty =
      os === "macOS" &&
      appId === "alacritty" &&
      ["-o", "window.padding.x=1", "-o", "window.padding.y=1", "-e"].every(
        (argument, index) => alacrittyFlags[index] === argument,
      )
    const noScrollbarGhostty = os === "macOS" && appId === "ghostty" && argv.slice(1).includes("--scrollbar=never")
    const launchDeviation = paddedAlacritty
      ? MAC_ALACRITTY_LAUNCH_DEVIATION
      : noScrollbarGhostty
        ? MAC_GHOSTTY_LAUNCH_DEVIATION
        : undefined
    appLaunch = parseAppLaunchReceipt(
      { ...appLaunch, argv, ...(launchDeviation !== undefined && { launchDeviation }) },
      "collector",
      "term",
      handoff,
    )
  } else {
    process.stderr.write(
      `appLaunch argv absent: ${os === "Linux" ? "Linux has no app launch receipt" : `${appId} is a wrapper or an unpromoted hosted launch route`}\n`,
    )
    if (os === "macOS" && appId === "warp" && appLaunch) {
      appLaunch = {
        ...appLaunch,
        launchDeviation: warpLaunchDeviation(join(dirname(receiptPath), "warp-onboarding-setup.json")),
      }
    }
  }
  const bytes =
    JSON.stringify(
      {
        schemaVersion: 1,
        kind: "github-hosted-runner",
        runId,
        collectedAt: new Date().toISOString(),
        ...current,
        vm: { identityAtJobStart: first.identity, identityAtCollection: identity },
        ...(appLaunch && { appLaunch }),
      },
      null,
      2,
    ) + "\n"
  mkdirSync(dirname(receiptPath), { recursive: true })
  writeFileSync(receiptPath, bytes, { flag: "wx", mode: 0o444 })
  // Write THEN parse the exact persisted bytes. Shell callers must stop on any parser failure.
  parseDisposableReceipt(readFileSync(receiptPath, "utf8"))
}

// Run only when the job invokes this file. The test imports `recordedInstaller` from here, and an import that
// started the receipt would fail on the environment it does not have.
// realpathSync, not resolve: Node builds import.meta.url from the real path, so a folder above the script that is a
// link would otherwise make this false and the receipt would do nothing, print nothing and exit 0.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
if (invokedDirectly) {
  await main().catch((cause: unknown) => {
    process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`)
    process.exitCode = 1
  })
}
