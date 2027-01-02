/**
 * Rows whose evidence is the OUTER terminal's own command record (33630, @cto ac738b73 / 5c25b17f).
 *
 * tmux forwards bytes or drops them, and nothing inside its pane shows which. So on a tmux subject these rows do not
 * grade the inner reply at all: the callback writes the row's target and then the shared title forwarding control,
 * returns a criterion branch, and the collector's one outer command reader decides from the outer terminal's trace —
 * the control line present, and the target line present or absent inside that invocation's window. tmux and Screen
 * only: Screen also answers DA1 inside its window and forwards the OSC 2 title, so the same arm reads it (@cto
 * 54b531b4). Every other mux keeps the callback it had.
 *
 * The line shapes are the ones a direct outer kitty 0.49.2 run produced for each row
 * (#33630), never a reading of terminal source. `editing.decrqcra` has no entry here:
 * that run found no line on either channel, so the reader refuses it by name and the row stays open.
 */
import { sourceRandomUUID } from "./source-clock.ts"
import type {
  ObservationFrame,
  OuterCommandRead,
  ProbeCallbackResult,
  ProbeDefinition,
  TermProbeSource,
} from "./types.ts"
import { parserStateResult } from "./helpers.ts"

/**
 * The DA1 window control the gate's direct run qualified. `editing.decrqcra`'s arm still writes it, and the qualified
 * direct windows carry it. The five rows below use the shared title control instead: under a multiplexer tmux answers
 * DA1 inside the pane, so that line never reaches the outer record (@cto 60c52bf0).
 */
export const MUX_OUTER_ROW_CONTROL_WRITE = "\u001b[c"

/**
 * The one forwarding control both outer-record arms share: an OSC 2 title carrying this invocation's nonce. The
 * callback writes the row's target FIRST and this control second, so everything the multiplexer forwarded before the
 * control is already in the record and a missing target line is a real negative (@cto 33919 condition 3, 60c52bf0).
 * tmux forwards it only with `set-titles` on; the printed text beside it reaches the record there too.
 */
export const MUX_TITLE_CONTROL_WRITE = /^\u001b\]2;(tdv-title-[0-9a-f]{24})\u001b\\$/
export function muxTitleControlWrite(nonce: string): string {
  return `\u001b]2;tdv-title-${nonce}\u001b\\`
}
export function muxTitleControlNonce(ctx: Pick<TermProbeSource, "randomUUID">): string {
  return sourceRandomUUID(ctx).replaceAll("-", "").slice(0, 24)
}

/**
 * A text of this invocation's own, written between the target and the title control (#34529). Every multiplexer draws
 * its pane's text in the outer terminal, also one that forwards no title (tmux as delivered), so the text shows that
 * the outer log reaches past the target. Its color comes from its name: a multiplexer redraws only cells that changed,
 * and a new color changes them all. No reset stands before it: the text wears the style the target has just set.
 */
