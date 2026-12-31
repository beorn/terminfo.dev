/**
 * Hosted macOS OSC 8 hyperlink verification by real Cmd-click (or Cmd-double-click for Terminal.app)
 * against a loopback-only HTTP server opened by macOS's default http handler (#34529 Piece 13).
 *
 * Every design detail follows @cpo/term 3d2d7c10:
 * - Per-app gesture chosen ahead of the run from the app's documentation, stored in `detail.gesture`,
 *   and used identically across all five steps of that app.
 * - Loopback server on 127.0.0.1:<ephemeral-port>, warmed up once (up to 60 s, `<key>-warmup`) so Safari's
 *   cold start finishes before self-test without entering `selfTestMs`, then self-tested via `/usr/bin/open`
 *   on running Safari; `waitAfterClickMs = max(2000, ceil(selfTestMs * 3))` is recorded in `detail.timing`.
 * - Single-use path per step (`/<key>-<step>`); a late request belonging to an earlier step makes the
 *   run open (`status: "invalid"`), never counted for the current step. A late warm-up request goes to
 *   `detail.otherRequests`, never counted as a step.
 * - After warm-up, after self-test, and before every click the driver re-fronts our window and proves
 *   it is on top (`front` + `requireTopmost` + `requireKeyWindow`). If Safari stays in front, the row
 *   stays open (`status: "unavailable"`). Nothing in Safari is ever closed or clicked.
 * - If a click opens nothing and the app opened a confirmation dialog/sheet, nothing is pressed: the
 *   question text and optional retained screenshot are recorded as `asks first` (`status: "unavailable"`).
 */
import { createServer, type AddressInfo } from "node:http"
import type { AppSemanticReading, ObservationFrame, PixelObservationFrame, TermProbeSource } from "@terminfo/probe-defs"

const FEATURE = "extensions.osc8"
const WORD = "link-word"
const BESIDE_WORD = "plain-word"
const LAYOUT_CHANGED_REASON = "The app changed its layout during the test."
const MIN_WAIT_AFTER_CLICK_MS = 2_000
const DEFAULT_WARMUP_TIMEOUT_MS = 60_000
const DEFAULT_SELFTEST_TIMEOUT_MS = 10_000
const DEFAULT_POLL_MS = 50
const DEFAULT_SETTLE_AFTER_WRITE_MS = 600

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export type MacLinkAppId = "cmux" | "terminal-app" | "com.microsoft.VSCode" | "cursor" | "warp"

export interface MacLinkGesture {
  readonly appId: MacLinkAppId
  readonly clickCount: 1 | 2
  readonly label: "Cmd+click" | "Cmd+double-click"
  readonly documentation: string
}

export const MAC_LINK_GESTURES: Readonly<Record<MacLinkAppId, MacLinkGesture>> = {
  "terminal-app": {
    appId: "terminal-app",
    clickCount: 2,
    label: "Cmd+double-click",
    documentation:
      "Apple Support, Terminal User Guide (Open URLs in Terminal on Mac): hold Command and double-click the URL.",
  },
  cmux: {
    appId: "cmux",
    clickCount: 1,
    label: "Cmd+click",
    documentation:
      "Ghostty (vendored libghostty in cmux) link-url / link-osc8 documentation: hold Command and click a link on macOS.",
  },
  warp: {
    appId: "warp",
    clickCount: 1,
    label: "Cmd+click",
    documentation: "Warp documentation (docs.warp.dev, Hyperlinks / Open Links): hold Cmd and click the link.",
  },
  "com.microsoft.VSCode": {
    appId: "com.microsoft.VSCode",
    clickCount: 1,
    label: "Cmd+click",
    documentation:
      "VS Code Terminal Basics documentation (code.visualstudio.com, Links): Cmd+click on macOS to follow links. Checked in microsoft/vscode src/vs/platform/url/common/trustedDomains.ts (isURLDomainTrusted -> isLocalhostAuthority matches localhost, 127.0.0.1, [::1] with optional port) and src/vs/workbench/contrib/url/browser/trustedDomainsValidator.ts: only loopback addresses are implicitly exempt from link protection; external HTTP(S) addresses prompt 'Do you want Visual Studio Code to open the external website?' unless trusted, so the card must note that outside addresses ask first.",
  },
  cursor: {
    appId: "cursor",
    clickCount: 1,
    label: "Cmd+click",
    documentation:
      "VS Code integrated terminal surface shipped by Cursor on macOS: Cmd+click to follow links. Inherits VS Code's trustedDomains link protection (microsoft/vscode src/vs/platform/url/common/trustedDomains.ts isLocalhostAuthority exempts localhost, 127.0.0.1, [::1]; trustedDomainsValidator.ts prompts for external untrusted HTTP(S) addresses), so the card must note that outside addresses ask first.",
  },
}

