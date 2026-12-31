/**
 * @failure Zellij drops a program's question for the clipboard unless a setting of its own is on, and Herdr knows only
 *   writing. The row read their silence as a No without looking whether the question reached the terminal around them,
 *   and whether writing worked in the same run (#34529, @cpo/term ce0e07ec).
 * @level l1
 * @consumer extensions.osc52-read in Zellij and Herdr
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => vi.unstubAllEnvs())
const RUN = "b".repeat(32)
const VERSIONS = { zellij: "0.46.1", herdr: "0.9.5" } as const
const MARKER = "\x1b[?62;52c"

type Pane = {
  writes?: boolean
  answer?: string
  profile?: "allow" | "deny-read" | "none"
  lines: (name: string) => string[]
}

/** Runs the row in a pane, then grades the silence by these lines of Kitty's log, as the collector does. */
async function measure(mux: keyof typeof VERSIONS, { writes = true, answer, profile = "allow", lines }: Pane) {
  const definition = ALL_PROBES.find((probe) => probe.id === "extensions.osc52-read")!
  let clipboard = "run sentinel"
  let clock = 0
  let drawn = 0
  const log = createCallLog()
  const recorded = withCallLog(
    {
      insideMultiplexer: true,
      outerCommandLog: true,
      now: () => (clock += 5),
      randomUUID: () => `01234567-89ab-cdef-0123-${String(++drawn).padStart(12, "0")}`,
      write(bytes: string) {
        const own = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(bytes)
        if (own && writes) clipboard = atob(own[1]!)
      },
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      queryWithSentinelOutcome: async (_sequence: string, pattern: RegExp) => {
        const raw = answer === undefined ? MARKER : MARKER + "\x1b]52;c;" + btoa(answer || clipboard) + "\x07"
        const match = answer === undefined ? null : pattern.exec(raw)
        const rawBase64 = btoa(raw)
        return {
          raw,
          rawBase64,
          match: match && [...match],
          reason: match ? "reply" : "sentinel",
          sentinel: { atMs: 4, graceMs: 250 },
        }
      },
      withClipboardFixture: async (work: (fixture: object) => Promise<unknown>) =>
        work({
          baseline: "run sentinel",
          writeDeadlineMs: 30,
          writePollMs: 1,
          ...(profile !== "none" && {
            readProfile: { profile, setting: "kitty -o clipboard_control=write-clipboard read-clipboard" },
          }),
          readText: async () => clipboard,
          writeText: async (text: string) => void (clipboard = text),
        }),
    },
    { mode: "record", log },
  )
  const result = await (definition.term as (ctx: unknown) => Promise<{ criterionBranch?: string }>)(recorded.context)
  recorded.finish()
  if (result.criterionBranch !== definition.outerCommands!.branch) return result
  const directory = mkdtempSync(join(tmpdir(), "mux-clipboard-"))
  try {
    const capture = join(directory, "artifacts")
    mkdirSync(capture)
    writeFileSync(join(directory, "daemon.log"), "")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", capture)
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId: "extensions.osc52-read",
      subject: { kind: "mux", id: mux, version: VERSIONS[mux], os: "linux", outerTerminal: "kitty", config: "empty" },
      proof: { platform: "linux", mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") throw new Error(read.reason)
    const callLog = JSON.stringify(snapshotCallLog(log))
    const name = /tdv-title-[0-9a-f]{24}/.exec(callLog)?.[0]
    if (!name) throw new Error("the row sent no controls")
    writeFileSync(join(directory, "daemon.log"), [...lines(name), ""].join("\n"))
    return definition.outerCommands!.grade((await read.read(callLog)) as never)
  } finally {
    rmSync(directory, { recursive: true })
  }
}
const said = (result: Awaited<ReturnType<typeof measure>>) => {
  const { observation, tests, note } = result as {
    observation?: { outcome: string }
    tests?: { status: string; reason?: string }[]
    note?: string
  }
  return (observation?.outcome ?? tests?.[0]?.status) + ": " + (tests?.[0]?.reason ?? note)
}

// Kitty's own lines: the multiplexer's write names its text, a question ends in "?" (run 6db37959).
const written = "clipboard_control 52 c;dGVybWluZm8="
const question = "clipboard_control 52 c;?"
const controls = (name: string) => ["draw " + name, `set_title terminfo-${"c".repeat(32)} | ${name}`]

test.each(["zellij", "herdr"] as const)(
  "%s: silence is a No only when the question never left the multiplexer",
  { timeout: 20_000 },
  async (mux) => {
    const no = said(await measure(mux, { lines: (name) => [written, ...controls(name)] }))
    expect(no).toMatch(
      /^unsupported: .*lets a program write to the clipboard, but doesn't answer when it asks to read it/,
    )
    const passed = said(await measure(mux, { lines: (name) => [written, question, ...controls(name)] }))
    expect(passed).toMatch(/^probe-todo: Open: the multiplexer passed the question for the clipboard on/)
    expect(said(await measure(mux, { lines: () => [written] }))).toMatch(/^probe-todo/)
  },
)

test("silence stays open when writing didn't work either, and when this run forbade reading", async () => {
  const lines = controls
  expect(said(await measure("zellij", { writes: false, lines }))).toMatch(/^probe-todo: Open: writing to the clipboard/)
  expect(said(await measure("zellij", { profile: "deny-read", lines }))).toMatch(/^probe-todo: deny-read profile/)
  // Kitty then asks its user first, so silence says nothing about the multiplexer.
  expect(said(await measure("zellij", { profile: "none", lines }))).toMatch(/^probe-todo: Open: no answer came back/)
})

test("the text that comes back is a Yes, also when the terminal around the multiplexer answered", async () => {
  expect(said(await measure("zellij", { answer: "", lines: controls }))).toMatch(/^supported/)
  expect(said(await measure("zellij", { answer: "another text", lines: controls }))).toMatch(/^inconclusive/)
})
