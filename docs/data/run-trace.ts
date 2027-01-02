/**
 * Stored-run traces (#30565). For each run a reader can open a result from, one lazy document holds the
 * stored record of every cell as a public card may show it. @cto's rulings 3f4b1d98 and 2239262c (one document
 * per displayed run) set what it publishes without review, and 0e2bbcf6 sets what a card may show; docs/api.md
 * "Evidence and publication" states the same contract for API readers.
 *
 * Published: each cell's outcome or status, assertion type and reason code; the bytes the probe wrote; each
 * query's sequence and reason; the headless parser state; each assertion's kind and expected text; a query's
 * `match` only when it fits a reply shape its feature declares (evidence-messages.ts `REPLY_SHAPES`), a live
 * assertion's `observed` only where `OBSERVED_SHAPES` declares one; and `evidence`, the one or two sentences
 * evidence-messages.ts words from the stored record (#37341).
 * Never published here: notes, assertion actions, ungraded diagnostics, screenshots and frames, and every read
 * window (a key named `raw` or `rawBase64`, or ending in `Raw`, at any depth). A cell carries no path, so no
 * path reaches a trace.
 */
import { createHash } from "node:crypto"
import type {
  ProbeResult,
  ProbeAssertion,
  PixelObservationFrame,
  TextCellsObservationFrame,
} from "../../packages/probe-defs/src/types.ts"
import {
  cachedCropPng,
  cropDecodedPng,
  cropReadCellsFromDecoded,
  cropTerminalGridFromDecoded,
  decodePngBytes,
  describeCellRegion,
  type CachedCroppedPng,
  type CroppedPng,
  type DecodedPng,
} from "./crop-png.ts"
import type { TraceCaptureImage, TraceCaptures } from "./evidence-reader.ts"
import {
  cmuxNotificationSteps,
  evidenceFacts,
  evidenceSentences,
  OBSERVED_SHAPES,
  REPLY_SHAPES,
  replyPublishable,
  type StoredEvidence,
  type StoredQuery,
} from "./evidence-messages.ts"
import type { CurrentSelectedVersion, SelectedVersion } from "./selected-results.ts"
import { isPublishedStatus } from "./app-cells.ts"

/** A read window: terminal reply bytes, never published. */
const READ_WINDOW = /(?:^raw|Raw)(?:Base64)?$/
/** A reason code; free-text reasons remain private. */
const REASON_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

interface TraceQuery {
  sequence: string
  reason?: string
  /** The parsed reply, or null when nothing matched (a sentinel or a timeout). */
  match?: string[] | null
}

interface TraceEvent {
  kind: string
  sequence?: string
  reason?: string
  match?: string[] | null
}

interface TraceAssertion {
  kind: ProbeAssertion["kind"]
  expected: string
  observed?: string
}

interface TraceRecord {
  reason?: string
  /** One or two plain sentences on what the test observed, worded at build time (evidence-messages.ts). */
  evidence?: string[]
  writes?: string[]
  queries?: TraceQuery[]
  events?: TraceEvent[]
  /** A headless engine's state as the run stored it, read windows removed. */
  parserState?: unknown
  /** Allowlisted verbatim parser/app log line for report-reader probes (Style 5, #38269). */
  logLine?: string
  /** The reply the status was decided from, when the stored assertion names it. */
  decidingReply?: string
  /** Allowlisted probe-owned clipboard read-back nonce for OSC 52 write probes (Style 5, #38269). */
  clipboardRead?: string
  /** Closed reason slug explaining why an untestable cell could not be tested automatically (Style 5, #38269). */
  untestableCause?: string
  /** Cropped screen capture images emitted under /api/v3/captures/<sha256>.png (#38269). */
  captures?: TraceCaptures
  /** The input the run stored for the tested event itself (not the control click); null when none came back. */
  storedReport?: string | null
  /** True when the run stored that the command left the screen or the app state as it was. */
  unchanged?: boolean
  /** True when the run stored an answer the card may not print: bytes that are not text the test sent. */
  withheldReply?: boolean
  assertions: TraceAssertion[]
}

interface CurrentTraceCell extends TraceRecord {
  status: ProbeResult["status"]
  assertionType?: ProbeResult["assertionType"]
}

export interface TraceDocument<Cell> {
  source?: CurrentSelectedVersion["source"]
  version: 1
  runId: string
  runSha256: string
  measuredAt: string
  sourceRevision: string | null
  /** The identity the run recorded for itself, and this build's identity-rule check of a stored run (#34617). */
  identity: { recorded: string; currentRuleCheck?: TraceIdentityRuleCheck }
  featureResults: Record<string, Cell>
}

/**
 * At trace build, the run's retained identity evidence matched this build's identity rule (#34617, @cto
 * 34617-current-rule-contract-go-1347). Present only on a stored run whose check matched; absent is no claim.
 * It claims neither historical admission nor origin control.
 */
export interface TraceIdentityRuleCheck {
  checkedAt: "build"
  rule: string
  /** 12-hex fingerprint of the identity rule's source closure (corpus-placement identityRuleRevision). */
  ruleRevision: string
  da1?: string
  xtversion?: string
  receipt?: { cfBundleShortVersionString: string }
  executable?: { version: string; sha256: string }
}
export type CurrentTraceDocument = TraceDocument<CurrentTraceCell>

function withoutReadWindows(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutReadWindows)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !READ_WINDOW.test(key))
      .map(([key, child]) => [key, withoutReadWindows(child)]),
  )
}

/** True when a nested subcheck/measurement object carries an undecided internal status (#37341 Q4). */
function isUndecidedSubcheck(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.status === "string" && !isPublishedStatus(record.status)) return true
  const measurement = record.measurement
  if (measurement !== null && typeof measurement === "object" && !Array.isArray(measurement)) {
    const mStatus = (measurement as Record<string, unknown>).status
    if (typeof mStatus === "string" && !isPublishedStatus(mStatus)) return true
  }
  return false
}

/** A library's OSC colour reply, `ESC ] Ps [; index] ; rgb:r/g/b ST`: its colour value is the public reading (#38799). */
const LIBRARY_COLOUR_REPLY =
  /^\x1b\]\d+(?:;\d+)?;(rgb:[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4})(?:\x07|\x1b\\)$/

/**
 * Public headless parser state: read windows and undecided subcheck records removed before hashing. A
 * headless library has no terminal behind it, so a read window that holds only an OSC colour reply keeps its
 * colour under the plain key (`originalRaw` → `original: "rgb:…"`); any other read window stays private.
 */
function publicParserState(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.filter((item) => !isUndecidedSubcheck(item)).map(publicParserState)
  }
  if (value === null || typeof value !== "object") return value
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (isUndecidedSubcheck(child)) continue
    if (READ_WINDOW.test(key)) {
      const colour = typeof child === "string" ? LIBRARY_COLOUR_REPLY.exec(child)?.[1] : undefined
      const plain = key.replace(/Raw$/, "")
      if (colour !== undefined && plain !== key && !(plain in value)) out[plain] = colour
      continue
    }
    out[key] = publicParserState(child)
  }
  return out
}

/**
 * A stored reply is JSON or plain text, and plain text is a reply in its own right. Text that starts like
 * JSON must parse: published raw, it would carry its read windows (2026-10-21: all 141,699 such stored
 * replies and observed values parse).
 */
function storedJson(text: string, where: string): { value: unknown } | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined
  try {
    return { value: JSON.parse(text) }
  } catch (error) {
    throw new Error(`${where}: stored text starts like JSON but does not parse: ${(error as Error).message}`)
  }
}

/** Stored text without read windows: a JSON object or array is written again without them. */
function publishedText(text: string, where: string): string {
  const stored = storedJson(text, where)
  return stored ? JSON.stringify(withoutReadWindows(stored.value)) : text
}

