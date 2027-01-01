import { randomUUID } from "node:crypto"
import type { AppSemanticReading } from "@terminfo/probe-defs"
import { shellMarkReading, shellMarkSet } from "./shell-mark-reading.ts"

type Size = { rows: number; cols: number }
const osc = (body: string) => "\x1b]" + body + "\x07"
const open = (reason: string, detail?: object): AppSemanticReading => ({ status: "unavailable", reason, detail })

/**
 * What Herdr 0.9.5 does with a mark shows at a resize: while the cursor is in a prompt or its input, Herdr clears from
 * the row where that prompt starts, so the shell can draw it again (vendor/libghostty-vt Screen.zig,
 * clearPromptForRedraw). Text after C or D is output and stays. A and P set the row it clears from; Herdr works with
 * whole rows there, so the column isn't tested. After A alone B changes nothing, but after A and C it makes the text
 * input again, which is cleared. Each control is another mark that Herdr handles, with the same effect.
 */
const HERDR_MARKS: Readonly<Record<string, { mark: string; control: string; effect: "phase" | "position" }>> = {
  "extensions.osc133-a": { mark: "133;A", control: "133;P", effect: "position" },
  "extensions.osc133-p": { mark: "133;P", control: "133;A", effect: "position" },
  "extensions.osc633-a": { mark: "633;A", control: "133;A", effect: "position" },
  "extensions.osc133-b": { mark: "133;B", control: "133;P", effect: "phase" },
  "extensions.osc633-b": { mark: "633;B", control: "133;B", effect: "phase" },
  "extensions.osc133-c": { mark: "133;C", control: "133;C", effect: "phase" },
  "extensions.osc633-c": { mark: "633;C", control: "133;C", effect: "phase" },
  "extensions.osc133-d": { mark: "133;D", control: "133;C", effect: "phase" },
  "extensions.osc633-d": { mark: "633;D", control: "133;D", effect: "phase" },
}

/** The sets Herdr can decide from those marks. OSC 633 has no E here: a No needs only parts that were measured. */
const HERDR_SETS: Readonly<
  Record<string, { code: string; marks: readonly string[]; want: "each works" | "none works" }>
> = {
  "extensions.semantic-prompts": { code: "133", marks: ["A", "B", "C", "D"], want: "each works" },
  "extensions.osc-633-vscode": { code: "633", marks: ["A", "C", "D"], want: "none works" },
}
export const herdrReadsMark = (featureId: string) => featureId in HERDR_MARKS || featureId in HERDR_SETS

type HerdrPane = {
  version: string
  featureId: string
  runId: string
  write: (text: string) => void
  visible: () => Promise<string>
  size: () => Promise<Size | undefined>
  resize: (width: number, height: number) => Promise<{ width: number; height: number }>
}

/** One mark's own row, or a set of them read in this one run. */
export async function readHerdrOutput(input: HerdrPane): Promise<AppSemanticReading> {
  const set = HERDR_SETS[input.featureId]
  if (!set) return readHerdrMark(input)
  return shellMarkSet(input.runId, set.marks, set.want, (mark) =>
    readHerdrMark({ ...input, featureId: `extensions.osc${set.code}-${mark.toLowerCase()}` }),
  )
}

