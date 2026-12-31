import { gradeMuxViewportHold } from "./mux-viewport-hold.ts"
import {
  HELD_VIEWPORT_WALL_MS,
  heldAccumulate,
  heldAltScreen,
  heldTotalLines,
  heldViewportReader,
  heldViewportHoldOutput,
} from "./held-viewport-rows.ts"
import {
  type ProbeDefinition,
  type ProbeCallbackResult,
  type LibProbeSource,
  type TermProbeSource,
  type CaptureCells,
  type NotTestedCoverageResult,
} from "./types.ts"
import {
  probe,
  parserStateResult,
  noHostHistoryResult,
  replyFailure,
  notTestedResult,
  productViewportAbsenceResult,
  tooSmall,
  validSize,
  HEADLESS_OBSERVABLE_REVIEW,
  heldViewportReadTodo,
} from "./helpers.ts"
import { regionReadbackProbes, type RegionReadbackRow } from "./region-readback-kind.ts"

/**
 * The measured readback for the scrollback rows the VIEWPORT can actually see, as one
 * region-readback kind table (@cto A2; 28450 slices B and C). Same three-frame shape as the editing
 * specs: seed, the sequence applied on top of it, and the frame it must leave. History-buffer cells
 * that leave the window lie in NO row's region; they stay named unavailable, never graded as a
 * terminal failure.
 *
 * Each row keeps the region WIDTH, the cursor row and the sentinel the hand-written spec measured,
 * and each declares its own mode reset, so nothing about the fixture is implied twice. `region` is a
 * top-left corner — its bottom and right derive from the grid, so a region can no longer disagree
 * with the cells it compares — and the MINIMUM GEOMETRY derives from the cursor row, the sentinel and
 * the region (the kind's `assertRegionReadbackShape`), because a hand-picked minimum was itself a
 * hiding place: reverse-index's explicit 7 was the only thing keeping a cursor-row-6 fixture inside a
 * need of 5.
 *
 * Two deliberate changes, both named in the diff that carries this table to @cto:
 *  - scroll-up's region is rows 1..5, not rows 2..4: its claim ("A and E stay") controls the rows
 *    just outside the scrolled band, and only a region that covers them lets BOTH arms check them.
 *  - the derived edit parks the cursor at the row's own cursorRow, which two of the hand-written
 *    edits declared but never reached.
 */

/**
 * #45532 case 3 (@cpo/term 22:06 PST Dec 15, 981ecc3c, revised 574c6ae3): the row claims the alternate screen
 * keeps a SEPARATE scrollback, so the test reads the history before and after: fill the primary until K0 lines
 * sit above the screen, enter 1049, write a screen plus M lines with M != K0, leave, and read K1.
 *  - K1 == K0, the primary row comes back, and one more primary line adds exactly one history line: Supported.
 *  - K1 == K0 + M: the alternate screen's lines went into the same history: Unsupported.
 *  - anything else, a history that may be at capacity, or a reader with no coherent count: To do by name.
 * A real terminal keeps the cursor where 1049 found it, so the fill homes inside the alternate screen (ESC[H)
 * and ends without a newline: exactly M lines then scroll off, which is what makes K1 == K0 + M mean "shared".
 * Every fill line is numbered so a partial scroll cannot hide, and the seeded primary lines are numbered too, so
 * the history row this row reads before and after the leave is never an alternate-screen line by accident.
 * A run with no history reader stays To do, never Supported and never Unsupported; an app has no reader of its
 * own, so only an owned session with a history reader decides this row by count (erase.screen.scrollback is
 * the model, and the fence below is the same DSR round-trip).
 */
const ALT_SCREEN_HISTORY_UNREADABLE = "this run has no reader for the terminal's history"

/** The lines above the screen, or the reason a reading cannot give one. */
function historyLinesOf(reading: { totalLines: number; screenLines?: number }): number | string {
  const screen = reading.screenLines
  const lines = screen === undefined ? Number.NaN : reading.totalLines - screen
  if (!Number.isSafeInteger(lines) || lines < 0 || (screen !== undefined && !Number.isSafeInteger(screen))) {
    return `the reader gave no coherent history count: ${JSON.stringify(reading)}`
  }
  return lines
}

const ALT_SCREEN_MARK = "MAIN_SCREEN_MARKER"
const ALT_SCREEN_LINE = "LINE"
const ALT_SCREEN_PRIMARY_LINE = "MAIN"
/** The three digits every numbered line carries (rows + index stays under 1000). */
const ALT_SCREEN_NUMBER = 3
/**
 * The columns one line of this row needs: its longest line, so none wraps. A wrapped line adds a scroll the counts
 * would read as a history line, and the row would end To do with a reason naming the counts rather than the width.
 */
const ALT_SCREEN_MIN_COLS = Math.max(
  ALT_SCREEN_MARK.length,
  ALT_SCREEN_LINE.length + ALT_SCREEN_NUMBER,
  ALT_SCREEN_PRIMARY_LINE.length + ALT_SCREEN_NUMBER,
)
/** The primary row the leave must bring back: the last seeded line, one row above the screen's foot (1-based). */
const altScreenPrimaryRow = (rows: number, cols: number): CaptureCells => ({
  top: rows - 1,
  left: 1,
  bottom: rows - 1,
  right: cols,
})
/** Seed the primary past one screen so K0 > 0. The last seeded row is the one the leave must restore. */
const altScreenSeed = (rows: number): string[] => [
  ALT_SCREEN_MARK,
  ...Array.from({ length: rows * 2 }, (_, index) => `${ALT_SCREEN_PRIMARY_LINE}${String(index).padStart(3, "0")}`),
]
/** One full alternate screen plus M lines, numbered so a partial scroll cannot hide. */
const altScreenFill = (rows: number, lines: number): string[] =>
  Array.from({ length: rows + lines }, (_, index) => `${ALT_SCREEN_LINE}${String(index).padStart(3, "0")}`)

