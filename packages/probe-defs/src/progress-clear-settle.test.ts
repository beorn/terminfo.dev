/**
 * @failure #44175 11: VS Code's window needed longer to clear than one capture allowed (run b77f37d5 restored
 * 6bb918d3 where the start picture was e0f2301e), so the row gave no result although the progress had been seen.
 * @level l1
 * @consumer Owned app OSC 9;4 progress callback -> whole-window capture -> a clear read until the start picture
 *
 * @failure #34529: Kitty 0.51.1 drew its bar later than the one picture taken 0.2 s after the command, and the row said
 * the window showed no progress, though six other runs had seen it.
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc9-progress")!

/**
 * A window whose picture follows the writes: the paint and its restore, the effect, which `drawSettle` captures do
 * not show yet, and a clear that takes `clearSettle` captures to come back. `progressChanges: false` is a program that
 * draws no progress at all. `labels` receives the name of every picture.
 */
function window(
  options: {
    clearSettle?: number
    drawSettle?: number
    progressChanges?: boolean
    /** Transient first-window chrome (e.g. VS Code sash grip) present until cleared once, or repeating on retry. */
    transientChromeClears?: number
    /** When true, OSC 9;4;0 leaves the progress bar drawn (broken clear). */
    clearBroken?: boolean
    labels?: string[]
  } = {},
) {
  const progressChanges = options.progressChanges ?? true
  let chromePhase = options.transientChromeClears ?? 0
  const baseDigest = () => (chromePhase > 0 ? `chrome-${chromePhase}` : "start")
  let digest = baseDigest()
  let coming: string[] = []
  let count = 0
  const write = (text: string) => {
    if (text.includes("terminfo-progress-control-37")) return
    const progress = /\x1b\]9;4;1;(\d+)\x07/.exec(text)
    if (progress) {
      const late = Array.from({ length: options.drawSettle ?? 0 }, () => baseDigest())
      if (progressChanges) coming = [...late, `${baseDigest()}:progress-${progress[1]}`]
      return
    }
    if (text.includes("\x1b]9;4;0")) {
      coming = []
      if (digest.includes(":progress-")) {
        if (options.clearBroken) return
        if (chromePhase > 0) chromePhase -= 1
        const settle = options.clearSettle ?? 0
        if (settle === 0) digest = baseDigest()
        else coming = [...Array.from({ length: settle }, (_, index) => `fade-${settle - index}`), baseDigest()]
      }
      return
    }
    if (text.includes("\x1b]99999")) return
    if (text.includes("\x1b[2;2HX")) return (digest = `${baseDigest()}:paint`)
    if (text.includes("\x1b[2;2H ")) return (digest = baseDigest())
  }
  const capture = async ({ role, label }: { role: "control" | "target"; label: string }) => {
    if (coming.length > 0) digest = coming.shift()!
    options.labels?.push(label)
    count += 1
    return {
      kind: "pixels" as const,
      role,
      label,
      ref: `frame:${digest}:${count}`,
      capturedAt: Date.now(),
      pixelsDigest: digest,
      regionDigest: digest,
    }
  }
  return {
    capture,
    captureKind: "pixels" as const,
    rows: 24,
    cols: 80,
    write,
    feed: () => {},
    now: () => Date.now(),
  } as unknown as TermProbeSource
}

test("reads a clear that needs three pictures and goes on to Supported", async () => {
  const result = await probe.term!(window({ clearSettle: 2 }))
  expect(result.observation?.outcome).toBe("supported")
}, 30_000)

test("gives no result when the window does not come back to the start picture within five pictures", async () => {
  const result = await probe.term!(window({ clearSettle: 9 }))
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("did not restore its baseline")
}, 30_000)

test("finds progress that the first two pictures after each command do not show yet", async () => {
  const result = await probe.term!(window({ drawSettle: 2 }))
  expect(result.observation?.outcome).toBe("supported")
}, 30_000)

test("retries once from a settled post-clear frame when transient first-window chrome fades, keeping try 1 in the record", async () => {
  const labels: string[] = []
  const result = await probe.term!(window({ transientChromeClears: 1, labels }))
  expect(result.observation?.outcome).toBe("supported")
  const response = JSON.parse(result.response ?? "{}")
  expect(response.retryFromSettled).toEqual({ firstBaseline: "chrome-1", settledBaseline: "start" })
  // First-try frames are retained alongside retry frames.
  expect(result.observation?.frames?.some((f) => f.label.includes("effect sample +0ms"))).toBe(true)
  expect(result.observation?.frames?.some((f) => f.label.includes("retry effect sample +0ms"))).toBe(true)
  expect(labels.some((l) => l.includes("retry plain paint sensitivity"))).toBe(true)
}, 30_000)

test("stays open when the second try also fails to restore its baseline (no third try)", async () => {
  const labels: string[] = []
  const result = await probe.term!(window({ transientChromeClears: 2, labels }))
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("did not restore its baseline")
  expect(labels.filter((l) => l.includes("retry effect sample +0ms"))).toHaveLength(1)
}, 30_000)

test("does not retry when clear is broken and leaves the progress image on screen", async () => {
  const labels: string[] = []
  const result = await probe.term!(window({ clearBroken: true, labels }))
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("did not restore its baseline")
  expect(labels.some((l) => l.includes("retry"))).toBe(false)
}, 30_000)

test.each([
  ["shows no progress at all", { progressChanges: false }],
  ["draws it after the fifth picture", { drawSettle: 5 }],
])(
  "looks five times and gives no result in a program that %s",
  async (_, options) => {
    const labels: string[] = []
    const result = await probe.term!(window({ ...options, labels }))
    expect(result.observation).toBeUndefined()
    expect(result.notTested?.noObservable).toContain("no OSC 9;4 progress")
    expect(labels.filter((label) => label.includes("effect sample"))).toHaveLength(5)
  },
  30_000,
)
