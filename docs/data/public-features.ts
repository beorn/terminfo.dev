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
const XTERM_ESC = "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Controls-beginning-with-ESC"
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
  "text.hts": XTERM_ESC,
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
  "cursor.shape": ["vt510"],
  "cursor.save-restore": ["vt100"],
  "modes.application-keypad": ["vt100"],
  "scrollback.set-region": ["vt100"],
  "scrollback.decstbm": ["vt100"],
  "scrollback.decstbm-reset": ["vt100"],
  "reset.soft": ["vt220", "vt510"],
  "editing.decic": ["vt510", "xterm-extensions"],
  "editing.decdc": ["vt510", "xterm-extensions"],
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

const METHODS_CORRECTED: Readonly<Record<string, string>> = {
  "cursor.reverse-wrap":
    "We print a line that wraps, send backspaces and ask where the cursor is, first with reverse wrap (mode 45) on, then with it off. The newest test does the same over a real line break. Supported means the mode decides, in at least one of the two cases, whether the cursor goes back to the line before. Unsupported means Backspace does the same with the mode on and off.",
  "text.wide.emoji-flags":
    "We write the two characters that make the US flag. In an app we take pictures of the US and the Ukrainian flag, of two plain letters and of a wide character, then write over the second column of each. Supported means each flag is one drawing, two columns wide. Unsupported means its two letters stand side by side. In a library, one cell two columns wide is Supported. Two separate cells, any other width, or nothing drawn although a plain letter reads correctly, is Unsupported. If that letter can't be read, there is no result.",
  "editing.sl":
    "We write ABCDEFGHI and JKLMNOPQR on two rows and ask the terminal to move them two columns to the left (CSI 2 SP @). In a library we read the cells, in an app we compare its picture with one we painted plainly. Supported means both rows moved and two blanks follow them. Unsupported means nothing moved, or the app inserted two characters instead, or a library shows something else although the rows were written correctly before. Any other picture gives no result.",
  "editing.decsace":
    "We mark the same cells inverse twice, first as a rectangle and then as a run of text, using <code>DECSACE</code> 2 and 0. In a library, a 2 by 2 block then a run is Supported, and the same shape both times is Unsupported. In an app, two different pictures are Supported. Where DECCARA marks nothing, it is Untestable.",
  "modes.alt-scroll-1007":
    "In an app we switch to the second screen and check first that the wheel reaches our program as a mouse report. Then we switch mouse reports off and turn the wheel three times: with mode 1007 off, on and off again. Supported means arrow keys arrive only while the mode is on. The same answer all three times is Unsupported, because the mode changes nothing. Inside a multiplexer that needs one more proof: the log of the terminal around it shows our mouse mode, but never mode 1007. Otherwise there is no result. In a library we only see whether it reports the mode as on and off, not what the wheel does.",
  "modes.color-scheme-reporting":
    "We turn on color scheme reports with mode 2031 and ask for its state. On macOS we switch between light and dark and watch for <code>CSI ? 997</code> reports. Elsewhere in an app, 'not recognized' with silence on <code>CSI ? 996 n</code> while device attributes still answer is Unsupported. In a library, on then off is Supported, and 'permanently off' is Unsupported.",
  "modes.utf8-mouse-1005":
    "In an app we make the window wider than 95 columns, because the older mouse form can't count further. We check that a click out there and a plain key arrive. Then we click the same place with mode 1005 on and off. Supported means the position arrives as UTF-8 with the mode on and in the old one-byte form with it off. Some apps always use the UTF-8 form. There we switch on another form (SGR) first, and Supported means that mode 1005 changes it back while a made-up mode doesn't. The old form both times is Unsupported. A missing click or key, a wrong position, or a window that didn't change its size gives no result. In a library we read the mode's state, or its effect where it doesn't report one.",
  "device.xtgettcap":
    "We ask for the terminfo name and then for the number of colors if the name request does not give a value. If both are refused, we also ask for the clipboard entry (Ms). A valid value for any of the three is Supported. Silence on the requests while the follow-up question is answered is Unsupported. Refusals without a value give no result.",
  "modes.decsclm":
    "In an app we turn smooth scrolling (mode 4) on and off and take pictures while nine lines move. Supported means we see the text on its way only with the mode on. Unsupported means the text jumps with the mode on just as without it, or the app says the mode is permanently off. Where the pictures show a jump although the app names the mode, we time a long scroll with the mode on and off. At least twice as long in all three pairs is Supported. The same time gives no result, unless somebody has read that version's source. In a library we turn the mode on and off and read its replies, and check that insert mode does not change. Supported means it reports on after we turn it on and off after we turn it off. 'Permanently off', the library listing the command as unhandled, or a change to insert mode, is Unsupported. Answering 'unknown' (0) is also Unsupported when the library gives the same answer for the made-up mode 9999 while it recognizes a known mode (1006). Anything else gives no result.",
  "extensions.kitty-graphics":
    "We ask with a one-pixel image whether the terminal takes Kitty graphics, and send a device attributes request behind it. OK is Supported. An error, or no answer before the device attributes, is Unsupported. In tmux and GNU Screen we read the log of the terminal around them: when our test title arrived there and the graphics question didn't, it's Unsupported. When the question arrived, there is no result. We don't check that a picture appears.",
  "extensions.kitty-graphics.transmit":
    "We send a one-pixel image with <code>a=t,f=24</code> and a fresh image number. Supported means the reply gives an image ID and echoes that number. In Warp, where the program chooses the ID, placing the image on screen is Supported.",
  "editing.decrqcra":
    "We write five known characters and ask twice for the checksum of their cells, changing one letter from E to F in between. Supported means both answers carry our request number and the checksum moves by exactly one, up or down. Any other difference is Unsupported, and so is silence while the question right behind it is answered. Inside tmux and GNU Screen, silence is Unsupported only if we also see that the request never reached the terminal around them. Some terminals ship with this switched off. Their reason names the setting, and a run with it on is shown under that setting.",
  "extensions.osc12-cursor-color":
    "We ask for the cursor color with <code>OSC 12</code>. Any color answer is Supported. After silence we set a test color and ask again. In an app we also look at the painted cursor where we can take pictures. In a library, matching our color is Supported.",
  "extensions.osc117-reset-highlight-bg": highlightResetMethod("background", 117),
  "extensions.osc119-reset-highlight-fg": highlightResetMethod("text", 119),
  "extensions.osc777-notify":
    "We send a notification with <code>OSC 777</code> carrying a unique title and body. In an app we watch the desktop for it. In a library we read back what it stored. Unsupported needs a notification that did arrive on the same path. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc3008-context":
    "We start a context with <code>OSC 3008;start=… ST</code> and end the same one again. Supported means a report of the commands the terminal received shows the context we sent. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc22-pointer":
    "We request a pointer shape with <code>OSC 22</code>, then read the reported shape or compare pictures of the pointer. Supported means the reading shows the requested change. An unchanged shape is Unsupported only after we checked that we can see a change. A multiplexer can also be measured by checking whether the command reached the terminal around it. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc9-progress":
    "In an app we set progress to 37%, 73% and 37% again. Supported means the two percentages give distinct, repeatable pictures and clearing progress restores the window. A window that is still fading is read again until it shows the exact starting picture, five pictures at most, because a program may need longer to clear than one picture allows. When the captured surface shows no change, the probe gives no result. In the classic Windows console we look at its taskbar button. Our own progress signal must show there at the start and at the end, and the made-up OSC 9;7999 must change nothing. Supported means OSC 9;4 shows the same progress there and takes it away again. Unsupported means the button never changes. In a library or tmux we read back the stored percentages, busy state and cleared state, and a wrong state after we checked that the percentage changes read back is Unsupported.",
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