const altScreenNotice = (outcome: "supported" | "unsupported" | "refused", k0: number, k1: number, m: number) =>
  outcome === "supported"
    ? `history stayed at ${k0} lines above the screen, the primary row came back, and one more primary line added one history line: the alternate screen's scrollback is separate`
    : outcome === "unsupported"
      ? `history rose from ${k0} to ${k1} lines, the ${m} alternate-screen lines this row wrote: the alternate screen shares the primary scrollback`
      : `history read ${k0} -> ${k1} lines, neither unchanged nor ${k0} + ${m}`

/** A library reports no capacity, so a history that was already full would also read K1 == K0: the extra line tells. */
const ALT_SCREEN_CAPACITY =
  "history stayed where it was and did not take one more primary line after the leave, so it may already be at its capacity"

interface AltScreenState {
  readonly row: "scrollback.alt-screen"
  readonly rows: number
  readonly k0?: number | string
  readonly k1?: number | string
  readonly k2?: number | string
  readonly m?: number
  readonly capacity?: number
}

/** The one decision both arms share, once each side has its own counts and primary-row witness. */
function altScreenDecision(
  state: AltScreenState,
  reading: {
    k0: number | string
    k1?: number | string
    k2?: number | string
    primaryBack?: boolean
    note?: string
  },
): ProbeCallbackResult {
  const measured = {
    ...state,
    k0: reading.k0,
    ...(reading.k1 !== undefined ? { k1: reading.k1 } : {}),
    ...(reading.k2 !== undefined ? { k2: reading.k2 } : {}),
  }
  if (typeof reading.k0 === "string") return notTestedResult(reading.k0, measured)
  if (reading.k0 === 0) {
    return notTestedResult(
      "the seeding never reached history: the reader still counts no lines above the screen",
      measured,
    )
  }
  if (state.capacity !== undefined && reading.k0 >= state.capacity) {
    return notTestedResult(
      `history may be at its capacity (${reading.k0} of ${state.capacity}), so a rise cannot be told from a full buffer`,
      measured,
    )
  }
  if (reading.note !== undefined) return notTestedResult(reading.note, measured)
  if (typeof reading.k1 === "string") return notTestedResult(reading.k1, measured)
  if (reading.k1 === undefined) return notTestedResult(ALT_SCREEN_HISTORY_UNREADABLE, measured)
  const m = state.m ?? reading.k1 - reading.k0
  const withCounts = { ...measured, m }
  if (reading.k1 === reading.k0) {
    if (reading.primaryBack === false) {
      return notTestedResult("history stayed put but the primary row did not come back after leaving 1049", withCounts)
    }
    if (typeof reading.k2 === "string") return notTestedResult(reading.k2, withCounts)
    if (reading.k2 === undefined) return notTestedResult(ALT_SCREEN_CAPACITY, withCounts)
    if (reading.k2 !== reading.k1 + 1) return notTestedResult(ALT_SCREEN_CAPACITY, withCounts)
    return parserStateResult(
      true,
      "ESC [ ? 1049 l restores the primary and the alternate screen's lines stay out of its scrollback",
      withCounts,
      altScreenNotice("supported", reading.k0, reading.k1, m),
    )
  }
  if (reading.k1 === reading.k0 + m) {
    return parserStateResult(
      false,
      "ESC [ ? 1049 h/l keeps the alternate screen's scrollback separate from the primary's",
      withCounts,
      altScreenNotice("unsupported", reading.k0, reading.k1, m),
    )
  }
  return notTestedResult(altScreenNotice("refused", reading.k0, reading.k1, m), withCounts)
}

/** The library arm: the engine's own retained buffer gives both counts, and the primary row reads from it too. */
const altScreenSeparateScrollbackLib = (ctx: LibProbeSource): ProbeCallbackResult => {
  const rows = ctx.getScrollback().screenLines
  const cols = ctx.cols
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 5 || cols < ALT_SCREEN_MIN_COLS) {
    return notTestedResult(`Need at least 5 rows and ${ALT_SCREEN_MIN_COLS} columns, measured ${rows}x${cols}`, {
      rows,
      cols,
    })
  }
  const state: AltScreenState = { row: "scrollback.alt-screen", rows }
  const rowText = (): string => {
    const { totalLines, screenLines } = ctx.getScrollback()
    if (screenLines === undefined) return ""
    const top = totalLines - screenLines
    return Array.from({ length: Math.min(cols, ALT_SCREEN_MARK.length) }, (_, col) => ctx.getCell(top, col).char).join(
      "",
    )
  }
  ctx.feed("\x1b[2J\x1b[H")
  for (const line of altScreenSeed(rows)) ctx.feed(`${line}\r\n`)
  const first = ctx.getScrollback()
  const k0 = historyLinesOf(first)
  if (k0 === 0) {
    // A DEC terminal declares that it keeps no lines that scroll off the top (@cpo/term 555a0116): with no history
    // there is no separate one either, and erase.screen.scrollback and scrollback.total-lines read it the same way.
    return (
      noHostHistoryResult(
        ctx,
        "ESC [ ? 1049 h/l keeps the alternate screen's scrollback separate from the primary's",
        0,
        { ...state, k0 },
      ) ?? altScreenDecision({ ...state, k0 }, { k0 })
    )
  }
  // A library reader reports no capacity (types.ts, LibProbeSource.getScrollback), so the extra line below is what
  // decides a history that was already full.
  if (typeof k0 === "string") return altScreenDecision({ ...state, k0 }, { k0 })
  const primaryRow = rowText()
  const m = k0 + 1
  ctx.feed("\x1b[?1049h")
  ctx.feed("\x1b[H")
  ctx.feed(altScreenFill(rows, m).join("\r\n"))
  ctx.feed("\x1b[?1049l")
  const k1 = historyLinesOf(ctx.getScrollback())
  const primaryBack = rowText() === primaryRow
  if (k1 !== k0) return altScreenDecision({ ...state, k0, m }, { k0, k1, primaryBack })
  ctx.feed("\x1b[999;1H")
  ctx.feed("\r\n")
  const k2 = historyLinesOf(ctx.getScrollback())
  return altScreenDecision({ ...state, k0, m }, { k0, k1, k2, primaryBack })
}

