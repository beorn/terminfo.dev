/**
 * What VS Code's and Cursor's own xterm.js parser logs about unknown OSC and CSI sequences (#34529).
 *
 * When launched with `--log debug`, xterm.js's InputHandler logs each unhandled OSC/CSI through the editor's
 * terminalLogService into `<editorRunDirectory>/<vscode|cursor>-<runId>/logs/<timestamp>/terminal.log`:
 * - VS Code: `Unknown OSC code:  [{"identifier":...,"action":"START"|"PUT"|"END",...}]` (readable text)
 *            `Unknown CSI code:  [{"identifier":"*x","params":[2]}]` (readable text)
 * - Cursor:  `Unknown OSC code:  ["{\"identifier\":...,\"action\":\"<5 chars>\"|\"<3 chars>\",...}"]`
 *            `Unknown CSI code:  ["{\"identifier\":\"<2 chars>\",\"params\":[2]}"]`
 *            (JSON string inside a 1-element list, with every string value redacted to `"<N chars>"`).
 *
 * Because xterm.js never logs the terminator (BEL vs ESC \) and Cursor redacts string payloads, BOTH
 * editors use one marker scheme: unique per-run made-up integer OSC numbers (`markerBase + 1 + k`)
 * bracketing every send, plus distinct made-up unknown controls (`markerBase` for OSC, `CSI 9999 * z` for CSI).
 * For OSC, readable `"text"` logs must match the exact payload string and redacted `"length"` logs must match
 * the exact payload length. For CSI (e.g. DECSACE `CSI 2 * x`), a target or made-up CSI slot counts ONLY when
 * **exactly one** unknown CSI line stands between its two OSC fences, with the exact expected `params` array
 * and either the exact `identifier` string (`"text"`) or its exact character length (`"length"`, e.g. `2` for
 * `"*x"` / `"*z"`), and both the known (`CSI 0 m`) and made-up (`CSI 9999 * z`) CSI controls behave as expected.
 * Otherwise the row stays Open.
 *
 * Privacy: the retained record keeps ONLY parsed entries between this run's first and last fence markers for
 * commands this test itself sent (with any unexpected CSI identifier redacted to its length), never unrelated
 * log lines and never host paths. The rules that turn this into a result live in probe-defs (`console-facts.ts`).
 */
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { EDITOR_LOG_NOT_HANDLED, type ParserTraceReading, type TracedCommand } from "@terminfo/probe-defs"

export type EditorLogAppId = "com.microsoft.VSCode" | "cursor"
export type EditorLogAppName = "VS Code" | "Cursor"
export type EditorLogPayloadMatch = "text" | "length"

export type UnknownOscLogEntry =
  | {
      readonly identifier: number
      readonly match: "text"
      readonly data: string
      readonly completed: boolean
    }
  | {
      readonly identifier: number
      readonly match: "length"
      readonly dataLength: number
      readonly completed: boolean
    }

export type UnknownCsiLogEntry =
  | {
      readonly kind: "csi"
      readonly match: "text"
      readonly identifier: string
      readonly params: readonly number[]
    }
  | {
      readonly kind: "csi"
      readonly match: "length"
      readonly identifierLength: number
      readonly params: readonly number[]
    }

export interface EditorCsiSpec {
  readonly body: string
  readonly sequence: string
  readonly identifier: string
  readonly params: readonly number[]
}

export interface EditorParserLogCsiSlot {
  readonly body: string
  readonly identifier: string
  readonly params: readonly number[]
  readonly start: number
  readonly end: number
}

export interface EditorParserLogCsiControls {
  readonly known: EditorParserLogCsiSlot
  readonly unknown: EditorParserLogCsiSlot
}

export interface EditorParserLogSlot {
  readonly body: string
  readonly belStart: number
  readonly belEnd: number
  readonly stStart: number
  readonly stEnd: number
}

export interface EditorParserLogKnown {
  readonly nonce: string
  readonly markerBase: number
  readonly index: number
  readonly original: string | undefined
  readonly sentBel: string
  readonly afterBel: string | undefined
  readonly sentSt: string
  readonly afterSt: string | undefined
  readonly restored: string | undefined
  readonly effect: boolean
}

