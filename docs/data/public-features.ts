/**
 * The public feature catalogue (@cpo/term f16a5a52 Q2): every catalogue id except the nine environment positions
 * (`device.env-*`), which no public page lists or renders. Each public reader of the catalogue lists features
 * through here: the matrix data (probes.data.ts), the sidebar and nav (.vitepress/config.ts), the tag pages
 * (load-probes.ts), the analysis text (scripts/generate-analysis.ts) and the feature-name links
 * (linkify-content.ts). It decides what a page lists, never what is counted: every fold still reads each run's full
 * recorded catalogue. The partition is probe-defs' one environment list (environment-groups.ts).
 */
import { scoredFeatureIds } from "../../packages/probe-defs/src/environment-groups.ts"

/**
 * Names the catalogue has wrong. #45888 (@cto 068cd4a9): four tests only ask for a color, but their names promised the whole feature, so Windows
 * Console read "Color palette: Unsupported" although setting it works there. The catalogue's own name is part of a
 * test's fingerprint (boundFeatureEntry), so changing it there would drop every result measured before. The next test
 * version takes these names over; the test then asks for this list to go.
 */
export const NAMES_OF_QUERY_TESTS: Readonly<Record<string, string>> = {
  "extensions.osc4-palette": "Color palette query (OSC 4)",
  "extensions.osc12-cursor-color": "Cursor color query (OSC 12)",
  "extensions.osc17-highlight-bg": "Highlight background query (OSC 17)",
  "extensions.osc19-highlight-fg": "Highlight foreground query (OSC 19)",
  // Its test sends OSC 9 only; OSC 777 has a row of its own (page review of Dec 27, #45888).
  "extensions.notifications": "Desktop notifications (OSC 9)",
  // The test sends P without k=s, and that starts a first prompt (page review of Dec 29, #45888).
  "extensions.osc133-p": "OSC 133;P prompt start",
  // XTEST is the way on X11 only; on macOS and Windows the test uses the system's own (page review of Dec 28, #45888).
  "input.xtest-click": "Left mouse click, real input",
  "input.xtest-key": "Ctrl+E key press, real input",
  "input.xtest-wheel": "Mouse wheel, real input",
  // CSI s / CSI u are DOS ANSI.SYS / SCO private-use sequences (final bytes 07/03, 07/05), not ECMA-48/ANSI (#34529 Piece 135).
  "cursor.ansi-save": "Save cursor (CSI s, ANSI.SYS)",
  "cursor.ansi-restore": "Restore cursor (CSI u, ANSI.SYS)",
}

/** Features with no specification defining them (Point 2 full audit, #45888). Links stay in the catalogue for fingerprints. */
const NO_SPECIFICATION: ReadonlySet<string> = new Set([
  "extensions.font-ligatures",
  "extensions.reflow",
  "scrollback.accumulate",
  "scrollback.total-lines",
  "input.xtest-key",
  "input.xtest-click",
  "input.xtest-wheel",
  "extensions.clipboard-paste",
  "extensions.osc666-termprop",
])

/** The catalogue's link leads to a page or anchor that describes another command, or not this one (page reviews of Dec 28 & Jan 1, #45888). */
const ECMA_48 = "https://ecma-international.org/publications-and-standards/standards/ecma-48/"
const XTERM_CSI =
  "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_"
