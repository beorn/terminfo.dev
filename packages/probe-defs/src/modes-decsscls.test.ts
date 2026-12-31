/**
 * @failure modes.decsscls stayed open on Terminal.app because a fading scroll bar moved the jump control between
 *   looks 1 and 2; without the 6-look held-view rest rule it cannot grade, and loosening the rest rule or accepting
 *   an unsettled control would fabricate a Yes or No (#34529 Piece 65).
 * @level l1
 * @consumer modes.decsscls app arm, parseObservation, and recordExecutedProbe
 * @testonly none
 */
import { createHash } from "node:crypto"
import { afterEach, describe, expect, test, vi } from "vitest"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { recordExecutedProbe } from "./helpers.ts"
import { modesProbes } from "./modes.ts"
import type { CaptureRectangle, CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const decssclsProbe = modesProbes.find((probe) => probe.id === "modes.decsscls")!

const sha256 = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`

afterEach(() => {
  vi.useRealTimers()
})

interface MockOptions {
  /** Witness cell digests returned on successive jump-control looks (t0, t1, ...). */
  controlWitnesses: readonly string[]
  /** Band cell digests returned on successive jump-control looks; defaults to "marker-band". */
  controlBands?: readonly string[]
  /** Target witness cell digests [t0, t1]. */
  targetWitnesses: readonly [string, string]
  /** Target band cell digests [t0, t1]. */
  targetBands: readonly [string, string]
  /** Optional rectangle override per control witness look index (0-based). */
  controlRects?: Readonly<Record<number, CaptureRectangle>>
  /** Elapsed ms added when target t0 band is captured (defaults to 200 ms, inside the 3739 ms bound). */
  targetBandElapsedMs?: number
}

async function runDecsscls(options: MockOptions) {
  vi.useFakeTimers()
  const requests: CaptureRequest[] = []
  let nowMs = 0
  let captureIndex = 0
  let controlWitnessIdx = 0
  let controlBandIdx = 0
  let targetWitnessIdx = 0
  let targetBandIdx = 0

  const source: TermProbeSource = {
    kind: "term",
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ reason: "timeout", raw: "", rawBase64: "", match: null }),
    queryWithSentinelOutcome: async () => ({ reason: "timeout", raw: "", rawBase64: "", match: null }),
    queryMode: async () => "reset",
    now: () => nowMs,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "measured by complete raster calibration",
    },
    capture: async (request: CaptureRequest): Promise<ObservationFrame> => {
      requests.push(request)
      captureIndex += 1
      const isBand = request.cells !== undefined && request.cells.top === request.cells.bottom
      let region = "marker-band"
      let rect: CaptureRectangle = { x: 16, y: 16, width: 640, height: isBand ? 16 : 368 }

      if (request.label === "DECSSCLS marker reference") {
        region = "marker-band"
      } else if (request.role === "control") {
        if (isBand) {
          region = options.controlBands?.[controlBandIdx] ?? "marker-band"
          controlBandIdx += 1
        } else {
          region = options.controlWitnesses[controlWitnessIdx] ?? options.controlWitnesses.at(-1)!
          if (options.controlRects?.[controlWitnessIdx]) rect = options.controlRects[controlWitnessIdx]!
          controlWitnessIdx += 1
        }
      } else if (isBand) {
        if (targetBandIdx === 0) nowMs += options.targetBandElapsedMs ?? 200
        region = options.targetBands[targetBandIdx] ?? options.targetBands[1]
        targetBandIdx += 1
      } else {
        region = options.targetWitnesses[targetWitnessIdx] ?? options.targetWitnesses[1]
        targetWitnessIdx += 1
      }

      nowMs += 10
      return {
        kind: "pixels",
        role: request.role,
        label: request.label,
        ref: sha256(`png-${captureIndex}`),
        capturedAt: nowMs,
        pixelsDigest: sha256(`whole-${captureIndex}`),
        regionDigest: sha256(region),
        regionRectangle: rect,
      }
    },
  }

  const [result] = await Promise.all([decssclsProbe.term!(source), vi.runAllTimersAsync()])
  const featureId = "modes.decsscls"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const frames = result.observation?.frames ?? []
  const rawReplies = { [featureId]: result.response ?? JSON.stringify({ writes: [], queries: [] }) }
  const parsed = result.observation
    ? parseObservation(
        { ...result.observation, ...own },
        "run",
        new Set([featureId]),
        rawReplies,
        assertions,
        frames.map((frame) => frame.ref),
        [],
      )
    : undefined
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T13:00:00.000Z" },
    ...(result.observation && { observation: { ...result.observation, ...own } }),
    ...(result.notTested && { coverage: { featureId, ...result.notTested } }),
    assertions,
    tests: result.tests,
  })
  if (assertions.length > 0) {
    validateCurrentAssertions(assertions, rawReplies, [row], "term", "run")
  }
  return { result, parsed, row, requests }
}

describe("modes.decsscls jump-control 6-look rest rule (#34529 Piece 65)", () => {
  test("grades Unsupported (finished No) through parseObservation when the jump control settles on looks 5 and 6", async () => {
    const { result, parsed, row } = await runDecsscls({
      controlWitnesses: ["fade-1", "fade-2", "fade-3", "fade-4", "settled", "settled"],
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
    })
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    expect(row.status).toBe("unsupported")
    expect(result.assertions?.[0]?.kind).toBe("negative")
    expect(JSON.parse(result.response!).controlLooks).toBe(6)
  })

  test("grades Supported (finished Yes) through parseObservation when the jump control settles on looks 3 and 4", async () => {
    const { result, parsed, row } = await runDecsscls({
      controlWitnesses: ["fade-1", "fade-2", "settled", "settled"],
      targetWitnesses: ["target-scrolling", "target-final"],
      targetBands: ["absent-band", "marker-band"],
    })
    expect(parsed).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
    expect(row.status).toBe("supported")
    expect(result.assertions?.[0]?.kind).toBe("positive")
    expect(JSON.parse(result.response!).controlLooks).toBe(4)
  })

  test("stays open (probe-todo) when the jump control is still changing on look 6", async () => {
    const { result, row } = await runDecsscls({
      controlWitnesses: ["fade-1", "fade-2", "fade-3", "fade-4", "fade-5", "fade-6"],
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
    })
    expect(row.status).toBe("probe-todo")
    expect(result.criterionBranch).toBe("decsscls-control-unstable")
    expect(JSON.parse(result.response!).controlLooks).toBe(6)
  })

  test("stops at 2 looks when the jump control is already settled on looks 1 and 2", async () => {
    const { result, row } = await runDecsscls({
      controlWitnesses: ["settled", "settled"],
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
    })
    expect(row.status).toBe("unsupported")
    expect(JSON.parse(result.response!).controlLooks).toBe(2)
  })

  test("refuses a false Yes when the jump control's first band capture did not match the marker reference", async () => {
    const { row } = await runDecsscls({
      controlWitnesses: ["fade-1", "fade-2", "settled", "settled"],
      controlBands: ["obscured-band", "marker-band", "marker-band", "marker-band"],
      targetWitnesses: ["fade-1", "settled"],
      targetBands: ["obscured-band", "marker-band"],
    })
    expect(row.status).toBe("probe-todo")
  })

  test("stays open when the capture rectangle changes during jump-control looks", async () => {
    const { result, row } = await runDecsscls({
      controlWitnesses: ["fade-1", "fade-2", "settled", "settled"],
      controlRects: { 2: { x: 20, y: 16, width: 640, height: 368 } },
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
    })
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(row.status).toBe("probe-invalid")
  })

  test("keeps the target timing bound strict: late target band stays open", async () => {
    const { row } = await runDecsscls({
      controlWitnesses: ["fade-1", "settled", "settled"],
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
      targetBandElapsedMs: 3800,
    })
    expect(row.status).toBe("probe-todo")
  })

  test("stays open when the jump control witness settles but its band never matches the marker reference by look 6", async () => {
    const { result, row } = await runDecsscls({
      controlWitnesses: ["settled", "settled", "settled", "settled", "settled", "settled"],
      controlBands: ["wrong", "wrong", "wrong", "wrong", "wrong", "wrong"],
      targetWitnesses: ["target-0", "target-0"],
      targetBands: ["marker-band", "marker-band"],
    })
    expect(row.status).toBe("probe-todo")
    expect(result.criterionBranch).toBe("decsscls-control-unstable")
    expect(JSON.parse(result.response!).controlLooks).toBe(6)
  })
})
