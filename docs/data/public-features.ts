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

/** No standard defines ligatures; the catalogue's link leads to an opinion on them. It's part of the test's fingerprint. */
const NO_SPECIFICATION: ReadonlySet<string> = new Set(["extensions.font-ligatures"])

/** The catalogue's link leads to a page that describes another command, or not this one (page review of Dec 28, #45888). */
const XTERM_CSI =
  "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_"
const MINTTY_CODES = "https://github.com/mintty/mintty/wiki/CtrlSeqs"
const SPEC_CORRECTED: Readonly<Record<string, string>> = {
  "scrollback.scroll-up": XTERM_CSI,
  "scrollback.scroll-down": XTERM_CSI,
  "extensions.osc7-cwd": "https://iterm2.com/documentation-escape-codes.html",
  // The command the test sends, ESC [ > 1 u, is Kitty's; the fixterms page doesn't have it.
  "input.csi-u": "https://sw.kovidgoyal.net/kitty/keyboard-protocol/",
  "extensions.osc440-audio": MINTTY_CODES,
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
const METHODS_CORRECTED: Readonly<Record<string, string>> = {
  "cursor.reverse-wrap":
    "We print a line that wraps, send backspaces and ask where the cursor is, first with reverse wrap (mode 45) on, then with it off. The newest test does the same over a real line break. Supported means the mode decides, in at least one of the two cases, whether the cursor goes back to the line before. Unsupported means Backspace does the same with the mode on and off.",
  "text.wide.emoji-flags":
    "We write the two characters that make the US flag. In an app we take pictures of the US and the Ukrainian flag, of two plain letters and of a wide character, then write over the second column of each. Supported means each flag is one drawing, two columns wide. Unsupported means its two letters stand side by side. In a library, one cell two columns wide is Supported. Two separate cells, any other width, or nothing drawn although a plain letter reads correctly, is Unsupported. If that letter can't be read, there is no result.",
  "editing.sl":
    "We write ABCDEFGHI and JKLMNOPQR on two rows, then send CSI 2 SP @ to shift left by two columns. We read the cells in a library or compare the app capture with a plainly painted expected image. Both shifted rows followed by two blanks are Supported, and a different library result after we checked that the setup worked or an unchanged app image is Unsupported. An app image that shows two characters inserted instead, drawn plainly for comparison, is Unsupported too. Any other app image gives no result.",
  "modes.alt-scroll-1007":
    "In an app's alternate screen, verify that wheel-up reaches the pane as a mouse report. With mouse reporting off, we turn the wheel with mode 1007 off, on and off again. Supported means arrow keys arrive only while the mode is on. The same answer all three times is Unsupported, because the mode changes nothing. Inside a multiplexer, arrow keys all three times are Unsupported only if the outer terminal's log shows that it sent mouse reports and never got the mode. Otherwise there is no result. In GNU Screen the outer terminal makes the arrow keys itself. There the log has to show our own mouse mode switched on and off again, and never the mode. Each arm ends with a separate keypress to verify the input read. Library results measure recognition through the library's own set and reset replies. They do not measure wheel translation.",
  "modes.utf8-mouse-1005":
    "App: resize the owned window until CSI 18 t reports more than 95 columns, polling every 100 ms for at most 2 s, and verify an SGR mouse click beyond column 95 plus a plain key. With tracking enabled and 1006 reset, click the same position with 1005 set and with it reset. A UTF-8 encoded coordinate with 1005 set and a single legacy byte with it reset is Supported. Where the UTF-8 form comes with the mode off as well, we switch on the SGR form and then 1005. The change from one form to the other is Supported if a made-up mode leaves the SGR form alone. Legacy bytes in both arms after passing position and key checks are Unsupported. Missing or wrong coordinate or key, unchanged size after 2 s, a mouse report after tracking reset, failed size restoration, or any other pair gives no result. Restore the original size with the same bounded polling. The mode-state reply is kept as detail and decides nothing. Library arm: where no mode-state reply comes, a public state or effect read decides.",
  "device.xtgettcap":
    "We ask for the terminfo name and then for the number of colors if the name request does not give a value. If both are refused, we also ask for the clipboard entry (Ms). A valid value for any of the three is Supported. Silence on the requests while the follow-up question is answered is Unsupported. Refusals without a value give no result.",
  "modes.decsclm":
    "In an app we turn smooth scrolling (mode 4) on and off and take pictures while nine lines move. Supported means we see the text on its way only with the mode on. Unsupported means the text jumps with the mode on just as without it, or the app says the mode is permanently off. Where the pictures show a jump although the app names the mode, we time a long scroll with the mode on and off. At least twice as long in all three pairs is Supported. The same time gives no result, unless somebody has read that version's source. In a library we turn the mode on and off and read its replies, and check that insert mode does not change. Supported means it reports on after we turn it on and off after we turn it off. 'Permanently off', the library listing the command as unhandled, or a change to insert mode, is Unsupported. Anything else gives no result.",
  "editing.decrqcra":
    "Seed five known cells, request that rectangle twice and change one cell from E to F between the reads. Both arms check the DCS reply with request ID 1 and four hexadecimal digits, and require the 16-bit checksum to move by exactly 1 under the terminal convention: +1 with the positive-checksum extension, or 65535 with the DEC-compatible negated default. Any other delta is a negative. A device attributes answer with no checksum reply before it is Unsupported. Inside tmux and GNU Screen, silence is Unsupported if the outer terminal's log shows that the request never arrived there. Where a terminal's documentation names a setting or build option that enables DECRQCRA and it is off by default, that terminal's reason names it, and a run with it on decides the row under that named configuration.",
  "extensions.osc777-notify":
    "We send a notification with <code>OSC 777</code> carrying a unique title and body. In an app we watch the desktop for it. In a library we read back what it stored. Unsupported needs a notification that did arrive on the same path. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc3008-context":
    "We start a context with <code>OSC 3008;start=… ST</code> and end the same one again. Supported means a report of the commands the terminal received shows the context we sent. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
  "extensions.osc22-pointer":
    "We request a pointer shape with <code>OSC 22</code>, then read the reported shape or compare pictures of the pointer. Supported means the reading shows the requested change. An unchanged shape is Unsupported only after we checked that we can see a change. A multiplexer can also be measured by checking whether the command reached the terminal around it. Some terminals keep a report of the commands they don't handle. There, Unsupported means the report names this command and a made-up one, and leaves out a command the terminal knows. A command missing from the report gives no result.",
}

/** A catalogue entry with the name, the standards and the method a reader sees. */
export function withPublicName<T>(id: string, entry: T): T {
  const name = NAMES_OF_QUERY_TESTS[id]
  const tags = TAGS_CORRECTED[id]
  const probe = METHODS_CORRECTED[id]
  if (name === undefined && tags === undefined && probe === undefined) return entry
  return { ...entry, ...(name && { name }), ...(tags && { tags }), ...(probe && { probe }) }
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