const XTERM_DCS = "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Device-Control-functions"
const MINTTY_CODES = "https://github.com/mintty/mintty/wiki/CtrlSeqs"
const FOOT_CTLSEQS = "https://man.archlinux.org/man/foot-ctlseqs.7.en"
const SPEC_CORRECTED: Readonly<Record<string, string>> = {
  "sgr.faint": ECMA_48,
  "sgr.italic": ECMA_48,
  "sgr.underline.double": ECMA_48,
  "sgr.strikethrough": ECMA_48,
  "cursor.position-report": "https://vt100.net/docs/vt510-rm/DSR-CPR.html",
  "device.status-report": "https://vt100.net/docs/vt510-rm/DSR-OS.html",
  "erase.el-with-attrs": "https://invisible-island.net/ncurses/man/terminfo.5.html#h3-Color-Handling",
  "modes.synchronized-output": "https://gist.github.com/christianparpart/d8a62cc1ab659194337d73e399004036",
  "modes.altscreen-47": XTERM_CSI,
  "modes.altscreen-1047": XTERM_CSI,
  "modes.altscreen-1048": XTERM_CSI,
  "modes.xtpushsgr": XTERM_CSI,
  "modes.xtpopsgr": XTERM_CSI,
  "modes.xtsave": XTERM_CSI,
  "modes.xtrestore": XTERM_CSI,
  "modes.xtpushcolors": XTERM_CSI,
  "modes.xtpopcolors": XTERM_CSI,
  "scrollback.scroll-up": XTERM_CSI,
  "scrollback.scroll-down": XTERM_CSI,
  "text.wide.emoji-zwj": "https://unicode.org/reports/tr51/#Emoji_ZWJ_Sequences",
  "text.hts": "https://vt100.net/docs/vt510-rm/HTS.html",
  "device.xtgettcap": XTERM_DCS,
  "device.xtwinops-14": XTERM_CSI,
  "device.xtwinops-16": XTERM_CSI,
  "device.xtwinops-18": XTERM_CSI,
  "device.xtwinops-20": XTERM_CSI,
  "device.xtwinops-21": XTERM_CSI,
  "device.xtwinops-22": XTERM_CSI,
  "device.xtwinops-23": XTERM_CSI,
  "extensions.osc7-cwd": "https://iterm2.com/documentation-escape-codes.html",
  "extensions.osc1337-capabilities": "https://iterm2.com/feature-reporting/",
  "extensions.kitty-graphics.transmit": "https://sw.kovidgoyal.net/kitty/graphics-protocol/#transferring-pixel-data",
  "extensions.kitty-graphics.display": "https://sw.kovidgoyal.net/kitty/graphics-protocol/#display-images-on-screen",
  // The command the test sends, ESC [ > 1 u, is Kitty's; the fixterms page doesn't have it.
  "input.csi-u": "https://sw.kovidgoyal.net/kitty/keyboard-protocol/",
  "extensions.osc440-audio": MINTTY_CODES,
  "extensions.osc777-notify": "https://wezterm.org/escape-sequences.html#operating-system-command-sequences",
  "extensions.osc176-app-id": FOOT_CTLSEQS,
  "extensions.osc555-flash": FOOT_CTLSEQS,
  "extensions.osc7770-font-size": MINTTY_CODES,
  "extensions.osc7777-font-window-size": MINTTY_CODES,
}

/**
 * The standards a feature is listed under, where the catalogue names one that doesn't define it (page review of Dec 28,
 * #45888). Checked against ECMA-48's fifth edition (58 and 59 are reserved, IND is gone, erasing says nothing of
 * colors), DEC's VT100 and VT102 manuals (faint, IL and DL came later), and xterm's control sequence reference of
 * Dec 1, 2026 (no mode 2031, OSC 8, reflow, ligatures or scrolling back; SL and SR are ECMA-48's). DECSCUSR, DECSC,
 * DECKPAM, DECSTBM, DECSTR and CSI ? 996 n are commands, not DEC private modes. Tags are part of the test's
 * fingerprint; the next test version takes these over.
 */
