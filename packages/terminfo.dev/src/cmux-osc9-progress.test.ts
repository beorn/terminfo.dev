/**
 * @failure cmux 0.65.2's `extensions.osc9-progress` either fails to grade Yes/No through real `runProbeBatch` ->
 *   `parseObservation` + `validateCurrentAssertions`, OR fails any of @dev/43's five Piece 59 invariants:
 *   (1) missing or foreign `CMUX_WORKSPACE_ID` must refuse before any command and never drop `--workspace`,
 *   (2) ownership/focus/prompt must be re-checked right before `set-progress`,
 *   (3) `clear-progress` returning `ok:false` (or cleanup failure) must be recorded and keep the row Open,
 *   (4) every look of every step counts (failed sidebar read at call 4, 5, or 6 -> Open; transient progress
 *       only at look 1 -> never No; grader replay reproduces identical outcome from retained looks),
 *   (5) unknown `progress` shapes in `parseCmuxSidebarProgress` must return `readable: false`, never `present: false`,
 *   OR leaks titles/labels/paths/other workspaces (#34529 Piece 59 repair).
 * @level l1
 * @consumer `serve.ts -> runProbeBatch -> extensions.ts -> cmuxOsc9ProgressResult` and `createCmuxOsc9ProgressDriver`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { gradeCmuxOsc9Progress, type CmuxOsc9ProgressReading, type ObservationFrame } from "@terminfo/probe-defs"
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

const OWNED_SURFACE = "surf-owned-1"
const OWNED_WORKSPACE = "ws-owned-1"

const digest = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`

afterEach(() => {
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

interface SimOpts {
  readonly workspaceId?: string
  readonly reportedWorkspaceId?: string
  readonly oscShowsOn?: "9;4;1;50" | "9;4;2;50" | "9;4;3" | "99999"
  readonly oscClearFails?: boolean
  readonly socketSetFails?: boolean
  readonly socketSetInvisible?: boolean
  readonly socketClearFails?: boolean
  readonly socketClearLeavesBar?: boolean
  readonly sidebarHidden?: boolean
  readonly focusLostAtCheck?: number
  readonly configChanged?: boolean
  readonly dropPositionOn?: number
  /** Fail `sidebar-state` on this 1-indexed call number (e.g. 4, 5, or 6). */
  readonly failSidebarReadOnCall?: number
  /** Report transient `progress=0.50` ONLY on look 1 of `9;4;1;50` (window unchanged, looks 2 & 3 `none`). */
  readonly socketProgressOnlyAtLook1?: boolean
  /** The bar shows for the first time at the first look after `9;4;0`, then goes. */
  readonly shownLateAtFirstClear?: boolean
}

function surfaceListJson(workspaceId: string, surfaceId: string) {
  return JSON.stringify({
    workspace_id: workspaceId,
    surfaces: [
      {
        id: surfaceId,
        type: "terminal",
        focused: true,
        selected_in_pane: true,
        resume_binding: null,
        tmux_start_command: null,
        dock_scope: null,
        initial_command: "/bin/zsh",
      },
    ],
  })
}

function workspaceCurrentJson(workspaceId: string) {
  return JSON.stringify({
    scope: "local_workspace",
    workspace_id: workspaceId,
    workspace: {
      id: workspaceId,
      selected: true,
      remote: { enabled: false, connected: false },
      current_directory: "/Users/runner/work/terminfo.dev",
    },
  })
}