export const MUX_PRINTED_CONTROL_WRITE = /^\u001b\[1;1H\u001b\[2K\u001b\[38;5;\d+m(tdv-title-[0-9a-f]{24})\u001b\[0m$/
export function muxPrintedControlWrite(nonce: string): string {
  const name = `tdv-title-${nonce}`
  const color = 16 + (Number.parseInt(nonce.slice(-2), 16) % 216)
  return `\u001b[1;1H\u001b[2K\u001b[38;5;${color}m${name}\u001b[0m`
}

/** The printed text, then the title. Returns the title write. */
export function writeMuxOuterControls(ctx: Pick<TermProbeSource, "randomUUID" | "write">): string {
  const nonce = muxTitleControlNonce(ctx)
  const title = muxTitleControlWrite(nonce)
  ctx.write(muxPrintedControlWrite(nonce))
  ctx.write(title)
  return title
}

/** The row's target, then the two controls. Returns the title write. */
export function writeMuxOuterRow(ctx: Pick<TermProbeSource, "randomUUID" | "write">, target: string): string {
  ctx.write(target)
  return writeMuxOuterControls(ctx)
}

export type MuxOuterRow = {
  /** The criterion branch the mux arm returns; the collector reads the outer record for exactly this branch. */
  branch: string
  /** The row's name in reason text, e.g. `OSC 701`. */
  label: string
  /** The target bytes the probe sends, verbatim, in the words the criterion uses. */
  write: string
}

export const MUX_OUTER_ROWS: Readonly<Record<string, MuxOuterRow>> = {
  "extensions.kitty-graphics": {
    branch: "kitty-graphics-mux-outer-command",
    label: "the Kitty graphics query",
    write: "\u001b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\u001b\\",
  },
  "extensions.osc701-locale": {
    branch: "osc701-mux-outer-command",
    label: "OSC 701",
    write: "\u001b]701;?\u0007",
  },
  "extensions.osc702-version": {
    branch: "osc702-mux-outer-command",
    label: "OSC 702",
    write: "\u001b]702;?\u0007",
  },
  "extensions.osc776-cell-size": {
    branch: "osc776-mux-outer-command",
    label: "OSC 776",
    write: "\u001b]776;?\u0007",
  },
  "extensions.osc7770-font-size": {
    branch: "osc7770-mux-outer-command",
    label: "OSC 7770",
    write: "\u001b]7770;?\u0007",
  },
}

/**
 * Commands a multiplexer passes on or drops, and answers neither way (#34529). Only a run whose collector can read the
 * outer log takes these arms (`ctx.outerCommandLog`); every other run keeps the row's own callback.
 */
export const MUX_OUTER_LOG_ROWS: Readonly<Record<string, MuxOuterRow>> = {
  "extensions.osc9-progress": {
    branch: "osc9-progress-mux-outer-command",
    label: "OSC 9;4",
    write: "\u001b]9;4;1;50\u0007",
  },
  "extensions.osc113-reset-pointer-fg": {
    branch: "osc113-mux-outer-command",
    label: "OSC 113",
    write: "\u001b]113\u0007",
  },
  "extensions.osc114-reset-pointer-bg": {
    branch: "osc114-mux-outer-command",
    label: "OSC 114",
    write: "\u001b]114\u0007",
  },
  "extensions.osc176-app-id": {
    branch: "osc176-mux-outer-command",
    label: "OSC 176",
    write: "\u001b]176;terminfo-test\u0007",
  },
  "extensions.osc440-audio": {
    branch: "osc440-mux-outer-command",
    label: "OSC 440",
    write: "\u001b]440;bell.wav\u0007",
  },
  "extensions.osc555-flash": {
    branch: "osc555-mux-outer-command",
    label: "OSC 555",
    write: "\u001b]555\u0007",
  },
  "extensions.osc666-termprop": {
    branch: "osc666-mux-outer-command",
    label: "OSC 666",
    write: "\u001b]666;test-prop=value\u0007",
  },
  "extensions.osc710-font-normal": {
    branch: "osc710-mux-outer-command",
    label: "OSC 710",
    write: "\u001b]710;monospace\u0007",
  },
  "extensions.osc3008-context": {
    branch: "osc3008-mux-outer-command",
    label: "OSC 3008",
    write: "\u001b]3008;start=terminfo-probe;type=command\u0007",
  },
}

/**
 * #33630 Slice B (@cto 04909b3f), #34529 Piece 124 item 8 & Piece 131 (a): the four underline-colour rows read the
 * outer record on Screen 5.0.3 and Herdr 0.9.5. Each row draws a character after SGR 58 (and before/after SGR 59 on the
 * reset row) so a cell-based multiplexer cannot legitimately coalesce the SGR away before painting, then sends the
 * shared printed text and title controls. tmux and every other engine keep the colour capture they had.
 */
export const MUX_OUTER_UNDERLINE_COLOUR_ROWS: Readonly<Record<string, MuxOuterRow>> = {
  "sgr.underline-color-indexed": {
    branch: "underline-color-indexed-mux-outer-command",
    label: "SGR 58 (indexed underline colour)",
    write: "\u001b[4m\u001b[58:5:2mX",
  },
  "sgr.underline-color-rgb": {
    branch: "underline-color-rgb-mux-outer-command",
    label: "SGR 58 (RGB underline colour)",
    write: "\u001b[4m\u001b[58:2::255:0:128mX",
  },
  "sgr.underline.color": {
    branch: "underline-color-mux-outer-command",
    label: "SGR 58 (underline colour)",
    write: "\u001b[4m\u001b[58:2::255:0:128mX",
  },
  "sgr.underline-color-reset": {
    branch: "underline-color-reset-mux-outer-command",
    label: "SGR 59 (underline colour reset)",
    // #34529 Piece 124 item 8: draw one character between SGR 58 and SGR 59 and one after so a cell-based
    // multiplexer cannot legitimately coalesce both SGRs away before painting.
    write: "\u001b[4m\u001b[58:2::255:0:128mX\u001b[59mY",
  },
}

/**
 * #33630 (@cto a084041a GO 7cacdfb5, @cpo/term 2bbd1a0c): `modes.reverse-video` on Screen 5.0.3. The pixel arm keeps its
 * capture; on Screen it writes title control A right after the target frame and `ESC[?5l` then control B at the start
 * of its expected frame, so A closes the window that shows how Screen applied `ESC[?5h` and B closes the one that
 * shows the restore. The reading is the matcher's `findings`; the grade joins it with the arm's own pixels.
 */
export const MUX_OUTER_REVERSE_VIDEO_ROW: MuxOuterRow = {
  branch: "reverse-video-mux-outer-command",
  label: "DEC mode 5 (reverse video)",
  write: "\u001b[?5h",
}

/** What the reverse-video matcher read between the row's start, control A and control B. */
export type MuxReverseVideoFindings = {
  /** A `set_mode 5` reached the outer terminal and was still set at control A (a flash pair is not held). */
  held: boolean
  /** Screen redrew the blank seed cells in SGR 7 before control A. */
  blankReversed: boolean
  /** Screen redrew drawn (non-blank) cells in SGR 7 before control A, and no blank cell. */
  drawnOnly: boolean
  /** Between A and B: a `reset_mode 5` reached the outer terminal, or Screen redrew the blank cells unreversed. */
  restored: boolean
  /** Screen passed `set_mode 5` on only between A and B: after the pixels were read, never while they were. */
  lateSet: boolean
}

function reverseVideoFindings(
  read: Extract<OuterCommandRead, { status: "measured" }>,
): MuxReverseVideoFindings | undefined {
  const found = (read as { findings?: Partial<MuxReverseVideoFindings> }).findings
  if (
    typeof found?.held !== "boolean" ||
    typeof found.blankReversed !== "boolean" ||
    typeof found.drawnOnly !== "boolean" ||
    typeof found.restored !== "boolean" ||
    typeof found.lateSet !== "boolean"
  ) {
    return undefined
  }
  return found as MuxReverseVideoFindings
}

/**
 * Grades Screen's reverse video from the outer record and the arm's own pixels, which must agree (@cto 7cacdfb5).
 * Supported needs a route (a held mode passed to the outer terminal, or Screen's reversed redraw of blank cells) plus
 * the restore, and names every route the record shows. A route with no reversed pixels, or reversed pixels with no
 * route, is a named invalid; neither route with unchanged pixels is Unsupported.
 */
export function muxReverseVideoGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_OUTER_REVERSE_VIDEO_ROW
  if (read.status !== "measured") return muxOuterRowGrade(row)(read)
  // The pixel outcome is stored beside the record, so a stored run replays against its own pixels.
  const state = { outerCommands: read, pixels: callback?.observation?.outcome ?? null }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  const found = reverseVideoFindings(read)
  if (found === undefined) {
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The reverse-video reading carries no findings.`)
  }
  const routes = [
    ...(found.held ? ["passed to the outer terminal"] : []),
    ...(found.blankReversed ? ["the multiplexer redraws the screen reversed"] : []),
  ]
  const route = routes.join(" and ")
  const pixels = callback?.observation?.outcome
  if (pixels !== "supported" && pixels !== "unsupported") {
    return open(
      "probe-todo",
      "Open: the reverse-video pixel read did not decide, so the outer record has nothing to agree with.",
    )
  }
  const reversed = pixels === "supported"
  if (reversed !== routes.length > 0) {
    return open(
      "probe-invalid",
      reversed
        ? "Record-pixel disagreement: the blank cells read reversed, but the outer record shows neither a held DEC mode 5 nor a reversed redraw before control A."
        : `Record-pixel disagreement: the outer record shows reverse video ${route}, but the blank cells did not read reversed before control A.`,
    )
  }
  const decided = (pass: boolean, reason: string): ProbeCallbackResult => ({
    ...parserStateResult(
      pass,
      "reverse video over the whole screen, blank cells included, restored by ESC[?5l",
      state,
      reason,
    ),
    criterionBranch: row.branch,
  })
  if (routes.length === 0) {
    return decided(
      false,
      found.drawnOnly
        ? "Unsupported: the multiplexer reverses drawn cells only; the blank cells stayed unreversed in the outer record and the pixels."
        : found.lateSet
          ? "Unsupported: the multiplexer passed ESC[?5h to the outer terminal only after the next control, with the restore, so the screen was not reversed while it was read; the blank cells did not change."
          : "Unsupported: the multiplexer neither passed ESC[?5h to the outer terminal nor redrew the screen reversed; the blank cells did not change.",
    )
  }
  if (!found.restored) {
    return decided(
      false,
      `Unsupported: reverse video ${route}, but ESC[?5l did not restore the original colours in the outer record.`,
    )
  }
  return decided(
    true,
    `Supported: reverse video ${route}; the blank cells read reversed and ESC[?5l restored the original colours.`,
  )
}

/** The gate's finding for `editing.decrqcra`, in plain words: no line on either channel, so no reader can decide it. */
export const MUX_OUTER_DECRQ_UNREADABLE_BRANCH = "decrqcra-mux-outer-command-unreadable"
export const MUX_OUTER_DECRQ_UNREADABLE =
  "Open: the direct outer run that qualified the other rows sent this rectangle request and its device-attributes control, and the outer terminal reported neither a command line nor an error for it, so nothing in the outer terminal's trace separates a request the multiplexer dropped from one it forwarded. The row cannot be decided by the outer command record."

/** No record, a changed record or a missing control is never a grade: it is an invalid probe, named. */
export const MUX_OUTER_NO_RECORD =
  "No usable command record from the outer terminal, so what the multiplexer sent was not read."

/** The one unread record that says nothing against the run: the reader is not made for its outer terminal. */
export const MUX_OUTER_NO_READER =
  "This test can't read the command record of this run's outer terminal, so what the multiplexer sent was not read."

/** What a decided No says beside "no such line": the text shows the order, and the title that the way was open. */
export function muxOuterProof(read: Extract<OuterCommandRead, { status: "measured" }>): string {
  if (read.passedOn === "title") return "the text printed right after it and the window title, passed on the same way"
  if (read.passedOn === "title-by-setting")
    return "the text printed right after it and the window title, which this multiplexer shows because a setting asks for it"
  return "the forwarding control arriving after the row's write"
}

function outerTrace(
  read: Extract<OuterCommandRead, { status: "measured" }>,
): { sha256: string; lines: number } | undefined {
  const trace = (read as { trace?: { sha256?: unknown; lines?: unknown } }).trace
  if (trace === undefined || typeof trace.sha256 !== "string" || typeof trace.lines !== "number") return undefined
  return { sha256: trace.sha256, lines: trace.lines }
}

/**
 * Grades the outer command reading alone. A target line means the multiplexer forwarded the row's bytes, which is
 * all this reader knows — whether the outer terminal applied the feature is not read here. Controls present and no
 * target line is the criterion's Unsupported. A log without the controls is not tested. Other unmeasured reads are
 * probe-invalid with the reader's own reason.
 */
export function muxOuterRowGrade(
  row: MuxOuterRow,
  words?: {
    passedOn?: string
    dropped: string | ((seen: unknown) => string)
    /** Why this record can't give a No yet; undefined when nothing speaks against one. */
    unsettled?: (read: Extract<OuterCommandRead, { status: "measured" }>, seen: unknown) => string | undefined
  },
) {
  return (read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult => {
    const seen: unknown =
      (words?.unsettled !== undefined || typeof words?.dropped === "function") && callback?.response
        ? JSON.parse(callback.response)
        : undefined
    const state = { outerCommands: read, ...(seen !== undefined && { seen }) }
    const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
      pass: false,
      response: JSON.stringify(state),
      criterionBranch: row.branch,
      tests: [{ id: "outer-command-record", status, reason }],
    })
    if (read.status !== "measured") {
      if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
      if (read.noPrintedControl) return open("probe-todo", read.reason)
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
    }
    const outer = `${read.outer.app} ${read.outer.version}`
    if (read.targetSent) {
      return open(
        "probe-todo",
        words?.passedOn ??
          `${row.label} reached the outer terminal (${outer}); whether the outer terminal applied it was not read.`,
      )
    }
    const trace = outerTrace(read)
    if (trace === undefined) {
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
    }
    const unsettled = words?.unsettled?.(read, seen)
    if (unsettled !== undefined) return open("probe-todo", unsettled)
    const dropped =
      typeof words?.dropped === "function"
        ? words.dropped(seen)
        : (words?.dropped ?? `Unsupported: the multiplexer did not forward ${row.label}`)
    return {
      ...parserStateResult(
        false,
        `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line`,
        state,
        `${dropped}: the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line in that invocation's window (${trace.lines} lines; trace sha256 ${trace.sha256}).`,
      ),
      criterionBranch: row.branch,
    }
  }
}

/**
 * Reading the clipboard through Zellij or Herdr (@cpo/term ce0e07ec, #34529). An answer decides alone, also one the
 * terminal around the multiplexer gave: a clipboard belongs to nobody in between. Without an answer the outer log
 * decides, and only in a run whose Kitty allows reading and whose multiplexer has just written to the clipboard.
 */
export const MUX_CLIPBOARD_READ_ROW: MuxOuterRow = {
  branch: "osc52-read-mux-outer-command",
  label: "the question for the clipboard (OSC 52)",
  write: "\u001b]52;c;?\u0007",
}
export const muxClipboardReadGrade = muxOuterRowGrade(MUX_CLIPBOARD_READ_ROW, {
  passedOn:
    "Open: the multiplexer passed the question for the clipboard on, but no answer came back to the program in this run.",
  dropped: "The multiplexer lets a program write to the clipboard, but doesn't answer when it asks to read it",
})

/**
 * Mode 1007 in a multiplexer whose wheel sends the same arrow keys with the mode off, on and off again. The log is read
 * from the start of the run, because the multiplexer asks for mouse reports when it starts.
 */
export const MUX_ALT_SCROLL_ROW: MuxOuterRow = {
  branch: "alt-scroll-1007-mux-outer-command",
  label: "mode 1007",
  write: "\u001b[?1007h",
}
export const SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE =
  "Screen has no second screen as delivered, so the wheel was tried on the one it has."

export const muxAltScrollGrade = muxOuterRowGrade(MUX_ALT_SCROLL_ROW, {
  passedOn: "Open: the multiplexer passed mode 1007 on, so the arrow keys may come from the terminal around it.",
  dropped: (seen) =>
    seen !== null && typeof seen === "object" && (seen as { screenSingleScreen?: unknown }).screenSingleScreen === true
      ? `The wheel sends arrow keys here whether the mode is on or off. ${SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE}`
      : "The wheel sends arrow keys here whether the mode is on or off",
})

/** The arm's own result while the outer log is still unread. */
export function waitingForOuterLog(row: MuxOuterRow, seen: object): ProbeCallbackResult {
  return {
    pass: false,
    response: JSON.stringify(seen),
    criterionBranch: row.branch,
    tests: [
      {
        id: "outer-command-record",
        status: "probe-todo",
        reason: `Waiting for the outer terminal's command record for ${row.label}.`,
      },
    ],
  }
}

/**
 * Focus reports through a multiplexer that never told the terminal around it that the program wants them (@cpo/term
 * f649c457). The window really lost and regained the focus three times, and a mouse mode of the same program came through.
 */
export const MUX_FOCUS_ROW: MuxOuterRow = {
  branch: "focus-1004-mux-outer-command",
  label: "mode 1004",
  write: "\u001b[?1004h",
}
export const muxFocusGrade = muxOuterRowGrade(MUX_FOCUS_ROW, {
  passedOn: "Open: the multiplexer passed mode 1004 on, but no focus report came back to the program in this run.",
  dropped: "The multiplexer doesn't pass the mode on, so the program gets no focus reports",
  unsettled: (read) =>
    read.findings?.mouse === true
      ? undefined
      : "The outer terminal's log doesn't show the mouse mode sent beside mode 1004, so a missing mode 1004 says nothing",
})

/**
 * The color stack through a multiplexer. A palette color (OSC 4) may not get through at all, so the background (OSC 11)
 * shows the effect: set after the push, it stays after the pop. Where the log shows that OSC 11 gets through, a No needs
 * that picture too, or the multiplexer might keep a stack of its own (@cpo/term f649c457).
 */
export const MUX_COLOR_STACK_ROWS = {
  push: {
    branch: "color-stack-push-mux-outer-command",
    label: "the push of the color stack (CSI # P)",
    write: "\u001b[#P",
  },
  pop: {
    branch: "color-stack-pop-mux-outer-command",
    label: "the pop of the color stack (CSI # Q)",
    write: "\u001b[#Q",
  },
} as const satisfies Record<string, MuxOuterRow>
export const muxColorStackGrade = (operation: keyof typeof MUX_COLOR_STACK_ROWS) =>
  muxOuterRowGrade(MUX_COLOR_STACK_ROWS[operation], {
    dropped: "The multiplexer doesn't pass this command on",
    unsettled(read, seen) {
      const afterPop = (seen as { afterPop?: string } | undefined)?.afterPop
      return read.findings?.color !== true || afterPop === "the color stays"
        ? undefined
        : `The multiplexer passes a background color on, but the pictures don't show that it stays after the pop (${afterPop ?? "no pictures"})`
    },
  })

/**
 * DECRQCRA through Screen or tmux using Kitty's `--dump-bytes` raw byte file (#34529 Piece 50 step 4, @cpo/term).
 * A No requires ALL of:
 * (a) direct Kitty control run of the same version wrote this exact DECRQCRA command into its raw bytes file,
 * (b) a passed-on command (the title) stands in the mux run's raw bytes file AFTER the place where DECRQCRA should be,
 * (c) the cursor-position question (CSI 6 n) behind DECRQCRA was answered,
 * (d) no checksum answer came (with DA1 sentinel answered cleanly),
 * (e) two equal runs (enforced across runs at review/placement).
 * Command present in raw bytes -> Open (and report to @cpo/term). File missing, empty, or cut off -> Open.
 * Raw bytes themselves are NEVER copied into the record — only the file's byte length and SHA-256.
 */
export const MUX_CHECKSUM_ROW: MuxOuterRow = {
  branch: "decrqcra-mux-outer-command",
  label: "the checksum request (DECRQCRA)",
  write: "\u001b[1;1;1;1;1;5*y",
}
/** A made-up request of the same form. The record names whether it got through; it decides nothing. */
export const MUX_CHECKSUM_MADE_UP = "\u001b[1;1;1;1;1;5*k"

export function muxChecksumGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_CHECKSUM_ROW
  const seen = callback?.response ? (JSON.parse(callback.response) as Record<string, unknown>) : undefined
  const state = { outerCommands: read, ...(seen !== undefined && { seen }) }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
  }
  if (read.targetSent) {
    return open(
      "probe-todo",
      "Open: the checksum command (DECRQCRA) appears in Kitty's raw bytes file, so the multiplexer passed it on; report to @cpo/term.",
    )
  }
  const mux = seen?.mux
  if (mux !== "screen" && mux !== "tmux") {
    return open("probe-todo", "Open: Kitty raw-bytes grading for editing.decrqcra applies only to Screen or tmux.")
  }
  if (seen?.checksumAnswered !== false || seen?.sentinelAnswered !== true) {
    return open(
      "probe-todo",
      "Open: checksum silence with a clean sentinel was not established before reading raw bytes.",
    )
  }
  const fence = seen?.fence as { row?: unknown; col?: unknown } | null | undefined
  if (!fence || typeof fence.row !== "number" || typeof fence.col !== "number") {
    return open(
      "probe-todo",
      "Open: no cursor-position answer came back behind the checksum command, so the multiplexer may not have read it yet.",
    )
  }
  if (read.findings?.rawBytes !== true) {
    return open(
      "probe-todo",
      "Open: editing.decrqcra requires Kitty's raw bytes file (--dump-bytes), not --dump-commands.",
    )
  }
  if (read.findings?.directKittyControlVerified !== true) {
    return open(
      "probe-todo",
      "Open: no verified direct Kitty raw-bytes control run proves this Kitty version writes DECRQCRA into its raw bytes file.",
    )
  }
  if (read.findings?.titleAfterCommand !== true) {
    return open(
      "probe-todo",
      "Open: Kitty's raw bytes file does not show the passed-on title command after the place where DECRQCRA should be.",
    )
  }
  const detail = read.detail as
    | {
        bytesFile?: { length?: unknown; sha256?: unknown }
        directControl?: {
          controlRunId?: unknown
          version?: unknown
          bytesFileLength?: unknown
          bytesFileSha256?: unknown
        }
      }
    | undefined
  const bytesFile = detail?.bytesFile
  const directControl = detail?.directControl
  if (
    typeof bytesFile?.length !== "number" ||
    !Number.isSafeInteger(bytesFile.length) ||
    bytesFile.length <= 0 ||
    typeof bytesFile.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(bytesFile.sha256)
  ) {
    return open("probe-todo", "Open: Kitty's raw bytes file length or SHA-256 is missing from the record.")
  }
  if (
    typeof directControl?.controlRunId !== "string" ||
    directControl.controlRunId.length === 0 ||
    directControl.version !== read.outer.version ||
    typeof directControl.bytesFileLength !== "number" ||
    directControl.bytesFileLength <= 0 ||
    typeof directControl.bytesFileSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(directControl.bytesFileSha256)
  ) {
    return open("probe-todo", "Open: direct Kitty raw-bytes control metadata is incomplete or version-mismatched.")
  }
  const muxLabel = mux === "screen" ? "Screen" : "tmux"
  const card = `${muxLabel} neither answers this command nor passes it on.`
  return {
    ...parserStateResult(
      false,
      "direct Kitty raw-bytes control contains DECRQCRA, cursor question behind DECRQCRA answered, passed-on title stands after DECRQCRA in raw bytes, and DECRQCRA is absent from raw bytes",
      state,
      card,
    ),
    criterionBranch: row.branch,
  }
}

/**
 * Asking for the background color where the terminal around the multiplexer answers. That answer is right: the pane shows
 * that terminal's background. The callback has compared it with the color this terminal was started with; the log has to
 * show the question (@cpo/term f649c457).
 */
export const MUX_BACKGROUND_ROW: MuxOuterRow = {
  branch: "osc11-query-mux-outer-command",
  label: "the question for the background color (OSC 11)",
  write: "\u001b]11;?\u0007",
}
export function muxBackgroundGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_BACKGROUND_ROW
  const seen: unknown = callback?.response ? JSON.parse(callback.response) : undefined
  const state = { outerCommands: read, seen }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
  }
  if (!read.targetSent) {
    return open(
      "probe-todo",
      "An answer came, but the outer terminal's log doesn't show the question, so who answered is open.",
    )
  }
  const note =
    "The multiplexer passes the question on, and the terminal around it answers. The answer can arrive after the multiplexer's own answers."
  return {
    ...parserStateResult(true, "the color the terminal around the multiplexer was started with", state, note),
    note,
    criterionBranch: row.branch,
  }
}

