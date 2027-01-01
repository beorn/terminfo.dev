/**
 * @failure A served Unsupported card words its evidence wrongly for its stored record: a placeholder, a sentence
 *   that is not its evidence kind template, or a value outside its feature declared shapes (#37341).
 * @level l2
 * @consumer docs/data/evidence-messages.ts, read through currentTrace, readCellTrace and describeTracePanes (the
 *   evidence pane of a card)
 * @reach fs-walk vendor/terminfo.dev/content/probes-apps/*.json vendor/terminfo.dev/content/probes-libs/*.json vendor/terminfo.dev/content/probes-mux/screen-5.0.2-linux-0e8cba22ab70bee4199764afc304b87a.json
 * @reach fs-read vendor/terminfo.dev/content/artifacts/**
 * @testonly none
 *
 * #37341: every served Unsupported card words its evidence in one or two plain sentences built from the
 * record's own values, from one module (docs/data/evidence-messages.ts; @cto b8e68da0, 0e2bbcf6).
 *
 * Every case here goes through the real producer and reader: a stored run record from content/ ->
 * currentTrace -> the trace bytes -> readCellTrace -> describeTracePanes, which is what the card prints.
 * Cases that need a value the corpus does not hold change one field of a real record and say which.
 */
import { createHash } from "node:crypto"
import { basename, join } from "node:path"
import { describe, expect, test } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { runTraceFacts } from "@terminfo/run-parser"
import { cropReadCellsFromDecoded, cropTerminalGridFromDecoded, decodePngBytes } from "../docs/data/crop-png.ts"
import {
  APP_STATE_READS,
  evidenceFacts,
  evidenceSentences,
  OBSERVED_SHAPES,
  replyFailureSentence,
  replyValue,
  type StoredEvidence,
} from "../docs/data/evidence-messages.ts"
import { describeTracePanes, readCellTrace } from "../docs/data/evidence-reader.ts"
import { currentTrace } from "../docs/data/run-trace.ts"
import { createArtifactReader, type CurrentSelectedVersion } from "../docs/data/selected-results.ts"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { storedRuns } from "../packages/admin/stored-files.ts"

const CONTENT = join(import.meta.dirname, "../content")
const RUNS = storedRuns(CONTENT)
const hash = (text: string) => createHash("sha256").update(text).digest("hex")

/** The card text every served cell used to fall back to; none may appear on a card again. */
const PLACEHOLDERS = [
  "Input bytes were not stored by this run",
  "Observed bytes not reviewed for publication",
  "Not kept:",
  "presentation not reviewed",
  "Recorded details have not been approved for publication.",
  "no trace stored for this cell",
  "Original evidence not reviewed for presentation",
  "no typed observation retained",
]

type RawRecord = {
  runId: string
  subject: { kind: string; os: string | null }
  results: Array<{
    featureId: string
    status: string
    reason?: string
    tests?: Array<{ status: string; reason?: string; replyFailure?: unknown }>
  }>
  rawReplies: Record<string, string>
  [key: string]: unknown
}

function storedRun(dir: string, runId: string, edit?: (raw: RawRecord) => void) {
  const runPath = RUNS.find((file) => file.startsWith(join(CONTENT, dir)) && file.endsWith(`-${runId}.json`))
  if (!runPath) throw new Error(`no stored run ${runId} in content/${dir}`)
  const name = basename(runPath)
  const bytes = readStoredRunText(runPath, CONTENT)
  const raw = JSON.parse(bytes) as RawRecord
  edit?.(raw)
  const version = {
    schemaVersion: 4,
    source: raw.source,
    runId: raw.runId,
    sha256: hash(bytes),
    subject: raw.subject,
    measuredAt: raw.measuredAt,
    sourceRevision: raw.sourceRevision,
    results: raw.results,
    readRaw: () => runTraceFacts(raw),
  } as unknown as CurrentSelectedVersion
  return { raw, version }
}

/** What the card prints for one stored result. */
function card(dir: string, runId: string, featureId: string, edit?: (raw: RawRecord) => void) {
  const { raw, version } = storedRun(dir, runId, edit)
  const trace = currentTrace(version)
  if (!trace) throw new Error(`run ${runId}: no trace`)
  const loaded = readCellTrace(JSON.parse(trace.bytes), {
    schemaVersion: 4,
    runId,
    runSha256: trace.document.runSha256,
    featureId,
    expectedSha256: trace.sha256,
    actualSha256: hash(trace.bytes),
  })
  const panes = describeTracePanes(loaded, { subjectKind: raw.subject.kind })
  const observed = panes.tested.items.find((item) => item.label === "Observed")
  return {
    raw,
    trace,
    cell: trace.document.featureResults[featureId]!,
    panes,
    observed: observed?.text,
    pre: observed?.pre,
  }
}

/** Change one stored JSON value of a real record (the exchange, a callback) in place. */
function editJson(raw: RawRecord, key: string, change: (value: Record<string, any>) => void) {
  const value = JSON.parse(raw.rawReplies[key]!) as Record<string, any>
  change(value)
  raw.rawReplies[key] = JSON.stringify(value)
}

/** Set one stored query's reply, in both the query list and the ordered events. */
function setReply(raw: RawRecord, key: string, index: number, match: string[]) {
  editJson(raw, key, (exchange) => {
    const query = exchange.queries[index]
    Object.assign(query, { match, reason: "reply" })
    const event = exchange.events?.filter((e: { kind: string }) => e.kind === "query")[index]
    if (event) Object.assign(event, { match, reason: "reply" })
  })
}

const KITTY = "865b253b5b4e5c2db50ca74ede4d9c45" // Kitty 0.49.2, Linux
const ALACRITTY = "730f063abacdd82c88b8b8c312f6f38d" // Alacritty 0.17.0, Linux
const TERMINAL_APP = "2438af903918065e2d4588cdfd3f7b72" // Terminal.app 2.15, macOS
const CMUX = "fc2a046eceaef0d264cb6c823cac555f" // cmux, macOS
const XTERM = "524cbe6f4f80add55354810f35fd57c7" // xterm 411, Linux
const ALACRITTY_CLIPBOARD = "d588d3c3204e4e3e71deba2176aaf361" // Alacritty, Linux
const KITTY_NOTIFY = "0f6a17be820e41ecf3404199ff00fbb7" // Kitty 0.49.2, Linux
const ALACRITTY_LIB = "30aa57b2-f889-4188-85f1-6ebab56568a2" // alacritty_terminal 0.26.0 library
const KITTY_0_51 = "8ab7e181f64bafd912fd9b36f041e478" // Kitty 0.51.1, Linux
const ITERM2 = "823c87e6c97fc60ea4fa2e547d244189" // iTerm2 3.7.10, macOS

