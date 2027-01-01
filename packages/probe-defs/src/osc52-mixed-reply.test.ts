/**
 * @failure xterm answers the DA1 sentinel while it is still fetching the clipboard, so its OSC 52 reply arrives with
 *   that DA1 answer inside it. The read took the reply for silence and recorded Unsupported under a profile that
 *   allows the read (#44175 row 14, xterm 414, run 5017266daaf10331b507c9ded85ed63b). The same check called any
 *   reply that started and could not be read "no reply".
 * @level l1
 * @consumer the app arms of extensions.osc52-read and extensions.osc52-clipboard, with and without a multiplexer
 * @testonly none
 */
import { expect, test } from "vitest"
import { recordExecutedProbe } from "./helpers.ts"
import { ALL_PROBES } from "./index.ts"
import type { ProbeCallbackResult, TerminalQueryOutcome, TermProbeSource } from "./types.ts"

// Copied from the stored run: xterm's DA1 answer, the read profile, and each test's own text and reply bytes.
const DA1 = "\x1b[?64;1;2;6;9;15;16;17;18;21;22;28;29c"
const ALLOW = {
  profile: "allow",
  setting: "xterm -xrm *disallowedWindowOps: GetChecksum,GetIconTitle,GetWinTitle,SetXprop",
}
const STORED = {
  "extensions.osc52-read": {
    uuids: ["a755a02f-c6c4-44fa-b281-63df1c2b2e47"],
    raw: `\x1b]52;c;${DA1}dGVybWluZm8tb3NjNTItYTc1NWEwMmYtYzZjNC00NGZhLWIyODEtNjNkZjFjMmIyZTQ3\x07`,
    atMs: 7,
  },
  "extensions.osc52-clipboard": {
    uuids: ["bd2401ca-eea8-45d7-8fb6-a17cc80f0601", "a1e2fe44-f508-45d1-b5ad-b7bede6bd5a3"],
    raw: `\x1b]52;c;${DA1}dGVybWluZm8tb3NjNTItYTFlMmZlNDQtZjUwOC00NWQxLWI1YWQtYjdiZWRlNmJkNWEz\x07`,
    atMs: 0,
  },
} as const
type Row = keyof typeof STORED

/** What the terminal sends back for a clipboard read, given the text the clipboard holds. */
type Answer = (encoded: string) => string
const AROUND_DA1: Answer = (encoded) => `\x1b]52;c;${DA1}${encoded}\x07`

/**
 * A pretend terminal with a real clipboard: an OSC 52 write sets it, the run's own independent write sets it, and a
 * read answers from it in the given form. The shared reader's outcome is rebuilt as it reports such a read: a
 * complete plain frame is a reply, a DA1 answer without one is a sentinel outcome with no match.
 */
function terminal(row: Row, answer: Answer, mux?: "screen" | "tmux", insideMultiplexer = mux !== undefined) {
  let clock = 0
  let clipboard = "run sentinel"
  const uuids: string[] = [...STORED[row].uuids]
  const replies: TerminalQueryOutcome[] = []
  const source = {
    rows: 24,
    cols: 80,
    ...(mux && { mux }),
    ...(insideMultiplexer && { insideMultiplexer: true }),
    now: () => (clock += 5),
    randomUUID: () => {
      const next = uuids.shift()
      if (next === undefined) throw new Error("fixture: the stored run drew no further text")
      return next
    },
    write(bytes: string) {
      const own = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(bytes)
      if (own) clipboard = atob(own[1]!)
    },
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    withClipboardFixture: async (work: Parameters<NonNullable<TermProbeSource["withClipboardFixture"]>>[0]) =>
      work({
        baseline: "run sentinel",
        writeDeadlineMs: 30,
        writePollMs: 1,
        readProfile: ALLOW,
        ...(mux === "tmux" && { tmuxSetClipboard: "external" }),
        readText: async () => clipboard,
        writeText: async (text: string) => {
          clipboard = text
        },
      }),
    queryWithSentinelOutcome: async (_sequence: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const raw = answer(btoa(clipboard))
      const found = pattern.exec(raw)
      // The collector keeps the marker's timing when its answer came before the reply, or alone.
      const marker = { sentinel: { atMs: STORED[row].atMs, graceMs: 250 } }
      const outcome: TerminalQueryOutcome = found
        ? { raw, rawBase64: btoa(raw), match: [...found], reason: "reply", ...(raw.startsWith(DA1) && marker) }
        : raw.includes(DA1)
          ? {
              raw,
              rawBase64: btoa(raw),
              match: null,
              reason: "sentinel",
              ...marker,
            }
          : { raw, rawBase64: btoa(raw), match: null, reason: "timeout" }
      replies.push(outcome)
      return outcome
    },
  }
  return { source: source as unknown as TermProbeSource, replies }
}

