/**
 * @failure cursor.reverse-wrap must run both a soft-wrapped line and a hard line break (CR LF, on rows 5-6 when
 *   the screen fits) through the real app collector (`runProbeBatch`), deciding Yes when either is switched by
 *   mode 45 (including an iTerm2-like app that keeps the soft-wrap mark after ED 2, goes back in both on wrapped
 *   lines, and only goes back over a hard line break with mode 45 on), No only when both are unchanged, and
 *   leaving wrong-way-round, unexpected positions, and missing answers open (#34529).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) for `cursor.reverse-wrap`.
 * @testonly none
 */
import { afterEach, expect, it, vi } from "vitest"
import * as terminalOwnership from "../owned-terminal.ts"
import { runProbeBatch } from "./unified.ts"

const COLS = 61
const originalWrite = process.stdout.write

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = COLS) {
  const measured = {
    status: "measured" as const,
    at: "2026-09-28T00:00:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

async function runReverseWrapApp(replies: ReadonlyArray<string | null>, rows = 24) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const queue = [...replies]
  const writes: string[] = []
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    writes.push(text)
    if (text === "\x1b[6n") {
      const reply = queue.shift()
      if (reply) process.stdin.emit("data", Buffer.from(reply))
    } else if (text === "\x1b[5n") {
      process.stdin.emit("data", Buffer.from("\x1b[0n"))
    }
    return true
  }) as typeof process.stdout.write
  const batch = await runProbeBatch({
    ids: ["cursor.reverse-wrap"],
    ownedTerminal: ownedGeometry(rows),
  })
  return { batch, writes }
}

