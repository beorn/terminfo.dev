/**
 * @failure modes.alt-scroll-1007 calls a program that sends the same arrow keys whether mode 1007 is on or off
 *   Supported (Kitty and WezTerm do), or reads an alternate screen that is not on as a working mode (#44175 6).
 * @level l1
 * @consumer input.alt-scroll-1007 probe arm, as the collector stores its row
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { altScroll1007 } from "./input.ts"
import { ALL_PROBES } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import { ADAPTER_SOURCE_AUDITS } from "./helpers.ts"
import type { CaptureRequest, HeadlessRuntimeIdentity, TermProbeSource } from "./types.ts"

function wheelResult(bytes: (string | null)[], switches = true, identity?: HeadlessRuntimeIdentity) {
  const base = inertLibProbeSource()
  const cells = [" ", " "]
  let screen = 0
  const result = ALL_PROBES.find((row) => row.id === "modes.alt-scroll-1007")!.lib!({
    ...base,
    backendName: identity?.engineVersion === "0.3.3" ? "libvterm" : identity ? "xterm" : "wezterm",
    runtimeIdentity: identity,
    capabilities: { ...base.capabilities, extensions: new Set(["mouse-encoding"]) },
    feed: (text) => {
      if (switches && text.includes("\x1b[?1049h")) screen = 1
      if (text.includes("\x1b[?1049l")) screen = 0
      const marker = /\x1b\[H([MA])/.exec(text)?.[1]
      if (marker) cells[screen] = marker
    },
    getCell: () => ({ ...base.getCell(0, 0), char: cells[screen]! }),
    encodeMouse: (event) => {
      expect(event).toEqual({ x: 4, y: 2, button: "wheelUp", action: "press" })
      const next = bytes.shift()
      return next ? new TextEncoder().encode(next) : null
    },
  })
  expect(screen).toBe(0)
  if (result.observation?.outcome === "supported" || result.observation?.outcome === "unsupported") {
    expect(result.assertions?.[0]?.action).toBe("alt-scroll-1007:4")
  }
  return result
}
function libraryWheel(...args: Parameters<typeof wheelResult>) {
  const result = wheelResult(...args)
  return result.observation?.outcome ?? result.tests?.[0]?.status
}
test("headless xterm leaves wheel fallback to the app only with a proven wheel, alternate screen and reviewed reader", () => {
  const identity: HeadlessRuntimeIdentity = {
    kind: "js",
    runtimeFormat: "js",
    engineVersion: "6.0.0",
    resolvedPath: "xterm-headless.js",
    adapterVersion: "0.15.1",
    termlessRevision: "a".repeat(40),
    integrity: {
      kind: "registry",
      lockIntegrity: "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==",
    },
    adapterSources: Object.entries(ADAPTER_SOURCE_AUDITS.xtermjsR0151).map(([path, blobOid]) => ({ path, blobOid })),
  }
  const quiet = () => ["\x1b[<64;5;3M", null, null, null]
  expect(libraryWheel(quiet(), true, identity)).toBe("untestable")
  expect(libraryWheel(quiet(), false, identity)).not.toBe("untestable")
  expect(libraryWheel(quiet(), true, { ...identity, adapterSources: [] })).not.toBe("untestable")
})
test("libvterm ships without its alternate screen, so the wheel test has no setup", () => {
  const result = wheelResult(["\x1b[<64;5;3M", null, null, null], false, {
    kind: "js",
    runtimeFormat: "wasm",
    engineVersion: "0.3.3",
    adapterVersion: "0.15.5",
    termlessRevision: "a".repeat(40),
    resolvedPath: "libvterm.js",
    loadedBinary: { path: "libvterm.wasm", sha256: "0".repeat(64) },
    integrity: { kind: "registry", lockIntegrity: "fixture" },
    adapterSources: Object.entries(ADAPTER_SOURCE_AUDITS.libvtermR1).map(([path, blobOid]) => ({ path, blobOid })),
  })
  expect(result.tests?.[0]).toMatchObject({
    status: "untestable",
    reason: expect.stringMatching(/^Untestable \(no setup\): libvterm ships with its alternate screen off/),
  })
})

test("a library must accept the wheel and switch screens before its arrow bytes count", () => {
  const control = "\x1b[<64;5;3M"
  const up = "\x1b[A".repeat(3)
  expect(libraryWheel([control, null, up, null])).toBe("supported")
  expect(libraryWheel([control, up, up, up])).toBe("unsupported")
  expect(libraryWheel([null, up, up, up])).toBeUndefined()
  expect(libraryWheel([control, up, up, up], false)).toBeUndefined()
  expect(libraryWheel([control, null, null, null])).toBeUndefined()
  expect(libraryWheel([control, null, up, up])).toBeUndefined()
})

test("Piece 121 4a: DECRPM mode 1007 Ps 0 grades Unsupported, Ps 1/2 with agreeing getMode grades Supported, and 1 or 2 alone never becomes Supported", () => {
  const probe = ALL_PROBES.find((row) => row.id === "modes.alt-scroll-1007")!.lib!
  const runDecrpm = (
    backendName: string,
    replies: [string, string],
    getModePair: [boolean | null, boolean | null],
  ) => {
    const base = inertLibProbeSource()
    const queue = [...replies]
    let afterSet = false
    return probe({
      ...base,
      backendName,
      capabilities: { ...base.capabilities, extensions: new Set(["mouse-encoding"]) },
      feed: (text) => {
        if (text.includes("\x1b[?1007h")) afterSet = true
        if (text.includes("\x1b[?1007l")) afterSet = false
      },
      feedCapture: (text) => (text.includes("\x1b[?1007$p") ? (queue.shift() ?? "") : ""),
      getMode: (mode) => (mode === "altScroll" ? (afterSet ? getModePair[0] : getModePair[1]) : null),
      encodeMouse: () => null,
    })
  }
  for (const backend of ["xterm", "kitty"]) {
    const zero = runDecrpm(backend, ["\x1b[?1007;0$y", "\x1b[?1007;0$y"], [null, null])
    expect(zero.observation?.outcome).toBe("unsupported")
    expect(zero.observation?.assertionType).toBe("query_reply")
  }
  const oneTwo = runDecrpm("ghostty-native", ["\x1b[?1007;1$y", "\x1b[?1007;2$y"], [true, false])
  expect(oneTwo.observation?.outcome).toBe("supported")
  expect(oneTwo.observation?.assertionType).toBe("query_reply")

  // An answer of 1 or 2 alone (or 1/2 without agreeing getMode) must never become Supported.
  expect(runDecrpm("test", ["\x1b[?1007;1$y", "\x1b[?1007;1$y"], [true, false]).observation?.outcome).not.toBe(
    "supported",
  )
  expect(runDecrpm("test", ["\x1b[?1007;1$y", ""], [true, false]).observation?.outcome).not.toBe("supported")
  expect(runDecrpm("test", ["\x1b[?1007;2$y", "\x1b[?1007;2$y"], [false, false]).observation?.outcome).toBe(
    "unsupported",
  )
  expect(runDecrpm("test", ["\x1b[?1007;2$y", ""], [null, null]).observation?.outcome).toBe("unsupported")
  expect(runDecrpm("test", ["\x1b[?1007;1$y", "\x1b[?1007;2$y"], [null, null]).observation?.outcome).not.toBe(
    "supported",
  )
})
const report = (button: number, at = "40;12") => `\x1b[<${button};${at}M`

/**
 * Replies arm by arm, in the probe's own order: the wheel with mouse modes, then 1007 off, on and off again. The last
 * one repeats: a quiet terminal stays quiet when the probe turns the wheel further.
 */