async function runCmuxOsc9Progress(opts: SimOpts = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

  let painted = false
  let oscProgress: "none" | "9;4;1;50" | "9;4;2;50" | "9;4;3" | "99999" = "none"
  let oscStickyShown = false
  let socketProgressValue: number | null = null
  let frameIdx = 0
  let cprCalls = 0
  let focusCheckCalls = 0
  let sidebarReadCalls = 0
  let normalLookCount = 0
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
    if (opts.oscShowsOn && oscProgress === opts.oscShowsOn) {
      oscStickyShown = true
      state = `cmux:osc-progress:${oscProgress}`
    } else if (opts.oscClearFails && oscStickyShown) {
      state = "cmux:osc-progress:stuck"
    } else if (opts.shownLateAtFirstClear && label === "cmux-osc9-cleared") {
      state = "cmux:osc-progress:late"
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
  const reportedWs = opts.reportedWorkspaceId ?? OWNED_WORKSPACE

  const driver = createCmuxOsc9ProgressDriver({
    executable: "/Applications/cmux.app/Contents/MacOS/cmux",
    surface: OWNED_SURFACE,
    ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : { workspaceId: OWNED_WORKSPACE }),
    appPid: 4242,
    configAtLaunch: configLaunch,
    observeConfig: () => configAfter,
    verifyOwner: async () => {},
    checkWindow: () => {
      focusCheckCalls += 1
      const lost = opts.focusLostAtCheck !== undefined && focusCheckCalls === opts.focusLostAtCheck
      return {
        frontmostPid: lost ? 9999 : 4242,
        promptOwner: null,
        visibleWindows: [],
      }
    },
    spawn: (args) => {
      cliCalls.push([...args])
      if (args[0] === "rpc" && args[1] === "surface.list") {
        return { status: 0, stdout: surfaceListJson(reportedWs, OWNED_SURFACE), stderr: "" }
      }
      if (args[0] === "rpc" && args[1] === "workspace.current") {
        return { status: 0, stdout: workspaceCurrentJson(reportedWs), stderr: "" }
      }
      if (args[0] === "sidebar-state") {
        sidebarReadCalls += 1
        if (opts.failSidebarReadOnCall === sidebarReadCalls) {
          return { status: 1, stdout: "", stderr: "transient socket failure" }
        }
        let progressVal = "none"
        if (socketProgressValue !== null) {
          progressVal = `${socketProgressValue.toFixed(2)} Secret Progress Label`
        } else if (opts.oscShowsOn && oscProgress === opts.oscShowsOn) {
          progressVal = "0.50"
        } else if (opts.socketProgressOnlyAtLook1 && oscProgress === "9;4;1;50") {
          normalLookCount += 1
          if (normalLookCount === 1) progressVal = "0.50"
        }
        const stdout = [
          `tab=${reportedWs}`,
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
          geometry: { cellWidth: 8, cellHeight: 16, textWidth: 800, textHeight: 480 },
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
          trace: { captureCommand: "fixture", startedAt: Date.now(), completedAt: Date.now() },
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

describe("cmux 0.65.2 OSC 9;4 sidebar progress (#34529 Piece 59 & @dev/43 repair)", () => {
  const progressRow = (batch: Awaited<ReturnType<typeof runCmuxOsc9Progress>>["batch"]) =>
    batch.results.find((r) => r.featureId === "extensions.osc9-progress")!

  it("parseCmuxSidebarProgress parses valid progress, strips private fields, and marks every unknown shape unreadable (never absent)", () => {
    const none = parseCmuxSidebarProgress("title=SecretTitle\ncwd=/Users/alice/private\nprogress=none\nother=ws-2\n")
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

    // Point 5: every unknown shape of "progress" MUST be unreadable, NEVER { readable: true, present: false }.
    for (const unknownPayload of [
      JSON.stringify({ progress: {} }),
      JSON.stringify({ progress: { label: "working" } }),
      JSON.stringify({ progress: { value: "0.5" } }),
      JSON.stringify({ progress: true }),
      JSON.stringify({ progress: [0.5] }),
      JSON.stringify({ progress: "indeterminate" }),
      "progress=",
      "progress=indeterminate",
    ]) {
      const parsed = parseCmuxSidebarProgress(unknownPayload)
      expect(parsed.readable, `unknown shape must be unreadable: ${unknownPayload}`).toBe(false)
    }
  })

  it("grades finished Yes and finished No cleanly through real runProbeBatch -> parseObservation + validateCurrentAssertions, replays deterministically, and leaks zero titles/workspaces", async () => {
    const yesRun = await runCmuxOsc9Progress({ oscShowsOn: "9;4;2;50" })
    const yesRow = progressRow(yesRun.batch)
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
    const noRow = progressRow(noRun.batch)
    expect(noRow.status).toBe("unsupported")
    expect(noRun.cliCalls).toContainEqual(["set-progress", "0.5", "--workspace", OWNED_WORKSPACE])
    expect(noRun.cliCalls).toContainEqual(["clear-progress", "--workspace", OWNED_WORKSPACE])

    // Grader replay from retained looks produces the exact same outcome.
    const savedReading = JSON.parse(
      noRun.batch.rawReplies["extensions.osc9-progress.callbackResponse"]!,
    ) as CmuxOsc9ProgressReading
    expect(savedReading.normal50Looks?.length).toBe(3)
    expect(savedReading.error50Looks?.length).toBe(3)
    expect(savedReading.indeterminateLooks?.length).toBe(3)
    expect(gradeCmuxOsc9Progress(savedReading).tests?.[0]?.status).toBe("unsupported")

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

    const serialized = JSON.stringify({ rawReplies: noRun.batch.rawReplies, assertions: noRun.batch.assertions })
    expect(serialized).not.toContain("PRIVATE-WINDOW-TITLE")
    expect(serialized).not.toContain("OTHER-WORKSPACE-SECRET")
    expect(serialized).not.toContain("Secret Progress Label")
    expect(serialized).not.toContain("/Users/private")
  })

  it("Point 1: missing or foreign CMUX_WORKSPACE_ID stays Open before any command and never runs set-progress/clear-progress", async () => {
    const missingWs = await runCmuxOsc9Progress({ workspaceId: "" })
    expect(progressRow(missingWs.batch).status).toBe("probe-todo")
    expect(progressRow(missingWs.batch).reason).toMatch(/CMUX_WORKSPACE_ID is missing/)
    expect(
      missingWs.cliCalls.some((c) => c[0] === "sidebar-state" || c[0] === "set-progress" || c[0] === "clear-progress"),
    ).toBe(false)

    const foreignWs = await runCmuxOsc9Progress({ workspaceId: "ws-foreign-99", reportedWorkspaceId: OWNED_WORKSPACE })
    expect(progressRow(foreignWs.batch).status).toBe("probe-todo")
    expect(progressRow(foreignWs.batch).reason).toMatch(/differs from CMUX_WORKSPACE_ID/)
    expect(
      foreignWs.cliCalls.some((c) => c[0] === "sidebar-state" || c[0] === "set-progress" || c[0] === "clear-progress"),
    ).toBe(false)
  })

  it("Point 2 & 3: focus lost right before set-progress skips set-progress and stays Open; clear-progress ok:false stays Open and records cleanupError", async () => {
    // Check 1 = initial guard (focused), check 2 = pre-control guard right before set-progress (focus lost).
    const focusLostBeforeSet = await runCmuxOsc9Progress({ focusLostAtCheck: 2 })
    expect(progressRow(focusLostBeforeSet.batch).status).toBe("probe-todo")
    expect(progressRow(focusLostBeforeSet.batch).reason).toMatch(/lost focus right before cmux set-progress/)
    expect(focusLostBeforeSet.cliCalls.some((c) => c[0] === "set-progress")).toBe(false)

    const clearFalse = await runCmuxOsc9Progress({ socketClearFails: true })
    expect(progressRow(clearFalse.batch).status).toBe("probe-todo")
    expect(progressRow(clearFalse.batch).reason).toMatch(/clear-progress cleanup failed/)
    const saved = JSON.parse(
      clearFalse.batch.rawReplies["extensions.osc9-progress.callbackResponse"]!,
    ) as CmuxOsc9ProgressReading
    expect(saved.cleanupError).toMatch(/clear-progress failed/)
  })

  it("stays Open, and draws no control bar, when progress shows for the first time after 9;4;0", async () => {
    const late = await runCmuxOsc9Progress({ shownLateAtFirstClear: true })
    expect(progressRow(late.batch).status).toBe("probe-todo")
    expect(progressRow(late.batch).reason).toMatch(/may have shown late/)
    expect(late.cliCalls.some((c) => c[0] === "set-progress")).toBe(false)
    const saved = JSON.parse(
      late.batch.rawReplies["extensions.osc9-progress.callbackResponse"]!,
    ) as CmuxOsc9ProgressReading
    expect(saved.clearedLooks).toHaveLength(2)
    // A replay with a control that worked must not turn it into a No either.
    const quiet = await runCmuxOsc9Progress()
    expect(progressRow(quiet.batch).status).toBe("unsupported")
    const { socketControl } = JSON.parse(
      quiet.batch.rawReplies["extensions.osc9-progress.callbackResponse"]!,
    ) as CmuxOsc9ProgressReading
    const replayed = gradeCmuxOsc9Progress({ ...saved, socketControl })
    expect(replayed.pass).toBe(false)
    expect(replayed.notTested?.noObservable).toMatch(/may have shown late/)
  })

  it("Point 4: failed sidebar-state at call 4, 5, and 6 each stays Open; progress only at look 1 is never a No", async () => {
    for (const failCall of [4, 5, 6] as const) {
      const failed = await runCmuxOsc9Progress({ failSidebarReadOnCall: failCall })
      expect(progressRow(failed.batch).status, `failed sidebar-state at call ${failCall} must be Open`).toBe(
        "probe-todo",
      )
      expect(progressRow(failed.batch).reason).toMatch(/sidebar-state failed on at least one look/)
    }

    const look1Only = await runCmuxOsc9Progress({ socketProgressOnlyAtLook1: true })
    expect(progressRow(look1Only.batch).status).toBe("probe-todo")
    expect(progressRow(look1Only.batch).reason).toMatch(/reported progress at one or more looks/)
    // Must never invoke set-progress or grade No when look 1 saw progress.
    expect(look1Only.cliCalls.some((c) => c[0] === "set-progress")).toBe(false)
    const saved = JSON.parse(
      look1Only.batch.rawReplies["extensions.osc9-progress.callbackResponse"]!,
    ) as CmuxOsc9ProgressReading
    expect(saved.normal50Looks?.[0]?.socketProgress.present).toBe(true)
    expect(saved.normal50Looks?.[1]?.socketProgress.present).toBe(false)
    const replayed = gradeCmuxOsc9Progress(saved)
    expect(replayed.pass).toBe(false)
    expect(replayed.notTested?.noObservable).toMatch(/reported progress at one or more looks/)
  })

  it("stays Open on hidden sidebar, made-up 99999 change, failed OSC clear, invisible set-progress, config change, or dropped CSI 6 n", async () => {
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

    const invisible = await runCmuxOsc9Progress({ socketSetInvisible: true })
    expect(progressRow(invisible.batch).status).toBe("probe-todo")
    expect(progressRow(invisible.batch).reason).toMatch(/did not visibly change/)

    const configChanged = await runCmuxOsc9Progress({ configChanged: true })
    expect(progressRow(configChanged.batch).status).toBe("probe-todo")
    expect(progressRow(configChanged.batch).reason).toMatch(/config/)

    const droppedPos = await runCmuxOsc9Progress({ dropPositionOn: 5 })
    expect(progressRow(droppedPos.batch).status).toBe("probe-todo")
    expect(progressRow(droppedPos.batch).reason).toMatch(/CSI 6 n|still owed the answer/)
  }, 15_000)
})
