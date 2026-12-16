/**
 * @failure scrollback.alt-screen reads Supported (or Unsupported) from the visible grid: the row's claim is that
 *   the alternate screen keeps a SEPARATE scrollback, and the old visible-grid readback never read history at all
 *   (#45532 case 3, @cpo/term 22:06 PST Dec 15 and 981ecc3c).
 * @level l1
 * @consumer The headless library collector's alt-screen scrollback evidence.
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource, TermProbeSource } from "./types.ts"

const id = "scrollback.alt-screen"
const probe = ALL_PROBES.find((one) => one.id === id)
if (!probe?.lib || !probe.term) throw new Error(`missing ${id} probe`)
const UNREADABLE = "this run has no reader for the terminal's history"

/**
 * A library whose retained buffer this test owns: `separate` keeps alternate-screen scrolling out of history,
 * `shared` lets the lines past the alternate screen's height into it, `ignored` makes 1049 inert so every
 * alternate line scrolls the primary, and `wobble` reports one line more than it holds after the leave.
 */
function library(mode: "separate" | "shared" | "ignored" | "wobble", screen = 24, cols = 80): LibProbeSource {
  let history = 0
  let row = 0
  let alt = false
  let wobbled = false
  const visible: string[] = Array.from({ length: screen }, () => "")
  const record = (line: string) => {
    const shared = mode === "shared" && alt
    if (alt && mode !== "ignored" && !shared) {
      row = Math.min(row + 1, screen)
      return
    }
    if (row < screen) {
      visible[row] = line
      row += 1
      return
    }
    history += 1
    visible.shift()
    visible.push(line)
  }
  return {
    backendName: "fixture",
    kind: "lib",
    cols,
    feed(text: string) {
      if (text === "\x1b[2J\x1b[H") {
        row = 0
        return
      }
      if (text === "\x1b[?1049h") {
        if (mode !== "ignored") {
          alt = true
          row = 0
        }
        return
      }
      if (text === "\x1b[?1049l") {
        if (mode !== "ignored") {
          alt = false
          row = screen
        }
        return
      }
      record(text.replace(/\r\n$/, ""))
    },
    getCell: (absoluteRow: number, col: number) => {
      const top = history
      const line = absoluteRow >= top ? (visible[absoluteRow - top] ?? "") : ""
      return { char: line.charAt(col) } as ReturnType<LibProbeSource["getCell"]>
    },
    getCursor: () => ({ x: 0, y: row, visible: true, style: null }),
    getMode: () => 2,
    getText: () => visible.join("\n"),
    getScrollback: () => {
      const extra = mode === "wobble" && history > 0 && wobbled ? 1 : 0
      if (history > 0) wobbled = true
      return { viewportOffset: 0, totalLines: screen + history + extra, screenLines: screen }
    },
  } as unknown as LibProbeSource
}

test("a surface that keeps the two scrollbacks separate reads Supported by the counts", () => {
  const result = probe.lib!(library("separate"))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("supported")
  expect(result.note, JSON.stringify(result)).toContain("the alternate screen's scrollback is separate")
})

test("a surface that lets alternate-screen lines into the primary history reads Unsupported", () => {
  const result = probe.lib!(library("shared"))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain("shares the primary scrollback")
})

test("a count that is neither K0 nor K0 + M reads To do, naming both readings", () => {
  const result = probe.lib!(library("wobble"))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain("neither unchanged nor")
})

test("a surface that ignores 1049 reads To do, never Unsupported, because the count is neither reading", () => {
  const result = probe.lib!(library("ignored"))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain("neither unchanged nor")
})

test("a run with no history reader reads To do, never Supported, and says so", async () => {
  const writes: string[] = []
  const fake = {
    rows: 24,
    cols: 80,
    write: (text: string) => writes.push(text),
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
  } as unknown as TermProbeSource
  const result = await probe.term!(fake)
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain(UNREADABLE)
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(writes).toEqual([])
})
