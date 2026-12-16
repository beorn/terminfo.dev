/**
 * @failure scrollback.alt-screen reads Supported (or Unsupported) from the visible grid: the row's claim is that
 *   the alternate screen keeps a SEPARATE scrollback, and the old visible-grid readback never read history at all
 *   (#45532 case 3, @cpo/term 22:06 PST Dec 15 and 981ecc3c).
 * @level l1
 * @consumer The headless library collector's alt-screen scrollback evidence.
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { CaptureCells, LibProbeSource, TermProbeSource } from "./types.ts"

const id = "scrollback.alt-screen"
const probe = ALL_PROBES.find((one) => one.id === id)
if (!probe?.lib || !probe.term) throw new Error(`missing ${id} probe`)
const UNREADABLE = "this run has no reader for the terminal's history"
const CAPACITY = "may already be at its capacity"

/**
 * A library whose retained buffer this test owns, as a real terminal behaves: the fill homes inside the alternate
 * screen and its last line carries no newline, so exactly M lines scroll off. `separate` keeps alternate-screen
 * scrolling out of history, `shared` lets those lines into it, `ignored` makes 1049 inert so every alternate line
 * scrolls the primary, `wobble` reports one line more than it holds after the leave, `full` stops growing at its
 * capacity without reporting one, and `unreadable` returns no coherent count.
 */
type Mode = "separate" | "shared" | "ignored" | "wobble" | "full" | "unreadable" | "flathistory"

