/**
 * @failure Terminal.app ligature launch skips setting the font on the window's own settings, skips
 *   readback verification, or skips re-reading window size after the font change (#34529 condition 3).
 * @level l1
 * @consumer `launchTerminalWindowCensus` -> macOS hosted Terminal.app launch.
 * @testonly none
 */
import { afterEach, describe, expect, test, vi } from "vitest"
import * as ownedProcess from "../../terminfo.dev/src/owned-process.ts"
import {
  TERMINAL_APP_SHIPPED_PROFILES,
  launchTerminalWindowCensus,
  sanitizeTerminalProfileName,
} from "./terminal-app-receipt.ts"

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

describe("launchTerminalWindowCensus Basic profile setup (#34529 piece 30)", () => {
  test("sets Basic on our owned window by windowId without touching default or startup profiles, and reads back before/after and size", () => {
    const spy = vi.spyOn(ownedProcess, "run").mockReturnValue({
      stdout: [
        "10",
        "/dev/ttys004",
        "tab-profile:Clear Dark",
        "profile-after:Basic",
        "profile-size:80|24|100,100,750,550",
        "42|1|/dev/ttys004",
        "after:10,42",
      ].join("\n"),
      stderr: "",
      status: 0,
    } as ReturnType<typeof ownedProcess.run>)
    const census = launchTerminalWindowCensus("/tmp/collect.command", { profileName: "Basic" })
    expect(spy).toHaveBeenCalledTimes(1)
    const script = String(spy.mock.calls[0]?.[1]?.[1] ?? "")
    expect(script).toContain('set current settings of tab 1 of window id windowId to settings set "Basic"')
    expect(script).toContain("set afterProfile to (name of current settings of tab 1 of window id windowId) as string")
    expect(script).not.toContain("default settings")
    expect(script).not.toContain("startup settings")
    expect(census.initialProfile).toBe("Clear Dark")
    expect(census.profileSetup).toEqual({
      requested: "Basic",
      before: "Clear Dark",
      after: "Basic",
      cols: 80,
      rows: 24,
      bounds: [100, 100, 750, 550],
    })
  })

  test("redacts any non-shipped profile name to 'another profile' while keeping all 12 shipped names", () => {
    expect(TERMINAL_APP_SHIPPED_PROFILES.size).toBe(12)
    for (const name of TERMINAL_APP_SHIPPED_PROFILES) {
      expect(sanitizeTerminalProfileName(name)).toBe(name)
    }
    expect(sanitizeTerminalProfileName("Alice Work | Custom")).toBe("another profile")

    const spy = vi.spyOn(ownedProcess, "run").mockReturnValue({
      stdout: ["10", "/dev/ttys004", "tab-profile:Alice Work | Custom", "42|1|/dev/ttys004", "after:10,42"].join("\n"),
      stderr: "",
      status: 0,
    } as ReturnType<typeof ownedProcess.run>)
    const plain = launchTerminalWindowCensus("/tmp/collect.command")
    expect(String(spy.mock.calls[0]?.[1]?.[1] ?? "")).not.toContain("set current settings")
    expect(plain.initialProfile).toBe("another profile")
    expect(plain.profileSetup).toBeUndefined()
  })

  test("refuses loudly when after readback is not Basic, without leaking a user profile name", () => {
    vi.spyOn(ownedProcess, "run").mockReturnValue({
      stdout: [
        "10",
        "/dev/ttys004",
        "tab-profile:PrivateUserProfile",
        "profile-after:PrivateUserProfile",
        "profile-size:120|30|100,100,900,720",
        "42|1|/dev/ttys004",
        "after:10,42",
      ].join("\n"),
      stderr: "",
      status: 0,
    } as ReturnType<typeof ownedProcess.run>)
    expect(() => launchTerminalWindowCensus("/tmp/collect.command", { profileName: "Basic" })).toThrow(
      /profile readback mismatch for Basic: got "another profile"/,
    )
  })

  test("refuses unknown profile names before launching osascript", () => {
    const spy = vi.spyOn(ownedProcess, "run")
    expect(() => launchTerminalWindowCensus("/tmp/collect.command", { profileName: "NotAShippedProfile" })).toThrow(
      /refused unknown profile/,
    )
    expect(spy).not.toHaveBeenCalled()
  })
})
