/**
 * What VS Code's and Cursor's own xterm.js parser logs about unknown OSC sequences (#34529).
 *
 * When launched with `--log debug`, xterm.js's InputHandler logs each unhandled OSC through VS Code's
 * terminalLogService into `<editorRunDirectory>/<vscode|cursor>-<runId>/logs/<timestamp>/terminal.log`:
 *   debug('Unknown OSC code: ', { identifier, action, data })
 * with `action` in `"START" | "PUT" | "END"`. Because xterm.js never logs the terminator (BEL vs ESC \),
 * every command is sent twice and bracketed with unique made-up marker commands (`7779;<nonce>-m<k>`).
 *
 * Privacy: the retained record keeps ONLY parsed unknown-OSC entries between this run's first and last
 * fence markers for OSC numbers this test itself sent, never unrelated log lines and never host paths.
 * The rules that turn this into a result live in probe-defs (`console-facts.ts`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { EDITOR_LOG_NOT_HANDLED, type ParserTraceReading, type TracedCommand } from "@terminfo/probe-defs"

export type EditorLogAppId = "com.microsoft.VSCode" | "cursor"
export type EditorLogAppName = "VS Code" | "Cursor"

export interface UnknownOscLogEntry {
  readonly identifier: number
  readonly data: string
  readonly completed: boolean
}

export interface EditorParserLogSlot {
  readonly body: string
  readonly belStart: string
  readonly belEnd: string
  readonly stStart: string
  readonly stEnd: string
}

export interface EditorParserLogKnown {
  readonly nonce: string
  readonly index: number
  readonly original: string | undefined
  readonly sentBel: string
  readonly afterBel: string | undefined
  readonly sentSt: string
  readonly afterSt: string | undefined
  readonly restored: string | undefined
  readonly effect: boolean
}

export interface EditorParserLogLook {
  readonly app: EditorLogAppName
  readonly logSwitch?: readonly ["--log", "debug"]
  readonly logLevel: "debug" | "not-enabled"
  readonly logFile: "terminal.log" | "absent"
  readonly known?: EditorParserLogKnown
  /** Parsed unknown-OSC entries strictly between this run's own start and end fences, for sent identifiers only. */
  readonly entries?: readonly UnknownOscLogEntry[]
  /** Fence marker names bounding each command's BEL and ST slots. */
  readonly slots?: readonly EditorParserLogSlot[]
  readonly unknownOscLineCount?: number
  /** Up to 2 redacted shapes of `Unknown OSC code:` lines when lines appeared but our final fence did not parse. */
  readonly shape?: readonly string[]
  readonly note?: string
}

const KNOWN_COLOR_INDEX = 200
const KNOWN_CANDIDATES = [
  ["rgb:11/22/33", "rgb:1111/2222/3333"],
  ["rgb:44/55/66", "rgb:4444/5555/6666"],
  ["rgb:77/88/99", "rgb:7777/8888/9999"],
] as const

const DEFAULT_WAIT_MS = 5_000
const DEFAULT_POLL_MS = 100

export function editorDisplayName(appId: EditorLogAppId): EditorLogAppName {
  return appId === "com.microsoft.VSCode" ? "VS Code" : "Cursor"
}

function editorDataPrefix(appId: EditorLogAppId): "vscode" | "cursor" {
  return appId === "com.microsoft.VSCode" ? "vscode" : "cursor"
}

/** Expand `rgb:r/g/b` channels (1–4 hex digits each) to canonical lowercase 16-bit `rgb:rrrr/gggg/bbbb`. */
export function normalizeRgb(value: string | undefined): string | undefined {
  if (!value) return undefined
  const match = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i.exec(value.trim())
  if (!match) return undefined
  const expand = (part: string) => {
    const lower = part.toLowerCase()
    if (lower.length === 1) return lower.repeat(4)
    if (lower.length === 2) return lower.repeat(2)
    if (lower.length === 3) return `${lower}${lower[0]}`
    return lower
  }
  return `rgb:${expand(match[1]!)}/${expand(match[2]!)}/${expand(match[3]!)}`
}

interface ParsedUnknownOscChunk {
  readonly identifier: number
  readonly action: "START" | "PUT" | "END"
  readonly data: unknown
}

function parseUnknownOscPayload(tail: string): ParsedUnknownOscChunk | undefined {
  const trimmed = tail.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  const candidate = Array.isArray(parsed) ? parsed[0] : parsed
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return undefined
  const record = candidate as Record<string, unknown>
  const rawId = record.identifier
  const identifier =
    typeof rawId === "number" ? rawId : typeof rawId === "string" && /^\d+$/.test(rawId) ? Number(rawId) : NaN
  const action = record.action
  if (!Number.isInteger(identifier) || (action !== "START" && action !== "PUT" && action !== "END")) {
    return undefined
  }
  return { identifier, action, data: record.data }
}

