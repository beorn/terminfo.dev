/**
 * @failure GNU Screen keeps focus reports, the color stack and a checksum request to itself, and hands the question for
 *   the background color to the terminal around it. Without that terminal's log the rows stayed open for good, because
 *   silence inside a multiplexer can come from either program (#34529, @cpo/term f649c457).
 * @level l1
 * @consumer modes.focus-tracking, modes.xtpushcolors, modes.xtpopcolors, editing.decrqcra, extensions.osc11-bg-color
 * @testonly none
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => vi.unstubAllEnvs())
const RUN = "e".repeat(32)
const VERSIONS = { screen: "5.0.3", tmux: "3.8a" } as const
const MARKER = "\x1b[?1;2c"

type Pane = {
  mux?: keyof typeof VERSIONS
  /** What Kitty logs for this row, before the printed text. */
  log?: string[]
  /** Extra raw bytes written into Kitty's `--dump-bytes` file (for editing.decrqcra). */
  rawBytes?: string
  /** Whether the cursor-position question (CSI 6 n) behind DECRQCRA is answered (default true). */
  cursorAnswered?: boolean
  /** The pane's own answer to a question, after its end marker; undefined is silence. */
  answer?: (question: string, writes: string) => string | undefined
  /** The picture of the pane, by everything written so far. */
  picture?: (writes: string) => string
  /** What the program reads while the window loses and regains the focus. */
  reports?: string
  startedWith?: string
}

async function measure(featureId: string, { mux = "screen", log: lines = [], rawBytes = "", cursorAnswered = true, ...pane }: Pane) {
  const definition = ALL_PROBES.find((probe) => probe.id === featureId)!
  const writes: string[] = []
  let arrived = ""
  let clock = 0
  const focus = { focusedWindowIds: ["1", "2", "1"], helperWindowId: "2", ownedWindowId: "1" }
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      mux,
      insideMultiplexer: true,
      outerCommandLog: true,
      ...(pane.startedWith !== undefined && { outerBackground: pane.startedWith }),
      now: () => (clock += 5),
      cols: 107,
      rows: 20,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: (bytes: string) => void writes.push(bytes),
      queryCursorPosition: async () => (cursorAnswered ? { row: 1, col: 1 } : null),
      queryWithSentinel: async () => null,
      queryWithSentinelOutcome: async (question: string, pattern: RegExp) => {
        const answer = pane.answer?.(question, writes.join(""))
        const raw = MARKER + (answer ?? "")
        const match = answer === undefined ? null : pattern.exec(raw)
        return {
          raw,
          rawBase64: btoa(raw),
          match: match && [...match],
          reason: match ? "reply" : "sentinel",
          sentinel: { atMs: 4, graceMs: 250 },
        }
      },
      captureGeometry: {
        geometry: { cellWidth: 7, cellHeight: 15, textWidth: 749, textHeight: 300, originX: 0, originY: 0 },
      },
      ...(pane.picture && {
        capture: async (request: { label: string }) => {
          const shown = `sha256:${Buffer.from(pane.picture!(writes.join("")))
            .toString("hex")
            .padEnd(64, "0")}`
          return { ...request, ref: "artifact:1", regionDigest: shown, pixelsDigest: shown }
        },
      }),
      input: {
        injectClick: async () => {},
        injectKey: async (key: string) => void (arrived += key),
        focusRoundTrip: async () => {
          arrived += pane.reports ?? ""
          return focus
        },
      },
      readInjected: async (_pattern: RegExp, _timeout: number, act: () => Promise<void>) => {
        arrived = ""
        await act()
        return { match: null, reason: arrived ? "reply" : "timeout", raw: arrived, rawBase64: btoa(arrived) }
      },
    },
    { mode: "record", log },
  )
  const directory = mkdtempSync(join(tmpdir(), "mux-screen-log-"))
  try {
    const daemon = join(directory, "daemon.log")
    const bytesFile = join(directory, "kitty-bytes.bin")
    const controlFile = join(directory, "outer-kitty-bytes-control.json")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, "")
    writeFileSync(bytesFile, "", { mode: 0o600 })
    chmodSync(bytesFile, 0o600)
    writeFileSync(
      controlFile,
      JSON.stringify({
        terminalId: "kitty",
        controlRunId: "f".repeat(32),
        version: "0.51.1",
        executableSha256: "a".repeat(64),
        bytesFileLength: 64,
        bytesFileSha256: "b".repeat(64),
        commandPresent: true,
      }),
    )
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_KITTY_DUMP_BYTES", bytesFile)
    vi.stubEnv("TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD", controlFile)
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId,
      subject: { kind: "mux", id: mux, version: VERSIONS[mux], os: "linux", outerTerminal: "kitty", config: "empty" },
      proof: { platform: "linux", mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") throw new Error(read.reason)
    type Term = (ctx: unknown) => Promise<{ criterionBranch?: string }>
    const result = await (definition.term as Term)(recorded.context)
    recorded.finish()
    if (result.criterionBranch !== definition.outerCommands!.branch) return said(result)
    const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
    const all = [...lines, "draw " + name, `set_title ${name}`]
    writeFileSync(daemon, all.map((line) => line + "\n").join(""))
    writeFileSync(bytesFile, `ABCDE${rawBytes}${name}\x1b]2;${name}\x07`, { mode: 0o600 })
    chmodSync(bytesFile, 0o600)
    const outer = await read.read(JSON.stringify(snapshotCallLog(log)))
    return said(definition.outerCommands!.grade(outer as never, result as never))
  } finally {
    rmSync(directory, { recursive: true })
  }
}
function said(result: object) {
  const { observation, tests, notTested, note, response } = result as {
    observation?: { outcome: string }
    tests?: { status: string; reason?: string }[]
    notTested?: { noObservable: string }
    note?: string
    response?: string
  }
  const status = observation?.outcome ?? tests?.[0]?.status ?? "open"
  return { says: `${status}: ${tests?.[0]?.reason ?? notTested?.noObservable ?? note}`, response }
}

