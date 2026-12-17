import { describe, expect, it } from "vitest"
import { decidingPart } from "../docs/data/run-trace.ts"

const frames = (...labels: string[]) => labels.map((label) => ({ label })) as never

describe("the part that decided a result tested in parts", () => {
  it("is the part the reason names, not a part whose name begins the same way", () => {
    const result = { frames: frames("modes.x: a", "modes.x retention: b", "modes.x retention-late: c"), reason: "modes.x retention: nothing kept" }
    expect(decidingPart(result)).toEqual({ prefix: "modes.x retention", name: "retention", index: 1, of: 3 })
  })
  it("is none for one part or a reason naming none, unless a supported feature is named after one of its parts", () => {
    expect(decidingPart({ frames: frames("modes.x: a", "modes.x: b"), reason: "modes.x: no" })).toBeUndefined()
    expect(decidingPart({ frames: frames("modes.x: a", "modes.x retention: b"), reason: "the screen did not change" })).toBeUndefined()
    expect(decidingPart({ featureId: "modes.altscreen-47", status: "supported", frames: frames("modes.altscreen-47: a", "modes.altscreen-47 retention: b") })).toMatchObject({ name: "retention", index: 1, of: 2 })
  })
})
