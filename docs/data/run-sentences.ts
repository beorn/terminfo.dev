/**
 * Sentences that are true for some runs of a test only. The test's own words in card-sentences.ts hold for every other
 * run, so a row here needs the run's own stored words, never just the test's name or the kind of subject.
 *
 * One test can be decided in several ways: by a picture, by a reply, or by what a library stores. A card may only claim
 * what its run compared (four readers, 2,281 cards against their runs, Dec 28, #45888). So most rows match `check`: the
 * condition the run stored with its result.
 */
export interface RunSentence {
  readonly test: string
  readonly kind?: "lib" | "mux" | "term" | "app"
  /** The condition the run was judged by, as stored: one line per comparison. */
  readonly check?: RegExp
  /** The run's other stored words: its reason, what it read, a library's state. */
  readonly when?: RegExp
  /** A command the run sent, as the steps show it. */
  readonly sent?: RegExp
  /** The reply the card shows. */
  readonly reply?: RegExp
  /** Which results the row is for. Without it: passed ones if it has `yes`, failed ones if not. */
  readonly on?: "ok" | "no" | "both"
  readonly expected?: string
  /** The reply Expected shows; null when no one reply is the right one, and then expectedNote says what was compared. */
  readonly expectedCode?: string | null
  readonly expectedNote?: string
  /** What Actual says on a passed card. */
  readonly yes?: string
  /** What Actual says on a failed card. */
  readonly no?: string | ((words: string) => string)
  /** The reply Actual shows, when the card had picked another one. */
  readonly receivedCode?: string
  /** false: the line under Actual belongs to another comparison and goes. */
  readonly value?: false
  /** false: a mode-question reply stored beside a picture test does not decide the card and goes. */
  readonly modeValue?: false
  /** The command the run judged, when the mark stood on another step; the last step that matches carries it. */
  readonly step?: RegExp
  /** With `step`: the first match after the first step that matches this. */
  readonly stepAfter?: RegExp
}

/** The evidence of a run that read shell marks by what a triple click selects. */
const SELECTED_TEXT = /triple-clicked the text after it/
const WEZTERM_ZONES = /Read WezTerm's own record of which text is prompt/

/** Runs that only asked the terminal for its current style. Nothing was drawn, so the card speaks of the answer. */
const STYLE_ANSWERS: Readonly<Record<string, string>> = {
  "sgr.bold": "bold is on",
  "sgr.faint": "faint is on",
  "sgr.italic": "italic is on",
  "sgr.blink": "blinking is on",
  "sgr.inverse": "reverse video is on",
  "sgr.hidden": "hidden text is on",
  "sgr.strikethrough": "strikethrough is on",
  "sgr.overline": "overline is on",
  "sgr.underline.single": "underline is on",
  "sgr.underline.double": "the double underline is on",
  "sgr.underline.curly": "the curly underline is on",
  "sgr.underline.dotted": "the dotted underline is on",
  "sgr.underline.dashed": "the dashed underline is on",
  "sgr.reset": "no style is on any more",
  "reset.sgr": "no style is on any more",
  "sgr.selective-reset.bold": "bold and faint are off and italic is still on",
  "sgr.selective-reset.inverse": "reverse video is off and bold is still on",
  "sgr.selective-reset.italic": "italic is off and bold is still on",
  "sgr.selective-reset.underline": "underline is off and bold is still on",
  "sgr.fg.256": "text color 67 is set",
  "sgr.bg.256": "background color 67 is set",
  "sgr.fg.bright": "bright red text is set",
  "sgr.bg.bright": "a bright red background is set",
  "sgr.fg.standard": "red text is set",
  "sgr.bg.standard": "a red background is set",
  "sgr.fg.default": "no text color is set any more",
  "sgr.bg.default": "no background color is set any more",
  "sgr.fg.truecolor": "exactly the 24-bit text color we sent is set",
  "sgr.bg.truecolor": "exactly the 24-bit background color we sent is set",
  "extensions.truecolor": "exactly the 24-bit text color we sent is set",
  "sgr.underline-color-indexed": "the chosen underline color is set",
  "sgr.underline-color-rgb": "the chosen underline color is set",
  "sgr.underline.color": "the chosen underline color is set",
  "sgr.underline-color-reset": "underline is on and has no color of its own any more",
}

const PROMPT = "is stored where the cursor is"
const SAVED_MARKS = /^Each target feed appends exactly one/
/** The library's list of marks is the same after each of the two as before it. */
const NO_MARK_ADDED = /"before":(\[[^\]]*\]),"first":\1,.*"secondBefore":(\[[^\]]*\]),"second":\2/
const UNDERLINE_COLORS = ["sgr.underline-color-indexed", "sgr.underline-color-rgb", "sgr.underline.color"]
/** OSC 10, 11, 12 … ask for a color; the reset 110, 111, 112 … can only be checked once that question is answered. */
const COLOR_RESETS: readonly (readonly [test: string, ask: string])[] = [
  ["extensions.osc104-reset-palette", "4;\\d+"],
  ["extensions.osc110-reset-fg", "10"],
  ["extensions.osc111-reset-bg", "11"],
  ["extensions.osc112-reset-cursor", "12"],
  ["extensions.osc113-reset-pointer-fg", "13"],
  ["extensions.osc114-reset-pointer-bg", "14"],
]

