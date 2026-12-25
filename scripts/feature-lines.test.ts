import { describe, expect, it } from "vitest"
import { featureLines } from "../docs/.vitepress/theme/feature-lines.ts"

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
