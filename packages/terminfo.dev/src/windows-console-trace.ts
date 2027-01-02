/**
 * What the classic console itself says about a sequence: its parser writes a trace event for each one, "OK" when it
 * handled it and "FAIL" when it had nothing to call (src/terminal/parser/tracing.cpp, microsoft/terminal). Up to
 * v1.21 an unknown OSC command is a FAIL. From v1.22 on every OSC command is an OK, so a made-up command has to come
 * back as FAIL in the same trace before any FAIL means something.
 *
 * The rules that turn this into a result are in probe-defs (console-facts.ts, #34529).
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { CONHOST_BARE_OSC_COMMANDS, type ParserTraceReading, type TracedCommand } from "@terminfo/probe-defs"

const PARSER = "{c9ba2a84-d3ca-5e19-2bd6-776a0910cb9d}"
const SESSION = "terminfo-console-parser"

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
    return [{ pid: Number(pid), handled: verdict === "OK", text: unescaped(text) }]
  })
}

const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

function unescaped(text: string): string {
  return text.replace(/&(?:#(\d+)|(\w+));/g, (whole, code: string | undefined, name: string) =>
    code ? String.fromCodePoint(Number(code)) : (NAMED[name] ?? whole),
  )
}

/** The one verdict this console gave a command with each ending. tracerpt writes a control character as "\xbf". */
function traced(sequences: readonly ConsoleSequence[], body: string): TracedCommand {
  const verdict = (ending: RegExp) => {
    const found = new Set(
      sequences
        .filter(({ text }) => text.startsWith(`]${body}`) && ending.test(text.slice(body.length + 1)))
        .map(({ handled }) => (handled ? ("OK" as const) : ("FAIL" as const))),
    )
    return found.size === 1 ? [...found][0] : undefined
  }
  const bel = verdict(/^[\x07\xbf]$/)
  const st = verdict(/^[\x1b\xbf]\\$/)
  return { body, ...(bel && { bel }), ...(st && { st }) }
}

/** Whether any direct BEL- or ST-terminated trace event exists for `body` anywhere in `sequences` (conflicting OK+FAIL included). */
function hasDirectEntry(sequences: readonly ConsoleSequence[], body: string): boolean {
  return sequences.some(
    ({ text }) =>
      text.startsWith(`]${body}`) &&
      (/^[\x07\xbf]$/.test(text.slice(body.length + 1)) || /^[\x1b\xbf]\\$/.test(text.slice(body.length + 1))),
  )
}

/** Exact slice of traced entries strictly between two unique BEL-terminated OSC fence events. */
function sliceBetweenFences(
  sequences: readonly ConsoleSequence[],
  startBody: string,
  endBody: string,
): readonly { readonly handled: boolean; readonly text: string }[] | undefined {
  const isFence = (sequence: ConsoleSequence, body: string) =>
    sequence.text.startsWith(`]${body}`) && /^[\x07\xbf]$/.test(sequence.text.slice(body.length + 1))
  let startIdx = -1
  let endIdx = -1
  for (let i = 0; i < sequences.length; i++) {
    if (isFence(sequences[i]!, startBody)) {
      if (startIdx !== -1) return undefined
      startIdx = i
    }
    if (isFence(sequences[i]!, endBody)) {
      if (endIdx !== -1) return undefined
      endIdx = i
    }
  }
  if (startIdx < 0 || endIdx <= startIdx) return undefined
  return sequences.slice(startIdx + 1, endIdx).map(({ handled, text }) => ({ handled, text }))
}

/** What the look says about these commands, with its two controls, in the form the tests grade. */
export function parserTraceReading(look: ConsoleTraceLook, commands: readonly string[]): ParserTraceReading {
  const { known, sequences, note, lost, bareSlots } = look
  if (!known || !sequences) return { unavailable: `no trace of the console's parser: ${note ?? "nothing was read"}` }
  const controlTrace = bareSlots ? sliceBetweenFences(sequences, bareSlots.control[0], bareSlots.control[1]) : undefined
  const bareControl = controlTrace ? { body: "7779", trace: controlTrace } : undefined
  return {
    ...(lost !== undefined && { lost }),
    ...(bareControl && { bareControl }),
    known: { ...traced(sequences, `2;${known.sent}`), effect: known.title === known.sent },
    unknown: traced(sequences, `7779;${known.nonce}`),
    commands: commands.map((body) => {
      const direct = traced(sequences, body)
      if (CONHOST_BARE_OSC_COMMANDS.includes(body) && bareSlots?.commands[body] && !hasDirectEntry(sequences, body)) {
        const [start, end] = bareSlots.commands[body]!
        const trace = sliceBetweenFences(sequences, start, end)
        return { ...direct, ...(trace !== undefined && { trace }) }
      }
      return direct
    }),
  }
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
  readonly known?: { readonly nonce: string; readonly sent: string; readonly title: string | undefined }
  /** How many events Windows itself says it lost, from the trace's first record. */
  readonly lost?: number
  /** The console's process: the only one whose trace holds this run's own made-up command. */
  readonly pid?: number
  /** Only that process' sequences. */
  readonly sequences?: readonly ConsoleSequence[]
  /** How many sequences each other process had; what they were is never kept. */
  readonly others?: Readonly<Record<number, number>>
  /** Fence pairs around the made-up bare-number control (`7779`) and each bare-number command (#34529 Piece 139). */
  readonly bareSlots?: {
    readonly control: readonly [string, string]
    readonly commands: Readonly<Record<string, readonly [string, string]>>
  }
  /** The first events as tracerpt wrote them, with every text taken out: kept when no console could be told apart. */
  readonly shape?: string
  readonly note?: string
}

