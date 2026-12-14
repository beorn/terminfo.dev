/**
 * @failure A library silence probe reads cleared text out of scrollback history, so our own control
 *   text is graded as if the target had printed and a working library is published Unsupported
 *   (FIXLIST B4, Alacritty 0.26.0 OSC 88 and OSC 7577).
 * @level l1
 * @consumer extensions.osc88-silent/osc7577-silent library arm (`librarySilence`), fed a reader whose
 *   getText() returns history plus the visible screen.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource } from "./types.ts"

test("B4: a library silence probe reads the visible screen, not scrollback history", async () => {
  const read = ALL_PROBES.find((entry) => entry.id === "extensions.osc88-silent")?.lib
  if (!read) throw new Error("extensions.osc88-silent has no library arm")
  const history: string[] = []
  let visible: string[] = []
  const ctx = {
    backendName: "alacritty",
    feed(text: string) {
      // The Alacritty reader's model: a clear pushes what was visible into history, and getText()
      // returns history plus the visible screen.
      const clear = "\x1b[2J\x1b[H"
      if (text.startsWith(clear)) {
        history.push(...visible)
        visible = []
        text = text.slice(clear.length)
      }
      visible.push(text.includes("X") ? "X" : text)
    },
    feedCapture() {
      return ""
    },
    getText() {
      return [...history, ...visible].join("\n")
    },
    getScrollback() {
      return { viewportOffset: 0, totalLines: history.length + visible.length, screenLines: 1 }
    },
    getCursor() {
      const width = (visible.at(-1) ?? "").length
      return { x: width, y: 0, visible: true, style: "block" }
    },
    getMode() {
      return { state: "unknown" }
    },
  } as unknown as LibProbeSource
  const result = read(ctx)
  expect(result.observation).toMatchObject({ outcome: "supported" })
  const observed = JSON.parse(result.response ?? "{}") as { control: string; readings: { shown: string }[] }
  expect(observed.control).toBe('text "AB", cursor row 0 col 2')
  for (const shown of observed.readings) expect(shown.shown).toBe('text "X", cursor row 0 col 1')
})
