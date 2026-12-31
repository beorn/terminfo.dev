/**
 * @failure editing.decsace stays probe-invalid on Terminal.app 2.15 when DECCARA (`CSI 1;2;2;3;7$r`) is misparsed as
 *   DECSTBM (`CSI 1;2r`), leaving an active scroll region / homed cursor during capture that perturbs the crop vs seed.
 * @level l1
 * @consumer editing.decsace app arm
 * @testonly none
 */
import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import { editingProbes } from "./editing.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const decsace = editingProbes.find((probe) => probe.id === "editing.decsace")!

function makeSource(mode: "terminal-app-decstbm-misparsed" | "real-deccara-decsace" | "deccara-ignores-decsace"): {
  source: TermProbeSource
  writes: string[]
} {
  const writes: string[] = []
  let scrollRegion = "full"
  let cursor = "1,1"
  let decsaceMode: 0 | 2 = 0
  let attrState = "plain"
  let frameSeq = 0
  const digest = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`

  const source: TermProbeSource = {
    rows: 24,
    cols: 80,
    now: () => 1_700_000_000_000 + frameSeq * 50,
    queryCursorPosition: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    captureGeometry: {
      geometry: { cellWidth: 7, cellHeight: 15, textWidth: 560, textHeight: 360 },
      source: "fixture",
    },
    write: (bytes: string) => {
      writes.push(bytes)
      for (const [, params = "", inter = "", final] of bytes.matchAll(/\x1b\[([?\d;]*)([*$]?)([A-Za-z])/g)) {
        if (final === "J") {
          attrState = "plain"
        } else if (final === "H") {
          cursor = params || "1,1"
        } else if (final === "m" && params === "7") {
          attrState = "sgr7-inverse"
        } else if (final === "x" && inter === "*") {
          decsaceMode = params === "2" ? 2 : 0
        } else if (final === "r" && inter === "$") {
          if (mode === "terminal-app-decstbm-misparsed") {
            // Terminal.app ignores '$' and treats CSI 1;2;2;3;7$r as DECSTBM CSI 1;2r (scroll region 1..2 + home).
            scrollRegion = "1..2"
            cursor = "1,1"
          } else if (mode === "real-deccara-decsace") {
            attrState = decsaceMode === 2 ? "deccara-rect" : "deccara-stream"
          } else {
            attrState = "deccara-stream"
          }
        } else if (final === "r" && inter === "") {
          scrollRegion = params || "full"
          cursor = "1,1"
        }
      }
    },
    capture: async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
      // Model Terminal.app's 2-pixel crop perturbation when scrollRegion=1..2 or cursor is inside rows 1..2.
      const layoutTag = scrollRegion === "full" && cursor === "3;1" ? "clean" : `dirty:${scrollRegion}:${cursor}`
      const payload = `cells:${attrState}:${layoutTag}`
      const { top, left, bottom, right } = cells!
      return {
        role,
        label,
        capturedAt: ++frameSeq,
        ref: digest(`${frameSeq}:${payload}`),
        regionDigest: digest(payload),
        pixelsDigest: digest(payload),
        regionRectangle: {
          x: (left - 1) * 7,
          y: (top - 1) * 15,
          width: (right - left + 1) * 7,
          height: (bottom - top + 1) * 15,
        },
      }
    },
  }
  return { source, writes }
}

describe("editing.decsace scroll-region reset and consistent cursor park (#34529 Piece 46 Step 3.5)", () => {
  test("reaches Untestable (no setup) on Terminal.app-like app that misparses DECCARA $r as DECSTBM", async () => {
    const { source } = makeSource("terminal-app-decstbm-misparsed")
    const result = await decsace.term!(source)
    expect(result.tests).toEqual([expect.objectContaining({ id: "declared-untestable", status: "untestable" })])
    expect(result.notTested?.noObservable).toContain("DECCARA produces no attribute change")
  })

  test("keeps Supported when a terminal implements both DECCARA and DECSACE", async () => {
    const { source } = makeSource("real-deccara-decsace")
    const result = await decsace.term!(source)
    expect(result.observation?.outcome).toBe("supported")
  })

  test("keeps inconclusive (never Untestable) when DECCARA really changes cells identically under both extents", async () => {
    const { source } = makeSource("deccara-ignores-decsace")
    const result = await decsace.term!(source)
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(result.observation?.note).toContain("Both DECSACE extent modes left the same frame")
  })
})
