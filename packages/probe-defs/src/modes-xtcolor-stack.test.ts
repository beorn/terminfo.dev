/**
 * @failure modes.xtpushcolors and modes.xtpopcolors stay probe-todo on light-theme xterm.js (Cursor 3.35.4) because
 *   foreground 38;5;1 Y hits minimumContrastRatio / ColorContrastCache and paints identical #008600 across OSC 4
 *   palette updates; painting solid background 48;5;1 bypasses foreground contrast correction.
 * @level l1
 * @consumer modes.xtpushcolors and modes.xtpopcolors app arms, parseObservation, and recordExecutedProbe
 * @testonly none
 */
import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { recordExecutedProbe } from "./helpers.ts"
import { modesProbes } from "./modes.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const xtPush = modesProbes.find((probe) => probe.id === "modes.xtpushcolors")!
const xtPop = modesProbes.find((probe) => probe.id === "modes.xtpopcolors")!

function cursorLightThemeSource(options: {
  supportsColorStack: boolean
  supportsOsc4?: boolean
}): TermProbeSource {
  let palette1 = "#cc0000"
  const stack: string[] = []
  let cachedFgContrastColor: string | null = null
  let cell12Mode: "blank" | "fg" | "bg" = "blank"
  let cell12FgColor = "#fcfcfc"
  let cell12BgColor = "#fcfcfc"
  let sentinel = " "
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
      geometry: { cellWidth: 7, cellHeight: 14, textWidth: 560, textHeight: 336 },
      source: "fixture",
    },
    write: (bytes: string) => {
      if (bytes.includes("\x1b[2J")) {
        cell12Mode = "blank"
        cell12FgColor = "#fcfcfc"
        cell12BgColor = "#fcfcfc"
        sentinel = " "
      }
      // Walk OSC and CSI tokens in write order.
      const re = /\x1b\]4;1;rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})\x07|\x1b\]104\x07|\x1b\[#([PQ])|\x1b\[1;2H\x1b\[(38|48);5;1m([^\x1b])|\x1b\[1;5H\x1b\[(38|48);5;1m([^\x1b])|\x1b\[3;1H([^\x1b])$/gi
      for (const m of bytes.matchAll(re)) {
        if (m[1] && m[2] && m[3]) {
          if (options.supportsOsc4 !== false) palette1 = `#${m[1]}${m[2]}${m[3]}`
        } else if (m[0] === "\x1b]104\x07") {
          palette1 = "#cc0000"
        } else if (m[4] === "P") {
          if (options.supportsColorStack) stack.push(palette1)
        } else if (m[4] === "Q") {
          if (options.supportsColorStack && stack.length > 0) palette1 = stack.pop()!
        } else if (m[5]) {
          // Cell (1, 2): foreground 38;5;1 suffers Cursor's stale contrast cache (#008600); background 48;5;1 does not.
          if (m[5] === "38") {
            cachedFgContrastColor ??= palette1 === "#00ff00" ? "#008600" : palette1
            cell12Mode = "fg"
            cell12FgColor = cachedFgContrastColor
            cell12BgColor = "#fcfcfc"
          } else {
            cell12Mode = "bg"
            cell12BgColor = palette1
            cell12FgColor = palette1
          }
        } else if (m[7]) {
          // Cell (1, 5): foreground draw primes xterm.js's ColorContrastCache on palette[1].
          if (m[7] === "38") {
            cachedFgContrastColor ??= palette1 === "#00ff00" ? "#008600" : palette1
          }
        } else if (m[9] !== undefined) {
          sentinel = m[9]
        }
      }
    },
    capture: async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
      const isSentinel = cells?.top === 3
      const payload = isSentinel
        ? `sentinel:${sentinel}`
        : `cell12:${cell12Mode}:bg=${cell12BgColor}:fg=${cell12FgColor}`
      const { top, left, bottom, right } = cells!
      return {
        role,
        label,
        capturedAt: ++frameSeq,
        ref: digest(`${frameSeq}:${payload}`),
        regionDigest: digest(payload),
        pixelsDigest: digest(payload),
        rendering: isSentinel
          ? { background: "#fcfcfc", inkColour: sentinel === " " ? "#fcfcfc" : "#1c1c1c", inkCount: sentinel === " " ? 0 : 20, contrast: sentinel === " " ? 0 : 224 }
          : {
              background: cell12BgColor,
              inkColour: cell12FgColor,
              inkCount: cell12Mode === "fg" ? 29 : 0,
              contrast: cell12Mode === "fg" ? 220 : 0,
            },
        regionRectangle: {
          x: (left - 1) * 7,
          y: (top - 1) * 14,
          width: (right - left + 1) * 7,
          height: (bottom - top + 1) * 14,
        },
      }
    },
  }
  return source
}

function grade(featureId: string, result: Awaited<ReturnType<NonNullable<typeof xtPush.term>>>) {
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
    attempt: { scope: "probe", startedAt: "2026-12-31T09:28:00.000Z" },
    observation: { ...result.observation!, ...own },
    assertions,
    tests: result.tests,
  })
  return { parsed, row }
}

describe("modes.xtpushcolors and modes.xtpopcolors solid-background cell (#34529 Piece 46 Step 3.6/3.7)", () => {
  test.each([
    ["modes.xtpushcolors", xtPush],
    ["modes.xtpopcolors", xtPop],
  ] as const)("grades %s Unsupported on Cursor light-theme (stale fg contrast cache, no color stack)", async (id, probe) => {
    const result = await probe.term!(cursorLightThemeSource({ supportsColorStack: false }))
    const { parsed, row } = grade(id, result)
    expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    expect(row.status).toBe("unsupported")
  })

  test.each([
    ["modes.xtpushcolors", xtPush],
    ["modes.xtpopcolors", xtPop],
  ] as const)("grades %s Supported when the color stack works", async (id, probe) => {
    const result = await probe.term!(cursorLightThemeSource({ supportsColorStack: true }))
    const { parsed, row } = grade(id, result)
    expect(parsed).toMatchObject({ outcome: "supported", assertionType: "screenshot" })
    expect(row.status).toBe("supported")
  })

  test.each([
    ["modes.xtpushcolors", xtPush],
    ["modes.xtpopcolors", xtPop],
  ] as const)("stays probe-todo when OSC 4 itself is ignored", async (id, probe) => {
    const result = await probe.term!(cursorLightThemeSource({ supportsColorStack: false, supportsOsc4: false }))
    const { row } = grade(id, result)
    expect(row.status).toBe("probe-todo")
  })
})
