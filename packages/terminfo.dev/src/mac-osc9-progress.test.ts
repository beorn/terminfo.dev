/**
 * Tests for four-surface OSC 9;4 progress reader on macOS Terminal.app and Warp (#34529 Piece 45 point 6 & @dev/43 repair 2).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc9ProgressResult`) and
 * `createDarwinProgressSurfaceReader` and verifies:
 * - Nothing anywhere across window, tab bar, title bar, and Dock icon (with 9;7999 unchanged) -> Untestable naming all 4 places;
 * - Supported when 9;4;1;50, 9;4;2;50, or 9;4;3 changes any surface (including Dock icon) and clears on 9;4;0;
 * - Uses `window-state --own-only` (never reads other windows' minimized titles), never logs raw helper output,
 *   never retains raw status-label text or Dock PNGs (`dockRef` absent), keeps only RGBA pixel digest;
 * - Occluding window over the Dock icon (by number & layer only, no names) turns the reading Open (`probe-todo`);
 * - Missing readings (unreadable Dock, missing icon, missing digest) explicitly state what is missing and stay Open;
 * - Every safeguard mutation turns the verdict Open (`probe-todo`), never a false Yes, No, or Untestable.
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ObservationFrame } from "@terminfo/probe-defs"
import { createDarwinProgressSurfaceReader } from "./darwin-input.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { runProbeBatch, type ProbeCapture } from "./probes/unified.ts"

const OWNED_TERMINAL = {
  geometrySource: "stty size on test PTY",
  geometryAtGrant: { status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" },
  summary: "{}",
  readGeometry: async () => ({ status: "measured" as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
  dispose: async () => {},
}

const digest = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`

afterEach(() => {
  vi.restoreAllMocks()
})

interface SimOpts {
  readonly appId?: "terminal-app" | "warp"
  readonly dockShowsOn?: "9;4;1;50" | "9;4;2;50" | "9;4;3" | "9;7999"
  readonly windowShowsOn?: "9;4;1;50" | "9;7999"
  readonly windowUnreadableOn?: "baseline" | "9;4;1;50" | "omitted" | "unreadable-child" | "null-tabs-despite-readable"
  readonly clearFails?: boolean
  readonly dockUnreadable?: boolean
  readonly dockOccluded?: boolean
  readonly dockDigestMissing?: boolean
  readonly plainPaintFails?: boolean
  readonly unstableBaseline?: boolean
  /** The window still changes in this many baseline readings, then rests. */
  readonly baselineRestsAfter?: number
  readonly dropPositionOn?: number
}

