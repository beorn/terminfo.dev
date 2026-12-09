/**
 * Two unhashed harness records the collector writes as raw replies (#39690, @cto 849f851b). They describe the
 * harness, not the probe, so they stay out of packages/probe-defs and never move the suite hash.
 *
 * - `collector.rowTiming`: for rows stopped by their wall, the wall and how far captures got. wallExceededReason prints
 *   from these numbers, and the projection's capture-bound test and #39689 read this same parsed record.
 * - `collector.probeDigests`: per feature, source-derived facts from packages/admin/versions.ts probeDigests:
 *   `own`, the probe's own definition with its functions as source text, which a hold keys on (ruling 34691, per
 *   probe); `closure`, its declaring module's native dependency graph; and v3 `execution`, which also binds the
 *   collector kind and shared execution inputs. v1/v2 retain their older closure algorithm and unknown execution.
 *   A v1 record has no `own`, so it holds nothing. No record alone establishes freshness or runtime compatibility.
 *
 * A missing record means unknown and returns undefined. A record that is present but malformed is refused by name:
 * it never reads as empty.
 */
import { parseJsonStrict } from "./json.ts"
import type { ProbeSuiteManifest, ProbeSubject } from "@terminfo/probe-defs"

export const ROW_TIMING_KEY = "collector.rowTiming"
export const PROBE_DIGESTS_KEY = "collector.probeDigests"
export const COLLECTOR_RUNTIME_KEY = "collector.runtime"
export const ROW_TIMING_VERSION = 1
export const PROBE_DIGESTS_VERSION = 3

/** Measured by the executing collector, never reconstructed by the reader. */
export interface CollectorRuntime {
  v: 1
  name: "bun"
  version: string
  revision: string
  platform: string
  arch: string
}

/** One feature's probe digests; `own` is absent only in a v1 record. */
export interface ProbeDigest {
  own?: string
  closure: string
  /** Absent on v1/v2's regex closure; native module-graph closures use algorithm 2. */
  closureVersion?: 2
  /** The source execution declaration this new run used; absent on historical v1/v2 records. */
  execution?: string
}

/** How far one wall-stopped row's captures got, from each frame's own capturedAt. */
export interface RowTiming {
  wallMs: number
  captures: number
  /** The median gap between consecutive captures; 0 for a row with fewer than two captures. */
  medianGapMs: number
  /** The last capture's offset from the row's first capture; 0 for a row with fewer than two captures. */
  lastAtMs: number
}

function refuse(key: string, why: string): never {
  throw new Error(`${key}: ${why}`)
}

function record(
  raw: Readonly<Record<string, string>>,
  key: string,
  version: number,
  alsoReads: readonly number[] = [],
): Record<string, unknown> | undefined {
  const source = raw[key]
  if (source === undefined) return undefined
  const parsed = parseJsonStrict(key, source)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) refuse(key, "is not a JSON object")
  const value = parsed as Record<string, unknown>
  if (value.v !== version && !alsoReads.includes(value.v as number)) {
    refuse(key, `has v ${JSON.stringify(value.v)}, this reader reads v ${[...alsoReads, version].join(", ")}`)
  }
  return value
}

function count(key: string, where: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    refuse(key, `${where} is ${JSON.stringify(value)}, not a non-negative finite number`)
  }
  return value
}

/** Missing historical measurements stay unknown; malformed claimed measurements fail by name. */
export function readCollectorRuntime(raw: Readonly<Record<string, string>>): CollectorRuntime | undefined {
  const value = record(raw, COLLECTOR_RUNTIME_KEY, 1)
  if (value === undefined) return undefined
  if (value.name !== "bun") refuse(COLLECTOR_RUNTIME_KEY, "name must be bun")
  const measured = (key: "version" | "revision" | "platform" | "arch"): string => {
    const field = value[key]
    if (typeof field !== "string" || !field.trim()) refuse(COLLECTOR_RUNTIME_KEY, `${key} is not recorded`)
    return field
  }
  if (Object.keys(value).sort().join(",") !== "arch,name,platform,revision,v,version") {
    refuse(COLLECTOR_RUNTIME_KEY, "has unknown fields")
  }
  return {
    v: 1,
    name: "bun",
    version: measured("version"),
    revision: measured("revision"),
    platform: measured("platform"),
    arch: measured("arch"),
  }
}

export function collectorRuntimeReply(
  runtime: CollectorRuntime = {
    v: 1,
    name: "bun",
    version: Bun.version,
    revision: Bun.revision,
    platform: process.platform,
    arch: process.arch,
  },
): string {
  const reply = JSON.stringify(runtime)
  readCollectorRuntime({ [COLLECTOR_RUNTIME_KEY]: reply })
  return reply
}

