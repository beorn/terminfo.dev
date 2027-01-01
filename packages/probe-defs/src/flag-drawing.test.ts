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
type EmojiControlMode = "color" | "mono" | "empty" | "no-rendering"
const colorRgb = (r: number, g: number, b: number, count = 20) => {
  const buf = new Uint8Array(count * 3)
  for (let i = 0; i < count; i++) {
    buf[i * 3] = r
    buf[i * 3 + 1] = g
    buf[i * 3 + 2] = b
  }
  return buf
}
async function measure(fault: string, emojiMode: EmojiControlMode = "color") {
  const writes: string[] = []
  let count = 0
  const source = {
    rows: 20,
    cols: 60,
    emojiFont: { family: "Noto Color Emoji", version: "2.051" },
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 600, textHeight: 400 } },
    write: (bytes: string) => writes.push(bytes),
    // 2 emoji control frames + 5 row-2 baseline frames take 7 frames; letters/wide ask after 7 & 9, flags after 11 & 13.
    queryCursorPosition: async () => ({
      row: 2,
      col: count === 13 && fault === "width" ? 4 : count >= 11 && fault in fourColumns ? 7 : 5,
    }),
    capture: async ({ role, label, cells, controlCells }: CaptureRequest) => {
      if (label === "Empty color emoji control" || label === "Color emoji control") {
        expect(cells).toEqual({ top: 3, left: 3, bottom: 3, right: 4 })
        count++
        const isBlank = label === "Empty color emoji control"
        const rendering =
          isBlank || emojiMode === "no-rendering"
            ? undefined
            : emojiMode === "empty"
              ? { background: "#000000", inkColour: "#000000", inkCount: 0, contrast: 0, rgb: colorRgb(0, 0, 0) }
              : emojiMode === "mono"
                ? {
                    background: "#000000",
                    inkColour: "#ffffff",
                    inkCount: 20,
                    contrast: 255,
                    rgb: colorRgb(255, 255, 255),
                  }
                : {
                    background: "#000000",
                    inkColour: "#ffcc00",
                    inkCount: 20,
                    contrast: 255,
                    rgb: colorRgb(255, 204, 0),
                  }
        return {
          role,
          label,
          ref: String(count),
          capturedAt: count,
          regionDigest: isBlank || emojiMode === "empty" ? "emoji-blank" : "emoji-drawn",
          regionRectangle: { x: 22, y: 42, width: 20, height: 20 },
          ...(rendering ? { rendering } : {}),
        }
      }
      expect(cells).toEqual({ top: 2, left: 3, bottom: 2, right: 3 })
      expect(controlCells).toEqual({ top: 2, left: 4, bottom: 2, right: 4 })
      const pair = {
        "Empty pair": ["  "],
        "First letter": ["A "],
        "First regional indicator": ["U "],
        "Second regional indicator S": [" S"],
        "Second regional indicator A": [" A"],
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
      const shift = fault === "moved" && count === 12 ? 1 : 0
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
  expect(writes.join("")).toContain("\u{1F600}")
  expect(writes.join("")).toContain("\u{1F1FA}\u{1F1F8}")
  expect(writes.join("")).toContain("\u{1F1FA}\u{1F1E6}")
  expect(writes.join("")).toContain("\x1b[?25h")
  return result
}

test("two distinct, indivisible double-width drawings prove the flag, two separate letters refute it", async () => {
  const joined = await measure("joined")
  expect(joined.observation?.outcome).toBe("supported")
  expect(joined.observation?.frames).toHaveLength(15)
  const split = await measure("split")
  expect(split.observation?.outcome).toBe("unsupported")
  expect(JSON.parse(split.response!).colorEmojiControl).toMatchObject({
    drawn: true,
    inColor: true,
    font: { family: "Noto Color Emoji", version: "2.051" },
  })
})

// @failure Without a color emoji font (monochrome or missing U+1F600), boxed letters or empty boxes grade No wrongly (#34529 Piece 86 B).
test.each(["mono", "empty", "no-rendering"] as const)(
  "split or four-column flags stay open when U+1F600 control is %s, while joined Yes still passes",
  async (emojiMode) => {
    const split = await measure("split", emojiMode)
    expect(split.notTested).toBeDefined()
    expect(split.assertions).toBeUndefined()
    const four = await measure("two letters over four columns", emojiMode)
    expect(four.notTested).toBeDefined()
    expect(four.assertions).toBeUndefined()
    expect((await measure("joined", emojiMode)).observation?.outcome).toBe("supported")
  },
)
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

// Real cell digests recorded from all six macOS apps in GitHub run 52887884103 (#34529 Piece 19).
// Note: firstLetter, loneU, loneS, and loneA were not drawn on their own in run 52887884103; firstLetter and loneU
// are taken from the state after overwriting (cmux/iTerm2 loneU is synthetic), and loneS/loneA are synthetic controls.
type CellPair = readonly [left: string, right: string]
interface RecordedMacApp {
  readonly cell: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly blank: CellPair
  readonly firstLetter: CellPair
  readonly loneU: CellPair
  readonly loneS?: CellPair
  readonly loneA?: CellPair
  readonly letters: readonly [CellPair, CellPair]
  readonly wide: readonly [CellPair, CellPair]
  readonly us: readonly [CellPair, CellPair]
  readonly ua: readonly [CellPair, CellPair]
  readonly expectedOutcome: "supported" | "unsupported"
  readonly expectedAssertion: string
}

const JOINED_ASSERTION = "Each flag is a single drawing across two columns. Overwriting its second column clears both."
const SHAPED_ASSERTION =
  "Each flag is one drawing across two columns. Overwriting its second column leaves the first letter."

const MAC_52887884103: Readonly<Record<string, RecordedMacApp>> = {
  cmux: {
    cell: { x: 258, y: 75, width: 8, height: 17 },
    blank: ["sha256:423380875849", "sha256:423380875849"],
    firstLetter: ["sha256:4e9d5155f9ea", "sha256:423380875849"],
    loneU: ["sha256:cmux-lone-u-l", "sha256:cmux-lone-u-r"],
    letters: [
      ["sha256:4e9d5155f9ea", "sha256:b764b60ee15d"],
      ["sha256:4e9d5155f9ea", "sha256:423380875849"],
    ],
    wide: [
      ["sha256:6748c2bb69fb", "sha256:d4d9be8758f9"],
      ["sha256:423380875849", "sha256:423380875849"],
    ],
    us: [
      ["sha256:59a9601e94e1", "sha256:0de29395d65f"],
      ["sha256:423380875849", "sha256:423380875849"],
    ],
    ua: [
      ["sha256:64ae6194e229", "sha256:758f4042a3d1"],
      ["sha256:423380875849", "sha256:423380875849"],
    ],
    expectedOutcome: "supported",
    expectedAssertion: JOINED_ASSERTION,
  },
  // iTerm2: 1 px anti-aliased Menlo 'A' overhang into col 2 (sha256:007ab9886c88 != blank sha256:ba72fa4e2ace).
  iterm2: {
    cell: { x: 19, y: 52, width: 7, height: 17 },
    blank: ["sha256:ba72fa4e2ace", "sha256:ba72fa4e2ace"],
    firstLetter: ["sha256:ccb580f4656c", "sha256:007ab9886c88"],
    loneU: ["sha256:iterm2-lone-u-l", "sha256:iterm2-lone-u-r"],
    letters: [
      ["sha256:ccb580f4656c", "sha256:2cb15d1487d0"],
      ["sha256:ccb580f4656c", "sha256:007ab9886c88"],
    ],
    wide: [
      ["sha256:586c319ed6aa", "sha256:00da0cd273aa"],
      ["sha256:ba72fa4e2ace", "sha256:ba72fa4e2ace"],
    ],
    us: [
      ["sha256:e4ad9580e257", "sha256:741524df7761"],
      ["sha256:ba72fa4e2ace", "sha256:ba72fa4e2ace"],
    ],
    ua: [
      ["sha256:bb95568bc405", "sha256:53c829b5ea63"],
      ["sha256:ba72fa4e2ace", "sha256:ba72fa4e2ace"],
    ],
    expectedOutcome: "supported",
    expectedAssertion: JOINED_ASSERTION,
  },
  // Terminal.app: Menlo 'A' 1 px overhang + CoreText flag drawing whose col-2 overwrite leaves lone U in both cells.
  "terminal-app": {
    cell: { x: 24, y: 54, width: 7, height: 15 },
    blank: ["sha256:af7ecb914274", "sha256:af7ecb914274"],
    firstLetter: ["sha256:285289c33d97", "sha256:fea53f8bdd2f"],
    loneU: ["sha256:b80364ab585d", "sha256:0d2199c43a1c"],
    letters: [
      ["sha256:285289c33d97", "sha256:b6a493e2cb02"],
      ["sha256:285289c33d97", "sha256:fea53f8bdd2f"],
    ],
    wide: [
      ["sha256:184bfe0c2da1", "sha256:28bb13282545"],
      ["sha256:af7ecb914274", "sha256:af7ecb914274"],
    ],
    us: [
      ["sha256:fc2b463cb59b", "sha256:0a9425853dae"],
      ["sha256:b80364ab585d", "sha256:0d2199c43a1c"],
    ],
    ua: [
      ["sha256:97fd89f003a1", "sha256:bca012ebd24d"],
      ["sha256:b80364ab585d", "sha256:0d2199c43a1c"],
    ],
    expectedOutcome: "supported",
    expectedAssertion: SHAPED_ASSERTION,
  },
  // VS Code, Cursor, Warp: separate boxed [U][S]/[U][A] whose lone [U] overhangs col 2 after overwrite.
  vscode: {
    cell: { x: 87, y: 90, width: 7, height: 14 },
    blank: ["sha256:101adb551f87", "sha256:101adb551f87"],
    firstLetter: ["sha256:5ef5febe52b7", "sha256:101adb551f87"],
    loneU: ["sha256:bd53ea1d3225", "sha256:621f57dbf45c"],
    letters: [
      ["sha256:5ef5febe52b7", "sha256:2f117c9b7bec"],
      ["sha256:5ef5febe52b7", "sha256:101adb551f87"],
    ],
    wide: [
      ["sha256:2aee1ce2638e", "sha256:6b6de153641d"],
      ["sha256:101adb551f87", "sha256:101adb551f87"],
    ],
    us: [
      ["sha256:bd53ea1d3225", "sha256:a43a60b9b17e"],
      ["sha256:bd53ea1d3225", "sha256:621f57dbf45c"],
    ],
    ua: [
      ["sha256:bd53ea1d3225", "sha256:6f92a5a28e01"],
      ["sha256:bd53ea1d3225", "sha256:621f57dbf45c"],
    ],
    expectedOutcome: "unsupported",
    expectedAssertion: JOINED_ASSERTION,
  },
  cursor: {
    cell: { x: 34, y: 95, width: 7, height: 14 },
    blank: ["sha256:35df0036b110", "sha256:35df0036b110"],
    firstLetter: ["sha256:c3b1f5cab55e", "sha256:35df0036b110"],
    loneU: ["sha256:5fe3f8a221ba", "sha256:bda178a680e4"],
    letters: [
      ["sha256:c3b1f5cab55e", "sha256:ad4ba80f192d"],
      ["sha256:c3b1f5cab55e", "sha256:35df0036b110"],
    ],
    wide: [
      ["sha256:0123300cc431", "sha256:f7b232d23f5d"],
      ["sha256:35df0036b110", "sha256:35df0036b110"],
    ],
    us: [
      ["sha256:5fe3f8a221ba", "sha256:ed4088a74cec"],
      ["sha256:5fe3f8a221ba", "sha256:bda178a680e4"],
    ],
    ua: [
      ["sha256:5fe3f8a221ba", "sha256:907fce2f2586"],
      ["sha256:5fe3f8a221ba", "sha256:bda178a680e4"],
    ],
    expectedOutcome: "unsupported",
    expectedAssertion: JOINED_ASSERTION,
  },
  warp: {
    cell: { x: 33, y: 62, width: 8, height: 16 },
    blank: ["sha256:2d5995528530", "sha256:2d5995528530"],
    firstLetter: ["sha256:b4ae80b7be4b", "sha256:2d5995528530"],
    loneU: ["sha256:7a754dd9a802", "sha256:53fd6cf2bb99"],
    letters: [
      ["sha256:b4ae80b7be4b", "sha256:66d14d175ce0"],
      ["sha256:b4ae80b7be4b", "sha256:2d5995528530"],
    ],
    wide: [
      ["sha256:df88c5b91fb0", "sha256:25aaf0a5edd2"],
      ["sha256:2d5995528530", "sha256:2d5995528530"],
    ],
    us: [
      ["sha256:7a754dd9a802", "sha256:81732d681fba"],
      ["sha256:7a754dd9a802", "sha256:53fd6cf2bb99"],
    ],
    ua: [
      ["sha256:7a754dd9a802", "sha256:56ed54b1cf9c"],
      ["sha256:7a754dd9a802", "sha256:53fd6cf2bb99"],
    ],
    expectedOutcome: "unsupported",
    expectedAssertion: JOINED_ASSERTION,
  },
}

async function replayMac52887884103(app: RecordedMacApp) {
  let count = 0
  const source = {
    rows: 36,
    cols: 94,
    captureGeometry: {
      geometry: {
        cellWidth: app.cell.width,
        cellHeight: app.cell.height,
        textWidth: app.cell.width * 94,
        textHeight: app.cell.height * 36,
      },
    },
    write: () => {},
    queryCursorPosition: async () => ({ row: 2, col: 5 }),
    capture: async ({ role, label }: CaptureRequest) => {
      if (label === "Empty color emoji control" || label === "Color emoji control") {
        count++
        const isBlank = label === "Empty color emoji control"
        return {
          role,
          label,
          ref: String(count),
          capturedAt: count,
          regionDigest: isBlank ? "sha256:emoji-blank" : "sha256:emoji-color",
          regionRectangle: {
            x: app.cell.x,
            y: app.cell.y + app.cell.height,
            width: app.cell.width * 2,
            height: app.cell.height,
          },
          ...(isBlank
            ? {}
            : { rendering: { background: "#000000", inkColour: "#ffcc00", inkCount: 20, contrast: 255 } }),
        }
      }
      const table: Record<string, readonly CellPair[]> = {
        "Empty pair": [app.blank],
        "First letter": [app.firstLetter],
        "First regional indicator": [app.loneU],
        "Second regional indicator S": [app.loneS ?? [app.blank[0], "sha256:lone-s-right"]],
        "Second regional indicator A": [app.loneA ?? [app.blank[0], "sha256:lone-a-right"]],
        "Two letters": app.letters,
        "Wide character": app.wide,
        "US flag": app.us,
        "UA flag": app.ua,
      }
      const name = label.split(",")[0]!
      const pair = table[name]![label.includes(",") ? 1 : 0]!
      count++
      return {
        role,
        label,
        ref: String(count),
        capturedAt: count,
        regionDigest: pair[0],
        controlRegionDigest: pair[1],
        regionRectangle: app.cell,
        controlRegionRectangle: { ...app.cell, x: app.cell.x + app.cell.width },
      }
    },
  }
  return term(source as unknown as TermProbeSource)
}

test.each(Object.entries(MAC_52887884103))(
  "run 52887884103 real cells: %s grades %s with its own assertion sentence",
  async (_name, app) => {
    const result = await replayMac52887884103(app)
    expect(result.observation?.outcome).toBe(app.expectedOutcome)
    expect(result.assertions?.[0]?.expected).toBe(app.expectedAssertion)
  },
)

test("bad cases per branch stay open (1 px diff in col 2 afterwards; flag equal to lone U before; unchanged AB col 2)", async () => {
  // Joined branch (iTerm2): 1 px different in second cell afterwards stays open.
  const joinedBad = await replayMac52887884103({
    ...MAC_52887884103.iterm2!,
    us: [MAC_52887884103.iterm2!.us[0], [MAC_52887884103.iterm2!.blank[0], "sha256:one-pixel-diff"]],
  })
  expect(joinedBad.notTested).toBeDefined()
  expect(joinedBad.assertions).toBeUndefined()

  // Split No branch (VS Code): 1 px different in second cell afterwards stays open.
  const splitBad = await replayMac52887884103({
    ...MAC_52887884103.vscode!,
    ua: [MAC_52887884103.vscode!.ua[0], [MAC_52887884103.vscode!.loneU[0], "sha256:one-pixel-diff"]],
  })
  expect(splitBad.notTested).toBeDefined()
  expect(splitBad.assertions).toBeUndefined()

  // Terminal.app branch: 1 px different in second cell afterwards stays open.
  const shapedCol2Diff = await replayMac52887884103({
    ...MAC_52887884103["terminal-app"]!,
    us: [MAC_52887884103["terminal-app"]!.us[0], [MAC_52887884103["terminal-app"]!.loneU[0], "sha256:one-pixel-diff"]],
  })
  expect(shapedCol2Diff.notTested).toBeDefined()
  expect(shapedCol2Diff.assertions).toBeUndefined()

  // Terminal.app branch: flag equal to lone U before overwrite is NEVER Yes.
  const shapedEqLoneUBefore = await replayMac52887884103({
    ...MAC_52887884103["terminal-app"]!,
    us: [MAC_52887884103["terminal-app"]!.loneU, MAC_52887884103["terminal-app"]!.us[1]],
  })
  expect(shapedEqLoneUBefore.observation?.outcome).not.toBe("supported")
  expect(shapedEqLoneUBefore.notTested).toBeDefined()

  // Terminal.app branch: second letters reaching left into col 1 (loneS/loneA not blank on left) stays open, never Yes.
  const secondLeaksLeftIntoCol1 = await replayMac52887884103({
    ...MAC_52887884103["terminal-app"]!,
    loneS: ["sha256:s-leaks-left-into-col1", "sha256:lone-s-right"],
    loneA: ["sha256:a-leaks-left-into-col1", "sha256:lone-a-right"],
  })
  expect(secondLeaksLeftIntoCol1.observation?.outcome).not.toBe("supported")
  expect(secondLeaksLeftIntoCol1.notTested).toBeDefined()
  expect(secondLeaksLeftIntoCol1.assertions).toBeUndefined()

  // Joined Yes and split No are unaffected even if loneS/loneA reach left into col 1.
  const joinedIgnoresLeak = await replayMac52887884103({
    ...MAC_52887884103.iterm2!,
    loneS: ["sha256:s-leaks-left-into-col1", "sha256:lone-s-right"],
    loneA: ["sha256:a-leaks-left-into-col1", "sha256:lone-a-right"],
  })
  expect(joinedIgnoresLeak.observation?.outcome).toBe("supported")
  const splitIgnoresLeak = await replayMac52887884103({
    ...MAC_52887884103.vscode!,
    loneS: ["sha256:s-leaks-left-into-col1", "sha256:lone-s-right"],
    loneA: ["sha256:a-leaks-left-into-col1", "sha256:lone-a-right"],
  })
  expect(splitIgnoresLeak.observation?.outcome).toBe("unsupported")

  // Controls: if overwriting AB col 2 left col 2 equal to B, stays open even if firstLetter matched.
  const unchangedAbCol2 = await replayMac52887884103({
    ...MAC_52887884103.iterm2!,
    firstLetter: MAC_52887884103.iterm2!.letters[0],
    letters: [MAC_52887884103.iterm2!.letters[0], MAC_52887884103.iterm2!.letters[0]],
  })
  expect(unchangedAbCol2.notTested).toBeDefined()
  expect(unchangedAbCol2.assertions).toBeUndefined()
})
