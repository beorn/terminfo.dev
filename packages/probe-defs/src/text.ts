import type {
  AssertionType,
  ProbeDefinition,
  ProbeCallbackResult,
  LibProbeSource,
  ObservationFrame,
  TermProbeSource,
  DecidedOn,
} from "./types.ts"
import { beginCaptureLifecycle, endCaptureLifecycle } from "./region-readback.ts"
import {
  activeScreenRow,
  isBlank,
  notTestedResult,
  parserStateResult,
  replyFailure,
  probe,
  tooSmall,
  utf8DecodingRefusal,
  validSize,
  renderedWidthFailure,
  graphemeModeQualifier,
  measureUnderGraphemeMode,
  triedUnderGraphemeMode,
  columnsWord,
  type GraphemeAttempt,
} from "./helpers.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"
import { regionReadbackProbes, type RegionReadbackRow } from "./region-readback-kind.ts"
import { controlledWrapEffect } from "./modes.ts"

/**
 * The measured region-readback rows of Text (28450; @cto 218ec7fe's rule applied to Text). A row
 * holds its claim ONCE: the lib arm reads its seed, its step and its target cells against the
 * parser, and the kind derives the capture-region oracle's frames from the same fields, so the two
 * arms cannot grade two fixtures.
 *
 * Decision named in this diff: `text.overwrite` shipped TWO fixtures that disagreed — a termless one
 * that wrote C at column 1 and expected "CB", and the readback one below that writes X at column 2
 * and expects "AX". One row removes the disagreement; the READBACK fixture wins, exactly as it did
 * for `erase.character` and DECERA. The claim is the readback's.
 *
 * Decision named in this diff, `text.reverse-index-scroll` (@cto Q2(b), 2026-10-12): it is NOT the
 * same claim as the converted `scrollback.reverse-index` — this one is RI at the top margin of a
 * NON-DEFAULT scroll region, which the scrollback family never exercises, and terminals get the
 * margin interaction wrong independently. It is kept as its own row and its three disagreeing
 * fixtures collapse to ONE: the READBACK fixture wins (region 3-10, with a painted control row
 * ABOVE the region), and the termless `1;5r` fixture and the pixel fallback's copy go. `reset` is
 * `CSI r`, never "": the fixture sets margins 3-10 and a terminal that kept them would hand every
 * later probe a region it never asked for.
 */
export const textReadbackRows: readonly RegionReadbackRow[] = [
  {
    id: "text.overwrite",
    textClaim: "characters",
    expected: "writing X over the second cell overwrites B while A remains",
    seed: "\x1b[1;1HAB",
    before: [["A", "B"]],
    steps: [{ write: "\x1b[1;2HX" }],
    after: [["A", "X"]],
    controls: [{ row: 0, col: 0, char: "A" }],
    seedNote: "AB control was not measured",
    controlNote: "the overwrite control cell changed",
    reset: "",
  },
  {
    id: "text.reverse-index-scroll",
    textClaim: "characters",
    expected: "reverse index at the top of a non-default scroll region scrolls only that region",
    // The scroll region is rows 3-10 (set by the seed) while the compared grid is rows 1-4. The
    // control row sits ABOVE the region, so a scroll that moved the whole screen would blank row 1
    // and fail the control instead of reading as a region scroll.
    seed: "\x1b[3;10r\x1b[1;1HKEEPS!\x1b[3;1HMARKER",
    before: [
      ["K", "E", "E", "P", "S", "!"],
      [" ", " ", " ", " ", " ", " "],
      ["M", "A", "R", "K", "E", "R"],
      [" ", " ", " ", " ", " ", " "],
    ],
    steps: [{ write: "\x1b[3;1H\x1bM" }],
    after: [
      ["K", "E", "E", "P", "S", "!"],
      [" ", " ", " ", " ", " ", " "],
      [" ", " ", " ", " ", " ", " "],
      ["M", "A", "R", "K", "E", "R"],
    ],
    // The row above the region is the control: RI scrolls the region only, so row 1 cannot move.
    controls: [{ row: 0, col: 0, char: "K" }],
    // A terminal that ignores reverse index leaves the grid exactly as the seed painted it — a
    // measured negative, not a refusal.
    ignored: [
      ["K", "E", "E", "P", "S", "!"],
      [" ", " ", " ", " ", " ", " "],
      ["M", "A", "R", "K", "E", "R"],
      [" ", " ", " ", " ", " ", " "],
    ],
    seedNote: "Scroll-region reverse-index seed was not measured",
    controlNote: "the row above the scroll region moved, so the screen - not the region - scrolled",
    reset: "\x1b[r",
    cleanup: "\x1b[r",
    // The sequence sets a scroll region whose bottom is row 10, so the fixture needs ten rows even
    // though it compares four (@cto Q2(b)).
    minRows: 10,
  },
]

/** Each tab probe owns its stops; the app runner supplies a disposable terminal fixture. */
function installTabFixture(write: (sequence: string) => void): void {
  write("\x1b[3g\x1b[1;9H\x1bH\x1b[1;17H\x1bH\x1b[1;1H")
}

/** Restore the conventional eight-column fixture, not an unknown pre-existing custom layout. */
function restoreDefaultTabs(write: (sequence: string) => void, cols: number): void {
  let sequence = "\x1b[3g"
  for (let col = 9; col <= cols; col += 8) sequence += `\x1b[1;${col}H\x1bH`
  write(sequence + "\x1b[1;1H")
}

type CursorPosition = { row: number; col: number }

/** DECAWM (mode 7) governs right-margin wrapping; without it a wrap probe cannot conclude. */
const DECAWM_MODE = 7

/**
 * Combined HT/HTS fixture: the home position, a comparison stop at column 9 and the owned stop
 * at column 6 must each be qualified by their own measured CPR, so a constant, spoofed or
 * unqualified reply provider stays inconclusive and only a genuinely ignored owned stop is
 * unsupported. Isolation of either primitive is out of scope, so the assertion names the
 * combined fixture rather than attributing a primitive failure.
 */
function tabCombinedResult(
  home: CursorPosition | null,
  comparison: CursorPosition | null,
  owned: CursorPosition | null,
  cols: number,
  sent: string,
): ProbeCallbackResult {
  const response = JSON.stringify({ cols, home, comparison, owned })
  if (!home) {
    return {
      pass: false,
      response,
      tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
    }
  }
  if (home.row !== 1 || home.col !== 1) {
    return {
      pass: false,
      response,
      tests: [
        {
          id: "criterion",
          status: "probe-invalid",
          reason: `fixture not qualified: home 1;1, got ${home.row};${home.col}`,
        },
      ],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note: `fixture not qualified: home 1;1, got ${home.row};${home.col}`,
      },
    }
  }
  if (!comparison) {
    return {
      pass: false,
      response,
      tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
    }
  }
  if (comparison.row !== 1 || comparison.col !== 9) {
    return {
      pass: false,
      response,
      tests: [
        {
          id: "criterion",
          status: "probe-invalid",
          reason: `fixture not qualified: expected 1;9, got ${comparison.row};${comparison.col}`,
        },
      ],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note: `fixture not qualified: expected 1;9, got ${comparison.row};${comparison.col}`,
      },
    }
  }
  if (!owned) {
    return {
      pass: false,
      response,
      tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
    }
  }
  const expected = "combined HT/HTS fixture advances to the nearest owned stop at row 1, column 6"
  if (owned.row === 1 && owned.col === 6) {
    return {
      pass: true,
      response,
      observation: { outcome: "supported", assertionType: "query_reply" },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "positive",
          expected,
          observed: JSON.stringify({ home, comparison, owned }),
          [DECIDED_ON]: { sent, read: owned },
        },
      ],
    }
  }
  if (owned.row === 1 && owned.col === 9) {
    return {
      pass: false,
      response,
      observation: {
        outcome: "unsupported",
        assertionType: "query_reply",
        note: "Owned stop at column 6 was ignored; tab fell through to the measured comparison stop (home 1;1 and comparison 1;9 were both qualified)",
      },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "negative",
          expected,
          observed: JSON.stringify({ home, comparison, owned }),
          [DECIDED_ON]: { sent, read: owned },
        },
      ],
    }
  }
  return {
    pass: false,
    response,
    observation: { outcome: "inconclusive", reason: "insufficient-evidence", assertionType: "query_reply" },
  }
}

