import { createHash, randomUUID } from "node:crypto"
import { execFileSync, spawn } from "node:child_process"
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { prepareCliLaunch } from "./app.ts"
import { tabbyQualificationProfile } from "./windows-tabby-profile.ts"
import { createProbeRun } from "../../terminfo.dev/src/daemon-client.ts"
import { decodeRetainedPngBytes } from "../../terminfo.dev/src/retained-png.ts"
import {
  queryWindowsProcessExecutablePath,
  readWindowsProcessTable,
  windowsProcessAncestry,
} from "../../terminfo.dev/src/windows-process-ancestry.ts"
import { loadWin32InputOs } from "../../terminfo.dev/src/windows-user32.ts"

const colors = { before: [163, 35, 84], after: [24, 136, 71] } as const
const requiredPixels = 256
type AppId = "vscode" | "tabby" | "conemu"
type MarkerReceipt = {
  runId: string
  pid: number
  phase: string
  conemu?: { ansi: string; guiPid: string; hwnd: string; serverPid: string }
}
type Run = ReturnType<typeof createProbeRun>
async function readReceipt<T>(path: string, timeout: number, check?: () => void): Promise<T> {
  const deadline = Date.now() + timeout
  do {
    check?.()
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as T
    await sleep(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${path}`)
}

function matchingPixels(
  pixels: Uint8Array,
  color: readonly [number, number, number],
  accepts: (index: number) => boolean = () => true,
): number {
  const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  let count = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (hasColor(view, i, color) && accepts(i)) count++
  }
  return count
}

function hasColor(view: DataView, index: number, [r, g, b]: readonly [number, number, number]): boolean {
  return (
    Math.abs(view.getUint8(index) - r) <= 2 &&
    Math.abs(view.getUint8(index + 1) - g) <= 2 &&
    Math.abs(view.getUint8(index + 2) - b) <= 2
  )
}

function prepareVsCode(run: Run) {
  const prepared = prepareCliLaunch("com.microsoft.VSCode", run)
  const settingsPath = join(prepared.marker.value, "User", "settings.json")
  const settings: unknown = JSON.parse(readFileSync(settingsPath, "utf8"))
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    throw new Error("The private VS Code fixture settings must be an object")
  }
  writeFileSync(
    settingsPath,
    JSON.stringify({
      ...settings,
      "terminal.integrated.gpuAcceleration": "off",
      "terminal.integrated.shellIntegration.enabled": false,
      "workbench.colorCustomizations": {
        "terminal.ansiMagenta": "#a32354",
        "terminal.ansiGreen": "#188847",
      },
    }),
  )
  return prepared
}

function prepareTabby(run: Run, executable: string, powerShell: string) {
  // The portable release selects this adjacent directory for its private Electron data.
  const directory = join(dirname(executable), "data")
  mkdirSync(directory)
  const config = tabbyQualificationProfile(run, powerShell)
  // Tabby reads YAML. A JSON document is valid YAML and preserves Windows paths verbatim.
  writeFileSync(join(directory, "config.yaml"), JSON.stringify(config, null, 2), { flag: "wx" })
  return { args: ["open", run.directory], env: process.env }
}

function prepareConEmu(run: Run, powerShell: string) {
  return {
    args: [
      "-basic",
      "-nosingle",
      "-noupdate",
      "-run",
      powerShell,
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      run.scriptPath,
    ],
    env: {
      ...process.env,
      TERMINFO_RUN_ID: run.id,
      TERMINFO_EDITOR_RUN_DIRECTORY: run.directory,
      TERMINFO_QUALIFICATION_APP: "conemu",
    },
  }
}

async function qualify(appId: AppId, executable: string, out: string): Promise<void> {
  if (process.platform !== "win32" || !isAbsolute(executable) || !isAbsolute(out)) {
    throw new Error("Windows application qualification requires absolute executable and artifact paths on Windows")
  }
  const windows = process.env.SystemRoot
  if (!windows || !isAbsolute(windows)) throw new Error("Windows runner has no absolute SystemRoot")
  const { GITHUB_SHA: source, ImageOS: runnerImage, ImageVersion: runnerImageVersion } = process.env
  if (!source || !/^[a-f0-9]{40}$/.test(source) || !runnerImage || !runnerImageVersion) {
    throw new Error("Application qualification requires the hosted commit, runner image and image version")
  }
  const powerShell = join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const run = createProbeRun()
  run.scriptPath = join(run.directory, "terminal-marker.ps1")
  copyFileSync(new URL("./windows-vscode-stimulus.ps1", import.meta.url), run.scriptPath)
  const archive = await readReceipt<{ version: string }>(join(out, `${appId}-archive.json`), 1_000)
  if (!/^\d+\.\d+\.\d+$/.test(archive.version)) throw new Error(`Invalid ${appId} archive version`)
  const prepared =
    appId === "vscode"
      ? prepareVsCode(run)
      : appId === "tabby"
        ? prepareTabby(run, executable, powerShell)
        : prepareConEmu(run, powerShell)

  const requiredEnvironment = new Set([
    "APPDATA",
    "COMSPEC",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "PATH",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "WINDIR",
    "TERMINFO_RUN_ID",
    "TERMINFO_EDITOR_RUN_DIRECTORY",
    "TERMINFO_QUALIFICATION_APP",
    "TERMINFO_TERM_FEATURES_LAUNCH",
  ])
  const environment = Object.fromEntries(
    Object.entries(prepared.env).filter(([key]) => requiredEnvironment.has(key.toUpperCase())),
  )
  const launchLog = openSync(join(out, `${appId}-launch.log`), "wx")
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(executable, prepared.args, {
      cwd: run.directory,
      env: environment,
      stdio: ["ignore", launchLog, launchLog],
    })
  } finally {
    closeSync(launchLog)
  }
  const editorPid = await new Promise<number>((resolve, reject) => {
    child.once("error", reject)
    child.once("spawn", () => {
      if (child.pid === undefined) reject(new Error(`${appId} launched without a process id`))
      else resolve(child.pid)
    })
  })
  const write = (name: string, body: unknown) => writeFileSync(join(out, name), JSON.stringify(body, null, 2) + "\n")
  let captureWorker: ReturnType<typeof spawn> | undefined
  try {
    const observedEditor = queryWindowsProcessExecutablePath(editorPid)
    if (realpathSync(observedEditor).toLowerCase() !== realpathSync(executable).toLowerCase()) {
      throw new Error(`Owned ${appId} pid ${editorPid} resolved to ${observedEditor}`)
    }
    const activation =
      appId === "vscode"
        ? await readReceipt<{
            runId: string
            activationNonce: string
            extensionPid: number
            app: { name: string; version: string }
          }>(join(run.directory, "editor-activation.json"), 60_000)
        : null
    if (activation) {
      if (activation.runId !== run.id || !/^[a-f0-9-]{36}$/.test(activation.activationNonce)) {
        throw new Error("VS Code activation belongs to a different run")
      }
      write("editor-activation.json", activation)
    }
    // The activation is published before createTerminal. The marker proves shell startup completed.
    const earlyMarker = await readReceipt<MarkerReceipt>(join(run.directory, "before.json"), 60_000)
    if (earlyMarker.runId !== run.id || earlyMarker.phase !== "before" || !Number.isSafeInteger(earlyMarker.pid)) {
      throw new Error("The initial PowerShell marker belongs to a different run")
    }
    const shellId = earlyMarker.pid
    if (activation) {
      const nonce = randomUUID()
      const requestedAt = Date.now()
      writeFileSync(
        join(run.directory, "request.tmp"),
        JSON.stringify({
          runId: run.id,
          activationNonce: activation.activationNonce,
          featureId: "windows-vscode-qualification",
          phase: "bind-shell",
          nonce,
          requestedAt,
          deadline: requestedAt + 30_000,
        }),
      )
      // The fixture watches this name. Publish a complete request in one move.
      renameSync(join(run.directory, "request.tmp"), join(run.directory, "editor-request.json"))
      const reply = await readReceipt<{
        runId: string
        nonce: string
        activationNonce: string
        extensionPid: number
        status: string
        terminal: { processId: { present: boolean; value?: number } }
      }>(join(run.directory, `editor-replies-${activation.activationNonce}`, `${nonce}.json`), 30_000)
      if (
        reply.runId !== run.id ||
        reply.nonce !== nonce ||
        reply.activationNonce !== activation.activationNonce ||
        reply.extensionPid !== activation.extensionPid ||
        reply.status !== "observed" ||
        !reply.terminal.processId.present ||
        reply.terminal.processId.value !== shellId
      ) {
        throw new Error("The owned editor did not attest exactly one integrated shell process")
      }
      write("editor-shell.json", reply)
    }
    const processTable = readWindowsProcessTable()
    const shellChain = windowsProcessAncestry(processTable, shellId)
    const ownsProcess = (pid: number) => windowsProcessAncestry(processTable, pid).some((row) => row.pid === editorPid)
    const extensionChain = activation ? windowsProcessAncestry(processTable, activation.extensionPid) : null
    if (
      !shellChain.some(({ pid }) => pid === editorPid) ||
      (extensionChain && !extensionChain.some(({ pid }) => pid === editorPid))
    ) {
      throw new Error(
        `The observed integrated shell must descend from the owned ${appId} process: ${JSON.stringify(shellChain)}`,
      )
    }
    if (appId !== "vscode") {
      const ownedShells = processTable.filter(
        (row) => row.comm.toLowerCase() === "powershell.exe" && ownsProcess(row.pid),
      )
      write(`${appId}-shell.json`, { runId: run.id, shellId, ownedShells })
      if (ownedShells.length !== 1 || ownedShells[0]?.pid !== shellId) {
        throw new Error(`Expected one marker-writing PowerShell under ${appId}, found ${JSON.stringify(ownedShells)}`)
      }
    }
    const observedShell = queryWindowsProcessExecutablePath(shellId)
    if (realpathSync(observedShell).toLowerCase() !== realpathSync(powerShell).toLowerCase()) {
      throw new Error(`Integrated shell pid ${shellId} resolved to ${observedShell}`)
    }
    write("processes.json", {
      runId: run.id,
      editorPid,
      observedEditor,
      shellId,
      observedShell,
      shellChain,
      extensionChain,
    })

    const os = loadWin32InputOs()
    const focusDeadline = Date.now() + 15_000
    while (os.foreground().pid !== editorPid) {
      const observed = os.foreground()
      if (Date.now() >= focusDeadline) {
        write("foreground-refusal.json", { ...observed, hwnd: String(observed.hwnd), desktop: os.desktops() })
        throw new Error(`${appId} pid ${editorPid} never owned the foreground window`)
      }
      const handle = execFileSync(
        powerShell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-Process -Id ([int]$env:TERMINFO_EDITOR_PID) -ErrorAction Stop).MainWindowHandle.ToInt64()",
        ],
        {
          env: { ...environment, TERMINFO_EDITOR_PID: String(editorPid) },
          encoding: "utf8",
          windowsHide: true,
          timeout: 5_000,
        },
      ).trim()
      if (!/^[0-9]+$/.test(handle)) throw new Error(`Invalid owned ${appId} window handle: ${handle}`)
      const ownedHwnd = BigInt(handle)
      if (ownedHwnd !== 0n && os.rootOf(ownedHwnd) === ownedHwnd) os.setForeground(ownedHwnd)
      await sleep(300)
    }
    const { hwnd } = os.foreground()
    if (appId === "conemu") {
      const receipt = earlyMarker.conemu
      write("conemu-ansi.json", receipt ?? null)
      if (
        !receipt ||
        receipt.ansi !== "ON" ||
        Number(receipt.guiPid) !== editorPid ||
        !/^0x[0-9a-f]+$/i.test(receipt.hwnd) ||
        BigInt(receipt.hwnd) !== hwnd ||
        !shellChain.some(({ pid }) => pid === Number(receipt.serverPid))
      ) {
        throw new Error(`ConEmu's shell metadata did not match the owned ANSI surface: ${JSON.stringify(receipt)}`)
      }
    }
    const rect = os.clientFrame(hwnd)
    const screen = os.virtualScreen()
    if (
      hwnd === 0n ||
      rect === null ||
      rect.width < 200 ||
      rect.height < 100 ||
      rect.x < screen.x ||
      rect.y < screen.y ||
      rect.x + rect.width > screen.x + screen.width ||
      rect.y + rect.height > screen.y + screen.height
    ) {
      throw new Error(`The owned ${appId} client is outside the capture desktop: ${JSON.stringify(rect)}`)
    }
    const checkWindow = () => {
      const foreground = os.foreground()
      if (
        foreground.pid !== editorPid ||
        foreground.hwnd !== hwnd ||
        JSON.stringify(os.clientFrame(hwnd)) !== JSON.stringify(rect)
      ) {
        throw new Error(`The foreground ${appId} process, window or physical client bounds changed during capture`)
      }
    }
    const captureLog = openSync(join(out, "capture.log"), "wx")
    const captureScript = join(run.directory, "capture.ps1")
    try {
      copyFileSync(new URL("./windows-vscode-capture.ps1", import.meta.url), captureScript)
      captureWorker = spawn(
        powerShell,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", captureScript],
        {
          cwd: run.directory,
          env: {
            ...environment,
            TERMINFO_FRAME_RECT: [rect.x, rect.y, rect.width, rect.height].join(","),
          },
          stdio: ["pipe", captureLog, captureLog],
          windowsHide: true,
        },
      )
    } finally {
      closeSync(captureLog)
    }
    const worker = captureWorker
    const { stdin } = worker
    if (stdin === null) throw new Error("The screen capture process has no command pipe")
    let captureError: Error | undefined
    worker.on("error", (error) => (captureError = error))
    stdin.on("error", (error) => (captureError = error))
    const checkCaptureWorker = () => {
      if (captureError) throw captureError
      if (worker.exitCode !== null || worker.signalCode !== null) {
        throw new Error(`The screen capture process exited (${worker.exitCode ?? worker.signalCode})`)
      }
    }
    await readReceipt(join(run.directory, "capture-ready.json"), 45_000, checkCaptureWorker)
    const frames = []
    for (const phase of ["before", "after"] as const) {
      const receipt = await readReceipt<MarkerReceipt>(join(run.directory, `${phase}.json`), 20_000)
      if (receipt.runId !== run.id || receipt.pid !== shellId || receipt.phase !== phase) {
        throw new Error(`The ${phase} marker was not written by the attested PowerShell process`)
      }
      write(`${phase}-shell.json`, receipt)
      const file = join(out, `${phase}.png`)
      const expected = colors[phase]
      const other = colors[phase === "before" ? "after" : "before"]
      const deadline = Date.now() + 25_000
      for (;;) {
        checkWindow()
        checkCaptureWorker()
        const id = randomUUID()
        stdin.write(JSON.stringify({ id, file }) + "\n")
        await readReceipt(join(run.directory, `capture-${id}.json`), 10_000, checkCaptureWorker)
        checkWindow()
        const bytes = readFileSync(file)
        const frame = decodeRetainedPngBytes(bytes, file)
        const expectedPixels = matchingPixels(frame.rgba, expected)
        const otherPixels = matchingPixels(frame.rgba, other)
        if (
          frame.width === rect.width &&
          frame.height === rect.height &&
          expectedPixels >= requiredPixels &&
          expectedPixels >= otherPixels * 4
        ) {
          frames.push({
            phase,
            expected,
            expectedPixels,
            otherPixels,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          })
          break
        }
        if (Date.now() >= deadline) {
          throw new Error(
            `The ${phase} frame did not show its marker: ${expectedPixels} expected pixels, ${otherPixels} other-marker pixels`,
          )
        }
        await sleep(200)
      }
      if (phase === "before") writeFileSync(join(run.directory, "advance"), "", { flag: "wx" })
    }
    const [before, after] = frames
    if (!before || !after) throw new Error(`Expected both ${appId} frame receipts`)
    if (before.sha256 === after.sha256) throw new Error("The two frames contain identical bytes")
    const beforePixels = decodeRetainedPngBytes(readFileSync(join(out, "before.png")), "before.png").rgba
    const afterPixels = decodeRetainedPngBytes(readFileSync(join(out, "after.png")), "after.png").rgba
    const afterView = new DataView(afterPixels.buffer, afterPixels.byteOffset, afterPixels.byteLength)
    const changedMarkerPixels = matchingPixels(beforePixels, colors.before, (i) => hasColor(afterView, i, colors.after))
    if (changedMarkerPixels < requiredPixels) {
      throw new Error(`The two markers did not occupy the same screen cells: ${changedMarkerPixels} overlapping pixels`)
    }
    writeFileSync(join(run.directory, "capture-complete"), "", { flag: "wx" })
    write(`${appId}-qualification.json`, {
      status: "passed",
      runId: run.id,
      app: activation?.app ?? { name: appId === "conemu" ? "ConEmu" : "Tabby", version: archive.version },
      editorPid,
      shellId,
      hwnd: String(hwnd),
      rect,
      frames,
      changedMarkerPixels,
      source,
      runnerImage,
      runnerImageVersion,
    })
  } finally {
    captureWorker?.kill()
    for (const name of ["shell-error.txt", "editor-reader-errors.jsonl"]) {
      const path = join(run.directory, name)
      if (existsSync(path)) copyFileSync(path, join(out, name))
    }
    child.kill()
  }
}

const [appId, executable, out] = process.argv.slice(2)
if ((appId !== "vscode" && appId !== "tabby" && appId !== "conemu") || !executable || !out) {
  throw new Error("The Windows workflow must supply a supported app, executable and artifact directory")
}
try {
  await qualify(appId, executable, out)
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  writeFileSync(join(out, `${appId}-qualification.json`), JSON.stringify({ status: "refused", reason }) + "\n")
  throw error
}
