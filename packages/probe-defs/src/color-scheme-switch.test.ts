/**
 * @failure Mode 2031 is graded by a reply that only says the mode is known, or a terminal that never saw the switch
 *   between light and dark is called one that doesn't report it (#34529).
 * @level l1
 * @consumer modes.color-scheme-reporting on a run with its own desktop portal, through decrpmModeProbe.
 * @testonly none: the terminal is a stand-in that is told of the switch the way the portal tells a real one.
 */
import { expect, test } from "vitest"
import { decrpmModeProbe, decrpmReplyPattern } from "./helpers.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const term = decrpmModeProbe("modes.color-scheme-reporting", 2031, null, true).term!

interface Terminal {
  /** Sends the unsolicited report. */
  readonly reports?: "with the mode" | "always" | "wrong value"
  /** Its answer to CSI ? 996 n follows the switch. */
  readonly sees?: boolean
  /** A multiplexer that answers itself, or that hands the question on to the terminal around it. */
  readonly mux?: "answers" | "hands on"
  /** No multiplexer: the terminal's own answer comes after its answer to the end marker. */
  readonly late?: true
}

async function run({ reports, sees = true, mux, late }: Terminal) {
  let mode = false
  let scheme: "light" | "dark" = "light"
  const switches: string[] = []
  let sent = ""
  const code = (dark: boolean) => `\x1b[?997;${dark ? 1 : 2}n`
  const outcome = (raw: string): TerminalQueryOutcome => ({
    match: /\x1b\[\?997;[12]n/.exec(raw),
    reason: raw === "" ? "timeout" : "reply",
    raw,
    rawBase64: btoa(raw),
  })
  const ctx = {
    rows: 24,
    cols: 80,
    write(text: string) {
      if (text === "\x1b[?2031h") mode = true
      if (text === "\x1b[?2031l") mode = false
    },
    queryWithSentinel: async () => decrpmReplyPattern(2031).exec(`\x1b[?2031;${mode ? 1 : 2}$y`),
    ...(mux && { insideMultiplexer: true, outerColorSchemeSetting: "Kitty: theme files" }),
    queryWithSentinelOutcome: async () => ({
      ...outcome(code(sees && scheme === "dark")),
      ...((mux === "hands on" || late) && { sentinel: { atMs: 1, graceMs: 0 } }),
    }),
    switchColorScheme: async (next: "light" | "dark") => {
      scheme = next
      switches.push(next)
      if (reports === "always" || (reports !== undefined && mode)) {
        sent += code(reports === "wrong value" ? next !== "dark" : next === "dark")
      }
    },
    readInjected: async (_pattern: RegExp, _timeout: number, inject: () => Promise<void>) => {
      sent = ""
      await inject()
      return outcome(sent)
    },
  } as unknown as TermProbeSource
  const result = await term(ctx)
  expect(mode).toBe(false)
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  return result
}

test("a report with the right value at each switch, and none while the mode is off, is a Yes", async () => {
  expect((await run({ reports: "with the mode" })).observation).toMatchObject({ outcome: "supported" })
})

test("a terminal that sees each switch and reports nothing is a No", async () => {
  expect((await run({})).observation).toMatchObject({ outcome: "unsupported" })
  // Without a multiplexer a late answer is still the terminal's own.
  expect((await run({ late: true })).observation).toMatchObject({ outcome: "unsupported" })
})

// @failure A multiplexer's row speaks of Kitty's theme files, or Kitty's own answer passes for the multiplexer's.
test("a multiplexer that passes the switch on is a Yes, and only the record names the outer terminal's setting", async () => {
  const result = await run({ reports: "with the mode", mux: "answers" })
  expect(result.observation).toMatchObject({
    outcome: "supported",
    note: "The multiplexer tells the program when the terminal around it switches between light and dark.",
  })
  expect(JSON.parse(result.response!)).toMatchObject({ outerTerminalSetting: "Kitty: theme files" })
  expect((await run({ mux: "answers" })).observation).toMatchObject({ outcome: "unsupported" })
})

test.each<[string, Terminal]>([
  ["the terminal's own answer never changed, so the switch may not have reached it", { sees: false }],
  ["it also reports while the mode is off", { reports: "always" }],
  ["it reports the wrong value", { reports: "wrong value" }],
  ["the terminal around the multiplexer gave the answer", { mux: "hands on" }],
])("the row stays open when %s", async (_why, terminal) => {
  const result = await run(terminal)
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.assertions ?? []).toEqual([])
})
