/**
 * @failure Terminal.app's history control counts the blank rows a screen clear pushes into the tab's
 * history as growth it did not write, so an honest reading fails its own control by one or by
 * twenty-five and the run loses its scrollback result (#44175).
 * @level l1
 * @consumer The one control in front of every Terminal.app scrollback reading.
 * @testonly none: terminalAppHistoryReader is production code on every Terminal.app probe
 */
import { describe, expect, it } from "vitest"
import { terminalAppHistoryReader, type TerminalHistoryControl } from "./darwin-terminal-text.ts"

/**
 * The tab as measured on the codimac Terminal.app tab on 2026-12-24: `ESC[2J` pushes the erased
 * screen's rows into history as blank rows, and a line written under a full screen pushes exactly one
 * row out of it. `residue` is how many blank rows that clear leaves behind; the tab kept 1, 2 and 25
 * of them in one session, which is why the number is a parameter and not a constant.
 */
function tab(options: { rows: number; residue: number; skipMarker?: number }) {
  const screen: string[] = Array.from({ length: options.rows }, () => "")
  const history: string[] = ["codi@MacBookPro ~ %"]
  let cursor = 0
  const historyLines = () => {
    const all = [...history, ...screen]
    while (all.length > 0 && all[all.length - 1] === "") all.pop()
    return all
  }
  const write = (text: string) => {
    if (text.includes("\x1b[2J")) {
      history.push(...Array.from({ length: options.residue }, () => ""))
      screen.fill("")
      cursor = 0
      return
    }
    const written = text.split("\r\n")
    if (written.at(-1) === "") written.pop()
    for (const line of written) {
      const marker = /^terminfo history control \S+ (\d+)$/.exec(line)
      if (marker !== null && options.skipMarker !== undefined && Number(marker[1]) === options.skipMarker) continue
      if (cursor === options.rows) {
        history.push(screen.shift() ?? "")
        screen.push("")
        cursor = options.rows - 1
      }
      screen[cursor] = line
      cursor++
    }
  }
  return {
    read: () => {
      const lines = historyLines()
      return {
        status: "read" as const,
        historyLines: lines,
        reading: { totalLines: lines.length, screenLines: options.rows },
      }
    },
    write,
  }
}

const run = async (residue: number, skipMarker?: number) => {
  const controls: TerminalHistoryControl[] = []
  const terminal = tab({ rows: 30, residue, ...(skipMarker !== undefined && { skipMarker }) })
  const read = terminalAppHistoryReader({
    read: terminal.read,
    write: terminal.write,
    rows: 30,
    nonce: "run-1",
    pollMs: 1,
    timeoutMs: 500,
    onControl: (control) => controls.push(control),
  })
  const failure = await read().then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  )
  return { controls, failure }
}

describe("Terminal.app history control", () => {
  // The blank rows the clear pushes are measured at 1, 2 and 25 on one tab, so the control must not
  // depend on their number: the filler screen puts them above content, where both counts see them.
  it.each([0, 1, 2, 25, 30])("counts a clear's %i blank rows as no growth of its own", async (residue) => {
    const { controls, failure } = await run(residue)
    expect(failure).toBeUndefined()
    expect(controls).toHaveLength(1)
    expect(controls[0].status).toBe("passed")
    expect(controls[0].markers).toBe(35)
    expect(controls[0].after - controls[0].before).toBe(35)
  })

  it("still refuses a history that loses a marker line", async () => {
    const { controls, failure } = await run(2, 17)
    expect(failure).toContain("the history grew by 34")
    expect(controls[0].status).toBe("failed")
  })
})