describe("one real record per evidence kind (#37341)", () => {
  const table: Array<
    [kind: string, dir: string, runId: string, featureId: string, sentences: string, edit?: (raw: RawRecord) => void]
  > = [
    ["byte reply", "probes-apps", KITTY, "modes.decsclm", "The terminal sent back ESC [ ?4;0 $ y."],
    [
      "no reply (device-check fence)",
      "probes-apps",
      KITTY,
      "device.tertiary-da",
      "No reply came back to the query. The terminal did answer the device check sent after it, and nothing else came within 250 ms.",
    ],
    [
      "environment read",
      "probes-apps",
      KITTY,
      "device.term-features",
      "The terminal was started fresh for this run, and TERM_FEATURES was not set in the environment it gave the test.",
    ],
    [
      "screen read",
      "probes-apps",
      KITTY,
      "editing.deccra",
      "Compared rows 1–6, columns 1–14 of the screen with the expected result. Those cells did not change.",
    ],
    [
      "text readback",
      "probes-apps",
      TERMINAL_APP,
      "editing.deccra",
      "Read rows 1–6, columns 1–14 as text from the terminal's own text snapshot, not from its pixels. Those cells did not change.",
    ],
    [
      "app-state read (app log)",
      "probes-apps",
      KITTY,
      "extensions.osc-633-vscode",
      "Read the app's own log of commands it does not handle. It listed OSC 633, and it also listed a made-up command we sent to compare.",
    ],
    [
      "app-state read (window title)",
      "probes-apps",
      KITTY,
      "extensions.osc2-title",
      'Set the window title 4 times and read it back each time: 4 of 4 readings matched. A made-up command then left it at "terminfo-title-target-B".',
    ],
    [
      "app-state read (multiplexer history)",
      "probes-mux",
      "0e8cba22ab70bee4199764afc304b87a",
      "erase.screen.scrollback",
      "Counted the multiplexer's lines of history: 1000 before the erase and 1000 after it.",
    ],
    [
      "app-state read (history left by the erase, so no more lines were written)",
      "probes-mux",
      "7c44eb0cdfdfa7841b3990d972e91a7e",
      "erase.screen.scrollback",
      "Counted the lines of history above the screen: 31 before the erase and 31 after it.",
    ],
    [
      "app-state read (mux progress)",
      "probes-mux",
      "ff253e1e0bc50eecfa225d540e8bd6c8",
      "extensions.osc9-progress",
      "Read the multiplexer's stored OSC 9;4 progress after each write — before any write: state 0 at 0%; the first control: state 1 at 37%; the second control: state 1 at 73%; the indeterminate write: state 3 at 73%; the clear: state 0 at 73%; the restore: state 0 at 0%.",
    ],
    [
      "notification",
      "probes-apps",
      ALACRITTY,
      "extensions.notifications",
      'Sent a desktop notification with the text "terminfo-notify-743f7003-fa40-4761-b9f5-21685cc1a2ac". No notification with that text reached the desktop within 1000 ms.',
    ],
    [
      "untestable",
      "probes-apps",
      KITTY,
      "extensions.osc133-b",
      "We have no way to test this feature here, so nothing was sent.",
    ],
    ["library state", "probes-libs", ALACRITTY_LIB, "device.tertiary-da", "The library sent back ESC [ ?6 c."],
    [
      "reply failure (#37342)",
      "probes-apps",
      KITTY,
      "device.tertiary-da",
      "The test sent ESC [ = c ESC [ c and got no reply within 250 ms.",
      (raw) => {
        const exchange = JSON.parse(raw.rawReplies["device.tertiary-da"]!) as {
          queries: Array<{ sequence: string; timeoutMs?: number; sentinel?: { graceMs: number } }>
        }
        const query = exchange.queries[0]!
        const result = raw.results.find((entry) => entry.featureId === "device.tertiary-da")!
        result.tests![0]!.replyFailure = {
          producer: "TTY",
          attempts: [
            {
              sent: query.sequence,
              received: null,
              timeoutMs: query.sentinel?.graceMs ?? query.timeoutMs ?? null,
              matchState: "timeout",
            },
          ],
        }
      },
    ],
  ]

  test.each(table)("%s: content/%s run %s, feature %s", (_kind, dir, runId, featureId, sentences, edit) => {
    const { observed, panes } = card(dir, runId, featureId, edit)
    expect(observed).toBe(sentences)
    for (const placeholder of PLACEHOLDERS) expect(panes.tested.text).not.toContain(placeholder)
  })

  test("#45920 G13: a screen read that recorded no cell contents leaves the trace placeholder out", () => {
    for (const [runId, featureId] of [
      ["16e0d84f25857f4c1a50d32bd9aed29d", "extensions.truecolor"],
      ["7c44eb0cdfdfa7841b3990d972e91a7e", "modes.reverse-video"],
    ] as const) {
      const { observed, panes } = card("probes-mux", runId, featureId)
      expect(observed).toBe("Checked the screen after the test.")
      expect(panes.tested.text).not.toContain("Individual cell contents were not recorded")
    }
  })

  test("a history count is left out only when the erase left lines; missing after an empty history it throws", () => {
    const SCREEN = "7c44eb0cdfdfa7841b3990d972e91a7e"
    const withAfter = (after: number) => () =>
      card("probes-mux", SCREEN, "erase.screen.scrollback", (raw) => {
        editJson(raw, "erase.screen.scrollback.callbackResponse", (callback) => {
          expect(callback.alive).toBeNull()
          callback.after = after
        })
      })
    expect(withAfter(31)).not.toThrow()
    expect(withAfter(0)).toThrow(/count alive is not a whole number/)
  })

  test("replyFailureSentence words structured TTY and headless reply-failure fields (#37342)", () => {
    expect(
      replyFailureSentence("cursor.position-report", {
        producer: "TTY",
        attempts: [
          { sent: "\x1b[6n", received: "\x1b[1;1R", timeoutMs: 41, matchState: "matched" },
          { sent: "\x1b[6n", received: "garbage", timeoutMs: 37, matchState: "timeout" },
          { sent: "\x1b[6n", received: "\x1b[?1;2c", timeoutMs: 53, matchState: "no-match" },
        ],
      }),
    ).toBe(
      "The test sent ESC [ 6 n and got ESC [ 1;1 R (matched); sent ESC [ 6 n and got a value we don't show (7 bytes, not text the test sent) before the 37 ms timeout; sent ESC [ 6 n and got ESC [ ?1;2 c (no match).",
    )
    expect(
      replyFailureSentence("cursor.position-report", {
        producer: "headless",
        attempts: [{ sent: "\x1b[9999n", received: null, timeoutMs: null, matchState: "no-match" }],
      }),
    ).toBe("The library test sent ESC [ 9999 n and got no reply.")
    expect(replyFailureSentence("cursor.position-report", { producer: "TTY", attempts: [] })).toBe(
      "No reply trace was recorded for this query.",
    )
    expect(replyFailureSentence("cursor.position-report", { producer: "headless", attempts: [] })).toBe(
      "No library reply capture was recorded for this query.",
    )
  })

  test("XTVERSION reads its reply from the stored device.xtversion.trace exchange", () => {
    expect(card("probes-apps", KITTY, "device.xtversion").observed).toBe("The terminal sent back kitty(0.49.2).")
  })

  test("a live terminal's app-state read is not a headless parser: no parser-state pane, no input-bytes line", () => {
    const { panes, pre } = card("probes-apps", KITTY, "extensions.osc-633-vscode")
    expect(pre).toBeUndefined()
    expect(panes.tested.text).not.toContain("parser state")
  })

  test("a colour read whose frame equals plain text says so, not that it matched (Terminal.app sgr.underline.color)", () => {
    expect(card("probes-apps", TERMINAL_APP, "sgr.underline.color").observed).toBe(
      "Compared row 3, columns 3–6 of the screen with the expected result. Those cells looked the same as plain text with no attribute set.",
    )
  })

  test.each([
    ["Windows Terminal", "ee0973a974f0ca37f74c2da7eb60bd42", "the terminal's own text snapshot"],
    ["Alacritty through the Windows console", "dbfa6b7aa063873fff02b058968659dd", "the console host's buffer"],
  ])("a text read on Windows names the source its record holds: %s", (_app, runId, source) => {
    // Both rows are stored as To do, held by the console-host test alone; without it the card prints the read.
    const edited = card("probes-apps", runId, "editing.deccra", (raw) => {
      const row = (raw.results as { featureId: string; status: string; tests: { id: string }[] }[]).find(
        ({ featureId }) => featureId === "editing.deccra",
      )!
      row.status = "supported"
      row.tests = row.tests.filter(({ id }) => id !== "console-host")
    })
    expect(edited.observed).toContain(` as text from ${source}, not from its pixels.`)
  })

  test("nested capture & fixture screen reads report the compared region and concrete mismatch (#37631)", () => {
    expect(card("probes-apps", KITTY, "sgr.overline").observed).toBe(
      "Compared row 3, columns 3–33 of the screen with the expected result. Those cells looked the same as plain text with no attribute set.",
    )
    expect(card("probes-apps", KITTY, "modes.xtpopsgr").observed).toBe(
      "Compared row 3, column 4 of the screen with the expected result. Those cells looked the same as when the command is ignored, not like the expected result.",
    )
    expect(card("probes-apps", KITTY, "modes.decsscls").observed).toMatch(
      /^Checked row \d+ of the screen during a throttled scroll\. The content was already settled after \d+ ms, inside the \d+ ms throttled window\.$/,
    )
  })

  test("cursor save/restore replies say what the replies prove (#37631)", () => {
    expect(card("probes-apps", KITTY, "cursor.save-restore").observed).toBe(
      "Cursor saved at 3;5, moved to 10;10, restored: back at 3;5.",
    )
    expect(card("probes-apps", KITTY, "cursor.ansi-save").observed).toBe(
      "Cursor saved at 3;5, moved to 10;15, restored: back at 3;5.",
    )
  })

  test("headless reflow trace strips undecided probe-todo subchecks while keeping decided state (#37631)", () => {
    const reflow = card("probes-libs", "da6c3113-6bfb-4dbe-a765-b405c4d70090", "extensions.reflow")
    expect(reflow.trace.bytes).not.toMatch(/"probe-(?:todo|invalid|conflict)"/)
    expect(reflow.trace.bytes).toContain("main-grow")
    expect(reflow.trace.bytes).toContain("history-grow")
  })
})

describe("the Kitty Linux TERM_FEATURES card (#37341)", () => {
  test("says Kitty was started fresh and TERM_FEATURES was not set, and never shows its pid or tty", () => {
    const { observed, trace, cell, panes } = card("probes-apps", KITTY, "device.term-features")
    expect(observed).toBe(
      "The terminal was started fresh for this run, and TERM_FEATURES was not set in the environment it gave the test.",
    )
    // The probe sends no bytes, so the card has no Sent or Query line (operator via @cpo/term 961cbe05).
    expect(panes.tested.items.map((item) => item.label)).toEqual(["Observed"])
    const published = JSON.stringify(cell)
    for (const secret of ['"pid"', "165", "tty_nr", "launchMarker"]) expect(published).not.toContain(secret)
    expect(trace.bytes).not.toContain("tty_nr=34817")
  })
})

