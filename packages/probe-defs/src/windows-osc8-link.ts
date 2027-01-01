/**
 * Generic hosted Windows OSC 8 hyperlink probe using exact-cell pointer proof, cell pictures,
 * Ctrl+click, desktop window diff, and direct loopback-catcher self-test LAST (#34529 Piece 80 point 6).
 *
 * Reusable across any hosted Windows terminal: no terminal name or condition appears here;
 * only the collector wiring chooses which terminal attaches it.
 *
 * Order:
 * 1. Baseline capture of target word cells + adjacent same-width blank cells -> calibrated cell pixel center.
 * 2. Exact-cell pointer proof with mouse reports on (`1000` + `1003` + `1006`): a move and a click at that
 *    very cell arrive; then mouse reports off (`1006l`, `1003l`, `1000l`) and a move + key brings only the key.
 * 3. Pictures with mouse reports off:
 *    - SGR 4 underlined control vs plain control (proves the capture sees an underline on those exact cells).
 *    - Printed OSC 8 link with an unguessable single-use loopback URL -> must match plain (no underline).
 *    - Hover over the OSC 8 link cell -> must match printed (no change on hover).
 * 4. Ctrl+click at that cell (no other click anywhere): wait, then read our catcher and the list of visible windows.
 *    A new window or any other address -> Open, nothing pressed, also when the link's own address arrived. Otherwise,
 *    before the cursor question or any other write, send one guarded key "a" and read it back without writing first:
 *    in classic conhost with QuickEdit on, a click with mouse reports off may start a text selection that holds back
 *    every console write until a key arrives (explaining the run 53069241607 hang; not yet proven by a run). Only the
 *    hidden address alone and no new window -> Supported.
 * 5. Direct open as catcher proof LAST (so browser focus-steal never disturbs the terminal): open a fresh
 *    single-use loopback URL directly through the Windows URL handler; if it does not arrive (e.g. the
 *    default browser asks something first) -> press nothing, Open. Otherwise grade Unsupported (No) with all pictures retained.
 */
import { notTestedResult } from "./helpers.ts"
import { beginCaptureLifecycle, endCaptureLifecycle } from "./region-readback.ts"
import { sourceNow, sourceRandomUUID } from "./source-clock.ts"
import { frameDigests, type ObservationFrame, type ProbeCallbackResult, type TermProbeSource } from "./types.ts"

export const WINDOWS_OSC8_WORD = "link-word"
export const WINDOWS_OSC8_SETTLE_MS = 300
export const WINDOWS_OSC8_MIN_CLICK_WAIT_MS = 2_000
export const WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS = 30_000
/**
 * A No needs three times as long as opening a link directly takes, and that is only measured afterwards. So this waits
 * three times the longest direct opening we accept (run 53077125924 took 10,662 ms and had waited 30,025).
 */
export const WINDOWS_OSC8_CLICK_WAIT_MS = 3 * WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS

export interface WindowsOsc8VisibleWindow {
  readonly className: string
  readonly height: number
  readonly hwnd: string
  /** The run's own terminal window. A list without it is incomplete. */
  readonly own: boolean
  readonly ownerPid: number
  readonly width: number
}

/** The windows of `after` that `before` doesn't have, or why the two lists can't say it. */
export function windowsOpenedBetween(
  before: readonly WindowsOsc8VisibleWindow[],
  after: readonly WindowsOsc8VisibleWindow[],
): { readonly incomplete?: string; readonly opened: readonly WindowsOsc8VisibleWindow[] } {
  const without = [before, after].findIndex((list) => !list.some((win) => win.own))
  if (without >= 0) {
    return {
      incomplete: `the list of visible windows ${without === 0 ? "before" : "after"} it lacks our own console window`,
      opened: [],
    }
  }
  const known = new Set(before.map((win) => win.hwnd))
  return { opened: after.filter((win) => !known.has(win.hwnd)).map(normalizeWindow) }
}

export interface WindowsOsc8CatcherHit {
  readonly atMs: number
  readonly pathname: string
}

