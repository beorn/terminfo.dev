import {
  frameDigests,
  type ProbeDefinition,
  type ProbeCallbackResult,
  type TermProbeSource,
  type LibProbeSource,
} from "./types.ts"
import {
  cursorProbe,
  HEADLESS_OBSERVABLE_REVIEW,
  queryCursorStyle,
  focusWithPlainKeyReadback,
  decrpmReading,
  declaredUntestableResult,
  notTestedResult,
  recognizedNotTestedResult,
  parserStateResult,
  probe,
  replyFailure,
  sentinelSilenceResult,
  methodUnavailable,
  queryDecrpm,
  type DecrpmPs,
} from "./helpers.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"
import {
  captureRegionCallbackResult,
  captureStabilityPair,
  collectorRegionRead,
  cropPositionRefusal,
  queryPixelGeometry,
  type RegionReadback,
} from "./region-readback.ts"
import { raiseRefusedCapture } from "./refused-capture.ts"

function appendNote(result: ProbeCallbackResult, reply: string): ProbeCallbackResult {
  const note = (prior?: string) => (prior ? `${prior}; ${reply}` : reply)
  if (result.observation) {
    return {
      ...result,
      note: note(result.note),
      observation: { ...result.observation, note: note(result.observation.note) },
    }
  }
  if (result.notTested) {
    return {
      ...result,
      note: note(result.note),
      notTested: { ...result.notTested, noObservable: note(result.notTested.noObservable) },
    }
  }
  return {
    ...result,
    note: note(result.note),
    tests: result.tests.map((test) => ({ ...test, reason: note(test.reason) })),
  }
}

/**
 * CUP inside a DECSTBM region with DECOM on is region-relative, so the marker must land on the
 * physical row the region starts at. This is a painted glyph on a physical row, not CPR: CPR stays
 * region-relative under DECOM and cannot place the cell. Same three-frame shape as the editing specs.
 */
const CURSOR_CUP_SCROLL_REGION_READBACK: Omit<RegionReadback, "pixelGeometry"> = {
  region: { top: 5, left: 1, bottom: 5, right: 2 },
  sentinel: { row: 1, col: 1 },
  cursorRow: 16,
  seed: "\x1b[0m\x1b[2J\x1b[H\x1b[16;1H",
  edit: "\x1b[5;15r\x1b[?6h\x1b[1;1H<\x1b[?6l\x1b[r\x1b[16;1H",
  expected: "\x1b[0m\x1b[2J\x1b[H\x1b[5;1H<\x1b[16;1H",
  timeoutMs: 5000,
  pollMs: 250,
  minRows: 16,
  minCols: 3,
}

function headlessPosition(ctx: LibProbeSource, row: number, col: number): ProbeCallbackResult {
  const cursor = ctx.getCursor()
  return parserStateResult(cursor.y === row && cursor.x === col, `cursor row=${row}, col=${col} (0-based)`, cursor)
}

function headlessSavedCursor(
  ctx: LibProbeSource,
  initial: { row: number; col: number },
  displaced: { row: number; col: number },
  save: string,
  restore: string,
  tested = restore,
): ProbeCallbackResult {
  ctx.feed(`\x1b[${initial.row};${initial.col}H`)
  const setup = ctx.getCursor()
  if (setup.y !== initial.row - 1 || setup.x !== initial.col - 1) {
    return {
      pass: false,
      response: JSON.stringify({ setup }),
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "buffer_state",
        note: "Save fixture initial CUP was not measured at its target",
      },
    }
  }
  ctx.feed(save)
  ctx.feed(`\x1b[${displaced.row};${displaced.col}H`)
  const displacedPosition = ctx.getCursor()
  if (displacedPosition.y !== displaced.row - 1 || displacedPosition.x !== displaced.col - 1) {
    ctx.feed(restore)
    return {
      pass: false,
      response: JSON.stringify({ setup, displaced: displacedPosition }),
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "buffer_state",
        note: "Save fixture displacement was not measured at its target",
      },
    }
  }
  ctx.feed(restore)
  const final = ctx.getCursor()
  return decidedOn(
    { sent: tested, read: final },
    parserStateResult(
      final.y === initial.row - 1 && final.x === initial.col - 1,
      `saved cursor returns to row ${initial.row - 1}, col ${initial.col - 1}`,
      { setup, displaced: displacedPosition, final },
    ),
  )
}

async function appSavedCursor(
  ctx: TermProbeSource,
  initial: { row: number; col: number },
  displaced: { row: number; col: number },
  save: string,
  restore: string,
  tested = restore,
): Promise<ProbeCallbackResult> {
  ctx.write(`\x1b[${initial.row};${initial.col}H`)
  const setup = await ctx.queryCursorPosition()
  if (!setup || setup.row !== initial.row || setup.col !== initial.col) {
    return {
      pass: false,
      response: JSON.stringify({ setup }),
      ...(setup === null
        ? replyFailure("no parsable cursor position reply; the public projection returned null and retained no bytes")
        : {
            observation: {
              outcome: "inconclusive",
              reason: setup ? "insufficient-evidence" : "no-response",
              assertionType: "query_reply",
              note: "Save fixture initial CUP was not measured at its target",
            },
          }),
    }
  }
  ctx.write(save)
  let restored = false
  try {
    ctx.write(`\x1b[${displaced.row};${displaced.col}H`)
    const displacedPosition = await ctx.queryCursorPosition()
    if (!displacedPosition || displacedPosition.row !== displaced.row || displacedPosition.col !== displaced.col) {
      return {
        pass: false,
        response: JSON.stringify({ setup, displaced: displacedPosition }),
        ...(displacedPosition === null
          ? replyFailure("no parsable cursor position reply; the public projection returned null and retained no bytes")
          : {
              observation: {
                outcome: "inconclusive",
                reason: displacedPosition ? "insufficient-evidence" : "no-response",
                assertionType: "query_reply",
                note: "Save fixture displacement was not measured at its target",
              },
            }),
      }
    }
    ctx.write(restore)
    restored = true
    const final = await ctx.queryCursorPosition()
    const response = JSON.stringify({ setup, displaced: displacedPosition, final })
    if (!final) {
      return {
        response,
        ...replyFailure("no parsable cursor position reply; the public projection returned null and retained no bytes"),
      }
    }
    const pass = final.row === initial.row && final.col === initial.col
    return {
      pass,
      response,
      observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: pass ? "positive" : "negative",
          expected: `saved cursor returns to ${initial.row};${initial.col} after measured displacement`,
          observed: response,
          [DECIDED_ON]: { sent: tested, read: final },
        },
      ],
    }
  } finally {
    if (!restored) ctx.write(restore)
  }
}

