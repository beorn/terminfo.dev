import { setTimeout as sleep } from "node:timers/promises"
import type { AppSemanticReading, ClipboardFixture, TermProbeSource } from "@terminfo/probe-defs"
import { command } from "./capture-core.ts"
import { shellMarkReading, shellMarkSet } from "./shell-mark-reading.ts"

const osc = (mark: string) => "\x1b]133;" + mark + "\x07"
const osc633 = (mark: string) => "\x1b]633;" + mark + "\x07"
const cup = (row: number, col: number) => "\x1b[" + row + ";" + col + "H"

// Ghostty 1.4.0 src/terminal/SelectionGesture.zig:690 and Screen.zig:3197 (and cmux 0.65.2's embedded
// manaflow-ai/ghostty@cb1ef7091 src/terminal/SelectionGesture.zig:698 and Screen.zig:3128):
// a triple click selects a line up to a change of semantic content in either direction.
// Confirm the new phase on the right with another mark of the same kind. A boundary
// alone cannot identify output, and even confirmed output cannot establish exit status.
//
// D ends the input: Terminal.zig:2266 (cb1ef7091 Terminal.zig:2084-2090) sets the text after it back to output.
// After C nothing is left to change, so D is sent as a shell does it when a prompt is aborted: A, B, D, without C.
// Its exit code shows only in a notice that is off as delivered (and cmux drops GHOSTTY_ACTION_COMMAND_FINISHED in
// GhosttyHostAction.swift:79-87), so no reading here speaks about it.
const MARKS: Readonly<Record<string, { start: readonly string[]; control: string }>> = {
  A: { start: ["D;0"], control: "N" },
  P: { start: ["D;0"], control: "N" },
  B: { start: ["P"], control: "I" },
  C: { start: ["B"], control: "D;0" },
  D: { start: ["A", "B"], control: "C" },
}
const CYCLE = ["A", "B", "C", "D"] as const
const OSC633_SET = ["A", "C", "D"] as const

/** The eleven cmux shell-mark rows measurable via plain triple-click + Cmd+C on hosted macOS (#34529 Piece 18). */
export const CMUX_SHELL_MARK_FEATURES: ReadonlySet<string> = new Set([
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.semantic-prompts",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc-633-vscode",
])

/** Platform-specific click, copy, and clipboard behavior injected into the shared Ghostty selection reader. */
export interface GhosttySelectionPlatform {
  readonly label: string
  readonly runId: string
  readonly ownerDetail: object
  readonly settleAfterWitnessMs: number
  readonly checkReady: () => string | undefined
  readonly sentinel: (attempt: number) => string
  readonly selectAndCopy: () => Promise<void>
  readonly requireChanged: boolean
}

export interface CmuxSelectionDriver {
  readonly tripleClick: () => Promise<void>
  readonly copy: () => Promise<void>
  readonly settleAfterWitnessMs?: number
}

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
  return shellMarkSet(window.runId, CYCLE, "each works", (mark) => read(mark.toLowerCase()))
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
  const platform: GhosttySelectionPlatform = {
    label: "Ghostty",
    runId,
    ownerDetail: window,
    // 1.4.0 src/config/Config.zig:4909-4912 and src/os/mouse.zig:8-25:
    // Linux uses 500 ms. Separate the witness click, then keep the three presses 60 ms apart.
    settleAfterWitnessMs: 510,
    checkReady: () =>
      !/^:\d+$/.test(display) ||
      display !== process.env.DISPLAY ||
      !/^[1-9]\d*$/.test(windowId) ||
      !runId ||
      primary.baseline !== "terminfo-owned-primary-" + runId
        ? "No matching private Xvfb PRIMARY selection"
        : undefined,
    sentinel: () => "",
    selectAndCopy: async () => {
      await verify()
      if (
        process.env.DISPLAY !== display ||
        (await command("xdotool", ["getwindowfocus"])).toString().trim() !== windowId
      )
        throw new Error("Ghostty lost the owned display or window before selection")
      await command("xdotool", ["click", "--window", "0", "--clearmodifiers", "--repeat", "3", "--delay", "60", "1"])
      await verify()
    },
    requireChanged: false,
  }
  return readSelectionMarks(featureId, platform, source, write, primary)
}

/**
 * cmux 0.65.2 on hosted macOS: reuses the exact same plain triple-click reading as Ghostty on Linux,
 * injecting macOS triple-click, front-and-focus-proved Cmd+C copy, and a per-attempt made-up clipboard
 * sentinel so an unchanged pasteboard never counts (#34529 Piece 18).
 */
export async function readCmuxMarks(
  featureId: string,
  runId: string,
  source: TermProbeSource,
  write: (bytes: string) => void,
  clipboard: ClipboardFixture,
  verify: () => Promise<void>,
  driver: CmuxSelectionDriver,
): Promise<AppSemanticReading> {
  let sentinelCount = 0
  const platform: GhosttySelectionPlatform = {
    label: "cmux",
    runId,
    ownerDetail: { runId, app: "cmux" },
    // Ghostty cb1ef7091 src/config/Config.zig:2470-2476: click-repeat-interval=0 uses macOS doubleClickInterval
    // (default 500 ms). Wait 550 ms so the witness click never merges with the triple-click.
    settleAfterWitnessMs: driver.settleAfterWitnessMs ?? 550,
    checkReady: () => (!runId ? "Missing run id for cmux shell mark reading" : undefined),
    sentinel: () => `terminfo-cmux-mark-${runId}-${++sentinelCount}`,
    selectAndCopy: async () => {
      await verify()
      await driver.tripleClick()
      await verify()
      await driver.copy()
      await verify()
    },
    requireChanged: true,
  }
  return readSelectionMarks(featureId, platform, source, write, clipboard)
}