const TAGS_CORRECTED: Readonly<Record<string, readonly string[]>> = {
  "sgr.faint": ["ecma-48"],
  "sgr.underline-color-indexed": ["kitty-extensions"],
  "sgr.underline-color-rgb": ["kitty-extensions"],
  "sgr.underline-color-reset": ["kitty-extensions"],
  "text.index": ["vt100"],
  "erase.el-with-attrs": [],
  "editing.insert-lines": ["ecma-48", "vt220"],
  "editing.delete-lines": ["ecma-48", "vt220"],
  "editing.sl": ["ecma-48"],
  "editing.sr": ["ecma-48"],
  "cursor.shape": ["vt510", "xterm-extensions"],
  "cursor.save-restore": ["vt100"],
  "modes.application-keypad": ["vt100"],
  "scrollback.set-region": ["vt100"],
  "scrollback.decstbm": ["vt100"],
  "scrollback.decstbm-reset": ["vt100"],
  "reset.soft": ["vt220", "vt510"],
  "editing.decic": ["vt510"],
  "editing.decdc": ["vt510"],
  "input.csi-u": ["kitty-extensions"],
  "device.dsr-996-color-scheme": [],
  "modes.color-scheme-reporting": ["dec-private-modes"],
  "extensions.osc8": ["osc"],
  "extensions.reflow": [],
  "extensions.font-ligatures": [],
  "scrollback.accumulate": [],
  "scrollback.total-lines": [],
  "scrollback.alt-screen": [],
  "scrollback.viewport-hold-output": [],
  "input.xtest-key": [],
  "input.xtest-click": [],
  "input.xtest-wheel": [],
  "extensions.clipboard-paste": [],
}

/** The "Specification" link of a feature page, or "" for a feature nobody specified. */
export const publicSpecUrl = (id: string, url: string | undefined): string =>
  NO_SPECIFICATION.has(id) ? "" : (SPEC_CORRECTED[id] ?? url ?? "")

/**
 * The command a feature page shows, where the catalogue's own is written wrongly: a second backslash, a missing size or
 * separator, or an end the terminal refuses (check against the sources of Dec 28, #45888). The catalogue's is part of
 * the test's fingerprint; the next test version takes these over.
 */
const COMMANDS_CORRECTED: Readonly<Record<string, string>> = {
  "device.decrqss": "ESC P $ q setting ESC \\",
  "device.xtgettcap": "ESC P + q hex-name ESC \\",
  "device.xtversion": "ESC [ > 0 q → ESC P > | text ESC \\",
  "editing.deccra": "CSI Pts ; Pls ; Pbs ; Prs ; Pps ; Ptd ; Pld ; Ppd $ v",
  "extensions.kitty-graphics.animation":
    "ESC _ G a=f,i=id,f=100,z=100 ; base64-PNG ST / ESC _ G a=a,i=id,r=1,z=100,s=3,v=1 ST",
  "extensions.kitty-graphics.unicode-placeholders": "ESC _ G a=T,U=1,i=42,f=100,c=2,r=2 ; base64-PNG ST",
  "extensions.kitty-keyboard.report-events": "ESC [ > 2 u",
  "extensions.osc99-kitty-notify": "ESC ] 99 ; metadata ; text ST",
  "extensions.osc666-termprop": "ESC ] 666 ; key=value ST",
  "extensions.osc776-cell-size": "ESC ] 776 ; ? BEL",
}

/** The command a feature page shows, or "" for a feature without one. */
export const publicCommand = (id: string, sequence: string | undefined): string =>
  COMMANDS_CORRECTED[id] ?? sequence ?? ""

/**
 * How a test works, where the catalogue still tells how it worked before (#34529). The catalogue's text is part of the
 * test's fingerprint: changing it there would drop every result measured before. The next test version takes these over.
 */
const highlightResetMethod = (which: "background" | "text", code: 117 | 119): string =>
  `We read the highlight ${which} color, set another, send <code>OSC ${code}</code> and read again. Supported means the starting color returns. Unsupported means the new color stays.`

const oscFgBgMethod = (which: "text" | "background", code: 10 | 11): string =>
  `We ask for the ${which} color with <code>OSC ${code}</code>. A complete rgb answer is Supported. If nothing comes, we set a test color, ask again and reset it. Silence after that is Unsupported. Where we can take pictures, we also set a new ${which} color and look at the ${which === "text" ? "letters" : "cells"}. If they keep their color, although the same color set another way changes them, the result is Unsupported.`

