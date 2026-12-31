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

export interface ITerm2Osc10StartupRecord {
  status: "settled" | "silent" | "malformed" | "unstable"
  wrote: boolean
  sizeBefore: { rows: number; cols: number } | null
  sizeAfter: { rows: number; cols: number } | null
  changed: boolean
  stableReads: number
  polls: number
  /**
   * iTerm2 PTYSession.m:20131-20195, 20227-20250: the first escape-sequence color write calls
   * baselinesRememberingKeys: before overwriting _profile, so OSC 110 restores the profile's own
   * pre-escape-sequence baseline (which here equals the color written back).
   */
  osc110ResetTarget: "profile-baseline-same-as-written"
}

export interface ITerm2Osc10StartupResult {
  record: ITerm2Osc10StartupRecord
  settledGeometry: GeometryMeasurement | undefined
}

function sizeOf(measurement: GeometryMeasurement | undefined): { rows: number; cols: number } | null {
  if (!measurement || measurement.status !== "measured") return null
  return { rows: measurement.rows, cols: measurement.cols }
}

/**
 * #34529 Piece 11 (@cpo/term 3fc50627): iTerm2's first escape-sequence foreground color write
 * (OSC 10) in a non-divorced session divorces the session profile and runs `setProfile:plan:`
 * (PTYSession.m:20301-20308, 20364-20394), which can grow the grid from 80 to 81 columns mid-run.
 *
 * Run this ONLY for iTerm2, BEFORE startup records `stty` grant geometry and `CSI 18t`:
 * ask OSC 10, write back the exact color it answered (if any), wait until `stty` gives the same
 * size several times in a row, then hand that settled measurement back as startup's grant size.
 * No answer = write nothing and go on as today.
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
  const sleep = input.sleep ?? ((ms: number) => Bun.sleep(ms))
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
        sizeAfter: sizeBefore,
        changed: false,
        stableReads: 0,
        polls: 0,
        osc110ResetTarget: "profile-baseline-same-as-written",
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
        sizeAfter: sizeBefore,
        changed: false,
        stableReads: 0,
        polls: 0,
        osc110ResetTarget: "profile-baseline-same-as-written",
      },
      settledGeometry: undefined,
    }
  }

  input.write(`\x1b]10;${answeredColor}\x07`)
  // Fence with DA1 so the terminal has parsed the OSC 10 write before stty polling begins.
  await input.queryWithSentinelOutcome("", DA1_PATTERN, queryTimeoutMs)

  let lastMeasurement: GeometryMeasurement | undefined
  let lastSize: { rows: number; cols: number } | null = null
  let consecutive = 0
  let polls = 0

  for (let poll = 1; poll <= maxPolls; poll++) {
    polls = poll
    const current = await input.readGeometry()
    const currentSize = sizeOf(current)
    if (
      currentSize !== null &&
      lastSize !== null &&
      currentSize.rows === lastSize.rows &&
      currentSize.cols === lastSize.cols
    ) {
      consecutive += 1
    } else if (currentSize !== null) {
      consecutive = 1
    } else {
      consecutive = 0
    }
    lastMeasurement = current
    lastSize = currentSize
    if (consecutive >= requiredStableReads) {
      const changed =
        sizeBefore !== null &&
        currentSize !== null &&
        (sizeBefore.rows !== currentSize.rows || sizeBefore.cols !== currentSize.cols)
      return {
        record: {
          status: "settled",
          wrote: true,
          sizeBefore,
          sizeAfter: currentSize,
          changed,
          stableReads: consecutive,
          polls,
          osc110ResetTarget: "profile-baseline-same-as-written",
        },
        settledGeometry: current,
      }
    }
    if (poll < maxPolls) await sleep(pollIntervalMs)
  }

  const changed =
    sizeBefore !== null && lastSize !== null && (sizeBefore.rows !== lastSize.rows || sizeBefore.cols !== lastSize.cols)
  return {
    record: {
      status: "unstable",
      wrote: true,
      sizeBefore,
      sizeAfter: lastSize,
      changed,
      stableReads: consecutive,
      polls,
      osc110ResetTarget: "profile-baseline-same-as-written",
    },
    settledGeometry: lastMeasurement?.status === "measured" ? lastMeasurement : undefined,
  }
}
