import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { classifyUntestableCause } from "../docs/data/run-trace.ts"
import { NOT_TESTED } from "../docs/data/not-tested.ts"

describe("Piece 121 point 4c: iTerm2 OSC 52 read and other lost Untestable reasons", () => {
  it("classifies iTerm2 clipboard-read prompt as clipboard-read-asks-user and shows its own reason on the card", () => {
    const rawReason =
      "Untestable (no setup): iTerm2 asks before a program may read the clipboard. Allowing it for good needs an administrator’s password, so our test can’t get past the question."
    const cause = classifyUntestableCause("extensions.osc52-read", "term", rawReason)
    expect(cause).toBe("clipboard-read-asks-user")
    const card = buildCardModel({
      status: "untestable",
      featureId: "extensions.osc52-read",
      featureName: "Clipboard read (OSC 52)",
      shortSubjectName: "iTerm2",
      subjectKind: "term",
      assertionType: "clipboard",
      declaredSequence: "ESC ] 52 ; c ; ? BEL",
      expectedSentence: "",
      untestableCause: cause,
    } as never)
    expect(card.closing).toBe(
      "iTerm2 asks before a program may read the clipboard, and our test can’t answer that question for the user.",
    )
  })

  it("preserves DECCARA unchanged-with-both-extents and no-sound-output instead of collapsing to no-readback-surface", () => {
    expect(
      classifyUntestableCause(
        "editing.decsace",
        "term",
        "Untestable (no setup): DECCARA left the text unchanged with both extents. SGR 7 inverted the same cells, so there was no attribute change for DECSACE to control.",
      ),
    ).toBe("prereq-deccara-absent")
    expect(
      classifyUntestableCause(
        "extensions.osc440-audio",
        "term",
        "Untestable (no setup): this machine has no sound output.",
      ),
    ).toBe("no-sound-output")
  })
})

describe("Piece 121 point 4d: Not tested wording for progress bar and color push/pop", () => {
  it("uses the decided wording for OSC 9;4 and xtpushcolors/xtpopcolors", () => {
    expect(NOT_TESTED["extensions.osc9-progress"]).toBe(
      "the states error and paused, and in apps progress without a percentage.",
    )
    expect(NOT_TESTED["modes.xtpushcolors"]).toBe(
      "colors other than number 1, in GNU Screen other than the background.",
    )
    expect(NOT_TESTED["modes.xtpopcolors"]).toBe(
      "colors other than number 1, in GNU Screen other than the background.",
    )
  })
})