const attempt = { scope: "probe", startedAt: "2026-12-24T00:12:35.427Z" } as const

/** What the collector records for a callback result: its status and its reason. */
function record(featureId: string, callback: ProbeCallbackResult) {
  return recordExecutedProbe({
    featureId,
    attempt,
    rawReplyRef: featureId,
    ...(callback.observation && { observation: { ...callback.observation, featureId, rawReplyRef: featureId } }),
    tests: callback.tests,
    assertions: (callback.assertions ?? []).map((assertion) => ({ ...assertion, featureId, rawReplyRef: featureId })),
  })
}

async function run(row: Row, answer: Answer, mux?: "screen" | "tmux", insideMultiplexer?: boolean) {
  const definition = ALL_PROBES.find((entry) => entry.id === row)
  if (!definition?.term) throw new Error(`${row} has no app arm`)
  const { source, replies } = terminal(row, answer, mux, insideMultiplexer)
  const result = await definition.term(source)
  const stored = record(row, result)
  return { result, replies, recorded: stored.status, reason: stored.reason }
}

const ROWS: Row[] = ["extensions.osc52-read", "extensions.osc52-clipboard"]

test.each(ROWS)("%s: xterm's stored reply, with the DA1 answer inside it, is read as its reply", async (row) => {
  const { result, replies, recorded } = await run(row, AROUND_DA1)
  // The pretend terminal's bytes are the stored run's bytes, and the shared reader saw them as it did there.
  expect(replies.at(-1)).toMatchObject({ raw: STORED[row].raw, reason: "sentinel", match: null })
  expect(recorded).toBe("supported")
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  // The evidence keeps the bytes as they arrived, DA1 answer included.
  expect(result.response).toBe(STORED[row].raw)
  expect(result.assertions).toEqual([expect.objectContaining({ kind: "positive", observed: STORED[row].raw })])
})

test.each(ROWS)("%s: the DA1 answer may also land in the middle of the text", async (row) => {
  const { recorded } = await run(row, (encoded) => `\x1b]52;c;${encoded.slice(0, 8)}${DA1}${encoded.slice(8)}\x1b\\`)
  expect(recorded).toBe("supported")
})

test.each(ROWS)("%s: a reply with a DA1 answer inside it and another text is not Supported", async (row) => {
  const { result, recorded } = await run(row, () => AROUND_DA1(btoa("somebody else's clipboard")))
  expect(recorded).toBe("probe-todo")
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "insufficient-evidence" })
})

// A reply that started and cannot be read is an answer we failed to read: no result, never "no reply".
test.each(
  ROWS.flatMap((row) =>
    (
      [
        ["cut off before its end", (encoded: string) => `\x1b]52;c;${DA1}${encoded.slice(0, 12)}`],
        ["started, then only the DA1 answer", () => `\x1b]52;c;${DA1}`],
        ["with two DA1 answers inside it", (encoded: string) => `\x1b]52;c;${DA1}${DA1}${encoded}\x07`],
        ["other bytes before the DA1 answer", () => `\x1b]52;p;${DA1}`],
        ["other bytes after the DA1 answer", () => `${DA1}\x1b]52;c;`],
      ] as const
    ).map(([name, answer]) => ({ row, name, answer })),
  ),
)("$row: a reply $name is no result", async ({ row, answer }) => {
  for (const mux of [undefined, "screen", "tmux"] as const) {
    const { result, recorded, reason } = await run(row, answer, mux)
    expect(result.observation?.outcome, String(mux)).toBe("inconclusive")
    expect(result.observation?.reason, String(mux)).toBe("invalid-reply")
    expect(recorded, String(mux)).toBe("probe-invalid")
    expect(reason, String(mux)).toContain("No complete OSC 52 c reply")
  }
})

