/**
 * Terminal.app prompt-mark reader for OSC 133 A, OSC 133 P, and OSC 633 A (#34529 Piece 45 point 2).
 *
 * Terminal.app 2.15 draws square brackets at marked prompt lines (`View > Show Marks`, on as delivered) and
 * marks the current line via its own delivered shortcut `Command-U` (`super+u`, Edit > Marks > Mark).
 *
 * Protocol (@cpo/term Dec 31 ruling):
 * (a) Terminal's own mark (`super+u`) shows up in the whole-window picture;
 * (b) the target OSC (`133;A`, `133;P`, or `633;A`) at two different rows shows none (or shows a mark at both);
 * (c) made-up `133;Z` (or `633;Z`) shows none;
 * (d) Terminal's own mark (`super+u`) at the end shows up again.
 *
 * Grading:
 * - No: (a) & (d) show marks, (c) shows none, and (b) shows none at both rows -> Unsupported with card note
 *   "Terminal can mark prompt lines, but not by this command."
 * - Yes: (a) & (d) show marks, (c) shows none, and (b) shows a mark at both rows -> Supported.
 * - Anything else stays open (`probe-todo`).
 */
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export const TERMINAL_APP_PROMPT_MARK_FEATURES: ReadonlySet<string> = new Set([
  "extensions.osc133-a",
  "extensions.osc133-p",
  "extensions.osc633-a",
])

export const TERMINAL_APP_NO_MARK_CARD = "Terminal can mark prompt lines, but not by this command."

export interface TerminalAppMarkPair {
  readonly row: number
  readonly beforeDigest: string | undefined
  readonly afterDigest: string | undefined
  readonly beforeRef?: string
  readonly afterRef?: string
  readonly cursorUnchanged: boolean
}

export interface TerminalAppPromptMarkReading {
  readonly featureId: string
  readonly mark: string
  readonly unknownMark: string
  readonly markKey: "super+u"
  readonly ownStart: TerminalAppMarkPair
  readonly targetRow1: TerminalAppMarkPair
  readonly targetRow2: TerminalAppMarkPair
  readonly unknown: TerminalAppMarkPair
  readonly ownEnd: TerminalAppMarkPair
}

export interface TerminalAppPromptMarkSpec {
  readonly id: string
  readonly mark: string
  readonly unknownMark: string
}

function digestOfFrame(frame: ObservationFrame | undefined): string | undefined {
  return frame?.pixelsDigest ?? frame?.regionDigest
}

function openResult(reason: string, reading: TerminalAppPromptMarkReading): ProbeCallbackResult {
  return {
    pass: false,
    note: reason,
    response: JSON.stringify(reading),
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  }
}

/** Pure grader for Terminal.app's 4-step prompt-mark observation. */
export function gradeTerminalAppPromptMark(
  reading: TerminalAppPromptMarkReading,
  frames: readonly ObservationFrame[] = [],
): ProbeCallbackResult {
  const { ownStart, targetRow1, targetRow2, unknown, ownEnd } = reading
  const allPairs = [
    ["own-start", ownStart],
    ["target-row-1", targetRow1],
    ["target-row-2", targetRow2],
    ["unknown", unknown],
    ["own-end", ownEnd],
  ] as const

  for (const [name, pair] of allPairs) {
    if (!pair.beforeDigest || !pair.afterDigest) {
      return openResult(`Open: ${name} window capture lacked a pixel digest`, reading)
    }
    if (!pair.cursorUnchanged) {
      return openResult(`Open: cursor moved or failed to answer CSI 6 n during ${name}`, reading)
    }
  }

  if (targetRow1.row === targetRow2.row) {
    return openResult("Open: the two target rows must be distinct", reading)
  }

  const ownStartChanged = ownStart.beforeDigest !== ownStart.afterDigest
  const ownEndChanged = ownEnd.beforeDigest !== ownEnd.afterDigest
  const unknownChanged = unknown.beforeDigest !== unknown.afterDigest
  const row1Changed = targetRow1.beforeDigest !== targetRow1.afterDigest
  const row2Changed = targetRow2.beforeDigest !== targetRow2.afterDigest

  if (!ownStartChanged) {
    return openResult("Open: Terminal's own mark key did not show up in the opening window picture", reading)
  }
  if (!ownEndChanged) {
    return openResult("Open: Terminal's own mark key did not show up in the closing window picture", reading)
  }
  if (unknownChanged) {
    return openResult(`Open: made-up mark ${JSON.stringify(reading.unknownMark)} changed the window picture`, reading)
  }

  if (!row1Changed && !row2Changed) {
    return {
      pass: false,
      note: TERMINAL_APP_NO_MARK_CARD,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "unsupported", reason: TERMINAL_APP_NO_MARK_CARD }],
      observation: {
        outcome: "unsupported",
        assertionType: "screenshot",
        ...(frames.length > 0 && { frames: [...frames] }),
        ...(targetRow2.afterRef && { screenshotRef: targetRow2.afterRef }),
        note: TERMINAL_APP_NO_MARK_CARD,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "negative",
          expected: `Prompt mark ${reading.featureId} appears at two rows just like Terminal's own mark`,
          observed: `${TERMINAL_APP_NO_MARK_CARD} Pictures after the command: ${targetRow1.afterRef}, ${targetRow2.afterRef}`,
        },
      ],
    }
  }

  if (row1Changed && row2Changed) {
    const note = `Prompt mark ${reading.featureId} appeared at rows ${targetRow1.row} and ${targetRow2.row} while made-up mark stayed absent`
    return {
      pass: true,
      note,
      response: JSON.stringify(reading),
      tests: [{ id: "criterion", status: "supported", reason: note }],
      observation: {
        outcome: "supported",
        assertionType: "screenshot",
        ...(frames.length > 0 && { frames: [...frames] }),
        ...(targetRow2.afterRef && { screenshotRef: targetRow2.afterRef }),
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "positive",
          expected: `Prompt mark ${reading.featureId} appears at two rows while made-up mark leaves window unchanged`,
          observed: `${note}. Pictures after the command: ${targetRow1.afterRef}, ${targetRow2.afterRef}`,
        },
      ],
    }
  }

  return openResult(
    `Open: ${reading.featureId} changed only one of the two target rows (row ${targetRow1.row}=${String(row1Changed)}, row ${targetRow2.row}=${String(row2Changed)})`,
    reading,
  )
}