/** The wall-stopped rows' timing, or undefined when the run carries no record. */
export function readRowTiming(raw: Readonly<Record<string, string>>): ReadonlyMap<string, RowTiming> | undefined {
  const value = record(raw, ROW_TIMING_KEY, ROW_TIMING_VERSION)
  if (value === undefined) return undefined
  const rows = value.rows
  if (typeof rows !== "object" || rows === null || Array.isArray(rows)) refuse(ROW_TIMING_KEY, "rows is not an object")
  const timing = new Map<string, RowTiming>()
  for (const [featureId, row] of Object.entries(rows as Record<string, unknown>)) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      refuse(ROW_TIMING_KEY, `${featureId} is not an object`)
    }
    const fields = row as Record<string, unknown>
    timing.set(featureId, {
      wallMs: count(ROW_TIMING_KEY, `${featureId}.wallMs`, fields.wallMs),
      captures: count(ROW_TIMING_KEY, `${featureId}.captures`, fields.captures),
      medianGapMs: count(ROW_TIMING_KEY, `${featureId}.medianGapMs`, fields.medianGapMs),
      lastAtMs: count(ROW_TIMING_KEY, `${featureId}.lastAtMs`, fields.lastAtMs),
    })
  }
  return timing
}

function hex(where: string, digest: unknown, length?: 16 | 64): string {
  if (
    typeof digest !== "string" ||
    !/^[0-9a-f]{12,64}$/.test(digest) ||
    (length !== undefined && digest.length !== length)
  ) {
    const expected = length === 64 ? "a SHA256 digest" : length === 16 ? "a 16-digit own digest" : "lowercase hex"
    refuse(PROBE_DIGESTS_KEY, `${where} ${JSON.stringify(digest)} is not ${expected}`)
  }
  return digest
}

/** Each feature's probe digests, or undefined when the run carries no record. */
export function readProbeDigests(
  raw: Readonly<Record<string, string>>,
  declaration?: { manifest: ProbeSuiteManifest; kind: ProbeSubject["kind"] },
): ReadonlyMap<string, ProbeDigest> | undefined {
  const value = record(raw, PROBE_DIGESTS_KEY, PROBE_DIGESTS_VERSION, [1, 2])
  if (value === undefined) return undefined
  const digests = value.digests
  if (typeof digests !== "object" || digests === null || Array.isArray(digests)) {
    refuse(PROBE_DIGESTS_KEY, "digests is not an object")
  }
  const map = new Map<string, ProbeDigest>()
  for (const [featureId, entry] of Object.entries(digests as Record<string, unknown>)) {
    if (value.v === 1) {
      map.set(featureId, { closure: hex(`${featureId} digest`, entry) })
      continue
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      refuse(PROBE_DIGESTS_KEY, `${featureId} is not an object`)
    }
    const fields = entry as Record<string, unknown>
    map.set(featureId, {
      own: hex(`${featureId}.own`, fields.own, value.v === 3 ? 16 : undefined),
      closure: hex(`${featureId}.closure`, fields.closure, value.v === 3 ? 64 : undefined),
      ...(value.v === 3 && {
        closureVersion: 2 as const,
        execution: hex(`${featureId}.execution`, fields.execution, 64),
      }),
    })
  }
  const source = declaration?.manifest.probeExecution?.sha256[declaration.kind]
  if (value.v === 3 && source?.state === "recorded") {
    for (const [id, digest] of map) {
      if (source.byProbe[id] !== digest.execution) {
        refuse(PROBE_DIGESTS_KEY, `${id}.execution disagrees with its cited ${declaration?.kind} manifest`)
      }
    }
  }
  return map
}

/** The serialized records the collector writes, so writer and reader share one shape. */
export function rowTimingReply(rows: ReadonlyMap<string, RowTiming>): string {
  return JSON.stringify({
    v: ROW_TIMING_VERSION,
    rows: Object.fromEntries([...rows].sort(([a], [b]) => a.localeCompare(b))),
  })
}

export function probeDigestsReply(digests: ReadonlyMap<string, Required<ProbeDigest>>): string {
  return JSON.stringify({
    v: PROBE_DIGESTS_VERSION,
    digests: Object.fromEntries(
      [...digests]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, digest]) => {
          if (digest.closureVersion !== 2) refuse(PROBE_DIGESTS_KEY, `${id} requires native closure algorithm 2`)
          return [
            id,
            {
              own: hex(`${id}.own`, digest.own, 16),
              closure: hex(`${id}.closure`, digest.closure, 64),
              execution: hex(`${id}.execution`, digest.execution, 64),
            },
          ]
        }),
    ),
  })
}

/**
 * Whether a probe overrun is capture-bound (@cto a6e0df03 condition 1): its captures, at their median gap, account for
 * at least 90% of its wall. A row whose captures stopped well short of the wall is a real result, since the terminal
 * may have hung.
 */
export const CAPTURE_BOUND_SHARE = 0.9
export function isCaptureBound(timing: RowTiming | undefined): boolean {
  if (timing === undefined || timing.wallMs <= 0) return false
  return timing.captures * timing.medianGapMs >= CAPTURE_BOUND_SHARE * timing.wallMs
}