describe("what a card may show: positive per-feature shapes (@cto 0e2bbcf6)", () => {
  const described = (bytes: number) => `a value we don't show (${bytes} bytes, not text the test sent)`

  test("XTVERSION: a name and version is shown; anything else is described", () => {
    expect(card("probes-apps", CMUX, "device.xtversion").observed).toBe(
      "The terminal sent back ghostty 1.3.2-HEAD-+cb1ef70.",
    )
    const path = "\x1bP>|/Users/someone/bin/ghostty\x1b\\"
    const edited = card("probes-apps", CMUX, "device.xtversion", (raw) =>
      setReply(raw, "device.xtversion.trace", 0, [path]),
    )
    expect(edited.observed).toBe(`The terminal sent back ${described(path.length)}.`)
    expect(edited.trace.bytes).not.toContain("/Users/someone")
  })

  test("XTGETTCAP: the capability name and value are shown; a path value is described", () => {
    expect(card("probes-apps", CMUX, "device.xtgettcap").observed).toBe("The terminal sent back TN=xterm-ghostty.")
    const hex = (text: string) => Buffer.from(text, "latin1").toString("hex").toUpperCase()
    const reply = `\x1bP1+r${hex("TN")}=${hex("/usr/share/terminfo")}\x1b\\`
    const edited = card("probes-apps", CMUX, "device.xtgettcap", (raw) => setReply(raw, "device.xtgettcap", 0, [reply]))
    expect(edited.observed).toBe(`The terminal sent back ${described(reply.length)}.`)
  })

  test("XTGETXRES: the resource name and value are shown, never a path", () => {
    expect(card("probes-apps", XTERM, "device.xtgetxres").observed).toBe("The terminal sent back termName (not set).")
    const hex = (text: string) => Buffer.from(text, "latin1").toString("hex").toUpperCase()
    const reply = `\x1bP1+R${hex("termName")}=${hex("/home/someone/.Xresources")}\x1b\\`
    const edited = card("probes-apps", XTERM, "device.xtgetxres", (raw) =>
      setReply(raw, "device.xtgetxres", 0, [reply]),
    )
    expect(edited.observed).toBe(`The terminal sent back ${described(reply.length)}.`)
    expect(edited.trace.bytes).not.toContain(hex("/home/someone/.Xresources"))
  })

  test("OSC 52: our own nonce is shown; any other clipboard value is described", () => {
    const own = card("probes-apps", ALACRITTY_CLIPBOARD, "extensions.osc52-clipboard")
    expect(own.observed).toContain("terminfo-osc52-71e2164d-e467-4d29-81dc-09efd34b5e73")
    const theirs = `\x1b]52;c;${Buffer.from("someone's clipboard").toString("base64")}\x07`
    const edited = card("probes-apps", ALACRITTY_CLIPBOARD, "extensions.osc52-clipboard", (raw) =>
      editJson(raw, "extensions.osc52-clipboard", (exchange) => {
        const index = exchange.queries.findIndex((q: { match?: string[] }) => q.match?.[0]?.startsWith("\x1b]52"))
        exchange.queries[index].match = [theirs]
        delete exchange.events
      }),
    )
    expect(edited.observed).toContain(described(theirs.length))
    expect(edited.trace.bytes).not.toContain(Buffer.from("someone's clipboard").toString("base64"))
  })

  test("Kitty graphics: an OK acknowledgement is shown; error text is described", () => {
    expect(card("probes-apps", CMUX, "extensions.kitty-graphics").observed).toBe(
      "The terminal sent back ESC _Gi=31;OK ESC \\.",
    )
    const reply = "\x1b_Gi=31;ENOENT:/tmp/someone.png\x1b\\"
    const edited = card("probes-apps", CMUX, "extensions.kitty-graphics", (raw) =>
      editJson(raw, "extensions.kitty-graphics", (exchange) => {
        const index = exchange.queries.findIndex((q: { match?: string[] | null }) => q.match)
        exchange.queries[index].match = [reply]
        delete exchange.events
      }),
    )
    expect(edited.observed).toContain(described(reply.length))
  })

  test("OSC 5522: the probe's own status frames and its nonce are shown; any other clipboard value is withheld", () => {
    const NONCE = "terminfo-osc52-11111111-1111-4111-8111-111111111111"
    const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64")
    const write = `\x1b]5522;type=write\x1b\\\x1b]5522;type=wdata:mime=${b64("text/plain")};${b64(NONCE)}\x1b\\\x1b]5522;type=wdata\x1b\\`
    const stored = (over: Partial<StoredEvidence> = {}): StoredEvidence => ({
      runId: "48560",
      featureId: "extensions.osc5522-clipboard",
      subjectKind: "term",
      os: "linux",
      status: "supported",
      assertionType: "clipboard",
      frameKinds: [],
      writes: [write],
      queries: [],
      exchangeExtra: {},
      assertions: [],
      ...over,
    })
    const shown = (reply: string, over: Partial<StoredEvidence> = {}) => {
      const value = replyValue(stored(over), reply)
      return "shown" in value ? value.shown : undefined
    }
    expect(shown("\x1b]5522;type=write:status=DONE\x1b\\")).toBe("ESC ]5522;type=write:status=DONE ESC \\")
    expect(shown("\x1b]5522;type=write:status=EIO\x1b\\")).toBe("ESC ]5522;type=write:status=EIO ESC \\")
    expect(shown("\x1b]5522;type=read:status=OK\x1b\\")).toBe("ESC ]5522;type=read:status=OK ESC \\")
    expect(shown("\x1b]5522;type=read:status=DONE\x1b\\")).toBe("ESC ]5522;type=read:status=DONE ESC \\")
    expect(shown("\x1b]5522;type=read:status=ENOSYS\x1b\\")).toBe("ESC ]5522;type=read:status=ENOSYS ESC \\")
    const data = `\x1b]5522;type=read:status=DATA:mime=${b64("text/plain")};${b64(NONCE)}\x1b\\`
    expect(shown(data)).toBe(NONCE)
    expect(shown(`\x1b]52;c;${b64(NONCE)}\x07`)).toBe(NONCE)
    expect(shown(`\x1b]52;c;${b64(NONCE)}\x1b\\`)).toBe(NONCE)
    const theirs = "someone's clipboard"
    for (const reply of [
      `\x1b]5522;type=read:status=DATA:mime=${b64("text/plain")};${b64(theirs)}\x1b\\`,
      `\x1b]5522;type=read:status=DATA:mime=${b64("text/html")};${b64(NONCE)}\x1b\\`,
      `\x1b]52;c;${b64(theirs)}\x07`,
    ]) {
      expect(shown(reply)).toBeUndefined()
      expect(JSON.stringify(replyValue(stored(), reply))).not.toContain(b64(theirs))
    }
    const unwritten = "terminfo-osc52-99999999-9999-4999-8999-999999999999"
    expect(shown(`\x1b]5522;type=read:status=DATA:mime=${b64("text/plain")};${b64(unwritten)}\x1b\\`)).toBeUndefined()
  })

  test("a paste: our own clipboard nonce is shown; other pasted text is described", () => {
    const own = card("probes-apps", ALACRITTY, "extensions.clipboard-paste")
    expect(own.observed).toContain("terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d")
    const pasted = "\x1b[200~someone's password\x1b[201~"
    const edited = card("probes-apps", ALACRITTY, "extensions.clipboard-paste", (raw) =>
      editJson(raw, "extensions.clipboard-paste", (exchange) => {
        for (const query of exchange.queries) if (query.match?.[0]?.includes("terminfo-paste-")) query.match = [pasted]
        delete exchange.events
      }),
    )
    expect(edited.observed).not.toContain("password")
    expect(edited.observed).toContain(described(pasted.length))
  })

  test("OSC 99: a capability report naming the id the test sent is shown; another id is described", () => {
    const own = card("probes-apps", KITTY_NOTIFY, "extensions.osc99-kitty-notify")
    expect(own.observed).toMatch(/^The terminal sent back ESC \]99;i=2a75fc9a-8057-4b90-bacf-3997cfd752e9:p=\?;/)
    const reply = "\x1b]99;i=00000000-0000-0000-0000-000000000000:p=?;a=focus\x1b\\"
    const edited = card("probes-apps", KITTY_NOTIFY, "extensions.osc99-kitty-notify", (raw) =>
      setReply(raw, "extensions.osc99-kitty-notify", 0, [reply]),
    )
    expect(edited.observed).toBe(`The terminal sent back ${described(reply.length)}.`)
  })

  test("OSC 99: the same answer in VS Code's form, list before the second semicolon, is shown too", () => {
    const reply = "\x1b]99;i=2a75fc9a-8057-4b90-bacf-3997cfd752e9:p=?:a=report,focus:c=1:p=title,body,?:w=1;\x1b\\"
    const ours = card("probes-apps", KITTY_NOTIFY, "extensions.osc99-kitty-notify", (raw) =>
      setReply(raw, "extensions.osc99-kitty-notify", 0, [reply]),
    )
    expect(ours.observed).toContain("ESC ]99;i=2a75fc9a-8057-4b90-bacf-3997cfd752e9:p=?:")
    const junk = "\x1b]99;i=2a75fc9a-8057-4b90-bacf-3997cfd752e9:p=?:a=<script>;\x1b\\"
    const theirs = card("probes-apps", KITTY_NOTIFY, "extensions.osc99-kitty-notify", (raw) =>
      setReply(raw, "extensions.osc99-kitty-notify", 0, [junk]),
    )
    expect(theirs.observed).toBe(`The terminal sent back ${described(junk.length)}.`)
  })

  test("a window-title report: the title the test set is shown; any other title is described", () => {
    const own = card("probes-apps", ALACRITTY, "device.xtwinops-21", (raw) =>
      setReply(raw, "device.xtwinops-21", 0, ["\x1b]ltest-title\x1b\\", "test-title"]),
    )
    expect(own.observed).toBe("The terminal sent back ESC ]ltest-title ESC \\.")
    const theirs = card("probes-apps", ALACRITTY, "device.xtwinops-21", (raw) =>
      setReply(raw, "device.xtwinops-21", 0, ["\x1b]lsomeone@laptop: ~/secret\x1b\\", "someone@laptop: ~/secret"]),
    )
    expect(theirs.observed).toBe(`The terminal sent back ${described("\x1b]lsomeone@laptop: ~/secret\x1b\\".length)}.`)
    expect(theirs.trace.bytes).not.toContain("someone@laptop")
  })

  test("a control reply: a numeric report is shown; free text after it is described", () => {
    const edited = card("probes-apps", KITTY, "modes.decsclm", (raw) =>
      setReply(raw, "modes.decsclm", 0, ["\x1b[?4;0$yhello world"]),
    )
    expect(edited.observed).toBe(`The terminal sent back ${described("\x1b[?4;0$yhello world".length)}.`)
    expect(edited.trace.bytes).not.toContain("hello world")
  })

  test("app-state reads: a title the test wrote is shown, an empty one is named, any other title is described", () => {
    const set = (negative: string) => (raw: RawRecord) =>
      editJson(raw, "extensions.osc2-title.callbackResponse", (callback) => {
        callback.negative = negative
      })
    expect(card("probes-apps", KITTY, "extensions.osc2-title", set("")).observed).toContain(
      "A made-up command then left it empty.",
    )
    expect(card("probes-apps", KITTY, "extensions.osc2-title", set("someone@laptop")).observed).toContain(
      `A made-up command then left it at ${described("someone@laptop".length)}.`,
    )
  })

  // #44175: iTerm2's record keeps the run's own fields — before, controls, readings, title, icon, restored — rather
  // than the iconAfter/titleAfter pair, and its card must still say which title and which icon name the run saw.
  test("an icon-and-title record in the run's own shape is read as a card, not refused as an undeclared reading", () => {
    const { observed } = card("probes-apps", KITTY_0_51, "extensions.osc0-icon-title", (raw) =>
      editJson(raw, "extensions.osc0-icon-title.callbackResponse", (callback) => {
        for (const key of Object.keys(callback)) delete callback[key]
        Object.assign(callback, {
          before: "bun",
          controls: ["terminfo-osc0-control-A", "terminfo-osc0-control-B"],
          readings: ["terminfo-osc0-control-A", "terminfo-osc0-control-B"],
          title: "terminfo-osc0-control-B",
          icon: "",
          restored: "terminfo-osc0-control-B",
        })
      }),
    )
    expect(observed).toContain("Read the window title back after the test:")
    expect(observed).toContain("the window title before,")
    expect(observed).toContain("the window title after the test,")
    expect(observed).toContain("the window title after the restore,")
    expect(observed, "the icon question is never asked on this route, so no icon line").not.toContain("icon name")
  })

  test("a correct yes in the run's own shape says the title the test set and the one it put back", () => {
    const { observed } = card("probes-apps", KITTY_0_51, "extensions.osc0-icon-title", (raw) =>
      editJson(raw, "extensions.osc0-icon-title.callbackResponse", (callback) => {
        for (const key of Object.keys(callback)) delete callback[key]
        Object.assign(callback, {
          before: "bun",
          controls: ["osc0-icon-title"],
          readings: ["osc0-icon-title"],
          title: "osc0-icon-title",
          icon: "osc0-icon",
          restored: "bun",
        })
      }),
    )
    expect(observed).toContain("the window title before,")
    expect(observed).toContain("the window title after the test,")
    expect(observed).toContain("the window title after the restore,")
    expect(observed.split(`"bun"`).length - 1, "the title put back is the one the run had").toBe(2)
    expect(observed, "no icon line on a yes either").not.toContain("icon name")
  })
  test("the reverse-wrap step table keeps its measured cursor reports; other live observations are not published", () => {
    const steps = card("probes-apps", ALACRITTY, "cursor.reverse-wrap").cell
    expect(steps.assertions.some((assertion) => assertion.observed?.includes('"measured"'))).toBe(true)
    const title = card("probes-apps", KITTY, "extensions.osc2-title").cell
    expect(title.assertions.every((assertion) => assertion.observed === undefined)).toBe(true)
  })

  // extensions.osc2-title declares no reply shape: its Kitty record is a decided title read that stores an exchange
  // with writes and no query, so a query with a reply is added to it.
  test("a reply on a feature that declares no reply shape fails the build, naming the probe and the kind", () => {
    expect(() =>
      card("probes-apps", KITTY, "extensions.osc2-title", (raw) =>
        editJson(raw, "extensions.osc2-title", (exchange) => {
          exchange.queries = [{ sequence: "\x1b[c", reason: "reply", match: ["\x1b[?62c"] }]
          delete exchange.events
        }),
      ),
    ).toThrow(`evidence for extensions.osc2-title (kind byte-reply) in run ${KITTY}`)
  })
})

