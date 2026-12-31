import { readFile } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import type { AppSemanticReading, TermProbeSource } from "@terminfo/probe-defs"
import { command } from "./capture-core.ts"

const FEATURE = "extensions.osc8"
const WORD = "link-word"

/**
 * Herdr 0.9.5 keeps OSC 8 to itself: with mouse capture on, as delivered, it opens a link on Ctrl-click and passes
 * none on to the terminal around it (its quick-start manual). So the outer log cannot decide the row, a click can.
 * The launcher puts a recorder named xdg-open, the program Herdr starts, on the client's PATH.
 *
 * Every click hits the same pixel. A first click with mouse reporting on names the cell there, and each sample is
 * then written across that cell, so no measured grid is needed. Every address is used once: a late opening cannot
 * pass for another step's.
 */
export async function readHerdrLinks(
  featureId: string,
  runId: string,
  recordPath: string,
  source: TermProbeSource,
  write: (bytes: string) => void,
  verify: () => Promise<void>,
): Promise<AppSemanticReading> {
  const steps: object[] = []
  const detail = { runId, opener: "a recorder named xdg-open on the Herdr client's PATH", steps }
  const open = (reason: string): AppSemanticReading => ({ status: "invalid", reason, detail })
  const { input, readInjected } = source
  if (featureId !== FEATURE || !runId || !input || !readInjected)
    return open("Missing the link row, run or mouse input")

  const key = runId.slice(0, 10)
  const address = (step: string) => `https://example.com/${key}${step}`
  const opened = async () => (await readFile(recordPath, "utf8")).split("\n").filter((line) => line !== "")
  const focused = async () => (await command("xdotool", ["getwindowfocus"])).toString().trim()

  /** Click `text`, written across the clicked cell, with Ctrl held; the addresses Herdr opened for it. */
  const click = async (step: string, text: string, width: number, before = "", after = "", settleMs = 1500) => {
    write("\x1b[?1000h\x1b[?1006h")
    let raw = ""
    try {
      const reply = await readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 1000, () => input.injectClick(1))
      raw = reply.raw
    } finally {
      write("\x1b[?1006l\x1b[?1000l")
    }
    const cell = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(raw)
    if (!cell) return null
    const window = await focused()
    const [col, row] = [Number(cell[1]), Number(cell[2])]
    // The clicked cell is the third from the sample's end, or further left near the edge.
    write(`\x1b[${row};1H\x1b[2K\x1b[${row};${Math.max(1, col - width + 3)}H${before}${text}${after}`)
    if (!(await source.queryCursorPosition())) return null
    // Past a double click's window, and long enough for Herdr to show the new line.
    await sleep(600)
    await verify()
    if (window === "" || (await focused()) !== window)
      throw new Error("The owned window lost the focus before Ctrl-click")
    const seen = (await opened()).length
    try {
      // Without "--window 0": with it xdotool sends the click without the held Ctrl.
      await command("xdotool", ["keydown", "ctrl", "click", "1"])
    } finally {
      await command("xdotool", ["keyup", "ctrl"])
    }
    for (let waited = 0; waited < settleMs; waited += 100) {
      if ((await opened()).length > seen) break
      await sleep(100)
    }
    await verify()
    const result = (await opened()).slice(seen).join("\n")
    steps.push({ step, col, row, text, opened: result })
    return result
  }

  const visible = (step: string) => click(step, address(step), address(step).length)
  const wrapped = (step: string, code: string) =>
    click(step, WORD, WORD.length, `\x1b]${code};;${address(step)}\x07`, `\x1b]${code};;\x07`)

  const first = await visible("a")
  const bare = await click("b", WORD, WORD.length)
  const unknown = await wrapped("c", "99991")
  const target = await wrapped("d", "8")
  const bareAgain = await click("e", WORD, WORD.length)
  const last = await visible("f")
  if (first === null || bare === null || unknown === null || target === null || bareAgain === null || last === null) {
    return open("A click on the pane did not come back as one exact mouse report")
  }
  if (bareAgain !== "" || last !== address("f")) {
    return open("After the link, the word without one opened something or the visible address no longer opened")
  }
  return {
    status: "measured",
    reader: "state",
    runId,
    unknown: { before: bare, after: unknown },
    handled: { before: bare, after: first, expected: address("a") },
    target: { before: bare, after: target, expected: address("d") },
    detail,
  }
}