export interface WindowsOsc8LinkDriver {
  readonly injectMove: (x: number, y: number) => Promise<void>
  readonly injectClick: (button: 1, position: { readonly x: number; readonly y: number }) => Promise<void>
  readonly injectCtrlClick: (position: { readonly x: number; readonly y: number }) => Promise<void>
  readonly injectKey: (keys: string) => Promise<void>
  /**
   * Send one guarded key after Ctrl+click and read stdin back WITHOUT asking for the cursor (`CSI 6n`) first
   * (#34529 Piece 89 A): with QuickEdit on, a mouse click with reports off may start a console selection
   * (`CONSOLE_SELECTING`) that holds back every console write until a key arrives, so `readPressed`'s pre-press
   * `CSI 6n` would hang before the key is sent.
   */
  readonly readKeyAfterClick: (
    key: string,
    timeoutMs: number,
  ) => Promise<{ readonly raw: string; readonly reason: string }>
  /** Write a plain diagnostic line to stderr (`collector.log`), never to the console. */
  readonly logWarning?: (line: string) => void
  readonly listVisibleWindows: () => Promise<readonly WindowsOsc8VisibleWindow[]>
  readonly startCatcher: () => Promise<{ readonly baseUrl: string }>
  readonly readCatcherHits: () => Promise<readonly WindowsOsc8CatcherHit[]>
  readonly openDirect: (
    pathname: string,
    timeoutMs: number,
  ) => Promise<{ readonly arrived: boolean; readonly elapsedMs: number }>
  readonly closeCatcher: () => Promise<void>
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly settleAfterWriteMs?: number
  readonly waitAfterCtrlClickMs?: number
  readonly directOpenTimeoutMs?: number
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

const normalizeWindow = (win: WindowsOsc8VisibleWindow): WindowsOsc8VisibleWindow => ({
  className: win.className,
  height: win.height,
  hwnd: win.hwnd,
  own: win.own,
  ownerPid: win.ownerPid,
  width: win.width,
})

const frameEvidence = (frame: ObservationFrame) => ({
  ref: frame.ref,
  regionDigest: frameDigests(frame).cells ?? frameDigests(frame).whole,
})

/** Hosted Windows OSC 8 picture + pointer + Ctrl+click + direct-catcher-last probe. */
export async function windowsOsc8LinkResult(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const id = "extensions.osc8"
  const driver = ctx.windowsOsc8Link
  if (!driver) {
    return notTestedResult("No Windows OSC 8 link driver configured", { id })
  }
  const geometry = ctx.captureGeometry?.geometry
  if (!ctx.capture || ctx.captureKind === "text-cells" || !geometry) {
    return notTestedResult("Open: calibrated pixel capture is required for Windows OSC 8 link verification", { id })
  }
  if (!ctx.readInjected) {
    return notTestedResult("Open: injected-input reader is required for Windows OSC 8 pointer proof", { id })
  }

  const cols = Math.floor(geometry.textWidth / geometry.cellWidth)
  const rows = Math.floor(geometry.textHeight / geometry.cellHeight)
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 24 || rows < 5) {
    return notTestedResult(`Open: calibrated grid ${cols}x${rows} is too small for Windows OSC 8 verification`, {
      cols,
      rows,
    })
  }

  const sleep = driver.sleepMs ?? defaultSleep
  const settleMs = Math.max(0, driver.settleAfterWriteMs ?? WINDOWS_OSC8_SETTLE_MS)
  const waitAfterClickMs = Math.max(1, driver.waitAfterCtrlClickMs ?? WINDOWS_OSC8_CLICK_WAIT_MS)
  const directOpenTimeoutMs = Math.max(1, driver.directOpenTimeoutMs ?? WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS)

