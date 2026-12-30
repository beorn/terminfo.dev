/**
 * @failure An App's own log is read as a refusal it never wrote: with the log off, for a command the App knows, or from
 *   another command's line, a row would still end Unsupported. Or a listed row never asks the log and stays open.
 * @level l2
 * @consumer Owned Linux App batch -> the App's daemon.log -> every row read through it
 * @testonly none
 */
import { afterEach, expect, test, vi } from "vitest"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TermProbeSource } from "@terminfo/probe-defs"
import { withAppSemanticObservation } from "../../probe-defs/src/app-semantic-state.ts"
import { declarations, readAppSemanticState } from "./app-semantic-state.ts"

/** The App this process stands in for: its version answer and the title its one window shows. */
const app = vi.hoisted(() => ({ version: "", title: "" }))

vi.mock("./linux-capture.ts", () => ({ kittyAncestor: () => process.pid }))
vi.mock("node:child_process", () => ({
  execFileSync: (file: string, args: readonly string[]) => {
    if (args[0] === "--version") return `${app.version}\n`
    if (file === "xdotool" && args[0] === "search") return "4194307\n"
    if (file === "xdotool" && args[0] === "getwindowname") return `${app.title}\n`
    throw new Error(`the reader ran ${file} ${args.join(" ")}`)
  },
}))
afterEach(() => vi.restoreAllMocks())

/** The colours Ghostty names when it refuses to reset one. */
const ghosttyColours: Readonly<Record<string, string>> = {
  "113": "pointer_foreground",
  "114": "pointer_background",
  "116": "tektronix_background",
  "117": "highlight_background",
  "119": "highlight_foreground",
}

/** Each App's launch, how many rows its log answers, and its line for a command it has no handler for. */
const apps = {
  kitty: {
    version: "0.51.1",
    answer: "kitty 0.51.1 created by Kovid Goyal",
    rows: 14,
    line: (words: string[]) => `[12.345] [PARSE ERROR] Unknown OSC escape code: ${words.join(";")}`,
  },
  ghostty: {
    version: "1.4.0",
    answer: "Ghostty 1.4.0",
    rows: 4,
    line: (words: string[]) =>
      ghosttyColours[words[0]!] === undefined
        ? undefined
        : `info(stream_handler): resetting dynamic color ${ghosttyColours[words[0]!]} not implemented`,
  },
  wezterm: {
    version: "0-unstable-2026-12-10",
    answer: "wezterm 0-unstable-2026-12-10",
    rows: 13,
    // As run 2026-11-09T21-33-38-598Z kept it.
    line: (words: string[]) =>
      `21:33:38.598  WARN   term::terminalstate::performer > Unhandled OSC  ${words.join(" ")}`,
  },
  alacritty: {
    version: "0.17.0",
    answer: "alacritty 0.17.0 (94e7a56)",
    rows: 26,
    // The log's own prefix, then vte 0.15.0 ansi.rs:1332-1341: OSC 555 reads [['5''5''5'],].
    line: (words: string[]) => {
      const quoted = words.map((word) => `[${Array.from(word, (letter) => `'${letter}'`).join("")}],`)
      return `[1.234567890s] [DEBUG] [vte] [unhandled osc_dispatch]: [${quoted.join("")}] at line 1341`
    },
  },
}
type AppId = keyof typeof apps

type Behaviour = {
  /** The App writes nothing to its log, as without the launch switch. */
  logOff?: true
  /** An OSC the App handles, so its log says nothing about it. */
  knows?: string
  /** The App names the title command, the control it must handle. */
  refusesTitle?: true
  /** Another command the App names while the row's own runs. */
  alsoNames?: string
}

