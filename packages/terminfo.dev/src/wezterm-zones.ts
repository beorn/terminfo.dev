import { createHash, randomUUID } from "node:crypto"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { AppSemanticReading } from "@terminfo/probe-defs"

/** Audited Linux WezTerm build whose Lua pane zone reader measures OSC 133 (#34529 Piece 56A). */
export const WEZTERM_ZONES_VERSION = "0-unstable-2026-12-10"

/** The six WezTerm OSC 133 rows read via pane:get_semantic_zones() and pane:get_semantic_zone_at(x, y). */
export const WEZTERM_ZONES_FEATURES = [
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.semantic-prompts",
] as const

export type WezTermZonesFeature = (typeof WEZTERM_ZONES_FEATURES)[number]
export type WezTermZoneKind = "Prompt" | "Input" | "Output"

export interface WezTermZone {
  readonly start_x: number
  readonly start_y: number
  readonly end_x: number
  readonly end_y: number
  readonly semantic_type: WezTermZoneKind
}

export interface WezTermZonePoint {
  readonly x: number
  readonly row: number
}

export interface WezTermZonePointReading {
  readonly x: number
  readonly row: number
  readonly stable_y: number
  readonly zone?: WezTermZone
}

export interface WezTermZoneSnapshot {
  readonly nonce: string
  readonly pane_id: number
  readonly title: string
  readonly dimensions: {
    readonly cols: number
    readonly viewport_rows: number
    readonly physical_top: number
  }
  readonly zones: readonly WezTermZone[]
  readonly at: readonly WezTermZonePointReading[]
}

export interface WezTermZonesConfigProof {
  readonly configFile: string
  readonly configSha256: string
}

export interface WezTermZonesClient {
  readonly paneId: number
  requestSnapshot(nonce: string, points: readonly WezTermZonePoint[]): Promise<WezTermZoneSnapshot>
}

type SingleMarkFeature = Exclude<WezTermZonesFeature, "extensions.semantic-prompts">

interface MarkPlace {
  readonly row: number
  readonly col: number
  readonly ctrlRow: number
  readonly ctrlCol: number
}

const PLACES_BY_MARK: Readonly<Record<SingleMarkFeature, readonly [MarkPlace, MarkPlace]>> = {
  // WezTerm FreshLineAndStartPrompt (133;A) calls fresh_line() to column 0 before setting Prompt
  // (term/src/terminalstate/performer.rs:871-876, mod.rs:1207-1212). Test at two distinct rows and
  // verify both start_y and start_x, paired with distinct C-control rows and columns.
  "extensions.osc133-a": [
    { row: 2, col: 0, ctrlRow: 8, ctrlCol: 4 },
    { row: 5, col: 0, ctrlRow: 11, ctrlCol: 8 },
  ],
  "extensions.osc133-p": [
    { row: 2, col: 3, ctrlRow: 8, ctrlCol: 5 },
    { row: 5, col: 7, ctrlRow: 11, ctrlCol: 9 },
  ],
  "extensions.osc133-b": [
    { row: 2, col: 4, ctrlRow: 8, ctrlCol: 6 },
    { row: 5, col: 8, ctrlRow: 11, ctrlCol: 10 },
  ],
  "extensions.osc133-c": [
    { row: 2, col: 5, ctrlRow: 8, ctrlCol: 7 },
    { row: 5, col: 9, ctrlRow: 11, ctrlCol: 11 },
  ],
  "extensions.osc133-d": [
    { row: 2, col: 6, ctrlRow: 8, ctrlCol: 8 },
    { row: 5, col: 10, ctrlRow: 11, ctrlCol: 12 },
  ],
}

const BEFORE_KIND_BY_MARK: Readonly<Record<SingleMarkFeature, WezTermZoneKind>> = {
  "extensions.osc133-a": "Output",
  "extensions.osc133-p": "Output",
  "extensions.osc133-b": "Prompt",
  "extensions.osc133-c": "Input",
  "extensions.osc133-d": "Input",
}

const TARGET_KIND_BY_MARK: Readonly<Record<SingleMarkFeature, WezTermZoneKind>> = {
  "extensions.osc133-a": "Prompt",
  "extensions.osc133-p": "Prompt",
  "extensions.osc133-b": "Input",
  "extensions.osc133-c": "Output",
  "extensions.osc133-d": "Output",
}

