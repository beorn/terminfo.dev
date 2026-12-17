/**
 * @failure A Cursor or Grok Build launch against a version with no measured pin checks a stale
 * substring from another version, or passes, instead of refusing by name — the run that renamed the
 * 3.35.4 storage strings failed exactly this way.
 * @level l1
 * @consumer assertCursorBundlePinsShipped, which gates every Cursor and Grok Build app launch.
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { CURSOR_BUNDLE_PINS, assertCursorBundlePinsShipped } from "./cursor-onboarding.ts"

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  readFileSync: vi.fn(),
}))

const appPath = "/Applications/Cursor.app"

/** The bundle contents that ship one version's every pinned substring. */
function bundleFor(pinVersion: string): string {
  return CURSOR_BUNDLE_PINS.map((pin) => ("byVersion" in pin ? pin.byVersion[pinVersion] : pin.substring)).join(";")
}

/** Mock a bundle whose Info.plist reports `plistVersion` and whose files carry `pinVersion`'s substrings. */
function ship(plistVersion: string, pinVersion: string): void {
  vi.mocked(readFileSync).mockImplementation((path) => {
    const p = String(path)
    if (p === `${appPath}/Contents/Info.plist`)
      return `<key>CFBundleShortVersionString</key><string>${plistVersion}</string>`
    if (p.startsWith(`${appPath}/Contents/Resources/`)) return bundleFor(pinVersion)
    return ""
  })
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("Cursor bundle pins", () => {
  test("3.35.4 launches against its own renamed pins", () => {
    ship("3.35.4", "Cursor 3.35.4")
    expect(() => assertCursorBundlePinsShipped(appPath)).not.toThrow()
  })

  test("3.35.4 refuses a bundle that still only carries the 3.32.4 base strings", () => {
    ship("3.35.4", "Cursor 3.32.4")
    expect(() => assertCursorBundlePinsShipped(appPath)).toThrow(
      /no longer contains .*ge\(this\.environmentMainService/,
    )
  })

  test("an unmeasured version refuses by name instead of falling back to a base substring", () => {
    ship("9.9.9", "Cursor 9.9.9")
    expect(() => assertCursorBundlePinsShipped(appPath)).toThrow(/Cursor 9\.9\.9 is not measured: no pin for /)
  })
})