function terminal(replies: string[], options: { mode?: string; mux?: true } = {}) {
  const writes: string[] = []
  const notches: number[] = []
  let arm = 0
  return {
    writes,
    notches,
    source: {
      write: (bytes: string) => writes.push(bytes),
      input: { injectClick: async () => notches.push(notches.pop()! + 1), injectKey: async () => {} },
      readInput: async (pattern: RegExp, _: number, act: () => Promise<void>) => {
        notches.push(0)
        await act()
        const reply = replies[Math.min(arm++, replies.length - 1)]!
        return pattern.test(reply) ? [reply] : null
      },
      queryMode: async () => options.mode ?? "set",
      ...(options.mux ? { insideMultiplexer: true as const } : {}),
    } as unknown as TermProbeSource,
  }
}

const ARROWS = "\x1b[A".repeat(3) + "a"

test.each([
  ["one report", [report(64) + "a", "a", ARROWS, "a"]],
  ["Ghostty's three reports", [report(64, "31;11").repeat(3) + "a", "a", ARROWS, "a"]],
  ["Alacritty's two reports", [report(64, "45;15").repeat(2) + "a", "a", "\x1bOA".repeat(6) + "a", "a"]],
])("a wheel turn answered with %s is a supported row", async (_, replies) => {
  const { source } = terminal(replies as [string, string, string, string])
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("supported")
  expect(result.assertions![0]!.action).toBe("alt-scroll-1007:4")
})

test("arrows that stay on after the mode is reset decide nothing, because the mode is not what makes them", async () => {
  const { source } = terminal([report(64) + "a", "a", ARROWS, ARROWS])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
})