/** Every read waits for the end of the log, so the cases run side by side. */
const LONG = { timeout: 30_000 }
async function check(id: string, cases: readonly (readonly [Pane, RegExp])[]) {
  const said = await Promise.all(cases.map(([pane]) => measure(id, pane)))
  said.forEach(({ says }, index) => expect(says).toMatch(cases[index]![1]))
  return said.map(({ response }) => response!)
}
const DECIDES_NOTHING = /^(?!supported|unsupported)/

const MOUSE = ["screen_set_mode 1000 1", "screen_reset_mode 1000 1"]
const kittyError = (letter: string) =>
  `[2.162] [PARSE ERROR] Unknown CSI code: '${letter}' with start_modifier: '\0' and end_modifier: '*' and parameters: '1, 1, 1, 1, 1, 5'`

test("a mode 1004 that never reached the terminal is a No only beside a mouse mode that did", LONG, async () => {
  await check("modes.focus-tracking", [
    [{ log: MOUSE }, /^unsupported: The multiplexer doesn't pass the mode on, so the program/],
    [{}, /^probe-todo: .*doesn't show the mouse mode/],
    [{ log: ["screen_set_mode 1004 1", ...MOUSE] }, /^probe-todo: Open: .*passed mode 1004 on/],
    [{ log: MOUSE, reports: "\x1b[O" }, DECIDES_NOTHING],
  ])
})

test("the color stack needs the picture where a background color gets through", LONG, async () => {
  const START = "0000/0000/0000"
  const now = (writes: string) => [...writes.matchAll(/\x1b\]11;rgb:([0-9a-f/]+)\x07/g)].at(-1)?.[1] ?? START
  const popped = (writes: string) =>
    writes.lastIndexOf("\x1b[#Q") > writes.lastIndexOf("\x1b]11;rgb") ? START : now(writes)
  const SET = "set_dynamic_color 11 rgb:1010/2a2a/4343"
  const pane = (picture: (writes: string) => string, told = picture): Pane => ({
    log: ["set_dynamic_color 11 ?", SET],
    picture,
    answer: (_question, writes) => `\x1b]11;rgb:${told(writes)}\x07`,
  })
  const cases = (name: string) =>
    [
      [pane(now), /^unsupported: The multiplexer doesn't pass this command on/],
      [pane(popped), /^probe-todo: .*\(the first color is back\)/],
      [pane(now, popped), /^probe-todo: .*the picture and the answer don't agree/],
      [pane(() => START, now), /^probe-todo: .*the background didn't follow OSC 11/],
      [{ log: [SET] }, /^probe-todo: .*no pictures/],
      // No background color got through, so nothing could show a stack: the log alone says that the command is missing.
      [{ log: ["set_dynamic_color 11 ?"] }, /^unsupported: /],
      [{ ...pane(now), log: [`screen_${name}_colors 0`] }, /^probe-todo: .*reached the outer terminal/],
    ] as const
  await Promise.all([check("modes.xtpushcolors", cases("push")), check("modes.xtpopcolors", cases("pop"))])
})

test("silence on a checksum request is a No when Kitty raw bytes never saw it", LONG, async () => {
  const [silent, madeUp] = await check("editing.decrqcra", [
    [{}, /^unsupported: Screen neither answers this command nor passes it on\.$/],
    [{ rawBytes: "\x1b[1;1;1;1;1;5*k" }, /^unsupported: Screen neither answers this command nor passes it on\.$/],
    [{ rawBytes: "\x1b[1;1;1;1;1;5*y" }, /^probe-todo: Open: the checksum command \(DECRQCRA\) appears in Kitty's raw bytes file/],
    [{ cursorAnswered: false }, /^probe-todo: Open: no cursor-position answer came back behind the checksum command/],
    [{ answer: (_q, w) => (w.includes("\x1b[1;5HF") ? "\x1bP1!~FE01\x1b\\" : "\x1bP1!~FE00\x1b\\") }, /^supported: /],
    [{ mux: "tmux" }, /^unsupported: tmux neither answers this command nor passes it on\.$/],
  ])
  // How the multiplexer treats a made-up request is on record and decides nothing.
  expect(JSON.parse(silent!).outerCommands.findings).toMatchObject({ rawBytes: true, madeUp: false })
  expect(JSON.parse(madeUp!).outerCommands.findings).toMatchObject({ rawBytes: true, madeUp: true })
})

test("the background color is a Yes only with this run's own color and the question in the log", LONG, async () => {
  const pane: Pane = {
    startedWith: "1010/2a2a/4343",
    log: ["set_dynamic_color 11 ?"],
    answer: () => "\x1b]11;rgb:1010/2a2a/4343\x07",
  }
  await check("extensions.osc11-bg-color", [
    [
      pane,
      /^supported: The multiplexer passes the question on, .* answers\. The answer can arrive after .* own answers\.$/,
    ],
    [{ ...pane, log: [] }, /^probe-todo: An answer came, but .*doesn't show the question/],
    [{ ...pane, startedWith: undefined }, DECIDES_NOTHING],
    [{ ...pane, answer: () => "\x1b]11;rgb:0000/0000/0000\x07" }, DECIDES_NOTHING],
    [{ ...pane, answer: () => undefined }, DECIDES_NOTHING],
  ])
})
