/**
 * @failure cmux 0.65.2's `extensions.osc9-progress` either fails to grade Yes when OSC 9;4 visibly changes
 *   cmux's whole-window sidebar and clears back on 9;4;0 (with made-up OSC 99999 inert), OR fails to grade
 *   No when OSC 9;4 changes nothing and in-run `cmux set-progress` visibly changes the same sidebar and
 *   `cmux clear-progress` restores it, OR grades Yes/No when any safeguard fails (hidden sidebar, failed or
 *   invisible `cmux set-progress` control, failed `cmux clear-progress`, changed made-up control, focus lost,
 *   config changed, unanswered CSI 6 n), OR leaks workspace titles/labels/paths/other workspaces, OR fails
 *   `parseObservation` / `validateCurrentAssertions` in `@terminfo/run-parser` (#34529 Piece 59).
 * @level l1
 * @consumer `serve.ts -> runProbeBatch -> extensions.ts -> cmuxOsc9ProgressResult` and `createCmuxOsc9ProgressDriver`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ObservationFrame } from "@terminfo/probe-defs"
import { createCmuxOsc9ProgressDriver, parseCmuxSidebarProgress } from "./cmux-osc9-progress.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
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
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

interface SimOpts {
  readonly oscShowsOn?: "9;4;1;50" | "9;4;2;50" | "9;4;3" | "99999"
  readonly oscClearFails?: boolean
  readonly socketSetFails?: boolean
  readonly socketSetInvisible?: boolean
  readonly socketClearFails?: boolean
  readonly socketClearLeavesBar?: boolean
  readonly sidebarHidden?: boolean
  readonly focusLost?: boolean
  readonly configChanged?: boolean
  readonly dropPositionOn?: number
  /** sidebar-state fails on these calls, counted from 1. */
  readonly sidebarStateFailsOn?: (call: number) => boolean
  /** The form shows only from this look on. */
  readonly oscShowsAtLook?: number
}

