import { describe, expect, it } from "vitest"
import { cardOrder, featureLines, leadingSystem } from "../docs/.vitepress/theme/feature-lines.ts"

const systems = ["Linux", "macOS", "Windows"] as const
type System = (typeof systems)[number]
const feature = (id: string) => ({ id, name: id })
const page = (says: Readonly<Record<string, Partial<Record<System, string>>>>) =>
  featureLines([...Object.keys(says)].map(feature), systems, (system, one) => says[one.id]?.[system])

describe("the lines a several-system page draws", () => {
  it("splits a feature the systems disagree on, one line per system that said yes or no", () => {
    const lines = page({ "editing.decrqcra": { Linux: "unsupported", macOS: "supported" } })
    expect(lines.map(({ system, split, anchor }) => [system, split, anchor])).toEqual([
      ["Linux", true, true],
      ["macOS", true, false],
    ])
  })

  it("keeps one line where every decided system agrees, showing that result", () => {
    const lines = page({ "text.wide.emoji-vs16": { Linux: "supported", macOS: "supported" } })
    expect(lines.map(({ system, split }) => [system, split])).toEqual([["Linux", false]])
    expect(
      page({ "device.xtwinops-21": { Linux: "unsupported", macOS: "unsupported" } }).map(({ system }) => system),
    ).toEqual(["Linux"])
  })

  it("never splits on Untestable or no result: the yes or no stands, and the card says the rest", () => {
    expect(
      page({ "extensions.osc133-b": { Linux: "supported", macOS: "untestable" } }).map(({ system, split }) => [
        system,
        split,
      ]),
    ).toEqual([["Linux", false]])
    expect(
      page({ "editing.decrqcra": { Linux: "untestable", macOS: undefined } }).map(({ system, split }) => [
        system,
        split,
      ]),
    ).toEqual([["Linux", false]])
  })

  it("draws one line per feature on a page with one system, anchor on it", () => {
    const lines = featureLines([feature("a"), feature("b")], ["only"], () => "supported")
    expect(lines).toEqual([
      { feature: { id: "a", name: "a" }, system: "only", split: false, anchor: true },
      { feature: { id: "b", name: "b" }, system: "only", split: false, anchor: true },
    ])
  })

  it("carries id=feature-… exactly once per feature, so an old link lands", () => {
    const lines = page({ "editing.decrqcra": { Linux: "unsupported", macOS: "supported", Windows: "supported" } })
    expect(lines.filter((one) => one.anchor).length).toBe(1)
    expect(lines.length, "one line per system that said yes or no").toBe(3)
  })
})

describe("the system the opened card puts in front (#45920)", () => {
  const reading = (system: string, status: string | undefined, measuredAt?: string) => ({ system, status, measuredAt })

  it("follows the line: a split line's own system leads, not the other one", () => {
    const rows = [reading("Linux", "unsupported", "2026-12-20T00:00:00Z"), reading("macOS", "supported", "2026-12-23T00:00:00Z")]
    expect(leadingSystem(rows, "unsupported")).toBe("Linux")
    expect(leadingSystem(rows, "supported")).toBe("macOS")
  })

  it("where they agree, the one tested last leads", () => {
    const rows = [reading("Linux", "supported", "2026-12-10T00:00:00Z"), reading("macOS", "supported", "2026-12-20T00:00:00Z")]
    expect(leadingSystem(rows, "supported")).toBe("macOS")
    expect(leadingSystem([...rows].reverse(), "supported")).toBe("macOS")
  })

  it("never puts a system with no date ahead of one with a date, and falls back to the page's order", () => {
    expect(leadingSystem([reading("Linux", "supported", "2026-12-10T00:00:00Z"), reading("macOS", "supported")], "supported")).toBe(
      "Linux",
    )
    expect(leadingSystem([reading("Linux", "supported"), reading("macOS", "supported")], "supported")).toBe("Linux")
  })

  it("with nothing decided, a yes or no leads over Untestable, which leads over no result", () => {
    expect(leadingSystem([reading("Linux", "untestable"), reading("macOS", "unsupported")], undefined)).toBe("macOS")
    expect(leadingSystem([reading("Linux", undefined), reading("macOS", "untestable")], undefined)).toBe("macOS")
  })

  it("draws the leading system first and the rest in the page's own order", () => {
    const rows = [reading("Linux", "supported"), reading("macOS", "unsupported"), reading("Windows", "untestable")]
    expect(cardOrder(rows, "macOS").map((one) => one.system)).toEqual(["macOS", "Linux", "Windows"])
    expect(cardOrder(rows, undefined).map((one) => one.system)).toEqual(["Linux", "macOS", "Windows"])
  })
})
