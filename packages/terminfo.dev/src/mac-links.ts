/**
 * Hosted macOS OSC 8 hyperlink verification by real Cmd-click (or Cmd-double-click for Terminal.app)
 * against a loopback-only HTTP server opened by macOS's default http handler (#34529 Piece 13).
 *
 * Every design detail follows @cpo/term 3d2d7c10:
 * - Per-app gesture chosen ahead of the run from the app's documentation, stored in `detail.gesture`,
 *   and used identically across all five steps of that app.
 * - Loopback server on 127.0.0.1:<ephemeral-port>, self-tested via `/usr/bin/open` before clicking;
 *   `waitAfterClickMs = max(2000, ceil(selfTestMs * 3))` is recorded in `detail.timing`.
 * - Single-use path per step (`/<key>-<step>`); a late request belonging to an earlier step makes the
 *   run open (`status: "invalid"`), never counted for the current step.
 * - After each hit Safari sits in front; before every click the driver re-fronts our window and proves
 *   it is on top (`front` + `requireTopmost` + `requireKeyWindow`). If Safari stays in front, the row
 *   stays open (`status: "unavailable"`). Nothing in Safari is ever closed or clicked.
 * - If a click opens nothing and the app opened a confirmation dialog/sheet, nothing is pressed: the
 *   question text and optional retained screenshot are recorded as `asks first` (`status: "unavailable"`).
 */
import { setTimeout as sleep } from "node:timers/promises"
import type { AppSemanticReading, TermProbeSource } from "@terminfo/probe-defs"

const FEATURE = "extensions.osc8"
const WORD = "link-word"
const BESIDE_WORD = "plain-word"
const MIN_WAIT_AFTER_CLICK_MS = 2_000
const DEFAULT_SELFTEST_TIMEOUT_MS = 10_000
const DEFAULT_POLL_MS = 50
const DEFAULT_SETTLE_AFTER_WRITE_MS = 600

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
      "VS Code Terminal Basics documentation (code.visualstudio.com, Links): Cmd+click on macOS to follow links.",
  },
  cursor: {
    appId: "cursor",
    clickCount: 1,
    label: "Cmd+click",
    documentation: "VS Code integrated terminal surface shipped by Cursor on macOS: Cmd+click to follow links.",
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

export function createLoopbackLinkServer(now: () => number = () => Date.now()): LoopbackLinkServer {
  const recorded: LoopbackLinkHit[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const parsed = new URL(req.url)
      recorded.push({
        url: `http://127.0.0.1:${server.port}${parsed.pathname}`,
        pathname: parsed.pathname,
        atMs: now(),
      })
      return new Response("ok\n", { status: 200, headers: { "content-type": "text/plain" } })
    },
  })
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    hits: () => [...recorded],
    close: () => {
      server.stop(true)
    },
  }
}

export interface MacLinkDialogCheck {
  readonly frontmostPid: number
  readonly otherWindows: readonly Record<string, unknown>[]
  readonly sheets: number
  readonly question: string | null
}