describe("no fallback text: a missing field or an unknown kind fails the build (#37341)", () => {
  test("a mux progress read without one step names the probe id and the kind (#44175)", () => {
    expect(() =>
      card("probes-mux", "ff253e1e0bc50eecfa225d540e8bd6c8", "extensions.osc9-progress", (raw) =>
        editJson(raw, "extensions.osc9-progress.callbackResponse", (callback) => {
          delete callback.cleared
        }),
      ),
    ).toThrow(
      "evidence for extensions.osc9-progress (kind app-state) in run ff253e1e0bc50eecfa225d540e8bd6c8: no declared reading for this feature",
    )
  })

  test("an environment read without its present field names the probe id and the kind", () => {
    expect(() =>
      card("probes-apps", KITTY, "device.term-features", (raw) =>
        editJson(raw, "device.term-features.callbackResponse", (callback) => {
          delete callback.present
        }),
      ),
    ).toThrow(`evidence for device.term-features (kind environment) in run ${KITTY}`)
  })

  test("a notification without its deadline names the probe id and the kind", () => {
    expect(() =>
      card("probes-apps", ALACRITTY, "extensions.notifications", (raw) =>
        editJson(raw, "extensions.notifications.callbackResponse", (callback) => {
          delete callback.deadlineMs
        }),
      ),
    ).toThrow(`evidence for extensions.notifications (kind notification) in run ${ALACRITTY}`)
  })

  test("a decided result that matches no evidence kind names the probe id", () => {
    expect(() =>
      card("probes-apps", KITTY, "modes.decsclm", (raw) =>
        editJson(raw, "modes.decsclm", (exchange) => {
          exchange.queries = []
          exchange.events = []
        }),
      ),
    ).toThrow(`evidence for modes.decsclm (kind none) in run ${KITTY}`)
  })

  test("a kind outside the closed set names the probe id and the kind", async () => {
    const { evidenceSentences } = await import("../docs/data/evidence-messages.ts")
    expect(() => evidenceSentences("modes.decsclm", { kind: "smell" } as never)).toThrow(
      "evidence for modes.decsclm (kind smell): unknown evidence kind",
    )
  })
})

describe("a public card never reads an undecided test's reason (#37341)", () => {
  test("no card in a run with PROBE TODO and PROBE INVALID results prints those reasons", () => {
    const { raw, version } = storedRun("probes-apps", ALACRITTY)
    const trace = currentTrace(version)!
    const undecided = raw.results.flatMap((result) => [
      ...(result.status === "probe-todo" || result.status === "probe-invalid" ? [result.reason] : []),
      ...(result.tests ?? [])
        .filter((t) => t.status === "probe-todo" || t.status === "probe-invalid")
        .map((t) => t.reason),
    ])
    const reasons = undecided.filter((reason): reason is string => typeof reason === "string" && reason.length > 0)
    expect(reasons.length).toBeGreaterThan(0)
    for (const featureId of Object.keys(trace.document.featureResults)) {
      const loaded = readCellTrace(JSON.parse(trace.bytes), {
        schemaVersion: 4,
        runId: ALACRITTY,
        runSha256: trace.document.runSha256,
        featureId,
        expectedSha256: trace.sha256,
        actualSha256: hash(trace.bytes),
      })
      const text = describeTracePanes(loaded, { subjectKind: "term" }).tested.text
      for (const reason of reasons) expect(text).not.toContain(reason)
    }
  })
})

// #38699: the three OSC 7577 / OSC 88 rows, read from the callbacks a real Ghostty 1.4.0 Linux
// capture stored. The committed corpus holds no run with these rows
// until placement, so each record is built from those stored values; the token record never holds a value.
describe("OSC 7577 and OSC 88 rows from a real Ghostty capture (#38699)", () => {
  const RUN = "e8221a05f29086c82a14f5a95d06a71a"
  const record = (featureId: string, extra: Partial<StoredEvidence>): StoredEvidence => ({
    runId: RUN,
    featureId,
    subjectKind: "term",
    os: "linux",
    status: "unsupported",
    frameKinds: [],
    writes: [],
    queries: [],
    exchangeExtra: {},
    assertions: [],
    ...extra,
  })
  const token = (callback: Record<string, unknown>, status: "supported" | "unsupported") =>
    evidenceSentences(
      "extensions.osc7577-token",
      evidenceFacts(
        record("extensions.osc7577-token", {
          status,
          assertionType: "process_environment",
          callback: { status: "measured", runId: RUN, launchMarker: RUN, pid: 196, tty: "tty_nr=34817", ...callback },
        }),
      ),
    )

  test("the token card names OSC7577_TOKEN and shows only set or not set and a length, never a value", () => {
    expect(token({ present: false, length: 0 }, "unsupported")).toEqual([
      "The terminal was started fresh for this run, and OSC7577_TOKEN was not set in the environment it gave the test.",
    ])
    const set = token({ present: true, length: 38 }, "supported").join(" ")
    expect(set).toContain("OSC7577_TOKEN to a value we don't show (38 bytes")
    const malformed = token({ present: true, length: 10, malformed: "length", value: "LEAKMARKER" }, "unsupported")
    expect(malformed.join(" ")).toContain("(10 bytes")
    expect(JSON.stringify(malformed)).not.toContain("LEAKMARKER")
    expect(() => token({ present: true }, "supported")).toThrow("a secret environment read without its length")
  })

  test.each([
    ["extensions.osc7577-silent", "OSC 7577 program-resume report", "well-formed report (spec example, ST)"],
    ["extensions.osc88-silent", "OSC 88 resume command", "arm with cmd=/bin/true (ST)"],
  ])("%s words the cursor reading the capture stored", (featureId, command, label) => {
    const read = (shown: string, status: "supported" | "unsupported") =>
      evidenceSentences(
        featureId,
        evidenceFacts(
          record(featureId, {
            status,
            assertionType: "buffer_state",
            callback: {
              control: "cursor row 1 col 3",
              readings: [
                { label, shown },
                { label: "second report", shown: "cursor row 1 col 1" },
              ],
            },
            assertions: [
              {
                kind: status === "supported" ? "positive" : "negative",
                expected: "every report leaves cursor row 1 col 1",
                observed: "{}",
              },
            ],
          }),
        ),
      )
    expect(read("cursor row 1 col 1", "supported")).toEqual([
      `Printed two letters, which moved the cursor to row 1 col 3; then sent each ${command} form, 2 reports in all.`,
      "Cursor-position replies showed all reports left the cursor in place.",
    ])
    expect(read("cursor row 1 col 40", "unsupported")[1]).toBe("The cursor moved after 1 of 2 reports.")
  })

  // The full ghostty run fe267bdd stored each silent row's cursor read as a position report; the site build threw
  // "a reply with no declared shape" on it, which the records above (queries: []) never reach.
  test.each(["extensions.osc7577-silent", "extensions.osc88-silent"])(
    "%s shows the cursor position report its run stored",
    (featureId) => {
      expect(replyValue(record(featureId, { status: "supported" }), "\u001b[1;3R")).toHaveProperty("shown")
    },
  )
})

// iTerm2 3.7.10's run 4af0a741 decided OSC 8 from the app's own links, and no page could be built: "no declared reading".
describe("OSC 8 links an app reports itself (#44175)", () => {
  const URI = "https://example.com/osc8-proof"
  const list = (uris: unknown[]) => ({ links: uris.map((uri) => ({ reported: true, uri })) })
  const put = [null, URI, URI, URI, URI, null]
  const read = (callback: unknown, status: "supported" | "unsupported" = "unsupported") =>
    evidenceSentences(
      "extensions.osc8",
      evidenceFacts({
        runId: "4af0a741c53234780dcc57e3bd462e8d",
        featureId: "extensions.osc8",
        subjectKind: "term",
        os: "macos",
        status,
        assertionType: "buffer_state",
        frameKinds: [],
        writes: [],
        queries: [],
        exchangeExtra: {},
        callback,
        assertions: [
          {
            kind: status === "supported" ? "positive" : "negative",
            expected: JSON.stringify(list(put)),
            observed: JSON.stringify(callback),
          },
        ],
      }),
    )[1]

  test("the card says which characters carry the address, and whether it leaked to the ones beside them", () => {
    expect(read(list(put), "supported")).toBe(
      "All 4 characters the link was put on carry its address, and the 2 beside them carry no link.",
    )
    expect(read(list([null, URI, URI, "https://example.com/other", null, URI]))).toBe(
      "Of the 4 characters the link was put on, 2 had its address; of the 2 beside them, 1 had a link.",
    )
  })

  test("a list that is short, or a character without a reading, is refused instead of worded", () => {
    expect(() => read(list(put.slice(0, 5)))).toThrow("does not cover the characters")
    expect(() => read({ links: [...list(put.slice(0, 5)).links, { reported: false, uri: null }] })).toThrow(
      "without an address or none for each character",
    )
  })
})

describe("OSC 7501 program-status rows (#38743)", () => {
  const RUN = "e8221a05f29086c82a14f5a95d06a71a"
  const record = (featureId: string, extra: Partial<StoredEvidence>): StoredEvidence => ({
    runId: RUN,
    featureId,
    subjectKind: "term",
    os: "linux",
    status: "unsupported",
    frameKinds: [],
    writes: [],
    queries: [],
    exchangeExtra: {},
    assertions: [],
    ...extra,
  })

  test("extensions.osc7501-query words detection replies with states and kinds, saying 'all five states' and 'all three kinds' when omitted", () => {
    const querySentences = (reply: string) =>
      evidenceSentences(
        "extensions.osc7501-query",
        evidenceFacts(
          record("extensions.osc7501-query", {
            status: "supported",
            assertionType: "query_reply",
            queries: [{ sequence: "\x1b]7501;?\x1b\\\x1b[c", reason: "reply", match: [reply] }],
          }),
        ),
      )

    expect(querySentences("\x1b]7501;?\x1b\\")).toEqual([
      "The terminal sent back ESC ]7501;? ESC \\ (all five states; all three kinds).",
    ])
    expect(querySentences("\x1b]7501;?:states=working,done,error\x1b\\")).toEqual([
      "The terminal sent back ESC ]7501;?:states=working,done,error ESC \\ (states: working, done, error; all three kinds).",
    ])
    expect(querySentences("\x1b]7501;?:kinds=permission,question\x07")).toEqual([
      "The terminal sent back ESC ]7501;?:kinds=permission,question BEL (all five states; kinds: permission, question).",
    ])
    expect(querySentences("\x1b]7501;?:states=working,done,error:kinds=permission:future=1\x1b\\")).toEqual([
      "The terminal sent back ESC ]7501;?:states=working,done,error:kinds=permission:future=1 ESC \\ (states: working, done, error; kinds: permission).",
    ])
  })

  test("extensions.osc7501-silent words the cursor reading and admits CPR replies through the control shape", () => {
    const read = (shown: string, status: "supported" | "unsupported") =>
      evidenceSentences(
        "extensions.osc7501-silent",
        evidenceFacts(
          record("extensions.osc7501-silent", {
            status,
            assertionType: "buffer_state",
            callback: {
              control: "cursor row 1 col 3",
              readings: [
                { label: "working report (ST)", shown },
                { label: "blocked report (BEL)", shown: "cursor row 1 col 1" },
                { label: "largest-legal report (~3300 bytes, ST)", shown: "cursor row 1 col 1" },
                { label: "over-cap report (>4096 bytes, ST)", shown: "cursor row 1 col 1" },
              ],
            },
            assertions: [
              {
                kind: status === "supported" ? "positive" : "negative",
                expected: "every report leaves cursor row 1 col 1",
                observed: "{}",
              },
            ],
          }),
        ),
      )

    expect(read("cursor row 1 col 1", "supported")).toEqual([
      "Printed two letters, which moved the cursor to row 1 col 3; then sent each OSC 7501 program-status report form, 4 reports in all.",
      "Cursor-position replies showed all reports left the cursor in place.",
    ])
    expect(read("cursor row 1 col 40", "unsupported")[1]).toBe("The cursor moved after 1 of 4 reports.")
    expect(replyValue(record("extensions.osc7501-silent", { status: "supported" }), "\u001b[1;3R")).toHaveProperty(
      "shown",
    )
  })
})