function strings(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${where}: expected a list of strings`)
  }
  return value as string[]
}

function optionalString(value: unknown, where: string): string | undefined {
  if (value !== undefined && typeof value !== "string") throw new Error(`${where}: expected a string`)
  return value
}

/** A live probe's stored exchange, read in full for the evidence template; publication is decided per value. */
interface StoredExchange {
  writes?: string[]
  queries?: StoredQuery[]
  events?: Array<TraceEvent & Pick<StoredQuery, "timeoutMs" | "sentinel">>
  /** The exchange's other stored keys (captures, clipboard, title reads), read windows removed. */
  extra: Record<string, unknown>
}

const EXCHANGE_KEYS = new Set(["writes", "queries", "events"])

/**
 * A reply that arrived with the device check's answer in the middle of it: xterm fetches the clipboard while it already
 * answers the check, so the run stored `ESC ]52;c;` + `ESC [?64;…c` + the text + BEL as "nothing matched". Without that
 * answer the bytes are one whole reply to the query, and the card must not say that none came (#45888, Dec 28).
 */
function interruptedReply(sequence: string | undefined, raw: unknown): string[] | undefined {
  if (sequence === undefined || typeof raw !== "string") return undefined
  const parts = /^(\x1b\][0-9]+;[^\x07\x1b]*)\x1b\[\?[0-9;]*c([^\x07\x1b]*(?:\x07|\x1b\\))$/.exec(raw)
  if (parts === null) return undefined
  const code = /^\x1b\][0-9]+;/.exec(raw)![0]
  return sequence.startsWith(code) ? [`${parts[1]}${parts[2]}`] : undefined
}

/** A live probe's stored exchange: the bytes it wrote and each query it made, in order. */
function exchange(value: unknown, where: string): StoredExchange | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const stored = value as Record<string, unknown>
  if (stored.writes === undefined && stored.queries === undefined && stored.events === undefined) return undefined
  const match = (raw: unknown, at: string): { match?: string[] | null } =>
    raw === undefined
      ? {}
      : // A part of the pattern that didn't occur in the reply is stored as null.
        { match: raw === null ? null : strings(Array.isArray(raw) ? raw.map((part) => part ?? "") : raw, at) }
  const item = (raw: unknown, at: string): Record<string, unknown> => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${at}: expected an object`)
    return raw as Record<string, unknown>
  }
  const list = (raw: unknown, at: string): unknown[] => {
    if (!Array.isArray(raw)) throw new Error(`${at}: expected a list`)
    return raw
  }
  const timing = (query: Record<string, unknown>): Pick<StoredQuery, "timeoutMs" | "sentinel"> => ({
    ...(typeof query.timeoutMs === "number" && { timeoutMs: query.timeoutMs }),
    ...(query.sentinel !== undefined &&
      query.sentinel !== null &&
      typeof query.sentinel === "object" && {
        sentinel: { graceMs: (query.sentinel as { graceMs?: number }).graceMs },
      }),
  })
  const writes = stored.writes === undefined ? undefined : strings(stored.writes, `${where}.writes`)
  const queries =
    stored.queries === undefined
      ? undefined
      : list(stored.queries, `${where}.queries`).map((raw, index): StoredQuery => {
          const at = `${where}.queries[${index}]`
          const query = item(raw, at)
          const sequence = optionalString(query.sequence, `${at}.sequence`)
          if (sequence === undefined) throw new Error(`${at}: query has no sequence`)
          const late = query.match === null ? interruptedReply(sequence, query.raw) : undefined
          if (late !== undefined) return { sequence, reason: "reply", match: late, ...timing(query) }
          const reason = optionalString(query.reason, `${at}.reason`)
          return {
            sequence,
            ...(reason !== undefined && { reason }),
            ...match(query.match, `${at}.match`),
            ...timing(query),
          }
        })
  const events =
    stored.events === undefined
      ? undefined
      : list(stored.events, `${where}.events`).map((raw, index) => {
          const at = `${where}.events[${index}]`
          const event = item(raw, at)
          const kind = optionalString(event.kind, `${at}.kind`)
          if (kind === undefined) throw new Error(`${at}: event has no kind`)
          const sequence = optionalString(event.sequence, `${at}.sequence`)
          const late = event.match === null ? interruptedReply(sequence, event.raw) : undefined
          if (late !== undefined) return { kind, sequence, reason: "reply", match: late, ...timing(event) }
          const reason = optionalString(event.reason, `${at}.reason`)
          return {
            kind,
            ...(sequence !== undefined && { sequence }),
            ...(reason !== undefined && { reason }),
            ...match(event.match, `${at}.match`),
            ...timing(event),
          }
        })
  const extra = Object.fromEntries(
    Object.entries(stored)
      .filter(([key]) => !EXCHANGE_KEYS.has(key) && !READ_WINDOW.test(key))
      .map(([key, child]) => {
        const text = typeof child === "string" ? storedJson(child, `${where}.${key}`) : undefined
        return [key, withoutReadWindows(text ? text.value : child)]
      }),
  )
  return { ...(writes && { writes }), ...(queries && { queries }), ...(events && { events }), extra }
}

/**
 * The published form of a stored exchange: sequences and reasons, and a reply only when it fits its feature's
 * declared shape. Keep `events` alone only when it equals `writes` plus `queries` in order (2026-10-21 census:
 * 55,983 of 55,983 exchanges with `events`); otherwise keep all three.
 */
function publishedExchange(
  stored: StoredExchange,
  publishable: (reply: string) => boolean,
): Pick<TraceRecord, "writes" | "queries" | "events"> {
  const shown = (match: string[] | null | undefined): { match?: string[] | null } =>
    match === undefined ? {} : match === null || match[0] === undefined || publishable(match[0]) ? { match } : {}
  const writes = stored.writes
  const queries = stored.queries?.map(({ sequence, reason, match }): TraceQuery => ({
    sequence,
    ...(reason !== undefined && { reason }),
    ...shown(match),
  }))
  const events = stored.events?.map(({ kind, sequence, reason, match }): TraceEvent => ({
    kind,
    ...(sequence !== undefined && { sequence }),
    ...(reason !== undefined && { reason }),
    ...shown(match),
  }))
  const eventsEqualWritesAndQueries =
    events !== undefined &&
    events.every((event) => event.kind === "write" || event.kind === "query") &&
    JSON.stringify(events.filter((event) => event.kind === "write")) ===
      JSON.stringify((writes ?? []).map((sequence) => ({ kind: "write", sequence }))) &&
    JSON.stringify(events.filter((event) => event.kind === "query")) ===
      JSON.stringify((queries ?? []).map((query) => ({ kind: "query", ...query })))
  if (eventsEqualWritesAndQueries) return { events }
  return { ...(writes && { writes }), ...(queries && { queries }), ...(events && { events }) }
}

/**
 * The reply the status was decided from, when the stored assertion names it. A live probe keeps the reads it compares
 * in the assertion's observed record, and a read it recorded in its callback (a placement ack, an animation command)
 * is the same kind of read. Only an already-publishable reply is named, so this adds no value the trace does not
 * already show: it points at one of its own queries, or at the readback the probe itself compared.
 */
/** The stored field each feature's verdict compares, where the feature's own name does not say it. */
const DECISIVE_READ_FIELD: Readonly<Record<string, string>> = {
  "extensions.osc30001-color-stack-push": "restored",
  "extensions.osc30101-color-stack-pop": "restored",
  "modes.application-cursor": "set",
  "modes.auto-wrap": "set",
  // The key was read before the mode, with it on, and after the reset; the last one decides.
  "reset.soft": "after",
}

