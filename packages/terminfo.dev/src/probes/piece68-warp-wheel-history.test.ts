/**
 * @failure Warp's hosted macOS mouse-wheel history route (#34529 Piece 68) fails to grade any of its 5 rows
 *   (`scrollback.viewport-hold-output`, `scrollback.accumulate`, `scrollback.total-lines`,
 *   `scrollback.alt-screen`, `erase.screen.scrollback`) through the real `createHeldViewportReader` +
 *   `viewportScrollRoute` + `viewportWheelInput` + `runProbeBatch` + `parseObservation` + `parseRun`,
 *   OR presses keys / clicks / RIS, OR stores an earlier Warp shell block after CSI 3 J, OR fails to turn
 *   mode 1007 off and restore it in `scrollback.alt-screen`.
 * @level l1
 * @consumer `hostedViewportKeys`, `viewportRouteApplies`, `viewportWheelInput`, `viewportScrollRoute`,
 *   `createHeldViewportReader`, `heldViewportHoldOutput`, `heldAccumulate`, `heldTotalLines`, `heldAltScreen`,
 *   `heldEraseScrollback`, `runProbeBatch`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { WARP_WHEEL_VIEWPORT_ROUTE, type InputFixture, type ObservationFrame } from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { viewportScrollRoute } from "../darwin-input.ts"
import { createHeldViewportReader } from "../held-viewport.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { hostedViewportKeys, viewportWheelInput } from "../owned-terminal.ts"
import { currentTTYTraceMark } from "../tty.ts"
import { runProbeBatch } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const RUN_ID = "68686868686868686868686868686868"
const WARP_VERSION = "v0.2026.12.09.08.19.stable_01"
const originalWrite = process.stdout.write

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

interface WarpSimOptions {
  readonly linesPerNotch?: number
  readonly holdMode?: "hold" | "snap" | "follow" | "broken-restore"
  readonly fadingScrollbarLooks?: number
  readonly clipTopRow?: boolean
  readonly noHistory?: boolean
  readonly maxHistoryLines?: number
  readonly initialMode1007?: "set" | "reset"
  readonly altScreenSharesScrollback?: boolean
  readonly ed3Mode?: "erases" | "keeps" | "earlier-shell-block" | "earlier-shell-block-in-view"
  readonly leakWheelBytes?: boolean
  /** Bytes reach the program only when the wheel turns down. */
  readonly leakWheelDown?: boolean
  /** After CSI 3 J: how many more pictures still show the earlier block once the wheel turned back down. */
  readonly lateReturnLooks?: number
  /** After CSI 3 J: this many pictures are still right, and from the next one on the earlier block is in view. */
  readonly blockAppearsAfterLooks?: number
}

