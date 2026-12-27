// @failure A page credits a library with what our adapter or the app that uses it does (#48916).
// @level l1
import { describe, expect, test } from "vitest"
import { notTestedResult, parserStateResult } from "./helpers.ts"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import { LIBRARY_APP_ROWS, withLibraryAppRows } from "./library-app-rows.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

const yes = parserStateResult(true, "applied", { value: 1 })
const no = parserStateResult(false, "applied", { value: 0 })
const open = notTestedResult("nobody could tell", {})

function graded(
  backendName: string,
  id: string,
  result: ProbeCallbackResult,
  extensions: readonly string[] = [],
): ProbeCallbackResult {
  const definition = withLibraryAppRows({ id, lib: () => result } as unknown as ProbeDefinition)
  return definition.lib!({
    backendName,
    capabilities: { extensions: new Set(extensions) },
  } as unknown as LibProbeSource)
}

describe("rows a library leaves to its app", () => {
  test("names only library tests that exist", () => {
    const ids = new Set(ALL_PROBES.filter((probe) => probe.lib).map((probe) => probe.id))
    const named = Object.values(LIBRARY_APP_ROWS).flatMap((rows) => rows.flatMap((row) => row.ids))
    expect(named.length).toBeGreaterThan(20)
    expect(named.filter((id) => !ids.has(id))).toEqual([])
  })

  test("silence from xterm.js about a color is no answer of its own; a real answer stands", () => {
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc11-bg-color", no))).toBe(true)
    expect(graded("xterm", "extensions.osc11-bg-color", yes)).toBe(yes)
  })

  test("a library without a mouse encoder is Untestable, unless its own mode report says no", () => {
    expect(isDeclaredUntestable(graded("alacritty", "input.x10-mouse", open))).toBe(true)
    expect(graded("alacritty", "input.x10-mouse", no)).toBe(no)
    // With an encoder in the run, an open result means our test failed, and stays open.
    expect(graded("alacritty", "input.x10-mouse", open, ["mouse-encoding"])).toBe(open)
  })

  test("an adapter that answers in its library's place never decides the row", () => {
    expect(isDeclaredUntestable(graded("kitty", "device.xtwinops-22", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("vt100-rust", "input.button-event-mouse", yes))).toBe(true)
  })

  test("other libraries and other rows keep their result", () => {
    expect(graded("wezterm", "extensions.osc11-bg-color", no)).toBe(no)
    expect(graded("xterm", "extensions.osc133-a", no)).toBe(no)
  })
})
