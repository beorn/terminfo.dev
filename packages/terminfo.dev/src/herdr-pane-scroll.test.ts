import { expect, test } from "vitest"
import { muxTitleCommand, readHerdrPaneScroll, readZellijPaneScroll } from "./linux-clipboard.ts"

// The shape measured on herdr 0.9.1 (#44175 12, @cpo-term): a session answer with one pane and its scroll block.
const pane = (scroll: Record<string, unknown>) =>
  JSON.stringify({ id: "cli:pane:list", result: { panes: [{ scroll }] } })

// @failure A herdr run reads no line count, or reads one from a field that is not this pane's depth, so
// erase.screen.scrollback and the two scrollback rows keep reading "no result" on a herdr subject (#44175 12).
// @level l1
// @consumer the herdr subjects @cpo-term ran in Zellij's place, whose scrollback rows had no reader at all.
test("readHerdrPaneScroll maps a herdr pane's scroll block to the tmux reader's counts", () => {
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 3, viewport_rows: 24 }))).toEqual({
    totalLines: 44,
    screenLines: 24,
    viewportOffset: 17,
  })
  // At the bottom of history the offset is 0, and the viewport top sits one screen above the end.
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 0, viewport_rows: 24 }))).toEqual({
    totalLines: 44,
    screenLines: 24,
    viewportOffset: 20,
  })
  // A session with no history reads its own screen, never a negative depth.
  expect(readHerdrPaneScroll(pane({ max_offset_from_bottom: 0, offset_from_bottom: 0, viewport_rows: 52 }))).toEqual({
    totalLines: 52,
    screenLines: 52,
    viewportOffset: 0,
  })
})

// @failure A refusal, a malformed answer or a second pane is read as a count, so a row grades another pane's depth
// or a number this run invented.
// @level l1
// @consumer every herdr run whose pane list is unreadable, which must read unmeasured rather than pass.
test("readHerdrPaneScroll refuses what it cannot read instead of inventing a count", () => {
  // Measured on 0.9.1: a session with no server answers JSON with an error object, not a non-zero exit.
  expect(() =>
    readHerdrPaneScroll(JSON.stringify({ id: "cli:pane:list", error: { code: "server_not_running" } })),
  ).toThrow(/refused: server_not_running/)
  expect(() => readHerdrPaneScroll("not json")).toThrow(/not JSON/)
  expect(() => readHerdrPaneScroll(JSON.stringify({ result: { panes: [] } }))).toThrow(/names no pane/)
  expect(() =>
    readHerdrPaneScroll(
      JSON.stringify({
        result: {
          panes: [
            { scroll: { max_offset_from_bottom: 1, offset_from_bottom: 0, viewport_rows: 24 } },
            { scroll: { max_offset_from_bottom: 9, offset_from_bottom: 0, viewport_rows: 24 } },
          ],
        },
      }),
    ),
  ).toThrow(/lists 2 panes/)
  // Every field is a whole number, the screen has at least one row, and the viewport cannot sit above the start.
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 2.5, offset_from_bottom: 0, viewport_rows: 24 })),
  ).toThrow(/counts invalid/)
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 0, viewport_rows: 0 })),
  ).toThrow(/counts invalid/)
  expect(() =>
    readHerdrPaneScroll(pane({ max_offset_from_bottom: 20, offset_from_bottom: 25, viewport_rows: 24 })),
  ).toThrow(/counts invalid/)
  expect(() => readHerdrPaneScroll(JSON.stringify({ result: { panes: [{ pane_id: "w6:p2TA" }] } }))).toThrow(
    /counts invalid/,
  )
})

// Zellij prints its history as text (#47994). The line counts are the ones @cpo/term measured on 0.46.1 in a 28-row pane.
const zellijPanes = (...rows: unknown[]) =>
  JSON.stringify([
    { id: 0, is_plugin: true, pane_content_rows: 1 },
    ...rows.map((pane_content_rows, id) => ({ id, is_plugin: false, pane_content_rows })),
  ])
const dumped = (lines: number) => "line\n".repeat(lines)

// @failure An OSC title test follows the launcher, a plugin or a second pane instead of the owned terminal.
// @level l1
// @consumer The OSC 2 setter and both XTWINOPS title stack rows.
const ownPane = { session: "one", executable: { path: "/bin/mux" }, socketPath: "/tmp/one/contract_version_1/socket" }