function tabClearResult(
  positions: {
    oldFirst: { row: number; col: number } | null
    oldSecond: { row: number; col: number } | null
    oldThird: { row: number; col: number } | null
    after: { row: number; col: number } | null
  },
  cols: number,
  assertionType: AssertionType,
): ProbeCallbackResult {
  const response = JSON.stringify({ cols, ...positions })
  const { oldFirst, oldSecond, oldThird, after } = positions
  if (!oldFirst || !oldSecond || !oldThird || !after) {
    // Library callers construct every position; only the cursor-reply path can be missing.
    return {
      response,
      ...replyFailure("no parsable cursor position reply; the public projection returned null and retained no bytes"),
    }
  }
  if (
    oldFirst.row !== 1 ||
    oldFirst.col !== 9 ||
    oldSecond.row !== 1 ||
    oldSecond.col !== 17 ||
    oldThird.row !== 1 ||
    oldThird.col !== 25
  ) {
    return {
      pass: false,
      response,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType,
        note: "Could not establish owned tab stops at columns 9, 17 and 25",
      },
    }
  }
  const pass = after.row === 1 && after.col === cols
  // A Tab that stays in column 1 found no stop at all: that is no old stop left standing.
  const failedClear = after.row === 1 && [9, 17, 25].includes(after.col)
  return {
    pass,
    response,
    observation: {
      outcome: pass ? "supported" : failedClear ? "unsupported" : "inconclusive",
      ...(pass || failedClear
        ? {}
        : {
            reason: "insufficient-evidence" as const,
            note: `After clearing all tab stops, Tab stopped at row ${after.row}, column ${after.col}: neither an old stop nor the right margin`,
          }),
      assertionType,
    },
    ...(pass || failedClear
      ? {
          assertions: [
            {
              assertionType: assertionType,
              kind: pass ? ("positive" as const) : ("negative" as const),
              expected: "After clearing old stops at columns 9, 17 and 25, tab reaches the right margin",
              observed: response,
            },
          ],
        }
      : {}),
  }
}

function tabPositionResult(
  position: { row: number; col: number },
  expectedCol: number,
  assertionType: AssertionType,
  reading: DecidedOn,
): ProbeCallbackResult {
  const response = JSON.stringify(position)
  const pass = position.row === 1 && position.col === expectedCol
  return {
    pass,
    response,
    observation: { outcome: pass ? "supported" : "unsupported", assertionType },
    assertions: [
      {
        assertionType: assertionType,
        kind: pass ? "positive" : "negative",
        expected: `row 1, col ${expectedCol}`,
        observed: response,
        [DECIDED_ON]: reading,
      },
    ],
  }
}

/**
 * CHT and CBT move between the two stops of the fixture. Where a plain Tab from column 1 does not stop at both, the
 * stops may be missing and not the command, so its No becomes open. A Yes stopped there and needs no such check.
 */
function onlyWithStops(result: ProbeCallbackResult, ...tabs: (CursorPosition | null)[]): ProbeCallbackResult {
  if (tabs.every((at, index) => at?.row === 1 && at.col === [9, 17][index])) return result
  return {
    pass: false,
    response: JSON.stringify({ moved: result.response, tabs }),
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: result.observation!.assertionType,
      note: "A plain Tab was not seen to stop at columns 9 and 17 either, so the stops may be missing and not this command",
    },
  }
}

function checkStops(ctx: LibProbeSource, result: ProbeCallbackResult): ProbeCallbackResult {
  if (result.pass) return result
  const tab = (write: string) => {
    ctx.feed(write)
    const { x, y } = ctx.getCursor()
    return { row: y + 1, col: x + 1 }
  }
  return onlyWithStops(result, tab("\x1b[1;1H\t"), tab("\t"))
}

async function checkAppStops(ctx: TermProbeSource, result: ProbeCallbackResult): Promise<ProbeCallbackResult> {
  if (result.pass) return result
  const tab = async (write: string) => {
    ctx.write(write)
    return ctx.queryCursorPosition()
  }
  return onlyWithStops(result, await tab("\x1b[1;1H\t"), await tab("\t"))
}

/** Exact declared-width samples measured by the shared termless emoji-width helper. */
type DeclaredWidthSample = {
  /** The declared sample, written verbatim after setup qualification. */
  sample: string
  /** Worst-case columns the sample's scalars may occupy when the terminal does not combine them. */
  maxColumns: number
  /**
   * A base that must take one column on its own before the sample decides (#38772, @cpo/term 448f3c70): a selector's
   * effect shows only on a base that is narrow alone, so a base already drawn wide leaves the sample undecided.
   */
  narrowBase?: string
  /**
   * The sample must be one glyph in one cell, the next column its spacer (#38772): a parser that keeps each scalar in
   * its own one-column cell advances the same two columns with no flag and no widening.
   */
  oneCell?: boolean
  /**
   * WezTerm keeps its Unicode 14 width behind its own OSC 1337;UnicodeVersion setting rather than DECSET 2027:
   * after the mode-2027 attempt misses, the same sample is measured once more with that switch on, on the
   * WezTerm engine only.
   */
  unicodeVersionSwitch?: boolean
}

/** Why an app's flag row is not graded (#38772, @cpo/term 448f3c70). */
const FLAGS_NEED_SCREENSHOT =
  "Flag drawing needs a screenshot route: a cursor advance of two cannot tell one flag from two narrow letters"

function parseHexRgb(hex: string | undefined): readonly [number, number, number] | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "")
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : undefined
}

/** True only when a captured emoji crop carries genuinely chromatic (non-grayscale) foreground pixels (#34529 Piece 86 B). */
function hasColorEmojiPixels(rendering: ObservationFrame["rendering"]): boolean {
  if (!rendering || rendering.inkCount <= 0) return false
  const bg = parseHexRgb(rendering.background) ?? [0, 0, 0]
  if (rendering.rgb && rendering.rgb.length >= 3) {
    let chromatic = 0
    for (let i = 0; i + 2 < rendering.rgb.length; i += 3) {
      const r = rendering.rgb[i]!
      const g = rendering.rgb[i + 1]!
      const b = rendering.rgb[i + 2]!
      if (Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 40) continue
      if (Math.max(r, g, b) - Math.min(r, g, b) >= 40) chromatic++
    }
    return chromatic >= 4 && chromatic * 10 >= rendering.inkCount
  }
  const ink = parseHexRgb(rendering.inkColour)
  return ink !== undefined && Math.max(...ink) - Math.min(...ink) >= 40
}

/** Two flags share their first scalar. Separate letters keep the same first cell
 * when the second is overwritten. One double-width drawing clears both cells.
 * Compare both halves in the same frame so a missing glyph cannot pass by width. */
