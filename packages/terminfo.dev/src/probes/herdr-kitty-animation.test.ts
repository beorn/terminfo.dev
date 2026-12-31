/**
 * @failure Through the real app batch caller (`runProbeBatch`) and `decideKittyAnimation`, Herdr's
 *   `extensions.kitty-graphics.animation` either stays Open when all four conditions hold (still frame 1 shows,
 *   playback + retry stay on frame 1, manual frame-2 selection stays on frame 1, and outer Kitty plays animation
 *   directly in a stored control run), OR grades Unsupported when any of the four conditions fails (#34529 Piece 43 Step 3).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) and `decideKittyAnimation`.
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { OuterKittyAnimationControl } from "@terminfo/probe-defs"
import {
  decideKittyAnimation,
  KITTY_FIRST_FRAME_ONLY,
  KITTY_FIRST_FRAME_ONLY_BRANCH,
} from "../../../probe-defs/src/kitty-capture.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { readOuterKittyAnimationControlRecord, runProbeBatch } from "./unified.ts"

const launcherScript = fileURLToPath(new URL("../../../../scripts/linux-container-run.sh", import.meta.url))

const originalWrite = process.stdout.write
const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
const KITTY_CONTROL: OuterKittyAnimationControl = {
  terminalId: "kitty",
  version: "0.51.1",
  controlRunId: "kitty-animation-control-run-20261231",
}

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T08:00:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function digestOf(tag: string) {
  return `sha256:${createHash("sha256").update(tag).digest("hex")}`
}

function baseEvidence() {
  return {
    playback: ["sha256:frame1", "sha256:frame1"] as const,
    retry: ["sha256:frame1", "sha256:frame1"] as const,
    playbackWhole: [
      "sha256:whole1",
      "sha256:whole1",
      "sha256:whole1",
      "sha256:whole1",
      "sha256:whole1",
    ] as const,
    playbackTotalElapsedMs: 1600,
    clientFrame: ["sha256:frame1", "sha256:frame1"] as const,
    clientFrameWhole: ["sha256:whole1", "sha256:whole1"] as const,
    still: ["sha256:frame1", "sha256:frame1"] as const,
    blank: "sha256:blank",
    reference: "sha256:frame1",
    secondReference: "sha256:frame2",
    cursorOnly: ["sha256:frame1", "sha256:frame1"] as const,
    redraw: ["sha256:whole1", "sha256:whole2"] as const,
    playbackElapsedMs: 400,
    refusal: "",
    isMux: true,
    outerPlaysAnimation: KITTY_CONTROL,
  }
}

async function runHerdrAnimationBatch(options: {
  readonly subjectKind?: "mux" | "term"
  readonly outerKittyAnimationControl?: OuterKittyAnimationControl
  readonly outerKittyAnimationControlRecordPath?: string
  readonly outerVersion?: string
  readonly handSelectShowsFrame2?: boolean
  readonly stillMatchesBlank?: boolean
  readonly playbackMoves?: boolean
}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const subjectKind = options.subjectKind ?? "mux"

  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    const kittyNum = /\x1b_G[^\\]*I=(\d+)/.exec(text)?.[1]
    const kittyId = /\x1b_G[^\\]*i=(\d+)/.exec(text)?.[1]
    if (kittyNum) {
      const reply = text.includes("\x1b[c")
        ? `\x1b_Gi=1,I=${kittyNum};OK\x1b\\\x1b[?62;22c`
        : `\x1b_Gi=1,I=${kittyNum};OK\x1b\\`
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(reply))
      })
    } else if (kittyId) {
      // Reply OK to every Kitty graphics command + DA1 sentinel, just like Herdr 0.9.5 / libghostty-vt.
      const reply = text.includes("\x1b[c") ? `\x1b_Gi=${kittyId};OK\x1b\\\x1b[?62;22c` : `\x1b_Gi=${kittyId};OK\x1b\\`
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(reply))
      })
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from("\x1b[?62;22c"))
      })
    }
    return true
  }) as typeof process.stdout.write

  let sampleIdx = 0
  let clock = 100_000
  return runProbeBatch({
    ids: ["extensions.kitty-graphics.animation"],
    ownedTerminal: ownedGeometry(),
    subject: {
      kind: subjectKind,
      id: subjectKind === "mux" ? "herdr" : "kitty",
      os: "linux",
      version: subjectKind === "mux" ? "0.9.5" : "0.51.1",
      ...(subjectKind === "mux" ? { outerTerminal: "kitty" } : {}),
    },
    ...(options.outerKittyAnimationControl ? { outerKittyAnimationControl: options.outerKittyAnimationControl } : {}),
    ...(options.outerKittyAnimationControlRecordPath
      ? { outerKittyAnimationControlRecordPath: options.outerKittyAnimationControlRecordPath }
      : {}),
    outerVersion: options.outerVersion ?? KITTY_CONTROL.version,
    prepareCapture: async ({ source }) => {
      source.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      source.now = () => {
        clock += 200
        return clock
      }
      if (subjectKind === "mux") source.insideMultiplexer = true
    },
    capture: async ({ role, label }) => {
      let tag = "frame1"
      let wholeTag = "whole1"
      if (label.includes("Blank rectangle")) {
        tag = "blank"
      } else if (label.includes("second frame's own colour")) {
        tag = "frame2"
      } else if (label.includes("row's own image colour")) {
        tag = "frame1"
      } else if (label.includes("One-frame image")) {
        tag = options.stillMatchesBlank ? "blank" : "frame1"
      } else if (label.includes("Redraw control, whole window after")) {
        wholeTag = "whole2"
      } else if (label.includes("Terminal-driven playback")) {
        sampleIdx += 1
        tag = options.playbackMoves && sampleIdx >= 2 ? "frame2" : "frame1"
      } else if (label.includes("frame 2 of the same stopped animation")) {
        tag = options.handSelectShowsFrame2 ? "frame2" : "frame1"
      }
      return {
        frame: {
          kind: "pixels" as const,
          role,
          label,
          capturedAt: clock,
          ref: digestOf(`ref:${label}:${tag}:${wholeTag}`),
          pixelsDigest: digestOf(`whole:${wholeTag}`),
          regionDigest: digestOf(`region:${tag}`),
          regionRectangle: { x: 16, y: 32, width: 16, height: 32 },
        },
        bytes: Buffer.from("png"),
      }
    },
  })
}

describe("Piece 43 Step 3: Kitty animation in Herdr (four-condition first-frame-only negative)", () => {
  test("decideKittyAnimation unit safeguards: all 4 conditions -> Unsupported; removing any single condition -> Open", () => {
    const ok = decideKittyAnimation(baseEvidence())
    expect(ok.outcome).toBe("unsupported")
    expect(ok.decidedBy).toBe(KITTY_FIRST_FRAME_ONLY)
    expect(ok.note).toContain(KITTY_CONTROL.controlRunId)

    // Safeguard 1: missing outerPlaysAnimation or empty controlRunId -> stays inconclusive
    expect(decideKittyAnimation({ ...baseEvidence(), outerPlaysAnimation: undefined }).outcome).toBe("inconclusive")
    expect(
      decideKittyAnimation({ ...baseEvidence(), outerPlaysAnimation: { terminalId: "kitty", controlRunId: "" } })
        .outcome,
    ).toBe("inconclusive")

    // Safeguard 2: manual frame-2 selection changed the rectangle -> stays inconclusive
    expect(decideKittyAnimation({ ...baseEvidence(), clientFrame: ["sha256:frame1", "sha256:frame2"] }).outcome).toBe(
      "inconclusive",
    )

    // Safeguard 3: retry shifted away from frame 1 (even if equal to itself) -> stays inconclusive
    expect(decideKittyAnimation({ ...baseEvidence(), retry: ["sha256:other", "sha256:other"] }).outcome).toBe(
      "inconclusive",
    )

    // Safeguard 4: still control failed -> stays inconclusive
    expect(decideKittyAnimation({ ...baseEvidence(), still: ["sha256:blank", "sha256:blank"] }).outcome).toBe(
      "inconclusive",
    )

    // Safeguard 5: second frame reference collapsed onto frame 1 -> stays inconclusive
    expect(decideKittyAnimation({ ...baseEvidence(), secondReference: "sha256:frame1" }).outcome).toBe("inconclusive")
  })

  test(
    "through runProbeBatch: Herdr with all 4 conditions grades Unsupported (kitty-first-frame-only), and without outer control run or with hand-selected frame 2 stays Open",
    { timeout: 30_000 },
    async () => {
      const no = await runHerdrAnimationBatch({ outerKittyAnimationControl: KITTY_CONTROL })
      const resNo = no.results.find((entry) => entry.featureId === "extensions.kitty-graphics.animation")
      expect(resNo?.status).toBe("unsupported")
      expect(resNo?.criterionBranch).toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)
      expect(resNo?.assertionType).toBe("screenshot")
      expect(resNo?.reason).toContain(KITTY_CONTROL.controlRunId)

      // Without outer control run -> stays Open (probe-invalid, neither supported nor unsupported)
      const noOuter = await runHerdrAnimationBatch({})
      const resNoOuter = noOuter.results.find((entry) => entry.featureId === "extensions.kitty-graphics.animation")
      expect(resNoOuter?.status).toBe("probe-invalid")
      expect(resNoOuter?.criterionBranch).not.toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)

      // Hand selection changes to frame 2 -> stays Open (probe-invalid)
      const handChanged = await runHerdrAnimationBatch({
        outerKittyAnimationControl: KITTY_CONTROL,
        handSelectShowsFrame2: true,
      })
      const resHandChanged = handChanged.results.find(
        (entry) => entry.featureId === "extensions.kitty-graphics.animation",
      )
      expect(resHandChanged?.status).toBe("probe-invalid")
      expect(resHandChanged?.criterionBranch).not.toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)

      // Direct (non-mux) terminal never uses outerPlaysAnimation even if supplied
      const directTerm = await runHerdrAnimationBatch({
        subjectKind: "term",
        outerKittyAnimationControl: KITTY_CONTROL,
      })
      const resDirect = directTerm.results.find((entry) => entry.featureId === "extensions.kitty-graphics.animation")
      expect(resDirect?.status).toBe("probe-invalid")
      expect(resDirect?.criterionBranch).not.toBe(KITTY_FIRST_FRAME_ONLY_BRANCH)

      // Moving playback + hand selection still grades Supported
      const yes = await runHerdrAnimationBatch({
        outerKittyAnimationControl: KITTY_CONTROL,
        playbackMoves: true,
        handSelectShowsFrame2: true,
      })
      expect(yes.results.find((entry) => entry.featureId === "extensions.kitty-graphics.animation")?.status).toBe(
        "supported",
      )

      // Single stored control-run path via scripts/linux-container-run.sh (zero fallback)
      const dir = mkdtempSync(join(tmpdir(), "terminfo-step3-control-"))
      const extract = (name: string, payload: unknown) => {
        const src = join(dir, `${name}.run.json`)
        const out = join(dir, `${name}.control.json`)
        writeFileSync(src, JSON.stringify(payload))
        const res = spawnSync(
          "bash",
          ["-c", 'source "$1"; extract_outer_kitty_animation_control_record "$2" "$3"', "_", launcherScript, src, out],
          { encoding: "utf8" },
        )
        expect(res.status, res.stderr).toBe(0)
        return out
      }
      try {
        const validOut = extract("valid", {
          runId: "kitty-direct-anim-9999",
          subject: { kind: "term", id: "kitty", version: "0.51.1", outerTerminal: null, mux: null },
          results: [{ featureId: "extensions.kitty-graphics.animation", status: "supported" }],
        })
        expect(readOuterKittyAnimationControlRecord(validOut)).toEqual({
          terminalId: "kitty",
          controlRunId: "kitty-direct-anim-9999",
          version: "0.51.1",
        })
        const fromFile = await runHerdrAnimationBatch({
          outerKittyAnimationControlRecordPath: validOut,
          outerVersion: "0.51.1",
        })
        const fromFileRes = fromFile.results.find((e) => e.featureId === "extensions.kitty-graphics.animation")
        expect(fromFileRes?.status).toBe("unsupported")
        expect(fromFileRes?.reason).toContain("kitty-direct-anim-9999")

        // Mismatched outer Kitty version -> stays Open (never Unsupported)
        const wrongVer = await runHerdrAnimationBatch({
          outerKittyAnimationControlRecordPath: validOut,
          outerVersion: "0.49.1",
        })
        expect(wrongVer.results.find((e) => e.featureId === "extensions.kitty-graphics.animation")?.status).toBe(
          "probe-invalid",
        )

        // Control run where animation wasn't supported -> missing -> stays Open
        const unsupportedOut = extract("unsup", {
          runId: "kitty-direct-noanim",
          subject: { kind: "term", id: "kitty", version: "0.51.1", outerTerminal: null, mux: null },
          results: [{ featureId: "extensions.kitty-graphics.animation", status: "unsupported" }],
        })
        expect(readOuterKittyAnimationControlRecord(unsupportedOut)).toBeUndefined()

        // Control run missing subject.version -> missing -> stays Open
        const noVerOut = extract("nover", {
          runId: "kitty-direct-nover",
          subject: { kind: "term", id: "kitty", outerTerminal: null, mux: null },
          results: [{ featureId: "extensions.kitty-graphics.animation", status: "supported" }],
        })
        expect(readOuterKittyAnimationControlRecord(noVerOut)).toBeUndefined()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
