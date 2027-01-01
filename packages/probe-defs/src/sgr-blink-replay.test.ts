/**
 * @failure sgr.blink decides on the interval it requested instead of the samples it achieved, so a
 *   slow capture aliases a real blink into a one-way change (Terminal.app 3053c5ec) and a short
 *   flat series decides Unsupported on evidence that could not have seen a blink (alacritty
 *   6fa9cc2b, ghostty 97f0b21b) (#33117).
 * @level l1
 * @consumer app sgr.blink results projected into terminal support cells
 * @testonly blinkSeriesDecision: replaying a stored frame series cannot re-run the live capture
 *   schedule, so the series decision is exported for these replay cases alone
 */
import { expect, test } from "vitest"
import { createCallLog, readCallLog, withCallLog } from "../../viprobe/src/index.ts"
import { blinkSeriesDecision, sgrProbes } from "./sgr.ts"
import type { ObservationFrame, TermProbeSource } from "./types.ts"

/**
 * The six stored series, distilled from content/probes-apps records: styled regionDigest slices
 * (digest[7:15], distinctness preserved), capturedAt as ms from the first styled frame, and the
 * plain-line digests in capture order. Expected verdicts and witness numbers are the reference
 * replay's (blink-rule-proof, @dev/luna6, #33117).
 */
const SERIES = [
  {
    record: "terminal-app-2.15-macos-1991f8e4251a87f27fdc6dc085b2ab62",
    stored: "supported",
    styled: [
      "8223f6ed",
      "8223f6ed",
      "1ca66197",
      "8223f6ed",
      "1ca66197",
      "1ca66197",
      "8223f6ed",
      "1ca66197",
      "8223f6ed",
    ],
    capturedAt: [0, 622, 1211, 1827, 2364, 2942, 3721, 4337, 4925],
    plain: Array.from({ length: 10 }, () => "8223f6ed"),
    halfPeriodMs: 602,
  },
  {
    record: "kitty-0.49.2-linux-b09e6e5cab7a3a07c0754538b2d949d6",
    stored: "supported",
    styled: [
      "27975cbb",
      "05691908",
      "27975cbb",
      "05691908",
      "27975cbb",
      "05691908",
      "27975cbb",
      "05691908",
      "27975cbb",
    ],
    capturedAt: [0, 468, 933, 1414, 1890, 2355, 2830, 3301, 3781],
    plain: Array.from({ length: 10 }, () => "27975cbb"),
    halfPeriodMs: 473,
  },
  {
    record: "xterm-411-linux-524cbe6f4f80add55354810f35fd57c7",
    stored: "supported",
    styled: [
      "07d025f0",
      "b1dee2d8",
      "07d025f0",
      "b1dee2d8",
      "07d025f0",
      "b1dee2d8",
      "07d025f0",
      "07d025f0",
      "b1dee2d8",
    ],
    capturedAt: [0, 595, 1210, 1787, 2342, 2903, 3512, 4070, 4650],
    plain: Array.from({ length: 10 }, () => "07d025f0"),
    halfPeriodMs: 591,
  },
  {
    record: "terminal-app-2.15-macos-3053c5ec940f5c18d6a4043a210e2c94",
    stored: "probe-todo",
    styled: [
      "8223f6ed",
      "1ca66197",
      "1ca66197",
      "1ca66197",
      "1ca66197",
      "1ca66197",
      "1ca66197",
      "1ca66197",
      "1ca66197",
    ],
    capturedAt: [0, 1105, 2095, 3168, 4156, 5130, 6246, 7129, 7885],
    plain: Array.from({ length: 10 }, () => "8223f6ed"),
    witness: { frames: 9, spanMs: 7885, gapMinMs: 756, gapMedianMs: 989, gapMaxMs: 1116 },
  },
  {
    record: "alacritty-0.17.0-linux-6fa9cc2b3098dd1d90dc89d2c60ad7a4",
    stored: "unsupported",
    styled: Array.from({ length: 9 }, () => "dc94e8db"),
    capturedAt: [0, 532, 1047, 1581, 2115, 2649, 3178, 3710, 4249],
    plain: Array.from({ length: 10 }, () => "dc94e8db"),
    witness: { frames: 9, spanMs: 4249, gapMinMs: 515, gapMedianMs: 533, gapMaxMs: 539 },
  },
  {
    record: "ghostty-1.4.0-linux-97f0b21b46a75ea76f81c85ff1611483",
    stored: "unsupported",
    styled: Array.from({ length: 9 }, () => "fec1dd01"),
    capturedAt: [0, 547, 1099, 1643, 2187, 2741, 3278, 3815, 4357],
    plain: Array.from({ length: 10 }, () => "fec1dd01"),
    witness: { frames: 9, spanMs: 4357, gapMinMs: 537, gapMedianMs: 544, gapMaxMs: 554 },
  },
] as const

