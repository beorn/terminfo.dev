import { test, expect } from "vitest"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"
import { readHerdrOutput } from "./herdr-output.ts"

// @failure A resize loses arbitrary text, or a missing working control looks like a missing output marker.
// @level l1
// @consumer The owned pane's OSC 133 C and 633 C boundary checks.
function pane(ignore = "") {
  let text = ""
  let output = true
  let narrow = false
  const writes: string[] = []
  const sizes: number[] = []
  return {
    writes,
    sizes,
    runId: "private",
    write(bytes: string) {
      writes.push(bytes)
      for (const [raw, body] of bytes.matchAll(/\x1b\]([^\x07]*)\x07|[^\x1b]+/g)) {
        if (!body) text += raw.replaceAll("\r", "")
        else if (body.startsWith("133;A")) output = false
        else if (body !== ignore && (body === "133;C" || body === "633;C" || (ignore === "sham" && body === "7999;C")))
          output = true
      }
    },
    async visible() {
      return text
    },
    async size() {
      return narrow ? { cols: 44, rows: 17 } : { cols: 100, rows: 30 }
    },
    async resize(width: number) {
      sizes.push(width)
      narrow = width === 600
      if (narrow && !output) text = text.slice(0, text.lastIndexOf("\n") + 1)
      return { width: 1200, height: 900 }
    },
  }
}

test.each(["extensions.osc133-c", "extensions.osc633-c"])(
  "%s keeps marked output at both positions",
  async (featureId) => {
    const p = pane()
    const result = await readHerdrOutput({ ...p, featureId })
    expect(gradeAppSemanticState(result).observation?.outcome).toBe("supported")
    expect(p.sizes).toEqual(Array(8).fill([600, 1200]).flat())
    expect(p.writes.at(-1)).toContain("redraw=0")
  },
)

test.each(["sham", "133;C", "633;C"])(
  "%s breaking the comparison leaves it open and restores the pane",
  async (ignore) => {
    const p = pane(ignore)
    const result = await readHerdrOutput({ ...p, featureId: "extensions.osc633-c" })
    expect(gradeAppSemanticState(result).observation).toBeUndefined()
    expect(p.sizes.at(-1)).toBe(1200)
  },
)

test("a refusal after the resize still restores the original window", async () => {
  const p = pane()
  await expect(
    readHerdrOutput({
      ...p,
      featureId: "extensions.osc133-c",
      async visible() {
        if (p.sizes.length === 1) throw new Error("lost pane")
        return p.visible()
      },
    }),
  ).rejects.toThrow("lost pane")
  expect(p.sizes).toEqual([600, 1200])
})