const osc = (body: string) => `\x1b]${body}\x1b\\`
const cup = (row: number, col: number) => `\x1b[${row + 1};${col + 1}H`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function isZoneKind(value: unknown): value is WezTermZoneKind {
  return value === "Prompt" || value === "Input" || value === "Output"
}

function parseZone(raw: unknown, label: string): WezTermZone {
  if (raw === null || typeof raw !== "object") {
    throw new Error(`${label} is not a zone object`)
  }
  const obj = raw as Record<string, unknown>
  if (
    !Number.isSafeInteger(obj.start_x) ||
    !Number.isSafeInteger(obj.start_y) ||
    !Number.isSafeInteger(obj.end_x) ||
    !Number.isSafeInteger(obj.end_y) ||
    !isZoneKind(obj.semantic_type)
  ) {
    throw new Error(`${label} has invalid semantic zone fields: ${JSON.stringify(raw)}`)
  }
  return {
    start_x: obj.start_x as number,
    start_y: obj.start_y as number,
    end_x: obj.end_x as number,
    end_y: obj.end_y as number,
    semantic_type: obj.semantic_type,
  }
}

/** Validate JSON returned by WezTerm's Lua zone reader. */
export function parseWezTermZoneSnapshot(raw: unknown): WezTermZoneSnapshot {
  if (raw === null || typeof raw !== "object") {
    throw new Error("WezTerm zone snapshot is not an object")
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.nonce !== "string" || obj.nonce.length === 0) {
    throw new Error("WezTerm zone snapshot lacks nonce")
  }
  if (!Number.isSafeInteger(obj.pane_id) || (obj.pane_id as number) < 0) {
    throw new Error("WezTerm zone snapshot lacks numeric pane_id")
  }
  if (typeof obj.title !== "string") {
    throw new Error("WezTerm zone snapshot lacks title string")
  }
  const dims = obj.dimensions as Record<string, unknown> | undefined
  if (
    !dims ||
    typeof dims !== "object" ||
    !Number.isSafeInteger(dims.cols) ||
    !Number.isSafeInteger(dims.viewport_rows) ||
    !Number.isSafeInteger(dims.physical_top)
  ) {
    throw new Error("WezTerm zone snapshot lacks valid dimensions")
  }
  // Lua json_encode serializes an empty table {} as JSON object {}, never [].
  let rawZones: readonly unknown[]
  if (Array.isArray(obj.zones)) {
    rawZones = obj.zones
  } else if (obj.zones !== null && typeof obj.zones === "object" && Object.keys(obj.zones).length === 0) {
    rawZones = []
  } else {
    throw new Error("WezTerm zone snapshot zones field is neither array nor empty table")
  }
  let rawAt: readonly unknown[]
  if (Array.isArray(obj.at)) {
    rawAt = obj.at
  } else if (obj.at !== null && typeof obj.at === "object" && Object.keys(obj.at).length === 0) {
    rawAt = []
  } else {
    throw new Error("WezTerm zone snapshot at field is neither array nor empty table")
  }
  const zones = rawZones.map((entry, idx) => parseZone(entry, `zones[${idx}]`))
  const at = rawAt.map((entry, idx): WezTermZonePointReading => {
    if (entry === null || typeof entry !== "object") {
      throw new Error(`at[${idx}] is not an object`)
    }
    const pt = entry as Record<string, unknown>
    if (!Number.isSafeInteger(pt.x) || !Number.isSafeInteger(pt.row) || !Number.isSafeInteger(pt.stable_y)) {
      throw new Error(`at[${idx}] lacks integer coordinates`)
    }
    return {
      x: pt.x as number,
      row: pt.row as number,
      stable_y: pt.stable_y as number,
      ...(pt.zone !== undefined && pt.zone !== null ? { zone: parseZone(pt.zone, `at[${idx}].zone`) } : {}),
    }
  })
  return {
    nonce: obj.nonce,
    pane_id: obj.pane_id as number,
    title: obj.title,
    dimensions: {
      cols: dims.cols as number,
      viewport_rows: dims.viewport_rows as number,
      physical_top: dims.physical_top as number,
    },
    zones,
    at,
  }
}

