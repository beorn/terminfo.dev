/**
 * #48916 (@cto 429184f6): a library may need one value from the app that uses it, such as a color or the size of a cell,
 * and do the rest itself. That result is the library's own, and its row says which value came from the app. Where the
 * app has to act or write the answer, the row is Untestable instead (probe-defs library-app-rows.ts).
 */
import { tmuxRowNote } from "./tmux-settings.ts"

const COLORS = [
  "extensions.osc4-palette",
  "extensions.osc104-reset-palette",
  "extensions.osc110-reset-fg",
  "extensions.osc111-reset-bg",
  "extensions.osc112-reset-cursor",
] as const

/** The library knows the mode and tells the app; the app turns a click into the code (page review of Dec 27, #45888). */
const MOUSE_MODES = [
  "modes.mouse-tracking",
  "modes.mouse-all",
  "modes.mouse-sgr",
  "modes.utf8-mouse-1005",
  "input.button-event-mouse",
  "input.x10-mouse",
  "input.urxvt-mouse",
  "input.pixel-mouse",
] as const

/** What a library keeps of the lines that left its screen. */
const HISTORY = [
  "scrollback.accumulate",
  "scrollback.alt-screen",
  "scrollback.total-lines",
  "scrollback.viewport-hold-output",
  "erase.screen.scrollback",
] as const

/** The rows whose words aren't "the app supplies …". */
const OWN_WORDS: Readonly<Record<string, string>> = {
  "UTF-8 mode": "the app switches UTF-8 on",
  "the clicks": "the app sends the clicks",
  // #34529 Piece 126 item 2: libraries with no keypad encoder store DECKPAM/DECKPNM and leave key encoding to the app.
  "the keys": "the app sends the keys",
  // vterm.js 0.17.1, src/screen.ts 2966 and 4365: constants, not the package's version.
  "a fixed version": "the version in the answer is a fixed text",
  // vterm.js 0.17.1, src/screen.ts 1757-1762: start values; a program can set another, the app that uses it can't.
  "a fixed font size": "starts with a fixed size, 12; it doesn’t know the real font",
  "a fixed language": "starts with a fixed language, en_US.UTF-8; it doesn’t know the real one",
  // libghostty-vt 1.1.0, stream_terminal.zig Effects (#48916, @cto ee7eb947): the library asks and sends, our app answers.
  "the device's values": "the app supplies the values; ours gave the library’s defaults",
  "light or dark": "the app says light or dark; ours said dark",
  "the reports": "the library answers once the app takes the reports",
  // vt100 0.18.1, src/parser.rs (#48916, @cto c28a7652): Parser::new demands the number, Parser::default() passes 0.
  "the history's length":
    "the app says how many lines to keep; measured with 1000. The short start, Parser::default(), keeps none",
  // Kitty 0.51.1, tried on Dec 29: Screen() without the number kept 24 of 60 lines on 24 rows (#48916, @cto 37d5ac9c).
  "the history's length, Kitty": "measured with 1000 lines; by itself it keeps as many as the screen has",
}

const APP_SUPPLIES: Readonly<Record<string, readonly { readonly value: string; readonly ids: readonly string[] }[]>> = {
  alacritty: [
    { value: "the clicks", ids: MOUSE_MODES },
    { value: "the keys", ids: ["modes.application-keypad"] },
    { value: "the color", ids: COLORS },
    { value: "the cell size", ids: ["device.xtwinops-14"] },
  ],
  "ghostty-native": [
    { value: "the size", ids: ["device.xtwinops-14", "device.xtwinops-16", "device.xtwinops-18"] },
    { value: "the device's values", ids: ["device.primary-da", "device.secondary-da", "device.tertiary-da"] },
    { value: "light or dark", ids: ["device.dsr-996-color-scheme"] },
    { value: "the reports", ids: ["extensions.osc7501-query"] },
  ],
  libvterm: [
    { value: "the clipboard's text", ids: ["extensions.osc52-read", "extensions.osc52-clipboard"] },
    {
      value: "UTF-8 mode",
      ids: ["charsets.utf8", "text.wide.cjk", "text.wide.emoji", "text.combining", "unicode.east-asian-ambiguous"],
    },
  ],
  vterm: [
    { value: "a fixed version", ids: ["device.xtversion", "extensions.osc702-version"] },
    { value: "a fixed font size", ids: ["extensions.osc7770-font-size", "extensions.osc7777-font-window-size"] },
    { value: "a fixed language", ids: ["extensions.osc701-locale"] },
    { value: "the clicks", ids: MOUSE_MODES },
    { value: "the keys", ids: ["modes.application-keypad"] },
    {
      value: "the cell size",
      ids: [
        "device.xtwinops-14",
        "device.xtwinops-16",
        "extensions.osc1337-cellsize",
        "extensions.osc776-cell-size",
        "extensions.sixel-geometry-report",
      ],
    },
  ],
  "vt100-rust": [
    { value: "the clicks", ids: MOUSE_MODES },
    { value: "the keys", ids: ["modes.application-keypad"] },
    {
      value: "the history's length",
      ids: HISTORY,
    },
  ],
  vt100: [{ value: "the keys", ids: ["modes.application-keypad"] }],
  vt220: [{ value: "the keys", ids: ["modes.application-keypad"] }],
  kitty: [
    { value: "the cell size", ids: ["device.xtwinops-14", "device.xtwinops-16"] },
    { value: "the history's length, Kitty", ids: HISTORY },
  ],
  wezterm: [
    { value: "the name", ids: ["device.xtversion", "device.xtgettcap"] },
    {
      value: "the cell size",
      ids: [
        "device.xtwinops-14",
        "device.xtwinops-16",
        "extensions.osc1337-cellsize",
        "extensions.sixel-geometry-report",
      ],
    },
  ],
}