function drawFixtureGrid(ctx: TermProbeSource): void {
  ctx.write("\x1b[2J\x1b[1;1H")
  for (let row = 2; row <= 10; row += 2) {
    ctx.write(`\x1b[${row};1Hprompt-mark-line-${row}`)
  }
}

async function queryCursor(ctx: TermProbeSource): Promise<{ readonly row: number; readonly col: number } | undefined> {
  const pos = await ctx.queryCursorPosition()
  return pos ? { row: pos.row, col: pos.col } : undefined
}

async function measurePair(
  ctx: TermProbeSource,
  capture: NonNullable<TermProbeSource["capture"]>,
  row: number,
  role: ObservationFrame["role"],
  labelPrefix: string,
  action: () => Promise<void>,
): Promise<TerminalAppMarkPair> {
  ctx.write(`\x1b[${row};1H`)
  const beforePos = await queryCursor(ctx)
  const beforeFrame = await capture({ role: "control", label: `${labelPrefix}-before-row-${row}` })
  await action()
  const afterPos = await queryCursor(ctx)
  const afterFrame = await capture({ role, label: `${labelPrefix}-after-row-${row}` })
  const cursorUnchanged =
    beforePos !== undefined &&
    afterPos !== undefined &&
    beforePos.row === row &&
    afterPos.row === beforePos.row &&
    afterPos.col === beforePos.col
  return {
    row,
    beforeDigest: digestOfFrame(beforeFrame),
    afterDigest: digestOfFrame(afterFrame),
    beforeRef: beforeFrame.ref,
    afterRef: afterFrame.ref,
    cursorUnchanged,
  }
}

/**
 * Run Terminal.app's 4-step prompt-mark test using whole-window captures (so left/right gutter `[` `]` mark brackets
 * are always visible) and Terminal's delivered `Command-U` (`super+u`) mark key as the opening and closing controls.
 */
export async function terminalAppPromptMarkResult(
  ctx: TermProbeSource,
  spec: TerminalAppPromptMarkSpec,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const driver = ctx.terminalAppPromptMark
  const read = ctx.capture
  if (!driver || !read) return fallback()
  // A Yes or a No by pictures is stored only together with its pictures (run 53007782855).
  const frames: ObservationFrame[] = []
  const capture: typeof read = async (request) => {
    const frame = await read(request)
    frames.push(frame)
    return frame
  }

  ctx.write("\x1b[?25l")
  try {
    drawFixtureGrid(ctx)
    const ownStart = await measurePair(ctx, capture, 2, "control", "terminal-own-mark-start", async () => {
      await driver.postMarkKey()
    })

    // Clear the opening own mark before sending target OSCs so target rows start unmarked.
    drawFixtureGrid(ctx)
    const targetRow1 = await measurePair(ctx, capture, 4, "target", "terminal-target-mark-1", async () => {
      ctx.write(spec.mark)
    })
    const targetRow2 = await measurePair(ctx, capture, 8, "target", "terminal-target-mark-2", async () => {
      ctx.write(spec.mark)
    })
    const unknown = await measurePair(ctx, capture, 6, "control", "terminal-unknown-mark", async () => {
      ctx.write(spec.unknownMark)
    })
    const ownEnd = await measurePair(ctx, capture, 10, "control", "terminal-own-mark-end", async () => {
      await driver.postMarkKey()
    })

    return gradeTerminalAppPromptMark(
      {
        featureId: spec.id,
        mark: spec.mark,
        unknownMark: spec.unknownMark,
        markKey: driver.markKey,
        ownStart,
        targetRow1,
        targetRow2,
        unknown,
        ownEnd,
      },
      frames,
    )
  } finally {
    ctx.write("\x1b[2J\x1b[1;1H\x1b[?25h")
  }
}