async function flagDrawing(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const capture = ctx.capture
  const geometry = ctx.captureGeometry?.geometry
  if (!capture || !geometry || ctx.captureKind === "text-cells") return notTestedResult(FLAGS_NEED_SCREENSHOT, {})
  const refusal = tooSmall(ctx, 4, 10) ?? (await utf8DecodingRefusal(ctx, "text.wide.emoji-flags"))
  if (refusal) return refusal
  const frames: ObservationFrame[] = []
  const row2Frames: ObservationFrame[] = []
  const cells = { top: 2, left: 3, bottom: 2, right: 3 }
  const controlCells = { ...cells, left: 4, right: 4 }
  const emojiCells = { top: 3, left: 3, bottom: 3, right: 4 }
  const shot = async (label: string, role: ObservationFrame["role"]) => {
    const frame = await capture({ label, role, cells, controlCells, pixelGeometry: geometry })
    frames.push(frame)
    row2Frames.push(frame)
    return { left: frame.regionDigest, right: frame.controlRegionDigest, ref: frame.ref }
  }
  const home = "\x1b[2;3H"
  const draw = async (label: string, text: string, role: ObservationFrame["role"]) => {
    ctx.write(home + "    " + home + text)
    const cursor = await ctx.queryCursorPosition()
    const before = await shot(label, role)
    ctx.write("\x1b[2;4H ")
    const after = await shot(label + ", column two overwritten", role)
    return { cursor, before, after }
  }
  const lone = async (label: string, text: string) => {
    ctx.write(home + "    " + home + text)
    return shot(label, "control")
  }
  beginCaptureLifecycle(ctx)
  try {
    ctx.write("\x1b[3;3H    ")
    const emojiBlankFrame = await capture({
      label: "Empty color emoji control",
      role: "control",
      cells: emojiCells,
      pixelGeometry: geometry,
    })
    ctx.write("\x1b[3;3H    \x1b[3;3H\u{1F600}")
    const emojiFrame = await capture({
      label: "Color emoji control",
      role: "control",
      cells: emojiCells,
      pixelGeometry: geometry,
    })
    frames.push(emojiBlankFrame, emojiFrame)
    ctx.write(home + "    ")
    const blank = await shot("Empty pair", "control")
    const firstLetter = await lone("First letter", "A ")
    // Don't check the cursor for the lone U: in the Windows console it is two columns wide (#34529 Piece 19).
    const loneU = await lone("First regional indicator", "\u{1F1FA} ")
    // Verify that the second regional indicator alone does not reach left into column 1 (guards the shaped branch).
    const loneS = await lone("Second regional indicator S", " \u{1F1F8}")
    const loneA = await lone("Second regional indicator A", " \u{1F1E6}")
    const letters = await draw("Two letters", "AB", "control")
    const wide = await draw("Wide character", "中", "control")
    const us = await draw("US flag", "\u{1F1FA}\u{1F1F8}", "target")
    const ua = await draw("UA flag", "\u{1F1FA}\u{1F1E6}", "target")
    const colorEmojiDrawn =
      emojiFrame.regionDigest !== undefined &&
      emojiBlankFrame.regionDigest !== undefined &&
      emojiFrame.regionDigest !== emojiBlankFrame.regionDigest
    const colorEmojiInColor = colorEmojiDrawn && hasColorEmojiPixels(emojiFrame.rendering)
    const colorEmojiControl = {
      blankRef: emojiBlankFrame.ref,
      ref: emojiFrame.ref,
      drawn: colorEmojiDrawn,
      inColor: colorEmojiInColor,
      ...(ctx.emojiFont ? { font: ctx.emojiFont } : {}),
    }
    const evidence = { blank, firstLetter, loneU, loneS, loneA, letters, wide, us, ua, colorEmojiControl }
    const open = (reason: string) => notTestedResult(reason, evidence)
    const origin = row2Frames[0]?.regionRectangle
    const sameCell = (rect: ObservationFrame["regionRectangle"], offset: number) =>
      origin &&
      rect &&
      rect.y === origin.y &&
      rect.x === origin.x + offset &&
      rect.width === geometry.cellWidth &&
      rect.height === geometry.cellHeight
    const sameEmojiRect = (rect: ObservationFrame["regionRectangle"]) =>
      origin &&
      rect &&
      rect.y === origin.y + geometry.cellHeight &&
      rect.x === origin.x &&
      rect.width === geometry.cellWidth * 2 &&
      rect.height === geometry.cellHeight
    if (
      !row2Frames.every(
        (f) =>
          f.regionDigest &&
          f.controlRegionDigest &&
          sameCell(f.regionRectangle, 0) &&
          sameCell(f.controlRegionRectangle, geometry.cellWidth),
      ) ||
      !sameEmojiRect(emojiBlankFrame.regionRectangle) ||
      !sameEmojiRect(emojiFrame.regionRectangle)
    )
      return open("The flag comparison needs the same two measured cell rectangles throughout")
    const visibleStart = (pair: typeof letters) =>
      pair.cursor?.row === 2 && pair.cursor.col === 5 && pair.before.left !== blank.left
    const visiblePair = (pair: typeof letters) => visibleStart(pair) && pair.before.right !== blank.right
    const cleared = (pair: typeof letters) => pair.after.left === blank.left && pair.after.right === blank.right
    const matchesSingle = (pair: typeof letters, single: typeof blank) =>
      single.left !== blank.left &&
      pair.after.left === single.left &&
      pair.after.right === single.right &&
      pair.after.right !== pair.before.right
    const splitLetters = letters.after.left === letters.before.left && matchesSingle(letters, firstLetter)
    // The wide character is one character when its first half disappears although only the second column was
    // overwritten. Its second half may be empty before that: without a Chinese font, Ghostty on Linux draws a narrow "?".
    // Comparing "AB" after overwrite against a fresh "A " tolerates 0 pixels of error while handling 1 px font overhang
    // from "A" into the empty second cell (Menlo on macOS iTerm2/Terminal.app, run 52887884103).
    if (!visiblePair(letters) || !splitLetters || !visibleStart(wide) || !cleared(wide))
      return open("Overwriting the second column did not distinguish two letters from a wide character")
    // Four columns, and both flags begin with the same picture: their shared first letter stands there by itself
    // (classic Windows console, run 52824498125). The wide character took two columns on the same question. One flag
    // drawn over four columns would begin differently for two countries, and stays open. The second column says nothing:
    // there, the A of the UA flag reaches one pixel into it from the third.
    const fourColumns =
      [us, ua].every(({ cursor, before }) => cursor?.row === 2 && cursor.col === 7 && before.left !== blank.left) &&
      us.before.left === ua.before.left
    if (!fourColumns && (!visiblePair(us) || !visiblePair(ua) || us.before.right === ua.before.right))
      return open("Two distinct flag drawings spanning two columns were not visible")
    const joined = cleared(us) && cleared(ua) && us.before.left !== ua.before.left
    const secondStaysRight =
      loneS.left === blank.left &&
      loneS.right !== blank.right &&
      loneA.left === blank.left &&
      loneA.right !== blank.right
    // Terminal.app on macOS draws each flag as one drawing across two columns (distinct left halves, neither equal to
    // the lone U before, and neither second letter leaking left into col 1), while storing two separate 1-column cells
    // so overwriting col 2 leaves the lone U in both cells.
    const shaped =
      !fourColumns &&
      secondStaysRight &&
      us.before.left !== ua.before.left &&
      us.before.left !== loneU.left &&
      ua.before.left !== loneU.left &&
      matchesSingle(us, loneU) &&
      matchesSingle(ua, loneU)
    const splitFlag = (pair: typeof letters) => pair.after.left === pair.before.left && matchesSingle(pair, loneU)
    const separate = fourColumns || (splitFlag(us) && splitFlag(ua) && us.before.left === ua.before.left)
    const supported = joined || shaped
    if (!supported && !separate) return open("The two flag drawings did not agree on a single or split character")
    if (!supported && !colorEmojiInColor) {
      return open("The color emoji control (U+1F600) was not drawn in color, so split flags stay open")
    }
    const response = JSON.stringify(evidence)
    return {
      pass: supported,
      response,
      observation: {
        outcome: supported ? "supported" : "unsupported",
        assertionType: "screenshot",
        frames,
        screenshotRef: us.before.ref,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: supported ? "positive" : "negative",
          expected: shaped
            ? "Each flag is one drawing across two columns. Overwriting its second column leaves the first letter."
            : "Each flag is a single drawing across two columns. Overwriting its second column clears both.",
          observed: response,
        },
      ],
    }
  } finally {
    endCaptureLifecycle(ctx)
  }
}

/** Why a sample whose base is already wide alone proves nothing about the selector after it. */
const WIDE_BASE_REASON =
  "Bare base control: the base alone is not one column, so the sample's width cannot show the selector"

/**
 * WezTerm keeps its Unicode 14 width behind this OSC 1337 setting, so the app arm pushes the version it found,
 * tries the sample under 14, and pops it back: the run leaves the terminal's width rules as it met them.
 */
const WEZTERM_UNICODE_PUSH = "\x1b]1337;UnicodeVersion=push\x07"
const WEZTERM_UNICODE_14 = "\x1b]1337;UnicodeVersion=14\x07"
const WEZTERM_UNICODE_POP = "\x1b]1337;UnicodeVersion=pop\x07"

/** A lone UTF-16 surrogate half means the scalar was split rather than decoded faithfully. */
function isLoneSurrogate(value: string): boolean {
  if (value.length !== 1) return false
  const code = value.charCodeAt(0)
  return code >= 0xd800 && code <= 0xdfff
}

/**
 * Measure a declared-width emoji sample from the headless parser grid without trusting the sample's
 * expected two-column offset. Setup, readout and the sentinel are each qualified independently:
 * distinct ASCII calibration proves cells and cursor move together, a supplementary-plane control
 * proves scalars survive encoding, and the width is taken from wherever the unique ASCII sentinel
 * actually landed. A genuinely different measured width therefore concludes unsupported instead of
 * being discarded as insufficient evidence, while constant/stale/wrapped/ambiguous readbacks stay
 * inconclusive. Width two is claimed only for the declared sample, never for a rendered glyph.
 */