async function runCmuxOsc9Progress(opts: SimOpts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  let painted = false
  let oscProgress: "none" | "9;4;1;50" | "9;4;2;50" | "9;4;3" | "99999" = "none"
  let oscStickyShown = false
  let socketProgressValue: number | null = null
  let frameIdx = 0
  let cprCalls = 0
  let sidebarReads = 0
  let looks = 0
  const cliCalls: string[][] = []

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[2;2HX")) painted = true
    if (text.includes("\x1b[2;2H ")) painted = false
    if (text.includes("\x1b]99999\x07")) oscProgress = "99999"
    if (text.includes("\x1b]9;4;1;50\x07")) oscProgress = "9;4;1;50"
    if (text.includes("\x1b]9;4;2;50\x07")) oscProgress = "9;4;2;50"
    if (text.includes("\x1b]9;4;3\x07")) oscProgress = "9;4;3"
    if (text.includes("\x1b]9;4;0\x07") && !opts.oscClearFails) oscProgress = "none"
    if (text.includes("\x1b[6n")) {
      cprCalls += 1
      if (opts.dropPositionOn !== cprCalls) {
        queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
      }
    }
    return true
  }) as typeof process.stdout.write

  const capture: ProbeCapture = async ({ role, label, cells }) => {
    frameIdx += 1
    let state = painted ? "cmux:painted" : "cmux:blank"
    if (opts.oscShowsOn && oscProgress === opts.oscShowsOn && ++looks >= (opts.oscShowsAtLook ?? 1)) {
      oscStickyShown = true
      state = `cmux:osc-progress:${oscProgress}`
    } else if (opts.oscClearFails && oscStickyShown) {
      state = `cmux:osc-progress:stuck`
    } else if (socketProgressValue !== null && !opts.socketSetInvisible) {
      state = `cmux:socket-progress:${socketProgressValue}`
    }
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: 1_798_000_000_000 + frameIdx,
      ref: digest(`frame:${frameIdx}:${label}:${state}`),
      pixelsDigest: digest(state),
      ...(cells && {
        cellCrop: {
          origin: { x: opts.sidebarHidden ? 8 : 240, y: 64 },
          originBasis: { kind: "calibrated", note: "fixture text-area origin" },
          cells,
        },
      }),
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: Date.now(), completedAt: Date.now() } }
  }

  const configLaunch = { read: "present" as const, sha256: "a".repeat(64) }
  const configAfter = opts.configChanged ? { read: "present" as const, sha256: "b".repeat(64) } : configLaunch

  const driver = createCmuxOsc9ProgressDriver({
    executable: "/Applications/cmux.app/Contents/MacOS/cmux",
    workspaceId: "ws-owned-1",
    appPid: 4242,
    configAtLaunch: configLaunch,
    observeConfig: () => configAfter,
    verifyOwner: async () => {},
    checkWindow: () => ({
      frontmostPid: opts.focusLost ? 9999 : 4242,
      promptOwner: null,
      visibleWindows: [],
    }),
    spawn: (args) => {
      cliCalls.push([...args])
      if (args[0] === "sidebar-state") {
        if (opts.sidebarStateFailsOn?.(++sidebarReads)) return { status: 1, stdout: "", stderr: "timed out" }
        const progressVal =
          socketProgressValue !== null
            ? `${socketProgressValue.toFixed(2)} Secret Progress Label`
            : opts.oscShowsOn && oscProgress === opts.oscShowsOn && looks >= (opts.oscShowsAtLook ?? 1)
              ? "0.50"
              : "none"
        const stdout = [
          "tab=ws-owned-1",
          "title=PRIVATE-WINDOW-TITLE",
          "cwd=/Users/private/secret-project",
          "branch=main",
          `progress=${progressVal}`,
          "other_workspace=OTHER-WORKSPACE-SECRET",
        ].join("\n")
        return { status: 0, stdout, stderr: "" }
      }
      if (args[0] === "set-progress") {
        if (opts.socketSetFails) return { status: 1, stdout: "", stderr: "socket denied" }
        socketProgressValue = Number(args[1] ?? "0.5")
        return { status: 0, stdout: "OK\n", stderr: "" }
      }
      if (args[0] === "clear-progress") {
        if (opts.socketClearFails) return { status: 1, stdout: "", stderr: "clear failed" }
        if (!opts.socketClearLeavesBar) socketProgressValue = null
        return { status: 0, stdout: "OK\n", stderr: "" }
      }
      return { status: 1, stdout: "", stderr: "unexpected command" }
    },
    waitMs: async () => {},
  })

  try {
    const batch = await runProbeBatch({
      ids: ["extensions.osc9-progress"],
      subject: { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
      ownedTerminal: OWNED_TERMINAL,
      capture,
      prepareCapture: async ({ source, recordCapture }) => {
        source.captureGeometry = {
          geometry: {
            cellWidth: 8,
            cellHeight: 16,
            textWidth: 800,
            textHeight: 480,
          },
          source: "measured by complete raster calibration",
        }
        recordCapture({
          frame: {
            kind: "pixels",
            role: "control",
            label: "calibration",
            capturedAt: 1_798_000_000_000,
            ref: digest("cal"),
            pixelsDigest: digest("cal"),
          },
          trace: {
            captureCommand: "fixture",
            startedAt: Date.now(),
            completedAt: Date.now(),
          },
        })
      },
      cmuxOsc9Progress: driver,
      askReader: true,
    })
    return { batch, cliCalls }
  } finally {
    process.stdout.write = origWrite
  }
}