async function readSelectionMarks(
  featureId: string,
  platform: GhosttySelectionPlatform,
  source: TermProbeSource,
  write: (bytes: string) => void,
  clipboard: ClipboardFixture,
): Promise<AppSemanticReading> {
  if (featureId === "extensions.semantic-prompts") {
    return shellMarkSet(platform.runId, CYCLE, "each works", (mark) =>
      readSelectionMark(`extensions.osc133-${mark.toLowerCase()}`, platform, source, write, clipboard),
    )
  }
  if (featureId === "extensions.osc-633-vscode") {
    return shellMarkSet(platform.runId, OSC633_SET, "none works", (mark) =>
      readSelectionMark(`extensions.osc633-${mark.toLowerCase()}`, platform, source, write, clipboard),
    )
  }
  return readSelectionMark(featureId, platform, source, write, clipboard)
}

async function readSelectionMark(
  featureId: string,
  platform: GhosttySelectionPlatform,
  source: TermProbeSource,
  write: (bytes: string) => void,
  clipboard: ClipboardFixture,
): Promise<AppSemanticReading> {
  const { label, runId, ownerDetail } = platform
  const attempts: object[] = []
  const open = (reason: string): AppSemanticReading => ({
    status: "unavailable",
    reason,
    detail: { window: ownerDetail, attempts },
  })
  const parsed = /^extensions\.osc(133|633)-([abcdp])$/.exec(featureId)
  const protocol = parsed?.[1]
  const target = parsed?.[2]?.toUpperCase()
  const marks = target === undefined ? undefined : MARKS[target]
  const geometry = source.captureGeometry?.geometry
  const { input, readInjected } = source
  if (
    !protocol ||
    !target ||
    (protocol === "633" && target === "P") ||
    !marks ||
    !geometry ||
    !input ||
    !readInjected ||
    !source.capture
  )
    return open(`Missing ${label} shell mark, calibrated pixels or mouse input`)
  const notReady = platform.checkReady()
  if (notReady !== undefined) return open(notReady)
  const { cellWidth, cellHeight, textHeight, textWidth } = geometry
  const bottom = textHeight / cellHeight
  if (!Number.isInteger(bottom) || bottom < 10 || textWidth / cellWidth < 40)
    return open("The nine shell mark lines do not fit this grid")
  const frame = await source.capture({
    role: "control",
    label: `${label} shell mark pointer origin`,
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
    const marker = platform.sentinel(attempts.length + 1)
    await clipboard.writeText(marker)
    const primed = (await clipboard.readText()) === marker
    const trace = { row, col, position, nonce, primed, mouse: "", selected: "" }
    attempts.push(trace)
    if (!primed) return null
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
    if (platform.settleAfterWitnessMs > 0) await sleep(platform.settleAfterWitnessMs)
    await platform.selectAndCopy()
    const selected = (await clipboard.readText()).replace(/\r?\n$/, "")
    if (platform.requireChanged && selected === marker) return null
    if (!selected.includes(nonce)) return null
    trace.selected = selected
    return selected
  }

  const prompt = target === "A" || target === "P"
  const start = marks.start.map(osc).join("")
  // 633 A/B/C/D are judged against the SAME 133 mark at the same columns in the same run;
  // 133 marks use their distinct working control mark from MARKS.
  const controlMark = protocol === "633" ? target : marks.control
  const controlSeq = osc(controlMark)
  const targetSeq = protocol === "633" ? osc633(target) : osc(target)
  const key = runId.slice(0, 10) + (protocol === "633" ? "V" : "") + target
  const anchor = "prior " + key
  let row = bottom - 8
  // Append fresh lines, leaving earlier history intact. Re-read the first one after both cuts.
  write(cup(bottom, 1) + osc("D;0") + "\r\n".repeat(9) + cup(row, 1) + anchor)
  const before = await select(row, 3, anchor)
  if (before !== anchor) return open(`${label} did not select this run's preceding line`)
  const sample = async (col: number): Promise<AppSemanticReading> => {
    const prefix = "x".repeat(col - 1)
    const nonce = key + " " + col
    const tail = " end"
    const expected = nonce + tail
    const plain = prefix + nonce
    const values: string[] = []
    for (const mark of ["", "\x1b]99991;" + target + "\x07", controlSeq, targetSeq]) {
      row++
      // A and N start a fresh line away from column one. Use identical cursor
      // moves in all four cases so a move by itself can never establish a cut.
      const at = (column: number, bytes: string) => (prompt ? "\r" + bytes + cup(row, column) : bytes)
      write(cup(row, 1) + start + prefix + at(col, mark) + nonce + at(col + nonce.length, controlSeq) + tail)
      const selected = await select(row, col + 2, nonce)
      if (selected === null) return open(`Missing exact mouse report or fresh ${label} selection at row ` + row)
      values.push(selected)
    }
    const [base, unknown, handled, actual] = values
    if (base !== plain || unknown !== plain || handled !== expected || (actual !== expected && actual !== plain))
      return open(`Unexpected ${label} selection at column ` + col)
    return {
      status: "measured",
      reader: "state",
      runId,
      unknown: { before: base, after: unknown },
      handled: { before: base, after: handled, expected },
      target: { before: base, after: actual, expected },
      detail: {
        window: ownerDetail,
        col,
        protocol,
        start: marks.start,
        control: controlMark,
        attempts: attempts.slice(-4),
      },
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