test.each(SERIES.filter((entry) => "halfPeriodMs" in entry))(
  "stored supported series $record replays supported with its measured half-period",
  ({ styled, capturedAt, plain, halfPeriodMs }) => {
    const verdict = blinkSeriesDecision({ styled, plain, capturedAt, focusQualified: false })
    expect(verdict.kind).toBe("supported")
    expect(verdict.witness).toMatchObject({ frames: styled.length, halfPeriodMs })
    expect(verdict.witness.gapMinMs).toBeTypeOf("number")
    expect(verdict.witness.gapMedianMs).toBeTypeOf("number")
    expect(verdict.witness.gapMaxMs).toBeTypeOf("number")
  },
)

test.each(SERIES.filter((entry) => "witness" in entry))(
  "stored series $record (stored $stored) replays open: capture too slow to decide blink",
  ({ styled, capturedAt, plain, witness }) => {
    const verdict = blinkSeriesDecision({ styled, plain, capturedAt, focusQualified: false })
    expect(verdict).toMatchObject({ kind: "open", reason: "capture-too-slow" })
    expect(verdict.witness).toMatchObject(witness)
  },
)

const GATE_TIMES = Array.from({ length: 16 }, (_, index) => index * 500)
const STEADY = Array.from({ length: 17 }, () => "p")

test("a flat series inside the gate is negative-decidable", () => {
  const verdict = blinkSeriesDecision({
    styled: Array.from({ length: 16 }, () => "a"),
    plain: STEADY,
    capturedAt: GATE_TIMES,
    focusQualified: false,
  })
  expect(verdict.kind).toBe("negative-decidable")
  expect(verdict.witness).toMatchObject({ frames: 16, spanMs: 7500, transitions: 0 })
})

test("one change then stillness inside the gate is negative-decidable, never a paint-settle refusal", () => {
  const verdict = blinkSeriesDecision({
    styled: [...Array.from({ length: 8 }, () => "a"), ...Array.from({ length: 8 }, () => "b")],
    plain: STEADY,
    capturedAt: GATE_TIMES,
    focusQualified: false,
  })
  expect(verdict.kind).toBe("negative-decidable")
  expect(verdict.witness.transitions).toBe(1)
})

test("several changes without a return inside the gate stay open", () => {
  const verdict = blinkSeriesDecision({
    styled: [
      ...Array.from({ length: 6 }, () => "a"),
      ...Array.from({ length: 5 }, () => "b"),
      ...Array.from({ length: 5 }, () => "c"),
    ],
    plain: STEADY,
    capturedAt: GATE_TIMES,
    focusQualified: false,
  })
  expect(verdict).toMatchObject({ kind: "open", reason: "changed-without-return" })
})