/**
 * Cursor color (OSC 12) in a multiplexer that neither answers OSC 12 nor passes it on (#34529). Both queries got a
 * fenced silence (DA1 answered behind them), and Kitty's log shows neither a query nor a set for OSC 12 while the
 * controls arrived. Pinned to audited versions (Screen 5.0.3 ansi.c:1272; Zellij 0.46.1 grid.rs:5697-5699).
 */
export const MUX_CURSOR_COLOR_ROW: MuxOuterRow = {
  branch: "osc12-cursor-color-mux-outer-command",
  label: "OSC 12 (cursor color)",
  write: "\u001b]12;rgb:12/34/56\u0007",
}
export const muxCursorColorGrade = muxOuterRowGrade(MUX_CURSOR_COLOR_ROW, {
  passedOn:
    "Open: the multiplexer passed OSC 12 on to the outer terminal; whether the cursor color changed was not read here.",
  dropped: "The multiplexer neither answers OSC 12 nor passes it on",
})

/**
 * Scrollback scroll-up (OSC 720) in a multiplexer whose source handles no OSC 720 and whose outer log shows it was not
 * passed on (#34529). Requires a CPR answer behind OSC 720 to prove the multiplexer read everything before the controls.
 * Pinned to audited versions (Screen 5.0.3 ansi.c:1272; Zellij 0.46.1 grid.rs:5499-5904).
 */
