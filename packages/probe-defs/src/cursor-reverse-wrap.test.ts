/**
 * @failure cursor.reverse-wrap read Supported for Kitty 0.51.1, tmux 3.8 and GNU Screen 5.0.3. Their backspace
 *   goes back to the row above whether mode 45 is set or reset, and the probe never tried it with the mode
 *   reset (Kitty run 9116c33b31028ce459d54f3614ad867f, replies 1;1, 2;2, 1;61; #44175).
 * @level l1
 * @consumer cursor.reverse-wrap, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { cursorProbes } from "./cursor.ts"
import type { LibProbeSource, TermProbeSource } from "./types.ts"

/** How a pretend terminal's backspace behaves at the left edge of a wrapped row. */
type Backspace = "switched by mode 45" | "always goes back" | "never goes back"

const COLS = 61

/** A screen that knows only what the probe sends: auto-wrap, mode 45, home, text and backspace. */
function screen(backspace: Backspace) {
  let [row, col, pendingWrap, autoWrap, reverseWrap] = [0, 0, false, true, false]
  const sent: string[] = []
  const feed = (bytes: string) => {
    sent.push(bytes)
    for (const [token] of bytes.matchAll(/\x1b\[\?(?:7|45)[hl]|\x1b\[H|[\s\S]/g)) {
      if (token === "\x1b[?7h" || token === "\x1b[?7l") autoWrap = token.endsWith("h")
      else if (token === "\x1b[?45h" || token === "\x1b[?45l") reverseWrap = token.endsWith("h")
      else if (token === "\x1b[H") [row, col, pendingWrap] = [0, 0, false]
      else if (token === "\x08") {
        pendingWrap = false
        const goesBack = backspace === "always goes back" || (backspace === "switched by mode 45" && reverseWrap)
        if (col > 0) col -= 1
        else if (goesBack && autoWrap && row > 0) [row, col] = [row - 1, COLS - 1]
      } else {
        if (pendingWrap && autoWrap) [row, col, pendingWrap] = [row + 1, 0, false]
        if (col === COLS - 1) pendingWrap = true
        else col += 1
      }
    }
  }
  return { feed, sent, cursor: () => ({ x: col, y: row }) }
}

const probe = cursorProbes.find((definition) => definition.id === "cursor.reverse-wrap")!

function library(backspace: Backspace) {
  const { feed, cursor } = screen(backspace)
  const ctx = {
    cols: COLS,
    feed,
    getCursor: cursor,
    getMode: () => true,
    getScrollback: () => ({ screenLines: 24 }),
  } as unknown as LibProbeSource
  return probe.lib!(ctx)
}

async function app(backspace: Backspace) {
  const { feed, sent, cursor } = screen(backspace)
  const ctx = {
    kind: "live",
    rows: 24,
    cols: COLS,
    write: feed,
    queryCursorPosition: async () => ({ row: cursor().y + 1, col: cursor().x + 1 }),
  } as unknown as TermProbeSource
  return { result: await probe.term!(ctx), sent }
}

test.each([
  ["switched by mode 45", "supported"],
  ["always goes back", "unsupported"],
  ["never goes back", "unsupported"],
] as const)("a backspace that is %s reads %s in both arms", async (backspace, outcome) => {
  expect(library(backspace).observation?.outcome).toBe(outcome)
  const { result, sent } = await app(backspace)
  expect(result.observation?.outcome).toBe(outcome)
  expect(sent.at(-1)).toBe("\x1b[?45l")
})

test("the always-back reading says the mode does not switch it and keeps the reading with the mode reset", async () => {
  const { result } = await app("always goes back")
  expect(result.observation?.note).toBe(
    "Backspace reversed the wrap with mode 45 reset too; mode 45 does not switch it",
  )
  expect(JSON.parse(result.assertions![0]!.observed!)).toEqual({
    measured: [
      { step: "home", report: { row: 1, col: 1 } },
      { step: "wrapped", report: { row: 2, col: 2 } },
      { step: "reverted", report: { row: 1, col: COLS } },
      { step: "rewrapped", report: { row: 2, col: 2 } },
      { step: "held", report: { row: 1, col: COLS } },
    ],
  })
  expect(library("always goes back").observation?.note).toBe(
    "Backspace reversed the wrap with mode 45 reset too; mode 45 does not switch it",
  )
})

test("a cursor that lands somewhere else with the mode reset decides nothing", async () => {
  const replies = [
    [1, 1],
    [2, 2],
    [1, COLS],
    [2, 2],
    [3, 7],
  ]
  const ctx = {
    kind: "live",
    rows: 24,
    cols: COLS,
    write: () => {},
    queryCursorPosition: async () => {
      const [row, col] = replies.shift()!
      return { row, col }
    },
  } as unknown as TermProbeSource
  const result = await probe.term!(ctx)
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.assertions).toBeUndefined()
})
