/**
 * @failure Terminal.app ligature launch skips setting the font on the window's own settings, skips
 *   readback verification, or skips re-reading window size after the font change (#34529 condition 3).
 * @level l1
 * @consumer `launchTerminalWindowCensus` -> macOS hosted Terminal.app launch.
 * @testonly none
 */
import { afterEach, describe, expect, test, vi } from "vitest"
import * as ownedProcess from "../../terminfo.dev/src/owned-process.ts"
import { launchTerminalWindowCensus } from "./terminal-app-receipt.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("launchTerminalWindowCensus font setup (#34529 condition 3)", () => {
  test("sets font on the window's own settings, verifies readback, and re-reads cols/rows/bounds afterwards", () => {
    const spy = vi.spyOn(ownedProcess, "run").mockReturnValue({
      stdout: [
        "10",
        "/dev/ttys004",
        "font:JetBrainsMono-Regular|94|36|100,100,900,720",
        "42|1|/dev/ttys004",
        "after:10,42",
      ].join("\n"),
      stderr: "",
      status: 0,
    } as ReturnType<typeof ownedProcess.run>)
    const census = launchTerminalWindowCensus("/tmp/collect.command", { fontName: "JetBrainsMono-Regular" })
    expect(spy).toHaveBeenCalledTimes(1)
    const script = String(spy.mock.calls[0]?.[1]?.[1] ?? "")
    expect(script).toContain('set font name of current settings of t to "JetBrainsMono-Regular"')
    expect(script).toContain("set actualFont to (font name of current settings of t) as string")
    expect(script).toContain("set afterCols to (number of columns of t) as string")
    expect(script).toContain("set afterRows to (number of rows of t) as string")
    expect(script).toContain("set afterBounds to (bounds of w) as string")
    expect(census.terminalWindow).toEqual({ provider: "terminal-app", windowId: 42, tty: "/dev/ttys004" })
    expect(census.fontSetup).toEqual({
      requested: "JetBrainsMono-Regular",
      readBack: "JetBrainsMono-Regular",
      cols: 94,
      rows: 36,
      bounds: [100, 100, 900, 720],
    })
  })

  test("refuses loudly when Terminal.app readback shows the usual font instead of JetBrainsMono-Regular", () => {
    vi.spyOn(ownedProcess, "run").mockReturnValue({
      stdout: [
        "10",
        "/dev/ttys004",
        "font:SFMono-Regular|80|24|100,100,750,550",
        "42|1|/dev/ttys004",
        "after:10,42",
      ].join("\n"),
      stderr: "",
      status: 0,
    } as ReturnType<typeof ownedProcess.run>)
    expect(() => launchTerminalWindowCensus("/tmp/collect.command", { fontName: "JetBrainsMono-Regular" })).toThrow(
      /font readback mismatch/,
    )
  })
})
