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
import { DECLARED_UNTESTABLE_TEST, HEADLESS_OBSERVABLE_REVIEW } from "./helpers.ts"
import type { ObservationFrame, ProbeCallbackResult, TermProbeSource } from "./types.ts"

export interface ReviewedTerminalAppVersion {
  readonly version: string
  /** Build label printed in the Untestable reason, e.g. `"2.15 (470.2)"`. */
  readonly label: string
  /** Summary of the reviewed scripting dictionary, menus, and accessibility tree. */
  readonly surfaceSummary: string
  readonly reviewed: {
    readonly on: string
    readonly build: string
  }
}

/**
 * Terminal.app versions whose scripting dictionary, menus, and accessibility tree were reviewed
 * (#34529 Piece 45 & Piece 76). Shared in one place between the reviewed Untestable declarations in
 * `packages/terminfo.dev/src/app-semantic-state.ts` and the in-run after-D decision below; a newer
 * Terminal.app version stays out until reviewed.
 */
export const REVIEWED_TERMINAL_APP_VERSIONS: readonly ReviewedTerminalAppVersion[] = [
  {
    version: "2.15",
    label: "2.15 (470.2)",
    surfaceSummary:
      "Its scripting dictionary and menus match across macOS 26.6.2 (25G83) and 26.7.3 (25G342), though the accessibility tree was walked only on 25G83.",
    reviewed: {
      on: "2026-12-31",
      build:
        "Terminal.app 2.15 (470.2): exercised on macOS 26.6.2 build 25G83 (CDHash arm64 113489a0, x86_64 df446fa4, Terminal.sdef SHA-256 efc515ec); Terminal.sdef (efc515ecd1be) and MainMenu.nib compared unchanged on macOS 26.7.3 build 25G342 (executable SHA-256 dc8af3c42d67, CDHash arm64 7616c741d6e8 / x86_64 bfb1cab192a8) on 2026-12-31 by @cpo/term; accessibility tree walked only on 25G83",
    },
  },
]

export const TERMINAL_APP_PROMPT_MARK_FEATURES: ReadonlySet<string> = new Set([
  "extensions.osc133-a",
  "extensions.osc133-p",
  "extensions.osc633-a",
])

