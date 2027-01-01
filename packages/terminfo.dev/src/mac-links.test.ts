/**
 * @failure Hosted macOS OSC 8 Cmd-click misgrades a click beside the word as Yes/No, counts a late
 *   request from an earlier step, clicks while Safari stays in front, misses an "asks first" dialog,
 *   uses the wrong per-app gesture, or hits DeclaredUntestableCollision against appSemanticDeclarations (#34529 Piece 13).
 * @level l1
 * @consumer runProbeBatch -> extensions.osc8 -> readMacLinks -> createLoopbackLinkServer (hosted macOS only)
 * @testonly none
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { describe, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import type { InputFixture, PixelFrame, TermProbeSource } from "@terminfo/probe-defs"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { createDarwinLinkClickDriver } from "./darwin-input.ts"
import * as ownedTerminalModule from "./owned-terminal.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import {
  checkDrawnWordPlacement,
  MAC_LINK_GESTURES,
  readMacLinks,
  type LoopbackLinkHit,
  type LoopbackLinkServer,
  type MacLinkAppId,
  type MacLinkClickDriver,
  type MacLinkDialogCheck,
  type MacLinkPoint,
} from "./mac-links.ts"
import { runProbeBatch, selectAppProbes } from "./probes/unified.ts"

const FIVE_MAC_APPS: readonly [MacLinkAppId, string, 1 | 2][] = [
  ["cmux", "0.65.2", 1],
  ["terminal-app", "2.15", 2],
  ["com.microsoft.VSCode", "1.151.0", 1],
  ["cursor", "3.35.4", 1],
  ["warp", "v0.2026.12.09.08.19.stable_01", 1],
]

/** Track rendered rows from CUP + EL2 writes so hit-testing and before/hover digests match drawn screen state. */
function parseRenderedScreen(writes: readonly string[]): Map<number, Map<number, { ch: string; osc8?: string }>> {
  const screen = new Map<number, Map<number, { ch: string; osc8?: string }>>()
  for (const written of writes) {
    // Moving the cursor away afterwards draws nothing.
    const chunk = written.replace(/\x1b\[1;1H$/, "")
    const clearOnly = /^\x1b\[(\d+);1H\x1b\[2K$/.exec(chunk)
    if (clearOnly) {
      screen.delete(Number(clearOnly[1]))
      continue
    }
    const m = /\x1b\[(\d+);1H\x1b\[2K\x1b\[(\d+);(\d+)H([\s\S]*)$/.exec(chunk)
    if (!m) continue
    const row = Number(m[2])
    let col = Number(m[3])
    const body = m[4]!
    const line = new Map<number, { ch: string; osc8?: string }>()
    let activeOsc8: string | undefined
    let p = 0
    while (p < body.length) {
      if (body[p] === "\x1b" && body[p + 1] === "]") {
        const bel = body.indexOf("\x07", p + 2)
        if (bel === -1) break
        const osc = body.slice(p + 2, bel)
        if (osc.startsWith("8;;")) {
          const uri = osc.slice(3)
          activeOsc8 = uri === "" ? undefined : uri
        }
        p = bel + 1
        continue
      }
      line.set(col, { ch: body[p]!, ...(activeOsc8 ? { osc8: activeOsc8 } : {}) })
      col += 1
      p += 1
    }
    screen.set(row, line)
  }
  return screen
}

function hitTestDrawnPoint(
  writes: readonly string[],
  point: MacLinkPoint,
  origin: { readonly x: number; readonly y: number },
  cell: { readonly width: number; readonly height: number },
): { osc8Url?: string; visibleUrl?: string; col: number; row: number } {
  const col = Math.floor((point.x - origin.x) / cell.width) + 1
  const row = Math.floor((point.y - origin.y) / cell.height) + 1
  const screen = parseRenderedScreen(writes)
  const line = screen.get(row)
  if (!line) return { col, row }
  const atCell = line.get(col)
  const cols = [...line.keys()].sort((a, b) => a - b)
  const minCol = cols[0] ?? 1
  const maxCol = cols.at(-1) ?? 0
  let plain = ""
  for (let c = minCol; c <= maxCol; c++) plain += line.get(c)?.ch ?? " "
  const urlMatch = /http:\/\/127\.0\.0\.1:\d+\/\S+/.exec(plain)
  const offset = col - minCol
  const visibleUrl =
    urlMatch && offset >= urlMatch.index && offset < urlMatch.index + urlMatch[0].length ? urlMatch[0] : undefined
  return {
    col,
    row,
    ...(atCell?.osc8 ? { osc8Url: atCell.osc8 } : {}),
    ...(visibleUrl ? { visibleUrl } : {}),
  }
}

function fakeCaptureFrame(
  writes: readonly string[],
  request: {
    readonly label: string
    readonly cells?: { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number }
    readonly controlCells?: {
      readonly top: number
      readonly bottom: number
      readonly left: number
      readonly right: number
    }
  },
  origin: { readonly x: number; readonly y: number },
  cell: { readonly width: number; readonly height: number },
  grid: { readonly cols: number; readonly rows: number },
  index: number,
  options: { readonly wordNotDrawn?: boolean; readonly pageOverlayOnHover?: boolean } = {},
): PixelFrame {
  const { wordNotDrawn = false, pageOverlayOnHover = false } = options
  const screen = parseRenderedScreen(writes)
  const readRect = (rect?: {
    readonly top: number
    readonly bottom: number
    readonly left: number
    readonly right: number
  }) => {
    let slice = ""
    if (rect) {
      for (let r = rect.top; r <= rect.bottom; r++) {
        const line = screen.get(r)
        for (let c = rect.left; c <= rect.right; c++) {
          slice += line?.get(c)?.ch ?? " "
        }
      }
    }
    return slice
  }
  const isHover = request.label.endsWith(" hover")
  const slice = wordNotDrawn || (pageOverlayOnHover && isHover) ? "" : readRect(request.cells)
  const controlSlice = pageOverlayOnHover && isHover ? "" : readRect(request.controlCells)
  const hasInk = slice.trim().length > 0
  const controlHasInk = controlSlice.trim().length > 0
  const hex = (n: number) => n.toString(16).padStart(64, "0")
  const emptyBgDigest = `sha256:${hex(0x0001)}`
  const whiteOverlayDigest = `sha256:${hex(0xffff)}`
  const regionDigest =
    pageOverlayOnHover && isHover ? whiteOverlayDigest : hasInk ? `sha256:${hex(0x1000 + index)}` : emptyBgDigest
  const controlRegionDigest = request.controlCells
    ? pageOverlayOnHover && isHover
      ? whiteOverlayDigest
      : controlHasInk
        ? `sha256:${hex(0x2000 + index)}`
        : emptyBgDigest
    : undefined
  const ref = `sha256:${hex(0xa000 + index)}`
  const bg = pageOverlayOnHover && isHover ? "#ffffff" : "#191a1b"
  return {
    kind: "pixels",
    role: "control",
    label: request.label,
    capturedAt: 1_700_000_000_000 + index,
    ref,
    sourceRef: ref,
    pixelsDigest: ref,
    regionDigest,
    rendering: {
      background: bg,
      inkColour: hasInk ? "#d4d4d4" : bg,
      inkCount: hasInk ? slice.trim().length * 32 : 0,
      contrast: hasInk ? 180 : 0,
    },
    ...(controlRegionDigest ? { controlRegionDigest } : {}),
    cellCrop: {
      origin,
      basis: "calibration witnessed raster",
      cell,
      grid: { columns: grid.cols, rows: grid.rows },
      image: { width: origin.x + grid.cols * cell.width + 16, height: origin.y + grid.rows * cell.height + 16 },
    },
  }
}

interface HarnessOptions {
  readonly appId: MacLinkAppId
  readonly supportsOsc8?: boolean
  readonly supportsPlainUrl?: boolean
  readonly cols?: number
  readonly rows?: number
  readonly origin?: { readonly x: number; readonly y: number }
  readonly cell?: { readonly width: number; readonly height: number }
  readonly reportedRowDelta?: number
  readonly wordNotDrawn?: boolean
  readonly pageOverlayOnStep?: number
  readonly resizeAfterStep?: { readonly afterStep: number; readonly rows: number; readonly cols: number }
  readonly pointerMissesWord?: boolean
  readonly besideAlsoOpens?: boolean
  readonly lateTargetDuringVisible?: boolean
  readonly keepsOldLinks?: boolean
  readonly safariStaysInFrontOnStep?: number
  readonly refrontFailsOnCall?: number
  readonly asksFirstQuestion?: string
  readonly preExistingWindows?: readonly Record<string, unknown>[]
  readonly browserRequestsFavicon?: boolean
  readonly dialogLookFails?: boolean
  readonly dialogSheetsUnknown?: boolean
  readonly selftestStalls?: boolean
  readonly selftestDelayMs?: number
  readonly warmupTimeoutMs?: number
  readonly warmupDelayMs?: number
  readonly lateWarmupDuringBeside?: "timed-out" | "duplicate" | false
}

async function runOsc8ProbeThroughRealCaller(options: HarnessOptions) {
  const {
    appId,
    supportsOsc8 = true,
    supportsPlainUrl = true,
    cols = 80,
    rows = 24,
    origin = { x: 10, y: 39 },
    cell = { width: 8, height: 16 },
    reportedRowDelta = 0,
    wordNotDrawn = false,
    pageOverlayOnStep,
    resizeAfterStep,
    pointerMissesWord = false,
    besideAlsoOpens = false,
    lateTargetDuringVisible = false,
    keepsOldLinks = false,
    safariStaysInFrontOnStep,
    refrontFailsOnCall,
    asksFirstQuestion,
    preExistingWindows = [],
    browserRequestsFavicon = false,
    dialogLookFails = false,
    dialogSheetsUnknown = false,
    selftestStalls = false,
    selftestDelayMs = 20,
    warmupTimeoutMs = 250,
    warmupDelayMs = 15,
    lateWarmupDuringBeside = false,
  } = options

  const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
  if (!probe?.term) throw new Error("extensions.osc8 probe missing")

  const writes: string[] = []
  const clickCountsSeen: (1 | 2)[] = []
  const clickedPoints: MacLinkPoint[] = []
  const openedUrls: string[] = []
  const captureRefs: string[] = []
  let refrontCalls = 0
  let stepIndex = 0
  let captureIndex = 0
  let currentRows = rows
  let currentCols = cols
  let lastTargetUrl: string | undefined
  let warmupUrlSeen: string | undefined
  let dialogOpen = false
  let dialogScreenshots = 0
  let lastMousePoint: MacLinkPoint | undefined

  const hitLoopback = async (url: string) => {
    await fetch(url)
    if (browserRequestsFavicon) {
      const originUrl = new URL(url).origin
      await fetch(`${originUrl}/favicon.ico`)
      await fetch(`${originUrl}/apple-touch-icon.png`)
    }
  }

  const input: InputFixture = {
    mechanism: "CGEvent",
    injectKey: async () => {},
    injectClick: async (_button, position) => {
      lastMousePoint = position
    },
  }

  const driver: MacLinkClickDriver = {
    appId,
    settleAfterWriteMs: 0,
    pollMs: 10,
    warmupTimeoutMs,
    selfTestTimeoutMs: 250,
    minWaitAfterClickMs: 60,
    refront: async () => {
      refrontCalls++
      if (refrontFailsOnCall !== undefined && refrontCalls === refrontFailsOnCall) {
        throw new Error("Safari is still frontmost")
      }
      // First two refront calls are after warm-up and after self-test; step N is call N + 2.
      if (safariStaysInFrontOnStep !== undefined && refrontCalls === safariStaysInFrontOnStep + 2) {
        throw new Error("Safari is still frontmost")
      }
    },
    openUrl: async (url) => {
      openedUrls.push(url)
      if (url.endsWith("-warmup")) {
        warmupUrlSeen = url
        if (selftestStalls || lateWarmupDuringBeside === "timed-out") return
        if (warmupDelayMs > 0) await sleep(warmupDelayMs)
        await hitLoopback(url)
        return
      }
      if (selftestStalls) return
      if (selftestDelayMs > 0) await sleep(selftestDelayMs)
      await hitLoopback(url)
    },
    cmdClick: async (clickCount, point, beforePress) => {
      const shouldPress = await beforePress()
      if (!shouldPress) return
      clickCountsSeen.push(clickCount)
      clickedPoints.push(point)
      stepIndex++
      if (resizeAfterStep && stepIndex === resizeAfterStep.afterStep) {
        currentRows = resizeAfterStep.rows
        currentCols = resizeAfterStep.cols
      }
      // Step 3 is `beside` — optionally fire a late warm-up request: must land in otherRequests, never as a step.
      if (lateWarmupDuringBeside && stepIndex === 3 && warmupUrlSeen) {
        await hitLoopback(warmupUrlSeen)
      }
      // Step 5 is `visible` — optionally fire a late hit from step 4 (`target`)!
      if (lateTargetDuringVisible && stepIndex === 5 && lastTargetUrl) {
        await hitLoopback(lastTargetUrl)
        return
      }
      if (pointerMissesWord) return
      const drawn = hitTestDrawnPoint(writes, point, origin, cell)
      // Warp: a cell that once held a link still opens it under new text.
      const kept = writes
        .map(
          (_, index) =>
            parseRenderedScreen(writes.slice(0, index + 1))
              .get(drawn.row)
              ?.get(drawn.col)?.osc8,
        )
        .find((url) => url !== undefined)
      const rendered = keepsOldLinks && kept ? { ...drawn, osc8Url: kept } : drawn
      if (rendered.osc8Url) lastTargetUrl = rendered.osc8Url
      if (asksFirstQuestion && (rendered.osc8Url || rendered.visibleUrl)) {
        dialogOpen = true
        return
      }
      if (besideAlsoOpens && stepIndex === 3) {
        // Simulate a broken negative control where clicking beside the link still opens a URL.
        const lastWrite = writes.at(-1) ?? ""
        const m = /http:\/\/127\.0\.0\.1:\d+\/[^\x07]+/.exec(lastWrite)
        if (m) await hitLoopback(m[0])
        return
      }
      // Step 4 (`target`): if lateTargetDuringVisible, delay sending target until step 5 (`visible`).
      if (lateTargetDuringVisible && stepIndex === 4) {
        return
      }
      if (rendered.osc8Url && supportsOsc8) {
        await hitLoopback(rendered.osc8Url)
      } else if (rendered.visibleUrl && supportsPlainUrl) {
        await hitLoopback(rendered.visibleUrl)
      }
    },
    inspectDialogs: async (): Promise<MacLinkDialogCheck> => {
      if (dialogLookFails) throw new Error("no Accessibility answer")
      return dialogOpen
        ? {
            frontmostPid: 4242,
            otherWindows: [...preExistingWindows, { id: 901, x: 100, y: 100, width: 320, height: 140 }],
            sheets: 1,
            question: asksFirstQuestion ?? null,
          }
        : {
            frontmostPid: 4242,
            otherWindows: [...preExistingWindows],
            sheets: dialogSheetsUnknown ? null : 0,
            question: preExistingWindows.length > 0 ? "Pre-existing helper window" : null,
          }
    },
    captureDialog: async () => {
      dialogScreenshots++
      return "artifacts/dialog-asks-first.png"
    },
  }

  const runId = "0123456789abcdef0123456789abcdef"
  const source: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows,
    cols,
    readSystemSize: async () => ({ rows: currentRows, cols: currentCols }),
    captureGeometry: {
      geometry: {
        cellWidth: cell.width,
        cellHeight: cell.height,
        textWidth: cols * cell.width,
        textHeight: rows * cell.height,
      },
      source: "measured by complete raster calibration",
    },
    capture: async (request) => {
      captureIndex++
      const frame = fakeCaptureFrame(writes, request, origin, cell, { cols, rows }, captureIndex, {
        wordNotDrawn,
        pageOverlayOnHover: pageOverlayOnStep !== undefined && stepIndex + 1 === pageOverlayOnStep,
      })
      captureRefs.push(frame.ref)
      return frame
    },
    write: (text) => void writes.push(text),
    queryCursorPosition: async () => ({ row: Math.floor(rows / 2), col: Math.floor(cols / 2) }),
    measureRenderedWidth: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    readInput: async () => null,
    readInjected: async (_pattern, _timeoutMs, inject) => {
      await inject()
      const p = lastMousePoint ?? { x: origin.x + 20, y: origin.y + 20 }
      const c = Math.floor((p.x - origin.x) / cell.width) + 1
      const r = Math.floor((p.y - origin.y) / cell.height) + 1 + reportedRowDelta
      const raw = `\x1b[<0;${c};${r}M\x1b[<0;${c};${r}m`
      return {
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        match: /^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/.exec(raw),
        reason: "reply",
      }
    },
    utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
    locale: () => "en_US.UTF-8",
    input,
    readAppSemanticState: (featureId, write) => readMacLinks(featureId, runId, source, write, driver),
  }

  const result = await probe.term(source)
  return { result, clickCountsSeen, clickedPoints, openedUrls, refrontCalls, dialogScreenshots, writes, captureRefs }
}

describe("hosted macOS OSC 8 Cmd-click reader (Piece 13)", () => {
  test.each(FIVE_MAC_APPS)(
    "%s (%s) uses documented gesture (clickCount=%i), passes Yes/No through extensions.osc8, and omits Untestable only when reader is installed",
    async (appId, version, expectedClicks) => {
      // With a reviewed Untestable declaration for this app/version: kept when no click reader is installed,
      // omitted ONLY when hasOsc8ClickReader is true (so unified.ts never fires DeclaredUntestableCollision).
      const reviewedRows = [
        {
          kind: "term" as const,
          id: appId,
          version,
          os: "macos" as const,
          featureId: "extensions.osc8",
          reason: "Untestable (no way): fixture reviewed declaration",
          reviewed: { on: "2026-12-30", build: `${appId} ${version}` },
        },
      ]
      expect(
        appSemanticDeclarations({ kind: "term", id: appId, version, os: "macos" }, undefined, reviewedRows)[
          "extensions.osc8"
        ],
      ).toMatch(/Untestable \(no way\)/)
      expect(
        appSemanticDeclarations({ kind: "term", id: appId, version, os: "macos" }, undefined, reviewedRows, {
          hasOsc8ClickReader: true,
        })["extensions.osc8"],
      ).toBeUndefined()

      // Yes: bare, unknown, beside, target (stops once target opens our address; visible is omitted on Yes).
      const yes = await runOsc8ProbeThroughRealCaller({ appId, supportsOsc8: true, supportsPlainUrl: false })
      expect(yes.result.pass).toBe(true)
      expect(yes.result.observation?.outcome).toBe("supported")
      expect(yes.clickCountsSeen).toEqual([expectedClicks, expectedClicks, expectedClicks, expectedClicks])
      expect(yes.refrontCalls).toBe(6)
      const yesReading = JSON.parse(yes.result.response!) as {
        visible?: { opened: string; expected: string }
        detail: {
          steps: Array<{ step: string }>
          gesture: { clickCount: number; documentation: string }
          warmup: { url: string; arrived: boolean; warmupMs: number }
          timing: { selfTestMs: number; waitAfterClickMs: number }
        }
      }
      expect(yesReading.detail.steps.map((s) => s.step)).toEqual(["bare", "unknown", "beside", "target"])
      expect(yesReading.visible).toBeUndefined()
      expect(yesReading.detail.gesture).toEqual(MAC_LINK_GESTURES[appId])
      expect(yesReading.detail.warmup.url).toMatch(/-warmup$/)
      expect(yesReading.detail.warmup.arrived).toBe(true)
      expect(yesReading.detail.timing.waitAfterClickMs).toBeGreaterThanOrEqual(yesReading.detail.timing.selfTestMs * 3)

      // No: plain full address opens in the same run (step 5 visible), OSC 8 linked word does not.
      const no = await runOsc8ProbeThroughRealCaller({ appId, supportsOsc8: false, supportsPlainUrl: true })
      expect(no.result.pass).toBe(false)
      expect(no.result.observation?.outcome).toBe("unsupported")
      expect(no.clickCountsSeen).toEqual([
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
        expectedClicks,
      ])
      const noReading = JSON.parse(no.result.response!) as {
        visible?: { opened: string; expected: string }
        detail: { steps: Array<{ step: string }> }
      }
      expect(noReading.detail.steps.map((s) => s.step)).toEqual(["bare", "unknown", "beside", "target", "visible"])
      expect(noReading.visible?.opened).toBe(noReading.visible?.expected)
    },
  )

  test("a click beside the word gives open: miss -> probe-todo (never No), beside-opens -> probe-invalid (never Yes)", async () => {
    // 1. Click misses the word (lands beside it on blank space) -> neither linked word nor plain URL opens -> open (probe-todo).
    const missed = await runOsc8ProbeThroughRealCaller({ appId: "cmux", pointerMissesWord: true })
    expect(missed.result.observation).toBeUndefined()
    expect(missed.result.tests?.[0]?.status).toBe("probe-todo")
    expect(missed.result.tests?.[0]?.reason).toMatch(/Neither the OSC 8 link nor the plain address opened/)

    // 2. Plain word beside the linked word ALSO opens an address -> open (probe-invalid), never Yes.
    const besideOpened = await runOsc8ProbeThroughRealCaller({ appId: "warp", besideAlsoOpens: true })
    expect(besideOpened.result.observation).toBeUndefined()
    expect(besideOpened.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(besideOpened.result.tests?.[0]?.reason).toMatch(/plain word beside the link opened an address/)

    // 3. Even on a narrow 20-column grid, the beside step puts plain-word under the pointer and link-word beside it -> Yes stays clean.
    const narrow = await runOsc8ProbeThroughRealCaller({ appId: "terminal-app", cols: 20, rows: 10 })
    expect(narrow.result.observation?.outcome).toBe("supported")
  })

  test("Piece 28: Warp numbers (origin 17,46; cell 8x16; reported row 17, drawn row 16) aim at the drawn middle, record reportedCell and both picture refs, with no frames on observation", async () => {
    const warp = await runOsc8ProbeThroughRealCaller({
      appId: "warp",
      cols: 96,
      rows: 32,
      origin: { x: 17, y: 46 },
      cell: { width: 8, height: 16 },
      reportedRowDelta: 1, // Warp reports row 17 when drawn cell is row 16
      supportsOsc8: true,
      supportsPlainUrl: true,
    })
    expect(warp.result.pass).toBe(true)
    expect(warp.result.observation?.outcome).toBe("supported")
    // Piece 27: NO frames on the buffer_state observation, and parseObservation accepts the stored result.
    expect(warp.result.observation?.frames).toBeUndefined()
    const featureId = "extensions.osc8"
    const assertions = warp.result.assertions!.map((a) => ({ ...a, featureId, rawReplyRef: featureId }))
    expect(
      parseObservation(
        { ...warp.result.observation, featureId, rawReplyRef: featureId },
        "run",
        new Set([featureId]),
        { [featureId]: warp.result.response! },
        assertions as never,
        warp.captureRefs,
        [],
      ).outcome,
    ).toBe("supported")

    // Exact middle of the 4 Yes steps (bare, unknown, beside, target): rows 12, 14, 16, 18 -> y = 230, 262, 294, 326.
    expect(warp.clickedPoints).toEqual([230, 262, 294, 326].map((y) => ({ x: 173, y })))
    const reading = JSON.parse(warp.result.response!) as {
      detail: {
        steps: Array<{
          step: string
          col: number
          row: number
          point: MacLinkPoint
          reportedCell?: { col: number; row: number }
          beforeRef: string
          hoverRef: string
          wordChanged: boolean
        }>
      }
    }
    expect(reading.detail.steps).toHaveLength(4)
    for (const [index, s] of reading.detail.steps.entries()) {
      expect(s.col).toBe(20)
      expect(s.row).toBe(12 + index * 2)
      expect(s.point).toEqual(warp.clickedPoints[index])
      expect(s.reportedCell).toEqual({ col: 20, row: s.row + 1 })
      expect(s.beforeRef).toMatch(/^sha256:/)
      expect(s.hoverRef).toMatch(/^sha256:/)
      expect(s.hoverRef).not.toBe(s.beforeRef)
      expect(s.wordChanged).toBe(true)
    }
  })

  // cmux 0.65.2, run 52933218059: the first opened address took the right half of the window.
  test("every word and click stays in the left half, and Yes stops after target in bare/unknown/beside/target order", async () => {
    const cmux = await runOsc8ProbeThroughRealCaller({ appId: "cmux", cols: 94, rows: 36, supportsOsc8: true })
    const { steps } = (
      JSON.parse(cmux.result.response!) as {
        detail: { steps: Array<{ step: string; col: number; wordCells: { left: number; right: number } }> }
      }
    ).detail
    expect(steps.map((s) => s.step)).toEqual(["bare", "unknown", "beside", "target"])
    // Our own cursor stands in the first row whenever a picture is taken, never in the word's cells.
    const drawn = cmux.writes.filter((text) => text.includes("\x1b[2K"))
    expect(drawn).toHaveLength(8)
    for (const text of drawn) expect(text.endsWith("\x1b[1;1H")).toBe(true)
    for (const { col, wordCells } of steps) {
      expect(wordCells.left).toBeGreaterThanOrEqual(1)
      expect(wordCells.right).toBeLessThan(94 / 2)
      expect(col).toBeGreaterThanOrEqual(wordCells.left)
      expect(col).toBeLessThanOrEqual(wordCells.right)
    }
  })

  test("Piece 32: when the word is not drawn under the pointer, the click is cancelled and the row stays open naming layout change", async () => {
    const undrawn = await runOsc8ProbeThroughRealCaller({
      appId: "warp",
      cols: 96,
      rows: 32,
      origin: { x: 17, y: 46 },
      cell: { width: 8, height: 16 },
      wordNotDrawn: true,
    })
    expect(undrawn.result.observation).toBeUndefined()
    expect(undrawn.result.tests?.[0]?.status).toBe("probe-todo")
    expect(undrawn.result.tests?.[0]?.reason).toBe("The app changed its layout during the test.")
    // Click was cancelled before pressing when before/hover cells matched.
    expect(undrawn.clickCountsSeen).toEqual([])
    const reading = JSON.parse(undrawn.result.response!) as {
      detail: { steps: Array<{ beforeRef: string; hoverRef: string; wordChanged: boolean; opened: string }> }
    }
    expect(reading.detail.steps).toHaveLength(1)
    expect(reading.detail.steps[0]?.beforeRef).toMatch(/^sha256:/)
    expect(reading.detail.steps[0]?.hoverRef).toMatch(/^sha256:/)
    expect(reading.detail.steps[0]?.wordChanged).toBe(false)
    expect(reading.detail.steps[0]?.opened).toBe("")
  })

  test("Piece 28: createDarwinLinkClickDriver holds Cmd across hover-ready -> beforePress -> press or cancel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "piece28-helper-"))
    const helperPath = join(dir, "fake-helper.sh")
    const tracePath = join(dir, "trace.log")
    writeFileSync(
      helperPath,
      [
        "#!/bin/sh",
        `printf 'argv:%s\\n' "$*" >> "${tracePath}"`,
        'echo "hover-ready owned=true pid=$3 window=$4 frontmost=true front-window=true key=true point=$6,$7"',
        "read -r cmd",
        `printf 'stdin:%s\\n' "$cmd" >> "${tracePath}"`,
        'if [ "$cmd" = "press" ]; then echo "posted=cmd-click count=1"; else echo "cancelled=cmd-click"; fi',
      ].join("\n"),
    )
    chmodSync(helperPath, 0o755)
    try {
      const logs: string[] = []
      const driver = createDarwinLinkClickDriver({
        appId: "warp",
        helperPath,
        appPid: 4242,
        windowId: 77,
        log: (line) => logs.push(line),
      })
      const order: string[] = []
      await driver.cmdClick(1, { x: 397, y: 294 }, async () => {
        order.push("capture-while-cmd-held")
        return true
      })
      await driver.cmdClick(2, { x: 397, y: 294 }, async () => {
        order.push("capture-cancel")
        return false
      })
      expect(order).toEqual(["capture-while-cmd-held", "capture-cancel"])
      const trace = readFileSync(tracePath, "utf8").trim().split("\n")
      expect(trace).toEqual([
        "argv:mouse cmd-click 4242 77 single 397 294 --hold-for-shot",
        "stdin:press",
        "argv:mouse cmd-click 4242 77 double 397 294 --hold-for-shot",
        "stdin:cancel",
      ])
      expect(logs.some((l) => l.startsWith("hover-ready "))).toBe(true)
      expect(logs.some((l) => l.startsWith("posted=cmd-click "))).toBe(true)
      expect(logs.some((l) => l.startsWith("cancelled=cmd-click"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an app that keeps an old link under new text still gets its Yes: no step writes where an earlier one did (Warp, run 52948057264)", async () => {
    for (const rows of [39, 8]) {
      const run = await runOsc8ProbeThroughRealCaller({ appId: "warp", keepsOldLinks: true, rows })
      expect(run.result.observation?.outcome).toBe("supported")
      const used = (JSON.parse(run.result.response!).detail.steps as { row: number }[]).map((step) => step.row)
      expect(new Set(used).size).toBe(4)
      expect(Math.min(...used)).toBeGreaterThan(1)
      expect(Math.max(...used)).toBeLessThan(rows)
    }
  })

  test("a late request from an earlier step makes the run open (never counted for the current step)", async () => {
    const late = await runOsc8ProbeThroughRealCaller({ appId: "warp", lateTargetDuringVisible: true })
    expect(late.result.observation).toBeUndefined()
    expect(late.result.tests?.[0]?.status).toBe("probe-invalid")
    expect(late.result.tests?.[0]?.reason).toMatch(/Late request for earlier step target/)
  })

  test("Piece 32: stops without clicking when terminal rows/cols shrink or a blank web page paints over the word, and lets VS Code pass when target shrinks it last", async () => {
    // 1. Mid-test resize (e.g. 39 -> 11 rows after step 2) refuses step 3 (`beside`) without clicking.
    const shrunkEarly = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      cols: 133,
      rows: 39,
      resizeAfterStep: { afterStep: 2, rows: 11, cols: 133 },
    })
    expect(shrunkEarly.result.observation).toBeUndefined()
    expect(shrunkEarly.result.tests?.[0]?.status).toBe("probe-todo")
    expect(shrunkEarly.result.tests?.[0]?.reason).toBe("The app changed its layout during the test.")
    expect(shrunkEarly.clickCountsSeen).toHaveLength(2)

    // 2. VS Code 52965123473 `beside` failure mode: a white page paints over wordCells + blankCells between before
    //    and hover (regionDigest changes, but inkCount = 0, bg flips #191a1b -> #ffffff, controlRegionDigest changes).
    const pageOverlay = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      cols: 133,
      rows: 39,
      pageOverlayOnStep: 3,
    })
    expect(pageOverlay.result.observation).toBeUndefined()
    expect(pageOverlay.result.tests?.[0]?.status).toBe("probe-todo")
    expect(pageOverlay.result.tests?.[0]?.reason).toBe("The app changed its layout during the test.")
    expect(pageOverlay.clickCountsSeen).toHaveLength(2)
    const overlayReading = JSON.parse(pageOverlay.result.response!) as {
      detail: {
        steps: Array<{ step: string; wordChanged: boolean; placement?: { ok: boolean; wordInkCount?: number } }>
      }
    }
    expect(overlayReading.detail.steps[2]?.step).toBe("beside")
    expect(overlayReading.detail.steps[2]?.wordChanged).toBe(true)
    expect(overlayReading.detail.steps[2]?.placement?.ok).toBe(false)
    expect(overlayReading.detail.steps[2]?.placement?.wordInkCount).toBe(0)

    // 3. Direct unit proof of checkDrawnWordPlacement against the exact 52965123473 `beside` and cmux `visible` shapes.
    const solidBefore = {
      kind: "pixels" as const,
      role: "control" as const,
      label: "before",
      capturedAt: 1,
      ref: "sha256:01",
      regionDigest: "sha256:dark-empty",
      controlRegionDigest: "sha256:dark-empty",
      rendering: { background: "#121314", inkColour: "#121314", inkCount: 0, contrast: 0 },
    }
    const whitePageHover = {
      kind: "pixels" as const,
      role: "control" as const,
      label: "hover",
      capturedAt: 2,
      ref: "sha256:02",
      regionDigest: "sha256:white-page",
      controlRegionDigest: "sha256:white-page",
      rendering: { background: "#ffffff", inkColour: "#ffffff", inkCount: 0, contrast: 0 },
    }
    expect(checkDrawnWordPlacement(solidBefore, whitePageHover, true)).toMatchObject({
      ok: false,
      wordChanged: true,
      wordInkCount: 0,
      backgroundMatched: false,
      blankUnchanged: false,
    })

    // 4. VS Code opens its browser tab ONLY on step 4 (`target`, LAST) and shrinks to 11 rows: Yes still passes cleanly.
    const vscodeYes = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      cols: 133,
      rows: 39,
      supportsOsc8: true,
      supportsPlainUrl: false,
      resizeAfterStep: { afterStep: 4, rows: 11, cols: 133 },
    })
    expect(vscodeYes.result.pass).toBe(true)
    expect(vscodeYes.result.observation?.outcome).toBe("supported")
    expect(vscodeYes.clickCountsSeen).toHaveLength(4)
  })

  test("browser /favicon.ico and /apple-touch-icon.png requests go into detail.otherRequests without breaking Yes or No", async () => {
    const yes = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      browserRequestsFavicon: true,
    })
    expect(yes.result.observation?.outcome).toBe("supported")
    const yesReading = JSON.parse(yes.result.response!) as {
      target: { opened: string; expected: string }
      detail: { otherRequests: Array<{ pathname: string }> }
    }
    expect(yesReading.target.opened).toBe(yesReading.target.expected)
    expect(yesReading.detail.otherRequests.map((r) => r.pathname)).toContain("/favicon.ico")
    expect(yesReading.detail.otherRequests.map((r) => r.pathname)).toContain("/apple-touch-icon.png")

    const no = await runOsc8ProbeThroughRealCaller({
      appId: "terminal-app",
      supportsOsc8: false,
      supportsPlainUrl: true,
      browserRequestsFavicon: true,
    })
    expect(no.result.observation?.outcome).toBe("unsupported")
    const noReading = JSON.parse(no.result.response!) as {
      visible: { opened: string; expected: string }
      detail: { otherRequests: Array<{ pathname: string }> }
    }
    expect(noReading.visible.opened).toBe(noReading.visible.expected)
    expect(noReading.detail.otherRequests.map((r) => r.pathname)).toContain("/favicon.ico")
  })

  test("pre-existing other windows do not trigger asks-first; only a new window or sheet after the click does", async () => {
    const preexisting = [{ id: 77, x: 0, y: 0, width: 200, height: 200 }]
    const yes = await runOsc8ProbeThroughRealCaller({
      appId: "warp",
      supportsOsc8: true,
      supportsPlainUrl: false,
      preExistingWindows: preexisting,
    })
    expect(yes.result.observation?.outcome).toBe("supported")
    expect(yes.dialogScreenshots).toBe(0)

    const asks = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      preExistingWindows: preexisting,
      asksFirstQuestion: "Do you want Code to open the external website?",
    })
    expect(asks.result.observation).toBeUndefined()
    expect(asks.result.tests?.[0]?.status).toBe("probe-todo")
    expect(asks.result.tests?.[0]?.reason).toContain("Asks first")
    expect(asks.dialogScreenshots).toBe(1)
  })

  test("an unavailable reading with detail from another app (not reader='link-click') still falls through to the ordinary OSC 8 probe", async () => {
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
    if (!probe?.term) throw new Error("extensions.osc8 probe missing")
    const writes: string[] = []
    const source: TermProbeSource = {
      kind: "live",
      now: () => Date.now(),
      randomUUID: () => "00000000-0000-4000-8000-000000000000",
      rows: 24,
      cols: 80,
      write: (text) => void writes.push(text),
      queryCursorPosition: async () => ({ row: 1, col: 5 }),
      measureRenderedWidth: async () => null,
      query: async () => null,
      queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryWithSentinel: async () => null,
      queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
      queryMode: async () => null,
      readInput: async () => null,
      utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
      locale: () => "en_US.UTF-8",
      readAppSemanticState: async () => ({
        status: "unavailable",
        reason: "No semantic reader for this App",
        detail: { commands: [], phases: [] },
      }),
    }
    const result = await probe.term(source)
    // Ordinary OSC 8 term probe ran (wrote OSC 8 link) instead of returning the semantic reader's unavailable reason.
    expect(writes.some((chunk) => chunk.includes("\x1b]8;;"))).toBe(true)
    expect(result.tests?.[0]?.reason).not.toBe("No semantic reader for this App")
  })

  test("asks first: a confirmation dialog opens nothing, presses nothing, captures a picture, and records the question as open", async () => {
    const question = "Do you want Code to open the external website?"
    const asks = await runOsc8ProbeThroughRealCaller({
      appId: "com.microsoft.VSCode",
      asksFirstQuestion: question,
    })
    expect(asks.result.observation).toBeUndefined()
    expect(asks.result.tests?.[0]?.status).toBe("probe-todo")
    expect(asks.result.tests?.[0]?.reason).toContain("Asks first")
    expect(asks.result.tests?.[0]?.reason).toContain(question)
    expect(asks.dialogScreenshots).toBe(1)
  })

  test("the links run after every other row, because the browser then stays in front", () => {
    const asked = ["extensions.osc8", "modes.deccolm", "extensions.osc52-clipboard", "modes.auto-wrap"]
    const order = (opensBrowser: boolean) =>
      selectAppProbes(asked, "cmux", opensBrowser).selected.map((probe) => probe.id)
    expect(order(true).at(-1)).toBe("extensions.osc8")
    expect(order(false)[0]).toBe("extensions.osc8")
  })

  test("a look for a question that fails leaves the row open, never a No", async () => {
    const blind = await runOsc8ProbeThroughRealCaller({ appId: "cmux", supportsOsc8: false, dialogLookFails: true })
    expect(blind.result.observation).toBeUndefined()
    expect(blind.result.tests?.[0]?.reason).toContain("couldn't check whether the app asks first")

    const unknownSheets = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: false,
      dialogSheetsUnknown: true,
    })
    expect(unknownSheets.result.observation).toBeUndefined()
    expect(unknownSheets.result.tests?.[0]?.reason).toContain("couldn't check whether the app asks first")
  })

  test("if Safari stays in front after warm-up, after self-test, before a click, or self-test stalls, the row stays open without clicking Safari", async () => {
    const afterWarmup = await runOsc8ProbeThroughRealCaller({ appId: "cmux", refrontFailsOnCall: 1 })
    expect(afterWarmup.result.observation).toBeUndefined()
    expect(afterWarmup.result.tests?.[0]?.status).toBe("probe-todo")
    expect(afterWarmup.result.tests?.[0]?.reason).toMatch(/after warm-up/)
    expect(afterWarmup.clickCountsSeen).toHaveLength(0)
    expect(afterWarmup.openedUrls).toHaveLength(1)

    const afterSelftest = await runOsc8ProbeThroughRealCaller({ appId: "cmux", refrontFailsOnCall: 2 })
    expect(afterSelftest.result.observation).toBeUndefined()
    expect(afterSelftest.result.tests?.[0]?.status).toBe("probe-todo")
    expect(afterSelftest.result.tests?.[0]?.reason).toMatch(/after self-test/)
    expect(afterSelftest.clickCountsSeen).toHaveLength(0)
    expect(afterSelftest.openedUrls).toHaveLength(2)

    const safariFront = await runOsc8ProbeThroughRealCaller({ appId: "cmux", safariStaysInFrontOnStep: 2 })
    expect(safariFront.result.observation).toBeUndefined()
    expect(safariFront.result.tests?.[0]?.status).toBe("probe-todo")
    expect(safariFront.result.tests?.[0]?.reason).toMatch(/Safari or another window stayed in front/)
    expect(safariFront.clickCountsSeen).toHaveLength(1)

    const stalled = await runOsc8ProbeThroughRealCaller({ appId: "cursor", selftestStalls: true, warmupTimeoutMs: 40 })
    expect(stalled.result.observation).toBeUndefined()
    expect(stalled.result.tests?.[0]?.status).toBe("probe-todo")
    expect(stalled.result.tests?.[0]?.reason).toMatch(/self-test did not request/)
    expect(stalled.clickCountsSeen).toHaveLength(0)
  })

  test("a late warm-up request counts as otherRequests, never as a step or late-step error", async () => {
    const timedOutWarmup = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      warmupTimeoutMs: 30,
      lateWarmupDuringBeside: "timed-out",
    })
    expect(timedOutWarmup.result.observation?.outcome).toBe("supported")
    const readingA = JSON.parse(timedOutWarmup.result.response!) as {
      beside: string
      detail: {
        warmup: { url: string; arrived: boolean }
        otherRequests: Array<{ url: string; pathname: string }>
      }
    }
    expect(readingA.beside).toBe("")
    expect(readingA.detail.warmup.arrived).toBe(false)
    expect(readingA.detail.otherRequests.map((r) => r.url)).toContain(readingA.detail.warmup.url)

    const duplicateWarmup = await runOsc8ProbeThroughRealCaller({
      appId: "cmux",
      supportsOsc8: true,
      supportsPlainUrl: false,
      lateWarmupDuringBeside: "duplicate",
    })
    expect(duplicateWarmup.result.observation?.outcome).toBe("supported")
    const readingB = JSON.parse(duplicateWarmup.result.response!) as {
      beside: string
      detail: {
        warmup: { url: string; arrived: boolean }
        otherRequests: Array<{ url: string; pathname: string }>
      }
    }
    expect(readingB.beside).toBe("")
    expect(readingB.detail.warmup.arrived).toBe(true)
    expect(readingB.detail.otherRequests.map((r) => r.url)).toContain(readingB.detail.warmup.url)
  })

  test("Safari cold start taking 25 s on warm-up and 0.4 s afterwards completes with a result under the row's real wallMs", async () => {
    const osc8Probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc8")
    expect(osc8Probe?.wallMs).toBe(270_000)

    vi.useFakeTimers()
    const writes: string[] = []
    const cols = 80
    const rows = 24
    const origin = { x: 10, y: 39 }
    const cell = { width: 8, height: 16 }
    let captureIndex = 0
    let lastMousePoint: MacLinkPoint | undefined
    const origWrite = process.stdout.write.bind(process.stdout)
    const origStdinEmit = process.stdin.emit.bind(process.stdin)
    let mouseOn = false
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      writes.push(text)
      if (text.includes("\x1b[?1000h")) mouseOn = true
      if (text.includes("\x1b[?1000l")) mouseOn = false
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[12;40R`)))
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T05:40:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows,
      cols,
      stdout: `${rows} ${cols}\n`,
      stderr: "",
    }
    const events: string[] = []
    const hits: LoopbackLinkHit[] = []
    const fakeServer: LoopbackLinkServer = {
      baseUrl: "http://127.0.0.1:49999",
      hits: () => [...hits],
      close: () => {},
    }
    let safariStarted = false
    const scheduleSafariFetch = (url: string) => {
      const delayMs = safariStarted ? 400 : 25_000
      safariStarted = true
      setTimeout(() => {
        const parsed = new URL(url)
        hits.push({ url, pathname: parsed.pathname, atMs: Date.now() })
      }, delayMs)
    }

    try {
      const startedAt = Date.now()
      const batchPromise = runProbeBatch({
        ids: ["extensions.osc8"],
        captureRunId: "0123456789abcdef0123456789abcdef",
        subject: { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
        ownedTerminal: {
          geometrySource: measuredGeometry.source,
          geometryAtGrant: measuredGeometry,
          summary: "{}",
          readGeometry: async () => measuredGeometry,
          dispose: async () => {},
        },
        prepareCapture: async ({ source }) => {
          source.captureGeometry = {
            geometry: {
              cellWidth: cell.width,
              cellHeight: cell.height,
              textWidth: cols * cell.width,
              textHeight: rows * cell.height,
            },
            source: "measured by complete raster calibration",
          }
        },
        capture: async (request) => {
          captureIndex++
          const frame = fakeCaptureFrame(writes, request, origin, cell, { cols, rows }, captureIndex)
          return { frame, trace: {} }
        },
        appDeclarations: appSemanticDeclarations(
          { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
          undefined,
          undefined,
          { hasOsc8ClickReader: true },
        ),
        input: {
          mechanism: "CGEvent",
          injectKey: async () => {},
          injectClick: async (_button, position) => {
            lastMousePoint = position
            if (mouseOn) {
              const p = lastMousePoint ?? { x: origin.x + 20, y: origin.y + 20 }
              const c = Math.floor((p.x - origin.x) / cell.width) + 1
              const r = Math.floor((p.y - origin.y) / cell.height) + 1
              queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[<0;${c};${r}M\x1b[<0;${c};${r}m`)))
            }
          },
        },
        // Use all production timing defaults: 60 s warm-up, 10 s self-test, 2 s min wait, 600 ms settle, 270 s wall.
        macLinkClick: {
          appId: "cmux",
          createServer: () => fakeServer,
          refront: async () => {
            events.push("refront")
          },
          openUrl: async (url) => {
            events.push(`open:${new URL(url).pathname}`)
            scheduleSafariFetch(url)
          },
          cmdClick: async (_clickCount, point, beforePress) => {
            const shouldPress = await beforePress()
            if (!shouldPress) return
            events.push("cmdClick")
            const rendered = hitTestDrawnPoint(writes, point, origin, cell)
            if (rendered.osc8Url) scheduleSafariFetch(rendered.osc8Url)
          },
          inspectDialogs: async () => ({ frontmostPid: 4242, otherWindows: [], sheets: 0, question: null }),
        },
      })

      // Advance simulated time across the 25 s warm-up + 0.4 s self-test + 5 click steps (~35 s total, > old 30 s wall).
      let finishedAt: number | undefined
      const tracked = batchPromise.then((res) => {
        finishedAt = Date.now()
        return res
      })
      await vi.advanceTimersByTimeAsync(45_000)
      const batch = await tracked
      const elapsedMs = (finishedAt ?? Date.now()) - startedAt
      expect(elapsedMs).toBeGreaterThan(30_000)
      expect(elapsedMs).toBeLessThan(40_000)

      const row = batch.results.find((entry) => entry.featureId === "extensions.osc8")
      expect(row?.status, row?.reason).toBe("supported")
      expect(batch.ungradedDiagnostics["extensions.osc8"]).toBeUndefined()

      // Warm-up took 25 s, self-test took 0.4 s, and warm-up never entered selfTestMs or waitAfterClickMs.
      const assertion = batch.assertions.find((entry) => entry.featureId === "extensions.osc8")
      const observed = JSON.parse(assertion?.observed ?? "{}") as {
        detail?: {
          warmup?: { url: string; arrived: boolean; warmupMs: number; timeoutMs: number }
          timing?: { selfTestMs: number; waitAfterClickMs: number }
        }
      }
      expect(observed.detail?.warmup?.url).toBe("http://127.0.0.1:49999/0123456789-warmup")
      expect(observed.detail?.warmup?.arrived).toBe(true)
      expect(observed.detail?.warmup?.warmupMs).toBe(25_000)
      expect(observed.detail?.warmup?.timeoutMs).toBe(60_000)
      expect(observed.detail?.timing?.selfTestMs).toBe(400)
      expect(observed.detail?.timing?.waitAfterClickMs).toBe(2_000)

      // Order proves re-front ran after warm-up AND after self-test before the first click.
      expect(events.slice(0, 6)).toEqual([
        "open:/0123456789-warmup",
        "refront",
        "open:/0123456789-selftest",
        "refront",
        "refront",
        "cmdClick",
      ])
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
      vi.useRealTimers()
    }
  })

  test("runProbeBatch wires macLinkClick through real offline replay with Warp drawn-vs-reported numbers and zero frames on observation", async () => {
    const writes: string[] = []
    const cols = 96
    const rows = 32
    const origin = { x: 17, y: 46 }
    const cell = { width: 8, height: 16 }
    let captureIndex = 0
    let lastMousePoint: MacLinkPoint | undefined
    const origWrite = process.stdout.write.bind(process.stdout)
    const origStdinEmit = process.stdin.emit.bind(process.stdin)
    let mouseOn = false
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
      writes.push(text)
      if (text.includes("\x1b[?1000h")) mouseOn = true
      if (text.includes("\x1b[?1000l")) mouseOn = false
      if (text.includes("\x1b[6n")) {
        queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[16;48R`)))
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stdout.write

    const verifiedSpy = vi.spyOn(ownedTerminalModule, "ownedTerminalVerifiedFor").mockReturnValue(true)
    const measuredGeometry = {
      status: "measured" as const,
      at: "2026-12-31T05:40:00.000Z",
      source: "stty size on a /dev/fd reopen of the verified output device" as const,
      rows,
      cols,
      stdout: `${rows} ${cols}\n`,
      stderr: "",
    }
    try {
      const batch = await runProbeBatch({
        ids: ["extensions.osc8"],
        captureRunId: "0123456789abcdef0123456789abcdef",
        subject: { kind: "term", id: "warp", version: "v0.2026.12.09.08.19.stable_01", os: "macos" },
        ownedTerminal: {
          geometrySource: measuredGeometry.source,
          geometryAtGrant: measuredGeometry,
          summary: "{}",
          readGeometry: async () => measuredGeometry,
          dispose: async () => {},
        },
        prepareCapture: async ({ source }) => {
          source.captureGeometry = {
            geometry: {
              cellWidth: cell.width,
              cellHeight: cell.height,
              textWidth: cols * cell.width,
              textHeight: rows * cell.height,
            },
            source: "measured by complete raster calibration",
          }
        },
        capture: async (request) => {
          captureIndex++
          const frame = fakeCaptureFrame(writes, request, origin, cell, { cols, rows }, captureIndex)
          return { frame, trace: {} }
        },
        appDeclarations: appSemanticDeclarations(
          { kind: "term", id: "warp", version: "v0.2026.12.09.08.19.stable_01", os: "macos" },
          undefined,
          undefined,
          { hasOsc8ClickReader: true },
        ),
        input: {
          mechanism: "CGEvent",
          injectKey: async () => {},
          injectClick: async (_button, position) => {
            lastMousePoint = position
            if (mouseOn) {
              // Simulate Warp reporting row 17 for a click inside drawn row 16.
              const p = lastMousePoint ?? { x: origin.x + 20, y: origin.y + 20 }
              const c = Math.floor((p.x - origin.x) / cell.width) + 1
              const r = Math.floor((p.y - origin.y) / cell.height) + 2
              queueMicrotask(() => origStdinEmit("data", Buffer.from(`\x1b[<0;${c};${r}M\x1b[<0;${c};${r}m`)))
            }
          },
        },
        macLinkClick: {
          appId: "warp",
          settleAfterWriteMs: 0,
          pollMs: 10,
          selfTestTimeoutMs: 250,
          minWaitAfterClickMs: 60,
          refront: async () => {},
          openUrl: async (url) => {
            await fetch(url)
          },
          cmdClick: async (_clickCount, point, beforePress) => {
            const shouldPress = await beforePress()
            if (!shouldPress) return
            const rendered = hitTestDrawnPoint(writes, point, origin, cell)
            if (rendered.osc8Url) await fetch(rendered.osc8Url)
          },
          inspectDialogs: async () => ({ frontmostPid: 4242, otherWindows: [], sheets: 0, question: null }),
        },
      })
      const row = batch.results.find((entry) => entry.featureId === "extensions.osc8")
      expect(row?.status, row?.reason).toBe("supported")
      expect(batch.ungradedDiagnostics["extensions.osc8"]).toBeUndefined()
      const obs = batch.observations.find((entry) => entry.featureId === "extensions.osc8")
      expect(obs?.frames).toBeUndefined()
      expect(batch.screenshotRefs.length).toBe(8)
    } finally {
      verifiedSpy.mockRestore()
      process.stdout.write = origWrite
    }
  })
})
