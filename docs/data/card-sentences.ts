/**
 * The words a card shows for a measured test: the per-test sentences and the fact rows the card picker walks.
 * Data only: no imports, no logic.
 */

/** The card's own words for a test: a question's noun, or the Expected a test shows and the sentence a pass gives. */
export type TestSentence =
  | { readonly asked: string; readonly expected?: string; readonly yes?: string; readonly no?: string }
  | { readonly expected: string; readonly yes: string; readonly no?: string }

/** One test's words, or one row per side when an app and a library need different sentences. */
export type TestSentenceEntry =
  | TestSentence
  | { readonly sides: Readonly<Partial<Record<"app" | "lib" | "mux", TestSentence>>> }

/**
 * The harness's own phrases for a passed read. They describe how the run graded a card, not what the subject stored,
 * so a Supported card never prints one on its strip. Any other stored read moves to the strip when a sentence takes
 * its place on the card.
 */
export const HARNESS_LABELS: ReadonlyArray<{ readonly exact?: string; readonly prefix?: string }> = [
  { prefix: "The library stored the " },
  { exact: "Screen cells matched the expected result" },
  { exact: "Screen cells showed the expected result" },
  { exact: "Those cells matched the expected result" },
  { exact: "Those cells showed the expected result" },
  { exact: "Screen showed the expected result" },
  { exact: "Cursor-position replies showed all reports left the cursor in place" },
  { exact: "The recorded state changed to what the command sets" },
  { exact: "The old text is still there, as expected." },
  { exact: "The screen is empty, as expected." },
  { exact: "Answered with a value we don’t show" },
  { prefix: "Check “" },
]