export interface EditorParserLogEmptyUnknownSlot {
  readonly id: number
  readonly belStart: number
  readonly belEnd: number
  readonly stStart: number
  readonly stEnd: number
}

export interface EditorParserLogLook {
  readonly app: EditorLogAppName
  readonly logSwitch?: readonly ["--log", "debug"]
  readonly logLevel: "debug" | "not-enabled"
  readonly logFile: "terminal.log" | "absent"
  readonly payloadMatch?: EditorLogPayloadMatch
  readonly known?: EditorParserLogKnown
  /** Parsed unknown-OSC entries strictly between this run's own start and end fences, for sent identifiers only. */
  readonly entries?: readonly UnknownOscLogEntry[]
  /** Fence marker OSC numbers bounding each command's BEL and ST slots. */
  readonly slots?: readonly EditorParserLogSlot[]
  /** Fence slot for the bare (no-content) made-up unknown OSC, sent whenever any target command has no content (e.g. OSC 555). */
  readonly emptyUnknownSlot?: EditorParserLogEmptyUnknownSlot
  /** Fence slots for known and made-up CSI controls, sent whenever any target command is a CSI command. */
  readonly csiControls?: EditorParserLogCsiControls
  /** Fence slots for CSI target commands (e.g. `CSI 2 * x`). */
  readonly csiSlots?: readonly EditorParserLogCsiSlot[]
  /** Unknown CSI entries found strictly between each CSI slot's two OSC fences (`"known"`, `"unknown"`, or target body). */
  readonly csiSlotEntries?: Readonly<Record<string, readonly UnknownCsiLogEntry[]>>
  readonly unknownOscLineCount?: number
  readonly unknownCsiLineCount?: number
  /** Up to 2 redacted shapes of `Unknown OSC code:` lines when lines appeared but our final fence did not parse. */
  readonly shape?: readonly string[]
  readonly note?: string
}

const EDITOR_KNOWN_CSI_BODY = "CSI 0 m"
const EDITOR_UNKNOWN_CSI_BODY = "CSI 9999 * z"

const KNOWN_COLOR_INDEX = 200
const KNOWN_CANDIDATES = [
  ["rgb:11/22/33", "rgb:1111/2222/3333"],
  ["rgb:44/55/66", "rgb:4444/5555/6666"],
  ["rgb:77/88/99", "rgb:7777/8888/9999"],
] as const

const MARKER_BASE_MIN = 60_000
const MARKER_BASE_SPAN = 29_000

const DEFAULT_WAIT_MS = 5_000
const DEFAULT_POLL_MS = 100

/** Deterministic per-run base OSC number far from any known OSC code (unknown control = base, fences = base + 1 + k). */
export function editorLogMarkerBase(nonce: string): number {
  const digest = createHash("sha256").update(nonce).digest()
  return MARKER_BASE_MIN + (digest.readUInt32BE(0) % MARKER_BASE_SPAN)
}

function fenceIdFor(markerBase: number, index: number): number {
  return markerBase + 1 + index
}

function fenceLabelFor(nonce: string, markerBase: number, id: number): string {
  return `${nonce}-m${id - markerBase - 1}`
}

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

type ParsedUnknownOscChunk =
  | { readonly mode: "text"; readonly identifier: number; readonly action: "START" }
  | { readonly mode: "text"; readonly identifier: number; readonly action: "PUT"; readonly data: string }
  | { readonly mode: "text"; readonly identifier: number; readonly action: "END"; readonly completed: boolean }
  | { readonly mode: "length"; readonly identifier: number; readonly action: "START" }
  | { readonly mode: "length"; readonly identifier: number; readonly action: "PUT"; readonly dataLength: number }
  | { readonly mode: "length"; readonly identifier: number; readonly action: "END"; readonly completed: boolean }