function decScreenWithoutCursorStyle(ctx: LibProbeSource): boolean {
  const id = ctx.runtimeIdentity
  if (id?.kind !== "js" || id.runtimeFormat !== "js" || id.engineVersion !== "0.17.1") return false
  const source = id.integrity
  // Both Screen interfaces expose cursor position and visibility. Neither stores a cursor shape.
  return (
    source.kind === "source" &&
    source.cleanTree === true &&
    source.repository === "git@github.com:beorn/vterm.git" &&
    source.sharedTreeOid === "946dd90f916da9221c00ba3428d9e34dacb16725" &&
    ((ctx.backendName === "vt100" && source.treeOid === "9c50019802c9662a0178b6f32c74f56abd7b8dc7") ||
      (ctx.backendName === "vt220" && source.treeOid === "7195720d6b2adca146a8f8b735c56031f2de1ff1"))
  )
}
/** The reason for a reverse-wrap No when the backspace goes back with mode 45 set and reset alike. */
const REVERSES_EITHER_WAY = "Backspace reversed the wrap with mode 45 reset too; mode 45 does not switch it"

export const cursorProbes: ProbeDefinition[] = [
  // CUP — cursor absolute position (1-based params → 0-based termless)
  cursorProbe("cursor.move.absolute", "", "\x1b[5;10H", { row: 4, col: 9 }, { row: 0, col: 0 }),

  // CUP with no args — home
  cursorProbe("cursor.move.home", "ABC", "\x1b[H", { row: 0, col: 0 }, { row: 0, col: 3 }),

  // CUF — cursor forward
  cursorProbe("cursor.move.forward", "", "\x1b[5C", { row: 0, col: 5 }, { row: 0, col: 0 }),

  // CUB — cursor back
  cursorProbe("cursor.move.back", "ABC", "\x1b[2D", { row: 0, col: 1 }, { row: 0, col: 3 }),

  // CUD — cursor down
  cursorProbe("cursor.move.down", "", "\x1b[3B", { row: 3, col: 0 }, { row: 0, col: 0 }),

  // CUU — cursor up
  cursorProbe("cursor.move.up", "\x1b[5B", "\x1b[2A", { row: 3, col: 0 }, { row: 5, col: 0 }),

  // DECTCEM — cursor hide
  {
    ...probe(
      "cursor.hide",
      (ctx) => {
        const before = ctx.getCursor().visible
        const expected = "Cursor parser visibility changes from shown to hidden and its initial state is restored"
        if (before === null) {
          return parserStateResult(null, expected, { before }, "Initial cursor visibility readback is unavailable")
        }
        let shown: boolean | null = null
        let hidden: boolean | null = null
        try {
          ctx.feed("\x1b[?25h")
          shown = ctx.getCursor().visible
          if (shown === true) {
            ctx.feed("\x1b[?25l")
            hidden = ctx.getCursor().visible
          }
        } finally {
          ctx.feed(before ? "\x1b[?25h" : "\x1b[?25l")
        }
        const restored = ctx.getCursor().visible
        const qualified = shown === true && hidden !== null && restored === before
        return parserStateResult(
          qualified ? hidden === false : null,
          expected,
          { before, shown, hidden, restored },
          qualified
            ? "Parser visibility state only; display pixels were not captured"
            : "Shown control, hidden readback or initial-state restoration was not established",
        )
      },
      async (ctx) => {
        const rows = ctx.rows
        const cols = ctx.cols
        const capture = ctx.capture
        if (!capture && Number.isSafeInteger(rows) && Number.isSafeInteger(cols) && rows >= 3 && cols >= 6) {
          raiseRefusedCapture(ctx, "Cursor pixel fixture needs capture")
        }
        if (!capture || !Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 3 || cols < 6) {
          const note = `Cursor pixel fixture needs capture and measured 3x6 geometry; measured ${rows}x${cols}`
          return {
            pass: false,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
          }
        }
        // The pixel arm is the strongest witness: when this run has a measured raster, hide the
        // cursor at a fixed cell and compare raw-pixel digests of exactly that cell across the
        // shown, hidden and restored frames. A terminal that cannot supply that proof falls back
        // to DECRQM mode 25, which reports the mode state rather than the display.
        const geometry = ctx.captureGeometry?.geometry
        if (capture && geometry) {
          const cells = { top: 2, left: 3, bottom: 2, right: 3 }
          try {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
            ctx.write("\x1b[1;1HCURSOR\x1b[2;1HL  R\x1b[2;3H\x1b[2 q\x1b[?25h")
            const control = await capture({
              role: "control",
              label: "Shown steady block cursor requested at row 2 column 3",
              cells,
              pixelGeometry: geometry,
            })
            ctx.write("\x1b[?25l")
            const hidden = await capture({
              role: "target",
              label: "Hidden cursor requested at the same cell",
              cells,
              pixelGeometry: geometry,
            })
            ctx.write("\x1b[?25h")
            const restored = await capture({
              role: "control",
              label: "Shown again at the same cell",
              cells,
              pixelGeometry: geometry,
            })
            const frames = [control, hidden, restored]
            // The assertion cites only the cursor-cell digests it decides on. Whole-raster
            // digests remain in the retained frames, but are not cell-level decision evidence.
            const digests = frames.map((frame) => ({ cells: frameDigests(frame).cells }))
            const rectangle = (frame: (typeof frames)[number]) =>
              frame.kind === "text-cells" ? frame.cellRectangle : frame.regionRectangle
            const rectangles = frames.map(rectangle)
            const observed = JSON.stringify({ rows, cols, cursor: { row: 2, col: 3 }, digests, rectangles })
            // Presence and text-cell metadata remain this caller's rules; pixel coordinates have one shared owner.
            const partialRectangles =
              rectangles.some((entry) => entry === undefined) && rectangles.some((entry) => entry !== undefined)
            const textRectanglesChanged =
              frames.some((frame) => frame.kind === "text-cells") &&
              new Set(rectangles.map((entry) => JSON.stringify(entry))).size !== 1
            if (digests.some((entry) => entry.cells === undefined) || partialRectangles || textRectanglesChanged) {
              const note =
                "Cursor pixel proof needs one cell-aligned raw-pixel digest per frame at the same rectangle; this capture supplied neither"
              return {
                pass: false,
                response: observed,
                observation: {
                  outcome: "inconclusive",
                  reason: "insufficient-evidence",
                  assertionType: "screenshot",
                  screenshotRef: hidden.ref,
                  frames,
                  note,
                },
                assertions: [{ assertionType: "screenshot" as const, kind: "positive", expected: note, observed }],
              }
            }
            const cropRefusal = cropPositionRefusal({
              id: "cursor.hide",
              compared: frames.map((frame) => ({
                role: frame.label,
                rectangle: frame.regionRectangle,
                ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
              })),
              response: observed,
              frames,
              screenshotRef: hidden.ref,
            })
            if (cropRefusal) return cropRefusal
            const shownDigest = digests[0]?.cells
            const hiddenDigest = digests[1]?.cells
            const restoredDigest = digests[2]?.cells
            if (shownDigest === undefined || hiddenDigest === undefined || restoredDigest === undefined) {
              throw new Error("cell digest guard did not narrow")
            }
            const changed = shownDigest !== hiddenDigest && hiddenDigest !== restoredDigest
            const returned = shownDigest === restoredDigest
            if (changed && returned) {
              return {
                pass: true,
                response: observed,
                observation: {
                  outcome: "supported",
                  assertionType: "screenshot",
                  screenshotRef: hidden.ref,
                  frames,
                  note: "The cursor cell's raw-pixel digest changed while hidden and matched the shown control after restore",
                },
                assertions: [
                  {
                    assertionType: "screenshot" as const,
                    kind: "positive",
                    expected:
                      "The cursor cell at row 2 column 3 has one pixel digest while the cursor is shown, a different digest while DECTCEM hides it, and the shown digest again after restore",
                    observed,
                  },
                ],
              }
            }
            if (!changed && returned) {
              const note =
                "Three equal digests cannot separate an absent, off-phase or unpainted cursor in the control from an ineffective hide; no visible-cursor control was established, so this is not a negative"
              return {
                pass: false,
                response: observed,
                observation: {
                  outcome: "inconclusive",
                  reason: "insufficient-evidence",
                  assertionType: "screenshot",
                  screenshotRef: hidden.ref,
                  frames,
                  note,
                },
                assertions: [{ assertionType: "screenshot" as const, kind: "positive", expected: note, observed }],
              }
            }
            const note =
              "Frames did not return to the shown control; a blink phase or another changing pixel cannot be separated from DECTCEM"
            return {
              pass: false,
              response: observed,
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "screenshot",
                screenshotRef: hidden.ref,
                frames,
                note,
              },
              assertions: [{ assertionType: "screenshot" as const, kind: "positive", expected: note, observed }],
            }
          } finally {
            // Return this owned window to its configured default, without claiming prior-style restoration.
            ctx.write("\x1b[0m\x1b[2J\x1b[H\x1b[?25h\x1b[0 q")
          }
        }
        // DECTCEM is DEC private mode 25; DECRQM reports shown/hidden without pixels.
        ctx.write("\x1b[?25h")
        const shown = await queryDecrpm(ctx, 25)
        if (shown !== null && shown !== 0) {
          ctx.write("\x1b[?25l")
          let hidden: DecrpmPs | null = null
          try {
            hidden = await queryDecrpm(ctx, 25)
          } finally {
            ctx.write(shown === 1 || shown === 3 ? "\x1b[?25h" : "\x1b[?25l")
          }
          if (hidden !== null && hidden !== 0) {
            // #38800 (ruling 56269cef, @cto c76dd6b9 and 0bd4d1a5): the reply never decides. Ps 4 (cannot be set)
            // refuses; a clean toggle or a permanently set reply (Ps 3) is recognition, never a pass. Only a raster
            // read of the cursor decides Supported.
            if (shown !== 4 && hidden !== 4 && ((shown === 1 && hidden === 2) || shown === 3 || hidden === 3)) {
              return recognizedNotTestedResult(
                `DECRQM mode 25 reads ${decrpmReading(shown)} after CSI ? 25 h and ${decrpmReading(hidden)} after CSI ? 25 l, and the cursor-visibility effect needs a measured raster of the cursor`,
                { shown: decrpmReading(shown), hidden: decrpmReading(hidden) },
              )
            }
            // The stored reading keeps the Ps (#30557 r2): permanently reset, or a show or hide that did not take, refuses.
            return {
              pass: false,
              response: JSON.stringify({ shown: decrpmReading(shown), hidden: decrpmReading(hidden) }),
              observation: { outcome: "unsupported", assertionType: "query_reply" },
              assertions: [
                {
                  assertionType: "query_reply" as const,
                  kind: "negative",
                  expected: "DECRQM mode 25 reports set after CSI ? 25 h and reset after CSI ? 25 l",
                  observed: `${decrpmReading(shown)} -> ${decrpmReading(hidden)}`,
                },
              ],
            }
          }
        }
        // No measured raster: keep the control, target and restored frames as evidence only; they never grade it.
        if (capture) {
          try {
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
            ctx.write("\x1b[1;1HCURSOR\x1b[2;1HL  R\x1b[2;3H\x1b[2 q\x1b[?25h")
            const control = await capture({
              role: "control",
              label: "Shown steady block cursor requested at row 2 column 3",
            })
            ctx.write("\x1b[?25l")
            const target = await capture({ role: "target", label: "Hidden cursor requested at the same cell" })
            // The restore is a compared frame, not the cleanup below (#31812): its rule names a restored frame.
            ctx.write("\x1b[?25h")
            const restored = await capture({ role: "control", label: "Shown again at the same cell" })
            const observed = JSON.stringify({ rows, cols, cursor: { row: 2, col: 3 }, control, target, restored })
            return {
              pass: false,
              response: observed,
              criterionBranch: "cursor-visibility-visual-review",
              tests: [
                { id: "capture", status: "supported", assertionRefs: [0] },
                {
                  id: "review",
                  status: "probe-todo",
                  reason: "no measured raster or DECRQM reply; captured frames are evidence only",
                },
              ],
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "screenshot",
                screenshotRef: target.ref,
                frames: [control, target, restored],
                note: "No measured raster, so the same cell cannot be compared by raw-pixel digest; the three frames are evidence only and blink phase cannot establish a negative",
              },
              assertions: [
                {
                  assertionType: "screenshot" as const,
                  kind: "positive",
                  expected:
                    "Control visibly shows a cursor at row 2 column 3 between L and R; target removes that cursor while other seeded content is unchanged; the restored frame shows the cursor at that cell again",
                  observed,
                  note: "capture-only assertion; no cell-aligned digest was available",
                },
              ],
            }
          } finally {
            // Return this owned window to its configured default, without claiming prior-style restoration.
            ctx.write("\x1b[0m\x1b[2J\x1b[H\x1b[?25h\x1b[0 q")
          }
        }
        return {
          pass: false,
          response: "",
          note: "Cursor visibility is not observable: DECRQM mode 25 is silent or unusable, no measured raster, and no capture adapter",
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: "DECRQM mode 25 is silent or unusable, no measured raster, and no capture adapter",
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,
    termAssertionType: "screenshot",
    libAssertionType: "buffer_state",
  },

  // DECSCUSR — cursor shape
  // The app records the terminal's DECRQSS cursor-style report as context for the same-run pixel controls.
  {
    ...probe(
      "cursor.shape",
      (ctx) => {
        try {
          ctx.feed("\x1b[2 q")
          const block = ctx.getCursor().style
          ctx.feed("\x1b[6 q")
          const style = ctx.getCursor().style
          ctx.feed("\x1b[4 q")
          const underline = ctx.getCursor().style
          const state = { block, style, underline }
          if (block === null && style === null && underline === null && decScreenWithoutCursorStyle(ctx)) {
            return declaredUntestableResult(
              ctx.backendName +
                ".js reports cursor position and visibility. The app draws the cursor and chooses its shape.",
              state,
            )
          }
          if (style === null || block !== "block" || underline !== "underline")
            return notTestedResult("Could not read the beam between the block and underline controls", state)
          return parserStateResult(style === "beam", "DECSCUSR reports a beam cursor after CSI 6 SP q", state)
        } finally {
          ctx.feed("\x1b[0 q")
        }
      },
      async (ctx) => {
        ctx.write("\x1b[6 q")
        const style = await queryCursorStyle(ctx).finally(() => ctx.write("\x1b[0 q"))
        const reply =
          style === null
            ? "no usable DECRQSS cursor-style reply"
            : `DECRQSS reported cursor style ${style} after CSI 6 SP q`
        if (!ctx.capture || ctx.captureKind === "text-cells") {
          if (style === null) return replyFailure(`${reply}; no pixel readback for shape`)
          const reason = `${reply}; no screenshot measured the cursor shape`
          return {
            pass: false,
            response: JSON.stringify({ style }),
            note: reason,
            tests: [{ id: "criterion", status: "probe-todo", reason }],
          }
        }
        try {
          // Only a No needs this proof: the cursor of an inactive window can look the same in every shape. A press
          // that throws is a window without the keyboard, not the end of the run: the pictures can still say Yes.
          let focusRefusal: ProbeCallbackResult | null
          try {
            focusRefusal = await focusWithPlainKeyReadback(ctx)
          } catch (cause) {
            focusRefusal = notTestedResult(`the key press was refused: ${String(cause)}`, {})
          }
          const measured = ctx.captureGeometry ?? (await queryPixelGeometry(ctx))
          if ("missing" in measured) {
            return replyFailure(`Cursor shape cannot locate its pixels: ${measured.missing}; ${reply}`)
          }
          ctx.write("\x1b[0m\x1b[2J\x1b[2;1HL  R\x1b[2;3H")
          const cursorCell = await ctx.queryCursorPosition()
          if (cursorCell?.row !== 2 || cursorCell.col !== 3) {
            return replyFailure(
              `Cursor shape fixture CPR did not locate row 2 column 3: ${JSON.stringify(cursorCell)}; ${reply}`,
            )
          }
          const read = collectorRegionRead(ctx)
          if (!read) return methodUnavailable(`Cursor shape has no owned region reader; ${reply}`)
          const region = {
            top: cursorCell.row,
            left: Math.max(1, cursorCell.col - 1),
            bottom: cursorCell.row,
            right: cursorCell.col,
          }
          const capture = (label: string, role: "control" | "target" = "control") =>
            read({ role, label, region, pixelGeometry: measured.geometry })
          ctx.write("\x1b[?25h\x1b[2 q")
          const pair = await captureStabilityPair(
            "cursor.shape",
            "screenshot",
            () => capture("Steady block stability first"),
            () => capture("Steady block stability second"),
          )
          if (pair.refusal) return appendNote(pair.refusal, reply)
          const block = pair.second
          ctx.write("\x1b[6 q")
          const bar = await capture("Steady bar cursor", "target")
          ctx.write("\x1b[4 q")
          const underline = await capture("Steady underline cursor")
          ctx.write("\x1b[6 q")
          const barAgain = await capture("Steady bar cursor again")
          // An even number: Kitty blinks for every odd style, made-up ones too, and the picture can miss the cursor then.
          ctx.write("\x1b[2 q\x1b[98 q")
          const madeUp = await capture("Made-up cursor style 98 on steady block")
          ctx.write("\x1b[2 q\x1b[?25l")
          const hidden = await capture("Hidden steady block cursor")
          const frames = [block, bar, underline, barAgain, madeUp, hidden].map((reading) => reading.frame)
          const response = JSON.stringify({
            style,
            cursorCell,
            region,
            geometry: measured,
            stability: pair.stability,
            block,
            bar,
            underline,
            barAgain,
            madeUp,
            hidden,
            focusRefusal: focusRefusal?.note ?? null,
          })
          const cropRefusal = cropPositionRefusal({
            id: "cursor.shape",
            compared: frames.map((frame) => ({
              role: frame.label,
              rectangle: frame.regionRectangle,
              ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
            })),
            response,
            frames,
            screenshotRef: bar.frame.ref,
          })
          if (cropRefusal) return appendNote(cropRefusal, reply)
          const same = (a: typeof block, b: typeof block) => a.regionDigest === b.regionDigest
          // The hidden cursor is the control every shape is read against: a picture that looks like it shows nothing.
          const unseen = same(hidden, block) || same(hidden, bar) || same(hidden, underline)
          const sameShape = same(bar, block) || same(bar, underline)
          const status =
            !same(madeUp, block)
              ? "probe-invalid"
              : unseen || !same(bar, barAgain) || (sameShape && focusRefusal !== null)
                ? "probe-todo"
                : sameShape
                  ? "unsupported"
                  : "supported"
          const pixelNote =
            status === "probe-invalid"
              ? "Made-up cursor style 98 changed the steady block; the probe controls are invalid"
              : status === "probe-todo"
                ? same(hidden, block)
                  ? "Cursor capture is blind or reads the wrong cell: hidden and steady block pixels are equal"
                  : unseen
                    ? "One picture shows no cursor, so the shapes can't be compared"
                    : !same(bar, barAgain)
                      ? "Two pictures of the bar differ, so something else changed the cursor cell"
                      : "The bar looks like the block or the underline, and nothing shows that the window had the keyboard"
                : status === "unsupported"
                  ? same(bar, block)
                    ? "Steady bar request drew no bar: its cursor-cell pixels equal the steady block"
                    : "Steady bar request was drawn as underline"
                  : "Observed steady bar pixels distinct from steady block and underline, and the same in both bar pictures, with passing same-run controls"
          const note = `${pixelNote}; ${reply}`
          const conclusive = status === "supported" || status === "unsupported"
          return {
            pass: status === "supported",
            response,
            observation: {
              outcome: conclusive ? status : "inconclusive",
              assertionType: "screenshot",
              screenshotRef: bar.frame.ref,
              frames,
              note,
            },
            criterionBranch: "cursor-shape-same-run",
            tests: [
              { id: "capture", status: "supported", assertionRefs: [0] },
              {
                id: "review",
                status,
                reason: note,
                assertionRefs: conclusive ? [1] : status === "probe-invalid" ? [0] : [],
              },
            ],
            assertions: [
              {
                assertionType: "screenshot",
                kind: "positive",
                expected: "Same-run steady block, bar, underline, made-up and hidden cursor-cell pixels",
                observed: response,
              },
              ...(conclusive
                ? [
                    {
                      assertionType: "screenshot" as const,
                      kind: status === "supported" ? ("positive" as const) : ("negative" as const),
                      expected: "Steady bar cursor pixels differ from both steady block and steady underline",
                      observed: response,
                    },
                  ]
                : []),
            ],
          }
        } finally {
          ctx.write("\x1b[0 q\x1b[?25h")
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // CHA — cursor horizontal absolute
  cursorProbe("cursor.horizontal-absolute", "\x1b[3;1H", "\x1b[15G", { row: 2, col: 14 }, { row: 2, col: 0 }),

  // CNL — cursor next line
  cursorProbe("cursor.next-line", "\x1b[3;5H", "\x1b[E", { row: 3, col: 0 }, { row: 2, col: 4 }),

  // DSR 6 — cursor position report
  {
    ...probe(
      "cursor.position-report",
      (ctx) => {
        const expected = "ESC[3;5R after independently measured CUP 3;5"
        const cprPattern = /\x1b\[([1-9]\d*);([1-9]\d*)R/
        ctx.feed("\x1b[3;5H")
        const outcome = ctx.queryWithSentinelOutcome?.("\x1b[6n", cprPattern)
        const silence = outcome ? sentinelSilenceResult(outcome, expected) : null
        if (silence) return silence
        let response: string
        let match: readonly string[] | null
        if (outcome) {
          response = outcome.raw
          if (outcome.reason === "timeout" && response === "") {
            return replyFailure("no usable cursor position reply")
          }
          match = outcome.reason === "reply" ? outcome.match : null
        } else {
          response = ctx.feedCapture("\x1b[6n")
          if (!response) {
            return replyFailure("no usable cursor position reply")
          }
          match = response.startsWith("\x1b[") ? /^([1-9]\d*);([1-9]\d*)R$/.exec(response.slice(2)) : null
        }
        const row = Number(match?.[1])
        const col = Number(match?.[2])
        if (!match || !Number.isSafeInteger(row) || !Number.isSafeInteger(col)) {
          return {
            pass: false,
            response,
            observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply" },
          }
        }
        const setup = ctx.getCursor()
        const measured = JSON.stringify({ setup, report: outcome ? match[0] : response })
        if (setup.y !== 2 || setup.x !== 4) {
          return {
            pass: false,
            response: measured,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "DSR setup CUP was not independently measured at 3;5",
            },
          }
        }
        const pass = row === 3 && col === 5
        return {
          pass,
          response: measured,
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: pass ? "positive" : "negative",
              expected,
              observed: measured,
            },
          ],
        }
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 3 || ctx.cols < 6) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.position-report fixture needs at least 3x6 measured cells",
              },
            ],
          }
        }
        // Establish the position with text writes (a real cursor advance) rather than the CUP
        // argument, so the report cannot pass by echoing the command it was just given.
        const cprPattern = /\x1b\[([1-9]\d*);([1-9]\d*)R/
        const expected = "CPR tracks text-induced cursor advances at two distinct rows"
        const steps = [
          { row: 1, col: 4, writes: ["\x1b[1;1H", "\x1b[2K", "ABC"] },
          { row: 3, col: 6, writes: ["\x1b[3;1H", "\x1b[2K", "ABCDE"] },
        ]
        const measured: Array<{ expected: string; report: { row: number; col: number } }> = []
        for (const step of steps) {
          for (const sequence of step.writes) ctx.write(sequence)
          const outcome = await ctx.queryWithSentinelOutcome("\x1b[6n", cprPattern)
          const silence = sentinelSilenceResult(outcome, expected)
          if (silence) return silence
          if (outcome.reason !== "reply" || !outcome.match) {
            if (outcome.raw !== "") {
              return {
                pass: false,
                response: outcome.raw,
                observation: { outcome: "inconclusive", reason: "invalid-reply", assertionType: "query_reply" },
              }
            }
            return {
              response: JSON.stringify({ measured }),
              ...replyFailure(
                "no parsable cursor position reply; the public projection returned null and retained no bytes",
              ),
            }
          }
          const pos = { row: Number(outcome.match[1]), col: Number(outcome.match[2]) }
          measured.push({ expected: step.row + ";" + step.col, report: pos })
          if (pos.row !== step.row || pos.col !== step.col) {
            return {
              pass: false,
              response: JSON.stringify({ measured }),
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "query_reply",
                note: "Text-induced cursor advance was not reported at " + step.row + ";" + step.col,
              },
            }
          }
        }
        const response = JSON.stringify({ measured })
        return {
          pass: true,
          response,
          observation: { outcome: "supported", assertionType: "query_reply" },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "positive",
              expected,
              observed: response,
            },
          ],
        }
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "query_reply",
  },

  // CSI s / CSI u — ANSI save/restore cursor (distinct from DECSC/DECRC)
  {
    ...probe(
      "cursor.ansi-save",
      (ctx) => headlessSavedCursor(ctx, { row: 3, col: 5 }, { row: 10, col: 15 }, "\x1b[s", "\x1b[u", "\x1b[s"),
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 10 || ctx.cols < 15) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.ansi-save fixture needs at least 10x15 measured cells",
              },
            ],
          }
        }
        return appSavedCursor(ctx, { row: 3, col: 5 }, { row: 10, col: 15 }, "\x1b[s", "\x1b[u", "\x1b[s")
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  {
    ...probe(
      "cursor.ansi-restore",
      (ctx) => headlessSavedCursor(ctx, { row: 4, col: 6 }, { row: 12, col: 18 }, "\x1b[s", "\x1b[u"),
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 12 || ctx.cols < 18) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.ansi-restore fixture needs at least 12x18 measured cells",
              },
            ],
          }
        }
        return appSavedCursor(ctx, { row: 4, col: 6 }, { row: 12, col: 18 }, "\x1b[s", "\x1b[u")
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // DECSC/DECRC — cursor save/restore
  {
    ...probe(
      "cursor.save-restore",
      (ctx) => headlessSavedCursor(ctx, { row: 3, col: 5 }, { row: 10, col: 10 }, "\x1b7", "\x1b8"),
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 10 || ctx.cols < 10) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.save-restore fixture needs at least 10x10 measured cells",
              },
            ],
          }
        }
        return appSavedCursor(ctx, { row: 3, col: 5 }, { row: 10, col: 10 }, "\x1b7", "\x1b8")
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // DECSET 45 — reverse wrap mode
  {
    ...probe(
      "cursor.reverse-wrap",
      (ctx) => {
        const cols = ctx.cols
        const rows = ctx.getScrollback().screenLines
        const expected =
          "Backspace reverses a wrap across the measured row width with mode 45 set, and stays put with it reset"
        if (!Number.isSafeInteger(cols) || cols < 2 || !Number.isSafeInteger(rows) || rows < 2) {
          return parserStateResult(
            null,
            expected,
            { rows, cols },
            "Measured grid needs two rows and at least two columns",
          )
        }
        const originallyAutoWrap = ctx.getMode("autoWrap")
        try {
          ctx.feed("\x1b[?7h") // enable auto-wrap
          ctx.feed("\x1b[?45h") // enable reverse wrap
          ctx.feed("\x1b[H")
          const start = ctx.getCursor()
          if (start.y !== 0 || start.x !== 0) {
            return parserStateResult(null, expected, { cols, start }, "Home-position control was not measured")
          }
          ctx.feed("A".repeat(cols) + "B") // B forces a deferred wrap into row 1
          const wrapped = ctx.getCursor()
          if (wrapped.y !== 1 || wrapped.x !== 1) {
            return parserStateResult(
              null,
              expected,
              { cols, start, wrapped },
              "Second-row displacement was not measured",
            )
          }
          ctx.feed("\x08\x08") // first reaches col 0; second must reverse-wrap
          const cursor = ctx.getCursor()
          if (cursor.y !== 0 || cursor.x !== cols - 1) {
            return parserStateResult(false, expected, { cols, start, wrapped, cursor })
          }
          // The control: the same two backspaces with the mode reset. A backspace that goes back either
          // way is not switched by mode 45 (Kitty 0.51.1, tmux 3.8 and GNU Screen 5.0.3 read Supported
          // without it, #44175).
          ctx.feed("\x1b[?45l")
          ctx.feed("\x1b[H")
          ctx.feed("A".repeat(cols) + "B")
          const rewrapped = ctx.getCursor()
          if (rewrapped.y !== 1 || rewrapped.x !== 1) {
            return parserStateResult(
              null,
              expected,
              { cols, start, wrapped, cursor, rewrapped },
              "Second-row displacement was not measured with mode 45 reset",
            )
          }
          ctx.feed("\x08\x08")
          const held = ctx.getCursor()
          const state = { cols, start, wrapped, cursor, rewrapped, held }
          if (held.y === 1 && held.x === 0) return parserStateResult(true, expected, state)
          if (held.y === 0 && held.x === cols - 1) return parserStateResult(false, expected, state, REVERSES_EITHER_WAY)
          return parserStateResult(null, expected, state, "With mode 45 reset the cursor was at neither place")
        } finally {
          ctx.feed("\x1b[?45l")
          // Unknown mode metadata cannot determine the state to restore.
          if (originallyAutoWrap !== null) ctx.feed(originallyAutoWrap ? "\x1b[?7h" : "\x1b[?7l")
        }
      },
      async (ctx) => {
        const expected =
          "Backspace from column 1 of row 2 reverses the wrap to the last column of row 1 with mode 45 set, " +
          "and stays at column 1 of row 2 with it reset"
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 2 || ctx.cols < 2) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "reverse-wrap fixture needs two measured rows and at least two columns",
              },
            ],
          }
        }
        const cols = ctx.cols
        const measured: Array<{ step: string; report: { row: number; col: number } | null }> = []
        const ask = async (step: string) => {
          const pos = await ctx.queryCursorPosition()
          measured.push({ step, report: pos })
          return pos
        }
        const inconclusive = (note?: string): ProbeCallbackResult =>
          !note
            ? {
                response: JSON.stringify({ measured }),
                ...replyFailure(
                  "no parsable cursor position reply; the public projection returned null and retained no bytes",
                ),
              }
            : {
                pass: false,
                response: JSON.stringify({ measured }),
                observation: {
                  outcome: "inconclusive" as const,
                  ...(note ? { reason: "insufficient-evidence" as const, note } : { reason: "no-response" as const }),
                  assertionType: "query_reply" as const,
                },
              }
        ctx.write("\x1b[?45h") // enable reverse wrap
        try {
          ctx.write("\x1b[?7h") // reverse wrap is only observable with auto-wrap on
          ctx.write("\x1b[H")
          const home = await ask("home")
          if (!home) return inconclusive()
          if (home.row !== 1 || home.col !== 1) return inconclusive("Home position was not reported at 1;1")
          ctx.write("A".repeat(cols) + "B") // the deferred wrap parks the cursor on row 2
          const wrapped = await ask("wrapped")
          if (!wrapped) return inconclusive()
          if (wrapped.row !== 2 || wrapped.col !== 2) {
            return inconclusive("Deferred wrap was not reported at 2;2")
          }
          ctx.write("\x08\x08") // first backspace to column 1; second must reverse-wrap
          const reverted = await ask("reverted")
          if (!reverted) return inconclusive()
          const unsupported = (note: string): ProbeCallbackResult => {
            const response = JSON.stringify({ measured })
            return {
              pass: false,
              response,
              observation: { outcome: "unsupported", assertionType: "query_reply", note },
              assertions: [{ assertionType: "query_reply" as const, kind: "negative", expected, observed: response }],
            }
          }
          if (reverted.row !== 1 || reverted.col !== cols) {
            return unsupported("Measured wrap was not reversed to row 1 column " + cols)
          }
          // The control: the same two backspaces with the mode reset. A backspace that goes back either
          // way is not switched by mode 45 (Kitty 0.51.1, tmux 3.8 and GNU Screen 5.0.3 read Supported
          // without it, #44175).
          ctx.write("\x1b[?45l")
          ctx.write("\x1b[H")
          ctx.write("A".repeat(cols) + "B")
          const rewrapped = await ask("rewrapped")
          if (!rewrapped) return inconclusive()
          if (rewrapped.row !== 2 || rewrapped.col !== 2) {
            return inconclusive("Deferred wrap was not reported at 2;2 with mode 45 reset")
          }
          ctx.write("\x08\x08")
          const held = await ask("held")
          if (!held) return inconclusive()
          if (held.row === 1 && held.col === cols) return unsupported(REVERSES_EITHER_WAY)
          if (held.row !== 2 || held.col !== 1) {
            return inconclusive("With mode 45 reset the cursor was reported at neither 2;1 nor 1;" + cols)
          }
          const response = JSON.stringify({ measured })
          return {
            pass: true,
            response,
            observation: { outcome: "supported", assertionType: "query_reply" },
            assertions: [{ assertionType: "query_reply" as const, kind: "positive", expected, observed: response }],
          }
        } finally {
          ctx.write("\x1b[?45l") // disable reverse wrap after the query, including errors
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // CUP at screen boundaries — cursor should clamp to valid range
  {
    ...probe(
      "cursor.cup-boundaries",
      (ctx) => {
        const rows = ctx.getScrollback().screenLines
        const cols = ctx.cols
        if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 2 || cols < 2) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `CUP edge fixture needs an initialized grid of at least 2x2, measured ${rows}x${cols}`,
              },
            ],
          }
        }
        ctx.feed("\x1b[1;1H")
        const origin = ctx.getCursor()
        const originResponse = JSON.stringify({ rows, cols, origin })
        if (origin.y !== 0 || origin.x !== 0) {
          return {
            pass: false,
            response: originResponse,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: "CUP home control did not reach 0;0",
            },
          }
        }
        ctx.feed(`\x1b[${rows};${cols}H`)
        const edge = ctx.getCursor()
        const edgeResponse = JSON.stringify({ rows, cols, origin, edge })
        if (edge.y !== rows - 1 || edge.x !== cols - 1) {
          return {
            pass: false,
            response: edgeResponse,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: `CUP edge control did not reach ${rows - 1};${cols - 1}`,
            },
          }
        }
        ctx.feed("\x1b[1;1H")
        const beforeTarget = ctx.getCursor()
        const beforeResponse = JSON.stringify({ rows, cols, origin, edge, beforeTarget })
        if (beforeTarget.y !== 0 || beforeTarget.x !== 0) {
          return {
            pass: false,
            response: beforeResponse,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: "CUP reset control did not reach 0;0",
            },
          }
        }
        const targetRow = Math.max(999, rows + 1)
        const targetCol = Math.max(999, cols + 1)
        ctx.feed(`\x1b[${targetRow};${targetCol}H`)
        const final = ctx.getCursor()
        const response = JSON.stringify({ rows, cols, origin, edge, beforeTarget, final })
        if (!Number.isSafeInteger(final.y) || !Number.isSafeInteger(final.x)) {
          return {
            pass: false,
            response,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: "CUP target cursor readback is invalid",
            },
          }
        }
        const pass = final.y === rows - 1 && final.x === cols - 1
        return {
          pass,
          response,
          observation: { outcome: pass ? "supported" : "unsupported", assertionType: "buffer_state" },
          assertions: [
            {
              assertionType: "buffer_state" as const,
              kind: pass ? "positive" : "negative",
              expected: `CUP ${targetRow};${targetCol} clamps to measured ${rows - 1};${cols - 1} after qualified edge`,
              observed: response,
            },
          ],
        }
      },
      async (ctx) => {
        const { rows, cols } = ctx
        if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 2 || cols < 2) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `CUP edge fixture needs at least 2x2, measured ${rows}x${cols}`,
              },
            ],
          }
        }
        ctx.write("\x1b[1;1H")
        const origin = await ctx.queryCursorPosition()
        if (!origin) {
          return {
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        if (origin.row !== 1 || origin.col !== 1) {
          return {
            pass: false,
            response: JSON.stringify({ origin }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "CUP home control did not reach 1;1",
            },
          }
        }
        ctx.write(`\x1b[${rows};${cols}H`)
        const edge = await ctx.queryCursorPosition()
        if (!edge) {
          return {
            response: JSON.stringify({ origin, edge }),
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        if (edge.row !== rows || edge.col !== cols) {
          return {
            pass: false,
            response: JSON.stringify({ origin, edge }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: `CUP edge control did not reach ${rows};${cols}`,
            },
          }
        }
        ctx.write("\x1b[1;1H")
        const beforeTarget = await ctx.queryCursorPosition()
        if (!beforeTarget) {
          return {
            response: JSON.stringify({ origin, edge, beforeTarget }),
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        if (beforeTarget.row !== 1 || beforeTarget.col !== 1) {
          return {
            pass: false,
            response: JSON.stringify({ origin, edge, beforeTarget }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note: "CUP reset control did not reach 1;1",
            },
          }
        }
        const targetRow = Math.max(999, rows + 1)
        const targetCol = Math.max(999, cols + 1)
        ctx.write(`\x1b[${targetRow};${targetCol}H`)
        const final = await ctx.queryCursorPosition()
        const response = JSON.stringify({ rows, cols, origin, edge, beforeTarget, final })
        if (!final) {
          return {
            response,
            ...replyFailure(
              "no parsable cursor position reply; the public projection returned null and retained no bytes",
            ),
          }
        }
        const expected = `CUP ${targetRow};${targetCol} clamps to measured ${rows};${cols} after qualified edge`
        if (final.row !== rows || final.col !== cols) {
          return parserStateResult(
            false,
            expected,
            { rows, cols, origin, edge, beforeTarget, final },
            undefined,
            undefined,
            "query_reply",
          )
        }
        if (rows >= 3) {
          const clear = "\x1b[0m\x1b[2J"
          const park = "\x1b[2;1H"
          const painted = await captureRegionCallbackResult(ctx, "cursor.cup-boundaries", {
            region: { top: rows, left: 1, bottom: rows, right: cols },
            alternatives: [
              {
                label: "the X is in the first column of the last row, not the last column",
                writes: `\x1b[${targetRow};1HX`,
              },
            ],
            cursorAfterEdit: true,
            sentinel: { row: 1, col: 1 },
            cursorRow: 2,
            seed: clear + park,
            // No park after the X: the readback parks each step, and the cursor read after the edit
            // must land on the glyph it painted, not on this probe's own park.
            edit: `\x1b[${targetRow};${targetCol}HX`,
            expected: `${clear}\x1b[${rows};${cols}HX${park}`,
            minRows: rows,
            minCols: cols,
            timeoutMs: 5000,
            pollMs: 250,
          })
          if (painted) {
            // iTerm2 3.7.9 leaves the cursor one column past the edge on out-of-range CUP and its DSR clamps
            // that position (VT100Grid.m:601, :1601; VT100ScreenMutableState+TerminalDelegate.m:2466), so the X wraps.
            if (painted.criterionBranch === "alternative-frame" && final.row === rows && final.col === cols) {
              return appendNote(
                painted,
                `The cursor reports row ${String(rows)}, column ${String(cols)}, but the X appears in column 1 of the last row`,
              )
            }
            // Otherwise the position reply and the painted cell answer different questions; both travel
            // with the verdict so a wrong position is never read as a wrong drawing.
            return appendNote(
              painted,
              `the position reply after the same CUP read ${String(final.row)};${String(final.col)}`,
            )
          }
        }
        return notTestedResult(
          "The position reply reached the corner, but the run could not read a character written there",
          {
            rows,
            cols,
            origin,
            edge,
            beforeTarget,
            final,
          },
        )
      },
    ),
    termNeedsGeometry: true,
    termNeedsDisposable: true,
    cellReadback: true,

    libAssertionType: "buffer_state",
  },

  // CUU past top of screen — cursor should stop at row 0
  cursorProbe("cursor.cuu-past-top", "\x1b[4;1H", "\x1b[999A", { row: 0, col: 0 }, { row: 3, col: 0 }),

  // CUD past bottom of screen — cursor should stop at last row
  {
    ...probe(
      "cursor.cud-past-bottom",
      (ctx) => {
        const rows = ctx.getScrollback().screenLines
        if (!Number.isSafeInteger(rows) || rows < 1) {
          return {
            pass: false,
            tests: [{ id: "criterion", status: "probe-todo", reason: "Initialized screen row count is unavailable" }],
          }
        }
        ctx.feed("\x1b[1;1H") // position at row 0
        const origin = ctx.getCursor()
        if (origin.y !== 0 || origin.x !== 0) {
          return {
            pass: false,
            response: JSON.stringify({ rows, origin }),
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: "CUD home control did not reach 0;0",
            },
          }
        }
        const target = Math.max(999, rows + 1)
        ctx.feed(`\x1b[${target}B`)
        const final = ctx.getCursor()
        const validFinal = Number.isSafeInteger(final.y) && Number.isSafeInteger(final.x)
        return parserStateResult(
          validFinal ? final.y === rows - 1 && final.x === 0 : null,
          `CUD ${target} clamps to last initialized row ${rows - 1}, col 0 after qualified home`,
          { rows, origin, final },
          validFinal ? undefined : "CUD target cursor readback is invalid",
        )
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 2 || ctx.cols < 1) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.cud-past-bottom fixture needs at least 2x1 measured cells",
              },
            ],
          }
        }
        const rows = ctx.rows
        const expected = "CUD past the newline-measured bottom clamps at the last row"
        const measured: Array<{ step: string; report: { row: number; col: number } | null }> = []
        const ask = async (step: string) => {
          const pos = await ctx.queryCursorPosition()
          measured.push({ step, report: pos })
          return pos
        }
        const inconclusive = (note?: string): ProbeCallbackResult =>
          !note
            ? {
                response: JSON.stringify({ rows, measured }),
                ...replyFailure(
                  "no parsable cursor position reply; the public projection returned null and retained no bytes",
                ),
              }
            : {
                pass: false,
                response: JSON.stringify({ rows, measured }),
                observation: {
                  outcome: "inconclusive" as const,
                  ...(note ? { reason: "insufficient-evidence" as const, note } : { reason: "no-response" as const }),
                  assertionType: "query_reply" as const,
                },
              }
        ctx.write("\x1b[1;1H") // position at row 1
        const origin = await ask("origin")
        if (!origin) return inconclusive()
        if (origin.row !== 1 || origin.col !== 1) return inconclusive("CUD home control did not reach 1;1")
        // Independent setup: reach the bottom with newlines, not with CUD, so the reported bottom
        // cannot be an echo of the CUD argument. Scrolling at the last row keeps the cursor there.
        ctx.write("\r\n".repeat(rows - 1))
        const bottom = await ask("bottom")
        if (!bottom) return inconclusive()
        if (bottom.row !== rows || bottom.col !== 1) {
          return inconclusive("Newline-induced bottom was not reported at " + rows + ";1")
        }
        ctx.write("\x1b[1;1H")
        const beforeTarget = await ask("before-target")
        if (!beforeTarget) return inconclusive()
        if (beforeTarget.row !== 1 || beforeTarget.col !== 1) {
          return inconclusive("CUD return-home control did not reach 1;1")
        }
        const target = Math.max(999, rows + 1)
        ctx.write("\x1b[" + target + "B") // move past the measured bottom
        const final = await ask("clamped")
        if (!final) return inconclusive()
        const response = JSON.stringify({ rows, measured })
        if (final.row === rows && final.col === 1) {
          return {
            pass: true,
            response,
            observation: { outcome: "supported", assertionType: "query_reply" },
            assertions: [{ assertionType: "query_reply" as const, kind: "positive", expected, observed: response }],
          }
        }
        return {
          pass: false,
          response,
          observation: {
            outcome: "unsupported",
            assertionType: "query_reply",
            note: "CUD " + target + " did not clamp at row " + rows,
          },
          assertions: [{ assertionType: "query_reply" as const, kind: "negative", expected, observed: response }],
        }
      },
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // VPA — vertical position absolute
  cursorProbe("cursor.vpa", "\x1b[3;5H", "\x1b[10d", { row: 9, col: 4 }, { row: 2, col: 4 }),

  // CPL — cursor preceding line
  cursorProbe("cursor.cpl", "\x1b[6;10H", "\x1b[2F", { row: 3, col: 0 }, { row: 5, col: 9 }),

  // HPA — horizontal position absolute
  cursorProbe("cursor.hpa", "\x1b[3;1H", "\x1b[15`", { row: 2, col: 14 }, { row: 2, col: 0 }),

  // CUP with DECSTBM + DECOM — physical cursor is margin-relative, but CPR reports relative coordinates.
  // DEC VT510: https://vt100.net/mirror/mds-199909/cd3/term/vt510rmb.pdf (DECOM and DSR—CPR)
  {
    ...probe(
      "cursor.cup-scroll-region",
      (ctx) => {
        try {
          ctx.feed("\x1b[5;15r") // set scroll region rows 5-15
          ctx.feed("\x1b[?6h") // enable DECOM (origin mode)
          ctx.feed("\x1b[1;1H") // CUP 1;1 — should go to scroll region top (row 4, 0-based)
          return headlessPosition(ctx, 4, 0)
        } finally {
          try {
            ctx.feed("\x1b[?6l") // disable DECOM
          } finally {
            ctx.feed("\x1b[r") // reset scroll region
          }
        }
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 15 || ctx.cols < 1) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: "cursor.cup-scroll-region fixture needs at least 15x1 measured cells",
              },
            ],
          }
        }
        const adapter = ctx.capture ?? ctx.cells
        if (adapter && (!Number.isSafeInteger(ctx.cols) || ctx.cols < 6)) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `cursor.cup-scroll-region capture needs at least 15x6, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        if (adapter) {
          const verdict = await captureRegionCallbackResult(
            ctx,
            "cursor.cup-scroll-region",
            CURSOR_CUP_SCROLL_REGION_READBACK,
          )
          if (verdict) return verdict
          try {
            // Control: label physical rows 1, 5 and 15 with no scroll region or origin mode, and
            // reset DECOM and margins explicitly so a carried-in mode cannot contaminate the control.
            ctx.write("\x1b[?6l")
            ctx.write("\x1b[r")
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
            ctx.write("\x1b[1;1HR01")
            ctx.write("\x1b[5;1HR05")
            ctx.write("\x1b[15;1HR15")
            const control = await ctx.capture!({
              role: "control",
              label: "Physical row markers R01/R05/R15 with no DECOM or scroll region",
            })
            // Target: region rows 5-15 with DECOM; CUP 1;1 and CUP 11;1 are region-relative.
            ctx.write("\x1b[2J")
            ctx.write("\x1b[5;15r")
            ctx.write("\x1b[?6h")
            ctx.write("\x1b[1;1H<")
            ctx.write("\x1b[11;1H>")
            const relativeCpr = await ctx.queryCursorPosition()
            const target = await ctx.capture!({
              role: "target",
              label: "DECOM region rows 5-15: marker < at CUP 1;1 and > at CUP 11;1",
            })
            const observed = JSON.stringify({
              rows: ctx.rows,
              cols: ctx.cols,
              region: "5-15",
              cursorMarkers: ["1;1", "11;1"],
              relativeCpr,
              control: control.label,
              target: target.label,
            })
            return {
              pass: false,
              response: observed,
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "screenshot",
                screenshotRef: target.ref,
                frames: [control, target],
                note: "Control marks physical rows 1, 5 and 15; the target places a marker at DECOM region-relative rows 1 and 11. No same-run check decides whether those markers land on physical rows 5 and 15, and CPR stays region-relative so it cannot prove the physical row",
              },
            }
          } finally {
            ctx.write("\x1b[?6l")
            ctx.write("\x1b[r")
            ctx.write("\x1b[0m\x1b[2J\x1b[H")
          }
        }
        const rows = ctx.rows
        const measured: Array<{ step: string; report: { row: number; col: number } | null }> = []
        const ask = async (step: string) => {
          const pos = await ctx.queryCursorPosition()
          measured.push({ step, report: pos })
          return pos
        }
        try {
          ctx.write("\x1b[5;15r") // set scroll region rows 5-15
          ctx.write("\x1b[?6h") // enable DECOM
          ctx.write("\x1b[1;1H") // CUP 1;1 — DECOM numbers the region top as 1
          const top = await ask("region-top")
          ctx.write("\x1b[2;1H")
          const second = await ask("region-row-2")
          const target = Math.max(999, rows + 1)
          ctx.write("\x1b[" + target + "B") // CUD past the region bottom
          const bottom = await ask("region-bottom")
          if (!top || !second || !bottom) {
            return {
              response: JSON.stringify({ rows, measured }),
              ...replyFailure(
                "no parsable cursor position reply; the public projection returned null and retained no bytes",
              ),
            }
          }
          const relative = [top, second, bottom].map((sample) => sample.row + ";" + sample.col).join(", ")
          return {
            pass: false,
            response: JSON.stringify({ rows, measured }),
            criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
            tests: [
              {
                id: "review",
                status: "probe-todo",
                reason:
                  "DECOM CPR is region-relative; the physical row 5 and the margins still need an independent observable",
              },
            ],
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note:
                "DECOM makes CPR region-relative (VT100: region top is 1, bottom is 11); measured " +
                relative +
                " — the physical row 5 and the margins still need an independent observable",
            },
          }
        } finally {
          try {
            ctx.write("\x1b[?6l") // disable DECOM
          } finally {
            ctx.write("\x1b[r") // reset scroll region
          }
        }
      },
    ),
    termNeedsGeometry: true,
    cellReadback: true,
    textClaim: "characters",

    libAssertionType: "buffer_state",
  },
]
