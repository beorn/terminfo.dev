/**
 * @failure A static settle hides a transient, or a late paint control allows a false negative.
 * @level l1
 * @consumer Direct Linux blink and OSC 555 measurements.
 */
import { afterEach, expect, test, vi } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import { sgrProbes } from "./sgr.ts"
import type { CaptureRequest, TermProbeSource } from "./types.ts"

afterEach(() => {
  vi.useRealTimers()
})

async function run(
  id: "sgr.blink" | "extensions.osc555-flash",
  options: {
    paint?: number
    first?: number
    route?: "mux" | "static"
    change?: "returns" | "sticks" | "no paint"
  } = {},
) {
  vi.useFakeTimers()
  const requests: CaptureRequest[] = []
  const probe = [...sgrProbes, ...extensionsProbes].find((p) => p.id === id)
  const source = {
    rows: 24,
    cols: 80,
    write: vi.fn(),
    now: () => Date.now(),
    captureDuringSettle: options.route === "static" ? undefined : true,
    insideMultiplexer: options.route === "mux",
    queryWithSentinelOutcome: async () => ({ reason: "timeout" }),
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 } },
    capture: async (request: CaptureRequest) => {
      requests.push(request)
      const { role, label } = request
      const paint = label.endsWith("plain paint sensitivity")
      const first = label.endsWith("effect sample +0ms")
      const effect = role === "target" && (options.change === "sticks" || (first && options.change === "returns"))
      const delay = paint ? options.paint : first ? options.first : undefined
      return {
        role,
        label,
        ref: "shot-" + requests.length,
        capturedAt: Date.now() + (delay ?? 0),
        pixelsDigest: effect || (paint && options.change !== "no paint") ? "changed" : "plain",
        ...(request.windowComparison?.against && {
          windowComparison: {
            against: request.windowComparison.against,
            totalPixels: 100,
            changedPixels: effect ? 85 : 0,
          },
        }),
      }
    },
  }
  if (!probe?.term) throw new Error("Missing " + id)
  const [result] = await Promise.all([probe.term(source as unknown as TermProbeSource), vi.runAllTimersAsync()])
  return { requests, outcome: result.observation?.outcome, status: result.tests?.[0]?.status }
}

test("only the 16 timed blink pairs omit static settling, and only on a direct capable route", async () => {
  const { requests } = await run("sgr.blink")
  expect(requests[0]?.settleMs).toBeUndefined()
  expect(requests.filter((r) => r.settleMs === 0 && r.role === "target" && r.controlCells)).toHaveLength(16)
  for (const route of ["static", "mux"] as const) {
    expect((await run("sgr.blink", { route })).requests.every((r) => r.settleMs === undefined)).toBe(true)
  }
})

/** A window whose rows show the last text written there. `clears: false` keeps the third line once it was drawn. */
async function stillBlink({ clears = true, keys = true } = {}) {
  vi.useFakeTimers()
  let rows: Record<string, string> = {}
  let pressed = 0
  const focus = { ownedWindowId: "1", helperWindowId: "2", focusedWindowIds: ["1", "2", "1"] }
  const box = (row: number) => ({ x: 20, y: row * 20, width: 310, height: 20 })
  const source = {
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    captureDuringSettle: true,
    write: (text: string) => {
      if (text.includes("\x1b[2J")) rows = {}
      for (const [, row, drawn] of text.matchAll(/\x1b\[(\d+);3H(?:\x1b\[5m)?([^\x1b]+)/g))
        if (clears || drawn!.trim()) rows[row!] = drawn!.trim()
    },
    queryWithSentinelOutcome: async () => ({
      match: ["\x1bP1$r0;5m\x1b\\", "0;5"],
      reason: "reply",
      raw: "",
      rawBase64: "",
    }),
    input: {
      injectKey: async () => void (pressed += 1),
      injectClick: async () => {},
      focusRoundTrip: async () => focus,
    },
    // The first key belongs to the blink measurement, the second one proves the focus after the pictures.
    readInput: async (pattern: RegExp, _timeoutMs: number, inject: () => Promise<void>) => {
      await inject()
      return keys || pressed === 1 ? pattern.exec("a") : null
    },
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 } },
    capture: async ({ role, label, cells, controlCells }: CaptureRequest) => ({
      kind: "pixels",
      role,
      label,
      ref: "shot-" + label,
      capturedAt: Date.now(),
      pixelsDigest: "window",
      regionDigest: rows[cells!.top] || "blank",
      regionRectangle: box(cells!.top),
      ...(controlCells && {
        controlRegionDigest: rows[controlCells.top] || "blank",
        controlRegionRectangle: box(controlCells.top),
      }),
    }),
  }
  const probe = sgrProbes.find(({ id }) => id === "sgr.blink")!
  const [result] = await Promise.all([probe.term!(source as unknown as TermProbeSource), vi.runAllTimersAsync()])
  return result
}

// @failure Ghostty 1.4.0 answers that it knows SGR 5 and keeps the text still; the row stayed in conflict (#34529).
test("text that never blinks is a No although the app claims SGR 5, if our own text came and went and a key arrived", async () => {
  const still = await stillBlink()
  expect(still.observation?.outcome, still.observation?.note).toBe("unsupported")
  expect(still.observation?.note).toContain("the status answer names this command")
  for (const options of [{ clears: false }, { keys: false }]) {
    const open = await stillBlink(options)
    expect(open.tests?.[0]?.status, open.observation?.note).toBe("probe-conflict")
  }
})

test("matching 50 ms control and first sample allow a flat reading, 51 ms for either stays open", async () => {
  const id = "extensions.osc555-flash"
  const { requests, outcome } = await run(id, { paint: 50, first: 50 })
  expect(outcome).toBe("unsupported")
  expect(requests.filter((r) => r.settleMs === 0).map((r) => r.label)).toEqual([
    id + ": plain paint sensitivity",
    id + ": effect sample +0ms",
  ])
  for (const options of [{ paint: 51 }, { first: 51 }, { paint: -1 }, { change: "no paint" as const }]) {
    expect((await run(id, options)).status).toBe("probe-todo")
  }
})

test("a majority flash must return, and mux and fixed-delay routes retain their own waits", async () => {
  const id = "extensions.osc555-flash"
  expect((await run(id, { change: "returns", first: 51 })).outcome).toBe("supported")
  expect((await run(id, { change: "sticks" })).status).toBe("probe-todo")
  for (const route of ["static", "mux"] as const) {
    expect((await run(id, { route })).requests.every((r) => r.settleMs === undefined)).toBe(true)
  }
})