/**
 * Verify that the retained WezTerm start file matches its recorded SHA-256 and returns an empty
 * configuration table (`return {}`) with no option changed and no non-default setting active.
 */
export function verifyWezTermZonesConfig(input: {
  configPath?: string
  expectedSha256?: string
  nonDefaultSetting?: string
}): WezTermZonesConfigProof {
  if (input.nonDefaultSetting && input.nonDefaultSetting.trim().length > 0) {
    throw new Error("WezTerm zone reader refuses runs with a non-default setting active")
  }
  const configPath = input.configPath?.trim()
  const expectedSha256 = input.expectedSha256?.trim().toLowerCase()
  if (!configPath) {
    throw new Error("WezTerm zone reader has no retained config path (TERMINFO_WEZTERM_ZONES_CONFIG)")
  }
  if (!expectedSha256 || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new Error("WezTerm zone reader has no valid 64-hex config SHA-256")
  }
  const content = readFileSync(configPath, "utf8")
  const actualSha256 = createHash("sha256").update(content, "utf8").digest("hex")
  if (actualSha256 !== expectedSha256) {
    throw new Error(`WezTerm config SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}`)
  }
  const codeLines = content
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter((line) => line.length > 0)
  if (codeLines.length === 0 || codeLines[codeLines.length - 1] !== "return {}") {
    throw new Error("WezTerm config file does not end with return {}")
  }
  const joined = codeLines.join("\n")
  if (/\breturn\s*\{\s*[^}\s]/.test(joined)) {
    throw new Error("WezTerm config file returns non-empty options instead of return {}")
  }
  return {
    configFile: basename(configPath),
    configSha256: actualSha256,
  }
}

/** File-triggered request/response client talking to our Lua reader inside WezTerm. */
export function createFileWezTermZonesClient(input: {
  dir: string
  paneId: number
  timeoutMs?: number
  pollIntervalMs?: number
}): WezTermZonesClient {
  const { dir, paneId, timeoutMs = 4000, pollIntervalMs = 20 } = input
  const reqPath = join(dir, "request.json")
  const reqTmp = join(dir, "request.json.tmp")
  const resPath = join(dir, "response.json")
  return {
    paneId,
    async requestSnapshot(nonce, points) {
      writeFileSync(reqTmp, JSON.stringify({ nonce, pane_id: paneId, points }), "utf8")
      renameSync(reqTmp, reqPath)
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        try {
          const text = readFileSync(resPath, "utf8")
          const parsed = parseWezTermZoneSnapshot(JSON.parse(text) as unknown)
          if (parsed.nonce === nonce) {
            if (parsed.pane_id !== paneId) {
              throw new Error(`WezTerm zone snapshot pane_id ${parsed.pane_id} != own pane ${paneId}`)
            }
            return parsed
          }
        } catch (error) {
          // Response may not exist yet or still hold the previous nonce.
          const code = (error as NodeJS.ErrnoException | undefined)?.code
          if (code !== "ENOENT" && !(error instanceof SyntaxError)) {
            if (error instanceof Error && error.message.includes("pane_id")) throw error
          }
        }
        await sleep(pollIntervalMs)
      }
      throw new Error(`Timed out waiting for WezTerm zone snapshot (nonce ${nonce}, pane ${paneId})`)
    },
  }
}

function zoneMatchesStart(
  snapshot: WezTermZoneSnapshot,
  point: WezTermZonePointReading | undefined,
  expectedKind: WezTermZoneKind,
  row: number,
  col: number,
): boolean {
  const expectedY = snapshot.dimensions.physical_top + row
  const zone = point?.zone
  if (!zone) return false
  if (zone.semantic_type !== expectedKind || zone.start_y !== expectedY || zone.start_x !== col) {
    return false
  }
  return snapshot.zones.some(
    (listed) =>
      listed.semantic_type === expectedKind &&
      listed.start_y === expectedY &&
      listed.start_x === col &&
      listed.end_y === zone.end_y &&
      listed.end_x === zone.end_x,
  )
}