/**
 * The app arm: only an owned session with a history reader has a count, fenced like erase.screen.scrollback. "The primary row came
 * back" is the collector's own `capture` compared before and after the leave: each frame carries a regionDigest,
 * the digest of the measured cell region, and the two digests must match. A run that records no frame, or a frame
 * without a regionDigest, cannot show the row returned, so a K1 == K0 reading without both digests ends To do
 * rather than Supported (@cpo/term 555a0116).
 */
const altScreenSeparateScrollbackTerm = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
  // A route with pictures and no line count reads the same claim by scrolling back (#44175 8): the held reader
  // decides it, and its absence on such a route is the row's own no-result rather than the count's.
  const heldReader = heldViewportReader(ctx)
  if (heldReader) return heldAltScreen(ctx, heldReader)
  const heldTodo = heldViewportReadTodo(ctx)
  if (heldTodo) return heldTodo
  const rows = ctx.rows
  const cols = ctx.cols
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 5 || cols < ALT_SCREEN_MIN_COLS) {
    return notTestedResult(`Need at least 5 rows and ${ALT_SCREEN_MIN_COLS} columns, measured ${rows}x${cols}`, {
      rows,
      cols,
    })
  }
  const read = ctx.getScrollback
  if (read === undefined) {
    return notTestedResult(ALT_SCREEN_HISTORY_UNREADABLE, { row: "scrollback.alt-screen", rows })
  }
  const state: AltScreenState = { row: "scrollback.alt-screen", rows }
  const fenced = async (
    stage: string,
  ): Promise<{ reading?: { totalLines: number; screenLines?: number; capacity?: number }; note?: string }> => {
    const fence = await ctx.queryCursorPosition()
    if (!fence) return { note: `no cursor-position reply to fence ${stage} before the history read` }
    try {
      return { reading: await read() }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { note: `the history reader failed at ${stage}: ${message}` }
    }
  }
  // The page is cleared before the buffer is emptied, never after: Screen moves a cleared page into its own history,
  // so a reset followed by CSI 2 J leaves a page above the seed and the count this row reads is not the seed's
  // (@dev/25 on Screen 5.0.3: reset, clear, seed reads a whole page more than clear, reset, seed). The scrollback
  // row and erase.screen.scrollback use the same order.
  ctx.write("\x1b[2J\x1b[H")
  // Screen keeps at most 1,000 lines, and the window measurement of every run fills them (656 in run 64ab7114,
  // 742 in d9791835). Empty the buffer first, fenced like every other read, or the count this row reads is about
  // the runs before it and not about this one.
  if (ctx.resetScrollback !== undefined) {
    if (!(await ctx.queryCursorPosition())) {
      return notTestedResult("no cursor-position reply to fence the history reset", state)
    }
    try {
      await ctx.resetScrollback()
    } catch (error) {
      return notTestedResult(
        `the history reset failed: ${error instanceof Error ? error.message : String(error)}`,
        state,
      )
    }
  }
  for (const line of altScreenSeed(rows)) ctx.write(`${line}\r\n`)
  const seeded = await fenced("the seed")
  if (seeded.reading === undefined) return notTestedResult(seeded.note ?? ALT_SCREEN_HISTORY_UNREADABLE, state)
  const k0 = historyLinesOf(seeded.reading)
  if (typeof k0 === "string" || k0 === 0 || (seeded.reading.capacity !== undefined && k0 >= seeded.reading.capacity)) {
    return altScreenDecision(
      { ...state, k0, ...(seeded.reading.capacity !== undefined && { capacity: seeded.reading.capacity }) },
      { k0 },
    )
  }
  const m = k0 + 1
  // F2: a pixel frame carries a regionDigest exactly when the request named cells (types.ts), so both captures name
  // the primary row the leave must bring back — one region, control then target — or no real tmux or Screen run could
  // ever read Supported.
  const capture = ctx.capture
  const geometry = ctx.captureGeometry?.geometry
  const cells = altScreenPrimaryRow(rows, cols)
  const capturePrimaryRow = (role: "control" | "target", label: string) =>
    capture !== undefined && geometry !== undefined
      ? capture({ role, label, cells, pixelGeometry: geometry })
      : undefined
  const before = await capturePrimaryRow("control", "scrollback.alt-screen: primary row before 1049")
  ctx.write("\x1b[?1049h")
  ctx.write("\x1b[H")
  ctx.write(altScreenFill(rows, m).join("\r\n"))
  ctx.write("\x1b[?1049l")
  // N1: the fence's reply comes first, so the frame is taken after the leave has settled, not on a fixed wait alone.
  const after = await fenced("the leave")
  const afterFrame = await capturePrimaryRow("target", "scrollback.alt-screen: primary row after 1049")
  if (after.reading === undefined) {
    return notTestedResult(after.note ?? ALT_SCREEN_HISTORY_UNREADABLE, { ...state, k0, m })
  }
  const k1 = historyLinesOf(after.reading)
  if (before === undefined || afterFrame === undefined) {
    if (typeof k1 === "number" && k1 === k0) {
      return notTestedResult("history stayed put but this run recorded no frame to show the primary row came back", {
        ...state,
        k0,
        k1,
        m,
      })
    }
    return altScreenDecision({ ...state, k0, m }, { k0, k1 })
  }
  // A count that grew is Unsupported on the count alone, so no frame is needed for it (@cpo/term c0bda347).
  if (k1 !== k0) return altScreenDecision({ ...state, k0, m }, { k0, k1 })
  const beforeDigest = before.regionDigest
  const afterDigest = afterFrame.regionDigest
  if (beforeDigest === undefined || afterDigest === undefined) {
    return notTestedResult(
      "history stayed put but this run recorded no region digest to show the primary row came back",
      {
        ...state,
        k0,
        k1,
        m,
        regionDigest: { before: beforeDigest ?? null, after: afterDigest ?? null },
      },
    )
  }
  const primaryBack = beforeDigest === afterDigest
  ctx.write("\x1b[999;1H")
  ctx.write("\r\n")
  const capacity = await fenced("the extra primary line")
  if (capacity.reading === undefined) {
    return altScreenDecision({ ...state, k0, m }, { k0, k1, primaryBack, k2: capacity.note ?? ALT_SCREEN_CAPACITY })
  }
  return altScreenDecision({ ...state, k0, m }, { k0, k1, k2: historyLinesOf(capacity.reading), primaryBack })
}