/** Command-finished D rows whose after-D window, mark, and title/tab state is observed in-run on Terminal.app (#34529 Piece 66). */
export const TERMINAL_APP_COMMAND_END_FEATURES: ReadonlySet<string> = new Set([
  "extensions.osc133-d",
  "extensions.osc633-d",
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

export interface TerminalAppCommandEndSpec {
  readonly id: string
  readonly markZero: string
  readonly markNonZero: string
  readonly unknownMark: string
}

export interface TerminalAppCommandEndReading {
  readonly featureId: string
  readonly markZero: string
  readonly markNonZero: string
  readonly unknownMark: string
  readonly ownMarkControl?: TerminalAppMarkPair
  /** Our own title (OSC 2) beside the title from before: shows that the picture would have shown a changed title. */
  readonly titleControl: TerminalAppMarkPair
  /** The first round of the title control, where Terminal drew its own title anew and `titleControl` is the second. */
  readonly redrawnTitleControl?: TerminalAppMarkPair
  /** The window looks as before once the title is empty again. */
  readonly titleBack: boolean
  readonly afterZero: TerminalAppMarkPair
  readonly afterNonZero: TerminalAppMarkPair
  readonly afterUnknown: TerminalAppMarkPair
}

/** An empty OSC 2 gives Terminal its own title back. No title is read: a hosted run has no title reader. */
const NO_TITLE = "\x1b]2;\x07"
/** How many looks the window gets to show its own title again. */
const TITLE_LOOKS = 3

/**
 * Pure grader for Terminal.app's in-run after-D observation (#34529 Piece 66 & Piece 76).
 *
 * Returns Untestable ONLY if in this same run all three pairs (D;0, D;17, made-up Z) stayed unchanged with
 * CSI 6 n answered, Terminal's own mark showed, our own title showed, the title came back, every one of these
 * pictures is stored, AND the running Terminal.app version is in `REVIEWED_TERMINAL_APP_VERSIONS`. A control counts
 * as shown only when the cursor questions around it were answered too: a changed picture alone doesn't say what moved. Anything else stays Open (`probe-todo`), never
 * Supported or Unsupported, and all picture references stay in the record.
 */
export function gradeTerminalAppCommandEnd(
  reading: TerminalAppCommandEndReading,
  subject: { readonly backendName?: string; readonly backendVersion?: string },
  frames: readonly ObservationFrame[] = [],
): ProbeCallbackResult {
  const { ownMarkControl, titleControl, titleBack, afterZero, afterNonZero, afterUnknown } = reading
  const kept = (ref: string | undefined) => ref !== undefined && frames.some((frame) => frame.ref === ref)
  const read = (pair: TerminalAppMarkPair | undefined): pair is TerminalAppMarkPair =>
    pair?.beforeDigest !== undefined &&
    pair.afterDigest !== undefined &&
    pair.cursorUnchanged &&
    kept(pair.beforeRef) &&
    kept(pair.afterRef)
  const same = (pair: TerminalAppMarkPair) => read(pair) && pair.beforeDigest === pair.afterDigest
  const changed = (pair: TerminalAppMarkPair | undefined) => read(pair) && pair.beforeDigest !== pair.afterDigest

  const reviewed =
    subject.backendName === "terminal-app"
      ? REVIEWED_TERMINAL_APP_VERSIONS.find((entry) => entry.version === subject.backendVersion)
      : undefined

  if (
    reviewed !== undefined &&
    same(afterZero) &&
    same(afterNonZero) &&
    same(afterUnknown) &&
    changed(ownMarkControl) &&
    changed(titleControl) &&
    titleBack
  ) {
    const effect =
      reading.featureId === "extensions.osc633-d" ? "an OSC 633 D command-end mark" : "an OSC 133 D command-end mark"
    const reason =
      `Untestable (no way): Terminal.app ${reviewed.label} on macOS exposes no reply, menu, scripting property, or accessibility attribute that reads back ${effect}, ` +
      `and the whole window with its title bar stayed unchanged in this run after D;0, D;17, and the made-up mark while Terminal's own mark and our own title showed and the title came back. ` +
      reviewed.surfaceSummary
    return {
      pass: false,
      note: reason,
      response: JSON.stringify(reading),
      criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
      tests: [{ id: DECLARED_UNTESTABLE_TEST, status: "untestable", reason }],
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "screenshot",
        frames: [...frames],
        ...(afterNonZero.afterRef && { screenshotRef: afterNonZero.afterRef }),
        note: reason,
      },
    }
  }

  const say = (is: boolean) => (is ? "unchanged" : "changed or not read")
  const summary =
    `Open (after-D observation), whole window with its title bar: ${say(same(afterZero))} after D;0, ` +
    `${say(same(afterNonZero))} after D;17, ${say(same(afterUnknown))} after the made-up mark; ` +
    `Terminal's own mark ${changed(ownMarkControl) ? "showed" : "wasn't seen"}, ` +
    `our own title ${changed(titleControl) ? "showed" : "wasn't seen"}${titleBack ? "" : ", and the window didn't look as before afterwards"}`

  return {
    pass: false,
    note: summary,
    response: JSON.stringify(reading),
    tests: [{ id: "criterion", status: "probe-todo", reason: summary }],
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "screenshot",
      frames: [...frames],
      ...(afterNonZero.afterRef && { screenshotRef: afterNonZero.afterRef }),
      note: summary,
    },
  }
}

/**
 * What Terminal shows after D (#34529 Piece 66 point 3 & Piece 76). The picture is the whole window, its title bar
 * included, so one picture covers marks, text and title. Two controls: Terminal's own mark key, and our own title
 * last of all. Decides Untestable only when every same-run condition holds on a reviewed Terminal.app version;
 * anything else stays Open (`probe-todo`), never Supported or Unsupported.
 */
