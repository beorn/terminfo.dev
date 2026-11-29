import { createHash, randomUUID } from "node:crypto"
import { execFileSync, spawn } from "node:child_process"
import {
  closeSync,
  copyFileSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { isAbsolute, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { prepareCliLaunch } from "./app.ts"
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
const captureScreen = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$x, $y, $w, $h = $env:TERMINFO_FRAME_RECT.Split(',') | ForEach-Object { [int]$_ }
$bitmap = [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
try {
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($x, $y, 0, 0, $bitmap.Size)
        $bitmap.Save($env:TERMINFO_FRAME_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
    }
} finally {
    $bitmap.Dispose()
}
`

async function readReceipt<T>(path: string, timeout: number): Promise<T> {
  const deadline = Date.now() + timeout
  do {
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as T
    await sleep(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${path}`)
}

function countColor(pixels: Uint8Array, [r, g, b]: readonly [number, number, number]): number {
  let count = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (Math.abs(pixels[i]! - r) <= 2 && Math.abs(pixels[i + 1]! - g) <= 2 && Math.abs(pixels[i + 2]! - b) <= 2) count++
  }
  return count
}

async function qualify(executable: string, out: string): Promise<void> {
  if (process.platform !== "win32" || !isAbsolute(executable) || !isAbsolute(out)) {
    throw new Error("Windows VS Code qualification requires absolute executable and artifact paths on Windows")
  }
  const windows = process.env.SystemRoot
  if (!windows || !isAbsolute(windows)) throw new Error("Windows runner has no absolute SystemRoot")
  const { GITHUB_SHA: source, ImageOS: runnerImage, ImageVersion: runnerImageVersion } = process.env
  if (!source || !/^[a-f0-9]{40}$/.test(source) || !runnerImage || !runnerImageVersion) {
    throw new Error("The VS Code qualification requires the hosted commit, runner image and image version")
  }
  const powerShell = join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const run = createProbeRun()
  run.scriptPath = join(run.directory, "terminal-marker.ps1")
  copyFileSync(new URL("./windows-vscode-stimulus.ps1", import.meta.url), run.scriptPath)
  const prepared = prepareCliLaunch("com.microsoft.VSCode", run)
  const settingsPath = join(prepared.marker.value, "User", "settings.json")
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"))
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
    "TERMINFO_TERM_FEATURES_LAUNCH",
  ])
  const environment = Object.fromEntries(
    Object.entries(prepared.env).filter(([key]) => requiredEnvironment.has(key.toUpperCase())),
  )
  const launchLog = openSync(join(out, "vscode-launch.log"), "wx")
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
      if (child.pid === undefined) reject(new Error("VS Code launched without a process id"))
      else resolve(child.pid)
    })
  })
  const write = (name: string, body: unknown) => writeFileSync(join(out, name), JSON.stringify(body, null, 2) + "\n")
  try {
    const observedEditor = queryWindowsProcessExecutablePath(editorPid)
    if (realpathSync(observedEditor).toLowerCase() !== realpathSync(executable).toLowerCase()) {
      throw new Error(`Owned VS Code pid ${editorPid} resolved to ${observedEditor}`)
    }
    const activation = await readReceipt<{
      runId: string
      activationNonce: string
      extensionPid: number
      app: { name: string; version: string }
    }>(join(run.directory, "editor-activation.json"), 60_000)
    if (activation.runId !== run.id || !/^[a-f0-9-]{36}$/.test(activation.activationNonce)) {
      throw new Error("VS Code activation belongs to a different run")
    }
    write("editor-activation.json", activation)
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
    const shellId = reply.terminal.processId.value
    if (
      reply.runId !== run.id ||
      reply.nonce !== nonce ||
      reply.activationNonce !== activation.activationNonce ||
      reply.extensionPid !== activation.extensionPid ||
      reply.status !== "observed" ||
      !reply.terminal.processId.present ||
      !shellId
    )
      throw new Error("The owned editor did not attest exactly one integrated shell process")
    write("editor-shell.json", reply)
    const processTable = readWindowsProcessTable()
    const shellChain = windowsProcessAncestry(processTable, shellId)
    const extensionChain = windowsProcessAncestry(processTable, activation.extensionPid)
    if (![shellChain, extensionChain].every((chain) => chain.some(({ pid }) => pid === editorPid))) {
      throw new Error("The observed integrated shell and extension must both descend from the owned editor")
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
      if (Date.now() >= focusDeadline) throw new Error(`VS Code pid ${editorPid} never owned the foreground window`)
      await sleep(100)
    }
    const { hwnd } = os.foreground()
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
    )
      throw new Error(`The owned VS Code client is outside the capture desktop: ${JSON.stringify(rect)}`)
    const checkWindow = () => {
      const foreground = os.foreground()
      if (
        foreground.pid !== editorPid ||
        foreground.hwnd !== hwnd ||
        JSON.stringify(os.clientFrame(hwnd)) !== JSON.stringify(rect)
      ) {
        throw new Error("The foreground VS Code process, window or physical client bounds changed during capture")
      }
    }
    const frames = []
    const powershellCode = Buffer.from(captureScreen, "utf16le").toString("base64")
    for (const phase of ["before", "after"] as const) {
      const receipt = await readReceipt<{ runId: string; pid: number; phase: string }>(
        join(run.directory, `${phase}.json`),
        20_000,
      )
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
        execFileSync(powerShell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", powershellCode], {
          env: {
            ...environment,
            TERMINFO_FRAME_RECT: [rect.x, rect.y, rect.width, rect.height].join(","),
            TERMINFO_FRAME_PATH: file,
          },
          windowsHide: true,
          timeout: 10_000,
        })
        checkWindow()
        const bytes = readFileSync(file)
        const frame = decodeRetainedPngBytes(bytes, file)
        const expectedPixels = countColor(frame.rgba, expected)
        const otherPixels = countColor(frame.rgba, other)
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
    if (frames[0]!.sha256 === frames[1]!.sha256) throw new Error("The two frames contain identical bytes")
    writeFileSync(join(run.directory, "capture-complete"), "", { flag: "wx" })
    write("vscode-qualification.json", {
      status: "passed",
      runId: run.id,
      app: activation.app,
      editorPid,
      shellId,
      hwnd: String(hwnd),
      rect,
      frames,
      source,
      runnerImage,
      runnerImageVersion,
    })
  } finally {
    child.kill()
  }
}

const [executable, out] = process.argv.slice(2)
if (!executable || !out)
  throw new Error("The Windows workflow must supply the VS Code executable and artifact directory")
try {
  await qualify(executable, out)
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  writeFileSync(join(out, "vscode-qualification.json"), JSON.stringify({ status: "refused", reason }) + "\n")
  throw error
}
