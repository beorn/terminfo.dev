/**
 * @failure When `refuseIfTextWasCovered` stops a row with `SentinelFrameMoved`, the refused picture and the
 *   pre-paint picture before it are lost from the run record or misfiled as control/target frames, or the refusal
 *   message omits the bounding box of the changed pixels (#34529 Piece 39).
 * @level l1
 * @consumer The real capture finalizer (`finishCapture`), sentinel reader (`readThroughSentinel`), app batch
 *   collector (`runProbeBatch`), and stored-run parser (`parseProbeResults`).
 * @testonly none
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { CaptureCells } from "@terminfo/probe-defs"
import { parseProbeResults } from "@terminfo/run-parser"
import { finishCapture, locateChangedColour } from "../capture-core.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import { decodePngBytes } from "../png-decode.ts"
import { readThroughSentinel } from "../sentinel-read.ts"
import { runProbeBatch } from "./unified.ts"

const FIXTURE_DIR = join(import.meta.dirname, "../fixtures/console-late-picture")
const BEFORE_PNG = readFileSync(join(FIXTURE_DIR, "before-too-early.png"))
const REFUSED_PNG = readFileSync(join(FIXTURE_DIR, "sentinel-on-text.png"))
const WIPED_PNG = readFileSync(join(FIXTURE_DIR, "text-wiped.png"))
const BEFORE_DECODED = decodePngBytes(BEFORE_PNG)
const REFUSED_DECODED = decodePngBytes(REFUSED_PNG)
const WIPED_DECODED = decodePngBytes(WIPED_PNG)

const SENTINEL_RGB: readonly [number, number, number] = [136, 23, 152]
const PIXEL_GEOMETRY = { cellWidth: 8, cellHeight: 16, textWidth: 960, textHeight: 480 }
const WITNESS_CELL: CaptureCells = { top: 3, left: 1, bottom: 3, right: 1 }

const originalWrite = process.stdout.write
const tempDirs: string[] = []

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function ownedGeometry(rows = 30, cols = 120) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T14:55:00.000Z",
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

describe("Piece 39: keep the refused picture and pre-paint as diagnostic frames with changed-pixel box", () => {
  test("through finishCapture -> readThroughSentinel -> runProbeBatch: stores before and refused pictures as diagnostic frames (never control/target), lists both in screenshotRefs, names the changed box, and parses cleanly", async () => {
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
    process.stdout.write = (() => true) as typeof process.stdout.write

    const directory = mkdtempSync(join(tmpdir(), "terminfo-piece39-"))
    tempDirs.push(directory)
    const retainedFiles: Array<{ path: string; sha256: string }> = []
    const onRetained = (artifact: { path: string; sha256: string }) => {
      retainedFiles.push(artifact)
    }

    const expectedDiff = locateChangedColour(BEFORE_DECODED, REFUSED_DECODED, SENTINEL_RGB)
    expect(expectedDiff.ignoredPixels).toBe(134)
    expect(expectedDiff.ignoredBounds).toBeDefined()
    const box = expectedDiff.ignoredBounds!

    let beforeRef = ""
    let refusedRef = ""

    const batch = await runProbeBatch({
      ids: ["erase.el-with-attrs"],
      ownedTerminal: ownedGeometry(),
      prepareCapture: async ({ source }) => {
        source.captureGeometry = { geometry: PIXEL_GEOMETRY, source: "measured by complete raster calibration" }
      },
      capture: async (checkpoint) => {
        const prePaint = async () => {
          const raw = await finishCapture({
            directory,
            onRetained,
            checkpoint: { featureId: checkpoint.featureId, role: "control", label: `${checkpoint.label}: pre-paint` },
            source: {
              bytes: BEFORE_PNG,
              format: "png",
              width: BEFORE_DECODED.width,
              height: BEFORE_DECODED.height,
              capturedAt: 1_700_000_001_000,
            },
            png: BEFORE_PNG,
            decoded: BEFORE_DECODED,
            origin: { origin: { x: 0, y: 0 }, basis: "raw pre-paint" },
            trace: {},
          })
          beforeRef = raw.frame.ref
          return {
            ...BEFORE_DECODED,
            retained: {
              ref: raw.frame.ref,
              ...(raw.frame.sourceRef !== undefined && { sourceRef: raw.frame.sourceRef }),
              capturedAt: raw.frame.capturedAt,
            },
          }
        }

        return readThroughSentinel({
          source: { rows: 30, cols: 120, write: () => {} },
          prePaint,
          capture: async (resolve) => {
            try {
              return await finishCapture({
                directory,
                onRetained,
                checkpoint: { ...checkpoint, cells: WITNESS_CELL, pixelGeometry: PIXEL_GEOMETRY },
                source: {
                  bytes: REFUSED_PNG,
                  format: "png",
                  width: REFUSED_DECODED.width,
                  height: REFUSED_DECODED.height,
                  capturedAt: 1_700_000_002_000,
                },
                png: REFUSED_PNG,
                decoded: REFUSED_DECODED,
                origin: resolve,
                trace: {},
              })
            } catch (error) {
              if (error instanceof Error && "diagnosticFrames" in error) {
                const frames = (error as { diagnosticFrames?: readonly { ref: string }[] }).diagnosticFrames
                refusedRef = frames?.[1]?.ref ?? ""
              }
              throw error
            }
          },
          label: checkpoint.label,
          sentinel: { form: "basic", rgb: SENTINEL_RGB },
          regions: [WITNESS_CELL],
          reading: { x: 0, y: 0 },
          cell: { width: 8, height: 16 },
          deadline: Date.now() + 5_000,
        })
      },
    })

    expect(beforeRef).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(refusedRef).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(refusedRef).not.toBe(beforeRef)

    // Both PNG files exist on disk and are listed in batch.screenshotRefs for run packaging.
    expect(existsSync(join(directory, `${beforeRef.replace(/^sha256:/, "")}.png`))).toBe(true)
    expect(existsSync(join(directory, `${refusedRef.replace(/^sha256:/, "")}.png`))).toBe(true)
    expect(batch.screenshotRefs).toContain(beforeRef)
    expect(batch.screenshotRefs).toContain(refusedRef)

    // Message names the changed pixel count AND the exact bounding box.
    const expectedBoxText = `134 other changed px in a ${box.width}x${box.height} box at ${box.x},${box.y}`
    const diag = batch.ungradedDiagnostics["erase.el-with-attrs"]
    expect(diag).toMatchObject({
      kind: "collector-error",
      name: "SentinelFrameMoved",
      message: expect.stringContaining(expectedBoxText),
      evidence: {
        changedOutside: 134,
        changedBox: box,
      },
    })
    if (diag?.kind !== "collector-error") throw new Error("expected collector-error")
    expect(diag.evidence?.diagnosticFrames).toEqual([
      expect.objectContaining({
        role: "diagnostic",
        ref: beforeRef,
        label: expect.stringContaining("refused pre-paint"),
      }),
      expect.objectContaining({
        role: "diagnostic",
        ref: refusedRef,
        label: expect.stringContaining("refused picture"),
      }),
    ])

    // Stored in that row's rawReplies under diagnosticFrames (never in captures, never as control or target).
    const rawTrace = JSON.parse(batch.rawReplies["erase.el-with-attrs"]!) as {
      captures?: Array<{ frame: { role: string; ref: string } }>
      diagnosticFrames?: Array<{ role: string; ref: string; label: string }>
    }
    expect(rawTrace.captures ?? []).toEqual([])
    expect(rawTrace.diagnosticFrames).toHaveLength(2)
    expect(rawTrace.diagnosticFrames?.every((frame) => frame.role === "diagnostic")).toBe(true)
    expect(rawTrace.diagnosticFrames?.map((frame) => frame.ref)).toEqual([beforeRef, refusedRef])

    // Never stored in observations or as control/target frames on the ProbeResult.
    expect(batch.observations.filter((entry) => entry.featureId === "erase.el-with-attrs")).toEqual([])
    const rowResult = batch.results.find((entry) => entry.featureId === "erase.el-with-attrs")
    expect(rowResult).toMatchObject({
      featureId: "erase.el-with-attrs",
      status: "probe-invalid",
      rawReplyRef: "erase.el-with-attrs",
      reason: expect.stringContaining(expectedBoxText),
    })
    expect(rowResult?.frames).toBeUndefined()

    // Schema v4 run-parser accepts the stored result, rawReplies, and screenshotRefs cleanly.
    const parsed = parseProbeResults(
      [rowResult],
      "piece39-fixture.json",
      new Set(["erase.el-with-attrs"]),
      batch.rawReplies,
      batch.assertions,
      batch.screenshotRefs,
      batch.textSnapshotRefs,
    )
    expect(parsed[0]?.status).toBe("probe-invalid")
    expect(parsed[0]?.reason).toContain(expectedBoxText)
  })

  test("refuseIfTextWasCovered on retry cleared frame also keeps both before and cleared pictures as diagnostic frames with box", async () => {
    const beforeRef = `sha256:${"1".repeat(64)}`
    const clearedRef = `sha256:${"2".repeat(64)}`
    let preCalls = 0

    const readPromise = readThroughSentinel({
      source: { rows: 30, cols: 120, write: () => {} },
      prePaint: async () => {
        preCalls += 1
        return preCalls === 1
          ? { ...BEFORE_DECODED, retained: { ref: beforeRef, capturedAt: 1000 } }
          : { ...WIPED_DECODED, retained: { ref: clearedRef, capturedAt: 2000 } }
      },
      capture: async (resolve) =>
        resolve({
          frame: BEFORE_DECODED,
          pixelGeometry: PIXEL_GEOMETRY,
        }),
      label: "erase.el-with-attrs: post-sequence target",
      sentinel: { form: "basic", rgb: SENTINEL_RGB },
      regions: [WITNESS_CELL],
      reading: { x: 0, y: 0 },
      cell: { width: 8, height: 16 },
      deadline: Date.now() + 5_000,
    })

    const expectedDiff = locateChangedColour(BEFORE_DECODED, WIPED_DECODED, SENTINEL_RGB)
    const box = expectedDiff.ignoredBounds!
    await expect(readPromise).rejects.toMatchObject({
      name: "SentinelFrameMoved",
      message: expect.stringContaining(
        `${expectedDiff.ignoredPixels} other changed px in a ${box.width}x${box.height} box at ${box.x},${box.y}`,
      ),
      changedOutside: expectedDiff.ignoredPixels,
      changedBox: box,
      diagnosticFrames: [
        {
          role: "diagnostic",
          ref: beforeRef,
          capturedAt: 1000,
          label: "erase.el-with-attrs: post-sequence target: refused pre-paint",
        },
        {
          role: "diagnostic",
          ref: clearedRef,
          capturedAt: 2000,
          label: "erase.el-with-attrs: post-sequence target: refused picture",
        },
      ],
    })
  })
})
