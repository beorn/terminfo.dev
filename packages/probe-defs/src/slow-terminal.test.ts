/**
 * @failure "Always off" alone reads "no", though iTerm2 3.7.10 answers that for a mode it can do (#45888).
 *   A slow machine reads "no": a click report that comes after a quiet second is graded Unsupported, and Up
 *   stuck in application form reads as a result (#44175 row 4). A key or click that overtakes the switch written
 *   before it is prevented in one place, the collector (unified.test.ts, "the position question before a press").
 * @level l1
 * @consumer the app arms of input.x10-mouse, input.kitty-click-events and the nine mode tests that try an effect
 * @testonly none
 */
import { expect, test } from "vitest"
import { inputProbes } from "./input.ts"
import { modesProbes } from "./modes.ts"
import type { ProbeCallbackResult, TermProbeSource } from "./types.ts"

type Terminal = {
  /** Answers "always off" (4) whenever it is asked about a mode. */
  saysAlwaysOff?: true
  /** This mode does nothing here, though the terminal takes its switch. */
  lacks?: string
  /** The run's own name for the terminal. */
  name?: string
  /** No way to click here, as on a Mac without the key route. */
  noInput?: true
  /** Reports a click in X10 form while mode 9 is on. */
  x10?: true
  /** Reports a click inside a prompt marked click_events=1. */
  promptClicks?: true
  /** Up is SS3 A while application cursor keys are on; "always" sends SS3 A whatever the mode. */
  applicationCursor?: true | "always"
  /** What this read (counted from 0) waited for arrives after it has closed. */
  slowRead?: number
  /** A prompt click is held back this long, and a second click inside that time swallows both, as Kitty does. */
  heldPromptClickMs?: number
  /** Every key arrives this long after it is pressed, as the Mac route's 0.3 s sleep after each key makes them. */
  keyDelayMs?: number
}

function terminal(kind: Terminal) {
  const modes = new Set<string>()
  let [prompt, arrived, reads] = [false, "", 0]
  let [arrivalAt, printed] = [0, 0]
  const on = (mode: string) => modes.has(mode) && kind.lacks !== mode
  let [held, heldCount] = [undefined as ReturnType<typeof setTimeout> | undefined, 0]
  const click = () => {
    if (on("1000") || on("1003")) return on("1006") ? "\x1b[<0;40;12M\x1b[<0;40;12m" : "\x1b[M H,\x1b[M#H,"
    if (modes.has("9") && kind.x10) return "\x1b[M H,"
    if (!(prompt && kind.promptClicks)) return ""
    if (kind.heldPromptClickMs === undefined) return "\x1b[<0;40;12M\x1b[<0;40;12m"
    heldCount += 1
    if (heldCount > 1) {
      clearTimeout(held)
      ;[held, heldCount] = [undefined, 0]
      return ""
    }
    held = setTimeout(() => {
      ;[held, heldCount] = [undefined, 0]
      arrived += "\x1b[<0;40;12M\x1b[<0;40;12m"
    }, kind.heldPromptClickMs)
    return ""
  }
  const up = () => (kind.applicationCursor === "always" || (kind.applicationCursor && on("1")) ? "\x1bOA" : "\x1b[A")
  return {
    write: (bytes: string) => {
      for (const [, mode, on, mark] of bytes.matchAll(/\x1b\[\?(\d+)([hl])|\x1b\]133;(A;click_events=1|B)\x07/g)) {
        if (mark) prompt = mark !== "B"
        else if (on === "h") modes.add(mode!)
        else modes.delete(mode!)
      }
      if (bytes.includes("\x1b[H")) printed = 0
      printed += bytes.replace(/\x1b\[[?\d;]*[A-Za-z]/g, "").length
    },
    cols: 80,
    rows: 24,
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 } },
    queryCursorPosition: async () =>
      printed > 80 && on("7") ? { row: 2, col: printed - 79 } : { row: 1, col: Math.min(printed + 1, 80) },
    queryWithSentinel: async (query: string, pattern: RegExp) => {
      if (query === "\x1b[18t") return pattern.exec(`\x1b[8;24;${on("3") ? 132 : 80}t`)
      return kind.saysAlwaysOff ? pattern.exec(query.replace("$p", ";4$y")) : null
    },
    ...(kind.name !== undefined && { backendName: kind.name }),
    ...(!kind.noInput && {
      input: {
        injectClick: async () => {
          arrived += click()
        },
        injectMove: async () => {
          if (on("1003")) arrived += "\x1b[<35;40;12M"
        },
        injectDrag: async () => {
          if (on("1002")) arrived += "\x1b[<32;40;12M"
        },
        injectKey: async (key: string) => {
          const bytes = key === "Up" ? up() : key
          if (kind.keyDelayMs === undefined) arrived += bytes
          else {
            arrivalAt = Math.max(arrivalAt, Date.now()) + kind.keyDelayMs
            setTimeout(() => {
              arrived += bytes
            }, arrivalAt - Date.now())
          }
        },
      },
    }),
    readInput: async (pattern: RegExp, ms = 1000, act?: () => Promise<void>) => {
      const closing = reads++
      arrived = ""
      const deadline = Date.now() + ms
      await act?.()
      for (;;) {
        if (closing === kind.slowRead) return null
        const match = pattern.exec(arrived)
        if (match) return match
        if (Date.now() >= deadline) return null
        await new Promise<void>((resolve) => setTimeout(resolve, 5))
      }
    },
  } as unknown as TermProbeSource
}