export const scrollbackReadbackRows: readonly RegionReadbackRow[] = [
  {
    id: "scrollback.scroll-up",
    textClaim: "characters",
    expected: "Interior-region SU shifts the measured middle and bottom rows up, clearing the region bottom",
    region: { top: 1, left: 1 },
    seed: "\x1b[1;1HA\x1b[2;1HB\x1b[3;1HC\x1b[4;1HD\x1b[5;1HE\x1b[2;4r",
    before: [["A"], ["B"], ["C"], ["D"], ["E"]],
    steps: [{ write: "\x1b[2;1H" }, { write: "\x1b[S", tested: true }, { write: "\x1b[r" }],
    after: [["A"], ["C"], ["D"], [""], ["E"]],
    controls: [
      { row: 0, col: 0, char: "A" },
      { row: 4, col: 0, char: "E" },
    ],
    cursorRow: 6,
    sentinel: { row: 7, col: 1 },
    reset: "\x1b[r",
    cleanup: "\x1b[r",
    seedNote: "Interior-region SU seed or history was not established",
    controlNote: "Interior-region SU controls or output were not measured",
  },
  {
    id: "scrollback.reverse-index",
    textClaim: "characters",
    expected: "A blank row is inserted above the measured A marker, pushing it down one row",
    region: { top: 1, left: 1 },
    seed: "\x1b[1;1HA\x1b[2;1HB\x1b[3;1HC",
    before: [["A"], ["B"], ["C"]],
    steps: [{ write: "\x1b[H" }, { write: "\x1bM", tested: true }],
    after: [[""], ["A"], ["B"]],
    controls: [],
    cursorRow: 6,
    sentinel: { row: 5, col: 1 },
    reset: "",
    seedNote: "Seed marker rows were not measured",
    controlNote: "Seed marker rows were lost or did not move together; cannot attribute a blank-row insertion",
  },
  {
    id: "scrollback.scroll-down",
    textClaim: "characters",
    expected: "A blank row is inserted above the measured LINE1 row, pushing the three measured lines down",
    region: { top: 1, left: 1 },
    seed: "\x1b[1;1HLINE1\x1b[2;1HLINE2\x1b[3;1HLINE3",
    before: [
      ["L", "I", "N", "E", "1"],
      ["L", "I", "N", "E", "2"],
      ["L", "I", "N", "E", "3"],
      ["", "", "", "", ""],
    ],
    steps: [{ write: "\x1b[H" }, { write: "\x1b[T", tested: true }],
    after: [
      ["", "", "", "", ""],
      ["L", "I", "N", "E", "1"],
      ["L", "I", "N", "E", "2"],
      ["L", "I", "N", "E", "3"],
    ],
    controls: [],
    cursorRow: 5,
    sentinel: { row: 6, col: 1 },
    reset: "",
    seedNote: "Seed marker rows were not measured",
    controlNote: "Marker rows were lost or did not move together; cannot attribute a blank-row insertion",
  },
  {
    id: "scrollback.set-region",
    textClaim: "characters",
    expected: "DECSTBM sets the region: a marker on the requested top row scrolls out while the row above it stays",
    region: { top: 1, left: 1 },
    seed: "\x1b[1;1HFIXED\x1b[4;1HS\x1b[5;1HA\x1b[6;1HB\x1b[7;1HC",
    before: [["F"], [""], [""], ["S"], ["A"], ["B"], ["C"]],
    steps: [{ write: "\x1b[5;10r", tested: true }, { write: "\x1b[10;1H" }, { write: "\n" }, { write: "\x1b[r" }],
    after: [["F"], [""], [""], ["S"], ["B"], ["C"], [""]],
    controls: [
      { row: 0, col: 0, char: "F" },
      { row: 3, col: 0, char: "S" },
    ],
    cursorRow: 11,
    sentinel: { row: 12, col: 1 },
    reset: "\x1b[r",
    cleanup: "\x1b[r",
    seedNote: "Region-top markers were not measured",
    controlNote: "The row above the region moved with the region",
  },
  {
    id: "scrollback.decstbm",
    textClaim: "characters",
    expected: "DECSTBM confines the scroll: the inner marker scrolls while the row above the region stays",
    region: { top: 1, left: 1 },
    seed: "\x1b[1;1HFIXED\x1b[2;1HS\x1b[3;1HA\x1b[4;1HB\x1b[5;1HC",
    before: [["F"], ["S"], ["A"], ["B"], ["C"]],
    steps: [{ write: "\x1b[3;6r", tested: true }, { write: "\x1b[6;1H" }, { write: "\n" }, { write: "\x1b[r" }],
    after: [["F"], ["S"], ["B"], ["C"], [""]],
    controls: [
      { row: 0, col: 0, char: "F" },
      { row: 1, col: 0, char: "S" },
    ],
    cursorRow: 7,
    sentinel: { row: 8, col: 1 },
    reset: "\x1b[r",
    cleanup: "\x1b[r",
    seedNote: "FIXED_TOP or the inner markers were not measured",
    controlNote: "FIXED_TOP outside the region moved with the region",
  },
  {
    id: "scrollback.decstbm-reset",
    textClaim: "characters",
    expected: "After ESC[r, RI at the screen top scrolls the full screen, shifting the measured markers down one row",
    region: { top: 1, left: 1 },
    seed: "\x1b[2;1HB\x1b[3;1HC\x1b[1;1H\x1bMA",
    before: [["A"], [""], ["B"], ["C"], [""], [""]],
    steps: [
      { write: "\x1b[4;6r" },
      {
        write: "\x1b[4;1H\x1bM",
        cursor: {
          x: 0,
          y: 3,
          note: "the inner RI moved the cursor instead of scrolling rows 4-6: the 4;6 region is not in force, so the reset cannot be read.",
        },
      },
      { write: "\x1b[r", tested: true },
      { write: "\x1b[1;1H\x1bM" },
    ],
    after: [[""], ["A"], [""], ["B"], [""], ["C"]],
    ignored: [["A"], [""], ["B"], [""], ["C"], [""]],
    controls: [],
    cursorRow: 7,
    sentinel: { row: 8, col: 1 },
    reset: "\x1b[r",
    cleanup: "\x1b[r",
    seedNote: "RI at the screen top did not establish the measured seed, so the reset cannot be read.",
    controlNote: "The measured rows did not move as a full-screen reverse index, so the reset cannot be read",
  },
]