function decidingReply(
  stored: StoredExchange | undefined,
  assertions: readonly TraceAssertion[],
  callback?: unknown,
  featureId?: string,
): string | undefined {
  if (!stored) return undefined
  const norm = (value: string): string =>
    value
      .replace(/^(?:\x1b\[\?[0-9;]+c)+/, "")
      .replace(/(?:\x1b\\|\x07)$/, "")
      .trim()
  // A reply carries its full text and its own captures: the capture is what an observed record usually quotes
  // (rgb:1212/3434/5656), while the full text is what the card prints (\x1b]10;rgb:1212/3434/5656\x1b\\).
  const replies: Array<{ full: string; keys: readonly string[] }> = []
  const addReply = (match: readonly unknown[] | null | undefined): void => {
    if (typeof match?.[0] !== "string") return
    const keys = match.filter((part): part is string => typeof part === "string").map(norm)
    replies.push({ full: match[0], keys })
  }
  if (stored.events !== undefined) {
    for (const event of stored.events) if (event.kind === "query") addReply(event.match)
  } else {
    for (const query of stored.queries ?? []) addReply(query.match)
  }
  // Reads the probe recorded in its callback: a pasted image's acknowledgement, an animation command's refusal.
  if (callback !== null && typeof callback === "object" && !Array.isArray(callback)) {
    const recorded = (callback as { replies?: unknown }).replies
    if (Array.isArray(recorded)) {
      for (const reply of recorded) {
        const readback =
          reply !== null && typeof reply === "object" ? (reply as { readback?: unknown }).readback : undefined
        if (readback === null || typeof readback !== "object") continue
        const { match, raw } = readback as { match?: unknown; raw?: unknown }
        if (Array.isArray(match)) addReply(match)
        else if (typeof raw === "string") addReply([raw])
      }
    }
  }
  if (replies.length < 2) return undefined
  // The observed record is walked depth-first, so a nested readback's text is a window like a top-level value.
  const windows: string[] = []
  const collect = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.length > 1) windows.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
    } else if (value !== null && typeof value === "object") {
      for (const item of Object.values(value as Record<string, unknown>)) collect(item)
    }
  }
  // A record that names which of its fixtures it read — pop: "restored", popFixture: {restored} — names the decisive
  // window itself; when several are named, the feature's own name (color-stack-pop) picks it, not a sibling fixture.
  const named: Array<{ key: string; value: string }> = []
  for (const assertion of assertions) {
    if (typeof assertion.observed !== "string" || !assertion.observed.trimStart().startsWith("{")) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(assertion.observed)
    } catch {
      // silent-fallback-allow: an observed record that is not JSON names no read window
      continue
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const record = parsed as Record<string, unknown>
    const decisive = featureId === undefined ? undefined : DECISIVE_READ_FIELD[featureId]
    const readings = record.readings
    const decisiveRead =
      decisive !== undefined && readings !== null && typeof readings === "object" && !Array.isArray(readings)
        ? (readings as Record<string, unknown>)[decisive]
        : undefined
    const readRaw =
      typeof decisiveRead === "string"
        ? decisiveRead
        : decisiveRead !== null && typeof decisiveRead === "object"
          ? (decisiveRead as { raw?: unknown }).raw
          : undefined
    if (decisive !== undefined && typeof readRaw === "string" && readRaw.length > 1)
      named.push({ key: decisive, value: readRaw })
    for (const [key, value] of Object.entries(record)) {
      if (typeof value !== "string") continue
      const fixture = record[`${key}Fixture`]
      if (fixture === null || typeof fixture !== "object" || Array.isArray(fixture)) continue
      const read = (fixture as Record<string, unknown>)[value]
      if (typeof read === "string" && read.length > 1) named.push({ key, value: read })
    }
    const bare = decisive === undefined ? undefined : record[decisive]
    if (typeof bare === "string" && bare.length > 1) named.push({ key: decisive!, value: bare })
    collect(parsed)
  }
  const tail = featureId?.split(".").at(-1)?.split("-").at(-1)
  const matching = (window: string): string | undefined => {
    const wanted = norm(window)
    if (!wanted) return undefined
    for (const reply of replies) if (reply.keys.includes(wanted)) return reply.full
    return undefined
  }
  const decisive = DECISIVE_READ_FIELD[featureId ?? ""]
  const chosen =
    decisive === undefined ? [] : named.filter((entry) => entry.key === decisive).map((entry) => entry.value)
  const own = named.filter((entry) => tail !== undefined && entry.key === tail).map((entry) => entry.value)
  const rest = named.filter((entry) => tail === undefined || entry.key !== tail).map((entry) => entry.value)
  for (const window of [...chosen, ...own, ...rest]) {
    const reply = matching(window)
    if (reply !== undefined) return reply
  }
  // A record that compares several reads starts from a baseline and then reads again after its own changes. The card
  // shows the last read that differs from that baseline: the read taken with the command in effect, not the setup
  // before it or the probe's teardown after it.
  const first = windows[0] === undefined ? undefined : norm(windows[0])
  for (let i = windows.length - 1; i >= 0; i--) {
    const window = windows[i]
    if (window === undefined || norm(window) === first) continue
    const reply = matching(window)
    if (reply !== undefined) return reply
  }
  for (const window of [...windows].reverse()) {
    const reply = matching(window)
    if (reply !== undefined) return reply
  }
  // A cursor-position read is stored as a row and column, not as the reply's text: the card must show the report
  // the probe compared, not the checks it made before the command.
  const positions: Array<[number, number]> = []
  const collectPositions = (value: unknown, sink: Array<[number, number]> = positions): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectPositions(item, sink)
      return
    }
    if (value === null || typeof value !== "object") return
    const record = value as Record<string, unknown>
    if (Number.isSafeInteger(record.row) && Number.isSafeInteger(record.col)) {
      sink.push([record.row as number, record.col as number])
    }
    for (const item of Object.values(record)) collectPositions(item, sink)
  }
  for (const assertion of assertions) {
    if (typeof assertion.observed !== "string" || !assertion.observed.trimStart().startsWith("{")) continue
    try {
      collectPositions(JSON.parse(assertion.observed))
    } catch {
      // silent-fallback-allow: an observed record that is not JSON names no read window
    }
  }
  const decisivePositions: Array<[number, number]> = []
  if (decisive !== undefined) {
    for (const assertion of assertions) {
      if (typeof assertion.observed !== "string" || !assertion.observed.trimStart().startsWith("{")) continue
      try {
        const parsed: unknown = JSON.parse(assertion.observed)
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue
        const window = (parsed as Record<string, unknown>)[decisive]
        if (window !== undefined) collectPositions(window, decisivePositions)
      } catch {
        // silent-fallback-allow: an observed record that is not JSON names no read window
      }
    }
  }
  for (const [row, col] of [...decisivePositions].reverse()) {
    for (const reply of replies) {
      const cpr = /^\x1b\[(\d+);(\d+)R$/.exec(reply.full)
      if (cpr && Number(cpr[1]) === row && Number(cpr[2]) === col) return reply.full
    }
  }
  for (const [row, col] of positions.reverse()) {
    for (const reply of replies) {
      const cpr = /^\x1b\[(\d+);(\d+)R$/.exec(reply.full)
      if (cpr && Number(cpr[1]) === row && Number(cpr[2]) === col) return reply.full
    }
  }
  return undefined
}

const DECIDED = new Set<ProbeResult["status"]>(["supported", "unsupported", "untestable"])

/** The stored JSON under one raw-reply key, or undefined when the run kept none or kept plain text. */
function storedRecord(raw: Readonly<Record<string, string>>, key: string, where: string): unknown {
  const text = raw[key]
  return text === undefined ? undefined : storedJson(text, `${where}.${key}`)?.value
}

/** The probe context calls that hand the library bytes; the first argument is what was fed. */
const FED_CALL_PATHS: ReadonlySet<string> = new Set([
  "context.feed",
  "context.feedCapture",
  "context.queryWithSentinelOutcome",
])

/**
 * The bytes a headless probe fed its library, in call order, read from the run's call log (#38788, @cto 0bd4d1a5).
 * Undefined when the run has no call log for this feature (it predates the log); a present log whose fed call
 * carries no string fails the build, since the card would otherwise show fewer bytes than were fed.
 */
function libraryFedWrites(
  raw: Readonly<Record<string, string>>,
  featureId: string,
  where: string,
): string[] | undefined {
  const key = `${featureId}.callLog`
  const log = storedRecord(raw, key, where)
  if (log === undefined) return undefined
  const calls = (log as { calls?: unknown }).calls
  if (!Array.isArray(calls)) throw new Error(`${where}.${key}: the call log has no calls array`)
  return calls.flatMap((call: unknown, index) => {
    const { path, args } = (call ?? {}) as { path?: unknown; args?: unknown }
    if (typeof path !== "string" || !FED_CALL_PATHS.has(path)) return []
    const fed = Array.isArray(args) ? args[0] : undefined
    if (typeof fed !== "string") throw new Error(`${where}.${key}.calls[${index}]: ${path} carries no fed string`)
    return fed.length > 0 ? [fed] : []
  })
}

function isPixelFrame(frame: NonNullable<ProbeResult["frames"]>[number]): frame is PixelObservationFrame {
  return frame.kind !== "text-cells" && typeof frame.ref === "string" && frame.ref.startsWith("sha256:")
}

function registerCapture(captureImages: Map<string, string>, cropped: CachedCroppedPng): TraceCaptureImage {
  const url = `/api/v3/captures/${cropped.sha256}.png`
  if (!captureImages.has(url)) captureImages.set(url, cropped.blobPath)
  return { url, sha256: cropped.sha256, width: cropped.width, height: cropped.height }
}

function isTextCellsFrame(frame: NonNullable<ProbeResult["frames"]>[number]): frame is TextCellsObservationFrame {
  return frame.kind === "text-cells" && typeof frame.ref === "string" && frame.ref.startsWith("sha256:")
}

function sliceTextCells(
  rawText: string,
  rect: { top: number; left: number; bottom: number; right: number },
): { textCells: string; regionText: string } | undefined {
  const rows = rawText.replace(/\r\n/g, "\n").split("\n")
  const top = Math.max(1, rect.top)
  const bottom = Math.min(rows.length, Math.max(top, rect.bottom))
  const left = Math.max(1, rect.left)
  const right = Math.max(left, rect.right)
  const sliced: string[] = []
  for (let r = top - 1; r < bottom && sliced.length < 6; r++) {
    const line = rows[r] ?? ""
    sliced.push(line.slice(left - 1, right).slice(0, 60))
  }
  const textCells = sliced.join("\n")
  if (textCells.length === 0) return undefined
  const rowPart = top === bottom ? `row ${top}` : `rows ${top}–${bottom}`
  const colPart = left === right ? `column ${left}` : `columns ${left}–${right}`
  return { textCells, regionText: `${rowPart}, ${colPart}` }
}

/** Mode 47 passes by the screen it brings back; whether the second screen keeps its text doesn't count (#45557). */
const NAMED_PART: Readonly<Record<string, string>> = {
  "modes.altscreen-1047": "clear-on-exit",
  "modes.altscreen-47": "",
}

/**
 * A save can only be seen by restoring it, so these tests first check the restore and then save a second value. Their
 * last round decides, for Supported and Unsupported alike; the earlier ones pass with a terminal that keeps only the first value
 * (page review of Dec 28, #45888).
 */
const DECIDING_ROUND: Readonly<Record<string, RegExp>> = {
  "modes.xtpushcolors": / PUSH fixture\b/,
  "modes.xtpushsgr": / PUSH fixture\b/,
  "modes.xtsave": / overwrite test$/,
}

/**
 * A capture probe that measures in parts labels each part's frames "<feature> <part>: …", in run order. The result's
 * reason starts with the label of the part that decided it; that part's pictures and steps are the ones the card shows.
 * A supported result whose reason names no part shows the part its feature is named after, where it has one.
 */
export function decidingPart(
  result: Pick<ProbeResult, "frames" | "reason"> & Partial<Pick<ProbeResult, "featureId" | "status">>,
): { prefix: string; name: string; index: number; of: number } | undefined {
  const prefixes: string[] = []
  for (const frame of result.frames ?? []) {
    const cut = frame.label.indexOf(": ")
    const prefix = cut < 0 ? undefined : frame.label.slice(0, cut)
    if (prefix !== undefined && !prefixes.includes(prefix)) prefixes.push(prefix)
  }
  if (prefixes.length < 2) return undefined
  const named =
    result.status === "supported" && result.featureId !== undefined ? NAMED_PART[result.featureId] : undefined
  const round = result.featureId === undefined ? undefined : DECIDING_ROUND[result.featureId]
  const prefix =
    prefixes.filter((p) => result.reason?.startsWith(`${p}:`)).sort((a, b) => b.length - a.length)[0] ??
    (round && prefixes.findLast((p) => round.test(p))) ??
    (named !== undefined && prefixes.includes(`${result.featureId} ${named}`.trim())
      ? `${result.featureId} ${named}`.trim()
      : undefined)
  if (prefix === undefined) return undefined
  const name = prefix.slice(prefix.indexOf(" ") + 1)
  return { prefix, name: prefix.includes(" ") ? name : "", index: prefixes.indexOf(prefix), of: prefixes.length }
}
/**
 * An Unsupported reverse video whose text can't be seen any more: the background stayed and the character below the
 * tested cells, readable before, took its color (#44175, cmux 0.65.2). 40 and 16 are the limits for readable text in
 * probe-defs region-readback.ts (INK_CONTRAST_FLOOR, INK_PIXEL_FLOOR).
 */
export function textTurnedInvisible(result: Pick<ProbeResult, "featureId" | "status" | "frames">): boolean {
  if (result.featureId !== "modes.reverse-video" || result.status !== "unsupported") return false
  const witness = (step: string) =>
    result.frames?.filter(isPixelFrame).find((f) => f.label === `modes.reverse-video: ${step} — paint witness`)
      ?.rendering
  const before = witness("pre-edit seed")
  const after = witness("post-sequence target")
  if (!before || !after || before.contrast < 40 || before.inkCount < 16) return false
  return after.background === before.background && after.contrast < 40
}

const COLOR_RESET_ROWS: ReadonlySet<string> = new Set(["extensions.osc104-reset-palette", "extensions.osc110-reset-fg"])

/**
 * A color reset decided by pictures (#44175) paints the same cells three times under the same frame names: a made-up
 * command, the set color, and the sample behind the reset. The first target is therefore the made-up command's, in the
 * original color, and "expected frame" is a blue contrast sample, never what the test waits for (#45920). Actual is the
 * picture the result names; Expected is the sample from before the color was set.
 */
export function colorResetPictures(
  result: Pick<ProbeResult, "featureId" | "frames"> & { readonly screenshotRef?: string | undefined },
): { target: PixelObservationFrame; expected: PixelObservationFrame } | undefined {
  if (result.featureId === undefined || !COLOR_RESET_ROWS.has(result.featureId)) return undefined
  const pixels = (result.frames ?? []).filter(isPixelFrame).filter((f) => f.regionRectangle !== undefined)
  const targets = pixels.filter((f) => f.role === "target")
  const target = targets.find((f) => f.ref === result.screenshotRef)
  const expected = pixels.find((f) => /: pre-edit seed$/.test(f.label))
  return targets.length === 3 && target && expected ? { target, expected } : undefined
}

/**
 * Two tests whose first picture doesn't show what the card says (page review of Dec 26, #45888). Blinking text is
 * sampled over seconds, and the first sample may catch it hidden: the one that shows it is the same picture as the
 * unstyled text. Ligatures are read letter by letter: the same screenshot is also stored with the whole row marked.
 */
export function tellingPicture(
  featureId: string | undefined,
  pixels: readonly PixelObservationFrame[],
): PixelObservationFrame | undefined {
  const targets = pixels.filter((f) => f.role === "target" && f.regionRectangle !== undefined)
  if (featureId === "sgr.blink") {
    const unstyled = pixels.find((f) => f.role === "control" && f.label === "Unstyled text sample")
    return unstyled && targets.find((f) => f.ref === unstyled.ref)
  }
  if (featureId === "extensions.font-ligatures") {
    return pixels.find((f) => /: target stability$/.test(f.label) && f.ref === targets[0]?.ref)
  }
  return undefined
}

/**
 * Item 5 (#38269): crop read-cell and terminal-grid-only PNGs from a decided screen-capture cell,
 * or extract the captured text-cell slice for terminals captured as text snapshots (e.g. Terminal.app macOS).
 * Strict zero-leak rule:
 *   - When `cellCrop` calibration is recorded: emit `observed` (read cells clamped strictly inside the grid)
 *     and `full` (whole terminal cell grid ONLY — never window titlebar or desktop).
 *   - When `cellCrop` is absent on Linux Xvfb (no window chrome): emit `observed` from `regionRectangle` only,
 *     never `full`.
 *   - Never emit any uncropped screenshot, and never emit macOS/Windows captures without `cellCrop`.
 */
function extractCellCaptures(
  version: Pick<CurrentSelectedVersion, "runId" | "subject" | "readArtifact" | "readTextArtifact">,
  result: ProbeResult,
  captureImages: Map<string, string>,
): TraceCaptures | undefined {
  if (!result.frames || result.frames.length === 0) return undefined
  const part = decidingPart(result)
  const pixelFrames = version.readArtifact
    ? result.frames.filter((f) => isPixelFrame(f) && (!part || f.label.startsWith(`${part.prefix}: `)))
    : []
  const nonWitnessPixels = pixelFrames.filter((f) => !/paint witness|—\s*baseline/i.test(f.label))
  const reset = colorResetPictures(result)
  const target =
    reset?.target ??
    tellingPicture(result.featureId, nonWitnessPixels) ??
    nonWitnessPixels.find((f) => f.role === "target" && f.regionRectangle !== undefined) ??
    nonWitnessPixels.find((f) => f.regionRectangle !== undefined)
  if (target && target.regionRectangle && version.readArtifact) {
    // Keep decoded RGBA buffers scoped to this single cell (at most target + expected frames) so heap never grows.
    const cellDecoded = new Map<string, DecodedPng>()
    const crop = (ref: string, spec: readonly unknown[], cut: (png: DecodedPng) => CroppedPng): TraceCaptureImage => {
      // Opened even when its crop is cached: the cache must not hide a lost or changed screenshot (#47628).
      const bytes = version.readArtifact!(ref)
      const cropped = cachedCropPng(JSON.stringify(spec), () => {
        const decoded = cellDecoded.get(ref) ?? decodePngBytes(bytes)
        cellDecoded.set(ref, decoded)
        return cut(decoded)
      })
      return registerCapture(captureImages, cropped)
    }

    const cropFrame = (frame: PixelObservationFrame): TraceCaptureImage | undefined => {
      if (!frame.regionRectangle) return undefined
      if (frame.cellCrop?.grid) {
        const gridCrop = {
          origin: frame.cellCrop.origin,
          cell: frame.cellCrop.cell,
          grid: frame.cellCrop.grid,
        }
        return crop(frame.ref, ["read-cells", frame.ref, frame.regionRectangle, gridCrop], (png) =>
          cropReadCellsFromDecoded(png, frame.regionRectangle!, gridCrop),
        )
      }
      if (version.subject.os === "linux" && frame.regionRectangle.width > 0 && frame.regionRectangle.height > 0) {
        return crop(frame.ref, ["linux-region", frame.ref, frame.regionRectangle], (png) =>
          cropDecodedPng(png, frame.regionRectangle!),
        )
      }
      return undefined
    }

    const expectedFrame =
      reset?.expected ??
      nonWitnessPixels.find(
        (f) => f.role === "control" && /expected frame$/i.test(f.label.trim()) && f.regionRectangle !== undefined,
      )
    const expected = expectedFrame ? cropFrame(expectedFrame) : undefined

    if (target.cellCrop?.grid) {
      const gridCrop = {
        origin: target.cellCrop.origin,
        cell: target.cellCrop.cell,
        grid: target.cellCrop.grid,
      }
      const observed = crop(target.ref, ["read-cells", target.ref, target.regionRectangle, gridCrop], (png) =>
        cropReadCellsFromDecoded(png, target.regionRectangle!, gridCrop),
      )
      const full = crop(target.ref, ["terminal-grid", target.ref, gridCrop], (png) =>
        cropTerminalGridFromDecoded(png, gridCrop),
      )
      const regionText = describeCellRegion(target.regionRectangle, gridCrop)
      return { observed, full, ...(expected && { expected }), regionText }
    }

    // Older Linux Xvfb runs without cellCrop carry a tight regionRectangle inside the borderless terminal window.
    if (version.subject.os === "linux") {
      const observed = cropFrame(target)
      if (observed) return { observed, ...(expected && { expected }) }
    }
  }

  // Live text-cell captures (e.g. Terminal.app macOS AppleScript text snapshots): slice cellRectangle only.
  if (version.readTextArtifact) {
    const textFrames = result.frames.filter(isTextCellsFrame)
    const textTarget =
      textFrames.find((f) => f.role === "target" && f.cellRectangle !== undefined) ??
      textFrames.find((f) => f.cellRectangle !== undefined)
    if (textTarget && textTarget.cellRectangle) {
      const rawText = version.readTextArtifact(textTarget.ref).toString("utf8")
      const sliced = sliceTextCells(rawText, textTarget.cellRectangle)
      if (sliced) return sliced
    }
  }

  return undefined
}

const ALLOWED_APP_LOG_PATTERNS: readonly RegExp[] = [
  /^\[PARSE ERROR\] (?:Ignoring|Unknown) OSC [A-Za-z0-9 _;:,=./-]{1,120}$/,
  /^WARN wezterm_term::terminalstate::performer > Unhandled OSC [A-Za-z0-9 _;:,=./-]{1,120}$/,
  /^warning\(io_handler\): [A-Za-z0-9 _()-]{1,120}$/,
  /^\[DEBUG\] \[vte\] \[unhandled [a-z_]+\]: [A-Za-z0-9 _\[\]',.;:=-]{1,120}(?: at line \d+)?$/,
  /^\[DEBUG\] \[vte\] \[unhandled osc_dispatch\]: \[\['6''3''3'\],\['P'\],\['C''w''d''=''\/''t''m''p'\],?\](?: at line \d+)?$/,
  /^\[DEBUG\] \[vte\] \[unhandled osc_dispatch\]: \[\['7'\],\['f''i''l''e'':''\/''\/''l''o''c''a''l''h''o''s''t''\/''t''e''r''m''i''n''f''o''-''c''w''d'\],?\](?: at line \d+)?$/,
]
const FORBIDDEN_APP_LOG_PATH = /(?:\/nix\/|\/home\/|\/Users\/|\/hh\/|\/var\/)/i

/**
 * Extract one allowlisted verbatim app-log line from a `reader: "report"` assertion's target phase
 * (Style 5, #38269). Strips timing prefixes, excludes calibration/sentinel 7654/7655 lines and any
 * host/store paths, and returns undefined if no line fits the closed parser-log grammar.
 */
export function extractAppLogLine(
  assertions: ReadonlyArray<Pick<ProbeAssertion, "observed">>,
  featureId: string,
): string | undefined {
  const featureHints: string[] = []
  if (featureId.includes("highlight-bg")) featureHints.push("highlight_background")
  if (featureId.includes("highlight-fg")) featureHints.push("highlight_foreground")
  if (featureId.includes("pointer-fg")) featureHints.push("pointer_foreground")
  if (featureId.includes("pointer-bg")) featureHints.push("pointer_background")

  for (const assertion of assertions) {
    if (typeof assertion.observed !== "string" || !assertion.observed.includes('"reader":"report"')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(assertion.observed)
    } catch {
      // silent-fallback-allow: non-JSON assertion.observed is not a structured report-reader record
      continue
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const rec = parsed as {
      reader?: unknown
      target?: { code?: unknown }
      detail?: { phases?: Array<{ name?: unknown; appended?: unknown; sentinel?: unknown }> }
    }
    if (rec.reader !== "report" || !Array.isArray(rec.detail?.phases)) continue
    const targetPhase = rec.detail.phases.find((p) => p && p.name === "target")
    if (!targetPhase || typeof targetPhase.appended !== "string") continue
    const sentinel = typeof targetPhase.sentinel === "string" ? targetPhase.sentinel : "7655"
    const targetCode = typeof rec.target?.code === "string" ? rec.target.code : undefined

    const candidates: string[] = []
    for (const rawLine of targetPhase.appended.split(/\r?\n/)) {
      const cleaned = rawLine
        .trim()
        .replace(/^\[\d+(?:\.\d+)?s?\]\s*/, "")
        .replace(/^\d{2}:\d{2}:\d{2}\.\d+\s+/, "")
        .replace(/\s+/g, " ")
        .trim()
      if (!cleaned || cleaned.includes(sentinel) || cleaned.includes("7655") || cleaned.includes("7654")) continue
      const unquoted = cleaned.replaceAll("'", "")
      if (unquoted.includes(sentinel) || unquoted.includes("7655") || unquoted.includes("7654")) continue
      if (FORBIDDEN_APP_LOG_PATH.test(cleaned) || FORBIDDEN_APP_LOG_PATH.test(unquoted)) continue
      if (ALLOWED_APP_LOG_PATTERNS.some((pattern) => pattern.test(cleaned))) {
        candidates.push(cleaned)
      }
    }
    if (candidates.length === 0) continue
    for (const hint of featureHints) {
      const hit = candidates.find((c) => c.toLowerCase().includes(hint))
      if (hit) return hit
    }
    if (targetCode) {
      const codeRe = new RegExp(`\\b${targetCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`)
      const hit = candidates.find((c) => codeRe.test(c) || codeRe.test(c.replaceAll("'", "")))
      if (hit) return hit
    }
    return candidates[0]
  }
  return undefined
}

const CLIPBOARD_NONCE_RE = /^terminfo-osc52-[0-9a-f-]{36}$/

/**
 * Extract the probe's own verified OSC 52 write nonce from clipboard assertions (Style 5, #38269).
 * Only emits when the read-back string matches our own UUID nonce grammar AND its base64 encoding was
 * written by this probe, guaranteeing zero user clipboard data can ever leak.
 */
export function extractClipboardReadNonce(
  assertions: ReadonlyArray<Pick<ProbeAssertion, "observed">>,
  writes: readonly string[],
): string | undefined {
  for (const assertion of assertions) {
    if (typeof assertion.observed !== "string") continue
    const trimmed = assertion.observed.trim()
    if (!CLIPBOARD_NONCE_RE.test(trimmed)) continue
    const b64 = Buffer.from(trimmed, "utf8").toString("base64")
    if (writes.some((w) => w.includes(b64))) return trimmed
  }
  return undefined
}

function cursorBaselineIsTestColor(rawReply?: string): boolean {
  if (!rawReply) return false
  try {
    const outer = JSON.parse(rawReply) as {
      frames?: Array<{ label?: unknown; rendering?: { inkColour?: unknown; background?: unknown } }>
      evidence?: { response?: unknown }
    }
    const inner =
      typeof outer?.evidence?.response === "string"
        ? (JSON.parse(outer.evidence.response) as {
            frames?: Array<{ label?: unknown; rendering?: { inkColour?: unknown; background?: unknown } }>
          })
        : outer
    const baseline = inner?.frames?.find(
      (frame) =>
        typeof frame?.label === "string" &&
        (frame.label.includes("shown second") || frame.label.includes("shown first")),
    )
    const ink = typeof baseline?.rendering?.inkColour === "string" ? baseline.rendering.inkColour.toLowerCase() : ""
    const bg = typeof baseline?.rendering?.background === "string" ? baseline.rendering.background.toLowerCase() : ""
    return ink === "#123456" || bg === "#123456"
  } catch {
    return false
  }
}

/**
 * Classify a stored Untestable result's private free-text reason into a closed, privacy-safe slug
 * so every Untestable card explains why it could not be tested automatically (Style 5, #38269).
 * Optional `rawReply` lets stored color-reset recordings override misleading generic causes when the recording itself
 * shows the color changed (B4 Warp OSC 104 third-colour frame; B5 conhost OSC 112 baseline already #123456).
 */
export function classifyUntestableCause(
  featureId: string,
  subjectKind: string,
  rawReason?: string,
  rawReply?: string,
): string {
  const r = (rawReason ?? "").toLowerCase()
  if (r.includes("permission")) return "permission"
  if (r.includes("policy-refused")) return "policy-refused"
  if (featureId === "extensions.osc555-flash") {
    return subjectKind === "lib" ? "lib-no-window-flash" : "brief-flash"
  }
  if (
    /^extensions\.osc1\d\d-reset-/.test(featureId) &&
    rawReply?.includes("the target paints a third colour")
  ) {
    return "color-changed-third-frame"
  }
  if (featureId === "extensions.osc112-reset-cursor" && cursorBaselineIsTestColor(rawReply)) {
    return "cursor-already-test-color"
  }
  if (r.includes("writes no default parser log")) return "warp-parser-log-not-enabled"
  if (r.includes("profile notifications turned off")) return "iterm2-notifications-off-and-macos"
  if (r.includes("no permitted pointer route")) return "no-pointer-route"
  if (r.includes("real-surface input injection")) {
    if (featureId.includes("paste")) return "no-paste-injection"
    if (featureId.includes("mouse") || featureId.includes("click") || featureId.includes("wheel")) {
      return "no-pointer-injection"
    }
    return "no-key-injection"
  }
  if (r.includes("dbus_session_bus_address") || r.includes("session bus")) return "no-dbus-session"
  if (r.includes("no forwarding control reaches the outer record")) return "mux-no-forwarding"
  if (r.includes("multiplexer has no icon name")) {
    return r.includes("gnu screen") ? "mux-screen-icon-sets-title" : "mux-no-icon"
  }
  if (
    r.includes("ligature shaping is done by the host terminal") ||
    r.includes("shapes no glyphs") ||
    r.includes("draws no glyphs") ||
    r.includes("renderer glyph shaping")
  ) {
    return "renderer-ligatures-only"
  }
  if (r.includes("without programming-ligature substitutions")) return "font-without-ligatures"
  if (r.includes("recognized; effect not tested")) return "mode-recognized-effect-untested"
  if (r.includes("needs a screenshot route")) return "needs-screenshot-route"
  if (r.includes("no pane read")) return "no-pane-read"
  if (r.includes("does not name its locale")) return "missing-run-locale"
  if (r.includes("not a utf-8 locale")) return "non-utf8-locale"
  if (r.includes("cjk locale") && r.includes("ambiguous width")) return "cjk-ambiguous-locale"
  if (r.includes("decrpm 2026 got no reply") && r.includes("showed no hold")) return "sync-output-no-reply-or-hold"
  if (r.includes("keeps no icon label apart from the title")) return "no-separate-icon-label"
  if (r.includes("outside the text area") || r.includes("no progress display was observable")) {
    return "progress-outside-grid"
  }
  if (r.includes("no mode query in this run got a decrpm reply")) return "no-decrqm-baseline"
  if (r.includes("macos asks the person before an app may show notifications")) return "macos-asks-first"
  if (r.includes("asks before a program may read the clipboard")) return "clipboard-read-asks-user"
  if (r.includes("this machine has no sound output")) return "no-sound-output"
  if (r.includes("warp reads this mark only in the shell's own prompt")) return "warp-prompt-mark-shell-only"
  if (r.includes("left the window, tab bar, title bar and dock icon unchanged")) return "progress-nowhere"
  if (r.includes("command-end mark") && r.includes("whole window with its title bar stayed unchanged")) {
    return "command-end-nowhere"
  }
  if (
    r.includes("deccara produces no attribute change") ||
    r.includes("deccara left the text unchanged with both extents")
  ) {
    return "prereq-deccara-absent"
  }
  if (r.includes("kitty graphics transmit")) return "prereq-kitty-transmit-absent"
  if (featureId === "sgr.underline-color-reset" && r.includes("sgr 58 left the plain underline")) {
    return "prereq-color-setup-absent"
  }
  if (
    r.includes("osc 4") &&
    (r.includes("did not change") || r.includes("did not take") || r.includes("does not apply"))
  ) {
    return "prereq-color-setup-absent"
  }
  if (
    r.includes("colour setup does not work") ||
    r.includes("color setup does not work") ||
    (subjectKind !== "mux" && r.includes("doesn't let programs change this color")) ||
    r.includes("osc 10 set did not change") ||
    (r.includes("osc 12") && r.includes("unchanged"))
  ) {
    return "prereq-color-setup-absent"
  }
  if (r.includes("modes.alt-screen.enter")) return "prereq-alt-screen-absent"
  if (r.includes("decset47") || r.includes("alternate content")) return "prereq-alt-screen-capture"
  if (subjectKind === "lib") {
    if (r.includes("reported its setup sequence as unhandled")) return "lib-prereq-setup-unhandled"
    // #48916: rows a library leaves to its app (probe-defs library-app-rows.ts).
    if (r.includes("(headless package, once the app allows it)")) return "lib-headless-package-allowed"
    if (r.includes("(headless package)")) return "lib-headless-package"
    if (r.includes("asks the app for this answer")) return "lib-asks-app"
    if (r.includes("only when the app takes the reports")) return "lib-app-takes-reports"
    if (r.includes("keeps no history of its own")) return "lib-no-history"
    if (r.includes("keeps no title stack")) return "lib-no-title-stack"
    if (featureId === "modes.alt-scroll-1007" && r.includes("alternate screen off")) return "lib-alt-screen-off"
    if (
      featureId === "editing.decsace" &&
      (r.includes("dispatches no csi 2 * x") ||
        r.includes("exposes no decsace extent state") ||
        r.includes("drops csi with intermediate # or *"))
    ) {
      return "prereq-deccara-absent"
    }
    if (
      featureId === "extensions.kitty-graphics.display" &&
      (r.includes("strict dec vt100") || r.includes("sixel/kitty graphics deliberately absent"))
    ) {
      return "prereq-kitty-transmit-absent"
    }
    if (featureId === "extensions.osc9-progress" && r.includes("exposes getnotifications() and tapparser()")) {
      return "lib-progress-as-notification"
    }
    if (featureId === "modes.decsclm" && r.includes("drawn by the app")) return "lib-app-draws-scrolling"
    if (featureId === "modes.application-keypad" && r.includes("never uses application keypad")) return "lib-unused-keypad"
    if (featureId === "extensions.osc99-kitty-notify" && r.includes("answers the capability question in its place")) {
      return "lib-adapter-answers-notify"
    }
    if (r.includes("fixed internal value that no app can read")) return "lib-private-echo-value"
    if (featureId === "device.term-features" || r.includes("spawns no application child")) return "lib-no-child-env"
    if (featureId === "device.xtwinops-14" || r.includes("no pixel dimensions")) return "lib-no-window-pixels"
    if (r.includes("has no font metrics") || r.includes("has no physical cell")) return "lib-no-font-metrics"
    if (featureId === "device.primary-da" || featureId === "extensions.sixel-da1") return "lib-delegates-da1"
    if (
      r.includes("rendered image pixels") ||
      r.includes("rendered pixels") ||
      r.includes("timed animation") ||
      r.includes("placeholder rendering") ||
      r.includes("no raster")
    ) {
      return "lib-no-pixel-renderer"
    }
    if (
      r.includes("os-level xtest") ||
      r.includes("os input reaches only an app window") ||
      r.includes("only surface acts on a click") ||
      r.includes("surface, which acts on a click, is not in it") ||
      r.includes("handles the click in window, which a library run does not have")
    ) {
      return "lib-no-os-surface"
    }
    if (
      r.includes("mouse encoder") ||
      r.includes("mouse-event encoder") ||
      r.includes("mouse-encoding reader") ||
      r.includes("key-event") ||
      r.includes("paste encoder") ||
      r.includes("keypad input") ||
      r.includes("encode_key_for_tty") ||
      r.includes("keyencoder") ||
      r.includes("keyencodeoptions")
    ) {
      // #45888 (page review of Dec 27): one sentence said "keys, pastes or clicks" on all of them, also where the same
      // library had just sent a click or has a function for keys.
      if (featureId.includes("mouse") || featureId === "input.kitty-click-events") return "lib-no-mouse-encoder"
      // The browser package puts the paste marks around the text by itself (6.0.0, src/browser/Clipboard.ts).
      if (featureId === "extensions.clipboard-paste") {
        return r.includes("@xterm/headless") ? "lib-headless-package" : "lib-no-paste-encoder"
      }
      if (r.includes("deckpam/deckpnm only in the gui") || r.includes("empty stubs for deckpam/deckpnm")) {
        return "lib-empty-keypad"
      }
      if (r.includes("encode_key_for_tty has no") || r.includes("keyencodeoptions")) return "lib-key-encoder-no-mode"
      return "lib-no-key-encoder"
    }
    // The library keeps some of the marks this row is about; the reason names the ones it doesn't.
    if (r.includes("getsemanticzones()") || r.includes("public semantic marks cannot expose")) {
      if (featureId === "extensions.semantic-prompts" || featureId === "extensions.osc-633-vscode") {
        return "lib-marks-no-end"
      }
    }
    if (r.includes("asks a person before answering a clipboard read")) return "lib-clipboard-asks-person"
    if (featureId.includes("osc52") || r.includes("clipboard")) {
      // Only xterm.js's write and read carry this reason (probe-defs appJobHandoff, library-app-rows.ts).
      return /@xterm\/headless (6\.0\.0 )?has no clipboard/u.test(r) ? "lib-no-clipboard-add-on" : "lib-no-clipboard"
    }
    if (r.includes("no way to tell")) return "lib-no-sign"
    if (
      r.includes("starting colour") ||
      r.includes("starts unset") ||
      r.includes("start unset") ||
      r.includes("initial foreground") ||
      r.includes("initial background") ||
      r.includes("initial cursor")
    ) {
      return "lib-no-default-color"
    }
    if (r.includes("application viewport") || r.includes("no user viewport")) return "lib-no-viewport"
    if (r.includes("hands the ") && r.includes(" to the app")) {
      return "lib-delegated-to-app"
    }
    if (r.includes("holds the output before it reaches this library")) {
      return "lib-mux-holds-output"
    }
    if (r.includes("ghostty-wasm-api.patch") || r.includes("not supported in wasm context")) {
      return "lib-wasm-omits-reply"
    }
    if (featureId.startsWith("sgr.")) return "lib-no-cell-attr"
    if (featureId.includes("icon")) return "lib-no-icon"
    return "lib-no-readback"
  }
  if (r.includes("allow_remote_control=no")) return "remote-control-off-by-default"
  if (r.includes("notify-on-command-finish")) return "notify-off-by-default"
  if (r.includes("outer ") && r.includes("reads unsupported")) return "outer-terminal-unsupported"
  if (
    subjectKind === "mux" &&
    (featureId === "extensions.osc104-reset-palette" ||
      featureId === "extensions.osc110-reset-fg" ||
      featureId === "extensions.osc112-reset-cursor" ||
      featureId === "extensions.osc30001-color-stack-push" ||
      featureId === "extensions.osc30101-color-stack-pop") &&
    (r.includes("stopped at screen or its outer terminal kitty") ||
      r.includes("through screen (outer terminal kitty supports it)"))
  ) {
    return "mux-screen-color-setup-blocked"
  }
  if (r.includes("unchanged effect could have stopped at")) return "mux-or-outer-no-change"
  return "no-readback-surface"
}

/** True when the stored facts carry a value the card may not print: bytes that are not the test's own text. */
function storesWithheld(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(storesWithheld)
  if (value === null || typeof value !== "object") return false
  return Object.entries(value).some(([key, inner]) => key === "withheld" || storesWithheld(inner))
}

function storedEvidenceForResult(
  version: Pick<CurrentSelectedVersion, "runId" | "subject">,
  result: ProbeResult,
  raw: ReturnType<CurrentSelectedVersion["readRaw"]>,
  rawReply: string | undefined,
  where: string,
): {
  readonly headless: boolean
  readonly assertions: ReturnType<CurrentSelectedVersion["readRaw"]>["assertions"]
  readonly parserState: unknown
  readonly stored: StoredExchange | undefined
  readonly reasonCode: string | undefined
  readonly fedWrites: string[] | undefined
  readonly evidence: StoredEvidence
} {
  const { featureId } = result
  const headless = version.subject.kind === "lib"
  const assertions = raw.assertions.filter((assertion) => assertion.featureId === featureId)
  let parserState: unknown
  let stored: StoredExchange | undefined
  if (rawReply !== undefined && rawReply !== "") {
    const json = storedJson(rawReply, `${where}.rawReply`)
    if (headless) parserState = json ? publicParserState(json.value) : rawReply
    else stored = json && exchange(json.value, where)
  }
  // A probe that keeps the read itself as its reply (DA1, DA2, XTVERSION) stores its exchange beside it.
  if (!headless && stored === undefined) {
    const traced = storedRecord(raw.rawReplies, `${featureId}.trace`, where)
    if (traced !== undefined) stored = exchange(traced, `${where}.trace`)
  }
  const reasonCode = result.reason !== undefined && REASON_CODE.test(result.reason) ? result.reason : undefined
  const replyFailure = result.tests.find((test) => test.replyFailure !== undefined)?.replyFailure
  // A library cell publishes what the probe fed it, from the call log, as its writes (#38788).
  const fedWrites =
    headless && DECIDED.has(result.status) ? libraryFedWrites(raw.rawReplies, featureId, where) : undefined
  const evidence: StoredEvidence = {
    runId: version.runId,
    featureId,
    subjectKind: version.subject.kind,
    ...(version.subject.id && { subjectId: version.subject.id }),
    os: version.subject.os,
    status: result.status,
    ...(result.assertionType && { assertionType: result.assertionType }),
    ...(reasonCode !== undefined && { reasonCode }),
    ...(replyFailure !== undefined && { replyFailure }),
    frameKinds: (result.frames ?? []).flatMap((frame) => (frame.kind ? [frame.kind] : [])),
    writes:
      stored?.writes ??
      stored?.events?.flatMap((e) => (e.kind === "write" && e.sequence ? [e.sequence] : [])) ??
      // Without these an Untestable library row said "nothing was sent" beside the bytes it was sent (#45888, Dec 28).
      (result.status === "untestable" ? (fedWrites ?? []) : []),
    queries:
      stored?.queries ??
      stored?.events?.flatMap((e) =>
        e.kind === "query" && e.sequence !== undefined ? [{ ...e, sequence: e.sequence }] : [],
      ) ??
      [],
    exchangeExtra: stored?.extra ?? {},
    callback: headless ? undefined : storedRecord(raw.rawReplies, `${featureId}.callbackResponse`, where),
    ...(parserState !== undefined && { parserState }),
    assertions: assertions.map(({ kind, expected, observed }) => ({ kind, expected, observed })),
  }
  return { headless, assertions, parserState, stored, reasonCode, fedWrites, evidence }
}

function traceRecord(
  version: Pick<CurrentSelectedVersion, "runId" | "subject" | "readArtifact" | "readTextArtifact">,
  result: ProbeResult,
  raw: ReturnType<CurrentSelectedVersion["readRaw"]>,
  rawReply: string | undefined,
  where: string,
  captureImages: Map<string, string>,
): TraceRecord {
  const { featureId } = result
  const { headless, assertions, parserState, stored, reasonCode, fedWrites, evidence } = storedEvidenceForResult(
    version,
    result,
    raw,
    rawReply,
    where,
  )
  const facts = DECIDED.has(result.status) ? evidenceFacts(evidence) : undefined
  const sentences = facts ? evidenceSentences(featureId, facts) : undefined
  const unchanged =
    facts === undefined
      ? undefined
      : facts.kind === "screen" || facts.kind === "text-readback"
        ? facts.outcome === "unchanged" || facts.outcome === "ignored"
        : facts.kind === "pointer"
          ? facts.unchanged
          : facts.kind === "app-state" && facts.read === "state"
            ? facts.target === "unchanged"
            : undefined
  const decidingAttempt = facts?.kind === "reply-failure" ? facts.attempts[facts.attempts.length - 1] : undefined
  const withheldReply =
    facts === undefined ? undefined : decidingAttempt ? storesWithheld(decidingAttempt.received) : storesWithheld(facts)
  const observedShape = OBSERVED_SHAPES[featureId]
  const traced = assertions.map((assertion, index): TraceAssertion => {
    const published = headless || (observedShape !== undefined && observedShape(assertion.observed))
    return {
      kind: assertion.kind,
      expected: assertion.expected,
      ...(published && { observed: publishedText(assertion.observed, `${where}.assertions[${index}].observed`) }),
    }
  })
  const cellCaptures = DECIDED.has(result.status) ? extractCellCaptures(version, result, captureImages) : undefined
  const part = cellCaptures && decidingPart(result)
  const captures = cellCaptures && {
    ...cellCaptures,
    ...(part && { part: { name: part.name, index: part.index, of: part.of } }),
    ...(textTurnedInvisible(result) && { textInvisible: true as const }),
  }
  const logLine = DECIDED.has(result.status) ? extractAppLogLine(assertions, featureId) : undefined
  const clipboardRead =
    result.status === "supported" && result.assertionType === "clipboard"
      ? extractClipboardReadNonce(assertions, evidence.writes)
      : undefined
  const untestableCause =
    result.status === "untestable"
      ? classifyUntestableCause(featureId, version.subject.kind, result.reason, rawReply)
      : undefined
  const callback = storedRecord(raw.rawReplies, `${featureId}.callbackResponse`, where)
  const folderCommands = macFolderCommands(callback) ?? cmuxNotificationCommands(featureId, callback)
  const reportValue =
    callback !== null && typeof callback === "object" && "report" in callback
      ? (callback as { report?: unknown }).report
      : undefined
  const storedReport = reportValue === null ? null : typeof reportValue === "string" ? reportValue : undefined
  return {
    ...(reasonCode !== undefined && { reason: reasonCode }),
    ...(storedReport !== undefined && { storedReport }),
    ...(sentences && { evidence: sentences }),
    // A decided cell's reply must have a declared shape (the build fails otherwise); an undecided cell never
    // reaches a public card, so a reply with no declared shape is simply not published.
    ...(stored &&
      publishedExchange(
        stored,
        (reply) =>
          (sentences !== undefined || REPLY_SHAPES[featureId] !== undefined) && replyPublishable(evidence, reply),
      )),
    ...(DECIDED.has(result.status) &&
      stored !== undefined &&
      (() => {
        const decided = decidingReply(stored, evidence.assertions, evidence.callback, featureId)
        return decided !== undefined &&
          (sentences !== undefined || REPLY_SHAPES[featureId] !== undefined) &&
          replyPublishable(evidence, decided)
          ? { decidingReply: decided }
          : {}
      })()),
    ...(parserState !== undefined && { parserState }),
    ...(fedWrites !== undefined && fedWrites.length > 0 && { writes: fedWrites }),
    ...(folderCommands !== undefined && folderCommands.length > 0 && { writes: folderCommands, events: undefined }),
    ...(logLine !== undefined && { logLine }),
    ...(clipboardRead !== undefined && { clipboardRead }),
    ...(untestableCause !== undefined && { untestableCause }),
    ...(captures && { captures }),
    ...(unchanged !== undefined && { unchanged }),
    ...(withheldReply !== undefined && { withheldReply }),
    assertions: traced,
  }
}

/**
 * The folder test on macOS keeps its commands out of the recorded writes, because each names the machine (#34529). Its
 * reading holds them with "<host>" in that place, so the card shows those, not the titles that only find the window.
 */
export function macFolderCommands(callback: unknown): string[] | undefined {
  const { reader, detail } = (callback ?? {}) as { reader?: unknown; detail?: { phases?: { sent?: unknown }[] } }
  if (reader !== "mac-osc7") return undefined
  return detail?.phases?.flatMap(({ sent }) => {
    const command =
      typeof sent === "string" ? /^OSC (\d+;file:\/\/<host>\/run-owned\/[\w-]+)$/.exec(sent)?.[1] : undefined
    return command === undefined ? [] : [`\x1b]${command}\x07`]
  })
}

/** cmux's notification test sends from its own reader, so its commands stand in the reading: a made-up one, then ours. */
function cmuxNotificationCommands(featureId: string, callback: unknown): string[] | undefined {
  const steps = cmuxNotificationSteps(featureId, callback)
  if (steps === undefined) return undefined
  const madeUp = (callback as { steps?: { "7999"?: { sequence?: unknown } } }).steps?.["7999"]
  return [madeUp, ...steps].flatMap((step) => (typeof step?.sequence === "string" ? [step.sequence] : []))
}

type TraceVersion = Pick<SelectedVersion, "runId" | "sha256" | "measuredAt" | "identity"> & {
  sourceRevision: string | null
  schemaVersion?: 1 | 2 | 3 | 4
  source?: CurrentSelectedVersion["source"]
  identityRuleCheck?: TraceIdentityRuleCheck
}

function traceDocument<Cell>(
  apiVersion: 2 | 3,
  version: TraceVersion,
  featureResults: Record<string, Cell>,
  /** How many results the run stored: a run with none has no trace; one whose results are all undecided has an empty one. */
  storedResults: number,
): { url: string; sha256: string; bytes: string; document: TraceDocument<Cell> } | undefined {
  if (storedResults === 0) return undefined
  if (version.identity === undefined) throw new Error(`run ${version.runId}: no recorded identity for its trace`)
  const document: TraceDocument<Cell> = {
    ...(version.schemaVersion === 4 && version.source && { source: { ...version.source } }),
    version: 1,
    runId: version.runId,
    runSha256: version.sha256,
    measuredAt: version.measuredAt,
    sourceRevision: version.sourceRevision,
    identity: {
      recorded: version.identity,
      ...(apiVersion === 3 && version.identityRuleCheck && { currentRuleCheck: { ...version.identityRuleCheck } }),
    },
    featureResults,
  }
  const bytes = JSON.stringify(document) + "\n"
  return {
    url: `/api/v${apiVersion}/traces/${version.sha256}.json`,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes,
    document,
  }
}

/** Freeze the JSON trace tree before its original run shares it with another consumer. */
function freezeTrace(value: unknown): void {
  if (value === null || typeof value !== "object" || value instanceof Map || ArrayBuffer.isView(value)) return
  for (const child of Object.values(value)) freezeTrace(child)
  Object.freeze(value)
}

/**
 * The allowlisted PUBLIC trace of a current run's stored results (#37341 D5, @cto 97ba8eea): the same decision as the
 * public projection (`isPublishedStatus`) leaves every undecided entry out BEFORE the bytes are hashed, so its digest,
 * the public trace digest, covers exactly what is served. A run whose results are all undecided still has its (empty)
 * trace, so every contributing source keeps its receipt. The stored run and its own digest are never touched.
 * Each value is written as its feature's declared shapes allow.
 */
export function currentTrace(version: CurrentSelectedVersion) {
  if (version.traceMemo?.value) return version.traceMemo.value
  const raw = version.readRaw()
  const cells: Record<string, CurrentTraceCell> = {}
  const captureImages = new Map<string, string>()
  for (const result of version.results) {
    if (!isPublishedStatus(result.status)) continue
    const rawReply = result.rawReplyRef === undefined ? undefined : raw.rawReplies[result.rawReplyRef]
    if (result.rawReplyRef !== undefined && rawReply === undefined) {
      throw new Error(`Run ${version.runId}/${result.featureId}: missing retained raw reply ${result.rawReplyRef}`)
    }
    cells[result.featureId] = {
      status: result.status,
      ...(result.assertionType && { assertionType: result.assertionType }),
      ...traceRecord(version, result, raw, rawReply, `run ${version.runId} feature ${result.featureId}`, captureImages),
    }
  }
  const built = traceDocument(3, { ...version, identity: raw.identity }, cells, version.results.length)
  const trace = built ? { ...built, captures: captureImages as ReadonlyMap<string, string> } : undefined
  if (trace && version.traceMemo) {
    freezeTrace(trace.document)
    Object.freeze(trace)
    version.traceMemo.value = trace
  }
  return trace
}

/** Read one stored feature row's evidence facts and public sentences through the exact same path as currentTrace (#34529). */
export function evidenceFactsForRow(version: CurrentSelectedVersion, featureId: string) {
  const result = version.results.find((r) => r.featureId === featureId)
  if (!result) throw new Error(`Run ${version.runId}: missing feature ${featureId}`)
  const raw = version.readRaw()
  const rawReply = result.rawReplyRef === undefined ? undefined : raw.rawReplies[result.rawReplyRef]
  if (result.rawReplyRef !== undefined && rawReply === undefined) {
    throw new Error(`Run ${version.runId}/${featureId}: missing retained raw reply ${result.rawReplyRef}`)
  }
  const { evidence } = storedEvidenceForResult(
    version,
    result,
    raw,
    rawReply,
    `run ${version.runId} feature ${featureId}`,
  )
  const facts = evidenceFacts(evidence)
  const sentences = evidenceSentences(featureId, facts)
  return { result, evidence, facts, sentences }
}