export const RUN_SENTENCES: readonly RunSentence[] = [
  {
    test: "modes.altscreen-1047",
    kind: "lib",
    when: /"blankA":false,"blankB":false/,
    expected: "The second screen is empty at first",
    no: "The second screen isn’t empty at first",
    step: /^ESC \[ \?1047 h/,
  },
  {
    test: "modes.alt-screen.enter",
    kind: "lib",
    when: /"blankA":false,"blankB":false/,
    no: "The second screen isn’t empty",
    step: /^ESC \[ \?1049 h/,
  },
  {
    test: "unicode.east-asian-ambiguous",
    kind: "lib",
    when: /"width":0[,}]/,
    no: "The ● takes no column: the X stands in its place",
  },
  {
    test: "modes.origin",
    kind: "lib",
    when: /"after":\[\["X"/,
    no: "The X is in row 1, but the area starts in row 3",
  },
  {
    test: "input.urxvt-mouse",
    kind: "lib",
    when: /"report":"\\u001b\[0;\d+;\d+M"/,
    no: "The click comes in urxvt’s format, but its first number is 0 instead of 32",
  },
  {
    test: "extensions.osc7501-silent",
    kind: "lib",
    when: /working report[^}]*text\W+X\W+cursor row 0 col 1\W+label\W+blocked report[^}]*text\W+X\W+cursor row 0 col 1\W[\s\S]*largest-legal report[^}]*text\W+X\W+cursor row 0 col 1\W/,
    no: "Only the longest report appears on the screen",
  },
  {
    test: "extensions.osc7577-silent",
    kind: "lib",
    when: /well-formed report[^}]*text\W+X\W+cursor row 0 col 1\W[\s\S]*no mac[^}]*text\W+X\W+cursor row 0 col 1\W[\s\S]*reserved[^}]*text\W+X\W+cursor row 0 col 1\W[\s\S]*2048-byte[^}]*text\W+X\W+cursor row 0 col 1\W[\s\S]*cut-short report[^}]*text\W+X\W+cursor row 0 col 1\W/,
    no: "Only the longest report appears on the screen",
  },
  {
    test: "device.decrpm",
    kind: "lib",
    when: /mode 7: DA1 answered[^;]*; no reply/,
    expected: "{who} answers with the state of mode 7 or mode 2026",
    expectedCode: null,
    expectedNote: "Any of 1 to 4 passes",
    no: "The library doesn’t answer",
    step: /^ESC \[ \?7 \$ p$/,
  },
  // Terminal.app draws a plain underline, but none once the color command comes: "The line doesn’t have the chosen
  // color" spoke of a line that isn’t in the picture (page review of Dec 26, #45888). Warp keeps the line.
  ...["sgr.underline-color-rgb", "sgr.underline.color"].map((test) => ({
    test,
    when: /Those cells looked the same as plain text with no attribute set\./,
    no: "The underline is gone",
  })),
  // VS Code and Cursor: the set color goes, but the line turns white, not the text's color. Both pictures look alike.
  {
    test: "sgr.underline-color-reset",
    when: /Those cells changed, but not to the expected result\./,
    expected: "The line has the text’s color again",
    no: "The line loses the set color, but doesn’t get the text’s color",
  },
  {
    test: "erase.selective",
    when: /are all empty, so the protected text was erased too|"after":\[\["","","","","",""\]\]/,
    no: "The protected text is erased too",
  },
  {
    test: "extensions.osc720-scroll-up",
    when: /"hostHistory":\{"available":false/,
    expected: "The library keeps a scroll history",
    no: "The library keeps no scroll history",
  },
  {
    test: "scrollback.viewport-hold-output",
    when: /"hostHistory":\{"available":false/,
    expected: "The library keeps a scroll history",
    no: "The library keeps no scroll history",
  },
  {
    // New output printed while the view is scrolled up is what proves the view stayed put (#34529).
    test: "scrollback.viewport-hold-output",
    kind: "term",
    on: "ok",
    sent: /^[0-9a-f]{4}-o\d+$/,
    step: /^[0-9a-f]{4}-o\d+$/,
  },
  {
    // Which output moved the view: the line printed while the view was held back, not the lines before it.
    test: "scrollback.viewport-hold-output",
    kind: "term",
    on: "no",
    when: /moved down one line with the new output/,
    no: "The view moves with new output instead of staying in place",
    step: /^[0-9a-f]{4}-o\d+$/,
    value: false,
  },
  {
    // Which output moved the view: the line printed while the view was held back, not the lines before it.
    test: "scrollback.viewport-hold-output",
    kind: "term",
    on: "no",
    sent: /^[0-9a-f]{4}-o\d+$/,
    no: "The view jumps back down as soon as a new line is printed",
    step: /^[0-9a-f]{4}-o\d+$/,
  },
  {
    test: "modes.alt-screen.enter",
    when: /failed: modes\.alt-screen\.enter \(primary-marker-restored/,
    expected: "The original screen is back",
    no: "The original screen isn’t back",
  },
  {
    test: "device.decrpm",
    when: /None of the 2 queries got a reply/,
    expected: "{who} answers with the state of mode 7 or mode 2026",
    expectedCode: null,
    expectedNote: "Any of 1 to 4 passes",
    step: /^ESC \[ \?7 \$ p$/,
  },
  {
    test: "extensions.kitty-keyboard.report-events",
    when: /"flags":3,"key":"ctrl\+i",.*"report":"\\u001b\[105;5u"/,
    expected: "The key press and its release both arrive",
    expectedCode: "ESC [ 105;5 u ESC [ 105;5:3 u",
    expectedNote: "The press, then the release; 105;1:3 u is fine for it too",
  },
  {
    test: "extensions.kitty-keyboard.report-text",
    when: /"flags":25,"key":"a",.*"report":"a"/,
    expected: "a arrives together with its text",
    expectedCode: "ESC [ 97;;97 u",
  },
  {
    test: "editing.decrqcra",
    kind: "mux",
    check: /raw-bytes control contains DECRQCRA/,
    on: "no",
    expected: "The multiplexer answers with a checksum",
    expectedCode: null,
    no: "The multiplexer neither answers this request nor passes it on",
    step: /\* y$/,
  },
  {
    test: "editing.decrqcra",
    when: /ESC P1!~([0-9A-F]{4}) ESC \\.*ESC P1!~\1 ESC \\/,
    expected: "The checksum changes by one when one letter changes",
    expectedCode: null,
    expectedNote: "ABCDE first, then ABCDF",
    no: "The checksum stays the same",
    step: /\* y$/,
  },
  {
    test: "extensions.osc5522-clipboard",
    when: /"target":\{"kind":"osc","code":"5522"\}/,
    expected: "The library handles OSC 5522",
    no: "The library doesn’t handle OSC 5522",
    step: /^ESC \]5522;type=write/,
  },
  {
    test: "extensions.osc133-b",
    kind: "lib",
    when: /"before":(\[[^\]]*\]),"first":\1,/,
    no: "The library doesn’t store the mark",
  },
  {
    test: "extensions.osc133-p",
    kind: "lib",
    when: /"before":(\[[^\]]*\]),"first":\1,/,
    no: "The library doesn’t store the mark",
  },
  {
    test: "extensions.osc133-p",
    when: /"target":\{"kind":"osc","code":"133"\}/,
    expected: "The library handles OSC 133;P",
    no: "The library doesn’t handle OSC 133;P",
  },
  // What the run was judged by, matched by its stored condition.
  ...Object.entries(STYLE_ANSWERS).map(([test, what]) => ({
    test,
    check: /DECRQSS reports/,
    on: "both" as const,
    expected: `{who} answers that ${what}`,
    yes: `{who} answers that ${what}`,
    no: `{who} doesn’t answer that ${what}`,
  })),
  ...UNDERLINE_COLORS.map((test) => ({
    test,
    kind: "mux" as const,
    check: /outer terminal's command record/,
    on: "no" as const,
    expected: "The multiplexer passes the underline color on",
  })),
  {
    test: "cursor.cup-boundaries",
    check: /clamps to measured/,
    expected: "The cursor is in the last row and column",
    yes: "The cursor is in the last row and column",
  },
  {
    test: "cursor.cup-scroll-region",
    check: /cell-aligned region/,
    expected: "The “<” is in row 5, column 1, where the region starts",
    yes: "The “<” is in row 5, column 1, where the region starts",
    value: false,
  },
  {
    // The cursor went back over the wrapped line with the mode off too, so only the line break told the modes apart.
    test: "cursor.reverse-wrap",
    check: /with mode 45 set, and stays/,
    when: /→ 2;2 → 1;(\d+) → 2;2 → 1;\1 →/,
    on: "ok",
    expected: "Reverse wrap on: Backspace goes back over a line break. Off: it stays",
    yes: "Reverse wrap on: Backspace goes back over a line break. Off: it stays",
  },
  {
    test: "cursor.reverse-wrap",
    check: /with mode 45 set, and stays/,
    expected: "Reverse wrap on: the cursor goes back to the end of the row above. Off: it stays",
    yes: "Reverse wrap on: the cursor goes back to the end of the row above. Off: it stays",
  },
  {
    test: "cursor.position-report",
    check: /two distinct rows/,
    expected: "{who} answers with the right position both times",
    expectedNote: "After ABCDE in row 3. After ABC in row 1 it must be 1;4",
    yes: "{who} answers with the right position both times",
  },
  {
    test: "cursor.hide",
    check: /DECRQM mode 25/,
    expected: "{who} answers that the cursor is shown, then that it’s hidden",
    yes: "{who} answers that the cursor is shown, then that it’s hidden",
    value: false,
  },
  {
    test: "cursor.hide",
    check: /^Cursor parser visibility changes/,
    on: "both",
    expected: "The library’s cursor setting goes to hidden and back to shown",
    yes: "The library’s cursor setting goes to hidden and back to shown",
    no: "The library’s cursor setting stays at shown",
    value: false,
  },
  {
    test: "cursor.hide",
    check: /pixel digest/,
    expected: "The cursor disappears, and comes back when it’s shown again",
    yes: "The cursor disappears, and comes back when it’s shown again",
  },
  {
    test: "cursor.shape",
    check: /DECRQSS reports cursor style 6/,
    on: "both",
    expected: "{who} answers that cursor style 6 is set, a steady bar",
    yes: "{who} answers that cursor style 6 is set, a steady bar",
    no: "{who} answers with another cursor style",
  },
  {
    test: "cursor.shape",
    check: /Steady bar cursor pixels differ/,
    expected: "The bar cursor looks different from the block and from the underline",
    yes: "The bar cursor looks different from the block and from the underline",
  },
  {
    test: "device.decrpm",
    check: /mode 7 with recognized state/,
    on: "both",
    expected: "{who} answers with the state of mode 7",
    expectedNote: "Any of 1 to 4 passes",
    yes: "{who} answers with the state of mode 7",
  },
  {
    test: "device.status-report",
    check: /status 0 \(ready\) or 3/,
    on: "both",
    expected: "{who} answers with its status",
    expectedNote: "0 means ready, 3 means a fault. Both pass",
    yes: "{who} answers with its status",
  },
  {
    test: "device.secondary-da",
    check: /three numeric fields/,
    on: "both",
    expected: "{who} answers with three numbers: type, version and one more",
    yes: "{who} answers with three numbers: type, version and one more",
  },
  {
    test: "device.xtversion",
    check: /printable name\/version/,
    on: "both",
    expected: "{who} answers with its name; a version is optional",
    yes: "{who} answers with its name",
  },
  {
    test: "device.xtreportcolors",
    check: /palette-stack entry and stored count/,
    on: "both",
    expected: "{who} answers with its position in the color stack and the number of saved palettes",
    yes: "{who} answers with its position in the color stack and the number of saved palettes",
  },
  {
    test: "device.xtgetxres",
    when: /Requested name refused/,
    no: "{who} refuses the question",
  },
  // A multiplexer's title is read from its own list of panes, so these cards say nothing about the window around it.
  {
    test: "extensions.osc2-title",
    kind: "mux",
    check: /OSC 2 sets both exact requested titles/,
    expected: "The pane takes each title we send",
    yes: "The pane takes each title we send",
  },
  ...["device.xtwinops-22", "device.xtwinops-23"].map((test) => ({
    test,
    kind: "mux" as const,
    check: /restores both controlled pushed titles/,
    on: "ok" as const,
    expected: "Both saved pane titles come back, one in each round",
    yes: "Both saved pane titles come back, one in each round",
  })),
  ...["device.xtwinops-22", "device.xtwinops-23"].map((test) => ({
    test,
    check: /restores both controlled pushed titles/,
    on: "both" as const,
    expected: "Both saved titles come back, one in each round",
    yes: "Both saved titles come back, one in each round",
    no: "The saved titles don’t both come back",
  })),
  {
    test: "editing.decsace",
    check: /confines DECCARA/,
    kind: "term",
    expected: "Rectangle mode and line-by-line mode change different letters",
    yes: "Rectangle mode and line-by-line mode change different letters",
  },
  {
    test: "editing.decrqcra",
    check: /checksum changes by 1/,
    expected: "The checksum changes by one when one letter changes",
    expectedCode: null,
    expectedNote: "ABCDE first, then ABCDF",
    yes: "The checksum changes by one when one letter changes",
  },
  ...["extensions.clipboard-paste", "modes.bracketed-paste"].map((test) => ({
    test,
    check: /CSI 200~nonce201~|raw native paste controls/,
    expected: "The paste arrives between its markers while bracketed paste is on, and without them while it’s off",
    yes: "The paste arrives between its markers while bracketed paste is on, and without them while it’s off",
  })),
  {
    test: "extensions.kitty-graphics",
    kind: "mux",
    check: /outer terminal's command record/,
    on: "no",
    expected: "The multiplexer passes the graphics question on",
  },
  {
    test: "extensions.kitty-graphics",
    check: /graphics query|Graphics reply i=31/,
    on: "both",
    expected: "{who} answers OK to the graphics question",
    yes: "{who} answers OK to the graphics question",
  },
  ...["1", "2147483648", "4294967294"].map((id) => ({
    test: "extensions.kitty-graphics.display",
    check: new RegExp(`^Graphics reply i=${id};OK`),
    expected: "{who} answers OK to the command that shows the image",
    expectedCode: `ESC _Gi=${id};OK ESC \\`,
    yes: "{who} answers OK to the command that shows the image",
    receivedCode: `ESC _Gi=${id};OK ESC \\`,
  })),
  {
    test: "extensions.kitty-graphics.display",
    check: /No matching image allocation reply/,
    on: "no",
    expected: "{who} answers OK to the image we send first",
    expectedCode: null,
    expectedNote: "The answer must carry the image’s number",
    no: "{who} doesn’t answer, so we couldn’t ask it to show the image",
  },
  {
    test: "extensions.kitty-graphics.display",
    check: /attaches to that cell/,
    expected: "The library stores the image at that position",
    yes: "The library stores the image at that position",
  },
  {
    test: "extensions.kitty-graphics.transmit",
    check: /A fresh image ID and I=/,
    expected: "{who} answers OK and gives the image an ID",
    yes: "{who} answers OK and gives the image an ID",
  },
  {
    test: "extensions.kitty-graphics.transmit",
    check: /image transfer is acknowledged|No matching image allocation reply/,
    on: "no",
    expected: "{who} answers OK and gives the image an ID",
    expectedCode: null,
    expectedNote: "The answer must also repeat the number we sent",
  },
  {
    test: "erase.screen.scrollback",
    check: /wheel-up after ED3/,
    expected: "After erasing, scrolling up no longer shows the old lines",
    yes: "After erasing, scrolling up no longer shows the old lines",
  },
  {
    test: "erase.screen.scrollback",
    check: /^ED3 erases the lines above the screen while leaving the screen unchanged$/,
    on: "both",
    expected: "After erasing, scrolling up no longer shows the old lines",
    yes: "After erasing, scrolling up no longer shows the old lines",
    no: "The older lines are still there after erasing",
    step: /^ESC \[ 3 J$/,
    value: false,
  },
  {
    test: "scrollback.alt-screen",
    when: /Scrolled up with the mouse wheel to read the first screen's history/,
    on: "both",
    expected: "The second screen’s lines stay out of the history",
    yes: "The second screen’s lines stay out of the history",
    no: "The lines printed after the switch command end up in the history",
    step: /^ESC \[ \?1049 h$/,
    value: false,
  },
  {
    test: "extensions.kitty-graphics.animation",
    when: /This version's own code refuses the animation commands/,
    on: "no",
    expected: "The animation plays",
    no: "The image shows, but it doesn’t move",
    step: /^ESC _Ga=a,.*\bs=3/,
    value: false,
  },
  ...(
    [
      [/\?(?:8|9) u/, "{who} answers that flag 8 is on, but flag 16 is off"],
      [/\?(?:16|17) u/, "{who} answers that flag 16 is on, but flag 8 is off"],
      [undefined, "{who} answers that flags 8 and 16 are off"],
    ] as const
  ).map(([reply, no]) => ({
    test: "extensions.kitty-keyboard.report-text",
    check: /include mask 24/,
    ...(reply && { reply }),
    on: reply ? ("no" as const) : ("both" as const),
    expected: "{who} answers that flags 8 and 16 are on: every key reported, with its text",
    yes: "{who} answers that flags 8 and 16 are on: every key reported, with its text",
    no,
  })),
  // The flag is on, but the key it should change arrives in an old form.
  ...(
    [
      ["disambiguate", /"report":"\\u001b\[27;5;105~"/, "Ctrl+I arrives in xterm’s older form"],
      ["disambiguate", /"report":"\\t"/, "Ctrl+I arrives as a tab"],
      ["disambiguate", /"key":"Escape",.*"report":"\\u001b"/, "Escape arrives as a single byte"],
      // Windows Terminal opens a tab on Ctrl+Shift+D, so its test presses G (#34529).
      [
        "report-alternate",
        /(?=[^]*"key":"ctrl\+shift\+g")[^]*"report":"/,
        "Ctrl+Shift+G arrives without its shifted form",
      ],
      ["report-alternate", /"report":"/, "Ctrl+Shift+D arrives without its shifted form"],
    ] as const
  ).map(([flag, when, no]) => ({
    test: `extensions.kitty-keyboard.${flag}`,
    check: /^OS .* arrives as CSI /,
    when,
    on: "no" as const,
    expected:
      flag === "disambiguate"
        ? no.startsWith("Escape")
          ? "Escape arrives as its own code, not as a single byte"
          : "Ctrl+I arrives as its own code, not as a tab"
        : "The key arrives together with its shifted form",
    no,
  })),
  {
    test: "extensions.notifications",
    check: /OSC 9 appends each exact/,
    expected: "The library stores both messages in order",
    yes: "The library stores both messages in order",
  },
  {
    test: "extensions.notifications",
    check: /OSC 9 adds exactly one parsed toast/,
    expected: "The library stores the message",
    yes: "The library stores the message",
    value: false,
  },
  // Herdr clears the prompt when its pane gets narrower and keeps what comes after the mark (#34529).
  ...(["extensions.osc133-c", "extensions.osc633-c"] as const).map((test) => ({
    test,
    kind: "mux" as const,
    sent: /133;A;redraw=1/,
    on: "both" as const,
    expected: "When the pane gets narrower, the text after the mark stays",
    yes: "When the pane gets narrower, the text after the mark stays",
    no: "When the pane gets narrower, the text after the mark is cleared, as without a mark",
    value: false as const,
  })),
  // A multiplexer that records what each pane's shell is doing. Only the state was read, never a column. An older test
  // has the same stored condition but ran one command only; this one compares with OSC 7999.
  ...(
    [
      ["extensions.osc133-c", "Both commands are recorded as running"],
      ["extensions.osc633-c", "Both commands are recorded as running"],
      ["extensions.osc133-d", "Both commands are recorded as finished, with exit codes 17 and 23"],
      ["extensions.osc633-d", "Both commands are recorded as finished, with exit codes 17 and 23"],
      ["extensions.osc633-e", "Both command lines are recorded exactly as we sent them"],
      ["extensions.semantic-prompts", "Both rounds are recorded: at the prompt, typing, running, finished"],
      ["extensions.osc-633-vscode", "Both rounds are recorded: at the prompt, typing, running, finished"],
    ] as const
  ).map(([test, words]) => ({
    test,
    kind: "mux" as const,
    check: /App stores this row's semantic state/,
    sent: /^ESC \]7999;/,
    expected: words,
    yes: words,
  })),
  {
    test: "extensions.osc-633-vscode",
    kind: "term",
    when: SELECTED_TEXT,
    on: "no",
    expected: "The start of the prompt, the start of the output and the end are marked",
    no: "None of the three is marked",
  },
  {
    test: "extensions.osc-633-vscode",
    kind: "term",
    check: /App stores this row's semantic state/,
    expected: "The editor records exactly the command line we sent",
    yes: "The editor records exactly the command line we sent",
  },
  {
    test: "extensions.osc-633-vscode",
    kind: "term",
    check: /App semantic control changes/,
    on: "no",
    expected: "A new command is recorded with its exit code 17",
    no: "No new command is recorded",
  },
  {
    test: "extensions.osc-633-vscode",
    kind: "mux",
    check: /App semantic control changes/,
    on: "no",
    expected: "The start of the prompt, the start of the output and the end are marked",
    no: "None of the three is marked",
  },
  // macOS (#34529): it has no icon name of its own, only the title, the tab and the name of the minimized window.
  {
    test: "extensions.osc0-icon-title",
    when: /Read the (?:terminal's|window) title after each command: OSC 2 set it twice/,
    on: "both",
    expected: "The title becomes the test text",
    expectedCode: null,
    expectedNote: "Read after the command",
    yes: "The title becomes the test text",
    no: "The title doesn’t become the test text",
    value: false,
  },
  ...(
    [
      [/Its text replaced the title/, "The command changes the title instead"],
      [/Its text appeared in none/, "The text shows in none of the places we read"],
      [/Its text appeared beside/, "The text shows beside the title, which stays"],
      [/Its text appeared in the tab;/, "The text shows in the tab, and the title stays"],
      [/Its text appeared in the name/, "The text shows with the minimized window, and the title stays"],
      [
        /Its text appeared in the tab and/,
        "The text shows in the tab and with the minimized window, and the title stays",
      ],
    ] as const
  ).map(([when, words]) => ({
    test: "extensions.osc1-icon",
    when,
    on: "both" as const,
    expected: "The text shows in the tab or with the minimized window, and the title stays",
    expectedCode: null,
    expectedNote: "Read after the command",
    yes: words,
    no: words,
    value: false as const,
  })),
  {
    test: "extensions.osc440-audio",
    when: /Asked macOS whether anything was playing/,
    on: "both",
    expected: "The app plays the sound",
    yes: "The app plays the sound",
    no: "The app stays silent",
    value: false,
  },
  {
    test: "extensions.osc7-cwd",
    when: /Sent two folders, one after the other/,
    on: "both",
    expected: "The folder we sent is recorded",
    yes: "The folder we sent is recorded",
    no: "The folder we sent isn’t recorded",
  },
  {
    test: "extensions.osc7-cwd",
    when: /Opened a new tab before sending anything/,
    on: "both",
    expected: "A new tab starts in the folder we sent",
    yes: "A new tab starts in the folder we sent",
    no: "New tabs stay in the start folder",
    value: false,
  },
  ...(["Clicked", "Double-clicked"] as const).map((verb) => {
    const click = `${verb.toLowerCase()} with Cmd held`
    return {
      test: "extensions.osc8",
      on: "both" as const,
      when: new RegExp(`(?:^|[^-])${verb} \\d+ places with Cmd held`),
      expected: `The link opens when it’s ${click}`,
      yes: `The link opens when it’s ${click}`,
      no: `The link doesn’t open when it’s ${click}`,
      value: false as const,
    }
  }),
  {
    test: "extensions.osc1-icon",
    check: /^OSC 1 leaves the window title alone$/,
    on: "no",
    expected: "The window title stays as it is",
    expectedCode: null,
    expectedNote: "Read after the command",
    no: "The command changes the window title instead",
  },
  {
    test: "extensions.osc0-icon-title",
    kind: "lib",
    check: /^OSC 0 sets the icon name and the window title$/,
    when: /"title":"osc0-icon-title".*unhandled/,
    on: "no",
    expected: "The library stores the text as the icon name and as the title",
    expectedCode: null,
    expectedNote: "Both names, read after the command",
    no: "The library sets the title but doesn’t know the icon name’s command, OSC 1",
  },
  {
    test: "extensions.osc0-icon-title",
    check: /icon name reads B|both independently controlled icon and title/,
    expected: "The window title becomes the test text, and the icon name changes too",
    yes: "The window title becomes the test text, and the icon name changes too",
  },
  {
    test: "device.xtgetxres",
    check: /status-1 saveLines/,
    on: "no",
    expectedCode: "ESC P1+R736176654c696e6573=31303234 ESC \\",
    expectedNote: "For saveLines, for example, 1024 lines of scroll history",
  },
  {
    test: "extensions.font-ligatures",
    check: /^Underscore neighbours match/,
    on: "both",
    expected: "Some operator pairs look different when they stand together",
    yes: "Some operator pairs look different when they stand together",
    value: false,
    no: "No operator pair looks different when it stands together",
  },
  {
    test: "extensions.kitty-graphics.transmit",
    check: /acknowledged rather than refused/,
    on: "no",
    expected: "The library answers the question about images with OK",
    no: "The library answers the question about images with an error",
  },
  {
    test: "extensions.osc0-icon-title",
    check: /^Icon name is absent/,
    on: "no",
    expected: "The icon name becomes the test text",
    no: "The icon name doesn’t become the test text",
  },
  {
    test: "extensions.osc0-icon-title",
    when: /"titleAfter":"([^"]+)","iconAfter":null,"payloadB":"\1"/,
    on: "no",
    expected: "The window title becomes the test text, and the icon name changes too",
    no: "The window title changes, but the icon name is cleared",
  },
  ...COLOR_RESETS.flatMap(([test, ask]) => [
    {
      test,
      kind: "lib" as const,
      check: /^Complete OSC \d+ color reply/,
      on: "no" as const,
      expected: "The library answers the question for the color",
      no: "The library doesn’t answer, so we couldn’t check the reset",
      step: new RegExp(`^ESC \\]${ask};\\?`),
      stepAfter: /./,
    },
    {
      test,
      check: /restores the initial silent default/,
      expected: "The color we set is gone",
      yes: "The color we set is gone; the library is silent again, as before we set it",
      value: false as const,
    },
    {
      test,
      kind: "lib" as const,
      check: /restores the measured \w+ default/,
      expected: "The color we set is gone from the library’s settings",
      yes: "The color we set is gone from the library’s settings",
    },
  ]),
  { test: "extensions.osc104-reset-palette", check: /^The picture after OSC 104/, on: "no", step: /^ESC \]104;/ },
  { test: "extensions.osc110-reset-fg", check: /^The picture after OSC 110/, on: "no", step: /^ESC \]110/ },
  {
    test: "extensions.osc111-reset-bg",
    check: /restores the prior OSC 11 color/,
    on: "no",
    step: /^ESC \]11;\?/,
    stepAfter: /^ESC \]111/,
  },
  ...["extensions.osc30001-color-stack-push", "extensions.osc30101-color-stack-pop"].map((test) => ({
    test,
    check: /^Complete OSC 10 foreground color reply/,
    on: "no" as const,
    expected: "The library answers the question for the color",
    no: "The library doesn’t answer, so we couldn’t check the color stack",
    step: /^ESC \]10;\?/,
    stepAfter: /./,
  })),
  {
    test: "extensions.osc30101-color-stack-pop",
    check: /restores the pushed foreground: after set/,
    on: "no",
    step: /^ESC \]30101/,
    stepAfter: /^ESC \]30001/,
  },
  ...(
    [
      ["extensions.osc133-a", "prompt"],
      ["extensions.osc133-b", "input"],
      ["extensions.osc133-c", "output"],
      ["extensions.osc133-p", "prompt"],
    ] as const
  ).map(([test, what]) => ({
    test,
    check: /changes the stored cell type/,
    expected: `The next letter is stored as ${what} text`,
    yes: `The next letter is stored as ${what} text`,
  })),
  // Read by a triple click, which selects only text of the same kind (#34529). It shows no exit code.
  ...["133-a", "133-b", "133-c", "133-p", "633-a", "633-b", "633-c"].map((mark) => ({
    test: `extensions.osc${mark}`,
    kind: "term" as const,
    when: SELECTED_TEXT,
    on: "both" as const,
    value: false as const,
  })),
  ...["133-d", "633-d"].map((mark) => ({
    test: `extensions.osc${mark}`,
    kind: "term" as const,
    when: SELECTED_TEXT,
    on: "both" as const,
    expected: "The text after the mark no longer counts as input",
    yes: "The text after the mark no longer counts as input",
    no: "The text after the mark still counts as input",
    value: false as const,
    step: new RegExp(`^ESC \\]${mark.slice(0, 3)};D BEL$`),
    stepAfter: /./,
  })),
  ...["133-a", "133-b", "133-c", "133-p"].map((mark) => ({
    test: `extensions.osc${mark}`,
    kind: "term" as const,
    when: WEZTERM_ZONES,
    on: "both" as const,
    value: false as const,
  })),
  // WezTerm's own record (#34529): D is sent while text still counts as input, and carries exit code 0.
  {
    test: "extensions.osc133-d",
    kind: "term",
    when: WEZTERM_ZONES,
    on: "both",
    expected: "The text after the mark no longer counts as input",
    yes: "The text after the mark no longer counts as input",
    no: "The text after the mark still counts as input",
    value: false,
  },
  {
    test: "extensions.semantic-prompts",
    kind: "term",
    when: /It changed at the marks A, B and C, but not at D\./,
    on: "no",
    expected: "The prompt, the command, the output and the end are each marked",
    no: "The prompt, the command and the output are marked, but the end of a command isn’t",
    value: false,
    step: /^ESC \]133;D;0 ESC \\$/,
  },
  {
    test: "extensions.semantic-prompts",
    kind: "term",
    when: /It lists ESC \]133;C BEL and ESC \]133;D;0 BEL as unhandled/,
    on: "no",
    expected: "The prompt, the command, the output and the end are each marked",
    no: "The prompt is marked, but not a command’s output or its end",
    value: false,
  },
  {
    test: "extensions.semantic-prompts",
    kind: "term",
    when: SELECTED_TEXT,
    on: "both",
    expected: "The prompt, the command, the output and the end are each marked",
    yes: "The prompt, the command, the output and the end are each marked",
    value: false,
  },
  ...["133-a", "133-b", "133-c", "133-p", "133-d", "633-a", "633-b", "633-c", "633-d"].flatMap((mark) => {
    const [what, words] = mark.endsWith("d")
      ? ["ends", "Both ends are stored with their exit codes, 0 and then 17"]
      : ["marks", `Each of the two marks ${PROMPT}`]
    const row = { test: `extensions.osc${mark}`, check: SAVED_MARKS, expected: words, value: false as const }
    return [
      { ...row, when: NO_MARK_ADDED, on: "no" as const, no: `Neither of the two ${what} is stored` },
      { ...row, on: "both" as const, yes: words, no: `The two ${what} aren’t both stored as we sent them` },
    ]
  }),
  ...["133-c", "633-c"].map((mark) => ({
    test: `extensions.osc${mark}`,
    kind: "term" as const,
    when: /"expected":"start"/,
    on: "ok" as const,
    expected: "The editor reports that a command started",
    yes: "The editor reports that a command started",
    value: false as const,
  })),
  ...["133-d", "633-d"].flatMap((mark) => [
    {
      test: `extensions.osc${mark}`,
      when: /"expected":"end:0\|end:17"/,
      on: "ok" as const,
      expected: "The editor reports both ends, with exit code 0 and then 17",
      yes: "The editor reports both ends, with exit code 0 and then 17",
      value: false as const,
      step: /;D;17/,
    },
    {
      test: `extensions.osc${mark}`,
      check: /^App stores this row's semantic state/,
      on: "ok" as const,
      expected: "The command ends with exit code 17, as we sent it",
      yes: "The command ends with exit code 17, as we sent it",
      value: false as const,
      step: /;D;17/,
    },
    {
      test: `extensions.osc${mark}`,
      check: /^App semantic control changes/,
      on: "no" as const,
      expected: "The command ends with exit code 17, as we sent it",
      no: "The end of the command isn’t recorded",
    },
  ]),
  {
    test: "extensions.osc133-p",
    kind: "term",
    when: /"expected":"medium-at-known-positions"/,
    on: "no",
    expected: "The editor finds the command line as surely as after an ordinary prompt",
    no: "The editor is less sure where the command line is than after an ordinary prompt",
  },
  {
    test: "extensions.osc133-p",
    kind: "term",
    check: /^App semantic control changes/,
    on: "no",
    expected: "Each of the two prompt starts adds a mark",
    no: "Neither of the two adds a mark",
  },
  {
    test: "extensions.osc1337-capabilities",
    kind: "lib",
    check: /^Complete OSC 1337 Capabilities reply$/,
    expected: "The library answers, even with an empty list",
    yes: "The library answers, but its list is empty",
  },
  {
    test: "extensions.osc21-kitty-color",
    check: /RGB or an explicitly undefined value/,
    reply: /foreground= ?ESC/,
    expected: "{who} answers with the text color, or that it has none",
    yes: "{who} answers that it has no text color set",
  },
  {
    test: "extensions.osc21-kitty-color",
    check: /RGB or an explicitly undefined value/,
    expected: "{who} answers with the text color, or that it has none",
    yes: "{who} answers with the text color",
  },
  {
    test: "extensions.osc21-kitty-color",
    check: /reports the foreground color we set/,
    expected: "The library answers with the text color we just set",
    yes: "The library answers with the text color we just set",
  },
  {
    test: "extensions.osc22-pointer",
    check: /^OSC 22 pointer query reports/,
    expected: "{who} answers with the pointer shape we set",
    yes: "{who} answers with the pointer shape we set",
  },
  {
    test: "extensions.osc22-pointer",
    kind: "lib",
    check: /^OSC 22 gives the app a pointer shape$/,
    on: "no",
    expected: "The library passes the pointer shape on to the app",
    expectedCode: null,
    expectedNote: "An event that names the shape we sent",
    no: "The library reads the command but passes nothing on to the app",
  },
  {
    test: "extensions.osc22-pointer",
    kind: "mux",
    check: /outer terminal's command record/,
    on: "no",
    expected: "The multiplexer passes the command on",
  },
  {
    test: "extensions.osc3008-context",
    check: /as unhandled$/,
    on: "no",
    expected: "WezTerm handles OSC 3008",
    expectedCode: null,
    expectedNote: "Its log doesn’t call the command unhandled",
    no: "WezTerm doesn’t handle OSC 3008",
  },
  {
    test: "extensions.osc9-progress",
    check: /stores the last report's state/,
    expected: "The progress is stored, and no progress once it’s cleared",
    yes: "The progress is stored, and no progress once it’s cleared",
    step: /^ESC \]9;4;1;/,
  },
  {
    test: "extensions.osc9-progress",
    kind: "term",
    check: /draws progress in cmux's sidebar/,
    on: "no",
    expected: "A progress bar shows in cmux’s side bar",
    no: "No progress bar shows",
    step: /^ESC \]9;4;1;/,
  },
  {
    test: "extensions.osc9-progress",
    check: /captured-window changes/,
    expected: "The window looks different at 37 % and 73 %, and as before once it’s cleared",
    yes: "The window looks different at 37 % and 73 %, and as before once it’s cleared",
    step: /^ESC \]9;4;1;73 BEL$/,
  },
  {
    test: "extensions.osc4-palette",
    check: /^Complete OSC 4/,
    on: "ok",
    step: /^ESC \]4;0;\?/,
    stepAfter: /^ESC \]4;0;rgb/,
  },
  {
    test: "extensions.osc5-special-color",
    check: /repaints a bold sample/,
    on: "no",
    expected: "The bold text gets the special color, the plain text doesn’t",
  },
  {
    test: "extensions.osc555-flash",
    check: /more than half the window/,
    on: "no",
    expected: "More than half the window flashes, then it looks as before",
  },
  {
    test: "extensions.osc555-flash",
    check: /^OSC 555 flashes the window and returns by itself in all three rounds/,
    on: "both",
    expected: "The screen flashes and returns by itself",
    yes: "The screen flashes and returns by itself",
    no: "The window stays unchanged after OSC 555",
    step: /^ESC \]555\b/,
    value: false,
  },
  {
    test: "extensions.osc633-e",
    check: /^App stores this row's/,
    expected: "The editor records exactly the command line we sent",
    yes: "The editor records exactly the command line we sent",
    value: false,
  },
  {
    test: "extensions.osc633-e",
    check: /^App semantic control/,
    on: "no",
    expected: "The command line is recorded exactly as we sent it",
    no: "The command line we sent isn’t recorded",
  },
  // Other runs send one folder this way and the comparison by OSC 7: the general sentence is right for them.
  ...[{ check: /^Two distinct OSC633/ }, { sent: /633;P;Cwd=\/terminfo-(?:633-cwd-B|control-)/ }].map((sentTwo) => ({
    test: "extensions.osc633-p",
    ...sentTwo,
    on: "both" as const,
    expected: "Both folders we sent are recorded, one after the other",
    yes: "Both folders we sent are recorded, one after the other",
    no: "Neither of the two folders we sent is recorded",
    value: false as const,
  })),
  {
    test: "extensions.osc7501-query",
    check: /./,
    on: "both",
    expected: "{who} answers the question for program status",
    expectedNote: "A list of states is optional",
    yes: "{who} answers the question for program status",
  },
  {
    test: "extensions.osc776-cell-size",
    kind: "mux",
    check: /outer terminal's command record/,
    on: "no",
    expected: "The multiplexer passes the command on",
    no: "The multiplexer doesn’t pass the command on",
  },
  {
    test: "extensions.reflow",
    check: /^\+main-grow[^\n]*\n\+main-shrink[\s\S]*^-history-grow/m,
    on: "no",
    expected: "The lines rewrap to the new width, also in the scroll history",
    no: "The visible lines rewrap, the ones in the scroll history don’t",
  },
  {
    test: "input.csi-u",
    check: /flags reply answers before/,
    on: "no",
    expectedCode: "ESC [ ?1 u",
  },
  {
    test: "input.kitty-click-events",
    kind: "lib",
    check: /OSC 133: the library's own report/,
    on: "no",
    step: /^ESC \]133;/,
  },
  ...(["lib", "mux"] as const).map((kind) => ({
    test: "modes.alt-scroll-1007",
    kind,
    check: /./,
    on: "no" as const,
    step: /^ESC \[ \?1007 h/,
  })),
  // Apps read by pictures: the comparison that decides is made after leaving, with the first screen's text back.
  {
    test: "modes.alt-screen.enter",
    kind: "term",
    check: /primary-marker-restored/,
    expected: "The first screen is back, without the second screen’s text",
    yes: "The first screen is back, without the second screen’s text",
    value: false,
  },
  {
    test: "modes.altscreen-47",
    kind: "term",
    check: /primary-marker-restored/,
    expected: "The original screen is back",
    yes: "The original screen is back",
    value: false,
  },
  {
    test: "modes.altscreen-1047",
    check: /swaps and clears|primary-marker-restored/,
    expected: "The test text is gone when we come back to the second screen",
    yes: "The test text is gone when we come back to the second screen",
    value: false,
  },
  {
    test: "modes.altscreen-1047",
    kind: "lib",
    when: /"(?:reentered|alternateAfterExit)":"[^"]*ALT-MARK/,
    on: "no",
    expected: "The test text is gone when we come back to the second screen",
    no: "The old text is still on the second screen when we come back",
    step: /^ESC \[ \?1047 h/,
  },
  {
    test: "modes.application-keypad",
    kind: "mux",
    check: /^KP_Add followed by a yields \+a, SS3 k then a, \+a in numeric/,
    on: "no",
    expected: "The + key of the number pad sends its keypad code only while the mode is on",
    expectedCode: "ESC O k",
    no: "The + key always sends its keypad code. A program can’t switch that off",
    receivedCode: "ESC O k",
  },
  {
    test: "modes.application-keypad",
    check: /KP_5 report/,
    on: "no",
    expected: "The 5 key of the number pad sends its keypad code",
    expectedCode: "ESC O u",
    no: "The 5 key of the number pad sends a plain 5",
  },
  {
    test: "modes.color-scheme-reporting",
    when: /Switched the system between light and dark/,
    on: "both",
    expected: "{who} reports each switch between light and dark",
    yes: "{who} reports each switch between light and dark",
    no: "{who} sends no report when the system switches",
  },
  {
    test: "modes.color-scheme-reporting",
    check: /or an answer to CSI \? 996 n/,
    on: "no",
    expected: "{who} knows mode 2031 or answers whether it’s light or dark",
    expectedCode: null,
    expectedNote: "Unsupported only when both are missing",
    no: "{who} doesn’t know mode 2031 and doesn’t answer whether it’s light or dark",
  },
  {
    test: "modes.deccolm",
    check: /^.?CSI 18 t reports 80 columns/,
    on: "both",
    expected: "{who} answers with 80 columns, then 132, then 80",
    yes: "{who} answers with 80 columns, then 132, then 80",
    no: (words) => {
      const stayed = /stayed at (\d+) columns/.exec(words)?.[1]
      return stayed ? `{who} answers with ${stayed} columns every time` : "{who} never answers with 132 columns"
    },
  },
  {
    test: "modes.decsscls",
    check: /settled row/,
    on: "both",
    expected: "The scroll slows to the chosen speed",
    yes: "The scroll slows to the chosen speed",
    no: "The scroll doesn’t slow to the chosen speed",
    step: /^ESC \[ [0-8]? ?SP p/,
    stepAfter: /^ESC \[ 9 SP p/,
    value: false,
  },
  {
    test: "modes.insert-replace",
    check: /DECRQM mode 4 reports set/,
    expected: "{who} answers that insert mode is on, then that it’s off",
    yes: "{who} answers that insert mode is on, then that it’s off",
  },
  {
    test: "modes.left-right-margin",
    check: /ICH at column 3/,
    on: "both",
    expected: "Inserting a character moves only the letters between the margins",
    yes: "Inserting a character moves only the letters between the margins",
    no: "The letters outside the margins move too",
  },
  {
    test: "modes.mouse-all",
    check: /buttonless movement reports/,
    expected: "Moves without a button are reported while mode 1003 is on",
    yes: "Moves without a button are reported while mode 1003 is on",
  },
  // A reset can also take a style away that it should leave: bold here, italic for the reset of bold and faint.
  ...(
    [
      ["underline", "bold", "Underline is off, but bold is gone too"],
      ["inverse", "bold", "Reverse video is off, but bold is gone too"],
      ["italic", "bold", "Italic is off, but bold is gone too"],
      ["bold", "italic", "Bold is off, but italic is gone too"],
    ] as const
  ).map(([reset, kept, no]) => ({
    test: `sgr.selective-reset.${reset}`,
    kind: "lib" as const,
    check: /measured setup attributes clear on Y/,
    when: new RegExp(`"after":(?=.*"${reset}":false)(?=.*"${kept}":false)`),
    on: "no" as const,
    no,
  })),
  // Zellij answers for one capability of the three we ask for (#34529).
  {
    test: "device.xtgettcap",
    kind: "mux",
    check: /status 1 for Ms\b/,
    expected: "The multiplexer answers with the value for Ms (clipboard)",
    yes: "The multiplexer answers with the value for Ms (clipboard)",
    step: /4d73/i,
  },
  {
    test: "editing.sl",
    kind: "mux",
    when: /characters were inserted instead/,
    on: "no",
    no: "The multiplexer inserts characters instead of moving the text to the left",
  },
  {
    test: "modes.auto-wrap",
    kind: "mux",
    check: /wraps only with DECAWM set/,
    on: "ok",
    yes: "The extra character starts the next row while auto-wrap is on",
    step: /^ESC \[ \?7 h/,
    stepAfter: /^W/,
  },
  {
    test: "modes.auto-wrap",
    kind: "term",
    check: /wraps only with DECAWM set/,
    // Home, the end of the row, and then row 2 already while the mode is off.
    when: /ESC \[ 1;1 R, ESC \[ 1;\d+ R, ESC \[ 2;2 R/,
    on: "no",
    expected: "The extra character starts the next row only while auto-wrap is on",
    no: "The extra character starts the next row with auto-wrap off too",
  },
  {
    test: "extensions.osc99-kitty-notify",
    check: /sends a Notify carrying the target OSC nonce/,
    expected: "A notification arrives",
    yes: "A notification arrived",
  },
  {
    test: "modes.alt-screen.exit",
    kind: "term",
    // Alone: the text was compared before it, in its own check, and was back.
    check: /^CSI \? 1049 l restores the primary buffer and the saved cursor$/,
    expected: "The main screen is back, with the cursor where it was",
    no: "The text is back, but the cursor isn’t where it was",
  },
  // Terminal.app keeps two characters and draws them as one flag (#34529).
  {
    test: "text.wide.emoji-flags",
    kind: "term",
    check: /^Each flag is one drawing across two columns/,
    expected: "The flag is one picture, two columns wide",
    yes: "The flag is one picture, two columns wide",
    value: false,
    step: /^🇺🇸$/u,
  },
  {
    test: "text.wide.emoji-flags",
    kind: "term",
    check: /^Each flag is a single drawing across two columns/,
    on: "both",
    expected: "The flag is one character, two columns wide",
    yes: "The flag is drawn as one character",
    no: "The flag is drawn as two separate letters",
    step: /^🇺🇸$/u,
  },
  {
    test: "modes.reverse-video",
    kind: "mux",
    check: /blank cells included/,
    on: "no",
    step: /^ESC \[ \?5 h/,
  },
  {
    test: "modes.decsclm",
    check: /^Only mode 4 shows intermediate motion/,
    on: "both",
    expected: "With mode 4 on, the text scrolls smoothly",
    yes: "With mode 4 on, the text scrolls smoothly",
    no: "The text jumps, with the mode on just as without it",
  },
  {
    test: "modes.decsclm",
    check: /^With mode 4 on, at least two pictures in every pair/,
    when: /names the mode when asked, but does nothing with it/,
    on: "no",
    expected: "With mode 4 on, the text scrolls smoothly",
    expectedCode: null,
    no: "The text jumps, with the mode on just as without it; the app names the mode, but does nothing with it",
    step: /^ESC \[ \?4 h/,
    value: false,
    modeValue: false,
  },
  {
    test: "modes.decsclm",
    check: /^With mode 4 on, at least two pictures in every pair/,
    on: "both",
    expected: "With mode 4 on, the text scrolls smoothly",
    expectedCode: null,
    yes: "With mode 4 on, the text scrolls smoothly",
    no: "The text jumps, with the mode on just as without it",
    step: /^ESC \[ \?4 h/,
    value: false,
    modeValue: false,
  },
  {
    test: "modes.synchronized-output",
    check: /^In all three rounds \(round 2 held first\), paint stays off screen/,
    on: "both",
    expected: "Output stays hidden until synchronized output is turned off",
    expectedCode: null,
    yes: "Output stays hidden until synchronized output is turned off",
    no: "The text appears before synchronized output is turned off",
    step: /^ESC \[ \?2026 h/,
    value: false,
    modeValue: false,
  },
  {
    test: "modes.synchronized-output",
    check: /^The new paint stays hidden until release/,
    on: "no",
    expected: "Output stays hidden until synchronized output is turned off",
    no: "The text appears before synchronized output is turned off",
  },
  {
    test: "modes.synchronized-output",
    check: /no-set paint shows|synchronized output defers X/,
    expected: "Output stays hidden until synchronized output is turned off",
    yes: "Output stays hidden until synchronized output is turned off",
  },
  {
    test: "modes.synchronized-output",
    check: /mode 2026 set or permanently set/,
    on: "ok",
    value: false,
    expectedCode: "ESC [ ?2026;1 $ y",
    receivedCode: "ESC [ ?2026;1 $ y",
    step: /^ESC \[ \?2026 \$ p/,
    stepAfter: /^ESC \[ \?2026 h/,
  },
  {
    test: "scrollback.accumulate",
    check: /^a line written more than one screen above the bottom is seen again after the wheel$/,
    expected: "The scroll history grows",
    yes: "The scroll history grows",
    value: false,
  },
  {
    test: "scrollback.total-lines",
    check: /^a line written more than one screen above the bottom is seen again after the wheel$/,
    expected: "Older lines can be scrolled back into view",
    yes: "Older lines can be scrolled back into view",
    value: false,
  },
  {
    test: "scrollback.total-lines",
    check: /at least/,
    expected: "The scroll history grows by at least 10 lines",
    yes: "The scroll history grows by at least 10 lines",
  },
  {
    test: "text.combining",
    check: /^.?Combining accent keeps X/,
    expected: "The accent takes no cell of its own",
    yes: "The accent takes no cell of its own",
  },
  // Herdr's run clicked on the word: nobody read a stored link (#34529).
  ...(["ok", "no"] as const).map((on) => ({
    test: "extensions.osc8",
    on,
    when: /Clicked \d+ places with Ctrl held/,
    expected: "The link opens when it’s clicked with Ctrl held",
    yes: "The link opens when it’s clicked with Ctrl held",
    no: "The link doesn’t open when it’s clicked with Ctrl held",
    value: false as const,
  })),
  {
    test: "text.newline",
    check: /LF advances from row 3 to row 4/,
    expected: "The cursor goes down to row 4",
    expectedNote: "Any column passes",
    yes: "The cursor goes down to row 4",
  },
  {
    test: "sgr.underline.single",
    kind: "lib",
    check: /./,
    expected: "The library marks the text as underlined",
    yes: "The library marks the text as underlined",
  },
]

/**
 * What a step says on the cards of some tests only, where the general words are wrong: the same bytes do something else
 * there. Set last, because the steps before it find their row by the general words.
 */
export const STEP_WORDS: readonly {
  readonly test: RegExp
  readonly kind?: "lib"
  readonly code: RegExp
  readonly words: string
  /** Only while the last step before it that matches [0] also matches [1]. */
  readonly after?: readonly [RegExp, RegExp]
}[] = [
  { test: /./, code: /^ESC \]9;4;0/, words: "Clear the progress bar" },
  { test: /./, code: /^ESC \]0;[^ ]/, words: "Set window title and icon name" },
  { test: /./, code: /^ESC \[ 0? ?K/, words: "Clear the line from the cursor on" },
  { test: /./, code: /^ESC \[ 1 K/, words: "Clear the line up to the cursor" },
  { test: /./, code: /^ESC \[ 1 J/, words: "Clear the screen up to the cursor" },
  { test: /^cursor\.shape$/, code: /^ESC \[ 9[89] SP q/, words: "Set a made-up cursor shape, to compare" },
  { test: /./, code: /^ESC \[ (?:99|77[:;][\d:;]+) m/, words: "Set a made-up style, to compare" },
  { test: /./, code: /^ESC \[ \?9999 h/, words: "Turn on a made-up mode, to compare" },
  { test: /osc777/, code: /^ESC \]777;preexec/, words: "Send OSC 777 preexec, which must not notify" },
  { test: /osc440/, code: /^BEL$/, words: "Ring the app’s bell, to compare" },
  { test: /osc440/, code: /^ESC \]440;bell\.wav ESC \\/, words: "Play the sound file “bell.wav” (OSC 440)" },
  { test: /osc440/, code: /^ESC \]440;\/System\//, words: "Play a sound file of macOS (OSC 440)" },
  { test: /osc776/, code: /^ESC \]776 (?:BEL|ESC)/, words: "Send OSC 776 without a question" },
  { test: /osc7577/, code: /^ESC \]7577;\?/, words: "Send the reserved “?”, which must stay silent (OSC 7577)" },
  { test: /kitty-graphics/, code: /^ESC _Ga=d,d=i/, words: "Remove the image from the screen" },
  { test: /kitty-graphics/, code: /^ESC _Ga=f,(?:q=1,)?m=0/, words: "Send the rest of the second picture" },
  { test: /kitty-graphics/, code: /^ESC _Ga=T,U=1/, words: "Send a test image for placeholder characters" },
  { test: /kitty-graphics/, code: /^ESC _Ga=a,.*\bc=\d/, words: "Show one picture by hand" },
  { test: /kitty-graphics/, code: /^ESC _Ga=a,.*\br=1,.*\bz=\d/, words: "Set how long the first picture stays" },
  { test: /kitty-graphics/, code: /^ESC _Ga=a,.*\bs=3/, words: "Start the animation" },
  { test: /kitty-graphics/, code: /^ESC _Ga=a,.*\bs=1/, words: "Stop the animation" },
  { test: /^modes\.left-right-margin$/, code: /^ESC \[ s$/, words: "Reset the left and right margins" },
  {
    test: /^(?:text\.reverse-index-scroll|scrollback\.reverse-index|scrollback\.decstbm-reset)$/,
    code: /^ESC M/,
    words: "Scroll down one row (reverse index in the top row)",
  },
  { test: /./, code: /^ESC k/, words: "Set the window title (Screen’s own command)" },
  { test: /./, code: /^ESC \[ 22;0 t/, words: "Save window title and icon name" },
  { test: /./, code: /^ESC \[ 23;0 t/, words: "Restore window title and icon name" },
  { test: /^text\.(?:hts|tab)$/, code: /^ESC H ×\d/, words: "Set a tab stop every eight columns again" },
  { test: /^input\.kitty-click-events$/, code: /^$/, words: "Click inside the marked prompt" },
  { test: /^modes\.mouse-all$/, code: /^$/, words: "Move the mouse, no button pressed" },
  { test: /^modes\.(?:mouse-sgr|mouse-tracking|utf8-mouse-1005)$/, code: /^$/, words: "Click the left mouse button" },
  {
    test: /^editing\.decsace$/,
    code: /^ESC \[ 1;2;2;3;7 \$ r/,
    words: "Set inverse (7) from row 1, column 2 on to row 2, column 3 (DECCARA)",
    after: [/\* x/, /^ESC \[ [01]? ?\* x/],
  },
  {
    test: /^modes\.reverse-video$/,
    code: /^ESC \[ 7 m/,
    words: "Turn on reverse video for this text only, to compare",
  },
]