async function runOsc9Progress(opts: SimOpts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  const appId = opts.appId ?? "terminal-app"
  let painted = false
  let progressState: "none" | "9;4;1;50" | "9;4;2;50" | "9;4;3" | "9;7999" = "none"
  let frameIdx = 0
  let baselineCall = 0
  let cprCalls = 0
  const sent: string[] = []
  const waits: number[] = []
  const logs: string[] = []
  const helperCalls: string[][] = []

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    sent.push(text)
    if (text.includes("\x1b[2;2HX")) painted = !opts.plainPaintFails
    if (text.includes("\x1b[2;2H ")) painted = false
    if (text.includes("\x1b]9;7999\x07")) progressState = "9;7999"
    if (text.includes("\x1b]9;4;1;50\x07")) progressState = "9;4;1;50"
    if (text.includes("\x1b]9;4;2;50\x07")) progressState = "9;4;2;50"
    if (text.includes("\x1b]9;4;3\x07")) progressState = "9;4;3"
    if (text.includes("\x1b]9;4;0\x07") && !opts.clearFails) progressState = "none"
    if (text.includes("\x1b[6n")) {
      cprCalls += 1
      if (opts.dropPositionOn !== cprCalls) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
    }
    return true
  }) as typeof process.stdout.write

  const capture: ProbeCapture = async ({ role, label }) => {
    frameIdx += 1
    let state = painted ? "win:painted" : "win:blank"
    if (label.includes("baseline-")) baselineCall += 1
    if (label.includes("baseline-") && (opts.unstableBaseline || baselineCall <= (opts.baselineRestsAfter ?? 0))) {
      state = `win:drift-${baselineCall}`
    }
    if (opts.windowShowsOn && progressState === opts.windowShowsOn) {
      state = `win:progress:${progressState}`
    }
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: 1_798_000_000_000 + frameIdx,
      ref: digest(`frame:${frameIdx}:${label}:${state}`),
      pixelsDigest: digest(state),
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: Date.now(), completedAt: Date.now() } }
  }

  const reader = createDarwinProgressSurfaceReader({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 1234,
    windowId: 5678,
    log: (line) => logs.push(line),
    run: async (_file, args) => {
      helperCalls.push([...args])
      if (args[0] === "window-state") {
        expect(args).toEqual(["window-state", "1234", "5678", "--own-only"])
        if (opts.windowUnreadableOn === "omitted") {
          return JSON.stringify({
            windowCount: 1,
            axTitle: null,
            minimized: null,
            tabGroupCount: 0,
            tabs: [],
          })
        }
        if (opts.windowUnreadableOn === "unreadable-child" && progressState === "9;4;1;50") {
          // One unreadable AX child among readable ones makes the whole tab list null and windowReadable false.
          return JSON.stringify({
            windowCount: 1,
            windowReadable: false,
            windowUnreadableReason: "AX child role unreadable (AXError -25204)",
            axTitle: appId === "terminal-app" ? "Terminal — bash" : "Warp",
            minimized: false,
            tabGroupCount: 1,
            tabs: null,
          })
        }
        if (opts.windowUnreadableOn === "null-tabs-despite-readable") {
          // Defense in depth: even if windowReadable were true, tabs: null (unknown list) MUST keep the reading Open.
          return JSON.stringify({
            windowCount: 1,
            windowReadable: true,
            axTitle: appId === "terminal-app" ? "Terminal — bash" : "Warp",
            minimized: false,
            tabGroupCount: 1,
            tabs: null,
          })
        }
        const unreadableNow =
          opts.windowUnreadableOn === "baseline" ||
          (opts.windowUnreadableOn === "9;4;1;50" && progressState === "9;4;1;50")
        if (unreadableNow) {
          return JSON.stringify({
            windowCount: 1,
            windowReadable: false,
            windowUnreadableReason: "AXWindows unreadable",
            axTitle: null,
            minimized: null,
            tabGroupCount: 0,
            tabs: [],
          })
        }
        return JSON.stringify({
          windowCount: 1,
          windowReadable: true,
          axTitle: appId === "terminal-app" ? "Terminal — bash" : "Warp",
          minimized: false,
          tabGroupCount: 1,
          tabs: [{ role: "AXRadioButton", subrole: "AXTabButton", title: "tab-1" }],
        })
      }
      if (args[0] === "dock-icon") {
        if (opts.dockUnreadable) {
          return JSON.stringify({ readable: false, found: false, reason: "Dock unavailable" })
        }
        const dockChanged = opts.dockShowsOn && progressState === opts.dockShowsOn
        return JSON.stringify({
          readable: true,
          found: true,
          statusLabelPresent: Boolean(dockChanged),
          statusLabelSha256: dockChanged ? createHash("sha256").update("SECRET_BADGE_50%").digest("hex") : null,
          frame: { x: 100, y: 800, width: 64, height: 64 },
          progressValues: dockChanged ? ["0.5"] : [],
          occlusionChecked: true,
          occluded: Boolean(opts.dockOccluded),
          occludingWindows: opts.dockOccluded ? [{ number: 999, layer: 25 }] : [],
          occlusionReason: opts.dockOccluded ? "non-Dock window(s) overlap the Dock icon rectangle" : null,
        })
      }
      throw new Error(`Unexpected helper command: ${args.join(" ")}`)
    },
    captureDockRect: async (_rect, _label) => {
      if (opts.dockDigestMissing) {
        return { digest: undefined, missingReason: "Dock icon capture failed: screencapture exited 1" }
      }
      const dockChanged = opts.dockShowsOn && progressState === opts.dockShowsOn
      return { digest: digest(dockChanged ? `dock:${progressState}` : "dock:idle") }
    },
  })

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc9-progress"],
      subject: {
        kind: "term",
        id: appId,
        version: appId === "terminal-app" ? "2.15" : "v0.2026.12.09.08.19.stable_01",
        os: "macos",
      },
      ownedTerminal: OWNED_TERMINAL,
      capture,
      captureGeometry: {
        geometry: { originX: 0, originY: 0, cellWidth: 10, cellHeight: 20, cols: 100, rows: 30 },
        source: "fixture",
      },
      macOsc9Progress: {
        readAuxSurfaces: reader.readAuxSurfaces,
        waitMs: async (ms) => {
          waits.push(ms)
        },
      },
    })
    return {
      batch,
      row: batch.results.find((r) => r.featureId === "extensions.osc9-progress"),
      sent,
      waits,
      logs,
      helperCalls,
    }
  } finally {
    process.stdout.write = origWrite
  }
}