test("a moved plain line vetoes every other reading", () => {
  const verdict = blinkSeriesDecision({
    styled: Array.from({ length: 16 }, (_, index) => (index % 2 === 0 ? "a" : "b")),
    plain: STEADY.map((value, index) => (index === 3 ? "q" : value)),
    capturedAt: GATE_TIMES,
    focusQualified: false,
  })
  expect(verdict).toMatchObject({ kind: "open", reason: "control-moved" })
})

// #34549 (@cto coverage criterion ruling): a bounded gap does not establish phase coverage. Both series
// clear 12 frames and 6000 ms with no gap above 510 ms, yet a 50%-duty blink inside the declared class reads
// "on" at every sample: period 1000 ms at phase 0, and period 5002/5 ms at phase 1/10 ms
// ((10t + 1) mod 10004 < 5002 for every t). Neither may decide a negative.
const PHASE_LOCKED = [
  {
    name: "1000 ms alias",
    capturedAt: [0, 490, 1000, 1490, 2000, 2490, 3000, 3490, 4000, 4490, 5000, 5490, 6000, 6490, 7000, 7490],
    blind: [998.4, 1001.6],
  },
  {
    name: "1000.4 ms fractional alias",
    capturedAt: [1, 500, 1001, 1500, 2001, 2500, 3002, 3501, 4002, 4501, 5003, 5502, 6003, 6502, 7003, 7502],
    blind: [1000.28, 1000.47],
  },
] as const

test.each(PHASE_LOCKED)("a flat series phase-locked to a class period stays open: $name", ({ capturedAt, blind }) => {
  const verdict = blinkSeriesDecision({
    styled: capturedAt.map(() => "a"),
    plain: STEADY,
    capturedAt,
    focusQualified: true,
  })
  expect(verdict).toMatchObject({ kind: "open", reason: "phase-uncovered" })
  // The witness names a period inside the measured uncovered interval (an independent 0.001 ms scan).
  expect(verdict.witness.uncoveredPeriodMs).toBeGreaterThan(blind[0])
  expect(verdict.witness.uncoveredPeriodMs).toBeLessThan(blind[1])
})

test("the coverage check reads epoch capture times like their offsets", () => {
  // Live capturedAt is Date.now(); the check must not lose precision on it (scaled by a rational
  // period's denominator, raw epoch values pass 2^53).
  const epoch = 1_795_030_000_000
  for (const { capturedAt } of PHASE_LOCKED) {
    const shifted = capturedAt.map((t) => t + epoch)
    const [atOffset, atEpoch] = [capturedAt, shifted].map(
      (times) =>
        blinkSeriesDecision({ styled: times.map(() => "a"), plain: STEADY, capturedAt: times, focusQualified: true })
          .witness.uncoveredPeriodMs,
    )
    expect(atEpoch).toBe(atOffset)
  }
  const covered = timesOf(RETAINED_GAPS[0].gaps).map((t) => t + epoch)
  expect(
    blinkSeriesDecision({ styled: covered.map(() => "a"), plain: STEADY, capturedAt: covered, focusQualified: true })
      .kind,
  ).toBe("negative-decidable")
})

test("a return still decides Supported at phase-locked capture times", () => {
  const capturedAt = PHASE_LOCKED[0].capturedAt
  const verdict = blinkSeriesDecision({
    styled: capturedAt.map((_, index) => (index % 4 < 2 ? "a" : "b")),
    plain: STEADY,
    capturedAt,
    focusQualified: false,
  })
  expect(verdict.kind).toBe("supported")
})

