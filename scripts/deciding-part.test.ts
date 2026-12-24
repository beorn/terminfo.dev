import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { decidingPart, textTurnedInvisible } from "../docs/data/run-trace.ts"

const frames = (...labels: string[]) => labels.map((label) => ({ label })) as never

describe("the part that decided a result tested in parts", () => {
  it("is the part the reason names, not a part whose name begins the same way", () => {
    const result = { frames: frames("modes.x: a", "modes.x retention: b", "modes.x retention-late: c"), reason: "modes.x retention: nothing kept" }
    expect(decidingPart(result)).toEqual({ prefix: "modes.x retention", name: "retention", index: 1, of: 3 })
  })
  it("is none for one part or a reason naming none, unless a supported feature is named after one of its parts", () => {
    expect(decidingPart({ frames: frames("modes.x: a", "modes.x: b"), reason: "modes.x: no" })).toBeUndefined()
    expect(decidingPart({ frames: frames("modes.x: a", "modes.x retention: b"), reason: "the screen did not change" })).toBeUndefined()
    expect(decidingPart({ featureId: "modes.altscreen-47", status: "supported", frames: frames("modes.altscreen-47: a", "modes.altscreen-47 retention: b") })).toMatchObject({ name: "retention", index: 1, of: 2 })
  })
})

describe("a reverse video that hides the text", () => {
  type Reading = { background: string; inkColour: string; inkCount: number; contrast: number }
  const result = (before: Reading, after: Reading, status = "unsupported") =>
    ({
      featureId: "modes.reverse-video",
      status,
      frames: [
        { label: "modes.reverse-video: pre-edit seed — paint witness", rendering: before },
        { label: "modes.reverse-video: post-sequence target — paint witness", rendering: after },
      ].map((frame) => ({ kind: "pixels", role: "target", ref: `sha256:${"a".repeat(64)}`, ...frame })),
    }) as never
  // cmux 0.65.2 on macOS, run 000e67d5b1bdd52b347145776fa17c93.
  const readable = { background: "#feffff", inkColour: "#222222", inkCount: 54, contrast: 221 }
  const gone = { background: "#feffff", inkColour: "#ffffff", inkCount: 1, contrast: 1 }

  it("is read off the character below the tested cells, only where it was readable before and the background stayed", () => {
    expect(textTurnedInvisible(result(readable, gone))).toBe(true)
    // Alacritty 0.17.0 on Linux, run aab171986f72f0b734a9763552827bd2: nothing swaps, and the text stays readable.
    expect(
      textTurnedInvisible(
        result(
          { background: "#181818", inkColour: "#787878", inkCount: 67, contrast: 96 },
          { background: "#181818", inkColour: "#959595", inkCount: 43, contrast: 125 },
        ),
      ),
    ).toBe(false)
    expect(textTurnedInvisible(result({ ...readable, contrast: 39 }, gone))).toBe(false)
    expect(textTurnedInvisible(result({ ...readable, inkCount: 15 }, gone))).toBe(false)
    expect(textTurnedInvisible(result(readable, { ...gone, background: "#222222" }))).toBe(false)
    expect(textTurnedInvisible(result(readable, gone, "supported"))).toBe(false)
  })

  it("is what the card says, instead of colors that aren't swapped", () => {
    const observed = { url: "a.png", sha256: "a".repeat(64), width: 100, height: 24 }
    const card = (textInvisible?: true) =>
      buildCardModel({
        status: "unsupported",
        featureId: "modes.reverse-video",
        featureName: "Reverse video (DECSCNM)",
        subjectKind: "term",
        assertionType: "screenshot",
        captures: { observed, ...(textInvisible && { textInvisible }) },
      })
    expect(card(true).verdict?.text).toContain("The text gets the background’s color, so you can’t see it")
    expect(card().verdict?.text).toContain("The colors aren’t swapped")
  })
})
