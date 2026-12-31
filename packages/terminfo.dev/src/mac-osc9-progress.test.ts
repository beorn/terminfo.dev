/**
 * Tests for four-surface OSC 9;4 progress reader on macOS Terminal.app and Warp (#34529 Piece 45 point 6).
 *
 * Exercises the real caller (`runProbeBatch` -> `extensions.ts` -> `macOsc9ProgressResult`) and
 * `createDarwinProgressSurfaceReader` (read-only Dock AX + Dock PNG capture) and verifies:
 * - Nothing anywhere across window, tab bar, title bar, and Dock icon (with 9;7999 unchanged) -> Untestable naming all 4 places;
 * - Supported when 9;4;1;50, 9;4;2;50, or 9;4;3 changes any surface (including Dock icon) and clears on 9;4;0;
 * - Unsupported ONLY when another command showed progress on those surfaces in the same run;
 * - Every safeguard mutation turns the verdict open (`probe-todo`), never a false Yes, No, or Untestable.
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ObservationFrame } from "@terminfo/probe-defs"
import { createDarwinProgressSurfaceReader } from "./darwin-input.ts"
import * as terminalOwnership from "./owned-terminal.ts"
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
  readonly clearFails?: boolean
  readonly dockUnreadable?: boolean
  readonly plainPaintFails?: boolean
  readonly unstableBaseline?: boolean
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
    if (opts.unstableBaseline && label.includes("baseline-2")) {
      baselineCall += 1
      state = `win:drift-${baselineCall}`
    }
    if (opts.windowShowsOn && progressState === opts.windowShowsOn) {
      state = `win:progress:${progressState}`
    }
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: Date.now(),
      ref: digest(`frame:${frameIdx}:${label}:${state}`),
      pixelsDigest: digest(state),
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: Date.now(), completedAt: Date.now() } }
  }

  const reader = createDarwinProgressSurfaceReader({
    helperPath: "/fixture/darwin-input-helper",
    appPid: 1234,
    windowId: 5678,
    run: async (_file, args) => {
      if (args[0] === "window-state") {
        return JSON.stringify({
          windowCount: 1,
          axTitle: appId === "terminal-app" ? "Terminal — bash" : "Warp",
          minimized: false,
          tabGroupCount: 1,
          tabs: [{ role: "AXRadioButton", subrole: "AXTabButton", title: "tab-1" }],
          dockReadable: !opts.dockUnreadable,
          dockMinimized: [],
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
          title: appId === "terminal-app" ? "Terminal" : "Warp",
          statusLabel: dockChanged ? "50%" : null,
          frame: { x: 100, y: 800, width: 64, height: 64 },
          progressValues: dockChanged ? ["0.5"] : [],
        })
      }
      throw new Error(`Unexpected helper command: ${args.join(" ")}`)
    },
    captureDockRect: async (_rect, _label) => {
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
    return { batch, row: batch.results.find((r) => r.featureId === "extensions.osc9-progress"), sent, waits }
  } finally {
    process.stdout.write = origWrite
  }
}

// @failure Four-surface macOS OSC 9;4 probe misses Dock/tab/title bar, skips CSI 6 n + 1 s wait, or accepts failed controls.
// @consumer serve.ts -> runProbeBatch -> extensions.ts -> macOsc9ProgressResult.
describe("Four-surface OSC 9;4 progress reader for Terminal.app and Warp (Piece 45 point 6)", () => {
  it.each(["terminal-app", "warp"] as const)(
    "declares %s untestable naming window, tab bar, title bar and Dock icon after CSI 6 n + 1 s waits",
    async (appId) => {
      const { row, sent, waits } = await runOsc9Progress({ appId })
      const joined = sent.join("")
      expect(joined).toContain("\x1b]9;7999\x07")
      expect(joined).toContain("\x1b]9;4;1;50\x07")
      expect(joined).toContain("\x1b]9;4;2;50\x07")
      expect(joined).toContain("\x1b]9;4;3\x07")
      expect(joined).toContain("\x1b]9;4;0\x07")
      // All five commands wait for CSI 6 n followed by 1000 ms for Dock redraw.
      expect(waits).toEqual([1000, 1000, 1000, 1000, 1000])
      expect(row?.status).toBe("untestable")
      expect(row?.reason).toContain("window")
      expect(row?.reason).toContain("tab bar")
      expect(row?.reason).toContain("title bar")
      expect(row?.reason).toContain("Dock icon")
    },
  )

  it("grades supported when Dock icon shows progress on 9;4;1;50 and clears on 9;4;0 while 9;7999 stays unchanged", async () => {
    const { row } = await runOsc9Progress({ appId: "warp", dockShowsOn: "9;4;1;50" })
    expect(row?.status).toBe("supported")
  })

  it("stays open when any safeguard fails (mutation check of every guard)", async () => {
    // Safeguard 1: Dock unreadable -> open (never Untestable)
    expect((await runOsc9Progress({ dockUnreadable: true })).row?.status).toBe("probe-todo")
    // Safeguard 2: made-up 9;7999 changes window
    expect((await runOsc9Progress({ windowShowsOn: "9;7999" })).row?.status).toBe("probe-todo")
    // Safeguard 3: made-up 9;7999 changes Dock icon
    expect((await runOsc9Progress({ dockShowsOn: "9;7999" })).row?.status).toBe("probe-todo")
    // Safeguard 4: plain paint sensitivity fails
    expect((await runOsc9Progress({ plainPaintFails: true })).row?.status).toBe("probe-todo")
    // Safeguard 5: baseline unstable
    expect((await runOsc9Progress({ unstableBaseline: true })).row?.status).toBe("probe-todo")
    // Safeguard 6: change does not clear back on 9;4;0
    expect((await runOsc9Progress({ dockShowsOn: "9;4;3", clearFails: true })).row?.status).toBe("probe-todo")
    // Safeguard 7: CSI 6 n unanswered before Dock settle -> open
    expect((await runOsc9Progress({ dropPositionOn: 2 })).row?.status).toBe("probe-todo")
  })
})
