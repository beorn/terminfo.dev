/**
 * @failure sgr.underline-color-indexed stays probe-todo on apps that take semicolon 38;5;N but ignore colon 38:5:N
 *   (like Terminal.app 2.15), or skips/breaks the colon control on apps that already accept 38:5:N.
 * @level l1
 * @consumer sgr.underline-color-indexed app arm, parseObservation, and recordExecutedProbe
 * @testonly none
 */
import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { recordExecutedProbe } from "./helpers.ts"
import { sgrProbes } from "./sgr.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const probe = sgrProbes.find((entry) => entry.id === "sgr.underline-color-indexed")!

function makeSource(options: {
  acceptsColonFg: boolean
  acceptsSemicolonFg: boolean
  acceptsColon58: boolean
}): { source: TermProbeSource; writes: string[] } {
  const writes: string[] = []
  let witnessText = " "
  let sampleRender = "blank"
  let frameSeq = 0
  let clock = 1_700_000_000_000
  const digest = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`

  const source: TermProbeSource = {
    rows: 24,
    cols: 80,
    now: () => (clock += 50),
    queryCursorPosition: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
      source: "fixture",
    },
    write: (bytes: string) => {
      writes.push(bytes)
      if (bytes.includes("\x1b[3;3H")) {
        const hasUnderline = bytes.includes("\x1b[4m")
        const colon58 = /\x1b\[58:5:(\d+)m/.exec(bytes)?.[1]
        const colon38 = /\x1b\[38:5:(\d+)m/.exec(bytes)?.[1]
        const semi38 = /\x1b\[38;5;(\d+)m/.exec(bytes)?.[1]
        if (!hasUnderline) sampleRender = "blank"
        else if (colon58 && options.acceptsColon58) sampleRender = `ul-color-${colon58}`
        else if (colon38 && options.acceptsColonFg) sampleRender = `ul-color-${colon38}`
        else if (semi38 && options.acceptsSemicolonFg) sampleRender = `ul-color-${semi38}`
        else sampleRender = "ul-default"
        witnessText = " "
      } else {
        const w = /\x1b\[1;1H(.+)$/.exec(bytes)?.[1]
        if (w !== undefined) witnessText = w
      }
    },
    capture: async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
      const isWitness = cells?.top === 1 && cells.left === 1
      const payload = isWitness ? `witness:${witnessText}` : `sample:${sampleRender}`
      const { top, left, bottom, right } = cells!
      return {
        role,
        label,
        capturedAt: ++frameSeq,
        ref: digest(`${frameSeq}:${payload}`),
        regionDigest: digest(payload),
        pixelsDigest: digest(payload),
        regionRectangle: {
          x: (left - 1) * 8,
          y: (top - 1) * 16,
          width: (right - left + 1) * 8,
          height: (bottom - top + 1) * 16,
        },
      }
    },
  }
  return { source, writes }
}

function grade(result: Awaited<ReturnType<NonNullable<typeof probe.term>>>) {
  const featureId = "sgr.underline-color-indexed"
  const own = { featureId, rawReplyRef: featureId }
  const assertions = (result.assertions ?? []).map((entry) => ({ ...entry, ...own }))
  const frameRefs = (result.observation?.frames ?? []).map((f) => f.ref)
  const parsed = parseObservation(
    { ...result.observation!, ...own },
    "run",
    new Set([featureId]),
    { [featureId]: result.response! },
    assertions,
    frameRefs,
    [],
  )
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-31T09:12:00.000Z" },
    observation: { ...result.observation!, ...own },
    assertions,
    tests: result.tests,
  })
  return { parsed, row }
}

describe("sgr.underline-color-indexed foreground control fallback (#34529 Piece 46 Step 3)", () => {
  test("grades Unsupported on Terminal.app-like app (ignores colon 38:5:N and 58:5:N, accepts semicolon 38;5;N)", async () => {
    const { source, writes } = makeSource({
      acceptsColonFg: false,
      acceptsSemicolonFg: true,
      acceptsColon58: false,
    })
    const result = await probe.term!(source)
    const { parsed, row } = grade(result)
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    expect(row.status).toBe("unsupported")
    expect(writes.some((w) => w.includes("\x1b[38;5;2m"))).toBe(true)
    expect(writes.some((w) => w.includes("\x1b[38;5;6m"))).toBe(true)
    expect(row.reason).toContain("38;5;2")
  })

  test("grades Supported when 58:5:N matches the semicolon foreground control", async () => {
    const { source } = makeSource({
      acceptsColonFg: false,
      acceptsSemicolonFg: true,
      acceptsColon58: true,
    })
    const result = await probe.term!(source)
    const { parsed, row } = grade(result)
    expect(parsed).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
    expect(row.status).toBe("supported")
  })

  test("stays probe-todo (never Unsupported) when both colon and semicolon foreground controls are ignored", async () => {
    const { source } = makeSource({
      acceptsColonFg: false,
      acceptsSemicolonFg: false,
      acceptsColon58: false,
    })
    const result = await probe.term!(source)
    const { row } = grade(result)
    expect(row.status).toBe("probe-todo")
  })

  test("does not run semicolon fallback phases when colon 38:5:N already works", async () => {
    const { source, writes } = makeSource({
      acceptsColonFg: true,
      acceptsSemicolonFg: true,
      acceptsColon58: true,
    })
    const result = await probe.term!(source)
    const { row } = grade(result)
    expect(row.status).toBe("supported")
    expect(writes.some((w) => w.includes("\x1b[38;5;"))).toBe(false)
  })
})
