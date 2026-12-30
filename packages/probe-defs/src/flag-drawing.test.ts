/**
 * @failure Two narrow letters, a missing glyph, or a moved crop prove a flag from a two-column advance.
 * @level l1
 * @consumer App and mux drawings on the emoji flag page.
 */
import { expect, test } from "vitest"
import { textProbes } from "./text.ts"
import type { CaptureRequest, TermProbeSource } from "./types.ts"

const term = textProbes.find(({ id }) => id === "text.wide.emoji-flags")!.term!
/** The wide control where no font has the character: as drawn and after its second column was overwritten. */
const missingGlyph: Record<string, string[]> = {
  "wide control drawn narrow": ["? ", "  "],
  "narrow control left standing": ["? ", "? "],
  "wide control not drawn": ["  ", "  "],
}
/** Flags the terminal counts as four columns: [US, UA], each as drawn and after its second column was overwritten. */
const fourColumns: Record<string, [string[], string[]]> = {
  // As measured in run 52824498125: the A begins in the third column and reaches one pixel into the second ("/").
  "two letters over four columns": [
    ["U ", "  "],
    ["U/", " /"],
  ],
  "two different drawings over four columns": [
    ["12", "  "],
    ["34", "  "],
  ],
  "nothing drawn over four columns": [
    ["  ", "  "],
    ["  ", "  "],
  ],
}
async function measure(fault: string) {
  const writes: string[] = []
  let count = 0
  const source = {
    rows: 20,
    cols: 60,
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 600, textHeight: 400 } },
    write: (bytes: string) => writes.push(bytes),
    // The two controls are asked after one and three pictures, the flags after five and seven.
    queryCursorPosition: async () => ({
      row: 2,
      col: count === 7 && fault === "width" ? 4 : count >= 5 && fault in fourColumns ? 7 : 5,
    }),
    capture: async ({ role, label, cells, controlCells }: CaptureRequest) => {
      expect(cells).toEqual({ top: 2, left: 3, bottom: 2, right: 3 })
      expect(controlCells).toEqual({ top: 2, left: 4, bottom: 2, right: 4 })
      const pair = {
        "Empty pair": ["  "],
        "Two letters": ["AB", fault === "letters" ? "  " : "A "],
        "Wide character": missingGlyph[fault] ?? ["LR", fault === "wide" ? "L " : "  "],
        "US flag": fourColumns[fault]?.[0] ?? (fault === "split" ? ["US", "U "] : ["12", "  "]),
        "UA flag":
          fourColumns[fault]?.[1] ??
          (fault === "split" || fault === "mixed"
            ? ["UA", "U "]
            : fault === "missing"
              ? ["12", "  "]
              : fault === "invisible"
                ? ["  ", "  "]
                : ["34", "  "]),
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
// @failure A terminal that draws the two letters beside each other, each two columns wide, stayed open (#34529).
test("two letters over four columns refute the flag", async () => {
  const apart = await measure("two letters over four columns")
  expect(apart.observation?.outcome).toBe("unsupported")
  expect(apart.assertions).toMatchObject([{ kind: "negative" }])
})
// @failure Two correct flags stayed open because no installed font had the Chinese character of the control (#34529).
test("a wide control drawn narrow still proves the flag when both its columns clear together", async () => {
  expect((await measure("wide control drawn narrow")).observation?.outcome).toBe("supported")
})
test.each([
  "narrow control left standing",
  "wide control not drawn",
  "missing",
  "invisible",
  "mixed",
  "letters",
  "wide",
  "width",
  "moved",
  "no crop",
  "two different drawings over four columns",
  "nothing drawn over four columns",
])("leaves %s open", async (fault) => {
  const result = await measure(fault)
  expect(result.notTested).toBeDefined()
  expect(result.assertions).toBeUndefined()
})
