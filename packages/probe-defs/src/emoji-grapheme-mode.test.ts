/**
 * @failure Declared-width emoji rows turn xterm's grapheme mode 2027 on before measuring, so a terminal that ships
 *   it off is graded Supported without the default ever being measured, or the mode is dropped back to off without
 *   reading the state it had (#45557, @cpo/term ef7ef92c, @cto 80c74184).
 * @level l1
 * @consumer text.wide.emoji-flags, text.wide.emoji-vs16, text.wide.emoji-zwj and unicode.grapheme-cursor.
 * @testonly none
 */
import { expect, test } from "vitest"
import { graphemeModeQualifier } from "./grapheme-mode-qualifier.ts"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource, ProbeDefinition } from "./types.ts"

const ROWS = ["text.wide.emoji-flags", "text.wide.emoji-vs16", "text.wide.emoji-zwj", "unicode.grapheme-cursor"]
/** @cto 6cabdb66: the shared outcomes run once, on one row; only the default-first pair runs on all four. */
const SHARED_ROW = ROWS[0]!
const SAMPLES: Record<string, string> = {
  "text.wide.emoji-flags": "\u{1F1FA}\u{1F1F8}",
  "text.wide.emoji-vs16": "\u263A\uFE0F",
  "text.wide.emoji-zwj": "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
  "unicode.grapheme-cursor": "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
}
const QUALIFIER = "off by default (CSI ? 2027 h)"
const WEZTERM_QUALIFIER = "off by default (OSC 1337;UnicodeVersion=14)"
/** WezTerm's own Unicode version switch: the width it ships behind a setting (@cpo/term 93add4da). */
const UNICODE_VERSION_ON = "\x1b]1337;UnicodeVersion=14\x07"

function definition(id: string): ProbeDefinition {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found?.lib) throw new Error(`Missing library probe ${id}`)
  return found
}

interface FakeOptions {
  /** The mode's state before the probe runs. */
  modeOn?: boolean
  /** What DECRQM answers; absent means the state itself (1 set, 2 reset). */
  answers?: "set" | "reset" | "permanent" | "unknown" | "silent"
  /** Whether DECSET 2027 has any effect. */
  honours?: boolean
  /** Whether the sample joins while the mode is on (default true) and while it is off (default false). */
  joinsOn?: boolean
  joinsOff?: boolean
  /** Drop the sentinel marker while the mode is on, so the second try cannot be measured. */
  markerDroppedOn?: boolean
  /** Drop the sentinel marker in every attempt, so the default itself cannot be measured. */
  markerDroppedAlways?: boolean
  /** The backend the probe runs as; the Unicode version switch is WezTerm's alone. */
  backendName?: string
  /** Whether OSC 1337;UnicodeVersion=14 joins the sample (2027 never does in this variant). */
  joinsWithUnicodeVersion?: boolean
}