// A complete reply whose text is not base64 says that, alone or with the DA1 answer inside it (@cpo/term 58dc8932).
// Until then the result carried the writer's own default sentence, "callback defect".
test.each(
  ROWS.flatMap((row) =>
    (
      [
        ["cut short, around the DA1 answer", (encoded: string) => AROUND_DA1(encoded.slice(0, -3))],
        ["cut short, on its own", (encoded: string) => `\x1b]52;c;${encoded.slice(0, -3)}\x07`],
        ["without its padding", (encoded: string) => AROUND_DA1(encoded.slice(0, -2))],
      ] as const
    ).map(([name, answer]) => ({ row, name, answer })),
  ),
)("$row: a complete reply with a broken text ($name) is no result and says why", async ({ row, answer }) => {
  for (const mux of [undefined, "screen", "tmux"] as const) {
    const { result, recorded, reason } = await run(row, answer, mux)
    expect(result.observation?.reason, String(mux)).toBe("invalid-reply")
    expect(recorded, String(mux)).toBe("probe-invalid")
    expect(reason, String(mux)).toContain("The clipboard text in the reply is not valid base64")
    expect(reason, String(mux)).not.toContain("callback defect")
  }
})

test.each(ROWS)(
  "%s: nothing but the DA1 answer is still no reply, and Unsupported where reads are allowed",
  async (row) => {
    for (const [mux, sentence] of [
      [undefined, "OSC 52 c returned no reply under a read-granting profile"],
      ["screen", "DA1 sentinel answered with zero OSC 52 reply bytes (mux=screen)"],
      ["tmux", "DA1 sentinel answered with zero OSC 52 reply bytes (tmux set-clipboard=external)"],
    ] as const) {
      for (const answer of [() => DA1, () => `${DA1}\r\n`]) {
        const { result, recorded } = await run(row, answer, mux)
        expect(recorded, String(mux)).toBe("unsupported")
        expect(result.observation?.note, String(mux)).toContain(sentence)
      }
    }
  },
)

test.each(ROWS)(
  "%s: a plain reply, and one behind a multiplexer with the DA1 answer inside it, read as before",
  async (row) => {
    expect((await run(row, (encoded) => `\x1b]52;c;${encoded}\x07`)).recorded).toBe("supported")
    for (const mux of ["screen", "tmux"] as const) {
      const { result, recorded } = await run(row, AROUND_DA1, mux)
      expect(recorded, mux).toBe("supported")
      expect(result.observation?.note, mux).toContain(mux === "screen" ? "mux=screen" : "tmux set-clipboard=external")
    }
  },
)

// Zellij and herdr have no name of their own here (`mux` is undefined), and take the path every app takes.
// Here the run has no log of the terminal around the multiplexer: nothing shows where the question went.
test.each(ROWS)("%s: silence in Zellij or Herdr decides nothing without that log", async (row) => {
  const { recorded, reason } = await run(row, () => DA1, undefined, true)
  expect(recorded).toBe("probe-todo")
  expect(reason).toContain("this run can't show whether the question left the multiplexer")
})

// The clipboard belongs to nobody in between, so an answer handed on counts like a write handed on (@cpo/term ce0e07ec).
test.each(ROWS)("%s: a reply after the multiplexer's own marker answer counts", async (row) => {
  const late: Answer = (encoded) => `${DA1}\x1b]52;c;${encoded}\x07`
  for (const mux of [undefined, "screen", "tmux"] as const) {
    expect((await run(row, late, mux, true)).recorded, String(mux)).toBe("supported")
    const foreign = await run(row, () => late(btoa("somebody else's clipboard")), mux, true)
    expect(foreign.recorded, String(mux)).toBe("probe-todo")
    const own = await run(row, (encoded) => `\x1b]52;c;${encoded}\x07${DA1}`, mux, true)
    expect(own.recorded, String(mux)).toBe("supported")
  }
  expect((await run(row, late)).recorded).toBe("supported")
})