/** What the run's own reader says to this row; a row it refuses costs the whole run (53007782855). */
function readBack(batch: Awaited<ReturnType<typeof runProbeBatch>>, featureId: string) {
  const observation = batch.observations.find((entry) => entry.featureId === featureId)
  return parseObservation(
    JSON.parse(JSON.stringify(observation)),
    "test run",
    new Set([featureId]),
    batch.rawReplies,
    JSON.parse(JSON.stringify(batch.assertions)),
    batch.screenshotRefs,
    [],
  )
}

// @failure Four-surface macOS OSC 9;4 probe leaks minimized titles/raw logs/dock PNGs, ignores Dock occlusion, or hides missing readings.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc9ProgressResult.
describe("Four-surface OSC 9;4 progress reader for Terminal.app and Warp (Piece 45 point 6 & @dev/43 repair 2)", () => {
  it.each(["terminal-app", "warp"] as const)(
    "declares %s untestable naming all 4 places, uses --own-only, keeps no dockRef/raw logs/badge text",
    async (appId) => {
      const { row, sent, waits, logs } = await runOsc9Progress({ appId })
      const joined = sent.join("")
      expect(joined).toContain("\x1b]9;7999\x07")
      expect(joined).toContain("\x1b]9;4;1;50\x07")
      expect(joined).toContain("\x1b]9;4;2;50\x07")
      expect(joined).toContain("\x1b]9;4;3\x07")
      expect(joined).toContain("\x1b]9;4;0\x07")
      expect(waits).toEqual([1000, 1000, 1000, 1000, 1000])
      expect(row?.status).toBe("untestable")
      expect(row?.reason).toContain("window")
      expect(row?.reason).toContain("tab bar")
      expect(row?.reason).toContain("title bar")
      expect(row?.reason).toContain("Dock icon")
      // Privacy checks (@dev/43 repair 2): no dockRef, no dockMinimized, no raw JSON in logs.
      const serialized = JSON.stringify(row)
      expect(serialized).not.toContain("dockRef")
      expect(serialized).not.toContain("dockMinimized")
      expect(serialized).not.toContain("statusLabelSha256")
      expect(logs.join("\n")).not.toContain("axTitle")
      expect(logs.join("\n")).not.toContain("dockMinimized")
      expect(logs.join("\n")).not.toContain("SECRET_BADGE")
    },
  )

  it("grades supported when Dock icon shows progress on 9;4;1;50 and clears on 9;4;0 without storing raw status-label text", async () => {
    const { row, logs } = await runOsc9Progress({ appId: "warp", dockShowsOn: "9;4;1;50" })
    expect(row?.status).toBe("supported")
    expect(JSON.stringify(row)).not.toContain("SECRET_BADGE_50%")
    expect(logs.join("\n")).not.toContain("SECRET_BADGE_50%")
  })

  it("keeps reading open and names number+layer when another window lies over the Dock icon (@dev/43 repair 2)", async () => {
    const { row } = await runOsc9Progress({ appId: "terminal-app", dockOccluded: true })
    expect(row?.status).toBe("probe-todo")
    expect(row?.reason).toContain("occluded")
    expect(row?.reason).toContain("#999")
    expect(row?.reason).toContain("layer 25")
  })

  it("stays open and explicitly says what is missing when Dock reading or pixel digest is absent (@dev/43 repair 2)", async () => {
    const unreadable = await runOsc9Progress({ dockUnreadable: true })
    expect(unreadable.row?.status).toBe("probe-todo")
    expect(unreadable.row?.reason).toContain("Dock icon Accessibility reading is missing")
    expect(unreadable.row?.reason).toContain("Dock unavailable")

    const noDigest = await runOsc9Progress({ dockDigestMissing: true })
    expect(noDigest.row?.status).toBe("probe-todo")
    expect(noDigest.row?.reason).toContain("Dock icon pixel digest reading is missing")
    expect(noDigest.row?.reason).toContain("screencapture exited 1")
  })

  it("treats an unreadable window as Open, NEVER as a progress change or Untestable (@dev/43 unknown-vs-0)", async () => {
    // On 9;4;1;50, window-state fails and returns axTitle: null, tabs: [] — previously looked like a change vs baseline!
    const unreadableOnTarget = await runOsc9Progress({ appId: "terminal-app", windowUnreadableOn: "9;4;1;50" })
    expect(unreadableOnTarget.row?.status).toBe("probe-todo")
    expect(unreadableOnTarget.row?.reason).toContain("window Accessibility reading is missing")
    expect(unreadableOnTarget.row?.reason).toContain("AXWindows unreadable")

    const unreadableOnBaseline = await runOsc9Progress({ appId: "warp", windowUnreadableOn: "baseline" })
    expect(unreadableOnBaseline.row?.status).toBe("probe-todo")
    expect(unreadableOnBaseline.row?.reason).toContain("window Accessibility reading is missing")

    const omittedReadable = await runOsc9Progress({ appId: "warp", windowUnreadableOn: "omitted" })
    expect(omittedReadable.row?.status).toBe("probe-todo")
  })

  it("treats one unreadable AX child among readable ones (tabs: null) as Open, NEVER Untestable or Supported (@dev/43 repair 3)", async () => {
    const unreadableChild = await runOsc9Progress({ appId: "terminal-app", windowUnreadableOn: "unreadable-child" })
    expect(unreadableChild.row?.status).toBe("probe-todo")
    expect(unreadableChild.row?.reason).toContain("AX child role unreadable (AXError -25204)")

    const nullTabs = await runOsc9Progress({ appId: "warp", windowUnreadableOn: "null-tabs-despite-readable" })
    expect(nullTabs.row?.status).toBe("probe-todo")
    expect(nullTabs.row?.reason).toContain("tabs is null")
  })

  it("waits until two baseline readings in a row agree, and compares with the second one", async () => {
    const rested = await runOsc9Progress({ baselineRestsAfter: 3, dockShowsOn: "9;4;1;50" })
    expect(rested.row?.status).toBe("supported")
    expect(readBack(rested.batch, "extensions.osc9-progress")).toMatchObject({ outcome: "supported" })
    const calm = await runOsc9Progress({ baselineRestsAfter: 3 })
    expect(calm.row?.status).toBe("untestable")
    expect((await runOsc9Progress({ baselineRestsAfter: 9 })).row?.status).toBe("probe-todo")
  }, 15_000)

  it("stays open when any safeguard fails (mutation check of every guard)", async () => {
    // Safeguard 1: made-up 9;7999 changes window
    expect((await runOsc9Progress({ windowShowsOn: "9;7999" })).row?.status).toBe("probe-todo")
    // Safeguard 2: made-up 9;7999 changes Dock icon
    expect((await runOsc9Progress({ dockShowsOn: "9;7999" })).row?.status).toBe("probe-todo")
    // Safeguard 3: plain paint sensitivity fails
    expect((await runOsc9Progress({ plainPaintFails: true })).row?.status).toBe("probe-todo")
    // Safeguard 4: baseline unstable
    expect((await runOsc9Progress({ unstableBaseline: true })).row?.status).toBe("probe-todo")
    // Safeguard 5: change does not clear back on 9;4;0
    expect((await runOsc9Progress({ dockShowsOn: "9;4;3", clearFails: true })).row?.status).toBe("probe-todo")
    // Safeguard 6: CSI 6 n unanswered before Dock settle -> open
    expect((await runOsc9Progress({ dropPositionOn: 2 })).row?.status).toBe("probe-todo")
  }, 15_000)
})
