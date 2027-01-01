/**
 * @failure Hosted macOS key routes for Terminal.app 2.15 and cmux 0.65.2 either fail to grade
 *   `scrollback.viewport-hold-output` (both) and `extensions.osc720-scroll-up` (cmux) through the real
 *   `runProbeBatch` caller and `parseObservation`/`parseRun`, OR mistakenly enter `ENDPOINT_BOUND_ROUTES`,
 *   OR grade Yes/No when returning to bottom does not show the new lines or a scroll key leaks into the
 *   running program (#34529 Piece 58).
 * @level l1
 * @consumer `hostedViewportKeys`, `viewportRouteApplies`, `viewportKeyInput`, `heldViewportHoldOutput`,
 *   `heldOsc720`, `runProbeBatch`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  HOSTED_PAGE_ROUTES,
  type HeldViewportFrame,
  type HeldViewportReading,
  type ObservationFrame,
  type ReadHeldViewport,
  type ReadViewportReference,
  type TermProbeSource,
  type ViewportScrollRoute,
} from "@terminfo/probe-defs"
import { heldTotalLines, heldViewportReader } from "../../../probe-defs/src/held-viewport-rows.ts"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { hostedViewportKeys, viewportKeyInput, viewportRouteApplies } from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const RUN_ID = "58585858585858585858585858585858"
const originalWrite = process.stdout.write

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

interface HostedViewportSimOptions {
  readonly appId: "terminal-app" | "cmux"
  readonly version: string
  readonly holdMode?: "hold" | "snap" | "broken-restore"
  readonly osc720Scrolls?: boolean
  readonly leakPageUp?: boolean
}

function createHostedViewportHarness(opts: HostedViewportSimOptions) {
  const rows = 16
  const cols = 40
  const holdMode = opts.holdMode ?? "hold"
  const screen: string[] = Array.from({ length: rows }, () => "")
  const history: string[] = []
  let cursorRow = 0
  let scrollShift = 0
  let clock = 1_000
  let serial = 0
  const pressedKeys: string[] = []

  const snapshotView = (shift: number): string[] => {
    const all = [...history, ...screen]
    const end = all.length - shift
    const start = Math.max(0, end - rows)
    return all.slice(start, end)
  }

  const makeFrame = (
    lines: readonly string[],
    role: ObservationFrame["role"],
    label: string,
  ): HeldViewportFrame => {
    const payload = lines.join("\n")
    const regionDigest = `sha256:${createHash("sha256").update(payload, "utf8").digest("hex")}`
    const sha256 = createHash("sha256").update(`${payload}\0${++serial}`, "utf8").digest("hex")
    const ref = `sha256:${sha256}`
    const capturedAt = (clock += 50)
    const recorded: ObservationFrame = {
      ref,
      label,
      role,
      sha256,
      capturedAt,
      width: 640,
      height: 320,
      regionRectangle: { x: 0, y: 0, width: 640, height: 320 },
      regionDigest,
    }
    return {
      ref,
      sha256,
      capturedAt,
      regionRectangle: { x: 0, y: 0, width: 640, height: 320 },
      regionDigest,
      recorded,
    }
  }

  const feed = (chunk: string) => {
    let i = 0
    let addedLine = false
    while (i < chunk.length) {
      if (chunk.startsWith("\x1bc", i)) {
        screen.fill("")
        cursorRow = 0
        scrollShift = 0
        i += 2
        continue
      }
      if (chunk.startsWith("\x1b]", i)) {
        const bel = chunk.indexOf("\x07", i + 2)
        const st = chunk.indexOf("\x1b\\", i + 2)
        const end = bel >= 0 && (st < 0 || bel < st) ? bel : st
        const step = end === bel ? 1 : 2
        if (end >= 0) {
          const body = chunk.slice(i + 2, end)
          if (body === "720;3" && opts.osc720Scrolls && history.length >= 3) {
            scrollShift = Math.min(history.length, scrollShift + 3)
          }
          i = end + step
          continue
        }
      }
      if (chunk.startsWith("\x1b[", i)) {
        const match = /^\x1b\[([?0-9;]*)([A-Za-z])/.exec(chunk.slice(i))
        if (match) {
          const [whole, params, final] = match
          if (final === "J" && params === "3") {
            history.length = 0
            scrollShift = 0
          } else if (final === "J" && params === "2") {
            screen.fill("")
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
        if (cursorRow < rows - 1) {
          cursorRow++
        } else {
          history.push(screen.shift() ?? "")
          screen.push("")
          addedLine = true
        }
        i++
        continue
      }
      screen[cursorRow] = (screen[cursorRow] ?? "") + chunk[i]
      i++
    }
    if (addedLine && scrollShift > 0) {
      if (holdMode === "hold" || holdMode === "broken-restore") {
        scrollShift = Math.min(history.length, scrollShift + 1)
      } else {
        scrollShift = 0
      }
    }
  }

  const keysCfg = hostedViewportKeys({
    hostedAppId: opts.appId,
    platform: "darwin",
    targetVersion: opts.version,
    runId: RUN_ID,
    expectedLaunchRunId: RUN_ID,
    multiplexed: false,
  })
  if (!keysCfg) throw new Error(`Expected hostedViewportKeys for ${opts.appId} ${opts.version}`)
  const route = keysCfg.viewportKeys.route

  const rawInput = {
    async injectKey(key: string) {
      pressedKeys.push(key)
      if (opts.leakPageUp && key === keysCfg.viewportKeys.keys.pageUp) {
        process.stdin.emit("data", Buffer.from("\x1b[5;9~"))
        return
      }
      if (key === keysCfg.viewportKeys.keys.pageUp) {
        scrollShift = Math.min(history.length, scrollShift + Math.min(5, history.length))
      } else if (key === keysCfg.viewportKeys.keys.pageDown) {
        scrollShift = Math.max(0, scrollShift - 5)
      } else if (key === keysCfg.viewportKeys.keys.top) {
        scrollShift = history.length
      } else if (key === keysCfg.viewportKeys.keys.bottom) {
        if (holdMode !== "broken-restore") {
          scrollShift = 0
        }
      }
    },
  }
  const monitoredInput = viewportKeyInput(route, rawInput)

  const viewportScroll: ViewportScrollRoute = {
    route,
    async press(step) {
      const key = keysCfg.viewportKeys.keys[step]
      if (!key) throw new Error(`missing key for ${step}`)
      await monitoredInput.injectKey(key)
    },
    adoptHold() {},
    async returnToBottom() {
      const key = keysCfg.viewportKeys.keys.bottom
      if (key) await monitoredInput.injectKey(key)
      return "bottom-pressed"
    },
  }

  const readViewportReference = (
    record?: (frame: {
      readonly ref: string
      readonly label: string
      readonly role: ObservationFrame["role"]
      readonly sha256: string
      readonly capturedAt: number
      readonly width: number
      readonly height: number
      readonly regionRectangle: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly regionDigest: string
    }) => void,
  ): ReadViewportReference => async (label) => {
    const frame = makeFrame(snapshotView(scrollShift), "control", label)
    record?.(frame.recorded)
    return { status: "reference", frame }
  }

  const readHeldViewport = (
    record?: (frame: {
      readonly ref: string
      readonly label: string
      readonly role: ObservationFrame["role"]
      readonly sha256: string
      readonly capturedAt: number
      readonly width: number
      readonly height: number
      readonly regionRectangle: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly regionDigest: string
    }) => void,
  ): ReadHeldViewport => async (_hold, label, bottom): Promise<HeldViewportReading> => {
    const b0 = bottom ?? makeFrame(snapshotView(0), "control", `${label}: b0`)
    if (!bottom) record?.(b0.recorded)
    const heldView = snapshotView(scrollShift)
    const h0 = makeFrame(heldView, "target", `${label}: held 0`)
    const h1 = makeFrame(heldView, "target", `${label}: held 1`)
    record?.(h0.recorded)
    record?.(h1.recorded)
    const seenShift = scrollShift
    await viewportScroll.returnToBottom!()
    const b1 = makeFrame(snapshotView(scrollShift), "control", `${label}: b1`)
    record?.(b1.recorded)
    if (seenShift === 0) {
      return {
        status: "unavailable",
        reason: "no-unique-shift",
        detail: "view stayed at bottom",
        frames: [b0, h0, h1, b1],
        restored: "bottom-pressed",
      }
    }
    return {
      status: "candidate",
      candidate: {
        shift: seenShift,
        b0,
        held: [h0, h1],
        b1,
      },
    }
  }

  return {
    rows,
    cols,
    route,
    keysCfg: keysCfg.viewportKeys,
    pressedKeys,
    feed,
    viewportScroll,
    readHeldViewport,
    readViewportReference,
  }
}

async function runPiece58Batch(
  opts: HostedViewportSimOptions,
  ids: readonly string[],
) {
  const harness = createHostedViewportHarness(opts)
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue({
    basis: "hosted macos owned window",
    scope: "process",
  })
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T19:05:00.000Z",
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
    id: opts.appId,
    version: opts.version,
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
      heldViewportReaderFor: ({ record }) => ({
        read: harness.readHeldViewport((frame) => record({ frame, trace: {} })),
        reference: harness.readViewportReference((frame) => record({ frame, trace: {} })),
      }),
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
          `piece58:${opts.appId}:${id}`,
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
    id: opts.appId,
    version: opts.version,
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
    measuredAt: "2026-12-31T19:05:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: fullResults,
  }
  const parsedRun = parseRun(
    `piece58-${opts.appId}.json`,
    JSON.stringify(runDoc),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  return { batch, harness, observations, parsedRun }
}

describe("Piece 58: Terminal.app 2.15 and cmux 0.65.2 hosted key scroll routes", () => {
  it.each([
    ["terminal-app", "2.15", HOSTED_PAGE_ROUTES.terminalApp],
    ["cmux", "0.65.2", HOSTED_PAGE_ROUTES.cmux],
  ] as const)(
    "real-caller runProbeBatch grades scrollback.viewport-hold-output Yes (held) and No (snapped) for %s %s, passing parseObservation + parseRun",
    async (appId, version, expectedRoute) => {
      const held = await runPiece58Batch({ appId, version, holdMode: "hold" }, ["scrollback.viewport-hold-output"])
      const heldRow = held.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
      expect(heldRow.status, heldRow.reason).toBe("supported")
      expect(held.observations.get("scrollback.viewport-hold-output")?.outcome).toBe("supported")
      expect(held.parsedRun.results?.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
        "supported",
      )
      expect(held.harness.route).toBe(expectedRoute)
      expect(held.harness.pressedKeys).toContain("cmd+Page_Up")
      expect(held.harness.pressedKeys).toContain("cmd+End")

      const snapped = await runPiece58Batch({ appId, version, holdMode: "snap" }, ["scrollback.viewport-hold-output"])
      const snappedRow = snapped.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
      expect(snappedRow.status).toBe("unsupported")
      expect(snapped.observations.get("scrollback.viewport-hold-output")?.outcome).toBe("unsupported")
      expect(snapped.parsedRun.results?.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
        "unsupported",
      )
    },
  )

  it("real-caller runProbeBatch grades cmux 0.65.2 extensions.osc720-scroll-up No and Yes through cmd+Page_Up/cmd+End (passing parseObservation + parseRun)", async () => {
    const noCase = await runPiece58Batch(
      { appId: "cmux", version: "0.65.2", osc720Scrolls: false },
      ["extensions.osc720-scroll-up"],
    )
    const noRow = noCase.batch.results.find((r) => r.featureId === "extensions.osc720-scroll-up")!
    expect(noRow.status).toBe("unsupported")
    expect(noCase.observations.get("extensions.osc720-scroll-up")?.outcome).toBe("unsupported")
    expect(noCase.parsedRun.results?.find((r) => r.featureId === "extensions.osc720-scroll-up")?.status).toBe(
      "unsupported",
    )

    const yesCase = await runPiece58Batch(
      { appId: "cmux", version: "0.65.2", osc720Scrolls: true },
      ["extensions.osc720-scroll-up"],
    )
    const yesRow = yesCase.batch.results.find((r) => r.featureId === "extensions.osc720-scroll-up")!
    expect(yesRow.status).toBe("supported")
    expect(yesCase.observations.get("extensions.osc720-scroll-up")?.outcome).toBe("supported")
    expect(yesCase.parsedRun.results?.find((r) => r.featureId === "extensions.osc720-scroll-up")?.status).toBe(
      "supported",
    )
  })

  it("keeps hold-output open when returning to bottom does not show new lines, or when cmd+Page_Up leaks to the program", async () => {
    const brokenRestore = await runPiece58Batch(
      { appId: "terminal-app", version: "2.15", holdMode: "broken-restore" },
      ["scrollback.viewport-hold-output"],
    )
    expect(brokenRestore.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")?.status).toBe(
      "probe-todo",
    )

    const leaked = await runPiece58Batch(
      { appId: "cmux", version: "0.65.2", leakPageUp: true },
      ["scrollback.viewport-hold-output"],
    )
    const leakedRow = leaked.batch.results.find((r) => r.featureId === "scrollback.viewport-hold-output")!
    expect(leakedRow.status).toBe("probe-todo")
    expect(leakedRow.reason).toContain("reached the program")
  })

  it("keeps Terminal.app 2.15 and cmux 0.65.2 out of ENDPOINT_BOUND_ROUTES until a live run proves top and bottom", async () => {
    for (const [appId, version, route] of [
      ["terminal-app", "2.15", HOSTED_PAGE_ROUTES.terminalApp],
      ["cmux", "0.65.2", HOSTED_PAGE_ROUTES.cmux],
    ] as const) {
      expect(viewportRouteApplies(route, "scrollback.total-lines")).toBe(false)
      expect(viewportRouteApplies(route, "scrollback.accumulate")).toBe(false)
      expect(viewportRouteApplies(route, "scrollback.alt-screen")).toBe(false)
      expect(viewportRouteApplies(route, "erase.screen.scrollback")).toBe(false)

      const harness = createHostedViewportHarness({ appId, version })
      const ctx: TermProbeSource = {
        rows: harness.rows,
        cols: harness.cols,
        write: harness.feed,
        randomUUID: () => "12345678-1234-1234-1234-1234567890ab",
        queryCursorPosition: async () => ({ row: 1, col: 1 }),
        viewportScroll: harness.viewportScroll,
        readHeldViewport: harness.readHeldViewport(),
        readViewportReference: harness.readViewportReference(),
      }
      const result = await heldTotalLines(ctx, heldViewportReader(ctx)!)
      expect(result.tests?.[0]?.status).toBe("probe-todo")
      expect(result.note).toContain("endpoint behaviour is not bound")
    }
  })
})