export const MUX_OSC720_ROW: MuxOuterRow = {
  branch: "osc720-scroll-up-mux-outer-command",
  label: "OSC 720",
  write: "\u001b]720;3\u0007",
}
export const muxOsc720Grade = muxOuterRowGrade(MUX_OSC720_ROW, {
  passedOn:
    "Open: the multiplexer passed OSC 720 on to the outer terminal; whether the viewport scrolled was not read here.",
  dropped: "The multiplexer neither scrolls the viewport on OSC 720 nor passes it on",
  unsettled: (_read, seen) =>
    (seen as { fence?: unknown } | undefined)?.fence
      ? undefined
      : "No cursor-position answer came back after OSC 720, so the multiplexer may not have read the command yet",
})

/**
 * Commandline mark (OSC 633;E) in Herdr 0.9.5 (#34529): src/pane/osc.rs:284-643 has no 633 and vendored
 * libghostty-vt/src/terminal/osc.zig:795-799 rejects every OSC 633 at byte '3'. Requires a CPR answer behind OSC 633;E.
 */
export const MUX_OSC633E_ROW: MuxOuterRow = {
  branch: "osc633-e-mux-outer-command",
  label: "OSC 633;E",
  write: "\u001b]633;E;ls -la;nonce123\u0007",
}
const defaultMuxOsc633eGrade = muxOuterRowGrade(MUX_OSC633E_ROW, {
  passedOn:
    "Open: the multiplexer passed OSC 633;E on to the outer terminal; whether it was applied was not read here.",
  dropped: "The multiplexer does not pass OSC 633;E on",
  unsettled: (_read, seen) =>
    (seen as { fence?: unknown } | undefined)?.fence
      ? undefined
      : "No cursor-position answer came back after OSC 633;E, so the multiplexer may not have read the command yet",
})
export function muxOsc633eGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const seen = callback?.response ? (JSON.parse(callback.response) as { screenKittyLog?: unknown }) : undefined
  if (seen?.screenKittyLog === true) return screenKittyLogGrade("extensions.osc633-e")(read, callback)
  return defaultMuxOsc633eGrade(read, callback)
}

/**
 * Kitty advanced clipboard (OSC 5522) in Zellij 0.46.1 (#34529 Piece 123 pt 4): zellij-server/src/panes/grid.rs
 * csi_dispatch (:6223-6255) answers DECRPM only for 2026/2027/2031 (so 12 of 14 controls stay silent) and
 * osc_dispatch (:5508-5904) drops OSC 5522 silently in `_ => {}` (:5898-5903). Outer Kitty 0.51.1 logs
 * `clipboard_control 5522 ...` (kitty/vt-parser.c:649-653) and `report_mode_status 5522 ...` when forwarded.
 */
export const MUX_OSC5522_ROW: MuxOuterRow = {
  branch: "osc5522-clipboard-mux-outer-command",
  label: "OSC 5522",
  write: "\u001b]5522;type=write\u0007",
}
const defaultMuxOsc5522Grade = muxOuterRowGrade(MUX_OSC5522_ROW, {
  passedOn:
    "Open: the multiplexer passed OSC 5522 on to the outer terminal; whether it was applied was not read here.",
  dropped: "The multiplexer neither answers OSC 5522 nor passes it on",
  unsettled: (_read, seen) =>
    (seen as { fence?: unknown } | undefined)?.fence
      ? undefined
      : "No cursor-position answer came back after OSC 5522, so the multiplexer may not have read the command yet",
})
export function muxOsc5522Grade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const seen = callback?.response ? (JSON.parse(callback.response) as { screenKittyLog?: unknown }) : undefined
  if (seen?.screenKittyLog === true) return screenKittyLogGrade("extensions.osc5522-clipboard")(read, callback)
  return defaultMuxOsc5522Grade(read, callback)
}