/** Reconstruct complete xterm.js `Unknown OSC code:` events (START -> PUT* -> END) from `terminal.log` text. */
export function parseUnknownOscLogEntries(text: string): {
  readonly entries: readonly UnknownOscLogEntry[]
  readonly unknownOscLineCount: number
  readonly rawUnknownLines: readonly string[]
} {
  const entries: UnknownOscLogEntry[] = []
  const rawUnknownLines: string[] = []
  let active: { identifier: number; chunks: string[] } | undefined
  for (const line of text.split(/\r?\n/)) {
    const markerIndex = line.indexOf("Unknown OSC code:")
    if (markerIndex === -1) continue
    rawUnknownLines.push(line)
    const chunk = parseUnknownOscPayload(line.slice(markerIndex + "Unknown OSC code:".length))
    if (!chunk) continue
    if (chunk.action === "START") {
      active = { identifier: chunk.identifier, chunks: [] }
    } else if (chunk.action === "PUT") {
      if (active && active.identifier === chunk.identifier && typeof chunk.data === "string") {
        active.chunks.push(chunk.data)
      }
    } else if (chunk.action === "END") {
      if (active && active.identifier === chunk.identifier) {
        entries.push({
          identifier: active.identifier,
          data: active.chunks.join(""),
          completed: chunk.data === true,
        })
        active = undefined
      }
    }
  }
  return { entries, unknownOscLineCount: rawUnknownLines.length, rawUnknownLines }
}

/** Keep only structural tokens of `Unknown OSC code:` lines (all string values replaced by length). */
function redactUnknownOscShape(lines: readonly string[]): readonly string[] {
  return lines.slice(0, 2).map((line) => {
    const idx = line.indexOf("Unknown OSC code:")
    const tail = idx === -1 ? line : line.slice(idx)
    return tail
      .replace(/"([^"\\]|\\.)*"/g, (quoted) => {
        const inner = quoted.slice(1, -1)
        if (/^(identifier|action|data|START|PUT|END)$/.test(inner)) return quoted
        return `"<len:${inner.length}>"`
      })
      .slice(0, 300)
  })
}

function parseOscBody(body: string): { readonly identifier: number; readonly data: string } | undefined {
  const semi = body.indexOf(";")
  const idPart = semi === -1 ? body : body.slice(0, semi)
  if (!/^\d+$/.test(idPart)) return undefined
  return { identifier: Number(idPart), data: semi === -1 ? "" : body.slice(semi + 1) }
}

function candidateTerminalLogPaths(editorRunDirectory: string, appId: EditorLogAppId, launchRunId: string): string[] {
  const logsRoot = join(editorRunDirectory, `${editorDataPrefix(appId)}-${launchRunId}`, "logs")
  if (!existsSync(logsRoot)) return []
  let entries: string[]
  try {
    entries = readdirSync(logsRoot)
  } catch {
    return []
  }
  // Timestamped log directories (`YYYYMMDDTHHMMSS`) sorted newest first.
  const dirs = [...entries].sort().reverse()
  const paths: string[] = []
  for (const entry of dirs) {
    const candidate = join(logsRoot, entry, "terminal.log")
    if (existsSync(candidate)) paths.push(candidate)
  }
  return paths
}

function findMarkerIndex(entries: readonly UnknownOscLogEntry[], markerData: string): number {
  let found = -1
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (entry.completed && entry.identifier === 7779 && entry.data === markerData) {
      if (found !== -1) return -2 // duplicated marker
      found = i
    }
  }
  return found
}

function slotBetween(
  entries: readonly UnknownOscLogEntry[],
  startMarker: string,
  endMarker: string,
): readonly UnknownOscLogEntry[] | undefined {
  const start = findMarkerIndex(entries, startMarker)
  const end = findMarkerIndex(entries, endMarker)
  if (start < 0 || end < 0 || start >= end) return undefined
  return entries.slice(start + 1, end)
}

function commandVerdictInSlot(
  slot: readonly UnknownOscLogEntry[] | undefined,
  identifier: number,
  expectedData: string,
): "OK" | "FAIL" | undefined {
  if (!slot) return undefined
  const matchingId = slot.filter((entry) => entry.identifier === identifier)
  if (matchingId.length === 0) return "OK"
  if (matchingId.some((entry) => entry.completed && entry.data === expectedData)) return "FAIL"
  // Ambiguous (incomplete END or mismatched payload for this identifier): never guess.
  return undefined
}

