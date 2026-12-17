/**
 * The words a card shows for a measured test: @cpo/term's rule-11/12 table (45920/sentences-rule-12.md), the older
 * per-test sentences, and the fact rows the card picker walks. Data only: no imports, no logic.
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
  "device.xtwinops-20": { asked: "the icon label" },
  "device.xtwinops-21": {
    asked: "the window title",
    expected: "An answer with our window title",
    no: "The answer isn’t our window title",
  },
  "device.xtgetxres": {
    asked: "the resource value",
    expected: "An answer with the resource value",
    no: "The answer isn’t the resource value",
  },
  "device.xtreportcolors": { asked: "the color stack" },
  "editing.decrqcra": {
    asked: "the checksum",
    expected: "An answer with the right checksum",
    no: "The checksum isn’t right",
  },
  "extensions.osc5-special-color": {
    expected: "The bold text gets the special color",
    yes: "The bold text got the special color.",
    no: "The bold text kept its default color",
  },
  "extensions.osc701-locale": { asked: "the locale" },
  "extensions.osc702-version": { asked: "its version" },
  "extensions.osc776-cell-size": { asked: "the cell size" },
  "extensions.osc7770-font-size": { asked: "the font size" },
  "extensions.osc7777-font-window-size": { asked: "the window size" },
  "extensions.osc1337-capabilities": { asked: "its capabilities" },
  "editing.deccra": {
    expected: "The area is copied to a new place",
    yes: "The block was copied.",
    no: "The copy isn’t in the new place",
  },
  "editing.decera": {
    expected: "Only the letters beside the area stay",
    yes: "The area was erased.",
    no: "It didn’t erase just the area",
  },
  "editing.decfra": {
    expected: "The area is filled",
    yes: "The area was filled with X.",
    no: "The area isn’t filled",
  },
  "editing.decrara": {
    expected: "The style changes in the area",
    yes: "The reverse video was cleared in the area.",
    no: "The style in the area isn’t the new one",
  },
  "editing.decsera": {
    expected: "Only the protected text stays",
    yes: "Only the unprotected letters were erased.",
    no: "It didn’t erase just the unprotected text",
  },
  "extensions.osc66-text-sizing": {
    expected: "Each sized space is two columns wide",
    yes: "The cursor moved as expected.",
    no: "The sized spaces aren’t two columns wide",
  },
  "modes.xtpopsgr": {
    expected: "The saved style is back",
    yes: "The saved style came back.",
    no: "The saved style isn’t back",
  },
  "modes.xtpushsgr": {
    expected: "The saved style is back",
    yes: "The saved style came back.",
    no: "The saved style isn’t back",
  },
  "extensions.osc1337-cellsize": { asked: "the cell size" },
  "extensions.sixel-geometry-report": {
    asked: "the image’s size",
    expected: "An answer with the image’s size",
    no: "The answer isn’t the image’s size",
  },
  "editing.deccara": {
    expected: "The style changes in the area",
    yes: "The style was changed in the area.",
    no: "The style in the area isn’t the new one",
  },
  "extensions.osc99-kitty-notify": { asked: "its notification support" },
  "modes.deccolm": {
    expected: "80 columns, then 132, then 80 again",
    yes: "The terminal reported the new width each time.",
    no: "The width doesn’t go to 132 and back",
  },
  "editing.sr": {
    expected: "The text moves two columns right",
    yes: "The line was shifted right.",
    no: "The text didn’t move two columns right",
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
    expected: "The ID lists Sixel",
    yes: "The terminal’s ID listed Sixel.",
    no: "The ID doesn’t list Sixel",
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
    no: "The text didn’t move two columns left",
  },
  "extensions.osc21-kitty-color": { asked: "the text color" },
  "device.tertiary-da": { asked: "the terminal’s unit ID" },
  "extensions.osc17-highlight-bg": { asked: "the highlight background color" },
  "extensions.osc19-highlight-fg": { asked: "the highlight text color" },
  "extensions.osc7501-query": { asked: "the program status" },
  "modes.decsscls": {
    expected: "The scroll gets slower",
    yes: "The scroll slowed down.",
    no: "The scroll doesn’t get slower",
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
  "extensions.osc5522-clipboard": { asked: "its clipboard support", no: "It didn’t recognize the protocol" },
  "modes.xtrestore": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "erase.selective": {
    expected: "Only the protected text stays",
    yes: "Only the unprotected cells were erased.",
    no: "It didn’t erase just the unprotected text",
  },
  "modes.xtsave": {
    expected: "The saved mode is back",
    yes: "The saved mode came back.",
    no: "The saved mode isn’t back",
  },
  "device.dsr-996-color-scheme": { asked: "the color scheme" },
  "extensions.osc7577-token": {
    expected: "The token is set",
    yes: "The token was in the environment.",
    no: "The token isn’t set",
  },
  "modes.decsclm": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "modes.left-right-margin": {
    expected: "The text wraps at the right margin",
    yes: "Only the columns between the margins moved.",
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
        expected: "The image was accepted",
        yes: "The terminal accepted the image.",
        no: "The query wasn’t acknowledged",
      },
      lib: { expected: "The image is accepted", yes: "The image was accepted.", no: "The image isn’t accepted" },
    },
  },
  "modes.color-scheme-reporting": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "device.xtgettcap": { asked: "the capability’s value", yes: "The terminal answered with the value." },
  "extensions.osc720-scroll-up": {
    expected: "The view moves up into the history",
    yes: "The view moved up.",
    no: "The view doesn’t move up",
  },
  "extensions.sixel": { expected: "The image is on screen", yes: "The image was drawn." },
  "input.urxvt-mouse": {
    expected: "The click in urxvt’s format",
    yes: "The mouse report came in urxvt’s form.",
    no: "The click came in another format",
  },
  "text.wide.emoji-vs16": {
    expected: "The emoji is two columns wide",
    yes: "The cursor moved two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "device.xtwinops-16": { asked: "the cell size in pixels", yes: "The terminal answered with the cell size." },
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
    expected: "The clipboard holds the test text",
    yes: "The terminal answered with the text.",
    no: "The clipboard doesn’t hold the test text",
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
        no: "The properties weren’t recorded",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "modes.altscreen-1047": {
    expected: "An empty second screen",
    yes: "The alternate screen was shown.",
    no: "There’s no empty second screen",
  },
  "extensions.kitty-graphics.transmit": { expected: "The image was accepted", yes: "The terminal accepted the image." },
  "extensions.kitty-keyboard.report-all-keys": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-alternate": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-events": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "extensions.kitty-keyboard.report-text": {
    asked: "the keyboard flags",
    expected: "An answer that this setting is on",
    no: "This setting isn’t on",
  },
  "modes.reverse-video": {
    expected: "Text and background colors are swapped on the whole screen",
    yes: "The colors were swapped.",
    no: "The mode isn’t set",
  },
  "reset.soft": {
    expected: "The mode is off after the reset",
    yes: "The reset turned the mode off.",
    no: "The mode is still on after the reset",
  },
  "sgr.overline": {
    expected: "A line above the text",
    yes: "The line was drawn above the text.",
    no: "No line above the text",
  },
  "sgr.underline.double": {
    expected: "A double line under the text",
    yes: "The double underline was drawn.",
    no: "No double line under the text",
  },
  "cursor.reverse-wrap": {
    expected: "The cursor is at the end of the row above",
    yes: "The cursor moved to the row above.",
    no: "The backspace didn’t reverse the wrap",
  },
  "device.xtversion": {
    asked: "the terminal’s name and version",
    yes: "The terminal answered with its name and version.",
  },
  "extensions.kitty-keyboard": { asked: "the keyboard flags" },
  "extensions.kitty-keyboard.disambiguate": { asked: "the keyboard flags" },
  "extensions.osc52-read": { asked: "the text that was written", yes: "The terminal answered with the text." },
  "extensions.osc633-a": {
    sides: {
      app: {
        expected: "The prompt start is marked",
        yes: "The prompt start was marked.",
        no: "No prompt start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-b": {
    sides: {
      app: { expected: "The prompt end is marked", yes: "The prompt end was marked.", no: "No command start arrived" },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-c": {
    sides: {
      app: {
        expected: "The start of running is marked",
        yes: "The start of running was marked.",
        no: "No output start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc633-d": {
    sides: {
      app: {
        expected: "The end of the command is marked",
        yes: "The end of the command was marked.",
        no: "No command end arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "device.decrqss": { asked: "the current setting", yes: "The terminal answered with the setting." },
  "extensions.osc-633-vscode": { expected: "The shell mark is set", yes: "The shell mark was set." },
  "extensions.osc12-cursor-color": { asked: "the cursor color" },
  "extensions.osc4-palette": { asked: "the palette color" },
  "input.csi-u": {
    expected: "Ctrl+I sends its own code",
    yes: "Ctrl+I arrived as its own key.",
    no: "Ctrl+I still arrives as Tab",
  },
  "input.x10-mouse": {
    expected: "The click in the old format",
    yes: "The mouse report arrived.",
    no: "The click came in another format",
  },
  "modes.altscreen-47": {
    expected: "The second screen appears",
    yes: "The alternate screen was shown.",
    no: "The second screen doesn’t appear",
  },
  "device.xtwinops-14": { asked: "the text area in pixels", yes: "The terminal answered with the text area." },
  "extensions.iterm2-images": { expected: "The image is on screen", yes: "The image was drawn." },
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
        expected: "The prompt start is marked",
        yes: "The prompt start was marked.",
        no: "No prompt start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc22-pointer": { expected: "The pointer has the chosen shape", yes: "The pointer shape changed." },
  "extensions.osc633-e": {
    sides: {
      app: { expected: "The command line is set", yes: "The command line was set." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "input.pixel-mouse": {
    expected: "The mouse position in pixels",
    yes: "The mouse report came in pixels.",
    no: "The mouse position isn’t in pixels",
  },
  "modes.alt-scroll-1007": { expected: "An arrow key from the wheel", yes: "The wheel sent an arrow key." },
  "sgr.underline.dashed": {
    expected: "A dashed line under the text",
    yes: "The dashed underline was drawn.",
    no: "No dashed line under the text",
  },
  "sgr.underline.dotted": {
    expected: "A dotted line under the text",
    yes: "The dotted underline was drawn.",
    no: "No dotted line under the text",
  },
  "text.wide.emoji-flags": {
    expected: "The emoji is two columns wide",
    yes: "The flag took two columns.",
    no: "The emoji isn’t two columns wide",
  },
  "cursor.shape": {
    expected: "The cursor has the chosen shape",
    yes: "The cursor changed its shape.",
    no: "The cursor has another shape",
  },
  "device.decrpm": {
    asked: "the mode’s state",
    expected: "An answer about the mode",
    yes: "The terminal answered about the mode.",
  },
  "extensions.font-ligatures": { expected: "The letters join into one glyph", yes: "The letters were joined." },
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
    expected: "The key sends its own code",
    yes: "A modified key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "modes.synchronized-output": {
    expected: "An answer that names the mode as set",
    yes: "The terminal answered that the mode is set.",
    no: "The mode isn’t set",
  },
  "sgr.underline-color-reset": {
    expected: "The line has its default color again",
    yes: "The underline color went back to default.",
    no: "The line doesn’t have its default color",
  },
  "sgr.underline.curly": {
    expected: "A curly line under the text",
    yes: "The curly underline was drawn.",
    no: "No curly line under the text",
  },
  "extensions.osc1-icon": {
    expected: "Only the icon name changes",
    yes: "The icon name was changed.",
    no: "The icon name didn’t change on its own",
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
  "extensions.osc555-flash": { expected: "The screen flashes", yes: "The screen flashed." },
  "extensions.osc666-termprop": { expected: "The property is set", yes: "The property was set." },
  "extensions.osc710-font-normal": { expected: "The normal font is chosen", yes: "The normal font was chosen." },
  "extensions.osc777-notify": { expected: "A notification arrives", yes: "A notification arrived." },
  "modes.utf8-mouse-1005": {
    expected: "The click in UTF-8 format",
    yes: "The mode was turned on.",
    no: "The click came in another format",
  },
  "sgr.hidden": {
    sides: {
      app: { expected: "The text is invisible", yes: "The text was hidden.", no: "The text is still visible" },
      lib: {
        expected: "The cell is marked as hidden",
        yes: "The cell was marked as hidden.",
        no: "The cell isn’t marked as hidden",
      },
    },
  },
  "unicode.wrap-boundary": {
    expected: "The wide character moves to the next row",
    yes: "The character wrapped.",
    no: "It doesn’t move to the next row as a whole",
  },
  "cursor.ansi-restore": {
    expected: "The cursor is back where it was saved",
    yes: "The cursor came back to the saved position.",
  },
  "cursor.ansi-save": {
    expected: "The cursor is back where it was saved",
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
        no: "No command start arrived",
      },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "sgr.strikethrough": {
    expected: "A line through the text",
    yes: "The line was drawn through the text.",
    no: "No line through the text",
  },
  "sgr.underline-color-rgb": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the chosen color.",
    no: "The line doesn’t have the chosen color",
  },
  "sgr.underline.color": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the chosen color.",
    no: "The line doesn’t have the chosen color",
  },
  "text.cht": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the column." },
  "device.xtwinops-18": { asked: "the window size in cells", yes: "The terminal answered with the window size." },
  "editing.repeat-char": {
    expected: "The letter is repeated",
    yes: "The character was repeated.",
    no: "The letter isn’t repeated as asked",
  },
  "erase.screen.above": {
    expected: "Only the lines above the cursor are gone",
    yes: "The lines above were erased.",
    no: "It didn’t erase just the lines above",
  },
  "erase.screen.scrollback": {
    expected: "The scroll history is empty",
    yes: "The scrollback was erased.",
    no: "The scroll history isn’t empty",
  },
  "extensions.notifications": { expected: "A notification arrives", yes: "A notification arrived." },
  "extensions.osc133-a": {
    sides: {
      app: { expected: "The prompt start is marked", yes: "The prompt start was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc133-c": {
    sides: {
      app: { expected: "The start of running is marked", yes: "The start of running was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc133-d": {
    sides: {
      app: { expected: "The end of the command is marked", yes: "The end of the command was marked." },
      lib: { expected: "The mark is stored", yes: "The mark was stored.", no: "The mark isn’t stored correctly" },
    },
  },
  "extensions.osc7577-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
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
      lib: { expected: "The + key sends its own code", yes: "The keypad key report arrived." },
    },
  },
  "sgr.underline-color-indexed": {
    expected: "The line has the chosen color",
    yes: "The underline was drawn in the indexed color.",
    no: "The line doesn’t have the chosen color",
  },
  "text.combining": {
    expected: "The accent joins the letter",
    yes: "The accent joined the letter.",
    no: "The accent doesn’t join the letter",
  },
  "charsets.dec-line-drawing": {
    expected: "The letters become line characters",
    yes: "The letters became lines.",
    no: "The letters don’t become line characters",
  },
  "charsets.dec-special": {
    expected: "The letters become line characters",
    yes: "The letters became symbols.",
    no: "The letters don’t become line characters",
  },
  "charsets.g0-g1-switching": {
    expected: "The letters become line characters",
    yes: "The glyphs switched.",
    no: "The letters don’t become line characters",
  },
  "cursor.hpa": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the column." },
  "device.secondary-da": { asked: "the terminal’s type and version" },
  "extensions.kitty-graphics.animation": { expected: "The frames play in order", yes: "The frames played." },
  "extensions.osc7501-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
  },
  "extensions.truecolor": {
    expected: "Both cells have the text color",
    yes: "Both cells got the color.",
    no: "Not both cells have the text color",
  },
  "input.modify-other-keys": {
    expected: "The key sends its own code",
    yes: "A modified key report arrived.",
    no: "The key doesn’t send its own code",
  },
  "modes.alt-screen.enter": {
    expected: "An empty second screen",
    yes: "The alternate screen was shown.",
    no: "There’s no empty second screen",
  },
  "modes.focus-tracking": {
    expected: "Losing and gaining focus are reported",
    yes: "Both focus reports arrived.",
    no: "Losing and gaining focus aren’t both reported",
  },
  "reset.decaln": {
    sides: {
      app: {
        expected: "The whole screen is filled with E",
        yes: "The screen was filled with E.",
        no: "The cell didn’t become E",
      },
      lib: {
        expected: "The first cell shows an E",
        yes: "The first cell showed an E.",
        no: "The first cell doesn’t show an E",
      },
    },
  },
  "scrollback.alt-screen": {
    expected: "The old screen comes back",
    yes: "Both screens kept their own text.",
    no: "The old screen doesn’t come back",
  },
  "scrollback.viewport-hold-output": {
    expected: "The view stays in place",
    yes: "The view stayed.",
    no: "The view doesn’t stay in place",
  },
  "sgr.bg.truecolor": {
    expected: "Both cells have the background color",
    yes: "Both cells got the color.",
    no: "Not both cells have the background color",
  },
  "sgr.faint": {
    sides: {
      app: { expected: "The text is dimmer", yes: "The text was drawn dimmer.", no: "The text isn’t dimmer" },
      lib: { expected: "The cell is faint", yes: "The cell was drawn faint.", no: "The cell isn’t faint" },
    },
  },
  "sgr.fg.truecolor": {
    expected: "Both cells have the text color",
    yes: "Both cells got the color.",
    no: "Not both cells have the text color",
  },
  "text.cbt": { expected: "The cursor is in the column we asked for", yes: "The cursor moved back." },
  "text.hts": {
    expected: "The tab lands on the new stop",
    yes: "The tab stop was set.",
    no: "The tab doesn’t land on the new stop",
  },
  "charsets.utf8": {
    expected: "é and 世 arrive as characters",
    yes: "The letters showed.",
    no: "é and 世 don’t both arrive as characters",
  },
  "cursor.cpl": { expected: "The cursor is in the column we asked for", yes: "The cursor moved to the row." },
  "cursor.cup-scroll-region": {
    expected: "The cursor is in the row we asked for",
    yes: "The cursor moved to the row.",
  },
  "cursor.horizontal-absolute": {
    expected: "The cursor is in the column we asked for",
    yes: "The cursor moved to the column.",
  },
  "cursor.next-line": { expected: "The cursor is on the next row", yes: "The cursor moved down a row." },
  "cursor.vpa": { expected: "The cursor is in the row we asked for", yes: "The cursor moved to the row." },
  "editing.decsace": {
    expected: "The style changes only in the chosen area",
    yes: "Both modes changed the right letters.",
    no: "The style didn’t change in just that area",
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
  "modes.bracketed-paste": { expected: "Bracketed paste is on", yes: "The mode was turned on." },
  "modes.insert-replace": {
    expected: "X is inserted before the A",
    yes: "The letter was inserted.",
    no: "X isn’t inserted before the A",
  },
  "modes.mouse-all": { expected: "All-motion mouse is on", yes: "The mode was turned on." },
  "modes.mouse-sgr": { expected: "SGR mouse mode is on", yes: "The mode was turned on." },
  "modes.mouse-tracking": { expected: "Mouse tracking is on", yes: "The mode was turned on." },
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
    no: "The lines didn’t move down as asked",
  },
  "scrollback.scroll-up": {
    expected: "The lines move up",
    yes: "The rows moved up.",
    no: "The lines didn’t move up as asked",
  },
  "scrollback.total-lines": {
    expected: "The scroll history grows",
    yes: "The history grew.",
    no: "The scroll history doesn’t grow",
  },
  "sgr.bg.256": { expected: "The cell has the 256-color background", yes: "The cell got the color." },
  "sgr.bg.bright": {
    expected: "The background is bright red",
    yes: "The background was bright red.",
    no: "The background isn’t bright red",
  },
  "sgr.bg.default": { expected: "The cell has the default background", yes: "The cell kept the default background." },
  "sgr.bg.standard": { expected: "The cell has the standard background", yes: "The cell got the color." },
  "sgr.blink": { expected: "The text blinks", yes: "The text blinked." },
  "sgr.fg.256": { expected: "The cell has the 256-color text", yes: "The cell got the color." },
  "sgr.fg.bright": { expected: "The text has the bright color", yes: "The text got the bright color." },
  "sgr.fg.default": { expected: "The cell has the default text color", yes: "The cell kept the default color." },
  "sgr.fg.standard": { expected: "The cell has the standard text color", yes: "The cell got the color." },
  "sgr.italic": { expected: "The text is italic", yes: "The text was drawn italic." },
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
  "cursor.cup-boundaries": {
    expected: "The X is in the last row and column",
    yes: "The cursor stopped at the edges.",
    no: "The X isn’t in the last row and column",
  },
  "cursor.hide": {
    expected: "The cursor is hidden",
    yes: "The cursor was hidden.",
    no: "The cursor is still visible",
  },
  "cursor.position-report": { asked: "the cursor position", yes: "The terminal answered with the position." },
  "device.primary-da": { asked: "the terminal’s options", yes: "The terminal answered with its options." },
  "device.status-report": {
    expected: "An answer that the terminal is ready",
    yes: "The terminal answered that it is ready.",
  },
  "editing.delete-chars": {
    expected: "The text moves left by one cell",
    yes: "The cells were deleted.",
    no: "The text didn’t move left by one cell",
  },
  "editing.delete-lines": {
    expected: "The lines move up by one",
    yes: "The row was deleted.",
    no: "The lines didn’t move up by one",
  },
  "editing.insert-chars": {
    expected: "The text moves right by one cell",
    yes: "The blank cell was inserted.",
    no: "The text didn’t move right by one cell",
  },
  "editing.insert-lines": {
    expected: "The lines move down by one",
    yes: "The blank row was inserted.",
    no: "The lines didn’t move down by one",
  },
  "erase.character": {
    expected: "Only the chosen cells are erased",
    yes: "The cells were erased.",
    no: "It didn’t erase just the chosen cells",
  },
  "extensions.kitty-graphics.display": { expected: "The image was placed", yes: "The terminal placed the image." },
  "extensions.kitty-graphics.unicode-placeholders": {
    expected: "The image shows through the placeholders",
    yes: "The image showed through.",
  },
  "sgr.selective-reset.bold": {
    expected: "Only bold is removed",
    yes: "Bold was turned off.",
    no: "It didn’t remove only bold",
  },
  "sgr.inverse": {
    expected: "The foreground and background colors swap",
    yes: "Colors swapped as expected.",
    no: "The colors didn’t swap",
  },
  "sgr.selective-reset.inverse": {
    expected: "Only reverse video is removed",
    yes: "Reverse video was turned off.",
    no: "It didn’t remove only reverse video",
  },
  "sgr.selective-reset.underline": {
    expected: "Only underline is removed",
    yes: "Underline was turned off.",
    no: "It didn’t remove only underline",
  },
  "text.index": { expected: "The cursor moves down one row", yes: "The cursor moved down." },
  "text.next-line": {
    expected: "The cursor moves to the start of the next line",
    yes: "The cursor moved to the next line.",
  },
  "text.tbc": {
    expected: "The old tab stops are gone",
    yes: "The tab stopped at the edge.",
    no: "The old tab stops aren’t all gone",
  },
  "erase.ed-scroll-region": {
    expected: "Only the cells inside the scroll region are erased",
    yes: "Only the region was erased.",
  },
  "erase.line.all": { expected: "The whole line is empty", yes: "The line was erased." },
  "erase.line.left": { expected: "The line is empty up to the cursor", yes: "The part before the cursor was erased." },
  "erase.line.right": { expected: "The line is empty after the cursor", yes: "The part after the cursor was erased." },
  "erase.screen.all": { expected: "The whole screen is empty", yes: "The screen was erased." },
  "erase.screen.below": {
    expected: "The screen is empty from the cursor down",
    yes: "The part below the cursor was erased.",
  },
  "extensions.osc88-silent": {
    expected: "Nothing appears on the screen",
    yes: "Nothing was printed.",
    no: "Something appears on the screen",
  },
  "modes.alt-screen.exit": { expected: "The main screen is back with its text", yes: "The main screen came back." },
  "reset.sgr": { expected: "The text looks plain again", yes: "The styles were reset." },
  "scrollback.decstbm": { expected: "Only the rows inside the region scroll", yes: "The region scrolled." },
  "scrollback.decstbm-reset": {
    expected: "The whole screen scrolls again",
    yes: "The region was reset.",
    no: "The whole screen doesn’t scroll again",
  },
  "scrollback.reverse-index": {
    expected: "A blank line at the top; the other lines move down",
    yes: "The screen moved down one line.",
  },
  "scrollback.set-region": { expected: "Only the rows inside the region scroll", yes: "The region scrolled." },
  "sgr.reset": { expected: "The text looks plain again", yes: "The styles were reset." },
  "text.overwrite": { expected: "The new letter replaces the one under the cursor", yes: "The letter was replaced." },
  "text.reverse-index-scroll": {
    expected: "The region moves down; a blank line appears at the top",
    yes: "The region moved down.",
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
  "cursor.move.back": {
    expected: "The cursor is as many cells further left as we asked",
    yes: "The cursor moved left.",
  },
  "cursor.move.down": {
    expected: "The cursor is as many cells further down as we asked",
    yes: "The cursor moved down.",
  },
  "cursor.move.forward": {
    expected: "The cursor is as many cells further right as we asked",
    yes: "The cursor moved right.",
  },
  "cursor.move.home": {
    expected: "The cursor is at the top-left corner",
    yes: "The cursor went to the top-left corner.",
  },
  "cursor.move.up": { expected: "The cursor is as many cells further up as we asked", yes: "The cursor moved up." },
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
  },
  "extensions.osc7-cwd": {
    sides: {
      app: { expected: "The window title shows the folder we sent", yes: "The title showed the folder." },
      lib: { expected: "The folder we sent is recorded", yes: "The folder was recorded." },
    },
  },
  "input.xtest-click": { expected: "A left-button click report arrives", yes: "The left-button report arrived." },
  "input.xtest-key": {
    expected: "Ctrl+E arrives as its own key, not as a letter",
    yes: "Ctrl+E arrived as its own key.",
    no: "The plain key arrived instead",
  },
  "input.xtest-wheel": { expected: "A wheel-up report arrives", yes: "The wheel-up report arrived." },
  "modes.application-cursor": {
    sides: {
      app: {
        expected: "The Up key changes its code",
        yes: "The Up key sent the right code in both modes.",
        no: "The Up key doesn’t change its code",
      },
      lib: { expected: "The mode is on", yes: "The mode was turned on.", no: "The mode isn’t on" },
    },
  },
  "modes.auto-wrap": {
    expected: "The extra character starts the next row while auto-wrap is on",
    yes: "The character wrapped to the next row.",
  },
  "reset.method": {
    expected: "The text is gone and the cursor is at the top left",
    yes: "The reset cleared the text and left the cursor at the top left.",
  },
  "reset.ris": {
    sides: {
      app: { expected: "The cursor is back at the top left", yes: "The cursor went back to the top left." },
      lib: { expected: "The text is gone and the cursor is at the top left", yes: "The reset cleared the text." },
    },
  },
  "sgr.bold": { expected: "The text is drawn bold", yes: "The text was drawn bold." },
  "sgr.selective-reset.italic": {
    expected: "The new text is bold and no longer italic",
    yes: "Italic was turned off and bold stayed.",
  },
  "sgr.underline.single": { expected: "The text has one underline", yes: "The text was underlined once." },
  "text.backspace": {
    sides: {
      app: { expected: "The cursor moves back one cell", yes: "The cursor moved back." },
      lib: { expected: "C replaces B", yes: "C replaced B." },
    },
  },
  "text.basic": {
    expected: "Hello is on the screen and the cursor is after it",
    yes: "Hello was drawn and the cursor followed it.",
  },
  "text.cr": {
    sides: {
      app: { expected: "The cursor is at the start of the line", yes: "The cursor went back to the start." },
      lib: { expected: "C replaces A", yes: "C replaced A." },
    },
  },
  "text.newline": { expected: "B is on the next row", yes: "B went to the next row." },
  "text.tab": { expected: "The tab reaches the stop we set", yes: "The tab reached the stop we set." },
  "text.wrap": {
    expected: "The character past the edge starts the next row",
    yes: "The character wrapped to the next row.",
  },
  "unicode.tab-stops": { expected: "B lands on the tab stop we set", yes: "B landed on the tab stop." },
}

/** The tests whose Expected and Actual come from @cpo/term's rule-11/12 table, library cards included. */
export const RULE12_TESTS: ReadonlySet<string> = new Set([
  "charsets.dec-line-drawing",
  "charsets.dec-special",
  "charsets.g0-g1-switching",
  "cursor.hide",
  "cursor.shape",
  "device.term-features",
  "device.xtgetxres",
  "device.xtwinops-21",
  "device.xtwinops-22",
  "device.xtwinops-23",
  "editing.deccara",
  "editing.deccra",
  "editing.decdc",
  "editing.decera",
  "editing.decfra",
  "editing.decic",
  "editing.decrara",
  "editing.decrqcra",
  "editing.decsace",
  "editing.decsera",
  "editing.delete-chars",
  "editing.delete-lines",
  "editing.insert-chars",
  "editing.insert-lines",
  "editing.repeat-char",
  "editing.sl",
  "editing.sr",
  "erase.character",
  "erase.screen.above",
  "erase.screen.scrollback",
  "erase.selective",
  "extensions.clipboard-paste",
  "extensions.kitty-graphics",
  "extensions.kitty-keyboard.report-all-keys",
  "extensions.kitty-keyboard.report-alternate",
  "extensions.kitty-keyboard.report-events",
  "extensions.kitty-keyboard.report-text",
  "extensions.osc0-icon-title",
  "extensions.osc1-icon",
  "extensions.osc104-reset-palette",
  "extensions.osc111-reset-bg",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
  "extensions.osc52-clipboard",
  "extensions.osc52-write",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc633-p",
  "extensions.osc66-text-sizing",
  "extensions.osc720-scroll-up",
  "extensions.osc7501-silent",
  "extensions.osc7577-silent",
  "extensions.osc7577-token",
  "extensions.osc88-silent",
  "extensions.reflow",
  "extensions.sixel-da1",
  "extensions.sixel-geometry-report",
  "extensions.truecolor",
  "input.button-event-mouse",
  "input.csi-u",
  "input.kitty-click-events",
  "input.modify-other-keys",
  "input.modify-other-keys-3",
  "input.pixel-mouse",
  "input.urxvt-mouse",
  "input.x10-mouse",
  "modes.alt-screen.enter",
  "modes.altscreen-1047",
  "modes.altscreen-1048",
  "modes.altscreen-47",
  "modes.application-keypad",
  "modes.deccolm",
  "modes.decsscls",
  "modes.focus-tracking",
  "modes.insert-replace",
  "modes.left-right-margin",
  "modes.origin",
  "modes.utf8-mouse-1005",
  "modes.xtpopcolors",
  "modes.xtpopsgr",
  "modes.xtpushcolors",
  "modes.xtpushsgr",
  "modes.xtrestore",
  "modes.xtsave",
  "reset.decaln",
  "reset.soft",
  "scrollback.accumulate",
  "scrollback.alt-screen",
  "scrollback.decstbm-reset",
  "scrollback.scroll-down",
  "scrollback.scroll-up",
  "scrollback.total-lines",
  "scrollback.viewport-hold-output",
  "sgr.bg.bright",
  "sgr.bg.truecolor",
  "sgr.faint",
  "sgr.fg.truecolor",
  "sgr.hidden",
  "sgr.overline",
  "sgr.selective-reset.bold",
  "sgr.selective-reset.inverse",
  "sgr.selective-reset.underline",
  "sgr.strikethrough",
  "sgr.underline-color-indexed",
  "sgr.underline-color-reset",
  "sgr.underline-color-rgb",
  "sgr.underline.color",
  "sgr.underline.curly",
  "sgr.underline.dashed",
  "sgr.underline.dotted",
  "sgr.underline.double",
  "text.combining",
  "text.hts",
  "text.tbc",
  "text.wide.cjk",
  "text.wide.emoji",
  "text.wide.emoji-flags",
  "text.wide.emoji-vs16",
  "text.wide.emoji-zwj",
  "unicode.grapheme-cursor",
  "unicode.wrap-boundary",
])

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
  readonly sentence?: string
  readonly useTestSentence?: boolean
  readonly sentenceByTest?: Readonly<Record<string, string>>
}