describe("a library colour-reset card keeps its readback (#38799)", () => {
  const VTERM_014 = "bc88db1d-a303-4872-86c5-adbc5fd8fb58"
  const WEZTERM_LIB = "13d0ae95-3484-4ade-b9a0-045583a8941b"
  const RESETS: Array<[string, string, string, string]> = [
    [VTERM_014, "extensions.osc113-reset-pointer-fg", "rgb:ffff/ffff/ffff", "rgb:aaaa/bbbb/cccc"],
    [VTERM_014, "extensions.osc114-reset-pointer-bg", "rgb:0000/0000/0000", "rgb:aaaa/bbbb/cccc"],
    [VTERM_014, "extensions.osc117-reset-highlight-bg", "rgb:ffff/ffff/ffff", "rgb:aaaa/bbbb/cccc"],
    [VTERM_014, "extensions.osc119-reset-highlight-fg", "rgb:0000/0000/0000", "rgb:aaaa/bbbb/cccc"],
    // A palette reply carries its index, OSC 4 ; 0 ; rgb:…
    [VTERM_014, "extensions.osc104-reset-palette", "rgb:0000/0000/0000", "rgb:aaaa/bbbb/cccc"],
    [WEZTERM_LIB, "extensions.osc110-reset-fg", "rgb:b2b2/b2b2/b2b2", "rgb:aaaa/bbbb/cccc"],
  ]

  test.each(RESETS)(
    "run %s: %s publishes the original, changed and restored colour",
    (runId, featureId, original, changed) => {
      const { cell, pre, trace } = card("probes-libs", runId, featureId)
      expect(cell.parserState).toEqual({ original, changed, restored: original })
      expect(pre).toBe(`original: "${original}"\nchanged: "${changed}"\nrestored: "${original}"`)
      // The reply bytes stay private: only the colour value is published.
      for (const window of ["originalRaw", "changedRaw", "restoredRaw"]) expect(trace.bytes).not.toContain(window)
    },
  )

  test("a library read window that is not an OSC colour reply stays private", () => {
    const { cell } = card("probes-libs", VTERM_014, "extensions.osc113-reset-pointer-fg", (raw) =>
      editJson(raw, "extensions.osc113-reset-pointer-fg", (value) => {
        value.originalRaw = "\u001b]13;private marker\u001b\\"
      }),
    )
    expect(cell.parserState).toEqual({ changed: "rgb:aaaa/bbbb/cccc", restored: "rgb:ffff/ffff/ffff" })
  })
})

// #33630: Screen 5.0.3 decides these nine rows from the outer terminal's command record. A decided row with no
// declared reading failed the site build ("no declared reading for this feature", run 2501efdaa246).
describe("rows decided from the outer terminal's command record (#33630)", () => {
  const record = (featureId: string): StoredEvidence => ({
    runId: "2501efdaa24609bc3eef3fef2a33a847",
    featureId,
    subjectKind: "mux",
    os: "linux",
    status: "unsupported",
    assertionType: "buffer_state",
    frameKinds: [],
    writes: ["\x1b]2;tdv-title-0123456789abcdef01234567\x1b\\"],
    queries: [],
    exchangeExtra: {},
    callback: {
      outerCommands: {
        status: "measured",
        targetSent: false,
        detail: {
          nonce: "0123456789abcdef01234567",
          commands: { control: 120 },
          unknown: { count: 1, lines: ["screen_linefeed"] },
        },
      },
    },
    assertions: [{ kind: "negative", expected: "forwarded", observed: "{}" }],
  })
  test.each([
    ["extensions.kitty-graphics", "The Kitty graphics query"],
    ["extensions.osc701-locale", "The OSC 701 locale query"],
    ["extensions.osc702-version", "The OSC 702 version query"],
    ["extensions.osc776-cell-size", "The OSC 776 cell-size query"],
    ["extensions.osc7770-font-size", "The OSC 7770 font-size query"],
    ["sgr.underline-color-indexed", "The SGR 58 indexed underline-colour command"],
    ["sgr.underline-color-rgb", "The SGR 58 RGB underline-colour command"],
    ["sgr.underline.color", "The SGR 58 RGB underline-colour command"],
    ["sgr.underline-color-reset", "The SGR 59 underline-colour reset"],
  ])("%s words the outer log: the command did not reach it, the title change did", (featureId, command) => {
    expect(evidenceSentences(featureId, evidenceFacts(record(featureId)))).toEqual([
      "Read the log of the terminal around the multiplexer to see which commands it got.",
      `${command} did not reach it, but the title change sent after it did.`,
    ])
  })

  // @failure 102 older runs store a count of 0, and their cards would have claimed a control that never showed up.
  test("a 0 is a place in the log of a newer run, but a missing control in an older one", () => {
    const told = (passedOn?: string) => {
      const stored = record("extensions.osc440-audio")
      const outer = (stored.callback as { outerCommands: { passedOn?: string; detail: { commands: object } } })
        .outerCommands
      outer.detail.commands = { control: 0 }
      if (passedOn) outer.passedOn = passedOn
      return evidenceSentences("extensions.osc440-audio", evidenceFacts(stored))[1]
    }
    expect(told("title")).toBe("The OSC 440 command did not reach it, but the text and the title sent after it did.")
    expect(told()).toBe("The OSC 440 command did not reach it.")
  })

  test.each([
    ["title", "the text and the title sent after it did"],
    [
      "title-by-setting",
      "the text and the title sent after it did, with the multiplexer's window_title setting on",
      "herdr",
    ],
    [
      "title-by-setting",
      "the text and the title sent after it did, with the multiplexer's set-titles setting on",
      "tmux",
    ],
    ["nothing", "the text printed after it did"],
  ])("a run that stored '%s' as passed on names that control", (passedOn, rest, subjectId = "herdr") => {
    const stored = { ...record("extensions.osc440-audio"), subjectId }
    ;(stored.callback as { outerCommands: Record<string, unknown> }).outerCommands.passedOn = passedOn
    expect(evidenceSentences("extensions.osc440-audio", evidenceFacts(stored))).toEqual([
      "Read the log of the terminal around the multiplexer to see which commands it got.",
      `The OSC 440 command did not reach it, but ${rest}.`,
    ])
  })

  test("the checksum request is read from the bytes the outer terminal got, never without its controls", () => {
    const bytes = (over: object = {}, detail: object = {}) => {
      const stored = { ...record("editing.decrqcra"), subjectId: "tmux" }
      ;(stored.callback as { outerCommands: object }).outerCommands = {
        targetSent: false,
        passedOn: "title-by-setting",
        findings: { rawBytes: true, directKittyControlVerified: true, titleAfterCommand: true, madeUp: false },
        detail: { exactTargetFound: false, directControl: { commandPresent: true }, ...detail },
        ...over,
      }
      return evidenceSentences("editing.decrqcra", evidenceFacts(stored))
    }
    expect(bytes()).toEqual([
      "Read every byte the outer terminal got.",
      "The checksum request did not reach it, but the title sent after it did, with the multiplexer's set-titles setting on.",
    ])
    expect(bytes({ passedOn: "title" })[1]).toBe(
      "The checksum request did not reach it, but the title sent after it did.",
    )
    for (const [over, detail] of [
      [{ targetSent: true }, {}],
      [{ passedOn: "nothing" }, {}],
      [{ findings: { rawBytes: true, titleAfterCommand: false } }, {}],
      [{}, { exactTargetFound: true }],
      [{}, { directControl: { commandPresent: false } }],
    ] as const) {
      expect(() => bytes(over, detail)).toThrow("without the title behind the command")
    }
  })

  test("cmux's progress No needs every look unchanged and its own command's bar in the same run (run 53030894078)", () => {
    const [start, bar] = ["a", "b"].map((digit) => `sha256:${digit.repeat(64)}`)
    const look = (windowDigest: string, present = false, readable = true) => [
      { windowDigest, socketProgress: { present, readable, value: null } },
    ]
    const callback = {
      ...Object.fromEntries(
        ["baseline", "madeUp", "normal50", "error50", "indeterminate", "cleared"].map((key) => [
          `${key}Looks`,
          look(start!),
        ]),
      ),
      socketControl: { afterSetLooks: look(bar!, true), afterClearLooks: look(start!) },
    }
    const said = (over: object = {}) =>
      evidenceSentences(
        "extensions.osc9-progress",
        evidenceFacts({
          ...record("extensions.osc9-progress"),
          subjectKind: "term",
          subjectId: "cmux",
          assertionType: "screenshot",
          callback: { ...callback, ...over },
        }),
      )
    expect(said()[1]).toBe(
      "Nothing changed and it had none; cmux's own command for it, sent afterwards, did draw a bar in the side bar.",
    )
    for (const over of [
      { socketControl: { afterSetLooks: look(start!, true), afterClearLooks: look(start!) } },
      { error50Looks: look(bar!) },
      { normal50Looks: look(start!, false, false) },
      { clearedLooks: [] },
    ]) {
      expect(() => said(over)).toThrow(/progress looks|unreadable look|no look/)
    }
  })

  test("a held view says what was compared, and only when both rounds fit (run 53033811686)", () => {
    const [held, bottom] = ["a", "b"].map((digit) => `sha256:${digit.repeat(64)}`)
    const round = (phase: string, over: object = {}) => ({ phase, held, bottom, restored: bottom, ...over })
    const said = (phases: readonly object[]) =>
      evidenceSentences(
        "scrollback.viewport-hold-output",
        evidenceFacts({
          ...record("scrollback.viewport-hold-output"),
          subjectKind: "term",
          subjectId: "terminal-app",
          status: "supported",
          assertionType: "screenshot",
          callback: { route: "keys", phases },
        }),
      )[0]
    const words = "Scrolled up to older lines, printed new ones, and compared pictures of the view."
    expect(said([round("ordinary"), round("synchronized")])).toBe(words)
    for (const phases of [
      [round("ordinary")],
      [round("ordinary"), round("synchronized", { held: bottom })],
      [round("ordinary"), round("synchronized", { restored: held })],
    ]) {
      let other: string | undefined
      try {
        other = said(phases)
      } catch {}
      expect(other).not.toBe(words)
    }
  })

  // #34529: such a row without its reading stopped a site build once and gave "Checked the screen after the test." twice.
  test("every test that asks the outer log has a reading for its card", () => {
    const othersDecide = new Set([
      "extensions.osc0-icon-title",
      "extensions.osc1-icon",
      "extensions.osc2-title",
      "extensions.osc11-bg-color",
      "device.xtwinops-22",
      "device.xtwinops-23",
    ])
    const asks = ALL_PROBES.filter((probe) => probe.outerCommands !== undefined && !othersDecide.has(probe.id))
    expect(asks.length).toBeGreaterThan(5)
    const reads = (id: string) =>
      APP_STATE_READS[id]?.some(({ read }) => read === "outer-log" || read === "outer-reverse")
    expect(asks.map(({ id }) => id).filter((id) => !reads(id))).toEqual([])
  })

  test("a missing command is named even when the test had taken pictures first (Screen 5.0.3, run 517fea5382)", () => {
    const stored = { ...record("modes.xtpushcolors"), subjectId: "screen", exchangeExtra: { captures: [] } }
    ;(stored.callback as { outerCommands: Record<string, unknown> }).outerCommands.passedOn = "title"
    expect(evidenceSentences("modes.xtpushcolors", evidenceFacts(stored))[1]).toBe(
      "The command that saves the color did not reach it, but the text and the title sent after it did.",
    )
  })
})

