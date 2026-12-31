import { setTimeout as sleep } from "node:timers/promises"
import type { AppSemanticReading, ClipboardFixture, TermProbeSource } from "@terminfo/probe-defs"
import { command } from "./capture-core.ts"
import { shellMarkReading } from "./shell-mark-reading.ts"

const osc = (mark: string) => "\x1b]133;" + mark + "\x07"
const cup = (row: number, col: number) => "\x1b[" + row + ";" + col + "H"

// Ghostty 1.4.0 src/terminal/SelectionGesture.zig:690 and Screen.zig:3197:
// a triple click selects a line up to a change of semantic content in either direction.
// Confirm the new phase on the right with another mark of the same kind. A boundary
// alone cannot identify output, and even confirmed output cannot establish exit status.
//
// D ends the input: Terminal.zig:2266 sets the text after it back to output. After C nothing is left to change, so D
// is sent as a shell does it when a prompt is aborted: A, B, D, without C. Its exit code shows only in a notice that is
// off as delivered, so no reading here speaks about it.
const MARKS: Readonly<Record<string, { start: readonly string[]; control: string }>> = {
  A: { start: ["D;0"], control: "N" },
  P: { start: ["D;0"], control: "N" },
  B: { start: ["P"], control: "I" },
  C: { start: ["B"], control: "D;0" },
  D: { start: ["A", "B"], control: "C" },
}
const CYCLE = ["A", "B", "C", "D"] as const

/** One mark's own row, or the whole cycle: Supported only when each of its four marks reads Supported in this run. */
export async function readGhosttyMarks(
  featureId: string,
  window: { runId: string; display: string; windowId: string },
  source: TermProbeSource,
  write: (bytes: string) => void,
  primary: ClipboardFixture,
  verify: () => Promise<void>,
): Promise<AppSemanticReading> {
  const read = (mark: string) => readGhosttyMark(`extensions.osc133-${mark}`, window, source, write, primary, verify)
  if (featureId !== "extensions.semantic-prompts")
    return readGhosttyMark(featureId, window, source, write, primary, verify)
  const readings: Extract<AppSemanticReading, { reader: "state" }>[] = []
  for (const mark of CYCLE) {
    const reading = await read(mark.toLowerCase())
    if (reading.status !== "measured") return reading
    if (reading.reader !== "state" || reading.target.after !== reading.target.expected) {
      return { status: "unavailable", reason: `The cycle stays open: mark ${mark} showed no effect`, detail: reading }
    }
    readings.push(reading)
  }
  const all = <Key extends "unknown" | "handled" | "target">(key: Key, side: keyof (typeof readings)[number][Key]) =>
    JSON.stringify(readings.map((reading) => reading[key][side]))
  return {
    status: "measured",
    reader: "state",
    runId: window.runId,
    unknown: { before: all("unknown", "before"), after: all("unknown", "after") },
    handled: { before: all("handled", "before"), after: all("handled", "after"), expected: all("handled", "expected") },
    target: { before: all("target", "before"), after: all("target", "after"), expected: all("target", "expected") },
    detail: { marks: CYCLE, readings: readings.map(({ detail }) => detail) },
  }
}