const REDACTED_LEN_RE = /^<(\d+) chars>$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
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
  // Accept strictly the two observed editor log forms:
  // 1) a 1-element list containing the payload object (VS Code), or
  // 2) a 1-element list containing a JSON string whose parsed value is that object (Cursor).
  if (!Array.isArray(parsed) || parsed.length !== 1) return undefined
  const elem: unknown = parsed[0]
  let record: Record<string, unknown>
  if (isPlainObject(elem)) {
    record = elem
  } else if (typeof elem === "string") {
    let inner: unknown
    try {
      inner = JSON.parse(elem)
    } catch {
      return undefined
    }
    if (!isPlainObject(inner)) return undefined
    record = inner
  } else {
    return undefined
  }
  const rawId = record.identifier
  if (typeof rawId !== "number" || !Number.isInteger(rawId) || rawId < 0) return undefined
  const identifier = rawId
  const action = record.action
  if (action === "START" && record.data === undefined) {
    return { mode: "text", identifier, action: "START" }
  }
  if (action === "PUT" && typeof record.data === "string") {
    return { mode: "text", identifier, action: "PUT", data: record.data }
  }
  if (action === "END" && typeof record.data === "boolean") {
    return { mode: "text", identifier, action: "END", completed: record.data }
  }
  if (action === "<5 chars>" && record.data === undefined) {
    return { mode: "length", identifier, action: "START" }
  }
  if (action === "<3 chars>" && typeof record.data === "string") {
    const lenMatch = REDACTED_LEN_RE.exec(record.data)
    if (!lenMatch) return undefined
    return { mode: "length", identifier, action: "PUT", dataLength: Number(lenMatch[1]) }
  }
  if (action === "<3 chars>" && typeof record.data === "boolean") {
    return { mode: "length", identifier, action: "END", completed: record.data }
  }
  return undefined
}

function parseUnknownCsiPayload(tail: string): UnknownCsiLogEntry | undefined {
  const trimmed = tail.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) return undefined
  const elem: unknown = parsed[0]
  let record: Record<string, unknown>
  let redacted = false
  if (isPlainObject(elem)) {
    record = elem
  } else if (typeof elem === "string") {
    let inner: unknown
    try {
      inner = JSON.parse(elem)
    } catch {
      return undefined
    }
    if (!isPlainObject(inner)) return undefined
    record = inner
    redacted = true
  } else {
    return undefined
  }
  if (typeof record.identifier !== "string" || !Array.isArray(record.params)) return undefined
  const params: number[] = []
  for (const item of record.params) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0) return undefined
    params.push(item)
  }
  if (redacted) {
    const lenMatch = REDACTED_LEN_RE.exec(record.identifier)
    if (!lenMatch) return undefined
    return { kind: "csi", match: "length", identifierLength: Number(lenMatch[1]), params }
  }
  return { kind: "csi", match: "text", identifier: record.identifier, params }
}

/**
 * Parse a CSI command label (`"CSI 2 * x"`, `"CSI 0 m"`, `"CSI 9999 * z"`) into wire bytes and the
 * `{ identifier, params }` shape xterm.js logs in `InputHandler.ts` (`identToString(ident)`, `params.toArray()`).
 */
export function parseEditorCsiCommand(body: string): EditorCsiSpec | undefined {
  const match = /^CSI (?:([0-9;]+)\s+)?(?:([\x20-\x2f]+)\s+)?([\x40-\x7e])$/.exec(body)
  if (!match) return undefined
  const paramText = match[1] ?? ""
  const intermediates = match[2] ?? ""
  const finalByte = match[3]!
  const params = paramText ? paramText.split(";").map((part) => Number(part)) : []
  if (params.some((value) => !Number.isInteger(value) || value < 0)) return undefined
  return {
    body,
    sequence: `\x1b[${paramText}${intermediates}${finalByte}`,
    identifier: `${intermediates}${finalByte}`,
    params,
  }
}

type OrderedEditorLogEvent =
  | { readonly kind: "osc"; readonly entry: UnknownOscLogEntry }
  | { readonly kind: "csi"; readonly entry: UnknownCsiLogEntry }

/**
 * Reconstruct xterm.js `Unknown OSC code:` and `Unknown CSI code:` events in log order from `terminal.log` text.
 */