// Achieved capture times of the seven retained Linux runs (draft records named in
// /hh/var/@cto/do-20261114T1623/blink34549-independent-2123.json and 34549-bound-retained-proof-1108.json),
// as gaps. Every one covers the declared class, so every one decides, whatever its largest gap; under the
// former 545 ms ceiling only the run whose largest gap is 545 ms did, and the rest stayed capture too slow.
const RETAINED_GAPS = [
  {
    run: "alacritty 2026-11-17T12-06",
    gaps: [523, 522, 542, 537, 525, 508, 514, 543, 537, 536, 540, 536, 548, 556, 571],
  },
  {
    run: "alacritty 2026-11-17T19-21",
    gaps: [543, 506, 474, 491, 466, 481, 481, 480, 486, 512, 531, 518, 529, 611, 546],
  },
  {
    run: "alacritty 2026-11-18T00-06",
    gaps: [519, 479, 502, 499, 516, 522, 522, 503, 524, 528, 574, 509, 497, 505, 535],
  },
  {
    run: "alacritty 2026-11-18T12-06",
    gaps: [499, 507, 476, 493, 556, 526, 549, 520, 549, 523, 539, 518, 504, 499, 500],
  },
  {
    run: "ghostty 2026-11-17T10-36",
    gaps: [626, 608, 628, 646, 772, 668, 784, 537, 552, 566, 585, 556, 544, 538, 559],
  },
  {
    run: "ghostty 2026-11-17T17-51",
    gaps: [543, 472, 474, 475, 465, 503, 493, 515, 486, 500, 493, 545, 486, 518, 492],
  },
  {
    run: "ghostty 2026-11-17T22-36",
    gaps: [476, 482, 470, 510, 473, 510, 486, 507, 502, 502, 546, 506, 637, 595, 470],
  },
] as const
const timesOf = (gaps: readonly number[]) =>
  gaps.reduce<number[]>((times, gap) => [...times, (times.at(-1) ?? 0) + gap], [0])

test.each(RETAINED_GAPS)("retained flat run $run covers the declared class", ({ gaps }) => {
  const capturedAt = timesOf(gaps)
  const verdict = blinkSeriesDecision({
    styled: capturedAt.map(() => "a"),
    plain: STEADY,
    capturedAt,
    focusQualified: true,
  })
  expect(verdict.witness.uncoveredPeriodMs).toBeUndefined()
  expect(verdict.kind).toBe("negative-decidable")
})

// #34529 Piece 10 (@cpo/term 994b9426): the five open Mac apps from ops-52887884103, with their
// actual stored capturedAt offsets and per-frame screencapture durations (imageMs).
// Warp, iTerm2, VS Code and Cursor all hit `phase-uncovered`; cmux's 15431 ms recorded span had
// enough jitter to pass phase coverage on paper, yet exceeded the 15000 ms input-age limit and
// missed focus. With series capture every one finishes in ~7.5-7.7 s with both start and end
// timestamps covering 600..3000 ms.
const MAC_52887884103 = [
  {
    app: "warp",
    recordedPhaseUncoveredMs: 616.432,
    offsets: [0, 551, 1124, 1793, 2385, 2935, 3493, 4025, 4722, 5437, 6140, 6938, 7693, 8340, 8912, 9474],
    imageMs: [82, 85, 109, 78, 121, 73, 102, 108, 128, 102, 107, 124, 100, 100, 81, 93],
  },
  {
    app: "iterm2",
    recordedPhaseUncoveredMs: 665.085,
    offsets: [0, 706, 1396, 2087, 2801, 3617, 4374, 5062, 5764, 6467, 7152, 7861, 8546, 9272, 9948, 10638],
    imageMs: [112, 105, 110, 113, 120, 136, 117, 117, 112, 112, 106, 114, 109, 112, 104, 114],
  },
  {
    app: "com.microsoft.VSCode",
    recordedPhaseUncoveredMs: 806.976,
    offsets: [0, 849, 1645, 2596, 3409, 4275, 5193, 6036, 6865, 7711, 8621, 9521, 10347, 11179, 11991, 12910],
    imageMs: [110, 124, 117, 144, 132, 128, 125, 124, 137, 131, 147, 121, 114, 127, 137, 147],
  },
  {
    app: "cursor",
    recordedPhaseUncoveredMs: 687.056,
    offsets: [0, 1248, 2412, 3993, 5192, 6537, 8127, 9385, 10877, 12324, 13676, 15181, 16694, 18121, 19585, 20843],
    imageMs: [159, 177, 151, 239, 189, 201, 289, 175, 211, 243, 197, 259, 215, 231, 211, 183],
  },
  {
    app: "cmux",
    recordedPhaseUncoveredMs: undefined,
    offsets: [0, 940, 1982, 3124, 4419, 5497, 6574, 7789, 9023, 10191, 11080, 11898, 12721, 13614, 14474, 15431],
    imageMs: [143, 139, 153, 184, 193, 186, 151, 200, 170, 206, 127, 125, 148, 142, 141, 150],
  },
] as const