/** Hold is measured at an inward anchor; output readability is checked only back at bottom. */
function viewportHold(ctx: LibProbeSource): ProbeCallbackResult {
  type Reading = ReturnType<LibProbeSource["getScrollback"]>
  type Phase = "ordinary" | "synchronized"
  type PhaseResult = {
    outcome?: "hold" | "snap" | "bottom-relative" | "drift"
    note?: string
    missing?: string
    markerObserved?: boolean
    after?: Reading
    restored?: Reading
  }
  const state: {
    baseline: Partial<Record<Phase, { fresh: Reading; seeded?: Reading; lineCount?: number; feedObserved?: boolean }>>
    anchor: Partial<Record<Phase, Reading>>
    control: Partial<Record<Phase, { sign?: number; attempts: { delta: number; reading: Reading }[] }>>
    ordinary: PhaseResult
    synchronized: PhaseResult
    productViewport?: LibProbeSource["capabilities"]["productViewport"]
  } = { baseline: {}, anchor: {}, control: {}, ordinary: {}, synchronized: {} }
  const expected = "Viewport stays anchored during ordinary and synchronized output without keyboard input"
  const declared = ctx.capabilities.productViewport
  if (declared?.available === false) {
    state.productViewport = declared
    if (ctx.scrollViewport) {
      return parserStateResult(null, expected, state, "Product viewport declared absent but scroll control is present")
    }
    return productViewportAbsenceResult(ctx, declared.reason, state)
  }
  if (!ctx.scrollViewport) return notTestedResult("scrollback viewport scroll control", state)
  const scroll = ctx.scrollViewport.bind(ctx)
  const valid = (reading: Reading) =>
    validSize(reading.screenLines, 1) &&
    validSize(reading.totalLines, reading.screenLines) &&
    validSize(reading.viewportOffset, 0) &&
    reading.viewportOffset <= reading.totalLines - reading.screenLines
  const extents = (a: Reading, b: Reading) => a.totalLines === b.totalLines && a.screenLines === b.screenLines
  function phase(name: Phase): PhaseResult {
    ctx.reset()
    ctx.feed("\x1b[?1049l\x1b[?2026l")
    const fresh = ctx.getScrollback()
    const baseline = {
      fresh,
      lineCount: fresh.screenLines * 2,
      seeded: undefined as Reading | undefined,
      feedObserved: false,
    }
    state.baseline[name] = baseline
    if (!valid(fresh) || !validSize(ctx.cols, `viewport-${name}`.length) || !Number.isSafeInteger(baseline.lineCount)) {
      return { note: "invalid geometry or fresh scrollback readings" }
    }
    const lines = Array.from({ length: baseline.lineCount }, (_, index) => `hold-${index}`)
    const lastLine = lines.at(-1)
    if (lastLine === undefined || lastLine.length > ctx.cols) return { note: "numbered seed exceeds measured columns" }
    ctx.feed(lines.join("\r\n"))
    baseline.feedObserved = ctx.getText().includes(lastLine)
    const seeded = ctx.getScrollback()
    baseline.seeded = seeded
    // Order matters: ignored feeds are inconclusive; an observed feed without history names coverage.
    if (!baseline.feedObserved) return { note: "feed not observed" }
    if (!valid(seeded) || seeded.screenLines !== fresh.screenLines) {
      return { note: "invalid seeded geometry or readings" }
    }
    if (seeded.totalLines - seeded.screenLines < 1) return { missing: "scrollback history rows" }
    if (seeded.totalLines !== baseline.lineCount) {
      return { note: "exact seed retention not established (clipping or eviction)" }
    }
    if (seeded.viewportOffset !== seeded.totalLines - seeded.screenLines) {
      return { note: "seeded viewport is not at bottom" }
    }
    const control: { sign?: number; attempts: { delta: number; reading: Reading }[] } = { attempts: [] }
    state.control[name] = control
    let anchor: Reading | undefined
    for (const delta of [-1, 1]) {
      scroll(delta)
      const reading = ctx.getScrollback()
      control.attempts.push({ delta, reading })
      if (!extents(seeded, reading)) return { note: "viewport control changed extents" }
      if (!valid(reading)) return { note: "viewport control returned invalid position" }
      if (reading.viewportOffset < seeded.viewportOffset) {
        anchor = reading
        control.sign = delta
        break
      }
    }
    if (!anchor || control.sign === undefined) return { missing: "scrollback viewport state" }
    state.anchor[name] = anchor
    const marker = `viewport-${name}`
    const output = `\r\n${marker}`
    ctx.feed(name === "synchronized" ? `\x1b[?2026h${output}\x1b[?2026l` : output)
    const after = ctx.getScrollback()
    const result: PhaseResult = { after }
    if (!valid(after) || after.screenLines !== seeded.screenLines || after.totalLines !== seeded.totalLines + 1) {
      return { ...result, note: "output did not retain exactly one additional row at fixed geometry" }
    }
    const bottom = after.totalLines - after.screenLines
    result.outcome =
      after.viewportOffset === anchor.viewportOffset
        ? "hold"
        : after.viewportOffset === bottom
          ? "snap"
          : after.viewportOffset === anchor.viewportOffset + 1
            ? "bottom-relative"
            : "drift"
    // One added row can put bottom two steps beyond the anchor. Reverse the calibrated
    // direction by the actual distance, then qualify that restoration before reading text.
    scroll(-control.sign * (bottom - after.viewportOffset))
    const restored = ctx.getScrollback()
    result.restored = restored
    if (!valid(restored) || !extents(after, restored) || restored.viewportOffset !== bottom) {
      return { ...result, note: "return to bottom not established" }
    }
    result.markerObserved = ctx.getText().includes(marker)
    if (!result.markerObserved) return { ...result, note: "target marker not observed after verified return to bottom" }
    return result
  }
  let failed = false
  let primary: unknown
  try {
    state.ordinary = phase("ordinary")
    state.synchronized = phase("synchronized")
    const phases = ["ordinary", "synchronized"] as const
    const unqualified = phases.find((name) => state[name].note !== undefined)
    if (unqualified) return parserStateResult(null, expected, state, `${unqualified}: ${state[unqualified].note}`)
    const missing = phases.map((name) => state[name].missing).find((value) => value !== undefined)
    // "scrollback history rows" names a seeded history with fewer than one retained row; pass the measured count so
    // this site, like the other four, requires exactly zero (#43083, @dev/27 718d9fca).
    const missingPhase = phases.find((name) => state[name].missing !== undefined)
    const seeded = missingPhase === undefined ? undefined : state.baseline[missingPhase]?.seeded
    const noHistory =
      missing === "scrollback history rows" && seeded !== undefined
        ? noHostHistoryResult(ctx, expected, seeded.totalLines - seeded.screenLines, state)
        : undefined
    if (missing !== undefined) return noHistory ?? notTestedResult(missing, state)
    const bottomRelative = phases.find((name) => state[name].outcome === "bottom-relative")
    if (bottomRelative) {
      const both = phases.every((name) => state[name].outcome === "bottom-relative")
      return parserStateResult(
        both ? false : null,
        expected,
        state,
        both
          ? "viewport kept its distance from bottom instead of its anchor"
          : `${bottomRelative}: bottom-relative viewport motion differed between phases`,
      )
    }
    const drift = phases.find((name) => state[name].outcome === "drift")
    if (drift) {
      return parserStateResult(
        null,
        expected,
        state,
        `${drift}: viewport partially drifted rather than holding or snapping to bottom`,
      )
    }
    const snap = phases.find((name) => state[name].outcome === "snap")
    return parserStateResult(
      !snap,
      expected,
      state,
      snap ? `${snap}: viewport snapped to the new bottom` : "Both phases held the qualified anchor",
    )
  } catch (error) {
    failed = true
    primary = error
    throw error
  } finally {
    try {
      ctx.reset()
    } catch (cleanup) {
      if (failed) {
        throw new AggregateError([primary, cleanup], "Viewport hold failed and disposable source reset also failed")
      }
      throw cleanup
    }
  }
}

