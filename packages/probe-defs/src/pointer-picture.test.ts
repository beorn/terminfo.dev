/**
 * @failure extensions.osc22-pointer says No because the pictures were taken before a slow terminal had read the command.
 * @level l1
 * @consumer extensions.osc22-pointer
 * @testonly none
 */
import { expect, test } from "vitest"
import { extensionsProbes } from "./extensions.ts"
import type { TermProbeSource } from "./types.ts"

const probe = extensionsProbes.find(({ id }) => id === "extensions.osc22-pointer")!

test.each([
  ["changes", "supported"],
  ["ignores it", "unsupported"],
  ["hasn't read it yet", "open"],
])("a terminal that %s", async (kind, expected) => {
  let shape = "xterm"
  let inside = false
  let taken = 0
  const result = await probe.term!({
    captureKind: "window",
    captureGeometry: { geometry: { textWidth: 800, textHeight: 480 } },
    input: {
      injectKey: async () => {},
      injectClick: async () => {},
      injectMove: async (x: number) => {
        inside = x < 800
      },
    },
    capture: async ({ role, label }: { role: string; label: string }) => {
      const digest = `sha256:${(inside ? shape : "away").padEnd(64, "0")}`
      return { role, label, ref: `frame-${++taken}`, capturedAt: taken, pixelsDigest: digest }
    },
    queryMode: async () => "reset",
    queryCursorPosition: async () => (kind === "hasn't read it yet" ? null : { row: 1, col: 1 }),
    write: (bytes: string) => {
      const named = /^\x1b\]22;(xterm|crosshair)\x07$/u.exec(bytes)?.[1]
      if (named && kind === "changes") shape = named
    },
  } as unknown as TermProbeSource)
  expect(result.observation?.outcome ?? "open").toBe(expected)
  if (expected === "open") expect(result.tests?.[0]?.reason).toContain("may be unread")
})