export async function terminalAppCommandEndObservation(
  ctx: TermProbeSource,
  spec: TerminalAppCommandEndSpec,
  fallback: () => Promise<ProbeCallbackResult>,
): Promise<ProbeCallbackResult> {
  const read = ctx.capture
  if (!read) return fallback()
  const frames: ObservationFrame[] = []
  const capture: typeof read = async (request) => {
    const frame = await read(request)
    frames.push(frame)
    return frame
  }
  try {
    ctx.write("\x1b[?25l")
    let ownMarkControl: TerminalAppMarkPair | undefined
    const postMarkKey = ctx.terminalAppPromptMark
      ? () => ctx.terminalAppPromptMark!.postMarkKey()
      : ctx.input
        ? () => ctx.input!.injectKey("super+u")
        : undefined
    if (postMarkKey) {
      drawFixtureGrid(ctx)
      ownMarkControl = await measurePair(ctx, capture, 2, "control", "terminal-after-d-own-mark", postMarkKey)
    }

    drawFixtureGrid(ctx)
    const send = (row: number, role: ObservationFrame["role"], label: string, sequence: string) =>
      measurePair(ctx, capture, row, role, label, async () => ctx.write(sequence))
    const afterZero = await send(4, "target", "terminal-after-d-zero", spec.markZero)
    const afterNonZero = await send(8, "target", "terminal-after-d-nonzero", spec.markNonZero)
    const afterUnknown = await send(6, "control", "terminal-after-d-unknown", spec.unknownMark)
    const titleRound = async (label: string) => {
      const pair = await send(10, "control", `terminal-after-d-own-title${label}`, "\x1b]2;terminfo-title-control\x07")
      ctx.write(NO_TITLE)
      const looks: (string | undefined)[] = []
      let back = false
      while (looks.length < TITLE_LOOKS && !back) {
        const answered = (await queryCursor(ctx)) !== undefined
        const seen = await capture({
          role: "control",
          label: `terminal-after-d-title-back${label}-${looks.length + 1}`,
        })
        const digest = answered && seen.ref !== undefined ? digestOfFrame(seen) : undefined
        looks.push(digest)
        back = digest !== undefined && digest === pair.beforeDigest
      }
      return { pair, looks, back }
    }
    let { pair: titleControl, looks, back: titleBack } = await titleRound("")
    // Terminal draws its own title anew after ours is taken away; on run 53054966953 it came one shade lighter and
    // stayed so. Only after such a proven redraw a second round starts, from the very picture the first one ended with.
    let redrawnTitleControl: TerminalAppMarkPair | undefined
    const redrawn = looks[0]
    if (
      !titleBack &&
      titleControl.cursorUnchanged &&
      titleControl.beforeRef !== undefined &&
      titleControl.afterRef !== undefined &&
      titleControl.beforeDigest !== undefined &&
      titleControl.afterDigest !== undefined &&
      titleControl.beforeDigest !== titleControl.afterDigest &&
      redrawn !== undefined &&
      redrawn !== titleControl.afterDigest &&
      looks.length === TITLE_LOOKS &&
      looks.every((digest) => digest === redrawn)
    ) {
      redrawnTitleControl = titleControl
      const again = await titleRound("-again")
      titleControl = again.pair
      titleBack = again.back && again.pair.beforeDigest === redrawn
    }

    const reading: TerminalAppCommandEndReading = {
      featureId: spec.id,
      markZero: spec.markZero,
      markNonZero: spec.markNonZero,
      unknownMark: spec.unknownMark,
      ...(ownMarkControl && { ownMarkControl }),
      titleControl,
      ...(redrawnTitleControl && { redrawnTitleControl }),
      titleBack,
      afterZero,
      afterNonZero,
      afterUnknown,
    }

    return gradeTerminalAppCommandEnd(
      reading,
      { backendName: ctx.backendName, backendVersion: ctx.backendVersion },
      frames,
    )
  } finally {
    try {
      ctx.write(NO_TITLE)
    } finally {
      ctx.write("\x1b[?25h")
    }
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