export function parseEditorParserLogEvents(text: string): {
  readonly events: readonly OrderedEditorLogEvent[]
  readonly entries: readonly UnknownOscLogEntry[]
  readonly unknownOscLineCount: number
  readonly unknownCsiLineCount: number
  readonly rawUnknownLines: readonly string[]
} {
  const events: OrderedEditorLogEvent[] = []
  const entries: UnknownOscLogEntry[] = []
  const rawUnknownLines: string[] = []
  let unknownCsiLineCount = 0
  let active:
    | { readonly identifier: number; readonly mode: "text"; readonly chunks: string[] }
    | { readonly identifier: number; readonly mode: "length"; length: number }
    | undefined
  for (const line of text.split(/\r?\n/)) {
    const oscMarkerIndex = line.indexOf("Unknown OSC code:")
    if (oscMarkerIndex !== -1) {
      rawUnknownLines.push(line)
      const chunk = parseUnknownOscPayload(line.slice(oscMarkerIndex + "Unknown OSC code:".length))
      if (!chunk) continue
      if (chunk.action === "START") {
        active =
          chunk.mode === "text"
            ? { identifier: chunk.identifier, mode: "text", chunks: [] }
            : { identifier: chunk.identifier, mode: "length", length: 0 }
      } else if (chunk.action === "PUT") {
        if (active && active.identifier === chunk.identifier && active.mode === chunk.mode) {
          if (active.mode === "text" && chunk.mode === "text") active.chunks.push(chunk.data)
          else if (active.mode === "length" && chunk.mode === "length") active.length += chunk.dataLength
        }
      } else if (chunk.action === "END") {
        if (active && active.identifier === chunk.identifier && active.mode === chunk.mode) {
          const entry: UnknownOscLogEntry =
            active.mode === "text"
              ? {
                  identifier: active.identifier,
                  match: "text",
                  data: active.chunks.join(""),
                  completed: chunk.completed,
                }
              : {
                  identifier: active.identifier,
                  match: "length",
                  dataLength: active.length,
                  completed: chunk.completed,
                }
          entries.push(entry)
          events.push({ kind: "osc", entry })
          active = undefined
        }
      }
      continue
    }
    const csiMarkerIndex = line.indexOf("Unknown CSI code:")
    if (csiMarkerIndex !== -1) {
      unknownCsiLineCount += 1
      const csi = parseUnknownCsiPayload(line.slice(csiMarkerIndex + "Unknown CSI code:".length))
      if (csi) events.push({ kind: "csi", entry: csi })
    }
  }
  return { events, entries, unknownOscLineCount: rawUnknownLines.length, unknownCsiLineCount, rawUnknownLines }
}

/** Reconstruct complete xterm.js `Unknown OSC code:` events (START -> PUT* -> END) from `terminal.log` text. */
export function parseUnknownOscLogEntries(text: string): {
  readonly entries: readonly UnknownOscLogEntry[]
  readonly unknownOscLineCount: number
  readonly rawUnknownLines: readonly string[]
} {
  const { entries, unknownOscLineCount, rawUnknownLines } = parseEditorParserLogEvents(text)
  return { entries, unknownOscLineCount, rawUnknownLines }
}

function entryMatchesPayload(entry: UnknownOscLogEntry, expectedData: string): boolean {
  return entry.match === "text" ? entry.data === expectedData : entry.dataLength === expectedData.length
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

function findMarkerIndex(entries: readonly UnknownOscLogEntry[], markerId: number, expectedLabel: string): number {
  let found = -1
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (entry.completed && entry.identifier === markerId && entryMatchesPayload(entry, expectedLabel)) {
      if (found !== -1) return -2 // duplicated marker
      found = i
    }
  }
  return found
}

function slotBetween(
  entries: readonly UnknownOscLogEntry[],
  nonce: string,
  markerBase: number,
  startId: number,
  endId: number,
): readonly UnknownOscLogEntry[] | undefined {
  const start = findMarkerIndex(entries, startId, fenceLabelFor(nonce, markerBase, startId))
  const end = findMarkerIndex(entries, endId, fenceLabelFor(nonce, markerBase, endId))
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
  if (matchingId.some((entry) => entry.completed && entryMatchesPayload(entry, expectedData))) return "FAIL"
  // Ambiguous (incomplete END or mismatched payload text/length for this identifier): never guess.
  return undefined
}

function findEventMarkerIndex(
  events: readonly OrderedEditorLogEvent[],
  markerId: number,
  expectedLabel: string,
): number {
  let found = -1
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!
    if (
      ev.kind === "osc" &&
      ev.entry.completed &&
      ev.entry.identifier === markerId &&
      entryMatchesPayload(ev.entry, expectedLabel)
    ) {
      if (found !== -1) return -2 // duplicated marker
      found = i
    }
  }
  return found
}

