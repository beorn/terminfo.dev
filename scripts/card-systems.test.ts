/**
 * @failure A feature name is cut inside a word instead of breaking after an underscore, the "On other systems" line
 *   says a build's version in full where a day is enough or names a system that has no result, or the marks repeat the
 *   pill's own word beside their letters (#45920, @cpo/term's look at the first full build, 2026-12-25).
 * @level l1
 * @consumer the terminal page's row (ResultList, [id].md) and the marks inside a feature line
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { markWordGroups, nameParts, shortBuildVersion, withResults } from "../docs/.vitepress/theme/card-systems.ts"

describe("a name breaks after an underscore and is never cut (#45920)", () => {
  it("keeps a name with no underscore whole, so a name that fits is unchanged", () => {
    expect(nameParts("Cursor position report")).toEqual(["Cursor position report"])
    expect(nameParts("(FTCS_COMMAND_EXECUTED)")).toEqual(["(FTCS_", "COMMAND_", "EXECUTED)"])
  })

  it("splits only after the underscore, so the pieces rejoin into the same name", () => {
    const name = "OSC 133;C command executed (FTCS_COMMAND_EXECUTED)"
    expect(nameParts(name)).toEqual(["OSC 133;C command executed (FTCS_", "COMMAND_", "EXECUTED)"])
    expect(nameParts(name).join("")).toBe(name)
    expect(nameParts("a_b_c")).toEqual(["a_", "b_", "c"])
  })
})

describe("the other systems' version is a day where the build has one (#45920)", () => {
  it("shortens a build version to its date, and leaves everything else as stored", () => {
    expect(shortBuildVersion("20240203-110809-5046fc22")).toBe("20240203…")
    expect(shortBuildVersion("0-unstable-2026-12-10")).toBe("0-unstable-2026-12-10")
    expect(shortBuildVersion("3.7.10")).toBe("3.7.10")
    expect(shortBuildVersion("414")).toBe("414")
  })
})

describe("the marks say what the line does not (#45920)", () => {
  const marks = [
    { word: "Supported", tone: "yes" },
    { word: "Untestable", tone: "partial" },
    { word: "Supported", tone: "yes" },
  ]

  it("says no word where every mark agrees with the line", () => {
    const groups = markWordGroups(marks, "Supported")
    expect(groups.map((group) => group.word)).toEqual([undefined, "Untestable", undefined])
    expect(groups.map((group) => group.marks.length)).toEqual([1, 1, 1])
  })

  it("keeps the word where it differs, including No result yet", () => {
    expect(markWordGroups([{ word: "No result yet" }], "Supported").map((group) => group.word)).toEqual(["No result yet"])
    expect(markWordGroups([{ word: "Unsupported" }], "Supported").map((group) => group.word)).toEqual(["Unsupported"])
  })

  it("groups only neighbours that say the same thing, so the letters keep their order", () => {
    const groups = markWordGroups(
      [{ word: "Supported" }, { word: "Supported" }, { word: "Untestable" }],
      "Supported",
    )
    expect(groups.map((group) => group.marks.length)).toEqual([2, 1])
    expect(groups.map((group) => group.word)).toEqual([undefined, "Untestable"])
  })

  it("keeps the tone with the group, so a differing word is coloured by what it says", () => {
    expect(markWordGroups(marks, "Supported")[1]?.tone).toBe("partial")
  })
})

describe("the line names only the systems that have a result (#45920)", () => {
  it("keeps a system that answered and drops one that only had 'No result yet'", () => {
    const rows = [
      { label: "macOS", hasResult: true },
      { label: "Windows", hasResult: false },
    ]
    expect(withResults(rows).map((row) => row.label)).toEqual(["macOS"])
  })

  it("answers nothing where no other system answered, so the line is not drawn", () => {
    expect(withResults([{ label: "Windows", hasResult: false }])).toEqual([])
    expect(withResults([])).toEqual([])
  })

  it("keeps the order the systems stand in, whatever falls out", () => {
    const rows = [
      { label: "Linux", hasResult: false },
      { label: "macOS", hasResult: true },
      { label: "Windows", hasResult: false },
      { label: "BSD", hasResult: true },
    ]
    expect(withResults(rows).map((row) => row.label)).toEqual(["macOS", "BSD"])
  })
})
