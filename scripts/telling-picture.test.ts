/**
 * @failure A card says "The text blinks" over an empty picture, or judges joined letters by a picture of one (#45888).
 * @level l1
 * @consumer the pictures on every terminal page's result cards
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { tellingPicture } from "../docs/data/run-trace.ts"

describe("the picture that shows what the card says (#45888)", () => {
  const frame = (role: string, label: string, ref: string, width: number) => ({
    role,
    label,
    ref,
    regionRectangle: { x: 28, y: 56, width, height: 27 },
  })
  it("is a sample with the text in sight for blinking text, also when the first one caught it hidden", () => {
    // xterm 414, run 91ad08a6: the first two samples are blank.
    const sample = (ms: number, ref: string) =>
      frame("target", `sgr.blink styled text, sample requested at +${ms} ms`, ref, 403)
    const pixels = [
      frame("control", "Unstyled text sample", "text", 403),
      sample(0, "blank"),
      sample(470, "blank"),
      sample(980, "text"),
    ]
    expect(tellingPicture("sgr.blink", pixels as never)?.label).toContain("+980 ms")
    // WezTerm fades the text, so no sample equals the unstyled one: the usual rule picks.
    expect(tellingPicture("sgr.blink", pixels.slice(0, 3) as never)).toBeUndefined()
  })
  it("is the whole row for ligatures, taken from the very screenshot the letters were read in", () => {
    // Alacritty 0.17.0, run aab17198.
    const id = "extensions.font-ligatures"
    const pixels = [
      frame("control", `${id}: first stability`, "first", 126),
      frame("control", `${id}: target stability`, "row", 126),
      frame("target", `${id}: target cell 3`, "row", 9),
      frame("target", `${id}: target cell 4`, "other", 9),
    ]
    expect(tellingPicture(id, pixels as never)).toBe(pixels[1])
    expect(tellingPicture(id, pixels.filter((f) => f.ref !== "row") as never)).toBeUndefined()
    expect(tellingPicture("sgr.bold", pixels as never)).toBeUndefined()
  })
})
