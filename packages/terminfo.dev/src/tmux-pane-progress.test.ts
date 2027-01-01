import { expect, test } from "vitest"
import { muxProgressCommand, readTmuxClient, readTmuxPaneProgress } from "./linux-clipboard.ts"

// @failure A tmux pane's stored OSC 9;4 fields are parsed with a wrong state name or a lost percentage, or the
// reader is installed for a mux that exposes no such field (#44175 B6).
// @level l1
// @consumer the tmux 3.8 subjects whose OSC 9;4 progress row read "Untestable" from a picture of the outer window.
test("readTmuxPaneProgress maps tmux 3.8 pane_pb_state words and keeps the percentage exactly", () => {
  expect(readTmuxPaneProgress("normal|37\n")).toEqual({ state: 1, value: 37 })
  expect(readTmuxPaneProgress("hidden|0\n")).toEqual({ state: 0, value: 0 })
  expect(readTmuxPaneProgress("indeterminate|0\n")).toEqual({ state: 3, value: 0 })
  expect(readTmuxPaneProgress("error|50\n")).toEqual({ state: 2, value: 50 })
  expect(readTmuxPaneProgress("paused|50\n")).toEqual({ state: 4, value: 50 })
  // An empty percentage field is unreadable, never an invented 0.
  expect(readTmuxPaneProgress("normal|\n")).toEqual({ state: 1, value: null })
  // An unknown state word or a missing separator reads null so the row stays unmeasured rather than guessing.
  expect(readTmuxPaneProgress("bogus|1\n")).toBeNull()
  expect(readTmuxPaneProgress("normal\n")).toBeNull()
})

// @failure A reader is installed for Screen, herdr or Zellij, which expose no pane progress field, so the row would
// borrow another mux's flags (#38759) instead of reading nothing.
// @level l1
// @consumer the per-mux reader install in unified.ts.
test("muxProgressCommand installs a reader only for tmux", () => {
  const tmux = { mux: "tmux" as const, socketPath: "/tmp/t.sock", session: "s", executable: { path: "/usr/bin/tmux" } }
  expect(muxProgressCommand(tmux)).toEqual({
    file: "/usr/bin/tmux",
    args: ["-S", "/tmp/t.sock", "display-message", "-p", "-t", "s", "#{pane_pb_state}|#{pane_pb_progress}"],
  })
  expect(muxProgressCommand({ ...tmux, mux: "screen" as const })).toBeUndefined()
})

// @failure tmux hasn't recognized the terminal around it, or answers in another form, and the row takes an empty list
// of features for tmux's word (#34529).
// @level l1
// @consumer sgr.overline and sgr.underline-color-indexed in tmux
test("readTmuxClient names the terminal tmux has recognized and the features it gives it", () => {
  expect(readTmuxClient("ghostty 1.4.0|256,RGB,overline,usstyle\n")).toEqual({
    terminal: "ghostty 1.4.0",
    features: ["256", "RGB", "overline", "usstyle"],
  })
  expect(readTmuxClient("ghostty 1.4.0|\n")).toEqual({ terminal: "ghostty 1.4.0", features: [] })
  for (const raw of ["|256\n", "ghostty 1.4.0\n", "a|b|c\n", ""]) expect(readTmuxClient(raw)).toBeNull()
})