/** Exact card wording required for GNU Screen 5.0.3's 16 outer-Kitty-log rows (#34529 Piece 51 Step 2). */
export const SCREEN_KITTY_LOG_NOTE = "Screen neither uses this command nor passes it on."

/** Screen 5.0.3 StringEnd OSC dispatch source lines audited in piece49-screen-marks.md (#34529 Piece 51). */
export const SCREEN_KITTY_LOG_SOURCE = "screen-5.0.3/ansi.c:1242-1294 (SHA256 941c98ff)"

/** Kitty v0.51.1 OSC 133 dump line covering all 133 sub-letters including B and P (#34529 Piece 51 Step 2). */
export const SCREEN_KITTY_LOG_133_SOURCE = "kitty v0.51.1 vt-parser.c:661-665"

/**
 * The 16 GNU Screen 5.0.3 rows read from outer Kitty 0.51.1's `--dump-commands` log (#34529 Piece 51 Step 2).
 * Only GNU Screen uses these arms (`ctx.mux === "screen" && ctx.outerCommandLog === true`); tmux, Zellij, and
 * Herdr keep their own readers untouched.
 */
export const SCREEN_KITTY_LOG_ROWS: Readonly<Record<string, MuxOuterRow>> = {
  "extensions.osc133-a": {
    branch: "screen-kitty-log",
    label: "OSC 133;A",
    write: "\u001b]133;A\u0007",
  },
  "extensions.osc133-b": {
    branch: "screen-kitty-log",
    label: "OSC 133;B",
    write: "\u001b]133;B\u0007",
  },
  "extensions.osc133-c": {
    branch: "screen-kitty-log",
    label: "OSC 133;C",
    write: "\u001b]133;C\u0007",
  },
  "extensions.osc133-d": {
    branch: "screen-kitty-log",
    label: "OSC 133;D",
    write: "\u001b]133;D;0\u0007",
  },
  "extensions.osc133-p": {
    branch: "screen-kitty-log",
    label: "OSC 133;P",
    write: "\u001b]133;P\u0007",
  },
  "extensions.semantic-prompts": {
    branch: "screen-kitty-log",
    label: "OSC 133",
    write: "\u001b]133;A\u0007",
  },
  "extensions.osc633-a": {
    branch: "screen-kitty-log",
    label: "OSC 633;A",
    write: "\u001b]633;A\u0007",
  },
  "extensions.osc633-b": {
    branch: "screen-kitty-log",
    label: "OSC 633;B",
    write: "\u001b]633;B\u0007",
  },
  "extensions.osc633-c": {
    branch: "screen-kitty-log",
    label: "OSC 633;C",
    write: "\u001b]633;C\u0007",
  },
  "extensions.osc633-d": {
    branch: "screen-kitty-log",
    label: "OSC 633;D",
    write: "\u001b]633;D;0\u0007",
  },
  "extensions.osc633-e": {
    branch: MUX_OSC633E_ROW.branch,
    label: MUX_OSC633E_ROW.label,
    write: MUX_OSC633E_ROW.write,
  },
  "extensions.osc633-p": {
    branch: "screen-kitty-log",
    label: "OSC 633;P",
    write: "\u001b]633;P;Cwd=/tmp\u0007",
  },
  "extensions.osc-633-vscode": {
    branch: "screen-kitty-log",
    label: "OSC 633",
    write: "\u001b]633;A\u0007",
  },
  "extensions.osc7-cwd": {
    branch: "screen-kitty-log",
    label: "OSC 7",
    write: "\u001b]7;file://localhost/terminfo-cwd\u0007",
  },
  "extensions.osc8": {
    branch: "screen-kitty-log",
    label: "OSC 8",
    write: "\u001b]8;id=terminfo;https://terminfo.dev/osc8\u0007LINK\u001b]8;;\u0007",
  },
  "extensions.osc5522-clipboard": {
    branch: MUX_OSC5522_ROW.branch,
    label: MUX_OSC5522_ROW.label,
    write: MUX_OSC5522_ROW.write,
  },
}

/**
 * Grader for GNU Screen 5.0.3's 16 rows read via Kitty's outer command log (#34529 Piece 51 Step 2).
 * Grades Unsupported ONLY when:
 * - outer Kitty log was measured (not missing/unreadable/no printed control),
 * - the target command did NOT arrive in Kitty's log (`targetSent === false`; if it did -> Open),
 * - the same-run OSC 2 title Screen passes on arrived (`passedOn === "title"`),
 * - the cursor-position end marker behind the command was answered (`seen.fence` present).
 */
export function screenKittyLogGrade(featureId: string) {
  const row = SCREEN_KITTY_LOG_ROWS[featureId]
  if (row === undefined) throw new Error(`No Screen Kitty-log row declared for ${featureId}`)
  const cites133Line = featureId === "extensions.osc133-b" || featureId === "extensions.osc133-p"
  return (read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult => {
    const seen: unknown = callback?.response ? JSON.parse(callback.response) : undefined
    const state = {
      outerCommands: read,
      ...(seen !== undefined && { seen }),
      screenSource: SCREEN_KITTY_LOG_SOURCE,
      ...(cites133Line && { kittyLogSource: SCREEN_KITTY_LOG_133_SOURCE }),
    }
    const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
      pass: false,
      response: JSON.stringify(state),
      criterionBranch: row.branch,
      tests: [{ id: "outer-command-record", status, reason }],
    })
    if (read.status !== "measured") {
      if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
      if (read.noPrintedControl) return open("probe-todo", read.reason)
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
    }
    const outer = `${read.outer.app} ${read.outer.version}`
    if (read.targetSent) {
      return open(
        "probe-todo",
        `Open: Screen passed ${row.label} on to ${outer}; whether ${outer} applied it was not read here.`,
      )
    }
    const trace = outerTrace(read)
    if (trace === undefined) {
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
    }
    if (read.passedOn !== "title") {
      return open(
        "probe-todo",
        `Open: the outer terminal's log did not show this run's OSC 2 title arriving through Screen (${read.passedOn ?? "none"}).`,
      )
    }
    if (!(seen as { fence?: unknown } | undefined)?.fence) {
      return open(
        "probe-todo",
        `Open: no cursor-position answer came back after ${row.label}, so Screen may not have read the command yet.`,
      )
    }
    const sources = cites133Line
      ? `${SCREEN_KITTY_LOG_SOURCE}; ${SCREEN_KITTY_LOG_133_SOURCE}`
      : SCREEN_KITTY_LOG_SOURCE
    const note =
      `${SCREEN_KITTY_LOG_NOTE} (${sources}; outer terminal's command record shows ${muxOuterProof(read)}, ` +
      `and no ${row.label} line in that invocation's window: ${trace.lines} lines; trace sha256 ${trace.sha256}).`
    return {
      ...parserStateResult(
        false,
        `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line`,
        state,
        note,
      ),
      criterionBranch: row.branch,
    }
  }
}

/**
 * Wrap the 16 GNU Screen 5.0.3 rows so that ONLY Screen with Kitty's outer command log (`ctx.mux === "screen" &&
 * ctx.outerCommandLog === true`) sends the target command, waits for the CPR end marker, writes the printed + title
 * controls, and grades from Kitty's log (#34529 Piece 51 Step 2). tmux, Zellij, Herdr, and direct apps stay untouched.
 */