/** Qualified Linux viewport output measurement, using the existing held-viewport reader. */
async function viewportHoldApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  if (ctx.readMuxViewportHold) {
    return gradeMuxViewportHold(await ctx.readMuxViewportHold())
  }
  if (ctx.mux === "tmux" || ctx.mux === "screen") {
    return notTestedResult("multiplexer viewport hold retains the manual recipe", { mux: ctx.mux })
  }
  const reader = heldViewportReader(ctx)
  if (!reader) {
    return notTestedResult("viewport output hold has no qualified owned viewport reader", {
      readHeldViewport: Boolean(ctx.readHeldViewport),
      readViewportReference: Boolean(ctx.readViewportReference),
      viewportScroll: ctx.viewportScroll?.route ?? null,
      capture: Boolean(ctx.capture),
      input: Boolean(ctx.input),
      readInput: Boolean(ctx.readInput),
    })
  }
  return heldViewportHoldOutput(ctx, reader)
}

/**
 * An App history reader that has no reading this run, by name: its own per-run control failed, or
 * the app answered nothing. The App history probe records the reason and leaves the cell todo; any
 * other error from a reader stays an error.
 */
export class ScrollbackReadingUnavailable extends Error {
  override name = "ScrollbackReadingUnavailable"
}

export function unavailableScrollbackReading(error: unknown): NotTestedCoverageResult {
  if (!(error instanceof ScrollbackReadingUnavailable)) throw error
  return notTestedResult(`owned scrollback history reader has no reading: ${error.message}`, {})
}

/** The App reader uses the existing library history criteria, with same-path controls. */
async function appHistory(ctx: TermProbeSource, total: boolean): Promise<ProbeCallbackResult> {
  if (!ctx.getScrollback) return notTestedResult("owned scrollback history reader", {})
  try {
    return await appHistoryReadings(ctx, ctx.getScrollback, total)
  } catch (error) {
    return unavailableScrollbackReading(error)
  }
}

