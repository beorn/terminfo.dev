/**
 * @failure A terminal that overlooks the space in SL (CSI 2 SP @) inserts two characters instead. The row saw a third
 *   picture and decided nothing, so Zellij 0.46.1 stayed open although its screen says exactly what it did (#34529).
 * @level l1
 * @consumer editing.sl on pixel arms
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { CaptureRequest, ObservationFrame, TermProbeSource } from "./types.ts"

const digest = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`
type Act = (row: string[], x: number) => string[]
const insert: Act = (row, x) => [...row.slice(0, x), " ", " ", ...row.slice(x)].slice(0, 80)

/** A screen of characters: it places text, clears, and does with CSI 2 SP @ what the case says. */
function screen(sl: (rows: string[][], y: number, x: number) => string[][]) {
  const blank = () => Array.from({ length: 24 }, () => Array.from({ length: 80 }, () => " "))
  let rows = blank()
  let [y, x] = [0, 0]
  const token = /\x1b\[([?0-9;]*)( ?)([@-~])|\x1b.|([^\x1b])/g
  const write = (text: string) => {
    for (const [, parameters = "", space, final, character] of text.matchAll(token)) {
      if (character !== undefined) rows[y]![x++] = character
      else if (space && final === "@") rows = sl(rows, y, x)
      else if (final === "H")
        [y, x] = [0, 1].map((at) => Number(parameters.split(";")[at] || 1) - 1) as [number, number]
      else if (final === "J") rows = blank()
    }
  }
  const crop = ({ top, left, bottom, right }: NonNullable<CaptureRequest["cells"]>) =>
    rows
      .slice(top - 1, bottom)
      .map((row) => row.slice(left - 1, right).join(""))
      .join("|")
  let taken = 0
  const capture = async (request: CaptureRequest): Promise<ObservationFrame> => {
    taken += 1
    return {
      role: request.role,
      label: request.label,
      capturedAt: taken,
      ref: digest(`${taken}`),
      regionDigest: digest(request.cells ? crop(request.cells) : ""),
      pixelsDigest: digest(rows.flat().join("")),
    } as unknown as ObservationFrame
  }
  return {
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
    write,
    queryCursorPosition: async () => null,
    queryWithSentinelOutcome: async (raw: string) => ({
      match: raw === "\x1b[16t" ? ["6;20;8", "20", "8"] : raw === "\x1b[14t" ? ["4;480;640", "480", "640"] : null,
      reason: "reply",
      raw,
      rawBase64: "",
    }),
    captureKind: "pixels",
    capture,
  } as unknown as TermProbeSource
}

test.each([
  ["moves the text to the left", (rows: string[][]) => rows.map((row) => [...row.slice(2), " ", " "]), "supported"],
  ["does nothing", (rows: string[][]) => rows, "unsupported"],
  [
    "inserts two characters",
    (rows: string[][], y: number, x: number) => rows.map((row, at) => (at === y ? insert(row, x) : row)),
    "unsupported",
  ],
  [
    "inserts them on every line",
    (rows: string[][], _y: number, x: number) => rows.map((row) => insert(row, x)),
    "inconclusive",
  ],
])("SL in a terminal that %s", async (name, sl, outcome) => {
  const result = await ALL_PROBES.find((probe) => probe.id === "editing.sl")!.term!(screen(sl))
  expect(result.observation?.outcome).toBe(outcome)
  expect(result.observation?.note?.includes("characters were inserted instead of moving the text") ?? false).toBe(
    name === "inserts two characters",
  )
})
