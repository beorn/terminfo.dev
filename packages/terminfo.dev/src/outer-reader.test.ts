/**
 * @failure A multiplexer run inside an outer terminal the command reader is not made for comes out invalid, and an
 *   invalid result displaces the older one that a run inside Kitty measured (#44175).
 * @level l0
 * @consumer the results tmux and GNU Screen read from the outer terminal's command record.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCallLog, snapshotCallLog, withCallLog } from "viprobe"
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES, MUX_OUTER_ROWS, MUX_TITLE_STEPS, muxTitleStepName } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"
import { TMUX_SET_TITLES_CONFIG } from "./disposable-receipt.ts"

const ROWS = ["extensions.osc22-pointer", ...Object.keys(MUX_OUTER_ROWS)]

/** Reads and grades one row the way the collector does, in a tmux run whose launch started `target`. */
const graded = (featureId: string, outerTerminal: string, target: { id: string; version: string }) => {
  vi.stubEnv("TERMINFO_TARGET_ID", target.id)
  vi.stubEnv("TERMINFO_TARGET_VERSION", target.version)
  const read = beginMuxSgrCommandRead({
    featureId,
    subject: { kind: "mux", id: "tmux", version: "3.8", os: "linux", outerTerminal, config: null },
  })
  if (read.status !== "unavailable") throw new Error("the reader started")
  return ALL_PROBES.find((probe) => probe.id === featureId)!.outerCommands!.grade(read).tests?.[0]?.status
}

afterEach(() => vi.unstubAllEnvs())

test.each(ROWS)("%s is not tested where the reader is not made for the outer terminal", (id) => {
  expect(graded(id, "xterm", { id: "xterm", version: "414" }), "another terminal").toBe("probe-todo")
  expect(graded(id, "kitty", { id: "kitty", version: "0.52.0" }), "another Kitty version").toBe("probe-todo")
})

test.each(ROWS)("%s stays invalid where the run itself is wrong", (id) => {
  expect(graded(id, "kitty", { id: "xterm", version: "414" }), "two different terminals named").toBe("probe-invalid")
  // The reader is made for this Kitty, but the run has no owned launch to show.
  expect(graded(id, "kitty", { id: "kitty", version: "0.51.1" }), "no owned launch").toBe("probe-invalid")
})

const RUN = "b".repeat(32)
const VERSIONS = { tmux: "3.8a", screen: "5.0.3", zellij: "0.46.1", herdr: "0.9.5" } as const

/** Runs a row's own arm in this multiplexer, answers with these lines of Kitty's log, and grades what the reader saw. */
async function decided(
  mux: keyof typeof VERSIONS,
  featureId: string,
  lines: (name: string) => string[],
  { config = "empty", backwards = false } = {},
) {
  const definition = ALL_PROBES.find((probe) => probe.id === featureId)!
  const log = createCallLog()
  const context = {
    mux: mux === "tmux" || mux === "screen" ? mux : undefined,
    insideMultiplexer: true,
    outerCommandLog: true,
    randomUUID: () => "01234567-89ab-cdef-0123-456789abcdef",
    write: () => {},
  }
  const recorded = withCallLog(context, { mode: "record", log })
  // `backwards`: the row's writes in the opposite order, so its command comes after the printed text.
  const held: string[] = []
  const reordered = new Proxy(recorded.context, {
    get: (target, name) => (name === "write" ? (text: string) => void held.unshift(text) : Reflect.get(target, name)),
  })
  await (definition.term as (ctx: unknown) => Promise<unknown>)(backwards ? reordered : recorded.context)
  held.forEach((text) => (recorded.context as { write(text: string): void }).write(text))
  recorded.finish()
  const directory = mkdtempSync(join(tmpdir(), "outer-reader-"))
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
      featureId,
      subject: { kind: "mux", id: mux, version: VERSIONS[mux], os: "linux", outerTerminal: "kitty", config },
      proof: { platform: "linux", mux, launchRunId: RUN, collector: { pid: process.pid } } as never,
    })
    if (read.status !== "ready") throw new Error(read.reason)
    writeFileSync(join(directory, "daemon.log"), [...lines("tdv-title-0123456789abcdef01234567"), ""].join("\n"))
    const reading = await read.read(JSON.stringify(snapshotCallLog(log)))
    const result = definition.outerCommands!.grade(reading as never)
    return `${result.observation?.outcome ?? result.tests?.[0]?.status}: ${result.tests?.[0]?.reason ?? result.note}`
  } finally {
    rmSync(directory, { recursive: true })
  }
}

