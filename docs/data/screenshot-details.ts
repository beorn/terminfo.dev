/**
 * Fixed allowlist of reviewed screenshot comparison sentences shown in Technical details (#34529 Piece 117):
 * 28 approved as stored (numbers left open) + 3 rewritten on the page. Never an open prefix pattern; anything
 * unlisted stays off the page and is named in the build log.
 */
const APPROVED_SCREENSHOT_DETAIL_PATTERNS: readonly RegExp[] = [
  /^Drew a colored cell without synchronized output and again with synchronized output turned on\. The cell stayed hidden while the mode was on and appeared once it was turned off\.$/,
  /^Scrolled up to older lines, printed new ones, and compared pictures of the view\. The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there\.$/,
  /^Cleared the history, wrote \d+ lines past the bottom of the screen, and scrolled to the top\. Scrolling to the top showed all \d+ extra lines retained in the history\.$/,
  /^Scrolled up to see the older lines, sent ESC \[ 3 J, wrote one more line, and scrolled up again\. Only the line written after ESC \[ 3 J was there, so the older lines were erased\.$/,
  /^Wrote lines past the bottom of the screen and scrolled up, matching the picture against the same lines drawn fresh\. Scrolling up showed \d+ written lines above the bottom\.$/,
  /^Wrote lines past the bottom of the screen, sent OSC 720, and compared the view with scrolling up using the app's own scroll key\. The view stayed at the bottom after OSC 720, while scrolling up with the key did show older lines\.$/,
  /^Wrote lines into the first screen's history, filled the second screen until lines left it, went back, and scrolled up\. The first screen came back unchanged and the history held only its own \d+ lines\.$/,
  /^Scrolled nine lines three times with mode 4 on and three times with it off, changing the order once, and watched where the lines were in between\. The lines jumped straight to the new place every time, with mode 4 on just as with it off\.$/,
  /^Turned the mouse wheel up before and after ESC \[ 3 J\. Before it the older lines came into view; after it the screen didn't move\.$/,
  /^Had the app mark two lines itself with its own menu command, and sent this command on two other lines\. The app's own marks showed up both times, but this command left none\.$/,
  /^Scrolled nine lines with mode 4 off and with mode 4 on, comparing where the marker landed against a paced scroll\. With mode 4 on, the marker jumped straight to the end just as with it off\. Asked about mode 4, the terminal answers \d+: it doesn't know it\.$/,
  /^Watched the whole window across three rounds of our own brief flash, a made-up command, and OSC 555\. The window stayed unchanged after OSC 555 in all three rounds, while our own brief flash showed before and after every round\.$/,
  /^Scrolled into history and wrote new output while watching the viewport\. The screen returned to the bottom instead of holding its scrolled position\.$/,
  /^Sent one message with OSC 99, two with OSC 9 and one more with OSC 99, and compared pictures of the whole window\. Only the two OSC 99 messages appeared\.$/,
  /^Took pictures with the mouse pointer over the window, outside it, after a made-up shape name, and after asking for “crosshair”\. The pointer changed its shape for “crosshair”, and the made-up name changed nothing\.$/,
  /^Wrote lines past the bottom of the screen and scrolled up with the mouse wheel, matching the pictures against the same lines drawn fresh\. We read back \d+ lines of history; we didn't reach the end of the history\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and checked when it appeared\. The block appeared right away while the mode was still on, all three times, just as without it\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and checked when it appeared\. The block stayed hidden while the mode was on and appeared once it was turned off, all three times; left open, the app lets go by itself after about \d+ ms\.$/,
  /^Drew a colored block three times with synchronized output on and three times with it off, changing the order once, and took pictures of the window each time\. The output appears at once, although the program asked the terminal to hold it back\.$/,
  /^Drew a colored cell without synchronized output and again with synchronized output turned on\. The cell appeared while the mode was still on, just as without it\.$/,
  /^Scrolled nine lines three times with mode 4 on and three times with it off, changing the order once, and watched where the lines were in between\. The lines jumped straight to the new place every time, with mode 4 on just as with it off; the app names the mode when asked, but does nothing with it\.$/,
  /^Scrolled nine lines with mode 4 off and with mode 4 on, comparing where the marker landed against a paced scroll\. With mode 4 on, the marker jumped straight to the end just as with it off\.$/,
  /^Scrolled up with the mouse wheel to read the first screen's history, switched to the alternate screen and filled it past one screen, then switched back and scrolled up again\. The first screen came back unchanged, and we read back the same \d+ lines of its history with none from the alternate screen; we didn't reach the end of the history\.$/,
  /^Scrolled up with the mouse wheel, printed new lines, and compared pictures of the view\. The older lines stayed in place, also when the new ones came inside a synchronized update; back at the bottom, the new ones were there\.$/,
  /^Tested the command that marks the start of a prompt \(OSC 133;A\) first, since the set cannot work without it\. The terminal doesn't take the command that marks the start of a prompt \(A\), and the set needs it\.$/,
  /^Tested the command that marks the start of a prompt \(OSC 633;A\) first, since the set cannot work without it\. The terminal doesn't take the command that marks the start of a prompt \(A\), and the set needs it\.$/,
  /^Took pictures for two seconds after the command, the first one \d+ ms after it\. None of them showed a flash\.$/,
  /^Wrote lines into the first screen's history, filled the second screen until lines left it, went back, and scrolled up\. Scrolling up showed \d+ lines, and some of them were written on the second screen\.$/,
]

const REWRITTEN_SCREENSHOT_DETAILS: readonly {
  readonly match: RegExp
  readonly render: (m: RegExpMatchArray) => string
}[] = [
  {
    match:
      /^Captured the viewport at the bottom and scrolled into history before sending OSC 720\. After OSC 720, the viewport matched the bottom frame and did not scroll up\.$/,
    render: () =>
      "We took pictures of the bottom and of the older lines, then sent OSC 720. After it, the picture was the same as at the bottom.",
  },
  {
    match:
      /^Pointer cursor matched the baseline after OSC 22\. Compared pointer-cursor captures after OSC 22 with the baseline capture\.$/,
    render: () =>
      "We took pictures of the mouse pointer before and after OSC 22 asked for “crosshair”. The pointer looked the same.",
  },
  {
    match:
      /^(Read back \d+ lines of history with the mouse wheel, sent ESC \[ 3 J, and tried the mouse wheel again\. The older lines are gone, and the screen stays as it was\.) In the picture, lines above that are not from our test are painted over\.$/,
    render: (m) => m[1]!,
  },
]

const REJECTED_SCREENSHOT_DETAILS: readonly RegExp[] = [
  /^The test sent \d+ sequences and got \d+ replies\. That can't show whether the feature works here\.$/,
]

const UNSAFE_METHOD_DETAIL_TEXT = /(?:(?:^|\s)(?:\/(?:Users|home|var|hh|tmp|etc|opt|usr)\/|~\/|[A-Za-z]:\\)|\x1b)/

const LEGACY_METHOD_DETAIL_PREFIX =
  /(?:text snapshot|console host's buffer|not from its pixels|^Compared |^Checked |^Sampled )/i

/** Returns the visitor-safe method comparison sentence for Technical details, or undefined if not approved. */
export function methodDetailsTextFor(evidence: readonly string[] | undefined): string | undefined {
  if (!evidence || evidence.length === 0) return undefined
  const joined = evidence.join(" ").replace(/\s+/g, " ").trim()
  if (!joined || UNSAFE_METHOD_DETAIL_TEXT.test(joined)) return undefined
  for (const rewrite of REWRITTEN_SCREENSHOT_DETAILS) {
    const matched = joined.match(rewrite.match)
    if (matched) return rewrite.render(matched)
  }
  if (APPROVED_SCREENSHOT_DETAIL_PATTERNS.some((pattern) => pattern.test(joined))) return joined
  const first = evidence[0] ?? ""
  if (LEGACY_METHOD_DETAIL_PREFIX.test(first)) return joined
  return undefined
}

/**
 * Returns the raw evidence string when a screenshot cell carries an unreviewed comparison sentence that is neither
 * approved nor explicitly excluded, so the build can log it for review without stopping (#34529 Piece 117).
 */
export function unreviewedScreenshotDetails(evidence: readonly string[] | undefined): string | undefined {
  if (!evidence || evidence.length === 0) return undefined
  const joined = evidence.join(" ").replace(/\s+/g, " ").trim()
  if (!joined) return undefined
  if (methodDetailsTextFor(evidence) !== undefined) return undefined
  if (REJECTED_SCREENSHOT_DETAILS.some((pattern) => pattern.test(joined))) return undefined
  return joined
}
