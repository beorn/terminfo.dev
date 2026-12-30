/**
 * @failure A public card prints the stored reason of an undecided test — "(#30723)", "operator 2026-11-03",
 *   "OpenConsole.exe" — or a sentence that claims something no stored run measured. #45920 A2: an unclear cell shows
 *   one plain sentence chosen by the reason's group from @cpo/term's table, or the dated class sentence when no group
 *   fits (cpo/term 25 Dec, `table.json` sha256 223688cf…).
 * @level l2
 * @consumer docs/data/result-categories.ts (`blankResultSentence`, `blankResultPlainSentence`) and the theme's red mark
 *   chip (A4), which reads the plain sentence and never `noResultDetail.reason`
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import type { PublicContextSummary } from "../docs/data/public-results.ts"
import { NO_RESULT_SENTENCE_TABLE } from "../docs/data/no-result-sentences.ts"
import {
  blankResultSentence,
  noResultClass,
  noResultDetailEligible,
  noResultPlainSentence,
} from "../docs/data/result-categories.ts"

const AT = "2026-12-23T19:00:00.000Z"
const FID = "extensions.osc1-icon"

function summary(reason: string): PublicContextSummary {
  return {
    featureResults: {},
    noResult: { [FID]: "unclear" },
    noResultDetail: { [FID]: { reason, at: AT } },
  } as unknown as PublicContextSummary
}

const card = (reason: string) => blankResultSentence(summary(reason), FID)

/** Nothing a reader may meet, whatever the run stored (cpo/term's test, 25 Dec). */
const FORBIDDEN = [/#\s*\d/, /operator/i, /\.exe/, /\(\s*(19|20)\d{2}/]

describe("#45920 A2: a blank cell's sentence comes from its reason's group, never from the stored text", () => {
  it("prints cpo/term's sentence for the group the stored reason falls in", () => {
    expect(card("answered by the Windows console host conhost.exe, not measured on the terminal")).toBe(
      "Tested on Dec 23, 2026. On Windows, the system's own console answered instead of the terminal.",
    )
    expect(card("no installed input route for this context (#30723)")).toBe(
      "Our test can't make this key press, click or paste here yet.",
    )
    // iTerm2's page has keys pressed by the test, so a mouse row speaks of the mouse only (#45888).
    expect(card("pointer route not yet qualified for this context (#30723): scope failed")).toBe(
      "Our test can't click or move the mouse here yet.",
    )
    expect(
      card("iTerm2 inline images need rendered pixels; this run refused capture geometry: the picture differs"),
    ).toBe(
      "Tested on Dec 23, 2026. This needs a picture of the screen, and the pictures of this run weren't reliable enough.",
    )
    expect(card("OSC 12 did not report the seeded colour, and this run did not observe the painted cursor")).toBe(
      "Tested on Dec 23, 2026. The terminal didn't tell us its color, and we haven't seen yet whether it draws a new one.",
    )
    expect(
      card(
        "Open: OSC 4 colour setup was not proved absent; the reset or colour-stack effect still needs its own readback",
      ),
    ).toBe("Tested on Dec 23, 2026. We haven't read the color again after this command yet.")
    // The run told the two apart: the multiplexer's own answer came first (page review of Dec 28, #45888).
    expect(
      card(
        "The answer came after the multiplexer's own answer to the end marker, so it came from the terminal around it",
      ),
    ).toBe(
      "Tested on Dec 23, 2026. The answer came from the terminal around the multiplexer, not from the multiplexer.",
    )
    expect(card("the cell did not change; this capture cannot separate the multiplexer from its outer terminal")).toBe(
      "Tested on Dec 23, 2026. We can't tell yet whether this came from the multiplexer or from the terminal around it.",
    )
    expect(card("graded from a status reply only; this row is decided by what is painted")).toBe(
      "Tested on Dec 23, 2026. We only have the terminal's reply. We haven't checked what it draws.",
    )
  })

  it("keeps the dated class sentence when the reason fits no group, and never the stored text", () => {
    const reason = "our probe gave up on this one (#30723) before the control ran"
    expect(noResultPlainSentence(reason)).toBeUndefined()
    expect(card(reason)).toBe("Tested on Dec 23, 2026, but the result was unclear.")
  })

  it("lets no card text carry a number in brackets, 'operator', '.exe' or a bracketed date from a reason", () => {
    const stored = [
      "answered by the Windows console host OpenConsole.exe, not measured on the terminal",
      "no reply after the console host's DA1; the host may have swallowed the query",
      "This run doesn't show that the Windows console host conhost.exe passed the commands on unchanged",
      "source answer no longer counts (operator 2026-11-03)",
      "No owned clipboard fixture on this run for this probe; OSC 52 was not sent",
      "No owned desktop notification observer for OSC 9",
      "A line numbering beyond the TOP control shows the viewport scrolled past one screen",
      "OSC 133;D command-finished mark registration",
      "no installed input route for this context (#30723)",
      "our probe gave up on this one (#30723) before the control ran",
    ]
    for (const reason of stored) {
      const text = [noResultPlainSentence(reason), card(reason)].filter(Boolean).join(" ")
      for (const pattern of FORBIDDEN) expect(text, `${reason} -> ${text}`).not.toMatch(pattern)
    }
  })

  it("says the title was read and only the icon name was not, on a reason of its own row", () => {
    // @cpo/term's row stands in front of "title", so the first match settles it and the row needs no exception
    // (their table, 25 Dec 16:00Z): a run that read the title fine must not be told the title could not be read.
    const readOnlyTheIcon =
      "Open: the owned title read proved OSC 0 sets the window title, and the icon-label query (CSI 20 t) got no answer"
    expect(noResultPlainSentence(readOnlyTheIcon)).toBe("We read the window title, but couldn't read the icon name.")
    expect(card(readOnlyTheIcon)).toBe(
      "Tested on Dec 23, 2026. We read the window title, but couldn't read the icon name.",
    )
    expect(noResultPlainSentence("No icon-name readback for OSC 1")).toBe(
      "This test couldn't read the title or the icon name back.",
    )
    expect(noResultPlainSentence("the title carried neither OSC 7 path for the folder")).toBe(
      "We looked for the folder in the window title, and it wasn't there.",
    )
  })

  // xterm.js 6.0.0's stored reasons of Dec 27: its cards said only "the result was unclear" (page review of Dec 27).
  it("gives the reason of three open xterm.js rows in words", () => {
    const open = {
      "DECRPM mode 5: set Ps 0, reset Ps 0; adapter binding xterm reverseVideo; presentation (inverted frame) unmeasured; protocol measured":
        "The library gives us no picture, so we couldn't check whether the colors swap.",
      "Open: our xterm.js adapter leaves windowOptions.setWinLines off, so mode 3 cannot resize its grid; the probe-only adapter option needs its own change under #45557":
        "The library changes its width only when the app allows it, and our test didn't.",
      "Open: text written to the alternate screen was gone after leaving and re-entering it with mode 47, so we cannot tell whether leaving 1047 cleared it.":
        "The test text was already gone from the second screen when we came back with mode 47, so we can't tell whether leaving with mode 1047 clears it.",
    }
    for (const [reason, words] of Object.entries(open)) expect(card(reason)).toBe(`Tested on Dec 23, 2026. ${words}`)
  })

  // #45920 D13 (@cpo/term 25 Dec): a stored "Recognized; effect not tested" row says the terminal answered the
  // question and only our own test did not check the effect, so that card names the day and that sentence — and it is
  // the one reason outside the unclear class whose card may name a day at all.
  it("names the day and the terminal's own answer on a stored recognized row", () => {
    const recognized =
      "Recognized; effect not tested: DECRPM mode 5522 returned reset (Ps 2), and the clipboard effect needs an owned clipboard"
    const version = {
      featureResults: {},
      noResult: { [FID]: "not-allowed" as const },
      noResultDetail: { [FID]: { reason: recognized, at: AT } },
    } as unknown as PublicContextSummary
    expect(noResultClass("probe-todo", recognized)).toBe("not-allowed")
    expect(noResultDetailEligible("not-allowed", recognized)).toBe(true)
    expect(blankResultSentence(version, FID)).toBe(
      "Tested on Dec 23, 2026. The terminal says it knows this, but we haven't tested what it does yet.",
    )
    // A grant or a route that is missing keeps the class sentence and publishes no reason.
    const missing = "Required grant missing: modes.auto-wrap is not admitted"
    expect(noResultDetailEligible("not-allowed", missing)).toBe(false)
    expect(
      blankResultSentence(
        { ...version, noResultDetail: { [FID]: { reason: missing, at: AT } } } as unknown as PublicContextSummary,
        FID,
      ),
    ).toBe("Not tested: our test isn't set up for this yet.")
  })

  // @failure iTerm2's current-directory row said "We couldn't read the title or the icon name here", which it is
  // neither, and Windows Console's bold said only "the result was unclear" (page review of Dec 26, #45888).
  it("gives a reason that belongs to the row, from the runs' own stored reasons", () => {
    for (const [reason, text] of [
      [
        "Hosted Darwin title read does not use System Events",
        "Our test checks this in the window title, and couldn't read the title on the Mac.",
      ],
      [
        "Hosted Darwin title read unavailable for Terminal.app: this run can only read the whole window title, not the title the program set. These results come from a run on our own Mac.",
        "This run could read only the whole window title, not the part a program sets.",
      ],
      [
        'sgr.bold: ink is 1.00x plain: no thicker stroke or brighter ink measured; DECRQSS {"sgr":"0;1"}',
        "The picture doesn't show the change we expected, and we don't know yet why.",
      ],
      [
        "OSC 720: after OSC 720: no-unique-shift (the held crop equals the bottom reference; restored bottom-pressed)",
        "After the command the picture showed the same lines as before, and we don't know yet why.",
      ],
      [
        "after 1049, top: no-unique-shift (0 whole-row shifts match the bottom reference)",
        "We scrolled back, but the pictures don't show clearly which lines came into view.",
      ],
      [
        "Mode 1007 returned 0 after set and 0 after reset. The wheel-to-cursor-key translation remains unmeasured.",
        "It says it doesn't know this mode, and we haven't tried the mouse wheel with it yet.",
      ],
      // Three reasons that only mention scrolling, a view or a feature's name; the card spoke of lines that had
      // scrolled off (page review of Dec 28, #45888).
      [
        "DECSSCLS needs rendered frames; this context exposes no pixel capture callback (a text-only arm keeps its buffer, not its viewport)",
        "This needs timed pictures of the scrolling, and we couldn't take them here.",
      ],
      [
        "Cursor answered; scrollback viewport was not measured",
        "We couldn't check here which lines the window shows after this.",
      ],
      [
        "viewport output hold has no qualified owned viewport reader",
        "We couldn't check here which lines the window shows after this.",
      ],
      [
        "scrollback.scroll-up: no owned capture adapter is installed in this run, so the region fixture cannot be read back",
        "This needs a picture of the screen, and we don't have a usable one.",
      ],
      ["scrollback history could not be read", "We couldn't read the lines that had scrolled off the screen."],
      // Another answer than 0 is not "doesn't know": no sentence of ours claims it.
      [
        "Mode 1007 returned 1 after set and 1 after reset. The wheel-to-cursor-key translation remains unmeasured.",
        undefined,
      ],
      [
        "TERM_FEATURES child environment lacks this run's clean-launch marker and run control",
        "We can't be sure the environment variables we read belong to our test's own window.",
      ],
      [
        "DECRPM mode 2026 returned reset (Ps 2). The rendered hold and release remain unmeasured.",
        "We couldn't show that the screen waits while this mode is on.",
      ],
      [
        "The terminal still owed the answer to an earlier question, so this test could not ask its own",
        "The terminal hadn't answered an earlier question yet, so we couldn't ask this one.",
      ],
      [
        "The cursor positions around the tab do not fit the two letters written",
        "The cursor wasn't where our two letters should have put it.",
      ],
    ] as const)
      expect(noResultPlainSentence(reason), reason).toBe(text)
  })

  it("carries cpo/term's table as it stands", () => {
    expect(NO_RESULT_SENTENCE_TABLE).toHaveLength(63)
    expect(new Set(NO_RESULT_SENTENCE_TABLE.map((group) => group.id)).size).toBe(NO_RESULT_SENTENCE_TABLE.length)
    for (const group of NO_RESULT_SENTENCE_TABLE) {
      expect(() => new RegExp(group.pattern), group.id).not.toThrow()
      expect(group.text.endsWith("."), group.id).toBe(true)
      for (const pattern of FORBIDDEN) expect(group.text, group.id).not.toMatch(pattern)
    }
  })
})
