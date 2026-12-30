/**
 * What the classic console itself says about a sequence: its parser writes a trace event for each one, "OK" when it
 * handled it and "FAIL" when it had nothing to call (src/terminal/parser/tracing.cpp, microsoft/terminal). Up to
 * v1.21 an unknown OSC command is a FAIL. From v1.22 on every OSC command is an OK, so a made-up command has to come
 * back as FAIL in the same trace before any FAIL means something.
 *
 * This is a first look and decides no result: it records what a GitHub machine's console reports (#34529).
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"

const PARSER = "{c9ba2a84-d3ca-5e19-2bd6-776a0910cb9d}"
const SESSION = "terminfo-console-parser"

/** The commands no test can read back on this console, as the tests send them. */
export const TRACED_COMMANDS: Readonly<Record<string, string>> = {
  "extensions.osc133-a": "133;A",
  "extensions.osc133-b": "133;B",
  "extensions.osc133-c": "133;C",
  "extensions.osc133-d": "133;D;0",
  "extensions.osc133-p": "133;P",
  "extensions.osc633-a": "633;A",
  "extensions.osc633-b": "633;B",
  "extensions.osc633-c": "633;C",
  "extensions.osc633-d": "633;D;0",
  "extensions.osc633-e": "633;E;ls -la;nonce123",
  "extensions.osc633-p": "633;P;Cwd=/tmp",
  "extensions.osc7-cwd": "7;file://localhost/terminfo-cwd",
  "extensions.osc22-pointer": "22;pointer",
  "extensions.osc111-reset-bg": "111",
  "extensions.osc176-app-id": "176;terminfo-test",
  "extensions.osc440-audio": "440;bell.wav",
  "extensions.osc666-termprop": "666;test-prop=value",
  "extensions.osc777-notify": "777;notify;terminfo-title;terminfo-body",
  "extensions.osc3008-context": "3008;start=terminfo-probe;type=command",
  "extensions.notifications": "9;terminfo-notification",
  "extensions.osc9-progress": "9;4;0",
}

export interface TraceTool {
  (command: string, args: readonly string[]): { status: number | null; output: string }
}

const system: TraceTool = (command, args) => {
  const ran = spawnSync(win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", command), [...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // It never touches the console being measured.
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
    windowsHide: true,
  })
  return { status: ran.status, output: `${ran.stdout ?? ""}${ran.stderr ?? ""}${ran.error ? String(ran.error) : ""}` }
}

/** tracerpt's file, whichever of Windows' two text forms it chose. */
export function readTraceXml(path: string): string {
  const bytes = readFileSync(path)
  return bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString("utf16le", 2) : bytes.toString("utf8")
}

export interface ConsoleSequence {
  readonly pid: number
  readonly handled: boolean
  readonly text: string
}

/** The parser's verdicts in a trace that `tracerpt` wrote as XML; every other event is left out. */
export function consoleSequences(xml: string): ConsoleSequence[] {
  return [...xml.matchAll(/<Event\b[\s\S]*?<\/Event>/g)].flatMap(([event]) => {
    const verdict = /StateMachine_Sequence_(OK|FAIL)/.exec(event)?.[1]
    const pid = /\bProcessID="(\d+)"/.exec(event)?.[1]
    if (!verdict || !pid) return []
    const text = /<Data\b[^>]*>([\s\S]*?)<\/Data>/.exec(event)?.[1] ?? ""
    return [{ pid: Number(pid), handled: verdict === "OK", text }]
  })
}

/** The first two events without any traced text: only the parser's own event names stay, every other text is a length. */
function eventShape(xml: string): string {
  const events = xml.match(/<Event\b[\s\S]*?<\/Event>/g) ?? []
  return events
    .slice(0, 2)
    .join("")
    .replace(/>([^<]+)</g, (_, text: string) => `>${/^StateMachine_\w+$/.test(text) ? text : text.length}<`)
    .slice(0, 3000)
}

