/**
 * @failure modes.altscreen-47 reads Unsupported, or gets no result at all, because of what the terminal keeps in its
 *   alternate buffer, although that is implementation-defined and entry and restoration alone decide the row.
 * @level l1
 * @consumer modes.altscreen-47 and modes.altscreen-1047 app arms, as the collector stores their rows
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { recordExecutedProbe } from "./helpers.ts"
import { modesProbes } from "./modes.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

type Screen = string[][]
const [ROWS, COLS, WIDTH, HEIGHT] = [3, 8, 8, 16]
const blank = (): Screen => Array.from({ length: ROWS }, () => Array<string>(COLS).fill(" "))

/** A terminal with a primary and an alternate buffer. `onEntry` is what the alternate one shows when a mode enters it. */
function terminal(modes: string[], onEntry: (kept: Screen) => Screen): TermProbeSource {
  let [shown, hidden] = [blank(), blank()]
  let [row, col, alternate, taken] = [0, 0, false, 0]
  const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`
  const text = (screen: Screen) => screen.map((line) => line.join("")).join("\n")
  const write = (bytes: string) => {
    for (const [piece, params = "", final] of bytes.matchAll(/\x1b\[([?\d;]*)([A-Za-z])|[^\x1b]/g)) {
      if (final === undefined) shown[row]![col++] = piece
      else if (final === "J") shown = blank()
      else if (final === "H") [row = 0, col = 0] = params.split(";").map((n) => Math.max(Number(n) - 1, 0))
      else if (modes.includes(params) && alternate !== (final === "h")) {
        ;[shown, hidden, alternate] = [hidden, shown, !alternate]
        if (alternate) shown = onEntry(shown)
      }
    }
  }
  const capture = async ({ role, label, cells }: CaptureRequest): Promise<ObservationFrame> => {
    const { top, left, bottom, right } = cells!
    return {
      role,
      label,
      capturedAt: ++taken,
      ref: digest(`${taken}:${text(shown)}`),
      regionDigest: digest(text(shown.slice(top - 1, bottom).map((line) => line.slice(left - 1, right)))),
      pixelsDigest: digest(text(shown)),
      regionRectangle: {
        x: (left - 1) * WIDTH,
        y: (top - 1) * HEIGHT,
        width: (right - left + 1) * WIDTH,
        height: (bottom - top + 1) * HEIGHT,
      },
    }
  }
  const geometry = { cellWidth: WIDTH, cellHeight: HEIGHT, textWidth: COLS * WIDTH, textHeight: ROWS * HEIGHT }
  return {
    now: () => Date.now(),
    rows: ROWS,
    cols: COLS,
    write,
    capture,
    captureGeometry: { geometry, source: "fixture" },
  } as unknown as TermProbeSource
}

const measure = (id: string, source: TermProbeSource) => modesProbes.find((probe) => probe.id === id)!.term!(source)

const keeps = (kept: Screen) => kept
const clears = () => blank()
const keepsHalf = (kept: Screen) => kept.map((line) => line.map((cell, col) => (col < 2 ? cell : " ")))

test.each([
  ["keeps the alternate text", ["?47"], keeps, "supported", /content was retained .* does not decide this row$/],
  ["clears the alternate text", ["?47"], clears, "supported", /was not retained .* does not decide this row$/],
  ["shows something else there", ["?47"], keepsHalf, "supported", /third distinct frame.* does not decide this row$/],
  ["has no mode 47", [], keeps, "unsupported", /^After a \?47 round trip the primary marker was not restored$/],
])("mode 47 follows entry and restoration alone: a terminal that %s", async (_, modes, onEntry, status, reason) => {
  const featureId = "modes.altscreen-47"
  const result = await measure(featureId, terminal(modes, onEntry))
  const own = { featureId, rawReplyRef: featureId }
  const row = recordExecutedProbe({
    ...own,
    attempt: { scope: "probe", startedAt: "2026-12-23T12:30:26.681Z" },
    observation: { ...result.observation!, ...own },
    assertions: (result.assertions ?? []).map((entry) => ({ ...entry, ...own })),
    tests: result.tests,
  })
  expect(row).toMatchObject({ status, reason: expect.stringMatching(reason) })
  expect(row.tests.map((part) => part.id)).toEqual(["primary-marker-restored", "alternate-marker-control"])
})

test("mode 1047 still needs a terminal that keeps the alternate text", async () => {
  const result = await measure("modes.altscreen-1047", terminal(["?47", "?1047"], clears))
  expect(result.tests).toEqual([expect.objectContaining({ id: "declared-untestable", status: "untestable" })])
})