const run = (id: string, kind: Terminal) =>
  [...inputProbes, ...modesProbes].find((definition) => definition.id === id)!.term!(terminal(kind))

const outcome = (result: ProbeCallbackResult) => result.observation?.outcome
const noResult = (result: ProbeCallbackResult) => ({
  outcome: outcome(result),
  status: result.tests?.[0]?.status,
  reason: result.tests?.[0]?.reason,
})

const KEY_MISSING = "The key pressed after the click did not arrive, so nothing shows whether the click was reported"

test.each([
  ["input.x10-mouse", { x10: true }, "supported"],
  ["input.x10-mouse", {}, "unsupported"],
  ["input.kitty-click-events", { promptClicks: true }, "supported"],
  ["input.kitty-click-events", {}, "unsupported"],
  ["modes.application-cursor", { applicationCursor: true }, "supported"],
  ["modes.application-cursor", {}, "unsupported"],
] as const)("%s on a prompt terminal %j reads %s", async (id, kind, expected) => {
  expect(outcome(await run(id, kind))).toBe(expected)
})

// The answer decides nothing where a click can (@cto b265a4eb).
test("a terminal that says always off and reports the click is supported", async () => {
  expect(outcome(await run("input.x10-mouse", { x10: true, saysAlwaysOff: true }))).toBe("supported")
})

test.each([
  ["modes.application-cursor", "1", "unsupported"],
  // A size reply can name the window, so a width that stays the same decides nothing without a picture.
  ["modes.deccolm", "3", undefined],
  ["modes.auto-wrap", "7", "unsupported"],
  ["modes.mouse-tracking", "1000", "unsupported"],
  ["modes.mouse-all", "1003", "unsupported"],
  ["modes.mouse-sgr", "1006", "unsupported"],
] as const)("%s says always off: with the effect of ?%s it is supported, without it %s", async (id, lacks, without) => {
  const off = { applicationCursor: true, saysAlwaysOff: true } as const
  expect(outcome(await run(id, off))).toBe("supported")
  expect(outcome(await run(id, { ...off, lacks }))).toBe(without)
})

test.each([
  ["modes.application-cursor", "1"],
  ["modes.deccolm", "3"],
  ["modes.mouse-tracking", "1000"],
  ["modes.mouse-all", "1003"],
  ["modes.mouse-sgr", "1006"],
  ["modes.alt-screen.enter", "1049"],
  ["modes.altscreen-1047", "1047"],
  ["modes.bracketed-paste", "2004"],
] as const)("%s says always off and nothing here can try ?%s: no result", async (id, lacks) => {
  const result = await run(id, { saysAlwaysOff: true, noInput: true, lacks })
  expect(outcome(result)).toBeUndefined()
  expect(result.notTested?.noObservable).toContain(
    `The terminal says mode ${lacks} is always off, and nothing tried it`,
  )
})

