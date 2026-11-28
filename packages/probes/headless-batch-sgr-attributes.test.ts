/**
 * @failure An App SGR row credits a reply or any changed pixels without qualifying its
 * made-up/handled controls, mistakes a collapsed style for support, or attributes an outer
 * terminal's negative to a mux. Existing colour/reset and capture-presence tests do not
 * exercise the approved attribute decision or reply-first capture route.
 * @level l1
 * @consumer SGR attribute callbacks through execution recording and the native SGR finalizer.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { readCallLog } from "viprobe"
import retainedAlacritty from "./fixtures/alacritty-overline-retained.json"
import { replayRow } from "./stored-run-shadow.ts"
import { sgrProbes, finalizeVisualResult } from "../probe-defs/src/sgr.ts"
import { recordExecutedProbe } from "../probe-defs/src/helpers.ts"
import type { CaptureRequest, ObservationFrame, ProbeStatus, TermProbeSource } from "../probe-defs/src/types.ts"

const sample = "AaBb 0123456789 - terminal text"
const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const CELL_WIDTH = 8
const CELL_HEIGHT = 16
const TEXT = 0xd0d0d0
const SURFACE = 0x000000

/**
 * A shape stand-in, not a font: the row's own predicate reads bands, rows, centroids and run
 * lengths, so the fake arm paints the SHAPES those facts describe (a thicker stroke, a line under
 * the glyphs, a wave, a dot row, a swapped pair). It never reads back the style string it was told.
 */
function raster(state: string, cells: NonNullable<CaptureRequest["cells"]>) {
  const width = (cells.right - cells.left + 1) * CELL_WIDTH
  const height = (cells.bottom - cells.top + 1) * CELL_HEIGHT
  const inverse = state === "style:7"
  const background = inverse ? TEXT : SURFACE
  const ink = state === "unknown ink" ? 0xff8800 : inverse ? SURFACE : TEXT
  const rgb = new Uint8Array(width * height * 3)
  for (let index = 0; index < width * height; index++) {
    rgb[index * 3] = (background >> 16) & 0xff
    rgb[index * 3 + 1] = (background >> 8) & 0xff
    rgb[index * 3 + 2] = background & 0xff
  }
  const put = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return
    const offset = (y * width + x) * 3
    rgb[offset] = (ink >> 16) & 0xff
    rgb[offset + 1] = (ink >> 8) & 0xff
    rgb[offset + 2] = ink & 0xff
  }
  const line = (y: number) => {
    for (let x = 0; x < width; x++) put(x, y)
  }
  if (state === "blank" || state === "style:8") return { rgb, width, height, background, ink }
  const bold = state === "style:1"
  for (let cell = 0; cell < cells.right - cells.left + 1; cell++) {
    const origin = cell * CELL_WIDTH
    for (let row = 3; row <= 11; row++) {
      const left = origin + (state === "style:3" ? 2 + Math.round((11 - row) * 0.25) : 2)
      for (let x = left; x < left + (bold ? 5 : 4); x++) put(x, row)
    }
    for (let x = origin + 1; x <= origin + 6; x++) {
      put(x, 5)
      put(x, 6)
    }
  }
  if (state === "style:4" || state === "style:4;3" || state === "style:21") line(14)
  if (state === "style:21") line(12)
  if (state === "style:53") line(1)
  if (state === "style:9") line(7)
  if (state === "style:4:3") {
    for (let x = 0; x < width; x += 8) {
      put(x, 13)
      put(x + 1, 13)
      put(x + 2, 14)
      put(x + 3, 14)
      put(x + 4, 15)
      put(x + 5, 15)
    }
  }
  if (state === "style:4:4") {
    for (let x = 0; x < width; x += 4) put(x, 14)
  }
  if (state === "style:4:5") {
    for (let x = 0; x < width; x += 8) for (let mark = 0; mark < 6; mark++) put(x + mark, 14)
  }
  return { rgb, width, height, background, ink }
}
let captureClock = 1_700_000_000_000
type Fault =
  | "none"
  | "unknown+blind"
  | "blind+ignored"
  | "ignored"
  | "single"
  | "italic-underline"
  | "inverse"
  | "hidden"
  | "unstable"

/** A tiny paint adapter, not a grader: independently supplied style failures change pixels.
 * The real callbacks own writes, geometry, control ordering, witnesses and result recording. */