export function withScreenKittyLogRows(definition: ProbeDefinition): ProbeDefinition {
  const row = SCREEN_KITTY_LOG_ROWS[definition.id]
  const term = definition.term
  if (row === undefined || typeof term !== "function") return definition
  const is5522 = definition.id === "extensions.osc5522-clipboard"
  const is633e = definition.id === "extensions.osc633-e"
  return {
    ...definition,
    term: async (ctx) => {
      if (ctx.mux !== "screen" || ctx.outerCommandLog !== true) return term(ctx)
      let decrqmRaw: string | undefined
      if (is5522) {
        const reply = await ctx.queryWithSentinelOutcome("\u001b[?5522$p", /\u001b\[\?5522;([0-4])\$y/)
        if (reply.match !== null && reply.sentinel === undefined) return term(ctx)
        decrqmRaw = reply.raw
      }
      ctx.write(row.write)
      const fence = await ctx.queryCursorPosition()
      writeMuxOuterControls(ctx)
      return waitingForOuterLog(row, {
        screenKittyLog: true,
        command: row.write,
        ...(decrqmRaw !== undefined && { decrqmRaw }),
        fence,
        screenSource: SCREEN_KITTY_LOG_SOURCE,
      })
    },
    ...(is633e || is5522 ? {} : { outerCommands: { branch: row.branch, grade: screenKittyLogGrade(definition.id) } }),
  }
}

export type MuxControlledKittyLogRow = MuxOuterRow & {
  /** Which multiplexers take this outer-Kitty-log arm; every other mux keeps its own probe. */
  readonly muxes: readonly ("screen" | "tmux" | "zellij" | "herdr")[]
  /** Plain-language finding when the command is absent from Kitty's log behind the controls and CPR fence. */
  readonly dropped: string
}

/**
 * Piece 127 (#34529) multiplexer rows read from outer Kitty 0.51.1's `--dump-commands` log.
 * Every No requires ALL FOUR gates:
 * 1. target command missing from Kitty's log (`targetSent === false`; present -> Open),
 * 2. printed text and OSC 2 title present after it (`passedOn === "title" | "title-by-setting"`),
 * 3. cursor-position answer behind the command (`seen.fence`),
 * 4. verified direct Kitty control run confirming Kitty logs that exact command (`directKittyControlVerified === true`).
 * Missing control -> Open (never No). Scoped per row: Screen-only for 104/110/30001/30101/kitty-graphics.transmit,
 * Screen+Zellij for 112 (never tmux or Herdr), and all four muxes for 117/119.
 */
export const MUX_CONTROLLED_KITTY_LOG_ROWS: Readonly<Record<string, MuxControlledKittyLogRow>> = {
  "extensions.osc104-reset-palette": {
    branch: "osc104-mux-outer-command",
    label: "OSC 104",
    write: "\u001b]104;0\u0007",
    muxes: ["screen"],
    dropped: "Screen neither uses OSC 104 nor passes it on",
  },
  "extensions.osc110-reset-fg": {
    branch: "osc110-mux-outer-command",
    label: "OSC 110",
    write: "\u001b]110\u0007",
    muxes: ["screen"],
    dropped: "Screen neither uses OSC 110 nor passes it on",
  },
  "extensions.osc112-reset-cursor": {
    branch: "osc112-mux-outer-command",
    label: "OSC 112",
    write: "\u001b]112\u0007",
    muxes: ["screen", "zellij"],
    dropped: "The multiplexer neither uses OSC 112 nor passes it on",
  },
  "extensions.osc117-reset-highlight-bg": {
    branch: "osc117-mux-outer-command",
    label: "OSC 117",
    write: "\u001b]117\u0007",
    muxes: ["screen", "tmux", "zellij", "herdr"],
    dropped: "The multiplexer neither uses OSC 117 nor passes it on",
  },
  "extensions.osc119-reset-highlight-fg": {
    branch: "osc119-mux-outer-command",
    label: "OSC 119",
    write: "\u001b]119\u0007",
    muxes: ["screen", "tmux", "zellij", "herdr"],
    dropped: "The multiplexer neither uses OSC 119 nor passes it on",
  },
  "extensions.osc30001-color-stack-push": {
    branch: "osc30001-mux-outer-command",
    label: "OSC 30001",
    write: "\u001b]30001\u0007",
    muxes: ["screen"],
    dropped: "Screen neither uses OSC 30001 nor passes it on",
  },
  "extensions.osc30101-color-stack-pop": {
    branch: "osc30101-mux-outer-command",
    label: "OSC 30101",
    write: "\u001b]30101\u0007",
    muxes: ["screen"],
    dropped: "Screen neither uses OSC 30101 nor passes it on",
  },
  "extensions.kitty-graphics.transmit": {
    branch: "kitty-graphics-transmit-mux-outer-command",
    label: "Kitty graphics transmit",
    write: "\u001b_Ga=t,f=24,s=1,v=1,t=d,I=31;AAAA\u001b\\",
    muxes: ["screen", "tmux"],
    dropped: "The multiplexer neither uses Kitty graphics transmit nor passes it on",
  },
}

export function muxControlledKittyLogGrade(featureId: string) {
  const row = MUX_CONTROLLED_KITTY_LOG_ROWS[featureId]
  if (row === undefined) throw new Error(`No controlled Kitty-log row declared for ${featureId}`)
  return (read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult => {
    const seen: unknown = callback?.response ? JSON.parse(callback.response) : undefined
    const detailObj =
      read.status === "measured" && read.detail && typeof read.detail === "object"
        ? (read.detail as {
            directControl?: { controlRunId?: unknown; commandPresent?: unknown }
            directControlError?: unknown
          })
        : undefined
    const state = {
      outerCommands: read,
      ...(seen !== undefined && { seen }),
    }
    const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
      pass: false,
      response: JSON.stringify(state),
      criterionBranch: row.branch,
      tests: [{ id: "outer-command-record", status, reason }],
    })
    if (read.status !== "measured") {
      if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
      if (read.noPrintedControl) return open("probe-todo", read.reason)
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
    }
    const outer = `${read.outer.app} ${read.outer.version}`
    if (read.targetSent) {
      return open(
        "probe-todo",
        `Open: the multiplexer passed ${row.label} on to ${outer}; whether ${outer} applied it was not read here.`,
      )
    }
    const controlRunId = detailObj?.directControl?.controlRunId
    if (
      read.findings?.directKittyControlVerified !== true ||
      detailObj?.directControl?.commandPresent !== true ||
      typeof controlRunId !== "string" ||
      controlRunId.length === 0
    ) {
      const detail =
        typeof detailObj?.directControlError === "string" && detailObj.directControlError.length > 0
          ? detailObj.directControlError
          : `Direct ${outer} control run did not confirm ${row.label} in Kitty's log.`
      return open("probe-todo", `Open: ${detail}`)
    }
    const trace = outerTrace(read)
    if (trace === undefined) {
      return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
    }
    if (read.passedOn !== "title" && read.passedOn !== "title-by-setting") {
      return open(
        "probe-todo",
        `Open: the outer terminal's log did not show this run's OSC 2 title arriving (${read.passedOn ?? "none"}).`,
      )
    }
    const fence = (seen as { fence?: { row?: unknown; col?: unknown } | null } | undefined)?.fence
    if (!fence || typeof fence.row !== "number" || typeof fence.col !== "number") {
      return open(
        "probe-todo",
        `Open: no cursor-position answer came back after ${row.label}, so the multiplexer may not have read the command yet.`,
      )
    }
    const note =
      `${row.dropped} (direct ${outer} control run ${controlRunId} logged ${row.label}; ` +
      `outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line in that invocation's window: ` +
      `${trace.lines} lines; trace sha256 ${trace.sha256}).`
    return {
      ...parserStateResult(
        false,
        `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line`,
        state,
        note,
      ),
      criterionBranch: row.branch,
    }
  }
}

export function withMuxControlledKittyLogRows(definition: ProbeDefinition): ProbeDefinition {
  const row = MUX_CONTROLLED_KITTY_LOG_ROWS[definition.id]
  const term = definition.term
  if (row === undefined || typeof term !== "function") return definition
  return {
    ...definition,
    term: async (ctx) => {
      if (ctx.outerCommandLog !== true) return term(ctx)
      // #34529: unified.ts sets ctx.mux only for "screen" | "tmux" (probeContextMux) and leaves ctx.mux and
      // ctx.backendName undefined on Herdr/Zellij mux runs, while outerCommandLog === true is granted only when
      // beginMuxSgrCommandRead matched this exact (mux, version, featureId) declaration in app-semantic-state.ts.
      const muxId = ctx.mux ?? ctx.backendName
      const allowed =
        muxId !== undefined
          ? (muxId === "screen" || muxId === "tmux" || muxId === "zellij" || muxId === "herdr") &&
            row.muxes.includes(muxId)
          : row.muxes.includes("zellij") || row.muxes.includes("herdr")
      if (!allowed) return term(ctx)
      ctx.write(row.write)
      const fence = await ctx.queryCursorPosition()
      writeMuxOuterControls(ctx)
      return waitingForOuterLog(row, {
        controlledKittyLog: true,
        ...(muxId !== undefined && { mux: muxId }),
        command: row.write,
        fence,
      })
    },
    outerCommands: { branch: row.branch, grade: muxControlledKittyLogGrade(definition.id) },
  }
}