/** Herdr's visible pane is the display. Observe the text before, during and after a real resize. */
async function readHerdrMark(input: HerdrPane): Promise<AppSemanticReading> {
  const { featureId, runId, write, visible, size, resize } = input
  const initial = await size()
  if (!initial || initial.rows < 14 || initial.cols < 48) return open("No room for an output comparison")
  const row = HERDR_MARKS[featureId]
  if (!row) return open("A resize does not show what this mark does in Herdr")
  const starts = row.effect === "position"
  const startsInput = row.mark.endsWith("B")
  const anchor = "history-" + randomUUID().slice(0, 8)
  const prompt = "133;A;redraw=1"
  const finish = osc("133;C") + "\r\n"
  const steps: { index: number; [field: string]: unknown }[] = []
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
  // A and P are measured as delivered, and P without an A before it. The reset takes away every mark and setting an
  // earlier row left. Their steps write three lines each, so they reuse the rows below the earlier line.
  write(starts ? "\x1bc" + anchor + "\r\n" : finish + anchor + "\r\n")
  const before = await poll(history)
  if (!before) return open("The visible pane did not show the earlier line")
  /** A line is gone only when the word used once in it is gone too, not when just its prompt is. */
  const gone = (screen: string[], text: string) => !screen.some((line) => line.includes(text.split(" ").at(-1)!))
  /** Writes the lines, narrows the window and returns the names of the lines that are still there. */
  const step = async (
    index: number,
    role: string,
    mark: string,
    lead: string,
    shown: { name: string; text: string }[],
    bytes: string,
  ) => {
    write(lead + bytes)
    if (
      !(await poll(async () => {
        const screen = await lines()
        return shown.every(({ text }) => screen.includes(text)) ? true : undefined
      }))
    )
      return null
    // Keep even the wider sample well inside the narrowed grid.
    const original = await resize(600, 400)
    const longest = Math.max(...shown.map(({ text }) => text.length))
    let kept: string[] | null = null
    try {
      const narrow = await poll(async () => {
        const s = await size()
        return s && s.cols < initial.cols && s.cols > longest && s.rows >= 12 ? s : undefined
      })
      if (narrow) {
        const first = await lines()
        const screen = await lines()
        if (first.join("\n") !== screen.join("\n")) return null
        const whole = shown.every(({ text }) => screen.includes(text) || gone(screen, text))
        if (screen.includes(anchor) && whole) {
          kept = shown.filter(({ text }) => screen.includes(text)).map(({ name }) => name)
        }
        steps.push({ index, role, mark, shown: shown.map(({ text }) => text), narrow, kept })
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
    if (!kept || !wide.includes(anchor)) return null
    for (const { name, text } of shown) {
      if (kept.includes(name) ? !wide.includes(text) : !gone(wide, text)) return null
    }
    return kept.join(" and ") || "cleared"
  }
  const expected = (index: number) =>
    starts
      ? index
        ? "above and first"
        : "above"
      : (index ? "long-prompt$ " : "$ ") + (startsInput ? "input" : "output")
  const untouched = (index: number) =>
    starts ? "above and first and second" : startsInput ? (index ? "long-prompt$ " : "$ ") + "kept" : "cleared"
  const read = async (index: number, role: string, mark: string) => {
    const token = steps.length + "-" + anchor.slice(-8)
    if (!starts) {
      const prefix = index ? "long-prompt$ " : "$ "
      const text = prefix + "out-" + token
      const marks = osc(startsInput ? "133;C" : "133;B") + (mark ? osc(mark) : "")
      const name = startsInput ? untouched(index) : expected(index)
      const kept = await step(
        index,
        role,
        mark,
        finish,
        [{ name, text }],
        osc(prompt) + prefix + marks + "out-" + token,
      )
      return startsInput && kept === "cleared" ? expected(index) : kept
    }
    // The mark stands before the first line, or before the second one: everything from there down is the prompt.
    const shown = ["above", "first", "second"].map((name) => ({ name, text: name + "-" + token }))
    const bytes = shown.map(({ text }, line) => (line === index + 1 && mark ? osc(mark) : "") + text).join("\r\n")
    return step(index, role, mark, osc("133;C") + "\x1b[3;1H\x1b[J", shown, bytes)
  }
  const seen: Record<"omitted" | "made-up" | "control" | "target", string>[] = []
  const wrong = async (index: number, role: keyof (typeof seen)[number]): Promise<string | undefined> => {
    const mark = { omitted: "", "made-up": "7999;" + row.mark.slice(-1), control: row.control, target: row.mark }[role]
    const kept = await read(index, role, mark)
    seen[index] = { ...seen[index]!, [role]: kept ?? "" }
    if (role === "omitted" && kept !== untouched(index))
      return "Without the mark the resize did not leave the pane as expected"
    if (role === "made-up" && kept !== untouched(index)) return "The made-up mark affected the resize"
    if (role === "control" && kept !== expected(index))
      return "OSC " + row.control.replace(";", " ") + ", the control, did not work on resize"
    // Herdr 0.9.5 dispatches 133 but not 633 in vendor/libghostty-vt/src/terminal/osc.zig.
    // Only the independent 133 control can qualify a 633 target without an effect, twice.
    const none = input.version === "0.9.5" && row.mark.startsWith("633;") && kept === untouched(index)
    if (role === "target" && kept !== expected(index) && !none)
      return "The target did not have the expected effect on resize"
    return undefined
  }
  // A and P are each other's control, so both positions of the target come before the first control.
  const order = starts
    ? ([
        [0, ["omitted", "made-up", "target"]],
        [1, ["omitted", "made-up", "target"]],
        [0, ["control"]],
        [1, ["control"]],
      ] as const)
    : ([
        [0, ["omitted", "made-up", "control", "target"]],
        [1, ["omitted", "made-up", "control", "target"]],
      ] as const)
  const sample = (index: number): AppSemanticReading => {
    const { omitted: before, "made-up": unknown, control: handled, target: after } = seen[index]!
    return {
      status: "measured",
      reader: "state",
      runId,
      detail: {
        prompt,
        initial,
        ...(starts && { note: "Herdr works with whole rows here; the column wasn't tested." }),
        steps: steps.filter((entry) => entry.index === index),
      },
      unknown: { before, after: unknown },
      handled: { before, after: handled, expected: expected(index) },
      target: { before, after, expected: expected(index) },
    }
  }
  try {
    for (const [index, roles] of order) {
      for (const role of roles) {
        const reason = await wrong(index, role)
        if (reason) return open(reason, { steps })
      }
    }
    return shellMarkReading({
      featureId,
      effect: row.effect,
      control: "mark",
      settings: "default",
      history: { before, after: (await history()) ?? "" },
      samples: [sample(0), sample(1)],
    })
  } finally {
    // Return the private terminal to its normal non-redrawing output state.
    write(finish + osc("133;A;redraw=0") + finish)
  }
}