// WezTerm's own record of prompt, input and output, as runs 247 and 248 stored it.
describe("WezTerm's own record of its marks (#34529)", () => {
  const said = (featureId: string, status: string, target: object, detail: object) => {
    const callback = {
      reader: "state",
      status: "measured",
      unknown: { before: '["Input","Input"]', after: '["Input","Input"]' },
      handled: { before: '["Input","Input"]', after: '["Output"]', expected: '["Output"]' },
      target,
      detail: { reader: "wezterm-zones", ...detail },
    }
    const stored = {
      ...{ runId: "r", featureId, subjectKind: "term", subjectId: "wezterm", os: "linux" },
      ...{ status, assertionType: "buffer_state", frameKinds: [], writes: [], queries: [] },
      ...{ exchangeExtra: {}, assertions: [{ kind: "negative", expected: "", observed: "{}" }], callback },
    } as unknown as StoredEvidence
    return evidenceSentences(featureId, evidenceFacts(stored))[1]
  }
  const same = { before: '["Input"]', after: '["Input"]', expected: '["Output"]' }
  const read = { before: '["Output"]', after: '["Prompt"]', expected: '["Prompt"]' }

  test("says what one mark did", () => {
    expect(said("extensions.osc133-a", "supported", read, {})).toBe(
      "It changed at the mark both times; a made-up mark changed nothing.",
    )
    expect(said("extensions.osc133-d", "unsupported", same, {})).toBe(
      "The mark changed nothing either time; the mark for the output did.",
    )
  })

  test("names which marks of the set it reads, and stops at an undecided one", () => {
    const outcomes = { a: "yes", b: "yes", c: "yes", d: "no" }
    expect(said("extensions.semantic-prompts", "unsupported", same, { outcomes })).toBe(
      "It changed at the marks A, B and C, but not at D.",
    )
    expect(() =>
      said("extensions.semantic-prompts", "unsupported", same, { outcomes: { ...outcomes, b: "open" } }),
    ).toThrow("an undecided one")
  })
})

// Terminal.app, run 53025383380: the app's own Copy worked, OSC 5522 changed nothing and brought no answer.
test("a clipboard the command didn't change says it still held our first text (#34529)", () => {
  const stored = (over: object = {}) =>
    ({
      ...{ runId: "r", featureId: "extensions.osc5522-clipboard", subjectKind: "term", subjectId: "terminal-app" },
      ...{ os: "macos", status: "unsupported", assertionType: "clipboard", frameKinds: [], writes: [], queries: [] },
      ...{ exchangeExtra: {}, assertions: [{ kind: "negative", expected: "", observed: "" }] },
      callback: {
        ...{ controlCopyWorked: true, clipboardMatchesControl: true, clipboardMatchesWrite: false, da1Answered: true },
        ...over,
      },
    }) as unknown as StoredEvidence
  expect(evidenceSentences("extensions.osc5522-clipboard", evidenceFacts(stored()))).toEqual([
    "Read the clipboard after the command.",
    "It still held the text our test had put there before.",
  ])
  expect(() => evidenceFacts(stored({ clipboardMatchesControl: false }))).toThrow("wasn't still there")
})

// The answers of Ghostty 1.4.0's own parser, as native/ghostty-osc-parser prints them.
describe("Ghostty's own parser (#34529)", () => {
  const unknown = (payload: string) => {
    const ending = { tag: "unknown", truncated: false, content: payload }
    return { payload, st: ending, bel: ending }
  }
  const known = {
    st: { tag: "change_window_title", truncated: false },
    bel: { tag: "change_window_title", truncated: false },
  }
  const stored = (over: Record<string, unknown> = {}) =>
    ({
      ...{ runId: "r", featureId: "extensions.osc440-audio", subjectKind: "term", subjectId: "ghostty", os: "linux" },
      ...{ status: "unsupported", assertionType: "buffer_state", frameKinds: [], writes: [], queries: [] },
      ...{ exchangeExtra: {}, assertions: [{ kind: "negative", expected: "", observed: "{}" }] },
      callback: {
        unknownMaxBytes: 1024,
        controls: { osc2: known, osc8: known, madeUp7999: unknown("7999;terminfo-control") },
        commands: { "440;bell.wav": unknown("440;bell.wav") },
        ...over,
      },
    }) as unknown as StoredEvidence

  test("says what the parser calls the command", () => {
    expect(evidenceSentences("extensions.osc440-audio", evidenceFacts(stored()))).toEqual([
      "Asked Ghostty's own parser, built from the same source, because the app drops unknown commands without a word.",
      "It doesn't recognize ESC ]440;bell.wav BEL, just like a made-up command; it does recognize the title command.",
    ])
  })

  test("stops where the parser doesn't prove it", () => {
    for (const over of [
      { commands: {} },
      { commands: { "440;bell.wav": known } },
      { commands: { "440;bell.wav": unknown("440;bell") } },
      { controls: { osc2: unknown("2;x"), osc8: known, madeUp7999: unknown("7999;terminfo-control") } },
      { controls: { osc2: known, osc8: known, madeUp7999: known } },
    ]) {
      expect(() => evidenceFacts(stored(over))).toThrow(/doesn't prove the command unknown/)
    }
  })
})

// Shapes as in the GitHub runs 53019383810 (Terminal) and 53020962285 (iTerm2).
describe("the mouse pointer's shape on the Mac (#34529)", () => {
  const shape = (letter: string) => ({ readable: true, imageDigest: `sha256:${letter.repeat(64)}` })
  const stored = (
    status: "supported" | "unsupported",
    cross: string,
    pointer: string,
    over: Record<string, unknown> = {},
  ) =>
    ({
      ...{ runId: "r", featureId: "extensions.osc22-pointer", subjectKind: "term", subjectId: "iterm2", os: "macos" },
      ...{ status, assertionType: "buffer_state", frameKinds: [], writes: [], queries: [], exchangeExtra: {} },
      assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "", observed: "{}" }],
      callback: {
        reader: "darwin-nscursor-currentSystem",
        ...Object.fromEntries(
          ["baseline1", "baseline2", "unknownName", "restored1", "restored2"].map((k) => [k, shape("a")]),
        ),
        ...{ preControl: shape("b"), postControl: shape("b"), crosshair1: shape(cross), crosshair2: shape(cross) },
        ...{ pointer1: shape(pointer), ...over },
      },
    }) as unknown as StoredEvidence
  const second = (evidence: StoredEvidence) => evidenceSentences("extensions.osc22-pointer", evidenceFacts(evidence))[1]

  test("says which name worked, and that the made-up one didn't", () => {
    expect(second(stored("supported", "c", "a"))).toBe(
      "The name “crosshair” gave a new shape, and the reset brought the first one back; the made-up name changed nothing.",
    )
    expect(second(stored("supported", "c", "d", { restoredBy: "text" }))).toBe(
      "Both names gave a new shape, and the name “text” brought the first one back; the made-up name changed nothing.",
    )
    expect(second(stored("unsupported", "a", "a"))).toBe(
      "It stayed the same each time, though it did change where the app itself uses another shape.",
    )
  })

  test("stops where a control or a reading is missing", () => {
    for (const evidence of [
      stored("supported", "a", "a"),
      stored("supported", "b", "a"),
      stored("unsupported", "c", "a"),
      stored("supported", "c", "a", { unknownName: shape("c") }),
      stored("supported", "c", "a", { postControl: shape("a") }),
      stored("unsupported", "a", "a", { crosshair2: { readable: false, imageDigest: null } }),
    ]) {
      expect(() => evidenceFacts(evidence)).toThrow(/pointer shape/)
    }
  })
})