const colorResetMethod = (what: "text" | "background" | "cursor", code: 110 | 111 | 112): string =>
  `We read the starting ${what} color, set another and check that it changed, then send <code>OSC ${code}</code> and check again. Supported means the starting color returns. Unsupported means the new color stays. If the set was ignored, there is nothing to reset and the result is Untestable. Where we can take pictures, we also check the change and the reset on screen.`

const METHODS_CORRECTED: Readonly<Record<string, string>> = {
  "cursor.reverse-wrap":
    "We print a line that wraps, send backspaces and ask where the cursor is, first with reverse wrap (mode 45) on, then with it off. The newest test does the same over a real line break. Supported means the mode decides, in at least one of the two cases, whether the cursor goes back to the line before. Unsupported means Backspace does the same with the mode on and off.",
  "text.wide.emoji-flags":
    "We write the two characters that make the US flag. In an app we take pictures of the US and the Ukrainian flag, of two plain letters and of a wide character, then write over the second column of each. Supported means each flag is one drawing, two columns wide. Unsupported means its two letters stand side by side. In a library, one cell two columns wide is Supported. Two separate cells, any other width, or nothing drawn although a plain letter reads correctly, is Unsupported. If that letter can't be read, there is no result.",
  "erase.ed-scroll-region":
    "We write <code>ABOVE</code> on row 1, <code>INSID</code> on row 3 and <code>BELOW</code> on row 6. We set scrolling margins to rows 2–5, move to row 3 and send <code>CSI J</code>. Supported means row 1 still reads <code>ABOVE</code> while row 3 and row 6 are blank. Unsupported means row 1 changed or text stayed below the cursor.",
  "editing.sl":
    "We write ABCDEFGHI and JKLMNOPQR on two rows and ask the terminal to move them two columns to the left (CSI 2 SP @). In a library we read the cells, in an app we compare its picture with one we painted plainly. Supported means both rows moved and two blanks follow them. Unsupported means nothing moved, or the app inserted two characters instead, or a library shows something else although the rows were written correctly before. Any other picture gives no result.",
  "editing.decsace":
    "We mark the same cells inverse twice, first as a rectangle and then as a run of text, using <code>DECSACE</code> 2 and 0. In a library, a 2 by 2 block then a run is Supported, and the same shape both times is Unsupported. In an app, two different pictures are Supported. Where DECCARA marks nothing, it is Untestable.",
  "sgr.underline-color-reset":
    "We underline text, color the underline pink with <code>CSI 58:2::255:0:128 m</code> and send <code>CSI 59 m</code>. Supported means the next underline returns to its starting color, read from cells or pictures. Unsupported means the pink stays or another color appears. If the pink never showed, there is no result.",
  "sgr.overline":
    "We send <code>CSI 53 m</code> and text. In an app, Supported means one full-width line appears above the letters. Unsupported means unchanged, inverse or underlined text. In a library we read the cell, or ask its styles with <code>DECRQSS</code> after checking bold appears there. Supported means either reports overline. Unsupported means <code>DECRQSS</code> leaves it out.",
  "sgr.hidden":
    "We send <code>CSI 8 m</code> and text. In an app, Supported means the text disappears while plain text shows. Unsupported means unchanged or inverse text. In a library we read the cell, or ask its styles with <code>DECRQSS</code> after checking bold appears there. Supported means either reports hidden. Unsupported means it stays off while bold reads back.",
  "modes.alt-screen.exit":
    "We write text, enter the alternate screen, write other text and leave with <code>CSI ? 1049 l</code>. Supported means the original text and saved cursor return. In an app, restored text with the wrong cursor is Unsupported. If alternate screen entry is unsupported in the same run, this row is Untestable unless a log decides it.",
  "modes.alt-scroll-1007":
    "In an app we check on the second screen that the wheel arrives as a mouse report. With mouse reports off, we turn the wheel with mode 1007 off, on and off again. Supported means arrow keys arrive only while the mode is on. The same answer all three times is Unsupported. In a library we check the mode's on and off replies, and 'not recognized' alongside a known mode is Unsupported.",
  "modes.application-keypad":
    "We press or encode keypad + without NumLock under <code>ESC =</code> and again under <code>ESC ></code>, turning off mode 1035 first if set. Supported means <code>SS3 k</code> or <code>SS3 l</code>, then <code>+</code>. Unsupported means <code>+</code> both times. In a library with no key encoder, storing the mode on then off is Supported. Without readable state it is Untestable.",
  "modes.color-scheme-reporting":
    "We turn on color scheme reports with mode 2031 and ask for its state. On macOS and Linux we switch between light and dark and watch for <code>CSI ? 997</code> reports; Ghostty needs both themes set. Elsewhere in an app, 'not recognized' with silence on <code>CSI ? 996 n</code> is Unsupported. In a library, on then off is Supported, and 'permanently off' is Unsupported.",
  "modes.utf8-mouse-1005":
    "In an app we make the window wider than 95 columns, because the older mouse form can't count further. We check that a click out there and a plain key arrive. Then we click the same place with mode 1005 on and off. Supported means the position arrives as UTF-8 with the mode on and in the old one-byte form with it off. Some apps always use the UTF-8 form. There we switch on another form (SGR) first, and Supported means that mode 1005 changes it back while a made-up mode doesn't. The old form both times is Unsupported. A missing click or key, a wrong position, or a window that didn't change its size gives no result. In a library we read the mode's state, or its effect where it doesn't report one.",
  "device.xtgettcap":
    "We ask for the terminfo name and then for the number of colors if the name request does not give a value. If both are refused, we also ask for the clipboard entry (Ms). A valid value for any of the three is Supported. Silence on the requests while the follow-up question is answered is Unsupported. Refusals without a value give no result.",
  "device.xtgetxres":
    "We ask for <code>saveLines</code>. A numeric answer is Supported, and a wrong value or silence is Unsupported. If <code>saveLines</code> is not set, we ask four more xterm names — <code>background</code>, <code>foreground</code>, <code>cursorColor</code> and <code>scrollBar</code> — plus a made-up name. A valid answer for any real name is Supported. Answering 'not set' for all six is Unsupported.",
  "modes.decsclm":
    "In an app we turn smooth scrolling on and off and take pictures while nine lines move. Supported means the text moves across the screen only with mode 4 on. Unsupported means it jumps either way, or mode 4 is permanently off. If it jumps although mode 4 is known, three timed scrolls must take twice as long with it on. In a library no scroll is drawn. 'Permanently off', insert mode changing, or 'unknown' (0) matching mode 9999 is Unsupported. Anything else is Untestable.",
  "input.csi-u":
    "We check a plain <code>a</code>, then press or encode Ctrl+I. If needed, we enable <code>CSI > 1 u</code>, then <code>CSI > 4 ; 1 f</code> with <code>CSI > 4 ; 2 m</code>. Supported means <code>CSI 105 ; 5 u</code> arrives. Tab or <code>CSI 27 ; 5 ; 105 ~</code> is Unsupported. In tmux, both extended-keys settings are off by default. A library without a key encoder is Untestable.",
  "input.modify-other-keys":
    "We turn on modifyOtherKeys level 2 with <code>CSI > 4 ; 2 m</code> and press or encode Ctrl+I. Supported means <code>CSI 27 ; 5 ; 105 ~</code> or <code>CSI 105 ; 5 u</code> arrives. Unsupported means Tab or another code arrives after a plain <code>a</code> worked. In a library, no change between off and on while cursor-key mode works is Unsupported. Without a key encoder it is Untestable.",
  "input.modify-other-keys-3":
    "We turn on modifyOtherKeys level 3 and press or encode a plain <code>i</code>. Supported means <code>CSI 27 ; 1 ; 105 ~</code> or <code>CSI 105 ; 1 u</code> arrives. Unsupported means a plain <code>i</code> arrives. If we cannot press keys in an app, there is no result. A library without a key encoder is Untestable.",
  "extensions.kitty-graphics":
    "We ask with a one-pixel image whether the terminal takes Kitty graphics, and send a device attributes request behind it. OK is Supported. An error, or no answer before the device attributes, is Unsupported. In tmux and GNU Screen we read the log of the terminal around them: when our test title arrived there and the graphics question didn't, it's Unsupported. When the question arrived, there is no result. We don't check that a picture appears.",
  "extensions.kitty-graphics.transmit":
    "We send a one-pixel image with <code>a=t,f=24</code> and a fresh image number. Supported means the reply gives an image ID and echoes that number. In Warp, where the program chooses the ID, placing the image on screen is Supported.",
  "editing.decrqcra":
    "We write five known characters and ask twice for the checksum of their cells, changing one letter from E to F in between. Supported means both answers carry our request number and the checksum moves by exactly one, up or down. Any other difference is Unsupported, and so is silence while the question right behind it is answered. Inside tmux and GNU Screen, silence is Unsupported only if we also see that the request never reached the terminal around them. Some terminals ship with this switched off. Their reason names the setting, and a run with it on is shown under that setting.",
  "extensions.osc0-icon-title":
    "We set known icon and window labels, send <code>OSC 0</code> with new text and read both once settled. In an app, Supported means the title matches and the icon label changes. Unsupported means the title is wrong or the icon stayed unchanged. Library checks require both labels to match. A library with no icon-name reader is Untestable.",
  "extensions.osc4-palette":
    "We ask for palette color 0 with <code>OSC 4 ; 0 ; ? BEL</code>. A complete <code>rgb:</code> answer is Supported. Silence before device attributes is Unsupported. Where we can take pictures, we also set palette entry 240 to a new color and look at painted cells. If they stay unchanged, although the same color set another way changes them, the result is Unsupported. A library with no starting palette is Supported once it answers after a set.",
  "extensions.osc7-cwd":
    "We send two distinct <code>OSC 7</code> paths after a control path and restore the original. In a library, Supported means both paths read back accurately. Unsupported means a path failed after the control worked. In an app we read the path from a public surface once settled; without one, there is no result.",
  "extensions.osc10-fg-color": oscFgBgMethod("text", 10),
  "extensions.osc11-bg-color": oscFgBgMethod("background", 11),
  "extensions.osc12-cursor-color":
    "We ask for the cursor color with <code>OSC 12</code>. A complete rgb answer is Supported. If nothing comes, we set a test color, ask again and reset it. Silence after that is Unsupported. Where we can take pictures, we also set a new cursor color and look at the cursor. If it keeps its color, although a reference cell in that color looks different, the result is Unsupported.",
  "extensions.osc21-kitty-color":
    "We send <code>OSC 21 ; foreground=? ST</code> and read the answer. Silence before device attributes is Unsupported. In an app, a color answer is Supported, and a key with no value gives no result. Where we can take pictures, we also set a new text color and look at the letters. In a library we set a new color, ask again and restore it: matching ours is Supported, keeping the old value is Unsupported.",
  "extensions.osc52-write":
    "We write fresh text with <code>OSC 52</code> after a control step and restore the clipboard. In an app we press a key, send the write and check the system clipboard independently. In a library we check its clipboard reader or an <code>OSC 52</code> answer. Supported means our exact text arrives.",
  "extensions.osc52-read":
    "We put a fresh value on the clipboard and ask for it with <code>OSC 52</code>. Supported means that value comes back. Silence while other queries answer is Unsupported when reading is allowed or off by default. In Zellij and Herdr we also test with the terminal around them allowing clipboard reads. A different value or an ask-first prompt gives no result.",
  "extensions.osc104-reset-palette":
    "We read palette entry 0 with <code>OSC 4</code>, change it, send <code>OSC 104 ; 0</code> and check again. Supported means the starting color returns. Unsupported means the new color stays. If the set was ignored, there is nothing to reset and the result is Untestable. Where we can take pictures, we also check palette entry 240 on screen.",
  "extensions.osc110-reset-fg": colorResetMethod("text", 110),
  "extensions.osc111-reset-bg": colorResetMethod("background", 111),
  "extensions.osc112-reset-cursor": colorResetMethod("cursor", 112),
  "extensions.osc117-reset-highlight-bg": highlightResetMethod("background", 117),
  "extensions.osc119-reset-highlight-fg": highlightResetMethod("text", 119),
  "extensions.osc720-scroll-up":
    "We fill the scrollback, check that the view can scroll up and back down, then send <code>OSC 720 ; 3 BEL</code>. Supported means the view moves up into the history. Unsupported means it stays at the bottom after the scroll check worked. A library with no viewport reader is Untestable.",
  "extensions.osc5522-clipboard":
    "We ask whether the terminal knows mode 5522 with <code>CSI ? 5522 $ p</code>. When it does, we write text through <code>OSC 5522</code> and read it back through <code>OSC 52</code> and <code>OSC 5522</code>. Supported means both return whole. Answering unknown is Unsupported, except a library whose host app supplies no clipboard reader is Untestable. Permanently off is Unsupported in a library, and in an app if a write stays silent too. Without clipboard-read permission, a known mode gives no result.",
  "extensions.osc777-notify":
    "We send a notification with <code>OSC 777</code> carrying a unique title and body. In an app we watch the desktop for it. In a library we read back what it stored. Unsupported needs a notification that did arrive on the same path. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc3008-context":
    "We start a context with <code>OSC 3008;start=… ST</code> and end the same one again. Supported means a report of the commands the terminal received shows the context we sent. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc22-pointer":
    "We request a pointer shape with <code>OSC 22</code>, then read the reported shape or compare pictures of the pointer. Supported means the reading shows the requested change. An unchanged shape is Unsupported only after we checked that we can see a change. A multiplexer can also be measured by checking whether the command reached the terminal around it. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc9-progress":
    "In an app we set progress to 37%, 73% and 37% again, then clear it. Supported means distinct, repeatable pictures and a clean restore; in Windows Console, the taskbar button must change. Unsupported means the taskbar button or a checked progress bar never changes. In a library or tmux we read back the stored states. Wrong states after changes read back, or storing <code>OSC 9;4</code> as a plain <code>OSC 9</code> notification, is Unsupported.",
}

