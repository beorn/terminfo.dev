/**
 * What a result on a feature page leaves out. A page says what a command does, as its standard does; its test compares
 * one or two effects. Where the text names more than the test compares, somebody would trust a green result for an
 * effect nobody looked at (page review of Dec 28, #45888: all 278 texts read against their tests).
 *
 * Each entry completes "Not tested: …" on the feature's page. It must hold for every result the site shows, so
 * a new or changed test comes with a look at its entry. HTML, like the page's text.
 */
const MODE_IN_A_LIBRARY =
  "the effect in libraries; there we only check that the library knows the mode, or that it goes on and off."
const NO_REGION = "a scroll region."

export const NOT_TESTED: Readonly<Record<string, string>> = {
  "cursor.ansi-restore": "restoring by itself; the test sends both and looks where the cursor ends.",
  "cursor.ansi-save": "saving by itself; the test sends both and looks where the cursor ends.",
  "cursor.cud-past-bottom": "the stop at the bottom margin of a scroll region, and whether the text scrolled.",
  "cursor.cup-scroll-region": "whether the cursor moves when the mode is switched.",
  "cursor.cup-boundaries": "origin mode.",
  "cursor.cuu-past-top": "the stop at the top margin of a scroll region.",
  "cursor.move.down": "the stop at the bottom margin.",
  "cursor.move.forward": "the stop at the right edge or margin.",
  "cursor.move.up": "the stop at the top margin.",
  "cursor.save-restore": "text styles, character sets and origin mode.",
  "cursor.shape": "in a library, shapes other than the steady bar.",
  "device.decrqss": "every setting; one answer out of four is enough.",
  "device.xtwinops-14": "whether the numbers are right; we check the form of the answer.",
  "device.xtwinops-16": "whether the numbers are right; we check the form of the answer.",
  "device.xtwinops-22": "the icon label.",
  "device.xtwinops-23": "the icon label.",
  "editing.deccra": "text styles.",
  "editing.decdc": "margins.",
  "editing.decera": "text styles and protected characters.",
  "editing.decic": "margins.",
  "editing.delete-lines": NO_REGION,
  "editing.insert-chars": "characters pushed past the right margin.",
  "editing.insert-lines": NO_REGION,
  "editing.sl": NO_REGION,
  "editing.sr": NO_REGION,
  "erase.character": "in an app, where the cursor stands afterwards.",
  "erase.line.all": "in an app, where the cursor stands afterwards.",
  "erase.line.left": "in an app, where the cursor stands afterwards.",
  "erase.screen.all": "in an app, where the cursor stands afterwards.",
  "erase.selective": "the forms with 1 and 2.",
  "extensions.iterm2-images": "an image sent in parts.",
  "extensions.kitty-graphics.display": "the size, and showing an image several times.",
  "extensions.kitty-keyboard": "the other flags, such as reports of key releases; each has its own page.",
  "extensions.kitty-keyboard.report-events": "the report of a repeated key.",
  "extensions.notifications": "OSC 777 for its own sake; it has its own page.",
  "extensions.osc-633-vscode": "the properties sent with <code>P</code>; they have their own page.",
  "extensions.osc0-icon-title":
    "in an app, the icon name on macOS and Windows (neither has one apart from the title); on Linux, whether the icon name is exactly the text we sent, since we only check that it changes.",
  "extensions.osc10-fg-color": "whether the color is the right one; we check the form of the answer.",
  "extensions.osc104-reset-palette": "the form without a number.",
  "extensions.osc11-bg-color": "whether the color is the right one; we check the form of the answer.",
  "extensions.osc12-cursor-color":
    "whether the color is the right one, what the cursor looks like and, where the first question is answered, whether a new color is taken.",
  "extensions.osc133-p": "<code>k=s</code> and <code>k=r</code>; we send <code>P</code> alone.",
  "extensions.osc1337-cellsize": "whether the numbers are right; we check the form of the answer.",
  "extensions.osc17-highlight-bg": "whether a new color is taken; the test for OSC 117 checks that.",
  "extensions.osc19-highlight-fg": "whether a new color is taken; the test for OSC 119 checks that.",
  "extensions.osc21-kitty-color": "in an app, whether a new color is taken.",
  "extensions.osc30001-color-stack-push": "colors other than the default text color.",
  "extensions.osc30101-color-stack-pop": "colors other than the default text color.",
  "extensions.osc4-palette":
    "colors other than number 0 and, where the first question is answered, whether a new color is taken; the test for OSC 104 checks that.",
  "extensions.osc5-special-color":
    "the styles other than bold and, where the question is answered, whether a new color is taken or shown.",
  "extensions.osc5522-clipboard": "several formats at once.",
  "extensions.osc633-p": "properties other than <code>Cwd</code>.",
  "extensions.osc666-termprop": "the form ending in <code>ESC \\</code>, the one VTE takes; we end it with BEL.",
  "extensions.osc7501-silent": "in some apps, the screen itself; there we check that the cursor stays where it is.",
  "extensions.osc7577-silent": "in some apps, the screen itself; there we check that the cursor stays where it is.",
  "extensions.osc88-silent": "in some apps, the screen itself; there we check that the cursor stays where it is.",
  "extensions.osc702-version": "whether the version is right; we check the form of the answer.",
  "extensions.osc701-locale": "setting them.",
  "extensions.osc720-scroll-up": "OSC 721, and clearing with 0.",
  "extensions.osc776-cell-size": "whether the numbers are right; we check the form of the answer.",
  "extensions.osc7770-font-size": "setting it.",
  "extensions.osc7777-font-window-size": "changing them.",
  "extensions.osc8": "the <code>id</code>.",
  "extensions.osc9-progress": "the states error and paused, and in apps progress without a percentage.",
  "extensions.osc99-kitty-notify":
    "buttons, icons and urgency. When the terminal answers that it knows OSC 99, we don't check that a notification appears.",
  "extensions.semantic-prompts": "the mark <code>B</code> in tmux and in apps that have no reader for it; it has its own page.",
  "extensions.reflow": "an app’s scroll history, and mode 2028; we only resize the window.",
  "extensions.truecolor": "the background and the form with colons.",
  "input.button-event-mouse":
    "the effect in some libraries; there we only check that the library knows the mode, or that it goes on and off.",
  "input.kitty-click-events": "<code>click_events=2</code>.",
  "input.urxvt-mouse":
    "columns and rows above 223, and the effect in some libraries; there we only check that the library knows the mode, or that it goes on and off.",
  "input.x10-mouse":
    "whether releases and movement stay silent, and the effect in some libraries; there we only check that the library knows the mode, or that it goes on and off.",
  "modes.alt-screen.enter": "saving the cursor on its own and, in an app, whether the second screen is empty at first.",
  "modes.altscreen-1047": "the cursor.",
  "modes.altscreen-1048": "which screen is shown.",
  "modes.altscreen-47": "the cursor.",
  "modes.alt-scroll-1007": MODE_IN_A_LIBRARY,
  "modes.application-cursor": MODE_IN_A_LIBRARY,
  "modes.application-keypad":
    "key encoding in libraries without a key encoder; there we only check that the library stores the setting.",
  "modes.auto-wrap": "in a library, auto-wrap turned off.",
  "modes.bracketed-paste": MODE_IN_A_LIBRARY,
  "modes.color-scheme-reporting":
    "the reports themselves in libraries and on Linux or Windows; on macOS we switch the system between light and dark and watch for them.",
  "modes.deccolm": "whether the screen is cleared.",
  "modes.decsclm": "whether text really scrolls smoothly in a library; there we only check that it knows the mode.",
  "modes.focus-tracking": MODE_IN_A_LIBRARY,
  "modes.mouse-all": MODE_IN_A_LIBRARY,
  "modes.mouse-sgr": `columns above 223, and ${MODE_IN_A_LIBRARY}`,
  "modes.mouse-tracking": MODE_IN_A_LIBRARY,
  "modes.origin": "whether the cursor stays inside the region, and whether it moves when the mode is switched.",
  "modes.reverse-video": MODE_IN_A_LIBRARY,
  "modes.synchronized-output":
    "the effect in most libraries; there we only check that the library knows the mode, or that it goes on and off.",
  "modes.utf8-mouse-1005": MODE_IN_A_LIBRARY,
  "modes.xtpopcolors": "colors other than number 1, in GNU Screen other than the background.",
  "modes.xtpopsgr": "colors, and styles other than bold and italic.",
  "modes.xtpushcolors": "colors other than number 1, in GNU Screen other than the background.",
  "modes.xtpushsgr": "colors, and styles other than bold and italic.",
  "modes.xtrestore": "modes other than auto-wrap (mode 7).",
  "modes.xtsave": "modes other than auto-wrap (mode 7).",
  "reset.decaln":
    "the scroll margins, the cursor and the rest of the screen: we read one cell in a library, and eight cells in each of two rows in an app.",
  "reset.ris": "modes, text styles, the scroll region and character sets; in an app we look at the cursor only.",
  "reset.sgr": "colors other than red.",
  "reset.soft": "text styles, character sets, the scroll region, and modes other than application cursor keys.",
  "scrollback.decstbm": "the rows below the scroll region.",
  "scrollback.decstbm-reset": "left and right margins.",
  "scrollback.reverse-index": "the plain move up, and a scroll region.",
  "scrollback.scroll-down": NO_REGION,
  "scrollback.set-region": "the rows below the scroll region.",
  "scrollback.total-lines":
    "the total size of the history, and in Warp whether all 10 extra lines are kept (the mouse wheel read back 3 lines without reaching the top).",
  "sgr.bg.256": "in an app, the exact shade on the screen.",
  "sgr.bg.bright": "the exact color; it has to differ from plain text and from a second color.",
  "sgr.bg.standard": "the exact color; it has to differ from plain text and from a second color.",
  "sgr.bg.truecolor": "the form with colons and, in an app, the exact shade on the screen.",
  "sgr.fg.256": "in an app, the exact shade on the screen.",
  "sgr.fg.bright": "the exact color; it has to differ from plain text and from a second color.",
  "sgr.fg.standard": "the exact color; it has to differ from plain text and from a second color.",
  "sgr.fg.truecolor": "the form with colons and, in an app, the exact shade on the screen.",
  "sgr.reset": "colors.",
  "sgr.selective-reset.underline": "underlines other than the single one.",
  "sgr.underline-color-rgb": "in an app, the exact shade on the screen.",
  "sgr.underline.color": "in an app, the exact shade on the screen.",
  "sgr.underline.double": "<code>CSI 4:2 m</code>.",
  "text.index": "scrolling at the bottom margin.",
  "text.newline": "scrolling at the bottom.",
  "text.next-line": "scrolling at the bottom margin.",
  "text.tbc": "<code>CSI 0 g</code>.",
  "unicode.tab-stops": "the default stops.",
  "unicode.wrap-boundary": "what stands in the last column afterwards.",
}

/**
 * Feature-page "Not tested: …" text for one feature (#34529 Piece 126 item 10): where counts depend on how current
 * runs were measured (e.g. `extensions.kitty-graphics.display` OK-only vs screenshot), compute them from the published
 * data instead of writing numbers in by hand.
 */
export function featureNotTested(
  featureId: string,
  supportedAssertionTypes: readonly (string | undefined)[] = [],
): string {
  const base = NOT_TESTED[featureId] ?? ""
  if (featureId !== "extensions.kitty-graphics.display") return base
  const total = supportedAssertionTypes.length
  const replyOnly = supportedAssertionTypes.filter((type) => type === "query_reply").length
  if (total === 0 || replyOnly === 0) return base
  const pictureNote =
    replyOnly === total
      ? `whether the picture actually appears on screen (all ${total} Supported results checked only the OK reply, not a picture)`
      : `whether the picture actually appears on screen for ${replyOnly} of the ${total} Supported results (those checked only the OK reply, not a picture)`
  return base ? `${pictureNote}; also ${base}` : `${pictureNote}.`
}
