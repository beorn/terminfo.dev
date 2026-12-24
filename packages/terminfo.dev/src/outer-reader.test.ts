/**
 * @failure A multiplexer run inside an outer terminal the command reader is not made for comes out invalid, and an
 *   invalid result displaces the older one that a run inside Kitty measured (#44175).
 * @level l0
 * @consumer the results tmux and GNU Screen read from the outer terminal's command record.
 * @testonly none
 */
import { afterEach, expect, test, vi } from "vitest"
import { ALL_PROBES, MUX_OUTER_ROWS } from "@terminfo/probe-defs"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"

const ROWS = ["extensions.osc22-pointer", ...Object.keys(MUX_OUTER_ROWS)]

/** Reads and grades one row the way the collector does, in a tmux run whose launch started `target`. */
const graded = (featureId: string, outerTerminal: string, target: { id: string; version: string }) => {
  vi.stubEnv("TERMINFO_TARGET_ID", target.id)
  vi.stubEnv("TERMINFO_TARGET_VERSION", target.version)
  const read = beginMuxSgrCommandRead({
    featureId,
    subject: { kind: "mux", id: "tmux", version: "3.8", os: "linux", outerTerminal, config: null },
  })
  if (read.status !== "unavailable") throw new Error("the reader started")
  return ALL_PROBES.find((probe) => probe.id === featureId)!.outerCommands!.grade(read).tests?.[0]?.status
}

afterEach(() => vi.unstubAllEnvs())

test.each(ROWS)("%s is not tested where the reader is not made for the outer terminal", (id) => {
  expect(graded(id, "xterm", { id: "xterm", version: "414" }), "another terminal").toBe("probe-todo")
  expect(graded(id, "kitty", { id: "kitty", version: "0.52.0" }), "another Kitty version").toBe("probe-todo")
})

test.each(ROWS)("%s stays invalid where the run itself is wrong", (id) => {
  expect(graded(id, "kitty", { id: "xterm", version: "414" }), "two different terminals named").toBe("probe-invalid")
  // The reader is made for this Kitty, but the run has no owned launch to show.
  expect(graded(id, "kitty", { id: "kitty", version: "0.51.1" }), "no owned launch").toBe("probe-invalid")
})