// #44175 row 6: the same arrows with the mode off, on and off again mean 1007 changes nothing.
test("the same arrows with the mode off, on and off again is Unsupported, as Kitty and WezTerm send them", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, ARROWS, ARROWS], { mode: "reset" })
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.assertions![0]!.action).toBe("alt-scroll-1007:4")
})

test("the same arrows inside a multiplexer decide nothing, because an outer program may make them", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, ARROWS, ARROWS], { mode: "reset", mux: true })
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("form this test does not decide")
})

test("arrows with the mode on and a different count with it off decide nothing", async () => {
  const { source } = terminal([report(64) + "a", ARROWS, "\x1bOA".repeat(6) + "a", ARROWS])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
})

test("a quiet wheel three times with mode 1049 set is Unsupported, as tmux's own rule has it today", async () => {
  const { source } = terminal([report(64) + "a", "a", "a", "a"], { mode: "set" })
  const result = await altScroll1007(source)
  expect(result.observation?.outcome).toBe("unsupported")
})

/** Terminal.app answers no mode question (Mac run 52835958183), so pictures show whether the second screen came. */
test.each([
  ["comes and goes", "works", "unsupported"],
  ["never comes", "ignored", undefined],
  ["comes and leaves its text behind", "loses the main screen", undefined],
] as const)("a quiet wheel with no mode 1049 answer, and a second screen that %s", async (_, screen, outcome) => {
  const { source, writes } = terminal([report(64) + "a", "a", "a", "a"], { mode: "unknown" })
  const pictures: string[] = []
  const shown = () => {
    const text = writes.join("")
    const switched = text.lastIndexOf("\x1b[?1049h") > text.lastIndexOf("\x1b[?1049l")
    const came = text.lastIndexOf("\x1b[?1049h") > text.lastIndexOf("MAIN SCREEN")
    if (screen === "ignored") return "MAIN SCREEN"
    if (switched) return "empty"
    return screen === "loses the main screen" && came ? "empty" : "MAIN SCREEN"
  }
  Object.assign(source, {
    rows: 30,
    cols: 120,
    captureGeometry: {
      geometry: { cellWidth: 7, cellHeight: 15, textWidth: 840, textHeight: 450, originX: 0, originY: 0 },
    },
    capture: async (request: CaptureRequest) => {
      const text = shown()
      pictures.push(text)
      const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`
      return {
        ref: `artifact:${pictures.length}`,
        role: request.role,
        label: request.label,
        capturedAt: "2026-12-30T21:00:00.000Z",
        regionDigest: digest,
        pixelsDigest: digest,
      }
    },
  })
  const result = await altScroll1007(source)
  expect(pictures).toHaveLength(3)
  expect(result.observation?.outcome).toBe(outcome)
  if (!outcome) expect(result.notTested?.noObservable).toContain("alternate screen")
  expect(writes.at(-1)).toContain("\x1b[?1049l")
})

test("a quiet wheel three times with no mode 1049 answer decides nothing", async () => {
  const { source } = terminal([report(64) + "a", "a", "a", "a"], { mode: "unknown" })
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("alternate screen")
})

const up = (count: number) => "\x1b[A".repeat(count) + "a"

test.each([
  ["arrows whatever the mode says, not always the same number, is Unsupported", [up(3), up(4), up(3)], "unsupported"],
  ["arrows with the mode on only is Supported", ["a", up(4), "a"], "supported"],
  ["another key with the mode on decides nothing", [up(3), "\x1bOA\x1bOAa", up(3)], undefined],
])("VS Code's first notch is less than a line: %s", async (_, arms, outcome) => {
  const { source, notches } = terminal(["a", report(64).repeat(3) + "a", ...arms])
  expect((await altScroll1007(source)).observation?.outcome).toBe(outcome)
  expect(notches).toEqual([1, 5, 5, 5, 5])
})

test("a wheel that never reaches the app decides nothing, however quiet the modes are", async () => {
  const result = await altScroll1007(terminal(["a"]).source)
  expect(result.notTested?.noObservable).toContain("did not reach the pane")
})

test("an arm that misses its ending plain a decides nothing", async () => {
  const { source } = terminal([report(64) + "a", "a", ARROWS, "\x1b[A"])
  const result = await altScroll1007(source)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("ending plain-a control")
})

test.each([
  ["a click among the reports", report(64) + report(0) + "a"],
  ["a 65 report", report(65) + "a"],
  ["a 64 report after plain a", "a" + report(64) + "a"],
])("a control with %s still decides nothing", async (_, control) => {
  const { source } = terminal([control, "a", ARROWS, "a"])
  const result = await altScroll1007(source)
  expect(result.notTested?.noObservable).toContain("did not reach the pane")
})
