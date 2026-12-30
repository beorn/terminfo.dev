/**
 * @failure WezTerm ignores the placement for Unicode placeholders without an error, so the row stayed open although the
 * same image was drawn the ordinary way (#34529); or a window without the focus reads as a No.
 * @level l1
 * @consumer extensions.kitty-graphics.unicode-placeholders in apps, with owned pictures
 */
import { afterEach, expect, test, vi } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import { KITTY_REGION } from "./kitty-capture.ts"
import type { CaptureRequest, TermProbeSource } from "./types.ts"

afterEach(() => {
  vi.useRealTimers()
})

/** `virtual`: what the app does with a placement for placeholders. `ordinary`: whether it draws an image at all. */
async function measure(options: {
  virtual: "ignores" | "says OK" | "refuses" | "draws"
  ordinary?: boolean
  keys?: boolean
  mux?: boolean
}) {
  vi.useFakeTimers()
  const { virtual, ordinary = true, keys = true, mux = false } = options
  let block = "blank"
  let image = false
  let shots = 0
  const reply = (sent: string, pattern: RegExp) => {
    const number = /I=(\d+)/.exec(sent)?.[1]
    const id = number ? "7,I=" + number : /i=(\d+)/.exec(sent)?.[1]
    const isVirtual = sent.includes("U=1")
    const message = isVirtual ? (virtual === "refuses" ? "EINVAL:no placeholders" : "OK") : "OK"
    const silent = isVirtual && virtual === "ignores"
    const raw = (silent ? "" : `\x1b_Gi=${id};${message}\x1b\\`) + "\x1b[?62c"
    return { match: pattern.exec(raw), raw, rawBase64: btoa(raw), reason: silent ? "sentinel" : "reply" }
  }
  const draw = (text: string) => {
    if (text.includes("\x1b[2J")) block = "blank"
    if (text.includes("a=d")) image = false
    if (text.includes("\x1b[48;2;")) block = "image"
    if (text.includes("\u{10eeee}")) block = "placeholders"
    if (text.includes("U=1") && virtual === "draws") image = true
    if (text.includes("a=p") && ordinary) block = "image"
  }
  const source = {
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    randomUUID: () => "00000a00-0000-4000-8000-000000000000",
    insideMultiplexer: mux,
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 } },
    write: draw,
    queryWithSentinelOutcome: async (sent: string, pattern: RegExp) => {
      draw(sent)
      return reply(sent, pattern)
    },
    input: { injectKey: async () => {} },
    readInput: async (pattern: RegExp, _timeoutMs: number, inject: () => Promise<void>) => {
      await inject()
      return keys ? pattern.exec("a") : null
    },
    capture: async ({ role, label, cells }: CaptureRequest) => ({
      kind: "pixels",
      role,
      label,
      ref: "shot-" + ++shots,
      capturedAt: Date.now(),
      pixelsDigest: "window",
      regionDigest: cells!.left !== KITTY_REGION.left ? "guard" : image && block === "placeholders" ? "image" : block,
      regionRectangle: { x: (cells!.left - 1) * 10, y: (cells!.top - 1) * 20, width: 20, height: 40 },
    }),
  }
  const probe = extensionsProbes.find(({ id }) => id === "extensions.kitty-graphics.unicode-placeholders")!
  const [result] = await Promise.all([probe.term!(source as unknown as TermProbeSource), vi.runAllTimersAsync()])
  return result
}

test.each(["ignores", "says OK"] as const)(
  "an app that %s and draws nothing is a No from the pictures",
  async (virtual) => {
    const { observation, assertions } = await measure({ virtual })
    expect(observation?.outcome, observation?.note).toBe("unsupported")
    expect(observation?.assertionType).toBe("screenshot")
    expect(observation?.note).toContain("drawn when placed the ordinary way, but nothing appeared at the placeholders")
    expect(assertions?.[0]?.kind).toBe("negative")
  },
)

test("an app that draws at the placeholders is Supported, and a refusal still decides by the reply", async () => {
  expect((await measure({ virtual: "draws" })).observation?.outcome).toBe("supported")
  const refused = await measure({ virtual: "refuses", keys: false })
  expect(refused.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
})

test.each([
  ["the ordinary image is not drawn either", { ordinary: false }],
  ["no key arrives", { keys: false }],
  ["a multiplexer is in between", { mux: true }],
])("silence stays open when %s", async (_, options) => {
  const result = await measure({ virtual: "ignores", ...options })
  expect(result.observation?.outcome, result.observation?.note).toBe("inconclusive")
})