/**
 * Smooth scrolling (DEC mode 4, DECSCLM) in a multiplexer (#34529, @cpo/term 4f1311bf / 7422e370):
 * A No requires equal times for 400 lines with mode 4 off and on, a CPR answer behind ESC[?4h, the outer log controls,
 * and no `screen_set_mode 4 1` in Kitty's log. If the multiplexer names mode 4 in DECRPM (`claimed`), equal times give
 * a No only for a version whose source was read (`SCROLL_MODE_READ`, e.g. Herdr 0.9.5); any other version stays open.
 */
export const MUX_SMOOTH_SCROLL_ROW: MuxOuterRow = {
  branch: "decsclm-mux-outer-command",
  label: "mode 4 (smooth scrolling)",
  write: "\u001b[?4h",
}
export const muxSmoothScrollGrade = muxOuterRowGrade(MUX_SMOOTH_SCROLL_ROW, {
  passedOn:
    "Open: the multiplexer passed mode 4 (smooth scrolling) on to the outer terminal; whether the terminal scrolled smoothly was not read here.",
  dropped: "The multiplexer neither slows scrolling with mode 4 on nor passes mode 4 on to the terminal around it",
  unsettled: (_read, seen) => {
    const data = seen as
      | {
          fence?: unknown
          claimed?: boolean
          documented?: string
          pace?: { verdict?: string; pairs?: { off: number; on: number }[] }
        }
      | undefined
    if (!data?.fence) {
      return "No cursor-position answer came back after mode 4, so the multiplexer may not have read the command yet"
    }
    const verdict = data.pace?.verdict
    const times = (data.pace?.pairs ?? []).map((pair) => `${pair.on} ms on, ${pair.off} ms off`).join("; ")
    if (verdict !== "same") {
      return `The time for 400 lines didn't settle whether mode 4 works (${times || "no pairs"})`
    }
    if (data.claimed && !data.documented) {
      return `The multiplexer names mode 4, 400 lines took about as long with it on (${times}), and this version's source has not been read`
    }
    return undefined
  },
})

/**
 * Progress bar (OSC 9;4) in Herdr 0.9.5 (#34529 Piece 43 Step 6, Piece 131 (b)):
 * No is possible (not Untestable) only when ALL hold:
 * (a) whole-window capture stayed unchanged after OSC 9;4;1;50 (with paint/restore and made-up OSC 99999 controls),
 * (b) Kitty's outer command log shows no OSC 9;4 forwarded although this run's printed text and window title arrived
 *     in the same run (with cursor-position fence answered),
 * (c) Kitty alone of the same version logs OSC 9;4 directly (verified by hand, e.g. run 0b7017ee).
 * For Screen/Zellij (`herdrProgressCheck !== true`), delegates to the standard `muxOuterRowGrade`.
 */
export const HERDR_OSC9_PROGRESS_SOURCE_NOTE =
  "Herdr's source (src/pane/osc.rs:485-551, src/detect/mod.rs:305-326) uses OSC 9;4 only for coding agents it knows; this test does not pretend to be such an agent."

export function muxOsc9ProgressGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_OUTER_LOG_ROWS["extensions.osc9-progress"]!
  const seen = callback?.response ? (JSON.parse(callback.response) as Record<string, unknown>) : undefined
  if (seen?.herdrProgressCheck !== true) {
    return muxOuterRowGrade(row)(read, callback)
  }
  const state = { outerCommands: read, seen }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
  }
  const outer = `${read.outer.app} ${read.outer.version}`
  if (read.targetSent) {
    return open(
      "probe-todo",
      `${row.label} reached the outer terminal (${outer}); whether the outer terminal applied it was not read.`,
    )
  }
  const trace = outerTrace(read)
  if (trace === undefined) {
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
  }
  if (seen.wholeWindowUnchanged !== true) {
    return open("probe-todo", "Whole-window capture did not prove OSC 9;4;1;50 left the window unchanged.")
  }
  if (seen.fenceAnswered !== true) {
    return open(
      "probe-todo",
      "No cursor-position answer came back after OSC 9;4 and the printed/title controls, so Herdr may not have read them yet.",
    )
  }
  if (read.passedOn !== "title" && read.passedOn !== "title-by-setting") {
    return open(
      "probe-todo",
      "The outer terminal's log does not prove that this run's window title arrived beside the printed text, so a missing OSC 9;4 says nothing.",
    )
  }
  const frames = Array.isArray(seen.frames) ? (seen.frames as ObservationFrame[]) : undefined
  const note =
    `Unsupported: whole-window capture stayed unchanged after OSC 9;4;1;50 (after plain paint/restore and made-up OSC 99999 controls), ` +
    `and outer ${outer} command log shows this run's printed text and window title arrived with no OSC 9;4 passed on ` +
    `(${trace.lines} lines; trace sha256 ${trace.sha256}). ` +
    HERDR_OSC9_PROGRESS_SOURCE_NOTE
  const graded = parserStateResult(
    false,
    "whole window unchanged after OSC 9;4;1;50, and outer log shows same-run printed text and window title with no OSC 9;4",
    state,
    note,
  )
  return {
    ...graded,
    ...(frames && graded.observation ? { observation: { ...graded.observation, frames } } : {}),
    criterionBranch: row.branch,
  }
}

/** GNU Screen 5.0.3 SetMode private-mode dispatch source citation for mode 2026 (#34529 Piece 87 Part C). */
export const SCREEN_SYNC_OUTPUT_SOURCE = "screen-5.0.3/ansi.c:1076-1196 (SetMode private dispatch, SHA256 941c98ff)"

/**
 * Synchronized output (DEC mode 2026) in GNU Screen 5.0.3 read from outer Kitty's `--dump-commands` log
 * (#34529 Piece 87 Part C). Only Screen uses this arm; tmux, Zellij, Herdr, and direct apps keep their own paths.
 */
export const MUX_SCREEN_SYNC_OUTPUT_ROW: MuxOuterRow = {
  branch: "screen-sync-output-mux-outer-command",
  label: "DEC mode 2026 (synchronized output)",
  write: "\u001b[?2026h",
}

/**
 * Grades GNU Screen 5.0.3's `modes.synchronized-output` from outer Kitty's `--dump-commands` log.
 * Unsupported ONLY when:
 * - outer Kitty log was measured,
 * - direct Kitty control run (e.g. 143) confirmed `screen_set_mode 2026 1` in Kitty's log (`directKittyControlVerified`),
 * - `screen_set_mode 2026 1` / `screen_reset_mode 2026 1` did NOT arrive in Kitty's log during the Screen run
 *   (if it arrived -> Open, never Yes),
 * - the same-run OSC 2 title arrived through Screen (`passedOn === "title"`),
 * - the CPR end marker behind `CSI ? 2026 h` was answered (`seen.fence` present).
 */