function emojiWidthResult(
  ctx: LibProbeSource,
  { sample, maxColumns, narrowBase, oneCell, unicodeVersionSwitch }: DeclaredWidthSample,
): ProbeCallbackResult {
  const expected = "Declared-width sample occupies two parser columns after qualified setup"
  const home = "\x1b[1;1H\x1b[2K"
  const marker = "X"
  const supplementary = "\u{1F30D}"
  const required = maxColumns + 2
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < required) {
    return {
      pass: false,
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: `Emoji width fixture needs at least ${required} columns to place the sample and sentinel without wrapping; measured ${ctx.cols}`,
        },
      ],
    }
  }
  try {
    // 1. Readout qualification: distinct ASCII, exact advance, then erased home.
    ctx.feed(home)
    ctx.feed("ABX")
    const calibration = [ctx.getCell(0, 0).char, ctx.getCell(0, 1).char, ctx.getCell(0, 2).char]
    const calibrationCursor = ctx.getCursor()
    ctx.feed(home)
    const erased = Array.from({ length: required }, (_, col) => ctx.getCell(0, col).char)
    const homeCursor = ctx.getCursor()
    const readoutQualified =
      calibration[0] === "A" &&
      calibration[1] === "B" &&
      calibration[2] === "X" &&
      calibrationCursor.y === 0 &&
      calibrationCursor.x === 3 &&
      erased.every(isBlank) &&
      homeCursor.y === 0 &&
      homeCursor.x === 0
    if (!readoutQualified) {
      return parserStateResult(
        null,
        expected,
        { calibration, calibrationCursor, erased, homeCursor },
        "ASCII calibration, erase or home readout was not coherent; cells or cursor are constant, stale or unqualified",
      )
    }

    // 2. Supplementary-plane control: a faithful scalar and the sentinel must both survive encoding.
    ctx.feed(supplementary + marker)
    const control = Array.from({ length: 4 }, (_, col) => ctx.getCell(0, col).char)
    const controlCursor = ctx.getCursor()
    const controlIndex = control.indexOf(marker)
    const controlTarget = controlIndex < 0 ? control : control.slice(0, controlIndex)
    const controlQualified =
      controlIndex >= 1 &&
      controlCursor.y === 0 &&
      controlCursor.x === controlIndex + 1 &&
      controlTarget.some((char) => char !== "" && !isLoneSurrogate(char)) &&
      !controlTarget.some(isLoneSurrogate)
    // #41761 (@cto 5d781149 Q2a): calibration passed, so a sentinel at home with the scalar gone is a measured drop.
    // probe-todo stays for "can't tell"; an engine that drops a supplementary-plane scalar draws no emoji at all.
    if (controlIndex === 0 && controlCursor.y === 0 && controlCursor.x === 1) {
      return decidedOn(
        { sent: supplementary + marker, read: controlCursor },
        parserStateResult(
          false,
          expected,
          { control, controlCursor, controlIndex },
          "The engine dropped the supplementary-plane scalar after ASCII calibration passed, so no emoji was drawn",
        ),
      )
    }
    if (!controlQualified) {
      return parserStateResult(
        null,
        expected,
        { control, controlCursor, controlIndex },
        controlTarget.some(isLoneSurrogate)
          ? "Supplementary-plane control exposed lone surrogate halves, so scalar encoding is ambiguous"
          : "Supplementary-plane control did not expose a faithful scalar with the sentinel surviving",
      )
    }
    ctx.feed(home)

    // 2b. Narrow-base control: the base alone, then the sentinel, which must land in the very next column.
    if (narrowBase !== undefined) {
      ctx.feed(narrowBase + marker)
      const base = Array.from({ length: 3 }, (_, col) => ctx.getCell(0, col).char)
      const baseCursor = ctx.getCursor()
      ctx.feed(home)
      if (base[1] !== marker || baseCursor.y !== 0 || baseCursor.x !== 2) {
        return parserStateResult(null, expected, { narrowBase, base, baseCursor }, WIDE_BASE_REASON)
      }
    }

    // 3. Target: exact sample plus unique sentinel, located wherever it actually landed. The default mode is measured
    // first; a miss tries DECSET 2027 only when the terminal knows the mode (@45557, @cpo/term ef7ef92c).
    const states: object[] = []
    let lastState: object = {}
    const attempt = (): GraphemeAttempt<{ width: number; wide: boolean; split: boolean; cell: object }> => {
      ctx.feed(home)
      const cursorBefore = ctx.getCursor()
      ctx.feed(sample + marker)
      const row = Array.from({ length: ctx.cols }, (_, col) => ctx.getCell(0, col).char)
      const cursorAfter = ctx.getCursor()
      const markerColumns: number[] = []
      for (let col = 0; col < row.length; col += 1) if (row[col] === marker) markerColumns.push(col)
      const state = { sample, cursorBefore, cursorAfter, row, markerColumns }
      lastState = state
      const [markerColumn, ...duplicateColumns] = markerColumns
      if (markerColumn === undefined) return { unmeasured: "Sentinel marker was not exposed after the sample" }
      if (duplicateColumns.length > 0) {
        return { unmeasured: "Sentinel marker was duplicated; target advance cannot be attributed" }
      }
      if (cursorBefore.x !== 0 || cursorBefore.y !== 0) {
        return { unmeasured: "Home before the target was not measured" }
      }
      if (cursorAfter.y !== 0 || cursorAfter.x >= ctx.cols) {
        return { unmeasured: "Sample plus sentinel wrapped the row; width is not measurable in this geometry" }
      }
      const target = row.slice(0, markerColumn)
      if (target.some(isLoneSurrogate)) {
        return { unmeasured: "Sample cells exposed lone surrogate halves, so target encoding is ambiguous" }
      }
      if (ctx.getCell(0, markerColumn).wide || cursorAfter.x !== markerColumn + 1) {
        return { unmeasured: "Sentinel cursor or cell disagreed; the marker is not a validated one-column glyph" }
      }
      const width = markerColumn
      const cell = ctx.getCell(0, 0)
      const { wide } = cell
      const measured = { ...state, width, wide }
      states.push(measured)
      // #41761 (@cto 5d781149 Q1): two one-column cells never pass as one two-column grapheme, on any engine.
      const split = oneCell === true && width === 2 && !isBlank(target[1] ?? "")
      return { reading: { width, wide, split, cell } }
    }
    const passed = (reading: { width: number; wide: boolean; split: boolean }) =>
      reading.width === 2 && !reading.split && reading.wide
    let outcome = measureUnderGraphemeMode(ctx, attempt, passed)
    let qualifier = outcome.kind === "passed" && outcome.retried ? graphemeModeQualifier.text : undefined
    // WezTerm's width follows its own Unicode version switch, so after the DECSET 2027
    // attempt misses, the same sample is measured once more with OSC 1337;UnicodeVersion=14 in the same run.
    if (outcome.kind === "failed" && unicodeVersionSwitch === true && ctx.backendName === "wezterm") {
      const decrpm = outcome.decrpm
      ctx.feed("\x1b]1337;UnicodeVersion=14\x07")
      const third = attempt()
      if ("unmeasured" in third) {
        outcome = {
          kind: "unmeasured",
          why: `the try under OSC 1337;UnicodeVersion=14 could not be measured: ${third.unmeasured}`,
          decrpm,
        }
        qualifier = undefined
      } else if (passed(third.reading)) {
        outcome = { kind: "passed", reading: third.reading, retried: true, decrpm }
        qualifier = graphemeModeQualifier.weztermUnicodeVersion
      } else {
        outcome = {
          kind: "failed",
          reading: third.reading,
          retried: true,
          decrpm,
          why: `${outcome.why}; the sample still did not join with OSC 1337;UnicodeVersion=14`,
        }
        qualifier = undefined
      }
    }
    const response = {
      default: states[0],
      ...(states[1] === undefined ? {} : { withMode: states[1] }),
      ...(states[2] === undefined ? {} : { withUnicodeVersion: states[2] }),
      ...(outcome.decrpm === null ? {} : { decrpm: outcome.decrpm }),
    }
    if (outcome.kind === "unmeasured") {
      return parserStateResult(null, expected, { ...lastState, ...response }, outcome.why)
    }
    const reading = outcome.reading
    const miss = reading.split
      ? "The sample split into one-column cells, each scalar in its own cell, so no two-column glyph was drawn"
      : reading.width === 2 && !reading.wide
        ? "The sample filled two columns as one-column cells, not one wide cell, so no two-column glyph was drawn"
        : "Declared sample measured a width other than two parser columns"
    const pass = outcome.kind === "passed"
    return decidedOn(
      { sent: sample + marker, read: reading.cell },
      parserStateResult(pass, expected, response, pass ? qualifier : `${miss}; ${outcome.why}`),
    )
  } finally {
    ctx.feed(home)
  }
}

