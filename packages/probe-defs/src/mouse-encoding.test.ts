/**
 * @failure An urxvt 1015 report without the +32 button offset is graded as support, or SGR is still on when 1015 is set.
 *   A terminal that ignores 1015 and answers in X10 form reads as a click that never arrived (WezTerm, #44173).
 * @level l1
 *   Warp reports clicks only while 1006 is on, Ghostty keeps the keypad numeric until 1035 is off, Terminal.app
 *   answers the keypad's plus with SS3 l, and VS Code reports the wheel only once small steps make a line (#34529).
 * @consumer input.urxvt-mouse app arm (#45557, LIST-C); the hosted Mac's mouse, wheel and keypad rows (#34529)
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import { withGuardedTerminalGeometry } from "./helpers.ts"
import { inputProbes, isUrxvtMouse, URXVT_CLICK_SETUP } from "./input.ts"
import { modesProbes as modeProbes } from "./modes.ts"
import type { TermProbeSource } from "./types.ts"

test("an urxvt report must carry the 32 button offset", () => {
  expect(isUrxvtMouse("\x1b[32;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[35;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[0;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[1;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[<0;5;3M")).toBe(false)
})

test("SGR is switched off before 1015 is switched on", () => {
  expect(URXVT_CLICK_SETUP).toBe("\x1b[?1006l\x1b[?1015h")
})

/** Clicks a terminal that answers in SGR form while 1006 is on and with `answer` otherwise. */
function click(answer: string, keys = false) {
  let [sgr, received] = [false, ""]
  return inputProbes.find((probe) => probe.id === "input.urxvt-mouse")!.term!({
    write: (bytes: string) => {
      if (bytes.includes("?1006")) sgr = bytes.includes("?1006h")
    },
    input: {
      injectClick: async () => {
        received += sgr ? "\x1b[<0;40;12M\x1b[<0;40;12m" : answer
      },
      injectKey: async () => {
        if (keys) received += "a"
      },
    },
    readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
      received = ""
      await act()
      return pattern.exec(received)
    },
  } as unknown as TermProbeSource)
}

test.each([
  ["urxvt", "\x1b[32;40;12M\x1b[35;40;12M", "\x1b[32;40;12M", "supported"],
  ["X10", "\x1b[M H,\x1b[M#H,", "\x1b[M H,", "unsupported"],
])("a click under 1015 answered in %s form", async (_, answer, report, outcome) => {
  const result = await click(answer)
  expect(result.observation?.outcome).toBe(outcome)
  expect(JSON.parse(result.assertions![0]!.observed)).toMatchObject({ mode: "1015", report })
})

test("a click under 1015 that isn't answered at all decides nothing", async () => {
  await expect(click("")).rejects.toThrow("click did not reach the app")
})

test("a click under 1015 that goes unreported while the key behind it arrives is a No", async () => {
  const result = await click("", true)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(JSON.parse(result.assertions![0]!.observed)).toMatchObject({ report: null, read: "a" })
})

/** A Mac app: what a click, a wheel notch and the keypad's plus send, given the modes the test has set. */
async function app(
  id: string,
  sends: (act: "click" | "drag" | "wheel" | "a" | "KP_Add", modes: Set<string>, column: number) => string,
  more: Record<string, unknown> = {},
  /** Plain moves get through to the window, and it reports nothing. */
  silentMoves = false,
) {
  const modes = new Set<string>()
  let [received, cols] = ["", 80]
  const probe = [...inputProbes, ...modeProbes].find((one) => one.id === id)!
  const result = await probe.term!(
    withGuardedTerminalGeometry(
      {
        kind: "live",
        now: () => Date.now(),
        write: (bytes: string) => {
          for (const [, mode, state] of bytes.matchAll(/\?(\d+)([hl])/g)) {
            if (state === "h") modes.add(mode!)
            else modes.delete(mode!)
          }
          if (bytes.includes("\x1b=")) modes.add("keypad")
          if (bytes.includes("\x1b>")) modes.delete("keypad")
        },
        query: async () => ["", "24", String(cols)],
        queryMode: async (mode: number) => (modes.has(String(mode)) ? "set" : "reset"),
        queryWithSentinel: async () => null,
        input: {
          injectClick: async (button: number, at?: { x: number }) => {
            received += sends(button === 1 ? "click" : "wheel", modes, at && at.x > 400 ? 100 : 48)
          },
          injectKey: async (key: "a" | "KP_Add") => {
            received += sends(key, modes, 0)
          },
          injectMove: async () => {
            if (!silentMoves) throw new Error("macOS move refused")
          },
          injectDrag: async () => {
            received += sends("drag", modes, 48)
          },
          resizeWindow: async (width: number, height: number) => {
            cols = width === 1400 ? 144 : 80
            return { width: 560, height }
          },
        },
        readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
          received = ""
          await act()
          return pattern.exec(received)
        },
        readInjected: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
          received = ""
          await act()
          return { match: pattern.exec(received), reason: "reply", raw: received, rawBase64: btoa(received) }
        },
        ...more,
      },
      probe,
      { rows: 24, cols: 80 },
    ) as unknown as TermProbeSource,
  )
  return { outcome: result.observation?.outcome, note: result.observation?.note, response: result.response, modes }
}