export function isMacLinkAppId(appId: string | undefined): appId is MacLinkAppId {
  return appId !== undefined && Object.hasOwn(MAC_LINK_GESTURES, appId)
}

export interface LoopbackLinkHit {
  readonly url: string
  readonly pathname: string
  readonly atMs: number
}

export interface LoopbackLinkServer {
  readonly baseUrl: string
  readonly hits: () => readonly LoopbackLinkHit[]
  readonly close: () => void
}

export async function createLoopbackLinkServer(now: () => number = () => Date.now()): Promise<LoopbackLinkServer> {
  const recorded: LoopbackLinkHit[] = []
  let port = 0
  const server = createServer((req, res) => {
    const parsed = new URL(req.url ?? "/", `http://127.0.0.1:${port}`)
    recorded.push({
      url: `http://127.0.0.1:${port}${parsed.pathname}`,
      pathname: parsed.pathname,
      atMs: now(),
    })
    res.writeHead(200, { "content-type": "text/plain", connection: "close" })
    res.end("ok\n")
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo | null
  if (!address || typeof address.port !== "number") {
    server.close()
    throw new Error("Loopback link server bound without a numeric port")
  }
  port = address.port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hits: () => [...recorded],
    close: () => {
      server.closeAllConnections?.()
      server.close()
    },
  }
}

export interface MacLinkDialogCheck {
  readonly frontmostPid: number
  readonly otherWindows: readonly Record<string, unknown>[]
  readonly sheets: number | null
  readonly question: string | null
}

export interface MacLinkPoint {
  readonly x: number
  readonly y: number
}

export interface MacLinkCellRange {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

export interface MacLinkClickDriver {
  readonly appId: MacLinkAppId
  readonly refront: () => Promise<void>
  readonly cmdClick: (clickCount: 1 | 2, point: MacLinkPoint, beforePress: () => Promise<boolean>) => Promise<void>
  readonly inspectDialogs: () => Promise<MacLinkDialogCheck>
  readonly openUrl: (url: string) => Promise<void>
  readonly captureDialog?: (label: string) => Promise<string | undefined>
  readonly createServer?: () => LoopbackLinkServer | Promise<LoopbackLinkServer>
  readonly now?: () => number
  readonly pollMs?: number
  readonly settleAfterWriteMs?: number
  readonly warmupTimeoutMs?: number
  readonly selfTestTimeoutMs?: number
  readonly minWaitAfterClickMs?: number
}

/** The target row is never the first one. */
const PARKED = "\x1b[1;1H"

export interface DrawnWordPlacementCheck {
  readonly ok: boolean
  readonly wordChanged: boolean
  readonly beforeInkCount?: number
  readonly wordInkCount?: number
  readonly wordContrast?: number
  readonly backgroundMatched?: boolean
  readonly blankUnchanged?: boolean
  readonly blankMatchedEmpty?: boolean
  readonly reason?: string
}

function asPixelFrame(frame: ObservationFrame | undefined): PixelObservationFrame | undefined {
  return frame && frame.kind !== "text-cells" ? frame : undefined
}

/**
 * Verify that the word actually drew at `wordCells` and the equal-width blank cells beside it stayed empty
 * (#34529 Piece 32). Catches layout shifts such as VS Code opening an in-app browser tab over the terminal,
 * where `before -> hover` pixels change from dark tab chrome to a solid white web page with zero ink.
 */
export function checkDrawnWordPlacement(
  beforeRaw: ObservationFrame | undefined,
  hoverRaw: ObservationFrame | undefined,
  sameWidthBlank: boolean,
): DrawnWordPlacementCheck {
  const before = asPixelFrame(beforeRaw)
  const hover = asPixelFrame(hoverRaw)
  const wordChanged =
    before?.regionDigest !== undefined &&
    hover?.regionDigest !== undefined &&
    hover.regionDigest !== before.regionDigest
  if (!wordChanged) {
    return {
      ok: false,
      wordChanged: false,
      ...(before?.rendering ? { beforeInkCount: before.rendering.inkCount } : {}),
      ...(hover?.rendering ? { wordInkCount: hover.rendering.inkCount, wordContrast: hover.rendering.contrast } : {}),
      reason: "word cells did not change after writing",
    }
  }
  const beforeInkCount = before?.rendering?.inkCount
  const wordInkCount = hover?.rendering?.inkCount
  const wordContrast = hover?.rendering?.contrast
  const backgroundMatched =
    before?.rendering !== undefined && hover?.rendering !== undefined
      ? hover.rendering.background === before.rendering.background
      : undefined
  const blankUnchanged =
    before?.controlRegionDigest !== undefined && hover?.controlRegionDigest !== undefined
      ? hover.controlRegionDigest === before.controlRegionDigest
      : undefined
  const blankMatchedEmpty =
    before?.regionDigest !== undefined && hover?.controlRegionDigest !== undefined
      ? !sameWidthBlank || hover.controlRegionDigest === before.regionDigest
      : undefined

  let reason: string | undefined
  if (beforeInkCount !== undefined && beforeInkCount > 0) {
    reason = `cleared word cells already carried ink (${beforeInkCount} px)`
  } else if (wordInkCount !== undefined && (wordInkCount <= 0 || (wordContrast !== undefined && wordContrast <= 0))) {
    reason = `hover word cells carried no drawn ink (ink=${wordInkCount}, contrast=${wordContrast ?? 0})`
  } else if (backgroundMatched === false) {
    reason = `word background changed (${before?.rendering?.background} -> ${hover?.rendering?.background})`
  } else if (blankUnchanged === false) {
    reason = "blank cells beside the word changed between clear and hover"
  } else if (blankMatchedEmpty === false) {
    reason = "blank cells beside the word did not match the empty cleared row"
  }

  return {
    ok: reason === undefined,
    wordChanged: true,
    ...(beforeInkCount !== undefined ? { beforeInkCount } : {}),
    ...(wordInkCount !== undefined ? { wordInkCount } : {}),
    ...(wordContrast !== undefined ? { wordContrast } : {}),
    ...(backgroundMatched !== undefined ? { backgroundMatched } : {}),
    ...(blankUnchanged !== undefined ? { blankUnchanged } : {}),
    ...(blankMatchedEmpty !== undefined ? { blankMatchedEmpty } : {}),
    ...(reason ? { reason } : {}),
  }
}

function blankCellsBeside(
  wordCells: MacLinkCellRange,
  textRight: number,
  cols: number,
): { readonly cells: MacLinkCellRange; readonly sameWidth: boolean } | undefined {
  const width = wordCells.right - wordCells.left + 1
  if (textRight < cols) {
    const left = textRight + 1
    const right = Math.min(cols, left + width - 1)
    return {
      cells: { top: wordCells.top, bottom: wordCells.bottom, left, right },
      sameWidth: right - left + 1 === width,
    }
  }
  if (wordCells.left > 1) {
    const right = wordCells.left - 1
    const left = Math.max(1, right - width + 1)
    return {
      cells: { top: wordCells.top, bottom: wordCells.bottom, left, right },
      sameWidth: right - left + 1 === width,
    }
  }
  return undefined
}

export async function readMacLinks(
  featureId: string,
  runId: string,
  source: TermProbeSource,
  write: (bytes: string) => void,
  driver: MacLinkClickDriver,
): Promise<AppSemanticReading> {
  const gesture = MAC_LINK_GESTURES[driver.appId]
  const steps: Record<string, unknown>[] = []
  const otherRequests: LoopbackLinkHit[] = []
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    opener: "macOS default http handler against collector-owned 127.0.0.1 loopback HTTP server",
    gesture,
    steps,
    otherRequests,
  }
  const unavailable = (reason: string): AppSemanticReading => ({
    status: "unavailable",
    reader: "link-click",
    reason,
    detail,
  })
  const invalid = (reason: string): AppSemanticReading => ({
    status: "invalid",
    reader: "link-click",
    reason,
    detail,
  })

  const { input, readInjected, capture } = source
  const geometry = source.captureGeometry?.geometry
  if (featureId !== FEATURE || !runId || !input || !readInjected || !capture || !geometry) {
    return unavailable("Missing the link row, run id, calibrated pixels, or macOS mouse input")
  }
  const cols = Math.floor(geometry.textWidth / geometry.cellWidth)
  const rows = Math.floor(geometry.textHeight / geometry.cellHeight)
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 20 || rows < 8) {
    return unavailable(`Calibrated grid ${cols}x${rows} is too small for macOS link click`)
  }
  // Choose the cells up front; every step writes at (targetCol, its own row) and clicks its drawn middle.
  // Warp kept a link's cells under the next step's text (run 52948057264: the click on the plain word opened the address
  // of the step before), so no step writes where an earlier one did.
  const rowOf = (step: number) => Math.floor(rows / 2) + (step - 2) * (rows < 12 ? 1 : 2)
  // cmux opens an address beside the terminal, which then keeps only the left half of its columns (run 52933218059):
  // the click and the longest text, an address of about 40 characters, stay inside that half.
  const targetCol = Math.min(cols - 10, 20)

  const now = driver.now ?? (() => Date.now())
  const pollMs = driver.pollMs ?? DEFAULT_POLL_MS
  const settleAfterWriteMs = driver.settleAfterWriteMs ?? DEFAULT_SETTLE_AFTER_WRITE_MS
  const warmupTimeoutMs = driver.warmupTimeoutMs ?? DEFAULT_WARMUP_TIMEOUT_MS
  const selfTestTimeoutMs = driver.selfTestTimeoutMs ?? DEFAULT_SELFTEST_TIMEOUT_MS
  const minWaitAfterClickMs = driver.minWaitAfterClickMs ?? MIN_WAIT_AFTER_CLICK_MS

  const server = await (driver.createServer ?? (() => createLoopbackLinkServer(now)))()
  const key = runId.slice(0, 10)
  const stepPathPrefix = `/${key}-`
  const address = (step: string) => `${server.baseUrl}/${key}-${step}`
  const warmupUrl = address("warmup")
  const isWarmupHit = (hit: LoopbackLinkHit): boolean => hit.url === warmupUrl
  // A late warm-up request is never a step hit; syncOtherRequests routes it into otherRequests.
  const isStepHit = (hit: LoopbackLinkHit): boolean => hit.pathname.startsWith(stepPathPrefix) && !isWarmupHit(hit)
  let warmupConsumedIndex = -1
  let otherSyncedThrough = 0
  const syncOtherRequests = (): readonly LoopbackLinkHit[] => {
    const all = server.hits()
    for (let i = otherSyncedThrough; i < all.length; i++) {
      if (i === warmupConsumedIndex) continue
      const hit = all[i]!
      if (!isStepHit(hit)) otherRequests.push(hit)
    }
    otherSyncedThrough = all.length
    return all
  }
  const stepHitsSince = (fromIndex: number): LoopbackLinkHit[] => syncOtherRequests().slice(fromIndex).filter(isStepHit)
  const otherWindowIds = (check: MacLinkDialogCheck | undefined): Set<number> => {
    const ids = new Set<number>()
    for (const row of check?.otherWindows ?? []) {
      if (typeof row.id === "number") ids.add(row.id)
    }
    return ids
  }

  try {
    // 0. Cold-start warm-up opening (up to 60 s) so Safari is already running before self-test;
    //    its duration never enters selfTestMs or waitAfterClickMs (#34529 13 b).
    const warmupBaselineCount = server.hits().length
    const warmupStart = now()
    try {
      await driver.openUrl(warmupUrl)
    } catch (error) {
      return unavailable(
        `macOS default http opener warm-up failed to launch ${warmupUrl}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    let warmupHit: LoopbackLinkHit | undefined
    while (now() - warmupStart < warmupTimeoutMs) {
      const hits = server.hits()
      for (let i = warmupBaselineCount; i < hits.length; i++) {
        if (isWarmupHit(hits[i]!)) {
          warmupHit = hits[i]
          warmupConsumedIndex = i
          break
        }
      }
      if (warmupHit) break
      await sleep(pollMs)
    }
    if (!warmupHit) {
      const hits = server.hits()
      for (let i = warmupBaselineCount; i < hits.length; i++) {
        if (isWarmupHit(hits[i]!)) {
          warmupHit = hits[i]
          warmupConsumedIndex = i
          break
        }
      }
    }
    const warmupMs = warmupHit ? Math.max(1, warmupHit.atMs - warmupStart) : undefined
    detail.warmup = {
      url: warmupUrl,
      arrived: warmupHit !== undefined,
      ...(warmupMs !== undefined ? { warmupMs } : {}),
      timeoutMs: warmupTimeoutMs,
    }
    syncOtherRequests()

    // Prove our window is back in front after Safari's warm-up before running self-test or clicking.
    try {
      await driver.refront()
    } catch (error) {
      return unavailable(
        `Our window did not return to the front after warm-up (Safari or another window stayed in front): ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    // 1. Live opener self-test on running Safari: proves default http handler hits 127.0.0.1
    //    without a blocking system dialog, and measures the wait window (at least 3x self-test, >= 2s).
    const selftestUrl = address("selftest")
    const baselineCount = syncOtherRequests().length
    const selfTestStart = now()
    try {
      await driver.openUrl(selftestUrl)
    } catch (error) {
      return unavailable(
        `macOS default http opener self-test failed to launch ${selftestUrl}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    let selftestHit: LoopbackLinkHit | undefined
    while (now() - selfTestStart < selfTestTimeoutMs) {
      selftestHit = stepHitsSince(baselineCount).find((hit) => hit.url === selftestUrl)
      if (selftestHit) break
      await sleep(pollMs)
    }
    if (!selftestHit) {
      selftestHit = stepHitsSince(baselineCount).find((hit) => hit.url === selftestUrl)
    }
    if (!selftestHit) {
      return unavailable(
        `macOS default http opener self-test did not request ${selftestUrl} within ${selfTestTimeoutMs} ms`,
      )
    }
    const selfTestMs = Math.max(1, selftestHit.atMs - selfTestStart)
    const waitAfterClickMs = Math.max(minWaitAfterClickMs, Math.ceil(selfTestMs * 3))
    detail.timing = { selfTestMs, waitAfterClickMs, multiplier: 3, minimumMs: minWaitAfterClickMs }

    // Prove our window is back in front after self-test before anything is clicked.
    try {
      await driver.refront()
    } catch (error) {
      return unavailable(
        `Our window did not return to the front after self-test (Safari or another window stayed in front): ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    const priorStepByUrl = new Map<string, string>([[selftestUrl, "selftest"]])
    let seenHits = syncOtherRequests().length

    const checkStrayHits = (allowedUrl?: string): { readonly late: string; readonly url: string } | undefined => {
      const fresh = stepHitsSince(seenHits)
      for (const hit of fresh) {
        if (allowedUrl !== undefined && hit.url === allowedUrl) continue
        const fromStep = priorStepByUrl.get(hit.url) ?? "unknown"
        return { late: fromStep, url: hit.url }
      }
      return undefined
    }

    const readTerminalSize = async (): Promise<{ readonly rows: number; readonly cols: number } | undefined> => {
      if (source.readSystemSize) {
        return source.readSystemSize()
      }
      const reply = await source.query("\x1b[18t", /\x1b\[8;(\d+);(\d+)t/, 1000)
      if (reply) {
        const r = Number(reply[1])
        const c = Number(reply[2])
        if (Number.isSafeInteger(r) && Number.isSafeInteger(c) && r > 0 && c > 0) return { rows: r, cols: c }
      }
      return undefined
    }

    const checkTerminalSize = async (): Promise<
      | { readonly ok: true; readonly size?: { readonly rows: number; readonly cols: number } }
      | { readonly ok: false; readonly observed?: { readonly rows: number; readonly cols: number } }
    > => {
      const observed = await readTerminalSize()
      if (observed === undefined) {
        // When the collector installed a live PTY size reader and it failed to measure, refuse rather than guess.
        if (source.readSystemSize) return { ok: false }
        return { ok: true }
      }
      if (observed.rows !== rows || observed.cols !== cols) {
        return { ok: false, observed }
      }
      return { ok: true, size: observed }
    }

    const runStep = async (step: {
      readonly name: string
      readonly expectedUrl?: string
      readonly issueUrl?: string
      readonly render: (
        col: number,
        row: number,
      ) => {
        readonly bytes: string
        readonly text: string
        readonly wordCells: MacLinkCellRange
        readonly textRight?: number
      }
    }): Promise<
      { readonly ok: true; readonly opened: string } | { readonly ok: false; readonly reading: AppSemanticReading }
    > => {
      // Re-front our terminal window after Safari (or prior step) and prove it is on top before capturing or clicking.
      try {
        await driver.refront()
      } catch (error) {
        return {
          ok: false,
          reading: unavailable(
            `Our window did not return to the front before step ${step.name} (Safari or another window stayed in front): ${error instanceof Error ? error.message : String(error)}`,
          ),
        }
      }

      const col = targetCol
      const row = rowOf(steps.length)
      const { bytes, text, wordCells, textRight } = step.render(col, row)
      const blank = blankCellsBeside(wordCells, textRight ?? wordCells.right, cols)

      // Check terminal rows and columns BEFORE writing or clicking anything (#34529 Piece 32).
      const sizeBefore = await checkTerminalSize()
      if (!sizeBefore.ok) {
        steps.push({
          step: step.name,
          col,
          row,
          wordCells,
          ...(blank ? { blankCells: blank.cells } : {}),
          expectedSize: { rows, cols },
          ...(sizeBefore.observed ? { observedSize: sizeBefore.observed } : {}),
          layoutChanged: true,
          text,
          gesture: gesture.label,
          opened: "",
        })
        return { ok: false, reading: unavailable(LAYOUT_CHANGED_REASON) }
      }

      // Clear the target row first so the before-write picture shows blank cells at wordCells and blankCells.
      // The cursor waits in the first row for both pictures: drawn in the word's cells, it would count as a change.
      write(`\x1b[${row};1H\x1b[2K${PARKED}`)
      if (!(await source.queryCursorPosition())) {
        return {
          ok: false,
          reading: unavailable(`Step ${step.name}: terminal did not answer cursor query before clear picture`),
        }
      }

      const beforeFrame = await capture({
        role: "control",
        label: `extensions.osc8: ${step.name} before`,
        pixelGeometry: geometry,
        cells: wordCells,
        ...(blank ? { controlCells: blank.cells } : {}),
      })
      const origin = beforeFrame.cellCrop?.origin
      if (!origin) {
        return {
          ok: false,
          reading: unavailable(`Step ${step.name}: window capture lacks a measured text origin`),
        }
      }
      // Click the exact MIDDLE of the chosen cell as it is DRAWN (calibrated origin and cell size).
      const point: MacLinkPoint = {
        x: origin.x + Math.floor((col - 0.5) * geometry.cellWidth),
        y: origin.y + Math.floor((row - 0.5) * geometry.cellHeight),
      }

      // Record the terminal's reported SGR mouse cell at `point` beside the drawn cell; it no longer decides placement.
      write("\x1b[?1000h\x1b[?1006h")
      let rawMouse = ""
      try {
        const reply = await readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 1000, () =>
          input.injectClick(1, point),
        )
        rawMouse = reply.raw
      } catch (error) {
        return {
          ok: false,
          reading: unavailable(
            `Pointer click before step ${step.name} was refused or uncovered window check failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        }
      } finally {
        write("\x1b[?1006l\x1b[?1000l")
      }
      const reportedMatch = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(rawMouse)
      const reportedCell = reportedMatch ? { col: Number(reportedMatch[1]), row: Number(reportedMatch[2]) } : undefined

      write(`${bytes}${PARKED}`)
      if (!(await source.queryCursorPosition())) {
        return { ok: false, reading: unavailable(`Step ${step.name}: terminal did not answer cursor query`) }
      }
      if (settleAfterWriteMs > 0) await sleep(settleAfterWriteMs)

      // Check for any late arrival from an earlier step BEFORE posting this step's click.
      const strayBefore = checkStrayHits()
      if (strayBefore) {
        return {
          ok: false,
          reading: invalid(
            `Late request for earlier step ${strayBefore.late} (${strayBefore.url}) arrived before step ${step.name}`,
          ),
        }
      }

      // Re-check terminal size right before hovering/clicking.
      const sizeBeforeHover = await checkTerminalSize()
      if (!sizeBeforeHover.ok) {
        steps.push({
          step: step.name,
          col,
          row,
          point,
          ...(reportedCell ? { reportedCell } : {}),
          wordCells,
          ...(blank ? { blankCells: blank.cells } : {}),
          beforeRef: beforeFrame.ref,
          expectedSize: { rows, cols },
          ...(sizeBeforeHover.observed ? { observedSize: sizeBeforeHover.observed } : {}),
          layoutChanged: true,
          text,
          gesture: gesture.label,
          opened: "",
        })
        return { ok: false, reading: unavailable(LAYOUT_CHANGED_REASON) }
      }

      // Snapshot existing app windows and sheets right before this click so only NEW ones count as "asks first".
      const dialogsBefore = await driver.inspectDialogs().catch(() => undefined)
      const startCount = syncOtherRequests().length
      seenHits = startCount
      let hoverFrame: Awaited<ReturnType<typeof capture>> | undefined
      let placement: DrawnWordPlacementCheck = { ok: false, wordChanged: false }
      let sizeMovedAtHover: { readonly rows: number; readonly cols: number } | undefined
      let sizeFailedAtHover = false
      try {
        await driver.cmdClick(gesture.clickCount, point, async () => {
          const sizeAtHover = await checkTerminalSize()
          if (!sizeAtHover.ok) {
            sizeFailedAtHover = true
            sizeMovedAtHover = sizeAtHover.observed
            return false
          }
          hoverFrame = await capture({
            role: "control",
            label: `extensions.osc8: ${step.name} hover`,
            pixelGeometry: geometry,
            cells: wordCells,
            ...(blank ? { controlCells: blank.cells } : {}),
          })
          placement = checkDrawnWordPlacement(beforeFrame, hoverFrame, blank?.sameWidth ?? false)
          return placement.ok
        })
      } catch (error) {
        return {
          ok: false,
          reading: unavailable(
            `Step ${step.name}: ${gesture.label} was refused (window not on top or lost focus): ${error instanceof Error ? error.message : String(error)}`,
          ),
        }
      }

      if (sizeFailedAtHover) {
        steps.push({
          step: step.name,
          col,
          row,
          point,
          ...(reportedCell ? { reportedCell } : {}),
          wordCells,
          ...(blank ? { blankCells: blank.cells } : {}),
          beforeRef: beforeFrame.ref,
          expectedSize: { rows, cols },
          ...(sizeMovedAtHover ? { observedSize: sizeMovedAtHover } : {}),
          layoutChanged: true,
          text,
          gesture: gesture.label,
          opened: "",
        })
        return { ok: false, reading: unavailable(LAYOUT_CHANGED_REASON) }
      }

      if (!hoverFrame) {
        return {
          ok: false,
          reading: unavailable(`Step ${step.name}: hover picture before press was not taken`),
        }
      }

      const stepBase = {
        step: step.name,
        col,
        row,
        point,
        ...(reportedCell ? { reportedCell } : {}),
        wordCells,
        ...(blank ? { blankCells: blank.cells } : {}),
        beforeRef: beforeFrame.ref,
        hoverRef: hoverFrame.ref,
        wordChanged: placement.wordChanged,
        placement,
        expectedSize: { rows, cols },
        text,
        gesture: gesture.label,
      }

      if (!placement.ok) {
        steps.push({ ...stepBase, layoutChanged: true, opened: "" })
        return {
          ok: false,
          reading: unavailable(LAYOUT_CHANGED_REASON),
        }
      }

      const clickStart = now()
      let stepHits: LoopbackLinkHit[] = []
      while (now() - clickStart < waitAfterClickMs) {
        stepHits = stepHitsSince(startCount)
        const late = stepHits.find((hit) => hit.url !== step.expectedUrl && priorStepByUrl.has(hit.url))
        if (late) {
          seenHits = syncOtherRequests().length
          return {
            ok: false,
            reading: invalid(
              `Late request for earlier step ${priorStepByUrl.get(late.url)} (${late.url}) arrived during step ${step.name}; never counted for ${step.name}`,
            ),
          }
        }
        if (step.expectedUrl !== undefined && stepHits.some((hit) => hit.url === step.expectedUrl)) {
          break
        }
        await sleep(pollMs)
      }
      stepHits = stepHitsSince(startCount)
      seenHits = syncOtherRequests().length
      if (step.issueUrl) priorStepByUrl.set(step.issueUrl, step.name)

      // Re-check for late hits from earlier steps across the whole wait window.
      const lateAfter = stepHits.find((hit) => priorStepByUrl.get(hit.url) !== undefined && hit.url !== step.issueUrl)
      if (lateAfter) {
        return {
          ok: false,
          reading: invalid(
            `Late request for earlier step ${priorStepByUrl.get(lateAfter.url)} (${lateAfter.url}) arrived during step ${step.name}`,
          ),
        }
      }

      const opened = stepHits.map((hit) => hit.url).join("\n")
      steps.push({ ...stepBase, opened })

      // If nothing opened, check read-only whether this click created a NEW window or added a sheet ("asks first").
      if (opened === "") {
        const dialogsAfter = await driver.inspectDialogs().catch(() => undefined)
        // A question nobody looked for (or unreadable AXWindows/AXChildren/AXRole -> null) must never become a No.
        if (
          dialogsBefore === undefined ||
          dialogsAfter === undefined ||
          dialogsBefore.sheets === null ||
          dialogsAfter.sheets === null
        ) {
          return { ok: false, reading: unavailable(`Step ${step.name}: couldn't check whether the app asks first`) }
        } else {
          const beforeIds = otherWindowIds(dialogsBefore)
          const newWindows = dialogsAfter.otherWindows.filter(
            (row) => typeof row.id !== "number" || !beforeIds.has(row.id),
          )
          const newSheets = Math.max(0, dialogsAfter.sheets - dialogsBefore.sheets)
          if (newWindows.length > 0 || newSheets > 0) {
            const screenshotRef = await driver
              .captureDialog?.(`extensions.osc8: asks-first after ${step.name}`)
              .catch(() => undefined)
            const question = dialogsAfter.question ?? "confirmation dialog or sheet appeared (no readable AX text)"
            detail.asksFirst = {
              step: step.name,
              question,
              sheetsBefore: dialogsBefore.sheets,
              sheetsAfter: dialogsAfter.sheets,
              newSheets,
              newWindowCount: newWindows.length,
              ...(screenshotRef ? { screenshotRef } : {}),
            }
            return {
              ok: false,
              reading: unavailable(
                `Asks first: app showed a dialog after ${gesture.label} on ${step.name}: ${question}`,
              ),
            }
          }
        }
      }

      return { ok: true, opened }
    }

    const writeAt = (row: number, startCol: number, content: string) =>
      `\x1b[${row};1H\x1b[2K\x1b[${row};${Math.max(1, startCol)}H${content}`

    const wordStart = (col: number) => Math.max(1, Math.min(cols - WORD.length + 1, col - Math.floor(WORD.length / 2)))

    const bare = await runStep({
      name: "bare",
      render: (col, row) => {
        const startCol = wordStart(col)
        return {
          bytes: writeAt(row, startCol, WORD),
          text: WORD,
          wordCells: { top: row, bottom: row, left: startCol, right: startCol + WORD.length - 1 },
        }
      },
    })
    if (!bare.ok) return bare.reading

    const unknownUrl = address("unknown")
    const unknown = await runStep({
      name: "unknown",
      issueUrl: unknownUrl,
      render: (col, row) => {
        const startCol = wordStart(col)
        return {
          bytes: writeAt(row, startCol, `\x1b]99991;;${unknownUrl}\x07${WORD}\x1b]99991;;\x07`),
          text: WORD,
          wordCells: { top: row, bottom: row, left: startCol, right: startCol + WORD.length - 1 },
        }
      },
    })
    if (!unknown.ok) return unknown.reading

    // Order (#34529 Piece 32): bare, unknown, beside, target. An app that opens links inside its own
    // pane or tab (VS Code, cmux) then changes its layout only on the last click, never before beside.
    // "visible" runs only when "target" opened nothing, because only a No needs it.
    const besideUrl = address("beside")
    const beside = await runStep({
      name: "beside",
      issueUrl: besideUrl,
      render: (col, row) => {
        const prefixWidth = WORD.length + 3 // "link-word   " before "plain-word"
        if (col >= prefixWidth + 1 && cols >= prefixWidth + BESIDE_WORD.length) {
          const plainStart = Math.max(
            prefixWidth + 1,
            Math.min(cols - BESIDE_WORD.length + 1, col - Math.floor(BESIDE_WORD.length / 2)),
          )
          const startCol = plainStart - prefixWidth
          const wordCells = { top: row, bottom: row, left: plainStart, right: plainStart + BESIDE_WORD.length - 1 }
          return {
            bytes: writeAt(row, startCol, `\x1b]8;;${besideUrl}\x07${WORD}\x1b]8;;\x07   ${BESIDE_WORD}`),
            text: `${WORD}   ${BESIDE_WORD}`,
            wordCells,
            textRight: wordCells.right,
          }
        }
        const fullText = `${BESIDE_WORD}   ${WORD}`
        return {
          bytes: writeAt(row, 1, `${BESIDE_WORD}   \x1b]8;;${besideUrl}\x07${WORD}\x1b]8;;\x07`),
          text: fullText,
          wordCells: { top: row, bottom: row, left: 1, right: Math.min(cols, BESIDE_WORD.length) },
          textRight: Math.min(cols, fullText.length),
        }
      },
    })
    if (!beside.ok) return beside.reading

    const targetUrl = address("target")
    const target = await runStep({
      name: "target",
      expectedUrl: targetUrl,
      issueUrl: targetUrl,
      render: (col, row) => {
        const startCol = wordStart(col)
        return {
          bytes: writeAt(row, startCol, `\x1b]8;;${targetUrl}\x07${WORD}\x1b]8;;\x07`),
          text: WORD,
          wordCells: { top: row, bottom: row, left: startCol, right: startCol + WORD.length - 1 },
        }
      },
    })
    if (!target.ok) return target.reading

    if (target.opened !== "") {
      return {
        status: "measured",
        reader: "link-click",
        runId,
        bare: bare.opened,
        unknown: unknown.opened,
        beside: beside.opened,
        target: { opened: target.opened, expected: targetUrl },
        detail,
      }
    }

    const visibleUrl = address("visible")
    const visible = await runStep({
      name: "visible",
      expectedUrl: visibleUrl,
      issueUrl: visibleUrl,
      render: (col, row) => {
        const startCol = Math.max(
          1,
          Math.min(Math.max(1, cols - visibleUrl.length + 1), col - Math.floor(visibleUrl.length / 2)),
        )
        return {
          bytes: writeAt(row, startCol, visibleUrl),
          text: visibleUrl,
          wordCells: { top: row, bottom: row, left: startCol, right: Math.min(cols, startCol + visibleUrl.length - 1) },
        }
      },
    })
    if (!visible.ok) return visible.reading

    return {
      status: "measured",
      reader: "link-click",
      runId,
      bare: bare.opened,
      unknown: unknown.opened,
      beside: beside.opened,
      target: { opened: target.opened, expected: targetUrl },
      visible: { opened: visible.opened, expected: visibleUrl },
      detail,
    }
  } finally {
    syncOtherRequests()
    server.close()
  }
}