export interface ConsoleTraceLook {
  /** Each tool's exit code, and what it printed when it failed. */
  readonly steps: Readonly<Record<string, string>>
  /** Whether the known command, a window title, was also seen to work: the title Windows reports afterwards. */
  readonly known?: { readonly sent: string; readonly title: string | undefined }
  /** The console's process: the only one whose trace holds this run's own made-up command. */
  readonly pid?: number
  /** Only that process' sequences. */
  readonly sequences?: readonly ConsoleSequence[]
  /** How many sequences each other process had; what they were is never kept. */
  readonly others?: Readonly<Record<number, number>>
  /** The first events as tracerpt wrote them, with every text taken out: kept when no console could be told apart. */
  readonly shape?: string
  readonly note?: string
}

const TITLE_READS = 20
const TITLE_GAP_MS = 50

/**
 * Trace the parser while a title, a made-up command and the commands of `ids` are sent, each once with BEL and once
 * with ESC \ at its end. `send` comes back when the console has answered a question asked after them. The session is
 * stopped even when sending fails.
 *
 * The raw trace holds the text of every console on the machine, and a run's folder can be read by others. So it lies
 * in a folder of its own outside the run's, and that is deleted before this returns.
 */
export async function lookAtConsoleTrace(options: {
  readonly nonce: string
  readonly ids: readonly string[]
  readonly send: (output: string) => Promise<void>
  readonly readTitle: () => Promise<string | undefined>
  readonly readXml?: (path: string) => string
  readonly tool?: TraceTool
}): Promise<ConsoleTraceLook> {
  const folder = mkdtempSync(join(tmpdir(), "terminfo-console-trace-"))
  try {
    return await traceInto(folder, options)
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

async function traceInto(folder: string, options: Parameters<typeof lookAtConsoleTrace>[0]): Promise<ConsoleTraceLook> {
  const { nonce, send, readTitle } = options
  const tool = options.tool ?? system
  const steps: Record<string, string> = {}
  const run = (name: string, command: string, args: readonly string[]): boolean => {
    const { status, output } = tool(command, args)
    steps[name] = status === 0 ? "0" : `${status}: ${output.trim().slice(0, 400)}`
    return status === 0
  }
  const etl = join(folder, "trace.etl")
  const xml = join(folder, "trace.xml")
  const both = (body: string) => `\x1b]${body}\x07\x1b]${body}\x1b\\`
  const commands = options.ids.flatMap((id) => TRACED_COMMANDS[id] ?? [])
  const original = await readTitle()
  // Keyword bit 32 and level 5 are what the parser asks for before it keeps a sequence's text.
  if (!run("start", "logman.exe", ["start", SESSION, "-p", PARSER, "0x100000000", "5", "-o", etl, "-ets"])) {
    // A start that reports an error can still have left a session behind.
    run("stop", "logman.exe", ["stop", SESSION, "-ets"])
    return { steps, note: "the trace could not be started" }
  }
  const sent = `terminfo-trace-${nonce}`
  let title: string | undefined
  try {
    await send(both(`2;${sent}`))
    title = await readTitle()
    for (let read = 1; title !== sent && read < TITLE_READS; read++) {
      await new Promise((resolve) => setTimeout(resolve, TITLE_GAP_MS))
      title = await readTitle()
    }
    await send([`7779;${nonce}`, ...commands].map(both).join(""))
  } finally {
    run("stop", "logman.exe", ["stop", SESSION, "-ets"])
    if (original !== undefined) await send(`\x1b]2;${original}\x07`)
  }
  const known = { sent, title }
  if (!run("read", "tracerpt.exe", [etl, "-o", xml, "-of", "XML", "-y"])) {
    return { steps, known, note: "the trace could not be read" }
  }
  const text = (options.readXml ?? readTraceXml)(xml)
  const all = consoleSequences(text)
  const others: Record<number, number> = {}
  const pid = all.find((sequence) => sequence.text.includes(`7779;${nonce}`))?.pid
  if (pid === undefined) {
    // Nothing of the content is kept then, because it could be another console's.
    const events = text.split("<Event ").length - 1
    const note = `this run's made-up command is in none of ${all.length} sequences, ${events} events`
    return { steps, known, note, shape: eventShape(text) }
  }
  for (const other of all) if (other.pid !== pid) others[other.pid] = (others[other.pid] ?? 0) + 1
  return { steps, known, pid, sequences: all.filter((sequence) => sequence.pid === pid), others }
}