const BLINK_REQUESTED_OFFSETS = timesOf([470, 510, 478, 510, 483, 509, 486, 510, 492, 508, 510, 509, 510, 507, 508])

function simulateMacSeries(imageMs: readonly number[]) {
  const captureStartedAt: number[] = []
  const capturedAt: number[] = []
  let now = 0
  for (let index = 0; index < BLINK_REQUESTED_OFFSETS.length; index++) {
    const requested = BLINK_REQUESTED_OFFSETS[index]!
    if (now < requested) now = requested
    captureStartedAt.push(now)
    now += imageMs[index]!
    capturedAt.push(now)
  }
  return { captureStartedAt, capturedAt }
}

test.each(MAC_52887884103)(
  "stored Mac run 52887884103 $app matches its recorded behavior and decides with series start+end times",
  ({ recordedPhaseUncoveredMs, offsets, imageMs }) => {
    const oldVerdict = blinkSeriesDecision({
      styled: offsets.map(() => "a"),
      plain: STEADY,
      capturedAt: offsets,
      focusQualified: true,
    })
    if (recordedPhaseUncoveredMs !== undefined) {
      expect(oldVerdict).toMatchObject({
        kind: "open",
        reason: "phase-uncovered",
        witness: { uncoveredPeriodMs: recordedPhaseUncoveredMs },
      })
    } else {
      expect(oldVerdict.kind).toBe("negative-decidable")
      expect(oldVerdict.witness.spanMs).toBeGreaterThan(15_000)
    }

    const { captureStartedAt, capturedAt } = simulateMacSeries(imageMs)
    const seriesVerdict = blinkSeriesDecision({
      styled: capturedAt.map(() => "a"),
      plain: STEADY,
      captureStartedAt,
      capturedAt,
      focusQualified: true,
    })
    expect(seriesVerdict.witness.uncoveredPeriodMs).toBeUndefined()
    expect(seriesVerdict.witness.spanMs).toBeLessThan(10_000)
    expect(seriesVerdict.kind).toBe("negative-decidable")
  },
)

test("a text that blinks every 600 ms is seen as blinking across all phases in the Mac series", () => {
  // Use the slowest app's screencapture durations (Cursor, 151..289 ms).
  const { captureStartedAt, capturedAt } = simulateMacSeries(MAC_52887884103[3].imageMs)
  for (let phase = 0; phase < 600; phase += 25) {
    // Sample at the midpoint of each [captureStartedAt, capturedAt] window for a 600 ms 50%-duty blink.
    const styled = captureStartedAt.map((start, i) => {
      const sampleAt = Math.floor((start + capturedAt[i]!) / 2)
      return Math.floor((sampleAt + phase) / 300) % 2 === 0 ? "on" : "off"
    })
    const verdict = blinkSeriesDecision({
      styled,
      plain: STEADY,
      captureStartedAt,
      capturedAt,
      focusQualified: false,
    })
    expect(verdict.kind, `phase ${phase} ms`).toBe("supported")
  }
})