export const textProbes: ProbeDefinition[] = [
  ...regionReadbackProbes(textReadbackRows),

  {
    ...probe(
      "text.basic",
      (ctx) => {
        ctx.feed("\x1b[2J\x1b[H")
        const before = ctx.getText()
        ctx.feed("Hello")
        const after = ctx.getText()
        return parserStateResult(
          before.includes("Hello") ? null : after.includes("Hello"),
          "Hello appears after a measured empty control",
          { before, after },
          before.includes("Hello") ? "Control already contained Hello" : undefined,
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 6)
        if (refusal) return refusal
        ctx.write("\x1b[1;1H\x1b[2K") // clear line, move to 1;1
        const before = await ctx.queryCursorPosition()
        if (!before) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
          }
        }
        if (before.row !== 1 || before.col !== 1) {
          return {
            pass: false,
            response: JSON.stringify({ before }),
            tests: [
              {
                id: "criterion",
                status: "probe-invalid",
                reason: `fixture not qualified: home 1;1, got ${before.row};${before.col}`,
              },
            ],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: `fixture not qualified: home 1;1, got ${before.row};${before.col}`,
            },
          }
        }
        ctx.write("Hello")
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
          }
        }
        const pass = pos.row === 1 && pos.col === 6
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "writing Hello advances the cursor five columns to row 1, column 6",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.newline",
      (ctx) => {
        ctx.feed("\x1b[2J\x1b[H")
        const before = [ctx.getCell(activeScreenRow(ctx, 0), 0), ctx.getCell(activeScreenRow(ctx, 1), 0)]
        ctx.feed("A\r\nB")
        const first = ctx.getCell(activeScreenRow(ctx, 0), 0)
        const second = ctx.getCell(activeScreenRow(ctx, 1), 0)
        const ready = before.every((cell) => isBlank(cell.char))
        return parserStateResult(
          ready ? first.char === "A" && second.char === "B" : null,
          "CRLF places B below A",
          { before, first, second },
          ready ? undefined : "Control cells were not blank",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 4, 5)
        if (refusal) return refusal
        ctx.write("\x1b[3;5H") // move to row 3, col 5
        const before = await ctx.queryCursorPosition()
        ctx.write("\n") // LF
        const pos = await ctx.queryCursorPosition()
        if (!before || !pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 3 || before.col !== 5) {
          return {
            pass: false,
            response: JSON.stringify({ before, pos }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Could not establish starting cursor position",
            },
          }
        }
        // LNM or TTY output processing may also return to column 1. The
        // feature claim is vertical movement; retain the column as evidence.
        const pass = pos.row === 4
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: {
            outcome: pass ? "supported" : "unsupported",
            assertionType: "query_reply",
            ...(pos.col !== 5 && {
              note: `Column changed from 5 to ${pos.col}; this probe does not distinguish terminal newline mode from TTY output processing`,
            }),
          },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "LF advances from row 3 to row 4",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.wrap",
      (ctx) => {
        if (!validSize(ctx.cols, 2) || !validSize(ctx.getScrollback().screenLines, 2)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "insufficient-evidence" }],
          }
        }
        ctx.feed("\x1b[2J\x1b[H")
        const before = [ctx.getCell(activeScreenRow(ctx, 0), ctx.cols - 1), ctx.getCell(activeScreenRow(ctx, 1), 0)]
        ctx.feed("X".repeat(ctx.cols + 1))
        const last = ctx.getCell(activeScreenRow(ctx, 0), ctx.cols - 1)
        const next = ctx.getCell(activeScreenRow(ctx, 1), 0)
        const ready = before.every((cell) => isBlank(cell.char))
        return parserStateResult(
          ready ? last.char === "X" && next.char === "X" : null,
          "The next X wraps to the measured second row",
          { cols: ctx.cols, before, last, next },
          ready ? undefined : "Control cells were not blank",
        )
      },
      async (ctx) => {
        const cols = ctx.cols
        if (!validSize(ctx.rows, 2) || !validSize(cols, 2)) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Wrap fixture needs at least 2x2, measured ${ctx.rows}x${cols}`,
              },
            ],
          }
        }
        const decawm = await ctx.queryMode(DECAWM_MODE)
        if (decawm === null || decawm === "unknown") return controlledWrapEffect(ctx, decawm === "unknown" ? 0 : null)
        if (decawm !== "set") {
          return {
            pass: false,
            response: JSON.stringify({ cols, decawm }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: `DECAWM measured ${decawm}; right-margin wrap not qualified`,
            },
          }
        }
        ctx.write("\x1b[1;1H")
        const home = await ctx.queryCursorPosition()
        if (!home) {
          return {
            pass: false,
            response: JSON.stringify({ cols, decawm }),
            tests: [{ id: "criterion", status: "probe-todo", reason: "no cursor-position readback" }],
          }
        }
        if (home.row !== 1 || home.col !== 1) {
          return {
            pass: false,
            response: JSON.stringify({ cols, decawm, home }),
            tests: [
              {
                id: "criterion",
                status: "probe-invalid",
                reason: `fixture not qualified: home 1;1, got ${home.row};${home.col}`,
              },
            ],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: `fixture not qualified: home 1;1, got ${home.row};${home.col}`,
            },
          }
        }
        ctx.write("\x1b[1;1H\x1b[2K")
        ctx.write("W".repeat(cols - 1))
        const control = await ctx.queryCursorPosition()
        if (!control) {
          return {
            response: JSON.stringify({ cols, decawm, home }),
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        if (control.row !== 1 || control.col !== cols) {
          return {
            pass: false,
            response: JSON.stringify({ cols, decawm, home, control }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Control did not leave the cursor at the right margin; wrap not qualified",
            },
          }
        }
        ctx.write("\x1b[1;1H\x1b[2K")
        ctx.write("W".repeat(cols) + "X")
        const target = await ctx.queryCursorPosition()
        if (!target) {
          return {
            response: JSON.stringify({ cols, decawm, home, control }),
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        const pass = target.row === 2 && target.col === 2
        return {
          pass,
          response: JSON.stringify({ cols, decawm, home, control, target }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: `wrap after ${cols} columns lands the cursor at row 2, column 2`,
              observed: JSON.stringify({ home, control, target }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    termNeedsDisposable: true,
  },

  {
    ...probe(
      "text.tab",
      (ctx) => {
        if (!validSize(ctx.cols, 9)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "insufficient-evidence" }],
          }
        }
        try {
          // Column 6, as the app arm and text.hts: column 9 is also the first default stop, so a library that
          // ignores both "clear all stops" and "set a stop" passed there (vt100 Rust 0.16.2, #44175).
          ctx.feed("\x1b[3g\x1b[1;6H\x1bH\x1b[1;1H\tX")
          const cell = ctx.getCell(0, 5)
          return parserStateResult(cell.char === "X", "HT moves X to the owned stop at column 6", { cell })
        } finally {
          restoreDefaultTabs(ctx.feed, ctx.cols)
        }
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 9)
        if (refusal) return refusal
        try {
          ctx.write("\x1b[3g\x1b[1;1H")
          const home = await ctx.queryCursorPosition()
          ctx.write("\x1b[1;9H\x1bH\x1b[1;1H")
          ctx.write("\t")
          const comparison = await ctx.queryCursorPosition()
          ctx.write("\x1b[1;6H\x1bH\x1b[1;1H")
          ctx.write("\t")
          const owned = await ctx.queryCursorPosition()
          return tabCombinedResult(home, comparison, owned, ctx.cols, "\t")
        } finally {
          restoreDefaultTabs(ctx.write, ctx.cols)
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.wide.emoji",
      (ctx) => {
        ctx.feed("AA")
        const ascii = [ctx.getCell(0, 0), ctx.getCell(0, 1)]
        const asciiCursor = ctx.getCursor()
        ctx.feed("\x1b[1;1H\x1b[2K")
        ctx.feed("\u{1f389}")
        const cell = ctx.getCell(0, 0)
        const cursor = ctx.getCursor()
        const asciiReady = ascii[0]?.char === "A" && ascii[1]?.char === "A"
        // The cursor must be seen to advance over AA, so "stayed home" below is a reading, not a constant (#43032 review).
        const cursorMeasured = asciiCursor.x === 2 && asciiCursor.y === 0
        const ready = asciiReady && cell.char === "🎉"
        // #43032 (@cto 2df3fe09): calibration passed, no cell was written and the cursor stayed home, so the engine
        // dropped the scalar: a measured Unsupported. A scalar drawn at width 1 keeps the width verdict above.
        const dropped = !ready && asciiReady && cursorMeasured && isBlank(cell.char) && cursor.x === 0 && cursor.y === 0
        return parserStateResult(
          ready ? cell.wide === true : dropped ? false : null,
          "Emoji occupies a wide parser cell",
          { ascii, asciiCursor, cell, cursor },
          ready
            ? undefined
            : dropped
              ? "The engine dropped the emoji scalar after ASCII calibration passed: no cell was written and the cursor stayed home"
              : "ASCII control or emoji cell was not exposed",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 3)
        if (refusal) return refusal
        const decoding = await utf8DecodingRefusal(ctx, "text.wide.emoji")
        if (decoding) return decoding
        const ascii = await ctx.measureRenderedWidth("AA")
        const width = await ctx.measureRenderedWidth("\u{1f389}")
        if (typeof ascii !== "number") {
          return renderedWidthFailure(ascii, "text.wide.emoji", "ASCII", JSON.stringify({ ascii, width }))
        }
        if (ascii !== 2) {
          const reason = `ASCII width control: expected 2, got ${ascii}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "text.wide.emoji", "sample", JSON.stringify({ ascii, width }))
        }
        const pass = width === 2
        return {
          pass,
          response: JSON.stringify({ ascii, width }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "🎉 occupies two columns after ASCII calibration",
              observed: JSON.stringify({ ascii, width }),
              [DECIDED_ON]: { sent: "\u{1f389}", read: width },
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.wide.cjk",
      (ctx) => {
        ctx.feed("AA")
        const ascii = [ctx.getCell(0, 0), ctx.getCell(0, 1)]
        const asciiCursor = ctx.getCursor()
        ctx.feed("\x1b[1;1H\x1b[2K")
        ctx.feed("\u4e2d")
        const cell = ctx.getCell(0, 0)
        const cursor = ctx.getCursor()
        const asciiReady = ascii[0]?.char === "A" && ascii[1]?.char === "A"
        // The cursor must be seen to advance over AA, so "stayed home" below is a reading, not a constant (#43032 review).
        const cursorMeasured = asciiCursor.x === 2 && asciiCursor.y === 0
        const ready = asciiReady && cell.char === "中"
        // #43032 (@cto 2df3fe09): calibration passed, no cell was written and the cursor stayed home, so the engine
        // dropped the scalar: a measured Unsupported. A scalar drawn at width 1 keeps the width verdict above.
        const dropped = !ready && asciiReady && cursorMeasured && isBlank(cell.char) && cursor.x === 0 && cursor.y === 0
        return parserStateResult(
          ready ? cell.wide === true : dropped ? false : null,
          "CJK sample occupies a wide parser cell",
          { ascii, asciiCursor, cell, cursor },
          ready
            ? undefined
            : dropped
              ? "The engine dropped the CJK scalar after ASCII calibration passed: no cell was written and the cursor stayed home"
              : "ASCII control or CJK cell was not exposed",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 3)
        if (refusal) return refusal
        const decoding = await utf8DecodingRefusal(ctx, "text.wide.cjk")
        if (decoding) return decoding
        const ascii = await ctx.measureRenderedWidth("AA")
        const width = await ctx.measureRenderedWidth("\u4e2d")
        if (typeof ascii !== "number") {
          return renderedWidthFailure(ascii, "text.wide.cjk", "ASCII", JSON.stringify({ ascii, width }))
        }
        if (ascii !== 2) {
          const reason = `ASCII width control: expected 2, got ${ascii}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "text.wide.cjk", "sample", JSON.stringify({ ascii, width }))
        }
        const pass = width === 2
        return {
          pass,
          response: JSON.stringify({ ascii, width }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "中 occupies two columns after ASCII calibration",
              observed: JSON.stringify({ ascii, width }),
              [DECIDED_ON]: { sent: "\u4e2d", read: width },
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.cr",
      (ctx) => {
        ctx.feed("AB")
        const before = [ctx.getCell(0, 0), ctx.getCell(0, 1)]
        ctx.feed("\rC")
        const first = ctx.getCell(0, 0)
        const second = ctx.getCell(0, 1)
        const ready = before[0]?.char === "A" && before[1]?.char === "B"
        return parserStateResult(
          ready ? first.char === "C" && second.char === "B" : null,
          "CR returns C to the first column while B remains",
          { before, first, second },
          ready ? undefined : "AB control was not measured",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 3)
        if (refusal) return refusal
        ctx.write("\x1b[1;1H\x1b[2K")
        ctx.write("AB")
        const before = await ctx.queryCursorPosition()
        ctx.write("\r") // CR
        const pos = await ctx.queryCursorPosition()
        if (!before || !pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 1 || before.col !== 3) {
          return {
            pass: false,
            response: JSON.stringify({ before, pos }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Could not establish cursor at 1;3 before CR",
            },
          }
        }
        const pass = pos.row === 1 && pos.col === 1
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "CR moves cursor from 1;3 to 1;1",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.backspace",
      (ctx) => {
        ctx.feed("AB")
        const before = [ctx.getCell(0, 0), ctx.getCell(0, 1)]
        ctx.feed("\x08C")
        const first = ctx.getCell(0, 0)
        const second = ctx.getCell(0, 1)
        const ready = before[0]?.char === "A" && before[1]?.char === "B"
        return parserStateResult(
          ready ? first.char === "A" && second.char === "C" : null,
          "Backspace lets C overwrite B while A remains",
          { before, first, second },
          ready ? undefined : "AB control was not measured",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 5)
        if (refusal) return refusal
        ctx.write("\x1b[1;5H") // Move to col 5
        const before = await ctx.queryCursorPosition()
        ctx.write("\b") // BS
        const pos = await ctx.queryCursorPosition()
        if (!before || !pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 1 || before.col !== 5) {
          return {
            pass: false,
            response: JSON.stringify({ before, pos }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Could not establish cursor at 1;5 before BS",
            },
          }
        }
        const pass = pos.row === 1 && pos.col === 4
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "BS moves from 1;5 to 1;4",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.index",
      (ctx) => {
        ctx.feed("A")
        const before = ctx.getCursor()
        ctx.feed("\x1bD")
        const after = ctx.getCursor()
        const ready = before.y === 0 && before.x === 1
        return parserStateResult(
          ready ? after.y === 1 && after.x === 1 : null,
          "IND advances the parser cursor one row",
          { before, after },
          ready ? undefined : "Starting cursor position was not measured",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 4, 5)
        if (refusal) return refusal
        ctx.write("\x1b[3;5H") // move to row 3, col 5
        const before = await ctx.queryCursorPosition()
        ctx.write("\x1bD") // IND
        const pos = await ctx.queryCursorPosition()
        if (!before || !pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 3 || before.col !== 5) {
          return {
            pass: false,
            response: JSON.stringify({ before, pos }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Could not establish starting cursor position",
            },
          }
        }
        const pass = pos.row === 4 && pos.col === 5
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "IND advances cursor from 3;5 to 4;5",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.next-line",
      (ctx) => {
        ctx.feed("ABC")
        const before = ctx.getCursor()
        ctx.feed("\x1bE")
        const after = ctx.getCursor()
        const ready = before.y === 0 && before.x === 3
        return parserStateResult(
          ready ? after.y === 1 && after.x === 0 : null,
          "NEL advances the parser cursor to row 2 column 1",
          { before, after },
          ready ? undefined : "Starting cursor position was not measured",
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 4, 5)
        if (refusal) return refusal
        ctx.write("\x1b[3;5H") // move to row 3, col 5
        const before = await ctx.queryCursorPosition()
        ctx.write("\x1bE") // NEL
        const pos = await ctx.queryCursorPosition()
        if (!before || !pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 3 || before.col !== 5) {
          return {
            pass: false,
            response: JSON.stringify({ before, pos }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "Could not establish starting cursor position",
            },
          }
        }
        const pass = pos.row === 4 && pos.col === 1
        return {
          pass,
          response: JSON.stringify({ before, pos }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "NEL advances cursor from 3;5 to 4;1",
              observed: JSON.stringify({ before, pos }),
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.combining",
      (ctx) => {
        ctx.feed("AB")
        const ascii = [ctx.getCell(0, 0), ctx.getCell(0, 1)]
        ctx.feed("\x1b[1;1H\x1b[2K")
        ctx.feed("e\u0301X")
        const first = ctx.getCell(0, 0)
        const second = ctx.getCell(0, 1)
        const ready = ascii[0]?.char === "A" && ascii[1]?.char === "B" && first.char.includes("e")
        // #41761 (@cto 5d781149 Q2): an engine that drops the mark also keeps X next, so the accent must be kept.
        // The row text is read too: an adapter cell may expose only its first scalar (Termless libvterm's screen cell).
        const row = ctx.getText().split("\n")[0] ?? ""
        const combined = first.char.normalize("NFC").includes("\u00e9") || row.normalize("NFC").startsWith("\u00e9X")
        return parserStateResult(
          ready ? second.char === "X" && combined : null,
          "Combining accent joins e in one cell and keeps X in the next parser cell",
          { ascii, first, second, row, combined },
          !ready
            ? "ASCII control or combining sample was not measured"
            : second.char === "X" && !combined
              ? "The engine dropped the combining accent: the base cell holds e alone, so nothing combined"
              : undefined,
        )
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 3)
        if (refusal) return refusal
        // The claim compares a plainly written combining sample, so it assumes the run decodes
        // plain UTF-8: an 8-bit run paints one glyph as two bytes, not one column (#28752, #28828).
        const decoding = await utf8DecodingRefusal(ctx, "text.combining")
        if (decoding) return decoding
        const ascii = await ctx.measureRenderedWidth("A")
        const width = await ctx.measureRenderedWidth("e\u0301")
        if (typeof ascii !== "number") {
          return renderedWidthFailure(ascii, "text.combining", "ASCII", JSON.stringify({ ascii, width }))
        }
        if (ascii !== 1) {
          const reason = `ASCII width control: expected 1, got ${ascii}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "text.combining", "sample", JSON.stringify({ ascii, width }))
        }
        const pass = width === 1
        return {
          pass,
          response: JSON.stringify({ ascii, width }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "e plus accent occupies one column after ASCII calibration",
              observed: JSON.stringify({ ascii, width }),
              [DECIDED_ON]: { sent: "e\u0301", read: width },
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // HTS — set tab stop
  {
    ...probe(
      "text.hts",
      (ctx) => {
        try {
          // CUP, not CHA: vt100.js and vt220.js have no CSI 6 G, so the stop landed in the wrong column and the tab
          // ran to the right edge (#45557, LIST-C text.hts).
          ctx.feed("\x1b[3g\x1b[1;6H\x1bH\x1b[1;1H\t")
          const cursor = ctx.getCursor()
          return parserStateResult(cursor.x === 5 && cursor.y === 0, "HTS makes the tab advance to column 6", {
            cursor,
          })
        } finally {
          restoreDefaultTabs(ctx.feed, ctx.cols)
        }
      },
      async (ctx) => {
        const refusal = tooSmall(ctx, 1, 9)
        if (refusal) return refusal
        try {
          ctx.write("\x1b[3g\x1b[1;1H")
          const home = await ctx.queryCursorPosition()
          ctx.write("\x1b[1;9H\x1bH\x1b[1;1H")
          ctx.write("\t")
          const comparison = await ctx.queryCursorPosition()
          ctx.write("\x1b[1;6H\x1bH\x1b[1;1H")
          ctx.write("\t")
          const owned = await ctx.queryCursorPosition()
          return tabCombinedResult(home, comparison, owned, ctx.cols, "\x1b[1;6H\x1bH\x1b[1;1H")
        } finally {
          restoreDefaultTabs(ctx.write, ctx.cols)
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // TBC — clear tab stop
  {
    ...probe(
      "text.tbc",
      (ctx) => {
        const cols = ctx.cols
        if (!validSize(cols, 34)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-invalid", reason: "Tab fixture needs at least 34 columns" }],
          }
        }
        try {
          installTabFixture(ctx.feed)
          ctx.feed("\x1b[1;25H\x1bH\x1b[1;1H")
          ctx.feed("\t")
          const oldFirst = ctx.getCursor()
          ctx.feed("\t")
          const oldSecond = ctx.getCursor()
          ctx.feed("\t")
          const oldThird = ctx.getCursor()
          ctx.feed("\x1b[3g\x1b[1;1H\t")
          const after = ctx.getCursor()
          const position = (cursor: { x: number; y: number }) => ({ row: cursor.y + 1, col: cursor.x + 1 })
          return tabClearResult(
            {
              oldFirst: position(oldFirst),
              oldSecond: position(oldSecond),
              oldThird: position(oldThird),
              after: position(after),
            },
            cols,
            "buffer_state",
          )
        } finally {
          restoreDefaultTabs(ctx.feed, cols)
        }
      },
      async (ctx) => {
        if (!validSize(ctx.cols, 34)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Tab fixture needs at least 34 columns" }],
          }
        }
        try {
          installTabFixture(ctx.write)
          ctx.write("\x1b[1;25H\x1bH\x1b[1;1H")
          ctx.write("\t")
          const oldFirst = await ctx.queryCursorPosition()
          ctx.write("\t")
          const oldSecond = await ctx.queryCursorPosition()
          ctx.write("\t")
          const oldThird = await ctx.queryCursorPosition()
          ctx.write("\x1b[3g\x1b[1;1H\t")
          const after = await ctx.queryCursorPosition()
          return tabClearResult({ oldFirst, oldSecond, oldThird, after }, ctx.cols, "query_reply")
        } finally {
          restoreDefaultTabs(ctx.write, ctx.cols)
        }
      },
      "query_reply",
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // CHT — cursor horizontal forward tab
  {
    ...probe(
      "text.cht",
      (ctx) => {
        const cols = ctx.cols
        if (!validSize(cols, 21)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-invalid", reason: "Tab fixture needs at least 21 columns" }],
          }
        }
        try {
          installTabFixture(ctx.feed)
          const start = ctx.getCursor()
          if (start.y !== 0 || start.x !== 0) {
            return {
              pass: false,
              response: JSON.stringify({ start }),
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "buffer_state",
                note: "CHT starting position was not row 1, column 1",
              },
            }
          }
          ctx.feed("\x1b[2I")
          const cursor = ctx.getCursor()
          const reading = { sent: "\x1b[2I", read: cursor }
          return checkStops(
            ctx,
            tabPositionResult({ row: cursor.y + 1, col: cursor.x + 1 }, 17, "buffer_state", reading),
          )
        } finally {
          restoreDefaultTabs(ctx.feed, cols)
        }
      },
      async (ctx) => {
        if (!validSize(ctx.cols, 21)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Tab fixture needs at least 21 columns" }],
          }
        }
        try {
          installTabFixture(ctx.write)
          const start = await ctx.queryCursorPosition()
          if (start === null) {
            return {
              response: JSON.stringify({ start }),
              ...replyFailure(
                "no parsable cursor position reply; the public projection returned null and retained no bytes",
              ),
            }
          }
          if (start.row !== 1 || start.col !== 1) {
            return {
              pass: false,
              response: JSON.stringify({ start }),
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "query_reply",
                note: "CHT starting position was not measured at row 1, column 1",
              },
            }
          }
          ctx.write("\x1b[2I")
          const position = await ctx.queryCursorPosition()
          if (!position) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          const reading = { sent: "\x1b[2I", read: position }
          return await checkAppStops(ctx, tabPositionResult(position, 17, "query_reply", reading))
        } finally {
          restoreDefaultTabs(ctx.write, ctx.cols)
        }
      },
      "query_reply",
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // CBT — cursor backward tab
  {
    ...probe(
      "text.cbt",
      (ctx) => {
        const cols = ctx.cols
        if (!validSize(cols, 21)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-invalid", reason: "Tab fixture needs at least 21 columns" }],
          }
        }
        try {
          installTabFixture(ctx.feed)
          ctx.feed("\x1b[1;21H")
          const start = ctx.getCursor()
          if (start.y !== 0 || start.x !== 20) {
            return {
              pass: false,
              response: JSON.stringify({ start }),
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "buffer_state",
                note: "CBT starting position was not row 1, column 21",
              },
            }
          }
          ctx.feed("\x1b[Z")
          const cursor = ctx.getCursor()
          const reading = { sent: "\x1b[Z", read: cursor }
          return checkStops(
            ctx,
            tabPositionResult({ row: cursor.y + 1, col: cursor.x + 1 }, 17, "buffer_state", reading),
          )
        } finally {
          restoreDefaultTabs(ctx.feed, cols)
        }
      },
      async (ctx) => {
        if (!validSize(ctx.cols, 21)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Tab fixture needs at least 21 columns" }],
          }
        }
        try {
          installTabFixture(ctx.write)
          ctx.write("\x1b[1;21H")
          const start = await ctx.queryCursorPosition()
          if (start === null) {
            return {
              response: JSON.stringify({ start }),
              ...replyFailure(
                "no parsable cursor position reply; the public projection returned null and retained no bytes",
              ),
            }
          }
          if (start.row !== 1 || start.col !== 21) {
            return {
              pass: false,
              response: JSON.stringify({ start }),
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "query_reply",
                note: "CBT starting position was not measured at row 1, column 21",
              },
            }
          }
          ctx.write("\x1b[Z")
          const position = await ctx.queryCursorPosition()
          if (!position) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          const reading = { sent: "\x1b[Z", read: position }
          return await checkAppStops(ctx, tabPositionResult(position, 17, "query_reply", reading))
        } finally {
          restoreDefaultTabs(ctx.write, ctx.cols)
        }
      },
      "query_reply",
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  {
    ...probe(
      "text.wide.emoji-flags",
      (ctx) => emojiWidthResult(ctx, { sample: "\u{1F1FA}\u{1F1F8}", maxColumns: 4, oneCell: true }),
      flagDrawing,
      "screenshot",
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.wide.emoji-vs16",
      (ctx) =>
        emojiWidthResult(ctx, {
          sample: "\u263A\uFE0F",
          maxColumns: 2,
          narrowBase: "\u263A",
          oneCell: true,
          unicodeVersionSwitch: true,
        }),
      triedUnderGraphemeMode(async (ctx) => {
        const refusal = tooSmall(ctx, 1, 3)
        if (refusal) return refusal
        const decoding = await utf8DecodingRefusal(ctx, "text.wide.emoji-vs16")
        if (decoding) return decoding
        const ascii = await ctx.measureRenderedWidth("AA")
        const base = await ctx.measureRenderedWidth("\u263A")
        const selector = await ctx.measureRenderedWidth("\uFE0F")
        const width = await ctx.measureRenderedWidth("\u263A\uFE0F")
        if (typeof ascii !== "number") {
          return renderedWidthFailure(
            ascii,
            "text.wide.emoji-vs16",
            "ASCII",
            JSON.stringify({ ascii, base, selector, width }),
          )
        }
        if (ascii !== 2) {
          const reason = `ASCII width control: expected 2, got ${ascii}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof base !== "number") {
          return renderedWidthFailure(
            base,
            "text.wide.emoji-vs16",
            "base",
            JSON.stringify({ ascii, base, selector, width }),
          )
        }
        if (typeof selector !== "number") {
          return renderedWidthFailure(
            selector,
            "text.wide.emoji-vs16",
            "selector",
            JSON.stringify({ ascii, base, selector, width }),
          )
        }
        if (base !== 1) {
          const reason = `${WIDE_BASE_REASON}: U+263A alone measured ${base}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, base, selector, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof width !== "number") {
          return renderedWidthFailure(
            width,
            "text.wide.emoji-vs16",
            "sample",
            JSON.stringify({ ascii, base, selector, width }),
          )
        }
        if (width !== 2) {
          const response = JSON.stringify({ ascii, base, selector, width })
          const expected = "VS16 sample occupies two columns after ASCII calibration and a one-column bare base"
          if (ctx.backendName === "wezterm") {
            const measureUnderSwitch = async () => {
              ctx.write(WEZTERM_UNICODE_PUSH)
              try {
                ctx.write(WEZTERM_UNICODE_14)
                return {
                  ascii: await ctx.measureRenderedWidth("AA"),
                  base: await ctx.measureRenderedWidth("\u263A"),
                  selector: await ctx.measureRenderedWidth("\uFE0F"),
                  width: await ctx.measureRenderedWidth("\u263A\uFE0F"),
                }
              } finally {
                ctx.write(WEZTERM_UNICODE_POP)
              }
            }
            const switched = await measureUnderSwitch()
            const switchedResponse = JSON.stringify({ ascii, base, selector, width, unicodeVersion: switched })
            if (switched.width === 2 && switched.ascii === 2 && switched.base === 1) {
              return {
                pass: true,
                note: graphemeModeQualifier.weztermUnicodeVersion,
                response: switchedResponse,
                observation: {
                  outcome: "supported",
                  assertionType: "query_reply",
                  note: graphemeModeQualifier.weztermUnicodeVersion,
                },
                assertions: [
                  {
                    assertionType: "query_reply" as const,
                    kind: "positive" as const,
                    expected,
                    observed: switchedResponse,
                  },
                ],
              }
            }
            if (
              typeof switched.width !== "number" ||
              typeof switched.ascii !== "number" ||
              typeof switched.base !== "number"
            ) {
              return notTestedResult(
                "The Unicode version switch could not be measured, so this run cannot say whether the sample joins with it on.",
                { ascii, base, selector, width, unicodeVersion: switched },
              )
            }
            if (switched.width !== 2) {
              const note = `The emoji took ${columnsWord(width)} instead of two by default, and ${columnsWord(switched.width)} with OSC 1337;UnicodeVersion=14 on.`
              return {
                pass: false,
                note,
                response: switchedResponse,
                observation: { outcome: "unsupported", assertionType: "query_reply", note },
                assertions: [
                  {
                    assertionType: "query_reply" as const,
                    kind: "negative" as const,
                    expected: `${expected}, or with OSC 1337;UnicodeVersion=14`,
                    observed: switchedResponse,
                  },
                ],
              }
            }
            return notTestedResult(
              "The sample measured two columns under OSC 1337;UnicodeVersion=14, but the ASCII or bare-base control did not hold there.",
              { ascii, base, selector, width, unicodeVersion: switched },
            )
          }
          const note = `The emoji took ${columnsWord(width)} instead of two.`
          return {
            pass: false,
            note,
            response,
            observation: { outcome: "unsupported", assertionType: "query_reply", note },
            assertions: [
              {
                assertionType: "query_reply" as const,
                kind: "negative" as const,
                expected,
                observed: response,
                [DECIDED_ON]: { sent: "\u263A\uFE0F", read: width },
              },
            ],
          }
        }
        // A selector on its own can read as a cell, so this control is needed only for that reading: a wide
        // character carries the same selector, and one extra column there is the selector's own cell.
        if (selector === 0) {
          return {
            pass: true,
            response: JSON.stringify({ ascii, base, selector, width }),
            observation: { outcome: "supported", assertionType: "query_reply" },
            assertions: [
              {
                assertionType: "query_reply" as const,
                kind: "positive" as const,
                expected: "VS16 sample occupies two columns after ASCII calibration and a one-column bare base",
                observed: JSON.stringify({ ascii, base, selector, width }),
                [DECIDED_ON]: { sent: "\u263A\uFE0F", read: width },
              },
            ],
          }
        }
        const wide = await ctx.measureRenderedWidth("\u4E16")
        const pair = await ctx.measureRenderedWidth("\u4E16\uFE0F")
        const response = JSON.stringify({ ascii, base, selector, wide, pair, width })
        if (typeof wide !== "number") {
          return renderedWidthFailure(wide, "text.wide.emoji-vs16", "wide-base", response)
        }
        if (wide !== 2) {
          const note = `U+4E16 alone measured ${columnsWord(wide)}, so this run cannot tell whether the selector is its own cell`
          return {
            pass: false,
            response,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        }
        if (typeof pair !== "number") {
          return renderedWidthFailure(pair, "text.wide.emoji-vs16", "wide-pair", response)
        }
        if (pair !== 2 && pair !== 3) {
          const note = `U+4E16 + U+FE0F measured ${columnsWord(pair)}; this run cannot tell whether the selector is its own cell`
          return {
            pass: false,
            response,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        }
        if (pair === 3) {
          const note =
            "The selector took a cell of its own after a character that was already two columns wide (U+4E16 + U+FE0F took three columns), so the emoji's two columns are not one wide glyph."
          return {
            pass: false,
            response,
            note,
            observation: { outcome: "unsupported", assertionType: "query_reply", note },
            assertions: [
              {
                assertionType: "query_reply" as const,
                kind: "negative" as const,
                expected:
                  "VS16 sample occupies two columns while U+4E16 + U+FE0F adds no column, after ASCII calibration and a one-column bare base",
                observed: response,
                [DECIDED_ON]: { sent: "\u4E16\uFE0F", read: pair },
              },
            ],
          }
        }
        const note =
          "The emoji took two columns. The selector added no column after a character that was already wide, so the second column belongs to the emoji."
        return {
          pass: true,
          note,
          response,
          observation: { outcome: "supported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "positive" as const,
              expected:
                "VS16 sample occupies two columns while U+4E16 + U+FE0F adds no column, after ASCII calibration and a one-column bare base",
              observed: response,
            },
          ],
        }
      }),
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "text.wide.emoji-zwj",
      (ctx) => emojiWidthResult(ctx, { sample: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", maxColumns: 6 }),
      triedUnderGraphemeMode(async (ctx) => {
        const refusal = tooSmall(ctx, 1, 4)
        if (refusal) return refusal
        const decoding = await utf8DecodingRefusal(ctx, "text.wide.emoji-zwj")
        if (decoding) return decoding
        const ascii = await ctx.measureRenderedWidth("AA")
        const width = await ctx.measureRenderedWidth("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")
        if (typeof ascii !== "number") {
          return renderedWidthFailure(ascii, "text.wide.emoji-zwj", "ASCII", JSON.stringify({ ascii, width }))
        }
        if (ascii !== 2) {
          const reason = `ASCII width control: expected 2, got ${ascii}`
          return {
            pass: false,
            response: JSON.stringify({ ascii, width }),
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: reason,
            },
          }
        }
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "text.wide.emoji-zwj", "sample", JSON.stringify({ ascii, width }))
        }
        const pass = width === 2
        const note = pass ? undefined : `The emoji took ${columnsWord(width)} instead of two.`
        return {
          pass,
          ...(note === undefined ? {} : { note }),
          response: JSON.stringify({ ascii, width }),
          observation: {
            outcome: pass ? "supported" : "unsupported",
            assertionType: "query_reply",
            ...(note === undefined ? {} : { note }),
          },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: "ZWJ sample occupies two columns after ASCII calibration",
              observed: JSON.stringify({ ascii, width }),
              [DECIDED_ON]: { sent: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", read: width },
            },
          ],
        }
      }),
    ),
    termNeedsGeometry: true,
  },
]