// The forms are those of Kitty 0.51.1's own log: Zellij pads its text and puts its session in front of the title (run
// c3745ce3); the refusals and the progress line stand in the bare run 0b7017ee.
const zellijText = (name: string) => `draw ${name}${" ".repeat(20)}`
const zellijTitle = (name: string) => `set_title terminfo-${"c".repeat(32)} | ${name}`
const herdrTitle = (name: string) => `set_title 1c14a07f53a0: terminfo-${"c".repeat(32)} | ${name}`

// @failure A multiplexer that drops a command stays open because it forwards no title, or a gap in the log reads as a
//   No although nothing shows that the way was open (#34529).
test(
  "a multiplexer's No needs the printed text and one command passed on the same way",
  { timeout: 20_000 },
  async () => {
    const app = "extensions.osc176-app-id"
    const refused = "[13.706] [PARSE ERROR] Unknown OSC escape code: 176;terminfo-test"
    const cases = [
      [decided("zellij", app, (n) => [zellijText(n), zellijTitle(n)]), /^unsupported.*and the window title/],
      [decided("screen", app, (n) => [`draw ${n}`, `set_title ${n}`]), /^unsupported.*and the window title/],
      [
        decided("herdr", "extensions.osc440-audio", (n) => [herdrTitle(n), `draw ${n}`]),
        /^unsupported.*a setting asks for it/,
      ],
      [
        decided("tmux", app, (n) => [`draw ${n}`, `set_title ${n}`], { config: TMUX_SET_TITLES_CONFIG }),
        /^unsupported.*a setting asks for it/,
      ],
      [decided("tmux", "extensions.osc701-locale", (n) => [`draw ${n}`]), /^probe-todo.*not the title sent with it/],
      [decided("tmux", "extensions.osc22-pointer", (n) => [`draw ${n}`]), /^probe-todo.*not the title sent with it/],
      [
        decided("zellij", app, (n) => [zellijText(n), zellijTitle(n)], { backwards: true }),
        /^probe-.*no target write before its printed text/,
      ],
      [decided("herdr", app, (n) => [`draw ${n}`]), /^probe-todo.*not the title sent with it/],
      [decided("zellij", app, (n) => [zellijText(n)]), /^probe-todo.*not the title sent with it/],
      [decided("zellij", app, (n) => [zellijTitle(n)]), /^probe-todo.*doesn't show the text/],
      [decided("zellij", app, (n) => [refused, zellijText(n), zellijTitle(n)]), /^probe-todo.*reached the outer/],
      [decided("zellij", app, (n) => [zellijText(n), zellijTitle(n), refused]), /^probe-todo.*reached the outer/],
      [
        decided("zellij", "extensions.osc9-progress", (n) => [
          "desktop_notify 9 4;1;50",
          zellijText(n),
          zellijTitle(n),
        ]),
        /^probe-todo.*reached the outer/,
      ],
    ] as const
    const results = await Promise.all(cases.map(([result]) => result))
    results.forEach((result, at) => expect(result, `case ${at}`).toMatch(cases[at]![1]))
  },
)

type Step = (typeof MUX_TITLE_STEPS)[number]
/** What Kitty 0.51.1 logs when this multiplexer passes on a title (runs 38, 39, 47 and 50 of Dec 30). */
const passes = {
  // GNU Screen writes a title three times: the name, an empty one, the name. It never names the icon.
  screen: (name: string) => [`set_title ${name}`, "set_title ", `set_title ${name}`],
  tmux: (name: string) => [`set_title ${name}`, `set_icon ${name}`],
  zellij: (name: string) => [`set_title terminfo-abc | ${name}`, `set_icon terminfo-abc | ${name}`],
  herdr: (name: string) => [`set_title 1c14a07f53a0: terminfo-abc | ${name}`, `set_icon 1c14: terminfo-abc | ${name}`],
}

// @failure A title the multiplexer sends on its own reads as the effect of the command, or a title that merely never
//   came reads as a No (#34529).
test("titles and icon names are read step by step from the outer log", { timeout: 60_000 }, async () => {
  const osc0 = "extensions.osc0-icon-title"
  const osc1 = "extensions.osc1-icon"
  const osc2 = "extensions.osc2-title"
  const pop = "device.xtwinops-23"
  const read = (
    mux: keyof typeof passes,
    featureId: string,
    lines: (title: (step: Step) => string[], name: (step: Step) => string) => string[],
    { text = true } = {},
  ) =>
    decided(
      mux,
      featureId,
      (printed) => {
        const name = (step: Step) => muxTitleStepName(step, printed.slice(-24))
        const title = (step: Step) => passes[mux](name(step))
        const before = lines(title, name)
        const last = before.length > 0 && before.at(-1) === "no last title" ? [] : title("last")
        return [...before.filter((line) => line !== "no last title"), ...(text ? [`draw ${printed}`] : []), ...last]
      },
      { config: mux === "tmux" ? TMUX_SET_TITLES_CONFIG : "empty" },
    )
  const cases = [
    [read("tmux", osc0, (t) => [...t("first"), ...t("second")]), /^supported.*title and the icon name.*a setting asks/],
    [read("zellij", osc0, (t) => [...t("first"), ...t("second")]), /^supported.*icon name\.$/],
    [read("herdr", osc0, (t) => [...t("first"), ...t("second")]), /^supported.*a setting asks/],
    [read("screen", osc0, (t) => [...t("first"), ...t("second")]), /^unsupported.*the title on, but not the icon name/],
    [read("screen", osc0, (t) => [...t("first"), ...t("second"), "no last title"]), /^probe-todo/],
    [read("screen", osc0, (t) => [...t("first"), ...t("second")], { text: false }), /^probe-todo/],
    [read("tmux", osc0, (t) => t("first")), /^probe-todo.*OSC 0 sets didn't arrive/],
    [read("tmux", osc0, (t) => t("second")), /^probe-todo.*set before OSC 0 didn't arrive/],
    [read("tmux", osc0, (t) => [...t("first"), ...t("made"), ...t("second")]), /^probe-invalid.*made-up/],
    [read("screen", osc1, (t) => [...t("first"), ...t("second")]), /^unsupported.*changes the window title instead/],
    [read("zellij", osc1, (t) => t("first")), /^unsupported.*doesn't pass the icon name on/],
    [read("zellij", osc1, (t) => [...t("first"), "no last title"]), /^probe-todo/],
    [read("tmux", osc1, (t, n) => [...t("first"), `set_icon ${n("second")}`]), /^supported.*leaves the title alone/],
    [read("screen", osc2, (t) => [...t("first"), ...t("second")]), /^supported.*passes the title on/],
    [read("screen", osc2, (t) => t("first")), /^probe-todo/],
    // The same title standing twice before the push is no return; only the first title after the last second one is.
    [read("screen", pop, (t) => [...t("first"), ...t("second")]), /^unsupported.*doesn't bring the first title back/],
    [read("screen", pop, (t) => [...t("first"), ...t("second"), ...t("first")]), /^supported.*brings the first title/],
    [read("screen", pop, (t) => [...t("first"), ...t("second"), "set_title "]), /^probe-todo.*another title/],
    [
      read("screen", pop, (t) => [...t("first"), ...t("second"), "screen_manipulate_title_stack 23 0"]),
      /^probe-todo.*a title command/,
    ],
    [read("screen", pop, (t) => ["screen_manipulate_title_stack 22 2", ...t("first"), ...t("second")]), /^unsupported/],
    [read("screen", pop, (t) => [...t("first"), ...t("second"), "no last title"]), /^probe-todo/],
    [read("screen", "extensions.osc9-progress", () => ["desktop_notify 9 4;1;50"]), /^probe-todo.*reached the outer/],
  ] as const
  const results = await Promise.all(cases.map(([result]) => result))
  results.forEach((result, at) => expect(result, `case ${at}`).toMatch(cases[at]![1]))
})

test("a multiplexer that isn't declared for a title row keeps the row's own reading", () => {
  for (const id of ["extensions.osc2-title", "device.xtwinops-22", "device.xtwinops-23"]) {
    const read = beginMuxSgrCommandRead({
      featureId: id,
      subject: { kind: "mux", id: "tmux", version: "3.8a", os: "linux", outerTerminal: "kitty", config: null },
    })
    expect(read, id).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("No qualified outer command reader"),
    })
  }
})
