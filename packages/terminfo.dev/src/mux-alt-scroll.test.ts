/**
 * @failure Zellij's wheel sends arrow keys whether mode 1007 is on or off. The row stayed open for good, because the
 *   terminal around a multiplexer may make such arrows, and nobody looked into that terminal's log (#34529).
 * @level l1
 * @consumer modes.alt-scroll-1007 in Zellij and GNU Screen
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

afterEach(() => vi.unstubAllEnvs())
const RUN = "d".repeat(32)
const ARROWS = "\x1b[A\x1b[A\x1b[Aa"
const ID = "modes.alt-scroll-1007"

/** The wheel as Zellij 0.46.1 answered it in run 584e7058; `before` is Kitty's log from before the row. */
async function measure(before: string[], after: string[] = [], second = true, mux: "zellij" | "screen" = "zellij") {
  const definition = ALL_PROBES.find((probe) => probe.id === ID)!
  const replies = ["\x1b[<64;31;11Ma", ARROWS, ARROWS, ARROWS]
  const writes: string[] = []
  const log = createCallLog()
  const recorded = withCallLog(
    {
      kind: "live",
      insideMultiplexer: true,
      outerCommandLog: true,
      now: () => Date.now(),
      cols: 107,
      rows: 20,
      randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
      write: (bytes: string) => void writes.push(bytes),
      queryMode: async () => null,
      captureGeometry: {
        geometry: { cellWidth: 7, cellHeight: 15, textWidth: 749, textHeight: 300, originX: 0, originY: 0 },
      },
      input: { injectClick: async () => {}, injectKey: async () => {} },
      readInput: async (_pattern: RegExp, _timeout: number, act: () => Promise<void>) => {
        await act()
        return [replies.shift()!]
      },
      capture: async (request: { role: string; label: string }) => {
        const sent = writes.join("")
        const alternate = second && sent.lastIndexOf("\x1b[?1049h") > sent.lastIndexOf("\x1b[?1049l")
        const shown = `sha256:${createHash("sha256")
          .update(alternate ? "empty" : "main")
          .digest("hex")}`
        return {
          ...request,
          ref: "artifact:1",
          capturedAt: "2026-12-30T21:00:00.000Z",
          regionDigest: shown,
          pixelsDigest: shown,
        }
      },
    },
    { mode: "record", log },
  )
  const directory = mkdtempSync(join(tmpdir(), "mux-alt-scroll-"))
  try {
    const daemon = join(directory, "daemon.log")
    mkdirSync(join(directory, "artifacts"))
    writeFileSync(daemon, before.map((line) => line + "\n").join(""))
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", join(directory, "artifacts"))
    vi.stubEnv("TERMINFO_RUN_ID", RUN)
    vi.stubEnv("TERMINFO_MUX_KIND", mux)
    const version = { zellij: "0.46.1", screen: "5.0.3" }[mux]
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    const read = beginMuxSgrCommandRead({
      featureId: ID,
      subject: { kind: "mux", id: mux, version, os: "linux", outerTerminal: "kitty", config: "empty" },
      proof: { platform: "linux", mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") throw new Error(read.reason)
    const result = await (definition.term as (ctx: unknown) => Promise<{ criterionBranch?: string }>)(recorded.context)
    recorded.finish()
    if (result.criterionBranch !== definition.outerCommands!.branch) return said(result)
    // The two controls are drawn on the main screen, so nothing takes them away again.
    const title = writes.findIndex((bytes) => bytes.includes("tdv-title-"))
    expect(writes.slice(title).join("")).not.toContain("1049")
    const name = /tdv-title-[0-9a-f]{24}/.exec(writes.join(""))![0]
    const lines = [...before, ...after, "draw " + name, `set_title terminfo-${RUN} | ${name}`]
    writeFileSync(daemon, lines.map((line) => line + "\n").join(""))
    return said(definition.outerCommands!.grade((await read.read(JSON.stringify(snapshotCallLog(log)))) as never))
  } finally {
    rmSync(directory, { recursive: true })
  }
}
function said(result: object) {
  const { observation, tests, notTested, note } = result as {
    observation?: { outcome: string }
    tests?: { status: string; reason?: string }[]
    notTested?: { noObservable: string }
    note?: string
  }
  const status = observation?.outcome ?? tests?.[0]?.status ?? "open"
  return `${status}: ${tests?.[0]?.reason ?? notTested?.noObservable ?? note}`
}

// Kitty's own lines when Zellij starts (run 34529-watching-35).
const START = ["screen_set_mode 1049 1", "screen_set_mode 1000 1", "screen_set_mode 1002 1", "screen_set_mode 1003 1"]
const OFF = START.slice(1).map((line) => line.replace("set_mode", "reset_mode"))

test(
  "the arrows are the multiplexer's own while the terminal around it sends it mouse reports",
  { timeout: 30_000 },
  async () => {
    expect(await measure(START)).toMatch(/^unsupported: The wheel sends arrow keys here whether the mode is on or off/)
    expect(await measure(START, ["screen_set_mode 1007 1"])).toMatch(
      /^probe-todo: Open: the multiplexer passed mode 1007 on/,
    )
    expect(await measure([])).toMatch(/^probe-todo: .*had mouse reports switched on/)
    expect(await measure([...START, ...OFF])).toMatch(/^probe-todo: .*had mouse reports switched on/)
  },
)

test(
  "in Screen the terminal around it makes the arrows once the row's mouse mode is off",
  { timeout: 30_000 },
  async () => {
    const [on, off] = ["screen_set_mode 1000 1", "screen_reset_mode 1000 1"]
    const logs = [[on, off], [on, off, "screen_set_mode 1007 1"], [], [on], [off]]
    const [quiet, passed, ...unclear] = await Promise.all(logs.map((after) => measure([], after, true, "screen")))
    expect(quiet).toMatch(/^unsupported: The wheel sends arrow keys here whether the mode is on or off/)
    expect(passed).toMatch(/^probe-todo: Open: the multiplexer passed mode 1007 on/)
    for (const said of unclear) expect(said).toMatch(/^probe-todo: .*who made the arrow keys is open/)
  },
)

test("without a second screen the wheel's arrows decide nothing", async () => {
  expect(await measure(START, [], false)).toMatch(/^open: .*alternate screen/)
})