const TITLE_READS = 20
const TITLE_GAP_MS = 50

/**
 * Trace the parser while a title, a made-up command and `commands` are sent, each once with BEL and once
 * with ESC \ at its end. `send` comes back when the console has answered a question asked after them. The session is
 * stopped even when sending fails.
 *
 * The raw trace holds the text of every console on the machine, and a run's folder can be read by others. So it lies
 * in a folder of its own outside the run's, and that is deleted before this returns.
 */
export async function lookAtConsoleTrace(options: {
  readonly nonce: string
  readonly commands: readonly string[]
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
  const original = await readTitle()
  // Keyword bit 32 and level 5 are what the parser asks for before it keeps a sequence's text. The first run (#34529)
  // broke off in the middle of its commands, so the buffers are large (1 MB, 32 to 64 of them) and lost events counted.
  const session = ["-p", PARSER, "0x100000000", "5", "-bs", "1024", "-nb", "32", "64"]
  if (!run("start", "logman.exe", ["start", SESSION, ...session, "-o", etl, "-ets"])) {
    // A start that reports an error can still have left a session behind.
    run("stop", "logman.exe", ["stop", SESSION, "-ets"])
    return { steps, note: "the trace could not be started" }
  }
  const sent = `terminfo-trace-${nonce}`
  let title: string | undefined
  let bareSlots: ConsoleTraceLook["bareSlots"]
  try {
    await send(both(`2;${sent}`))
    title = await readTitle()
    for (let read = 1; title !== sent && read < TITLE_READS; read++) {
      await new Promise((resolve) => setTimeout(resolve, TITLE_GAP_MS))
      title = await readTitle()
    }
    await send(both(`7779;${nonce}`))
    if (options.commands.some((body) => CONHOST_BARE_OSC_COMMANDS.includes(body))) {
      let fenceIndex = 0
      const nextFenceBody = () => `7779;${nonce}-b${fenceIndex++}`
      const sendFencedBare = async (body: string): Promise<readonly [string, string]> => {
        const start = nextFenceBody()
        const end = nextFenceBody()
        await send(`\x1b]${start}\x07${both(body)}\x1b]${end}\x07`)
        return [start, end]
      }
      // Classic conhost drops bare-number OSCs (no `;`) in `_EventOscParam` (v1.18–v1.20) before dispatch,
      // emitting only the trailing `\` of `ESC \` as `StateMachine_Sequence_OK` (run 53335887097). Bracket a
      // made-up bare number (`7779`) and only the fixed 4 rows (`CONHOST_BARE_OSC_COMMANDS`: 113, 114, 117, 119)
      // with unique `;`-delimited fences; other bare commands (`111`, `555`) stay on direct `both(body)` (#34529).
      const control = await sendFencedBare("7779")
      const bareCommands: Record<string, readonly [string, string]> = {}
      for (const body of options.commands) {
        if (CONHOST_BARE_OSC_COMMANDS.includes(body)) {
          if (!bareCommands[body]) bareCommands[body] = await sendFencedBare(body)
        } else {
          await send(both(body))
        }
      }
      bareSlots = { control, commands: bareCommands }
    } else {
      for (const body of options.commands) await send(both(body))
    }
  } finally {
    run("stop", "logman.exe", ["stop", SESSION, "-ets"])
    // A traced OSC 8 opens a link, and everything printed after it would belong to that link.
    const endLink = options.commands.some((body) => body.startsWith("8;")) ? both("8;;") : ""
    const restore = endLink + (original === undefined ? "" : `\x1b]2;${original}\x07`)
    if (restore) await send(restore)
  }
  const known = { nonce, sent, title }
  if (!run("read", "tracerpt.exe", [etl, "-o", xml, "-of", "XML", "-y"])) {
    return { steps, known, note: "the trace could not be read" }
  }
  const text = (options.readXml ?? readTraceXml)(xml)
  const all = consoleSequences(text)
  const counted = /<Data Name="EventsLost">\s*(\d+)\s*<\/Data>/.exec(text)?.[1]
  const lost = counted === undefined ? {} : { lost: Number(counted) }
  const others: Record<number, number> = {}
  const pid = all.find((sequence) => sequence.text.includes(`7779;${nonce}`))?.pid
  if (pid === undefined) {
    // Nothing of the content is kept then, because it could be another console's.
    const events = text.split("<Event ").length - 1
    const note = `this run's made-up command is in none of ${all.length} sequences, ${events} events`
    return { steps, known, ...lost, note, shape: eventShape(text) }
  }
  for (const other of all) if (other.pid !== pid) others[other.pid] = (others[other.pid] ?? 0) + 1
  return {
    steps,
    known,
    ...lost,
    pid,
    sequences: all.filter((sequence) => sequence.pid === pid),
    others,
    ...(bareSlots && { bareSlots }),
  }
}