function knownVerdictInSlot(slot: readonly UnknownOscLogEntry[] | undefined): "OK" | "FAIL" | undefined {
  if (!slot) return undefined
  return slot.some((entry) => entry.identifier === 4) ? "FAIL" : "OK"
}

/** Convert an `EditorParserLogLook` into the shared `ParserTraceReading` graded by `gradeParserTrace`. */
export function editorParserTraceReading(look: EditorParserLogLook, commands: readonly string[]): ParserTraceReading {
  const { app, known, entries, slots, note } = look
  if (!known || !entries) {
    return { unavailable: `no parser log from ${app}: ${note ?? "nothing was read"}` }
  }
  const m = (k: number) => `${known.nonce}-m${k}`
  const knownBel = knownVerdictInSlot(slotBetween(entries, m(0), m(1)))
  const knownSt = knownVerdictInSlot(slotBetween(entries, m(1), m(2)))
  const unknownBel = commandVerdictInSlot(slotBetween(entries, m(2), m(3)), 7779, known.nonce)
  const unknownSt = commandVerdictInSlot(slotBetween(entries, m(3), m(4)), 7779, known.nonce)
  const byBody = new Map((slots ?? []).map((slot) => [slot.body, slot]))
  const gradedCommands: TracedCommand[] = commands.map((body) => {
    const slot = byBody.get(body)
    const parsed = parseOscBody(body)
    if (!slot || !parsed) return { body }
    const bel = commandVerdictInSlot(slotBetween(entries, slot.belStart, slot.belEnd), parsed.identifier, parsed.data)
    const st = commandVerdictInSlot(slotBetween(entries, slot.stStart, slot.stEnd), parsed.identifier, parsed.data)
    return { body, ...(bel && { bel }), ...(st && { st }) }
  })
  return {
    source: app,
    cardNote: EDITOR_LOG_NOT_HANDLED,
    known: {
      body: `4;${known.index};${known.sentBel}`,
      ...(knownBel && { bel: knownBel }),
      ...(knownSt && { st: knownSt }),
      effect: known.effect,
    },
    unknown: {
      body: `7779;${known.nonce}`,
      ...(unknownBel && { bel: unknownBel }),
      ...(unknownSt && { st: unknownSt }),
    },
    commands: gradedCommands,
  }
}

/**
 * Send fenced OSC controls and target commands (each once with BEL and once with ESC \) to VS Code or Cursor,
 * then wait for the final fence in `terminal.log` and return only this run's fenced unknown-OSC entries.
 */
