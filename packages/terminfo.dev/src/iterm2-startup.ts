import { setTimeout as delay } from "node:timers/promises"
import type { TerminalQueryOutcome } from "@terminfo/probe-defs"
import type { GeometryMeasurement } from "./owned-terminal.ts"

export const ITERM2_OSC10_STARTUP_KEY = "collector.iterm2Osc10Startup"

const OSC10_QUERY = "\x1b]10;?\x07"
const OSC10_REPLY_PATTERN = /\x1b\]10;([^\x07\x1b]+)(?:\x07|\x1b\\)/
const OSC10_SAFE_COLOR = /^(?:rgb:[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}|#[0-9a-fA-F]{3,12})$/
const DA1_PATTERN = /\x1b\[[?>0-9;]*c/

const DEFAULT_REQUIRED_STABLE_READS = 5
const DEFAULT_POLL_INTERVAL_MS = 50
const DEFAULT_MAX_POLLS = 40
const DEFAULT_QUERY_TIMEOUT_MS = 700

export interface ITerm2Osc10Size {
  rows: number
  cols: number
}

export interface ITerm2Osc10StartupRecord {
  status: "settled" | "silent" | "malformed" | "unstable" | "reverted"
  wrote: boolean
  sizeBefore: ITerm2Osc10Size | null
  /** Settled size after writing a clearly different OSC 10 foreground color. */
  sizeAfterDifferent: ITerm2Osc10Size | null
  /** Settled size after writing the original OSC 10 foreground color back. */
  sizeAfterRestore: ITerm2Osc10Size | null
  sizeAfter: ITerm2Osc10Size | null
  changed: boolean
  changedBack: boolean
  stableReads: number
  stableReadsAfterDifferent: number
  stableReadsAfterRestore: number
  polls: number
  pollsAfterDifferent: number
  pollsAfterRestore: number
  reason?: string
  /**
   * Present only when OSC 10 was written (`wrote: true`).
   * iTerm2 PTYSession.m:20131-20195, 20227-20250: the first escape-sequence color write calls
   * baselinesRememberingKeys: before overwriting _profile, capturing the profile's original color;
   * writing the original color back preserves that baseline, so OSC 110 resets to the same color.
   */
  osc110ResetTarget?: "profile-baseline-same-as-written"
}

export interface ITerm2Osc10StartupResult {
  record: ITerm2Osc10StartupRecord
  settledGeometry: GeometryMeasurement | undefined
  /** Non-empty when startup must stop (for example, size changed on color write and changed back on restore). */
  stopReason?: string
}

function sizeOf(measurement: GeometryMeasurement | undefined): ITerm2Osc10Size | null {
  if (!measurement || measurement.status !== "measured") return null
  return { rows: measurement.rows, cols: measurement.cols }
}

function sizesEqual(a: ITerm2Osc10Size | null, b: ITerm2Osc10Size | null): boolean {
  return a !== null && b !== null && a.rows === b.rows && a.cols === b.cols
}

function formatSize(size: ITerm2Osc10Size | null): string {
  return size === null ? "unknown" : `${size.rows}x${size.cols}`
}

function hexChannelToByte(hex: string): number {
  const max = (1 << (hex.length * 4)) - 1
  return Math.round((Number.parseInt(hex, 16) / max) * 255)
}

/**
 * Derive a valid OSC 10 `rgb:XXXX/XXXX/XXXX` foreground color clearly different from `answeredColor`
 * in every RGB channel (at least 111/255 away per channel) so iTerm2 treats the write as a real
 * color change and divorces its session profile at startup rather than mid-run (#34529 Piece 17a).
 */
export function pickDifferentOsc10Color(answeredColor: string): string {
  let r: number
  let g: number
  let b: number
  if (answeredColor.startsWith("rgb:")) {
    const parts = answeredColor.slice(4).split("/")
    if (parts.length !== 3 || parts.some((p) => !/^[0-9a-fA-F]{1,4}$/.test(p))) {
      throw new Error(`Unsupported OSC 10 rgb color format: ${answeredColor}`)
    }
    r = hexChannelToByte(parts[0]!)
    g = hexChannelToByte(parts[1]!)
    b = hexChannelToByte(parts[2]!)
  } else if (answeredColor.startsWith("#")) {
    const hex = answeredColor.slice(1)
    if (hex.length % 3 !== 0 || hex.length < 3 || hex.length > 12 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error(`Unsupported OSC 10 hex color format: ${answeredColor}`)
    }
    const step = hex.length / 3
    r = hexChannelToByte(hex.slice(0, step))
    g = hexChannelToByte(hex.slice(step, step * 2))
    b = hexChannelToByte(hex.slice(step * 2, step * 3))
  } else {
    throw new Error(`Unsupported OSC 10 color format: ${answeredColor}`)
  }
  const flip = (channel: number) => (channel < 128 ? "eeee" : "1111")
  return `rgb:${flip(r)}/${flip(g)}/${flip(b)}`
}

async function pollUntilStableSize(options: {
  readGeometry: () => Promise<GeometryMeasurement>
  sleep: (ms: number) => Promise<void>
  requiredStableReads: number
  pollIntervalMs: number
  maxPolls: number
}): Promise<{
  settled: boolean
  measurement: GeometryMeasurement | undefined
  size: ITerm2Osc10Size | null
  stableReads: number
  polls: number
}> {
  let lastMeasurement: GeometryMeasurement | undefined
  let lastSize: ITerm2Osc10Size | null = null
  let consecutive = 0
  let polls = 0

  for (let poll = 1; poll <= options.maxPolls; poll++) {
    polls = poll
    const current = await options.readGeometry()
    const currentSize = sizeOf(current)
    if (currentSize !== null && lastSize !== null && sizesEqual(currentSize, lastSize)) {
      consecutive += 1
    } else if (currentSize !== null) {
      consecutive = 1
    } else {
      consecutive = 0
    }
    lastMeasurement = current
    lastSize = currentSize
    if (consecutive >= options.requiredStableReads) {
      return {
        settled: true,
        measurement: current,
        size: currentSize,
        stableReads: consecutive,
        polls,
      }
    }
    if (poll < options.maxPolls) await options.sleep(options.pollIntervalMs)
  }

  return {
    settled: false,
    measurement: lastMeasurement,
    size: lastSize,
    stableReads: consecutive,
    polls,
  }
}

/**
 * #34529 Piece 11 & Piece 17(a): iTerm2's first escape-sequence foreground color CHANGE (OSC 10)
 * in a non-divorced session divorces the session profile and runs `setProfile:plan:`
 * (PTYSession.m:20301-20308, 20364-20394), which grows the grid from 80 to 81 columns.
 * Writing the same color back is a no-op (runs 52911903998 & 52911954749), so startup must:
 * 1. Query OSC 10 (no answer = write nothing and continue as today).
 * 2. Write a clearly different text color, fence with DA1, wait for several equal `stty` sizes.
 * 3. Write the old color back, fence with DA1, wait again for several equal `stty` sizes.
 * 4. Record both sizes; if the size changes back on restore, say so and stop startup.
 */
export async function settleITerm2Osc10Startup(input: {
  readGeometry: () => Promise<GeometryMeasurement>
  queryWithSentinelOutcome: (
    sequence: string,
    pattern: RegExp,
    timeoutMs?: number,
  ) => Promise<Pick<TerminalQueryOutcome, "reason" | "match">>
  write: (text: string) => void
  sleep?: (ms: number) => Promise<void>
  requiredStableReads?: number
  pollIntervalMs?: number
  maxPolls?: number
  queryTimeoutMs?: number
}): Promise<ITerm2Osc10StartupResult> {
  const sleep = input.sleep ?? ((ms: number) => delay(ms).then(() => undefined))
  const requiredStableReads = input.requiredStableReads ?? DEFAULT_REQUIRED_STABLE_READS
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const maxPolls = input.maxPolls ?? DEFAULT_MAX_POLLS
  const queryTimeoutMs = input.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS

  const beforeMeasurement = await input.readGeometry()
  const sizeBefore = sizeOf(beforeMeasurement)

  const reply = await input.queryWithSentinelOutcome(OSC10_QUERY, OSC10_REPLY_PATTERN, queryTimeoutMs)
  const answeredColor = reply.reason === "reply" ? reply.match?.[1] : undefined
  if (!answeredColor) {
    return {
      record: {
        status: "silent",
        wrote: false,
        sizeBefore,
        sizeAfterDifferent: sizeBefore,
        sizeAfterRestore: sizeBefore,
        sizeAfter: sizeBefore,
        changed: false,
        changedBack: false,
        stableReads: 0,
        stableReadsAfterDifferent: 0,
        stableReadsAfterRestore: 0,
        polls: 0,
        pollsAfterDifferent: 0,
        pollsAfterRestore: 0,
      },
      settledGeometry: undefined,
    }
  }
  if (!OSC10_SAFE_COLOR.test(answeredColor)) {
    return {
      record: {
        status: "malformed",
        wrote: false,
        sizeBefore,
        sizeAfterDifferent: sizeBefore,
        sizeAfterRestore: sizeBefore,
        sizeAfter: sizeBefore,
        changed: false,
        changedBack: false,
        stableReads: 0,
        stableReadsAfterDifferent: 0,
        stableReadsAfterRestore: 0,
        polls: 0,
        pollsAfterDifferent: 0,
        pollsAfterRestore: 0,
      },
      settledGeometry: undefined,
    }
  }

  const differentColor = pickDifferentOsc10Color(answeredColor)

  // Phase 1: write a clearly different foreground color and wait for several equal sizes.
  input.write(`\x1b]10;${differentColor}\x07`)
  await input.queryWithSentinelOutcome("", DA1_PATTERN, queryTimeoutMs)
  const afterDifferent = await pollUntilStableSize({
    readGeometry: input.readGeometry,
    sleep,
    requiredStableReads,
    pollIntervalMs,
    maxPolls,
  })

  // Phase 2: ALWAYS write the original foreground color back and wait again for several equal sizes.
  input.write(`\x1b]10;${answeredColor}\x07`)
  await input.queryWithSentinelOutcome("", DA1_PATTERN, queryTimeoutMs)
  const afterRestore = await pollUntilStableSize({
    readGeometry: input.readGeometry,
    sleep,
    requiredStableReads,
    pollIntervalMs,
    maxPolls,
  })

  const changedAfterDifferent =
    sizeBefore !== null && afterDifferent.size !== null && !sizesEqual(sizeBefore, afterDifferent.size)
  const changedOnRestore =
    afterDifferent.size !== null && afterRestore.size !== null && !sizesEqual(afterDifferent.size, afterRestore.size)
  const changedBack = changedAfterDifferent && sizesEqual(sizeBefore, afterRestore.size)

  const baseRecord = {
    wrote: true,
    sizeBefore,
    sizeAfterDifferent: afterDifferent.size,
    sizeAfterRestore: afterRestore.size,
    sizeAfter: afterRestore.size,
    changed: changedAfterDifferent,
    changedBack,
    stableReads: afterRestore.stableReads,
    stableReadsAfterDifferent: afterDifferent.stableReads,
    stableReadsAfterRestore: afterRestore.stableReads,
    polls: afterDifferent.polls + afterRestore.polls,
    pollsAfterDifferent: afterDifferent.polls,
    pollsAfterRestore: afterRestore.polls,
    osc110ResetTarget: "profile-baseline-same-as-written" as const,
  }

  if (changedBack) {
    const reason =
      `iTerm2 window size changed on OSC 10 foreground color write (${formatSize(sizeBefore)} -> ${formatSize(afterDifferent.size)}) ` +
      `and changed back when restoring the original color (${formatSize(afterDifferent.size)} -> ${formatSize(afterRestore.size)}); stopping startup`
    return {
      record: { ...baseRecord, status: "reverted", reason },
      settledGeometry: undefined,
      stopReason: reason,
    }
  }

  if (afterDifferent.settled && afterRestore.settled && changedOnRestore) {
    const reason =
      `iTerm2 window size changed again when restoring the original OSC 10 color ` +
      `(${formatSize(sizeBefore)} -> ${formatSize(afterDifferent.size)} -> ${formatSize(afterRestore.size)}); stopping startup`
    return {
      record: { ...baseRecord, status: "unstable", reason },
      settledGeometry: undefined,
      stopReason: reason,
    }
  }

  if (afterDifferent.settled && afterRestore.settled) {
    return {
      record: { ...baseRecord, status: "settled" },
      settledGeometry: afterRestore.measurement,
    }
  }

  return {
    record: { ...baseRecord, status: "unstable" },
    settledGeometry: afterRestore.measurement?.status === "measured" ? afterRestore.measurement : undefined,
  }
}