export function muxScreenSyncOutputGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_SCREEN_SYNC_OUTPUT_ROW
  const seen: unknown = callback?.response ? JSON.parse(callback.response) : undefined
  const detailObj =
    read.status === "measured" && read.detail && typeof read.detail === "object"
      ? (read.detail as {
          directControl?: { controlRunId?: unknown; daemonLogSha256?: unknown }
          directControlError?: unknown
        })
      : undefined
  const state = {
    outerCommands: read,
    ...(seen !== undefined && { seen }),
    screenSource: SCREEN_SYNC_OUTPUT_SOURCE,
  }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
  }
  const outer = `${read.outer.app} ${read.outer.version}`
  if (read.targetSent) {
    return open(
      "probe-todo",
      `Open: Screen passed ${row.label} on to ${outer}; whether ${outer} applied it was not read here.`,
    )
  }
  const controlRunId = detailObj?.directControl?.controlRunId
  if (
    read.findings?.directKittyControlVerified !== true ||
    typeof controlRunId !== "string" ||
    controlRunId.length === 0
  ) {
    const detail =
      typeof detailObj?.directControlError === "string" && detailObj.directControlError.length > 0
        ? detailObj.directControlError
        : `Direct ${outer} control run did not confirm screen_set_mode 2026 1 in Kitty's log.`
    return open("probe-todo", `Open: ${detail}`)
  }
  const trace = outerTrace(read)
  if (trace === undefined) {
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
  }
  if (read.passedOn !== "title") {
    return open(
      "probe-todo",
      `Open: the outer terminal's log did not show this run's OSC 2 title arriving through Screen (${read.passedOn ?? "none"}).`,
    )
  }
  if (!(seen as { fence?: unknown } | undefined)?.fence) {
    return open(
      "probe-todo",
      `Open: no cursor-position answer came back after ${row.label}, so Screen may not have read the command yet.`,
    )
  }
  const note =
    `${SCREEN_KITTY_LOG_NOTE} (${SCREEN_SYNC_OUTPUT_SOURCE}; direct ${outer} control run ${controlRunId} logged screen_set_mode 2026 1; ` +
    `outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line in that invocation's window: ` +
    `${trace.lines} lines; trace sha256 ${trace.sha256}).`
  return {
    ...parserStateResult(
      false,
      `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line`,
      state,
      note,
    ),
    criterionBranch: row.branch,
  }
}

/**
 * GNU Screen 5.0.3 `modes.color-scheme-reporting` via outer Kitty's `--dump-commands` log (#34529 Piece 112).
 * Only Screen uses this arm; tmux, Zellij, Herdr, and direct apps keep their portal-switch paths.
 */
export const MUX_SCREEN_COLOR_SCHEME_ROW: MuxOuterRow = {
  branch: "screen-color-scheme-mux-outer-command",
  label: "DEC mode 2031 (color scheme reporting)",
  write: "\u001b[?2031h",
}

/**
 * Grades GNU Screen 5.0.3's `modes.color-scheme-reporting` from outer Kitty's `--dump-commands` log.
 * Unsupported ONLY when:
 * - Screen does not answer `CSI ? 996 n` (`seen.schemeSilent === true`) and answers the cursor question right after it (`seen.fence`),
 * - Screen sends no `CSI ? 997` report (`seen.noReport997 === true`),
 * - outer Kitty log shows this run's printed text and OSC 2 title (`passedOn === "title"`), and no mode 2031 line (`targetSent === false`),
 * - a direct Kitty control run confirmed `screen_set_mode 2031 1` in Kitty's log (`directKittyControlVerified === true`).
 * If mode 2031 arrives in Kitty's log -> Open (never Yes or No).
 */
export function muxScreenColorSchemeGrade(read: OuterCommandRead, callback?: ProbeCallbackResult): ProbeCallbackResult {
  const row = MUX_SCREEN_COLOR_SCHEME_ROW
  const seen: unknown = callback?.response ? JSON.parse(callback.response) : undefined
  const seenObj = seen && typeof seen === "object" ? (seen as Record<string, unknown>) : undefined
  const detailObj =
    read.status === "measured" && read.detail && typeof read.detail === "object"
      ? (read.detail as {
          directControl?: { controlRunId?: unknown; daemonLogSha256?: unknown }
          directControlError?: unknown
        })
      : undefined
  const state = {
    outerCommands: read,
    ...(seen !== undefined && { seen }),
  }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: row.branch,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
  }
  const outer = `${read.outer.app} ${read.outer.version}`
  if (read.targetSent) {
    return open(
      "probe-todo",
      `Open: Screen passed ${row.label} on to ${outer}; whether ${outer} applied it was not read here.`,
    )
  }
  const controlRunId = detailObj?.directControl?.controlRunId
  if (
    read.findings?.directKittyControlVerified !== true ||
    typeof controlRunId !== "string" ||
    controlRunId.length === 0
  ) {
    const detail =
      typeof detailObj?.directControlError === "string" && detailObj.directControlError.length > 0
        ? detailObj.directControlError
        : `Direct ${outer} control run did not confirm screen_set_mode 2031 1 in Kitty's log.`
    return open("probe-todo", `Open: ${detail}`)
  }
  const trace = outerTrace(read)
  if (trace === undefined) {
    return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The record carries no trace digest for this window.`)
  }
  if (read.passedOn !== "title") {
    return open(
      "probe-todo",
      `Open: the outer terminal's log did not show this run's OSC 2 title arriving through Screen (${read.passedOn ?? "none"}).`,
    )
  }
  if (seenObj?.noReport997 !== true) {
    return open("probe-todo", "Open: Screen sent a CSI ? 997 color-scheme report to the program.")
  }
  if (seenObj?.schemeSilent !== true) {
    return open("probe-todo", "Open: CSI ? 996 n was not cleanly silent before the end marker.")
  }
  const fence = seenObj?.fence as { row?: unknown; col?: unknown } | null | undefined
  if (!fence || typeof fence.row !== "number" || typeof fence.col !== "number") {
    return open(
      "probe-todo",
      `Open: no cursor-position answer came back after ${row.label}, so Screen may not have read the command yet.`,
    )
  }
  const note =
    `Screen neither answers the color scheme question (CSI ? 996 n) nor passes mode 2031 on ` +
    `(direct ${outer} control run ${controlRunId} logged screen_set_mode 2031 1; ` +
    `outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line in that invocation's window: ` +
    `${trace.lines} lines; trace sha256 ${trace.sha256}).`
  return {
    ...parserStateResult(
      false,
      `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${row.label} line`,
      state,
      note,
    ),
    criterionBranch: row.branch,
  }
}

/** A mux arm for one row: send the target, then the two shared controls, and let the collector read the outer record. */
export function withMuxOuterRows(
  rows: Readonly<Record<string, MuxOuterRow>>,
  /** Which runs take the arm; every other subject keeps the row's own callback. */
  takes: (ctx: TermProbeSource) => boolean,
): (definition: ProbeDefinition) => ProbeDefinition {
  return (definition) => {
    const row = rows[definition.id]
    const term = definition.term
    if (row === undefined || typeof term !== "function") return definition
    return {
      ...definition,
      term: async (ctx) => {
        if (!takes(ctx)) return term(ctx)
        writeMuxOuterRow(ctx, row.write)
        return {
          pass: false,
          criterionBranch: row.branch,
          tests: [
            {
              id: "outer-command-record",
              status: "probe-todo",
              reason: `Waiting for the outer terminal's command record for ${row.label}.`,
            },
          ],
        }
      },
      outerCommands: { branch: row.branch, grade: muxOuterRowGrade(row) },
    }
  }
}

/**
 * `editing.decrqcra` on a tmux or Screen subject: the same bytes as every other run, and the gate's finding as the row's
 * reason. No outer command read is registered for it, because the qualified run showed the record cannot carry it.
 * Screen answers DA1 itself, so its old "DA1 answered, no reply" silence proved nothing about Screen's DECRQCRA; the
 * outer trace decides, and it cannot separate dropped from forwarded (#33630, @cpo/term 72d33911). Every other subject
 * keeps the callback it had.
 */
export function withMuxOuterUnreadableRow(
  featureId: string,
  write: string,
): (definition: ProbeDefinition) => ProbeDefinition {
  return (definition) => {
    const term = definition.term
    if (definition.id !== featureId || typeof term !== "function") return definition
    return {
      ...definition,
      term: async (ctx) => {
        if (ctx.mux !== "tmux" && ctx.mux !== "screen") return term(ctx)
        ctx.write(write)
        ctx.write(MUX_OUTER_ROW_CONTROL_WRITE)
        return {
          pass: false,
          criterionBranch: MUX_OUTER_DECRQ_UNREADABLE_BRANCH,
          tests: [{ id: "outer-command-record", status: "probe-todo", reason: MUX_OUTER_DECRQ_UNREADABLE }],
        }
      },
    }
  }
}
