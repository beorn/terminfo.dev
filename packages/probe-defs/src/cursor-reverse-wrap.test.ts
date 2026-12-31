/**
 * @failure cursor.reverse-wrap tested only a soft-wrapped line, so an app like iTerm2 or Terminal that goes back
 *   over a wrapped line with mode 45 on and off alike read Unsupported without ever trying a hard line break
 *   (CR LF). Even with ED 2, an app that keeps the wrapped-line mark on rows 1-2 would misclassify a hard break
 *   reusing those rows; rows 5-6 isolate the hard break when the screen fits. A No is only valid when mode 45
 *   changes nothing in both cases; wrong-way-round, elsewhere, or missing replies stay open (#34529).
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
  keepWrapMarkOnEd2?: boolean
}

const COLS = 61

/** Minimal terminal screen tracking soft-wrapped rows vs hard-line-break rows, mode 7, mode 45, ED 2, CUP, CR, LF and BS. */
function screen(behavior: ScreenBehavior) {
  let [row, col, pendingWrap, autoWrap, reverseWrap] = [0, 0, false, true, false]
  const rowWrapped = new Map<number, boolean>()
  const rowEnd = new Map<number, number>()
  const sent: string[] = []
  const shouldGoBack = (mode: CaseMode) =>
    mode === "always-back" || (mode === "switched" && reverseWrap) || (mode === "reversed" && !reverseWrap)

  const feed = (bytes: string) => {
    sent.push(bytes)
    for (const match of bytes.matchAll(/\x1b\[\?(?:7|45)[hl]|\x1b\[2J|\x1b\[(\d+);(\d+)H|\x1b\[H|[\s\S]/g)) {
      const token = match[0]
      if (token === "\x1b[?7h" || token === "\x1b[?7l") {
        autoWrap = token.endsWith("h")
      } else if (token === "\x1b[?45h" || token === "\x1b[?45l") {
        reverseWrap = token.endsWith("h")
      } else if (token === "\x1b[2J") {
        if (!behavior.keepWrapMarkOnEd2) rowWrapped.clear()
        rowEnd.clear()
      } else if (token === "\x1b[H") {
        ;[row, col, pendingWrap] = [0, 0, false]
      } else if (match[1] !== undefined && match[2] !== undefined) {
        ;[row, col, pendingWrap] = [Number(match[1]) - 1, Number(match[2]) - 1, false]
      } else if (token === "\r") {
        ;[col, pendingWrap] = [0, false]
      } else if (token === "\n") {
        pendingWrap = false
        row += 1
        // A terminal whose ED 2 leaves the wrapped-line mark behind keeps that mark until cleared.
        if (!behavior.keepWrapMarkOnEd2 || !rowWrapped.has(row)) rowWrapped.set(row, false)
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

function library(behavior: ScreenBehavior, rows = 24) {
  const { feed, cursor } = screen(behavior)
  const ctx = {
    cols: COLS,
    feed,
    getCursor: cursor,
    getMode: () => true,
    getScrollback: () => ({ screenLines: rows }),
  } as unknown as LibProbeSource
  return probe.lib!(ctx)
}

async function app(behavior: ScreenBehavior, rows = 24) {
  const { feed, sent, cursor } = screen(behavior)
  const ctx = {
    kind: "live",
    rows,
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
    "sticky wrap mark after ED 2 (wrapped always-back, hard switched)",
    { wrapped: "always-back", hard: "switched", hardTarget: "last column", keepWrapMarkOnEd2: true },
    "supported",
    "line break",
    "last column",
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
  expect(libPayload.hardRows).toEqual([5, 6])

  const { result: appResult, sent } = await app(behavior)
  expect(appResult.observation?.outcome).toBe(outcome)
  expect(sent.at(-1)).toBe("\x1b[?45l")
  const appPayload = JSON.parse((appResult.assertions?.[0]?.observed ?? appResult.response)!)
  expect(appPayload.decidedBy).toBe(decidedBy)
  expect(appPayload.hardPlace).toBe(hardPlace)
  expect(appPayload.hardRows).toEqual([5, 6])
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

test("a screen shorter than 6 rows falls back to rows 1 and 2 and records hardRows", async () => {
  const behavior: ScreenBehavior = { wrapped: "always-back", hard: "switched", hardTarget: "after text" }
  const libResult = library(behavior, 4)
  expect(libResult.observation?.outcome).toBe("supported")
  expect(JSON.parse(libResult.assertions![0]!.observed!)).toMatchObject({
    decidedBy: "line break",
    hardPlace: "after text",
    hardRows: [1, 2],
  })

  const { result: appResult } = await app(behavior, 4)
  expect(appResult.observation?.outcome).toBe("supported")
  expect(JSON.parse(appResult.assertions![0]!.observed!)).toMatchObject({
    decidedBy: "line break",
    hardPlace: "after text",
    hardRows: [1, 2],
  })
})

test("a cursor that lands somewhere else on either case decides nothing in both arms", async () => {
  const appReplies = [
    [1, 1],
    [2, 2],
    [1, COLS],
    [2, 2],
    [2, 1],
    [6, 1],
    [5, 2], // unexpected: neither col 4 (after "ABC") nor col 61 (last column) nor 6;1
    [6, 1],
    [6, 1],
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
    { x: 0, y: 5 },
    { x: 1, y: 4 }, // unexpected: col 2 in row 5
    { x: 0, y: 5 },
    { x: 0, y: 5 },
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
  const replies: Array<[number, number] | null> = [[1, 1], [2, 2], [1, COLS], [2, 2], [2, 1], [6, 1], null]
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