/** A grid that joins a declared sample into one wide cell only while mode 2027 is on. */
function fakeEngine(options: FakeOptions = {}) {
  const modeOn = options.modeOn ?? false
  const honours = options.honours ?? true
  const joinsOn = options.joinsOn ?? true
  const joinsOff = options.joinsOff ?? false
  const cols = 80
  let cells = Array.from({ length: cols }, () => ({ char: "", wide: false }))
  let x = 0
  let y = 0
  let mode = modeOn
  let unicode14 = false
  let replies = ""
  const feeds: string[] = []
  const write = (char: string, wide: boolean) => {
    cells[x] = { char, wide }
    if (wide) cells[x + 1] = { char: "", wide: false }
    x += wide ? 2 : 1
  }
  const writeCluster = (cluster: string) => {
    if ((mode ? joinsOn : joinsOff) || (unicode14 && options.joinsWithUnicodeVersion === true)) write(cluster, true)
    else for (const scalar of Array.from(cluster)) write(scalar, false)
  }
  const feed = (text: string) => {
    feeds.push(text)
    for (let index = 0; index < text.length;) {
      const rest = text.slice(index)
      if (rest.startsWith("\x1b[?2027$p")) {
        const answer = options.answers ?? (mode ? "set" : "reset")
        const ps = answer === "set" ? 1 : answer === "reset" ? 2 : answer === "permanent" ? 4 : 0
        if (answer !== "silent") replies += `\x1b[?2027;${ps}$y`
        index += 9
        continue
      }
      if (rest.startsWith(UNICODE_VERSION_ON)) {
        unicode14 = true
        index += UNICODE_VERSION_ON.length
        continue
      }
      if (rest.startsWith("\x1b[?2027h") || rest.startsWith("\x1b[?2027l")) {
        if (honours) mode = rest.startsWith("\x1b[?2027h")
        index += 8
        continue
      }
      const csi = /^\x1b\[([0-9;]*)([A-Za-z])/u.exec(rest)
      if (csi) {
        const params = csi[1]!.split(";").map(Number)
        if (csi[2] === "H") {
          y = (params[0] ?? 1) - 1
          x = (params[1] ?? 1) - 1
        } else if (csi[2] === "K") {
          cells = cells.map(() => ({ char: "", wide: false }))
        }
        index += csi[0].length
        continue
      }
      const sample = Object.values(SAMPLES).find((value) => rest.startsWith(value))
      if (sample !== undefined) {
        writeCluster(sample)
        index += sample.length
        continue
      }
      const scalar = String.fromCodePoint(rest.codePointAt(0)!)
      if (scalar === "\u{1F30D}") write(scalar, true)
      else if (scalar === "X" && (options.markerDroppedAlways === true || (mode && options.markerDroppedOn === true))) {
        // the engine swallowed the marker under 2027; the second try cannot be attributed
      } else if (scalar >= " " && scalar !== "\x7f") write(scalar, false)
      index += scalar.length
    }
  }
  const source = {
    backendName: options.backendName ?? "fake-grapheme",
    kind: "lib",
    cols,
    feed,
    feedCapture: (text: string) => {
      replies = ""
      feed(text)
      return replies
    },
    getCell: (_row: number, col: number) => ({ char: cells[col]?.char ?? "", wide: cells[col]?.wide ?? false }),
    getCursor: () => ({ x, y, visible: null, style: null }),
    getMode: () => null,
    getText: () => cells.map((cell) => cell.char).join(""),
    getScrollback: () => ({ viewportOffset: 0, totalLines: 1, screenLines: 1 }),
  } as unknown as LibProbeSource
  return { source, feeds, mode: () => mode }
}

test.each(ROWS)("%s measures the default first and never touches 2027 when that passes", (id) => {
  const engine = fakeEngine({ joinsOff: true })
  const result = definition(id).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
  expect(result.note).toBeUndefined()
  const response = JSON.parse(result.response ?? "{}")
  expect(response.default, "the default reading is retained").toBeDefined()
  expect(response.withMode).toBeUndefined()
  expect(
    engine.feeds.some((text) => text.includes("\x1b[?2027h")),
    "no DECSET after a default pass",
  ).toBe(false)
})

test.each(ROWS)("%s turns 2027 on only after a miss and reads it off by default", (id) => {
  const engine = fakeEngine()
  const result = definition(id).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
  expect(result.note, "the status carries the qualifier").toBe(QUALIFIER)
  const response = JSON.parse(result.response ?? "{}")
  expect(response.decrpm, "the reset state that was read").toContain("2027;2$y")
  expect(response.default, "the default reading is retained").toBeDefined()
  expect(response.withMode, "the second reading is retained").toBeDefined()
  expect(engine.mode(), "the state read (reset) is restored").toBe(false)
})

test("text.wide.emoji-vs16 measures WezTerm's own Unicode version switch after 2027 misses", () => {
  const engine = fakeEngine({ backendName: "wezterm", joinsOn: false, joinsWithUnicodeVersion: true })
  const result = definition("text.wide.emoji-vs16").lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
  expect(result.note, "the status names WezTerm's switch").toBe(WEZTERM_QUALIFIER)
  const response = JSON.parse(result.response ?? "{}")
  expect(response.default, "the default reading is retained").toBeDefined()
  expect(response.withMode, "the 2027 reading is retained").toBeDefined()
  expect(response.withUnicodeVersion, "the switch reading is retained").toBeDefined()
  expect(engine.mode(), "the 2027 state read is restored").toBe(false)
})

test("the Unicode version switch is never fed to another engine", () => {
  const engine = fakeEngine({ joinsOn: false, joinsWithUnicodeVersion: true })
  const result = definition("text.wide.emoji-vs16").lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(
    engine.feeds.some((text) => text.includes(UNICODE_VERSION_ON)),
    "no WezTerm switch elsewhere",
  ).toBe(false)
})

test("an unmeasured default never reaches WezTerm's own switch", () => {
  const engine = fakeEngine({
    backendName: "wezterm",
    joinsOn: false,
    joinsWithUnicodeVersion: true,
    markerDroppedAlways: true,
  })
  const result = definition("text.wide.emoji-vs16").lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("inconclusive")
  expect(
    engine.feeds.some((text) => text.includes(UNICODE_VERSION_ON)),
    "no switch without a default miss",
  ).toBe(false)
})

test("WezTerm stays unsupported when its own switch does not join the sample", () => {
  const engine = fakeEngine({ backendName: "wezterm", joinsOn: false })
  const result = definition("text.wide.emoji-vs16").lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("still did not join with mode 2027 on")
  expect(result.note).toContain("still did not join with OSC 1337;UnicodeVersion=14")
  expect(engine.mode(), "the 2027 state read is restored").toBe(false)
})

test("the qualifier recogniser reads both off-by-default wordings and nothing else", () => {
  expect(graphemeModeQualifier.fromReason(QUALIFIER)).toBe(QUALIFIER)
  expect(graphemeModeQualifier.fromReason(` ${WEZTERM_QUALIFIER} `)).toBe(WEZTERM_QUALIFIER)
  expect(graphemeModeQualifier.fromReason("off by default")).toBeUndefined()
  expect(graphemeModeQualifier.fromReason(undefined)).toBeUndefined()
})

test(`${SHARED_ROW} never turns on a mode the terminal does not know`, () => {
  for (const answers of ["unknown", "silent"] as const) {
    const engine = fakeEngine({ answers })
    const result = definition(SHARED_ROW).lib!(engine.source)
    expect(result.observation?.outcome, `${answers}: ${result.note ?? result.response}`).toBe("unsupported")
    expect(result.note).toContain("does not recognise DEC private mode 2027")
    expect(
      engine.feeds.some((text) => text.includes("\x1b[?2027h")),
      `${answers}: no blind DECSET`,
    ).toBe(false)
  }
})

test(`${SHARED_ROW} does not turn on a mode that was already set`, () => {
  const engine = fakeEngine({ modeOn: true, answers: "set", joinsOff: false, joinsOn: false })
  const result = definition(SHARED_ROW).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("already set")
  expect(
    engine.feeds.some((text) => text.includes("\x1b[?2027h")),
    "no DECSET when the mode was already set",
  ).toBe(false)
})

test(`${SHARED_ROW} never turns on a mode the terminal reports permanently reset`, () => {
  // @cpo/term ce5fd711: a 4 reply means the mode cannot be turned on at all, so the code must not treat it like 2.
  const engine = fakeEngine({ answers: "permanent" })
  const result = definition(SHARED_ROW).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("permanently reset")
  expect(
    engine.feeds.some((text) => text.includes("\x1b[?2027h")),
    "no DECSET for a permanent reset",
  ).toBe(false)
})

test(`${SHARED_ROW} stays unsupported when the second try still does not join`, () => {
  const engine = fakeEngine({ joinsOn: false })
  const result = definition(SHARED_ROW).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.note).toContain("still did not join with mode 2027 on")
  expect(engine.mode(), "the reset state read is restored even on a miss").toBe(false)
})

test("the second try cannot be measured: To do, not a No", () => {
  const engine = fakeEngine({ markerDroppedOn: true })
  const result = definition(SHARED_ROW).lib!(engine.source)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("inconclusive")
  expect(result.note).toContain("second try under mode 2027 could not be measured")
  expect(result.observation?.reason).toBe("insufficient-evidence")
  expect(engine.mode(), "the reset state read is restored").toBe(false)
  const cursor = fakeEngine()
  // A source that answers DECRQM 2 and joins under 2027, but whose CUP stops reaching home while the mode is on.
  const source = {
    ...cursor.source,
    feed: (text: string) => {
      cursor.source.feed(text.includes("\x1b[1;1H\x1b[2K\x1b[1;1H") && cursor.mode() ? "\x1b[1;2H" : text)
    },
  } as unknown as LibProbeSource
  const cursorResult = definition("unicode.grapheme-cursor").lib!(source)
  expect(cursorResult.observation?.outcome, cursorResult.note ?? cursorResult.response).toBe("inconclusive")
  expect(cursorResult.note).toContain("Target CUP did not reach sample start")
  expect(cursor.mode(), "the reset state read is restored").toBe(false)
})
