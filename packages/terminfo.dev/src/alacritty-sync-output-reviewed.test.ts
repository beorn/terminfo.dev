import { describe, expect, test } from "vitest"
import {
  ALACRITTY_LINUX_SYNC_OUTPUT_BUILDS,
  declaredAlacrittySyncOutputFlushMs,
} from "./alacritty-sync-output-reviewed.ts"

/**
 * @failure The held-window arm's bar is only as good as the declaration behind it: a lookup that matched on the id
 *   alone would hand a macOS build, or an unaudited bump, Alacritty Linux's 150 ms and grade a window it never read
 *   (#33204, @cto 739d3e63 Q2).
 * @level l1
 * @consumer the modes.synchronized-output install in unified.ts.
 * @testonly none
 */
describe("the Alacritty synchronized-output declaration", () => {
  test("declares the 150 ms flush timeout for exactly the audited Linux build", () => {
    expect(declaredAlacrittySyncOutputFlushMs({ kind: "term", id: "alacritty", os: "linux", version: "0.17.0" })).toBe(
      150,
    )
    expect(ALACRITTY_LINUX_SYNC_OUTPUT_BUILDS[0]?.audit).toContain("ansi.rs")
  })

  test.each([
    [{ kind: "term", id: "alacritty", os: "macos", version: "0.17.0" }, "another OS"],
    [{ kind: "term", id: "alacritty", os: "linux", version: "0.17.1" }, "an unaudited version"],
    [{ kind: "term", id: "alacritty", os: "linux" }, "no measured version"],
    [{ kind: "term", id: "kitty", os: "linux", version: "0.17.0" }, "another terminal"],
    [{ kind: "mux", id: "alacritty", os: "linux", version: "0.17.0" }, "a mux subject"],
    [undefined, "no subject"],
  ] as const)("declares nothing for %o (%s)", (subject, why) => {
    expect(why.length).toBeGreaterThan(0)
    expect(declaredAlacrittySyncOutputFlushMs(subject as never)).toBeUndefined()
  })
})
