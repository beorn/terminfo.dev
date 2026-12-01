/**
 * @failure A harness record that is missing reads as present, a malformed one reads as empty, or the capture-bound test
 *   holds an overrun its captures do not account for (#39690, @cto 849f851b).
 * @level l1
 * @consumer docs/data/selected-results.ts keptDecidedCell instrument-limit hold, and #39689 per-probe budgets (#39690)
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import {
  PROBE_DIGESTS_KEY,
  ROW_TIMING_KEY,
  isCaptureBound,
  probeDigestsReply,
  readProbeDigests,
  readRowTiming,
  rowTimingReply,
  COLLECTOR_RUNTIME_KEY,
  collectorRuntimeReply,
  readCollectorRuntime,
} from "./harness-records.ts"

describe("collector.rowTiming and collector.probeDigests", () => {
  // #33589: runtime facts must survive collection unchanged; a site build may never supply a missing runtime.
  it("retains the measured collector runtime and refuses malformed present measurements", () => {
    const runtime = {
      v: 1 as const,
      name: "bun" as const,
      version: "1.4.4",
      revision: "abcdef123",
      platform: "linux",
      arch: "x64",
    }
    expect(readCollectorRuntime({ [COLLECTOR_RUNTIME_KEY]: collectorRuntimeReply(runtime) })).toEqual(runtime)
    expect(readCollectorRuntime({})).toBeUndefined()
    for (const change of [
      { v: 2 },
      { name: "node" },
      { version: "" },
      { revision: undefined },
      { platform: 42 },
      { arch: "" },
    ]) {
      expect(() =>
        readCollectorRuntime({ [COLLECTOR_RUNTIME_KEY]: JSON.stringify({ ...runtime, ...change }) }),
      ).toThrow(/collector\.runtime/)
    }
  })
  it("round-trips what the collector writes, and a missing record is unknown", () => {
    const timing = new Map([["sgr.bold", { wallMs: 45_000, captures: 24, medianGapMs: 1850, lastAtMs: 42_551 }]])
    expect(readRowTiming({ [ROW_TIMING_KEY]: rowTimingReply(timing) })).toEqual(timing)
    // #33589: source execution facts survive the raw record; old closure hashes never become those facts.
    const digests = new Map([
      [
        "sgr.bold",
        {
          own: "527f1ac90cfdc682",
          closure: "f421fdc64f5a2778".repeat(4),
          closureVersion: 2 as const,
          execution: "a".repeat(64),
        },
      ],
    ])
    expect(JSON.parse(probeDigestsReply(digests))).toEqual({
      v: 3,
      digests: {
        "sgr.bold": {
          own: "527f1ac90cfdc682",
          closure: "f421fdc64f5a2778".repeat(4),
          execution: "a".repeat(64),
        },
      },
    })
    expect(readProbeDigests({ [PROBE_DIGESTS_KEY]: probeDigestsReply(digests) })).toEqual(digests)
    expect(
      readProbeDigests({
        [PROBE_DIGESTS_KEY]: JSON.stringify({
          v: 2,
          digests: { "sgr.bold": { own: "527f1ac90cfdc682", closure: "f421fdc64f5a2778" } },
        }),
      }),
    ).toEqual(new Map([["sgr.bold", { own: "527f1ac90cfdc682", closure: "f421fdc64f5a2778" }]]))
    // The first #39690 shape (v1, closure only) still reads, with no own digest, so it can hold nothing.
    expect(
      readProbeDigests({ [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 1, digests: { "sgr.bold": "f421fdc64f5a2778" } }) }),
    ).toEqual(new Map([["sgr.bold", { closure: "f421fdc64f5a2778" }]]))
    expect(readRowTiming({})).toBeUndefined()
    expect(readProbeDigests({})).toBeUndefined()
  })

  it("refuses a present record that is malformed or of another version, by name", () => {
    expect(() => readRowTiming({ [ROW_TIMING_KEY]: "{" })).toThrow(/collector\.rowTiming: invalid JSON/)
    expect(() => readRowTiming({ [ROW_TIMING_KEY]: JSON.stringify({ rows: {} }) })).toThrow(
      /collector\.rowTiming: has v undefined, this reader reads v 1/,
    )
    expect(() =>
      readRowTiming({ [ROW_TIMING_KEY]: JSON.stringify({ v: 1, rows: { "sgr.bold": { wallMs: 1, captures: -1 } } }) }),
    ).toThrow(/collector\.rowTiming: sgr\.bold\.captures is -1/)
    expect(() =>
      readProbeDigests({ [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 2, digests: { "sgr.bold": { own: "XYZ" } } }) }),
    ).toThrow(/collector\.probeDigests: sgr\.bold\.own "XYZ" is not lowercase hex/)
    expect(() => readProbeDigests({ [PROBE_DIGESTS_KEY]: JSON.stringify({ v: 4, digests: {} }) })).toThrow(
      /collector\.probeDigests: has v 4, this reader reads v 1, 2, 3/,
    )
    for (const execution of [undefined, "a".repeat(16), "X".repeat(64)]) {
      expect(() =>
        readProbeDigests({
          [PROBE_DIGESTS_KEY]: JSON.stringify({
            v: 3,
            digests: {
              "sgr.bold": { own: "527f1ac90cfdc682", closure: "f".repeat(64), execution },
            },
          }),
        }),
      ).toThrow(/collector\.probeDigests: sgr\.bold\.execution .* is not a SHA256 digest/)
    }
  })

  it("calls an overrun capture-bound only when captures x median gap reach 90% of the wall", () => {
    expect(isCaptureBound({ wallMs: 45_000, captures: 24, medianGapMs: 1850, lastAtMs: 0 })).toBe(true)
    expect(isCaptureBound({ wallMs: 45_000, captures: 25, medianGapMs: 1620, lastAtMs: 0 })).toBe(true) // 40.5 s, exactly 90%
    expect(isCaptureBound({ wallMs: 45_000, captures: 25, medianGapMs: 1619, lastAtMs: 0 })).toBe(false)
    expect(isCaptureBound({ wallMs: 45_000, captures: 0, medianGapMs: 0, lastAtMs: 0 })).toBe(false)
    expect(isCaptureBound(undefined)).toBe(false)
  })
})