it("through runProbeBatch: an app that keeps the wrap mark after ED 2, always wraps back on wrapped lines, and switches over a line break reads Yes", async () => {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  let [row, col, pendingWrap, autoWrap, reverseWrap] = [0, 0, false, true, false]
  const rowWrapped = new Map<number, boolean>()
  const writes: string[] = []
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    writes.push(text)
    for (const match of text.matchAll(/\x1b\[\?(?:7|45)[hl]|\x1b\[2J|\x1b\[(\d+);(\d+)H|\x1b\[H|\x1b\[[56]n|[\s\S]/g)) {
      const token = match[0]
      if (token === "\x1b[?7h" || token === "\x1b[?7l") autoWrap = token.endsWith("h")
      else if (token === "\x1b[?45h" || token === "\x1b[?45l") reverseWrap = token.endsWith("h")
      else if (token === "\x1b[2J") {
        // Deliberately keep rowWrapped: ED 2 clears text without stripping the soft-wrap mark on row 2.
      } else if (token === "\x1b[H") [row, col, pendingWrap] = [0, 0, false]
      else if (match[1] !== undefined && match[2] !== undefined) {
        ;[row, col, pendingWrap] = [Number(match[1]) - 1, Number(match[2]) - 1, false]
      } else if (token === "\x1b[6n") {
        process.stdin.emit("data", Buffer.from(`\x1b[${row + 1};${col + 1}R`))
      } else if (token === "\x1b[5n") {
        process.stdin.emit("data", Buffer.from("\x1b[0n"))
      } else if (token === "\r") {
        ;[col, pendingWrap] = [0, false]
      } else if (token === "\n") {
        pendingWrap = false
        row += 1
        // Keeps an existing wrapped mark on row 2; rows 5-6 were never wrapped.
        if (!rowWrapped.has(row)) rowWrapped.set(row, false)
      } else if (token === "\x08") {
        pendingWrap = false
        if (col > 0) col -= 1
        else if (autoWrap && row > 0) {
          if (rowWrapped.get(row) === true || reverseWrap) [row, col] = [row - 1, COLS - 1]
        }
      } else {
        if (pendingWrap && autoWrap) {
          ;[row, col, pendingWrap] = [row + 1, 0, false]
          rowWrapped.set(row, true)
        }
        if (col === COLS - 1) pendingWrap = true
        else col += 1
      }
    }
    return true
  }) as typeof process.stdout.write

  const batch = await runProbeBatch({
    ids: ["cursor.reverse-wrap"],
    ownedTerminal: ownedGeometry(24, COLS),
  })
  expect(rowWrapped.get(1)).toBe(true)
  expect(rowWrapped.get(5)).toBe(false)
  expect(batch.ungradedDiagnostics).toEqual({})
  expect(batch.observations).toMatchObject([{ featureId: "cursor.reverse-wrap", outcome: "supported" }])
  expect(batch.results.find((rowEntry) => rowEntry.featureId === "cursor.reverse-wrap")).toMatchObject({
    featureId: "cursor.reverse-wrap",
    status: "supported",
  })
  expect(JSON.parse(batch.assertions[0]!.observed!)).toMatchObject({
    decidedBy: "line break",
    hardPlace: "last column",
    hardRows: [5, 6],
  })
  expect(writes.some((entry) => entry.includes("\x1b[2J\x1b[5;1H"))).toBe(true)
  expect(writes.at(-1)).toBe("\x1b[?45l")
})

it.each([
  [
    "iTerm2-like app (back in both on wrapped line, switched to last column over line break)",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[6;1R",
      "\x1b[5;61R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
    "line break",
    "last column",
  ],
  [
    "iTerm2-like app (back in both on wrapped line, switched to column after text over line break)",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[6;1R",
      "\x1b[5;4R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
    "line break",
    "after text",
  ],
  [
    "xterm-like app (switched on wrapped line, stays over line break)",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
    "wrapped line",
    undefined,
  ],
  [
    "both cases switched",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[6;1R",
      "\x1b[5;61R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
    "both",
    "last column",
  ],
] as const)("through runProbeBatch: %s grades Supported", async (_label, replies, decidedBy, hardPlace) => {
  const { batch, writes } = await runReverseWrapApp(replies)
  expect(batch.ungradedDiagnostics).toEqual({})
  expect(batch.observations).toMatchObject([{ featureId: "cursor.reverse-wrap", outcome: "supported" }])
  expect(batch.results.find((row) => row.featureId === "cursor.reverse-wrap")).toMatchObject({
    featureId: "cursor.reverse-wrap",
    status: "supported",
  })
  const observed = JSON.parse(batch.assertions[0]!.observed!)
  expect(observed.decidedBy).toBe(decidedBy)
  expect(observed.hardPlace).toBe(hardPlace)
  expect(observed.hardRows).toEqual([5, 6])
  expect(writes.at(-1)).toBe("\x1b[?45l")
})

it.each([
  [
    "always goes back in both cases",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[6;1R",
      "\x1b[5;61R",
      "\x1b[6;1R",
      "\x1b[5;61R",
    ],
  ],
  [
    "always stays in both cases",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
  ],
] as const)("through runProbeBatch: %s grades Unsupported", async (_label, replies) => {
  const { batch } = await runReverseWrapApp(replies)
  expect(batch.observations).toMatchObject([{ featureId: "cursor.reverse-wrap", outcome: "unsupported" }])
  expect(batch.results.find((row) => row.featureId === "cursor.reverse-wrap")).toMatchObject({
    featureId: "cursor.reverse-wrap",
    status: "unsupported",
  })
  expect(JSON.parse(batch.assertions[0]!.observed!).hardRows).toEqual([5, 6])
})

it.each([
  [
    "reset goes back and set stays (wrong way round)",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[6;1R",
      "\x1b[5;4R",
    ],
    /reset the cursor went back and with it set it stayed/i,
    true,
  ],
  [
    "cursor lands somewhere else",
    [
      "\x1b[1;1R",
      "\x1b[2;2R",
      "\x1b[1;61R",
      "\x1b[2;2R",
      "\x1b[2;1R",
      "\x1b[6;1R",
      "\x1b[3;7R",
      "\x1b[6;1R",
      "\x1b[6;1R",
    ],
    /unexpected position/i,
    true,
  ],
  [
    "missing cursor answer",
    ["\x1b[1;1R", "\x1b[2;2R", "\x1b[1;61R", "\x1b[2;2R", "\x1b[2;1R", "\x1b[6;1R", null],
    /no parsable cursor position reply/i,
    false,
  ],
] as const)("through runProbeBatch: %s stays open", async (_label, replies, note, hasObservation) => {
  const { batch } = await runReverseWrapApp(replies)
  if (hasObservation) {
    expect(batch.observations).toMatchObject([{ featureId: "cursor.reverse-wrap", outcome: "inconclusive" }])
  } else {
    expect(batch.observations).toEqual([])
  }
  const row = batch.results.find((entry) => entry.featureId === "cursor.reverse-wrap")
  expect(row).toMatchObject({ featureId: "cursor.reverse-wrap", status: "probe-invalid", reason: note })
  expect(batch.assertions).toEqual([])
})
