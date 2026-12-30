/**
 * @failure Mode 1003 read as a No on Linux although only a click had been seen: a pointer that never moved looks the
 * same as an app without the mode (#34529, B4).
 * @level l1
 * @consumer modes.mouse-all in apps, with real pointer movement
 */
import { expect, test } from "vitest"
import { allMotion1003 } from "./input.ts"
import type { TermProbeSource } from "./types.ts"

/** A terminal with SGR mouse reports. `moves`: the pointer reaches it at all. `drag`: this system can hold a button. */
async function measure(options: { knows1003: boolean; moves?: boolean; drag?: "works" | "fails" | "absent" }) {
  const { knows1003, moves = true, drag = "works" } = options
  const on = new Set<string>()
  let sent = ""
  const report = (code: number, x: number, end = "M") => (sent += `\x1b[<${code};${x};12${end}`)
  const click = () => ["1000", "1002", "1003"].some((mode) => on.has(mode))
  const source = {
    rows: 24,
    cols: 80,
    captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: 800, textHeight: 480 } },
    write: (text: string) => {
      for (const [, modes, set] of text.matchAll(/\x1b\[\?([\d;]+)([hl])/g))
        for (const mode of modes!.split(";")) set === "h" ? on.add(mode) : on.delete(mode)
    },
    readInput: async (pattern: RegExp, _timeoutMs: number, inject: () => Promise<void>) => {
      sent = ""
      await inject()
      return pattern.exec(sent)
    },
    input: {
      injectKey: async (key: string) => void (sent += key),
      injectClick: async () => void (click() && (report(0, 40), report(0, 40, "m"))),
      injectMove: async (x: number) => void (moves && knows1003 && on.has("1003") && report(35, x / 10)),
      ...(drag !== "absent" && {
        injectDrag: async () => {
          if (drag === "fails") throw new Error("the drag was refused")
          if (!click()) return
          report(0, 40)
          if (moves && on.has("1002")) report(32, 44)
          report(0, 44, "m")
        },
      }),
    },
  }
  const result = await allMotion1003(source as unknown as TermProbeSource)
  expect([...on], "every mouse mode is off again").toEqual([])
  return result
}

test("mode 1003 is a No only after a movement was seen with a button held", async () => {
  expect((await measure({ knows1003: true, drag: "absent" })).observation?.outcome).toBe("supported")
  expect((await measure({ knows1003: false })).observation?.outcome).toBe("unsupported")
})

test.each([
  ["the pointer never moved", { knows1003: false, moves: false }],
  ["the drag was refused", { knows1003: false, drag: "fails" }],
  ["this system has no drag", { knows1003: false, drag: "absent" }],
] as const)("a silent mode 1003 stays open when %s", async (_, options) => {
  const result = await measure(options)
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.response).toContain('"drag"')
})