test("herdr reads the terminal title, including an unset title, from the session's only pane", () => {
  const command = muxTitleCommand({ ...ownPane, mux: "herdr" })!
  expect(command.file).toBe(ownPane.executable.path)
  expect(command.args).toEqual(["--session", "one", "pane", "list"])
  const read = (...panes: unknown[]) => command.fromList!(JSON.stringify({ result: { panes } }))
  const pane = { pane_id: "w6:p2TA", title: "window" }
  expect(read({ ...pane, terminal_title: "  Mine  " })).toBe("  Mine  ")
  expect(read(pane)).toBe("")
  expect(() => read({ ...pane, terminal_title: null })).toThrow(/title/)
  expect(() => read({})).toThrow(/pane/)
  expect(() => read(pane, pane)).toThrow(/lists 2 panes/)
  expect(() => command.fromList!('{"error":{"code":"lost"}}')).toThrow(/refused: lost/)
})

test("Zellij uses the owned socket directory and the only terminal pane, skipping plugins", () => {
  const command = muxTitleCommand({ ...ownPane, mux: "zellij" })!
  expect(command.file).toBe(ownPane.executable.path)
  expect(command.env).toEqual({ ZELLIJ_SOCKET_DIR: "/tmp/one" })
  expect(command.args).toEqual(["--session", "one", "action", "list-panes", "--json", "--all"])
  const plugin = { id: 0, is_plugin: true, title: "plugin" }
  const pane = { id: 0, is_plugin: false, title: "mine" }
  const read = (...panes: unknown[]) => command.fromList!(JSON.stringify([plugin, ...panes]))
  expect(read(pane)).toBe("mine")
  expect(() => read()).toThrow(/0 terminal panes/)
  expect(() => read(pane, pane)).toThrow(/2 terminal panes/)
  expect(() => read(pane, { title: "unknown" })).toThrow(/identify/)
  expect(() => read({ ...pane, id: -1 })).toThrow(/valid id/)
  expect(() => read({ ...pane, title: undefined })).toThrow(/title/)
  expect(() => read({ ...pane, title: "unsafe\x07" })).toThrow(/title/)
  expect(() => command.fromList!("missing")).toThrow(/not JSON/)
})

// @failure A Zellij run has no line count, so its ED3 and three scrollback rows stay without a result, or it counts the
// screen's own rows, a plugin's row or a joined line as history.
// @level l1
// @consumer the Zellij runs on the terminfo.dev multiplexer page.
test("readZellijPaneScroll counts the dumped lines and takes the screen's rows from the terminal pane", () => {
  // 100 lines written: 73 of history above the screen; then ED3: the screen alone.
  expect(readZellijPaneScroll(dumped(101), zellijPanes(28))).toEqual({ totalLines: 101, screenLines: 28 })
  expect(readZellijPaneScroll(dumped(28), zellijPanes(28))).toEqual({ totalLines: 28, screenLines: 28 })
  // Blank rows at the end are rows of the screen.
  expect(readZellijPaneScroll("a\n" + "\n".repeat(27), zellijPanes(28)).totalLines).toBe(28)
})

test("readZellijPaneScroll refuses what it cannot count", () => {
  expect(() => readZellijPaneScroll(dumped(27), zellijPanes(28))).toThrow(/27 lines for a 28-row pane/)
  expect(() => readZellijPaneScroll("", zellijPanes(28))).toThrow(/whole line/)
  expect(() => readZellijPaneScroll(dumped(28) + "cut", zellijPanes(28))).toThrow(/whole line/)
  expect(() => readZellijPaneScroll(dumped(28), "no session")).toThrow(/not JSON/)
  expect(() => readZellijPaneScroll(dumped(28), "{}")).toThrow(/not a list/)
  expect(() => readZellijPaneScroll(dumped(28), zellijPanes())).toThrow(/lists 0 terminal panes/)
  expect(() => readZellijPaneScroll(dumped(28), zellijPanes(28, 28))).toThrow(/lists 2 terminal panes/)
  expect(() => readZellijPaneScroll(dumped(28), zellijPanes(0))).toThrow(/rows invalid/)
  expect(() => readZellijPaneScroll(dumped(28), zellijPanes(undefined))).toThrow(/rows invalid/)
})
