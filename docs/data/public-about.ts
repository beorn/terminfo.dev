/**
 * Sentences of a terminal's About text that no page shows. They say in words what the result cards show, or they point
 * at our own set-up (page review of Dec 28, #45888). `content/terminals.json` is part of the test's fingerprint, so the
 * sentences stay there until the next test version takes them out; until then this list does.
 */
export const NOT_SHOWN: Readonly<Record<string, readonly string[]>> = {
  // Its manifest names two authors.
  alacritty: [" by <strong>Joe Wilm</strong>"],
  ghostty: [
    "\n<p>Ghostty documents support for the Kitty keyboard and graphics protocols, OSC 8 hyperlinks, and Unicode grapheme clustering. Individual features on this site are reported from selected app or parser runs.</p>",
  ],
  "ghostty-native": [
    ": escape sequences are fed to the parser and its replies and programmatic state are checked. It is not an app-rendering test",
  ],
  "terminal-app": [
    "\n<p>In our run it showed UTF-8 text, 256 colors and 24-bit color. The Kitty keyboard protocol, Kitty graphics and Sixel didn't work.</p>",
  ],
  cursor: [
    " and supports OSC 633 shell integration",
    "\n<p>In the macOS configuration tested here, the terminal negotiated all five Kitty keyboard flags. The probe checks which flags the terminal accepts. It does not check every keystroke an application might receive. The separate Kitty graphics test returned Unsupported.</p>",
  ],
  "com.microsoft.VSCode": [
    "\n<p>In the macOS configuration tested here, the terminal negotiated all five Kitty keyboard flags. The probe checks which flags the terminal accepts. It does not check every keystroke an application might receive. The separate Kitty graphics test returned Unsupported.</p>",
  ],
  rex: ["\n<p>Rex is tracked as its own terminal context when results are available.</p>"],
  screen: [" Where turning them on changes a result, the result says so and names the setting."],
  // It has no character sets: its own rows for line drawing and G0/G1 are red.
  vt100: [
    " focused on the original DEC VT100’s monochrome screen, cursor movement, scroll regions, and character sets",
  ],
  libvterm: [" These observations describe the pinned fork in the run receipt, not the current Neovim application."],
  "vt100-rust": [
    "\n<p>These results measure the parser library’s state and replies. They do not describe a standalone terminal application or its rendering.</p>",
  ],
  wezterm: [
    "\n<p>WezTerm supports the kitty keyboard protocol (once <code>enable_kitty_keyboard</code> is switched on), kitty graphics protocol, sixel, OSC 8 hyperlinks and Unicode grapheme clustering.</p>",
  ],
  xterm: [
    "<p>To ask xterm for its name and version, send the <code>XTVERSION</code> query. The primary device attributes reply (<code>DA1</code>) describes the terminal class and its advertised capabilities.</p>",
  ],
}

/** The single public display name for Cursor after its rename to Grok Build. */
export const GROK_BUILD_LABEL = "Grok Build (formerly Cursor)"

/** Public display label for a terminal catalog entry. */
export const publicTerminalLabel = (id: string, label: string): string => (id === "cursor" ? GROK_BUILD_LABEL : label)

const CURSOR_ABOUT_LINK = '<a href="/terminals/cursor" class="hover-link">Cursor</a>'
const GROK_BUILD_ABOUT_LINK = `<a href="/terminals/cursor" class="hover-link">${GROK_BUILD_LABEL}</a>`

/** Short descriptions for library pages that would otherwise inherit their app's entry in content/terminals.json (#34529). */
const LIBRARY_DESCRIPTIONS: Readonly<Record<string, string>> = {
  alacritty: "Alacritty’s Rust terminal library (alacritty_terminal), tested without a window.",
  wezterm: "WezTerm’s Rust terminal library (tattoy-wezterm-term fork), tested without a window.",
  "headless-kitty": "Kitty’s terminal screen library (kitty.fast_data_types), tested without a window.",
}

/** About-fold texts for library pages that would otherwise inherit their app's entry in content/terminals.json (#34529). */
const LIBRARY_ABOUT: Readonly<Record<string, string>> = {
  alacritty:
    '<p><strong>alacritty_terminal</strong> is the Rust library inside <a href="/terminals/app-alacritty" class="hover-link">Alacritty</a>, tested here without a window or renderer. The Alacritty application has <a href="/terminals/app-alacritty" class="hover-link">a page of its own</a>.</p>',
  wezterm:
    '<p>This page measures <code>tattoy-wezterm-term</code>, the Tattoy project’s Rust fork of WezTerm’s terminal library, tested without a window. The WezTerm application has <a href="/terminals/app-wezterm" class="hover-link">a page of its own</a>.</p>',
  "headless-kitty":
    '<p>This page measures Kitty’s own screen library (<code>kitty.fast_data_types</code>), tested without a window. The Kitty application has <a href="/terminals/kitty" class="hover-link">a page of its own</a>.</p>',
}

/** A terminal's short description as the pages show it. */
export const publicDescription = (slug: string, description: string, kind?: string): string => {
  if (kind === "lib" && LIBRARY_DESCRIPTIONS[slug]) return LIBRARY_DESCRIPTIONS[slug]!
  return slug === "xterm-js" ? description.replace(/\bCursor\b/, GROK_BUILD_LABEL) : description
}

/** An About text as the pages show it. */
export const publicAbout = (body: string, slug?: string, kind?: string): string => {
  if (kind === "lib" && slug && LIBRARY_ABOUT[slug]) return LIBRARY_ABOUT[slug]!
  const cleaned = Object.values(NOT_SHOWN)
    .flat()
    .reduce((text, sentence) => text.replace(sentence, ""), body)
  return slug === "xterm-js" ? cleaned.replace(CURSOR_ABOUT_LINK, GROK_BUILD_ABOUT_LINK) : cleaned
}