describe("cmux 0.65.2 OSC 9;4 sidebar progress (#34529 Piece 59)", () => {
  it("parseCmuxSidebarProgress parses plain-text and JSON progress while stripping titles, labels, paths, and other workspaces", () => {
    const none = parseCmuxSidebarProgress(
      "title=SecretTitle\ncwd=/Users/alice/private\nprogress=none\nother=ws-2\n",
    )
    expect(none).toEqual({ readable: true, present: false, value: null })
    expect(JSON.stringify(none)).not.toContain("SecretTitle")
    expect(JSON.stringify(none)).not.toContain("alice")

    const active = parseCmuxSidebarProgress("title=SecretTitle\nprogress=0.50 Secret Label Text\n")
    expect(active).toEqual({ readable: true, present: true, value: 0.5 })
    expect(JSON.stringify(active)).not.toContain("Secret")

    const jsonActive = parseCmuxSidebarProgress(
      JSON.stringify({ title: "Secret", cwd: "/private", progress: { value: 0.75, label: "SecretLabel" } }),
    )
    expect(jsonActive).toEqual({ readable: true, present: true, value: 0.75 })
    expect(JSON.stringify(jsonActive)).not.toContain("Secret")
  })

  it("grades finished Yes and finished No cleanly through real runProbeBatch -> parseObservation + validateCurrentAssertions with zero title/workspace leakage", async () => {
    const yesRun = await runCmuxOsc9Progress({ oscShowsOn: "9;4;1;50" })
    const yesRow = yesRun.batch.results.find((r) => r.featureId === "extensions.osc9-progress")!
    expect(yesRow.status).toBe("supported")
    expect(yesRun.cliCalls.some((c) => c[0] === "set-progress")).toBe(false)

    const yesObs = yesRun.batch.observations.find((o) => o.featureId === "extensions.osc9-progress")!
    const parsedYes = parseObservation(
      JSON.parse(JSON.stringify(yesObs)),
      "cmux-osc9:yes",
      new Set(["extensions.osc9-progress"]),
      yesRun.batch.rawReplies,
      JSON.parse(JSON.stringify(yesRun.batch.assertions)),
      yesRun.batch.screenshotRefs,
      yesRun.batch.textSnapshotRefs,
    )
    expect(parsedYes.outcome).toBe("supported")
    validateCurrentAssertions(
      JSON.parse(JSON.stringify(yesRun.batch.assertions)),
      yesRun.batch.rawReplies,
      yesRun.batch.results,
      "term",
      "cmux-osc9-progress.test:yes",
    )

    const noRun = await runCmuxOsc9Progress({})
    const noRow = noRun.batch.results.find((r) => r.featureId === "extensions.osc9-progress")!
    expect(noRow.status).toBe("unsupported")
    expect(noRun.cliCalls).toContainEqual(["set-progress", "0.5", "--workspace", "ws-owned-1"])
    expect(noRun.cliCalls).toContainEqual(["clear-progress", "--workspace", "ws-owned-1"])

    const noObs = noRun.batch.observations.find((o) => o.featureId === "extensions.osc9-progress")!
    const parsedNo = parseObservation(
      JSON.parse(JSON.stringify(noObs)),
      "cmux-osc9:no",
      new Set(["extensions.osc9-progress"]),
      noRun.batch.rawReplies,
      JSON.parse(JSON.stringify(noRun.batch.assertions)),
      noRun.batch.screenshotRefs,
      noRun.batch.textSnapshotRefs,
    )
    expect(parsedNo.outcome).toBe("unsupported")
    validateCurrentAssertions(
      JSON.parse(JSON.stringify(noRun.batch.assertions)),
      noRun.batch.rawReplies,
      noRun.batch.results,
      "term",
      "cmux-osc9-progress.test:no",
    )

    // Privacy invariant: never retain titles, labels, paths, or other workspaces anywhere in rawReplies or assertions.
    const serialized = JSON.stringify({ rawReplies: noRun.batch.rawReplies, assertions: noRun.batch.assertions })
    expect(serialized).not.toContain("PRIVATE-WINDOW-TITLE")
    expect(serialized).not.toContain("OTHER-WORKSPACE-SECRET")
    expect(serialized).not.toContain("Secret Progress Label")
    expect(serialized).not.toContain("/Users/private")
  })

  const progressRow = (batch: Awaited<ReturnType<typeof runCmuxOsc9Progress>>["batch"]) =>
    batch.results.find((r) => r.featureId === "extensions.osc9-progress")!

  it("stays Open when the cmux set-progress positive control fails, is invisible, or clear-progress does not restore", async () => {
    const setFailed = await runCmuxOsc9Progress({ socketSetFails: true })
    expect(progressRow(setFailed.batch).status).toBe("probe-todo")
    expect(progressRow(setFailed.batch).reason).toMatch(/set-progress control failed/)

    const invisible = await runCmuxOsc9Progress({ socketSetInvisible: true })
    expect(progressRow(invisible.batch).status).toBe("probe-todo")
    expect(progressRow(invisible.batch).reason).toMatch(/did not visibly change/)

    const clearFailed = await runCmuxOsc9Progress({ socketClearFails: true })
    expect(progressRow(clearFailed.batch).status).toBe("probe-todo")
    expect(progressRow(clearFailed.batch).reason).toMatch(/clear-progress failed/)

    const leftBar = await runCmuxOsc9Progress({ socketClearLeavesBar: true })
    expect(progressRow(leftBar.batch).status).toBe("probe-todo")
    expect(progressRow(leftBar.batch).reason).toMatch(/did not restore the start picture/)
  })

  it("a failed read of sidebar-state is unknown, never no progress", async () => {
    // The last look at 9;4;1;50 is the one that counts: baseline 1 and 2, made-up 3, then 4 to 6.
    const last = await runCmuxOsc9Progress({ sidebarStateFailsOn: (call) => call === 6 })
    expect(progressRow(last.batch).status).toBe("probe-todo")
    expect(progressRow(last.batch).reason).toMatch(/at some steps and not at others/)

    const never = await runCmuxOsc9Progress({ sidebarStateFailsOn: () => true })
    expect(progressRow(never.batch).status).toBe("unsupported")
    expect(never.batch.assertions.at(-1)?.observed).toMatch(/changed nothing in the picture of cmux's whole window/)
    expect(never.batch.assertions.at(-1)?.observed).not.toMatch(/sidebar-state/)
  })

  it("gives every form the control's three looks and cites the picture that changed", async () => {
    for (const form of ["9;4;2;50", "9;4;3"] as const) {
      const late = await runCmuxOsc9Progress({ oscShowsOn: form, oscShowsAtLook: 3 })
      expect(progressRow(late.batch).status).toBe("supported")
      const observed = late.batch.observations.find((o) => o.featureId === "extensions.osc9-progress")!
      const cited = observed.frames?.find((frame) => frame.ref === observed.screenshotRef)
      expect(cited?.label).toBe(form === "9;4;3" ? "cmux-osc9-indeterminate-3" : "cmux-osc9-error-50-3")
      expect(late.batch.assertions.at(-1)?.observed).toContain(`OSC ${form} picture: ${observed.screenshotRef}`)
    }
  })

  it("stays Open when sidebar is hidden as delivered, made-up 99999 changes pixels, clear fails, focus lost, config changed, or CSI 6 n drops", async () => {
    const hidden = await runCmuxOsc9Progress({ sidebarHidden: true })
    expect(progressRow(hidden.batch).status).toBe("probe-todo")
    expect(progressRow(hidden.batch).reason).toMatch(/sidebar is hidden as delivered/)
    expect(hidden.cliCalls.some((c) => c[0] === "set-progress")).toBe(false)

    const badMadeUp = await runCmuxOsc9Progress({ oscShowsOn: "99999" })
    expect(progressRow(badMadeUp.batch).status).toBe("probe-todo")
    expect(progressRow(badMadeUp.batch).reason).toMatch(/made-up OSC 99999/)

    const oscClearFail = await runCmuxOsc9Progress({ oscShowsOn: "9;4;1;50", oscClearFails: true })
    expect(progressRow(oscClearFail.batch).status).toBe("probe-todo")
    expect(progressRow(oscClearFail.batch).reason).toMatch(/9;4;0 did not restore/)

    const focusLost = await runCmuxOsc9Progress({ focusLost: true })
    expect(progressRow(focusLost.batch).status).toBe("probe-todo")
    expect(progressRow(focusLost.batch).reason).toMatch(/lost focus/)

    const configChanged = await runCmuxOsc9Progress({ configChanged: true })
    expect(progressRow(configChanged.batch).status).toBe("probe-todo")
    expect(progressRow(configChanged.batch).reason).toMatch(/config/)

    const droppedPos = await runCmuxOsc9Progress({ dropPositionOn: 5 })
    expect(progressRow(droppedPos.batch).status).toBe("probe-todo")
    expect(progressRow(droppedPos.batch).reason).toMatch(/CSI 6 n|still owed the answer/)
  })
})