test("a flat series is a No only when BOTH start times and end times cover 600..3000 ms", () => {
  const covered = timesOf(RETAINED_GAPS[0].gaps)
  const locked = PHASE_LOCKED[0].capturedAt
  // Both covered -> negative-decidable
  expect(
    blinkSeriesDecision({
      styled: covered.map(() => "a"),
      plain: STEADY,
      captureStartedAt: covered,
      capturedAt: covered.map((t) => t + 120),
      focusQualified: true,
    }).kind,
  ).toBe("negative-decidable")
  // Start times covered, end times phase-locked -> open
  const badEnd = blinkSeriesDecision({
    styled: covered.map(() => "a"),
    plain: STEADY,
    captureStartedAt: covered,
    capturedAt: locked,
    focusQualified: true,
  })
  expect(badEnd).toMatchObject({ kind: "open", reason: "phase-uncovered" })
  expect(badEnd.witness.uncoveredEndPeriodMs).toBeTypeOf("number")
  expect(badEnd.witness.uncoveredStartPeriodMs).toBeUndefined()
  // End times covered, start times phase-locked -> open
  const badStart = blinkSeriesDecision({
    styled: covered.map(() => "a"),
    plain: STEADY,
    captureStartedAt: locked,
    capturedAt: covered,
    focusQualified: true,
  })
  expect(badStart).toMatchObject({ kind: "open", reason: "phase-uncovered" })
  expect(badStart.witness.uncoveredStartPeriodMs).toBeTypeOf("number")
  expect(badStart.witness.uncoveredEndPeriodMs).toBeUndefined()
  // Start times span shorter than 6000 ms -> open (capture-too-slow)
  expect(
    blinkSeriesDecision({
      styled: covered.map(() => "a"),
      plain: STEADY,
      captureStartedAt: covered.map((_, i) => i * 350),
      capturedAt: covered,
      focusQualified: true,
    }),
  ).toMatchObject({ kind: "open", reason: "capture-too-slow" })
})

const sgrBlinkProbe = sgrProbes.find((probe) => probe.id === "sgr.blink")!

type FocusTrip = { ownedWindowId: string; helperWindowId: string; focusedWindowIds: [string, string, string] }
const SAME_HELPER: FocusTrip = {
  ownedWindowId: "win-1",
  helperWindowId: "win-2",
  focusedWindowIds: ["win-1", "win-2", "win-1"],
}

function makeBlinkSeriesSource(
  buildSeries: () => ObservationFrame[],
  trips: readonly [FocusTrip, FocusTrip] = [SAME_HELPER, SAME_HELPER],
): TermProbeSource {
  let captureIndex = 0
  let trip = 0
  const pixelGeometry = { cellWidth: 10, cellHeight: 20, cols: 80, rows: 24 }
  const rect = { x: 20, y: 60, width: 50, height: 20 }
  const plainRect = { x: 20, y: 20, width: 50, height: 20 }
  return {
    write: () => {},
    query: async () => "",
    queryWithSentinelOutcome: async () => ({ reason: "timeout" as const, raw: "" }),
    now: () => 10_000,
    rows: 24,
    cols: 80,
    captureGeometry: { geometry: pixelGeometry },
    input: {
      focusRoundTrip: async () => trips[trip++]!,
      injectKey: async () => {},
    },
    readInput: async (_pattern, _timeoutMs, trigger) => {
      await trigger?.()
      return ["a"] as unknown as RegExpMatchArray
    },
    capture: async (request) => {
      captureIndex += 1
      const isRepaintAfter = request.label.includes("Third-region handled repaint")
      return {
        kind: "pixels",
        role: request.role,
        label: request.label,
        ref: `shot-${captureIndex}.png`,
        capturedAt: isRepaintAfter ? 20_000 : 10_100 + captureIndex * 10,
        regionDigest: isRepaintAfter ? "sha256:repainted" : "sha256:plain",
        regionRectangle: rect,
        ...(request.controlCells ? { controlRegionDigest: "sha256:plain", controlRegionRectangle: plainRect } : {}),
      }
    },
    captureSeries: async () => buildSeries(),
  }
}

