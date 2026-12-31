/**
 * @failure cursor.reverse-wrap tested only a soft-wrapped line, so an app like iTerm2 or Terminal that goes back
 *   over a wrapped line with mode 45 on and off alike read Unsupported without ever trying a hard line break
 *   (CR LF). A No is only valid when mode 45 changes nothing in both cases; wrong-way-round, elsewhere, or missing
 *   replies stay open (#34529).
 * @level l1
 * @consumer cursor.reverse-wrap, library and app arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { cursorProbes } from "./cursor.ts"
import type { LibProbeSource, TermProbeSource } from "./types.ts"

type CaseMode = "switched" | "always-back" | "always-stay" | "reversed"
type HardTarget = "last column" | "after text"

interface ScreenBehavior {
  wrapped: CaseMode
  hard: CaseMode
  hardTarget?: HardTarget
}

const COLS = 61

/** A minimal terminal screen tracking soft-wrapped rows vs hard-line-break rows, mode 7, mode 45, ED 2, CUP, CR, LF and BS. */
function screen(behavior: ScreenBehavior) {
  let [row, col, pendingWrap, autoWrap, reverseWrap] = [0, 0, false, true, false]
  const rowWrapped = new Map<number, boolean>()
  const rowEnd = new Map<number, number>()
  const sent: string[] = []
  const shouldGoBack = (mode: CaseMode) =>
    mode === "always-back" || (mode === "switched" && reverseWrap) || (mode === "reversed" && !reverseWrap)

  const feed = (bytes: string) => {
    sent.push(bytes)
    for (const [token] of bytes.matchAll(/\x1b\[\?(?:7|45)[hl]|\x1b\[2J|\x1b\[H|[\s\S]/g)) {
      if (token === "\x1b[?7h" || token === "\x1b[?7l") {
        autoWrap = token.endsWith("h")
      } else if (token === "\x1b[?45h" || token === "\x1b[?45l") {
        reverseWrap = token.endsWith("h")
      } else if (token === "\x1b[2J") {
        rowWrapped.clear()
        rowEnd.clear()
      } else if (token === "\x1b[H") {
        ;[row, col, pendingWrap] = [0, 0, false]
      } else if (token === "\r") {
        ;[col, pendingWrap] = [0, false]
      } else if (token === "\n") {
        pendingWrap = false
        row += 1
        rowWrapped.set(row, false)
      } else if (token === "\x08") {
        pendingWrap = false
        if (col > 0) {
          col -= 1
        } else if (autoWrap && row > 0) {
          const isSoft = rowWrapped.get(row) === true
          if (isSoft) {
            if (shouldGoBack(behavior.wrapped)) [row, col] = [row - 1, COLS - 1]
          } else if (shouldGoBack(behavior.hard)) {
            const targetCol =
              behavior.hardTarget === "after text" ? Math.min(COLS - 1, rowEnd.get(row - 1) ?? COLS - 1) : COLS - 1
            ;[row, col] = [row - 1, targetCol]
          }
        }
      } else {
        if (pendingWrap && autoWrap) {
          ;[row, col, pendingWrap] = [row + 1, 0, false]
          rowWrapped.set(row, true)
        }
        rowEnd.set(row, Math.max(rowEnd.get(row) ?? 0, col + 1))
        if (col === COLS - 1) pendingWrap = true
        else col += 1
      }
    }
  }
  return { feed, sent, cursor: () => ({ x: col, y: row }) }
}

const probe = cursorProbes.find((definition) => definition.id === "cursor.reverse-wrap")!

function library(behavior: ScreenBehavior) {
  const { feed, cursor } = screen(behavior)
  const ctx = {
    cols: COLS,
    feed,
    getCursor: cursor,
    getMode: () => true,
    getScrollback: () => ({ screenLines: 24 }),
  } as unknown as LibProbeSource
  return probe.lib!(ctx)
}

async function app(behavior: ScreenBehavior) {
  const { feed, sent, cursor } = screen(behavior)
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
  ["wrapped only switched", { wrapped: "switched", hard: "always-stay" }, "supported", "wrapped line", undefined],
  [
    "iTerm2-like (wrapped always-back, hard switched to last column)",
    { wrapped: "always-back", hard: "switched", hardTarget: "last column" },
    "supported",
    "line break",
    "last column",
  ],
  [
    "iTerm2-like (wrapped always-back, hard switched to after text)",
    { wrapped: "always-back", hard: "switched", hardTarget: "after text" },
    "supported",
    "line break",
    "after text",
  ],
  [
    "both switched (last column)",
    { wrapped: "switched", hard: "switched", hardTarget: "last column" },
    "supported",
    "both",
    "last column",
  ],
  [
    "both always-back",
    { wrapped: "always-back", hard: "always-back", hardTarget: "last column" },
    "unsupported",
    undefined,
    "last column",
  ],
  [
    "wrapped always-back, hard always-stay",
    { wrapped: "always-back", hard: "always-stay" },
    "unsupported",
    undefined,
    undefined,
  ],
  ["both always-stay", { wrapped: "always-stay", hard: "always-stay" }, "unsupported", undefined, undefined],
  [
    "wrong way round on wrapped line",
    { wrapped: "reversed", hard: "always-stay" },
    "inconclusive",
    undefined,
    undefined,
  ],
  [
    "wrong way round on hard line break",
    { wrapped: "switched", hard: "reversed", hardTarget: "after text" },
    "inconclusive",
    undefined,
    "after text",
  ],
] as const)("%s reads %s in both arms", async (_label, behavior, outcome, decidedBy, hardPlace) => {
  const libResult = library(behavior)
  expect(libResult.observation?.outcome).toBe(outcome)
  const libPayload = JSON.parse((libResult.assertions?.[0]?.observed ?? libResult.response)!)
  expect(libPayload.decidedBy).toBe(decidedBy)
  expect(libPayload.hardPlace).toBe(hardPlace)

  const { result: appResult, sent } = await app(behavior)
  expect(appResult.observation?.outcome).toBe(outcome)
  expect(sent.at(-1)).toBe("\x1b[?45l")
  const appPayload = JSON.parse((appResult.assertions?.[0]?.observed ?? appResult.response)!)
  expect(appPayload.decidedBy).toBe(decidedBy)
  expect(appPayload.hardPlace).toBe(hardPlace)
  expect(appPayload.measured.map((entry: { step: string }) => entry.step)).toEqual([
    "home",
    "wrapped",
    "reverted",
    "rewrapped",
    "held",
    "hard-break-set",
    "hard-reverted",
    "hard-break-reset",
    "hard-held",
  ])
})

test("a cursor that lands somewhere else on either case decides nothing in both arms", async () => {
  const appReplies = [
    [1, 1],
    [2, 2],
    [1, COLS],
    [2, 2],
    [2, 1],
    [2, 1],
    [1, 2], // unexpected: neither col 4 (after "ABC") nor col 61 (last column) nor 2;1
    [2, 1],
    [2, 1],
  ]
  const appCtx = {
    kind: "live",
    rows: 24,
    cols: COLS,
    write: () => {},
    queryCursorPosition: async () => {
      const [row, col] = appReplies.shift()!
      return { row, col }
    },
  } as unknown as TermProbeSource
  const appResult = await probe.term!(appCtx)
  expect(appResult.observation?.outcome).toBe("inconclusive")
  expect(appResult.assertions).toBeUndefined()

  const libCursors = [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
    { x: COLS - 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
    { x: 0, y: 1 },
    { x: 1, y: 0 }, // unexpected: col 2 in row 1
    { x: 0, y: 1 },
    { x: 0, y: 1 },
  ]
  const libCtx = {
    cols: COLS,
    feed: () => {},
    getCursor: () => libCursors.shift()!,
    getMode: () => true,
    getScrollback: () => ({ screenLines: 24 }),
  } as unknown as LibProbeSource
  const libResult = probe.lib!(libCtx)
  expect(libResult.observation?.outcome).toBe("inconclusive")
  expect(libResult.assertions).toBeUndefined()
})

test("a missing cursor answer on the hard line break stays open", async () => {
  const replies: Array<[number, number] | null> = [[1, 1], [2, 2], [1, COLS], [2, 2], [2, 1], [2, 1], null]
  const ctx = {
    kind: "live",
    rows: 24,
    cols: COLS,
    write: () => {},
    queryCursorPosition: async () => {
      const next = replies.shift()
      return next ? { row: next[0], col: next[1] } : null
    },
  } as unknown as TermProbeSource
  const result = await probe.term!(ctx)
  expect(result.pass).toBe(false)
  expect(result.tests).toMatchObject([
    { id: "criterion", status: "probe-invalid", reason: expect.stringMatching(/no parsable cursor position reply/i) },
  ])
  expect(result.assertions).toBeUndefined()
})
