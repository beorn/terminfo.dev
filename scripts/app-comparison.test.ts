/**
 * @failure App pages count measurements from different criteria as differences or route app readers to a library.
 * @level l0
 * @consumer Terminfo app comparison pages and their canonical URLs (#38763)
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { appComparisonOmission, defaultAppComparison } from "../docs/data/app-comparison"
import { comparisonRoute } from "../docs/data/comparison-routes"

const reading = {
  subject: {
    kind: "term" as const,
    id: "kitty",
    version: "1.0",
    os: "linux",
    osVersion: "7.0",
    config: "default",
    outerTerminal: null,
    mux: null,
    permissions: null,
  },
  suiteId: "suite-one",
  definitionHash: "same-definition",
  assertionType: "screenshot" as const,
  criterionBranch: "full-frame",
}

describe("app comparison scope", () => {
  it("compares different configurations with the same definition and recorded scope", () => {
    expect(
      appComparisonOmission(reading, {
        ...reading,
        suiteId: "suite-two",
        subject: { ...reading.subject, id: "alacritty", version: "2.0", config: "font override" },
      }),
    ).toBeNull()
  })

  it("omits a row whose criterion branch differs, even under the same suite and assertion method", () => {
    expect(appComparisonOmission(reading, { ...reading, criterionBranch: undefined })).toBe("Criterion branch differs")
  })

  it("requires an assertion method and equal definition when the suites differ", () => {
    expect(appComparisonOmission(reading, { ...reading, assertionType: undefined })).toMatch(/Assertion method/)
    expect(appComparisonOmission(reading, { ...reading, suiteId: "suite-two", definitionHash: undefined })).toMatch(
      /Probe definition/,
    )
  })

  it("reads the original run's OS version and permissions", () => {
    expect(appComparisonOmission(reading, { ...reading, subject: { ...reading.subject, osVersion: "7.1" } })).toMatch(
      /Operating system or version/,
    )
    expect(
      appComparisonOmission(reading, { ...reading, subject: { ...reading.subject, permissions: "clipboard enabled" } }),
    ).toBe("Permissions differ")
  })

  it("selects the common Linux measurement and leaves crossed platforms unmatched", () => {
    const mac = { termAOs: "macos", termBOs: "macos" }
    const linux = { termAOs: "linux", termBOs: "linux" }
    const crossed = { termAOs: "linux", termBOs: "macos" }
    expect(defaultAppComparison([crossed, mac, linux])).toBe(linux)
    expect(defaultAppComparison([crossed, mac])).toBe(mac)
    expect(defaultAppComparison([crossed])).toBeUndefined()
  })

  it("gives the former mixed-pair URL to the app pair and keeps a separate library URL", () => {
    const kitty = { slug: "kitty", kind: "term" }
    expect(comparisonRoute(kitty, { slug: "app-alacritty", kind: "term" })).toEqual({
      id: "alacritty-vs-kitty",
      legacyId: "app-alacritty-vs-kitty",
    })
    expect(comparisonRoute(kitty, { slug: "alacritty", kind: "lib" })).toEqual({
      id: "lib/alacritty-vs-kitty",
      legacyId: "alacritty-vs-kitty",
    })
  })
})