/** One listed row as a run grades it: its test found nothing, then the real reader asks the App's log. */
async function grade(id: AppId, featureId: string, behaviour: Behaviour = {}) {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-app-log-"))
  const capture = join(directory, "artifacts")
  mkdirSync(capture)
  const log = join(directory, "daemon.log")
  writeFileSync(log, "")
  const executable = { path: join(directory, id), sha256: "0".repeat(64) }
  writeFileSync(join(directory, "owner-executable.sha256"), `${executable.sha256}  ${executable.path}\n`)
  writeFileSync(join(directory, "target-config.txt"), "wezterm --config log_unknown_escape_sequences=true start -- \n")
  app.version = apps[id].answer
  app.title = "the shell's own title"
  const runId = "c".repeat(32)
  vi.stubEnv("TERMINFO_RUN_ID", runId)
  vi.stubEnv("TERMINFO_MUX_KIND", undefined)
  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", capture)
  vi.stubEnv("TERMINFO_TARGET_ID", id)
  vi.stubEnv("TERMINFO_TARGET_VERSION", apps[id].version)
  vi.stubEnv("KITTY_PID", String(process.pid))
  const own = declarations.find((row) => row.id === id && row.featureId === featureId && row.command)?.command
  const logs = (words: string[]) => {
    const line = behaviour.logOff ? undefined : apps[id].line(words)
    if (line !== undefined) appendFileSync(log, `${line}\n`)
  }
  const write = (text: string) => {
    for (const [, body = ""] of text.matchAll(/\x1b\](.*?)(?:\x07|\x1b\\)/gs)) {
      const words = body.split(";")
      if (words[0] === "2" && !behaviour.refusesTitle) app.title = words.slice(1).join(";")
      else if (words[0] !== behaviour.knows) logs(words)
      if (body === own?.body && behaviour.alsoNames) logs([behaviour.alsoNames])
    }
  }
  const open = {
    id: featureId,
    term: async () => ({
      pass: false,
      note: "The test alone found nothing",
      tests: [{ id: "criterion", status: "probe-todo", reason: "The test alone found nothing" }],
    }),
  } as unknown as Parameters<typeof withAppSemanticObservation>[0]
  try {
    const source = {
      write,
      readAppSemanticState: (feature: string, send: (text: string) => void) =>
        readAppSemanticState({ appId: id, featureId: feature, write: send, runId, executable }),
    } as unknown as TermProbeSource
    const result = await withAppSemanticObservation(open).term!(source)
    return { outcome: result.observation?.outcome, test: result.tests?.[0], note: result.note, title: app.title }
  } finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
}

const listed = (id: AppId) =>
  declarations.filter(
    (row) => row.id === id && row.version === apps[id].version && row.os === "linux" && row.reader === "report",
  )

test.each(["kitty", "ghostty", "wezterm", "alacritty"] as const)(
  "%s's own log answers every row listed for it",
  async (id) => {
    const rows = listed(id)
    expect(rows).toHaveLength(apps[id].rows)
    for (const { featureId, command } of rows) {
      const { outcome, note, title } = await grade(id, featureId)
      expect({ featureId, outcome, title }).toEqual({
        featureId,
        outcome: "unsupported",
        title: "the shell's own title",
      })
      expect(note).toContain(`App reported OSC ${command?.code ?? "633"} as unhandled`)
    }
  },
  60_000,
)

const cases: Array<[says: string, behaviour: Behaviour, status: string, reason: RegExp]> = [
  ["that is off", { logOff: true }, "probe-invalid", /did not observe unknown OSC/],
  ["silent about a command it knows", { knows: "9" }, "probe-todo", /The test alone found nothing/],
  ["that names the title control too", { refusesTitle: true }, "probe-invalid", /handled OSC 2 reported a refusal/],
  ["with another command's line", { alsoNames: "9999" }, "probe-invalid", /Unrecognized App command-report format/],
]
test.each(cases)("a log %s decides nothing", async (_says, behaviour, status, reason) => {
  // The reader waits five seconds for a line that never comes; here each look at the clock takes one.
  let now = 0
  vi.spyOn(Date, "now").mockImplementation(() => (now += 1000))
  const graded = await grade("alacritty", "extensions.osc9-progress", behaviour)
  expect(graded).toMatchObject({ outcome: undefined, test: { status, reason: expect.stringMatching(reason) } })
})
