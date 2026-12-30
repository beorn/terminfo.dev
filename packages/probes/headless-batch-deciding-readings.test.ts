/**
 * @failure A test names no deciding reading, a control instead of the reading its verdict compared, or the wrong
 *   command: a result card then marks no step or the wrong one.
 * @level l1
 * @consumer The deciding calls of app and library tests, found in the replay of their own log (#48558).
 * @testonly none
 */
import type { TerminalBackend } from "@termless/core"
import { resolve as resolveGhostty } from "@termless/ghostty"
import { resolve as resolveLibvterm } from "@termless/libvterm"
import { createVt100Backend } from "@termless/vt100"
import { createVtermBackend } from "@termless/vterm"
import { createXtermBackend } from "@termless/xtermjs"
import {
  ALL_PROBES,
  withDecidingCalls,
  type ObservationFrame,
  type ProbeCallbackResult,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { createCallLog, readCallLog, withCallLog } from "viprobe"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { hearing, libraryAsApp } from "./fixtures/library-as-app.fixture.ts"
import { createLibProbeSource } from "./headless-batch.ts"

const LIBRARIES = {
  xtermjs: createXtermBackend,
  vterm: createVtermBackend,
  vt100: createVt100Backend,
  ghostty: resolveGhostty,
  libvterm: resolveLibvterm,
}
type Library = keyof typeof LIBRARIES

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

type Call = { id: number; path: string; args: unknown[] }

/** What a call read: a picture by its label, anything else by the name of the call. */
function reading({ path, args }: Call): string {
  const request = args[0] as { entries?: [string, unknown][] } | undefined
  const label = request?.entries?.find(([key]) => key === "label")?.[1]
  return path === "context.capture" ? `picture: ${String(label)}` : path.replace("context.", "")
}

/** The command, the reading and how many calls lie between them, for the one check of a test that names its calls. */
async function named<Context extends object>(
  context: Context,
  measure: (context: Context) => ProbeCallbackResult | Promise<ProbeCallbackResult>,
): Promise<{ answer: string | undefined; calls: Calls }> {
  const run = async (subject: Context) => (await Promise.all([measure(subject), vi.runAllTimersAsync()]))[0]
  const log = createCallLog()
  const live = withCallLog(context, { mode: "record", log })
  await run(live.context)
  live.finish()
  const stored = JSON.parse(JSON.stringify(log)) as { calls: Call[] }
  const replay = withCallLog<Context>(null, { mode: "replay", log: readCallLog(stored) })
  const result = await run(replay.context)
  replay.finish()
  const pairs = (withDecidingCalls(result, replay.locate).assertions ?? []).flatMap(
    (check) => check.decidingCalls ?? [],
  )
  expect(pairs, `checks of a result that reads ${result.note ?? "no note"}`).toHaveLength(1)
  const { sent, read } = pairs[0]!
  const call = (id: number) => stored.calls.find((one) => one.id === id)!
  return {
    answer: result.observation?.outcome,
    calls: [call(sent).args[0], reading(call(read)), read - sent],
  }
}

function feature(id: string) {
  const found = ALL_PROBES.find((one) => one.id === id)
  if (!found) throw new Error(`missing feature ${id}`)
  return found
}

const asApp = (id: string, backend: TerminalBackend) => named(libraryAsApp(backend), feature(id).term!)

function asLibrary(id: string, backend: TerminalBackend) {
  backend.init({ cols: 80, rows: 24 })
  return named(createLibProbeSource(backend, undefined, undefined, undefined), feature(id).lib!)
}

const text = (part: string) => expect.stringContaining(part) as unknown
const ASKED = "queryWithSentinelOutcome"
const AT = "queryCursorPosition"
const WIDTH = "measureRenderedWidth"
const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"

type Calls = [command: unknown, reading: string, later: number]
type Row = readonly [Library, id: string, ...Calls]

test.each<Row>([
  // A question is its own answer.
  ["xtermjs", "device.primary-da", "\x1b[c", "queryOutcome", 0],
  ["xtermjs", "extensions.sixel-da1", "\x1b[c", "queryOutcome", 0],
  ["xtermjs", "extensions.osc10-fg-color", "\x1b]10;?\x07", ASKED, 0],
  ["xtermjs", "extensions.osc5522-clipboard", "\x1b[?5522$p", ASKED, 0],
  ["xtermjs", "extensions.kitty-keyboard", "\x1b[?u", ASKED, 0],
  // What the terminal's own program sees in its environment.
  ["xtermjs", "device.term-features", undefined, "readTermFeatures", 0],
  ["xtermjs", "extensions.osc7577-token", undefined, "readProgramResumeToken", 0],
  // The answer after a reset, not the one before it.
  ["xtermjs", "extensions.osc104-reset-palette", "\x1b]104;0\x07", ASKED, 1],
  ["vterm", "extensions.osc117-reset-highlight-bg", "\x1b]117\x07", ASKED, 1],
  ["xtermjs", "reset.soft", "\x1b[!p", "queryWithSentinel", 1],
  // Saving and restoring run together; each feature names its own half.
  ["xtermjs", "extensions.osc30001-color-stack-push", "\x1b]30001\x1b\\", ASKED, 4],
  ["xtermjs", "extensions.osc30101-color-stack-pop", "\x1b]30101\x1b\\", ASKED, 1],
  ["xtermjs", "cursor.ansi-save", "\x1b[s", AT, 4],
  ["xtermjs", "cursor.ansi-restore", "\x1b[u", AT, 1],
  ["xtermjs", "modes.altscreen-1048", "\x1b[?1048l", AT, 1],
  [
    "xtermjs",
    "modes.xtpushsgr",
    "\x1b[#{",
    "picture: modes.xtpushsgr PUSH fixture (persisted contrast): post-sequence target",
    16,
  ],
  ["xtermjs", "modes.xtpopsgr", "\x1b[#}", "picture: modes.xtpopsgr POP fixture: post-sequence target", 14],
  [
    "xtermjs",
    "modes.xtpushcolors",
    "\x1b[#P",
    "picture: modes.xtpushcolors PUSH fixture (persisted contrast): post-sequence target",
    16,
  ],
  ["xtermjs", "modes.xtpopcolors", "\x1b[#Q", "picture: modes.xtpopcolors POP fixture: post-sequence target", 14],
  [
    "xtermjs",
    "modes.xtsave",
    text("\x1b[?7h\x1b[?7s\x1b[?7l\x1b[?7s\x1b[?7h\x1b[?7r"),
    "picture: modes.xtsave overwrite test: post-sequence target",
    13,
  ],
  [
    "xtermjs",
    "modes.xtrestore",
    text("\x1b[?7l\x1b[?7s\x1b[?7h\x1b[?7r"),
    "picture: modes.xtrestore restore control: post-sequence target",
    13,
  ],
  [
    "vterm",
    "modes.xtrestore",
    text("\x1b[?7h\x1b[?7s\x1b[?7l\x1b[?7r"),
    "picture: modes.xtrestore on-control: post-sequence target",
    13,
  ],
  [
    "xtermjs",
    "extensions.osc5-special-color",
    text("\x1b]5;0;rgb:12/34/56\x07\x1b[1mX"),
    "picture: extensions.osc5-special-color: target",
    11,
  ],
  // The first of two sizes that didn't work, or the last one asked.
  ["xtermjs", "extensions.osc66-text-sizing", "\x1b]66;w=2; \x07", AT, 1],
  ["xtermjs", "text.tab", "\t", AT, 1],
  ["xtermjs", "text.hts", "\x1b[1;6H\x1bH\x1b[1;1H", AT, 2],
  ["xtermjs", "text.cht", "\x1b[2I", AT, 1],
  ["xtermjs", "text.cbt", "\x1b[Z", AT, 1],
  // A key or a click, after the setting it was pressed under.
  ["ghostty", "extensions.kitty-keyboard", "\x1b[>1u", "readInput", 1],
  ["ghostty", "extensions.kitty-keyboard.report-alternate", "\x1b[>5u", "readInput", 1],
  // Ghostty sends this form without any command, so none is named: the read stands alone.
  ["ghostty", "input.csi-u", expect.objectContaining({ kind: "regexp" }), "readInput", 0],
  ["ghostty", "input.modify-other-keys", "\x1b[>4;2m", "readInput", 3],
  ["xtermjs", "input.modify-other-keys", "\x1b[>4;2m", "readInput", 3],
  ["xtermjs", "input.modify-other-keys-3", "\x1b[>4;3m", "readInput", 1],
  ["xtermjs", "modes.application-keypad", "\x1b=", "readInput", 1],
  ["xtermjs", "input.x10-mouse", "\x1b[?9h", "readInput", 1],
  ["xtermjs", "input.urxvt-mouse", "\x1b[?1006l\x1b[?1015h", "readInput", 1],
  ["ghostty", "input.urxvt-mouse", "\x1b[?1006l\x1b[?1015h", "readInput", 1],
  ["xtermjs", "input.pixel-mouse", "\x1b[?1016h", "readInput", 1],
  ["xtermjs", "input.kitty-click-events", text("\x1b]133;A;click_events=1"), "readInput", 1],
  ["xtermjs", "extensions.osc720-scroll-up", "\x1b]720;3\x07", "picture: After OSC 720", 2],
  // The sample's own width, not the one of the two letters measured before it.
  ["xtermjs", "text.wide.emoji", "\u{1f389}", WIDTH, 0],
  ["xtermjs", "text.wide.cjk", "\u4e2d", WIDTH, 0],
  ["xtermjs", "text.combining", "e\u0301", WIDTH, 0],
  ["xtermjs", "text.wide.emoji-vs16", "\u263A\uFE0F", WIDTH, 0],
  ["xtermjs", "text.wide.emoji-zwj", FAMILY, WIDTH, 0],
  ["xtermjs", "unicode.grapheme-cursor", FAMILY, WIDTH, 0],
  ["xtermjs", "unicode.east-asian-ambiguous", "●", WIDTH, 0],
])("%s as an app, %s: the command and the reading that decided it", async (library, id, ...calls) => {
  expect(await asApp(id, await LIBRARIES[library]())).toMatchObject({ calls })
})

test.each<Row>([
  ["xtermjs", "device.primary-da", "\x1b[c", "feedCapture", 0],
  ["xtermjs", "extensions.sixel-da1", "\x1b[c", "feedCapture", 0],
  ["xtermjs", "extensions.osc10-fg-color", "\x1b]10;?\x07", "feedCapture", 0],
  ["xtermjs", "extensions.osc5522-clipboard", "\x1b[?5522$p", "feedCapture", 0],
  ["vterm", "extensions.osc5-special-color", "\x1b]5;0;?\x07", "feedCapture", 0],
  ["xtermjs", "extensions.osc104-reset-palette", "\x1b]104;0\x07", "feedCapture", 1],
  ["xtermjs", "extensions.osc720-scroll-up", "\x1b]720;3\x07", "getScrollback", 1],
  ["xtermjs", "cursor.ansi-save", "\x1b[s", "getCursor", 4],
  ["xtermjs", "cursor.ansi-restore", "\x1b[u", "getCursor", 1],
  ["xtermjs", "modes.altscreen-1048", "\x1b[?1048l", "getCursor", 1],
  ["libvterm", "modes.altscreen-47", "\x1b[?47h", "getCell", 14],
  ["xtermjs", "modes.xtpushsgr", "\x1b[#{", "getCell", 7],
  ["xtermjs", "modes.xtpopsgr", "\x1b[#}", "getCell", 5],
  // This one can't show italic, so both halves are decided at once: neither came back bold.
  ["vt100", "modes.xtpushsgr", "\x1b[#{", "getCell", 7],
  ["xtermjs", "modes.xtpushcolors", "\x1b[#P", "getCell", 7],
  ["xtermjs", "modes.xtpopcolors", "\x1b[#Q", "getCell", 5],
  ["xtermjs", "modes.xtsave", "\x1b[?7s", "getCell", 7],
  ["xtermjs", "modes.xtrestore", "\x1b[?7r", "getCell", 5],
  // The last letter of one paint: what the second colour or the reset did.
  ["xtermjs", "sgr.fg.standard", "C\x1b[31mX\x1b[34mY", "getCell", 3],
  ["xtermjs", "sgr.fg.default", "C\x1b[31mX\x1b[39mR", "getCell", 3],
  ["xtermjs", "sgr.selective-reset.bold", "C\x1b[1;2;3;4mX\x1b[22mY", "getCell", 3],
  ["xtermjs", "text.cht", "\x1b[2I", "getCursor", 1],
  ["xtermjs", "text.cbt", "\x1b[Z", "getCursor", 1],
  // Both answers: vterm keeps the margins, xterm.js doesn't know them.
  ["vterm", "modes.left-right-margin", text("\x1b[?69h\x1b[3;6s\x1b[1;3HABCDE"), "getCell", 3],
  ["xtermjs", "modes.left-right-margin", text("\x1b[?69h\x1b[3;6s\x1b[1;3HABCDE"), "getCell", 3],
  // A width that stays 80 decides, before any of the other sweeps.
  ["xtermjs", "modes.deccolm", "\x1b[?3l\x1b[?40h\x1b[?3h", "getCursor", 3],
  ["vt100", "modes.deccolm", "\x1b[?3l\x1b[?40h\x1b[?3h", "getCursor", 3],
  ["xtermjs", "text.wide.emoji-flags", "\u{1F1FA}\u{1F1F8}X", "getCell", 83],
  // Of several steps, the one marked as tested: not the cursor move before it, nor the scroll that shows its effect.
  ["vt100", "charsets.dec-special", "\x1b(0q\x1b(B", "getCell", 4],
  ["xtermjs", "scrollback.decstbm-reset", "\x1b[r", "getCell", 8],
  // It drops the emoji whole, which its control shows before the sample is drawn.
  ["vt100", "text.wide.emoji-flags", "\u{1F30D}X", "getCursor", 5],
  ["xtermjs", "input.pixel-mouse", "\x1b[?1000h\x1b[?1016h", "encodeMouse", 2],
  ["xtermjs", "input.urxvt-mouse", "\x1b[?1000h\x1b[?1015h", "encodeMouse", 2],
])("%s as a library, %s: the command and the reading that decided it", async (library, id, ...calls) => {
  expect(await asLibrary(id, await LIBRARIES[library]())).toMatchObject({ calls })
})

// Ghostty's library ships mode 2027 off: every first width misses, so only the try with the mode on can say Yes.
test("an app that joins an emoji once mode 2027 is on: the second width decides", async () => {
  const run = async (id: string) => await asApp(id, await resolveGhostty())
  expect(await run("unicode.grapheme-cursor")).toEqual({ answer: "supported", calls: [FAMILY, WIDTH, 0] })
  for (const id of ["text.wide.emoji-zwj", "text.wide.emoji-vs16"]) {
    const [result] = await Promise.all([
      feature(id).term!(libraryAsApp(await resolveGhostty())),
      vi.runAllTimersAsync(),
    ])
    expect(result.observation, id).toMatchObject({ outcome: "supported", note: "off by default (CSI ? 2027 h)" })
  }
})

// The other answer of a feature above names the same calls. Each terminal here is xterm.js with one command changed.
const xterm = (...change: [from: string | RegExp, to?: string | ((library: TerminalBackend) => void)]) =>
  hearing(createXtermBackend(), ...change)
const says = (answer: string) => (library: TerminalBackend) => library.onResponse?.(new TextEncoder().encode(answer))
const OSC720 = "\x1b]720;3\x07"
const scrollsUp = (library: TerminalBackend) => library.scrollViewport(-3)
const OSC21 = "\x1b]21;foreground=?\x1b\\"

test.each<readonly [id: string, "supported" | "unsupported", () => TerminalBackend, ...Calls]>([
  // The stop at column 9 still works; only the feature's own one is ignored.
  ["text.hts", "unsupported", () => xterm("\x1b[1;6H\x1bH", "\x1b[1;6H"), "\x1b[1;6H\x1bH\x1b[1;1H", AT, 2],
  // The stops are looked at again after these two, but the command's own reading decides.
  ["text.cht", "unsupported", () => xterm("\x1b[2I"), "\x1b[2I", AT, 1],
  ["text.cbt", "unsupported", () => xterm("\x1b[Z"), "\x1b[Z", AT, 1],
  // With the mode on the cursor has to go back, with it off it has to stay. Each of the two can say No alone.
  ["cursor.reverse-wrap", "unsupported", () => xterm("\x1b[?45h"), "\x1b[?45h", AT, 7],
  ["cursor.reverse-wrap", "unsupported", () => xterm("\x1b[?45l"), "\x1b[?45l", AT, 5],
  ["input.x10-mouse", "unsupported", () => xterm("\x1b[?9h"), "\x1b[?9h", "readInput", 1],
  ["input.pixel-mouse", "unsupported", () => xterm("\x1b[?1016h"), "\x1b[?1016h", "readInput", 1],
  ["modes.application-keypad", "unsupported", () => xterm("\x1b="), "\x1b=", "readInput", 1],
  // Its Num Lock rule (mode 1035) keeps the keypad numeric until a program switches the rule off.
  [
    "modes.application-keypad",
    "supported",
    () => hearing(xterm(/(?<!\x1b\[\?1035l)\x1b=/g), "\x1b[?1035$p", says("\x1b[?1035;1$y")),
    "\x1b[?1035l\x1b=",
    "readInput",
    1,
  ],
  // It reports no click at all under this mode; the key pressed behind the second click shows that.
  [
    "input.urxvt-mouse",
    "unsupported",
    () => xterm("\x1b[?1015h", "\x1b[?1000l"),
    "\x1b[?1006l\x1b[?1015h",
    "readInput",
    3,
  ],
  ["text.wide.emoji", "unsupported", () => xterm("\u{1f389}", "x"), "\u{1f389}", WIDTH, 0],
  ["text.wide.emoji-zwj", "supported", () => xterm(FAMILY, "\u4e2d"), FAMILY, WIDTH, 0],
  // A selector on its own takes no cell here, so the emoji's width settles it alone.
  [
    "text.wide.emoji-vs16",
    "supported",
    () => hearing(xterm("\uFE0F"), "\u263A\uFE0F", "\u4e2d"),
    "\u263A\uFE0F",
    WIDTH,
    0,
  ],
  // The selector takes a cell of its own, which shows behind a character that is already wide.
  ["text.wide.emoji-vs16", "unsupported", () => xterm(/\uFE0F/g, "x"), "\u4E16\uFE0F", WIDTH, 0],
  // Without a mode report, a key decides the soft reset.
  ["reset.soft", "supported", () => xterm("\x1b[?1$p"), "\x1b[!p", "readInput", 1],
  ["extensions.osc720-scroll-up", "supported", () => xterm(OSC720, scrollsUp), OSC720, "picture: After OSC 720", 2],
  [
    "extensions.osc21-kitty-color",
    "supported",
    () => xterm(OSC21, says("\x1b]21;foreground=rgb:00/00/ff\x1b\\")),
    OSC21,
    ASKED,
    0,
  ],
])("an app whose %s is %s", async (id, answer, terminal, ...calls) => {
  expect(await asApp(id, terminal())).toEqual({ answer, calls })
})

test.each<readonly [id: string, () => TerminalBackend, ...Calls]>([
  ["modes.xtrestore", () => xterm("\x1b[?7r", "\x1b[?7l"), "\x1b[?7r", "getCell", 5],
  ["text.cht", () => xterm("\x1b[2I"), "\x1b[2I", "getCursor", 1],
  ["text.cbt", () => xterm("\x1b[Z"), "\x1b[Z", "getCursor", 1],
  ["cursor.reverse-wrap", () => xterm("\x1b[?45h"), "\x1b[?45h", "getCursor", 6],
  ["cursor.reverse-wrap", () => xterm("\x1b[?45l"), "\x1b[?45l", "getCursor", 5],
  ["sgr.fg.standard", () => withDefaultColor(xterm(/\x1b\[3\dm/g)), "C\x1b[31mX\x1b[34mY", "getCell", 3],
])("a library without %s", async (id, terminal, ...calls) => {
  expect(await asLibrary(id, terminal())).toEqual({ answer: "unsupported", calls })
})

/** A library that reports the color of plain text, as none of the real ones here does. */
function withDefaultColor(library: TerminalBackend): TerminalBackend {
  const getCell = library.getCell.bind(library)
  library.getCell = (row, col) => {
    const cell = getCell(row, col)
    return { ...cell, fg: cell.fg ?? { r: 255, g: 255, b: 255 } }
  }
  return library
}

test.each<readonly [id: string, ...Calls]>([
  ["input.csi-u", "\x1b[>4;2m", "readInput", 1],
  ["input.modify-other-keys-3", "\x1b[>4;3m", "readInput", 1],
])("an app with xterm's own key commands, %s", async (id, ...calls) => {
  let level = 0
  const library = hearing(
    xterm("\x1b[>4;2m", () => void (level = 2)),
    "\x1b[>4;3m",
    () => void (level = 3),
  )
  const app = libraryAsApp(library, (key) =>
    level === 2 && key === "ctrl+i" ? "\x1b[105;5u" : level === 3 && key === "i" ? "\x1b[27;1;105~" : undefined,
  )
  expect(await named(app, feature(id).term!)).toEqual({ answer: "supported", calls })
})

test.each(["supported", "unsupported"] as const)("OSC 720 inside tmux, %s", async (answer) => {
  const library = answer === "supported" ? xterm(OSC720, scrollsUp) : createXtermBackend()
  const app = libraryAsApp(library)
  const copyMode: Record<string, number> = { Prior: -10, q: 100 }
  const tmux: TermProbeSource = {
    ...app,
    mux: "tmux",
    getScrollback: async () => library.getScrollback(),
    input: { ...app.input!, injectKey: async (key) => library.scrollViewport(copyMode[key] ?? 0) },
  }
  const calls = [OSC720, "getScrollback", 2]
  expect(await named(tmux, feature("extensions.osc720-scroll-up").term!)).toEqual({ answer, calls })
})

test("a session token inside tmux", async () => {
  const readProgramResumeToken = async () =>
    ({ status: "measured", mux: "tmux", present: true, length: 32, sentinel: "different" }) as const
  const app = {
    ...libraryAsApp(createXtermBackend()),
    mux: "tmux",
    readProgramResumeToken,
  } as unknown as TermProbeSource
  expect(await named(app, feature("extensions.osc7577-token").term!)).toEqual({
    answer: "supported",
    calls: [undefined, "readProgramResumeToken", 0],
  })
})

test.each(["supported", "unsupported"] as const)(
  "the slow scroll speed, %s, by the first picture of the last line",
  async (answer) => {
    const app = libraryAsApp(createXtermBackend())
    const slow: TermProbeSource = {
      ...app,
      capture: async (request) => {
        const frame = await app.capture!(request)
        const stillOnItsWay = answer === "supported" && request.label.includes("9 lines per second t0")
        return stillOnItsWay ? ({ ...frame, regionDigest: "still on its way" } as ObservationFrame) : frame
      },
    }
    expect(await named(slow, feature("modes.decsscls").term!)).toEqual({
      answer,
      calls: [text("\x1b[0 p"), "picture: DECSSCLS 9 lines per second t0 band", 3],
    })
  },
)

test("a notification, by what the desktop received after the command", async () => {
  let body = ""
  const notifying: TermProbeSource = {
    ...libraryAsApp(createXtermBackend()),
    write: (sequence) => void (body = sequence),
    withNotificationObserver: (work) =>
      work({
        control: { nonce: "control", id: 1 },
        recordPath: "",
        deadlineMs: 50,
        terminalBus: { state: "same", reason: "" },
        profile: { state: "default", reason: "" },
        cursor: () => 1,
        readSince: () => ({ entries: [{ id: 2, appName: "", summary: "", body }], problems: [] }),
        closingControl: async () => ({ nonce: "closing", id: 3, latencyMs: 1 }),
      }),
  }
  expect(await named(notifying, feature("extensions.notifications").term!)).toMatchObject({
    answer: "supported",
    calls: [text("\x1b]9;"), expect.stringContaining("readSince"), expect.any(Number)],
  })
})

test("a clipboard question, although the clipboard is held in a call of its own", async () => {
  let held = "kept"
  const withClipboardFixture = (work: (fixture: never) => Promise<ProbeCallbackResult>) =>
    work({
      baseline: held,
      writeDeadlineMs: 60,
      readText: async () => held,
      writeText: async (next: string) => void (held = next),
      readDefault: { posture: "deny", source: "made up" },
    } as never)
  const app = { ...libraryAsApp(createXtermBackend()), withClipboardFixture } as unknown as TermProbeSource
  expect(await named(app, feature("extensions.osc52-read").term!)).toEqual({
    answer: "unsupported",
    calls: ["\x1b]52;c;?\x07", ASKED, 0],
  })
})