function createWarpWheelHarness(opts: WarpSimOptions = {}) {
  const rows = 16
  const cols = 32
  const cellWidth = 8
  const cellHeight = 16
  const originX = 16
  const originY = 40
  const frameWidth = originX + cols * cellWidth + 24
  const frameHeight = originY + rows * cellHeight + 8
  const excludeRightCols = Math.min(Math.max(0, cols - 12), Math.ceil(32 / cellWidth))
  const linesPerNotch = opts.linesPerNotch ?? 3
  const holdMode = opts.holdMode ?? "hold"
  const ed3Mode = opts.ed3Mode ?? "erases"

  let primaryScreen: string[] = Array.from({ length: rows }, () => "")
  let primaryHistory: string[] = []
  let altScreen: string[] = Array.from({ length: rows }, () => "")
  let onAltScreen = false
  let cursorRow = 0
  let scrollShift = 0
  let ed3ErasedIntoShellBlock = false
  let mode1007 = (opts.initialMode1007 ?? "set") === "set"
  let clock = 10_000
  let serial = 0
  let scrollbarFadeRemaining = 0

  const rawWrites: string[] = []
  const clickedButtons: number[] = []
  const pressedKeys: string[] = []
  const committedRefs: string[] = []
  const discardedShellBlockLooks: number[] = []
  /** Every stored picture, by any route, that shows the earlier block. */
  const storedShellBlockLooks: string[] = []
  let lateLooksLeft: number | undefined
  let goodLooksLeft: number | undefined
  let wheelTurnsWhenBlockAppeared: number | undefined
  const shellBlockInView = () => ed3ErasedIntoShellBlock && scrollShift > 0

  const shellBlockLines = Array.from({ length: 10 }, (_, i) => `zsh$ earlier-shell-block-${i}`)

  const visibleLines = (): string[] => {
    if (onAltScreen) return [...altScreen]
    if (ed3ErasedIntoShellBlock && scrollShift > 0) {
      const all = [...shellBlockLines, ...primaryScreen]
      const end = all.length - scrollShift
      const start = Math.max(0, end - rows)
      return all.slice(start, end)
    }
    const all = [...primaryHistory, ...primaryScreen]
    const end = all.length - scrollShift
    const start = Math.max(0, end - rows)
    return all.slice(start, end)
  }

  /** Render deterministic RGBA pixels for the full window, including Warp's jump-to-bottom button when scrolled up. */
  const renderFrame = (): { rgba: Uint8Array; width: number; height: number } => {
    if (lateLooksLeft !== undefined && lateLooksLeft-- <= 0) scrollShift = 0
    if (goodLooksLeft !== undefined && goodLooksLeft-- <= 0) {
      ed3ErasedIntoShellBlock = true
      scrollShift = 3
      wheelTurnsWhenBlockAppeared ??= clickedButtons.length
    }
    const rgba = new Uint8Array(frameWidth * frameHeight * 4)
    // Solid opaque background so cropRows alpha scan sees solid pixels across the grid.
    for (let i = 0; i < frameWidth * frameHeight; i++) {
      rgba[i * 4] = 16
      rgba[i * 4 + 1] = 18
      rgba[i * 4 + 2] = 24
      rgba[i * 4 + 3] = 255
    }
    const lines = visibleLines()
    const fadeShade = scrollbarFadeRemaining > 0 ? scrollbarFadeRemaining-- * 30 : 0
    for (let r = 0; r < rows; r++) {
      const text = lines[r] ?? ""
      if (text.length === 0) continue
      const digest = createHash("sha256").update(text, "utf8").digest()
      for (let c = 0; c < Math.min(text.length, cols - excludeRightCols); c++) {
        const ch = text.charCodeAt(c)
        const baseY = originY + r * cellHeight
        const baseX = originX + c * cellWidth
        // Paint unique non-uniform pixels inside each character cell.
        // Window top edge clips row 0 identically on bottom, held, and painted reference: bottom[0] moves to
        // held[shift] unclipped, so uniqueRowShift must apply its first-row-may-differ rule to find shift.
        const dyStart = r === 0 && opts.clipTopRow ? 4 : 2
        for (let dy = dyStart; dy < cellHeight - 2; dy++) {
          for (let dx = 1; dx < cellWidth - 1; dx++) {
            const px = ((baseY + dy) * frameWidth + (baseX + dx)) * 4
            rgba[px] = (ch * 7 + digest[c % digest.length]!) & 0xff
            rgba[px + 1] = (ch * 13 + dy * 17) & 0xff
            rgba[px + 2] = (ch * 29 + dx * 31) & 0xff
            rgba[px + 3] = 255
          }
        }
      }
      // Optional fading scrollbar in column 10 (inside cropped grid) to verify 6-look settle.
      if (fadeShade > 0) {
        const px = ((originY + r * cellHeight + 4) * frameWidth + (originX + 10 * cellWidth + 2)) * 4
        rgba[px] = fadeShade
        rgba[px + 1] = fadeShade
        rgba[px + 2] = fadeShade
      }
      // Warp's floating ↓ jump-to-bottom button in the rightmost 3 columns of the bottom 2 rows when scrolled up.
      if (scrollShift > 0 && r >= rows - 2) {
        for (let c = cols - 3; c < cols; c++) {
          const px = ((originY + r * cellHeight + 6) * frameWidth + (originX + c * cellWidth + 3)) * 4
          rgba[px] = 240
          rgba[px + 1] = 240
          rgba[px + 2] = 250
        }
      }
    }
    return { rgba, width: frameWidth, height: frameHeight }
  }

  const feed = (chunk: string) => {
    rawWrites.push(chunk)
    let i = 0
    let addedPrimaryLine = false
    while (i < chunk.length) {
      if (chunk.startsWith("\x1bc", i)) {
        // RIS would shift Warp's origin; our wheel route must never send it.
        primaryScreen.fill("")
        cursorRow = 0
        scrollShift = 0
        i += 2
        continue
      }
      if (chunk.startsWith("\x1b[", i)) {
        const match = /^\x1b\[([?0-9;]*)(\$?)([A-Za-z])/.exec(chunk.slice(i))
        if (match) {
          const [whole, params, inter, final] = match
          if (inter === "$" && final === "p" && params === "?1007") {
            const pm = mode1007 ? 1 : 2
            queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[?1007;${pm}$y`)))
          } else if (final === "h" && params === "?1007") {
            mode1007 = true
          } else if (final === "l" && params === "?1007") {
            mode1007 = false
          } else if (final === "h" && params === "?1049") {
            onAltScreen = true
            altScreen = Array.from({ length: rows }, () => "")
            cursorRow = 0
          } else if (final === "l" && params === "?1049") {
            onAltScreen = false
            cursorRow = rows - 1
          } else if (final === "J" && params === "3") {
            if (ed3Mode === "erases") {
              primaryHistory = []
              scrollShift = 0
              goodLooksLeft = opts.blockAppearsAfterLooks
            } else if (ed3Mode === "earlier-shell-block") {
              primaryHistory = []
              scrollShift = 0
              ed3ErasedIntoShellBlock = true
            } else if (ed3Mode === "earlier-shell-block-in-view") {
              primaryHistory = []
              scrollShift = 3
              ed3ErasedIntoShellBlock = true
            }
          } else if (final === "J" && params === "2") {
            ;(onAltScreen ? altScreen : primaryScreen).fill("")
          } else if (final === "K" && params === "2") {
            ;(onAltScreen ? altScreen : primaryScreen)[cursorRow] = ""
          } else if (final === "H") {
            const [r] = (params ?? "").split(";")
            cursorRow = Math.max(0, Math.min(rows - 1, (r ? Number(r) : 1) - 1))
          } else if (final === "n" && params === "6") {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1b[${cursorRow + 1};1R`)))
          }
          i += whole.length
          continue
        }
      }
      if (chunk[i] === "\r") {
        i++
        continue
      }
      if (chunk[i] === "\n") {
        const screen = onAltScreen ? altScreen : primaryScreen
        if (cursorRow < rows - 1) {
          cursorRow++
        } else {
          const evicted = screen.shift() ?? ""
          screen.push("")
          if (!onAltScreen) {
            if (!opts.noHistory) {
              primaryHistory.push(evicted)
              if (opts.maxHistoryLines !== undefined && primaryHistory.length > opts.maxHistoryLines) {
                primaryHistory.splice(0, primaryHistory.length - opts.maxHistoryLines)
              }
            }
            addedPrimaryLine = true
          } else if (opts.altScreenSharesScrollback) {
            primaryHistory.push(evicted)
          }
        }
        i++
        continue
      }
      const screen = onAltScreen ? altScreen : primaryScreen
      screen[cursorRow] = (screen[cursorRow] ?? "") + chunk[i]
      i++
    }
    if (addedPrimaryLine && scrollShift > 0) {
      if (holdMode === "hold" || holdMode === "broken-restore") {
        scrollShift = Math.min(primaryHistory.length, scrollShift + 1)
      } else if (holdMode === "snap") {
        scrollShift = 0
      } else if (holdMode === "follow") {
        // View follows output by 1 row: shift stays identical instead of growing by 1.
        scrollShift = Math.min(primaryHistory.length, scrollShift)
      }
    }
  }

  const keysCfg = hostedViewportKeys({
    hostedAppId: "warp",
    platform: "darwin",
    targetVersion: WARP_VERSION,
    runId: RUN_ID,
    expectedLaunchRunId: RUN_ID,
    multiplexed: false,
  })
  if (!keysCfg) throw new Error("Expected hostedViewportKeys for Warp")

  const rawInput = {
    mechanism: "CGEvent",
    async injectKey(key: string) {
      pressedKeys.push(key)
    },
    async injectClick(button: 1 | 4 | 5) {
      clickedButtons.push(button)
      if (button === 4) {
        if (opts.leakWheelBytes || (onAltScreen && mode1007)) {
          process.stdin.emit("data", Buffer.from("\x1b[A"))
          return
        }
        const maxShift = ed3ErasedIntoShellBlock ? shellBlockLines.length : primaryHistory.length
        scrollShift = Math.min(maxShift, scrollShift + linesPerNotch)
        scrollbarFadeRemaining = opts.fadingScrollbarLooks ?? 0
      } else if (button === 5) {
        if (opts.leakWheelDown) process.stdin.emit("data", Buffer.from("\x1b[B"))
        if (ed3ErasedIntoShellBlock && opts.lateReturnLooks !== undefined) {
          lateLooksLeft ??= opts.lateReturnLooks
        } else if (holdMode !== "broken-restore") {
          scrollShift = Math.max(0, scrollShift - linesPerNotch)
        }
      }
    },
  } satisfies InputFixture

  const viewportScroll = viewportScrollRoute(keysCfg.viewportKeys, {
    input: viewportWheelInput(rawInput),
  })

  const makeRecorded = (
    label: string,
    role: ObservationFrame["role"],
    decoded: { rgba: Uint8Array; width: number; height: number },
  ): ObservationFrame => {
    const sha256 = createHash("sha256").update(decoded.rgba).update(`\0${++serial}`).digest("hex")
    const ref = `sha256:${sha256}`
    committedRefs.push(ref)
    if (shellBlockInView()) storedShellBlockLooks.push(label)
    return {
      ref,
      label,
      role,
      sha256,
      capturedAt: (clock += 40),
      width: decoded.width,
      height: decoded.height,
    }
  }

  const geometry = () => ({
    origin: { x: originX, y: originY },
    cell: { width: cellWidth, height: cellHeight },
    cols,
    rows,
    excludeRightCols,
    window: "darwin window 31",
  })

  return {
    rows,
    cols,
    keysCfg: keysCfg.viewportKeys,
    viewportScroll,
    rawWrites,
    clickedButtons,
    pressedKeys,
    committedRefs,
    discardedShellBlockLooks,
    storedShellBlockLooks,
    get wheelTurnsWhenBlockAppeared() {
      return wheelTurnsWhenBlockAppeared
    },
    get mode1007() {
      return mode1007
    },
    feed,
    makeReader(
      featureId: string,
      source: { viewportScroll?: typeof viewportScroll },
      record: (r: { frame: ObservationFrame; trace: Record<string, unknown> }) => void,
    ) {
      return createHeldViewportReader({
        featureId,
        route: () => source.viewportScroll,
        geometry,
        mark: currentTTYTraceMark,
        timeoutMs: 10_000,
        captureRaw: async (label, _deadline, role) => {
          const decoded = renderFrame()
          const recorded = makeRecorded(label, role, decoded)
          record({ frame: recorded, trace: {} })
          return { recorded, decoded }
        },
        acquireRaw: async (label, _deadline, role) => {
          const decoded = renderFrame()
          const wasShellBlock = ed3ErasedIntoShellBlock && scrollShift > 0
          let committed = false
          if (wasShellBlock) discardedShellBlockLooks.push(scrollShift)
          return {
            decoded,
            commit: async () => {
              committed = true
              if (wasShellBlock) throw new Error("earlier Warp shell block must never be committed")
              const recorded = makeRecorded(label, role, decoded)
              record({ frame: recorded, trace: {} })
              return { recorded, decoded }
            },
          }
        },
      })
    },
  }
}

