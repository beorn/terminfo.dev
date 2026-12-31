import type { ProbeDefinition } from "./types.ts"
import { DECIDED_ON } from "./deciding-calls.ts"
import {
  activeScreenRow,
  ambiguousWidthUnder,
  declaredUntestableResult,
  notTestedResult,
  replyFailure,
  parserStateResult,
  probe,
  utf8DecodingRefusal,
  validSize,
  renderedWidthFailure,
  graphemeModeQualifier,
  measureUnderGraphemeMode,
  triedUnderGraphemeMode,
  columnsWord,
  type GraphemeAttempt,
} from "./helpers.ts"

export const unicodeProbes: ProbeDefinition[] = [
  {
    ...probe(
      "unicode.east-asian-ambiguous",
      (ctx) => {
        const locale = ctx.locale?.() ?? null
        const under = ambiguousWidthUnder(locale)
        if ("untestable" in under) return declaredUntestableResult(under.untestable, { locale })
        const expected = `ASCII seed/control is preserved; ambiguous symbol advances ${under.expected} cell before X, as ${locale}'s wcwidth gives`
        if (!validSize(ctx.cols, 4)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Need at least four columns for width controls" }],
          }
        }
        ctx.feed("\x1b[1;1H\x1b[2KAQ")
        const before = Array.from({ length: 2 }, (_, col) => ctx.getCell(0, col).char)
        if (before.join("") !== "AQ") {
          return parserStateResult(null, expected, { before }, "ASCII seed was not measured before ambiguous sample")
        }
        ctx.feed("\x1b[1;1H")
        const cursor = ctx.getCursor()
        const setup = [{ x: cursor.x, y: cursor.y }]
        if (cursor.x !== 0 || cursor.y !== 0) {
          return parserStateResult(null, expected, { before, setup }, "Target CUP did not reach sample start")
        }
        ctx.feed("●X")
        const after = Array.from({ length: 4 }, (_, col) => ctx.getCell(0, col).char)
        const marker = after.indexOf("X")
        if (marker < 0 || after.lastIndexOf("X") !== marker) {
          return parserStateResult(
            null,
            expected,
            { before, setup, after, locale },
            "Sentinel X was not exposed exactly once after the sample",
          )
        }
        const width = marker
        return parserStateResult(width === under.expected, expected, { before, setup, after, locale, width })
      },
      async (ctx) => {
        const reading = ctx.localeReading?.()
        const locale = reading ? reading.locale : (ctx.locale?.() ?? null)
        const windowsOs = reading?.source === "windows-os"
        const localeEvidence = windowsOs
          ? {
              locale,
              localeSource: reading.source,
              languageTag: reading.languageTag ?? null,
              outputCodePage: reading.outputCodePage ?? null,
              ...(reading.reason !== undefined && { localeReason: reading.reason }),
            }
          : { locale }
        const under = ambiguousWidthUnder(locale)
        if ("untestable" in under) {
          return locale
            ? declaredUntestableResult(under.untestable, localeEvidence)
            : notTestedResult(reading?.reason ?? under.untestable, localeEvidence)
        }
        if (!validSize(ctx.cols, 3)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Fixture needs at least 3 columns" }],
          }
        }
        // The row grades the rendered width of a plainly written ambiguous glyph, so it assumes
        // the run decodes plain UTF-8: an 8-bit run measures bytes, not columns (#28752, #28828).
        const decoding = await utf8DecodingRefusal(ctx, "unicode.east-asian-ambiguous")
        if (decoding) return decoding
        const width = await ctx.measureRenderedWidth("●")
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "unicode.east-asian-ambiguous", "sample", JSON.stringify({ width }))
        }
        const pass = width === under.expected
        const osNote = windowsOs
          ? ` (Windows OS: languageTag=${reading.languageTag}, outputCodePage=${reading.outputCodePage})`
          : ""
        return {
          pass,
          note: `width=${width}; ${locale}'s wcwidth gives ${under.expected}${osNote}`,
          response: JSON.stringify({ width, ...localeEvidence, expected: under.expected }),
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected: `width ${under.expected}, as ${locale}'s wcwidth gives`,
              observed: JSON.stringify({ width, ...localeEvidence }),
              [DECIDED_ON]: { sent: "●", read: width },
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  {
    ...probe(
      "unicode.grapheme-cursor",
      (ctx) => {
        if (!validSize(ctx.cols, 3)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Need at least three measured columns" }],
          }
        }
        const sample = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
        ctx.feed("\x1b[1;1H\x1b[2KAB")
        const before = Array.from({ length: 2 }, (_, col) => ctx.getCell(0, col).char)
        if (before.join("") !== "AB") {
          return parserStateResult(null, "ZWJ sample occupies two cells", { before }, "ASCII seed was not measured")
        }
        // Default mode first; a miss tries DECSET 2027 only when the terminal knows the mode (#45557, @cpo/term ef7ef92c).
        const states: object[] = []
        let lastState: object = { before }
        const attempt = (): GraphemeAttempt<{ passed: boolean; state: object }> => {
          ctx.feed("\x1b[1;1H\x1b[2K\x1b[1;1H")
          const cursorBefore = ctx.getCursor()
          if (cursorBefore.x !== 0 || cursorBefore.y !== 0) {
            return { unmeasured: "Target CUP did not reach sample start" }
          }
          ctx.feed(sample)
          const cursor = ctx.getCursor()
          const cell = ctx.getCell(0, 0)
          const state = { before, setup: [{ x: cursorBefore.x, y: cursorBefore.y }], cursor, cell }
          lastState = state
          states.push(state)
          return {
            reading: { passed: cursor.y === 0 && cursor.x === 2 && cell.wide && cell.char.length > 0, state },
          }
        }
        const outcome = measureUnderGraphemeMode(ctx, attempt, (reading) => reading.passed)
        const response = {
          default: states[0],
          ...(states[1] === undefined ? {} : { withMode: states[1] }),
          ...(outcome.decrpm === null ? {} : { decrpm: outcome.decrpm }),
        }
        if (outcome.kind === "unmeasured") {
          return parserStateResult(null, "ZWJ sample occupies two cells", { ...lastState, ...response }, outcome.why)
        }
        const pass = outcome.kind === "passed"
        return parserStateResult(
          pass,
          "ZWJ sample occupies two cells",
          response,
          pass
            ? outcome.retried
              ? graphemeModeQualifier.text
              : undefined
            : `The ZWJ sample did not occupy two cells with one wide cursor advance; ${outcome.why}`,
        )
      },
      triedUnderGraphemeMode(async (ctx) => {
        if (!validSize(ctx.cols, 3)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Fixture needs at least 3 columns" }],
          }
        }
        // The claim compares a plainly written ZWJ sequence, so it assumes the run decodes plain
        // UTF-8: an 8-bit run counts bytes where the row counts columns (#28752, #28828).
        const decoding = await utf8DecodingRefusal(ctx, "unicode.grapheme-cursor")
        if (decoding) return decoding
        const width = await ctx.measureRenderedWidth("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")
        if (typeof width !== "number") {
          return renderedWidthFailure(width, "unicode.grapheme-cursor", "sample", JSON.stringify({ width }))
        }
        return {
          pass: width === 2,
          note: width === 2 ? undefined : `The emoji took ${columnsWord(width)} instead of two.`,
          response: String(width),
          observation: {
            outcome: width === 2 ? "supported" : "unsupported",
            assertionType: "query_reply",
            ...(width === 2 ? {} : { note: `The emoji took ${columnsWord(width)} instead of two.` }),
          },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: width === 2 ? "positive" : "negative",
              expected: "2",
              observed: String(width),
              [DECIDED_ON]: { sent: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", read: width },
            },
          ],
        }
      }),
      "query_reply",
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  {
    ...probe(
      "unicode.wrap-boundary",
      (ctx) => {
        if (!validSize(ctx.cols, 2) || !validSize(ctx.getScrollback().screenLines, 2)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Need at least two columns and two screen rows" }],
          }
        }
        const expected = "Wide CJK character wraps from final column to row 2 while ASCII control is preserved"
        ctx.feed("\x1b[1;1H\x1b[2J")
        ctx.feed("A".repeat(ctx.cols))
        const screenTop = activeScreenRow(ctx, 0)
        const before = Array.from({ length: ctx.cols }, (_, col) => ctx.getCell(screenTop, col).char)
        if (before.some((char) => char !== "A")) {
          return parserStateResult(null, expected, { before }, "ASCII row seed was not measured")
        }
        ctx.feed(`\x1b[1;${ctx.cols}H`)
        const cursor = ctx.getCursor()
        const setup = [{ x: cursor.x, y: cursor.y }]
        if (cursor.x !== ctx.cols - 1 || cursor.y !== 0) {
          return parserStateResult(null, expected, { before, setup }, "Target CUP did not reach final column")
        }
        ctx.feed("\u4e2d")
        const afterTop = activeScreenRow(ctx, 0)
        const after = [ctx.getCell(afterTop, ctx.cols - 1).char, ctx.getCell(afterTop + 1, 0).char]
        const control = ctx.getCell(afterTop, 0).char
        const pass = control === "A" && after[1] === "\u4e2d"
        return parserStateResult(pass, expected, { before, setup, control, after })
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
                reason: `Wide-wrap fixture needs at least 2x2, measured ${ctx.rows}x${cols}`,
              },
            ],
          }
        }
        // The row grades the cursor advance of a plainly written CJK glyph, so it assumes the run
        // decodes plain UTF-8: an 8-bit run advances by bytes (#28752, #28828).
        const decoding = await utf8DecodingRefusal(ctx, "unicode.wrap-boundary")
        if (decoding) return decoding
        const seed = "\x1b[1;1H\x1b[2J" + "A".repeat(cols - 1)
        const expected = "Wide character advances to row 2 from the last column verified by ASCII wrapping"
        ctx.write(seed)
        const edge = await ctx.queryCursorPosition()
        if (!edge) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        ctx.write("AB")
        const ascii = await ctx.queryCursorPosition()
        if (edge.row !== 1 || edge.col !== cols || ascii?.row !== 2 || ascii.col !== 2) {
          return notTestedResult("ASCII did not wrap at the recorded right edge", { cols, edge, ascii })
        }
        ctx.write(seed + "\u4e2d")
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        const measured = { cols, edge, ascii, pos }
        if (pos.col < 1 || pos.col > cols || (pos.row !== 1 && pos.row !== 2)) {
          return notTestedResult("Wide character cursor report disagrees with the verified grid", measured)
        }
        return parserStateResult(pos.row === 2, expected, measured, undefined, undefined, "query_reply")
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  {
    ...probe(
      "unicode.tab-stops",
      (ctx) => {
        if (!validSize(ctx.cols, 10)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Need at least ten measured columns" }],
          }
        }
        try {
          ctx.feed("\x1b[3g\x1b[1;9H\x1bH\x1b[1;1H\x1b[2K")
          ctx.feed("AB")
          const before = Array.from({ length: 2 }, (_, col) => ctx.getCell(0, col).char)
          if (before.join("") !== "AB") {
            return parserStateResult(
              null,
              "A at column 1; B after tab at configured column 9",
              { before },
              "ASCII seed was not measured",
            )
          }
          ctx.feed("\x1b[1;1H")
          const cursor = ctx.getCursor()
          const setup = [{ x: cursor.x, y: cursor.y }]
          if (cursor.x !== 0 || cursor.y !== 0) {
            return parserStateResult(
              null,
              "A at column 1; B after tab at configured column 9",
              { before, setup },
              "Target CUP did not reach tab sample start",
            )
          }
          ctx.feed("A\tB")
          const after = Array.from({ length: 10 }, (_, col) => ctx.getCell(0, col).char)
          return parserStateResult(after[8] === "B", "A at column 1; B after tab at configured column 9", {
            before,
            setup,
            after,
          })
        } finally {
          let restore = "\x1b[3g"
          for (let col = 9; col <= ctx.cols; col += 8) restore += `\x1b[1;${col}H\x1bH`
          ctx.feed(restore + "\x1b[1;1H")
        }
      },
      async (ctx) => {
        if (!validSize(ctx.cols, 10)) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Fixture needs at least 10 columns" }],
          }
        }
        try {
          ctx.write("\x1b[3g\x1b[1;9H\x1bH\x1b[1;1H\x1b[2K")
          ctx.write("A")
          const letter = await ctx.queryCursorPosition()
          if (!letter) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          ctx.write("\tB")
          const pos = await ctx.queryCursorPosition()
          if (!pos) {
            return replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            )
          }
          const measured = { letter, pos }
          // The control: "A" alone ends at 1;2 and "B" moves on from there, whatever the tab does. Positions that don't
          // fit the two letters answer something else, so they decide nothing about the tab (#34529).
          if (letter.row !== 1 || letter.col !== 2 || pos.row !== 1 || pos.col <= letter.col) {
            return notTestedResult("The cursor positions around the tab do not fit the two letters written", measured)
          }
          const pass = pos.col === 10
          return {
            pass,
            response: JSON.stringify(pos),
            note: pass
              ? undefined
              : `cursor at col ${pos.col}, expected 10 (A + tab to 9 + B); A alone ended at col ${letter.col}`,
            observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
            assertions: [
              {
                assertionType: "query_reply" as const,
                kind: pass ? "positive" : "negative",
                expected: "cursor column 10 after tab",
                observed: JSON.stringify(pos),
              },
            ],
          }
        } finally {
          let restore = "\x1b[3g"
          for (let col = 9; col <= ctx.cols; col += 8) restore += `\x1b[1;${col}H\x1bH`
          ctx.write(restore + "\x1b[1;1H")
        }
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },
]
