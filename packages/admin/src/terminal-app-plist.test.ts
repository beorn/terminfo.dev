/**
 * @failure A Terminal.app run passes the plist isolation check while a key it does not own changed, or fails
 * on the launch timestamp macOS writes by itself — or passes that key while its value is not the timestamp.
 * @level l1
 * @consumer The admin's Terminal.app receipt (`verifyTerminalAppPlistIsolation`).
 * @testonly none
 */
import { describe, expect, test } from "vitest"
import {
  diffTerminalAppPlist,
  verifyTerminalAppPlistIsolation,
  type TerminalAppPlistSnapshot,
} from "./terminal-app-plist.ts"

const PATH = "/Users/collector/Library/Preferences/com.apple.Terminal.plist"
const DATE = "<date>2026-12-23T19:03:41Z</date>"

const snapshot = (entries: Record<string, string>): TerminalAppPlistSnapshot => ({ path: PATH, present: true, entries })

describe("Terminal.app plist isolation", () => {
  test("the launch timestamp passes while its value is a date, and stays listed as changed", () => {
    const before = snapshot({ "NSWindow Frame A": "<string>1 2 3 4</string>" })
    const after = snapshot({ "NSWindow Frame A": "<string>1 2 3 4</string>", LastTerminalStartTime: DATE })
    expect(diffTerminalAppPlist(before, after)).toEqual({
      allowedChangedKeys: ["LastTerminalStartTime"],
      disallowedChangedKeys: [],
    })
    expect(verifyTerminalAppPlistIsolation(before, after).allowedChangedKeys).toEqual(["LastTerminalStartTime"])
  })

  test("the launch timestamp fails by name when its value is not a date", () => {
    const before = snapshot({})
    const after = snapshot({ LastTerminalStartTime: "<string>2026-12-23T19:03:41Z</string>" })
    expect(() => verifyTerminalAppPlistIsolation(before, after)).toThrow(
      "changed key(s) outside the allow-list: LastTerminalStartTime",
    )
  })

  test("another key still fails, and the timestamp is not named with it", () => {
    const before = snapshot({ "Window Settings": "<dict/>" })
    const after = snapshot({ "Window Settings": "<dict><key>x</key></dict>", LastTerminalStartTime: DATE })
    expect(() => verifyTerminalAppPlistIsolation(before, after)).toThrow(
      "changed key(s) outside the allow-list: Window Settings",
    )
  })

  test("a key that merely starts with the launch timestamp's name is not allowed", () => {
    const before = snapshot({})
    const after = snapshot({ LastTerminalStartTimeX: DATE })
    expect(diffTerminalAppPlist(before, after).disallowedChangedKeys).toEqual(["LastTerminalStartTimeX"])
  })

  test("a value turning away from a date fails, and a removed key is judged the same way", () => {
    const wasDate = snapshot({ LastTerminalStartTime: DATE })
    const notDate = snapshot({ LastTerminalStartTime: "<integer>0</integer>" })
    expect(diffTerminalAppPlist(wasDate, notDate).disallowedChangedKeys).toEqual(["LastTerminalStartTime"])
    expect(diffTerminalAppPlist(wasDate, snapshot({})).disallowedChangedKeys).toEqual(["LastTerminalStartTime"])
  })
})
