/**
 * @failure  Terminal.app prints a Sixel picture's code as text; that wrapped line stayed in its history and the reader
 *           refused every later count (run 51606626027: 221 characters on 120 columns), so two rows had no result.
 * @level    unit: the real reader and splitter on a scripted osascript reply; no terminal is driven.
 * @consumer erase.screen.scrollback and scrollback.alt-screen on Terminal.app
 * @testonly none
 */
import { expect, it } from "vitest"
import { readTerminalAppHistory } from "./darwin-terminal-text.ts"
import { splitLogicalRows } from "./logical-rows.ts"

const COLS = 120
const ROWS = 3
/** The line Terminal.app kept from the Sixel row: 2 spaces, the header, eight bands of 21 columns. */
const SIXEL_TEXT = `  0;1;0q"1;1;21;48#0;2;100;0;0${Array.from({ length: 8 }, () => `#0${"~".repeat(21)}`).join("-")}`

const read = (history: readonly string[], screen: readonly string[] = ["last"]) =>
  readTerminalAppHistory({
    tty: "/dev/ttys001",
    cols: COLS,
    rows: ROWS,
    run: () => ({
      status: 0,
      stdout: JSON.stringify({
        status: "read",
        lines: [...screen, ...Array.from({ length: ROWS - screen.length }, () => "")],
        appCols: COLS,
        appRows: ROWS,
        droppedLines: 0,
        history: [...history, ...screen].map((line) => `${line}\n`).join(""),
      }),
      stderr: "",
    }),
  } as Parameters<typeof readTerminalAppHistory>[0])

it("#44175: a wrapped plain line in the history counts as its full rows and one short last row", () => {
  expect(SIXEL_TEXT).toHaveLength(221)
  expect(read(["one", SIXEL_TEXT, "two"])).toMatchObject({ status: "read", reading: { totalLines: 4 + ROWS } })
  // A line that fills its rows still counts as exactly those rows.
  expect(read(["x".repeat(2 * COLS)])).toMatchObject({ status: "read", reading: { totalLines: 2 + ROWS } })
})

it("#44175: a wrapped line with a character that is not one cell still refuses, and says which", () => {
  const refused = read(["one", `${"x".repeat(130)}\u6f22`])
  expect(refused).toEqual({
    status: "refused",
    reason: expect.stringMatching(/line 2 character 131 is U\+6F22, which is not one cell/),
  })
})

it("#44175: a history that does not end with the screen's lines still refuses", () => {
  const reply = {
    status: "read",
    lines: ["other", "", ""],
    appCols: COLS,
    appRows: ROWS,
    droppedLines: 0,
    history: `${SIXEL_TEXT}\n`,
  }
  expect(
    readTerminalAppHistory({
      tty: "/dev/ttys001",
      cols: COLS,
      rows: ROWS,
      run: () => ({ status: 0, stdout: JSON.stringify(reply), stderr: "" }),
    } as Parameters<typeof readTerminalAppHistory>[0]),
  ).toMatchObject({ status: "refused", reason: expect.stringContaining("does not end with the screen's 1 lines") })
})

it("#44175: a screen read never takes a short last row (@cto 771759ac)", () => {
  expect(splitLogicalRows([SIXEL_TEXT], COLS, 2)).toEqual({
    reason: expect.stringContaining("not a whole number of rows"),
  })
})