/** Warp 2026-12, but silent about plain moves: SGR while 1000 and 1006 are both on, a drag under 1002, nothing else. */
const warp = (act: string, modes: Set<string>, column: number) => {
  if (act === "a") return "a"
  if (act === "drag") return modes.has("1002") && modes.has("1006") ? `\x1b[<32;${column};12M` : ""
  const reports = act === "click" && modes.has("1000") && modes.has("1006")
  return reports ? `\x1b[<0;${column};12M\x1b[<0;${column};12m` : ""
}

// @failure Silence under mode 1003 becomes a No although no movement ever showed, or although the move was refused.
test("silence under mode 1003 is a No only beside a drag reported under 1002", async () => {
  const captureGeometry = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
  }
  const moved = await app("modes.mouse-all", warp, { captureGeometry }, true)
  expect(moved.outcome).toBe("unsupported")
  const still = await app(
    "modes.mouse-all",
    (act, modes, column) => (act === "drag" ? "" : warp(act, modes, column)),
    { captureGeometry },
    true,
  )
  expect(still.outcome).toBeUndefined()
  expect(still.response).toContain('"drag"')
  await expect(app("modes.mouse-all", warp, { captureGeometry })).rejects.toThrow("macOS move refused")
})

test.each([
  ["modes.mouse-sgr", "supported"],
  ["modes.utf8-mouse-1005", "unsupported"],
])("%s in a terminal that reports clicks in SGR form or not at all: %s", async (id, outcome) => {
  expect(await app(id, warp)).toMatchObject({ outcome })
  expect((await app(id, warp, { insideMultiplexer: true })).outcome).toBeUndefined()
  // The key behind the click never arrives: the same silence decides nothing.
  const deaf = await app(id, (act, modes, column) =>
    act === "a" && modes.has("1000") && !modes.has("1006") ? "" : warp(act, modes, column),
  )
  expect(deaf.outcome).toBeUndefined()
})

const keypad = (application: string, numLockRule: boolean) => (act: string, modes: Set<string>) => {
  if (act === "a") return "a"
  return modes.has("keypad") && !(numLockRule && modes.has("1035")) ? application : "+"
}

test.each([
  ["xterm's SS3 k", "\x1bOk", false, "supported", undefined],
  ["Terminal.app's SS3 l", "\x1bOl", false, "supported", undefined],
  ["a keypad that never changes", "+", false, "unsupported", undefined],
  ["a keypad that never changes, with 1035", "+", true, "unsupported", undefined],
  ["Ghostty's, numeric while 1035 is on", "\x1bOk", true, "supported", "off by default (CSI ? 1035 l)"],
])("the application keypad with %s", async (_name, application, numLockRule, outcome, note) => {
  const read = await app("modes.application-keypad", (act, modes) => {
    if (numLockRule && !started.has(modes)) modes.add("1035")
    started.add(modes)
    return keypad(application, numLockRule)(act, modes)
  })
  expect(read).toMatchObject({ outcome, note })
  expect([read.modes.has("1035"), read.modes.has("keypad")]).toEqual([numLockRule, false])
})
const started = new WeakSet<Set<string>>()

test.each([
  [1, "supported"],
  [3, "supported"],
])("a wheel that reports after %i notches", async (needed, outcome) => {
  let notches = 0
  const read = await app("input.xtest-wheel", (act) => {
    if (act === "click") return "\x1b[<0;40;12M"
    return ++notches >= needed ? "\x1b[<64;40;12M" : ""
  })
  expect(read.outcome).toBe(outcome)
  expect(JSON.parse(read.response!).notches).toBe(needed > 1 ? needed : undefined)
})