  // Keep the link word off row 1 so the cursor can park at (1, 1) cleanly out of the word crop.
  const targetRow = Math.min(4, Math.max(2, Math.floor(rows / 3)))
  const wordLeft = 5
  const wordRight = wordLeft + WINDOWS_OSC8_WORD.length - 1
  const targetCol = wordLeft + Math.floor(WINDOWS_OSC8_WORD.length / 2)
  const wordCells = { top: targetRow, bottom: targetRow, left: wordLeft, right: wordRight }
  const blankLeft = wordRight + 2
  const blankCells = {
    top: targetRow,
    bottom: targetRow,
    left: blankLeft,
    right: blankLeft + WINDOWS_OSC8_WORD.length - 1,
  }

  const captureWord = async (role: "control" | "target", label: string): Promise<ObservationFrame> =>
    ctx.capture!({
      role,
      label: `${id}: ${label}`,
      pixelGeometry: geometry,
      cells: wordCells,
      controlCells: blankCells,
    })

  const openWithFrame = (
    reason: string,
    evidence: Record<string, unknown>,
    frames?: ObservationFrame[],
    targetRef?: string,
  ): ProbeCallbackResult => {
    if (frames && targetRef) {
      return {
        pass: false,
        note: reason,
        response: JSON.stringify(evidence),
        tests: [{ id: "criterion", status: "probe-todo", reason }],
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "screenshot",
          frames,
          screenshotRef: targetRef,
          note: reason,
        },
      }
    }
    return notTestedResult(reason, evidence)
  }

  const shortId = () => sourceRandomUUID(ctx).slice(0, 12)
  let catcherStarted = false
  let mouseReportsOn = false
  let ctrlClickSent = false
  let postClickKeyArrived = false
  let warnedHeldBack = false
  const warnHeldBack = () => {
    if (warnedHeldBack) return
    warnedHeldBack = true
    driver.logWarning?.(
      "Windows OSC 8 probe exited after Ctrl+click and no key came back; the console may still hold back writes and the run may end without a record.\n",
    )
  }

  beginCaptureLifecycle(ctx)
  try {
    // 0. End any open link, clear the screen and take the baseline crop, which also gives the calibrated text origin.
    ctx.write("\x1b]8;;\x07\x1b[0m\x1b[2J\x1b[1;1H")
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered before baseline capture", { step: "baseline-cpr" })
    }
    if (settleMs > 0) await sleep(settleMs)
    const beforeFrame = await captureWord("control", "baseline cleared")
    const beforeDigest = frameDigests(beforeFrame).cells
    const beforeBlankDigest = beforeFrame.kind !== "text-cells" ? beforeFrame.controlRegionDigest : undefined
    const origin = beforeFrame.kind !== "text-cells" ? beforeFrame.cellCrop?.origin : undefined
    if (!beforeDigest || !origin) {
      return notTestedResult("Open: baseline capture lacks cell digest or calibrated text origin", { step: "baseline" })
    }

    const point = {
      x: origin.x + Math.floor((targetCol - 0.5) * geometry.cellWidth),
      y: origin.y + Math.floor((targetRow - 0.5) * geometry.cellHeight),
    }
    const parkPoint = {
      x: origin.x + Math.floor(0.5 * geometry.cellWidth),
      y: origin.y + Math.floor(0.5 * geometry.cellHeight),
    }

    // 1. Prove the pointer AT THAT VERY CELL with mouse reports ON, then turn mouse reports OFF.
    let reportedMoveCell: { readonly col: number; readonly row: number } | undefined
    let reportedClickCell: { readonly col: number; readonly row: number } | undefined
    try {
      ctx.write("\x1b[?1002l\x1b[?1000h\x1b[?1003h\x1b[?1006h")
      mouseReportsOn = true
      if (!(await ctx.queryCursorPosition())) {
        return notTestedResult("Open: cursor position was not answered after enabling mouse reports", {
          step: "pointer-enable",
        })
      }
      await driver.injectMove(parkPoint.x, parkPoint.y)
      if (!(await ctx.queryCursorPosition())) {
        return notTestedResult("Open: cursor position was not answered after parking pointer", {
          step: "pointer-park",
        })
      }

      // Move to the exact link cell + key 'a'; accept both M and m motion terminators for SGR 35.
      const moveOutcome = await ctx.readInjected(/a$/, 2000, async () => {
        await driver.injectMove(point.x, point.y)
        await driver.injectKey("a")
      })
      const moveMatch = /^(?:\x1b\[<35;\d+;\d+[Mm])*\x1b\[<35;(\d+);(\d+)[Mm]a$/.exec(moveOutcome.raw)
      if (!moveMatch) {
        return notTestedResult(
          `Open: pointer move to link cell (${targetCol},${targetRow}) did not report SGR motion`,
          { point, raw: moveOutcome.raw, targetCol, targetRow },
        )
      }
      const moveCol = Number(moveMatch[1])
      const moveRow = Number(moveMatch[2])
      if (moveRow !== targetRow || Math.abs(moveCol - targetCol) > 1) {
        return notTestedResult(
          `Open: pointer move aimed at link cell (${targetCol},${targetRow}) arrived at (${moveCol},${moveRow})`,
          { moveCol, moveRow, point, targetCol, targetRow },
        )
      }
      reportedMoveCell = { col: moveCol, row: moveRow }

      // Click at that very cell (up to 3 tries on empty, matching provePointer).
      let clickRaw = ""
      for (let attempt = 1; attempt <= 3 && clickRaw === ""; attempt += 1) {
        if (!(await ctx.queryCursorPosition())) {
          return notTestedResult("Open: cursor position was not answered before pointer click proof", {
            attempt,
            step: "pointer-click-cpr",
          })
        }
        clickRaw = (await ctx.readInjected(/\x1b\[<0;\d+;\d+m$/, 2000, () => driver.injectClick(1, point))).raw
      }
      const clickMatch = /^(?:\x1b\[<35;\d+;\d+[Mm])*\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(clickRaw)
      if (!clickMatch) {
        return notTestedResult(
          `Open: pointer click at link cell (${targetCol},${targetRow}) did not report SGR press and release`,
          { clickRaw, point, targetCol, targetRow },
        )
      }
      const clickCol = Number(clickMatch[1])
      const clickRow = Number(clickMatch[2])
      if (clickRow !== targetRow || Math.abs(clickCol - targetCol) > 1) {
        return notTestedResult(
          `Open: pointer click aimed at link cell (${targetCol},${targetRow}) arrived at (${clickCol},${clickRow})`,
          { clickCol, clickRow, point, targetCol, targetRow },
        )
      }
      reportedClickCell = { col: clickCol, row: clickRow }
    } finally {
      if (mouseReportsOn) {
        ctx.write("\x1b[?1006l\x1b[?1003l\x1b[?1000l")
        mouseReportsOn = false
      }
    }

    // Confirm mouse reports are truly OFF without clicking anywhere (move + key returns only 'a').
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered after disabling mouse reports", {
        step: "pointer-disable",
      })
    }
    await driver.injectMove(parkPoint.x, parkPoint.y)
    const quietMove = await ctx.readInjected(/a$/, 2000, async () => {
      await driver.injectMove(point.x, point.y)
      await driver.injectKey("a")
    })
    if (quietMove.raw !== "a") {
      return notTestedResult(
        `Open: with mouse reports off, moving to the link cell and pressing 'a' returned ${JSON.stringify(quietMove.raw)}`,
        { raw: quietMove.raw, step: "pointer-quiet" },
      )
    }
    await driver.injectMove(parkPoint.x, parkPoint.y)

    // 2. Pictures with mouse reports OFF: SGR 4 underline control, plain control, printed OSC 8, hover OSC 8.
    ctx.write(`\x1b[0m\x1b[2J\x1b[${targetRow};${wordLeft}H\x1b[4m${WINDOWS_OSC8_WORD}\x1b[24m\x1b[1;1H`)
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered after SGR 4 underline control", {
        step: "underline-control",
      })
    }
    if (settleMs > 0) await sleep(settleMs)
    const underlineFrame = await captureWord("control", "underline control")
    const underlineDigest = frameDigests(underlineFrame).cells

    ctx.write(`\x1b[0m\x1b[2J\x1b[${targetRow};${wordLeft}H${WINDOWS_OSC8_WORD}\x1b[1;1H`)
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered after plain text control", {
        step: "plain-control",
      })
    }
    if (settleMs > 0) await sleep(settleMs)
    const plainFrame = await captureWord("control", "plain control")
    const plainDigest = frameDigests(plainFrame).cells
    const plainBlankDigest = plainFrame.kind !== "text-cells" ? plainFrame.controlRegionDigest : undefined

    if (!underlineDigest || !plainDigest) {
      return notTestedResult("Open: underline or plain control capture lacked cell digest", { step: "controls" })
    }
    if (plainDigest === beforeDigest) {
      return notTestedResult("Open: plain word did not change the target cells from baseline", {
        beforeDigest,
        plainDigest,
      })
    }
    if (beforeBlankDigest !== undefined && plainBlankDigest !== undefined && plainBlankDigest !== beforeBlankDigest) {
      return notTestedResult("Open: blank cells beside the plain control word changed from baseline", {
        beforeBlankDigest,
        plainBlankDigest,
      })
    }
    if (underlineDigest === plainDigest) {
      return notTestedResult("Open: SGR 4 underline control looked identical to plain text on the target cells", {
        plainDigest,
        underlineDigest,
      })
    }

    // Start the loopback link catcher before printing the OSC 8 hyperlink.
    const { baseUrl } = await driver.startCatcher()
    catcherStarted = true
    const osc8Path = `/osc8-${shortId()}`
    const osc8Url = `${baseUrl}${osc8Path}`

    ctx.write(
      `\x1b[0m\x1b[2J\x1b[${targetRow};${wordLeft}H\x1b]8;;${osc8Url}\x07${WINDOWS_OSC8_WORD}\x1b]8;;\x07\x1b[1;1H`,
    )
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered after printing OSC 8 link", {
        step: "printed-osc8",
      })
    }
    if (settleMs > 0) await sleep(settleMs)
    const printedFrame = await captureWord("target", "printed OSC 8")
    const printedDigest = frameDigests(printedFrame).cells
    const printedBlankDigest = printedFrame.kind !== "text-cells" ? printedFrame.controlRegionDigest : undefined

    if (!printedDigest) {
      return notTestedResult("Open: printed OSC 8 capture lacked cell digest", { step: "printed-osc8" })
    }
    if (
      beforeBlankDigest !== undefined &&
      printedBlankDigest !== undefined &&
      printedBlankDigest !== beforeBlankDigest
    ) {
      return notTestedResult("Open: blank cells beside the printed OSC 8 word changed from baseline", {
        beforeBlankDigest,
        printedBlankDigest,
      })
    }
    if (printedDigest !== plainDigest) {
      return openWithFrame(
        "OSC 8 link pixels differed from plain text when printed. Look at the picture.",
        { plainDigest, printedDigest, underlineDigest },
        [beforeFrame, underlineFrame, plainFrame, printedFrame],
        printedFrame.ref,
      )
    }

    // Hover over the OSC 8 link cell (mouse reports still OFF).
    await driver.injectMove(point.x, point.y)
    if (settleMs > 0) await sleep(settleMs)
    const hoverFrame = await captureWord("target", "hover OSC 8")
    const hoverDigest = frameDigests(hoverFrame).cells
    const hoverBlankDigest = hoverFrame.kind !== "text-cells" ? hoverFrame.controlRegionDigest : undefined
    if (!hoverDigest) {
      return notTestedResult("Open: hover OSC 8 capture lacked cell digest", { step: "hover-osc8" })
    }
    if (beforeBlankDigest !== undefined && hoverBlankDigest !== undefined && hoverBlankDigest !== beforeBlankDigest) {
      return notTestedResult("Open: blank cells beside the hovered OSC 8 word changed from baseline", {
        beforeBlankDigest,
        hoverBlankDigest,
      })
    }
    if (hoverDigest !== printedDigest) {
      return openWithFrame(
        "OSC 8 link pixels changed on hover. Look at the picture.",
        { hoverDigest, plainDigest, printedDigest, underlineDigest },
        [beforeFrame, underlineFrame, plainFrame, printedFrame, hoverFrame],
        hoverFrame.ref,
      )
    }

    // 3. Ctrl+click on the OSC 8 link (mouse reports OFF; no other click anywhere).
    const windowsBefore = await driver.listVisibleWindows()
    const listed = windowsOpenedBetween(windowsBefore, windowsBefore)
    if (listed.incomplete) return notTestedResult(`Open: ${listed.incomplete}`, { step: "windows-before" })
    const hitsBeforeClick = await driver.readCatcherHits()
    if (hitsBeforeClick.length > 0) {
      return notTestedResult("Open: loopback link catcher already had hits before Ctrl+click", {
        hitsBeforeClick: hitsBeforeClick.length,
      })
    }

    const ctrlClickSentAt = sourceNow(ctx)
    ctrlClickSent = true
    await driver.injectCtrlClick(point)
    await sleep(waitAfterClickMs)
    const ctrlClickWaitedMs = Math.max(0, sourceNow(ctx) - ctrlClickSentAt)

    const hitsAfterClick = await driver.readCatcherHits()
    const osc8Hit = hitsAfterClick.find((hit) => hit.pathname === osc8Path)
    const frames: ObservationFrame[] = [beforeFrame, underlineFrame, plainFrame, printedFrame, hoverFrame]
    const { incomplete, opened } = windowsOpenedBetween(windowsBefore, await driver.listVisibleWindows())
    if (incomplete) {
      warnHeldBack()
      return openWithFrame(`Open: ${incomplete}`, { step: "windows-after" }, frames, hoverFrame.ref)
    }
    if (opened.length > 0) {
      warnHeldBack()
      return openWithFrame(
        `Open: a new visible desktop window appeared after Ctrl+click (${opened[0]!.className} ${opened[0]!.width}x${opened[0]!.height}); nothing pressed`,
        { addressArrived: osc8Hit !== undefined, newWindows: opened },
        frames,
        hoverFrame.ref,
      )
    }
    if (hitsAfterClick.some((hit) => hit.pathname !== osc8Path)) {
      warnHeldBack()
      return openWithFrame(
        "Open: Ctrl+click triggered an unexpected loopback path",
        { hits: hitsAfterClick.map((hit) => hit.pathname) },
        frames,
        hoverFrame.ref,
      )
    }
    let postClickKey: { readonly raw: string; readonly reason: string }
    try {
      postClickKey = await driver.readKeyAfterClick("a", 2000)
    } catch (error) {
      warnHeldBack()
      return openWithFrame(
        `Open: the guarded key after Ctrl+click was refused (${error instanceof Error ? error.message : String(error)})`,
        { step: "post-ctrl-click-key-refused" },
        frames,
        hoverFrame.ref,
      )
    }
    if (postClickKey.raw !== "a") {
      warnHeldBack()
      return openWithFrame(
        `Open: the key 'a' after Ctrl+click answered ${JSON.stringify(postClickKey.raw)} instead of "a"`,
        { raw: postClickKey.raw, reason: postClickKey.reason, step: "post-ctrl-click-key" },
        frames,
        hoverFrame.ref,
      )
    }
    postClickKeyArrived = true
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("Open: cursor position was not answered after Ctrl+click", { step: "post-ctrl-click-cpr" })
    }
    if (osc8Hit) {
      const note = "Ctrl+click on the OSC 8 link opened the exact hidden loopback address in our catcher."
      const observed = JSON.stringify({
        hoverOsc8: frameEvidence(hoverFrame),
        openedPath: osc8Hit.pathname,
        plainControl: frameEvidence(plainFrame),
        printedOsc8: frameEvidence(printedFrame),
        reportedClickCell,
        reportedMoveCell,
        underlineControl: frameEvidence(underlineFrame),
      })
      return {
        pass: true,
        note,
        response: JSON.stringify({
          ctrlClickWaitedMs,
          opened: true,
          reportedClickCell,
          reportedMoveCell,
        }),
        tests: [{ id: "criterion", status: "supported", reason: note }],
        observation: {
          outcome: "supported",
          assertionType: "screenshot",
          frames,
          screenshotRef: hoverFrame.ref,
          note,
        },
        assertions: [
          {
            assertionType: "screenshot",
            kind: "positive",
            expected: "Ctrl+click on the OSC 8 link opens the exact hidden loopback address",
            observed,
          },
        ],
      }
    }
    // 4. Direct open as proof of our own catcher LAST (browser taking focus cannot disturb the terminal).
    // If the default browser asks something on its first start, nothing is pressed and the row stays Open.
    const selfTestPath = `/selftest-${shortId()}`
    const direct = await driver.openDirect(selfTestPath, directOpenTimeoutMs)
    if (!direct.arrived) {
      return openWithFrame(
        "Open: direct link open did not reach our loopback catcher (browser may have prompted on first start); nothing pressed",
        { directElapsedMs: direct.elapsedMs, directOpenTimeoutMs },
        frames,
        hoverFrame.ref,
      )
    }

    // Nothing opened counts only after three times as long as a link really takes here.
    const neededWaitMs = Math.max(WINDOWS_OSC8_MIN_CLICK_WAIT_MS, direct.elapsedMs * 3)
    if (ctrlClickWaitedMs < neededWaitMs) {
      return openWithFrame(
        `Open: opening a link directly took ${direct.elapsedMs} ms, so ${ctrlClickWaitedMs} ms after the Ctrl+click was too short`,
        { ctrlClickWaitedMs, directElapsedMs: direct.elapsedMs, neededWaitMs },
        frames,
        hoverFrame.ref,
      )
    }

    const finalHits = await driver.readCatcherHits()
    if (finalHits.some((hit) => hit.pathname === osc8Path)) {
      return openWithFrame(
        "Open: the OSC 8 link address arrived late at our loopback catcher during direct self-test",
        { finalHits: finalHits.map((h) => h.pathname) },
        frames,
        hoverFrame.ref,
      )
    }

    const note =
      `Pointer move and click arrived at the link cell (${targetCol},${targetRow}) with mouse reports on; ` +
      `with reports off, OSC 8 matched plain text (no underline, while SGR 4 underlined visibly), ` +
      `hover left the cells unchanged, ${ctrlClickWaitedMs} ms after the Ctrl+click nothing had reached our catcher ` +
      `and the list of visible windows held no new one, and opening a link directly reached our catcher in ${direct.elapsedMs} ms.`
    const observed = JSON.stringify({
      before: frameEvidence(beforeFrame),
      ctrlClickWaitedMs,
      directSelfTestMs: direct.elapsedMs,
      hoverOsc8: frameEvidence(hoverFrame),
      plainControl: frameEvidence(plainFrame),
      printedOsc8: frameEvidence(printedFrame),
      reportedClickCell,
      reportedMoveCell,
      underlineControl: frameEvidence(underlineFrame),
    })
    return {
      pass: false,
      note,
      response: JSON.stringify({
        ctrlClickWaitedMs,
        directSelfTestMs: direct.elapsedMs,
        hoverMatchedPrinted: true,
        newWindowsAfterClick: 0,
        printedMatchedPlain: true,
        reportedClickCell,
        reportedMoveCell,
        underlineDifferedFromPlain: true,
      }),
      tests: [{ id: "criterion", status: "unsupported", reason: note }],
      observation: {
        outcome: "unsupported",
        assertionType: "screenshot",
        frames,
        screenshotRef: hoverFrame.ref,
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "negative",
          expected: "OSC 8 underlines or highlights on hover or opens its hidden loopback link on Ctrl+click",
          observed,
        },
      ],
    }
  } finally {
    if (ctrlClickSent && !postClickKeyArrived) {
      warnHeldBack()
    }
    if (mouseReportsOn) {
      ctx.write("\x1b[?1006l\x1b[?1003l\x1b[?1000l")
    }
    if (catcherStarted) {
      await driver.closeCatcher()
    }
    if (!ctrlClickSent || postClickKeyArrived) {
      endCaptureLifecycle(ctx)
    }
  }
}
