import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { shellQuote, type Run } from "../../terminfo.dev/src/daemon-client.ts"
import { run } from "../../terminfo.dev/src/owned-process.ts"

export const WARP_BINARY_PATH = "/Applications/Warp.app/Contents/MacOS/stable"

export const warpRunName = (runId: string): string => `terminfo-${runId}`
export const warpLaunchUri = (name: string): string => `warp://launch/${name}`

/** Both launchers check the app census before using a URI that Warp can forward to a live process. */
export function assertWarpIdle(listing: string): void {
  const running = /^\s*(\d+)\s+[^\n]*\/Warp[^/\n]*\.app\/Contents\/MacOS\//m.exec(listing)
  if (running) throw new Error(`Warp is already running (PID ${running[1]}) before preparation`)
}

export function warpLaunchConfiguration(home: string, name: string, cwd: string, scriptPath: string) {
  const directory = join(home, ".warp", "launch_configurations")
  return {
    directory,
    path: join(directory, `${name}.yaml`),
    uri: warpLaunchUri(name),
    yaml: Bun.YAML.stringify({
      name,
      windows: [{ tabs: [{ layout: { cwd, commands: [{ exec: `/bin/bash ${shellQuote(scriptPath)}` }] } }] }],
    }),
  }
}

/** Warp forwards a launch URI to an existing instance. Never send a run to somebody else's app. */
export function prepareOwnedWarpLaunch(probeRun: Run): () => void {
  assertWarpIdle(run("/bin/ps", ["-A", "-o", "pid=,comm="]).stdout)

  const home = homedir()
  const config = warpLaunchConfiguration(home, warpRunName(probeRun.id), probeRun.directory, probeRun.scriptPath)
  const acquired: Array<{ path: string; dev: number; ino: number; directory: boolean }> = []
  const dispose = () => {
    const failures: unknown[] = []
    for (const entry of acquired.toReversed()) {
      try {
        const current = lstatSync(entry.path, { throwIfNoEntry: false })
        if (current === undefined) continue
        if (current.dev !== entry.dev || current.ino !== entry.ino) {
          throw new Error(`Warp launch fixture changed at ${entry.path}`)
        }
        if (entry.directory) rmdirSync(entry.path)
        else unlinkSync(entry.path)
      } catch (cause) {
        // An app or user may have used a directory we created while the run was active.
        if (entry.directory && (cause as NodeJS.ErrnoException).code === "ENOTEMPTY") continue
        failures.push(cause)
      }
    }
    if (failures.length) {
      throw new AggregateError(failures, `Warp launch fixture cleanup failed: ${failures.join("; ")}`)
    }
  }
  try {
    for (const path of [join(home, ".warp"), config.directory]) {
      const current = lstatSync(path, { throwIfNoEntry: false })
      if (current !== undefined) {
        if (!current.isDirectory()) throw new Error(`Warp launch configuration needs a real directory at ${path}`)
        continue
      }
      mkdirSync(path, { mode: 0o700 })
      const { dev, ino } = lstatSync(path)
      acquired.push({ path, dev, ino, directory: true })
    }
    const fd = openSync(config.path, "wx", 0o600)
    try {
      const { dev, ino } = fstatSync(fd)
      acquired.push({ path: config.path, dev, ino, directory: false })
      writeFileSync(fd, config.yaml)
    } finally {
      closeSync(fd)
    }
  } catch (cause) {
    try {
      dispose()
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        `Warp launch preparation and cleanup failed: ${String(cause)}; ${String(cleanup)}`,
      )
    }
    throw cause
  }
  return dispose
}