test("a wheel that never reports decides nothing, and stops turning", async () => {
  let notches = 0
  const read = app("input.xtest-wheel", (act) => {
    if (act === "click") return "\x1b[<0;40;12M"
    notches++
    return ""
  })
  await expect(read).rejects.toThrow("wheel did not reach the app")
  expect(notches).toBe(12)
})

test.each([
  ["arrows only with the mode on", (modes: Set<string>) => modes.has("1007"), "supported"],
  ["arrows whatever the mode says", () => true, "unsupported"],
  ["nothing at all", () => false, undefined],
])("1007 in a terminal whose wheel needs three notches for a line and sends %s", async (_name, arrows, outcome) => {
  let notches = 0
  const read = await app(
    "modes.alt-scroll-1007",
    (act, modes) => {
      if (act === "a") {
        notches = 0
        return "a"
      }
      if (modes.has("1000")) return "\x1b[<64;57;18M"
      return ++notches % 3 === 0 && arrows(modes) ? "\x1bOA" : ""
    },
    { queryMode: async () => null },
  )
  expect(read.outcome).toBe(outcome)
  expect(JSON.parse(read.response!)).toMatchObject({ notches: 5, control: "\x1b[<64;57;18Ma" })
})

describe("Piece 97 Part A: Warp dual-screen 1002 drags and 1003 moves (#34529)", () => {
  const captureGeometry = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
  }

  async function runWarpMouse(
    id: "input.button-event-mouse" | "modes.mouse-all",
    opts: {
      readonly backendName?: string
      readonly altMoves?: boolean
      readonly normalMoves?: (index: number) => boolean
      readonly clearingMoves?: boolean
      readonly modeOffLeak?: "alt" | "normal"
      readonly dropNormalRelease?: boolean
      readonly dropPositionAt?: number
      readonly dropPositionFrom?: number
      readonly dropSizeAt?: "before" | "after"
      readonly resizeDuringTest?: boolean
      /** What the second screen gives as its size: nothing, or rows and columns of its own. */
      readonly altSize?: readonly [rows: number, cols: number] | null
      readonly failWriteOf?: string
      readonly sameAltEnd?: boolean
    } = {},
  ) {
    const modes = new Set<string>()
    const writes: string[] = []
    let received = ""
    let dragCall = 0
    let normalDragCount = 0
    let normalMoveCount = 0
    let posCalls = 0
    let sizeCalls = 0
    let rows = 24
    let lastMove = ""
    const probe = [...inputProbes, ...modeProbes].find((one) => one.id === id)!
    const ctx = withGuardedTerminalGeometry(
      {
        kind: "live" as const,
        backendName: opts.backendName ?? "warp",
        now: () => Date.now(),
        captureGeometry,
        write: (bytes: string) => {
          writes.push(bytes)
          if (opts.failWriteOf !== undefined && bytes.includes(opts.failWriteOf)) throw new Error("the writer is closed")
          for (const [, mode, state] of bytes.matchAll(/\?(\d+)([hl])/g)) {
            if (state === "h") modes.add(mode!)
            else modes.delete(mode!)
          }
        },
        query: async (seq: string, pattern: RegExp) => {
          if (seq === "\x1b[18t") {
            sizeCalls += 1
            if (opts.dropSizeAt === "before" && sizeCalls === 1) return null
            if (opts.dropSizeAt === "after" && !modes.has("1049") && sizeCalls >= 2) return null
            if (modes.has("1049") && opts.altSize === null) return null
            const size = (modes.has("1049") && opts.altSize) || [rows, 80]
            return pattern.exec(`\x1b[8;${size[0]};${size[1]}t`)
          }
          return null
        },
        queryMode: async () => null,
        queryWithSentinel: async () => null,
        queryCursorPosition: async () => {
          posCalls += 1
          if (opts.dropPositionAt === posCalls || posCalls >= (opts.dropPositionFrom ?? Infinity)) return null
          return { row: 1, col: 1 }
        },
        input: {
          injectClick: async () => {
            if (modes.has("1000") && modes.has("1006")) received += "\x1b[<0;20;12M\x1b[<0;20;12m"
          },
          injectKey: async (key: string) => {
            received += key
          },
          injectMove: async (x: number, y: number) => {
            // A move to the place the mouse already has is no movement, so no terminal could report it.
            if (lastMove === `${x};${y}`) return
            lastMove = `${x};${y}`
            const onAlt = modes.has("1049")
            const col = Math.floor(x / 8) + 1
            const row = Math.floor(y / 16) + 1
            if (!modes.has("1003") || !modes.has("1006")) {
              if ((onAlt && opts.modeOffLeak === "alt") || (!onAlt && opts.modeOffLeak === "normal")) {
                received += `\x1b[<35;${col};${row}M`
              }
              return
            }
            if (onAlt) {
              if (opts.altMoves !== false) received += `\x1b[<35;${col};${row}M`
              return
            }
            if (opts.resizeDuringTest) rows = 30
            const idx = normalMoveCount++
            if (opts.normalMoves?.(idx)) received += `\x1b[<35;${col};${row}M`
          },
          injectDrag: async () => {
            const onAlt = modes.has("1049")
            const endCol = opts.sameAltEnd ? 40 : dragCall % 2 === 0 ? 40 : 32
            dragCall += 1
            lastMove = ""
            if (!(modes.has("1002") || modes.has("1003")) || !modes.has("1006")) {
              if ((onAlt && opts.modeOffLeak === "alt") || (!onAlt && opts.modeOffLeak === "normal")) {
                received += `\x1b[<32;30;12M`
              }
              return
            }
            if (onAlt) {
              const held = opts.altMoves === false ? "" : `\x1b[<32;30;12M`
              received += `\x1b[<0;20;12M${held}\x1b[<0;${endCol};12m`
              return
            }
            if (opts.resizeDuringTest) rows = 30
            const n = normalDragCount++
            if (n === 0) {
              // Clearing drag: simulates a stuck is_selecting flag cleared on release.
              const held = opts.clearingMoves === false ? "" : `\x1b[<32;30;12M`
              received += `\x1b[<0;20;12M${held}\x1b[<0;${endCol};12m`
              return
            }
            const idx = n - 1
            const held = opts.normalMoves?.(idx) ? `\x1b[<32;30;12M` : ""
            const release = opts.dropNormalRelease && idx === 1 ? "" : `\x1b[<0;${endCol};12m`
            received += `\x1b[<0;20;12M${held}${release}`
          },
        },
        readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
          received = ""
          await act()
          return pattern.exec(received)
        },
        readInjected: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
          received = ""
          await act()
          return { match: pattern.exec(received), reason: "reply", raw: received, rawBase64: btoa(received) }
        },
      },
      probe,
      {
        get cols() {
          return 80
        },
        get rows() {
          return rows
        },
      },
    ) as unknown as TermProbeSource
    const result = await probe.term!(ctx)
    return { result, writes, modes }
  }

  test.each(["input.button-event-mouse", "modes.mouse-all"] as const)(
    "%s: Warp alt-screen moves + normal-screen silence grades Unsupported with alt-screen-only sentence and stores all raw bytes",
    async (id) => {
      const { result, modes } = await runWarpMouse(id, { clearingMoves: true })
      expect(result.observation?.outcome).toBe("unsupported")
      expect(result.note).toBe("Warp reports these moves only while a program uses the second screen.")
      expect(result.observation?.note).toBe("Warp reports these moves only while a program uses the second screen.")
      const record = JSON.parse(result.response!)
      expect(record.altScreen.on).toHaveLength(2)
      expect(record.altScreen.off).toBe("a")
      expect(record.normalScreen.clearingDrag).toContain("\x1b[<32;30;12M")
      expect(record.normalScreen.on).toHaveLength(3)
      expect(record.normalScreen.off).toBe("a")
      expect(modes.size).toBe(0)
    },
  )

  test.each(["input.button-event-mouse", "modes.mouse-all"] as const)(
    "%s: moves on both screens grades Supported",
    async (id) => {
      const { result } = await runWarpMouse(id, { normalMoves: () => true })
      expect(result.observation?.outcome).toBe("supported")
    },
  )

  test.each([
    ["second-screen control misses moves", { altMoves: false }],
    ["second-screen drags end in the same cell", { sameAltEnd: true }],
    ["mode-off leaks on second screen", { modeOffLeak: "alt" as const }],
    ["mode-off leaks on normal screen", { modeOffLeak: "normal" as const }],
    ["only 1 of 3 normal drags moves", { normalMoves: (i: number) => i === 0 }],
    ["normal drag misses release", { dropNormalRelease: true }],
    ["position question unanswered", { dropPositionAt: 3 }],
    ["CSI 18 t unanswered before", { dropSizeAt: "before" as const }],
    ["CSI 18 t unanswered after", { dropSizeAt: "after" as const }],
    ["window size changed", { resizeDuringTest: true }],
  ])("input.button-event-mouse stays Open when %s", async (_name, opts) => {
    const { result } = await runWarpMouse("input.button-event-mouse", opts)
    expect(result.observation?.outcome).toBeUndefined()
    expect(result.notTested).toBeDefined()
  })

  test.each([
    ["second-screen control misses moves", { altMoves: false }],
    ["mode-off leaks on second screen", { modeOffLeak: "alt" as const }],
    ["mode-off leaks on normal screen", { modeOffLeak: "normal" as const }],
    ["only 1 of 3 normal moves reports", { normalMoves: (i: number) => i === 1 }],
    ["position question unanswered", { dropPositionAt: 4 }],
    ["CSI 18 t unanswered before", { dropSizeAt: "before" as const }],
    ["CSI 18 t unanswered after", { dropSizeAt: "after" as const }],
    ["window size changed", { resizeDuringTest: true }],
  ])("modes.mouse-all stays Open when %s", async (_name, opts) => {
    const { result } = await runWarpMouse("modes.mouse-all", opts)
    expect(result.observation?.outcome).toBeUndefined()
    expect(result.notTested).toBeDefined()
  })

  test.each(["input.button-event-mouse", "modes.mouse-all"] as const)(
    "%s: ends the run when nobody can say which screen is open afterwards",
    async (id) => {
      for (const dropPositionFrom of [1, 6]) {
        await expect(runWarpMouse(id, { dropPositionFrom })).rejects.toMatchObject({ name: "MutationRestoreRefused" })
      }
    },
  )

  test.each(["input.button-event-mouse", "modes.mouse-all"] as const)(
    "%s: a second screen of unknown or impossible size decides nothing; one of another size does",
    async (id) => {
      for (const altSize of [null, [1, 1], [24, 5]] as const) {
        const { result, modes } = await runWarpMouse(id, { altSize })
        expect(result.observation, String(altSize)).toBeUndefined()
        expect(result.notTested?.noObservable).toMatch(/^Open: .*size/u)
        expect(JSON.parse(result.response!).altScreen.on.length).toBeLessThanOrEqual(altSize?.[0] === 24 ? 1 : 0)
        expect(modes.size).toBe(0)
      }
      const { result } = await runWarpMouse(id, { altSize: [26, 83] })
      expect(result.observation?.outcome).toBe("unsupported")
    },
  )

  test.each(["input.button-event-mouse", "modes.mouse-all"] as const)(
    "%s: ends the run when the clean-up can't even be written",
    async (id) => {
      await expect(runWarpMouse(id, { failWriteOf: "\x1b[?1049l" })).rejects.toMatchObject({
        name: "MutationRestoreRefused",
      })
    },
  )

  test("non-Warp apps never enter the alternate screen during 1002 or 1003 probes", async () => {
    const { writes } = await runWarpMouse("input.button-event-mouse", { backendName: "kitty" })
    expect(writes.join("")).not.toContain("1049")
  })

  test("Piece 98 #4: fake source enforces unified.ts's UndeclaredTerminalGeometry guard", () => {
    const undeclared = withGuardedTerminalGeometry(
      { kind: "live" as const },
      { id: "input.button-event-mouse" },
      { cols: 80, rows: 24 },
    )
    expect(() => undeclared.rows).toThrow(/accessed undeclared or unavailable terminal geometry/)
    expect(() => undeclared.cols).toThrow(/accessed undeclared or unavailable terminal geometry/)
    try {
      void undeclared.rows
    } catch (error) {
      expect((error as Error).name).toBe("UndeclaredTerminalGeometry")
    }
    const declared = withGuardedTerminalGeometry(
      { kind: "live" as const },
      { id: "modes.deccolm", termNeedsGeometry: true },
      { cols: 80, rows: 24 },
    )
    expect(declared.cols).toBe(80)
    expect(declared.rows).toBe(24)
  })
})
