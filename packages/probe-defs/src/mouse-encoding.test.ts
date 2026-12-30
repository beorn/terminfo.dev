/**
 * @failure An urxvt 1015 report without the +32 button offset is graded as support, or SGR is still on when 1015 is set.
 *   A terminal that ignores 1015 and answers in X10 form reads as a click that never arrived (WezTerm, #44173).
 * @level l1
 *   Warp reports clicks only while 1006 is on, Ghostty keeps the keypad numeric until 1035 is off, Terminal.app
 *   answers the keypad's plus with SS3 l, and VS Code reports the wheel only once small steps make a line (#34529).
 * @consumer input.urxvt-mouse app arm (#45557, LIST-C); the hosted Mac's mouse, wheel and keypad rows (#34529)
 * @testonly none
 */
import { expect, test } from "vitest"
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
  evidence?: string,
  /** Plain moves get through to the window, and it reports nothing. */
  silentMoves = false,
) {
  const modes = new Set<string>()
  let [received, cols] = ["", 80]
  const probe = [...inputProbes, ...modeProbes].find((one) => one.id === id)!
  const result = await probe.term!({
    kind: "live",
    now: () => Date.now(),
    cols: 80,
    rows: 24,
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
      unreportedMoves: () => evidence && { evidence, move: async () => {} },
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
  } as unknown as TermProbeSource)
  return { outcome: result.observation?.outcome, note: result.observation?.note, response: result.response, modes }
}

/** Warp 2026-12, but silent about plain moves: SGR while 1000 and 1006 are both on, a drag under 1002, nothing else. */
const warp = (act: string, modes: Set<string>, column: number) => {
  if (act === "a") return "a"
  if (act === "drag") return modes.has("1002") && modes.has("1006") ? `\x1b[<32;${column};12M` : ""
  const reports = act === "click" && modes.has("1000") && modes.has("1006")
  return reports ? `\x1b[<0;${column};12M\x1b[<0;${column};12m` : ""
}

test("a run that saw Warp report drags but no plain moves says so, and only then is mode 1003 a No", async () => {
  const captureGeometry = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
  }
  const { outcome, note, response } = await app("modes.mouse-all", warp, { captureGeometry }, "a drag between the two")
  expect(outcome).toBe("unsupported")
  expect(note).toBe("With this mode the terminal reports a drag, but nothing when the pointer moves without a button.")
  expect(response).toContain("a drag between the two")
  await expect(app("modes.mouse-all", warp, { captureGeometry })).rejects.toThrow("macOS move refused")
})

// @failure A run without its own proof takes silence under mode 1003 for a No, although no movement ever showed.
test("without the run's proof, silence under mode 1003 is a No only beside a drag reported under 1002", async () => {
  const captureGeometry = {
    geometry: { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 },
  }
  const moved = await app("modes.mouse-all", warp, { captureGeometry }, undefined, true)
  expect(moved.outcome).toBe("unsupported")
  const still = await app(
    "modes.mouse-all",
    (act, modes, column) => (act === "drag" ? "" : warp(act, modes, column)),
    { captureGeometry },
    undefined,
    true,
  )
  expect(still.outcome).toBeUndefined()
  expect(still.response).toContain('"drag"')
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