test("sgr.blink probe uses captureSeries: 600 ms blink -> supported, flat with dual coverage -> unsupported, bad start coverage -> open, short series -> throws", async () => {
  const { captureStartedAt, capturedAt } = simulateMacSeries(MAC_52887884103[3].imageMs)
  const rect = { x: 20, y: 60, width: 50, height: 20 }
  const plainRect = { x: 20, y: 20, width: 50, height: 20 }
  const makeFrames = (
    starts: readonly number[],
    ends: readonly number[],
    styledAt: (index: number) => string,
  ): ObservationFrame[] =>
    starts.map((s, i) => ({
      kind: "pixels" as const,
      role: "target" as const,
      label: `sgr.blink sample ${i}`,
      ref: `series-${i}.png`,
      captureStartedAt: 10_200 + s,
      capturedAt: 10_200 + ends[i]!,
      regionDigest: styledAt(i),
      regionRectangle: rect,
      controlRegionDigest: "sha256:plain",
      controlRegionRectangle: plainRect,
    }))

  // 1. 600 ms blinking text -> supported
  const blinkResult = await sgrBlinkProbe.term!(
    makeBlinkSeriesSource(() =>
      makeFrames(captureStartedAt, capturedAt, (i) =>
        Math.floor((captureStartedAt[i]! + capturedAt[i]!) / 2 / 300) % 2 === 0 ? "sha256:on" : "sha256:off",
      ),
    ),
  )
  expect(blinkResult.pass).toBe(true)
  expect(blinkResult.observation?.outcome).toBe("supported")

  // 2. Flat series with both start & end coverage -> unsupported (No)
  const flatResult = await sgrBlinkProbe.term!(
    makeBlinkSeriesSource(() => makeFrames(captureStartedAt, capturedAt, () => "sha256:plain")),
  )
  expect(flatResult.pass).toBe(false)
  expect(flatResult.observation?.outcome).toBe("unsupported")

  // 3. Flat series with phase-locked start times -> stays open (inconclusive)
  const badStartResult = await sgrBlinkProbe.term!(
    makeBlinkSeriesSource(() => makeFrames(PHASE_LOCKED[0].capturedAt, capturedAt, () => "sha256:plain")),
  )
  expect(badStartResult.pass).toBe(false)
  expect(badStartResult.observation?.outcome).toBe("inconclusive")

  // 4. Shorter series (15 of 16) -> throws (all-or-nothing, never grades a shorter series)
  await expect(
    sgrBlinkProbe.term!(
      makeBlinkSeriesSource(() =>
        makeFrames(captureStartedAt.slice(0, 15), capturedAt.slice(0, 15), () => "sha256:plain"),
      ),
    ),
  ).rejects.toThrow("series capture returned 15 frames; expected 16")
})

test("a flat series is a No when each focus trip opens its own helper window, as macOS does (Cursor run 52906211367)", async () => {
  const { captureStartedAt, capturedAt } = simulateMacSeries(MAC_52887884103[3].imageMs)
  const flat = (): ObservationFrame[] =>
    captureStartedAt.map((start, i) => ({
      kind: "pixels" as const,
      role: "target" as const,
      label: `sgr.blink sample ${i}`,
      ref: `series-${i}.png`,
      captureStartedAt: 10_200 + start,
      capturedAt: 10_200 + capturedAt[i]!,
      regionDigest: "sha256:plain",
      regionRectangle: { x: 20, y: 60, width: 50, height: 20 },
      controlRegionDigest: "sha256:plain",
      controlRegionRectangle: { x: 20, y: 20, width: 50, height: 20 },
    }))
  const trip = (owned: string, helper: string, focused: [string, string, string]): FocusTrip => ({
    ownedWindowId: owned,
    helperWindowId: helper,
    focusedWindowIds: focused,
  })
  const before = trip("33", "45", ["33", "45", "33"])
  const outcome = async (after: FocusTrip) =>
    (await sgrBlinkProbe.term!(makeBlinkSeriesSource(flat, [before, after]))).observation?.outcome

  expect(await outcome(trip("33", "49", ["33", "49", "33"]))).toBe("unsupported")
  expect(await outcome(trip("33", "49", ["33", "49", "50"])), "focus didn't come back").toBe("inconclusive")
  expect(await outcome(trip("33", "49", ["33", "45", "33"])), "another window took the focus").toBe("inconclusive")
  expect(await outcome(trip("34", "49", ["34", "49", "34"])), "another window was measured").toBe("inconclusive")
  expect(await outcome(trip("33", "33", ["33", "33", "33"])), "the focus never left").toBe("inconclusive")
})