/** What a Supported row's run says beside it: "the app supplies the color" for a library, tmux's focus setting. */
export function appSuppliesNote(
  subject: Parameters<typeof tmuxRowNote>[0],
  featureId: string,
  status: string | undefined,
): string | undefined {
  if (subject?.kind === "mux") return tmuxRowNote(subject, featureId, status)
  if (status !== "supported" || subject?.kind !== "lib" || !subject.id) return undefined
  // No library reads the system's clipboard: the app gives it the text, and the library adds the markers.
  if (featureId === "extensions.clipboard-paste") return "the app supplies the text"
  const row = APP_SUPPLIES[subject.id]?.find(({ ids }) => ids.includes(featureId))
  if (!row) return undefined
  return OWN_WORDS[row.value] ?? `the app supplies ${row.value}`
}

/**
 * #48916 (@cto 98d1ad3b7d): what a reader has to know about how we ran a library, said once at the top of its page.
 * Each line names what differs, because "our own settings" made readers doubt every row (page review of Dec 27). Take a
 * library out as soon as its Termless adapter starts it as it ships.
 */
const RUN_NOTES: Readonly<Record<string, string>> = {
  wezterm:
    "We measured tattoy-wezterm-term, the Tattoy project’s copy of WezTerm’s library, with a few small changes of our own.",
  libvterm: "We measured our own build of this library, with one small repair for clipboard text.",
}

export function libraryRunNote(backendId: string): string | undefined {
  return RUN_NOTES[backendId]
}

/**
 * What a red card owes its reader beside our measurement, read in the program's source at the measured version.
 * libvterm 0.3.3, src/state.c: SCROLLREGION_LEFT/RIGHT bound scrolling (508), the text loop wraps at THISROWWIDTH (387).
 * WezTerm's library: terminalstate/performer.rs:788. tmux 3.8a: input.c:2503 and tty.c:3115 (SGR 59, terminfo's "ol"),
 * input.c:342 and tmux.1 extended-keys (a program has to ask).
 */
const WEZTERM_DROPS_THE_READ =
  "The library drops a request to read the clipboard (terminalstate/performer.rs, line 788), so an app that uses it can’t answer it either."

const FROM_SOURCE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "lib libvterm": {
    "modes.left-right-margin":
      "libvterm keeps the margins and scrolls inside them, but its text runs past the right one.",
  },
  // vte 0.15.0, src/ansi.rs: 21 is CancelBold, 4:2 DoubleUnderline (page review of Dec 29, #45888).
  "lib alacritty": {
    "sgr.underline.double": "The library reads this code as “bold off”. ESC [ 4:2 m sets a double underline.",
  },
  // @xterm/addon-progress 0.2.0, src/ProgressAddon.ts: registerOscHandler(9, …); @xterm/addon-clipboard handles OSC 52.
  "lib xtermjs": {
    "extensions.osc9-progress": "The official add-on @xterm/addon-progress handles it.",
    "extensions.osc52-write": "The official add-on @xterm/addon-clipboard handles it.",
    "extensions.osc52-read": "The official add-on @xterm/addon-clipboard handles it.",
    "extensions.osc52-clipboard": "The official add-on @xterm/addon-clipboard handles it.",
  },
  "lib ghostty-native": {
    "extensions.sixel-da1":
      "The app supplies the values of this answer. The library’s defaults, which ours gave, don’t name Sixel.",
    "extensions.osc5-special-color": "A program with its own handler gets the command.",
  },
  "lib wezterm": {
    "extensions.osc52-read": WEZTERM_DROPS_THE_READ,
    "extensions.osc52-clipboard": WEZTERM_DROPS_THE_READ,
  },
  "mux tmux": {
    "sgr.underline-color-reset":
      "tmux knows this command. It passes it on only to a terminal whose terminfo entry has the code “ol”; the terminal in our test has none.",
    "input.csi-u": "With both settings on, a program still has to ask for these codes, with ESC [ >4;2m.",
  },
  // Herdr 0.9.5: DECRPM ?5522 returns Ps=0 because clipboard_read is null, while clipboard_write is wired (Piece 133).
  "mux herdr": {
    "extensions.osc5522-clipboard":
      "Herdr answers that it doesn't support this protocol. Its source code does accept clipboard writes sent this way; we haven't tested that.",
  },
}

export function noteFromSource(
  subject: { readonly kind?: string | null; readonly id?: string | null } | undefined,
  featureId: string,
  status: string | undefined,
): string | undefined {
  return status === "unsupported" ? FROM_SOURCE[`${subject?.kind} ${subject?.id}`]?.[featureId] : undefined
}

/**
 * Libraries that give every command they don't handle to the app through one public callback per kind (libvterm's
 * fallbacks, the vt100 crate's Callbacks: `unhandled_osc`, `unhandled_csi`). Their red card says so: the app can still do it (page review of Dec 27, #45888).
 */
export function handsUnhandledToApp(
  subject: { readonly kind?: string | null; readonly id?: string | null } | undefined,
) {
  return subject?.kind === "lib" && (subject.id === "libvterm" || subject.id === "vt100-rust")
}

/**
 * xterm.js passes nothing on by itself, but an app can add a handler for any command: `parser.registerOscHandler`,
 * `registerCsiHandler`, `registerDcsHandler` and `registerEscHandler` in its public typings (6.0.0, #34529).
 */
export function takesHandlersFromApp(
  subject: { readonly kind?: string | null; readonly id?: string | null } | undefined,
) {
  return subject?.kind === "lib" && subject.id === "xtermjs"
}