export interface MacLinkClickDriver {
  readonly appId: MacLinkAppId
  readonly refront: () => Promise<void>
  readonly cmdClick: (clickCount: 1 | 2) => Promise<void>
  readonly inspectDialogs: () => Promise<MacLinkDialogCheck>
  readonly openUrl: (url: string) => Promise<void>
  readonly captureDialog?: (label: string) => Promise<string | undefined>
  readonly createServer?: () => LoopbackLinkServer
  readonly now?: () => number
  readonly pollMs?: number
  readonly settleAfterWriteMs?: number
  readonly selfTestTimeoutMs?: number
  readonly minWaitAfterClickMs?: number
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
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    opener: "macOS default http handler against collector-owned 127.0.0.1 loopback HTTP server",
    gesture,
    steps,
  }
  const unavailable = (reason: string): AppSemanticReading => ({ status: "unavailable", reason, detail })
  const invalid = (reason: string): AppSemanticReading => ({ status: "invalid", reason, detail })

  const { input, readInjected } = source
  if (featureId !== FEATURE || !runId || !input || !readInjected) {
    return unavailable("Missing the link row, run id, or macOS mouse input")
  }

  const now = driver.now ?? (() => Date.now())
  const pollMs = driver.pollMs ?? DEFAULT_POLL_MS
  const settleAfterWriteMs = driver.settleAfterWriteMs ?? DEFAULT_SETTLE_AFTER_WRITE_MS
  const selfTestTimeoutMs = driver.selfTestTimeoutMs ?? DEFAULT_SELFTEST_TIMEOUT_MS
  const minWaitAfterClickMs = driver.minWaitAfterClickMs ?? MIN_WAIT_AFTER_CLICK_MS

  const server = (driver.createServer ?? (() => createLoopbackLinkServer(now)))()
  const key = runId.slice(0, 10)
  const address = (step: string) => `${server.baseUrl}/${key}-${step}`

  try {
    // 1. Live opener self-test before clicking the terminal: proves default http handler hits 127.0.0.1
    //    without a blocking system dialog, and measures the wait window (at least 3x self-test, >= 2s).
    const selftestUrl = address("selftest")
    const baselineCount = server.hits().length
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
      selftestHit = server
        .hits()
        .slice(baselineCount)
        .find((hit) => hit.url === selftestUrl)
      if (selftestHit) break
      await sleep(pollMs)
    }
    if (!selftestHit) {
      return unavailable(
        `macOS default http opener self-test did not request ${selftestUrl} within ${selfTestTimeoutMs} ms`,
      )
    }
    const selfTestMs = Math.max(1, selftestHit.atMs - selfTestStart)
    const waitAfterClickMs = Math.max(minWaitAfterClickMs, Math.ceil(selfTestMs * 3))
    detail.timing = { selfTestMs, waitAfterClickMs, multiplier: 3, minimumMs: minWaitAfterClickMs }

    const priorStepByUrl = new Map<string, string>([[selftestUrl, "selftest"]])
    let seenHits = server.hits().length

    const checkStrayHits = (allowedUrl?: string): { readonly late: string; readonly url: string } | undefined => {
      const fresh = server.hits().slice(seenHits)
      for (const hit of fresh) {
        if (allowedUrl !== undefined && hit.url === allowedUrl) continue
        const fromStep = priorStepByUrl.get(hit.url) ?? "unknown"
        return { late: fromStep, url: hit.url }
      }
      return undefined
    }

    const runStep = async (step: {
      readonly name: string
      readonly expectedUrl?: string
      readonly issueUrl?: string
      readonly render: (col: number, row: number) => { readonly bytes: string; readonly text: string }
    }): Promise<
      { readonly ok: true; readonly opened: string } | { readonly ok: false; readonly reading: AppSemanticReading }
    > => {
      // Re-front our terminal window after Safari (or prior step) and prove it is on top before any click.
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

      // Calibrate the exact (col, row) under the pointer with a plain SGR mouse click (re-checks topmost).
      write("\x1b[?1000h\x1b[?1006h")
      let raw = ""
      try {
        const reply = await readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 1000, () => input.injectClick(1))
        raw = reply.raw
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
      const cell = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(raw)
      if (!cell) {
        return {
          ok: false,
          reading: unavailable(`Step ${step.name}: click on the pane did not come back as one exact mouse report`),
        }
      }
      const [col, row] = [Number(cell[1]), Number(cell[2])]
      const { bytes, text } = step.render(col, row)
      write(bytes)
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

      const startCount = server.hits().length
      seenHits = startCount
      try {
        await driver.cmdClick(gesture.clickCount)
      } catch (error) {
        return {
          ok: false,
          reading: unavailable(
            `Step ${step.name}: ${gesture.label} was refused (window not on top or lost focus): ${error instanceof Error ? error.message : String(error)}`,
          ),
        }
      }

      const clickStart = now()
      let stepHits: LoopbackLinkHit[] = []
      while (now() - clickStart < waitAfterClickMs) {
        stepHits = server.hits().slice(startCount)
        const late = stepHits.find((hit) => hit.url !== step.expectedUrl && priorStepByUrl.has(hit.url))
        if (late) {
          seenHits = server.hits().length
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
      stepHits = server.hits().slice(startCount)
      seenHits = server.hits().length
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
      steps.push({ step: step.name, col, row, text, gesture: gesture.label, opened })

      // If nothing opened, check read-only whether the app opened a confirmation sheet/dialog ("asks first").
      if (opened === "") {
        const dialogs = await driver.inspectDialogs().catch(() => undefined)
        if (dialogs && (dialogs.otherWindows.length > 0 || dialogs.sheets > 0 || Boolean(dialogs.question))) {
          const screenshotRef = await driver
            .captureDialog?.(`extensions.osc8: asks-first after ${step.name}`)
            .catch(() => undefined)
          const question = dialogs.question ?? "confirmation dialog or sheet appeared (no readable AX text)"
          detail.asksFirst = {
            step: step.name,
            question,
            sheets: dialogs.sheets,
            otherWindowCount: dialogs.otherWindows.length,
            ...(screenshotRef ? { screenshotRef } : {}),
          }
          return {
            ok: false,
            reading: unavailable(`Asks first: app showed a dialog after ${gesture.label} on ${step.name}: ${question}`),
          }
        }
      }

      return { ok: true, opened }
    }

    const writeAt = (row: number, startCol: number, content: string) =>
      `\x1b[${row};1H\x1b[2K\x1b[${row};${Math.max(1, startCol)}H${content}`

    const bare = await runStep({
      name: "bare",
      render: (col, row) => ({
        bytes: writeAt(row, col - WORD.length + 3, WORD),
        text: WORD,
      }),
    })
    if (!bare.ok) return bare.reading

    const unknownUrl = address("unknown")
    const unknown = await runStep({
      name: "unknown",
      issueUrl: unknownUrl,
      render: (col, row) => ({
        bytes: writeAt(row, col - WORD.length + 3, `\x1b]99991;;${unknownUrl}\x07${WORD}\x1b]99991;;\x07`),
        text: WORD,
      }),
    })
    if (!unknown.ok) return unknown.reading

    const targetUrl = address("target")
    const target = await runStep({
      name: "target",
      expectedUrl: targetUrl,
      issueUrl: targetUrl,
      render: (col, row) => ({
        bytes: writeAt(row, col - WORD.length + 3, `\x1b]8;;${targetUrl}\x07${WORD}\x1b]8;;\x07`),
        text: WORD,
      }),
    })
    if (!target.ok) return target.reading

    // Write a real OSC 8 link AND a plain word right beside it, placing the clicked cell on the plain word BESIDE the link.
    const besideUrl = address("beside")
    const beside = await runStep({
      name: "beside",
      issueUrl: besideUrl,
      render: (col, row) => {
        if (col >= WORD.length + 4) {
          const prefixWidth = WORD.length + 3 // "link-word   " before "plain-word"
          const startCol = Math.max(1, col - prefixWidth - 2)
          return {
            bytes: writeAt(row, startCol, `\x1b]8;;${besideUrl}\x07${WORD}\x1b]8;;\x07   ${BESIDE_WORD}`),
            text: `${WORD}   ${BESIDE_WORD}`,
          }
        }
        return {
          bytes: writeAt(row, 1, `${BESIDE_WORD}   \x1b]8;;${besideUrl}\x07${WORD}\x1b]8;;\x07`),
          text: `${BESIDE_WORD}   ${WORD}`,
        }
      },
    })
    if (!beside.ok) return beside.reading

    const visibleUrl = address("visible")
    const visible = await runStep({
      name: "visible",
      expectedUrl: visibleUrl,
      issueUrl: visibleUrl,
      render: (col, row) => ({
        bytes: writeAt(row, col - Math.min(col - 1, Math.floor(visibleUrl.length / 2)), visibleUrl),
        text: visibleUrl,
      }),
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
    server.close()
  }
}