async function appHistoryReadings(
  ctx: TermProbeSource,
  read: NonNullable<TermProbeSource["getScrollback"]>,
  total: boolean,
): Promise<ProbeCallbackResult> {
  const refusal = tooSmall(ctx, 1, `line ${ctx.rows + 9}`.length, "Scrollback fixture")
  if (refusal) return refusal
  ctx.write("\x1b[0m\x1b[2J\x1b[H")
  if (!(await ctx.queryCursorPosition())) return replyFailure("No cursor reply to fence scrollback baseline output")
  const historyReset = ctx.resetScrollback ? await ctx.resetScrollback() : undefined
  const resetEvidence = historyReset !== undefined ? { historyReset } : {}
  // Fill every visible row once without scrolling so readers that trim trailing empty lines
  // (cmux, Terminal.app) already count the full screen at baseline before the no-overflow control (#34529).
  for (let i = 0; i < ctx.rows - 1; i++) ctx.write("s\r\n")
  ctx.write("s")
  if (!(await ctx.queryCursorPosition())) return replyFailure("No cursor reply to fence scrollback baseline fill")
  const baseline = await read()
  if (!validSize(baseline.totalLines, 0)) {
    return notTestedResult("scrollback reader geometry differs from measured screen", {
      ...resetEvidence,
      baseline,
      rows: ctx.rows,
    })
  }
  if (historyReset !== undefined) {
    const screenRows = baseline.screenLines ?? ctx.rows
    const postResetHistory = baseline.totalLines - screenRows
    if (postResetHistory < 0) {
      return notTestedResult("scrollback reader geometry differs from measured screen", {
        ...resetEvidence,
        baseline,
        rows: ctx.rows,
      })
    }
    if (postResetHistory !== 0) {
      return notTestedResult(`owned history reset left ${postResetHistory} lines`, {
        ...resetEvidence,
        baseline,
        history: postResetHistory,
        rows: ctx.rows,
      })
    }
  }
  const requiredGrowth = total ? 10 : 1
  if (baseline.capacity !== undefined) {
    const screenRows = baseline.screenLines ?? ctx.rows
    const history = baseline.totalLines - screenRows
    if (!validSize(baseline.capacity, 0) || history < 0) {
      return notTestedResult("scrollback reader geometry differs from measured screen", {
        ...resetEvidence,
        baseline,
        rows: ctx.rows,
      })
    }
    if (history + requiredGrowth > baseline.capacity) {
      return notTestedResult(
        `history at ${history} of capacity ${baseline.capacity} before the test; growth of ${requiredGrowth} cannot be observed`,
        { ...resetEvidence, baseline, history, capacity: baseline.capacity, requiredGrowth, rows: ctx.rows },
      )
    }
  }
  ctx.write("\x1b[H")
  for (let i = 0; i < ctx.rows - 1; i++) ctx.write("c\r\n")
  if (!(await ctx.queryCursorPosition())) return replyFailure("No cursor reply to fence no-overflow control")
  const control = await read()
  if (control.totalLines !== baseline.totalLines) {
    return notTestedResult("no-overflow output changed the retained history count", {
      ...resetEvidence,
      baseline,
      control,
    })
  }
  ctx.write("\x1b[H")
  const lineCount = ctx.rows + 10
  for (let i = 0; i < lineCount; i++) ctx.write(`line ${i}\r\n`)
  if (!(await ctx.queryCursorPosition())) return replyFailure("No cursor reply to fence scrollback overflow output")
  const scroll = await read()
  if (!validSize(scroll.totalLines, 0)) {
    return notTestedResult("scrollback reader geometry changed after overflow", {
      ...resetEvidence,
      baseline,
      control,
      scroll,
    })
  }
  if (scroll.totalLines === baseline.totalLines) {
    return notTestedResult(
      "retained history count did not change after the overflow lines; no same-path control shows this reader counts history",
      {
        ...resetEvidence,
        baseline,
        control,
        lineCount,
        scroll,
        rows: ctx.rows,
        geometrySource: "rows from run geometry",
      },
    )
  }
  return parserStateResult(
    total ? scroll.totalLines - baseline.totalLines >= lineCount - ctx.rows : scroll.totalLines > baseline.totalLines,
    total
      ? "Measured history grows by at least the overflow beyond the screen"
      : "Written lines increase measured scrollback history",
    {
      ...resetEvidence,
      baseline,
      control,
      lineCount,
      scroll,
      rows: ctx.rows,
      geometrySource: "rows from run geometry",
    },
  )
}

