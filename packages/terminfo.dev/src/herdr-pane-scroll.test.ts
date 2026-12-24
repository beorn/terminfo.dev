import { expect, test } from "vitest"
import { readHerdrPaneScroll } from "./linux-clipboard.ts"

// The shape measured on herdr 0.9.1 (#44175 12, @cpo-term): a session answer with one pane and its scroll block.
const pane = (scroll: Record<string, unknown>) =>
  JSON.stringify({ id: "cli:pane:list", result: { panes: [{ scroll }] } })

// @failure A herdr run reads no line count, or reads one from a field that is not this pane's depth, so
// erase.screen.scrollback and the two scrollback rows keep reading "no result" on a herdr subject (#44175 12).
// @level l1
// @consumer the herdr subjects @cpo-term ran in Zellij's place, whose scrollback rows had no reader at all.
test("readHerdrPaneScroll maps a herdr pane's scroll block to the tmux reader's counts", () => {
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 3, viewport_rows: 24 }))).toEqual({
    totalLines: 44,
    screenLines: 24,
    viewportOffset: 17,
  })
  // At the bottom of history the offset is 0, and the viewport top sits one screen above the end.
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 0, viewport_rows: 24 }))).toEqual({
    totalLines: 44,
    screenLines: 24,
    viewportOffset: 20,
  })
  // A session with no history reads its own screen, never a negative depth.
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 0, offset_from_bottom: 0, viewport_rows: 52 }))).toEqual({
    totalLines: 52,
    screenLines: 52,
    viewportOffset: 0,
  })
})

// @failure A refusal, a malformed answer or a second pane is read as a count, so a row grades another pane's depth
// or a number this run invented.
// @level l1
// @consumer every herdr run whose pane list is unreadable, which must read unmeasured rather than pass.
test("readHerdrPaneScroll refuses what it cannot read instead of inventing a count", () => {
  // Measured on 0.9.1: a session with no server answers JSON with an error object, not a non-zero exit.
  expect(() =>
    readHerdrPaneScroll(JSON.stringify({ id: "cli:pane:list", error: { code: "server_not_running" } })),
  ).toThrow(/refused: server_not_running/)
  expect(() => readHerdrPaneScroll("not json")).toThrow(/not JSON/)
  expect(() => readHerdrPaneScroll(JSON.stringify({ result: { panes: [] } }))).toThrow(/names no pane/)
  expect(() =>
    readHerdrPaneScroll(
      JSON.stringify({
        result: {
          panes: [
            { scroll: { max_offset_from_bottom: 1, offset_from_bottom: 0, viewport_rows: 24 } },
            { scroll: { max_offset_from_bottom: 9, offset_from_bottom: 0, viewport_rows: 24 } },
          ],
        },
      }),
    ),
  ).toThrow(/lists 2 panes/)
  // Every field is a whole number, the screen has at least one row, and the viewport cannot sit above the start.
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 2.5, offset_from_bottom: 0, viewport_rows: 24 })),
  ).toThrow(/counts invalid/)
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 0, viewport_rows: 0 })),
  ).toThrow(/counts invalid/)
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 25, viewport_rows: 24 })),
  ).toThrow(/counts invalid/)
  expect(() => readHerdrPaneScroll(JSON.stringify({ result: { panes: [{ pane_id: "w6:p2TA" }] } }))).toThrow(
    /counts invalid/,
  )
})