describe("xterm's own trace (#34529)", () => {
  const both = (verdict: string) => ({ st: verdict, bel: verdict })
  const stored = (over: Record<string, unknown> = {}) =>
    ({
      ...{ runId: "r", featureId: "extensions.osc8", subjectKind: "term", subjectId: "xterm", os: "linux" },
      ...{ status: "unsupported", assertionType: "buffer_state", frameKinds: [], writes: [], queries: [] },
      ...{ exchangeExtra: {}, assertions: [{ kind: "negative", expected: "", observed: "{}" }] },
      callback: {
        traceSha256: "a".repeat(64),
        controls: { osc2: both("known"), madeUp7999: both("unrecognized") },
        commands: { "8;;": both("unrecognized") },
        ...over,
      },
    }) as unknown as StoredEvidence

  test("says what the trace calls the command", () => {
    expect(evidenceSentences("extensions.osc8", evidenceFacts(stored()))).toEqual([
      "Built xterm from the same source with its trace option on, and read the log it writes then.",
      "It calls ESC ]8;; BEL an unrecognized code, just like a made-up command; it does recognize the title command.",
    ])
  })

  const bare = {
    commands: { "555": both("found-no-data") },
    controls: {
      ...{ osc2: both("known"), madeUp7999: both("unrecognized"), bareMadeUp7999: both("found-no-data") },
      ...{ bareKnown4: both("found-no-data"), osc555WithText: both("unrecognized") },
    },
  }

  test("a command without text is asked with one too (OSC 555, runs 34529-watching-262 to 264)", () => {
    expect(evidenceSentences("extensions.osc555-flash", evidenceFacts(stored(bare)))[1]).toBe(
      "It drops ESC ]555 BEL for having no text, and calls its number an unrecognized code when it has some, just like a made-up command; it does recognize the title command.",
    )
  })

  test("stops where the trace doesn't prove it", () => {
    for (const over of [
      { ...bare, controls: { ...bare.controls, osc555WithText: both("known") } },
      { ...bare, controls: { ...bare.controls, bareMadeUp7999: both("unrecognized") } },
      { ...bare, commands: { "9;4;1;50": both("found-no-data") } },
      { commands: {} },
      { commands: { "8;;": { st: "unrecognized" } } },
      { controls: { osc2: both("unrecognized"), madeUp7999: both("unrecognized") } },
      { controls: { osc2: both("known"), madeUp7999: both("known") } },
    ]) {
      expect(() => evidenceFacts(stored(over))).toThrow(/doesn't prove the command unknown/)
    }
  })
})

// #33630: Screen's reverse video words its card from the outer record's findings and the row's own pixel outcome.
describe("Screen reverse video read from the outer record (#33630)", () => {
  const record = (findings: Record<string, boolean>, pixels: "supported" | "unsupported"): StoredEvidence => ({
    runId: "ea09a78d22940000000000000000000a",
    featureId: "modes.reverse-video",
    subjectKind: "mux",
    os: "linux",
    status: pixels,
    assertionType: "buffer_state",
    frameKinds: [],
    writes: [],
    queries: [],
    exchangeExtra: {},
    callback: { outerCommands: { status: "measured", targetSent: findings.held, findings }, pixels },
    assertions: [{ kind: pixels === "supported" ? "positive" : "negative", expected: "reverse video", observed: "{}" }],
  })
  const base = { held: false, blankReversed: false, drawnOnly: false, restored: true, lateSet: false }
  test("a late pass-on with unchanged pixels names it", () => {
    expect(
      evidenceSentences("modes.reverse-video", evidenceFacts(record({ ...base, lateSet: true }, "unsupported"))),
    ).toEqual([
      "Read the log of the terminal around the multiplexer to see which commands it got, and the colours of eight blank cells.",
      "The multiplexer passed ESC[?5h on only after the next control, so not while the screen was read; the blank cells read unchanged, and ESC[?5l restored the original colours.",
    ])
  })
  test("a held mode with reversed pixels names the pass-on route", () => {
    expect(
      evidenceSentences("modes.reverse-video", evidenceFacts(record({ ...base, held: true }, "supported")))[1],
    ).toBe(
      "The multiplexer passed ESC[?5h on to it; the blank cells read reversed, and ESC[?5l restored the original colours.",
    )
  })
  test("where nothing was reversed, says the blank cells kept their colors and omits restoring (#34529 Piece 82.3)", () => {
    expect(evidenceSentences("modes.reverse-video", evidenceFacts(record(base, "unsupported")))[1]).toBe(
      "The multiplexer neither passed the command on nor redrew the screen reversed; the blank cells kept their colors.",
    )
  })
  test("a record without the pixel outcome fails the build by name", () => {
    const stored = record(base, "unsupported")
    stored.callback = { outerCommands: { status: "measured", targetSent: false, findings: base } }
    expect(() => evidenceFacts(stored)).toThrow(
      /reverse-video outer read without its findings and the pixel outcome|no declared reading/,
    )
  })
})

// #42631: the consumer-selection parity speedup (603c72065 / a4876105f) stopped rebuilding every stored trace twice in
// one test run by memoizing traceMemo. Prove directly that rebuilding a real stored run's trace twice from scratch
// (without traceMemo, across app pixels, app text-snapshots, headless lib, and mux) yields identical trace bytes,
// digest, and capture map, that memoization matches a fresh rebuild, and that uncached PNG cropping is deterministic.
describe("rebuilding a trace twice gives identical bytes (#42631)", () => {
  function storedRunForTrace(dir: string, runId: string, options?: { memoize?: boolean }) {
    const runPath = RUNS.find((file) => file.startsWith(join(CONTENT, dir)) && file.endsWith(`-${runId}.json`))
    if (!runPath) throw new Error(`no stored run ${runId} in content/${dir}`)
    const bytes = readStoredRunText(runPath, CONTENT)
    const raw = JSON.parse(bytes) as RawRecord
    let rawReads = 0
    const readArtifact = createArtifactReader(CONTENT, runPath, "screenshot")
    const readTextArtifact = createArtifactReader(CONTENT, runPath, "text-snapshot")
    const version = {
      schemaVersion: 4,
      source: raw.source,
      runId: raw.runId,
      sha256: hash(bytes),
      subject: raw.subject,
      measuredAt: raw.measuredAt,
      sourceRevision: raw.sourceRevision,
      results: raw.results,
      readRaw: () => {
        rawReads += 1
        return runTraceFacts(raw)
      },
      readArtifact,
      readTextArtifact,
      ...(options?.memoize ? { traceMemo: {} } : {}),
    } as unknown as CurrentSelectedVersion
    return { raw, version, readArtifact, rawReads: () => rawReads }
  }

  test.each([
    ["app with pixel captures", "probes-apps", KITTY, true],
    ["app with text-cell and pixel captures", "probes-apps", TERMINAL_APP, true],
    ["headless library", "probes-libs", ALACRITTY_LIB, false],
    ["multiplexer with outer/history and pixel captures", "probes-mux", "0e8cba22ab70bee4199764afc304b87a", true],
  ] as const)(
    "%s (%s %s): two independent un-memoized rebuilds emit identical bytes",
    (_label, dir, runId, hasCaptures) => {
      const firstInput = storedRunForTrace(dir, runId)
      const secondInput = storedRunForTrace(dir, runId)
      const first = currentTrace(firstInput.version)
      const second = currentTrace(secondInput.version)
      expect(first).toBeDefined()
      expect(second).toBeDefined()
      expect(firstInput.rawReads()).toBe(1)
      expect(secondInput.rawReads()).toBe(1)
      expect(second).not.toBe(first)
      expect(second!.document).not.toBe(first!.document)
      expect(second!.bytes).toBe(first!.bytes)
      expect(second!.sha256).toBe(first!.sha256)
      expect(second!.url).toBe(first!.url)
      expect(hash(first!.bytes)).toBe(first!.sha256)
      expect([...second!.captures.entries()]).toEqual([...first!.captures.entries()])
      if (hasCaptures) expect(first!.captures.size).toBeGreaterThan(0)
    },
  )

  test("memoized trace matches a fresh un-memoized rebuild, and cold PNG cropping is byte-deterministic", () => {
    const memoizedInput = storedRunForTrace("probes-apps", KITTY, { memoize: true })
    const memoFirst = currentTrace(memoizedInput.version)
    const memoSecond = currentTrace(memoizedInput.version)
    expect(memoFirst).toBeDefined()
    expect(memoSecond).toBe(memoFirst)
    expect(memoizedInput.rawReads()).toBe(1)

    const freshInput = storedRunForTrace("probes-apps", KITTY)
    const fresh = currentTrace(freshInput.version)
    expect(fresh).toBeDefined()
    expect(fresh).not.toBe(memoFirst)
    expect(fresh!.bytes).toBe(memoFirst!.bytes)
    expect(fresh!.sha256).toBe(memoFirst!.sha256)
    expect(fresh!.url).toBe(memoFirst!.url)
    expect([...fresh!.captures.entries()]).toEqual([...memoFirst!.captures.entries()])

    // Bypass cachedCropPng's disk cache so PNG decode -> crop -> deflate encoding is proven deterministic twice.
    const pixelResult = freshInput.raw.results.find((entry) => entry.featureId === "sgr.overline") as
      | {
          frames?: Array<{
            kind?: string
            role?: string
            ref: string
            regionRectangle?: { x: number; y: number; width: number; height: number }
            cellCrop?: {
              origin: { x: number; y: number }
              cell: { width: number; height: number }
              grid: { columns: number; rows: number }
            }
          }>
        }
      | undefined
    const target = pixelResult?.frames?.find(
      (frame) => frame.kind === "pixels" && frame.role === "target" && frame.regionRectangle && frame.cellCrop?.grid,
    )
    if (!target?.regionRectangle || !target.cellCrop?.grid) {
      throw new Error(`Missing calibrated pixel target frame for sgr.overline in ${KITTY}`)
    }
    const rawPng = freshInput.readArtifact(target.ref)
    const gridCrop = {
      origin: target.cellCrop.origin,
      cell: target.cellCrop.cell,
      grid: target.cellCrop.grid,
    }
    const cellCropA = cropReadCellsFromDecoded(decodePngBytes(rawPng), target.regionRectangle, gridCrop)
    const cellCropB = cropReadCellsFromDecoded(decodePngBytes(rawPng), target.regionRectangle, gridCrop)
    expect(cellCropB.sha256).toBe(cellCropA.sha256)
    expect(Buffer.compare(cellCropB.png, cellCropA.png)).toBe(0)

    const fullCropA = cropTerminalGridFromDecoded(decodePngBytes(rawPng), gridCrop)
    const fullCropB = cropTerminalGridFromDecoded(decodePngBytes(rawPng), gridCrop)
    expect(fullCropB.sha256).toBe(fullCropA.sha256)
    expect(Buffer.compare(fullCropB.png, fullCropA.png)).toBe(0)
  })
})

describe("the trace reader refuses an unreadable measuredAt by name (#45464, @cto b61d1222)", () => {
  test("names the document instead of serving undated evidence", () => {
    const { version } = storedRun("probes-apps", KITTY)
    const trace = currentTrace(version)
    if (!trace) throw new Error("no trace")
    const parsed = structuredClone(trace.document) as unknown as { measuredAt: string }
    parsed.measuredAt = "not-a-date"
    expect(() =>
      readCellTrace(parsed, {
        schemaVersion: 4,
        runId: trace.document.runId,
        runSha256: trace.document.runSha256,
        path: `probes-apps/${KITTY}.json`,
        featureId: Object.keys(trace.document.featureResults)[0]!,
        expectedSha256: trace.sha256,
        actualSha256: hash(trace.bytes),
      }),
    ).toThrow(/probes-apps\/865b253b5b4e5c2db50ca74ede4d9c45\.json records an unparsable measuredAt "not-a-date"/)
  })
})

test("a flash that wasn't seen says how soon the first picture was taken (#45888)", () => {
  // Windows Console 10.0.26100.34029: 37 ms. "Checked the screen after the test" read as if we had looked too late.
  const record = (callback: unknown): StoredEvidence => ({
    runId: "713f41901c50bccf6d87fd715fc80545",
    featureId: "extensions.osc555-flash",
    subjectKind: "term",
    os: "windows",
    status: "unsupported",
    assertionType: "screenshot",
    frameKinds: ["pixels"],
    writes: [],
    queries: [],
    exchangeExtra: {},
    callback,
    assertions: [{ kind: "negative", expected: "OSC 555 changes more than half the window pixels", observed: "{}" }],
  })
  const words = (callback: unknown) => evidenceSentences("extensions.osc555-flash", evidenceFacts(record(callback)))
  expect(words({ tolerance: 0, firstSampleMs: 37, changedFraction: 0, restoreMs: null })).toEqual([
    "Took pictures for two seconds after the command, the first one 37 ms after it.",
    "None of them showed a flash.",
  ])
  expect(words({ tolerance: 0 })).toEqual(["Checked the screen after the test."])
})

describe("the OSC 5 bold-colour row words its same-run frames", () => {
  const digest = (hex: string) => `sha256:${hex.repeat(64)}`
  const frames = {
    bold: digest("a"),
    plain: digest("b"),
    madeUp: digest("c"),
    target: digest("d"),
    after: digest("b"),
    restored: digest("a"),
  }
  const record = (status: "supported" | "unsupported", samples: Record<string, string>): StoredEvidence => ({
    runId: "e8221a05f29086c82a14f5a95d06a71a",
    featureId: "extensions.osc5-special-color",
    subjectKind: "term",
    os: "linux",
    status,
    assertionType: "screenshot",
    frameKinds: ["pixels"],
    writes: [],
    queries: [],
    exchangeExtra: {},
    callback: { stability: "stable", samples },
    assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "OSC 5;0 set", observed: "{}" }],
  })
  const words = (status: "supported" | "unsupported", samples: Record<string, string>) =>
    evidenceSentences("extensions.osc5-special-color", evidenceFacts(record(status, samples)))

  test("a set that paints the bold sample puts the controls in the method sentence and the plain result on the card", () => {
    expect(words("supported", frames)).toEqual([
      "Compared the bold sample on the screen before and after the command, with plain text and a made-up command as controls.",
      "The bold text kept its color after the command.",
    ])
  })

  test("a set that leaves the bold sample at its default names the default colour", () => {
    expect(words("unsupported", { ...frames, target: frames.bold })[1]).toBe(
      "The bold text kept its default color after the command.",
    )
  })

  test("a set that repaints plain text too says so", () => {
    expect(words("unsupported", { ...frames, after: frames.target })[1]).toBe(
      "The command changed the color of normal text too.",
    )
  })

  test("a reset that did not restore the default frame joins the method sentence", () => {
    expect(words("supported", { ...frames, restored: frames.target })[0]).toBe(
      "Compared the bold sample on the screen before and after the command, with plain text and a made-up command as controls; the reset afterwards did not restore its default frame.",
    )
  })
})

