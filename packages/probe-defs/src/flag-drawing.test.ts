/**
 * @failure Two narrow letters, a missing glyph, or a moved crop prove a flag from a two-column advance.
 * @level l1
 * @consumer App and mux drawings on the emoji flag page.
 */
import { expect, test } from "vitest"
import { textProbes } from "./text.ts"
import type { CaptureRequest, TermProbeSource } from "./types.ts"

const term = textProbes.find(({ id }) => id === "text.wide.emoji-flags")!.term!
async function measure(fault: string) {
  const writes: string[] = []
  let count = 0
  const source = {
    rows: 20,
    cols: 60,
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 600, textHeight: 400 } },
    write: (bytes: string) => writes.push(bytes),
    queryCursorPosition: async () => ({ row: 2, col: count === 7 && fault === "width" ? 4 : 5 }),
    capture: async ({ role, label, cells, controlCells }: CaptureRequest) => {
      expect(cells).toEqual({ top: 2, left: 3, bottom: 2, right: 3 })
      expect(controlCells).toEqual({ top: 2, left: 4, bottom: 2, right: 4 })
      const pair = {
        "Empty pair": ["  "],
        "Two letters": ["AB", fault === "letters" ? "  " : "A "],
        "Wide character": ["LR", fault === "wide" ? "L " : "  "],
        "US flag": fault === "split" ? ["US", "U "] : ["12", "  "],
        "UA flag":
          fault === "split" || fault === "mixed"
            ? ["UA", "U "]
            : fault === "missing"
              ? ["12", "  "]
              : fault === "invisible"
                ? ["  ", "  "]
                : ["34", "  "],
      }
      const name = label.split(",")[0] as keyof typeof pair
      const pixels = pair[name][label.includes(",") ? 1 : 0]!
      const left = { x: 22, y: 22, width: 10, height: 20 }
      const shift = fault === "moved" && count === 6 ? 1 : 0
      count++
      return {
        role,
        label,
        ref: String(count),
        capturedAt: count,
        regionDigest: pixels[0],
        controlRegionDigest: fault === "no crop" ? undefined : pixels[1],
        regionRectangle: left,
        controlRegionRectangle: { ...left, x: 32 + shift },
      }
    },
  }
  const result = await term(source as unknown as TermProbeSource)
  expect(writes.filter((bytes) => bytes === "\x1b[2;4H ")).toHaveLength(4)
  expect(writes.join("")).toContain("\u{1F1FA}\u{1F1F8}")
  expect(writes.join("")).toContain("\u{1F1FA}\u{1F1E6}")
  expect(writes.join("")).toContain("\x1b[?25h")
  return result
}

test("two distinct, indivisible double-width drawings prove the flag, two separate letters refute it", async () => {
  const joined = await measure("joined")
  expect(joined.observation?.outcome).toBe("supported")
  expect(joined.observation?.frames).toHaveLength(9)
  expect((await measure("split")).observation?.outcome).toBe("unsupported")
})
test.each(["missing", "invisible", "mixed", "letters", "wide", "width", "moved", "no crop"])(
  "leaves %s open",
  async (fault) => {
    const result = await measure(fault)
    expect(result.notTested).toBeDefined()
    expect(result.assertions).toBeUndefined()
  },
)