async function runPiece68Batch(opts: WarpSimOptions, ids: readonly string[]) {
  const harness = createWarpWheelHarness(opts)
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "hosted macos owned window",
    scope: "process",
  })
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T21:15:00.000Z",
    rows: harness.rows,
    cols: harness.cols,
    stdout: `${harness.rows} ${harness.cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    harness.feed(text)
    return true
  }
  process.stdout.write = write as typeof process.stdout.write
  const subject = {
    kind: "term" as const,
    id: "warp",
    version: WARP_VERSION,
    os: "macos" as const,
  }
  const batch = await runProbeBatch({
    ids: [...ids],
    subject,
    askReader: true,
    capture: async (label, role) => ({
      ref: `unused-${label}`,
      label,
      role,
      sha256: "0".repeat(64),
      capturedAt: 1,
      width: 640,
      height: 320,
    }),
    prepareCapture: async () => ({
      heldViewportReaderFor: ({ featureId, source, record }) => harness.makeReader(featureId, source, record),
    }),
    viewportScroll: harness.viewportScroll,
    ownedTerminal: {
      geometrySource: measured.source,
      geometryAtGrant: measured,
      summary: "{}",
      viewportKeys: harness.keysCfg,
      readGeometry: async () => measured,
      dispose: async () => {},
    },
  })

  const observations = new Map<string, ReturnType<typeof parseObservation>>()
  for (const id of ids) {
    const obs = batch.observations.find((entry) => entry.featureId === id)
    if (obs) {
      observations.set(
        id,
        parseObservation(
          JSON.parse(JSON.stringify(obs)),
          `piece68:warp:${id}`,
          new Set([id]),
          batch.rawReplies,
          JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
          batch.screenshotRefs,
          batch.textSnapshotRefs,
        ),
      )
    }
  }
  const snapshot = probeSuiteSnapshot(ROOT)
  const suite = await derivedSuiteManifest(snapshot, ROOT)
  const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
  const fullResults = suite.catalogIds.map(
    (featureId) =>
      resultsById.get(featureId) ?? {
        featureId,
        status: "probe-todo" as const,
        attempt: { scope: "none" as const },
        tests: [],
        reason: "Required callback has not started",
      },
  )
  const fullSubject = {
    kind: "term" as const,
    id: "warp",
    version: WARP_VERSION,
    os: "macos" as const,
    osVersion: "26.7.3",
    outerTerminal: null,
    mux: null,
    config: "default",
    permissions: null,
  }
  const runDoc = {
    schemaVersion: 4 as const,
    source: { kind: "live" as const },
    runId: RUN_ID,
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "a".repeat(40),
    intendedSubject: fullSubject,
    subject: fullSubject,
    identity: "verified" as const,
    measuredAt: "2026-12-31T21:15:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: fullResults,
  }
  const parsedRun = parseRun(
    "piece68-warp.json",
    JSON.stringify(runDoc),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  return { batch, harness, observations, parsedRun }
}

describe("Piece 68: Warp hosted mouse-wheel history route for all five rows", () => {
  it("grades scrollback.viewport-hold-output Yes (with fading scrollbar + top-row cut) and No (snapped and followed), wheel-only with no keys/clicks/RIS, passing parseObservation + parseRun", async () => {
    const held = await runPiece68Batch({ holdMode: "hold", fadingScrollbarLooks: 2, clipTopRow: true }, [
      "scrollback.viewport-hold-output",
    ])
    const heldRow = held.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
    expect(heldRow.status, heldRow.reason).toBe("supported")
    expect(held.observations.get("scrollback.viewport-hold-output")?.outcome).toBe("supported")
    expect(held.parsedRun.results?.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "supported",
    )
    // Rule 1: wheel only (4 and 5), no keys, no clicks, mouse modes off, no RIS.
    expect(held.harness.pressedKeys).toEqual([])
    expect(held.harness.clickedButtons.every((b) => b === 4 || b === 5)).toBe(true)
    expect(held.harness.clickedButtons).toContain(4)
    expect(held.harness.clickedButtons).toContain(5)
    expect(held.harness.rawWrites.join("")).toContain("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l")
    expect(held.harness.rawWrites.join("")).not.toContain("\x1bc")

    const snapped = await runPiece68Batch({ holdMode: "snap" }, ["scrollback.viewport-hold-output"])
    expect(snapped.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "unsupported",
    )
    expect(snapped.observations.get("scrollback.viewport-hold-output")?.outcome).toBe("unsupported")
    expect(snapped.parsedRun.results?.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "unsupported",
    )

    const followed = await runPiece68Batch({ holdMode: "follow" }, ["scrollback.viewport-hold-output"])
    expect(followed.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "unsupported",
    )
    expect(followed.observations.get("scrollback.viewport-hold-output")?.outcome).toBe("unsupported")

    const leaked = await runPiece68Batch({ leakWheelBytes: true }, ["scrollback.viewport-hold-output"])
    const leakedRow = leaked.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
    expect(leakedRow.status).toBe("probe-todo")
    expect(leakedRow.reason).toContain("reached the program")

    const leakedDown = await runPiece68Batch({ leakWheelDown: true }, ["scrollback.viewport-hold-output"])
    const leakedDownRow = leakedDown.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
    expect(leakedDownRow.status).toMatch(/^probe-/)
    expect(leakedDownRow.reason).toContain("wheel-down reached the program")

    const unstable = await runPiece68Batch({ fadingScrollbarLooks: 10 }, ["scrollback.viewport-hold-output"])
    expect(unstable.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "probe-todo",
    )
  }, 30_000)

  it("grades scrollback.accumulate with 1 turn, requires >= 10 lines across turns for scrollback.total-lines, and keeps < 10 or no-history open (Piece 122 pt 3)", async () => {
    const yes = await runPiece68Batch({ linesPerNotch: 3 }, ["scrollback.accumulate", "scrollback.total-lines"])
    const acc = yes.batch.results.find((r) => r.featureId === "scrollback.accumulate")!
    expect(acc.status, acc.reason).toBe("supported")
    expect(yes.observations.get("scrollback.accumulate")?.note).toContain("history was read back 3 lines")
    expect(yes.parsedRun.results?.find((r) => r.featureId === "scrollback.accumulate")?.status).toBe("supported")

    const tot = yes.batch.results.find((r) => r.featureId === "scrollback.total-lines")!
    expect(tot.status, tot.reason).toBe("supported")
    expect(yes.observations.get("scrollback.total-lines")?.note).toContain("at least 10 lines retained")
    expect(yes.parsedRun.results?.find((r) => r.featureId === "scrollback.total-lines")?.status).toBe("supported")
    expect(yes.harness.pressedKeys).toEqual([])
    expect(yes.harness.clickedButtons.every((b) => b === 4 || b === 5)).toBe(true)

    // Piece 122 pt 3: if Warp stops moving below 10 lines (e.g. only 5 lines in history), total-lines stays open!
    const shortHistory = await runPiece68Batch({ linesPerNotch: 3, maxHistoryLines: 5 }, ["scrollback.total-lines"])
    const shortRow = shortHistory.batch.results.find((r) => r.featureId === "scrollback.total-lines")!
    expect(shortRow.status, shortRow.reason).toBe("probe-todo")
    expect(shortRow.reason).toContain("stopped at 5 lines")
    expect(shortRow.reason).toContain("at least 10 are required")

    const noHistory = await runPiece68Batch({ noHistory: true }, ["scrollback.accumulate", "scrollback.total-lines"])
    for (const id of ["scrollback.accumulate", "scrollback.total-lines"] as const) {
      expect(noHistory.batch.results.find((r) => r.featureId === id)?.status).toBe("probe-todo")
    }
  }, 45_000)

  it("grades scrollback.alt-screen Yes (separate) and No (shared), turning mode 1007 off and restoring it", async () => {
    const yes = await runPiece68Batch({ initialMode1007: "set", altScreenSharesScrollback: false }, [
      "scrollback.alt-screen",
    ])
    const yesRow = yes.batch.results.find((r) => r.featureId === "scrollback.alt-screen")!
    expect(yesRow.status, yesRow.reason).toBe("supported")
    expect(yes.observations.get("scrollback.alt-screen")?.outcome).toBe("supported")
    expect(yes.parsedRun.results?.find((r) => r.featureId === "scrollback.alt-screen")?.status).toBe("supported")
    // Rule 5: mode 1007 turned off before 1049 and restored back to set afterwards.
    expect(yes.harness.rawWrites.join("")).toContain("\x1b[?1007l")
    expect(yes.harness.rawWrites.join("")).toContain("\x1b[?1007h")
    expect(yes.harness.mode1007).toBe(true)

    const no = await runPiece68Batch({ initialMode1007: "reset", altScreenSharesScrollback: true }, [
      "scrollback.alt-screen",
    ])
    const noRow = no.batch.results.find((r) => r.featureId === "scrollback.alt-screen")!
    expect(noRow.status, noRow.reason).toBe("unsupported")
    expect(no.observations.get("scrollback.alt-screen")?.outcome).toBe("unsupported")
    expect(no.parsedRun.results?.find((r) => r.featureId === "scrollback.alt-screen")?.status).toBe("unsupported")
    expect(no.harness.mode1007).toBe(false)
  }, 20_000)

  it("grades erase.screen.scrollback Yes (gone + screen unchanged) and No (still there), and keeps earlier Warp shell block open WITHOUT storing its picture", async () => {
    const yes = await runPiece68Batch({ ed3Mode: "erases" }, ["erase.screen.scrollback"])
    const yesRow = yes.batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
    expect(yesRow.status, yesRow.reason).toBe("supported")
    expect(yes.observations.get("erase.screen.scrollback")?.outcome).toBe("supported")
    expect(yes.parsedRun.results?.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("supported")

    const no = await runPiece68Batch({ ed3Mode: "keeps" }, ["erase.screen.scrollback"])
    const noRow = no.batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
    expect(noRow.status, noRow.reason).toBe("unsupported")
    expect(no.observations.get("erase.screen.scrollback")?.outcome).toBe("unsupported")
    expect(no.parsedRun.results?.find((r) => r.featureId === "erase.screen.scrollback")?.status).toBe("unsupported")

    // Rule 6: if wheel after CSI 3 J shows an earlier Warp shell block, it MUST stay open AND never commit/store that picture!
    const earlierBlock = await runPiece68Batch({ ed3Mode: "earlier-shell-block" }, ["erase.screen.scrollback"])
    const blockRow = earlierBlock.batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
    expect(blockRow.status).toBe("probe-todo")
    expect(blockRow.reason).toContain("earlier Warp block")
    expect(blockRow.reason).toContain("picture not stored")
    // Confirm the shell-block looks were actually inspected in memory and ZERO of them were committed!
    expect(earlierBlock.harness.discardedShellBlockLooks.length).toBeGreaterThanOrEqual(2)
    expect(earlierBlock.harness.storedShellBlockLooks).toEqual([])
    expect(earlierBlock.harness.pressedKeys).toEqual([])
    expect(earlierBlock.harness.clickedButtons.every((b) => b === 4 || b === 5)).toBe(true)
  }, 20_000)

  it.each([
    [
      "the view comes back three pictures late",
      { ed3Mode: "earlier-shell-block", lateReturnLooks: 3 },
      "earlier Warp block",
    ],
    ["the view never comes back", { ed3Mode: "earlier-shell-block", lateReturnLooks: 99 }, "bottom did not come back"],
    ["CSI 3 J itself brings the block into view", { ed3Mode: "earlier-shell-block-in-view" }, "picture not stored"],
  ] as const)(
    "no stored picture shows the earlier Warp block when %s",
    async (_name, opts, reason) => {
      const { batch, harness } = await runPiece68Batch(opts, ["erase.screen.scrollback"])
      const row = batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
      expect(row.status).toBe("probe-todo")
      expect(row.reason).toContain(reason)
      expect(harness.discardedShellBlockLooks.length).toBeGreaterThan(0)
      expect(harness.storedShellBlockLooks).toEqual([])
    },
    20_000,
  )
  it("stores no picture of the earlier Warp block at whichever look after CSI 3 J it comes into view", async () => {
    const appearedAt: number[] = []
    for (let good = 0; good <= 12; good++) {
      const { batch, harness } = await runPiece68Batch({ blockAppearsAfterLooks: good }, ["erase.screen.scrollback"])
      const row = batch.results.find((r) => r.featureId === "erase.screen.scrollback")!
      expect(harness.storedShellBlockLooks, `after ${good} good looks`).toEqual([])
      if (harness.wheelTurnsWhenBlockAppeared === undefined) {
        expect(row.status).toBe("supported")
        continue
      }
      appearedAt.push(good)
      expect(row.status, `after ${good} good looks`).toBe("probe-todo")
      // Before the wheel turns: the screen after the command, then the bottom before the wheel. No turn follows either.
      if (good < 2) expect(harness.clickedButtons).toHaveLength(harness.wheelTurnsWhenBlockAppeared)
    }
    // The last look of a clean run is the control's repaint, so every look before it was tried.
    expect(appearedAt).toEqual([0, 1, 2, 3, 4, 5])
  }, 60_000)
})
