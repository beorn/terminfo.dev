/**
 * @failure iTerm2 grows from 80 to 81 columns on the first OSC 10 foreground-color write mid-run,
 *   invalidating subsequent rows against startup geometry; or startup writes when OSC 10 is silent
 *   or leaks sensitive data into the startup record (#34529 Piece 11).
 * @level l1
 * @consumer serve.ts startup before stty grant and CSI 18t corroboration for iTerm2 runs
 * @testonly none
 */
import { expect, test } from "vitest"
import type { GeometryMeasurement } from "./owned-terminal.ts"
import { settleITerm2Osc10Startup } from "./iterm2-startup.ts"

const measured = (rows: number, cols: number): GeometryMeasurement => ({
  status: "measured",
  at: "2026-12-31T05:00:00.000Z",
  source: "stty size on a /dev/fd reopen of the verified output device",
  rows,
  cols,
  stdout: `${rows} ${cols}\n`,
  stderr: "",
})

test("writes back the exact OSC 10 color, waits for stable 25x81 stty reads, and records before/after cleanly", async () => {
  const writes: string[] = []
  const queries: string[] = []
  // Before write: 25x80; first two post-write polls still see 25x80 before iTerm2's main thread
  // finishes divorcing the profile and resizes to 25x81; then 5 consecutive 25x81 reads settle it.
  const sizes = [
    measured(25, 80),
    measured(25, 80),
    measured(25, 80),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
  ]
  let idx = 0
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => sizes[Math.min(idx++, sizes.length - 1)]!,
    queryWithSentinelOutcome: async (sequence, pattern) => {
      queries.push(sequence)
      if (sequence === "\x1b]10;?\x07") {
        const raw = "\x1b]10;rgb:1010/1010/1010\x1b\\\x1b[?64;1;2c"
        return { reason: "reply", match: pattern.exec(raw) }
      }
      const da1 = "\x1b[?64;1;2c"
      return { reason: "reply", match: pattern.exec(da1) }
    },
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual(["\x1b]10;rgb:1010/1010/1010\x07"])
  expect(queries).toEqual(["\x1b]10;?\x07", ""])
  expect(result.settledGeometry).toMatchObject({ status: "measured", rows: 25, cols: 81 })
  expect(result.record).toEqual({
    status: "settled",
    wrote: true,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 81 },
    changed: true,
    stableReads: 5,
    polls: 7,
    osc110ResetTarget: "profile-baseline-same-as-written",
  })
  // Record contains no raw terminal strings, paths, or secrets.
  expect(JSON.stringify(result.record)).not.toContain("1010")
})

test("records settled with changed=false when iTerm2 stays 25x80 after writing back OSC 10", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async (sequence, pattern) => {
      if (sequence === "\x1b]10;?\x07") {
        const raw = "\x1b]10;rgb:0000/0000/0000\x07"
        return { reason: "reply", match: pattern.exec(raw) }
      }
      return { reason: "reply", match: pattern.exec("\x1b[?64c") }
    },
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual(["\x1b]10;rgb:0000/0000/0000\x07"])
  expect(result.settledGeometry).toMatchObject({ status: "measured", rows: 25, cols: 80 })
  expect(result.record).toMatchObject({
    status: "settled",
    wrote: true,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: false,
    stableReads: 5,
    polls: 5,
  })
})

test("writes nothing and continues as today when OSC 10 gets no answer", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async () => ({ reason: "timeout", match: null }),
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual([])
  expect(result.settledGeometry).toBeUndefined()
  expect(result.record).toMatchObject({
    status: "silent",
    wrote: false,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: false,
    polls: 0,
  })
})

test("refuses to write back a malformed OSC 10 payload", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async (_sequence, pattern) => ({
      reason: "reply",
      match: pattern.exec("\x1b]10;not a color;inject\x07"),
    }),
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual([])
  expect(result.settledGeometry).toBeUndefined()
  expect(result.record).toMatchObject({ status: "malformed", wrote: false })
})

test("reports unstable if stty never stabilizes within maxPolls", async () => {
  let toggle = 0
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, toggle++ % 2 === 0 ? 80 : 81),
    queryWithSentinelOutcome: async (sequence, pattern) =>
      sequence === "\x1b]10;?\x07"
        ? { reason: "reply", match: pattern.exec("\x1b]10;rgb:1010/1010/1010\x07") }
        : { reason: "reply", match: pattern.exec("\x1b[?64c") },
    write: () => {},
    sleep: async () => {},
    maxPolls: 6,
  })

  expect(result.record).toMatchObject({ status: "unstable", wrote: true, polls: 6 })
})
