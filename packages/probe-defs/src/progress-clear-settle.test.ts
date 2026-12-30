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
  options: { clearSettle?: number; drawSettle?: number; progressChanges?: boolean; labels?: string[] } = {},
) {
  const progressChanges = options.progressChanges ?? true
  let digest = "start"
  let coming: string[] = []
  let count = 0
  const write = (text: string) => {
    if (text.includes("terminfo-progress-control-37")) return
    const progress = /\x1b\]9;4;1;(\d+)\x07/.exec(text)
    if (progress) {
      const late = Array.from({ length: options.drawSettle ?? 0 }, () => "start")
      if (progressChanges) coming = [...late, `progress-${progress[1]}`]
      return
    }
    if (text.includes("\x1b]9;4;0")) {
      coming = []
      if (digest.startsWith("progress-")) {
        const settle = options.clearSettle ?? 0
        if (settle === 0) digest = "start"
        else coming = [...Array.from({ length: settle }, (_, index) => `fade-${settle - index}`), "start"]
      }
      return
    }
    if (text.includes("\x1b]99999")) return
    if (text.includes("\x1b[2;2HX")) return (digest = "paint")
    if (text.includes("\x1b[2;2H ")) return (digest = "start")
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
