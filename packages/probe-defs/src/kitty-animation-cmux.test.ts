/**
 * @failure extensions.kitty-graphics.animation in cmux stayed open because a=f/a=a sent q=1, whole-window equality
 *   across several full turns was unchecked, and direct non-Kitty apps could not use a stored Kitty control run;
 *   dropping any of the four conditions (still shows, whole-window equal over several full turns, hand-selecting
 *   frame 2 changes nothing, refusal or stored Kitty control run) must keep the row Open or Yes, never No
 *   (#34529 Piece 65 Commit 2).
 * @level l1
 * @consumer extensions.kitty-graphics.animation app arm, decideKittyAnimation, runProbeBatch, parseObservation,
 *   and validateCurrentAssertions
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import * as terminalOwnership from "../../terminfo.dev/src/owned-terminal.ts"
import { readOuterKittyAnimationControlRecord, runProbeBatch } from "../../terminfo.dev/src/probes/unified.ts"
import { extensionsProbes } from "./extensions.ts"
import { recordExecutedProbe } from "./helpers.ts"
import {
  decideKittyAnimation,
  KITTY_FIRST_FRAME_ONLY_BRANCH,
  kittyFrameTransfer,
  kittyRootGap,
  kittySelectFrame,
  kittyStartPlayback,
  kittyStopPlayback,
} from "./kitty-capture.ts"
import type { CaptureRequest, ObservationFrame, OuterKittyAnimationControl, TermProbeSource } from "./types.ts"

const animationProbe = extensionsProbes.find((probe) => probe.id === "extensions.kitty-graphics.animation")!
const sha256 = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`
const KITTY_CONTROL: OuterKittyAnimationControl = {
  terminalId: "kitty",
  version: "0.51.1",
  controlRunId: "kitty-control-run-cmux-65",
}
const originalWrite = process.stdout.write

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.useRealTimers()
  vi.restoreAllMocks()
})

interface DirectAnimationOptions {
  readonly backendName?: string
  readonly backendVersion?: string
  readonly refusalAt?: "second frame" | "root frame gap" | "start playback" | "select frame 2"
  readonly bareRefusal?: boolean
  readonly outerKittyAnimationControl?: OuterKittyAnimationControl
  readonly playbackMoves?: boolean
  readonly playbackWholeChangesAt?: number
  readonly playbackStepMs?: number
  readonly stillMatchesBlank?: boolean
  readonly handSelectChangesRegion?: boolean
  readonly handSelectChangesWhole?: boolean
}

async function runDirectAnimation(options: DirectAnimationOptions = {}) {
  vi.useFakeTimers()
  const queriesSent: string[] = []
  let nowMs = 100_000
  let captureIdx = 0
  let playbackIdx = 0
  let uuidIdx = 0

  const source: TermProbeSource = {
    kind: "term",
    backendName: options.backendName ?? "cmux",
    ...(options.backendVersion && { backendVersion: options.backendVersion }),
    rows: 24,
    cols: 80,
    write: () => {},
    now: () => {
      nowMs += options.playbackStepMs ?? 200
      return nowMs
    },
    randomUUID: () => `${String(++uuidIdx).padStart(8, "0")}-0000-4000-8000-000000000000`,
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ reason: "timeout", raw: "", rawBase64: "", match: null }),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
      queriesSent.push(sequence)
      const upperI = /I=(\d+)/.exec(sequence)?.[1]
      if (upperI) {
        const raw = `\x1b_Gi=1,I=${upperI};OK\x1b\\\x1b[?62;22;52c`
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
      }
      const lowerI = /i=(\d+)/.exec(sequence)?.[1]
      if (lowerI) {
        const isSecondFrame = sequence.includes("a=f,")
        const isRootGap = sequence.includes("a=a,") && sequence.includes("r=1,")
        const isStart = sequence.includes("a=a,") && sequence.includes("s=3,")
        const isSelect2 = sequence.includes("a=a,") && sequence.includes("c=2")
        const shouldRefuse =
          (options.refusalAt === "second frame" && isSecondFrame) ||
          (options.refusalAt === "root frame gap" && isRootGap) ||
          (options.refusalAt === "start playback" && isStart) ||
          (options.refusalAt === "select frame 2" && isSelect2)
        if (shouldRefuse) {
          const raw = options.bareRefusal
            ? `\x1b_G;ENOTSUP:animation unsupported\x1b\\\x1b[?62;22;52c`
            : `\x1b_Gi=${lowerI};ENOTSUP:animation unsupported\x1b\\\x1b[?62;22;52c`
          return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
        }
        const raw = `\x1b_Gi=${lowerI};OK\x1b\\\x1b[?62;22;52c`
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: raw.match(pattern) }
      }
      const raw = "\x1b[?62;22;52c"
      return {
        reason: "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        match: null,
        sentinel: { atMs: 1, graceMs: 250 },
      }
    },
    queryMode: async () => null,
    captureKind: "pixels",
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "measured by complete raster calibration",
    },
    ...(options.outerKittyAnimationControl ? { outerKittyAnimationControl: options.outerKittyAnimationControl } : {}),
    capture: async (request: CaptureRequest): Promise<ObservationFrame> => {
      captureIdx += 1
      nowMs += 10
      let region = "frame1"
      let whole = "whole1"
      if (request.label.includes("Blank rectangle")) {
        region = "blank"
        whole = "whole-blank"
      } else if (request.label.includes("second frame's own colour")) {
        region = "frame2"
        whole = "whole-frame2"
      } else if (request.label.includes("row's own image colour")) {
        region = "frame1"
      } else if (request.label.includes("One-frame image")) {
        region = options.stillMatchesBlank ? "blank" : "frame1"
      } else if (request.label.includes("Redraw control, whole window before")) {
        whole = "whole-redraw-1"
      } else if (request.label.includes("Redraw control, whole window after")) {
        whole = "whole-redraw-2"
      } else if (request.label.includes("Terminal-driven playback")) {
        const idx = playbackIdx
        playbackIdx += 1
        if (options.playbackMoves && idx >= 1) region = "frame2"
        if (options.playbackWholeChangesAt === idx) whole = `whole-drift-${idx}`
      } else if (request.label.includes("frame 2 of the same stopped animation")) {
        if (options.handSelectChangesRegion) region = "frame2"
        if (options.handSelectChangesWhole) whole = "whole-hand-changed"
      }
      return {
        kind: "pixels",
        role: request.role,
        label: request.label,
        ref: sha256(`png-${captureIdx}`),
        capturedAt: nowMs,
        pixelsDigest: sha256(whole),
        ...(request.cells
          ? { regionDigest: sha256(region), regionRectangle: { x: 16, y: 32, width: 16, height: 32 } }
          : {}),
      }
    },
  }

  const [result] = await Promise.all([animationProbe.term!(source), vi.runAllTimersAsync()])
  const featureId = "extensions.kitty-graphics.animation"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const frames = result.observation?.frames ?? []
  const rawReplies = { [featureId]: result.response! }
  const screenshotRefs = [
    ...frames.map((frame) => frame.ref),
    ...(result.observation?.screenshotRef ? [result.observation.screenshotRef] : []),
  ]
  const parsed = result.observation
    ? parseObservation(
        { ...result.observation, ...own },
        "run",
        new Set([featureId]),
        rawReplies,
        assertions,
        screenshotRefs,
        [],
      )
    : undefined
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T13:05:00.000Z" },
    ...(result.observation && { observation: { ...result.observation, ...own } }),
    assertions,
    tests: result.tests,
    criterionBranch: result.criterionBranch,
  })
  if (assertions.length > 0) {
    validateCurrentAssertions(assertions, rawReplies, [row], "term", "run")
  }
  return { result, parsed, row, queriesSent }
}

describe("extensions.kitty-graphics.animation cmux rules (#34529 Piece 65 Commit 2)", () => {
  test("a=f and a=a commands omit q so no terminal silences an animation refusal", () => {
    const secondFrame = kittyFrameTransfer(42, { width: 2, height: 2, rgb: [0, 0, 255] })
    expect(secondFrame).toContain("a=f,i=42,")
    expect(secondFrame).not.toMatch(/[,;]q=[12]\b/)
    for (const seq of [
      kittyRootGap(42),
      kittyStartPlayback(42),
      kittyStopPlayback(42),
      kittySelectFrame(42, 1),
      kittySelectFrame(42, 2),
    ]) {
      expect(seq).toContain("a=a,i=42,")
      expect(seq).not.toMatch(/[,;]q=[12]\b/)
    }
  })

  test("grades Supported (finished Yes) through parseObservation + validateCurrentAssertions when playback moves and hand selection differs", async () => {
    const { parsed, row, queriesSent } = await runDirectAnimation({
      playbackMoves: true,
      handSelectChangesRegion: true,
    })
    expect(parsed).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
    expect(row.status).toBe("supported")
    const animQueries = queriesSent.filter((q) => q.includes("a=f,") || q.includes("a=a,"))
    expect(animQueries.length).toBeGreaterThanOrEqual(6)
    for (const seq of animQueries) expect(seq).not.toMatch(/q=[12]\b/)
  })

  test.each(["second frame", "root frame gap", "start playback", "select frame 2"] as const)(
    "grades Unsupported (finished No) through parseObservation when %s returns an app refusal and all pictures stay equal",
    async (refusalAt) => {
      const { parsed, row } = await runDirectAnimation({ refusalAt })
      expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
      expect(row.status).toBe("unsupported")
    },
  )

  test("captures a bare-key refusal (`ESC _ G ; ENOTSUP ST`) on a=f", async () => {
    const { parsed, row } = await runDirectAnimation({ refusalAt: "second frame", bareRefusal: true })
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(row.status).toBe("unsupported")
  })

  test("grades Unsupported (finished No) for cmux with a stored Kitty control run and cites its runId", async () => {
    const { parsed, row, result } = await runDirectAnimation({
      backendName: "cmux",
      outerKittyAnimationControl: KITTY_CONTROL,
    })
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    expect(row.status).toBe("unsupported")
    expect(result.criterionBranch).toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)
    expect(parsed?.note).toContain(KITTY_CONTROL.controlRunId)
  })

  test("cmux 0.65.2, whose source refuses the commands silently: No by the pictures, any other version open", async () => {
    const { parsed, row, result } = await runDirectAnimation({ backendVersion: "0.65.2" })
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    expect(row.status).toBe("unsupported")
    expect(result.criterionBranch).toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)
    expect(parsed?.note).toContain("graphics_exec.zig:153-156")
    expect((await runDirectAnimation({ backendVersion: "0.65.3" })).row.status).not.toBe("unsupported")
    expect((await runDirectAnimation({ backendName: "ghostty", backendVersion: "0.65.2" })).row.status).not.toBe(
      "unsupported",
    )
    for (const moved of [
      { playbackWholeChangesAt: 3 },
      { handSelectChangesRegion: true },
      { handSelectChangesWhole: true },
      { stillMatchesBlank: true },
      { playbackStepMs: 50 },
      { playbackMoves: true, handSelectChangesRegion: true },
    ]) {
      expect((await runDirectAnimation({ backendVersion: "0.65.2", ...moved })).row.status).not.toBe("unsupported")
    }
  })

  test("taking out any single condition turns No into Open (never No)", async () => {
    // (a) Still image fails (matches blank)
    expect(
      (await runDirectAnimation({ outerKittyAnimationControl: KITTY_CONTROL, stillMatchesBlank: true })).row.status,
    ).not.toBe("unsupported")

    // (b) Any whole-window change during playback (even with region unchanged!) -> Open, both on control run AND refusal
    expect(
      (await runDirectAnimation({ outerKittyAnimationControl: KITTY_CONTROL, playbackWholeChangesAt: 3 })).row.status,
    ).not.toBe("unsupported")
    expect((await runDirectAnimation({ refusalAt: "second frame", playbackWholeChangesAt: 2 })).row.status).not.toBe(
      "unsupported",
    )

    // (b) Playback span too short (< 2 full turns = 1000 ms) -> Open
    expect(
      (await runDirectAnimation({ outerKittyAnimationControl: KITTY_CONTROL, playbackStepMs: 50 })).row.status,
    ).not.toBe("unsupported")

    // (c) Choosing frame 2 by hand changes region OR whole window -> Open, even if a refusal arrived!
    expect(
      (await runDirectAnimation({ outerKittyAnimationControl: KITTY_CONTROL, handSelectChangesRegion: true })).row
        .status,
    ).not.toBe("unsupported")
    expect(
      (await runDirectAnimation({ outerKittyAnimationControl: KITTY_CONTROL, handSelectChangesWhole: true })).row
        .status,
    ).not.toBe("unsupported")
    expect(
      (await runDirectAnimation({ refusalAt: "second frame", handSelectChangesRegion: true })).row.status,
    ).not.toBe("unsupported")
    expect((await runDirectAnimation({ refusalAt: "second frame", handSelectChangesWhole: true })).row.status).not.toBe(
      "unsupported",
    )

    // (d) Neither refusal nor stored Kitty control run -> Open
    expect((await runDirectAnimation({})).row.status).not.toBe("unsupported")

    // (d) Direct kitty run never grades No from a stored Kitty control run
    expect(
      (await runDirectAnimation({ backendName: "kitty", outerKittyAnimationControl: KITTY_CONTROL })).row.status,
    ).not.toBe("unsupported")
  })

  test("decideKittyAnimation rejects missing whole-window digests directly", () => {
    const decision = decideKittyAnimation({
      playback: ["sha256:a", "sha256:a"],
      retry: ["sha256:a", "sha256:a"],
      playbackTotalElapsedMs: 1600,
      clientFrame: ["sha256:a", "sha256:a"],
      clientFrameWhole: ["sha256:w", "sha256:w"],
      still: ["sha256:a", "sha256:a"],
      blank: "sha256:blank",
      reference: "sha256:a",
      secondReference: "sha256:b",
      cursorOnly: ["sha256:a", "sha256:a"],
      redraw: ["sha256:w1", "sha256:w2"],
      playbackElapsedMs: 400,
      refusal: "second frame: ENOTSUP",
      isMux: false,
    })
    expect(decision.outcome).toBe("inconclusive")
  })

  test(
    "through runProbeBatch: cmux reads TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN (raw Kitty run.json) directly and names its runId",
    { timeout: 30_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "terminfo-cmux-kitty-anim-"))
      try {
        const controlRunPath = join(dir, "kitty-control-run.json")
        writeFileSync(
          controlRunPath,
          JSON.stringify({
            runId: "kitty-linux-anim-control-20261231",
            subject: { kind: "term", id: "kitty", version: "0.51.1", mux: null, outerTerminal: null },
            results: [{ featureId: "extensions.kitty-graphics.animation", status: "supported" }],
          }),
        )
        expect(readOuterKittyAnimationControlRecord(controlRunPath)).toEqual({
          terminalId: "kitty",
          controlRunId: "kitty-linux-anim-control-20261231",
          version: "0.51.1",
        })

        // Reject a control run that did not prove animation supported
        const badRunPath = join(dir, "kitty-unsup-run.json")
        writeFileSync(
          badRunPath,
          JSON.stringify({
            runId: "kitty-linux-noanim",
            subject: { kind: "term", id: "kitty", version: "0.51.1", mux: null, outerTerminal: null },
            results: [{ featureId: "extensions.kitty-graphics.animation", status: "unsupported" }],
          }),
        )
        expect(readOuterKittyAnimationControlRecord(badRunPath)).toBeUndefined()

        vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
        vi.stubEnv("TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN", controlRunPath)
        process.stdout.write = ((chunk: string | Uint8Array) => {
          const text = Buffer.from(chunk).toString("utf8")
          const kittyNum = /\x1b_G[^\\]*I=(\d+)/.exec(text)?.[1]
          const kittyId = /\x1b_G[^\\]*i=(\d+)/.exec(text)?.[1]
          if (kittyNum) {
            const reply = `\x1b_Gi=1,I=${kittyNum};OK\x1b\\` + (text.includes("\x1b[c") ? "\x1b[?62;22;52c" : "")
            queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
          } else if (kittyId && text.includes("a=p")) {
            const reply = `\x1b_Gi=${kittyId};OK\x1b\\` + (text.includes("\x1b[c") ? "\x1b[?62;22;52c" : "")
            queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
          } else if (text.includes("\x1b[c")) {
            queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?62;22;52c")))
          }
          return true
        }) as typeof process.stdout.write

        let clock = 200_000
        const measured = {
          status: "measured" as const,
          at: "2026-12-31T13:10:00.000Z",
          rows: 24,
          cols: 80,
          stdout: "24 80\n",
          stderr: "",
          source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
        }
        const batch = await runProbeBatch({
          ids: ["extensions.kitty-graphics.animation"],
          ownedTerminal: {
            geometrySource: measured.source,
            geometryAtGrant: measured,
            summary: "{}",
            readGeometry: async () => measured,
            dispose: async () => {},
          },
          subject: { kind: "term", id: "cmux", os: "macos", version: "0.65.2" },
          prepareCapture: async ({ source }) => {
            source.captureGeometry = {
              geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
              source: "measured by complete raster calibration",
            }
            source.now = () => {
              clock += 200
              return clock
            }
          },
          capture: async ({ role, label }) => {
            let tag = "frame1"
            let whole = "whole1"
            if (label.includes("Blank rectangle")) tag = "blank"
            else if (label.includes("second frame's own colour")) tag = "frame2"
            else if (label.includes("Redraw control, whole window after")) whole = "whole2"
            return {
              frame: {
                kind: "pixels" as const,
                role,
                label,
                capturedAt: clock,
                ref: sha256(`cmux-ref:${label}:${tag}:${whole}`),
                pixelsDigest: sha256(`cmux-whole:${whole}`),
                regionDigest: sha256(`cmux-region:${tag}`),
                regionRectangle: { x: 16, y: 32, width: 16, height: 32 },
              },
              bytes: Buffer.from("png"),
            }
          },
        })
        const row = batch.results.find((entry) => entry.featureId === "extensions.kitty-graphics.animation")
        expect(row?.status).toBe("unsupported")
        expect(row?.criterionBranch).toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)
        expect(row?.reason).toContain("kitty-linux-anim-control-20261231")
      } finally {
        vi.unstubAllEnvs()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