async function readGhosttyMark(
  featureId: string,
  window: { runId: string; display: string; windowId: string },
  source: TermProbeSource,
  write: (bytes: string) => void,
  primary: ClipboardFixture,
  verify: () => Promise<void>,
): Promise<AppSemanticReading> {
  const { runId, display, windowId } = window
  const attempts: object[] = []
  const open = (reason: string): AppSemanticReading => ({ status: "unavailable", reason, detail: { window, attempts } })
  const target = /^extensions\.osc133-([abcdp])$/.exec(featureId)?.[1]?.toUpperCase()
  const marks = target === undefined ? undefined : MARKS[target]
  const geometry = source.captureGeometry?.geometry
  const { input, readInjected } = source
  if (!target || !marks || !geometry || !input || !readInjected || !source.capture)
    return open("Missing Ghostty shell mark, calibrated pixels or mouse input")
  if (
    !/^:\d+$/.test(display) ||
    display !== process.env.DISPLAY ||
    !/^[1-9]\d*$/.test(windowId) ||
    !runId ||
    primary.baseline !== "terminfo-owned-primary-" + runId
  )
    return open("No matching private Xvfb PRIMARY selection")
  const { cellWidth, cellHeight, textHeight, textWidth } = geometry
  const bottom = textHeight / cellHeight
  if (!Number.isInteger(bottom) || bottom < 10 || textWidth / cellWidth < 40)
    return open("The nine shell mark lines do not fit this grid")
  const frame = await source.capture({
    role: "control",
    label: "Ghostty shell mark pointer origin",
    pixelGeometry: geometry,
    cells: { top: 1, left: 1, bottom: 1, right: 1 },
  })
  const origin = frame.cellCrop?.origin
  if (!origin) return open("Shell mark click lacks a measured text origin")
  const select = async (row: number, col: number, nonce: string) => {
    const position = {
      x: origin.x + Math.floor((col - 0.5) * cellWidth),
      y: origin.y + Math.floor((row - 0.5) * cellHeight),
    }
    await primary.writeText("")
    const empty = (await primary.readText()) === ""
    const trace = { row, col, position, nonce, empty, mouse: "", selected: "" }
    attempts.push(trace)
    if (!empty) return null
    write("\x1b[?1000h\x1b[?1006h")
    try {
      const reply = await readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 500, () =>
        input.injectClick(1, position),
      )
      trace.mouse = reply.raw
      const cell = "\x1b[<0;" + col + ";" + row
      if (reply.reason !== "reply" || reply.raw !== cell + "M" + cell + "m") return null
    } finally {
      write("\x1b[?1006l\x1b[?1000l")
    }
    if (!(await source.queryCursorPosition())) return null
    // 1.4.0 src/config/Config.zig:4909-4912 and src/os/mouse.zig:8-25:
    // Linux uses 500 ms. Separate the witness click, then keep the three presses 60 ms apart.
    await sleep(510)
    await verify()
    if (
      process.env.DISPLAY !== display ||
      (await command("xdotool", ["getwindowfocus"])).toString().trim() !== windowId
    )
      throw new Error("Ghostty lost the owned display or window before selection")
    await command("xdotool", ["click", "--window", "0", "--clearmodifiers", "--repeat", "3", "--delay", "60", "1"])
    await verify()
    const selected = (await primary.readText()).replace(/\r?\n$/, "")
    if (!selected.includes(nonce)) return null
    trace.selected = selected
    return selected
  }

  const prompt = target === "A" || target === "P"
  const start = marks.start.map(osc).join("")
  const { control } = marks
  const key = runId.slice(0, 10) + target
  const anchor = "prior " + key
  let row = bottom - 8
  // Append fresh lines, leaving earlier history intact. Re-read the first one after both cuts.
  write(cup(bottom, 1) + osc("D;0") + "\r\n".repeat(9) + cup(row, 1) + anchor)
  const before = await select(row, 3, anchor)
  if (before !== anchor) return open("Ghostty did not select this run's preceding line")
  const sample = async (col: number): Promise<AppSemanticReading> => {
    const prefix = "x".repeat(col - 1)
    const nonce = key + " " + col
    const tail = " end"
    const expected = nonce + tail
    const plain = prefix + nonce
    const values: string[] = []
    for (const mark of ["", "\x1b]99991;" + target + "\x07", osc(control), osc(target)]) {
      row++
      // A and N start a fresh line away from column one. Use identical cursor
      // moves in all four cases so a move by itself can never establish a cut.
      const at = (column: number, bytes: string) => (prompt ? "\r" + bytes + cup(row, column) : bytes)
      write(cup(row, 1) + start + prefix + at(col, mark) + nonce + at(col + nonce.length, osc(control)) + tail)
      const selected = await select(row, col + 2, nonce)
      if (selected === null) return open("Missing exact mouse report or fresh Ghostty selection at row " + row)
      values.push(selected)
    }
    const [base, unknown, handled, actual] = values
    if (base !== plain || unknown !== plain || handled !== expected || (actual !== expected && actual !== plain))
      return open("Unexpected Ghostty selection at column " + col)
    return {
      status: "measured",
      reader: "state",
      runId,
      unknown: { before: base, after: unknown },
      handled: { before: base, after: handled, expected },
      target: { before: base, after: actual, expected },
      detail: { window, col, start: marks.start, control, attempts: attempts.slice(-4) },
    }
  }
  const first = await sample(6)
  if (first.status !== "measured") return first
  const second = await sample(14)
  if (second.status !== "measured") return second
  write(osc("D;0"))
  const after = await select(bottom - 8, 3, anchor)
  if (after !== anchor) return open("Lost the preceding line during the shell mark comparison")
  return shellMarkReading({
    featureId,
    effect: target === "C" || target === "D" ? "phase" : "position",
    control: "mark",
    settings: "default",
    history: { before, after },
    samples: [first, second],
  })
}