function pointAt(snapshot: WezTermZoneSnapshot, row: number, x: number): WezTermZonePointReading | undefined {
  return snapshot.at.find((entry) => entry.row === row && entry.x === x)
}

function formatZoneOutcome(
  snapshot: WezTermZoneSnapshot,
  point: WezTermZonePointReading | undefined,
  beforeKind: WezTermZoneKind,
  expectedKind: WezTermZoneKind,
  row: number,
  col: number,
): string {
  if (zoneMatchesStart(snapshot, point, expectedKind, row, col)) {
    return `${expectedKind}@${row},${col}`
  }
  const zone = point?.zone
  if (zone?.semantic_type === beforeKind) {
    return beforeKind
  }
  if (!zone) return "none"
  return `${zone.semantic_type}@${zone.start_y - snapshot.dimensions.physical_top},${zone.start_x}`
}

function controlCFeed(ctrlRow: number, ctrlCol: number): string {
  return cup(ctrlRow, 0) + osc("133;A") + "p" + osc("133;B") + "i".repeat(ctrlCol - 1) + osc("133;C") + "OUT"
}

interface PlaceMeasurement {
  readonly place: MarkPlace
  readonly beforeKind: WezTermZoneKind
  readonly unknownKind: string
  readonly ctrlBefore: string
  readonly ctrlAfter: string
  readonly ctrlExpected: string
  readonly targetAfter: string
  readonly targetExpected: string
  readonly preMarkOk: boolean
  readonly preMarkSeen: string
  readonly unknownZonesCount: number
  readonly targetZonesCount: number
}

function buildPlaceFeeds(
  featureId: SingleMarkFeature,
  place: MarkPlace,
): {
  unknownFeed: string
  targetFeed: string
  preMarkPoint: WezTermZonePoint
  targetPoint: WezTermZonePoint
} {
  const { row, col, ctrlRow, ctrlCol } = place
  const reset = osc("133;C") + "\x1b[2J\x1b[H" + "hdr"
  const ctrl = controlCFeed(ctrlRow, ctrlCol)
  if (featureId === "extensions.osc133-a") {
    return {
      unknownFeed: reset + cup(row - 1, 0) + "pre" + cup(row, 0) + osc("133;Z") + "ZZZ",
      targetFeed: reset + cup(row - 1, 0) + "pre" + cup(row, 0) + osc("133;A") + "PRM" + ctrl,
      preMarkPoint: { row: row - 1, x: 0 },
      targetPoint: { row, x: 0 },
    }
  }
  if (featureId === "extensions.osc133-p") {
    return {
      unknownFeed: reset + cup(row, 0) + "o".repeat(col) + osc("133;Z") + "ZZZ",
      targetFeed: reset + cup(row, 0) + "o".repeat(col) + osc("133;P") + "PRM" + ctrl,
      preMarkPoint: { row, x: col - 1 },
      targetPoint: { row, x: col },
    }
  }
  if (featureId === "extensions.osc133-b") {
    return {
      unknownFeed: reset + cup(row, 0) + osc("133;A") + "p".repeat(col) + osc("133;Z") + "ZZZ",
      targetFeed: reset + cup(row, 0) + osc("133;A") + "p".repeat(col) + osc("133;B") + "INP" + ctrl,
      preMarkPoint: { row, x: col - 1 },
      targetPoint: { row, x: col },
    }
  }
  if (featureId === "extensions.osc133-c") {
    return {
      unknownFeed: reset + cup(row, 0) + osc("133;A") + "p" + osc("133;B") + "i".repeat(col - 1) + osc("133;Z") + "ZZZ",
      targetFeed:
        reset + cup(row, 0) + osc("133;A") + "p" + osc("133;B") + "i".repeat(col - 1) + osc("133;C") + "OUT" + ctrl,
      preMarkPoint: { row, x: col - 1 },
      targetPoint: { row, x: col },
    }
  }
  // extensions.osc133-d: after A and B WITHOUT C; C runs on ctrlRow in the same reading as the positive control.
  return {
    unknownFeed: reset + cup(row, 0) + osc("133;A") + "p" + osc("133;B") + "i".repeat(col - 1) + osc("133;Z") + "ZZZ",
    targetFeed:
      reset + cup(row, 0) + osc("133;A") + "p" + osc("133;B") + "i".repeat(col - 1) + osc("133;D;0") + "AFT" + ctrl,
    preMarkPoint: { row, x: col - 1 },
    targetPoint: { row, x: col },
  }
}