export const SENTENCE_ROWS: Readonly<Record<string, TestSentenceEntry>> = {
  "device.xtwinops-20": {
    asked: "the icon label",
    expected: "The terminal answers with the icon label “test-icon”",
    no: "The terminal answers with another label",
  },
  "device.xtwinops-21": {
    asked: "the window title",
    expected: "The terminal answers with the window title “test-title”",
    no: "The terminal answers with another title",
  },
  "device.xtgetxres": {
    asked: "the xterm resource value",
    expected: "The terminal answers with the xterm resource value",
    no: "The terminal refuses the question",
  },
  "device.xtreportcolors": { asked: "the color stack" },
  "editing.decrqcra": {
    asked: "the checksum",
    expected: "The terminal answers with a checksum",
    no: "The terminal answers with another checksum",
  },
  "extensions.osc5-special-color": {
    sides: {
      app: {
        expected: "The bold text gets the special color",
        yes: "The bold text got the special color.",
        no: "The bold text kept its default color",
      },
      lib: {
        asked: "the special color for bold text",
        expected: "The library answers with the special color for bold text",
        no: "The library doesn’t answer",
      },
      mux: {
        expected: "The bold text gets the special color",
        yes: "The bold text got the special color.",
        no: "The bold text kept its default color",
      },
    },
  },
  "extensions.osc701-locale": { asked: "the locale" },
  "extensions.osc702-version": { asked: "a version" },
  "extensions.osc776-cell-size": { asked: "the cell size" },
  "extensions.osc7770-font-size": { asked: "the font size" },
  // D3 (@cpo/term, repairs-1225-2 part D, 25 Dec): OSC 7777's query answers with the font size (content/features.json),
  // and the card said "the window size" — the window size is what the command changes, not what it answers.
  "extensions.osc7777-font-window-size": { asked: "the font size" },
  "extensions.osc1337-capabilities": { asked: "its capabilities" },
  "editing.deccra": {
    expected: "The area is copied to a new place",
    yes: "The block was copied.",
    no: "The area isn’t copied to the new place",
  },
  "editing.decera": {
    expected: "Only the letters beside the area stay",
    yes: "The area was erased.",
    no: "All the letters stay",
  },
  "editing.decfra": { expected: "The area is filled", yes: "The area was filled with X.", no: "The area isn’t filled" },
  "editing.decrara": {
    expected: "The reverse video in the area turns off",
    yes: "The reverse video was cleared in the area.",
    no: "The reverse video in the area doesn’t turn off",
  },
  "editing.decsera": {
    expected: "In the area, only the protected “P” stays",
    yes: "Only the unprotected letters were erased.",
    // Some erase nothing, others erase the protected letter too (iTerm2 3.6.11), so the words fit both (#34529).
    no: "The unprotected letters stay, or the “P” is erased too",
  },
  "extensions.osc66-text-sizing": {
    expected: "A double-size space takes two columns",
    yes: "The cursor moved as expected.",
    no: "A double-size space takes no columns",
  },
  "modes.xtpopsgr": {
    expected: "The saved bold style is back",
    yes: "The saved style came back.",
    no: "The saved bold style isn’t back",
  },
  "modes.xtpushsgr": {
    expected: "The saved style is back",
    yes: "The saved style came back.",
    no: "The saved style isn’t back",
  },
  "extensions.osc1337-cellsize": { asked: "the cell size" },
  "extensions.sixel-geometry-report": {
    asked: "the image size it uses now",
    expected: "The terminal answers with the image size it uses now",
    no: "The terminal answers with an error",
  },
  "editing.deccara": {
    expected: "The style changes in the area",
    yes: "The style was changed in the area.",
    no: "The style doesn’t change in the area",
  },
  "extensions.osc99-kitty-notify": { asked: "its notification support" },
  "modes.deccolm": {
    sides: {
      app: {
        expected: "The width goes from 80 to 132 columns",
        yes: "The width went from 80 to 132 columns.",
        no: "The width doesn’t go to 132 columns",
      },
      lib: {
        expected: "The width goes from 80 to 132 columns",
        yes: "The width went from 80 to 132 columns.",
        no: "The width stays at 80 columns",
      },
    },
  },
  "editing.sr": {
    expected: "The text moves two columns right",
    yes: "The line was shifted right.",
    no: "The text doesn’t move two columns right",
  },
  "extensions.osc30001-color-stack-push": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.osc30101-color-stack-pop": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.sixel-da1": {
    expected: "The terminal’s ID lists Sixel (4)",
    yes: "The terminal’s ID listed Sixel.",
    no: "The terminal’s ID doesn’t list Sixel (4)",
  },
  "editing.decdc": {
    expected: "Two columns are removed",
    yes: "The cells were deleted and the line closed up.",
    no: "The two columns aren’t removed",
  },
  "editing.decic": {
    expected: "Two columns are inserted",
    yes: "The blank cells were inserted.",
    no: "The two columns aren’t inserted",
  },
  "editing.sl": {
    expected: "The text moves two columns left",
    yes: "The line was shifted left.",
    no: "The text doesn’t move two columns left",
  },
  "extensions.osc21-kitty-color": { asked: "the text color" },
  "device.tertiary-da": { asked: "the terminal’s unit ID" },
  "extensions.osc17-highlight-bg": { asked: "the highlight background color" },
  "extensions.osc19-highlight-fg": { asked: "the highlight text color" },
  "extensions.osc7501-query": { asked: "the states it knows" },
  "modes.decsscls": {
    expected: "The scroll slows to the chosen speed",
    yes: "The scroll slowed down.",
    no: "The scroll doesn’t slow to the chosen speed",
  },
  "modes.xtpopcolors": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "modes.xtpushcolors": {
    expected: "The saved color is back",
    yes: "The saved color came back.",
    no: "The saved color isn’t back",
  },
  "extensions.osc5522-clipboard": {
    sides: {
      app: {
        expected: "The terminal knows the clipboard protocol from OSC 5522 (mode 5522)",
        no: "The terminal doesn’t know the clipboard protocol from OSC 5522 (mode 5522)",
      },
      lib: {
        no: "The terminal doesn’t know the clipboard protocol from OSC 5522 (mode 5522)",
        yes: "The terminal answered with its clipboard support.",
        expected: "The terminal knows the clipboard protocol from OSC 5522 (mode 5522)",
      },
    },
  },
  "modes.xtrestore": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "erase.selective": {
    expected: "Only the protected “P” stays",
    yes: "Only the unprotected cells were erased.",
    // Some erase nothing, others erase the protected letter too (iTerm2 3.6.11), so the words fit both (#34529).
    no: "The unprotected letters stay, or the “P” is erased too",
  },
  "modes.xtsave": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "device.dsr-996-color-scheme": { asked: "the color scheme" },
  // F11 (@cpo/term, repairs-1225-3): a multiplexer's card says whether it minted its own token or passed the outer
  // terminal's on, which is the read the run stores.
  "extensions.osc7577-token": {
    sides: {
      app: {
        expected: "The token is set",
        yes: "The token was in the environment.",
        no: "The token isn’t set",
      },
      mux: {
        expected: "The multiplexer sets its own token",
        yes: "The multiplexer set its own token.",
        no: "The multiplexer doesn’t set its own token",
      },
    },
  },
  "modes.decsclm": {
    sides: {
      app: {
        expected: "The terminal knows smooth scrolling (mode 4)",
        yes: "The terminal answered that it knows smooth scrolling.",
        no: "The terminal doesn’t know smooth scrolling (mode 4)",
      },
      lib: {
        expected: "The terminal knows smooth scrolling (mode 4)",
        yes: "The terminal answered that it knows smooth scrolling.",
        no: "The terminal doesn’t know smooth scrolling (mode 4)",
      },
    },
  },
  "modes.left-right-margin": {
    expected: "The text wraps at the right margin",
    yes: "The text wrapped at the right margin.",
    no: "The text doesn’t wrap at the right margin",
  },
  "text.wide.emoji-zwj": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "unicode.grapheme-cursor": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "device.term-features": {
    expected: "TERM_FEATURES is set",
    yes: "TERM_FEATURES was set.",
    no: "TERM_FEATURES isn’t set",
  },
  "extensions.kitty-graphics": {
    sides: {
      app: {
        expected: "The terminal answers that the image arrived",
        yes: "The terminal accepted the image.",
        no: "The terminal answers with an error",
      },
      lib: {
        expected: "The terminal answers that the image arrived",
        yes: "The image was accepted.",
        no: "The terminal answers with an error",
      },
      mux: {
        expected: "The terminal answers that the image arrived",
        yes: "The terminal accepted the image.",
        no: "The multiplexer doesn’t pass the command on",
      },
    },
  },
  "modes.color-scheme-reporting": {
    // Two signs for the app's answer (#44175 row 3): it says it doesn't know the mode and leaves the extension's own
    // scheme question (CSI ? 996 n) unanswered. An answer there keeps the row open. No library is asked either
    // question (review @dev/25, verdict-row3.txt), so the library keeps its own words (@cpo/term, additions-t.md).
    sides: {
      app: {
        expected: "The terminal knows color scheme reporting (mode 2031)",
        yes: "The terminal answered that it knows color scheme reporting.",
        no: "The terminal doesn’t know color scheme reporting (mode 2031) and doesn’t answer the color scheme question",
      },
      lib: {
        expected: "The library knows color scheme reporting (mode 2031)",
        yes: "The library reported the mode on after we turned it on and off after we turned it off.",
        no: "The library doesn’t know color scheme reporting (mode 2031)",
      },
    },
  },
  "device.xtgettcap": { asked: "the capability’s value", yes: "The terminal answered with the value." },
  "extensions.osc720-scroll-up": {
    expected: "The view moves up into the history",
    yes: "The view moved up.",
    no: "The view doesn’t move up",
  },
  "extensions.sixel": {
    expected: "The image is on screen",
    yes: "The image was drawn.",
    no: "The image isn’t on screen",
  },
  "input.urxvt-mouse": {
    expected: "The click comes in urxvt’s format",
    yes: "The mouse report came in urxvt’s form.",
    no: "The click comes in another format",
  },
  "text.wide.emoji-vs16": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "device.xtwinops-16": { asked: "the height and width of a cell", yes: "The terminal answered with the cell size." },
  "device.xtwinops-22": {
    expected: "The saved title is back",
    yes: "The saved title came back.",
    no: "The saved title isn’t back",
  },
  "device.xtwinops-23": {
    expected: "The saved title is back",
    yes: "The saved title came back.",
    no: "The saved title isn’t back",
  },
  "extensions.osc52-clipboard": {
    asked: "the text that was written",
    expected: "The test text comes back",
    yes: "The terminal answered with the text.",
    no: "The test text doesn’t come back",
  },
  "input.kitty-click-events": {
    expected: "The click is reported",
    yes: "A click report arrived.",
    no: "The click isn’t reported",
  },
  "modes.altscreen-1048": {
    expected: "The saved position is back",
    yes: "The cursor came back.",
    no: "The saved position isn’t back",
  },
  "extensions.osc633-p": {
    sides: {
      app: {
        expected: "The folder we sent is recorded",
        yes: "The folder was recorded.",
        no: "The folder we sent isn’t recorded",
      },
      lib: {
        // F6 (@cpo/term, repairs-1225-3): as on 306, the sentence names the folder the run sent, not "the mark".
        expected: "The library records the folder we sent",
        yes: "The folder was recorded.",
        no: "The folder we sent isn’t recorded",
      },
    },
  },
  "modes.altscreen-1047": {
    expected: "The test text is gone from the second screen",
    yes: "The alternate screen was shown.",
    no: "The test text is still on the second screen",
  },
  "extensions.kitty-graphics.transmit": {
    expected: "The terminal answers that the image arrived",
    yes: "The terminal accepted the image.",
    no: "The terminal answers with an error",
  },
  "extensions.kitty-keyboard.report-all-keys": {
    asked: "the keyboard flags",
    expected: "The terminal answers that flag 8 is on (reports every key as a code)",
    no: "The terminal answers that flag 8 is off",
  },
  "extensions.kitty-keyboard.report-alternate": {
    asked: "the keyboard flags",
    expected: "The terminal answers that flag 4 is on (reports the shifted key too)",
    no: "The terminal answers that flag 4 is off",
  },
  "extensions.kitty-keyboard.report-events": {
    asked: "the keyboard flags",
    expected: "The terminal answers that flag 2 is on (reports key press, repeat and release)",
    no: "The terminal answers that flag 2 is off",
  },
  "extensions.kitty-keyboard.report-text": {
    asked: "the keyboard flags",
    expected: "The terminal answers that flag 16 is on (reports the typed text)",
    no: "The terminal answers that flag 16 is off",
  },
  "modes.reverse-video": {
    sides: {
      app: {
        expected: "Empty cells look like reversed text",
        yes: "The colors were swapped.",
        no: "Empty cells don’t look like reversed text",
      },
      lib: {
        expected: "The terminal knows reverse video (mode 5)",
        yes: "The terminal knows reverse video (mode 5).",
        no: "The terminal doesn’t know reverse video (mode 5)",
      },
    },
  },
  "reset.soft": {
    expected: "Application cursor keys (mode 1) are off after the reset",
    yes: "The reset turned the mode off.",
    no: "Application cursor keys (mode 1) are still on after the reset",
  },
  "sgr.overline": {
    sides: {
      app: {
        expected: "A line above the text",
        yes: "The line was drawn above the text.",
        no: "No line above the text",
      },
      lib: {
        expected: "The library marks the text with a line above",
        yes: "The text was marked with a line above.",
        no: "The library doesn’t mark the text with a line above",
      },
    },
  },
  "sgr.underline.double": {
    sides: {
      app: {
        expected: "A double line under the text",
        yes: "The double underline was drawn.",
        no: "No double line under the text",
      },
      lib: {
        expected: "The library marks the text with a double underline",
        yes: "The text was marked with a double underline.",
        no: "The library doesn’t mark the text with a double underline",
      },
    },
  },
  "cursor.reverse-wrap": {
    expected: "The cursor is at the end of the row above",
    yes: "The cursor moved to the row above.",
    no: "The cursor isn’t at the end of the row above",
  },
  "device.xtversion": {
    sides: {
      app: {
        asked: "the terminal’s name and version",
        yes: "The terminal answered with its name and version.",
      },
      lib: { asked: "a name", yes: "The library answered with a name." },
    },
  },
  "extensions.kitty-keyboard": {
    asked: "the keyboard flags",
    expected: "The terminal answers that the Kitty keyboard protocol is on",
    no: "The terminal answers that it’s off",
  },
  "extensions.kitty-keyboard.disambiguate": {
    asked: "the keyboard flags",
    expected: "The terminal answers that flag 1 is on (tells Esc and Ctrl keys apart)",
    no: "The terminal answers that flag 1 is off",
  },
  "extensions.osc52-read": { asked: "the text that was written", yes: "The terminal answered with the text." },
  "extensions.osc633-a": {
    sides: {
      app: {
        expected: "The start of the prompt is marked",
        yes: "The prompt start was marked.",
        no: "The start of the prompt isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc633-b": {
    sides: {
      app: {
        expected: "The end of the prompt is marked",
        yes: "The prompt end was marked.",
        no: "The end of the prompt isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc633-c": {
    sides: {
      app: {
        expected: "The point where the command starts to run is marked",
        yes: "The start of running was marked.",
        no: "The point where the command starts to run isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc633-d": {
    sides: {
      app: {
        expected: "The end of the command is marked",
        yes: "The end of the command was marked.",
        no: "The end of the command isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "device.decrqss": { asked: "the current setting", yes: "The terminal answered with the setting." },
  "extensions.osc-633-vscode": {
    expected: "The shell mark is set",
    yes: "The shell mark was set.",
    no: "The shell mark isn’t set",
  },
  "extensions.osc12-cursor-color": { asked: "the cursor color" },
  "extensions.osc4-palette": { asked: "the palette color" },
  "input.csi-u": {
    expected: "Ctrl+I sends its own code",
    yes: "Ctrl+I arrived as its own key.",
    no: "Ctrl+I sends the same code as Tab",
  },
  "input.x10-mouse": {
    expected: "The click comes in the old X10 format",
    yes: "The mouse report arrived.",
    no: "The click comes in another format",
  },
  "modes.altscreen-47": {
    expected: "The second screen appears",
    yes: "The alternate screen was shown.",
    no: "The second screen doesn’t appear",
  },
  "device.xtwinops-14": {
    asked: "the height and width of the text area",
    yes: "The terminal answered with the text area.",
  },
  "extensions.iterm2-images": {
    expected: "The image is on screen",
    yes: "The image was drawn.",
    no: "The image isn’t on screen",
  },
  "extensions.osc10-fg-color": { asked: "the text color" },
  "extensions.osc113-reset-pointer-fg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc114-reset-pointer-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc133-p": {
    sides: {
      app: {
        expected: "The start of the prompt is marked",
        yes: "The prompt start was marked.",
        no: "The start of the prompt isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc22-pointer": {
    sides: {
      app: {
        expected: "The pointer changes shape",
        yes: "The pointer shape changed.",
        no: "The pointer doesn’t change shape",
      },
      lib: {
        expected: "The library stores the pointer shape",
        yes: "The library stored the pointer shape.",
        no: "The library doesn’t store the pointer shape",
      },
      mux: {
        expected: "The pointer changes shape",
        yes: "The pointer shape changed.",
        no: "The multiplexer doesn’t pass the command on",
      },
    },
  },
  "extensions.osc633-e": {
    sides: {
      app: { expected: "The command line is set", yes: "The command line was set." },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "input.pixel-mouse": {
    expected: "The mouse position comes in pixels",
    yes: "The mouse report came in pixels.",
    no: "The mouse position doesn’t come in pixels",
  },
  "modes.alt-scroll-1007": {
    sides: {
      app: {
        expected: "The mouse wheel sends arrow keys only while mode 1007 is on",
        yes: "The wheel sent arrow keys only while mode 1007 was on.",
        no: "Mode 1007 doesn’t change what the wheel sends",
      },
      lib: {
        expected: "The terminal knows alternate scroll (mode 1007)",
        yes: "The terminal knows alternate scroll (mode 1007).",
        no: "The terminal doesn’t know alternate scroll (mode 1007)",
      },
    },
  },
  "sgr.underline.dashed": {
    sides: {
      app: {
        expected: "A dashed line under the text",
        yes: "The dashed underline was drawn.",
        no: "No dashed line under the text",
      },
      lib: {
        expected: "The library marks the text with a dashed underline",
        yes: "The text was marked with a dashed underline.",
        no: "The library doesn’t mark the text with a dashed underline",
      },
    },
  },
  "sgr.underline.dotted": {
    sides: {
      app: {
        expected: "A dotted line under the text",
        yes: "The dotted underline was drawn.",
        no: "No dotted line under the text",
      },
      lib: {
        expected: "The library marks the text with a dotted underline",
        yes: "The text was marked with a dotted underline.",
        no: "The library doesn’t mark the text with a dotted underline",
      },
    },
  },
  // F14 (@cpo/term, repairs-1225-3): the run stored each scalar in its own cell, so the card names the split.
  "text.wide.emoji-flags": {
    sides: {
      app: {
        expected: "The flag takes two columns",
        yes: "The flag took two columns.",
        no: "The flag doesn’t take two columns",
      },
      lib: {
        expected: "The flag is one character, two columns wide",
        yes: "The flag took two columns.",
        no: "The flag splits into two one-column letters",
      },
    },
  },
  "cursor.shape": {
    expected: "The cursor has the chosen shape",
    yes: "The cursor has the chosen shape.",
    no: "The cursor doesn’t have the chosen shape",
  },
  "device.decrpm": {
    asked: "the mode’s state",
    expected: "The terminal answers that mode 7 is on",
    yes: "The terminal answers that mode 7 is on.",
    no: "The terminal answers that it doesn’t know mode 7",
  },
  "extensions.font-ligatures": { expected: "The letters are drawn joined", yes: "The letters were joined." },
  "extensions.osc11-bg-color": { asked: "the background color" },
  "extensions.osc52-write": {
    expected: "The clipboard holds the test text",
    yes: "The text was copied.",
    no: "The clipboard doesn’t hold the test text",
  },
  "extensions.reflow": {
    expected: "The lines rewrap to the new width",
    yes: "The lines rewrapped.",
    no: "The lines don’t rewrap to the new width",
  },
  "input.modify-other-keys-3": {
    sides: {
      app: {
        expected: "The key sends a code, not its letter",
        yes: "A modified key report arrived.",
        no: "The key still sends its letter",
      },
      lib: {
        expected: "The key sends its own code",
        yes: "A modified key report arrived.",
        no: "The key doesn’t send its own code",
      },
    },
  },
  "modes.synchronized-output": {
    expected: "The terminal knows synchronized output (mode 2026)",
    yes: "The terminal answered that it knows synchronized output.",
    no: "The terminal doesn’t know synchronized output (mode 2026)",
  },
  "sgr.underline-color-reset": {
    expected: "The line has its default color again",
    yes: "The underline color went back to default.",
    no: "The line doesn’t have its default color",
  },
  "sgr.underline.curly": {
    sides: {
      app: {
        expected: "A curly line under the text",
        yes: "The curly underline was drawn.",
        no: "No curly line under the text",
      },
      lib: {
        expected: "The library marks the text with a curly underline",
        yes: "The text was marked with a curly underline.",
        no: "The library doesn’t mark the text with a curly underline",
      },
    },
  },
  "extensions.osc1-icon": {
    expected: "Only the icon name changes",
    yes: "The icon name was changed.",
    no: "The icon name doesn’t change",
  },
  "extensions.osc111-reset-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc117-reset-highlight-bg": {
    expected: "The original color is back",
    yes: "The original color came back.",
  },
  "extensions.osc119-reset-highlight-fg": {
    expected: "The original color is back",
    yes: "The original color came back.",
  },
  "extensions.osc176-app-id": { expected: "The app id is set", yes: "The app id was set." },
  "extensions.osc440-audio": { expected: "The sound request is accepted", yes: "The sound request was accepted." },
  "extensions.osc555-flash": { expected: "The screen flashes", yes: "The screen flashed.", no: "We saw no flash" },
  "extensions.osc666-termprop": { expected: "The property is set", yes: "The property was set." },
  "extensions.osc710-font-normal": { expected: "The normal font is chosen", yes: "The normal font was chosen." },
  "extensions.osc777-notify": {
    sides: {
      app: { expected: "A notification arrives", yes: "A notification arrived.", no: "No notification arrives" },
      lib: {
        expected: "The library hands the notification over",
        yes: "The library handed the notification over.",
        no: "The library doesn’t hand the notification over",
      },
    },
  },
  "modes.utf8-mouse-1005": {
    sides: {
      app: {
        expected: "The click comes in UTF-8 format",
        yes: "The click comes in UTF-8 format.",
        no: "The click comes in another format",
      },
      lib: {
        expected: "The terminal knows UTF-8 mouse mode (mode 1005)",
        yes: "The terminal knows UTF-8 mouse mode (mode 1005).",
        no: "The terminal doesn’t know UTF-8 mouse mode (mode 1005)",
      },
    },
  },
  "sgr.hidden": {
    sides: {
      app: { expected: "The text is invisible", yes: "The text was hidden.", no: "The text is still visible" },
      lib: {
        expected: "The library marks the text as hidden",
        yes: "The cell was marked as hidden.",
        no: "The library doesn’t mark the text as hidden",
      },
    },
  },
  "unicode.wrap-boundary": {
    sides: {
      app: {
        expected: "After the wide character, the cursor is in the next row",
        yes: "The character wrapped.",
        no: "After the wide character, the cursor is still in the same row",
      },
      lib: {
        expected: "The wide character moves to the next row",
        yes: "The character wrapped.",
        no: "The wide character doesn’t move to the next row",
      },
    },
  },
  "cursor.ansi-restore": {
    expected: "The cursor is in row 4, column 6",
    yes: "The cursor came back to the saved position.",
  },
  "cursor.ansi-save": {
    expected: "The cursor is in row 3, column 5",
    yes: "The cursor came back to the saved position.",
  },
  "extensions.osc104-reset-palette": {
    expected: "The original color is back",
    yes: "The original color came back.",
    no: "The original color isn’t back",
  },
  "extensions.osc110-reset-fg": { expected: "The original color is back", yes: "The original color came back." },
  "extensions.osc112-reset-cursor": { expected: "The original color is back", yes: "The original color came back." },
  "extensions.osc133-b": {
    sides: {
      app: {
        expected: "The start of the command is marked",
        yes: "The start of the command was marked.",
        no: "The start of the command isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "sgr.strikethrough": {
    sides: {
      app: {
        expected: "A line through the text",
        yes: "The line was drawn through the text.",
        no: "No line through the text",
      },
      lib: {
        expected: "The library marks the text as struck through",
        yes: "The text was marked as struck through.",
        no: "The library doesn’t mark the text as struck through",
      },
    },
  },
  "sgr.underline-color-rgb": {
    sides: {
      app: {
        expected: "The line’s color changes with our command",
        yes: "The line’s color changed.",
        no: "The line’s color doesn’t change",
      },
      lib: {
        expected: "The library stores the chosen line color",
        yes: "The library stores the chosen line color.",
        no: "The library doesn’t store the line color",
      },
    },
  },
  "sgr.underline.color": {
    sides: {
      app: {
        expected: "The line’s color changes with our command",
        yes: "The line’s color changed.",
        no: "The line’s color doesn’t change",
      },
      lib: {
        expected: "The library stores the chosen line color",
        yes: "The library stores the chosen line color.",
        no: "The library doesn’t store the line color",
      },
    },
  },
  "text.cht": { expected: "The cursor is in row 1, column 17", yes: "The cursor moved to the column." },
  "device.xtwinops-18": { asked: "the window size in cells", yes: "The terminal answered with the window size." },
  "editing.repeat-char": {
    expected: "The letter is repeated",
    yes: "The character was repeated.",
    no: "The letter isn’t repeated",
  },
  // F2 (@cpo/term, repairs-1225-3): the run puts the cursor in row 2 and grades only the line above it, so nothing on
  // the card may speak for rows it did not measure.
  "erase.screen.above": {
    sides: {
      app: {
        expected: "The line above the cursor is gone",
        yes: "The line above was erased.",
        no: "With the cursor in row 2, the line above is still there",
      },
      lib: {
        expected: "The line above the cursor is gone",
        yes: "The line above was erased.",
        no: "With the cursor in row 2, the line above is still there",
      },
    },
  },
  "erase.screen.scrollback": {
    expected: "The scroll history is empty",
    yes: "The scrollback was erased.",
    no: "The scroll history isn’t empty",
  },
  "extensions.notifications": {
    sides: {
      app: { expected: "A notification arrives", yes: "A notification arrived.", no: "No notification arrives" },
      lib: {
        expected: "The library hands the notification over",
        yes: "The library handed the notification over.",
        no: "The library doesn’t hand the notification over",
      },
    },
  },
  "extensions.osc133-a": {
    sides: {
      app: {
        expected: "The start of the prompt is marked",
        yes: "The prompt start was marked.",
        no: "The start of the prompt isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc133-c": {
    sides: {
      app: {
        expected: "The start of the output is marked",
        yes: "The start of running was marked.",
        no: "The start of the output isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc133-d": {
    sides: {
      app: {
        expected: "The end of the command is marked",
        yes: "The end of the command was marked.",
        no: "The end of the command isn’t marked",
      },
      lib: {
        expected: "The library stores the mark",
        yes: "The mark was stored.",
        no: "The library doesn’t store the mark correctly",
      },
    },
  },
  "extensions.osc7577-silent": {
    expected: "The command prints nothing",
    yes: "Nothing was printed.",
    no: "The command prints something",
  },
  "extensions.osc8": { expected: "The link is recorded under the text", yes: "The link was recorded." },
  "extensions.osc9-progress": { expected: "The progress is recorded", yes: "The progress was recorded." },
  "extensions.semantic-prompts": { expected: "The prompt marks are recorded", yes: "The prompt marks were recorded." },
  "modes.application-keypad": {
    sides: {
      app: {
        expected: "The + key sends the keypad code",
        yes: "The keypad key report arrived.",
        no: "The + key doesn’t send the keypad code",
      },
      mux: {
        expected: "The + key sends the keypad code",
        yes: "The keypad key report arrived.",
        no: "The + key doesn’t send the keypad code",
      },
      lib: {
        expected: "The library stores application keypad mode; the app sends the keys",
        yes: "The library stores application keypad mode; the app sends the keys.",
        no: "The library doesn’t store application keypad mode",
      },
    },
  },
  "sgr.underline-color-indexed": {
    sides: {
      app: {
        expected: "The line’s color changes with our command",
        yes: "The line’s color changed.",
        no: "The line’s color doesn’t change",
      },
      lib: {
        expected: "The library stores the chosen line color",
        yes: "The library stores the chosen line color.",
        no: "The library doesn’t store the line color",
      },
    },
  },
  "text.combining": {
    sides: {
      app: {
        expected: "The accent takes no column of its own",
        yes: "The accent took no column of its own.",
        no: "The accent takes a column of its own",
      },
      lib: {
        expected: "The accent joins the letter",
        yes: "The accent joined the letter.",
        no: "The accent doesn’t join the letter",
      },
    },
  },
  "charsets.dec-line-drawing": {
    expected: "The letters become line characters",
    yes: "The letters became lines.",
    no: "The letters don’t become line characters",
  },
  "charsets.dec-special": {
    expected: "Only the middle q becomes a horizontal line",
    yes: "Only the middle q became a horizontal line.",
    no: "The middle q doesn’t become a horizontal line",
  },
  "charsets.g0-g1-switching": {
    expected: "Only the middle l becomes a line character",
    yes: "The glyphs switched.",
    no: "The middle l doesn’t become a line character",
  },
  "cursor.hpa": { expected: "The cursor is in row 3, column 15", yes: "The cursor moved to the column." },
  "device.secondary-da": { asked: "the terminal’s type and version" },
  "extensions.kitty-graphics.animation": {
    expected: "The animation plays",
    yes: "The frames played.",
    no: "The animation doesn’t play",
  },
  "extensions.osc7501-silent": {
    expected: "The command prints nothing",
    yes: "Nothing was printed.",
    no: "The command prints something",
  },
  "extensions.truecolor": {
    sides: {
      app: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      mux: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      lib: {
        expected: "Both letters have the exact color we sent",
        yes: "Both cells got the color.",
        no: "They don’t both have the exact color",
      },
    },
  },
  "input.modify-other-keys": {
    expected: "The key sends its own code",
    yes: "A modified key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "modes.alt-screen.enter": {
    expected: "The second screen is empty",
    yes: "The alternate screen was shown.",
    no: "The second screen isn’t empty",
  },
  "modes.focus-tracking": {
    sides: {
      app: {
        expected: "Losing and gaining focus are reported",
        yes: "Both focus reports arrived.",
        no: "Gaining or losing focus isn’t reported",
      },
      lib: {
        expected: "The terminal knows focus tracking (mode 1004)",
        yes: "The terminal knows focus tracking (mode 1004).",
        no: "The terminal doesn’t know focus tracking (mode 1004)",
      },
    },
  },
  "reset.decaln": {
    sides: {
      app: {
        expected: "All the cells we check show an E",
        yes: "All the cells we check showed an E.",
        no: "Not all the cells we check show an E",
      },
      lib: {
        expected: "The first cell shows an E",
        yes: "The first cell showed an E.",
        no: "The first cell doesn’t show an E",
      },
    },
  },
  "scrollback.alt-screen": {
    expected: "The second screen’s lines stay out of the history",
    yes: "The history kept only the main screen’s lines.",
    no: "The lines printed after the switch command end up in the history",
  },
  "scrollback.viewport-hold-output": {
    expected: "The view stays in place",
    yes: "The view stayed.",
    no: "The view doesn’t stay in place",
  },
  "sgr.bg.truecolor": {
    sides: {
      app: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      mux: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      lib: {
        expected: "Both cells have the exact color we sent",
        yes: "Both cells got the color.",
        no: "They don’t both have the exact color",
      },
    },
  },
  "sgr.faint": {
    sides: {
      app: { expected: "The text is dimmer", yes: "The text was drawn dimmer.", no: "The text isn’t dimmer" },
      lib: {
        expected: "The library marks the text as faint",
        yes: "The library marks the text as faint.",
        no: "The library doesn’t mark the text as faint",
      },
    },
  },
  "sgr.fg.truecolor": {
    sides: {
      app: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      mux: {
        expected: "The color isn’t rounded to the nearest of the 256 colors",
        yes: "The color wasn’t rounded.",
        no: "The color is rounded or missing",
      },
      lib: {
        expected: "Both letters have the exact color we sent",
        yes: "Both cells got the color.",
        no: "They don’t both have the exact color",
      },
    },
  },
  "text.cbt": { expected: "The cursor is in row 1, column 17", yes: "The cursor moved back." },
  "text.hts": {
    expected: "The tab lands on the new stop",
    yes: "The tab stop was set.",
    no: "The tab doesn’t land on the new stop",
  },
  "charsets.utf8": {
    sides: {
      // Both pictures can contain the same missing glyph. Only a library reads the characters back.
      app: {
        expected: "Writing both characters together or separately gives the same row",
        yes: "The two rows looked the same.",
        no: "The row looks different when we write the characters separately",
      },
      lib: {
        expected: "é and 世 stand in their cells",
        yes: "The letters showed.",
        no: "é and 世 don’t stand in their cells",
      },
    },
  },
  "cursor.cpl": { expected: "The cursor is in row 4, column 1", yes: "The cursor moved to the row." },
  "cursor.cup-scroll-region": {
    sides: {
      app: { expected: "The cursor is in the row we asked for", yes: "The cursor moved to the row." },
      lib: { expected: "The cursor is in row 5, column 1", yes: "The cursor moved to the row." },
    },
  },
  "cursor.horizontal-absolute": {
    expected: "The cursor is in row 3, column 15",
    yes: "The cursor moved to the column.",
  },
  "cursor.next-line": { expected: "The cursor is in row 4, column 1", yes: "The cursor moved down a row." },
  "cursor.vpa": { expected: "The cursor is in row 10, column 5", yes: "The cursor moved to the row." },
  "editing.decsace": {
    expected: "The style changes only in the chosen area",
    yes: "Both modes changed the right letters.",
    no: "The style also changes outside the chosen area",
  },
  "extensions.clipboard-paste": {
    expected: "The paste arrives between its markers",
    yes: "The paste arrived between the markers.",
    no: "The paste isn’t between its markers",
  },
  "extensions.osc0-icon-title": {
    expected: "The window title is the test text",
    yes: "The title was set.",
    no: "The window title isn’t the test text",
  },
  "extensions.osc2-title": { expected: "The title is recorded", yes: "The title was recorded." },
  "input.button-event-mouse": {
    expected: "Dragging the mouse is reported",
    yes: "A drag report arrived.",
    no: "Dragging the mouse isn’t reported",
  },
  "modes.bracketed-paste": {
    sides: {
      app: {
        expected: "The paste arrives between its markers",
        yes: "The paste arrives between its markers.",
        no: "The paste arrives without markers",
      },
      lib: {
        expected: "The terminal knows bracketed paste (mode 2004)",
        yes: "The terminal knows bracketed paste (mode 2004).",
        no: "The terminal doesn’t know bracketed paste (mode 2004)",
      },
    },
  },
  "modes.insert-replace": {
    expected: "X is inserted before the A",
    yes: "The letter was inserted.",
    no: "X isn’t inserted before the A",
  },
  "modes.mouse-all": {
    sides: {
      app: {
        expected: "Every mouse move is reported",
        yes: "Every mouse move is reported.",
        no: "Not every mouse move is reported",
      },
      lib: {
        expected: "The terminal knows all-motion mouse (mode 1003)",
        yes: "The terminal knows all-motion mouse (mode 1003).",
        no: "The terminal doesn’t know all-motion mouse (mode 1003)",
      },
    },
  },
  "modes.mouse-sgr": {
    sides: {
      app: {
        expected: "The click comes in SGR format",
        yes: "The click comes in SGR format.",
        no: "The click doesn’t come in SGR format",
      },
      lib: {
        expected: "The terminal knows SGR mouse mode (mode 1006)",
        yes: "The terminal knows SGR mouse mode (mode 1006).",
        no: "The terminal doesn’t know SGR mouse mode (mode 1006)",
      },
    },
  },
  "modes.mouse-tracking": {
    sides: {
      app: { expected: "The mouse is reported", yes: "The mouse is reported.", no: "The mouse isn’t reported" },
      lib: {
        expected: "The terminal knows mouse tracking (mode 1000)",
        yes: "The terminal knows mouse tracking (mode 1000).",
        no: "The terminal doesn’t know mouse tracking (mode 1000)",
      },
    },
  },
  "modes.origin": {
    expected: "Position 1;1 is the top of the area",
    yes: "The cursor went to the top of the region.",
    no: "Position 1;1 isn’t the top of the area",
  },
  "scrollback.accumulate": {
    expected: "The scroll history grows",
    yes: "The scrollback grew.",
    no: "The scroll history doesn’t grow",
  },
  "scrollback.scroll-down": {
    expected: "The lines move down",
    yes: "A blank row was inserted above.",
    no: "The lines don’t move down",
  },
  "scrollback.scroll-up": { expected: "The lines move up", yes: "The rows moved up.", no: "The lines don’t move up" },
  "scrollback.total-lines": {
    expected: "The scroll history grows",
    yes: "The history grew.",
    no: "The scroll history doesn’t grow",
  },
  "sgr.bg.256": {
    // An app is seen only on its screen: the color differs from the default and from gray, never which one it is.
    sides: {
      app: {
        expected: "The background has a color of its own, not the default or gray",
        yes: "The background got a color of its own.",
        no: "The background doesn’t get a color of its own",
      },
      lib: {
        expected: "The background has color {n} of the 256 colors",
        yes: "The cell got the color.",
        no: "The background doesn’t have color {n}",
      },
    },
  },
  "sgr.bg.bright": {
    sides: {
      app: {
        expected: "The background isn’t the default or normal red",
        yes: "The background had a color of its own.",
        no: "The background has no color of its own",
      },
      lib: {
        expected: "The cells have the bright backgrounds",
        yes: "The cells got the bright backgrounds.",
        no: "The cells don’t have the bright backgrounds",
      },
    },
  },
  "sgr.bg.default": { expected: "The cell has the default background", yes: "The cell kept the default background." },
  "sgr.bg.standard": {
    // An app is asked for one color; a library for two, and its line names both.
    sides: {
      app: {
        expected: "The background has a color of its own, not the default or green",
        yes: "The background got a color of its own.",
        no: "The background has no color of its own",
      },
      lib: { expected: "The cell has the standard background", yes: "The cell got the color." },
    },
  },
  "sgr.blink": {
    sides: {
      app: { expected: "The text blinks", yes: "The text blinked.", no: "The text doesn’t blink while we watch" },
      lib: {
        expected: "The library marks the text as blinking",
        yes: "The cell was marked as blinking.",
        no: "The library doesn’t mark the text as blinking",
      },
    },
  },
  "sgr.fg.256": {
    // An app is seen only on its screen: the color differs from the default and from gray, never which one it is.
    sides: {
      app: {
        expected: "The text has a color of its own, not the default or gray",
        yes: "The text got a color of its own.",
        no: "The text doesn’t get a color of its own",
      },
      lib: {
        expected: "The text has color {n} of the 256 colors",
        yes: "The cell got the color.",
        no: "The text doesn’t have color {n}",
      },
    },
  },
  "sgr.fg.bright": {
    // An app is asked for one color; a library for two, and its line names both.
    sides: {
      app: {
        expected: "The text color isn’t the default or normal red",
        yes: "The text had a color of its own.",
        no: "The text has no color of its own",
      },
      lib: { expected: "The text has the bright color", yes: "The text got the bright color." },
    },
  },
  "sgr.fg.default": { expected: "The cell has the default text color", yes: "The cell kept the default color." },
  "sgr.fg.standard": {
    // An app is asked for one color; a library for two, and its line names both.
    sides: {
      app: {
        expected: "The text has a color of its own, not the default or green",
        yes: "The text got a color of its own.",
        no: "The text has no color of its own",
      },
      lib: { expected: "The cell has the standard text color", yes: "The cell got the color." },
    },
  },
  "sgr.italic": {
    sides: {
      app: { expected: "The text is italic", yes: "The text was drawn italic." },
      lib: {
        expected: "The library marks the text as italic",
        yes: "The text was marked as italic.",
        no: "The library doesn’t mark the text as italic",
      },
    },
  },
  "text.wide.cjk": {
    expected: "The character is two columns wide",
    yes: "The letter took two columns.",
    no: "The character isn’t two columns wide",
  },
  "text.wide.emoji": {
    expected: "The emoji is two columns wide",
    yes: "The emoji took two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "unicode.east-asian-ambiguous": {
    expected: "The ● is one column wide",
    yes: "The letter took one column.",
    no: "The ● isn’t one column wide",
  },
  // F7 (@cpo/term, repairs-1225-3): the run stored where the cursor stopped — one column past the last — and each side
  // says which one it read.
  "cursor.cup-boundaries": {
    sides: {
      app: {
        expected: "The X is in the last row and column",
        yes: "The cursor stopped at the edges.",
        no: "The X isn’t in the last row and column",
      },
      lib: {
        expected: "The cursor is in the last row and column",
        yes: "The cursor stopped at the edges.",
        no: "The cursor is one column past the last",
      },
    },
  },
  "cursor.hide": { expected: "The cursor is hidden", yes: "The cursor was hidden.", no: "The cursor is still visible" },
  "cursor.position-report": { asked: "the cursor position", yes: "The terminal answered with the position." },
  "device.primary-da": { asked: "its terminal type", yes: "The terminal answered with its terminal type." },
  "device.status-report": {
    expected: "The terminal answers that it’s ready",
    yes: "The terminal answered that it is ready.",
  },
  "editing.delete-chars": {
    expected: "The text moves left by one cell",
    yes: "The cells were deleted.",
    no: "The text doesn’t move left",
  },
  "editing.delete-lines": {
    expected: "The lines move up by one",
    yes: "The row was deleted.",
    no: "The lines don’t move up",
  },
  "editing.insert-chars": {
    expected: "The text moves right by one cell",
    yes: "The blank cell was inserted.",
    no: "The text doesn’t move right",
  },
  "editing.insert-lines": {
    expected: "The lines move down by one",
    yes: "The blank row was inserted.",
    no: "The lines don’t move down",
  },
  "erase.character": {
    expected: "Only the chosen cells are erased",
    yes: "The cells were erased.",
    no: "The chosen cells aren’t erased",
  },
  "extensions.kitty-graphics.display": {
    expected: "The terminal answers that the image arrived",
    yes: "The terminal answered that the image arrived.",
    no: "The terminal answers with an error",
  },
  "extensions.kitty-graphics.unicode-placeholders": {
    expected: "The image shows through the placeholders",
    yes: "The image showed through.",
    no: "The image doesn’t show through the placeholders",
  },
  "sgr.selective-reset.bold": {
    sides: {
      app: { expected: "Bold is removed, italic stays", yes: "Bold was turned off.", no: "Bold is still on" },
      lib: {
        expected: "Bold or faint is off again, the other styles stay",
        yes: "Bold or faint was turned off.",
        no: "Bold is still on",
      },
    },
  },
  "sgr.inverse": {
    sides: {
      app: {
        expected: "The foreground and background colors swap",
        yes: "Colors swapped as expected.",
        no: "The colors didn’t swap",
      },
      lib: {
        expected: "The library marks the cell as reversed",
        yes: "The library marked the cell as reversed.",
        no: "The library doesn’t mark the cell as reversed",
      },
    },
  },
  "sgr.selective-reset.inverse": {
    expected: "Only reverse video is removed",
    yes: "Reverse video was turned off.",
    no: "Reverse video is still on",
  },
  "sgr.selective-reset.underline": {
    expected: "Only underline is removed",
    yes: "Underline was turned off.",
    no: "Underline is still on",
  },
  "text.index": {
    expected: "The cursor moves down one row",
    yes: "The cursor moved down.",
    no: "The cursor stays in its row",
  },
  "text.next-line": {
    expected: "The cursor moves to the start of the next line",
    yes: "The cursor moved to the next line.",
    no: "The cursor stays in its row",
  },
  "text.tbc": {
    expected: "The old tab stops are gone",
    yes: "The tab stopped at the edge.",
    no: "Some old tab stops are still there",
  },
  "erase.ed-scroll-region": {
    expected: "The text at the cursor and below the scroll region is erased, the text above it stays",
    yes: "The text at the cursor and below the scroll region was erased.",
  },
  "erase.line.all": { expected: "The test text is gone from the whole line", yes: "The line was erased." },
  "erase.line.left": {
    expected: "The line is empty up to and including the cursor",
    yes: "The part before the cursor was erased.",
  },
  "erase.line.right": {
    expected: "The test text is gone from the cursor on",
    yes: "The part after the cursor was erased.",
  },
  "erase.screen.all": { expected: "The test text is gone from the screen", yes: "The screen was erased." },
  "erase.screen.below": {
    expected: "The test text is gone from the cursor down",
    yes: "The part below the cursor was erased.",
  },
  "extensions.osc88-silent": {
    expected: "The command prints nothing",
    yes: "Nothing was printed.",
    no: "The command prints something",
  },
  "modes.alt-screen.exit": { expected: "The main screen is back with its text", yes: "The main screen came back." },
  "reset.sgr": { expected: "The text looks plain again", yes: "The styles were reset." },
  "scrollback.decstbm": { expected: "The region scrolls, the rows above it stay", yes: "The region scrolled." },
  "scrollback.decstbm-reset": {
    expected: "The rows outside the old region scroll again",
    yes: "The region was reset.",
    no: "The rows outside the old region don’t scroll again",
  },
  "scrollback.reverse-index": {
    expected: "A blank line at the top; the other lines move down",
    yes: "The screen moved down one line.",
  },
  "scrollback.set-region": {
    expected: "The region scrolls, the rows above it stay",
    yes: "The region scrolled.",
    no: "The region doesn’t scroll",
  },
  "sgr.reset": { expected: "The text looks plain again", yes: "The styles were reset." },
  "text.overwrite": { expected: "The new letter replaces the one under the cursor", yes: "The letter was replaced." },
  "text.reverse-index-scroll": {
    expected: "The region moves down; its top row is blank",
    yes: "The region moved down.",
    no: "The region doesn’t move down",
  },
  "cursor.cud-past-bottom": {
    expected: "The cursor stops on the last row",
    yes: "The cursor stopped on the last row.",
  },
  "cursor.cuu-past-top": { expected: "The cursor stops on the top row", yes: "The cursor stopped on the top row." },
  "cursor.move.absolute": {
    expected: "The cursor is at the row and column we sent",
    yes: "The cursor went to the row and column we sent.",
  },
  "cursor.move.back": { expected: "The cursor moves {n} columns left", yes: "The cursor moved left." },
  "cursor.move.down": { expected: "The cursor moves {n} rows down", yes: "The cursor moved down." },
  "cursor.move.forward": { expected: "The cursor moves {n} columns right", yes: "The cursor moved right." },
  "cursor.move.home": {
    expected: "The cursor is at the top-left corner",
    yes: "The cursor went to the top-left corner.",
  },
  "cursor.move.up": { expected: "The cursor moves {n} rows up", yes: "The cursor moved up." },
  "cursor.save-restore": {
    expected: "The cursor is back where it was saved",
    yes: "The cursor came back to the saved position.",
  },
  "device.env-colorterm": { expected: "COLORTERM is set", yes: "COLORTERM was set." },
  "device.env-kitty": { expected: "KITTY_WINDOW_ID is set", yes: "KITTY_WINDOW_ID was set." },
  "device.env-lc-terminal": { expected: "LC_TERMINAL is set", yes: "LC_TERMINAL was set." },
  "device.env-no-color": {
    expected: "NO_COLOR is set to a non-empty value",
    yes: "NO_COLOR was set to a non-empty value.",
  },
  "device.env-term": { expected: "TERM is set", yes: "TERM was set." },
  "device.env-term-program": { expected: "TERM_PROGRAM is set", yes: "TERM_PROGRAM was set." },
  "device.env-vte-version": { expected: "VTE_VERSION is set", yes: "VTE_VERSION was set." },
  "device.env-wezterm": { expected: "WEZTERM_PANE is set", yes: "WEZTERM_PANE was set." },
  "device.env-wt-session": { expected: "WT_SESSION is set", yes: "WT_SESSION was set." },
  "erase.el-with-attrs": {
    expected: "The erased cells keep the background color",
    yes: "The line was erased in the background color.",
    no: "The erased cells don’t have the background color",
  },
  "extensions.osc7-cwd": {
    sides: {
      app: { expected: "The folder we sent is recorded", yes: "The folder was recorded." },
      lib: { expected: "The folder we sent is recorded", yes: "The folder was recorded." },
    },
  },
  "input.xtest-click": { expected: "A left-button click report arrives", yes: "The left-button report arrived." },
  "input.xtest-key": {
    expected: "Ctrl+E sends the Ctrl+E code",
    yes: "Ctrl+E arrived as its own key.",
    no: "Ctrl+E doesn’t send the Ctrl+E code",
  },
  "input.xtest-wheel": { expected: "A wheel-up report arrives", yes: "The wheel-up report arrived." },
  "modes.application-cursor": {
    sides: {
      app: {
        expected: "The Up key changes its code",
        yes: "The Up key sent the right code in both modes.",
        no: "The Up key doesn’t change its code",
      },
      lib: {
        expected: "The terminal knows application cursor keys (mode 1)",
        yes: "The terminal knows application cursor keys (mode 1).",
        no: "The terminal doesn’t know application cursor keys (mode 1)",
      },
    },
  },
  "modes.auto-wrap": {
    expected: "The extra character starts the next row while auto-wrap is on",
    yes: "The character wrapped to the next row.",
  },
  "reset.ris": {
    sides: {
      app: { expected: "The cursor is back at the top left", yes: "The cursor went back to the top left." },
      lib: { expected: "The text is gone and the cursor is at the top left", yes: "The reset cleared the text." },
    },
  },
  "sgr.bold": {
    sides: {
      app: { expected: "The text is drawn bold", yes: "The text was drawn bold." },
      lib: {
        expected: "The library marks the text as bold",
        yes: "The cell was marked as bold.",
        no: "The library doesn’t mark the text as bold",
      },
    },
  },
  "sgr.selective-reset.italic": {
    expected: "The new text is bold and no longer italic",
    yes: "Italic was turned off and bold stayed.",
  },
  "sgr.underline.single": {
    sides: {
      app: { expected: "The text has one underline", yes: "The text was underlined once." },
      lib: {
        expected: "The library marks the text with one underline",
        yes: "The text was marked with one underline.",
        no: "The library doesn’t mark the text with one underline",
      },
    },
  },
  "text.backspace": {
    sides: {
      app: { expected: "The cursor moves back one cell", yes: "The cursor moved back." },
      lib: { expected: "C replaces B", yes: "C replaced B." },
    },
  },
  "text.basic": {
    sides: {
      app: {
        expected: "The cursor is right after “Hello”",
        yes: "The cursor was right after “Hello”.",
      },
      lib: { expected: "Hello is on the screen", yes: "Hello is on the screen." },
    },
  },
  "text.cr": {
    sides: {
      app: { expected: "The cursor is at the start of the line", yes: "The cursor went back to the start." },
      lib: { expected: "C replaces A", yes: "C replaced A." },
    },
  },
  "text.newline": {
    sides: {
      app: { expected: "The cursor goes to the start of the next row", yes: "The cursor went to the next row." },
      mux: { expected: "The cursor goes to the start of the next row", yes: "The cursor went to the next row." },
      lib: { expected: "B is on the next row", yes: "B went to the next row." },
    },
  },
  "text.tab": { expected: "The tab reaches the stop we set", yes: "The tab reached the stop we set." },
  "text.wrap": {
    expected: "The character past the edge starts the next row",
    yes: "The character wrapped to the next row.",
  },
  "unicode.tab-stops": { expected: "The tab moves to the next stop", yes: "The tab moved to the next stop." },
}

/**
 * The words of a test's older form. A stored result without the newer measurement keeps them, because the newer
 * sentence would claim what that run never measured (#44175, @dev/36 5788d084).
 */
export const OLDER_SENTENCE_ROWS: Readonly<Record<string, TestSentenceEntry>> = {
  "modes.alt-scroll-1007": {
    expected: "The mouse wheel sends an arrow key",
    yes: "The wheel sent an arrow key.",
    no: "The mouse wheel doesn’t send an arrow key",
  },
  // F9 (@cpo/term, repairs-1225-3): the two sentences a failing library run can prove — its alt screen's text stayed on
  // the main grid, or the original screen never came back.
  "scrollback.alt-screen": {
    sides: {
      app: {
        expected: "The old screen comes back",
        yes: "Both screens kept their own text.",
        no: "The old screen doesn’t come back",
      },
      mux: {
        expected: "The old screen comes back",
        yes: "Both screens kept their own text.",
        no: "The old screen doesn’t come back",
      },
      lib: {
        expected: "The old screen comes back",
        yes: "Both screens kept their own text.",
        no: "The second screen’s text stays on the main screen",
      },
    },
  },
}

/** One stored field a fact row needs; `path` names a key the card's stored read exposes. */
export interface FactCondition {
  readonly path: string
  readonly equals?: string | boolean
  readonly oneOf?: readonly string[]
}

/** One row of the twelve rule table: the stored fact, the kind of test it can decide, and the sentence it gives. */
export interface FactRow {
  readonly id: string
  readonly facts: readonly FactCondition[]
  readonly kinds?: readonly ("mode" | "arrival" | "environment")[]
  readonly except?: readonly string[]
  /** When present, the row applies only to these tests (and only where its facts hold). */
  readonly only?: readonly string[]
  /** When present, the row applies only to these subject kinds (app, lib, mux). */
  readonly onlyKind?: readonly string[]
  /** Prefer the test's own `no` sentence over `sentence` when the entry has one (rules 8, 18). */
  readonly preferTestSentence?: boolean
  /** The Expected this failure implies, in the words rule 18 asks for. */
  readonly expected?: string
  /** This fact's Expected replaces the test's own. */
  readonly expectedWins?: boolean
  /** The gray words under the Actual strip. */
  readonly note?: string
  readonly sentence?: string
  readonly useTestSentence?: boolean
  readonly sentenceByTest?: Readonly<Record<string, string>>
}

/** The stored-fact rules, in the order a card reads them. */
export const FACT_ROWS: readonly FactRow[] = [
  {
    // F8 (@cpo/term, repairs-1225-3): a library that keeps no lines once they scroll off says so in its own words, and
    // the Expected says what the check needed rather than a state the run could not read.
    id: "read-no-history",
    facts: [{ path: "read", equals: "no-history" }],
    sentence: "{who} keeps no scroll history",
    expected: "The terminal keeps a scroll history",
    expectedWins: true,
  },
  {
    id: "read-no-tab-stop",
    facts: [{ path: "read", equals: "no-tab-stop" }],
    sentence: "The cursor stays in column 1",
    expected: "The tab goes to the last column",
    expectedWins: true,
  },
  {
    id: "read-same-cells",
    facts: [{ path: "read", equals: "same-cells" }],
    sentence: "The same cells get the style in both modes",
    expected: "DECSACE changes which cells get the style",
    expectedWins: true,
  },
  {
    id: "read-wide-in-one-column",
    facts: [{ path: "read", equals: "wide-in-one-column" }],
    sentence: "世 takes up only one column",
    expected: "世 takes up two columns",
    expectedWins: true,
  },
  {
    id: "read-only-e-acute",
    facts: [{ path: "read", equals: "only-e-acute" }],
    sentence: "Only é stands in its cell",
  },
  {
    id: "read-mode-answer-differs",
    facts: [{ path: "read", equals: "mode-answer-differs" }],
    sentence: "The library answers that it doesn’t know reverse video (mode 5)",
    expected: "The library answers that it knows reverse video (mode 5)",
    expectedWins: true,
  },
  {
    id: "read-text-invisible",
    facts: [{ path: "read", equals: "text-invisible" }],
    sentence: "The background stays; a digit we print below takes its color, so you can’t see it",
  },
  {
    id: "library-unhandled",
    facts: [{ path: "unknown", equals: "library" }],
    sentence: "The library doesn’t handle {command}",
    expected: "The library handles {command}",
    expectedWins: true,
    note: "Reported by the library itself",
  },
  {
    id: "library-hands-on",
    facts: [{ path: "unknown", equals: "library-to-app" }],
    sentence: "The library doesn’t handle {command}. It passes unknown commands on, so an app can handle it itself",
    expected: "The library handles {command}",
    expectedWins: true,
    note: "Reported by the library itself",
  },
  {
    id: "library-takes-handlers",
    facts: [{ path: "unknown", equals: "library-with-handlers" }],
    sentence: "The library doesn’t handle {command}. An app can add its own handler for it",
    expected: "The library handles {command}",
    expectedWins: true,
    note: "Reported by the library itself",
  },
  {
    id: "multiplexer-no-pass",
    facts: [{ path: "unknown", equals: "multiplexer" }],
    sentence: "The multiplexer doesn’t pass the command on",
    expected: "The multiplexer passes the command on",
    expectedWins: true,
  },
  {
    // "Doesn't know", "ignores" and "not yet" were three sentences for one result; the program's own words stand below.
    id: "log-unhandled",
    facts: [{ path: "unknown", oneOf: ["terminal-unknown", "terminal-ignored"] }],
    sentence: "{name} doesn’t handle {osc}",
    expected: "{name} handles {osc}",
    expectedWins: true,
  },
  {
    id: "log-not-implemented",
    facts: [{ path: "notImplemented", equals: true }],
    sentence: "{name} doesn’t handle {command}",
    expected: "{name} handles {command}",
    expectedWins: true,
  },
  {
    id: "silent",
    facts: [{ path: "silent", equals: true }],
    except: ["modes.alt-scroll-1007"],
    sentence: "{who} doesn’t answer",
  },
  {
    id: "nothing-arrived",
    facts: [{ path: "nothingArrived", equals: true }],
    kinds: ["arrival"],
    preferTestSentence: true,
    sentenceByTest: {
      "input.x10-mouse": "The click isn’t reported",
      "input.urxvt-mouse": "The click isn’t reported",
      "modes.utf8-mouse-1005": "The click isn’t reported",
    },
    sentence: "Nothing arrived",
  },
  {
    id: "no-reply",
    facts: [{ path: "codeMuted", equals: "nothing" }],
    except: ["modes.alt-scroll-1007"],
    sentence: "{who} doesn’t answer",
  },
  {
    id: "mode-unknown",
    facts: [{ path: "modeValue", oneOf: ["0"] }],
    sentence: "{who} doesn’t know {plainMode} (mode {mode})",
    expected: "{who} knows {plainMode} (mode {mode})",
    expectedWins: true,
  },
  {
    id: "mode-always-off",
    facts: [{ path: "modeValue", oneOf: ["4"] }],
    sentence: "{modeName} (mode {mode}) is always off",
    expected: "{modeName} (mode {mode}) is on",
    expectedWins: true,
  },
  {
    id: "mode-stays-off",
    facts: [{ path: "modeValue", oneOf: ["2"] }],
    kinds: ["mode"],
    sentence: "{modeName} (mode {mode}) is off",
    expected: "{modeName} (mode {mode}) is on",
    expectedWins: true,
  },
  {
    id: "unchanged",
    facts: [{ path: "unchanged", equals: true }],
    except: [
      "modes.xtsave",
      "modes.xtrestore",
      "modes.xtpushsgr",
      "modes.xtpopsgr",
      "modes.xtpushcolors",
      "modes.xtpopcolors",
      "extensions.osc30001-color-stack-push",
      "extensions.osc30101-color-stack-pop",
    ],
    onlyKind: ["app"],
    preferTestSentence: true,
    sentence: "The screen stays the same",
  },
  {
    id: "stored-width",
    facts: [{ path: "storedWidth" }],
    onlyKind: ["lib"],
    sentence: "The emoji is {widthColumns} wide",
  },
  {
    id: "wide-char-width",
    facts: [{ path: "cursorColumn" }],
    only: ["text.wide.emoji-vs16", "text.wide.emoji-zwj", "unicode.grapheme-cursor"],
    onlyKind: ["app", "mux"],
    sentence: "The emoji is {widthColumns} wide",
  },
  {
    id: "sized-space-no-room",
    facts: [{ path: "cursorColumn", equals: "1" }],
    only: ["extensions.osc66-text-sizing"],
    // F12 (@cpo/term, repairs-1225-3): the mux cards store the same cursor column 1 after the double-size print, and
    // said "The cursor is in row 1, column 1" instead of the sentence the app cards already use.
    onlyKind: ["app", "mux"],
    sentence: "A double-size space takes no columns",
  },
  {
    id: "cursor",
    facts: [{ path: "cursorRow" }],
    except: ["cursor.reverse-wrap", "text.combining", "unicode.wrap-boundary"],
    sentence: "The cursor is in row {row}, column {column}",
  },
  {
    id: "outer-token",
    facts: [{ path: "outerToken", equals: true }],
    kinds: ["environment"],
    sentence: "The token belongs to the outer terminal",
  },
  {
    id: "invalid-token",
    facts: [{ path: "withheld", equals: true }],
    kinds: ["environment"],
    useTestSentence: true,
    sentenceByTest: { "extensions.osc7577-token": "The token isn’t valid" },
    sentence: "The token isn’t valid",
  },
]

/** How a test's card speaks: a mode question, an arrival, or an environment read. First pattern that matches wins. */
export const KIND_ROWS: readonly { readonly pattern: string; readonly kind: "mode" | "arrival" | "environment" }[] = [
  {
    pattern:
      "^(?:device\\.decrpm|modes\\.(?:decsclm|color-scheme-reporting|synchronized-output)|extensions\\.osc5522-clipboard)$",
    kind: "mode",
  },
  { pattern: "^extensions\\.kitty-keyboard(?:$|\\.)", kind: "mode" },
  { pattern: "^input\\.", kind: "arrival" },
  { pattern: "^modes\\.(?:mouse|bracketed-paste|focus-tracking|utf8-mouse)", kind: "arrival" },
  {
    pattern:
      "^(?:extensions\\.(?:osc99-kitty-notify|osc777-notify|notifications|clipboard-paste|osc52-clipboard|kitty-click-events))$",
    kind: "arrival",
  },
  { pattern: "^(?:extensions\\.osc7577-token|device\\.env-kitty|device\\.term-features)$", kind: "environment" },
]

/** What a test that asks a question expects when no answer came: "The terminal answers with the original color". */
export const UNANSWERED_ROWS: Readonly<Record<string, string>> = {
  "extensions.osc104-reset-palette": "answers with the original color",
  "extensions.osc110-reset-fg": "answers with the original color",
  "extensions.osc111-reset-bg": "answers with the original color",
  "extensions.osc112-reset-cursor": "answers with the original color",
  "extensions.osc113-reset-pointer-fg": "answers with the original color",
  "extensions.osc114-reset-pointer-bg": "answers with the original color",
  "extensions.osc117-reset-highlight-bg": "answers with the original color",
  "extensions.osc119-reset-highlight-fg": "answers with the original color",
  "extensions.osc30001-color-stack-push": "answers with the saved color",
  "extensions.osc30101-color-stack-pop": "answers with the saved color",
  "modes.xtpushcolors": "answers with the saved color",
  "modes.xtpopcolors": "answers with the saved color",
  "extensions.kitty-graphics": "answers that the image arrived",
  "extensions.kitty-graphics.transmit": "answers that the image arrived",
  "extensions.kitty-graphics.display": "answers that the image arrived",
  // D4 (@cpo/term, repairs-1225-2 part D, 25 Dec): the test asks one question (`ESC [ ? u`), so its expected answer is
  // that the terminal knows the protocol at all — the flags value is the terminal's own answer, never something the
  // test can name ahead.
  "extensions.kitty-keyboard": "knows the Kitty keyboard protocol",
  "extensions.kitty-keyboard.disambiguate": "knows the Kitty keyboard protocol",
  "extensions.kitty-keyboard.report-events": "knows the Kitty keyboard protocol",
  "extensions.kitty-keyboard.report-alternate": "knows the Kitty keyboard protocol",
  "extensions.kitty-keyboard.report-all-keys": "knows the Kitty keyboard protocol",
  "extensions.kitty-keyboard.report-text": "knows the Kitty keyboard protocol",
  "input.csi-u": "answers with its keyboard flags",
  "modes.altscreen-1048": "answers with the cursor position",
  "extensions.sixel-da1": "answers with its terminal ID",
  "extensions.osc52-clipboard": "answers with the test text",
  "extensions.osc5-special-color": "answers with the special color",
}

/** The command a library says it doesn't handle, where the feature's own sequence gives no short name. */
export const COMMAND_NAMES: Readonly<Record<string, string>> = {
  // The library was asked for one of the eight colors, and its report names that one.
  "sgr.fg.standard": "SGR 31",
  "sgr.bg.standard": "SGR 41",
  "sgr.fg.bright": "SGR 91",
  "sgr.bg.bright": "SGR 101",
  "device.decrpm": "CSI ? 7 $ p",
  "device.xtreportcolors": "CSI # R",
  "editing.decrqcra": "checksum requests (DECRQCRA)",
  "editing.decsace": "DECSACE",
  "extensions.kitty-keyboard": "CSI > 1 u",
  "extensions.sixel-geometry-report": "XTSMGRAPHICS",
  "modes.decsscls": "DECSSCLS",
  "modes.xtrestore": "XTRESTORE",
  "modes.xtsave": "XTSAVE",
  "extensions.osc5522-clipboard": "mode 5522",
  "input.xtest-click": "this mouse mode",
  "input.xtest-wheel": "this mouse mode",
  "extensions.kitty-graphics": "Kitty graphics commands",
  "extensions.kitty-graphics.transmit": "Kitty graphics commands",
  "extensions.kitty-graphics.display": "Kitty graphics commands",
}
