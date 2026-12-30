/**
 * @failure An unchanged CSI 18 t window-grid reply is decided as "no column mode", or unstable rows are graded. A window
 *   that isn't 80 columns wide leaves a terminal without the mode with no result instead of Unsupported.
 * @level l1
 * @consumer modes.deccolm app arm (#45557, LIST-C)
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { recordExecutedProbe } from "./helpers.ts"
import { deccolmSizeTrial, modesProbes } from "./modes.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

test.each([80, 132])("headless xterm needs a working resize control from %i columns and back", (cols) => {
  const read = modesProbes.find((row) => row.id === "modes.deccolm")!.lib!
  const base = inertLibProbeSource()
  function measure(resizeWorks: boolean, restoreWorks: boolean) {
    const widths: number[] = []
    let width = cols
    const result = read({
      ...base,
      backendName: "xterm",
      cols,
      getCursor: () => ({ ...base.getCursor(), x: 133 - width, y: 1 }),
      resize: (next, rows) => {
        expect(rows).toBe(24)
        widths.push(next)
        if (next === cols ? restoreWorks : resizeWorks) width = next
      },
    })
    expect(widths).toEqual([cols === 80 ? 132 : 80, cols])
    return result
  }
  expect(measure(true, true).observation?.outcome).toBe("unsupported")
  expect(measure(false, true).observation?.outcome).not.toBe("unsupported")
  expect(measure(true, false).observation?.outcome).not.toBe("unsupported")
})

const initial = { rows: 24, cols: 100 }

test.each([
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 132 }, { rows: 24, cols: 80 }, "switch"],
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 80 }, { rows: 24, cols: 80 }, "unresolved"],
  [{ rows: 24, cols: 100 }, { rows: 24, cols: 100 }, { rows: 24, cols: 100 }, "unchanged"],
  [{ rows: 24, cols: 90 }, { rows: 24, cols: 132 }, { rows: 24, cols: 90 }, "unresolved"],
  [{ rows: 25, cols: 80 }, { rows: 25, cols: 132 }, { rows: 25, cols: 80 }, "refused"],
  [{ rows: 24, cols: 80 }, { rows: 24, cols: 100 }, { rows: 24, cols: 90 }, "refused"],
] as const)("DECCOLM size trial %j/%j/%j is %s", (reset, set, resetAgain, expected) => {
  expect(deccolmSizeTrial(initial, reset, set, resetAgain)).toBe(expected)
})

/**
 * A terminal in a window of `cols` columns. With `switches` its text follows ?3 while CSI 18 t keeps naming the window,
 * as in Ghostty; without it ?3 does nothing, as in Kitty.
 */
function terminal(cols: number, { switches = false, size = true, cursor = true } = {}): TermProbeSource {
  const blank = () => Array.from({ length: 6 }, () => " ".repeat(200))
  let [lines, width, row, col, taken] = [blank(), cols, 0, 0, 0]
  const digest = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`
  const write = (bytes: string) => {
    for (const [piece, params = "", final] of bytes.matchAll(/\x1b\[([?\d;]*)([A-Za-z])|[^\x1b]/g)) {
      if (final === undefined) {
        if (col === width) [row, col] = [row + 1, 0]
        lines[row] = lines[row]!.slice(0, col) + piece + lines[row]!.slice(++col)
      } else if (final === "J") lines = blank()
      else if (final === "H") [row = 0, col = 0] = params.split(";").map((n) => Math.max(Number(n) - 1, 0))
      else if (final === "C") col = Math.min(col + Number(params), width - 1)
      else if (params === "?3" && switches) width = final === "h" ? 132 : 80
    }
  }
  const capture = async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
    const { top, left, bottom, right } = cells!
    return {
      role,
      label,
      capturedAt: ++taken,
      ref: digest(`${taken}:${lines.join("\n")}`),
      regionDigest: digest(
        lines
          .slice(top - 1, bottom)
          .map((line) => line.slice(left - 1, right))
          .join("\n"),
      ),
      pixelsDigest: digest(lines.join("\n")),
      regionRectangle: { x: 0, y: (top - 1) * 16, width: (right - left + 1) * 8, height: (bottom - top + 1) * 16 },
    }
  }
  return {
    now: () => Date.now(),
    rows: 6,
    cols,
    write,
    capture,
    captureGeometry: {
      geometry: { cellWidth: 8, cellHeight: 16, textWidth: cols * 8, textHeight: 96 },
      source: "fixture",
    },
    queryCursorPosition: async () => (cursor ? { row: row + 1, col: col + 1 } : null),
    queryWithSentinel: async (query: string, pattern: RegExp) =>
      pattern.exec(query === "\x1b[18t" ? (size ? `\x1b[8;6;${cols}t` : "") : "\x1b[?3;2$y"),
  } as unknown as TermProbeSource
}

test.each([
  ["ignores ?3 in a window of 61 columns", 61, {}, "unsupported", /CSI 18 t stayed at 6x61 .* wraps at column 61/],
  ["ignores ?3 in a window of 80 columns", 80, {}, "unsupported", /wraps at column 80/],
  ["ignores ?3 in a window of 131 columns", 131, {}, "unsupported", /wraps at column 131/],
  ["ignores ?3 in a window of 132 columns", 132, {}, "probe-todo", /read the same cells, so this run cannot separate/],
  ["ignores ?3 in a window of 133 columns", 133, {}, "unsupported", /wraps at column 133/],
  ["switches in a window of 61 columns", 61, { switches: true }, "supported", /stayed at 6x61 .* wraps at column 80/],
  [
    "switches in a window of 133 columns",
    133,
    { switches: true },
    "supported",
    /stayed at 6x133 .* wraps at column 80/,
  ],
  ["doesn't answer CSI 18 t", 61, { size: false }, "unsupported", /CSI 18 t gave no usable size.* wraps at column 61/],
  ["doesn't report its cursor", 61, { cursor: false }, "probe-todo", /no cursor position reply/],
] as const)("the width frame decides for a terminal that %s", async (_, cols, options, status, reason) => {
  const featureId = "modes.deccolm"
  const own = { featureId, rawReplyRef: featureId }
  const result = await modesProbes.find((probe) => probe.id === featureId)!.term!(terminal(cols, options))
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-23T12:38:59.436Z" },
    ...(result.observation && { observation: { ...result.observation, ...own } }),
    ...(result.notTested && { coverage: { ...result.notTested, ...own } }),
    assertions: (result.assertions ?? []).map((entry) => ({ ...entry, ...own })),
    tests: result.tests,
  })
  expect(row).toMatchObject({ status, reason: expect.stringMatching(reason) })
})
