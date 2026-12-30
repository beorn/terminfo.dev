/**
 * The plain sentences a blank card may show, one per group of stored reasons (@cpo/term, 25 Dec 2026).
 *
 * Copied verbatim, in this order, from @cpo/term's `45920/reasons/table.json`
 * (sha256 1c1f622182df18625b083b6ea63a5cfa78043a6248adaa7dd4dc5b0e85bd00d8, plus @cpo/term's
 * "Recognized; effect not tested" row of 16:06Z, which their table carries from the next revision). Their `cover.ts`,
 * beside it, reads the same table over the stored reasons. The first group whose pattern matches wins; a reason
 * that fits no group keeps the dated class sentence, and a stored reason itself is never printed
 * (@cto 760e9219). A sentence that is untrue for one of its reasons means the reason comes out, not that the
 * pattern widens — so a row may be removed here only with @cpo/term told.
 */
export interface NoResultSentenceGroup {
  /** The group's name in @cpo/term's table, so a report can name the row it used. */
  readonly id: string
  /** A regular expression over the stored reason, as written in the table; case as written. */
  readonly pattern: string
  /** The one plain sentence a card shows for a reason of this group. */
  readonly text: string
  /** Nothing was sent or pressed, so the card names no test day: "Tested on Dec 24. Our test can't …" contradicts itself. */
  readonly untried?: true
}