function library(mode: Mode, declared = false, screen = 24, cols = 80): LibProbeSource {
  const capacity = screen
  const history: string[] = []
  const primary: string[] = Array.from({ length: screen }, () => "")
  const alternate: string[] = Array.from({ length: screen }, () => "")
  let primaryRow = 0
  let altRow = 0
  let inAlt = false
  let wobbled = false
  const onAlternate = () => inAlt && mode !== "shared" && mode !== "ignored"
  const scrollPrimary = () => {
    const top = primary.shift() ?? ""
    primary.push("")
    if (mode === "full" && history.length >= capacity) {
      history.shift()
      return
    }
    history.push(top)
  }
  const writeLine = (text: string) => {
    if (onAlternate()) {
      alternate[altRow] = text
    } else {
      primary[primaryRow] = text
    }
  }
  const newline = () => {
    if (onAlternate()) {
      if (altRow < screen - 1) {
        altRow += 1
      } else {
        alternate.shift()
        alternate.push("")
        altRow = screen - 1
      }
      return
    }
    if (primaryRow < screen - 1) {
      primaryRow += 1
      return
    }
    scrollPrimary()
  }
  return {
    backendName: "fixture",
    kind: "lib",
    cols,
    feed(text: string) {
      if (text === "\x1b[2J\x1b[H" || text === "\x1b[H") {
        if (onAlternate()) {
          altRow = 0
        } else {
          primaryRow = 0
        }
        return
      }
      if (text === "\x1b[?1049h") {
        if (mode !== "ignored") {
          inAlt = true
          altRow = primaryRow
        }
        return
      }
      if (text === "\x1b[?1049l") {
        if (mode !== "ignored") inAlt = false
        return
      }
      if (text === "\x1b[999;1H") {
        if (onAlternate()) {
          altRow = screen - 1
        } else {
          primaryRow = screen - 1
        }
        return
      }
      const segments = text.split("\r\n")
      segments.forEach((segment, index) => {
        if (segment !== "") writeLine(segment)
        if (index < segments.length - 1) newline()
      })
    },
    getCell: (absoluteRow: number, col: number) => {
      const line =
        absoluteRow < history.length ? (history[absoluteRow] ?? "") : (primary[absoluteRow - history.length] ?? "")
      return { char: line.charAt(col) } as ReturnType<LibProbeSource["getCell"]>
    },
    getCursor: () => ({ x: 0, y: primaryRow, visible: true, style: null }),
    getMode: () => 2,
    getText: () => primary.join("\n"),
    getScrollback: () => {
      if (mode === "unreadable") return { viewportOffset: 0, totalLines: Number.NaN, screenLines: screen }
      if (mode === "flathistory") return { viewportOffset: 0, totalLines: screen, screenLines: screen }
      const extra = mode === "wobble" && history.length > 0 && wobbled ? 1 : 0
      if (history.length > 0) wobbled = true
      return { viewportOffset: 0, totalLines: screen + history.length + extra, screenLines: screen }
    },
    capabilities: {
      ...(declared
        ? { hostHistory: { available: false, reason: "a DEC terminal keeps no lines that scroll off the top" } }
        : {}),
      unicode: "utf-8",
      extensions: new Set<string>(),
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

test("a surface that ignores 1049 grows by exactly M, so it reads Unsupported: it has no alternate screen", () => {
  const result = probe.lib!(library("ignored"))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain("shares the primary scrollback")
})

test("a full history that cannot take one more line reads To do, never a false Supported", () => {
  const result = probe.lib!(library("full"))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain(CAPACITY)
})

test("a reader with no coherent history count reads To do and names the reading", () => {
  const result = probe.lib!(library("unreadable"))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain("no coherent history count")
})

test("a library that declares it keeps no history reads Unsupported: there is no separate one", () => {
  const result = probe.lib!(library("flathistory", true))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain("engine keeps no host history")
})

test("the same reader without that declaration stays To do at K0 = 0", () => {
  const result = probe.lib!(library("flathistory"))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain("the seeding never reached history")
})

/**
 * The app arm over the same terminal model: `write` stands in for `feed`, and the captures carry what it is given —
 * including that a frame carries a regionDigest only when the request named cells (types.ts, PixelObservationFrame),
 * as a real collector's does. `asked` records each request's cells, so a test can see what the probe named.
 */
function termLibrary(
  digest: (role: string) => string | undefined,
  mode: Mode = "separate",
  asked: { role: string; cells?: CaptureCells }[] = [],
): TermProbeSource {
  const source = library(mode)
  return {
    rows: 24,
    cols: 80,
    write: (text: string) => source.feed(text),
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    getScrollback: () => source.getScrollback(),
    captureGeometry: { geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 } },
    capture: async ({ role, label, cells }: { role: string; label: string; cells?: CaptureCells }) => {
      asked.push({ role, ...(cells === undefined ? {} : { cells }) })
      const regionDigest = cells === undefined ? undefined : digest(role)
      return { role, label, ref: `shot-${role}`, ...(regionDigest === undefined ? {} : { regionDigest }) }
    },
  } as unknown as TermProbeSource
}

test("the app arm reads Supported only when both captures carry the same region digest", async () => {
  const result = await probe.term!(termLibrary(() => "primary-row-digest"))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("supported")
})

test("both app captures name the same primary-row cells, so a real frame can carry a region digest", async () => {
  const asked: { role: string; cells?: CaptureCells }[] = []
  const result = await probe.term!(termLibrary(() => "primary-row-digest", "separate", asked))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("supported")
  // Two frames, control then target, over one region: the row the leave must bring back.
  expect(asked.map((one) => one.role)).toEqual(["control", "target"])
  expect(asked[0]?.cells, JSON.stringify(asked)).toBeDefined()
  expect(asked[1]?.cells).toEqual(asked[0]?.cells)
})

test("the app arm reads To do when a capture carries no region digest, never Supported", async () => {
  const result = await probe.term!(termLibrary(() => undefined))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.note, JSON.stringify(result)).toContain("no region digest")
  expect(result.observation?.outcome).not.toBe("supported")
})

// @cpo/term c0bda347: a history that grew by M is Unsupported on the count alone, so a missing frame must not
// turn it into "history stayed put".
test("the app arm reads Unsupported for a grown history even when no capture carries a digest", async () => {
  const result = await probe.term!(termLibrary(() => undefined, "shared"))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain("shares the primary scrollback")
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

// @cpo/term 574c6ae3: the scrollback.total-lines app arm reached for feed, which TermProbeSource does not have,
// so every app taking that path would have thrown. This runs that arm on a source with write and no feed.
test("the scrollback.total-lines app arm writes through write, and its two frames decide nothing", async () => {
  const totalLines = ALL_PROBES.find((one) => one.id === "scrollback.total-lines")
  if (!totalLines?.term) throw new Error("missing scrollback.total-lines term arm")
  const writes: string[] = []
  const frames: { role: string; label: string; ref: string }[] = []
  const fake = {
    rows: 24,
    cols: 80,
    write: (text: string) => writes.push(text),
    capture: async ({ role, label }: { role: string; label: string }) => {
      const frame = { role, label, ref: `shot-${frames.length}` }
      frames.push(frame)
      return frame
    },
  } as unknown as TermProbeSource
  const result = await totalLines.term(fake)
  expect(writes.length, JSON.stringify(result)).toBeGreaterThan(0)
  expect(writes.join("")).toContain("TOP")
  expect(frames.map((frame) => frame.role)).toEqual(["control", "target"])
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("inconclusive")
})
