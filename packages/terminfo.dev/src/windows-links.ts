/**
 * Generic Windows URL opener and loopback link catcher for hosted Windows OSC 8 hyperlink tests
 * (#34529 Piece 80 point 6).
 *
 * Intentionally carries no terminal name or condition — shared across hosted Windows terminals.
 * Only the collector wiring in `serve.ts` selects which terminal attaches it.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { WindowsOsc8CatcherHit, WindowsOsc8LinkDriver, WindowsOsc8VisibleWindow } from "@terminfo/probe-defs"
import { createLoopbackLinkServer, type LoopbackLinkServer } from "./mac-links.ts"
import { readInjectedOutcome } from "./tty.ts"

const execFileAsync = promisify(execFile)

const DEFAULT_POLL_MS = 50
const DEFAULT_OPEN_COMMAND_TIMEOUT_MS = 15_000
const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:\d+\//

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export type WindowsUrlLauncher = (url: string) => Promise<void>

/**
 * Open a collector-owned `http://127.0.0.1:<port>/...` URL via Windows' registered default HTTP handler
 * (`rundll32.exe url.dll,FileProtocolHandler`). Refuses any non-loopback URL and never clicks anything.
 */
export async function openWindowsUrl(url: string, launcher?: WindowsUrlLauncher): Promise<void> {
  if (!LOOPBACK_URL_RE.test(url)) {
    throw new Error(`Windows link opener refused non-loopback URL: ${JSON.stringify(url)}`)
  }
  if (launcher) {
    await launcher(url)
    return
  }
  await execFileAsync("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
    windowsHide: true,
    timeout: DEFAULT_OPEN_COMMAND_TIMEOUT_MS,
  })
}

export interface WindowsLinkCatcherOptions {
  readonly createServer?: () => LoopbackLinkServer | Promise<LoopbackLinkServer>
  readonly openUrl?: WindowsUrlLauncher
  readonly now?: () => number
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly pollMs?: number
}

export interface WindowsLinkCatcher {
  readonly startCatcher: () => Promise<{ readonly baseUrl: string }>
  readonly readCatcherHits: () => Promise<readonly WindowsOsc8CatcherHit[]>
  readonly openDirect: (
    pathname: string,
    timeoutMs: number,
  ) => Promise<{ readonly arrived: boolean; readonly elapsedMs: number }>
  readonly closeCatcher: () => Promise<void>
}

/**
 * Collector-owned loopback HTTP catcher + Windows direct URL self-test.
 * Every returned record is plain JSON with alphabetically ordered keys so `viprobe` replay stays deterministic.
 */
export function createWindowsLinkCatcher(options: WindowsLinkCatcherOptions = {}): WindowsLinkCatcher {
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleepMs ?? defaultSleep
  const pollMs = Math.max(5, options.pollMs ?? DEFAULT_POLL_MS)
  let server: LoopbackLinkServer | undefined

  return {
    async startCatcher() {
      if (server) return { baseUrl: server.baseUrl }
      server = await (options.createServer ?? (() => createLoopbackLinkServer(now)))()
      return { baseUrl: server.baseUrl }
    },
    async readCatcherHits() {
      if (!server) return []
      return server.hits().map((hit) => ({ atMs: hit.atMs, pathname: hit.pathname }))
    },
    async openDirect(pathname: string, timeoutMs: number) {
      if (!server) throw new Error("Windows link catcher is not started")
      const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`
      const url = `${server.baseUrl}${normalizedPath}`
      const startedAt = now()
      await openWindowsUrl(url, options.openUrl)
      for (;;) {
        const match = server.hits().find((hit) => hit.pathname === normalizedPath)
        if (match) {
          const hitElapsed = match.atMs - startedAt
          if (hitElapsed <= timeoutMs) {
            return { arrived: true, elapsedMs: Math.max(1, hitElapsed) }
          }
          return { arrived: false, elapsedMs: Math.max(0, hitElapsed) }
        }
        const elapsed = Math.max(0, now() - startedAt)
        if (elapsed >= timeoutMs) {
          return { arrived: false, elapsedMs: elapsed }
        }
        await sleep(Math.min(pollMs, timeoutMs - elapsed))
      }
    },
    async closeCatcher() {
      if (!server) return
      const active = server
      server = undefined
      active.close()
    },
  }
}

export interface CreateWindowsOsc8LinkDriverOptions extends WindowsLinkCatcherOptions {
  readonly injectMove: (x: number, y: number) => Promise<void>
  readonly injectClick: (button: 1, position: { readonly x: number; readonly y: number }) => Promise<void>
  readonly injectCtrlClick: (position: { readonly x: number; readonly y: number }) => Promise<void>
  readonly injectKey: (keys: string) => Promise<void>
  readonly readKeyAfterClick?: (
    key: string,
    timeoutMs: number,
  ) => Promise<{ readonly raw: string; readonly reason: string }>
  readonly logWarning?: (line: string) => void
  readonly listVisibleWindows: () => Promise<readonly WindowsOsc8VisibleWindow[]>
  readonly settleAfterWriteMs?: number
  readonly waitAfterCtrlClickMs?: number
  readonly directOpenTimeoutMs?: number
}

/** Compose generic Windows input, desktop window census, and loopback catcher into a `WindowsOsc8LinkDriver`. */
export function createWindowsOsc8LinkDriver(options: CreateWindowsOsc8LinkDriverOptions): WindowsOsc8LinkDriver {
  const catcher = createWindowsLinkCatcher(options)
  return {
    injectMove: options.injectMove,
    injectClick: options.injectClick,
    injectCtrlClick: options.injectCtrlClick,
    injectKey: options.injectKey,
    // Uses readInjectedOutcome + the existing guarded injectKey directly (no pre-press CSI 6n from readPressed):
    // in classic conhost with QuickEdit on, a click with mouse reports off may enter CONSOLE_SELECTING and hold
    // back every console write until a key arrives (#34529 Piece 89 A).
    readKeyAfterClick:
      options.readKeyAfterClick ??
      (async (key: string, timeoutMs: number) => {
        const outcome = await readInjectedOutcome(new RegExp(`${key}$`), timeoutMs, () => options.injectKey(key))
        return { raw: outcome.raw, reason: outcome.reason }
      }),
    logWarning: options.logWarning ?? ((line: string) => process.stderr.write(line)),
    listVisibleWindows: options.listVisibleWindows,
    startCatcher: catcher.startCatcher,
    readCatcherHits: catcher.readCatcherHits,
    openDirect: catcher.openDirect,
    closeCatcher: catcher.closeCatcher,
    ...(options.sleepMs !== undefined && { sleepMs: options.sleepMs }),
    ...(options.settleAfterWriteMs !== undefined && { settleAfterWriteMs: options.settleAfterWriteMs }),
    ...(options.waitAfterCtrlClickMs !== undefined && { waitAfterCtrlClickMs: options.waitAfterCtrlClickMs }),
    ...(options.directOpenTimeoutMs !== undefined && { directOpenTimeoutMs: options.directOpenTimeoutMs }),
  }
}