export const scrollbackProbes: ProbeDefinition[] = [
  {
    ...probe(
      "scrollback.accumulate",
      (ctx) => {
        const baseline = ctx.getScrollback()
        const rows = baseline.screenLines
        if (!validSize(rows, 1) || !validSize(ctx.cols, `line ${rows + 9}`.length)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "insufficient-evidence" }],
          }
        }
        for (let i = 0; i < rows + 10; i++) ctx.feed(`line ${i}\r\n`)
        const scroll = ctx.getScrollback()
        if (scroll.totalLines === baseline.totalLines) {
          const retained = scroll.totalLines - scroll.screenLines
          const state = { baseline, scroll }
          return (
            noHostHistoryResult(ctx, "Written lines increase measured scrollback history", retained, state) ??
            notTestedResult(
              "retained history count did not change after the overflow lines; no same-path control shows this reader counts history",
              state,
            )
          )
        }
        return parserStateResult(
          scroll.totalLines > baseline.totalLines,
          "Written lines increase measured scrollback history",
          { baseline, scroll },
        )
      },
      async (ctx) => {
        const heldReader = heldViewportReader(ctx)
        if (heldReader) return heldAccumulate(ctx, heldReader)
        const heldTodo = heldViewportReadTodo(ctx)
        if (heldTodo) return heldTodo
        if (ctx.scrollbackProbeTodo) return notTestedResult(ctx.scrollbackProbeTodo, {})
        if (ctx.getScrollback) return appHistory(ctx, false)
        const capture = ctx.capture
        if (capture) {
          const refusal = tooSmall(ctx, 3, `line-${ctx.rows + 9}`.length, "Scrollback fixture")
          if (refusal) return refusal
          try {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
            ctx.write("TOP\r\nline-0\r\nline-1")
            const control = await capture({
              role: "control",
              label: "Before overflow: TOP marker on row 1 with two written lines",
            })
            // Start below row 1 so TOP scrolls off only when the screen actually scrolls; a home
            // here would overwrite TOP and make its disappearance no scrolling control.
            ctx.write("\x1b[2;1H")
            const lineCount = ctx.rows + 10
            for (let i = 0; i < lineCount; i++) ctx.write(`line-${i}\r\n`)
            const target = await capture({
              role: "target",
              label: `After writing ${lineCount} lines: TOP has scrolled off the top and row 1 shows an advanced line-N`,
            })
            return {
              pass: false,
              response: JSON.stringify({
                rows: ctx.rows,
                cols: ctx.cols,
                lineCount,
                control: control.label,
                target: target.label,
              }),
              criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
              tests: [
                {
                  id: "review",
                  status: "probe-todo",
                  reason:
                    "A line numbering beyond the TOP control shows the viewport scrolled past one screen; whether the terminal retained those lines as scrollback history, and how many, is not readable from the screen",
                },
              ],
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "screenshot",
                screenshotRef: target.ref,
                frames: [control, target],
                note: "A line numbering beyond the TOP control shows the viewport scrolled past one screen; whether the terminal retained those lines as scrollback history, and how many, is not readable from the screen",
              },
            }
          } finally {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
          }
        }
        const refusal = tooSmall(ctx, 1, `line-${ctx.rows + 9}`.length, "Scrollback fixture")
        if (refusal) return refusal
        const rows = ctx.rows
        ctx.write("\x1b[2J\x1b[H") // clear + home
        const lineCount = rows + 10
        for (let i = 0; i < lineCount; i++) {
          ctx.write(`line-${i}\n`)
        }
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        return {
          pass: false,
          response: JSON.stringify(pos),
          criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
          tests: [
            { id: "review", status: "probe-todo", reason: "Cursor position does not measure scrollback history" },
          ],
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "Cursor position does not measure scrollback history",
          },
        }
      },
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "scrollback.total-lines",
      (ctx) => {
        const baseline = ctx.getScrollback()
        const rows = baseline.screenLines
        if (!validSize(rows, 1) || !validSize(ctx.cols, `line ${rows + 9}`.length)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "insufficient-evidence" }],
          }
        }
        const lineCount = rows + 10
        for (let i = 0; i < lineCount; i++) ctx.feed(`line ${i}\r\n`)
        const scroll = ctx.getScrollback()
        if (scroll.totalLines === baseline.totalLines) {
          const retained = scroll.totalLines - scroll.screenLines
          const state = { baseline, lineCount, scroll }
          const expected = "Measured history grows by at least the overflow beyond the screen"
          return (
            noHostHistoryResult(ctx, expected, retained, state) ??
            notTestedResult(
              "retained history count did not change after the overflow lines; no same-path control shows this reader counts history",
              state,
            )
          )
        }
        return parserStateResult(
          scroll.totalLines - baseline.totalLines >= lineCount - rows,
          "Measured history grows by at least the overflow beyond the screen",
          { baseline, lineCount, scroll },
        )
      },
      async (ctx) => {
        const heldReader = heldViewportReader(ctx)
        if (heldReader) return heldTotalLines(ctx, heldReader)
        const heldTodo = heldViewportReadTodo(ctx)
        if (heldTodo) return heldTodo
        if (ctx.scrollbackProbeTodo) return notTestedResult(ctx.scrollbackProbeTodo, {})
        if (ctx.getScrollback) return appHistory(ctx, true)
        const capture = ctx.capture
        if (capture) {
          const refusal = tooSmall(ctx, 5, `total-${ctx.rows + 9}`.length, "Scrollback fixture")
          if (refusal) return refusal
          try {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
            ctx.write("TOP")
            const control = await capture({
              role: "control",
              label: "Before overflow: TOP marker on row 1 with no history written",
            })
            // Start below row 1 so TOP is not overwritten before scrolling can be observed.
            ctx.write("\x1b[2;1H")
            const lineCount = ctx.rows + 10
            for (let i = 0; i < lineCount; i++) ctx.write(`total-${i}\n`)
            const target = await capture({
              role: "target",
              label: `After writing ${lineCount} lines: TOP has scrolled off, showing total lines exceeded one screen`,
            })
            return {
              pass: false,
              response: JSON.stringify({
                rows: ctx.rows,
                cols: ctx.cols,
                lineCount,
                control: control.label,
                target: target.label,
              }),
              criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
              tests: [
                {
                  id: "review",
                  status: "probe-todo",
                  reason:
                    "The TOP control leaving the top of the screen after more lines than a screen can hold shows the viewport scrolled past its height; retained-history existence and count are not readable from the screen",
                },
              ],
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "screenshot",
                screenshotRef: target.ref,
                frames: [control, target],
                note: "The TOP control leaving the top of the screen after more lines than a screen can hold shows the viewport scrolled past its height; retained-history existence and count are not readable from the screen",
              },
            }
          } finally {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
          }
        }
        const refusal = tooSmall(ctx, 5, `total-${ctx.rows + 9}`.length, "Scrollback fixture")
        if (refusal) return refusal
        ctx.write("\x1b[2J\x1b[H") // clear
        for (let i = 0; i < ctx.rows + 10; i++) ctx.write(`total-${i}\n`)
        ctx.write("\x1b[5;1H") // move to row 5
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        return {
          pass: false,
          response: JSON.stringify(pos),
          criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
          tests: [
            { id: "review", status: "probe-todo", reason: "Cursor position does not measure total scrollback lines" },
          ],
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "Cursor position does not measure total scrollback lines",
          },
        }
      },
    ),
    termNeedsGeometry: true,
    // 34645: the held-viewport arm takes about 18 raw frames and 10 key posts (0.92 s median capture gap measured
    // on Linux, 34641); 90 s holds that with headroom until the hosted macOS run measures it.
    wallMs: HELD_VIEWPORT_WALL_MS,
  },

  ...regionReadbackProbes(scrollbackReadbackRows),
  {
    ...probe("scrollback.alt-screen", altScreenSeparateScrollbackLib, altScreenSeparateScrollbackTerm, "screenshot"),
    termNeedsGeometry: true,
    // The held arm takes about 21 pictures at 0.92 s each; the 30 s default is too short for it (#44175 8).
    wallMs: HELD_VIEWPORT_WALL_MS,
    // The counts decide the row, but "the primary row came back" is the measured characters of that row in both
    // arms, so the row keeps the character claim its grid readback carried (#45532 case 3).
    textClaim: "characters",
    libAssertionType: "buffer_state",
  },
  {
    // Measured spans: WezTerm 96.1 s, Alacritty 74.9 s, Ghostty 65.4 s, Kitty 54.3 s.
    // 180 s is the headroom past 96.1 s. The 30 s default stays for the rest of the suite (@cto 2f538d50).
    ...probe("scrollback.viewport-hold-output", viewportHold, viewportHoldApp, "screenshot"),
    libAssertionType: "buffer_state",
    termNeedsGeometry: true,
    termNeedsDisposable: true,
    wallMs: 180_000,
  },
]