/** The twelve stored-fact rules, in the order a card reads them. */
export const FACT_ROWS: readonly FactRow[] = [
  {
    id: "library-unhandled",
    facts: [{ path: "unknown", equals: "library" }],
    sentence: "The library reports it as unhandled",
  },
  {
    id: "multiplexer-no-pass",
    facts: [{ path: "unknown", equals: "multiplexer" }],
    sentence: "The multiplexer didn’t pass it on",
  },
  {
    id: "log-unknown",
    facts: [{ path: "unknown", equals: "terminal-unknown" }],
    sentence: "The terminal’s log says: unknown command",
  },
  {
    id: "log-ignored",
    facts: [{ path: "unknown", equals: "terminal-ignored" }],
    sentence: "The terminal’s log says: ignored",
  },
  { id: "silent", facts: [{ path: "silent", equals: true }], sentence: "{who} didn’t answer" },
  {
    id: "nothing-arrived",
    facts: [{ path: "nothingArrived", equals: true }],
    kinds: ["arrival"],
    sentence: "Nothing arrived",
  },
  { id: "no-reply", facts: [{ path: "codeMuted", equals: "nothing" }], sentence: "{who} didn’t answer" },
  { id: "mode-unknown", facts: [{ path: "modeValue", oneOf: ["0"] }], sentence: "It doesn’t know this mode" },
  { id: "mode-always-off", facts: [{ path: "modeValue", oneOf: ["4"] }], sentence: "The mode is always off" },
  {
    id: "mode-stays-off",
    facts: [{ path: "modeValue", oneOf: ["2"] }],
    kinds: ["mode"],
    sentence: "The mode stays off",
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
    sentence: "Nothing changed",
  },
  { id: "cursor", facts: [{ path: "cursorRow" }], sentence: "The cursor is in row {row}, column {column}" },
  {
    id: "outer-token",
    facts: [{ path: "outerToken", equals: true }],
    kinds: ["environment"],
    sentence: "The token comes from the outer terminal",
  },
  {
    id: "invalid-token",
    facts: [{ path: "withheld", equals: true }],
    kinds: ["environment"],
    useTestSentence: true,
    sentenceByTest: { "extensions.osc7577-token": "The token isn’t valid" },
    sentence: "The variable has no valid token",
  },
]

/** How a test's card speaks: a mode question, an arrival, or an environment read. First pattern that matches wins. */
export const KIND_ROWS: readonly { readonly pattern: string; readonly kind: "mode" | "arrival" | "environment" }[] = [
  {
    pattern:
      "^(?:device\\.decrpm|modes\\.(?:decsscls|decsclm|color-scheme-reporting|synchronized-output)|extensions\\.(?:kitty-keyboard(?:$|\\.)|osc5522-clipboard))$",
    kind: "mode",
  },
  { pattern: "^input\\.", kind: "arrival" },
  { pattern: "^modes\\.(?:mouse|bracketed-paste|focus-tracking|utf8-mouse)", kind: "arrival" },
  {
    pattern:
      "^(?:extensions\\.(?:osc99-kitty-notify|osc777-notify|notifications|clipboard-paste|osc52-clipboard|kitty-click-events))$",
    kind: "arrival",
  },
  { pattern: "^(?:extensions\\.osc7577-token|device\\.env-kitty|device\\.term-features)$", kind: "environment" },
]