test("without a click, always off is no result, except where the terminal's own source keeps the mode off", async () => {
  const off = { saysAlwaysOff: true, noInput: true } as const
  const pixel = await run("input.pixel-mouse", { ...off, name: "iterm2" })
  expect(outcome(pixel)).toBeUndefined()
  expect(pixel.notTested?.noObservable).toContain("The terminal says mode 1016 is always off, and nothing tried it")
  for (const [name, id] of [
    ["iterm2", "input.x10-mouse"],
    ["com.microsoft.VSCode", "input.urxvt-mouse"],
    ["cursor", "input.urxvt-mouse"],
    ["com.microsoft.VSCode", "modes.utf8-mouse-1005"],
    ["cursor", "modes.utf8-mouse-1005"],
  ] as const)
    expect(outcome(await run(id, { ...off, name })), `${name} ${id}`).toBe("unsupported")
})

test.each([
  ["input.x10-mouse", { x10: true, slowRead: 1 }],
  ["input.kitty-click-events", { promptClicks: true, slowRead: 2 }],
  ["input.kitty-click-events", { promptClicks: true, slowRead: 3 }],
] as const)("%s decides nothing when the click's read closes before its key arrives (%j)", async (id, kind) => {
  expect(noResult(await run(id, kind))).toEqual({
    outcome: undefined,
    status: "probe-todo",
    reason: KEY_MISSING,
  })
})

test("a click read ends on the key, and the record keeps what came before it", async () => {
  const x10 = JSON.parse((await run("input.x10-mouse", { x10: true })).response!)
  expect(x10).toMatchObject({ mode: "9", read: "\x1b[M H,a", report: "\x1b[M H," })
  const silent = JSON.parse((await run("input.x10-mouse", {})).response!)
  expect(silent).toMatchObject({ mode: "9", read: "a", report: null })
  const prompt = JSON.parse((await run("input.kitty-click-events", { promptClicks: true })).response!)
  expect(prompt).toMatchObject({ unmarked: "a", negativeControl: null, read: "\x1b[<0;40;12M\x1b[<0;40;12ma" })
  expect(prompt.report).toBe("\x1b[<0;40;12M")
})

// Kitty 0.49.2 holds a single prompt click until its click interval passes, and a second click inside that
// interval swallows both (mouse.c: dispatch_possible_click -> timer -> send_pending_click_to_window), so the
// key that ends the read has to wait out the interval instead of racing it.
test("a Kitty that holds its prompt click back still reads the click, not the key alone", async () => {
  const held = JSON.parse(
    (await run("input.kitty-click-events", { promptClicks: true, heldPromptClickMs: 500 })).response!,
  )
  expect(held).toMatchObject({ unmarked: "a", read: "\x1b[<0;40;12M\x1b[<0;40;12ma", report: "\x1b[<0;40;12M" })
})

test("Up in application form with the mode reset decides nothing", async () => {
  const result = await run("modes.application-cursor", { applicationCursor: "always" })
  expect(noResult(result)).toEqual({
    outcome: undefined,
    status: "probe-todo",
    reason: "Up was in application form with the mode reset, so the set and reset readings cannot be compared",
  })
  expect(JSON.parse(result.response!)).toMatchObject({ reset: "\x1bOAa", set: "\x1bOAa", resetAgain: "\x1bOAa" })
})

// The Mac route presses Up and the plain a that ends the read through a helper that sleeps 0.3 s after each key, so the
// pair cannot fit in one key's second: run 51633010904 read "no Up code followed by the plain a" in every arm.
test("application cursor: Up and the plain a arrive a Mac route's sleep apart, and the row still reads", async () => {
  expect(outcome(await run("modes.application-cursor", { applicationCursor: true, keyDelayMs: 550 }))).toBe("supported")
})