export async function lookAtEditorParserLog(options: {
  readonly appId: EditorLogAppId
  readonly nonce: string
  readonly commands: readonly string[]
  readonly editorRunDirectory: string | undefined
  readonly launchRunId: string | undefined
  readonly logLevel?: string | undefined
  readonly send: (output: string) => Promise<void>
  readonly queryColor200: (terminator: "\x07" | "\x1b\\") => Promise<string | undefined>
  readonly readLogs?: () => readonly string[]
  readonly waitMs?: number
  readonly pollMs?: number
}): Promise<EditorParserLogLook> {
  const app = editorDisplayName(options.appId)
  const debugEnabled = options.logLevel === "debug"
  const header = {
    app,
    ...(debugEnabled && { logSwitch: ["--log", "debug"] as const }),
    logLevel: debugEnabled ? ("debug" as const) : ("not-enabled" as const),
  }
  if (!options.readLogs) {
    if (!options.editorRunDirectory || !isAbsolute(options.editorRunDirectory)) {
      return { ...header, logFile: "absent", note: "no private editor run directory was set for this launch" }
    }
    if (!options.launchRunId || !/^[0-9a-f-]+$/i.test(options.launchRunId)) {
      return { ...header, logFile: "absent", note: "no launch run id was set for this editor launch" }
    }
  }
  const { nonce, commands, send, queryColor200 } = options
  const m = (k: number) => `${nonce}-m${k}`
  const originalRaw = await queryColor200("\x07")
  const original = normalizeRgb(originalRaw)
  const distinct = KNOWN_CANDIDATES.filter(([, canonical]) => canonical !== original)
  const [sentBel, canonicalBel] = distinct[0]!
  const [sentSt, canonicalSt] = distinct[1]!

  let afterBel: string | undefined
  let afterSt: string | undefined
  let restored: string | undefined
  const slots: EditorParserLogSlot[] = []
  let fence = 0
  const emitFence = async (terminator: "\x07" | "\x1b\\") => {
    const label = m(fence++)
    await send(`\x1b]7779;${label}${terminator}`)
    return label
  }

  try {
    // Fence 0: start of this test's own window.
    await emitFence("\x07")
    // Slot 0: known OSC 4 with BEL.
    await send(`\x1b]4;${KNOWN_COLOR_INDEX};${sentBel}\x07`)
    afterBel = normalizeRgb(await queryColor200("\x07"))
    await emitFence("\x07")
    // Slot 1: known OSC 4 with ST.
    await send(`\x1b]4;${KNOWN_COLOR_INDEX};${sentSt}\x1b\\`)
    afterSt = normalizeRgb(await queryColor200("\x1b\\"))
    await emitFence("\x1b\\")
    // Slot 2: made-up OSC 7779 with BEL.
    await send(`\x1b]7779;${nonce}\x07`)
    await emitFence("\x07")
    // Slot 3: made-up OSC 7779 with ST.
    await send(`\x1b]7779;${nonce}\x1b\\`)
    let previous = await emitFence("\x1b\\")
    // Target commands: BEL then ST, each closed by a unique fence.
    for (const body of commands) {
      const belStart = previous
      await send(`\x1b]${body}\x07`)
      const belEnd = await emitFence("\x07")
      const stStart = belEnd
      await send(`\x1b]${body}\x1b\\`)
      const stEnd = await emitFence("\x1b\\")
      slots.push({ body, belStart, belEnd, stStart, stEnd })
      previous = stEnd
    }
  } finally {
    // Always restore palette index 200 even if sending or querying failed.
    try {
      await send(`\x1b]104;${KNOWN_COLOR_INDEX}\x07`)
      restored = normalizeRgb(await queryColor200("\x07"))
    } catch {
      // Best-effort restore: failure is reflected by `restored === undefined` -> `known.effect === false`.
    }
  }

  const effect =
    original !== undefined &&
    afterBel === canonicalBel &&
    afterSt === canonicalSt &&
    afterBel !== original &&
    afterSt !== original &&
    restored === original

  const known: EditorParserLogKnown = {
    nonce,
    index: KNOWN_COLOR_INDEX,
    original,
    sentBel,
    afterBel,
    sentSt,
    afterSt,
    restored,
    effect,
  }

  const startMarker = m(0)
  const finalMarker = m(fence - 1)
  const allowedIds = new Set<number>([4, 7779])
  for (const body of commands) {
    const parsed = parseOscBody(body)
    if (parsed) allowedIds.add(parsed.identifier)
  }

  const readLogContents = (): readonly string[] => {
    if (options.readLogs) return options.readLogs()
    const paths = candidateTerminalLogPaths(options.editorRunDirectory!, options.appId, options.launchRunId!)
    const contents: string[] = []
    for (const path of paths) {
      try {
        contents.push(readFileSync(path, "utf8"))
      } catch {
        // File disappeared or unreadable mid-poll; try next candidate or next poll tick.
      }
    }
    return contents
  }

  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const deadline = Date.now() + waitMs
  let sawLogFile = false
  let lastUnknownLines: readonly string[] = []
  let lastUnknownCount = 0

  while (true) {
    const texts = readLogContents()
    if (texts.length > 0) sawLogFile = true
    for (const text of texts) {
      const parsed = parseUnknownOscLogEntries(text)
      if (parsed.unknownOscLineCount > lastUnknownCount) {
        lastUnknownCount = parsed.unknownOscLineCount
        lastUnknownLines = parsed.rawUnknownLines
      }
      const startIdx = findMarkerIndex(parsed.entries, startMarker)
      const endIdx = findMarkerIndex(parsed.entries, finalMarker)
      if (startIdx >= 0 && endIdx > startIdx) {
        // Retain ONLY entries between this test's own start and end fences, and only for OSC numbers we sent.
        const scoped = parsed.entries.slice(startIdx, endIdx + 1).filter((entry) => allowedIds.has(entry.identifier))
        return {
          ...header,
          logFile: "terminal.log",
          known,
          entries: scoped,
          slots,
          unknownOscLineCount: parsed.unknownOscLineCount,
        }
      }
    }
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }

  const note = !sawLogFile
    ? "terminal.log was not found in the editor's launch log directory"
    : lastUnknownCount === 0
      ? `terminal.log had no "Unknown OSC code:" lines within ${waitMs}ms (log level: ${header.logLevel})`
      : `this run's fence markers did not appear among ${lastUnknownCount} "Unknown OSC code:" lines within ${waitMs}ms`
  return {
    ...header,
    logFile: sawLogFile ? "terminal.log" : "absent",
    known,
    unknownOscLineCount: lastUnknownCount,
    ...(lastUnknownLines.length > 0 && { shape: redactUnknownOscShape(lastUnknownLines) }),
    note,
  }
}