export const NO_RESULT_SENTENCE_TABLE: readonly NoResultSentenceGroup[] = [
  {
    id: "answer-still-owed",
    pattern: "still owed the answer to an earlier question",
    text: "The terminal hadn't answered an earlier question yet, so we couldn't ask this one.",
  },
  {
    id: "tab-letters",
    pattern: "do not fit the two letters written",
    text: "The cursor wasn't where our two letters should have put it.",
  },
  {
    id: "recognized-not-tested",
    pattern: "Recognized; effect not tested",
    text: "The terminal says it knows this, but we haven't tested what it does yet.",
  },
  {
    id: "win-held-back",
    pattern: "host may have swallowed the query",
    text: "On Windows, the system's own console may have held back the answer.",
  },
  {
    id: "win-answered",
    pattern: "answered by the Windows console host",
    text: "On Windows, the system's own console answered instead of the terminal.",
  },
  {
    id: "win-passed-on",
    pattern: "passed the commands on unchanged",
    text: "On Windows, the system's own console may have changed the command on the way.",
  },
  {
    // The run did tell the two apart: the multiplexer's own answer to the end marker came first (#45888).
    id: "from-around",
    pattern: "so it came from the terminal around it",
    text: "The answer came from the terminal around the multiplexer, not from the multiplexer.",
  },
  {
    id: "mux-or-around",
    pattern:
      "cannot separate the multiplexer|whether the multiplexer forwarded|came from the terminal around it|multiplexer’s own handling could not be isolated|would grade the outer terminal|the mux and its outer",
    text: "We can't tell yet whether this came from the multiplexer or from the terminal around it.",
  },
  {
    id: "stored-no-key",
    pattern: "stored the setting; no key was pressed",
    text: "The setting was stored, but no key was pressed.",
  },
  {
    id: "clipboard-silent",
    pattern: "OSC 52 c (returned no reply|query timed out)",
    text: "The terminal didn't answer when asked for the clipboard. It may block this, or wait for a yes.",
  },
  {
    id: "clipboard",
    pattern: "clipboard fixture|disposable clipboard",
    text: "The test had no clipboard of its own, so it skipped this.",
  },
  {
    id: "clipboard-mode-only",
    pattern: "reads the clipboard for this mode",
    text: "We only asked whether it knows this. We haven't copied or pasted with it yet.",
  },
  {
    // A page that has key presses made by the test may not also say it can't press keys (#45888): the mouse has a
    // sentence of its own, and the other one speaks of this test's own input.
    id: "no-mouse",
    pattern: "pointer route not yet qualified|click injection|owned buttonless movement",
    text: "Our test can't click or move the mouse here yet.",
    untried: true,
  },
  {
    id: "no-input",
    pattern: "no installed input route|key injection|needs a controlled key press",
    text: "Our test can't make this key press, click or paste here yet.",
    untried: true,
  },
  {
    id: "reply-only",
    pattern: "graded from a status reply only|does not verify the painted colour",
    text: "We only have the terminal's reply. We haven't checked what it draws.",
  },
  {
    id: "notification",
    pattern: "desktop notification observer|shows these notifications in its own list",
    text: "We can't see yet whether a notification appears.",
  },
  {
    id: "blink",
    pattern: "blink phase not covered|do not establish a blink period",
    text: "Our pictures were too far apart to be sure about the blinking.",
  },
  {
    id: "smooth-scroll",
    pattern: "scroll cadence",
    text: "We haven't measured yet how smoothly the screen scrolls.",
  },
  {
    id: "resize",
    pattern: "measure reflow",
    text: "Our test doesn't change the window size here yet.",
  },
  {
    id: "light-dark",
    pattern: "scheme-change report|no theme switch was watched",
    text: "We haven't switched between light and dark while testing.",
  },
  {
    id: "flash",
    pattern: "too slow to observe a 50 ms flash",
    text: "The flash may be too short for our pictures.",
  },
  {
    id: "prompt-marks",
    pattern:
      "OSC (133|633)[; ]|osc(133|633)-|Ghostty prompt marks|Ghostty command-finish|(shell|prompt) integration metadata",
    text: "Our test can't tell yet what the terminal does with this mark.",
  },
  {
    id: "scroll-speed",
    pattern: "DECSSCLS needs rendered frames",
    text: "This needs timed pictures of the scrolling, and we couldn't take them here.",
  },
  {
    id: "view-place",
    pattern: "viewport output hold|viewport hold|[Ss]crollback viewport was not measured|no viewport offset",
    text: "We couldn't check here which lines the window shows after this.",
  },
  {
    id: "scroll-area-picture",
    pattern: "no owned capture adapter is installed in this run, so the region fixture",
    text: "This needs a picture of the screen, and we don't have a usable one.",
  },
  {
    id: "scrolled-off",
    pattern: "viewport|[Ss]crollback|scroll route|retained-history",
    text: "We couldn't read the lines that had scrolled off the screen.",
  },
  {
    id: "second-screen",
    pattern: "alternate screen not calibrated",
    text: "We couldn't get a clear picture of the second screen.",
  },
  {
    id: "picture-refused",
    pattern: "refused capture geometry",
    text: "This needs a picture of the screen, and the pictures of this run weren't reliable enough.",
  },
  {
    id: "needs-picture",
    pattern:
      "no owned capture adapter|no pixel capture|need rendered pixels|needs rendered|fixture needs capture|whole-window pixel capture|has no picture that shows",
    text: "This needs a picture of the screen, and we don't have a usable one.",
  },
  {
    id: "color-not-read",
    pattern: "did not report the seeded colour",
    text: "The terminal didn't tell us its color, and we haven't seen yet whether it draws a new one.",
  },
  {
    id: "color-after-reset",
    pattern: "the reset or colour-stack effect still needs its own readback",
    text: "We haven't read the color again after this command yet.",
  },
  {
    id: "color-first",
    pattern:
      "colour query .* got no answer|text-colour query|OSC 5 query was silent|couldn't change the color first|colour setup does not work",
    text: "The test couldn't read or set the color first, so it can't show whether this works.",
  },
  {
    id: "same-color",
    pattern: "painted the same colour",
    text: "The two test colors looked the same, so the picture doesn't decide it.",
  },
  {
    id: "icon-only",
    pattern: "icon-label query \\(CSI 20 t\\) got no answer",
    text: "We read the window title, but couldn't read the icon name.",
  },
  {
    id: "folder-not-in-title",
    pattern: "carried neither OSC 7 path",
    text: "We looked for the folder in the window title, and it wasn't there.",
  },
  {
    // The same page can hold titles read by another run, so the sentence speaks of this run (page review, Dec 27).
    id: "mac-whole-title",
    pattern: "can only read the whole window title",
    text: "This run could read only the whole window title, not the part a program sets.",
  },
  {
    id: "mac-title",
    pattern: "Hosted Darwin title read",
    text: "Our test checks this in the window title, and couldn't read the title on the Mac.",
  },
  {
    id: "title",
    pattern:
      "icon-name readback|icon-label query|icon label \\(CSI 20 t\\)|title read|title controls|public title carried",
    text: "This test couldn't read the title or the icon name back.",
  },
  {
    id: "kept-working",
    pattern:
      "^Cursor (response|responsiveness|movement|position|answered|advance)|Cursor (response|responsiveness|movement|position|advance).* (does|do) not (measure|verify)|this probe does not measure|cursor stayed in place but no qualified",
    text: "We only checked that the terminal kept working, not what the command did.",
  },
  {
    id: "no-mode-answer",
    pattern: "[Nn]o (usable )?DECRPM reply",
    text: "The terminal gave no clear answer when asked about this mode.",
  },
  {
    id: "cannot-see",
    pattern:
      "OSC 3008 has no qualified|working-directory metadata readback|cannot see whether the library stored|needs a size reply|No reviewed App semantic reader",
    text: "Our test can't see yet what the terminal does with this.",
  },
  {
    id: "no-control",
    pattern: "no control in this run showed",
    text: "The test couldn't show that it would have noticed a mistake.",
  },
  {
    id: "no-progress-seen",
    pattern: "showed no OSC 9;4 progress",
    text: "We saw no progress in the terminal window.",
  },
  // #45888 (page review of Dec 26): 121 results said only "the result was unclear", though their run had stored why.
  {
    id: "library-newer-report",
    pattern: "The library can report this since",
    text: "Our test can't read yet what the library does with this command.",
  },
  {
    id: "library-log",
    pattern: "logs this as unhandled; our adapter doesn't read",
    text: "The library logs this as not handled, but our test doesn't read that log yet.",
  },
  {
    id: "library-cursor-shape",
    pattern: "Cursor style readback is unavailable",
    text: "The library doesn't tell us which cursor shape is set.",
  },
  // Page review of Dec 27: three xterm.js cards still said only "the result was unclear".
  {
    id: "library-no-picture",
    pattern: "presentation \\(inverted frame\\) unmeasured",
    text: "The library gives us no picture, so we couldn't check whether the colors swap.",
  },
  {
    id: "library-width-switch",
    pattern: "leaves windowOptions.setWinLines off",
    text: "The library changes its width only when the app allows it, and our test didn't.",
  },
  {
    id: "second-screen-gone",
    pattern: "was gone after leaving and re-entering it with mode 47",
    text: "The test text was already gone from the second screen when we came back with mode 47, so we can't tell whether leaving with mode 1047 clears it.",
  },
  {
    id: "held-picture",
    pattern: "rendered hold unresolved|rendered hold and release remain|buffered output hold and release remain",
    text: "We couldn't show that the screen waits while this mode is on.",
  },
  {
    id: "ligature-font",
    pattern: "did not verify a ligature-capable font|glyph bleed is not shaping evidence",
    text: "We can't tell yet whether the test font joins these characters.",
  },
  {
    id: "picture-did-not-move",
    pattern: "no-unique-shift \\(the held crop equals the bottom reference",
    text: "After the command the picture showed the same lines as before, and we don't know yet why.",
  },
  {
    id: "scrolled-picture",
    pattern: "no-unique-shift|wheel-down control did not return",
    text: "We scrolled back, but the pictures don't show clearly which lines came into view.",
  },
  {
    id: "key-answer",
    pattern: "^Expected: (OS XTEST|Wheel-up emits)",
    text: "We used the keyboard or the mouse, but what came back doesn't decide it.",
  },
  {
    id: "environment-not-ours",
    pattern: "child environment lacks this run's",
    text: "We can't be sure the environment variables we read belong to our test's own window.",
  },
  {
    id: "environment",
    pattern: "child environment",
    text: "Our test couldn't read the program's environment variables here.",
  },
  {
    id: "editor-api",
    pattern: "^Native editor",
    text: "The editor doesn't tell our test enough to decide this.",
  },
  {
    id: "mux-icon",
    pattern: "A multiplexer has no icon name",
    text: "A multiplexer has no icon name of its own.",
  },
  {
    id: "wheel-not-tried",
    pattern: "returned 0 after set and 0 after reset\\. The wheel-to-cursor-key translation remains unmeasured",
    text: "It says it doesn't know this mode, and we haven't tried the mouse wheel with it yet.",
  },
  {
    id: "language-setting",
    pattern: "does not name its locale",
    text: "The run didn't record its language setting, so we can't say which width is right.",
  },
  {
    id: "underline-reply",
    pattern: "without the requested underline style",
    text: "The answer leaves out the underline style, and we have no picture that decides it.",
  },
  {
    id: "two-windows",
    pattern: "requires one owned visible window",
    text: "A second window was open, so we couldn't tell which one to read.",
  },
  {
    id: "unexpected-picture",
    pattern:
      "no thicker stroke or brighter ink|no reduced intensity measured|is not the swap of the plain sample|, not dashes;",
    text: "The picture doesn't show the change we expected, and we don't know yet why.",
  },
]