async function measure(id: string, fault: Fault = "none", reply = true, mux?: "tmux" | "screen") {
  const probe = sgrProbes.find((entry) => entry.id === id)
  if (!probe?.term) throw new Error(`Missing App callback ${id}`)
  const frames: ObservationFrame[] = []
  const writes: string[] = []
  let sgr = "0"
  let painted = "blank"
  let sentinel = " "
  let count = 0
  const faults = fault.split("+")
  const target = {
    "sgr.bold": "1",
    "sgr.inverse": "7",
    "sgr.hidden": "8",
    "sgr.overline": "53",
    "sgr.underline.single": "4",
    "sgr.underline.curly": "4:3",
  }[id]
  if (!target) throw new Error(`Undeclared fixture style ${id}`)
  const paint = (style: string) => {
    if (style === "99") return faults.includes("unknown") ? "unknown ink" : "plain"
    if (style === target) {
      if (faults.includes("ignored")) return "plain"
      if (fault === "single") return "style:4"
      if (fault === "italic-underline") return "style:4;3"
      if (fault === "inverse") return "style:7"
      if (fault === "hidden") return "wrong hidden ink"
    }
    if (faults.includes("blind") && style === (id === "sgr.inverse" ? "4" : "7")) return "plain"
    return style === "0" ? "plain" : style === "8" ? "blank" : `style:${style}`
  }
  const ctx = {
    kind: "live",
    now: () => Date.now(),
    ...(mux === undefined ? {} : { mux }),
    rows: 24,
    cols: 80,
    captureKind: "pixels",
    captureGeometry: { geometry, source: "measured by complete raster calibration" },
    write(value: string) {
      writes.push(value)
      for (const token of value.matchAll(/\x1b\[([0-9:;?]*)([A-Za-z])|([^\x1b]+)/g)) {
        if (token[2] === "m") sgr = token[1] || "0"
        if (token[2] === "J") painted = "blank"
        if (token[3]?.includes(sample)) painted = paint(sgr)
      }
      const witness = /\x1b\[1;1H([^\x1b])/.exec(value)
      if (witness) sentinel = witness[1]!
    },
    async queryWithSentinelOutcome(_sequence: string, pattern: RegExp) {
      const raw = reply ? `\x1bP1$r${sgr}m\x1b\\` : "\x1b[?1;2c"
      return { raw, match: pattern.exec(raw), reason: reply ? "reply" : "sentinel" }
    },
    async capture(request: CaptureRequest) {
      count += 1
      const cells = request.cells
      const digest = hash(cells?.top === 1 ? sentinel : painted + (fault === "unstable" ? count : ""))
      const rasterised = cells === undefined ? undefined : raster(painted, cells)
      const axes =
        rasterised === undefined
          ? undefined
          : (() => {
              let inkCount = 0
              for (let index = 0; index < rasterised.width * rasterised.height; index++) {
                const packed =
                  (rasterised.rgb[index * 3]! << 16) |
                  (rasterised.rgb[index * 3 + 1]! << 8) |
                  rasterised.rgb[index * 3 + 2]!
                if (packed !== rasterised.background) inkCount++
              }
              const channel = (left: number, right: number) =>
                Math.max(
                  Math.abs(((left >> 16) & 0xff) - ((right >> 16) & 0xff)),
                  Math.abs(((left >> 8) & 0xff) - ((right >> 8) & 0xff)),
                  Math.abs((left & 0xff) - (right & 0xff)),
                )
              const hex = (colour: number) => `#${colour.toString(16).padStart(6, "0")}`
              return {
                background: hex(rasterised.background),
                inkColour: hex(inkCount === 0 ? rasterised.background : rasterised.ink),
                inkCount,
                contrast: inkCount === 0 ? 0 : channel(rasterised.ink, rasterised.background),
                rgb: rasterised.rgb,
              }
            })()
      const frame: ObservationFrame = {
        role: request.role,
        label: request.label,
        capturedAt: ++captureClock,
        ref: `sha256:${hash(`${digest}:${count}`)}`,
        kind: "pixels",
        regionDigest: digest,
        pixelsDigest: hash(`${digest}:outside cursor ${count}`),
        ...(cells && {
          regionRectangle: {
            x: (cells.left - 1) * 8,
            y: (cells.top - 1) * 16,
            width: (cells.right - cells.left + 1) * 8,
            height: (cells.bottom - cells.top + 1) * 16,
          },
          ...(axes === undefined ? {} : { rendering: axes }),
        }),
      }
      frames.push(frame)
      return frame
    },
    async queryCursorPosition() {
      return { row: 1, col: 2 }
    },
  } as TermProbeSource
  const callback = await probe.term(ctx)
  const recorded = recordExecutedProbe({
    featureId: id,
    attempt: { scope: "probe", startedAt: "2026-11-07T05:00:00Z" },
    observation: callback.observation && { featureId: id, ...callback.observation },
    coverage: callback.notTested && { featureId: id, rawReplyRef: id, ...callback.notTested },
    assertions: (callback.assertions ?? []).map((entry) => ({ featureId: id, ...entry })),
    tests: callback.tests,
    rawReplyRef: id,
    criterionBranch: callback.criterionBranch,
  })
  return { callback, recorded, frames, writes }
}

// AC: ordered rules; existing presence-only tests cannot distinguish these pixel outcomes.
test.each<readonly [string, Fault, ProbeStatus, string]>([
  ["sgr.bold", "none", "supported", "no line or band added"],
  ["sgr.bold", "unknown+blind", "probe-invalid", "made-up"],
  ["sgr.bold", "blind+ignored", "probe-todo", "handled"],
  // #39295 (c): the DECRQSS report says the style is set while the same-run pixels say it is not.
  // The report and the pixels are both decided and they disagree, so the row grades PROBE CONFLICT.
  ["sgr.overline", "ignored", "probe-conflict", "neither decides this row"],
  ["sgr.underline.curly", "single", "probe-conflict", "neither decides this row"],
  // #38772 (card audit review-7): GNU Screen reads 4:3 as 4;3 and draws a straight underline under italic text.
  ["sgr.underline.curly", "italic-underline", "probe-conflict", "neither decides this row"],
  ["sgr.bold", "inverse", "probe-conflict", "neither decides this row"],
  ["sgr.hidden", "none", "supported", "no ink in the target"],
  ["sgr.hidden", "hidden", "probe-todo", "still carries ink"],
  ["sgr.hidden", "inverse", "probe-conflict", "neither decides this row"],
  ["sgr.inverse", "none", "supported", "ink and background"],
  ["sgr.underline.single", "none", "supported", "one line below the glyphs"],
  ["sgr.bold", "unstable", "probe-todo", "stable"],
])("%s with %s paint records %s", async (id, fault, status, reason) => {
  const { callback, recorded, frames, writes } = await measure(id, fault)
  expect(recorded.status).toBe(status)
  expect([recorded.reason, callback.note, callback.observation?.note].join(" ")).toContain(reason)
  if (status === "supported" || status === "unsupported") {
    expect(finalizeVisualResult(recorded, { kind: "term" }, frames).status).toBe(status)
    expect(writes.some((entry) => entry.includes("\x1b[99m"))).toBe(true)
    expect(frames.some((entry) => entry.role === "target" && entry.regionRectangle?.width === sample.length * 8)).toBe(
      true,
    )
  }
})

// AC: a reply that says set over pixels that drew nothing grades PROBE CONFLICT (#39295 c); with no
// reply to disagree with, the same-run capture still decides the absence Unsupported.
test.each([
  [true, "probe-conflict"],
  [false, "unsupported"],
] as const)("overline absence after a DECRQSS reply=%s records %s", async (reply, status) => {
  const { recorded } = await measure("sgr.overline", "ignored", reply)
  expect(recorded.status).toBe(status)
})

// AC: only mux negatives stay open, naming the real same-run outer terminal (or missing fact).
test("mux attribution preserves positives and non-mux negatives", async () => {
  // No reply: a forwarded DECRQSS would say the style is set and the pixels say it is not, which is
  // a PROBE CONFLICT, not a negative to attribute to the outer terminal (#39295 c).
  const negative = await measure("sgr.overline", "ignored", false)
  const positive = await measure("sgr.bold")
  for (const outerTerminal of ["kitty", null]) {
    const result = finalizeVisualResult(negative.recorded, { kind: "mux", outerTerminal }, negative.frames)
    expect(result.status).toBe("probe-todo")
    expect(result.reason?.toLowerCase()).toContain(outerTerminal ?? "missing outer terminal")
    expect(finalizeVisualResult(positive.recorded, { kind: "mux", outerTerminal }, positive.frames).status).toBe(
      "supported",
    )
  }
  expect(finalizeVisualResult(negative.recorded, { kind: "term" }, negative.frames)).toEqual(negative.recorded)
  expect(finalizeVisualResult(negative.recorded, { kind: "lib" }, [])).toEqual(negative.recorded)
})

// 33118: a callback-level demotion skipped the outer command read, so Screen's dashed and dotted rows
// lost "screen did not forward SGR 4:5" and reopened. The negative must reach the collector's outer read
// on the same-run branch, and still stay open when no outer record exists (@cto 429f006d c).
test("a multiplexer single-underline negative reaches the outer command read and stays open without it", async () => {
  const { callback, recorded, frames } = await measure("sgr.underline.curly", "single", false, "screen")
  expect(callback.criterionBranch).toBe("sgr-attribute-same-run")
  expect(callback.tests?.[0]).toMatchObject({ id: "attribute", status: "unsupported" })
  expect(callback.note).toContain("drawn as single underline")
  const open = finalizeVisualResult(recorded, { kind: "mux", outerTerminal: "kitty" }, frames)
  expect(open.status).toBe("probe-todo")
  expect(open.reason).toContain("cannot separate the multiplexer from its outer terminal")
})

// A late stdout flush from a previous invocation cannot qualify this one's command read.
test("paint witnesses bind fresh captures and replay the same invocation", async () => {
  const beforeFirst = captureClock
  const first = await measure("sgr.bold")
  const second = await measure("sgr.bold")
  const afterSecond = captureClock
  captureClock = beforeFirst
  const replay = await measure("sgr.bold")
  captureClock = afterSecond
  const markers = (writes: string[]) =>
    writes.flatMap((value) => {
      const match = /^\x1b\[1;1H([0-9])-([a-f0-9]{24})$/.exec(value)
      return match ? [{ phase: match[1], nonce: match[2] }] : []
    })
  const before = markers(first.writes)
  const after = markers(second.writes)
  expect(before.length).toBeGreaterThanOrEqual(8)
  expect(before.slice(0, 8).map((entry) => entry.phase)).toEqual(["0", "0", "1", "1", "2", "2", "3", "3"])
  expect(new Set(before.map((entry) => entry.nonce)).size).toBe(1)
  expect(new Set(after.map((entry) => entry.nonce)).size).toBe(1)
  expect(before[0]?.nonce).not.toBe(after[0]?.nonce)
  expect(markers(replay.writes)).toEqual(before)
})

// AC: a real native negative keeps its same-run controls. #30932 S2 (@cto 30932-s2-plan-ruling-1430): this log
// was recorded before the source clock, and its paint-witness polls read the clock, so the replay now refuses it
// by name rather than handing it this machine's time. Replaying a real native negative to Unsupported stays open
// until a separately authorized capture records the clock; the retained frames below still decide nothing new.
test("Alacritty overline keeps its real same-run native controls, and its pre-clock log replays as a named incomplete", async () => {
  expect(retainedAlacritty).toMatchObject({
    runId: "77346bfd698185a03cb03cc42d5e29e1",
    suiteId: "ed79b2449dac",
    sourceRevision: "a2e601619ebccb367ea5aa5772e5a2aff936b201",
    identity: "unverified",
    source: { kind: "live" },
    subject: { kind: "term", id: "alacritty", version: "0.17.0", os: "linux" },
    featureId: "sgr.overline",
  })
  const frames: ObservationFrame[] = []
  readCallLog(JSON.parse(retainedAlacritty.callLog), {
    onOperation(operation) {
      if (operation.path === "context.capture" && "value" in operation.outcome) {
        frames.push(operation.outcome.value as ObservationFrame)
      }
    },
  })
  const validated = {
    source: { kind: "live" },
    rawReplies: { [`${retainedAlacritty.featureId}.callLog`]: retainedAlacritty.callLog },
  } as unknown as Parameters<typeof replayRow>[0]
  await expect(replayRow(validated, retainedAlacritty.featureId)).rejects.toThrow(
    "Incomplete: call log predates the recorded source clock (sgr.overline)",
  )
  const sample = (name: string) => {
    const frame = frames.find(({ label }) => label === `sgr.overline: ${name}`)
    if (!frame?.regionDigest) throw new Error(`Missing retained ${name} sample`)
    expect(frame.kind).toBe("pixels")
    expect(frame.regionRectangle).toEqual({ x: 20, y: 36, width: 310, height: 18 })
    return frame.regionDigest
  }
  expect(sample("target")).toBe(sample("plain"))
  expect(sample("made-up")).toBe(sample("plain"))
  expect(sample("handled")).not.toBe(sample("plain"))
  expect(sample("inverse")).not.toBe(sample("plain"))
})
