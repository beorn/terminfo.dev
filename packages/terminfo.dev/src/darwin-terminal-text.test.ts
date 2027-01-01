/**
 * @failure Terminal.app's history control counts the blank rows a screen clear pushes into the tab's
 * history as growth it did not write, so an honest reading fails its own control by one or by
 * twenty-five and the run loses its scrollback result (#44175).
 * @level l1
 * @consumer The one control in front of every Terminal.app scrollback reading.
 * @testonly none: terminalAppHistoryReader is production code on every Terminal.app probe
 */
import { describe, expect, it } from "vitest"
import { ALL_PROBES, type TermProbeSource } from "@terminfo/probe-defs"
import { terminalAppHistoryReader, type TerminalHistoryControl } from "./darwin-terminal-text.ts"

/**
 * The tab as measured on the codimac Terminal.app tab on 2026-12-24: `ESC[2J` pushes the erased
 * screen's rows into history as blank rows, and a line written under a full screen pushes exactly one
 * row out of it. `residue` is how many blank rows that clear leaves behind; the tab kept 1, 2 and 25
 * of them in one session, which is why the number is a parameter and not a constant.
 */
function tab(options: { rows: number; residue: number; skipMarker?: number; countMode?: "terminal-app" | "cmux" }) {
  const screen: string[] = Array.from({ length: options.rows }, () => "")
  const history: string[] = ["codi@MacBookPro ~ %"]
  let cursor = 0
  const trimEmpty = (lines: readonly string[]) => {
    const out = [...lines]
    while (out.length > 0 && out[out.length - 1] === "") out.pop()
    return out
  }
  const historyLines = () => trimEmpty([...history, ...screen])
  const screenLines = () => trimEmpty(screen)
  const write = (text: string) => {
    if (text.includes("\x1b[2J")) {
      history.push(...Array.from({ length: options.residue }, () => ""))
      screen.fill("")
      cursor = 0
      return
    }
    if (text === "\x1b[H") {
      cursor = 0
      return
    }
    const endsWithCrlf = text.endsWith("\r\n")
    const written = text.split("\r\n")
    if (endsWithCrlf) written.pop()
    for (let i = 0; i < written.length; i++) {
      const line = written[i]!
      const marker = /^terminfo history control \S+ (\d+)$/.exec(line)
      if (marker !== null && options.skipMarker !== undefined && Number(marker[1]) === options.skipMarker) continue
      if (cursor === options.rows) {
        history.push(screen.shift() ?? "")
        screen.push("")
        cursor = options.rows - 1
      }
      screen[cursor] = line
      if (endsWithCrlf || i < written.length - 1) {
        cursor++
      }
    }
  }
  return {
    read: () => {
      const lines = historyLines()
      const visible = screenLines()
      const totalLines = options.countMode === "cmux" ? lines.length : lines.length - visible.length + options.rows
      return {
        status: "read" as const,
        historyLines: lines,
        reading: {
          totalLines,
          screenLines: options.countMode === "cmux" ? visible.length : options.rows,
        },
      }
    },
    write,
    cursorRow: () => Math.min(cursor + 1, options.rows),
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

describe("scrollback.accumulate and scrollback.total-lines pre-fill screen before baseline (#34529)", () => {
  const probeById = (id: "scrollback.accumulate" | "scrollback.total-lines") =>
    ALL_PROBES.find((entry) => entry.id === id)!

  it.each(["scrollback.accumulate", "scrollback.total-lines"] as const)(
    "Terminal.app %s passes on its first read even when CSI 2 J leaves trailing blank residue",
    async (id) => {
      const terminal = tab({ rows: 30, residue: 1, countMode: "terminal-app" })
      const getScrollback = terminalAppHistoryReader({
        read: terminal.read,
        write: terminal.write,
        rows: 30,
        nonce: "run-first",
        pollMs: 1,
        timeoutMs: 500,
      })
      const ctx = {
        rows: 30,
        cols: 120,
        write: terminal.write,
        queryCursorPosition: async () => ({ row: terminal.cursorRow(), col: 1 }),
        getScrollback,
      } as unknown as TermProbeSource
      const result = await probeById(id).term!(ctx)
      expect(result.observation?.outcome).toBe("supported")
    },
  )

  it.each(["scrollback.accumulate", "scrollback.total-lines"] as const)(
    "cmux %s passes when reader trims trailing empty lines from both history and screen",
    async (id) => {
      const terminal = tab({ rows: 36, residue: 0, countMode: "cmux" })
      const ctx = {
        rows: 36,
        cols: 94,
        write: terminal.write,
        queryCursorPosition: async () => ({ row: terminal.cursorRow(), col: 1 }),
        getScrollback: async () => terminal.read().reading,
      } as unknown as TermProbeSource
      const result = await probeById(id).term!(ctx)
      expect(result.observation?.outcome).toBe("supported")
    },
  )

  it("still stays open if a broken reader counts in-screen overwrites as scrollback growth", async () => {
    let calls = 0
    const ctx = {
      rows: 24,
      cols: 80,
      write: () => {},
      queryCursorPosition: async () => ({ row: 1, col: 1 }),
      getScrollback: async () => ({ totalLines: 100 + ++calls, screenLines: 24 }),
    } as unknown as TermProbeSource
    const result = await probeById("scrollback.total-lines").term!(ctx)
    expect(result.observation).toBeUndefined()
    expect(result.notTested?.noObservable).toContain("no-overflow output changed the retained history count")
  })
})
