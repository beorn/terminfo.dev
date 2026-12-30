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