/** A catalogue entry with the name, the standards, the specification link and the method a reader sees. */
export function withPublicName<T>(id: string, entry: T): T {
  const name = NAMES_OF_QUERY_TESTS[id]
  const tags = TAGS_CORRECTED[id]
  const probe = METHODS_CORRECTED[id]
  const dropSpec = NO_SPECIFICATION.has(id)
  const spec = SPEC_CORRECTED[id]
  if (name === undefined && tags === undefined && probe === undefined && !dropSpec && spec === undefined) return entry
  return {
    ...entry,
    ...(name && { name }),
    ...(tags && { tags }),
    ...(probe && { probe }),
    ...(dropSpec ? { url: undefined } : spec !== undefined ? { url: spec } : {}),
  }
}

/** Every entry of the catalogue, hidden ones too, with its public name and standards. */
export const withPublicNames = <T>(catalog: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(Object.entries(catalog).map(([id, entry]) => [id, withPublicName(id, entry)]))

/** The catalogue's ids a public page may list, in catalogue order. */
export function publicFeatureIds(catalog: Readonly<Record<string, unknown>>): string[] {
  return scoredFeatureIds(Object.keys(catalog))
}

/** The catalogue's entries a public page may list: the entries of publicFeatureIds, in catalogue order. */
export function publicFeatures<T>(catalog: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(publicFeatureIds(catalog).map((id) => [id, withPublicName(id, catalog[id] as T)]))
}