function csiEntriesBetweenFences(
  events: readonly OrderedEditorLogEvent[],
  nonce: string,
  markerBase: number,
  startId: number,
  endId: number,
  expectedIdentifiers: ReadonlySet<string>,
): readonly UnknownCsiLogEntry[] | undefined {
  const start = findEventMarkerIndex(events, startId, fenceLabelFor(nonce, markerBase, startId))
  const end = findEventMarkerIndex(events, endId, fenceLabelFor(nonce, markerBase, endId))
  if (start < 0 || end < 0 || start >= end) return undefined
  const out: UnknownCsiLogEntry[] = []
  for (const ev of events.slice(start + 1, end)) {
    if (ev.kind !== "csi") continue
    if (ev.entry.match === "text" && !expectedIdentifiers.has(ev.entry.identifier)) {
      // Never retain unexpected text identifiers verbatim; redact to length so privacy holds and the check still fails.
      out.push({
        kind: "csi",
        match: "length",
        identifierLength: ev.entry.identifier.length,
        params: ev.entry.params,
      })
    } else {
      out.push(ev.entry)
    }
  }
  return out
}

function numbersEqual(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, idx) => value === right[idx])
}

/**
 * Grade one CSI slot between its two OSC fences (#34529 Piece 129 C12):
 * - 0 unknown CSI entries -> `"OK"` (handled / not logged as unknown)
 * - Exactly 1 unknown CSI entry matching the run's uniform payloadMatch mode, exact `params`, and exact
 *   `identifier` (`"text"` in VS Code) or exact `identifier.length` (`"length"` in Cursor) -> `"FAIL"`
 * - Any other count (e.g. >= 2 lines) or mismatching identifier/length/params/mode -> `undefined` (Open).
 */
function csiVerdictInSlot(
  slotEntries: readonly UnknownCsiLogEntry[] | undefined,
  slot: Pick<EditorParserLogCsiSlot, "identifier" | "params">,
  payloadMatch: EditorLogPayloadMatch,
): "OK" | "FAIL" | undefined {
  if (!slotEntries) return undefined
  if (slotEntries.length === 0) return "OK"
  if (slotEntries.length !== 1) return undefined
  const only = slotEntries[0]!
  if (only.match !== payloadMatch) return undefined
  if (!numbersEqual(only.params, slot.params)) return undefined
  if (only.match === "text") {
    return only.identifier === slot.identifier ? "FAIL" : undefined
  }
  return only.identifierLength === slot.identifier.length ? "FAIL" : undefined
}

function knownVerdictInSlot(slot: readonly UnknownOscLogEntry[] | undefined): "OK" | "FAIL" | undefined {
  if (!slot) return undefined
  return slot.some((entry) => entry.identifier === 4) ? "FAIL" : "OK"
}

function uniformPayloadMatch(entries: readonly UnknownOscLogEntry[]): EditorLogPayloadMatch | undefined {
  if (entries.length === 0) return undefined
  const first = entries[0]!.match
  return entries.every((entry) => entry.match === first) ? first : undefined
}