test("sgr.blink captureSeries records through withCallLog and replays with identical grade and start/end times", async () => {
  const { captureStartedAt, capturedAt } = simulateMacSeries(MAC_52887884103[3].imageMs)
  const rect = { x: 20, y: 60, width: 50, height: 20 }
  const plainRect = { x: 20, y: 20, width: 50, height: 20 }
  const makeFrames = (styledAt: (index: number) => string): ObservationFrame[] =>
    captureStartedAt.map((s, i) => ({
      kind: "pixels" as const,
      role: "target" as const,
      label: `sgr.blink sample ${i}`,
      ref: `series-${i}.png`,
      captureStartedAt: 10_200 + s,
      capturedAt: 10_200 + capturedAt[i]!,
      regionDigest: styledAt(i),
      regionRectangle: rect,
      controlRegionDigest: "sha256:plain",
      controlRegionRectangle: plainRect,
    }))

  const cases = [
    {
      name: "blinking",
      expectedOutcome: "supported",
      frames: () =>
        makeFrames((i) =>
          Math.floor((captureStartedAt[i]! + capturedAt[i]!) / 2 / 300) % 2 === 0 ? "sha256:on" : "sha256:off",
        ),
    },
    {
      name: "flat-no",
      expectedOutcome: "unsupported",
      frames: () => makeFrames(() => "sha256:plain"),
    },
  ] as const

  for (const entry of cases) {
    const log = createCallLog()
    const live = withCallLog(makeBlinkSeriesSource(entry.frames), { mode: "record", log })
    const liveResult = await sgrBlinkProbe.term!(live.context)
    live.finish()

    const serialized = JSON.stringify(log)
    expect(serialized, entry.name).toContain('"captureSeries"')
    const replay = withCallLog<TermProbeSource>(null, {
      mode: "replay",
      log: readCallLog(JSON.parse(serialized)),
    })
    const replayedResult = await sgrBlinkProbe.term!(replay.context)
    replay.finish()

    expect(liveResult.observation?.outcome, entry.name).toBe(entry.expectedOutcome)
    expect(replayedResult.pass, entry.name).toBe(liveResult.pass)
    expect(replayedResult.observation?.outcome, entry.name).toBe(liveResult.observation?.outcome)
    expect(JSON.parse(replayedResult.response!), entry.name).toEqual(JSON.parse(liveResult.response!))

    const liveFrames = liveResult.observation?.frames?.filter((f) => f.role === "target") ?? []
    const replayedFrames = replayedResult.observation?.frames?.filter((f) => f.role === "target") ?? []
    expect(
      replayedFrames.map((f) => [f.captureStartedAt, f.capturedAt]),
      entry.name,
    ).toEqual(liveFrames.map((f) => [f.captureStartedAt, f.capturedAt]))
    const seriesFrames = replayedFrames.slice(0, 16)
    expect(seriesFrames, entry.name).toHaveLength(16)
    expect(
      seriesFrames.map((f) => f.captureStartedAt),
      entry.name,
    ).toEqual(captureStartedAt.map((s) => 10_200 + s))
    expect(
      seriesFrames.map((f) => f.capturedAt),
      entry.name,
    ).toEqual(capturedAt.map((e) => 10_200 + e))
  }
})