type MarkOutcome = "yes" | "no" | "open"

const SEMANTIC_PROMPT_MARKS = [
  { key: "a", letter: "A", label: "the prompt" },
  { key: "b", letter: "B", label: "the input" },
  { key: "c", letter: "C", label: "the output" },
  { key: "d", letter: "D", label: "the end of a command" },
] as const

function joinPlainList(items: readonly string[]): string {
  if (items.length === 0) return ""
  if (items.length === 1) return items[0]!
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

function describePromptMarkHalf(
  marks: readonly (typeof SEMANTIC_PROMPT_MARKS)[number][],
  singularWord: "mark" | "one",
): string {
  if (marks.length === 1) {
    const only = marks[0]!
    return `the ${singularWord} for ${only.label} (${only.letter})`
  }
  const labels = joinPlainList(marks.map((entry) => entry.label))
  const letters = marks.map((entry) => entry.letter).join(", ")
  return `the marks for ${labels} (${letters})`
}

function formatUnsupportedSemanticPromptNote(outcomes: Record<"a" | "b" | "c" | "d", "yes" | "no">): string {
  const yesMarks = SEMANTIC_PROMPT_MARKS.filter((entry) => outcomes[entry.key] === "yes")
  const noMarks = SEMANTIC_PROMPT_MARKS.filter((entry) => outcomes[entry.key] === "no")
  if (yesMarks.length === 0) {
    return "WezTerm reads none of the four OSC 133 marks (A, B, C, D)."
  }
  return `WezTerm reads ${describePromptMarkHalf(yesMarks, "mark")}, but not ${describePromptMarkHalf(noMarks, "one")}.`
}

function classifyReading(reading: AppSemanticReading): MarkOutcome {
  if (reading.status !== "measured" || reading.reader !== "state") return "open"
  if (
    reading.unknown.before !== reading.unknown.after ||
    reading.handled.before === reading.handled.expected ||
    reading.handled.after !== reading.handled.expected
  ) {
    return "open"
  }
  if (reading.target.before === reading.target.expected) return "open"
  if (reading.target.after === reading.target.expected) return "yes"
  if (reading.target.after === reading.target.before) return "no"
  return "open"
}

export interface ReadWezTermZonesInput {
  readonly featureId: WezTermZonesFeature
  readonly runId: string
  readonly write: (text: string) => void
  readonly configProof: WezTermZonesConfigProof
  readonly client: WezTermZonesClient
  readonly timeoutMs?: number
  readonly pollIntervalMs?: number
}

/**
 * Measure WezTerm semantic zones for one OSC 133 row or the whole prompt set (`extensions.semantic-prompts`).
 * Each single mark is checked at two distinct places with made-up 133;Z as the negative control and
 * 133;C as the same-reading positive control. D is tested after A and B without C.
 */
export async function readWezTermZones(input: ReadWezTermZonesInput): Promise<AppSemanticReading> {
  const { featureId, runId, write, configProof, client, timeoutMs = 4000, pollIntervalMs = 20 } = input
  const noncePrefix = randomUUID().replace(/-/g, "").slice(0, 12)
  let seq = 0

  const nextNonce = () => `${noncePrefix}-${seq++}`

  const sendAndFence = async (
    label: string,
    feed: string,
    points: readonly WezTermZonePoint[],
  ): Promise<WezTermZoneSnapshot> => {
    const fenceTitle = `terminfo-wezterm-zones-${noncePrefix}-${seq++}`
    write(feed + osc(`2;${fenceTitle}`))
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const snapshot = await client.requestSnapshot(nextNonce(), points)
      if (snapshot.title === fenceTitle) return snapshot
      await sleep(pollIntervalMs)
    }
    throw new Error(`Timed out waiting for WezTerm title fence (${label})`)
  }

  const initial = await client.requestSnapshot(nextNonce(), [])
  if (/[\x00-\x1f\x7f]/.test(initial.title)) {
    throw new Error("WezTerm zone reader cannot restore original title containing control characters")
  }

  const measureMark = async (mark: SingleMarkFeature): Promise<AppSemanticReading> => {
    const places = PLACES_BY_MARK[mark]
    const beforeKind = BEFORE_KIND_BY_MARK[mark]
    const targetKind = TARGET_KIND_BY_MARK[mark]
    const measurements: PlaceMeasurement[] = []

    for (const place of places) {
      const { unknownFeed, targetFeed, preMarkPoint, targetPoint } = buildPlaceFeeds(mark, place)
      const ctrlBeforePoint: WezTermZonePoint = { row: place.ctrlRow, x: place.ctrlCol - 1 }
      const ctrlAfterPoint: WezTermZonePoint = { row: place.ctrlRow, x: place.ctrlCol }

      const unknownSnap = await sendAndFence(`${mark}-unknown-${place.row}-${place.col}`, unknownFeed, [
        preMarkPoint,
        targetPoint,
      ])
      const unknownPoint = pointAt(unknownSnap, targetPoint.row, targetPoint.x)
      const unknownKind = unknownPoint?.zone?.semantic_type ?? "none"

      const targetSnap = await sendAndFence(`${mark}-target-${place.row}-${place.col}`, targetFeed, [
        preMarkPoint,
        targetPoint,
        ctrlBeforePoint,
        ctrlAfterPoint,
      ])
      const prePoint = pointAt(targetSnap, preMarkPoint.row, preMarkPoint.x)
      const preMarkSeen = prePoint?.zone?.semantic_type ?? "none"
      const preMarkOk = preMarkSeen === beforeKind

      const ctrlBeforePt = pointAt(targetSnap, ctrlBeforePoint.row, ctrlBeforePoint.x)
      const ctrlAfterPt = pointAt(targetSnap, ctrlAfterPoint.row, ctrlAfterPoint.x)
      const ctrlBefore = ctrlBeforePt?.zone?.semantic_type ?? "none"
      const ctrlExpected = `Output@${place.ctrlRow},${place.ctrlCol}`
      const ctrlAfter = zoneMatchesStart(targetSnap, ctrlAfterPt, "Output", place.ctrlRow, place.ctrlCol)
        ? ctrlExpected
        : formatZoneOutcome(targetSnap, ctrlAfterPt, "Input", "Output", place.ctrlRow, place.ctrlCol)

      const targetPt = pointAt(targetSnap, targetPoint.row, targetPoint.x)
      const targetExpected = `${targetKind}@${place.row},${place.col}`
      const targetAfter = formatZoneOutcome(targetSnap, targetPt, beforeKind, targetKind, place.row, place.col)

      measurements.push({
        place,
        beforeKind,
        unknownKind,
        ctrlBefore,
        ctrlAfter,
        ctrlExpected,
        targetAfter,
        targetExpected,
        preMarkOk,
        preMarkSeen,
        unknownZonesCount: unknownSnap.zones.length,
        targetZonesCount: targetSnap.zones.length,
      })
    }

    const [first, second] = measurements as [PlaceMeasurement, PlaceMeasurement]
    const detail = {
      reader: "wezterm-zones",
      configFile: configProof.configFile,
      configSha256: configProof.configSha256,
      paneId: client.paneId,
      places: measurements,
    }
    if (!first.preMarkOk || !second.preMarkOk) {
      return {
        status: "unavailable",
        reason: `Pre-mark zone was not ${beforeKind} before ${mark} (saw ${first.preMarkSeen}, ${second.preMarkSeen})`,
        detail,
      }
    }
    if (first.ctrlBefore !== "Input" || second.ctrlBefore !== "Input") {
      return {
        status: "unavailable",
        reason: `Same-reading OSC 133;C control lacked Input before C (saw ${first.ctrlBefore}, ${second.ctrlBefore})`,
        detail,
      }
    }
    const reading: AppSemanticReading = {
      status: "measured",
      reader: "state",
      runId,
      unknown: {
        before: JSON.stringify([first.beforeKind, second.beforeKind]),
        after: JSON.stringify([first.unknownKind, second.unknownKind]),
      },
      handled: {
        before: JSON.stringify([first.ctrlBefore, second.ctrlBefore]),
        after: JSON.stringify([first.ctrlAfter, second.ctrlAfter]),
        expected: JSON.stringify([first.ctrlExpected, second.ctrlExpected]),
      },
      target: {
        before: JSON.stringify([first.beforeKind, second.beforeKind]),
        after: JSON.stringify([first.targetAfter, second.targetAfter]),
        expected: JSON.stringify([first.targetExpected, second.targetExpected]),
      },
      note:
        mark === "extensions.osc133-d" &&
        first.targetAfter === first.beforeKind &&
        second.targetAfter === second.beforeKind
          ? `After A and B without C, text after OSC 133;D stayed Input at both places while OSC 133;C switched Input to Output in the same reading (config ${configProof.configFile} sha256 ${configProof.configSha256}).`
          : `WezTerm pane semantic zones read via ${configProof.configFile} (sha256 ${configProof.configSha256}) across two places with OSC 133;Z inert and OSC 133;C verified.`,
      detail,
    }
    return reading
  }

  try {
    if (featureId !== "extensions.semantic-prompts") {
      return await measureMark(featureId)
    }
    const a = await measureMark("extensions.osc133-a")
    const b = await measureMark("extensions.osc133-b")
    const c = await measureMark("extensions.osc133-c")
    const d = await measureMark("extensions.osc133-d")
    const outcomes = {
      a: classifyReading(a),
      b: classifyReading(b),
      c: classifyReading(c),
      d: classifyReading(d),
    }
    const setDetail = {
      reader: "wezterm-zones",
      configFile: configProof.configFile,
      configSha256: configProof.configSha256,
      paneId: client.paneId,
      outcomes,
      marks: { a, b, c, d },
    }
    // Whole-set rule (#34529 Piece 56A + @cpo/term #48209 B ruling):
    // Yes when A, B, C and D are each Yes in one run;
    // No when A, B, C and D are each decided in one run and at least one is No, naming both halves;
    // anything undecided stays open.
    const allDecided = outcomes.a !== "open" && outcomes.b !== "open" && outcomes.c !== "open" && outcomes.d !== "open"
    if (outcomes.a === "yes" && outcomes.b === "yes" && outcomes.c === "yes" && outcomes.d === "yes") {
      return {
        status: "measured",
        reader: "state",
        runId,
        unknown: { before: "unchanged", after: "unchanged" },
        handled: { before: "before", after: "ok", expected: "ok" },
        target: {
          before: JSON.stringify(["no", "no", "no", "no"]),
          after: JSON.stringify(["yes", "yes", "yes", "yes"]),
          expected: JSON.stringify(["yes", "yes", "yes", "yes"]),
        },
        note: `OSC 133 A, B, C and D each changed WezTerm's semantic zone at two places in one run (config ${configProof.configFile} sha256 ${configProof.configSha256}).`,
        detail: setDetail,
      }
    }
    if (allDecided) {
      const decidedOutcomes = outcomes as Record<"a" | "b" | "c" | "d", "yes" | "no">
      // The set's No stands on the first mark that isn't read, so the record holds that mark's own readings.
      const readings = { a, b, c, d }
      const deciding = SEMANTIC_PROMPT_MARKS.map((entry) => readings[entry.key]).find(
        (reading) => classifyReading(reading) === "no",
      )
      if (deciding?.status !== "measured" || deciding.reader !== "state") {
        throw new Error("a decided WezTerm prompt set without a mark that isn't read")
      }
      return {
        status: "measured",
        reader: "state",
        runId,
        unknown: deciding.unknown,
        handled: deciding.handled,
        target: deciding.target,
        note: formatUnsupportedSemanticPromptNote(decidedOutcomes),
        detail: setDetail,
      }
    }
    return {
      status: "unavailable",
      reason:
        `Whole prompt set stays open: in this run OSC 133 A was ${outcomes.a}, B was ${outcomes.b}, ` +
        `C was ${outcomes.c}, and D was ${outcomes.d} (all four marks A, B, C and D must be decided in one run; ` +
        `config ${configProof.configFile} sha256 ${configProof.configSha256}).`,
      detail: setDetail,
    }
  } finally {
    write(osc("133;C") + "\x1b[2J\x1b[H" + osc(`2;${initial.title}`))
  }
}
