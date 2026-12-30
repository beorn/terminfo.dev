import { describe, expect, test } from "vitest"
import { cardPlacement, cardPlaceStyle, detailPanePlacement } from "../docs/.vitepress/theme/bar-layout.ts"

const window900 = { viewportHeight: 900, anchorTop: 591, anchorBottom: 619 }

describe("a result card stays where it opened (#34529)", () => {
  test("late content neither moves it nor lets it run out of the window", () => {
    const opened = cardPlacement({ ...window900, beside: true, height: 358 })
    expect(opened).toEqual({ top: 534, floor: 892 })
    // The rule is the callers': they place it again only when the reader unfolds something. The style caps it meanwhile.
    expect(cardPlaceStyle(opened, 900)).toEqual({ top: "534px", maxHeight: "358px" })
  })

  test("what the reader unfolds may move it up, never down", () => {
    const standing = { top: 300, floor: 892 }
    expect(cardPlacement({ ...window900, beside: true, height: 500, standing }).top).toBe(300)
    expect(cardPlacement({ ...window900, beside: true, height: 700, standing }).top).toBe(192)
    expect(cardPlacement({ ...window900, beside: true, height: 2000, standing }).top).toBe(8)
  })

  test("over its badge it ends 8 px above it and keeps its height", () => {
    const opened = cardPlacement({ ...window900, beside: false, height: 400 })
    expect(opened).toEqual({ top: 183, floor: 583 })
    expect(cardPlaceStyle(opened, 900)).toEqual({ top: "183px", maxHeight: "400px", minHeight: "400px" })
  })

  test("a badge outside a smaller window doesn't take its card with it", () => {
    const opened = cardPlacement({ viewportHeight: 600, anchorTop: 652, anchorBottom: 680, beside: false, height: 400 })
    expect(opened).toEqual({ top: 192, floor: 592 })
  })

  test("with room on neither side it covers the badge rather than being cut", () => {
    expect(
      cardPlacement({ viewportHeight: 664, anchorTop: 330, anchorBottom: 358, beside: false, height: 478 }),
    ).toEqual({
      top: 178,
      floor: 656,
    })
  })

  test("the pane beside the bar keeps its top and scrolls inside", () => {
    const row = { popTop: 200, popHeight: 500, rowTop: 520, rowHeight: 24, viewportHeight: 900 }
    const opened = detailPanePlacement({ ...row, paneHeight: 300 })
    const later = detailPanePlacement({ ...row, paneHeight: 700, standingTop: opened.top })
    expect(later.top).toBe(opened.top)
    expect(row.popTop + later.top + later.maxHeight).toBe(888)
    expect(detailPanePlacement({ ...row, paneHeight: 700 }).top).toBeLessThan(opened.top)
  })
})