test("the app icon/title card gets its stored read, and only that shape (#45920, @cpo/term 387de2fc)", () => {
  // wezterm d841b1c5: the title became the payload, the icon was read before and is null after. The card's rule reads
  // this from the trace's assertion, so the trace must publish it — a shape declared per feature, not the whole record.
  const read = card("probes-apps", "d841b1c515c5691bdef335fbc0194a2f", "extensions.osc0-icon-title")
  const stored = read.cell.assertions[0]
  expect(stored?.expected).toBe("OSC 0 set the window title but cleared the icon label")
  expect(stored?.observed, "the trace withholds the icon/title read the card needs").toBeDefined()
  expect(JSON.parse(stored!.observed!)).toEqual({
    titleA: "control-icon-title-a-74b30b89",
    iconBefore: "control-icon-name-b-74b30b89",
    titleAfter: "icon-name-b-74b30b89",
    iconAfter: null,
    payloadB: "icon-name-b-74b30b89",
  })
  // The other stored forms of this feature say nothing the card reads, so they stay unpublished.
  const shape = OBSERVED_SHAPES["extensions.osc0-icon-title"]!
  expect(shape).toBeTypeOf("function")
  expect(shape(JSON.stringify({ evidence: { sequence: "x" }, unhandled: { control: "C" } }))).toBe(false)
  expect(
    shape(
      JSON.stringify({
        before: { icon: "", title: "" },
        controls: { icon: "a", title: "b" },
        controlled: { icon: "a", title: "b" },
        requested: "x",
      }),
    ),
  ).toBe(false)
  expect(shape(JSON.stringify({ before: "bun", controls: ["a"], readings: ["a"], restored: "" }))).toBe(false)
  expect(shape(JSON.stringify({ titleA: "a", iconBefore: "a", titleAfter: "a", iconAfter: 1, payloadB: "a" }))).toBe(
    false,
  )
  expect(shape("not json")).toBe(false)
  expect(shape("{bad")).toBe(false)
})

test("a click card gets the click its own run injected, and only that record (#45920, @cpo/term repairs-1225-3 E7)", () => {
  // alacritty 62324a80: the test pressed the OS-level click at column 45, row 15 and the prompt answered nothing. The
  // card's Expected is that click and its Actual says no report came, so the trace must publish this record — the
  // shape is declared per feature, and the whole record is only published when it is this one.
  const click = card("probes-apps", "62324a801858d32e73b525cb55f0f079", "input.kitty-click-events")
  const stored = click.cell.assertions[0]
  expect(stored?.observed, "the trace withholds the click the card needs").toBeDefined()
  expect(JSON.parse(stored!.observed!)).toEqual({
    marker: "OSC 133;A;click_events=1",
    control: "\u001b[<0;45;15M",
    pointer: { x: 45, y: 15 },
    unmarked: "a",
    negativeControl: null,
    read: "a",
    report: null,
  })
  // x10-mouse stores the same click with no pointer object and the mode it was made under.
  const x10 = card("probes-apps", "62324a801858d32e73b525cb55f0f079", "input.x10-mouse")
  expect(JSON.parse(x10.cell.assertions[0]!.observed!)).toEqual({
    mode: "9",
    control: "\u001b[<0;45;15M",
    read: "a",
    report: null,
  })
  const shape = OBSERVED_SHAPES["input.kitty-click-events"]!
  expect(shape).toBeTypeOf("function")
  // A stored read window, a control that is not a click, a report of reply bytes we did not ask for, and a report
  // that is not a short printable mouse report all stay unpublished.
  expect(shape(JSON.stringify({ control: "\u001b[<0;45;15M", rawReply: "x" }))).toBe(false)
  expect(shape(JSON.stringify({ control: "hello", report: null }))).toBe(false)
  expect(shape(JSON.stringify({ control: "\u001b[<0;45;15M", report: "x".repeat(40) }))).toBe(false)
  expect(shape(JSON.stringify({ control: "\u001b[<0;45;15M", report: "\u001b]52;c;c2VjcmV0\u0007" }))).toBe(false)
  expect(shape(JSON.stringify({ control: "\u001b[<0;45;15M", pointer: { x: 4.5, y: 15 } }))).toBe(false)
  expect(shape(JSON.stringify({ control: "\u001b[<0;45;15M", report: "\u001b[M M/" }))).toBe(true)
  expect(shape("not json")).toBe(false)
})

test("the CSI u card gets the command that brought the answer, and only that record (#45888, #48560)", () => {
  // @cto 48e073eb point 2: the result stores which command brought the answer — Kitty's or xterm's — and the card
  // reads it from the trace's assertion, so the trace must publish it for a live terminal.
  const shape = OBSERVED_SHAPES["input.csi-u"]!
  expect(shape).toBeTypeOf("function")
  expect(shape(JSON.stringify({ command: "Kitty's", key: "ctrl+i", control: "a", report: "\u001b[105;5u" }))).toBe(true)
  expect(
    shape(
      JSON.stringify({
        command: "xterm's",
        key: "ctrl+i",
        control: "a",
        report: "\u001b[105;5u",
        kittyReport: "\t",
      }),
    ),
  ).toBe(true)
  expect(shape(JSON.stringify({ command: null, key: "ctrl+i", control: "a", report: null, other: "i" }))).toBe(true)
  // A command nobody named, a read window, and the old flags query stay unpublished.
  expect(shape(JSON.stringify({ command: "someone's", key: "ctrl+i", control: "a", report: "x" }))).toBe(false)
  const flagOne = OBSERVED_SHAPES["extensions.kitty-keyboard.disambiguate"]!
  const escape = { flags: 1, key: "Escape", control: "a", before: "\u001b", report: "\u001b[27u" }
  expect(flagOne(JSON.stringify(escape))).toBe(true)
  expect(flagOne(JSON.stringify({ ...escape, before: 1 }))).toBe(false)
  expect(shape(JSON.stringify({ command: "xterm's", key: "ctrl+i", control: "a", report: "x", rawReply: "x" }))).toBe(
    false,
  )
  expect(shape("flags=1")).toBe(false)
  expect(shape("not json")).toBe(false)
})

// @failure a sound result stops the build or claims a notification; one without its bells passes as measured (#34529).
describe("what macOS says is playing", () => {
  const said = (heard: Readonly<Record<string, boolean>>) => {
    const steps = ["bellStart", "unknown7999", "target440Bell", "target440System", "bellEnd"]
    const callback = Object.fromEntries(steps.map((step) => [step, { anyRunningSomewhere: heard[step] === true }]))
    const featureId = "extensions.osc440-audio"
    const stored = { featureId, assertionType: "notification", callback, assertions: [] } as unknown as StoredEvidence
    return evidenceSentences(featureId, evidenceFacts(stored)).at(-1)
  }
  const bells = { bellStart: true, bellEnd: true }

  test("either sound file counts; silence after both is a No beside two heard bells", () => {
    expect(said({ ...bells, target440System: true })).toBe(
      "A sound played after OSC 440, as after both bells; the made-up command stayed silent.",
    )
    expect(said(bells)).toBe("Both bells played, but OSC 440 stayed silent both times.")
  })

  test("refuses a record without both bells or with a sound after the made-up command", () => {
    expect(() => said({ bellStart: true })).toThrow("without both bells")
    expect(() => said({ ...bells, unknown7999: true })).toThrow("the silent made-up command")
  })
})

// @failure cmux's notification results stop the build, or a card says "the desktop" where the app's own list was read (#34529).
describe("cmux's own list of notifications", () => {
  const step = (nonce: string, arrived: boolean) => ({
    sequence: `\x1b]${nonce}\x07`,
    nonce,
    matchedEntry: arrived ? { id: "1" } : null,
  })
  const record = (arrived: Readonly<Record<string, boolean>>) => ({
    channel: "terminal-only",
    requiredWaitMs: 2000,
    order: ["7999", "99", "99-doc-3part", "777"],
    steps: Object.fromEntries(
      ["7999", "99", "99-doc-3part", "777"].map((key) => [key, step(`text-${key}`, arrived[key] === true)]),
    ),
  })
  const said = (featureId: string, callback: unknown) =>
    evidenceSentences(
      featureId,
      evidenceFacts({
        featureId,
        assertionType: "notification",
        callback,
        assertions: [],
      } as unknown as StoredEvidence),
    ).join(" ")

  test("names the text that arrived, in whichever form it did", () => {
    expect(said("extensions.osc99-kitty-notify", record({ "99-doc-3part": true }))).toBe(
      'Sent a desktop notification with the text "text-99-doc-3part". The app added it to its own list of notifications within 2000 ms.',
    )
  })

  test("the second try of a form counts like the first", () => {
    const once = record({})
    const retry = { sequence: "\x1b]again\x07", nonce: "text-again", matchedEntry: { id: "2" } }
    const callback = { ...once, steps: { ...once.steps, "99": { ...once.steps["99"], retry } } }
    expect(said("extensions.osc99-kitty-notify", callback)).toContain('the text "text-again". The app added it')
  })

  test("names how many forms stayed silent when each was tried twice (cmux 0.65.2, run 53016075450)", () => {
    const once = record({ "777": true })
    const twice = (key: string) => ({ ...step(`text-${key}`, false), retry: step(`again-${key}`, false) })
    const steps = { ...once.steps, "99": twice("99"), "99-doc-3part": twice("99-doc-3part") }
    expect(said("extensions.osc99-kitty-notify", { ...once, steps })).toBe(
      "Sent a desktop notification in 2 forms, twice each, the first with the text \"text-99\". The app's own list of notifications didn't show any of them within 2000 ms.",
    )
  })

  test("a text that never arrived reads as such, and another command's arrival changes nothing", () => {
    expect(said("extensions.osc99-kitty-notify", record({ "777": true }))).toBe(
      "Sent a desktop notification with the text \"text-99\". The app's own list of notifications didn't show it within 2000 ms.",
    )
  })
})