/** Convert an `EditorParserLogLook` into the shared `ParserTraceReading` graded by `gradeParserTrace`. */
export function editorParserTraceReading(look: EditorParserLogLook, commands: readonly string[]): ParserTraceReading {
  const { app, known, entries, slots, emptyUnknownSlot, csiControls, csiSlots, csiSlotEntries, note } = look
  if (!known || !entries) {
    return { unavailable: `no parser log from ${app}: ${note ?? "nothing was read"}` }
  }
  const payloadMatch = uniformPayloadMatch(entries)
  if (!payloadMatch || (look.payloadMatch !== undefined && look.payloadMatch !== payloadMatch)) {
    return { unavailable: `no parser log from ${app}: mixed or unknown payload match mode` }
  }
  const { nonce, markerBase } = known
  if (commands.length > 0 && commands.every((body) => body.startsWith("CSI "))) {
    if (!csiControls || !csiSlots || !csiSlotEntries) {
      return { unavailable: `no parser log from ${app}: CSI controls were not collected`, asked: false }
    }
    const csiByBody = new Map(csiSlots.map((slot) => [slot.body, slot]))
    if (!commands.every((body) => csiByBody.has(body))) {
      return { unavailable: `no parser log from ${app}: this CSI command was not sent`, asked: false }
    }
    // Verify the OSC fences bracketing each CSI slot exist cleanly in `entries` as well.
    const fencePresent = (slot: EditorParserLogCsiSlot) =>
      slotBetween(entries, nonce, markerBase, slot.start, slot.end) !== undefined
    const knownCsi = fencePresent(csiControls.known)
      ? csiSlotEntries.known !== undefined && csiSlotEntries.known.length === 0
        ? ("OK" as const)
        : csiSlotEntries.known !== undefined
          ? ("FAIL" as const)
          : undefined
      : undefined
    const unknownCsi = fencePresent(csiControls.unknown)
      ? csiVerdictInSlot(csiSlotEntries.unknown, csiControls.unknown, payloadMatch)
      : undefined
    const gradedCsi: TracedCommand[] = commands.map((body) => {
      const slot = csiByBody.get(body)
      if (!slot || !fencePresent(slot)) return { body }
      const verdict = csiVerdictInSlot(csiSlotEntries[body], slot, payloadMatch)
      return { body, ...(verdict && { csi: verdict }) }
    })
    return {
      source: app,
      cardNote: EDITOR_LOG_NOT_HANDLED,
      known: {
        body: csiControls.known.body,
        ...(knownCsi && { csi: knownCsi }),
        effect: known.effect,
      },
      unknown: {
        body: csiControls.unknown.body,
        ...(unknownCsi && { csi: unknownCsi }),
      },
      commands: gradedCsi,
    }
  }
  const unknownId = markerBase
  const f = (k: number) => fenceIdFor(markerBase, k)
  const knownBel = knownVerdictInSlot(slotBetween(entries, nonce, markerBase, f(0), f(1)))
  const knownSt = knownVerdictInSlot(slotBetween(entries, nonce, markerBase, f(1), f(2)))
  const contentUnknownBel = commandVerdictInSlot(slotBetween(entries, nonce, markerBase, f(2), f(3)), unknownId, nonce)
  const contentUnknownSt = commandVerdictInSlot(slotBetween(entries, nonce, markerBase, f(3), f(4)), unknownId, nonce)
  // An empty-body command (no `;`, e.g. OSC 555) needs a made-up unknown command of the SAME empty form:
  // a made-up command with content proves nothing about one without content (#34529, @cpo/term 3d2d7c10).
  const needsEmptyUnknown = commands.some((body) => !body.includes(";"))
  const needsContentUnknown = commands.some((body) => body.includes(";")) || !needsEmptyUnknown
  const emptyUnknownBel = emptyUnknownSlot
    ? commandVerdictInSlot(
        slotBetween(entries, nonce, markerBase, emptyUnknownSlot.belStart, emptyUnknownSlot.belEnd),
        emptyUnknownSlot.id,
        "",
      )
    : undefined
  const emptyUnknownSt = emptyUnknownSlot
    ? commandVerdictInSlot(
        slotBetween(entries, nonce, markerBase, emptyUnknownSlot.stStart, emptyUnknownSlot.stEnd),
        emptyUnknownSlot.id,
        "",
      )
    : undefined
  const combineVerdict = (a: "OK" | "FAIL" | undefined, b: "OK" | "FAIL" | undefined): "OK" | "FAIL" | undefined =>
    a === "FAIL" && b === "FAIL" ? "FAIL" : a === "OK" || b === "OK" ? "OK" : undefined
  const unknownBody = needsEmptyUnknown
    ? emptyUnknownSlot
      ? String(emptyUnknownSlot.id)
      : `${markerBase - 1}`
    : `${unknownId};${nonce}`
  const unknownBel =
    needsEmptyUnknown && needsContentUnknown
      ? combineVerdict(contentUnknownBel, emptyUnknownBel)
      : needsEmptyUnknown
        ? emptyUnknownBel
        : contentUnknownBel
  const unknownSt =
    needsEmptyUnknown && needsContentUnknown
      ? combineVerdict(contentUnknownSt, emptyUnknownSt)
      : needsEmptyUnknown
        ? emptyUnknownSt
        : contentUnknownSt
  const byBody = new Map((slots ?? []).map((slot) => [slot.body, slot]))
  if (slots && (commands.length === 0 || !commands.every((body) => byBody.has(body)))) {
    return { unavailable: `no parser log from ${app}: this command was not sent`, asked: false }
  }
  const gradedCommands: TracedCommand[] = commands.map((body) => {
    const slot = byBody.get(body)
    const parsed = parseOscBody(body)
    if (!slot || !parsed) return { body }
    const bel = commandVerdictInSlot(
      slotBetween(entries, nonce, markerBase, slot.belStart, slot.belEnd),
      parsed.identifier,
      parsed.data,
    )
    const st = commandVerdictInSlot(
      slotBetween(entries, nonce, markerBase, slot.stStart, slot.stEnd),
      parsed.identifier,
      parsed.data,
    )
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
      body: unknownBody,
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
  const uniqueCommands = [...new Set(commands)]
  const oscCommands = uniqueCommands.filter((body) => !body.startsWith("CSI "))
  const csiCommands = uniqueCommands.filter((body) => body.startsWith("CSI "))
  const markerBase = editorLogMarkerBase(nonce)
  const unknownId = markerBase
  const hasEmptyCommand = oscCommands.some((body) => !body.includes(";"))
  const emptyUnknownId = markerBase - 1
  const originalRaw = await queryColor200("\x07")
  const original = normalizeRgb(originalRaw)
  const distinct = KNOWN_CANDIDATES.filter(([, canonical]) => canonical !== original)
  const [sentBel, canonicalBel] = distinct[0]!
  const [sentSt, canonicalSt] = distinct[1]!

  let afterBel: string | undefined
  let afterSt: string | undefined
  let restored: string | undefined
  const slots: EditorParserLogSlot[] = []
  let emptyUnknownSlot: EditorParserLogEmptyUnknownSlot | undefined
  let csiControls: EditorParserLogCsiControls | undefined
  let csiSlots: EditorParserLogCsiSlot[] | undefined
  let fence = 0
  const emitFence = async (terminator: "\x07" | "\x1b\\") => {
    const id = fenceIdFor(markerBase, fence++)
    const label = fenceLabelFor(nonce, markerBase, id)
    await send(`\x1b]${id};${label}${terminator}`)
    return id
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
    // Slot 2: made-up unknown OSC with content, BEL.
    await send(`\x1b]${unknownId};${nonce}\x07`)
    await emitFence("\x07")
    // Slot 3: made-up unknown OSC with content, ST.
    await send(`\x1b]${unknownId};${nonce}\x1b\\`)
    let previous = await emitFence("\x1b\\")
    // When any target command has no content (e.g. OSC 555), also test a bare made-up unknown OSC of the same form.
    if (hasEmptyCommand) {
      const belStart = previous
      await send(`\x1b]${emptyUnknownId}\x07`)
      const belEnd = await emitFence("\x07")
      const stStart = belEnd
      await send(`\x1b]${emptyUnknownId}\x1b\\`)
      const stEnd = await emitFence("\x1b\\")
      emptyUnknownSlot = { id: emptyUnknownId, belStart, belEnd, stStart, stEnd }
      previous = stEnd
    }
    // Target OSC commands: BEL then ST, each closed by a unique numeric fence.
    for (const body of oscCommands) {
      const belStart = previous
      await send(`\x1b]${body}\x07`)
      const belEnd = await emitFence("\x07")
      const stStart = belEnd
      await send(`\x1b]${body}\x1b\\`)
      const stEnd = await emitFence("\x1b\\")
      slots.push({ body, belStart, belEnd, stStart, stEnd })
      previous = stEnd
    }
    // When any target command is a CSI command (e.g. DECSACE `CSI 2 * x`), send known (`CSI 0 m`) and made-up
    // (`CSI 9999 * z`) CSI controls plus each target CSI command, each bracketed by two unique OSC fences.
    if (csiCommands.length > 0) {
      const sendCsiSlot = async (spec: EditorCsiSpec): Promise<EditorParserLogCsiSlot> => {
        const start = previous
        await send(spec.sequence)
        const end = await emitFence("\x07")
        previous = end
        return { body: spec.body, identifier: spec.identifier, params: spec.params, start, end }
      }
      const knownSlot = await sendCsiSlot(parseEditorCsiCommand(EDITOR_KNOWN_CSI_BODY)!)
      const unknownSlot = await sendCsiSlot(parseEditorCsiCommand(EDITOR_UNKNOWN_CSI_BODY)!)
      csiControls = { known: knownSlot, unknown: unknownSlot }
      csiSlots = []
      for (const body of csiCommands) {
        const spec = parseEditorCsiCommand(body)
        if (!spec) continue
        csiSlots.push(await sendCsiSlot(spec))
      }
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
    markerBase,
    index: KNOWN_COLOR_INDEX,
    original,
    sentBel,
    afterBel,
    sentSt,
    afterSt,
    restored,
    effect,
  }

  const startMarkerId = fenceIdFor(markerBase, 0)
  const startMarkerLabel = fenceLabelFor(nonce, markerBase, startMarkerId)
  const finalMarkerId = fenceIdFor(markerBase, fence - 1)
  const finalMarkerLabel = fenceLabelFor(nonce, markerBase, finalMarkerId)
  const allowedIds = new Set<number>([4, unknownId, ...(hasEmptyCommand ? [emptyUnknownId] : [])])
  for (let k = 0; k < fence; k++) allowedIds.add(fenceIdFor(markerBase, k))
  for (const body of oscCommands) {
    const parsed = parseOscBody(body)
    if (parsed) allowedIds.add(parsed.identifier)
  }
  const expectedCsiIdentifiers = new Set<string>([
    ...(csiControls ? [csiControls.known.identifier, csiControls.unknown.identifier] : []),
    ...(csiSlots ?? []).map((slot) => slot.identifier),
  ])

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
  let lastUnknownCsiCount = 0

  while (true) {
    const texts = readLogContents()
    if (texts.length > 0) sawLogFile = true
    for (const text of texts) {
      const parsed = parseEditorParserLogEvents(text)
      if (parsed.unknownOscLineCount > lastUnknownCount) {
        lastUnknownCount = parsed.unknownOscLineCount
        lastUnknownLines = parsed.rawUnknownLines
      }
      if (parsed.unknownCsiLineCount > lastUnknownCsiCount) {
        lastUnknownCsiCount = parsed.unknownCsiLineCount
      }
      const startIdx = findMarkerIndex(parsed.entries, startMarkerId, startMarkerLabel)
      const endIdx = findMarkerIndex(parsed.entries, finalMarkerId, finalMarkerLabel)
      if (startIdx >= 0 && endIdx > startIdx) {
        // Retain ONLY entries between this test's own start and end fences, and only for OSC numbers we sent.
        const scoped = parsed.entries.slice(startIdx, endIdx + 1).filter((entry) => allowedIds.has(entry.identifier))
        const payloadMatch = uniformPayloadMatch(scoped)
        if (payloadMatch) {
          let csiSlotEntries: Record<string, readonly UnknownCsiLogEntry[]> | undefined
          if (csiControls && csiSlots) {
            csiSlotEntries = {}
            const recordSlot = (key: string, slot: EditorParserLogCsiSlot) => {
              const items = csiEntriesBetweenFences(
                parsed.events,
                nonce,
                markerBase,
                slot.start,
                slot.end,
                expectedCsiIdentifiers,
              )
              if (items !== undefined) csiSlotEntries![key] = items
            }
            recordSlot("known", csiControls.known)
            recordSlot("unknown", csiControls.unknown)
            for (const slot of csiSlots) recordSlot(slot.body, slot)
          }
          return {
            ...header,
            logFile: "terminal.log",
            payloadMatch,
            known,
            entries: scoped,
            slots,
            ...(emptyUnknownSlot && { emptyUnknownSlot }),
            ...(csiControls && { csiControls }),
            ...(csiSlots && { csiSlots }),
            ...(csiSlotEntries && { csiSlotEntries }),
            unknownOscLineCount: parsed.unknownOscLineCount,
            ...(parsed.unknownCsiLineCount > 0 && { unknownCsiLineCount: parsed.unknownCsiLineCount }),
          }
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
    ...(lastUnknownCsiCount > 0 && { unknownCsiLineCount: lastUnknownCsiCount }),
    ...(lastUnknownLines.length > 0 && { shape: redactUnknownOscShape(lastUnknownLines) }),
    note,
  }
}
