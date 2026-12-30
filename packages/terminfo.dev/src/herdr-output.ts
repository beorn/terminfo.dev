import { randomUUID } from "node:crypto"
import type { AppSemanticReading } from "@terminfo/probe-defs"
import { shellMarkReading } from "./shell-mark-reading.ts"

type Size = { rows: number; cols: number }
const osc = (body: string) => "\x1b]" + body + "\x07"
const open = (reason: string, detail?: object): AppSemanticReading => ({ status: "unavailable", reason, detail })

/** Herdr's visible pane is the display. Observe the text before, during and after a real resize. */
export async function readHerdrOutput(input: {
  version: string
  featureId: string
  runId: string
  write: (text: string) => void
  visible: () => Promise<string>
  size: () => Promise<Size | undefined>
  resize: (width: number, height: number) => Promise<{ width: number; height: number }>
}): Promise<AppSemanticReading> {
  const { featureId, runId, write, visible, size, resize } = input
  const initial = await size()
  if (!initial || initial.rows < 14 || initial.cols < 48) return open("No room for an output comparison")
  const target = featureId === "extensions.osc133-c" ? "133;C" : "633;C"
  const anchor = "history-" + randomUUID().slice(0, 8)
  const prompt = "133;A;redraw=1"
  const finish = osc("133;C") + "\r\n"
  const steps: object[] = []
  const poll = async <T>(read: () => Promise<T | undefined>) => {
    const deadline = Date.now() + 2000
    do {
      const found = await read()
      if (found !== undefined) return found
      await Bun.sleep(25)
    } while (Date.now() < deadline)
    return undefined
  }
  const lines = async () => (await visible()).split("\n").map((line) => line.trimEnd())
  const history = async () => (await lines()).find((line) => line === anchor)
  write(finish + anchor + "\r\n")
  const before = await poll(history)
  if (!before) return open("The visible pane did not show the earlier line")
  const sample = async (index: number): Promise<AppSemanticReading> => {
    const prefix = index ? "long-prompt$ " : "$ "
    const expected = prefix + "output"
    const step = async (role: string, mark: string) => {
      const token = "out-" + steps.length + "-" + anchor.slice(-8)
      const row = prefix + token
      write(finish + osc(prompt) + prefix + osc("133;B") + (mark ? osc(mark) : "") + token)
      if (!(await poll(async () => ((await lines()).includes(row) ? true : undefined)))) return null
      // Keep even the wider sample well inside the narrowed grid.
      const original = await resize(600, 400)
      let result: string | null = null
      try {
        const narrow = await poll(async () => {
          const s = await size()
          return s && s.cols < initial.cols && s.cols > row.length && s.rows >= 12 ? s : undefined
        })
        if (narrow) {
          const first = await lines()
          const screen = await lines()
          if (first.join("\n") !== screen.join("\n")) return null
          if (screen.includes(anchor)) {
            if (screen.includes(row)) result = expected
            else if (!screen.some((line) => line.includes(token))) result = "cleared"
          }
          steps.push({ role, mark, row, narrow, result, retained: screen.includes(row) })
        }
      } finally {
        await resize(original.width, original.height)
        const restored = await poll(async () => {
          const s = await size()
          return s?.cols === initial.cols && s.rows === initial.rows ? s : undefined
        })
        if (!restored) throw new Error("Herdr did not restore the initial pane size")
      }
      const wide = await lines()
      if (
        !wide.includes(anchor) ||
        (result === expected ? !wide.includes(row) : wide.some((line) => line.includes(token)))
      )
        return null
      return result
    }
    const omitted = await step("omitted", "")
    if (omitted !== "cleared") return open("Herdr did not clear the unmarked input on resize", { steps })
    const unknown = await step("made-up", "7999;C")
    if (unknown !== omitted) return open("The made-up output mark affected the resize", { steps })
    const handled = await step("control", "133;C")
    if (handled !== expected) return open("OSC 133 C did not preserve output on resize", { steps })
    const after = await step("target", target)
    // Herdr 0.9.5 dispatches 133 but not 633 in vendor/libghostty-vt/src/terminal/osc.zig.
    // Only the independent 133 control can qualify a cleared 633 target, twice.
    if (after !== expected && !(input.version === "0.9.5" && target === "633;C" && after === "cleared"))
      return open("The target did not preserve the output after OSC 133 A with redraw=1", { steps })
    return {
      status: "measured",
      reader: "state",
      runId,
      detail: { prompt, initial, steps: steps.slice(-4) },
      unknown: { before: omitted, after: unknown },
      handled: { before: omitted, after: handled, expected },
      target: { before: omitted, after, expected },
    }
  }
  try {
    const a = await sample(0)
    if (a.status !== "measured") return a
    const b = await sample(1)
    return shellMarkReading({
      featureId,
      effect: "phase",
      control: "mark",
      settings: "default",
      history: { before, after: (await history()) ?? "" },
      samples: [a, b],
    })
  } finally {
    // Return the private terminal to its normal non-redrawing output state.
    write(finish + osc("133;A;redraw=0") + finish)
  }
}
